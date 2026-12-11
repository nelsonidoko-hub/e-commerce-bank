import express from 'express'
import { getPageMeta, getSitemap, getRobots, getManifest } from '../controllers/seoController.js'

// Search engines and link previews. Public, read-only, and before the shop
// lookup: the same routes answer for the platform and for every shop.
const router = express.Router()
router.get('/page', getPageMeta)
router.get('/sitemap', getSitemap)
router.get('/robots', getRobots)
// The installable app (PWA) manifest
router.get('/manifest', getManifest)
export default router
