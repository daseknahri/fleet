// Resolves the seeded ids the API legs need (supplier, driver, location,
// cars) — via the signed-in sessions + the real frontend search request,
// so no id is ever hard-coded and no new endpoint is assumed.
// The UI search is used once to capture the exact POST /api/frontend-cars
// request body the frontend sends (carType/gearbox filter values included);
// API searches reuse that body with overridden dates.
import type { Page } from '@playwright/test'
import { Api } from './api'
import { ADMIN_URL, FRONTEND_URL } from './test-data'
import { CustomerSearchPage } from '../pages/customer-search.page'
import { signedInUserId } from './session'

export interface ResolvedCar {
  _id: string
  name: string
  dailyPrice: number
  deposit: number
  supplier: string
}

export interface SeedContext {
  supplierId: string
  driverId: string
  locationId: string
  /** The exact /api/frontend-cars body the frontend sent (reuse + override dates). */
  searchBody: Record<string, unknown>
}

export async function resolveSeedContext(
  customerPage: Page,
  supplierPage: Page,
): Promise<SeedContext> {
  await supplierPage.goto(`${ADMIN_URL}/dashboard`)
  const supplierId = await signedInUserId(supplierPage, 'bc-be-user')
  await customerPage.goto(`${FRONTEND_URL}/`)
  const driverId = await signedInUserId(customerPage, 'bc-fe-user')

  const search = new CustomerSearchPage(customerPage)
  await search.goto()
  await search.pickLocation('pickup', 'San Francisco')
  const reqPromise = customerPage.waitForRequest((req) => req.url().includes('/api/frontend-cars'))
  await search.search()
  const req = await reqPromise
  const searchBody = req.postDataJSON() as Record<string, unknown>
  const locationId = new URL(customerPage.url()).searchParams.get('pickupLocationId') ?? ''
  if (!locationId) {
    throw new Error('resolveSeedContext: no pickupLocationId in the search URL')
  }
  return { supplierId, driverId, locationId, searchBody }
}

export async function findSeedCar(
  api: Api,
  searchBody: Record<string, unknown>,
  name: string,
  from: Date,
  to: Date,
): Promise<ResolvedCar> {
  const cars = await api.searchCars({ ...searchBody, from: from.toISOString(), to: to.toISOString() })
  const car = (cars as Array<Record<string, unknown>>).find((c) => c.name === name)
  if (!car) {
    throw new Error(`seed car ${name} not found in search results`)
  }
  return car as unknown as ResolvedCar
}
