<p align="center">
  <img src="apps/web/public/favicon.svg" width="112" alt="PostPilot Logo">
</p>

<h1 align="center">PostPilot</h1>

<p align="center">自托管的多账号邮件客户端，内置 AI 助手，帮你查找邮件、提取待办和起草回复。</p>

<p align="center">
  <a href="https://post.lishuo.top">在线演示</a> ·
  <a href="#使用场景">使用场景</a> ·
  <a href="#部署指南">部署指南</a> ·
  <a href="#开发指南">开发指南</a> ·
  <a href="docs/service-api.md">服务 API</a> ·
  <a href="LICENSE">MIT License</a>
</p>

PostPilot 通过 IMAP 收取现有邮箱的来信，通过 SMTP 发信。你可以把工作邮箱和个人邮箱接到同一个收件箱，按账号筛选，或直接问助手「今天哪些邮件需要我回复，最晚几点？」。

访问在线站点需要统一登录和管理员审批。以下截图来自实际界面，账号、邮件、待办和 AI 回复均为虚构示例。

![PostPilot 工作台展示今日简报、最近邮件、关联待办和写信快捷入口](docs/screenshots/dashboard.png)

## 使用场景

### 从待办回到原邮件

在工作台点击「确认工作坊开场时间」，收件箱就会打开关联邮件。你可以对照议程下载附件、回复发件人，或点「AI 摘要」提取截止时间。用 `Ctrl + K` 或 `⌘ + K` 可以搜索邮件和联系人。

![收件箱分栏显示邮件列表、工作坊议程、附件和回复操作](docs/screenshots/inbox.png)

企业微信的新邮件通知也会打开收件箱中的对应邮件。旧版 `/email-view` 和 `/email-view.html` 链接仍可使用。未登录时，系统会先引导登录，再返回目标邮件。只有邮件所属账号可查看正文。

### 让助手起草回复

> 找一下周予安发来的工作坊议程，帮我起草回信，确认开场 20 分钟够用。

助手会显示搜索和读取邮件的执行过程。展开每一步可以检查工具参数和结果。点击「放入写信窗口」后，可以继续编辑草稿、核对收件人和添加附件。

![AI 助手展示搜索邮件、查看邮件详情两个步骤和可编辑的回信草稿](docs/screenshots/assistant.png)

通过助手发送、转发或删除邮件时，服务端会等待你在下一条消息中明确确认。待确认操作有效期为 5 分钟，工具和操作参数必须与上次请求一致。

### 其他常用功能

| 场景 | 操作 |
| --- | --- |
| 集中处理来信 | 按邮箱或未读状态筛选，切换单栏与分栏阅读，批量标记已读或删除。 |
| 重复发送相似内容 | 给联系人分组，使用 HTML 模板，安排定时发送或节日祝福，在「已发送」查看记录与打开情况。 |
| 保持写作习惯 | 在「知识库」保存常用措辞、写作偏好和联系人背景，供 AI 写信时参考。 |
| 跟进重要邮件 | 设置自动转发、企业微信通知，或让助手安排提醒。 |
| 接入其他应用 | 在「API 令牌」创建令牌，通过服务 API 发信、查询发件账号、创建或读取模板。 |

**数据保存范围**　星标和待办按账号保存在当前浏览器。草稿保存在当前标签页，刷新后需要重新添加附件，关闭标签页或退出登录会清除草稿。网页助手的对话在刷新后清空。

## 部署指南

下列命令适用于 Linux 或 macOS。最简单的方式是使用 Docker Compose 一键拉起（默认内置本地账号登录，无需提前搭建 OIDC 或生成 mTLS 证书）。

### 方式 A：Docker Compose 一键体验（推荐）

```bash
git clone https://atomgit.com/li_shuo/postoffice.git
cd postoffice
cp .env.example .env
# 建议将 .env 中的 JWT_SECRET 与 ENCRYPTION_KEY 替换为随机生成值
docker compose up -d --build
```

启动后访问 `http://localhost:2269`，首次进入会自动引导创建管理员账号。

### 方式 B：本地 / 裸机源码部署

准备 Node.js `20.19+`（推荐 `22.x`）、npm、MySQL 8。按需了解两个可选开关：

- **认证模式（`AUTH_MODE`）**：默认 `local`（内置账密登录，开箱即用）；若需接入外部 OIDC 认证中心，可设为 `oidc` 并填写 `OIDC_*` 变量（兼容纯数字及 UUID/字符串 `sub`）。
- **服务间 mTLS（`MTLS_ENABLED`）**：默认 `auto`（检测到 `certs/*.pem` 时自动开启本地 `2270` 端口；未放置证书时自动跳过，不阻塞主服务启动）。如需启用可运行 `npm run gen:certs` 一键生成。

### 1. 安装依赖并建库

```bash
git clone https://atomgit.com/li_shuo/postoffice.git
cd postoffice
npm ci
cp .env.example .env
```

在 MySQL 中执行以下语句，并为应用账号授予该库的建表、修改表结构和读写权限。首次启动会自动初始化数据表。

```sql
CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

### 2. 配置环境变量

编辑刚复制的 `.env`，把密钥生成命令的输出填入对应变量。用不到的 `OIDC_*`、`SSO_API_KEY` 和 `WECOM_CALLBACK_*` 可留空。[环境变量模板](.env.example)

| 变量 | 用途与取值 |
| --- | --- |
| `DB_HOST`、`DB_PORT`、`DB_NAME`、`DB_USER`、`DB_PASSWORD` | MySQL 连接参数，默认端口为 `3306`，示例库名为 `post_office`。 |
| `JWT_SECRET` | 会话签名密钥，用 `openssl rand -base64 32` 生成。 |
| `ENCRYPTION_KEY` | 加密邮箱密码和模型密钥，用 `openssl rand -hex 16` 生成 32 个 ASCII 字符。迁移数据时需保留此密钥。 |
| `PUBLIC_BASE_URL`、`TRACKING_BASE_URL` | 浏览器可访问的站点根地址，如 `https://mail.example.com`，用于 OIDC 回调、邮件追踪和通知链接。 |
| `AUTH_MODE`、`LOCAL_ALLOW_REGISTER` | 登录模式（`local` 或 `oidc`），以及本地模式下是否开放注册申请。 |
| `OIDC_ISSUER`、`OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET` | 仅 `AUTH_MODE=oidc` 时需要配置；回调地址默认为 `{PUBLIC_BASE_URL}/api/auth/oidc/callback`。 |
| `MTLS_ENABLED`、`MTLS_CLIENT_USER_MAP` | 控制本地 mTLS HTTPS 服务（`auto`/`true`/`false`）与客户端证书 CN 映射。 |
| `PORT`、`HTTPS_PORT` | 本机 Web 服务和服务间 HTTPS 接口，分别默认监听 `127.0.0.1:2269` 和 `127.0.0.1:2270`。 |

### 3. 构建并启动

```bash
npm run build
npm start
```

构建产物写入 `public/`，由 Express 提供。另开终端执行健康检查，正常时响应包含 `"status":"healthy"`。

```bash
curl -fsS http://127.0.0.1:2269/health
```

生产环境可复制 [PM2 配置示例](ecosystem.config.sample.js)，修改工作目录和日志路径。反向代理参考 [Nginx 示例配置](docs/nginx.example.conf)，将站点请求转发至 HTTP 端口，为 `/ws` 开启 WebSocket 升级，并对 `/api/ai/` 关闭响应缓冲与放宽上传体限制（`30m`）。更多细节见 [部署指南](docs/deploy.md)。

### 4. 接入第一个邮箱

1. 用管理员账号登录。其他用户首次登录会进入待审批状态，管理员在「用户管理」中批准后即可使用。
2. 打开「设置 → 邮箱账号 → 添加邮箱」，填写 SMTP 和 IMAP 参数，分别测试发信与收信连接。
3. 进入收件箱手动同步一次。需要实时收信时，在「同步设置」中开启 IMAP IDLE。
4. 如需 AI 助手，在「设置 → AI 模型」填写兼容 OpenAI 的 API 地址、模型名和 API Key。选择支持工具调用的模型，保存后测试连接。
5. 如需新邮件推送，在「设置 → 企业微信」中配置应用并发送测试消息。接收机器人指令还需配置 `.env` 中的 `WECOM_CALLBACK_*`。

## 开发指南

### 架构与代码入口

```mermaid
flowchart LR
    UI["React 19 · Vite 8"] -->|HTTP| API["Node.js · Express 4"]
    API -->|授权码登录| OIDC["OIDC 认证中心"]
    API --> DB[("MySQL")]
    API -->|发信| SMTP["SMTP"]
    IMAP["IMAP"] -->|IDLE 通知| Sync["邮件同步"]
    Sync --> DB
    Sync -->|WebSocket| UI
    Sync --> WeCom["企业微信"]
    API --> Agent["AI 助手"]
    Agent <-->|工具调用| Model["模型 API"]
    Agent -->|SSE 执行进度| UI
```

| 修改目标 | 从这里开始 |
| --- | --- |
| 页面路由与工作台 | [前端路由](apps/web/src/App.jsx) · [应用布局](apps/web/src/components/AppShell.jsx) · [工作台](apps/web/src/pages/Home.jsx) |
| 收件箱与新邮件通知 | [阅读界面](apps/web/src/pages/Inbox.jsx) · [收件接口](apps/server/src/routes/inbox.js) · [IMAP IDLE](apps/server/src/services/inboxIdle.js) · [邮件同步](apps/server/src/services/inboxSync.js) |
| 助手工具与执行过程 | [助手界面](apps/web/src/pages/Assistant.jsx) · [SSE 接口](apps/server/src/routes/ai.js) · [工具定义与执行循环](apps/server/src/services/agentEngine.js) |
| 登录与访问审批 | [登录与认证路由](apps/server/src/routes/auth.js) · [账号准入](apps/server/src/services/userAccess.js) |
| 后端启动与数据表 | [服务入口](apps/server/src/app.js) · [初始化脚本](apps/server/src/config/database.js) · [数据库说明](docs/database.md) |
| 外部系统集成 | [服务 API 文档](docs/service-api.md) · [接口实现](apps/server/src/routes/service.js) · [企业微信推送](apps/server/src/services/wecomPush.js) |

网页助手通过 `POST /api/ai/agent` 发起对话。要增加工具，在 `agentEngine.js` 的 `TOOLS` 中声明参数，在 `TOOL_HANDLERS` 中实现处理逻辑，并在 `getToolDescription` 中补充界面显示的名称。

### 本地开发

完成上述配置后，在两个终端分别启动后端和前端。Vite 默认监听 `http://localhost:5173`，将 `/api` 和 `/ws` 代理到后端的 `2269` 端口。修改端口时同步调整 [Vite 配置](apps/web/vite.config.js)。

```bash
# 终端一，启动后端并监听文件变化
npm run dev

# 终端二，启动前端开发服务器
npm run dev:web
```

### 体验演示数据

为测试账号添加至少一个邮箱后，可用 [演示脚本](scripts/seed-demo.js) 写入 6 封虚构邮件和 3 个联系人。默认目标用户为 `1`，可在各条命令中追加 `--user-id 目标用户编号`。

```bash
node scripts/seed-demo.js                  # 预览将写入的内容
node scripts/seed-demo.js --apply          # 写入或重建演示数据
node scripts/seed-demo.js --clean --apply  # 清理该用户的演示数据
```
