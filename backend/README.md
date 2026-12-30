# GlobalMarket Pro API

Marketplace backend for the existing Android application. This branch is a test-mode integration build; it is not approved for live payments or production payout activation.

## Components
- Node.js 22, Express 5, TypeScript
- PostgreSQL 16 and Prisma migrations
- Firebase Admin ID-token verification and administrator custom claims
- Stripe Connect Express, destination PaymentIntents and application-fee commissions
- Separate Connect and platform webhook routes with atomic event deduplication
- Android seller-onboarding client and Compose entry point

## Configuration

Copy `.env.example` to `.env`. Use a Stripe **test-mode** secret key only. The API intentionally rejects live-mode keys.

Required settings:
- `DATABASE_URL`
- `STRIPE_SECRET_KEY` (must start with `sk_test_`)
- `STRIPE_WEBHOOK_CONNECT_SECRET`
- `STRIPE_WEBHOOK_PLATFORM_SECRET`
- `APP_BASE_URL` and `API_BASE_URL`
- `PLATFORM_FEE_BPS`: commission in basis points (100 = 1%, 1000 = 10%). The CI value is test data, not a production recommendation.
- `FIREBASE_PROJECT_ID`

Firebase Admin credentials must come from Application Default Credentials or a managed workload identity. Never commit a service-account JSON file. For emulator testing, set `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099`; the emulator does not need a production service-account key.

## Local development

1. Copy `.env.example` to `.env` and replace placeholders with local/test values.
2. Start the stack: `docker compose up --build -d`.
3. Check `GET /health` on port 4242.
4. To use the Auth Emulator, start it from the repository root with `npx firebase-tools emulators:start --only auth --project demo-globalmarketpro` and set the API's `FIREBASE_AUTH_EMULATOR_HOST` to the emulator address reachable from the API container.
5. The API container runs `prisma migrate deploy` before starting.

For manual backend checks from `backend/`:
```sh
npm install
npx prisma generate
npx prisma migrate deploy
npm run build
npm test
```

## Authentication

Send `Authorization: Bearer <Firebase ID token>`. The API validates token signature, expiry and revocation. Seller UID and email come only from the verified token; a verified email is required for onboarding.

Admin routes require a trusted Firebase custom claim: `admin: true`, `role: "admin"`, or `roles: ["admin"]`. Assign claims only from a trusted server-side process. Never let a client assign its own role.

## Marketplace API

- `GET /health` — health check.
- `POST /api/sellers/onboard` — authenticated seller; JSON `{"country":"NL"}`; returns a Stripe-hosted onboarding URL. New Connect Express accounts request card-payments and transfers capabilities and a daily payout schedule.
- `GET /api/sellers/:sellerId/status` — administrator-only connected-account status refresh.
- `POST /api/products` — authenticated seller creates a product using server-owned seller identity and integer minor-unit price.
- `GET /api/products/:productId` — public active product details.
- `POST /api/orders/checkout` — authenticated buyer; JSON `{"productId":"...","quantity":1,"requestId":"<uuid>"}`; server calculates price and commission, creates an idempotent destination PaymentIntent, and returns a client secret.
- `GET /api/orders/:orderId` — buyer-owned order or administrator view.
- `POST /api/admin/orders/:orderId/refunds` — administrator-only full or partial refund; JSON `{"requestId":"<uuid>","amountMinor":500,"reason":"..."}`. Uses Stripe idempotency, reverses the connected transfer and refunds the associated application fee. The webhook confirms final refund state.
- `POST /webhooks/connect` and `POST /webhooks/platform` — distinct raw-body signature verification secrets.

Amounts are integers in the currency's minor unit. The client cannot set the order amount, seller destination or platform commission. The commission rate is configured on the server with `PLATFORM_FEE_BPS`; no production rate has been selected.

## Webhook reliability

Webhook event insertion, order/seller/refund state changes and processed timestamp are committed in one PostgreSQL transaction. A duplicate Stripe event ID is ignored. If processing fails, the transaction rolls back so Stripe can retry delivery. Configure the two webhook endpoints and secrets separately in Stripe Dashboard and subscribe only to the required Connect/platform events.

## Android configuration

The Android app reads `MARKETPLACE_API_BASE_URL` from either:
- Gradle property: `-PMARKETPLACE_API_BASE_URL=https://your-api-host`
- Environment variable: `MARKETPLACE_API_BASE_URL=https://your-api-host`

The build rejects non-HTTPS values. A blank value keeps the seller-onboarding action disabled. Set the actual URL only after the API is deployed and its TLS certificate and health endpoint have been verified.

Build locally on Windows:
```powershell
$env:MARKETPLACE_API_BASE_URL = "https://your-real-api-host"
.\gradlew.bat --no-daemon :app:assembleDebug :app:testDebugUnitTest
```

## Automated verification

- Marketplace API workflow starts PostgreSQL, applies the Prisma migration, compiles TypeScript, runs database-backed seller-onboarding/checkout/commission/refund/webhook tests, and verifies Firebase ID tokens against the Firebase Auth Emulator.
- To run the optional real Stripe test-mode Connect account/onboarding-link smoke test, add a GitHub Actions secret named `STRIPE_TEST_SECRET_KEY` containing an `sk_test_` key. The check is skipped when the secret is absent; it never accepts a live key.
- Android workflow uses the committed Gradle wrapper, assembles a debug APK, runs Android unit tests and uploads the APK as a workflow artifact.

The Auth Emulator test is not a test against the production Firebase project. Production-project verification still requires the correct project ID and managed service identity/test account.

## Safety boundary

- No live Stripe key is accepted by this build.
- No live payment, transfer, refund or payout has been initiated.
- No manual payout endpoint exists. Stripe's daily connected-account schedule is only requested for new seller accounts and does not override verification, settlement timing, reserves or Stripe restrictions.
- Checkout and refunds are backend test-mode flows; the Android PaymentSheet/card-entry UX has not yet been connected.
- Do not deploy publicly until the actual API hostname, Firebase project identity, production secret management, CORS allowlist, monitoring, rate limits, privacy/legal review and Stripe marketplace eligibility are confirmed.
