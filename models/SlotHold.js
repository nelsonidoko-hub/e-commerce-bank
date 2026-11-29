import mongoose from 'mongoose'
import { tenantPlugin } from '../utils/tenant.js'

// How many places are taken in one time slot of one calendar. Bookings add to
// it with one atomic step that only succeeds while there is room, so two
// customers can never both get the last place.
const slotSchema = new mongoose.Schema({
  key: { type: String, required: true },
  start: { type: Date, required: true },
  count: { type: Number, default: 0 },
})

slotSchema.plugin(tenantPlugin, { storeIndex: false })
slotSchema.index({ store: 1, key: 1, start: 1 }, { unique: true })

const SlotHold = mongoose.model('SlotHold', slotSchema)
export default SlotHold
