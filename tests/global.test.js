// Selling abroad: a shop's currency, Stripe card payments (the shop's own
// Stripe account), delivery to other countries, and merchants paying for
// their plan in US dollars.
//
//   npm run test:global
//
// Same rules as the other suites: MONGO_URI_TEST must be a throwaway database
// whose name contains "test". It is wiped.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import dotenv from 'dotenv'

// Fake keys, built in pieces so GitHub's secret scanner doesn't mistake them for real ones
const FAKE_PLATFORM_KEY = 'sk_' + 'test_' + 'platform'.repeat(3)
const FAKE_SHOP_KEY = 'sk_' + 'test_' + 'bola'.repeat(5)
const FAKE_HOOK = 'whsec' + '_' + 'test'.repeat(5)
const FAKE_WRONG_HOOK = 'whsec' + '_' + 'wrong'.repeat(4)

const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const imp = (p) => import(pathToFileURL(path.join(root, p)).href)
dotenv.config({ path: path.join(root, '.env') })
Object.assign(process.env, {
  JWT_SECRET: 'x'.repeat(40),
  SETTINGS_ENCRYPTION_KEY: 'k'.repeat(40),
  PLATFORM_DOMAIN: 'shopsy.ng',
  NODE_ENV: 'production',
  PLAN_BASIC_PRICE: '5000',
  PLAN_PRO_PRICE: '12000',
  PLAN_BASIC_PRICE_USD: '',
  PLAN_PRO_PRICE_USD: '',
  PLATFORM_PAYSTACK_SECRET_KEY: FAKE_PLATFORM_KEY,
  API_URL: 'https://api.shopsy.ng',
  RESEND_API_KEY: 'test',
  BREVO_API_KEY: '',
})

// ---------- fake Stripe and Paystack ----------
// sessions: what Stripe "knows"; calls: what was asked of it
const stripe = { sessions: new Map(), intents: new Map(), calls: [], keys: new Set([FAKE_SHOP_KEY]) }
const paystackCalls = []
function parseForm(body) {
  if (typeof body !== 'string') return body || {}
  return Object.fromEntries(new URLSearchParams(body))
}
function fakeApi(method, url, body, opts) {
  const auth = opts?.headers?.Authorization || opts?.headers?.authorization || ''
  if (url.includes('stripe')) {
    const key = auth.replace('Bearer ', '')
    stripe.calls.push({ method, url, body: parseForm(body), key })
    if (!stripe.keys.has(key)) {
      const err = new Error('401')
      err.response = { status: 401, data: { error: { message: 'Invalid API Key provided' } } }
      throw err
    }
    if (method === 'post' && url.endsWith('/v1/checkout/sessions')) {
      const f = parseForm(body)
      const id = `cs_test_${crypto.randomBytes(8).toString('hex')}`
      const session = {
        id,
        url: `https://checkout.stripe.test/${id}`,
        payment_status: 'unpaid',
        amount_total: Number(f['line_items[0][price_data][unit_amount]']),
        currency: f['line_items[0][price_data][currency]'],
        metadata: { orderId: f['metadata[orderId]'], storeId: f['metadata[storeId]'] },
        payment_intent: `pi_${id.slice(8)}`,
        form: f,
      }
      stripe.sessions.set(id, session)
      return { data: session }
    }
    if (method === 'get' && url.includes('/v1/checkout/sessions/')) {
      const id = decodeURIComponent(url.split('/').pop())
      const s = stripe.sessions.get(id)
      if (!s) {
        const err = new Error('404')
        err.response = { status: 404, data: { error: { message: 'No such checkout.session' } } }
        throw err
      }
      return { data: s }
    }
    if (method === 'get' && url.includes('/v1/payment_intents/')) {
      const id = decodeURIComponent(url.split('/').pop())
      return { data: stripe.intents.get(id) || { id, status: 'requires_payment_method' } }
    }
    if (method === 'get' && url.endsWith('/v1/balance')) return { data: { object: 'balance' } }
    return { data: {} }
  }
  // Paystack (platform billing)
  paystackCalls.push({ method, url, body })
  if (url.includes('/transaction/initialize')) return { data: { data: { authorization_url: 'https://checkout.paystack.test/x' } } }
  return { data: { status: true, data: {} } }
}

const mg = await import('mongoose')
const mongoose = mg.default
const FAKE = typeof mg.__reset === 'function'
let server
if (FAKE) {
  globalThis.__axios = async (method, url, body, opts) => fakeApi(method, url, body, opts)
  process.env.STRIPE_API_URL = 'https://api.stripe.test'
  process.env.PAYSTACK_API_URL = 'https://api.paystack.test'
} else {
  const uri = process.env.MONGO_URI_TEST || ''
  if (!uri || !/test/i.test(uri.split('?')[0].split('/').pop() || '')) {
    console.error('Set MONGO_URI_TEST to a throwaway database whose name contains "test". It will be wiped.')
    process.exit(1)
  }
  await mongoose.connect(uri)
  server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const which = req.url.startsWith('/stripe') ? 'https://stripe' : 'https://paystack'
      const url = which + req.url.replace(/^\/(stripe|paystack)/, '')
      let body = raw
      if (raw && req.headers['content-type']?.includes('json')) body = JSON.parse(raw)
      Promise.resolve()
        .then(() => fakeApi(req.method.toLowerCase(), url, body, { headers: { Authorization: req.headers.authorization } }))
        .then((r) => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(r.data))
        })
        .catch((e) => {
          res.writeHead(e.response?.status || 500, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(e.response?.data || {}))
        })
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  process.env.STRIPE_API_URL = `${base}/stripe`
  process.env.PAYSTACK_API_URL = `${base}/paystack`
}
const emails = []
globalThis.fetch = async (url, opts) => (emails.push(JSON.parse(opts.body)), { ok: true, text: async () => '' })

const Store = (await imp('models/Store.js')).default
const Product = (await imp('models/Product.js')).default
const Order = (await imp('models/Order.js')).default
const BillingPayment = (await imp('models/BillingPayment.js')).default
const { resolveStore, storeOpen, forgetStore } = await imp('middleware/storeMiddleware.js')
const { protect, admin } = await imp('middleware/authMiddleware.js')
const PL = await imp('controllers/platformController.js')
const A = await imp('controllers/authController.js')
const O = await imp('controllers/orderController.js')
const PAY = await imp('controllers/paymentController.js')
const ST = await imp('controllers/stripeController.js')
const PS = await imp('controllers/paymentSettingsController.js')
const S = await imp('controllers/settingsController.js')
const B = await imp('utils/billing.js')
const M = await imp('utils/money.js')
const { stripeSignatureMatches, clearStripeCache } = await imp('utils/stripeConfig.js')
const { expireUnpaidOrders } = await imp('utils/expireOrders.js')
const T = await imp('utils/transferDetails.js')

let passed = 0
const failures = []
const check = async (n, f) => { try { await f(); passed++ } catch (e) { failures.push(`${n}: ${e.message}`) } }
function request({ host, token, body = {}, params = {}, query = {}, url = '/api/x', headers: extra = {}, rawBody }) {
  const headers = { ...extra }
  if (host) headers['x-store-host'] = host
  if (token) headers.authorization = `Bearer ${token}`
  return { headers, body, params, query, rawBody, ip: '1.1.1.1', path: url.replace(/^\/api/, ''), originalUrl: url, get(h) { return headers[h.toLowerCase()] } }
}
function response() {
  const r = { statusCode: 200 }
  r.status = (c) => ((r.statusCode = c), r)
  r.json = (b) => ((r.body = JSON.parse(JSON.stringify(b ?? null))), r)
  r.sendStatus = (c) => ((r.statusCode = c), r)
  r.set = () => r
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

const DAY = 864e5
const now = Date.now()

if (FAKE) mg.__reset()
else {
  await mongoose.connection.dropDatabase()
  for (const m of Object.values(mongoose.models)) await m.syncIndexes()
}
forgetStore()

const signup = async (name, shopName) =>
  (await run([PL.signup], { body: { acceptTerms: true, name, email: `${name}@x.ng`, password: `${name}-pass-123`, shopName } }, false)).body
const jay = await signup('jay', 'Jay Goods')
const tolu = await signup('tolu', 'Tolu Shop')
for (const slug of ['jay-goods', 'tolu-shop']) await Store.updateOne({ slug }, { $set: { publishedAt: new Date(now - DAY), trialEndsAt: new Date(now + 5 * DAY) } })
forgetStore()
const shop = await Store.findOne({ slug: 'jay-goods' })
const host = 'jay-goods.shopsy.ng'
const product = await Product.create({ store: shop._id, name: 'Leather Wallet', price: 19.99, category: 'misc', image: 'https://img/w.jpg', sizes: [{ size: 'One size', stock: 10 }] })
const cust = (await run([A.registerUser], { host, body: { name: 'Anna', email: 'anna@x.de', password: 'anna-pass-123' } })).body
const settings = (body) => run([protect, admin, S.updateSettings], { host, token: jay.account.token, body })
const stripeSettings = (body) => run([protect, admin, PS.updateStripeSettings], { host, token: jay.account.token, body })
const placeOrder = (shippingAddress, extra = {}) =>
  run([protect, O.createOrder], {
    host,
    token: cust.token,
    body: { items: [{ product: String(product._id), size: 'One size', quantity: 1 }], deliveryMethod: 'ship', shippingAddress: { address: '1 Main St', city: 'Berlin', phone: '+49 30 1234', ...shippingAddress }, ...extra },
  })

await check('money: each currency formats with its own symbol, cents only when needed', () => {
  assert.equal(M.formatMoney(18500, 'NGN'), '₦18,500')
  assert.equal(M.formatMoney(19.99, 'USD'), '$19.99')
  assert.equal(M.formatMoney(12.5, 'EUR'), '€12.50')
  assert.equal(M.formatMoney(-5, 'GBP'), '-£5')
  assert.equal(M.formatMoney(10, 'XYZ'), '₦10', 'unknown currencies fall back to naira')
  assert.equal(M.roundMoney(1.49925, 'EUR'), 1.5)
  assert.equal(M.roundMoney(1499.6, 'NGN'), 1500)
})

await check('a shop picks its currency; Paystack only takes the currencies it settles', async () => {
  assert.equal((await settings({ currency: 'XYZ' })).statusCode, 400)
  const eur = await settings({ currency: 'EUR' })
  assert.equal(eur.statusCode, 400, 'a euro shop on Paystack is refused')
  assert.match(eur.body.message, /Stripe/)
  assert.equal((await settings({ currency: 'USD' })).statusCode, 200, 'Paystack takes dollars')
  const r = await settings({ currency: 'EUR', onlinePayments: 'stripe', address: { country: 'Germany' } })
  assert.equal(r.statusCode, 200, JSON.stringify(r.body))
  assert.equal(r.body.currency, 'EUR')
  assert.equal(r.body.onlinePayments, 'stripe')
  assert.equal((await settings({ onlinePayments: 'paypal' })).statusCode, 400)
  // a European bank account number (IBAN) is fine for a euro shop
  const bank = await settings({ bankTransfer: { enabled: true, bankName: 'Sparkasse', accountNumber: 'DE89 3704 0044 0532 0130 00', accountName: 'Jay Goods' } })
  assert.equal(bank.statusCode, 200, JSON.stringify(bank.body))
  await settings({ bankTransfer: { enabled: false } })
})

await check("Stripe keys: the owner's password, the right kind of key, and never shown back", async () => {
  assert.equal((await stripeSettings({ password: 'wrong', testSecretKey: FAKE_SHOP_KEY })).statusCode, 403)
  assert.equal((await stripeSettings({ password: 'jay-pass-123', testSecretKey: 'pk_test_abcdefabcdefabcdef' })).statusCode, 400, 'a publishable key is refused')
  assert.equal((await stripeSettings({ password: 'jay-pass-123', testWebhookSecret: 'nope' })).statusCode, 400)
  const r = await stripeSettings({ password: 'jay-pass-123', testSecretKey: FAKE_SHOP_KEY, testWebhookSecret: FAKE_HOOK })
  assert.equal(r.statusCode, 200, JSON.stringify(r.body))
  assert.equal(r.body.test.configured, true)
  assert.equal(r.body.test.webhook, true)
  assert.equal(r.body.test.last4, 'bola')
  assert.equal(r.body.webhookUrl, `https://api.shopsy.ng/api/payments/stripe-webhook/${shop._id}`)
  assert.doesNotMatch(JSON.stringify(r.body), /sk_test_bola|whsec_test/)
  const other = await run([protect, admin, PS.getStripeSettings], { host, token: tolu.account.token })
  assert.equal(other.statusCode, 403, "another shop's owner can't see them")
  const t = await run([protect, admin, PS.testStripeConnection], { host, token: jay.account.token, body: {} })
  assert.equal(t.body.ok, true)
  assert.ok(emails.some((e) => /Stripe test key updated/.test(e.html || '')), 'the owner is emailed about the change')
})

await check('the storefront sees its currency and that card payment works', async () => {
  const s = (await run([S.getSettings], { host })).body
  assert.equal(s.currency, 'EUR')
  assert.equal(s.onlinePayments, 'stripe')
  assert.equal(s.paystackReady, true, 'card payment (Stripe) is set up')
})

await check('delivery abroad is refused until the shop switches it on', async () => {
  const r = await placeOrder({ country: 'France' })
  assert.equal(r.statusCode, 400)
  assert.match(r.body.message, /only delivers within Germany/)
  assert.equal((await Product.findOne({ store: shop._id, _id: product._id })).sizes[0].stock, 10, 'no stock held')
})

let orderId
await check('orders: in euros, with cents, home and abroad delivery rates, paid with Stripe', async () => {
  await settings({ shipping: { flatRate: 4.9, internationalEnabled: true, internationalRate: 25 }, tax: { rate: 7.5 } })
  const home = await placeOrder({ country: 'germany ' })
  assert.equal(home.statusCode, 201, JSON.stringify(home.body))
  assert.equal(home.body.currency, 'EUR')
  assert.equal(home.body.paymentMethod, 'stripe')
  assert.equal(home.body.shippingCost, 4.9)
  assert.equal(home.body.taxAmount, 1.5)
  assert.equal(home.body.totalPrice, 26.39)
  const abroad = await placeOrder({ country: 'France' })
  assert.equal(abroad.statusCode, 201, JSON.stringify(abroad.body))
  assert.equal(abroad.body.shippingCost, 25)
  assert.equal(abroad.body.shippingAddress.country, 'France')
  assert.equal(abroad.body.totalPrice, 46.49)
  orderId = home.body._id
})

let sessionId
await check('Stripe checkout: the exact total in cents, in euros, back to the shop', async () => {
  const wrongWay = await run([protect, PAY.initializePayment], { host, token: cust.token, body: { orderId } })
  assert.equal(wrongWay.statusCode, 400, "a Stripe order can't go to Paystack")
  const notYours = await run([protect, ST.createCheckout], { host, token: jay.account.token, body: { orderId } })
  assert.equal(notYours.statusCode, 403)
  const r = await run([protect, ST.createCheckout], { host, token: cust.token, body: { orderId } })
  assert.equal(r.statusCode, 200, JSON.stringify(r.body))
  assert.match(r.body.url, /^https:\/\/checkout\.stripe\.test\//)
  sessionId = r.body.id
  const call = stripe.calls.findLast((c) => c.method === 'post')
  assert.equal(call.key, FAKE_SHOP_KEY, "the shop's own key")
  assert.equal(call.body['line_items[0][price_data][currency]'], 'eur')
  assert.equal(call.body['line_items[0][price_data][unit_amount]'], '2639')
  assert.equal(call.body['metadata[orderId]'], orderId)
  assert.equal(call.body.customer_email, 'anna@x.de')
  assert.equal(call.body.success_url, 'https://jay-goods.shopsy.ng/payment-success?provider=stripe&session_id={CHECKOUT_SESSION_ID}')
})

await check('back from Stripe: unpaid, a made-up session or a wrong amount never marks it paid', async () => {
  assert.equal((await run([protect, ST.verifyCheckout], { host, token: cust.token, params: { sessionId } })).statusCode, 400, 'not paid yet')
  assert.equal((await run([protect, ST.verifyCheckout], { host, token: cust.token, params: { sessionId: '../../v1/balance' } })).statusCode, 400)
  const s = stripe.sessions.get(sessionId)
  Object.assign(s, { payment_status: 'paid', amount_total: 100 })
  assert.equal((await run([protect, ST.verifyCheckout], { host, token: cust.token, params: { sessionId } })).statusCode, 400)
  Object.assign(s, { amount_total: 2639, currency: 'usd' })
  assert.equal((await run([protect, ST.verifyCheckout], { host, token: cust.token, params: { sessionId } })).statusCode, 400, 'the same number in another currency')
  assert.equal((await Order.findOne({ store: shop._id, _id: orderId })).isPaid, false)
})

await check('paid on Stripe: the order is paid, the customer and merchant are emailed in euros', async () => {
  const s = stripe.sessions.get(sessionId)
  Object.assign(s, { currency: 'eur' })
  await Order.updateOne({ store: shop._id, _id: orderId }, { $set: { status: 'pending' }, $unset: { failureReason: 1 } })
  emails.length = 0
  const r = await run([protect, ST.verifyCheckout], { host, token: cust.token, params: { sessionId } })
  assert.equal(r.statusCode, 200, JSON.stringify(r.body))
  assert.equal(r.body.order.isPaid, true)
  assert.equal(r.body.order.paymentReference, s.payment_intent)
  await new Promise((done) => setTimeout(done, 20))
  const mail = emails.find((e) => e.to === 'anna@x.de')
  assert.ok(mail, 'customer emailed')
  assert.match(mail.html, /€26\.39/)
  assert.doesNotMatch(mail.html, /₦/)
})

await check("Stripe's webhook: signed with the shop's secret, recent, and only for that shop's orders", async () => {
  const second = await placeOrder({ country: 'Germany' })
  const id = second.body._id
  const event = { type: 'checkout.session.completed', data: { object: { id: 'cs_test_hook', payment_status: 'paid', amount_total: 2639, currency: 'eur', payment_intent: 'pi_hook', metadata: { orderId: id } } } }
  const raw = JSON.stringify(event)
  const sign = (secret, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`
  const hook = (signature, storeId = String(shop._id)) =>
    run([ST.stripeWebhook], { params: { storeId }, body: event, rawBody: Buffer.from(raw), headers: { 'stripe-signature': signature } }, false)
  assert.equal((await hook(sign(FAKE_WRONG_HOOK))).statusCode, 401)
  assert.equal((await hook(sign(FAKE_HOOK, Math.floor(Date.now() / 1000) - 3600))).statusCode, 401, 'an old event is refused')
  const toluShop = await Store.findOne({ slug: 'tolu-shop' })
  assert.equal((await hook(sign(FAKE_HOOK), String(toluShop._id))).statusCode, 401, 'another shop has no Stripe secret')
  assert.equal((await Order.findOne({ store: shop._id, _id: id })).isPaid, false)
  const ok = await hook(sign(FAKE_HOOK))
  assert.equal(ok.statusCode, 200)
  assert.equal((await Order.findOne({ store: shop._id, _id: id })).isPaid, true)
  assert.equal(stripeSignatureMatches('x', 'garbage', 'whsec_x'), false)
})


await check('transfers abroad: routing number / sort code / IBAN words, Zelle, Venmo and Cash App', async () => {
  assert.deepEqual(T.transferRows({ bankName: 'Chase', accountNumber: '000123456789', bankCode: '021000021', accountName: 'Jay Goods LLC', zelle: 'pay@jay.us' }, 'USD', 'JAY-10001'), [
    ['Bank', 'Chase'], ['Account number', '000123456789'], ['Routing number', '021000021'], ['Account name', 'Jay Goods LLC'], ['Zelle', 'pay@jay.us'], ['Reference / memo', 'JAY-10001'],
  ])
  assert.deepEqual(T.transferRows({ bankName: 'Barclays', accountNumber: '12345678', bankCode: '20-00-00', accountName: 'Jay' }, 'GBP').map((r) => r[0]), ['Bank', 'Account number', 'Sort code', 'Account name'])
  assert.deepEqual(T.transferRows({ bankName: 'Sparkasse', accountNumber: 'DE89370400440532013000', bankCode: 'COBADEFFXXX', accountName: 'Jay' }, 'EUR').map((r) => r[0]), ['Bank', 'IBAN', 'BIC / SWIFT', 'Account name'])
  assert.deepEqual(T.transferRows({ bankName: 'GTBank', accountNumber: '0123456789', accountName: 'Bola' }, 'NGN', 'BOL-1').map((r) => r[0]), ['Bank', 'Account number', 'Account name', 'Narration'], 'Nigerian shops unchanged')
  assert.equal(T.transferTitle({ zelle: 'a@b.co', venmo: '@x' }), 'Zelle or Venmo')
  assert.equal(T.transferTitle({ bankName: 'A', accountNumber: '1234', accountName: 'B', cashApp: '$x' }), 'Bank transfer or Cash App')
})

await check('a US shop can take Zelle / Venmo / Cash App alone; handles are checked and tidied', async () => {
  const r0 = await settings({ currency: 'USD', onlinePayments: 'stripe', address: { country: 'United States' } })
  assert.equal(r0.statusCode, 200, JSON.stringify(r0.body))
  assert.equal((await settings({ bankTransfer: { enabled: true, bankName: '', accountNumber: '', accountName: '' } })).statusCode, 400, 'nothing to pay to')
  assert.equal((await settings({ bankTransfer: { enabled: true, bankName: 'Chase', accountNumber: '', accountName: '' } })).statusCode, 400, 'half the bank details')
  assert.equal((await settings({ bankTransfer: { enabled: false, bankName: '', accountNumber: '', accountName: '' } })).statusCode, 200)
  assert.equal((await settings({ bankTransfer: { zelle: 'not a zelle' } })).statusCode, 400)
  assert.equal((await settings({ bankTransfer: { venmo: 'a b' } })).statusCode, 400)
  assert.equal((await settings({ bankTransfer: { bankCode: '<script>' } })).statusCode, 400)
  assert.equal((await settings({ bankTransfer: { holdHours: 169 } })).statusCode, 400)
  const r = await settings({ bankTransfer: { enabled: true, zelle: 'pay@jay.us', venmo: 'jaygoods', cashApp: 'JayGoods', holdHours: 120 } })
  assert.equal(r.statusCode, 200, JSON.stringify(r.body))
  assert.equal(r.body.bankTransfer.venmo, '@jaygoods')
  assert.equal(r.body.bankTransfer.cashApp, '$JayGoods')
  assert.equal(r.body.bankTransfer.holdHours, 120, 'up to a week for transfers abroad')
  emails.length = 0
  const o = await placeOrder({ country: 'United States', city: 'Austin' }, { paymentMethod: 'transfer' })
  assert.equal(o.statusCode, 201, JSON.stringify(o.body))
  assert.ok(new Date(o.body.expiresAt) - Date.now() > 119 * 3600 * 1000, 'held for 120 hours')
  await new Promise((done) => setTimeout(done, 20))
  const mail = emails.find((e) => e.to === 'anna@x.de' && /how to pay/.test(e.subject || ''))
  assert.ok(mail, 'how-to-pay email')
  for (const w of ['Zelle', 'pay@jay.us', 'Venmo', '@jaygoods', 'Cash App', '$JayGoods', 'Reference / memo']) assert.ok(mail.html.includes(w), w)
  assert.match(mail.html, /by Zelle, Venmo or Cash App/)
  await Order.updateOne({ store: shop._id, _id: o.body._id }, { $set: { status: 'cancelled' } })
  await settings({ bankTransfer: { enabled: false } })
})

let bankOrder
await check('a US bank payment (ACH) through Stripe: kept open while it clears, not cancelled, then paid', async () => {
  const placed = await placeOrder({ country: 'United States' })
  assert.equal(placed.statusCode, 201, JSON.stringify(placed.body))
  bankOrder = placed.body._id
  const c = await run([protect, ST.createCheckout], { host, token: cust.token, body: { orderId: bankOrder } })
  assert.equal(c.statusCode, 200, JSON.stringify(c.body))
  assert.equal((await Order.findOne({ store: shop._id, _id: bankOrder })).stripeSessionId, c.body.id, 'the checkout is kept on the order')
  // the customer picked "US bank account": submitted, not paid yet
  Object.assign(stripe.sessions.get(c.body.id), { status: 'complete', payment_status: 'unpaid' })
  const back = await run([protect, ST.verifyCheckout], { host, token: cust.token, params: { sessionId: c.body.id } })
  assert.equal(back.statusCode, 202, JSON.stringify(back.body))
  assert.equal(back.body.processing, true)
  assert.match(back.body.message, /3 to 5 business days/)
  const held = await Order.findOne({ store: shop._id, _id: bankOrder })
  assert.equal(held.paymentProcessing, true)
  assert.ok(held.expiresAt - Date.now() > 13 * 864e5, 'held about two weeks')
  assert.equal((await run([protect, O.cancelMyOrder], { host, token: cust.token, params: { id: bankOrder } })).statusCode, 400, "can't cancel while the money is on its way")
  assert.equal((await run([protect, ST.createCheckout], { host, token: cust.token, body: { orderId: bankOrder } })).statusCode, 400, 'no second payment')
  // days later the bank clears it (webhook)
  const s = stripe.sessions.get(c.body.id)
  Object.assign(s, { payment_status: 'paid' })
  const event = { type: 'checkout.session.async_payment_succeeded', data: { object: s } }
  const raw = JSON.stringify(event)
  const t = Math.floor(Date.now() / 1000)
  const sig = `t=${t},v1=${crypto.createHmac('sha256', FAKE_HOOK).update(`${t}.${raw}`).digest('hex')}`
  const r = await run([ST.stripeWebhook], { params: { storeId: String(shop._id) }, body: event, rawBody: raw, headers: { 'stripe-signature': sig } }, false)
  assert.equal(r.statusCode, 200)
  const paid = await Order.findOne({ store: shop._id, _id: bankOrder })
  assert.equal(paid.isPaid, true)
  assert.equal(paid.paymentProcessing, false)
})

await check('a bank payment that fails: the order is released and the stock goes back', async () => {
  const before = (await Product.findOne({ store: shop._id, _id: product._id })).sizes[0].stock
  const placed = await placeOrder({ country: 'United States' })
  const id = placed.body._id
  const c = await run([protect, ST.createCheckout], { host, token: cust.token, body: { orderId: id } })
  const s = stripe.sessions.get(c.body.id)
  Object.assign(s, { status: 'complete', payment_status: 'unpaid' })
  await run([protect, ST.verifyCheckout], { host, token: cust.token, params: { sessionId: c.body.id } })
  stripe.intents.set(s.payment_intent, { id: s.payment_intent, status: 'requires_payment_method' })
  const event = { type: 'checkout.session.async_payment_failed', data: { object: s } }
  const raw = JSON.stringify(event)
  const t = Math.floor(Date.now() / 1000)
  const sig = `t=${t},v1=${crypto.createHmac('sha256', FAKE_HOOK).update(`${t}.${raw}`).digest('hex')}`
  await run([ST.stripeWebhook], { params: { storeId: String(shop._id) }, body: event, rawBody: raw, headers: { 'stripe-signature': sig } }, false)
  await expireUnpaidOrders()
  const o = await Order.findOne({ store: shop._id, _id: id })
  assert.equal(o.status, 'cancelled')
  assert.equal((await Product.findOne({ store: shop._id, _id: product._id })).sizes[0].stock, before, 'stock back')
})

await check('no webhook? the expiry job asks Stripe first: paid is kept, clearing waits, abandoned is cancelled', async () => {
  const make = async () => {
    const placed = await placeOrder({ country: 'United States' })
    const c = await run([protect, ST.createCheckout], { host, token: cust.token, body: { orderId: placed.body._id } })
    await Order.updateOne({ store: shop._id, _id: placed.body._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } })
    return { id: placed.body._id, s: stripe.sessions.get(c.body.id) }
  }
  const paidByCard = await make()
  Object.assign(paidByCard.s, { status: 'complete', payment_status: 'paid' })
  const clearing = await make()
  Object.assign(clearing.s, { status: 'complete', payment_status: 'unpaid' })
  stripe.intents.set(clearing.s.payment_intent, { id: clearing.s.payment_intent, status: 'processing' })
  const settled = await make()
  Object.assign(settled.s, { status: 'complete', payment_status: 'unpaid' })
  stripe.intents.set(settled.s.payment_intent, { id: settled.s.payment_intent, status: 'succeeded', amount_received: settled.s.amount_total, currency: 'usd' })
  const abandoned = await make()
  await expireUnpaidOrders()
  const get = (x) => Order.findOne({ store: shop._id, _id: x.id })
  assert.equal((await get(paidByCard)).isPaid, true, 'paid, the customer never came back')
  const c = await get(clearing)
  assert.equal(c.status, 'pending')
  assert.equal(c.paymentProcessing, true)
  assert.ok(c.expiresAt > Date.now(), 'checked again tomorrow')
  assert.equal((await get(settled)).isPaid, true, 'cleared at the bank')
  assert.equal((await get(abandoned)).status, 'cancelled')
})

await check('a Naira shop is unchanged: ₦, Paystack, whole-naira tax', async () => {
  const thost = 'tolu-shop.shopsy.ng'
  const toluShop = await Store.findOne({ slug: 'tolu-shop' })
  const p = await Product.create({ store: toluShop._id, name: 'Ankara Gown', price: 10001, category: 'misc', image: 'https://img/a.jpg', sizes: [{ size: 'M', stock: 3 }] })
  const c = (await run([A.registerUser], { host: thost, body: { name: 'Kemi', email: 'kemi@x.ng', password: 'kemi-pass-123' } })).body
  const r = await run([protect, O.createOrder], { host: thost, token: c.token, body: { items: [{ product: String(p._id), size: 'M', quantity: 1 }], deliveryMethod: 'ship', shippingAddress: { address: '1 Allen Ave', city: 'Ikeja', phone: '0801' } } })
  assert.equal(r.statusCode, 201, JSON.stringify(r.body))
  assert.equal(r.body.currency, 'NGN')
  assert.equal(r.body.paymentMethod, 'paystack')
  assert.equal(r.body.taxAmount, 750, '7.5% of 10,001 rounded to whole naira')
  assert.equal(r.body.shippingAddress.country, 'Nigeria')
})

await check('plan billing in dollars: off until dollar prices are set, then charged and checked in USD', async () => {
  clearStripeCache()
  const fresh = await Store.findById(shop._id)
  await assert.rejects(() => B.startCheckout(fresh, 'basic', 'jay@x.ng', 'USD'), /US dollars is not available/)
  await assert.rejects(() => B.startCheckout(fresh, 'basic', 'jay@x.ng', 'EUR'), /naira or US dollars/)
  process.env.PLAN_BASIC_PRICE_USD = '9'
  process.env.PLAN_PRO_PRICE_USD = '19'
  const q = await B.startCheckout(fresh, 'basic', 'jay@x.ng', 'USD')
  assert.equal(q.currency, 'USD')
  assert.equal(q.amount, 9)
  const init = paystackCalls.findLast((c) => c.url.includes('/transaction/initialize'))
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
  assert.equal(body.amount, 900)
  assert.equal(body.currency, 'USD')
  const pending = await BillingPayment.findOne({ reference: q.reference })
  assert.equal(pending.currency, 'USD')
  // the same 900 in naira is refused
  const wrong = await B.applyPayment(q.reference, { status: 'success', amount: 900, currency: 'NGN' })
  assert.equal(wrong.ok, false)
  const q2 = await B.startCheckout(fresh, 'basic', 'jay@x.ng', 'USD')
  const right = await B.applyPayment(q2.reference, { status: 'success', amount: 900, currency: 'USD', customer: { email: 'jay@x.ng' } })
  assert.equal(right.ok, true)
  const after = await Store.findById(shop._id)
  assert.equal(after.plan, 'basic')
  assert.equal(after.billing.currency, 'USD', 'renewals go on in dollars')
  const summary = B.billingSummary(after)
  assert.deepEqual(summary.usdPrices, { basic: 9, pro: 19 })
  assert.equal(summary.billingCurrency, 'USD')
  assert.ok(summary.upgradeQuoteUsd >= 1)
  await new Promise((done) => setTimeout(done, 20))
  assert.ok(emails.some((e) => /Receipt: \$9 /.test(e.subject || '')), 'the receipt is in dollars')
})


await check('installable app: each shop installs as itself (name, colour, logo), its admin as a second app, the platform as EhiStore', async () => {
  const SEO = await imp('utils/seo.js')
  const Logo = (await imp('models/Logo.js')).default
  const toluShop = await Store.findOne({ slug: 'tolu-shop' })
  const plain = await SEO.manifestFor({ host: 'tolu-shop.shopsy.ng' })
  assert.equal(plain.name, 'Tolu Shop')
  assert.equal(plain.start_url, '/')
  assert.equal(plain.display, 'standalone')
  assert.ok(plain.icons.every((i) => i.src.startsWith('/icons/shop-')), 'no logo: the default shop icon')
  assert.ok(plain.icons.some((i) => i.purpose === 'maskable') && plain.icons.some((i) => i.sizes === '512x512'))
  await Logo.create({ store: toluShop._id, imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/tolu/logo.png', altText: 'Tolu' })
  const withLogo = await SEO.manifestFor({ host: 'tolu-shop.shopsy.ng' })
  assert.equal(withLogo.icons[1].src, 'https://res.cloudinary.com/demo/image/upload/c_pad,w_512,h_512,b_white,f_png/v1/tolu/logo.png')
  assert.match(withLogo.icons[2].src, /c_pad,w_340,h_340,b_white\/c_pad,w_512,h_512/)
  assert.match(withLogo.appleIcon, /w_180,h_180/)
  const admin = await SEO.manifestFor({ host: 'tolu-shop.shopsy.ng', app: 'admin' })
  assert.equal(admin.name, 'Tolu Shop Admin')
  assert.equal(admin.start_url, '/admin')
  assert.equal(admin.scope, '/admin')
  assert.notEqual(admin.id, withLogo.id, 'two separate apps')
  const platform = await SEO.manifestFor({ host: 'shopsy.ng' })
  assert.equal(platform.start_url, '/')
  assert.ok(platform.icons[0].src.startsWith('/icons/platform-'))
  assert.equal(SEO.squareIcon('https://evil.example/x.png', 192), '', 'only Cloudinary pictures are turned into icons')
  const res = response()
  await (await imp('controllers/seoController.js')).getManifest(request({ host: 'jay-goods.shopsy.ng', query: { app: 'admin' } }), res)
  assert.equal(res.body.name, 'Jay Goods Admin')
})

await check('routes are wired: Stripe checkout and settings need a login, the webhook comes before the shop lookup', async () => {
  const fs = await import('node:fs')
  const pay = fs.readFileSync(path.join(root, 'routes/paymentRoutes.js'), 'utf8')
  assert.match(pay, /router\.post\('\/stripe\/checkout', protect, createCheckout\)/)
  assert.match(pay, /router\.get\('\/stripe\/verify\/:sessionId', protect, verifyCheckout\)/)
  const ps = fs.readFileSync(path.join(root, 'routes/paymentSettingsRoutes.js'), 'utf8')
  assert.match(ps, /router\.use\(protect, admin\)/)
  assert.match(ps, /router\.put\('\/stripe', paymentSettingsLimiter, updateStripeSettings\)/)
  const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8')
  assert.ok(app.indexOf("'/api/payments/stripe-webhook/:storeId'") > 0)
  assert.ok(app.indexOf("'/api/payments/stripe-webhook/:storeId'") < app.indexOf("app.use('/api', resolveStore"), 'before the shop lookup')
})

console.log(`${FAKE ? '[in-memory] ' : '[MongoDB] '}${passed} passed, ${failures.length} failed`)
for (const f of failures) console.log('  FAIL', f)
if (!FAKE) {
  await mongoose.connection.dropDatabase()
  await mongoose.disconnect()
  server.close()
}
process.exit(failures.length ? 1 : 0)