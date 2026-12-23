import crypto from 'node:crypto'
import * as env from '../config/env.config'

/**
 * Guided inspection QR upload capability tokens.
 *
 * Same decided pattern as utils/bookingSigning.ts: HMAC-SHA256 keyed by
 * env.JWT_SECRET, a purpose string, timingSafeEqual validation. The
 * payload binds bookingId + inspection type (handover|return) + the
 * booking's server-side `inspectionUploadNonce` + expiry. Staff issue a
 * QR code (2 h life); the phone page needs no login because the token
 * IS the credential, scoped to uploading inspection media for that one
 * booking and that one inspection leg. Issuing again or revoking
 * rotates the nonce, killing every outstanding QR instantly.
 */

const PURPOSE = 'inspection-upload'
const TOKEN_PARTS = 5
export const INSPECTION_UPLOAD_TTL_SECONDS = 2 * 60 * 60
export const INSPECTION_UPLOAD_TYPES = ['handover', 'return'] as const
export type InspectionUploadType = typeof INSPECTION_UPLOAD_TYPES[number]

const sign = (bookingId: string, type: string, nonce: string, expiresAt: string) => (
  crypto
    .createHmac('sha256', env.JWT_SECRET)
    .update(`${PURPOSE}.${bookingId}.${type}.${nonce}.${expiresAt}`)
    .digest('base64url')
)

export const newInspectionUploadNonce = () => crypto.randomBytes(24).toString('base64url')

export const createInspectionUploadToken = (bookingId: string, type: InspectionUploadType, nonce: string) => {
  const expiresAt = Math.floor(Date.now() / 1000) + INSPECTION_UPLOAD_TTL_SECONDS
  const signature = sign(bookingId, type, nonce, String(expiresAt))
  return {
    token: `${bookingId}.${type}.${nonce}.${expiresAt}.${signature}`,
    expiresAt: new Date(expiresAt * 1000),
  }
}

export type ParsedInspectionUploadToken = {
  bookingId: string
  type: InspectionUploadType
  nonce: string
  expiresAt: number
}

/** Null for ANY defect — callers answer one generic invalid-link error. */
export const parseInspectionUploadToken = (token: string): ParsedInspectionUploadToken | null => {
  if (!token || typeof token !== 'string' || token.includes('\0')) {
    return null
  }
  const parts = token.split('.')
  if (parts.length !== TOKEN_PARTS) {
    return null
  }
  const [bookingId, type, nonce, expiresAt, providedSignature] = parts
  if (!bookingId || !nonce || !/^\d+$/.test(expiresAt) || !providedSignature
    || !(INSPECTION_UPLOAD_TYPES as readonly string[]).includes(type)) {
    return null
  }
  const expectedSignature = sign(bookingId, type, nonce, expiresAt)
  const provided = Buffer.from(providedSignature)
  const expected = Buffer.from(expectedSignature)
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return null
  }
  if (Number(expiresAt) < Math.floor(Date.now() / 1000)) {
    return null
  }
  return { bookingId, type: type as InspectionUploadType, nonce, expiresAt: Number(expiresAt) }
}
