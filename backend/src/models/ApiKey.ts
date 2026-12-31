import { Schema, model, type Document, type Types } from 'mongoose'
import { API_SCOPES, type ApiScope } from '../utils/outboundApi'

/**
 * R36 (gap-hunt #7) - agency-scoped outbound API key.
 *
 * Created by the agency Owner only, shown once, stored as a
 * SHA-256 hash + lookup prefix (utils/outboundApi). Read-only
 * scopes first. Revocation is a timestamp, not a delete, so the
 * owner keeps the audit shape (who/when/last used) after killing
 * a key. Registered in databaseHelper's models list so the
 * unique prefix index is built at boot.
 */
export interface ApiKeyDoc extends Document {
  supplier: Types.ObjectId
  name: string
  prefix: string
  keyHash: string
  scopes: ApiScope[]
  createdBy: Types.ObjectId
  lastUsedAt?: Date
  expiresAt?: Date
  revokedAt?: Date
  createdAt: Date
  updatedAt: Date
}

const apiKeySchema = new Schema<ApiKeyDoc>(
  {
    supplier: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'User',
      index: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },
    prefix: {
      type: String,
      required: true,
    },
    keyHash: {
      type: String,
      required: true,
      select: false,
    },
    scopes: {
      type: [String],
      required: true,
      enum: [...API_SCOPES],
      validate: {
        validator: (value: string[]) => value.length > 0,
        message: 'at least one scope is required',
      },
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'User',
    },
    lastUsedAt: { type: Date },
    expiresAt: { type: Date },
    revokedAt: { type: Date },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'ApiKey',
  },
)

apiKeySchema.index({ prefix: 1 }, { unique: true, name: 'api_key_prefix_unique' })
apiKeySchema.index({ supplier: 1, createdAt: -1 })

const ApiKey = model<ApiKeyDoc>('ApiKey', apiKeySchema)

export default ApiKey
