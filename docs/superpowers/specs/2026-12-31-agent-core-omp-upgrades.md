# AuroraOps Agent 核心演进设计规格（参考 oh-my-pi / omp）

> 日期：2026-12-31
> 状态：待确认
> 范围：`server/internal/pkg/agent/`、`server/internal/module/agent/`（Go 服务端智能体核心循环、工具执行、上下文与回放）

## 1. 背景与参考基线

AuroraOps 现有 Agent 核心（`server/internal/pkg/agent/` + `server/internal/module/agent/`）已完成 OpenAI Completions / Responses / Anthropic Messages 三协议流式对话、工具审批、子代理委派、手动压缩与恢复、历史分支和工作区页面联动。

参考 `oh-my-pi`（`packages/agent/src/` 中的 `auto-parallel`、`output-budget`、`blob-broker`、`compaction`、`append-only-context`、`replay-policy`、`edit`、`pause`），本规格规划 5 项高价值内核升级，面向**多机并发运维、长日志排查、跨模型切换与高可靠配置修改**场景，按阶段渐进落地。

---

## 2. 分阶段演进目标

### Phase A：只读工具自动并发 + 输出预算与 Artifact 暂存（最高 ROI）

1. **只读工具并发调度（参考 `auto-parallel`）**
   - 在 `internal/pkg/agent` 的工具接口中新增可选能力接口：
     ```go
     type ConcurrencySafeTool interface {
         ReadOnly() bool
     }
     ```
   - 标记只读工具：`list_devices`、`device_telemetry`、`list_files`、`read_file`、`grep`、`glob`、`cua_list_tools`、`web_fetch`、`web_search`。
   - 写/危险工具（`exec_command`、`batch_exec_command`、`write_file`、`edit_file`、`cua_call`、`subagent`、`ask`）保持串行执行与审批门控。
   - **调度策略**：当模型单轮返回多个 `tool_calls` 时，将连续的只读工具分组为并发批次（默认并发上限 `maxParallelTools = 6`），使用 `errgroup` / bounded worker 并发执行，按原始 `tool_calls` 顺序回填 `tool` 结果消息与 `tool_end` 事件，既提升多机巡检速度，又保证上下文消息顺序确定。

2. **输出预算与大输出 Artifact 暂存（参考 `output-budget` + `blob-broker`）**
   - 替代当前硬截断 `truncateToolText(..., 16000)`：
     - 引入 run 级临时存储 `RunArtifactStore`（内存 LRU 或临时目录，随 run 结束延迟清理，上限如每 run 16MB / 32 份）。
     - 当工具输出超过单条预算（如 `12KB`）时，自动保留**头部 + 尾部摘要**（头 4KB + 尾 6KB），中间替换为结构化提示：
       `[输出已截断，完整内容 84KB / 1420 行已暂存为 artifact: art_01，可用 read_artifact(id="art_01", offset_line=..., limit=...) 分段查看]`
     - 新增只读内置工具 `read_artifact`（`ReadOnly() == true`），支持按行范围与关键词过滤读取暂存的大日志/命令输出，避免撑爆上下文窗口同时不丢失关键报错。

---

### Phase B：跨模型 Replay 策略 + 精确 Token 与自动压缩

3. **跨模型回放清洗策略（参考 `replay-policy`）**
   - 在 `internal/pkg/agent/provider_replay.go` 统一回放归一化规则：
     - 同一线程在 OpenAI ↔ Anthropic 之间切换模型时，自动剥离不兼容的 provider 专属 `reasoning` / thinking signature 字段，保留纯文本推理摘要或安全跳过。
     - 严格校验 `assistant(tool_calls)` 与 `tool(tool_call_id)` 成对闭合，对异常中断残留的孤立 `tool_calls` 补齐合成错误结果，杜绝上游 400 Invalid Request。
     - 工具参数 JSON 解析失败时走容错修复（裁剪前后缀代码块围栏、尾逗号清理）并给出可自纠错的 Schema 提示。

4. **精确 Token 估算、高水位自动压缩与 Prompt Cache 友好（参考 `compaction` + `tokenizer` + `append-only-context`）**
   - 在 `internal/pkg/agent/compact.go` 增加基于字符/CJK 权重 + 图片分辨率的 token 估算器，结合上游返回的最新 `inputTokens` 维护上下文水位。
   - 当水位超过阈值（默认 `80%` 模型上下文上限）时，在下一轮模型调用前自动触发压缩（压缩前仍写 `OpsAgentHistoryBackup` 保留恢复能力），生成结构化运维摘要：
     - 涉及目标设备与系统环境
     - 已确认的诊断事实与关键路径
     - 尚未完成的待办与待验证项
   - 保持历史消息 append-only，不随意改写历史前缀，提升 Anthropic / OpenAI Prompt Caching 命中率。

---

### Phase C：远端文件 Hashline 编辑 + 运行态 Pause/Resume

5. **Hashline 锚点编辑（参考 `edit`）**
   - `read_file` 新增可选参数 `with_line_hashes: boolean`，返回每行 `行号:4位短哈希 | 行内容`（如 `42:a7f2 | server_port = 8099`）。
   - `edit_file` 支持传入 `line_edits: [{ start_line, start_hash, end_line, end_hash, replacement }]`，服务端读取最新文件校验起止行哈希一致后再写入；若文件已被外部修改则明确报错并提示重新读取，显著降低大模型修改远端配置文件的匹配失败率。

6. **优雅暂停与恢复（参考 `pause` + `live-steering`）**
   - 在 `activeRun` 增加 `Pause()` / `Resume()` 信号量与对应接口 `POST /opsAgent/threads/:id/pause`、`/resume`；
   - 在工具执行边界与模型请求前检查暂停态，发送 `run_paused` / `run_resumed` SSE 事件，为后续「CUA 桌面人工接管时自动暂停 Agent、操作完毕一键交还恢复」提供底层支撑。

---

## 3. 验证与测试要求

- **Phase A**：新增 `parallel_tools_test.go`（验证只读并发提速、结果顺序保序、写工具严格串行）、`artifact_store_test.go`（验证截断头尾保留、artifact 分段读取与容量淘汰）。
- **Phase B**：新增 `replay_policy_test.go`（OpenAI ↔ Anthropic 切换回放、孤立 tool_call 清洗）与 `auto_compact_test.go`（高水位自动压缩 + 备份可恢复）。
- **Phase C**：新增 `hashline_edit_test.go`（正常替换、并发修改哈希冲突拒绝）与 `pause_resume_test.go`（边界挂起/恢复与取消安全退出）。
