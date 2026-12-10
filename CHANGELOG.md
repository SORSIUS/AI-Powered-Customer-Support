# Changelog

- Fixed PostgreSQL invitation lookup, private-by-default business discovery, post-commit S3 cleanup, and customer ticket channel enforcement. Kept guest chat entry points on customer-facing pages and moved Render migrations into the free service's startup command.

All notable changes to the Relaydesk platform are documented in this file.

## [2.0.0] - 2026-12-10

### Platform Expansion: Two-Sided Customer & Business Architecture
- **Customer Portal (`/customer/*`)**: Added a full authenticated Customer Portal on both Web (`apps/web`) and Mobile (`apps/mobile`) with Overview, Discover Businesses, My Tickets, Messages/Conversations, Support Calls, Notifications, Support History, My Profile, and Account Settings.
- **Registered Business Discovery Directory (`/businesses`, `/businesses/:slug`)**: Added public searchable & category-filtered directory and individual business profile pages displaying verified details, support hours, enabled channels, AI/live chat, ticket submission, and support call requests.
- **Onboarding & Authentication Redesign**: Replaced the single-path workspace creation gate with three explicit onboarding choices (*Continue as a Customer*, *Create a Business Workspace*, *Join an Existing Business Workspace*). Eliminated any dependency on the `your-business` placeholder slug and rejected reserved/placeholder slugs in workspace creation.
- **Business CRM (`/business/:slug/customers`)**: Added business-scoped customer directory and customer detail pages aggregating tickets, conversations, support call requests, and private internal CRM notes (`customer_notes`), strictly isolated per business.
- **Support Call Requests (`/customer/calls`, `/business/:slug/calls`)**: Implemented persistent call request lifecycle (`requested`, `accepted`, `scheduled`, `in_progress`, `completed`, `declined`, `cancelled`, `missed`) with agent assignment, meeting URLs, notes, and customer notifications.
- **Ticket Identifier Formatting**: Added concise customer-facing ticket references (`TKT-XXXX` using the final 4 characters of the internal UUID) across customer and business views while preserving the full 32-character internal ID in database/API routes and adding copy-to-clipboard for staff.
- **Team Invitations & Ownership Transfer**: Added persistent `business_invitations` supporting email-restricted and open expiring invitation codes, pending invitation listing, revocation, and secure owner-to-member ownership transfer.
- **Audit Logs**: Added `audit_logs` table and `/w/{workspace_id}/audit-logs` view for owner/administrator visibility.

### Infrastructure, Storage, Database & Security Hardening
- **Render Production Blueprint (`render.yaml`)**: Added Render Infrastructure-as-Code configuration (`relaydesk-db`, `relaydesk-api`, `relaydesk-web`) with `preDeployCommand: alembic upgrade head`, `/ready` health checks, `0.0.0.0:$PORT` binding, `--proxy-headers`, SPA fallback routing, and same-origin `/api/*` rewrite rules.
- **Database & RLS (`0005_platform_expansion.py`)**: Extended schema with customer ownership (`customer_user_id`), business metadata/visibility, calls, CRM notes, invitations, audit logs, and storage metadata. Added PostgreSQL `customer_scope` Row-Level Security policies (blocking internal staff `note` activities from customer RLS context) and `relay_customer` `NOTIFY` triggers for `/api/v1/customer/live` WebSockets. Normalized `postgres://`/`postgresql://` URLs to `postgresql+psycopg://` with connection pooling.
- **Persistent File & Vector Storage (`storage.py`, `rag.py`)**: Added S3-compatible object storage (SigV4) alongside durable PostgreSQL blob storage with SHA-256 checksums, MIME metadata, and orphan cleanup. Added durable PostgreSQL vector fallback (`chunks.embedding`) when `CHROMA_URL` is unset (`VECTOR_BACKEND=auto`) and optional `EMBEDDED_WORKER=true` mode.
- **Session & OAuth Security**: Added `HttpOnly` refresh cookies (`relay_refresh`) with origin checks and in-memory access token handling on Web while maintaining Bearer + SecureStore compatibility for Mobile. Extended Google OAuth `/auth/google/start` and `/exchange` with `intent` and validated relative `next` redirects (preventing open redirects). Disabled public Swagger/ReDoc in `production` and added security headers (`HSTS`, `X-Frame-Options`, `X-Content-Type-Options`, `X-Request-Id`).

### Testing & Documentation
- Added comprehensive multi-tenant isolation, RBAC, CRM privacy, invitation security, PostgreSQL vector isolation, and cookie session lifecycle tests in `backend/tests/test_multitenant_platform.py`.
- Updated Playwright end-to-end tests in `tests/web/workspace.spec.ts` to cover two-sided customer + business workflows.
- Added `DEPLOYMENT.md`, updated `.env.example`, and updated `README.md`.

### Known Limitations
- Support calls implement full request, scheduling, meeting-link, and status tracking workflows; native WebRTC audio/video media streams require external TURN/SFU credentials if embedded browser calling is added later.
- Local ONNX MiniLM embeddings require `onnxruntime` and >512 MB RAM; Render free-tier deployments default to `EMBEDDING_PROVIDER=openai` with `VECTOR_BACKEND=auto`.
