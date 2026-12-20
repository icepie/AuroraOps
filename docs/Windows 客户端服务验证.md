# Windows 稳定版系统服务验收

稳定版 Windows 二进制新增独立的 `windows-service` 入口。它由 Windows 服务控制管理器（SCM）启动和停止，以 LocalSystem 运行；不在当前用户桌面启动服务。该入口不是安装器，不负责自行注册、开启网络监听或登记设备。

## 配置与信任边界

- 服务名为 `AuroraOpsClient`。授权管理员在正式安装流程中配置二进制、服务账号及固定启动参数。入口要求 `--server`（一个获准的 HTTPS 源）和 `--operator-sid`（一个可解析的 Windows 用户 SID，而不是所有用户或组）。SCM 的临时启动参数不用于改变配置。
- 服务使用系统证书信任，不接受 GUI 指定的 CA 文件、其他登记服务或 HTTPS 重定向。新装不自动登记；试验阶段，更换已登记的服务端须由管理员另行重新配置。
- GUI 仍用普通用户身份运行。服务使用仅本机的 `\\.\pipe\AuroraOpsMachineServiceV1`，只有 SYSTEM、管理员和配置的那个账号可连接；GUI 在发请求前验证该管道由 SYSTEM 拥有。被授权的普通用户可以按既有协议提交登记码、读状态与提交盘点，不可创建服务管道实例或更改其访问控制。
- 服务状态保存在系统 Program Files 下单独的受保护目录，与开发/普通用户的运行状态分开。目录和现有状态对象的所有者、DACL 及重解析点在启动前校验。系统服务不接受 GUI 传来的图片文件路径；需要图片的模板暂不能用此入口完整登记。后续须通过不提权的文件读取和有界数据交接单独实现。
- 不开放远程终端、屏幕控制、命令执行或代理转发接口；这些不属于本验收。Rust 性能版尚无 Windows 服务端命名管道与 SCM 入口，不能把 Go 稳定版的结论沿用过去。

## 单独的 SCM QA 安装器（无签名、不发布）

在受控构建机运行 `scripts/build-windows-scm-qa-setup.sh OUTPUT_DIRECTORY`，生成 x64 的 `AuroraOps-SCM-QA-Setup-amd64.exe`。它内置同一源码构建的稳定版客户端，不能传入另一个二进制；普通客户端和原 NSIS 每用户文件包仍不包含启用服务的安装入口。取 `BUILD_WINDOWS_SCM_TESTS=1` 可另外生成无系统副作用的测试程序。

仅在隔离 Windows 测试机、经管理员确认后，从已经提权的 PowerShell 执行：

```powershell
.\AuroraOps-SCM-QA-Setup-amd64.exe windows-install-service --approve-system-service --server https://qa.example.invalid --operator-sid '<测试机本地普通用户的 SID>'
```

替换示例域名和 SID；服务端证书须在本机系统信任中。安装器拒绝覆盖同名服务和已有目标目录，先以受保护 ACL 写入内置客户端，再通过标准 SCM 创建 LocalSystem、独立进程、`SERVICE_AUTO_START` 服务。核对 SCM 中的实际命令行、身份和自动启动设置后立即启动，并等待 `SERVICE_RUNNING`。若失败，仅回滚本次创建的服务与文件；无法确认服务已移除时保留新文件并报错，不碰现有安装或已有设备状态。QA 仅支持初装，不提供升级或卸载程序。

普通桌面用户启动安装目录下的客户端时使用 `gui --ipc-addr \\.\pipe\AuroraOpsMachineServiceV1`；不启动或提权桌面端，不自动连接服务端或登记设备。

## 可验证证据与门槛

- 用 Linux Go 测试验证 HTTPS 源限制、禁止重定向、禁止桌面路径读取与其他服务回归。可从构建机交叉编译 Windows x64 客户端和 Windows 单元测试。
- Windows 专用单元测试覆盖 SCM 回调状态转换以及管道 ACL 与拒绝宽泛权限。本次在隔离 Wine 运行了 SCM 回调、安装事务、ACL 解析、内置 PE 和参数检查单元测试；未在 Wine 或 Windows 中注册系统服务。Wine 不代表真实 Windows 服务、权限或安装器验收。
- 真机仍需确认：管理员安装/卸载/升级，生命周期、服务自动启动，受保护目录中的实际 ACL，准备好证书后由授权普通用户通过 IPC 完成登记，拒绝另一个标准用户和非 SYSTEM 创建的同名管道，退出 GUI 不影响服务，以及重启后保持 UUID。证据归入内测记录。
- 原 NSIS QA 模板不变：只是每用户文件包，不创建服务、未签名，不是正式交付件。
