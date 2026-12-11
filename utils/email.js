import { getStoreSettings } from '../controllers/settingsController.js'
import Store from '../models/Store.js'
import { storeUrl } from './storeUrl.js'
import Settings from '../models/Settings.js'
import { formatMoney } from './money.js'
import { transferRows, transferTitle } from './transferDetails.js'

const esc = (s = '') =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

// Money in the order's currency (older orders and bookings: naira)
const naira = (n, currency = 'NGN') => formatMoney(n, currency)
const orderRef = (o) => o.orderNumber || `#${String(o._id).slice(-8).toUpperCase()}`
const isPickup = (o) => o.deliveryMethod === 'pickup'

// Everything an email needs about the shop it is for: its name and pickup
// address (Admin → Settings), its web address for links, and where owner
// alerts go. ref: the shop, or its id (e.g. order.store).
async function loadStore(ref) {
  const id = ref?._id || ref
  let store = ref?.slug ? ref : null
  try {
    if (!store) store = await Store.findById(id).lean()
    if (!store) throw new Error('shop not found')
    const settings = await getStoreSettings(store)
    return {
      name: settings.storeName || store.name,
      pickup: settings.pickup || {},
      notifyEmail: store.notifyEmail || settings.contactEmail || '',
      url: (path) => storeUrl(store, path),
    }
  } catch (error) {
    console.error('Could not load shop for email:', error.message)
    return {
      name: store?.name || 'Your shop',
      pickup: {},
      notifyEmail: store?.notifyEmail || '',
      url: (path) => (store ? storeUrl(store, path) : path),
    }
  }
}

// Emails go out from the platform's address (EMAIL_FROM) but show the shop's
// name, and customers' replies go to the shop, not to the platform.
//
// Which service sends them (Render settings):
//   BREVO_API_KEY    use Brevo. EMAIL_FROM must be a sender you verified in
//                    Brevo (Senders, Domains & Dedicated IPs -> Senders), e.g.
//                    a Gmail address, until you have your own domain.
//   RESEND_API_KEY   use Resend (needs a verified domain to email customers).
// If both are set, Brevo is used. If neither, emails are only logged.
function sender(storeName) {
  const configured = process.env.EMAIL_FROM || ''
  const email = (configured.match(/<([^>]+)>/)?.[1] || configured).trim()
  const name = String(storeName || 'Your shop').replace(/["<>\r\n]/g, '').slice(0, 60)
  return { name, email }
}

function fromLine(storeName) {
  const { name, email } = sender(storeName)
  return `"${name}" <${email || 'onboarding@resend.dev'}>`
}

// Each send returns what happened: { ok, service, status, detail }. Failures
// are also logged on Render, with a hint for the usual causes.
async function sendWithBrevo({ to, subject, html, storeName, replyTo, headers }) {
  const from = sender(storeName)
  if (!from.email) {
    const detail = 'BREVO_API_KEY is set but EMAIL_FROM is empty. Set it to a sender verified in Brevo.'
    console.error('Email:', detail)
    return { ok: false, service: 'brevo', status: 0, detail }
  }
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: from,
        to: [to].flat().filter(Boolean).map((email) => ({ email })),
        ...(replyTo ? { replyTo: { email: replyTo } } : {}),
        ...(headers ? { headers } : {}),
        subject,
        htmlContent: html,
      }),
    })
    const text = await res.text()
    if (!res.ok) {
      console.error('Email failed (Brevo):', res.status, text, '|', emailHint('brevo', res.status, text))
      return { ok: false, service: 'brevo', status: res.status, detail: text }
    }
    console.log(`Email sent (Brevo): "${subject}" -> ${[to].flat().join(', ')}`)
    return { ok: true, service: 'brevo', status: res.status, detail: text }
  } catch (error) {
    console.error('Email failed (Brevo): could not reach Brevo:', error.message)
    return { ok: false, service: 'brevo', status: 0, detail: error.message }
  }
}

async function sendWithResend({ to, subject, html, storeName, replyTo, headers }) {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromLine(storeName),
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(headers ? { headers } : {}),
        to,
        subject,
        html,
      }),
    })
    const text = await res.text()
    if (!res.ok) {
      console.error('Email failed (Resend):', res.status, text, '|', emailHint('resend', res.status, text))
      return { ok: false, service: 'resend', status: res.status, detail: text }
    }
    console.log(`Email sent (Resend): "${subject}" -> ${[to].flat().join(', ')}`)
    return { ok: true, service: 'resend', status: res.status, detail: text }
  } catch (error) {
    console.error('Email failed (Resend): could not reach Resend:', error.message)
    return { ok: false, service: 'resend', status: 0, detail: error.message }
  }
}

// Plain-English advice for the usual reasons an email service says no
export function emailHint(service, status, detail = '') {
  const d = String(detail).toLowerCase()
  if (service === 'none') return 'No email service is set up: add BREVO_API_KEY and EMAIL_FROM in Render → Environment, then redeploy.'
  if (service === 'brevo') {
    if (d.includes('ip')) return 'Brevo blocked Render\'s address. In Brevo: your name (top right) → Security → Authorised IPs → turn off "block unknown IP addresses" (Render\'s address changes, so you can\'t list it).'
    if (d.includes('sender') || d.includes('from')) return 'Brevo does not accept the sender. In Brevo → Senders, Domains & Dedicated IPs → Senders, add and verify the exact address in EMAIL_FROM (check the confirmation email Brevo sends to it).'
    if (d.includes('not activated') || d.includes('activate') || d.includes('suspended') || status === 403) return 'Your Brevo account cannot send yet. Log in to Brevo and finish the account profile; if it says the account is not activated or is under review, contact Brevo support to activate transactional emails.'
    if (status === 401) return 'Brevo rejected the API key. Create a new key in Brevo → SMTP & API → API Keys (not the SMTP key), paste it into BREVO_API_KEY on Render, then redeploy.'
    if (status === 0) return 'Render could not reach Brevo. Try again in a minute; if it keeps failing, check EMAIL_FROM and BREVO_API_KEY.'
    return 'Brevo refused the email; the message above says why.'
  }
  if (service === 'resend') {
    if (d.includes('domain')) return 'Resend only sends to other people from a verified domain. Verify your domain in Resend, or use Brevo with a verified Gmail sender instead.'
    if (status === 401 || status === 403) return 'Resend rejected the API key. Create a new key and paste it into RESEND_API_KEY on Render.'
    return 'Resend refused the email; the message above says why.'
  }
  return ''
}

export function emailService() {
  if (process.env.BREVO_API_KEY) return 'brevo'
  if (process.env.RESEND_API_KEY) return 'resend'
  return 'none'
}

async function sendEmail(message) {
  if (!message.to) return { ok: false, service: emailService(), status: 0, detail: 'No address to send to' }
  if (process.env.BREVO_API_KEY) return sendWithBrevo(message)
  if (process.env.RESEND_API_KEY) return sendWithResend(message)
  console.log(`[email skipped - no BREVO_API_KEY or RESEND_API_KEY] ${message.subject} -> ${message.to}`)
  return { ok: false, service: 'none', status: 0, detail: 'No BREVO_API_KEY or RESEND_API_KEY on the server' }
}

// The founder's "Send a test email": the real path every email takes, and
// the answer the email service gave
export async function sendTestEmail(to) {
  const platform = process.env.PLATFORM_NAME || 'EhiStore'
  const result = await sendEmail({
    to,
    subject: `${platform}: test email`,
    storeName: platform,
    html: layout('Emails are working', `<p>If you can read this, ${esc(platform)} can send emails: order confirmations, password resets and client invites.</p><p>Sent at ${esc(new Date().toISOString())}.</p>`, platform),
  })
  const { email } = sender(platform)
  return { ...result, from: email || '', hint: result.ok ? '' : emailHint(result.service, result.status, result.detail) }
}

function layout(heading, body, storeName) {
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">
    <h2 style="margin:0 0 16px">${esc(heading)}</h2>${body}
    <p style="color:#888;font-size:12px;margin-top:32px">${esc(storeName)}</p></div>`
}

// Items, then the price breakdown. Orders placed before the breakdown was
// saved (subtotal of 0) just show the total, as they always did.
function itemsTable(order) {
  const rows = order.items
    .map(
      (i) => `<tr><td style="padding:6px 0">${esc(i.name)} (${esc(i.size)}) × ${i.quantity}</td>
      <td style="padding:6px 0;text-align:right">${naira(i.price * i.quantity, order.currency)}</td></tr>`
    )
    .join('')

  const line = (label, value) =>
    `<tr><td style="padding:3px 0;color:#555">${label}</td><td style="padding:3px 0;text-align:right;color:#555">${value}</td></tr>`

  let breakdown = ''
  if (order.subtotal > 0) {
    breakdown += line('Subtotal', naira(order.subtotal, order.currency))
    if (order.discountAmount > 0) {
      const code = order.discountCode ? ` (${esc(order.discountCode)})` : ''
      breakdown += line(`Discount${code}`, `-${naira(order.discountAmount, order.currency)}`)
    }
    breakdown += line(isPickup(order) ? 'Pickup' : 'Delivery', order.shippingCost > 0 ? naira(order.shippingCost, order.currency) : 'Free')
    if (order.taxAmount > 0) breakdown += line('Tax', naira(order.taxAmount, order.currency))
  }

  return `<table style="width:100%;border-collapse:collapse;border-top:1px solid #eee;border-bottom:1px solid #eee">${rows}${breakdown}
    <tr><td style="padding:8px 0"><b>Total</b></td><td style="text-align:right"><b>${naira(order.totalPrice, order.currency)}</b></td></tr></table>`
}

// Where the order is going: an address for delivery, the store for pickup
function deliveryBlock(order) {
  const a = order.shippingAddress || {}
  if (isPickup(order)) {
    return `<p><b>Pickup from:</b><br>${esc(a.location || 'our store')}<br>${esc(a.phone)}</p>`
  }
  const place = [a.address, a.city, a.state, a.postalCode, a.country].filter(Boolean).map((part) => esc(part)).join(', ')
  return `<p><b>Delivering to:</b><br>${place}<br>${esc(a.phone)}</p>`
}

// The customer's note and the pre-order flag, when there are any
function extrasBlock(order, forAdmin = false) {
  let html = ''
  if (order.isPreOrder) {
    html += forAdmin
      ? `<p style="background:#fff7ed;padding:8px 12px;border-radius:6px"><b>Pre-order:</b> placed while the shop was closed.</p>`
      : `<p style="background:#fff7ed;padding:8px 12px;border-radius:6px"><b>Pre-order:</b> you ordered while we were closed. We will start on it as soon as we open.</p>`
  }
  if (order.customerNote) {
    html += `<p><b>${forAdmin ? 'Customer note' : 'Your note'}:</b><br>${esc(order.customerNote).replace(/\n/g, '<br>')}</p>`
  }
  return html
}

const viewButton = (order, store) =>
  `<p><a href="${esc(store.url(`/orders/${order._id}`))}" style="background:#111;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block">View your order</a></p>`

export async function sendPasswordReset(user, resetUrl, shop) {
  const store = await loadStore(shop)
  await sendEmail({
    to: user.email,
    storeName: store.name,
    subject: 'Reset your password',
    html: layout(
      'Reset your password',
      `<p>Hi ${esc(user.name)}, click below to set a new password. This link expires in 30 minutes.</p>
       <p><a href="${esc(resetUrl)}" style="background:#111;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block">Reset password</a></p>
       <p style="color:#888;font-size:13px">If you did not request this, you can ignore this email.</p>`,
      store.name
    ),
  })
}

export async function sendOrderConfirmation(order) {
  const store = await loadStore(order.store)
  const followUp = isPickup(order)
    ? 'We will email you again when it is ready for pickup.'
    : 'We will email you again as it moves along.'

  await sendEmail({
    to: order.user.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: `Order ${orderRef(order)} confirmed`,
    html: layout(
      `Thanks for your order, ${order.user.name}!`,
      `<p>We have received your payment for order <b>${esc(orderRef(order))}</b>. ${followUp}</p>
       ${itemsTable(order)}
       ${extrasBlock(order)}
       ${deliveryBlock(order)}
       ${viewButton(order, store)}`,
      store.name
    ),
  })
}

// Bank transfer / pay on delivery: the order is in, here's how to pay
export async function sendManualOrderReceived(order) {
  const store = await loadStore(order.store)
  const settings = await Settings.findOne({ store: order.store }).lean()
  let howToPay
  if (order.paymentMethod === 'transfer') {
    const bt = settings?.bankTransfer || {}
    const deadline = order.expiresAt ? new Date(order.expiresAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: settings?.hours?.timezone || 'Africa/Lagos' }) : ''
    // Bank details in the shop's country's words, plus Zelle / Venmo / Cash App
    const rows = transferRows(bt, order.currency || 'NGN', orderRef(order))
    howToPay = `<p>Please send <b>${esc(naira(order.totalPrice, order.currency))}</b> by ${esc(transferTitle(bt).replace(/^Bank transfer/, 'bank transfer'))}:</p>
       <table style="border-collapse:collapse;margin:8px 0 12px">
         ${rows.map(([label, value]) => `<tr><td style="padding:2px 12px 2px 0;color:#666">${esc(label)}</td><td><b>${esc(value)}</b></td></tr>`).join('')}
       </table>
       ${bt.note ? `<p>${esc(bt.note)}</p>` : ''}
       ${deadline ? `<p>We'll hold your items until <b>${esc(deadline)}</b>. We'll email you when the payment is confirmed.</p>` : ''}`
  } else {
    howToPay = `<p>You'll pay <b>${esc(naira(order.totalPrice, order.currency))}</b> when your order arrives.</p>${settings?.payOnDelivery?.note ? `<p>${esc(settings.payOnDelivery.note)}</p>` : ''}`
  }
  await sendEmail({
    to: order.user.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: `Order ${orderRef(order)} received${order.paymentMethod === 'transfer' ? ': how to pay' : ''}`,
    html: layout(
      `Thanks for your order, ${order.user.name}!`,
      `<p>We've received order <b>${esc(orderRef(order))}</b>.</p>
       ${howToPay}
       ${itemsTable(order)}
       ${extrasBlock(order)}
       ${deliveryBlock(order)}
       ${viewButton(order, store)}`,
      store.name
    ),
  })
}

// Sent when a pickup order is ready to collect
export async function sendPickupReady(order) {
  const store = await loadStore(order.store)
  const a = order.shippingAddress || {}
  const location = a.location || store.pickup.name || 'our store'
  const address = store.pickup.address
  const note = order.tracking?.pickupNote

  await sendEmail({
    to: order.user.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: `Your order is ready for pickup - ${orderRef(order)}`,
    html: layout(
      'Your order is ready for pickup',
      `<p>Hi ${esc(order.user.name)}, your order <b>${esc(orderRef(order))}</b> is ready for you to collect.</p>
       <p><b>Pick up from:</b><br>${esc(location)}${address ? `<br>${esc(address)}` : ''}</p>
       ${note ? `<p><b>Note from the store:</b><br>${esc(note)}</p>` : ''}
       <p style="color:#555;font-size:13px">Please have your order number ready when you arrive.</p>
       ${itemsTable(order)}${viewButton(order, store)}`,
      store.name
    ),
  })
}

export async function sendStatusUpdate(order) {
  // For pickup orders, "shipped" means "ready to collect"
  if (order.status === 'shipped' && isPickup(order)) {
    return sendPickupReady(order)
  }

  const pickup = isPickup(order)
  const messages = {
    processing: { subject: 'We are preparing your order', text: 'we have started getting your order ready.' },
    shipped: { subject: 'Your order is on its way', text: 'your order has been handed over for delivery.' },
    delivered: pickup
      ? { subject: 'Thanks for collecting your order', text: 'your order is marked as collected. We hope you love it!' }
      : { subject: 'Your order has been delivered', text: 'your order is marked as delivered. We hope you love it!' },
    cancelled: { subject: 'Your order was cancelled', text: 'your order has been cancelled. If you already paid, please contact us about your refund.' },
  }
  const m = messages[order.status]
  if (!m) return

  const store = await loadStore(order.store)

  const t = order.tracking || {}
  let trackingHtml = ''
  if (order.status === 'shipped') {
    const lines = []
    if (t.courier) lines.push(`Courier: ${esc(t.courier)}`)
    if (t.trackingNumber) lines.push(`Tracking number: ${esc(t.trackingNumber)}`)
    if (t.riderPhone) lines.push(`Rider phone: ${esc(t.riderPhone)}`)
    if (t.estimatedDelivery) lines.push(`Expected by: ${new Date(t.estimatedDelivery).toDateString()}`)
    if (t.trackingUrl && /^https?:\/\//i.test(t.trackingUrl)) {
      lines.push(`<a href="${esc(t.trackingUrl)}">Track your package</a>`)
    }
    if (lines.length) trackingHtml = `<p>${lines.join('<br>')}</p>`
  }

  await sendEmail({
    to: order.user.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: `${m.subject} - ${orderRef(order)}`,
    html: layout(
      m.subject,
      `<p>Hi ${esc(order.user.name)}, ${m.text}</p>${trackingHtml}${itemsTable(order)}${viewButton(order, store)}`,
      store.name
    ),
  })
}

export async function notifyAdminNewOrder(order) {
  const store = await loadStore(order.store)
  const a = order.shippingAddress || {}
  const where = isPickup(order)
    ? `<p><b>Store pickup</b> from ${esc(a.location || 'the store')}</p>`
    : `<p>${[a.address, a.city, a.state, a.postalCode, a.country].filter(Boolean).map((part) => esc(part)).join(', ')}</p>`

  await sendEmail({
    to: store.notifyEmail,
    storeName: store.name,
    subject: `New ${order.isPreOrder ? 'pre-order' : 'order'} ${orderRef(order)} - ${naira(order.totalPrice, order.currency)}${isPickup(order) ? ' (pickup)' : ''}`,
    html: layout(
      'New paid order',
      `<p><b>${esc(order.user.name)}</b> (${esc(order.user.email)}, ${esc(a.phone)}) just paid.</p>
       ${itemsTable(order)}${where}${extrasBlock(order, true)}`,
      store.name
    ),
  })
}

export async function notifyAdminRefundNeeded(order) {
  const store = await loadStore(order.store)
  await sendEmail({
    to: store.notifyEmail,
    storeName: store.name,
    subject: `REFUND NEEDED - order ${orderRef(order)}`,
    html: layout(
      'Refund needed',
      `<p>${esc(order.user.name)} (${esc(order.user.email)}) paid ${naira(order.totalPrice, order.currency)} for order
       <b>${esc(orderRef(order))}</b>, but the order was already cancelled and the stock could not be
       reserved again. Please refund the payment (reference: ${esc(order.paymentReference)}) from your Paystack dashboard.</p>
       ${itemsTable(order)}`,
      store.name
    ),
  })
}

// Sent to the owner whenever the Paystack settings change, so a change they
// didn't make is noticed straight away.
export async function notifyAdminPaymentKeysChanged({ store: shop, by, changes }) {
  // Stripe changes say "Stripe ..." in their list
  const provider = changes.some((c) => /^Stripe/.test(c)) ? 'Stripe' : 'Paystack'
  const store = await loadStore(shop)
  await sendEmail({
    to: store.notifyEmail,
    storeName: store.name,
    subject: `Your ${provider} payment settings were changed`,
    html: layout(
      'Payment settings changed',
      `<p><b>${esc(by.name)}</b> (${esc(by.email)}) changed the ${provider} settings: ${esc(changes.join(', '))}.</p>
       <p>If this was not you, change your admin password straight away and check your ${provider} account.</p>`,
      store.name
    ),
  })
}
// ---------- billing: from the platform to the merchant ----------
// These come from the platform itself (PLATFORM_NAME), not from the shop.

const platformName = () => process.env.PLATFORM_NAME || 'EhiStore'
const day = (d) => new Date(d).toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' })

export async function sendBillingEmail(store, type, extra = {}) {
  const to = store.billing?.email || store.notifyEmail
  if (!to) return
  const billingUrl = storeUrl(store, '/admin/billing')
  const button = (label) =>
    `<p><a href="${esc(billingUrl)}" style="background:#111;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block">${esc(label)}</a></p>`
  const shop = `<b>${esc(store.name)}</b>`

  const messages = {
    receipt: () => {
      const p = extra.payment || {}
      const what = p.kind === 'upgrade' ? 'Upgrade to Pro' : `${p.plan === 'pro' ? 'Pro' : 'Basic'} plan, 1 month`
      return {
        subject: `Receipt: ${naira(p.amount, p.currency)} for ${store.name}`,
        heading: 'Thank you for your payment',
        body: `<p>We received ${naira(p.amount, p.currency)} for ${shop}.</p>
          <table style="width:100%;border-collapse:collapse;margin:12px 0">
            <tr><td style="padding:4px 0;color:#666">For</td><td style="text-align:right">${esc(what)}</td></tr>
            <tr><td style="padding:4px 0;color:#666">Reference</td><td style="text-align:right">${esc(p.reference || '')}</td></tr>
            ${p.periodEnd ? `<tr><td style="padding:4px 0;color:#666">Paid until</td><td style="text-align:right">${day(p.periodEnd)}</td></tr>` : ''}
          </table>${button('View billing')}`,
      }
    },
    'trial-ending': () => ({
      subject: `Your free trial ends in ${extra.daysLeft} day${extra.daysLeft === 1 ? '' : 's'}`,
      heading: 'Keep all your features',
      body: `<p>The free trial for ${shop} ends on <b>${day(extra.until)}</b>. After that your shop stays open on the Free plan, which shows up to 20 products and the free templates.</p>
        <p>Choose Basic or Pro to keep everything you have now.</p>${button('Choose a plan')}`,
    }),
    'payment-failed': () => ({
      subject: `Payment failed for ${store.name}`,
      heading: "We couldn't renew your plan",
      body: `<p>We tried to charge your card for ${shop} but the payment didn't go through.</p>
        <p>Your shop stays open${extra.until ? ` until <b>${day(extra.until)}</b>` : ''}. We'll try again tomorrow, or you can pay now with any card.</p>${button('Pay now')}`,
    }),
    free: () => ({
      subject: `${store.name} is now on the Free plan`,
      heading: 'Your shop is on the Free plan',
      body: `<p>${shop} is still open and taking orders, now on the Free plan.</p>
        ${extra.hidden ? `<p><b>${extra.hidden}</b> product${extra.hidden === 1 ? ' is' : 's are'} hidden from customers because Free shows up to ${esc(String(extra.limit ?? 20))}. Nothing has been deleted.</p>` : ''}
        <p>Choose Basic or Pro to show all your products and use every template.</p>${button('Choose a plan')}`,
    }),
  }
  const m = messages[type]?.()
  if (!m) return
  await sendEmail({ to, subject: m.subject, html: layout(m.heading, m.body, platformName()), storeName: platformName() })
}

// A merchant resetting their platform password (from the platform site)
export async function sendPlatformPasswordReset(user, resetUrl) {
  await sendEmail({
    to: user.email,
    storeName: platformName(),
    subject: `Reset your ${platformName()} password`,
    html: layout(
      'Reset your password',
      `<p>Hi ${esc(user.name)}, click below to set a new password. This link expires in 30 minutes.</p>
       <p><a href="${esc(resetUrl)}" style="background:#111;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block">Reset password</a></p>
       <p style="color:#888;font-size:13px">If you did not request this, you can ignore this email.</p>`,
      platformName()
    ),
  })
}

// A shop the founder made for a client: invite them to set their password
export async function sendClientInvite(user, shopName, inviteUrl) {
  return sendEmail({
    to: user.email,
    storeName: platformName(),
    subject: `Your shop "${shopName}" is ready on ${platformName()}`,
    html: layout(
      'Your shop is ready',
      `<p>Hi ${esc(user.name)}, we've set up your online shop <b>${esc(shopName)}</b> on ${esc(platformName())}.</p>
       <p>Click below to choose your password and open it. The link works once and expires in 7 days.</p>
       <p><a href="${esc(inviteUrl)}" style="background:#111;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block">Set my password</a></p>
       <p style="color:#888;font-size:13px">Link expired? Use "Forgot password" on the login page with this email.</p>`,
      platformName()
    ),
  })
}

// ---------- newsletter ----------

const button = (href, label) =>
  `<p><a href="${esc(href)}" style="background:#111;color:#fff;padding:10px 18px;text-decoration:none;border-radius:6px;display:inline-block">${esc(label)}</a></p>`

// Plain text from the owner -> safe paragraphs
const paragraphs = (text) =>
  String(text || '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="line-height:1.6">${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('')

export const loadStoreForEmail = (ref) => loadStore(ref)

// Sign-up from the shop's form: one click to confirm, so nobody can put
// someone else's address on the list
export async function sendNewsletterConfirm(subscriber, shop) {
  const store = await loadStore(shop)
  return sendEmail({
    to: subscriber.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: `Confirm your subscription to ${store.name}`,
    html: layout(
      'One more step',
      `<p>Please confirm you want emails from ${esc(store.name)}: new arrivals, offers and news.</p>
       ${button(store.url(`/newsletter/confirm?t=${subscriber.token}`), 'Yes, subscribe me')}
       <p style="color:#888;font-size:13px">If you didn't sign up, ignore this email and you won't hear from us.</p>`,
      store.name
    ),
  })
}

// One newsletter to one subscriber. `store` comes from loadStoreForEmail,
// loaded once per batch.
export async function sendNewsletterEmail(campaign, subscriber, store) {
  const unsubscribe = store.url(`/unsubscribe?t=${subscriber.token}`)
  const api = (process.env.API_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '')
  // Lets Gmail and others show their own "Unsubscribe" button
  const headers = api
    ? { 'List-Unsubscribe': `<${api}/api/newsletter-unsubscribe/${subscriber.token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    : { 'List-Unsubscribe': `<${unsubscribe}>` }
  const image = /^https:\/\//.test(campaign.image || '')
    ? `<p><img src="${esc(campaign.image)}" alt="" style="max-width:100%;border-radius:8px"></p>`
    : ''
  const link = campaign.buttonLabel && campaign.buttonLink
    ? button(/^https?:\/\//.test(campaign.buttonLink) ? campaign.buttonLink : store.url(campaign.buttonLink), campaign.buttonLabel)
    : ''
  const hello = subscriber.name ? `<p>Hi ${esc(subscriber.name)},</p>` : ''
  return sendEmail({
    to: subscriber.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: campaign.subject,
    headers,
    html: layout(
      campaign.subject,
      `${image}${hello}${paragraphs(campaign.body)}${link}
       <p style="color:#888;font-size:12px;margin-top:28px">You're getting this because you subscribed to ${esc(store.name)}.
       <a href="${esc(unsubscribe)}" style="color:#888">Unsubscribe</a></p>`,
      store.name
    ),
  })
}

// ---------- bookings ----------

const longDate = (date) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const clock = (time) => {
  const [h, m] = time.split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

function bookingBlock(b) {
  const who = b.kind === 'seats' ? `<br>For ${b.partySize} ${b.partySize === 1 ? 'person' : 'people'}` : ''
  const price = b.price > 0 ? `<br>${naira(b.price)}${b.kind === 'seats' ? ' per person' : ''}` : ''
  return `<p style="background:#f6f6f6;padding:12px 16px;border-radius:8px;line-height:1.6">
    <b>${esc(b.serviceName)}</b><br>${esc(longDate(b.date))} at ${esc(clock(b.time))}${who}${price}<br>
    Reference: <b>${esc(b.reference)}</b></p>`
}

const manageLink = (b, store) => store.url(`/booking/${b.reference}?t=${b.manageToken}`)

// Straight after booking: confirmed, or waiting for the shop
export async function sendBookingReceived(booking) {
  if (!booking.customer?.email) return { ok: false, detail: 'No email' }
  const store = await loadStore(booking.store)
  const confirmed = booking.status === 'confirmed'
  return sendEmail({
    to: booking.customer.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: confirmed ? `Booking confirmed: ${booking.reference}` : `Booking request received: ${booking.reference}`,
    html: layout(
      confirmed ? `You're booked, ${booking.customer.name}!` : `Thanks, ${booking.customer.name}`,
      `<p>${confirmed ? 'See you then.' : `${esc(store.name)} will confirm your booking soon. We'll email you when they do.`}</p>
       ${bookingBlock(booking)}
       ${button(manageLink(booking, store), 'View or cancel')}`,
      store.name
    ),
  })
}

// The shop confirmed or cancelled it
export async function sendBookingStatus(booking) {
  if (!booking.customer?.email) return { ok: false, detail: 'No email' }
  if (!['confirmed', 'cancelled'].includes(booking.status)) return { ok: false, detail: 'Nothing to tell' }
  const store = await loadStore(booking.store)
  const confirmed = booking.status === 'confirmed'
  return sendEmail({
    to: booking.customer.email,
    replyTo: store.notifyEmail,
    storeName: store.name,
    subject: confirmed ? `Booking confirmed: ${booking.reference}` : `Booking cancelled: ${booking.reference}`,
    html: layout(
      confirmed ? 'Your booking is confirmed' : 'Your booking was cancelled',
      `${bookingBlock(booking)}
       ${confirmed ? button(manageLink(booking, store), 'View or cancel') : `<p>Want another time? ${button(store.url('/book'), 'Book again')}</p>`}`,
      store.name
    ),
  })
}

export async function notifyAdminNewBooking(booking) {
  const store = await loadStore(booking.store)
  if (!store.notifyEmail) return { ok: false, detail: 'No shop email' }
  const c = booking.customer
  const status = booking.status === 'pending' ? '<p><b>Waiting for you to confirm it</b> in Admin → Bookings.</p>' : ''
  const cancelled = booking.status === 'cancelled'
  return sendEmail({
    to: store.notifyEmail,
    storeName: store.name,
    subject: cancelled ? `Booking cancelled by customer: ${booking.reference}` : `New booking: ${booking.serviceName}, ${booking.date} ${booking.time}`,
    html: layout(
      cancelled ? 'A customer cancelled' : 'New booking',
      `${bookingBlock(booking)}
       <p><b>${esc(c.name)}</b><br>${esc(c.phone)}<br>${esc(c.email)}</p>
       ${booking.note ? `<p><b>Note:</b> ${esc(booking.note)}</p>` : ''}${cancelled ? '' : status}
       ${button(store.url('/admin/bookings'), 'Open bookings')}`,
      store.name
    ),
  })
}

// ---------------- support messages (the Support page on the main site) ----------------

// Where support messages go: SUPPORT_INBOX, else SUPPORT_EMAIL, else the
// address emails are sent from
export function supportInbox() {
  const raw = process.env.SUPPORT_INBOX || process.env.SUPPORT_EMAIL || process.env.EMAIL_FROM || ''
  const match = raw.match(/[^\s<>"]+@[^\s<>"]+/)
  return match ? match[0] : ''
}

export async function sendSupportMessage({ name, email, topic, shop, message }) {
  const to = supportInbox()
  const platform = platformName()
  const lines = esc(message).replace(/\n/g, '<br>')
  const result = await sendEmail({
    to,
    replyTo: email,
    storeName: platform,
    subject: `[Support] ${topic}: ${name}`,
    html: layout(
      `Support: ${topic}`,
      `<p><b>From:</b> ${esc(name)} &lt;${esc(email)}&gt;</p>
       ${shop ? `<p><b>Shop:</b> ${esc(shop)}</p>` : ''}
       <p style="padding:12px;background:#f5f5f7;border-radius:8px">${lines}</p>
       <p style="color:#888;font-size:13px">Reply to this email to answer them directly.</p>`,
      platform
    ),
  })
  if (result.ok) {
    // a copy for the sender, so they know it arrived
    await sendEmail({
      to: email,
      storeName: platform,
      subject: `We got your message: ${topic}`,
      html: layout(
        'Thanks, we got your message',
        `<p>Hi ${esc(name)}, thanks for reaching out to ${esc(platform)}. We'll reply to this email address.</p>
         <p style="padding:12px;background:#f5f5f7;border-radius:8px">${lines}</p>`,
        platform
      ),
    }).catch(() => {})
  }
  return result
}
