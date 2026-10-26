# 个人邮局（Post Office）— 开源 AI 技术实践期末项目

> **路径 B**：先有一个可独立使用的邮件业务系统，再用自然语言把已有功能接起来，由模型真实调用工具完成多步任务。

一句话介绍：一个自建的个人邮件系统，除常规收发/收件箱/通讯录/模板功能外，内置一个会「查、搜、读、析、写、发、转、提醒」的 AI 助手——用户在网页里说一句话，模型通过 OpenAI Function Calling 真实调用 21 个工具，并把每一步执行过程展示出来。

- 姓名 / 学号：李朔 / F25011328
- 演示地址：<https://post.lishuo.top>（登录后进入「AI 助手」）
- 代码仓库：<https://atomgit.com/li_shuo/postoffice>
- 汇报幻灯片：[`docs/postoffice/postoffice.html`](docs/postoffice/postoffice.html)（12 页，双击用浏览器打开，→ 翻页，F 全屏）

---

## 一、问题与用户

**用户**：需要频繁处理课程通知、社团事务、实习邮件的高校学生/个人用户。

**问题**：

1. 邮件客户端只能「人找邮件」，无法用一句话完成「查未读 → 找最紧急 → 生成回复 → 转发」这类多步操作。
2. 校园邮件里常混着通知、截止日期、需要回复的事项，人工整理成本高。
3. 通用聊天机器人看不到自己的邮箱数据，无法真正代劳。

**闭环**：自然语言 → 模型规划 → 调用业务工具（读/写邮件、通讯录、提醒） → 中文反馈 → 危险操作需确认。

---

## 二、功能与技术栈

### 业务能力

- 多 SMTP 账号发信、HTML 模板、附件、联系人分组、发送记录与追踪
- IMAP 收件箱实时同步、邮件详情/原文、已读状态回写
- 节日祝福、定时发送、自动转发、企业微信推送
- 个人知识库（写作偏好、常用语、收件人关系），作为 AI 的长期记忆注入

### AI 能力（本项目的增量）

- 网页端「AI 助手」页：一句话驱动 21 个工具，SSE 实时展示执行过程
- 覆盖工具：邮件查询/搜索/详情/原文、已读、删除（需确认）、发送、转发（需确认）、AI 回复建议、邮件深度分析、今日摘要、未读数、系统状态、通讯录搜索、时间、计算、天气、联网搜索、提醒增删查
- 危险操作保护：`delete_email`、`forward_email` 必须 `confirmed=true` 才执行
- AI Key 加密存储于数据库，仓库不保存任何真实密钥

### 技术栈

| 层 | 选型 |
| --- | --- |
| 模型 | DeepSeek / 通义千问 / 智谱等任意 OpenAI 兼容接口 |
| Agent | 自研 ReAct 循环（`server/utils/agentEngine.js`），Function Calling + 多轮工具调用 |
| 后端 | Node.js 18+、Express 4、MySQL 8、Nodemailer、ImapFlow |
| 前端 | React 19、Vite 8、React Router 7（构建产物由 Express 静态托管） |
| 实时 | SSE（AI 流式与工具过程）、WebSocket（收件箱推送） |
| 安全 | Helmet、CSRF、JWT、限流、参数校验、AI Key 加密存储 |
| 部署 | PM2 + Nginx（见 `docs/deploy.md`） |

> 本项目**未使用** LangChain / LangGraph / MCP Server / `SKILL.md`，按课程「路径 B」申报：重点是业务接口 + 自然语言工具调用 + 可视化执行过程。

---

## 三、环境要求

- Node.js **18 及以上**（开发与验证使用 Node 22）
- MySQL **5.7 / 8.0**
- npm 9+
- Windows 10/11、macOS、Linux 均可；下文命令以 **Windows** 为准

---

## 四、安装与启动（Windows）

### 1. 获取代码

```bat
git clone https://atomgit.com/li_shuo/postoffice.git
cd postoffice
```

### 2. 创建数据库

登录 MySQL 后执行：

```sql
CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

数据表会在首次启动时自动创建。

### 3. 配置环境变量

```bat
copy .env.example .env
notepad .env
```

至少填写：

```ini
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=你的数据库密码
DB_NAME=post_office

JWT_SECRET=随机字符串
ENCRYPTION_KEY=32位十六进制字符串
PORT=2269
```

生成密钥（需要 OpenSSL，Git Bash 自带）：

```bat
openssl rand -base64 32
openssl rand -hex 16
```

> `.env` 已被 `.gitignore` 排除，**不要**提交真实密钥。

### 4. 安装依赖并启动

```bat
npm install
npm start
```

浏览器访问 <http://localhost:2269>。

### 5. 前端（二选一）

仓库 `public/` 已包含构建产物，直接 `npm start` 即可（推荐课堂演示）。

需要修改前端时：

```bat
cd web
npm install
npm run build
```

`npm run build` 会把产物输出到 `../public/`，重启后端即可生效。

前端热更新开发（需同时运行后端）：

```bat
cd web
npm install
npm run dev
```

开发服务器为 <http://localhost:5173>，`/api` 自动代理到 `2269`。

### 6. 配置 AI

登录后进入「系统配置 → AI 配置」，填写：

- API 地址：如 `https://api.deepseek.com`
- 模型名：如 `deepseek-chat`
- API Key

保存后可点「测试连接」。Key 会加密后存入 `ai_configs` 表。

---

## 五、演示数据

为避免使用真实邮件，仓库提供虚构数据脚本（发件人均为 `example.com` / `example.edu.cn`）：

```bat
:: 预演，只打印将写入的内容
node server/scripts/seed-demo.js

:: 写入 6 封虚构邮件 + 3 个虚构联系人
node server/scripts/seed-demo.js --apply

:: 演示结束后清理
node server/scripts/seed-demo.js --clean --apply
```

演示邮件均以 `message_id = demo-seed-*` 标记，可重复执行、可一键删除。

---

## 六、推荐演示话术（3~5 条）

打开「AI 助手」页面，依次输入：

1. `帮我看看最新 5 封邮件，按紧急程度排序`
2. `搜索有关「会议」的邮件，并总结要点`
3. `现在有多少封未读邮件？挑一封最紧急的帮我分析`
4. `把最新一封邮件转发给李思琪`（观察「待确认」状态，回应确认后才执行）
5. `帮我设置明天上午 9 点提醒我提交材料`

每条都能看到「执行过程」卡片中的**工具名、参数、结果**，证明模型确实调用了工具，而不是凭空回答。

---

## 七、项目结构

```
post.lishuo.top/
├─ server/
│  ├─ app.js                  # 入口：中间件、静态资源、路由挂载
│  ├─ routes/                 # auth / email / inbox / contacts / ai / knowledge ...
│  ├─ utils/
│  │  ├─ agentEngine.js       # ReAct 循环 + 21 个工具定义与处理器
│  │  ├─ encryption.js        # AI Key / SMTP 密码加密
│  │  └─ inboxSync.js         # IMAP 同步
│  ├─ middleware/             # auth / csrf / rateLimit / validators
│  └─ scripts/seed-demo.js    # 虚构演示数据
├─ web/                       # React + Vite 源码（构建到 ../public）
├─ public/                    # 前端构建产物（Express 静态托管）
├─ docs/                      # 部署、数据库、服务 API 文档
└─ .env.example               # 环境变量模板（不含真实值）
```

关键代码入口：

- Agent 循环：[`server/utils/agentEngine.js`](server/utils/agentEngine.js)（工具定义 `TOOLS`、循环 `runAgentLoop`）
- 网页 Agent 接口：[`server/routes/ai.js`](server/routes/ai.js)（`POST /api/ai/agent`，SSE）
- AI 助手页面：[`web/src/pages/Assistant.jsx`](web/src/pages/Assistant.jsx)
- 流式客户端：[`web/src/lib/agentApi.js`](web/src/lib/agentApi.js)

---

## 八、与课堂实验的关系及增量说明

| 课堂实验 | 本项目对应的能力 | 本项目新增/改动 |
| --- | --- | --- |
| demo_1 | 开源/国产模型调用、Web 界面 | 用 React 替代 Streamlit，接入完整业务系统 |
| demo_2 | OpenAI 兼容接口、Function Calling、流式输出 | 自研 ReAct 循环、21 个业务工具、SSE 工具过程可视化 |
| demo_3 / demo_4 | 云端模型、密钥管理 | AI Key 加密入库；密钥不落仓库 |
| demo_5 | Agent、长期记忆、WebUI | 网页端 Agent 页；知识库笔记注入上下文；未使用 MCP/Skills |

**可指出的增量**：

1. Agent 不是独立 demo，而是接在真实邮件业务上的 21 个工具。
2. 工具执行过程（名称/参数/结果/状态）在网页实时可见。
3. 危险操作有确认机制（删除、转发）。
4. 单用户生产系统级的安全与部署实现（JWT、CSRF、限流、加密存储、PM2/Nginx）。

参考来源：课堂实验代码与本仓库既有实现；开发过程中使用了 AI 编程助手（Trae）辅助编写部分代码，核心逻辑可口头解释。未整仓复制他人项目。

---

## 九、思政与合规说明

- 项目服务于个人学习与校园事务管理，不涉及代写、攻击、侵犯隐私等违规用途。
- 演示与截图只使用 `seed-demo.js` 生成的虚构数据，不展示真实邮件、真实姓名与联系方式。
- 仓库与前端代码中不含任何真实 API Key、账号密码与私钥；`.env`、证书文件（`certs/*.pem`）均已忽略。
- AI 输出仅供参考；涉及制度、时间、医疗、应急等信息时，以学校/官方最新文件为准。
- 删除、转发等不可逆操作需用户明确确认。

---

## 十、已知限制与后续改进

1. **登录依赖学校 OIDC 统一认证**，同学在本地复现需要配置自己的 OIDC 客户端；无独立账号体系。
2. AI 助手会话仅保存在页面内存，刷新后丢失，尚未落库。
3. `send_email` 目前依赖模型先与用户确认，缺少工具级 `confirmed` 参数（删除/转发已有）。
4. 前端单包体积约 1.3 MB，尚未按路由拆包。
5. `xlsx` 依赖使用远程 tgz 地址，离线环境安装失败时可改为本地包或 npm 镜像。
6. Windows 启动命令已按文档整理，但主要在 Linux 环境验证。

---

## 十一、部署

生产部署（PM2 + Nginx + HTTPS）见 [`docs/deploy.md`](docs/deploy.md)，数据库结构见 [`docs/database.md`](docs/database.md)，对外服务 API 见 [`docs/service-api.md`](docs/service-api.md)。

```bash
npm install --production
pm2 start ecosystem.config.js
```
