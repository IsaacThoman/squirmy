# syntax=docker/dockerfile:1

# One image: API, worker and the built web app. SQUIRMY_ROLE picks what a container runs.

# The build stages produce only JavaScript and static files, so they run on the builder's
# own platform. A multi-platform build then compiles once, natively, instead of running
# tsc and Vite under emulation for each foreign platform.
FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS build-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/desktop/vendor/appdmg-image-size apps/desktop/vendor/appdmg-image-size
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/client-core/package.json packages/client-core/package.json
# Only the server, the web app and the shared packages: the mobile app's dependencies
# are not needed to build the image. The root postinstall patches a mobile-only package,
# so scripts are skipped; tsc and Vite 8 (Rolldown) need neither argon2 nor C++ build tools.
RUN --mount=type=cache,id=npm-build,target=/root/.npm,sharing=locked \
    npm ci --ignore-scripts --no-audit --no-fund --include=dev --include-workspace-root \
      -w @squirmy/contracts -w @squirmy/client-core -w @squirmy/server -w @squirmy/web

FROM build-deps AS build-packages
COPY packages/contracts packages/contracts
COPY packages/client-core packages/client-core
RUN npm run build:packages

# Server and web compile in parallel and cache independently once shared packages are built.
FROM build-packages AS build-server
COPY apps/server apps/server
RUN npm run build -w @squirmy/server

FROM build-packages AS build-web
COPY packages/visualizers packages/visualizers
COPY apps/web apps/web
RUN npm run build -w @squirmy/web

FROM node:24-trixie-slim AS dependencies
ARG TARGETARCH
WORKDIR /app
# Native modules (argon2) compile here when no prebuilt binary matches the platform.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/desktop/vendor/appdmg-image-size apps/desktop/vendor/appdmg-image-size
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/mobile/package.json apps/mobile/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/client-core/package.json packages/client-core/package.json
COPY scripts/prune-node-modules.mjs scripts/prune-node-modules.mjs
# npm also installs what other workspaces hoisted to the root; keep only what the server uses.
RUN --mount=type=cache,id=npm-deps-${TARGETARCH},target=/root/.npm,sharing=locked \
    npm ci --ignore-scripts --no-audit --no-fund --omit=dev -w @squirmy/server \
 && npm rebuild argon2 \
 && node scripts/prune-node-modules.mjs apps/server

FROM node:24-trixie-slim AS runtime
# The PostgreSQL tools make and restore backups. They read servers up to their own version, so
# they follow the postgres image in compose.yaml.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libchromaprint-tools postgresql-client-17 tini \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /music && chown node:node /data
WORKDIR /app
# Release builds pass the version; without it the server reports "dev", or dev+<commit>
# when SOURCE_COMMIT is set (below).
ARG SQUIRMY_VERSION=
ENV NODE_ENV=production \
    SQUIRMY_VERSION=${SQUIRMY_VERSION} \
    SQUIRMY_DATA_DIR=/data \
    SQUIRMY_WEB_DIST=/app/apps/web/dist \
    HOST=0.0.0.0 \
    PORT=4747
COPY --from=dependencies /app/node_modules node_modules
COPY --from=dependencies /app/package.json package.json
COPY --from=build-packages /app/packages/contracts/package.json packages/contracts/package.json
COPY --from=build-packages /app/packages/contracts/dist packages/contracts/dist
COPY --from=build-packages /app/packages/client-core/package.json packages/client-core/package.json
COPY --from=build-packages /app/packages/client-core/dist packages/client-core/dist
COPY --from=build-server /app/apps/server/package.json apps/server/package.json
COPY --from=build-server /app/apps/server/dist apps/server/dist
COPY --from=build-server /app/apps/server/drizzle apps/server/drizzle
COPY --from=build-web /app/apps/web/dist apps/web/dist
# A source build can pass the commit it was built from (Coolify does with "Include Source
# Commit in Build"; by hand: --build-arg SOURCE_COMMIT=$(git rev-parse HEAD)). Without
# SQUIRMY_VERSION the server then reports dev+<short commit>. Coolify also sets SOURCE_COMMIT
# at run time, which overrides this. Declared last so a new commit rebuilds no other layer.
ARG SOURCE_COMMIT=
ENV SOURCE_COMMIT=${SOURCE_COMMIT}
USER node
VOLUME /data
EXPOSE 4747
# Healthy once migrations have run, the server listens and the database answers. Checked every
# 2 s while it starts (Docker 25 and later), since proxies such as Traefik route to it only once
# it is healthy, then every 15 s.
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --start-interval=2s --retries=4 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4747) + '/ready').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
# tini passes SIGTERM on to Node, which stops within 20 seconds: long jobs such as the search
# index import record a checkpoint and are resumed by the next start. Give the container at
# least 30 seconds to stop (Coolify's default; compose.yaml sets it, `docker stop` alone waits 10).
STOPSIGNAL SIGTERM
ENTRYPOINT ["tini", "--"]
CMD ["node", "apps/server/dist/index.js"]
