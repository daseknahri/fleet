import * as bookcarsTypes from ':bookcars-types'
import CurrencyConverter, { currencies } from ':currency-converter'

// Arabic bidi fix (22 Dec 2026): the space thousand-separator is a
// bidi-neutral character, so inside an RTL sentence the digit groups
// of "2 700 MAD" reorder visually ("700 2") and a date's parts
// scramble the same way. Wrap Arabic amounts/numbers in a left-to-
// right isolate (U+2066..U+2069) so the whole token keeps its
// logical order wherever it is embedded. Other languages are
// byte-identical to before. UI strings only: no backend caller
// formats money with this helper (PDF/email use their own path).
export const isolateLtr = (text: string, language: string): string => (
  language?.startsWith('ar') ? `\u2066${text}\u2069` : text
)

// Unknown amount (undefined/null/NaN/Infinity/non-number from an
// optional API field) renders as a dash: never crash the page with
// undefined.toFixed (update-booking, 26 Dec 2026), never a false 0,
// never "null MAD" / "NaN MAD".
const isKnownAmount = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

const formatNumberRaw = (x: number | undefined | null, language: string): string => {
  if (!isKnownAmount(x)) {
    return '\u2014'
  }
  const parts: string[] = String(x % 1 !== 0 ? x.toFixed(2) : x).split('.')
  const separator = language === 'en' ? ',' : ' '
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator)
  return parts.join('.')
}

/** Format a number (bidi-isolated in Arabic, see above). */
export const formatNumber = (x: number | undefined | null, language: string): string => (
  isolateLtr(formatNumberRaw(x, language), language)
)

/**
 * Format a Date number to two digits.
 *
 * @export
 * @param {number} n
 * @returns {string}
 */
export const formatDatePart = (n: number): string => {
  return n > 9 ? String(n) : '0' + n
}

/**
 * Capitalize a string.
 *
 * @export
 * @param {string} str
 * @returns {string}
 */
export const capitalize = (str: string): string => {
  return str.charAt(0).toUpperCase() + str.slice(1)
}

/**
 * Check if a value is a Date.
 *
 * @export
 * @param {?*} [value]
 * @returns {boolean}
 */
export const isDate = (value?: any): boolean => {
  return value instanceof Date && !Number.isNaN(value.valueOf())
}

/**
 * Join two url parts.
 *
 * @param {?string} [part1]
 * @param {?string} [part2]
 * @returns {string}
 */
export const joinURL = (part1?: string, part2?: string) => {
  if (!part2) return ''
  if (!part1) return part2
  return `${part1.replace(/\/+$/, '')}/${part2.replace(/^\/+/, '')}`
}

/**
 * Check if a string is an integer.
 *
 * @param {string} val
 * @returns {boolean}
 */
export const isInteger = (val: string) => {
  return /^\d+$/.test(val)
}

/**
 * Check if a string is a year.
 *
 * @param {string} val
 * @returns {boolean}
 */
export const isYear = (val: string) => {
  return /^\d{2}$/.test(val)
}

/**
 * Check if a string is a CVV.
 *
 * @param {string} val
 * @returns {boolean}
 */
export const isCvv = (val: string) => {
  return /^\d{3,4}$/.test(val)
}

/**
 * Check if two arrays are equal.
 *
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
export const arrayEqual = (a: any, b: any) => {
  if (a === b) {
    return true
  }
  if (a == null || b == null) {
    return false
  }
  if (a.length !== b.length) {
    return false
  }

  // If you don't care about the order of the elements inside
  // the array, you should sort both arrays here.
  // Please note that calling sort on an array will modify that array.
  // you might want to clone your array first.

  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

/**
 * Clone an object or array.
 *
 * @param {*} obj
 * @returns {*}
 */
export const clone = (obj: any) => {
  return Array.isArray(obj) ? Array.from(obj) : Object.assign({}, obj)
}

/**
 * Clone an array.
 *
 * @export
 * @template T
 * @param {T[]} arr
 * @returns {(T[] | undefined | null)}
 */
export const cloneArray = <T>(arr: T[]): T[] | undefined | null => {
  if (typeof arr === 'undefined') {
    return undefined
  }
  if (arr == null) {
    return null
  }
  return [...arr]
}

/**
 * Check if two filters are equal.
 *
 * @param {?(bookcarsTypes.Filter | null)} [a]
 * @param {?(bookcarsTypes.Filter | null)} [b]
 * @returns {boolean}
 */
export const filterEqual = (a?: bookcarsTypes.Filter | null, b?: bookcarsTypes.Filter | null) => {
  if (a === b) {
    return true
  }
  if (a == null || b == null) {
    return false
  }

  if (a.from !== b.from) {
    return false
  }
  if (a.to !== b.to) {
    return false
  }
  if (a.pickupLocation !== b.pickupLocation) {
    return false
  }
  if (a.dropOffLocation !== b.dropOffLocation) {
    return false
  }
  if (a.keyword !== b.keyword) {
    return false
  }

  return true
}

/**
 * Flatten Supplier array.
 *
 * @param {bookcarsTypes.User[]} suppliers
 * @returns {string[]}
 */
export const flattenSuppliers = (suppliers: bookcarsTypes.User[]): string[] =>
  suppliers.map((supplier) => supplier._id ?? '')

/**
 * Get number of days between two dates.
 *
 * @param {?(Date|string)} [from]
 * @param {?(Date|string)} [to]
 * @returns {number}
 */
// Dates from the API arrive as ISO strings, not Date objects, so coerce
// here: every caller (UpdateBooking, BookingList, Checkout, ...) is safe.
/**
 * R6-05 - Casablanca wall-calendar primitives. This package cannot
 * import backend code, so the rule below mirrors
 * backend/src/utils/casablancaWall.ts (`wallDaysBetween`) exactly and
 * the two copies must stay in sync: wall days, not elapsed
 * milliseconds. A fall-back night is 25 real hours for 24 wall hours;
 * the old `ceil(elapsedMs / 86400000)` charged 2 days for a 1-wall-day
 * rental (10:00 local Sat -> 10:00 local Sun spanning 2026-02-15 or
 * 2026-09-20). The partial-day rule is the one the hourly branch
 * already encodes: a rental ending part-way into a wall day counts
 * that partial day.
 */
const CASABLANCA_TIMEZONE = 'Africa/Casablanca'

type WallParts = { year: number, month: number, day: number, hour: number, minute: number, second: number }

const casablancaWallParts = (instant: Date): WallParts => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CASABLANCA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant)
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? '0')
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') }
}

export const days = (from?: Date | string, to?: Date | string) => {
  if (!from || !to) {
    return 0
  }
  const fromDate = new Date(from)
  const toDate = new Date(to)
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    return 0
  }
  // Wall-calendar count: read both instants as Casablanca wall parts
  // and ceil the wall-clock elapsed time. See casablancaWall.ts.
  const fromWall = casablancaWallParts(fromDate)
  const toWall = casablancaWallParts(toDate)
  const fromMs = Date.UTC(fromWall.year, fromWall.month - 1, fromWall.day, fromWall.hour, fromWall.minute, fromWall.second)
  const toMs = Date.UTC(toWall.year, toWall.month - 1, toWall.day, toWall.hour, toWall.minute, toWall.second)
  return Math.ceil((toMs - fromMs) / (1000 * 3600 * 24))
}

/**
 * Get number of hours between two dates.
 *
 * @param {?(Date|string)} [from] 
 * @param {?(Date|string)} [to] 
 * @returns {number} 
 */
export const hours = (from?: Date | string, to?: Date | string): number => {
  if (!from || !to) {
    return 0
  }
  const fromDate = new Date(from)
  const toDate = new Date(to)
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    return 0
  }
  const ms = toDate.getTime() - fromDate.getTime()
  const hrs = ms / (1000 * 60 * 60)
  return Math.ceil(hrs)
}

/**
 * Check if currency is written from right to left.
 *
 * @returns {*}
 */
export const currencyRTL = (currencySymbol: string) => {
  const isRTL = ['$', '£'].includes(currencySymbol)
  return isRTL
}

/**
 * Format price
 *
 * @param {number} price
 * @param {string} currency
 * @param {string} language ISO 639-1 language code
 * @returns {boolean}
 */
export const formatPrice = (price: number | undefined | null, currency: string, language: string) => {
  if (!isKnownAmount(price)) {
    return '\u2014'
  }
  const formatedPrice = formatNumberRaw(price, language)

  // Isolate number+currency as ONE token: isolating the number alone
  // still lets "MAD" jump to the wrong side in Arabic.
  if (currencyRTL(currency)) {
    return isolateLtr(`${currency}${formatedPrice}`, language)
  }

  return isolateLtr(`${formatedPrice} ${currency}`, language)
}

/**
 * Calculate total price.
 *
 * @param {bookcarsTypes.Car} car
 * @param {Date} from
 * @param {Date} to
 * @param {number} priceChangeRate
 * @param {?bookcarsTypes.CarOptions} [options]
 * @returns {number}
 */
export const calculateTotalPrice = (car: bookcarsTypes.Car, from: Date, to: Date, priceChangeRate: number, options?: bookcarsTypes.CarOptions) => {
  let totalPrice = 0
  let totalDays = days(from, to)

  if (car.isDateBasedPrice) {
    let currentDate = new Date(from)

    // Reset time to 00:00:00 before loop
    currentDate.setHours(0, 0, 0, 0)

    // Loop until the last day is reached
    let currentDay = 1
    while (currentDay <= totalDays) {
      let applicableRate = (car.discountedDailyPrice || car.dailyPrice)

      // Check if a custom rate applies
      for (const dateBasedPrice of car.dateBasedPrices) {
        // Ensure startDate and endDate are also normalized
        const _startDate = new Date(dateBasedPrice.startDate!)
        _startDate.setHours(0, 0, 0, 0)
        const _endDate = new Date(dateBasedPrice.endDate!)
        _endDate.setHours(0, 0, 0, 0)

        if (currentDate.getTime() >= _startDate.getTime() && currentDate.getTime() <= _endDate.getTime()) {
          applicableRate = Number(dateBasedPrice.dailyPrice)
          break
        }
      }

      totalPrice += applicableRate
      currentDate.setDate(currentDate.getDate() + 1)
      currentDate.setHours(0, 0, 0, 0) // Ensure time is reset
      currentDay += 1
    }
  } else {
    const totalHours = hours(from, to)
    totalDays = Math.floor(totalHours / 24)
    const remainingHours = totalHours % 24

    const dayRates: { days: number; price: number }[] = [
      { days: 1, price: car.discountedDailyPrice || car.dailyPrice },
    ]

    if (car.discountedBiWeeklyPrice || car.biWeeklyPrice) {
      dayRates.push({ days: 3, price: (car.discountedBiWeeklyPrice || car.biWeeklyPrice)! })
    }
    if (car.discountedWeeklyPrice || car.weeklyPrice) {
      dayRates.push({ days: 7, price: (car.discountedWeeklyPrice || car.weeklyPrice)! })
    }
    if (car.discountedMonthlyPrice || car.monthlyPrice) {
      dayRates.push({ days: 30, price: (car.discountedMonthlyPrice || car.monthlyPrice)! })
    }

    if (totalDays > 0) {
      // Allocate array up to totalDays + 1 to eliminate circular buffer corruption for long rentals
      const dp = new Array<number>(totalDays + 1).fill(Number.POSITIVE_INFINITY)
      dp[0] = 0

      for (let day = 1; day <= totalDays; day += 1) {
        for (const rate of dayRates) {
          if (day >= rate.days) {
            dp[day] = Math.min(dp[day], dp[day - rate.days] + rate.price)
          }
        }
      }

      totalPrice += dp[totalDays]
    }

    // Handle hours if less than a day OR leftover time
    if (totalDays === 0 || remainingHours > 0) {
      const hourlyRate = car.discountedHourlyPrice || car.hourlyPrice
      if (hourlyRate) {
        totalPrice += hourlyRate * remainingHours
      } else if (car.dailyPrice || car.discountedDailyPrice) {
        // fallback to daily rate if no hourly price
        totalPrice += (car.discountedDailyPrice || car.dailyPrice)
      }
    }
  }

  // Wave D B22 — per-day options are charged per wall day (ceil, the
  // date-based basis), not per whole 24h block: a 23h rental used to
  // pay 0 for insurance/additional driver, and a 25h rental paid one
  // day of options for two wall days.
  const optionDays = Math.max(totalDays, days(from, to))
  // add extra options
  if (options) {
    if (options.cancellation && car.cancellation > 0) {
      totalPrice += car.cancellation
    }
    if (options.amendments && car.amendments > 0) {
      totalPrice += car.amendments
    }
    if (options.theftProtection && car.theftProtection > 0) {
      totalPrice += car.theftProtection * optionDays
    }
    if (options.collisionDamageWaiver && car.collisionDamageWaiver > 0) {
      totalPrice += car.collisionDamageWaiver * optionDays
    }
    if (options.fullInsurance && car.fullInsurance > 0) {
      totalPrice += car.fullInsurance * optionDays
    }
    if (options.additionalDriver && car.additionalDriver > 0) {
      totalPrice += car.additionalDriver * optionDays
    }
  }

  // apply price change rate
  totalPrice += totalPrice * (priceChangeRate / 100)

  return Number(totalPrice.toFixed(2))
}

export interface PriceBreakdownLine {
  kind: 'rental' | 'option'
  /** daily | threeDay | weekly | monthly | seasonal | hourly | option key */
  label: string
  tierDays?: number
  quantity: number
  unitPrice: number
  amount: number
}

export interface PriceBreakdown {
  days: number
  lines: PriceBreakdownLine[]
  /** Sum of lines before the agency price-change rate. */
  subtotal: number
  priceChangeRate: number
  priceChangeAmount: number
  /** Identical to calculateTotalPrice for the same inputs. */
  total: number
  /** True when seasonal date-based prices priced the rental (the
   * explicit per-day tariff wins; duration tiers do not stack). */
  seasonal: boolean
}

/**
 * R36 duration pricing — the tier breakdown behind
 * calculateTotalPrice: which daily / 3-day / weekly (7d) / monthly
 * (30d) blocks the optimal-price DP chose, plus option lines, so a
 * quote can SHOW the tier math instead of one opaque total. Tiers
 * are optional per car; with none set the rental is daily x days
 * (the pre-existing fallback). Seasonal date-based prices are an
 * explicit per-day tariff and take precedence — tiers never stack
 * on top of them (composition order pinned by test). The total is
 * calculateTotalPrice itself, so display and charge cannot drift.
 */
export const calculatePriceBreakdown = (car: bookcarsTypes.Car, from: Date, to: Date, priceChangeRate: number, options?: bookcarsTypes.CarOptions): PriceBreakdown => {
  const total = calculateTotalPrice(car, from, to, priceChangeRate, options)
  const rentalDays = days(from, to)
  const lines: PriceBreakdownLine[] = []
  const r2 = (n: number) => Number(n.toFixed(2))

  if (car.isDateBasedPrice) {
    // Seasonal: group consecutive days by applicable rate.
    let currentDate = new Date(from)
    currentDate.setHours(0, 0, 0, 0)
    let currentDay = 1
    while (currentDay <= rentalDays) {
      let applicableRate = (car.discountedDailyPrice || car.dailyPrice)
      for (const dateBasedPrice of car.dateBasedPrices || []) {
        const _startDate = new Date(dateBasedPrice.startDate!)
        _startDate.setHours(0, 0, 0, 0)
        const _endDate = new Date(dateBasedPrice.endDate!)
        _endDate.setHours(0, 0, 0, 0)
        if (currentDate.getTime() >= _startDate.getTime() && currentDate.getTime() <= _endDate.getTime()) {
          applicableRate = Number(dateBasedPrice.dailyPrice)
          break
        }
      }
      const last = lines[lines.length - 1]
      if (last && last.label === 'seasonal' && last.unitPrice === applicableRate) {
        last.quantity += 1
        last.amount = r2(last.unitPrice * last.quantity)
      } else {
        lines.push({ kind: 'rental', label: 'seasonal', tierDays: 1, quantity: 1, unitPrice: applicableRate, amount: r2(applicableRate) })
      }
      currentDate.setDate(currentDate.getDate() + 1)
      currentDate.setHours(0, 0, 0, 0)
      currentDay += 1
    }
  } else {
    const totalHours = hours(from, to)
    const wholeDays = Math.floor(totalHours / 24)
    const remainingHours = totalHours % 24
    const dayRates: { days: number, price: number, label: string }[] = [
      { days: 1, price: car.discountedDailyPrice || car.dailyPrice, label: 'daily' },
    ]
    if (car.discountedBiWeeklyPrice || car.biWeeklyPrice) {
      dayRates.push({ days: 3, price: (car.discountedBiWeeklyPrice || car.biWeeklyPrice)!, label: 'threeDay' })
    }
    if (car.discountedWeeklyPrice || car.weeklyPrice) {
      dayRates.push({ days: 7, price: (car.discountedWeeklyPrice || car.weeklyPrice)!, label: 'weekly' })
    }
    if (car.discountedMonthlyPrice || car.monthlyPrice) {
      dayRates.push({ days: 30, price: (car.discountedMonthlyPrice || car.monthlyPrice)!, label: 'monthly' })
    }
    if (wholeDays > 0) {
      const dp = new Array<number>(wholeDays + 1).fill(Number.POSITIVE_INFINITY)
      const choice = new Array<number>(wholeDays + 1).fill(0)
      dp[0] = 0
      for (let day = 1; day <= wholeDays; day += 1) {
        dayRates.forEach((rate, index) => {
          if (day >= rate.days && dp[day - rate.days] + rate.price < dp[day]) {
            dp[day] = dp[day - rate.days] + rate.price
            choice[day] = index
          }
        })
      }
      const counts = new Map<number, number>()
      let remaining = wholeDays
      while (remaining > 0) {
        const index = choice[remaining]
        counts.set(index, (counts.get(index) || 0) + 1)
        remaining -= dayRates[index].days
      }
      // Largest tier first, daily last — the order a customer reads.
      ;[...counts.entries()]
        .sort((a, b) => dayRates[b[0]].days - dayRates[a[0]].days)
        .forEach(([index, quantity]) => {
          const rate = dayRates[index]
          lines.push({ kind: 'rental', label: rate.label, tierDays: rate.days, quantity, unitPrice: rate.price, amount: r2(rate.price * quantity) })
        })
    }
    if (wholeDays === 0 || remainingHours > 0) {
      const hourlyRate = car.discountedHourlyPrice || car.hourlyPrice
      if (hourlyRate) {
        lines.push({ kind: 'rental', label: 'hourly', quantity: remainingHours, unitPrice: hourlyRate, amount: r2(hourlyRate * remainingHours) })
      } else if (car.dailyPrice || car.discountedDailyPrice) {
        const dailyRate = car.discountedDailyPrice || car.dailyPrice
        lines.push({ kind: 'rental', label: 'daily', tierDays: 1, quantity: 1, unitPrice: dailyRate, amount: r2(dailyRate) })
      }
    }
  }

  const optionDays = Math.max(car.isDateBasedPrice ? rentalDays : Math.floor(hours(from, to) / 24), rentalDays)
  if (options) {
    const flat: Array<[keyof bookcarsTypes.CarOptions, number]> = [
      ['cancellation', car.cancellation],
      ['amendments', car.amendments],
    ]
    const perDay: Array<[keyof bookcarsTypes.CarOptions, number]> = [
      ['theftProtection', car.theftProtection],
      ['collisionDamageWaiver', car.collisionDamageWaiver],
      ['fullInsurance', car.fullInsurance],
      ['additionalDriver', car.additionalDriver],
    ]
    flat.forEach(([key, price]) => {
      if (options[key] && price > 0) {
        lines.push({ kind: 'option', label: key, quantity: 1, unitPrice: price, amount: r2(price) })
      }
    })
    perDay.forEach(([key, price]) => {
      if (options[key] && price > 0) {
        lines.push({ kind: 'option', label: key, quantity: optionDays, unitPrice: price, amount: r2(price * optionDays) })
      }
    })
  }

  const subtotal = r2(lines.reduce((sum, line) => sum + line.amount, 0))
  return {
    days: rentalDays,
    lines,
    subtotal,
    priceChangeRate,
    priceChangeAmount: r2(total - subtotal),
    total,
    seasonal: !!car.isDateBasedPrice,
  }
}

/**
 * F2 / W4 GAP-02 — module-level FX rate cache for `convertPrice`.
 *
 * The fix sketch says to enable `setupRatesCache` on the converter used
 * by `convertPrice` — but `convertPrice` builds a FRESH `CurrencyConverter`
 * per call, so enabling the instance cache there would be dead code: the
 * instance (and its cache) dies with the call. The cache therefore lives
 * here, at the `convertPrice` level, with the same 1-hour TTL the sketch
 * specifies (3600 s): one live rate fetch per currency pair per hour, all
 * later calls for the pair reuse the cached rate. The `CurrencyConverter`
 * class itself is untouched, so every other caller keeps exactly its
 * current behaviour — only `convertPrice` makes fewer network calls.
 * A cached rate is at most 1 hour stale; checkout stores the applied rate
 * on the snapshot (GAP-10), so the charged rate stays auditable.
 *
 * The cache key is the currency pair; the stored value is the unit rate
 * (converted total / amount), so different amounts for the same pair all
 * hit the cache. Amount validation runs BEFORE the cache lookup so an
 * invalid amount still throws exactly as it did before (the converter's
 * own `amount should be a positive number` / `amount should be a number`
 * errors are preserved).
 */
const FX_RATE_CACHE_TTL_MS = 3600 * 1000
const fxRateCache = new Map<string, { rate: number, expiresAt: number }>()

/**
 * Clear the FX rate cache. Test support (the suites assert cache hits
 * without waiting out the TTL); also usable by ops tooling after a rate
 * incident. No production code path calls it.
 *
 * @export
 * @returns {void}
 */
export const clearFxRateCache = (): void => {
  fxRateCache.clear()
}

/**
 * Convert price from a given currency to another.
 *
 * @async
 * @param {number} amount
 * @param {string} from
 * @param {string} to
 * @returns {Promise<number>}
 */
export const convertPrice = async (amount: number, from: string, to: string): Promise<number> => {
  if (!checkCurrency(from)) {
    throw new Error(`Currency ${from} not supported`)
  }
  if (!checkCurrency(to)) {
    throw new Error(`Currency ${to} not supported`)
  }
  if (from === to) {
    return amount
  }
  if (typeof amount !== 'number') {
    throw new TypeError('amount should be a number')
  }
  if (amount <= 0) {
    throw new Error('amount should be a positive number')
  }
  const pair = `${from.toUpperCase()}${to.toUpperCase()}`
  const cached = fxRateCache.get(pair)
  if (cached && Date.now() < cached.expiresAt) {
    return Number((amount * cached.rate).toFixed(2))
  }
  const cc = new CurrencyConverter({ from, to, amount })
  const res = await cc.convert()
  if (!Number.isFinite(res)) {
    throw new Error(`Currency conversion ${from}->${to} returned no usable rate`)
  }
  fxRateCache.set(pair, { rate: res / amount, expiresAt: Date.now() + FX_RATE_CACHE_TTL_MS })
  return Number(res.toFixed(2))
}

/**
 * Check if currency is supported.
 *
 * @param {string} currency
 * @returns {boolean}
 */
export const checkCurrency = (currency: string) => currencies.findIndex((c) => c === currency) > -1

/**
 * Check whether language is french
 *
 * @param {string} language
 * @returns {boolean}
 */
export const isFrench = (language?: string) => language === 'fr'

/**
 * Return all car types.
 *
 * @returns {bookcarsTypes.CarType[]}
 */
export const getAllCarTypes = () => [
  bookcarsTypes.CarType.Diesel,
  bookcarsTypes.CarType.Gasoline,
  bookcarsTypes.CarType.Electric,
  bookcarsTypes.CarType.Hybrid,
  bookcarsTypes.CarType.PlugInHybrid,
  bookcarsTypes.CarType.Unknown
]

/**
 * Randomize (shuffle) an array.
 *
 * @param {any[]} array
 */
export const shuffle = (array: any[]) => {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const temp = array[i]
    array[i] = array[j]
    array[j] = temp
  }
}

/**
 * Return all user types.
 *
 * @returns {bookcarsTypes.UserType[]}
 */
export const getAllUserTypes = () => [
  bookcarsTypes.UserType.Admin,
  bookcarsTypes.UserType.Supplier,
  bookcarsTypes.UserType.User,
]

/**
 * Return all car ranges.
 *
 * @returns {bookcarsTypes.CarRange[]}
 */
export const getAllRanges = () => [
  bookcarsTypes.CarRange.Mini,
  bookcarsTypes.CarRange.Midi,
  bookcarsTypes.CarRange.Maxi,
  bookcarsTypes.CarRange.Scooter,
  bookcarsTypes.CarRange.Bus,
  bookcarsTypes.CarRange.Truck,
  bookcarsTypes.CarRange.Caravan,
]

/**
 * Return all multimedia types.
 *
 * @returns {bookcarsTypes.CarMultimedia[]}
 */
export const getAllMultimedias = () => [
  bookcarsTypes.CarMultimedia.Touchscreen,
  bookcarsTypes.CarMultimedia.Bluetooth,
  bookcarsTypes.CarMultimedia.AndroidAuto,
  bookcarsTypes.CarMultimedia.AppleCarPlay,
]

/**
 * Return all fuel policies.
 *
 * @returns {bookcarsTypes.FuelPolicy[]}
 */
export const getAllFuelPolicies = () => [
  bookcarsTypes.FuelPolicy.FreeTank,
  bookcarsTypes.FuelPolicy.LikeForLike,
  bookcarsTypes.FuelPolicy.FullToFull,
  bookcarsTypes.FuelPolicy.FullToEmpty,
]

/**
 * Return all statuses.
 *
 * @returns {bookcarsTypes.BookingStatus[]}
 */
export const getAllBookingStatuses = () => [
  bookcarsTypes.BookingStatus.Void,
  bookcarsTypes.BookingStatus.Pending,
  bookcarsTypes.BookingStatus.Deposit,
  bookcarsTypes.BookingStatus.Paid,
  bookcarsTypes.BookingStatus.PaidInFull,
  bookcarsTypes.BookingStatus.Reserved,
  bookcarsTypes.BookingStatus.Cancelled,
]

/**
 * Calculate distance between two points on map.
 *
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @param {('K' | 'M')} unit
 * @returns {number}
 */
export const distance = (lat1: number, lon1: number, lat2: number, lon2: number, unit: 'K' | 'M') => {
  const radlat1 = (Math.PI * lat1) / 180
  const radlat2 = (Math.PI * lat2) / 180
  const theta = lon1 - lon2
  const radtheta = (Math.PI * theta) / 180
  let dist = Math.sin(radlat1) * Math.sin(radlat2) + Math.cos(radlat1) * Math.cos(radlat2) * Math.cos(radtheta)
  dist = Math.acos(dist)
  dist = (dist * 180) / Math.PI
  dist = dist * 60 * 1.1515
  if (unit === 'K') {
    dist *= 1.609344
  } else if (unit === 'M') {
    dist *= 0.8684
  }
  return dist
}

/**
 * Format distance in Km/m.
 *
 * @param {number} d distance
 * @param {string} language
 * @returns {string}
 */
export const formatDistance = (d: number | undefined | null, language: string): string => {
  if (isKnownAmount(d) && d > 0) {
    if (d < 1) {
      d *= 1000
    }
    const parts: string[] = String(d % 1 !== 0 ? d.toFixed(2) : d).split('.')
    const separator = language === 'en' ? ',' : ' '
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, separator)
    if (parts.length > 1 && parts[1] === '00') {
      parts.splice(1, 1)
    }
    return `${parts.join('.')} ${d < 1 ? 'm' : 'Km'}`
  }
  return ''
}

/**
 * Removes a start line terminator character from a string.
 *
 * @export
 * @param {string} str
 * @param {string} char
 * @returns {string}
 */
export const trimStart = (str: string, char: string): string => {
  let res = str
  while (res.charAt(0) === char) {
    res = res.substring(1, res.length)
  }
  return res
}

/**
 * Removes a leading and trailing line terminator character from a string.
 *
 * @export
 * @param {string} str
 * @param {string} char
 * @returns {string}
 */
export const trimEnd = (str: string, char: string): string => {
  let res = str
  while (res.charAt(res.length - 1) === char) {
    res = res.substring(0, res.length - 1)
  }
  return res
}

/**
 * Removes a stating, leading and trailing line terminator character from a string.
 *
 * @export
 * @param {string} str
 * @param {string} char
 * @returns {string}
 */
export const trim = (str: string, char: string): string => {
  let res = trimStart(str, char)
  res = trimEnd(res, char)
  return res
}

/**
 * Wait a certain time in milliseconds.
 *
 * @param {number} milliseconds
 * @returns {Promise<unknown>}
 */
export const delay = (milliseconds: number) => new Promise((resolve) => {
  setTimeout(resolve, milliseconds)
})

/**
 * Truncates a string.
 *
 * @param {string} str 
 * @param {number} maxLength 
 * @returns {string} 
 */
export const truncateString = (str: string, maxLength: number) => {
  if (str.length <= maxLength) {
    return str
  }

  if (maxLength >= 6) {
    return `${str.slice(0, maxLength - 3)}...`
  }

  return str.slice(0, maxLength)
}

/**
 * R16 P3-8 — signature-pad ink metrics, kept pure so the minimum-ink
 * rule is testable without a canvas. Points are normalised 0..1
 * against the pad box, so lengths/areas are fractions of the pad.
 */

export interface SignaturePoint { x: number, y: number }

// A single accidental tap (one dot, or a 2px jitter) must not be a
// savable "signature": require real ink — total stroke length at
// least ~12% of the pad width-equivalent AND a bounding box spanning
// at least ~6% of the pad width or ~10% of its height. A short
// initials-style scrawl clears both easily; a dot clears neither.
export const SIGNATURE_MIN_INK_LENGTH = 0.12
export const SIGNATURE_MIN_BOX_WIDTH = 0.06
export const SIGNATURE_MIN_BOX_HEIGHT = 0.1

export interface SignatureInkMetrics {
  pointCount: number
  /** Sum of segment lengths, normalised pad units. */
  inkLength: number
  boxWidth: number
  boxHeight: number
  /** True when the ink is enough to save as a signature. */
  sufficient: boolean
}

export const signatureInkMetrics = (strokes: SignaturePoint[][]): SignatureInkMetrics => {
  let pointCount = 0
  let inkLength = 0
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const stroke of strokes) {
    for (let i = 0; i < stroke.length; i += 1) {
      const point = stroke[i]
      pointCount += 1
      minX = Math.min(minX, point.x)
      maxX = Math.max(maxX, point.x)
      minY = Math.min(minY, point.y)
      maxY = Math.max(maxY, point.y)
      if (i > 0) {
        const prev = stroke[i - 1]
        inkLength += Math.hypot(point.x - prev.x, point.y - prev.y)
      }
    }
  }
  const boxWidth = pointCount > 0 ? maxX - minX : 0
  const boxHeight = pointCount > 0 ? maxY - minY : 0
  return {
    pointCount,
    inkLength,
    boxWidth,
    boxHeight,
    sufficient: inkLength >= SIGNATURE_MIN_INK_LENGTH
      && (boxWidth >= SIGNATURE_MIN_BOX_WIDTH || boxHeight >= SIGNATURE_MIN_BOX_HEIGHT),
  }
}

/**
 * Car financing schedule (21 Dec 2026 ruling: keep financing, work it
 * well; 22 Dec arrears hardening). The usual shape: a down payment
 * (prepaid) upfront, then one fixed monthly instalment for
 * durationMonths, first due on firstDueDate. Everything else is
 * derived so the owner never maintains nextDueDate or
 * remainingAmount by hand:
 *  - financedAmount = purchasePrice - downPayment (what the loan covers)
 *  - totalInstalments = instalmentAmount x durationMonths
 *  - nextDueDate = oldest instalment not fully paid. It is in the
 *    PAST when the car is in arrears (the old date-only derivation
 *    always rolled it forward, so overdue could never fire).
 *  - remainingAmount = totalInstalments - paidAmount
 *  - overdueAmount / overdueCount / overdueSince / overdueDays =
 *    instalments whose due date is strictly before today and which
 *    recorded payments do not cover (due today is due, not overdue).
 *  - amountDueWithin30Days = arrears + instalments due in the next
 *    30 days, less what is already paid toward them.
 *
 * `recordedPaidAmount` is the sum of the car's recorded Loan payment
 * expenses (backend-attached `financingPaidAmount`). Pass it whenever
 * it is known - including 0, which means "nothing recorded", so past
 * instalments read as arrears until the owner records them. Omit it
 * (car-form preview) and past instalments are assumed paid on their
 * date, the pre-arrears behaviour. autoDebit alone never assumes
 * payment: it is a payment method, not proof of payment (26 Dec
 * money audit), so a supplied recorded amount always wins.
 *
 * Edge cases: cash type never schedules (stale loan fields on a cash
 * car must not remind); zero/negative/NaN instalment or duration and
 * an invalid first due date fall back to the manual
 * nextDueDate/remainingAmount pair (guarded: never negative, a manual
 * remaining of 0 is paid off); month-end anchors clamp without
 * drifting (31 Jan -> 28 Feb -> 31 Mar, each date derived from the
 * first due date); paid-off is remaining <= 0 from recorded payments,
 * never merely "the calendar ran out" when payments are recorded.
 */
export interface FinancingSchedule {
  financedAmount?: number
  totalInstalments?: number
  paymentsMade?: number
  paymentsLeft?: number
  paymentsDue?: number
  nextDueDate?: Date
  lastDueDate?: Date
  remainingAmount?: number
  paidAmount?: number
  overdueCount?: number
  overdueAmount?: number
  overdueSince?: Date
  overdueDays?: number
  amountDueWithin30Days?: number
  finished: boolean
}

const addMonths = (date: Date, months: number): Date => {
  const d = new Date(date.getTime())
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + months)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, lastDay))
  return d
}

export const financingSchedule = (
  financing?: bookcarsTypes.CarFinancing | null,
  now: Date = new Date(),
  recordedPaidAmount?: number,
): FinancingSchedule => {
  if (!financing) {
    return { finished: false }
  }
  const round2 = (n: number) => Math.round(n * 100) / 100
  const finite = (n: number | undefined): number | undefined => (
    n !== undefined && Number.isFinite(n) ? n : undefined
  )
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const dayDiff = (from: Date, to: Date) => Math.round(
    (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate())
      - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) / 86400000,
  )
  const today = dayStart(now)
  const schedule: FinancingSchedule = { finished: false }
  const purchasePrice = finite(financing.purchasePrice)
  const downPayment = Math.max(0, finite(financing.downPayment) || 0)
  if (purchasePrice !== undefined) {
    schedule.financedAmount = round2(Math.max(0, purchasePrice - downPayment))
  }
  // Cash: no loan, whatever stale loan fields the record still carries.
  if (financing.type === bookcarsTypes.CarFinancingType.Cash) {
    return {
      ...schedule,
      financedAmount: purchasePrice !== undefined ? 0 : undefined,
      remainingAmount: 0,
      overdueCount: 0,
      overdueAmount: 0,
      overdueDays: 0,
      amountDueWithin30Days: 0,
      finished: true,
    }
  }
  const instalment = finite(financing.instalmentAmount)
  const duration = finite(financing.durationMonths)
  const firstDueRaw = financing.firstDueDate ? new Date(financing.firstDueDate) : undefined
  const firstDue = firstDueRaw && !Number.isNaN(firstDueRaw.getTime()) ? dayStart(firstDueRaw) : undefined
  const validSchedule = instalment !== undefined && instalment > 0
    && duration !== undefined && Number.isInteger(duration) && duration >= 1 && duration <= 600
    && firstDue !== undefined
  if (!validSchedule) {
    // Manual fallback (legacy records): guarded, never negative.
    const manualRemaining = finite(financing.remainingAmount)
    const manualNextRaw = financing.nextDueDate ? new Date(financing.nextDueDate) : undefined
    const manualNext = manualNextRaw && !Number.isNaN(manualNextRaw.getTime()) ? dayStart(manualNextRaw) : undefined
    if (manualRemaining !== undefined) {
      schedule.remainingAmount = round2(Math.max(0, manualRemaining))
    }
    if (schedule.remainingAmount === 0) {
      schedule.finished = true
      schedule.overdueCount = 0
      schedule.overdueAmount = 0
      schedule.overdueDays = 0
      schedule.amountDueWithin30Days = 0
      return schedule
    }
    if (manualNext) {
      schedule.nextDueDate = manualNext
      const dueAmount = round2(Math.min(
        schedule.remainingAmount ?? Number.POSITIVE_INFINITY,
        instalment !== undefined && instalment > 0 ? instalment : (schedule.remainingAmount ?? 0),
      ))
      const overdueDays = Math.max(0, dayDiff(manualNext, today))
      schedule.overdueDays = overdueDays
      schedule.overdueCount = overdueDays > 0 ? 1 : 0
      schedule.overdueAmount = overdueDays > 0 ? dueAmount : 0
      if (overdueDays > 0) {
        schedule.overdueSince = manualNext
      }
      schedule.amountDueWithin30Days = dayDiff(today, manualNext) <= 30 ? dueAmount : 0
    }
    return schedule
  }
  const total = round2(instalment * duration)
  schedule.totalInstalments = total
  schedule.lastDueDate = addMonths(firstDue, duration - 1)
  let duePastCount = 0
  let dueToDateCount = 0
  let dueWithin30Count = 0
  const horizon30 = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 30)
  for (let i = 0; i < duration; i += 1) {
    const due = addMonths(firstDue, i)
    if (due < today) {
      duePastCount += 1
    }
    if (due <= today) {
      dueToDateCount += 1
    }
    if (due <= horizon30) {
      dueWithin30Count += 1
    } else {
      break
    }
  }
  const recorded = finite(recordedPaidAmount)
  const assumedPaid = instalment * duePastCount
  // 26 Dec 2026 money audit: auto-debit is a payment method, not
  // proof of payment. Recorded payments are the one truth when the
  // caller supplies them (the due list still asks to confirm the
  // debit); the assumption only fills a preview with no records.
  const paidRaw = recorded === undefined
    ? assumedPaid
    : Math.max(0, recorded)
  const paid = round2(Math.min(total, paidRaw))
  schedule.paidAmount = paid
  schedule.paymentsDue = dueToDateCount
  // Full instalments covered; a partial payment leaves its instalment
  // as the oldest unpaid one (nextDueDate / overdueSince).
  schedule.paymentsMade = Math.min(duration, Math.floor((paid + 0.005) / instalment))
  schedule.paymentsLeft = duration - schedule.paymentsMade
  schedule.remainingAmount = round2(Math.max(0, total - paid))
  schedule.finished = schedule.remainingAmount <= 0
  if (!schedule.finished) {
    schedule.nextDueDate = addMonths(firstDue, schedule.paymentsMade)
  }
  schedule.overdueAmount = round2(Math.max(0, Math.min(total, instalment * duePastCount) - paid))
  schedule.overdueCount = schedule.overdueAmount > 0
    ? Math.max(0, duePastCount - schedule.paymentsMade)
    : 0
  if (schedule.overdueAmount > 0 && schedule.nextDueDate) {
    schedule.overdueSince = schedule.nextDueDate
    schedule.overdueDays = Math.max(0, dayDiff(schedule.nextDueDate, today))
  } else {
    schedule.overdueDays = 0
  }
  schedule.amountDueWithin30Days = round2(Math.max(
    0,
    Math.min(total, instalment * dueWithin30Count) - paid,
  ))
  return schedule
}

/**
 * 26 Dec 2026 final model - the one supercategory derivation,
 * shared by backend and admin. Identity comes from autoSource /
 * kind / systemKey / the subcategory's stored choice, NEVER from
 * a display name: renaming "GPS" to "Tracker" must not move it.
 * GPS is Others (a service subscription with a next due, no legal
 * paper file); insurance / vignette / visite / tax are Paper;
 * loan is Credit; everything else (oil, parking, rent...) Others.
 */
export const carExpenseSuperCategory = (input: {
  autoSource?: string | null
  kind?: bookcarsTypes.RecurringObligationKind | string | null
  systemKey?: bookcarsTypes.MaintenanceExpenseType | string | null
  categorySuperCategory?: bookcarsTypes.CarExpenseSuperCategory | string | null
}): bookcarsTypes.CarExpenseSuperCategory => {
  const auto = input.autoSource || ''
  if (auto === 'car:loan') {
    return bookcarsTypes.CarExpenseSuperCategory.Credit
  }
  if (auto === 'car:insurance' || auto === 'car:vignette' || auto === 'car:visite') {
    return bookcarsTypes.CarExpenseSuperCategory.Paper
  }
  if (auto === 'car:gps') {
    return bookcarsTypes.CarExpenseSuperCategory.Others
  }
  switch (input.systemKey) {
    case bookcarsTypes.MaintenanceExpenseType.Insurance:
    case bookcarsTypes.MaintenanceExpenseType.Vignette:
    case bookcarsTypes.MaintenanceExpenseType.VisiteTechnique:
      return bookcarsTypes.CarExpenseSuperCategory.Paper
    case bookcarsTypes.MaintenanceExpenseType.LoanPayment:
      return bookcarsTypes.CarExpenseSuperCategory.Credit
    default:
      break
  }
  switch (input.kind) {
    case bookcarsTypes.RecurringObligationKind.Loan:
      return bookcarsTypes.CarExpenseSuperCategory.Credit
    case bookcarsTypes.RecurringObligationKind.Insurance:
    case bookcarsTypes.RecurringObligationKind.Vignette:
    case bookcarsTypes.RecurringObligationKind.Visite:
    case bookcarsTypes.RecurringObligationKind.Tax:
      return bookcarsTypes.CarExpenseSuperCategory.Paper
    default:
      break
  }
  if (input.categorySuperCategory
    && Object.values(bookcarsTypes.CarExpenseSuperCategory)
      .includes(input.categorySuperCategory as bookcarsTypes.CarExpenseSuperCategory)) {
    return input.categorySuperCategory as bookcarsTypes.CarExpenseSuperCategory
  }
  return bookcarsTypes.CarExpenseSuperCategory.Others
}
