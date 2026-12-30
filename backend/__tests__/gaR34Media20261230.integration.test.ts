import 'dotenv/config'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import asyncFs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { nanoid } from 'nanoid'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals'
import { appRequest } from './appRequest'
import app from '../src/app'
import * as databaseHelper from '../src/utils/databaseHelper'
import * as testHelper from './testHelper'
import * as env from '../src/config/env.config'
import * as helper from '../src/utils/helper'
import User from '../src/models/User'
import Location from '../src/models/Location'
import LocationValue from '../src/models/LocationValue'
import Country from '../src/models/Country'
import {
  AVATAR_IMAGE_DERIVATIVE_WIDTHS,
  LOCATION_IMAGE_DERIVATIVE_WIDTHS,
  assertDecodableImage,
  avatarImageStoredPaths,
  generateAvatarImageDerivatives,
  generateLocationImageDerivatives,
  imageDerivativeFilename,
  isAvatarImageDerivativeFilename,
  isLocationImageDerivativeFilename,
  locationImageStoredPaths,
  removeAvatarImageFiles,
  removeLocationImageFiles,
} from '../src/utils/carImageDerivatives'

/**
 * GA R34 (30 Dec 2026, base 64c8434c) — gap-hunt #1: avatar and
 * location photos were still public originals (EXIF/GPS, multi-MB)
 * after R33 privatized car photos. They now follow the same
 * pipeline: private original, bounded metadata-stripped WebP
 * derivatives public, srcset renders, deletion removes
 * private+derivatives+legacy, dry-run-default idempotent backfill,
 * corrupt/oversize uploads 400 before anything is referenced.
 */

const execFileAsync = promisify(execFile)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

/**
 * A JPEG carrying an EXIF block with Orientation=6 and a GPS IFD
 * (latitude ref + rationals), built by splicing an APP1 segment
 * after the SOI marker of a plain sharp JPEG.
 */
const exifGpsJpeg = async (width: number, height: number): Promise<Buffer> => {
  const plain = await sharp({
    create: { width, height, channels: 3, background: { r: 90, g: 140, b: 60 } },
  }).jpeg({ quality: 92 }).toBuffer()

  // TIFF (little-endian): header, IFD0 (Orientation + GPS pointer),
  // GPS IFD (lat ref + lat rationals), rational data.
  const tiff = Buffer.alloc(8 + 2 + 2 * 12 + 4 + 2 + 2 * 12 + 4 + 3 * 8)
  let o = 0
  tiff.write('II', o); o += 2
  tiff.writeUInt16LE(42, o); o += 2
  tiff.writeUInt32LE(8, o); o += 4
  const gpsIfdOffset = 8 + 2 + 2 * 12 + 4
  const rationalOffset = gpsIfdOffset + 2 + 2 * 12 + 4
  tiff.writeUInt16LE(2, o); o += 2
  tiff.writeUInt16LE(0x0112, o); tiff.writeUInt16LE(3, o + 2); tiff.writeUInt32LE(1, o + 4); tiff.writeUInt16LE(6, o + 8); o += 12
  tiff.writeUInt16LE(0x8825, o); tiff.writeUInt16LE(4, o + 2); tiff.writeUInt32LE(1, o + 4); tiff.writeUInt32LE(gpsIfdOffset, o + 8); o += 12
  tiff.writeUInt32LE(0, o); o += 4
  tiff.writeUInt16LE(2, o); o += 2
  tiff.writeUInt16LE(0x0001, o); tiff.writeUInt16LE(2, o + 2); tiff.writeUInt32LE(2, o + 4); tiff.write('N\0', o + 8, 'latin1'); o += 12
  tiff.writeUInt16LE(0x0002, o); tiff.writeUInt16LE(5, o + 2); tiff.writeUInt32LE(3, o + 4); tiff.writeUInt32LE(rationalOffset, o + 8); o += 12
  tiff.writeUInt32LE(0, o); o += 4
  for (const [num, den] of [[33, 1], [35, 1], [1234, 100]] as const) {
    tiff.writeUInt32LE(num, o); tiff.writeUInt32LE(den, o + 4); o += 8
  }

  const app1Payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const app1 = Buffer.alloc(4 + app1Payload.length)
  app1[0] = 0xff; app1[1] = 0xe1
  app1.writeUInt16BE(app1Payload.length + 2, 2)
  app1Payload.copy(app1, 4)
  return Buffer.concat([plain.subarray(0, 2), app1, plain.subarray(2)])
}

describe('R34 #1 avatar/location derivatives (unit)', () => {
  let dir: string
  let usersPublic: string
  let usersPrivate: string
  let locationsPublic: string
  let locationsPrivate: string

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ga-r34-media-'))
    usersPublic = path.join(dir, 'users')
    usersPrivate = path.join(dir, 'users-private')
    locationsPublic = path.join(dir, 'locations')
    locationsPrivate = path.join(dir, 'locations-private')
    for (const d of [usersPublic, usersPrivate, locationsPublic, locationsPrivate]) {
      fs.mkdirSync(d, { recursive: true })
    }
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  test('EXIF/GPS stripped, orientation applied, avatar sizes bounded', async () => {
    const original = path.join(usersPrivate, 'supplier_1.jpg')
    const bytes = await exifGpsJpeg(800, 400)
    fs.writeFileSync(original, bytes)
    const sourceMeta = await sharp(original).metadata()
    expect(sourceMeta.exif).toBeDefined()
    expect(sourceMeta.orientation).toBe(6)

    const written = await generateAvatarImageDerivatives(original, usersPublic, 'supplier_1.jpg')
    expect(written).toEqual(['supplier_1_w96.webp', 'supplier_1_w192.webp', 'supplier_1_w384.webp'])
    for (const width of AVATAR_IMAGE_DERIVATIVE_WIDTHS) {
      const file = path.join(usersPublic, imageDerivativeFilename('supplier_1.jpg', width))
      const metadata = await sharp(file).metadata()
      expect(metadata.format).toBe('webp')
      expect(metadata.width).toBe(width)
      // Orientation 6 rotates 800x400 to portrait before resizing.
      expect(metadata.height).toBe(width * 2)
      expect(metadata.exif).toBeUndefined()
      expect(fs.readFileSync(file).includes(Buffer.from('Exif'))).toBe(false)
      expect(fs.statSync(file).size).toBeLessThan(bytes.length)
    }
    // Original preserved byte-identical, never copied public.
    expect(fs.readFileSync(original).equals(bytes)).toBe(true)
    expect(fs.existsSync(path.join(usersPublic, 'supplier_1.jpg'))).toBe(false)
  })

  test('location sizes 320/640/960, never enlarges', async () => {
    const original = path.join(locationsPrivate, 'loc_1.png')
    await sharp({
      create: { width: 500, height: 250, channels: 3, background: { r: 20, g: 40, b: 90 } },
    }).png().toFile(original)
    const written = await generateLocationImageDerivatives(original, locationsPublic, 'loc_1.png')
    expect(written).toEqual(['loc_1_w320.webp', 'loc_1_w640.webp', 'loc_1_w960.webp'])
    const widths: number[] = []
    for (const width of LOCATION_IMAGE_DERIVATIVE_WIDTHS) {
      const metadata = await sharp(path.join(locationsPublic, imageDerivativeFilename('loc_1.png', width))).metadata()
      widths.push(metadata.width as number)
      expect(metadata.exif).toBeUndefined()
    }
    expect(widths).toEqual([320, 500, 500])
  })

  test('corrupt/oversize decode is refused before any derivative', async () => {
    const broken = path.join(usersPrivate, 'broken.jpg')
    fs.writeFileSync(broken, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('not a jpeg')]))
    await expect(assertDecodableImage(broken)).rejects.toThrow()
    await expect(generateAvatarImageDerivatives(broken, usersPublic, 'broken.jpg')).rejects.toThrow()
    expect(fs.existsSync(path.join(usersPublic, 'broken_w192.webp'))).toBe(false)

    // 7000x6000 = 42M pixels > 40M bounded decode.
    const huge = await sharp({
      create: { width: 7000, height: 6000, channels: 3, background: { r: 1, g: 2, b: 3 } },
    }).jpeg({ quality: 60 }).toBuffer()
    await expect(assertDecodableImage(huge)).rejects.toThrow()
  })

  test('stored paths + deletion cover private, legacy public and derivatives; defaults/traversal own nothing', async () => {
    expect(avatarImageStoredPaths(usersPublic, usersPrivate, 'a_1.jpg')).toEqual([
      path.join(usersPrivate, 'a_1.jpg'),
      path.join(usersPublic, 'a_1.jpg'),
      path.join(usersPublic, 'a_1_w96.webp'),
      path.join(usersPublic, 'a_1_w192.webp'),
      path.join(usersPublic, 'a_1_w384.webp'),
    ])
    expect(locationImageStoredPaths(locationsPublic, locationsPrivate, 'l_1.jpg')).toEqual([
      path.join(locationsPrivate, 'l_1.jpg'),
      path.join(locationsPublic, 'l_1.jpg'),
      path.join(locationsPublic, 'l_1_w320.webp'),
      path.join(locationsPublic, 'l_1_w640.webp'),
      path.join(locationsPublic, 'l_1_w960.webp'),
    ])
    expect(avatarImageStoredPaths(usersPublic, usersPrivate, '../secret.jpg')).toEqual([])
    // Shared default avatars are not owned by one user.
    expect(avatarImageStoredPaths(usersPublic, usersPrivate, 'supplier.png')).toEqual([])
    expect(isAvatarImageDerivativeFilename('a_1_w192.webp')).toBe(true)
    expect(isAvatarImageDerivativeFilename('a_1_w640.webp')).toBe(false)
    expect(isLocationImageDerivativeFilename('l_1_w960.webp')).toBe(true)
    expect(isLocationImageDerivativeFilename('l_1.jpg')).toBe(false)

    // Legacy public original + private + derivatives all removed.
    fs.writeFileSync(path.join(usersPublic, 'supplier_1.jpg'), 'legacy')
    await removeAvatarImageFiles(usersPublic, usersPrivate, 'supplier_1.jpg')
    for (const file of avatarImageStoredPaths(usersPublic, usersPrivate, 'supplier_1.jpg')) {
      expect(fs.existsSync(file)).toBe(false)
    }
    await removeLocationImageFiles(locationsPublic, locationsPrivate, 'loc_1.png')
    for (const file of locationImageStoredPaths(locationsPublic, locationsPrivate, 'loc_1.png')) {
      expect(fs.existsSync(file)).toBe(false)
    }
  })

  test('frontend/admin/mobile srcset utils pin derivative widths + defaults', () => {
    // The utils live outside the backend rootDir, so pin their
    // contract by source (their own tsc covers the code): avatar
    // 96/192/384 default 192, location 320/640/960 default 640,
    // original only as pre-backfill fallback, external passthrough.
    for (const rel of [
      'frontend/src/utils/publicImage.ts',
      'admin/src/utils/publicImage.ts',
      'mobile/utils/publicImage.ts',
    ]) {
      const util = read(rel)
      expect(util).toContain('AVATAR_IMAGE_DERIVATIVE_WIDTHS = [96, 192, 384]')
      expect(util).toContain('LOCATION_IMAGE_DERIVATIVE_WIDTHS = [320, 640, 960]')
      expect(util).toContain('derivativeUrls(cdnUsers, avatar, AVATAR_IMAGE_DERIVATIVE_WIDTHS, 192)')
      expect(util).toContain('derivativeUrls(cdnLocations, image, LOCATION_IMAGE_DERIVATIVE_WIDTHS, 640)')
      expect(util).toContain('originalUrl: join(cdn, image)')
      expect(util).toContain("image.startsWith('https://')")
    }
  })

  test('backfill dry-run writes nothing, apply privatizes, second apply idempotent, clash/corrupt left', async () => {
    const bf = path.join(dir, 'backfill')
    const dirs = {
      usersPublic: path.join(bf, 'users'),
      usersPrivate: path.join(bf, 'users-private'),
      locationsPublic: path.join(bf, 'locations'),
      locationsPrivate: path.join(bf, 'locations-private'),
    }
    for (const d of Object.values(dirs)) {
      fs.mkdirSync(d, { recursive: true })
    }
    const avatarBytes = await exifGpsJpeg(640, 320)
    fs.writeFileSync(path.join(dirs.usersPublic, 'legacy-avatar.jpg'), avatarBytes)
    fs.writeFileSync(path.join(dirs.usersPublic, 'broken-avatar.jpg'), 'not an image')
    await sharp({
      create: { width: 1200, height: 600, channels: 3, background: { r: 70, g: 80, b: 90 } },
    }).jpeg().toFile(path.join(dirs.locationsPublic, 'legacy-location.jpg'))
    // Clash: same filename already private.
    fs.writeFileSync(path.join(dirs.locationsPublic, 'clash.jpg'), avatarBytes)
    fs.writeFileSync(path.join(dirs.locationsPrivate, 'clash.jpg'), 'private-original')

    const script = path.join(root, 'backend', 'scripts', 'backfill-public-image-derivatives.mjs')
    const args = [
      script,
      '--users-public-dir', dirs.usersPublic,
      '--users-private-dir', dirs.usersPrivate,
      '--locations-public-dir', dirs.locationsPublic,
      '--locations-private-dir', dirs.locationsPrivate,
    ]
    const run = async (extra: string[] = []) => {
      const { stdout } = await execFileAsync(process.execPath, [...args, ...extra], {
        cwd: path.join(root, 'backend'),
      })
      return JSON.parse(stdout)
    }

    const dry = await run()
    expect(dry.mode).toBe('dry-run')
    expect(dry.kinds.avatar.originalsToPrivatize).toBe(2)
    expect(dry.kinds.location.clashes).toEqual(['clash.jpg'])
    expect(fs.readdirSync(dirs.usersPublic).sort()).toEqual(['broken-avatar.jpg', 'legacy-avatar.jpg'])
    expect(fs.readdirSync(dirs.usersPrivate)).toEqual([])

    const applied = await run(['--apply'])
    expect(applied.mode).toBe('apply')
    expect(applied.kinds.avatar.originalsPrivatized).toBe(1)
    expect(applied.kinds.avatar.failures.map((f: { filename: string }) => f.filename)).toEqual(['broken-avatar.jpg'])
    expect(applied.kinds.location.originalsPrivatized).toBe(1)
    expect(applied.kinds.location.clashes).toEqual(['clash.jpg'])
    // Legacy originals private now, derivatives public + stripped.
    expect(fs.readFileSync(path.join(dirs.usersPrivate, 'legacy-avatar.jpg')).equals(avatarBytes)).toBe(true)
    expect(fs.existsSync(path.join(dirs.usersPublic, 'legacy-avatar.jpg'))).toBe(false)
    const derivativeMeta = await sharp(path.join(dirs.usersPublic, 'legacy-avatar_w192.webp')).metadata()
    expect(derivativeMeta.exif).toBeUndefined()
    expect(fs.existsSync(path.join(dirs.locationsPublic, 'legacy-location_w960.webp'))).toBe(true)
    expect(fs.existsSync(path.join(dirs.locationsPrivate, 'legacy-location.jpg'))).toBe(true)
    // Corrupt + clash left untouched.
    expect(fs.existsSync(path.join(dirs.usersPublic, 'broken-avatar.jpg'))).toBe(true)
    expect(fs.readFileSync(path.join(dirs.locationsPrivate, 'clash.jpg'), 'utf8')).toBe('private-original')
    expect(fs.existsSync(path.join(dirs.locationsPublic, 'clash.jpg'))).toBe(true)

    const again = await run(['--apply'])
    expect(again.kinds.avatar.originalsPrivatized).toBe(0)
    expect(again.kinds.avatar.derivativesCreated).toBe(0)
    expect(again.kinds.avatar.alreadyComplete).toBe(1)
    expect(again.kinds.location.originalsPrivatized).toBe(0)
    expect(again.kinds.location.derivativesCreated).toBe(0)
  })

  test('upload/render surfaces use private originals + derivatives; private stores unmounted', () => {
    const userController = read('backend/src/controllers/userController.ts')
    expect(userController).toContain('generateAvatarImageDerivatives')
    expect(userController).toContain('env.CDN_USERS_PRIVATE')
    expect(userController).not.toContain('path.join(env.CDN_USERS, filename)')
    const locationController = read('backend/src/controllers/locationController.ts')
    expect(locationController).toContain('generateLocationImageDerivatives')
    expect(locationController).toContain('env.CDN_LOCATIONS_PRIVATE')
    expect(locationController).not.toContain('path.join(env.CDN_LOCATIONS, filename)')
    const appSource = read('backend/src/app.ts')
    expect(appSource).toContain("app.use('/cdn/bookcars/users', publicCdnStatic(env.CDN_USERS))")
    expect(appSource).toContain("app.use('/cdn/bookcars/locations', publicCdnStatic(env.CDN_LOCATIONS))")
    expect(appSource).not.toContain('publicCdnStatic(env.CDN_USERS_PRIVATE)')
    expect(appSource).not.toContain('publicCdnStatic(env.CDN_LOCATIONS_PRIVATE)')
    expect(read('frontend/src/components/LocationCarrousel.tsx')).toContain('locationImageUrls(env.CDN_LOCATIONS, location.image)')
    expect(read('frontend/src/components/SupplierLogo.tsx')).toContain('avatarImageUrls(env.CDN_USERS, avatar)')
    expect(read('admin/src/components/Avatar.tsx')).toContain('existingLocationUrls')
    const backfill = read('backend/scripts/backfill-public-image-derivatives.mjs')
    expect(backfill).toContain("const apply = args.includes('--apply')")
    expect(backfill).toContain("mode: apply ? 'apply' : 'dry-run'")
  })
})

describe('R34 #1 avatar/location doors (integration)', () => {
  let supplierId: string
  let locationId: string
  let locationValueId: string
  let countryId: string
  let countryValueId: string

  beforeAll(async () => {
    testHelper.initializeLogger()
    await databaseHelper.connect(env.DB_URI, false, false)
    await testHelper.initialize()
    const supplierName = nanoid()
    supplierId = await testHelper.createSupplier(`${supplierName}@test.bookcars.ma`, supplierName)
    const countryValue = new LocationValue({ language: 'en', value: `r34-country-${nanoid()}` })
    await countryValue.save()
    countryValueId = countryValue._id.toString()
    const country = new Country({ values: [countryValue._id] })
    await country.save()
    countryId = country._id.toString()
    const value = new LocationValue({ language: 'en', value: `r34-${nanoid()}` })
    await value.save()
    locationValueId = value._id.toString()
    const location = new Location({ country: countryId, values: [value._id], supplier: supplierId })
    await location.save()
    locationId = location._id.toString()
  })

  afterAll(async () => {
    await Location.deleteOne({ _id: locationId })
    await LocationValue.deleteOne({ _id: locationValueId })
    await Country.deleteOne({ _id: countryId })
    await LocationValue.deleteOne({ _id: countryValueId })
    await User.deleteOne({ _id: supplierId })
    await testHelper.close()
  })

  test('avatar upload: private original not served, derivative served immutable, corrupt 400 keeps previous, delete removes all', async () => {
    const token = await testHelper.signinAsAdmin()
    const bytes = await exifGpsJpeg(800, 400)

    let res = await appRequest(app)
      .post(`/api/update-avatar/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', bytes, 'phone-photo.jpg')
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    expect(await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, filename))).toBe(true)
    expect(await helper.pathExists(path.join(env.CDN_USERS, filename))).toBe(false)
    const derivative = filename.replace(/\.[^.]+$/, '_w192.webp')
    expect(await helper.pathExists(path.join(env.CDN_USERS, derivative))).toBe(true)
    const derivativeMeta = await sharp(path.join(env.CDN_USERS, derivative)).metadata()
    expect(derivativeMeta.exif).toBeUndefined()
    expect((await User.findById(supplierId))?.avatar).toBe(filename)

    // Private original is not statically served; derivative is.
    res = await appRequest(app).get(`/cdn/bookcars/users/${filename}`)
    expect(res.statusCode).toBe(404)
    res = await appRequest(app).get(`/cdn/bookcars/users/${derivative}`)
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable')

    // Corrupt replacement (valid JPEG magic, undecodable body):
    // 400 before reference, previous avatar + files intact.
    const corrupt = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('garbage')])
    res = await appRequest(app)
      .post(`/api/update-avatar/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', corrupt, 'broken.jpg')
    expect(res.statusCode).toBe(400)
    expect((await User.findById(supplierId))?.avatar).toBe(filename)
    expect(await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, filename))).toBe(true)
    expect(await helper.pathExists(path.join(env.CDN_USERS, derivative))).toBe(true)

    // Temp door also refuses corrupt before storing.
    res = await appRequest(app)
      .post('/api/create-avatar')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', corrupt, 'broken.jpg')
    expect(res.statusCode).toBe(400)

    // Delete removes private + derivatives.
    res = await appRequest(app)
      .post(`/api/delete-avatar/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, filename))).toBe(false)
    expect(await helper.pathExists(path.join(env.CDN_USERS, derivative))).toBe(false)
    expect((await User.findById(supplierId))?.avatar).toBeUndefined()

    await testHelper.signout(token)
  })

  test('location image upload: private original, corrupt 400 keeps previous, supplier purge removes avatar+location files', async () => {
    const token = await testHelper.signinAsAdmin()
    const bytes = await exifGpsJpeg(1600, 800)

    let res = await appRequest(app)
      .post(`/api/update-location-image/${locationId}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', bytes, 'office.jpg')
    expect(res.statusCode).toBe(200)
    const filename = res.body as string
    expect(await helper.pathExists(path.join(env.CDN_LOCATIONS_PRIVATE, filename))).toBe(true)
    expect(await helper.pathExists(path.join(env.CDN_LOCATIONS, filename))).toBe(false)
    const derivative = filename.replace(/\.[^.]+$/, '_w640.webp')
    expect(await helper.pathExists(path.join(env.CDN_LOCATIONS, derivative))).toBe(true)
    expect((await sharp(path.join(env.CDN_LOCATIONS, derivative)).metadata()).exif).toBeUndefined()

    res = await appRequest(app).get(`/cdn/bookcars/locations/${filename}`)
    expect(res.statusCode).toBe(404)
    res = await appRequest(app).get(`/cdn/bookcars/locations/${derivative}`)
    expect(res.statusCode).toBe(200)

    const corrupt = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('garbage')])
    res = await appRequest(app)
      .post(`/api/update-location-image/${locationId}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', corrupt, 'broken.jpg')
    expect(res.statusCode).toBe(400)
    expect((await Location.findById(locationId))?.image).toBe(filename)
    expect(await helper.pathExists(path.join(env.CDN_LOCATIONS_PRIVATE, filename))).toBe(true)

    res = await appRequest(app)
      .post('/api/create-location-image')
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', corrupt, 'broken.jpg')
    expect(res.statusCode).toBe(400)

    // Give the supplier an avatar too, then purge: avatar files
    // and owned-location image files must all go.
    res = await appRequest(app)
      .post(`/api/update-avatar/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
      .attach('image', bytes, 'logo.jpg')
    expect(res.statusCode).toBe(200)
    const avatarFilename = res.body as string
    const avatarDerivative = avatarFilename.replace(/\.[^.]+$/, '_w192.webp')

    res = await appRequest(app)
      .delete(`/api/delete-supplier/${supplierId}`)
      .set(env.X_ACCESS_TOKEN, token)
    expect(res.statusCode).toBe(200)
    expect(await User.findById(supplierId)).toBeNull()
    expect(await Location.findById(locationId)).toBeNull()
    expect(await helper.pathExists(path.join(env.CDN_USERS_PRIVATE, avatarFilename))).toBe(false)
    expect(await helper.pathExists(path.join(env.CDN_USERS, avatarDerivative))).toBe(false)
    expect(await helper.pathExists(path.join(env.CDN_LOCATIONS_PRIVATE, filename))).toBe(false)
    expect(await helper.pathExists(path.join(env.CDN_LOCATIONS, derivative))).toBe(false)

    await testHelper.signout(token)
  })

  test('create-location with corrupt temp image is 400 and persists nothing', async () => {
    const token = await testHelper.signinAsAdmin()
    const tempName = `r34-corrupt-${nanoid()}.jpg`
    await asyncFs.mkdir(env.CDN_TEMP_LOCATIONS, { recursive: true })
    await asyncFs.writeFile(
      path.join(env.CDN_TEMP_LOCATIONS, tempName),
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('garbage')]),
    )
    const name = `r34-corrupt-${nanoid()}`
    const res = await appRequest(app)
      .post('/api/create-location')
      .set(env.X_ACCESS_TOKEN, token)
      .send({
        country: countryId,
        names: [{ language: 'en', name }],
        image: tempName,
        supplier: supplierId,
      })
    expect(res.statusCode).toBe(400)
    expect(await LocationValue.findOne({ value: name })).toBeNull()
    await asyncFs.unlink(path.join(env.CDN_TEMP_LOCATIONS, tempName)).catch(() => undefined)
    await testHelper.signout(token)
  })
})
