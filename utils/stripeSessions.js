import axios from 'axios'
import Order from '../models/Order.js'
import { markOrderPaid } from './payments.js'
import { stripeApi, resolveStripe } from './stripeConfig.js'

// What a Stripe Checkout means for its order. Cards are paid at once; US bank
// payments (ACH) and European ones (SEPA) are "processing" for days before the
// bank clears them, so the order is kept open for that long instead of being
// cancelled after the usual 30 minutes.
//
// Called when the customer comes back, from the webhook, and by the expiry job
// before it cancels a Stripe order (so payments are caught even with no webhook).

// ACH clears in about 4 business days, SEPA in up to 14 days
export const PROCESSING_DAYS = 14

// Stripe orders, unpaid, past their hold: is the payment still on its way?
export async function applyStripeSession(storeId, session) {
  const orderId = session?.metadata?.orderId
  if (!orderId) return { state: 'unknown' }

  if (session.payment_status === 'paid') {
    const { order, mismatch } = await markOrderPaid(storeId, orderId, session.payment_intent || session.id, session.amount_total, {
      currency: session.currency,
    })
    if (!order || mismatch) return { state: 'mismatch' }
    if (order.paymentProcessing) {
      await Order.updateOne({ store: storeId, _id: orderId }, { $set: { paymentProcessing: false } })
      order.paymentProcessing = false
    }
    return { state: 'paid', order }
  }

  // Submitted but not cleared yet (a bank payment)
  if (session.status === 'complete') {
    const until = new Date(Date.now() + PROCESSING_DAYS * 24 * 3600 * 1000)
    const order = await Order.findOneAndUpdate(
      { store: storeId, _id: orderId, status: 'pending', isPaid: false },
      { $set: { paymentProcessing: true, expiresAt: until } },
      { returnDocument: 'after' }
    )
    return order ? { state: 'processing', order } : { state: 'unknown' }
  }
  return { state: 'open' }
}

// The bank turned the payment down: release the order now (the expiry job
// cancels it and puts the stock back)
export async function failStripePayment(storeId, orderId, reason = 'The bank payment failed') {
  await Order.updateOne(
    { store: storeId, _id: orderId, status: 'pending', isPaid: false },
    { $set: { paymentProcessing: false, expiresAt: new Date(Date.now() - 1000), failureReason: reason } }
  )
}

// For the expiry job: ask Stripe about an order's checkout before cancelling.
// Returns true when the order must NOT be cancelled (paid, or still clearing).
export async function stripeStillOwes(order) {
  if (order.paymentMethod !== 'stripe' || !order.stripeSessionId) return false
  const { secret } = await resolveStripe(order.store)
  if (!secret) return false
  const auth = { headers: { Authorization: `Bearer ${secret}` }, timeout: 15000 }
  try {
    const { data: session } = await axios.get(`${stripeApi()}/v1/checkout/sessions/${encodeURIComponent(order.stripeSessionId)}`, auth)
    if (session.payment_status === 'paid') {
      const r = await applyStripeSession(order.store, session)
      return r.state === 'paid'
    }
    if (session.status !== 'complete' || !session.payment_intent) return false
    // Submitted: look at the payment itself
    const { data: intent } = await axios.get(`${stripeApi()}/v1/payment_intents/${encodeURIComponent(session.payment_intent)}`, auth)
    if (intent.status === 'succeeded') {
      const { order: paid, mismatch } = await markOrderPaid(order.store, order._id, intent.id, intent.amount_received, { currency: intent.currency })
      if (paid && !mismatch) await Order.updateOne({ store: order.store, _id: order._id }, { $set: { paymentProcessing: false } })
      return Boolean(paid && !mismatch)
    }
    if (intent.status === 'processing') {
      // Still clearing, but never longer than PROCESSING_DAYS after the order
      const limit = new Date(order.createdAt).getTime() + (PROCESSING_DAYS + 7) * 24 * 3600 * 1000
      if (Date.now() > limit) return false
      await Order.updateOne(
        { store: order.store, _id: order._id, status: 'pending', isPaid: false },
        { $set: { paymentProcessing: true, expiresAt: new Date(Date.now() + 24 * 3600 * 1000) } }
      )
      return true
    }
    return false
  } catch (error) {
    // Stripe unreachable: try again on the next run rather than cancel a paid order
    console.error('Stripe check before expiry failed:', error.response?.data?.error?.message || error.message)
    await Order.updateOne(
      { store: order.store, _id: order._id, status: 'pending', isPaid: false },
      { $set: { expiresAt: new Date(Date.now() + 15 * 60 * 1000) } }
    )
    return true
  }
}
