import express from 'express'
import {
  getProducts,
  getProductById,
  getProductsByCategory,
  createProduct,
  updateProduct,
  deleteProduct,
  searchProducts,
  getBestSellers,
  getAllProductsForAdmin,
  getProductForAdmin,
} from '../controllers/productController.js'
import { protect, admin } from '../middleware/authMiddleware.js'

const router = express.Router()

router.get('/', getProducts)
router.get('/search', searchProducts)
router.get('/bestsellers', getBestSellers)
router.get('/category/:categoryName', getProductsByCategory)
router.get('/manage', protect, admin, getAllProductsForAdmin)
router.get('/manage/:id', protect, admin, getProductForAdmin)
router.get('/:id', getProductById)

router.post('/', protect, admin, createProduct)
router.put('/:id', protect, admin, updateProduct)
router.delete('/:id', protect, admin, deleteProduct)

export default router