import { z } from 'zod'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings } from '@/lang/create-car'
import { strings as commonStrings } from '@/lang/common'
import env from '@/config/env.config'
import { supplierSchema, optionSchema } from '@/models/common'

const numberRegex = /^\d+(\.\d+)?$/

// Harden 26 Dec 2026 - money fields carried no ceiling: a typed
// 999999999 daily price / deposit / franchise passed zod and only
// failed (or worse, stored) server-side. Same 10M ceiling as
// formValidation.MAX_FORM_MONEY_AMOUNT; purchase price gets 100M.
const MAX_CAR_MONEY = 10_000_000
const moneyField = (val: string, required = false, max = MAX_CAR_MONEY): boolean => (
  val === '' ? !required : numberRegex.test(val) && Number(val) <= max
)

const dateBasedPriceSchema = z.object({
  _id: z.string().optional(),
  startDate: z.date().nullable(),
  endDate: z.date().nullable(),
  // E2E-A: Number('')/Number(' ')/Number('-5') all passed the old
  // isNaN check - a date price must be a real non-negative amount.
  dailyPrice: z.string()
    .refine((val) => /^\d+(\.\d+)?$/.test(val.trim()) && Number(val) <= MAX_CAR_MONEY, { message: commonStrings.REQUIRED }),
})

export type DateBasedPrice = z.infer<typeof dateBasedPriceSchema>

export const schema = z.object({
  // F5b (W2-22): the name must be non-blank — the server requires it
  // and an empty name used to pass zod and fail server-side generic.
  name: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.FIELD_NOT_VALID }),
  // F5b (W2-22): the plate is required server-side since F5a (create
  // + update) — zod must say so too instead of passing an empty plate.
  licensePlate: z.string().refine((val) => val.trim().length > 0, { message: commonStrings.FIELD_NOT_VALID }).optional(),
  // F5b (W2-12/W2-13/W2-19): vehicle identity + odometer + insurance
  // policy (all optional).
  make: z.string().optional(),
  model: z.string().optional(),
  year: z.string()
    .refine((val) => !val || /^\d{4}$/.test(val), { message: strings.YEAR_NOT_VALID })
    .refine(
      (val) => {
        if (!val) {
          return true // if no value is provided, skip the validation
        }
        const year = Number.parseInt(val, 10)
        return year >= 1900 && year <= new Date().getFullYear() + 1
      },
      { message: strings.YEAR_NOT_VALID }
    )
    .optional(),
  odometerKm: z.string().refine((val) => !val || (numberRegex.test(val) && Number(val) <= 9_999_999), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  insuranceProvider: z.string().optional(),
  insurancePolicyNumber: z.string().optional(),
  // Owner controls (19 Dec 2026): per-car insurance/franchise, editable.
  insuranceType: z.string().optional(),
  franchiseAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  franchiseReducedAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  franchiseBuybackDailyRate: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  supplier: supplierSchema.optional(),
  minimumAge: z.string()
    // F5b (W2-22): the minimum age is required server-side — an empty
    // value used to pass zod and fail server-side generic.
    .refine((val) => !!val && /^\d{2}$/.test(val), { message: commonStrings.FIELD_NOT_VALID })
    .refine(
      (val) => {
        if (!val) {
          return true // if no value is provided, skip the validation
        }
        const age = Number.parseInt(val, 10)
        return age >= env.MINIMUM_AGE && age <= 99
      },
      { message: strings.MINIMUM_AGE_NOT_VALID }
    ),
  locations: z.array(optionSchema),
  // F5b (W2-22): the daily price is required server-side — an empty
  // value used to pass zod and fail server-side generic.
  dailyPrice: z.string().refine((val) => moneyField(val, true), { message: commonStrings.FIELD_NOT_VALID }),
  discountedDailyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  hourlyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }),
  discountedHourlyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  biWeeklyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  discountedBiWeeklyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  weeklyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  discountedWeeklyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  monthlyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  discountedMonthlyPrice: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  // F5b (W2-22): the deposit is required server-side — an empty value
  // used to pass zod and fail server-side generic.
  deposit: z.string().refine((val) => moneyField(val, true), { message: commonStrings.FIELD_NOT_VALID }),
  available: z.boolean(),
  fullyBooked: z.boolean(),
  comingSoon: z.boolean(),
  // Fleet statuses (scorecard #15): operator-set state of the car.
  operationalStatus: z.nativeEnum(bookcarsTypes.CarOperationalStatus),
  blockOnPay: z.boolean(),
  type: z.string(),
  gearbox: z.string(),
  // E2E-A: seats/doors are parseInt-ed at payload time; empty or
  // non-numeric became NaN in the payload.
  seats: z.string().refine((val) => /^\d+$/.test(val.trim()) && Number(val) >= 1 && Number(val) <= 99, { message: commonStrings.FIELD_NOT_VALID }),
  doors: z.string().refine((val) => /^\d+$/.test(val.trim()) && Number(val) >= 1 && Number(val) <= 99, { message: commonStrings.FIELD_NOT_VALID }),
  aircon: z.boolean(),
  mileage: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  fuelPolicy: z.string(),
  cancellation: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  amendments: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  theftProtection: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  collisionDamageWaiver: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  fullInsurance: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  additionalDriver: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  range: z.string(),
  multimedia: z.array(z.enum([...bookcarsHelper.getAllMultimedias()] as [string, ...string[]])).optional(),
  rating: z.string().refine((val) => !val || (/^\d+(\.\d+)?$/.test(val.trim()) && Number(val) >= 0 && Number(val) <= 5), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  co2: z.string().refine((val) => !val || (numberRegex.test(val) && Number(val) <= 1000), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  tankCapacityLitres: z.string().refine((val) => !val || (numberRegex.test(val) && Number(val) <= 1000), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  // GA-PAR-08: financing block (flat form fields, assembled into the
  // financing sub-object at payload time) + document expiry dates.
  financingType: z.string().optional(),
  financingPurchasePrice: z.string().refine((val) => moneyField(val, false, 100_000_000), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  financingLender: z.string().optional(),
  financingInstalmentAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  financingDownPayment: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  financingDurationMonths: z.string().refine((val) => !val || (/^\d+$/.test(val) && Number(val) >= 1 && Number(val) <= 600), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  financingFirstDueDate: z.date().optional().nullable(),
  financingNextDueDate: z.date().optional().nullable(),
  financingRemainingAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  financingAutoDebit: z.boolean().optional(),
  insuranceExpiryDate: z.date().optional().nullable(),
  technicalInspectionExpiryDate: z.date().optional().nullable(),
  vignetteExpiryDate: z.date().optional().nullable(),
  // 26 Dec 2026 (adjusted C): paper/GPS amounts in the car form;
  // saving upserts the yearly recurrent expense (amount + expiry,
  // GPS amount + next due). Credit/leasing reuses financing
  // instalment + next due above.
  insuranceAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  technicalInspectionAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  vignetteAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  gpsAmount: z.string().refine((val) => moneyField(val), { message: commonStrings.FIELD_NOT_VALID }).optional(),
  gpsNextDueDate: z.date().optional().nullable(),
  otherDocumentExpiryDate: z.date().optional().nullable(),
  // Scorecard #17: garage block (flat form fields, assembled into the
  // garage sub-object at payload time). Name 1–200 chars when set
  // (enforced server-side; the form only requires the date order).
  garageName: z.string().optional(),
  garageSince: z.date().optional().nullable(),
  garageExpectedBack: z.date().optional().nullable(),
  // Oil/filter km fields removed 25 Dec 2026 (maintenance schedules
  // own them); stored car.service data stays for compatibility.
  isDateBasedPrice: z.boolean(),
  dateBasedPrices: z.array(dateBasedPriceSchema).optional(),
}).superRefine((data, ctx) => {
  // 26 Dec 2026 (adjusted C): an amount without its date cannot
  // become a recurrent expense due — say so on the amount field.
  const paperDates: Array<[string | undefined, Date | null | undefined, string]> = [
    [data.insuranceAmount, data.insuranceExpiryDate, 'insuranceAmount'],
    [data.technicalInspectionAmount, data.technicalInspectionExpiryDate, 'technicalInspectionAmount'],
    [data.vignetteAmount, data.vignetteExpiryDate, 'vignetteAmount'],
    [data.gpsAmount, data.gpsNextDueDate, 'gpsAmount'],
  ]
  for (const [amount, date, path] of paperDates) {
    if (amount && Number(amount) > 0 && !date) {
      ctx.addIssue({ code: 'custom', path: [path], message: strings.PAPER_AMOUNT_NEEDS_EXPIRY })
    }
  }
  if (data.gpsNextDueDate && !(data.gpsAmount && Number(data.gpsAmount) > 0)) {
    ctx.addIssue({ code: 'custom', path: ['gpsAmount'], message: strings.PAPER_AMOUNT_NEEDS_EXPIRY })
  }
  // Scorecard #17: expected back must not precede since.
  if (data.garageSince && data.garageExpectedBack && data.garageExpectedBack < data.garageSince) {
    ctx.addIssue({
      code: 'custom',
      path: ['garageExpectedBack'],
      message: strings.GARAGE_DATES_NOT_VALID,
    })
  }
})

export type FormFields = z.infer<typeof schema>
