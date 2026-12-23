import React from 'react'
import { Link } from 'react-router-dom'
import { strings } from '@/lang/setup'
import { useSetupProgress } from '@/hooks/useSetupProgress'

import '@/assets/css/setup.css'

/**
 * Dashboard first-run banner (23 Dec 2026): small, shows x/9 and
 * links to /setup. It stays until all 9 steps are auto-detected
 * done — no dismiss/snooze, because a hidden unfinished setup is
 * how TEST data reaches real customers. Roles without a setup role
 * never see it and fire no requests (useSetupProgress gates both).
 * Any detection failure leaves steps unknown, not done, and the
 * banner still renders — it can never crash the dashboard.
 */
const SetupBanner = () => {
  const { progress, loading, eligible } = useSetupProgress()
  if (!eligible || loading || progress.complete) {
    return null
  }
  return (
    <div className="setup-banner" role="status">
      <div className="setup-banner-text">
        <strong>
          {strings.BANNER_TITLE
            .replace('{done}', String(progress.doneCount))
            .replace('{total}', String(progress.total))}
        </strong>
        <span>{strings.BANNER_BODY}</span>
      </div>
      <Link className="setup-banner-link" to="/setup">
        {strings.OPEN_SETUP}
      </Link>
    </div>
  )
}

export default SetupBanner
