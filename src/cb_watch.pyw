# -*- coding: utf-8 -*-
"""无窗口调用 `node buddy.cjs watch`：纯本地读取 signin.log 与缓存做异常/低余额告警，零额外网络请求。"""
import json
import os
from pathlib import Path
import shutil
import subprocess


def find_node():
    env_node = os.environ.get("CB_NODE_EXE")
    if env_node and Path(env_node).is_file():
        return env_node
    cfg_path = Path(__file__).with_name("config.json")
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        if cfg.get("nodeExe") and Path(cfg["nodeExe"]).is_file():
            return cfg["nodeExe"]
    except Exception:
        pass
    return shutil.which("node") or "node"


def main():
    script = Path(__file__).with_name("buddy.cjs")
    cmd = [find_node(), str(script), "watch"]
    return subprocess.run(
        cmd,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=30,
    ).returncode


if __name__ == "__main__":
    raise SystemExit(main())
