import React, { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { strings } from '@/lang/section-help'
import { sectionForPath } from '@/components/sectionHelpData'
import HelpIcon from '@/components/HelpIcon'

import '@/assets/css/commercial.css'

const STORAGE_KEY = 'ga:section-help-hidden'

const readHidden = (): string[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

/**
 * Section descriptions (owner request 17 Dec 2026): a short banner at
 * the top of every admin section saying what it is for and how to
 * handle it daily. Dismissible per section on this device; the full
 * directory always stays on the Help page. Silent on auth pages and
 * on Help itself.
 */
const SectionHelp = () => {
  const location = useLocation()
  const section = sectionForPath(location.pathname)
  const [hidden, setHidden] = useState<string[]>([])

  useEffect(() => {
    setHidden(readHidden())
  }, [location.pathname])

  if (!section || section.key === 'HELP' || hidden.includes(section.key)) {
    return null
  }

  const text = strings as unknown as Record<string, string>
  const title = text[`${section.key}_TITLE`]
  const desc = text[`${section.key}_DESC`]
  if (!title || !desc) {
    return null
  }

  const hide = () => {
    const next = [...new Set([...hidden, section.key])]
    setHidden(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Banner still hides for this session if storage is blocked.
    }
  }

  return (
    <div className="section-help" role="note" data-section-help={section.key}>
      <div className="section-help-text">
        <strong>
          {title}
          <HelpIcon text={desc} label={title} />
        </strong>
        <span>{desc}</span>
        {' '}
        <Link to="/help">{strings.OPEN_GUIDE}</Link>
      </div>
      <button type="button" className="section-help-hide" onClick={hide}>
        {strings.HIDE}
      </button>
    </div>
  )
}

export default SectionHelp
