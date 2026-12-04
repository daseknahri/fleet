// Test-data helpers: dates, unique references, seeded-data discovery.
// No credentials here — seed accounts live in e2e/setup/auth.setup.ts.
import type { APIRequestContext } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const API_URL = process.env.E2E_API_URL || 'http://localhost:4102'
export const FRONTEND_URL = process.env.E2E_FRONTEND_URL || 'http://localhost:3102'
export const ADMIN_URL = process.env.E2E_ADMIN_URL || 'http://localhost:3101'

/** The run's env file (mongo URI, server PIDs, seeded fixtures) — written by global-setup. */
export function readTestEnv(): Record<string, unknown> {
  const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.test-env.json')
  return JSON.parse(fs.readFileSync(envFile, 'utf8')) as Record<string, unknown>
}

/** The late-return fixture seeded by global-setup (spec d): { bookingId, carId }. */
export function lateReturnFixture(): { bookingId: string; carId: string } {
  const fixture = readTestEnv().lateReturn as { bookingId: string; carId: string } | undefined
  if (!fixture?.bookingId || !fixture?.carId) {
    throw new Error('lateReturn fixture missing from .test-env.json — global-setup did not seed it')
  }
  return fixture
}

/** A date range in the near future: pickup in `fromDays` days, `length` days long. */
export function futureRange(fromDays: number, length: number): { from: Date; to: Date } {
  const from = new Date()
  from.setDate(from.getDate() + fromDays)
  from.setHours(10, 0, 0, 0)
  const to = new Date(from)
  to.setDate(to.getDate() + length)
  return { from, to }
}

/** ISO date (yyyy-mm-dd) for API payloads. */
export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/** Admin date-picker format (fr locale): dd/MM/yyyy HH:mm. */
export function formatFr(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

let counter = 0
/** Unique suffix for names/emails created during a run. */
export function uniqueSuffix(): string {
  counter += 1
  return `e2e-${Date.now().toString(36)}-${counter}`
}

/** Minimal seeded-data discovery via the public API. */
export async function listLocations(request: APIRequestContext) {
  const res = await request.get(`${API_URL}/api/locations`)
  if (!res.ok()) {
    return []
  }
  const body = await res.json()
  return (Array.isArray(body) ? body : body.resultData || []) as Array<{ _id: string; name: string }>
}

export async function searchCars(
  request: APIRequestContext,
  payload: Record<string, unknown>,
  page = 0,
  size = 10,
) {
  const res = await request.post(`${API_URL}/api/frontend-cars/${page}/${size}`, { data: payload })
  if (!res.ok()) {
    throw new Error(`searchCars failed: ${res.status()} ${await res.text()}`)
  }
  const body = await res.json()
  // The endpoint returns [ { resultData: [...] } ] (one page object).
  if (Array.isArray(body)) {
    return (((body[0] as Record<string, unknown>)?.resultData ?? []) as Array<Record<string, unknown>>)
  }
  return ((body as Record<string, unknown>).resultData ?? []) as Array<Record<string, unknown>>
}
