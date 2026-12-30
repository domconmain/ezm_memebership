export type Period = 'month' | 'year' | 'lifetime'
export type LinkStatus = 'active' | 'paid' | 'expired' | 'cancelled'

export interface Config {
  orgName: string
  currency: string
  paymentMode: 'simulated' | 'stripe-test' | 'live' | 'unconfigured'
  publicUrl: string
}

export interface Member {
  id: number
  name: string
  email: string
  phone: string
  plan_name: string | null
  paid_until: string | null
}

export interface Plan {
  id: number
  name: string
  amount: number
  period: Period
}

export interface PaymentLink {
  id: number
  url: string
  memberName: string | null
  memberEmail: string | null
  planName: string
  amount: number
  period: Period
  note: string
  status: LinkStatus
  paidCount: number
  expiresAt: string | null
  createdAt: string
}

export interface Payment {
  id: number
  payerName: string
  payerEmail: string
  planName: string
  amount: number
  isTest: number
  paidAt: string
}

export interface PayPage {
  memberName: string | null
  planName: string
  amount: number
  period: Period
  note: string
  status: LinkStatus
}

export const SIGNED_OUT = 'ezm:signed-out'

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.')
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') window.dispatchEvent(new Event(SIGNED_OUT))
    throw new Error(data?.error ?? 'Something went wrong. Please try again.')
  }
  return data as T
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const formatMoney = (cents: number, currency: string) =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100)

/** Turns "25" or "25.50" into cents. Returns null for anything else. */
export function parseMoney(value: string): number | null {
  const trimmed = value.trim().replace(',', '.')
  return /^\d+(\.\d{1,2})?$/.test(trimmed) ? Math.round(Number(trimmed) * 100) : null
}

export const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    // Date-only values carry no time zone; show the same day everywhere.
    timeZone: iso.length === 10 ? 'UTC' : undefined,
  })

export const PERIOD_LABEL: Record<Period, string> = {
  month: '1 month',
  year: '1 year',
  lifetime: 'Lifetime',
}
