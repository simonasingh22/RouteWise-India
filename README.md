# 🚌 Bus Booking Management System

A production-ready, full-stack Bus Booking Management System built on the MERN stack (MongoDB, Express, React, Node.js) with JavaScript only.

---

## 📋 Project Status

| Phase | Description | Status |
|-------|-------------|--------|
| 1 | Project Setup & Scaffolding | ✅ Complete |
| 2 | Database Design & Schemas | ✅ Complete |
| 3 | Backend Foundation & Middleware | ✅ Complete |
| 4 | Authentication & Authorization | ✅ Complete |
| 5 | Operator & Bus Management APIs | ✅ Complete |
| 6 | Routes, Stops & Trip Scheduling | ✅ Complete |
| 7 | Customer Frontend – Landing & Search | ✅ Complete |
| 8 | Seat Selection & Booking Workflow | ✅ Complete |
| 9 | Razorpay Payment Integration | ✅ Complete |
| 10 | Booking History, Cancellation & Refunds | ✅ Complete |
| 11 | Admin Dashboard & Reports | ✅ Complete |
| 12 | Tests, Security & Documentation | ✅ Complete |

---

## 🛠️ Tech Stack

**Frontend:** React 19 · Vite 8 · Tailwind CSS v4 · React Router DOM v7 · Axios · Lucide React · React Hook Form
**Backend:** Node.js · Express.js · Mongoose · JWT · bcryptjs · Razorpay (test mode)  
**Database:** MongoDB (local or Atlas free tier)  
**Docs:** Swagger/OpenAPI  
**Testing:** Node.js built-in `node:test` (backend and frontend helper tests)

---

## 🚀 Local Setup

### Prerequisites

- Node.js 20.19+ or 22.12+ (required by the current Vite toolchain)
- MongoDB running locally OR MongoDB Atlas account (free tier)
- npm ≥ 9

### 1. Clone the repository

```bash
git clone https://github.com/simonasingh22/Bus-Booking-Management-System
cd busbooking
```

### 2. Backend setup

```bash
cd server
cp .env.example .env
# Edit .env with your MongoDB URI and other values
npm install
npm run dev
```

For local development, the server starts at: `http://localhost:5000`
API Docs: `http://localhost:5000/api/docs`  
Health check: `http://localhost:5000/api/health`
Readiness check: `http://localhost:5000/api/ready` (returns 503 until MongoDB is connected)

### 3. Frontend setup

```bash
cd client
cp .env.example .env
# Edit .env if needed
npm install
npm run dev
```

Client starts at: `http://localhost:5173`

### 4. Tests and quality checks

Run the backend test suite from `server/`. The runner executes each built-in Node test file in an isolated worker thread and reports each file's test results:

```bash
npm test
```

Run the frontend helper tests, production build, and lint checks from `client/`:

```bash
npm test
npm run build
npm run lint
```

Lint may report existing warnings; fix any errors before considering a change complete.

## Deployment preparation

The repository does not include provider-specific deployment configuration. Deploy the app as three parts: a Node.js API, a static Vite frontend, and MongoDB. Build the frontend with `npm run build` in `client/`; the static output is `client/dist`. Start the backend with `npm start` in `server/`; it listens on the host-provided `PORT`.

Configure the static frontend host to serve `index.html` as the fallback for client-side routes, while keeping `/api` requests pointed at the backend API.

Configure these variables in the deployment platform's secret/environment settings; do not commit their values:

| Service | Variables | Guidance |
| --- | --- | --- |
| Backend | `MONGO_URI`, `JWT_SECRET`, `CLIENT_URL`, `NODE_ENV` | Set `NODE_ENV=production`, use the exact HTTPS frontend origin for `CLIENT_URL`, and use a generated JWT secret of at least 32 UTF-8 bytes. |
| Backend docs | `API_URL` | Optional public API base URL ending in `/api`; when set, Swagger points to the deployed API instead of localhost. |
| Backend payment | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Use Razorpay **test-mode** credentials only. Keep the secret on the backend. |
| Frontend build | `VITE_API_URL`, `VITE_RAZORPAY_KEY_ID` | Set `VITE_API_URL` to the backend URL ending in `/api`. The Razorpay key ID is public and must be a test key. |

`PORT`, `JWT_EXPIRES_IN`, and `JWT_COOKIE_EXPIRES_IN` can be set as needed. The browser uses credentialed requests, so serve both frontend and backend over HTTPS and configure `CLIENT_URL` to exactly match the frontend origin. Use `/api/health` for process liveness and `/api/ready` for deployment readiness; readiness returns HTTP 503 until MongoDB is connected. The API does not expose database host details in either response.

For unsafe requests without a Bearer token, the API validates any `Origin` or `Referer` against `CLIENT_URL` and rejects cookie-authenticated requests with neither header. Non-browser API clients should authenticate with a Bearer token.

The seed command is for local/demo data. Do not run it against a production database without reviewing the seed records and arranging secure administrator credentials. The production payment flow remains test-mode only, and refunds are simulated.

No provider account, deployment target, production MongoDB connection, or deployment credentials are configured in this checkout, so no external deployment has been performed.

---

## 🔐 Demo Credentials (after seeding)

| Role | Email | Password |
|------|-------|----------|
| Admin | admin@busbooking.com | Admin@123456 |
| Operator | operator@travels.com | Operator@123 |
| Customer | john@example.com | Customer@123 |

---

## 📁 Project Structure

```
busbooking/
├── server/
│   ├── config/          # DB, Swagger config
│   ├── middleware/       # Auth, RBAC, error handler
│   ├── modules/          # Feature modules (auth, buses, trips…)
│   ├── utils/            # PNR generator, helpers
│   ├── seeds/            # Demo seed data
│   └── server.js         # Express entry point
│
├── client/
│   ├── src/
│   │   ├── components/   # Shared UI components
│   │   ├── pages/        # Route-level pages
│   │   ├── context/      # Auth context
│   │   ├── services/     # Axios API calls
│   │   └── App.jsx
│   └── index.html
│
├── .gitignore
└── README.md
```

---

## 🌍 Environment Variables

See `server/.env.example` and `client/.env.example` for all required variables.

**Never commit `.env` files to git.**

---

## 💳 Payment (Razorpay TEST MODE)

This project uses **Razorpay test mode only**. No real money is ever charged.

Add your test keys to `server/.env`:
```
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
```

Add the public key ID to `client/.env`:
```
VITE_RAZORPAY_KEY_ID=rzp_test_...
```

### Razorpay sandbox test steps

1. Create a Razorpay account in **Test Mode** and generate a test key pair.
2. Put the key ID and secret only in `server/.env` as `RAZORPAY_KEY_ID` and
   `RAZORPAY_KEY_SECRET`. Put only the public `rzp_test_...` key ID in
   `client/.env` as `VITE_RAZORPAY_KEY_ID`.
3. Start MongoDB, the backend, and the frontend:
   ```
   cd server
   npm install
   npm run seed
   npm start

   cd ../client
   npm install
   npm run dev
   ```
4. Sign in, select seats, and choose **Razorpay Test Gateway** (not
   **Instant Test Payment**). The checkout modal must use a `rzp_test_...` key.
5. Complete checkout with Razorpay's published test card/UPI details. The
   frontend sends the callback values to `POST /api/payments/verify`; the
   backend verifies `HMAC-SHA256(order_id|payment_id)` before the booking is
   confirmed.
6. To test a failed or cancelled checkout, close the Razorpay modal or use a
   failed sandbox instrument. No confirmed booking, captured payment, or
   permanently consumed seat should be created.
7. Retry the same callback or verification request. It must remain idempotent
   and reuse the existing payment record.
8. **Instant Test Payment** is a separate local simulation path. It does not
   contact Razorpay, uses `gateway: test_simulation`, and is useful when no
   sandbox credentials are configured.

The backend never trusts a frontend success callback by itself. Razorpay test
credentials must remain environment variables; never commit the secret or use
`rzp_live_` keys. Refunds are simulated locally by updating the payment refund
state and do not call a Razorpay refund API.

---

## ⚠️ Known Limitations

- This repository includes the customer booking flow, operator/admin dashboards, security controls, API documentation, and automated tests described above. Some account profile and refund-provider capabilities remain limited as described below.
- Payment integration is test mode only – never use live keys.
- Refunds are simulated locally (status updates); the application does not issue bank refunds through Razorpay.
- The customer profile route is a placeholder and does not yet provide profile editing.

---

## 📄 License

MIT © ALGIONS AI LABS PRIVATE LIMITED
