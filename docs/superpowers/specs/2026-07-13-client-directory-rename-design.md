# `new-client` 目录重命名设计

## 目标

将仓库中的 Rust 客户端目录从 `new-client/` 完整迁移为 `client/`，并保证源码构建、自动化构建、安装脚本和开发文档继续使用唯一且有效的目录路径。

## 范围

- 使用 Git 感知的目录重命名，将 `new-client/` 改为 `client/`。
- 更新仓库内所有有效路径引用，包括：
  - 根目录说明文档；
  - `.gitignore` 与 `.dockerignore`；
  - GitHub Actions 工作流；
  - `scripts/` 下的构建、部署和冒烟测试脚本；
  - `docs/` 下的开发资料；
  - 客户端目录内部的构建、安装和打包文档及脚本。
- 保持客户端二进制、服务和包名不变，包括 `auroraops-agent`。
- 保持历史发布物文件名不变，包括 `auroraops-new-client-full.tgz`；该名称属于外部制品协议，不是源码目录路径。

## 不在范围内

- 不重命名 Rust crate、二进制、systemd 服务或配置文件。
- 不增加 `new-client` 兼容符号链接、别名或迁移 shim。
- 不手工修改 `target/` 中由编译器生成并包含旧绝对路径的缓存文件；重新构建会按新目录生成缓存。
- 不改变客户端行为、网络协议或部署配置。

## 实施方式

采用一次性干净迁移：目录和所有有效调用方在同一变更中切换到 `client/`。不保留双路径，避免后续脚本、CI 和开发文档继续分叉。

相比仅修改目录名，该方式不会破坏构建入口；相比保留兼容链接，该方式能让 `client/` 成为仓库中唯一规范路径。

## 验证

1. 排除 Git 忽略的构建缓存后，仓库中不存在仍指向 `new-client/` 的有效路径引用。
2. 运行：

   ```bash
   cargo check --manifest-path client/Cargo.toml --bin auroraops-agent
   ```

3. 检查 GitHub Actions、根目录脚本及客户端内部脚本均引用 `client/`。
4. 确认 Git 将变更识别为目录移动及必要的引用更新，而不是遗漏或重复目录。

## 成功标准

- 仓库根目录仅存在 `client/`，不存在 `new-client/`。
- Rust 客户端能从新路径通过 `cargo check`。
- 自动化流程、脚本和文档不再依赖旧目录路径。
- `auroraops-agent` 等运行时名称及历史制品名称保持兼容。
