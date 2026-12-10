# The one container (ADR 0001): the server, with the web app's built files inside it.
# rclone, which sends backups to every target (OPS-14), from rclone's own multi-arch image, at a pinned version.
FROM rclone/rclone:1.76.1 AS rclone

FROM node:24-slim AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/client/package.json apps/client/

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base
ENV NODE_ENV=production DATA_DIR=/data KEYS_DIR=/keys CLIENT_DIR=/app/apps/client/dist PORT=8080
RUN pnpm install --frozen-lockfile --prod --filter @almirah/server
COPY apps/server apps/server
COPY --from=build /app/apps/client/dist apps/client/dist
# With its CA certificates, which node:24-slim lacks: cloud targets are reached over HTTPS.
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone
COPY --from=rclone /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
# The operator's commands: `docker compose exec almirah almirah reset-password <email>` (HH-12), and, with the server
# stopped, `docker compose run --rm almirah almirah restore --from <remote:folder> --config /data/rclone.conf` (OPS-24).
RUN printf '#!/bin/sh\nexec node /app/apps/server/src/cli.ts "$@"\n' > /usr/local/bin/almirah && chmod +x /usr/local/bin/almirah
VOLUME /data /keys
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://localhost:' + process.env.PORT + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
# Node 24 runs TypeScript directly, so there is no server build step.
CMD ["node", "apps/server/src/main.ts"]
