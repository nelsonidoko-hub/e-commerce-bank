import express from 'express'
import { getPageMeta, getSitemap, getRobots } from '../controllers/seoController.js'

// Search engines and link previews. Public, read-only, and before the shop
// lookup: the same routes answer for the platform and for every shop.
const router = express.Router()
router.get('/page', getPageMeta)
router.get('/sitemap', getSitemap)
router.get('/robots', getRobots)
export default router
