## 开发环境

- Go 1.26 或更新版本，具体模块版本以 `server/go.mod` 为准。
- Node.js 22.18+ 和 Bun 1.3.14，具体 Bun 版本以 `web/package.json` 的 `packageManager` 为准。用 `bun install --frozen-lockfile` 安装，用 `bun run test:web` 启动 Vitest。
- 本地验证使用 SQLite，无需额外启动 MySQL、PostgreSQL 或 Redis。共享测试或生产可按需使用 MySQL 或 PostgreSQL。
- `git`、`curl` 和 Python 3 用于本地冒烟检查；Docker 为容器部署所需。

接下来按 [系统安装](start-installation.md) 启动，再看 [React 前端构建与部署](web-deploy.md)。
