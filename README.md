# Relaydesk

Relaydesk helps small businesses answer support questions from their own documents and route unresolved issues to a human team. Customers use a public chat link or website embed. Staff use the React dashboard or the native Expo app to share a ticket queue, inbox and knowledge base.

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
uvicorn app.main:app --host 127.0.0.1 --port 8000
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
| `CHROMA_URL` | Private Chroma server address. |
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Function-calling model and provider. |
| `EMBEDDING_PROVIDER` | `minilm` for local embeddings or `openai` for a compatible embeddings API. |
| `EMBEDDING_BASE_URL`, `EMBEDDING_MODEL`, `EMBEDDING_API_KEY` | Required when using a remote embeddings provider. |
| `CHUNK_SIZE`, `CHUNK_OVERLAP`, `RETRIEVAL_COUNT`, `SIMILARITY_THRESHOLD` | Ingestion and retrieval tuning. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | SMTP STARTTLS for invitations and recovery. Owners can manually copy invitation links. |
| `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_EAS_PROJECT_ID`, `EXPO_PUSH_ACCESS_TOKEN` | Mobile API, Expo project ID and optional server-side Expo push authentication. |

Choose the embedding model before ingestion. To change it after indexing, use a fresh Chroma volume and reprocess the documents using the new configuration.

## Testing

- Run `pytest -q` from `backend`. Set `RELAY_TEST_DATABASE` to a separate PostgreSQL database owned by a role without `BYPASSRLS` to exercise the database policies and WebSockets. Keep that database separate from production.
- With a test Chroma server running, set `CHROMA_URL` and `RELAY_TEST_CHROMA=1`. Set `RELAY_TEST_REAL_EMBEDDINGS` to the local model cache directory to test real MiniLM vectors. Provider function calls in the automated suite use an HTTP test fixture.
- Set `RELAY_TEST_LIVE_LLM=1` with an active model key and a test Chroma server to run the opt-in provider smoke test. Groq's default model uses [local function calling](https://console.groq.com/docs/tool-use/overview).
- Run `npm run typecheck` and `npm run build:web`. In `apps/mobile`, run `npx expo export --platform all` to check Android and iOS JavaScript bundles.
- For the browser workflow, start the backend at port 8000 and run `npx playwright install chromium` and `npx playwright test`. Select an installed browser with `RELAY_BROWSER_CHANNEL` when appropriate. To create a Postman workspace, import the running service's `/openapi.json` and set the server and bearer credentials for the desired role.
- Follow the [demo plan](docs/demo.md) for a live provider, physical device and production verification.

## Deployment

On a Docker host, point a DNS name to the host, open ports 80 and 443, and set `SITE_ADDRESS` to that hostname, `WEB_URL` to its HTTPS origin, and `ENVIRONMENT=production`. Keep PostgreSQL and Chroma on the private Compose network. Back up both data volumes and configure LLM and SMTP credentials before sharing the public URL.

```sh
docker compose -f docker-compose.yml -f infrastructure/compose.production.yml up --build -d
```

From `apps/mobile`, sign in to Expo and link the project with `eas init`. Set the production API URL and EAS project ID in the chosen EAS environment. Configure Android FCM v1 credentials and iOS APNs credentials for push delivery.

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
