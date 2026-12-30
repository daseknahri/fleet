import type { Request, Response } from 'express'
import mongoose from 'mongoose'
import * as bookcarsTypes from ':bookcars-types'
import ApiKey from '../models/ApiKey'
import WebhookEndpoint from '../models/WebhookEndpoint'
import WebhookDelivery from '../models/WebhookDelivery'
import Booking from '../models/Booking'
import Car from '../models/Car'
import User from '../models/User'
import * as logger from '../utils/logger'
import { invalidateWebhookEndpointCache } from '../utils/webhookDispatch'
import {
  API_SCOPES,
  WEBHOOK_EVENTS,
  bookingSummary,
  carSummary,
  clientSummary,
  generateApiKey,
  generateWebhookSecret,
  isApiScope,
  isWebhookEvent,
  validateWebhookUrl,
  type ApiScope,
  type WebhookEvent,
} from '../utils/outboundApi'

/**
 * R36 (gap-hunt #7) - Owner-managed outbound integrations +
 * the read-only summary API the keys unlock.
 *
 * Owner-only means the Supplier account itself: staff roles
 * (even Manager) and platform Admin are refused, because key /
 * secret creation hands a shown-once credential to whoever is
 * looking at the response - that custody belongs to the agency
 * owner alone. The agency is always the caller's own id; no
 * body field can name another agency.
 */

const ownerId = (req: Request, res: Response): string | null => {
  if (!req.user || req.user.type !== bookcarsTypes.UserType.Supplier) {
    res.status(403).json({ message: 'Require agency owner role' })
    return null
  }
  return req.user._id
}

const fail = (res: Response, err: unknown, where: string): void => {
  logger.error(`[outboundApi.${where}] failed`, err)
  res.status(500).json({ message: 'Internal error' })
}

const apiKeyView = (row: Record<string, unknown>) => ({
  id: String(row._id),
  name: row.name,
  prefix: row.prefix,
  scopes: row.scopes,
  lastUsedAt: row.lastUsedAt,
  expiresAt: row.expiresAt,
  revokedAt: row.revokedAt,
  createdAt: row.createdAt,
})

export const createApiKey = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    const scopesRaw: unknown[] = Array.isArray(req.body?.scopes) ? req.body.scopes : []
    const scopes = [...new Set(scopesRaw.filter(isApiScope))] as ApiScope[]
    if (!name || name.length > 80) {
      res.status(400).json({ message: 'name is required (max 80 chars)' })
      return
    }
    if (!scopes.length || scopes.length !== scopesRaw.length) {
      res.status(400).json({ message: `scopes must be a non-empty subset of ${API_SCOPES.join(', ')}` })
      return
    }
    let expiresAt: Date | undefined
    if (req.body?.expiresAt) {
      expiresAt = new Date(req.body.expiresAt)
      if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        res.status(400).json({ message: 'expiresAt must be a future date' })
        return
      }
    }
    const generated = generateApiKey()
    const row = await ApiKey.create({
      supplier: supplierId,
      name,
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes,
      createdBy: supplierId,
      expiresAt,
    })
    // Shown once: this response is the only place the plaintext
    // key ever exists outside the owner's hands.
    res.status(201).json({ ...apiKeyView(row.toObject() as unknown as Record<string, unknown>), key: generated.key })
  } catch (err) {
    fail(res, err, 'createApiKey')
  }
}

export const listApiKeys = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    const rows = await ApiKey.find({ supplier: supplierId }).sort({ createdAt: -1 }).lean()
    res.json(rows.map((row) => apiKeyView(row as unknown as Record<string, unknown>)))
  } catch (err) {
    fail(res, err, 'listApiKeys')
  }
}

export const revokeApiKey = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(404).json({ message: 'API key not found' })
      return
    }
    const row = await ApiKey.findOneAndUpdate(
      { _id: req.params.id, supplier: supplierId, revokedAt: { $exists: false } },
      { revokedAt: new Date() },
      { returnDocument: 'after' },
    ).lean()
    if (!row) {
      // Unknown, another agency's, or already revoked: one answer.
      const exists = await ApiKey.exists({ _id: req.params.id, supplier: supplierId })
      if (!exists) {
        res.status(404).json({ message: 'API key not found' })
        return
      }
      const current = await ApiKey.findById(req.params.id).lean()
      res.json(apiKeyView(current as unknown as Record<string, unknown>))
      return
    }
    res.json(apiKeyView(row as unknown as Record<string, unknown>))
  } catch (err) {
    fail(res, err, 'revokeApiKey')
  }
}

const endpointView = (row: Record<string, unknown>) => ({
  id: String(row._id),
  url: row.url,
  events: row.events,
  active: row.active,
  lastDeliveryAt: row.lastDeliveryAt,
  lastDeliveryStatus: row.lastDeliveryStatus,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
})

const parseEvents = (raw: unknown): WebhookEvent[] | null => {
  if (!Array.isArray(raw) || !raw.length) {
    return null
  }
  const events = [...new Set(raw.filter(isWebhookEvent))] as WebhookEvent[]
  return events.length === raw.length ? events : null
}

export const createWebhookEndpoint = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    const events = parseEvents(req.body?.events)
    if (!events) {
      res.status(400).json({ message: `events must be a non-empty subset of ${WEBHOOK_EVENTS.join(', ')}` })
      return
    }
    const verdict = await validateWebhookUrl(req.body?.url)
    if (!verdict.ok) {
      res.status(400).json({ message: verdict.error })
      return
    }
    const generated = generateWebhookSecret()
    const row = await WebhookEndpoint.create({
      supplier: supplierId,
      url: verdict.url,
      events,
      secretHash: generated.secretHash,
      active: true,
      createdBy: supplierId,
    })
    invalidateWebhookEndpointCache()
    // Shown once, same custody rule as API keys.
    res.status(201).json({ ...endpointView(row.toObject() as unknown as Record<string, unknown>), secret: generated.secret })
  } catch (err) {
    fail(res, err, 'createWebhookEndpoint')
  }
}

export const listWebhookEndpoints = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    const rows = await WebhookEndpoint.find({ supplier: supplierId }).sort({ createdAt: -1 }).lean()
    res.json(rows.map((row) => endpointView(row as unknown as Record<string, unknown>)))
  } catch (err) {
    fail(res, err, 'listWebhookEndpoints')
  }
}

export const updateWebhookEndpoint = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(404).json({ message: 'Webhook endpoint not found' })
      return
    }
    const update: Record<string, unknown> = {}
    if (req.body?.url !== undefined) {
      const verdict = await validateWebhookUrl(req.body.url)
      if (!verdict.ok) {
        res.status(400).json({ message: verdict.error })
        return
      }
      update.url = verdict.url
    }
    if (req.body?.events !== undefined) {
      const events = parseEvents(req.body.events)
      if (!events) {
        res.status(400).json({ message: `events must be a non-empty subset of ${WEBHOOK_EVENTS.join(', ')}` })
        return
      }
      update.events = events
    }
    if (req.body?.active !== undefined) {
      if (typeof req.body.active !== 'boolean') {
        res.status(400).json({ message: 'active must be a boolean' })
        return
      }
      update.active = req.body.active
    }
    if (!Object.keys(update).length) {
      res.status(400).json({ message: 'Nothing to update' })
      return
    }
    const row = await WebhookEndpoint.findOneAndUpdate(
      { _id: req.params.id, supplier: supplierId },
      update,
      { returnDocument: 'after' },
    ).lean()
    if (!row) {
      res.status(404).json({ message: 'Webhook endpoint not found' })
      return
    }
    invalidateWebhookEndpointCache()
    res.json(endpointView(row as unknown as Record<string, unknown>))
  } catch (err) {
    fail(res, err, 'updateWebhookEndpoint')
  }
}

export const deleteWebhookEndpoint = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(404).json({ message: 'Webhook endpoint not found' })
      return
    }
    const row = await WebhookEndpoint.findOneAndDelete({
      _id: req.params.id,
      supplier: supplierId,
    }).lean()
    if (!row) {
      res.status(404).json({ message: 'Webhook endpoint not found' })
      return
    }
    invalidateWebhookEndpointCache()
    // Pending deliveries to a deleted endpoint dead-letter on
    // their next attempt (endpoint missing); the log rows stay.
    res.json({ deleted: true, id: req.params.id })
  } catch (err) {
    fail(res, err, 'deleteWebhookEndpoint')
  }
}

export const listWebhookDeliveries = async (req: Request, res: Response): Promise<void> => {
  const supplierId = ownerId(req, res)
  if (!supplierId) {
    return
  }
  try {
    const filter: Record<string, unknown> = { supplier: supplierId }
    if (typeof req.query.status === 'string'
      && ['pending', 'delivered', 'failed'].includes(req.query.status)) {
      filter.status = req.query.status
    }
    if (typeof req.query.endpoint === 'string' && mongoose.isValidObjectId(req.query.endpoint)) {
      filter.endpoint = req.query.endpoint
    }
    const rows = await WebhookDelivery.find(filter).sort({ createdAt: -1 }).limit(100).lean()
    res.json(rows.map((row) => ({
      id: String(row._id),
      endpointId: String(row.endpoint),
      event: row.event,
      eventId: row.eventId,
      status: row.status,
      attempts: row.attempts,
      nextAttemptAt: row.nextAttemptAt,
      lastAttemptAt: row.lastAttemptAt,
      lastStatusCode: row.lastStatusCode,
      lastError: row.lastError,
      deliveredAt: row.deliveredAt,
      createdAt: row.createdAt,
    })))
  } catch (err) {
    fail(res, err, 'listWebhookDeliveries')
  }
}

/**
 * Read-only summary API (API-key auth). Agency scope comes from
 * the key; page size is capped; rows pass through the allowlist
 * mappers in utils/outboundApi.
 */
const pageParams = (req: Request): { limit: number, offset: number } => {
  const limitRaw = Number.parseInt(String(req.query.limit || '50'), 10)
  const offsetRaw = Number.parseInt(String(req.query.offset || '0'), 10)
  return {
    limit: Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 50,
    offset: Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0,
  }
}

export const apiCars = async (req: Request, res: Response): Promise<void> => {
  try {
    const { limit, offset } = pageParams(req)
    const filter = { supplier: req.apiKey!.supplierId, deletedAt: null }
    const [rows, total] = await Promise.all([
      Car.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
      Car.countDocuments(filter),
    ])
    res.json({
      data: rows.map((row) => carSummary(row as unknown as Record<string, unknown>)),
      total,
      limit,
      offset,
    })
  } catch (err) {
    fail(res, err, 'apiCars')
  }
}

export const apiBookings = async (req: Request, res: Response): Promise<void> => {
  try {
    const { limit, offset } = pageParams(req)
    const filter: Record<string, unknown> = {
      supplier: req.apiKey!.supplierId,
      deletedAt: null,
    }
    if (typeof req.query.status === 'string'
      && Object.values(bookcarsTypes.BookingStatus).includes(req.query.status as bookcarsTypes.BookingStatus)) {
      filter.status = req.query.status
    }
    const [rows, total] = await Promise.all([
      Booking.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
      Booking.countDocuments(filter),
    ])
    res.json({
      data: rows.map((row) => bookingSummary(row as unknown as Record<string, unknown>)),
      total,
      limit,
      offset,
    })
  } catch (err) {
    fail(res, err, 'apiBookings')
  }
}

export const apiClients = async (req: Request, res: Response): Promise<void> => {
  try {
    const { limit, offset } = pageParams(req)
    const filter = {
      supplier: req.apiKey!.supplierId,
      type: bookcarsTypes.UserType.User,
      deletedAt: null,
    }
    const [rows, total] = await Promise.all([
      User.find(filter)
        .select('_id fullName email phone createdAt')
        .sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
      User.countDocuments(filter),
    ])
    res.json({
      data: rows.map((row) => clientSummary(row as unknown as Record<string, unknown>)),
      total,
      limit,
      offset,
    })
  } catch (err) {
    fail(res, err, 'apiClients')
  }
}
