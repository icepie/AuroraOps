# 安企神产品功能总结与参考分析
> 基于本目录中的 CS 控制台截图、BS Web 路由截图、前端路由与中文文本静态分析生成。用于产品参考、竞品分析、功能盘点和后续方案设计。
## 一句话定位
安企神/终端安全管控平台是一套面向企业终端的综合管控与审计系统，核心覆盖 **终端资产管理、策略管控、DLP/文档安全、行为审计、网络审计、云备份、风险分析、系统组织权限管理**。
## 产品能力总览
| 模块 | 能力概述 | 典型场景 | BS 路由数 | CS 截图数 |
|---|---|---|---:|---:|
| 首页与态势总览 | 提供管理入口、终端概况、待审批事务、策略使用情况和客户端申请等总览能力。 | 运维人员日常进入系统后的全局状态查看；快速进入待办/审批/客户端申请处理 | 6 | 12 |
| 终端信息与实时管理 | 围绕单台或批量终端进行资产、进程、服务、软件、账号、文件、屏幕、消息、密码重置、文件分发等管理。 | 定位终端资产和在线状态；远程查看进程/服务/软件/账户/文件 | 14 | 16 |
| 安全策略中心 | 集中配置安全策略，覆盖终端管理、设备管控、网络管理、文档安全、安全检查、终端审计、零信任和流程审批。 | 按部门/终端组下发安全策略；控制 USB、打印、外设、网站、邮件、防火墙等行为 | 29 | 18 |
| 日志审计中心 | 汇总本地审计、网络审计和文档安全审计日志，是产品的审计取证与风险追溯核心。 | 追踪文件操作、U 盘、打印、刻录、进程、屏幕等本地行为；审计 URL、网页搜索、邮件、文件传输、IM/协作软件行为 | 26 | 69 |
| 文档云备份与数据保护 | 围绕终端文档备份、文件检索、备份查看、备份配置和操作日志构建数据保护能力。 | 集中备份终端关键文档；按文件条件检索备份内容 | 7 | 23 |
| 终端安全与资产风险 | 覆盖系统补丁、硬件资产、安全检查、风险日志、资产变更、硬件变化、信息变化、磁盘空间、性能异常等安全运维点。 | 发现缺失补丁和资产变更；查看安全检查结果和风险事件 | 5 | 11 |
| 行为分析与效率洞察 | 以终端行为数据为基础，分析工作效率、开关机/在线时长、加班、离职风险等管理指标。 | 管理层查看员工/部门工作效率趋势；发现异常加班、异常离职风险或异常使用行为 | 1 | 23 |
| 系统管理与组织权限 | 提供组织架构、账号、用户、系统配置、授权状态、系统状态、管理日志和人脸识别等管理能力。 | 维护部门、账号、用户与权限；查看授权/版本/系统状态 | 19 | 1 |
| 工具箱与运维辅助 | 提供面向管理员的辅助工具入口，通常用于诊断、维护、导入导出或辅助管理。 | 管理员快速执行维护操作；配合客户端/服务端排障 | 0 | 1 |
| 应用管理 | 围绕软件/应用清单、应用管控、应用安装/卸载或应用相关策略展开。 | 查看终端安装软件；限制或允许特定应用 | 1 | 23 |

## 重点模块分析
### 首页与态势总览
- **能力定位**：提供管理入口、终端概况、待审批事务、策略使用情况和客户端申请等总览能力。
- **典型场景**：运维人员日常进入系统后的全局状态查看；快速进入待办/审批/客户端申请处理；查看策略覆盖和终端运行状态。
- **主要产物/页面**：终端概览、待审批事务、策略使用情况、客户端申请列表。
- **相关 BS 路由**：
  - `/home`
  - `/home/client`
  - `/home/client-apply`
  - `/home/dashboard`
  - `/home/tactic-set`
  - `/home/tactic-use`
- **相关 CS 页签**：首页；截图约 12 张。
- **示例截图**：
  - ![](images/cs/home__button_01_216_106.png)
  - ![](images/cs/home__overview_coord.png)

### 终端信息与实时管理
- **能力定位**：围绕单台或批量终端进行资产、进程、服务、软件、账号、文件、屏幕、消息、密码重置、文件分发等管理。
- **典型场景**：定位终端资产和在线状态；远程查看进程/服务/软件/账户/文件；对客户端进行消息通知、文件分发、重置密码等管理动作。
- **主要产物/页面**：客户端信息、实时进程、实时服务、实时软件、实时文件、屏幕/截图、管理操作记录。
- **相关 BS 路由**：
  - `/client-info`
  - `/client-info/manage`
  - `/client-info/manage/file-distribute`
  - `/client-info/manage/message-notify`
  - `/client-info/manage/reset-password`
  - `/client-info/realtime`
  - `/client-info/realtime/account`
  - `/client-info/realtime/file`
  - `/client-info/realtime/process`
  - `/client-info/realtime/screen`
  - `/client-info/realtime/screenshot`
  - `/client-info/realtime/serve`
  - `/client-info/realtime/software`
  - `/client-info/realtime/start-item`
- **相关 CS 页签**：终端信息；截图约 16 张。
- **示例截图**：
  - ![](images/cs/terminal_info__button_02_285_106.png)
  - ![](images/cs/terminal_info__button_13_956_106.png)

### 安全策略中心
- **能力定位**：集中配置安全策略，覆盖终端管理、设备管控、网络管理、文档安全、安全检查、终端审计、零信任和流程审批。
- **典型场景**：按部门/终端组下发安全策略；控制 USB、打印、外设、网站、邮件、防火墙等行为；配置文档水印/文档安全/安全检查基线。
- **主要产物/页面**：策略配置、策略下发状态、终端管理策略、设备管控策略、网络管控策略、文档安全策略。
- **相关 BS 路由**：
  - `/safety-tactic`
  - `/safety-tactic/device-manage`
  - `/safety-tactic/device-manage/peripheral`
  - `/safety-tactic/device-manage/print`
  - `/safety-tactic/device-manage/usb`
  - `/safety-tactic/doc-safety`
  - `/safety-tactic/doc-safety/doc`
  - `/safety-tactic/doc-safety/watermark`
  - `/safety-tactic/network-manage`
  - `/safety-tactic/network-manage/firewall`
  - `/safety-tactic/network-manage/mail`
  - `/safety-tactic/network-manage/website`
  - `/safety-tactic/other`
  - `/safety-tactic/other/common`
  - `/safety-tactic/other/workflow`
  - `/safety-tactic/safe-check`
  - `/safety-tactic/safe-check/android`
  - `/safety-tactic/safe-check/mac`
  - `/safety-tactic/safe-check/windows`
  - `/safety-tactic/safe-check/xinchuang`
  - ……另有 9 条
- **相关 CS 页签**：安全策略；截图约 18 张。
- **示例截图**：
  - ![](images/cs/security_policy__button_06_526_106.png)
  - ![](images/cs/security_policy__button_10_778_106.png)

### 日志审计中心
- **能力定位**：汇总本地审计、网络审计和文档安全审计日志，是产品的审计取证与风险追溯核心。
- **典型场景**：追踪文件操作、U 盘、打印、刻录、进程、屏幕等本地行为；审计 URL、网页搜索、邮件、文件传输、IM/协作软件行为；追踪文档备份、外发、权限、水印、外联、禁传文件等 DLP 行为。
- **主要产物/页面**：文件操作日志、剪贴板日志、U 盘日志、打印日志、URL/网页日志、邮件日志、IM 日志、文档安全日志。
- **相关 BS 路由**：
  - `/logs`
  - `/logs/docsecurity`
  - `/logs/docsecurity/backup`
  - `/logs/docsecurity/bansendfile`
  - `/logs/docsecurity/docoppermission`
  - `/logs/docsecurity/docwm`
  - `/logs/docsecurity/externalconnect`
  - `/logs/docsecurity/forbidedfile`
  - `/logs/localaudit`
  - `/logs/localaudit/burn`
  - `/logs/localaudit/clipboard`
  - `/logs/localaudit/deviceuse`
  - `/logs/localaudit/fileop`
  - `/logs/localaudit/fileprint`
  - `/logs/localaudit/process`
  - `/logs/localaudit/scrnrcrd`
  - `/logs/localaudit/usbfileop`
  - `/logs/localaudit/usbstorage`
  - `/logs/netaudit`
  - `/logs/netaudit/dingtalk`
  - ……另有 6 条
- **相关 CS 页签**：本地审计, 网络审计, 文档安全；截图约 69 张。
- **示例截图**：
  - ![](images/cs/local_audit__deep_button_10_806_144.png)
  - ![](images/cs/local_audit__deep_button_16_1178_144.png)
  - ![](images/cs/network_audit__deep_button_03_376_144.png)

### 文档云备份与数据保护
- **能力定位**：围绕终端文档备份、文件检索、备份查看、备份配置和操作日志构建数据保护能力。
- **典型场景**：集中备份终端关键文档；按文件条件检索备份内容；审计备份查看和操作行为；应对误删、勒索、离职带走文档等风险。
- **主要产物/页面**：备份概览、备份配置、文件检索、备份查看、备份日志、操作日志。
- **相关 BS 路由**：
  - `/file-cloud-backup`
  - `/file-cloud-backup/backups-view`
  - `/file-cloud-backup/config`
  - `/file-cloud-backup/file-search`
  - `/file-cloud-backup/log`
  - `/file-cloud-backup/operation-log`
  - `/file-cloud-backup/overview`
- **相关 CS 页签**：文档安全；截图约 23 张。
- **示例截图**：
  - ![](images/cs/doc_security__deep_button_06_558_144.png)
  - ![](images/cs/doc_security__deep_button_07_620_144.png)

### 终端安全与资产风险
- **能力定位**：覆盖系统补丁、硬件资产、安全检查、风险日志、资产变更、硬件变化、信息变化、磁盘空间、性能异常等安全运维点。
- **典型场景**：发现缺失补丁和资产变更；查看安全检查结果和风险事件；对 Windows/macOS/Android/信创终端进行基线检查。
- **主要产物/页面**：补丁列表、硬件资产、资产变更、安全检查结果、风险日志。
- **相关 BS 路由**：
  - `/safety-tactic/safe-check`
  - `/safety-tactic/safe-check/android`
  - `/safety-tactic/safe-check/mac`
  - `/safety-tactic/safe-check/windows`
  - `/safety-tactic/safe-check/xinchuang`
- **相关 CS 页签**：终端安全；截图约 11 张。
- **示例截图**：
  - ![](images/cs/terminal_security__button_01_216_106.png)
  - ![](images/cs/terminal_security__overview.png)

### 行为分析与效率洞察
- **能力定位**：以终端行为数据为基础，分析工作效率、开关机/在线时长、加班、离职风险等管理指标。
- **典型场景**：管理层查看员工/部门工作效率趋势；发现异常加班、异常离职风险或异常使用行为；辅助制定组织管理和安全策略。
- **主要产物/页面**：工作效率分析、开关机/在线时长、加班分析、离职风险分析。
- **相关 BS 路由**：
  - `/home/tactic-use`
- **相关 CS 页签**：行为分析；截图约 23 张。
- **示例截图**：
  - ![](images/cs/behavior_analysis__deep_button_11_868_144.png)
  - ![](images/cs/behavior_analysis__deep_button_17_1240_144.png)

### 系统管理与组织权限
- **能力定位**：提供组织架构、账号、用户、系统配置、授权状态、系统状态、管理日志和人脸识别等管理能力。
- **典型场景**：维护部门、账号、用户与权限；查看授权/版本/系统状态；审计管理员操作、审批、告警和用户激活等系统级日志。
- **主要产物/页面**：部门管理、账号管理、用户管理、系统配置、授权信息、系统状态、管理日志。
- **相关 BS 路由**：
  - `/system-manager`
  - `/system-manager/manage-log`
  - `/system-manager/manage-log/account-action`
  - `/system-manager/manage-log/apply`
  - `/system-manager/manage-log/approval`
  - `/system-manager/manage-log/basic-event`
  - `/system-manager/manage-log/cluster-alarm`
  - `/system-manager/manage-log/face-auth`
  - `/system-manager/manage-log/system-event`
  - `/system-manager/manage-log/user-activation`
  - `/system-manager/manager`
  - `/system-manager/manager/config`
  - `/system-manager/manager/face-recognition`
  - `/system-manager/manager/license`
  - `/system-manager/manager/status`
  - `/system-manager/organization`
  - `/system-manager/organization/account-manager`
  - `/system-manager/organization/dep-manager`
  - `/system-manager/organization/user-manager`
- **相关 CS 页签**：系统管理；截图约 1 张。
- **示例截图**：
  - ![](images/cs/system_mgmt__overview_coord.png)

### 工具箱与运维辅助
- **能力定位**：提供面向管理员的辅助工具入口，通常用于诊断、维护、导入导出或辅助管理。
- **典型场景**：管理员快速执行维护操作；配合客户端/服务端排障；提供临时工具能力。
- **主要产物/页面**：运维工具入口、辅助管理工具。
- **相关 CS 页签**：工具箱；截图约 1 张。
- **示例截图**：
  - ![](images/cs/toolbox__overview_coord.png)

### 应用管理
- **能力定位**：围绕软件/应用清单、应用管控、应用安装/卸载或应用相关策略展开。
- **典型场景**：查看终端安装软件；限制或允许特定应用；配合应用合规和终端标准化管理。
- **主要产物/页面**：软件列表、应用策略、应用管控状态。
- **相关 BS 路由**：
  - `/safety-tactic/terminal-manage/app`
- **相关 CS 页签**：应用管理；截图约 23 张。
- **示例截图**：
  - ![](images/cs/app_mgmt__deep_button_13_992_144.png)
  - ![](images/cs/app_mgmt__deep_button_04_436_144.png)

## CS 与 BS 分工对照
| 维度 | CS 控制台 | BS Web 控制台 |
|---|---|---|
| 交互形态 | Windows 桌面 Ribbon，偏实时管理和客户端操作 | Web 管理后台，偏配置、路由化页面、报表和系统管理 |
| 终端实时能力 | 更强，包含实时文件、进程、服务、屏幕、远程文件等入口 | 通过 `/client-info/realtime/*` 提供路由化实时信息 |
| 策略配置 | Ribbon 入口较多，适合管理员快速切换 | `/safety-tactic/*` 路由层级更完整，适合配置中心化管理 |
| 日志审计 | 按本地审计/网络审计/文档安全页签进入 | `/logs/*` 路由更细，适合检索和分类查看 |
| 系统管理 | CS 有系统管理页签 | BS `/system-manager/*` 更适合组织、权限、授权、状态、管理日志 |
| 产品参考价值 | 展示桌面端操作深度和实时控制能力 | 展示信息架构、模块边界和 Web 化能力 |

## 信息架构推断
```text
终端安全管控平台
├─ 首页/态势：dashboard、client、client-apply、tactic-set、tactic-use
├─ 终端管理：client-info、realtime、manage、file-distribute、message-notify、reset-password
├─ 安全策略：terminal-manage、device-manage、network-manage、doc-safety、safe-check、terminal-audit、zero-trust、workflow
├─ 日志审计：localaudit、netaudit、docsecurity
├─ 文档云备份：overview、config、file-search、backups-view、log、operation-log
└─ 系统管理：organization、manager、license、status、manage-log
```
## 数据对象与业务实体
- **终端/客户端**：客户端名称、IP、部门、在线状态、系统类型、实时信息、屏幕/截图、软件/硬件资产。
- **组织与账号**：部门、用户、管理员账号、角色权限、登录/管理操作。
- **策略**：终端管理策略、设备管控策略、网络管控策略、文档安全策略、安全检查策略、审批流程。
- **审计日志**：文件、剪贴板、U 盘、打印、刻录、进程、屏幕、URL、邮件、IM、文件传输、文档安全日志。
- **文档备份**：备份配置、备份文件、检索结果、备份查看、操作日志。
- **风险与告警**：安全检查、资产变更、硬件变化、外联、禁传、离职风险、异常行为等。

## 产品参考结论
1. 产品不是单一审计工具，而是“终端管控 + DLP + 审计 + 备份 + 组织权限”的综合平台。
2. BS Web 的路由结构比顶部菜单展示更完整，是分析功能边界和信息架构的主要依据。
3. CS 控制台更突出桌面端实时操作能力，尤其适合终端实时查看、远程文件、实时流量、设备/软件/进程等操作型场景。
4. 日志审计体系非常细，覆盖本地、网络、文档安全三大类，是产品合规与取证价值核心。
5. 文档云备份与文档安全策略结合，体现其防泄密/防勒索/离职风险管控思路。
6. 系统管理模块覆盖组织、账号、授权、状态、管理日志，具备企业级后台必需的治理能力。

## 采集覆盖与后续建议
- 当前 CS 截图：176 张；BS 顶部截图：13 张；BS 路由截图：102 张。
- 后续如果要形成对外版本，建议先做截图脱敏，再删除重复/空点击截图，保留“概览 + 关键页面 + 典型弹窗”。
- 如果要做竞品表格，可基于本总结拆成：资产管理、策略管控、DLP、审计、备份、风险分析、系统管理七大评分项。
