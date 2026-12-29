import http from 'node:http'
import request from 'supertest'

// R23 (2026-12-29) - shared keep-alive request helper for backend tests.
//
// Why: plain supertest against the express app function creates a NEW
// ephemeral HTTP server per request (listen(0), close on response) and
// superagent defaults to `agent: false` (no connection pooling), so
// every request also burns a fresh client ephemeral port that then
// sits in TIME_WAIT. With 2,130 call sites across 138 suites, one
// shard's socket churn exhausted the Windows ephemeral budget
// (49152 + 16384) and financeF7 failed in R22 shard 3 with
// `connect ENOBUFS 127.0.0.1:65500` - a harness flake, not an
// assertion. R21 named this shared-agent rewrite as the next lever.
//
// Shape: ONE listening server per app identity (WeakMap-cached, so a
// suite that re-imports the app after resetModules - `newApp` - gets
// its own) plus ONE keep-alive http.Agent. Sequential requests reuse
// a single socket; concurrent requests pool up to maxSockets.
// Supertest sees an already-listening server, so it neither listens
// nor closes per request.
//
// Parity with the old plain call, deliberately:
// - NOT the supertest agent: no cookie jar, cookies are never
//   persisted between requests, exactly as before.
// - Same Test object chains (.set/.send/.expect/.attach/...), same
//   127.0.0.1 origin, same remote address for rate limiting.
// The only wire difference is `Connection: keep-alive` and socket
// reuse, which is the point.
//
// Teardown: setupTests' afterAll closes every live entry via the
// globalThis closer registered below (same pattern as the R21/R22
// mail transporter closer - never import this helper in setupTests,
// and suites never need their own close call). closeAppRequests is
// exported for the R23 pin test; after a close, the next appRequest
// for the same app transparently recreates server + agent.

type AppRequestClient = ReturnType<typeof request>

type Entry = {
  app: object
  server: http.Server
  agent: http.Agent
  client: AppRequestClient
  ownServer: boolean
  closed: boolean
}

const METHODS = ['get', 'head', 'post', 'put', 'delete', 'connect', 'options', 'trace', 'patch'] as const

const byApp = new WeakMap<object, Entry>()
const live = new Set<Entry>()

const closeEntry = async (entry: Entry): Promise<void> => {
  if (entry.closed) {
    return
  }
  entry.closed = true
  live.delete(entry)
  byApp.delete(entry.app)
  // Client sockets first: destroying the agent closes free and
  // in-use keep-alive sockets so the server can finish closing.
  entry.agent.destroy()
  if (!entry.ownServer) {
    return
  }
  await new Promise<void>((resolve) => {
    // Teardown must never hang a finished suite: if close stalls
    // (a socket the agent did not own), resolve anyway after 2 s;
    // --forceExit in the gate reaps the rest.
    const timer = setTimeout(resolve, 2000)
    timer.unref()
    entry.server.close(() => {
      clearTimeout(timer)
      resolve()
    })
    if (typeof entry.server.closeAllConnections === 'function') {
      entry.server.closeAllConnections()
    }
  })
}

export const closeAppRequests = async (): Promise<void> => {
  await Promise.all([...live].map((entry) => closeEntry(entry)))
}

// Registered at module load for setupTests teardown (see header).
;(globalThis as { __gaCloseAppRequests?: () => Promise<void> }).__gaCloseAppRequests = closeAppRequests

export const appRequest = (app: any): AppRequestClient => {
  if (!app || (typeof app !== 'function' && typeof app !== 'object')) {
    // String URL or similar: nothing to pool here, keep supertest
    // behaviour untouched. No current suite takes this path.
    const target = app
    return request(target)
  }

  const existing = byApp.get(app)
  if (existing && !existing.closed) {
    return existing.client
  }

  let server: http.Server
  let ownServer = true
  if (app instanceof http.Server) {
    server = app
    if (server.listening) {
      ownServer = false
    } else {
      server.listen(0)
    }
  } else {
    server = http.createServer(app)
    // Idle keep-alive sockets must outlive slow DB work between
    // requests in a suite: the 5 s server default would close a
    // pooled socket the agent then tries to reuse (reset race).
    server.keepAliveTimeout = 60000
    server.headersTimeout = 65000
    // listen(0) with NO host, like supertest itself: with an
    // explicit host, address() is still null synchronously and
    // supertest would call listen again on the first request.
    server.listen(0)
  }

  const agent = new http.Agent({
    keepAlive: true,
    keepAliveMsecs: 1000,
    // Bounded pooling: sequential suites reuse 1 socket, burst
    // suites pool instead of churning, and free sockets are capped
    // so a finished suite holds at most maxFreeSockets until the
    // setupTests teardown destroys the agent.
    maxSockets: 64,
    maxFreeSockets: 16,
    scheduling: 'lifo',
  })

  const base = request(server) as any
  const client: any = {}
  for (const method of METHODS) {
    client[method] = (url: string) => base[method](url).agent(agent)
  }
  client.del = client.delete

  const entry: Entry = {
    app,
    server,
    agent,
    client: client as AppRequestClient,
    ownServer,
    closed: false,
  }
  byApp.set(app, entry)
  live.add(entry)
  return entry.client
}
