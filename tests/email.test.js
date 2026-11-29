// Email delivery: what the founder's "Send a test email" shows, and the hints
// for the usual Brevo and Resend problems. Uses a fake email service.
//
//   npm run test:email
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const imp = (p) => import(pathToFileURL(path.join(root, p)).href)
Object.assign(process.env, { JWT_SECRET: 'x'.repeat(40), SETTINGS_ENCRYPTION_KEY: 'k'.repeat(40), PLATFORM_NAME: 'Shopwise' })

// The fake email service: answers with whatever the test sets
const sent = []
let answer = { status: 201, body: '{"messageId":"<1@brevo>"}' }
globalThis.fetch = async (url, options) => {
  sent.push({ url, options, body: JSON.parse(options.body) })
  if (answer.throws) throw new Error(answer.throws)
  return { ok: answer.status < 300, status: answer.status, text: async () => answer.body }
}
const quiet = console.error
console.error = () => {}

const E = await imp('utils/email.js')
const F = await imp('controllers/founderController.js')
const call = async (handler, req) => {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this }, json(b) { this.body = b; return this } }
  await handler(req, res)
  return res
}

let passed = 0
const failed = []
async function check(name, fn) {
  try {
    sent.length = 0
    answer = { status: 201, body: '{"messageId":"<1@brevo>"}' }
    await fn()
    passed++
  } catch (e) {
    failed.push(`${name}: ${e.message}`)
  }
}

await check('no service set: says so, sends nothing, and the hint says what to add on Render', async () => {
  Object.assign(process.env, { BREVO_API_KEY: '', RESEND_API_KEY: '', EMAIL_FROM: '' })
  const r = await E.sendTestEmail('me@example.com')
  assert.equal(r.ok, false)
  assert.equal(r.service, 'none')
  assert.equal(sent.length, 0)
  assert.match(r.hint, /BREVO_API_KEY and EMAIL_FROM in Render/)
})
await check('Brevo works: sent from EMAIL_FROM with the platform name, ok reported', async () => {
  Object.assign(process.env, { BREVO_API_KEY: 'xkeysib-1', EMAIL_FROM: 'Shopwise <nelson@gmail.com>' })
  const r = await E.sendTestEmail('me@example.com')
  assert.equal(r.ok, true)
  assert.equal(r.service, 'brevo')
  assert.equal(r.from, 'nelson@gmail.com')
  assert.equal(sent[0].url, 'https://api.brevo.com/v3/smtp/email')
  assert.deepEqual(sent[0].body.sender, { name: 'Shopwise', email: 'nelson@gmail.com' })
  assert.deepEqual(sent[0].body.to, [{ email: 'me@example.com' }])
  assert.equal(sent[0].options.headers['api-key'], 'xkeysib-1')
})
await check('Brevo key set but no EMAIL_FROM: nothing sent, told to set it', async () => {
  Object.assign(process.env, { BREVO_API_KEY: 'xkeysib-1', EMAIL_FROM: '' })
  const r = await E.sendTestEmail('me@example.com')
  assert.equal(r.ok, false)
  assert.equal(sent.length, 0)
  assert.match(r.detail, /EMAIL_FROM is empty/)
})
await check("the usual Brevo refusals each get the right advice", async () => {
  Object.assign(process.env, { BREVO_API_KEY: 'xkeysib-1', EMAIL_FROM: 'nelson@gmail.com' })
  const cases = [
    [401, '{"code":"unauthorized","message":"We have detected you are using an unrecognised IP address 44.1.2.3."}', /Authorised IPs/],
    [400, '{"code":"invalid_parameter","message":"Sender is not valid"}', /Senders.*verify/],
    [403, '{"code":"permission_denied","message":"Your account is not yet activated"}', /not activated|finish the account profile/],
    [401, '{"code":"unauthorized","message":"Key not found"}', /new key in Brevo → SMTP & API → API Keys/],
  ]
  for (const [status, body, hint] of cases) {
    answer = { status, body }
    const r = await E.sendTestEmail('me@example.com')
    assert.equal(r.ok, false, body)
    assert.equal(r.status, status)
    assert.match(r.detail, /message/)
    assert.match(r.hint, hint, body)
  }
  answer = { throws: 'getaddrinfo ENOTFOUND api.brevo.com' }
  const down = await E.sendTestEmail('me@example.com')
  assert.equal(down.ok, false)
  assert.match(down.hint, /could not reach Brevo/)
})
await check('Resend when there is no Brevo key; its domain refusal is explained', async () => {
  Object.assign(process.env, { BREVO_API_KEY: '', RESEND_API_KEY: 're_1', EMAIL_FROM: 'hi@shopwise.ng' })
  answer = { status: 403, body: '{"message":"You can only send testing emails to your own email address. To send emails to other recipients, please verify a domain"}' }
  const r = await E.sendTestEmail('me@example.com')
  assert.equal(r.service, 'resend')
  assert.equal(sent[0].url, 'https://api.resend.com/emails')
  assert.match(r.hint, /verified domain/)
})
await check("founder's test: to their own address by default; a bad address is refused; settings shown", async () => {
  Object.assign(process.env, { BREVO_API_KEY: 'xkeysib-1', RESEND_API_KEY: '', EMAIL_FROM: 'Shopwise <nelson@gmail.com>' })
  const r = await call(F.testEmail, { body: {}, user: { email: 'Founder@Example.com' } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.body.to, 'founder@example.com')
  assert.equal(r.body.ok, true)
  const other = await call(F.testEmail, { body: { to: 'friend@example.com' }, user: { email: 'founder@example.com' } })
  assert.equal(other.body.to, 'friend@example.com')
  assert.equal((await call(F.testEmail, { body: { to: 'not-an-email' }, user: {} })).statusCode, 400)
  const st = await call(F.emailStatus, {})
  assert.deepEqual(st.body, { service: 'brevo', from: 'nelson@gmail.com' })
})
await check('every other email (orders, invites) goes the same way and reports back', async () => {
  Object.assign(process.env, { BREVO_API_KEY: 'xkeysib-1', EMAIL_FROM: 'nelson@gmail.com' })
  const r = await E.sendClientInvite({ email: 'client@example.com', name: 'Ada' }, 'Ada Styles', 'https://x/invite')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].body.to, [{ email: 'client@example.com' }])
  assert.equal(r?.ok, true)
})

console.error = quiet
console.log(`${passed} passed, ${failed.length} failed`)
for (const f of failed) console.log('  FAIL', f)
process.exit(failed.length ? 1 : 0)
