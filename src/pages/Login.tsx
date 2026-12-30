import { useState } from 'react'
import { api } from '../api'
import { Field, Form, useAction, useConfig } from '../ui'

export function LoginPage({ onSignedIn }: { onSignedIn: () => void }) {
  const { orgName } = useConfig()
  const [password, setPassword] = useState('')
  const { busy, error, run } = useAction()

  return (
    <main className="centered">
      <div className="panel">
        <h1>{orgName}</h1>
        <Form
          submitLabel="Sign in"
          busy={busy}
          error={error}
          onSubmit={() =>
            run(async () => {
              await api('/login', 'POST', { password })
              onSignedIn()
            })
          }
        >
          <Field label="Admin password">
            <input
              type="password"
              autoComplete="current-password"
              required
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </Form>
      </div>
    </main>
  )
}
