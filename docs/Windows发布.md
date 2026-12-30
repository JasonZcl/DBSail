# DBSail Windows x64 发布说明

## 0.7.11 当前状态

本地安装包供安装和升级试用。本轮未使用正式代码签名证书，不能把普通构建当作已验证发行者的版本。当前流程只在本地生成文件，不会上传 GitHub、创建 Release 或替用户安装软件。[本轮的测试范围](验收记录.md)包括生产写入、数据恢复、Windows 安装和旧版升级。

| 目录 | 内容和用途 |
| --- | --- |
| `release/0.7.11/` | 默认构建的 Windows 安装程序、两种 Mac 安装包及各自的 `.sha256` 文件。预发布版的本地准备流程见[开发与测试](开发与测试.md#准备-github-releases-附件)。 |
| `release/0.7.11/windows-public/` | 仅在正式签名构建通过检查后生成。只包含 Windows 安装程序和对应的 `.exe.sha256` 校验文件。 |
| `work/` | 本地工具、临时数据和测试材料。请勿随包分发。 |

## 准备正式签名

在 Windows x64 上用与开发环境兼容的 Node.js 和锁文件安装依赖。构建前保存当前开发工作，确认应用版本和锁文件顶层版本一致。浏览器验收脚本默认使用本机 Chrome，可通过 `DBSAIL_CHROME` 选择 Playwright 浏览器通道。

1. 准备属于发行者的、用于公开发行的代码签名证书。在 Windows 的“个人”证书库中确认它在有效期内、包含代码签名用途，构建账号可以使用对应私钥。使用硬件密钥时，先按颁发机构说明完成本机驱动和凭据配置。不要把私钥、PFX、PIN 或密码放进仓库、聊天或命令行。
2. 可直接使用已安装的 Windows SDK x64 SignTool，或将 `DBSAIL_SIGNTOOL` 设置为可信 `signtool.exe` 的绝对路径。没有工具时，可以单独执行 `npm.cmd run release:tools`。该命令缓存 [Microsoft Windows SDK BuildTools 10.0.28000.3231](https://www.nuget.org/packages/Microsoft.Windows.SDK.BuildTools/10.0.28000.3231)，核对固定的 SHA-512 摘要、提取文件和签名。不会修改系统 PATH。正式构建不会自动下载签名工具。
3. 在证书详情中核对主体和指纹，下方示例使用当前用户的个人证书库。将占位文字替换成目标签名证书的 40 位十六进制指纹，去掉空格。若使用本地计算机证书库，将 `CurrentUser` 改为 `LocalMachine`。

```powershell
$env:DBSAIL_SIGN_STORE = 'CurrentUser'
$env:DBSAIL_SIGN_THUMBPRINT = '<代码签名证书指纹>'
npm.cmd run release:preflight
```

预检不执行签名。失败时先解决证书选择、私钥访问或 SDK 问题。指纹用于选择证书，程序签名和 RFC 3161 时间戳摘要都使用 SHA-256。构建时需能访问时间戳服务，默认地址为 `http://timestamp.digicert.com`，可通过 `DBSAIL_TIMESTAMP_URL` 选择发行者信任的 RFC 3161 服务。详见 [Microsoft SignTool 参数](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)。

## 构建与复核

预检通过后，在同一 PowerShell 会话运行以下命令。

```powershell
npm.cmd run release:windows
```

这条命令依次执行预检、类型检查和测试、生产构建、生产写入与工作区异常恢复的界面测试、隔离安装测试、签名打包和最终检查。需要额外覆盖升级路径时，可在运行前用 `DBSAIL_REGISTERED_EXE` 指向旧版的 `DBSail.exe`，用 `DBSAIL_PRIOR_EXE` 指向旧便携版。安装测试使用独立目录和测试注册项。

- 在写完应用资源、ASAR 完整性和 Electron 配置后签名主程序。NSIS 嵌入卸载程序前对其签名，最后签名安装程序。每一步核对签名状态、发布者指纹、产品、版本和时间戳。任何一步失败都不会自动改为生成未签名发布包。
- 对外提供的安装程序名称为 `DBSail-0.7.11-windows-x64-setup.exe`，匹配的校验文件为 `DBSail-0.7.11-windows-x64-setup.exe.sha256`。请在签名完成后使用同一目录下生成的文件，不能混用父目录中的同名试用文件。构建拒绝覆盖同版本已有的 `windows-public` 目录。
- 发布前保留相同的 `DBSAIL_SIGN_THUMBPRINT`，在可信构建机上运行 `npm.cmd run release:check`。它独立校验两项文件的名称、数量、内容摘要、安装程序版本、嵌入签名、指纹和时间戳。它不会重新构建程序或签名。`.sha256` 文件用于检查字节是否一致，发布者身份以有效的代码签名和预期证书为准。
- 用将要分发的签名安装包在干净的 Windows 环境检查安装、首次启动、旧版覆盖、连接和工作区保留、卸载。确认文件属性中展示的发行者正确，核对第三方许可说明、版本变更、支持入口和备份恢复说明。

只有确认以上结果后，再单独选择 `windows-public` 中的两个文件对外发布。签名有助于核实发行者，仍可能出现 SmartScreen 提示。详情见 [Microsoft 关于 SmartScreen 和应用信誉的说明](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)。

## 常见情况

| 检查结果 | 处理 |
| --- | --- |
| `NotSigned` 或找不到正式发布目录 | 当前仅有试用包。准备证书并重新正式构建。 |
| 没有匹配的证书或私钥 | 检查证书库范围、指纹、证书有效期和硬件密钥访问。无需导出私钥。 |
| 时间戳或信任检查失败 | 核对本机时间、信任链和时间戳服务连通性，恢复后重新构建。 |
| `.sha256` 不匹配或发现额外文件 | 停止分发，从可信构建记录核对来源，保留异常文件另行检查。 |
| 已发布版本需要修复 | 递增版本，带上修复重新构建。安装器有防降级保护。不要让用户直接覆盖到更旧的程序或删除工作区。 |

上述流程只覆盖 Windows。Mac 包的签名和公证状态见 [macOS 说明](macOS.md)。
