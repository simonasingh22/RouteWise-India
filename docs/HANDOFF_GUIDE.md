# Phase 5A.2 — Owner-Laptop Handoff

This handoff prepares the current implementation for owner-side Atlas integration, authenticated end-to-end testing, and deployment preparation. No Atlas connection, seed, migration, or deployment was performed for this handoff.

## Completed implementation

- Extended the booking experience with India-focused route search, location autocomplete, checkout and booking-flow improvements, and journey details.
- Added food preorder flows for passengers, including order submission and tracking, plus operator/admin catalog, trip configuration, and order operations.
- Added the Journey Companion with journey checklist and guidance, timeline, food-order context, and route-map UI.
- Added backend food-order lifecycle and cancellation synchronization, inventory-provider adapters, and supporting API routes.
- Hardened authentication/session handling, request-origin checks, sensitive-action rate limiting, audit events, and API readiness/documentation.
- Added corresponding frontend and backend automated tests. The client lockfile was updated for the map dependencies; no backend dependency change was required.

## Validation evidence

- The existing `docs/technical_report.md` records 117 backend tests across 19 test files and 2 frontend helper tests as passing. That count predates the food and Journey Companion test files now present and is not a verified result for the full current test set.
- The handoff checks run for this change: `git diff --check` passed; `origin/main` was fetched and matched the local `main` base before staging. Full regression, build, and lint were not rerun.
- Re-run the current test/build commands on the owner laptop before integration sign-off (see below).

## Windows setup

Prerequisites: Node.js 20.19+ or 22.12+, npm 9+, and a locally installed MongoDB for isolated local testing. Use PowerShell from the cloned repository:

```powershell
git clone https://github.com/simonasingh22/Bus-Booking-Management-System.git
Set-Location Bus-Booking-Management-System
Copy-Item server\.env.example server\.env
Copy-Item client\.env.example client\.env
Set-Location server
npm ci
Set-Location ..\client
npm ci
```

Set the environment values below in the local `.env` files, then use separate PowerShell terminals:

```powershell
Set-Location server
npm start
```

```powershell
Set-Location client
npm run dev
```

The API defaults to `http://localhost:5000`; the Vite client defaults to `http://localhost:5173`. Run tests and quality checks from their respective package directories:

```powershell
# server/
npm test

# client/
npm test
npm run build
npm run lint
```

## Environment variables

Use unique values in local environment files or the deployment platform's secret manager. These are names and safe placeholders only; never commit populated `.env` files.

**Backend (`server/.env`)**

```dotenv
PORT=5000
NODE_ENV=development
CLIENT_URL=http://localhost:5173
MONGO_URI=mongodb://127.0.0.1:27017/routewise_local
JWT_SECRET=<generate-a-unique-secret-at-least-32-UTF-8-bytes>
JWT_EXPIRES_IN=7d
JWT_COOKIE_EXPIRES_IN=7
RAZORPAY_KEY_ID=rzp_test_<test-key-id>
RAZORPAY_KEY_SECRET=<test-mode-secret-from-provider>
API_URL=<optional-public-api-base-url-ending-in-/api>
```

`PORT` and `API_URL` are optional for ordinary local development. Payment credentials are only needed for Razorpay sandbox checkout; never use live keys. `ALLOW_DEV_RESET_TOKEN` is a development-only opt-in and should not be enabled for staging or production. The seed script creates demo records and includes demo account data: do not run it against Atlas or production without reviewing and replacing those records and credentials.

**Frontend (`client/.env`)**

```dotenv
VITE_API_URL=http://localhost:5000/api
VITE_RAZORPAY_KEY_ID=rzp_test_<public-test-key-id>
```

Vite variables are public in the built client. Never put a payment secret, database URI, or JWT secret in a `VITE_` variable.

## Atlas staging prerequisites

Complete these steps on the owner laptop only:

1. Create or designate a staging-only Atlas project/cluster and database. Use a database name such as `routewise_staging`; verify the URI database path and account before starting the API. Do not reuse a production URI or production database user.
2. Create a dedicated least-privilege staging database user and add only the owner laptop's current egress IP to the Atlas network access list. Avoid broad public IP allowlists.
3. Configure the staging `MONGO_URI` locally as a secret. Do not paste it into chat, source, logs, screenshots, issue comments, or this guide.
4. Confirm the laptop's DNS resolution and outbound TLS/network path to the Atlas SRV and node hosts. Investigate DNS resolver, VPN/proxy/firewall, clock, and certificate-chain issues locally; do not weaken TLS verification to work around failures.
5. Before any write test, confirm API `/api/ready` is healthy against the staging database and verify the selected database name. Keep seed and migration commands disabled until the owner explicitly approves the target and data plan.
6. Review the indexes declared by the Mongoose models against the staging database's existing indexes. In a read-only Atlas inspection, confirm required unique and compound indexes exist and that existing records do not conflict with unique constraints. If changes are needed, document a reviewed backup/rollback plan and apply index changes only with explicit owner approval; validate the resulting index definitions before E2E writes.

No staging connectivity or index state has been verified by this handoff.

## Remaining authenticated E2E checklist

- [ ] Resolve and record Atlas DNS/TLS connectivity from the owner laptop without exposing connection details.
- [ ] Verify `/api/health` and `/api/ready`, the expected staging database, and the reviewed index set.
- [ ] Create or configure a dedicated staging test operator and customer through the approved owner-controlled process; confirm role-based access and account isolation.
- [ ] Exercise customer registration/login/logout and protected-route behavior using cookie credentials and, where applicable, Bearer-token clients.
- [ ] Search trips, select and release seats, and verify reservation expiry, conflict handling, booking confirmation, and idempotent retries.
- [ ] Exercise food availability, preorder creation, status tracking, cancellation/refund synchronization, and operator/admin catalog, configuration, and order workflows.
- [ ] Exercise the Journey Companion checklist, guidance, timeline, map rendering, and food-order context on desktop and mobile layouts.
- [ ] Verify unauthorized cross-user access is denied and origin-guard behavior works for the configured staging frontend origin.
- [ ] Verify Razorpay sandbox success, failure, cancellation, and retry paths. Confirm no live payment keys are configured and no real payment is initiated.
- [ ] Capture sanitized test outcomes and remove staging test data using an owner-approved cleanup plan.

## Production deployment prerequisites

- Complete authenticated staging E2E and review the test report.
- Provision separate production infrastructure, database, network allowlist, least-privilege database identity, and backups/restore procedures.
- Generate production-only JWT and provider secrets; store them in the hosting platform's secret manager. Keep Razorpay in test mode until a separately approved live-payment readiness review.
- Set exact HTTPS `CLIENT_URL`, production `NODE_ENV`, `MONGO_URI`, backend `PORT`, and the frontend `VITE_API_URL`; set optional `API_URL` to the public API origin ending in `/api`.
- Configure HTTPS, CORS/origin policy, trusted proxy settings, frontend SPA fallback to `index.html`, health and readiness probes, logs/alerts, and rollback procedures.
- Review seed/migration/index operations and production data handling. Do not deploy or seed production as part of staging validation.

## Known limitations and cautions

- Atlas DNS/TLS connectivity has not been validated here. The owner laptop may have DNS, VPN/proxy, firewall, or certificate-chain issues that need local diagnosis.
- Refunds are simulated in application state; the application does not issue bank refunds through Razorpay.
- Payments are limited to Razorpay test mode and the local test-simulation path. No real-money payment flow is ready or authorized.
- Authenticated end-to-end testing against Atlas remains outstanding. The recorded test counts above do not cover the current expanded test set.
- The customer profile route remains a placeholder. Third-party geocoding/map availability and browser network policy may also affect location/map UI.
