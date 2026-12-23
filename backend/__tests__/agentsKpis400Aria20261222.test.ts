import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 22 Dec 2026 console (user screenshot, platform admin):
//   GET /api/agents       400
//   GET /api/agents/kpis  400
//   Blocked aria-hidden ... descendant retained focus (reminders)
// Root cause 400: list/kpis are platform-wide admin reads by design
// (controller scope {} / all-agency KPIs with no selector) but the
// routes lacked allowPlatformAdminAll, so Wave 2.11 refused the
// admin (no agency selector from AgencyPermissionContext) 400
// 'Agency is required'. Mutations keep the selector requirement.
// Aria: dialogs must take focus on open so the trigger button does
// not retain focus under MUI's aria-hidden #root.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('agents/kpis 400 + aria focus fix (22 Dec 2026)', () => {
  test('agents list and kpis are platform-wide for admin', () => {
    const routes = read('backend/src/routes/agentRoutes.ts')
    expect(routes).toContain('ReadAgents, { allowPlatformAdminAll: true }), controller.list')
    expect(routes).toContain('ReadAgents, { allowPlatformAdminAll: true }), controller.kpis')
  })

  test('agent mutations still require an agency selector', () => {
    const routes = read('backend/src/routes/agentRoutes.ts')
    expect(routes).toContain('ManageAgents), controller.create')
    expect(routes).not.toContain('ManageAgents, { allowPlatformAdminAll: true })')
  })

  test('reminders and agents dialogs autoFocus first field / cancel', () => {
    expect(read('admin/src/pages/Reminders.tsx')).toContain('<TextField autoFocus label={strings.TITLE_LABEL}')
    expect(read('admin/src/pages/Agents.tsx')).toContain('<TextField autoFocus label={strings.NAME}')
    expect(read('admin/src/components/ConfirmActionDialog.tsx')).toContain('autoFocus={!request.requireReason}')
  })

  test('return alerts dialog toggles open instead of mounting already-open', () => {
    const popup = read('admin/src/components/ReturnAlertsPopup.tsx')
    expect(popup).toContain('<Dialog open={open}')
    expect(popup).not.toContain('return null')
    expect(popup).toContain('<Button autoFocus onClick={() => setDismissedKey(key)}>OK</Button>')
  })
})
