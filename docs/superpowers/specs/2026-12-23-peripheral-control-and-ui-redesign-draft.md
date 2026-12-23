# 外设管控、安全边界与外设管理界面重设计（草稿）

> **文档状态**：草稿（Draft）· 2026-12-23  
> **适用范围**：`server/`（策略与审计）、`client-go/` & `client-rs/`（端侧执行）、`web/`（`AssetPeripheralsPage` 与 `AssetDetailDrawer` 重设计）

---

## 1. 软件定位与安全边界

AuroraOps 的定位是**面向政企与信创离线内网的轻量级终端运维管理平台（UEM/RMM）**，而非重型内核级 EDR/DLP。扩展外设管控能力时，必须守住以下三条架构边界：

| 边界分层 | 范围说明 | AuroraOps 立场 |
| --- | --- | --- |
| **边界内（核心要做）** | 设备盘点、远程协助、软件商店、批量运维、防卸载（2FA + SCM DACL + `chattr +i`）、**操作系统原生接口级外设接入控制**、违规外联/插拔审计 | **全力做好**，全部采用 OS 原生用户态机制与策略接口，100% 支持离线局域网 |
| **灰色地带（仅做通道级）** | 外设通道开关（放行/只读/白名单/禁用）与插拔事件审计；剪贴板同步策略 | **只管通道，不拆文件内容**；不做文件系统微过滤驱动（Minifilter）内容扫描与 HTTPS 拆包 |
| **边界外（坚决不做）** | Windows `.sys` / Linux `.ko` 内核驱动、病毒查杀、后台隐蔽录屏/键盘记录 | **明确不做**，避免系统蓝屏、内核升级崩溃以及与现有政企杀软冲突 |

### 四条“防变砖”工程铁律
1. **Audit-First（默认仅审计）**：所有管控类别默认处于 `audit_only`，先观察实际外设使用情况、完成白名单入库后再切拦截。
2. **核心输入设备硬豁免**：端侧执行器硬编码豁免 **USB Root Hub（`0x09`）、基础键鼠 HID（`0x03`）、系统内置触摸板、已登记 UKey/智能卡（`0x0B`）**，杜绝误策略锁死终端。
3. **灰度试运行**：将策略从 `仅审计` 切换为 `禁用` 或 `白名单` 时，支持先选择 1~3 台测试终端试运行并查看回执。
4. **统一 2FA 应急逃生口**：复用组织统一 2FA（RFC 6238 TOTP 6 位动态码），断网现场也能临时放行被拦截的外设。

---

## 2. 统一外设分类与策略模型

在现有 `AssetPeripheralsPage` 已有的 `usb_storage`、`printer`、`optical_drive`、`monitor`、`usb_device` 基础上，扩展为统一的外设大类模型（服务端、客户端、前端共用同一套枚举）：

| 类别 ID（`category`） | 界面名称 | 典型硬件 | 支持的管控模式 |
| --- | --- | --- | --- |
| `usb_storage` | U 盘 / 移动存储 | U 盘、移动硬盘、读卡器 | `audit_only` / `read_only` / `whitelist_only` / `block_all` |
| `mtp_ptp` | 手机 / 媒体传输 | 手机 USB 传文件（MTP/PTP）、相机 | `audit_only` / `whitelist_only` / `block_all` |
| `usb_network` | 便携网络设备 | 手机 USB 共享热点（RNDIS/CDC-ECM）、随身 Wi-Fi | `audit_only` / `whitelist_only` / `block_all` |
| `printer` | 本地打印机 | USB 本地打印机 | `audit_only` / `whitelist_only` / `block_all` |
| `optical_drive` | 光驱 (CD/DVD) | 内置/外置刻录光驱 | `audit_only` / `read_only` / `block_all` |
| `bluetooth` | 蓝牙外设 | 蓝牙适配器/文件传输 | `audit_only` / `block_all` |
| `camera_audio` | 摄像头 / 录音 | 外接 UVC 摄像头、USB 麦克风 | `audit_only` / `whitelist_only` / `block_all` |
| `monitor` | 显示器 | 外接显示器（EDID） | 仅盘点与资产入账（不拦截） |
| `usb_device` | 其他 USB 外设 | 扫码枪、串口、未归类外设 | `audit_only` / `whitelist_only` |

### 统一策略结构（`DeviceControlPolicy`）

```json
{
  "scopeType": "global",
  "scopeId": 0,
  "rules": [
    { "category": "usb_storage", "mode": "read_only" },
    { "category": "mtp_ptp", "mode": "block_all" },
    { "category": "usb_network", "mode": "block_all" },
    { "category": "printer", "mode": "audit_only" }
  ],
  "whitelist": [
    {
      "id": 101,
      "category": "usb_storage",
      "label": "运维部应急U盘-01",
      "vid": "0781",
      "pid": "5583",
      "serial": "4C530001230415112345",
      "expiresAt": null
    }
  ],
  "tempAllow": {
    "until": "2026-12-23T18:00:00Z",
    "categories": ["usb_storage"],
    "reason": "现场拷贝日志"
  }
}
```

### 双端执行机制摘要
- **Linux（含麒麟 / UOS）**：
  - 监听 `AF_NETLINK` (`NETLINK_KOBJECT_UEVENT`) 毫秒级感知插拔；
  - 受管 udev 规则 `/etc/udev/rules.d/90-auroraops-device-control.rules` 按 `bInterfaceClass` + `idVendor/idProduct/serial` 精确控制：拦截时直接设置 `ATTR{authorized}="0"`（不生成 `/dev/sdX`），只读时执行 `blockdev --setro /dev/sdX`。
- **Windows（`LocalSystem` 服务）**：
  - WMI / `WM_DEVICECHANGE` 实时监听并解析 `PNPDeviceID` 提取 `VID`/`PID`/`Serial`；
  - 全面禁用走 `USBSTOR\Start=4` + SetupAPI 立即弹出；只读走 `StorageDevicePolicies\WriteProtect=1`；白名单走 `DeviceInstall\Restrictions`（`DenyDeviceClasses` + `AllowDeviceIDs`）+ 实时 `CM_Disable_DevNode` 兜底。

---

## 3. 现有外设管理界面重设计（`AssetPeripheralsPage` 升级方案）

### 3.1 现状问题诊断
当前 `web/src/features/assets/AssetPeripheralsPage.tsx`（路由 `/assets/peripherals`）存在 3 个明显局限：
1. **只有“看”和“入账”，没有“管”**：能看到发现了哪些 U 盘/打印机，但无法设置只读、禁用或一键加白名单。
2. **缺少风险与事件视角**：看不到“哪台电脑刚插了违规 U 盘 / 手机热点”“哪些设备已被拦截”，运维缺少告警闭环。
3. **硬件指纹信息埋得太深**：`VID:PID` 和硬件序列号没有在列表显式突出，不利于白名单核对。

### 3.2 新版信息架构（IA）

保留现有 **左侧位置/部门作用域树（`DeviceScopeSidebar`）** 和 `PageShell / PageHeader / DataTable` 设计语言，将顶部切换升级为 **5 个清晰视图**（前 4 个聚焦外设盘点与管控，第 5 个完整保留现有核心硬件部件盘点）：

```mermaid
flowchart LR
    Sidebar["左侧作用域树 (全局 / 位置 / 部门)"] --> Page["外设与部件中心 (/assets/peripherals)"]
    Page --> T1["1. 外设清单 (盘点 + 一键加白 + 一键入账)"]
    Page --> T2["2. 管控策略 (按外设大类配置模式 + 灰度下发)"]
    Page --> T3["3. 白名单库 (VID:PID + Serial 管理)"]
    Page --> T4["4. 插拔审计 (实时事件流 + 告警 + 快捷放行)"]
    Page --> T5["5. 核心部件 (保留现有 CPU/GPU/内存/磁盘/网卡/主板)"]
```

### 3.3 页面线框与交互细节

#### 顶部区域（所有外设 Tab 共享）
- **标题栏（`PageHeader`）**：标题 `外设与部件管理`，副标题 `统一管理终端外设盘点、接入管控策略、硬件白名单与实时插拔审计`；右侧主操作按钮随 Tab 切换（如“新增白名单”/“保存并下发策略”/“导出审计记录”）。
- **精简指标条（4 卡，点击直接联动筛选）**：
  1. `已发现外设`（总量 + 在线终端覆盖数）
  2. `已入白名单`（当前生效白名单数）
  3. `近 24h 拦截 / 告警`（非 0 时警示色高亮，点击直达「插拔审计」并筛选已拦截）
  4. `临时放行中`（当前处于临时放行倒计时的终端数）

#### Tab 1：外设清单（升级现有 `peripherals` 视图）
- **分类胶囊**：`全部外设` · `U 盘 / 存储` · `手机 MTP` · `便携网卡` · `打印机` · `光驱` · `蓝牙/音视频` · `显示器` · `其他 USB`。
- **表格列优化**：
  - `外设名称 / 型号`（带类别图标 + 虚拟设备标记）
  - `硬件指纹`（等宽字体展示 `VID:PID` 与 `Serial`，无序列号时显式标记“无硬件序列号”）
  - `管控状态`（Badge：`正常放行` / `只读` / `白名单放行` / `已拦截` / `临时放行` / `系统豁免`）
  - `所属终端`（点击打开 `AssetDetailDrawer`）
  - `资产状态`（`已入账` / `未入账`）
  - `最近采集时间`
  - `操作`：**`加入白名单`**（若已在白名单则显示“查看白名单”）、**`转入资产`**（保留现有功能）、`更多`（查看终端详情 / 临时放行）。

#### Tab 2：管控策略（全新视图）
- **作用域联动**：左侧 `DeviceScopeSidebar` 选中“全部”时编辑**全局默认策略**；选中某个部门/位置时显示“继承全局”或“为此范围自定义覆盖”开关。
- **策略矩阵卡片/表格**：按外设大类逐行列出：
  - 左列：外设类别名称 + 说明 + 当前受影响设备数；
  - 中列：`SegmentedControl` 四态选择（`仅审计` / `只读` / `仅白名单` / `禁用`，不支持只读的类别自动隐藏 `只读`）；
  - 右列：状态说明（如 `系统硬豁免：键盘、鼠标、USB Hub、已登记 UKey 始终放行`）。
- **安全保存流（防误封全网）**：
  - 若本次修改包含将任意类别切换为 `仅白名单` 或 `禁用`，点击保存时弹出**下发前确认弹窗**：
    1. 展示受影响在线/离线终端数；
    2. 提示“当前白名单数量为 N，未在白名单内的同类设备将被立即禁用/弹出”；
    3. 提供 **「先灰度试运行（选 1~3 台测试机）」** 与 **「全范围下发」** 两个选项。

#### Tab 3：白名单库（全新视图）
- 支持按类别、关键字（备注 / VID / PID / Serial）搜索；
- 表格列：`备注名称`、`类别`、`VID:PID`、`硬件序列号`、`生效范围`（全局/指定部门/指定设备）、`有效期`（永久/到期时间）、`状态`（启用/停用）、`操作`（编辑/停用/删除）；
- 「新增白名单」弹窗支持两种方式：**从已发现外设一键选取（推荐，免手抄）** 或 **手动输入 VID/PID/Serial**。

#### Tab 4：插拔审计（全新视图）
- 筛选条：时间范围、事件类型（`插入` / `拔出` / `已拦截` / `只读挂载` / `临时放行`）、外设类别、终端关键字；
- 表格列：`发生时间`、`终端名称 / IP`、`事件动作`（彩色 Badge）、`外设名称 & 硬件指纹`、`命中策略`、`快捷操作`（**一键加入白名单** / **给该终端临时放行 30 分钟**）。

#### Tab 5：核心部件（保留现有 `components` 视图）
- 完整保留现有 `处理器 / 显卡 / 内存 / 物理磁盘 / 网卡 / 主板 BIOS` 盘点表格与过滤能力，确保零回归。

### 3.4 关联页面联动（`AssetDetailDrawer` & `AssetOverviewPage`）
- **`AssetDetailDrawer` →「关联外设」Tab**：
  - 顶部增加该终端的**当前生效外设策略摘要条**（例如：`U 盘: 只读 · 手机 MTP: 禁用 · 便携网卡: 禁用`）及 **「临时放行」按钮**（点击弹出时长选择 15m/30m/2h + 原因，生效期间展示倒计时与“提前收回”按钮）；
  - 每个外设卡片除现有「转入台账」外，增加「加入白名单」按钮。
- **`AssetOverviewPage`**：
  - 在「自动发现外设」指标卡副文案中增加近 24 小时拦截数提示，点击直达 `/assets/peripherals`。

---

## 4. 建议分阶段实施顺序

1. **阶段一（仅审计 + 界面框架）**：补齐服务端 `usb_event` / `device_control_policy` 数据表与接口，端侧实现 Linux Netlink + Windows WMI 插拔上报，前端升级 `AssetPeripheralsPage` 五 Tab 界面与白名单库（默认全员 `audit_only`）。
2. **阶段二（外设拦截执行）**：落地 Linux udev (`ATTR{authorized}="0"` / `blockdev --setro`) 与 Windows (`USBSTOR` / `WriteProtect` / `DeviceInstall` / SetupAPI) 策略执行器，补齐灰度试运行与 2FA 临时放行。
3. **阶段三（扩展大类与联动）**：开启 `mtp_ptp`、`usb_network`、`bluetooth`、`camera_audio` 实机验收（Windows 10/11 + 银河麒麟 V10 SP1 ARM64 + UOS）。
