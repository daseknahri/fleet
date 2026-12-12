import { useEffect } from 'react'
import { useBlocker } from 'react-router-dom'
import { strings as commonStrings } from '@/lang/common'

// R15 (B4) + Wave D — warn before leaving a dirty big form.
// beforeunload covers reload / tab close / browser back out of the
// SPA; useBlocker (data router) covers in-app SPA navigation and
// back/forward within the app. Same-path changes (query-string
// updates such as URL filters) are never blocked.
const useDirtyFormWarning = (dirty: boolean) => {
  useEffect(() => {
    if (!dirty) {
      return undefined
    }
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      // Legacy browsers need returnValue set to show the prompt.
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname,
  )

  useEffect(() => {
    if (blocker.state === 'blocked') {
      if (window.confirm(commonStrings.UNSAVED_CHANGES)) {
        blocker.proceed()
      } else {
        blocker.reset()
      }
    }
  }, [blocker])
}

export default useDirtyFormWarning
