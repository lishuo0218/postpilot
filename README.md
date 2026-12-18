<p align="center">
  <img src="web/public/favicon.svg" width="112" alt="PostPilot Logo">
</p>

<h1 align="center">PostPilot</h1>

<p align="center">自托管的多账号邮件客户端，内置 AI 助手，帮你查找邮件、提取待办和起草回复。</p>

<p align="center">
  <a href="https://post.lishuo.top">访问站点</a> ·
  <a href="#使用场景">使用场景</a> ·
  <a href="#部署指南">部署指南</a> ·
  <a href="#开发指南">开发指南</a> ·
  <a href="docs/service-api.md">服务 API</a>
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

下列命令适用于 Linux 或 macOS。克隆项目后，在仓库根目录执行后续命令。准备 Node.js 22.12 或更高版本、npm、MySQL 8 和 OpenSSL。前端也支持 Node.js 20.19 及以上的 20.x 版本。

部署前先确认两个条件。

- **服务启动需要证书。** 后端启动时同时创建 HTTP 和本地 HTTPS 服务，即使只使用网页端，也要准备 `certs/` 下的三份 PEM 文件。
- **网页登录依赖 OIDC。** 需要能注册客户端的认证中心，用户的 `sub` 应为稳定、唯一的正整数。系统预先批准 `sub=1` 并将其作为管理员，请确认该标识属于预期的管理员账号。

### 1. 安装依赖并建库

```bash
git clone https://atomgit.com/li_shuo/postoffice.git
cd postoffice
npm ci
npm --prefix web ci
cp .env.example .env
```

在 MySQL 中执行以下语句，并为应用账号授予该库的建表、修改表结构和读写权限。首次启动会自动初始化数据表。

```sql
CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

### 2. 配置环境变量和登录

编辑刚复制的 `.env`，把密钥生成命令的输出填入对应变量。用不到的 `SSO_API_KEY` 和 `WECOM_CALLBACK_*` 可留空，移除模板中的示例值。[环境变量模板](.env.example)

| 变量 | 用途与取值 |
| --- | --- |
| `DB_HOST`、`DB_PORT`、`DB_NAME`、`DB_USER`、`DB_PASSWORD` | MySQL 连接参数，默认端口为 `3306`，示例库名为 `post_office`。 |
| `JWT_SECRET` | 会话签名密钥，用 `openssl rand -base64 32` 生成。 |
| `ENCRYPTION_KEY` | 加密邮箱密码和模型密钥，用 `openssl rand -hex 16` 生成 32 个 ASCII 字符。迁移数据时需保留此密钥。 |
| `AUTH_SERVICE_URL`、`OIDC_ISSUER` | 认证中心地址和令牌签发者地址。代码从签发者地址拼接 `/auth`、`/token`、`/jwks`。 |
| `OIDC_CLIENT_ID`、`OIDC_CLIENT_SECRET` | 认证中心为 PostPilot 分配的客户端凭据。 |
| `TRACKING_BASE_URL` | 浏览器可访问的站点根地址，如 `https://mail.example.com`，用于邮件追踪和通知链接。 |
| `PORT`、`HTTPS_PORT` | 本机 Web 服务和服务间 HTTPS 接口，分别默认监听 `127.0.0.1:2269` 和 `127.0.0.1:2270`。 |

**换用自己的域名时**，在 [登录路由](server/routes/auth.js) 中将 `OIDC_REDIRECT_URI` 改为实际回调地址，如 `https://mail.example.com/api/auth/oidc/callback`，并在认证中心登记完全相同的地址。同步更新登出回跳地址。如果认证中心的端点路径不同，还需对照该文件调整授权、换取令牌、公钥获取和统一登出路径。

### 3. 准备证书并启动

将服务端私钥、证书链和 CA 证书分别放在以下位置。确保运行应用的账号有权读取私钥。已有单独的服务端证书和中间证书时，按服务端证书在前、中间证书在后的顺序拼接成 `server-fullchain.pem`。[证书说明](certs/README.md)

```text
certs/
├── server-key.pem
├── server-fullchain.pem
└── ca-cert.pem
```

```bash
npm --prefix web run build
npm start
```

构建产物写入 `public/`，由 Express 提供。另开终端执行健康检查，正常时响应包含 `"status":"healthy"`。

```bash
curl -fsS http://127.0.0.1:2269/health
```

生产环境可复制 [PM2 配置示例](ecosystem.config.sample.js)，修改工作目录和日志路径。反向代理将站点请求转发至 HTTP 端口，为 `/ws` 开启 WebSocket 升级，并对 `/api/ai/agent` 关闭响应缓冲，让工具进度及时显示。[PM2 和 Nginx 配置参考](docs/deploy.md)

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
| 页面路由与工作台 | [前端路由](web/src/App.jsx) · [应用布局](web/src/components/AppShell.jsx) · [工作台](web/src/pages/Home.jsx) |
| 收件箱与新邮件通知 | [阅读界面](web/src/pages/Inbox.jsx) · [收件接口](server/routes/inbox.js) · [IMAP IDLE](server/utils/inboxIdle.js) · [邮件同步](server/utils/inboxSync.js) |
| 助手工具与执行过程 | [助手界面](web/src/pages/Assistant.jsx) · [SSE 接口](server/routes/ai.js) · [工具定义与执行循环](server/utils/agentEngine.js) |
| 登录与访问审批 | [OIDC 登录](server/routes/auth.js) · [账号准入](server/utils/userAccess.js) |
| 后端启动与数据表 | [服务入口](server/app.js) · [初始化脚本](server/config/database.js) · [数据库说明](docs/database.md) |
| 外部系统集成 | [服务 API 文档](docs/service-api.md) · [接口实现](server/routes/service.js) · [企业微信推送](server/utils/wecomPush.js) |

网页助手通过 `POST /api/ai/agent` 发起对话。要增加工具，在 `agentEngine.js` 的 `TOOLS` 中声明参数，在 `TOOL_HANDLERS` 中实现处理逻辑，并在 `getToolDescription` 中补充界面显示的名称。

### 本地开发

完成上述配置后，在两个终端分别启动后端和前端。Vite 默认监听 `http://localhost:5173`，将 `/api` 和 `/ws` 代理到后端的 `2269` 端口。修改端口时同步调整 [Vite 配置](web/vite.config.js)。

```bash
# 终端一，启动后端并监听文件变化
npm run dev

# 终端二，启动前端开发服务器
npm --prefix web run dev
```

### 体验演示数据

为测试账号添加至少一个邮箱后，可用 [演示脚本](server/scripts/seed-demo.js) 写入 6 封虚构邮件和 3 个联系人。默认目标用户为 `1`，可在各条命令中追加 `--user-id 目标用户编号`。

```bash
node server/scripts/seed-demo.js                  # 预览将写入的内容
node server/scripts/seed-demo.js --apply          # 写入或重建演示数据
node server/scripts/seed-demo.js --clean --apply  # 清理该用户的演示数据
```
