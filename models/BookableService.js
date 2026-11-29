import mongoose from 'mongoose'
import { tenantPlugin } from '../utils/tenant.js'

// Something customers can book: "Gel manicure (45 min)", "Table for dinner",
// "Barber chair", "Photo session", "Yoga class".
//   kind 'appointment'  one customer per booking; capacity = how many can be
//                       served at the same time (e.g. 2 nail technicians)
//   kind 'seats'        a booking is for a group; capacity = seats per time
//                       slot, and the group size uses that many
const serviceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: '', trim: true, maxlength: 500 },
    image: { type: String, default: '', trim: true },
    kind: { type: String, enum: ['appointment', 'seats'], default: 'appointment' },
    duration: { type: Number, default: 60, min: 5, max: 720 },
    price: { type: Number, default: 0, min: 0 },
    // e.g. "per person", "deposit", "from"
    priceNote: { type: String, default: '', trim: true, maxlength: 40 },
    capacity: { type: Number, default: 1, min: 1, max: 500 },
    // seats only: the biggest group one booking can be for
    maxParty: { type: Number, default: 10, min: 1, max: 500 },
    // Services with the same name here share one calendar, e.g. two nail
    // services done by the same person: "Nail desk". Empty = its own calendar.
    resource: { type: String, default: '', trim: true, maxlength: 60 },
    active: { type: Boolean, default: true },
    position: { type: Number, default: 0 },
  },
  { timestamps: true }
)

serviceSchema.plugin(tenantPlugin)

const BookableService = mongoose.model('BookableService', serviceSchema)
export default BookableService
