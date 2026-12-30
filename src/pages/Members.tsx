import { useState } from 'react'
import { Link } from 'react-router'
import { api, formatDate, type Member } from '../api'
import { Dialog, Empty, ErrorText, Field, Form, PageHeader, useAction, useData } from '../ui'

function membership(member: Member): { className: string; label: string } {
  if (!member.paid_until) return { className: 'expired', label: 'Not paid yet' }
  if (member.paid_until === 'lifetime') return { className: 'paid', label: 'Lifetime' }
  return member.paid_until >= new Date().toISOString().slice(0, 10)
    ? { className: 'paid', label: `Paid to ${formatDate(member.paid_until)}` }
    : { className: 'cancelled', label: `Lapsed ${formatDate(member.paid_until)}` }
}

export function MembersPage() {
  const { data, error, reload } = useData<Member[]>('/members')
  const [editing, setEditing] = useState<Member | 'new' | null>(null)
  const [search, setSearch] = useState('')
  const remove = useAction()

  const query = search.trim().toLowerCase()
  const shown = data?.filter((m) => `${m.name} ${m.email}`.toLowerCase().includes(query))

  const removeMember = (member: Member) => {
    if (!confirm(`Remove ${member.name}? Their payment links stop working. Past payments are kept.`)) return
    void remove.run(async () => {
      await api(`/members/${member.id}`, 'DELETE')
      await reload()
    })
  }

  return (
    <>
      <PageHeader title="Members">
        <button type="button" className="primary" onClick={() => setEditing('new')}>
          Add member
        </button>
      </PageHeader>
      <ErrorText>{error || remove.error}</ErrorText>

      {data?.length === 0 && (
        <Empty title="No members yet">
          Add someone here, or send a shared payment link and people are added when they pay.
        </Empty>
      )}

      {!!data?.length && (
        <>
          <input
            type="search"
            className="search"
            placeholder="Search name or email"
            aria-label="Search members"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {shown?.length === 0 && <p>No members match “{search}”.</p>}
          {!!shown?.length && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Phone</th>
                    <th>Plan</th>
                    <th>Membership</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((member) => {
                    const state = membership(member)
                    return (
                      <tr key={member.id}>
                        <td>
                          {member.name}
                          <small>{member.email}</small>
                        </td>
                        <td data-label="Phone">{member.phone || '–'}</td>
                        <td data-label="Plan">{member.plan_name ?? '–'}</td>
                        <td>
                          <span className={`status ${state.className}`}>{state.label}</span>
                        </td>
                        <td>
                          <div className="actions">
                            <Link className="button" to={`/?member=${member.id}`}>
                              Create link
                            </Link>
                            <button type="button" className="quiet" onClick={() => setEditing(member)}>
                              Edit
                            </button>
                            <button
                              type="button"
                              className="quiet"
                              disabled={remove.busy}
                              onClick={() => removeMember(member)}
                            >
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {editing && (
        <Dialog title={editing === 'new' ? 'Add member' : 'Edit member'} onClose={() => setEditing(null)}>
          <MemberForm
            member={editing === 'new' ? null : editing}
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

function MemberForm({ member, onSaved }: { member: Member | null; onSaved: () => void }) {
  const [name, setName] = useState(member?.name ?? '')
  const [email, setEmail] = useState(member?.email ?? '')
  const [phone, setPhone] = useState(member?.phone ?? '')
  const { busy, error, run } = useAction()

  return (
    <Form
      submitLabel={member ? 'Save changes' : 'Add member'}
      busy={busy}
      error={error}
      onSubmit={() =>
        run(async () => {
          await api(member ? `/members/${member.id}` : '/members', member ? 'PUT' : 'POST', { name, email, phone })
          onSaved()
        })
      }
    >
      <Field label="Name">
        <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Email">
        <input type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Phone (optional)">
        <input type="tel" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
    </Form>
  )
}
