// Dates and times for bookings, always in the shop's own time zone.
// A booking's day is a plain 'YYYY-MM-DD' and its time 'HH:MM' as the shop
// reads them; `start` is the same moment as a real date for sorting and limits.

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
export const DATE = /^\d{4}-\d{2}-\d{2}$/

export const toMinutes = (time) => {
  const [h, m] = String(time).split(':').map(Number)
  return h * 60 + m
}
export const fromMinutes = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`

export function validTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return 'Africa/Lagos'
  }
}

// A real calendar day, not 2026-02-31
export function validDate(value) {
  if (!DATE.test(String(value || ''))) return false
  const d = new Date(`${value}T12:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export const weekdayOf = (date) => DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]

// The shop's date today
export function todayIn(tz, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: validTimezone(tz), year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

// How far the zone is ahead of UTC at that moment, in ms
function offsetAt(tz, ms) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value])
  )
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second)
  return asUtc - Math.floor(ms / 1000) * 1000
}

// 'YYYY-MM-DD' + 'HH:MM' in the shop's zone -> the real moment
export function zonedToUtc(date, time, tz) {
  const zone = validTimezone(tz)
  const [y, mo, d] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  const guess = Date.UTC(y, mo - 1, d, h, mi)
  let t = guess - offsetAt(zone, guess)
  t = guess - offsetAt(zone, t)
  return new Date(t)
}

// The opening window for that day, in minutes, or null when closed
export function dayWindow(config, date) {
  if ((config.closedDates || []).includes(date)) return null
  const day = weekdayOf(date)
  if (config[`${day}Closed`]) return null
  const open = config[`${day}Open`]
  const close = config[`${day}Close`]
  if (!TIME.test(open || '') || !TIME.test(close || '')) return null
  const o = toMinutes(open)
  const c = toMinutes(close)
  return c > o ? { open: o, close: c } : null
}

// Every start time on that day where the whole service fits before closing
export function startTimes(config, duration, date) {
  const window = dayWindow(config, date)
  if (!window) return []
  const step = Math.max(5, Number(config.step) || 30)
  const out = []
  for (let m = window.open; m + duration <= window.close; m += step) out.push(fromMinutes(m))
  return out
}

// The time slots a booking covers: a 60-minute booking with 30-minute steps
// takes two, so nobody else can start in the middle of it. Slots line up with
// the day's opening time (`anchor`), so a walk-in the owner adds at 9:15 still
// blocks the 9:00 and 9:30 slots it overlaps.
export function coveredSlots(start, duration, step, anchor = start) {
  const size = Math.max(5, Number(step) || 30) * 60 * 1000
  const base = anchor.getTime()
  const end = start.getTime() + duration * 60 * 1000
  const out = []
  for (let t = base + Math.floor((start.getTime() - base) / size) * size; t < end; t += size) out.push(new Date(t))
  return out
}

// Where a day's slots start: its opening time, or midnight on a closed day
export function slotAnchor(config, date, tz) {
  const window = dayWindow(config, date)
  return zonedToUtc(date, window ? fromMinutes(window.open) : '00:00', tz)
}

// Which calendar a service books from (see BookableService.resource)
export const calendarKey = (service) => {
  const shared = String(service.resource || '').trim().toLowerCase()
  return shared ? `r:${shared}` : `s:${service._id}`
}
