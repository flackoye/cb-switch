# -*- coding: utf-8 -*-
"""Run local watch or an explicitly enabled upstream action without a console."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys


def find_node(cfg):
    env_node = os.environ.get("CB_NODE_EXE")
    if env_node and Path(env_node).is_file():
        return env_node
    if cfg.get("nodeExe") and Path(cfg["nodeExe"]).is_file():
        return cfg["nodeExe"]
    return shutil.which("node") or "node"


def main():
    base = Path(__file__).resolve().parent
    config = base / 'config.json'
    if not config.exists():
        return 0
    cfg = json.loads(config.read_text(encoding='utf-8-sig'))
    if cfg.get('signinMode') != 'auto':
        return 0
    action = sys.argv[1] if len(sys.argv) > 1 else 'watch'
    if action in ('silent', 'silent-poll'):
        folder = os.environ.get('CB_AUTO_SIGNIN_DIR') or cfg.get('autoSigninDir')
        if not folder:
            return 1
        sync = subprocess.run([find_node(cfg), str(base / 'buddy.cjs'), 'sync-snapshots'],
                              stdin=subprocess.DEVNULL, timeout=120,
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if sync.returncode:
            return sync.returncode
        script = Path(folder).resolve() / 'signin.py'
        return subprocess.run([sys.executable, str(script), action], cwd=script.parent,
                              timeout=540, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)).returncode
    if action != 'watch':
        return 2
    script = base / 'buddy.cjs'
    cmd = [find_node(cfg), str(script), "watch"]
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
