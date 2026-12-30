import { useState } from 'react'
import { useSearchParams } from 'react-router'
import {
  api,
  formatDate,
  formatMoney,
  parseMoney,
  PERIOD_LABEL,
  type Member,
  type PaymentLink,
  type Plan,
} from '../api'
import { CopyButton, Dialog, Empty, ErrorText, Field, Form, PageHeader, useAction, useConfig, useData } from '../ui'

const STATUS_LABEL = { active: 'Awaiting payment', paid: 'Paid', expired: 'Expired', cancelled: 'Cancelled' }

function statusText(link: PaymentLink) {
  if (link.memberName !== null) return STATUS_LABEL[link.status]
  const paid = `${link.paidCount} paid`
  return link.status === 'active' ? `Open, ${paid}` : `${STATUS_LABEL[link.status]}, ${paid}`
}

export function LinksPage() {
  const { currency } = useConfig()
  const links = useData<PaymentLink[]>('/links')
  const plans = useData<Plan[]>('/plans')
  const members = useData<Member[]>('/members')
  const cancel = useAction()

  // The Members page opens this form for one person through ?member=<id>.
  const [params, setParams] = useSearchParams()
  const [creating, setCreating] = useState(params.has('member'))
  const [created, setCreated] = useState<PaymentLink | null>(null)

  const closeForm = () => {
    setCreating(false)
    setParams({}, { replace: true })
  }

  const cancelLink = (link: PaymentLink) => {
    if (!confirm(`Cancel the ${link.planName} link for ${link.memberName ?? 'anyone'}? It can no longer be paid.`)) return
    void cancel.run(async () => {
      await api(`/links/${link.id}/cancel`, 'POST')
      await links.reload()
    })
  }

  return (
    <>
      <PageHeader title="Payment links">
        <button type="button" className="primary" onClick={() => setCreating(true)}>
          New payment link
        </button>
      </PageHeader>
      <ErrorText>{links.error || plans.error || members.error || cancel.error}</ErrorText>

      {links.data?.length === 0 && (
        <Empty title="No payment links yet">
          Create one for a single member, or a shared link anyone can use to join and pay.
        </Empty>
      )}

      {!!links.data?.length && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>For</th>
                <th>Plan</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th>Expires</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {links.data.map((link) => (
                <tr key={link.id}>
                  <td>
                    {link.memberName ?? 'Anyone with the link'}
                    <small>{link.memberEmail ?? `Created ${formatDate(link.createdAt)}`}</small>
                  </td>
                  <td>{link.planName}</td>
                  <td className="num">{formatMoney(link.amount, currency)}</td>
                  <td>
                    <span className={`status ${link.status}`}>{statusText(link)}</span>
                  </td>
                  <td data-label="Expires">{link.expiresAt ? formatDate(link.expiresAt) : 'Never'}</td>
                  <td>
                    {link.status === 'active' && (
                      <div className="actions">
                        <CopyButton value={link.url} />
                        <button type="button" className="quiet" disabled={cancel.busy} onClick={() => cancelLink(link)}>
                          Cancel
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {creating && plans.data && members.data && (
        <Dialog title="New payment link" onClose={closeForm}>
          <LinkForm
            plans={plans.data}
            members={members.data}
            initialMember={params.get('member') ?? ''}
            onCreated={(link) => {
              closeForm()
              setCreated(link)
              void links.reload()
            }}
          />
        </Dialog>
      )}

      {created && (
        <Dialog title="Your link is ready" onClose={() => setCreated(null)}>
          <ShareLink link={created} />
        </Dialog>
      )}
    </>
  )
}

function LinkForm({
  plans,
  members,
  initialMember,
  onCreated,
}: {
  plans: Plan[]
  members: Member[]
  initialMember: string
  onCreated: (link: PaymentLink) => void
}) {
  const { currency } = useConfig()
  const [memberId, setMemberId] = useState(members.some((m) => String(m.id) === initialMember) ? initialMember : '')
  const [planId, setPlanId] = useState(String(plans[0]?.id ?? ''))
  const [amount, setAmount] = useState(plans[0] ? (plans[0].amount / 100).toFixed(2) : '')
  const [expires, setExpires] = useState('30')
  const [note, setNote] = useState('')
  const { busy, error, run } = useAction()

  if (plans.length === 0) return <p>Add a plan on the Plans page first, then come back to create a link.</p>

  const choosePlan = (id: string) => {
    setPlanId(id)
    const plan = plans.find((p) => String(p.id) === id)
    if (plan) setAmount((plan.amount / 100).toFixed(2))
  }

  const submit = () =>
    run(async () => {
      const cents = parseMoney(amount)
      if (cents === null) throw new Error('Enter an amount like 25 or 25.50.')
      onCreated(
        await api<PaymentLink>('/links', 'POST', {
          memberId: memberId ? Number(memberId) : null,
          planId: Number(planId),
          amount: cents,
          expiresInDays: expires ? Number(expires) : null,
          note,
        }),
      )
    })

  return (
    <Form submitLabel="Create link" busy={busy} error={error} onSubmit={submit}>
      <Field
        label="Who is it for?"
        hint={
          memberId
            ? 'Can be paid once.'
            : 'Can be paid many times. Each person enters their name and email and is added as a member.'
        }
      >
        <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
          <option value="">Anyone with the link</option>
          {members.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name} ({member.email})
            </option>
          ))}
        </select>
      </Field>
      <Field label="Plan">
        <select value={planId} onChange={(e) => choosePlan(e.target.value)}>
          {plans.map((plan) => (
            <option key={plan.id} value={plan.id}>
              {plan.name} ({PERIOD_LABEL[plan.period].toLowerCase()})
            </option>
          ))}
        </select>
      </Field>
      <div className="row">
        <Field label={`Amount (${currency.toUpperCase()})`}>
          <input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Link expires">
          <select value={expires} onChange={(e) => setExpires(e.target.value)}>
            <option value="7">In 7 days</option>
            <option value="30">In 30 days</option>
            <option value="90">In 90 days</option>
            <option value="">Never</option>
          </select>
        </Field>
      </div>
      <Field label="Message on the payment page (optional)">
        <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Form>
  )
}

function ShareLink({ link }: { link: PaymentLink }) {
  const { orgName, currency } = useConfig()
  const subject = `${orgName}: ${link.planName} payment`
  const body = [
    link.memberName ? `Hi ${link.memberName},` : 'Hi,',
    `You can pay ${formatMoney(link.amount, currency)} for your ${link.planName} membership here:`,
    link.url,
    `Thank you,\n${orgName}`,
  ].join('\n\n')
  const mailto = `mailto:${encodeURIComponent(link.memberEmail ?? '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`

  return (
    <div className="stack">
      <p>
        {link.planName}, {formatMoney(link.amount, currency)}. For {link.memberName ?? 'anyone with the link'}.
      </p>
      <Field label="Payment link">
        <input readOnly value={link.url} onFocus={(e) => e.target.select()} />
      </Field>
      <div className="actions start">
        <CopyButton value={link.url} className="primary" />
        <a className="button" href={mailto}>
          Write email
        </a>
        <a className="button" href={link.url} target="_blank" rel="noreferrer">
          Preview
        </a>
      </div>
    </div>
  )
}
