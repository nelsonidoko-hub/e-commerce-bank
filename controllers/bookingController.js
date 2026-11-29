import crypto from 'crypto'
import mongoose from 'mongoose'
import Booking from '../models/Booking.js'
import BookableService from '../models/BookableService.js'
import SlotHold from '../models/SlotHold.js'
import FeatureSettings from '../models/FeatureSettings.js'
import { inStore, byId } from '../utils/tenant.js'
import { cleanEmail, safeEqual } from '../utils/validate.js'
import { getFeatures, cleanBookingConfig, FeatureError, nested } from '../utils/features.js'
import {
  addDays, calendarKey, coveredSlots, slotAnchor, startTimes, todayIn, validDate, validTimezone, zonedToUtc, TIME,
} from '../utils/bookingTime.js'
import { sendBookingReceived, sendBookingStatus, notifyAdminNewBooking } from '../utils/email.js'

const fail = (res, error) => {
  if (error instanceof FeatureError) return res.status(400).json({ message: error.message })
  console.error('Bookings:', error)
  return res.status(500).json({ message: 'Something went wrong' })
}
const quietly = (promise) => promise.catch((e) => console.error('Booking email failed:', e.message))

const PUBLIC_SERVICE = 'name description image kind duration price priceNote maxParty capacity'
const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const newReference = () => `BK-${Array.from(crypto.randomBytes(6), (b) => REF_CHARS[b % REF_CHARS.length]).join('')}`

const configOf = (features) => {
  const b = features.bookings?.toObject ? features.bookings.toObject() : { ...(features.bookings || {}) }
  b.timezone = validTimezone(b.timezone)
  return b
}

// ---------- places in a time slot ----------

// Places already taken in each slot of a calendar, between two moments
async function takenBetween(storeId, key, from, to) {
  const holds = await SlotHold.find({ store: storeId, key, start: { $gte: from, $lt: to } }).lean()
  return new Map(holds.map((h) => [h.start.getTime(), h.count]))
}

// Take `size` places in every slot, all or nothing
async function reserve(storeId, key, slots, size, capacity) {
  const done = []
  for (const start of slots) {
    try {
      const hold = await SlotHold.findOneAndUpdate(
        { store: storeId, key, start, count: { $lte: capacity - size } },
        { $inc: { count: size } },
        { upsert: true, new: true, returnDocument: 'after' }
      )
      if (!hold) throw Object.assign(new Error('full'), { code: 11000 })
      done.push(start)
    } catch (error) {
      // 11000: the slot exists and is too full for the filter to match
      await release(storeId, key, done, size)
      if (error?.code === 11000) return false
      throw error
    }
  }
  return true
}

async function release(storeId, key, slots, size) {
  for (const start of slots) {
    await SlotHold.updateOne({ store: storeId, key, start }, { $inc: { count: -size } })
  }
}

// The start times customers can pick on one day, with places left
async function availability(storeId, config, service, date, now = new Date()) {
  const today = todayIn(config.timezone, now)
  if (!validDate(date) || date < today || date > addDays(today, config.maxDaysAhead)) return []
  const times = startTimes(config, service.duration, date)
  if (!times.length) return []
  const earliest = now.getTime() + (config.leadHours || 0) * 3600 * 1000
  const key = calendarKey(service)
  const dayStart = zonedToUtc(date, '00:00', config.timezone)
  const taken = await takenBetween(storeId, key, dayStart, new Date(dayStart.getTime() + 26 * 3600 * 1000))
  const anchor = slotAnchor(config, date, config.timezone)
  const out = []
  for (const time of times) {
    const start = zonedToUtc(date, time, config.timezone)
    if (start.getTime() < earliest) continue
    const slots = coveredSlots(start, service.duration, config.step, anchor)
    const busiest = Math.max(0, ...slots.map((s) => taken.get(s.getTime()) || 0))
    const left = service.capacity - busiest
    if (left > 0) out.push({ time, left: service.kind === 'seats' ? Math.min(left, service.maxParty) : left })
  }
  return out
}

// ---------- customers ----------

async function bookingsOn(req) {
  const features = await getFeatures(req.store._id)
  if (!features.bookings?.enabled) return null
  return configOf(features)
}

export const getInfo = async (req, res) => {
  try {
    const config = await bookingsOn(req)
    if (!config) return res.json({ enabled: false })
    const services = await BookableService.find(inStore(req, { active: true })).sort({ position: 1, createdAt: 1 }).select(PUBLIC_SERVICE).lean()
    const today = todayIn(config.timezone)
    // Which days are open at all, so the calendar can grey out the rest
    const openDays = []
    for (let i = 0; i <= config.maxDaysAhead; i++) {
      const d = addDays(today, i)
      if (startTimes(config, 5, d).length) openDays.push(d)
    }
    res.json({ enabled: true, label: config.label, intro: config.intro, timezone: config.timezone, today, maxDaysAhead: config.maxDaysAhead, cancelHours: config.cancelHours, openDays, services })
  } catch (error) {
    fail(res, error)
  }
}

export const getSlots = async (req, res) => {
  try {
    const config = await bookingsOn(req)
    if (!config) return res.status(404).json({ message: 'This shop is not taking bookings' })
    if (!mongoose.isValidObjectId(req.query.service)) return res.status(400).json({ message: 'Choose a service' })
    const service = await BookableService.findOne(inStore(req, { _id: req.query.service, active: true })).lean()
    if (!service) return res.status(404).json({ message: 'That service is not available' })
    const date = String(req.query.date || '')
    if (!validDate(date)) return res.status(400).json({ message: 'Choose a date' })
    res.json({ date, slots: await availability(req.store._id, config, service, date) })
  } catch (error) {
    fail(res, error)
  }
}

// Shared by the customer's booking page and the owner's "Add booking"
async function makeBooking(req, { fromAdmin }) {
  const features = await getFeatures(req.store._id)
  const config = configOf(features)
  if (!fromAdmin && !config.enabled) return { status: 404, message: 'This shop is not taking bookings' }

  const body = req.body || {}
  if (!mongoose.isValidObjectId(body.service)) return { status: 400, message: 'Choose a service' }
  const service = await BookableService.findOne(inStore(req, { _id: body.service, ...(fromAdmin ? {} : { active: true }) })).lean()
  if (!service) return { status: 404, message: 'That service is not available' }

  const date = String(body.date || '')
  const time = String(body.time || '')
  if (!validDate(date) || !TIME.test(time)) return { status: 400, message: 'Choose a day and time' }

  const name = String(body.name || '').trim().slice(0, 80)
  const phone = String(body.phone || '').trim().slice(0, 30)
  const email = body.email ? cleanEmail(body.email) : ''
  if (!name) return { status: 400, message: 'Please enter your name' }
  if (body.email && !email) return { status: 400, message: 'That email address is not valid' }
  if (!fromAdmin && !email) return { status: 400, message: 'Please enter your email, so we can send your booking' }
  if (!fromAdmin && phone.replace(/\D/g, '').length < 7) return { status: 400, message: 'Please enter a phone number the shop can reach you on' }

  const partySize = service.kind === 'seats' ? Math.round(Number(body.partySize) || 1) : 1
  if (partySize < 1 || partySize > service.maxParty) return { status: 400, message: `Bookings are for 1 to ${service.maxParty} people` }
  if (partySize > service.capacity) return { status: 409, message: `At most ${service.capacity} can book the same time` }

  // Customers can only pick a time the calendar offers; the owner can book any time
  if (!fromAdmin) {
    const open = await availability(req.store._id, config, service, date)
    const slot = open.find((s) => s.time === time)
    if (!slot) return { status: 409, message: 'Sorry, that time is no longer available. Please pick another.' }
    if (slot.left < partySize) return { status: 409, message: `Only ${slot.left} ${slot.left === 1 ? 'place is' : 'places are'} left at that time` }
  }

  const start = zonedToUtc(date, time, config.timezone)
  const slots = coveredSlots(start, service.duration, config.step, slotAnchor(config, date, config.timezone))
  const key = calendarKey(service)
  if (!(await reserve(req.store._id, key, slots, partySize, service.capacity))) {
    return { status: 409, message: 'Sorry, that time was just taken. Please pick another.' }
  }

  const status = fromAdmin || config.autoConfirm ? 'confirmed' : 'pending'
  const doc = {
    store: req.store._id,
    service: service._id,
    serviceName: service.name,
    kind: service.kind,
    price: service.price,
    date,
    time,
    start,
    duration: service.duration,
    partySize,
    slotKey: key,
    slots,
    customer: { name, email: email || '', phone },
    note: String(body.note || '').trim().slice(0, 500),
    user: req.user?._id || null,
    status,
    source: fromAdmin ? 'admin' : 'online',
    manageToken: crypto.randomBytes(24).toString('hex'),
    history: [{ status, note: fromAdmin ? 'Added by the shop' : 'Booked online', at: new Date() }],
  }
  let booking
  for (let tries = 0; tries < 3 && !booking; tries++) {
    try {
      booking = await Booking.create({ ...doc, reference: newReference() })
    } catch (error) {
      if (error?.code !== 11000 || tries === 2) {
        await release(req.store._id, key, slots, partySize)
        throw error
      }
    }
  }

  quietly(sendBookingReceived(booking))
  if (!fromAdmin) quietly(notifyAdminNewBooking(booking))
  return { booking }
}

const forCustomer = (b, cancelHours) => ({
  reference: b.reference,
  serviceName: b.serviceName,
  kind: b.kind,
  price: b.price,
  date: b.date,
  time: b.time,
  duration: b.duration,
  partySize: b.partySize,
  status: b.status,
  customer: { name: b.customer?.name },
  canCancel: ['pending', 'confirmed'].includes(b.status) && new Date(b.start).getTime() - Date.now() > (cancelHours || 0) * 3600 * 1000,
  manageToken: b.manageToken,
})

export const createBooking = async (req, res) => {
  try {
    const result = await makeBooking(req, { fromAdmin: false })
    if (!result.booking) return res.status(result.status).json({ message: result.message })
    const features = await getFeatures(req.store._id)
    res.status(201).json(forCustomer(result.booking, features.bookings?.cancelHours))
  } catch (error) {
    fail(res, error)
  }
}

// The customer's own booking, from the link in their email
async function findForCustomer(req) {
  const token = String(req.query.t || req.body?.t || '')
  const reference = String(req.params.reference || '').toUpperCase()
  if (!/^BK-[A-Z0-9]{6}$/.test(reference) || !/^[a-f0-9]{48}$/.test(token)) return null
  const booking = await Booking.findOne(inStore(req, { reference }))
  if (!booking || !safeEqual(booking.manageToken, token)) return null
  return booking
}

export const getMyBooking = async (req, res) => {
  try {
    const booking = await findForCustomer(req)
    if (!booking) return res.status(404).json({ message: 'Booking not found' })
    const features = await getFeatures(req.store._id)
    res.json(forCustomer(booking, features.bookings?.cancelHours))
  } catch (error) {
    fail(res, error)
  }
}

async function cancel(booking, by, note) {
  // Only the first cancel frees the places
  const updated = await Booking.findOneAndUpdate(
    { store: booking.store, _id: booking._id, status: { $in: ['pending', 'confirmed'] } },
    { $set: { status: 'cancelled', cancelledBy: by }, $push: { history: { status: 'cancelled', note, at: new Date() } } },
    { new: true, returnDocument: 'after' }
  )
  if (updated) await release(booking.store, updated.slotKey, updated.slots, updated.partySize)
  return updated
}

export const cancelMyBooking = async (req, res) => {
  try {
    const booking = await findForCustomer(req)
    if (!booking) return res.status(404).json({ message: 'Booking not found' })
    const features = await getFeatures(req.store._id)
    const view = forCustomer(booking, features.bookings?.cancelHours)
    if (!view.canCancel) {
      return res.status(400).json({ message: 'This booking can no longer be cancelled online. Please contact the shop.' })
    }
    const updated = await cancel(booking, 'customer', 'Cancelled by the customer')
    if (updated) {
      quietly(sendBookingStatus(updated))
      quietly(notifyAdminNewBooking(updated))
    }
    res.json(forCustomer(updated || booking, features.bookings?.cancelHours))
  } catch (error) {
    fail(res, error)
  }
}

// ---------- owner ----------

export const getConfig = async (req, res) => {
  try {
    const features = await getFeatures(req.store._id)
    res.json(configOf(features))
  } catch (error) {
    fail(res, error)
  }
}

export const updateConfig = async (req, res) => {
  try {
    const data = cleanBookingConfig(req.body || {})
    await getFeatures(req.store._id)
    await FeatureSettings.updateOne(inStore(req), { $set: nested('bookings', data) })
    return getConfig(req, res)
  } catch (error) {
    fail(res, error)
  }
}

function cleanService(body = {}, creating) {
  const out = {}
  const str = (key, max, label) => {
    if (body[key] === undefined) return
    const v = String(body[key]).trim()
    if (v.length > max) throw new FeatureError(`${label} can be at most ${max} characters`)
    out[key] = v
  }
  const num = (key, min, max, label) => {
    if (body[key] === undefined) return
    const v = Math.round(Number(body[key]))
    if (!Number.isFinite(v) || v < min || v > max) throw new FeatureError(`${label} must be from ${min} to ${max}`)
    out[key] = v
  }
  str('name', 80, 'Name')
  if (creating && !out.name) throw new FeatureError('Give the service a name')
  if (out.name === '') throw new FeatureError('Give the service a name')
  str('description', 500, 'Description')
  str('priceNote', 40, 'Price note')
  str('resource', 60, 'Shared calendar')
  str('image', 500, 'Picture')
  if (out.image && !/^https:\/\/\S+$/.test(out.image)) throw new FeatureError('The picture must be an https:// link')
  if (body.kind !== undefined) {
    if (!['appointment', 'seats'].includes(body.kind)) throw new FeatureError('Choose appointment or seats')
    out.kind = body.kind
  }
  num('duration', 5, 720, 'Length in minutes')
  num('price', 0, 100_000_000, 'Price')
  num('capacity', 1, 500, 'Places at the same time')
  num('maxParty', 1, 500, 'Biggest group')
  num('position', 0, 1000, 'Position')
  if (body.active !== undefined) out.active = Boolean(body.active)
  return out
}

export const listServices = async (req, res) => {
  try {
    res.json(await BookableService.find(inStore(req)).sort({ position: 1, createdAt: 1 }).lean())
  } catch (error) {
    fail(res, error)
  }
}

export const createService = async (req, res) => {
  try {
    const count = await BookableService.countDocuments(inStore(req))
    if (count >= 100) return res.status(400).json({ message: 'A shop can have up to 100 services' })
    const data = cleanService(req.body, true)
    res.status(201).json(await BookableService.create({ position: count, ...data, store: req.store._id }))
  } catch (error) {
    fail(res, error)
  }
}

export const updateService = async (req, res) => {
  try {
    const data = cleanService(req.body, false)
    const service = await BookableService.findOneAndUpdate(byId(req), { $set: data }, { new: true, returnDocument: 'after' })
    if (!service) return res.status(404).json({ message: 'Not found' })
    res.json(service)
  } catch (error) {
    fail(res, error)
  }
}

// Services with bookings coming up are hidden instead, so those bookings still work
export const deleteService = async (req, res) => {
  try {
    const service = await BookableService.findOne(byId(req))
    if (!service) return res.status(404).json({ message: 'Not found' })
    const upcoming = await Booking.countDocuments(inStore(req, { service: service._id, status: { $in: ['pending', 'confirmed'] }, start: { $gte: new Date() } }))
    if (upcoming) {
      service.active = false
      await service.save()
      return res.json({ hidden: true, message: `Hidden from customers. It has ${upcoming} upcoming booking${upcoming === 1 ? '' : 's'}.` })
    }
    await BookableService.deleteOne(byId(req))
    res.json({ deleted: true })
  } catch (error) {
    fail(res, error)
  }
}

export const listBookings = async (req, res) => {
  try {
    const filter = inStore(req)
    const from = validDate(req.query.from) ? req.query.from : null
    const to = validDate(req.query.to) ? req.query.to : null
    if (from || to) filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) }
    if (['pending', 'confirmed', 'cancelled', 'completed', 'no_show'].includes(req.query.status)) filter.status = req.query.status
    const items = await Booking.find(filter).sort({ start: 1 }).limit(500).select('-manageToken -slots').lean()
    const pending = await Booking.countDocuments(inStore(req, { status: 'pending', start: { $gte: new Date() } }))
    res.json({ items, pending })
  } catch (error) {
    fail(res, error)
  }
}

export const addBooking = async (req, res) => {
  try {
    const result = await makeBooking(req, { fromAdmin: true })
    if (!result.booking) return res.status(result.status).json({ message: result.message })
    res.status(201).json(result.booking)
  } catch (error) {
    fail(res, error)
  }
}

const MOVES = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['completed', 'no_show', 'cancelled'],
  completed: ['confirmed'],
  no_show: ['confirmed'],
  cancelled: [],
}

export const setStatus = async (req, res) => {
  try {
    const booking = await Booking.findOne(byId(req))
    if (!booking) return res.status(404).json({ message: 'Not found' })
    const next = String(req.body?.status || '')
    if (!MOVES[booking.status]?.includes(next)) {
      return res.status(400).json({ message: `A ${booking.status.replace('_', '-')} booking can't be marked ${next.replace('_', '-')}` })
    }
    const note = String(req.body?.note || '').trim().slice(0, 300)
    let updated
    if (next === 'cancelled') {
      updated = await cancel(booking, 'shop', note || 'Cancelled by the shop')
      if (!updated) return res.status(409).json({ message: 'It was already cancelled' })
    } else {
      updated = await Booking.findOneAndUpdate(
        { ...byId(req), status: booking.status },
        { $set: { status: next }, $push: { history: { status: next, note, at: new Date() } } },
        { new: true, returnDocument: 'after' }
      )
      if (!updated) return res.status(409).json({ message: 'It changed meanwhile. Refresh and try again.' })
    }
    // Tell the customer when the shop confirms a request or cancels
    if ((booking.status === 'pending' && next === 'confirmed') || next === 'cancelled') quietly(sendBookingStatus(updated))
    const out = updated.toObject()
    delete out.manageToken
    delete out.slots
    res.json(out)
  } catch (error) {
    fail(res, error)
  }
}
