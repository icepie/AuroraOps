# Agent 工作区页面联动与 CUA 观察态设计规格

> 日期：2026-12-31
> 状态：待确认
> 范围：AuroraOps 运维智能体工作区（`AgentWorkspacePage` + `AgentRightPanel` + 服务端 SSE 事件）

## 1. 背景与目标

当前 [AgentWorkspacePage.tsx](../../../web/src/features/agent/AgentWorkspacePage.tsx) 已经具备可停靠的右侧设备工作区 [AgentRightPanel](../../../web/src/features/agent/rdev/right-panel.tsx)（支持 `desktop`、`terminal`、`files`、`telemetry`、`file` 多标签预览、四向停靠与多设备切换），但页面展示与 Agent 工具执行之间仍是静态分离的：

1. Agent 调用 `cua_call` 操作远端桌面时，管理员需要手动展开右面板、手动切换目标设备、手动切到「桌面」标签，且默认处于键鼠可控态，容易误碰干扰 CUA 操作。
2. Agent 调用 `read_file` / `write_file` / `edit_file`、`device_telemetry` 等工具时，右面板不会自动切到对应文件或监控视图；文件被修改后，已打开的文件预览缓存（`file-read-cache`）也不会自动刷新。
3. 当危险工具触发 `approval_request` 时，管理员无法在审批前自动看到目标设备画面或目标文件上下文。

本规格定义一套**以服务端结构化联动提示（`uiHint`）为源、前端「跟随模式（Auto-Follow）」状态机为核心**的工作区联动方案，重点打通 **CUA 桌面自动切换与默认只读观察态** 体验。

## 2. 范围与非目标

### 2.1 本期范围

- **服务端**：在 `approval_request`、`tool_start`、`tool_end` 三类 SSE 事件中新增向后兼容的可选字段 `uiHint`，由统一纯函数根据工具名、参数与权限作用域生成。
- **前端联动引擎**：在 Agent 工作区引入纯状态模块 `panel-linkage.ts`，实现「跟随智能体（Auto-Follow）」状态机、事件映射、防抖与 `Live` 重连回放去重。
- **CUA 桌面联动**：`cua_call` / `cua_list_tools` 触发时，自动展开右面板、切换至目标设备并打开 `desktop` 标签，默认以**只读观察态**（禁止发送键鼠输入）连接实时桌面，并给出清晰的观察态提示与一键解锁控制入口。
- **文件与监控联动**：`read_file` / `write_file` / `edit_file` 联动打开/聚焦文件预览标签并在写入成功后自动失效缓存刷新；`device_telemetry` 联动 `telemetry` 标签；`list_files` 联动 `files` 标签。
- **审批前预览**：`approval_request` 触发时即应用 `uiHint`（如 CUA 操作前先切到桌面、文件修改前先展示目标文件），便于管理员对照现场做审批决策。

### 2.2 非本期目标（保留扩展点）

- 全站跨页面 Agent 抽屉与跨路由跳转（如从设备列表/外设管控页双向联动）。
- 桌面画布上的 CUA 坐标准星 / 点击涟漪 HUD 叠加层（`uiHint` 中预留 `cuaTool` 字段，二期按需扩展坐标）。
- 人工接管暂停/恢复 Agent 执行的双向控制状态机（本期管理员可手动解锁桌面键鼠，但不会自动挂起后端 Agent 循环）。
- 切离 Agent 页面后的右下角桌面画中画浮窗（`desktop-cast-float`）。

## 3. 整体架构与数据流

```mermaid
flowchart LR
    A["Agent 工具执行 / 审批"] --> B["deriveToolUIHint()"]
    B --> C["SSE: approval_request / tool_start / tool_end"]
    C --> D["前端 stream-transitions & panel-linkage"]
    D --> E{"Auto-Follow 状态机"}
    E -- "following" --> F["切换 panelDeviceId / rightTab / fileTab"]
    E -- "paused (用户手动操作过)" --> G["更新待跟随提示条，不抢焦点"]
    F --> H["CUA: DesktopWorkspace (observeOnly=true)"]
    F --> I["File: AgentFilePreview + 缓存刷新"]
    F --> J["Telemetry / Files 工作区"]
```

## 4. 服务端协议设计

### 4.1 `ToolUIHint` 结构

在 `server/internal/module/agent/` 新增结构化提示对象，随既有 SSE 事件作为可选字段下发，完全兼容旧前端：

```go
type ToolUIHint struct {
	Panel    string `json:"panel"`              // "desktop" | "files" | "file" | "telemetry" | "terminal"
	DeviceID uint64 `json:"deviceId,omitempty"` // 目标设备 ID（已通过权限校验）
	Path     string `json:"path,omitempty"`     // panel=="file" 或 "files" 时的远程路径
	CuaTool  string `json:"cuaTool,omitempty"`  // CUA 子工具名（如 "click"、"get_desktop_state"）
	ViewOnly bool   `json:"viewOnly,omitempty"` // panel=="desktop" 时建议以只读观察态连接
	Refresh  bool   `json:"refresh,omitempty"`  // tool_end 后建议刷新前端缓存（如文件写入/编辑完成）
}
```

### 4.2 挂载事件

| SSE 事件 | 触发时机 | 携带规则 |
| --- | --- | --- |
| `approval_request` | 危险工具等待审批前 | 附带 `uiHint`，用于「审批前现场预览」（例如 `cua_call` 先切桌面、`edit_file`/`write_file` 先打开目标文件） |
| `tool_start` | 工具开始执行 | 附带 `uiHint`，触发工作区自动联动 |
| `tool_end` | 工具执行结束 | 仅当工具修改了远端状态且 `isError == false` 时附带 `uiHint`（`refresh: true`），用于刷新文件预览缓存 |

> `subagent_update` 中的子代理工具暂不触发主面板自动跳转，避免并发子任务造成右面板频繁闪烁；如需查看子代理涉及的文件，仍通过点击子代理卡片内的文件 chip 手动打开。

### 4.3 工具到 `ToolUIHint` 的映射规则

由纯函数 `deriveToolUIHint(toolName string, args json.RawMessage, deps *toolDeps, phase string) *ToolUIHint` 计算：

| 工具名 | `panel` | `viewOnly` | `path` | `tool_end` 刷新 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `cua_call` | `desktop` | `true` | — | 否 | 解析 `device_id` 与归一化后的 `tool` 填入 `cuaTool` |
| `cua_list_tools` | `desktop` | `true` | — | 否 | 准备操作桌面时提前就绪观察视图 |
| `read_file` | `file` | 否 | `args.path` | 否 | 打开/切到对应文件预览标签 |
| `write_file` | `file` | 否 | `args.path` | 是（成功时） | 审批/开始时切到文件标签，完成后清缓存重载 |
| `edit_file` | `file` | 否 | `args.path` | 是（成功时） | 同上 |
| `list_files` | `files` | 否 | `args.path` | 否 | 切到文件浏览标签 |
| `device_telemetry` | `telemetry` | 否 | — | 否 | 切到实时监控标签 |
| `exec_command` / `batch_exec_command` | 不自动切换 | — | — | 否 | 命令输出已在对话流内完整展示，避免覆盖用户正在看的桌面或文件 |
| `list_devices` / `grep` / `glob` / `web_*` / `todo_write` / `ask` / `subagent` | 不自动切换 | — | — | 否 | 纯查询/协作类工具，不打扰右面板 |

**权限与兜底约束**：
- 设备 ID 必须复用 `deps.resolveDeviceID(explicitDeviceID)` 解析；若设备不在当前会话允许集合或无权访问，`deriveToolUIHint` 返回 `nil`，不泄露未授权设备 ID。
- 若 `path` 为空，则 `read_file` / `write_file` / `edit_file` 不下发 `panel: "file"`。

## 5. 前端「跟随模式」状态机与防打扰设计

### 5.1 状态定义

在 `web/src/features/agent/rdev/panel-linkage.ts` 中维护纯状态与决策函数：

- **`followEnabled: boolean`**：全局用户偏好，持久化至 `localStorage`（键 `auroraops.agent.autoFollow.v1`，默认 `true`）。
- **`followPaused: boolean`**：本轮临时让权标记（不持久化）。当 `followEnabled === true` 且处于流式运行中时，若用户**手动**执行以下任一动作，`followPaused` 置为 `true`：
  - 点击切换右面板标签
  - 手动切换右面板目标设备
  - 手动关闭右面板（含 `Ctrl/Cmd+J`）
- **`pendingHint: AgentToolUIHint | null`**：记录最新一条被拦截（`!followEnabled` 或 `followPaused`）的联动提示，用于在界面展示可点击的恢复入口。

### 5.2 状态转换规则

1. **收到 `uiHint` 时**：
   - 若 `phase === 'tool_end'` 且 `uiHint.refresh === true` 且 `uiHint.panel === 'file'`：无论是否处于跟随态，**始终**失效 `file-read-cache` 中对应的 `deviceId:path` 缓存，若该文件当前正打开则触发重载（保证展示内容不陈旧）。
   - 若 `followEnabled && !followPaused`：立即应用联动（切设备 → 展开右面板 → 切标签/开文件标签 → 若为 CUA 则启用观察态）。
   - 否则：不改动当前右面板，仅更新 `pendingHint`。
2. **窄屏（mobile / narrow viewport）保护**：
   - 在窄屏模式下（`narrow === true`），右面板会全屏覆盖对话区；为防止自动遮挡对话流与审批卡片，窄屏下**不自动强制展开**右面板，而是将联动转为顶部轻量提示条（用户点一下即可进入对应面板）。
3. **恢复跟随**：
   - 点击提示条中的「跟随智能体」按钮：置 `followPaused = false`，并立即应用 `pendingHint`。
   - 切换会话线程或开始新一轮用户提问时：重置 `followPaused = false`、`pendingHint = null`。
4. **Live 重连与历史回放去重**：
   - 通过 `GET /opsAgent/threads/:id/live` 重连时，服务端会从头回放本轮缓冲事件。前端对连续同步到达的回放事件仅保留**最后一条有效 `uiHint`**，待重放批处理完成后一次性应用，避免界面在几毫秒内连续切换多个标签。
5. **高频切换防抖**：
   - 同一轮内短时间连续触发不同面板联动时，对非 `approval_request` 的面板切换做轻量防抖（`200ms`），同面板同设备不重复触发状态更新。

### 5.3 UI 入口

- **右面板顶栏**：在停靠按钮左侧增加「跟随智能体」开关按钮（图标 + Tooltip：`跟随智能体：开启 / 已暂停 / 关闭`）。
- **轻量提示条**：当 `followPaused && pendingHint`（或窄屏收到 `pendingHint`）时，在聊天区顶部或右面板顶部显示单行提示条：
  - 示例：`智能体正在操作「银河麒麟-md-pc」· 桌面（只读观察）` + `[立即查看]` 按钮。

## 6. CUA 桌面只读观察态联动设计

### 6.1 `DesktopWorkspace` 观察态能力扩展

当前 [DesktopWorkspace.tsx](../../../web/src/features/devices/DesktopWorkspace.tsx) 在挂载后会自动连接远程桌面，并通过内部 `settings.control` 控制是否发送键鼠事件（`canSendInput`）。为了支持 CUA 默认只读观察态且不破坏现有远程桌面页面：

为 `DesktopWorkspace` 新增两个可选 Props：

```ts
interface DesktopWorkspaceProps {
  device: Device;
  online: boolean;
  immersive?: boolean;
  onToggleImmersive?: () => void;
  /** 由外部联动请求进入只读观察态（仅查看，不发送键鼠输入）。 */
  observeOnly?: boolean;
  /** 观察态原因文案（如 "智能体正在执行 CUA 操作"）。 */
  observeReason?: string;
  /** 用户在观察态下主动点击「解锁键鼠控制」时的回调。 */
  onExitObserveOnly?: () => void;
}
```

### 6.2 交互行为

1. **自动进入观察态**：当 `AgentWorkspacePage` 收到 `uiHint.panel === 'desktop' && uiHint.viewOnly === true` 并应用联动时：
   - 将右面板设备切至 `uiHint.deviceId`，标签切至 `desktop`。
   - 向 `DesktopWorkspace` 传入 `observeOnly={true}` 与 `observeReason`（如 `智能体正在执行 CUA 操作（click）`）。
   - `DesktopWorkspace` 保持自动建立视频流（Airhand / Weylus / MJPEG），但强制 `canSendInput = false`（忽略画布指针/滚轮/键盘事件，也不抢焦点）。
2. **明确视觉提示与随时解锁**：
   - 在 `DesktopWorkspace` 状态条展示醒目的只读徽章：`观察模式 · 仅查看`，并提供「开启键鼠控制」按钮。
   - 用户点击「开启键鼠控制」后，触发 `onExitObserveOnly()`：
     - 本轮内记录 `desktopObserveOverride = true`，解除观察态限制并恢复 `settings.control`。
     - 本轮后续的 CUA `uiHint` 不再把用户强制拉回只读，直到本轮结束或用户手动重新切回观察态。
3. **本轮结束后的自然释放**：
   - 当 Agent 本轮收到 `done` 或 `error` 时，自动清除 `observeReason` 并结束强制观察态（或保持平滑提示「智能体已完成操作」），不中断已建立的远程桌面连接。
4. **离线/切换设备边界**：
   - 若 `uiHint.deviceId` 在当前设备列表中离线，仍切到该设备并复用 `DesktopWorkspace` 既有离线提示与上线自动重连机制。

## 7. 关键文件改动清单

### 服务端（Go）

1. [server/internal/module/agent/models.go](../../../server/internal/module/agent/models.go)（或新增 `ui_hint.go`）：定义 `ToolUIHint` 与 `deriveToolUIHint`。
2. [server/internal/module/agent/handler.go](../../../server/internal/module/agent/handler.go)：在 `approval_request`、`tool_start`、`tool_end` 发布事件时注入 `uiHint`。
3. `server/internal/module/agent/ui_hint_test.go`（新增）：覆盖所有工具映射、权限拒绝返回 `nil`、CUA 工具名归一化、`write_file`/`edit_file` 仅在成功 `tool_end` 置 `refresh: true`。

### 管理台（Web / React）

1. [web/src/api/agent.ts](../../../web/src/api/agent.ts)：扩展 `AgentToolUIHint` 类型及 `AgentStreamEvent`（`approval_request` / `tool_start` / `tool_end` 增加可选 `uiHint`）。
2. `web/src/features/agent/rdev/panel-linkage.ts`（新增）：Auto-Follow 状态机、防抖/回放合并、窄屏策略与提示条文案格式化。
3. [web/src/features/agent/rdev/file-read-cache.ts](../../../web/src/features/agent/rdev/file-read-cache.ts)：新增按 `deviceId:path` 定向失效缓存的方法 `invalidateFileReadCache(deviceId, path)`。
4. [web/src/features/agent/rdev/agent-file-preview.tsx](../../../web/src/features/agent/rdev/agent-file-preview.tsx)：支持外部 `refreshVersion` prop，用于 `write_file`/`edit_file` 完成后自动刷新当前预览。
5. [web/src/features/devices/DesktopWorkspace.tsx](../../../web/src/features/devices/DesktopWorkspace.tsx)：支持 `observeOnly` / `observeReason` / `onExitObserveOnly` 观察态控制与状态条提示。
6. [web/src/components/patterns/workspace/DockableDevicePanel.tsx](../../../web/src/components/patterns/workspace/DockableDevicePanel.tsx) & [web/src/features/agent/rdev/right-panel.tsx](../../../web/src/features/agent/rdev/right-panel.tsx)：透传 `observeOnly` props 与顶栏「跟随智能体」开关槽位。
7. [web/src/features/agent/AgentWorkspacePage.tsx](../../../web/src/features/agent/AgentWorkspacePage.tsx)：接入 `panel-linkage`、处理 `uiHint`、渲染暂停跟随提示条、衔接 `DesktopWorkspace` 观察态与文件缓存刷新。
8. `web/tests/agent-panel-linkage.test.ts`（新增）：覆盖 Auto-Follow 状态机、手动操作让权、窄屏不强制覆盖、重连回放去重、CUA 观察态解除与重置。

## 8. 验证与测试计划

1. **后端自动化**：`go test ./internal/module/agent/... ./internal/pkg/agent/... -count=1`，重点验证 `uiHint` 生成与设备权限隔离。
2. **前端自动化**：`bun run typecheck` + `bunx vitest run`，新增 `panel-linkage` 状态机与 `DesktopWorkspace` 观察态单测。
3. **全量回归**：执行 `./scripts/test-all.sh`。
4. **实机 / 端到端手测场景**：
   - 场景 A：关闭右面板状态下让 Agent 执行 `cua_call`（如截屏/点击），确认审批弹窗弹出前右面板已自动展开并切到目标设备桌面，且处于「观察模式 · 仅查看」无法误操作键鼠。
   - 场景 B：CUA 执行期间手动切去「终端」或收起面板，确认后续 CUA 步骤不再强抢焦点，顶部出现「点击跟随」提示条；点击后立即回到桌面。
   - 场景 C：观察模式下点击「开启键鼠控制」，确认可正常键鼠操作，且本轮后续 CUA 事件不再强制锁回只读。
   - 场景 D：Agent 调用 `edit_file` 修改已打开的文件，确认工具完成后右侧文件预览自动刷新为最新内容。
   - 场景 E：刷新页面触发 `Live` 重连，确认不会连续闪烁多个标签，直接落在当前活动工具对应的视图。
