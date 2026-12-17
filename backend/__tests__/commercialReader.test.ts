import * as types from ':bookcars-types'
import { requireCommercialReader } from '../src/controllers/commercialController'

/**
 * UIUX-roles 17 Dec 2026: subscription/preflight/SMTP reads are the
 * agency owner's commercial position. Owner, manager, accountant and
 * platform admin read them; counter, mechanic and read-only staff
 * (who previously received the full preflight + fiscal entity) do not.
 */
describe('requireCommercialReader', () => {
  const run = (user: unknown, agency?: unknown) => {
    let nextCalled = false
    let status = 0
    const req = { user, agency } as never
    const res = {
      status: (code: number) => {
        status = code
        return { send: () => undefined }
      },
    } as never
    requireCommercialReader(req, res, () => {
      nextCalled = true
    })
    return { nextCalled, status }
  }

  it('allows platform admin and agency owner', () => {
    expect(run({ _id: '1', type: types.UserType.Admin }).nextCalled).toBe(true)
    expect(run({ _id: '2', type: types.UserType.Supplier }).nextCalled).toBe(true)
  })

  it('allows manager and accountant staff', () => {
    for (const role of [types.AgencyRole.Manager, types.AgencyRole.Accountant]) {
      expect(run({ _id: '3', type: types.UserType.Staff }, { supplierId: 's', role }).nextCalled).toBe(true)
    }
  })

  it('denies counter, mechanic and read-only staff', () => {
    for (const role of [types.AgencyRole.CounterAgent, types.AgencyRole.Mechanic, types.AgencyRole.ReadOnly]) {
      const result = run({ _id: '4', type: types.UserType.Staff }, { supplierId: 's', role })
      expect(result.nextCalled).toBe(false)
      expect(result.status).toBe(403)
    }
  })

  it('denies customers and staff without agency context', () => {
    expect(run({ _id: '5', type: types.UserType.User }).status).toBe(403)
    expect(run({ _id: '6', type: types.UserType.Staff }).status).toBe(403)
    expect(run(undefined).status).toBe(403)
  })
})
