# Client Directory Rename Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 Rust 客户端目录从 `new-client/` 完整迁移为 `client/`，同时保持构建、CI、脚本和文档中的路径一致且可用。

**Architecture:** 执行一次性干净切换：先移动目录，再更新所有受版本控制的有效路径调用方，不提供旧路径兼容层。生成的 `target/` 缓存不参与文本迁移，通过新路径下的 Cargo 检查重新生成。

**Tech Stack:** Git、Rust/Cargo、GitHub Actions、Shell、PowerShell、Markdown

## Global Constraints

- 客户端目录必须从 `new-client/` 改为 `client/`。
- `auroraops-agent` 二进制、服务、crate 和配置名称保持不变。
- `auroraops-new-client-full.tgz` 等历史发布物文件名保持不变。
- 不创建 `new-client` 符号链接、别名、重导出或兼容 shim。
- 不手工修改 Git 忽略的 `target/` 编译缓存。
- 不改变客户端运行行为、网络协议或部署配置。

---

### Task 1: 移动客户端目录并更新仓库级调用方

**Files:**
- Move: `new-client/` → `client/`
- Modify: `.gitignore`
- Modify: `.dockerignore`
- Modify: `README.md`
- Modify: `.github/workflows/build-linux.yml`
- Modify: `.github/workflows/build-macos.yml`
- Modify: `.github/workflows/build-windows.yml`
- Modify: `scripts/smoke-local-agent.sh`
- Modify: `scripts/smoke-local.sh`
- Modify: `scripts/deploy-windows-agent.sh`
- Modify: `docs/client-ssh-inventory.md`

**Interfaces:**
- Consumes: 当前仓库中以 `new-client/` 为根的 Rust 客户端源码树。
- Produces: 唯一规范客户端源码根目录 `client/`，以及全部指向新路径的仓库级构建入口。

- [ ] **Step 1: 记录受版本控制的旧路径引用**

Run:

```bash
git grep -n 'new-client' -- ':!new-client/target/**'
```

Expected: 输出 `.gitignore`、`.dockerignore`、`README.md`、工作流、脚本、文档及客户端源码树内部的旧路径引用；这些构成本次迁移清单。

- [ ] **Step 2: 移动目录**

Run:

```bash
git mv new-client client
```

Expected: 根目录存在 `client/Cargo.toml`，不存在 `new-client/`。

- [ ] **Step 3: 更新仓库级有效路径引用**

将本任务 `Files` 列出的仓库级文件中，表示源码目录或构建产物路径的 `new-client` 路径段替换为 `client`。示例：

```text
new-client/target        -> client/target
cd new-client            -> cd client
working-directory: new-client -> working-directory: client
${GITHUB_WORKSPACE}/new-client/Cargo.toml -> ${GITHUB_WORKSPACE}/client/Cargo.toml
```

保持历史制品文件名 `auroraops-new-client-full.tgz` 原样。

- [ ] **Step 4: 检查仓库级路径已切换**

Run:

```bash
git grep -n 'new-client' -- .gitignore .dockerignore README.md .github scripts docs
```

Expected: 只允许出现明确保留的历史制品文件名 `auroraops-new-client-full.tgz` 及其说明；不得出现 `new-client/`、`cd new-client`、`working-directory: new-client` 或 `/new-client/` 形式的有效路径。

- [ ] **Step 5: 提交目录移动和仓库级引用更新**

Run:

```bash
git add .gitignore .dockerignore README.md .github scripts docs client
git commit -m "refactor: rename client source directory"
```

Expected: 提交成功，Git 将未修改文件识别为从 `new-client/` 到 `client/` 的重命名。

---

### Task 2: 更新客户端内部路径说明和构建脚本

**Files:**
- Modify: `client/BUILD_QUICKSTART.md`
- Modify: `client/README_BUILD.md`
- Modify: `client/install-kylin-agent-desktop.sh`
- Modify: `client/docker/Dockerfile.linux-builder`
- Modify: `client/docker/Dockerfile.uos-v10`
- Modify: any additional tracked file under `client/` reported by the verification command

**Interfaces:**
- Consumes: Task 1 产生的 `client/` 源码根目录。
- Produces: 客户端内部文档、安装器和容器构建脚本统一使用 `client/` 路径，同时保留历史制品协议名称。

- [ ] **Step 1: 列出客户端内部剩余引用**

Run:

```bash
git grep -n 'new-client' -- client
```

Expected: 输出客户端内部文档、安装脚本或 Dockerfile 中尚未迁移的路径，以及允许保留的历史制品名称。

- [ ] **Step 2: 更新源码与缓存目录路径**

将路径语义的引用切换到 `client`，包括：

```text
cd new-client                              -> cd client
new-client/target                          -> client/target
/work/new-client                           -> /work/client
$BUILD_ROOT/new-client                     -> $BUILD_ROOT/client
$BUILD_ROOT/.new-client-target-cache       -> $BUILD_ROOT/.client-target-cache
/tmp/auroraops-full-build/new-client       -> /tmp/auroraops-full-build/client
/tmp/auroraops-build/new-client            -> /tmp/auroraops-build/client
```

错误信息中的“找不到 new-client 源码”改为“找不到 client 源码”。保持以下制品检查路径中的文件名不变：

```text
auroraops-new-client-full.tgz
/tmp/auroraops-new-client-full.tgz
```

- [ ] **Step 3: 检查客户端内部无旧目录路径**

Run:

```bash
git grep -n -E '(^|[/ $`])new-client(/|$)|cd new-client|WORKDIR /work/new-client|COPY \. /work/new-client' -- client
```

Expected: 无输出。制品名 `auroraops-new-client-full.tgz` 不匹配本检查，继续保留。

- [ ] **Step 4: 检查历史制品名仍然存在**

Run:

```bash
git grep -n 'auroraops-new-client-full\.tgz' -- client/install-kylin-agent-desktop.sh
```

Expected: 安装脚本仍包含同目录和 `/tmp` 两种历史制品查找路径。

- [ ] **Step 5: 提交客户端内部引用更新**

Run:

```bash
git add client
git commit -m "refactor: update client directory references"
```

Expected: 提交成功，客户端内部不再使用旧源码目录路径。

---

### Task 3: 验证新目录构建和迁移完整性

**Files:**
- Verify: `client/Cargo.toml`
- Verify: `.github/workflows/build-linux.yml`
- Verify: `.github/workflows/build-macos.yml`
- Verify: `.github/workflows/build-windows.yml`
- Verify: repository-wide tracked files

**Interfaces:**
- Consumes: Task 1 和 Task 2 完成后的完整路径迁移。
- Produces: 新路径可构建、旧有效路径已清除的验证证据。

- [ ] **Step 1: 验证目录结构**

Run:

```bash
test -f client/Cargo.toml && test ! -e new-client
```

Expected: 命令退出码为 `0`。

- [ ] **Step 2: 从新路径检查主客户端**

Run:

```bash
cargo check --manifest-path client/Cargo.toml --bin auroraops-agent
```

Expected: Cargo 以退出码 `0` 完成，输出包含 `Finished`，不报告路径缺失或编译错误。

- [ ] **Step 3: 验证所有受版本控制文件中的旧名称**

Run:

```bash
git grep -n 'new-client'
```

Expected: 仅允许历史制品名 `auroraops-new-client-full.tgz` 相关行；不得出现旧目录路径、工作目录、Cargo manifest 路径或构建输出路径。

- [ ] **Step 4: 验证工作流指向新路径**

Run:

```bash
git grep -n -E 'working-directory: client|client/(Cargo\.toml|dist/)' -- .github/workflows
```

Expected: Linux、macOS 和 Windows 工作流均显示 `client` 工作目录或制品路径，不含 `new-client` 目录路径。

- [ ] **Step 5: 运行客户端聚焦检查脚本（若已有且可执行）**

Run:

```bash
bash scripts/smoke-local-agent.sh
```

Expected: 脚本以退出码 `0` 完成，并从 `client/` 查找或启动客户端；若脚本需要外部已部署服务，失败信息必须与路径迁移无关，且 Task 3 Step 2 仍是编译验收门槛。

- [ ] **Step 6: 提交验证过程中产生的必要修正**

仅当 Step 1–5 暴露遗漏并已修正时运行：

```bash
git add .gitignore .dockerignore README.md .github scripts docs client
git commit -m "fix: complete client directory migration"
```

Expected: 没有遗漏修正时跳过；有修正时提交成功，并重新运行失败的验证步骤直至通过。
