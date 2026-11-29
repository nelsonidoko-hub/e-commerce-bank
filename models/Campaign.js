import mongoose from 'mongoose'
import { tenantPlugin } from '../utils/tenant.js'

// One newsletter email. Written as a draft, then sent to every confirmed
// subscriber a batch at a time by utils/newsletterJob.js.
const campaignSchema = new mongoose.Schema(
  {
    subject: { type: String, required: true, trim: true, maxlength: 150 },
    // Plain text; a blank line starts a new paragraph
    body: { type: String, default: '', maxlength: 10000 },
    image: { type: String, default: '', trim: true },
    buttonLabel: { type: String, default: '', trim: true, maxlength: 40 },
    buttonLink: { type: String, default: '', trim: true },
    status: { type: String, enum: ['draft', 'sending', 'sent'], default: 'draft' },
    // Progress: subscribers are sent to in id order, cursor = the last one done
    cursor: { type: mongoose.Schema.Types.ObjectId, default: null },
    total: { type: Number, default: 0 },
    sentCount: { type: Number, default: 0 },
    failedCount: { type: Number, default: 0 },
    // Waiting for tomorrow's sending allowance
    waiting: { type: Boolean, default: false },
    lockedUntil: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    sentAt: { type: Date, default: null },
  },
  { timestamps: true }
)

campaignSchema.plugin(tenantPlugin)

const Campaign = mongoose.model('Campaign', campaignSchema)
export default Campaign
