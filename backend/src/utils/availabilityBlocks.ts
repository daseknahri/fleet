/**
 * R36 (gap-hunt #1 + #3) - pure core for date blocks (agency
 * closure / per-car garage weeks) and the waitlist / abandoned
 * checkout capture. No DB, no mail: every decision the
 * controllers and the booking funnel make is computed here so it
 * is unit-testable without Mongo.
 *
 * Boundary rule mirrors booking-vs-booking overlap (F4 / W1 #4):
 * ranges that only touch (block.to === pickup, return ===
 * block.from) do NOT overlap - a car back from the garage at
 * 10:00 can go out at 10:00.
 */

export type DateBlockScope = 'agency' | 'car'
export type DateBlockReason = 'closure' | 'maintenance' | 'ownerUse' | 'other'
export type WaitlistSource = 'waitlist' | 'abandoned'
export type WaitlistContactType = 'email' | 'whatsapp'
export type WaitlistStatus = 'pending' | 'notified' | 'expired' | 'reminded'
export type SupportedLocale = 'fr' | 'ar' | 'en' | 'es'

export const DATE_BLOCK_REASONS: readonly DateBlockReason[] = ['closure', 'maintenance', 'ownerUse', 'other']
export const WAITLIST_CONSENT_VERSION = 'waitlist-consent-v1'
/** One abandoned-checkout reminder, never a sequence. */
export const ABANDONED_REMINDER_DELAY_MS = 2 * 60 * 60 * 1000
/** Entries die with their dates; this caps a far-future entry. */
export const WAITLIST_MAX_HORIZON_MS = 180 * 24 * 60 * 60 * 1000

export interface DateBlockLike {
  _id?: { toString(): string } | string
  scope: DateBlockScope
  supplier: { toString(): string } | string
  car?: { toString(): string } | string | null
  reason?: DateBlockReason
  label?: string
  from: Date | string
  to: Date | string
  createdAt?: Date | string
}

export interface WaitlistEntryLike {
  _id?: { toString(): string } | string
  supplier?: { toString(): string } | string | null
  car?: { toString(): string } | string | null
  carType?: string | null
  contactType: WaitlistContactType
  contact: string
  from: Date | string
  to: Date | string
  locale?: string
  source: WaitlistSource
  status: WaitlistStatus
  consentAt?: Date | string | null
  expiresAt: Date | string
  remindAt?: Date | string | null
  remindedAt?: Date | string | null
  notifiedAt?: Date | string | null
}

const time = (value: Date | string | undefined | null): number => (
  value ? new Date(value).getTime() : Number.NaN
)

export const rangesOverlap = (
  aFrom: Date | string,
  aTo: Date | string,
  bFrom: Date | string,
  bTo: Date | string,
): boolean => time(aFrom) < time(bTo) && time(aTo) > time(bFrom)

/** A block applies to a booking window of `carId` at `supplierId`. */
export const blockAppliesTo = (
  block: DateBlockLike,
  supplierId: string,
  carId: string,
): boolean => {
  if (String(block.supplier) !== supplierId) {
    return false
  }
  if (block.scope === 'agency') {
    return true
  }
  return !!block.car && String(block.car) === carId
}

export interface DateBlockRefusal {
  code: 'AGENCY_CLOSED' | 'CAR_DATE_BLOCKED'
  block: DateBlockLike
  message: string
}

/**
 * The refusal for a NEW booking window, or null. Existing
 * bookings are never refused by a block created after them:
 * when `bookingCreatedAt` predates the block, the block is
 * skipped (staff were warned about the overlap at creation;
 * the booking itself is untouched). A booking with no
 * createdAt is new (unsaved) and is refused.
 */
export const dateBlockRefusal = (
  blocks: readonly DateBlockLike[],
  supplierId: string,
  carId: string,
  from: Date | string,
  to: Date | string,
  bookingCreatedAt?: Date | string | null,
): DateBlockRefusal | null => {
  for (const block of blocks) {
    if (!blockAppliesTo(block, supplierId, carId)) {
      continue
    }
    if (!rangesOverlap(from, to, block.from, block.to)) {
      continue
    }
    if (bookingCreatedAt && block.createdAt && time(bookingCreatedAt) < time(block.createdAt)) {
      continue
    }
    const fromDay = new Date(block.from).toISOString().slice(0, 10)
    const toDay = new Date(block.to).toISOString().slice(0, 10)
    if (block.scope === 'agency') {
      return {
        code: 'AGENCY_CLOSED',
        block,
        message: `AGENCY_CLOSED: The agency is closed from ${fromDay} to ${toDay} and cannot take a booking over those dates. Choose other dates.`,
      }
    }
    return {
      code: 'CAR_DATE_BLOCKED',
      block,
      message: `CAR_DATE_BLOCKED: This car is unavailable from ${fromDay} to ${toDay}. Choose other dates or another car.`,
    }
  }
  return null
}

/** Validate a block create/update payload. Returns an error code or null. */
export const invalidDateBlockField = (payload: {
  scope?: unknown
  car?: unknown
  reason?: unknown
  label?: unknown
  from?: unknown
  to?: unknown
}): string | null => {
  if (payload.scope !== 'agency' && payload.scope !== 'car') {
    return 'DATE_BLOCK_SCOPE'
  }
  if (payload.scope === 'car' && (typeof payload.car !== 'string' || !payload.car)) {
    return 'DATE_BLOCK_CAR'
  }
  if (payload.reason !== undefined && !DATE_BLOCK_REASONS.includes(payload.reason as DateBlockReason)) {
    return 'DATE_BLOCK_REASON'
  }
  if (payload.label !== undefined && (typeof payload.label !== 'string' || payload.label.length > 200)) {
    return 'DATE_BLOCK_LABEL'
  }
  const from = time(payload.from as string)
  const to = time(payload.to as string)
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
    return 'DATE_BLOCK_DATES'
  }
  return null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export const normalizeWaitlistContact = (
  contactType: unknown,
  contact: unknown,
): { contactType: WaitlistContactType, contact: string } | null => {
  if (typeof contact !== 'string') {
    return null
  }
  if (contactType === 'email') {
    const email = contact.trim().toLowerCase()
    return EMAIL_RE.test(email) && email.length <= 254 ? { contactType, contact: email } : null
  }
  if (contactType === 'whatsapp') {
    const digits = contact.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '')
    const bare = digits.replace(/^\+/, '')
    return bare.length >= 8 && bare.length <= 15 ? { contactType, contact: `+${bare}` } : null
  }
  return null
}

export const asSupportedLocale = (value: unknown): SupportedLocale => (
  value === 'fr' || value === 'ar' || value === 'es' || value === 'en' ? value : 'fr'
)

/**
 * Validate a public waitlist / abandoned capture. Consent is
 * mandatory and explicit (Law 09-08 marketing contact): no
 * consent, no entry - there is no pre-ticked path anywhere.
 */
export const invalidWaitlistField = (payload: {
  contactType?: unknown
  contact?: unknown
  from?: unknown
  to?: unknown
  consent?: unknown
}, now: Date = new Date()): string | null => {
  if (payload.consent !== true) {
    return 'WAITLIST_CONSENT_REQUIRED'
  }
  if (!normalizeWaitlistContact(payload.contactType, payload.contact)) {
    return 'WAITLIST_CONTACT'
  }
  const from = time(payload.from as string)
  const to = time(payload.to as string)
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) {
    return 'WAITLIST_DATES'
  }
  if (to <= now.getTime()) {
    return 'WAITLIST_DATES_PAST'
  }
  if (from - now.getTime() > WAITLIST_MAX_HORIZON_MS) {
    return 'WAITLIST_DATES_TOO_FAR'
  }
  return null
}

/** Dedupe: same contact + same car/supplier + same window + source = one entry. */
export const waitlistDedupeKey = (entry: {
  supplier?: string | null
  car?: string | null
  carType?: string | null
  contactType: WaitlistContactType
  contact: string
  from: Date | string
  to: Date | string
  source: WaitlistSource
}): string => [
  entry.source,
  entry.supplier || '',
  entry.car || '',
  entry.carType || '',
  entry.contactType,
  entry.contact,
  new Date(entry.from).toISOString(),
  new Date(entry.to).toISOString(),
].join('|')

export const waitlistExpiresAt = (to: Date | string): Date => new Date(to)

/** An entry is dead once its window has passed (or expiry hit). */
export const waitlistExpired = (entry: WaitlistEntryLike, now: Date = new Date()): boolean => (
  time(entry.expiresAt) <= now.getTime() || time(entry.to) <= now.getTime()
)

/**
 * Does a freed car (cancellation / unblock) match this entry?
 * Car-specific entries match that car; category entries match
 * the car's type; supplier-only entries match any car of the
 * supplier. The entry window must overlap the freed window,
 * consent must be recorded, and only pending entries notify -
 * exactly once (the caller claims pending -> notified).
 */
export const waitlistMatchesFreedCar = (
  entry: WaitlistEntryLike,
  freed: {
    supplierId: string
    carId: string
    carType?: string | null
    from: Date | string
    to: Date | string
  },
  now: Date = new Date(),
): boolean => {
  if (entry.status !== 'pending' || entry.source !== 'waitlist') {
    return false
  }
  if (!entry.consentAt) {
    return false
  }
  if (waitlistExpired(entry, now)) {
    return false
  }
  if (entry.supplier && String(entry.supplier) !== freed.supplierId) {
    return false
  }
  if (entry.car && String(entry.car) !== freed.carId) {
    return false
  }
  if (!entry.car && entry.carType && freed.carType && entry.carType !== freed.carType) {
    return false
  }
  return rangesOverlap(entry.from, entry.to, freed.from, freed.to)
}

/** Abandoned entries get exactly one reminder, after the delay, before expiry. */
export const abandonedReminderDue = (entry: WaitlistEntryLike, now: Date = new Date()): boolean => (
  entry.source === 'abandoned'
  && entry.status === 'pending'
  && !!entry.consentAt
  && !entry.remindedAt
  && !!entry.remindAt
  && time(entry.remindAt) <= now.getTime()
  && !waitlistExpired(entry, now)
)

const dayLabel = (value: Date | string): string => new Date(value).toISOString().slice(0, 10)

export const waitlistNotificationText = (
  locale: SupportedLocale,
  carName: string,
  from: Date | string,
  to: Date | string,
): { subject: string, body: string } => {
  const window = `${dayLabel(from)} → ${dayLabel(to)}`
  const texts: Record<SupportedLocale, { subject: string, body: string }> = {
    fr: {
      subject: `Bonne nouvelle : ${carName} est de nouveau disponible`,
      body: `Vous nous aviez demandé de vous prévenir : ${carName} est de nouveau disponible pour vos dates (${window}). Réservez vite sur notre site, ou répondez à ce message. Vous recevez ce message une seule fois, suite à votre demande.`,
    },
    ar: {
      subject: `خبر سار: ${carName} أصبحت متاحة من جديد`,
      body: `طلبتم منا إخباركم: ${carName} أصبحت متاحة من جديد لتواريخكم (${window}). احجزوا بسرعة على موقعنا أو ردّوا على هذه الرسالة. تتوصلون بهذه الرسالة مرة واحدة فقط بناءً على طلبكم.`,
    },
    en: {
      subject: `Good news: ${carName} is available again`,
      body: `You asked us to let you know: ${carName} is available again for your dates (${window}). Book quickly on our website, or reply to this message. You receive this message once only, following your request.`,
    },
    es: {
      subject: `Buenas noticias: ${carName} está disponible de nuevo`,
      body: `Nos pediste que te avisáramos: ${carName} está disponible de nuevo para tus fechas (${window}). Reserva rápido en nuestra web o responde a este mensaje. Recibes este mensaje una sola vez, según tu solicitud.`,
    },
  }
  return texts[locale]
}

export const abandonedReminderText = (
  locale: SupportedLocale,
  carName: string,
  from: Date | string,
  to: Date | string,
): { subject: string, body: string } => {
  const window = `${dayLabel(from)} → ${dayLabel(to)}`
  const texts: Record<SupportedLocale, { subject: string, body: string }> = {
    fr: {
      subject: `Votre réservation ${carName} vous attend`,
      body: `Vous aviez commencé une réservation pour ${carName} (${window}) sans la terminer. Elle est toujours possible sur notre site. Ceci est notre seul rappel, suite à votre accord.`,
    },
    ar: {
      subject: `حجزكم ${carName} في انتظاركم`,
      body: `بدأتم حجزًا لسيارة ${carName} (${window}) دون إتمامه. ما زال بإمكانكم إتمامه على موقعنا. هذا هو تذكيرنا الوحيد، بناءً على موافقتكم.`,
    },
    en: {
      subject: `Your ${carName} booking is waiting`,
      body: `You started a booking for ${carName} (${window}) without finishing it. You can still complete it on our website. This is our only reminder, following your consent.`,
    },
    es: {
      subject: `Tu reserva de ${carName} te espera`,
      body: `Empezaste una reserva para ${carName} (${window}) sin terminarla. Aún puedes completarla en nuestra web. Este es nuestro único recordatorio, según tu consentimiento.`,
    },
  }
  return texts[locale]
}
