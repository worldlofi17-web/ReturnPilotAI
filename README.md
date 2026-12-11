# ReturnPilot AI

AI-powered returns management for Shopify merchants. Customers start a return on WhatsApp; ReturnPilot identifies the intent, verifies the order against Shopify, collects the reason and photos, applies the store's return policy, and gives the merchant a single place to approve, reject, or ask for more information.

- **Stack:** Next.js 16 (App Router) · TypeScript · Tailwind CSS v4 · Drizzle ORM · PostgreSQL · Recharts · Lucide · Sonner · Zod
- **Integrations:** Shopify Admin GraphQL API (OAuth, webhooks) · Meta WhatsApp Business Cloud API (official) · Google Gemini (structured JSON, configurable model)

---

## 1. What is implemented

| Area | Status |
|---|---|
| Landing page (hero, preview, features, how it works, Shopify, WhatsApp, AI, benefits, pricing, FAQ, footer) | Done |
| Register, login, logout, forgot/reset password, email verification, protected routes | Done (session cookies, scrypt hashing, expiring single-use tokens) |
| Dashboard with date presets and custom range, KPI cards, charts, empty states | Done |
| Returns list: search, status / policy / reason / date filters, sorting, pagination, CSV export | Done |
| Return detail: customer, Shopify order, products, evidence, policy checks, AI summary, conversation, activity | Done |
| Merchant actions: approve (with override note), reject (reason required), request more info, pickup/complete | Done, each saved first, logged, then customer notified |
| Customers, Products, Analytics, AI Insights (sample size + date range shown) | Done |
| Integrations overview, Shopify Settings, WhatsApp Settings, Return Policies, Notification Settings, Profile | Done |
| Shopify OAuth (state, HMAC, shop validation), encrypted token storage, product/order sync (paginated, throttled), webhooks (HMAC, idempotent), disconnect | Done |
| WhatsApp credentials (verified with Meta before saving), webhook verification + signature check, inbound text/image, media download, delivery receipts, test message | Done |
| AI assistant: Gemini structured output with Zod validation, rule-based fallback (EN / HI / Hinglish), guardrails | Done |
| Deterministic return policy engine with per-check explanations | Done |
| Private evidence storage with HMAC-signed, expiring URLs; type and size validation | Done (local filesystem adapter) |
| Notifications: in-app with idempotency keys; WhatsApp customer updates within the 24h window or via approved template | Done |
| Demo workspace (separate store, clearly labelled "DEMO DATA", decisions disabled) | Done |
| Unit tests: policy engine, auth primitives, secrets, OAuth/webhook/WhatsApp signatures, signed URLs, rate limits, AI validation and guardrails, WhatsApp parsing | 45 passing |

**Not included in this MVP (by design or pending external approval):** Amazon and Flipkart connectors (architecture is ready), creating Shopify returns, refund execution, courier pickup booking, billing, shopify protected-customer-data approval, Meta business verification and approved message templates.

---

## 2. Important deviations from the original brief

These were chosen to match the environment this project runs in. Each one can be switched to the Supabase equivalent without changing the product behaviour.

1. **Database and auth.** The project runs on a standard PostgreSQL instance through Drizzle. Authentication is implemented in-app (scrypt password hashes, server-side sessions stored hashed in `sessions`). Supabase Auth can replace `src/lib/auth/session.ts` if you prefer it. `db/rls.sql` is written for Supabase's `auth.uid()` and also works on plain PostgreSQL through a shim.
2. **Storage.** New evidence is stored in PostgreSQL and served through owner-authenticated, short-lived signed links. The private local directory is a fallback for older records. Uploads are limited to 4 MiB to fit Vercel Function responses.
3. **Rate limiting** is in-memory per process (`src/lib/infra.ts`). Use Redis or Upstash for multi-instance deployments.
4. **shadcn/ui** is not used as a generated dependency. Equivalent primitives (Button, Card, Badge, Dialog, Input, Select, Skeleton, Empty state) are implemented in `src/components/ui.tsx` and `src/components/client.tsx` with the same design tokens.
5. **Email** uses Resend when `RESEND_API_KEY` is set. Without it, verification and reset links are logged to the server console in development only.

---

## 3. Architecture

```
src/
  app/
    (app)/…            Authenticated merchant pages (layout enforces tenant + session)
    actions/           Server actions: auth.ts, merchant.ts (all mutations)
    api/
      shopify/callback OAuth redirect target
      webhooks/shopify HMAC-verified, idempotent Shopify webhooks
      webhooks/whatsapp Meta verification + signed event ingestion
      evidence/[id]    Signed, expiring access to private photos
    login, register, forgot-password, verify-email, privacy, terms, page.tsx (landing)
  components/          ui.tsx (primitives), client.tsx (interactive pieces, charts, app shell)
  db/
    schema.ts          Drizzle schema (all 16 required tables + auth, idempotency, token tables)
    migrations/        SQL generated by drizzle-kit
  lib/
    auth/session.ts    Sessions, password verification, one-time tokens
    tenancy.ts         Resolves the active store; a forged store cookie is ignored
    shopify/           client.ts (GraphQL, throttling, retries), oauth.ts, sync.ts, webhooks.ts
    whatsapp.ts        Official Cloud API client, signature checks, payload parsing
    conversation.ts    Conversation state machine (order verification, reason, photo, submission)
    ai.ts              Gemini client, output schema, guardrails, rule fallback, templates
    policy.ts          Pure, deterministic policy engine
    returns.ts         Return creation, decisions, listing, CSV, daily analytics snapshots
    messaging.ts       Idempotent merchant notifications and customer WhatsApp messages
    insights.ts        Dashboard, analytics and insight queries computed from real rows
db/rls.sql             Row Level Security policies and data-validation constraints
tests/                 Vitest suites
```

### Key design rules

- **AI never decides outcomes.** Gemini (or the rule fallback) only classifies intent, language and reason, and drafts wording. Eligibility comes from `policy.ts`. Approval and rejection are merchant-only actions. Replies that mention a different order number, claim a refund, or claim an approval are rejected by a guardrail and replaced with a template.
- **Order verification is strict.** An order number must appear in the customer's own text. The order is looked up locally, then live in Shopify. It must belong to the WhatsApp sender's phone number (last 9 digits). Otherwise the conversation is escalated, never auto-verified.
- **Idempotency everywhere.** `webhook_events` has a unique `(source, external_id)`. Shopify webhook IDs and WhatsApp `wamid`s are claimed before any side effect. Customer messages, merchant notifications and return requests each carry a unique key, so retries cannot duplicate them.
- **Notify after save.** Decisions are written to the database and the activity log first. Only after that is the customer notification queued.
- **Tenant isolation.** Every merchant-owned table carries `store_id`. Queries are scoped by the store resolved from the session. RLS policies in `db/rls.sql` enforce the same boundary for Supabase clients. Credential tables (`shopify_connections`, `whatsapp_connections`, `sessions`, `auth_tokens`, `oauth_states`, `webhook_events`) have no client-role policies.
- **Secrets.** Shopify access tokens and WhatsApp access tokens are AES-256-GCM encrypted at rest. They are never returned to the browser, and the UI shows only status. Credentials in `.env` are read on the server only.

---

## 4. Setup (local)

Requirements: Node.js 20.9+ (22 recommended), PostgreSQL 14+.

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
#   set DATABASE_URL, SESSION_SECRET (32+ random chars), APP_URL
#   Shopify, WhatsApp and Gemini keys are optional for local UI work

# 3. Database: migrations, then RLS and constraints
npx drizzle-kit migrate
psql "$DATABASE_URL" -f db/rls.sql

# 4. Run
npm run dev            # http://localhost:3000
```

Open `http://localhost:3000/register`, create a workspace, then click **Open demo workspace** on the dashboard to explore sample data.

### Local MySQL testing

With MySQL 8 running, set `DATABASE_URL` in `.env` to a MySQL URL, such as
`mysql://root:YOUR_PASSWORD@127.0.0.1:3306/returnpilot`. URL-encode special
characters in the password. Run `npm run db:mysql:setup` to create the database
and tables, then run `npm run dev`. In PowerShell, `npm.cmd` also works.

For Supabase, point `DATABASE_URL` at the Supabase PostgreSQL URL and follow
the PostgreSQL migration steps above. The local MySQL data stays in MySQL.

### Connecting Shopify

1. In the Shopify Dev Dashboard, create a custom app.
2. Set the app URL to `APP_URL` and the allowed redirection URL to `APP_URL/api/shopify/callback`.
3. Open **Shopify Settings** and enter your Shopify domain, Client ID and Client Secret.
4. Click **Connect Shopify** and approve the requested scopes. Webhook delivery requires a public HTTPS app URL.
5. Run **Sync products & orders**.

Note: without `read_all_orders`, Shopify only returns orders from the last 60 days. Customer fields are protected customer data and need app approval for production.

### Connecting WhatsApp

1. In Meta for Developers, create a Business app with the WhatsApp product and note the **Phone Number ID** and **WABA ID**.
2. Create a permanent system-user token with `whatsapp_business_messaging` and `whatsapp_business_management`.
3. In **WhatsApp Settings**, enter the Phone Number ID, WABA ID, access token and Meta App Secret. Choose a Verify Token and click **Verify & connect**.
4. In Meta **WhatsApp Configuration**, paste the public HTTPS callback URL from the page and enter the same Verify Token. Subscribe the app to the WABA and the messages field.
5. For customer updates outside the 24-hour window, create and get approval for a utility template with one body parameter, and set `WHATSAPP_UPDATE_TEMPLATE` to its name.

### Gemini

Set `GEMINI_API_KEY` and optionally `GEMINI_MODEL`. Without a key the assistant runs on deterministic rules, and the Integrations page reports that clearly.

---

## 5. Deployment

**Recommended:** Vercel for the Next.js app, Supabase (or any managed PostgreSQL) for data.

1. Provision PostgreSQL. For Supabase, use the pooled connection string as `DATABASE_URL`.
2. Run `npx drizzle-kit migrate` and `psql "$DATABASE_URL" -f db/rls.sql` against it. Run both on each schema change.
3. Set every variable from `.env.example` in the hosting provider. Set `APP_URL` to your production domain, and use `https`.
4. Replace the evidence storage adapter with a private bucket (see section 2). Local disk does not persist on serverless hosts.
5. Point the Shopify redirect URL and webhook base at production. Point the Meta callback URL at `/api/webhooks/whatsapp`.
6. Use a long random `SESSION_SECRET`. If you set `ENCRYPTION_KEY`, keep it stable: changing it makes stored tokens unreadable, so merchants would need to reconnect.
7. Confirm `GET /api/health` returns OK, then run through a test return on a sandbox number.

Also set up the database backups, log drains, and uptime monitoring that your hosting provider offers.

---

## 6. Testing

```bash
npx vitest run                 # unit tests (45)
npx tsc --noEmit               # type check
npm run build                  # production build
```

Covered by unit tests: policy engine (windows, final sale, categories, photos, unused and packaging conditions, decision precedence); password hashing; token encryption and tamper detection; Shopify OAuth HMAC and webhook signatures; WhatsApp signature and challenge; signed evidence URL expiry and forgery; rate limits; phone and shop-domain normalisation; AI output validation; reply guardrails; Hindi, Hinglish and English rule fallback; WhatsApp payload parsing.

**Covered by manual or integration testing (needs a running database and external accounts):**

- Merchant isolation: sign in as two merchants and confirm each sees only their own rows. Also confirm `db/rls.sql` policies hold through a `SET ROLE authenticated` query with `request.jwt.claim.sub` set.
- Shopify OAuth end to end, webhook redelivery (send the same `X-Shopify-Webhook-Id` twice), and token revocation (uninstall the app, then confirm the status changes to `uninstalled`).
- WhatsApp: send a message from a test number, confirm the thread and the return request appear once, resend the same payload, and confirm there is no duplicate.
- Seller approval: approve, reject, and request info, then confirm the activity log and the customer message.

---

## 7. Security checklist

- [x] Passwords hashed with scrypt and per-user salt; generic login errors; rate-limited sign-in and reset requests.
- [x] Session cookies `httpOnly`, `sameSite=lax`, `secure` in production; sessions revoked on password reset.
- [x] OAuth state is single-use, expires after 10 minutes, and is bound to the store, user, and shop; callback HMAC verified.
- [x] Webhook HMAC verified on the raw body with constant-time comparison; WhatsApp `X-Hub-Signature-256` verified.
- [x] Access tokens encrypted (AES-256-GCM); removed on disconnect and uninstall.
- [x] Server-side authorization on every action (`requireTenant`), store-scoped queries, and RLS for Supabase clients.
- [x] Private evidence served only through short-lived HMAC-signed URLs; type and size validated; `nosniff`.
- [x] Refund and return creation in Shopify are not implemented; decisions only update ReturnPilot records.
- [ ] Multi-instance rate limiting (needs Redis). Security headers / CSP (add in `next.config.ts` before launch).

---

## 8. Known limitations

- A single merchant currently owns one live store and may have one demo store. Multi-user team roles are not yet implemented.
- Merchant replies from inside the app to customers are not implemented. Escalated conversations are flagged for the merchant to handle in WhatsApp Business.
- Internal notes are stored through the activity log model, but a dedicated notes UI is not yet included.
- Shopify returns and refunds are intentionally out of scope and need explicit future authorization flows.
- Shopify's `read_orders` only covers 60 days of history without `read_all_orders` approval.

## Vercel production setup

- Import this GitHub repository as a Next.js project and deploy from main.
- Set the pooled PostgreSQL URL as DATABASE_URL and the app signing secret as SESSION_SECRET in the Vercel production environment. Keep the existing ENCRYPTION_KEY, if configured, when reusing a database with encrypted integration credentials.
- Apply the checked-in Postgres migrations before deploying code that depends on new columns. Keep a single migration process per database to avoid concurrent schema updates.
- Set APP_URL to the production HTTPS origin if using a specific custom domain. Otherwise the Vercel production domain is used.
- Copy the workspace callback URL from **WhatsApp** in the app into Meta. For a per-workspace Meta app, keep the connection query parameter and use the Verify Token saved for that workspace. Subscribe to messages. Match any existing phone- or account-level callback overrides to this URL.
- Configure the Shopify app to allow the production origin followed by /api/shopify/callback. Set RESEND_API_KEY and EMAIL_FROM to enable account emails.
