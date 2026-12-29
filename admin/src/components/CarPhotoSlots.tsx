import React, { useRef } from 'react'
import { IconButton } from '@mui/material'
import {
  Upload as UploadIcon,
  Delete as DeleteIcon,
} from '@mui/icons-material'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/create-car'

import '@/assets/css/car-media.css'

/** 29 Dec 2026 (Car-Pro parity #5): the four labelled vehicle photo
 * slots, in the order an operator walks around the car. */
export const CAR_PHOTO_SLOTS: bookcarsTypes.CarPhotoSlot[] = [
  bookcarsTypes.CarPhotoSlot.Front,
  bookcarsTypes.CarPhotoSlot.Rear,
  bookcarsTypes.CarPhotoSlot.Left,
  bookcarsTypes.CarPhotoSlot.Right,
]

export const carPhotoSlotLabel = (slot: bookcarsTypes.CarPhotoSlot): string => {
  switch (slot) {
    case bookcarsTypes.CarPhotoSlot.Front:
      return strings.PHOTO_FRONT
    case bookcarsTypes.CarPhotoSlot.Rear:
      return strings.PHOTO_REAR
    case bookcarsTypes.CarPhotoSlot.Left:
      return strings.PHOTO_LEFT
    default:
      return strings.PHOTO_RIGHT
  }
}

interface CarPhotoSlotsProps {
  /** Resolved image URL per filled slot (CDN URL on UpdateCar,
   * object URL for a file staged on CreateCar). */
  values: Partial<Record<bookcarsTypes.CarPhotoSlot, string>>
  onPick: (slot: bookcarsTypes.CarPhotoSlot, file: File) => void
  onRemove: (slot: bookcarsTypes.CarPhotoSlot) => void
  disabled?: boolean
  /** Slots that cannot take a new photo right now (gallery full and
   * the slot is empty); replacing a filled slot stays possible. */
  pickDisabledSlots?: bookcarsTypes.CarPhotoSlot[]
}

/**
 * One labelled box per side of the car (Avant / Arrière / Gauche /
 * Droite). Empty box = tap to add that side's photo; filled box =
 * tap the photo to replace it, trash icon to remove it. Shared by
 * CreateCar (files staged, uploaded right after save) and UpdateCar
 * through CarMedia (uploads live), so both forms look the same.
 */
const CarPhotoSlots = ({ values, onPick, onRemove, disabled = false, pickDisabledSlots = [] }: CarPhotoSlotsProps) => {
  const inputsRef = useRef<Partial<Record<bookcarsTypes.CarPhotoSlot, HTMLInputElement | null>>>({})

  const handlePickClick = (slot: bookcarsTypes.CarPhotoSlot) => {
    const input = inputsRef.current[slot]
    if (!input) {
      return
    }
    input.value = ''
    input.click()
  }

  return (
    <div className="car-photo-slots">
      {CAR_PHOTO_SLOTS.map((slot) => {
        const label = carPhotoSlotLabel(slot)
        const url = values[slot]
        const pickDisabled = disabled || pickDisabledSlots.includes(slot)
        return (
          <div key={slot} className="car-photo-slot" data-photo-slot={slot}>
            <span className="car-photo-slot-label">{label}</span>
            {url ? (
              <div className="car-photo-slot-thumb">
                <button
                  type="button"
                  className="car-photo-slot-replace"
                  disabled={pickDisabled}
                  aria-label={`${strings.PHOTO_REPLACE} — ${label}`}
                  title={`${strings.PHOTO_REPLACE} — ${label}`}
                  onClick={() => handlePickClick(slot)}
                >
                  <img src={url} alt={label} />
                </button>
                <IconButton
                  size="small"
                  className="car-photo-slot-delete"
                  disabled={disabled}
                  aria-label={`${strings.PHOTO_REMOVE} — ${label}`}
                  title={`${strings.PHOTO_REMOVE} — ${label}`}
                  onClick={() => onRemove(slot)}
                >
                  <DeleteIcon className="icon" />
                </IconButton>
              </div>
            ) : (
              <button
                type="button"
                className="car-photo-slot-empty"
                disabled={pickDisabled}
                aria-label={`${strings.PHOTO_ADD} — ${label}`}
                onClick={() => handlePickClick(slot)}
              >
                <UploadIcon className="icon" />
                <span>{strings.PHOTO_ADD}</span>
              </button>
            )}
            <input
              ref={(el) => {
                inputsRef.current[slot] = el
              }}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) {
                  onPick(slot, file)
                }
              }}
            />
          </div>
        )
      })}
    </div>
  )
}

export default CarPhotoSlots
