import React, { ReactNode, useEffect, useRef, useState } from 'react'

import '@/assets/css/accordion.css'

interface AccordionProps {
  title?: string
  className?: string
  // Legacy name, kept for every existing caller: `collapse` means the
  // panel starts EXPANDED (panel-collapse = no max-height cap).
  // Falsy/absent = starts collapsed. Filter collapse 22 Dec 2026.
  collapse?: boolean
  offsetHeight?: number
  children: ReactNode
}

const Accordion = ({
  title,
  className,
  collapse,
  offsetHeight = 0,
  children
}: AccordionProps) => {
  const accordionRef = useRef<HTMLSpanElement>(null)
  const [expanded, setExpanded] = useState(!!collapse)

  const toggle = (header: HTMLElement) => {
    header.classList.toggle('accordion-active')
    const panel = header.nextElementSibling as HTMLDivElement
    const _collapse = panel.classList.contains('panel-collapse')

    if (panel.style.maxHeight || _collapse) {
      if (_collapse) {
        panel.classList.remove('panel-collapse')
        panel.classList.add('panel')
      }

      panel.style.maxHeight = ''
      setExpanded(false)
    } else {
      panel.style.maxHeight = `${panel.scrollHeight + offsetHeight}px`
      setExpanded(true)
    }
  }

  const handleAccordionClick = (e: React.MouseEvent<HTMLElement>) => {
    toggle(e.currentTarget)
  }

  const handleAccordionKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      toggle(e.currentTarget)
    }
  }

  useEffect(() => {
    if (collapse && accordionRef.current) {
      accordionRef.current.classList.add('accordion-active')
    }
  }, [collapse])

  // No mount effect pinning panel max-height to scrollHeight: an
  // expanded panel (panel-collapse) already takes its natural
  // height, and pinning it measured 0 while the panel was inside a
  // hidden filter container — the fields then stayed invisible
  // after the container was opened (22 Dec 2026).

  return (
    <div className={`${className ? `${className} ` : ''}accordion-container`}>
      <span
        ref={accordionRef}
        className="accordion"
        onClick={handleAccordionClick}
        onKeyDown={handleAccordionKeyDown}
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
      >
        {title}
      </span>
      <div className={collapse ? 'panel-collapse' : 'panel'}>{children}</div>
    </div>
  )
}

export default Accordion
