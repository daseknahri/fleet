import React, { useRef, useState } from 'react'
import {
  IconButton,
  TextField,
  Typography,
} from '@mui/material'
import {
  Upload as UploadIcon,
  Delete as DeleteIcon,
  Visibility as ViewIcon,
} from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import * as bookcarsHelper from ':bookcars-helper'
import { strings as commonStrings } from '@/lang/common'
import { strings } from '@/lang/create-car'
import * as CarService from '@/services/CarService'
import CarPhotoSlots, { CAR_PHOTO_SLOTS } from '@/components/CarPhotoSlots'
import * as helper from '@/utils/helper'
import env from '@/config/env.config'
import { carImageUrls } from '@/utils/carImage'

import '@/assets/css/car-media.css'

/** Expiry dates of the three dated papers, owned by the car form
 * (one date per paper, in the same row as its upload — 26 Dec 2026
 * compact documents: no second expiry field in the upload row). */
export interface CarPaperExpiries {
  insurance?: Date | null
  technicalInspection?: Date | null
  vignette?: Date | null
  other?: Date | null
}

/** 26 Dec 2026 (adjusted C): amount per paper row (+ GPS). Saving
 * the car form upserts the yearly recurrent expense from these. */
export interface CarPaperAmounts {
  insurance?: string
  technicalInspection?: string
  vignette?: string
  gps?: string
}
export type CarPaperAmountKey = keyof CarPaperAmounts

interface CarMediaProps {
  car: bookcarsTypes.Car
  className?: string
  onChange?: (car: bookcarsTypes.Car) => void
  /** 22 Dec 2026 documents merge: 'gallery' = photos only (top of
   * UpdateCar), 'documents' = filed papers only (inside the one
   * Documents section), 'all' = both. */
  section?: 'all' | 'gallery' | 'documents'
  /** Form-owned paper expiry dates for the documents rows. */
  expiries?: CarPaperExpiries
  onExpiryChange?: (kind: bookcarsTypes.CarDocumentKind, date: Date | null) => void
  amounts?: CarPaperAmounts
  onAmountChange?: (key: CarPaperAmountKey, value: string) => void
  gpsNextDue?: Date | null
  onGpsNextDueChange?: (date: Date | null) => void
  paperRows?: bookcarsTypes.CarPaperRow[]
  /** Expenses Cars tab: filed papers only (upload/view/delete),
   * no amount/expiry fields — those live on the Paper expense. */
  filesOnly?: boolean
}

/** F5b (W2-14): localised labels — raw enum values are never rendered. */
export const carDocumentKindLabel = (kind?: string): string => {
  switch (kind) {
    case bookcarsTypes.CarDocumentKind.Insurance:
      return strings.CAR_DOCUMENT_KIND_INSURANCE
    case bookcarsTypes.CarDocumentKind.TechnicalInspection:
      return strings.CAR_DOCUMENT_KIND_TECHNICAL_INSPECTION
    case bookcarsTypes.CarDocumentKind.Vignette:
      return strings.CAR_DOCUMENT_KIND_VIGNETTE
    default:
      return strings.CAR_DOCUMENT_KIND_OTHER
  }
}

const CAR_GALLERY_MAX_IMAGES = 8

const DATED_KINDS = [
  bookcarsTypes.CarDocumentKind.Insurance,
  bookcarsTypes.CarDocumentKind.TechnicalInspection,
  bookcarsTypes.CarDocumentKind.Vignette,
]

/** 26 Dec 2026: the picker must offer what the server accepts
 * (PDF/image, 10 MB) and say so plainly instead of a generic
 * failure after choosing e.g. a HEIC photo or a huge scan. */
export const CAR_DOCUMENT_ACCEPT = '.jpg,.jpeg,.png,.webp,.gif,.bmp,.tiff,.tif,.pdf,image/*,application/pdf'
export const CAR_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024
const CAR_DOCUMENT_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tiff', '.tif', '.pdf']

export const validateCarDocumentFile = (file: File): boolean => {
  const dot = file.name.lastIndexOf('.')
  const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : ''
  return CAR_DOCUMENT_EXTENSIONS.includes(ext) && file.size > 0 && file.size <= CAR_DOCUMENT_MAX_BYTES
}

/** A file chosen on the create form, uploaded right after the
 * car is saved (26 Dec 2026: uploads were hard-disabled there,
 * so "add file" did nothing on a new car). */
export interface PendingCarDocument {
  kind: bookcarsTypes.CarDocumentKind
  file: File
}

/** Local yyyy-mm-dd for a native date input (no UTC day shift). */
const paperDateValue = (date?: Date | string | null): string => {
  if (!date) {
    return ''
  }
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) {
    return ''
  }
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const parsePaperDate = (value: string): Date | null => {
  if (!value) {
    return null
  }
  const date = new Date(`${value}T10:00:00`)
  return Number.isNaN(date.getTime()) ? null : date
}

interface CarPaperRowsProps {
  expiries: CarPaperExpiries
  onExpiryChange: (kind: bookcarsTypes.CarDocumentKind, date: Date | null) => void
  amounts?: CarPaperAmounts
  onAmountChange?: (key: CarPaperAmountKey, value: string) => void
  gpsNextDue?: Date | null
  onGpsNextDueChange?: (date: Date | null) => void
  documents?: bookcarsTypes.CarDocument[]
  paperRows?: bookcarsTypes.CarPaperRow[]
  uploading?: boolean
  /** CreateCar: files staged before the first save. */
  pendingDocuments?: PendingCarDocument[]
  onDeletePending?: (index: number) => void
  idPrefix: string
  onUpload?: (kind: bookcarsTypes.CarDocumentKind, file: File, expiryDate?: string) => void
  onView?: (doc: bookcarsTypes.CarDocument) => void
  onDelete?: (doc: bookcarsTypes.CarDocument) => void
  filesOnly?: boolean
}

/**
 * 26 Dec 2026 compact documents (screenshot: expiry dates, then the
 * same papers again as an upload list, then long help). One row per
 * paper: label + expiry date + its own upload button; filed files
 * sit inline under their paper with view/delete. The Other row
 * keeps an optional expiry for its upload. Shared by UpdateCar
 * (through CarMedia, uploads live) and CreateCar (files staged,
 * uploaded right after save), so both forms show the same block.
 * One line per paper: name + status dot + amount + expiry +
 * upload icon. Paid/Paper chips live in Due, not here.
 */
export const CarPaperRows = ({
  expiries,
  onExpiryChange,
  amounts,
  onAmountChange,
  gpsNextDue,
  onGpsNextDueChange,
  documents = [],
  paperRows = [],
  uploading = false,
  pendingDocuments = [],
  onDeletePending,
  idPrefix,
  onUpload,
  onView,
  onDelete,
  filesOnly = false,
}: CarPaperRowsProps) => {
  const otherExpiry = paperDateValue(expiries.other)
  const inputsRef = useRef<Record<string, HTMLInputElement | null>>({})

  const rows: Array<{
    kind: bookcarsTypes.CarDocumentKind
    expiryLabel: string
    value: string
    onDateChange: (value: string) => void
    amountKey?: CarPaperAmountKey
  }> = [
    {
      kind: bookcarsTypes.CarDocumentKind.Insurance,
      expiryLabel: strings.INSURANCE_EXPIRY,
      value: paperDateValue(expiries.insurance),
      onDateChange: (value) => onExpiryChange(bookcarsTypes.CarDocumentKind.Insurance, parsePaperDate(value)),
      amountKey: 'insurance',
    },
    {
      kind: bookcarsTypes.CarDocumentKind.TechnicalInspection,
      expiryLabel: strings.TECHNICAL_INSPECTION_EXPIRY,
      value: paperDateValue(expiries.technicalInspection),
      onDateChange: (value) => onExpiryChange(bookcarsTypes.CarDocumentKind.TechnicalInspection, parsePaperDate(value)),
      amountKey: 'technicalInspection',
    },
    {
      kind: bookcarsTypes.CarDocumentKind.Vignette,
      expiryLabel: strings.VIGNETTE_EXPIRY,
      value: paperDateValue(expiries.vignette),
      onDateChange: (value) => onExpiryChange(bookcarsTypes.CarDocumentKind.Vignette, parsePaperDate(value)),
      amountKey: 'vignette',
    },
    {
      kind: bookcarsTypes.CarDocumentKind.Other,
      expiryLabel: strings.CAR_DOCUMENT_EXPIRY,
      value: otherExpiry,
      onDateChange: (value) => onExpiryChange(bookcarsTypes.CarDocumentKind.Other, parsePaperDate(value)),
    },
  ]

  const docsFor = (kind: bookcarsTypes.CarDocumentKind): bookcarsTypes.CarDocument[] => (
    kind === bookcarsTypes.CarDocumentKind.Other
      ? documents.filter((doc) => !DATED_KINDS.includes(doc.kind as bookcarsTypes.CarDocumentKind))
      : documents.filter((doc) => doc.kind === kind)
  )

  const handleUploadClick = (kind: bookcarsTypes.CarDocumentKind) => {
    const upload = inputsRef.current[kind]
    if (!upload) {
      return
    }
    upload.value = ''
    setTimeout(() => {
      upload.click()
    }, 0)
  }

  const paperRowFor = (kind: bookcarsTypes.CarDocumentKind) => {
    const rowKind = kind === bookcarsTypes.CarDocumentKind.TechnicalInspection
      ? 'visite'
      : kind
    return paperRows.find((row) => row.kind === rowKind)
  }

  return (
    <div className="car-paper-rows">
      {rows.map((row) => {
        const label = carDocumentKindLabel(row.kind)
        const uploadLabel = `${commonStrings.UPLOAD_DOCUMENT} — ${label}`
        return (
          <div key={row.kind} className="car-paper-block">
            <div className="car-paper-row">
              <span className="car-paper-label">{label}</span>
              {(() => {
                const paperRow = paperRowFor(row.kind)
                const filed = docsFor(row.kind).length > 0
                  || pendingDocuments.some((pending) => pending.kind === row.kind)
                  || !!paperRow?.paperFiled
                const amount = row.amountKey ? amounts?.[row.amountKey] : undefined
                const state = filed && row.value
                  ? 'ok'
                  : (filed || row.value || amount ? 'warn' : 'muted')
                return <span className={`car-paper-dot car-paper-dot--${state}`} aria-hidden="true" />
              })()}
              {!filesOnly && row.amountKey && onAmountChange && (
                <TextField
                  size="small"
                  type="number"
                  variant="standard"
                  placeholder={strings.PAPER_AMOUNT}
                  value={amounts?.[row.amountKey] || ''}
                  onChange={(e) => onAmountChange(row.amountKey as CarPaperAmountKey, e.target.value)}
                  className="car-paper-amount"
                  slotProps={{ htmlInput: { 'aria-label': `${strings.PAPER_AMOUNT} — ${label}`, min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }}
                />
              )}
              {!filesOnly && (<TextField
                size="small"
                type="date"
                variant="standard"
                value={row.value}
                onChange={(e) => row.onDateChange(e.target.value)}
                className="car-paper-date"
                slotProps={{ htmlInput: { 'aria-label': row.expiryLabel, dir: 'ltr' } }}
              />)}
              {/* Paper is separate + manual (adjusted C): add the
                  new paper here, delete the old one on its line
                  below. Pay never forces an upload. */}
              <IconButton
                size="small"
                className="car-paper-add"
                aria-label={uploadLabel}
                title={uploadLabel}
                disabled={uploading || !onUpload}
                onClick={() => handleUploadClick(row.kind)}
              >
                <UploadIcon className="icon" />
              </IconButton>
              <input
                id={`${idPrefix}-${row.kind}`}
                ref={(el) => {
                  inputsRef.current[row.kind] = el
                }}
                type="file"
                accept={CAR_DOCUMENT_ACCEPT}
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (!file || !onUpload) {
                    return
                  }
                  if (!validateCarDocumentFile(file)) {
                    helper.error(null, strings.PAPER_FILE_INVALID)
                    return
                  }
                  onUpload(row.kind, file, row.value || undefined)
                }}
              />
            </div>
            {docsFor(row.kind).map((doc) => {
              const name = doc.originalName || doc.file
              const docExpiry = paperDateValue(doc.expiryDate)
              return (
                <div key={doc.file} className="car-paper-doc">
                  <span className="car-paper-doc-name" title={name}>{name}</span>
                  {docExpiry && docExpiry !== row.value && (
                    <span className="car-paper-doc-expiry" dir="ltr">{docExpiry}</span>
                  )}
                  {onView && (
                    <IconButton
                      size="small"
                      className="car-paper-doc-action"
                      aria-label={`${commonStrings.VIEW_DOCUMENT} — ${name}`}
                      onClick={() => onView(doc)}
                    >
                      <ViewIcon className="icon" />
                    </IconButton>
                  )}
                  {onDelete && (
                    <IconButton
                      size="small"
                      className="car-paper-doc-action car-paper-delete"
                      aria-label={`${commonStrings.DELETE} — ${name}`}
                      title={`${commonStrings.DELETE} — ${name}`}
                      onClick={() => onDelete(doc)}
                    >
                      <DeleteIcon className="icon" />
                    </IconButton>
                  )}
                </div>
              )
            })}
            {pendingDocuments.map((pending, index) => (pending.kind === row.kind ? (
              <div key={`${pending.file.name}-${index}`} className="car-paper-doc">
                <span className="car-paper-doc-name" title={pending.file.name}>{pending.file.name}</span>
                {onDeletePending && (
                  <IconButton
                    size="small"
                    className="car-paper-doc-action car-paper-delete"
                    aria-label={`${commonStrings.DELETE} — ${pending.file.name}`}
                    title={`${commonStrings.DELETE} — ${pending.file.name}`}
                    onClick={() => onDeletePending(index)}
                  >
                    <DeleteIcon className="icon" />
                  </IconButton>
                )}
              </div>
            ) : null))}
          </div>
        )
      })}
      {onAmountChange && onGpsNextDueChange && (
        <div className="car-paper-block">
          <div className="car-paper-row">
            <span className="car-paper-label">GPS</span>
            <span className={`car-paper-dot car-paper-dot--${amounts?.gps && gpsNextDue ? 'ok' : (amounts?.gps || gpsNextDue ? 'warn' : 'muted')}`} aria-hidden="true" />
            <TextField
              size="small"
              type="number"
              variant="standard"
              placeholder={strings.PAPER_AMOUNT}
              value={amounts?.gps || ''}
              onChange={(e) => onAmountChange('gps', e.target.value)}
              className="car-paper-amount"
              slotProps={{ htmlInput: { 'aria-label': `${strings.PAPER_AMOUNT} — GPS`, min: 0, step: '0.01', inputMode: 'decimal', dir: 'ltr' } }}
            />
            <TextField
              size="small"
              type="date"
              variant="standard"
              value={paperDateValue(gpsNextDue)}
              onChange={(e) => onGpsNextDueChange(parsePaperDate(e.target.value))}
              className="car-paper-date"
              slotProps={{ htmlInput: { 'aria-label': strings.GPS_NEXT_DUE, dir: 'ltr' } }}
            />
            <span className="car-paper-add-spacer" aria-hidden="true" />
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * F5b (W2-14): gallery + car documents for one car, managed from
 * UpdateCar (the car must exist first, so CreateCar has no gallery).
 * Mirrors ClientDocuments: the gallery is additional photos beyond the
 * cover `image` (served from the public cars store); the documents are
 * privately stored (insurance, technical inspection, vignette, other)
 * and downloaded through the authenticated document route.
 */
const CarMedia = ({ car, className, onChange, section = 'all', expiries, onExpiryChange, amounts, onAmountChange, gpsNextDue, onGpsNextDueChange, paperRows, filesOnly }: CarMediaProps) => {
  const [images, setImages] = useState<string[]>(car.images || [])
  // 29 Dec 2026 (Car-Pro parity #5): labelled front/rear/left/right
  // slots. Their files also live in `images` (existing gallery
  // storage); the unlabelled remainder renders as extra photos.
  const [imageSlots, setImageSlots] = useState<bookcarsTypes.CarImageSlots>(car.imageSlots || {})
  const [documents, setDocuments] = useState<bookcarsTypes.CarDocument[]>(car.documents || [])
  const [uploading, setUploading] = useState(false)
  // Fallback when the form does not own the dates: seed from the car
  // and report changes through onChange like the gallery does.
  const [localExpiries, setLocalExpiries] = useState<CarPaperExpiries>({
    insurance: car.insuranceExpiryDate ? new Date(car.insuranceExpiryDate) : null,
    technicalInspection: car.technicalInspectionExpiryDate ? new Date(car.technicalInspectionExpiryDate) : null,
    vignette: car.vignetteExpiryDate ? new Date(car.vignetteExpiryDate) : null,
    other: car.otherDocumentExpiryDate ? new Date(car.otherDocumentExpiryDate) : null,
  })

  const galleryInputId = `upload-car-image-${car._id}`
  const galleryFull = images.length >= CAR_GALLERY_MAX_IMAGES
  const slotFiles = CAR_PHOTO_SLOTS.map((slot) => imageSlots[slot]).filter(Boolean) as string[]
  const extraImages = images.filter((image) => !slotFiles.includes(image))
  const slotValues: Partial<Record<bookcarsTypes.CarPhotoSlot, string>> = {}
  for (const slot of CAR_PHOTO_SLOTS) {
    if (imageSlots[slot]) {
      slotValues[slot] = bookcarsHelper.joinURL(env.CDN_CARS, imageSlots[slot] as string)
    }
  }
  // A full gallery can still replace a filled slot (net count same);
  // only empty slots are blocked then.
  const pickDisabledSlots = galleryFull
    ? CAR_PHOTO_SLOTS.filter((slot) => !imageSlots[slot])
    : []

  const handleExpiryChange = (kind: bookcarsTypes.CarDocumentKind, date: Date | null) => {
    if (onExpiryChange) {
      onExpiryChange(kind, date)
      return
    }
    const next = { ...localExpiries }
    if (kind === bookcarsTypes.CarDocumentKind.Insurance) {
      next.insurance = date
    } else if (kind === bookcarsTypes.CarDocumentKind.TechnicalInspection) {
      next.technicalInspection = date
    } else if (kind === bookcarsTypes.CarDocumentKind.Vignette) {
      next.vignette = date
    } else if (kind === bookcarsTypes.CarDocumentKind.Other) {
      next.other = date
    }
    setLocalExpiries(next)
    if (onChange) {
      onChange({
        ...car,
        insuranceExpiryDate: next.insurance || undefined,
        technicalInspectionExpiryDate: next.technicalInspection || undefined,
        vignetteExpiryDate: next.vignette || undefined,
        otherDocumentExpiryDate: next.other || undefined,
      })
    }
  }

  const handleGalleryUploadClick = () => {
    const upload = document.getElementById(galleryInputId) as HTMLInputElement
    upload.value = ''
    setTimeout(() => {
      upload.click()
    }, 0)
  }

  const handleGalleryChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) {
      return
    }
    const file = e.target.files[0]
    try {
      setUploading(true)
      const filename = await CarService.uploadCarImage(car._id!, file)
      if (filename) {
        const _images = [...images, filename]
        setImages(_images)
        if (onChange) {
          onChange({ ...car, images: _images })
        }
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    } finally {
      setUploading(false)
    }
  }

  const handleGalleryDelete = async (file: string) => {
    try {
      const status = await CarService.deleteCarImage(car._id!, file)
      if (status === 200) {
        const _images = images.filter((image) => image !== file)
        const _slots = { ...imageSlots }
        for (const slot of CAR_PHOTO_SLOTS) {
          if (_slots[slot] === file) {
            delete _slots[slot]
          }
        }
        setImages(_images)
        setImageSlots(_slots)
        if (onChange) {
          onChange({ ...car, images: _images, imageSlots: _slots })
        }
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    }
  }

  const handleSlotPick = async (slot: bookcarsTypes.CarPhotoSlot, file: File) => {
    try {
      setUploading(true)
      const filename = await CarService.uploadCarImage(car._id!, file, slot)
      if (filename) {
        const previous = imageSlots[slot]
        const _images = [...images.filter((image) => image !== previous), filename]
        const _slots = { ...imageSlots, [slot]: filename }
        setImages(_images)
        setImageSlots(_slots)
        if (onChange) {
          onChange({ ...car, images: _images, imageSlots: _slots })
        }
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    } finally {
      setUploading(false)
    }
  }

  const handleSlotRemove = async (slot: bookcarsTypes.CarPhotoSlot) => {
    const file = imageSlots[slot]
    if (file) {
      await handleGalleryDelete(file)
    }
  }

  // Per-kind upload: the row's date is the document expiry, and a
  // renewed paper returned by the server syncs the form date, so
  // saving the form can never revert the renewal (one date, one row).
  const handleDocumentUpload = async (kind: bookcarsTypes.CarDocumentKind, file: File, expiryDate?: string) => {
    try {
      setUploading(true)
      const res = await CarService.uploadCarDocument(car._id!, file, kind, expiryDate)
      if (res.status === 200 && res.data) {
        const _documents = [...documents, res.data]
        setDocuments(_documents)
        if (onChange) {
          onChange({ ...car, documents: _documents })
        }
        if ((DATED_KINDS.includes(kind) || kind === bookcarsTypes.CarDocumentKind.Other) && res.data.expiryDate) {
          handleExpiryChange(kind, new Date(res.data.expiryDate))
        }
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    } finally {
      setUploading(false)
    }
  }

  const handleDocumentDelete = async (doc: bookcarsTypes.CarDocument) => {
    try {
      const status = await CarService.deleteCarDocument(car._id!, doc.file)
      if (status === 200) {
        const _documents = documents.filter((d) => d.file !== doc.file)
        setDocuments(_documents)
        if (onChange) {
          onChange({ ...car, documents: _documents })
        }
      } else {
        helper.error()
      }
    } catch (err) {
      helper.error(err)
    }
  }

  const handleDocumentView = (doc: bookcarsTypes.CarDocument) => {
    const url = `${env.API_HOST.replace(/\/$/, '')}/api/car-document/${car._id}/${encodeURIComponent(doc.file)}`
    void helper.openAuthenticatedDocument(url)
  }

  return (
    <div className={`car-media ${className || ''}`}>
      {section !== 'documents' && (<>
      <Typography variant="subtitle2" className="car-media-title">{strings.PHOTO_SLOTS_HEADING}</Typography>
      <Typography variant="body2" className="car-media-empty">{strings.PHOTO_SLOTS_HELP}</Typography>
      <CarPhotoSlots
        values={slotValues}
        disabled={uploading}
        pickDisabledSlots={pickDisabledSlots}
        onPick={(slot, file) => void handleSlotPick(slot, file)}
        onRemove={(slot) => void handleSlotRemove(slot)}
      />
      <Typography variant="subtitle2" className="car-media-title">{strings.GALLERY_HEADING}</Typography>
      {extraImages.length === 0 && (
        <Typography variant="body2" className="car-media-empty">—</Typography>
      )}
      <div className="car-media-gallery">
        {extraImages.map((image) => (
          <div key={image} className="car-media-thumb">
            <img src={carImageUrls(env.CDN_CARS, image)?.src} srcSet={carImageUrls(env.CDN_CARS, image)?.srcSet} sizes="320px" alt={car.name} />
            <IconButton size="small" onClick={() => handleGalleryDelete(image)} className="car-media-thumb-delete">
              <DeleteIcon className="icon" />
            </IconButton>
          </div>
        ))}
      </div>
      <div className="car-media-upload">
        <IconButton size="small" onClick={handleGalleryUploadClick} disabled={uploading || galleryFull} title={commonStrings.UPLOAD_DOCUMENT}>
          <UploadIcon className="icon" />
        </IconButton>
        <span className="car-media-upload-label">{galleryFull ? strings.CAR_GALLERY_MAX : commonStrings.UPLOAD_DOCUMENT}</span>
      </div>
      <input id={galleryInputId} type="file" accept="image/*" hidden onChange={handleGalleryChange} />
      </>)}
      {section !== 'gallery' && (
        <CarPaperRows
          expiries={expiries || localExpiries}
          onExpiryChange={handleExpiryChange}
          amounts={amounts}
          onAmountChange={onAmountChange}
          gpsNextDue={gpsNextDue}
          onGpsNextDueChange={onGpsNextDueChange}
          documents={documents}
          paperRows={paperRows || car.paperRows || []}
          uploading={uploading}
          idPrefix={`upload-car-document-${car._id}`}
          onUpload={(kind, file, expiryDate) => void handleDocumentUpload(kind, file, expiryDate)}
          onView={handleDocumentView}
          onDelete={(doc) => void handleDocumentDelete(doc)}
          filesOnly={filesOnly}
        />
      )}
    </div>
  )
}

export default CarMedia
