import React, { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Switch,
  TextField,
} from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/booking-situations'
import * as helper from '@/utils/helper'
import * as BookingService from '@/services/BookingService'
import CarSelectList from '@/components/CarSelectList'
import CompactSection from '@/components/CompactSection'
import ConfirmActionDialog, { ConfirmActionRequest } from '@/components/ConfirmActionDialog'
import { formatDateTime as formatAgencyDateTime } from '@/utils/format'
import { isAgencyMidnight } from '@/utils/bookingTruth'

interface Props {
  booking: bookcarsTypes.Booking
  role: bookcarsTypes.AgencyRole | null
  language: string
  /** Refetch the booking from the server after an action. */
  onChanged: () => Promise<void>
}

type NoShowOutcome = 'wontShow' | 'noAnswer' | 'coming'
type QueueRow = { booking: bookcarsTypes.Booking, cancelAfter: string, phase: string }

const idOf = (value: unknown): string => {
  if (!value) {
    return ''
  }
  if (typeof value === 'string') {
    return value
  }
  return (value as { _id?: string })._id || ''
}

const toLocalInput = (d: Date | string) => {
  const x = new Date(d)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`
}

const btnSx = { minHeight: 44 }

// User rulings 18 Dec 2026 — booking-detail buttons for breakdown,
// damage devis and the no-show staff call, wired to the existing
// endpoints. Owner/Manager act, Owner/Manager/Accountant settle,
// counter keeps confirm-reservation only (buttons disabled with the
// reason; the server enforces the same gates and its 403/409 is
// shown verbatim). No optimistic state: after every action the
// booking is refetched and server state is rendered. Money figures
// (replacement price, client liability) come from the server
// response, never computed client-side as truth.
const BookingSituationActions = ({ booking, role, language, onChanged }: Props) => {
  const canAct = role === bookcarsTypes.AgencyRole.Owner || role === bookcarsTypes.AgencyRole.Manager
  const canSettle = canAct || role === bookcarsTypes.AgencyRole.Accountant
  // The queue carries driver phone numbers; the server refuses
  // Mechanic/ReadOnly with 403, so do not offer them a button whose
  // only outcome is an error. Role null (platform admin / permissions
  // not loaded) still tries: the server decides, and a refusal is now
  // shown in the panel with a retry instead of hanging.
  const canViewQueue = role !== bookcarsTypes.AgencyRole.Mechanic && role !== bookcarsTypes.AgencyRole.ReadOnly

  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null)
  const [confirmSuccess, setConfirmSuccess] = useState('')

  // Breakdown dialog state
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const [breakdownReason, setBreakdownReason] = useState('')
  const [replacementOn, setReplacementOn] = useState(false)
  const [replacementCar, setReplacementCar] = useState<bookcarsTypes.Car>()
  const [replacementFrom, setReplacementFrom] = useState('')
  const [replacementTo, setReplacementTo] = useState('')
  const [breakdownError, setBreakdownError] = useState('')
  const [breakdownMidnightConfirmed, setBreakdownMidnightConfirmed] = useState(false)

  // Damage form state
  const [devisAmount, setDevisAmount] = useState('')
  const [mechanicName, setMechanicName] = useState('')
  const [excluded, setExcluded] = useState(false)
  const [damageNote, setDamageNote] = useState('')
  const [damageError, setDamageError] = useState('')

  // Owner-controls override state (empty = unchanged)
  const [ocDeposit, setOcDeposit] = useState('')
  const [ocDepositMethod, setOcDepositMethod] = useState('')
  const [ocFranchise, setOcFranchise] = useState('')
  const [ocReduced, setOcReduced] = useState('')
  const [ocBuybackDaily, setOcBuybackDaily] = useState('')
  const [ocCap, setOcCap] = useState('')
  const [ocCapFull, setOcCapFull] = useState(false)
  const [ocBuybackTaken, setOcBuybackTaken] = useState('')
  const [ocReason, setOcReason] = useState('')
  // Buyback (rachat) is not used in Morocco daily work — the fixed
  // franchise amount is the rule (user 22 Dec 2026). Hide the trio
  // until needed; auto-show when a buyback is actually taken on this
  // booking or a value has been typed (never hide a pending change).
  const [showBuyback, setShowBuyback] = useState(false)
  const [ocError, setOcError] = useState('')
  const [ocWarnings, setOcWarnings] = useState<string[]>([])

  // No-show queue state. Explicit status machine (22 Dec 2026): the
  // old code used `queue === null` for BOTH "loading" and "fetch
  // failed", so any error (403, timeout, offline) left "Please
  // wait..." on screen forever. Loading must always resolve to
  // rows, the empty state, or a visible error with retry.
  const [queueOpen, setQueueOpen] = useState(false)
  const [queue, setQueue] = useState<QueueRow[]>([])
  const [queueStatus, setQueueStatus] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle')
  const [queueError, setQueueError] = useState('')
  const queueRequestRef = useRef(0)
  const queueAbortRef = useRef<AbortController | null>(null)

  // Abort an in-flight queue fetch on unmount; the request counter
  // also makes any late response a no-op.
  useEffect(() => () => {
    queueRequestRef.current += 1
    queueAbortRef.current?.abort()
  }, [])

  const money = (amount: number) => bookcarsHelper.formatPrice(amount, commonStrings.CURRENCY, language)

  // Run one action: disable everything while in flight, surface the
  // server error honestly, refetch before claiming success.
  const run = async (key: string, action: () => Promise<string>) => {
    if (busy) {
      return
    }
    setBusy(key)
    setError('')
    setSuccess('')
    try {
      const message = await action()
      await onChanged()
      setSuccess(message)
    } catch (err) {
      setError(helper.getErrorMessage(err))
      throw err
    } finally {
      setBusy(null)
    }
  }

  const lifecycle = booking.lifecycle as bookcarsTypes.ContractLifecycle | undefined
  const closedStatus = booking.status === bookcarsTypes.BookingStatus.Cancelled
    || booking.status === bookcarsTypes.BookingStatus.Void

  // ---- Breakdown -------------------------------------------------
  const breakdown = booking.breakdown
  const breakdownEligible = !closedStatus
    && [bookcarsTypes.ContractLifecycle.Confirmed, bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview].includes(lifecycle as bookcarsTypes.ContractLifecycle)
    && !breakdown?.closedAt

  const openBreakdown = () => {
    setBreakdownReason('')
    setReplacementOn(false)
    setReplacementCar(undefined)
    setReplacementFrom(toLocalInput(new Date()))
    setReplacementTo(toLocalInput(booking.to))
    setBreakdownMidnightConfirmed(false)
    setBreakdownError('')
    setBreakdownOpen(true)
  }

  const submitBreakdown = async () => {
    if (!booking._id) {
      return
    }
    if (replacementOn && (!replacementCar?._id || !replacementFrom || !replacementTo
      || new Date(replacementFrom).getTime() >= new Date(replacementTo).getTime())) {
      setBreakdownError(strings.BREAKDOWN_REPLACEMENT_REQUIRED)
      return
    }
    // Opfix27 A - replacement is a new booking; a midnight endpoint
    // (often inherited from the broken contract) needs confirming.
    if (replacementOn && !breakdownMidnightConfirmed
      && (isAgencyMidnight(new Date(replacementFrom)) || isAgencyMidnight(new Date(replacementTo)))) {
      setBreakdownError(strings.BREAKDOWN_MIDNIGHT_CONFIRM)
      return
    }
    setBreakdownError('')
    try {
      await run('breakdown', async () => {
        const result = await BookingService.breakdown(booking._id as string, {
          reason: breakdownReason.trim() || undefined,
          confirmMidnightTimes: breakdownMidnightConfirmed || undefined,
          replacement: replacementOn ? {
            car: replacementCar?._id as string,
            from: new Date(replacementFrom),
            to: new Date(replacementTo),
          } : undefined,
        })
        if (result.replacement) {
          return `${strings.BREAKDOWN_DONE} ${strings.BREAKDOWN_REPLACEMENT_CREATED
            .replace('{reference}', result.replacement.reference || (result.replacement._id || '').slice(-8).toUpperCase())
            .replace('{amount}', money(Number(result.replacement.price || 0)))}`
        }
        return strings.BREAKDOWN_DONE
      })
      setBreakdownOpen(false)
    } catch (err) {
      // Keep the dialog open with the server error next to the action.
      setBreakdownError(helper.getErrorMessage(err))
    }
  }

  const settleBreakdown = () => {
    if (!booking._id) {
      return
    }
    setConfirmSuccess(strings.BREAKDOWN_SETTLE_DONE)
    setConfirmRequest({
      title: strings.BREAKDOWN_SETTLE,
      body: strings.BREAKDOWN_SETTLE_BODY,
      confirmLabel: strings.BREAKDOWN_SETTLE,
      onConfirm: async () => {
        await run('breakdown-settle', async () => {
          await BookingService.settleBreakdown(booking._id as string)
          return strings.BREAKDOWN_SETTLE_DONE
        })
      },
    })
  }

  // ---- Damage ----------------------------------------------------
  const damage = booking.damage
  const insurance = booking.insurance
  const damageEligible = !closedStatus
    && [bookcarsTypes.ContractLifecycle.Confirmed, bookcarsTypes.ContractLifecycle.Active, bookcarsTypes.ContractLifecycle.ReturnReview, bookcarsTypes.ContractLifecycle.Completed].includes(lifecycle as bookcarsTypes.ContractLifecycle)
  const insuranceTypeLabel = insurance?.type === bookcarsTypes.CarInsuranceType.RcOnly ? strings.INSURANCE_RC_ONLY
    : insurance?.type === bookcarsTypes.CarInsuranceType.Cdw ? strings.INSURANCE_CDW
      : insurance?.type === bookcarsTypes.CarInsuranceType.TousRisques ? strings.INSURANCE_TOUS_RISQUES
        : insurance?.type === bookcarsTypes.CarInsuranceType.ZeroFranchise ? strings.INSURANCE_ZERO
          : strings.INSURANCE_UNKNOWN

  const submitDamage = async () => {
    if (!booking._id) {
      return
    }
    const amount = Number(devisAmount)
    if (devisAmount.trim() === '' || !Number.isFinite(amount) || amount < 0) {
      setDamageError(strings.DAMAGE_AMOUNT_REQUIRED)
      return
    }
    setDamageError('')
    try {
      await run('damage', async () => {
        const updated = await BookingService.recordDamage(booking._id as string, {
          devisAmount: amount,
          mechanicName: mechanicName.trim() || undefined,
          excluded,
          note: damageNote.trim() || undefined,
        })
        return strings.DAMAGE_DONE.replace('{amount}', money(Number(updated.damage?.clientLiability ?? 0)))
      })
    } catch (err) {
      setDamageError(helper.getErrorMessage(err))
    }
  }

  const settleDamage = (released: boolean) => {
    if (!booking._id) {
      return
    }
    setConfirmSuccess(released ? strings.DAMAGE_RELEASE_DONE : strings.DAMAGE_SETTLE_DONE)
    setConfirmRequest({
      title: released ? strings.DAMAGE_RELEASE : strings.DAMAGE_SETTLE,
      body: released ? strings.DAMAGE_RELEASE_BODY : strings.DAMAGE_SETTLE_BODY,
      confirmLabel: released ? strings.DAMAGE_RELEASE : strings.DAMAGE_SETTLE,
      onConfirm: async () => {
        await run(released ? 'damage-release' : 'damage-settle', async () => {
          await BookingService.settleDamage(booking._id as string, released)
          return released ? strings.DAMAGE_RELEASE_DONE : strings.DAMAGE_SETTLE_DONE
        })
      },
    })
  }

  // ---- Owner controls (19 Dec 2026) ------------------------------
  const submitOwnerControls = async () => {
    if (!booking._id) {
      return
    }
    const patch: BookingService.OwnerControlPatch = { reason: ocReason.trim() }
    const num = (v: string) => (v.trim() === '' ? undefined : Number(v))
    patch.depositAmount = num(ocDeposit)
    patch.franchiseAmount = num(ocFranchise)
    patch.franchiseReducedAmount = num(ocReduced)
    patch.franchiseBuybackDailyRate = num(ocBuybackDaily)
    if (ocDepositMethod) {
      patch.depositMethod = ocDepositMethod as bookcarsTypes.DepositMethod
    }
    if (ocBuybackTaken) {
      patch.buybackTaken = ocBuybackTaken as 'none' | 'reduced' | 'zero'
    }
    if (ocCapFull) {
      patch.liabilityCap = null
    } else if (ocCap.trim() !== '') {
      patch.liabilityCap = Number(ocCap)
    }
    const hasChange = Object.keys(patch).some((k) => k !== 'reason' && (patch as unknown as Record<string, unknown>)[k] !== undefined)
    if (patch.reason.length < 3 || !hasChange) {
      setOcError(strings.OWNER_REASON_REQUIRED)
      return
    }
    setOcError('')
    try {
      await run('owner-controls', async () => {
        const result = await BookingService.updateOwnerControls(booking._id as string, patch)
        setOcWarnings(result.warnings || [])
        setOcDeposit(''); setOcDepositMethod(''); setOcFranchise(''); setOcReduced('')
        setOcBuybackDaily(''); setOcCap(''); setOcCapFull(false); setOcBuybackTaken(''); setOcReason('')
        return strings.OWNER_DONE
      })
    } catch (err) {
      setOcError(helper.getErrorMessage(err))
    }
  }

  // ---- No-show ---------------------------------------------------
  const noShow = booking.noShowWorkflow
  const pickupAt = new Date(booking.from)
  const cancelAfter = noShow?.cancelAfter
    ? new Date(noShow.cancelAfter)
    : new Date(pickupAt.getTime() + 2 * 60 * 60 * 1000)
  const noShowEligible = !closedStatus
    && [bookcarsTypes.ContractLifecycle.Draft, bookcarsTypes.ContractLifecycle.Confirmed].includes(lifecycle as bookcarsTypes.ContractLifecycle)
  const pickupReached = Date.now() >= pickupAt.getTime()
  const outcomeLabel = (outcome?: string) => outcome === 'wontShow' ? strings.NOSHOW_WONTSHOW
    : outcome === 'noAnswer' ? strings.NOSHOW_NOANSWER
      : outcome === 'coming' ? strings.NOSHOW_COMING : ''

  const loadQueue = async () => {
    if (!canViewQueue) {
      return
    }
    const request = queueRequestRef.current + 1
    queueRequestRef.current = request
    queueAbortRef.current?.abort()
    const controller = new AbortController()
    queueAbortRef.current = controller
    setQueueStatus('loading')
    setQueueError('')
    try {
      const rows = await BookingService.getNoShowQueue(controller.signal, idOf(booking.supplier))
      if (queueRequestRef.current !== request) {
        return // superseded, closed or unmounted: ignore the late result
      }
      // Defence in depth (22 Dec 2026): the backend excludes handed-
      // over/closed bookings, but never render one as "car not
      // collected" even from a stale response — and when THIS booking
      // is already handed over/closed it can never be a queue row.
      setQueue(rows.filter((row) => {
        const rowLifecycle = row.booking.lifecycle as bookcarsTypes.ContractLifecycle | undefined
        const rowClosed = row.booking.status === bookcarsTypes.BookingStatus.Cancelled
          || row.booking.status === bookcarsTypes.BookingStatus.Void
        if (rowClosed
          || (rowLifecycle !== bookcarsTypes.ContractLifecycle.Draft
            && rowLifecycle !== bookcarsTypes.ContractLifecycle.Confirmed)) {
          return false
        }
        return noShowEligible || String(row.booking._id) !== String(booking._id)
      }))
      setQueueStatus('loaded')
    } catch (err) {
      if (queueRequestRef.current !== request) {
        return
      }
      // Never fall back to the loading sentinel: show the reason
      // (server 403/500 text verbatim, localized fallback otherwise)
      // in the panel itself, next to a Retry button.
      setQueue([])
      setQueueError(helper.getErrorMessage(err, strings.NOSHOW_QUEUE_ERROR))
      setQueueStatus('error')
    } finally {
      if (queueAbortRef.current === controller) {
        queueAbortRef.current = null
      }
    }
  }

  const toggleQueue = () => {
    if (queueOpen) {
      queueRequestRef.current += 1
      queueAbortRef.current?.abort()
      queueAbortRef.current = null
      setQueueOpen(false)
      setQueueStatus('idle')
      setQueueError('')
      return
    }
    setQueueOpen(true)
    void loadQueue()
  }

  const noShowCall = (outcome: NoShowOutcome) => {
    if (!booking._id) {
      return
    }
    const done = outcome === 'wontShow' ? strings.NOSHOW_DONE_WONTSHOW
      : outcome === 'noAnswer' ? strings.NOSHOW_DONE_NOANSWER : strings.NOSHOW_DONE_COMING
    setConfirmSuccess(done)
    setConfirmRequest({
      title: outcomeLabel(outcome),
      body: outcome === 'wontShow' ? strings.NOSHOW_WONTSHOW_BODY
        : outcome === 'noAnswer'
          ? strings.NOSHOW_NOANSWER_BODY.replace('{date}', formatAgencyDateTime(cancelAfter))
          : strings.NOSHOW_COMING_BODY,
      confirmLabel: outcomeLabel(outcome),
      danger: outcome === 'wontShow',
      onConfirm: async () => {
        await run(`noshow-${outcome}`, async () => {
          await BookingService.noShowCall(booking._id as string, outcome)
          return done
        })
        // The recorded call changes this booking's queue phase (or
        // removes it): refresh an open queue instead of showing the
        // pre-call rows as current truth.
        if (queueOpen) {
          void loadQueue()
        }
      },
    })
  }

  const phaseLabel = (phase: string) => phase === 'cancel-now' ? strings.NOSHOW_PHASE_CANCEL_NOW
    : phase === 'waiting' ? strings.NOSHOW_PHASE_WAITING
      : phase === 'coming' ? strings.NOSHOW_PHASE_COMING : strings.NOSHOW_PHASE_CALL_NOW

  const sectionSx = { borderTop: '1px solid #eee', paddingTop: 12, marginTop: 12 } as const
  const buttonsSx = { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 } as const
  const reasonSx = { fontSize: 12, opacity: 0.75, margin: '4px 0 0' } as const

  return (
    <div className="col-1" data-testid="booking-situation-actions">
      <h3>{strings.TITLE}</h3>
      {success && <Alert severity="success" sx={{ mt: 1 }} onClose={() => setSuccess('')}>{success}</Alert>}
      {error && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError('')}>{error}</Alert>}

      {/* Breakdown — rare: collapsed until it happens (24 Dec
          compact UI); a recorded/held breakdown forces it open. */}
      <CompactSection
        id="resv-breakdown"
        title={strings.BREAKDOWN_TITLE}
        summary={breakdown?.settlementStatus === 'held' ? strings.BREAKDOWN_HELD
          : breakdown?.closedAt ? strings.BREAKDOWN_SETTLED
            : breakdownEligible ? strings.BREAKDOWN_ACTION : strings.BREAKDOWN_NOT_ELIGIBLE}
        forceOpen={!!breakdown?.closedAt || breakdown?.settlementStatus === 'held'}
      >
        <p style={{ margin: 0, fontSize: 13 }}>{strings.BREAKDOWN_HELP}</p>
        {breakdown?.closedAt && (
          <p style={{ margin: '6px 0 0' }}>
            {strings.BREAKDOWN_CLOSED_AT.replace('{date}', formatAgencyDateTime(breakdown.closedAt))}
            {breakdown.reason ? ` — ${breakdown.reason}` : ''}
          </p>
        )}
        {breakdown?.previousBooking && <p style={{ margin: '6px 0 0' }}>{strings.BREAKDOWN_IS_REPLACEMENT}</p>}
        {breakdown?.settlementStatus === 'held' && <p style={{ margin: '6px 0 0', fontWeight: 600 }}>{strings.BREAKDOWN_HELD}</p>}
        {breakdown?.settlementStatus === 'settled' && <p style={{ margin: '6px 0 0' }}>{strings.BREAKDOWN_SETTLED}</p>}
        <div style={buttonsSx}>
          {!breakdown?.closedAt && (
            <Button variant="contained" color="error" sx={btnSx} disabled={!!busy || !canAct || !breakdownEligible} onClick={openBreakdown}>
              {strings.BREAKDOWN_ACTION}
            </Button>
          )}
          {breakdown?.settlementStatus === 'held' && (
            <Button variant="contained" className="btn-primary" sx={btnSx} disabled={!!busy || !canSettle} onClick={settleBreakdown}>
              {strings.BREAKDOWN_SETTLE}
            </Button>
          )}
        </div>
        {!canAct && !breakdown?.closedAt && <p style={reasonSx}>{strings.OWNER_MANAGER_ONLY}</p>}
        {canAct && !breakdown?.closedAt && !breakdownEligible && <p style={reasonSx}>{strings.BREAKDOWN_NOT_ELIGIBLE}</p>}
        {breakdown?.settlementStatus === 'held' && !canSettle && <p style={reasonSx}>{strings.SETTLE_ROLES_ONLY}</p>}
      </CompactSection>

      {/* Damage — rare: collapsed; the summary carries the fixed
          franchise line, recorded damage forces it open. */}
      <CompactSection
        id="resv-damage"
        title={strings.DAMAGE_TITLE}
        summary={insurance?.franchiseAmount !== undefined
          ? `${strings.INSURANCE_FRANCHISE} : ${money(Number(insurance.franchiseAmount))}`
          : undefined}
        forceOpen={!!damage?.recordedAt}
      >
        <p style={{ margin: 0, fontSize: 13 }}>{strings.DAMAGE_HELP}</p>
        <details style={{ margin: '6px 0 0', fontSize: 13 }} data-testid="damage-deposit-guide">
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{strings.DAMAGE_GUIDE_TITLE}</summary>
          <p style={{ margin: '6px 0 0', lineHeight: 1.5 }}>{strings.DAMAGE_DEPOSIT_GUIDE}</p>
        </details>
        <p style={{ margin: '6px 0 0' }}>{`${strings.INSURANCE_TYPE} : ${insuranceTypeLabel}`}</p>
        {insurance?.franchiseAmount !== undefined && (
          <p style={{ margin: '2px 0 0' }}>{`${strings.INSURANCE_FRANCHISE} : ${money(Number(insurance.franchiseAmount))}`}</p>
        )}
        {insurance?.liabilityCap !== undefined
          ? <p style={{ margin: '2px 0 0', fontWeight: 600 }}>{`${strings.INSURANCE_CAP} : ${money(Number(insurance.liabilityCap))}`}</p>
          : <p style={{ margin: '2px 0 0' }}>{strings.INSURANCE_CAP_UNKNOWN}</p>}
        {damage?.recordedAt ? (
          <>
            <p style={{ margin: '6px 0 0' }}>{`${strings.DAMAGE_DEVIIS} : ${money(Number(damage.devisAmount ?? 0))}${damage.mechanicName ? ` — ${damage.mechanicName}` : ''}`}</p>
            <p style={{ margin: '2px 0 0', fontWeight: 600 }}>{`${strings.DAMAGE_LIABILITY} : ${money(Number(damage.clientLiability ?? 0))}`}</p>
            {damage.excluded && <p style={{ margin: '2px 0 0' }}>{strings.DAMAGE_EXCLUDED_RECORDED}</p>}
            {damage.note && <p style={{ margin: '2px 0 0' }}>{damage.note}</p>}
            <p style={{ margin: '2px 0 0' }}>
              {damage.depositHoldStatus === 'held' ? strings.DAMAGE_HOLD_HELD
                : damage.depositHoldStatus === 'released' ? strings.DAMAGE_HOLD_RELEASED : strings.DAMAGE_HOLD_SETTLED}
            </p>
            {damage.depositHoldStatus === 'held' && (
              <>
                <div style={buttonsSx}>
                  <Button variant="contained" className="btn-primary" sx={btnSx} disabled={!!busy || !canSettle} onClick={() => settleDamage(false)}>
                    {strings.DAMAGE_SETTLE}
                  </Button>
                  <Button variant="outlined" sx={btnSx} disabled={!!busy || !canSettle} onClick={() => settleDamage(true)}>
                    {strings.DAMAGE_RELEASE}
                  </Button>
                </div>
                {!canSettle && <p style={reasonSx}>{strings.SETTLE_ROLES_ONLY}</p>}
              </>
            )}
          </>
        ) : (
          <>
            <TextField
              label={strings.DAMAGE_DEVIIS_AMOUNT}
              type="number"
              fullWidth
              margin="dense"
              inputProps={{ min: 0, step: 'any', inputMode: 'decimal' }}
              value={devisAmount}
              disabled={!!busy || !canAct || !damageEligible}
              onChange={(e) => setDevisAmount(e.target.value)}
            />
            <TextField
              label={strings.DAMAGE_MECHANIC}
              fullWidth
              margin="dense"
              inputProps={{ maxLength: 200 }}
              value={mechanicName}
              disabled={!!busy || !canAct || !damageEligible}
              onChange={(e) => setMechanicName(e.target.value)}
            />
            <FormControlLabel
              control={<Switch checked={excluded} disabled={!!busy || !canAct || !damageEligible} onChange={(e) => setExcluded(e.target.checked)} />}
              label={strings.DAMAGE_EXCLUDED}
              sx={{ minHeight: 44 }}
            />
            <p style={reasonSx}>{strings.DAMAGE_EXCLUDED_HELP}</p>
            <TextField
              label={strings.DAMAGE_NOTE}
              fullWidth
              margin="dense"
              multiline
              minRows={2}
              inputProps={{ maxLength: 1000 }}
              value={damageNote}
              disabled={!!busy || !canAct || !damageEligible}
              onChange={(e) => setDamageNote(e.target.value)}
            />
            {damageError && <Alert severity="error" sx={{ mt: 1 }}>{damageError}</Alert>}
            <div style={buttonsSx}>
              <Button variant="contained" className="btn-primary" sx={btnSx} disabled={!!busy || !canAct || !damageEligible} onClick={submitDamage}>
                {strings.DAMAGE_RECORD}
              </Button>
            </div>
            {!canAct && <p style={reasonSx}>{strings.OWNER_MANAGER_ONLY}</p>}
            {canAct && !damageEligible && <p style={reasonSx}>{strings.DAMAGE_NOT_ELIGIBLE}</p>}
          </>
        )}
      </CompactSection>

      {/* Owner controls per client (19 Dec 2026). Compact ruling
          24 Dec: the franchise does not change per reservation, so
          it is one read-only line here and its editing lives in
          the collapsed advanced block below; only the deposit —
          the amount that actually changes — stays an editable
          field in the money area. */}
      <div style={sectionSx}>
        <h4 style={{ margin: '0 0 4px' }}>{strings.OWNER_TITLE}</h4>
        {insurance?.depositAmount !== undefined && (
          <p style={{ margin: '6px 0 0' }}>{`${strings.OWNER_DEPOSIT} : ${money(Number(insurance.depositAmount))}${booking.depositMethod ? ` (${booking.depositMethod === bookcarsTypes.DepositMethod.Wire ? strings.OWNER_WIRE : strings.OWNER_CASH})` : ''}`}</p>
        )}
        {insurance?.franchiseAmount !== undefined && (
          <p style={{ margin: '2px 0 0' }}>{`${strings.INSURANCE_FRANCHISE} : ${money(Number(insurance.franchiseAmount))}`}</p>
        )}
        {insurance?.rcOnlyFullLiability && <Alert severity="warning" sx={{ mt: 1 }}>{strings.OWNER_RC_FULL}</Alert>}
        {insurance?.depositBelowFranchise && <Alert severity="warning" sx={{ mt: 1 }}>{strings.OWNER_DEPOSIT_BELOW}</Alert>}
        {!!booking.ownerControlAudit?.length && (
          <p style={reasonSx}>{strings.OWNER_AUDIT_COUNT.replace('{count}', String(booking.ownerControlAudit.length))}</p>
        )}
        {ocWarnings.map((w) => <Alert key={w} severity="warning" sx={{ mt: 1 }}>{w}</Alert>)}
        <TextField label={strings.OWNER_DEPOSIT} type="number" fullWidth margin="dense" inputProps={{ min: 0, step: 'any', inputMode: 'decimal' }} value={ocDeposit} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcDeposit(e.target.value)} />
        <TextField select label={strings.OWNER_DEPOSIT_METHOD} fullWidth margin="dense" value={ocDepositMethod} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcDepositMethod(e.target.value)}>
          <MenuItem value="">{strings.BUYBACK_NONE}</MenuItem>
          <MenuItem value={bookcarsTypes.DepositMethod.Cash}>{strings.OWNER_CASH}</MenuItem>
          <MenuItem value={bookcarsTypes.DepositMethod.Wire}>{strings.OWNER_WIRE}</MenuItem>
        </TextField>
        <CompactSection
          id="resv-franchise-advanced"
          title={strings.OWNER_FRANCHISE_ADVANCED}
          summary={insurance?.franchiseAmount !== undefined ? money(Number(insurance.franchiseAmount)) : undefined}
          forceOpen={!!ocFranchise || !!ocReduced || !!ocBuybackDaily || !!ocBuybackTaken || !!ocCap || ocCapFull
            || insurance?.buybackTaken === 'reduced' || insurance?.buybackTaken === 'zero'}
        >
          <p style={{ margin: '4px 0 8px', fontSize: 13 }}>{strings.OWNER_FRANCHISE_FIXED_NOTE}</p>
          <p style={{ margin: '0 0 8px', fontSize: 13 }}>{strings.OWNER_HELP}</p>
          <TextField label={strings.OWNER_FRANCHISE} type="number" fullWidth margin="dense" inputProps={{ min: 0, step: 'any', inputMode: 'decimal' }} value={ocFranchise} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcFranchise(e.target.value)} />
        {(() => {
          const buybackInUse = insurance?.buybackTaken === 'reduced' || insurance?.buybackTaken === 'zero'
          const buybackVisible = showBuyback || buybackInUse || !!ocReduced || !!ocBuybackDaily || !!ocBuybackTaken
          return (<>
            {!buybackInUse && (
              <div style={buttonsSx}>
                <Button size="small" sx={btnSx} aria-expanded={buybackVisible} onClick={() => setShowBuyback(!showBuyback)}>{`${buybackVisible ? '−' : '+'} ${strings.OWNER_BUYBACK_OPTIONAL}`}</Button>
              </div>
            )}
            {buybackVisible && (<>
              <TextField label={strings.OWNER_REDUCED} type="number" fullWidth margin="dense" inputProps={{ min: 0, step: 'any', inputMode: 'decimal' }} value={ocReduced} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcReduced(e.target.value)} />
              <TextField label={strings.OWNER_BUYBACK_DAILY} type="number" fullWidth margin="dense" inputProps={{ min: 0, step: 'any', inputMode: 'decimal' }} value={ocBuybackDaily} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcBuybackDaily(e.target.value)} />
              <TextField select label={strings.OWNER_BUYBACK_TAKEN} fullWidth margin="dense" value={ocBuybackTaken} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcBuybackTaken(e.target.value)}>
                <MenuItem value="">{strings.BUYBACK_NONE}</MenuItem>
                <MenuItem value="none">{strings.BUYBACK_NONE}</MenuItem>
                <MenuItem value="reduced">{strings.BUYBACK_REDUCED}</MenuItem>
                <MenuItem value="zero">{strings.BUYBACK_ZERO}</MenuItem>
              </TextField>
            </>)}
          </>)
        })()}
        <TextField label={strings.OWNER_CAP} type="number" fullWidth margin="dense" inputProps={{ min: 0, step: 'any', inputMode: 'decimal' }} value={ocCap} disabled={!!busy || !canAct || closedStatus || ocCapFull} onChange={(e) => setOcCap(e.target.value)} />
          <FormControlLabel
            control={<Switch checked={ocCapFull} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcCapFull(e.target.checked)} />}
            label={strings.OWNER_CAP_FULL}
            sx={{ minHeight: 44 }}
          />
        </CompactSection>
        <TextField label={strings.OWNER_REASON} fullWidth margin="dense" multiline minRows={2} inputProps={{ maxLength: 1000 }} value={ocReason} disabled={!!busy || !canAct || closedStatus} onChange={(e) => setOcReason(e.target.value)} />
        {ocError && <Alert severity="error" sx={{ mt: 1 }}>{ocError}</Alert>}
        <div style={buttonsSx}>
          <Button variant="contained" className="btn-primary" sx={btnSx} disabled={!!busy || !canAct || closedStatus} onClick={submitOwnerControls}>
            {strings.OWNER_APPLY}
          </Button>
        </div>
        {!canAct && <p style={reasonSx}>{strings.OWNER_MANAGER_ONLY}</p>}
      </div>

      {/* No-show — collapsed until pickup time passes or a call is
          recorded; then it is the next action and forces open. */}
      <CompactSection
        id="resv-noshow"
        title={strings.NOSHOW_TITLE}
        summary={noShow?.calledAt
          ? strings.NOSHOW_RECORDED.replace('{outcome}', outcomeLabel(noShow.callOutcome)).replace('{date}', formatAgencyDateTime(noShow.calledAt))
          : noShowEligible && pickupReached ? strings.NOSHOW_TITLE
            : strings.NOSHOW_NOT_APPLICABLE}
        forceOpen={!!noShow?.calledAt || (noShowEligible && pickupReached)}
      >
        <p style={{ margin: 0, fontSize: 13 }}>{strings.NOSHOW_HELP}</p>
        {!noShowEligible && (
          <p style={{ margin: '6px 0 0', fontWeight: 600 }}>{strings.NOSHOW_NOT_APPLICABLE}</p>
        )}
        {noShow?.calledAt && (
          <p style={{ margin: '6px 0 0' }}>
            {strings.NOSHOW_RECORDED
              .replace('{outcome}', outcomeLabel(noShow.callOutcome))
              .replace('{date}', formatAgencyDateTime(noShow.calledAt))}
          </p>
        )}
        {noShowEligible && noShow?.callOutcome === 'noAnswer' && (
          <p style={{ margin: '2px 0 0', fontWeight: Date.now() >= cancelAfter.getTime() ? 700 : 400 }}>
            {Date.now() >= cancelAfter.getTime()
              ? strings.NOSHOW_CANCEL_AFTER_PASSED
              : strings.NOSHOW_CANCEL_AFTER.replace('{date}', formatAgencyDateTime(cancelAfter))}
          </p>
        )}
        {noShowEligible && (
          <>
            <div style={buttonsSx}>
              <Button variant="contained" color="error" sx={btnSx} disabled={!!busy || !canAct || !pickupReached} onClick={() => noShowCall('wontShow')}>
                {strings.NOSHOW_WONTSHOW}
              </Button>
              <Button variant="outlined" sx={btnSx} disabled={!!busy || !canAct || !pickupReached} onClick={() => noShowCall('noAnswer')}>
                {strings.NOSHOW_NOANSWER}
              </Button>
              <Button variant="outlined" sx={btnSx} disabled={!!busy || !canAct || !pickupReached} onClick={() => noShowCall('coming')}>
                {strings.NOSHOW_COMING}
              </Button>
            </div>
            {!canAct && <p style={reasonSx}>{strings.OWNER_MANAGER_ONLY}</p>}
            {canAct && !pickupReached && (
              <p style={reasonSx}>{strings.NOSHOW_NOT_YET.replace('{date}', formatAgencyDateTime(pickupAt))}</p>
            )}
          </>
        )}
        <div style={buttonsSx}>
          <Button variant="text" sx={btnSx} disabled={!canViewQueue} onClick={toggleQueue}>
            {queueOpen ? strings.NOSHOW_QUEUE_HIDE : strings.NOSHOW_QUEUE_SHOW}
          </Button>
        </div>
        {!canViewQueue && <p style={reasonSx}>{strings.NOSHOW_QUEUE_STAFF_ONLY}</p>}
        {queueOpen && canViewQueue && (
          <div data-testid="noshow-queue">
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {/* Neutral heading always; the assertive "pickups passed,
                  car not collected" line renders ONLY above real rows,
                  never over the empty state (22 Dec 2026 screenshot). */}
              <p style={{ margin: '4px 0', fontWeight: 600 }}>{strings.NOSHOW_QUEUE_HEADING}</p>
              {queueStatus === 'loaded' && (
                <Button size="small" sx={btnSx} onClick={() => void loadQueue()}>
                  {strings.NOSHOW_QUEUE_REFRESH}
                </Button>
              )}
            </div>
            {queueStatus === 'loading' && <p style={{ margin: 0 }} aria-live="polite">{commonStrings.PLEASE_WAIT}</p>}
            {queueStatus === 'error' && (
              <Alert
                severity="error"
                sx={{ mt: 1 }}
                action={(
                  <Button size="small" sx={btnSx} onClick={() => void loadQueue()}>
                    {strings.NOSHOW_QUEUE_RETRY}
                  </Button>
                )}
              >
                {queueError || strings.NOSHOW_QUEUE_ERROR}
              </Alert>
            )}
            {queueStatus === 'loaded' && queue.length === 0 && <p style={{ margin: 0 }}>{strings.NOSHOW_QUEUE_EMPTY}</p>}
            {queueStatus === 'loaded' && queue.length > 0 && (
              <p style={{ margin: '2px 0', fontWeight: 600 }}>{strings.NOSHOW_QUEUE_TITLE}</p>
            )}
            {queueStatus === 'loaded' && queue.length > 0 && !noShowEligible && (
              <p style={{ margin: '2px 0', fontSize: 13 }}>{strings.NOSHOW_QUEUE_OTHERS}</p>
            )}
            {queueStatus === 'loaded' && queue.map((row) => (
              <div key={row.booking._id} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '6px 0', borderTop: '1px solid #f0f0f0' }}>
                <span style={{ fontWeight: 600 }}>{phaseLabel(row.phase)}</span>
                <span>{row.booking.reference || (row.booking._id || '').slice(-8).toUpperCase()}</span>
                <span>{typeof row.booking.car !== 'string' ? row.booking.car?.name : ''}</span>
                <span>{typeof row.booking.driver !== 'string' ? row.booking.driver?.fullName : ''}</span>
                <span>{formatAgencyDateTime(row.cancelAfter)}</span>
                <Button size="small" sx={btnSx} href={`/update-booking?b=${row.booking._id}`}>
                  {strings.OPEN_BOOKING}
                </Button>
              </div>
            ))}
          </div>
        )}
      </CompactSection>

      {/* Breakdown dialog */}
      <Dialog maxWidth="sm" fullWidth open={breakdownOpen} onClose={busy ? undefined : () => setBreakdownOpen(false)}>
        <DialogTitle className="dialog-header">{strings.BREAKDOWN_ACTION}</DialogTitle>
        <DialogContent>
          <p style={{ marginTop: 0 }}>{strings.BREAKDOWN_CONFIRM_BODY}</p>
          <TextField
            label={strings.BREAKDOWN_REASON}
            fullWidth
            margin="dense"
            multiline
            minRows={2}
            inputProps={{ maxLength: 1000 }}
            value={breakdownReason}
            disabled={!!busy}
            onChange={(e) => setBreakdownReason(e.target.value)}
          />
          <FormControlLabel
            control={<Switch checked={replacementOn} disabled={!!busy} onChange={(e) => setReplacementOn(e.target.checked)} />}
            label={strings.BREAKDOWN_REPLACEMENT_TOGGLE}
            sx={{ minHeight: 44 }}
          />
          {replacementOn && (
            <>
              <CarSelectList
                label={strings.BREAKDOWN_REPLACEMENT_CAR}
                supplier={idOf(booking.supplier)}
                pickupLocation={idOf(booking.pickupLocation)}
                value={replacementCar}
                onChange={(values) => setReplacementCar(values.length > 0 ? values[0] : undefined)}
                required
              />
              <TextField
                label={strings.BREAKDOWN_REPLACEMENT_FROM}
                type="datetime-local"
                fullWidth
                margin="dense"
                InputLabelProps={{ shrink: true }}
                value={replacementFrom}
                disabled={!!busy}
                onChange={(e) => setReplacementFrom(e.target.value)}
              />
              <TextField
                label={strings.BREAKDOWN_REPLACEMENT_TO}
                type="datetime-local"
                fullWidth
                margin="dense"
                InputLabelProps={{ shrink: true }}
                value={replacementTo}
                disabled={!!busy}
                onChange={(e) => setReplacementTo(e.target.value)}
              />
              {(isAgencyMidnight(new Date(replacementFrom)) || isAgencyMidnight(new Date(replacementTo))) && (
                <FormControlLabel
                  control={<Switch checked={breakdownMidnightConfirmed} onChange={(e) => setBreakdownMidnightConfirmed(e.target.checked)} />}
                  label={strings.BREAKDOWN_MIDNIGHT_CONFIRM}
                  sx={{ minHeight: 44 }}
                />
              )}
              <p style={reasonSx}>{strings.BREAKDOWN_REPLACEMENT_PRICED}</p>
            </>
          )}
          {breakdownError && <Alert severity="error" sx={{ mt: 1 }}>{breakdownError}</Alert>}
        </DialogContent>
        <DialogActions className="dialog-actions">
          <Button onClick={() => setBreakdownOpen(false)} variant="contained" className="btn-secondary" sx={btnSx} disabled={!!busy}>
            {commonStrings.CANCEL}
          </Button>
          <Button onClick={submitBreakdown} variant="contained" color="error" sx={btnSx} disabled={!!busy}>
            {strings.BREAKDOWN_ACTION}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmActionDialog
        request={confirmRequest}
        onClose={() => setConfirmRequest(null)}
        onSuccess={(message) => setSuccess(message)}
        successMessage={confirmSuccess}
      />
    </div>
  )
}

export default BookingSituationActions
