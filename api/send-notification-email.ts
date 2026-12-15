// Vercel serverless function — email delivery for admin notifications
// (Resend, free plan: 3,000 emails/month).
//
// POST /api/send-notification-email
//   Body: { recipients: [{ email, name? }], subject, text, html? }
//   Auth: Authorization: Bearer <Supabase access token> — required.
//     The token is verified against Supabase Auth, then the caller is
//     confirmed as an admin via the is_admin() RPC (the same check
//     the admin data layer builds on — see src/lib/adminData.ts).
//     Never sends email for an unauthenticated or non-admin caller.
//
// Reads ONLY from environment variables (set in Vercel, never in
// code or in the frontend .env):
//   RESEND_API_KEY (required — add it in Vercel from the Resend
//     dashboard; a sending-only key is enough, it only calls
//     POST /emails),
//   RESEND_FROM_EMAIL (required — an address on your own verified
//     sending domain in Resend; no default is shipped),
//   RESEND_FROM_NAME (optional, defaults to "Toggle Driver").
// The Supabase URL / anon key come from the Vercel env vars already
// set for the site (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).
//
// One Resend API call is made per recipient (one message each), so
// each recipient counts once against the Resend quota. At most 50
// recipients per call.
//
// Responses:
//   200 { sent, failed: [{ email, reason }] } — partial success is
//       reported, never hidden.
//   400 bad input, 401 bad/missing token, 403 non-admin,
//   405 wrong method,
//   503 { error: "not_configured" } when the Resend API key is
//       missing — the client treats this as "email isn't set up yet".
// API keys, secrets and raw provider error bodies are NEVER included
// in a response.

// Minimal shapes for the Vercel request/response objects — this file
// has no @vercel/node dependency, so the handler is typed against
// the methods it actually uses.
interface ApiRequest {
  method?: string
  body?: unknown
  headers: Record<string, string | string[] | undefined>
}

interface ApiResponse {
  status: (code: number) => ApiResponse
  json: (body: unknown) => void
}

// process.env is not typed here (no @types/node in this project),
// so env vars are read through globalThis instead.
function readEnv(name: string): string | undefined {
  const proc = (
    globalThis as unknown as {
      process?: { env?: Record<string, string | undefined> }
    }
  ).process
  const value = proc?.env?.[name]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const MAX_RECIPIENTS = 50
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RESEND_SEND_URL = 'https://api.resend.com/emails'
const DEFAULT_FROM_EMAIL = '' // env-only: set RESEND_FROM_EMAIL to an address on your verified sending domain

interface Recipient {
  email: string
  name?: string
}

interface SendRequest {
  recipients: Recipient[]
  subject: string
  text: string
  html?: string
}

interface FailedRecipient {
  email: string
  reason: string
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name.toLowerCase()]
  if (Array.isArray(value)) return value[0]
  return value
}

/** Parse the request body, which Vercel may hand over parsed or raw. */
function parseBody(body: unknown): unknown {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as unknown
    } catch {
      return null
    }
  }
  return body
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateInput(body: unknown): SendRequest | string {
  if (!isRecord(body)) return 'Send a JSON body with recipients, subject and text.'
  const recipientsRaw = body.recipients
  if (!Array.isArray(recipientsRaw) || recipientsRaw.length === 0) {
    return 'Add at least one recipient.'
  }
  if (recipientsRaw.length > MAX_RECIPIENTS) {
    return `Send to at most ${MAX_RECIPIENTS} recipients at a time.`
  }
  const recipients: Recipient[] = []
  for (const entry of recipientsRaw) {
    if (!isRecord(entry) || typeof entry.email !== 'string') {
      return 'Every recipient needs an email address.'
    }
    const email = entry.email.trim()
    if (!EMAIL_PATTERN.test(email)) {
      return `That email address does not look valid: ${email}`
    }
    const name =
      typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim()
        : undefined
    recipients.push(name ? { email, name } : { email })
  }
  const subject = typeof body.subject === 'string' ? body.subject.trim() : ''
  if (!subject) return 'Add an email subject.'
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text) return 'Add the email text.'
  const html =
    typeof body.html === 'string' && body.html.trim()
      ? body.html
      : undefined
  return html ? { recipients, subject, text, html } : { recipients, subject, text }
}

/**
 * Verify the caller's Supabase access token, then confirm they are an
 * admin. Returns 'ok', 'unauthorized' (bad/missing token) or
 * 'forbidden' (signed in, but not an admin). Fails closed: anything
 * unexpected is treated as not an admin.
 */
async function verifyAdmin(
  supabaseUrl: string,
  anonKey: string,
  token: string,
): Promise<'ok' | 'unauthorized' | 'forbidden'> {
  const authHeaders = {
    apikey: anonKey,
    Authorization: `Bearer ${token}`,
  }
  let userResponse: Response
  try {
    userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: authHeaders,
    })
  } catch {
    return 'unauthorized'
  }
  if (!userResponse.ok) return 'unauthorized'

  let adminResponse: Response
  try {
    adminResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/is_admin`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: '{}',
    })
  } catch {
    return 'forbidden'
  }
  if (!adminResponse.ok) return 'forbidden'
  let isAdmin: unknown
  try {
    isAdmin = (await adminResponse.json()) as unknown
  } catch {
    return 'forbidden'
  }
  return isAdmin === true ? 'ok' : 'forbidden'
}

/**
 * Turn a Resend failure into a plain message — never the raw body.
 * Resend errors look like { statusCode, name, message }. The message
 * is checked first because an unverified sender domain also comes
 * back as a 403 — and "check the API key" would be the wrong advice
 * for it. Resend only lets an unverified domain send test mail to
 * the account owner's own address.
 */
function resendErrorReason(status: number, payload: unknown): string {
  if (isRecord(payload)) {
    const message =
      typeof payload.message === 'string' ? payload.message : ''
    const lowered = message.toLowerCase()
    if (
      lowered.includes('domain') ||
      lowered.includes('verif') ||
      lowered.includes('testing emails')
    ) {
      return "The sender domain isn't verified in Resend yet."
    }
  }
  if (status === 401 || status === 403) {
    return 'Resend rejected the request — check the API key in Vercel.'
  }
  if (status === 429) {
    return 'Email limit reached. Try again later.'
  }
  return 'Resend could not send the email.'
}

async function sendOne(
  apiKey: string,
  from: string,
  recipient: Recipient,
  subject: string,
  text: string,
  html: string | undefined,
): Promise<{ ok: boolean; reason: string | null }> {
  const body: Record<string, unknown> = {
    from,
    to: [
      recipient.name
        ? `${recipient.name} <${recipient.email}>`
        : recipient.email,
    ],
    subject,
    text,
  }
  if (html) body.html = html
  let response: Response
  try {
    response = await fetch(RESEND_SEND_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    })
  } catch {
    return { ok: false, reason: 'Resend could not be reached.' }
  }
  if (!response.ok) {
    let payload: unknown = null
    try {
      payload = (await response.json()) as unknown
    } catch {
      payload = null
    }
    return { ok: false, reason: resendErrorReason(response.status, payload) }
  }
  // Resend answers 200 with { id } on success.
  return { ok: true, reason: null }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Use POST to send email.' })
  }

  // Resend config first: without an API key there is nothing to
  // send, and the client reports "email isn't set up yet" instead
  // of an error. The from address has a default (the domain being
  // verified in Resend), so only the key gates the 503.
  const apiKey = readEnv('RESEND_API_KEY')
  const fromEmail = readEnv('RESEND_FROM_EMAIL') ?? DEFAULT_FROM_EMAIL
  const fromName = readEnv('RESEND_FROM_NAME') ?? 'Toggle Driver'
  const from = `${fromName} <${fromEmail}>`
  if (!apiKey || !fromEmail) {
    return res.status(503).json({ error: 'not_configured' })
  }

  const validated = validateInput(parseBody(req.body))
  if (typeof validated === 'string') {
    return res.status(400).json({ error: validated })
  }

  // Auth: a Supabase access token is required, and the caller must
  // be an admin. No email is sent for anyone else.
  const authHeader = headerValue(req.headers, 'authorization')
  const token =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : ''
  if (!token) {
    return res.status(401).json({ error: 'Sign in again to send email.' })
  }
  const supabaseUrl =
    readEnv('VITE_SUPABASE_URL') ?? readEnv('SUPABASE_URL')
  const anonKey =
    readEnv('VITE_SUPABASE_ANON_KEY') ?? readEnv('SUPABASE_ANON_KEY')
  if (!supabaseUrl || !anonKey) {
    return res
      .status(503)
      .json({ error: 'Email could not be sent right now. Try again later.' })
  }
  const adminCheck = await verifyAdmin(supabaseUrl, anonKey, token)
  if (adminCheck === 'unauthorized') {
    return res.status(401).json({ error: 'Sign in again to send email.' })
  }
  if (adminCheck === 'forbidden') {
    return res
      .status(403)
      .json({ error: 'Only admins can send notification emails.' })
  }

  const { recipients, subject, text, html } = validated
  const results = await Promise.allSettled(
    recipients.map((recipient) =>
      sendOne(apiKey, from, recipient, subject, text, html),
    ),
  )
  let sent = 0
  const failed: FailedRecipient[] = []
  results.forEach((result, index) => {
    const recipient = recipients[index]
    if (result.status === 'fulfilled' && result.value.ok) {
      sent += 1
    } else {
      const reason =
        result.status === 'fulfilled'
          ? (result.value.reason ?? 'Resend could not send the email.')
          : 'Resend could not send the email.'
      failed.push({ email: recipient.email, reason })
    }
  })
  return res.status(200).json({ sent, failed })
}
