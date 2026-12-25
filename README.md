# CB Switch

轻量、克制、稳健的 **CodeBuddy CLI 多账号目录隔离切换器 + 原生 Windows 托盘积分面板**。

如果你也经常需要在多个 CodeBuddy CLI 账号之间来回切换、看重积分余额和连签不断签，又不想装笨重的 Electron 套壳或让脚本后台抢刷令牌，CB Switch 就是为这个场景打磨的。

<p align="center">
  <img src="docs/preview-light.png" alt="CB Switch Tray (Light)" width="290" />
  &nbsp;&nbsp;
  <img src="docs/preview-dark.png" alt="CB Switch Tray (Dark)" width="290" />
</p>

## 终端菜单预览（`cbpick.cmd`）

除了极简托盘，终端菜单同样清爽顺手——一眼看完总积分池、今日签到进度、连签天数、健康状态，并内置一键诊断（`S`）与防撞号校验：

```text
CodeBuddy 账号管理    * 当前默认配置    总积分 422.5 · 今日已签 2/2（缓存）
1.     work      |  余额 280.50  |  ✓ 已签 · 连签 12 天
2.   * personal  |  余额 142.00  |  ✓ 已签 · 连签 30 天
A 添加    D 移出列表    R 恢复    L 登录    B 刷新余额    S 诊断/目录    Q 退出
输入编号切换，或输入字母 >
```

- **零重型依赖**：核心为单文件 Node.js (`buddy.cjs`) + Python 只读余额脚本 (`cb_balance.py`) + Windows 自带 `csc.exe` 编译的原生 WPF 托盘 (`cb_tray.exe`，约 100 KB，无 Electron / Tauri)。
- **硬边界、不碰令牌轮转**：只做本地 `USERPROFILE` / `CODEBUDDY_CONFIG_DIR` 隔离、防撞号校验与只读余额展示；**不代理 API、不接管/后台刷新 OAuth `refreshToken`、不修改官方 CLI 源码**。
- **可选联动开源自动签到**：支持对接 [88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin)（MIT License），仅通过外部调用其 `signin.py bind` 与读取其日志实现自动挂载、连签天数展示及掉线/低余额 Toast 告警。

## 核心能力

1. **多账号隔离切换（`cbpick.cmd` / `codebuddy.cmd`）**
   - 原子写入 `profiles.json`（Windows `EPERM/EACCES/EBUSY` 自动短退避重试）。
   - **硬防撞号**：检测跨 Profile 重复 `uid`、`boundUid` 不匹配、`.logged-out` 标记及本地过期，阻止误覆盖自动签到快照。
   - **零 stdout 污染**：直启 `codebuddy` 不向 stdout 输出额外状态行；切号与登录前检测残留 `codebuddy` 进程或外部冲突程序并提示使用无痕窗口登录。
   - **诊断视图（`S`）**：一键检查 `boundUid`、域名、刷新/过期时间、实时在线探活、冲突进程与最近日志。
2. **原生 WPF 纸感极简托盘（`cb_tray.exe`）**
   - 暖米白纸感 / 暖炭灰深色 + 陶土橙配色（自动跟随 Win11 浅/深色主题，状态点描边同步适配任务栏），优先使用 `Newsreader 14pt` + `Cascadia Mono`（缺省自动回退）。
   - 只展示 **图标 + 合计积分 + 账号名 + 剩余积分 + 健康小圆点 + 签到连签灰小字**，无冗余图表或 Token 统计。
   - 支持悬停 Tooltip 直看、点击行**乐观切换 + 串行写盘队列**（防狂点竞态）、托盘右键直切账号、点击失焦防抖、微浮起/左侧陶土指示条/追光柔光/数字滚动/shimmer 刷新动效，以及右键「开机自启」开关。
   - 启用 WPF 软件渲染并惰性创建弹窗、隐藏后清空动画时钟并回收工作集，避免加载 GPU 驱动，后台极低内存与 CPU 占用。
   - 平时只监听本地文件变化（`profiles.json` / `balance-cache.json` / `signin.log`），零高频网络轮询。
3. **零网络后台告警守卫（`cb_watch.pyw`）**
   - 无窗口读取 `signin.log` 与 `balance-cache.json`，在 `AUTH_REJECTED (401)`、低余额或过中午未签到时弹 Windows Toast（去重防刷屏）。

## 目录与构建

- 要求：Windows 10/11、Node.js >= 18、Python 3.10+、系统自带 .NET Framework 4.x (`csc.exe`)。
- 构建到 `.\bin`：

```powershell
.\build.ps1
```

- 将 `bin` 加入用户 `PATH` 且排在官方 CodeBuddy CLI 目录之前，即可让 `codebuddy` 默认走当前激活的 Profile；双击 `bin\cbpick.cmd` 打开终端菜单，运行 `bin\cb_tray.exe` 启动托盘。
- 路径默认自动探测同级 `..\CodeBuddy` 与 `..\workbuddy-auto-signin`，如需自定义，复制 `config.example.json` 为 `bin\config.json` 并填写对应路径（或设置环境变量 `CB_AUTO_SIGNIN_DIR`、`CB_CODEBUDDY_ENTRY`、`CB_PYTHON_EXE`、`CB_NODE_EXE`、`CB_BALANCE_ALERT_THRESHOLD`、`CB_SHOW_ACTIVITIES=1`）。

## 首次初始化 `profiles.json`

在项目根目录（`bin` 的上一级）创建 `profiles.json` 与对应子目录 `<id>\.codebuddy`：

```json
{
  "active": "acct1",
  "profiles": [
    { "id": "acct1", "name": "acct1" }
  ]
}
```

## 特别致谢

本项目能够把「多账号安全切换」和「签到守卫 / 余额查看」串联得如此顺畅，离不开优秀开源项目的基础能力：

- **[88lin/workbuddy-auto-signin](https://github.com/88lin/workbuddy-auto-signin)**（MIT License）—— 提供非常干净稳定的自动签到与余额查询底座。CB Switch **不会修改其源码，也不会接管其令牌刷新逻辑**，仅通过外部调用 `signin.py bind` 与只读解析日志实现联动挂载、连签展示及掉线/低余额提醒。如果你还没有自动签到，强烈建议先了解并支持该项目。

感谢所有分享克制、实用工具的开源作者！

## 许可

本项目以 [MIT License](LICENSE) 发布。使用前请遵守相应服务的用户协议；请勿提交任何包含 `profiles.json`、`config.json`、`*.info` 或日志的本地运行目录。
