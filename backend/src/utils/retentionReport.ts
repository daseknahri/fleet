import asyncFs from 'node:fs/promises'
import * as bookcarsTypes from ':bookcars-types'
import * as env from '../config/env.config'
import User from '../models/User'
import ContractInspection from '../models/ContractInspection'
import InspectionMediaUpload from '../models/InspectionMediaUpload'
import { resolveStoredFilePath } from './storedFile'

/**
 * R34 gap-hunt #2 - retention REPORT (report-first, report-only).
 *
 * The privacy text promises identity/contract data are deleted or
 * restricted-archived after the applicable legal period, but no
 * mechanism aged the stored files. This module is the first,
 * ruling-free step: it counts, per agency and per document kind,
 * how many stored files are older than a configurable threshold,
 * their sizes and the oldest date - i.e. what WOULD be eligible
 * under that threshold. It deletes NOTHING and exposes no delete
 * path: the retention periods themselves (and any later sweeper,
 * legal hold for open disputes/unpaid bookings, per-file logging)
 * are a jyoti/legal ruling that has not been made yet.
 *
 * Kinds:
 *  - identity:   clientDocuments kind cin / passport
 *  - licence:    clientDocuments kind license + the legacy
 *                User.license file (no uploadedAt is stored for it,
 *                so its age is the file mtime; a missing file is
 *                counted as unknownAge, never guessed)
 *  - inspection: ContractInspection photo/video/signature files
 *                (aged by occurredAt) + unattached
 *                InspectionMediaUpload staging rows (aged by
 *                createdAt, size from the stored sizeBytes).
 *                Attached uploads are not double-counted: their
 *                files already appear on the inspection.
 *  - other:      clientDocuments kind other / unknown kinds
 *
 * Thresholds are env-configured in env.config
 * (BC_RETENTION_*_DAYS) with conservative (long) defaults; they
 * only change what the report names, never any file.
 */

export type RetentionKind = 'identity' | 'licence' | 'inspection' | 'other'

export const RETENTION_KINDS: RetentionKind[] = ['identity', 'licence', 'inspection', 'other']

export interface RetentionThresholdsDays {
  identity: number
  licence: number
  inspection: number
  other: number
}

export const retentionThresholdsFromEnv = (): RetentionThresholdsDays => ({
  identity: env.RETENTION_IDENTITY_DAYS,
  licence: env.RETENTION_LICENCE_DAYS,
  inspection: env.RETENTION_INSPECTION_DAYS,
  other: env.RETENTION_OTHER_DAYS,
})

export interface RetentionKindStats {
  total: number
  totalBytes: number
  /** Files older than the threshold: what WOULD be eligible. */
  wouldBeEligible: number
  wouldBeEligibleBytes: number
  oldestAt: string | null
  /** Referenced in the DB but absent (or unsafe name) on disk. */
  missingFiles: number
  /** No trustworthy date (legacy licence file absent, no upload date). */
  unknownAge: number
}

export interface RetentionAgencyReport {
  supplierId: string
  kinds: Record<RetentionKind, RetentionKindStats>
  total: number
  wouldBeEligible: number
  wouldBeEligibleBytes: number
}

export interface RetentionReport {
  mode: 'report-only'
  generatedAt: string
  thresholdsDays: RetentionThresholdsDays
  note: string
  agencies: RetentionAgencyReport[]
  total: number
  wouldBeEligible: number
  wouldBeEligibleBytes: number
}

export interface RetentionDirs {
  clientDocuments: string
  licenses: string
  contracts: string
}

const emptyStats = (): RetentionKindStats => ({
  total: 0,
  totalBytes: 0,
  wouldBeEligible: 0,
  wouldBeEligibleBytes: 0,
  oldestAt: null,
  missingFiles: 0,
  unknownAge: 0,
})

const DAY_MS = 24 * 60 * 60 * 1000

interface FileProbe {
  bytes: number
  mtime: Date | null
  missing: boolean
}

const probeFile = async (dir: string, storedName: unknown): Promise<FileProbe> => {
  const target = resolveStoredFilePath(dir, storedName)
  if (!target) {
    return { bytes: 0, mtime: null, missing: true }
  }
  try {
    const stat = await asyncFs.stat(target)
    return { bytes: stat.size, mtime: stat.mtime, missing: false }
  } catch {
    return { bytes: 0, mtime: null, missing: true }
  }
}

const kindOfClientDocument = (kind: unknown): RetentionKind => {
  switch (String(kind || '').toLowerCase()) {
    case bookcarsTypes.ClientDocumentKind.Cin:
    case bookcarsTypes.ClientDocumentKind.Passport:
      return 'identity'
    case bookcarsTypes.ClientDocumentKind.License:
      return 'licence'
    default:
      return 'other'
  }
}

export interface RetentionReportOptions {
  /** Omit for every agency (operator script); set for one agency. */
  supplierId?: string
  now?: Date
  thresholdsDays?: RetentionThresholdsDays
  dirs?: RetentionDirs
}

export const collectRetentionReport = async (
  options: RetentionReportOptions = {},
): Promise<RetentionReport> => {
  const now = options.now || new Date()
  const thresholds = options.thresholdsDays || retentionThresholdsFromEnv()
  const dirs: RetentionDirs = options.dirs || {
    clientDocuments: env.CDN_CLIENT_DOCUMENTS,
    licenses: env.CDN_LICENSES,
    contracts: env.CDN_CONTRACTS,
  }
  const scope = options.supplierId ? { supplier: options.supplierId } : {}

  const agencies = new Map<string, RetentionAgencyReport>()
  const agencyOf = (supplierId: string): RetentionAgencyReport => {
    let agency = agencies.get(supplierId)
    if (!agency) {
      agency = {
        supplierId,
        kinds: {
          identity: emptyStats(),
          licence: emptyStats(),
          inspection: emptyStats(),
          other: emptyStats(),
        },
        total: 0,
        wouldBeEligible: 0,
        wouldBeEligibleBytes: 0,
      }
      agencies.set(supplierId, agency)
    }
    return agency
  }
  // A scoped report always names its agency, even with zero files.
  if (options.supplierId) {
    agencyOf(options.supplierId)
  }

  const record = (
    supplierId: string,
    kind: RetentionKind,
    at: Date | null,
    bytes: number,
    missing: boolean,
  ) => {
    const agency = agencyOf(supplierId)
    const stats = agency.kinds[kind]
    stats.total += 1
    stats.totalBytes += bytes
    agency.total += 1
    if (missing) {
      stats.missingFiles += 1
    }
    if (!at || Number.isNaN(at.getTime())) {
      stats.unknownAge += 1
      return
    }
    if (!stats.oldestAt || at.getTime() < new Date(stats.oldestAt).getTime()) {
      stats.oldestAt = at.toISOString()
    }
    if (now.getTime() - at.getTime() > thresholds[kind] * DAY_MS) {
      stats.wouldBeEligible += 1
      stats.wouldBeEligibleBytes += bytes
      agency.wouldBeEligible += 1
      agency.wouldBeEligibleBytes += bytes
    }
  }

  // Client identity documents + legacy licence file.
  const clients = User.find({ type: bookcarsTypes.UserType.User, ...scope })
    .select('supplier clientDocuments license')
    .lean()
    .cursor({ batchSize: 500 })
  for await (const client of clients as AsyncIterable<Record<string, any>>) {
    const supplierId = client.supplier ? String(client.supplier) : ''
    if (!supplierId) {
      continue
    }
    const documents = Array.isArray(client.clientDocuments) ? client.clientDocuments : []
    for (const document of documents) {
      const probe = await probeFile(dirs.clientDocuments, document?.file)
      const uploadedAt = document?.uploadedAt ? new Date(document.uploadedAt) : null
      record(supplierId, kindOfClientDocument(document?.kind), uploadedAt, probe.bytes, probe.missing)
    }
    if (client.license) {
      const probe = await probeFile(dirs.licenses, client.license)
      record(supplierId, 'licence', probe.mtime, probe.bytes, probe.missing)
    }
  }

  // Inspection media on saved inspections. On disk the files carry
  // the inspection_<bookingId>_ prefix (contractOperationController
  // contractFile); the DB stores the bare filename.
  const inspections = ContractInspection.find({ ...scope })
    .select('supplier booking occurredAt photoFiles photos videoFiles signatureFile')
    .lean()
    .cursor({ batchSize: 500 })
  for await (const inspection of inspections as AsyncIterable<Record<string, any>>) {
    const supplierId = inspection.supplier ? String(inspection.supplier) : ''
    if (!supplierId) {
      continue
    }
    const files = new Set<string>()
    for (const file of inspection.photoFiles || []) {
      if (file) {
files.add(String(file))
}
    }
    for (const photo of inspection.photos || []) {
      if (photo?.file) {
files.add(String(photo.file))
}
    }
    for (const file of inspection.videoFiles || []) {
      if (file) {
files.add(String(file))
}
    }
    if (inspection.signatureFile) {
      files.add(String(inspection.signatureFile))
    }
    const occurredAt = inspection.occurredAt ? new Date(inspection.occurredAt) : null
    for (const file of files) {
      const probe = await probeFile(dirs.contracts, `inspection_${String(inspection.booking)}_${file}`)
      record(supplierId, 'inspection', occurredAt, probe.bytes, probe.missing)
    }
  }

  // Unattached QR staging uploads (attached ones are already counted
  // on their inspection above). sizeBytes is stored, so no stat.
  const staging = InspectionMediaUpload.find({
    ...scope,
    $or: [{ attachedInspection: null }, { attachedInspection: { $exists: false } }],
  })
    .select('supplier sizeBytes createdAt')
    .lean()
    .cursor({ batchSize: 500 })
  for await (const upload of staging as AsyncIterable<Record<string, any>>) {
    const supplierId = upload.supplier ? String(upload.supplier) : ''
    if (!supplierId) {
      continue
    }
    const createdAt = upload.createdAt ? new Date(upload.createdAt) : null
    record(supplierId, 'inspection', createdAt, Number(upload.sizeBytes || 0), false)
  }

  const agencyList = [...agencies.values()].sort((a, b) => a.supplierId.localeCompare(b.supplierId))
  return {
    mode: 'report-only',
    generatedAt: now.toISOString(),
    thresholdsDays: thresholds,
    note: 'Report only: nothing was deleted. wouldBeEligible counts files older than the configured threshold; the retention periods and any deletion are an owner/legal ruling.',
    agencies: agencyList,
    total: agencyList.reduce((sum, agency) => sum + agency.total, 0),
    wouldBeEligible: agencyList.reduce((sum, agency) => sum + agency.wouldBeEligible, 0),
    wouldBeEligibleBytes: agencyList.reduce((sum, agency) => sum + agency.wouldBeEligibleBytes, 0),
  }
}
