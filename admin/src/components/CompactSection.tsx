import React, { useState } from 'react'
import { ExpandMore as ExpandMoreIcon } from '@mui/icons-material'

import '@/assets/css/compact-section.css'

interface Props {
  /** Stable id: session memory key + aria-controls target. */
  id: string,
  title: string,
  /** One-line state shown while collapsed (e.g. "None", "2 on",
   *  an amount) so a closed section still answers its question. */
  summary?: string,
  defaultOpen?: boolean,
  /** Active/required content must never hide: while true the
   *  section stays open whatever the remembered state says
   *  (a required field inside a closed section would also block
   *  submit with a non-focusable control). */
  forceOpen?: boolean,
  children: React.ReactNode,
}

/**
 * CompactSection (24 Dec 2026, reservation compact UI) — the one
 * collapsible block for rare reservation parts. Everyday fields
 * stay visible; rare sections (agent, delivery, options, signing,
 * breakdown/damage/no-show, franchise editing) start collapsed
 * with a summary line, expand in place, and remember the
 * operator's choice for the session. Children stay mounted while
 * closed (hidden), so form values and pending edits survive a
 * collapse. Header is a real 44px button: keyboard and phone
 * usable, aria-expanded always truthful.
 */
const CompactSection = ({ id, title, summary, defaultOpen, forceOpen, children }: Props) => {
  const [open, setOpen] = useState<boolean>(() => {
    try {
      const remembered = sessionStorage.getItem(`ga-compact:${id}`)
      return remembered === null ? !!defaultOpen : remembered === '1'
    } catch {
      return !!defaultOpen
    }
  })
  const expanded = !!forceOpen || open

  const toggle = () => {
    if (forceOpen) {
      return
    }
    const next = !open
    setOpen(next)
    try {
      sessionStorage.setItem(`ga-compact:${id}`, next ? '1' : '0')
    } catch {
      // Session memory is a convenience, never a blocker.
    }
  }

  return (
    <section className="compact-section" data-testid={`compact-${id}`}>
      <button
        type="button"
        className="compact-section__head"
        aria-expanded={expanded}
        aria-controls={`compact-${id}-body`}
        onClick={toggle}
      >
        <span className="compact-section__title">{title}</span>
        {summary && <span className="compact-section__summary">{summary}</span>}
        <ExpandMoreIcon
          className={`compact-section__chevron${expanded ? ' compact-section__chevron--open' : ''}`}
          aria-hidden="true"
        />
      </button>
      <div id={`compact-${id}-body`} className="compact-section__body" hidden={!expanded}>
        {children}
      </div>
    </section>
  )
}

export default CompactSection
