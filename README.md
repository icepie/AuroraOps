# AuroraOps

AuroraOps 是面向内网运维与信创环境的设备管理平台。管理员在 Web 控制台登记和管理设备、查看资产与连接状态、处理协助请求，并在授权范围内访问远程桌面和终端。设备端提供 Go + MyGo 稳定版和 Rust + CPUI 性能版。

## 功能概览

| 模块 | 可以做什么 |
| --- | --- |
| 设备管理 | 局域网发现、手动连接、自定义登记字段、位置与部门管理、连接状态和 Wake-on-LAN |
| 远程协助 | 设备端申请协助，与管理员双向发消息和附件，接收系统通知并确认指定消息 |
| 远程桌面与终端 | 从同一设备工作区进入桌面或终端。桌面按设备能力提供 Airhand、RDev/Weylus 或 MJPEG，剪贴板和系统声音等能力取决于协议与端侧环境 |
| 资产与运维 | 硬件盘点、变动记录、服务监控、软件与文件管理、客户端发布 |
| 运维智能体 | 会话与流式输出、运行中断和恢复、工具执行审批。由管理员配置模型服务，按设备与操作权限使用 |
| 独立部署 | Go 服务端与 React 管理台可同源部署。数据库支持 SQLite、MySQL 和 PostgreSQL，对象存储可按需配置 |

客户端的功能和安装支持按**版本、操作系统、架构、桌面会话和协议**验收。银河麒麟、UOS 和 Windows 的交付范围以相应的测试记录为准。离线升级目前有验签、隔离存放和状态检查，应用更新与回滚见专项设计。 [发布验收](docs/发布验收.md) · [离线升级](docs/离线升级.md)

## 快速开始

### 在本机验证服务端和管理台

需要 Go（[服务端模块](server/go.mod)声明 1.26.2）、Node.js 22.18+、Bun 1.3.14、Python 3 和 curl。以下命令从仓库根目录运行。

```bash
(cd web && bun install --frozen-lockfile)
./scripts/smoke-local.sh
```

脚本使用临时 SQLite 数据库，检查服务端 HTTP、设备 TCP 监听、生产静态资源和 Vite 开发入口，结束时关闭测试进程。需要停留在控制台手动操作时，按[服务端指南](docs/服务端指南.md)启动本地服务，再运行 `(cd web && bun run dev)`。

### 使用 Docker Compose 运行

在仓库根目录运行以下命令。Compose 默认使用持久化 SQLite，管理入口绑定在本机回环地址。

```bash
export AURORA_JWT_SECRET="$(openssl rand -hex 32)"
docker compose up -d --build
curl -fsS http://127.0.0.1:8000/healthz
```

打开 <http://127.0.0.1:8000/>。首次初始化后，在部署主机上从容器私有文件 `/app/storage/first-admin.json` 读取初始账号和密码，按部署指南保存凭据并移除该文件。持久部署请保存并复用部署专用 JWT 密钥。接入其他机器前，按部署指南配置 HTTPS 与设备通道。 [Docker 部署](docs/guide-zh-CN/docker-server.md) · [生产部署](docs/部署指南.md)

### 构建与测试

| 范围 | 命令 |
| --- | --- |
| 服务端与 Web | `./scripts/test-all.sh` |
| Go 稳定版 | `(cd client-go && go test ./... && go build ./cmd/auroraops-client)` |
| Rust 性能版 | `(cd client-rs && cargo test --locked)` |
| 客户端打包脚本 | `python3 scripts/test-client-package.py` |

客户端工具链、系统依赖、测试包和安装方式见[客户端开发指南](docs/客户端开发指南.md)与[客户端打包与验收](docs/客户端打包与验收.md)。

## 仓库结构

| 目录 | 职责 |
| --- | --- |
| [`server/`](server/) | Gin、GORM 与 Casbin 服务端，负责身份、设备通道、业务数据和权限 |
| [`web/`](web/) | React 19、TypeScript、Vite、Tailwind CSS 4 管理台 |
| [`client-go/`](client-go/) | Go + MyGo v0.11.1 稳定版，支持统一入口和服务／GUI 拆分 |
| [`client-rs/`](client-rs/) | Rust + CPUI 性能版，支持统一入口和服务／GUI 拆分 |
| [`packaging/`](packaging/) · [`scripts/`](scripts/) | 安装包、构建、测试和本地冒烟 |
| [`docs/`](docs/) | 产品需求、系统设计、部署手册和验收记录 |

## 文档入口

| 任务 | 文档 |
| --- | --- |
| 定义产品范围、角色和验收标准 | [产品需求](docs/产品需求.md) · [发布验收](docs/发布验收.md) |
| 理解系统如何连接和处理数据 | [系统架构设计](docs/superpowers/specs/系统架构设计.md) · [远程桌面与控制](docs/远程桌面与控制设计.md) · [设备发现与注册](docs/设备发现与注册.md) |
| 开发接口、控制台或客户端 | [开发指南](docs/开发指南.md) · [服务端指南](docs/服务端指南.md) · [客户端开发指南](docs/客户端开发指南.md) |
| 部署、升级和运维 | [部署指南](docs/部署指南.md) · [发布与运维](docs/发布与运维.md) · [对象存储](docs/对象存储.md) |
| 找专项规格、界面规范和历史证据 | [项目导航](项目导航.md) |

## 许可证

项目许可证见 [MIT License](LICENSE)。仓库内第三方组件及其许可声明见对应目录。
