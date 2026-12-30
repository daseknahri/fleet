/**
 * R35 (gap-hunt #5b) - pure money formatting core for the admin.
 *
 * No imports on purpose (same shape as agencyDateCore): the backend
 * Jest suite imports this file directly to pin non-MAD formatting,
 * while utils/format.ts binds it to the signed-in user's locale and
 * the configured base currency (env.CURRENCY, build-time
 * VITE_BC_CURRENCY, written by provision from the same value as the
 * backend BC_BASE_CURRENCY).
 *
 * Before R35 several operator surfaces hardcoded the MAD literal
 * (Agents, trash warnings, agent snapshot), so a copy provisioned
 * with another base currency mislabelled money warnings. Every
 * amount now flows through here with the configured/record currency.
 */

// Arabic bidi isolate (U+2066..U+2069): number+currency+sign never
// reorder inside an Arabic sentence (currency-before-number bug).
export const formatMoneyAmount = (
  amount: number | undefined | null,
  currency: string,
  locale: string,
): string => (
  `\u2066${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount || 0)} ${currency}\u2069`
)
