# 采集报告（完整采集版）

## 环境

- 采集日期：2026-07-03
- 远程主机：`ISO9000-IHLO336`
- 分辨率：1600 × 900
- CS 进程：`xtconsole.exe`
- BS 入口：`https://127.0.0.1:21102/admin/`
- Python 依赖：`playwright`、`pywinauto`、`pillow`、`pyautogui`
- pip 源：`https://pypi.tuna.tsinghua.edu.cn/simple`

## 数量统计

- CS 截图总数：176
- CS 页签概览：11 / 11
- CS UIA 识别按钮截图：49
- CS 坐标深度补采截图：105
- BS 顶部菜单/登录态截图：13
- BS 路由截图：102
- BS 静态路由提取：105
- BS 中文文本提取：500 条已写入索引前 200 条

## 覆盖说明

- CS：11 个 Ribbon 页签均已覆盖；前 4 个页签有 UIA 自动识别按钮截图，后续页签已通过坐标穷举补采。
- BS：已从前端静态资源提取路由并直接访问截图，覆盖 `home`、`client-info`、`safety-tactic`、`logs`、`file-cloud-backup`、`system-manager` 等模块。
- 部分 CS 坐标补采截图可能重复或点击空白区域，这是完整穷举采集的正常结果，建议后续人工精选。

## 复核建议

- 对外分享前脱敏终端名、IP、公司名、组织结构、用户信息等。
- 对 CS 深度补采截图进行人工筛选，删除重复/空点击截图可显著压缩文档体积。
- 对 BS 路由截图中显示“无权限/空数据/登录态异常”的页面进行人工复核。

## 文件位置

- CS 截图：`images/cs/`
- BS 顶部菜单截图：`images/bs/`
- BS 路由截图：`images/bs_routes/`
- 元数据：`metadata/`

## 新增总结文档

- 产品总结与模块分析：`product-summary.md`
