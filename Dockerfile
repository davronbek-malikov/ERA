# ERA on Google Cloud Run (docs/ERA_CLOUD_RUN.md).
# Secrets are never baked into the image: every environment variable is set on the Cloud Run service.

FROM node:24-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

FROM deps AS build
WORKDIR /app
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1 NEXT_OUTPUT=standalone
RUN mkdir -p public && npx prisma generate && npm run build

FROM node:24-bookworm-slim AS run
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && groupadd -r era && useradd -r -g era era
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=8080
COPY --from=build --chown=era:era /app/.next/standalone ./
COPY --from=build --chown=era:era /app/.next/static ./.next/static
COPY --from=build --chown=era:era /app/public ./public
# Prisma's query engine and schema (file tracing can miss the native engine).
COPY --from=build --chown=era:era /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build --chown=era:era /app/prisma ./prisma
USER era
EXPOSE 8080
CMD ["node", "server.js"]
