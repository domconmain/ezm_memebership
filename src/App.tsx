import { useEffect, useState } from 'react'
import { Navigate, NavLink, Outlet, Route, Routes } from 'react-router'
import { api, SIGNED_OUT, type Config } from './api'
import { LinksPage } from './pages/Links'
import { LoginPage } from './pages/Login'
import { MembersPage } from './pages/Members'
import { PayPage } from './pages/Pay'
import { PaymentsPage } from './pages/Payments'
import { PlansPage } from './pages/Plans'
import { ConfigContext, ErrorText, useConfig, useData } from './ui'

export function App() {
  const { data: config, error } = useData<Config>('/config')

  useEffect(() => {
    if (config) document.title = config.orgName
  }, [config])

  if (error) {
    return (
      <main className="centered">
        <ErrorText>{error}</ErrorText>
      </main>
    )
  }
  if (!config) return null

  return (
    <ConfigContext value={config}>
      <Routes>
        <Route path="/pay/:token" element={<PayPage />} />
        <Route element={<Admin />}>
          <Route index element={<LinksPage />} />
          <Route path="/members" element={<MembersPage />} />
          <Route path="/plans" element={<PlansPage />} />
          <Route path="/payments" element={<PaymentsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </ConfigContext>
  )
}

const MODE_NOTICE = {
  simulated: 'Test mode: payments are simulated and no money moves. Add a Stripe key to .env to take real payments.',
  'stripe-test': 'Stripe test mode: only Stripe test cards work and no money moves.',
  unconfigured: 'Payment links cannot be paid yet. Add a Stripe key to .env to take payments.',
  live: '',
}

function Admin() {
  const { orgName, paymentMode } = useConfig()
  const [signedIn, setSignedIn] = useState<boolean | null>(null)

  useEffect(() => {
    const signOut = () => setSignedIn(false)
    window.addEventListener(SIGNED_OUT, signOut)
    api<{ signedIn: boolean }>('/me').then((me) => setSignedIn(me.signedIn), signOut)
    return () => window.removeEventListener(SIGNED_OUT, signOut)
  }, [])

  if (signedIn === null) return null
  if (!signedIn) return <LoginPage onSignedIn={() => setSignedIn(true)} />

  const notice = MODE_NOTICE[paymentMode]
  return (
    <div className="admin">
      <header className="topbar">
        <strong>{orgName}</strong>
        <nav aria-label="Main">
          <NavLink to="/" end>
            Payment links
          </NavLink>
          <NavLink to="/members">Members</NavLink>
          <NavLink to="/plans">Plans</NavLink>
          <NavLink to="/payments">Payments</NavLink>
        </nav>
        <button
          type="button"
          className="quiet"
          onClick={() => api('/logout', 'POST').then(() => setSignedIn(false), () => {})}
        >
          Sign out
        </button>
      </header>
      {notice && <p className="notice">{notice}</p>}
      <main>
        <Outlet />
      </main>
    </div>
  )
}
