/**
 * Section directory metadata: one entry per admin section, grouped like
 * the drawer navigation. Titles/descriptions live in
 * @/lang/section-help (fr/ar/en/es). Route aliases (create/update
 * screens) map to their parent section so the banner follows the user.
 */
export interface SectionInfo {
  key: string
  path: string
  group: 'operations' | 'finance' | 'fleet' | 'people' | 'system'
}

export const SECTIONS: SectionInfo[] = [
  { key: 'DASHBOARD', path: '/', group: 'operations' },
  { key: 'SCHEDULER', path: '/calendar', group: 'operations' },
  { key: 'BOOKINGS', path: '/bookings', group: 'operations' },
  { key: 'APPROVALS', path: '/approbations', group: 'operations' },
  { key: 'CANCEL_REQUESTS', path: '/cancel-requests', group: 'operations' },
  { key: 'AMEND_REQUESTS', path: '/amend-requests', group: 'operations' },
  { key: 'REPORTS', path: '/reports', group: 'operations' },
  { key: 'PAYMENTS', path: '/payments', group: 'finance' },
  { key: 'WHATSAPP', path: '/whatsapp-payments', group: 'finance' },
  { key: 'INVOICES', path: '/invoices', group: 'finance' },
  { key: 'CASH', path: '/caisse', group: 'finance' },
  { key: 'BANK', path: '/bank-details', group: 'finance' },
  { key: 'BILLING', path: '/billing', group: 'finance' },
  { key: 'CARS', path: '/cars', group: 'fleet' },
  { key: 'SUPPLIERS', path: '/suppliers', group: 'fleet' },
  { key: 'COUNTRIES', path: '/countries', group: 'fleet' },
  { key: 'LOCATIONS', path: '/locations', group: 'fleet' },
  { key: 'MAINTENANCE', path: '/maintenance', group: 'fleet' },
  { key: 'IMPORTS', path: '/imports', group: 'fleet' },
  { key: 'USERS', path: '/users', group: 'people' },
  { key: 'CLIENTS', path: '/clients', group: 'people' },
  { key: 'AGENTS', path: '/agents', group: 'people' },
  { key: 'TEAM', path: '/team', group: 'people' },
  { key: 'REMINDERS', path: '/reminders', group: 'people' },
  { key: 'NOTIFICATIONS', path: '/notifications', group: 'system' },
  { key: 'TRASH', path: '/trash', group: 'system' },
  { key: 'AUDIT', path: '/admin-access-log', group: 'system' },
  { key: 'SETTINGS', path: '/settings', group: 'system' },
  { key: 'PRICING', path: '/pricing', group: 'system' },
  { key: 'GO_LIVE', path: '/go-live', group: 'system' },
  { key: 'HELP', path: '/help', group: 'system' },
  { key: 'ABOUT', path: '/about', group: 'system' },
  { key: 'TOS', path: '/tos', group: 'system' },
  { key: 'CONTACT', path: '/contact', group: 'system' },
  { key: 'CHANGE_PASSWORD', path: '/change-password', group: 'system' },
]

export const SECTION_GROUPS: SectionInfo['group'][] = ['operations', 'finance', 'fleet', 'people', 'system']

const ROUTE_ALIASES: Record<string, string> = {
  '/dashboard': 'DASHBOARD',
  '/scheduler': 'SCHEDULER',
  '/create-booking': 'BOOKINGS',
  '/update-booking': 'BOOKINGS',
  '/car': 'CARS',
  '/create-car': 'CARS',
  '/update-car': 'CARS',
  '/supplier': 'SUPPLIERS',
  '/create-supplier': 'SUPPLIERS',
  '/update-supplier': 'SUPPLIERS',
  '/create-location': 'LOCATIONS',
  '/update-location': 'LOCATIONS',
  '/create-country': 'COUNTRIES',
  '/update-country': 'COUNTRIES',
  '/user': 'USERS',
  '/create-user': 'USERS',
  '/update-user': 'USERS',
}

export const sectionForPath = (pathname: string): SectionInfo | undefined => {
  const alias = ROUTE_ALIASES[pathname]
  if (alias) {
    return SECTIONS.find((section) => section.key === alias)
  }
  return SECTIONS.find((section) => section.path === pathname)
}
