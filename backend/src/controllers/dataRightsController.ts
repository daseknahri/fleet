import { Request, Response } from 'express'
import * as bookcarsTypes from ':bookcars-types'
import { agencySupplierId } from '../utils/agencyAuthorization'
import {
  EXPORT_ENTITIES,
  EXPORT_MAX_ROWS,
  ExportEntity,
  countExportRows,
  exportAccessFor,
  exportColumns,
  streamExportRows,
} from '../utils/entityExport'
import { collectRetentionReport } from '../utils/retentionReport'
import { CSV_BOM, CSV_EOL, escapeCsvCell as escapeCsv } from '../utils/csv'
import * as logger from '../utils/logger'

/**
 * R34 data-rights pack (gap-hunt #2 + #3).
 *
 * GET /api/exports/:entity - CSV export of cars/clients/bookings/
 * expenses in exactly the import column shape, gated by the
 * entity's READ permission (see dataRightsRoutes), agency-scoped
 * from the authenticated context, field-masked per role
 * (entityExport), streamed with the payments-CSV discipline
 * (BOM, CRLF, formula-injection escaping, drain-aware writes,
 * bounded cursor + row cap). The export act is audit-logged
 * (actor, agency, entity, row count); platform-admin exports are
 * additionally cross-agency logged by the permission middleware.
 *
 * GET /api/retention-report - report-only retention counts for
 * the caller's agency (ManagePrivateDocuments: Owner/Manager).
 * Nothing is deleted; see utils/retentionReport.
 */

const entityOf = (req: Request): ExportEntity | null => {
  const { entity } = req.params
  return EXPORT_ENTITIES.includes(entity as ExportEntity) ? (entity as ExportEntity) : null
}

export const exportEntityCsv = async (req: Request, res: Response) => {
  const entity = entityOf(req)
  if (!entity) {
    res.status(404).send({ message: 'Unknown export entity' })
    return
  }
  // ReadBookings lets a customer through the permission middleware
  // (their own booking history door); an export is an agency act,
  // so no agency context means no export, whatever the role.
  const supplierId = agencySupplierId(req)
  if (!supplierId || !req.agency) {
    res.status(403).send({ message: 'Agency access required' })
    return
  }
  const isPlatformAdmin = req.user?.type === bookcarsTypes.UserType.Admin
  const access = exportAccessFor(req.agency, isPlatformAdmin)
  const columns = exportColumns(entity)

  let streaming = false
  let rows = 0
  try {
    const total = await countExportRows(entity, supplierId)
    res.type('text/csv')
      .set('Content-Disposition', `attachment; filename="gestion-auto-export-${entity}.csv"`)
      .set('X-Export-Total-Rows', String(total))
      .set('X-Export-Truncated', total > EXPORT_MAX_ROWS ? 'true' : 'false')
    streaming = true
    const write = async (chunk: string): Promise<boolean> => {
      if (res.writableEnded || res.destroyed) {
        return false
      }
      if (res.write(chunk)) {
        return true
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          res.removeListener('drain', done)
          res.removeListener('close', done)
          resolve()
        }
        res.once('drain', done)
        res.once('close', done)
      })
      return !res.writableEnded && !res.destroyed
    }
    if (!await write(CSV_BOM + columns.join(',') + CSV_EOL)) {
      return
    }
    for await (const row of streamExportRows(entity, supplierId, access)) {
      rows += 1
      const line = columns.map((column) => escapeCsv(row[column] ?? '')).join(',')
      if (!await write(line + CSV_EOL)) {
        logger.info(`[export] ${entity} aborted by client agency=${supplierId} actor=${req.user?._id} rows=${rows}`)
        return
      }
    }
    res.end()
    logger.info(
      `[export] ${entity} agency=${supplierId} actor=${req.user?._id} role=${req.agency.role} rows=${rows} total=${total}`,
    )
  } catch (err) {
    logger.error(`[export.${entity}]`, err)
    if (streaming || res.headersSent) {
      // A JSON error would corrupt the CSV; destroying the
      // response marks the file incomplete (payments-CSV rule).
      res.destroy(err instanceof Error ? err : undefined)
    } else {
      res.status(500).send({ message: 'Export failed' })
    }
  }
}

export const retentionReport = async (req: Request, res: Response) => {
  const supplierId = agencySupplierId(req)
  if (!supplierId || !req.agency) {
    res.status(403).send({ message: 'Agency access required' })
    return
  }
  try {
    const report = await collectRetentionReport({ supplierId })
    logger.info(
      `[retention-report] agency=${supplierId} actor=${req.user?._id} role=${req.agency.role} `
      + `total=${report.total} wouldBeEligible=${report.wouldBeEligible}`,
    )
    res.json(report)
  } catch (err) {
    logger.error('[retention-report]', err)
    res.status(500).send({ message: 'Retention report failed' })
  }
}
