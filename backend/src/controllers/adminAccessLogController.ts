import { sendCaughtError } from '../utils/httpError'
import mongoose from 'mongoose'
import { sendApiError, tForRequest } from '../utils/apiError'
import { Request, Response } from 'express'
import escapeStringRegexp from 'escape-string-regexp'
import AdminAccessLog from '../models/AdminAccessLog'
import * as logger from '../utils/logger'
import { tDefault } from '../lang/i18n'
import { parsePagination, pagedResponse, paginationSkip } from '../utils/pagination'
import { accessLogRowKey } from '../utils/accessLogDedupe'

/**
 * GH-07 — read the platform-admin cross-agency access audit log.
 * Platform-admin only (the route enforces authAdmin): the rows name
 * every agency an admin touched, so agency staff never see them.
 *
 * Filters (all optional): agency — an agency ObjectId, or the literal
 * 'platform-wide' for rows with no agency (platform-wide reads);
 * actor — an admin user ObjectId; action — a case-insensitive
 * substring (e.g. 'car:' or 'agency:readExpenses'). Newest first;
 * actor/agency populated with fullName + email. Pagination follows
 * the finance-list convention: no page/size params returns the full
 * filtered array, with them a PagedResult { rows, total, page, size }
 * plus `boundary` (Opfix27 C): the repeat-collapse keys of the rows
 * immediately before/after the page, so the UI can label a repeat
 * group split across the page boundary as continuing instead of
 * showing two apparently separate groups. Bounded: two extra
 * single-row queries, never a full-log scan.
 */
export const list = async (req: Request, res: Response) => {
  try {
    const parsed = parsePagination(req)
    if ('error' in parsed) {
      sendApiError(req, res, 400, 'INVALID_PAGE_OR_SIZE')
      return
    }
    const filter: Record<string, unknown> = {}
    if (typeof req.query.agency === 'string' && req.query.agency) {
      if (req.query.agency === 'platform-wide') {
        filter.agency = null
      } else if (mongoose.isValidObjectId(req.query.agency)) {
        filter.agency = new mongoose.Types.ObjectId(req.query.agency)
      } else {
        res.status(400).send('Invalid agency filter')
        return
      }
    }
    if (typeof req.query.actor === 'string' && req.query.actor) {
      if (!mongoose.isValidObjectId(req.query.actor)) {
        res.status(400).send('Invalid actor filter')
        return
      }
      filter.actor = new mongoose.Types.ObjectId(req.query.actor)
    }
    if (typeof req.query.action === 'string' && req.query.action) {
      filter.action = { $regex: escapeStringRegexp(req.query.action), $options: 'i' }
    }
    const query = AdminAccessLog.find(filter)
      // Opfix27 C: _id tiebreak - page boundaries (and the boundary
      // neighbours below) must be deterministic for equal timestamps.
      .sort({ createdAt: -1, _id: -1 })
      .populate('actor', 'fullName email')
      .populate('agency', 'fullName email')
    if (!parsed.pagination) {
      res.json(await query)
      return
    }
    const skip = paginationSkip(parsed.pagination)
    const [total, rows, prevRow, nextRow] = await Promise.all([
      AdminAccessLog.countDocuments(filter),
      query.skip(skip).limit(parsed.pagination.size),
      skip > 0
        ? AdminAccessLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip - 1).limit(1)
          .select('actor agency action method path').lean()
        : Promise.resolve([]),
      AdminAccessLog.find(filter).sort({ createdAt: -1, _id: -1 })
        .skip(skip + parsed.pagination.size).limit(1)
        .select('actor agency action method path').lean(),
    ])
    const boundaryKey = (found: Array<{
      actor?: unknown, agency?: unknown, action?: unknown, method?: unknown, path?: unknown,
    }>) => (found.length > 0
      ? accessLogRowKey({
        actor: found[0].actor ? String(found[0].actor) : null,
        agency: found[0].agency ? String(found[0].agency) : null,
        action: String(found[0].action || ''),
        method: found[0].method ? String(found[0].method) : undefined,
        path: found[0].path ? String(found[0].path) : undefined,
      })
      : null)
    res.json({
      ...pagedResponse(rows, total, parsed.pagination),
      boundary: { prevKey: boundaryKey(prevRow), nextKey: boundaryKey(nextRow) },
    })
  } catch (err) {
    logger.error(`[adminAccessLog.list] ${tDefault('ERROR')}`, err)
    sendCaughtError(res, err, tForRequest(req, 'ERROR'))
  }
}
