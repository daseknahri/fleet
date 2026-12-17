import React from 'react'
import { Link } from 'react-router-dom'
import { strings } from '@/lang/commercial'
import { strings as sectionStrings } from '@/lang/section-help'
import { SECTIONS, SECTION_GROUPS } from '@/components/sectionHelpData'

import '@/assets/css/commercial.css'

/**
 * Section descriptions directory (owner request 17 Dec 2026, moved
 * off the top of every page the same day): every admin section, what
 * it is for and how to handle it daily. Rendered in Settings
 * (parameters) and on the Help page; no banner above the interface.
 */
const SectionGuide = () => {
  const text = sectionStrings as unknown as Record<string, string>
  return (
    <>
      {SECTION_GROUPS.map((group) => (
        <section className="commercial-card" key={group}>
          <h3>{text[`GROUP_${group.toUpperCase()}`]}</h3>
          {SECTIONS.filter((section) => section.group === group).map((section) => (
            <div className="commercial-help-item" key={section.key} data-section-guide={section.key}>
              <div className="grow">
                <strong>{text[`${section.key}_TITLE`]}</strong>
                <p>{text[`${section.key}_DESC`]}</p>
                <Link to={section.path}>{strings.OPEN_PAGE}</Link>
              </div>
            </div>
          ))}
        </section>
      ))}
    </>
  )
}

export default SectionGuide
