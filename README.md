# Relaydesk

Relaydesk is a two-sided, multi-tenant AI customer support platform. Customers browse a public directory of verified businesses, chat with business-specific AI assistants, submit and track support tickets (`TKT-XXXX`), and request support calls from the Customer Portal (`/customer/*`) or Expo mobile app. Businesses manage customer relationships (CRM), tickets, conversations, call requests, team invitations, and isolated knowledge bases in their Business Dashboard (`/business/:slug/*`).

## Architecture

```mermaid
flowchart LR
  Web & Android & iOS & Widget --> API[FastAPI /api/v1]
  API --> PG[(PostgreSQL)]
  API --> Graph[LangGraph]
  Graph --> Support & Ticket & Escalation
  Support --> Chroma[(ChromaDB)]
  Graph --> LLM[Configurable LLM provider]
  Worker --> PG & Chroma & Embeddings
  PG --> Live[WebSocket invalidation]
  Live --> Web & Android & iOS
```

The [architecture document](docs/architecture.md) contains the ERD, retrieval workflow and phase checklist. The application uses role-based workspace access, expiring access tokens, rotating refresh tokens, database row-level security and conversation-scoped guest credentials. Each workspace has a separate Chroma collection. Documents and message attachments remain private in PostgreSQL.

## Start locally

1. Install Docker with Compose v2.24.4 or newer. Copy `.env.example` to `.env`. Choose separate random database passwords and a random JWT secret. URL-encode the application database password in `DATABASE_URL` if it contains reserved URL characters.
2. Configure `LLM_API_KEY` for the chosen Groq or OpenAI-compatible LLM. The included Compose configuration uses local MiniLM embeddings by default. The worker downloads the model on first use. SMTP and Expo push credentials are optional for local development.
3. Run:

   ```sh
   docker compose up --build -d
   docker compose ps
   ```

4. Open `http://localhost:8080`. Create an account and workspace, upload a PDF or add an FAQ, wait for **Completed**, and open the public chat from Settings. Swagger is at `http://localhost:8080/docs`. The API serves liveness at `/health` and checks database readiness at `/ready`.

For manual backend development, use Python 3.12+, install `backend/requirements-dev.txt` and optionally `backend/requirements-local-embeddings.txt`, set `DATABASE_URL` and `CHROMA_URL` for standalone services, and run from `backend`:

```sh
alembic upgrade head
uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-access-log
```

Run `python -m app.worker` in another terminal. From the repository root, use Node 22+, `npm ci` and `npm run dev:web`. Set `WEB_URL` to the Vite address when sending invitations and reset links from that instance.

## Mobile setup

Copy `apps/mobile/.env.example` to `apps/mobile/.env`. Set `EXPO_PUBLIC_API_URL` to the API origin, without `/api/v1`. A device needs a reachable HTTPS URL or a reachable local network address for development. `localhost` on a physical phone refers to the phone.

Run `npm run dev:mobile` from the root. Sign in with the web account, then select the same workspace. The Home, Inbox, Tickets, Knowledge and Profile tabs use the same REST API and live workspace event stream. Customer mode accepts either a public support link or a business code. Expo SecureStore saves staff and guest credentials. Verify push notifications in an EAS development or preview build on a supported device.

## Configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL`, `APP_DB_PASSWORD`, `POSTGRES_PASSWORD` | Application database connection and separate application and bootstrap passwords. |
| `JWT_SECRET` | Random signing secret, at least 32 characters. |
| `WEB_URL`, `CORS_ORIGINS`, `SITE_ADDRESS` | Browser origin, account email links and deployment host. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Optional server-side credentials for Google sign-in and signup. |
| `CHROMA_URL` | Private Chroma server address. |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Function-calling model and provider. |
| `EMBEDDING_PROVIDER` | `minilm` for local embeddings or `openai` for a compatible embeddings API. |
| `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_API_KEY` | Required when using a remote embeddings provider. |
| `CHUNK_SIZE`, `CHUNK_OVERLAP`, `RETRIEVAL_COUNT`, `SIMILARITY_THRESHOLD` | Ingestion and retrieval tuning. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | SMTP STARTTLS for invitations and recovery. Owners can manually copy invitation links. |
| `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_EAS_PROJECT_ID`, `EXPO_PUSH_ACCESS_TOKEN` | Mobile API, Expo project ID and optional server-side Expo push authentication. |

Choose the embedding model before ingestion. To change it after indexing, use a fresh Chroma volume and reprocess the documents using the new configuration.

### Where to get each value

Copy the sample to `.env` in the repository root if the file does not already exist. Mobile public values go in `apps/mobile/.env` for development or in the corresponding EAS environment for builds. Keep server credentials in the root `.env` locally and in the host's secret settings or a restricted file on the server.

| Setting | Value or source |
| --- | --- |
| `POSTGRES_PASSWORD` | Your generated bootstrap password for the Compose database. |
| `APP_DB_PASSWORD` | A different generated password for the least-privilege PostgreSQL role `relay`. |
| `DATABASE_URL` | Copy the Compose URL and use the same application password after `relay:`. The hostname `db` is internal to Compose. URL-encode passwords containing reserved characters. |
| `JWT_SECRET` | An independent random value of at least 32 characters. Keep it stable across API restarts. |
| `WEB_URL` | Use `http://localhost:8080` with Compose, `http://localhost:5173` with Vite, or your public HTTPS origin in production. |
| `CORS_ORIGINS` | Origins allowed to call the API from a browser. Keep `http://localhost:5173` for local Vite. In production use your actual HTTPS web origin. Separate multiple origins with commas. |
| `ENVIRONMENT` | `development` locally and `production` on the public host. Set `SITE_ADDRESS` on the host to the DNS hostname without the scheme. |
| `CHROMA_URL` | Keep `http://chroma:8000` in Compose. Use the appropriate private server URL for a different Chroma installation. |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Keep the sample Groq endpoint and model. Create the key at [GroqCloud API Keys](https://console.groq.com/keys) and paste it into `LLM_API_KEY`. |
| `EMBEDDING_PROVIDER`, `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_API_KEY` | Keep `minilm` and leave the key blank for local embeddings. The base URL and model apply only if you select `openai` and supply an embeddings provider key. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Optional. Use the host, STARTTLS port (usually `587`), SMTP username, SMTP password and verified sender from your email provider. Leave the host and sender blank until email delivery is needed. |
| `EXPO_PUSH_ACCESS_TOKEN` | Optional unless enhanced push security is enabled. Generate an Expo access token for the backend. Device delivery also requires platform credentials such as Android FCM v1. [Expo push and credentials guide](https://docs.expo.dev/push-notifications/sending-notifications/) |
| `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_EAS_PROJECT_ID` | Use the app's reachable API origin and the project ID from the Expo project settings. These two values are public and belong in the mobile build environment. [Expo first build](https://docs.expo.dev/build/setup/) |
| `GOOGLE_SERVICES_JSON` | Android push build only. Register Android package `com.relaydesk.support` in Firebase and download `google-services.json`. Add it as an EAS file environment variable of this name. For a local native build, set the path in `apps/mobile/.env`. Upload the separate FCM v1 service account key to Expo's credentials console. [Expo Android push setup](https://docs.expo.dev/push-notifications/fcm-credentials/) |

### Google sign-in

1. Create a project in Google Cloud. In Google Auth Platform, complete Branding and Audience. If the app is in testing, add the Google accounts you plan to use under test users. Create an OAuth client of type **Web application** for the Relaydesk backend. [Google OAuth client setup](https://developers.google.com/workspace/guides/create-credentials)
2. Add the exact callback as an authorized redirect URI. For Compose use `http://localhost:8080/api/v1/auth/google/callback`. For Vite use `http://localhost:5173/api/v1/auth/google/callback`. On the host use `https://YOUR-DOMAIN/api/v1/auth/google/callback`. Set the one for the environment in `GOOGLE_REDIRECT_URI`, copy that client's ID and secret to `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, run the database migrations, and restart the API. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
3. Both clients use the backend's Google callback. Android and iOS need an installed Expo build with the app's custom return scheme and a reachable HTTPS backend. For an Android test build, configure the Expo project and run the preview build command below. [Expo authentication redirects](https://docs.expo.dev/guides/authentication/)

The first Google sign-in creates a Relaydesk account. Subsequent sign-ins use Google's stable account identifier. If the email is already registered with a password, use that account's existing sign-in method.

## Testing

- Run `python -m pytest -q` from `backend`. Set `RELAY_TEST_DATABASE` to a separate PostgreSQL database owned by a role without `BYPASSRLS` to exercise the database policies and WebSockets. Keep that database separate from production.
- With a test Chroma server running, set `CHROMA_URL` and `RELAY_TEST_CHROMA=1`. Set `RELAY_TEST_REAL_EMBEDDINGS` to the local model cache directory to test real MiniLM vectors. Provider function calls in the automated suite use an HTTP test fixture.
- Set `RELAY_TEST_LIVE_LLM=1` with an active model key and a test Chroma server to run the opt-in provider smoke test. Groq's default model uses [local function calling](https://console.groq.com/docs/tool-use/overview).
- Run `npm run test:client`, `npm run typecheck` and `npm run build:web`. In `apps/mobile`, run `npx expo export --platform all` to check Android and iOS JavaScript bundles.
- For the browser workflow, start the backend at port 8000 with a migrated PostgreSQL test database so ticket and call updates reach both browser sessions over WebSockets and run `npx playwright install chromium` and `npx playwright test`. Select an installed browser with `RELAY_BROWSER_CHANNEL` when appropriate. To create a Postman workspace, import the running service's `/openapi.json` and set the server and bearer credentials for the desired role.
- Follow the [demo plan](docs/demo.md) for a live provider, physical device and production verification.

## Deployment

### Render Blueprint (`render.yaml`)

Deploy the complete platform (Managed PostgreSQL, FastAPI API with pre-deploy Alembic migrations, and React Static Site with same-origin `/api/*` rewrites and SPA routing) using `render.yaml`. See [DEPLOYMENT.md](DEPLOYMENT.md) for full Render configuration, Google OAuth 2.0 production setup, backup/recovery, and rollback instructions.

### Docker Compose (Self-Hosted VM)

An Ubuntu VM with Docker Compose can run the web app, API, worker, PostgreSQL and Chroma together. For example, create a DigitalOcean Droplet with your SSH key once you are ready to pay for hosting. Point a DNS name to the VM, open ports 80 and 443, and set `SITE_ADDRESS` to that hostname, `WEB_URL` to its HTTPS origin, and `ENVIRONMENT=production`. Keep PostgreSQL and Chroma on the private Compose network. Back up both data volumes and configure the provider credentials before sharing the public URL. [Create an Ubuntu Droplet](https://docs.digitalocean.com/products/droplets/how-to/create/)

```sh
docker compose -f docker-compose.yml -f infrastructure/compose.production.yml up --build -d
```

Create a Relaydesk project in the Expo dashboard and copy its project UUID. Sign in with `eas login` from `apps/mobile` and set `EXPO_PUBLIC_EAS_PROJECT_ID` in the same terminal before running EAS commands so the dynamic app config resolves the project. Add both public Expo values to the EAS `preview` and `production` environments you use for builds. Configure Android FCM v1 and iOS APNs credentials for push delivery. [Expo environment variables](https://docs.expo.dev/eas/environment-variables/)

After upgrading the staging database, use a newly installed preview build and sign in as a customer. In **Profile → Account settings**, tap **Enable push on this device** and allow notifications. From a separate business account, reply to that customer or request ticket confirmation. The push opens the customer notification inbox, and the bell shows unread updates while the app is open. Pausing mobile push in web or mobile account settings preserves the in-app inbox.

```sh
eas build --platform android --profile preview
eas build --platform ios --profile production
```

Download the APK from the authenticated EAS build page and install it on the Android test device. iOS provisioning requires a suitable Apple developer account. Verify `/health` and `/ready`, then run the same customer and staff workflow from the public web URL and the installed app.

## Known limitations

Scan-only PDFs need OCR before upload. The guest session belongs to the browser tab or mobile device used to start it. Losing the session removes self-service access to its tickets. The assistant publishes answers after it finishes validating source IDs. Both clients use WebSockets for staff and guest activity, with periodic refresh as a fallback. Expo push submission and delivery are separate events. A user confirmation is required before AI can create or update a ticket or request a human.

## Screenshots

- [Landing page](docs/screenshots/landing.png)
- [Staff support workspace](docs/screenshots/support-workspace.png)
- [Guest chat at phone width](docs/screenshots/customer-chat.png)
