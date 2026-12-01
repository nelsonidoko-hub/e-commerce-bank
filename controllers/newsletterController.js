import crypto from 'crypto'
import Subscriber from '../models/Subscriber.js'
import Campaign from '../models/Campaign.js'
import FeatureSettings from '../models/FeatureSettings.js'
import { inStore, byId } from '../utils/tenant.js'
import { cleanEmail, escapeRegex } from '../utils/validate.js'
import { getFeatures, publicFeatures, cleanNewsletterConfig, FeatureError, nested } from '../utils/features.js'
import { sendNewsletterConfirm, sendNewsletterEmail, loadStoreForEmail } from '../utils/email.js'
import { runCampaign, usageToday } from '../utils/newsletterJob.js'
import { planFor } from '../utils/plans.js'

const newToken = () => crypto.randomBytes(24).toString('hex')
const TOKEN = /^[a-f0-9]{48}$/
const fail = (res, error) => {
  if (error instanceof FeatureError) return res.status(400).json({ message: error.message })
  console.error('Newsletter:', error)
  return res.status(500).json({ message: 'Something went wrong' })
}

// ---------- customers ----------

// The shop's signup box. Always answers the same way, so it can't be used
// to find out who is on a shop's list.
export const subscribe = async (req, res) => {
  try {
    // A hidden field people never fill in; bots do
    if (req.body?.website) return res.json({ message: 'Check your inbox to confirm.' })
    const features = await getFeatures(req.store._id)
    if (!features.newsletter?.enabled) return res.status(404).json({ message: 'This shop has no newsletter' })

    const email = cleanEmail(req.body?.email)
    if (!email) return res.status(400).json({ message: 'Please enter a valid email address' })
    const name = String(req.body?.name || '').trim().slice(0, 60)

    const found = await Subscriber.findOne(inStore(req, { email }))
    const done = { message: 'Check your inbox and click the link to confirm.' }
    if (found?.status === 'subscribed') return res.json(done)

    let subscriber = found
    if (!subscriber) {
      try {
        subscriber = await Subscriber.create({ store: req.store._id, email, name, token: newToken(), source: 'form' })
      } catch (error) {
        if (error?.code !== 11000) throw error
        return res.json(done)
      }
    } else {
      // At most one confirm email every 10 minutes per address
      if (subscriber.confirmSentAt && Date.now() - subscriber.confirmSentAt.getTime() < 10 * 60 * 1000) return res.json(done)
      subscriber.status = 'pending'
      if (name) subscriber.name = name
    }
    subscriber.confirmSentAt = new Date()
    await subscriber.save()
    await sendNewsletterConfirm(subscriber, req.store).catch((e) => console.error('Confirm email failed:', e.message))
    res.json(done)
  } catch (error) {
    fail(res, error)
  }
}

export const confirm = async (req, res) => {
  try {
    const token = String(req.body?.token || '')
    if (!TOKEN.test(token)) return res.status(400).json({ message: 'That link is not valid' })
    const subscriber = await Subscriber.findOne(inStore(req, { token }))
    if (!subscriber) return res.status(404).json({ message: 'That link is not valid' })
    if (subscriber.status !== 'subscribed') {
      subscriber.status = 'subscribed'
      subscriber.subscribedAt = new Date()
      subscriber.unsubscribedAt = null
      await subscriber.save()
    }
    res.json({ message: "You're subscribed. Thank you!", email: subscriber.email })
  } catch (error) {
    fail(res, error)
  }
}

async function stop(filter) {
  const subscriber = await Subscriber.findOne(filter).setOptions(filter.store ? {} : { allStores: true })
  if (!subscriber) return null
  if (subscriber.status !== 'unsubscribed') {
    subscriber.status = 'unsubscribed'
    subscriber.unsubscribedAt = new Date()
    await subscriber.save()
  }
  return subscriber
}

// The link at the bottom of every newsletter
export const unsubscribe = async (req, res) => {
  try {
    const token = String(req.body?.token || '')
    if (!TOKEN.test(token)) return res.status(400).json({ message: 'That link is not valid' })
    const subscriber = await stop(inStore(req, { token }))
    if (!subscriber) return res.status(404).json({ message: 'That link is not valid' })
    res.json({ message: "You've been unsubscribed. You won't get any more newsletters.", email: subscriber.email })
  } catch (error) {
    fail(res, error)
  }
}

// Gmail's own "Unsubscribe" button posts here (List-Unsubscribe-Post). It
// doesn't say which shop, so the token alone finds the entry.
export const oneClickUnsubscribe = async (req, res) => {
  try {
    const token = String(req.params.token || '')
    if (TOKEN.test(token)) await stop({ token })
    res.status(200).send('Unsubscribed')
  } catch (error) {
    console.error('One-click unsubscribe:', error.message)
    res.status(200).send('Unsubscribed')
  }
}

// ---------- owner ----------

export const getConfig = async (req, res) => {
  try {
    const features = await getFeatures(req.store._id)
    const counts = {}
    for (const status of ['subscribed', 'pending', 'unsubscribed']) {
      counts[status] = await Subscriber.countDocuments(inStore(req, { status }))
    }
    res.json({ ...publicFeatures(features).newsletter, counts, usage: await usageToday(req.store) })
  } catch (error) {
    fail(res, error)
  }
}

export const updateConfig = async (req, res) => {
  try {
    const data = cleanNewsletterConfig(req.body || {})
    await getFeatures(req.store._id)
    await FeatureSettings.updateOne(inStore(req), { $set: nested('newsletter', data) })
    return getConfig(req, res)
  } catch (error) {
    fail(res, error)
  }
}

const PAGE = 50

export const listSubscribers = async (req, res) => {
  try {
    const filter = inStore(req)
    if (['subscribed', 'pending', 'unsubscribed'].includes(req.query.status)) filter.status = req.query.status
    const q = String(req.query.q || '').trim().slice(0, 80)
    if (q) filter.email = { $regex: escapeRegex(q.toLowerCase()) }
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1))
    const total = await Subscriber.countDocuments(filter)
    const items = await Subscriber.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * PAGE)
      .limit(PAGE)
      .select('email name status source subscribedAt unsubscribedAt createdAt')
      .lean()
    res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / PAGE)) })
  } catch (error) {
    fail(res, error)
  }
}

// The owner adds people who already agreed (customers who asked, a list from
// their old shop). Pasted: one per line, "email" or "Name, email".
export const addSubscribers = async (req, res) => {
  try {
    if (req.body?.consent !== true) {
      return res.status(400).json({ message: 'Only add people who agreed to get your emails, and tick the box to say so' })
    }
    const lines = String(req.body?.text || '').split(/[\n;]+/).map((l) => l.trim()).filter(Boolean)
    if (!lines.length) return res.status(400).json({ message: 'Paste at least one email address' })
    if (lines.length > 2000) return res.status(400).json({ message: 'At most 2,000 at a time' })

    let added = 0
    let already = 0
    const invalid = []
    for (const line of lines) {
      const parts = line.split(/[,\t]/).map((p) => p.trim().replace(/^"|"$/g, ''))
      const rawEmail = parts.find((p) => p.includes('@')) || ''
      const email = cleanEmail(rawEmail)
      if (!email) {
        if (invalid.length < 10) invalid.push(line.slice(0, 80))
        continue
      }
      const name = parts.filter((p) => p !== rawEmail).join(' ').slice(0, 60)
      const found = await Subscriber.findOne(inStore(req, { email }))
      // Someone who unsubscribed stays unsubscribed: the owner can't undo that
      if (found) {
        already++
        if (found.status === 'pending') {
          found.status = 'subscribed'
          found.subscribedAt = new Date()
          await found.save()
        }
        continue
      }
      try {
        await Subscriber.create({ store: req.store._id, email, name, token: newToken(), source: 'admin', status: 'subscribed', subscribedAt: new Date() })
        added++
      } catch (error) {
        if (error?.code !== 11000) throw error
        already++
      }
    }
    res.json({ added, already, invalid })
  } catch (error) {
    fail(res, error)
  }
}

export const removeSubscriber = async (req, res) => {
  try {
    const result = await Subscriber.deleteOne(byId(req))
    if (!result.deletedCount) return res.status(404).json({ message: 'Not found' })
    res.json({ ok: true })
  } catch (error) {
    fail(res, error)
  }
}

const csvCell = (v) => {
  let s = String(v ?? '')
  // Stops spreadsheet apps running a cell as a formula
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

export const exportSubscribers = async (req, res) => {
  try {
    const items = await Subscriber.find(inStore(req)).sort({ createdAt: 1 }).lean()
    const rows = [['email', 'name', 'status', 'source', 'subscribed_at', 'unsubscribed_at']]
    for (const s of items) {
      rows.push([s.email, s.name, s.status, s.source, s.subscribedAt?.toISOString?.() || '', s.unsubscribedAt?.toISOString?.() || ''])
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="subscribers.csv"')
    res.send(rows.map((r) => r.map(csvCell).join(',')).join('\n'))
  } catch (error) {
    fail(res, error)
  }
}

// ---------- newsletters ----------

function cleanCampaign(body = {}) {
  const out = {}
  if (body.subject !== undefined) {
    out.subject = String(body.subject).trim()
    if (!out.subject || out.subject.length > 150) throw new FeatureError('Write a subject of up to 150 characters')
  }
  if (body.body !== undefined) {
    out.body = String(body.body)
    if (out.body.length > 10000) throw new FeatureError('The message can be at most 10,000 characters')
  }
  if (body.image !== undefined) {
    out.image = String(body.image).trim()
    if (out.image && !/^https:\/\/\S+$/.test(out.image)) throw new FeatureError('The picture must be an https:// link')
  }
  if (body.buttonLabel !== undefined) out.buttonLabel = String(body.buttonLabel).trim().slice(0, 40)
  if (body.buttonLink !== undefined) {
    out.buttonLink = String(body.buttonLink).trim()
    if (out.buttonLink && !/^(https?:\/\/\S+|\/[^\s]*)$/.test(out.buttonLink)) {
      throw new FeatureError('The button link must start with https:// or / (a page of your shop)')
    }
  }
  return out
}

export const listCampaigns = async (req, res) => {
  try {
    const items = await Campaign.find(inStore(req)).sort({ createdAt: -1 }).limit(100).lean()
    res.json(items)
  } catch (error) {
    fail(res, error)
  }
}

export const saveCampaign = async (req, res) => {
  try {
    const data = cleanCampaign(req.body || {})
    if (req.params.id) {
      const campaign = await Campaign.findOne(byId(req))
      if (!campaign) return res.status(404).json({ message: 'Not found' })
      if (campaign.status !== 'draft') return res.status(400).json({ message: 'This newsletter was already sent' })
      Object.assign(campaign, data)
      await campaign.save()
      return res.json(campaign)
    }
    if (!data.subject) return res.status(400).json({ message: 'Write a subject' })
    const campaign = await Campaign.create({ ...data, store: req.store._id })
    res.status(201).json(campaign)
  } catch (error) {
    fail(res, error)
  }
}

export const deleteCampaign = async (req, res) => {
  try {
    const result = await Campaign.deleteOne({ ...byId(req), status: 'draft' })
    if (!result.deletedCount) return res.status(400).json({ message: 'Only drafts can be deleted' })
    res.json({ ok: true })
  } catch (error) {
    fail(res, error)
  }
}

// A copy to the owner first, to see how it looks
export const testCampaign = async (req, res) => {
  try {
    const campaign = await Campaign.findOne(byId(req))
    if (!campaign) return res.status(404).json({ message: 'Not found' })
    const to = cleanEmail(req.body?.to || req.user?.email)
    if (!to) return res.status(400).json({ message: 'Enter an email address for the test' })
    const shop = await loadStoreForEmail(req.store)
    const result = await sendNewsletterEmail(
      { ...campaign.toObject(), subject: `[Test] ${campaign.subject}` },
      { email: to, name: req.user?.name || '', token: '0'.repeat(48) },
      shop
    )
    if (!result.ok) return res.status(502).json({ message: 'The test email could not be sent. The platform owner can check email settings.' })
    res.json({ message: `Test sent to ${to}` })
  } catch (error) {
    fail(res, error)
  }
}

export const sendCampaign = async (req, res) => {
  try {
    // Free shops can collect subscribers, but sending needs Basic or Pro
    if (!planFor(req.store).newsletterDaily) {
      return res.status(403).json({ message: 'Sending newsletters is part of the Basic and Pro plans. Your subscribers are kept; upgrade to send.', code: 'PLAN_LIMIT' })
    }
    const total = await Subscriber.countDocuments(inStore(req, { status: 'subscribed' }))
    if (!total) return res.status(400).json({ message: 'You have no confirmed subscribers yet' })
    const campaign = await Campaign.findOneAndUpdate(
      { ...byId(req), status: 'draft' },
      { $set: { status: 'sending', total, startedAt: new Date(), cursor: null, sentCount: 0, failedCount: 0 } },
      { new: true, returnDocument: 'after' }
    )
    if (!campaign) return res.status(400).json({ message: 'This newsletter was already sent' })
    // Carries on in the background; the page shows progress
    runCampaign(campaign._id, req.store._id).catch((e) => console.error('Newsletter send failed:', e.message))
    res.json(campaign)
  } catch (error) {
    fail(res, error)
  }
}
