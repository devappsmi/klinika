# syntax=docker/dockerfile:1.7
# ============================================================================
# UCMS API image (WS-6, ticket hnv). Build context: repository root.
#   docker build -f apps/api/Dockerfile -t ucms-api .
# Runtime: Node 26 LTS (ADR-001), non-root, production dependencies only, no source,
# no tests, no .env. Same image runs the API (default) and migrations:
#   docker run --rm ucms-api node dist/db/migrate.js
# ============================================================================
# Behind a TLS-intercepting proxy, pass its CA without baking it into any layer:
#   docker build --secret id=extra_ca,src=/path/to/ca.pem ...
ARG NODE_IMAGE=node:26-bookworm-slim

FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN --mount=type=secret,id=extra_ca,required=false \
    [ -f /run/secrets/extra_ca ] && export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; npm install -g pnpm@10.28.0 --no-fund --no-audit && pnpm --version
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store --mount=type=secret,id=extra_ca,required=false \
    [ -f /run/secrets/extra_ca ] && export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; pnpm install --frozen-lockfile --filter @ucms/api...
COPY scripts ./scripts
COPY apps/api ./apps/api
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store --mount=type=secret,id=extra_ca,required=false \
    [ -f /run/secrets/extra_ca ] && export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; pnpm --filter @ucms/api build \
 && pnpm --filter @ucms/api deploy --prod --legacy /out \
 && cp -r apps/api/dist apps/api/db /out/

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production API_PORT=3001 API_HOST=0.0.0.0
WORKDIR /app
COPY --from=build --chown=root:root /out/package.json ./package.json
COPY --from=build --chown=root:root /out/node_modules ./node_modules
COPY --from=build --chown=root:root /out/dist ./dist
COPY --from=build --chown=root:root /out/db ./db
# Files are root-owned and read-only for the runtime user: the process cannot rewrite its own code.
USER node
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.API_PORT||3001)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
