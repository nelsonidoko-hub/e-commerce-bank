import crypto from 'crypto'
import PaymentConfig from '../models/PaymentConfig.js'
import { decrypt, encryptionReady } from '../config/secretBox.js'
import { upsertSafely } from './tenant.js'

// Stripe, for shops selling to the US, Europe and elsewhere. Like Paystack,
// each shop uses its OWN Stripe account (Admin → Payments → Stripe), so the
// customer's money goes straight to that shop. There is no platform-wide key.
//
// Stored in PaymentConfig with key 'stripe': a secret key per mode (sk_ or
// rk_ restricted keys) and, optionally, the signing secret (whsec_) of the
// shop's webhook endpoint, so payments are confirmed even if the customer
// closes the tab before coming back.

// STRIPE_API_URL only exists so tests can point at a fake Stripe
export const stripeApi = () => process.env.STRIPE_API_URL || 'https://api.stripe.com'

export class StripeSetupError extends Error {
  constructor() {
    super("Stripe is not set up for this shop. Add the shop's secret key under Admin → Payments.")
    this.publicMessage = "Card payment isn't available right now. Please contact the store."
  }
}

const cache = new Map()
const CACHE_MS = 60 * 1000
export const clearStripeCache = (storeId) => {
  if (storeId) cache.delete(String(storeId))
  else cache.clear()
}

export function getStripeConfig(storeId) {
  if (!storeId) throw new Error('getStripeConfig needs a store')
  return upsertSafely(() =>
    PaymentConfig.findOneAndUpdate(
      { store: storeId, key: 'stripe' },
      { $setOnInsert: { mode: 'test' } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    )
  )
}

// { secret, webhookSecret, mode, source: 'dashboard' | 'none', problem }
export async function resolveStripe(storeId) {
  if (!storeId) throw new Error('resolveStripe needs a store')
  const hit = cache.get(String(storeId))
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value

  let value = { secret: null, webhookSecret: null, mode: null, source: 'none', problem: '' }
  try {
    const config = await getStripeConfig(storeId)
    const stored = config.mode === 'live' ? config.liveSecretEnc : config.testSecretEnc
    const hook = config.mode === 'live' ? config.liveWebhookEnc : config.testWebhookEnc
    if (stored) {
      if (!encryptionReady()) {
        value.problem = 'A key is saved, but SETTINGS_ENCRYPTION_KEY is missing on the server.'
      } else {
        try {
          value = {
            secret: decrypt(stored),
            webhookSecret: hook ? decrypt(hook) : null,
            mode: config.mode,
            source: 'dashboard',
            problem: '',
          }
        } catch {
          value.problem = 'The saved key could not be read. The server encryption key may have changed. Save the key again.'
        }
      }
    }
  } catch (error) {
    console.error('Could not read Stripe settings:', error.message)
  }
  cache.set(String(storeId), { value, at: Date.now() })
  return value
}

export async function getStripeSecret(storeId) {
  const { secret } = await resolveStripe(storeId)
  if (!secret) throw new StripeSetupError()
  return secret
}

// Stripe's API takes form fields, with nested ones as a[b][c]
export function formBody(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue
    const key = prefix ? `${prefix}[${k}]` : k
    if (typeof v === 'object') formBody(v, key, out)
    else out.append(key, String(v))
  }
  return out
}

// Stripe signs each webhook: header "t=<time>,v1=<hmac>", HMAC-SHA256 of
// "<time>.<raw body>" with the endpoint's whsec_ secret. Events older than
// 5 minutes are refused, so a captured one can't be replayed later.
export function stripeSignatureMatches(rawBody, header, secret, now = Date.now(), toleranceSec = 300) {
  if (!header || !secret) return false
  const parts = Object.fromEntries(
    String(header)
      .split(',')
      .map((p) => p.split('='))
      .filter((p) => p.length === 2)
      .map(([k, v]) => [k.trim(), v.trim()])
  )
  const t = Number(parts.t)
  if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > toleranceSec) return false
  const signatures = String(header)
    .split(',')
    .filter((p) => p.trim().startsWith('v1='))
    .map((p) => p.trim().slice(3))
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody || ''}`).digest('hex')
  const a = Buffer.from(expected)
  return signatures.some((s) => {
    const b = Buffer.from(s)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  })
}
