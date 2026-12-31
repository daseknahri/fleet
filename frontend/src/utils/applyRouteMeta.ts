import { metaTagPlan } from '@/utils/routeMetaCore'
import type { RouteMeta } from '@/utils/routeMetaCore'

/**
 * R35 (gap-hunt #4): apply a RouteMeta plan to the live
 * document (client-side only - no SSR claim, see
 * routeMetaCore.ts). Creates a meta tag the static shell lacks
 * (e.g. og:url without a brand site URL at build time) and
 * updates the rest in place; canonical/hreflang stay owned by
 * App.tsx syncSeoLinks.
 */
export const applyRouteMeta = (meta: RouteMeta): void => {
  document.title = meta.title
  for (const entry of metaTagPlan(meta)) {
    let tag = document.head.querySelector(entry.selector)
    if (!tag) {
      tag = document.createElement('meta')
      tag.setAttribute(entry.attribute, entry.key)
      document.head.appendChild(tag)
    }
    tag.setAttribute('content', entry.content)
  }
}
