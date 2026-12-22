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
// the counter, so they cannot pollute this site's stats. A future
// client copy must change HISTATS_COUNTER_ID and HISTATS_HOSTNAMES to
// its own counter/domain — this file is the one place to change.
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

const HISTATS_COUNTER_ID = '5069485'
const HISTATS_HOSTNAMES = [
  'gestionauto.ibnbatoutaweb.com',
  'www.gestionauto.ibnbatoutaweb.com',
]

declare global {
  interface Window {
    _Hasync?: unknown[][]
  }
}

let started = false

export const initHistats = () => {
  if (started || typeof window === 'undefined') {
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
