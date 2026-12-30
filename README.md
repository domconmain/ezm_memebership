# EZM Membership

Manage members and send them links to pay for their membership.

- **Links for one member** can be paid once and extend that member's membership.
- **Shared links** can be paid by anyone. Each payer is added as a member.
- Payments go through Stripe Checkout, so card details never touch this app.

Built with React, Vite, Express and SQLite (built into Node). Needs Node 24 or newer.

## Run it

```sh
npm install
cp .env.example .env   # then set ADMIN_PASSWORD
npm run dev
```

Open http://localhost:5180 and sign in with `ADMIN_PASSWORD`.

Without a Stripe key the app runs in test mode: payments are simulated and marked as tests.
This only works on localhost. On any other domain, links can't be paid until a key is set.

## Take payments with Stripe

1. Put your `sk_test_...` key in `STRIPE_SECRET_KEY` and restart. Pay a link with card `4242 4242 4242 4242`.
2. Switch to your `sk_live_...` key when you are ready for real money.
3. Once deployed, add a webhook in Stripe for `<PUBLIC_URL>/api/stripe/webhook` with the events
   `checkout.session.completed` and `checkout.session.async_payment_succeeded`, and put its secret in
   `STRIPE_WEBHOOK_SECRET`. Without it, a payment is missed if the payer closes the page before returning.

Each payment is one-off. Nobody is charged again automatically; send a new link to renew.

## Deploy

Set `PUBLIC_URL` to your `https://` address, then:

```sh
npm run build
npm start
```

The server serves the site and the API on `PORT`. Data is stored in `data/membership.db`, so use a host with a
persistent disk and back that file up. `DATABASE_PATH` changes the location.

## Checks

```sh
npm test
npm run typecheck
```
