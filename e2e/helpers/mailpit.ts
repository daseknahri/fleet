// Mailpit (the Docker dev stack's mail catcher, localhost:1025 SMTP /
// 127.0.0.1:8025 API). The E2E backend sends all mail there. Mailpit is
// shared with other local runs, so every lookup filters by recipient
// (and subject where given) — never delete messages.
const MAILPIT_URL = process.env.E2E_MAILPIT_URL || 'http://127.0.0.1:8025'

export interface MailpitMessage {
  id: string
  subject: string
  to: Array<{ address: string }>
}

export async function mailpitMessagesTo(email: string): Promise<MailpitMessage[]> {
  const res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=100`)
  if (!res.ok) {
    throw new Error(`Mailpit lookup failed: ${res.status}`)
  }
  const body = (await res.json()) as { messages?: Array<Record<string, unknown>> }
  const messages = (body.messages ?? []) as Array<{
    ID: string
    Subject: string
    To?: Array<{ Address: string }>
  }>
  return messages
    .filter((m) => (m.To ?? []).some((t) => t.Address.toLowerCase() === email.toLowerCase()))
    .map((m) => ({ id: m.ID, subject: m.Subject, to: (m.To ?? []).map((t) => ({ address: t.Address })) }))
}

/** Polls Mailpit until a message to `email` with a matching subject appears. */
export async function waitForMailpitMessageTo(
  email: string,
  subjectPattern: RegExp,
  timeoutMs = 30_000,
  excludeIds: Set<string> = new Set(),
): Promise<MailpitMessage> {
  const started = Date.now()
  for (;;) {
    const found = (await mailpitMessagesTo(email)).find(
      (m) => !excludeIds.has(m.id) && subjectPattern.test(m.subject),
    )
    if (found) {
      return found
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`no Mailpit message to ${email} matching ${subjectPattern} within ${timeoutMs}ms`)
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
}
