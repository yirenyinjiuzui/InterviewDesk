# InterviewDesk

InterviewDesk 是 Windows 面试与笔试辅助工具。面试时可以转录双方发言，结合简历和岗位要求逐题生成答案；笔试时可以框选题目，让多个视觉模型分别作答。

**[下载 Windows x64 便携版](https://github.com/yirenyinjiuzui/InterviewDesk/releases/latest)** · [版本说明](docs/releases/0.3.18.md)

## 开始使用

1. 打开 Release，下载文件名以 `-win-x64-portable.exe` 结尾的程序并运行。首次启动保留了 MeetingCopilot 的应用名称，已有用户可继续使用原配置。
2. 在设置中选择语音识别服务和答题模型，按所选服务填写自己的 API Key，用连接测试确认可用。
3. 在面试页选择系统声音和麦克风，点击「持续答」开始监听。笔试截图答题需要先配置支持图像输入的模型。

## 功能分工

五个模块共用一份源码和同一套版本号。每个模块页列出负责范围、源码入口和验收方法。

| 模块 | 负责什么 |
| --- | --- |
| [面试转录与持续答](modules/面试转录与持续答/README.md) | 双路收音、问题边界、追问和首句延迟 |
| [面试答案与双语阅读](modules/面试答案与双语阅读/README.md) | 逐句显示、双语对照、改写和回看 |
| [简历、岗位与面试题库](modules/简历、岗位与面试题库/README.md) | 简历和 JD、题库、资料隔离和复用 |
| [笔试截图与多模型答题](modules/笔试截图与多模型答题/README.md) | 截图提问、模型并发和答案对照 |
| [设置、快捷键与诊断](modules/设置、快捷键与诊断/README.md) | 服务配置、连接测试、快捷键和故障诊断 |

## 数据与隐私

应用沿用 Windows 用户资料目录 `%APPDATA%\MeetingCopilot` 保存配置与会话。便携版可以直接运行，也会在本机留下使用记录。选择云端语音识别时，录音会发送到所选服务；请求模型回答时，用于该题的转录、简历或岗位上下文、所选截图也可能发送到对应模型服务。仓库内的示例文档和持续答回放用于测试。

### 会话历史备份检查（源码版）

先完全退出应用（包括系统托盘），再将用户资料目录中的 `sessions.json` 复制到自己的本地备份目录。不要在日常运行中的原文件上测试恢复。备份可能包含个人资料、回答和转录，请妥善保管，不要上传。

已经安装源码项目依赖时，在 `app` 目录运行：

```powershell
npm run --silent check:history-backup -- "D:\我的备份\sessions.json"
```

保留 `--silent`：否则 npm 可能在校验结果之前回显命令和备份的完整路径。它不会隐藏 PowerShell 自己保存的命令历史；分享日志时只复制校验结果，不要复制命令行。

检查使用本版本读取历史的相同校验逻辑，只输出会话数量、类型、含转录场次数、转录总段数、含已保存非空个人笔记的面试场次数（含仅笔记无转录的场次数）等汇总，不打印会话内容。找不到文件、无法读取或结构损坏时返回非零退出码；有效的空历史与不存在的文件不同。检查不会修改、恢复或上传文件，也不会启动 Electron。它仅检查会话 JSON 的可读性，不代表模型设置、独立题库 SQLite 或整个资料目录备份完整，也不保证恢复后的全部功能正常。

如果要确认副本和原文件逐字节一致，可以在应用**完全退出后**，用 PowerShell 记录源文件的 SHA-256，再检查副本：

```powershell
$expected = (Get-FileHash -Algorithm SHA256 -LiteralPath "$env:APPDATA\MeetingCopilot\sessions.json").Hash
npm run --silent check:history-backup -- "D:\我的备份\sessions.json" --expect-sha256 $expected
```

工具只核对已读取并通过结构检查的副本，不打印路径、内容或哈希值。即使会话数量相同，改动换行或 UTF-8 BOM 也会得到不同哈希。若不匹配，保留两份文件并检查来源或重新复制，不要覆盖原件。没有可信原哈希时仍可用上面的普通检查，它只验证结构可读。

### 面试题库备份检查（源码版）

完全退出应用（包括托盘）后，将 `interview-library.sqlite` 复制到本地备份目录。用包含 `node:sqlite` 的 Node.js 22.13 或更新版本，在源码的 `app` 目录运行：

```powershell
node tools/check-library-backup.mjs "D:\我的备份\interview-library.sqlite"
```

工具在本地临时目录检查副本，结束后清理临时文件。只报告当前版本题库的结构、题目数和当前/历史答案记录数，不显示路径或内容，不修改原件、不启动 Electron、不恢复、不上传。合法空题库可通过；缺失文件、损坏文件、无法独立核验的日志格式、旧结构和找不到题目的历史答案均不会报通过。它不能证明副本是最新的，也不检查会话历史、配置或整个资料目录。请勿把运行中的数据库或其单独 WAL 文件当备份，不要公开带私人路径的命令行。

## 从源码运行

在 Windows x64 安装 Node.js 22、npm 和 Python 3.11。原生截图与鼠标辅助程序使用 Windows 的 .NET Framework 4.x C# 编译器。在仓库根目录运行：

```powershell
.\build.cmd
cd app
npm ci
npm run dev
```

在 `app` 目录验证并生成便携版：

```powershell
npm run verify
npm run test:python
npm run verify:patched
npx --no-install electron-builder --win portable --x64 --publish never
```

输出目录为 `app/release/`。发布流程依据根目录 `VERSION`，在 Windows 上构建并将便携版和 SHA-256 校验文件上传至 Release。[发布流程](.github/workflows/release.yml)

## 许可证

基于 JWM0203 的 MeetingCopilot，采用 Apache License 2.0。[上游与改动](app/UPSTREAM.md) · [许可证](LICENSE)
