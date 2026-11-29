import mongoose from 'mongoose'
import { tenantPlugin } from '../utils/tenant.js'

// Someone on a shop's newsletter list.
//   pending       signed up on the shop, hasn't clicked the confirm link yet
//   subscribed    gets the newsletters
//   unsubscribed  asked to stop. Kept, so they are never emailed again by mistake.
const subscriberSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, default: '', trim: true },
    status: { type: String, enum: ['pending', 'subscribed', 'unsubscribed'], default: 'pending' },
    // 'form' (the shop's signup box) or 'admin' (added by the owner)
    source: { type: String, enum: ['form', 'admin'], default: 'form' },
    // In every email's confirm / unsubscribe link. Only lets someone manage this one entry.
    token: { type: String, required: true },
    confirmSentAt: { type: Date, default: null },
    subscribedAt: { type: Date, default: null },
    unsubscribedAt: { type: Date, default: null },
  },
  { timestamps: true }
)

subscriberSchema.plugin(tenantPlugin)
subscriberSchema.index({ store: 1, email: 1 }, { unique: true })
subscriberSchema.index({ token: 1 }, { unique: true })

const Subscriber = mongoose.model('Subscriber', subscriberSchema)
export default Subscriber
