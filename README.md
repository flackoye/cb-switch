# CB Switch

**轻量、克制的 CodeBuddy CLI 多账号切换器 + 原生 Windows 托盘面板。**
零 Electron / Tauri，托盘仅 **~100 KB**；不代理 API、不接管令牌轮转、不改官方 CLI 源码。

<p align="center">
  <img src="docs/preview-light.png" alt="CB Switch Tray (Light)" width="260" />
  &nbsp;&nbsp;
  <img src="docs/preview-dark.png" alt="CB Switch Tray (Dark)" width="260" />
</p>
<p align="center">
  <img src="docs/preview-cli.png" alt="CB Switch CLI" width="540" />
</p>

## 适合谁

- 手头有多个 **CodeBuddy CLI** 账号，额度用完需要频繁切号
- 常搭配 **Orca** 等工具使用，怕切号报 `401` 或误撞号覆盖登录态
- 只想看**剩余积分 + 签到状态**，讨厌笨重的客户端和冗余图表
- 配合 [workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin) 自动签到，怕掉线漏签

## 一键安装

### 方式一：单文件安装向导（推荐，双击全自动）
前往 [Releases](https://github.com/flackoye/cb-switch/releases/latest) 下载 **`CB-Switch-Setup-v1.3.0.exe`**，双击按向导勾选即可自动完成：
- 安装预编译 `cb_tray.exe` 与 CLI 脚本到 `%LOCALAPPDATA%\CBSwitch`（无需管理员权限）
- 初始化 `profiles.json`、配置用户 `PATH`、创建桌面/开始菜单快捷方式、开启托盘自启
- **可选一键联动**：勾选后自动从 [88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin) 官方 GitHub 下载固定版本 `850f247`，验证 SHA-256，保留 MIT 许可证并配置定时签到与掉线告警

### 方式二：绿色版 `.zip` / 源码安装
- 绿色版：下载 `cb-switch-v1.3.0-win-x64.zip` → 解压 → 双击 `install.cmd`
- 源码版：
```powershell
git clone https://github.com/flackoye/cb-switch.git
cd cb-switch
.\install.ps1 -InstallAutoSignin   # 不需要自动签到则去掉该参数
```

> 依赖：Windows 10/11、官方 CodeBuddy CLI、Node.js ≥ 18（余额查询、自动签到与告警需要 Python 3.10+）；`cb_tray.exe` 基于系统自带 .NET Framework 4.x，无需额外装 SDK。
> 卸载：通过 Windows「应用和功能」或运行 `.\uninstall.ps1`（**不会删除**你的 `profiles.json` 和账号目录）。

## 核心特性

- **安全隔离切号**：原子写盘 + 硬防撞号（重复 `uid` / `boundUid` 校验）+ `S` 一键诊断 + 直启 `codebuddy` 零 stdout 污染。
- **极简纸感托盘**：浅/深色自动跟随 Win11、切换确认后更新当前账号、右键直切与自启开关；强制软件渲染，**不加载 GPU 驱动**，闲置极低内存。
- **可选签到告警**：`watch` 操作只读取本地日志和余额缓存，掉线（401）/ 低余额 / 漏签弹 Windows Toast。

## 终端快捷键

点击托盘里的「终端」或运行 `cbpick`。用 ↑↓ 移动光标 ❯，✓ 表示当前默认账号。按 Enter 切换，再选择是否启动 CodeBuddy。按 Tab / Shift+Tab 在账号、项目、设置和诊断之间切换，Esc 返回，Q 退出。

| 按键 | 功能 |
|---|---|
| → 或空格 | 打开账号操作，支持 A 添加、D 隐藏、R 恢复、L 登录修复 |
| B / S | 刷新余额 / 打开诊断 |
| N | 改本地备注，保留原目录、签到名与身份。右键托盘卡片也可直接改名 |
| M | 将账号移到指定位置，终端和托盘同步排序 |
| P | 新建绑定，或选中已有项目按 Enter 更换账号、解除绑定 |
| K | 用 ←→ 预览选项，Enter 保存，或直接按 Enter 展开选项列表。移到其他行或退出会取消未保存的修改 |

从绑定目录或其子目录启动 `codebuddy` 时使用对应账号。嵌套项目优先匹配最近的目录。映射保存在本机 `profiles.json`，全局默认账号保持原样。若绑定账号已隐藏，启动会提示解除或修改绑定。已有会话保持原身份。

主题默认跟随系统。自动刷新只在自动联动模式打开托盘时检查，默认间隔 5 分钟。通知开关控制本工具的签到与余额提醒。签到模式只控制已有联动，初次安装签到组件与注册任务仍使用安装向导。

## 联动自动签到（可选）

安装向导默认关闭联动。勾选后自动安装并启用签到。自定义目录请在 `bin/config.json` 中保留已有配置，设置 `autoSigninDir` 为上游绝对路径。可选的 `signinMode` 有三档。

| 模式 | 行为 |
|---|---|
| `off` | 仅本地切号，忽略相邻的签到组件 |
| `read` | 只读已有清单、签到日志和余额缓存，无绑定、网络刷新或定时任务执行 |
| `auto` | 允许同步签到快照、在线查询余额和计划任务 |

在已有的 `bin/config.json` 中修改 `signinMode` 即可切换模式。需要同时调整计划任务时，在安装目录运行 `.\install.ps1 -SigninMode read -NoPath -NoAutostart -NoShortcut -NoLaunch`，可将 `read` 换为 `off` 或 `auto`。升级旧版时请明确选择，未配置模式的旧清单默认关闭联动。设置变更后重启托盘和终端。独立安装的上游任务仍由原工具管理，CB Switch 会保留它们。

切号只影响新启动的 CLI。账号清单更新时保留上一版 `profiles.json.bak`，如有损坏请先关闭相关进程，保留损坏文件再从备份恢复。请勿同时运行两个版本管理同一个账号目录。

## 特别致谢

感谢 **[88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin)**（MIT License）提供稳定的自动签到与余额查询底座。CB Switch 仅通过外部调用与只读日志联动，不修改其源码，也不接管令牌刷新；推荐有需要的朋友一并支持该项目。

## 许可

[MIT License](LICENSE) · 请勿提交任何含 `profiles.json`、`config.json`、`*.info` 或日志的本地运行目录。

## 本地诊断

在安装目录运行 `node bin/buddy.cjs doctor` 检查官方入口。找不到时请在 `bin/config.json` 指定 `codebuddyEntry` 为官方 Node 入口脚本的绝对路径，再运行安装程序。发现撞号或身份不符时，在终端选中要修复的账号后按 L，修复不会切换默认账号。
