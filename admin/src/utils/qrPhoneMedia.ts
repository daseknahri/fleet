/**
 * Guided-QR phone media merge (24 Dec 2026 eye batch) - pure, no I/O.
 *
 * The admin poll re-reads every staged phone upload every few seconds.
 * Two operator actions must survive that poll:
 *  - a slot photo uploaded manually on this computer (manualSlots)
 *    is never overwritten by an older/newer phone shot of that slot;
 *  - a video the operator removed (removedVideoFiles) is never
 *    re-added by the next poll.
 * Phone retakes of a non-manual slot still win (latest in list order),
 * and genuinely new phone videos still appear.
 */

export interface PhoneMediaItem {
  type: string
  kind: string
  slot?: string
  file: string
}

/** Distinct proof received: one per guided slot + one per video file.
 * Retakes of the same slot do not inflate the count. */
export const distinctReceivedCount = (media: PhoneMediaItem[]): number => {
  const slots = new Set<string>()
  const videos = new Set<string>()
  for (const item of media) {
    if (item.kind === 'photo' && item.slot) slots.add(item.slot)
    if (item.kind === 'video' && item.file) videos.add(item.file)
  }
  return slots.size + videos.size
}

export const mergePhoneMedia = (input: {
  slotPhotos: Record<string, string | undefined>
  manualSlots: ReadonlySet<string> | readonly string[]
  videoFiles: readonly string[]
  removedVideoFiles: ReadonlySet<string> | readonly string[]
  media: PhoneMediaItem[]
}): { slotPhotos: Record<string, string | undefined>, videoFiles: string[] } => {
  const manual = new Set(input.manualSlots)
  const removed = new Set(input.removedVideoFiles)
  const slotPhotos = { ...input.slotPhotos }
  // Oldest-first list: a phone retake replaces the earlier phone shot,
  // but never a manual upload for that slot.
  for (const item of input.media) {
    if (item.kind === 'photo' && item.slot && !manual.has(item.slot)) {
      slotPhotos[item.slot] = item.file
    }
  }
  const videoFiles = [...new Set([
    ...input.videoFiles.filter((file) => !removed.has(file)),
    ...input.media.filter((item) => item.kind === 'video' && !removed.has(item.file)).map((item) => item.file),
  ])]
  return { slotPhotos, videoFiles }
}

export const isQrExpired = (expiresAt: Date | string | undefined | null, now: number = Date.now()): boolean => {
  if (!expiresAt) return false
  const at = new Date(expiresAt).getTime()
  return Number.isFinite(at) && at <= now
}

/** Issuing a QR for the other leg rotates the nonce: the QR already
 * in the client's hand dies. Same-leg reissue is already labelled. */
export const qrLegSwitchNeedsWarning = (
  currentType: string | undefined | null,
  nextType: string,
): boolean => !!currentType && currentType !== nextType
