## React 前端构建与部署

管理台使用 React 19、Vite、Tailwind CSS 4 和 TypeScript。Go API 继续使用 `/admin/*`，前端无需单独的生产服务。

### 开发与验证

```bash
cd web
pnpm install --frozen-lockfile
pnpm run dev
pnpm run test
pnpm run typecheck
pnpm run build
```

本地 Vite 代理把 `/admin` 请求转发给 `http://127.0.0.1:8000`，可设置 `AURORAOPS_API_TARGET` 覆盖。生产构建产物在 `web/dist`，浏览器使用根路径下的 `/assets/*` 加载构建资源，页面使用 Hash 路由。访问 `/#/login`、`/#/devices` 一类地址无需服务端重写 Hash 之后的部分。

### 同源部署（推荐）

使用 `Dockerfile.server` 或将 Go 的 `server.staticAdminDir` 指向完整的 `web/dist`。从 `/` 访问管理台，Go 同时提供静态资源、业务 API 和 WebSocket。生产 HTTPS 网关可以将整个站点转给 Go，不需要为客户端路由添加 API 单页回退。

在仓库根目录运行：

```bash
./scripts/smoke-local.sh
```

脚本构建 React，并使用临时 SQLite 启动真实 Go 服务，检查首页、JS、CSS、登录配置 API 和设备 TCP 端口。不会读写生产库。

### 独立静态托管

如把应用放在 Nginx 或 CDN，部署完整的 `web/dist` 到站点根目录，通过**同一个** HTTPS 站点把 `/admin/*` 反向代理给 Go，保留 WebSocket 升级头。不要把 `/admin` 的 404 重写到前端首页；应用导航使用 Hash，不需要服务端的 History 回退。不要把静态目录指向数据库、日志或初始凭据所在目录。

### 浏览器兼容性

生产构建提供 [Vite 官方 legacy 插件](https://vite.dev/guide/using-plugins) 的 JavaScript 兼容包和 polyfill。开发服务只提供现代模块入口；请使用生产构建验证旧浏览器。

Tailwind CSS 4 的核心样式依赖现代 CSS 特性。[Tailwind 官方支持基线](https://tailwindcss.com/docs/compatibility)为 Chrome 111、Safari 16.4、Firefox 128；JavaScript polyfill 不会补齐缺失的 CSS 引擎功能。低于这些版本只能尽力兼容，不等于已支持银河麒麟或 UOS 自带的旧浏览器。部署前请在实际机器上记录浏览器及内核版本，并核对登录、设备列表和布局。
