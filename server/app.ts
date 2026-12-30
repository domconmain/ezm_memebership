import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import express, { type NextFunction, type Request, type Response } from 'express'
import type Stripe from 'stripe'
import { transaction, type Db } from './db.ts'

export type PaymentMode = 'simulated' | 'stripe-test' | 'live' | 'unconfigured'

export interface AppOptions {
  db: Db
  adminPassword: string
  orgName: string
  publicUrl: string
  currency: string
  paymentMode: PaymentMode
  stripe: Stripe | null
  webhookSecret: string
}

type Period = 'month' | 'year' | 'lifetime'

interface LinkRow {
  id: number
  token: string
  member_id: number | null
  member_name: string | null
  member_email: string | null
  plan_name: string
  amount: number
  period: Period
  note: string
  cancelled: number
  expires_at: string | null
  created_at: string
  paid_count: number
}

interface PaymentRow {
  id: number
  link_id: number | null
  member_id: number | null
  payer_name: string
  payer_email: string
  plan_name: string
  period: Period
  amount: number
  status: 'pending' | 'paid'
  stripe_session_id: string | null
}

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const SESSION_COOKIE = 'ezm_session'
const SESSION_MS = 7 * 24 * 60 * 60 * 1000
const LOGIN_WINDOW_MS = 15 * 60 * 1000
const LOGIN_MAX_FAILURES = 10

const sha256 = (value: string) => createHash('sha256').update(value).digest()
const now = () => new Date().toISOString()

/** Adds one period, starting from today or from the end of the time already paid for. */
export function extendPaidUntil(current: string | null, period: Period, today: string): string {
  if (period === 'lifetime' || current === 'lifetime') return 'lifetime'
  const start = current && current > today ? current : today
  const [year, month, day] = start.split('-').map(Number)
  const targetMonth = month - 1 + (period === 'year' ? 12 : 1)
  // Day 0 of the following month is the last day of the target month, so Jan 31 + 1 month is Feb 28.
  const lastDay = new Date(Date.UTC(year, targetMonth + 1, 0)).getUTCDate()
  return new Date(Date.UTC(year, targetMonth, Math.min(day, lastDay))).toISOString().slice(0, 10)
}

function text(value: unknown, label: string, { max = 200, required = true } = {}): string {
  const result = typeof value === 'string' ? value.trim() : ''
  if (required && !result) throw new HttpError(400, `${label} is required.`)
  if (result.length > max) throw new HttpError(400, `${label} is too long.`)
  return result
}

function email(value: unknown): string {
  const result = text(value, 'Email')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) throw new HttpError(400, 'Enter a valid email address.')
  return result.toLowerCase()
}

function amount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 100 || value > 99_999_999) {
    throw new HttpError(400, 'Enter an amount of at least 1.00.')
  }
  return value
}

function period(value: unknown): Period {
  if (value === 'month' || value === 'year' || value === 'lifetime') return value
  throw new HttpError(400, 'Choose how long the membership lasts.')
}

function linkStatus(link: LinkRow): 'active' | 'paid' | 'expired' | 'cancelled' {
  if (link.member_id !== null && link.paid_count > 0) return 'paid'
  if (link.cancelled) return 'cancelled'
  if (link.expires_at && link.expires_at < now()) return 'expired'
  return 'active'
}

export function createApp(options: AppOptions) {
  const { db, stripe, publicUrl, currency, paymentMode } = options
  const app = express()
  app.disable('x-powered-by')

  // ---------- Payments ----------

  const LINK_SELECT = `
    SELECT links.*, members.name AS member_name, members.email AS member_email,
      (SELECT COUNT(*) FROM payments WHERE link_id = links.id AND status = 'paid') AS paid_count
    FROM links LEFT JOIN members ON members.id = links.member_id`

  const linkByToken = (token: string): LinkRow => {
    const link = db.prepare(`${LINK_SELECT} WHERE links.token = ?`).get(token) as LinkRow | undefined
    if (!link) throw new HttpError(404, 'This payment link does not exist.')
    return link
  }

  /** Records a payment as paid and extends the membership. Safe to call more than once. */
  function completePayment(paymentId: number) {
    transaction(db, () => {
      const { changes } = db
        .prepare("UPDATE payments SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'pending'")
        .run(now(), paymentId)
      if (Number(changes) === 0) return

      const payment = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId) as unknown as PaymentRow
      let memberId = payment.member_id
      if (memberId === null) {
        db.prepare('INSERT INTO members (name, email, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING').run(
          payment.payer_name,
          payment.payer_email,
          now(),
        )
        const member = db.prepare('SELECT id FROM members WHERE email = ?').get(payment.payer_email) as { id: number }
        memberId = member.id
        db.prepare('UPDATE payments SET member_id = ? WHERE id = ?').run(memberId, paymentId)
      }

      const { paid_until } = db.prepare('SELECT paid_until FROM members WHERE id = ?').get(memberId) as {
        paid_until: string | null
      }
      db.prepare('UPDATE members SET paid_until = ?, plan_name = ? WHERE id = ?').run(
        extendPaidUntil(paid_until, payment.period, now().slice(0, 10)),
        payment.plan_name,
        memberId,
      )
    })
  }

  function settleSession(session: Stripe.Checkout.Session): boolean {
    if (session.payment_status !== 'paid') return false
    const payment = db.prepare('SELECT id FROM payments WHERE stripe_session_id = ?').get(session.id) as
      | { id: number }
      | undefined
    if (!payment) return false
    completePayment(payment.id)
    return true
  }

  /** Closes any Stripe checkout pages still open for a link, so a cancelled link can't be paid. */
  async function closeOpenCheckouts(linkId: number) {
    if (!stripe) return
    const pending = db
      .prepare("SELECT * FROM payments WHERE link_id = ? AND status = 'pending' AND stripe_session_id IS NOT NULL")
      .all(linkId) as unknown as PaymentRow[]
    for (const payment of pending) {
      const session = await stripe.checkout.sessions.retrieve(payment.stripe_session_id!)
      if (session.status === 'open') await stripe.checkout.sessions.expire(session.id)
      else settleSession(session)
    }
  }

  type CheckoutResult = { paid: true } | { url: string }

  async function startCheckout(link: LinkRow, payer: { name: string; email: string }): Promise<CheckoutResult> {
    // A link for one member may only be paid once, so return to a checkout that is already open.
    if (stripe && link.member_id !== null) {
      const pending = db
        .prepare("SELECT * FROM payments WHERE link_id = ? AND status = 'pending' AND stripe_session_id IS NOT NULL")
        .all(link.id) as unknown as PaymentRow[]
      for (const payment of pending) {
        const session = await stripe.checkout.sessions.retrieve(payment.stripe_session_id!)
        if (session.status === 'open' && session.url) return { url: session.url }
        if (settleSession(session)) return { paid: true }
        if (session.status === 'complete') throw new HttpError(409, 'Your payment is still being processed.')
        db.prepare("DELETE FROM payments WHERE id = ? AND status = 'pending'").run(payment.id)
      }
    }

    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO payments (link_id, member_id, payer_name, payer_email, plan_name, period, amount, is_test, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        link.id,
        link.member_id,
        payer.name,
        payer.email,
        link.plan_name,
        link.period,
        link.amount,
        paymentMode === 'live' ? 0 : 1,
        now(),
      )
    const paymentId = Number(lastInsertRowid)

    if (!stripe) {
      completePayment(paymentId)
      return { paid: true }
    }

    try {
      const page = `${publicUrl}/pay/${link.token}`
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer_email: payer.email,
        client_reference_id: String(paymentId),
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency,
              unit_amount: link.amount,
              product_data: { name: `${options.orgName}: ${link.plan_name}` },
            },
          },
        ],
        success_url: `${page}?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: page,
      })
      db.prepare('UPDATE payments SET stripe_session_id = ? WHERE id = ?').run(session.id, paymentId)
      return { url: session.url! }
    } catch (error) {
      db.prepare('DELETE FROM payments WHERE id = ?').run(paymentId)
      console.error('Stripe checkout failed:', error)
      throw new HttpError(502, 'We could not start the payment. Please try again in a moment.')
    }
  }

  // Stripe signs the exact bytes it sent, so this route has to come before the JSON parser.
  app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), (req, res) => {
    if (!stripe || !options.webhookSecret) throw new HttpError(404, 'Webhooks are not set up.')
    let event: Stripe.Event
    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        req.headers['stripe-signature'] as string,
        options.webhookSecret,
      )
    } catch {
      throw new HttpError(400, 'Invalid signature.')
    }
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      settleSession(event.data.object)
    }
    res.json({ received: true })
  })

  app.use(express.json({ limit: '50kb' }))

  // ---------- Public ----------

  app.get('/api/config', (_req, res) => {
    res.json({ orgName: options.orgName, currency, paymentMode, publicUrl })
  })

  app.get('/api/pay/:token', (req, res) => {
    const link = linkByToken(req.params.token)
    res.json({
      memberName: link.member_name,
      planName: link.plan_name,
      amount: link.amount,
      period: link.period,
      note: link.note,
      status: linkStatus(link),
    })
  })

  const checkoutsInFlight = new Map<number, Promise<CheckoutResult>>()

  app.post('/api/pay/:token/checkout', async (req, res) => {
    const link = linkByToken(req.params.token)
    const status = linkStatus(link)
    if (status !== 'active') throw new HttpError(409, `This payment link is ${status}.`)
    if (paymentMode === 'unconfigured') throw new HttpError(503, 'Online payment is not set up yet.')

    if (link.member_id === null) {
      const payer = { name: text(req.body?.name, 'Name'), email: email(req.body?.email) }
      res.json(await startCheckout(link, payer))
      return
    }

    // A double click must not open two checkouts for the same member.
    let checkout = checkoutsInFlight.get(link.id)
    if (!checkout) {
      checkout = startCheckout(link, { name: link.member_name!, email: link.member_email! }).finally(() =>
        checkoutsInFlight.delete(link.id),
      )
      checkoutsInFlight.set(link.id, checkout)
    }
    res.json(await checkout)
  })

  // Called when Stripe sends the payer back. Stripe is asked directly, so the URL alone proves nothing.
  app.post('/api/pay/:token/confirm', async (req, res) => {
    const link = linkByToken(req.params.token)
    const sessionId = text(req.body?.sessionId, 'Session')
    const payment = db
      .prepare('SELECT * FROM payments WHERE link_id = ? AND stripe_session_id = ?')
      .get(link.id, sessionId) as PaymentRow | undefined
    if (!payment) throw new HttpError(404, 'Payment not found.')
    if (payment.status === 'paid') {
      res.json({ paid: true })
      return
    }
    if (!stripe) throw new HttpError(503, 'Online payment is not set up.')
    res.json({ paid: settleSession(await stripe.checkout.sessions.retrieve(sessionId)) })
  })

  // ---------- Admin sign-in ----------

  const loginFailures = new Map<string, { count: number; resetAt: number }>()

  const sessionToken = (req: Request) =>
    req.headers.cookie
      ?.split('; ')
      .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1)

  const isSignedIn = (req: Request) => {
    const token = sessionToken(req)
    if (!token) return false
    return !!db
      .prepare('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?')
      .get(sha256(token).toString('hex'), Date.now())
  }

  const cookieOptions = {
    httpOnly: true,
    sameSite: 'strict',
    secure: publicUrl.startsWith('https:'),
    path: '/',
  } as const

  app.get('/api/me', (req, res) => {
    res.json({ signedIn: isSignedIn(req) })
  })

  app.post('/api/login', (req, res) => {
    const key = req.ip ?? 'unknown'
    let failures = loginFailures.get(key)
    if (failures && failures.resetAt < Date.now()) {
      loginFailures.delete(key)
      failures = undefined
    }
    if (failures && failures.count >= LOGIN_MAX_FAILURES) {
      throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.')
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    if (!timingSafeEqual(sha256(password), sha256(options.adminPassword))) {
      loginFailures.set(key, {
        count: (failures?.count ?? 0) + 1,
        resetAt: failures?.resetAt ?? Date.now() + LOGIN_WINDOW_MS,
      })
      throw new HttpError(401, 'That password is not right.')
    }
    loginFailures.delete(key)
    const token = randomBytes(32).toString('base64url')
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now())
    db.prepare('INSERT INTO sessions (token_hash, expires_at) VALUES (?, ?)').run(
      sha256(token).toString('hex'),
      Date.now() + SESSION_MS,
    )
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_MS }).json({ signedIn: true })
  })

  app.post('/api/logout', (req, res) => {
    const token = sessionToken(req)
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token).toString('hex'))
    res.clearCookie(SESSION_COOKIE, cookieOptions).json({ signedIn: false })
  })

  // ---------- Admin: every /api route below this line needs a session ----------

  app.use('/api', (req, _res, next) => {
    next(isSignedIn(req) ? undefined : new HttpError(401, 'Please sign in.'))
  })

  app.get('/api/members', (_req, res) => {
    res.json(db.prepare('SELECT * FROM members ORDER BY name COLLATE NOCASE').all())
  })

  const saveMember = (body: Record<string, unknown> | undefined, id?: number) => {
    const values = [text(body?.name, 'Name'), email(body?.email), text(body?.phone, 'Phone', { max: 40, required: false })]
    try {
      return id === undefined
        ? db
            .prepare('INSERT INTO members (name, email, phone, created_at) VALUES (?, ?, ?, ?) RETURNING *')
            .get(...values, now())
        : db.prepare('UPDATE members SET name = ?, email = ?, phone = ? WHERE id = ? RETURNING *').get(...values, id)
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE')) {
        throw new HttpError(409, 'A member with that email already exists.')
      }
      throw error
    }
  }

  app.post('/api/members', (req, res) => {
    res.status(201).json(saveMember(req.body))
  })

  app.put('/api/members/:id', (req, res) => {
    const member = saveMember(req.body, Number(req.params.id))
    if (!member) throw new HttpError(404, 'Member not found.')
    res.json(member)
  })

  app.delete('/api/members/:id', async (req, res) => {
    const id = Number(req.params.id)
    const links = db.prepare('SELECT id FROM links WHERE member_id = ?').all(id) as { id: number }[]
    for (const link of links) await closeOpenCheckouts(link.id)
    db.prepare('DELETE FROM members WHERE id = ?').run(id)
    res.status(204).end()
  })

  app.get('/api/plans', (_req, res) => {
    res.json(db.prepare('SELECT id, name, amount, period FROM plans WHERE archived = 0 ORDER BY amount').all())
  })

  app.post('/api/plans', (req, res) => {
    const plan = db
      .prepare('INSERT INTO plans (name, amount, period) VALUES (?, ?, ?) RETURNING id, name, amount, period')
      .get(text(req.body?.name, 'Name', { max: 80 }), amount(req.body?.amount), period(req.body?.period))
    res.status(201).json(plan)
  })

  app.put('/api/plans/:id', (req, res) => {
    const plan = db
      .prepare('UPDATE plans SET name = ?, amount = ?, period = ? WHERE id = ? AND archived = 0 RETURNING id, name, amount, period')
      .get(
        text(req.body?.name, 'Name', { max: 80 }),
        amount(req.body?.amount),
        period(req.body?.period),
        Number(req.params.id),
      )
    if (!plan) throw new HttpError(404, 'Plan not found.')
    res.json(plan)
  })

  app.delete('/api/plans/:id', (req, res) => {
    db.prepare('UPDATE plans SET archived = 1 WHERE id = ?').run(Number(req.params.id))
    res.status(204).end()
  })

  const presentLink = (link: LinkRow) => ({
    id: link.id,
    url: `${publicUrl}/pay/${link.token}`,
    memberName: link.member_name,
    memberEmail: link.member_email,
    planName: link.plan_name,
    amount: link.amount,
    period: link.period,
    note: link.note,
    status: linkStatus(link),
    paidCount: link.paid_count,
    expiresAt: link.expires_at,
    createdAt: link.created_at,
  })

  app.get('/api/links', (_req, res) => {
    const links = db.prepare(`${LINK_SELECT} ORDER BY links.id DESC`).all() as unknown as LinkRow[]
    res.json(links.map(presentLink))
  })

  app.post('/api/links', (req, res) => {
    const plan = db.prepare('SELECT * FROM plans WHERE id = ? AND archived = 0').get(Number(req.body?.planId)) as
      | { name: string; amount: number; period: Period }
      | undefined
    if (!plan) throw new HttpError(400, 'Choose a plan.')

    const memberId = req.body?.memberId == null ? null : Number(req.body.memberId)
    if (memberId !== null && !db.prepare('SELECT 1 FROM members WHERE id = ?').get(memberId)) {
      throw new HttpError(400, 'That member no longer exists.')
    }

    const days = req.body?.expiresInDays ?? null
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) {
      throw new HttpError(400, 'Choose when the link expires.')
    }

    const token = randomBytes(16).toString('base64url')
    db.prepare(
      `INSERT INTO links (token, member_id, plan_name, amount, period, note, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      token,
      memberId,
      plan.name,
      req.body?.amount == null ? plan.amount : amount(req.body.amount),
      plan.period,
      text(req.body?.note, 'Note', { max: 500, required: false }),
      days === null ? null : new Date(Date.now() + days * 86_400_000).toISOString(),
      now(),
    )
    res.status(201).json(presentLink(linkByToken(token)))
  })

  app.post('/api/links/:id/cancel', async (req, res) => {
    const id = Number(req.params.id)
    db.prepare('UPDATE links SET cancelled = 1 WHERE id = ?').run(id)
    await closeOpenCheckouts(id)
    const link = db.prepare(`${LINK_SELECT} WHERE links.id = ?`).get(id) as LinkRow | undefined
    if (!link) throw new HttpError(404, 'Link not found.')
    res.json(presentLink(link))
  })

  app.get('/api/payments', (_req, res) => {
    res.json(
      db
        .prepare(
          `SELECT id, payer_name AS payerName, payer_email AS payerEmail, plan_name AS planName, amount,
             is_test AS isTest, paid_at AS paidAt
           FROM payments WHERE status = 'paid' ORDER BY paid_at DESC, id DESC`,
        )
        .all(),
    )
  })

  app.use('/api', () => {
    throw new HttpError(404, 'Not found.')
  })

  return app
}

/** Added last, after any static file routes. */
export function handleErrors(error: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(error)
  if (error instanceof HttpError) return void res.status(error.status).json({ error: error.message })
  const status = (error as { status?: number }).status
  if (status && status >= 400 && status < 500) return void res.status(status).json({ error: 'Invalid request.' })
  console.error(error)
  res.status(500).json({ error: 'Something went wrong. Please try again.' })
}
