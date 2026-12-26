import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'

// 22 Dec 2026 user feedback: car documents were two duplicate
// sections — filed papers (CarMedia, top of UpdateCar) and expiry
// dates (Documents section far below). Merged into ONE Documents
// section: dates first, filed papers directly under them; gallery
// stays at the top. CreateCar says files upload in this section
// after first save. Deposit/franchise guide no longer says a
// second person approves (owner self-approval, same day).

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('car documents one section (22 Dec 2026)', () => {
  test('CarMedia can render gallery or documents separately', () => {
    const ui = read('admin/src/components/CarMedia.tsx')
    expect(ui).toContain("section?: 'all' | 'gallery' | 'documents'")
    expect(ui).toMatch(/section !== 'documents'/)
    expect(ui).toMatch(/section !== 'gallery'/)
  })

  test('UpdateCar: gallery at top, documents inside expiry section', () => {
    const ui = read('admin/src/pages/UpdateCar.tsx')
    expect(ui).toContain('<CarMedia car={car} section="gallery" />')
    // 26 Dec 2026 compact rows: documents CarMedia now also receives
    // the form expiry dates (one row per paper, no duplicate fields).
    expect(ui).toContain('section="documents"')
    expect(ui).toContain('onExpiryChange={handlePaperExpiryChange}')
    const dates = ui.indexOf('strings.DOCUMENTS_HEADING')
    const files = ui.indexOf('section="documents"')
    expect(dates).toBeGreaterThan(-1)
    expect(files).toBeGreaterThan(dates)
    // exactly one Documents heading in the form
    expect(ui.split('strings.DOCUMENTS_HEADING').length - 1).toBe(1)
  })

  test('CreateCar tells where files go after first save, all languages', () => {
    expect(read('admin/src/pages/CreateCar.tsx')).toContain('strings.DOCUMENTS_AFTER_SAVE')
    const lang = read('admin/src/lang/create-car.ts')
    expect(lang.split('DOCUMENTS_AFTER_SAVE:').length - 1).toBe(4)
  })

  test('deposit/franchise guide matches owner self-approval', () => {
    const lang = read('admin/src/lang/create-car.ts')
    expect(lang).not.toContain('une deuxième personne approuve les frais')
    expect(lang).not.toContain('a second person approves the charge')
    expect(lang).toContain('le propriétaire approuve les frais')
  })
})
