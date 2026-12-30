import React, { useState } from 'react'
import { Button } from '@mui/material'
import {
  Share as ShareIcon,
  Link as LinkIcon,
} from '@mui/icons-material'
import { strings } from '@/lang/cars'
import * as helper from '@/utils/helper'
import { whatsappShareUrl } from '@/utils/routeMetaCore'

interface ShareCarProps {
  /** Car display name, used in the shared text. */
  carName: string
  /** Absolute shareable car-page URL. */
  url: string
  /** Optional price label (e.g. "300 MAD / jour") for the shared text. */
  priceLabel?: string
}

/**
 * R35 (gap-hunt #4): one-tap forward for one car - WhatsApp
 * share (the market's main channel), copy-link, and the native
 * share sheet where the browser offers one. The shared text
 * names the car and price; the link lands on the car page,
 * which sets the matching title/meta client-side (no SSR
 * preview claim - see routeMetaCore.ts).
 */
const ShareCar = ({ carName, url, priceLabel }: ShareCarProps) => {
  const [copied, setCopied] = useState(false)
  const text = [strings.SHARE_TEXT, carName, priceLabel].filter(Boolean).join(' — ')
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      helper.info(strings.LINK_COPIED)
    } catch {
      helper.error(null, url)
    }
  }

  const handleNativeShare = async () => {
    try {
      await navigator.share({ title: carName, text, url })
    } catch {
      // User dismissed the share sheet: nothing to report.
    }
  }

  return (
    <div className="share-car" role="group" aria-label={strings.SHARE_CAR}>
      {canNativeShare && (
        <Button type="button" variant="outlined" startIcon={<ShareIcon />} onClick={handleNativeShare}>
          {strings.SHARE_CAR}
        </Button>
      )}
      <Button
        type="button"
        variant="outlined"
        component="a"
        href={whatsappShareUrl(text, url)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {strings.SHARE_WHATSAPP}
      </Button>
      <Button type="button" variant="outlined" startIcon={<LinkIcon />} onClick={handleCopy} aria-live="polite">
        {copied ? strings.LINK_COPIED : strings.COPY_LINK}
      </Button>
    </div>
  )
}

export default ShareCar
