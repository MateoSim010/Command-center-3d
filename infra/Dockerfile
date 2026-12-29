# The Command Center server with the built web app, for self-hosting (Phase 6 · M39, TDR 0045).
# Build from the repository root:  docker build -f infra/Dockerfile -t acc-server .

FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @acc/web build

FROM node:24-slim
WORKDIR /app
RUN corepack enable
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    WEB_DIST=/app/apps/web/dist \
    BACKUP_DIR=/backups \
    COREPACK_HOME=/app/.corepack
COPY --from=build /app /app
# pnpm is fetched at build time so the container needs no network to run its commands.
RUN corepack prepare --activate \
 && mkdir -p /backups \
 && chown -R node:node /backups /app/.corepack
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Other commands:  migrate | backup create|verify <file>|restore <file>
ENTRYPOINT ["node", "infra/docker-entrypoint.mjs"]
CMD ["serve"]
