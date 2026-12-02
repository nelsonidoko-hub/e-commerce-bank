// The Support page: contact details from the server settings, and the contact
// form emailing the support inbox (with a copy to the sender).
//
//   npm run test:support
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const imp = (p) => import(pathToFileURL(path.join(root, p)).href)
Object.assign(process.env, {
  PLATFORM_DOMAIN: 'shopsy.ng',
  BREVO_API_KEY: 'test-key',
  EMAIL_FROM: 'EhiStore <hello@shopsy.ng>',
  SUPPORT_WHATSAPP: '+234 801 234 5678',
})
delete process.env.SUPPORT_EMAIL
delete process.env.SUPPORT_INBOX

const emails = []
globalThis.fetch = async (url, opts) => (emails.push(JSON.parse(opts.body)), { ok: true, status: 201, text: async () => '{}', json: async () => ({}) })

const S = await imp('controllers/supportController.js')
let passed = 0
const failures = []
const check = async (n, f) => { try { await f(); passed++ } catch (e) { failures.push(`${n}: ${e.message}`) } }
const call = async (fn, body) => {
  const r = { statusCode: 200 }
  r.status = (c) => ((r.statusCode = c), r)
  r.json = (b) => ((r.body = b), r)
  await fn({ body }, r)
  return r
}

await check('contact details: shown email defaults to support@domain, WhatsApp digits only, form on', async () => {
  const r = await call(S.supportInfo)
  assert.equal(r.body.email, 'support@shopsy.ng')
  assert.equal(r.body.whatsapp, '2348012345678')
  assert.equal(r.body.formOn, true)
  assert.ok(r.body.topics.includes('Plans and billing'))
})
await check('a message goes to the inbox with reply-to set, and a copy to the sender', async () => {
  emails.length = 0
  const r = await call(S.contactSupport, { name: 'Ada', email: 'Ada@Mail.ng', topic: 'Domain', shop: 'ada-styles', message: 'How do I connect my domain <b>please</b>?' })
  assert.equal(r.statusCode, 200)
  assert.equal(emails.length, 2)
  assert.equal(emails[0].to[0].email, 'hello@shopsy.ng', 'no SUPPORT_INBOX/EMAIL: goes to the sending address')
  assert.equal(emails[0].replyTo.email, 'ada@mail.ng')
  assert.match(emails[0].subject, /\[Support\] Domain: Ada/)
  assert.ok(!emails[0].htmlContent.includes('<b>please</b>'), 'message is escaped')
  assert.equal(emails[1].to[0].email, 'ada@mail.ng')
})
await check('missing name, bad email or a too-short message is refused', async () => {
  emails.length = 0
  assert.equal((await call(S.contactSupport, { email: 'a@b.ng', message: 'long enough text' })).statusCode, 400)
  assert.equal((await call(S.contactSupport, { name: 'A', email: 'nope', message: 'long enough text' })).statusCode, 400)
  assert.equal((await call(S.contactSupport, { name: 'A', email: 'a@b.ng', message: 'hi' })).statusCode, 400)
  assert.equal(emails.length, 0)
})
await check('unknown topic becomes "Something else"; bots filling the hidden field are quietly ignored', async () => {
  emails.length = 0
  await call(S.contactSupport, { name: 'B', email: 'b@b.ng', topic: '<script>', message: 'Hello there team' })
  assert.match(emails[0].subject, /Something else/)
  emails.length = 0
  const bot = await call(S.contactSupport, { name: 'Bot', email: 'b@b.ng', message: 'buy cheap things now', website: 'http://spam' })
  assert.equal(bot.statusCode, 200)
  assert.equal(emails.length, 0)
})
await check('SUPPORT_INBOX overrides where messages go', async () => {
  process.env.SUPPORT_INBOX = 'nelson@shopsy.ng'
  emails.length = 0
  await call(S.contactSupport, { name: 'C', email: 'c@c.ng', message: 'Need help with payouts' })
  assert.equal(emails[0].to[0].email, 'nelson@shopsy.ng')
})

console.log(`Support: ${passed} passed, ${failures.length} failed`)
for (const f of failures) console.log('  FAIL', f)
process.exit(failures.length ? 1 : 0)
