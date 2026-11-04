# syntax=docker/dockerfile:1.7
# ============================================================================
# UCMS web image (WS-6, ticket hnv). Build context: repository root.
#   docker build -f apps/web/Dockerfile -t ucms-web .
# Nuxt SPA (ssr:false) served by its self-contained Nitro server, so runtime config
# (NUXT_PUBLIC_API_BASE) is read at container start, not baked in at build time.
# ============================================================================
# Behind a TLS-intercepting proxy, pass its CA without baking it into any layer:
#   docker build --secret id=extra_ca,src=/path/to/ca.pem ...
ARG NODE_IMAGE=node:26-bookworm-slim

FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NUXT_TELEMETRY_DISABLED=1
RUN --mount=type=secret,id=extra_ca,required=false \
    [ -f /run/secrets/extra_ca ] && export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; npm install -g pnpm@10.28.0 --no-fund --no-audit && pnpm --version
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store --mount=type=secret,id=extra_ca,required=false \
    [ -f /run/secrets/extra_ca ] && export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; pnpm install --frozen-lockfile --filter @ucms/web...
COPY apps/web ./apps/web
RUN pnpm --filter @ucms/web build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 NUXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build --chown=root:root /repo/apps/web/.output ./.output
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/auth/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", ".output/server/index.mjs"]
