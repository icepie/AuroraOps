# 设备日志体系、存储位置与查询界面设计（草稿）

> **文档状态**：草稿（Draft）· 2026-12-23  
> **适用范围**：`server/`、`client-go/`、`client-rs/`、`packaging/client/`、`web/`（含 Electron 桌面服务端）

---

## 1. 日志分类与职责边界

为避免“管理审计、设备故障排障、安全拦截告警”混在一张表里，AuroraOps 将日志明确划分为 **4 类**：

| 日志类别 | 产生来源 | 主要用途 | 是否自动上报服务端 |
| --- | --- | --- | --- |
| **1. 客户端运行日志（Runtime Log）** | 端侧 `service` / `gui` / `desktop-helper` / `updater` | 排查启动失败、IPC 断开、采集降级、显卡/托盘异常 | 仅按需拉取或打包导出（不持续全量推流） |
| **2. 设备诊断事件（Device Diagnostics）** | 端侧结构化运维事件（注册、换服、盘点、软件/壁纸任务、远程会话） | 运维台查看设备健康与任务链路 | **自动上报**（`/api/v1/client/diagnostics/logs`，支持离线队列重传去重） |
| **3. 安全与合规日志（Security / Tamper / USB）** | 防卸载拦截（`tamper_alert`）、外设插拔/阻断（`usb_event`）、违规外联 | 安全合规审计与实时告警 | **高优先级上报**，写入服务端 `auditlog` 并保留端侧本地副本 |
| **4. 系统日志按需采样（OS Logs）** | Linux `journalctl` / Windows Event Log（System/Application） | 深度排障（驱动崩溃、系统重启原因） | **禁止常驻采集**，仅管理员排障时按时间窗拉取最近 N 条 |

---

## 2. 全平台标准日志位置与权限定义

严格遵循 **“系统服务与普通用户 GUI 日志目录物理隔离”** 原则：服务日志仅 `root`/`SYSTEM` 可写，GUI 日志归属当前登录用户，互不冲突。

### 2.1 Linux（Debian / Ubuntu / 银河麒麟 V10 SP1 / UOS / RPM 系）

| 运行角色 | 发行版 / 变体 | 标准目录位置 | 目录/文件权限 | 文件清单 |
| --- | --- | --- | --- | --- |
| **系统服务（稳定版 Go）** | `auroraops-system-go.service` | `/var/log/auroraops-system/`（通过 systemd `LogsDirectory=auroraops-system` 自动创建） | 目录 `0750` (`root:auroraops`)<br>文件 `0640` | `service.log`（运行日志）<br>`security.log`（安全与防篡改日志） |
| **系统服务（性能版 Rust）** | `auroraops-system-rs.service` | `/var/log/auroraops-system-rs/`（通过 systemd `LogsDirectory=auroraops-system-rs` 自动创建） | 目录 `0750` (`root:auroraops`)<br>文件 `0640` | `service.log`<br>`security.log` |
| **离线待上报队列** | Go / Rust 各自状态目录 | `/var/lib/auroraops-system/diagnostics-queue.jsonl`<br>`/var/lib/auroraops-system-rs/diagnostics-queue.jsonl` | 目录 `0700` (`root:root`)<br>文件 `0600` | 离线结构化事件队列（断网持久化，联网确认后清理） |
| **用户态 GUI** | 普通用户桌面会话 | `${XDG_STATE_HOME:-$HOME/.local/state}/auroraops/logs/` | 目录 `0700`<br>文件 `0600` | `gui.log`（界面、托盘、本机 IPC 连接日志） |

> **systemd 配置配合**：在 `auroraops-system-go.service` / `auroraops-system-rs.service` 中增加 `LogsDirectory=auroraops-system`（性能版为 `auroraops-system-rs`）与 `LogsDirectoryMode=0750`，即使在 `ProtectSystem=strict` 沙箱下 systemd 也会自动挂载可写日志目录，无需放开整个 `/var/log`。

### 2.2 Windows（Windows 10 / 11 / Server）

| 运行角色 | 标准目录位置 | ACL 权限策略 | 文件清单 |
| --- | --- | --- | --- |
| **系统服务（Session 0, `LocalSystem`）** | `C:\ProgramData\AuroraOps\logs\` | `SYSTEM` / `Administrators` 完全控制；`Users` 只读（或仅允许经授权操作员读取） | `service.log`（主服务）<br>`desktop-helper.log`（交互会话桌面采集助手）<br>`security.log`（防篡改/外设拦截）<br>`installer.log`（安装/升级/卸载记录） |
| **离线待上报队列** | `C:\ProgramData\AuroraOps\service-state\diagnostics-queue.jsonl` | 仅 `SYSTEM` 与 `Administrators` 可访问 | 离线结构化事件队列 |
| **用户态 GUI** | `%LOCALAPPDATA%\AuroraOps\logs\` | 当前登录用户私有 | `gui.log`（托盘、界面、Named Pipe 连接日志） |

### 2.3 macOS（研发与管理端）
- 系统级服务：`/Library/Logs/AuroraOps/service.log`
- 用户态 GUI：`~/Library/Logs/AuroraOps/gui.log`

### 2.4 服务端（`server/`）
- **容器部署（Docker）**：默认结构化 JSON 输出至 `stdout`/`stderr`，交由 Docker logging driver（`json-file` 配置 `max-size: 20m`, `max-file: 5`）管理。
- **裸机二进制部署**：默认输出至 `server/configs/config.yaml` 中 `log.dir`（建议 `/var/log/auroraops-server/`），拆分为 `server.log`（应用日志）与 `access.log`（HTTP 访问日志）；业务持久化日志分别存于 `auditlog` 表与设备诊断日志表。

---

## 3. 统一日志格式、轮转与脱敏红线

### 3.1 结构化 JSONL 格式（每行一条 JSON，Go/Rust/Server 统一）

```json
{
  "ts": "2026-12-23T09:15:30.128Z",
  "level": "warn",
  "component": "desktop",
  "event": "desktop.capture.fallback",
  "deviceUuid": "8f2a...9c1d",
  "sessionId": "sess_01j...",
  "requestId": "req_42",
  "msg": "DXGI capture stalled for 2100ms, switching to GDI fallback",
  "fields": {
    "fromBackend": "dxgi",
    "toBackend": "gdi",
    "stallMs": 2100
  }
}
```

### 3.2 稳定事件码命名规范（`<domain>.<subject>.<action>`）
- 连接与注册：`enroll.register.ok`、`enroll.server.switched`、`channel.ws.disconnected`、`channel.ws.reconnected`
- 远程协助：`desktop.session.opened`、`desktop.capture.fallback`、`desktop.session.closed`、`terminal.session.opened`
- 安全与外设：`tamper.uninstall.denied`、`tamper.lease.applied`、`usb.storage.blocked`、`usb.storage.readonly`
- 任务与升级：`software.pkg.installed`、`wallpaper.drift.restored`、`update.apply.failed`

### 3.3 轮转、容量与保留策略（防撑爆磁盘）
- **本地运行日志**：单文件上限 **10 MiB**，最多保留 **5 个 gzip 归档**（`service.log.1.gz` ~ `.5.gz`），单组件总占用 ≤ 60 MiB；超过 30 天自动清理。
- **离线诊断队列**：上限 **500 条或 2 MiB**；队列满时优先淘汰 `debug`/`info`，**严禁覆盖未上报的 `error` 与 `security` 事件**。
- **服务端数据库保留期**：可在后台配置（默认设备诊断日志保留 **30 天**，安全与操作审计日志保留 **180 天**），定时任务按天滚动清理。

### 3.4 强制脱敏红线（落盘与上报双环节执行）
复用已实现的 `SanitizeDiagnosticText`（Go）与 `sanitize_diagnostic_text`（Rust）：
- 严禁记录明文设备密码、管理员密码、JWT、Bearer Token、2FA TOTP 密钥、一次性登记码、剪贴板正文、远程键盘输入内容；
- 命中敏感键名或正则模式时统一替换为 `[REDACTED]` / `[REDACTED_JWT]`。

---

## 4. 控制台「设备日志」界面位置与交互设计

### 4.1 两个入口（全局检索 + 单机深挖）
1. **全局日志中心（`监控与审计 → 设备日志`）**：
   - 与现有 `AuditLogsPage`（管理员操作审计）同级并列，避免混淆“管理员操作”与“终端事件”；
   - 左侧复用 `DeviceScopeSidebar`（按位置/部门筛选），顶部支持按 **日志类别（诊断 / 安全 / 外设 / 任务）**、**级别（Error / Warn / Info）**、**事件码**、**时间范围** 与 **设备关键字** 组合筛选，支持 CSV/JSON 导出。
2. **单设备详情（设备工作区 / `AssetDetailDrawer` → `设备日志` Tab）**：
   - **子视图 A：已上报事件流**——按时间倒序展示该设备的诊断、任务与安全事件，支持展开查看结构化 `fields`；
   - **子视图 B：本机实时日志（在线设备）**——通过 WS 通道按需拉取端侧 `service.log`、`desktop-helper.log`、`security.log` 最近 200/500 行（自动脱敏，支持关键字高亮与筛选）；
   - **快捷操作：「一键下载脱敏诊断包」**——调用端侧 `BuildSanitizedDiagnosticBundle` 打包元信息 + 脱敏日志下载至本地，用于离线/信创现场排障。

---

## 5. 客户端本地查看与排障入口
- **GUI「诊断日志」页**：展示服务日志所在路径（提供“复制路径 / 打开日志目录”按钮）、最近错误、离线队列积压数、以及“一键导出脱敏诊断包”。
- **CLI 排障命令**（统一及拆分服务二进制均支持）：
  - `auroraops-client logs path`：打印当前生效的日志目录与队列路径；
  - `auroraops-client logs export --out /tmp/auroraops-diag.json`：离线一键导出脱敏诊断包。
