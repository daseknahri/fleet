/**
 * E2E lane B (25 Dec 2026) — one classifier for errors that escape a
 * controller catch and reach the app-level handler. Before this, a
 * duplicate-key race (11000), an unsupported charset/encoding body
 * and a malformed percent-encoded URL all answered a generic 500:
 * a client fault reported as a server fault, with no usable signal
 * for the operator. Internals are never returned — only the status
 * and a coarse kind the handler maps to a fixed body.
 */
export type HttpErrorKind =
  | 'validation'
  | 'duplicate'
  | 'multer'
  | 'too-large'
  | 'parse-failed'
  | 'unsupported'
  | 'client'
  | 'server'

export const classifyHttpError = (err: unknown): { status: number, kind: HttpErrorKind } => {
  const e = (err || {}) as { name?: string, type?: string, code?: number | string, status?: number, statusCode?: number }
  if (e.name === 'ValidationError' || e.name === 'CastError') {
    return { status: 400, kind: 'validation' }
  }
  if (e.code === 11000 || e.code === 11001) {
    return { status: 409, kind: 'duplicate' }
  }
  if (e.name === 'MulterError') {
    return { status: e.code === 'LIMIT_FILE_SIZE' ? 413 : 400, kind: 'multer' }
  }
  if (e.type === 'entity.too.large') {
    return { status: 413, kind: 'too-large' }
  }
  if (e.type === 'entity.parse.failed') {
    return { status: 400, kind: 'parse-failed' }
  }
  if (e.type === 'charset.unsupported' || e.type === 'encoding.unsupported') {
    return { status: 415, kind: 'unsupported' }
  }
  // Express/body-parser client errors carry their own 4xx status
  // (e.g. URIError "Failed to decode param" is a 400).
  const status = typeof e.status === 'number' ? e.status : e.statusCode
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return { status, kind: 'client' }
  }
  if (e.name === 'URIError') {
    return { status: 400, kind: 'client' }
  }
  return { status: 500, kind: 'server' }
}

/**
 * Heavy 26 Dec 2026 (round b) - one catch-all answer for controllers.
 * Before this, 289 controller catches sent a blind 500 for client
 * faults too (Mongoose ValidationError/CastError from a bad field,
 * duplicate-key race), so the operator saw "server error" for his
 * own input and the frontend 400/409 branches never fired. The body
 * is the caller's unchanged localized ERROR text (never internals);
 * only the status is now truthful. A true fault stays 500.
 */
export const sendCaughtError = (
  res: { status: (status: number) => { send: (body: string) => unknown } },
  err: unknown,
  body: string,
) => {
  const { status } = classifyHttpError(err)
  res.status(status).send(body)
}
