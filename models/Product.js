import mongoose from 'mongoose'
import { tenantPlugin } from '../utils/tenant.js'

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    oldPrice: { type: Number, min: 0, default: null },
    onSale: { type: Boolean, default: false },
    bestSeller: { type: Boolean, default: false },
    category: { type: String, required: true, lowercase: true },
    image: { type: String, required: true },
    hoverImage: { type: String, default: '' },
    // Extra gallery shots (back view, another color, etc.) shown as
    // thumbnails on the product detail page, alongside image/hoverImage.
    images: { type: [String], default: [] },
    sizes: [
      {
        size: { type: String, required: true },
        stock: { type: Number, required: true, default: 0, min: 0 },
      },
    ],
    description: { type: String, default: '' },
    // Starter product added at sign-up; removed in one click before publishing
    isSample: { type: Boolean, default: false },
    // Over the Free plan's product limit: kept, but not shown to customers
    // until the shop upgrades or removes other products (utils/planLimits.js)
    hiddenByPlan: { type: Boolean, default: false },
  },
  { timestamps: true }
)

// Guard against a "sale" where the old price isn't actually higher than the
// current price (i.e. not a real discount).
// No `next` param here — Mongoose 7+ dropped callback-style middleware;
// throwing synchronously is how you fail a pre-save hook now.
productSchema.pre('save', function () {
  if (this.onSale && this.oldPrice != null && this.oldPrice <= this.price) {
    throw new Error('The price before the sale must be higher than the sale price')
  }
})

// Belongs to one shop, and every query must say which (see utils/tenant.js)
productSchema.plugin(tenantPlugin)
productSchema.index({ store: 1, category: 1 })
productSchema.index({ store: 1, bestSeller: 1 })
const Product = mongoose.model('Product', productSchema)

export default Product