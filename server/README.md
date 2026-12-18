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
