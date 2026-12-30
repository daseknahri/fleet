import React from 'react'
import { Link } from 'react-router-dom'
import Layout from '@/components/Layout'
import { strings } from '@/lang/setup'
import { useSetupProgress } from '@/hooks/useSetupProgress'
import {
  ESSENTIAL_STEP_IDS,
  FIRST_SUCCESS_STEP_IDS,
  LATER_STEP_IDS,
  SetupStep,
  SetupStepId,
} from '@/utils/setupProgress'

import '@/assets/css/setup.css'

/**
 * First-run setup (/setup). Lane B simplification (29 Dec 2026):
 * 3 essential steps first (location -> car -> WhatsApp/RIB, the
 * ready-to-receive set), fiscal/go-live/logins deferred under
 * "finish later", client/cash/first-contract under "first
 * success". Only the next step shows its full explanation; other
 * steps are one compact line, done steps have no door, and the
 * deferred groups stay collapsed until the next step lives there.
 * Auto-detected from real data (unknown never counts as done);
 * this page edits nothing. /go-live keeps the enforced gate.
 */
const STEP_LINKS: Record<SetupStepId, {
  title: string
  body: string
  example: string
  path: (supplierId: string | null, step?: SetupStep) => string
}> = {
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
    // No location yet: straight to the create form, not the empty
    // list. A language gap needs the existing row, so list then.
    path: (_supplierId, step) => (step?.missing.includes('LOCATION_LANG') ? '/locations' : '/create-location'),
  },
  cars: {
    title: strings.STEP4_TITLE, body: strings.STEP4_BODY, example: strings.STEP4_EXAMPLE,
    // Incomplete car: its edit screen. No car yet: create form
    // directly, not the empty list.
    path: (_supplierId, step) => (step?.carId ? `/update-car?cr=${step.carId}` : '/create-car'),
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
    path: () => '/create-booking',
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

/** Cap the missing list: first 4 fields + "+ N more" (full detail
 *  lives on the edit screen the step links to). */
const missingText = (missing: string[]): string => {
  const shown = missing.slice(0, 4).map(fieldLabel).join(', ')
  const rest = missing.length - 4
  return rest > 0
    ? `${shown} ${strings.MISSING_MORE.replace('{count}', String(rest))}`
    : shown
}

const Setup = () => {
  const { progress, loading, reloading, eligible, supplierId, reload } = useSetupProgress()
  const next = progress.nextStepId ? STEP_LINKS[progress.nextStepId] : null
  const nextStep = progress.steps.find((step) => step.id === progress.nextStepId)
  const byId = new Map(progress.steps.map((step) => [step.id, step]))

  const renderStep = (step: SetupStep) => {
    const info = STEP_LINKS[step.id]
    const isNext = progress.nextStepId === step.id
    return (
      <li
        key={step.id}
        className={`setup-step is-${step.status} ${isNext ? 'is-next' : 'is-compact'}`}
      >
        <span className="setup-step-mark" aria-hidden="true">
          {step.status === 'done' ? '\u2713' : step.status === 'unknown' ? '?' : '\u25cb'}
        </span>
        <div className="setup-step-body">
          <h2>{info.title}</h2>
          <span className={`setup-badge is-${step.status}`}>
            {step.status === 'done'
              ? strings.DONE
              : step.status === 'unknown' ? strings.UNKNOWN : strings.TODO}
          </span>
          {isNext && <p>{info.body}</p>}
          {isNext && (
            <p className="setup-example">
              <em>{strings.EXAMPLE_LABEL} :</em> {info.example}
            </p>
          )}
          {step.status === 'todo' && step.missing.length > 0 && (
            <p className="setup-missing">
              {strings.MISSING_LABEL} : {missingText(step.missing)}
            </p>
          )}
          {step.status === 'unknown' && isNext && (
            <p className="setup-unknown-hint">{strings.UNKNOWN_HINT}</p>
          )}
          {step.status !== 'done' && (
            <Link
              className={`setup-step-link ${isNext ? 'is-next' : ''}`}
              to={info.path(supplierId, step)}
              aria-label={`${strings.OPEN_PAGE} : ${info.title}`}
            >
              {strings.OPEN_PAGE}
            </Link>
          )}
        </div>
      </li>
    )
  }

  const renderGroup = (title: string, ids: SetupStepId[], collapsible: boolean) => {
    const steps = ids.map((id) => byId.get(id)).filter(Boolean) as SetupStep[]
    const list = (
      <ol className="setup-steps">
        {steps.map(renderStep)}
      </ol>
    )
    if (!collapsible) {
      return (
        <section className="setup-group" aria-label={title}>
          <h2 className="setup-group-title">{title}</h2>
          {list}
        </section>
      )
    }
    const open = steps.some((step) => step.id === progress.nextStepId)
    return (
      <details className="setup-group setup-group-details" {...(open ? { open: true } : {})}>
        <summary className="setup-group-title">{title}</summary>
        {list}
      </details>
    )
  }

  return (
    <Layout onLoad={() => {}} strict>
      <div className="setup-page">
        <h1>{strings.TITLE}</h1>
        <p className="setup-subtitle">{strings.SUBTITLE}</p>
        {loading ? (
          <div className="setup-progress" role="status" aria-busy="true">
            <strong>{strings.LOADING}</strong>
            <div className="setup-skeleton" aria-hidden="true">
              <span /><span /><span />
            </div>
          </div>
        ) : !eligible ? (
          <div className="setup-progress" role="status">
            <strong>{strings.NO_PERMISSION_TITLE}</strong>
            <span>{strings.NO_PERMISSION_BODY}</span>
          </div>
        ) : (
          <>
            <div
              className={`setup-progress ${progress.complete ? 'is-complete' : ''}`}
              role="status"
            >
              <strong>
                {progress.complete
                  ? strings.ALL_DONE
                  : strings.ESSENTIAL_PROGRESS
                    .replace('{done}', String(progress.essentialDoneCount))
                    .replace('{total}', String(progress.essentialTotal))}
              </strong>
              {!progress.complete && (
                <span>
                  {strings.PROGRESS
                    .replace('{done}', String(progress.doneCount))
                    .replace('{total}', String(progress.total))}
                </span>
              )}
              {!progress.complete && next && (
                <span>{strings.NEXT_STEP.replace('{step}', next.title)}</span>
              )}
              {!progress.complete && progress.readyToReceiveBookings && (
                <span>{strings.READY_TO_RECEIVE}</span>
              )}
              {progress.unknownCount > 0 && (
                <span>
                  {strings.UNKNOWN_COUNT.replace('{count}', String(progress.unknownCount))}
                </span>
              )}
              <div
                className="setup-progress-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={progress.essentialTotal}
                aria-valuenow={progress.essentialDoneCount}
                aria-label={strings.ESSENTIAL_PROGRESS
                  .replace('{done}', String(progress.essentialDoneCount))
                  .replace('{total}', String(progress.essentialTotal))}
              >
                <span style={{ width: `${(progress.essentialDoneCount / progress.essentialTotal) * 100}%` }} />
              </div>
              {!progress.complete && next && (
                <Link
                  className="setup-next-link"
                  to={next.path(supplierId, nextStep)}
                  aria-label={`${strings.OPEN_PAGE} : ${next.title}`}
                >
                  {strings.OPEN_PAGE} — {next.title}
                </Link>
              )}
              {progress.unknownCount > 0 && (
                <button
                  type="button"
                  className="setup-retry"
                  onClick={reload}
                  disabled={reloading}
                >
                  {reloading ? strings.LOADING : strings.RETRY}
                </button>
              )}
            </div>
            {renderGroup(strings.GROUP_NOW, ESSENTIAL_STEP_IDS, false)}
            {renderGroup(strings.GROUP_LATER, LATER_STEP_IDS, true)}
            {renderGroup(strings.GROUP_SUCCESS, FIRST_SUCCESS_STEP_IDS, true)}
            <p className="setup-note">{strings.AUTO_NOTE}</p>
          </>
        )}
      </div>
    </Layout>
  )
}

export default Setup
