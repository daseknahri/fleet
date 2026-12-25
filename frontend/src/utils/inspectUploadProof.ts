/**
 * Opfix27 A - what the phone QR upload page may offer per effective
 * inspection proof mode. Video-only (incl. the absent-mode standing
 * default) offers no guided photo slots and a video title;
 * photos-only offers no video slot; none offers neither and says so.
 * Grandfathered media already received stays on the contract - the
 * page notes it instead of asking for more of the wrong kind.
 */

export type InspectUploadVisibility = {
  showPhotos: boolean
  showVideo: boolean
  titleKind: 'photos' | 'video' | 'proof'
}

export const inspectUploadVisibility = (mode: string | undefined | null): InspectUploadVisibility => {
  switch (mode) {
    case 'photosOnly':
      return { showPhotos: true, showVideo: false, titleKind: 'photos' }
    case 'photosAndVideo':
      return { showPhotos: true, showVideo: true, titleKind: 'proof' }
    case 'none':
      return { showPhotos: false, showVideo: false, titleKind: 'proof' }
    default:
      // Explicit videoOnly and the absent-mode video default.
      return { showPhotos: false, showVideo: true, titleKind: 'video' }
  }
}
