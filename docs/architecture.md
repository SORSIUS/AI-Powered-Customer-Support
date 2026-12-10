# Relaydesk architecture

This greenfield project serves small support teams that need grounded answers and a shared queue. The repository starts with the submitted brief. The clients share a typed REST client, and FastAPI owns authentication, tenant authorization, and all support workflows.

```mermaid
flowchart LR
  Web & Expo & Widget --> API[FastAPI v1]
  API --> PG[(PostgreSQL)]
  API --> Graph[LangGraph]
  Graph --> Support & Ticket & Escalation
  Support --> Vector[(ChromaDB)]
  Graph --> LLM
  Worker --> PG & Vector & Embeddings
```

```mermaid
erDiagram
  USER ||--o{ MEMBER : joins
  BUSINESS ||--o{ MEMBER : has
  BUSINESS ||--o{ DOCUMENT : owns
  DOCUMENT ||--o{ CHUNK : splits_into
  BUSINESS ||--o{ CONVERSATION : handles
  CONVERSATION ||--o{ MESSAGE : contains
  CONVERSATION ||--o{ TICKET : generates
  TICKET ||--o{ ACTIVITY : records
  TICKET ||--o{ ESCALATION : tracks
  BUSINESS ||--o{ EXECUTION : audits
  EXECUTION ||--o{ TOOL_CALL : records
```

Customers use signed conversation-specific credentials. Staff use expiring access and rotating refresh tokens. The workspace membership controls staff access, and PostgreSQL row-level policies independently isolate tenant-owned tables. Private original documents and attachments are stored with their tenant records. Chroma has one collection per workspace.

```mermaid
flowchart TD
  Upload --> Validate --> Extract --> Chunk --> Embed --> Chroma
  Question --> Classify
  Classify -->|Knowledge| Retrieve --> Evidence --> Answer
  Classify -->|Ticket| Details --> DuplicateCheck --> Write
  Classify -->|Human| Summary --> Escalate --> Notify
  Confirm[Explicit customer confirmation] --> Write & Escalate
```

The versioned API exposes /auth, /workspaces, /w/{workspaceId}, /public/{code}, and /health. The React web client includes a public support route and staff workspace. The Expo client has native tabs and detail screens, with customer mode and secure session storage.

## Roadmap and verification

- [x] Phase 1. Architecture, schema, API boundaries, and shared visual direction.
- [x] Phase 2. PostgreSQL, sessions, team and tenant boundaries. Verified with a database role that cannot bypass row-level security.
- [x] Phase 3. Ingestion, document lifecycle and semantic retrieval. Verified with a real PDF, MiniLM embeddings and the Chroma HTTP server.
- [x] Phase 4. LangGraph, permissioned tools, tickets and escalation. Live Groq testing verified citations, confirmed ticket creation, and human handoff through resolution. Permission checks also passed with a provider fixture.
- [x] Phase 5. Staff dashboard, public chat and embed. Browser integration and screenshot capture are included.
- [x] Phase 6. Expo staff and customer experiences. Android and iOS JavaScript bundles generated. Google sign-in is implemented for both clients.
- [ ] Phase 7. Local checks passed against PostgreSQL, Chroma and MiniLM, including browser onboarding, Google callback handling, and live ticket updates. The full Groq citation, ticket, escalation, and resolution test passed. Google accepted the local OAuth callback during the sign-in preflight. Completing live Google consent, installed-device synchronization, and push delivery remains pending.
- [ ] Phase 8. Compose, EAS and demo scripts are ready. GitHub publication follows successful Phase 7 verification. Public deployment, the release APK and the demo recording remain pending.
