# DictMaster membership on Cloudflare

This adds parent accounts, a free/member boundary, Stripe test subscriptions, and manual transfer review. It does **not** deploy the Worker, change DNS, or turn on live charges.

Prices are drafts. Edit only `membership/config.ts` when Bryan approves them. Until `pricingStatus` is `"approved"` and a payment path is fully configured, checkout and manual orders stay disabled and the site shows `價錢未核定，網站尚未開始收款`.

## What talks to what

- Browser calls same-origin `/api/*`. Session cookie `dm_session` is HttpOnly.
- `worker.ts` is the production entry. Gemini stays server-side via `GEMINI_API_KEY`.
- `npm run dev` uses Express plus a gitignored `.data/` store so you can try accounts without Wrangler.
- D1 holds users, sessions (token hash only), memberships, Stripe event ids, manual orders, audit rows, and cloud dictation records.
- R2 binding `RECEIPTS` stores receipt bytes. The API never returns a public object URL.

Membership from Stripe is granted only inside `POST /api/stripe/webhook` after the signature check. `/billing/success` does not grant anything. A manual receipt upload or “I have paid” report does not grant anything. An admin confirm does, and writes an audit row.

`sk_live_`, `rk_live_`, and `pk_live_` are rejected unless the secret `STRIPE_ALLOW_LIVE` is exactly `true`.

## Free vs member

Basic dictation, voices, print sheets, self-check, on-device history, and the browser text check stay free.

These are the member features, enforced on the server only after payments are actually collectable (or if you set `enforceMemberGates` in the config):

- `POST /api/gemini/ocr`
- `POST /api/gemini/grade-image`
- `POST /api/gemini/grade-text`
- writing cloud dictation records

Password hashes use Web Crypto PBKDF2-SHA-256 at 100,000 iterations so they stay inside Workers CPU limits. Do not replace that with JavaScript bcrypt.

## Local development

```bash
npm install
# .env or the shell: SESSION_SECRET must be at least 16 characters
npm run dev
```

Health check: `GET /api/health` returns `ok`, `site`, `stripe`, `localPayments`, `sessionSecret`, `database`. It does not return secret values.

`database` is `memory` under `npm run dev`, `d1` on the Worker when the binding exists, and `unavailable` when it does not.

Non-production branches are built with `npx wrangler preview`. That command requires the empty `previews` block in the Wrangler config. It does not promote the build to the live Worker. Production deploys stay on `main` and use `npx wrangler deploy`.

To use a local D1 instead:

```bash
npx wrangler d1 migrations apply dictmaster-membership --local
npx wrangler dev
```

Uncomment the D1 block and replace the placeholder id before `wrangler dev` if it should use that database. `npm run dev` does not need it.

## Cloudflare setup (do this before any deploy)

1. Create the database and the private bucket. Do not enable public r2.dev access.

```bash
npx wrangler d1 create dictmaster-membership
npx wrangler r2 bucket create dictmaster-receipts
```

2. Uncomment the D1 and R2 blocks in **both** `wrangler.toml` and `wrangler.jsonc`, and replace `00000000-0000-0000-0000-000000000000` with the real D1 id. Wrangler prefers the JSONC file. Those blocks are comments today because Workers Builds deploys this config, and an active placeholder id fails the build. The Worker still runs without them: `/api/health` reports `database: "unavailable"` and receipt upload says the storage is not configured. Dictation and Gemini are unchanged.
3. Apply the migration. The `name` in Wrangler stays `dictmaster`.

```bash
npx wrangler d1 execute dictmaster-membership --remote --file=migrations/0001_membership.sql
```

4. Set secrets. Do not commit them.

```bash
npx wrangler secret put SESSION_SECRET
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put STRIPE_PRICE_MEMBER_MONTHLY
npx wrangler secret put ADMIN_EMAILS
```

Use a Stripe **test** secret (`sk_test_` or a restricted `rk_test_`). Create a test Price and store its id in `STRIPE_PRICE_MEMBER_MONTHLY`. Point the webhook at `https://dictmaster.sallylearning.com/api/stripe/webhook` and subscribe to:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.paid`
- `invoice.payment_failed`

5. Manual transfer details, only when you have real ones:

```bash
npx wrangler secret put MANUAL_PAYMENT_PAYEE
npx wrangler secret put MANUAL_PAYMENT_FPS
npx wrangler secret put MANUAL_PAYMENT_BANK
npx wrangler secret put MANUAL_PAYMENT_ACCOUNT
npx wrangler secret put MANUAL_PAYMENT_PAYME
npx wrangler secret put MANUAL_PAYMENT_NOTE
```

Empty values show `收款資料尚未設定`. Do not invent demo account numbers.

6. Optional: `CONTACT_EMAIL`, `LEGAL_ENTITY_NAME`, `SITE_URL`.
7. When Bryan approves prices, set `pricingStatus` to `approved` and fill `amountCents` in `membership/config.ts`. Gates then turn on by themselves if Stripe checkout is ready or manual instructions and a term price are both set.
8. Live charges are a separate, explicit step later: `STRIPE_ALLOW_LIVE=true` plus live keys. Leave it unset.

## Routes

| Path | Purpose |
| --- | --- |
| `POST /api/auth/signup` `login` `logout` | Account session |
| `GET` `PATCH /api/account` | Own profile and membership only |
| `GET /api/public/config` | Draft prices, feature split, no secrets |
| `GET /api/health` | Safe status flags |
| `POST /api/billing/checkout` | Stripe Checkout, disabled until configured |
| `POST /api/billing/portal` | Stripe billing portal |
| `POST /api/stripe/webhook` | Signed, idempotent entitlement source |
| `GET /api/billing/manual/instructions` | Real instructions or the unset message |
| `POST /api/billing/manual/orders` | Fixed-term order, no entitlement |
| `POST /api/orders/:id/receipt` | Private R2 upload, no entitlement |
| `POST /api/orders/:id/report-paid` | Self-report, no entitlement |
| `GET /api/orders` and `/api/records` | Owner-scoped |
| `GET /admin` and `/api/admin/*` | 401 anonymous, 403 non-admin |
| `/terms` `/privacy` `/contact` | Draft pages |

Admin confirm requires a receipt and records `order.approved` in `audit_log`.
