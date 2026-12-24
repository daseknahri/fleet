/**
 * Phone QR upload error classification (24 Dec 2026 eye batch) - pure.
 *
 * A phone in a car park loses signal: that is NOT an invalid link.
 * No HTTP response (network down / timeout) means "offline, retry";
 * an HTTP 400 carries a server code naming the real problem
 * (invalid photo/video, upload limit, proof not required, or the
 * link itself invalid/expired/revoked).
 */

export type InspectErrorKind =
  | 'offline'
  | 'invalidLink'
  | 'invalidPhoto'
  | 'invalidVideo'
  | 'uploadLimit'
  | 'proofNotRequired'
  | 'failed'

export interface InspectErrorInfo {
  kind: InspectErrorKind
  status?: number
  code?: string
  /** Retrying the same file can succeed (offline / transient). */
  retryable: boolean
}

const CODE_KINDS: Record<string, InspectErrorKind> = {
  INSPECTION_LINK_INVALID: 'invalidLink',
  INVALID_PHOTO: 'invalidPhoto',
  INVALID_VIDEO: 'invalidVideo',
  UPLOAD_LIMIT: 'uploadLimit',
  PROOF_NOT_REQUIRED: 'proofNotRequired',
}

export const classifyInspectError = (error: unknown): InspectErrorInfo => {
  const err = error as {
    code?: string
    response?: { status?: number, data?: { message?: unknown } | string }
    request?: unknown
  } | null | undefined
  const status = err?.response?.status
  if (!status) {
    // No response at all: offline, DNS, timeout (ECONNABORTED /
    // ERR_NETWORK) - the link may be perfectly valid.
    return { kind: 'offline', code: err?.code, retryable: true }
  }
  const data = err?.response?.data
  const code = typeof data === 'string'
    ? data.trim()
    : typeof data?.message === 'string' ? data.message.trim() : ''
  const kind = CODE_KINDS[code]
  if (kind) {
    return { kind, status, code, retryable: false }
  }
  // 5xx / unknown: transient server trouble, same file may succeed.
  return { kind: 'failed', status, code: code || undefined, retryable: status >= 500 }
}
