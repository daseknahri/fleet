import React from 'react'
import { Button } from '@mui/material'

import '@/assets/css/money-card.css'

/**
 * Lane C (29 Dec) — the one money-list card grammar, original GA code.
 * Shape learned from the Car-Pro map (transform record): every money
 * list is search + cards; every card is title + status chip, date,
 * label/value pairs in two columns, a linked-object strip, the money
 * answer big at the bottom, and ONE contained primary (Pay / Edit)
 * with icon actions beside it. No taxonomy (Paper/Credit/Recurrent/
 * Fixed, scope, direction) is ever a card element — the operator
 * reads what it is, when, how much, and the one next action.
 */
export type MoneyCardStatus = 'paid' | 'unpaid' | 'neutral'

export interface MoneyCardPair {
  label: string
  value: React.ReactNode
}

export interface MoneyCardProps {
  title: React.ReactNode
  statusLabel?: string
  status?: MoneyCardStatus
  date?: React.ReactNode
  pairs?: MoneyCardPair[]
  /** Linked object strip: vehicle / contract / client, one line. */
  linked?: React.ReactNode
  /** The money answer, already formatted. Rendered big. */
  money?: React.ReactNode
  moneyLabel?: string
  primaryLabel?: string
  onPrimary?: () => void
  primaryDisabled?: boolean
  /** Icon actions (edit / trash / more / WhatsApp) beside the primary. */
  actions?: React.ReactNode
  /** Secondary text action under the pairs (never a second primary). */
  secondary?: React.ReactNode
  children?: React.ReactNode
}

const MoneyCard = ({
  title,
  statusLabel,
  status = 'neutral',
  date,
  pairs = [],
  linked,
  money,
  moneyLabel,
  primaryLabel,
  onPrimary,
  primaryDisabled,
  actions,
  secondary,
  children,
}: MoneyCardProps) => (
  <article className="money-card">
    <div className="money-card__head">
      <strong className="money-card__title">{title}</strong>
      {statusLabel && (
        <span className={`money-card__chip money-card__chip--${status}`}>{statusLabel}</span>
      )}
    </div>
    {date && <div className="money-card__date">{date}</div>}
    {pairs.length > 0 && (
      <dl className="money-card__pairs">
        {pairs.map((pair) => (
          <div className="money-card__pair" key={pair.label}>
            <dt>{pair.label}</dt>
            <dd>{pair.value}</dd>
          </div>
        ))}
      </dl>
    )}
    {linked && <div className="money-card__linked">{linked}</div>}
    {children}
    {(money !== undefined || primaryLabel || actions) && (
      <div className="money-card__foot">
        <div className="money-card__money">
          {moneyLabel && <small>{moneyLabel}</small>}
          {money !== undefined && <strong>{money}</strong>}
        </div>
        <div className="money-card__actions">
          {actions}
          {primaryLabel && onPrimary && (
            <Button
              variant="contained"
              size="small"
              className="money-card__primary"
              disabled={primaryDisabled}
              onClick={onPrimary}
            >
              {primaryLabel}
            </Button>
          )}
        </div>
      </div>
    )}
    {secondary && <div className="money-card__secondary">{secondary}</div>}
  </article>
)

export default MoneyCard
