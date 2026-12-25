import { z } from 'zod'
import isEmail from 'validator/es/lib/isEmail'
import { isPlausiblePhone } from '@/utils/formValidation'
import { intervalToDuration } from 'date-fns'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import * as helper from '@/utils/helper'
import { strings as commonStrings } from '@/lang/common'

const validateBirthDate = (car?: bookcarsTypes.Car, date?: Date) => {
    if (!car || !date || !bookcarsHelper.isDate(date)) {
        return false
    }
    const now = new Date()
    const sub = intervalToDuration({ start: date, end: now }).years ?? 0
    return sub >= car.minimumAge
}

const baseSchema = z.object({
    // Driver details
    fullName: z.string().optional(),
    email: z.string().refine((value) => !value || isEmail(value), {
        message: commonStrings.EMAIL_NOT_VALID,
    }).optional(),
    phone: z.string().refine((value) => !value || isPlausiblePhone(value), {
        message: commonStrings.PHONE_NOT_VALID,
    }).optional(),
    birthDate: z.date().optional(),
    tos: z.boolean({ message: commonStrings.TOS_ERROR }).refine((val) => val === true, {
        message: commonStrings.TOS_ERROR,
    }),

    // Payment options
    payLater: z.boolean().default(false).optional(),
    payDeposit: z.boolean().default(false).optional(),
    payInFull: z.boolean().default(false).optional(),

    // Booking options
    cancellation: z.boolean().default(false).optional(),
    amendments: z.boolean().default(false).optional(),
    theftProtection: z.boolean().default(false).optional(),
    collisionDamageWaiver: z.boolean().default(false).optional(),
    fullInsurance: z.boolean().default(false).optional(),
    additionalDriver: z.boolean().default(false).optional(),

    // Additional driver details
    additionalDriverFullName: z.string().optional(),
    additionalDriverEmail: z.string()
        .refine((value) => !value || isEmail(value), {
            message: commonStrings.EMAIL_NOT_VALID,
        }).optional(),
    additionalDriverPhone: z
        .string()
        .refine((value) => !value || isPlausiblePhone(value), {
            message: commonStrings.PHONE_NOT_VALID,
        }).optional()
    ,
    additionalDriverBirthDate: z.date().optional(),
})

const createBaseSchema = (car?: bookcarsTypes.Car, requireDriver = false) => {
    if (requireDriver) {
        // Guest checkout creates an account from the driver details, so they
        // are required and validated in-app instead of relying on native
        // browser bubbles. Signed-in users keep the optional schema because
        // the driver section is not rendered for them.
        return baseSchema.merge(
            z.object({
                fullName: z.string({ message: commonStrings.REQUIRED_FIELD }).trim().min(1, { message: commonStrings.REQUIRED_FIELD }),
                email: z.string({ message: commonStrings.REQUIRED_FIELD }).trim().min(1, { message: commonStrings.REQUIRED_FIELD }).refine((value) => isEmail(value), {
                    message: commonStrings.EMAIL_NOT_VALID,
                }),
                phone: z.string({ message: commonStrings.REQUIRED_FIELD }).trim().min(1, { message: commonStrings.REQUIRED_FIELD }).refine((value) => isPlausiblePhone(value), {
                    message: commonStrings.PHONE_NOT_VALID,
                }),
                birthDate: z.date({ message: commonStrings.REQUIRED_FIELD }).refine(
                    (date) => !car || validateBirthDate(car, date),
                    {
                        message: car?.minimumAge ? helper.getBirthDateError(car.minimumAge) : '',
                    }
                ),
            })
        )
    }

    if (car) {
        return baseSchema.merge(
            z.object({
                birthDate: z.date().refine(
                    (date) => !date || validateBirthDate(car, date),
                    {
                        message: car.minimumAge ? helper.getBirthDateError(car.minimumAge) : '',
                    }
                ).optional(),
                additionalDriverBirthDate: z.date().refine(
                    (date) => !date || validateBirthDate(car, date),
                    {
                        message: car.minimumAge ? helper.getBirthDateError(car.minimumAge) : '',
                    }
                ).optional(),
            })
        )
    }

    return baseSchema
}

export type FormFields = z.infer<ReturnType<typeof createSchema>>

export const createSchema = (car?: bookcarsTypes.Car, requireDriver = false) => createBaseSchema(car, requireDriver).superRefine((data, ctx) => {
    if (!data.additionalDriver) return
    if (!data.additionalDriverFullName?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverFullName'], message: commonStrings.REQUIRED_FIELD })
    if (!data.additionalDriverEmail || !isEmail(data.additionalDriverEmail)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverEmail'], message: commonStrings.EMAIL_NOT_VALID })
    if (!data.additionalDriverPhone || !isPlausiblePhone(data.additionalDriverPhone)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverPhone'], message: commonStrings.PHONE_NOT_VALID })
    if (!data.additionalDriverBirthDate || (car && !validateBirthDate(car, data.additionalDriverBirthDate))) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['additionalDriverBirthDate'], message: car?.minimumAge ? helper.getBirthDateError(car.minimumAge) : commonStrings.REQUIRED_FIELD })
})
