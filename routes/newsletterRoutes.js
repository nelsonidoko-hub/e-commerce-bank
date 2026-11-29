import express from 'express'
import {
  subscribe, confirm, unsubscribe, getConfig, updateConfig, listSubscribers, addSubscribers,
  removeSubscriber, exportSubscribers, listCampaigns, saveCampaign, deleteCampaign, testCampaign, sendCampaign,
} from '../controllers/newsletterController.js'
import { protect, admin } from '../middleware/authMiddleware.js'
import { newsletterLimiter } from '../middleware/rateLimiters.js'

const router = express.Router()

// Customers
router.post('/subscribe', newsletterLimiter, subscribe)
router.post('/confirm', newsletterLimiter, confirm)
router.post('/unsubscribe', newsletterLimiter, unsubscribe)

// The shop owner
router.get('/admin/config', protect, admin, getConfig)
router.put('/admin/config', protect, admin, updateConfig)
router.get('/admin/subscribers', protect, admin, listSubscribers)
router.get('/admin/subscribers/export', protect, admin, exportSubscribers)
router.post('/admin/subscribers', protect, admin, addSubscribers)
router.delete('/admin/subscribers/:id', protect, admin, removeSubscriber)
router.get('/admin/campaigns', protect, admin, listCampaigns)
router.post('/admin/campaigns', protect, admin, saveCampaign)
router.put('/admin/campaigns/:id', protect, admin, saveCampaign)
router.delete('/admin/campaigns/:id', protect, admin, deleteCampaign)
router.post('/admin/campaigns/:id/test', protect, admin, testCampaign)
router.post('/admin/campaigns/:id/send', protect, admin, sendCampaign)

export default router
