/**
 * Feature flags (28 Dec 2026). Default OFF; enabling is an explicit
 * env decision per deployment, never a code default flip.
 *
 * partnersSousLocation: partner agencies / sous-location / hors-flotte
 * mutual ledger. GATED on Electri/ZHO confirming the job is real
 * (MATRIX P1.14). While off: no routes, no nav, no model writes —
 * design only in docs/partners-sous-location-design-2026-12-28.md.
 */
export const featureFlags = {
  partnersSousLocation: process.env.GA_FEATURE_PARTNERS_SOUS_LOCATION === 'true',
} as const
