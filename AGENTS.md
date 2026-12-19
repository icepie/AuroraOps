# AGENTS.md

Guidelines for AI coding agents and contributors working in the **AuroraOps** repository.

当前项目文档见 [项目导航](项目导航.md)、[开发指南](docs/开发指南.md)、[服务端指南](docs/服务端指南.md) 和 [部署指南](docs/部署指南.md)。

## 1. Project Overview

**AuroraOps** is an operations device management platform providing device registration/status tracking, remote terminal sessions, remote desktop sessions, Wake-on-LAN, hardware/asset inventory, and RBAC permission management.

### Current Architecture
- **`server/`**: Lightweight Go backend built with **Gin + GORM + Casbin v3 + JWT + Gorilla WebSocket + `log/slog`** (HTTP `:8000`, TCP device channel `:8099`).
  - Supports MySQL, PostgreSQL, and SQLite (used for zero-dependency tests and local smoke runs) with `hg_` table prefix compatibility.
  - Password verification supports both **bcrypt** (for new/updated accounts) and legacy **MD5(password + salt)** hashes for seamless DB migration.
- **`web/`**: React 19 + Vite + Tailwind CSS 4 + TypeScript admin console.
- **Client (`client/`)**: Intentionally removed and scheduled for a clean rewrite. Do **not** restore legacy Weylus/Rust client files or workflows unless explicitly requested.

## 2. Repository Structure

```text
AuroraOps/
├── server/                     # Lightweight Go backend (HTTP :8000, TCP :8099)
│   ├── cmd/server/main.go      # Entrypoint: config, DB, Casbin RBAC, HTTP & TCP graceful shutdown
│   ├── configs/                # casbin.conf, config.example.yaml (copy to config.yaml locally)
│   └── internal/
│       ├── config/             # Strongly-typed YAML config + env overrides (no global singletons)
│       ├── middleware/         # JWT auth, Casbin RBAC enforcement, CORS
│       ├── module/
│       │   ├── auth/           # Site config, accountLogin, logout, member/info, role/dynamic
│       │   ├── system/         # RBAC core: member, role, menu, dept, post + Casbin policy sync
│       │   ├── ops/            # Device, device group, asset, hardware overview, Wake-on-LAN
│       │   └── tunnel/         # TCP :8099 device registry + terminal/desktop WS session manager
│       ├── pkg/                # db, jwt, password, rbac, response
│       └── router/             # Gin route assembly + end-to-end SQLite RBAC/Ops integration tests
├── web/                        # React admin frontend
│   ├── src/
│   │   ├── api/                # HTTP API clients
│   │   └── ...                 # React application, routes and pages
│   └── bun.lock                # Frozen web dependency lock
├── scripts/                    # test-all.sh & local smoke scripts
├── docs/                       # Product docs, guides, and superpowers specs/plans
├── Dockerfile.server           # Multi-stage Docker build (web + server)
└── .github/workflows/          # CI/CD (docker-server.yml)
```

## 3. Environment & Toolchain

- **Go**: `>= 1.26` (`server/go.mod`)
- **Node.js**: `>=22.18.0`
- **Web toolchain**: Bun (`web/package.json` pins 1.3.14), frozen `bun.lock`, Vitest via `bun run test:web`; do not generate npm, Yarn, or pnpm lockfiles in `web/`.
- **Database**: MySQL, PostgreSQL, or SQLite (configured in `server/configs/config.yaml`, copied from `configs/config.example.yaml`)

## 4. Common Commands

### Full Project Verification
```bash
./scripts/test-all.sh
```
Environment toggles: `RUN_SERVER=1`, `RUN_WEB=1`.

### Backend (`server/`)
```bash
cd server

# Run all unit & end-to-end RBAC/Ops integration tests (uses in-memory SQLite)
go test -v ./...

# Build server binary
go build -o temp/auroraops-server ./cmd/server

# Run locally (with -migrate to auto-create tables if starting fresh)
go run ./cmd/server -config configs/config.yaml -migrate
```

### Frontend (`web/`)
```bash
cd web
bun install --frozen-lockfile
bun run dev          # Local Vite server, /admin proxies to Go
bun run test:web     # Vitest: React-side unit and contract checks
bun run typecheck
bun run build        # Production assets in web/dist
```

### Local Smoke Check
```bash
./scripts/smoke-local.sh        # React build, Gin asset/API smoke on :18000, TCP :18099, Vite smoke
./scripts/smoke-local-server.sh # Server-only live HTTP/TCP smoke check (SQLite)
./scripts/smoke-local-web.sh    # Web-only Vite dev smoke
```

## 5. Conventions & Rules for Agents

1. **No Global Config/DB Singletons**: Pass `*config.Config`, `*gorm.DB`, `*rbac.Enforcer`, and `*jwt.Manager` explicitly via constructors so every package stays trivially testable.
2. **No Secrets in Git**: Never commit `server/configs/config.yaml`, certificates, private keys, or real credentials. Only update `configs/config.example.yaml` when adding configuration keys.
3. **API Compatibility**: Keep admin responses wrapped in `{code, message, data, timestamp}` (`internal/pkg/response`) and `/admin/*` paths compatible with `web/` unless refactoring both frontend and backend together.
4. **RBAC Enforcement**: All new admin endpoints must live under the JWT + Casbin `protected` router group in `server/internal/router/router.go`.
5. **Commit Style**: Follow Conventional Commits (`feat:`, `fix:`, `refactor:`, `chore:`, `docs:`, `test:`).
6. **Verify Before Finishing**: Always run `./scripts/test-all.sh` (or `go test ./...` for backend and `bun run build` for frontend).
7. **Trunk-based workflow**: Land verified changes on `main` with a normal push; never force-push and do not require or push a `dev` branch. Temporary local worktrees are fine for isolated testing. Do not commit or push runtime data, secrets, generated credentials, or local deployment files. Keep dependency changes reproducible with the declared Bun version and frozen lockfile.
8. **Design Docs**: Store architecture specs in `docs/superpowers/specs/` and implementation plans in `docs/superpowers/plans/`.

**信创浏览器验证**：生产构建保留官方 `@vitejs/plugin-legacy` 的 JavaScript 兼容输出。不要把 JavaScript polyfill 或开发服务器测试表述为 Tailwind CSS 兼容；银河麒麟、UOS 实机的浏览器版本和样式需单独验证。
