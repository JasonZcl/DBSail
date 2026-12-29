# DBSail for macOS

选择与「关于本机」所示芯片匹配的压缩包。Apple M 系列使用 arm64，Intel 处理器使用 x64。解压后将 DBSail.app 拖到「应用程序」中。请完整保留应用包内的文件和链接。

Choose arm64 for Apple silicon or x64 for Intel. Extract the ZIP using Archive Utility and move DBSail.app to Applications. These development builds have no Apple Developer ID signature or notarization. If macOS blocks launch, use the Web workspace or build from source on your Mac. Keep system protections enabled.

这两个开发包均未使用 Apple Developer ID 签名或公证。系统可能会阻止打开。可使用浏览器版，或在 Mac 上用源码本地构建。请保留系统安全设置。开发包使用的 Electron 运行时声明最低版本为 macOS 13.0。

## 本机构建与验证

在 Mac 安装符合 package.json 要求的 Node.js，进入源码目录后执行以下命令。

```sh
npm ci
npm run check
npm run package:mac -- arm64
```

Intel 机型将 arm64 改为 x64。不传架构时生成两种架构的压缩包。原生打包会用 macOS 自带的 codesign 对本地开发包做临时签名并验证。正式对外分发前请使用自己的开发者身份签名、公证并在目标机验收。

```sh
codesign --verify --deep --strict --verbose=2 /Applications/DBSail.app
```

在 Mac 上验证 SQL 编辑、⌘+Enter 运行、⌘+, 偏好设置、⌘+W 关闭标签、⌘+Q 退出保护、系统外观切换、SQLite 文件选择和 DuckDB 的创建、导入、备份与重连。

[Electron 打包与签名](https://www.electronjs.org/docs/latest/tutorial/code-signing) · [Apple 签名检查](https://developer.apple.com/library/archive/documentation/Security/Conceptual/CodeSigningGuide/Procedures/Procedures.html) · [Apple 公证](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

## 从其他平台生成 Mac 开发包

通过 `DBSAIL_RCODESIGN` 指定 [rcodesign](https://github.com/indygreg/apple-platform-rs) 可执行文件。使用与锁文件匹配的依赖和 Electron 官方压缩包。可用 `DBSAIL_ELECTRON_ZIPS` 指定包含两种架构运行时 ZIP 的目录，不设置时由构建工具下载。DuckDB 绑定取自已锁定的 npm 包，构建脚本核对包的完整性。Windows PowerShell 示例使用下列命令，路径请替换为本机安装的位置。

```powershell
$env:DBSAIL_RCODESIGN = 'C:\tools\rcodesign.exe'
npm.cmd run package:mac
npm.cmd run verify:mac
```

跨平台构建保留可执行权限、框架链接和语言资源，并为可执行文件应用本地临时签名。`verify:mac` 检查两种架构压缩包的 Mach-O 目标架构、签名中的代码页、ASAR 完整性、DuckDB 本机库及框架链接。此静态检查无法确认系统是否允许启动。发布给其他用户前，请在 Mac 上验证代码签名、启动、权限和关键工作流。

### On a Mac

With Node.js 24.15 or a compatible newer version installed, run `npm ci`, `npm run check` and `npm run package:mac -- arm64` in the source directory. Use `x64` for an Intel Mac. Omit the architecture to build both archives. The native build signs the local bundle ad hoc and checks it with codesign. Cross-platform builds use `DBSAIL_RCODESIGN`. Archive checks do not replace testing on macOS.

Use ⌘+Enter to run a query, ⌘+, for Preferences, ⌘+W to close a tab, ⌘+. to request cancellation, and ⌘+Q to quit. Before distributing a build, test file selection, DuckDB backups, SQL execution, system color changes, pending changes at quit and restart on the target architecture.
