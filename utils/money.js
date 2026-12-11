// Money in a shop's own currency. A shop picks its currency in Admin →
// Settings; every price, order and email is in it. Amounts are stored in the
// main unit (naira, dollars), and payment providers get them x100 (kobo,
// cents): every currency here has 2 decimal places.
// Keep in step with frontend utils/money.js.

export const CURRENCIES = {
  NGN: { symbol: '₦', name: 'Nigerian naira (₦)' },
  USD: { symbol: '$', name: 'US dollar ($)' },
  EUR: { symbol: '€', name: 'Euro (€)' },
  GBP: { symbol: '£', name: 'British pound (£)' },
  CAD: { symbol: 'CA$', name: 'Canadian dollar (CA$)' },
  AUD: { symbol: 'A$', name: 'Australian dollar (A$)' },
  GHS: { symbol: 'GH₵', name: 'Ghanaian cedi (GH₵)' },
  KES: { symbol: 'KSh ', name: 'Kenyan shilling (KSh)' },
  ZAR: { symbol: 'R', name: 'South African rand (R)' },
}
export const CURRENCY_CODES = Object.keys(CURRENCIES)

// What each payment provider can charge in. Paystack: only what its African
// accounts settle; Stripe: all of the above.
export const PAYSTACK_CURRENCIES = ['NGN', 'USD', 'GHS', 'KES', 'ZAR']
export const STRIPE_CURRENCIES = CURRENCY_CODES

export const currencyOf = (code) => (CURRENCIES[code] ? code : 'NGN')

// ₦18,500 · $19.99 · €12.50 · -$5
export function formatMoney(amount, code = 'NGN') {
  const c = CURRENCIES[currencyOf(code)]
  const value = Number(amount) || 0
  const abs = Math.round(Math.abs(value) * 100) / 100
  const decimals = Number.isInteger(abs) ? 0 : 2
  return `${value < 0 ? '-' : ''}${c.symbol}${abs.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: 2 })}`
}

// Naira shops round tax and the like to whole naira (as they always have);
// other currencies keep cents.
export const roundMoney = (amount, code = 'NGN') =>
  currencyOf(code) === 'NGN' ? Math.round(amount) : Math.round(amount * 100) / 100

// Minor units (kobo, cents) for payment providers
export const toMinor = (amount) => Math.round(Number(amount) * 100)
