import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// App-shape transformation (29 Dec 2026, user: transform GA to the
// plain one-list operator shape - daily jobs first, depth behind
// More/folds, original code/copy only). Source-shape guards for the
// slice: nav trim, four dashboard cards, list heads, essential-first
// car/client forms, grouped settings, booking-detail dedup. Nothing
// was removed: every folded door/field still exists in the source.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const between = (s: string, a: string, b: string) => {
  const i = s.indexOf(a)
  const j = s.indexOf(b, i + a.length)
  expect(i).toBeGreaterThan(-1)
  expect(j).toBeGreaterThan(i)
  return s.slice(i, j)
}

describe('exact shell: Home / Management / Schedule / Settings / Logout', () => {
  // Exact-copy lane D (29 Dec 2026) supersedes the app-shape
  // daily/finance drawer: top level is Home, Management, Schedule,
  // Settings, Logout; GA depth folds into More tools. Integrator
  // added the Cheques door (lane C surface) between Deposits and
  // Reports. Clients is a floating button, never a drawer row.
  const header = read('admin/src/components/Header.tsx')
  const nav = between(header, 'const navSections', 'const normalizedFilter')
  const management = between(nav, "key: 'management'", "key: 'more-tools'")
  const moreTools = nav.slice(nav.indexOf("key: 'more-tools'"))

  test('management holds the operator screens in exact order', () => {
    const order = ['/cars', '/agents', '/bookings', '/maintenance?tab=to-pay', '/expenses', '/caisse', '/payments?tab=cautions', '/payments?tab=cheques', '/reports', '/expenses?tab=to-pay', '/payments']
    let at = -1
    for (const p of order) {
      const i = management.indexOf(`path: '${p}'`)
      expect(i).toBeGreaterThan(at)
      at = i
    }
  })

  test('GA depth lives in collapsed More tools, not Management', () => {
    for (const p of ['/approbations', '/whatsapp-payments', '/invoices', '/trash', '/help']) {
      expect(management).not.toContain(`path: '${p}'`)
      expect(moreTools).toContain(`path: '${p}'`)
    }
    expect(nav).not.toContain("path: '/clients'")
    for (const p of ['/about', '/tos', '/contact']) {
      expect(nav).not.toContain(`path: '${p}'`)
    }
  })

  test('drawer sections hold 11 management + 20 more-tools rows', () => {
    expect(management.match(/\{ path:/g)).toHaveLength(11)
    expect(moreTools.match(/\{ path:/g)).toHaveLength(20)
    expect(moreTools).toContain("path: '/pricing-catalog'")
    // #11 public reviews (c01135fe): moderation door in More tools
    expect(moreTools).toContain("path: '/reviews'")
    expect(header).toContain("path: '/'")
    expect(header).toContain("path: '/calendar'")
    expect(header).toContain("path: '/settings'")
    expect(header).toContain("path: '/sign-out'")
  })
})

describe('app shape: dashboard four plain cards, one primary', () => {
  const dash = read('admin/src/pages/Dashboard.tsx')

  test('resume cards are fleet / available / on-rent / charges in order', () => {
    const resume = between(dash, 'const renderResume', 'const widgetRenderers')
    const keys = [...resume.matchAll(/resumeCard\('([a-z-]+)'/g)].map((m) => m[1])
    expect(keys).toEqual(['fleet', 'available', 'on-rent', 'charges'])
    // charges card stays role-gated (money truth for mechanic roles)
    expect(resume).toContain('!chargesBlock.denied')
  })

  test('today queues stay outlined; new booking is the contained primary', () => {
    const queue = between(dash, 'agency-dashboard__queue-actions', 'PAYMENT_DEADLINES')
    expect(queue).not.toContain('variant="contained"')
    expect(dash).toContain('agency-dashboard__primary-action')
  })
})

describe('app shape: list heads are search + filters + one add', () => {
  test('bookings head has no queue doors; they live in the filters panel', () => {
    const page = read('admin/src/pages/Bookings.tsx')
    const head = between(page, 'bookings-head__actions', 'bookings-active-filters')
    expect(head).not.toContain('cancel-requests')
    expect(head).not.toContain('amend-requests')
    const panel = between(page, 'bookings-filters-panel', 'cl-status-filter')
    expect(panel).toContain('/cancel-requests')
    expect(panel).toContain('/amend-requests')
  })

  test('cars and clients lists carry no trash door (nav keeps Trash)', () => {
    for (const page of ['admin/src/pages/Cars.tsx', 'admin/src/pages/Clients.tsx']) {
      expect(read(page)).not.toContain('VIEW_TRASH')
    }
  })

  test('clients filters fold behind a toggle, open on deep-link', () => {
    const page = read('admin/src/pages/Clients.tsx')
    expect(page).toContain('agency-clients__filters-toggle')
    expect(page).toContain('useState(hasActiveFilters)')
    expect(page).toContain('{filtersOpen && (')
    expect(read('admin/src/lang/clients.ts').match(/FILTERS:/g)).toHaveLength(4)
  })
})

describe('app shape: car form essential-first (create + update)', () => {
  test.each(['admin/src/pages/CreateCar.tsx', 'admin/src/pages/UpdateCar.tsx'])(
    '%s: short form visible, garage/specs inside More',
    (page) => {
      const ui = read(page)
      const more = ui.indexOf('strings.CAR_MORE_OPTIONAL')
      const advanced = ui.indexOf('helpStrings.ADVANCED_SECTION')
      expect(more).toBeGreaterThan(-1)
      expect(advanced).toBeGreaterThan(more)
      // Exact-copy lane B (29 Dec 2026) supersedes the app-shape
      // essential set: the visible short form is make/model/year/
      // plate/fuel/locations/daily price/deposit (<=8); name (auto),
      // minimum age, range, listed-or-not and fleet status moved
      // into More with defaults stated at the top of CreateCar.
      expect(ui.indexOf('strings.DAILY_PRICE')).toBeLessThan(more)
      expect(ui.indexOf('strings.CAR_TYPE')).toBeLessThan(more)
      expect(ui.indexOf('strings.AVAILABLE')).toBeGreaterThan(more)
      expect(ui.indexOf('csStrings.FLEET_STATUS')).toBeGreaterThan(more)
      // depth inside the fold, before Advanced
      for (const marker of ['strings.GARAGE_HEADING', 'strings.FULLY_BOOKED', 'strings.COMING_SOON', 'strings.BLOCK_ON_PAY', 'strings.GEARBOX', 'strings.SEATS', 'strings.DOORS', 'csStrings.FUEL_POLICY']) {
        const i = ui.indexOf(marker)
        expect(i).toBeGreaterThan(more)
        expect(i).toBeLessThan(advanced)
      }
      // fold auto-opens on a folded-field error
      expect(ui).toContain('errors.garageExpectedBack')
    },
  )
})

describe('app shape: client create simple, depth behind More', () => {
  const ui = read('admin/src/pages/CreateUser.tsx')

  test('status/company/consent/address/bio inside the More fold', () => {
    const fold = between(ui, 'id="create-client-more"', 'id="create-client-identity"')
    for (const marker of ['CLIENT_STATUS', 'COMPANY_ICE', 'CONSENT_GIVEN', 'commonStrings.LOCATION', 'commonStrings.BIO']) {
      expect(fold).toContain(marker)
    }
    // required company fields can never hide in a closed fold
    expect(fold).toContain('forceOpen={clientType === bookcarsTypes.ClientType.Company')
    // essentials stay outside/before the fold
    expect(ui.indexOf('commonStrings.FULL_NAME')).toBeLessThan(ui.indexOf('id="create-client-more"'))
    expect(read('admin/src/lang/create-user.ts').match(/MORE_OPTIONAL:/g)).toHaveLength(4)
  })
})

describe('app shape: settings grouped, one profile primary', () => {
  const ui = read('admin/src/pages/Settings.tsx')

  test('email categories, connections and guide are folds', () => {
    for (const id of ['settings-email-categories', 'settings-connections', 'settings-guide']) {
      expect(ui).toContain(`id="${id}"`)
    }
    // master email switch stays visible, before its category fold
    expect(ui.indexOf('SETTINGS_EMAIL_NOTIFICATIONS')).toBeLessThan(ui.indexOf('settings-email-categories'))
    expect(read('admin/src/lang/settings.ts').match(/SETTINGS_EMAIL_CATEGORIES:/g)).toHaveLength(4)
  })

  test('back-to-dashboard is outlined next to the contained save', () => {
    const buttons = between(ui, '<div className="buttons">', '</form>')
    expect(buttons.match(/variant="contained"/g)).toHaveLength(1)
    expect(buttons).toContain('variant="outlined"')
  })
})

describe('app shape: booking detail dedup + one primary', () => {
  test('outstanding amount shows once (rent-due chip or remaining chip)', () => {
    const ui = read('admin/src/pages/UpdateBooking.tsx')
    expect(ui).toContain('data-testid="rent-due-chip"')
    const strip = between(ui, 'booking-state-strip', 'booking-car-money')
    expect(strip).toContain('!(moneyRow.outstanding > 0.005')
    expect(strip.match(/MONEY_REMAINING/g)).toHaveLength(1)
    expect(strip.match(/booking-deposit-chip/g)).toHaveLength(1)
  })

  test('inspections open only while an inspection is the next job', () => {
    const ui = read('admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('currentLifecycle === bookcarsTypes.ContractLifecycle.Draft || currentLifecycle === bookcarsTypes.ContractLifecycle.Confirmed || currentLifecycle === bookcarsTypes.ContractLifecycle.Active ? true : undefined')
  })

  test('complete is outlined (sticky bar is the one primary)', () => {
    const ui = read('admin/src/components/ContractOperations.tsx')
    expect(ui).toContain('variant="outlined" disabled={busy || loading || !moneyKnown')
  })
})
