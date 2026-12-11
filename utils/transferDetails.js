// How a customer pays by transfer, as label/value rows, in the words their
// country uses: a US shop shows a routing number, a UK one a sort code, a euro
// one an IBAN and BIC. Plus Zelle, Venmo and Cash App, which is how most
// people in the US send money. Used by the order email; keep in step with
// frontend utils/transferDetails.js.

const CODE_LABEL = { USD: 'Routing number', GBP: 'Sort code', EUR: 'BIC / SWIFT', NGN: 'Bank code' }
const NUMBER_LABEL = { EUR: 'IBAN', GBP: 'Account number', USD: 'Account number' }

export const bankCodeLabel = (currency) => CODE_LABEL[currency] || 'SWIFT code'
export const accountNumberLabel = (currency) => NUMBER_LABEL[currency] || 'Account number'

// Bank details count only when complete; each app counts on its own
export const hasBankDetails = (bt = {}) => Boolean(bt.bankName && bt.accountNumber && bt.accountName)
export const payApps = (bt = {}) =>
  [
    ['Zelle', bt.zelle],
    ['Venmo', bt.venmo],
    ['Cash App', bt.cashApp],
  ].filter(([, v]) => v)

// [[label, value], ...] for one order. reference: what to write in the
// transfer's reference / memo, so the merchant can match it
export function transferRows(bt = {}, currency = 'NGN', reference = '') {
  const rows = []
  if (hasBankDetails(bt)) {
    rows.push(['Bank', bt.bankName], [accountNumberLabel(currency), bt.accountNumber])
    if (bt.bankCode) rows.push([bankCodeLabel(currency), bt.bankCode])
    rows.push(['Account name', bt.accountName])
  }
  rows.push(...payApps(bt))
  if (reference) rows.push([currency === 'NGN' ? 'Narration' : 'Reference / memo', reference])
  return rows
}

// "Bank transfer", "Bank transfer or Zelle", "Zelle or Venmo"...
export function transferTitle(bt = {}) {
  const ways = [...(hasBankDetails(bt) ? ['Bank transfer'] : []), ...payApps(bt).map(([name]) => name)]
  if (ways.length <= 1) return ways[0] || 'Bank transfer'
  return `${ways.slice(0, -1).join(', ')} or ${ways[ways.length - 1]}`
}
