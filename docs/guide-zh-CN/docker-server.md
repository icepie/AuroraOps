## Docker 部署服务端

`Dockerfile.server` 构建 Go 服务和 React 19 管理台，运行阶段从 `/app/resource/public/admin` 读取前端静态文件。镜像没有内置数据库、Redis 或生产凭据。

| 端口 | 用途 |
| --- | --- |
| 8000 | 管理台 HTTP、API、WebSocket |
| 8099/TCP | 设备接入通道，仅按需开放 |

### 构建

在仓库根目录运行：

```bash
docker build -f Dockerfile.server -t auroraops-server:local .
```

构建可以用 `NPM_REGISTRY` 和 `GOPROXY` 参数指定可信的包镜像。仓库的 `.github/workflows/docker-server.yml` 是**手动触发**的多架构发布流程；配置 Docker Hub 凭据后才推送镜像，不会自动更新运行中的服务。

### 配置与首次启动

1. 将 `server/configs/config.example.yaml` 和 `server/configs/casbin.conf` 复制到部署主机的私有配置目录，将示例 YAML 命名为 `config.yaml`。
2. 配置 `database.driver` 与 `database.dsn`（MySQL、PostgreSQL 或 SQLite）。SQLite 可使用 `/app/storage/auroraops.sqlite`，目录需可由容器用户写入。使用独立数据库账号，不复用生产库凭据到开发环境。
3. 设置随机 `jwt.secret`。如果需要首次自动建号，配置 `bootstrap.credentialFile: "/app/storage/first-admin.json"`。只有空库才会创建 `admin` 和随机密码；凭据文件权限为 `0600`，不要把它置于 Web 根目录。
4. 服务首次启动时增加 `-migrate`，使用映射的数据库做初始化。读取初始密码后用 HTTPS 管理入口登录，把凭据存入密码管理器后可删除初始凭据文件。对既有生产数据库，根据升级说明安排迁移和备份。

示例 Compose（同机 HTTPS 网关）：

```yaml
services:
  auroraops:
    image: auroraops-server:local
    restart: unless-stopped
    command: ["-config", "/app/configs/config.yaml", "-migrate"]
    ports:
      - "127.0.0.1:8000:8000"
    volumes:
      - ./config:/app/configs:ro
      - ./storage:/app/storage
      - ./logs:/app/logs
```

运行 `docker compose up -d` 后，检查 `http://127.0.0.1:8000/healthz`。浏览器从 HTTPS 入口的 `/` 打开管理台；`/admin/*` 用于 API，设备端口不经过浏览器网关。确认既有库无需再次自动迁移后，可以移除 `-migrate`。
