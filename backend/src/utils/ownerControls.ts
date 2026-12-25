import * as bookcarsTypes from ':bookcars-types'

/**
 * Owner controls (user ruling 19 Dec 2026): insurance type, franchise
 * and deposit depend on the CAR and on the CLIENT. They are
 * owner-manageable per car (admin car form) and per booking
 * (Owner/Manager override with reason + audit), never hard-locked
 * defaults. The numbers below are only editable STARTING values from
 * Tangier-local research (19 Dec 2026): local franchise ~3,000-6,000
 * MAD by class (Logan/berline ~5,000), rachat partial to ~2,000-4,000,
 * rachat price ~50-120 MAD/day. The owner changes them per car; a
 * booking snapshot freezes what applied to that client.
 */
export const DEFAULT_FRANCHISE_MAD = 5000
export const DEFAULT_FRANCHISE_REDUCED_MAD = 2000
export const DEFAULT_BUYBACK_DAILY_MAD = 70

const clampMoney = (v: unknown, fallback: number): number => {
  const n = Number(v ?? fallback)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export interface CarInsuranceConfig {
  insuranceType?: bookcarsTypes.CarInsuranceType
  franchiseAmount?: number
  franchiseReducedAmount?: number
  franchiseBuybackDailyRate?: number
  deposit?: number
}

export const depositBelowFranchise = (depositAmount: unknown, franchiseAmount: unknown): boolean => {
  const deposit = Number(depositAmount)
  const franchise = Number(franchiseAmount)
  return Number.isFinite(deposit) && Number.isFinite(franchise) && franchise > 0 && deposit < franchise
}

export const depositFranchiseWarning = (depositAmount: unknown, franchiseAmount: unknown): string | null =>
  depositBelowFranchise(depositAmount, franchiseAmount)
    ? `DEPOSIT_BELOW_FRANCHISE: Deposit ${Number(depositAmount)} is below the franchise ${Number(franchiseAmount)}; the difference is unsecured if the client does not pay the damage.`
    : null

/**
 * Booking insurance snapshot from the car's owner-set config + the
 * options taken. RC-only is NOT tous risques: RC pays third parties
 * only, so damage to the rental car has no cap (full devis) and a
 * CDW/full option does not invent cover - only an explicit
 * Owner/Manager per-booking override can cap an RC-only booking.
 */
export const buildInsuranceSnapshot = (
  vehicle: CarInsuranceConfig,
  opts: { collisionDamageWaiver?: boolean, fullInsurance?: boolean },
): bookcarsTypes.BookingInsurance => {
  const type = vehicle.insuranceType || bookcarsTypes.CarInsuranceType.TousRisques
  const franchiseAmount = type === bookcarsTypes.CarInsuranceType.ZeroFranchise ? 0 : clampMoney(vehicle.franchiseAmount, DEFAULT_FRANCHISE_MAD)
  const franchiseReducedAmount = Math.min(
    clampMoney(vehicle.franchiseReducedAmount, DEFAULT_FRANCHISE_REDUCED_MAD),
    franchiseAmount,
  )
  const franchiseBuybackDailyRate = clampMoney(vehicle.franchiseBuybackDailyRate, DEFAULT_BUYBACK_DAILY_MAD)
  const depositAmount = clampMoney(vehicle.deposit, 0)
  const base: bookcarsTypes.BookingInsurance = {
    type,
    franchiseAmount,
    franchiseReducedAmount,
    franchiseBuybackDailyRate,
    depositAmount,
    depositBelowFranchise: depositBelowFranchise(depositAmount, franchiseAmount),
  }
  if (type === bookcarsTypes.CarInsuranceType.RcOnly) {
    return { ...base, buybackTaken: 'none', rcOnlyFullLiability: true }
  }
  if (type === bookcarsTypes.CarInsuranceType.ZeroFranchise || opts.fullInsurance) {
    return { ...base, buybackTaken: 'zero', liabilityCap: 0, rcOnlyFullLiability: false }
  }
  if (opts.collisionDamageWaiver) {
    return { ...base, buybackTaken: 'reduced', liabilityCap: franchiseReducedAmount, rcOnlyFullLiability: false }
  }
  return { ...base, buybackTaken: 'none', liabilityCap: franchiseAmount, rcOnlyFullLiability: false }
}

/** Client share of a damage devis under a booking snapshot. */
export const damageLiability = (
  devisAmount: number,
  excluded: boolean,
  insurance: bookcarsTypes.BookingInsurance | undefined | null,
): number => {
  // OpFix27 D: a negative/NaN/infinite devis is no devis — it must
  // never become a negative client share (a charge that pays out).
  const devis = Number.isFinite(devisAmount) && devisAmount > 0 ? devisAmount : 0
  if (excluded) {
    return devis
  }
  // RC-only (incl. legacy snapshots with no cap recorded): full devis.
  if (insurance?.rcOnlyFullLiability || (insurance?.type === bookcarsTypes.CarInsuranceType.RcOnly && insurance?.liabilityCap === undefined)) {
    return devis
  }
  const rawCap = Number(insurance?.liabilityCap ?? insurance?.franchiseAmount ?? DEFAULT_FRANCHISE_MAD)
  const cap = Number.isFinite(rawCap) && rawCap >= 0 ? rawCap : DEFAULT_FRANCHISE_MAD
  return Math.min(devis, cap)
}

/**
 * Damage charge plan (22 Dec 2026, deposit-vs-franchise guide).
 * Before this, recording a devis only computed clientLiability and
 * flipped a hold status: no ContractCharge existed, so at completion
 * kept-from-deposit was 0 and the franchise was never actually taken
 * from the deposit unless staff manually created + approved a damage
 * charge. Now recordDamage creates ONE pending damage charge for the
 * client share (second person approves, existing charge workflow);
 * completion then keeps it from the held deposit, any amount above
 * the deposit is collected as a charge payment, the rest is returned.
 * Skipped when the share is 0 (zero franchise) or an unsettled damage
 * charge already exists (staff already entered one - never double).
 */
export const AUTO_DAMAGE_CHARGE_REASON_PREFIX = 'Damage devis (auto)'

export const depositFranchiseSplit = (depositHeld: number, clientLiability: number): {
  keptFromDeposit: number
  stillOwedByClient: number
  depositReturned: number
} => {
  const held = Number.isFinite(depositHeld) && depositHeld > 0 ? depositHeld : 0
  const liability = Number.isFinite(clientLiability) && clientLiability > 0 ? clientLiability : 0
  const round2 = (n: number) => Math.round(n * 100) / 100
  return {
    keptFromDeposit: round2(Math.min(held, liability)),
    stillOwedByClient: round2(Math.max(0, liability - held)),
    depositReturned: round2(Math.max(0, held - liability)),
  }
}

export const damageChargePlan = (clientLiability: number, hasUnsettledDamageCharge: boolean): {
  create: boolean
  amount: number
} => {
  const amount = Math.round((Number.isFinite(clientLiability) ? clientLiability : 0) * 100) / 100
  return { create: amount >= 0.01 && !hasUnsettledDamageCharge, amount }
}

export const autoDamageChargeReason = (
  devisAmount: number,
  clientLiability: number,
  excluded: boolean,
  depositHeld: number,
  mechanicName?: string,
): string => {
  const split = depositFranchiseSplit(depositHeld, clientLiability)
  const mechanic = mechanicName ? `, mechanic ${mechanicName}` : ''
  const basis = excluded ? 'excluded damage, full quote' : 'franchise cap'
  return `${AUTO_DAMAGE_CHARGE_REASON_PREFIX}: quote ${devisAmount}, client share ${clientLiability} (${basis}${mechanic}); `
    + `kept from deposit up to ${split.keptFromDeposit}, still owed by client ${split.stillOwedByClient}, deposit returned ${split.depositReturned} (before other charges)`
}

export interface OwnerControlPatch {
  insuranceType?: bookcarsTypes.CarInsuranceType
  franchiseAmount?: number
  franchiseReducedAmount?: number
  franchiseBuybackDailyRate?: number
  /** null clears the cap = full liability (e.g. back to RC-only truth). */
  liabilityCap?: number | null
  buybackTaken?: bookcarsTypes.FranchiseBuybackTaken
  depositAmount?: number
  depositMethod?: bookcarsTypes.DepositMethod
  reason?: string
}

export interface OwnerControlResult {
  insurance: bookcarsTypes.BookingInsurance
  depositMethod?: bookcarsTypes.DepositMethod
  audit: bookcarsTypes.OwnerControlAuditEntry[]
  warnings: string[]
}

const isValidAmount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000000

/**
 * Apply an Owner/Manager per-booking override. Pure: validates,
 * returns the new snapshot + audit entries (who/when/old/new/reason)
 * + warnings (deposit below franchise is warned, never silently
 * capped or blocked - the owner decides per client). Throws an
 * Error with a stable code prefix on invalid input.
 */
export const applyOwnerControlOverride = (
  current: bookcarsTypes.BookingInsurance | undefined | null,
  currentDepositMethod: bookcarsTypes.DepositMethod | undefined,
  patch: OwnerControlPatch,
  actorId: string,
  at: Date = new Date(),
): OwnerControlResult => {
  const reason = typeof patch.reason === 'string' ? patch.reason.trim() : ''
  if (reason.length < 3) {
    throw new Error('OWNER_CONTROL_REASON: A reason (3+ characters) is required for an owner override; it is kept in the audit history.')
  }
  const insurance: bookcarsTypes.BookingInsurance = { ...(current || {}) }
  let depositMethod = currentDepositMethod
  const audit: bookcarsTypes.OwnerControlAuditEntry[] = []
  const record = (field: string, oldValue: unknown, newValue: unknown) => {
    if (oldValue !== newValue) {
      audit.push({
        at,
        by: actorId,
        reason: reason.slice(0, 1000),
        field,
        oldValue: (oldValue ?? null) as never,
        newValue: (newValue ?? null) as never,
      })
    }
  }
  const amountField = (field: 'franchiseAmount' | 'franchiseReducedAmount' | 'franchiseBuybackDailyRate' | 'depositAmount') => {
    const value = patch[field]
    if (value !== undefined) {
      if (!isValidAmount(value)) {
        throw new Error(`OWNER_CONTROL_INVALID: ${field} must be a number between 0 and 1000000.`)
      }
      record(field, insurance[field], value)
      insurance[field] = value
    }
  }
  amountField('franchiseAmount')
  amountField('franchiseReducedAmount')
  amountField('franchiseBuybackDailyRate')
  amountField('depositAmount')
  if (insurance.franchiseReducedAmount !== undefined
    && insurance.franchiseAmount !== undefined
    && insurance.franchiseReducedAmount > insurance.franchiseAmount) {
    if (patch.franchiseAmount !== undefined && patch.franchiseReducedAmount === undefined) {
      // Lowering franchise (incl. to 0) clamps the reduced franchise.
      record('franchiseReducedAmount', insurance.franchiseReducedAmount, insurance.franchiseAmount)
      insurance.franchiseReducedAmount = insurance.franchiseAmount
    } else {
      throw new Error('OWNER_CONTROL_INVALID: The reduced franchise cannot be higher than the franchise.')
    }
  }
  if (patch.insuranceType !== undefined) {
    if (!Object.values(bookcarsTypes.CarInsuranceType).includes(patch.insuranceType)) {
      throw new Error('OWNER_CONTROL_INVALID: Unknown insurance type.')
    }
    record('insuranceType', insurance.type, patch.insuranceType)
    insurance.type = patch.insuranceType
    if (patch.insuranceType === bookcarsTypes.CarInsuranceType.RcOnly && patch.liabilityCap === undefined) {
      // Switching to RC-only removes the cap unless the owner
      // explicitly sets one in the same override.
      record('liabilityCap', insurance.liabilityCap, null)
      delete insurance.liabilityCap
      insurance.rcOnlyFullLiability = true
      insurance.buybackTaken = 'none'
    }
  }
  if (patch.buybackTaken !== undefined) {
    if (!['none', 'reduced', 'zero'].includes(patch.buybackTaken)) {
      throw new Error('OWNER_CONTROL_INVALID: buybackTaken must be none, reduced or zero.')
    }
    record('buybackTaken', insurance.buybackTaken, patch.buybackTaken)
    insurance.buybackTaken = patch.buybackTaken
    if (patch.liabilityCap === undefined) {
      const cap = patch.buybackTaken === 'zero'
        ? 0
        : patch.buybackTaken === 'reduced'
          ? (insurance.franchiseReducedAmount ?? DEFAULT_FRANCHISE_REDUCED_MAD)
          : (insurance.franchiseAmount ?? DEFAULT_FRANCHISE_MAD)
      record('liabilityCap', insurance.liabilityCap, cap)
      insurance.liabilityCap = cap
      insurance.rcOnlyFullLiability = false
    }
  }
  if (patch.liabilityCap !== undefined) {
    if (patch.liabilityCap !== null && !isValidAmount(patch.liabilityCap)) {
      throw new Error('OWNER_CONTROL_INVALID: liabilityCap must be null (full liability) or a number between 0 and 1000000.')
    }
    record('liabilityCap', insurance.liabilityCap, patch.liabilityCap)
    if (patch.liabilityCap === null) {
      delete insurance.liabilityCap
      insurance.rcOnlyFullLiability = insurance.type === bookcarsTypes.CarInsuranceType.RcOnly
    } else {
      // Explicit owner cap - also the only way an RC-only booking
      // gets a cap (owner self-funds above it, knowingly).
      insurance.liabilityCap = patch.liabilityCap
      insurance.rcOnlyFullLiability = false
    }
  }
  if (patch.liabilityCap === undefined && patch.buybackTaken === undefined
    && (patch.franchiseAmount !== undefined || patch.franchiseReducedAmount !== undefined || patch.insuranceType !== undefined)
    && insurance.type !== bookcarsTypes.CarInsuranceType.RcOnly) {
    const cap = insurance.type === bookcarsTypes.CarInsuranceType.ZeroFranchise || insurance.buybackTaken === 'zero'
      ? 0
      : insurance.buybackTaken === 'reduced'
        ? (insurance.franchiseReducedAmount ?? DEFAULT_FRANCHISE_REDUCED_MAD)
        : (insurance.franchiseAmount ?? DEFAULT_FRANCHISE_MAD)
    if (insurance.type === bookcarsTypes.CarInsuranceType.ZeroFranchise && insurance.franchiseAmount !== 0) {
      record('franchiseAmount', insurance.franchiseAmount, 0)
      insurance.franchiseAmount = 0
    }
    record('liabilityCap', insurance.liabilityCap, cap)
    insurance.liabilityCap = cap
    insurance.rcOnlyFullLiability = false
  }
  if (patch.depositMethod !== undefined) {
    if (!Object.values(bookcarsTypes.DepositMethod).includes(patch.depositMethod)) {
      throw new Error('DEPOSIT_METHOD: The deposit is cash or wire transfer only; cheque and card are not allowed.')
    }
    record('depositMethod', depositMethod, patch.depositMethod)
    depositMethod = patch.depositMethod
  }
  if (audit.length === 0) {
    throw new Error('OWNER_CONTROL_NO_CHANGE: Nothing changed; send at least one different value.')
  }
  insurance.depositBelowFranchise = depositBelowFranchise(insurance.depositAmount, insurance.franchiseAmount)
  const warnings: string[] = []
  const warning = depositFranchiseWarning(insurance.depositAmount, insurance.franchiseAmount)
  if (warning) {
    warnings.push(warning)
  }
  if (insurance.type === bookcarsTypes.CarInsuranceType.RcOnly && insurance.liabilityCap !== undefined) {
    warnings.push('RC_ONLY_CAPPED_BY_OWNER: This car is RC-only (no collision cover); the cap you set means the agency funds damage above it.')
  }
  return { insurance, depositMethod, audit, warnings }
}
