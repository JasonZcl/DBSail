# DBSail · 库帆

中英文数据库工作台，支持 MySQL、MariaDB、PostgreSQL、SQLite、TiDB、CockroachDB、ClickHouse、DuckDB、SQL Server、Oracle、OceanBase（MySQL 模式）、seekdb、Redis、MongoDB、Elasticsearch、OpenSearch、Neo4j、QuestDB、Firebird 和 Prometheus，共 20 种数据库与数据服务连接。桌面版基于 Electron，浏览器版通过 Node.js 连接数据库。应用首次启动会创建含 520 笔模拟订单的本地 SQLite 示例库，无需外部账号即可体验查询与表格编辑。

**版本 0.7.7** · [功能对照与差距](docs/功能对照.md) · [English quick start](docs/Quickstart.md) · [macOS](docs/macOS.md) · [使用指南](docs/使用指南.md) · [Web 与团队部署](docs/团队部署.md) · [验收记录](docs/验收记录.md)

## 安装与覆盖更新

在 `release/0.7.7/` 选择适合本机的安装包。本次在 Mac 上生成了两种 Mac 安装包、Web 包和源码包。Windows 安装程序需在 Windows x64 上单独构建。升级前请先保存工作、结束未提交的事务并退出老版本。程序文件与默认工作区分开保存。

| 系统 | 文件 | 升级方式 |
| --- | --- | --- |
| Windows x64 | `DBSail-0.7.7-windows-x64-setup.exe` | 双击后按向导安装。已安装的版本沿用原目录。第一次从 0.6.0 便携版升级时，可选原来包含 `DBSail.exe` 和 `resources` 的文件夹。 |
| Apple 芯片 Mac | `DBSail-0.7.7-macos-arm64.pkg` | 在 macOS 安装器中更新 `/Applications/DBSail.app`。 |
| Intel Mac | `DBSail-0.7.7-macos-x64.pkg` | 安装位置与 Apple 芯片版相同。 |

本地构建的安装包没有发行者证书，Mac 包也没有公证。安装前用同目录的 `DBSail-0.7.7-SHA256SUMS.txt` 校验文件。各平台的验证范围见[验收记录](docs/验收记录.md)和[macOS 指南](docs/macOS.md)。

## 常用入口

| 想做什么 | 从哪里开始 |
| --- | --- |
| PostgreSQL 连上后看不到业务表 | 在同一个数据源下依次展开数据库和架构，双击表打开数据。右键架构可新建查询。点击数据源旁的数字选择要显示的库。 |
| 同一服务器还有别的库 | 展开现有数据源。可切库或切架构的引擎共用一份配置。展开目录不会切换正在编辑的查询。 |
| 不记得字段在哪个库 | 在 SQL 数据源按 `Ctrl + Shift + O`（Mac 用 `⌘ + Shift + O`）。选择“字段”，可再填写所属表或视图。按 Page Down 继续查看，按方向键和回车定位字段。 |
| 不写 SQL 核算选中的金额 | 拖选单元格，点底部合计查看平均值、极值和去重数。框选了多列时，在右侧切到金额列。用 `⌘ / Ctrl + Shift + C` 复制统计结果。 |
| 查看长文本、JSON 或整行记录 | 选中单元格按 `Shift + Enter`，在右侧切换“值”和“记录”。可按字段名或内容搜索，用上下箭头逐行查看。 |
| 先按客户、再按金额排序 | 单击第一列列头，按住 Shift 点击第二列。用工具栏的“多列排序”调整先后顺序或清除排序。 |
| 在宽表里找列 | 点击单元格，按 ⌘ + G 或 Ctrl + G，输入列名、类型、备注或 `#320`，回车定位。按 F12 查看定义，点字段旁的表格图标返回数据。 |
| 横向查看时保留主键 | 右键列头选“固定到左侧”。同一时间可固定一列。“重置列布局”恢复原顺序、列宽和可见列。 |
| 只查某一个库或架构 | 在左侧右键库名或架构名，选择对应的搜索命令。搜索只读取对象名称，保留当前查询目标。 |
| 改表前想查谁在用 | 右键表选择“查找表引用”，或按 `Alt + F7`。可跳转到脚本行、外键字段以及支持的视图定义。 |
| 有一张视图打不开 | 选择“查看 DDL”检查定义。修复依赖或权限后按 F5。尚未填充的 PostgreSQL 物化视图可生成刷新 SQL，核对后手动执行。 |
| 切换标签后找不到未提交的事务 | 点击数据源旁的橙色钥匙数字，选择库和架构后点“定位查询”。右键数据源可打开“会话与事务…”释放空闲会话。 |
| 执行两次查询并核对变化 | 结果工具 → 固定当前结果。重新查询，选择“与固定结果比对”。 |
| 从订单明细看分类汇总 | 结果工具 → 分组统计。选择分组列和统计列，双击一行查看明细。 |
| 用缩写输入常用 SQL | 编辑 → 个人 SQL 模板。保存模板后输入缩写，用 `Ctrl + Space` 补全。 |
| 找出失败或耗时较长的查询 | 查询历史 → 筛选，选择连接、执行时间、状态、耗时，再按时间或行数排序。 |
| 切换中英文与深浅色 | 顶栏的 EN / 中文立即切换语言。偏好设置可选浅色、深色、跟随系统。 |
| 粘贴连接地址 | 新建连接 → 从 URL 填写。在本地解析单主机地址，核对服务器、账号和 TLS 后再连接。 |
| 查看监控指标 | 新建 Prometheus 连接。选择指标或输入 PromQL，按标签筛选，在趋势图和数据表格间切换。 |
| 管理 Firebird 表 | 指定 Firebird 4 / 5 服务器和库别名，可浏览、编辑、导入、解释 SQL 并管理事务。 |
| 查日志、订单或其他索引文档 | 新建连接，搜索 `es` 或 `os`，填写索引范围。进入索引浏览器后按关键词或 DSL 检索。 |
| 探索图中的关系 | 连接 Neo4j，点击节点标签运行示例。选择图中节点，再点“查看相邻节点”。 |
| 分析时序数据 | 选择 QuestDB，连接 PGWire 端口，从目录查看指定时间戳、分区和索引。 |
| 定位一个值出现在哪些表里 | 选中已连接的 SQL 库，打开“数据库 → 跨表查找数据”。 |
| 把表结构交给同事 | 打开“数据库 → 导出数据字典”，选择表和视图，导出 Excel 或 Markdown。 |
| 整理或迁移连接 | 打开“数据库 → 管理连接”，设置分组、置顶，或导出不含密码的配置。 |
| 导入大文件 | 打开“数据库 → 从文件导入数据”，选择 UTF-8 CSV、TSV 或 JSONL，核对预览和字段映射。 |

## 支持的数据库

| 引擎 | 默认连接 | 使用范围 |
| --- | --- | --- |
| SQLite | 本地文件 | 读写、事务、表设计、在线备份与恢复 |
| DuckDB | `.duckdb` 或 `.ddb`，架构 `main` | 同文件多架构、事务、表设计、跨库传输、整库备份与恢复。备份前需断开写连接 |
| MySQL、MariaDB | 3306 | 读写、事务、表设计，桌面版可调用各自的逻辑备份工具 |
| TiDB | 4000 | 读写、事务、表设计、参数查询和树形执行计划。只读场景请使用仅授予查询权限的账号 |
| OceanBase | 2881，MySQL 模式，用户如 `app@tenant` | 读写、事务、表设计、执行计划、向量列与跨库传输 |
| seekdb | 2881，使用 SQL 账号 | 读写、事务、向量建表、相似度查询、精确导出与跨库传输 |
| PostgreSQL | 5432，默认连接 `postgres / public` | 一个数据源下按需展开多库与架构，支持切换查询目标、读写、事务和桌面版 `pg_dump` |
| CockroachDB | 26257，数据库 `defaultdb` | 读写、事务、多架构、原生对象定义和执行计划 |
| SQL Server | 1433，架构 `dbo`，默认开启 TLS | SQL 账号登录、读写与事务、表设计、跨架构工作、执行计划和行版本检查 |
| Oracle | 1521，服务名 `FREEPDB1`，TCPS 默认端口 2484 | Thin 模式直连、切换架构、读写与事务、表设计、大文本和执行计划 |
| Firebird 4 / 5 | 3050，服务器端数据库别名或文件名 | 原生加密直连、表设计、参数查询、计划、表格读写、手动事务和批量导入 |
| Prometheus | HTTP 9090，默认前缀 `/` | 只读。发现指标、标签筛选、即时与范围查询、趋势图、自动刷新和导出 |
| ClickHouse | HTTP 8123，HTTPS 8443 | 只读。支持浏览、参数查询、执行计划、导出和作为跨库传输来源 |
| Redis | 6379，单机，数据库编号 `0` | 只读键浏览器。按模式和类型扫描、查看剩余有效期、分批读取六类数据 |
| MongoDB | 27017，数据库 `test`，认证库 `admin` | 只读文档浏览器。集合与视图、条件筛选、字段选择、排序、索引和扩展 JSON 导出 |
| Elasticsearch、OpenSearch | 默认 HTTPS 9200，索引范围 `*` | 只读。索引、别名、数据流、映射、全文与 DSL 查询、字段选择、排序和分批导出 JSON |
| Neo4j | Bolt 7687，数据库 `neo4j` | 只读。参数化 Cypher、节点和关系属性、路径、相邻节点、表格与结果导出 |
| QuestDB | PGWire 8812，数据库 `qdb` | 只读。时序 SQL、表结构、分区、执行计划、筛选与导出 |

打开“文件 → 新建连接”，选择引擎即可使用相应表单。Firebird 使用原生 WireCrypt，其他远程连接可配置 TLS。桌面版的 SQL Server、MySQL 系列、PostgreSQL 系列、ClickHouse、Elasticsearch、OpenSearch 和 QuestDB 还可使用 SSH 隧道。各引擎的连接示例、只读限制与文件锁处理见[使用指南](docs/使用指南.md)。

## 快速启动

独立 Web 包在解压目录执行 `node web.cjs`，打开终端显示的本机链接。Windows 包与 Web 包均预装 Windows x64 版 DuckDB 驱动。Mac 包预装对应架构的驱动。其他系统运行 Web 包时，如要使用 DuckDB，请先在解压后的 `DBSail-Web` 中执行 `npm ci --include=optional --ignore-scripts`，只安装当前平台的本机绑定。桌面、从桌面启动的本机浏览器版、独立 Web 版各自使用独立数据目录。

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
| `npm.cmd run e2e:relational` | 在独立的 PostgreSQL、MySQL、MariaDB 和 SQLite 测试库中验证读写、导入、事务、取消操作、SSH 和跨库传输。还会运行浏览器和桌面驱动检查。需本机 Docker 已缓存 `postgres:17.12-alpine`、`mysql:8.4` 和 `mariadb:11.4`。加 `-- --services-only` 仅运行服务测试。 |
| `npm.cmd run e2e:postgres` | 在 Chrome 和 Electron 中验证 PostgreSQL 单数据源多库目录、权限恢复、同名表、会话复用、并发取消与事务隔离。需本机 Docker 已缓存 `postgres:17.12-alpine`，使用独立临时容器。 |
| `node --import tsx scripts/e2e-relational.mjs` | 构建后验证 MySQL 和 MariaDB 同名表、目录复用、SSH、临时表拦截和跨库事务。 |
| `node --import tsx scripts/e2e-distributed.mjs` | 验证 CockroachDB、TiDB 和 seekdb，可分别指定 `--cockroachdb`、`--tidb`、`--seekdb`。OceanBase CE 单独用 `--oceanbase`。 |
| `node --import tsx scripts/e2e-readers.mjs` | 验证 Redis、MongoDB 和 ClickHouse 的同源多库目录、切换和读取。 |
| `npm.cmd run e2e:enterprise-ui` | 使用 SQL Server 和 Oracle 的模拟目录检查目标选择、默认架构、F12 和快捷键，不连接真实实例。 |
| `node --import tsx scripts/e2e-labs.mjs` | 验证 Neo4j、Firebird、QuestDB 和 Prometheus。另可用 `--elasticsearch`、`--opensearch` 分别验证索引、别名与数据流。 |
| `node --import tsx scripts/e2e-postgres-service.mjs --pg14` | 先运行 `npm.cmd run build`，再用本机已缓存的 `postgres:14.1` 镜像复测旧版本的权限、事务、并发和同名表行为。 |
| `npm.cmd run e2e:tools` | 借助内置示例库验证跨表查找、数据字典、分组和文件导入。 |
| `npm.cmd run e2e:explore` | 仅运行 `DBSAIL_E2E_CONFIG` 中的 Elasticsearch、OpenSearch、Neo4j、QuestDB、Firebird 和 Prometheus 界面测试。 |
| `npm.cmd run e2e:team` | 使用 Chrome、OpenSSL 和临时证书验证 HTTPS 团队流程。 |
| `npm.cmd run e2e:upgrade` | 让旧版与已构建的新版程序顺序打开同一临时工作区。须设置 `DBSAIL_PRIOR_EXE`，可用 `DBSAIL_EXE` 指定新版程序。追加 `-- --pg-directory` 可用独立的 PostgreSQL 临时实例验证系统加密密码和多库目录，需本机 Docker 镜像及可用的系统密码库。 |
| `npm.cmd run package` | 在 Windows 生成 x64 安装程序，在 Mac 生成两种芯片的安装包。附带 SHA-256 清单，完成后不安装或启动应用。 |
| `npm.cmd run test:installer` | 在 `work` 的隔离目录及独立注册表项中检查安装、回滚、修复、升级和卸载。设置 `DBSAIL_PRIOR_EXE` 可指定旧便携版。用 `DBSAIL_REGISTERED_EXE` 指定已安装的旧版程序时，还会用程序文件副本和测试注册项验证覆盖升级。 |
| `npm.cmd run package:extras` | 按需生成 Web 和源码压缩包。 |
| `npm.cmd run bench:grid` | Chrome 打开 SQLite 的 100 行 × 512 列结果，预热后取 5 次首屏耗时的中位数，每次都核对末列名称和值。 |
| `npm.cmd run e2e:selection` | 在 Chrome 小窗口和 Electron 中检查拖动跨屏选择、聚合、长值编辑、选区导出、粘贴与多列排序。 |
| `npm.cmd run e2e:grid` | 在 Chrome 小窗口和 Electron 中验证宽表首尾定位、固定列、离屏编辑、按可见顺序粘贴和重名结果列筛选。 |
| `npm.cmd run e2e:productivity` | 在 Chrome 小窗口和 Electron 中验证对象搜索翻页、字段定位、模板、快照、分组、差异导出、历史筛选、视图引用和失效视图恢复。 |
| `npm.cmd run e2e:appearance` | 验证浏览器和桌面版的中英文、系统主题、深色模式、URL 填写与编辑状态。 |
| `npm run package:mac` | 生成 macOS 安装包，在 Mac 上可指定 `-- arm64` 或 `-- x64`。跨平台构建方式见 [macOS 指南](docs/macOS.md)。 |
| `npm run verify:mac` | 校验两个 Mac 安装包的目标架构、签名页、执行权限、框架链接、资源和应用完整性。 |
| `npm.cmd run format` | 使用项目配置格式化代码。 |

Windows 安装器使用 NSIS 3.13。构建脚本会优先校验 `work/tools/nsis-3.13.zip`，缺失时从官方镜像下载并核对 SHA-256。也可通过 `DBSAIL_MAKENSIS` 指定本机可信的 `makensis.exe`。打包不会在系统中安装 NSIS。

PowerShell 以外的终端可用 `npm` 替换 `npm.cmd`。首次下载 Electron 需要访问对应版本的二进制分发站。若已有匹配版本的官方运行时压缩包，打包阶段可将 `DBSAIL_ELECTRON_ZIPS` 设为压缩包所在目录。

## 核心能力

- 多连接、环境标志、TLS 和只读模式。PostgreSQL 只需一份配置，按“数据源 → 数据库 → 架构 → 表和视图”浏览。不同库和架构的查询会话彼此隔离。[14 类连接](docs/使用指南.md#先选数据源再找库和表)支持在原配置下打开不同库或架构。桌面端支持 SSH 隧道、固定主机指纹和系统加密保存数据库密码。
- Redis 和 MongoDB 使用独立的浏览器。可切换到同一服务上的其他库，保留原来的筛选与浏览位置。MongoDB 支持导出当前页或全部匹配文档。
- SQL 标签固定、排序与恢复，按方言高亮和格式化、别名与外键补全、拼写提示、参数绑定、可视化执行计划、多结果、源记录定位、图表、历史和脚本库。
- 可视化查询支持外键关联、条件、去重、聚合、分组和排序。关系图可点选外键生成 JOIN。表关系图与 Neo4j 图都能按当前布局导出 SVG。
- 表格按可见行列渲染。支持[选区统计、复制与导出](docs/使用指南.md#选区统计复制与导出)、值编辑器、整行浏览、多列排序、实表分页、条件筛选、双向外键跳转、多行编辑、粘贴预览、撤销与重做、变更 SQL 预览、原值校验、手动事务与回滚。
- 表设计、索引与外键查看、DDL 预览、结构比对和增量 SQL 草稿。
- CSV、TSV、JSON、JSONL 和 Excel 导入导出，另可导出 SQL。大文件先扫描再按批写入，写入时可停止。跨库支持映射到已有表与创建目标表。
- 全表筛选导出和跨库传输支持分批处理、进度与停止。按主键比对两张表，选择性补齐缺行和更新差异。
- SQLite 在线备份与一致性检查，DuckDB 文件备份和只读验证。两者都能恢复到独立新库。桌面直连可调用本机客户端备份 PostgreSQL、MySQL 与 MariaDB。
- Web 团队用户目录隔离，脚本可共享，个人凭据不会附加到共享脚本。同一账号多页面操作时，手动事务只由一个页面控制，需要确认才能接管。

## 源码结构

| 目录 | 职责 |
| --- | --- |
| `src/shared` | 请求类型、SQL 词法拆分与绑定、设计器、关系、结构比对、文件交换。 |
| `src/server/drivers` | 使用 `mysql2`、`pg`、`pg-cursor`、`tedious`、`oracledb`（Thin）、`node:sqlite`、`@duckdb/node-api`、`@redis/client`、`mongodb`、`neo4j-driver` 和 ClickHouse、Elasticsearch、OpenSearch 的 HTTP(S) 接口。QuestDB 复用 PGWire 通信层。 |
| `src/server` | 参数检查、连接配置、凭据、子进程调度、会话与事务、HTTP / HTTPS、样例数据。 |
| `src/desktop` | Electron 主进程、受限 IPC、系统窗口与文件选择。 |
| `src/ui` | React、TypeScript、CodeMirror 6、虚拟滚动表格、React Flow、Zustand。 |
| `scripts` | 开发、构建、打包、生成团队用户文件及界面验收。 |
| `tests` | 单元测试与可选真实数据库集成测试。 |

一个数据源可按需建立多个目标会话。同一目标串行处理操作并共享事务，切换目标不会改写原会话。一般情况下每个会话使用独立工作进程。DuckDB 同一配置下的架构共享一个文件进程，各有原生连接。前端通过受限 IPC 或携带访问凭据的同源 HTTP 请求调用相同的服务层。运行时数据保存在用户目录，构建无需真实数据库配置。

## 验证与开发约定

默认自动化测试使用临时 SQLite、DuckDB 文件、示例数据和隔离的本机 HTTP、SSH 服务。端到端测试默认使用已安装的 Chrome，可用 `DBSAIL_CHROME` 指定 Playwright 支持的浏览器通道。团队测试需要 `openssl` 在 PATH 中，或设置 `DBSAIL_OPENSSL` 指向可执行文件。

**本机容器测试**　上表的 `e2e-relational`、`e2e-distributed`、`e2e-readers` 和 `e2e-labs` 使用本机已缓存的 Docker 镜像。镜像名和版本见对应脚本。先执行 `npm.cmd run build`。各脚本检查镜像，使用临时目录、专用容器和随机本机端口，完成后移除容器。不会读入工作台的连接配置。加 `--services-only` 可仅检查驱动和服务层。内存较小时按引擎单独运行。

验证外部驱动时，使用**专用、可丢弃的测试库**。测试会创建、写入和删除带随机后缀的表。将配置文件放在受忽略的 `work` 目录或仓库外。文件为 `Credentials[]` 的 JSON 表示，结构见 `src/shared/model.ts`。可从 `blankProfile(engine)` 生成完整对象，设置 `host`、`port`、`user`、`database` 和可选的 `schema`、`tls`、`ca`、`serverKey`，`id` 留空，`password` 放在 `profile` 外。可加入 `postgres`、`mysql`、`mariadb`、`tidb`、`cockroachdb`、`sqlserver`、`oracle`、`oceanbase`、`seekdb`、`clickhouse`、`redis`、`mongodb`、`elasticsearch`、`opensearch`、`neo4j`、`questdb`、`firebird` 和 `prometheus`。MongoDB 还可指定 `profile.authDatabase`。OceanBase 请选择 MySQL 模式，和 seekdb 一样需支持 `VECTOR`、`ARRAY_MAP` 及 `L2_DISTANCE` 才能运行向量专项。写入测试会跳过只读配置和配置中的本地文件。ClickHouse、Redis、MongoDB、Elasticsearch、OpenSearch、Neo4j、QuestDB 和 Prometheus 默认只运行各自的读取专项。

```powershell
$env:DBSAIL_TEST_CONFIG = 'work/instances.json'
npm.cmd run check
$env:DBSAIL_E2E_CONFIG = 'work/instances.json'
npm.cmd run e2e
npm.cmd run e2e:team
```

构建后可用 `node scripts/e2e.mjs --engines` 单独验收连接、DuckDB 备份恢复、参数和执行计划，加 `--desktop` 验收 Electron，加 `--compact` 验收 1024 × 690 的浏览器深色界面。全套验证覆盖连接测试、参数化查询、长查询取消与重连、暂存变更、冲突回滚、复合外键、只读限制、跨库复制、Excel 往返、结构比对、团队权限与历史隔离。界面测试在 `work` 下创建独立的临时用户目录和截图。发布包复验时可设置 `DBSAIL_EXE`、`DBSAIL_WEB_ENTRY` 和 `DBSAIL_USER_TOOL` 指向安装目录或 Web 解压目录中的对应程序。

可选的大表验收会在临时 SQLite 工作区生成 100 万条记录，验证 JSONL 导出、分批导回新表并逐行比对。随后取其中的 120,003 行，依次复制到新建的 DuckDB 文件和配置的可写测试实例，每次复制后按主键复核。测试需要本地可用空间，预留 2 GiB 以上。SSH 测试仅使用临时的本机跳板服务和测试身份。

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

### 搜索、图与时序引擎样例验收

1. 为每种引擎单独准备只监听 `127.0.0.1` 的空实例。样例生成器仅支持本机 HTTP、Bolt 或 PGWire 直连。每份 `work/fixture-writer.json` 只含 `engine`、数字 `port` 以及临时写入账号的 `user` 和 `password`。搜索引擎如为隔离的本机匿名测试服务，可省略账号。
2. 确认实例可丢弃后，分别执行 `node scripts/seed-explorers.mjs --empty-local work/fixture-writer.json`。脚本检查已有数据，不会删除现有对象。搜索引擎会创建 `sail_orders`、过滤别名 `sail_recent` 和数据流 `sail_events`。Neo4j 使用 `neo4j` 库，QuestDB 使用 `qdb` 库。
3. 在 `instances.json` 中单独填写测试用的读取账号。搜索引擎的 `profile.database` 设为 `sail*`。配置上述两个测试环境变量，设 `$env:DBSAIL_EXPLORE_FIXTURES = '1'`，运行 `npm.cmd run check` 和 `npm.cmd run e2e:explore`。本机测试还会检查 SSH 转发。测试后删除临时凭据和实例。
4. 不启用样例开关时，测试仍会验证连接、元数据和基本查询，跳过依赖特定样例名称与行数的检查。

### Firebird 与 Prometheus 集成验证

将配置加入临时测试文件，`profile.engine` 可填 `firebird` 或 `prometheus`。Firebird 写入测试仅可在可丢弃的空白库中进行，使用有权建表的专用测试账号。只读配置只测试连接和查询。Prometheus 可直接运行即时与区间表达式，若要测试标签筛选，使用独立回环实例，配置 `job_name` 为 `dbsail-lab`、启用自采集，并令 `DBSAIL_EXPLORE_FIXTURES=1`。没有这组固定样本时请省略该开关。

可执行 `npm run check` 和 `npm run e2e:explore`。直接运行 `node scripts/e2e.mjs --explore` 时，也可将 `DBSAIL_E2E_CONFIG` 设为 `-`，从标准输入读取一次性 JSON 配置，避免把临时凭据放入文件。`node scripts/e2e.mjs --appearance --mac-web` 在 Chrome 中模拟 Mac 键盘映射，仅用于界面回归。

### 可选专项验收

- 同实例切换测试由 `DBSAIL_SCOPE_TEST=1` 启用。它使用独立回环地址的测试服务，访问 PostgreSQL 和 CockroachDB 的 `postgres` 库并创建与移除测试架构，读取 MySQL、MariaDB、TiDB、OceanBase 和 seekdb 的 `information_schema`，以及 ClickHouse 的系统目录。界面测试还会打开 SQL Server 的 `master` 库和 Oracle 的第二个架构（默认 `DSALT`，可用 `DBSAIL_ORACLE_SCHEMA` 指定）。仅适用于专用测试实例。
- 原生备份验证需要两组全新的本机实例，分别使用空的 `sailtest`。`DBSAIL_TEST_CONFIG` 和 `DBSAIL_RESTORE_CONFIG` 分别指向两组测试凭据，端口必须不同。`DBSAIL_DUMP_TOOLS` 指向 JSON 文件，键为 `postgres`、`mysql`、`mariadb`，对应的值中 `dump` 与 `load` 分别指定可信备份工具和还原客户端的完整路径。三组工具为 `pg_dump` 与 `pg_restore`、`mysqldump` 与 `mysql`、`mariadb-dump` 与 `mariadb`。
- 原生还原测试必须单独运行，避免同时创建其他测试对象。先执行 `node scripts/build.mjs --server-only`，再执行 `node --import tsx --test tests/dump.test.ts`。该测试在第一个实例中创建样例表和视图，备份整个库，调用本机工具还原至第二个实例，逐字段核对并清理样例对象。
- 用 `npm run e2e:upgrade` 验证升级时，程序在 `work` 下新建独立目录。将 `DBSAIL_PRIOR_EXE` 和 `DBSAIL_EXE` 分别指向可信的旧版和新版可执行文件。Mac 上使用应用包内的 `Contents/MacOS/DBSail`。复验无须修改实际安装目录。

## 当前边界

桌面支持 Windows x64 和 macOS arm64、x64，未配置发行者签名或在线升级。SQL 静态提示基于本地结构和词法规则。PostgreSQL、SQL Server、Firebird 与 Oracle 的表 DDL 为依据元数据重建的参考文本。可视化比对和数据复制不涵盖所有数据库特定对象及约束。

Redis 和 MongoDB 使用只读直连，不提供脚本执行、写入、SQL 表间传输、集群发现或 SSH 隧道。MongoDB 扩展 JSON 只支持导出，不能原样导回文档库。

Elasticsearch、OpenSearch、Neo4j、QuestDB 和 Prometheus 目前仅提供读取。搜索浏览器只开放受支持的查询条件，图浏览器只执行单条只读 Cypher。请在服务端限制账号权限。

UTF-8 CSV、TSV、JSONL 文件最多 1,000 万行和 2 GiB。JSON 数组和 Excel 最多 20,000 行和 16 MiB。查询显示与 Excel 全部匹配导出最多 50,000 行，受结果容量约束。表间传输、CSV / TSV / SQL / JSON / JSONL 全部匹配导出最多 1,000 万行，生成文件上限 2 GiB。数据比对每侧最多 100 万行和约 512 MiB 估算容量。二进制字段暂不支持直接编辑和逐列文件交换。SQLite、DuckDB 内置备份与恢复。PostgreSQL、MySQL、MariaDB 的逻辑备份需要另装客户端工具并用原生客户端还原。TiDB、CockroachDB、ClickHouse、SQL Server、Oracle、OceanBase、Firebird 和 seekdb 请使用各自的备份工具。SQL Server 使用 SQL 账号登录，Oracle 使用服务名直连。工作台支持普通 SQL，暂不处理 Firebird PSQL、PL/SQL 过程块和依赖批次作用域的 T-SQL 脚本。暂未提供持续增量复制与企业统一登录。真实业务环境请先在测试库验收并使用最小权限。第三方运行时许可见发行包内的 `THIRD_PARTY_NOTICES.txt` 及 Electron 随附文件。
