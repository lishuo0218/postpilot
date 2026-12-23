# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- **全局 AI 助手侧栏调宽**：桌面端可拖动左边缘或用方向键调整宽度，侧栏与工作区保持并排，最多占工作区宽度的一半。浏览器记住调整后的宽度，双击边缘可恢复默认。
- **OIDC 邀请内测**：新增 `beta_invites` 数据表与邀请码管理服务；管理员可在「用户管理」生成单次有效（7 天过期）邀请码、查看发放记录并撤销未兑换码（数据库仅存摘要与末六位），受邀用户完成统一登录后凭码自助开通，未持码用户仍可等待审批。
- **资源配额控制与用量展示**：支持通过 `QUOTA_MAILBOXES`（默认 2）、`QUOTA_INBOX`（默认 5000）、`QUOTA_SENT`（默认 5000）、`QUOTA_TOKENS`（默认 10，适用于全部用户）限制用量；「设置 → 邮箱账号」新增带进度条的配额卡片与超限提示，「API 令牌」页改为读取服务端配额。
- **常用邮箱自动识别**：绑定邮箱时自动识别 QQ、Foxmail、网易 163/126/Yeah 与 Gmail 并预填 SMTP/IMAP 服务器参数及授权码指引，详细服务器设置收起至「高级设置」。
- 新增 `tests/beta.test.js` 覆盖邀请内测与配额相关测试。

### Changed
- **收件箱 AI 摘要**：点击后在邮件正文上方展开简报，通过 SSE 实时显示一句话概括。核对原文后，按重要程度显示关键信息，并列出邮件明确提出的待办、截止时间和回复要求。缺少依据的栏目自动隐藏，相对时间保留原文，点击具体事项可展开引用。
- 收件箱摘要生成支持重试与重新生成。切换邮件会取消旧请求，重新生成失败时保留上一版完整摘要。
- 全局 AI 助手支持流式渲染 Markdown，并与写信助手统一标题、列表、引用、表格和代码块的样式。窄屏中的宽表格和长代码可在各自区域横向滚动。
- 重做全局 AI 助手的工具调用界面。回复上方显示单行实时进度，展开后可按顺序查看工具名称、状态和结果摘要，并进一步查看参数和结果预览。
- 操作确认改为对话内卡片，支持确认、取消和发送邮件前预览正文。助手提问统一为卡片，支持单选、多选和自由输入。
- 全局 AI 助手改为通过 SSE 实时显示模型回答，保留工具执行进度，并支持停止生成时取消模型请求。
- 优化「设置」页资源用量卡片网格、「用户管理」页内测邀请码卡片及「API 令牌」页配额徽章的视觉层级、状态提示与响应式布局，统一现有设计变量与扁平边框卡片风格。
- 切换登录账号时按 `user.id` 重置 `AppShell` 状态，避免跨账号界面状态残留。
- 更新 `.env.example`、`docker-compose.yml` 与 `README.md`，补充 OIDC 邀请内测与配额环境变量文档。

### Fixed
- 处理 SSE 中文分片、连接中断与停止后残留片段；容器镜像包含前后端共用的流解析模块。

## [1.0.0] - 2026-12-18

首个正式开源版本。

### Added
- **多账号邮件客户端**：多账号 IMAP/SMTP 收发、IMAP IDLE 实时推送、WebSocket 新邮件通知、定时发送、邮件打开追踪与阅读设备/地理分析。
- **AI 写作助手与全局助理**：写信助手支持多轮澄清提问及多模态图片识别/文档解析；全局 AI 助理基于 Function Calling 提供 20+ 邮件、提醒、搜索与知识库工具。
- **个人知识库**：联系人画像、事项脉络、参考资料、写作风格自动沉淀与变更溯源回滚。
- **效率与通知工具**：通讯录分组、HTML 邮件模板、节日自动祝福（内置通用 HTML 模板兜底）、自动转发、企业微信推送/回调与服务 API。
- **开箱即用与认证支持**：内置本地 `scrypt` 账密登录模式（`AUTH_MODE=local|oidc`），支持管理员初始化、用户注册及白名单审批；OIDC 模式兼容纯数字及 UUID/字符串 `sub`。
- **统一配置与可选 mTLS**：新增 `apps/server/src/config/appConfig.js` 与 `paths.js`；`MTLS_ENABLED` 支持 `auto|true|false`，普通单机部署不再强制依赖 `certs/*.pem`。
- **Monorepo 与容器化部署**：采用 npm Workspaces 标准结构（`apps/server`、`apps/web`、`scripts`、`tests`）并拆分后端 `services/` 与 `utils/`；提供 `Dockerfile`、`docker-compose.yml`、Nginx 示例模板、证书生成脚本（`npm run gen:certs`）、Node 原生单元测试（`npm test`）及 CI 流水线。
- **开源治理文档**：补全 MIT `LICENSE`、`SECURITY.md`、`CONTRIBUTING.md` 及 Issue/PR 模板。

### Fixed
- 修复 AI 写作助手上传图片时未向大模型传递 `image_url` 多模态载荷及请求体大小限制问题，支持视觉模型直接读图。
- 修复 `Permissions-Policy` 过期指令浏览器控制台警告，以及发件人子域名头像拉取与 `404` 报错。

### Changed
- 全面解耦源码中硬编码的个人域名与宿主机路径，改为环境变量驱动。
- 移除仓库中误跟踪的 `.user.ini`、`.htaccess` 与 `.well-known` 残留文件，整合为单一根 `package-lock.json`。
