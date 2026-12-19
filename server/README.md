# AuroraOps Server

轻量级 Go 后端，基于 **Gin + GORM + Casbin v3 + JWT + Gorilla WebSocket + `log/slog`**。

## 快速运行与测试

```bash
# 运行全部单元测试与端到端 RBAC / Ops 集成测试（内置 SQLite）
go test -v ./...

# 编译二进制
go build -o temp/auroraops-server ./cmd/server

# 启动服务（先复制 configs/config.example.yaml 为 configs/config.yaml）
go run ./cmd/server -config configs/config.yaml -migrate
```

## 首次启动管理员

示例配置开启了首次启动初始化：空数据库使用 `-migrate` 启动后，服务自动创建
`admin` 管理员。菜单为空时同时添加运维总览、组织管理、设备及硬件管理和权限管理的默认菜单，
不会给其他角色授权。随机密码仅保存在 `bootstrap.credentialFile`（默认示例路径为
`storage/first-admin.json`，权限 `0600`），不写日志、不进入数据库明文。
可用 `AURORA_BOOTSTRAP_CREDENTIAL_FILE` 指定部署环境中的私有可写路径。
启动后请从本机读取凭据，转存到密码管理器后移除凭据文件，不要把它放到 Web 根目录或提交到 Git。
只要数据库已有任何账号，初始化不会创建、重设或覆盖账号；移除凭据文件也不会影响已有登录。
未设置路径（或配置为空）时不启用。启动前请设置专用 JWT 密钥，远程登录使用 HTTPS。
