// Plan prices and limits, read from the server's environment variables, so the
// platform owner can change them on Render (Environment tab) without new code.
//
//   PLAN_BASIC_PRICE      monthly price of Basic in Naira      (default 5000)
//   PLAN_PRO_PRICE        monthly price of Pro in Naira        (default 12000)
//   PLAN_BASIC_PRICE_USD / PLAN_PRO_PRICE_USD
//                         monthly prices in US dollars, for merchants abroad
//                         paying by card in dollars (default 0 = dollar billing
//                         off). Your platform Paystack account must have USD
//                         payments switched on.
//   TRIAL_DAYS            free days of live selling            (default 7)
//   GRACE_DAYS            days a shop stays live after a
//                         missed payment                       (default 7)
//   BASIC_PRODUCT_LIMIT   most products a Basic shop can have  (default 100)
//   FREE_PRODUCT_LIMIT    most products a Free shop can show   (default 20)
//   MAX_SHOPS_PER_MERCHANT how many shops one merchant can own (default 5)
//   NEWSLETTER_DAILY_BASIC newsletter emails a Basic shop can send a day (default 100)
//   NEWSLETTER_DAILY_PRO   the same for Pro                    (default 500)
//                          Keep the total under what your email service
//                          allows (Brevo's free plan: 300 a day for everything).
//
// Values are read every time they are needed, so a change on Render applies as
// soon as the server restarts with it. A bad value (empty, negative, "abc")
// falls back to the default and is reported once in the server log.

const DEFAULTS = {
  PLAN_BASIC_PRICE: 5000,
  PLAN_PRO_PRICE: 12000,
  PLAN_BASIC_PRICE_USD: 0,
  PLAN_PRO_PRICE_USD: 0,
  TRIAL_DAYS: 7,
  GRACE_DAYS: 7,
  BASIC_PRODUCT_LIMIT: 100,
  FREE_PRODUCT_LIMIT: 20,
  MAX_SHOPS_PER_MERCHANT: 5,
  NEWSLETTER_DAILY_BASIC: 100,
  NEWSLETTER_DAILY_PRO: 500,
}

// Sensible ceilings, so a typo like 70000 trial days can't give shops away
const MAXIMUMS = {
  PLAN_BASIC_PRICE: 10_000_000,
  PLAN_PRO_PRICE: 10_000_000,
  PLAN_BASIC_PRICE_USD: 100_000,
  PLAN_PRO_PRICE_USD: 100_000,
  TRIAL_DAYS: 90,
  GRACE_DAYS: 60,
  BASIC_PRODUCT_LIMIT: 1_000_000,
  FREE_PRODUCT_LIMIT: 1_000_000,
  MAX_SHOPS_PER_MERCHANT: 100,
  NEWSLETTER_DAILY_BASIC: 1_000_000,
  NEWSLETTER_DAILY_PRO: 1_000_000,
}

const warned = new Set()

export function envNumber(name) {
  const raw = process.env[name]
  if (raw === undefined || String(raw).trim() === '') return DEFAULTS[name]

  const value = Number(String(raw).replace(/[,_\s₦$]/g, ''))
  const valid = Number.isInteger(value) && value >= 0 && value <= MAXIMUMS[name]
  if (!valid) {
    if (!warned.has(name)) {
      console.warn(`Plans: ${name}="${raw}" is not a whole number from 0 to ${MAXIMUMS[name]}. Using ${DEFAULTS[name]}.`)
      warned.add(name)
    }
    return DEFAULTS[name]
  }
  return value
}

// The templates a Free shop can publish: the first five built-in ones.
// Every other template (built-in or from the Template Studio) needs Basic or Pro.
export const FREE_TEMPLATES = ['classic', 'minimal', 'bold', 'fresh', 'catalog']

export function getPlans() {
  return {
    free: {
      id: 'free',
      name: 'Free',
      price: 0,
      productLimit: envNumber('FREE_PRODUCT_LIMIT'),
      customDomain: false,
      staffAccounts: false,
      ownTemplates: false,
      allTemplates: false,
      poweredBy: true,
      newsletterDaily: 0,
    },
    basic: {
      id: 'basic',
      name: 'Basic',
      price: envNumber('PLAN_BASIC_PRICE'),
      productLimit: envNumber('BASIC_PRODUCT_LIMIT'),
      customDomain: false,
      staffAccounts: false,
      ownTemplates: false,
      allTemplates: true,
      poweredBy: false,
      newsletterDaily: envNumber('NEWSLETTER_DAILY_BASIC'),
    },
    pro: {
      id: 'pro',
      name: 'Pro',
      price: envNumber('PLAN_PRO_PRICE'),
      productLimit: Infinity,
      customDomain: true,
      staffAccounts: true,
      ownTemplates: true,
      allTemplates: true,
      poweredBy: false,
      newsletterDaily: envNumber('NEWSLETTER_DAILY_PRO'),
    },
  }
}

// Dollar prices, or null when dollar billing is off (either price is 0)
export function usdPrices() {
  const basic = envNumber('PLAN_BASIC_PRICE_USD')
  const pro = envNumber('PLAN_PRO_PRICE_USD')
  return basic > 0 && pro > 0 ? { basic, pro } : null
}
export const BILLING_CURRENCIES = ['NGN', 'USD']

export const trialDays = () => envNumber('TRIAL_DAYS')
export const graceDays = () => envNumber('GRACE_DAYS')

const DAY = 24 * 60 * 60 * 1000

// The plan a shop is really on right now. store.plan is the plan the merchant
// chose (Basic or Pro); it only applies while it's paid for (or in the grace
// days after a missed payment), during the free trial, or before the shop is
// first published. Otherwise the shop is on Free: still open and selling,
// with Free's limits. Demo shops always get everything.
export function effectivePlanId(store, now = new Date()) {
  const chosen = store?.plan === 'pro' ? 'pro' : 'basic'
  if (!store) return chosen
  if (store.isDemo) return 'pro'
  if (!store.publishedAt) return chosen
  const t = now.getTime()
  const paidUntil = store.currentPeriodEnd ? new Date(store.currentPeriodEnd).getTime() : 0
  const trialUntil = store.trialEndsAt ? new Date(store.trialEndsAt).getTime() : 0
  if (paidUntil && paidUntil + graceDays() * DAY > t) return chosen
  if (trialUntil > t) return chosen
  return 'free'
}

export function planFor(store, now = new Date()) {
  return getPlans()[effectivePlanId(store, now)]
}

// Can this shop publish (or switch to) this template on its current plan?
export const templateAllowed = (store, template) => planFor(store).allTemplates || FREE_TEMPLATES.includes(template)

// For sending to the browser (Infinity doesn't survive JSON)
export function publicPlans() {
  return Object.values(getPlans()).map((p) => ({
    ...p,
    freeTemplates: p.allTemplates ? null : FREE_TEMPLATES,
    productLimit: Number.isFinite(p.productLimit) ? p.productLimit : null,
  }))
}
