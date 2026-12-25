import * as bookcarsTypes from ':bookcars-types'

/**
 * Inspection proof mode (23 Dec 2026).
 *
 * The operator controls what visual proof each handover/return
 * inspection must carry: photos+video, video only (no images),
 * photos only, or none with a recorded reason. Resolution order:
 * per-contract override (Booking.inspectionProof) -> agency default
 * (AgencyReturnSettings.inspectionProofMode) -> legacy default.
 *
 * Default discipline (user ruling 24 Dec 2026: "leave the video as
 * the default"): when nobody ever set a mode, the effective mode is
 * videoOnly - a new QR session asks for the walk-around video, not
 * six photos. Enforcement for that un-set default is grandfathered:
 * a leg already carrying photos (in-flight contract from the old
 * photo rule) still passes, so nothing bricks at complete; a leg
 * with neither photo nor video names VIDEO_REQUIRED. The moment a
 * human explicitly sets a mode (agency or contract), that mode is
 * enforced exactly and is never overridden by the default.
 */

export const isInspectionProofMode = (value: unknown): value is bookcarsTypes.InspectionProofMode => (
  typeof value === 'string'
  && (Object.values(bookcarsTypes.InspectionProofMode) as string[]).includes(value)
)

/** A `none` reason must say something real, not a placeholder tap. */
export const validNoneReason = (value: unknown): string | undefined => {
  const reason = typeof value === 'string' ? value.trim() : ''
  return reason.length >= 3 && reason.length <= 1000 ? reason : undefined
}

export interface InspectionProofInputs {
  contract?: { mode?: unknown, noneReason?: unknown } | null
  agency?: { inspectionProofMode?: unknown, inspectionProofNoneReason?: unknown } | null
}

export const resolveInspectionProof = (inputs: InspectionProofInputs): bookcarsTypes.InspectionProofState => {
  const contractMode = isInspectionProofMode(inputs.contract?.mode) ? inputs.contract.mode : undefined
  const agencyMode = isInspectionProofMode(inputs.agency?.inspectionProofMode)
    ? inputs.agency.inspectionProofMode
    : undefined
  if (contractMode) {
    return {
      mode: contractMode,
      source: 'contract',
      explicit: true,
      noneReason: contractMode === bookcarsTypes.InspectionProofMode.None
        ? validNoneReason(inputs.contract?.noneReason)
        : undefined,
      contractMode,
      agencyMode,
    }
  }
  if (agencyMode) {
    return {
      mode: agencyMode,
      source: 'agency',
      explicit: true,
      noneReason: agencyMode === bookcarsTypes.InspectionProofMode.None
        ? validNoneReason(inputs.agency?.inspectionProofNoneReason)
        : undefined,
      agencyMode,
    }
  }
  return {
    mode: bookcarsTypes.InspectionProofMode.VideoOnly,
    source: 'default',
    explicit: false,
  }
}

/** What one inspection leg must contain under an explicit mode. */
export const proofRequirements = (
  state: Pick<bookcarsTypes.InspectionProofState, 'mode' | 'explicit'>,
): { photos: boolean, video: boolean } => {
  if (!state.explicit) {
    // Un-set default: video is the asked-for proof (24 Dec ruling).
    // validateInspectionProof grandfathers photo-only legs.
    return { photos: false, video: true }
  }
  switch (state.mode) {
    case bookcarsTypes.InspectionProofMode.VideoOnly:
      return { photos: false, video: true }
    case bookcarsTypes.InspectionProofMode.PhotosOnly:
      return { photos: true, video: false }
    case bookcarsTypes.InspectionProofMode.None:
      return { photos: false, video: false }
    default:
      return { photos: true, video: true }
  }
}

export type ProofValidationResult =
  | { ok: true }
  | { ok: false, reason: 'PHOTO_REQUIRED' | 'VIDEO_REQUIRED' | 'NONE_REASON_REQUIRED' }

/** Validate one leg's media counts against the effective mode. Extra
 * evidence beyond the mode is always allowed - the mode is the
 * required proof, never a ban on keeping more. */
export const validateInspectionProof = (
  state: bookcarsTypes.InspectionProofState,
  media: { photoCount: number, videoCount: number },
): ProofValidationResult => {
  if (state.explicit && state.mode === bookcarsTypes.InspectionProofMode.None && !state.noneReason) {
    return { ok: false, reason: 'NONE_REASON_REQUIRED' }
  }
  if (!state.explicit) {
    // Grandfather: photos taken under the old default still count;
    // only a leg with no visual proof at all fails, naming video.
    return media.videoCount > 0 || media.photoCount > 0
      ? { ok: true }
      : { ok: false, reason: 'VIDEO_REQUIRED' }
  }
  const required = proofRequirements(state)
  if (required.photos && media.photoCount === 0) {
    return { ok: false, reason: 'PHOTO_REQUIRED' }
  }
  if (required.video && media.videoCount === 0) {
    return { ok: false, reason: 'VIDEO_REQUIRED' }
  }
  return { ok: true }
}

export interface InspectionProofLeg {
  type: bookcarsTypes.InspectionType
  photoFiles?: string[]
  photos?: { file: string }[]
  videoFiles?: string[]
}

/**
 * Complete-time check: BOTH legs must satisfy the effective mode.
 * Any inspection of a leg satisfying it counts (evidence exists);
 * `none` needs its reason on record. Returns the first failing leg
 * so the operator message can name it.
 */
export const completeProofCheck = (
  state: bookcarsTypes.InspectionProofState,
  inspections: InspectionProofLeg[],
): { ok: true } | { ok: false, leg: bookcarsTypes.InspectionType, reason: 'PHOTO_REQUIRED' | 'VIDEO_REQUIRED' | 'NONE_REASON_REQUIRED' } => {
  for (const leg of [bookcarsTypes.InspectionType.Handover, bookcarsTypes.InspectionType.Return]) {
    const rows = inspections.filter((x) => x.type === leg)
    const satisfied = rows.some((row) => validateInspectionProof(state, {
      photoCount: (row.photoFiles || []).length + (row.photos || []).length,
      videoCount: (row.videoFiles || []).length,
    }).ok)
    if (!satisfied) {
      // No inspection row yet: the mode alone decides. `none` with a
      // recorded reason needs no row (and must not demand a photo);
      // every other mode fails with its real missing-proof reason.
      if (!rows.length) {
        const empty = validateInspectionProof(state, { photoCount: 0, videoCount: 0 })
        if (empty.ok) continue
        return { ok: false, leg, reason: empty.reason }
      }
      const first = rows[0]
      const result = validateInspectionProof(state, {
        photoCount: first ? (first.photoFiles || []).length + (first.photos || []).length : 0,
        videoCount: first ? (first.videoFiles || []).length : 0,
      })
      return {
        ok: false,
        leg,
        reason: result.ok ? 'PHOTO_REQUIRED' : result.reason,
      }
    }
  }
  return { ok: true }
}
