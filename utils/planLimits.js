import Product from '../models/Product.js'
import { planFor } from './plans.js'

// Products a shop's plan doesn't cover are never deleted. On Free, the newest
// FREE_PRODUCT_LIMIT products stay on show and the rest are marked
// hiddenByPlan: customers can't see or buy them, the merchant still can.
// Upgrading (or deleting products) brings them back.

// Add to every query that shows products to customers
export const SHOWN = { hiddenByPlan: { $ne: true } }

// Puts the right products on show for the shop's plan right now.
// Returns how many are hidden.
export async function syncProductVisibility(store, now = new Date()) {
  if (!store?._id) return 0
  const limit = planFor(store, now).productLimit
  if (!Number.isFinite(limit)) {
    await Product.updateMany({ store: store._id, hiddenByPlan: true }, { $set: { hiddenByPlan: false } })
    return 0
  }
  const keep = (await Product.find({ store: store._id }).sort({ createdAt: -1, _id: -1 }).limit(limit).select('_id').lean()).map((p) => p._id)
  await Product.updateMany({ store: store._id, _id: { $in: keep }, hiddenByPlan: true }, { $set: { hiddenByPlan: false } })
  await Product.updateMany({ store: store._id, _id: { $nin: keep }, hiddenByPlan: { $ne: true } }, { $set: { hiddenByPlan: true } })
  return Product.countDocuments({ store: store._id, hiddenByPlan: true })
}
