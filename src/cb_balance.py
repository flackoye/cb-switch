# -*- coding: utf-8 -*-
"""CB Switch 余额与凭据健康检查脚本（只读，不修改任何凭据或账号清单）。

默认检查 workbuddy-auto-signin 注册表中的所有账号；
也支持 `--probe-file <path>` 对单个本地凭据文件做只读在线探测。
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
import json
import math
import os
import sys
import time

def _resolve_signin_dir():
    env_dir = os.environ.get("CB_AUTO_SIGNIN_DIR")
    if env_dir:
        return env_dir
    cfg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
    try:
        with open(cfg_path, "r", encoding="utf-8-sig") as f:
            cfg = json.load(f)
        if cfg.get("autoSigninDir"):
            return cfg["autoSigninDir"]
    except Exception:
        pass
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(os.path.dirname(root), "workbuddy-auto-signin")


SIGNIN_DIR = _resolve_signin_dir()
BALANCE_ENDPOINT_PATH = "/billing/meter/get-user-resource-summary"


def _ensure_utf8_stdout():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass


def _import_signin(directory=SIGNIN_DIR):
    if not os.path.isfile(os.path.join(directory, "signin.py")):
        raise FileNotFoundError("Configured signin.py is missing")
    if directory not in sys.path:
        sys.path.insert(0, directory)
    import signin
    return signin


def _format_expiry(value):
    try:
        stamp = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(stamp) or stamp <= 0:
        return None
    if stamp <= time.time() * 1000.0:
        try:
            return datetime.fromtimestamp(stamp / 1000.0).strftime("%Y-%m-%d %H:%M")
        except (OverflowError, OSError, ValueError):
            return "unknown"
    return None


def _format_credit(signin, raw_total):
    fn = getattr(signin, "_format_credit_balance", None)
    if callable(fn):
        return fn(raw_total)
    try:
        val = float(raw_total)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(val) or val < 0:
        return None
    return int(round(val)) if abs(val - round(val)) < 1e-6 else round(val, 2)


def _api_ok(signin, code, body):
    fn = getattr(signin, "_api_success", None)
    if callable(fn):
        return bool(fn(code, body))
    if not isinstance(body, dict):
        return False
    bcode = body.get("code")
    return bcode in (None, 0, "0") and body.get("error") in (None, "")


def _dig(signin, obj, key):
    fn = getattr(signin, "dig", None)
    if callable(fn):
        return fn(obj, key)
    if isinstance(obj, dict):
        if key in obj:
            return obj[key]
        for v in obj.values():
            found = _dig(signin, v, key)
            if found is not None:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = _dig(signin, item, key)
            if found is not None:
                return found
    return None


def _prepare_target(signin, name, uid, cred_path):
    row = {"name": name or "", "uid": uid or ""}
    if not cred_path or not os.path.isfile(cred_path):
        row.update(ok=False, status="missing", error="快照文件不存在")
        return row, None
    try:
        session = signin.load_session(cred_path)
        validate = getattr(signin, "_validate_session", None)
        if callable(validate):
            validate(session)
        actual_uid = (session.get("account") or {}).get("uid") or ""
        if not actual_uid:
            row.update(ok=False, status="error", error="凭据缺少 uid")
            return row, None
        if uid and actual_uid != uid:
            row.update(ok=False, status="mismatch", error="快照与账号 uid 不匹配")
            return row, None
        if not row["uid"]:
            row["uid"] = actual_uid
        exp_fn = getattr(signin, "_session_expired", None)
        expired = exp_fn(session) if callable(exp_fn) else _format_expiry((session.get("auth") or {}).get("expiresAt"))
        if expired:
            row.update(ok=False, status="expired", error="本地凭据已过期 %s" % expired)
            return row, None
        resolved = signin.resolve_session(session)
        headers = signin.build_headers(resolved)
        endpoint = signin.session_endpoint(resolved)
        return row, (endpoint + BALANCE_ENDPOINT_PATH, headers)
    except Exception as exc:
        row.update(ok=False, status="error", error="%s: %s" % (type(exc).__name__, str(exc)[:80]))
        return row, None


def _query_one(signin, row, url, headers):
    try:
        code, body = signin.post(url, headers, {})
        if code == 401:
            row.update(ok=False, status="auth_rejected", http=401, error="凭据已失效/被吊销(HTTP 401)")
        elif code == 403:
            row.update(ok=False, status="forbidden", http=403, error="权限被拒(HTTP 403)")
        elif isinstance(code, int) and code < 0:
            msg = "网络异常/超时"
            if isinstance(body, dict) and body.get("error"):
                msg = str(body["error"])[:60]
            row.update(ok=False, status="network", http=code, error=msg)
        elif 200 <= code < 300 and _api_ok(signin, code, body):
            remaining = _format_credit(signin, _dig(signin, body, "TotalCredits"))
            if remaining is None:
                row.update(ok=False, status="error", http=code, error="响应缺少余额字段")
            else:
                row.update(ok=True, status="ok", http=code, remaining=remaining)
        else:
            row.update(ok=False, status="error", http=code, error="查询失败(HTTP %s)" % code)
    except Exception as exc:
        row.update(ok=False, status="network", error="%s: %s" % (type(exc).__name__, str(exc)[:80]))
    return row


def main():
    _ensure_utf8_stdout()
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--probe-file", dest="probe_file", default=None)
    parser.add_argument("--profiles", action="store_true")
    args = parser.parse_args()

    try:
        # Direct refresh uses only the packaged helper, never a nearby installation.
        signin = _import_signin(os.path.join(os.path.dirname(__file__), "workbuddy")) if args.profiles else _import_signin()
    except Exception as exc:
        print(json.dumps({
            "accounts": [],
            "registry_ok": False,
            "error": "signin import failed: %s: %s" % (type(exc).__name__, str(exc)[:100]),
        }, ensure_ascii=False))
        return

    start_budget = getattr(signin, "_start_budget", None)

    if args.probe_file:
        if callable(start_budget):
            start_budget("status", 1)
        row, req = _prepare_target(signin, "", "", args.probe_file)
        if req is not None:
            row = _query_one(signin, row, req[0], req[1])
        print(json.dumps({"accounts": [row], "registry_ok": False, "probe": True}, ensure_ascii=False))
        return

    try:
        if args.profiles:
            entries = json.load(sys.stdin.buffer)
        else:
            entries = list(signin.load_registry().get("accounts") or [])
    except Exception as exc:
        print(json.dumps({
            "accounts": [],
            "registry_ok": False,
            "error": "%s: %s" % (type(exc).__name__, str(exc)[:100]),
        }, ensure_ascii=False))
        return

    if callable(start_budget):
        start_budget("status", max(1, len(entries)))

    # 串行读取并解密本地凭据（避免对 signin 内部状态产生多线程竞争），仅并发执行 HTTP POST
    results = [None] * len(entries)
    pending = []
    for idx, entry in enumerate(entries):
        try:
            cred = entry["path"] if args.profiles else signin.credential_path(entry)
        except Exception as exc:
            results[idx] = {
                "name": entry.get("name", ""),
                "uid": entry.get("uid", ""),
                "ok": False,
                "status": "error",
                "error": "%s: %s" % (type(exc).__name__, str(exc)[:80]),
            }
            continue
        row, req = _prepare_target(signin, entry.get("name", ""), entry.get("uid", ""), cred)
        if req is None:
            results[idx] = row
        else:
            pending.append((idx, row, req))

    if len(pending) == 1:
        idx, row, req = pending[0]
        results[idx] = _query_one(signin, row, req[0], req[1])
    elif len(pending) > 1:
        with ThreadPoolExecutor(max_workers=min(4, len(pending))) as pool:
            futs = {
                pool.submit(_query_one, signin, row, req[0], req[1]): idx
                for idx, row, req in pending
            }
            for fut in as_completed(futs):
                results[futs[fut]] = fut.result()

    print(json.dumps({"accounts": results, "registry_ok": True}, ensure_ascii=False))


if __name__ == "__main__":
    main()
