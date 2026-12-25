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

> **不做**：API 代理/号池、自动后台刷新 `refreshToken`、Token 消耗图表、非 Windows 平台。

## 一键安装

### 方式一：下载安装包（推荐，免编译）
前往 [Releases](https://github.com/flackoye/cb-switch/releases/latest) 下载 `cb-switch-v1.0.0-win-x64.zip` → 解压 → **双击 `install.cmd`**，自动完成：
- 初始化 `profiles.json` 与默认隔离目录
- 将 `bin\` 加入用户 `PATH`（排在官方 CLI 前）
- 生成桌面快捷方式 `CB Switch`
- 开启托盘开机自启并立即启动

### 方式二：源码一键部署
```powershell
git clone https://github.com/flackoye/cb-switch.git
cd cb-switch
.\install.ps1
```

> 依赖：Windows 10/11、Node.js ≥ 18（余额查询与告警可选 Python 3.10+）；`cb_tray.exe` 基于系统自带 .NET Framework 4.x，无需额外装 SDK。  
> 卸载入口：`.\uninstall.ps1`（只移除快捷方式、PATH 和自启，**不删账号数据**）。

## 核心特性

- **安全隔离切号**：原子写盘 + 硬防撞号（重复 `uid` / `boundUid` 校验）+ `S` 一键诊断 + 直启 `codebuddy` 零 stdout 污染。
- **极简纸感托盘**：浅/深色自动跟随 Win11、乐观切换串行队列、右键直切与自启开关；强制软件渲染，**不加载 GPU 驱动**，闲置极低内存。
- **可选签到告警**：`cb_watch.pyw` 零网络读取本地日志，掉线（401）/ 低余额 / 漏签弹 Windows Toast。

## 联动自动签到（可选）

默认自动探测同级目录 `..\workbuddy-auto-signin`；自定义路径请复制 `config.example.json` 为 `bin\config.json`（或设环境变量 `CB_AUTO_SIGNIN_DIR`、`CB_NODE_EXE`、`CB_PYTHON_EXE` 等）。

## 特别致谢

感谢 **[88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin)**（MIT License）提供稳定的自动签到与余额查询底座。CB Switch 仅通过外部调用与只读日志联动，不修改其源码，也不接管令牌刷新；推荐有需要的朋友一并支持该项目。

## 许可

[MIT License](LICENSE) · 请勿提交任何含 `profiles.json`、`config.json`、`*.info` 或日志的本地运行目录。
