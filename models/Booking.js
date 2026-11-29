import mongoose from 'mongoose'
import { tenantPlugin } from '../utils/tenant.js'

// A customer's reservation or appointment.
//   pending    waiting for the shop to confirm (when auto-confirm is off)
//   confirmed  booked
//   cancelled  by the customer or the shop; its place is free again
//   completed  it happened
//   no_show    the customer didn't come
const bookingSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true },
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'BookableService', required: true },
    // Copied, so old bookings still read right after the service changes
    serviceName: { type: String, default: '' },
    kind: { type: String, default: 'appointment' },
    price: { type: Number, default: 0 },
    date: { type: String, required: true }, // 'YYYY-MM-DD' in the shop's time zone
    time: { type: String, required: true }, // 'HH:MM'
    start: { type: Date, required: true },
    duration: { type: Number, required: true },
    partySize: { type: Number, default: 1, min: 1 },
    // The calendar this booking takes places from, and which time slots
    slotKey: { type: String, required: true },
    slots: { type: [Date], default: [] },
    customer: {
      name: { type: String, required: true, trim: true },
      email: { type: String, default: '', lowercase: true, trim: true },
      phone: { type: String, default: '', trim: true },
    },
    note: { type: String, default: '', trim: true, maxlength: 500 },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'cancelled', 'completed', 'no_show'],
      default: 'confirmed',
    },
    // 'online' (the shop's booking page) or 'admin' (walk-in, phone)
    source: { type: String, enum: ['online', 'admin'], default: 'online' },
    // Lets the customer see and cancel it from their email link
    manageToken: { type: String, required: true },
    cancelledBy: { type: String, default: '' },
    history: { type: [{ status: String, note: String, at: Date }], default: [] },
  },
  { timestamps: true }
)

bookingSchema.plugin(tenantPlugin)
bookingSchema.index({ store: 1, reference: 1 }, { unique: true })
bookingSchema.index({ store: 1, start: 1 })

const Booking = mongoose.model('Booking', bookingSchema)
export default Booking
