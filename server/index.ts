import { existsSync } from 'node:fs'
import { join } from 'node:path'
import express from 'express'
import Stripe from 'stripe'
import { createApp, handleErrors, type PaymentMode } from './app.ts'
import { openDb } from './db.ts'

const root = join(import.meta.dirname, '..')
const env = process.env

const adminPassword = env.ADMIN_PASSWORD ?? ''
if (!adminPassword) {
  console.error('ADMIN_PASSWORD is not set. Copy .env.example to .env and choose a password.')
  process.exit(1)
}

const publicUrl = (env.PUBLIC_URL || 'http://localhost:5180').replace(/\/+$/, '')
const isLocal = ['localhost', '127.0.0.1'].includes(new URL(publicUrl).hostname)
const stripeKey = env.STRIPE_SECRET_KEY ?? ''

// Simulated payments are only allowed locally. On a real domain they would hand out free memberships.
const paymentMode: PaymentMode = stripeKey
  ? /^(sk|rk)_test_/.test(stripeKey)
    ? 'stripe-test'
    : 'live'
  : isLocal
    ? 'simulated'
    : 'unconfigured'

const app = createApp({
  db: openDb(env.DATABASE_PATH || join(root, 'data', 'membership.db')),
  adminPassword,
  orgName: env.ORG_NAME || 'EZM Membership',
  publicUrl,
  currency: (env.CURRENCY || 'usd').toLowerCase(),
  paymentMode,
  stripe: stripeKey ? new Stripe(stripeKey) : null,
  webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
})

const dist = join(root, 'dist')
if (existsSync(dist)) {
  app.use(express.static(dist))
  app.get('/{*path}', (_req, res) => res.sendFile(join(dist, 'index.html')))
}
app.use(handleErrors)

const port = Number(env.PORT || 3001)
app.listen(port, isLocal ? '127.0.0.1' : '0.0.0.0', () => {
  console.log(`API on port ${port}, payments: ${paymentMode}`)
})
