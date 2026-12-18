# Stage 1: 构建前端产物到 /app/public
FROM node:22-alpine AS web-builder
WORKDIR /app/web

COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/ ./
RUN npm run build

# Stage 2: 运行后端服务
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server/ ./server/
COPY certs/README.md ./certs/README.md
COPY --from=web-builder /app/public ./public
RUN mkdir -p /app/uploads

EXPOSE 2269 2270

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:2269/health || exit 1

CMD ["node", "server/app.js"]
