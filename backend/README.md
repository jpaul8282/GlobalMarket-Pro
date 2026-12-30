# GlobalMarket Pro API
Separate backend for the existing Android application.

## Stack
Node.js 20+, Express, TypeScript, PostgreSQL, Prisma, Firebase Admin authentication and Stripe Connect Express.

## Authentication and authorization
- Send the Firebase ID token in `Authorization: Bearer <id-token>`.
- The API verifies token signature, expiry and revocation with Firebase Admin.
- Seller onboarding derives the seller UID and email from the verified token; clients cannot submit another user's UID.
- The seller-status endpoint requires a custom Firebase claim `admin: true`, `role: "admin"`, or `roles: ["admin"]`.
- Assign admin claims only from a trusted server using Firebase Admin SDK after an explicit internal approval process. Never let a client set its own role.
- Local development uses Application Default Credentials (for example, `GOOGLE_APPLICATION_CREDENTIALS=/secure/path/service-account.json`). Production should use workload identity or the hosting platform's service account. Never commit service-account JSON.

## Local setup
1. Copy .env.example to .env and use Stripe test-mode credentials.
2. Start PostgreSQL with `docker compose up -d`.
3. Run `npm install`.
4. Configure Firebase Admin Application Default Credentials and `FIREBASE_PROJECT_ID`.
5. Run `npx prisma generate` and `npx prisma migrate dev --name init`.
6. Run `npm test`, `npm run build`, then `npm run dev`.

## Routes
- GET /health
- POST /api/sellers/onboard (verified Firebase user; JSON body: `{"country":"NL"}`)
- GET /api/sellers/:sellerId/status (verified Firebase administrator)
- POST /webhooks/connect (separate Connect webhook secret)
- POST /webhooks/platform (separate platform webhook secret)

New Express connected accounts request card_payments and transfers capabilities and a daily payout schedule. Stripe pays only eligible available funds; daily cadence does not override settlement delays, reserves, verification or account restrictions. This API deliberately has no endpoint to create an immediate payout.

## Android client contract
1. Sign in with Firebase Authentication in the Android app.
2. Obtain a fresh ID token with `FirebaseUser.getIdToken(false)`.
3. Call `POST /api/sellers/onboard` with `Authorization: Bearer <token>`, JSON content type, and `{"country":"NL"}`.
4. Open the returned `onboardingUrl` in a Custom Tab or secure browser.
5. Refresh the Firebase ID token before retrying after an authentication failure. Do not store Stripe secret keys or Firebase Admin credentials in the Android app.

Example Kotlin request body:
```kotlin
val token = FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
// POST to API_BASE_URL + "/api/sellers/onboard"
// Header: Authorization: Bearer $token
// Body: {"country":"NL"}
// Open response.onboardingUrl only after validating it is HTTPS.
```

## Current safety boundary
This is an integration foundation, not a production-ready live-money release. No Stripe live key, webhook secret, database credential, seller account, payment or payout is included. Do not deploy publicly until authentication, authorization, migrations, webhook transaction handling, compliance review and automated integration tests are complete.

## Required before production
- Add Prisma migrations and test them against a disposable PostgreSQL database.
- Make webhook event persistence and state changes atomic, retry-safe and reconcilable.
- Implement complete order/refund/dispute flows, seller commissions and idempotent checkout.
- Configure separate webhook destinations and secrets in Stripe Dashboard.
- Add rate limiting, structured redacted logs, strict CORS, audit trails and admin-claim provisioning.
- Review marketplace, tax, consumer and Stripe Connect eligibility requirements for every launch country.
- Complete Stripe test-mode integration tests before any live release.
