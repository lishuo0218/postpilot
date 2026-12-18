# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- 新增内置本地账密登录模式（`AUTH_MODE=local|oidc`），支持管理员首次初始化、普通用户注册及后台白名单审批，无需外部 OIDC 服务即可开箱即用。
- OIDC 登录支持非纯数字字符串 `sub`（自动映射至本地 `user_id`），兼容 Keycloak、Authentik 等主流开源身份提供商。
- 新增 `server/config/appConfig.js` 统一环境变量配置解析；`MTLS_ENABLED` 支持 `auto|true|false`，普通单机部署不再强制要求 `certs/*.pem`。
- 新增 Docker 一键部署配置（`Dockerfile`、`docker-compose.yml`、`.dockerignore`）、生产级 Nginx 配置模板（`docs/nginx.example.conf`）与开发证书生成脚本（`npm run gen:certs`）。
- 补全开源治理文档（`LICENSE`、`SECURITY.md`、`CONTRIBUTING.md`、Issue/PR 模板）、Node 原生单元测试（`npm test`）及 CI 工作流（`.github/workflows/ci.yml`）。
- 节日祝福邮件新增内置通用 HTML 模板兜底，不依赖本地私有模板资源目录即可开箱预览与发送。

### Fixed
- 修复 AI 写作助手上传图片时未向大模型传递 `image_url` 多模态载荷及请求体大小限制问题，支持视觉模型直接读图。
- 修复 `Permissions-Policy` 过期指令浏览器控制台警告，以及发件人子域名头像拉取与 `404` 报错。

### Changed
- 全面解耦源码中硬编码的个人域名与宿主机路径，改为环境变量驱动。
- 移除仓库中误跟踪的 `.user.ini`、`.htaccess` 与 `.well-known` 残留文件。

## [1.0.0] - 2026-12-18

### Added
- 多账号 IMAP/SMTP 邮件收发、IMAP IDLE 实时推送、WebSocket 通知、定时发送与邮件打开追踪。
- AI 邮件写作助手（支持多轮澄清提问、多模态图片/文档解析）与基于 Function Calling 的全局 AI 邮件助理。
- 个人知识库（联系人画像、事项脉络、参考文档、写作风格自动沉淀与变更回滚）。
- 通讯录分组、HTML 邮件模板、节日自动祝福、邮件自动转发、企业微信推送与服务 API。
