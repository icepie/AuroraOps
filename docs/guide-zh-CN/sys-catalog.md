## 当前目录结构

```text
AuroraOps/
├── server/
│   ├── cmd/server/           Go 入口
│   ├── configs/              示例 YAML 与 Casbin 模型
│   └── internal/
│       ├── config/           配置与环境变量
│       ├── middleware/       JWT、RBAC、CORS
│       ├── module/           认证、系统管理、设备/资产与设备通道
│       ├── pkg/              数据库、JWT、密码验证、RBAC 与响应结构
│       └── router/           Gin 路由与服务端集成测试
├── web/
│   ├── src/api/              HTTP 请求与类型
│   ├── src/app/              React 管理台与路由
│   ├── src/features/         登录和运维页面
│   ├── src/state/            会话与前端状态
│   ├── public/               浏览器静态资源
│   └── tests/                前端测试
├── scripts/                  构建验证和本地冒烟检查
├── docs/                     当前文档、架构记录和历史参考
└── Dockerfile.server         构建 Go 服务与 React 静态资源
```

本地开发方法见 [系统安装](start-installation.md)。构建后的 `web/dist` 可以由 Gin 同源提供，配置见 [React 前端构建与部署](web-deploy.md)。旧客户端不在此目录中。
