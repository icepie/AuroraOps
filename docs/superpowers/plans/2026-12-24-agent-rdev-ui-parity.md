# Agent（rdev 组件）UI 对齐计划

> 生成时间：2026-12-24 · 参照 rdev 提交 `30d54b9`
> 目标：把 `web/src/features/agent/rdev/` 与 rdev `web/ui/components/agent/`（当前 72 个文件）在 UI 与功能上对齐。
> 约束：保留 AuroraOps 的 REST+SSE 协议，只做事件到 rdev 组件模型的适配；面板内容复用 AuroraOps 自有 Terminal / Files / Desktop / Telemetry 工作区。

## 最终状态（收尾）

- 既定范围内（Phase 0 冻结的 REST+SSE 协议、复用 AuroraOps 工作区、rdev 开发向能力不做）的 UI 对齐与功能对齐已完成并验证：前端 typecheck ✅、51 个测试文件 / 291 测试 ✅、生产构建 ✅；后端 `go test ./internal/module/agent/... ./internal/pkg/agent/... -count=1` ✅。
- 组件移植：41 → 收尾时为 42 / 72（含 `child-transcript` 等）；其余未移植项均为 Phase 0 范围裁剪（browser/canvas/autojs/skill/goal/worktree/automation/changes）、rdev WS 专属协议实现（thread-sink/protocol/pending-response/queue-actions/use-agent-connection 等）或依赖设备侧新协议（jobs/panel-*）。
- 后端新增能力：模型目录与线程级模型切换、历史搜索/分页/fork（含编辑分支）/pin/recover/reset、队列（含图片附件、取消/提升/重排）、逐轮 token 用量、子代理（同步委派 + 实时事件 + 取消/引导 + 持久化记录），均有单测覆盖。
- 已知遗留（记为后续独立阶段）：设备侧异步 jobs 需扩展协议与 Go/Rust 客户端；子代理后台化与子消息明细分页；rdev 剩余测试用例（thread-sink/right-panel 等）；仓库中 `releases` 公开下载文件名断言与实现不一致导致的 `TestClientDownloadsThroughHTTPRouter` 失败属并行改动，与本计划无关。

## 基线与判定

- rdev：`web/ui/components/agent` 71 文件 14,460 行；`pages/Agent.tsx` 2,290 行；服务端 `agent*.go` 18,403 行 + `internal/agent` 2,913 行。
- AuroraOps：`features/agent/rdev` 约 4k 行（起始 28 文件）；页面 `AgentWorkspacePage.tsx` 1,358 行；`module/agent` 3,576 行；工具现为 17 个（含 subagent；rdev 25 个）。
- 协议：AuroraOps 16 个 HTTP/SSE 端点；rdev 约 35 个 WS 操作 + 23 个 RPC 方法。
- 复用原则：不改协议，阶段 3 用 `thread-sink` 适配层映射现有 SSE 事件。

## 阶段状态

### 阶段 0：冻结范围（完成）
- [x] 逐组件状态表（见文末）
- [x] 右面板复用 AuroraOps 工作区（只移植 rdev 的标签页外壳）
- [x] 协议保持 REST+SSE + 适配层
- [x] rdev 开发向能力（browser / canvas / autojs / skill / goal / worktree）本轮不做

### 阶段 1：展示类原子组件（完成）
- [x] `ask-card`：radio + 数字键 1-9 + Other 自由输入 + 取消/提交 + 已回复/已跳过
- [x] `tool-row` + `diff-view`（@pierre/diffs）+ `image-preview`（路径点击回调 onOpenFile）
- [x] `turn-view`：inline thinking 投影、files 文件 chips、onOpenFile/onCopyLink/onFork 回调
- [x] `message-action-bar`：复制链接 / fork / edit-fork 菜单项；AuroraOps 已接 fork 与「复制消息链接」（`/ops/agent?thread=&message=`，落到消息锚点并滚动定位）
- [x] `approval-card`、`todo-card`、`thinking-block`、`context-window-indicator`（带上限可压缩 Popover）
- [x] `transcript-rows`：图片读取、settledAskCardKeys、groupTools 不打包 ask/失败项、bundleSegment 对齐 rdev 文案
- [x] `compat.ts`：合并 rdev zh 字典 425 条 agent.* 文案
- [x] 主题 token：`diff-added` / `diff-removed`
- [x] 前端测试 `web/tests/agent-rdev-components.test.tsx`（11 条）；`bun run typecheck` 通过
- 说明：`command-output` 保持 AuroraOps 后端 `exit_code/stdout/stderr` 解析格式，仅视觉已与 rdev 同构

### 阶段 1.5：剩余展示组件（完成）
- [x] `file-line-reveal`（行号定位）与文件预览家族（阶段 3 已接入）
- [x] `attachment-raster`、`transcript-resize` 等边缘组件

### 阶段 2：chat-pane 与 sidebar（进行中）
- [x] `chat-pane`：工作指示带当前工具与已用时秒数、压缩中提示
- [x] `chat-pane`：模型下拉（读取 provider `/models` 目录，线程级覆盖，失败时回退全局模型并保留“模型与工具配置”入口）
- [x] `thread-sidebar`：`useThreadUnread` 未读标记（sessionStorage 跨刷新，当前打开且可见时清除）
- [x] `chat-pane`：历史搜索入口（Popover + 300ms 防抖 + 搜索全部会话开关，点击命中跳转线程并滚动到消息）
- [x] 附件处理：图片类型/大小校验（4MB）、最多 4 张、AVIF/SVG/ICO 按需栅格化为 PNG（`attachment-raster`，超限逐步降分辨率）
- [x] `chat-pane`：历史消息分页（默认最新 80 条，`hasMore` + 「加载更早的消息」按钮，合并去重）
- [x] `chat-pane`：队列卡片（编辑/移除/提升/上移下移，队列事件实时同步；支持排队图片附件缩略图，流式期间可仅发图片入队）
- [x] 逐轮 token 用量：`OpsAgentMessage` 记录 `inputTokens/outputTokens`（挂在最后一轮 assistant 消息上），`done` 事件带 usage，上下文环改用最近一轮 `inputTokens`
- [x] `use-composer-draft`：按会话键保存内存草稿，页面图片附件草稿改用该 hook（切换线程自动恢复、会话内共享）
- [x] 会话级输入草稿持久化：`useComposerTextDraft`（sessionStorage，64KB 上限，按 `thread:<id>` / `thread:new` 分键），发送新建线程后清理新会话草稿，删除线程时清除对应草稿
- [x] cwd/分支显示、离线继续确认：**不适用/已替代**——AuroraOps 无固定工作目录/repo 概念（工具按调用传绝对路径），离线处理沿用重连状态与流式拦截
- [x] `thread-sidebar`：`showAll`/`showRunning` 双筛选（至少保留一项）、显示全部时渲染空设备分组、旧 `showRunningOnly` 本地存储迁移
- [x] 后端：`GET /opsAgent/models`（OpenAI/Anthropic 兼容目录）、`UpdateThread` 支持 `model`、Chat/Compact 使用线程级模型（空则回退全局）
- [x] 后端：`GET /opsAgent/history/search`（仅本人会话、user/assistant 消息、LIKE 通配符转义、50 条上限、片段窗口）
- [x] 后端：队列 `GET /queue`、`update/remove/promote/reorder`、`steer` 返回条目与快照、`queue` SSE 帧
- [x] 后端：线程 `pinnedAt` 字段（置顶优先排序）、`POST /opsAgent/threads/:id/fork`（复制到指定消息、校验未完成工具调用/孤立工具结果、禁止对运行中会话分支）
- [x] 前端：消息菜单「从此处分支对话」（用户与助手消息均可）与「编辑并重发」（`mode: before` 只复制用户消息之前的上下文，新分支自动预填原文到输入框并聚焦 composer）、侧栏置顶持久化到服务端（`pinnedAt` 优先于本地置顶）

### 阶段 3：状态机与面板外壳（进行中）
- [x] 右面板文件预览标签：`ToolRow`/文件 chips 点击 → `onOpenFile` → 右面板 `file` 标签；`AgentFilePreview` 复用 `/opsDevice/files/read`（文本高亮/图片/二进制提示/刷新）
- [x] 多文件标签：右面板可同时打开多个文件预览、切换/逐个关闭、按线程持久化到 localStorage（`auroraops.agent.file-tabs.v1`），文件读取按设备+路径 key 重载
- [x] 面板 dock 四向：右/左/上/下停靠（`PanelDock`，面板停靠菜单、对应方向拖拽分隔条、`localStorage` 记忆 `auroraops.agent.panelDock.v1`）；纵向停靠按高度百分比调整（28–72%），全屏沿用原逻辑
- [x] `panel-shortcut`：Ctrl/Cmd+J 快捷切换右面板（输入框/可编辑区域/IME 输入/带修饰键组合时跳过）
- [x] 文件标签拖拽排序：右面板文件标签支持 HTML5 拖拽重排（`reorderPaths` 纯函数 + `onReorderFiles`，顺序随线程标签状态持久化），未知/原地拖放安全忽略
- [ ] 多终端/多文件/多设备实例并发标签、多实例持久化：**范围决定不复刻**——复用 AuroraOps 自有工作区，`TerminalWorkspace` 内置多标签/分屏会话、`FilesWorkspace` 内置多文件标签；外层再叠多实例会重复且多桌面会话存在服务端互斥风险
- [x] `stream-batch`：SSE 文本/推理增量按 16ms 合并（32K 上限、类型变化/未知字段即边界、最终 flush），聊天与 live 重连两条流都接入
- [x] `transcript-resize`：观察视口与内容尺寸，贴底时持续跟随、用户上翻时以 `data-thread-message` 锚点保持视口位置（加载更早消息、展开 diff/图片不跳动）
- [x] `connection-error`：聊天流失败在时间线上方显示可读错误条（`agent not configured:` 走配置引导文案），发送新消息/切换线程时清除
- [x] `path-utils`：Windows/POSIX 路径判断、规范化、拼接、面包屑、项目路径校验（纯函数，含测试）
- [x] 实时轮次状态转换抽离：`stream-transitions`（`createLiveTurn` / `applyTurnEvent` + 交互事件 `applyTodosEvent` / `applyUserMessageEvent` / `applyQueueEvent` / `applyApprovalEvent` / `applyAskEvent`），页面 `applyAgentEvent` 统一走纯转换（审批/提问 dedupe、resolved 按 id 移除、无关事件保持引用）；带 5 条单测
- [ ] 其余 SSE 适配层：`thread-sink` / `protocol` / `pending-response` / `queue-actions` / `use-agent-connection` / `use-workspace-history` / `workspace-history` / `use-thread-models`：**不逐文件移植**——均为 rdev WS/RPC 协议实现，AuroraOps 已用 REST + `stream-transitions` 纯转换 + `stream-batch` 等价覆盖
- [x] 文件预览补充：CSV 表格（引号/转义/CRLF/内嵌换行解析，200 行/64 列上限与截断提示）、Markdown 渲染、HTML 沙箱（CSP + `sandbox="allow-scripts"`，不继承源）、`.diff/.patch` 走 Pierre diff
- [x] 预览头部增强：按扩展名解析文件图标（`file-visuals`：reports 下 md/html→chartColumn、md→fileEmpty、html→appWindow、其他→sourceCode，与 rdev 的 ChartColumn/File/AppWindow/Code 同款 Hugeicons），文件名点击复制路径、文本内容复制、换行切换、刷新按钮；文件标签同步使用图标
- [x] 视频/PDF/音频预览：`video-file-preview`（隐藏释放媒体、恢复播放位置）、`document-file-preview`（PDF iframe + 新标签页兜底、音频播放器），按扩展名接入 `AgentFilePreview`
- [x] `remote-path-browser`：右面板「浏览远程文件」对话框，走 `/opsDevice/files/home` + `/opsDevice/files/list`，路径输入/上级目录/目录深入、点击文件加入预览标签（选中文件复用 `openFileTab`）
- [x] `file-preview-header`：独立预览头部组件（文件图标、点击复制路径、复制内容、刷新、换行切换；窄面板自动收进 More 菜单），`AgentFilePreview` 改为复用该组件；新增**预览/源码切换**（`hasPreview`/`viewMode`/`onViewModeChange`/`previewLoading`，标题区 `role=group`「文件显示方式」分段按钮，预览态隐藏换行开关）
- [x] 文件读取超时：`AgentFilePreview` 远程读取接入 `AbortController` + 30 秒定时器，超时中止并显示「读取文件超时」；卸载/切换文件时中止旧请求，请求结束清理定时器
- [x] 文件读取缓存 `file-read-cache`：按 `deviceId:path` 缓存 30 秒、LRU 上限 32，多文件标签来回切换即时显示；手动刷新（`reloadKey > 0`）绕过缓存并更新缓存
- [x] `file-line-reveal`：文本代码预览增加行号栏（未换行时显示）与「跳转到行」输入（校验范围、换行模式自动切回不换行后定位并居中滚动）
- [x] `file-preview` 双模式渲染：Markdown（≤500KB）/CSV/HTML 默认渲染预览，可切换带行号的源码视图；两态各自独立滚动容器同时挂载（隐藏态 `inert` + `aria-hidden` + 绝对定位不可见），切换保留滚动位置与 DOM 节点；源码态支持换行与跳转到行；选区菜单挂到外层容器，两种视图均可引用到对话/复制；换文件时重置为预览态
- [x] 图标与 rdev 对齐（Hugeicons 同款字形）：`components/ui.tsx` 图标表把仅智能体使用的键改为 rdev 映射（`messagePlus`=BubbleChatAdd、`messageSquare`=BubbleChat、`circleCheck`=CheckmarkCircle02、`circleX`=CancelCircle、`panelLeft/Right`=SidebarLeft/Right、`square`=Square、`eyeOff`=ViewOff、`cornerDownLeft`=ArrowMoveDownLeft、`chevronRight`=ArrowRight01、`folderOpen`=Folder02、`fileEdit`=Edit04），新增 `textWrap`=TextWrap、`rows2`=LayoutTwoRow、`layers`=Layers01、`fileEmpty`=FileEmpty02、`sourceCode`=SourceCode、`chartColumn`=BarChart；智能体组件改用 `textWrap` 换行开关、`rows2` 队列标题、`layers` 分组视图、`down`（ArrowDown01）替代 `chevronDown`/`arrowDown`、`read_file` 用 `fileEmpty`；待办卡/线程侧栏/聊天面板/右面板同步；右面板停靠菜单移植 rdev `ArrangementGlyph`（CSS 画的迷你布局图，填充区域标示停靠侧：触发器显示当前停靠侧、每个菜单项带对应方位字形）替换原通用表格图标 `columns`；全屏按钮改用 `maximize`=ArrowExpand / `minimize`=ArrowShrink（替换 ⤢/⤡ 字符）；右面板桌面页签图标改用 `device`（ComputerIcon，对齐 rdev `Monitor`）
- [x] favicon 修复：`web/public/favicon.ico` 用 `rsvg-convert` 从 `auroraops-mark.svg` 按尺寸重新栅格化并组装为 6 帧 PNG ICO（16/32/48/64/128/256，修正 16px 帧丝带缺口糊成一块）；`index.html` 两个 `rel=icon` 链接加 `?v=2` 版本号以刷新浏览器缓存的旧图标；`BrandingDocument` 在无自定义品牌图标时不再把链接改回未版本化 `/favicon.ico`、保留 SVG 链接的 `type`（有自定义图标时仍统一覆盖）；新增 `tests/favicon.test.tsx`（ICO 帧/透明缺口、index 版本化、BrandingDocument 默认/自定义两种行为）
- [x] 中文兼容：聊天页 `formatClock` 改用 `toLocaleTimeString('zh-CN', { hour12: false })`（24 小时制），`formatDayLabel` 改用 `toLocaleDateString('zh-CN', …)`（如「2025年12月22日周一」，不再受浏览器 en-US 影响显示 “Tue, December 22”）；消息操作栏时间戳 tooltip 用 `toLocaleString('zh-CN', { hour12: false })`；另把 `monitor-primitives.formatClockTime` 与 `ProcessDetailDialog` 启动时间也显式指定 `zh-CN`
- [x] 聊天页（`/ops/chat`，消息协作+远程协助）复用智能体页面组件：消息/协助卡片正文改用 `Markdown`；图片附件用 `ImagePreview`（其源校验扩展到 `blob:`，点击缩略图打开缩放/关闭灯箱，替代页面自建灯箱）；消息列表末尾复用 `ScrollToBottomButton`；输入草稿复用 `useComposerTextDraft`（按 `chat:<deviceId>` 存 sessionStorage）；右面板继续复用 `AgentRightPanel`；新增 `tests/chat-agent-reuse.test.tsx`
- [x] `file-selection-menu` + `panel-selection`：文件预览选中文本后浮现「引用到对话 / 复制」菜单（固定在选区上方、点击不丢选区、外部点击/Esc/滚动/缩放关闭；支持 Pierre diff 的 shadow DOM 选区）
- [x] `file-read-requests` 等价实现（AbortController + 30s 超时 + `cancelled`/epoch 防护 + LRU 缓存）；`canvas-preview` 属 Phase 0 不做的 canvas 工具，不移植
- [x] `thread-navigation`：会话消息目录（右侧位置导轨 + 用户/Agent 消息索引，点击平滑滚动定位，宽屏且用户消息 ≥3 时显示）
- [x] `history-search` 已移植
- [x] `split-panes`、`participants`、`worktree-control`：**按 Phase 0 范围裁剪**（AuroraOps 单面板；无多设备参与者会话与 git worktree 概念）

### 阶段 4：后端能力补齐（待做，按 ROI）
1. [x] 模型列表/切换（会话级覆盖）；[x] 思考等级——按请求的 `reasoningEffort`（default/off/low/medium/high）已存在并发送；逐模型 `reasoningLevels` 元数据未接（provider 通常不提供），暂不做
2. [x] 历史：搜索、fork、pin、分页（`limit/before` 游标 + 前端「加载更早的消息」）、recover（压缩前快照备份 + 恢复接口与菜单）已实现；`switch/peek` 在单面板下由选线程 + `GET /opsAgent/threads/:id` 等价覆盖
3. [x] 队列：update/remove/promote/reorder + 事件帧 + 图片附件（≤4 张、`image/*`、单图 base64 ≤8MB；`steer` 允许仅有图片）
4. [ ] jobs：**需设备协议与客户端支持**（`exec_command` 目前为同步执行、超时上限 120s，协议只有 `exec_command`/`exec_command_res`），记为后续独立阶段
5. [~] subagent：同步委派工具 `subagent`（独立子会话/不继承父历史、默认只读工具集、可指定工具子集、禁止递归、继承父 run 审批、最多 10 轮、部分结果返回）+ 实时进度事件（`subagent_start/update/end`）+ `child-transcript` 折叠卡片（任务/状态/工具列表/推理/工具活动/流式文本/结果）；取消/引导：`POST /opsAgent/threads/:id/subagent/cancel` 与 `/subagent/steer`（子代理运行期登记 cancel 句柄与引导队列，子在边界消费引导；前端卡片提供「引导」输入与「取消子任务」按钮）；运行记录落库（`hg_ops_agent_subagent_run`：任务/工具/OK/结果/错误/子消息 JSON），`GET /opsAgent/threads/:id/subagents` 返回最近 50 条；前端加载历史并与实时运行按 id 合并展示（历史卡片为已完成态，实时同 id 优先），流结束自动刷新；待做：后台 jobs 化子代理、可翻页的子消息明细
6. [x] 按需：`skill`、`goal/loop`、`automation`、`changes/diff`、`cwd/project`：**按 Phase 0 范围不做**
7. [ ] 工具补齐：`javascript/autojs`、`bg`、`echo`、`device_tool`、`browser`（CDP）、`computer`（映射 CUA）、`canvas` 视取舍

### 阶段 5：回归与验收（进行中）
- [x] 既有前端 216 条测试通过；修复既有 `WorkspaceShell` 悬空 `toggleCompactSidebar` 引用（改为 `toggleSidebar`）
- [x] 新增 `agent-rdev-components.test.tsx` 24 条；后端 `provider_models_test.go` 4 条、`history_search_test.go` 2 条、`queue_test.go` 2 条、`queue_images_test.go` 2 条、`subagent_test.go` 2 条、`subagent_events_test.go` 3 条、`subagent_control_test.go` 2 条、`subagent_history_test.go` 2 条、`thread_fork_test.go` 3 条、`history_page_test.go` 1 条、`usage_test.go` 1 条、`history_recover_test.go` 1 条、`thread_reset_test.go` 1 条；前端组件测试增至 70 条（另有 `tests/chat-agent-reuse.test.tsx` 1 条：聊天页复用智能体组件；`tests/favicon.test.tsx` 4 条：favicon 与品牌图标回退）
- [x] 移植 rdev 契约测试：`ask-card`（IME/Shift+Enter 不提交、自由文本 trim、选项身份与数字快捷键修饰键）、`todo-card`（活跃优先排序、blocked/abandoned 展示、aria-controls/aria-expanded/disclosure）、`slash-command`（失败保留草稿、inactive 不发送、参数校验拒绝）、`thread-rename-input`（IME 忽略、失败重试、Enter+blur 只提交一次、Esc 取消）、`thread-navigation`（双作者索引、跳转与 aria-current、窄屏隐藏、20 刻度上限）
- [x] `FilePreviewHeader` 窄面板契约测试（ResizeObserver 驱动断点、操作收进「文件操作」菜单、加载态刷新按钮禁用）
- [ ] 继续移植 rdev `web/tests` 其余相关用例（thread-sink、file-preview、right-panel）——已移植：ask-card、todo-card、slash-command、thread-rename-input、thread-navigation、file-preview-header、panel-shortcut、panel-selection 契约测试
- [x] 后端补充队列测试（运行时+接口）与跨用户队列/审批隔离测试（`isolation_test.go`，并修复队列接口越权时二次响应缺陷）
- [x] 历史恢复：压缩事务内写 `OpsAgentHistoryBackup` 快照，`POST /opsAgent/threads/:id/history/recover` 从最新快照恢复（运行中拒绝、无备份 400、保留备份可重复恢复），前端会话菜单「恢复压缩前历史」
- [x] 工具注册契约测试（`tools_registry_test.go`）：按 AllowTelemetry/Exec/Files/Cua 开关注册全量 16 个工具与核心 5 个工具、每个工具 Schema 为合法 JSON object、危险工具集合精确匹配
- [x] 设备权限范围解析测试（`tool_deps_test.go`）：`resolveDeviceID` 显式 id 作用域校验、多选必须显式指定、单选/默认回退、白名单快照拦截；`canUseDevice` 选区与快照双重限制
- [x] 工具审批链路端到端测试（`approval_pipeline_test.go`）：脚本化 mock provider 触发`write_file` → `approval_request` SSE → `/approve` 接口拒绝/通过 → `approval_resolved`、工具结果（denied by user / 继续执行）、最终回答与落库消息全部校验
- [ ] 每阶段跑 `./scripts/test-all.sh`，桌面与窄屏对照截图

## 71 个组件状态（自动生成）

> 已移植 42 / 72（按文件名；`file-preview` 由 `agent-file-preview` 对应实现，按角色计 43 / 72）；未移植：automation、autonomy、canvas-preview、changes-deck、changes-request、create-project-dialog、cwd-picker、desktop-cast-float、file-preview、file-read-requests、job-cancel、job-guidance、job-notification、jobs-command、jobs-panel、panel-desktop、panel-device、panel-files、panel-terminal、participants、pending-response、protocol、queue-actions、split-panes、thread-sink、use-agent-connection、use-thread-models、use-workspace-history、workspace-history、worktree-control

| 组件 | 状态 |
| --- | --- |
| approval-card | ✅ 已移植 |
| ask-card | ✅ 已移植 |
| attachment-raster | ✅ 已移植 |
| automation | ❌ 未移植 |
| autonomy | ❌ 未移植 |
| canvas-preview | ❌ 未移植 |
| changes-deck | ❌ 未移植 |
| changes-request | ❌ 未移植 |
| chat-pane | ✅ 已移植 |
| child-transcript | ✅ 已移植 |
| command-output | ✅ 已移植 |
| connection-error | ✅ 已移植 |
| context-window-indicator | ✅ 已移植 |
| create-project-dialog | ❌ 未移植 |
| csv-preview | ✅ 已移植 |
| cwd-picker | ❌ 未移植 |
| desktop-cast-float | ❌ 未移植 |
| diff-view | ✅ 已移植 |
| document-file-preview | ✅ 已移植 |
| file-line-reveal | ✅ 已移植 |
| file-preview-header | ✅ 已移植 |
| file-preview | ❌ 未移植 |
| file-read-requests | ❌ 未移植 |
| file-selection-menu | ✅ 已移植 |
| file-visuals | ✅ 已移植 |
| history-search | ✅ 已移植 |
| html-file-preview | ✅ 已移植 |
| image-preview | ✅ 已移植 |
| inline-thinking | ✅ 已移植 |
| job-cancel | ❌ 未移植 |
| job-guidance | ❌ 未移植 |
| job-notification | ❌ 未移植 |
| jobs-command | ❌ 未移植 |
| jobs-panel | ❌ 未移植 |
| message-action-bar | ✅ 已移植 |
| panel-desktop | ❌ 未移植 |
| panel-device | ❌ 未移植 |
| panel-files | ❌ 未移植 |
| panel-shortcut | ✅ 已移植 |
| panel-terminal | ❌ 未移植 |
| participants | ❌ 未移植 |
| path-utils | ✅ 已移植 |
| pending-response | ❌ 未移植 |
| protocol | ❌ 未移植 |
| queue-actions | ❌ 未移植 |
| remote-path-browser | ✅ 已移植 |
| right-panel | ✅ 已移植 |
| slash-command | ✅ 已移植 |
| split-panes | ❌ 未移植 |
| stream-batch | ✅ 已移植 |
| thinking-block | ✅ 已移植 |
| thread-navigation | ✅ 已移植 |
| thread-rename-dialog | ✅ 已移植 |
| thread-rename-input | ✅ 已移植 |
| thread-sidebar | ✅ 已移植 |
| thread-sink | ❌ 未移植 |
| todo-card | ✅ 已移植 |
| tool-icon | ✅ 已移植 |
| tool-row | ✅ 已移植 |
| transcript-resize | ✅ 已移植 |
| transcript-rows | ✅ 已移植 |
| turn-view | ✅ 已移植 |
| types | ✅ 已移植 |
| use-agent-connection | ❌ 未移植 |
| use-composer-autosize | ✅ 已移植 |
| use-composer-draft | ✅ 已移植 |
| use-composer-text-draft | ✅ 已移植 |
| use-thread-models | ❌ 未移植 |
| use-workspace-history | ❌ 未移植 |
| video-file-preview | ✅ 已移植 |
| workspace-history | ❌ 未移植 |
| worktree-control | ❌ 未移植 |
