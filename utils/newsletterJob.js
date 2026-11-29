import Campaign from '../models/Campaign.js'
import Subscriber from '../models/Subscriber.js'
import FeatureSettings from '../models/FeatureSettings.js'
import Store from '../models/Store.js'
import { planFor } from './plans.js'
import { todayIn } from './bookingTime.js'
import { loadStoreForEmail, sendNewsletterEmail } from './email.js'

// Sends newsletters a batch at a time. Progress is saved after every email,
// so a restart (or Render going to sleep) just carries on where it stopped.
// Each shop has a daily allowance (utils/plans.js); past it, the campaign
// waits and continues the next day.

const BATCH = 40
const LOCK_MS = 5 * 60 * 1000

// How many more this shop may send today, and reserve them
async function takeAllowance(store, wanted) {
  const today = todayIn('Africa/Lagos')
  const limit = planFor(store).newsletterDaily
  const doc = await FeatureSettings.findOne({ store: store._id }).lean()
  const used = doc?.newsletter?.usageDay === today ? doc.newsletter.usageSent || 0 : 0
  const allowed = Math.max(0, Math.min(wanted, limit - used))
  if (allowed > 0) {
    await FeatureSettings.updateOne(
      { store: store._id },
      { $set: { 'newsletter.usageDay': today, 'newsletter.usageSent': used + allowed } }
    )
  }
  return allowed
}

export async function usageToday(store) {
  const today = todayIn('Africa/Lagos')
  const doc = await FeatureSettings.findOne({ store: store._id }).lean()
  const used = doc?.newsletter?.usageDay === today ? doc.newsletter.usageSent || 0 : 0
  return { used, limit: planFor(store).newsletterDaily }
}

// One batch of one campaign. Returns true when there is more to do now.
export async function runCampaignBatch(campaignId, storeId) {
  const now = new Date()
  // Claim it, so two timers never send the same emails twice
  const campaign = await Campaign.findOneAndUpdate(
    { _id: campaignId, store: storeId, status: 'sending', $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
    { new: true, returnDocument: 'after' }
  )
  if (!campaign) return false

  try {
    const store = await Store.findById(storeId).lean()
    if (!store) {
      await Campaign.updateOne({ _id: campaign._id, store: storeId }, { $set: { status: 'sent', sentAt: new Date() } })
      return false
    }
    const filter = { store: storeId, status: 'subscribed' }
    if (campaign.cursor) filter._id = { $gt: campaign.cursor }
    const next = await Subscriber.find(filter).sort({ _id: 1 }).limit(BATCH).lean()

    if (!next.length) {
      await Campaign.updateOne(
        { _id: campaign._id, store: storeId },
        { $set: { status: 'sent', sentAt: new Date(), waiting: false, lockedUntil: null } }
      )
      return false
    }

    const allowed = await takeAllowance(store, next.length)
    if (allowed === 0) {
      await Campaign.updateOne({ _id: campaign._id, store: storeId }, { $set: { waiting: true, lockedUntil: null } })
      return false
    }

    const shop = await loadStoreForEmail(store)
    let sent = 0
    let failed = 0
    let cursor = campaign.cursor
    for (const subscriber of next.slice(0, allowed)) {
      const result = await sendNewsletterEmail(campaign, subscriber, shop).catch((e) => ({ ok: false, detail: e.message }))
      if (result.ok) sent++
      else failed++
      cursor = subscriber._id
    }
    await Campaign.updateOne(
      { _id: campaign._id, store: storeId },
      { $set: { cursor, waiting: allowed < next.length, lockedUntil: null }, $inc: { sentCount: sent, failedCount: failed } }
    )
    return allowed === next.length
  } catch (error) {
    console.error('Newsletter batch failed:', error.message)
    await Campaign.updateOne({ _id: campaign._id, store: storeId }, { $set: { lockedUntil: null } }).catch(() => {})
    return false
  }
}

// Keep going until the campaign is done or out of today's allowance
export async function runCampaign(campaignId, storeId) {
  for (let i = 0; i < 500; i++) {
    if (!(await runCampaignBatch(campaignId, storeId))) return
  }
}

// Every few minutes: pick up campaigns that are still sending (after a restart,
// or waiting for a new day)
export async function resumeCampaigns() {
  const open = await Campaign.find({ status: 'sending' }).select('_id store').setOptions({ allStores: true }).lean()
  for (const c of open) await runCampaign(c._id, c.store)
}

export function startNewsletterJob() {
  const run = () => resumeCampaigns().catch((e) => console.error('Newsletter job failed:', e.message))
  setTimeout(run, 30 * 1000)
  setInterval(run, 5 * 60 * 1000)
}
