import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { api, formatMoney, messageOf, PERIOD_LABEL, type PayPage as PayPageData } from '../api'
import { ErrorText, Field, Form, useAction, useConfig, useData } from '../ui'

const CLOSED_MESSAGE = {
  paid: ['Already paid', 'This membership payment has been received. There is nothing more to do.'],
  expired: ['This link has expired', 'Ask for a new payment link to continue.'],
  cancelled: ['This link was cancelled', 'Ask for a new payment link to continue.'],
}

export function PayPage() {
  const { token = '' } = useParams()
  const [params] = useSearchParams()
  const { orgName, currency, paymentMode } = useConfig()
  const { data: page, error: loadError } = useData<PayPageData>(`/pay/${encodeURIComponent(token)}`)
  const sessionId = params.get('session_id')
  const [result, setResult] = useState<'none' | 'checking' | 'paid' | 'processing'>(sessionId ? 'checking' : 'none')
  const [confirmError, setConfirmError] = useState('')

  useEffect(() => {
    if (!sessionId) return
    api<{ paid: boolean }>(`/pay/${encodeURIComponent(token)}/confirm`, 'POST', { sessionId }).then(
      ({ paid }) => setResult(paid ? 'paid' : 'processing'),
      (e) => {
        setConfirmError(messageOf(e))
        setResult('processing')
      },
    )
  }, [sessionId, token])

  let content
  if (loadError) {
    content = (
      <>
        <h1>We can’t open this link</h1>
        <p>{loadError}</p>
      </>
    )
  } else if (!page || result === 'checking') {
    content = <p role="status">{sessionId ? 'Checking your payment…' : 'Loading…'}</p>
  } else if (result === 'paid') {
    content = (
      <div role="status">
        <h1>Payment received</h1>
        <p>
          Thank you. Your {page.planName} membership is paid
          {page.period === 'lifetime' ? ' for life' : ` for ${PERIOD_LABEL[page.period]}`}.
        </p>
        {paymentMode !== 'live' && <p className="muted">This was a test. No money was taken.</p>}
      </div>
    )
  } else if (result === 'processing') {
    content = (
      <div role="status">
        <h1>Your payment is not confirmed yet</h1>
        <p>It may still be processing. Reload this page in a minute, and please don’t pay again.</p>
        <ErrorText>{confirmError}</ErrorText>
      </div>
    )
  } else if (page.status !== 'active') {
    const [title, message] = CLOSED_MESSAGE[page.status]
    content = (
      <>
        <h1>{title}</h1>
        <p>{message}</p>
      </>
    )
  } else {
    content = (
      <>
        <h1 className="price">{formatMoney(page.amount, currency)}</h1>
        <dl>
          {page.memberName && (
            <div>
              <dt>Member</dt>
              <dd>{page.memberName}</dd>
            </div>
          )}
          <div>
            <dt>Plan</dt>
            <dd>{page.planName}</dd>
          </div>
          <div>
            <dt>Covers</dt>
            <dd>{PERIOD_LABEL[page.period]}</dd>
          </div>
        </dl>
        {page.note && <p className="note">{page.note}</p>}
        <PayForm token={token} page={page} onPaid={() => setResult('paid')} />
      </>
    )
  }

  return (
    <main className="centered">
      <div className="panel pay">
        <p className="org">{orgName}</p>
        {content}
      </div>
    </main>
  )
}

function PayForm({ token, page, onPaid }: { token: string; page: PayPageData; onPaid: () => void }) {
  const { currency, paymentMode } = useConfig()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const { busy, error, run } = useAction()

  if (paymentMode === 'unconfigured') return <p>Online payment is not set up yet. Please check back soon.</p>

  const pay = () =>
    run(async () => {
      const result = await api<{ paid?: true; url?: string }>(`/pay/${encodeURIComponent(token)}/checkout`, 'POST', {
        name,
        email,
      })
      if (result.url) {
        window.location.assign(result.url)
        // Keep the button disabled while the browser leaves for Stripe.
        await new Promise((resolve) => setTimeout(resolve, 10_000))
      } else {
        onPaid()
      }
    })

  return (
    <Form submitLabel={`Pay ${formatMoney(page.amount, currency)}`} busy={busy} error={error} onSubmit={pay}>
      {page.memberName === null && (
        <>
          <Field label="Your name">
            <input required maxLength={200} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Email">
            <input
              type="email"
              required
              maxLength={200}
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
        </>
      )}
      <p className="muted">
        {paymentMode === 'simulated'
          ? 'Test mode: pressing Pay records a test payment. No money moves.'
          : 'You’ll enter your card details on Stripe’s secure page.'}
      </p>
    </Form>
  )
}
