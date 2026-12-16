# PostPilot

自建的个人邮件系统：除常规收发之外，内置一个能真正「替你操作邮箱」的 AI 助手——在网页里说一句话，模型通过 OpenAI Function Calling 真实调用 22 个业务工具，并把每一步执行过程实时展示出来。

- 在线演示：<https://post.lishuo.top>
- 代码仓库：<https://atomgit.com/li_shuo/postoffice>
- 相关文档：[部署](docs/deploy.md) · [数据库](docs/database.md) · [服务 API](docs/service-api.md)

## 功能特性

**工作台与收件箱**

- 登录后进入工作台，点击「生成完整简报」调用 AI 助手。用 Ctrl + K 或 ⌘ + K 搜索邮件与联系人。
- 收件箱支持单栏和分栏阅读。可将邮件加入待办、生成摘要、起草回复，或从通讯录和模板直接写信。
- 点击左下角账号切换浅色、深色或跟随系统。手机端从顶部菜单进入账号设置。
- 星标和待办按账号保存在当前浏览器。草稿在关闭写信窗口或最小化时保存到当前标签页，刷新后需重新添加附件。

**邮件业务**

- 多 SMTP 账号发信、HTML 模板编辑（CodeMirror）、附件、发送记录与打开追踪
- IMAP 收件箱实时同步，新邮件经 WebSocket 推送到页面；邮件详情/原文/已读状态回写
- 节日祝福、定时发送、自动转发、企业微信推送
- 联系人管理、通讯录分组
- 个人知识库：沉淀写作偏好、常用语、收件人关系，作为 AI 的长期记忆

**AI 助手**

- 网页端对话，一句话驱动 22 个工具（邮件查询/搜索/详情/原文、已读、删除、发送、转发、智能回复、邮件分析、今日摘要、未读数、系统状态、通讯录搜索、时间、计算、天气、联网搜索、提醒增删查、澄清提问）
- 自研 ReAct 循环，SSE 实时展示每次工具调用的名称、参数、结果与状态
- 危险操作保护：删除、转发、发送邮件均需用户确认，由服务端强制校验（模型传入的确认标记不生效，需用户下一条消息为明确确认且操作参数一致），防止邮件正文中的提示注入诱导执行
- 需求澄清：AI 需求不明确时主动调用提问工具向用户澄清（网页端渲染为带选项的提问卡片，企业微信端回复编号即可作答），写信前先确认需求、禁止猜测关键事实
- 支持任意 OpenAI 兼容接口（DeepSeek / 通义千问 / 智谱等），API Key 加密存储于数据库

**账号与安全**

- 多用户白名单审批制：用户经 OIDC 统一认证登录，首次登录自动登记为「待审批」，由管理员批准后方可进入；支持拒绝/封禁
- JWT 会话（含 Back-Channel Logout 注销）、CSRF 防护、接口限流、参数校验；管理员身份固定为 user 1，不依赖认证中心下发的角色声明
- 密钥（JWT/加密/AI Key/SMTP 密码）全部加密存储，`.env` 不入库
- 面向机器调用的服务 API（Token 鉴权），可供其他系统代发邮件、查询收件箱

## 架构

```mermaid
flowchart LR
    subgraph client[浏览器]
        UI[React 19 SPA]
    end
    subgraph server[Node.js / Express]
        API[REST API + SSE]
        WS[WebSocket 推送]
        AGENT[ReAct Agent 循环<br/>22 个工具]
    end
    subgraph external[外部服务]
        SMTP[SMTP 发信]
        IMAP[IMAP 收信]
        OIDC[OIDC 统一认证]
        LLM[OpenAI 兼容大模型]
        WECOM[企业微信]
    end
    DB[(MySQL 8)]

    UI -- HTTPS / API --> API
    API -- 工具调用 --> LLM
    AGENT -- Function Calling --> LLM
    API -- Nodemailer --> SMTP
    API -- ImapFlow --> IMAP
    API -- 授权码登录 --> OIDC
    API -- 推送 --> WECOM
    server --> DB
    WS -- 新邮件实时通知 --> UI
    API -- SSE 工具执行过程 --> UI
```

## 技术栈

| 层 | 选型 |
| --- | --- |
| 后端 | Node.js 18+、Express 4、MySQL 8（mysql2）、Nodemailer、ImapFlow |
| 前端 | React 19、Vite 8、React Router 7（构建产物由 Express 静态托管） |
| AI | OpenAI Function Calling + 自研 ReAct 循环，SSE 流式输出 |
| 实时 | SSE（AI 流式与工具过程）、WebSocket（收件箱推送） |
| 安全 | Helmet、CSRF、JWT、TOTP 2FA、限流、参数校验、密钥加密存储 |
| 部署 | PM2 + Nginx，见 [docs/deploy.md](docs/deploy.md) |

## 快速开始

环境要求：Node.js 18+（开发使用 Node 22）、MySQL 5.7/8.0。

```bat
git clone https://atomgit.com/li_shuo/postoffice.git
cd postoffice
npm install
copy .env.example .env
```

登录 MySQL 创建数据库（数据表首次启动时自动创建）：

```sql
CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

编辑 `.env`，至少填写数据库连接与安全密钥：

```ini
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=你的数据库密码
DB_NAME=post_office

JWT_SECRET=随机字符串        # openssl rand -base64 32
ENCRYPTION_KEY=32位十六进制   # openssl rand -hex 16
PORT=2269
```

构建前端并启动：

```bat
cd web
npm install
npm run build   :: 产物输出到 ../public/
cd ..
npm start
```

浏览器访问 <http://localhost:2269>。登录走 OIDC 授权码流程，本地复现需要配置自己的 OIDC 客户端（`.env` 中 `AUTH_SERVICE_URL` / `OIDC_*`）；新用户首次登录进入待审批队列，管理员（user 1）在「用户管理」页批准。

**AI 配置**：登录后进入「设置 → AI 模型」，填写 API 地址、模型名、API Key，保存后可点「测试连接」。Key 加密后存入 `ai_configs` 表。

**前端开发（可选）**：需要本地调试前端时：

```bat
cd web
npm run dev     :: 热更新开发，http://localhost:5173，/api 代理到 2269
```

## 演示数据

为避免使用真实邮件，提供虚构数据脚本（发件人均为 `example.com` / `example.edu.cn`，以 `message_id = demo-seed-*` 标记，可重复执行、一键清理）：

```bat
node server/scripts/seed-demo.js             :: 预演，只打印将写入的内容
node server/scripts/seed-demo.js --apply     :: 写入 6 封虚构邮件 + 3 个虚构联系人
node server/scripts/seed-demo.js --clean --apply  :: 演示后清理
```

## 项目结构

```
postoffice/
├─ server/
│  ├─ app.js                  # 入口：中间件、静态资源、路由挂载
│  ├─ routes/                 # auth / email / inbox / contacts / ai / knowledge ...
│  ├─ utils/
│  │  ├─ agentEngine.js       # ReAct 循环 + 22 个工具定义与处理器
│  │  ├─ encryption.js        # AI Key / SMTP 密码加密
│  │  ├─ userAccess.js        # 白名单审批准入
│  │  └─ inboxSync.js         # IMAP 同步
│  ├─ middleware/             # auth / csrf / rateLimit / validators
│  └─ scripts/seed-demo.js    # 虚构演示数据
├─ web/                       # React + Vite 源码（构建到 ../public）
├─ public/                    # 前端构建产物（由 web/ 构建生成，已加入 .gitignore）
├─ docs/                      # 部署、数据库、服务 API 文档
└─ .env.example               # 环境变量模板（不含真实值）
```

关键代码入口：

- Agent 循环与工具定义：[server/utils/agentEngine.js](server/utils/agentEngine.js)（`TOOLS`、`runAgentLoop`）
- Agent 接口（SSE）：[server/routes/ai.js](server/routes/ai.js)（`POST /api/ai/agent`）
- AI 助手页面：[web/src/pages/Assistant.jsx](web/src/pages/Assistant.jsx)

## 已知限制

1. 登录依赖 OIDC 统一认证，本地复现需自建 OIDC 客户端；无独立账号密码体系。
2. AI 助手会话仅保存在页面内存，刷新后丢失，尚未落库。
3. 星标和待办不跨设备同步。关闭标签页或退出登录会清除当前标签页中的草稿。
4. `xlsx` 依赖使用远程 tgz 地址，离线环境安装失败时可改用 npm 镜像。
