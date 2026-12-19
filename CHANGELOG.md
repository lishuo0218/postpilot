# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed
- 全局 AI 助手改为通过 SSE 实时显示模型回答，保留工具执行进度，并支持停止生成时取消模型请求。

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
