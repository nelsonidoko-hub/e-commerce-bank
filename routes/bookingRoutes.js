import express from 'express'
import {
  getInfo, getSlots, createBooking, getMyBooking, cancelMyBooking, getConfig, updateConfig,
  listServices, createService, updateService, deleteService, listBookings, addBooking, setStatus,
} from '../controllers/bookingController.js'
import { protect, admin, optionalLogin } from '../middleware/authMiddleware.js'
import { bookingLimiter } from '../middleware/rateLimiters.js'

const router = express.Router()

// Customers (no account needed)
router.get('/info', getInfo)
router.get('/slots', getSlots)
router.post('/', bookingLimiter, optionalLogin, createBooking)
router.get('/manage/:reference', getMyBooking)
router.post('/manage/:reference/cancel', bookingLimiter, cancelMyBooking)

// The shop owner
router.get('/admin/config', protect, admin, getConfig)
router.put('/admin/config', protect, admin, updateConfig)
router.get('/admin/services', protect, admin, listServices)
router.post('/admin/services', protect, admin, createService)
router.put('/admin/services/:id', protect, admin, updateService)
router.delete('/admin/services/:id', protect, admin, deleteService)
router.get('/admin/list', protect, admin, listBookings)
router.post('/admin/bookings', protect, admin, addBooking)
router.patch('/admin/bookings/:id', protect, admin, setStatus)

export default router
