import { Schema, model } from 'mongoose'
import * as env from '../config/env.config'

export const USER_SESSION_EXPIRE_AT_INDEX_NAME = 'expireAt'

//
// R34 (gap-hunt #5) - active-session registry. One row per issued
// JWT session id (sid claim), written at sign-in so an owner/manager
// can see where an account is signed in and revoke one device
// without a password change. This is visibility only: the
// RevokedSession denylist + tokenVersion remain the enforcement
// mechanism, and a registry row never grants anything. Rows carry
// the tokenVersion they were issued under (a password change bumps
// it, which makes older rows stale and unlisted) and expire with
// the token via the TTL index on expireAt.
//
const userSessionSchema = new Schema<env.UserSession>(
  {
    sid: {
      type: String,
      required: [true, "can't be blank"],
      unique: true,
      index: true,
    },
    user: {
      type: Schema.Types.ObjectId,
      required: [true, "can't be blank"],
      ref: 'User',
      index: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
    // Coarse device label derived from the user agent at sign-in
    // (browser + OS family). No fingerprinting: the raw user agent
    // is kept truncated for the operator to recognise the device,
    // and the IP is the sign-in address only.
    deviceLabel: {
      type: String,
      maxlength: 80,
    },
    userAgent: {
      type: String,
      maxlength: 256,
    },
    ip: {
      type: String,
      maxlength: 64,
    },
    lastSeenAt: {
      type: Date,
      required: true,
    },
    expireAt: {
      type: Date,
      required: true,
      index: { name: USER_SESSION_EXPIRE_AT_INDEX_NAME, expireAfterSeconds: 0, background: true },
    },
  },
  {
    timestamps: true,
    strict: true,
    collection: 'UserSession',
  },
)

userSessionSchema.index({ user: 1, lastSeenAt: -1 })

const UserSession = model<env.UserSession>('UserSession', userSessionSchema)

export default UserSession
