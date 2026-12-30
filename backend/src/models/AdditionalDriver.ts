import validator from 'validator'
import { Schema, model } from 'mongoose'
import * as env from '../config/env.config'
import { isPhoneSaveAllowed, normalizePhone } from '../utils/clientAttention'

const additionalDriverSchema = new Schema<env.AdditionalDriver>(
  {
    fullName: {
      type: String,
      required: [true, "can't be blank"],
      index: true,
      trim: true,
    },
    email: {
      type: String,
      lowercase: true,
      required: [true, "can't be blank"],
      validate: [validator.isEmail, 'is not valid'],
      index: true,
      trim: true,
    },
    phone: {
      type: String,
      set: (value: string) => (typeof value === 'string' ? normalizePhone(value) : value),
      validate: {
        // Opfix27 B - required + plausible 9-15 digits for new/changed
        // numbers; untouched legacy value stays editable.
        validator: function (this: unknown, value: string) {
          const doc = this as { isNew?: boolean, isModified?: (path: string) => boolean }
          return !!value?.trim() && isPhoneSaveAllowed(value, doc.isNew ?? false, doc.isModified ? doc.isModified('phone') : true)
        },
        message: 'phone is not valid (9 to 15 digits required)',
      },
      trim: true,
    },
    birthDate: {
      type: Date,
      required: [true, "can't be blank"],
    },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'AdditionalDriver',
  },
)

const AdditionalDriver = model<env.AdditionalDriver>('AdditionalDriver', additionalDriverSchema)

export default AdditionalDriver
