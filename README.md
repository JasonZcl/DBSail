# DBSail · 库帆

中文数据库工作台，支持 MySQL、MariaDB、PostgreSQL 和 SQLite。桌面版基于 Electron，浏览器版通过 Node.js 连接数据库。应用首次启动会创建含 520 笔模拟订单的本地 SQLite 示例库，无需外部账号即可体验查询与表格编辑。

**版本 0.2.0** · [使用指南](docs/使用指南.md) · [Web 与团队部署](docs/团队部署.md) · [验收记录](docs/验收记录.md)

## 快速启动

发布版在 Windows x64 上完整解压后运行 `DBSail.exe`。独立 Web 包在解压目录执行 `node web.cjs`，打开终端显示的本机链接。桌面、从桌面启动的本机浏览器版、独立 Web 版各自使用独立数据目录。

从源码运行需要 Node.js 24.15 或兼容的更新版本、npm，以及可下载 Electron 运行时的网络。以下命令适用于 Windows PowerShell。

```powershell
npm.cmd ci
npm.cmd start
```

| 命令 | 用途 |
| --- | --- |
| `npm.cmd run dev` | 构建主进程并启动 Vite 与桌面端。修改主进程或数据库驱动后重启。 |
| `npm.cmd run web` | 构建并运行 Web 工作台，默认仅监听 127.0.0.1。 |
| `npm.cmd run build` | 将 UI、主进程、数据库子进程和 Web 服务编译到 `dist`。 |
| `npm.cmd run web:serve` | 启动已构建的 `dist/web.cjs`。 |
| `npm.cmd run check` | TypeScript 严格检查、自动化测试与生产构建。 |
| `npm.cmd run e2e` | 使用本机 Chrome 与 Electron，验证两个客户端的实际界面交互。 |
| `npm.cmd run e2e:team` | 使用 Chrome、OpenSSL 和临时证书验证 HTTPS 团队流程。 |
| `npm.cmd run e2e:upgrade` | 让旧版与已构建的新版程序顺序打开同一临时工作区。须设置 `DBSAIL_PRIOR_EXE`，可用 `DBSAIL_EXE` 指定新版程序。 |
| `npm.cmd run package` | 在 Windows 构建便携版、Web 包、源码包和校验清单，输出到 `release/<版本号>`。 |
| `npm.cmd run format` | 使用项目配置格式化代码。 |

PowerShell 以外的终端可用 `npm` 替换 `npm.cmd`。首次下载 Electron 需要访问对应版本的二进制分发站。若已有匹配版本的官方运行时压缩包，打包阶段可将 `DBSAIL_ELECTRON_ZIPS` 设为压缩包所在目录。

## 核心能力

- 多连接、环境标志、TLS 和只读模式。支持从同一实例另开数据库或 PostgreSQL 架构，事务相互独立。桌面端支持 SSH 隧道、固定主机指纹和系统加密保存数据库密码。
- SQL 标签固定、排序与恢复，按方言高亮和格式化、别名与外键补全、拼写提示、参数绑定、可视化执行计划、多结果、源记录定位、图表、历史和脚本库。
- 可视化查询支持外键关联、条件、去重、聚合、分组和排序。关系图可点选外键生成 JOIN。
- 实表分页、条件筛选、双向外键跳转、多行编辑、表格粘贴预览、撤销与重做、变更 SQL 预览、原值校验、手动事务与回滚。
- 表设计、索引与外键查看、DDL 预览、结构比对和增量 SQL 草稿。
- CSV、JSON、Excel 导入，CSV、JSON、Excel、SQL 导出。跨库支持映射到已有表与创建目标表。
- 全表筛选导出和跨库传输支持分批处理、进度与停止。按主键比对两张表，选择性补齐缺行和更新差异。
- SQLite 在线备份、一致性检查和恢复到独立新库。桌面直连可调用本机客户端备份 PostgreSQL、MySQL 与 MariaDB。
- Web 团队用户目录隔离，脚本可共享，个人凭据不会附加到共享脚本。同一账号多页面操作时，手动事务只由一个页面控制，需要确认才能接管。

## 源码结构

| 目录 | 职责 |
| --- | --- |
| `src/shared` | 请求类型、SQL 词法拆分与绑定、设计器、关系、结构比对、文件交换。 |
| `src/server/drivers` | 使用 `mysql2`、`pg`、`pg-cursor` 和 `node:sqlite` 的驱动实现。 |
| `src/server` | 参数检查、连接配置、凭据、子进程调度、会话与事务、HTTP / HTTPS、样例数据。 |
| `src/desktop` | Electron 主进程、受限 IPC、系统窗口与文件选择。 |
| `src/ui` | React、TypeScript、CodeMirror 6、虚拟滚动表格、React Flow、Zustand。 |
| `scripts` | 开发、构建、打包、生成团队用户文件及界面验收。 |
| `tests` | 单元测试与可选真实数据库集成测试。 |

每个已连接配置使用一个独立工作进程，同一连接串行处理操作，便于复用事务和隔离阻塞查询。前端通过受限 IPC 或携带访问凭据的同源 HTTP 请求调用相同的服务层。运行时数据保存在用户目录，构建无需真实数据库配置。

## 验证与开发约定

默认自动化测试只创建临时 SQLite 数据库、示例数据和隔离的本机服务。端到端测试默认使用已安装的 Chrome，可用 `DBSAIL_CHROME` 指定 Playwright 支持的浏览器通道。团队测试需要 `openssl` 在 PATH 中，或设置 `DBSAIL_OPENSSL` 指向可执行文件。

验证外部驱动时，使用**专用、可丢弃的测试库**。测试会创建、写入和删除带随机后缀的表。将配置文件放在受忽略的 `work` 目录或仓库外。文件为 `Credentials[]` 的 JSON 表示，结构见 `src/shared/model.ts`。可从 `blankProfile(engine)` 生成完整对象，设置 `host`、`port`、`user`、`database` 和可选的 `schema`、`tls`、`ca`、`serverKey`，`id` 留空，`password` 放在 `profile` 外。按 PostgreSQL、MySQL、MariaDB 排列可测试从 SQLite 经三种服务器的连续迁移。

```powershell
$env:DBSAIL_TEST_CONFIG = 'work/instances.json'
npm.cmd run check
$env:DBSAIL_E2E_CONFIG = 'work/instances.json'
npm.cmd run e2e
npm.cmd run e2e:team
```

全套验证覆盖连接测试、参数化查询、长查询取消与重连、暂存变更、冲突回滚、复合外键、只读限制、跨库复制、Excel 往返、结构比对、团队权限与历史隔离。界面测试在 `work` 下创建独立的临时用户目录和截图。发布包复验时可设置 `DBSAIL_EXE`、`DBSAIL_WEB_ENTRY` 和 `DBSAIL_USER_TOOL` 指向解压后的对应程序。

可选的大表验收会在临时 SQLite 工作区生成 100 万条记录。配置专用测试实例后，还会将 120,003 行依次复制到各实例并按主键复核。测试需要本地可用空间，预留 2 GiB 以上。SSH 测试仅使用临时的本机跳板服务和测试身份。

```powershell
$env:DBSAIL_SCALE = '1'
node scripts/build.mjs --server-only
node --import tsx --test tests/scale.test.ts
Remove-Item Env:DBSAIL_SCALE
```

### 可选专项验收

- 同实例切换测试由 `DBSAIL_SCOPE_TEST=1` 启用。它使用独立回环地址的测试服务，访问 PostgreSQL 的 `postgres` 库、创建与移除空测试架构，以及读取 MySQL 和 MariaDB 的 `information_schema`。仅适用于专用测试实例。
- 原生备份验证需要两组全新的本机实例，分别使用空的 `sailtest`。`DBSAIL_TEST_CONFIG` 和 `DBSAIL_RESTORE_CONFIG` 分别指向两组测试凭据，端口必须不同。`DBSAIL_DUMP_TOOLS` 指向 JSON 文件，键为 `postgres`、`mysql`、`mariadb`，对应的值中 `dump` 与 `load` 分别指定可信备份工具和还原客户端的完整路径。三组工具为 `pg_dump` 与 `pg_restore`、`mysqldump` 与 `mysql`、`mariadb-dump` 与 `mariadb`。
- 原生还原测试必须单独运行，避免同时创建其他测试对象。先执行 `node scripts/build.mjs --server-only`，再执行 `node --import tsx --test tests/dump.test.ts`。该测试在第一个实例中创建样例表和视图，备份整个库，调用本机工具还原至第二个实例，逐字段核对并清理样例对象。
- 使用旧版工作区验证时，程序在 `work` 下新建独立目录。旧版和新版的路径请分别指向可信的 Windows 程序。完整发布包的复验无须修改实际安装目录。

## 当前边界

桌面发布目标为 Windows x64，未配置发行者签名和在线升级。其他平台暂未打包验证。SQL 静态提示基于本地结构和词法规则。PostgreSQL DDL 为依据元数据重建的参考文本。可视化比对和数据复制不涵盖所有数据库特定对象及约束。

单文件导入最多 20,000 行。查询显示与 Excel 全部匹配导出最多 50,000 行，受结果容量约束。表间传输、CSV / SQL / JSON 全部匹配导出最多 1,000 万行，生成文件上限 2 GiB。数据比对每侧最多 100 万行和约 512 MiB 估算容量。二进制字段暂不支持直接编辑和逐列文件交换。SQLite 内置备份与还原。其他引擎的逻辑备份需要本机另装匹配的客户端工具，使用原生客户端还原。暂未提供持续增量复制与企业统一登录。真实业务环境请先在测试库验收并使用最小权限。第三方运行时许可见发行包内的 `THIRD_PARTY_NOTICES.txt` 及 Electron 随附文件。
