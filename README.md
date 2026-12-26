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
前往 [Releases](https://github.com/flackoye/cb-switch/releases/latest) 下载 **`CB-Switch-Setup-v1.1.1.exe`**，双击按向导勾选即可自动完成：
- 安装预编译 `cb_tray.exe` 与 CLI 脚本到 `%LOCALAPPDATA%\CBSwitch`（无需管理员权限）
- 初始化 `profiles.json`、配置用户 `PATH`、创建桌面/开始菜单快捷方式、开启托盘自启
- **可选一键联动**：勾选后自动从 [88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin) 官方 GitHub 拉取最新版（保留 MIT 许可证）并配置定时签到 + 掉线告警

### 方式二：绿色版 `.zip` / 源码安装
- 绿色版：下载 `cb-switch-v1.1.1-win-x64.zip` → 解压 → 双击 `install.cmd`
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
- **可选签到告警**：`cb_watch.pyw` 零网络读取本地日志，掉线（401）/ 低余额 / 漏签弹 Windows Toast。

## 联动自动签到（可选）

使用 `Setup.exe` 安装时勾选自动签到即**自动完成配置，无需手动改文件**。仅当你已将 `workbuddy-auto-signin` 放在其他自定义目录时，才需复制 `config.example.json` 为 `bin\config.json`（或设环境变量）指定路径，同时设置 `signinMode` 为 `auto`。默认关闭联动，不会自动调用相邻目录中的脚本。

## 特别致谢

感谢 **[88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin)**（MIT License）提供稳定的自动签到与余额查询底座。CB Switch 仅通过外部调用与只读日志联动，不修改其源码，也不接管令牌刷新；推荐有需要的朋友一并支持该项目。

## 许可

[MIT License](LICENSE) · 请勿提交任何含 `profiles.json`、`config.json`、`*.info` 或日志的本地运行目录。

## 本地诊断

在安装目录运行 `node bin/buddy.cjs doctor` 检查官方入口。找不到时请在 `bin/config.json` 指定 `codebuddyEntry` 为官方 Node 入口脚本的绝对路径，再运行安装程序。发现撞号或身份不符时，在终端按 L 选择要修复的账号，修复不会切换默认账号。
