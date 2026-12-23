# 全局设备筛选器优化与统一组件设计（草稿）

> **文档状态**：已落地核心组件与首批页面迁移（Implemented）· 2026-12-23  
> **适用范围**：`web/src/components/patterns/` 及所有涉及设备作用域筛选的业务页面（`DevicesPage`、`AssetLedgerPage`、`AssetPeripheralsPage`、`AssetChangesPage`、`HardwareAssetsPage`、`BatchOperationsPage`、`SoftwareDeployPage`、未来「设备日志」）

---

## 1. 现状问题盘点

目前前端各模块存在多套重复或割裂的设备筛选实现：
1. **双套树组件并存**：`DevicesPage` / `AssetLedgerPage` / `AssetPeripheralsPage` / `AssetChangesPage` 使用 `DeviceScopeSidebar`（被 `ScopeFilterSidebar` 重导出），而 `HardwareAssetsPage` 单独使用 `AssetScopeTree` + 内联下拉框，交互和视觉不统一。
2. **样板状态高度重复**：每个页面都手写了一遍 `locationId`、`departmentId`、`treeOpen`、`useQuery(['ops-location-options'])`、`useDeviceDepartments()`、权限守卫 `can('/opsLocation/option')` / `can('/dept/option')` 及翻页重置逻辑。
3. **跨页切换丢失筛选上下文 & 缺少已选条件回显**：
   - 在树折叠时，用户看不到当前到底选了哪个位置或部门；
   - 缺少统一的“已选筛选 Chips + 一键清空”；
   - 缺少可选的统一维度（在线状态、操作系统/信创平台、关键字、设备分组/标签）组合扩展口。

---

## 2. 统一架构：`useDeviceScopeFilter` + `UnifiedDeviceFilter`

将全局设备筛选收敛为 **`web/src/components/patterns/device-filter/`** 下的一套标准模块，所有页面通过声明式配置启用所需维度：

```text
web/src/components/patterns/device-filter/
├── types.ts                  # 统一 DeviceFilterValue / DeviceFilterCapabilities / ScopeNode
├── useDeviceScopeFilter.ts   # 统一状态、权限守卫、位置/部门拉取缓存、URL/Session 记忆与重置
├── DeviceScopeTreePanel.tsx  # 升级版左树（位置/部门双树 + 节点计数 + 折叠持久化 + 快捷搜索）
├── DeviceFilterToolbar.tsx   # 统一顶部筛选条（关键字 + 在线态 + 平台 + 已选条件 Chips + 重置）
└── index.ts                  # 统一对外出口（同时兼容重导出 ScopeFilterSidebar）
```

### 2.1 统一状态模型（`DeviceFilterValue`）

```ts
export type DeviceOnlineFilter = 'all' | 'online' | 'offline';
export type DevicePlatformFilter = 'all' | 'windows' | 'linux' | 'kylin' | 'uos' | 'macos';

export interface DeviceFilterValue {
  locationId: number;       // 0 表示全部
  departmentId: number;     // 0 表示全部
  groupId: number;          // 0 表示全部（可选维度）
  online: DeviceOnlineFilter;
  platform: DevicePlatformFilter;
  keyword: string;
}
```

### 2.2 统一 Hook：`useDeviceScopeFilter(options)`
- **自动权限裁剪**：内部读取 `useAccess()`，无 `/opsLocation/option` 或 `/dept/option` 权限时自动归零 `locationId`/`departmentId` 且不发起多余请求；
- **React Query 共享缓存**：位置树与部门树共用稳定的 `queryKey` 与 `staleTime: 5 * 60_000`，跨页面切换零重复拉取；
- **可选上下文持久化（`persistKey`）**：
  - 传入 `persistKey: 'global-device-scope'` 时，位置/部门选择与左树展开态在页面间无缝同步（例如从「设备列表」切到「外设管理」或「资产台账」仍保留所选部门，可随时一键清空）；
  - 筛选变更自动回调 `onFilterChange` 将列表页码重置为 `1`。

---

## 3. 交互与视觉优化要点

### 3.1 左侧作用域树（`DeviceScopeTreePanel`）
1. **节点实时数量角标**：每个位置/部门节点右侧展示设备数（如 `研发部 24`），空节点淡化显示，避免盲点。
2. **折叠态不丢状态**：树收起时，顶部筛选条自动展示当前选中的位置/部门胶囊（如 `位置：北京机房 ×`、`部门：运维部 ×`），点击 `×` 可直接清除，点击切换按钮重新展开树。
3. **搜索高亮与自动展开**：在树内输入关键字过滤时自动展开命中路径，清空搜索恢复原有折叠态。
4. **响应式适配**：窄屏（`< 1024px`）自动将左侧树切换为抽屉（Drawer）或下拉树选择器，不挤压主表格宽度。

### 3.2 顶部筛选条（`DeviceFilterToolbar`）
- **渐进式按需开关**：通过 `features` prop 按页面裁剪所需维度，保持界面清爽：
  ```tsx
  <DeviceFilterToolbar
    value={filter.value}
    onChange={filter.patch}
    onReset={filter.reset}
    features={{
      keyword: true,
      online: true,
      platform: true,
      scopeToggle: true,
    }}
    extraSlot={/* 页面专属扩展，如“包含虚拟外设”或“日志级别” */}
  />
  ```
- **统一已选条件栏（Active Filter Chips）**：只要任意维度非默认，展示紧凑的筛选条件胶囊 + 一键「清空筛选」按钮，确保用户永远明确当前视图是否处于筛选态。

---

## 4. 全站页面迁移矩阵

| 页面 | 当前实现 | 迁移目标 |
| --- | --- | --- |
| `DevicesPage` | `DeviceScopeSidebar` + 手写状态 | `useDeviceScopeFilter` + `DeviceScopeTreePanel` + `DeviceFilterToolbar`（全维度） |
| `AssetLedgerPage` | `DeviceScopeSidebar` + 手写状态 | 统一组件（作用域 + 关键字 + 建档状态 `extraSlot`） |
| `AssetPeripheralsPage` | `DeviceScopeSidebar` + 手写状态 | 统一组件（作用域 + 关键字 + 类别胶囊/包含虚拟设备 `extraSlot`） |
| `AssetChangesPage` | `DeviceScopeSidebar` + 手写状态 | 统一组件（作用域 + 关键字 + 核查状态 `extraSlot`） |
| `HardwareAssetsPage` | 独立 `AssetScopeTree` + 内联下拉 | **废弃 `AssetScopeTree`**，统一迁移至 `DeviceScopeTreePanel` |
| `BatchOperationsPage` / `SoftwareDeployPage` | 各自目标选择器 | 复用 `useDeviceScopeFilter` 作为目标设备筛选器 |
| 未来「设备日志」页 | 新增 | 直接原生接入统一组件 |

---

## 5. 验证计划
- **单元测试（Vitest）**：覆盖权限裁剪、位置/部门联动清空、`persistKey` 持久化、树搜索自动展开、Chips 渲染与一键重置；
- **回归验证**：迁移后全量运行 `cd web && bun run test:web && bun run typecheck && bun run build`，确认原 `tests/asset-scope-tree.test.tsx` 及所有资产/设备页测试零回归。
