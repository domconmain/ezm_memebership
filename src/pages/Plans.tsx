import { useState } from 'react'
import { api, formatMoney, parseMoney, PERIOD_LABEL, type Period, type Plan } from '../api'
import { Dialog, Empty, ErrorText, Field, Form, PageHeader, useAction, useConfig, useData } from '../ui'

export function PlansPage() {
  const { currency } = useConfig()
  const { data, error, reload } = useData<Plan[]>('/plans')
  const [editing, setEditing] = useState<Plan | 'new' | null>(null)
  const remove = useAction()

  const removePlan = (plan: Plan) => {
    if (!confirm(`Remove the ${plan.name} plan? Links you already sent keep working.`)) return
    void remove.run(async () => {
      await api(`/plans/${plan.id}`, 'DELETE')
      await reload()
    })
  }

  return (
    <>
      <PageHeader title="Plans">
        <button type="button" className="primary" onClick={() => setEditing('new')}>
          Add plan
        </button>
      </PageHeader>
      <ErrorText>{error || remove.error}</ErrorText>

      {data?.length === 0 && <Empty title="No plans yet">Add a plan so you can create payment links for it.</Empty>}

      {!!data?.length && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Plan</th>
                <th>Each payment covers</th>
                <th className="num">Price</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.map((plan) => (
                <tr key={plan.id}>
                  <td>{plan.name}</td>
                  <td data-label="Covers">{PERIOD_LABEL[plan.period]}</td>
                  <td className="num">{formatMoney(plan.amount, currency)}</td>
                  <td>
                    <div className="actions">
                      <button type="button" className="quiet" onClick={() => setEditing(plan)}>
                        Edit
                      </button>
                      <button type="button" className="quiet" disabled={remove.busy} onClick={() => removePlan(plan)}>
                        Remove
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <Dialog title={editing === 'new' ? 'Add plan' : 'Edit plan'} onClose={() => setEditing(null)}>
          <PlanForm
            plan={editing === 'new' ? null : editing}
            onSaved={() => {
              setEditing(null)
              void reload()
            }}
          />
        </Dialog>
      )}
    </>
  )
}

function PlanForm({ plan, onSaved }: { plan: Plan | null; onSaved: () => void }) {
  const { currency } = useConfig()
  const [name, setName] = useState(plan?.name ?? '')
  const [price, setPrice] = useState(plan ? (plan.amount / 100).toFixed(2) : '')
  const [period, setPeriod] = useState<Period>(plan?.period ?? 'month')
  const { busy, error, run } = useAction()

  const submit = () =>
    run(async () => {
      const amount = parseMoney(price)
      if (amount === null) throw new Error('Enter a price like 25 or 25.50.')
      await api(plan ? `/plans/${plan.id}` : '/plans', plan ? 'PUT' : 'POST', { name, amount, period })
      onSaved()
    })

  return (
    <Form submitLabel={plan ? 'Save changes' : 'Add plan'} busy={busy} error={error} onSubmit={submit}>
      <Field label="Name">
        <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="row">
        <Field label={`Price (${currency.toUpperCase()})`}>
          <input inputMode="decimal" required value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <Field label="Each payment covers">
          <select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
            {Object.entries(PERIOD_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {plan && <p className="muted">Links you already sent keep their original price.</p>}
    </Form>
  )
}
