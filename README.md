<div align="center">

# 🚌 RouteWise India

### Smart Intercity Bus Booking & Journey Management Platform

A full-stack MERN platform integrating bus discovery, secure seat reservations, journey planning, en-route food pre-orders, and role-based transport operations.

![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=for-the-badge&logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express.js-5-000000?style=for-the-badge&logo=express)
![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=for-the-badge&logo=mongodb&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)
![Vercel](https://img.shields.io/badge/Vercel-000000?style=for-the-badge&logo=vercel)
![Render](https://img.shields.io/badge/Render-46E3B7?style=for-the-badge&logo=render&logoColor=black)

**[Live Application](https://routewise-india.vercel.app/) · [Backend API](https://routewise-india-klxr.onrender.com/api/health) · [API Documentation](https://routewise-india-klxr.onrender.com/api/docs) · [Repository](https://github.com/simonasingh22/RouteWise-India)**

![Deployment](https://img.shields.io/badge/Deployment-Live_Beta-success)
![Payments](https://img.shields.io/badge/Live_Payments-Disabled-orange)

</div>

> **Deployment Notice:** RouteWise India is available as a live beta application. Production payment processing and payment simulation are disabled. Booking and payment workflows have been exercised in staging, while additional live verification remains in progress.

---

## Table of Contents

- [Project Overview](#project-overview)
- [Problem Statement](#problem-statement)
- [Key Features](#key-features)
- [Role-Based Capabilities](#role-based-capabilities)
- [Technology Stack](#technology-stack)
- [System Architecture](#system-architecture)
- [Core Application Workflows](#core-application-workflows)
- [Engineering Highlights](#engineering-highlights)
- [Database Design](#database-design)
- [API Overview](#api-overview)
- [Security and Data Integrity](#security-and-data-integrity)
- [Testing and Verification](#testing-and-verification)
- [Live Deployment](#live-deployment)
- [Repository Structure](#repository-structure)
- [Local Installation](#local-installation)
- [Environment Variables](#environment-variables)
- [Payment Configuration](#payment-configuration)
- [Current Limitations](#current-limitations)
- [Future Roadmap](#future-roadmap)
- [Project Information](#project-information)

---

## Project Overview

RouteWise India is a full-stack intercity bus booking and journey management platform designed to connect passengers, transport operators, and platform administrators through a unified digital experience.

The platform extends conventional bus reservation systems by integrating location-aware trip discovery, interactive route visualization, secure seat inventory management, en-route food pre-orders, and a Smart Journey Companion.

Built using a modular MERN architecture, the application separates business responsibilities into dedicated backend modules while maintaining a centralized and consistent data model.

### Project Objectives

- Simplify intercity bus discovery and reservations.
- Improve seat availability and booking consistency.
- Provide passengers with structured journey information.
- Enable food pre-orders at supported intermediate stops.
- Centralize transport operations and administrative reporting.
- Support future integration with external bus inventory providers.

---

## Problem Statement

Traditional bus reservation systems frequently focus on ticket purchasing while providing limited support for the complete passenger journey.

Common challenges include:

- Fragmented route and trip information.
- Inconsistent seat availability during concurrent bookings.
- Limited visibility into boarding points and intermediate stops.
- Lack of integrated food pre-ordering during long-distance journeys.
- Disconnected operator and administrative workflows.
- Difficulties in maintaining consistent booking, payment, and cancellation records.

RouteWise India addresses these challenges through an integrated platform combining reservation management, journey assistance, food services, and operational controls.

---

## Key Features

| Feature | Description |
|---|---|
| Dynamic Trip Discovery | Search intercity journeys using origin, destination, date, and supported filters. |
| Location Autocomplete | Photon-powered location suggestions with manual-entry fallback. |
| Interactive Route Maps | Leaflet and OpenStreetMap visualization using available route coordinates. |
| Seat Reservation | Seat selection, temporary locking, and concurrency-aware inventory management. |
| Booking Management | Booking history, passenger details, PNR generation, and ticket information. |
| Payment Architecture | Server-validated payment workflows, sandbox integration, and development simulation. |
| Cancellation Management | Booking cancellation, seat restoration, and simulated refund-state tracking. |
| Food Pre-Orders | Order meals from eligible partners at supported intermediate stops. |
| Smart Journey Companion | Journey timeline, boarding guidance, food pickup reminders, and passenger checklist. |
| Operator Dashboard | Operator-scoped fleet, trip, booking, and food operations. |
| Admin Dashboard | Revenue metrics, passenger manifests, occupancy reports, and audit records. |
| Inventory Provider Abstraction | Local inventory implementation with an extension point for external providers. |

---

## Role-Based Capabilities

### Customer

- Register and authenticate securely.
- Search available intercity trips.
- Filter journeys by supported travel preferences.
- View route information and available stops.
- Select seats and provide passenger details.
- Access booking and ticket information.
- Manage eligible cancellations.
- Pre-order food at supported journey stops.
- View food order status and pickup instructions.
- Access the Smart Journey Companion.

### Transport Operator

- Access operator-scoped operational information.
- Manage supported fleet and trip workflows.
- Monitor assigned bookings and passenger manifests.
- Configure eligible food stops and partners.
- Manage food menus and order fulfillment.
- Record pay-at-pickup settlements.
- Review relevant operational and occupancy information.

### Administrator

- Monitor platform-wide operational metrics.
- Access fleet, trip, booking, and payment information.
- Review passenger manifests and occupancy reports.
- Manage supported food catalog and trip configurations.
- Monitor food fulfillment and reconciliation.
- Access audit trail records.
- Perform authorized administrative operations.

Some management capabilities are currently exposed through backend APIs rather than dedicated frontend interfaces.

---

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React 19, Vite 8, JavaScript |
| Styling | Tailwind CSS v4, Lucide React |
| Routing | React Router DOM v7 |
| API Communication | Axios |
| Backend | Node.js, Express.js 5 |
| Database | MongoDB, MongoDB Atlas |
| ODM | Mongoose |
| Authentication | JWT, bcryptjs, HttpOnly cookies |
| Maps | Leaflet, React Leaflet, OpenStreetMap |
| Geocoding | Photon |
| Payment Architecture | Razorpay sandbox integration, development simulation |
| API Documentation | Swagger, OpenAPI |
| Testing | Node.js built-in test runner |
| Frontend Deployment | Vercel |
| Backend Deployment | Render |
| Version Control | Git, GitHub |

---

## System Architecture

RouteWise India follows a modular monolith architecture with a separate React frontend and Express REST API.

```mermaid
flowchart TB
    C[Customer]
    O[Transport Operator]
    A[Administrator]

    C --> UI
    O --> UI
    A --> UI

    UI["React + Vite + Tailwind CSS<br/>Vercel"]
    UI -->|"HTTPS /api proxy"| API

    API["Express REST API<br/>Render"]

    API --> SEC["JWT Authentication<br/>RBAC and Security Middleware"]
    SEC --> MOD["Business Modules"]

    MOD --> TR["Trips and Routes"]
    MOD --> BK["Bookings and Seats"]
    MOD --> PY["Payments and Cancellations"]
    MOD --> FD["Food Pre-Orders"]
    MOD --> RP["Reports and Audit Logs"]

    TR --> INV["Inventory Provider"]
    INV --> LOCAL["Local Inventory"]
    INV -.-> EXT["Future External Inventory"]

    LOCAL --> DB
    BK --> DB
    PY --> DB
    FD --> DB
    RP --> DB

    DB[("MongoDB Atlas")]

    UI --> GEO["Photon Geocoding"]
    UI --> MAP["Leaflet and OpenStreetMap"]
```

### Architecture Principles

- Feature-oriented backend modules.
- REST-based frontend and backend communication.
- Centralized authentication and authorization.
- Server-side validation of sensitive operations.
- Explicit separation of development and deployment databases.
- Inventory-provider abstraction for future extensibility.

---

## Core Application Workflows

### 1. Bus Booking Lifecycle

```mermaid
flowchart LR
    A[Search Trips] --> B[Select Trip]
    B --> C[Select Seats]
    C --> D[Temporary Seat Lock]
    D --> E[Passenger Details]
    E --> F[Server-Side Fare Validation]
    F --> G[Payment Initiation]
    G --> H{Payment Verified?}
    H -->|Yes| I[Confirmed Booking]
    I --> J[PNR and Ticket]
    H -->|No| K[Failure or Recovery]
    K --> L[Seat Release or Reconciliation]
```

The booking workflow uses server-side fare calculation, temporary seat locks, payment verification, and idempotency controls to reduce inconsistent reservation states.

Payment-dependent booking confirmation is currently unavailable in the live deployment because payment capabilities are disabled.

### 2. En-Route Food Pre-Orders

Passengers with eligible confirmed bookings can browse food options at supported intermediate stops.

```mermaid
flowchart LR
    A[Eligible Booking] --> B[Select Food Stop]
    B --> C[Select Partner and Menu]
    C --> D[Validate Pickup Cutoff]
    D --> E[Place Food Order]
    E --> F[Pending]
    F --> G[Accepted]
    G --> H[Preparing]
    H --> I[Ready for Pickup]
    I --> J[Payment Recorded or Waived]
    J --> K[Picked Up]
    F --> L[Rejected or Cancelled]
```

Food order capabilities include:

- Stop-specific partner and menu availability.
- Server-side pricing and quantity validation.
- Pickup cutoff enforcement.
- Pay-at-pickup payment tracking.
- Controlled fulfillment transitions.
- Order history and pickup instructions.
- Parent booking and trip cancellation synchronization.
- Reconciliation support for interrupted cancellation synchronization.

The full fulfillment lifecycle is implemented, with final end-to-end staging verification still pending.

### 3. Smart Journey Companion

The Smart Journey Companion consolidates passenger journey information into a dedicated workspace.

It provides:

- Boarding and dropping point information.
- Scheduled journey timeline.
- Intermediate stop information.
- Food pickup schedules and reminders.
- Passenger preparation checklist.
- Booking status awareness.
- Indian Standard Time formatting for overnight journeys.
- Route visualization when suitable coordinates are available.

Journey information is schedule-based and does not represent live vehicle GPS tracking.

---

## Engineering Highlights

### Booking and Inventory Integrity

- Conditional seat locking to reduce concurrent reservation conflicts.
- Expired-lock handling.
- Server-authoritative fare calculation.
- Payment and booking reconciliation.
- Idempotency controls for supported operations.
- Seat restoration during eligible cancellation workflows.

### Modular Inventory Architecture

The inventory layer separates booking operations from the underlying inventory source.

```mermaid
flowchart TD
    A[Trip and Booking Modules] --> B[Inventory Registry]
    B --> C[Inventory Provider Interface]
    C --> D[Local Inventory Provider]
    C -.-> E[External Inventory Provider]
    D --> F[(MongoDB)]
    E -.-> G[Future ETS Integration]
```

Local inventory is implemented. The external provider is an extension point and is not connected to a commercial bus inventory service.

### Food Order Consistency

- Booking ownership and eligibility checks.
- Server-side menu price snapshots.
- Controlled order status transitions.
- Pickup payment requirements.
- Idempotent order creation.
- Durable cancellation reconciliation.
- Operator-scoped management controls.

### Date and Time Handling

- UTC-based backend date storage.
- Explicit Asia/Kolkata presentation for journey-related times.
- Overnight journey date handling.
- Consistent food pickup and cutoff calculations.

---

## Database Design

The application uses 14 Mongoose models representing its primary business entities.

| Collection | Responsibility |
|---|---|
| users | Customer, operator, and administrator accounts |
| operators | Transport operator information |
| buses | Fleet and vehicle configuration |
| routes | Journey routes and intermediate stops |
| trips | Scheduled journeys |
| seats | Seat inventory and reservation state |
| bookings | Passenger reservations and PNR information |
| payments | Payment and settlement records |
| cancellations | Cancellation and refund tracking |
| foodstops | Eligible food pickup stops |
| foodpartners | Food service providers |
| foodmenuitems | Partner menu items and pricing |
| foodorders | Passenger food orders and fulfillment history |
| auditlogs | Administrative and operational audit records |

The deployment database was initialized with:

- **14 application collections**
- **77 declared schema indexes**
- **91 total indexes**, including MongoDB document ID indexes

Indexes support uniqueness constraints, query performance, compound lookups, and supported idempotency guarantees.

For additional information, see [Database Schema](docs/database_schema.md).

---

## API Overview

The backend exposes REST APIs under the `/api` prefix.

| API Group | Responsibility |
|---|---|
| `/api/auth` | Registration, login, session, and password operations |
| `/api/users` | Authorized user operations |
| `/api/operators` | Transport operator operations |
| `/api/buses` | Fleet management |
| `/api/routes` | Route and stop management |
| `/api/trips` | Trip search and scheduling |
| `/api/seats` | Seat inventory and locking |
| `/api/bookings` | Booking lifecycle management |
| `/api/payments` | Payment configuration and verification |
| `/api/cancellations` | Cancellation and refund-state operations |
| `/api/food` | Food catalog, pre-orders, and fulfillment |
| `/api/reports` | Administrative and operational reports |
| `/api/audit-logs` | Authorized audit trail access |
| `/api/health` | API liveness |
| `/api/ready` | Database readiness |
| `/api/docs` | Swagger API documentation |

### API Documentation

- Local: http://localhost:5000/api/docs
- Deployed: https://routewise-india-klxr.onrender.com/api/docs

Swagger documentation coverage is partial. The deployed Swagger server URL may require configuration through `API_URL`.

---

## Security and Data Integrity

RouteWise India implements multiple application-level security controls.

| Security Control | Implementation |
|---|---|
| Password Protection | bcrypt hashing with 12 salt rounds |
| Authentication | JWT-based authentication |
| Session Protection | HttpOnly cookies with Secure enabled in production |
| Authorization | Role-based access control |
| Operator Isolation | Operator-scoped resource access |
| Origin Validation | Origin and Referer checks for applicable unsafe requests |
| API Protection | Rate limiting and Helmet security headers |
| CORS | Configured frontend origin |
| Input Validation | Server-side business and request validation |
| Payment Integrity | Server-side signature and amount verification |
| Booking Integrity | Conditional seat locks and reconciliation controls |
| Database Security | Dedicated database credentials and restricted Atlas network access |
| Startup Safety | Database connection required before server startup |
| Auditability | Operational audit logging |
| Error Handling | Sanitized production error responses |

Production payment simulation is disabled.

Secrets, database credentials, and private administrator passwords must never be committed to version control.

These controls do not constitute an independent security certification. Further security hardening and cross-tenant verification remain planned.

---

## Testing and Verification

The application uses Node.js built-in testing tools for backend and frontend regression checks.

### Latest Pre-Deployment Regression Results

| Verification | Result |
|---|---|
| Backend regression suite | 28 test files, 0 failed |
| Frontend automated tests | 246 passed, 0 failed |
| Frontend production build | Successful |
| Frontend lint | 0 errors, 27 existing warnings |
| Git diff validation | Passed |

### Covered Areas

- Authentication and authorization.
- Trip search and filter handling.
- Seat reservation concurrency.
- Payment lifecycle and reconciliation.
- Cancellation authorization.
- Food order eligibility and state transitions.
- Food cancellation synchronization.
- Operator resource isolation.
- Journey Companion helper logic.
- Date and time formatting.
- Application startup and database configuration.

### Browser and Deployment Verification

| Workflow | Verification Status |
|---|---|
| Staging customer registration and login | Verified |
| Staging booking and simulated payment | Verified |
| Staging passenger food pre-order | Verified |
| Staging Journey Companion | Verified |
| Staging admin and operator dashboards | Verified |
| Full food fulfillment lifecycle | Final verification pending |
| Live frontend and API connectivity | Verified |
| Live database readiness | Verified |
| Live administrator authentication | Verified |
| Live administrator session persistence | Verified |
| Live administrator logout and protected routes | Verified |
| Live payment capability restrictions | Verified |
| Live customer and operator workflows | Additional verification pending |

Automated regression results describe the pre-deployment test run, not continuous monitoring or complete production certification.

---

## Live Deployment

| Service | Platform | Status |
|---|---|---|
| Frontend | Vercel | Live |
| Backend | Render | Live |
| Database | MongoDB Atlas | Connected |
| Administrator Authentication | JWT | Verified |
| Razorpay Payments | Not configured | Disabled |
| Production Payment Simulation | Disabled by environment | Disabled |

### Live URLs

| Resource | Link |
|---|---|
| Application | [Open RouteWise India](https://routewise-india.vercel.app/) |
| Backend | [Render API](https://routewise-india-klxr.onrender.com/) |
| Health Check | [API Health](https://routewise-india-klxr.onrender.com/api/health) |
| Readiness Check | [API Readiness](https://routewise-india-klxr.onrender.com/api/ready) |
| Swagger | [API Documentation](https://routewise-india-klxr.onrender.com/api/docs) |

### Deployment Architecture

```mermaid
flowchart LR
    U[Browser] --> V["Vercel<br/>React SPA"]
    V -->|"/api/* HTTPS Proxy"| R["Render<br/>Express API"]
    R -->|"Authenticated TLS Connection"| M[("MongoDB Atlas")]
```

### Vercel Configuration

- Root directory: `client`
- Framework: Vite
- Install command: `npm ci`
- Build command: `npm run build`
- Output directory: `dist`
- API base URL: `/api`
- SPA fallback and API rewrites: `client/vercel.json`

### Render Configuration

- Root directory: `server`
- Runtime: Node.js 24.10.0
- Build command: `npm ci`
- Start command: `npm start`
- Environment: `production`
- Health check path: `/api/ready`

### MongoDB Atlas

- Separate deployment database.
- Dedicated application database user.
- Restricted network access.
- TLS-enabled connections.
- Explicit collection and index provisioning.

Render free-tier services may experience cold-start delays after inactivity.

---

## Repository Structure

```text
RouteWise-India/
├── client/
│   ├── src/
│   │   ├── components/
│   │   ├── context/
│   │   ├── pages/
│   │   ├── services/
│   │   ├── utils/
│   │   └── App.jsx
│   ├── tests/
│   ├── .env.example
│   ├── index.html
│   ├── package.json
│   ├── vercel.json
│   └── vite.config.js
│
├── server/
│   ├── config/
│   ├── middleware/
│   ├── modules/
│   │   ├── auth/
│   │   ├── users/
│   │   ├── operators/
│   │   ├── buses/
│   │   ├── routes/
│   │   ├── trips/
│   │   ├── seats/
│   │   ├── bookings/
│   │   ├── payments/
│   │   ├── cancellations/
│   │   ├── food/
│   │   └── reports/
│   ├── services/
│   │   └── inventory/
│   ├── seeds/
│   ├── tests/
│   ├── utils/
│   ├── .env.example
│   ├── package.json
│   └── server.js
│
├── docs/
│   ├── HANDOFF_GUIDE.md
│   ├── database_schema.md
│   └── technical_report.md
├── .gitignore
└── README.md
```

---

## Local Installation

### Prerequisites

- Node.js 24.x recommended (24.10.0 used for deployment).
- npm.
- Git.
- MongoDB local installation or MongoDB Atlas account.
- Internet access for optional mapping and geocoding services.

### 1. Clone Repository

```bash
git clone https://github.com/simonasingh22/RouteWise-India.git
cd RouteWise-India
```

### 2. Backend Setup

```bash
cd server
npm ci
```

Create the environment file.

**Windows PowerShell:**

```powershell
Copy-Item .env.example .env
```

**Linux/macOS:**

```bash
cp .env.example .env
```

Configure the required environment variables using an isolated development database.

Generate a secure JWT secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Start the backend:

```bash
npm run dev
```

Backend URL: http://localhost:5000

### 3. Frontend Setup

Open another terminal from the repository root.

```bash
cd client
npm ci
```

**Windows PowerShell:**

```powershell
Copy-Item .env.example .env
```

**Linux/macOS:**

```bash
cp .env.example .env
```

Set the frontend API base URL:

```env
VITE_API_URL=/api
```

Start the frontend:

```bash
npm run dev
```

Frontend URL: http://localhost:5173

### 4. Optional Demo Data

The repository includes a seed command for local demonstration data.

```bash
cd server
npm run seed
```

> Run the seed command only after reviewing its implementation and confirming that `MONGO_URI` targets an isolated disposable development database. Never run it against the live deployment database.

For Atlas connections, automatic collection and index creation is disabled. Required collections and indexes must be provisioned through a reviewed initialization process.

### 5. Run Tests

Backend:

```bash
cd server
npm test
```

Frontend, from the repository root:

```bash
cd client
npm test
npm run lint
npm run build
```

---

## Environment Variables

Use `server/.env.example` and `client/.env.example` as configuration references.

### Backend

| Variable | Description |
|---|---|
| `PORT` | Local API port; hosting platform may supply it |
| `NODE_ENV` | Application environment |
| `MONGO_URI` | MongoDB connection URI with explicit database name |
| `CLIENT_URL` | Exact frontend origin |
| `JWT_SECRET` | Secure secret of at least 32 UTF-8 bytes |
| `JWT_EXPIRES_IN` | JWT lifetime, such as `7d` |
| `JWT_COOKIE_EXPIRES_IN` | Cookie lifetime in days |
| `API_URL` | Optional public API base URL for Swagger |
| `RAZORPAY_KEY_ID` | Optional Razorpay test key ID |
| `RAZORPAY_KEY_SECRET` | Optional Razorpay test secret |

Example local configuration:

```env
PORT=5000
NODE_ENV=development
MONGO_URI=mongodb://127.0.0.1:27017/routewise_dev
CLIENT_URL=http://localhost:5173
JWT_SECRET=replace_with_a_generated_secure_secret
JWT_EXPIRES_IN=7d
JWT_COOKIE_EXPIRES_IN=7
```

Replace the JWT placeholder with a securely generated value before starting the application.

For MongoDB Atlas, explicitly specify the intended database and authentication source where applicable.

### Frontend

| Variable | Description |
|---|---|
| `VITE_API_URL` | API base URL, normally `/api` |
| `VITE_RAZORPAY_KEY_ID` | Optional public Razorpay test key ID |

```env
VITE_API_URL=/api
```

Frontend environment variables are included in the client build. Never place private credentials in `VITE_` variables.

---

## Payment Configuration

RouteWise India includes payment architecture for controlled development and sandbox testing.

| Payment Capability | Local/Staging | Live Deployment |
|---|---|---|
| Instant Test Payment | Available in development/test | Disabled |
| Razorpay Sandbox | Requires test credentials | Not configured |
| Real Payment Processing | Not supported for this release | Disabled |
| Refund Tracking | Simulated state updates | No real bank refunds |
| Food Pay-at-Pickup | Implemented | Additional live verification pending |

### Razorpay Sandbox Setup

Optional backend configuration:

```env
RAZORPAY_KEY_ID=rzp_test_your_key
RAZORPAY_KEY_SECRET=your_test_secret
```

Optional frontend configuration:

```env
VITE_RAZORPAY_KEY_ID=rzp_test_your_key
```

Use Razorpay test credentials only.

The backend verifies payment callback signatures using HMAC-SHA256 and validates payment-related business data before confirming eligible bookings.

Development payment simulation is separate from Razorpay and does not contact the payment provider.

The current application does not issue actual bank refunds.

---

## Current Limitations

- The live deployment is a beta release, not a fully validated commercial ticketing service.
- Real payment processing is disabled.
- Refunds are represented through simulated application state updates.
- External commercial bus inventory integration is not configured.
- Journey Companion information is schedule-based rather than live GPS tracking.
- Route visualization depends on available coordinates and mapping services.
- Photon availability and rate limits may affect location suggestions.
- Some administrative management capabilities remain API-only.
- Customer profile editing remains limited.
- Swagger coverage and deployed server URL configuration require improvement.
- Authenticated API cache-control hardening remains planned.
- Existing dependency advisories and frontend lint/build warnings require review.
- Complete live customer, operator, food fulfillment, and cancellation workflows require additional verification.

---

## Future Roadmap

- Complete live customer and operator workflow verification.
- Finalize food fulfillment and cancellation lifecycle testing.
- Expand dedicated administrative management interfaces.
- Verify cross-operator isolation using multiple operator fixtures.
- Improve API documentation coverage.
- Strengthen authenticated API cache-control policies.
- Improve frontend bundle splitting and performance.
- Review remaining dependency advisories.
- Integrate authorized external bus inventory providers.
- Introduce real-time journey tracking when reliable GPS data is available.
- Evaluate production payment readiness through a separate security and integration review.

---

## Project Information

| Attribute | Details |
|---|---|
| Project | RouteWise India |
| Category | Full-Stack Travel Technology Platform |
| Architecture | MERN Modular Monolith |
| Language | JavaScript |
| Database | MongoDB |
| Deployment | Vercel, Render, MongoDB Atlas |
| Repository | [simonasingh22/RouteWise-India](https://github.com/simonasingh22/RouteWise-India) |
| Status | Live Beta |

### Additional Documentation

- [Project Handoff Guide](docs/HANDOFF_GUIDE.md)
- [Database Schema](docs/database_schema.md)
- [Technical Report](docs/technical_report.md)

### Acknowledgements

RouteWise India builds upon the existing bus booking project and extends its functionality through journey assistance, mapping, food pre-orders, inventory abstraction, and deployment improvements.

---

<div align="center">

**RouteWise India**

Connecting Passengers, Journeys and Transport Operations.

Built with the MERN Stack.

[Live Application](https://routewise-india.vercel.app/) · [GitHub Repository](https://github.com/simonasingh22/RouteWise-India)

</div>
