import * as bookcarsTypes from ':bookcars-types'
import axiosInstance from './axiosInstance'

/** Guided QR inspection upload: token-only, no credentials, no other IDs. */

export const getSummary = (token: string): Promise<bookcarsTypes.InspectionUploadSummary> =>
  axiosInstance.get(`/api/inspect/${encodeURIComponent(token)}`).then((res) => res.data)

export const uploadMedia = (
  token: string,
  file: File,
  kind: 'photo' | 'video',
  slot?: bookcarsTypes.InspectionPhotoSlot,
  onProgress?: (percent: number) => void,
) => {
  const data = new FormData()
  data.append('file', file)
  data.append('kind', kind)
  if (slot) data.append('slot', slot)
  return axiosInstance.post(`/api/inspect/${encodeURIComponent(token)}/files`, data, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: (event) => {
      if (onProgress && event.total) onProgress(Math.round((event.loaded / event.total) * 100))
    },
  }).then((res) => res.data as { filename: string, slotsDone: bookcarsTypes.InspectionPhotoSlot[], videoCount: number })
}
