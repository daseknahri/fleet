import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Layout from '@/components/Layout'
import { strings } from '@/lang/commercial'
import { strings as sectionStrings } from '@/lang/section-help'
import { SECTIONS, SECTION_GROUPS } from '@/components/sectionHelpData'

import '@/assets/css/commercial.css'

const STORAGE_KEY = 'ga:first-run-checklist'

/**
 * Commercial P0 — admin help / first-run checklist. Manual ticks are
 * per-device (localStorage); the Go-live page carries the enforced,
 * server-checked gate.
 *
 * Section descriptions (17 Dec 2026): below the checklist, a directory
 * of every admin section — what it is for and how to handle it daily.
 * The same text shows as a dismissible banner on each page
 * (SectionHelp); hiding a banner never removes it from here.
 */
const Help = () => {
  const items = [
    { id: 'identity', title: strings.HELP_1_TITLE, body: strings.HELP_1_BODY, path: '/settings' },
    { id: 'fleet', title: strings.HELP_2_TITLE, body: strings.HELP_2_BODY, path: '/cars' },
    { id: 'team', title: strings.HELP_3_TITLE, body: strings.HELP_3_BODY, path: '/team' },
    { id: 'money', title: strings.HELP_4_TITLE, body: strings.HELP_4_BODY, path: '/bookings' },
    { id: 'smtp-backup', title: strings.HELP_5_TITLE, body: strings.HELP_5_BODY, path: '/go-live' },
    { id: 'preflight', title: strings.HELP_6_TITLE, body: strings.HELP_6_BODY, path: '/go-live' },
    { id: 'billing', title: strings.HELP_7_TITLE, body: strings.HELP_7_BODY, path: '/billing' },
  ]
  const [done, setDone] = useState<Record<string, boolean>>({})

  useEffect(() => {
    try {
      setDone(JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Record<string, boolean>)
    } catch {
      setDone({})
    }
  }, [])

  const toggle = (id: string, checked: boolean) => {
    const next = { ...done, [id]: checked }
    setDone(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Checklist still works for this session if storage is blocked.
    }
  }

  return (
    <Layout onLoad={() => {}} strict>
      <div className="commercial-page">
        <h1>{strings.HELP_TITLE}</h1>
        <p className="subtitle">{strings.HELP_SUBTITLE}</p>
        <section className="commercial-card">
          {items.map((item) => (
            <div className="commercial-help-item" key={item.id}>
              <input
                type="checkbox"
                checked={Boolean(done[item.id])}
                onChange={(e) => toggle(item.id, e.target.checked)}
                aria-label={item.title}
              />
              <div className="grow">
                <strong>{item.title}</strong>
                <p>{item.body}</p>
                <Link to={item.path}>{strings.OPEN_PAGE}</Link>
              </div>
            </div>
          ))}
        </section>
        <h2>{sectionStrings.GUIDE_TITLE}</h2>
        <p className="subtitle">{sectionStrings.GUIDE_SUBTITLE}</p>
        {SECTION_GROUPS.map((group) => {
          const text = sectionStrings as unknown as Record<string, string>
          return (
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
          )
        })}
      </div>
    </Layout>
  )
}

export default Help
