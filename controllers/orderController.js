import Order from '../models/Order.js'
import mongoose from 'mongoose'
import { inStore, byId } from '../utils/tenant.js'
import { canManageStore } from '../utils/storeAccess.js'
import Counter from '../models/Counter.js'
import Product from '../models/Product.js'
import { restoreStock } from '../utils/stock.js'
import { sendStatusUpdate, sendPickupReady, sendManualOrderReceived, notifyAdminNewOrder } from '../utils/email.js'
import { markOrderPaid } from '../utils/payments.js'
import { HOLD_MINUTES } from '../utils/expireOrders.js'
import { getStoreSettings } from './settingsController.js'
import { applyDiscount } from '../utils/discounts.js'
import { getOpenStatus } from '../utils/openingHours.js'
import { currencyOf, roundMoney } from '../utils/money.js'
import { hasBankDetails, payApps } from '../utils/transferDetails.js'

const STATUSES = ['pending', 'paid', 'processing', 'shipped', 'delivered', 'cancelled']
const NOTIFY = ['processing', 'shipped', 'delivered', 'cancelled']
const NEEDS_PAYMENT = ['processing', 'shipped', 'delivered']

// Each shop numbers its own orders from 10001, with a prefix from its address:
// "amaka-styles" gives AMA-10001, unless the shop has its own orderPrefix.
export function orderPrefix(store) {
  if (store.orderPrefix) return store.orderPrefix
  const letters = String(store.slug || '').replace(/[^a-z0-9]/g, '').slice(0, 3).toUpperCase()
  return letters || 'ORD'
}

// Countries are typed or picked by name; "Nigeria" and " nigeria " are the same
const sameCountry = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase()
const isAbroad = (country, home) => Boolean(country) && !sameCountry(country, home)

async function nextOrderNumber(store) {
  const counter = await Counter.findOneAndUpdate(
    { _id: `${store._id}:order` },
    { $inc: { seq: 1 } },
    { returnDocument: 'after', upsert: true }
  )
  return `${orderPrefix(store)}-${10000 + counter.seq}`
}

export const createOrder = async (req, res) => {
  const reserved = []
  try {
    const { items, shippingAddress, deliveryMethod } = req.body

    // Template demos show the whole shop but never take real orders
    if (req.store.isDemo) {
      return res.status(400).json({ message: 'This is a demo shop, so orders are switched off.', code: 'DEMO_SHOP' })
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'Your cart is empty' })
    }

    // Shipping, tax and pickup rules come from the store settings,
    // never from the browser, so the customer is charged what the store decided.
    const settings = await getStoreSettings(req.store)
    const method = deliveryMethod === 'pickup' ? 'pickup' : 'ship'

    if (method === 'pickup' && !settings.pickup.enabled) {
      return res.status(400).json({ message: 'Store pickup is not available right now' })
    }

    // How they'll pay: by card online (with the shop's provider, Paystack or
    // Stripe), or bank transfer / on delivery if the shop offers it
    const online = settings.onlinePayments === 'stripe' ? 'stripe' : 'paystack'
    const paymentMethod = ['transfer', 'delivery'].includes(req.body.paymentMethod) ? req.body.paymentMethod : online
    const currency = currencyOf(settings.currency)
    const bt = settings.bankTransfer || {}
    // Bank details, or Zelle / Venmo / Cash App (US shops)
    if (paymentMethod === 'transfer' && !(bt.enabled && (hasBankDetails(bt) || payApps(bt).length > 0))) {
      return res.status(400).json({ message: 'Bank transfer is not available for this shop' })
    }
    if (paymentMethod === 'delivery' && !settings.payOnDelivery?.enabled) {
      return res.status(400).json({ message: 'Pay on delivery is not available for this shop' })
    }

    // Opening hours: checked here, before any stock is reserved
    const hours = settings.toObject().hours || {}
    const openStatus = getOpenStatus(hours)
    let isPreOrder = false
    if (!openStatus.open) {
      if (hours.whenClosed === 'preorder') {
        isPreOrder = true
      } else {
        const when = openStatus.opensText ? ` We open ${openStatus.opensText}.` : ''
        return res.status(400).json({ message: `Sorry, we're closed right now.${when}`, closed: true })
      }
    }

    const customerNote = typeof req.body.customerNote === 'string' ? req.body.customerNote.trim() : ''
    if (customerNote.length > 500) {
      return res.status(400).json({ message: 'Your note can be up to 500 characters' })
    }

    const orderItems = []

    for (const item of items) {
      const quantity = Number(item.quantity)
      if (!Number.isInteger(quantity) || quantity < 1) {
        throw new Error('Invalid quantity')
      }

      // Check and decrement in one atomic step, so two buyers can't take the last unit
      const product = await Product.findOneAndUpdate(
        {
          // Only this shop's products: a product id from another shop is "not found"
          store: req.store._id,
          _id: mongoose.isValidObjectId(item.product) ? item.product : new mongoose.Types.ObjectId(),
          sizes: { $elemMatch: { size: String(item.size ?? ''), stock: { $gte: quantity } } },
          // not hidden by the Free plan's product limit
          hiddenByPlan: { $ne: true },
        },
        { $inc: { 'sizes.$.stock': -quantity } },
        { returnDocument: 'after' }
      )

      if (!product) {
        throw new Error(`${item.name || 'An item'} (${item.size}) is out of stock or not enough is left`)
      }

      reserved.push({ product: product._id, size: item.size, quantity })
      orderItems.push({
        product: product._id,
        name: product.name,
        image: product.image,
        price: product.price,
        size: item.size,
        quantity,
      })
    }

    const subtotal = orderItems.reduce((sum, i) => sum + i.price * i.quantity, 0)

    let shippingCost = 0
    let country = ''
    if (method === 'ship') {
      // Delivery inside the shop's own country, or abroad if the shop ships there
      const home = String(settings.address?.country || 'Nigeria').trim()
      country = String(shippingAddress?.country || '').trim().slice(0, 60) || home
      if (isAbroad(country, home)) {
        if (!settings.shipping.internationalEnabled) {
          throw new Error(`Sorry, this shop only delivers within ${home}`)
        }
        shippingCost = settings.shipping.internationalRate || 0
      } else {
        const threshold = settings.shipping.freeShippingThreshold
        const qualifiesForFree = threshold > 0 && subtotal >= threshold
        shippingCost = qualifiesForFree ? 0 : settings.shipping.flatRate
      }
    }

    // Optional discount code. Checked again here on the server, whatever the
    // browser showed. Tax is worked out on the price after the discount.
    let discountCode = ''
    let discountAmount = 0
    if (req.body.discountCode) {
      const result = await applyDiscount(req.store._id, req.body.discountCode, subtotal, req.user._id, currency)
      discountCode = result.discount.code
      discountAmount = result.amount
    }

    const taxAmount = roundMoney(((subtotal - discountAmount) * settings.tax.rate) / 100, currency)
    const totalPrice = roundMoney(subtotal - discountAmount + shippingCost + taxAmount, currency)

    // For pickup, the location is the store's own, not whatever the browser sent
    const address =
      method === 'pickup'
        ? {
            pickupType: 'Store Pickup',
            location: settings.pickup.name,
            phone: shippingAddress?.phone,
          }
        : { ...(shippingAddress || {}), country }

    const order = await Order.create({
      store: req.store._id,
      orderNumber: await nextOrderNumber(req.store),
      user: req.user._id,
      items: orderItems,
      deliveryMethod: method,
      shippingAddress: address,
      subtotal,
      shippingCost,
      taxAmount,
      discountCode,
      discountAmount,
      totalPrice,
      currency,
      customerNote,
      isPreOrder,
      statusHistory: [
        { status: 'pending', note: `${isPreOrder ? 'Pre-order placed while closed' : 'Order placed'}${paymentMethod === 'transfer' ? ' (pay by bank transfer)' : paymentMethod === 'delivery' ? ' (pay on delivery)' : ''}`, at: new Date() },
      ],
      paymentMethod,
      // Paystack: 30 minutes to pay. Transfer: the shop's hold time. On
      // delivery: no deadline (paid when it arrives)
      ...(paymentMethod === 'delivery'
        ? {}
        : { expiresAt: new Date(Date.now() + (paymentMethod === 'transfer' ? Math.min(Math.max(bt.holdHours || 24, 1), 168) * 3600 * 1000 : HOLD_MINUTES * 60 * 1000)) }),
    })

    if (paymentMethod === 'transfer' || paymentMethod === 'delivery') {
      // Card orders are confirmed when paid; these are confirmed now, with how to pay
      const full = await Order.findOne({ store: req.store._id, _id: order._id }).populate('user', 'name email')
      sendManualOrderReceived(full).catch((e) => console.error('Order email error:', e.message))
      notifyAdminNewOrder(full).catch((e) => console.error('Admin email error:', e.message))
    }
    res.status(201).json(order)
  } catch (error) {
    await restoreStock(req.store._id, reserved).catch(() => {})
    res.status(400).json({ message: error.message })
  }
}

export const getMyOrders = async (req, res) => {
  try {
    const orders = await Order.find(inStore(req, { user: req.user._id })).sort({ createdAt: -1 })
    res.json(orders)
  } catch (error) {
    res.status(500).json({ message: error.message })
  }
}

export const getOrderById = async (req, res) => {
  try {
    const order = await Order.findOne(byId(req)).populate('user', 'name email')

    if (!order) return res.status(404).json({ message: 'Order not found' })

    if (String(order.user?._id || order.user) !== String(req.user._id) && !canManageStore(req.user, req.store)) {
      return res.status(403).json({ message: 'Not authorized' })
    }

    res.json(order)
  } catch (error) {
    res.status(500).json({ message: error.message })
  }
}

export const getAllOrders = async (req, res) => {
  try {
    const orders = await Order.find(inStore(req)).populate('user', 'name email').sort({ createdAt: -1 })
    res.json(orders)
  } catch (error) {
    res.status(500).json({ message: error.message })
  }
}

export const getOrdersByUserId = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.userId)) return res.json([])
    const orders = await Order.find(inStore(req, { user: req.params.userId })).sort({ createdAt: -1 })
    res.json(orders)
  } catch (error) {
    res.status(500).json({ message: error.message })
  }
}

export const updateOrderStatus = async (req, res) => {
  try {
    const { status, note, tracking } = req.body

    if (status && !STATUSES.includes(status)) {
      return res.status(400).json({ message: 'Invalid status' })
    }

    const order = await Order.findOne(byId(req)).populate('user', 'name email')
    if (!order) return res.status(404).json({ message: 'Order not found' })

    if (order.status === 'cancelled') {
      return res.status(400).json({ message: 'Cancelled orders cannot be changed' })
    }

    // (pay-on-delivery orders are sent out first and paid when they arrive)
    if (status && NEEDS_PAYMENT.includes(status) && !order.isPaid && order.paymentMethod !== 'delivery') {
      return res.status(400).json({ message: 'This order has not been paid yet' })
    }

    const wasReady = Boolean(order.tracking?.readyForPickupAt)

    if (tracking) {
      for (const key of [
        'courier',
        'trackingNumber',
        'trackingUrl',
        'riderPhone',
        'estimatedDelivery',
        'readyForPickupAt',
        'pickupNote',
      ]) {
        if (tracking[key] !== undefined) order.tracking[key] = tracking[key] || undefined
      }
    }

    const changed = status && status !== order.status

    if (changed) {
      if (status === 'cancelled') await restoreStock(req.store._id, order.items)
      order.status = status
      if (status === 'delivered') order.deliveredAt = new Date()
      order.statusHistory.push({ status, note: note || '', at: new Date() })
    }

    await order.save()

    if (changed && NOTIFY.includes(status)) {
      sendStatusUpdate(order).catch((e) => console.error('Status email error:', e.message))
    }

    // Marking a paid pickup order ready tells the customer. If the status was
    // also set to "shipped" in the same save, that email already says the same
    // thing, so don't send it twice.
    const nowReady = Boolean(order.tracking?.readyForPickupAt)
    const statusEmailCoversIt = changed && status === 'shipped'
    if (order.deliveryMethod === 'pickup' && order.isPaid && !wasReady && nowReady && !statusEmailCoversIt) {
      sendPickupReady(order).catch((e) => console.error('Pickup email error:', e.message))
    }

    res.json(order)
  } catch (error) {
    res.status(400).json({ message: error.message })
  }
}

export const cancelMyOrder = async (req, res) => {
  try {
    // Atomic: only the owner, only while pending and unpaid
    const order = await Order.findOneAndUpdate(
      { ...byId(req), user: req.user._id, status: 'pending', isPaid: false, paymentProcessing: { $ne: true } },
      {
        $set: { status: 'cancelled' },
        $push: { statusHistory: { status: 'cancelled', note: 'Cancelled by customer', at: new Date() } },
      },
      { returnDocument: 'after' }
    )

    if (!order) {
      return res.status(400).json({ message: 'This order can no longer be cancelled' })
    }

    await restoreStock(req.store._id, order.items)
    res.json(order)
  } catch (error) {
    res.status(500).json({ message: error.message })
  }
}
// PUT /api/orders/:id/mark-paid  (shop admin)
// For bank transfer and pay-on-delivery orders: the merchant confirms the
// money arrived. Same rules as a Paystack payment (stock, late payments, emails).
export const markManualPaid = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Order not found' })
    const order = await Order.findOne(byId(req, req.params.id))
    if (!order) return res.status(404).json({ message: 'Order not found' })
    if (!['transfer', 'delivery'].includes(order.paymentMethod)) {
      return res.status(400).json({ message: 'Paystack orders are marked paid automatically' })
    }
    if (order.isPaid) return res.status(400).json({ message: 'This order is already paid' })
    const reference = `${order.paymentMethod}-${Date.now()}`
    const result = await markOrderPaid(req.store._id, order._id, reference, Math.round(order.totalPrice * 100), { adminAlready: true })
    res.json(result.order)
  } catch (error) {
    console.error('markManualPaid:', error)
    res.status(500).json({ message: 'Something went wrong. Please try again.' })
  }
}
