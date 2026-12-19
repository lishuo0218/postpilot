# Stage 1: 构建前端产物到 /app/public
FROM node:22-alpine AS web-builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci

COPY apps/shared/ ./apps/shared/
COPY apps/web/ ./apps/web/
RUN npm run build

# Stage 2: 运行后端服务
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN npm ci --workspace @postpilot/server --omit=dev && npm cache clean --force

COPY apps/shared/ ./apps/shared/
COPY apps/server/ ./apps/server/
COPY certs/README.md ./certs/README.md
COPY --from=web-builder /app/public ./public
RUN mkdir -p /app/uploads

EXPOSE 2269 2270

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:2269/health || exit 1

CMD ["node", "apps/server/src/app.js"]
