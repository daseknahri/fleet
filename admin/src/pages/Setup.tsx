import React from 'react'
import { Link } from 'react-router-dom'
import Layout from '@/components/Layout'
import { strings } from '@/lang/setup'
import { useSetupProgress } from '@/hooks/useSetupProgress'
import { SetupStepId } from '@/utils/setupProgress'

import '@/assets/css/setup.css'

/**
 * First-run setup checklist (/setup, 23 Dec 2026).
 *
 * Nine steps in working order, auto-detected from real data by
 * useSetupProgress + computeSetupProgress (unknown never counts as
 * done). Each step deep-links to the existing screen where the work
 * happens; this page itself edits nothing. The /help page keeps the
 * section directory, /go-live keeps the enforced pre-flight gate.
 */
const STEP_LINKS: Record<SetupStepId, { title: string, body: string, example: string, path: (supplierId: string | null) => string }> = {
  profile: {
    title: strings.STEP1_TITLE, body: strings.STEP1_BODY, example: strings.STEP1_EXAMPLE,
    path: (supplierId) => (supplierId ? `/update-supplier?c=${supplierId}` : '/settings'),
  },
  'whatsapp-rib': {
    title: strings.STEP2_TITLE, body: strings.STEP2_BODY, example: strings.STEP2_EXAMPLE,
    path: (supplierId) => (supplierId ? `/update-supplier?c=${supplierId}` : '/bank-details'),
  },
  locations: {
    title: strings.STEP3_TITLE, body: strings.STEP3_BODY, example: strings.STEP3_EXAMPLE,
    path: () => '/locations',
  },
  cars: {
    title: strings.STEP4_TITLE, body: strings.STEP4_BODY, example: strings.STEP4_EXAMPLE,
    path: () => '/cars',
  },
  clients: {
    title: strings.STEP5_TITLE, body: strings.STEP5_BODY, example: strings.STEP5_EXAMPLE,
    path: () => '/clients',
  },
  logins: {
    title: strings.STEP6_TITLE, body: strings.STEP6_BODY, example: strings.STEP6_EXAMPLE,
    path: () => '/team',
  },
  cash: {
    title: strings.STEP7_TITLE, body: strings.STEP7_BODY, example: strings.STEP7_EXAMPLE,
    path: () => '/caisse',
  },
  'first-contract': {
    title: strings.STEP8_TITLE, body: strings.STEP8_BODY, example: strings.STEP8_EXAMPLE,
    path: () => '/bookings',
  },
  'go-live': {
    title: strings.STEP9_TITLE, body: strings.STEP9_BODY, example: strings.STEP9_EXAMPLE,
    path: () => '/go-live',
  },
}

const fieldLabel = (code: string): string => {
  const labels = strings as unknown as Record<string, string>
  return labels[`FIELD_${code}`] || code
}

const Setup = () => {
  const { progress, loading, supplierId } = useSetupProgress()
  const next = progress.nextStepId ? STEP_LINKS[progress.nextStepId] : null

  return (
    <Layout onLoad={() => {}} strict>
      <div className="setup-page">
        <h1>{strings.TITLE}</h1>
        <p className="setup-subtitle">{strings.SUBTITLE}</p>
        <div
          className={`setup-progress ${progress.complete ? 'is-complete' : ''}`}
          role="status"
        >
          <strong>
            {loading
              ? strings.LOADING
              : progress.complete
                ? strings.ALL_DONE
                : strings.PROGRESS
                  .replace('{done}', String(progress.doneCount))
                  .replace('{total}', String(progress.total))}
          </strong>
          {!loading && !progress.complete && next && (
            <span>{strings.NEXT_STEP.replace('{step}', next.title)}</span>
          )}
          <div
            className="setup-progress-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.doneCount}
            aria-label={strings.PROGRESS
              .replace('{done}', String(progress.doneCount))
              .replace('{total}', String(progress.total))}
          >
            <span style={{ width: `${(progress.doneCount / progress.total) * 100}%` }} />
          </div>
        </div>
        <ol className="setup-steps">
          {progress.steps.map((step) => {
            const info = STEP_LINKS[step.id]
            const isNext = progress.nextStepId === step.id
            return (
              <li
                key={step.id}
                className={`setup-step is-${step.status} ${isNext ? 'is-next' : ''}`}
              >
                <span className="setup-step-mark" aria-hidden="true">
                  {step.status === 'done' ? '✓' : step.status === 'unknown' ? '?' : '○'}
                </span>
                <div className="setup-step-body">
                  <strong>{info.title}</strong>
                  <span className={`setup-badge is-${step.status}`}>
                    {step.status === 'done'
                      ? strings.DONE
                      : step.status === 'unknown' ? strings.UNKNOWN : strings.TODO}
                  </span>
                  <p>{info.body}</p>
                  <p className="setup-example">
                    <em>{strings.EXAMPLE_LABEL} :</em> {info.example}
                  </p>
                  {step.status === 'todo' && step.missing.length > 0 && (
                    <p className="setup-missing">
                      {strings.MISSING_LABEL} : {step.missing.map(fieldLabel).join(', ')}
                    </p>
                  )}
                  <Link className="setup-step-link" to={info.path(supplierId)}>
                    {strings.OPEN_PAGE}
                  </Link>
                </div>
              </li>
            )
          })}
        </ol>
        <p className="setup-note">{strings.AUTO_NOTE}</p>
      </div>
    </Layout>
  )
}

export default Setup
