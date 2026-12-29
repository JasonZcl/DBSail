# DBSail for macOS

系统要求为 macOS 13.0 或更高版本。在「关于本机」查看芯片。退出旧版，保存脚本并结束事务后，双击对应的安装包。按系统安装器提示继续。更新目标为 `/Applications/DBSail.app`。如果 0.6.0 的应用仍在「下载」或其他目录，该副本不会被覆盖。请从「应用程序」启动新版本。个人工作区独立存放。

| 芯片 | 安装包 |
| --- | --- |
| Apple M 系列 | `DBSail-0.7.7-macos-arm64.pkg` |
| Intel | `DBSail-0.7.7-macos-x64.pkg` |

这两个安装包未经 Apple Developer ID 签名或公证。0.7.7 的两个应用均使用本地临时签名，通过架构、文件完整性和解包校验。在 Apple 芯片 Mac 上原生运行 arm64 应用，并通过 Rosetta 转译运行 x64 应用。两者都使用临时工作区和模拟钥匙串检查了从 0.7.6 升级。未执行系统安装，也未在 Intel 真机上运行。系统可能阻止安装或启动。请保留系统安全设置，必要时改用 Web 版或在本机从源码构建。

On macOS 13 or later, choose arm64 for Apple silicon or x64 for Intel. Quit the previous version, then open the matching package in Installer. It targets `/Applications/DBSail.app`. Copies in other directories are left in place. These packages have no Apple Developer ID signature or notarization. Both passed archive checks. Both extracted apps passed an upgrade check from 0.7.6 on Apple silicon with temporary workspaces and a mock keychain. The x64 test used Rosetta. System installation and an Intel hardware run remain untested. If macOS blocks installation or launch, use the Web workspace or build locally. Keep system protections enabled.

## 本机构建与验证

在 Mac 安装符合 package.json 要求的 Node.js，进入源码目录后执行以下命令。

```sh
npm ci
npm run check
npm run package:mac -- arm64
```

Intel 机型将 arm64 改为 x64。不传架构时生成两个安装包。原生打包会用 codesign 对应用做临时签名，用 pkgbuild 和 productbuild 构建安装包，再解包验证。正式对外分发前请使用自己的开发者身份签名、公证并在目标机验收。

```sh
codesign --verify --deep --strict --verbose=2 /Applications/DBSail.app
```

在 Mac 上验证 SQL 编辑、⌘+Enter 运行、⌘+Shift+O 搜索数据库对象、Option+F7 查找表引用、⌘+, 偏好设置、⌘+W 关闭标签、⌘+Q 退出保护、系统外观切换、SQLite 文件选择和 DuckDB 的创建、导入、备份与重连。

点击单元格后按 ⌘ + G 可以定位列。输入列名或 `#320` 后按回车，右键主键列头可以将它固定在左侧。按 F12 查看列定义，功能键用于系统控制时可同时按住 Fn。

[Electron 打包与签名](https://www.electronjs.org/docs/latest/tutorial/code-signing) · [Apple 签名检查](https://developer.apple.com/library/archive/documentation/Security/Conceptual/CodeSigningGuide/Procedures/Procedures.html) · [Apple 公证](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

## 从其他平台生成 Mac 安装包

跨平台构建还需 Go 1.27.5 或兼容工具链。通过 `DBSAIL_RCODESIGN` 指定 [rcodesign](https://github.com/indygreg/apple-platform-rs) 可执行文件。使用与锁文件匹配的依赖和 Electron 官方压缩包。可用 `DBSAIL_ELECTRON_ZIPS` 指定包含两种架构运行时 ZIP 的目录，不设置时会先检查 `work/tools` 中的官方运行时，缺失则下载。Windows 可以在 `work/tools/apple-codesign-0.29.0` 缓存经脚本校验的 `rcodesign.exe` 和许可说明。DuckDB 绑定取自已锁定的 npm 包，构建脚本核对包的完整性。Windows PowerShell 示例使用下列命令，路径请替换为本机安装的位置。

```powershell
$env:DBSAIL_RCODESIGN = 'C:\tools\rcodesign.exe'
npm.cmd run package:mac
npm.cmd run verify:mac
```

跨平台构建保留可执行权限、框架链接和语言资源，并为可执行文件应用本地临时签名。`verify:mac` 会核对两个安装包的安装位置、升级标识、文件清单、权限和内容校验值，并检查应用的 Mach-O 目标架构、签名中的代码页、ASAR 完整性、DuckDB 本机库及框架链接。此静态检查无法确认系统是否允许启动。发布给其他用户前，请在 Mac 上验证代码签名、启动、权限和关键工作流。

### On a Mac

With Node.js 24.15 or a compatible newer version installed, run `npm ci`, `npm run check` and `npm run package:mac -- arm64` in the source directory. Use `x64` for an Intel Mac. Omit the architecture to build both archives. The native build signs the local bundle ad hoc and checks it with codesign. Cross-platform builds use `DBSAIL_RCODESIGN`. Archive checks do not replace testing on macOS.

Use ⌘+Enter to run a query, ⌘+Shift+O to search database objects, Option+F7 for table usages, ⌘+, for Preferences, ⌘+W to close a tab, ⌘+. to request cancellation, and ⌘+Q to quit. Before distributing a build, test file selection, DuckDB backups, SQL execution, system color changes, pending changes at quit and restart on the target architecture.
