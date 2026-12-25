import React, { useEffect, useState } from 'react'
import { toast } from 'react-toastify'
import { strings } from '@/lang/offline'

// Fullproc-D 2026-12-25 - storefront twin of the admin OfflineBanner:
// visible while offline; the axios instance blocks mutations and
// dispatches 'ga:offline-mutation-blocked' for the localized toast.
const OfflineBanner = () => {
  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true))

  useEffect(() => {
    const onOffline = () => setOnline(false)
    const onOnline = () => {
      setOnline(true)
      toast.info(strings.OFFLINE_BACK_ONLINE)
    }
    const onBlockedMutation = () => {
      toast.error(strings.OFFLINE_MUTATION_BLOCKED)
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    window.addEventListener('ga:offline-mutation-blocked', onBlockedMutation)
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('ga:offline-mutation-blocked', onBlockedMutation)
    }
  }, [])

  if (online) {
    return null
  }

  return (
    <div
      role="alert"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 2000,
        backgroundColor: '#1a1a1a',
        color: '#fff',
        textAlign: 'center',
        padding: '8px 16px',
        fontSize: 14,
      }}
    >
      {strings.OFFLINE_BANNER}
    </div>
  )
}

export default OfflineBanner