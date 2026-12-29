import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, FormControl, InputLabel, Link, MenuItem, Select, TextField, Typography } from '@mui/material'
import { useSearchParams } from 'react-router-dom'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import Layout from '@/components/Layout'
import * as ApprovalService from '@/services/ApprovalService'
import * as UserService from '@/services/UserService'
import * as SupplierService from '@/services/SupplierService'
import * as helper from '@/utils/helper'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/approvals'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import ConfirmActionDialog, { ConfirmActionRequest } from '@/components/ConfirmActionDialog'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import env from '@/config/env.config'
import { formatAmount as formatSharedAmount, formatDateTime as formatAgencyDateTime } from '@/utils/format'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'

import '@/assets/css/dashboard.css'

// R27 (residual #4) - server page size for the approvals queue.
const APPROVALS_PAGE_SIZE = 10

const formatDateTime = (date?: string) => formatAgencyDateTime(date)

const formatAmount = (approval: ApprovalService.Approval) => (approval.amount === undefined
  ? '—'
  : formatSharedAmount(approval.amount, approval.currency || env.CURRENCY))

const statusLabel = (status: bookcarsTypes.ApprovalDecision) => (status === bookcarsTypes.ApprovalDecision.Approved
  ? strings.APPROVED
  : status === bookcarsTypes.ApprovalDecision.Rejected ? strings.REJECTED : strings.PENDING)

const statusColor = (status: bookcarsTypes.ApprovalDecision) => (status === bookcarsTypes.ApprovalDecision.Approved
  ? 'success'
  : status === bookcarsTypes.ApprovalDecision.Rejected ? 'error' : 'warning') as 'success' | 'error' | 'warning'

const subjectTypeLabel = (subjectType: string) => (subjectType === 'invoice'
  ? strings.TYPE_INVOICE
  : subjectType === 'contract-charge' ? strings.TYPE_CONTRACT_CHARGE
    : subjectType === 'rental-payment' ? strings.TYPE_RENTAL_PAYMENT
      : subjectType === 'booking' ? strings.TYPE_BOOKING
        : subjectType === 'cash-session-close' ? strings.TYPE_CASH_SESSION_CLOSE
          : subjectType === 'booking-cancel' ? strings.TYPE_BOOKING_CANCEL
            : subjectType === 'cash-movement' ? strings.TYPE_CASH_MOVEMENT
              : subjectType === 'invoice-void' ? strings.TYPE_INVOICE_VOID
                : subjectType === 'quote-convert' ? strings.TYPE_QUOTE_CONVERT
                  : subjectType === 'contract-overpaid-keep' ? strings.TYPE_OVERPAID_KEEP
                    : subjectType === 'contract-close-balance' ? strings.TYPE_CLOSE_BALANCE : subjectType)

// R9-22 — the stored subject IS the record id; a bare ObjectId must
// never headline the queue. The backend resolves subjectLabel
// (invoice number / booking reference); without it, the type + amount
// is the heading.
const subjectHeading = (approval: ApprovalService.Approval) => {
  if (approval.subjectLabel) return approval.subjectLabel
  return `${subjectTypeLabel(approval.subjectType)} · ${formatAmount(approval)}`
}

// R9-22 — reasons written by producers repeat the raw subject id
// ("Invoice 6b04cce6… issued"); collapse bare ObjectIds to the
// short id the rest of the admin already uses as an identifier.
const scrubIds = (text?: string) => (text || '').replace(/\b[0-9a-f]{24}\b/g, (id) => id.slice(-8).toUpperCase())

// R21 (gap-hunt #9) - structured approval reasons. System producers
// store reasonCode + reasonParams beside the English audit prose;
// render the localized template, then the top-up/unconvertible
// sentences, then the operator's own note (params.note, never
// translated). Rows without a code (manual requests, legacy) render
// their prose as before, except known English decision stamps,
// which localize from the prose itself. A template whose params are
// missing falls back to the prose - never a half-filled sentence.
const REASON_TEMPLATES: Record<string, string> = {
  'booking-cancel-refund': strings.REASON_BOOKING_CANCEL_REFUND,
  'booking-cancel-keep': strings.REASON_BOOKING_CANCEL_KEEP,
  'booking-noshow': strings.REASON_BOOKING_NOSHOW,
  'cash-movement-out': strings.REASON_CASH_MOVEMENT_OUT,
  'cash-session-discrepancy': strings.REASON_CASH_SESSION_DISCREPANCY,
  'contract-charge': strings.REASON_CONTRACT_CHARGE,
  'contract-overpaid-keep': strings.REASON_CONTRACT_OVERPAID_KEEP,
  'contract-close-balance': strings.REASON_CONTRACT_CLOSE_BALANCE,
  'invoice-issued': strings.REASON_INVOICE_ISSUED,
  'invoice-void': strings.REASON_INVOICE_VOID,
  'invoice-payment': strings.REASON_INVOICE_PAYMENT,
  'quote-convert': strings.REASON_QUOTE_CONVERT,
  'rental-refund': strings.REASON_RENTAL_REFUND,
  'rental-reversal': strings.REASON_RENTAL_REVERSAL,
  'owner-self-approval': strings.DECISION_OWNER_SELF_APPROVAL,
  'charge-recovered': strings.DECISION_CHARGE_RECOVERED,
  'charge-auto-approved': strings.DECISION_CHARGE_AUTO_APPROVED,
  'charge-voided': strings.DECISION_CHARGE_VOIDED,
  'damage-hold-released': strings.DECISION_DAMAGE_HOLD_RELEASED,
}

const CHARGE_TYPE_LABELS: Record<string, string> = {
  damage: strings.CHARGE_TYPE_DAMAGE, fee: strings.CHARGE_TYPE_FEE,
  extraKm: strings.CHARGE_TYPE_EXTRA_KM, fuel: strings.CHARGE_TYPE_FUEL,
  wash: strings.CHARGE_TYPE_WASH, fine: strings.CHARGE_TYPE_FINE,
}

const CONTEXT_LABELS: Record<string, string> = {
  'staff cancellation': strings.CONTEXT_STAFF_CANCELLATION,
  'no-show': strings.CONTEXT_NO_SHOW,
  'status flip': strings.CONTEXT_STATUS_FLIP,
}

const fillTemplate = (template: string, params: Record<string, string | number | boolean>): string | null => {
  let missing = false
  const filled = template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = params[key]
    if (value === undefined || value === '') {
      missing = true
      return ''
    }
    if (key === 'chargeType') return CHARGE_TYPE_LABELS[String(value)] || String(value)
    if (key === 'context') return CONTEXT_LABELS[String(value)] || String(value)
    return String(value)
  })
  return missing ? null : filled
}

const LEGACY_STAMPS: Array<[string, string]> = [
  ['[Auto-approved: owner/manager creator]', strings.DECISION_CHARGE_AUTO_APPROVED],
  ['[Recovered after rejection]', strings.DECISION_CHARGE_RECOVERED],
  ['[Owner self-approval]', strings.DECISION_OWNER_SELF_APPROVAL],
  ['Damage hold released', strings.DECISION_DAMAGE_HOLD_RELEASED],
]

const renderReason = (
  code: string | undefined,
  params: Record<string, string | number | boolean> | undefined,
  prose: string | undefined,
): string => {
  const template = code ? REASON_TEMPLATES[code] : undefined
  if (template) {
    const filled = fillTemplate(template, params || {})
    if (filled) {
      const parts = [filled]
      if (params?.topUpApprovedAmount !== undefined) {
        const topUp = fillTemplate(strings.REASON_TOPUP, params)
        if (topUp) parts.push(topUp)
      }
      if (params?.unconvertible) parts.push(strings.REASON_UNCONVERTIBLE)
      if (params?.selfApproved) parts.push(strings.SELF_APPROVED_LABEL)
      const note = typeof params?.note === 'string' ? params.note.trim() : ''
      if (note) parts.push(scrubIds(note))
      return parts.join(' ')
    }
  }
  const text = (prose || '').trim()
  for (const [stamp, label] of LEGACY_STAMPS) {
    if (text === stamp || text.startsWith(`${stamp} `)) {
      const rest = text.slice(stamp.length).trim()
      const inner = LEGACY_STAMPS.find(([s]) => rest === s || rest.startsWith(`${s} `))
      if (inner) {
        const innerRest = rest.slice(inner[0].length).trim()
        return [label, inner[1], innerRest && scrubIds(innerRest)].filter(Boolean).join(' ')
      }
      return [label, rest && scrubIds(rest)].filter(Boolean).join(' ')
    }
  }
  return scrubIds(text)
}

const Approbations = () => {
  const { user } = useUserContext() as UserContextType
  // F8 / W5 A3 — the queue is readable by requesters (ReadApprovals),
  // but deciding stays with deciders (DecideInvoices). The buttons hide
  // for viewers who lack the permission; the backend enforces the same
  // rule. (Wave 1.4 / S11: approvals are produced by the system when a
  // gated action happens — there is no manual create form anymore.)
  const agencyPermissions = useAgencyPermissions()
  // R13-ADM-05: fail CLOSED while permissions load - the old fail-open
  // expression (!loaded || ...) briefly showed Approve/Reject to
  // requesters, whose click then 403d at the backend. Buttons appear
  // only once loaded AND the decider permission is present.
  const canDecide = !!agencyPermissions?.loaded && agencyPermissions.can(AgencyPermission.DecideInvoices)
  // 2026-12-22 owner ruling: the owner principal may approve their
  // own request (audited as owner self-approval) - a solo agency has
  // no second person. Staff (manager) still need the owner; the
  // platform admin is the vendor, never the principal.
  const isOwnerPrincipal = agencyPermissions?.role === bookcarsTypes.AgencyRole.Owner
    && user?.type !== bookcarsTypes.UserType.Admin
  const [approvals, setApprovals] = useState<ApprovalService.Approval[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [suppliers, setSuppliers] = useState<bookcarsTypes.User[]>([])
  const [supplierNames, setSupplierNames] = useState<Record<string, string>>({})
  const [userNames, setUserNames] = useState<Record<string, string>>({})
  // Wave D — filters/page live in the URL query (shareable, back
  // button restores them, opening an approval subject and coming
  // back keeps the queue view). No params = the defaults, and the
  // Pending default survives: ?status=all is the explicit All.
  const [searchParams, setSearchParams] = useSearchParams()
  const agencyFilter = searchParams.get('agency') || ''
  const agencyFilterLabelId = useId()
  const statusParam = searchParams.get('status')
  const statusFilter = statusParam === 'all' ? '' : (statusParam || bookcarsTypes.ApprovalDecision.Pending)
  const typeFilter = searchParams.get('type') || ''
  const page = Math.max(0, (Number.parseInt(searchParams.get('page') || '1', 10) || 1) - 1)
  const updateParams = useCallback((updates: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams)
    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === '') {
        next.delete(key)
      } else {
        next.set(key, value)
      }
    })
    setSearchParams(next)
  }, [searchParams, setSearchParams])
  const setAgencyFilter = (value: string) => updateParams({ agency: value || null, page: null })
  const setStatusFilter = (value: string) => updateParams({ status: value === '' ? 'all' : value === bookcarsTypes.ApprovalDecision.Pending ? null : value, page: null })
  const setTypeFilter = (value: string) => updateParams({ type: value || null, page: null })
  const setPage = useCallback((value: number) => updateParams({ page: value > 0 ? String(value + 1) : null }), [updateParams])
  const statusFilterLabelId = useId()
  const typeFilterLabelId = useId()
  const [decisionReasons, setDecisionReasons] = useState<Record<string, string>>({})
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null)
  const [confirmSuccess, setConfirmSuccess] = useState('')
  const [success, setSuccess] = useState('')

  // R27 (residual #4) - server pagination: this page holds one
  // bounded page (pending first) plus the filtered total and the
  // pending total; status / type / agency filters run in the
  // backend query, never over a whole-history download.
  const [total, setTotal] = useState(0)
  const [pendingTotal, setPendingTotal] = useState(0)
  const loadedUserRef = useRef<bookcarsTypes.User | null>(null)
  const loadSeqRef = useRef(0)

  const load = useCallback(async (currentUser?: bookcarsTypes.User) => {
    if (!currentUser) {
      return
    }
    loadedUserRef.current = currentUser
    const seq = ++loadSeqRef.current
    setLoading(true)
    setError('')
    try {
      const result = await ApprovalService.list({
        page: page + 1,
        size: APPROVALS_PAGE_SIZE,
        ...(statusFilter ? { status: statusFilter as bookcarsTypes.ApprovalDecision } : {}),
        ...(typeFilter ? { subjectType: typeFilter } : {}),
        ...(helper.admin(currentUser) && agencyFilter ? { supplier: agencyFilter } : {}),
      })
      if (seq !== loadSeqRef.current) {
        return
      }
      const list = result.rows
      setApprovals(list)
      setTotal(result.total)
      setPendingTotal(result.pendingTotal)
      // Deciding the last row of a later page (or a stale ?page=)
      // lands on an empty page while history exists: step back to
      // the last real page instead of showing a false empty queue.
      if (list.length === 0 && result.total > 0 && page > 0) {
        setPage(Math.ceil(result.total / APPROVALS_PAGE_SIZE) - 1)
        return
      }
      if (helper.admin(currentUser)) {
        const available = await SupplierService.getAllSuppliers()
        if (seq !== loadSeqRef.current) {
          return
        }
        setSuppliers(available)
        setSupplierNames(Object.fromEntries(available.map((s) => [s._id || '', s.fullName || s.email || ''])))
      } else if (currentUser.type === bookcarsTypes.UserType.Supplier) {
        // Non-admin viewers only ever see their own agency; seed its display
        // name so the agency column does not fall back to an id fragment.
        setSupplierNames({ [currentUser._id || '']: currentUser.fullName || currentUser.email || '' })
      } else if (list.length > 0) {
        // Staff viewers: approvals all belong to their own agency - resolve
        // its display name best-effort (falls back to the id fragment).
        try {
          const ownAgency = await SupplierService.getSupplier(list[0].supplier)
          if (ownAgency?.fullName && seq === loadSeqRef.current) {
            setSupplierNames({ [list[0].supplier]: ownAgency.fullName })
          }
        } catch {
          // Name resolution is cosmetic; the backend record stays authoritative.
        }
      }
      // Display names come from the payload first: the backend resolves
      // requestedByName / decidedByName for every viewer, including names
      // a staff viewer may not open directly (e.g. a platform admin
      // requester). Any id the payload did not name is resolved best-effort
      // per user; unresolvable ids fall back to a short id rendering.
      // Bounded by the page: at most APPROVALS_PAGE_SIZE rows of ids.
      const names: Record<string, string> = {}
      list.forEach((approval) => {
        if (approval.requestedBy && approval.requestedByName) {
          names[approval.requestedBy] = approval.requestedByName
        }
        if (approval.decidedBy && approval.decidedByName) {
          names[approval.decidedBy] = approval.decidedByName
        }
      })
      const ids = new Set<string>()
      list.forEach((approval) => {
        if (approval.requestedBy && !names[approval.requestedBy]) {
          ids.add(approval.requestedBy)
        }
        if (approval.decidedBy && !names[approval.decidedBy]) {
          ids.add(approval.decidedBy)
        }
      })
      await Promise.all(Array.from(ids).map(async (id) => {
        try {
          const resolved = await UserService.getUser(id)
          if (resolved?.fullName) {
            names[id] = resolved.fullName
          }
        } catch {
          // Name resolution is cosmetic; the backend record stays authoritative.
        }
      }))
      if (seq === loadSeqRef.current) {
        setUserNames(names)
      }
    } catch (err) {
      if (seq === loadSeqRef.current) {
        setError(helper.getErrorMessage(err, strings.ERROR))
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false)
      }
    }
  }, [agencyFilter, page, setPage, statusFilter, typeFilter])

  // Filter / page changes refetch the server page. The first load
  // comes from Layout onLoad (it knows the signed-in user), so the
  // mount run of this effect is skipped to avoid a double fetch.
  const filterEffectReadyRef = useRef(false)
  useEffect(() => {
    if (!filterEffectReadyRef.current) {
      filterEffectReadyRef.current = true
      return
    }
    if (loadedUserRef.current) {
      void load(loadedUserRef.current)
    }
  }, [load])

  const personName = (id?: string) => {
    if (!id) {
      return '—'
    }
    return userNames[id] || supplierNames[id] || id.slice(-8).toUpperCase()
  }

  const agencyName = (id: string) => supplierNames[id] || id.slice(-8).toUpperCase()

  const decide = (approval: ApprovalService.Approval, decision: bookcarsTypes.ApprovalDecision.Approved | bookcarsTypes.ApprovalDecision.Rejected) => {
    const isApprove = decision === bookcarsTypes.ApprovalDecision.Approved
    const isOwn = !!approval.requestedBy && !!user?._id && approval.requestedBy === user._id
    setConfirmSuccess(isApprove ? strings.APPROVED_OK : strings.REJECTED_OK)
    setConfirmRequest({
      title: isApprove ? strings.APPROVE : strings.REJECT,
      body: `${isOwn && isApprove ? `${strings.OWNER_SELF_APPROVE} ` : ''}${(isApprove ? strings.CONFIRM_APPROVE_BODY : strings.CONFIRM_REJECT_BODY)}`
        .replace('{subject}', subjectHeading(approval)).replace('{amount}', formatAmount(approval)),
      confirmLabel: isApprove ? strings.APPROVE : strings.REJECT,
      danger: !isApprove,
      requireReason: !isApprove || isOwn,
      onConfirm: async (reason) => {
        setBusy(true)
        setActionError('')
        try {
          await ApprovalService.decide(approval._id, decision, reason || decisionReasons[approval._id]?.trim() || undefined)
          await load(user || undefined)
        } catch (err) {
          setActionError(helper.getErrorMessage(err, strings.ACTION_ERROR))
          throw err
        } finally {
          setBusy(false)
        }
      },
    })
  }

  const pageCount = Math.max(1, Math.ceil(total / APPROVALS_PAGE_SIZE))
  const pageIndex = Math.min(page, pageCount - 1)
  const visible = approvals

  return (
    <Layout strict onLoad={load}>
      <div className="agency-dashboard approbations">
        <Box className="agency-dashboard__heading">
          <div>
            <Typography component="h1" className="agency-dashboard__title">{`${strings.TITLE} (${pendingTotal})`}</Typography><HelpIcon text={helpStrings.HELP_APPROVAL_THRESHOLD} />
            <Typography>{strings.SUBTITLE}</Typography>
          </div>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {helper.admin(user) && (
              <FormControl size="small" sx={{ minWidth: 220 }}>
                <InputLabel id={agencyFilterLabelId}>{strings.AGENCY}</InputLabel>
                <Select label={strings.AGENCY} labelId={agencyFilterLabelId} value={agencyFilter} onChange={(e) => setAgencyFilter(e.target.value)}>
                  <MenuItem value="">{strings.ALL_AGENCIES}</MenuItem>
                  {suppliers.map((supplier) => <MenuItem key={supplier._id} value={supplier._id}>{supplier.fullName}</MenuItem>)}
                </Select>
              </FormControl>
            )}
            <FormControl size="small" sx={{ minWidth: 160 }}>
              <InputLabel id={statusFilterLabelId}>{strings.STATUS}</InputLabel>
              <Select label={strings.STATUS} labelId={statusFilterLabelId} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <MenuItem value="">{strings.ALL}</MenuItem>
                <MenuItem value={bookcarsTypes.ApprovalDecision.Pending}>{strings.PENDING}</MenuItem>
                <MenuItem value={bookcarsTypes.ApprovalDecision.Approved}>{strings.APPROVED}</MenuItem>
                <MenuItem value={bookcarsTypes.ApprovalDecision.Rejected}>{strings.REJECTED}</MenuItem>
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 180 }}>
              <InputLabel id={typeFilterLabelId}>{strings.SUBJECT_TYPE}</InputLabel>
              <Select label={strings.SUBJECT_TYPE} labelId={typeFilterLabelId} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                <MenuItem value="">{strings.ALL}</MenuItem>
                <MenuItem value="invoice">{strings.TYPE_INVOICE}</MenuItem>
                <MenuItem value="contract-charge">{strings.TYPE_CONTRACT_CHARGE}</MenuItem>
                <MenuItem value="rental-payment">{strings.TYPE_RENTAL_PAYMENT}</MenuItem>
                <MenuItem value="booking">{strings.TYPE_BOOKING}</MenuItem>
                <MenuItem value="cash-session-close">{strings.TYPE_CASH_SESSION_CLOSE}</MenuItem>
                <MenuItem value="booking-cancel">{strings.TYPE_BOOKING_CANCEL}</MenuItem>
                <MenuItem value="cash-movement">{strings.TYPE_CASH_MOVEMENT}</MenuItem>
                <MenuItem value="invoice-void">{strings.TYPE_INVOICE_VOID}</MenuItem>
                <MenuItem value="quote-convert">{strings.TYPE_QUOTE_CONVERT}</MenuItem>
                <MenuItem value="contract-overpaid-keep">{strings.TYPE_OVERPAID_KEEP}</MenuItem>
                <MenuItem value="contract-close-balance">{strings.TYPE_CLOSE_BALANCE}</MenuItem>
              </Select>
            </FormControl>
            <Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={() => load(user || undefined)}>{strings.REFRESH}</Button>
          </Box>
        </Box>
        {error && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => load(user || undefined)}>{feedbackStrings.RETRY}</Button>}>{error}</Alert>}
        {actionError && <Alert severity="error">{actionError}</Alert>}
        {success && <Alert severity="success" onClose={() => setSuccess('')}>{success}</Alert>}
        <ConfirmActionDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} onSuccess={(m) => setSuccess(m)} successMessage={confirmSuccess} />
        {loading ? (
          <Box sx={{ p: 5, textAlign: 'center' }}><CircularProgress /><Typography>{strings.LOADING}</Typography></Box>
        ) : !error && visible.length === 0 ? (
          <Typography sx={{ p: 3 }}>{statusFilter === bookcarsTypes.ApprovalDecision.Pending ? strings.EMPTY_PENDING : strings.EMPTY}</Typography>
        ) : (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {visible.map((approval) => (
              <Card key={approval._id}>
                <CardContent>
                  <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Typography variant="h6" component="h2">
                      {approval.subjectUrl
                        ? <Link href={approval.subjectUrl}>{subjectHeading(approval)}</Link>
                        : subjectHeading(approval)}
                    </Typography>
                    <Chip size="small" label={subjectTypeLabel(approval.subjectType)} />
                    <Chip size="small" color={statusColor(approval.status)} label={statusLabel(approval.status)} />
                  </Box>
                  <Typography variant="body2">
                    {`${strings.AMOUNT}: ${formatAmount(approval)} · ${strings.AGENCY}: ${agencyName(approval.supplier)}`}
                  </Typography>
                  <Typography variant="body2">
                    {`${strings.REQUESTED_BY}: ${personName(approval.requestedBy)} · ${strings.REQUESTED_AT}: ${formatDateTime(approval.createdAt)}`}
                  </Typography>
                  {approval.status !== bookcarsTypes.ApprovalDecision.Pending && (
                    <Typography variant="body2">
                      {`${strings.DECIDED_BY}: ${personName(approval.decidedBy)} · ${strings.DECIDED_AT}: ${formatDateTime(approval.decidedAt)}`}
                      {approval.requestedBy && approval.decidedBy && approval.requestedBy === approval.decidedBy && (
                        <Chip size="small" sx={{ ml: 1 }} label={strings.SELF_APPROVED_LABEL} />
                      )}
                    </Typography>
                  )}
                  {approval.status === bookcarsTypes.ApprovalDecision.Pending && !canDecide && (
                    <Alert severity="info" sx={{ mt: 1 }}>
                      {approval.requestedBy && user?._id && approval.requestedBy === user._id
                        ? strings.WAITING_OWNER_MANAGER_OWN : strings.WAITING_OWNER_MANAGER}
                    </Alert>
                  )}
                  {(approval.reason || approval.reasonCode) && <Typography variant="body2">{`${strings.REASON}: ${renderReason(approval.reasonCode, approval.reasonParams, approval.reason)}`}</Typography>}
                  {(approval.decisionReason || approval.decisionReasonCode) && <Typography variant="body2">{`${strings.DECISION_REASON}: ${renderReason(approval.decisionReasonCode, approval.decisionReasonParams, approval.decisionReason)}`}</Typography>}
                  {approval.status === bookcarsTypes.ApprovalDecision.Pending && canDecide && approval.requestedBy && user?._id && approval.requestedBy === user._id && (
                    <Alert severity="info" sx={{ mt: 1 }}>{isOwnerPrincipal ? strings.OWNER_SELF_APPROVE : strings.SELF_APPROVE}</Alert>
                  )}
                  {approval.status === bookcarsTypes.ApprovalDecision.Pending && canDecide && (
                    <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap', alignItems: 'center' }}>
                      <TextField
                        size="small"
                        label={strings.DECISION_REASON}
                        value={decisionReasons[approval._id] || ''}
                        onChange={(e) => setDecisionReasons((current) => ({ ...current, [approval._id]: e.target.value }))}
                        sx={{ minWidth: 240, flex: '1 1 240px' }}
                      />
                      {(!(approval.requestedBy && user?._id && approval.requestedBy === user._id) || isOwnerPrincipal) && (
                        <Button variant="contained" color="success" disabled={busy} onClick={() => decide(approval, bookcarsTypes.ApprovalDecision.Approved)}>
                          {approval.requestedBy && user?._id && approval.requestedBy === user._id ? strings.APPROVE_OWN : strings.APPROVE}
                        </Button>
                      )}
                      <Button variant="outlined" color="error" disabled={busy} onClick={() => decide(approval, bookcarsTypes.ApprovalDecision.Rejected)}>{strings.REJECT}</Button>
                    </Box>
                  )}
                </CardContent>
              </Card>
            ))}
          </Box>
        )}
        {!loading && !error && total > 0 && (
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mt: 2, flexWrap: 'wrap' }}>
            <span>{strings.SHOWING} {pageIndex * APPROVALS_PAGE_SIZE + 1}–{Math.min((pageIndex + 1) * APPROVALS_PAGE_SIZE, total)} / {total}</span>
            <Button variant="outlined" size="small" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)}>{strings.PREVIOUS}</Button>
            <Button variant="outlined" size="small" disabled={pageIndex >= pageCount - 1} onClick={() => setPage(pageIndex + 1)}>{strings.NEXT}</Button>
          </Box>
        )}
      </div>
    </Layout>
  )
}

export default Approbations
