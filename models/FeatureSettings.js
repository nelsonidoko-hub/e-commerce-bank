import mongoose from 'mongoose'
import { tenantPlugin } from '../utils/tenant.js'

// Optional extras a shop can switch on: a newsletter and bookings.
// One document per shop, made the first time the owner opens either page.
const str = (value = '') => ({ type: String, default: value, trim: true })

function dayFields() {
  const fields = {}
  for (const day of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
    fields[`${day}Open`] = str('09:00')
    fields[`${day}Close`] = str('17:00')
    fields[`${day}Closed`] = { type: Boolean, default: day === 'sun' }
  }
  return fields
}

const featureSchema = new mongoose.Schema(
  {
    newsletter: {
      enabled: { type: Boolean, default: false },
      heading: str('Join our newsletter'),
      text: str('New arrivals, offers and news. No spam, unsubscribe any time.'),
      buttonLabel: str('Subscribe'),
      // A small signup box in the footer of every page
      showInFooter: { type: Boolean, default: true },
      // Emails sent today, so one shop can't use up the platform's sending allowance
      usageDay: str(''),
      usageSent: { type: Number, default: 0 },
    },
    bookings: {
      enabled: { type: Boolean, default: false },
      // What the button and menu link say: "Book now", "Reserve a table" ...
      label: str('Book now'),
      intro: str(''),
      timezone: str('Africa/Lagos'),
      // Minutes between start times
      step: { type: Number, default: 30, min: 5, max: 240 },
      // How soon a customer can book: 2 = not within the next 2 hours
      leadHours: { type: Number, default: 2, min: 0, max: 720 },
      // How far ahead the calendar goes
      maxDaysAhead: { type: Number, default: 30, min: 1, max: 365 },
      // false = new bookings wait for the owner to confirm them
      autoConfirm: { type: Boolean, default: true },
      // Customers can cancel online until this many hours before
      cancelHours: { type: Number, default: 12, min: 0, max: 720 },
      // Days off: holidays, travel ('YYYY-MM-DD')
      closedDates: { type: [String], default: [] },
      ...dayFields(),
    },
  },
  { timestamps: true }
)

featureSchema.plugin(tenantPlugin, { storeIndex: false })
featureSchema.index({ store: 1 }, { unique: true })

const FeatureSettings = mongoose.model('FeatureSettings', featureSchema)
export default FeatureSettings
