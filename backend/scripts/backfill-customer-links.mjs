// R18 — run the idempotent customer supplier-link backfill against the
// configured database. Usage (from backend/, after build):
//   node scripts/backfill-customer-links.mjs
// Uses the same env as the backend (MONGODB_URI / DB_*). It only sets
// User.supplier where unset, from the customer's earliest booking.
import mongoose from 'mongoose'

const uri = process.env.MONGODB_URI || process.env.DB_URI
if (!uri) {
  console.error('Set MONGODB_URI to the target database URI first.')
  process.exit(1)
}
await mongoose.connect(uri)
const { backfillCustomerSupplierLinks } = await import('../dist/utils/customerLinkage.js')
const result = await backfillCustomerSupplierLinks()
console.log(`customer-link backfill: scanned=${result.scanned} linked=${result.linked}`)
await mongoose.disconnect()
