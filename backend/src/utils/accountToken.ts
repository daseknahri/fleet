import { createHash } from 'node:crypto'
import mongoose from 'mongoose'
import Token from '../models/Token'
import * as helper from './helper'

/**
 * R15 — account-token lifecycle (activation / email-confirmation /
 * password-reset links).
 *
 * Before this, every emailed token was one shared-purpose plaintext
 * row that was never consumed: a confirmation link doubled as a
 * password-reset credential, resends accumulated live tokens, and a
 * used link stayed valid until the TTL monitor removed it.
 *
 * Now: tokens are purpose-bound, stored only as a SHA-256 hash,
 * issuing a token revokes prior tokens of the same purpose (and any
 * legacy purpose-less rows, whose purpose cannot be proven), and
 * consumption is a single atomic findOneAndDelete — a link works
 * exactly once even under a race.
 *
 * Backward compatibility: rows minted before this change hold the
 * plaintext token and no purpose. They are still accepted (once,
 * consumed atomically) so links already in inboxes keep working;
 * they expire on the existing TTL. New rows never store plaintext.
 */
export type AccountTokenPurpose = 'confirm-email' | 'activate' | 'password-reset'

export const hashAccountToken = (rawToken: string): string => createHash('sha256').update(rawToken).digest('hex')

const legacyFilter = (userId: string | mongoose.Types.ObjectId, rawToken: string) => ({
  user: userId,
  token: rawToken,
  $or: [{ purpose: { $exists: false } }, { purpose: null }],
})

/**
 * Mint a token for one purpose, revoking prior tokens of that
 * purpose (plus legacy purpose-less rows) first. Returns the raw
 * token for the emailed link; only its hash is stored.
 */
export const issueAccountToken = async (
  userId: string | mongoose.Types.ObjectId,
  purpose: AccountTokenPurpose,
): Promise<string> => {
  await Token.deleteMany({
    user: userId,
    $or: [{ purpose }, { purpose: { $exists: false } }, { purpose: null }],
  })
  const rawToken = helper.generateToken()
  await Token.create({ user: userId, token: hashAccountToken(rawToken), purpose })
  return rawToken
}

/**
 * Look a presented token up without consuming it (check-token page).
 * Purpose must match one of `purposes`; legacy purpose-less
 * plaintext rows match any purpose (see header). Returns the row
 * (with its purpose, undefined for legacy) or null.
 */
export const peekAccountToken = async (
  userId: string | mongoose.Types.ObjectId,
  rawToken: unknown,
  purposes: AccountTokenPurpose[],
) => {
  if (typeof rawToken !== 'string' || !rawToken) {
    return null
  }
  const hashed = await Token.findOne({
    user: userId,
    token: hashAccountToken(rawToken),
    purpose: { $in: purposes },
  })
  if (hashed) {
    return hashed
  }
  return Token.findOne(legacyFilter(userId, rawToken))
}

/**
 * Atomically consume a presented token: exactly one caller wins,
 * every replay finds nothing. Same purpose/legacy rules as peek.
 */
export const consumeAccountToken = async (
  userId: string | mongoose.Types.ObjectId,
  rawToken: unknown,
  purposes: AccountTokenPurpose[],
) => {
  if (typeof rawToken !== 'string' || !rawToken) {
    return null
  }
  const hashed = await Token.findOneAndDelete({
    user: userId,
    token: hashAccountToken(rawToken),
    purpose: { $in: purposes },
  })
  if (hashed) {
    return hashed
  }
  return Token.findOneAndDelete(legacyFilter(userId, rawToken))
}

/** Revoke every account token for a user (password change, etc.). */
export const revokeAccountTokens = async (userId: string | mongoose.Types.ObjectId): Promise<void> => {
  await Token.deleteMany({ user: userId })
}
