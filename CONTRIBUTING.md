# 贡献指南 (Contributing Guide)

感谢你关注并参与 **PostPilot**！无论是修复 Bug、完善文档还是提交新功能，我们都非常欢迎。

## 开发环境要求

- Node.js `>= 20.19.0`（推荐 Node.js `22.x`）
- MySQL `8.0`
- npm `>= 10`

## 本地开发流程

1. Fork 本仓库并克隆到本地：

```bash
git clone <your-fork-url>
cd postoffice
npm ci
cp .env.example .env
```

2. 创建数据库并配置 `.env`：

```sql
CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

在 `.env` 中填入数据库连接信息及随机密钥（可用 `openssl rand -base64 32` 生成 `JWT_SECRET`，`openssl rand -hex 16` 生成 32 字符 `ENCRYPTION_KEY`）。
本地开发默认采用 `AUTH_MODE=local`，无需提前搭建外部 OIDC 服务或生成 `certs/*.pem` 即可直接启动；首次访问前端页面即可初始化管理员账号。

3. 启动后端与前端开发服务器：

```bash
# 终端一：启动后端（端口默认 2269，文件变更自动重启）
npm run dev

# 终端二：启动 Vite 前端开发服务器（端口 5173，自动代理 /api 与 /ws）
npm run dev:web
```

## 代码规范与提交前检查

提交 PR 前请确保以下命令全部通过：

```bash
npm test       # 运行后端单元测试
npm run lint   # 运行前端 oxlint 检查
npm run build  # 构建前端产物，确认无编译报错
```

> 注意：不要将 `.env`、`certs/*.pem` 或 `public/`（构建产物已由 `.gitignore` 忽略）提交进 Git 仓库。

## 目录概览

- `apps/server/src/app.js`：Express 服务入口（HTTP + 可选 mTLS HTTPS）
- `apps/server/src/config/`：环境变量解析（`appConfig.js`）、路径解析（`paths.js`）与数据库初始化（`database.js`）
- `apps/server/src/middleware/`：鉴权、CSRF、限流、安全头、参数校验中间件
- `apps/server/src/routes/`：HTTP 路由接口（`auth.js`、`inbox.js`、`email.js`、`ai.js` 等）
- `apps/server/src/services/`：核心业务服务（AI Agent、收发信同步、知识库、企微、定时任务、WebSocket）
- `apps/server/src/utils/`：无状态纯工具模块（加密、JWT、SSRF 防护、脱敏、密码哈希等）
- `apps/web/src/`：React 19 + Vite 8 前端源码
- `scripts/`：运维、迁移、证书生成与演示脚本
- `tests/`：基于 Node 原生 `node:test` 的单元测试

## Commit 规范

推荐采用 Conventional Commits 格式：

- `feat(scope): ...` 新增功能
- `fix(scope): ...` 修复缺陷
- `refactor(scope): ...` 代码重构
- `docs: ...` 文档更新
- `test: ...` 补充或修改测试
- `chore: ...` 构建、依赖或配置维护
