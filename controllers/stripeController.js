import axios from 'axios'
import mongoose from 'mongoose'
import Order from '../models/Order.js'
import Store from '../models/Store.js'
import { HOLD_MINUTES } from '../utils/expireOrders.js'
import { storeUrl } from '../utils/storeUrl.js'
import { toMinor } from '../utils/money.js'
import { applyStripeSession, failStripePayment } from '../utils/stripeSessions.js'
import {
  stripeApi,
  getStripeSecret,
  resolveStripe,
  formBody,
  stripeSignatureMatches,
  StripeSetupError,
} from '../utils/stripeConfig.js'

// Card payments with Stripe (US, Europe and more), using the shop's OWN
// Stripe account, so the money goes straight to the shop.
// 1. createCheckout: a Stripe Checkout page for one unpaid order
// 2. the customer pays on Stripe and comes back to /payment-success
// 3. verifyCheckout (and the webhook, if set up) marks the order paid

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,}$/

function stripeError(res, error, where) {
  if (error instanceof StripeSetupError) return res.status(503).json({ message: error.publicMessage })
  const message = error.response?.data?.error?.message
  console.error(`${where} error:`, message || error.message)
  res.status(502).json({ message: message || 'Payment could not be started. Please try again.' })
}

const authHeader = (secret) => ({ headers: { Authorization: `Bearer ${secret}` }, timeout: 15000 })

export const createCheckout = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.body?.orderId)) return res.status(404).json({ message: 'Order not found' })
    const order = await Order.findOne({ store: req.store._id, _id: req.body.orderId })
    if (!order) return res.status(404).json({ message: 'Order not found' })
    if (order.user.toString() !== req.user._id.toString()) return res.status(403).json({ message: 'Not authorized' })
    if (order.isPaid) return res.status(400).json({ message: 'This order is already paid' })
    if (order.paymentMethod !== 'stripe') return res.status(400).json({ message: 'This order is not paid by card with Stripe' })
    if (order.paymentProcessing) {
      return res.status(400).json({ message: 'A bank payment for this order is already on its way. We will email you when it clears.' })
    }
    if (order.status === 'cancelled') {
      return res.status(400).json({ message: 'This order expired or was cancelled. Please place it again.' })
    }

    const secret = await getStripeSecret(req.store._id)

    // Stripe keeps a checkout page open for at least 30 minutes
    const minutes = Math.max(HOLD_MINUTES, 30) + 2
    const extended = await Order.updateOne(
      { store: req.store._id, _id: order._id, status: 'pending', isPaid: false },
      { $set: { expiresAt: new Date(Date.now() + minutes * 60 * 1000) } }
    )
    if (extended.matchedCount === 0) return res.status(400).json({ message: 'This order expired. Please place it again.' })

    const orderId = order._id.toString()
    const body = formBody({
      mode: 'payment',
      customer_email: req.user.email,
      client_reference_id: orderId,
      success_url: storeUrl(req.store, '/payment-success?provider=stripe&session_id={CHECKOUT_SESSION_ID}'),
      cancel_url: storeUrl(req.store, `/orders/${orderId}`),
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      line_items: {
        0: {
          quantity: 1,
          price_data: {
            currency: String(order.currency || 'NGN').toLowerCase(),
            unit_amount: toMinor(order.totalPrice),
            product_data: { name: `Order ${order.orderNumber || ''}`.trim() },
          },
        },
      },
      metadata: { orderId, orderNumber: order.orderNumber || '', storeId: req.store._id.toString() },
      payment_intent_data: { metadata: { orderId, storeId: req.store._id.toString() } },
    })

    const { data } = await axios.post(`${stripeApi()}/v1/checkout/sessions`, body.toString(), {
      ...authHeader(secret),
      headers: { ...authHeader(secret).headers, 'Content-Type': 'application/x-www-form-urlencoded' },
    })
    // Kept so the expiry job can ask Stripe before cancelling the order
    await Order.updateOne({ store: req.store._id, _id: order._id }, { $set: { stripeSessionId: data.id } })
    res.json({ url: data.url, id: data.id })
  } catch (error) {
    stripeError(res, error, 'createCheckout')
  }
}

// The customer is back from Stripe: ask Stripe (with this shop's key) whether
// the checkout was paid, and mark the order paid if so.
export const verifyCheckout = async (req, res) => {
  try {
    const id = String(req.params.sessionId || '')
    if (!SESSION_ID.test(id)) return res.status(400).json({ success: false, message: 'Payment could not be matched to an order' })

    const secret = await getStripeSecret(req.store._id)
    const { data: session } = await axios.get(`${stripeApi()}/v1/checkout/sessions/${encodeURIComponent(id)}`, authHeader(secret))

    // Only the customer who placed the order may check it
    const owner = await Order.findOne({ store: req.store._id, _id: session.metadata?.orderId }).select('user').lean()
    if (!owner) return res.status(400).json({ success: false, message: 'Payment could not be matched to an order' })
    if (String(owner.user) !== req.user._id.toString()) return res.status(403).json({ success: false, message: 'Not authorized' })

    const result = await applyStripeSession(req.store._id, session)
    if (result.state === 'processing') {
      // A bank payment (US ACH, European SEPA): it takes a few days to clear
      return res.status(202).json({
        success: false,
        processing: true,
        order: result.order,
        message: "Your bank payment is on its way. It usually takes 3 to 5 business days to clear. We've kept your order and will email you as soon as it's confirmed.",
      })
    }
    if (result.state === 'open') return res.status(400).json({ success: false, message: 'Payment was not successful' })
    if (result.state !== 'paid') return res.status(400).json({ success: false, message: 'Payment could not be matched to an order' })
    const order = result.order
    if (order.status === 'cancelled') {
      return res.status(409).json({
        success: false,
        message: 'Your payment was received, but this order had expired and the items are no longer available. We will refund you and email you shortly.',
      })
    }
    res.json({ success: true, order })
  } catch (error) {
    if (error instanceof StripeSetupError) return res.status(503).json({ message: error.publicMessage })
    res.status(500).json({ success: false, message: error.response?.data?.error?.message || 'Could not check the payment' })
  }
}

// Stripe calls this directly (if the shop set up a webhook), so an order is
// marked paid even when the customer never comes back. Each shop has its own
// address, /api/payments/stripe-webhook/<storeId>, and its own signing secret.
export const stripeWebhook = async (req, res) => {
  try {
    const { storeId } = req.params
    if (!mongoose.isValidObjectId(storeId)) return res.sendStatus(404)
    const store = await Store.findById(storeId).select('_id').lean()
    if (!store) return res.sendStatus(404)

    const { webhookSecret } = await resolveStripe(store._id)
    if (!webhookSecret) return res.sendStatus(401)
    if (!stripeSignatureMatches(req.rawBody, req.headers['stripe-signature'], webhookSecret)) return res.sendStatus(401)

    const event = req.body
    const session = event?.data?.object
    // completed: a card is paid; a bank payment is submitted and clearing.
    // async_payment_succeeded / _failed: the bank's answer, days later.
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event?.type)) {
      await applyStripeSession(store._id, session)
    } else if (event?.type === 'checkout.session.async_payment_failed' && session?.metadata?.orderId) {
      await failStripePayment(store._id, session.metadata.orderId)
    }
    res.sendStatus(200)
  } catch (error) {
    console.error('Stripe webhook error:', error.message)
    res.sendStatus(500)
  }
}
