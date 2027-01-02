import React, { useCallback, useId, useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Checkbox, Chip, CircularProgress, FormControl, FormControlLabel, InputLabel, MenuItem, Select, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material'
import MoneyCard from '@/components/MoneyCard'
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import Layout from '@/components/Layout'
import * as ReportService from '@/services/ReportService'
import * as UserService from '@/services/UserService'
import { strings as feedbackStrings } from '@/lang/action-feedback'
import { strings as helpStrings } from '@/lang/help-texts'
import HelpIcon from '@/components/HelpIcon'
import { formatAmount as formatSharedAmount } from '@/utils/format'
import * as SupplierService from '@/services/SupplierService'
import * as CarService from '@/services/CarService'
import * as helper from '@/utils/helper'
import * as bookcarsTypes from ':bookcars-types'
import strings from '@/lang/reports'
import { strings as dashboardStrings } from '@/lang/dashboard'
import { fetchAllPages } from '@/utils/fetchAllPages'
import env from '@/config/env.config'
import { useUserContext, UserContextType } from '@/context/UserContext'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import AccessDenied from '@/components/AccessDenied'

import '@/assets/css/dashboard.css'

type Preset = 'month' | '7' | '14' | '28' | 'custom'

const dayIso = (d: Date) => d.toISOString().slice(0, 10)
const rangeForPreset = (preset: Preset, customFrom: string, customTo: string) => {
  const now = new Date()
  if (preset === 'month') {
    return { from: dayIso(new Date(now.getFullYear(), now.getMonth(), 1)), to: dayIso(now) }
  }
  if (preset === 'custom') {
    return { from: customFrom, to: customTo }
  }
  const days = Number(preset)
  const start = new Date(now)
  start.setDate(start.getDate() - (days - 1))
  return { from: dayIso(start), to: dayIso(now) }
}

const Reports = () => {
  const { user } = useUserContext() as UserContextType
  const agencyPermissions = useAgencyPermissions()
  // QA 12 Dec — reports need ReadReports; denied roles get AccessDenied
  // without firing 403 report requests.
  const reportsDenied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ReadReports)
  const [from, setFrom] = useState(new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString().slice(0, 10))
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10))
  const [report, setReport] = useState<ReportService.ReportSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const agencyLabelId = useId()
  const carLabelId = useId()
  const groupLabelId = useId()
  const scopeLabelId = useId()
  const presetLabelId = useId()
  const [error, setError] = useState(false)
  const [suppliers, setSuppliers] = useState<bookcarsTypes.User[]>([])
  const [supplierId, setSupplierId] = useState('')
  const [effectiveSupplier, setEffectiveSupplier] = useState('')

  // GA-PAR-14 — builder state
  const [preset, setPreset] = useState<Preset>('month')
  const [customFrom, setCustomFrom] = useState(from)
  const [customTo, setCustomTo] = useState(to)
  const [cars, setCars] = useState<bookcarsTypes.Car[]>([])
  const [carsPartial, setCarsPartial] = useState(false)
  const [carId, setCarId] = useState('')
  const [groupBy, setGroupBy] = useState<bookcarsTypes.ReportGroupBy>(bookcarsTypes.ReportGroupBy.Car)
  const [scope, setScope] = useState<bookcarsTypes.ReportScope>(bookcarsTypes.ReportScope.All)
  const [compare, setCompare] = useState(false)
  const [builderResult, setBuilderResult] = useState<bookcarsTypes.ReportBuilderResult | null>(null)
  const [builderLoading, setBuilderLoading] = useState(false)
  const [builderError, setBuilderError] = useState(false)
  const [expandedKey, setExpandedKey] = useState('')
  const [drill, setDrill] = useState<bookcarsTypes.ReportDrilldownResult | null>(null)
  // R30 — fleet occupancy / per-car analytics + monthly owner value.
  const [fleet, setFleet] = useState<bookcarsTypes.FleetAnalyticsResult | null>(null)
  const [monthly, setMonthly] = useState<bookcarsTypes.MonthlyValueResult | null>(null)
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7))
  const [views, setViews] = useState<bookcarsTypes.ReportView[]>([])
  const [viewName, setViewName] = useState('')
  const [viewSaved, setViewSaved] = useState(false)
  // Builder/fleet/monthly live behind Advanced (28 Dec legibility):
  // the first screen is KPIs + formulas + best clients + one PDF door.
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [mainPreset, setMainPreset] = useState<Preset>('month')

  const runBuilder = useCallback(async (supplier: string, overrides?: Partial<{ preset: Preset, customFrom: string, customTo: string, carId: string, groupBy: bookcarsTypes.ReportGroupBy, compare: boolean, scope: bookcarsTypes.ReportScope }>) => {
    if (!supplier) {
      return
    }
    const p = overrides?.preset ?? preset
    const range = rangeForPreset(p, overrides?.customFrom ?? customFrom, overrides?.customTo ?? customTo)
    if (!range.from || !range.to) {
      return
    }
    setBuilderLoading(true)
    setBuilderError(false)
    setExpandedKey('')
    setDrill(null)
    try {
      const result = await ReportService.builder({
        from: range.from,
        to: range.to,
        groupBy: overrides?.groupBy ?? groupBy,
        carId: (overrides?.carId ?? carId) || undefined,
        compare: overrides?.compare ?? compare,
        scope: overrides?.scope ?? scope,
        supplier,
      })
      setBuilderResult(result)
      // R30: fleet analytics over the same period; a failure here
      // never hides the builder result.
      try {
        setFleet(await ReportService.fleetAnalytics(range.from, range.to, supplier))
      } catch {
        setFleet(null)
      }
    } catch {
      setBuilderError(true)
    } finally {
      setBuilderLoading(false)
    }
  }, [preset, customFrom, customTo, groupBy, carId, compare, scope])

  const runMonthly = useCallback(async (supplier: string, monthValue: string) => {
    if (!supplier || !/^\d{4}-\d{2}$/.test(monthValue)) {
      return
    }
    try {
      setMonthly(await ReportService.monthlyValue(monthValue, supplier))
    } catch {
      setMonthly(null)
    }
  }, [])

  const loadViews = useCallback(async (supplier: string) => {
    try {
      setViews(await ReportService.listViews(supplier || undefined))
    } catch {
      setViews([])
    }
  }, [])

  const userRef = React.useRef<bookcarsTypes.User | undefined>(undefined)
  const load = useCallback(async (u?: bookcarsTypes.User, range?: { from: string, to: string }) => {
    if (!u) {
      return
    }
    userRef.current = u
    if (u.type === bookcarsTypes.UserType.Staff && !agencyPermissions?.loaded) {
      return
    }
    if (reportsDenied) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(false)
    try {
      let selectedSupplier = supplierId
      if (helper.admin(u)) {
        const available = await SupplierService.getAllSuppliers()
        setSuppliers(available)
        selectedSupplier = selectedSupplier || available[0]?._id || ''
        setSupplierId(selectedSupplier)
      } else {
        // UIUX-roles 17 Dec: staff u._id is the staff user, not the agency;
        // reports scope to the agency supplier from the permission context.
        selectedSupplier = agencyPermissions?.supplier || u._id || ''
      }
      setEffectiveSupplier(selectedSupplier)
      if (!selectedSupplier) {
        setReport(null)
        return
      }
      setReport(await ReportService.summary(range?.from || from, range?.to || to, selectedSupplier))
      try {
        // R19: walk every page (was: silent 1,000-car cap).
        const carResult = await fetchAllPages((page, size) => CarService.getCars('', { suppliers: [selectedSupplier], includeAlreadyBookedCars: true, includeComingSoonCars: true }, page, size))
        setCars(carResult.rows || [])
        setCarsPartial(carResult.partial)
      } catch {
        setCars([])
      }
      void loadViews(selectedSupplier)
      void runBuilder(selectedSupplier)
    } catch {
      setError(true)
    } finally {
      setLoading(false)
    }
  }, [from, to, supplierId, loadViews, runBuilder, agencyPermissions?.loaded, agencyPermissions?.supplier, reportsDenied])

  React.useEffect(() => {
    if (agencyPermissions?.loaded && userRef.current) {
      void load(userRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agencyPermissions?.loaded])

  const exportReport = async () => {
    try {
      const blob = await ReportService.exportCsv(from, to, supplierId)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'gestion-auto-report.csv'
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      setError(true)
    }
  }

  const exportPdf = async () => {
    try {
      const blob = await ReportService.summaryPdf(from, to, supplierId || undefined)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'gestion-auto-report.pdf'
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      setError(true)
    }
  }

  const exportBuilder = async () => {
    const range = rangeForPreset(preset, customFrom, customTo)
    try {
      const blob = await ReportService.builderCsv({ from: range.from, to: range.to, groupBy, carId: carId || undefined, compare, scope, supplier: effectiveSupplier || undefined })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'gestion-auto-report-builder.csv'
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      setBuilderError(true)
    }
  }

  const downloadCarPdf = async (row: bookcarsTypes.ReportBuilderRow) => {
    const range = rangeForPreset(preset, customFrom, customTo)
    const targetCarId = row.carId || row.key
    try {
      const blob = await ReportService.carPdf(targetCarId, range.from, range.to, effectiveSupplier || undefined)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `gestion-auto-car-report-${targetCarId}.pdf`
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      setBuilderError(true)
    }
  }

  const toggleDrill = async (row: bookcarsTypes.ReportBuilderRow) => {
    if (expandedKey === row.key) {
      setExpandedKey('')
      setDrill(null)
      return
    }
    setExpandedKey(row.key)
    setDrill(null)
    const range = rangeForPreset(preset, customFrom, customTo)
    try {
      // F7 / W3 R-5 — the drill-down inherits the builder's scope.
      setDrill(await ReportService.drilldown({
        from: range.from, to: range.to, groupBy, carId: carId || undefined, compare, scope, supplier: effectiveSupplier || undefined, bucket: row.key,
      }))
    } catch {
      setBuilderError(true)
    }
  }

  const saveView = async () => {
    if (!viewName.trim()) {
      return
    }
    const range = rangeForPreset(preset, customFrom, customTo)
    try {
      await ReportService.createView({
        supplier: effectiveSupplier || undefined,
        name: viewName.trim(),
        config: {
          periodPreset: preset, from: range.from, to: range.to, carId: carId || undefined, groupBy, compare, scope,
        },
      })
      setViewName('')
      setViewSaved(true)
      void loadViews(effectiveSupplier)
    } catch {
      setBuilderError(true)
    }
  }

  const applyView = (view: bookcarsTypes.ReportView) => {
    const cfg = view.config
    const nextPreset = (cfg.periodPreset as Preset) || 'custom'
    const nextFrom = cfg.from || customFrom
    const nextTo = cfg.to || customTo
    // F7 / W3 R-5 — applying a view restores the scope it was saved
    // with (views saved before scopes existed have none → All).
    const nextScope = cfg.scope || bookcarsTypes.ReportScope.All
    setPreset(nextPreset)
    setCustomFrom(nextFrom)
    setCustomTo(nextTo)
    setCarId(cfg.carId || '')
    setGroupBy(cfg.groupBy)
    setCompare(!!cfg.compare)
    setScope(nextScope)
    void runBuilder(effectiveSupplier, {
      preset: nextPreset, customFrom: nextFrom, customTo: nextTo, carId: cfg.carId || '', groupBy: cfg.groupBy, compare: !!cfg.compare, scope: nextScope,
    })
  }

  const deleteView = async (view: bookcarsTypes.ReportView) => {
    if (!view._id) {
      return
    }
    try {
      await ReportService.deleteView(view._id, effectiveSupplier || undefined)
      void loadViews(effectiveSupplier)
    } catch {
      setBuilderError(true)
    }
  }

  const lang = UserService.getLanguage()
  strings.setLanguage(lang === 'ar' ? 'ar' : lang === 'fr' ? 'fr' : lang === 'es' ? 'es' : 'en')
  const value = (key: string) => {
    const metric = Number(report?.metrics[key])
    return Number.isFinite(metric) ? metric : 0
  }
  // Percent from an optional API field: unknown renders as a dash.
  // A null-only or undefined-only guard lets the other empty value
  // reach .toFixed and crash the page (26 Dec 2026 sweep).
  const pct = (amount: number | undefined | null) => (
    typeof amount === 'number' && Number.isFinite(amount) ? `${amount.toFixed(2)}%` : '\u2014'
  )
  const money = (n: number) => formatSharedAmount(n, report?.currency || env.CURRENCY)
  const bMoney = (n: number) => formatSharedAmount(n, builderResult?.currency || env.CURRENCY)
  const cards: Array<[string, string, string]> = [['revenueCollectedTrue', strings.REVENUE, strings.FORMULA_REVENUE], ['depositsCollected', strings.DEPOSITS, strings.FORMULA_DEPOSITS], ['receivable', strings.RECEIVABLE, strings.FORMULA_RECEIVABLE], ['expenses', strings.EXPENSES, strings.FORMULA_EXPENSES], ['estimatedMarginTrue', strings.MARGIN, strings.FORMULA_MARGIN]]
  // OpFix25 A: server row label first (trashed/deleted cars named);
  // local live-car lookup next; never the raw id.
  const carName = (row: bookcarsTypes.ReportBuilderRow) => {
    if (row.carName) return row.carName
    const car = cars.find((c) => c._id === (row.carId || row.key))
    return car ? (car.licensePlate ? `${car.name} · ${car.licensePlate}` : car.name) : strings.DELETED_CAR
  }
  const groupOptions: Array<{ v: bookcarsTypes.ReportGroupBy, label: string }> = [
    { v: bookcarsTypes.ReportGroupBy.Day, label: strings.GROUP_DAY },
    { v: bookcarsTypes.ReportGroupBy.Week, label: strings.GROUP_WEEK },
    { v: bookcarsTypes.ReportGroupBy.Month, label: strings.GROUP_MONTH },
    { v: bookcarsTypes.ReportGroupBy.Car, label: strings.GROUP_CAR },
  ]
  const scopeOptions: Array<{ v: bookcarsTypes.ReportScope, label: string }> = [
    { v: bookcarsTypes.ReportScope.All, label: strings.SCOPE_ALL },
    { v: bookcarsTypes.ReportScope.Cash, label: strings.SCOPE_CASH },
    { v: bookcarsTypes.ReportScope.Bank, label: strings.SCOPE_BANK },
  ]
  return (
    <Layout strict onLoad={load}>
      {reportsDenied ? <AccessDenied /> : (
      <div className="agency-dashboard">
        <Box className="agency-dashboard__heading">
          <div>
            <Typography component="h1" className="agency-dashboard__title">{strings.TITLE}<HelpIcon text={`${helpStrings.HELP_REPORTS_BASIS} ${helpStrings.DASH_HELP_REVENUE} ${helpStrings.DASH_HELP_DEPOSITS} ${helpStrings.DASH_HELP_MARGIN} ${helpStrings.DASH_HELP_UTILIZATION}`} /></Typography>
            <Typography>{strings.SUBTITLE}</Typography>
          </div>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            {helper.admin(user) && (
              <FormControl size="small" sx={{ minWidth: 220 }}>
                <InputLabel id={agencyLabelId}>{strings.AGENCY}</InputLabel>
                <Select label={strings.AGENCY} labelId={agencyLabelId} value={supplierId} onChange={(e) => { setSupplierId(e.target.value); setReport(null) }}>
                  {suppliers.map((supplier) => <MenuItem key={supplier._id} value={supplier._id}>{supplier.fullName}</MenuItem>)}
                </Select>
              </FormControl>
            )}
            {([
              ['month', strings.PRESET_MONTH],
              ['7', strings.PRESET_7],
              ['14', strings.PRESET_14],
              ['28', strings.PRESET_28],
              ['custom', strings.PRESET_CUSTOM],
            ] as const).map(([value, label]) => (
              <Chip
                key={value}
                label={label}
                color={mainPreset === value ? 'primary' : 'default'}
                variant={mainPreset === value ? 'filled' : 'outlined'}
                sx={{ minHeight: 40 }}
                onClick={() => {
                  setMainPreset(value)
                  if (value !== 'custom') {
                    const range = rangeForPreset(value, from, to)
                    setFrom(range.from)
                    setTo(range.to)
                    void load(user || undefined, range)
                  }
                }}
              />
            ))}
            {mainPreset === 'custom' && (<>
              <TextField size="small" type="date" label={strings.FROM} value={from} onChange={(e) => setFrom(e.target.value)} InputLabelProps={{ shrink: true }} />
              <TextField size="small" type="date" label={strings.TO} value={to} onChange={(e) => setTo(e.target.value)} InputLabelProps={{ shrink: true }} />
            </>)}
            <Button variant="text" startIcon={<RefreshRoundedIcon />} onClick={() => load(user || undefined)}>{strings.REFRESH}</Button>
            <Button variant="contained" startIcon={<DownloadRoundedIcon />} onClick={exportPdf} disabled={!report}>{strings.EXPORT_PDF}</Button>
            <Button variant="text" size="small" onClick={exportReport} disabled={!report}>{strings.EXPORT}</Button>
          </Box>
        </Box>
        {error && <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void load(user || undefined)}>{feedbackStrings.RETRY}</Button>}>{strings.ERROR}</Alert>}
        {carsPartial && <Alert severity="warning">{dashboardStrings.PARTIAL_DATA}</Alert>}
        {loading ? (
          <Box sx={{ p: 5, textAlign: 'center' }}><CircularProgress /><Typography>{strings.LOADING}</Typography></Box>
        ) : !report ? <Typography sx={{ p: 3 }}>{strings.EMPTY}</Typography> : (
          <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
            {cards.map(([key, label, formula]) => (
              <Box sx={{ flex: '1 1 160px', minWidth: 150 }} key={key}>
                <Card><CardContent><Typography color="text.secondary">{label}</Typography><Typography variant="h5" component="h2">{money(value(key))}</Typography><Typography color="text.secondary" variant="body2">{formula}</Typography>{key === 'revenueCollectedTrue' && value('rentRefunded') > 0 && (<Typography color="text.secondary">{strings.REFUNDED_INCL.replace('{amount}', money(value('rentRefunded')))}</Typography>)}{key === 'revenueCollectedTrue' && value('trashedCollected') !== 0 && (<Typography color="text.secondary">{strings.TRASHED_EXCLUDED.replace('{amount}', money(value('trashedCollected')))}</Typography>)}{key === 'estimatedMarginTrue' && value('otherIncome') !== 0 && (<Typography color="text.secondary">{strings.OTHER_INCOME_INCL.replace('{amount}', money(value('otherIncome')))}</Typography>)}{key === 'estimatedMarginTrue' && (value('unclassifiedManualIn') !== 0 || value('floatIn') !== 0) && (<Typography color="text.secondary">{strings.UNCLASSIFIED_EXCL.replace('{amount}', money(value('unclassifiedManualIn'))).replace('{float}', money(value('floatIn')))}</Typography>)}</CardContent></Card>
              </Box>
            ))}
            <Box sx={{ flex: '1 1 160px', minWidth: 150 }}>
              <Card><CardContent><Typography color="text.secondary">{strings.UTILIZATION}</Typography><Typography variant="h5" component="h2">{pct(value('utilizationPercent'))}</Typography><Typography color="text.secondary">{value('bookedVehicleDays')}/{value('fleetCapacityDays')} {strings.RENTED_DAYS} · {strings.UTILIZATION_DEFN}</Typography></CardContent></Card>
            </Box>
            <Box sx={{ flex: '1 1 160px', minWidth: 150 }}>
              <Card><CardContent><Typography color="text.secondary">{strings.COLLECTION_RATE}</Typography><Typography variant="h5" component="h2">{pct(value('collectionRatePct'))}</Typography><Typography color="text.secondary" variant="body2">{strings.FORMULA_COLLECTION}</Typography></CardContent></Card>
            </Box>
            <Box sx={{ flex: '1 1 160px', minWidth: 150 }}>
              <Card><CardContent><Typography color="text.secondary">{strings.AVG_PER_CONTRACT}</Typography><Typography variant="h5" component="h2">{money(value('avgPerContract'))}</Typography><Typography color="text.secondary" variant="body2">{strings.FORMULA_AVG_CONTRACT}</Typography></CardContent></Card>
            </Box>
            <Box sx={{ flex: '1 1 160px', minWidth: 150 }}>
              <Card><CardContent><Typography color="text.secondary">{strings.AVG_DAILY_RATE}</Typography><Typography variant="h5" component="h2">{money(value('avgDailyRate'))}</Typography><Typography color="text.secondary" variant="body2">{strings.FORMULA_AVG_DAILY}</Typography></CardContent></Card>
            </Box>
            <Box sx={{ width: '100%' }}>
              <Typography variant="h6" component="h2">{strings.BEST_CLIENTS}</Typography>
              <Typography color="text.secondary" variant="body2">{strings.BEST_CLIENTS_HELP}</Typography>
              {(report.bestClients || []).length === 0
                ? <Typography sx={{ mt: 1 }}>{strings.BEST_CLIENTS_EMPTY}</Typography>
                : (report.bestClients || []).map((client, index) => (
                  <MoneyCard
                    key={client.clientId}
                    title={<>{index + 1}. <bdi>{client.name || '—'}</bdi></>}
                    pairs={[{ label: strings.CONTRACTS, value: strings.CONTRACTS_COUNT.replace('{count}', String(client.contracts)) }]}
                    money={money(client.collected)}
                    moneyLabel={strings.COLLECTED_FORMULA.split('=')[0].trim()}
                  />
                ))}
            </Box>
            <Box sx={{ width: '100%' }}>
              {report.foreignTotals?.length ? <Typography>{strings.FOREIGN_TOTALS.replace('{list}', report.foreignTotals.map((f) => `${f.currency} \u2066${f.collectedTrue}/${f.contractAmount}\u2069`).join(' · '))}</Typography> : null}
              <Typography>{strings.CONTRACTS}: {value('contracts')} · {strings.INVOICES}: {value('invoiceCount')} · {strings.PAID_EXPENSES}: {money(value('paidExpenses'))} · {strings.NET_ACCRUED}: {money(value('accruedMarginTrue'))} · {report.timezone} · v{report.metricDictionaryVersion}</Typography>
            </Box>
          </Box>
        )}

        <Box sx={{ mt: 4 }}>
          <Button variant="outlined" onClick={() => setAdvancedOpen((open) => !open)} aria-expanded={advancedOpen}>
            {advancedOpen ? strings.ADVANCED_HIDE : strings.ADVANCED}
          </Button>
        </Box>
        {/* GA-PAR-14 — reports builder (advanced, collapsed by default) */}
        {advancedOpen && (
        <Box sx={{ mt: 4 }}>
          <Typography component="h2" variant="h6">{strings.BUILDER_TITLE}</Typography>
          <Typography>{strings.BUILDER_SUBTITLE}</Typography>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 2, alignItems: 'center' }}>
            <FormControl size="small" sx={{ minWidth: 160 }}>
              <InputLabel id={presetLabelId}>{strings.BUILDER_TITLE}</InputLabel>
              <Select labelId={presetLabelId} label={strings.BUILDER_TITLE} value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
                <MenuItem value="month">{strings.PRESET_MONTH}</MenuItem>
                <MenuItem value="7">{strings.PRESET_7}</MenuItem>
                <MenuItem value="14">{strings.PRESET_14}</MenuItem>
                <MenuItem value="28">{strings.PRESET_28}</MenuItem>
                <MenuItem value="custom">{strings.PRESET_CUSTOM}</MenuItem>
              </Select>
            </FormControl>
            {preset === 'custom' && (
              <>
                <TextField size="small" type="date" label={strings.FROM} value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} InputLabelProps={{ shrink: true }} />
                <TextField size="small" type="date" label={strings.TO} value={customTo} onChange={(e) => setCustomTo(e.target.value)} InputLabelProps={{ shrink: true }} />
              </>
            )}
            <FormControl size="small" sx={{ minWidth: 200 }}>
              <InputLabel id={carLabelId}>{strings.CAR_SCOPE}</InputLabel>
              <Select labelId={carLabelId} label={strings.CAR_SCOPE} value={carId} onChange={(e) => setCarId(e.target.value)}>
                <MenuItem value="">{strings.ALL_CARS}</MenuItem>
                {cars.map((car) => <MenuItem key={car._id} value={car._id}>{car.licensePlate ? `${car.name} · ${car.licensePlate}` : car.name}</MenuItem>)}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 140 }}>
              <InputLabel id={groupLabelId}>{strings.GROUP_BY}</InputLabel>
              <Select labelId={groupLabelId} label={strings.GROUP_BY} value={groupBy} onChange={(e) => setGroupBy(e.target.value as bookcarsTypes.ReportGroupBy)}>
                {groupOptions.map((o) => <MenuItem key={o.v} value={o.v}>{o.label}</MenuItem>)}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 140 }}>
              <InputLabel id={scopeLabelId}>{strings.SCOPE}</InputLabel>
              <Select labelId={scopeLabelId} label={strings.SCOPE} value={scope} onChange={(e) => setScope(e.target.value as bookcarsTypes.ReportScope)}>
                {scopeOptions.map((o) => <MenuItem key={o.v} value={o.v}>{o.label}</MenuItem>)}
              </Select>
            </FormControl>
            <FormControlLabel control={<Checkbox checked={compare} onChange={(e) => setCompare(e.target.checked)} />} label={strings.COMPARE} />
            <Button variant="contained" onClick={() => runBuilder(effectiveSupplier)}>{strings.RUN_BUILDER}</Button>
            <Button variant="outlined" startIcon={<DownloadRoundedIcon />} onClick={exportBuilder} disabled={!builderResult}>{strings.EXPORT_BUILDER}</Button>
          </Box>

          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 2, alignItems: 'center' }}>
            <Typography variant="subtitle1">{strings.SAVED_VIEWS}</Typography>
            <TextField size="small" label={strings.VIEW_NAME} value={viewName} onChange={(e) => { setViewName(e.target.value); setViewSaved(false) }} />
            <Button variant="outlined" onClick={saveView} disabled={!viewName.trim()}>{strings.SAVE_VIEW}</Button>
            {viewSaved && <Typography>{strings.VIEW_SAVED}</Typography>}
            {views.length === 0 ? <Typography>{strings.NO_VIEWS}</Typography> : views.map((view) => (
              <Box key={view._id} sx={{ display: 'flex', gap: 0.5, alignItems: 'center' }}>
                <Typography>{view.name}</Typography>
                <Button size="small" onClick={() => applyView(view)}>{strings.APPLY_VIEW}</Button>
                <Button size="small" color="error" onClick={() => deleteView(view)}>{strings.DELETE_VIEW}</Button>
              </Box>
            ))}
          </Box>

          {builderError && <Alert severity="error" sx={{ mt: 2 }}>{strings.BUILDER_ERROR}</Alert>}
          {builderLoading ? (
            <Box sx={{ p: 4, textAlign: 'center' }}><CircularProgress /><Typography>{strings.LOADING}</Typography></Box>
          ) : !builderResult ? <Typography sx={{ p: 2 }}>{strings.BUILDER_EMPTY}</Typography> : (
            <TableContainer sx={{ overflowX: 'auto', mt: 2 }}>
              <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>{strings.COL_KEY}</TableCell>
                  <TableCell align="right">{strings.COL_AMOUNT}</TableCell>
                  <TableCell align="right">{strings.COL_COLLECTED}</TableCell>
                  <TableCell align="right">{strings.COL_REMAINING}</TableCell>
                  <TableCell align="right">{strings.COL_EXPENSES}</TableCell>
                  <TableCell align="right">{strings.COL_NET}</TableCell>
                  <TableCell align="right">{strings.COL_BOOKINGS}</TableCell>
                  <TableCell align="right">{strings.COL_OCCUPANCY}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {builderResult.rows.map((row) => (
                  <React.Fragment key={row.key}>
                    <TableRow hover onClick={() => toggleDrill(row)} sx={{ cursor: 'pointer' }}>
                      <TableCell>{builderResult.groupBy === bookcarsTypes.ReportGroupBy.Car ? carName(row) : row.key}{builderResult.groupBy === bookcarsTypes.ReportGroupBy.Car && (
                        <Button size="small" sx={{ ms: 1 }} onClick={(e) => { e.stopPropagation(); void downloadCarPdf(row) }}>{strings.CAR_PDF}</Button>
                      )}</TableCell>
                      <TableCell align="right">{bMoney(row.contractAmount)}</TableCell>
                      <TableCell align="right">{bMoney(row.collectedTrue ?? row.collected)}</TableCell>
                      <TableCell align="right">{bMoney(row.remaining)}</TableCell>
                      <TableCell align="right">{bMoney(row.expenses)}</TableCell>
                      <TableCell align="right">{bMoney(row.net)}</TableCell>
                      <TableCell align="right">{row.bookingsCount}</TableCell>
                      <TableCell align="right">{pct(row.occupancyPct)}</TableCell>
                    </TableRow>
                    {expandedKey === row.key && (
                      <TableRow>
                        <TableCell colSpan={8}>
                          {!drill ? <CircularProgress size={18} /> : (
                            <Box>
                              <Typography>
                                {strings.DRILL_BOOKINGS}: {drill.bookings.map((b) => `${b.reference || b.id.slice(-8)} (\u2066${bMoney(b.contractAmount)} / ${bMoney(b.collected)} / ${bMoney(b.remaining)}\u2069)`).join(' · ') || strings.DRILL_EMPTY}
                              </Typography>
                              <Typography>
                                {strings.DRILL_PAYMENTS}: {drill.payments.map((p) => `${p.id.slice(-8)} (${bMoney(p.amount)})`).join(' · ') || strings.DRILL_EMPTY}
                              </Typography>
                              <Typography>
                                {strings.DRILL_EXPENSES}: {drill.expenses.map((e) => `${e.id.slice(-8)} (${bMoney(e.amount)})`).join(' · ') || strings.DRILL_EMPTY}
                              </Typography>
                            </Box>
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                ))}
                <TableRow>
                  <TableCell><strong>{strings.TOTAL}</strong></TableCell>
                  <TableCell align="right"><strong>{bMoney(builderResult.totals.contractAmount)}</strong></TableCell>
                  <TableCell align="right"><strong>{bMoney(builderResult.totals.collectedTrue ?? builderResult.totals.collected)}</strong></TableCell>
                  <TableCell align="right"><strong>{bMoney(builderResult.totals.remaining)}</strong></TableCell>
                  <TableCell align="right"><strong>{bMoney(builderResult.totals.expenses)}</strong></TableCell>
                  <TableCell align="right"><strong>{bMoney(builderResult.totals.net)}</strong></TableCell>
                  <TableCell align="right"><strong>{builderResult.totals.bookingsCount}</strong></TableCell>
                  <TableCell align="right"><strong>{pct(builderResult.totals.occupancyPct)}</strong></TableCell>
                </TableRow>
              </TableBody>
            </Table>
            </TableContainer>
          )}
          {builderResult && (
            <Typography sx={{ mt: 1 }}>
              {strings.COLLECTED_FORMULA} · {strings.PAID_EXPENSES}: {bMoney(builderResult.totals.paidExpenses)} · {strings.NET_ACCRUED}: {bMoney(builderResult.totals.netAccruedTrue ?? builderResult.totals.netAccrued)}{builderResult.foreignTotals?.length ? ` · ${strings.FOREIGN_TOTALS.replace('{list}', builderResult.foreignTotals.map((f) => `${f.currency} \u2066${f.collectedTrue}/${f.contractAmount}\u2069`).join(' · '))}` : ''}{builderResult.totals.trashedCollected ? ` · ${strings.TRASHED_EXCLUDED.replace('{amount}', bMoney(builderResult.totals.trashedCollected))}` : ''}
            </Typography>
          )}

          {/* R30 — fleet occupancy headline + per-car table (idle cars included) */}
          {fleet && (
            <Box sx={{ mt: 3 }}>
              <Typography variant="h6">{strings.FLEET_TITLE}</Typography>
              <Typography>{strings.FLEET_SUBTITLE}</Typography>
              <Typography sx={{ mt: 1 }}>
                {strings.FLEET_OCCUPANCY}: <strong>{pct(fleet.fleetOccupancyPct)}</strong>
                {' '}({fleet.rentedCarDays}/{fleet.availableCarDays} {strings.RENTED_DAYS}) · {strings.IDLE_CARS}: {fleet.idleCars}/{fleet.fleetSize}{fleet.excludedTrashedCar && fleet.excludedTrashedCar.collected ? ` · ${strings.EXCLUDED_TRASHED_CAR.replace('{amount}', bMoney(fleet.excludedTrashedCar.collected))}` : ''}
              </Typography>
              <TableContainer sx={{ overflowX: 'auto', mt: 1 }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>{strings.COL_CAR}</TableCell>
                      <TableCell align="right">{strings.COL_BOOKINGS}</TableCell>
                      <TableCell align="right">{strings.RENTED_DAYS}</TableCell>
                      <TableCell align="right">{strings.COL_OCCUPANCY}</TableCell>
                      <TableCell align="right">{strings.COL_COLLECTED}</TableCell>
                      <TableCell align="right">{strings.COL_EXPENSES}</TableCell>
                      <TableCell align="right">{strings.COL_NET}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {fleet.rows.map((row) => (
                      <TableRow key={row.carId} hover>
                        <TableCell>{row.carName || strings.DELETED_CAR}</TableCell>
                        <TableCell align="right">{row.bookingsCount}</TableCell>
                        <TableCell align="right">{row.rentedDays}/{fleet.periodDays}</TableCell>
                        <TableCell align="right">{pct(row.occupancyPct)}</TableCell>
                        <TableCell align="right">{bMoney(row.collected)}</TableCell>
                        <TableCell align="right">{bMoney(row.expenses)}</TableCell>
                        <TableCell align="right">{bMoney(row.net)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </Box>
          )}

          {/* R30 — monthly owner value summary (renewal proof) */}
          <Box sx={{ mt: 3 }}>
            <Typography variant="h6">{strings.MONTHLY_TITLE}</Typography>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 1, alignItems: 'center' }}>
              <TextField size="small" type="month" label={strings.MONTH} value={month} onChange={(e) => setMonth(e.target.value)} InputLabelProps={{ shrink: true }} />
              <Button variant="contained" onClick={() => runMonthly(effectiveSupplier, month)}>{strings.RUN_MONTHLY}</Button>
            </Box>
            {monthly && (
              <Box sx={{ mt: 1 }}>
                <Typography>
                  {monthly.month}: {strings.COL_BOOKINGS} {monthly.current.bookings} · {strings.COL_COLLECTED} {bMoney(monthly.current.collected)} · {strings.COL_NET} {bMoney(monthly.current.net)} · {strings.FLEET_OCCUPANCY} {pct(monthly.current.fleetOccupancyPct)}
                </Typography>
                <Typography>
                  {strings.VS_PREVIOUS} ({monthly.previousMonth}): {strings.COL_COLLECTED} {pct(monthly.deltas.collected.deltaPct)} · {strings.COL_BOOKINGS} {pct(monthly.deltas.bookings.deltaPct)}
                </Typography>
                {monthly.topCar && (
                  <Typography>{strings.TOP_CAR}: {monthly.topCar.carName} — {bMoney(monthly.topCar.collected)} ({pct(monthly.topCar.occupancyPct)})</Typography>
                )}
              </Box>
            )}
          </Box>
          {builderResult?.comparison && (
            <Box sx={{ mt: 2 }}>
              <Typography variant="subtitle1">{strings.PREVIOUS}: {builderResult.comparison.previousFrom.slice(0, 10)} → {builderResult.comparison.previousTo.slice(0, 10)}</Typography>
              {Object.entries(builderResult.comparison.deltas).map(([metric, d]) => (
                <Typography key={metric}>
                  {metric}: {strings.PREVIOUS} {metric === 'bookingsCount' ? String(d.previous) : bMoney(d.previous)} · {strings.DELTA} {metric === 'bookingsCount' ? String(d.delta) : bMoney(d.delta)}{typeof d.deltaPct === 'number' && Number.isFinite(d.deltaPct) ? ` (${pct(d.deltaPct)})` : ''}
                </Typography>
              ))}
            </Box>
          )}
        </Box>
        )}
      </div>
      )}
    </Layout>
  )
}
export default Reports
