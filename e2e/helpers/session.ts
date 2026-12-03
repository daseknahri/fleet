// Signed-in user identity, read from the apps' localStorage.
// The auth.setup storage states restore localStorage on their origin,
// so call this after navigating to the matching app (admin -> bc-be-user,
// frontend -> bc-fe-user). The user object carries the _id the API
// payloads need (supplier, driver).
import type { Page } from '@playwright/test'

export async function signedInUserId(page: Page, key: 'bc-be-user' | 'bc-fe-user'): Promise<string> {
  // The apps sometimes do a client-side redirect/reload right after the
  // first load, which destroys the execution context mid-evaluate.
  // Retry a few times instead of failing the whole test on the race.
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const id = await page.evaluate((k) => {
        const raw = localStorage.getItem(k)
        if (!raw) {
          return ''
        }
        try {
          return (JSON.parse(raw)._id as string) || ''
        } catch {
          return ''
        }
      }, key)
      if (!id) {
        throw new Error(`no signed-in user id in localStorage[${key}] — navigate to the app first`)
      }
      return id
    } catch (err) {
      lastError = err
      await page.waitForTimeout(500)
    }
  }
  throw lastError
}
