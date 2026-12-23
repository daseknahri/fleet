const routes = {
  issue: '/api/contract-operations/:bookingId/inspection-upload-link',
  revoke: '/api/contract-operations/:bookingId/inspection-upload-link/revoke',
  pending: '/api/contract-operations/:bookingId/inspection-media',
  summary: '/api/inspect/:token',
  upload: '/api/inspect/:token/files',
}
export default routes
