import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from '@jest/globals'
import {
  applyCarPhotoSlotUpload,
  isCarPhotoSlot,
  removeCarPhotoSlotFile,
} from '../src/utils/carPhotoSlots'

// 29 Dec 2026 (Car-Pro parity #5): four labelled vehicle photo slots
// Avant/Arriere/Gauche/Droite. Files reuse the existing gallery
// storage (images[] + public cars store); imageSlots is additive
// label metadata, legacy cars read as before. CreateCar stages the
// four files and uploads after save; UpdateCar manages them live.
// Rare prices collapse behind one optional disclosure on both forms.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('car photo slots helper', () => {
  test('only the four sides are valid slots', () => {
    for (const slot of ['front', 'rear', 'left', 'right']) {
      expect(isCarPhotoSlot(slot)).toBe(true)
    }
    for (const bad of ['top', '', 'FRONT', undefined, null, 3, {}]) {
      expect(isCarPhotoSlot(bad)).toBe(false)
    }
  })

  test('first slot upload appends to the gallery and labels it', () => {
    const applied = applyCarPhotoSlotUpload(['extra.jpg'], {}, 'front', 'front.jpg')
    expect(applied.images).toEqual(['extra.jpg', 'front.jpg'])
    expect(applied.imageSlots).toEqual({ front: 'front.jpg' })
    expect(applied.replacedFile).toBeUndefined()
  })

  test('re-shooting a side replaces its photo, gallery does not grow', () => {
    const applied = applyCarPhotoSlotUpload(
      ['front-old.jpg', 'rear.jpg'],
      { front: 'front-old.jpg', rear: 'rear.jpg' },
      'front',
      'front-new.jpg',
    )
    expect(applied.images).toEqual(['rear.jpg', 'front-new.jpg'])
    expect(applied.imageSlots).toEqual({ front: 'front-new.jpg', rear: 'rear.jpg' })
    expect(applied.replacedFile).toBe('front-old.jpg')
  })

  test('deleting a slot photo clears only its label', () => {
    const removed = removeCarPhotoSlotFile({ front: 'a.jpg', left: 'b.jpg' }, 'a.jpg')
    expect(removed.imageSlots).toEqual({ left: 'b.jpg' })
    expect(removed.removedSlot).toBe('front')
    const untouched = removeCarPhotoSlotFile({ front: 'a.jpg' }, 'extra.jpg')
    expect(untouched.imageSlots).toEqual({ front: 'a.jpg' })
    expect(untouched.removedSlot).toBeUndefined()
  })
})

describe('car photo slots wiring (source contract)', () => {
  test('model + types: additive optional imageSlots over images[]', () => {
    const model = read('backend/src/models/Car.ts')
    expect(model).toContain('imageSlots: {')
    for (const slot of ['front', 'rear', 'left', 'right']) {
      expect(model).toContain(`${slot}: { type: String }`)
    }
    const types = read('packages/bookcars-types/index.ts')
    expect(types).toContain('export enum CarPhotoSlot')
    expect(types).toContain('imageSlots?: CarImageSlots')
  })

  test('controller: slot validated, replace deletes old file, delete clears label, cap respects replace', () => {
    const controller = read('backend/src/controllers/carController.ts')
    expect(controller).toContain("res.status(400).send('Invalid car photo slot')")
    expect(controller).toContain('applyCarPhotoSlotUpload(images, car.imageSlots || {}, slot, filename)')
    expect(controller).toContain('images.length >= CAR_GALLERY_MAX_IMAGES && !replacingStored')
    expect(controller).toContain('removeCarPhotoSlotFile(car.imageSlots || {}, file)')
    expect(controller).toContain('$unset: { [`imageSlots.${slotRemoval.removedSlot}`]')
    // No-slot upload keeps the exact old behaviour/contract.
    expect(controller).toContain('car.images = [...images, filename]')
    expect(controller).toContain('res.json(filename)')
  })

  test('admin: slots on create (staged) and update (live), extra photos stay', () => {
    const create = read('admin/src/pages/CreateCar.tsx')
    expect(create).toContain('<CarPhotoSlots')
    expect(create).toContain('await CarService.uploadCarImage(car._id, file, slot)')
    expect(create).toContain('strings.PHOTO_SLOTS_UPLOAD_FAILED')
    const media = read('admin/src/components/CarMedia.tsx')
    expect(media).toContain('<CarPhotoSlots')
    expect(media).toContain('CarService.uploadCarImage(car._id!, file, slot)')
    expect(media).toContain('extraImages.map')
    const slots = read('admin/src/components/CarPhotoSlots.tsx')
    for (const label of ['PHOTO_FRONT', 'PHOTO_REAR', 'PHOTO_LEFT', 'PHOTO_RIGHT']) {
      expect(slots).toContain(`strings.${label}`)
    }
  })

  test('i18n: slot + other-prices keys in all 4 languages, FR sides exact', () => {
    const lang = read('admin/src/lang/create-car.ts')
    for (const key of ['PHOTO_SLOTS_HEADING', 'PHOTO_FRONT', 'PHOTO_REAR', 'PHOTO_LEFT', 'PHOTO_RIGHT', 'OTHER_PRICES_OPTIONAL']) {
      expect(lang.match(new RegExp(`${key}:`, 'g'))).toHaveLength(4)
    }
    expect(lang).toContain("PHOTO_FRONT: 'Avant'")
    expect(lang).toContain("PHOTO_REAR: 'Arrière'")
    expect(lang).toContain("PHOTO_LEFT: 'Gauche'")
    expect(lang).toContain("PHOTO_RIGHT: 'Droite'")
  })

  test.each(['admin/src/pages/CreateCar.tsx', 'admin/src/pages/UpdateCar.tsx'])(
    '%s: rare prices collapsed, daily + deposit outside the disclosure',
    (page) => {
      const ui = read(page)
      const summary = ui.indexOf('strings.OTHER_PRICES_OPTIONAL')
      expect(summary).toBeGreaterThan(-1)
      // Daily price stays visible before the disclosure.
      expect(ui.indexOf("register('dailyPrice')")).toBeLessThan(summary)
      // Rare prices live inside it.
      for (const field of ['discountedDailyPrice', 'hourlyPrice', 'weeklyPrice', 'monthlyPrice']) {
        expect(ui.indexOf(`register('${field}')`)).toBeGreaterThan(summary)
      }
      // Deposit is daily work: after the disclosure closes.
      const close = ui.indexOf('</details>', summary)
      expect(ui.indexOf("register('deposit')")).toBeGreaterThan(close)
      // Opens itself when a value/error lives inside.
      expect(ui).toContain('open={otherPricesOpen || undefined}')
      expect(ui).toContain('otherPriceValues.some')
    },
  )
})
