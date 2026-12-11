import axios from 'axios'
import User from '../models/User.js'
import { encrypt, decrypt, encryptionReady } from '../config/secretBox.js'
import {
  getPaymentConfig,
  resolvePaystack,
  clearPaystackCache,
  paystackApi,
} from '../utils/paystackConfig.js'
import { notifyAdminPaymentKeysChanged } from '../utils/email.js'
import { isString } from '../utils/validate.js'
import { webhookUrl } from '../utils/storeUrl.js'
import { getStripeConfig, resolveStripe, clearStripeCache, stripeApi } from '../utils/stripeConfig.js'

// Paystack secret keys look like sk_test_xxxxxxxx or sk_live_xxxxxxxx
const KEY_PATTERNS = {
  test: /^sk_test_[A-Za-z0-9]{16,}$/,
  live: /^sk_live_[A-Za-z0-9]{16,}$/,
}

function serverError(res, error, where) {
  console.error(`${where} error:`, error)
  res.status(500).json({ message: 'Something went wrong. Please try again.' })
}

// Everything the admin page needs, and nothing secret: never the key itself,
// never the encrypted value, only whether one is saved and its last 4 characters.
async function buildStatus(store) {
  const config = await getPaymentConfig(store._id)
  const resolved = await resolvePaystack(store._id)

  return {
    mode: config.mode,
    test: { configured: Boolean(config.testSecretEnc), last4: config.testLast4 },
    live: { configured: Boolean(config.liveSecretEnc), last4: config.liveLast4 },
    activeSource: resolved.source, // 'dashboard' | 'none'
    activeMode: resolved.mode,
    problem: resolved.problem,
    environmentKeyPresent: false,
    encryptionReady: encryptionReady(),
    // This shop's own webhook address, to paste into its Paystack dashboard
    webhookPath: `/api/payments/webhook/${store._id}`,
    webhookUrl: webhookUrl(store),
    updatedAt: config.updatedAt,
  }
}

export const getPaymentSettings = async (req, res) => {
  try {
    res.json(await buildStatus(req.store))
  } catch (error) {
    serverError(res, error, 'getPaymentSettings')
  }
}

export const updatePaymentSettings = async (req, res) => {
  try {
    if (!encryptionReady()) {
      return res.status(503).json({
        message:
          'Keys cannot be saved yet. Your developer needs to add SETTINGS_ENCRYPTION_KEY (32 or more random characters) on the server first.',
      })
    }

    const { password, mode, testSecretKey, liveSecretKey, removeTest, removeLive } = req.body

    // Re-check the password, so a stolen login session alone can't redirect payments
    if (!isString(password) || !password) {
      return res.status(400).json({ message: 'Enter your password to confirm this change' })
    }
    const user = await User.findById(req.user._id)
    if (!user || !(await user.matchPassword(password))) {
      return res.status(403).json({ message: 'That password is not correct' })
    }

    const config = await getPaymentConfig(req.store._id)
    const changes = []

    for (const [which, value] of [
      ['test', testSecretKey],
      ['live', liveSecretKey],
    ]) {
      if (value === undefined || value === null || value === '') continue

      const key = isString(value) ? value.trim() : ''
      if (!KEY_PATTERNS[which].test(key)) {
        return res.status(400).json({
          message: `That does not look like a Paystack ${which} secret key. It should start with sk_${which}_`,
        })
      }
      config[`${which}SecretEnc`] = encrypt(key)
      config[`${which}Last4`] = key.slice(-4)
      changes.push(`${which} key updated`)
    }

    if (removeTest) {
      config.testSecretEnc = ''
      config.testLast4 = ''
      changes.push('test key removed')
    }
    if (removeLive) {
      config.liveSecretEnc = ''
      config.liveLast4 = ''
      changes.push('live key removed')
    }

    if (mode !== undefined) {
      if (!['test', 'live'].includes(mode)) {
        return res.status(400).json({ message: 'Choose test or live mode' })
      }
      if (mode !== config.mode) changes.push(`switched to ${mode} mode`)
      config.mode = mode
    }

    // The mode in use must always have a key saved. The one exception is
    // removing the last saved key, which switches online payment off.
    const chosenKey = config.mode === 'live' ? config.liveSecretEnc : config.testSecretEnc
    const anyKey = Boolean(config.testSecretEnc || config.liveSecretEnc)
    const removedLastKey = !anyKey && (removeTest || removeLive)
    if (!chosenKey && !removedLastKey) {
      return res.status(400).json({
        message: `Add your ${config.mode} secret key first, or switch to the other mode.`,
      })
    }

    if (changes.length === 0) {
      return res.status(400).json({ message: 'Nothing to change' })
    }

    config.updatedBy = req.user._id
    await config.save()
    clearPaystackCache(req.store._id)

    // Tell the owner, so a change they didn't make is noticed straight away
    notifyAdminPaymentKeysChanged({ store: req.store, by: user, changes }).catch((e) =>
      console.error('Payment change email error:', e.message)
    )

    res.json(await buildStatus(req.store))
  } catch (error) {
    serverError(res, error, 'updatePaymentSettings')
  }
}

// Asks Paystack whether a key is accepted. Tests the key in use, or a saved
// key by name ("test" or "live") so it can be checked before switching modes.
export const testPaystackConnection = async (req, res) => {
  try {
    const which = req.body?.which
    let secret
    let mode

    if (which === 'test' || which === 'live') {
      const config = await getPaymentConfig(req.store._id)
      const stored = which === 'live' ? config.liveSecretEnc : config.testSecretEnc
      if (!stored) {
        return res.status(400).json({ message: `No ${which} key is saved yet` })
      }
      if (!encryptionReady()) {
        return res.status(503).json({ message: 'SETTINGS_ENCRYPTION_KEY is missing on the server' })
      }
      secret = decrypt(stored)
      mode = which
    } else {
      const resolved = await resolvePaystack(req.store._id)
      if (!resolved.secret) {
        return res.status(400).json({ message: 'Paystack is not set up yet' })
      }
      secret = resolved.secret
      mode = resolved.mode
    }

    try {
      await axios.get(`${paystackApi()}/transaction`, {
        params: { perPage: 1 },
        headers: { Authorization: `Bearer ${secret}` },
        timeout: 10000,
      })
      res.json({ ok: true, mode })
    } catch (error) {
      if (error.response?.status === 401) {
        return res.json({
          ok: false,
          mode,
          message: 'Paystack did not accept this key. Check that it was copied in full.',
        })
      }
      res.json({ ok: false, mode, message: 'Could not reach Paystack. Please try again.' })
    }
  } catch (error) {
    serverError(res, error, 'testPaystackConnection')
  }
}
// ---------- Stripe (US, Europe and more) ----------
// Same rules as Paystack: the shop's own keys, saved encrypted, only the last
// 4 characters ever shown, and the owner's password to change them.

const STRIPE_KEYS = {
  test: /^(sk|rk)_test_[A-Za-z0-9]{16,}$/,
  live: /^(sk|rk)_live_[A-Za-z0-9]{16,}$/,
}
const WEBHOOK_SECRET = /^whsec_[A-Za-z0-9]{16,}$/

async function buildStripeStatus(store) {
  const config = await getStripeConfig(store._id)
  const resolved = await resolveStripe(store._id)
  const api = (process.env.API_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '')
  return {
    mode: config.mode,
    test: { configured: Boolean(config.testSecretEnc), last4: config.testLast4, webhook: Boolean(config.testWebhookEnc) },
    live: { configured: Boolean(config.liveSecretEnc), last4: config.liveLast4, webhook: Boolean(config.liveWebhookEnc) },
    activeSource: resolved.source,
    activeMode: resolved.mode,
    problem: resolved.problem,
    encryptionReady: encryptionReady(),
    // This shop's own webhook address, to add in its Stripe dashboard
    webhookUrl: `${api}/api/payments/stripe-webhook/${store._id}`,
    updatedAt: config.updatedAt,
  }
}

export const getStripeSettings = async (req, res) => {
  try {
    res.json(await buildStripeStatus(req.store))
  } catch (error) {
    serverError(res, error, 'getStripeSettings')
  }
}

export const updateStripeSettings = async (req, res) => {
  try {
    if (!encryptionReady()) {
      return res.status(503).json({
        message: 'Keys cannot be saved yet. Your developer needs to add SETTINGS_ENCRYPTION_KEY (32 or more random characters) on the server first.',
      })
    }
    const { password, mode, testSecretKey, liveSecretKey, testWebhookSecret, liveWebhookSecret, removeTest, removeLive } = req.body || {}
    if (!isString(password) || !password) return res.status(400).json({ message: 'Enter your password to confirm this change' })
    const user = await User.findById(req.user._id)
    if (!user || !(await user.matchPassword(password))) return res.status(403).json({ message: 'That password is not correct' })

    const config = await getStripeConfig(req.store._id)
    const changes = []

    for (const [which, value] of [['test', testSecretKey], ['live', liveSecretKey]]) {
      if (value === undefined || value === null || value === '') continue
      const key = isString(value) ? value.trim() : ''
      if (!STRIPE_KEYS[which].test(key)) {
        return res.status(400).json({ message: `That does not look like a Stripe ${which} secret key. It should start with sk_${which}_` })
      }
      config[`${which}SecretEnc`] = encrypt(key)
      config[`${which}Last4`] = key.slice(-4)
      changes.push(`Stripe ${which} key updated`)
    }
    for (const [which, value] of [['test', testWebhookSecret], ['live', liveWebhookSecret]]) {
      if (value === undefined || value === null || value === '') continue
      const key = isString(value) ? value.trim() : ''
      if (!WEBHOOK_SECRET.test(key)) {
        return res.status(400).json({ message: 'That does not look like a Stripe webhook signing secret. It should start with whsec_' })
      }
      config[`${which}WebhookEnc`] = encrypt(key)
      changes.push(`Stripe ${which} webhook secret updated`)
    }
    for (const [which, remove] of [['test', removeTest], ['live', removeLive]]) {
      if (!remove) continue
      config[`${which}SecretEnc`] = ''
      config[`${which}Last4`] = ''
      config[`${which}WebhookEnc`] = ''
      changes.push(`Stripe ${which} key removed`)
    }
    if (mode !== undefined) {
      if (!['test', 'live'].includes(mode)) return res.status(400).json({ message: 'Choose test or live mode' })
      if (mode !== config.mode) changes.push(`Stripe switched to ${mode} mode`)
      config.mode = mode
    }

    const chosenKey = config.mode === 'live' ? config.liveSecretEnc : config.testSecretEnc
    const anyKey = Boolean(config.testSecretEnc || config.liveSecretEnc)
    const removedLastKey = !anyKey && (removeTest || removeLive)
    if (!chosenKey && !removedLastKey) {
      return res.status(400).json({ message: `Add your Stripe ${config.mode} secret key first, or switch to the other mode.` })
    }
    if (changes.length === 0) return res.status(400).json({ message: 'Nothing to change' })

    config.updatedBy = req.user._id
    await config.save()
    clearStripeCache(req.store._id)
    notifyAdminPaymentKeysChanged({ store: req.store, by: user, changes }).catch((e) => console.error('Payment change email error:', e.message))
    res.json(await buildStripeStatus(req.store))
  } catch (error) {
    serverError(res, error, 'updateStripeSettings')
  }
}

// Asks Stripe whether the key in use (or a saved one by name) is accepted
export const testStripeConnection = async (req, res) => {
  try {
    const which = req.body?.which
    let secret
    let mode
    if (which === 'test' || which === 'live') {
      const config = await getStripeConfig(req.store._id)
      const stored = which === 'live' ? config.liveSecretEnc : config.testSecretEnc
      if (!stored) return res.status(400).json({ message: `No Stripe ${which} key is saved yet` })
      if (!encryptionReady()) return res.status(503).json({ message: 'SETTINGS_ENCRYPTION_KEY is missing on the server' })
      secret = decrypt(stored)
      mode = which
    } else {
      const resolved = await resolveStripe(req.store._id)
      if (!resolved.secret) return res.status(400).json({ message: 'Stripe is not set up yet' })
      secret = resolved.secret
      mode = resolved.mode
    }
    try {
      await axios.get(`${stripeApi()}/v1/balance`, { headers: { Authorization: `Bearer ${secret}` }, timeout: 10000 })
      res.json({ ok: true, mode })
    } catch (error) {
      if (error.response?.status === 401) {
        return res.json({ ok: false, mode, message: 'Stripe did not accept this key. Check that it was copied in full.' })
      }
      res.json({ ok: false, mode, message: 'Could not reach Stripe. Please try again.' })
    }
  } catch (error) {
    serverError(res, error, 'testStripeConnection')
  }
}
