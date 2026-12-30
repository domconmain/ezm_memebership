import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test, type TestContext } from 'node:test'
import Stripe from 'stripe'
import { createApp, extendPaidUntil, handleErrors, type AppOptions } from './app.ts'
import { openDb } from './db.ts'

const WEBHOOK_SECRET = 'whsec_test'

async function start(t: TestContext, overrides: Partial<AppOptions> = {}) {
  const db = openDb(':memory:')
  const app = createApp({
    db,
    adminPassword: 'secret',
    orgName: 'Test Club',
    publicUrl: 'http://localhost:5173',
    currency: 'usd',
    paymentMode: 'simulated',
    stripe: null,
    webhookSecret: '',
    ...overrides,
  })
  app.use(handleErrors)
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => {
    server.close()
    server.closeAllConnections()
    db.close()
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  let cookie = ''

  async function call(method: string, path: string, body?: unknown, signedIn = true) {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(signedIn ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const setCookie = res.headers.get('set-cookie')
    if (setCookie) cookie = setCookie.split(';')[0]
    const raw = await res.text()
    return { status: res.status, body: raw ? JSON.parse(raw) : null }
  }

  await call('POST', '/login', { password: 'secret' })
  return { call, base }
}

/** Stands in for Stripe's checkout API. Webhook signing uses the real library. */
function fakeStripe() {
  const sessions = new Map<string, { id: string; url: string; status: string; payment_status: string }>()
  const real = new Stripe('sk_test_fake')
  const stripe = {
    webhooks: real.webhooks,
    checkout: {
      sessions: {
        async create() {
          const id = `cs_${sessions.size + 1}`
          const session = { id, url: `https://stripe.test/${id}`, status: 'open', payment_status: 'unpaid' }
          sessions.set(id, session)
          return session
        },
        async retrieve(id: string) {
          return sessions.get(id)
        },
        async expire(id: string) {
          sessions.get(id)!.status = 'expired'
        },
      },
    },
  } as unknown as Stripe
  const pay = (id: string) => Object.assign(sessions.get(id)!, { status: 'complete', payment_status: 'paid' })
  return { stripe, sessions, pay, real }
}

const tokenOf = (link: { url: string }) => link.url.split('/').pop()!

test('extends from today, or from the time already paid for', () => {
  assert.equal(extendPaidUntil(null, 'month', '2026-03-10'), '2026-04-10')
  assert.equal(extendPaidUntil('2026-01-01', 'month', '2026-03-10'), '2026-04-10')
  assert.equal(extendPaidUntil('2026-05-20', 'year', '2026-03-10'), '2027-05-20')
  assert.equal(extendPaidUntil(null, 'month', '2026-01-31'), '2026-02-28')
  assert.equal(extendPaidUntil(null, 'year', '2028-02-29'), '2029-02-28')
  assert.equal(extendPaidUntil(null, 'month', '2026-12-31'), '2027-01-31')
  assert.equal(extendPaidUntil('lifetime', 'month', '2026-03-10'), 'lifetime')
})

test('admin routes need a session', async (t) => {
  const { call } = await start(t)
  for (const path of ['/members', '/plans', '/links', '/payments']) {
    assert.equal((await call('GET', path, undefined, false)).status, 401, path)
  }
  assert.equal((await call('POST', '/links', { planId: 1 }, false)).status, 401)
  assert.equal((await call('POST', '/login', { password: 'wrong' }, false)).status, 401)
})

test('a member link can be paid once and extends that member', async (t) => {
  const { call } = await start(t)
  const member = (await call('POST', '/members', { name: 'Ada', email: 'ada@example.com' })).body
  const link = (await call('POST', '/links', { planId: 1, memberId: member.id, amount: 1500 })).body
  const token = tokenOf(link)

  const page = (await call('GET', `/pay/${token}`, undefined, false)).body
  assert.deepEqual([page.memberName, page.amount, page.status], ['Ada', 1500, 'active'])

  assert.deepEqual((await call('POST', `/pay/${token}/checkout`, {}, false)).body, { paid: true })
  assert.equal((await call('POST', `/pay/${token}/checkout`, {}, false)).status, 409)

  const [updated] = (await call('GET', '/members')).body
  assert.ok(updated.paid_until > new Date().toISOString().slice(0, 10))
  const payments = (await call('GET', '/payments')).body
  assert.deepEqual([payments.length, payments[0].amount, payments[0].isTest], [1, 1500, 1])
})

test('a shared link signs up each payer and matches existing emails', async (t) => {
  const { call } = await start(t)
  const token = tokenOf((await call('POST', '/links', { planId: 1 })).body)
  assert.equal((await call('POST', `/pay/${token}/checkout`, { name: 'X', email: 'nope' }, false)).status, 400)
  for (const email of ['a@example.com', 'b@example.com', 'A@example.com']) {
    assert.equal((await call('POST', `/pay/${token}/checkout`, { name: 'Payer', email }, false)).status, 200)
  }
  assert.equal((await call('GET', '/members')).body.length, 2)
  const [link] = (await call('GET', '/links')).body
  assert.deepEqual([link.status, link.paidCount], ['active', 3])
})

test('editing a plan leaves the price of sent links alone', async (t) => {
  const { call } = await start(t)
  const token = tokenOf((await call('POST', '/links', { planId: 1 })).body)
  await call('PUT', '/plans/1', { name: 'Monthly', amount: 9900, period: 'month' })
  assert.equal((await call('GET', `/pay/${token}`)).body.amount, 2500)
})

test('payments stay closed when Stripe is missing on a real domain', async (t) => {
  const { call } = await start(t, { paymentMode: 'unconfigured' })
  const token = tokenOf((await call('POST', '/links', { planId: 1 })).body)
  const result = await call('POST', `/pay/${token}/checkout`, { name: 'A', email: 'a@example.com' }, false)
  assert.equal(result.status, 503)
  assert.equal((await call('GET', '/members')).body.length, 0)
})

test('Stripe: only a paid session counts, and it counts once', async (t) => {
  const { stripe, sessions, pay, real } = fakeStripe()
  const { call, base } = await start(t, { stripe, paymentMode: 'stripe-test', webhookSecret: WEBHOOK_SECRET })
  const member = (await call('POST', '/members', { name: 'Ada', email: 'ada@example.com' })).body
  const token = tokenOf((await call('POST', '/links', { planId: 1, memberId: member.id })).body)

  const [first, second] = await Promise.all([
    call('POST', `/pay/${token}/checkout`, {}, false),
    call('POST', `/pay/${token}/checkout`, {}, false),
  ])
  assert.equal(first.body.url, second.body.url)
  await call('POST', `/pay/${token}/checkout`, {}, false)
  assert.equal(sessions.size, 1)

  assert.deepEqual((await call('POST', `/pay/${token}/confirm`, { sessionId: 'cs_1' }, false)).body, { paid: false })
  assert.equal((await call('GET', '/payments')).body.length, 0)

  pay('cs_1')
  assert.deepEqual((await call('POST', `/pay/${token}/confirm`, { sessionId: 'cs_1' }, false)).body, { paid: true })
  const paidUntil = (await call('GET', '/members')).body[0].paid_until

  const payload = JSON.stringify({
    id: 'evt_1',
    object: 'event',
    type: 'checkout.session.completed',
    data: { object: sessions.get('cs_1') },
  })
  const webhook = (signature: string) =>
    fetch(`${base}/stripe/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': signature },
      body: payload,
    })
  assert.equal((await webhook('t=1,v1=bad')).status, 400)
  const signature = real.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET })
  assert.equal((await webhook(signature)).status, 200)
  assert.equal((await call('GET', '/members')).body[0].paid_until, paidUntil)
  assert.equal((await call('GET', '/payments')).body.length, 1)
})

test('Stripe: cancelling a link closes its open checkout', async (t) => {
  const { stripe, sessions } = fakeStripe()
  const { call } = await start(t, { stripe, paymentMode: 'stripe-test' })
  const link = (await call('POST', '/links', { planId: 1 })).body
  await call('POST', `/pay/${tokenOf(link)}/checkout`, { name: 'A', email: 'a@example.com' }, false)
  assert.equal((await call('POST', `/links/${link.id}/cancel`)).body.status, 'cancelled')
  assert.equal(sessions.get('cs_1')!.status, 'expired')
  assert.equal(
    (await call('POST', `/pay/${tokenOf(link)}/checkout`, { name: 'A', email: 'a@example.com' }, false)).status,
    409,
  )
})
