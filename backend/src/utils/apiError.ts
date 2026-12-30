import { Request, Response } from 'express'
import { tFor } from '../lang/i18n'

// R22 — stable error codes + localized messages for the validation
// errors added in R20/R21 (and notifications). Backward compatible:
// the body is JSON { message, code }; `message` is the same English
// text as before when no supported language is known, and the admin
// error helper already reads `.message` from object bodies. Language
// resolution: :language path param, ?lang=/?language=, then the
// Accept-Language header (the admin/frontend axios instances send the
// app language there). The global i18n.locale is NOT used (R32: it is
// never mutated; every translation passes its locale explicitly).
// R23: the remaining raw-English error bodies are localized by
// utils/errorLocalization middleware for fr/ar/es.

export type ApiErrorCode =
  | 'INVALID_PAGE_OR_SIZE'
  | 'INVALID_BOOKING_STATUSES'
  | 'INVALID_BOOKING_SUPPLIERS'
  | 'INVALID_BOOKING_FILTER'
  | 'INVALID_BOOKING_KEYWORD'
  | 'INVALID_BOOKING_CAR'
  | 'INVALID_BOOKING_LOCATION_FILTER'
  | 'INVALID_DATE_FILTER'
  | 'INVALID_SUPPLIERS'
  | 'INVALID_USER_TYPES'
  | 'INVALID_USER_ID'
  | 'INVALID_CAR_ID'
  | 'INVALID_COUNTRY_ID'
  | 'INVALID_LOCATION_ID'
  | 'INVALID_CAR_FILTERS'
  | 'INVALID_FLEET_STATUS'
  | 'INVALID_SUPPLIER_OR_PICKUP_LOCATION'
  | 'INVALID_SUPPLIERS_FILTER'
  | 'INVALID_PICKUP_LOCATION'
  | 'INVALID_SORT'
  | 'INVALID_NOTIFICATION_IDS'
  | 'EMAIL_ALREADY_EXISTS'
  | 'DUPLICATE_CLIENT_IDENTITY'

type SupportedLanguage = 'en' | 'fr' | 'ar' | 'es'

const MESSAGES: Record<ApiErrorCode, Record<SupportedLanguage, string>> = {
  INVALID_PAGE_OR_SIZE: {
    en: 'Invalid page or size',
    fr: 'Page ou taille invalide',
    ar: 'الصفحة أو الحجم غير صالح',
    es: 'Página o tamaño no válido',
  },
  INVALID_BOOKING_STATUSES: {
    en: 'Invalid booking statuses',
    fr: 'Statuts de réservation invalides',
    ar: 'حالات الحجز غير صالحة',
    es: 'Estados de reserva no válidos',
  },
  INVALID_BOOKING_SUPPLIERS: {
    en: 'Invalid booking suppliers',
    fr: 'Agences de réservation invalides',
    ar: 'وكالات الحجز غير صالحة',
    es: 'Agencias de reserva no válidas',
  },
  INVALID_BOOKING_FILTER: {
    en: 'Invalid booking filter',
    fr: 'Filtre de réservation invalide',
    ar: 'عامل تصفية الحجز غير صالح',
    es: 'Filtro de reserva no válido',
  },
  INVALID_BOOKING_KEYWORD: {
    en: 'Invalid booking keyword',
    fr: 'Mot-clé de réservation invalide',
    ar: 'الكلمة المفتاحية للحجز غير صالحة',
    es: 'Palabra clave de reserva no válida',
  },
  INVALID_BOOKING_CAR: {
    en: 'Invalid booking car',
    fr: 'Véhicule de réservation invalide',
    ar: 'سيارة الحجز غير صالحة',
    es: 'Vehículo de reserva no válido',
  },
  INVALID_BOOKING_LOCATION_FILTER: {
    en: 'Invalid booking location filter',
    fr: 'Filtre de lieu de réservation invalide',
    ar: 'عامل تصفية موقع الحجز غير صالح',
    es: 'Filtro de ubicación de reserva no válido',
  },
  INVALID_DATE_FILTER: {
    en: 'Invalid date filter',
    fr: 'Filtre de dates invalide',
    ar: 'عامل تصفية التاريخ غير صالح',
    es: 'Filtro de fechas no válido',
  },
  INVALID_SUPPLIERS: {
    en: 'Invalid suppliers',
    fr: 'Agences invalides',
    ar: 'الوكالات غير صالحة',
    es: 'Agencias no válidas',
  },
  INVALID_USER_TYPES: {
    en: 'Invalid user types',
    fr: "Types d'utilisateur invalides",
    ar: 'أنواع المستخدم غير صالحة',
    es: 'Tipos de usuario no válidos',
  },
  INVALID_USER_ID: {
    en: 'Invalid user id',
    fr: "Identifiant d'utilisateur invalide",
    ar: 'معرف المستخدم غير صالح',
    es: 'Identificador de usuario no válido',
  },
  INVALID_CAR_ID: {
    en: 'Invalid car id',
    fr: 'Identifiant de véhicule invalide',
    ar: 'معرف السيارة غير صالح',
    es: 'Identificador de vehículo no válido',
  },
  INVALID_COUNTRY_ID: {
    en: 'Invalid country id',
    fr: 'Identifiant de pays invalide',
    ar: 'معرف البلد غير صالح',
    es: 'Identificador de país no válido',
  },
  INVALID_LOCATION_ID: {
    en: 'Invalid location id',
    fr: 'Identifiant de lieu invalide',
    ar: 'معرف الموقع غير صالح',
    es: 'Identificador de ubicación no válido',
  },
  INVALID_CAR_FILTERS: {
    en: 'Invalid car filters',
    fr: 'Filtres de véhicules invalides',
    ar: 'عوامل تصفية السيارات غير صالحة',
    es: 'Filtros de vehículos no válidos',
  },
  INVALID_FLEET_STATUS: {
    en: 'Invalid fleet status',
    fr: 'Statut de flotte invalide',
    ar: 'حالة الأسطول غير صالحة',
    es: 'Estado de flota no válido',
  },
  INVALID_SUPPLIER_OR_PICKUP_LOCATION: {
    en: 'Invalid supplier or pickup location',
    fr: 'Agence ou lieu de prise en charge invalide',
    ar: 'الوكالة أو موقع الاستلام غير صالح',
    es: 'Agencia o lugar de recogida no válido',
  },
  INVALID_SUPPLIERS_FILTER: {
    en: 'Invalid suppliers filter',
    fr: "Filtre d'agences invalide",
    ar: 'عامل تصفية الوكالات غير صالح',
    es: 'Filtro de agencias no válido',
  },
  INVALID_PICKUP_LOCATION: {
    en: 'Invalid pickup location',
    fr: 'Lieu de prise en charge invalide',
    ar: 'موقع الاستلام غير صالح',
    es: 'Lugar de recogida no válido',
  },
  INVALID_SORT: {
    en: 'Invalid sort',
    fr: 'Tri invalide',
    ar: 'الفرز غير صالح',
    es: 'Ordenación no válida',
  },
  INVALID_NOTIFICATION_IDS: {
    en: 'ids must be an array',
    fr: 'ids doit être un tableau',
    ar: 'يجب أن تكون المعرفات مصفوفة',
    es: 'ids debe ser una lista',
  },
  // Create-user 409 fix (19 Dec 2026): duplicate email / identity on
  // client create. The body also carries `field` and, only when the
  // caller may already see the record, `existing` (see userController).
  EMAIL_ALREADY_EXISTS: {
    en: 'This email already exists — open the existing client or use another email.',
    fr: 'Cet e-mail existe déjà — ouvrez le client existant ou utilisez un autre e-mail.',
    ar: 'هذا البريد موجود مسبقا — افتح العميل الموجود أو استخدم بريدا آخر.',
    es: 'Este correo ya existe: abre el cliente existente o usa otro correo.',
  },
  DUPLICATE_CLIENT_IDENTITY: {
    en: 'This identity number already exists for this agency — open the existing client or check the number.',
    fr: 'Ce numéro d’identité existe déjà pour cette agence — ouvrez le client existant ou vérifiez le numéro.',
    ar: 'رقم الهوية هذا موجود مسبقا لدى هذه الوكالة — افتح العميل الموجود أو تحقق من الرقم.',
    es: 'Este número de identidad ya existe para esta agencia: abre el cliente existente o comprueba el número.',
  },
}

const SUPPORTED: SupportedLanguage[] = ['en', 'fr', 'ar', 'es']

const asSupported = (value: unknown): SupportedLanguage | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const code = value.trim().toLowerCase().slice(0, 2) as SupportedLanguage
  return SUPPORTED.includes(code) ? code : undefined
}

export const resolveRequestLanguage = (req: Request): SupportedLanguage => {
  const fromParam = asSupported(req.params?.language)
  if (fromParam) {
    return fromParam
  }
  const fromQuery = asSupported(req.query?.lang) || asSupported(req.query?.language)
  if (fromQuery) {
    return fromQuery
  }
  const header = req.headers?.['accept-language']
  if (typeof header === 'string') {
    for (const part of header.split(',')) {
      const lang = asSupported(part.split(';')[0])
      if (lang) {
        return lang
      }
    }
  }
  return 'en'
}

/** R32 (gap-hunt #1): translate an API error in the request language. */
export const tForRequest = (req: Request, key: string): string => (
  tFor(resolveRequestLanguage(req), key)
)

export const sendApiError = (
  req: Request,
  res: Response,
  status: number,
  code: ApiErrorCode,
  extra?: Record<string, unknown>,
) => {
  const language = resolveRequestLanguage(req)
  res.status(status).json({ message: MESSAGES[code][language], code, ...extra })
}
