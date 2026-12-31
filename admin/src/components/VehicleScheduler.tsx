import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Typography, useMediaQuery } from '@mui/material'
import { useNavigate } from 'react-router-dom'
import * as bookcarsTypes from ':bookcars-types'
import * as helper from '@/utils/helper'
import * as BookingService from '@/services/BookingService'
import * as CarService from '@/services/CarService'
import { strings as bookingsStrings } from '@/lang/bookings'
import {
  AGENCY_TIME_ZONE,
  agencyDateInputBoundsMs,
  agencyDateParts,
  isolateBidi,
} from '@/utils/format'
import { isAgencyMidnight } from '@/utils/bookingTruth'

// Calendar heavy fix 21 Dec 2026 — purpose-built calendar replacing the
// vendored scheduler on this page. Root causes fixed here:
//  P0-1 the fetch pinned `user` (logged-in user) as the booking driver,
//       so other clients' bookings never showed. The payload carries
//       NO user pin now; the backend still re-pins Supplier/Staff
//       sessions to their agency and plain User sessions to themselves.
//  P0-2/P0-3 Grid/Month inversion + date reset: one component owns
//       view + selectedDate state above all four views; nothing
//       remounts on a view switch, so the shown month never resets.
//  P1-1 overlap window: the fetch window is the exact visible range
//       (Casablanca day bounds, end-of-day) and the backend matches
//       overlap, so month-crossing bookings show in both months.
//  P1-3 sequence-guarded fetch with visible error + retry; previous
//       data stays on screen while refetching.
//  P1-4 every date is an Africa/Casablanca agency date (Intl), never
//       browser-local. Week starts Monday. Month paging clamps the
//       day (no setMonth overflow), arrows are plain buttons (no
//       drag-over navigation).

interface VehicleSchedulerProps {
  suppliers: string[]
  statuses: string[]
  filter?: bookcarsTypes.Filter | null
  language: string
  canCreate?: boolean
}

type CalendarView = 'vehicles' | 'month' | 'week' | 'day'

interface AgencyDate { year: number, month: number, day: number } // month 0-based

const MAINTENANCE_COLOR = '#7b1fa2'
const BLOCK_COLOR = '#455a64'
const BLOCK_TEXT_COLOR = '#ffffff'
const MAINTENANCE_TEXT_COLOR = '#ffffff'
const CAR_CAP = 1000

const STRINGS: Record<string, Record<string, string>> = {
  fr: {
    vehicles: 'Véhicules', month: 'Mois', week: 'Semaine', day: 'Jour', today: "Aujourd'hui",
    prev: 'Période précédente', next: 'Période suivante', maintenance: 'Entretien', agencyClosed: 'Agence fermée', carBlocked: 'Véhicule bloqué',
    help: 'Cliquez sur une réservation pour ouvrir son contrat. Le bouton + sur un jour libre crée une réservation. Les couleurs sont les statuts ci-dessus.',
    empty: 'Aucune réservation sur cette période.',
    emptyStatuses: 'Aucun statut coché : cochez au moins un statut pour voir les réservations.',
    emptyCars: 'Aucun véhicule trouvé pour cette agence.',
    error: 'Impossible de charger les réservations.', retry: 'Réessayer', loading: 'Chargement…',
    more: 'de plus', newBookingOn: 'Nouvelle réservation le', free: 'Libre',
    deletedCar: 'Véhicule supprimé', deletedClient: 'Client supprimé',
    deliverTo: 'Livrer à', collectFrom: 'Reprendre chez', timeToConfirm: 'heure à confirmer',
  },
  en: {
    vehicles: 'Vehicles', month: 'Month', week: 'Week', day: 'Day', today: 'Today',
    prev: 'Previous period', next: 'Next period', maintenance: 'Maintenance', agencyClosed: 'Agency closed', carBlocked: 'Car blocked',
    help: 'Click a booking to open its contract. The + button on a free day creates a booking. Colours are the statuses above.',
    empty: 'No bookings in this period.',
    emptyStatuses: 'No status checked: tick at least one status to see bookings.',
    emptyCars: 'No vehicles found for this agency.',
    error: 'Could not load bookings.', retry: 'Retry', loading: 'Loading…',
    more: 'more', newBookingOn: 'New booking on', free: 'Free',
    deletedCar: 'Deleted vehicle', deletedClient: 'Deleted client',
    deliverTo: 'Deliver to', collectFrom: 'Collect from', timeToConfirm: 'time to confirm',
  },
  ar: {
    vehicles: 'السيارات', month: 'الشهر', week: 'الأسبوع', day: 'اليوم', today: 'اليوم',
    prev: 'الفترة السابقة', next: 'الفترة التالية', maintenance: 'الصيانة', agencyClosed: 'الوكالة مغلقة', carBlocked: 'سيارة محظورة',
    help: 'انقر على حجز لفتح عقده. زر + في يوم فارغ ينشئ حجزًا جديدًا. الألوان هي الحالات أعلاه.',
    empty: 'لا توجد حجوزات في هذه الفترة.',
    emptyStatuses: 'لم يتم اختيار أي حالة: اختر حالة واحدة على الأقل لرؤية الحجوزات.',
    emptyCars: 'لا توجد سيارات لهذه الوكالة.',
    error: 'تعذر تحميل الحجوزات.', retry: 'إعادة المحاولة', loading: 'جارٍ التحميل…',
    more: 'أخرى', newBookingOn: 'حجز جديد في', free: 'متاحة',
    deletedCar: 'سيارة محذوفة', deletedClient: 'عميل محذوف',
    deliverTo: 'التوصيل إلى', collectFrom: 'الاسترجاع من',
    timeToConfirm: 'الوقت يحتاج تأكيدًا',
  },
  es: {
    vehicles: 'Vehículos', month: 'Mes', week: 'Semana', day: 'Día', today: 'Hoy',
    prev: 'Período anterior', next: 'Período siguiente', maintenance: 'Mantenimiento', agencyClosed: 'Agencia cerrada', carBlocked: 'Coche bloqueado',
    help: 'Haga clic en una reserva para abrir su contrato. El botón + en un día libre crea una reserva. Los colores son los estados de arriba.',
    empty: 'Sin reservas en este período.',
    emptyStatuses: 'Ningún estado marcado: marque al menos uno para ver las reservas.',
    emptyCars: 'Sin vehículos para esta agencia.',
    error: 'No se pudieron cargar las reservas.', retry: 'Reintentar', loading: 'Cargando…',
    more: 'más', newBookingOn: 'Nueva reserva el', free: 'Libre',
    deletedCar: 'Vehículo eliminado', deletedClient: 'Cliente eliminado',
    deliverTo: 'Entregar a', collectFrom: 'Recoger de', timeToConfirm: 'hora por confirmar',
  },
}

const pad = (n: number) => String(n).padStart(2, '0')
const dateKey = (d: AgencyDate) => `${d.year}-${pad(d.month + 1)}-${pad(d.day)}`
const boundsOf = (d: AgencyDate) => agencyDateInputBoundsMs(dateKey(d))
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0)).getUTCDate()

const addDays = (d: AgencyDate, n: number): AgencyDate => {
  const t = new Date(Date.UTC(d.year, d.month, d.day + n))
  return { year: t.getUTCFullYear(), month: t.getUTCMonth(), day: t.getUTCDate() }
}

// Month step with day clamping: 31 Jan -> next -> 28 Feb, never 3 Mar.
const addMonths = (d: AgencyDate, n: number): AgencyDate => {
  const total = d.year * 12 + d.month + n
  const year = Math.floor(total / 12)
  const month = total - year * 12
  return { year, month, day: Math.min(d.day, daysInMonth(year, month)) }
}

const mondayOf = (d: AgencyDate): AgencyDate => {
  const dow = new Date(Date.UTC(d.year, d.month, d.day)).getUTCDay() // 0 Sun
  return addDays(d, -((dow + 6) % 7))
}

const sameDate = (a: AgencyDate, b: AgencyDate) => a.year === b.year && a.month === b.month && a.day === b.day

interface CalEvent {
  id: string
  kind: 'booking' | 'maintenance' | 'block'
  title: string
  tooltip: string
  fromMs: number
  toMs: number
  carId?: string
  color: string
  textColor: string
}

// Calendar truth endpoint: car/driver are null when that document
// was deleted; the raw carId/driverId keep the booking visible.
const carOf = (booking: bookcarsTypes.CalendarBooking) => booking.car || undefined
const driverNameOf = (booking: bookcarsTypes.CalendarBooking): string => booking.driver?.fullName || ''

const VehicleScheduler = ({ suppliers, statuses, filter, language, canCreate }: VehicleSchedulerProps) => {
  const navigate = useNavigate()
  const t = STRINGS[language] || STRINGS.en
  const locale = language === 'ar' ? 'ar-MA' : language === 'fr' ? 'fr-MA' : language === 'es' ? 'es-ES' : 'en-GB'
  const isMobile = useMediaQuery('(max-width:767px)')

  const today = useMemo<AgencyDate>(() => agencyDateParts(new Date()), [])
  const [view, setView] = useState<CalendarView>(() => (window.matchMedia('(max-width:767px)').matches ? 'day' : 'vehicles'))
  const [selected, setSelected] = useState<AgencyDate>(today)
  const [bookings, setBookings] = useState<bookcarsTypes.CalendarBooking[]>([])
  const [cars, setCars] = useState<bookcarsTypes.Car[]>([])
  const [schedules, setSchedules] = useState<bookcarsTypes.CalendarMaintenance[]>([])
  const [dateBlocks, setDateBlocks] = useState<bookcarsTypes.CalendarDateBlock[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [partial, setPartial] = useState(false)
  const [carsPartial, setCarsPartial] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)
  const seqRef = useRef(0)

  // Visible range (agency dates, inclusive both ends).
  const range = useMemo<{ start: AgencyDate, end: AgencyDate }>(() => {
    if (view === 'day') {
return { start: selected, end: selected }
}
    if (view === 'week') {
      const mon = mondayOf(selected)
      return { start: mon, end: addDays(mon, 6) }
    }
    if (view === 'vehicles') {
      return {
        start: { year: selected.year, month: selected.month, day: 1 },
        end: { year: selected.year, month: selected.month, day: daysInMonth(selected.year, selected.month) },
      }
    }
    // month: 6 Monday-start weeks covering the month
    const first = mondayOf({ year: selected.year, month: selected.month, day: 1 })
    return { start: first, end: addDays(first, 41) }
  }, [view, selected])


  useEffect(() => {
    if (suppliers.length === 0 || statuses.length === 0) {
      seqRef.current += 1
      setBookings([])
      setSchedules([])
      setDateBlocks([])
      setPartial(false)
      setLoading(false)
      setError(false)
      return undefined
    }
    const seq = ++seqRef.current
    setLoading(true)
    // Calendar truth endpoint 22 Dec 2026: one lightweight call for
    // the exact visible window (date-only bounds = Casablanca wall
    // days server-side), bookings + maintenance + honest truncation
    // flags. NO `user` pin (P0-1): the backend re-pins Supplier/
    // Staff to their agency and plain User sessions to themselves.
    const payload: bookcarsTypes.CalendarBookingsPayload = {
      suppliers,
      statuses,
      from: dateKey(range.start),
      to: dateKey(range.end),
      pickupLocation: filter?.pickupLocation || undefined,
      dropOffLocation: filter?.dropOffLocation || undefined,
      keyword: filter?.keyword || undefined,
    }
    BookingService.getCalendarBookings(payload)
      .then((data) => {
        if (seqRef.current !== seq) {
return
} // stale response, a newer fetch owns the screen
        setBookings(data?.bookings || [])
        setSchedules(data?.maintenance || [])
        setDateBlocks(data?.dateBlocks || [])
        setPartial(Boolean(data?.truncated || data?.maintenanceTruncated))
        setError(false)
      })
      .catch(() => {
        if (seqRef.current !== seq) {
return
}
        setError(true) // previous bookings stay visible under the banner
      })
      .finally(() => {
        if (seqRef.current === seq) {
setLoading(false)
}
      })
    return undefined
  }, [range, suppliers, statuses, filter, retryNonce])

  useEffect(() => {
    if (suppliers.length === 0) {
      setCars([])
      return undefined
    }
    let cancelled = false
    CarService.getCars('', {
      suppliers,
      includeAlreadyBookedCars: true,
      includeComingSoonCars: true,
    }, 1, CAR_CAP)
      .then((result) => {
        if (cancelled) {
return
}
        const rows = result?.[0]?.resultData || []
        setCars(rows.filter((car) => car._id))
        // Honest truncation: exact total vs rows returned (no
        // false-positive banner at exactly CAR_CAP cars).
        const pageInfo = result?.[0]?.pageInfo as unknown as { totalRecords: number }[] | undefined
        setCarsPartial((pageInfo?.[0]?.totalRecords || rows.length) > rows.length)
      })
      .catch(() => {
 if (!cancelled) {
setCars([])
} 
})
    return () => {
 cancelled = true 
}
  }, [suppliers, retryNonce])


  const timeFmt = useMemo(() => new Intl.DateTimeFormat(locale, {
    timeZone: AGENCY_TIME_ZONE, hour: '2-digit', minute: '2-digit', hour12: false,
  }), [locale])
  const dateTimeFmt = useMemo(() => new Intl.DateTimeFormat(locale, {
    timeZone: AGENCY_TIME_ZONE, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }), [locale])
  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, {
    timeZone: AGENCY_TIME_ZONE, day: 'numeric', month: 'short',
  }), [locale])
  // Opfix25 B - planned 00:00 is date-only: never title/tooltip 00:00.
  const plannedTime = useCallback((ms: number) => (isAgencyMidnight(new Date(ms)) ? t.timeToConfirm : isolateBidi(timeFmt.format(new Date(ms)))), [t.timeToConfirm, timeFmt])
  const plannedDateTime = useCallback((ms: number) => (isAgencyMidnight(new Date(ms))
    ? `${isolateBidi(dateFmt.format(new Date(ms)))} · ${t.timeToConfirm}`
    : isolateBidi(dateTimeFmt.format(new Date(ms)))), [t.timeToConfirm, dateFmt, dateTimeFmt])

  const events = useMemo<CalEvent[]>(() => {
    const list: CalEvent[] = bookings.map((booking) => {
      const car = carOf(booking)
      const client = driverNameOf(booking) || t.deletedClient
      const plate = car?.licensePlate || ''
      const fromMs = new Date(booking.from).getTime()
      const toMs = new Date(booking.to).getTime()
      const legNote = [
        booking.delivery?.requested ? `${t.deliverTo} ${booking.delivery.address || ''}` : '',
        booking.returnCollection?.requested ? `${t.collectFrom} ${booking.returnCollection.address || ''}` : '',
      ].filter(Boolean).join(' · ')
      return {
        id: booking._id,
        kind: 'booking' as const,
        title: `${client} · ${booking.actualFrom ? isolateBidi(timeFmt.format(new Date(booking.actualFrom))) : plannedTime(fromMs)}${plate ? ` · ${plate}` : ''}${booking.delivery?.requested ? ` · ${t.deliverTo}` : booking.returnCollection?.requested ? ` · ${t.collectFrom}` : ''}`,
        tooltip: `${client} — ${car?.name || t.deletedCar}${plate ? ` (${plate})` : ''} · ${plannedDateTime(fromMs)} → ${plannedDateTime(toMs)} · ${helper.getBookingStatus(booking.status)}${legNote ? ` · ${legNote}` : ''}`,
        fromMs,
        toMs,
        carId: car?._id || booking.carId,
        color: helper.getBookingStatusBackgroundColor(booking.status),
        textColor: helper.getBookingStatusTextColor(booking.status),
      }
    })
    for (const schedule of schedules) {
      if (schedule.status === bookcarsTypes.MaintenanceScheduleStatus.Completed) {
continue
}
      const due = agencyDateParts(new Date(schedule.nextDueDate))
      const b = boundsOf(due)
      const car = schedule.car || undefined
      list.push({
        id: `maintenance-${schedule._id}`,
        kind: 'maintenance',
        title: `${t.maintenance} — ${schedule.title}`,
        tooltip: `${t.maintenance} — ${schedule.title}${car ? ` (${car.name}${car.licensePlate ? ` ${car.licensePlate}` : ''})` : ''}`,
        fromMs: b.start,
        toMs: b.end + 1,
        carId: car?._id || schedule.carId,
        color: MAINTENANCE_COLOR,
        textColor: MAINTENANCE_TEXT_COLOR,
      })
    }
    // R36 (gap-hunt #1): closure/car blocks as a band. Agency
    // blocks carry no carId and render on every vehicle row.
    for (const block of dateBlocks) {
      const title = block.scope === 'agency' ? t.agencyClosed : t.carBlocked
      list.push({
        id: `block-${block._id}`,
        kind: 'block',
        title: block.label ? `${title} — ${block.label}` : title,
        tooltip: `${title}${block.label ? ` — ${block.label}` : ''} · ${plannedDateTime(new Date(block.from).getTime())} → ${plannedDateTime(new Date(block.to).getTime())}`,
        fromMs: new Date(block.from).getTime(),
        toMs: new Date(block.to).getTime(),
        carId: block.scope === 'car' ? block.carId : undefined,
        color: BLOCK_COLOR,
        textColor: BLOCK_TEXT_COLOR,
      })
    }
    return list.sort((a, b) => a.fromMs - b.fromMs)
  }, [bookings, schedules, dateBlocks, timeFmt, t.maintenance, t.agencyClosed, t.carBlocked, t.deletedCar, t.deletedClient, t.deliverTo, t.collectFrom, plannedTime, plannedDateTime])

  const eventsOn = useCallback((d: AgencyDate) => {
    const b = boundsOf(d)
    return events.filter((e) => e.fromMs <= b.end && e.toMs > b.start)
  }, [events])

  const openEvent = (e: CalEvent) => {
    if (e.kind === 'maintenance') {
navigate('/maintenance')
} else if (e.kind === 'block') {
navigate('/settings')
} else {
navigate(`/update-booking?b=${e.id}`)
}
  }

  const createOn = (d: AgencyDate, carId?: string) => {
    if (!canCreate) {
return
}
    const start = boundsOf(d).start + 9 * 3600 * 1000
    const params = new URLSearchParams()
    if (carId) {
params.set('car', carId)
}
    params.set('from', new Date(start).toISOString())
    params.set('to', new Date(start + 24 * 3600 * 1000).toISOString())
    navigate(`/create-booking?${params.toString()}`)
  }

  const step = (dir: 1 | -1) => {
    if (view === 'day') {
setSelected((s) => addDays(s, dir))
} else if (view === 'week') {
setSelected((s) => addDays(s, dir * 7))
} else {
setSelected((s) => addMonths(s, dir))
}
  }

  const periodLabel = useMemo(() => {
    const fmt = (d: AgencyDate, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, {
      timeZone: AGENCY_TIME_ZONE, ...opts,
    }).format(new Date(boundsOf(d).start + 12 * 3600 * 1000))
    if (view === 'day') {
return fmt(selected, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}
    if (view === 'week') {
      return `${fmt(range.start, { day: 'numeric', month: 'short' })} – ${fmt(range.end, { day: 'numeric', month: 'short', year: 'numeric' })}`
    }
    return fmt(selected, { month: 'long', year: 'numeric' })
  }, [view, selected, range, locale])

  const chip = (e: CalEvent) => (
    <button
      key={e.id}
      type="button"
      className="cal-chip"
      style={{ backgroundColor: e.color, color: e.textColor }}
      title={e.tooltip}
      onClick={() => openEvent(e)}
    >
      {e.title}
    </button>
  )

  const plusBtn = (d: AgencyDate, carId?: string) => (canCreate ? (
    <button
      type="button"
      className="cal-plus"
      aria-label={`${t.newBookingOn} ${dateKey(d)}`}
      title={`${t.newBookingOn} ${dateKey(d)}`}
      onClick={() => createOn(d, carId)}
    >
      +
    </button>
  ) : null)

  // ---- Vehicles view: true vehicle x day grid ----
  const renderVehicles = () => {
    const dim = daysInMonth(selected.year, selected.month)
    const monthStart = boundsOf({ year: selected.year, month: selected.month, day: 1 }).start
    const monthEnd = boundsOf({ year: selected.year, month: selected.month, day: dim }).end
    // Rows: fleet cars + any car referenced by a booking but missing
    // from the fleet fetch, so a booking is never row-less/hidden.
    const rows = new Map<string, { id: string, label: string, plate: string }>()
    cars.forEach((car) => rows.set(car._id as string, {
      id: car._id as string, label: car.name, plate: car.licensePlate || '',
    }))
    bookings.forEach((booking) => {
      const car = carOf(booking)
      if (car?._id && !rows.has(car._id)) {
        rows.set(car._id, { id: car._id, label: car.name || t.deletedCar, plate: car.licensePlate || '' })
      } else if (!car && booking.carId && !rows.has(booking.carId)) {
        // Deleted car (or car outside the fleet fetch): the booking
        // keeps its own row, labelled honestly, never hidden.
        rows.set(booking.carId, { id: booking.carId, label: t.deletedCar, plate: '' })
      }
    })
    const rowList = [...rows.values()].sort((a, b) => a.label.localeCompare(b.label))
    if (rowList.length === 0) {
      return <Typography sx={{ p: 2 }}>{t.emptyCars}</Typography>
    }
    const dayCol = (ms: number) => {
      const p = agencyDateParts(new Date(ms))
      if (p.year !== selected.year || p.month !== selected.month) {
        return ms < monthStart ? 1 : dim
      }
      return p.day
    }
    return (
      <div className="cal-vehicles" role="grid" aria-label={t.vehicles}>
        <div className="cal-vehicles-head" style={{ gridTemplateColumns: `180px repeat(${dim}, minmax(38px, 1fr))` }}>
          <div className="cal-vehicles-corner">{t.vehicles}</div>
          {Array.from({ length: dim }, (_, i) => {
            const d = { year: selected.year, month: selected.month, day: i + 1 }
            return (
              <div key={i} className={`cal-vehicles-day${sameDate(d, today) ? ' cal-today-col' : ''}`}>
                {i + 1}
              </div>
            )
          })}
        </div>
        {rowList.map((row) => {
          const rowEvents = events.filter((e) => (e.carId === row.id || (e.kind === 'block' && !e.carId)) && e.fromMs <= monthEnd && e.toMs > monthStart)
          // Greedy lane assignment so overlapping bars stack, never hide.
          const laneEnds: number[] = []
          const placed = rowEvents.map((e) => {
            const startDay = dayCol(Math.max(e.fromMs, monthStart))
            const endDay = dayCol(Math.min(e.toMs - 1, monthEnd))
            let lane = laneEnds.findIndex((end) => end < startDay)
            if (lane === -1) {
              lane = laneEnds.length
              laneEnds.push(endDay)
            } else {
              laneEnds[lane] = endDay
            }
            return { e, startDay, endDay, lane }
          })
          const lanes = Math.max(1, laneEnds.length)
          return (
            <div
              key={row.id}
              className="cal-vehicles-row"
              style={{
                gridTemplateColumns: `180px repeat(${dim}, minmax(38px, 1fr))`,
                minHeight: lanes * 28 + 8,
              }}
            >
              <div className="cal-vehicles-car" title={`${row.label}${row.plate ? ` (${row.plate})` : ''}`}>
                <span className="cal-vehicles-car-name">{row.label}</span>
                {row.plate && <span className="cal-vehicles-car-plate">{row.plate}</span>}
                {rowEvents.length === 0 && <span className="cal-free">{t.free}</span>}
              </div>
              {Array.from({ length: dim }, (_, i) => (
                <div
                  key={i}
                  className={`cal-vehicles-cell${sameDate({ year: selected.year, month: selected.month, day: i + 1 }, today) ? ' cal-today-col' : ''}`}
                  style={{ gridColumn: i + 2, gridRow: `1 / span ${lanes}` }}
                >
                  {plusBtn({ year: selected.year, month: selected.month, day: i + 1 }, row.id)}
                </div>
              ))}
              {placed.map(({ e, startDay, endDay, lane }) => (
                <button
                  key={e.id}
                  type="button"
                  className="cal-bar"
                  style={{
                    backgroundColor: e.color,
                    color: e.textColor,
                    gridColumn: `${startDay + 1} / ${endDay + 2}`,
                    gridRow: lane + 1,
                  }}
                  title={e.tooltip}
                  onClick={() => openEvent(e)}
                >
                  {e.title}
                </button>
              ))}
            </div>
          )
        })}
      </div>
    )
  }

  const renderMonth = () => {
    const cells = Array.from({ length: 42 }, (_, i) => addDays(range.start, i))
    const weekdayFmt = new Intl.DateTimeFormat(locale, { timeZone: AGENCY_TIME_ZONE, weekday: 'short' })
    return (
      <div className="cal-month">
        <div className="cal-month-head">
          {cells.slice(0, 7).map((d) => (
            <div key={dateKey(d)}>{weekdayFmt.format(new Date(boundsOf(d).start + 12 * 3600 * 1000))}</div>
          ))}
        </div>
        <div className="cal-month-grid">
          {cells.map((d) => {
            const dayEvents = eventsOn(d)
            const inMonth = d.month === selected.month
            return (
              <div
                key={dateKey(d)}
                className={`cal-month-cell${inMonth ? '' : ' cal-out-month'}${sameDate(d, today) ? ' cal-today-cell' : ''}`}
              >
                <div className="cal-month-cell-head">
                  <button
                    type="button"
                    className="cal-day-number"
                    onClick={() => {
 setSelected(d); setView('day') 
}}
                  >
                    {d.day}
                  </button>
                  {plusBtn(d)}
                </div>
                {dayEvents.slice(0, 4).map(chip)}
                {dayEvents.length > 4 && (
                  <button
                    type="button"
                    className="cal-more"
                    onClick={() => {
 setSelected(d); setView('day') 
}}
                  >
                    {`+${dayEvents.length - 4} ${t.more}`}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const renderWeek = () => {
    const days = Array.from({ length: 7 }, (_, i) => addDays(range.start, i))
    const headFmt = new Intl.DateTimeFormat(locale, { timeZone: AGENCY_TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short' })
    return (
      <div className="cal-week">
        {days.map((d) => (
          <div key={dateKey(d)} className={`cal-week-col${sameDate(d, today) ? ' cal-today-cell' : ''}`}>
            <div className="cal-week-head">
              <button type="button" className="cal-day-number" onClick={() => {
 setSelected(d); setView('day') 
}}>
                {isolateBidi(headFmt.format(new Date(boundsOf(d).start + 12 * 3600 * 1000)))}
              </button>
              {plusBtn(d)}
            </div>
            {eventsOn(d).map(chip)}
          </div>
        ))}
      </div>
    )
  }

  const renderDay = () => {
    const dayEvents = eventsOn(selected)
    if (dayEvents.length === 0) {
return <Typography sx={{ p: 2 }}>{t.empty}</Typography>
}
    return (
      <div className="cal-day-list">
        {dayEvents.map((e) => (
          <button
            key={e.id}
            type="button"
            className="cal-day-row"
            style={{ borderInlineStartColor: e.color }}
            title={e.tooltip}
            onClick={() => openEvent(e)}
          >
            <span className="cal-day-time">
              {`${isolateBidi(timeFmt.format(new Date(e.fromMs)))} → ${isolateBidi(dateTimeFmt.format(new Date(e.toMs)))}`}
            </span>
            <span className="cal-day-title">{e.tooltip}</span>
          </button>
        ))}
      </div>
    )
  }

  const legendStatuses = [
    bookcarsTypes.BookingStatus.Pending,
    bookcarsTypes.BookingStatus.Reserved,
    bookcarsTypes.BookingStatus.Deposit,
    bookcarsTypes.BookingStatus.Paid,
    bookcarsTypes.BookingStatus.Cancelled,
    bookcarsTypes.BookingStatus.Void,
  ]

  const views: { key: CalendarView, label: string }[] = [
    { key: 'vehicles', label: t.vehicles },
    { key: 'month', label: t.month },
    { key: 'week', label: t.week },
    { key: 'day', label: t.day },
  ]

  return (
    <div className="cal" dir={language === 'ar' ? 'rtl' : 'ltr'}>
      <div className="cal-toolbar">
        <div className="cal-nav">
          <Button size="small" variant="outlined" aria-label={t.prev} onClick={() => step(-1)}>‹</Button>
          <Button size="small" variant="outlined" onClick={() => setSelected(today)}>{t.today}</Button>
          <Button size="small" variant="outlined" aria-label={t.next} onClick={() => step(1)}>›</Button>
          <span className="cal-period">{periodLabel}</span>
          {loading && <span className="cal-loading" aria-live="polite">{t.loading}</span>}
        </div>
        <div className="cal-views" role="group" aria-label={t.month}>
          {views.map((v) => (
            <Button
              key={v.key}
              size="small"
              variant={view === v.key ? 'contained' : 'outlined'}
              aria-pressed={view === v.key}
              onClick={() => setView(v.key)}
            >
              {v.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="cal-legend">
        {legendStatuses.map((status) => (
          <span key={status} className="cal-legend-item">
            <span
              className="cal-legend-dot"
              style={{ backgroundColor: helper.getBookingStatusBackgroundColor(status) }}
            />
            {helper.getBookingStatus(status)}
          </span>
        ))}
        <span className="cal-legend-item">
          <span className="cal-legend-dot" style={{ backgroundColor: MAINTENANCE_COLOR }} />
          {t.maintenance}
        </span>
      </div>
      <Typography variant="body2" className="cal-help">{t.help}</Typography>

      {(partial || carsPartial) && (
        <Typography sx={{ p: 1 }} color="warning.main">{bookingsStrings.PARTIAL_DATA}</Typography>
      )}
      {error && (
        <div className="cal-error" role="alert">
          <span>{t.error}</span>
          <Button size="small" variant="contained" onClick={() => setRetryNonce((n) => n + 1)}>{t.retry}</Button>
        </div>
      )}
      {statuses.length === 0 && (
        <Typography sx={{ p: 2 }}>{t.emptyStatuses}</Typography>
      )}
      {statuses.length > 0 && !loading && !error && bookings.length === 0 && view !== 'day' && (
        <Typography sx={{ p: 2 }}>{t.empty}</Typography>
      )}

      <div className={`cal-body${isMobile ? ' cal-body-mobile' : ''}`}>
        {view === 'vehicles' && renderVehicles()}
        {view === 'month' && renderMonth()}
        {view === 'week' && renderWeek()}
        {view === 'day' && renderDay()}
      </div>
    </div>
  )
}

export default VehicleScheduler
