# AuroraOps

AuroraOps 是一个面向运维设备管理、远程终端、远程桌面会话、Wake-on-LAN 和硬件资产管理的轻量运维平台。项目由 **Gin + GORM + Casbin v3** 轻量 Go 服务端与 **Vue 3 / Naive UI** 管理后台前端组成（原客户端已移除，计划独立重写）。

## 功能范围

- **权限与系统管理**：JWT 认证、Casbin v3 动态 RBAC 鉴权、用户、角色、菜单（动态路由）、部门、岗位管理。
- **设备与分组管理**：设备 CRUD、分组管理、在线状态、Wake-on-LAN 魔术包唤醒。
- **远程终端与桌面通道**：TCP `:8099` 设备通道管理 + WebSocket 终端/桌面会话桥接。
- **硬件与资产管理**：设备硬件资产（CPU/GPU/内存/磁盘等）录入与硬件概览聚合展示。

## 项目结构

- `server/`：轻量 Go 服务端（Gin + GORM + Casbin v3），默认 HTTP 端口 `8000`，TCP 设备通道端口 `8099`。
- `web/`：Vue 3 + Naive UI 管理后台前端，构建后静态资源自动挂载到服务端静态目录。
- `scripts/`：一键测试与本地冒烟验证脚本。
- `docs/`：文档与架构迁移方案。
- `AGENTS.md`：AI 编程助手与协作者开发规范。

## 本地开发

服务端（先复制 `server/configs/config.example.yaml` 为 `server/configs/config.yaml`）：

```bash
cd server
go run ./cmd/server -config configs/config.yaml -migrate
```

前端：

```bash
cd web
pnpm install
pnpm run dev
```

## 测试与构建

一键运行服务端集成测试、服务端编译与前端生产构建：

```bash
./scripts/test-all.sh
```

本地实时 HTTP + TCP 冒烟测试（使用临时 SQLite，无需启动 MySQL/Redis）：

```bash
./scripts/smoke-local-server.sh
```

构建服务端 Docker 镜像：

```bash
docker build -f Dockerfile.server -t your-dockerhub-user/auroraops-server:latest .
```

## License

[MIT](./LICENSE)
