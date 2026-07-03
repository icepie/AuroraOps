# 安企神 Linux 客户端功能总结

## 一句话定位

Linux 客户端是安企神终端安全管控平台在银河麒麟/信创桌面上的终端代理与用户交互组件，承担 **终端身份展示、策略接收、本地工具、USB 设备查看、远程协助、旧版安全终端、个人工具添加、数据安全/补丁/加解密/工单辅助** 等能力。

## 运行组件

| 组件 | 作用推断 |
|---|---|
| `/opt/gxtcm/gxtcm` | root 常驻客户端主进程/策略代理 |
| `/opt/gxtcm/tcmuih` | 用户态客户端 UI/托盘入口 |
| `/opt/gxtcm/xtuih2` | WebKit UI 子进程/功能窗口 |
| `/opt/gxtcm/x11vnc/x11vnc` | 远程协助/屏幕控制组件 |
| `/opt/gxtcm/novnc` | 浏览器远控前端资源 |
| `/opt/gxtcm/extensions/chrome_mon` | 浏览器行为监控扩展资源 |

## 界面功能矩阵

| 模块 | 证据截图 | 能力说明 |
|---|---|---|
| 首页 | `nav_home.png`、`visible_home.png` | 展示客户端标识、MAC、所属部门、计算机名、服务器地址、版本、策略更新时间和设备类型。 |
| 工具页 | `nav_tools.png`、`04_tools_page.png` | 桌管工具与个人工具入口，包含 USB 设备、旧版助手、添加个人工具等。 |
| USB 设备 | `visible_usb_device.png`、`05_usb_dialog.png` | 弹窗展示设备名、VID、PID、接入位置和操作列。 |
| 旧版助手/安全终端 | `visible_old_helper.png`、`06_old_helper_window.png` | 旧版安全终端窗口，包含 USB 设备、客户端信息等入口。 |
| 旧版 USB/客户端信息 | `07_old_helper_usb.png`、`08_old_helper_client_info.png` | 旧版助手内部功能入口补采。 |
| 个人工具添加 | `visible_add_personal_tool.png`、`09_add_tool_dialog.png`、`10_add_tool_type_dropdown.png`、`11_add_tool_app_chooser.png` | 支持添加本地工具，配置工具类型、本地应用、工具名、描述、启动参数、管理员权限运行。 |
| 远程协助 | `02_remote_assist_page.png`、`03_remote_assist_submit_validation.png` | 远程协助申请/表单页面，配合 x11vnc/noVNC 组件。 |

## 静态资源识别出的功能项

| 资源关键词 | 功能推断 |
|---|---|
| `copycid` | 复制客户端标识 |
| `remotecontrolrequest` | 远程控制请求 |
| `login` | 登录 |
| `localtool` | 本地工具 |
| `updaterule` | 更新策略 |
| `patchdown` | 补丁下载 |
| `account` | 账号信息 |
| `encfile` | 加密文件 |
| `changeinfo` | 修改信息 |
| `uninstallclient` | 卸载客户端 |
| `showappqrcode` | 显示应用二维码 |
| `worksheet` | 工单/工作流任务 |
| `decfile` | 解密文件 |
| `wftasks` | 流程任务 |
| `decrypt` | 解密 |
| `webtool` | 网页工具 |
| `soft_store` | 软件商店 |
| `mysoft` | 我的软件 |
| `changedep` | 修改部门 |
| `clearrule` | 清除策略 |
| `backup` | 备份 |
| `dtescanner` | 数据安全扫描 |
| `dtestate` | 数据安全状态 |
| `docwmadd` | 添加文档水印 |
| `docwmremove` | 移除文档水印 |
| `lockscreen` | 锁屏 |
| `netshare` | 网络共享 |
| `officemode` | 办公模式 |
| `personmode` | 个人模式 |
| `posoftmgr` | 软件管理 |
| `sscanner` | 安全扫描 |
| `sscreator` | 安全工具创建 |
| `clientcaseviewer` | 工单查看 |
| `usb` | USB 设备 |
| `client` | 客户端信息 |
| `addtool` | 添加个人工具 |

## 与服务端/Windows 管理端的关系

| 维度 | Linux 客户端 | CS/BS 管理端 |
|---|---|---|
| 角色 | 被管终端侧代理和用户交互入口 | 管理员侧策略、审计、资产、系统管理入口 |
| 主要价值 | 展示本机身份、接收策略、提供本地工具和远程协助 | 集中管控、查看日志、下发策略、管理组织权限 |
| 远程能力 | x11vnc/noVNC 组件支持远程协助 | 管理端发起/查看远程控制与终端状态 |
| 数据安全 | 本地资源显示加密、解密、水印、扫描等能力 | 策略与日志侧统一配置和审计 |

## 产品参考结论

1. Linux 客户端是多进程结构，包含 root 代理、用户态 UI、远控组件和浏览器监控扩展。
2. 首页体现“终端身份/连接状态/策略更新时间”，用于确认客户端是否接入服务端。
3. 工具页是 Linux 客户端的核心交互入口，已确认 USB 设备、旧版助手、个人工具添加等功能。
4. 个人工具添加支持本地应用路径、工具名、描述、启动参数和管理员权限运行，说明客户端允许扩展本地运维工具。
5. 远程协助能力由 UI 入口 + x11vnc/noVNC 组件支撑，是 Linux 终端远控的重要实现。
6. 静态资源显示其还具备加密/解密、补丁、账号、工单、策略更新、软件管理、清除策略等更广泛能力，部分能力可能由策略或权限控制显示。
