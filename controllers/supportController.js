import { sendSupportMessage, supportInbox } from '../utils/email.js'
import { cleanEmail, isString } from '../utils/validate.js'

// The Support page on the main site: how to reach us, and a contact form
// that emails the support inbox.
//
// Server settings (Render):
//   SUPPORT_EMAIL     the address shown on the page (default: support@<PLATFORM_DOMAIN>,
//                     the same address the Terms page gives)
//   SUPPORT_WHATSAPP  WhatsApp number with country code, e.g. 2348012345678 (button hidden if unset)
//   SUPPORT_INBOX     where form messages go (default: SUPPORT_EMAIL, then EMAIL_FROM)

export const SUPPORT_TOPICS = ['Setting up my shop', 'Payments and payouts', 'Plans and billing', 'Domain', 'Report a problem', 'Something else']

const text = (v, max) => (isString(v) ? v.trim().replace(/\s+\n/g, '\n').slice(0, max) : '')

export const supportInfo = (req, res) => {
  const domain = process.env.PLATFORM_DOMAIN || 'ehistore.com'
  const shown = process.env.SUPPORT_EMAIL || `support@${domain}`
  const whatsapp = String(process.env.SUPPORT_WHATSAPP || '').replace(/\D/g, '')
  res.json({
    email: shown,
    whatsapp: whatsapp.length >= 10 ? whatsapp : '',
    topics: SUPPORT_TOPICS,
    formOn: Boolean(supportInbox()) && Boolean(process.env.BREVO_API_KEY || process.env.RESEND_API_KEY),
  })
}

export const contactSupport = async (req, res) => {
  try {
    const body = req.body || {}
    // a hidden field people can't see; bots fill it in
    if (text(body.website, 200)) return res.json({ ok: true })
    const name = text(body.name, 80)
    const email = cleanEmail(body.email)
    const topic = SUPPORT_TOPICS.includes(body.topic) ? body.topic : 'Something else'
    const shop = text(body.shop, 120)
    const message = text(body.message, 3000)
    if (!name) return res.status(400).json({ message: 'Please add your name.' })
    if (!email) return res.status(400).json({ message: 'Please add a valid email address so we can reply.' })
    if (message.length < 10) return res.status(400).json({ message: 'Please tell us a little more (at least 10 characters).' })

    const result = await sendSupportMessage({ name, email, topic, shop, message })
    if (!result.ok) {
      console.error('Support message not sent:', result.detail)
      return res.status(503).json({ message: "We couldn't send your message right now. Please email or WhatsApp us instead." })
    }
    res.json({ ok: true })
  } catch (error) {
    res.status(500).json({ message: 'Something went wrong. Please email or WhatsApp us instead.' })
  }
}
