import React, { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Alert, Button, LinearProgress, Paper, Typography } from '@mui/material'
import * as bookcarsTypes from ':bookcars-types'
import * as InspectionUploadService from '@/services/InspectionUploadService'
import { strings } from '@/lang/inspect-upload'
import * as langHelper from '@/utils/langHelper'
import { classifyInspectError } from '@/utils/inspectUploadError'
import { inspectUploadVisibility } from '@/utils/inspectUploadProof'

import '@/assets/css/inspect-upload.css'

/**
 * Guided QR inspection upload (/inspect/:token) — phone page, no login.
 * Standalone outside the app layout like /sign/:token so the capability
 * token cannot leak. Guided slots sortie/retour + walk-around video;
 * each file uploads immediately and auto-attaches to the contract.
 */

const SLOTS: { slot: bookcarsTypes.InspectionPhotoSlot, label: () => string }[] = [
  { slot: bookcarsTypes.InspectionPhotoSlot.Front, label: () => strings.FRONT },
  { slot: bookcarsTypes.InspectionPhotoSlot.Rear, label: () => strings.REAR },
  { slot: bookcarsTypes.InspectionPhotoSlot.Right, label: () => strings.RIGHT },
  { slot: bookcarsTypes.InspectionPhotoSlot.Left, label: () => strings.LEFT },
  { slot: bookcarsTypes.InspectionPhotoSlot.Dashboard, label: () => strings.DASHBOARD },
  { slot: bookcarsTypes.InspectionPhotoSlot.Interior, label: () => strings.INTERIOR },
  { slot: bookcarsTypes.InspectionPhotoSlot.Extra, label: () => strings.EXTRA },
]

/** Downscale phone photos (max 1920px, JPEG) so uploads stay fast. */
const shrinkPhoto = async (file: File): Promise<File> => {
  if (file.size <= 2 * 1024 * 1024) return file
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82))
    return blob ? new File([blob], 'photo.jpg', { type: 'image/jpeg' }) : file
  } catch {
    return file
  }
}

const InspectUpload = () => {
  const { token } = useParams<{ token: string }>()
  const [state, setState] = useState<'loading' | 'ready' | 'invalid' | 'offline'>('loading')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [summary, setSummary] = useState<bookcarsTypes.InspectionUploadSummary>()
  const [slotsDone, setSlotsDone] = useState<bookcarsTypes.InspectionPhotoSlot[]>([])
  const [videoCount, setVideoCount] = useState(0)
  const [busy, setBusy] = useState<string>('')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  // A failed upload keeps its file: retry sends the same photo/video
  // instead of forcing a retake on a flaky connection.
  const [failed, setFailed] = useState<{ file: File, kind: 'photo' | 'video', slot?: bookcarsTypes.InspectionPhotoSlot }>()
  const pendingSlot = useRef<bookcarsTypes.InspectionPhotoSlot | null>(null)
  const photoInput = useRef<HTMLInputElement>(null)
  const videoInput = useRef<HTMLInputElement>(null)
  const dir = langHelper.getLanguage() === 'ar' ? 'rtl' : 'ltr'

  useEffect(() => {
    if (!token) { setState('invalid'); return }
    setState('loading')
    InspectionUploadService.getSummary(token)
      .then((data) => {
        setSummary(data)
        setSlotsDone(data.slotsDone || [])
        setVideoCount(data.videoCount || 0)
        setState('ready')
      })
      .catch((err) => {
        // Offline is not an invalid link: keep the client on a retry
        // screen instead of sending them back for a new QR that will
        // fail the same way without signal.
        setState(classifyInspectError(err).kind === 'offline' ? 'offline' : 'invalid')
      })
  }, [token, loadAttempt])

  const send = async (file: File, kind: 'photo' | 'video', slot?: bookcarsTypes.InspectionPhotoSlot) => {
    if (!token) return
    setError('')
    setBusy(kind === 'video' ? 'video' : String(slot))
    setProgress(0)
    try {
      const prepared = kind === 'photo' ? await shrinkPhoto(file) : file
      const maxBytes = kind === 'video'
        ? (summary?.maxVideoBytes || 50 * 1024 * 1024)
        : (summary?.maxPhotoBytes || 5 * 1024 * 1024)
      if (prepared.size > maxBytes) {
        // Photo and video limits differ 10x: name the right one.
        setError(kind === 'video' ? strings.VIDEO_TOO_BIG : strings.PHOTO_TOO_BIG)
        return
      }
      const result = await InspectionUploadService.uploadMedia(token, prepared, kind, slot, setProgress)
      setSlotsDone(result.slotsDone || [])
      setVideoCount(result.videoCount || 0)
      setFailed(undefined)
    } catch (err) {
      const info = classifyInspectError(err)
      if (info.kind === 'invalidLink') {
        // Expired / replaced / revoked mid-upload: retrying the same
        // file can never succeed - say so, keep received uploads.
        setFailed(undefined)
        setError(strings.LINK_EXPIRED)
      } else if (info.kind === 'invalidPhoto') {
        setFailed(undefined)
        setError(strings.INVALID_PHOTO)
      } else if (info.kind === 'invalidVideo') {
        setFailed(undefined)
        setError(strings.INVALID_VIDEO)
      } else if (info.kind === 'uploadLimit') {
        setFailed(undefined)
        setError(strings.UPLOAD_LIMIT)
      } else if (info.kind === 'proofNotRequired') {
        setFailed(undefined)
        setError(strings.PROOF_NOT_REQUIRED)
      } else {
        // Offline / transient: keep the file for one-tap retry.
        setFailed({ file, kind, slot })
        setError(info.kind === 'offline' ? strings.UPLOAD_OFFLINE : strings.FAILED)
      }
    } finally {
      setBusy('')
    }
  }

  if (state === 'loading') return <div dir={dir} className="inspect-upload"><Typography>{strings.LOADING}</Typography></div>
  if (state === 'offline') {
    return (
      <div dir={dir} className="inspect-upload">
        <Paper className="inspect-card">
          <Typography variant="h5">{strings.OFFLINE_TITLE}</Typography>
          <Typography>{strings.OFFLINE_TEXT}</Typography>
          <Button variant="contained" sx={{ minHeight: 44, mt: 2 }} onClick={() => setLoadAttempt((n) => n + 1)}>{strings.OFFLINE_RETRY}</Button>
        </Paper>
      </div>
    )
  }
  if (state === 'invalid' || !summary) {
    return (
      <div dir={dir} className="inspect-upload">
        <Paper className="inspect-card">
          <Typography variant="h5">{strings.INVALID_TITLE}</Typography>
          <Typography>{strings.INVALID_TEXT}</Typography>
        </Paper>
      </div>
    )
  }

  // Inspection proof mode (23 Dec 2026): guided steps adapt -
  // video only asks no photos, photos only asks no video, none asks
  // nothing. Absent mode (older link) defaults to video, the
  // standing default since 24 Dec 2026.
  const proofMode = summary.proofMode || bookcarsTypes.InspectionProofMode.VideoOnly
  // Opfix27 A - slots, inputs and title all follow the mode: no
  // guided photos under video-only, no video under photos-only,
  // neither (with a clear message) under none.
  const { showPhotos, showVideo, titleKind } = inspectUploadVisibility(summary.proofMode)
  const required = SLOTS.filter(({ slot }) => slot !== bookcarsTypes.InspectionPhotoSlot.Extra)
  const doneCount = required.filter(({ slot }) => slotsDone.includes(slot)).length
  const allDone = (!showPhotos || doneCount === required.length) && (!showVideo || videoCount > 0)
    && (showPhotos || showVideo)

  return (
    <div dir={dir} className="inspect-upload">
      <Paper className="inspect-card">
        <Typography variant="h5">
          {summary.type === bookcarsTypes.InspectionType.Return
            ? (titleKind === 'video' ? strings.TITLE_RETURN_VIDEO : titleKind === 'photos' ? strings.TITLE_RETURN : strings.TITLE_RETURN_PROOF)
            : (titleKind === 'video' ? strings.TITLE_HANDOVER_VIDEO : titleKind === 'photos' ? strings.TITLE_HANDOVER : strings.TITLE_HANDOVER_PROOF)}
        </Typography>
        <Typography variant="subtitle1">{summary.carName}{summary.reference ? ` · ${strings.REFERENCE} ${summary.reference}` : ''}</Typography>
        {proofMode !== bookcarsTypes.InspectionProofMode.None && (
          <Typography>{proofMode === bookcarsTypes.InspectionProofMode.VideoOnly
            ? strings.INTRO_VIDEO_ONLY
            : proofMode === bookcarsTypes.InspectionProofMode.PhotosOnly
              ? strings.INTRO_PHOTOS_ONLY
              : strings.INTRO}</Typography>
        )}
        {summary.expiresAt && (showPhotos || showVideo) && (
          <Typography variant="body2" color="text.secondary">
            {`${strings.EXPIRES_AT}: ${new Date(summary.expiresAt).toLocaleString(langHelper.getLanguage(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${strings.RECEIVED}: ${slotsDone.length + videoCount}`}
          </Typography>
        )}
        {showPhotos && (
          <>
            <Typography variant="subtitle2">{doneCount}/{required.length} {strings.PROGRESS}</Typography>
            <LinearProgress variant="determinate" value={(doneCount / required.length) * 100} />
          </>
        )}
        {proofMode === bookcarsTypes.InspectionProofMode.None && (
          <Alert severity="info">{`${strings.PROOF_NONE_TITLE} — ${strings.PROOF_NONE_TEXT}`}</Alert>
        )}
        {proofMode === bookcarsTypes.InspectionProofMode.VideoOnly && slotsDone.length > 0 && (
          <Alert severity="info">{strings.PHOTOS_KEPT_NOTE}</Alert>
        )}
        {proofMode === bookcarsTypes.InspectionProofMode.PhotosOnly && videoCount > 0 && (
          <Alert severity="info">{strings.VIDEO_KEPT_NOTE}</Alert>
        )}
        {error && (
          <Alert
            severity="error"
            action={failed ? (
              <Button color="inherit" size="small" sx={{ minHeight: 44 }} disabled={busy !== ''} onClick={() => void send(failed.file, failed.kind, failed.slot)}>
                {strings.RETRY}
              </Button>
            ) : undefined}
          >
            {error}
          </Alert>
        )}
        {allDone && <Alert severity="success">{strings.ALL_DONE}</Alert>}

        {showPhotos && (
        <input
          ref={photoInput}
          hidden
          type="file"
          accept="image/*"
          capture="environment"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file && pendingSlot.current) void send(file, 'photo', pendingSlot.current)
            e.target.value = ''
          }}
        />
        )}
        {showPhotos && SLOTS.map(({ slot, label }, index) => {
          const done = slotsDone.includes(slot)
          return (
            <div key={slot} className="inspect-step">
              <Typography>{index + 1}. {label()}{done ? ` — ${strings.DONE}` : ''}</Typography>
              <Button
                variant={done ? 'outlined' : 'contained'}
                disabled={busy !== ''}
                onClick={() => { pendingSlot.current = slot; photoInput.current?.click() }}
              >
                {busy === slot ? `${strings.UPLOADING} ${progress}%` : done ? strings.RETAKE : strings.TAKE}
              </Button>
              {busy === slot && <LinearProgress variant="determinate" value={progress} aria-label={strings.UPLOADING} />}
            </div>
          )
        })}

        {showVideo && (
        <div className="inspect-step">
          <Typography>{showPhotos ? SLOTS.length + 1 : 1}. {strings.VIDEO}{videoCount > 0 ? ` — ${strings.VIDEO_DONE}` : ''}</Typography>
          <Typography variant="body2">{strings.VIDEO_TIP}</Typography>
          <input
            ref={videoInput}
            hidden
            type="file"
            accept="video/*"
            capture="environment"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void send(file, 'video')
              e.target.value = ''
            }}
          />
          <Button variant={videoCount > 0 ? 'outlined' : 'contained'} disabled={busy !== ''} onClick={() => videoInput.current?.click()}>
            {busy === 'video' ? `${strings.UPLOADING} ${progress}%` : strings.FILM}
          </Button>
          {busy === 'video' && <LinearProgress variant="determinate" value={progress} />}
        </div>
        )}
      </Paper>
    </div>
  )
}

export default InspectUpload
