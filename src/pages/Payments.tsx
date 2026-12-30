import { formatDate, formatMoney, type Payment } from '../api'
import { Empty, ErrorText, PageHeader, useConfig, useData } from '../ui'

export function PaymentsPage() {
  const { currency } = useConfig()
  const { data, error } = useData<Payment[]>('/payments')
  const received = data?.filter((p) => !p.isTest).reduce((sum, p) => sum + p.amount, 0) ?? 0

  return (
    <>
      <PageHeader title="Payments">
        {received > 0 && <p className="total">{formatMoney(received, currency)} received</p>}
      </PageHeader>
      <ErrorText>{error}</ErrorText>

      {data?.length === 0 && (
        <Empty title="No payments yet">Payments show up here as soon as someone pays a link.</Empty>
      )}

      {!!data?.length && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Paid by</th>
                <th>Plan</th>
                <th>Date</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.map((payment) => (
                <tr key={payment.id}>
                  <td>
                    {payment.payerName}
                    <small>{payment.payerEmail}</small>
                  </td>
                  <td>{payment.planName}</td>
                  <td>{formatDate(payment.paidAt)}</td>
                  <td className="num">
                    {formatMoney(payment.amount, currency)}
                    {!!payment.isTest && <small>Test payment</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
