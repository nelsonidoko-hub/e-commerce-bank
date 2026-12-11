import FeatureSettings from '../models/FeatureSettings.js'
import { publicFeatures } from '../utils/features.js'
import { upsertSafely } from '../utils/tenant.js'
import { cleanSections, liveSections, SectionError } from '../utils/sections.js'
import { canManageStore } from '../utils/storeAccess.js'
import Settings from '../models/Settings.js'
import { resolvePaystack } from '../utils/paystackConfig.js'
import { resolveStripe } from '../utils/stripeConfig.js'
import { CURRENCY_CODES, PAYSTACK_CURRENCIES } from '../utils/money.js'
import { hasBankDetails, payApps } from '../utils/transferDetails.js'
import { BUILTIN_TEMPLATES, freshTemplates, isSelectableTemplate, recipeFor, sampleSetFor, studioStatus, picturesFor, samplesFor, canUseTemplate, contentFor } from '../utils/templates.js'
import { contentForShop } from '../utils/templateContent.js'
import { templateAllowed } from '../utils/plans.js'

// A Free shop can keep the template it already has, but can only switch to
// one of the free ones (utils/plans.js FREE_TEMPLATES)
export const LOCKED_TEMPLATE_MESSAGE =
  'This template is part of the Basic and Pro plans. Upgrade to use it, or pick a free one: Classic, Minimal, Bold, Fresh or Catalog.'
const lockedSwitch = (store, next, current) => Boolean(next) && next !== current && !templateAllowed(store, next)
import { sampleContent } from '../utils/sampleData.js'
import Category from '../models/Category.js'

// A template a shop may wear: built-in, published in the Studio, or a Studio
// template that was later hidden (shops already using it keep it). Drafts and
// templates waiting for review are never usable.
const isUsableTemplate = (t) => isSelectableTemplate(t) || studioStatus(t) === 'hidden'

// Studio templates aren't in the frontend code, so their recipe travels with
// the theme. The recipe is never saved on the shop: it's always the latest.
function withRecipe(theme) {
  if (!theme) return theme
  const { recipe: _ignored, sampleSet: _ignored2, pictures: _ignored3, samples: _ignored4, ...rest } = theme
  const recipe = recipeFor(rest.template)
  return recipe ? { ...rest, recipe, sampleSet: sampleSetFor(rest.template), pictures: picturesFor(rest.template) || {}, samples: samplesFor(rest.template) } : rest
}

const TOP_LEVEL_FIELDS = ['storeName', 'contactEmail', 'contactPhone', 'whatsappNumber']

// Only these nested fields can be changed through the API
const SECTION_FIELDS = {
  address: ['line1', 'city', 'state', 'country'],
  social: ['instagram', 'x', 'tiktok'],
  seo: ['title', 'description', 'image', 'googleVerification'],
  shipping: ['flatRate', 'freeShippingThreshold', 'internationalEnabled', 'internationalRate'],
  tax: ['rate', 'label'],
  pickup: ['enabled', 'name', 'address', 'readyTime'],
  bankTransfer: ['enabled', 'bankName', 'accountNumber', 'accountName', 'bankCode', 'zelle', 'venmo', 'cashApp', 'note', 'holdHours'],
  payOnDelivery: ['enabled', 'note'],
  announcement: ['enabled', 'text', 'link'],
  homeArrivals: ['enabled', 'title', 'subtitle', 'count'],
  homeBestSellers: ['enabled', 'label', 'title'],
  homeBanner: ['enabled', 'image', 'heading', 'text', 'buttonLabel', 'buttonLink'],
  homeCategoryRow: ['enabled', 'title', 'category'],
  homeFeatured: ['enabled', 'title', 'image', 'buttonLabel', 'buttonLink', 'category'],
}

const NUMBER_FIELDS = new Set([
  'shipping.flatRate',
  'shipping.freeShippingThreshold',
  'shipping.internationalRate',
  'tax.rate',
  'homeArrivals.count',
  'bankTransfer.holdHours',
])
const BOOLEAN_FIELDS = new Set([
  'pickup.enabled',
  'shipping.internationalEnabled',
  'bankTransfer.enabled',
  'payOnDelivery.enabled',
  'announcement.enabled',
  'homeArrivals.enabled',
  'homeBestSellers.enabled',
  'homeBanner.enabled',
  'homeCategoryRow.enabled',
  'homeFeatured.enabled',
])

// ---------- theme and opening hours: stricter checks ----------
// These must match frontend utils/themes.js. Empty string = "use the template's own".
// The 8 built-in templates (Template Studio ones live in utils/templates.js)
export const TEMPLATES = BUILTIN_TEMPLATES
const HEADING_FONTS = ['poppins', 'epilogue', 'anton', 'playfair', 'jakarta']
const BODY_FONTS = ['epilogue', 'poppins', 'jakarta']
const RADII = ['square', 'soft', 'round']
const HEX = /^#[0-9a-f]{6}$/i
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

// Throws a message the admin can read; returns the clean values to save
export function cleanTheme(input) {
  const out = {}
  const pick = (field, allowed, label) => {
    if (input[field] === undefined) return
    const value = String(input[field]).trim().toLowerCase()
    if (value !== '' && !allowed.includes(value)) throw new Error(`Unknown ${label}`)
    out[field] = value
  }

  if (input.template !== undefined) {
    const t = String(input.template).trim().toLowerCase()
    if (!isUsableTemplate(t)) throw new Error('Unknown template')
    out.template = t
  }
  pick('headingFont', HEADING_FONTS, 'heading font')
  pick('bodyFont', BODY_FONTS, 'text font')
  pick('radius', RADII, 'corner style')

  for (const field of ['addLabel', 'buyLabel']) {
    if (input[field] === undefined) continue
    const v = String(input[field] ?? '').replace(/\s+/g, ' ').trim()
    if (v.length > 24) throw new Error('Button words: 24 characters at most')
    if (/[<>]/.test(v)) throw new Error('Button words: plain text only')
    out[field] = v
  }

  if (input.brandColor !== undefined) {
    const c = String(input.brandColor).trim().toLowerCase()
    if (c !== '' && !HEX.test(c)) throw new Error('Brand colour must look like #1a2b3c')
    out.brandColor = c
  }
  return out
}

export function cleanHours(input) {
  const out = {}
  if (input.enabled !== undefined) out.enabled = Boolean(input.enabled)

  if (input.timezone !== undefined) {
    const tz = String(input.timezone).trim()
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
    } catch {
      throw new Error('Unknown time zone')
    }
    out.timezone = tz
  }

  if (input.whenClosed !== undefined) {
    if (!['block', 'preorder'].includes(input.whenClosed)) {
      throw new Error('"When closed" must be block or preorder')
    }
    out.whenClosed = input.whenClosed
  }

  for (const day of DAYS) {
    for (const part of ['Open', 'Close']) {
      const key = `${day}${part}`
      if (input[key] === undefined) continue
      const value = String(input[key]).trim()
      if (!TIME.test(value)) throw new Error(`${key} must be a time like 09:00`)
      out[key] = value
    }
    if (input[`${day}Closed`] !== undefined) out[`${day}Closed`] = Boolean(input[`${day}Closed`])
  }
  return out
}

// Always returns the shop's settings document, creating it with defaults the
// first time (named after the shop). Used by the order controller so shipping
// and tax are decided on the server.
// store: the shop (req.store), or its id
export async function getStoreSettings(store) {
  const storeId = store?._id || store
  if (!storeId) throw new Error('getStoreSettings needs a store')
  return upsertSafely(() =>
    Settings.findOneAndUpdate(
      { store: storeId },
      { $setOnInsert: { storeName: store?.name || 'My Store' } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    )
  )
}

// What the storefront gets: the live design, never the unpublished draft.
// preview: the shop's owner looking at the builder's preview gets the draft
// applied instead, so they see their changes before customers do.
export function storefrontSettings(settings, { preview = false } = {}) {
  const out = typeof settings.toObject === 'function' ? settings.toObject() : { ...settings }
  const draft = out.draft
  delete out.draft
  out.homeSections = liveSections(out)
  if (preview && draft) {
    if (draft.theme) out.theme = { ...out.theme, ...draft.theme }
    if (Array.isArray(draft.homeSections)) out.homeSections = draft.homeSections
    out.isPreview = true
  }
  out.theme = withRecipe(out.theme)
  return out
}

// Public: nothing in here is secret, and the storefront needs it.
// ?preview=1 from the shop's owner shows the builder draft.
export const getSettings = async (req, res) => {
  try {
    const settings = await getStoreSettings(req.store)
    await freshTemplates()
    const preview = req.query?.preview === '1' && canManageStore(req.user, req.store)
    // Checkout needs to know whether card payment is set up, with the shop's
    // provider (Paystack or Stripe). paystackReady keeps its old name for
    // older browsers: it means "card payment works".
    const provider = settings.onlinePayments === 'stripe' ? resolveStripe : resolvePaystack
    const paystackReady = await provider(req.store._id).then((r) => r.source !== 'none').catch(() => false)
    // Newsletter and bookings: on or off, and their words (utils/features.js)
    const features = publicFeatures(await FeatureSettings.findOne({ store: req.store._id }).lean().catch(() => null))
    res.json({ ...storefrontSettings(settings, { preview }), paystackReady, features })
  } catch (error) {
    res.status(500).json({ message: error.message })
  }
}

export const updateSettings = async (req, res) => {
  try {
    const settings = await getStoreSettings(req.store)

    for (const field of TOP_LEVEL_FIELDS) {
      if (req.body[field] !== undefined) {
        settings[field] = String(req.body[field]).trim()
      }
    }

    for (const [section, fields] of Object.entries(SECTION_FIELDS)) {
      const incoming = req.body[section]
      if (!incoming || typeof incoming !== 'object') continue

      for (const field of fields) {
        if (incoming[field] === undefined) continue
        const path = `${section}.${field}`
        let value = incoming[field]

        if (NUMBER_FIELDS.has(path)) {
          value = Number(value)
          if (Number.isNaN(value) || value < 0) {
            return res.status(400).json({ message: `${field} must be a number, 0 or higher` })
          }
          if (path === 'tax.rate' && value > 100) {
            return res.status(400).json({ message: 'Tax rate cannot be more than 100%' })
          }
          if (path === 'bankTransfer.holdHours') {
            value = Math.round(value)
            if (value < 1 || value > 168) return res.status(400).json({ message: 'Hold transfer orders for 1 to 168 hours (a week)' })
          }
          if (path === 'homeArrivals.count') {
            value = Math.round(value)
            if (value < 1 || value > 24) {
              return res
                .status(400)
                .json({ message: 'Number of new arrivals must be between 1 and 24' })
            }
          }
        } else if (BOOLEAN_FIELDS.has(path)) {
          value = Boolean(value)
        } else {
          value = String(value).trim().slice(0, 300)
        }

        settings[section][field] = value
      }
    }

    // Search & sharing: short enough for Google, a real picture address and
    // only the code part of Google's verification tag
    if (req.body.seo && typeof req.body.seo === 'object') {
      const seo = settings.seo || {}
      if ((seo.title || '').length > 70) return res.status(400).json({ message: 'Search title: 70 characters at most (Google cuts longer ones)' })
      if ((seo.description || '').length > 160) return res.status(400).json({ message: 'Search description: 160 characters at most' })
      if (seo.image && !/^https:\/\/[^\s"'<>]+$/i.test(seo.image)) return res.status(400).json({ message: 'Sharing picture: upload a picture (it must start with https://)' })
      if (seo.googleVerification) {
        // Accept the whole tag pasted from Google, keep only the code
        const code = (seo.googleVerification.match(/content=["']?([A-Za-z0-9_-]{10,100})/) || [null, seo.googleVerification])[1].trim()
        if (!/^[A-Za-z0-9_-]{10,100}$/.test(code)) return res.status(400).json({ message: 'Google verification: paste the code from Google Search Console (letters, numbers, - and _)' })
        settings.seo.googleVerification = code
      }
    }

    // Currency, and who takes card payments. Paystack can only charge in the
    // currencies its accounts settle, so a euro shop needs Stripe.
    if (req.body.currency !== undefined) {
      if (!CURRENCY_CODES.includes(req.body.currency)) return res.status(400).json({ message: 'Choose one of the listed currencies' })
      settings.currency = req.body.currency
    }
    if (req.body.onlinePayments !== undefined) {
      if (!['paystack', 'stripe'].includes(req.body.onlinePayments)) return res.status(400).json({ message: 'Choose Paystack or Stripe' })
      settings.onlinePayments = req.body.onlinePayments
    }
    if ((settings.onlinePayments || 'paystack') === 'paystack' && !PAYSTACK_CURRENCIES.includes(settings.currency || 'NGN')) {
      return res.status(400).json({
        message: `Paystack can't take payments in ${settings.currency}. Use Stripe for card payments (Admin → Payments), or pick ${PAYSTACK_CURRENCIES.join(', ')}.`,
      })
    }

    // Bank transfer needs real details before it can be switched on.
    // Nigerian (NUBAN) account numbers are 10 digits; elsewhere, IBANs and
    // other account numbers are up to 34 letters and numbers.
    const bt = settings.bankTransfer || {}
    const nuban = (settings.currency || 'NGN') === 'NGN'
    if (bt.accountNumber && !(nuban ? /^\d{10}$/ : /^[A-Za-z0-9 -]{4,40}$/).test(bt.accountNumber)) {
      return res.status(400).json({ message: nuban ? 'The account number must be 10 digits' : 'Check the account number (letters and numbers only)' })
    }
    if (bt.bankCode && !/^[A-Za-z0-9 -]{4,20}$/.test(bt.bankCode)) {
      return res.status(400).json({ message: 'Check the routing number / sort code / SWIFT code (letters and numbers only)' })
    }
    // Zelle: an email or phone number. Venmo: @username. Cash App: $cashtag.
    if (bt.zelle && !/^([^\s@]+@[^\s@]+\.[^\s@]+|\+?[\d ()-]{7,20})$/.test(bt.zelle)) {
      return res.status(400).json({ message: 'Zelle: enter the email or phone number your Zelle uses' })
    }
    if (bt.venmo) {
      const handle = bt.venmo.replace(/^@/, '')
      if (!/^[A-Za-z0-9_-]{3,30}$/.test(handle)) return res.status(400).json({ message: 'Venmo: enter your @username' })
      settings.bankTransfer.venmo = `@${handle}`
    }
    if (bt.cashApp) {
      const tag = bt.cashApp.replace(/^\$/, '')
      if (!/^[A-Za-z][A-Za-z0-9]{0,19}$/.test(tag)) return res.status(400).json({ message: 'Cash App: enter your $cashtag' })
      settings.bankTransfer.cashApp = `$${tag}`
    }
    const someBankField = bt.bankName || bt.accountNumber || bt.accountName
    if (someBankField && !hasBankDetails(bt) && bt.enabled) {
      return res.status(400).json({ message: 'Add the bank name, account number and account name, or clear them and use Zelle, Venmo or Cash App only' })
    }
    if (bt.enabled && !hasBankDetails(bt) && payApps(bt).length === 0) {
      return res.status(400).json({ message: 'Add your bank details (or Zelle, Venmo or Cash App) to turn on bank transfer' })
    }

    // Theme and hours have their own, stricter rules
    const special = { theme: cleanTheme, hours: cleanHours }
    for (const [section, clean] of Object.entries(special)) {
      const incoming = req.body[section]
      if (!incoming || typeof incoming !== 'object') continue
      let values
      try {
        values = clean(incoming)
      } catch (err) {
        return res.status(400).json({ message: err.message })
      }
      if (section === 'theme' && lockedSwitch(req.store, values.template, settings.theme?.template)) {
        return res.status(403).json({ message: LOCKED_TEMPLATE_MESSAGE, code: 'PLAN_LIMIT' })
      }
      for (const [field, value] of Object.entries(values)) settings[section][field] = value
    }

    const saved = await settings.save()
    res.json(storefrontSettings(saved))
  } catch (error) {
    res.status(400).json({ message: error.message })
  }
}
// ---------- the builder's draft ----------
// The builder saves here as the merchant works. Nothing changes for customers
// until they press "Publish changes".

const THEME_FIELDS = ['template', 'brandColor', 'headingFont', 'bodyFont', 'radius']

// The design being edited: the draft if there is one, otherwise the live design
function designOf(settings) {
  const live = {
    theme: Object.fromEntries(THEME_FIELDS.map((f) => [f, settings.theme?.[f] ?? ''])),
    homeSections: liveSections(settings.toObject ? settings.toObject() : settings),
  }
  live.theme = withRecipe(live.theme)
  const draft = settings.draft
  if (!draft) return { ...live, hasDraft: false }
  return {
    theme: withRecipe({ ...live.theme, ...(draft.theme || {}) }),
    homeSections: Array.isArray(draft.homeSections) ? draft.homeSections : live.homeSections,
    hasDraft: true,
    draftUpdatedAt: draft.updatedAt || null,
  }
}

// GET /api/settings/draft  (admin)
export const getDraft = async (req, res) => {
  try {
    const settings = await getStoreSettings(req.store)
    await freshTemplates()
    res.json(designOf(settings))
  } catch (error) {
    console.error('getDraft error:', error)
    res.status(500).json({ message: 'Something went wrong' })
  }
}

// Checks a design from the browser: { theme?, homeSections? }
// email: the signed-in account, for private templates (made for particular
// clients): a shop can keep its own, but only switch to one it's allowed
export function cleanDesign(body, current, email) {
  const next = { theme: current.theme, homeSections: current.homeSections }
  if (body.theme !== undefined) {
    if (!body.theme || typeof body.theme !== 'object') throw new SectionError('Theme must be an object')
    next.theme = { ...current.theme, ...cleanTheme(body.theme) }
    if (next.theme.template !== current.theme?.template && !canUseTemplate(next.theme.template, email)) {
      throw new SectionError('Unknown template')
    }
  }
  if (body.homeSections !== undefined) next.homeSections = cleanSections(body.homeSections)
  return next
}

// PUT /api/settings/draft  { theme?, homeSections? }  (admin)
export const saveDraft = async (req, res) => {
  try {
    const settings = await getStoreSettings(req.store)
    let next
    try {
      next = cleanDesign(req.body || {}, designOf(settings), req.user?.email)
    } catch (error) {
      if (error instanceof SectionError || error.message) return res.status(400).json({ message: error.message })
      throw error
    }
    settings.draft = { theme: next.theme, homeSections: next.homeSections, updatedAt: new Date() }
    settings.markModified?.('draft')
    await settings.save()
    res.json(designOf(settings))
  } catch (error) {
    console.error('saveDraft error:', error)
    res.status(500).json({ message: 'Something went wrong' })
  }
}

// POST /api/settings/draft/publish  (admin): the draft becomes what customers see
export const publishDraft = async (req, res) => {
  try {
    const settings = await getStoreSettings(req.store)
    if (!settings.draft) return res.status(400).json({ message: 'There are no changes to publish' })
    const design = designOf(settings)
    // Checked again: the rules may have changed since it was saved
    let clean
    try {
      clean = { theme: cleanTheme(design.theme), homeSections: cleanSections(design.homeSections) }
    } catch (error) {
      return res.status(400).json({ message: error.message })
    }
    // Trying a locked template in the draft is fine; publishing it needs a plan that has it
    if (lockedSwitch(req.store, clean.theme.template, settings.theme?.template)) {
      return res.status(403).json({ message: LOCKED_TEMPLATE_MESSAGE, code: 'PLAN_LIMIT' })
    }
    for (const [field, value] of Object.entries(clean.theme)) settings.theme[field] = value
    settings.homeSections = clean.homeSections
    settings.draft = null
    settings.markModified?.('homeSections')
    settings.markModified?.('draft')
    await settings.save()
    res.json({ ...designOf(settings), settings: storefrontSettings(settings) })
  } catch (error) {
    console.error('publishDraft error:', error)
    res.status(500).json({ message: 'Something went wrong' })
  }
}

// DELETE /api/settings/draft  (admin): throw the unpublished changes away
export const discardDraft = async (req, res) => {
  try {
    const settings = await getStoreSettings(req.store)
    settings.draft = null
    settings.markModified?.('draft')
    await settings.save()
    res.json(designOf(settings))
  } catch (error) {
    console.error('discardDraft error:', error)
    res.status(500).json({ message: 'Something went wrong' })
  }
}

// GET /api/settings/template-homepage/:template  (admin)
// A template's own homepage made ready for this shop: its name in the words,
// pictures filled in, and rows for categories the shop doesn't have showing
// its newest products. The builder puts it in the draft; nothing is saved here.
export const getTemplateHomepage = async (req, res) => {
  try {
    await freshTemplates()
    const id = String(req.params.template || '')
    if (!isSelectableTemplate(id) || !canUseTemplate(id, req.user?.email)) return res.status(404).json({ message: 'Template not found' })
    const settings = await getStoreSettings(req.store)
    const name = settings.storeName || req.store.name || 'Your shop'
    const categories = (await Category.find({ store: req.store._id }).select('name').lean()).map((c) => c.name)
    const pictures = sampleContent(sampleSetFor(id), name, picturesFor(id), samplesFor(id)).picture
    res.json(contentForShop(contentFor(id), name, pictures, categories))
  } catch (error) {
    console.error('getTemplateHomepage error:', error)
    res.status(500).json({ message: 'Something went wrong' })
  }
}
