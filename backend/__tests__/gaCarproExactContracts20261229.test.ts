import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// Exact-shape lane A (29 Dec 2026): Contracts/Bookings in the plain
// one-primary shape - detail proof/checklist behind folds, one
// inspection door, situation actions outlined (sticky bar is the
// primary), create wizard plain steps, card options one line.
// Nothing removed: every folded door/field still exists.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('exact contracts: detail folds + one primary', () => {
  const ops = read('admin/src/components/ContractOperations.tsx')

  test('proof cluster is one fold, force-open while proof is missing', () => {
    expect(ops).toContain('proofNeedsPhotos && photoFiles.length === 0')
    expect(ops).toContain('proofNeedsVideo && videoFiles.length === 0')
    expect(ops).toContain('strings.PROOF_MODE} — ${proofModeLabel(proofMode)}')
    // proof doors still exist inside the fold
    for (const marker of ['requestQr(', 'UPLOAD_VIDEO', 'UPLOAD_SIGNATURE', 'DRAW_SIGNATURE', 'saveProof()']) {
      expect(ops).toContain(marker)
    }
  })

  test('checklist/damage zones fold, force-open once recorded', () => {
    expect(ops).toContain('damageZones.length > 0 || Object.values(checklist).some(Boolean)')
    expect(ops).toContain('<DamageZonePicker')
  })

  test('one inspection door (lifecycle-next), outlined, no disabled twin', () => {
    expect(ops).not.toContain('HANDOVER_DISABLED_REASON')
    expect(ops).not.toContain('RETURN_DISABLED_REASON')
    expect(ops).toContain("variant=\"outlined\" onClick={() => askInspection('handover')}")
    expect(ops).toContain("variant=\"outlined\" onClick={() => askInspection('return')}")
    // one QR door: next leg only
    expect(ops).toContain("currentLifecycle !== bookcarsTypes.ContractLifecycle.Active && <Button")
    expect(ops).toContain("currentLifecycle === bookcarsTypes.ContractLifecycle.Active && <Button")
  })

  test('charges fold closed in Active; complete outlined', () => {
    expect(ops).toContain('open={hasPendingCharge || currentLifecycle === bookcarsTypes.ContractLifecycle.ReturnReview ? true : undefined}')
    expect(ops).toContain('variant="outlined" disabled={busy || loading || !moneyKnown')
  })

  test('situation + credit + signing actions are outlined, not primaries', () => {
    const sit = read('admin/src/components/BookingSituationActions.tsx')
    // only the breakdown confirm dialog keeps contained buttons
    expect(sit.match(/variant="contained"/g)).toHaveLength(2)
    expect(read('admin/src/components/ClientCreditPanel.tsx')).not.toContain('variant="contained"')
    const detail = read('admin/src/pages/UpdateBooking.tsx')
    expect(detail).toContain('forceOpen={!!signingLink}')
    expect(detail).not.toContain('forceOpen={!!signingLink || !!booking.onlineSignature?.signedAt}')
  })
})

describe('exact contracts: create wizard plain steps', () => {
  const create = read('admin/src/pages/CreateBooking.tsx')

  test('steps 1 period+car, 2 client, 3 payment in order', () => {
    const s1 = create.indexOf('strings.STEP_PERIOD_CAR')
    const s2 = create.indexOf('strings.STEP_CLIENT')
    const s3 = create.indexOf('strings.STEP_PAYMENT')
    expect(s1).toBeGreaterThan(-1)
    expect(s2).toBeGreaterThan(s1)
    expect(s3).toBeGreaterThan(s2)
    // channel (source) sits in the client step, deposit in payment
    expect(create.indexOf('strings.CHANNEL}')).toBeLessThan(s3)
    expect(create.indexOf('strings.DEPOSIT_METHOD}')).toBeGreaterThan(s3)
    expect(read('admin/src/lang/create-booking.ts').match(/STEP_PAYMENT:/g)).toHaveLength(4)
  })

  test('one contained primary on create (the Create button)', () => {
    expect(create.match(/variant="contained"/g)).toHaveLength(1)
    expect(create).toContain('data-testid="create-sticky-bar"')
  })
})

describe('exact contracts: list card grammar', () => {
  test('options are one line, one contained Open per card', () => {
    const list = read('admin/src/components/BookingList.tsx')
    expect(list).not.toContain('className="extras"')
    expect(list).toContain("].filter(Boolean).join(' · ')}")
    expect(list).toContain('booking-card__price')
  })

  test('bookings head stays filters + new only', () => {
    const page = read('admin/src/pages/Bookings.tsx')
    const head = page.slice(page.indexOf('bookings-head__actions'), page.indexOf('bookings-active-filters'))
    expect(head).toContain('strings.FILTERS')
    expect(head).toContain('strings.NEW_BOOKING')
    expect(head).not.toContain('cancel-requests')
  })
})
