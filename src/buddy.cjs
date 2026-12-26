'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const readline = require('node:readline');

const PROFILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const RESERVED_PROFILE_IDS = new Set(['bin', 'workspace', 'backups']);
// 与 workbuddy-auto-signin/signin.py 的 ACCOUNT_NAME_RE 保持完全一致
const ACCOUNT_NAME_RE = /^[0-9A-Za-z\u4e00-\u9fff][0-9A-Za-z\u4e00-\u9fff._-]{0,31}$/;
const RESERVED_ACCOUNT_NAMES = new Set(['current', 'client']);
const AUTH_RELATIVE = ['AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info'];
const BALANCE_CACHE_TTL_MS = 30_000;
const LOG_MAX_BYTES = 256 * 1024;
const MTIME_EPSILON_MS = 1500;
const AUTH_TOKEN_ENV_KEYS = ['CODEBUDDY_AUTH_TOKEN', 'CODEBUDDY_API_KEY', 'WORKBUDDY_AUTH_TOKEN', 'WORKBUDDY_API_KEY'];

function readJsonSafe(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); } catch { return null; }
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
}

function uidHint(uid) {
  return uid ? `${String(uid).slice(0, 8)}…` : '-';
}

function formatLocalTime(ms) {
  const d = new Date(ms || Date.now());
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatLocalDate(ms) {
  return formatLocalTime(ms).slice(0, 10);
}

function parseLogTimestampMs(tsStr) {
  const m = String(tsStr || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return 0;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
}

function parseSigninLogText(text, todayDate) {
  const today = todayDate || formatLocalDate(Date.now());
  const byAccount = {};
  const lines = String(text || '').split(/\r?\n/);

  const applyRecord = (ts, tsMs, date, rec, parentNeedsAttention) => {
    if (!rec || typeof rec !== 'object') return;
    const rawName = String(rec.account || '').trim();
    if (!rawName) return;
    const key = rawName.toLowerCase();
    const prev = byAccount[key];
    if (prev && prev.tsMs > tsMs) return;

    const result = String(rec.result || '').toUpperCase();
    const report = String(rec.report || '');
    const code = rec.code;
    const streakMatch = report.match(/连续\s*(\d+)\s*天/);
    const totalMatch = report.match(/累计\s*(\d+)\s*积分/);
    const creditsRaw = rec.remaining_credits;
    const hasCredits = creditsRaw !== undefined && creditsRaw !== null && Number.isFinite(Number(creditsRaw));
    const isOkResult = result === 'CLAIMED' || result === 'ALREADY';
    const isErrorResult = ['AUTH_REJECTED', 'FORBIDDEN', 'ERROR', 'NO_AUTH', 'FAILED', 'TIMEOUT'].includes(result);
    const needsAttention = Boolean(
      rec.needs_attention === true ||
      (parentNeedsAttention && !isOkResult) ||
      isErrorResult ||
      (code !== undefined && Number(code) !== 0 && !isOkResult)
    );
    const pending = Array.isArray(rec.pending_activities)
      ? rec.pending_activities.filter(x => x && x.title).map(x => ({
          source: String(x.source || ''),
          task_code: String(x.task_code || ''),
          title: String(x.title || ''),
          reward_credit: Number(x.reward_credit) || 0,
        }))
      : [];

    byAccount[key] = {
      name: rawName,
      ts,
      tsMs,
      date,
      result,
      http: rec.http || null,
      code: code !== undefined ? code : (needsAttention ? 1 : 0),
      report,
      streakDays: streakMatch ? Number(streakMatch[1]) : (prev ? prev.streakDays : null),
      totalEarned: totalMatch ? Number(totalMatch[1]) : (prev ? prev.totalEarned : null),
      todaySigned: Boolean((date === today && isOkResult) || (prev && prev.todaySigned && prev.date === today)),
      remainingCredits: hasCredits ? Number(creditsRaw) : null,
      creditsTsMs: hasCredits ? tsMs : 0,
      pendingActivities: pending.length ? pending : (date === today && prev && prev.date === today ? prev.pendingActivities : pending),
      needsAttention,
    };
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]\s*(\{.*\})$/);
    if (!m) continue;
    const ts = m[1];
    const tsMs = parseLogTimestampMs(ts);
    const date = ts.slice(0, 10);
    let obj;
    try { obj = JSON.parse(m[2]); } catch { continue; }
    if (obj && Array.isArray(obj.accounts)) {
      for (const sub of obj.accounts) applyRecord(ts, tsMs, date, sub, false);
    } else {
      applyRecord(ts, tsMs, date, obj, obj && obj.needs_attention === true);
    }
  }
  return byAccount;
}

function aggregatePendingActivities(signinByAcct, allowedAccountNames) {
  const allowed = allowedAccountNames
    ? new Set(allowedAccountNames.map(n => String(n || '').toLowerCase()).filter(Boolean))
    : null;
  const map = new Map();
  let maxPerAccount = 0;

  for (const [key, entry] of Object.entries(signinByAcct || {})) {
    if (allowed && !allowed.has(key)) continue;
    if (!entry || !Array.isArray(entry.pendingActivities) || !entry.pendingActivities.length) continue;
    let sum = 0;
    for (const act of entry.pendingActivities) {
      sum += act.reward_credit || 0;
      const actKey = `${act.source}|${act.task_code}|${act.title}`;
      let agg = map.get(actKey);
      if (!agg) {
        agg = { title: act.title, reward: act.reward_credit || 0, accounts: [] };
        map.set(actKey, agg);
      }
      if (!agg.accounts.includes(entry.name)) agg.accounts.push(entry.name);
    }
    if (sum > maxPerAccount) maxPerAccount = sum;
  }

  return {
    items: [...map.values()],
    maxPerAccount,
  };
}

function evaluateWatchAlerts(prevWatch, signinByAcct, balanceCache, regAccounts, nowMs) {
  const isFirstRun = !prevWatch || !Number(prevWatch.lastScanMs);
  const lastScanMs = prevWatch && Number(prevWatch.lastScanMs) ? Number(prevWatch.lastScanMs) : 0;
  const prevAccounts = (prevWatch && prevWatch.accounts && typeof prevWatch.accounts === 'object') ? prevWatch.accounts : {};
  const today = formatLocalDate(nowMs);
  const nowHour = new Date(nowMs).getHours();
  const nextAccounts = Object.assign({}, prevAccounts);
  const toasts = [];
  const mergedBalances = [];

  const acctKeys = new Set([
    ...Object.keys(signinByAcct || {}),
    ...(Array.isArray(regAccounts) ? regAccounts.map(a => String(a.name || '').toLowerCase()).filter(Boolean) : []),
  ]);

  const cacheList = (balanceCache && Array.isArray(balanceCache.accounts)) ? balanceCache.accounts : [];
  const cacheTs = (balanceCache && Number(balanceCache.ts)) ? Number(balanceCache.ts) : 0;

  for (const key of acctKeys) {
    const entry = signinByAcct && signinByAcct[key];
    const prev = prevAccounts[key] || {};
    const next = Object.assign({}, prev);
    const displayName = (entry && entry.name) ||
      ((regAccounts || []).find(a => String(a.name || '').toLowerCase() === key) || {}).name ||
      key;

    if (entry && entry.needsAttention) {
      const alertKey = `${entry.ts}|${entry.result}`;
      // 首次初始化时只对当天的异常报警，避免给昨晚已恢复的历史 401 误弹窗
      const isFresh = isFirstRun ? (entry.date === today) : (entry.tsMs > lastScanMs || entry.date === today);
      if (isFresh && prev.lastAlertKey !== alertKey) {
        const reason = entry.http ? `${entry.result} / HTTP ${entry.http}` : entry.result;
        const hhmm = entry.ts.slice(11, 16);
        toasts.push({
          title: 'CB Switch 签到/登录告警',
          message: `账号「${displayName}」在 ${hhmm} 异常（${reason}），请尽快打开 CB Switch 诊断或重新 /login，以免断签。`,
        });
      }
      next.lastAlertKey = alertKey;
    } else if (entry && !entry.needsAttention && entry.todaySigned) {
      next.lastMissedDate = '';
    }

    // 若过中午 12 点仍无今日成功签到记录（且今天未因错误或漏签弹过），轻量提醒一次
    const isBound = (regAccounts || []).some(a => String(a.name || '').toLowerCase() === key);
    if (isBound && nowHour >= 12 && (!entry || !entry.todaySigned)) {
      const alreadyFailedToday = entry && entry.date === today && entry.needsAttention;
      if (!alreadyFailedToday && prev.lastMissedDate !== today) {
        const hhmm = formatLocalTime(nowMs).slice(11, 16);
        toasts.push({
          title: 'CB Switch 签到提醒',
          message: `截至 ${hhmm}，账号「${displayName}」今日尚无签到成功记录，建议打开 CB Switch 按 S 查看最近签到。`,
        });
        next.lastMissedDate = today;
      }
    }

    nextAccounts[key] = next;

    // 合并最新余额来源（取 signin.log 与 balance-cache.json 中较新的那一份，零额外请求）
    const cachedBal = cacheList.find(b => b && String(b.name || '').toLowerCase() === key && b.ok && b.remaining !== undefined && b.remaining !== null);
    const hasLogBal = entry && entry.remainingCredits !== null && entry.creditsTsMs > 0;
    if (hasLogBal && (!cachedBal || entry.creditsTsMs >= cacheTs)) {
      mergedBalances.push({ name: displayName, ok: true, remaining: entry.remainingCredits });
    } else if (cachedBal) {
      mergedBalances.push({ name: cachedBal.name, ok: true, remaining: Number(cachedBal.remaining) });
    }
  }

  return {
    nextWatch: { lastScanMs: nowMs, accounts: nextAccounts },
    toasts,
    mergedBalances,
  };
}

function makeColors(enabled) {
  if (!enabled) {
    const id = s => String(s);
    return { red: id, yellow: id, green: id, cyan: id, dim: id, bold: id };
  }
  const wrap = code => s => `\x1b[${code}m${s}\x1b[0m`;
  return {
    red: wrap('31'),
    yellow: wrap('33'),
    green: wrap('32'),
    cyan: wrap('36'),
    dim: wrap('2'),
    bold: wrap('1'),
  };
}

function validateProfileId(id, rootDir) {
  if (typeof id !== 'string' || !PROFILE_ID_RE.test(id) || id === '.' || id === '..') return false;
  if (RESERVED_PROFILE_IDS.has(id.toLowerCase())) return false;
  if (rootDir) {
    const rootResolved = path.resolve(rootDir);
    const targetResolved = path.resolve(rootResolved, id);
    if (path.dirname(targetResolved).toLowerCase() !== rootResolved.toLowerCase()) return false;
  }
  return true;
}

function validateProfileName(name, existingProfiles) {
  const trimmed = String(name ?? '').trim();
  if (!ACCOUNT_NAME_RE.test(trimmed)) {
    return {
      ok: false,
      error: '备注无效：需 1–32 个字符，只能用中英文、数字、点、横线和下划线，且不能包含空格或以符号开头（须与自动签到兼容）',
    };
  }
  if (RESERVED_ACCOUNT_NAMES.has(trimmed.toLowerCase())) {
    return { ok: false, error: `「${trimmed}」是自动签到的保留名，请换一个备注` };
  }
  if ((existingProfiles || []).some(p => String(p.name || '').toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, error: '备注已存在，已移出列表的账号可按 R 恢复' };
  }
  return { ok: true, name: trimmed };
}

function detectUidConflicts(profiles, authMap) {
  const byUid = new Map();
  for (const p of profiles) {
    const auth = authMap[p.id];
    if (!auth || !auth.ok || !auth.uid) continue;
    let bucket = byUid.get(auth.uid);
    if (!bucket) {
      bucket = [];
      byUid.set(auth.uid, bucket);
    }
    bucket.push(p);
  }
  const conflicts = new Map();
  for (const [, list] of byUid) {
    if (list.length < 2) continue;
    for (const p of list) {
      conflicts.set(p.id, list.filter(x => x.id !== p.id).map(x => x.name));
    }
  }
  return conflicts;
}

function computeLowBalanceState(prev, list, threshold, registryOk, now) {
  const next = Object.assign({}, prev && typeof prev === 'object' ? prev : {});
  const alerts = [];
  const seenNames = new Set();

  for (const b of Array.isArray(list) ? list : []) {
    if (!b || !b.name) continue;
    seenNames.add(b.name);
    if (!b.ok || b.remaining === undefined || b.remaining === null) continue;
    const remaining = Number(b.remaining);
    if (!Number.isFinite(remaining)) continue;
    const low = remaining < threshold;
    const wasLow = !!(prev && prev[b.name] && prev[b.name].low);
    if (low && !wasLow) alerts.push({ name: b.name, remaining });
    next[b.name] = { low, remaining, ts: now };
  }

  // 仅在本次完整读取了注册表时才清理已删除账号，避免单次网络失败抹掉 low 状态导致重复弹窗
  if (registryOk === true && seenNames.size > 0) {
    for (const key of Object.keys(next)) {
      if (!seenNames.has(key)) delete next[key];
    }
  }
  return { next, alerts };
}

function isQuickInfoArgs(args) {
  if (!args || !args.length) return false;
  const hasFlag = args.some(a => a === '--version' || a === '-v' || a === '--help' || a === '-h');
  const hasPositional = args.some(a => !a.startsWith('-'));
  return hasFlag && !hasPositional;
}

function isNonInteractiveArgs(args) {
  return (args || []).some(a =>
    a === '--print' || a === '-p' || a === '--acp' || a === '--a2a' ||
    a.startsWith('--output-format') || a.startsWith('--input-format') ||
    a === '--bg' || a === '--background' || a === 'daemon' ||
    a === 'ps' || a === 'logs' || a === 'attach' || a === 'kill'
  );
}

function findBalance(list, state) {
  if (!state.uid || state.blockedReason === 'uid_mismatch') return null;
  return list.find(b => b && String(b.uid || '') === state.uid);
}

function createApp(opts = {}) {
  const root = opts.root || path.dirname(__dirname);
  const binDir = opts.binDir || path.join(root, 'bin');
  const configPath = path.join(binDir, 'config.json');
  const fileCfg = opts.config || readJsonSafe(configPath) || {};
  const mode = fileCfg.signinMode || 'off';
  const enabled = ['auto', 'read'].includes(mode);
  const profilesFile = opts.profilesFile || fileCfg.profilesFile || path.join(root, 'profiles.json');
  const prefixes = [path.join(path.dirname(root), 'CodeBuddy'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'npm'),
    path.dirname(process.execPath), ...(process.env.PATH || '').split(path.delimiter)];
  const defaultEntry = prefixes.filter(p => p && path.isAbsolute(p))
    .map(p => path.join(p, 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'))
    .find(p => fs.existsSync(p));
  const entry = opts.entry || process.env.CB_CODEBUDDY_ENTRY || fileCfg.codebuddyEntry || defaultEntry;
  const defaultAutoDir = path.join(path.dirname(root), 'workbuddy-auto-signin');
  const autoDir = opts.autoDir || process.env.CB_AUTO_SIGNIN_DIR || fileCfg.autoSigninDir || defaultAutoDir;
  const signinPy = path.join(autoDir, 'signin.py');
  const autoAccountsDir = path.join(autoDir, 'accounts');
  const autoRegistryFile = path.join(autoAccountsDir, 'accounts.json');
  const signinLogFile = path.join(autoDir, 'signin.log');
  const balanceHelper = opts.balanceHelper || path.join(binDir, 'cb_balance.py');
  const toastScript = opts.toastScript || path.join(binDir, 'cb_toast.ps1');
  const alertStateFile = opts.alertStateFile || path.join(binDir, 'balance-alert-state.json');
  const watchStateFile = opts.watchStateFile || path.join(binDir, 'alert-watch-state.json');
  const balanceCacheFile = opts.balanceCacheFile || path.join(binDir, 'balance-cache.json');
  const logFile = opts.logFile || path.join(binDir, 'switch.log');
  const projectsBaseOverride = opts.projectsBase || null;
  const origHome = process.env.USERPROFILE || os.homedir();

  const home = id => path.join(root, id);
  const profileAuthPath = id => path.join(home(id), ...AUTH_RELATIVE);

  let cachedPython = null;
  function pythonExe() {
    if (cachedPython) return cachedPython;
    const candidates = [
      process.env.CB_PYTHON_EXE,
      fileCfg.pythonExe,
      'C:/Python314/python.exe',
      'C:/Python313/python.exe',
      'C:/Python312/python.exe',
    ].filter(Boolean);
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        cachedPython = p;
        return p;
      }
    }
    try {
      const r = cp.spawnSync('where.exe', ['python'], { encoding: 'utf8', timeout: 3000, windowsHide: true });
      const lines = (r.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const real = lines.find(l => !/\\WindowsApps\\/i.test(l) && fs.existsSync(l));
      if (real) {
        cachedPython = real;
        return real;
      }
    } catch (e) {
      log('WARN', `where.exe python failed: ${e.message}`);
    }
    cachedPython = 'python';
    return cachedPython;
  }

  function log(level, message) {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      try {
        const st = fs.statSync(logFile);
        if (st.size >= LOG_MAX_BYTES) {
          const rotated = `${logFile}.1`;
          try { fs.unlinkSync(rotated); } catch {}
          fs.renameSync(logFile, rotated);
        }
      } catch {}
      const line = `[${formatLocalTime()}] [${level}] ${String(message).replace(/[\r\n]+/g, ' ')}\n`;
      fs.appendFileSync(logFile, line, 'utf8');
    } catch {}
  }

  function atomicWriteJson(filePath, obj) {
    const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    let fd = null;
    try {
      fd = fs.openSync(tmp, 'wx');
      fs.writeFileSync(fd, JSON.stringify(obj, null, 2) + '\n', 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      // Windows 下并发覆盖或杀软扫描时 rename 可能偶发 EPERM/EACCES/EBUSY，做短退避重试
      let lastErr = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.renameSync(tmp, filePath);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (!err || (err.code !== 'EPERM' && err.code !== 'EACCES' && err.code !== 'EBUSY')) throw err;
          sleepSync(25 * (attempt + 1));
        }
      }
      if (lastErr) throw lastErr;
    } catch (err) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
      }
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  function readProfileAuth(id) {
    const p = profileAuthPath(id);
    const logoutPath = `${p}.logged-out`;
    const logoutMarker = fs.existsSync(logoutPath);
    let logoutReason = '';
    if (logoutMarker) {
      try {
        const origin = JSON.parse(fs.readFileSync(`${p}.logout-origin.json`, 'utf8'));
        logoutReason = [origin.reason, origin.trigger].filter(Boolean).join('/');
      } catch {}
    }
    try {
      const st = fs.statSync(p);
      const d = JSON.parse(fs.readFileSync(p, 'utf8'));
      const acc = d.account || {};
      const a = d.auth || {};
      if (!acc.uid) {
        return { ok: false, path: p, exists: true, logoutMarker, logoutReason, error: '凭据文件缺少 uid' };
      }
      const expiresAt = Number(a.expiresAt);
      const refreshExpiresAt = Number(a.refreshExpiresAt);
      const now = Date.now();
      const expired = Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= now;
      const refreshExpired = Number.isFinite(refreshExpiresAt) && refreshExpiresAt > 0 && refreshExpiresAt <= now;
      return {
        ok: true,
        path: p,
        exists: true,
        mtimeMs: st.mtimeMs,
        uid: String(acc.uid),
        nickname: String(acc.nickname || uidHint(acc.uid)),
        domain: String(a.domain || ''),
        lastRefresh: Number(a.lastRefreshTime) || 0,
        expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
        refreshExpiresAt: Number.isFinite(refreshExpiresAt) && refreshExpiresAt > 0 ? refreshExpiresAt : 0,
        expired,
        refreshExpired,
        logoutMarker,
        logoutReason,
      };
    } catch (e) {
      const exists = fs.existsSync(p);
      return {
        ok: false,
        path: p,
        exists,
        logoutMarker,
        logoutReason,
        error: exists ? `凭据读取失败: ${e.message}` : '',
      };
    }
  }

  function loadAutoRegistry() {
    if (!enabled) return { active: null, accounts: [] };
    try {
      const d = JSON.parse(fs.readFileSync(autoRegistryFile, 'utf8'));
      const list = Array.isArray(d.accounts) ? d.accounts : [];
      return {
        active: d.active || null,
        accounts: list.map(a => {
          const credPath = a.credential ? path.join(autoAccountsDir, a.credential) : null;
          let credMtimeMs = 0;
          let exists = false;
          if (credPath) {
            try {
              credMtimeMs = fs.statSync(credPath).mtimeMs;
              exists = true;
            } catch {}
          }
          return {
            name: String(a.name || ''),
            uid: String(a.uid || ''),
            credential: a.credential || '',
            credPath,
            credMtimeMs,
            exists,
            last_run_at: String(a.last_run_at || ''),
            last_result: String(a.last_result || ''),
          };
        }),
      };
    } catch (e) {
      return { active: null, accounts: [], error: e.message };
    }
  }

  function runBind(name, from, force) {
    try {
      const args = [signinPy, 'bind', name, '--from', from];
      if (force) args.push('--force');
      const r = cp.spawnSync(pythonExe(), args, { cwd: autoDir, encoding: 'utf8', timeout: 30_000, windowsHide: true });
      if (r.error) return { ok: false, msg: r.error.message };
      const lines = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
      let obj = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try { obj = JSON.parse(lines[i]); break; } catch {}
      }
      if (obj && obj.result === 'BOUND') return { ok: true, obj };
      const msg = obj ? (obj.report || obj.result || '绑定失败') : ((r.stderr || r.stdout || '').trim().slice(0, 160) || '绑定失败');
      return { ok: false, msg };
    } catch (e) {
      return { ok: false, msg: e.message };
    }
  }

  function ensureAutoSignin(p, authInput, conflictWith, regInput, options = {}) {
    const auth = authInput || readProfileAuth(p.id);
    const reg = regInput || loadAutoRegistry();
    const allowBind = mode === 'auto' && options.allowBind !== false;
    const allowUidChange = options.allowUidChange === true;

    if (p.hidden) {
      return { loggedIn: auth.ok, linked: false, error: null, created: false, changed: false, uid: auth.uid || '', nickname: auth.nickname || '', skipped: 'hidden' };
    }
    const offline = !enabled || !fs.existsSync(signinPy);

    const byBoundUid = p.boundUid ? reg.accounts.find(a => a.uid && a.uid === p.boundUid) : null;
    const byName = reg.accounts.find(a => a.name.toLowerCase() === String(p.name || '').toLowerCase());

    if (!auth.ok) {
      const ref = byBoundUid;
      return {
        loggedIn: false,
        linked: !!ref,
        name: ref ? ref.name : '',
        uid: ref ? ref.uid : '',
        nickname: '',
        created: false,
        changed: false,
        error: auth.error || null,
        lastResult: ref ? ref.last_result : '',
        lastRunAt: ref ? ref.last_run_at : '',
        logoutMarker: auth.logoutMarker,
        logoutReason: auth.logoutReason,
      };
    }

    if (conflictWith && conflictWith.length > 0) {
      const msg = `与「${conflictWith.join('、')}」登录了同一账号（uid ${uidHint(auth.uid)}），已阻止覆盖签到快照`;
      log('WARN', `Duplicate UID blocked for profile=${p.name} uid=${uidHint(auth.uid)} conflicts=${conflictWith.join(',')}`);
      return {
        loggedIn: true,
        uid: auth.uid,
        nickname: auth.nickname,
        linked: !!(byBoundUid || byName),
        name: (byBoundUid || byName || {}).name || '',
        created: false,
        changed: false,
        blockedReason: 'duplicate_uid',
        conflictWith,
        error: msg,
      };
    }

    if (auth.logoutMarker) {
      const msg = `检测到登出标记（${auth.logoutReason || 'logged-out'}），已阻止同步`;
      return {
        loggedIn: false,
        uid: auth.uid,
        nickname: auth.nickname,
        linked: !!(byBoundUid || byName),
        name: (byBoundUid || byName || {}).name || '',
        created: false,
        changed: false,
        blockedReason: 'logged_out',
        logoutMarker: true,
        logoutReason: auth.logoutReason,
        error: msg,
      };
    }

    if (auth.expired && !(p.boundUid && p.boundUid !== auth.uid)) {
      const expStr = formatLocalTime(auth.expiresAt).slice(0, 16);
      const ref = reg.accounts.find(a => a.uid === auth.uid) || byBoundUid || byName;
      return {
        loggedIn: true,
        expired: true,
        uid: auth.uid,
        nickname: auth.nickname,
        linked: !!ref,
        name: ref ? ref.name : '',
        created: false,
        changed: false,
        blockedReason: 'expired',
        error: `本地凭据已过期（${expStr}），请重新 /login`,
        lastResult: ref ? ref.last_result : '',
        lastRunAt: ref ? ref.last_run_at : '',
      };
    }

    if (p.boundUid && p.boundUid !== auth.uid && !allowUidChange) {
      const msg = `当前登录账号（${auth.nickname} / ${uidHint(auth.uid)}）与原绑定（${uidHint(p.boundUid)}）不符，已暂停自动同步`;
      log('WARN', `UID mismatch for profile=${p.name}: expected=${uidHint(p.boundUid)} actual=${uidHint(auth.uid)}`);
      return {
        loggedIn: true,
        uid: auth.uid,
        nickname: auth.nickname,
        expectedUid: p.boundUid,
        linked: !!byBoundUid,
        name: byBoundUid ? byBoundUid.name : '',
        created: false,
        changed: false,
        blockedReason: 'uid_mismatch',
        error: msg,
      };
    }

    if (offline) return { loggedIn: true, linked: false, uid: auth.uid, nickname: auth.nickname,
      skipped: enabled ? 'missing' : 'disabled', error: enabled ? '缺少签到组件' : null };
    if (reg.error && fs.existsSync(autoRegistryFile)) {
      return { loggedIn: true, linked: false, uid: auth.uid, error: '签到清单无法读取，已暂停同步' };
    }
    const binding = reg.accounts.find(a => a.uid && a.uid === auth.uid);
    if (binding) {
      let changed = false;
      let error = null;
      if (auth.mtimeMs > binding.credMtimeMs + MTIME_EPSILON_MS) {
        if (!allowBind) {
          return {
            loggedIn: true,
            uid: auth.uid,
            nickname: auth.nickname,
            linked: true,
            name: binding.name,
            needsSync: true,
            changed: false,
            created: false,
            error: null,
            lastResult: binding.last_result,
            lastRunAt: binding.last_run_at,
          };
        }
        const r = runBind(binding.name, auth.path, true);
        if (r.ok) {
          changed = true;
          log('INFO', `Synced auth snapshot for profile=${p.name} -> signin=${binding.name} uid=${uidHint(auth.uid)}`);
        } else {
          error = r.msg;
          log('ERROR', `Sync bind failed for profile=${p.name} -> signin=${binding.name}: ${r.msg}`);
        }
      }
      return {
        loggedIn: true,
        uid: auth.uid,
        nickname: auth.nickname,
        linked: true,
        name: binding.name,
        changed,
        created: false,
        error,
        lastResult: binding.last_result,
        lastRunAt: binding.last_run_at,
      };
    }

    // 新 UID 首次绑定：先检查名字是否和另一个不同 UID 冲突
    let bindName = String(p.name || '').trim();
    if (!ACCOUNT_NAME_RE.test(bindName) || RESERVED_ACCOUNT_NAMES.has(bindName.toLowerCase())) {
      bindName = `acct-${String(p.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`;
    }
    const nameCollision = reg.accounts.find(a => a.name.toLowerCase() === bindName.toLowerCase() && a.uid && a.uid !== auth.uid);
    if (nameCollision && !allowUidChange) {
      const msg = `自动签到已有同名账号「${nameCollision.name}」（uid ${uidHint(nameCollision.uid)}），已阻止覆盖`;
      log('WARN', `Name collision blocked for profile=${p.name}: existing=${nameCollision.name}`);
      return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: false, name: bindName, created: false, changed: false, blockedReason: 'name_collision', error: msg };
    }
    if (!allowBind) {
      return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: false, name: bindName, needsSync: true, created: false, changed: false, error: null };
    }
    const targetName = nameCollision ? nameCollision.name : bindName;
    const r = runBind(targetName, auth.path, true);
    if (r.ok) {
      const boundName = (r.obj && r.obj.account) || targetName;
      log('INFO', `Created signin binding for profile=${p.name} -> signin=${boundName} uid=${uidHint(auth.uid)}`);
      return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: true, name: boundName, changed: true, created: true, error: null };
    }
    log('ERROR', `Initial bind failed for profile=${p.name}: ${r.msg}`);
    return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: false, name: targetName, created: false, changed: false, error: r.msg };
  }

  function describeEnsure(p, st) {
    if (st.skipped === 'disabled') return '自动签到未启用';
    if (st.blockedReason === 'duplicate_uid') return `⚠ 撞号告警：${st.error}`;
    if (st.blockedReason === 'uid_mismatch') return `⚠ 身份不符：${st.error}`;
    if (st.blockedReason === 'name_collision') return `⚠ 同名冲突：${st.error}`;
    if (st.blockedReason === 'logged_out') return `⚠ 已登出：${st.error}`;
    if (st.blockedReason === 'expired') return `⚠ ${st.error}`;
    if (st.error && !st.loggedIn) return `自动签到：${st.error}`;
    if (!st.loggedIn) {
      if (st.linked) return `自动签到：快照仍在「${st.name}」；当前未登录或已登出，重新 /login 后会自动同步。`;
      return `自动签到：${p.name} 当前未登录；完成 /login 后会自动关联。`;
    }
    if (st.created) return `自动签到：已挂载「${st.name}」（uid ${uidHint(st.uid)}，账号 ${st.nickname}）。`;
    if (st.linked && st.changed) return `自动签到：已同步「${st.name}」最新凭据（uid ${uidHint(st.uid)}，账号 ${st.nickname}）。`;
    if (st.linked && st.error) return `自动签到：同步「${st.name}」失败（${st.error}）。`;
    if (st.linked) return `自动签到：已挂载「${st.name}」（uid ${uidHint(st.uid)}，账号 ${st.nickname}）。`;
    return `自动签到：挂载失败（${st.error || '未知原因'}）。`;
  }

  function readBalanceCache() {
    try {
      const c = JSON.parse(fs.readFileSync(balanceCacheFile, 'utf8'));
      if (c && Array.isArray(c.accounts) && Number(c.ts) > 0) return c;
    } catch {}
    return null;
  }

  function checkLowBalance(list, registryOk) {
    const threshold = Number(process.env.CB_BALANCE_ALERT_THRESHOLD) > 0 ? Number(process.env.CB_BALANCE_ALERT_THRESHOLD) : 10;
    let prev = {};
    try { prev = JSON.parse(fs.readFileSync(alertStateFile, 'utf8')); } catch {}
    const { next, alerts } = computeLowBalanceState(prev, list, threshold, registryOk, Date.now());
    for (const a of alerts) {
      log('WARN', `Low balance alert: account=${a.name} remaining=${a.remaining} threshold=${threshold}`);
      showToast(`账号「${a.name}」剩余 ${a.remaining} 积分（低于 ${threshold}），请及时充值或切换账号。`, 'CB Switch 余额提醒');
    }
    try { atomicWriteJson(alertStateFile, next); } catch (e) { log('ERROR', `Save alert state failed: ${e.message}`); }
  }

  function showToast(message, title) {
    try {
      if (!fs.existsSync(toastScript)) return;
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', toastScript, '-Message', message];
      if (title) args.push('-Title', title);
      const child = cp.spawn('powershell.exe', args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } catch (e) {
      log('ERROR', `Toast spawn failed: ${e.message}`);
    }
  }

  function readSigninLogTail(maxBytes = 512 * 1024) {
    try {
      const st = fs.statSync(signinLogFile);
      if (st.size <= maxBytes) return fs.readFileSync(signinLogFile, 'utf8');
      const fd = fs.openSync(signinLogFile, 'r');
      try {
        const buf = Buffer.alloc(maxBytes);
        fs.readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
        const raw = buf.toString('utf8');
        const nl = raw.indexOf('\n');
        return nl >= 0 ? raw.slice(nl + 1) : raw;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return '';
    }
  }

  function parseSigninStatus(regInput) {
    if (!enabled) return {};
    const today = formatLocalDate(Date.now());
    const byAcct = parseSigninLogText(readSigninLogTail(), today);
    const reg = regInput || loadAutoRegistry();
    for (const a of reg.accounts || []) {
      const key = String(a.name || '').toLowerCase();
      if (!key || byAcct[key]) continue;
      if (!a.last_run_at && !a.last_result) continue;
      const date = String(a.last_run_at || '').slice(0, 10);
      const result = String(a.last_result || '').toUpperCase();
      const isOk = result === 'CLAIMED' || result === 'ALREADY';
      byAcct[key] = {
        name: a.name,
        ts: String(a.last_run_at || '').replace('T', ' ').slice(0, 19),
        tsMs: Date.parse(a.last_run_at || '') || 0,
        date,
        result,
        http: null,
        code: isOk ? 0 : 1,
        report: '',
        streakDays: null,
        totalEarned: null,
        todaySigned: Boolean(date === today && isOk),
        remainingCredits: null,
        creditsTsMs: 0,
        pendingActivities: [],
        needsAttention: Boolean(result && !isOk),
      };
    }
    return byAcct;
  }

  function watchAlerts() {
    if (mode !== 'auto') return { alerts: 0, checked: 0 };
    const reg = loadAutoRegistry();
    const signinByAcct = parseSigninStatus(reg);
    const balanceCache = readBalanceCache();
    let prevWatch = null;
    try { prevWatch = JSON.parse(fs.readFileSync(watchStateFile, 'utf8')); } catch {}
    const nowMs = Date.now();
    const { nextWatch, toasts, mergedBalances } = evaluateWatchAlerts(
      prevWatch, signinByAcct, balanceCache, reg.accounts, nowMs
    );
    for (const t of toasts) {
      log('WARN', `Watch alert: [${t.title}] ${t.message}`);
      showToast(t.message, t.title);
    }
    if (mergedBalances.length > 0) checkLowBalance(mergedBalances, false);
    try { atomicWriteJson(watchStateFile, nextWatch); } catch (e) { log('ERROR', `Save watch state failed: ${e.message}`); }
    return { alerts: toasts.length, checked: Object.keys(signinByAcct).length };
  }

  function getBalances(force, cachedOnly) {
    if (!enabled) return { accounts: [], ts: 0, fromCache: true };
    const cached = readBalanceCache();
    if (cachedOnly) {
      return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, fromCache: true };
    }
    if (!force && cached && Date.now() - cached.ts < BALANCE_CACHE_TTL_MS) {
      return { accounts: cached.accounts, ts: cached.ts, fromCache: true };
    }
    if (!fs.existsSync(signinPy)) return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, fromCache: true, error: '缺少签到组件' };
    if (!fs.existsSync(balanceHelper)) {
      return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, error: '缺少 cb_balance.py' };
    }
    try {
      const r = cp.spawnSync(pythonExe(), [balanceHelper], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
      if (r.error) throw r.error;
      const lines = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const obj = JSON.parse(lines[lines.length - 1] || '{}');
      const list = Array.isArray(obj.accounts) ? obj.accounts : [];
      const registryOk = obj.registry_ok === true;
      const now = Date.now();
      if (registryOk) {
        try { atomicWriteJson(balanceCacheFile, { ts: now, accounts: list }); } catch (e) { log('WARN', `Write balance cache failed: ${e.message}`); }
        checkLowBalance(list, true);
      } else {
        log('WARN', `Balance helper registry_ok=false: ${obj.error || 'unknown'}`);
      }
      return { accounts: list, ts: now, fromCache: false, error: obj.error || null };
    } catch (e) {
      log('ERROR', `Balance query failed: ${e.message}`);
      return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, fromCache: true, error: e.message };
    }
  }

  function probeAuthFile(authPath) {
    if (!enabled || !fs.existsSync(balanceHelper) || !fs.existsSync(authPath)) return null;
    try {
      const r = cp.spawnSync(pythonExe(), [balanceHelper, '--probe-file', authPath], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      const lines = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const obj = JSON.parse(lines[lines.length - 1] || '{}');
      return Array.isArray(obj.accounts) && obj.accounts[0] ? obj.accounts[0] : null;
    } catch (e) {
      log('WARN', `Probe auth file failed: ${e.message}`);
      return null;
    }
  }

  function detectRunningProcesses() {
    try {
      const excludePids = [process.pid, process.ppid].filter(n => Number.isInteger(n) && n > 0).join(',');
      const ps = [
        `$ex = @(${excludePids})`,
        `$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $ex -notcontains $_.ProcessId }`,
        `$cb = @($procs | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'buddy\\.cjs|codebuddy-code\\\\bin\\\\codebuddy' } | ForEach-Object { @{ pid = [int]$_.ProcessId; name = $_.Name } })`,
        `$cf = @($procs | Where-Object { $_.Name -match '^(WorkBuddy(-app)?|wb-switch(-rust)?)\\.exe$' } | ForEach-Object { @{ pid = [int]$_.ProcessId; name = $_.Name } })`,
        `@{ codebuddy = $cb; conflicts = $cf } | ConvertTo-Json -Compress`,
      ].join('; ');
      const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      });
      if (r.status !== 0 || !r.stdout) return { ok: false, codebuddy: [], conflicts: [] };
      const parsed = JSON.parse(r.stdout.trim());
      return {
        ok: true,
        codebuddy: Array.isArray(parsed.codebuddy) ? parsed.codebuddy : [],
        conflicts: Array.isArray(parsed.conflicts) ? parsed.conflicts : [],
      };
    } catch (e) {
      log('WARN', `Process scan failed: ${e.message}`);
      return { ok: false, codebuddy: [], conflicts: [] };
    }
  }

  function formatHealthTag(st, bal, c) {
    if (st.blockedReason === 'duplicate_uid') return c.red(`⚠ 撞号(${st.conflictWith.join(',')})`);
    if (st.blockedReason === 'uid_mismatch') return c.yellow(`⚠ 身份不符(${st.nickname})`);
    if (st.blockedReason === 'logged_out') return c.red('✗ 已登出');
    if (st.blockedReason === 'expired') return c.red('⚠ 本地已过期');
    if (!st.loggedIn) return c.dim('未登录');
    if (bal) {
      if (bal.status === 'auth_rejected') return c.red('✗ 401已失效(需/login)');
      if (bal.status === 'expired') return c.red('⚠ 快照已过期');
      if (bal.status === 'forbidden') return c.yellow('⚠ HTTP 403');
      if (bal.status === 'network') return c.yellow('… 网络异常(未判掉线)');
      if (bal.ok && bal.remaining !== undefined && bal.remaining !== null) {
        return c.green(`正常 余额 ${bal.remaining}`);
      }
      if (!bal.ok) return c.yellow(`余额:${bal.error || '不可用'}`);
    }
    return c.green(`已登录 ${st.nickname}`);
  }

  function isProfileUnhealthy(st, bal) {
    if (st.blockedReason) return true;
    if (!st.loggedIn) return true;
    if (bal && (bal.status === 'auth_rejected' || bal.status === 'expired' || bal.status === 'mismatch')) return true;
    return false;
  }

  function formatSigninTag(st, signinInfo, c) {
    if (!enabled) return c.dim('签到未启用');
    if (!st.linked) {
      return st.blockedReason ? c.yellow('签到已暂停同步') : c.dim('签到未挂');
    }
    if (!st.loggedIn) return `签到✓ ${st.name}(快照仍在)`;
    if (st.error) return c.red(`签到✓ ${st.name}(同步异常)`);
    if (signinInfo) {
      if (signinInfo.needsAttention) {
        return c.red(`签到✗ ${signinInfo.result || '异常'}`);
      }
      const bits = [];
      bits.push(signinInfo.todaySigned ? '今日已签' : '今日未签');
      if (signinInfo.streakDays !== null && signinInfo.streakDays !== undefined) {
        bits.push(`连签${signinInfo.streakDays}天`);
      }
      const tag = `签到✓ ${bits.join('·')}`;
      return signinInfo.todaySigned ? tag : c.yellow(tag);
    }
    let s = `签到✓ ${st.name}`;
    if (st.created) s += '(刚挂载)';
    else if (st.changed) s += '(已同步)';
    return s;
  }

  function profileSummary(p, db, st, balances, signinByAcct, c) {
    const bal = findBalance(balances, st);
    const signinInfo = st.name && signinByAcct ? signinByAcct[st.name.toLowerCase()] : null;
    const parts = [formatHealthTag(st, bal, c), formatSigninTag(st, signinInfo, c)];
    const mark = p.id === db.active ? c.cyan('  * ') : '    ';
    return `${mark}${p.name}  |  ${parts.join('  |  ')}`;
  }

  function load() {
    const db = JSON.parse(fs.readFileSync(profilesFile, 'utf8'));
    if (!db || !Array.isArray(db.profiles)) throw Error('账号清单格式无效');
    const seen = new Set();
    for (const p of db.profiles) {
      if (!p || !validateProfileId(p.id, root) || seen.has(p.id.toLowerCase())) {
        throw Error(`账号目录配置无效: ${p && p.id}`);
      }
      if (p.boundUid !== undefined && typeof p.boundUid !== 'string') {
        throw Error(`boundUid 格式无效: ${p.id}`);
      }
      seen.add(p.id.toLowerCase());
    }
    if (db.revision !== undefined && (!Number.isSafeInteger(db.revision) || db.revision < 0)) throw Error('账号清单版本无效');
    if (!db.profiles.some(p => p.id === db.active && !p.hidden)) {
      throw Error('当前默认账号配置无效（可能已被隐藏或删除）');
    }
    return db;
  }

  function check(id) {
    if (!validateProfileId(id, root)) throw Error(`非法账号目录 ID: ${id}`);
    for (const dir of [home(id), path.join(home(id), '.codebuddy')]) {
      let st;
      try { st = fs.lstatSync(dir); } catch { throw Error(`目录不存在: ${dir}`); }
      if (!st.isDirectory() || st.isSymbolicLink()) {
        throw Error(`目录为链接或非普通目录，已停止: ${dir}`);
      }
    }
  }

  // Publish a non-empty directory. A stale owner can only remove its own unique marker.
  function mutate(change) {
    const lock = profilesFile + '.lock';
    const owner = process.pid + '-' + crypto.randomUUID();
    const stage = lock + '.' + owner;
    const deadline = Date.now() + 3000;
    fs.mkdirSync(stage);
    fs.writeFileSync(path.join(stage, owner), '');
    let held = false;
    try {
      for (;;) {
        try { fs.renameSync(stage, lock); held = true; break; }
        catch (e) {
          if (!['EEXIST','ENOTEMPTY','EPERM','EACCES','EBUSY'].includes(e.code)) throw e;
          if (Date.now() >= deadline) throw Error('其他进程正在修改账号清单，请稍后重试');
          try {
            const files = fs.readdirSync(lock);
            if (!files.length) fs.rmdirSync(lock);
            else if (files.length === 1 && /^\d+-[a-f0-9-]+$/.test(files[0])) {
              try { process.kill(Number(files[0].split('-')[0]), 0); }
              catch (dead) {
                if (dead.code === 'ESRCH') fs.unlinkSync(path.join(lock, files[0]));
              }
            }
          } catch (retry) { if (!['ENOENT','ENOTEMPTY','EPERM','EACCES'].includes(retry.code)) throw retry; }
          sleepSync(30);
        }
      }
      const db = load();
      const previous = JSON.stringify(db);
      change(db);
      if (JSON.stringify(db) !== previous) {
        db.revision = (db.revision || 0) + 1;
        atomicWriteJson(profilesFile + '.bak', JSON.parse(previous));
        atomicWriteJson(profilesFile, db);
      }
      return db;
    } finally {
      const dir = held ? lock : stage;
      fs.unlinkSync(path.join(dir, owner));
      try { fs.rmdirSync(dir); } catch (e) {
        if (!['ENOENT','ENOTEMPTY'].includes(e.code)) log('WARN', 'Lock cleanup: ' + e.code);
      }
    }
  }

  function assertIdentity(p, auth, conflict) {
    if (conflict) throw Error('账号撞号，请在终端按 L 修复登录');
    if (p.boundUid && auth.ok && auth.uid !== p.boundUid) throw Error('身份与绑定不符，请按 L 修复登录');
    if (!auth.ok && auth.exists) throw Error('凭据无法读取，请按 L 修复登录');
  }

  function select(id) {
    return mutate(db => {
      const p = db.profiles.find(x => x.id === id && !x.hidden);
      if (!p) throw Error('账号不存在或已隐藏');
      check(id);
      const { authMap, conflicts } = collectAuthState(db.profiles);
      assertIdentity(p, authMap[id], conflicts.get(id));
      db.active = id;
    });
  }

  function setHidden(id, hidden) {
    return mutate(db => {
      const p = db.profiles.find(x => x.id === id);
      if (!p || db.active === id) throw Error('账号不存在或已是当前账号');
      p.hidden = hidden;
    });
  }

  function bindIdentity(id, expected, previous) {
    return mutate(db => {
      const p = db.profiles.find(x => x.id === id && !x.hidden);
      const { authMap, conflicts } = collectAuthState(db.profiles);
      const auth = authMap[id];
      if (!p || p.boundUid !== previous || !auth.ok || auth.uid !== expected ||
          auth.expired || auth.logoutMarker || conflicts.has(id)) throw Error('账号身份已变化，请重新确认');
      p.boundUid = expected;
    });
  }

  function add(rawName) {
    return mutate(db => {
      const v = validateProfileName(rawName, db.profiles);
      if (!v.ok) throw Error(v.error);
      const id = 'id-' + crypto.randomUUID().replaceAll('-', '');
      fs.mkdirSync(home(id));
      fs.mkdirSync(path.join(home(id), '.codebuddy'));
      db.profiles.push({ id, name: v.name });
      db.active = id;
    });
  }

  function collectAuthState(profiles) {
    const authMap = {};
    for (const p of profiles) authMap[p.id] = readProfileAuth(p.id);
    const conflicts = detectUidConflicts(profiles, authMap);
    return { authMap, conflicts };
  }

  function syncProjectLinks(db) {
    try {
      const base = projectsBaseOverride || path.join(origHome, '.codebuddy', 'projects');
      if (!fs.existsSync(base)) return;
      const baseReal = fs.realpathSync.native(base);
      const rootReal = fs.realpathSync.native(root);
      if (baseReal === rootReal || baseReal.startsWith(rootReal + path.sep)) return;

      for (const p of db.profiles) {
        const projects = path.join(home(p.id), '.codebuddy', 'projects');
        let names;
        try { names = fs.readdirSync(projects); } catch { continue; }
        const label = String(p.name || p.id).replace(/[\\/:*?"<>|\s]+/g, '_');
        for (const name of names) {
          const src = path.join(projects, name);
          let lst;
          try { lst = fs.lstatSync(src); } catch { continue; }
          // 跳过 profile 内本身指向其他 profile 的 junction，避免张冠李戴
          if (!lst.isDirectory() || lst.isSymbolicLink()) continue;
          let real;
          try { real = fs.realpathSync.native(src); } catch { continue; }
          const linkName = `profile-${label}-${name}`;
          const link = path.join(base, linkName);
          try {
            let linkStat = null;
            try { linkStat = fs.lstatSync(link); } catch {}
            if (linkStat) {
              if (!linkStat.isSymbolicLink()) continue;
              let existingReal = '';
              try { existingReal = fs.realpathSync.native(link); } catch {}
              if (existingReal.toLowerCase() === real.toLowerCase()) continue;
              continue; // Do not replace links owned by other tools or installations.
            }
            fs.symlinkSync(real, link, 'junction');
          } catch (e) {
            log('WARN', `syncProjectLinks link failed (${linkName}): ${e.message}`);
          }
        }
      }

    } catch (e) {
      log('WARN', `syncProjectLinks failed: ${e.message}`);
    }
  }

  function run(db, args, repair = false) {
    check(db.active);
    if (!entry || !path.isAbsolute(entry) || !fs.existsSync(entry)) {
      throw Error('未找到官方 CodeBuddy CLI，请安装或在 bin/config.json 指定 codebuddyEntry');
    }
    const quick = isQuickInfoArgs(args);
    if (!quick) syncProjectLinks(db);
    const nonInteractive = isNonInteractiveArgs(args);

    if (!quick && !repair) {
      const activeProfile = db.profiles.find(p => p.id === db.active);
      if (activeProfile) {
        const { authMap, conflicts } = collectAuthState(db.profiles);
        const auth = authMap[activeProfile.id];
        const conflictWith = conflicts.get(activeProfile.id) || null;
        assertIdentity(activeProfile, auth, conflictWith);
        const reg = loadAutoRegistry();
        // 先用纯本地检查判断，仅在确有必要时才调用 Python 绑定，绝不往 stdout 输出
        const checkOnly = ensureAutoSignin(activeProfile, auth, conflictWith, reg, { allowBind: false });
        if (checkOnly.blockedReason) {
          const msg = describeEnsure(activeProfile, checkOnly);
          if (!nonInteractive || process.stderr.isTTY) process.stderr.write(`[CB Switch] ${msg}\n`);
        } else if (checkOnly.needsSync) {
          const synced = ensureAutoSignin(activeProfile, auth, conflictWith, reg, { allowBind: true });
          if (synced.error && (!nonInteractive || process.stderr.isTTY)) {
            process.stderr.write(`[CB Switch] ${describeEnsure(activeProfile, synced)}\n`);
          }
        }
      }
    }

    const env = process.env;
    const dir = home(db.active);
    const cwdResolved = path.resolve(process.cwd()).toLowerCase();
    if (origHome && cwdResolved === path.resolve(origHome).toLowerCase()) {
      const ws = path.join(root, 'workspace');
      if (fs.existsSync(ws)) process.chdir(ws);
    }
    for (const key of AUTH_TOKEN_ENV_KEYS) delete env[key];
    env.USERPROFILE = env.HOME = dir;
    env.CODEBUDDY_CONFIG_DIR = path.join(dir, '.codebuddy');
    env.WORKBUDDY_CONFIG_DIR = path.join(dir, '.workbuddy');
    process.argv = [process.execPath, entry, ...args];
    require(entry);
  }

  function printProcessWarnings(procInfo, c, contextLabel) {
    if (!procInfo || !procInfo.ok) return;
    if (procInfo.conflicts.length > 0) {
      const names = [...new Set(procInfo.conflicts.map(x => `${x.name}(PID ${x.pid})`))].join(', ');
      console.log(c.red(`⚠ 高危提醒：检测到 ${names} 正在运行！与 CLI 共用账号并刷新令牌可能导致 401 吊销。`));
    }
    if (procInfo.codebuddy.length > 0) {
      const pids = procInfo.codebuddy.map(x => x.pid).join(', ');
      console.log(c.yellow(`提示：${contextLabel}检测到 ${procInfo.codebuddy.length} 个运行中的 CodeBuddy 进程（PID ${pids}）。旧会话不会自动切号，建议关闭旧会话或重启 Orca，避免并发刷新。`));
    }
  }

  function readLastSigninSummary() {
    try {
      const lines = fs.readFileSync(signinLogFile, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      if (!lines.length) return '';
      const last = lines[lines.length - 1];
      const m = last.match(/^\[([^\]]+)\]\s*(\{.*\})$/);
      if (!m) return last.slice(0, 140);
      const obj = JSON.parse(m[2]);
      return `[${m[1]}] ${obj.result}: ${String(obj.report || '').slice(0, 120)}`;
    } catch {
      return '';
    }
  }

  async function launchAndSync(id, loginFlow) {
    fs.mkdirSync(path.join(root, 'workspace'), { recursive: true });
    const startAuth = readProfileAuth(id);
    const startMtime = startAuth.ok ? startAuth.mtimeMs : 0;
    const child = cp.spawn(process.execPath, [__filename, loginFlow ? 'repair' : 'selected', id], {
      stdio: 'inherit',
      cwd: path.join(root, 'workspace'),
    });

    let lastMtime = startMtime;
    let lastUnboundTry = 0;
    let sawConflict = null;
    let sawUidMismatch = null;

    const timer = setInterval(() => {
      try {
        const dbNow = load();
        const prof = dbNow.profiles.find(x => x.id === id);
        if (!prof || prof.hidden) return;
        const ap = profileAuthPath(id);
        let m = 0;
        try { m = fs.statSync(ap).mtimeMs; } catch { return; }
        const now = Date.now();
        if (m === lastMtime && now - lastUnboundTry < 15_000) return;

        const { authMap, conflicts } = collectAuthState(dbNow.profiles);
        const st = authMap[id];
        if (!st || !st.ok) return;
        lastMtime = m;
        lastUnboundTry = now;

        const conflictWith = conflicts.get(id) || null;
        if (conflictWith) {
          sawConflict = { uid: st.uid, nickname: st.nickname, conflictWith };
          log('WARN', `Mid-session duplicate UID detected: profile=${prof.name} uid=${uidHint(st.uid)} conflicts=${conflictWith.join(',')}`);
          return;
        }
        const reg = loadAutoRegistry();
        const res = ensureAutoSignin(prof, st, null, reg, { allowBind: true });
        if (res.blockedReason === 'uid_mismatch') {
          sawUidMismatch = { uid: st.uid, nickname: st.nickname, expectedUid: prof.boundUid };
        }
      } catch (e) {
        log('WARN', `Watch loop error: ${e.message}`);
      }
    }, 2500);

    const code = await new Promise(resolve => {
      child.on('error', err => {
        log('ERROR', `Child spawn error: ${err.message}`);
        resolve(1);
      });
      child.on('exit', exitCode => resolve(exitCode ?? 1));
    });
    clearInterval(timer);

    const post = { code, sawConflict, sawUidMismatch, loginFlow: !!loginFlow };
    try {
      const fresh = load();
      const prof = fresh.profiles.find(x => x.id === id);
      if (prof && !prof.hidden) {
        const { authMap, conflicts } = collectAuthState(fresh.profiles);
        const st = authMap[id];
        const conflictWith = conflicts.get(id) || null;
        const reg = loadAutoRegistry();
        const res = ensureAutoSignin(prof, st, conflictWith, reg, { allowBind: true });
        post.profile = prof;
        post.auth = st;
        post.ensure = res;
        // 首次登录且无冲突无错时自动锁定 boundUid，防止以后误登覆盖
        if (st && st.ok && !st.expired && !st.logoutMarker && !conflictWith && !prof.boundUid) {
          bindIdentity(id, st.uid, prof.boundUid);
          log('INFO', `Locked boundUid for profile=${prof.name} -> ${uidHint(st.uid)}`);
        }
      }
    } catch (e) {
      log('ERROR', `Post-exit sync failed: ${e.message}`);
    }
    return post;
  }

  async function menu() {
    const c = makeColors(process.stdout.isTTY && !process.env.NO_COLOR);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const lines = rl[Symbol.asyncIterator]();
    const ask = async msg => {
      process.stdout.write(msg);
      const ans = await lines.next();
      return ans.done ? null : ans.value.trim();
    };
    const yes = async q => /^y$/i.test((await ask(q)) || '');

    let launch = false;
    let launchLogin = false;
    let db;

    try {
      let forceBalance = false;
      while (true) {
        db = load();
        const visible = db.profiles.filter(p => !p.hidden);
        const current = visible.find(p => p.id === db.active);
        const { authMap, conflicts } = collectAuthState(db.profiles);
        const reg = loadAutoRegistry();
        const states = {};
        for (const p of visible) {
          states[p.id] = ensureAutoSignin(p, authMap[p.id], conflicts.get(p.id) || null, reg, { allowBind: true });
        }
        const balRes = getBalances(forceBalance);
        forceBalance = false;
        const signinByAcct = parseSigninStatus(reg);

        // 汇总总积分池与今日签到进度（仅统计当前可见配置）
        const counted = new Set();
        let totalCredits = 0;
        let balCount = 0;
        let linkedCount = 0;
        let signedTodayCount = 0;
        const linkedNames = [];
        for (const p of visible) {
          const st = states[p.id];
          const bal = findBalance(balRes.accounts, st);
          if (bal && bal.ok && !counted.has(st.uid) && Number.isFinite(Number(bal.remaining))) {
            counted.add(st.uid);
            totalCredits += Number(bal.remaining);
            balCount++;
          }
          if (st.linked && st.name) {
            linkedCount++;
            linkedNames.push(st.name);
            const info = signinByAcct[st.name.toLowerCase()];
            if (info && info.todaySigned) signedTodayCount++;
          }
        }
        const totalText = balCount > 0 ? `总积分 ${Math.round(totalCredits * 100) / 100}` : '';
        const signText = linkedCount > 0 ? `今日已签 ${signedTodayCount}/${linkedCount}` : '';
        const poolSummary = [totalText, signText].filter(Boolean).join(' · ');
        const cacheTag = balRes.fromCache ? c.dim('（缓存）') : '';
        console.log(`\n${c.bold('CodeBuddy 账号管理')}    ${c.cyan('*')} 当前默认配置${poolSummary ? `    ${c.green(poolSummary)}` : ''}${cacheTag}`);
        visible.forEach((p, i) => {
          console.log(`${i + 1}. ${profileSummary(p, db, states[p.id], balRes.accounts, signinByAcct, c)}`);
        });
        if (balRes.error) console.log(c.yellow(`  余额提示：${balRes.error}`));
        if (process.env.CB_SHOW_ACTIVITIES === '1') {
          const pending = aggregatePendingActivities(signinByAcct, linkedNames);
          if (pending.items.length > 0) {
            console.log(c.cyan(`  待领活动（最高 +${pending.maxPerAccount} 积分/号）：`));
            for (const item of pending.items.slice(0, 5)) {
              console.log(`    · ${item.title} (+${item.reward}) [${item.accounts.join(', ')}]`);
            }
            if (pending.items.length > 5) {
              console.log(c.dim(`    … 另有 ${pending.items.length - 5} 项待领`));
            }
          }
        }
        console.log(c.dim('A 添加    D 移出列表    R 恢复    L 登录    B 刷新余额    S 诊断/目录    Q 退出'));
        const cmd = ((await ask('输入编号切换，或输入字母 > ')) || '').toUpperCase();
        if (!cmd || cmd === 'Q') return;

        try {
          if (cmd === 'B') { forceBalance = true; continue; }

          if (cmd === 'S') {
            console.log(`\n当前默认：${current.name}  (${home(current.id)})`);
            const auth = authMap[current.id];
            console.log(`绑定 UID：${current.boundUid ? uidHint(current.boundUid) : '未锁定'}  |  当前凭据 UID：${auth && auth.ok ? `${uidHint(auth.uid)} (${auth.nickname})` : '无'}`);
            if (auth && auth.ok) {
              console.log(`域名：${auth.domain || '-'}  |  上次刷新：${auth.lastRefresh ? formatLocalTime(auth.lastRefresh) : '-'}  |  过期：${auth.expiresAt ? formatLocalTime(auth.expiresAt) : '-'}`);
              if (auth.logoutMarker) console.log(c.red(`登出标记：存在（${auth.logoutReason || 'logged-out'}）`));
              const probe = probeAuthFile(auth.path);
              if (probe) {
                console.log(`在线探活：${probe.ok ? c.green(`正常（余额 ${probe.remaining}）`) : c.red(`${probe.status}: ${probe.error}`)}`);
              }
            } else {
              console.log(`凭据文件：未就绪 (${profileAuthPath(current.id)})`);
            }
            console.log(describeEnsure(current, states[current.id]));
            const procInfo = detectRunningProcesses();
            printProcessWarnings(procInfo, c, '诊断时');
            if (procInfo.ok && !procInfo.codebuddy.length && !procInfo.conflicts.length) {
              console.log(c.green('进程检查：未发现冲突进程或残留 CodeBuddy 会话。'));
            }
            const lastSignin = readLastSigninSummary();
            if (lastSignin) console.log(`最近签到：${lastSignin}`);
            console.log(`运行日志：${logFile}`);
            continue;
          }

          if (cmd === 'D' || cmd === 'R') {
            const remove = cmd === 'D';
            const list = remove ? visible : db.profiles.filter(p => p.hidden);
            if (!list.length) { console.log(remove ? '没有可移出的账号' : '没有可恢复的账号'); continue; }
            if (!remove) {
              list.forEach((p, i) => {
                const a = authMap[p.id];
                const tag = a && a.ok ? `uid ${uidHint(a.uid)} ${a.nickname}` : '未登录';
                console.log(`${i + 1}. ${p.name}  (${tag})`);
              });
            }
            const p = list[Number(await ask('账号编号 > ')) - 1];
            if (!p) throw Error('无效编号');
            if (p === current) throw Error('请先切换到其他账号');
            if (remove && !(await yes(`移出 ${p.name}？保留本地数据，随时可按 R 恢复 [y/N] `))) continue;
            setHidden(p.id, remove);
            log('INFO', `${remove ? 'Hidden' : 'Restored'} profile: ${p.name} (${p.id})`);
            continue;
          }

          if (cmd === 'A') {
            db = add((await ask('新账号备注（无空格、非符号开头，添加后设为默认）> ')) || '');
          } else if (cmd === 'L') {
            const pick = visible.length > 1 ? await ask('登录账号编号（回车使用当前配置，不切换默认）> ') : '';
            const chosen = pick ? visible[Number(pick) - 1] : current;
            if (!chosen) throw Error('无效编号');
            db = { ...db, active: chosen.id };
          } else {
            const p = visible[Number(cmd) - 1];
            if (!p) throw Error('无效编号');
            db = select(p.id);
          }

          const target = db.profiles.find(p => p.id === db.active);
          const freshAuth = collectAuthState(db.profiles);
          const targetSt = ensureAutoSignin(target, freshAuth.authMap[target.id], freshAuth.conflicts.get(target.id) || null, reg, { allowBind: true });
          const targetBal = findBalance(balRes.accounts, targetSt);

          console.log(`\n当前配置：${c.bold(target.name)}`);
          console.log(describeEnsure(target, targetSt));
          if (targetBal && !targetBal.ok) {
            console.log(c.yellow(`余额/状态：${targetBal.error}`));
          }

          const procInfo = detectRunningProcesses();
          printProcessWarnings(procInfo, c, '切号时');

          launchLogin = cmd === 'L';
          if (launchLogin) {
            console.log(c.cyan('登录提示：请优先在浏览器无痕/隐私窗口打开登录链接，避免 Cookie 自动串成其他账号！'));
            launch = true;
          } else {
            if (isProfileUnhealthy(targetSt, targetBal)) {
              console.log(c.yellow('提醒：该配置当前状态异常，启动后可能需要执行 /login。'));
            }
            launch = await yes('现在启动 CodeBuddy？[Y/N] ');
          }
          break;
        } catch (e) {
          console.log(c.red(e.message));
        }
      }

      if (launch) {
        console.log('提示：首次登录或切换登录身份，请在 CLI 内输入 /login。');
        const post = await launchAndSync(db.active, launchLogin);
        if (post.ensure) {
          console.log('\n' + describeEnsure(post.profile || db.profiles.find(p => p.id === db.active), post.ensure));
          if (post.ensure.blockedReason === 'duplicate_uid') {
            console.log(c.red('请勿让两个配置共享同一账号，建议重启并改用无痕窗口重新 /login 为正确账号。'));
          } else if (post.ensure.blockedReason === 'uid_mismatch' && post.profile && post.auth && post.auth.ok) {
            const okUpdate = await yes(`检测到「${post.profile.name}」登录成了新账号「${post.auth.nickname}」（uid ${uidHint(post.auth.uid)}），是否更新绑定并同步自动签到？[y/N] `);
            if (okUpdate) {
              const fresh = load();
              const fp = fresh.profiles.find(x => x.id === post.profile.id);
              const { authMap, conflicts } = collectAuthState(fresh.profiles);
              if (!fp || conflicts.get(fp.id)) {
                console.log(c.red('该账号与另一个配置撞号，已取消更新绑定。'));
              } else {
                if (!fp || !authMap[fp.id].ok || authMap[fp.id].uid !== post.auth.uid) throw Error('账号已变化，请重试');
                bindIdentity(fp.id, post.auth.uid, post.profile.boundUid);
                fp.boundUid = post.auth.uid;
                const r = ensureAutoSignin(fp, authMap[fp.id], null, loadAutoRegistry(), { allowBind: true, allowUidChange: true });
                console.log(describeEnsure(fp, r));
              }
            } else {
              console.log(c.yellow('已保留原绑定。下次请用正确账号重新 /login。'));
            }
          }
        }
        process.exitCode = post.code;
      }
    } finally {
      rl.close();
    }
  }

  return {
    root,
    profilesFile,
    logFile,
    alertStateFile,
    watchStateFile,
    balanceCacheFile,
    home,
    profileAuthPath,
    load,
    enabled,
    entry,
    log,
    setHidden,
    bindIdentity,
    check,
    select,
    add,
    readProfileAuth,
    loadAutoRegistry,
    parseSigninStatus,
    watchAlerts,
    ensureAutoSignin,
    describeEnsure,
    getBalances,
    checkLowBalance,
    syncProjectLinks,
    collectAuthState,
    run,
    menu,
  };
}

if (require.main === module) {
  const app = createApp();
  const cmd = process.argv[2];
  if (cmd === 'menu') {
    app.menu().catch(e => {
      app.log('ERROR', `menu fatal: ${e && e.stack ? e.stack : e}`);
      console.error(e.message || String(e));
      process.exitCode = 1;
    });
  } else if (cmd === 'doctor') {
    const ready = Boolean(app.entry && path.isAbsolute(app.entry) && fs.existsSync(app.entry));
    process.stdout.write(JSON.stringify({ ok: ready, node: process.version, entry: app.entry || null,
      workspace: fs.existsSync(path.join(app.root, 'workspace')), signinEnabled: app.enabled }));
    if (!ready) process.exitCode = 1;
  } else if (cmd === 'watch') {
    try {
      app.watchAlerts();
    } catch (e) {
      app.log('ERROR', `watch fatal: ${e && e.stack ? e.stack : e}`);
      process.exitCode = 1;
    }
  } else if (cmd === 'set-active') {
    try {
      const targetId = process.argv[3];
      const db = app.select(targetId);
      const target = db.profiles.find(p => p.id === targetId);
      const { authMap, conflicts } = app.collectAuthState(db.profiles);
      const conflictWith = conflicts.get(target.id) || [];
      process.stdout.write(JSON.stringify({
        ok: true,
        active: target.id,
        name: target.name,
        conflictWith,
        loggedIn: Boolean(authMap[target.id] && authMap[target.id].ok),
      }));
    } catch (e) {
      app.log('ERROR', `set-active fatal: ${e && e.stack ? e.stack : e}`);
      process.stdout.write(JSON.stringify({ ok: false, error: e.message || String(e) }));
      process.exitCode = 1;
    }
  } else if (cmd === 'status-json') {
    try {
      const db = app.load();
      const visible = db.profiles.filter(p => !p.hidden);
      const { authMap, conflicts } = app.collectAuthState(db.profiles);
      const reg = app.loadAutoRegistry();
      const signinByAcct = app.parseSigninStatus(reg);
      const force = process.argv.includes('--refresh');
      const cachedOnly = !force && process.argv.includes('--cached');
      const balRes = app.getBalances(force, cachedOnly);
      const counted = new Set();
      let total = 0;
      const rows = visible.map(p => {
        const auth = authMap[p.id];
        const conflictWith = conflicts.get(p.id) || [];
        const st = app.ensureAutoSignin(p, auth, conflictWith.length ? conflictWith : null, reg, { allowBind: false });
        const bal = findBalance(balRes.accounts, st);
        if (bal && bal.ok && !counted.has(st.uid) && Number.isFinite(Number(bal.remaining))) {
          counted.add(st.uid);
          total += Number(bal.remaining);
        }
        const sInfo = st.name && signinByAcct[st.name.toLowerCase()] ? signinByAcct[st.name.toLowerCase()] : null;
        return {
          id: p.id,
          name: p.name,
          active: p.id === db.active,
          loggedIn: Boolean(auth && auth.ok),
          nickname: auth && auth.nickname ? auth.nickname : '',
          blockedReason: st.blockedReason || '',
          conflictWith,
          balanceOk: Boolean(bal && bal.ok && Number.isFinite(Number(bal.remaining))),
          balance: bal && bal.ok && Number.isFinite(Number(bal.remaining)) ? Number(bal.remaining) : null,
          balanceStatus: bal ? String(bal.status || (bal.ok ? 'ok' : 'error')) : '',
          balanceError: bal && !bal.ok ? String(bal.error || '') : '',
          signinEnabled: app.enabled,
          todaySigned: Boolean(sInfo && sInfo.todaySigned),
          streakDays: sInfo && sInfo.streakDays !== null && sInfo.streakDays !== undefined ? sInfo.streakDays : null,
          signinError: Boolean(sInfo && sInfo.needsAttention),
          signinResult: sInfo ? sInfo.result : '',
        };
      });
      const hasAnyBalance = rows.some(r => r.balanceOk);
      const threshold = Number(process.env.CB_BALANCE_ALERT_THRESHOLD) > 0 ? Number(process.env.CB_BALANCE_ALERT_THRESHOLD) : 10;
      process.stdout.write(JSON.stringify({
        ok: true,
        active: db.active,
        total: hasAnyBalance ? Math.round(total * 100) / 100 : null,
        revision: db.revision || 0,
        updatedAt: balRes.ts || 0,
        fromCache: Boolean(balRes.fromCache),
        threshold,
        error: balRes.error || '',
        profiles: rows,
      }));
    } catch (e) {
      app.log('ERROR', `status-json fatal: ${e && e.stack ? e.stack : e}`);
      process.stdout.write(JSON.stringify({ ok: false, error: e.message || String(e) }));
      process.exitCode = 1;
    }
  } else {
    try {
      const db = app.load();
      if (cmd === 'repair') {
        if (!db.profiles.some(p => p.id === process.argv[3] && !p.hidden)) throw Error('账号不可用');
        db.active = process.argv[3];
      }
      if (cmd === 'selected' && db.active !== process.argv[3]) {
        throw Error('默认账号已变化，请重新选择');
      }
      app.run(db, process.argv.slice(['selected','repair'].includes(cmd) ? 4 : 3), cmd === 'repair');
    } catch (e) {
      app.log('ERROR', `run fatal: ${e && e.stack ? e.stack : e}`);
      console.error(e.message || String(e));
      process.exitCode = 1;
    }
  }
} else {
  module.exports = {
    createApp,
    PROFILE_ID_RE,
    ACCOUNT_NAME_RE,
    validateProfileId,
    validateProfileName,
    detectUidConflicts,
    computeLowBalanceState,
    parseSigninLogText,
    aggregatePendingActivities,
    evaluateWatchAlerts,
    isQuickInfoArgs,
    isNonInteractiveArgs,
  };
}
