import Order from '../models/Order.js'
import { restoreStock } from './stock.js'
import { stripeStillOwes } from './stripeSessions.js'

export const HOLD_MINUTES = 30

function expiryCondition() {
  const now = new Date()
  const legacyCutoff = new Date(now.getTime() - HOLD_MINUTES * 60 * 1000)
  return [
    { expiresAt: { $lt: now } },
    // orders created before expiresAt existed
    { expiresAt: { $exists: false }, createdAt: { $lt: legacyCutoff } },
  ]
}

export async function expireUnpaidOrders() {
  // This timer works across every shop on purpose, hence allStores
  // Pay-on-delivery orders are never cancelled for being unpaid
  const stale = await Order.find({
    status: 'pending',
    isPaid: false,
    paymentMethod: { $ne: 'delivery' },
    $or: expiryCondition(),
  })
    .select('_id store paymentMethod stripeSessionId createdAt')
    .setOptions({ allStores: true })

  for (const stale1 of stale) {
    const { _id, store } = stale1
    // A Stripe payment may be paid or still clearing at the bank: ask first
    if (stale1.paymentMethod === 'stripe' && (await stripeStillOwes(stale1).catch(() => false))) continue
    // Atomic claim: only cancels if it is still unpaid AND still expired
    // (a "Pay now" click in the meantime extends expiresAt and wins)
    const order = await Order.findOneAndUpdate(
      { store, _id, status: 'pending', isPaid: false, paymentMethod: { $ne: 'delivery' }, $or: expiryCondition() },
      {
        $set: { status: 'cancelled', expiredAt: new Date() },
        $push: {
          statusHistory: { status: 'cancelled', note: 'Payment not received in time', at: new Date() },
        },
      },
      { returnDocument: 'after' }
    )
    if (order) await restoreStock(store, order.items)
  }

  return stale.length
}

export function startOrderExpiryJob() {
  const run = () =>
    expireUnpaidOrders().catch((e) => console.error('Order expiry error:', e.message))
  run()
  setInterval(run, 5 * 60 * 1000)
}