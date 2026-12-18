# 安全政策 (Security Policy)

## 支持的版本

目前仅对 `master` 分支最新代码提供安全修复支持。

## 内置安全机制概览

PostPilot 在设计上包含以下安全边界，提交变更或部署时请勿削弱这些保护：

- **凭据加密**：邮箱授权码与 AI API Key 使用基于 `ENCRYPTION_KEY` 的 AES-256-CBC 加密存储。
- **SSRF 防护**：所有用户提供的 IMAP、SMTP 与 AI API 地址在连接前均经过 `apps/server/src/utils/netGuard.js` 校验，阻断内网及保留网段探测。
- **严格 CSP 与安全头**：默认强制下发 `Content-Security-Policy`（基于每请求随机 `nonce`），`Permissions-Policy` 限制敏感设备权限，配合 CSRF 自定义请求头与同源校验。
- **HTML 净化与附件隔离**：邮件正文预览与头像代理均限制可执行脚本与高危 MIME 类型。
- **会话与准入控制**：支持本地 `scrypt` 账密登录或 OIDC PKCE + JWKS 验签（含 Back-Channel Logout 会话撤销），多用户场景下新用户默认进入待审批白名单。

## 上报安全漏洞

**请勿在公开 Issue 中直接披露未修复的安全漏洞。**

如果你发现了安全隐患或漏洞，请通过电子邮件私密联系维护者：

- 联系邮箱：`contact@lishuo.top`
- 邮件建议包含：影响范围、复现步骤、请求/响应示例或修复建议。

我们会在收到报告后尽快确认并评估修复方案，并在发布补丁后与您沟通披露时间。
