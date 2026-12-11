import { useEffect } from 'react'

// R15 (B4) — warn before leaving a dirty big form (browser back /
// reload / tab close). SPA in-app navigation is not blocked: the
// router has no blocker wired, and a half-block is worse than none.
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
}

export default useDirtyFormWarning
