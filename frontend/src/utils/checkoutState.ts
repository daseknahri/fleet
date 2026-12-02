// R9-09 - checkout-state resolution, shared by Checkout, Car (BOOK),
// SignIn (post-login return) and NoMatch (recovery path).
//
// The checkout inputs used to live in router state + a tab-scoped
// sessionStorage backup only (R2-A03). sessionStorage dies with the tab,
// so a refresh after reopening the tab - or arriving from a shared link -
// still landed on the dead-end page. The checkout URL now carries the
// selection too, exactly like /search already does:
//   URL query -> router state -> sessionStorage backup.
// A refresh, a reopened tab, back/forward and a shared link all restore.
//
// Pure functions only (no DOM access except the two read* helpers, which
// fail soft when storage is unavailable) so the resolution is unit
// checkable without a browser.

export interface CheckoutState {
  carId: string
  pickupLocationId: string
  dropOffLocationId: string
  from: Date
  to: Date
}

export type CheckoutStateInput = {
  carId?: unknown
  pickupLocationId?: unknown
  dropOffLocationId?: unknown
  from?: unknown
  to?: unknown
}

const CHECKOUT_STORAGE_KEY = 'bc-checkout-state'

const parseDate = (value: unknown): Date | null => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value === 'number' || (typeof value === 'string' && value)) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? null : date
  }
  return null
}

const parseId = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

export const parseCheckoutState = (raw: CheckoutStateInput | null | undefined): CheckoutState | null => {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const carId = parseId(raw.carId)
  const pickupLocationId = parseId(raw.pickupLocationId)
  const dropOffLocationId = parseId(raw.dropOffLocationId)
  const from = parseDate(raw.from)
  const to = parseDate(raw.to)
  if (!carId || !pickupLocationId || !dropOffLocationId || !from || !to) {
    return null
  }
  return { carId, pickupLocationId, dropOffLocationId, from, to }
}

export const resolveCheckoutState = (opts: {
  routerState?: unknown
  searchParams?: URLSearchParams | null
  storageRaw?: string | null
}): CheckoutState | null => {
  if (opts.searchParams) {
    const fromUrl = parseCheckoutState({
      carId: opts.searchParams.get('carId'),
      pickupLocationId: opts.searchParams.get('pickupLocationId'),
      dropOffLocationId: opts.searchParams.get('dropOffLocationId'),
      from: opts.searchParams.get('from'),
      to: opts.searchParams.get('to'),
    })
    if (fromUrl) {
      return fromUrl
    }
  }
  const fromRouter = parseCheckoutState(opts.routerState as CheckoutStateInput)
  if (fromRouter) {
    return fromRouter
  }
  if (opts.storageRaw) {
    try {
      const fromStorage = parseCheckoutState(JSON.parse(opts.storageRaw))
      if (fromStorage) {
        return fromStorage
      }
    } catch {
      // Corrupted storage counts as missing.
    }
  }
  return null
}

export const buildCheckoutSearch = (state: CheckoutStateInput): string => {
  const parsed = parseCheckoutState(state)
  if (!parsed) {
    return ''
  }
  const query = new URLSearchParams({
    carId: parsed.carId,
    pickupLocationId: parsed.pickupLocationId,
    dropOffLocationId: parsed.dropOffLocationId,
    from: parsed.from.toISOString(),
    to: parsed.to.toISOString(),
  })
  return `?${query.toString()}`
}

export const buildSearchPath = (state: CheckoutState): string => {
  const query = new URLSearchParams({
    pickupLocationId: state.pickupLocationId,
    dropOffLocationId: state.dropOffLocationId,
    from: state.from.toISOString(),
    to: state.to.toISOString(),
  })
  return `/search?${query.toString()}`
}

export const readCheckoutBackupRaw = (): string | null => {
  try {
    if (typeof sessionStorage === 'undefined') {
      return null
    }
    return sessionStorage.getItem(CHECKOUT_STORAGE_KEY)
  } catch {
    return null
  }
}

export const readCheckoutBackup = (): CheckoutState | null => {
  const raw = readCheckoutBackupRaw()
  if (!raw) {
    return null
  }
  try {
    return parseCheckoutState(JSON.parse(raw))
  } catch {
    return null
  }
}
