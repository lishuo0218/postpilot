<p align="center">
  <img src="apps/web/public/favicon.svg" width="112" alt="PostPilot Logo">
</p>

<h1 align="center">PostPilot</h1>

<p align="center">A self-hosted multi-account email client with built-in AI assistants to search mail, extract action items, and draft replies.</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-v1.0.0-4f46e5?style=flat-square" alt="Version v1.0.0">
  <img src="https://img.shields.io/badge/license-MIT-10b981?style=flat-square" alt="MIT License">
  <img src="https://img.shields.io/badge/node-%3E%3D20.19-339933?style=flat-square" alt="Node >= 20.19">
  <img src="https://img.shields.io/badge/stack-React%2019%20%C2%B7%20Express%204%20%C2%B7%20MySQL%208-0ea5e9?style=flat-square" alt="Tech Stack">
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <b>English</b>
</p>

<p align="center">
  <a href="https://post.lishuo.top">Live Demo</a> ·
  <a href="#use-cases">Use Cases</a> ·
  <a href="#project-structure">Project Structure</a> ·
  <a href="#deployment">Deployment</a> ·
  <a href="#development">Development</a> ·
  <a href="#security">Security</a> ·
  <a href="docs/service-api.md">Service API</a> ·
  <a href="LICENSE">MIT License</a>
</p>

PostPilot syncs incoming mail over IMAP and sends mail over SMTP. You can unify work and personal mailboxes in one inbox, filter by account, or simply ask the assistant: *"Which emails need my reply today, and by when?"*

Access to the hosted demo requires SSO login and administrator approval. Screenshots below are from the live UI with fictional accounts, messages, tasks, and AI responses.

![PostPilot Dashboard](docs/screenshots/dashboard.png)

## Use Cases

### Jump from Action Items Back to Source Emails

Click a task on the dashboard to jump directly to the original email thread in the inbox, download attachments, reply inline, or run an AI summary to extract deadlines. Press `Ctrl + K` or `⌘ + K` to quickly search emails and contacts.

![PostPilot Inbox](docs/screenshots/inbox.png)

### Draft Replies with Tool-Calling AI Assistants

The global AI assistant executes multi-step tools (searching emails, reading details, querying contacts/knowledge) with transparent step-by-step progress, and requires explicit user confirmation before sending, forwarding, or deleting messages. The Compose Writing Assistant also supports multi-turn clarification questions and multimodal image/document understanding.

![PostPilot AI Assistant](docs/screenshots/assistant.png)

### Additional Capabilities

| Scenario | Capabilities |
| --- | --- |
| Unified Inbox | Filter by account or unread status, switch split/single-pane layouts, bulk read/delete, and receive real-time IMAP IDLE + WebSocket updates. |
| Templates & Scheduling | Manage contact groups, reusable HTML templates, scheduled sending, holiday greetings, and per-read open tracking analytics. |
| Personal Knowledge Base | Store writing style preferences, contact profiles, ongoing project timelines, and reference documents with change logs and rollback. |
| Automation & Notifications | Configure auto-forwarding, WeCom push/bot commands, and reminders. |
| External Integration | Issue scoped API tokens or connect via optional mTLS to send emails and manage templates via the [Service API](docs/service-api.md). |

## Project Structure

### Tech Stack

| Layer | Technologies |
| --- | --- |
| Frontend | React 19, React Router 7, Vite 8, CSS Modules, Oxlint |
| Backend | Node.js (`>=20.19`), Express 4, WebSocket (`ws`), SSE streaming |
| Mail Protocols | `imapflow` (IMAP sync & IDLE), `mailparser`, `nodemailer` (SMTP) |
| Data & Auth | MySQL 8 (`mysql2`), built-in `scrypt` local auth / OIDC (PKCE + JWKS), optional mTLS |
| AI & Parsing | OpenAI-compatible multimodal & tool-calling APIs, `pdf-parse`, `mammoth`, `xlsx` |
| DevOps & Testing | npm Workspaces Monorepo, Docker / Docker Compose, PM2, Nginx, `node:test`, GitHub Actions |

### Directory Layout

The repository follows a standard **npm Workspaces Monorepo** layout with `@postpilot/server` and `@postpilot/web` under `apps/`, sharing a single root `package-lock.json`:

```text
postoffice/
├── apps/
│   ├── server/                   # @postpilot/server backend package
│   │   ├── package.json
│   │   └── src/
│   │       ├── app.js            # Express HTTP & optional mTLS HTTPS entrypoint
│   │       ├── config/           # Env config (appConfig), root paths (paths), DB schema (database)
│   │       ├── middleware/       # Auth, CSRF, rate limiting, security headers, validators
│   │       ├── routes/           # HTTP / SSE API routes (mail, AI, knowledge, auth, service API)
│   │       ├── services/         # Stateful business services (AI agent, IMAP sync/IDLE, KB, WeCom, scheduler, WS)
│   │       └── utils/            # Stateless utilities (AES crypto, JWT, SSRF guard, sanitization, scrypt)
│   └── web/                      # @postpilot/web React frontend package
│       ├── package.json
│       ├── vite.config.js        # Outputs production bundle to root public/
│       ├── public/               # Static icons and 404.html
│       └── src/
│           ├── components/       # App shell, AI writing assistant, editors, modals
│           ├── lib/              # API client, auth context, WebSocket, local state
│           ├── pages/            # Home, Inbox, Compose, Login, Knowledge, Settings, etc.
│           ├── routes/           # Auth route guard (RequireAuth)
│           └── styles/           # Design tokens and global stylesheets
├── scripts/                      # Maintenance, cert generation, demo seeding, migration & test scripts
├── tests/                        # Unit tests powered by Node's built-in node:test runner
├── docs/                         # Deployment guide, DB schema, Service API, Nginx example & screenshots
├── certs/                        # Optional mTLS certs directory (README.md only; *.pem gitignored)
├── .github/                      # Issue / PR templates and CI workflow
├── Dockerfile                    # Multi-stage production Docker image
├── docker-compose.yml            # One-command MySQL 8 + PostPilot stack
├── .env.example                  # Environment variables template
├── ecosystem.config.sample.js    # Sample PM2 process config
└── package.json                  # Workspace root & unified npm scripts
```

## Deployment

### Option A: Docker Compose (Recommended for Quick Start)

Out of the box, Docker Compose starts MySQL 8 and PostPilot with `AUTH_MODE=local` and `MTLS_ENABLED=false` — no external OIDC server or TLS certificates required:

```bash
git clone https://atomgit.com/li_shuo/postoffice.git
cd postoffice
cp .env.example .env
# Replace JWT_SECRET and ENCRYPTION_KEY in .env with strong random values
docker compose up -d --build
```

Open `http://localhost:2269` to initialize your administrator account and get started.

### Option B: Bare-Metal / Source Deployment

Requires Node.js `>=20.19` (Node `22.x` recommended), npm, and MySQL 8:

```bash
git clone https://atomgit.com/li_shuo/postoffice.git
cd postoffice
npm ci
cp .env.example .env
```

Create the MySQL database (`CREATE DATABASE post_office DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`), configure `.env`, then build and start:

```bash
npm run build
npm start
```

Verify the health endpoint:

```bash
curl -fsS http://127.0.0.1:2269/health
```

For production Nginx reverse proxy, PM2 setup, OIDC integration (supports numeric and UUID/string `sub`), and optional mTLS instructions, see [docs/deploy.md](docs/deploy.md) and [docs/nginx.example.conf](docs/nginx.example.conf).

## Development

### Architecture Overview

```mermaid
flowchart LR
    UI["React 19 · Vite 8"] -->|HTTP| API["Node.js · Express 4"]
    API -->|Auth| Auth["Local Auth / OIDC"]
    API --> DB[("MySQL")]
    API -->|Send| SMTP["SMTP"]
    IMAP["IMAP"] -->|IDLE| Sync["Mail Sync"]
    Sync --> DB
    Sync -->|WebSocket| UI
    Sync --> WeCom["WeCom"]
    API --> Agent["AI Assistant"]
    Agent <-->|Tool Calling| Model["LLM API"]
    Agent -->|SSE Progress| UI
```

### Local Dev Server

```bash
# Terminal 1: start backend with watch mode (port 2269)
npm run dev

# Terminal 2: start Vite frontend dev server (port 5173, proxies /api and /ws)
npm run dev:web
```

### Common NPM Scripts

| Script | Description |
| --- | --- |
| `npm start` | Start backend server (`apps/server/src/app.js`) |
| `npm run dev` | Start backend with `node --watch` |
| `npm run dev:web` | Start Vite frontend dev server on port `5173` |
| `npm run build` | Build frontend production assets into `public/` |
| `npm run lint` | Run `oxlint` checks on frontend source |
| `npm test` | Run unit tests in `tests/*.test.js` |
| `npm run gen:certs` | Generate self-signed local mTLS certificates in `certs/` (see [certs/README.md](certs/README.md)) |
| `npm run seed:demo` | Preview or seed sample emails and contacts ([scripts/seed-demo.js](scripts/seed-demo.js)) |

## Security

PostPilot implements defense-in-depth protections for self-hosted deployments:

- **Encrypted Credentials**: Mailbox passwords, AI API keys, and WeCom secrets are encrypted at rest with AES-256-CBC using `ENCRYPTION_KEY`.
- **Outbound SSRF Guard**: User-configured IMAP, SMTP, and AI API endpoints are validated by `netGuard` to block loopback, private, and reserved IP ranges.
- **Strict CSP & Security Headers**: Enforces per-request nonce-based `Content-Security-Policy`, `Strict-Transport-Security`, and `Permissions-Policy`.
- **CSRF & Rate Limiting**: Mutating endpoints verify `X-Requested-With` and `Origin`/`Referer`, backed by tiered rate limiters and dynamic IP blacklisting.
- **Session & Access Control**: Supports `scrypt` local auth or OIDC PKCE + JWKS verification (with Back-Channel Logout revocation) and admin approval whitelisting.

See [SECURITY.md](SECURITY.md) for vulnerability reporting guidelines.

## Contributing & License

- Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a Pull Request.
- Release history is tracked in [CHANGELOG.md](CHANGELOG.md).
- Licensed under the [MIT License](LICENSE) (Copyright © 2026 li_shuo).
