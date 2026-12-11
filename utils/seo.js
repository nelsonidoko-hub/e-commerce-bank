import { formatMoney, currencyOf } from './money.js'
import FeatureSettings from '../models/FeatureSettings.js'
import Store from '../models/Store.js'
import Product from '../models/Product.js'
import Category from '../models/Category.js'
import Page from '../models/Page.js'
import Logo from '../models/Logo.js'
import HeroSlide from '../models/HeroSlide.js'
import { getStoreSettings } from '../controllers/settingsController.js'
import { storeState } from './storeAccess.js'
import { storeUrl } from './storeUrl.js'
import { findStore } from '../middleware/storeMiddleware.js'

// Search engines and link previews (Google, WhatsApp, Facebook, X).
//
// The storefront is drawn in the browser, so crawlers that don't run
// JavaScript would see an empty page. The frontend's Vercel function
// (frontend/api/page.js) asks pageMeta() for each address and writes the
// answer into the page's <head>: title, description, picture, canonical
// address, and Google's structured data (products with price and stock).
// sitemapFor() and robotsFor() answer /sitemap.xml and /robots.txt.

const platformName = () => process.env.PLATFORM_NAME || 'EhiStore'
const platformDomain = () => (process.env.PLATFORM_DOMAIN || '').trim().toLowerCase()
const frontend = () => (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '')
export const platformBase = () => (platformDomain() ? `https://${platformDomain()}` : frontend())

const clip = (text, max) => {
  const t = String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trim()}…`
}
// Prices in the shop's currency (set below, per page)
const naira = (n, currency = 'NGN') => formatMoney(n, currency)
// Link previews need a real picture address; drawn sample pictures (data:) can't be shared
const shareable = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : '')
const titleCase = (s) => String(s || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

// Which site an address is: a shop (its own domain, its platform subdomain,
// or ?store= while developing) or the platform itself
export async function siteFor({ host, slug }) {
  const store = await findStore({ host, slug })
  return store ? { store } : { platform: true }
}

// Shops that should not be found: not live, demos, and test shops
const findable = (store) => storeState(store).live && !store.isDemo

// Addresses that are private or useless in search results
const PRIVATE = /^\/(admin|checkout|orders|login|register|forgot-password|reset-password|payment-success|cart|account|search|booking|unsubscribe|newsletter)(\/|$)/
const PLATFORM_PRIVATE = /^\/(dashboard|new-shop|studio|founder|login|forgot-password|reset-password)(\/|$)/

// ---------- page meta ----------

export async function pageMeta({ host, slug, path }) {
  const p = `/${String(path || '/').replace(/^\/+/, '').split('?')[0].split('#')[0]}`
  const site = await siteFor({ host, slug })
  return site.store ? shopMeta(site.store, p) : platformMeta(p)
}

function platformMeta(p) {
  const name = platformName()
  const base = platformBase()
  const pages = {
    '/': {
      title: `${name}: build your online shop in Nigeria`,
      description: `Create a beautiful online shop in minutes. Take payments by Paystack, bank transfer or on delivery, sell on WhatsApp and Instagram, and get found in the ${name} Market Square.`,
    },
    '/templates': { title: `Shop templates | ${name}`, description: `Pick a design made for your kind of business: fashion, food, beauty, gadgets, furniture and more. Every template is yours to change.` },
    '/market': { title: `Market Square: shop Nigerian online stores | ${name}`, description: `Discover products from independent Nigerian shops in one place: fashion, food, beauty, gadgets and more.` },
    '/signup': { title: `Start your shop free | ${name}`, description: `Open your online shop today. Free trial, no card needed.` },
    '/support': { title: `Support | ${name}`, description: `Get help with your ${name} shop: chat on WhatsApp, email us, or send a message. Answers to common questions on payments, plans and domains.` },
    '/terms': { title: `Terms | ${name}`, description: `The terms for using ${name}.` },
    '/acceptable-use': { title: `Acceptable use | ${name}`, description: `What can and can't be sold on ${name}.` },
  }
  const known = pages[p]
  const meta = known || pages['/']
  return {
    title: meta.title,
    description: meta.description,
    url: `${base}${known ? p : '/'}`,
    image: '',
    // The bag logo: shown by Google beside results, and in browser tabs
    icon: `${base}/platform-icon.svg`,
    siteName: name,
    type: 'website',
    noindex: PLATFORM_PRIVATE.test(p) || !known,
    jsonLd:
      p === '/'
        ? [
            // Tells Google the exact name to show ("EhiStore", not "ehistore")
            // and the logo to use for the brand
            { '@context': 'https://schema.org', '@type': 'Organization', name, url: base, logo: `${base}/platform-icon.svg` },
            { '@context': 'https://schema.org', '@type': 'WebSite', name, alternateName: [platformDomain() || name].filter(Boolean), url: base },
          ]
        : [],
  }
}

async function shopMeta(store, p) {
  const settings = await getStoreSettings(store)
  const name = settings.storeName || store.name
  const currency = currencyOf(settings.currency)
  // A shop that isn't open (draft, paused, suspended) shows nothing of its
  // products or pages, here as everywhere else
  if (!storeState(store).live) {
    return { siteName: name, title: name, description: '', url: storeUrl(store, '/'), image: '', type: 'website', noindex: true, jsonLd: [] }
  }
  const seo = settings.seo || {}
  const [logo, slide] = await Promise.all([
    Logo.findOne({ store: store._id }).select('imageUrl').lean(),
    HeroSlide.findOne({ store: store._id }).sort({ order: 1, createdAt: 1 }).select('mediaUrl mediaType heading text').lean(),
  ])
  const logoUrl = shareable(logo?.imageUrl)
  const shopImage = shareable(seo.image) || (slide?.mediaType !== 'video' && shareable(slide?.mediaUrl)) || logoUrl
  const city = settings.address?.city || ''
  const homeDescription =
    clip(seo.description, 160) ||
    clip(`${slide?.text || slide?.heading || `Shop online at ${name}`}${city ? `, ${city}` : ''}. Order online and pay safely.`, 160)

  const base = {
    siteName: name,
    type: 'website',
    image: shopImage,
    // The shop's logo beside its Google results (none: the default icon)
    icon: logoUrl || '',
    verification: seo.googleVerification || '',
    // Not live (draft, paused, suspended), demos and private pages stay out of search
    noindex: !findable(store) || PRIVATE.test(p),
    jsonLd: [],
  }
  const url = (path) => storeUrl(store, path)

  // Home
  if (p === '/') {
    const sameAs = ['instagram', 'x', 'tiktok']
      .map((k) => settings.social?.[k])
      .filter((v) => /^https?:\/\//.test(v || ''))
    return {
      ...base,
      title: clip(seo.title, 70) || clip(`${name}${city ? ` | ${city}` : ''} | Shop online`, 70),
      description: homeDescription,
      url: url('/'),
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'OnlineStore',
          name,
          url: url('/'),
          ...(logoUrl ? { logo: logoUrl } : {}),
          ...(homeDescription ? { description: homeDescription } : {}),
          ...(settings.contactPhone ? { telephone: settings.contactPhone } : {}),
          ...(settings.contactEmail ? { email: settings.contactEmail } : {}),
          ...(city ? { address: { '@type': 'PostalAddress', addressLocality: city, addressRegion: settings.address?.state || undefined, addressCountry: 'NG' } } : {}),
          ...(sameAs.length ? { sameAs } : {}),
        },
        { '@context': 'https://schema.org', '@type': 'WebSite', name, url: url('/') },
      ],
    }
  }

  // A product
  const product = p.match(/^\/product\/([a-f0-9]{24})$/i)
  if (product) {
    const item = await Product.findOne({ _id: product[1], store: store._id, hiddenByPlan: { $ne: true } }).lean()
    if (!item) return { ...base, title: `Not found | ${name}`, description: homeDescription, url: url(p), noindex: true }
    const inStock = (item.sizes || []).some((s) => s.stock > 0)
    const image = shareable(item.image) || shopImage
    const images = [item.image, ...(item.images || [])].map(shareable).filter(Boolean)
    return {
      ...base,
      type: 'product',
      title: clip(`${item.name} | ${naira(item.price, currency)} | ${name}`, 70),
      description: clip(item.description || `${item.name} for ${naira(item.price, currency)} at ${name}. Order online and pay safely.`, 160),
      url: url(p),
      image,
      // samples aren't real products
      noindex: base.noindex || item.isSample,
      price: { amount: item.price, currency },
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: item.name,
          ...(images.length ? { image: images } : {}),
          ...(item.description ? { description: clip(item.description, 500) } : {}),
          category: titleCase(item.category),
          brand: { '@type': 'Brand', name },
          offers: {
            '@type': 'Offer',
            url: url(p),
            priceCurrency: currency,
            price: item.price,
            availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
            itemCondition: 'https://schema.org/NewCondition',
            seller: { '@type': 'Organization', name },
          },
        },
        breadcrumbs(url, [
          ['Home', '/'],
          [titleCase(item.category), `/category/${item.category}`],
          [item.name, p],
        ]),
      ],
    }
  }

  // A category
  const category = p.match(/^\/category\/([^/]+)$/)
  if (category) {
    const key = decodeURIComponent(category[1]).toLowerCase()
    const found = await Category.findOne({ store: store._id, name: key }).select('label name').lean()
    const label = found?.label || titleCase(key)
    const count = await Product.countDocuments({ store: store._id, category: key })
    return {
      ...base,
      title: clip(`${label} | ${name}`, 70),
      description: clip(`Shop ${label.toLowerCase()} at ${name}${count ? `: ${count} products` : ''}. Order online and pay safely.`, 160),
      url: url(`/category/${encodeURIComponent(key)}`),
      noindex: base.noindex || !found,
      jsonLd: [breadcrumbs(url, [['Home', '/'], [label, `/category/${key}`]])],
    }
  }

  if (p === '/shop') {
    return { ...base, title: clip(`Shop all | ${name}`, 70), description: clip(`Everything at ${name}. ${homeDescription}`, 160), url: url('/shop') }
  }

  // The booking page, while the shop takes bookings
  if (p === '/book') {
    const features = await FeatureSettings.findOne({ store: store._id }).lean()
    const b = features?.bookings
    return {
      ...base,
      title: clip(`${b?.label || 'Book now'} | ${name}`, 70),
      description: clip(b?.intro || `Book online with ${name}. Pick a day and time that suits you.`, 160),
      url: url('/book'),
      noindex: base.noindex || !b?.enabled,
    }
  }

  // The shop's own pages (About, FAQ, Shipping...)
  const own = p.match(/^\/([a-z0-9-]{1,60})$/)
  if (own) {
    const page = await Page.findOne({ store: store._id, slug: own[1], published: true }).select('title content').lean()
    if (page) {
      return {
        ...base,
        title: clip(`${page.title} | ${name}`, 70),
        description: clip(page.content, 160) || homeDescription,
        url: url(p),
      }
    }
  }

  return { ...base, title: name, description: homeDescription, url: url(p), noindex: true }
}

function breadcrumbs(url, items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: url(path) })),
  }
}

// ---------- sitemap and robots ----------

const xmlEscape = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]))
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : undefined)

function urlset(entries) {
  const rows = entries
    .slice(0, 50000)
    .map((e) => `  <url><loc>${xmlEscape(e.loc)}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ''}${e.priority ? `<priority>${e.priority}</priority>` : ''}</url>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows}\n</urlset>\n`
}

// The platform's /sitemap.xml is an index: its own pages (/sitemap-pages.xml)
// plus every live shop's own sitemap, so submitting ehistore.com/sitemap.xml
// once in Search Console covers every shop and product, new ones included.
// part: 'pages' asks for just the platform's own pages.
export async function sitemapFor({ host, slug, part }) {
  const site = await siteFor({ host, slug })
  if (site.store) return shopSitemap(site.store)

  const base = platformBase()
  const stores = await Store.find({ isDemo: { $ne: true }, suspended: { $ne: true }, publishedAt: { $ne: null } })
    .select('slug customDomain customDomainVerified plan trialEndsAt currentPeriodEnd publishedAt suspended updatedAt')
    .lean()
  const live = stores.filter(findable)

  if (part === 'pages') {
    // Its public pages and every live shop's homepage
    const entries = ['/', '/templates', '/market', '/signup', '/support'].map((p, i) => ({ loc: `${base}${p}`, priority: i === 0 ? '1.0' : '0.8' }))
    for (const s of live) entries.push({ loc: storeUrl(s, '/'), lastmod: day(s.updatedAt), priority: '0.6' })
    return urlset(entries)
  }

  const domain = platformDomain()
  const maps = [{ loc: `${base}/sitemap-pages.xml` }]
  for (const s of live) {
    const url = storeUrl(s, '/sitemap.xml')
    // A shop on its own .com is a different website to Google: its owner
    // submits that one in their own Search Console
    let shopHost = ''
    try {
      shopHost = new URL(url).hostname
    } catch {
      continue
    }
    if (!domain || !shopHost.endsWith(`.${domain}`)) continue
    maps.push({ loc: url, lastmod: day(s.updatedAt) })
  }
  return sitemapIndex(maps)
}

function sitemapIndex(maps) {
  const body = maps
    .map((m) => `<sitemap><loc>${xmlEscape(m.loc)}</loc>${m.lastmod ? `<lastmod>${m.lastmod}</lastmod>` : ''}</sitemap>`)
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`
}

async function shopSitemap(store) {
  if (!findable(store)) return urlset([])
  const url = (p) => storeUrl(store, p)
  const [products, categories, pages, features] = await Promise.all([
    Product.find({ store: store._id, isSample: { $ne: true }, hiddenByPlan: { $ne: true } }).select('_id updatedAt').sort({ updatedAt: -1 }).limit(45000).lean(),
    Category.find({ store: store._id }).select('name updatedAt').lean(),
    Page.find({ store: store._id, published: true }).select('slug updatedAt').lean(),
    FeatureSettings.findOne({ store: store._id }).select('bookings updatedAt').lean(),
  ])
  const newest = day(products[0]?.updatedAt)
  return urlset([
    { loc: url('/'), lastmod: newest, priority: '1.0' },
    { loc: url('/shop'), lastmod: newest, priority: '0.9' },
    ...(features?.bookings?.enabled ? [{ loc: url('/book'), lastmod: day(features.updatedAt), priority: '0.8' }] : []),
    ...categories.map((c) => ({ loc: url(`/category/${encodeURIComponent(c.name)}`), lastmod: day(c.updatedAt), priority: '0.8' })),
    ...products.map((p) => ({ loc: url(`/product/${p._id}`), lastmod: day(p.updatedAt), priority: '0.7' })),
    ...pages.map((p) => ({ loc: url(`/${p.slug}`), lastmod: day(p.updatedAt), priority: '0.4' })),
  ])
}

export async function robotsFor({ host, slug, origin }) {
  const site = await siteFor({ host, slug })
  const sitemap = `${String(origin || '').replace(/\/+$/, '')}/sitemap.xml`
  if (site.store) {
    if (!findable(site.store)) return 'User-agent: *\nDisallow: /\n'
    return [
      'User-agent: *',
      'Allow: /',
      ...['/admin', '/checkout', '/orders', '/login', '/register', '/forgot-password', '/reset-password', '/payment-success', '/search', '/booking/', '/unsubscribe', '/newsletter/'].map((p) => `Disallow: ${p}`),
      '',
      `Sitemap: ${sitemap}`,
      '',
    ].join('\n')
  }
  return [
    'User-agent: *',
    'Allow: /',
    ...['/dashboard', '/new-shop', '/studio', '/founder', '/login', '/forgot-password', '/reset-password'].map((p) => `Disallow: ${p}`),
    '',
    `Sitemap: ${sitemap}`,
    '',
  ].join('\n')
}

// ---------- installable app (PWA) ----------
// The web app manifest for the site being visited: the platform, a shop
// (its name, colour and logo, so it installs as the shop's own app), or a
// shop's admin ("app=admin": opens straight into the dashboard).

// A Cloudinary picture as a square PNG of the given size (padded, never cut)
export function squareIcon(url, size, background = 'white') {
  if (typeof url !== 'string' || !/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(url)) return ''
  const bg = /^#[0-9a-f]{6}$/i.test(background) ? `rgb:${background.slice(1)}` : 'white'
  return url.replace('/image/upload/', `/image/upload/c_pad,w_${size},h_${size},b_${bg},f_png/`)
}

const ICONS = (prefix) => [
  { src: `/icons/${prefix}-192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: `/icons/${prefix}-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: `/icons/${prefix}-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
]
const short = (name) => (name.length <= 12 ? name : name.split(/\s+/)[0].slice(0, 12))
const hex = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '')

export async function manifestFor({ host, slug, app }) {
  const site = await siteFor({ host, slug })
  const admin = app === 'admin'
  if (!site.store) {
    const name = platformName()
    return {
      id: '/',
      name,
      short_name: short(name),
      description: 'Build your online shop in minutes.',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#4338CA',
      icons: ICONS('platform'),
      appleIcon: '/icons/platform-180.png',
    }
  }
  const store = site.store
  const settings = await getStoreSettings(store)
  const logo = await Logo.findOne({ store: store._id }).select('imageUrl').lean()
  const shopName = (settings.storeName || store.name || 'Shop').trim()
  const name = admin ? `${shopName} Admin` : shopName
  const brand = hex(settings.theme?.brandColor)
  const logoIcons = squareIcon(logo?.imageUrl, 512)
    ? [
        { src: squareIcon(logo.imageUrl, 192), sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: squareIcon(logo.imageUrl, 512), sizes: '512x512', type: 'image/png', purpose: 'any' },
        // maskable: the logo smaller in the middle, so round icons don't cut it
        { src: squareIcon(logo.imageUrl, 512).replace('c_pad,w_512,h_512', 'c_pad,w_340,h_340,b_white/c_pad,w_512,h_512'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ]
    : null
  return {
    id: admin ? '/admin' : '/',
    name,
    short_name: admin ? 'Admin' : short(shopName),
    description: admin ? `Orders, products and sales for ${shopName}` : clip(settings.seo?.description || `Shop online at ${shopName}`, 120),
    start_url: admin ? '/admin' : '/',
    scope: admin ? '/admin' : '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: brand || '#ffffff',
    icons: logoIcons || ICONS('shop'),
    appleIcon: squareIcon(logo?.imageUrl, 180) || '/icons/shop-180.png',
  }
}
