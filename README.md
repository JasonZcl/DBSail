# DBSail · 库帆

DBSail 是一款支持简体中文和 English 的数据库工作台。可以在同一个窗口浏览多个数据库、编写 SQL、核对表格改动和迁移数据。提供 Windows、macOS 桌面版和可独立部署的 Web 版，支持浅色、深色和跟随系统。

[下载与版本说明](https://github.com/JasonZcl/DBSail/releases) · [更新记录](CHANGELOG.md) · [使用指南](docs/使用指南.md) · [English quick start](docs/Quickstart.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workbench-dark.png">
  <img alt="DBSail 使用内置 SQLite 示例库查询订单，左侧是对象目录，右侧是 SQL 编辑器和查询结果" src="docs/images/workbench-light.png">
</picture>

## 安装与升级

在 [GitHub Releases](https://github.com/JasonZcl/DBSail/releases) 展开对应版本的 **Assets**，按系统选择安装包。当前源码版本为 **0.8.0**。

| 系统 | 文件名结尾 | 安装位置 |
| --- | --- | --- |
| Windows x64 | `windows-x64-setup.exe` | 首次安装可选目录，覆盖升级沿用已登记的目录 |
| Mac · Apple 芯片 | `macos-arm64.pkg` | `/Applications/DBSail.app` |
| Mac · Intel | `macos-x64.pkg` | `/Applications/DBSail.app` |

安装前请下载同名的 `.sha256` 校验文件，例如 `DBSail-0.8.0-windows-x64-setup.exe.sha256`。将两个文件放在同一目录，按 [Windows 安装说明](docs/使用指南.md#windows-x64)或 [macOS 说明](docs/macOS.md)核对 SHA-256。升级前保存脚本、结束事务、备份重要数据并退出应用。

> 0.8.0 本地试用包没有 Windows 发行者签名。Mac 安装包没有 Apple Developer ID 签名和公证，未在 Mac 上验收。系统可能提示风险或阻止运行。请保留系统安全设置。

## 第一次使用

打开内置的 **Sail Demo**，双击 `orders` 表查看 520 笔模拟订单。切到“订单查询.sql”，按 `Ctrl + Enter` 运行当前语句，Mac 用 `⌘ + Enter`。试用示例库无需配置数据库服务。

| 场景 | 操作 |
| --- | --- |
| 在桌面与本机浏览器之间切换 | 点击左侧地球图标打开[浏览器工作区](docs/浏览器工作区.md)，默认共用连接和已保存的数据库凭据。两端的查询、事务和历史各自保留。 |
| 给同事看一份查询结果 | 在浏览器的“结果工具”中选择只读分享，核对列和有效期。本机链接仅限本机使用。跨设备协作请部署[团队服务](docs/团队部署.md)。 |
| 管理团队访问 | 独立 Web 服务支持按角色分发数据源、审核生产 SQL、查看审计和使用 OIDC 或 LDAPS 登录。可从源码运行 Docker Compose。 |
| 一个 PostgreSQL 服务器有多个库 | 在[同一数据源](docs/使用指南.md#在一个-postgresql-数据源下浏览多个数据库)下展开库、架构和表。浏览目录不会改变已打开查询的目标。 |
| 查找表、视图或字段 | 按 `Ctrl + Shift + O` [搜索对象](docs/使用指南.md#搜索对象和查找表引用)，按 F12 查看定义。 |
| 修改数据前核对影响 | 暂存改动并预览 SQL。遇到并发冲突时[逐列核对与合并](docs/使用指南.md#核对与合并)。 |
| 连接生产环境 | 默认只读。确需写入时，核对地址并输入[目标名称](docs/使用指南.md#防止写错生产库)。查询敏感数据前可先新建临时查询。 |
| 搬迁或核对数据 | 对比表结构、按主键比对记录、选择性写入差异。支持 CSV、TSV、JSON、JSONL、Excel 和 SQL 导出。 |

## 数据库与服务

| 使用范围 | 连接类型 |
| --- | --- |
| SQL 查询与数据编辑 | MySQL、MariaDB、PostgreSQL、SQLite、DuckDB、SQL Server、Oracle、Firebird、TiDB、CockroachDB、OceanBase（MySQL 模式）、seekdb |
| 只读查询与浏览 | ClickHouse、QuestDB、Redis、MongoDB、Elasticsearch、OpenSearch、Neo4j、Prometheus |

各引擎的事务、表设计、备份和导入能力不同。查看[连接配置与功能范围](docs/使用指南.md#连接自己的数据库)、[功能对照](docs/功能对照.md)和[实际测试范围](docs/验收记录.md)。生产环境请使用权限受限的数据库账号。

## 从源码启动

需要 Node.js 24.15 或兼容的更新版本。保留 npm 的可选依赖以安装 DuckDB 的本机驱动。以下命令在项目根目录执行。

```sh
npm ci
npm start
```

运行 `npm run web` 启动本机 Web 版，运行 `npm run check` 检查类型、测试并构建。Windows PowerShell 可使用 `npm.cmd`。

[源码结构、测试和打包](docs/开发与测试.md) · [Web 与团队部署](docs/团队部署.md) · [Windows 发行签名](docs/Windows发布.md)
