FROM node:24-slim AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM node:24-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4631 \
    CLAIMGUARD_DB_PATH=/var/lib/claimguard/service.db

WORKDIR /app
RUN mkdir -p /var/lib/claimguard && chown node:node /var/lib/claimguard
COPY --from=builder --chown=node:node /app/dist/server ./dist/server
COPY --from=builder --chown=node:node /app/dist/client ./dist/client

USER node
EXPOSE 4631
VOLUME ["/var/lib/claimguard"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '4631') + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "dist/server/index.mjs"]
