import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, FormControlLabel, InputLabel, MenuItem, Select, Switch, TextField, Typography,
} from '@mui/material'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import AccessDenied from '@/components/AccessDenied'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import * as AgentService from '@/services/AgentService'
import * as UserService from '@/services/UserService'
import * as helper from '@/utils/helper'
import { strings } from '@/lang/agents'
import { strings as blStrings } from '@/lang/booking-list'
import { strings as commonStrings } from '@/lang/common'
import { isPlausiblePhone } from '@/utils/clientWarnings'
import SupplierSelectList from '@/components/SupplierSelectList'
import { useUserContext, UserContextType } from '@/context/UserContext'

import '@/assets/css/agents.css'
import { formatAmount as formatSharedAmount, formatDateTime as formatAgencyDateTime } from '@/utils/format'
import { isCommissionValueValid } from '@/utils/formValidation'

type Agent = bookcarsTypes.Agent

// R35: base currency from env (VITE_BC_CURRENCY), never literal MAD.
const formatAmount = (amount: number | undefined) => formatSharedAmount(amount)
const formatDate = (value?: Date | string) => formatAgencyDateTime(value)

const typeLabel = (type: bookcarsTypes.AgentType) => (
  type === bookcarsTypes.AgentType.Riad ? strings.TYPE_RIAD
    : type === bookcarsTypes.AgentType.Hotel ? strings.TYPE_HOTEL
      : type === bookcarsTypes.AgentType.Taxi ? strings.TYPE_TAXI
        : type === bookcarsTypes.AgentType.Guide ? strings.TYPE_GUIDE
          : type === bookcarsTypes.AgentType.Agency ? strings.TYPE_AGENCY : strings.TYPE_OTHER
)
const modeLabel = (mode: bookcarsTypes.CommissionMode) => (
  mode === bookcarsTypes.CommissionMode.Percent ? strings.MODE_PERCENT
    : mode === bookcarsTypes.CommissionMode.PerDay ? strings.MODE_PER_DAY : strings.MODE_FIXED
)
const commissionLabel = (agent: Agent) => (
  agent.commissionMode === bookcarsTypes.CommissionMode.Percent
    ? `${agent.commissionValue} %`
    : `${formatAmount(agent.commissionValue)}${agent.commissionMode === bookcarsTypes.CommissionMode.PerDay ? ` / ${strings.MODE_PER_DAY.toLowerCase()}` : ''}`
)
const methodLabel = (method: bookcarsTypes.AgentSettlementMethod) => (
  method === bookcarsTypes.AgentSettlementMethod.BankTransfer ? strings.METHOD_BANK_TRANSFER
    : method === bookcarsTypes.AgentSettlementMethod.Card ? strings.METHOD_CARD
      : method === bookcarsTypes.AgentSettlementMethod.Other ? strings.METHOD_OTHER : strings.METHOD_CASH
)

const Agents = () => {
  const agencyPermissions = useAgencyPermissions()
  const agentsDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ReadAgents)
  const canManage = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageAgents)
  const supplierScope = agencyPermissions?.supplier || undefined
  const { user } = useUserContext() as UserContextType
  const isAdmin = helper.admin(user)
  const [pickedSupplier, setPickedSupplier] = useState<bookcarsTypes.Option | undefined>(undefined)

  const [agents, setAgents] = useState<Agent[]>([])
  // R28 #6: one bounded server page + truthful total; keyword
  // search runs server-side across every page.
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const pageRef = useRef(1)
  const keywordRef = useRef('')
  const [kpis, setKpis] = useState<bookcarsTypes.AgentKpis>()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')

  // create / edit dialog
  const [formOpen, setFormOpen] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [fName, setFName] = useState('')
  const [fPhone, setFPhone] = useState('')
  const [fType, setFType] = useState<bookcarsTypes.AgentType>(bookcarsTypes.AgentType.Other)
  const [fMode, setFMode] = useState<bookcarsTypes.CommissionMode>(bookcarsTypes.CommissionMode.Percent)
  const [fValue, setFValue] = useState('')
  const [fActive, setFActive] = useState(true)
  const [fNotes, setFNotes] = useState('')

  // settle dialog
  const [settleTarget, setSettleTarget] = useState<Agent | null>(null)
  const [sAmount, setSAmount] = useState('')
  const [sMethod, setSMethod] = useState<bookcarsTypes.AgentSettlementMethod>(bookcarsTypes.AgentSettlementMethod.Cash)
  const [sNote, setSNote] = useState('')
  // Close-gaps sweep 22 Dec 2026 (maintenance-409 class): the settle
  // POST sent no idempotency key and the busy flag is state-only, so a
  // same-tick double tap on a partial settle recorded it twice. Stable
  // key per attempt (edited payload = fresh key) + synchronous lock.
  const settleKeyRef = useRef<{ fingerprint: string, key: string }>({ fingerprint: '', key: '' })
  const settleSavingRef = useRef(false)

  // delete + settlements history
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null)
  const [historyFor, setHistoryFor] = useState<string | null>(null)
  const [settlements, setSettlements] = useState<bookcarsTypes.AgentSettlement[]>([])
  const [settlementsPage, setSettlementsPage] = useState(1)
  const [settlementsTotal, setSettlementsTotal] = useState(0)

  const load = useCallback(async (
    targetPage: number = pageRef.current,
    keywordValue: string = keywordRef.current,
  ): Promise<void> => {
    if (agentsDenied) {
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(false)
    try {
      const [result, kpiData] = await Promise.all([
        AgentService.list(supplierScope, {
          page: targetPage, size: 50,
          ...(keywordValue.trim() ? { keyword: keywordValue.trim() } : {}),
        }),
        AgentService.kpis(supplierScope),
      ])
      if (result.rows.length === 0 && result.total > 0 && targetPage > 1) {
        await load(Math.ceil(result.total / 50), keywordValue)
        return
      }
      pageRef.current = result.page
      setPage(result.page)
      setTotal(result.total)
      setAgents(result.rows)
      setKpis(kpiData)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [supplierScope, agentsDenied])

  // Server-side keyword search (debounced): the old client filter
  // only searched the loaded rows, which pagination would shrink
  // to one page.
  const firstKeywordRef = useRef(true)
  useEffect(() => {
    if (firstKeywordRef.current) {
      firstKeywordRef.current = false
      return undefined
    }
    keywordRef.current = keyword
    const timer = setTimeout(() => {
      void load(1, keyword)
    }, 300)
    return () => clearTimeout(timer)
  }, [keyword, load])

  const onLoad = useCallback(() => {
    load()
  }, [load])

  const busyRef = useRef(false)
  const runAction = async (action: () => Promise<void>, success: string) => {
    if (busyRef.current) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setActionError('')
    setNotice('')
    try {
      await action()
      if (success) setNotice(success)
    } catch (err) {
      setActionError(helper.getErrorMessage(err, strings.ACTION_ERROR))
      // Refusal = stale list; reload so the dead row disappears.
      await load().catch(() => undefined)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const filtered = agents

  const openCreate = () => {
    setEditId(null)
    setFName(''); setFPhone(''); setFType(bookcarsTypes.AgentType.Other)
    setFMode(bookcarsTypes.CommissionMode.Percent); setFValue(''); setFActive(true); setFNotes('')
    setPickedSupplier(undefined)
    setFormOpen(true)
  }

  const openEdit = (agent: Agent) => {
    setEditId(agent._id || null)
    setFName(agent.name); setFPhone(agent.phone || ''); setFType(agent.type)
    setFMode(agent.commissionMode); setFValue(String(agent.commissionValue))
    setFActive(agent.active); setFNotes(agent.notes || '')
    setFormOpen(true)
  }

  const editingAgent = editId ? agents.find((agent) => agent._id === editId) : undefined
  const agentPhoneInvalid = !!fPhone.trim() && !isPlausiblePhone(fPhone)
    && fPhone.trim() !== editingAgent?.phone?.trim()
  const agentPhoneExistingInvalid = !!fPhone.trim() && !isPlausiblePhone(fPhone)
    && fPhone.trim() === editingAgent?.phone?.trim()

  const handleSave = () => {
    // E2E-A: percent commission above 100 / whitespace-as-0 refused here.
    if (!isCommissionValueValid(fMode, fValue)) {
      setActionError(commonStrings.FIELD_NOT_VALID)
      helper.error(undefined, commonStrings.FIELD_NOT_VALID)
      return
    }
    if (agentPhoneInvalid) {
      setActionError(commonStrings.PHONE_NOT_VALID)
      return
    }
    runAction(async () => {
    const payload: bookcarsTypes.CreateAgentPayload = {
      supplier: isAdmin && !editId ? pickedSupplier?._id : supplierScope,
      name: fName.trim(),
      phone: fPhone.trim() || undefined,
      type: fType,
      commissionMode: fMode,
      commissionValue: Number(fValue),
      active: fActive,
      notes: fNotes.trim() || undefined,
    }
    if (editId) {
      await AgentService.update(editId, payload)
    } else {
      await AgentService.create(payload)
    }
    setFormOpen(false)
    await load()
    }, editId ? strings.UPDATED : strings.CREATED)
  }

  const openSettle = (agent: Agent) => {
    settleKeyRef.current = { fingerprint: '', key: '' }
    setSettleTarget(agent)
    setSAmount(String(agent.due || 0))
    setSMethod(bookcarsTypes.AgentSettlementMethod.Cash)
    setSNote('')
  }

  const settleAmount = Number(sAmount)
  const settleDue = settleTarget?.due || 0
  const settleExceeds = Number.isFinite(settleAmount) && settleAmount > settleDue
  const settleInvalid = !Number.isFinite(settleAmount) || settleAmount <= 0 || settleExceeds

  const handleSettle = () => {
    if (!settleTarget?._id || settleSavingRef.current) return
    const payload = {
      amount: settleAmount,
      method: sMethod,
      note: sNote.trim() || undefined,
    }
    const fingerprint = JSON.stringify({ agent: settleTarget._id, ...payload })
    if (settleKeyRef.current.fingerprint !== fingerprint || !settleKeyRef.current.key) {
      settleKeyRef.current = { fingerprint, key: globalThis.crypto.randomUUID() }
    }
    settleSavingRef.current = true
    runAction(async () => {
      try {
        await AgentService.settle(settleTarget._id as string, {
          ...payload,
          idempotencyKey: settleKeyRef.current.key,
        })
        setSettleTarget(null)
        await load()
      } finally {
        settleSavingRef.current = false
      }
    }, strings.SETTLED_OK)
  }

  const handleDelete = () => {
    if (!deleteTarget?._id) return
    runAction(async () => {
      await AgentService.remove(deleteTarget._id as string)
      setDeleteTarget(null)
      await load()
    }, strings.DELETED_OK)
  }

  const loadSettlements = async (agentId: string, targetPage: number) => {
    const full = await AgentService.getOne(agentId, { page: targetPage, size: 50 })
    setSettlements(full.settlements || [])
    setSettlementsPage(full.settlementsPage || targetPage)
    setSettlementsTotal(full.settlementsTotal || 0)
  }

  const toggleHistory = (agent: Agent) => {
    if (historyFor === agent._id) {
      setHistoryFor(null)
      setSettlements([])
      setSettlementsTotal(0)
      return
    }
    runAction(async () => {
      await loadSettlements(agent._id as string, 1)
      setHistoryFor(agent._id || null)
    }, '')
  }

  if (agentsDenied) {
    // R19: no onLoad here - the denied state must not fire the page APIs.
    return (
      <Layout strict>
        <AccessDenied />
      </Layout>
    )
  }

  return (
    <Layout strict onLoad={onLoad}>
      <div className="agency-agents">
        <div className="agency-agents__heading">
          <div>
            <Typography variant="h4" component="h1" className="agency-agents__title">{strings.TITLE}</Typography>
            <Typography className="agency-agents__subtitle">{strings.SUBTITLE}</Typography>
          </div>
          <Box className="agency-agents__toolbar">
            <Button variant="outlined" startIcon={<RefreshRoundedIcon />} onClick={() => load()} disabled={loading || busy}>
              {strings.REFRESH}
            </Button>
            {canManage && (
              <Button variant="contained" startIcon={<AddRoundedIcon />} onClick={openCreate} disabled={busy}>
                {strings.CREATE}
              </Button>
            )}
          </Box>
        </div>

        {kpis && (
          <div className="agency-agents__kpis">
            <div className="agency-agents__kpi"><small>{strings.KPI_TOTAL_DUE}</small><strong>{formatAmount(kpis.totalDue)}</strong></div>
            <div className="agency-agents__kpi"><small>{strings.KPI_THIS_MONTH}</small><strong>{formatAmount(kpis.commissionsThisMonth)}</strong></div>
            <div className="agency-agents__kpi"><small>{strings.KPI_RENTAL_BROUGHT}</small><strong>{formatAmount(kpis.rentalBrought)}</strong></div>
            <div className="agency-agents__kpi"><small>{strings.KPI_ACTIVE_AGENTS}</small><strong>{kpis.activeAgents}</strong></div>
          </div>
        )}

        <Box className="agency-agents__toolbar">
          <TextField
            size="small"
            label={strings.SEARCH}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            sx={{ minWidth: 280 }}
          />
        </Box>

        {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
        {actionError && <Alert severity="error" sx={{ mb: 2 }}>{actionError}</Alert>}
        {loadError && <Alert severity="error" sx={{ mb: 2 }} action={<Button size="small" onClick={() => load()} disabled={loading}>{strings.REFRESH}</Button>}>{strings.ERROR}</Alert>}

        {loading ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 6 }}>
            <CircularProgress size={22} />
            <Typography>{strings.LOADING}</Typography>
          </Box>
        ) : (
          <div className="agency-agents__panel">
            <div className="agency-agents__grid agency-agents__head">
              <span>{strings.NAME}</span><span>{strings.TYPE}</span><span>{strings.COMMISSION}</span>
              <span>{strings.DUE}</span><span>{strings.RENTAL_BROUGHT}</span><span>{strings.STATUS}</span>
              <span />
              <span>{strings.ACTIONS}</span>
            </div>
            {/* R9-28 — the empty state only when the load did not
                fail: showing "could not be loaded" AND "no agents"
                together contradicts itself. */}
            {!loadError && filtered.length === 0 && (
              <Box sx={{ p: 3 }}><Typography>{strings.EMPTY}</Typography></Box>
            )}
            {filtered.map((agent) => (
              <React.Fragment key={agent._id}>
                <div className="agency-agents__grid agency-agents__row">
                  <span data-label={strings.NAME}>
                    <strong>{agent.name}</strong>
                    {agent.phone && (<><br /><small>{agent.phone}</small></>)}
                  </span>
                  <span data-label={strings.TYPE}>{typeLabel(agent.type)}</span>
                  <span data-label={strings.COMMISSION}>
                    {commissionLabel(agent)}
                    <br /><small>{modeLabel(agent.commissionMode)}</small>
                  </span>
                  <span data-label={strings.DUE}>
                    <strong>{formatAmount(agent.due)}</strong>
                    <br /><small>{strings.ACCRUED}: {formatAmount(agent.accrued)}</small>
                    <br /><small>{strings.PAYABLE}: {formatAmount(agent.payable)}</small>
                    <br /><small>{strings.SETTLED_LABEL}: {formatAmount(agent.settled)}</small>
                  </span>
                  <span data-label={strings.RENTAL_BROUGHT}>{formatAmount(agent.rentalBrought)}</span>
                  <span data-label={strings.STATUS}>
                    <Chip size="small" color={agent.active ? 'success' : 'default'} label={agent.active ? strings.ACTIVE : strings.INACTIVE} />
                  </span>
                  <span />
                  <span className="agency-agents__actions">
                    {canManage && (
                      <Button size="small" variant="contained" disabled={busy || !(agent.due && agent.due > 0)} onClick={() => openSettle(agent)}>
                        {strings.SETTLE}
                      </Button>
                    )}
                    <Button size="small" variant="outlined" disabled={busy} onClick={() => toggleHistory(agent)}>
                      {strings.SETTLEMENTS}
                    </Button>
                    {canManage && (
                      <>
                        <Button size="small" variant="outlined" disabled={busy} onClick={() => openEdit(agent)}>
                          {strings.EDIT_TITLE}
                        </Button>
                        <Button size="small" color="error" variant="outlined" disabled={busy} onClick={() => setDeleteTarget(agent)}>
                          {strings.DELETE}
                        </Button>
                      </>
                    )}
                  </span>
                </div>
                {historyFor === agent._id && (
                  <div className="agency-agents__row" style={{ padding: '4px 16px 12px' }}>
                    <div className="agency-agents__settlements">
                      <Typography variant="subtitle2">{strings.SETTLEMENTS}</Typography>
                      {settlements.length === 0 && <Typography variant="body2">{strings.NO_SETTLEMENTS}</Typography>}
                      {settlementsTotal > 0 && (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, justifyContent: 'flex-end', py: 1 }}>
                          <Typography variant="body2">{`${(settlementsPage - 1) * 50 + 1}-${Math.min(settlementsPage * 50, settlementsTotal)} / ${settlementsTotal}`}</Typography>
                          <Button variant="outlined" size="small" disabled={busy || settlementsPage <= 1} onClick={() => {
                            if (historyFor) {
                              void runAction(() => loadSettlements(historyFor, settlementsPage - 1), '')
                            }
                          }}>{commonStrings.PREVIOUS_PAGE}</Button>
                          <Button variant="outlined" size="small" disabled={busy || settlementsPage * 50 >= settlementsTotal} onClick={() => {
                            if (historyFor) {
                              void runAction(() => loadSettlements(historyFor, settlementsPage + 1), '')
                            }
                          }}>{commonStrings.NEXT_PAGE}</Button>
                        </Box>
                      )}
                      {settlements.map((settlement) => (
                        <div className="agency-agents__settlements-row" key={settlement._id}>
                          <span>{formatDate(settlement.confirmedAt || settlement.createdAt)}</span>
                          <strong>{formatAmount(settlement.amount)}</strong>
                          <span>{methodLabel(settlement.method)}</span>
                          <span>
                            {strings.CONFIRMED_BY}
                            : {typeof settlement.confirmedBy === 'string' ? settlement.confirmedBy : settlement.confirmedBy?.fullName || '—'}
                          </span>
                          <span>{strings.BOOKINGS_COVERED}: {(settlement.bookingRefs || []).length}</span>
                          {settlement.note && <span>{settlement.note}</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </React.Fragment>
            ))}
          </div>
        )}

        {total > 0 && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, justifyContent: 'flex-end', mt: 2 }}>
            <Typography variant="body2">{`${(page - 1) * 50 + 1}-${Math.min(page * 50, total)} / ${total}`}</Typography>
            <Button variant="outlined" size="small" disabled={loading || busy || page <= 1} onClick={() => void load(page - 1)}>{commonStrings.PREVIOUS_PAGE}</Button>
            <Button variant="outlined" size="small" disabled={loading || busy || page * 50 >= total} onClick={() => void load(page + 1)}>{commonStrings.NEXT_PAGE}</Button>
          </Box>
        )}

        <Typography className="agency-agents__note">{strings.COMMISSION_SNAPSHOT_NOTE}</Typography>

        <Dialog open={formOpen} onClose={() => setFormOpen(false)} fullWidth maxWidth="sm">
          <DialogTitle>{editId ? strings.EDIT_TITLE : strings.CREATE_TITLE}</DialogTitle>
          <DialogContent className="agency-agents__form">
            {isAdmin && !editId && (
              <FormControl fullWidth margin="dense">
                <SupplierSelectList label={blStrings.SUPPLIER} required variant="standard" onChange={(values) => setPickedSupplier(values.length > 0 ? values[0] as bookcarsTypes.Option : undefined)} />
              </FormControl>
            )}
            <TextField autoFocus label={strings.NAME} value={fName} onChange={(e) => setFName(e.target.value)} required fullWidth />
            <TextField label={strings.PHONE} value={fPhone} onChange={(e) => setFPhone(e.target.value)} fullWidth error={agentPhoneInvalid} helperText={agentPhoneInvalid ? commonStrings.PHONE_NOT_VALID : agentPhoneExistingInvalid ? commonStrings.PHONE_EXISTING_INVALID : ''} />
            <FormControl fullWidth>
              <InputLabel>{strings.TYPE}</InputLabel>
              <Select label={strings.TYPE} value={fType} onChange={(e) => setFType(e.target.value as bookcarsTypes.AgentType)}>
                {Object.values(bookcarsTypes.AgentType).map((type) => (
                  <MenuItem key={type} value={type}>{typeLabel(type)}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl fullWidth>
              <InputLabel>{strings.COMMISSION_MODE}</InputLabel>
              <Select label={strings.COMMISSION_MODE} value={fMode} onChange={(e) => setFMode(e.target.value as bookcarsTypes.CommissionMode)}>
                {Object.values(bookcarsTypes.CommissionMode).map((mode) => (
                  <MenuItem key={mode} value={mode}>{modeLabel(mode)}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <TextField
              label={strings.COMMISSION_VALUE}
              type="number"
              value={fValue}
              onChange={(e) => setFValue(e.target.value)}
              required
              fullWidth
              inputProps={{ min: 0, step: 'any' }}
            />
            <FormControlLabel control={<Switch checked={fActive} onChange={(e) => setFActive(e.target.checked)} />} label={strings.ACTIVE} />
            <TextField label={strings.NOTES} value={fNotes} onChange={(e) => setFNotes(e.target.value)} fullWidth multiline minRows={2} />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setFormOpen(false)} disabled={busy}>{strings.CANCEL}</Button>
            <Button
              variant="contained"
              onClick={handleSave}
              disabled={busy || (isAdmin && !editId && !pickedSupplier) || !fName.trim() || !isCommissionValueValid(fMode, fValue)}
            >
              {strings.SAVE}
            </Button>
          </DialogActions>
        </Dialog>

        <Dialog open={!!settleTarget} onClose={() => setSettleTarget(null)} fullWidth maxWidth="sm">
          <DialogTitle>{strings.SETTLE_TITLE}</DialogTitle>
          <DialogContent className="agency-agents__form">
            <Typography>
              {settleTarget?.name} — {strings.DUE}: <strong>{formatAmount(settleDue)}</strong>
              <br /><small>{strings.ACCRUED}: {formatAmount(settleTarget?.accrued)} · {strings.PAYABLE}: {formatAmount(settleTarget?.payable)} · {strings.SETTLED_LABEL}: {formatAmount(settleTarget?.settled)}</small>
            </Typography>
            <TextField
              autoFocus label={strings.SETTLE_AMOUNT}
              type="number"
              value={sAmount}
              onChange={(e) => setSAmount(e.target.value)}
              required
              fullWidth
              error={settleExceeds}
              helperText={settleExceeds ? strings.SETTLE_EXCEEDS : `${strings.DUE_AFTER}: ${formatAmount(Math.max(0, settleDue - (Number.isFinite(settleAmount) ? settleAmount : 0)))}`}
              inputProps={{ min: 0, step: 'any' }}
            />
            <FormControl fullWidth>
              <InputLabel>{strings.SETTLE_METHOD}</InputLabel>
              <Select label={strings.SETTLE_METHOD} value={sMethod} onChange={(e) => setSMethod(e.target.value as bookcarsTypes.AgentSettlementMethod)}>
                {Object.values(bookcarsTypes.AgentSettlementMethod).map((method) => (
                  <MenuItem key={method} value={method}>{methodLabel(method)}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <TextField label={strings.SETTLE_NOTE} value={sNote} onChange={(e) => setSNote(e.target.value)} fullWidth />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setSettleTarget(null)} disabled={busy}>{strings.CANCEL}</Button>
            <Button variant="contained" onClick={handleSettle} disabled={busy || settleInvalid}>{strings.SETTLE_CONFIRM}</Button>
          </DialogActions>
        </Dialog>

        <Dialog open={!!deleteTarget} onClose={() => setDeleteTarget(null)} fullWidth maxWidth="sm">
          <DialogTitle>{strings.DELETE}</DialogTitle>
          <DialogContent><Typography>{strings.DELETE_CONFIRM}</Typography></DialogContent>
          <DialogActions>
            <Button autoFocus onClick={() => setDeleteTarget(null)} disabled={busy}>{strings.CANCEL}</Button>
            <Button color="error" variant="contained" onClick={handleDelete} disabled={busy}>{strings.DELETE}</Button>
          </DialogActions>
        </Dialog>
      </div>
    </Layout>
  )
}

export default Agents
