import React from 'react'
import { Link } from 'react-router-dom'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/commercial'
import { strings as sectionStrings } from '@/lang/section-help'
import { SECTIONS, SECTION_GROUPS } from '@/components/sectionHelpData'
import { useAgencyPermissions, AgencyPermission } from '@/context/AgencyPermissionContext'
import { useUserContext, UserContextType } from '@/context/UserContext'
import * as helper from '@/utils/helper'

import '@/assets/css/commercial.css'

/**
 * Section descriptions directory (owner request 17 Dec 2026, moved
 * off the top of every page the same day): every admin section, what
 * it is for and how to handle it daily. Rendered in Settings
 * (parameters) and on the Help page; no banner above the interface.
 *
 * Help+simplify 21 Dec 2026: links are role-filtered with the same
 * logic as the drawer (Header.tsx) — a role must never be linked
 * into AccessDenied, and platform-only sections (suppliers, users,
 * admin access log, go-live internals) show only to platform admin /
 * agency owner as in the drawer.
 */
const SectionGuide = () => {
  const text = sectionStrings as unknown as Record<string, string>
  const agencyPermissions = useAgencyPermissions()
  const { user } = useUserContext() as UserContextType
  const isAdmin = helper.admin(user)
  const isOwner = user?.type === bookcarsTypes.UserType.Supplier
  const role = agencyPermissions?.role
  const can = (permission: (typeof AgencyPermission)[keyof typeof AgencyPermission]) => !!agencyPermissions?.loaded && agencyPermissions.can(permission)
  const visible = (key: string): boolean => {
    switch (key) {
      case 'SUPPLIERS':
      case 'USERS':
      case 'AUDIT':
        return isAdmin
      case 'GO_LIVE':
      case 'BILLING':
      case 'BANK':
        return isAdmin || isOwner || role === bookcarsTypes.AgencyRole.Manager || role === bookcarsTypes.AgencyRole.Accountant
      case 'TEAM':
        return isAdmin || isOwner || role === bookcarsTypes.AgencyRole.Manager
      case 'APPROVALS':
      case 'CANCEL_REQUESTS':
      case 'AMEND_REQUESTS':
        return can(AgencyPermission.ReadApprovals) || isAdmin || isOwner
      case 'PAYMENTS':
      case 'WHATSAPP':
        return can(AgencyPermission.ReadPayments)
      case 'CASH':
        return can(AgencyPermission.ReadCash)
      case 'INVOICES':
        return can(AgencyPermission.ReadInvoices)
      case 'REPORTS':
        return can(AgencyPermission.ReadReports)
      case 'CLIENTS':
        return can(AgencyPermission.ReadClients)
      case 'AGENTS':
        return can(AgencyPermission.ReadAgents)
      case 'REMINDERS':
        return can(AgencyPermission.ReadReminders)
      case 'MAINTENANCE':
        return can(AgencyPermission.ReadExpenses) || can(AgencyPermission.ReadFleet)
      case 'IMPORTS':
      case 'TRASH':
        return can(AgencyPermission.ManageFleet) || can(AgencyPermission.ManageClients) || can(AgencyPermission.ManageBookings)
      case 'BOOKINGS':
        return can(AgencyPermission.ReadBookings)
      case 'CARS':
      case 'LOCATIONS':
      case 'COUNTRIES':
        return can(AgencyPermission.ReadFleet) || can(AgencyPermission.ReadLocations)
      default:
        return true
    }
  }
  return (
    <>
      {SECTION_GROUPS.map((group) => {
        const sections = SECTIONS.filter((section) => section.group === group && visible(section.key))
        if (!sections.length) return null
        return (
          <section className="commercial-card" key={group}>
            <h3>{text[`GROUP_${group.toUpperCase()}`]}</h3>
            {sections.map((section) => (
              <div className="commercial-help-item" key={section.key} data-section-guide={section.key}>
                <div className="grow">
                  <strong>{text[`${section.key}_TITLE`]}</strong>
                  <p>{text[`${section.key}_DESC`]}</p>
                  <Link to={section.path} aria-label={`${strings.OPEN_PAGE}: ${text[`${section.key}_TITLE`]}`}>{strings.OPEN_PAGE}</Link>
                </div>
              </div>
            ))}
          </section>
        )
      })}
    </>
  )
}

export default SectionGuide
