## 本地安装

工具版本见 [开发环境](start-environment.md)。以下命令从仓库根目录执行。

1. 把 `server/configs/config.example.yaml` 复制为 `server/configs/config.yaml`。本地可将 `database.driver` 设为 `sqlite`，`database.dsn` 设为 `storage/auroraops.sqlite`，并为 `jwt.secret` 设置独立随机值。在 `server/` 下先创建 `storage` 目录。仅供本机开发时，HTTP 和设备端口都可绑定至环回地址。
2. 在一终端运行 `cd server && go run ./cmd/server -config configs/config.yaml -migrate`。示例配置会在空库初始化 `admin` 和基础菜单，初始随机密码仅在本地私有的 `server/storage/first-admin.json`。不会重置已有用户。
3. 在另一终端运行 `cd web && pnpm install --frozen-lockfile && pnpm run dev`。用终端显示的 Vite 地址登录；开发代理转发 `/admin` 请求到 Go 服务。不要把服务端配置、数据库文件或初始凭据提交到 Git。
4. 运行 `./scripts/test-all.sh` 验证，或者 `./scripts/smoke-local.sh` 验证前端经真实 Go 入口加载。

生产发布见 [生产部署](start-deploy.md)。
