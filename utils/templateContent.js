import { cleanSections, SectionError } from './sections.js'

// What a template puts on a new shop's homepage, on top of its look:
//   hero:         the words on the first banner slide
//   homeSections: the homepage, top to bottom (the same sections as the builder)
// "{shop}" in any text becomes the shop's name. Pictures left empty are filled
// in when the shop is made (the template's photos, or drawn sample pictures).
//
// Built-in templates have theirs here; Template Studio templates keep their
// own (StudioTemplate.content), made in the Studio's Homepage tab.

// Section ids need 4+ characters (utils/sections.js)
const sid = (id) => `s-${id}`
const products = (id, title, source, extra = {}) => ({
  id: sid(id),
  type: 'products',
  enabled: true,
  data: { title, subtitle: '', source, category: '', count: 8, layout: 'grid', ...extra },
})
const fromCategory = (id, title, category, extra = {}) => products(id, title, 'category', { category, ...extra })
const banner = (id, heading, text, buttonLabel, buttonLink = '/shop') => ({ id: sid(id), type: 'banner', enabled: true, data: { image: '', heading, text, buttonLabel, buttonLink } })
const featured = (id, title, category, buttonLabel = 'View all') => ({
  id: sid(id),
  type: 'featured',
  enabled: true,
  data: { title, image: '', category, buttonLabel, buttonLink: category ? `/category/${category}` : '/shop' },
})
const words = (id, heading, text, align = 'center') => ({ id: sid(id), type: 'text', enabled: true, data: { heading, text, align } })
const story = (id, heading, text, buttonLabel, buttonLink = '/about', imageSide = 'left') => ({
  id: sid(id),
  type: 'imageText',
  enabled: true,
  data: { image: '', heading, text, buttonLabel, buttonLink, imageSide },
})
const quotes = (id, title, items) => ({ id: sid(id), type: 'testimonials', enabled: true, data: { title, items: items.map(([quote, name]) => ({ quote, name })) } })
const whatsapp = (id, heading, text, buttonLabel = 'Chat on WhatsApp') => ({ id: sid(id), type: 'whatsapp', enabled: true, data: { heading, text, buttonLabel } })
const HERO = { id: 'hero', type: 'hero', enabled: true, data: {} }
const highlights = (id, items) => ({ id: sid(id), type: 'highlights', enabled: true, data: { items: items.map(([name, text]) => ({ name, text })) } })
const services = (id, title, text, items) => ({ id: sid(id), type: 'services', enabled: true, data: { title, text, items: items.map(([name, itemText]) => ({ image: '', name, text: itemText })) } })
const steps = (id, title, items) => ({ id: sid(id), type: 'steps', enabled: true, data: { title, items: items.map(([name, text]) => ({ name, text })) } })
const gallery = (id, title, captions) => ({ id: sid(id), type: 'gallery', enabled: true, data: { title, items: captions.map((caption) => ({ image: '', caption })) } })
const quote = (id, heading, text, options, buttonLabel = 'Send on WhatsApp') => ({ id: sid(id), type: 'quote', enabled: true, data: { heading, text, options, buttonLabel } })

export const BUILTIN_CONTENT = {
  classic: {
    hero: { heading: 'Welcome to {shop}', text: "Everyday clothes you'll love wearing.", buttonLabel: 'Shop now', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('new', 'New arrivals', 'newest', { subtitle: 'Fresh in this week' }),
      banner('sale', 'Weekend sale', 'Up to 30% off selected items', 'Shop the sale'),
      products('best', 'Best sellers', 'bestsellers', { layout: 'carousel', count: 10 }),
      featured('feature', 'Accessories', 'accessories'),
      quotes('reviews', 'What our customers say', [
        ['Fast delivery and exactly as pictured. I will order again!', 'Chioma, Lagos'],
        ['Great quality for the price. Highly recommend.', 'Musa, Abuja'],
        ['The fit is perfect and the fabric is soft.', 'Ifeoma, Enugu'],
      ]),
      whatsapp('chat', 'Questions? Chat with us', 'We usually reply within minutes.'),
    ],
  },
  minimal: {
    hero: { heading: '{shop}', text: 'Quiet pieces, made to last.', buttonLabel: 'Discover', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('edit', 'The new edit', 'newest', { subtitle: 'Chosen by hand this week', count: 6 }),
      story('story', 'Our story', 'Every piece is chosen for its fabric, its fit and how long it will last. Fewer, better things.', 'Read more'),
      featured('feature', 'Women', 'women', 'Shop women'),
      quotes('reviews', 'Kind words', [
        ['Beautiful quality. It feels like it will last for years.', 'Amaka, Lagos'],
        ['Simple, elegant and delivered beautifully wrapped.', 'Zainab, Abuja'],
      ]),
      words('delivery', 'Free delivery', 'On orders over ₦50,000 in Lagos and Abuja.'),
    ],
  },
  bold: {
    hero: { heading: 'The new drop is live', text: "Limited pieces. When they're gone, they're gone.", buttonLabel: 'Shop the drop', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('drop', 'Just dropped', 'newest', { layout: 'carousel', count: 10 }),
      banner('sneakers', 'Sneaker week', 'Fresh pairs every Friday', 'Cop now', '/category/sneakers'),
      fromCategory('kicks', 'Sneakers', 'sneakers'),
      fromCategory('street', 'Streetwear', 'streetwear'),
      whatsapp('chat', 'Want your size held?', 'Send us a message and we will keep it for 24 hours.', 'Message us'),
    ],
  },
  fresh: {
    hero: { heading: 'Hot meals from {shop}', text: 'Order before 2pm for lunch delivery today.', buttonLabel: 'Order now', buttonLink: '/shop' },
    homeSections: [
      HERO,
      fromCategory('menu', "Today's menu", 'meals', { subtitle: 'Cooked fresh every morning', count: 12 }),
      words('how', 'How to order', 'Pick your meals, pay online, by transfer or on delivery, and we bring them to you hot within the hour.'),
      fromCategory('chops', 'Small chops', 'small-chops', { layout: 'carousel' }),
      fromCategory('drinks', 'Drinks', 'drinks', { layout: 'carousel' }),
      quotes('reviews', 'What our customers say', [
        ['The jollof tastes like a real party. Still hot when it arrived!', 'Tunde, Lagos'],
        ['My go-to for office lunch. Never late.', 'Blessing, Abuja'],
        ['Generous portions and the zobo is perfect.', 'Kemi, Ibadan'],
      ]),
      whatsapp('chat', 'Order on WhatsApp', 'Prefer to chat? Send us your order and address.', 'Order on WhatsApp'),
    ],
  },
  catalog: {
    hero: { heading: 'Everything for your home', text: 'Big brands, everyday prices, delivered fast.', buttonLabel: 'Start shopping', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('deals', 'Deals of the day', 'newest', { count: 10 }),
      fromCategory('kitchen', 'Kitchen', 'kitchen', { layout: 'carousel' }),
      banner('delivery', 'Free delivery over ₦30,000', 'On all home and kitchen items', 'Shop home', '/category/home'),
      fromCategory('electronics', 'Electronics', 'electronics', { count: 10 }),
      fromCategory('care', 'Personal care', 'personal-care', { layout: 'carousel' }),
      whatsapp('chat', 'Need help with an order?', 'Our team replies within minutes.'),
    ],
  },
  glow: {
    hero: { heading: 'Glow, naturally', text: 'Skincare made for melanin-rich skin.', buttonLabel: 'Shop skincare', buttonLink: '/category/skincare' },
    homeSections: [
      HERO,
      products('loved', 'Customer favourites', 'bestsellers'),
      story('clean', 'Clean ingredients', 'No harsh chemicals, no fillers. Just ingredients your skin knows, tested on real people.', 'Our ingredients', '/about', 'right'),
      fromCategory('skin', 'Skincare', 'skincare', { layout: 'carousel' }),
      fromCategory('scent', 'Fragrance', 'fragrance'),
      quotes('reviews', 'Real results', [
        ['My dark spots faded in three weeks. I am obsessed.', 'Funke, Lagos'],
        ['Gentle, smells amazing and lasts for months.', 'Hauwa, Kaduna'],
      ]),
    ],
  },
  tech: {
    hero: { heading: 'Genuine gadgets, guaranteed', text: 'Fast delivery and a 12-month warranty on every device.', buttonLabel: 'Shop phones', buttonLink: '/category/phones' },
    homeSections: [
      HERO,
      fromCategory('phones', 'Phones', 'phones'),
      banner('tradein', 'Trade in your old phone', 'Get money off a new one', 'Find out how', '/contact'),
      fromCategory('audio', 'Audio', 'audio', { layout: 'carousel' }),
      featured('feature', 'Accessories', 'accessories', 'Shop accessories'),
      words('why', 'Why buy from us', 'Genuine products only. 12-month warranty. Pay on delivery in Lagos and Abuja.'),
      whatsapp('chat', 'Need help choosing?', 'Tell us your budget and we will suggest the best fit.'),
    ],
  },
  playful: {
    hero: { heading: 'Little things, big smiles', text: 'Clothes, toys and school bits for happy kids.', buttonLabel: 'Shop now', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('new', 'New for little ones', 'newest', { layout: 'carousel' }),
      fromCategory('toys', 'Toys', 'toys'),
      banner('school', 'Back to school', 'Bags, crayons and everything for the new term', 'Get ready', '/category/school'),
      fromCategory('baby', 'Baby', 'baby'),
      quotes('reviews', 'Happy parents', [
        ['My daughter has not put the teddy down since it arrived.', 'Ngozi, Port Harcourt'],
        ['Soft, safe and delivered the next day.', 'Ahmed, Kano'],
      ]),
    ],
  },
  gadget: {
    hero: { heading: '{shop}', text: 'Phones, audio and accessories at fair prices.', buttonLabel: 'Browse all', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('new', 'New in', 'newest', { count: 12 }),
      products('top', 'Top sellers', 'bestsellers', { layout: 'carousel' }),
      fromCategory('audio', 'Audio', 'audio'),
      words('why', 'Every device is genuine', '12-month warranty, 7-day returns and pay on delivery.'),
    ],
  },
  atelier: {
    hero: { heading: 'The new collection', text: 'Designed in Lagos, made in small batches.', buttonLabel: 'Discover', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('new', 'New in', 'newest', { count: 6 }),
      story('atelier', 'The atelier', 'Each piece is cut and sewn by our team of six, in our studio in Yaba.', 'Visit us', '/about', 'right'),
      fromCategory('acc', 'Accessories', 'accessories', { layout: 'carousel' }),
      quotes('reviews', 'From our clients', [
        ['The tailoring is impeccable. I felt like royalty.', 'Adaeze, Lagos'],
        ['Worth every naira.', 'Folake, Abuja'],
      ]),
    ],
  },
  // The Furnish homepage (frontend packs/furnish) shows the first product
  // row as its collection slider and the first review over a photo
  furnish: {
    hero: { heading: 'Furniture that feels like home', text: 'Comfortable, well made pieces for every room.', buttonLabel: 'Shop now', buttonLink: '/shop' },
    homeSections: [
      HERO,
      products('collection', 'Our favourite collection', 'newest', { subtitle: 'Pieces for how we live today, where home and work share the same rooms.', count: 9 }),
      quotes('reviews', 'What our customers say', [
        ['The sofa is even more comfortable than it looked. Delivery was quick and careful.', 'Bola, Lagos'],
        ['Solid, beautiful pieces. Our living room finally feels finished.', 'Emeka, Abuja'],
      ]),
      fromCategory('chairs', 'Chairs', 'chairs', { layout: 'carousel' }),
      fromCategory('sofas', 'Sofas', 'sofas'),
      words('delivery', 'Delivery and setup', 'We deliver within Lagos and Abuja and set your furniture up for you.'),
      whatsapp('chat', 'Need help choosing?', 'Send us a photo of your space and we will suggest pieces that fit.'),
    ],
  },
  // The Bloom homepage (frontend packs/bloom) shows the first text section as
  // a big headline, then a clean product grid
  bloom: {
    hero: { heading: 'Step into style', text: 'Comfort, design and performance in every pair.', buttonLabel: 'Shop now', buttonLink: '/shop' },
    homeSections: [
      HERO,
      words('intro', 'Step into style', 'Discover our latest sneakers: comfort, design and performance in every pair.'),
      products('all', 'Latest pairs', 'newest', { count: 9 }),
      fromCategory('running', 'Running', 'running', { layout: 'carousel' }),
      whatsapp('chat', 'Not sure about your size?', 'Message us and we will help you pick the right fit.'),
    ],
  },
  // Noir (frontend packs/noir): an interior design studio
  noir: {
    hero: { heading: 'Spaces that tell your story.', text: 'Interior design for homes and hospitality, from the first sketch to the last cushion.', buttonLabel: 'Book a consultation', buttonLink: '/#quote' },
    homeSections: [
      HERO,
      highlights('promises', [['Award-winning', 'Design studio'], ['Bespoke', 'Every project'], ['Turnkey', 'We handle it all'], ['10 years', 'Of beautiful homes']]),
      services('services', 'Design, curated with care', 'We listen first, then design rooms that feel like you, only finer.', [
        ['Residential interiors', 'Calm, considered homes, designed around how you live.'],
        ['Hospitality and retail', 'Hotels, restaurants and boutiques guests remember.'],
        ['Styling and art', 'The finishing layer: art, objects, light and texture.'],
      ]),
      fromCategory('packages', 'Design packages', 'packages', { subtitle: 'Clear prices for every scale of project.', count: 3 }),
      steps('process', 'From first meeting to final reveal', [
        ['Consultation', 'We visit, listen and understand your taste.'],
        ['Concept', 'Mood boards, plans and 3D renders for your approval.'],
        ['Creation', 'Sourcing, craftsmen and installation, all managed.'],
        ['Reveal', 'We style every detail and hand you the keys.'],
      ]),
      gallery('work', 'Selected work', ['Penthouse living room', 'Boutique hotel suite', 'Dining room', 'Master bedroom', 'Restaurant bar']),
      quotes('reviews', 'Kind words', [['They understood exactly what we wanted, and then made it better than we imagined.', 'Mrs Adeyemi, Ikoyi']]),
      quote('quote', 'Begin your project', 'Tell us about your space and we will arrange a private consultation.', 'Residential interiors, Hospitality or retail, Styling and art, A single room', 'Request a consultation'),
    ],
  },
  // Firm (frontend packs/firm): a logistics company
  firm: {
    hero: { heading: 'Deliveries you can plan your business around.', text: 'Same-day city delivery and nationwide freight for businesses that cannot afford delays.', buttonLabel: 'Request a proposal', buttonLink: '/#quote' },
    homeSections: [
      HERO,
      highlights('facts', [['98% on time', 'Across 40,000 deliveries'], ['36 states', 'Covered nationwide'], ['2-hour pickups', 'In the city'], ['Insured', 'Every parcel']]),
      services('services', 'Logistics that keeps you moving', 'One partner for city runs, interstate freight and warehousing.', [
        ['Same-day delivery', 'Pickup within two hours, delivered before close of business.'],
        ['Interstate freight', 'Door-to-door haulage to every state, fully insured.'],
        ['Warehousing', 'Secure storage with stock reports you can check online.'],
        ['E-commerce fulfilment', 'We pick, pack and deliver your online orders.'],
        ['Corporate contracts', 'Monthly plans with a dedicated account manager.'],
        ['Tracking and reports', 'Live tracking and proof of delivery for every parcel.'],
      ]),
      fromCategory('packages', 'Plans for every business', 'packages', { subtitle: 'Simple pricing. No hidden fees.', count: 3 }),
      steps('process', 'How we work with you', [
        ['Tell us your needs', 'Volumes, routes and timelines.'],
        ['Get a proposal', 'A clear plan and price within a day.'],
        ['We start moving', 'Pickups begin on the date you choose.'],
        ['Track and review', 'Live tracking and monthly reports.'],
      ]),
      gallery('work', 'Recent projects', ['Retail chain restocking', 'Pharma cold chain', 'E-commerce fulfilment']),
      quotes('reviews', 'What our clients say', [
        ['Our deliveries have not missed a day in two years.', 'Operations Manager, retail chain'],
        ['Clear pricing, clear reports and a team that answers the phone.', 'Founder, online store'],
        ['They moved our whole warehouse in a weekend.', 'Director, distribution company'],
      ]),
      quote('quote', 'Let us plan your logistics', 'Tell us what you move and where. We will reply with a proposal within one business day.', 'Same-day delivery, Interstate freight, Warehousing, E-commerce fulfilment, A monthly contract', 'Request a proposal'),
    ],
  },
  // Gentle (frontend packs/gentle): a clinic and wellness centre
  gentle: {
    hero: { heading: 'Care that feels like family.', text: 'Friendly doctors, nurses and therapists who take the time to listen.', buttonLabel: 'Book a visit', buttonLink: '/#quote' },
    homeSections: [
      HERO,
      highlights('promises', [['Same-day visits', 'Most days'], ['Kind staff', 'Who listen'], ['Home visits', 'Across the city'], ['Fair prices', 'No surprises']]),
      quotes('reviews', 'Our patients say it best', [
        ['The nurses made my mum feel so comfortable. We will not go anywhere else.', 'Chioma, Lekki'],
        ['Booked on WhatsApp in the morning and was seen by lunchtime.', 'Tunde, Yaba'],
        ['A calm, clean place with doctors who actually explain things.', 'Grace, Surulere'],
      ]),
      services('services', 'Everything for your wellbeing', 'Gentle, professional care for the whole family.', [
        ['Check-ups', 'Regular check-ups to catch things early.'],
        ['Family care', 'One team that knows your whole family.'],
        ['Home visits', 'Care at home for the elderly and new mothers.'],
        ['Wellness', 'Massage, nutrition and stress relief.'],
      ]),
      fromCategory('packages', 'Care plans', 'packages', { subtitle: 'Choose the care that fits you. You can always ask us.', count: 3 }),
      steps('process', 'Booking is easy', [
        ['Message us', 'On WhatsApp or with the form below.'],
        ['Pick a time', 'We find a slot that suits you.'],
        ['Come in or stay home', 'Visit us or we come to you.'],
        ['We follow up', 'A quick check-in after your visit.'],
      ]),
      gallery('work', 'A look inside', ['Our reception', 'Consulting room', 'Wellness room', 'Our team']),
      quote('quote', 'Book a visit', "Send your details and we'll get back to you the same day.", 'Wellness check-up, Family health plan, Home visit, Massage, Nutrition session', 'Book on WhatsApp'),
    ],
  },
  // Bright (frontend packs/bright): a cleaning company
  bright: {
    hero: { heading: 'Spotless. Every time.', text: 'Homes and offices cleaned top to bottom by a trained, trusted team.', buttonLabel: 'Get a quote', buttonLink: '/#quote' },
    homeSections: [
      HERO,
      highlights('promises', [['Trained and vetted cleaners'], ['All supplies included'], ['Same-week bookings'], ['Happy or we come back free']].map(([n]) => [n, ''])),
      services('services', 'What we clean', 'From a quick tidy to a full move-out deep clean.', [
        ['Homes', 'Regular cleans that keep your home fresh.'],
        ['Offices', 'Before or after hours, never in your way.'],
        ['Deep cleans', 'Every corner, cabinet and window.'],
        ['Move in / out', 'Get your deposit back, or start fresh.'],
      ]),
      fromCategory('packages', 'Pick your clean', 'packages', { subtitle: 'Fixed prices. Supplies included. No surprises.', count: 3 }),
      steps('process', 'Clean in 4 steps', [
        ['Book', 'Pick a package or ask for a quote.'],
        ['Confirm', 'We confirm the day and time.'],
        ['Clean', 'Our team arrives with everything.'],
        ['Relax', 'Enjoy a spotless space.'],
      ]),
      gallery('work', 'Before and after', ['Kitchen deep clean', 'Office refresh', 'Sofa shampoo', 'Bathroom shine', 'Move-out clean', 'Windows']),
      quotes('reviews', 'Clean reviews', [
        ['My flat has never looked this good. Booked them monthly now.', 'Ada, Wuse 2'],
        ['On time, polite and thorough. The office smells amazing.', 'Kunle, Victoria Island'],
        ['Got my full deposit back after their move-out clean!', 'Sarah, Gwarinpa'],
      ]),
      quote('quote', 'Get a free quote', 'Tell us what needs cleaning. We reply in minutes on WhatsApp.', 'Home clean, Deep clean, Office clean, Move in / move out, Sofa or carpet', 'Send on WhatsApp'),
    ],
  },
  // The Services homepage (frontend packs/services): a full banner, the
  // highlights strip, services, packages (the first product row), steps,
  // gallery and the quote form
  services: {
    hero: { heading: 'Clean, reliable power. Day and night.', text: 'We design, install and maintain solar and electrical systems for homes and businesses.', buttonLabel: 'Book a free site inspection', buttonLink: '/#quote' },
    homeSections: [
      HERO,
      highlights('promises', [
        ['Free site inspection', 'Before any quote'],
        ['Labour included', 'With accessories, in every package'],
        ['Free delivery', 'Nationwide'],
        ['After-care', 'Maintenance when you need it'],
      ]),
      services('services', 'One team for every part of your power', 'From a single home to an estate, we handle the design, the installation and the upkeep.', [
        ['Solar and inverters', 'Complete systems sized for your load, installed and tested.'],
        ['Transformers', 'Installation and maintenance for estates, offices and sites.'],
        ['Electrical wiring', 'Safe, tidy wiring for new buildings and renovations.'],
        ['Maintenance', 'General electrical maintenance and after-care.'],
      ]),
      fromCategory('packages', 'Complete solar packages', 'packages', { subtitle: 'Everything you need in one price: equipment, labour, accessories and free delivery.', count: 2 }),
      steps('process', 'From inspection to power in four steps', [
        ['Free site inspection', 'We visit and check your load and what you need to power.'],
        ['One clear quote', 'Equipment, labour and accessories, listed in one price.'],
        ['Installation', 'Our team installs, tests and shows you how it all works.'],
        ['After-care', 'Maintenance and support whenever you need us.'],
      ]),
      gallery('work', 'What we install', ['Rooftop solar', 'Inverter installation', 'Lithium battery bank', 'Solar street lights', 'Transformer service', 'Electrical wiring']),
      quote('quote', 'Tell us what you want to power', "Send your details and we'll call you to arrange a free site inspection.", 'Solar installation, Solar package, Transformer installation or maintenance, Electrical wiring, General maintenance'),
    ],
  },
}

const line = (value, max) => (typeof value === 'string' ? value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '')

// The Studio's content, checked: only known sections and safe values are kept.
// Nothing sent (an older template) -> null, meaning "the built-in's / standard".
export function cleanContent(input) {
  if (input === undefined || input === null) return null
  if (typeof input !== 'object') throw new SectionError('Homepage content must be an object')
  const hero = input.hero && typeof input.hero === 'object' ? input.hero : {}
  const link = typeof hero.buttonLink === 'string' && /^\/[a-z0-9/_-]*$/i.test(hero.buttonLink.trim()) ? hero.buttonLink.trim() : '/shop'
  return {
    hero: {
      heading: line(hero.heading, 120),
      text: line(hero.text, 300),
      buttonLabel: line(hero.buttonLabel, 40),
      buttonLink: link,
    },
    homeSections: cleanSections(Array.isArray(input.homeSections) ? input.homeSections : []),
  }
}

// The content for a built-in id or as the Studio saved it
export const builtInContent = (id) => BUILTIN_CONTENT[id] || BUILTIN_CONTENT.classic

// Ready for one shop: "{shop}" replaced and empty pictures filled in.
// picture(slot, index) gives a picture for 'banner' | 'featured' | 'story'.
// categories: the shop's category names; a row for a category the shop
// doesn't have shows the newest products instead of an empty row.
export function contentForShop(content, shopName, picture, categories = null) {
  const c = content || BUILTIN_CONTENT.classic
  const name = (value) => (typeof value === 'string' ? value.replaceAll('{shop}', shopName) : value)
  const slot = { banner: 'banner', featured: 'featured', imageText: 'story' }
  const homeSections = (c.homeSections || []).map((s, i) => {
    const data = Object.fromEntries(Object.entries(s.data || {}).map(([k, v]) => [k, Array.isArray(v) ? v.map((item) => (item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).map(([a, b]) => [a, name(b)])) : item)) : name(v)]))
    if (slot[s.type] && !data.image) data.image = picture(slot[s.type], i)
    if (categories && data.category && !categories.includes(data.category)) {
      data.category = ''
      if (data.source === 'category') data.source = 'newest'
      if (typeof data.buttonLink === 'string' && data.buttonLink.startsWith('/category/')) data.buttonLink = '/shop'
    }
    return { ...s, data }
  })
  const hero = c.hero || {}
  return {
    hero: { heading: name(hero.heading || ''), text: name(hero.text || ''), buttonLabel: hero.buttonLabel || '', buttonLink: hero.buttonLink || '/shop' },
    homeSections,
  }
}
