import React, { useCallback, useEffect, useState } from 'react'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControl, FormControlLabel, InputLabel, MenuItem, Select, Switch,
  TextField, Typography,
} from '@mui/material'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import * as bookcarsTypes from ':bookcars-types'
import Layout from '@/components/Layout'
import AccessDenied from '@/components/AccessDenied'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import * as PricingCatalogService from '@/services/PricingCatalogService'
import * as CarService from '@/services/CarService'
import { fetchAllPages } from '@/utils/fetchAllPages'
import * as UserService from '@/services/UserService'
import { strings } from '@/lang/pricing-catalog'
import { formatAmount } from '@/utils/format'

/**
 * R36 money growth — promo codes + extras catalogue admin.
 * Read = ReadFleet, mutate = ManageFleet (Owner/Manager), the
 * same fleet-pricing capabilities the backend enforces.
 */
const PricingCatalog = () => {
  const agencyPermissions = useAgencyPermissions()
  const denied = !!agencyPermissions?.loaded && !agencyPermissions.can(AgencyPermission.ReadFleet)
  const canManage = !agencyPermissions || !agencyPermissions.loaded || agencyPermissions.can(AgencyPermission.ManageFleet)
  const supplierScope = agencyPermissions?.supplier || undefined
  const language = UserService.getLanguage()

  const [promos, setPromos] = useState<bookcarsTypes.PromoCode[]>([])
  const [cars, setCars] = useState<bookcarsTypes.Car[]>([])
  const [extras, setExtras] = useState<bookcarsTypes.RentalExtra[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  // promo form
  const [promoOpen, setPromoOpen] = useState(false)
  const [promoEditId, setPromoEditId] = useState<string | null>(null)
  const [pCode, setPCode] = useState('')
  const [pKind, setPKind] = useState<'percent' | 'fixed'>('percent')
  const [pValue, setPValue] = useState('')
  const [pValidFrom, setPValidFrom] = useState('')
  const [pValidTo, setPValidTo] = useState('')
  const [pUsageCap, setPUsageCap] = useState('')
  const [pPerClientCap, setPPerClientCap] = useState('')
  const [pMinDays, setPMinDays] = useState('')
  const [pMinAmount, setPMinAmount] = useState('')
  const [pCategories, setPCategories] = useState<string[]>([])
  const [pCarIds, setPCarIds] = useState<string[]>([])
  const [pActive, setPActive] = useState(true)

  // extra form
  const [extraOpen, setExtraOpen] = useState(false)
  const [extraEditId, setExtraEditId] = useState<string | null>(null)
  const [eName, setEName] = useState({ fr: '', ar: '', en: '', es: '' })
  const [ePrice, setEPrice] = useState('')
  const [eMode, setEMode] = useState<'perDay' | 'perRental'>('perDay')
  const [eStock, setEStock] = useState('')
  const [eActive, setEActive] = useState(true)

  const load = useCallback(async () => {
    if (denied) {
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError(false)
    try {
      const [promoRows, extraRows, carRows] = await Promise.all([
        PricingCatalogService.listPromos(supplierScope),
        PricingCatalogService.listExtras(supplierScope),
        supplierScope
          ? fetchAllPages((page, size) => CarService.getCars('', {
            suppliers: [supplierScope],
            includeAlreadyBookedCars: true,
            includeComingSoonCars: true,
          }, page, size)).then((result) => result.rows).catch(() => [])
          : Promise.resolve([]),
      ])
      setPromos(promoRows)
      setExtras(extraRows)
      setCars(carRows)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [denied, supplierScope])

  useEffect(() => {
 void load()
}, [load])

  const runAction = async (action: () => Promise<unknown>, okMessage: string) => {
    setBusy(true)
    setActionError('')
    setNotice('')
    try {
      await action()
      setNotice(okMessage)
      await load()
      return true
    } catch (err) {
      const body = (err as { response?: { data?: unknown } })?.response?.data
      setActionError(typeof body === 'string' ? body : strings.ACTION_ERROR)
      return false
    } finally {
      setBusy(false)
    }
  }

  const openPromo = (promo?: bookcarsTypes.PromoCode) => {
    setPromoEditId(promo?._id || null)
    setPCode(promo?.code || '')
    setPKind(promo?.kind || 'percent')
    setPValue(promo ? String(promo.value) : '')
    setPValidFrom(promo?.validFrom ? String(promo.validFrom).slice(0, 10) : '')
    setPValidTo(promo?.validTo ? String(promo.validTo).slice(0, 10) : '')
    setPUsageCap(promo?.usageCap ? String(promo.usageCap) : '')
    setPPerClientCap(promo?.perClientCap ? String(promo.perClientCap) : '')
    setPMinDays(promo?.minDays ? String(promo.minDays) : '')
    setPMinAmount(promo?.minAmount ? String(promo.minAmount) : '')
    setPCategories(promo?.categories || [])
    setPCarIds((promo?.carIds || []).map((id) => String(id)))
    setPActive(promo?.active !== false)
    setPromoOpen(true)
  }

  const savePromo = async () => {
    const numOrNull = (value: string) => (value.trim() === '' ? null : Number(value))
    const payload: Record<string, unknown> = {
      code: pCode.trim().toUpperCase(),
      kind: pKind,
      value: Number(pValue),
      validFrom: pValidFrom || null,
      validTo: pValidTo || null,
      usageCap: numOrNull(pUsageCap),
      perClientCap: numOrNull(pPerClientCap),
      minDays: numOrNull(pMinDays),
      minAmount: numOrNull(pMinAmount),
      categories: pCategories,
      carIds: pCarIds,
      active: pActive,
      ...(supplierScope ? { supplier: supplierScope } : {}),
    }
    const ok = await runAction(
      () => (promoEditId
        ? PricingCatalogService.updatePromo(promoEditId, payload)
        : PricingCatalogService.createPromo(payload)),
      strings.SAVED,
    )
    if (ok) {
setPromoOpen(false)
}
  }

  const openExtra = (extra?: bookcarsTypes.RentalExtra) => {
    setExtraEditId(extra?._id || null)
    setEName({
      fr: extra?.name.fr || '', ar: extra?.name.ar || '',
      en: extra?.name.en || '', es: extra?.name.es || '',
    })
    setEPrice(extra ? String(extra.price) : '')
    setEMode(extra?.pricingMode || 'perDay')
    setEStock(extra?.stock === null || extra?.stock === undefined ? '' : String(extra.stock))
    setEActive(extra?.active !== false)
    setExtraOpen(true)
  }

  const saveExtra = async () => {
    const payload: Record<string, unknown> = {
      name: eName,
      price: Number(ePrice),
      pricingMode: eMode,
      stock: eStock.trim() === '' ? null : Number(eStock),
      active: eActive,
      ...(supplierScope ? { supplier: supplierScope } : {}),
    }
    const ok = await runAction(
      () => (extraEditId
        ? PricingCatalogService.updateExtra(extraEditId, payload)
        : PricingCatalogService.createExtra(payload)),
      strings.SAVED,
    )
    if (ok) {
setExtraOpen(false)
}
  }

  const extraName = (extra: bookcarsTypes.RentalExtra) => (
    extra.name[language as 'fr' | 'ar' | 'en' | 'es'] || extra.name.fr || extra.name.en || ''
  )

  if (denied) {
    return (
      <Layout>
        <AccessDenied />
      </Layout>
    )
  }

  return (
    <Layout>
      <Box sx={{ p: 2, maxWidth: 1100, margin: '0 auto' }}>
        <Typography variant="h5">{strings.TITLE}</Typography>
        <Typography variant="body2" sx={{ mb: 1 }}>{strings.SUBTITLE}</Typography>
        <Alert severity="info" sx={{ mb: 2 }}>{strings.DURATION_NOTE}</Alert>
        {notice && <Alert severity="success" sx={{ mb: 2 }}>{notice}</Alert>}
        {actionError && <Alert severity="error" sx={{ mb: 2 }}>{actionError}</Alert>}
        {loadError && <Alert severity="error" sx={{ mb: 2 }}>{strings.ERROR}</Alert>}
        <Button startIcon={<RefreshRoundedIcon />} onClick={() => void load()} disabled={loading}>
          {strings.REFRESH}
        </Button>
        {loading ? (
          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', mt: 2 }}>
            <CircularProgress size={20} />
            <span>{strings.LOADING}</span>
          </Box>
        ) : (
          <>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 3 }}>
              <Typography variant="h6">{strings.PROMOS}</Typography>
              {canManage && (
                <Button startIcon={<AddRoundedIcon />} variant="contained" onClick={() => openPromo()}>
                  {strings.NEW_PROMO}
                </Button>
              )}
            </Box>
            {promos.length === 0 && <Typography variant="body2">{strings.EMPTY_PROMOS}</Typography>}
            {promos.map((promo) => (
              <Box key={promo._id} sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
                <strong>{promo.code}</strong>
                <span>{promo.kind === 'percent' ? `${promo.value} %` : formatAmount(promo.value)}</span>
                <Chip size="small" label={`${strings.USAGE}: ${promo.usageCount}${promo.usageCap ? ` / ${promo.usageCap}` : ''}`} />
                {!!promo.carIds?.length && <Chip size="small" variant="outlined" label={`${strings.CARS}: ${promo.carIds.length}`} />}
                {!!promo.categories?.length && <Chip size="small" variant="outlined" label={`${strings.CATEGORIES}: ${promo.categories.join(', ')}`} />}
                {promo.validTo && <span>{`${strings.VALID_TO} ${String(promo.validTo).slice(0, 10)}`}</span>}
                <Chip size="small" color={promo.active ? 'success' : 'default'} label={strings.ACTIVE} variant={promo.active ? 'filled' : 'outlined'} />
                {canManage && (
                  <>
                    <Button size="small" onClick={() => openPromo(promo)}>{strings.EDIT}</Button>
                    <Button
                      size="small"
                      color="error"
                      disabled={busy}
                      onClick={() => void runAction(() => PricingCatalogService.deletePromo(promo._id!), strings.DELETED)}
                    >
                      {strings.DELETE}
                    </Button>
                  </>
                )}
              </Box>
            ))}

            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 4 }}>
              <Typography variant="h6">{strings.EXTRAS}</Typography>
              {canManage && (
                <Button startIcon={<AddRoundedIcon />} variant="contained" onClick={() => openExtra()}>
                  {strings.NEW_EXTRA}
                </Button>
              )}
            </Box>
            {extras.length === 0 && <Typography variant="body2">{strings.EMPTY_EXTRAS}</Typography>}
            {extras.map((extra) => (
              <Box key={extra._id} sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', py: 1, borderBottom: '1px solid', borderColor: 'divider' }}>
                <strong>{extraName(extra)}</strong>
                <span>{`${formatAmount(extra.price)} ${extra.pricingMode === 'perDay' ? strings.PER_DAY : strings.PER_RENTAL}`}</span>
                {typeof extra.stock === 'number' && <Chip size="small" label={`${strings.STOCK}: ${extra.stock}`} />}
                <Chip size="small" color={extra.active ? 'success' : 'default'} label={strings.ACTIVE} variant={extra.active ? 'filled' : 'outlined'} />
                {canManage && (
                  <>
                    <Button size="small" onClick={() => openExtra(extra)}>{strings.EDIT}</Button>
                    <Button
                      size="small"
                      color="error"
                      disabled={busy}
                      onClick={() => void runAction(() => PricingCatalogService.deleteExtra(extra._id!), strings.DELETED)}
                    >
                      {strings.DELETE}
                    </Button>
                  </>
                )}
              </Box>
            ))}
          </>
        )}
      </Box>

      <Dialog open={promoOpen} onClose={() => setPromoOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.NEW_PROMO}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 2 }}>
          <TextField label={strings.CODE} value={pCode} onChange={(e) => setPCode(e.target.value.toUpperCase())} />
          <FormControl fullWidth>
            <InputLabel>{strings.KIND}</InputLabel>
            <Select label={strings.KIND} value={pKind} onChange={(e) => setPKind(e.target.value as 'percent' | 'fixed')}>
              <MenuItem value="percent">{strings.PERCENT}</MenuItem>
              <MenuItem value="fixed">{strings.FIXED}</MenuItem>
            </Select>
          </FormControl>
          <TextField label={strings.VALUE} type="number" value={pValue} onChange={(e) => setPValue(e.target.value)} />
          <TextField label={strings.VALID_FROM} type="date" InputLabelProps={{ shrink: true }} value={pValidFrom} onChange={(e) => setPValidFrom(e.target.value)} />
          <TextField label={strings.VALID_TO} type="date" InputLabelProps={{ shrink: true }} value={pValidTo} onChange={(e) => setPValidTo(e.target.value)} />
          <TextField label={strings.USAGE_CAP} type="number" value={pUsageCap} onChange={(e) => setPUsageCap(e.target.value)} />
          <TextField label={strings.PER_CLIENT_CAP} type="number" value={pPerClientCap} onChange={(e) => setPPerClientCap(e.target.value)} />
          <TextField label={strings.MIN_DAYS} type="number" value={pMinDays} onChange={(e) => setPMinDays(e.target.value)} />
          <TextField label={strings.MIN_AMOUNT} type="number" value={pMinAmount} onChange={(e) => setPMinAmount(e.target.value)} />
          <FormControl fullWidth>
            <InputLabel>{strings.CARS}</InputLabel>
            <Select
              multiple
              label={strings.CARS}
              value={pCarIds}
              onChange={(e) => setPCarIds(e.target.value as string[])}
              renderValue={(selected) => (selected as string[]).map((id) => {
                const car = cars.find((row) => row._id === id)
                return car ? `${car.name}${car.licensePlate ? ` (${car.licensePlate})` : ''}` : id
              }).join(', ')}
            >
              {cars.map((car) => (
                <MenuItem key={car._id} value={car._id}>
                  {car.name}{car.licensePlate ? ` (${car.licensePlate})` : ''}
                </MenuItem>
              ))}
              {pCarIds.filter((id) => !cars.some((car) => car._id === id)).map((id) => (
                <MenuItem key={id} value={id}>{id}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl fullWidth>
            <InputLabel>{strings.CATEGORIES}</InputLabel>
            <Select
              multiple
              label={strings.CATEGORIES}
              value={pCategories}
              onChange={(e) => setPCategories(e.target.value as string[])}
            >
              {Object.values(bookcarsTypes.CarRange).map((range) => (
                <MenuItem key={range} value={range}>{range}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControlLabel
            control={<Switch checked={pActive} onChange={(e) => setPActive(e.target.checked)} />}
            label={strings.ACTIVE}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPromoOpen(false)}>{strings.CANCEL}</Button>
          <Button variant="contained" disabled={busy || !pCode.trim() || !pValue} onClick={() => void savePromo()}>
            {strings.SAVE}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={extraOpen} onClose={() => setExtraOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{strings.NEW_EXTRA}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 2 }}>
          <TextField label={strings.NAME_FR} value={eName.fr} onChange={(e) => setEName({ ...eName, fr: e.target.value })} />
          <TextField label={strings.NAME_AR} value={eName.ar} onChange={(e) => setEName({ ...eName, ar: e.target.value })} />
          <TextField label={strings.NAME_EN} value={eName.en} onChange={(e) => setEName({ ...eName, en: e.target.value })} />
          <TextField label={strings.NAME_ES} value={eName.es} onChange={(e) => setEName({ ...eName, es: e.target.value })} />
          <TextField label={strings.PRICE} type="number" value={ePrice} onChange={(e) => setEPrice(e.target.value)} />
          <FormControl fullWidth>
            <InputLabel>{strings.PRICING_MODE}</InputLabel>
            <Select label={strings.PRICING_MODE} value={eMode} onChange={(e) => setEMode(e.target.value as 'perDay' | 'perRental')}>
              <MenuItem value="perDay">{strings.PER_DAY}</MenuItem>
              <MenuItem value="perRental">{strings.PER_RENTAL}</MenuItem>
            </Select>
          </FormControl>
          <TextField label={strings.STOCK} type="number" value={eStock} onChange={(e) => setEStock(e.target.value)} />
          <FormControlLabel
            control={<Switch checked={eActive} onChange={(e) => setEActive(e.target.checked)} />}
            label={strings.ACTIVE}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setExtraOpen(false)}>{strings.CANCEL}</Button>
          <Button variant="contained" disabled={busy || !ePrice} onClick={() => void saveExtra()}>
            {strings.SAVE}
          </Button>
        </DialogActions>
      </Dialog>
    </Layout>
  )
}

export default PricingCatalog
