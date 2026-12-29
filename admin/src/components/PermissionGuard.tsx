import React, { ReactNode } from 'react'
import { Box, CircularProgress } from '@mui/material'
import Layout from './Layout'
import AccessDenied from './AccessDenied'
import { useAgencyPermissions, AgencyPermissionName } from '@/context/AgencyPermissionContext'
import { useUserContext, UserContextType } from '@/context/UserContext'

interface PermissionGuardProps {
  permission: AgencyPermissionName
  children: ReactNode
}

/**
 * R19 (gap-hunt #6): route-level permission guard. A denied role
 * opening the page by direct URL used to mount the page, fire its
 * APIs, log 403s, and only then see the denied message. Here the
 * page component is not mounted at all until permissions land and
 * allow it - deny first, fetch never. Signed-out visitors still
 * reach the page so Layout strict runs its sign-out redirect.
 */
const PermissionGuard = ({ permission, children }: PermissionGuardProps) => {
  const agencyPermissions = useAgencyPermissions()
  const { user, userLoaded } = useUserContext() as UserContextType

  if (userLoaded && !user) {
    return <>{children}</>
  }
  if (!agencyPermissions?.loaded) {
    return (
      <Layout strict>
        <Box sx={{ p: 3 }}>
          <CircularProgress />
        </Box>
      </Layout>
    )
  }
  if (!agencyPermissions.can(permission)) {
    return (
      <Layout strict>
        <AccessDenied />
      </Layout>
    )
  }
  return <>{children}</>
}

export default PermissionGuard
