# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- **飞书新邮件推送与卡片 2.0**：在「设置 → 飞书」配置企业自建应用及接收目标，实时收信与手动同步后自动推送通知卡片（与企业微信共存，支持测试卡片）。卡片支持头部动态配色（待回复/有截止为橙色，其余为蓝色）、最多 3 个状态与附件标签（`text_tag_list`），以及默认折叠的「AI 详情」与「附件列表」面板；开启 AI 摘要后复用收件箱摘要输出概述、要点、待办、截止时间与回复要求，并优先通过 CardKit（`cardkit:card:write`）流式更新（未开通时自动降级 `PATCH`）。
- **飞书工作台免登与身份绑定**：支持通过 `FEISHU_SSO_APP_ID`、`FEISHU_SSO_APP_SECRET`（可选 `FEISHU_SSO_REDIRECT_URI`）启用 OAuth2 免登（`/api/auth/feishu/start` → `/api/auth/feishu/callback`）。新增 `feishu_identity_map` 按 `(tenant_key, open_id)` 绑定邮局账号，在「设置 → 飞书」支持绑定、重绑与解绑；未绑定时在登录页引导绑定，已绑定且通过白名单校验的用户直接进入收件箱（`/inbox`）。
- **全局 AI 助手侧栏调宽**：桌面端可拖动左边缘或用方向键调整宽度（最多占工作区一半），浏览器记住宽度，双击恢复默认。
- **OIDC 邀请内测**：新增 `beta_invites` 数据表与邀请码管理服务；管理员可在「用户管理」生成单次有效（7 天过期）邀请码、查看记录并撤销未兑换码（仅存摘要与末六位），受邀用户凭码自助开通，未持码用户仍可等待审批。
- **资源配额控制与用量展示**：支持 `QUOTA_MAILBOXES`（默认 2）、`QUOTA_INBOX`（默认 5000）、`QUOTA_SENT`（默认 5000）、`QUOTA_TOKENS`（默认 10）；「设置 → 邮箱账号」新增配额进度卡片与超限提示，「API 令牌」页改为读取服务端配额。
- **常用邮箱自动识别**：绑定邮箱时自动识别 QQ、Foxmail、网易 163/126/Yeah 与 Gmail 并预填 SMTP/IMAP 参数及授权码指引，高级选项默认折叠。
- **单元测试**：新增 `tests/feishuSso.test.js`、`tests/feishuPush.test.js` 与 `tests/beta.test.js`。

### Changed
- **收件箱 AI 摘要**：点击后在正文上方通过 SSE 实时显示一句话概括，核对原文后按重要程度展示关键要点、待办、截止时间与回复要求（支持展开引用、重试、重新生成与取消旧请求）。
- **全局 AI 助手交互升级**：改为 SSE 流式输出与统一 Markdown 渲染（宽表格/代码支持横向滚动），重做单行工具调用进度与详情展开，操作确认和助手提问统一为对话内卡片，支持停止生成。
- **界面与细节优化**：QQ 邮箱图标改用腾讯官方 Logo SVG；优化「设置」资源用量、「用户管理」邀请码与「API 令牌」配额徽章视觉层级与响应式布局；切换账号时按 `user.id` 重置 `AppShell` 状态。
- **文档与部署**：更新 `.env.example`、`docker-compose.yml` 与 `README.md`，补充 OIDC 邀请内测、配额与飞书免登环境变量说明。

### Fixed
- 飞书返回 `230006` 时明确提示机器人能力未启用；遇到权限错误时提示所需权限并支持刷新缓存凭证后重试一次。
- 修复 SSE 中文分片、连接中断与停止后的残留片段问题，并在容器镜像中包含前后端共用的流解析模块。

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
