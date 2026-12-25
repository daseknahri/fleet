/* eslint-disable react-refresh/only-export-components */
import React, { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { UserContextType, useUserContext } from './UserContext'
import * as NotificationService from '@/services/NotificationService'
import * as UserService from '@/services/UserService'

// Create context
export interface NotificationContextType {
  notificationCount: number,
  setNotificationCount: React.Dispatch<React.SetStateAction<number>>
}

const NotificationContext = createContext<NotificationContextType | null>(null)

// Create a provider
interface NotificationProviderProps {
  children: ReactNode
  refreshKey?: number
}

export const NotificationProvider = ({ children, refreshKey }: NotificationProviderProps) => {
  const { userLoaded } = useUserContext() as UserContextType
  const [notificationCount, setNotificationCount] = useState(0)
  const value = useMemo(() => ({ notificationCount, setNotificationCount }), [notificationCount])

  // Console-network 25 Dec 2026: a brief API restart (deploy
  // cutover) used to surface here as an uncaught promise rejection
  // ("Network Error") because the counter fetch had no catch. The
  // badge is a background surface: keep the last known count, retry
  // silently with backoff (the axios layer already retried the GET
  // twice), and never reject into the effect. Bounded: after the
  // last retry the next refreshKey change or remount checks again.
  const mountedRef = useRef(true)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current)
        retryTimerRef.current = null
      }
    }
  }, [])

  const checkNotificationsRef = useRef<(attempt?: number) => Promise<void>>(async () => undefined)
  checkNotificationsRef.current = async (attempt = 0) => {
    const currentUser = UserService.getCurrentUser()

    if (!currentUser) {
      return
    }
    try {
      const notificationCounter = await NotificationService.getNotificationCounter(currentUser._id!)
      if (mountedRef.current) {
        setNotificationCount(notificationCounter.count)
      }
    } catch {
      if (mountedRef.current && attempt < 2) {
        retryTimerRef.current = setTimeout(
          () => {
 void checkNotificationsRef.current(attempt + 1)
},
          attempt === 0 ? 15000 : 45000,
        )
      }
    }
  }

  const checkNotifications = useCallback(async () => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
    await checkNotificationsRef.current()
  }, [])

  // Ref to track the previous refreshKey
  const prevRefreshKey = useRef(refreshKey)

  useEffect(() => {
    // Check if refreshKey has actually changed
    if (userLoaded && prevRefreshKey.current !== refreshKey) {
      void checkNotifications()
      prevRefreshKey.current = refreshKey // Update the ref to the current refreshKey
    }
  }, [userLoaded, refreshKey, checkNotifications])

  useEffect(() => {
    if (refreshKey === undefined) {
      void checkNotifications()
    }
  }, [refreshKey, checkNotifications])

  return (
    <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>
  )
}

// Create a custom hook to access context
export const useNotificationContext = () => useContext(NotificationContext)
