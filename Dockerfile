# The one container (ADR 0001): the server, with the web app's built files inside it.
# rclone, which sends backups to every target (OPS-14), from rclone's own multi-arch image, at a pinned version.
FROM rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134 AS rclone

# The build stages run on the machine building, whatever image they build: their output is the same on every chip
# (better-sqlite3 ships its arm64 and amd64 binaries in one package), and an arm64 image needs no emulation to build.
FROM --platform=$BUILDPLATFORM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/

FROM base AS build
COPY apps/client/package.json apps/client/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# The server's production dependencies only, installed with the client left out of the workspace: inside it, the
# sign-in library's optional Expo peers would bring the whole of React Native, which the server never loads.
# The lockfile is re-resolved for the server alone, so docker/same-versions.mjs then fails the build on any package the
# repo's lockfile does not name at that version and integrity: the image holds only what was locked.
FROM base AS deps
COPY docker/same-versions.mjs /tmp/
RUN cp pnpm-lock.yaml /tmp/full-lock.yaml \
  && sed -i 's|^  - apps/\*$|  - apps/server|' pnpm-workspace.yaml \
  && pnpm install --prod --no-frozen-lockfile --prefer-offline \
  && node /tmp/same-versions.mjs /tmp/full-lock.yaml pnpm-lock.yaml \
  && cd apps/server && node -e "new (require('better-sqlite3'))(':memory:')"

FROM node:24-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data KEYS_DIR=/keys CLIENT_DIR=/app/apps/client/dist PORT=8080
COPY --from=deps /app/node_modules node_modules
COPY --from=deps /app/apps/server/node_modules apps/server/node_modules
COPY apps/server/package.json apps/server/
COPY apps/server/src apps/server/src
COPY --from=build /app/apps/client/dist apps/client/dist
# With its CA certificates, which node:24-slim lacks: cloud targets are reached over HTTPS.
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY --from=rclone /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# The server and the operator's commands run as PUID:PGID from .env, never root. See docker/entrypoint.sh.
COPY docker/entrypoint.sh docker/almirah /usr/local/bin/
VOLUME /data /keys
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://localhost:' + process.env.PORT + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["entrypoint.sh"]
# Node 24 runs TypeScript directly, so there is no server build step.
CMD ["node", "apps/server/src/main.ts"]
