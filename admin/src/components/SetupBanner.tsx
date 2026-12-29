import React from 'react'
import { Link } from 'react-router-dom'
import { strings } from '@/lang/setup'
import { useSetupProgress } from '@/hooks/useSetupProgress'
import { SetupStepId } from '@/utils/setupProgress'

import '@/assets/css/setup.css'

/**
 * Dashboard first-run banner (23 Dec 2026; lane B 29 Dec shows
 * essential x/3, not x/9): small, names
 * the next step and links to /setup. It stays until all 9 steps are
 * auto-detected done — no dismiss/snooze, because a hidden
 * unfinished setup is how TEST data reaches real customers. Only
 * roles that can finish the steps see it (bannerEligible: owner /
 * manager / admin / supplier — an accountant cannot read several
 * steps, so the banner could never clear for them). Unknown steps
 * are named as "to check", never presented as missing work. Any
 * detection failure leaves steps unknown, not done, and the banner
 * still renders — it can never crash the dashboard.
 */
const STEP_TITLES: Record<SetupStepId, string> = {
  profile: strings.STEP1_TITLE,
  'whatsapp-rib': strings.STEP2_TITLE,
  locations: strings.STEP3_TITLE,
  cars: strings.STEP4_TITLE,
  clients: strings.STEP5_TITLE,
  logins: strings.STEP6_TITLE,
  cash: strings.STEP7_TITLE,
  'first-contract': strings.STEP8_TITLE,
  'go-live': strings.STEP9_TITLE,
}

const SetupBanner = () => {
  const { progress, loading, bannerEligible } = useSetupProgress()
  if (!bannerEligible || loading || progress.complete) {
    return null
  }
  const nextTitle = progress.nextStepId ? STEP_TITLES[progress.nextStepId] : null
  return (
    <div className="setup-banner" role="status">
      <div className="setup-banner-text">
        <strong>
          {strings.BANNER_TITLE
            .replace('{done}', String(progress.essentialDoneCount))
            .replace('{total}', String(progress.essentialTotal))}
        </strong>
        <span>
          {progress.readyToReceiveBookings
            ? strings.READY_TO_RECEIVE
            : nextTitle
              ? strings.NEXT_STEP.replace('{step}', nextTitle)
              : strings.BANNER_BODY}
        </span>
        {progress.unknownCount > 0 && (
          <span>
            {strings.UNKNOWN_COUNT.replace('{count}', String(progress.unknownCount))}
          </span>
        )}
      </div>
      <Link className="setup-banner-link" to="/setup">
        {strings.OPEN_SETUP}
      </Link>
    </div>
  )
}

export default SetupBanner
