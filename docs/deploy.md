# PostPilot 部署指南

本文档提供 **Docker Compose 一键部署** 与 **Linux 裸机（PM2 + Nginx）部署** 两种方案。

---

## 方案一：Docker Compose 一键部署（推荐快速体验）

1. 克隆仓库并生成环境变量文件：

```bash
git clone https://github.com/lishuo0218/postpilot.git
# 国内网络也可使用镜像：git clone https://atomgit.com/li_shuo/postoffice.git postpilot
cd postpilot
cp .env.example .env
```

2. 在 `.env` 中替换以下密钥（也可用 `openssl` 生成后填入）：

```bash
# 生成 JWT_SECRET
openssl rand -base64 32

# 生成 ENCRYPTION_KEY（必须 32 个 ASCII 字符）
openssl rand -hex 16
```

如果通过域名对外提供 HTTPS，请在 `.env` 中设置：
- `PUBLIC_BASE_URL=https://mail.example.com`
- `TRACKING_BASE_URL=https://mail.example.com`
- `NODE_ENV=production`（启用 `Secure` Cookie 与强制 CSP）

3. 启动数据库与应用容器：

```bash
docker compose up -d --build
```

4. 查看状态与健康检查：

```bash
curl -fsS http://127.0.0.1:2269/health
```

首次访问站点时会自动跳转至管理员初始化页面，创建首个管理员账号即可进入工作台。

---

## 方案二：Linux 裸机部署（Node.js + MySQL 8 + PM2 + Nginx）

### 1. 环境要求
- Node.js `>= 20.19.0`（推荐 `22.x`）
- MySQL `8.0`
- Nginx（用于 HTTPS 终结与反向代理）

### 2. 拉取代码并安装依赖

```bash
git clone https://github.com/lishuo0218/postpilot.git /opt/postpilot
# 国内网络也可使用镜像：git clone https://atomgit.com/li_shuo/postoffice.git /opt/postpilot
cd /opt/postpilot
npm ci
npm run build
```

### 3. 初始化数据库与环境变量

在 MySQL 中创建数据库：

```sql
CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

复制并配置 `.env`：

```bash
cp .env.example .env
chmod 600 .env
```

应用启动时会自动初始化所有数据表结构。

### 4. 配置 PM2 守护进程

```bash
npm install -g pm2
cp ecosystem.config.sample.js ecosystem.config.js
# 按实际路径修改 ecosystem.config.js 中的 cwd 与日志路径
mkdir -p logs
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

### 5. 配置 Nginx 反向代理

参考仓库内的完整生产模板 [docs/nginx.example.conf](nginx.example.conf)，主要注意以下几点：
- `root` 必须指向 `public/`，禁止指向项目根目录；
- `/ws` 需开启 WebSocket 升级头；
- `/api/ai/` 需关闭代理缓冲（`proxy_buffering off`）并将 `client_max_body_size` 设为 `30m`，确保 AI 流式输出与多模态图片上传正常工作；
- `*.html` 与未命中静态文件的请求统一转发到 Node，由服务端注入每次请求唯一的 CSP `nonce`。

校验并重载 Nginx：

```bash
nginx -t && systemctl reload nginx
```

---

## 认证模式切换（Local / OIDC）

- **`AUTH_MODE=local`（默认）**：内置账密登录，使用 Node 原生 `crypto.scrypt` 哈希存储密码。首个注册用户自动成为管理员（`id=1`），后续注册用户默认进入 `pending` 状态，需由管理员在「用户管理」页面批准后登录（可通过 `LOCAL_ALLOW_REGISTER=false` 关闭自主注册）。
- **`AUTH_MODE=oidc`**：对接外部 OIDC 身份提供商（PKCE + JWKS 验签）。在 `.env` 中配置 `OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET`，并在身份提供商后台将回调地址登记为：
  `{PUBLIC_BASE_URL}/api/auth/oidc/callback`
  同时支持纯整数 `sub` 与标准 UUID/字符串 `sub`。

---

## 可选：启用服务间 mTLS（HTTPS 端口 2270）

仅当你需要通过局域网/本机 mTLS 客户端证书调用 `/api/service/*` 或 `/api/sso/*` 时才需启用：

```bash
npm run gen:certs
```

然后在 `.env` 中设置 `MTLS_ENABLED=true`（或保持 `auto`）与 `MTLS_CLIENT_USER_MAP=localhost:1`，重启服务后可使用 `node scripts/test_mtls.js` 验证连接。
