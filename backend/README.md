# GlobalMarket Pro API
Separate backend for the existing Android application.

## Stack
Node.js 20+, Express, TypeScript, PostgreSQL, Prisma and Stripe Connect Express.

## Current safety boundary
This is an initial integration foundation, not a production-ready live-money release. No Stripe live key, webhook secret, database credential, seller account, payment or payout is included. Do not deploy publicly until authentication, authorization, migrations, webhook transaction handling, compliance review and automated integration tests are complete.

## Local setup
1. Copy .env.example to .env and use Stripe test-mode credentials.
2. Start PostgreSQL with docker compose up -d.
3. Run npm install.
4. Run npx prisma generate and npx prisma migrate dev --name init.
5. Run npm test, npm run build, then npm run dev.

## Routes
- GET /health
- POST /api/sellers/onboard (temporary internal-token guard; replace with verified seller authentication)
- GET /api/sellers/:sellerId/status (temporary internal-token guard; replace with administrator authorization)
- POST /webhooks/connect (separate Connect webhook secret)
- POST /webhooks/platform (separate platform webhook secret)

New Express connected accounts request card_payments and transfers capabilities and a daily payout schedule. Stripe pays only eligible available funds; daily cadence does not override settlement delays, reserves, verification or account restrictions. This API deliberately has no endpoint to create an immediate payout.

## Required before production
- Implement verified Firebase/JWT authentication and role-based authorization.
- Add and run Prisma migrations against a disposable test database.
- Make webhook event persistence and state changes atomic, retry-safe and reconcilable.
- Implement complete order/refund/dispute flows, seller commissions and idempotent checkout.
- Configure separate webhook destinations and secrets in Stripe Dashboard.
- Add rate limiting, structured redacted logs, strict CORS, secrets management and audit trails.
- Review marketplace, tax, consumer and Stripe Connect eligibility requirements for every launch country.
- Complete Stripe test-mode integration tests before any live release.