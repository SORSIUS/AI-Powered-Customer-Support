# Relaydesk Production Deployment & Operations Guide

## 1. Architecture Overview

Relaydesk is a two-sided, multi-tenant customer support platform connecting customers and registered businesses over a unified FastAPI backend and PostgreSQL database:

- **Frontend (`relaydesk-web`)**: React 19 + Vite SPA deployed as a Render Static Site. Routes `/api/*`, `/health`, and `/ready` are rewritten same-origin to `relaydesk-api` so `HttpOnly` refresh cookies work across browsers without third-party cookie restrictions, and `/*` falls back to `/index.html` for SPA routing.
- **Backend (`relaydesk-api`)**: FastAPI Python web service (`uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips="*"`).
- **Database (`relaydesk-db`)**: Render Managed PostgreSQL 17 with Row-Level Security (`FORCE ROW LEVEL SECURITY`) on tenant-owned and customer-scoped tables.
- **Vector Store (`VECTOR_BACKEND`)**: Uses ChromaDB when `CHROMA_URL` is configured, or automatically stores embeddings durably in PostgreSQL (`chunks.embedding`) when `CHROMA_URL` is unset (`VECTOR_BACKEND=auto`).
- **Document & Attachment Storage (`STORAGE_BACKEND`)**: Uses S3-compatible object storage (AWS S3, Cloudflare R2, MinIO, Backblaze B2) via SigV4 when `S3_BUCKET` and keys are set, or durable PostgreSQL storage (`documents` / `messages` with checksums and MIME metadata) when unset.
- **Background Worker (`EMBEDDED_WORKER`)**: Standalone `python -m app.worker` (for Docker Compose or multi-instance Render Worker) or `EMBEDDED_WORKER=true` inside `relaydesk-api` for single-instance Render deployments.
- **Mobile (`apps/mobile`)**: Expo / React Native client targeting the same `/api/v1` REST and WebSocket endpoints.

---

## 2. Render Blueprint Deployment (`render.yaml`)

1. Connect the GitHub repository (`SORSIUS/AI-Powered-Customer-Support`) in the [Render Dashboard](https://dashboard.render.com/) via **New → Blueprint** (it reads `render.yaml` from the repository root).
2. Review the blueprint resources:
   - `relaydesk-db`: Managed PostgreSQL (`relay`, user `relay`).
   - `relaydesk-api`: Python 3.12 Web Service (`rootDir: backend`, migrations in the start command, `healthCheckPath: /ready`).
   - `relaydesk-web`: Static Site (`apps/web/dist`) with SPA and API rewrite rules.
3. For an approval-gated release, set **Auto-Deploy** to **Off** on any existing services and review Blueprint auto-sync before merging the release branch.
4. Configure the required `sync: false` secrets in Render before triggering the first deploy:
   - `WEB_URL`: Public HTTPS origin of `relaydesk-web`, e.g. `https://relaydesk-web.onrender.com`
   - `CORS_ORIGINS`: Comma-separated allowed origins, e.g. `https://relaydesk-web.onrender.com`
   - `LLM_API_KEY`: Groq or OpenAI-compatible API key
   - `EMBEDDING_API_KEY`: OpenAI-compatible embedding key (when `EMBEDDING_PROVIDER=openai`)
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (optional, for Google OAuth)
   - `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` (optional, for password recovery and invitation emails)
   - `S3_BUCKET`, `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (optional, for external S3-compatible object storage)
5. If Render assigns a unique hostname suffix to `relaydesk-api` (for example `relaydesk-api-abcd.onrender.com`), update the `/api/*`, `/health`, and `/ready` rewrite destinations in `render.yaml` (or in the Render Static Site **Redirects/Rewrites** settings) to point to that exact backend hostname.
6. Verify deployment health:
   - `GET https://<web-or-api-host>/health` returns `{"status":"ok",...}`
   - `GET https://<web-or-api-host>/ready` returns `{"status":"ready",...}`

### Render Plan & Scaling Limitations

- **Free PostgreSQL**: Render free-tier PostgreSQL databases expire after 30 days. Upgrade to a paid PostgreSQL plan for long-term production retention and automated daily backups.
- **Cold Starts**: Render free web services spin down after inactivity, causing an initial 30–50s cold start on the first request.
- **Embedded Worker vs Dedicated Worker**: `EMBEDDED_WORKER=true` runs document ingestion and push delivery in a background thread inside `relaydesk-api`. If scaling `relaydesk-api` horizontally across multiple instances, deploy a dedicated Render Background Worker (`python -m app.worker`) and set `EMBEDDED_WORKER=false` on the web instances (both use `FOR UPDATE SKIP LOCKED` for safety).
- **Local MiniLM vs Remote Embeddings**: Free/Starter Render instances have 512 MB RAM; `render.yaml` defaults to `EMBEDDING_PROVIDER=openai` + `VECTOR_BACKEND=auto` (PostgreSQL vector storage) to stay well within 512 MB RAM. To run local ONNX MiniLM + ChromaDB, use Docker Compose or a Render Docker service + Private Service with sufficient RAM and persistent disks.

---

## 3. Google OAuth 2.0 Production Configuration

1. Open [Google Cloud Console → APIs & Services → Google Auth platform](https://console.cloud.google.com/auth/overview).
2. Under **Branding**: set Application Name (`Relaydesk`), User Support Email, and Authorized Domains (`onrender.com` or your custom domain).
3. Under **Audience**: set User Type to **External** and publish the app to **In production** (if left in *Testing*, only explicitly listed test users can sign in).
4. Under **Clients → Create Client → Web application**:
   - **Authorized JavaScript origins**:
     - Production web origin: `https://<your-web-domain>` (e.g. `https://relaydesk-web.onrender.com`)
     - Local development: `http://localhost:5173`, `http://localhost:8080`
   - **Authorized redirect URIs**:
     - Production callback (same-origin via rewrite): `https://<your-web-domain>/api/v1/auth/google/callback`
     - (Or direct API callback if not using rewrite): `https://<your-api-domain>/api/v1/auth/google/callback`
     - Remove temporary ngrok/dev tunnel URLs from production OAuth clients or separate dev and prod OAuth clients.
5. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` (matching the exact production URI above) in Render environment variables.
6. Verify scopes: only `openid email profile` are requested (no sensitive/restricted Google Workspace scopes requiring full app verification).

---

## 4. Database Migrations, Backup, & Rollback

### Migrations

- Migrations are managed with Alembic in `backend/migrations/versions/`.
- The free Render service runs `alembic upgrade head` before starting Uvicorn. A PostgreSQL advisory lock serializes concurrent migrations, and migration failure stops startup.
- Workspaces created before migration 0005 remain unlisted and keep their direct support links. An owner can publish them in Settings. If an earlier copy of migration 0005 was already applied, review directory visibility manually because the old default marked every workspace public.
- Never run destructive resets (`DROP TABLE`, `truncate`) in production. All schema changes must be forward-only or carefully backfilled.

### Backup & Recovery

- On Render Managed PostgreSQL (paid plans), automated daily snapshots and Point-in-Time Recovery (PITR) are managed in the Render Dashboard.
- Before applying schema migrations manually, take an on-demand backup:
  ```sh
  pg_dump "$PG_DSN" --format=custom --file="relaydesk-backup-$(date +%Y%m%d%H%M%S).dump"
  ```
- Set `PG_DSN` and `TARGET_PG_DSN` to private libpq connection strings with the `postgresql://` scheme. Use a backup role that can read all tenant data and a restore role that can recreate the required objects. Keep dump files encrypted and outside Git.
- Restore into a freshly provisioned database with `pg_restore --exit-on-error --dbname="$TARGET_PG_DSN" relaydesk-backup.dump`. Compare the Alembic revision, representative row counts and row-level security policies before switching traffic. Back up Chroma and object storage separately when configured.

### Rollback Procedures

1. **Application Rollback**: In Render Dashboard → Service → **Events / Deploys**, click **Rollback to this deploy** on the last known good build.
2. **Environment Variable Rollback**: Restore previous environment variables in Render Dashboard → **Environment** and trigger a manual restart/deploy.
3. **Database Migration Compatibility**: Rolling back application code does **not** automatically revert PostgreSQL schema migrations. Write additive migrations (`nullable=True` or `server_default`) so previous app releases remain schema-compatible during rollbacks. Only run `alembic downgrade -1` manually after verifying data safety.
4. **Object Storage**: Never delete S3 buckets or persistent PostgreSQL volumes during code rollbacks.

---

### Mobile release verification

Set `EXPO_PUBLIC_API_URL` to the public HTTPS API origin in the EAS **production** environment. The production profile rejects a missing or loopback endpoint. Confirm a signed Android and iOS build against staging before release, including Google return-to-app, push registration and delivery, a ticket update in both directions, and launch after signing out. Exporting the JavaScript bundle checks bundling only.

### HTTPS staging and signed Android preview

- Give staging its own Compose project, database, and volumes. Bind the web service to a separate loopback port (for example, `WEB_BIND=127.0.0.1:18080`). Put its private environment file outside Git. Test with synthetic data.
- Use the same staging HTTPS origin for the web app, `WEB_URL`, and the EAS **preview** variable `EXPO_PUBLIC_API_URL`. Add the exact `https://<staging-host>/api/v1/auth/google/callback` URI to the Google Web OAuth client and set it as the staging backend's `GOOGLE_REDIRECT_URI`. API readiness must pass over HTTPS before building.
- The existing `preview` profile builds a signed Android APK using the Expo project’s Android credentials. From `apps/mobile`, run `eas build --platform android --profile preview`. The preview environment needs the public EAS project ID and the Firebase `GOOGLE_SERVICES_JSON` file. Expo uses the separately uploaded FCM v1 service account key for delivery. Windows and CI should use Node 22 or newer with the patched build tools.
- On Android, sign in with Google and open a staging business workspace. Enable push in **Profile** and allow notifications. Put the app in the background and create an urgent ticket as a customer on the staging website. Confirm that tapping the received notification opens the ticket. Change its status on mobile and verify the web update, then send a web reply and verify it on mobile. Use a connected or physical device for this check.
- An iOS internal build needs Apple signing credentials and a provisioned test device. Verify the same flow on iOS with APNs configured before a public iOS release.
- When reusing a development tunnel for staging, keep the tunnel and the staging containers running throughout device testing. If the origin changes, update the Google callback and preview API URL and rebuild the APK.

## 5. Local Development & Testing Commands

```sh
# 1. Start local stack with Docker Compose
docker compose up --build -d

# 2. Backend unit & multi-tenant isolation tests (SQLite)
PYTHONPATH=.deps:backend python -m pytest -q backend/tests

# 3. Full PostgreSQL RLS + WebSocket tests (with PostgreSQL running)
RELAY_TEST_DATABASE="postgresql+psycopg://relay:password@localhost:5432/relay_test" python -m pytest -q backend/tests

# 4. Frontend & shared package tests and build
npm run test:client
npm run typecheck
npm run build:web

# 5. Playwright end-to-end browser tests (with backend running on 127.0.0.1:8000)
npx playwright test
```

---

## 6. Troubleshooting Common Production Errors

- **401 on refresh after page reload**: Ensure `relaydesk-web` rewrites `/api/*` to `relaydesk-api` same-origin (or set `COOKIE_SAMESITE=none` if intentionally cross-origin over HTTPS) and verify `CORS_ORIGINS` matches `WEB_URL` without a trailing slash.
- **503 on `/ready`**: Verify `DATABASE_URL` uses valid credentials and TLS (`sslmode=require` if required by external Postgres), and check Render PostgreSQL service status.
- **Documents stuck in `pending`**: Verify either a dedicated worker service is running (`python -m app.worker`) or `EMBEDDED_WORKER=true` is set on `relaydesk-api`, and confirm `EMBEDDING_API_KEY` (for `openai`) or `onnxruntime` (for `minilm`) is configured.
- **Google OAuth `redirect_uri_mismatch`**: Confirm `GOOGLE_REDIRECT_URI` matches the exact Authorized Redirect URI in Google Cloud Console (`https://<web-domain>/api/v1/auth/google/callback`).
