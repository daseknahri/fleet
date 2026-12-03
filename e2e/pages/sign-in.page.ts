// Shared sign-in page (frontend + admin apps share the same form shape:
// email + password inputs, a "Sign in" submit button).
import type { Page } from '@playwright/test'

export class SignInPage {
  constructor(private page: Page) {}

  async goto(baseUrl: string): Promise<void> {
    await this.page.goto(`${baseUrl}/sign-in`)
  }

  async signIn(email: string, password: string): Promise<void> {
    await this.page.locator('input[type="email"]').first().fill(email)
    await this.page.locator('input[type="password"]').first().fill(password)
    await this.page.getByRole('button', { name: /sign in/i }).click()
    await this.page.waitForURL((u) => !u.pathname.includes('sign-in'), { timeout: 30_000 })
  }
}
