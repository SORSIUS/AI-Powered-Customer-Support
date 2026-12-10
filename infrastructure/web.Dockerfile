FROM node:22-bookworm-slim AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/api-client/package.json packages/api-client/package.json
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/design-tokens/package.json packages/design-tokens/package.json
RUN npm ci --no-audit --no-fund --workspace @relaydesk/web --workspace @relaydesk/api --workspace @relaydesk/types --workspace @relaydesk/tokens
COPY apps/web apps/web
COPY packages packages
ARG VITE_API_URL=
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build:web

FROM caddy:2.10-alpine
COPY --from=build /repo/apps/web/dist /srv
COPY infrastructure/Caddyfile /etc/caddy/Caddyfile
