# AuroraOps 客户端架构演进规格：服务/GUI 二进制拆分、采集稳定性与 Wayland PipeWire 运行时加载

- **日期**：2026-12-23
- **适用范围**：`client-go`（Go + MyGo）、`client-rs`（Rust + CPUI）、`web`（多机预览带宽调度）
- **合规声明**：本文仅采用通用系统工程设计思路，独立为 AuroraOps 编写，不引入任何 GPL 代码或依赖。

---

## 1. 服务与 GUI 独立二进制拆分

在保留现有单可执行文件（`auroraops-client` / `auroraops-client-rs`）向后兼容的前提下，新增**纯服务**与**纯 GUI**两个独立入口，便于按需裁剪依赖、缩小 root/SYSTEM 服务攻击面，并支持纯无头服务器部署。

| 变体 | 统一二进制（保留） | 独立服务二进制（无 GUI 依赖） | 独立 GUI 二进制（普通用户会话） |
| --- | --- | --- | --- |
| **稳定版 (Go)** | `cmd/auroraops-client` | `cmd/auroraops-service`（不导入 `internal/gui`） | `cmd/auroraops-gui`（不导入 `internal/service`） |
| **性能版 (Rust)** | `auroraops-client-rs` | `auroraops-service-rs`（支持 `--no-default-features` 零 CPUI 编译） | `auroraops-gui-rs`（`required-features = ["gui"]`） |

### 构建示例

```bash
# Go 拆分构建
(cd client-go && CGO_ENABLED=0 go build -trimpath -o temp/auroraops-service ./cmd/auroraops-service)
(cd client-go && go build -trimpath -o temp/auroraops-gui ./cmd/auroraops-gui)

# Rust 拆分构建（服务零 GUI 依赖）
(cd client-rs && cargo build --release --no-default-features --bin auroraops-service-rs)
(cd client-rs && cargo build --release --features gui --bin auroraops-gui-rs)
```

---

## 2. 屏幕采集卡帧自愈与后端降级策略

- **Windows 采集卡帧状态机**（`client-go/internal/desktop/capture_policy.go`、`client-rs/src/capture_policy.rs`）：
  - 默认顺序：`dxgi -> gdi`（支持 `preferGDI` 反转）。
  - 首帧宽限 `3000ms`，正常采集期间 `2000ms` 无帧进展先触发 `RefreshPrimary`（重建 DXGI 输出复制）；刷新后 `1000ms` 仍无新帧则触发 `FallbackBackend` 切换至 GDI。
- **Linux 采集后端策略**：
  - 支持 `AURORAOPS_SCREEN_BACKEND=drm|x11|wayland|fbdev` 环境变量强制指定，方便现场与 QA 排障。
  - 默认策略：Wayland 会话下按 `drm -> x11 -> wayland -> fbdev`；X11 会话下按 `x11 -> drm -> fbdev`。

---

## 3. Linux Wayland（xdg-desktop-portal + PipeWire 0.3 `dlopen`）设计

### 3.1 兼容红线
- 银河麒麟 V10 SP1 ARM64 / Debian 11 基线为 **glibc 2.31**，且老系统通常未预装 PipeWire 0.3。
- **硬规则**：发布二进制**禁止在链接期硬链接 `libpipewire-0.3.so.0`**，避免在无 PipeWire 的 X11/老发行版上直接启动失败。

### 3.2 运行时加载流程
1. **环境探测**：检查 `WAYLAND_DISPLAY` 是否非空，并通过 `dlopen("libpipewire-0.3.so.0")` / `dlopen("libpipewire-0.3.so")` 验证宿主机 PipeWire 0.3 可用（已在 `client-rs/src/tray.rs` 实现 `linux_pipewire_runtime_available()`）。
2. **D-Bus Portal 授权会话**：
   - 调用 `org.freedesktop.portal.ScreenCast`：`CreateSession` → `SelectSources`（`types=1` Monitor、`cursor_mode=2` Embedded、`persist_mode=2` 持久化授权令牌）→ `Start`（弹出系统级用户授权确认框，完全符合 AuroraOps“桌面协助需要明确授权、可见提示和随时终止”要求）→ `OpenPipeWireRemote` 获取 PipeWire FD。
   - 若同时需要输入注入，同步通过 `org.freedesktop.portal.RemoteDesktop` 申请键鼠会话。
3. **PipeWire 流接入**：
   - 通过 `dlsym` 解析 `pw_init`、`pw_thread_loop_new`、`pw_context_connect_fd`、`pw_stream_new`、`pw_stream_connect`、`pw_stream_dequeue_buffer` / `pw_stream_queue_buffer`，将视频帧回调接入现有 JPEG/H.264 编码管线。
   - 当用户点击系统顶栏“停止共享”或 Portal 关闭流时，立即向服务端发送 `desktop.closed` 并记录审计事件。

---

## 4. 托盘宿主探测与会话生命周期

- **Linux 托盘**：不再仅凭 `DBUS_SESSION_BUS_ADDRESS` 判断，改为组合检查图形显示（`WAYLAND_DISPLAY` / `DISPLAY`）、会话总线（`DBUS_SESSION_BUS_ADDRESS` 或 `$XDG_RUNTIME_DIR/bus`）及运行时 `dlopen` 探测 `libayatana-appindicator3.so.1` / `libappindicator3.so.1`。无宿主时保留主窗口入口。
- **Linux 注销区分**：通过 `dlopen("libsystemd.so.0")` 调用 `sd_pid_get_session` + `sd_session_get_state` 判断会话状态是否为 `"closing"`，避免桌面注销被误判为 GUI 崩溃。
- **Windows 托盘**：检查非 Session 0 交互会话，并对提升权限的托盘窗口调用 `ChangeWindowMessageFilterEx(..., TaskbarCreated, MSGFLT_ALLOW, ...)` 放行 Explorer 重启广播。

---

## 5. 多机预览墙协议与带宽调度

- **协议层**（`client-go/internal/agent/desktop.go`、`client-rs/src/desktop.rs`）：
  - `DesktopConfigPatch` 新增可选 `requestId`（非 0 递增、支持 32 位回绕防乱序覆盖）。
  - 支持 `fps: 0` 暂停视频帧采集与发送（保持控制会话存活），后续收到 `fps: 1..=60` 立即恢复并推送首帧。
- **前端调度层**（`web/src/features/ops/previewBandwidth.ts`）：
  - 不可见设备直接下发 `fps: 0` 暂停；
  - 可见设备先保留至多 `100 Kbps` 基础份额，剩余总预算按 **放大窗口 4x : 缩略图 1x** 权重注水分配，单设备达到分辨率/帧率需求上限后将余量让渡给其他设备。
