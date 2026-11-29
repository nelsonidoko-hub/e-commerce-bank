import { pageMeta, sitemapFor, robotsFor } from '../utils/seo.js'

// Read by the frontend's Vercel functions (frontend/api), which say which
// site the visitor is on with X-Store-Host (and ?store= while developing).
const site = (req) => ({
  host: req.get('x-store-host') || '',
  slug: req.get('x-store-slug') || '',
})

// GET /api/seo/page?path=/product/123
export const getPageMeta = async (req, res) => {
  try {
    const meta = await pageMeta({ ...site(req), path: String(req.query.path || '/').slice(0, 300) })
    res.set('Cache-Control', 'public, max-age=60')
    res.json(meta)
  } catch (error) {
    console.error('SEO page error:', error)
    res.status(500).json({ message: 'Something went wrong' })
  }
}

// GET /api/seo/sitemap
export const getSitemap = async (req, res) => {
  try {
    res.set('Content-Type', 'application/xml; charset=utf-8')
    res.set('Cache-Control', 'public, max-age=3600')
    res.send(await sitemapFor({ ...site(req), part: req.query.part === 'pages' ? 'pages' : '' }))
  } catch (error) {
    console.error('Sitemap error:', error)
    res.status(500).send('')
  }
}

// GET /api/seo/robots?origin=https://amaka.com
export const getRobots = async (req, res) => {
  try {
    const origin = /^https?:\/\/[a-z0-9.:-]+$/i.test(req.query.origin || '') ? req.query.origin : ''
    res.set('Content-Type', 'text/plain; charset=utf-8')
    res.set('Cache-Control', 'public, max-age=3600')
    res.send(await robotsFor({ ...site(req), origin }))
  } catch (error) {
    console.error('Robots error:', error)
    res.status(500).send('User-agent: *\nAllow: /\n')
  }
}
