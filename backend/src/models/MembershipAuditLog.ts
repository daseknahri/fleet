import { Schema, model } from 'mongoose'
import * as env from '../config/env.config'

/**
 * GA #9 (1 Jan 2027) - append-only audit of per-user permission
 * exception / branch-scope edits on a membership: who changed whose
 * access, with the before and after grant/revoke/scope. Written
 * only after a successful edit; a refused edit writes nothing.
 * No TTL: kept until an operator prunes it, like AdminAccessLog.
 */
const accessShape = {
  grant: { type: [String], default: [] },
  revoke: { type: [String], default: [] },
  locationIds: { type: [String], default: [] },
}

const schema = new Schema<env.MembershipAuditLog>(
  {
    actor: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    agency: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    membership: { type: Schema.Types.ObjectId, required: true, ref: 'AgencyMembership', index: true },
    targetUser: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
    before: { type: accessShape, required: true },
    after: { type: accessShape, required: true },
  },
  { timestamps: true, strict: true, collection: 'MembershipAuditLog' },
)

schema.index({ agency: 1, createdAt: -1 })

const MembershipAuditLog = model<env.MembershipAuditLog>('MembershipAuditLog', schema)

export default MembershipAuditLog
