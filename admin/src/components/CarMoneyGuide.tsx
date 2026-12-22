import React from 'react'
import * as bookcarsTypes from ':bookcars-types'
import { strings } from '@/lang/create-car'

/**
 * Financing + deposit/franchise guide (22 Dec 2026, user request):
 * one compact collapsible per block, text follows the selected
 * financing type and matches what financingSchedule / the dashboard /
 * reminders / damage settlement actually do. Credit, Instalments and
 * Leasing share one tracking engine; Cash and no-type track nothing.
 */
const detailsStyle = { margin: '8px 0 0', fontSize: 13 } as const
const summaryStyle = { cursor: 'pointer', fontWeight: 600 } as const
const bodyStyle = { margin: '6px 0 0', lineHeight: 1.5 } as const

export const FinancingGuide = ({ type, incomplete }: { type?: string, incomplete?: boolean }) => {
  const text = type === bookcarsTypes.CarFinancingType.Cash
    ? strings.FINANCING_GUIDE_CASH
    : type === bookcarsTypes.CarFinancingType.Credit
      ? strings.FINANCING_GUIDE_CREDIT
      : type === bookcarsTypes.CarFinancingType.Instalments
        ? strings.FINANCING_GUIDE_INSTALMENTS
        : type === bookcarsTypes.CarFinancingType.Leasing
          ? strings.FINANCING_GUIDE_LEASING
          : strings.FINANCING_GUIDE_NONE
  return (
    <details style={detailsStyle} data-testid="financing-guide">
      <summary style={summaryStyle}>{strings.FINANCING_GUIDE_TITLE}</summary>
      <p style={bodyStyle}>{text}</p>
      {incomplete && <p style={{ ...bodyStyle, fontWeight: 600 }}>{strings.FINANCING_INCOMPLETE}</p>}
    </details>
  )
}

export const DepositFranchiseGuide = () => (
  <details style={detailsStyle} data-testid="deposit-franchise-guide">
    <summary style={summaryStyle}>{strings.DEPOSIT_FRANCHISE_GUIDE_TITLE}</summary>
    <p style={bodyStyle}>{strings.DEPOSIT_FRANCHISE_GUIDE}</p>
  </details>
)
