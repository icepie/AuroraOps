# AuroraOps React 运维控制台

此分支完整替换原前端。当前实现的是登录和只读设备垂直切片，不是旧功能迁移完成：真实设备列表、服务端搜索/状态/分组筛选、分页、详情，以及加载、无数据、无权限与失败状态。不提供设备修改、远程运维、消息、日志、组织管理或角色管理入口。

## 本机开发

准备 Node 22.18+、项目锁定的 Bun 1.3.14，以及支持现有 `/admin/*` API 的 Go 后端。

```sh
bun install --frozen-lockfile
bun run dev
bun run test:web
bun run build
```

默认 Vite 只监听回环地址，API 代理到 `127.0.0.1:8000`。在其他端口运行后端时，可设置 `AURORAOPS_API_TARGET`。构建输出 `dist/`，使用 `/` 静态基准路径和 hash 路由，兼容 Go 当前的首页、`/assets/*` 和 `/favicon.ico` 入口。API 固定同源 `/admin/*`。线上请使用 HTTPS，公网 HTTP 登录被禁用；仅允许本机回环 HTTP 开发。JWT 只保存在内存，刷新页面要重新登录。

React Router 提供页面路由，TanStack Query 管理服务端数据，Zustand 只存界面行高偏好。Tailwind CSS 4 和 CSS token 定义自主组件样式，Radix 只用于菜单与提示交互，图标使用 Hugeicons；不引入成套 UI 主题库。构建产物添加官方 Vite legacy 插件的 JS 回退与 polyfill，JS 构建目标为 Chrome 87、Edge 88、Firefox 115 和 Safari 15，不支持 IE11。Tailwind 4 CSS 的官方支持基线更高：Chrome/Edge 111、Firefox 128、Safari 16.4；JS polyfill 无法回补 CSS。银河麒麟/UOS 实机浏览器版本仍需验收。
