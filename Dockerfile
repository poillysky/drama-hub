FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY server ./server
COPY web ./web
COPY plugins ./plugins

RUN mkdir -p /app/data

ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    TZ=Asia/Shanghai \
    NODE_OPTIONS=--max-old-space-size=320

EXPOSE 8787
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1

CMD ["node", "server/index.mjs"]
