/**
 * 29 Dec 2026 (Car-Pro parity #5): labelled vehicle photo slots
 * (front / rear / left / right).
 *
 * The files themselves reuse the existing gallery storage: every slot
 * photo is a filename in `car.images[]` in the public cars store, so
 * storefront rendering, the 8-photo cap and every delete-cleanup path
 * keep working unchanged. `car.imageSlots` is label metadata only —
 * additive and optional, legacy cars without it read exactly as
 * before, no migration.
 */

export const CAR_PHOTO_SLOTS = ['front', 'rear', 'left', 'right'] as const

export type CarPhotoSlot = (typeof CAR_PHOTO_SLOTS)[number]

export type CarImageSlots = Partial<Record<CarPhotoSlot, string>>

export const isCarPhotoSlot = (value: unknown): value is CarPhotoSlot => (
  typeof value === 'string' && (CAR_PHOTO_SLOTS as readonly string[]).includes(value)
)

/**
 * Point `slot` at the newly uploaded `filename`. The slot's previous
 * photo leaves the gallery (the caller deletes its stored file), so
 * re-shooting one side never grows the gallery or orphans a file.
 */
export const applyCarPhotoSlotUpload = (
  images: string[],
  imageSlots: CarImageSlots,
  slot: CarPhotoSlot,
  filename: string,
): { images: string[], imageSlots: CarImageSlots, replacedFile?: string } => {
  const replacedFile = imageSlots[slot]
  const kept = replacedFile ? images.filter((image) => image !== replacedFile) : [...images]
  return {
    images: [...kept, filename],
    imageSlots: { ...imageSlots, [slot]: filename },
    replacedFile: replacedFile && replacedFile !== filename ? replacedFile : undefined,
  }
}

/**
 * Clear whichever slot (if any) points at `file`, e.g. when that
 * gallery photo is deleted, so a slot never references a gone file.
 */
export const removeCarPhotoSlotFile = (
  imageSlots: CarImageSlots,
  file: string,
): { imageSlots: CarImageSlots, removedSlot?: CarPhotoSlot } => {
  const removedSlot = CAR_PHOTO_SLOTS.find((slot) => imageSlots[slot] === file)
  if (!removedSlot) {
    return { imageSlots: { ...imageSlots } }
  }
  const next = { ...imageSlots }
  delete next[removedSlot]
  return { imageSlots: next, removedSlot }
}
