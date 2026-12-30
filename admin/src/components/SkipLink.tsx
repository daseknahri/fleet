import React from 'react'
import { strings as commonStrings } from '@/lang/common'

/**
 * R35 (gap-hunt #2): skip-to-content link, the first tab stop
 * in the app shell (App.tsx renders it before the header).
 * Visually hidden until keyboard focus (common.css .skip-link,
 * focus-visible ring preserved); activating it moves focus to
 * the #main-content wrapper around the routed page, so a
 * keyboard/screen-reader user does not tab through the whole
 * header on every page.
 */
const SkipLink = () => (
  <a
    className="skip-link"
    href="#main-content"
    onClick={(event) => {
      const target = document.getElementById('main-content')
      if (target) {
        event.preventDefault()
        target.focus()
      }
    }}
  >
    {commonStrings.SKIP_TO_CONTENT}
  </a>
)

export default SkipLink
