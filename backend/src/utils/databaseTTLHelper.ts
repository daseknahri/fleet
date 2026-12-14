import { Model } from 'mongoose'
import * as env from '../config/env.config'

/**
 * Creates TTL index.
 *
 * @async
 * @param {Model<T>} model
 * @param {string} name
 * @param {number} expireAfterSeconds
 * @param {Record<string, unknown>} [partialFilterExpression] - R13-§35: the
 * schema index for Booking.expireAt carries the R9-40 partial filter; a
 * recreated index must carry it too, or the schema createIndexes() call
 * throws a name conflict against the plain one.
 * @returns {Promise<void>}
 */
export const createTTLIndex = async <T>(model: Model<T>, name: string, expireAfterSeconds: number, partialFilterExpression?: Record<string, unknown>) => {
  await model.collection.createIndex(
    { [env.expireAt]: 1 },
    { name, expireAfterSeconds, background: true, ...(partialFilterExpression ? { partialFilterExpression } : {}) },
  )
}
