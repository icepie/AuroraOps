# AuroraOps 后端与权限管理轻量框架迁移方案

> 日期：2026-12-18  
> 目标：将 `server/` 从重型的 HotGo / GoFrame v2 迁移至轻量、可维护的现代 Go 技术栈，完整保留 **RBAC 权限管理** 与 **运维设备/终端/桌面/硬件资产** 核心能力，彻底剥离无关历史包袱，并兼容现有 `web/` 前端（或平滑演进）。

---

## 1. 为什么要换框架（现状盘点）

当前 `server/` 继承了 HotGo 的全量模板，实际模块分布如下：

| 分类 | 现有模块 | 迁移策略 |
| --- | --- | --- |
| **核心运维业务** | `ops_device`、`ops_device_group`、`ops_hardware`、`ops_asset`、`tcpserver`（`:8099` 设备通道/终端/桌面代理）、`websocket` | **核心保留并解耦重写** |
| **权限与系统底座** | `member`（用户）、`role`（角色）、`menu`（菜单/权限标识）、`dept`（部门）、`post`（岗位）、`casbin`（API 鉴权）、`site`（登录/验证码/用户信息）、`config`/`dict`/`log`/`loginlog`/`cron` | **精简保留并重构** |
| **历史冗余包袱** | `pay`、`order`、`cash`、`creditslog`、`wechat`、`curddemo`、`normaltreedemo`、`optiontreedemo`、`testcategory`、`addons/hgexample`、`smslog`、`emslog`、Kafka/RocketMQ、4 套云存储 SDK | **彻底删除** |

剥离后，后端依赖数量可从当前 ~160 条精简至 ~25 条以内，编译速度、内存占用和 AI/人工可维护性都会显著提升。

---

## 2. 推荐技术栈选型

| 层级 | 推荐方案 | 备选方案 | 选型理由 |
| --- | --- | --- | --- |
| **HTTP 框架** | **Gin**（`github.com/gin-gonic/gin`） | **Echo v4** / **Fiber v3** | Gin / Echo 基于标准 `net/http`，与 `gorilla/websocket`、`httputil.ReverseProxy`（远程桌面反代）零适配成本；Fiber 基于 `fasthttp`，做 WebSocket/反向代理时需要额外桥接层，不如标准 `net/http` 顺手。 |
| **数据访问 (ORM/SQL)** | **GORM**（`gorm.io/gorm` + MySQL/PG 驱动） | **sqlc** / **Ent** | 若希望**直接复用现有数据库表结构**并快速迁移 CRUD + 部门数据权限过滤，GORM 成本最低；若追求极致类型安全与零反射，可在新表或核心查询中搭配 `sqlc`。 |
| **RBAC 权限引擎** | **Casbin v2** + `gorm-adapter/v3` | 自研 Role-Menu-API 内存缓存 | 可直接沿用现有 `manifest/config/casbin.conf`（`sub, obj, act` + `keyMatch` + `regexMatch`），与现有角色/菜单权限模型无缝衔接。 |
| **认证与会话** | **JWT**（`golang-jwt/jwt/v5`）+ Redis（Token 黑名单/在线态/踢下线） | — | 与当前登录机制一致，支持单点/多端登录与强制下线。 |
| **配置与日志** | **Koanf**（或 Viper）+ 标准库 **`log/slog`** | — | 移除 GoFrame 全局隐式 `g.Cfg()` 单例（彻底消除单元测试 `init()` panic 问题），依赖全部显式注入。 |
| **设备通道 & 实时通信** | 标准库 `net` TCP（`:8099`）+ `gorilla/websocket`（或 `coder/websocket`） | gRPC / QUIC（配合新客户端重写时可选） | `internal/logic/tcpserver` 里的会话管理（`terminal_manager`、`desktop_manager`）几乎不依赖 GoFrame，可直接平移；新客户端重写时也容易升级协议。 |
| **定时任务** | `robfig/cron/v3` | — | 轻量嵌入式调度，替代 GoFrame cron 包装。 |
| **参数校验** | `go-playground/validator/v10`（Gin 内置） | — | 结构体 Tag 校验，替代 `gvalid`。 |

> **综合首选**：**Gin + GORM + Casbin v2 + Redis + `log/slog` + Koanf**。

---

## 3. 目标目录结构（Clean / Modular Layout）

```text
server/
├── cmd/
│   └── server/
│       └── main.go                 # 统一入口：配置加载、依赖注入、HTTP + TCP 优雅启停
├── internal/
│   ├── config/                     # 强类型 Config struct（Koanf/YAML + Env 覆盖）
│   ├── pkg/
│   │   ├── db/                     # GORM 初始化（MySQL / PostgreSQL）
│   │   ├── cache/                  # Redis 客户端
│   │   ├── jwt/                    # Access/Refresh Token 签发与校验
│   │   ├── rbac/                   # Casbin Enforcer 初始化与策略同步
│   │   └── response/               # 统一响应封装 {code, message, data, timestamp}（兼容现有 web/）
│   ├── middleware/
│   │   ├── auth.go                 # JWT 解析 + 注入 UserContext
│   │   ├── rbac.go                 # Casbin 路由级鉴权（放行白名单 + 超级管理员）
│   │   ├── cors.go                 # 跨域与安全头
│   │   └── audit.go                # 操作日志记录
│   ├── module/
│   │   ├── auth/                   # 登录、登出、验证码、当前用户信息与动态菜单路由
│   │   ├── system/                 # 权限核心：user / role / menu / dept / post / dict / config / log
│   │   ├── ops/                    # 核心运维：device / device_group / hardware / asset / wol
│   │   └── tunnel/                 # 设备通道：TCP :8099 认证心跳、Terminal/Desktop Hub & WS/Proxy
│   └── router/
│       └── router.go               # 统一路由装配（/admin/... 保持与 web/ API 兼容）
├── migrations/                     # SQL 迁移文件（goose 或 golang-migrate）
├── configs/
│   ├── config.example.yaml
│   └── casbin.conf
└── go.mod
```

---

## 4. 权限管理（RBAC + 数据权限）设计要点

为了同时满足「好维护」和「直接对接现有 `web/` 权限页面」，权限体系拆分为三层：

1. **认证层（JWT + Redis）**
   - 登录后签发 JWT（携带 `userId`、`roleId`、`roleKey`、`deptId`、`app`），同时在 Redis 记录会话状态以支持强制下线与权限变更失效。
2. **功能权限层（菜单 + 按钮 + API）**
   - **前端路由与按钮**：`/admin/role/dynamic` 返回当前角色可见的菜单树和 `permissions` 标识列表（如 `ops:device:list`、`ops:device:terminal`）。
   - **后端 API 鉴权**：Casbin 中间件按 `(roleKey, requestPath, method)` 校验；修改角色菜单授权时自动刷新 Casbin 策略（`LoadPolicy` / 同步 `casbin_rule` 表）。
   - **超级管理员**：`roleKey == "super"` 直接放行，避免锁死。
3. **数据权限层（GORM Scope）**
   - 封装可复用的 GORM Scope：`db.Scopes(rbac.DataScope(ctx, "dept_id", "created_by"))`，按角色配置的 5 种数据范围（全部 / 本部门 / 本部门及子部门 / 仅本人 / 自定义部门）自动拼装 `WHERE` 条件，替代 HotGo 的 `hgorm.FilterAuth`。

---

## 5. 分阶段平滑迁移路线（建议 4 个阶段）

### Phase 1：骨架与底座（不影响现有服务）
- 在新分支（或 `server-v2/` 目录，验收后再切换替换 `server/`）初始化 Gin + GORM + Casbin + `slog` + Koanf 骨架。
- 统一响应体格式 `{code, message, data, timestamp}` 与现有 `web/src/utils/http/axios` 保持一致。
- 整理数据库初始化与迁移脚本（保留现有 `hg_admin_*`、`hg_sys_*`、`hg_ops_*` 表结构，或提供迁移 SQL）。

### Phase 2：权限管理与登录链路闭环
- 迁移 `auth`（登录、验证码、`/admin/member/info`、`/admin/role/dynamic`）。
- 迁移 `system` 权限核心：`member`、`role`、`menu`、`dept`、`post` + Casbin 中间件。
- **验收标准**：现有 `web/` 前端可直接登录、渲染侧边栏菜单、完成用户/角色/菜单/部门增删改查及接口鉴权。

### Phase 3：核心运维模块与设备通道迁移
- 迁移 `ops_device`、`ops_device_group`、`ops_hardware`、`ops_asset` 及对应的单元测试。
- 迁移 `tcpserver`（`:8099`）与 `websocket`、`terminal/ws`、`desktop/ws`、桌面代理路由。
- **验收标准**：`web/src/views/ops/*` 全功能可用，所有单元测试与冒烟测试通过。

### Phase 4：切换与清理
- 用新后端替换 `server/`，更新 `Dockerfile.server`、`scripts/test-all.sh`、`AGENTS.md`。
- 如后续开始重写新客户端，可同步在 `internal/module/tunnel/` 定义新版设备接入协议（例如支持 TLS + Protobuf/JSON 或 gRPC/WebSocket）。

---

## 6. 待确认细节（进入 Phase 1 前）

1. **数据库表兼容**：是直接沿用现有数据库里的 `hg_*` 表结构（零数据迁移成本），还是全新建一套干净的 `aurora_*` 表？
2. **前端策略**：新后端优先保持与现有 `web/` 的 `/admin/*` 接口兼容，还是允许顺手重构为标准 RESTful（`/api/v1/...`）并同步修改 `web/src/api/`？
3. **新客户端通信协议**：未来重写客户端时，是继续沿用 TCP `:8099`，还是改为 WebSocket / gRPC over TLS（单端口穿透更友好）？
