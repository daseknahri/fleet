// Histats audience measurement — public storefront only (22 Dec 2026).
//
// Decision: NOT installed in the admin panel
// (admin.gestionauto.ibnbatoutaweb.com). Admin is staff-only; tracking
// it would pollute the visitor stats with operator traffic and send
// staff page URLs to a third party for no marketing value. Counter
// 5069485 was created for the public site (gestionauto.ibnbatoutaweb.com).
//
// Gate: exact production hostname(s) only. Local dev, preview builds,
// staging and copy-per-client deployments on other domains never load
// the counter, so they cannot pollute this site's stats.
//
// R33 (gap-hunt #3): counter/hostnames/enabled are build env now
// (VITE_BC_HISTATS_ENABLED / _COUNTER_ID / _HOSTNAMES, resolved in
// config/analytics.ts — defaults reproduce this production counter).
// A client copy sets its OWN counter+hostnames or disables Histats
// in its provision pack; the privacy/cookie disclosure is generated
// from the same config, so it can never claim a counter that does
// not load (or hide one that does).
//
// The <noscript> pixel from the stock Histats snippet is intentionally
// omitted: it cannot be hostname-gated, and this SPA renders nothing
// without JavaScript, so it would only ever fire off-gate. The stock
// snippet counts the landing page load; SPA route changes are not
// counted. Revisit if per-route stats are ever needed.
//
// CSP: the storefront nginx CSP (frame-ancestors/base-uri/object-src
// only, no script-src/img-src/connect-src) already allows the Histats
// script and its beacons; no header change needed.

import env from '@/config/env.config'

const HISTATS_COUNTER_ID = env.ANALYTICS.histatsCounterId
const HISTATS_HOSTNAMES = env.ANALYTICS.histatsHostnames

declare global {
  interface Window {
    _Hasync?: unknown[][]
  }
}

let started = false

export const initHistats = () => {
  if (started || typeof window === 'undefined' || !env.ANALYTICS.histatsEnabled) {
    return
  }
  if (!HISTATS_HOSTNAMES.includes(window.location.hostname)) {
    return
  }
  // Duplicate-injection guard: an existing snippet copy (or a double
  // init) must never load the counter twice.
  if (window._Hasync || document.querySelector('script[data-histats]')) {
    started = true
    return
  }
  started = true

  const hasync: unknown[][] = []
  hasync.push(['Histats.start', `1,${HISTATS_COUNTER_ID},4,0,0,0,00010000`])
  hasync.push(['Histats.fasi', '1'])
  hasync.push(['Histats.track_hits', ''])
  window._Hasync = hasync

  const script = document.createElement('script')
  script.type = 'text/javascript'
  script.async = true
  // Stock snippet is protocol-relative (//s10.histats.com/...); pin
  // https so it can never downgrade or trip mixed-content rules.
  script.src = 'https://s10.histats.com/js15_as.js'
  script.dataset.histats = HISTATS_COUNTER_ID
  const parent = document.head || document.body
  parent.appendChild(script)
}
