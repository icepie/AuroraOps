# AuroraOps 协作指南

项目入口见 [README](README.md) 和 [项目导航](项目导航.md)。源码定位、工具链与本地运行见 [开发指南](docs/开发指南.md)。

## 维护范围

- `server/` 是 Go 服务端，使用 Gin、GORM、Casbin v3 和 `log/slog`。数据库支持 SQLite、MySQL、PostgreSQL，兼容 `hg_` 表前缀。账号支持 bcrypt 及迁移用的旧版 MD5 密码校验。
- `web/` 是 React 19、TypeScript、Vite 和 Tailwind CSS 4 管理台。使用 Node.js 22.18+ 和项目声明的 Bun 1.3.14，通过 `bun install --frozen-lockfile` 安装依赖，只维护 `web/bun.lock`。
- `client-rs/` 是 Rust + CPUI 唯一客户端（含统一入口与独立服务、GUI 入口）；旧版 `client/` 与 `client-go/` 均已退役。按当前客户端的功能开关维护 `client-rs/vendor/rdev-desktop/` 与 `client-rs/cua-driver-bridge/`。
- `packaging/client/` 存放安装模板和构建工具定义。`scripts/` 存放本地验证、构建和打包入口。`docs/superpowers/specs/` 和 `docs/superpowers/plans/` 分别存放专项设计和实施计划。

## 代码与兼容性

1. 服务端通过构造函数显式传递配置、数据库、RBAC 和 JWT 依赖。
2. 管理接口保持 `/admin/*` 路径和 `{code, message, data, timestamp}` 响应结构，统一使用 `server/internal/pkg/response`。新增管理接口挂载在 `server/internal/router/router.go` 的 JWT + Casbin 受保护路由组。
3. 客户端涉及设备通道或安装包的改动，检查对应的版本、操作系统、架构和服务入口。Linux 兼容构建以 [客户端打包与验收](docs/客户端打包与验收.md) 为准。`client-rs` 默认启用 `cua-driver`；构建或部署 Linux `client-rs`（含银河麒麟 / Debian 11 glibc 2.31）时，**必须同时开启 CUA 与嵌入式桌面**（`--features embedded-rdev-desktop,cua-native`，并设置对应架构的 `RDEV_DESKTOP_DIST_SUFFIX`，如 `bullseye-amd64`、`bullseye-arm64`），部署后核验 `auroraops-client-rs version` 包含 `cua_built=true`、`desktop_built=true` 且远程桌面 `supportedProtocols` 同时包含 `airhand`、`weylus`、`mjpeg` 三协议；银河麒麟开启 KySec 时需对新部署二进制执行 `kysec_set -n exectl -v verified`。
4. Web 生产构建保留官方 `@vitejs/plugin-legacy` 的 JavaScript 兼容输出。银河麒麟和 UOS 实机的浏览器、样式兼容需单独验证。
5. 本地配置、证书、私钥、真实凭据、运行数据和构建产物留在版本库之外。新增服务端配置键更新 `server/configs/config.example.yaml`。

## 验证与提交

- 服务端和管理台运行 `./scripts/test-all.sh`。单独验证时使用 `RUN_WEB=0` 或 `RUN_SERVER=0`。
- 客户端按 [开发指南](docs/开发指南.md) 运行相应模块的测试和构建。镜像、桌面协议与安装包的验证入口见 [项目导航](项目导航.md)。
- 提交遵循 Conventional Commits。验证通过后使用普通 push 合入 `main`，保留现有提交历史。可用临时 worktree 做隔离测试。
