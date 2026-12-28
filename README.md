# DBSail · 库帆

中文数据库工作台，支持 MySQL、MariaDB、PostgreSQL、SQLite、TiDB、CockroachDB、ClickHouse、DuckDB、SQL Server、Oracle、OceanBase（MySQL 模式）、seekdb、Redis 和 MongoDB，共 14 种数据库连接。桌面版基于 Electron，浏览器版通过 Node.js 连接数据库。应用首次启动会创建含 520 笔模拟订单的本地 SQLite 示例库，无需外部账号即可体验查询与表格编辑。

**版本 0.4.0** · [使用指南](docs/使用指南.md) · [Web 与团队部署](docs/团队部署.md) · [验收记录](docs/验收记录.md)

## 支持的数据库

| 引擎 | 默认连接 | 使用范围 |
| --- | --- | --- |
| SQLite | 本地文件 | 读写、事务、表设计、在线备份与恢复 |
| DuckDB | `.duckdb` 或 `.ddb`，架构 `main` | 读写、事务、表设计、跨库传输、整库备份与恢复。备份前需断开写连接 |
| MySQL、MariaDB | 3306 | 读写、事务、表设计，桌面版可调用各自的逻辑备份工具 |
| TiDB | 4000 | 读写、事务、表设计、参数查询和树形执行计划。只读场景请使用仅授予查询权限的账号 |
| OceanBase | 2881，MySQL 模式，用户如 `app@tenant` | 读写、事务、表设计、执行计划、向量列与跨库传输 |
| seekdb | 2881，使用 SQL 账号 | 读写、事务、向量建表、相似度查询、精确导出与跨库传输 |
| PostgreSQL | 5432，数据库 `postgres` | 读写、事务、多架构，桌面版可调用 `pg_dump` |
| CockroachDB | 26257，数据库 `defaultdb` | 读写、事务、多架构、原生对象定义和执行计划 |
| SQL Server | 1433，架构 `dbo`，默认开启 TLS | SQL 账号登录、读写与事务、表设计、跨架构工作、执行计划和行版本检查 |
| Oracle | 1521，服务名 `FREEPDB1`，TCPS 默认端口 2484 | Thin 模式直连、切换架构、读写与事务、表设计、大文本和执行计划 |
| ClickHouse | HTTP 8123，HTTPS 8443 | 只读。支持浏览、参数查询、执行计划、导出和作为跨库传输来源 |
| Redis | 6379，单机，数据库编号 `0` | 只读键浏览器。按模式和类型扫描、查看剩余有效期、分批读取六类数据 |
| MongoDB | 27017，数据库 `test`，认证库 `admin` | 只读文档浏览器。集合与视图、条件筛选、字段选择、排序、索引和扩展 JSON 导出 |

打开“文件 → 新建连接”，选择引擎即可使用相应表单。服务端数据库都可配置 TLS。桌面版的 SQL Server、MySQL 系列、PostgreSQL 系列和 ClickHouse 还可使用 SSH 隧道。各引擎的连接示例、只读限制与文件锁处理见[使用指南](docs/使用指南.md)。

## 快速启动

发布版在 Windows x64 上完整解压后运行 `DBSail.exe`。独立 Web 包在解压目录执行 `node web.cjs`，打开终端显示的本机链接。两个包都带有 Windows x64 版 DuckDB 驱动。其他系统运行 Web 包时，如要使用 DuckDB，请先在解压后的 `DBSail-Web` 中执行 `npm ci --include=optional --ignore-scripts`，只安装当前平台的本机绑定。桌面、从桌面启动的本机浏览器版、独立 Web 版各自使用独立数据目录。

从源码运行需要 Node.js 24.15 或兼容的更新版本、npm，以及可下载 Electron 运行时的网络。DuckDB 依赖平台专用包，安装时请保留可选依赖。以下命令适用于 Windows PowerShell。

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

- 多连接、环境标志、TLS 和只读模式。支持从同一实例另开数据库或 PostgreSQL、CockroachDB、SQL Server、Oracle 架构，事务相互独立。桌面端支持 SSH 隧道、固定主机指纹和系统加密保存数据库密码。
- Redis 和 MongoDB 使用独立的浏览器。可切换到同一服务上的其他库，保留原来的筛选与浏览位置。MongoDB 支持导出当前页或全部匹配文档。
- SQL 标签固定、排序与恢复，按方言高亮和格式化、别名与外键补全、拼写提示、参数绑定、可视化执行计划、多结果、源记录定位、图表、历史和脚本库。
- 可视化查询支持外键关联、条件、去重、聚合、分组和排序。关系图可点选外键生成 JOIN。
- 实表分页、条件筛选、双向外键跳转、多行编辑、表格粘贴预览、撤销与重做、变更 SQL 预览、原值校验、手动事务与回滚。
- 表设计、索引与外键查看、DDL 预览、结构比对和增量 SQL 草稿。
- CSV、JSON、Excel 导入，CSV、JSON、Excel、SQL 导出。跨库支持映射到已有表与创建目标表。
- 全表筛选导出和跨库传输支持分批处理、进度与停止。按主键比对两张表，选择性补齐缺行和更新差异。
- SQLite 在线备份与一致性检查，DuckDB 文件备份和只读验证。两者都能恢复到独立新库。桌面直连可调用本机客户端备份 PostgreSQL、MySQL 与 MariaDB。
- Web 团队用户目录隔离，脚本可共享，个人凭据不会附加到共享脚本。同一账号多页面操作时，手动事务只由一个页面控制，需要确认才能接管。

## 源码结构

| 目录 | 职责 |
| --- | --- |
| `src/shared` | 请求类型、SQL 词法拆分与绑定、设计器、关系、结构比对、文件交换。 |
| `src/server/drivers` | 使用 `mysql2`、`pg`、`pg-cursor`、`tedious`、`oracledb`（Thin）、`node:sqlite`、`@duckdb/node-api`、`@redis/client`、`mongodb` 和 ClickHouse HTTP(S) 接口。 |
| `src/server` | 参数检查、连接配置、凭据、子进程调度、会话与事务、HTTP / HTTPS、样例数据。 |
| `src/desktop` | Electron 主进程、受限 IPC、系统窗口与文件选择。 |
| `src/ui` | React、TypeScript、CodeMirror 6、虚拟滚动表格、React Flow、Zustand。 |
| `scripts` | 开发、构建、打包、生成团队用户文件及界面验收。 |
| `tests` | 单元测试与可选真实数据库集成测试。 |

每个已连接配置使用一个独立工作进程，同一连接串行处理操作，便于复用事务和隔离阻塞查询。前端通过受限 IPC 或携带访问凭据的同源 HTTP 请求调用相同的服务层。运行时数据保存在用户目录，构建无需真实数据库配置。

## 验证与开发约定

默认自动化测试使用临时 SQLite、DuckDB 文件、示例数据和隔离的本机 HTTP、SSH 服务。端到端测试默认使用已安装的 Chrome，可用 `DBSAIL_CHROME` 指定 Playwright 支持的浏览器通道。团队测试需要 `openssl` 在 PATH 中，或设置 `DBSAIL_OPENSSL` 指向可执行文件。

验证外部驱动时，使用**专用、可丢弃的测试库**。测试会创建、写入和删除带随机后缀的表。将配置文件放在受忽略的 `work` 目录或仓库外。文件为 `Credentials[]` 的 JSON 表示，结构见 `src/shared/model.ts`。可从 `blankProfile(engine)` 生成完整对象，设置 `host`、`port`、`user`、`database` 和可选的 `schema`、`tls`、`ca`、`serverKey`，`id` 留空，`password` 放在 `profile` 外。可加入 `postgres`、`mysql`、`mariadb`、`tidb`、`cockroachdb`、`sqlserver`、`oracle`、`oceanbase`、`seekdb`、`clickhouse`、`redis` 和 `mongodb`。MongoDB 还可指定 `profile.authDatabase`。OceanBase 请选择 MySQL 模式，和 seekdb 一样需支持 `VECTOR`、`ARRAY_MAP` 及 `L2_DISTANCE` 才能运行向量专项。写入测试会跳过只读配置和配置中的本地文件。ClickHouse、Redis、MongoDB 默认只运行各自的读取专项。

```powershell
$env:DBSAIL_TEST_CONFIG = 'work/instances.json'
npm.cmd run check
$env:DBSAIL_E2E_CONFIG = 'work/instances.json'
npm.cmd run e2e
npm.cmd run e2e:team
```

构建后可用 `node scripts/e2e.mjs --engines` 单独验收连接、DuckDB 备份恢复、参数和执行计划，加 `--desktop` 验收 Electron，加 `--compact` 验收 1024 × 690 的浏览器深色界面。全套验证覆盖连接测试、参数化查询、长查询取消与重连、暂存变更、冲突回滚、复合外键、只读限制、跨库复制、Excel 往返、结构比对、团队权限与历史隔离。界面测试在 `work` 下创建独立的临时用户目录和截图。发布包复验时可设置 `DBSAIL_EXE`、`DBSAIL_WEB_ENTRY` 和 `DBSAIL_USER_TOOL` 指向解压后的对应程序。

可选的大表验收会在临时 SQLite 工作区生成 100 万条记录。随后取其中的 120,003 行，依次复制到新建的 DuckDB 文件和配置的可写测试实例，每次复制后按主键复核。测试需要本地可用空间，预留 2 GiB 以上。SSH 测试仅使用临时的本机跳板服务和测试身份。

```powershell
$env:DBSAIL_SCALE = '1'
node scripts/build.mjs --server-only
node --import tsx --test tests/scale.test.ts
Remove-Item Env:DBSAIL_SCALE
```

### Redis 与 MongoDB 样例验收

普通的连接、目录和只读检查不需要样例。若要复现定位、翻页、跨库和导出测试，请分别准备只监听 `127.0.0.1`、开启密码认证的**独立空实例**。不要使用业务实例。样例生成脚本只连接本机，只在显式调用时写入数据，不会清库或创建用户。

1. 为每个实例单独创建一个临时写入账号配置文件。示例为 `{"engine":"redis","port":16379,"user":"default","password":"替换为临时密码"}`。MongoDB 用 `mongodb`、实际测试端口和可管理 `sailtest`、`sailother` 的测试账号，可另填 `authDatabase`。保存在仅本人可读的 `work` 目录。
2. 对每份配置执行 `node scripts/seed-inspectors.mjs --empty-local work/fixture-writer.json`。脚本先检查 Redis 的 0、1 号库或 MongoDB 的两个目标库是否为空。Redis 示例含一天后过期的键。运行完成即可移除写入账号配置。
3. 在上文的 `instances.json` 中单独配置日常测试用的只读账号。Redis 选择 0 号库，允许扫描、读取六类数据、`DBSIZE` 和 `SELECT`。MongoDB 账号建在 `admin`，仅赋予 `sailtest`、`sailother` 的 `read` 权限，连接 `sailtest`。
4. 设置 `DBSAIL_REDIS_FIXTURES=1` 和 / 或 `DBSAIL_MONGO_FIXTURES=1`，再运行 `npm run check` 与 `npm run e2e`。确认验收后移除临时实例及凭据。样例检查只会读取预置数据。

### 可选专项验收

- 同实例切换测试由 `DBSAIL_SCOPE_TEST=1` 启用。它使用独立回环地址的测试服务，访问 PostgreSQL 和 CockroachDB 的 `postgres` 库并创建与移除测试架构，读取 MySQL、MariaDB、TiDB、OceanBase 和 seekdb 的 `information_schema`，以及 ClickHouse 的系统目录。界面测试还会打开 SQL Server 的 `master` 库和 Oracle 的第二个架构（默认 `DSALT`，可用 `DBSAIL_ORACLE_SCHEMA` 指定）。仅适用于专用测试实例。
- 原生备份验证需要两组全新的本机实例，分别使用空的 `sailtest`。`DBSAIL_TEST_CONFIG` 和 `DBSAIL_RESTORE_CONFIG` 分别指向两组测试凭据，端口必须不同。`DBSAIL_DUMP_TOOLS` 指向 JSON 文件，键为 `postgres`、`mysql`、`mariadb`，对应的值中 `dump` 与 `load` 分别指定可信备份工具和还原客户端的完整路径。三组工具为 `pg_dump` 与 `pg_restore`、`mysqldump` 与 `mysql`、`mariadb-dump` 与 `mariadb`。
- 原生还原测试必须单独运行，避免同时创建其他测试对象。先执行 `node scripts/build.mjs --server-only`，再执行 `node --import tsx --test tests/dump.test.ts`。该测试在第一个实例中创建样例表和视图，备份整个库，调用本机工具还原至第二个实例，逐字段核对并清理样例对象。
- 使用旧版工作区验证时，程序在 `work` 下新建独立目录。旧版和新版的路径请分别指向可信的 Windows 程序。完整发布包的复验无须修改实际安装目录。

## 当前边界

桌面发布目标为 Windows x64，未配置发行者签名和在线升级。其他平台暂未打包验证。SQL 静态提示基于本地结构和词法规则。PostgreSQL、SQL Server 与 Oracle 的表 DDL 为依据元数据重建的参考文本。可视化比对和数据复制不涵盖所有数据库特定对象及约束。

Redis 和 MongoDB 使用只读直连，不提供脚本执行、写入、SQL 表间传输、集群发现或 SSH 隧道。MongoDB 扩展 JSON 只支持导出，不能原样导回文档库。

单文件导入最多 20,000 行。查询显示与 Excel 全部匹配导出最多 50,000 行，受结果容量约束。表间传输、CSV / SQL / JSON 全部匹配导出最多 1,000 万行，生成文件上限 2 GiB。数据比对每侧最多 100 万行和约 512 MiB 估算容量。二进制字段暂不支持直接编辑和逐列文件交换。SQLite、DuckDB 内置备份与恢复。PostgreSQL、MySQL、MariaDB 的逻辑备份需要另装客户端工具并用原生客户端还原。TiDB、CockroachDB、ClickHouse、SQL Server、Oracle、OceanBase 和 seekdb 请使用各自的备份工具。SQL Server 使用 SQL 账号登录，Oracle 使用服务名直连。工作台支持普通 SQL，暂不处理 PL/SQL 过程块和依赖批次作用域的 T-SQL 脚本。暂未提供持续增量复制与企业统一登录。真实业务环境请先在测试库验收并使用最小权限。第三方运行时许可见发行包内的 `THIRD_PARTY_NOTICES.txt` 及 Electron 随附文件。
