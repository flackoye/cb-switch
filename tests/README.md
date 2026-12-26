# Windows 验证

在仓库根目录运行以下命令。测试使用模拟账号、子进程和隔离目录，不安装到当前用户环境。

```powershell
node --test tests/core.test.cjs
.\tests\smoke.ps1
.\build.ps1 -OutDir .\dist\bin
.\tests\install.ps1
```

`tests/install.ps1 -Online` 还会从 GitHub 下载并验证指定的上游版本，不执行下载的代码。任务注册、清理使用模拟对象。安装向导和真实 Windows 任务需另在干净虚拟机检查。

`src/buddy.cjs` 保持 CLI 入口，`profile-store.cjs` 管清单与恢复、`identity.cjs` 管身份判断、`status.cjs` 为终端与托盘生成同一份状态。`workbuddy.cjs` 负责联动，`signin-log.cjs` 负责日志与告警判定。扩展时在 `build.ps1` 的清单里同步加入新文件。

运行 `.\package.ps1` 可在全新的暂存目录生成同版本 EXE 与 ZIP。输出位于 `Output`，需要 Inno Setup 6。
