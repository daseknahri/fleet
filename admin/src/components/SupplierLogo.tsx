import React, { useEffect, useState } from 'react'
import env from '@/config/env.config'
import { avatarImageUrls } from '@/utils/publicImage'

import '@/assets/css/supplier-logo.css'

interface SupplierLogoProps {
  name?: string
  avatar?: string | null
  title?: string
  style?: React.CSSProperties
}

// Initials shown when a supplier has no logo (avatar is empty, e.g. a
// basics-only agency record) or the stored file is missing on the CDN.
// "STE ZHO LUXURY CARS SARL" -> "SZ". A single word gives its first
// two letters. No name gives a neutral placeholder.
const supplierInitials = (name?: string | null): string => {
  const words = (name || '').trim().split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word))
  if (words.length === 0) {
    return '?'
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase()
  }
  return `${words[0].charAt(0)}${words[1].charAt(0)}`.toUpperCase()
}

// Supplier logo with an initials fallback. A raw <img> with an empty
// avatar renders src="" (broken-image icon + alt text, seen on the
// Suppliers page for STE ZHO LUXURY CARS SARL whose avatar is ""),
// and a deleted CDN file renders the same broken state. Both now
// show clean initials instead; a real logo is unchanged.
const SupplierLogo = ({ name, avatar, title, style }: SupplierLogoProps) => {
  // R34 (gap-hunt #1): the avatar original is private; render its
  // bounded WebP derivative. A legacy row whose derivatives do not
  // exist yet (pre-backfill) falls back to the public original
  // once, then to initials.
  const urls = avatarImageUrls(env.CDN_USERS, avatar)
  const [stage, setStage] = useState(0)

  useEffect(() => {
    setStage(0)
  }, [avatar])

  const src = stage === 0 ? urls?.src : stage === 1 ? urls?.originalUrl : undefined

  if (!src) {
    return (
      <span
        className="supplier-logo-fallback"
        style={style}
        role="img"
        aria-label={name || undefined}
        title={title || name || undefined}
      >
        {supplierInitials(name)}
      </span>
    )
  }

  return (
    <img
      src={src}
      srcSet={stage === 0 ? urls?.srcSet : undefined}
      sizes="60px"
      alt={name || ''}
      title={title}
      style={style}
      onError={() => setStage((current) => (urls?.srcSet && current === 0 ? 1 : 2))}
    />
  )
}

export default SupplierLogo
