# Windows 性能版：实现边界与验收

**基线 `ac0ae7a`。Windows 性能版未达到可发布状态。** 本记录不新增 SCM、Named Pipe 服务或安装包，也不改变现有 Go 稳定版。

## 当前差异

| 环节 | 已有 | 未完成 |
| --- | --- | --- |
| 服务启动 | Rust CLI 区分 `service`、`system-service`、`gui` | `system_mode.rs` 明确只允许 Linux；`service.rs` 的 Windows 分支返回错误，未注册服务调度程序、生命周期或监听器 |
| IPC | `ipc.rs` 里有 Windows 客户端，进程尝试打开管道并使用既有 JSON 协议 | Windows 客户端还未限定为本机受信的发行版管道，未在发送前验证对端所有者，未对同步读取设置响应字节上限和超时；没有对应服务端的安全描述符、远程客户端拒绝、SID 与并发验收 |
| 数据与信任 | 受管理模式有精确 HTTPS 来源、系统受信证书、禁代理和禁重定向；未批准时无连接，机器模式不可从 GUI 读取任意附件路径 | 这些限制尚没有接到 Windows 发行版；Windows 状态／配置目录的所有者、DACL、重解析点和原子更新尚未验证，不能直接使用用户态路径 |
| 硬件采集 | Windows 后备路径可返回目标 OS/架构 | CPU、内存、磁盘均明确为 unsupported；没有对应 Windows 正式采集 |
| 安装 | 桌面 QA NSIS 支持性能版标签；另有 **Go** 专用 SCM QA 安装构建 | Rust 性能版尚无经验证的 SCM Setup.exe。普通桌面包不能作为服务版；也不能把 Go 服务复用后仍标为 Rust 安装 |

## 建议最小实现

仅支持 Windows 10/11 x64 和一个由管理员预先授权的本地操作员。不自动纳管，首次设置没有批准的目标和凭据时不得发生网络请求。

1. 两版安装器都须把完整受授权后台作为真正的 SCM 服务注册（不是启动项、计划任务或额外提权助手），安装成功时即启动、开机自动启动；服务启动失败不能隐报成功，GUI 和托盘始终为普通用户进程。先完成独立性能版的 SCM 注册、状态回报、停止和超时测试。服务身份显式配置；采用 LocalSystem 时，应验证身份，只启用该工作流必需的权限。稳定版和性能版不可抢占服务名、管道或数据目录。不能把普通进程启动或成功编包算作已进入 SCM。
2. 管道不接受远程客户端。使用显式 DACL 只授权服务及该操作员必要读写权限，不能授予用户创建管道实例或改权限；GUI 连接固定本机端点，并在写注册信息、密码等之前验证连接的管道属于预期服务身份。请求和响应都限长、限时、限并发，检测取消与关闭；非法请求不落日志秘密。测试正常用户、其他普通用户、远程客户端和假管道。
3. SCM 配置和受保护的机器状态只能由管理员及服务身份写，不跟随用户指定路径、目录重解析点或弱权限文件，不自动迁移旧用户目录。仅对管理员批准的 HTTPS origin 使用系统信任，拒绝重定向、代理、其他来源和 GUI 提供的 CA/路径。不加任意命令、扫描、控制接口。
4. Windows 原生硬件采集和打包单独验：用正式系统 API 获取能够验证的数据，不猜测不支持字段，不回退到命令行。版本声明、独立升级和卸载须匹配真实 SCM 状态、状态保留及错误分支；签名版只在真实系统验收后生成。

## 构建和验收层级

- Linux 主机可用固定 Rust 与 MinGW sysroot，先做 `cargo check --locked --target x86_64-pc-windows-gnu --no-default-features`，再做默认 CPUI 功能的同目标检查和发布构建。GNU 跨构建只证明编译/链接及 PE 结构，不证明 GUI、驱动、SCM 或 ACL；正式发布优先用 Windows 原生 MSVC 工具链核验依赖、安装器与代码签名。
- 真机前先用专用 Windows 10/11 x64 VM 快照做安装器、自动启动、无登录启动、停止/重启、更新/卸载、弱 DACL／目录别名、SID 拒绝、管道所有权和 GUI 退出测试。用仅本地测试 HTTPS 证明授权注册与库存上报；不向外网自动注册。分别记录正常重启后和服务账号更换后结果。
- 权威参考：[Rust Windows GNU 支持](https://doc.rust-lang.org/rustc/platform-support/windows-gnu.html)、[Windows 管道安全](https://learn.microsoft.com/windows/win32/ipc/named-pipe-security-and-access-rights)、[CreateNamedPipeW](https://learn.microsoft.com/windows/win32/api/namedpipeapi/nf-namedpipeapi-createnamedpipew)。

## 云端构建证据

在隔离的 Debian 13 x64 工作区，使用按 Rust 官方 2026-11-27 稳定通道清单校验 SHA-256 的 Rust/Cargo 1.100.1 与 Windows GNU 标准库，以及按 Debian trixie 官方签名索引校验的 MinGW GCC 14.2、MinGW-w64 12.0 和 binutils 2.44；工具仅解包到检查目录，未安装到宿主系统。分别编译并静态识别 C 与 Rust 的空操作样例为 x86-64 PE32+；未运行这些 PE。工具链验证不等于 SCM 安装验证。当前环境没有 Windows VM/运行时或真实安装器验证设施。

基线源码在该工具链下通过两个锁定依赖的交叉检查：`cargo check --locked --target x86_64-pc-windows-gnu --no-default-features` 与 `cargo check --locked --target x86_64-pc-windows-gnu`（默认 CPUI）。这仅覆盖编译目标的类型和依赖检查；不证明 UI、服务或安装可用。

随后两种配置均完成锁定依赖、离线的 debug 链接。用 `file` 和 `objdump` 静态确认产物为 x86-64 PE32+。无界面版 SHA-256：`2a1fa11d72f9b3bbbfbdbb55769b7c98a1657c766a1ff3320ada2dcaff68e9e4`；CPUI 版：`7f1f14af99cb82d392865b01e8a1fa8e514773ca0fc856a7690b1b8764c9262e`。这是基线 `ac0ae7a` 的未签名可执行文件，不是 Setup.exe；未在 Windows 上运行，不证明 SCM、自动启动、托盘或兼容性。
