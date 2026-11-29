// Newsletter and bookings: signing up, confirming, unsubscribing, sending a
// newsletter within the daily allowance; booking services, never overbooking,
// shared calendars, cancelling, and keeping every shop's data apart.
//
//   npm run test:features
//
// Same rules as the other suites: MONGO_URI_TEST must be a throwaway database
// whose name contains "test". It is wiped.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import dotenv from 'dotenv'

const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const imp = (p) => import(pathToFileURL(path.join(root, p)).href)
dotenv.config({ path: path.join(root, '.env') })
Object.assign(process.env, {
  JWT_SECRET: 'x'.repeat(40),
  SETTINGS_ENCRYPTION_KEY: 'k'.repeat(40),
  PLATFORM_DOMAIN: 'shopsy.ng',
  NODE_ENV: 'production',
  BREVO_API_KEY: 'test-key',
  EMAIL_FROM: 'hello@shopsy.ng',
  API_URL: 'https://api.shopsy.ng',
  NEWSLETTER_DAILY_BASIC: '3',
})

const mg = await import('mongoose')
const mongoose = mg.default
const FAKE = typeof mg.__reset === 'function'
if (!FAKE) {
  const uri = process.env.MONGO_URI_TEST || ''
  if (!uri || !/test/i.test(uri.split('?')[0].split('/').pop() || '')) {
    console.error('Set MONGO_URI_TEST to a throwaway database whose name contains "test". It will be wiped.')
    process.exit(1)
  }
  await mongoose.connect(uri)
}

// The fake email service: every email lands here
const emails = []
globalThis.fetch = async (url, opts) => (emails.push(JSON.parse(opts.body)), { ok: true, status: 201, text: async () => '{}' })
const sentTo = (email) => emails.filter((e) => e.to?.some((t) => t.email === email))
const tokenIn = (email, word) => (JSON.stringify(email).match(new RegExp(`${word}\\?t=([a-f0-9]{48})`)) || [])[1]

const Store = (await imp('models/Store.js')).default
const Subscriber = (await imp('models/Subscriber.js')).default
const SlotHold = (await imp('models/SlotHold.js')).default
const { resolveStore, storeOpen, forgetStore } = await imp('middleware/storeMiddleware.js')
const { protect, admin, optionalLogin } = await imp('middleware/authMiddleware.js')
const PL = await imp('controllers/platformController.js')
const N = await imp('controllers/newsletterController.js')
const B = await imp('controllers/bookingController.js')
const S = await imp('controllers/settingsController.js')
const T = await imp('utils/bookingTime.js')

let passed = 0
const failures = []
const check = async (n, f) => { try { await f(); passed++ } catch (e) { failures.push(`${n}: ${e.stack.split('\n').slice(0, 3).join(' | ')}`) } }
function request({ host, token, body = {}, params = {}, query = {}, url = '/api/x' }) {
  const headers = {}
  if (host) headers['x-store-host'] = host
  if (token) headers.authorization = `Bearer ${token}`
  return { headers, body, params, query, ip: '1.1.1.1', path: url.replace(/^\/api/, ''), originalUrl: url, get(h) { return headers[h.toLowerCase()] } }
}
function response() {
  const r = { statusCode: 200 }
  r.status = (c) => ((r.statusCode = c), r)
  r.json = (b) => ((r.body = JSON.parse(JSON.stringify(b ?? null))), r)
  r.send = (b) => ((r.body = b), r)
  r.setHeader = () => r
  return r
}
async function run(chain, opts, shop = true) {
  const req = request(opts)
  const res = response()
  for (const fn of [...(shop ? [resolveStore, storeOpen] : []), ...chain]) {
    let next = false
    await fn(req, res, () => (next = true))
    if (!next) break
  }
  return res
}

if (FAKE) mg.__reset()
else {
  await mongoose.connection.dropDatabase()
  for (const m of Object.values(mongoose.models)) await m.syncIndexes()
}
forgetStore()

const signup = async (name, shopName) =>
  (await run([PL.signup], { body: { acceptTerms: true, name, email: `${name}@x.ng`, password: `${name}-pass-123`, shopName } }, false)).body
const ada = await signup('ada', 'Ada Nails')
const ben = await signup('ben', 'Ben Grill')
// Both shops live (published, on trial)
for (const slug of [ada.shop.slug, ben.shop.slug]) {
  await Store.updateOne({ slug }, { $set: { publishedAt: new Date(), trialEndsAt: new Date(Date.now() + 7 * 86400000), notifyEmail: `owner@${slug}.ng` } })
}
forgetStore()
const adaHost = `${ada.shop.slug}.shopsy.ng`
const benHost = `${ben.shop.slug}.shopsy.ng`
const owner = (fn, who, opts = {}) => run([protect, admin, fn], { host: who === ben ? benHost : adaHost, token: who.account.token, ...opts })
const visitor = (fn, host, opts = {}) => run([optionalLogin, fn], { host, ...opts })

// ---------------- newsletter ----------------

await check('newsletter is off until the owner switches it on', async () => {
  assert.equal((await visitor(N.subscribe, adaHost, { body: { email: 'ngozi@mail.ng' } })).statusCode, 404)
  const settings = (await run([S.getSettings], { host: adaHost })).body
  assert.equal(settings.features.newsletter.enabled, false)
  const on = await owner(N.updateConfig, ada, { body: { enabled: true, heading: 'Get nail tips' } })
  assert.equal(on.statusCode, 200, JSON.stringify(on.body))
  assert.equal(on.body.enabled, true)
  const after = (await run([S.getSettings], { host: adaHost })).body
  assert.equal(after.features.newsletter.heading, 'Get nail tips')
})

await check('visitors and other shops cannot run the newsletter admin', async () => {
  assert.equal((await run([protect, admin, N.getConfig], { host: adaHost })).statusCode, 401)
  assert.notEqual((await run([protect, admin, N.getConfig], { host: adaHost, token: ben.account.token })).statusCode, 200)
})

await check('signing up sends a confirm link; confirming subscribes', async () => {
  const r = await visitor(N.subscribe, adaHost, { body: { email: ' Ngozi@Mail.ng ', name: 'Ngozi' } })
  assert.equal(r.statusCode, 200)
  const mail = sentTo('ngozi@mail.ng').at(-1)
  assert.ok(mail, 'confirm email sent')
  assert.match(mail.subject, /Confirm/)
  const token = tokenIn(mail, 'newsletter/confirm')
  assert.ok(token)
  assert.equal((await Subscriber.findOne({ store: ada.shop.id || (await Store.findOne({ slug: ada.shop.slug }))._id, email: 'ngozi@mail.ng' })).status, 'pending')
  const c = await visitor(N.confirm, adaHost, { body: { token } })
  assert.equal(c.statusCode, 200)
  assert.equal(c.body.email, 'ngozi@mail.ng')
  // A token belongs to its own shop only
  assert.equal((await visitor(N.confirm, benHost, { body: { token } })).statusCode, 404)
})

await check('signing up again does not spam, and answers the same', async () => {
  const before = emails.length
  const again = await visitor(N.subscribe, adaHost, { body: { email: 'ngozi@mail.ng' } })
  assert.equal(again.statusCode, 200)
  assert.equal(emails.length, before, 'already subscribed: no email')
  await visitor(N.subscribe, adaHost, { body: { email: 'tolu@mail.ng' } })
  await visitor(N.subscribe, adaHost, { body: { email: 'tolu@mail.ng' } })
  assert.equal(sentTo('tolu@mail.ng').length, 1, 'one confirm email per 10 minutes')
  assert.equal((await visitor(N.subscribe, adaHost, { body: { email: 'not-an-email' } })).statusCode, 400)
  const bot = await visitor(N.subscribe, adaHost, { body: { email: 'bot@mail.ng', website: 'spam' } })
  assert.equal(bot.statusCode, 200)
  assert.equal(sentTo('bot@mail.ng').length, 0, 'the hidden field catches bots')
})

await check('the owner adds people only with consent; unsubscribed people stay unsubscribed', async () => {
  assert.equal((await owner(N.addSubscribers, ada, { body: { text: 'a@mail.ng' } })).statusCode, 400)
  const r = await owner(N.addSubscribers, ada, { body: { consent: true, text: 'Amaka, amaka@mail.ng\nbola@mail.ng\nrubbish\nngozi@mail.ng' } })
  assert.equal(r.statusCode, 200, JSON.stringify(r.body))
  assert.deepEqual([r.body.added, r.body.already, r.body.invalid.length], [2, 1, 1])
  const list = (await owner(N.listSubscribers, ada, { query: { status: 'subscribed' } })).body
  assert.equal(list.total, 3)
  assert.equal(list.items.find((s) => s.email === 'amaka@mail.ng').name, 'Amaka')
  // Ben's list is separate
  assert.equal((await owner(N.listSubscribers, ben)).body.total, 0)
})

await check('a newsletter goes to confirmed subscribers only, with an unsubscribe link and header', async () => {
  const draft = await owner(N.saveCampaign, ada, { body: { subject: 'December offers', body: 'Hello!\n\n20% off <b>gel</b> nails.', buttonLabel: 'Book now', buttonLink: '/book' } })
  assert.equal(draft.statusCode, 201, JSON.stringify(draft.body))
  const id = draft.body._id
  const test = await owner(N.testCampaign, ada, { params: { id }, body: { to: 'me@ada.ng' } })
  assert.equal(test.statusCode, 200)
  assert.match(sentTo('me@ada.ng').at(-1).subject, /^\[Test\]/)

  const before = emails.length
  const send = await owner(N.sendCampaign, ada, { params: { id } })
  assert.equal(send.statusCode, 200)
  assert.equal(send.body.total, 3)
  await new Promise((r) => setTimeout(r, 50))
  const out = emails.slice(before)
  const to = out.flatMap((e) => e.to.map((t) => t.email)).sort()
  assert.deepEqual(to, ['amaka@mail.ng', 'bola@mail.ng', 'ngozi@mail.ng'], 'tolu is still pending')
  const one = out[0]
  assert.match(one.htmlContent, /&lt;b&gt;gel&lt;\/b&gt;/, 'owner text is escaped')
  assert.match(one.htmlContent, /unsubscribe\?t=[a-f0-9]{48}/)
  assert.match(one.headers['List-Unsubscribe'], /^<https:\/\/api\.shopsy\.ng\/api\/newsletter-unsubscribe\/[a-f0-9]{48}>$/)
  const list = (await owner(N.listCampaigns, ada)).body
  assert.equal(list[0].status, 'sent')
  assert.equal(list[0].sentCount, 3)
  assert.equal((await owner(N.sendCampaign, ada, { params: { id } })).statusCode, 400, 'cannot send twice')
})

await check('the daily allowance pauses a big send until tomorrow', async () => {
  // Basic shops: 3 a day in this test, all used above
  const draft = (await owner(N.saveCampaign, ada, { body: { subject: 'Second one', body: 'Hi' } })).body
  const before = emails.length
  await owner(N.sendCampaign, ada, { params: { id: draft._id } })
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(emails.length, before, 'nothing sent today')
  const c = (await owner(N.listCampaigns, ada)).body.find((x) => x._id === draft._id)
  assert.equal(c.status, 'sending')
  assert.equal(c.waiting, true)
  const cfg = (await owner(N.getConfig, ada)).body
  assert.deepEqual([cfg.usage.used, cfg.usage.limit], [3, 3])
})

await check('unsubscribing works from the link and from one-click', async () => {
  const mail = sentTo('bola@mail.ng').at(-1)
  const token = tokenIn(mail, 'unsubscribe')
  const r = await visitor(N.unsubscribe, adaHost, { body: { token } })
  assert.equal(r.statusCode, 200)
  const amakaToken = tokenIn(sentTo('amaka@mail.ng').at(-1), 'unsubscribe')
  const res = response()
  await N.oneClickUnsubscribe({ params: { token: amakaToken } }, res)
  assert.equal(res.statusCode, 200)
  const left = (await owner(N.listSubscribers, ada, { query: { status: 'subscribed' } })).body.items.map((s) => s.email)
  assert.deepEqual(left, ['ngozi@mail.ng'])
  // Adding them back by hand does not resubscribe them
  await owner(N.addSubscribers, ada, { body: { consent: true, text: 'bola@mail.ng' } })
  assert.equal((await owner(N.listSubscribers, ada, { query: { status: 'unsubscribed' } })).body.total, 2)
})

await check('the export is a CSV that spreadsheets cannot run as formulas', async () => {
  await owner(N.addSubscribers, ada, { body: { consent: true, text: '=HYPERLINK("x"), evil@mail.ng' } })
  const r = await owner(N.exportSubscribers, ada)
  assert.match(r.body, /^"email","name","status"/)
  assert.match(r.body, /"'=HYPERLINK\(""x""\)"/)
})

// ---------------- bookings ----------------

await check('time zone maths', async () => {
  assert.equal(T.zonedToUtc('2026-12-01', '10:00', 'Africa/Lagos').toISOString(), '2026-12-01T09:00:00.000Z')
  assert.deepEqual(T.startTimes({ tueOpen: '09:00', tueClose: '11:00', step: 30 }, 60, '2026-12-01'), ['09:00', '09:30', '10:00'])
  assert.equal(T.coveredSlots(new Date('2026-12-01T09:00:00Z'), 45, 30).length, 2)
  assert.equal(T.validDate('2026-02-30'), false)
})

// A day well ahead, open, not today: next Tuesday at least 3 days away
const tz = 'Africa/Lagos'
let day = T.addDays(T.todayIn(tz), 3)
while (T.weekdayOf(day) !== 'tue') day = T.addDays(day, 1)

let manicure, pedicure, table
await check('bookings are off until switched on; owner sets hours and services', async () => {
  assert.equal((await visitor(B.getInfo, adaHost)).body.enabled, false)
  assert.equal((await visitor(B.createBooking, adaHost, { body: {} })).statusCode, 404)
  const bad = await owner(B.updateConfig, ada, { body: { tueOpen: '9am' } })
  assert.equal(bad.statusCode, 400)
  const cfg = await owner(B.updateConfig, ada, { body: { enabled: true, label: 'Book a nail fix', tueOpen: '09:00', tueClose: '12:00', step: 30, leadHours: 1, maxDaysAhead: 30 } })
  assert.equal(cfg.statusCode, 200, JSON.stringify(cfg.body))
  manicure = (await owner(B.createService, ada, { body: { name: 'Gel manicure', duration: 60, price: 8000, capacity: 1, resource: 'Nail desk' } })).body
  pedicure = (await owner(B.createService, ada, { body: { name: 'Pedicure', duration: 30, price: 6000, capacity: 1, resource: 'nail desk' } })).body
  assert.ok(manicure._id && pedicure._id)
  assert.equal((await owner(B.createService, ada, { body: { duration: 30 } })).statusCode, 400, 'needs a name')
  const info = (await visitor(B.getInfo, adaHost)).body
  assert.equal(info.enabled, true)
  assert.equal(info.label, 'Book a nail fix')
  assert.equal(info.services.length, 2)
  assert.ok(info.openDays.includes(day))
  assert.equal((await run([S.getSettings], { host: adaHost })).body.features.bookings.enabled, true)
})

await check('slots: only open hours, and the service must fit before closing', async () => {
  const r = await visitor(B.getSlots, adaHost, { query: { service: manicure._id, date: day } })
  assert.deepEqual(r.body.slots.map((s) => s.time), ['09:00', '09:30', '10:00', '10:30', '11:00'])
  let monday = day
  while (T.weekdayOf(monday) !== 'sun') monday = T.addDays(monday, 1)
  assert.deepEqual((await visitor(B.getSlots, adaHost, { query: { service: manicure._id, date: monday } })).body.slots, [], 'Sunday is closed')
  assert.deepEqual((await visitor(B.getSlots, adaHost, { query: { service: manicure._id, date: T.addDays(day, 90) } })).body.slots, [], 'too far ahead')
})

const customer = { name: 'Chioma', email: 'chioma@mail.ng', phone: '08031234567' }
let chiomaBooking
await check('booking a time: confirmed, emails to customer and shop, and that time is gone', async () => {
  const r = await visitor(B.createBooking, adaHost, { body: { service: manicure._id, date: day, time: '10:00', ...customer, note: 'French tips' } })
  assert.equal(r.statusCode, 201, JSON.stringify(r.body))
  chiomaBooking = r.body
  assert.match(r.body.reference, /^BK-[A-Z0-9]{6}$/)
  assert.equal(r.body.status, 'confirmed')
  await new Promise((res) => setTimeout(res, 20))
  assert.match(sentTo('chioma@mail.ng').at(-1).subject, /Booking confirmed/)
  assert.match(sentTo(`owner@${ada.shop.slug}.ng`).at(-1).subject, /New booking/)
  const slots = (await visitor(B.getSlots, adaHost, { query: { service: manicure._id, date: day } })).body.slots.map((s) => s.time)
  // 10:00-11:00 is taken, so 09:30 (runs to 10:30) and 10:30 can't start either
  assert.deepEqual(slots, ['09:00', '11:00'])
})

await check('a shared calendar: the pedicure can not overlap the manicure', async () => {
  const slots = (await visitor(B.getSlots, adaHost, { query: { service: pedicure._id, date: day } })).body.slots.map((s) => s.time)
  assert.deepEqual(slots, ['09:00', '09:30', '11:00', '11:30'])
  const clash = await visitor(B.createBooking, adaHost, { body: { service: pedicure._id, date: day, time: '10:30', ...customer, email: 'x@mail.ng' } })
  assert.equal(clash.statusCode, 409)
})

await check('two customers racing for the last place: only one gets it', async () => {
  const one = { service: pedicure._id, date: day, time: '09:00', name: 'Ife', email: 'ife@mail.ng', phone: '08030000001' }
  const two = { ...one, name: 'Kemi', email: 'kemi@mail.ng', phone: '08030000002' }
  const [a, b] = await Promise.all([visitor(B.createBooking, adaHost, { body: one }), visitor(B.createBooking, adaHost, { body: two })])
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [201, 409])
  const store = await Store.findOne({ slug: ada.shop.slug })
  const holds = await SlotHold.find({ store: store._id }).lean()
  assert.ok(holds.every((h) => h.count <= 1), 'never more than capacity')
})

await check('customer details are checked', async () => {
  const base = { service: manicure._id, date: day, time: '11:00', ...customer }
  assert.equal((await visitor(B.createBooking, adaHost, { body: { ...base, name: '' } })).statusCode, 400)
  assert.equal((await visitor(B.createBooking, adaHost, { body: { ...base, email: '' } })).statusCode, 400)
  assert.equal((await visitor(B.createBooking, adaHost, { body: { ...base, phone: '12' } })).statusCode, 400)
  assert.equal((await visitor(B.createBooking, adaHost, { body: { ...base, time: '11:15' } })).statusCode, 409, 'not a start time')
  assert.equal((await visitor(B.createBooking, adaHost, { body: { ...base, service: String(new mongoose.Types.ObjectId()) } })).statusCode, 404)
})

await check('the customer sees and cancels their booking from the email link; the time frees up', async () => {
  const { reference, manageToken: t } = chiomaBooking
  assert.equal((await visitor(B.getMyBooking, adaHost, { params: { reference }, query: { t: 'f'.repeat(48) } })).statusCode, 404, 'wrong token')
  assert.equal((await visitor(B.getMyBooking, benHost, { params: { reference }, query: { t } })).statusCode, 404, 'other shop')
  const mine = await visitor(B.getMyBooking, adaHost, { params: { reference }, query: { t } })
  assert.equal(mine.body.canCancel, true)
  const c = await visitor(B.cancelMyBooking, adaHost, { params: { reference }, body: { t } })
  assert.equal(c.statusCode, 200)
  assert.equal(c.body.status, 'cancelled')
  const slots = (await visitor(B.getSlots, adaHost, { query: { service: manicure._id, date: day } })).body.slots.map((s) => s.time)
  assert.ok(slots.includes('10:00'), 'free again')
  assert.equal((await visitor(B.cancelMyBooking, adaHost, { params: { reference }, body: { t } })).statusCode, 400, 'once only')
})

await check('seats: a restaurant books groups up to the seats per time', async () => {
  await owner(B.updateConfig, ben, { body: { enabled: true, autoConfirm: false, label: 'Reserve a table', tueOpen: '18:00', tueClose: '22:00', step: 60, leadHours: 0 } })
  table = (await owner(B.createService, ben, { body: { name: 'Dinner table', kind: 'seats', duration: 120, capacity: 10, maxParty: 6 } })).body
  const big = await visitor(B.createBooking, benHost, { body: { service: table._id, date: day, time: '19:00', partySize: 7, ...customer } })
  assert.equal(big.statusCode, 400, 'over the biggest group')
  const a = await visitor(B.createBooking, benHost, { body: { service: table._id, date: day, time: '19:00', partySize: 6, ...customer } })
  assert.equal(a.statusCode, 201)
  assert.equal(a.body.status, 'pending', 'Ben confirms by hand')
  const slots = (await visitor(B.getSlots, benHost, { query: { service: table._id, date: day } })).body.slots
  assert.deepEqual(slots.find((s) => s.time === '19:00').left, 4)
  const b = await visitor(B.createBooking, benHost, { body: { service: table._id, date: day, time: '20:00', partySize: 5, ...customer } })
  assert.equal(b.statusCode, 409, '19:00 booking still sits at 20:00; only 4 seats left')
  // Ada's calendar is untouched by Ben's
  assert.equal((await owner(B.listBookings, ada)).body.items.every((x) => x.serviceName !== 'Dinner table'), true)
})

await check('the owner confirms, completes, cancels; customers are told', async () => {
  const list = (await owner(B.listBookings, ben, { query: { from: day, to: day } })).body
  assert.equal(list.pending, 1)
  const id = list.items[0]._id
  assert.equal((await owner(B.setStatus, ben, { params: { id }, body: { status: 'completed' } })).statusCode, 400, 'confirm first')
  const before = sentTo('chioma@mail.ng').length
  const ok = await owner(B.setStatus, ben, { params: { id }, body: { status: 'confirmed' } })
  assert.equal(ok.statusCode, 200)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(sentTo('chioma@mail.ng').length, before + 1)
  assert.equal((await owner(B.setStatus, ada, { params: { id }, body: { status: 'cancelled' } })).statusCode, 404, "Ada can't touch Ben's booking")
  const cancel = await owner(B.setStatus, ben, { params: { id }, body: { status: 'cancelled', note: 'Kitchen closed' } })
  assert.equal(cancel.body.status, 'cancelled')
  assert.equal(cancel.body.manageToken, undefined)
  const slots = (await visitor(B.getSlots, benHost, { query: { service: table._id, date: day } })).body.slots
  assert.equal(slots.find((s) => s.time === '19:00').left, 6)
})

await check('the owner can add a walk-in at any time; services with bookings are hidden, not deleted', async () => {
  // 09:15 would clash with Ife's 09:00 pedicure on the shared nail desk
  assert.equal((await owner(B.addBooking, ada, { body: { service: manicure._id, date: day, time: '09:15', name: 'Walk-in' } })).statusCode, 409)
  const walkIn = await owner(B.addBooking, ada, { body: { service: manicure._id, date: day, time: '10:15', name: 'Walk-in' } })
  assert.equal(walkIn.statusCode, 201, JSON.stringify(walkIn.body))
  assert.equal(walkIn.body.source, 'admin')
  // 10:15-11:15 overlaps the 10:00, 10:30 and 11:00 slots
  const slots = (await visitor(B.getSlots, adaHost, { query: { service: pedicure._id, date: day } })).body.slots.map((s) => s.time)
  assert.deepEqual(slots, ['09:30', '11:30'])
  assert.equal(T.coveredSlots(new Date('2026-12-01T08:15:00Z'), 60, 30, new Date('2026-12-01T08:00:00Z')).length, 3)
  const del = await owner(B.deleteService, ada, { params: { id: manicure._id } })
  assert.equal(del.body.hidden, true)
  assert.equal((await visitor(B.getInfo, adaHost)).body.services.some((s) => s.name === 'Gel manicure'), false)
  const tmp = (await owner(B.createService, ada, { body: { name: 'Nail art' } })).body
  assert.equal((await owner(B.deleteService, ada, { params: { id: tmp._id } })).body.deleted, true)
})

await check('search engines: /book is listed while bookings are on; private links are not', async () => {
  const SEO = await imp('utils/seo.js')
  const map = await SEO.sitemapFor({ host: adaHost })
  assert.match(map, /ada-nails\.shopsy\.ng\/book</, map.slice(0, 600))
  const meta = await SEO.pageMeta({ host: adaHost, path: '/book' })
  assert.equal(meta.noindex, false)
  assert.match(meta.title, /Book a nail fix/)
  assert.equal((await SEO.pageMeta({ host: adaHost, path: '/booking/BK-ABCDEF' })).noindex, true)
  assert.equal((await SEO.pageMeta({ host: adaHost, path: '/unsubscribe' })).noindex, true)
  assert.match(await SEO.robotsFor({ host: adaHost }), /Disallow: \/booking\//)
})

console.log(`\nFeatures: ${passed} passed, ${failures.length} failed`)
for (const f of failures) console.log('  FAIL', f)
if (!FAKE) await mongoose.disconnect()
process.exit(failures.length ? 1 : 0)
