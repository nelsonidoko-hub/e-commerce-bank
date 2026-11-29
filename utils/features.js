import FeatureSettings from '../models/FeatureSettings.js'
import { upsertSafely } from './tenant.js'
import { TIME, validDate, validTimezone } from './bookingTime.js'

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

export class FeatureError extends Error {}

// The shop's newsletter and booking settings, made with defaults the first time
export async function getFeatures(storeId) {
  const found = await FeatureSettings.findOne({ store: storeId })
  if (found) return found
  return upsertSafely(() =>
    FeatureSettings.findOneAndUpdate({ store: storeId }, { $setOnInsert: { store: storeId } }, { upsert: true, new: true, returnDocument: 'after' })
  )
}

// What the storefront needs: is it on, and the words to show
export function publicFeatures(doc) {
  const n = doc?.newsletter || {}
  const b = doc?.bookings || {}
  return {
    newsletter: {
      enabled: Boolean(n.enabled),
      heading: n.heading || 'Join our newsletter',
      text: n.text || '',
      buttonLabel: n.buttonLabel || 'Subscribe',
      showInFooter: n.showInFooter !== false,
    },
    bookings: { enabled: Boolean(b.enabled), label: b.label || 'Book now' },
  }
}

const text = (value, max, label) => {
  const out = String(value ?? '').trim()
  if (out.length > max) throw new FeatureError(`${label} can be at most ${max} characters`)
  return out
}
const whole = (value, min, max, label) => {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n) || n < min || n > max) throw new FeatureError(`${label} must be from ${min} to ${max}`)
  return n
}

export function cleanNewsletterConfig(input = {}) {
  const out = {}
  if (input.enabled !== undefined) out.enabled = Boolean(input.enabled)
  if (input.showInFooter !== undefined) out.showInFooter = Boolean(input.showInFooter)
  if (input.heading !== undefined) out.heading = text(input.heading, 80, 'Heading')
  if (input.text !== undefined) out.text = text(input.text, 300, 'Text')
  if (input.buttonLabel !== undefined) out.buttonLabel = text(input.buttonLabel, 30, 'Button text') || 'Subscribe'
  return out
}

export function cleanBookingConfig(input = {}) {
  const out = {}
  for (const key of ['enabled', 'autoConfirm']) if (input[key] !== undefined) out[key] = Boolean(input[key])
  if (input.label !== undefined) out.label = text(input.label, 30, 'Button text') || 'Book now'
  if (input.intro !== undefined) out.intro = text(input.intro, 600, 'Intro')
  if (input.timezone !== undefined) {
    const tz = String(input.timezone).trim()
    if (validTimezone(tz) !== tz) throw new FeatureError('Unknown time zone')
    out.timezone = tz
  }
  if (input.step !== undefined) {
    out.step = whole(input.step, 5, 240, 'Time between start times')
  }
  if (input.leadHours !== undefined) out.leadHours = whole(input.leadHours, 0, 720, 'Notice needed')
  if (input.maxDaysAhead !== undefined) out.maxDaysAhead = whole(input.maxDaysAhead, 1, 365, 'Days ahead')
  if (input.cancelHours !== undefined) out.cancelHours = whole(input.cancelHours, 0, 720, 'Cancel notice')
  if (input.closedDates !== undefined) {
    if (!Array.isArray(input.closedDates)) throw new FeatureError('Days off must be a list')
    const days = [...new Set(input.closedDates.map((d) => String(d).trim()))]
    if (days.length > 200) throw new FeatureError('At most 200 days off')
    for (const d of days) if (!validDate(d)) throw new FeatureError(`${d} is not a date`)
    out.closedDates = days.sort()
  }
  for (const day of DAYS) {
    for (const part of ['Open', 'Close']) {
      const key = `${day}${part}`
      if (input[key] === undefined) continue
      const value = String(input[key]).trim()
      if (!TIME.test(value)) throw new FeatureError(`${key} must be a time like 09:00`)
      out[key] = value
    }
    if (input[`${day}Closed`] !== undefined) out[`${day}Closed`] = Boolean(input[`${day}Closed`])
  }
  return out
}

// { a: 1 } under 'bookings' -> { 'bookings.a': 1 }, so other fields stay
export const nested = (prefix, data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [`${prefix}.${k}`, v]))
