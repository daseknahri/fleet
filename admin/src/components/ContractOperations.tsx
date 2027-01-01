import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Checkbox, Chip, Divider, FormControl, FormControlLabel, InputLabel, MenuItem, Select, TextField, Typography } from '@mui/material'
import WhatsAppIcon from '@mui/icons-material/WhatsApp'
import * as bookcarsTypes from ':bookcars-types'
import strings from '@/lang/contract-operations'
import { strings as commonStrings } from '@/lang/common'
import * as ContractOperationService from '@/services/ContractOperationService'
import { clientTemplate, contractWhatsAppUrl } from '@/utils/whatsapp'
import HelpIcon from '@/components/HelpIcon'
import { strings as helpStrings } from '@/lang/help-texts'
import { strings as paymentStrings } from '@/lang/payments'
import * as helper from '@/utils/helper'
import ConfirmActionDialog, { ConfirmActionRequest } from '@/components/ConfirmActionDialog'
import SignaturePad from '@/components/SignaturePad'
import DamageZonePicker from '@/components/DamageZonePicker'
import { damageZoneLabel } from '@/utils/damageZones'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import { formatDateTime as formatAgencyDateTime, formatAmount, formatDateForLanguage, MAX_MONEY_AMOUNT } from '@/utils/format'
import env from '@/config/env.config'
import { inspectionReadingsValid } from '@/utils/formValidation'
import { distinctReceivedCount, isQrExpired, mergePhoneMedia, qrLegSwitchNeedsWarning } from '@/utils/qrPhoneMedia'
import { depositCollectionState, isLowFuel, proofUiVisibility } from '@/utils/bookingTruth'

interface Props {
  bookingId: string
  /** 25 Dec 2026 — odometer/fuel prefill sources: the car's current
   * odometer and its latest inspection reading (any booking). */
  carOdometerKm?: number
  carLastReading?: bookcarsTypes.Booking['carLastReading']
  supplierId?: string
  lifecycle?: bookcarsTypes.ContractLifecycle
  depositAmount?: number
  /** Opfix25 B - planned deposit from the financial snapshot, so held 0
   * reads waived/not-collected instead of settled. */
  plannedDepositAmount?: number
  depositDispositionKind?: string
  money?: { paidRent: number, contractTotal: number, outstanding: number, depositHeld: number, currency: string, chargeCash?: number, overpaidAmount?: number } | null
  /** GA-PAR-11: amendment history rows from the booking (read-only). */
  amendmentHistory?: bookcarsTypes.BookingAmendment[]
  /** Next pass - item 2: the early-return stamp, when the car came back
   * before the booked end date (read-only; rent already recalculated). */
  earlyReturn?: bookcarsTypes.EarlyReturnAdjustment
  /** GA-PAR-23: WhatsApp contract send — supplied by the booking detail page. */
  whatsApp?: {
    phone?: string | null
    /** R32: client's stored language - the prefill follows it, not the UI. */
    clientLanguage?: string
    clientName: string
    reference: string
    carLabel: string
    from: Date | string
    to: Date | string
    agencyName: string
  }
  onCompleted: () => void
  /** R13-FE-05 - notify the parent when an inspection moves the
   * lifecycle (handover -> active, return -> returnReview), so the
   * booking-state strip above the form stays current without a
   * reload. Complete still uses onCompleted. */
  onLifecycleChange?: (lifecycle: bookcarsTypes.ContractLifecycle) => void
}

const PHOTO_SLOTS: bookcarsTypes.InspectionPhotoSlot[] = [
  bookcarsTypes.InspectionPhotoSlot.Front,
  bookcarsTypes.InspectionPhotoSlot.Rear,
  bookcarsTypes.InspectionPhotoSlot.Right,
  bookcarsTypes.InspectionPhotoSlot.Left,
  bookcarsTypes.InspectionPhotoSlot.Dashboard,
  bookcarsTypes.InspectionPhotoSlot.Interior,
  bookcarsTypes.InspectionPhotoSlot.Extra,
]

const slotLabel = (slot: bookcarsTypes.InspectionPhotoSlot) => ({
  [bookcarsTypes.InspectionPhotoSlot.Front]: strings.SLOT_FRONT,
  [bookcarsTypes.InspectionPhotoSlot.Rear]: strings.SLOT_REAR,
  [bookcarsTypes.InspectionPhotoSlot.Right]: strings.SLOT_RIGHT,
  [bookcarsTypes.InspectionPhotoSlot.Left]: strings.SLOT_LEFT,
  [bookcarsTypes.InspectionPhotoSlot.Dashboard]: strings.SLOT_DASHBOARD,
  [bookcarsTypes.InspectionPhotoSlot.Interior]: strings.SLOT_INTERIOR,
  [bookcarsTypes.InspectionPhotoSlot.Extra]: strings.SLOT_EXTRA,
}[slot])

const CHECKLIST_ITEMS: { key: keyof bookcarsTypes.InspectionChecklist; label: () => string }[] = [
  { key: 'spareWheelAndTools', label: () => strings.SPARE_WHEEL_AND_TOOLS },
  { key: 'radio', label: () => strings.RADIO_ITEM },
  { key: 'washed', label: () => strings.WASHED_ITEM },
]

const omissionLabel = (reason: string) => {
  if (reason === 'unlimitedIncludedKm') return strings.REASON_UNLIMITED
  if (reason === 'withinAllowance') return strings.REASON_WITHIN_ALLOWANCE
  if (reason === 'missingTankCapacity') return strings.REASON_MISSING_TANK
  if (reason === 'noFuelShortfall') return strings.REASON_NO_SHORTFALL
  if (reason === 'washedAtReturn') return strings.REASON_WASHED
  if (reason.startsWith('missingHandover') || reason.startsWith('missingReturn')) return strings.REASON_MISSING_INSPECTION
  return strings.REASON_MISSING_RATE
}

const formatDateTime = (date: Date | string) => formatAgencyDateTime(date)

const chargeTypeLabel = (type: bookcarsTypes.ContractChargeType) => {
  if (type === bookcarsTypes.ContractChargeType.Fee) return strings.CHARGE_FEE
  if (type === bookcarsTypes.ContractChargeType.ExtraKm) return strings.CHARGE_EXTRA_KM
  if (type === bookcarsTypes.ContractChargeType.Fuel) return strings.CHARGE_FUEL
  if (type === bookcarsTypes.ContractChargeType.Wash) return strings.CHARGE_WASH
  if (type === bookcarsTypes.ContractChargeType.Fine) return strings.CHARGE_FINE
  return strings.CHARGE_DAMAGE
}

// R10-C08/C11 — a Fee preview line is labelled by what computed
// it: a late-hours input means the late fee, a oneWayFee input
// means the one-way fee; any other Fee line keeps CHARGE_FEE.
const previewLineLabel = (line: { kind: bookcarsTypes.ContractChargeType, inputs?: bookcarsTypes.SettlementPreviewLine['inputs'] }) => {
  if (line.kind === bookcarsTypes.ContractChargeType.Fee && line.inputs && typeof line.inputs.lateHours === 'number') return strings.CHARGE_LATE_FEE
  if (line.kind === bookcarsTypes.ContractChargeType.Fee && line.inputs && typeof line.inputs.oneWayFee === 'number') return strings.CHARGE_ONE_WAY_FEE
  return chargeTypeLabel(line.kind)
}

const chargeStatusLabel = (status: bookcarsTypes.ApprovalDecision) => (
  status === bookcarsTypes.ApprovalDecision.Approved ? strings.APPROVED
    : status === bookcarsTypes.ApprovalDecision.Rejected ? strings.REJECTED : strings.PENDING
)

const inspectionTypeLabel = (type: bookcarsTypes.InspectionType) => (
  type === bookcarsTypes.InspectionType.Return ? strings.RETURN : strings.HANDOVER
)

// R18 — map raw backend deposit-settlement codes to localized,
// actionable sentences (never show DEPOSIT_SETTLEMENT_* raw).
const localizedContractError = (err: unknown): string => {
  const raw = helper.getErrorMessage(err, strings.ERROR)
  const code = helper.getErrorCode(err)
  if (code === 'DEPOSIT_SETTLEMENT_HELD_MISMATCH' || raw.includes('DEPOSIT_SETTLEMENT_HELD_MISMATCH')) {
    return strings.DEPOSIT_HELD_MISMATCH
  }
  if (code.startsWith('DEPOSIT_SETTLEMENT_')) {
    return `${strings.DEPOSIT_SETTLEMENT_ERROR} (${code})`
  }
  if (raw.includes('DEPOSIT_SETTLEMENT_')) return `${strings.DEPOSIT_SETTLEMENT_ERROR} (${raw.split(':')[0]})`
  if (code === 'INVALID_DAMAGE_ZONE' || raw.includes('INVALID_DAMAGE_ZONE')) return strings.DAMAGE_ZONE_INVALID
  if (code.startsWith('OVERPAID_') || raw.includes('OVERPAID_')) return strings.OVERPAID_REQUIRED_ERROR
  return raw
}

// Reservation core 2026-12-23 — mirror of backend reservationMoney.ts:
// totalDue = actual rent + approved charges; kept = min(deposit held,
// approved - charge cash - rent overpay offset); returned = held - kept;
// collectMore = due - paid - charge cash - kept; overpaid is the net
// remainder after charges. Rejected excluded, pending blocks.
const reservationMoney = (actualRent: number, approvedCharges: number, paidRent: number, chargeCash: number, depositHeld: number) => {
  const r2 = (n: number) => Math.round(Math.max(0, n) * 100) / 100
  const rentOverpayOffset = r2(Math.min(approvedCharges, Math.max(0, paidRent - actualRent)))
  const keptAuto = r2(Math.min(depositHeld, Math.max(0, approvedCharges - chargeCash - rentOverpayOffset)))
  return {
    totalDue: r2(actualRent + approvedCharges),
    keptAuto,
    returnedAuto: r2(depositHeld - keptAuto),
    collectMore: r2(Math.max(0, actualRent + approvedCharges - paidRent - chargeCash - keptAuto)),
    overpaid: r2(Math.max(0, paidRent + chargeCash + keptAuto - actualRent - approvedCharges)),
  }
}

const ContractOperations = ({ bookingId, carOdometerKm, carLastReading, supplierId, lifecycle, depositAmount, plannedDepositAmount, depositDispositionKind, money, amendmentHistory, earlyReturn, whatsApp, onCompleted, onLifecycleChange }: Props) => {
  const { user } = useUserContext() as UserContextType
  const agencyPermissions = useAgencyPermissions()
  // 2026-12-23 owner ruling: Owner/Manager charges auto-approve at
  // creation; legacy own Pending and Rejected charges are decidable
  // by Owner/Manager (admin acts with agency role Owner). Counter
  // own charges still wait for Owner/Manager.
  const isOwnerPrincipal = agencyPermissions?.role === bookcarsTypes.AgencyRole.Owner
    || agencyPermissions?.role === bookcarsTypes.AgencyRole.Manager
  const chargeCreatorId = (charge: bookcarsTypes.ContractCharge) => (
    typeof charge.requestedBy === 'string' ? charge.requestedBy : charge.requestedBy?._id
  )
  const isOwnCharge = (charge: bookcarsTypes.ContractCharge) => !!user?._id && chargeCreatorId(charge) === user._id
  const canDecideCharges = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.DecideInvoices)
  const chargePersonName = (person: bookcarsTypes.ContractCharge['requestedBy']) => (
    typeof person === 'object' && person?.fullName ? person.fullName : undefined
  )
  const [inspections, setInspections] = useState<bookcarsTypes.ContractInspection[]>([])
  const [charges, setCharges] = useState<bookcarsTypes.ContractCharge[]>([])
  const [damageReport, setDamageReport] = useState<bookcarsTypes.VehicleDamageReport>()
  const [loading, setLoading] = useState(true)
  const currencyLabelId = useId()
  const typeLabelId = useId()
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null)
  const [confirmSuccess, setConfirmSuccess] = useState('')
  const [snapshot, setSnapshot] = useState<bookcarsTypes.ContractSnapshot>()
  // GH-13 — the booking's snapshots, listed from the backend so they
  // survive a page reload (re-downloading no longer needs a re-create).
  const [snapshots, setSnapshots] = useState<bookcarsTypes.ContractSnapshot[]>([])
  const [currentLifecycle, setCurrentLifecycle] = useState(lifecycle)
  const [form, setForm] = useState({ odometer: '', fuelLevel: '', condition: '', damageNote: '', occurredAt: '' })
  // 25 Dec 2026 — prefill hint (source + date) and a touched flag so a
  // reload never overwrites readings the operator already typed.
  const [prefillHint, setPrefillHint] = useState('')
  const readingsTouchedRef = useRef(false)
  const [chargeForm, setChargeForm] = useState({ type: bookcarsTypes.ContractChargeType.Damage as bookcarsTypes.ContractChargeType, amount: '', currency: env.CURRENCY, reason: '' })
  const [busy, setBusy] = useState(false)
  // Final-verify 23 Dec: synchronous lock (state-only busy let a
  // same-tick double tap duplicate Add Charge / Snapshot / settlement).
  const busyRef = useRef(false)
  const chargeKeyRef = useRef('')
  const settlementKeyRef = useRef('')
  const [photoFiles, setPhotoFiles] = useState<string[]>([])
  const [signatureFile, setSignatureFile] = useState('')
  const [showSignaturePad, setShowSignaturePad] = useState(false)
  const [signatureThumbs, setSignatureThumbs] = useState<Record<string, string>>({})
  // R16 P3-8 — mirror of the thumbnail blob-URL cache for revocation
  // (unmount / file no longer referenced); blob URLs otherwise leak
  // for the life of the page.
  const signatureThumbsRef = useRef<Record<string, string>>({})
  const [checklist, setChecklist] = useState<bookcarsTypes.InspectionChecklist>({})
  const [damageZones, setDamageZones] = useState<bookcarsTypes.DamageZone[]>([])
  const [slotPhotos, setSlotPhotos] = useState<Partial<Record<bookcarsTypes.InspectionPhotoSlot, string>>>({})
  const [videoFiles, setVideoFiles] = useState<string[]>([])
  const videoInput = useRef<HTMLInputElement>(null)
  const [qrLink, setQrLink] = useState<bookcarsTypes.InspectionUploadLinkResponse>()
  // Inspection proof mode (23 Dec 2026): effective state from the
  // backend (contract -> agency -> legacy default) + this contract's
  // override choice ('' = agency default).
  const [proofState, setProofState] = useState<bookcarsTypes.InspectionProofState>()
  const [proofChoice, setProofChoice] = useState('')
  const [proofReason, setProofReason] = useState('')
  const proofLabelId = useId()
  const [phoneMedia, setPhoneMedia] = useState<{ type: string, kind: string, slot?: bookcarsTypes.InspectionPhotoSlot, file: string, createdAt?: string, sizeBytes?: number, source?: string, attached?: boolean }[]>([])
  // Inline video player: Watch loads the private file (authenticated
  // blob) and plays it here - no popup, works on phone and desktop.
  const [watchVideo, setWatchVideo] = useState<{ file: string, url: string }>()
  const [watchLoading, setWatchLoading] = useState('')
  const [confirmDeleteFile, setConfirmDeleteFile] = useState('')
  // Eye batch 24 Dec: the 5s phone poll must never undo the operator -
  // manual slot uploads win over phone shots, removed videos stay removed.
  const manualSlotsRef = useRef<Set<string>>(new Set())
  const removedVideoFilesRef = useRef<Set<string>>(new Set())
  const [qrCopyState, setQrCopyState] = useState<'' | 'copied' | 'failed'>('')
  const [qrNow, setQrNow] = useState(() => Date.now())
  const qrExpired = !!qrLink && isQrExpired(qrLink.expiresAt, qrNow)
  const pendingSlot = useRef<bookcarsTypes.InspectionPhotoSlot | null>(null)
  const slotInput = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<bookcarsTypes.SettlementPreview>()
  const [previewLines, setPreviewLines] = useState<{ kind: bookcarsTypes.ContractChargeType; amount: string; include: boolean; inputs?: bookcarsTypes.SettlementPreviewLine['inputs'] }[]>([])
  const [deposit, setDeposit] = useState({ method: '', note: '' })
  // GH-06 — reason for closing with an outstanding balance (the
  // backend's closeWithBalanceReason; F-04 shows it on the completed
  // banner). Empty means "no reason".
  const [closeWithBalanceReason, setCloseWithBalanceReason] = useState('')
  // R13-LIFE-07 — explicit deposit disposition: 'none' by default
  // (no disposition is sent); the operator chooses returned-outside-
  // system or waived with a reason when completing without a
  // settlement. A disposition never rides with a settlement.
  const [depositDisposition, setDepositDisposition] = useState({ kind: '', reason: '' })
  // Early return overpayment: backend blocks complete until refund/
  // credit/keep + reason recorded; UI must offer it (was dead-end 409).
  const [overpaidDisposition, setOverpaidDisposition] = useState({ action: '', reason: '' })
  const dispositionLabelId = useId()

  const photoInput = useRef<HTMLInputElement>(null)
  const signatureInput = useRef<HTMLInputElement>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [i, c, s, proof, media, report] = await Promise.all([
        ContractOperationService.list(bookingId, supplierId),
        ContractOperationService.listCharges(bookingId, supplierId),
        ContractOperationService.listSnapshots(bookingId, supplierId),
        ContractOperationService.getInspectionProof(bookingId, supplierId).catch(() => undefined),
        // Phone proof is loaded on every refresh, not only while a QR
        // panel is open: a filmed video must still be here (with its
        // Watch button) after F5. Failure only hides the list.
        ContractOperationService.listPendingInspectionMedia(bookingId, supplierId).catch(() => []),
        ContractOperationService.damageReport(bookingId, supplierId).catch(() => undefined),
      ])
      setDamageReport(report)
      setPhoneMedia(media)
      // Refill the next leg's form from staged (unattached) media.
      const nextLeg = !i.some((x) => x.type === bookcarsTypes.InspectionType.Handover)
        ? bookcarsTypes.InspectionType.Handover
        : !i.some((x) => x.type === bookcarsTypes.InspectionType.Return)
          ? bookcarsTypes.InspectionType.Return
          : undefined
      if (nextLeg) {
        const staged = media.filter((item) => item.type === nextLeg && !item.attached)
        if (staged.length) {
          setSlotPhotos((current) => mergePhoneMedia({
            slotPhotos: current as Record<string, string | undefined>,
            manualSlots: manualSlotsRef.current,
            videoFiles: [],
            removedVideoFiles: removedVideoFilesRef.current,
            media: staged,
          }).slotPhotos as Partial<Record<bookcarsTypes.InspectionPhotoSlot, string>>)
          setVideoFiles((current) => mergePhoneMedia({
            slotPhotos: {},
            manualSlots: manualSlotsRef.current,
            videoFiles: current,
            removedVideoFiles: removedVideoFilesRef.current,
            media: staged,
          }).videoFiles)
        }
      }
      if (proof) {
        setProofState(proof)
        setProofChoice(proof.contractMode || '')
        setProofReason(proof.source === 'contract' ? (proof.noneReason || '') : '')
      }
      setInspections(i)
      // 25 Dec 2026 — prefill odometer + fuel from the latest known
      // data instead of a blank form: the return leg starts from the
      // handover readings (equal odometer is valid), the handover leg
      // from the car's last reading / current odometer. Editable; a
      // reload never overwrites typed values.
      if (!readingsTouchedRef.current) {
        const handover = [...i].reverse().find((x) => x.type === bookcarsTypes.InspectionType.Handover)
        const hasReturnInsp = i.some((x) => x.type === bookcarsTypes.InspectionType.Return)
        let prefill: { odometer?: number, fuelLevel?: number, source: string, date?: Date | string } | undefined
        if (handover && !hasReturnInsp) {
          prefill = { odometer: handover.odometer, fuelLevel: handover.fuelLevel, source: strings.PREFILL_FROM_HANDOVER, date: handover.occurredAt }
        } else if (!handover) {
          const lastOdo = carLastReading?.odometer
          const carOdo = carOdometerKm
          const odometer = lastOdo != null && carOdo != null ? Math.max(lastOdo, carOdo) : (lastOdo ?? carOdo)
          if (odometer != null || carLastReading?.fuelLevel != null) {
            prefill = {
              odometer,
              fuelLevel: carLastReading?.fuelLevel,
              source: carLastReading?.occurredAt ? strings.PREFILL_FROM_LAST_READING : strings.PREFILL_FROM_CAR,
              date: carLastReading?.occurredAt,
            }
          }
        }
        if (prefill && (prefill.odometer != null || prefill.fuelLevel != null)) {
          const { odometer: preOdo, fuelLevel: preFuel, source, date } = prefill
          setForm((current) => ({
            ...current,
            odometer: current.odometer === '' && preOdo != null ? String(preOdo) : current.odometer,
            fuelLevel: current.fuelLevel === '' && preFuel != null ? String(preFuel) : current.fuelLevel,
          }))
          setPrefillHint(strings.PREFILL_HINT.replace('{source}', source).replace('{date}', date ? formatDateTime(date) : '—'))
        }
      }
      setCharges(c)
      setSnapshots(s)
      const hasReturn = i.some((inspection) => inspection.type === bookcarsTypes.InspectionType.Return)
      const hasHandover = i.some((inspection) => inspection.type === bookcarsTypes.InspectionType.Handover)
      // F-04 — the inspection-derived lifecycle must never overwrite a
      // terminal lifecycle: a completed (or cancelled) contract keeps
      // its API lifecycle, so COMPLETED_NOTE renders and COMPLETE stays
      // hidden. The useEffect sets the prop lifecycle first, then
      // reload() runs — without this guard the async overwrite wins.
      if (lifecycle !== bookcarsTypes.ContractLifecycle.Completed && lifecycle !== bookcarsTypes.ContractLifecycle.Cancelled) {
        if (hasReturn) {
          setCurrentLifecycle(bookcarsTypes.ContractLifecycle.ReturnReview)
        } else if (hasHandover) {
          setCurrentLifecycle(bookcarsTypes.ContractLifecycle.Active)
        }
      }
    } catch (err) {
      setError(localizedContractError(err))
    } finally {
      setLoading(false)
    }
  }, [bookingId, supplierId, lifecycle, carOdometerKm, carLastReading])

  useEffect(() => {
    setCurrentLifecycle(lifecycle)
    reload()
  }, [reload, lifecycle])

  // Wave D — show the stored inspection signature inline on the
  // booking detail (blob URL through the authenticated file route);
  // a failed fetch just leaves the open-file button.
  useEffect(() => {
    let cancelled = false
    const files = inspections.map((x) => x.signatureFile).filter((f): f is string => !!f && !/\.pdf$/i.test(f))
    // R16 P3-8 — revoke cached thumbnails whose file is no longer
    // referenced by any inspection (replaced/deleted signature).
    const wanted = new Set(files)
    for (const [file, url] of Object.entries(signatureThumbsRef.current)) {
      if (!wanted.has(file)) {
        URL.revokeObjectURL(url)
        delete signatureThumbsRef.current[file]
      }
    }
    setSignatureThumbs({ ...signatureThumbsRef.current })
    files.forEach((file) => {
      if (signatureThumbsRef.current[file]) {
        return
      }
      ContractOperationService.fetchFileUrl(bookingId, file, supplierId)
        .then((url) => {
          if (cancelled || signatureThumbsRef.current[file]) {
            // Unmounted, or a duplicate fetch won: never leak the URL.
            URL.revokeObjectURL(url)
            return
          }
          signatureThumbsRef.current = { ...signatureThumbsRef.current, [file]: url }
          setSignatureThumbs(signatureThumbsRef.current)
        })
        .catch(() => undefined)
    })
    return () => {
      cancelled = true
    }
  }, [inspections, bookingId, supplierId])

  // R16 P3-8 — revoke every cached thumbnail URL on unmount.
  useEffect(() => () => {
    Object.values(signatureThumbsRef.current).forEach((url) => URL.revokeObjectURL(url))
    signatureThumbsRef.current = {}
  }, [])

  const openBlob = async (loader: () => Promise<string>) => {
    try {
      const url = await loader()
      window.open(url, '_blank', 'noopener')
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (err) {
      setError(localizedContractError(err))
    }
  }

  const openPhoto = (filename: string) => openBlob(() => ContractOperationService.fetchFileUrl(bookingId, filename, supplierId))

  const toggleWatch = async (file: string) => {
    if (watchVideo?.file === file) {
      URL.revokeObjectURL(watchVideo.url)
      setWatchVideo(undefined)
      return
    }
    setWatchLoading(file)
    setError('')
    try {
      const url = await ContractOperationService.fetchFileUrl(bookingId, file, supplierId)
      setWatchVideo((current) => {
        if (current) URL.revokeObjectURL(current.url)
        return { file, url }
      })
    } catch (err) {
      setError(localizedContractError(err))
    } finally {
      setWatchLoading('')
    }
  }

  // Delete a not-yet-saved video: awaited, so a server refusal keeps
  // the row (and says why) instead of silently reappearing later.
  const deletePendingVideo = async (file: string) => {
    setBusy(true)
    setError('')
    try {
      await ContractOperationService.deleteFile(bookingId, file, supplierId)
      removedVideoFilesRef.current.add(file)
      setVideoFiles((current) => current.filter((f) => f !== file))
      setPhoneMedia((current) => current.filter((m) => m.file !== file))
      if (watchVideo?.file === file) {
        URL.revokeObjectURL(watchVideo.url)
        setWatchVideo(undefined)
      }
      setConfirmDeleteFile('')
    } catch (err) {
      setError(localizedContractError(err))
    } finally {
      setBusy(false)
    }
  }

  const mediaMeta = (file: string): string => {
    const item = phoneMedia.find((m) => m.file === file)
    if (!item) return ''
    const parts: string[] = []
    if (item.createdAt) parts.push(formatDateTime(item.createdAt))
    if (item.sizeBytes) parts.push(item.sizeBytes >= 1024 * 1024 ? `${(item.sizeBytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB`)
    if (item.source === 'qr') parts.push(strings.VIDEO_FROM_QR)
    return parts.join(' - ')
  }

  const renderVideo = (file: string, deletable: boolean) => (
    <span key={file} style={{ display: 'inline-flex', flexDirection: 'column', gap: 4, maxWidth: '100%' }}>
      <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button size="small" variant="outlined" sx={{ minHeight: 44 }} disabled={busy || watchLoading === file} title={file} onClick={() => void toggleWatch(file)}>
          {watchLoading === file ? strings.VIDEO_LOADING : watchVideo?.file === file ? strings.VIDEO_HIDE : strings.WATCH_VIDEO}
        </Button>
        {mediaMeta(file) && <Typography variant="caption" color="text.secondary">{mediaMeta(file)}</Typography>}
        {deletable && confirmDeleteFile !== file && (
          <Button size="small" sx={{ minHeight: 44 }} disabled={busy} onClick={() => setConfirmDeleteFile(file)}>{commonStrings.DELETE}</Button>
        )}
        {deletable && confirmDeleteFile === file && (
          <>
            <Typography variant="caption">{strings.VIDEO_DELETE_CONFIRM}</Typography>
            <Button size="small" color="error" variant="contained" sx={{ minHeight: 44 }} disabled={busy} onClick={() => void deletePendingVideo(file)}>{commonStrings.DELETE}</Button>
            <Button size="small" sx={{ minHeight: 44 }} disabled={busy} onClick={() => setConfirmDeleteFile('')}>{strings.CANCEL}</Button>
          </>
        )}
      </span>
      {watchVideo?.file === file && (
        // eslint-disable-next-line jsx-a11y/media-has-caption
        <video src={watchVideo.url} controls playsInline preload="metadata" style={{ width: '100%', maxWidth: 520, borderRadius: 8, background: '#000' }} />
      )}
    </span>
  )

  useEffect(() => {
    if (!qrLink) return undefined
    setQrNow(Date.now())
    const tick = setInterval(() => setQrNow(Date.now()), 30000)
    return () => clearInterval(tick)
  }, [qrLink])

  useEffect(() => {
    if (!qrLink || qrExpired) return undefined
    let cancelled = false
    const poll = async () => {
      try {
        const allMedia = await ContractOperationService.listPendingInspectionMedia(bookingId, supplierId)
        if (cancelled) return
        // Only this QR's leg: pending sortie media must never fill the
        // retour form (or inflate its received count), and vice versa.
        const media = allMedia.filter((item) => item.type === qrLink.type && !item.attached)
        setPhoneMedia(allMedia)
        // Merge, never overwrite: manual slots and removed videos
        // survive every poll (utils/qrPhoneMedia).
        setSlotPhotos((current) => mergePhoneMedia({
          slotPhotos: current as Record<string, string | undefined>,
          manualSlots: manualSlotsRef.current,
          videoFiles: [],
          removedVideoFiles: removedVideoFilesRef.current,
          media,
        }).slotPhotos as Partial<Record<bookcarsTypes.InspectionPhotoSlot, string>>)
        setVideoFiles((current) => mergePhoneMedia({
          slotPhotos: {},
          manualSlots: manualSlotsRef.current,
          videoFiles: current,
          removedVideoFiles: removedVideoFilesRef.current,
          media,
        }).videoFiles)
      } catch { /* keep polling quietly */ }
    }
    void poll()
    const timer = setInterval(poll, 5000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [qrLink, qrExpired, bookingId, supplierId])

  const issueQr = async (type: 'handover' | 'return') => {
    setError('')
    try {
      setQrCopyState('')
      setQrLink(await ContractOperationService.issueInspectionUploadLink(bookingId, type, supplierId))
    } catch (err) {
      setError(localizedContractError(err))
    }
  }

  const upload = async (file: File, kind: 'photo' | 'signature' | 'video'): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      // R16 P2-8 — the signature binds to the inspection it will be
      // submitted with: return once a handover exists, else handover.
      const hasHandover = inspections.some((x) => x.type === bookcarsTypes.InspectionType.Handover)
      const hasReturn = inspections.some((x) => x.type === bookcarsTypes.InspectionType.Return)
      const inspectionType = hasHandover && !hasReturn ? 'return' : 'handover'
      const uploaded = await ContractOperationService.uploadFile(bookingId, file, kind, supplierId, kind === 'signature' ? inspectionType : undefined)
      if (uploaded.kind === 'signature') {
        // Replacing a pending signature deletes the orphaned upload.
        if (signatureFile && signatureFile !== uploaded.filename) {
          ContractOperationService.deleteFile(bookingId, signatureFile, supplierId).catch(() => undefined)
        }
        setSignatureFile(uploaded.filename)
      } else if (kind === 'video') {
        removedVideoFilesRef.current.delete(uploaded.filename)
        setVideoFiles((current) => [...new Set([...current, uploaded.filename])])
      } else if (pendingSlot.current) {
        const slot = pendingSlot.current
        pendingSlot.current = null
        manualSlotsRef.current.add(slot)
        setSlotPhotos((current) => ({ ...current, [slot]: uploaded.filename }))
      } else {
        setPhotoFiles((current) => [...current, uploaded.filename])
      }
      return true
    } catch (err) {
      setError(localizedContractError(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  const onPickSlot = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) {
      await upload(file, 'photo')
    }
  }

  const onPick = async (event: React.ChangeEvent<HTMLInputElement>, kind: 'photo' | 'signature' | 'video') => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) {
      await upload(file, kind)
    }
  }

  // Inspection proof mode derivation: explicit mode is enforced
  // exactly; the legacy default keeps photo-required/video-optional.
  // Default (nothing set anywhere) is video only - user ruling
  // 24 Dec 2026. An explicitly set agency/contract mode wins.
  const proofMode = proofState?.mode || bookcarsTypes.InspectionProofMode.VideoOnly
  const proofExplicit = !!proofState?.explicit
  const proofNone = proofExplicit && proofMode === bookcarsTypes.InspectionProofMode.None
  // Opfix26 B - one visibility rule per mode: video-only shows no
  // guided-photos progress and a video QR label, photos-only offers
  // no video, none offers neither.
  const proofUi = proofUiVisibility(proofMode, proofExplicit)
  const proofNeedsPhotos = proofUi.photoUpload
  const proofNeedsVideo = proofUi.videoUpload
  const qrLabel = (leg: 'handover' | 'return'): string => {
    if (proofUi.qrKind === 'video') return leg === 'handover' ? strings.QR_HANDOVER_VIDEO : strings.QR_RETURN_VIDEO
    if (proofUi.qrKind === 'photos') return leg === 'handover' ? strings.QR_HANDOVER_PHOTOS : strings.QR_RETURN_PHOTOS
    return leg === 'handover' ? strings.QR_HANDOVER : strings.QR_RETURN
  }
  const proofModeLabel = (mode: bookcarsTypes.InspectionProofMode) => ({
    [bookcarsTypes.InspectionProofMode.PhotosAndVideo]: strings.PROOF_PHOTOS_VIDEO,
    [bookcarsTypes.InspectionProofMode.VideoOnly]: strings.PROOF_VIDEO_ONLY,
    [bookcarsTypes.InspectionProofMode.PhotosOnly]: strings.PROOF_PHOTOS_ONLY,
    [bookcarsTypes.InspectionProofMode.None]: strings.PROOF_NONE,
  }[mode])
  const proofError = (): string => {
    if (proofNone && !proofState?.noneReason) return strings.PROOF_NONE_REASON_REQUIRED
    if (!proofExplicit) {
      // Video default, grandfathered: photos already taken under the
      // old rule still count; only no proof at all blocks, naming video.
      const hasPhoto = photoFiles.length > 0 || Object.values(slotPhotos).some(Boolean)
        || phoneMedia.some((m) => !m.attached && m.kind === 'photo')
      const hasVideo = videoFiles.length > 0
        || phoneMedia.some((m) => !m.attached && m.kind === 'video')
      return hasVideo || hasPhoto ? '' : strings.VIDEO_REQUIRED
    }
    if (proofNeedsPhotos && photoFiles.length === 0 && !Object.values(slotPhotos).some(Boolean)) return strings.PHOTO_REQUIRED
    if (proofNeedsVideo && videoFiles.length === 0) return strings.VIDEO_REQUIRED
    return ''
  }
  const saveProof = async () => {
    if (proofChoice === bookcarsTypes.InspectionProofMode.None && proofReason.trim().length < 3) {
      setError(strings.PROOF_NONE_REASON_REQUIRED)
      return
    }
    setBusy(true)
    setError('')
    try {
      const state = await ContractOperationService.updateInspectionProof(
        bookingId,
        (proofChoice || null) as bookcarsTypes.InspectionProofMode | null,
        proofChoice === bookcarsTypes.InspectionProofMode.None ? proofReason.trim() : undefined,
        supplierId,
      )
      setProofState(state)
      setProofChoice(state.contractMode || '')
      setSuccess(strings.PROOF_SAVED)
      if (state.explicit && state.mode === bookcarsTypes.InspectionProofMode.None) setQrLink(undefined)
    } catch (err) {
      setError(localizedContractError(err))
    } finally {
      setBusy(false)
    }
  }

  const inspection = async (type: 'handover' | 'return') => {
    // GA5: a handover with no readings is not proof of the car's state -
    // odometer + fuel are required before the car leaves (the backend
    // enforces the same rule; the return leg keeps its own form).
    if (type === 'handover' && (form.odometer.trim() === '' || form.fuelLevel.trim() === '')) {
      setError(strings.HANDOVER_READINGS_REQUIRED)
      throw new Error(strings.HANDOVER_READINGS_REQUIRED)
    }
    // Inspection proof mode: photos/video/none per the effective mode
    // (backend enforces the same; this keeps the manager from hitting
    // a bare error). The return leg also needs its odometer reading.
    const missingProof = proofError()
    if (missingProof) {
      setError(missingProof)
      throw new Error(missingProof)
    }
    if (type === 'return' && (form.odometer.trim() === '' || form.fuelLevel.trim() === '')) {
      setError(strings.RETURN_FUEL_REQUIRED)
      throw new Error(strings.RETURN_FUEL_REQUIRED)
    }
    // E2E-A: readings in range before submit (fuel 150% / negative
    // odometer only showed a red field and still submitted).
    if (!inspectionReadingsValid(form.odometer, form.fuelLevel)) {
      setError(strings.HANDOVER_READINGS_REQUIRED)
      throw new Error(strings.HANDOVER_READINGS_REQUIRED)
    }
    setBusy(true)
    setError('')
    try {
      const payload: bookcarsTypes.CreateContractInspectionPayload = {
        occurredAt: form.occurredAt ? new Date(form.occurredAt).toISOString() : new Date().toISOString(),
        photoFiles,
        checklist,
        photos: PHOTO_SLOTS.filter((slot) => slotPhotos[slot]).map((slot) => ({ slot, file: slotPhotos[slot]! })),
        videoFiles: videoFiles.length ? videoFiles : undefined,
        signatureFile: signatureFile || undefined,
        odometer: form.odometer ? Number(form.odometer) : undefined,
        fuelLevel: form.fuelLevel ? Number(form.fuelLevel) : undefined,
        condition: form.condition,
        damageNote: form.damageNote,
        damageZones: damageZones.length ? damageZones : undefined,
      }
      const result = await ContractOperationService.createInspection(bookingId, type, payload, supplierId)
      setCurrentLifecycle(result.booking.lifecycle)
      if (result.booking.lifecycle) {
        onLifecycleChange?.(result.booking.lifecycle)
      }
      setForm({ odometer: '', fuelLevel: '', condition: '', damageNote: '', occurredAt: '' })
      readingsTouchedRef.current = false
      setPrefillHint('')
      setPhotoFiles([])
      setSlotPhotos({})
      setVideoFiles([])
      manualSlotsRef.current.clear()
      removedVideoFilesRef.current.clear()
      setQrLink(undefined)
      setPhoneMedia([])
      setChecklist({})
      setDamageZones([])
      setSignatureFile('')
      setShowSignaturePad(false)
      await reload()
    } catch (err) {
      setError(localizedContractError(err))
      throw err
    } finally {
      setBusy(false)
    }
  }

  const createCharge = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      // Same key across retries of this form entry; rotated on success
      // so the next, genuinely new charge is never swallowed as replay.
      if (!chargeKeyRef.current) chargeKeyRef.current = `charge-${globalThis.crypto.randomUUID()}`
      // Charge currency is locked to the booking currency: totals
      // sum charge amounts as booking-currency money, so a free
      // MAD/EUR/USD choice silently mixes currencies.
      await ContractOperationService.createCharge(bookingId, { ...chargeForm, amount: Number(chargeForm.amount), currency: money?.currency || env.CURRENCY, idempotencyKey: chargeKeyRef.current }, supplierId)
      chargeKeyRef.current = ''
      setSuccess(strings.SUCCESS_CHARGES_CREATED)
      setChargeForm({ ...chargeForm, amount: '', reason: '' })
      await reload()
    } catch (err) {
      setError(localizedContractError(err))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const decide = async (charge: bookcarsTypes.ContractCharge, decision: bookcarsTypes.ApprovalDecision, reason?: string) => {
    setBusy(true)
    setError('')
    try {
      await ContractOperationService.decideCharge(bookingId, charge._id!, decision, reason || undefined, supplierId)
      await reload()
    } catch (err) {
      setError(localizedContractError(err))
      throw err
    } finally {
      setBusy(false)
    }
  }

  // GA-PAR-14: withStamp requests the agency stamp in the generated PDF
  // (a stamp-less agency renders a valid PDF without a stamp).
  const makeSnapshot = async (withStamp = false) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const s = await ContractOperationService.createSnapshot(bookingId, supplierId, withStamp)
      setSnapshot(s)
      await reload()
    } catch (err) {
      setError(localizedContractError(err))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  // GA-PAR-23: opens the wa.me deep link in a new tab (no backend call).
  const openWhatsApp = (url: string | null) => {
    if (url) {
      window.open(url, '_blank', 'noopener')
    }
  }

  const downloadSnapshot = async () => {
    if (snapshot) {
      await openBlob(() => ContractOperationService.fetchSnapshotUrl(bookingId, snapshot.pdfFile, supplierId))
    }
  }

  const loadPreview = async () => {
    setBusy(true)
    setError('')
    try {
      const result = await ContractOperationService.settlementPreview(bookingId, supplierId)
      // One key per preview: a retry after a partial failure replays
      // the lines already created instead of duplicating them.
      settlementKeyRef.current = `settlement-${globalThis.crypto.randomUUID()}`
      setPreview(result)
      setPreviewLines(result.lines.map((line) => ({ kind: line.kind, amount: String(line.amount), include: true, inputs: line.inputs })))
    } catch (err) {
      setError(localizedContractError(err))
    } finally {
      setBusy(false)
    }
  }

  const confirmSettlement = async () => {
    if (!preview || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      if (!settlementKeyRef.current) settlementKeyRef.current = `settlement-${globalThis.crypto.randomUUID()}`
      for (const line of previewLines.filter((l) => l.include)) {
        // Persisting a proposed line = the existing createCharge flow;
        // dropped lines are simply never created. No netting against
        // the deposit happens here or anywhere else. The per-line key
        // makes a partial-failure retry replay, not duplicate.
        await ContractOperationService.createCharge(bookingId, { type: line.kind, amount: Number(line.amount), currency: preview.currency, reason: previewLineLabel(line), idempotencyKey: `${settlementKeyRef.current}:${line.kind}` }, supplierId)
      }
      settlementKeyRef.current = ''
      setPreview(undefined)
      setPreviewLines([])
      await reload()
    } catch (err) {
      setError(localizedContractError(err))
      await reload().catch(() => undefined)
      throw err
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const complete = async () => {
    // GH-06 — the reason must be 1–1000 chars when given (the same
    // validation as the backend's closeWithBalanceReason gate); empty
    // means no reason, which the backend only rejects when a balance
    // actually remains.
    const closeReason = closeWithBalanceReason.trim()
    if (closeReason.length > 1000) {
      setError(strings.CLOSE_BALANCE_REASON_INVALID)
      throw new Error(strings.CLOSE_BALANCE_REASON_INVALID)
    }
    // Money unknown (row failed to load / not found): never complete
    // blind — paid/held/collect figures would be false zeros and the
    // deposit settlement would be skipped entirely.
    if (!money) {
      setError(strings.MONEY_UNKNOWN)
      throw new Error(strings.MONEY_UNKNOWN)
    }
    setBusy(true)
    setError('')
    try {
      // Automatic deposit: held comes from the ledger (money row),
      // kept/returned from the reservation money model — the operator
      // never types them. A disposition (returned outside / waived)
      // replaces the settlement instead of riding with it.
      const approvedForComplete = charges.filter((x) => x.status === bookcarsTypes.ApprovalDecision.Approved).reduce((sum, x) => sum + Number(x.amount || 0), 0)
      const actualRentForComplete = earlyReturn ? earlyReturn.adjustedRentalTotal : Math.max(0, (money?.contractTotal ?? 0) - approvedForComplete)
      const heldAuto = Number(depositAmount ?? money?.depositHeld ?? 0)
      const model = reservationMoney(actualRentForComplete, approvedForComplete, money?.paidRent ?? 0, money?.chargeCash ?? 0, heldAuto)
      const dispositionChosen = !!depositDisposition.kind.trim()
      const settlement: bookcarsTypes.DepositSettlement | undefined = heldAuto > 0 && !dispositionChosen ? {
        heldAmount: heldAuto,
        keptAmount: model.keptAuto,
        returnedAmount: model.returnedAuto,
        method: deposit.method || undefined,
        note: deposit.note || undefined,
      } : undefined
      if (money && model.collectMore > 0 && !closeReason) {
        setError(strings.BLOCKER_COLLECT)
        throw new Error(strings.BLOCKER_COLLECT)
      }
      if (money && model.overpaid > 0 && !overpaidDisposition.action.trim()) {
        setError(strings.OVERPAID_REQUIRED_ERROR)
        throw new Error(strings.OVERPAID_REQUIRED_ERROR)
      }
      // R13-LIFE-07 — a disposition is only valid without a
      // settlement, with a reason of 3 to 1000 characters.
      const dispositionKind = depositDisposition.kind.trim()
      if (dispositionKind && (depositDisposition.reason.trim().length < 3 || depositDisposition.reason.trim().length > 1000)) {
        setError(strings.DEPOSIT_DISPOSITION_REASON_INVALID)
        throw new Error(strings.DEPOSIT_DISPOSITION_REASON_INVALID)
      }
      const disposition = dispositionKind ? { kind: dispositionKind, reason: depositDisposition.reason.trim() } : undefined
      const overpaidAction = overpaidDisposition.action.trim()
      if (overpaidAction && (overpaidDisposition.reason.trim().length < 3 || overpaidDisposition.reason.trim().length > 1000)) {
        setError(strings.OVERPAID_REASON_INVALID)
        throw new Error(strings.OVERPAID_REASON_INVALID)
      }
      const overpaid = overpaidAction ? { action: overpaidAction, reason: overpaidDisposition.reason.trim() } : undefined
      await ContractOperationService.complete(bookingId, supplierId, settlement, closeReason || undefined, disposition, overpaid)
      setCloseWithBalanceReason('')
      onCompleted()
    } catch (err) {
      setError(localizedContractError(err))
      throw err
    } finally {
      setBusy(false)
    }
  }

  const handoverInsp = inspections.filter((x) => x.type === bookcarsTypes.InspectionType.Handover).slice(-1)[0]
  const returnInsp = inspections.filter((x) => x.type === bookcarsTypes.InspectionType.Return).slice(-1)[0]
  const hasPendingCharge = charges.some((x) => x.status === bookcarsTypes.ApprovalDecision.Pending)
  // Final-verify 23 Dec: Snapshot/Complete were offered in states the
  // backend always refuses (snapshot needs handover + return + no
  // pending charge; complete needs charge decisions + a snapshot).
  // Disable with the reason instead of a dead button -> 409 toast.
  const snapshotReady = !!handoverInsp && !!returnInsp && !hasPendingCharge
  const completeBlockedReason = currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview && hasPendingCharge
    ? strings.COMPLETE_BLOCKED_PENDING
    : currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview && snapshots.length === 0
      ? strings.COMPLETE_BLOCKED_SNAPSHOT
      : currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview && !money
        ? strings.MONEY_UNKNOWN
        : ''

  const approvedTotal = charges.filter((x) => x.status === bookcarsTypes.ApprovalDecision.Approved).reduce((sum, x) => sum + Number(x.amount || 0), 0)
  const rejectedTotal = charges.filter((x) => x.status === bookcarsTypes.ApprovalDecision.Rejected).reduce((sum, x) => sum + Number(x.amount || 0), 0)
  const pendingTotal = charges.filter((x) => x.status === bookcarsTypes.ApprovalDecision.Pending).reduce((sum, x) => sum + Number(x.amount || 0), 0)
  // money.contractTotal already = actual rent + approved charges
  // (receivable row), so actual rent is derived, never added twice.
  const actualRent = earlyReturn ? earlyReturn.adjustedRentalTotal : Math.max(0, (money?.contractTotal ?? 0) - approvedTotal)
  const heldAuto = Number(depositAmount ?? money?.depositHeld ?? 0)
  const plannedDeposit = Number(plannedDepositAmount || 0)
  const depositState = depositCollectionState(plannedDepositAmount, heldAuto, depositDispositionKind)
  const moneyModel = () => reservationMoney(actualRent, approvedTotal, money?.paidRent ?? 0, money?.chargeCash ?? 0, heldAuto)
  const model = moneyModel()
  const cur = money?.currency || env.CURRENCY
  // Money unknown is not money zero: when the money row could not be
  // read, due/paid/deposit figures are unknown (never 0.00, never
  // "no deposit") and completing is disabled until it loads.
  const moneyKnown = !!money
  const paidRent = money?.paidRent ?? 0
  const chargeCash = money?.chargeCash ?? 0
  const paidTotal = Math.round((paidRent + chargeCash) * 100) / 100
  const paidLabel = chargeCash > 0
    ? `${strings.MONEY_PAID}: ${formatAmount(paidTotal, cur)} (${strings.MONEY_PAID_RENT} ${formatAmount(paidRent, cur)} + ${strings.MONEY_PAID_CHARGES_CASH} ${formatAmount(chargeCash, cur)})`
    : `${strings.MONEY_PAID}: ${formatAmount(paidTotal, cur)}`
  const blockers: string[] = currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview ? [
    ...(hasPendingCharge ? [strings.BLOCKER_PENDING] : []),
    ...(snapshots.length === 0 ? [strings.BLOCKER_SNAPSHOT] : []),
    ...(!moneyKnown ? [strings.MONEY_UNKNOWN] : []),
    ...(money && model.collectMore > 0 && !closeWithBalanceReason.trim() ? [`${strings.BLOCKER_COLLECT} (${formatAmount(model.collectMore, cur)})`] : []),
    ...(money && model.overpaid > 0 && !overpaidDisposition.action ? [`${strings.BLOCKER_OVERPAID} (${formatAmount(model.overpaid, cur)})`] : []),
  ] : []
  const nextAction = currentLifecycle === bookcarsTypes.ContractLifecycle.Completed ? strings.STEP_DONE
    : currentLifecycle === bookcarsTypes.ContractLifecycle.Active ? strings.STEP_RETURN_NEXT
      : currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview
        ? (hasPendingCharge ? strings.BLOCKER_PENDING : strings.STEP_COMPLETE_NEXT)
        : strings.STEP_HANDOVER_NEXT

  // GA-PAR-23: wa.me deep link for the contract send. Null when the client
  // has no usable stored phone (the button then renders disabled with the
  // WA_NO_PHONE tooltip). Same view-level gating as Snapshot/Download: no
  // extra permission — anyone who can open this booking detail can use it.
  const waUrl = whatsApp ? contractWhatsAppUrl({
    phone: whatsApp.phone,
    template: clientTemplate(strings, 'WA_CONTRACT_MESSAGE', whatsApp.clientLanguage),
    clientName: whatsApp.clientName,
    reference: whatsApp.reference,
    carLabel: whatsApp.carLabel,
    fromText: formatDateForLanguage(whatsApp.from, whatsApp.clientLanguage),
    toText: formatDateForLanguage(whatsApp.to, whatsApp.clientLanguage),
    agencyName: whatsApp.agencyName,
  }) : null

  // R15 — shared confirmation for handover/return, charge decisions,
  // creating settlement charges and completing the contract.
  const ask = (request: ConfirmActionRequest, successMessage: string) => {
    setConfirmSuccess(successMessage)
    setConfirmRequest(request)
  }
  // Eye batch 24 Dec: issuing the other leg's QR kills the link
  // already in the client's hand (nonce rotation) - warn first.
  const requestQr = (type: 'handover' | 'return') => {
    if (qrLink && qrLegSwitchNeedsWarning(qrLink.type, type)) {
      const current = inspectionTypeLabel(qrLink.type)
      const next = inspectionTypeLabel(type as bookcarsTypes.InspectionType)
      ask({
        title: strings.QR_LEG_SWITCH_TITLE,
        body: strings.QR_LEG_SWITCH_WARNING.replaceAll('{current}', current).replaceAll('{next}', next),
        confirmLabel: strings.QR_LEG_SWITCH_CONFIRM.replaceAll('{current}', current).replaceAll('{next}', next),
        danger: true,
        onConfirm: async () => { await issueQr(type) },
      }, strings.QR_ISSUED)
      return
    }
    void issueQr(type)
  }
  const copyQrLink = async () => {
    if (!qrLink?.url || qrExpired) return
    try {
      await navigator.clipboard.writeText(qrLink.url)
      setQrCopyState('copied')
    } catch {
      setQrCopyState('failed')
    }
  }
  const askInspection = (type: 'handover' | 'return') => {
    // Pre-validate before opening confirm: empty readings/photo must
    // say so in words, never open a dialog showing dashes then fail.
    if (form.odometer.trim() === '' || form.fuelLevel.trim() === '') {
      setError(type === 'handover' ? strings.HANDOVER_READINGS_REQUIRED : strings.RETURN_FUEL_REQUIRED)
      return
    }
    const missingProof = proofError()
    if (missingProof) {
      setError(missingProof)
      return
    }
    ask({
    title: type === 'handover' ? strings.HANDOVER : strings.RETURN,
    body: (type === 'handover' ? strings.CONFIRM_HANDOVER_BODY : strings.CONFIRM_RETURN_BODY)
      .replace('{odometer}', form.odometer || '—').replace('{fuel}', form.fuelLevel || '—') + (form.occurredAt ? ` | ${formatDateTime(new Date(form.occurredAt).toISOString())}` : ''),
    confirmLabel: type === 'handover' ? strings.HANDOVER : strings.RETURN,
    onConfirm: async () => {
      await inspection(type)
      // inspection() reports its own errors in the card; a failure
      // leaves `error` set — rethrow so the dialog stays honest.
    },
    }, type === 'handover' ? strings.SUCCESS_HANDOVER : strings.SUCCESS_RETURN)
  }
  const askDecide = (charge: bookcarsTypes.ContractCharge, decision: bookcarsTypes.ApprovalDecision) => ask({
    title: decision === bookcarsTypes.ApprovalDecision.Approved ? strings.APPROVE : strings.REJECT,
    body: `${isOwnCharge(charge) && decision === bookcarsTypes.ApprovalDecision.Approved ? `${strings.SELF_OWNER_CHARGE} ` : ''}${strings.CONFIRM_CHARGE_BODY}`
      .replace('{decision}', decision === bookcarsTypes.ApprovalDecision.Approved ? strings.APPROVE : strings.REJECT)
      .replace('{amount}', formatAmount(charge.amount, charge.currency)).replace(' {currency}', '')
      .replace('{reason}', charge.reason || '—'),
    confirmLabel: decision === bookcarsTypes.ApprovalDecision.Approved ? strings.APPROVE : strings.REJECT,
    danger: decision === bookcarsTypes.ApprovalDecision.Rejected,
    requireReason: decision === bookcarsTypes.ApprovalDecision.Rejected || isOwnCharge(charge) || charge.status === bookcarsTypes.ApprovalDecision.Rejected,
    onConfirm: async (reason) => { await decide(charge, decision, reason) },
  }, strings.SUCCESS_CHARGE)
  const askConfirmSettlement = () => {
    const selected = previewLines.filter((l) => l.include)
    ask({
      title: strings.CONFIRM_SETTLEMENT,
      body: strings.CONFIRM_CREATE_CHARGES_BODY
        .replace('{count}', String(selected.length))
        .replace('{amount}', formatAmount(selected.reduce((sum, l) => sum + Number(l.amount || 0), 0), preview?.currency || env.CURRENCY)).replace(' {currency}', ''),
      confirmLabel: strings.CONFIRM_SETTLEMENT,
      onConfirm: async () => { await confirmSettlement() },
    }, strings.SUCCESS_CHARGES_CREATED)
  }
  const askComplete = () => {
    if (!money) {
      setError(strings.MONEY_UNKNOWN)
      return
    }
    if (money && model.collectMore > 0 && !closeWithBalanceReason.trim()) {
      setError(strings.BLOCKER_COLLECT)
      return
    }
    if (money && model.overpaid > 0 && !overpaidDisposition.action) {
      setError(strings.OVERPAID_REQUIRED_ERROR)
      return
    }
    ask({
      title: strings.COMPLETE,
      body: strings.CONFIRM_COMPLETE_BODY
        .replace('{held}', formatAmount(heldAuto, cur)).replace('{kept}', formatAmount(model.keptAuto, cur))
        .replace('{returned}', formatAmount(model.returnedAuto, cur))
        + (model.collectMore > 0 ? ` ${strings.MONEY_COLLECT_MORE}: ${formatAmount(model.collectMore, cur)}.` : '')
        + (model.overpaid > 0 ? ` ${strings.MONEY_OVERPAID}: ${formatAmount(model.overpaid, cur)}.` : ''),
      confirmLabel: strings.COMPLETE,
      onConfirm: async () => { await complete() },
    }, strings.SUCCESS_COMPLETE)
  }

  return (
    <Card id="contract-operations" className="contract-operations" data-testid="contract-operations">
      <CardContent>
        <Typography variant="h6" component="h2">{strings.TITLE}</Typography>
        {error && <Alert severity="error">{error}</Alert>}
        {success && <Alert severity="success" onClose={() => setSuccess('')}>{success}</Alert>}
        {/* Not sticky: the page header + booking-next-bar already stick,
            and a top:8 bar slid underneath them while eating phone
            height. The sticky next action lives in that page bar. */}
        <Box data-testid="reservation-money-bar" sx={{ bgcolor: 'background.paper', border: '1px solid', borderColor: 'divider', borderRadius: 2, boxShadow: 2, p: 1.5, my: 1, '& .MuiChip-root': { height: 'auto', maxWidth: '100%' }, '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere', paddingTop: '6px', paddingBottom: '6px', fontVariantNumeric: 'tabular-nums' } }}>
          <Typography variant="subtitle1" component="p" sx={{ fontWeight: 700 }}>{`${strings.NEXT_ACTION}: ${nextAction}`}</Typography>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 1 }}>
            {moneyKnown ? (
              <>
                <Chip label={`${strings.MONEY_DUE}: ${formatAmount(model.totalDue, cur)}`} />
                <Chip label={paidLabel} />
              </>
            ) : (
              <Chip color="warning" label={strings.MONEY_UNKNOWN} />
            )}
            {moneyKnown && model.collectMore > 0 && <Chip color="error" label={`${strings.MONEY_COLLECT_MORE}: ${formatAmount(model.collectMore, cur)}`} />}
            {moneyKnown && model.overpaid > 0 && <Chip color="warning" label={`${strings.MONEY_OVERPAID}: ${formatAmount(model.overpaid, cur)}`} />}
            {!moneyKnown ? null : depositState === 'not-collected' ? (
              <Chip color="warning" label={strings.DEPOSIT_NOT_COLLECTED.replace('{planned}', formatAmount(plannedDeposit, cur))} />
            ) : depositState === 'waived' ? (
              <Chip label={strings.DEPOSIT_WAIVED_LABEL} />
            ) : depositState === 'returned-outside' ? (
              <Chip label={strings.DEPOSIT_RETURNED_OUTSIDE_LABEL} />
            ) : heldAuto > 0 ? (
              <>
                <Chip label={`${strings.DEPOSIT_HELD}: ${formatAmount(heldAuto, cur)}`} />
                {depositState === 'partial' && <Chip color="warning" label={strings.DEPOSIT_PARTIAL.replace('{held}', formatAmount(heldAuto, cur)).replace('{due}', formatAmount(plannedDeposit - heldAuto, cur))} />}
                <Chip label={`${strings.DEPOSIT_KEPT}: ${formatAmount(model.keptAuto, cur)}`} />
                <Chip label={`${strings.DEPOSIT_RETURNED}: ${formatAmount(model.returnedAuto, cur)}`} />
              </>
            ) : <Chip label={strings.MONEY_ZERO_DEPOSIT} />}
            {hasPendingCharge && <Chip color="warning" label={`${strings.PENDING}: ${formatAmount(pendingTotal, cur)}`} />}
          </Box>
          {blockers.length > 0 && (
            <Alert severity="warning" sx={{ mt: 1 }}>
              {`${strings.BLOCKERS}: ${blockers.join(' · ')}`}
            </Alert>
          )}
        </Box>
        <ConfirmActionDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} onSuccess={(m) => setSuccess(m)} successMessage={confirmSuccess} />
        {loading ? <Typography>{strings.LOADING}</Typography> : (
          <>
            {/* App-shape: inspections open only while an inspection is
                the next job (handover from Draft/Confirmed, return
                from Active); closed fold in every other state. */}
            <details open={currentLifecycle === bookcarsTypes.ContractLifecycle.Draft || currentLifecycle === bookcarsTypes.ContractLifecycle.Confirmed || currentLifecycle === bookcarsTypes.ContractLifecycle.Active ? true : undefined} style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{strings.INSPECTIONS}</summary>
            <HelpIcon text={`${strings.HELP_INSPECTIONS} ${helpStrings.BK_H22} ${helpStrings.BK_H23} ${helpStrings.BK_H24}`} />
            {!inspections.length && <Typography color="text.secondary">{strings.EMPTY_INSPECTIONS}</Typography>}
            {inspections.map((x) => (
              <div key={x._id} style={{ marginBottom: 4 }}>
                <Typography variant="body2">
                  {`${inspectionTypeLabel(x.type)} | ${formatDateTime(x.occurredAt)} | ${strings.ODOMETER}: ${x.odometer ?? '-'} | ${strings.FUEL}: ${x.fuelLevel ?? '-'}%`}
                  {isLowFuel(x.fuelLevel) && <Chip size="small" color="warning" label={strings.LOW_FUEL} style={{ marginInlineStart: 6 }} />}
                </Typography>
                {!!x.damageZones?.length && (
                  <Typography variant="body2" color="text.secondary">
                    {strings.DAMAGE_ZONES}: {x.damageZones.map((zone) => damageZoneLabel(zone)).join(' · ')}
                  </Typography>
                )}
                {(x.condition || x.damageNote) && (
                  <Typography variant="body2" color="text.secondary">
                    {`${x.condition ? `${strings.CONDITION}: ${x.condition}` : ''}${x.condition && x.damageNote ? ' | ' : ''}${x.damageNote ? `${strings.DAMAGE}: ${x.damageNote}` : ''}`}
                  </Typography>
                )}
                {x.checklist && CHECKLIST_ITEMS.filter((item) => x.checklist![item.key] !== undefined).map((item) => (
                  <Typography key={item.key} variant="body2" color="text.secondary">{`${item.label()}: ${x.checklist![item.key] ? strings.YES : strings.NO}`}</Typography>
                ))}
                {(x.photos || []).map((photo) => (
                  <Button key={`${photo.slot}-${photo.file}`} size="small" title={photo.file} onClick={() => openPhoto(photo.file)}>{`${slotLabel(photo.slot)} — ${formatDateTime(x.occurredAt)}`}</Button>
                ))}
                {(x.videoFiles || []).length > 0 && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    <Typography variant="caption">{strings.VIDEO_FILES}</Typography>
                    {(x.videoFiles || []).map((file) => renderVideo(file, false))}
                  </div>
                )}
                {(x.photoFiles?.length || x.signatureFile) && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {(x.photoFiles || []).map((file) => (
                      <Button key={file} size="small" title={file} onClick={() => openPhoto(file)}>{`${strings.PHOTO} — ${formatDateTime(x.occurredAt)}`}</Button>
                    ))}
                    {x.signatureFile && (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        {signatureThumbs[x.signatureFile] && (
                          <img src={signatureThumbs[x.signatureFile]} alt={strings.SIGNATURE} style={{ maxHeight: 56, maxWidth: 180, border: '1px solid #ccc', borderRadius: 4, background: '#fff' }} />
                        )}
                        <Button size="small" onClick={() => openPhoto(x.signatureFile!)}>{strings.SIGNATURE}</Button>
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
            {handoverInsp && returnInsp && (
              <>
                <Typography variant="subtitle1" component="h3">{strings.COMPARISON}</Typography>
                {CHECKLIST_ITEMS.filter((item) => handoverInsp.checklist?.[item.key] !== undefined || returnInsp.checklist?.[item.key] !== undefined).map((item) => (
                  <Typography key={item.key} variant="body2">{`${item.label()}: ${handoverInsp.checklist?.[item.key] ? strings.YES : strings.NO} → ${returnInsp.checklist?.[item.key] ? strings.YES : strings.NO}`}</Typography>
                ))}
                {PHOTO_SLOTS.map((slot) => {
                  const hPhoto = handoverInsp.photos?.find((photo) => photo.slot === slot)
                  const rPhoto = returnInsp.photos?.find((photo) => photo.slot === slot)
                  if (!hPhoto && !rPhoto) return null
                  return (
                    <div key={slot} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Typography variant="body2">{slotLabel(slot)}</Typography>
                      {hPhoto ? <Button size="small" title={hPhoto.file} onClick={() => openPhoto(hPhoto.file)}>{`${strings.HANDOVER_SHORT} — ${formatDateTime(handoverInsp.occurredAt)}`}</Button> : <Typography variant="caption" color="text.secondary">{`${strings.HANDOVER_SHORT}: ${strings.NO_PHOTO_SLOT}`}</Typography>}
                      {rPhoto ? <Button size="small" title={rPhoto.file} onClick={() => openPhoto(rPhoto.file)}>{`${strings.RETURN_SHORT} — ${formatDateTime(returnInsp.occurredAt)}`}</Button> : <Typography variant="caption" color="text.secondary">{`${strings.RETURN_SHORT}: ${strings.NO_PHOTO_SLOT}`}</Typography>}
                    </div>
                  )
                })}
              </>
            )}
            <Divider sx={{ my: 1 }} />
            <Typography variant="subtitle2" component="h4">{strings.NEW_INSPECTION_READINGS}</Typography>
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
              <TextField label={strings.ODOMETER} type="number" required value={form.odometer} onChange={(e) => { readingsTouchedRef.current = true; setForm({ ...form, odometer: e.target.value }) }} inputProps={{ min: 0 }} helperText={prefillHint || helpStrings.CAR_C28_ODO} />
              <TextField label={strings.FUEL} type="number" required value={form.fuelLevel} onChange={(e) => { readingsTouchedRef.current = true; setForm({ ...form, fuelLevel: e.target.value }) }} inputProps={{ min: 0, max: 100 }} error={form.fuelLevel !== '' && (Number(form.fuelLevel) < 0 || Number(form.fuelLevel) > 100)} helperText={helpStrings.BK_H23} />
              <TextField label={strings.OCCURRED_AT} type="datetime-local" value={form.occurredAt} onChange={(e) => setForm({ ...form, occurredAt: e.target.value })} InputLabelProps={{ shrink: true }} helperText={strings.OCCURRED_AT_HELP} />
              <TextField label={strings.CONDITION} value={form.condition} onChange={(e) => setForm({ ...form, condition: e.target.value })} />
              <TextField label={strings.DAMAGE} value={form.damageNote} onChange={(e) => setForm({ ...form, damageNote: e.target.value })} />
            </div>
            {isLowFuel(form.fuelLevel === '' ? undefined : Number(form.fuelLevel)) && <Alert severity="warning" sx={{ mt: 1 }}>{strings.LOW_FUEL}</Alert>}
            {/* Exact-shape lane A: condition detail (damage zones +
                checklist) is one fold; the daily readings above stay
                visible. Force-open once anything is recorded so a
                marked zone / ticked item never hides. */}
            <details open={damageZones.length > 0 || Object.values(checklist).some(Boolean) ? true : undefined} style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{strings.CHECKLIST}</summary>
            <DamageZonePicker value={damageZones} onChange={setDamageZones} disabled={busy} />
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              {CHECKLIST_ITEMS.map((item) => (
                <span key={item.key}>
                  <FormControlLabel
                    control={<Checkbox checked={!!checklist[item.key]} onChange={(e) => setChecklist({ ...checklist, [item.key]: e.target.checked })} />}
                    label={item.label()}
                  />
                  {handoverInsp && currentLifecycle === bookcarsTypes.ContractLifecycle.Active && handoverInsp.checklist?.[item.key] !== undefined && (
                    <Typography variant="caption" display="block" color="text.secondary">{handoverInsp.checklist[item.key] ? strings.WAS_PRESENT_AT_DEPARTURE : strings.WAS_ABSENT_AT_DEPARTURE}</Typography>
                  )}
                </span>
              ))}
            </div>
            </details>
            {/* Exact-shape lane A: the whole proof cluster (mode,
                QR, guided slots, uploads, signature, attachments)
                is one fold, force-open while proof for the next
                inspection is still missing or a QR/signature pad is
                live, so required proof never hides. */}
            <details open={(proofNeedsPhotos && photoFiles.length === 0 && !Object.values(slotPhotos).some(Boolean)) || (proofNeedsVideo && videoFiles.length === 0) || !!qrLink || showSignaturePad ? true : undefined} style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{`${strings.PROOF_MODE} — ${proofModeLabel(proofMode)}`}</summary>
            <Typography variant="caption" color="text.secondary" display="block">{strings.PROOF_MODE_HELP}</Typography>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
              <FormControl size="small" sx={{ minWidth: 220 }}>
                <InputLabel id={proofLabelId}>{strings.PROOF_MODE}</InputLabel>
                <Select
                  labelId={proofLabelId}
                  label={strings.PROOF_MODE}
                  value={proofChoice}
                  onChange={(e) => setProofChoice(e.target.value)}
                >
                  <MenuItem value="">{strings.PROOF_AGENCY_DEFAULT}</MenuItem>
                  <MenuItem value={bookcarsTypes.InspectionProofMode.PhotosAndVideo}>{strings.PROOF_PHOTOS_VIDEO}</MenuItem>
                  <MenuItem value={bookcarsTypes.InspectionProofMode.VideoOnly}>{strings.PROOF_VIDEO_ONLY}</MenuItem>
                  <MenuItem value={bookcarsTypes.InspectionProofMode.PhotosOnly}>{strings.PROOF_PHOTOS_ONLY}</MenuItem>
                  <MenuItem value={bookcarsTypes.InspectionProofMode.None}>{strings.PROOF_NONE}</MenuItem>
                </Select>
              </FormControl>
              {proofChoice === bookcarsTypes.InspectionProofMode.None && (
                <TextField
                  size="small"
                  label={strings.PROOF_NONE_REASON}
                  value={proofReason}
                  onChange={(e) => setProofReason(e.target.value)}
                  sx={{ minWidth: 260 }}
                />
              )}
              <Button size="small" variant="outlined" disabled={busy} onClick={() => void saveProof()}>{strings.PROOF_SAVE}</Button>
              <Typography variant="caption" color="text.secondary">
                {`${strings.PROOF_EFFECTIVE}: ${proofModeLabel(proofMode)} (${proofState?.source === 'contract' ? strings.PROOF_SOURCE_CONTRACT : proofState?.source === 'agency' ? strings.PROOF_SOURCE_AGENCY : strings.PROOF_SOURCE_DEFAULT})${proofNone && proofState?.noneReason ? ` — ${proofState.noneReason}` : ''}`}
              </Typography>
            </div>
            {proofNone && <Alert severity="info" sx={{ mt: 1 }}>{strings.PROOF_NONE_NOTE}</Alert>}
            {proofUi.guidedPhotos && (
              <Typography variant="subtitle2" component="h4">{`${strings.PHOTO_SLOTS} — ${PHOTO_SLOTS.filter((slot) => slot !== bookcarsTypes.InspectionPhotoSlot.Extra && slotPhotos[slot]).length}/6 ${strings.GUIDED_PROGRESS}${proofUi.videoUpload && videoFiles.length ? ` · ${strings.VIDEO_PROOF} ✓` : ''}`}</Typography>
            )}
            {proofUi.qrKind === 'video' && (
              <Typography variant="subtitle2" component="h4">{`${strings.VIDEO_PROOF}${videoFiles.length ? ' ✓' : ''}`}</Typography>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              {/* One QR door: the next inspection leg only. */}
              {proofUi.qr && currentLifecycle !== bookcarsTypes.ContractLifecycle.Active && <Button size="small" variant="outlined" sx={{ minHeight: 44 }} disabled={busy} onClick={() => requestQr('handover')}>{qrLabel('handover')}</Button>}
              {proofUi.qr && currentLifecycle === bookcarsTypes.ContractLifecycle.Active && <Button size="small" variant="outlined" sx={{ minHeight: 44 }} disabled={busy} onClick={() => requestQr('return')}>{qrLabel('return')}</Button>}
              {qrLink && (
                <span style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 340, minWidth: 0 }}>
                  <Typography variant="subtitle2">{qrLabel(qrLink.type === bookcarsTypes.InspectionType.Return ? 'return' : 'handover')}</Typography>
                  <img src={qrLink.qrPngDataUrl} alt={strings.QR_PHONE} width={220} height={220} style={{ maxWidth: '100%', height: 'auto', opacity: qrExpired ? 0.35 : 1, filter: qrExpired ? 'grayscale(1)' : undefined }} />
                  {qrExpired && <Alert severity="warning">{strings.QR_EXPIRED}</Alert>}
                  <Typography variant="caption">{strings.QR_HELP}</Typography>
                  <Typography variant="caption">{`${strings.QR_EXPIRES_AT}: ${formatDateTime(qrLink.expiresAt)}`}</Typography>
                  <Typography variant="caption" aria-live="polite">{`${strings.PHONE_RECEIVED}: ${distinctReceivedCount(phoneMedia.filter((m) => m.type === qrLink.type))}`}</Typography>
                  {qrCopyState === 'copied' && <Typography variant="caption" aria-live="polite">{strings.QR_LINK_COPIED}</Typography>}
                  {qrCopyState === 'failed' && <Typography variant="caption" color="error" aria-live="polite">{strings.QR_COPY_FAILED}</Typography>}
                  <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <Button size="small" sx={{ minHeight: 44 }} disabled={busy || qrExpired} onClick={() => void copyQrLink()}>{strings.QR_COPY_LINK}</Button>
                    <Button size="small" sx={{ minHeight: 44 }} disabled={busy} onClick={() => void issueQr(qrLink.type === bookcarsTypes.InspectionType.Return ? 'return' : 'handover')}>{strings.QR_REISSUE}</Button>
                    <Button
                      size="small"
                      sx={{ minHeight: 44 }}
                      disabled={busy || qrExpired}
                      onClick={async () => {
                        // Awaited: never hide the QR while the link may
                        // still be live on the server.
                        try {
                          await ContractOperationService.revokeInspectionUploadLink(bookingId, supplierId)
                          setQrLink(undefined)
                          // Received proof stays listed below: revoking
                          // stops new uploads, it never deletes proof.
                        } catch (err) {
                          setError(localizedContractError(err))
                        }
                      }}
                    >
                      {strings.QR_REVOKE}
                    </Button>
                  </span>
                </span>
              )}
            </div>
            <input ref={slotInput} hidden type="file" accept="image/*" capture="environment" onChange={onPickSlot} />
            {proofNeedsPhotos && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {PHOTO_SLOTS.map((slot) => (
                <span key={slot}>
                  <Button size="small" variant="outlined" disabled={busy} onClick={() => { pendingSlot.current = slot; slotInput.current?.click() }}>{`${slotLabel(slot)}: ${strings.UPLOAD_SLOT}`}</Button>
                  {slotPhotos[slot] && <Typography variant="caption" display="block">{slotPhotos[slot]}</Typography>}
                </span>
              ))}
            </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input ref={photoInput} hidden type="file" accept="image/*,.pdf" onChange={(e) => onPick(e, 'photo')} />
              <input ref={signatureInput} hidden type="file" accept="image/*,.pdf" onChange={(e) => onPick(e, 'signature')} />
              {proofNeedsPhotos && <Button disabled={busy} variant="outlined" onClick={() => photoInput.current?.click()}>{strings.UPLOAD_PHOTO}</Button>}
              <input ref={videoInput} hidden type="file" accept="video/*" capture="environment" onChange={(e) => void onPick(e, 'video')} />
              {proofNeedsVideo && <Button disabled={busy} variant="outlined" sx={{ minHeight: 44 }} onClick={() => videoInput.current?.click()}>{strings.UPLOAD_VIDEO}</Button>}
              <Button disabled={busy} variant="outlined" onClick={() => signatureInput.current?.click()}>{strings.UPLOAD_SIGNATURE}</Button>
              <Button disabled={busy} variant="outlined" aria-expanded={showSignaturePad} onClick={() => setShowSignaturePad((current) => !current)}>{strings.DRAW_SIGNATURE}</Button>
            </div>
            {showSignaturePad && (
              <SignaturePad
                disabled={busy}
                onCancel={() => setShowSignaturePad(false)}
                onSave={async (file) => {
                  if (await upload(file, 'signature')) {
                    setShowSignaturePad(false)
                    setSuccess(strings.SIGNATURE_SAVED)
                  }
                }}
              />
            )}
            {phoneMedia.some((m) => !m.attached) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                <Typography variant="caption">{strings.PHONE_RECEIVED_PENDING}</Typography>
                {phoneMedia.filter((m) => !m.attached).map((item) => (
                  <span key={item.file} style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <Typography variant="caption">
                      {`${item.type === bookcarsTypes.InspectionType.Return ? strings.RETURN : strings.HANDOVER} - ${item.kind === 'video' ? strings.VIDEO_PROOF : slotLabel(item.slot as bookcarsTypes.InspectionPhotoSlot)}`}
                    </Typography>
                    {item.kind === 'video'
                      ? renderVideo(item.file, true)
                      : <Button size="small" variant="outlined" sx={{ minHeight: 44 }} disabled={busy} title={item.file} onClick={() => openPhoto(item.file)}>{strings.PHOTO}</Button>}
                  </span>
                ))}
              </div>
            )}
            {videoFiles.filter((file) => !phoneMedia.some((m) => m.file === file && !m.attached)).length > 0 && (
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <Typography variant="caption">{strings.VIDEO_FILES}</Typography>
                {videoFiles.filter((file) => !phoneMedia.some((m) => m.file === file && !m.attached)).map((file) => renderVideo(file, true))}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Typography variant="caption">{strings.ATTACHMENTS}</Typography>
              {!photoFiles.length && !signatureFile && !videoFiles.length && !phoneMedia.some((m) => !m.attached) && <Typography variant="caption" color="text.secondary">{strings.NO_FILES}</Typography>}
              {(videoFiles.length > 0 || phoneMedia.some((m) => !m.attached && m.kind === 'video')) && <Typography variant="caption">{`${strings.VIDEO_FILES}: ${new Set([...videoFiles, ...phoneMedia.filter((m) => !m.attached && m.kind === 'video').map((m) => m.file)]).size}`}</Typography>}
              {photoFiles.map((file) => (
                <span key={file}>
                  <Button size="small" disabled={busy} onClick={() => openPhoto(file)}>{`${strings.PHOTO}: ${file}`}</Button>
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() => {
                      ContractOperationService.deleteFile(bookingId, file, supplierId).catch(() => undefined)
                      setPhotoFiles((current) => current.filter((f) => f !== file))
                    }}
                  >
                    {commonStrings.DELETE}
                  </Button>
                </span>
              ))}
              {signatureFile && (
                <span>
                  <Button size="small" disabled={busy} onClick={() => openPhoto(signatureFile)}>{`${strings.SIGNATURE}: ${signatureFile}`}</Button>
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={() => {
                      ContractOperationService.deleteFile(bookingId, signatureFile, supplierId).catch(() => undefined)
                      setSignatureFile('')
                    }}
                  >
                    {commonStrings.DELETE}
                  </Button>
                </span>
              )}
            </div>
            </details>
            {/* One inspection door: the lifecycle-next one only,
                outlined - the sticky next-action bar carries the
                page's one contained primary. No disabled twin. */}
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              {(currentLifecycle === bookcarsTypes.ContractLifecycle.Draft || currentLifecycle === bookcarsTypes.ContractLifecycle.Confirmed) && (
                <Button disabled={busy || loading} variant="outlined" onClick={() => askInspection('handover')}>{strings.HANDOVER}</Button>
              )}
              {currentLifecycle === bookcarsTypes.ContractLifecycle.Active && (
                <Button disabled={busy || loading} variant="outlined" onClick={() => askInspection('return')}>{strings.RETURN}</Button>
              )}
            </div>
            </details>
            {damageReport?.handover && (
            <details open={damageReport.status === 'new-damage' ? true : undefined} style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }} data-testid="damage-report">
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{strings.DAMAGE_REPORT}</summary>
              <Alert severity={damageReport.status === 'new-damage' ? 'error' : damageReport.status === 'no-new-damage' ? 'success' : 'info'} sx={{ mt: 1 }}>
                {damageReport.status === 'new-damage' ? strings.DAMAGE_REPORT_NEW : damageReport.status === 'no-new-damage' ? strings.DAMAGE_REPORT_NONE : strings.DAMAGE_REPORT_AWAITING}
              </Alert>
              <Typography variant="body2" sx={{ mt: 1 }}>{`${strings.DAMAGE_PRE_EXISTING}: ${damageReport.zones.preExisting.length ? damageReport.zones.preExisting.map((zone) => damageZoneLabel(zone)).join(' · ') : '—'}`}</Typography>
              {!!damageReport.zones.newAtReturn.length && (
                <Typography variant="body2" color="error" sx={{ fontWeight: 700 }}>{`${strings.DAMAGE_NEW_ZONES}: ${damageReport.zones.newAtReturn.map((zone) => damageZoneLabel(zone)).join(' · ')}`}</Typography>
              )}
              {!!damageReport.zones.noLongerMarked.length && (
                <Typography variant="body2" color="text.secondary">{`${strings.DAMAGE_NO_LONGER}: ${damageReport.zones.noLongerMarked.map((zone) => damageZoneLabel(zone)).join(' · ')}`}</Typography>
              )}
              {damageReport.noteChanged && damageReport.return?.damageNote && (
                <Typography variant="body2">{`${strings.DAMAGE_NOTE_CHANGED}: ${damageReport.return.damageNote}`}</Typography>
              )}
              {(damageReport.drivenKm !== undefined || damageReport.fuelDelta !== undefined) && (
                <Typography variant="body2" color="text.secondary">
                  {`${damageReport.drivenKm !== undefined ? `${strings.DAMAGE_DRIVEN}: ${damageReport.drivenKm} km` : ''}${damageReport.drivenKm !== undefined && damageReport.fuelDelta !== undefined ? ' · ' : ''}${damageReport.fuelDelta !== undefined ? `${strings.FUEL}: ${damageReport.fuelDelta > 0 ? '+' : ''}${damageReport.fuelDelta}%` : ''}`}
                </Typography>
              )}
              {damageReport.chargeTotals.map((total) => (
                <Typography key={`${total.status}-${total.currency}`} variant="body2">
                  {`${strings.CHARGE_DAMAGE} — ${total.status === bookcarsTypes.ApprovalDecision.Approved ? strings.APPROVED : total.status === bookcarsTypes.ApprovalDecision.Rejected ? strings.REJECTED : strings.PENDING}: ${formatAmount(total.amount, total.currency)} (${total.count})`}
                </Typography>
              ))}
              {damageReport.devis?.devisAmount !== undefined && (
                <Typography variant="body2">{`${strings.DAMAGE_REPORT_DEVIIS}: ${formatAmount(damageReport.devis.devisAmount, cur)}${damageReport.devis.mechanicName ? ` — ${damageReport.devis.mechanicName}` : ''}`}</Typography>
              )}
              {damageReport.openDisputes > 0 && (
                <Typography variant="body2" color="warning.main">{`${strings.DAMAGE_OPEN_DISPUTES}: ${damageReport.openDisputes}`}</Typography>
              )}
            </details>
            )}
            {(earlyReturn || !!amendmentHistory?.length) && (
            <details style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{strings.SECTION_DETAILS}</summary>
            {earlyReturn && (
              <>
                <Typography variant="subtitle1" component="h3">{strings.EARLY_RETURN}</Typography>
                <Typography variant="body2">
                  {strings.EARLY_RETURN_DETAIL.replace('{actualDays}', String(earlyReturn.actualDays)).replace('{scheduledDays}', String(earlyReturn.scheduledDays)).replace('{amount}', formatAmount(earlyReturn.adjustedRentalTotal, cur))}
                </Typography>
              </>
            )}
            {!!amendmentHistory?.length && (
              <>
                <Divider sx={{ my: 1 }} />
                <Typography variant="subtitle1" component="h3">{strings.AMENDMENT_HISTORY}</Typography>
                {amendmentHistory.map((row, index) => (
                  <Typography key={`${row.at}-${index}`} variant="body2">
                    {`${formatDateTime(row.at)} | ${strings.AMENDMENT_REASON}: ${row.reason} | ${strings.AMENDMENT_FROM}: ${formatDateTime(row.fromBefore)} -> ${formatDateTime(row.fromAfter)} | ${strings.AMENDMENT_TO}: ${formatDateTime(row.toBefore)} -> ${formatDateTime(row.toAfter)} | ${strings.AMENDMENT_TOTAL}: ${formatAmount(row.rentalTotalBefore, cur)} -> ${formatAmount(row.rentalTotalAfter, cur)} (${row.priceDelta >= 0 ? '+' : ''}${formatAmount(row.priceDelta, cur)})`}
                  </Typography>
                ))}
              </>
            )}
            </details>)}
            <details open={hasPendingCharge || currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview ? true : undefined} style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{`${strings.CHARGES}${hasPendingCharge ? ` — ${strings.PENDING}: ${formatAmount(pendingTotal, cur)}` : ''}`}</summary>
            <HelpIcon text={`${strings.HELP_CHARGES} ${helpStrings.BK_H25} ${helpStrings.HELP_CHARGE_KEPT_VS_CASH}`} />
            {!charges.length && <Typography color="text.secondary">{strings.EMPTY_CHARGES}</Typography>}
            {charges.map((x) => (
              <div key={x._id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Typography variant="body2">
                  {`${chargeTypeLabel(x.type)} | ${formatAmount(x.amount, x.currency)} | ${x.reason} | ${chargeStatusLabel(x.status)}`}
                  {chargePersonName(x.requestedBy) ? ` | ${chargePersonName(x.requestedBy)}` : ''}
                  {x.status === bookcarsTypes.ApprovalDecision.Approved && x.requestedBy && x.decidedBy && chargeCreatorId(x) === (typeof x.decidedBy === 'string' ? x.decidedBy : x.decidedBy._id)
                    ? ` | ${strings.SELF_APPROVED_LABEL}` : ''}
                </Typography>
                {x.status === bookcarsTypes.ApprovalDecision.Pending && !canDecideCharges && (
                  <Typography variant="body2" color="text.secondary">{strings.WAITING_OWNER_MANAGER}</Typography>
                )}
                {x.status === bookcarsTypes.ApprovalDecision.Rejected && canDecideCharges && isOwnerPrincipal && (
                  <Button size="small" disabled={busy} onClick={() => askDecide(x, bookcarsTypes.ApprovalDecision.Approved)}>{strings.RECOVER_CHARGE}</Button>
                )}
                {x.status === bookcarsTypes.ApprovalDecision.Pending && canDecideCharges && (
                  <>
                    {(!isOwnCharge(x) || isOwnerPrincipal) && (
                      <Button size="small" disabled={busy} onClick={() => askDecide(x, bookcarsTypes.ApprovalDecision.Approved)}>
                        {isOwnCharge(x) ? strings.APPROVE_OWN : strings.APPROVE}
                      </Button>
                    )}
                    <Button size="small" disabled={busy} onClick={() => askDecide(x, bookcarsTypes.ApprovalDecision.Rejected)}>{strings.REJECT}</Button>
                    {isOwnCharge(x) && !isOwnerPrincipal && (
                      <Typography variant="body2" color="text.secondary">{strings.SELF_STAFF_CHARGE}</Typography>
                    )}
                  </>
                )}
              </div>
            ))}
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', marginTop: 8 }}>
              <FormControl><InputLabel id={currencyLabelId}>{strings.CURRENCY}</InputLabel><Select label={strings.CURRENCY} labelId={currencyLabelId} value={cur} disabled><MenuItem value={cur}>{cur}</MenuItem></Select></FormControl>
              <FormControl><InputLabel id={typeLabelId}>{strings.TYPE}</InputLabel><Select label={strings.TYPE} labelId={typeLabelId} value={chargeForm.type} onChange={(e) => setChargeForm({ ...chargeForm, type: e.target.value as bookcarsTypes.ContractChargeType })}><MenuItem value={bookcarsTypes.ContractChargeType.Damage}>{strings.CHARGE_DAMAGE}</MenuItem><MenuItem value={bookcarsTypes.ContractChargeType.Fee}>{strings.CHARGE_FEE}</MenuItem><MenuItem value={bookcarsTypes.ContractChargeType.ExtraKm}>{strings.CHARGE_EXTRA_KM}</MenuItem><MenuItem value={bookcarsTypes.ContractChargeType.Fuel}>{strings.CHARGE_FUEL}</MenuItem><MenuItem value={bookcarsTypes.ContractChargeType.Wash}>{strings.CHARGE_WASH}</MenuItem></Select></FormControl>
              <TextField label={strings.AMOUNT} type="number" value={chargeForm.amount} onChange={(e) => setChargeForm({ ...chargeForm, amount: e.target.value })} inputProps={{ min: 0, max: MAX_MONEY_AMOUNT }} error={chargeForm.amount !== '' && Number(chargeForm.amount) <= 0} helperText={helpStrings.BK_H25} />
              <TextField label={strings.REASON} value={chargeForm.reason} onChange={(e) => setChargeForm({ ...chargeForm, reason: e.target.value })} helperText={chargeForm.reason.length > 0 && chargeForm.reason.length < 3 ? helpStrings.BK_H25 : undefined} />
            </div>
            <Button sx={{ mt: 1 }} disabled={busy || !moneyKnown || !chargeForm.amount || Number(chargeForm.amount) <= 0 || Number(chargeForm.amount) > MAX_MONEY_AMOUNT || chargeForm.reason.trim().length < 3} onClick={createCharge}>{strings.ADD_CHARGE}</Button>
            {!moneyKnown && <Typography variant="caption" color="text.secondary" style={{ display: 'block' }}>{strings.MONEY_UNKNOWN}</Typography>}
            {hasPendingCharge && <Alert severity="warning" sx={{ mt: 1 }}>{strings.AWAITING_APPROVAL}</Alert>}
            <Divider sx={{ my: 1 }} />
            <Typography variant="subtitle1" component="h3">{strings.SETTLEMENT}<HelpIcon text={`${strings.HELP_SETTLEMENT} ${helpStrings.BK_H26}`} /></Typography>
            <Button disabled={busy} variant="outlined" onClick={loadPreview}>{strings.PREVIEW_SETTLEMENT}</Button>
            {preview && (
              <>
                <Typography variant="body2">{`${strings.SETTLEMENT_LINES} — ${preview.rentalDays} d — ${preview.currency}`}</Typography>
                {preview.returnRatesNotConfigured && (
                  <Alert severity="warning" sx={{ mt: 1 }}>{strings.RETURN_RATES_NOT_CONFIGURED} <Button component="a" href={supplierId ? `/update-supplier?c=${supplierId}` : '/update-supplier'} size="small">{strings.SETTINGS_LINK}</Button></Alert>
                )}
                {preview.oneWayFee && (
                  <Typography variant="body2">{`${strings.CHARGE_ONE_WAY_FEE}: ${formatAmount(preview.oneWayFee.amount, preview.currency)}${preview.oneWayFee.alreadyCharged ? ` — ${strings.ALREADY_CHARGED}` : ''}`}</Typography>
                )}
                {previewLines.map((line, index) => (
                  <div key={line.kind} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <FormControlLabel control={<Checkbox checked={line.include} onChange={(e) => setPreviewLines(previewLines.map((l, i) => (i === index ? { ...l, include: e.target.checked } : l)))} />} label={strings.INCLUDE_LINE} />
                    <Typography variant="body2">{previewLineLabel(line)}</Typography>
                    <TextField label={strings.AMOUNT} type="number" value={line.amount} onChange={(e) => setPreviewLines(previewLines.map((l, i) => (i === index ? { ...l, amount: e.target.value } : l)))} />
                    <Button size="small" disabled={busy} onClick={() => setPreviewLines(previewLines.filter((_, i) => i !== index))}>{strings.REJECT}</Button>
                  </div>
                ))}
                {preview.unavailable.map((item) => (
                  <Typography key={`${item.kind}-${item.reason}`} variant="body2" color="text.secondary">{`${chargeTypeLabel(item.kind as bookcarsTypes.ContractChargeType)}: ${strings.UNAVAILABLE} — ${omissionLabel(item.reason)}`}</Typography>
                ))}
                <Button sx={{ mt: 1 }} disabled={busy || !previewLines.some((l) => l.include)} variant="contained" onClick={askConfirmSettlement}>{strings.CONFIRM_SETTLEMENT}</Button>
              </>
            )}
            </details>
            <details open={currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview ? true : undefined} style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{strings.SECTION_SETTLEMENT}</summary>
            <Typography variant="subtitle1" component="h3">{strings.MONEY_SUMMARY}</Typography>
            {moneyKnown ? (
              <>
                <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{`${strings.MONEY_ACTUAL_TOTAL}: ${formatAmount(actualRent, cur)}${earlyReturn ? ` (${earlyReturn.actualDays}/${earlyReturn.scheduledDays} ${strings.MONEY_DAYS})` : ''} + ${strings.MONEY_APPROVED_CHARGES}: ${formatAmount(approvedTotal, cur)} = ${strings.MONEY_DUE}: ${formatAmount(model.totalDue, cur)}`}</Typography>
                <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }}>{`${paidLabel} | ${model.collectMore > 0 ? `${strings.MONEY_COLLECT_MORE}: ${formatAmount(model.collectMore, cur)}` : model.overpaid > 0 ? `${strings.MONEY_OVERPAID}: ${formatAmount(model.overpaid, cur)} — ${strings.MONEY_CHOOSE_DISPOSITION}` : `${strings.MONEY_REMAINING}: ${formatAmount(0, cur)}`}`}</Typography>
              </>
            ) : (
              <Alert severity="warning" sx={{ mt: 1 }}>{strings.MONEY_UNKNOWN}</Alert>
            )}
            <Typography variant="body2" color="text.secondary" sx={{ fontVariantNumeric: 'tabular-nums' }}>{`${strings.MONEY_REJECTED_EXCLUDED}: ${formatAmount(rejectedTotal, cur)}`}</Typography>
            {hasPendingCharge && <Alert severity="warning" sx={{ mt: 1 }}>{strings.MONEY_PENDING_DECIDE}</Alert>}
            <Divider sx={{ my: 1 }} />
            <Typography variant="subtitle1" component="h3">{strings.DEPOSIT_SETTLEMENT}<HelpIcon text={`${strings.HELP_DEPOSIT} ${helpStrings.BK_H27}`} /></Typography>
            {moneyKnown && depositState === 'not-collected' && <Alert severity="warning" sx={{ mt: 1 }}>{strings.DEPOSIT_NOT_COLLECTED.replace('{planned}', formatAmount(plannedDeposit, cur))}</Alert>}
            {moneyKnown && depositState === 'waived' && <Alert severity="info" sx={{ mt: 1 }}>{strings.DEPOSIT_WAIVED_LABEL}</Alert>}
            {moneyKnown && depositState === 'returned-outside' && <Alert severity="info" sx={{ mt: 1 }}>{strings.DEPOSIT_RETURNED_OUTSIDE_LABEL}</Alert>}
            {moneyKnown && depositState === 'partial' && <Alert severity="warning" sx={{ mt: 1 }}>{strings.DEPOSIT_PARTIAL.replace('{held}', formatAmount(heldAuto, cur)).replace('{due}', formatAmount(plannedDeposit - heldAuto, cur))}</Alert>}
            {moneyKnown && depositState === 'none' && <Alert severity="info" sx={{ mt: 1 }}>{strings.MONEY_ZERO_DEPOSIT}</Alert>}
            <Alert severity="info" sx={{ mt: 1 }}>{strings.MONEY_DEPOSIT_AUTO}</Alert>
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', marginTop: 8 }}>
              <TextField label={`${strings.DEPOSIT_HELD} (${strings.AUTO_CALCULATED})`} type="number" value={moneyKnown ? heldAuto : ''} InputProps={{ readOnly: true }} />
              <TextField label={`${strings.DEPOSIT_KEPT} (${strings.AUTO_CALCULATED})`} type="number" value={moneyKnown ? model.keptAuto : ''} InputProps={{ readOnly: true }} />
              <TextField label={`${strings.DEPOSIT_RETURNED} (${strings.AUTO_CALCULATED})`} type="number" value={moneyKnown ? model.returnedAuto : ''} InputProps={{ readOnly: true }} />
              <TextField select label={strings.DEPOSIT_METHOD} value={deposit.method} onChange={(e) => setDeposit({ ...deposit, method: e.target.value })} helperText={helpStrings.HELP_DEPOSIT_METHOD}>
                <MenuItem value="">{strings.DEPOSIT_DISPOSITION_NONE}</MenuItem>
                <MenuItem value="cash">{paymentStrings.CASH}</MenuItem>
                <MenuItem value="wire">{paymentStrings.BANK}</MenuItem>
              </TextField>
              <TextField label={strings.DEPOSIT_NOTE} value={deposit.note} onChange={(e) => setDeposit({ ...deposit, note: e.target.value })} />
            </div>
            <Typography variant="body2" color="text.secondary">{helpStrings.BK_H27}</Typography>
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', marginTop: 8 }}>
              <FormControl><InputLabel id={dispositionLabelId}>{strings.DEPOSIT_DISPOSITION}</InputLabel><Select label={strings.DEPOSIT_DISPOSITION} labelId={dispositionLabelId} value={depositDisposition.kind} onChange={(e) => setDepositDisposition({ ...depositDisposition, kind: e.target.value })}><MenuItem value="">{strings.DEPOSIT_DISPOSITION_NONE}</MenuItem><MenuItem value="returned-outside-system">{strings.DEPOSIT_DISPOSITION_RETURNED}</MenuItem><MenuItem value="waived">{strings.DEPOSIT_DISPOSITION_WAIVED}</MenuItem></Select></FormControl>
              <TextField label={strings.DEPOSIT_DISPOSITION_REASON} value={depositDisposition.reason} onChange={(e) => setDepositDisposition({ ...depositDisposition, reason: e.target.value })} helperText={strings.DEPOSIT_DISPOSITION_REASON_HINT} disabled={!depositDisposition.kind} />
            </div>
            {moneyKnown && model.overpaid > 0 && (
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', marginTop: 8 }}>
              <TextField select label={strings.OVERPAID_DISPOSITION} value={overpaidDisposition.action} onChange={(e) => setOverpaidDisposition({ ...overpaidDisposition, action: e.target.value })}>
                <MenuItem value="">{strings.OVERPAID_NONE}</MenuItem>
                <MenuItem value="refund">{strings.OVERPAID_REFUND}</MenuItem>
                <MenuItem value="credit">{strings.OVERPAID_CREDIT}</MenuItem>
                <MenuItem value="keep">{strings.OVERPAID_KEEP}</MenuItem>
              </TextField>
              <TextField label={strings.OVERPAID_REASON} value={overpaidDisposition.reason} onChange={(e) => setOverpaidDisposition({ ...overpaidDisposition, reason: e.target.value })} helperText={strings.OVERPAID_REASON_HINT} disabled={!overpaidDisposition.action} />
            </div>
            )}
            <Divider sx={{ my: 1 }} />
            {moneyKnown && model.collectMore > 0 && <Alert severity="error" sx={{ mt: 1 }}>{`${strings.MONEY_COLLECT_MORE}: ${formatAmount(model.collectMore, cur)}. ${strings.COLLECT_MORE_HELP}`}</Alert>}
            <div style={{ marginTop: 8 }}>
              <TextField fullWidth required={moneyKnown && model.collectMore > 0} label={strings.CLOSE_BALANCE_REASON} value={closeWithBalanceReason} onChange={(e) => setCloseWithBalanceReason(e.target.value)} helperText={moneyKnown && model.collectMore > 0 ? strings.COLLECT_MORE_HELP : strings.CLOSE_BALANCE_REASON_HINT} />
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {currentLifecycle === bookcarsTypes.ContractLifecycle.Completed ? (
                <Typography variant="body2">{strings.COMPLETED_NOTE}</Typography>
              ) : (
                <Button variant="outlined" disabled={busy || loading || !moneyKnown || currentLifecycle !== bookcarsTypes.ContractLifecycle.ReturnReview || !!completeBlockedReason} onClick={askComplete}>{strings.COMPLETE}</Button>
              )}
              <HelpIcon text={`${strings.HELP_COMPLETE} ${helpStrings.BK_H28}`} />
              {currentLifecycle !== bookcarsTypes.ContractLifecycle.ReturnReview && currentLifecycle !== bookcarsTypes.ContractLifecycle.Completed && <Typography variant="caption" color="text.secondary">{strings.COMPLETE_DISABLED_REASON}</Typography>}
              {!!completeBlockedReason && <Typography variant="caption" color="text.secondary">{completeBlockedReason}</Typography>}
              {error && <Alert severity="error" style={{ flexBasis: '100%' }}>{error}</Alert>}
            </div>
            </details>
            <details style={{ border: '1px solid #ddd', borderRadius: 8, padding: '8px 12px', marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{strings.SECTION_DOCUMENTS}</summary>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 8 }}>
              <Button variant="outlined" disabled={busy} onClick={() => openBlob(() => ContractOperationService.fetchPrintContractUrl(bookingId, supplierId))}>{strings.PRINT_CONTRACT}</Button>
              <HelpIcon text={strings.HELP_PRINT_CONTRACT} />
              <Button variant="outlined" disabled={busy || !snapshotReady} onClick={() => makeSnapshot(false)}>{strings.SNAPSHOT}</Button>
              <HelpIcon text={strings.HELP_SNAPSHOT} />
              <Button variant="outlined" disabled={busy || !snapshotReady} onClick={() => makeSnapshot(true)}>{strings.SNAPSHOT_WITH_STAMP}</Button>
              {!snapshotReady && <Typography variant="caption" color="text.secondary">{strings.SNAPSHOT_DISABLED_REASON}</Typography>}
              {snapshot && <Button disabled={busy} onClick={downloadSnapshot}>{strings.DOWNLOAD}</Button>}
              {snapshots.length > 0 && (
                <div style={{ flexBasis: '100%' }}>
                  <Typography variant="subtitle2" component="h4">{strings.SNAPSHOTS}</Typography>
                  {snapshots.map((s) => (
                    <div key={s._id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Typography variant="body2">{`v${s.version} | ${formatDateTime(s.generatedAt)}${s.withStamp ? ` | ${strings.SNAPSHOT_STAMP}` : ''}`}</Typography>
                      <Button size="small" disabled={busy} onClick={() => openBlob(() => ContractOperationService.fetchSnapshotUrl(bookingId, s.pdfFile, supplierId))}>{strings.DOWNLOAD}</Button>
                    </div>
                  ))}
                </div>
              )}
              {whatsApp && <Button variant="outlined" startIcon={<WhatsAppIcon />} disabled={busy || !waUrl} title={waUrl ? undefined : strings.WA_NO_PHONE} onClick={() => openWhatsApp(waUrl)}>{strings.WA_SEND}</Button>}
            </div>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  )
}

export default ContractOperations
