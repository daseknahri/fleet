import fs from 'fs'
import path from 'path'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('UI compact 2026-12-26 - action list + evening closing', () => {
  const dash = read('../admin/src/pages/Dashboard.tsx')
  const css = read('../admin/src/assets/css/dashboard.css')

  it('evening closing is one collapsed details line with done/total', () => {
    expect(dash).toContain('<details className="agency-dashboard__closing">')
    expect(dash).not.toContain('agency-dashboard__closing" open')
    expect(dash).toContain('agency-dashboard__closing-summary')
    expect(dash).toContain('strings.CLOSING_TITLE')
    expect(dash).toContain('const closingDone = closingItems.filter((item) => item.done === true).length')
    expect(dash).toContain('`${closingDone}/${closingItems.length}`')
    // Unknown (null) is never counted as done.
    expect(dash).not.toContain('item.done !== false')
  })

  it('every closing item, count and deep link survives inside', () => {
    for (const key of ['CLOSING_COUNT_DRAWER', 'CLOSING_LINK_UNLINKED', 'CLOSING_RECEIVABLES', 'CLOSING_DEPOSITS_HELD', 'CLOSING_TOMORROW', 'CLOSING_UNKNOWN']) {
      expect(dash).toContain(`strings.${key}`)
    }
    expect(dash).toContain("item.key === 'receivables' ? '/payments' : item.key === 'tomorrow' ? '/bookings' : '/caisse'")
    expect(dash).toContain('closingItems.map((item) => {')
    expect(dash).toContain('closingChecklist({')
  })

  it('action queue cards are compact and scoped to the action panel', () => {
    expect(dash).toContain('agency-dashboard__panel agency-dashboard__action-panel')
    expect(dash).toContain('agency-dashboard__queue-actions')
    expect(css).toContain('.agency-dashboard__action-panel .MuiCardContent-root')
    expect(css).toContain('.agency-dashboard__queue-actions .MuiButton-root')
    expect(css).toContain('.agency-dashboard__closing-summary')
    // Compact summary stays one small line; items stay tappable.
    expect(css).toMatch(/\.agency-dashboard__closing-summary \{[^}]*min-height: 40px/)
    expect(css).toMatch(/\.agency-dashboard__closing-item\.MuiButton-root \{[^}]*min-height: 38px/)
    expect(css).toMatch(/\.agency-dashboard__queue-actions \.MuiButton-root \{[^}]*font-size: \.82rem/)
  })

  it('RTL uses logical properties, count is bidi-isolated', () => {
    expect(css).toContain('margin-inline-start: auto')
    expect(css).toContain('text-align: start')
    expect(css).toContain('unicode-bidi: isolate')
    expect(dash).toContain('agency-dashboard__closing-count" dir="ltr"')
  })
})
