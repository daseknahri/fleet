import { Schema, model } from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'

const maintenanceCategorySchema = new Schema<env.MaintenanceCategory>(
  {
    supplier: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'User',
      index: true,
    },
    name: {
      type: String,
      required: [true, "can't be blank"],
      trim: true,
      maxlength: 100,
    },
    color: {
      type: String,
      trim: true,
      maxlength: 7,
    },
    active: {
      type: Boolean,
      default: true,
    },
    // 25 Dec 2026 (merge) - seeded system defaults carry the old
    // expense-type key; custom categories leave it absent.
    systemKey: {
      type: String,
      enum: Object.values(bookcarsTypes.MaintenanceExpenseType),
    },
    // 26 Dec 2026: Paper / Credit / Others. Owner subcategories
    // store the choice; system defaults derive it from systemKey
    // (present() fills it), so legacy rows need no migration.
    superCategory: {
      type: String,
      enum: Object.values(bookcarsTypes.CarExpenseSuperCategory),
    },
    // 28 Dec 2026: custom type scope (car | agency); absent = both.
    scope: {
      type: String,
      enum: Object.values(bookcarsTypes.ExpenseScope),
    },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'MaintenanceCategory',
  },
)

// Names are unique per agency (the controller also checks case-insensitively).
maintenanceCategorySchema.index({ supplier: 1, name: 1 }, { unique: true })
// One system default per type per agency (custom rows have no key).
maintenanceCategorySchema.index(
  { supplier: 1, systemKey: 1 },
  { unique: true, partialFilterExpression: { systemKey: { $type: 'string' } }, name: 'category_system_key_unique' },
)

const MaintenanceCategory = model<env.MaintenanceCategory>('MaintenanceCategory', maintenanceCategorySchema)

export default MaintenanceCategory