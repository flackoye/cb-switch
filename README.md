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

## 已有 CodeBuddy 时

首次安装会检查当前 Windows 用户的官方登录文件、配置目录和相关环境变量。发现现有环境时，首个账号「本机」直接沿用原目录，原设置和历史留在原处，不复制登录文件到另一个账号。新增账号使用独立目录。已有 CB Switch 账号清单不会重新迁移。

无额外影响时自动继续。若涉及共享会话、命令优先级或登录快照，安装前会列出影响，拒绝或静默未确认时停止。退出或修复「本机」的登录也会影响官方 CLI。凭据失效仍需重新登录。配置仅存在于某个终端的环境变量中时，从其他终端启动可能不同。无法确认原账号或目录冲突时请先处理提示。

## 一键安装

### 方式一：单文件安装向导（推荐，双击全自动）
前往 [Releases](https://github.com/flackoye/cb-switch/releases/latest) 下载 **`CB-Switch-Setup-v1.4.3.exe`**，双击按向导勾选即可自动完成：
- 安装预编译 `cb_tray.exe` 与 CLI 脚本到 `%LOCALAPPDATA%\CBSwitch`（无需管理员权限）
- 初始化 `profiles.json`、配置用户 `PATH`、创建桌面/开始菜单快捷方式、开启托盘自启
- **新装默认勾选自动签到**，可在安装时取消。安装包内含 [88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin) 固定版本 `850f247`，验证 SHA-256，保留 MIT 许可证并配置定时签到与掉线告警

### 方式二：绿色版 `.zip` / 源码安装
- 绿色版：下载 `cb-switch-v1.4.3-win-x64.zip` → 解压 → 双击 `install.cmd`。首次安装默认开启签到，仅需切号可运行 `.\install.ps1 -SigninMode off`
- 源码版：
```powershell
git clone https://github.com/flackoye/cb-switch.git
cd cb-switch
.\install.ps1   # 新装默认开启签到，可加 -SigninMode off 关闭
```

> 依赖：Windows 10/11、官方 CodeBuddy CLI、Node.js ≥ 18（余额查询、自动签到与告警需要 Python 3.10+）；`cb_tray.exe` 基于系统自带 .NET Framework 4.x，无需额外装 SDK。
> 卸载：通过 Windows「应用和功能」或运行 `.\uninstall.ps1`（**不会删除**你的 `profiles.json` 和账号目录）。

## 首次接入 Orca

1. 退出旧托盘和 Orca，安装时勾选「让终端和 Orca 通过 CB Switch 启动 CodeBuddy」。换目录重装时可勾选「将已选的桌面快捷方式和开机自启指向新版」，接管已选的桌面和自启入口。旧目录中的账号不会复制或删除。
2. 打开新版终端，选中未登录账号按 Enter，或从账号管理添加账号、输入备注。在 CodeBuddy 输入框中输入 `/login` 并回车，完成授权后输入 `/exit` 返回。新账号验证通过后自动设为默认并刷新积分。
3. 新开终端运行 `where.exe codebuddy`，首项应为新目录下的 `bin\codebuddy.cmd`。若有其他全局 CLI 排在前面，请先解决路径冲突。完全重启 Orca，使用默认 CodeBuddy 命令新建对话。若配置过固定路径，请改为新入口。
4. 后续切号前先关闭旧 CodeBuddy 会话，切换后新建对话。旧进程仍使用原账号。项目绑定优先于默认账号。

## 登录与排查

- 请从「账号管理 → 登录修复」重新授权。官方 CLI 写入有效凭据后，CB Switch 会在窗口仍打开时核对身份并保存。每个登录窗口只处理一次授权，输入 `/exit` 返回菜单。扫错账号或授权前取消会保留原登录。直接在已运行的官方 CLI 中输入 `/login` 不经过这层保护。
- 「设置 → 健康检查」显示本安装记录的会话和终端入口。自动签到模式可选择「在线核验」，只查询所选账号的余额接口，无法验证已有 Orca 对话。
- 两套安装均从 v1.4.0 起勾选终端入口时，旧命令会把新请求转给最后登记的安装。旧版、固定指向官方 CLI 的路径和已运行的会话不受接管。
- 自动模式在强制刷新和定时签到前核对本地快照，按刷新时间优先保留较新凭据。只读和关闭模式不写签到快照。

## 更新

v1.3.2 起，托盘默认每 24 小时检查 GitHub 最新正式版。「设置 → 版本更新」可手动检查、关闭自动检查或忽略版本。安装版点击托盘底部更新提示后下载 EXE，核对 GitHub 提供的 SHA-256，备份程序和配置到安装目录的 `backup-*`，退出托盘并原地安装。失败时尝试恢复旧程序。备份含本地配置，请勿分享。校验依赖 GitHub 发布账号和 HTTPS，未提供独立代码签名。ZIP 版点击提示打开发行页手动升级。

## 核心特性

- **安全隔离切号**：原子写盘 + 硬防撞号（重复 `uid` / `boundUid` 校验）+ 分层健康检查 + 直启 `codebuddy` 零 stdout 污染。
- **极简纸感托盘**：浅/深色自动跟随 Win11、切换确认后更新当前账号、右键直切与自启开关；强制软件渲染，**不加载 GPU 驱动**，闲置极低内存。
- **可选签到告警**：`watch` 操作只读取本地日志和余额缓存，掉线（401）/ 低余额 / 漏签弹 Windows Toast。

## 终端操作

点击托盘里的「终端」或运行 `cbpick`。用 ↑↓ 选择，Enter 确认，Tab 换区。Esc 返回，在账号页按 Esc 退出。普通字母仅在输入框内生效。

- **账号**　✓ 标记默认账号。选中其他账号按 Enter 即可切换，已有会话保持原账号。
- **账号身份保护**　新账号首次登录成功后在本机记住账号标识。旧账号若缺少记录，请在账号页选择「确认账号身份」，逐一核对后确认。取消不会修改账号。改名、切号和刷新不会覆盖已有绑定。若主动更换身份，请通过「登录修复」核对后确认变更。
- **账号页下方**　可刷新余额、打开账号管理或用默认账号启动 CodeBuddy。改名、排序、登录修复、添加、隐藏和恢复都在账号管理中。
- **设置**　用 ↑↓ 选中自动签到、主题、刷新间隔、低余额提醒或本地通知，←→ 直接切换选项，Enter 保存。移开、Tab 或 Esc 会放弃尚未保存的更改。
- **设置 → 健康检查**　按账号检查本地身份、撞号、登出与过期标记，以及已有签到和余额记录中的认证拒绝。↑↓ 浏览，Enter 查看该账号详情，不切换默认账号。检查本身不会发起在线验证或同步凭据。文件更新时间不能证明发生过重连，也无法确定写入来源。
- **设置 → 项目绑定**　例如让工作目录自动使用 work，个人目录自动使用 personal。只使用全局默认账号时可以跳过。

从绑定目录或其子目录启动 `codebuddy` 时使用对应账号。嵌套项目优先匹配最近的目录。映射保存在本机 `profiles.json`，全局默认账号保持原样。若绑定账号已隐藏，启动会提示解除或修改绑定。已有会话保持原身份。

主题默认跟随系统。自动刷新只在自动联动模式打开托盘时检查，默认间隔 5 分钟。通知开关控制本工具的签到与余额提醒。签到模式只控制已有联动，初次安装签到组件与注册任务仍使用安装向导。

## 自动签到

首次安装默认开启，可在安装向导取消勾选。需要 Python 3.10+（含 pythonw）和网络。成功配置后，请先通过 CB Switch 登录账号。组件使用本地登录凭据快照执行在线查询，在 Windows 用户登录状态下每日 00:05 签到，并注册定期轮询和本地告警任务。配置成功不代表当天已经签到。

升级保留原选择。缺少依赖、组件校验失败或同名任务冲突时，切号仍可用。按安装提示排查后，重新运行向导并选择安装或修复自动签到。独立安装的同名任务不会被覆盖。

自定义目录请在 `bin/config.json` 中保留已有配置，设置 `autoSigninDir` 为上游绝对路径。可选的 `signinMode` 有三档。

| 模式 | 行为 |
|---|---|
| `off` | 关闭签到，不同步快照。主动刷新或登录成功后，使用内置组件查询可见账号的积分 |
| `read` | 只读已有清单、签到日志和余额缓存，无绑定、网络刷新或定时任务执行 |
| `auto` | 允许同步签到快照、在线查询余额和计划任务 |

在已有的 `bin/config.json` 中修改 `signinMode` 即可切换模式。需要同时调整计划任务时，在安装目录运行 `.\install.ps1 -SigninMode read -NoPath -NoAutostart -NoShortcut -NoLaunch`，可将 `read` 换为 `off` 或 `auto`。旧清单未配置模式时保持关闭。设置变更后重启托盘和终端。独立安装的上游任务仍由原工具管理，CB Switch 会保留它们。

切号只影响新启动的 CLI。账号清单更新时保留上一版 `profiles.json.bak`，如有损坏请先关闭相关进程，保留损坏文件再从备份恢复。请勿同时运行两个版本管理同一个账号目录。

## 特别致谢

感谢 **[88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin)**（MIT License）提供稳定的自动签到与余额查询底座。内置源码和 MIT 许可证位于 `vendor/workbuddy`，保留原始文件。安装界面使用 [Inno Setup 简体中文翻译](https://github.com/jrsoftware/issrc/blob/is-6_7_3/Files/Languages/Unofficial/ChineseSimplified.isl)；推荐有需要的朋友一并支持该项目。

## 许可

[MIT License](LICENSE) · 请勿提交任何含 `profiles.json`、`config.json`、`*.info` 或日志的本地运行目录。

## 本地诊断

在安装目录运行 `node bin/buddy.cjs doctor` 检查官方入口。找不到时请在 `bin/config.json` 指定 `codebuddyEntry` 为官方 Node 入口脚本的绝对路径，再运行安装程序。发现撞号或身份不符时，在账号页打开「账号管理 → 登录修复」并选择目标账号，修复不会切换默认账号。
