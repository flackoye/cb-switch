'use strict';
const { preferences } = require('./preferences.cjs');
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { withLock, formatLocalDate, formatLocalTime, atomicWriteJson, uidHint, uidHash, tokenSignature, credentialFingerprint } = require('./files.cjs');
const { ACCOUNT_NAME_RE, RESERVED_ACCOUNT_NAMES, identityReason } = require('./identity.cjs');
const { parseSigninLogText, evaluateWatchAlerts, computeLowBalanceState } = require('./signin-log.cjs');
const { activeCliRejection, isCredentialNewerThan, isCredentialRejected } = require('./status.cjs');
const { scanProfileCliAuthLogs } = require('./cli-auth-log.cjs');

const BALANCE_CACHE_TTL_MS = 30_000;
function snapshotNeeded(auth, binding) {
  if (!binding.exists) return true;
  const registryMatches = Boolean(binding.uid && binding.uid === auth.uid);
  let saved;
  try { saved = JSON.parse(fs.readFileSync(binding.credPath, 'utf8')); }
  catch (e) {
    // Self-heal a corrupted snapshot only when the registry entry already owns this UID.
    return Boolean(e instanceof SyntaxError && registryMatches);
  }
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return registryMatches;
  const savedUid = saved.account?.uid;
  if (!savedUid) return registryMatches;
  if (String(savedUid) !== auth.uid) return false;
  const savedSig = tokenSignature(saved.auth?.accessToken);
  if (!savedSig) return registryMatches;
  const previous = Number(saved.auth?.lastRefreshTime) || 0;
  const currentRefresh = Number(auth.lastRefresh) || 0;
  if (previous > 0 && currentRefresh > 0 && previous !== currentRefresh) return currentRefresh > previous;
  if (previous === 0 && currentRefresh > 0) return true;
  if (auth.mtimeMs <= binding.credMtimeMs) return false;
  let current;
  try { current = JSON.parse(fs.readFileSync(auth.path, 'utf8')); }
  catch { return false; }
  const currentSig = tokenSignature(current?.auth?.accessToken);
  return String(current?.account?.uid) === auth.uid && Boolean(currentSig && currentSig !== savedSig);
}

function readCredMeta(filePath) {
  if (!filePath) return null;
  try {
    const d = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const uid = String(d?.account?.uid || '');
    const lastRefreshMs = Number(d?.auth?.lastRefreshTime) || 0;
    const fingerprint = credentialFingerprint(uid, lastRefreshMs, d?.auth?.accessToken);
    return uid ? { uid, lastRefreshMs, fingerprint } : null;
  } catch {
    return null;
  }
}

function sameRequestCredential(before, after, uid) {
  return Boolean(before?.fingerprint && before.uid === uid && after?.uid === uid &&
    before.fingerprint === after.fingerprint);
}

function createWorkBuddy({ opts, root, binDir, mode, fileCfg, log, readProfileAuth, home, listVisibleProfiles }) {
  const enabled = mode !== 'off';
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
  const rejectionsFile = opts.rejectionsFile || path.join(binDir, 'auth-rejections.json');

  function readAuthRejections() {
    try {
      const data = JSON.parse(fs.readFileSync(rejectionsFile, 'utf8'));
      return data && data.rejections && typeof data.rejections === 'object' && !Array.isArray(data.rejections)
        ? data.rejections
        : {};
    } catch {
      return {};
    }
  }

  function recordAuthRejection(uid, info) {
    const key = uidHash(uid);
    const rejectedAtMs = Number(info?.rejectedAtMs) || 0;
    if (!key || rejectedAtMs <= 0) return;
    const entry = {
      rejectedAtMs,
      lastRefreshMs: Number(info.lastRefreshMs) || 0,
      fingerprint: String(info.fingerprint || ''),
      source: String(info.source || 'unknown'),
      http: Number(info.http) || 401,
    };
    try {
      fs.mkdirSync(path.dirname(rejectionsFile), { recursive: true });
      withLock(rejectionsFile, log, () => {
        const cur = readAuthRejections();
        const prev = cur[key];
        if (prev && prev.rejectedAtMs > entry.rejectedAtMs && prev.fingerprint === entry.fingerprint) return;
        if (prev && prev.rejectedAtMs > entry.rejectedAtMs && prev.lastRefreshMs >= entry.lastRefreshMs) return;
        cur[key] = entry;
        atomicWriteJson(rejectionsFile, { schemaVersion: 1, rejections: cur });
      });
    } catch (e) {
      log('WARN', `Save auth rejection failed: ${e.message}`);
    }
  }

  function clearAuthRejection(uid, meta, okAtMs) {
    const key = uidHash(uid);
    if (!key || !fs.existsSync(rejectionsFile)) return;
    try {
      withLock(rejectionsFile, log, () => {
        const cur = readAuthRejections();
        const prev = cur[key];
        if (!prev) return;
        if (meta?.source === 'cli_log') {
          if (prev.source !== 'cli_log' || prev.rejectedAtMs > okAtMs) return;
          delete cur[key];
          atomicWriteJson(rejectionsFile, { schemaVersion: 1, rejections: cur });
          return;
        }
        const okRefresh = Number(meta?.lastRefreshMs ?? meta?.lastRefresh) || 0;
        const okFp = String(meta?.fingerprint || '');
        const sameCred = Boolean(okFp && prev.fingerprint && okFp === prev.fingerprint);
        const newerCred = okRefresh > 0 && okRefresh > (prev.lastRefreshMs || 0);
        if ((sameCred || newerCred || okRefresh > prev.rejectedAtMs) && okAtMs >= prev.rejectedAtMs) {
          delete cur[key];
          atomicWriteJson(rejectionsFile, { schemaVersion: 1, rejections: cur });
        }
      });
    } catch (e) {
      log('WARN', `Clear auth rejection failed: ${e.message}`);
    }
  }

  function scanCliAuthLogs(profiles, options = {}) {
    const out = {};
    if (typeof home !== 'function') return out;
    const list = Array.isArray(profiles) ? profiles : (typeof listVisibleProfiles === 'function' ? listVisibleProfiles() : []);
    for (const p of list) {
      if (!p || p.hidden || !p.id) continue;
      const summary = scanProfileCliAuthLogs(home(p.id), options);
      out[p.id] = summary;
      if (options.persistRejections && summary.latestRefreshOk && !activeCliRejection(summary)) {
        const auth = readProfileAuth(p.id);
        const prev = auth?.uid && readAuthRejections()[uidHash(auth.uid)];
        if (prev?.source === 'cli_log') clearAuthRejection(auth.uid, { source:'cli_log' }, summary.latestRefreshOk.tsMs);
      }
      if (options.persistRejections && activeCliRejection(summary)) {
        const auth = readProfileAuth(p.id);
        if (auth && auth.ok && auth.uid && !isCredentialNewerThan(auth, auth.uid, summary.latestRejection.tsMs)) {
          recordAuthRejection(auth.uid, {
            rejectedAtMs: summary.latestRejection.tsMs,
            lastRefreshMs: auth.lastRefresh || 0,
            fingerprint: auth.fingerprint || '',
            source: 'cli_log',
            http: 401,
          });
        }
      }
    }
    return out;
  }

  function rejectionForSync(p, auth, binding, reg, options) {
    const cliSummary = options.cliAuthSummary ?? scanCliAuthLogs([p])[p.id];
    const rejections = options.rejections || readAuthRejections();
    const stored = rejections[uidHash(auth.uid)];
    if (stored && isCredentialRejected(auth, stored, cliSummary)) {
      return { source: stored.source || 'auth_rejected', rejectedAtMs: stored.rejectedAtMs };
    }
    if (activeCliRejection(cliSummary) && !isCredentialNewerThan(auth, auth.uid, cliSummary.latestRejection.tsMs)) {
      return { source: 'cli_log', rejectedAtMs: cliSummary.latestRejection.tsMs };
    }
    if (binding) {
      const signin = options.signinByAcct ?? parseSigninStatus(reg);
      const info = signin[String(binding.name || '').toLowerCase()];
      const rejected = info?.result === 'AUTH_REJECTED' || Number(info?.http) === 401;
      if (rejected && !isCredentialNewerThan(auth, auth.uid, info.tsMs)) {
        const meta = readCredMeta(binding.credPath);
        if (meta && meta.uid === auth.uid) {
          const sameFp = Boolean(meta.fingerprint && auth.fingerprint && meta.fingerprint === auth.fingerprint);
          const notNewer = (Number(auth.lastRefresh) || 0) <= (meta.lastRefreshMs || 0);
          if (sameFp || notNewer) return { source: 'signin_log', rejectedAtMs: info.tsMs };
        } else {
          return { source: 'signin_log', rejectedAtMs: info.tsMs };
        }
      }
    }
    return null;
  }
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
            last_code:a.last_code,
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
      if (r.error || r.status !== 0) return { ok: false, msg: r.error ? r.error.message : '绑定进程异常退出' };
      const lines = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
      let obj = null;
      for (let i = lines.length - 1; i >= 0; i--) {
        try { obj = JSON.parse(lines[i]); break; } catch {}
      }
      if (obj && obj.result === 'BOUND') return { ok: true, obj };
      const msg = obj ? (obj.report || obj.result || '绑定失败') : '绑定失败';
      return { ok: false, msg };
    } catch (e) {
      return { ok: false, msg: e.message };
    }
  }

  function ensureAutoSignin(p, authInput, conflictWith, regInput, options = {}) {
    const auth = authInput || readProfileAuth(p.id);
    const reason = identityReason(p, auth, conflictWith);
    const reg = regInput || loadAutoRegistry();
    const allowBind = mode === 'auto' && options.allowBind !== false;

    if (p.hidden) {
      return { loggedIn: auth.ok, linked: false, error: null, created: false, changed: false, uid: auth.uid || '', nickname: auth.nickname || '', skipped: 'hidden' };
    }
    const offline = !enabled || (mode === 'auto' && !fs.existsSync(signinPy));

    const byBoundUid = p.boundUid ? reg.accounts.find(a => a.uid && a.uid === p.boundUid) : null;
    const byUid = auth.ok && reg.accounts.find(a => a.uid === auth.uid);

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

    if (reason === 'duplicate_uid') {
      const msg = `与「${conflictWith.join('、')}」登录了同一账号（uid ${uidHint(auth.uid)}），已阻止覆盖签到快照`;
      log('WARN', `Duplicate UID blocked for profile=${p.name} uid=${uidHint(auth.uid)} conflicts=${conflictWith.join(',')}`);
      return {
        loggedIn: true,
        uid: auth.uid,
        nickname: auth.nickname,
        linked: !!(byUid),
        name: (byUid || {}).name || '',
        created: false,
        changed: false,
        blockedReason: 'duplicate_uid',
        conflictWith,
        error: msg,
      };
    }

    if (reason === 'logged_out') {
      const msg = `检测到登出标记（${auth.logoutReason || 'logged-out'}），已阻止同步`;
      return {
        loggedIn: false,
        uid: auth.uid,
        nickname: auth.nickname,
        linked: !!(byUid),
        name: (byUid || {}).name || '',
        created: false,
        changed: false,
        blockedReason: 'logged_out',
        logoutMarker: true,
        logoutReason: auth.logoutReason,
        error: msg,
      };
    }

    if (reason === 'expired') {
      const expStr = formatLocalTime(auth.expiresAt).slice(0, 16);
      const ref = byUid;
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

    if (reason === 'uid_mismatch') {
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
    const binding = byUid;
    if (binding) {
      let changed = false;
      let error = null;
      if (mode === 'auto' && auth.hasAccessToken && !auth.refreshExpired && snapshotNeeded(auth, binding)) {
        const rejectInfo = rejectionForSync(p, auth, binding, reg, options);
        if (rejectInfo) {
          const msg = '当前凭据已被拒绝 (401)，已阻止同步签到快照';
          log('WARN', `Blocked syncing rejected credential profile=${p.name} source=${rejectInfo.source}`);
          return {
            loggedIn: true,
            uid: auth.uid,
            nickname: auth.nickname,
            linked: true,
            name: binding.name,
            needsSync: false,
            changed: false,
            created: false,
            blockedReason: 'auth_rejected',
            error: msg,
            lastResult: binding.last_result,
            lastRunAt: binding.last_run_at,
          };
        }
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

    if (mode === 'read') return { loggedIn:true, uid:auth.uid, linked:false, skipped:'read' };

    const rejectInfo = rejectionForSync(p, auth, null, reg, options);
    if (rejectInfo) {
      log('WARN', `Blocked initial bind for rejected credential profile=${p.name} source=${rejectInfo.source}`);
      return {
        loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: false,
        created: false, changed: false, blockedReason: 'auth_rejected',
        error: '当前凭据已被拒绝 (401)，已阻止同步签到快照',
      };
    }

    // 新 UID 首次绑定：先检查名字是否和另一个不同 UID 冲突
    let bindName = String(p.originalName || p.name || '').trim();
    if (!ACCOUNT_NAME_RE.test(bindName) || RESERVED_ACCOUNT_NAMES.has(bindName.toLowerCase())) {
      bindName = `acct-${String(p.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`;
    }
    const nameCollision = reg.accounts.find(a => a.name.toLowerCase() === bindName.toLowerCase() && a.uid && a.uid !== auth.uid);
    if (nameCollision) {
      const msg = `自动签到已有同名账号「${nameCollision.name}」（uid ${uidHint(nameCollision.uid)}），已阻止覆盖`;
      log('WARN', `Name collision blocked for profile=${p.name}: existing=${nameCollision.name}`);
      return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: false, name: bindName, created: false, changed: false, blockedReason: 'name_collision', error: msg };
    }
    if (!allowBind) {
      return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: false, name: bindName, needsSync: true, created: false, changed: false, error: null };
    }
    const targetName = bindName;
    if(!auth.hasAccessToken || auth.refreshExpired) return {linked:false,uid:auth.uid,error:'登录凭据不完整或已过期'};
    const r = runBind(targetName, auth.path, false);
    if (r.ok) {
      const boundName = (r.obj && r.obj.account) || targetName;
      log('INFO', `Created signin binding for profile=${p.name} -> signin=${boundName} uid=${uidHint(auth.uid)}`);
      return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: true, name: boundName, changed: true, created: true, error: null };
    }
    log('ERROR', `Initial bind failed for profile=${p.name}: ${r.msg}`);
    return { loggedIn: true, uid: auth.uid, nickname: auth.nickname, linked: false, name: targetName, created: false, changed: false, error: r.msg };
  }

  function readBalanceCache() {
    try {
      const c = JSON.parse(fs.readFileSync(balanceCacheFile, 'utf8'));
      if (c && Array.isArray(c.accounts) && Number(c.ts) > 0) return c;
    } catch {}
    return null;
  }

  function checkLowBalance(list, registryOk) {
    const { threshold, notifications } = preferences(fileCfg);
    if (!notifications) return;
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
      if (!key) continue;
      if (!a.last_run_at && !a.last_result) continue;
      const date = String(a.last_run_at || '').slice(0, 10);
      const result = String(a.last_result || '').toUpperCase();
      const isOk = result === 'CLAIMED' || result === 'ALREADY';
      // A successful idle poll can update the registry without appending a log.
      const previous=byAcct[key];
      if(previous) {
        const tsMs=Date.parse(a.last_run_at);
        if(isOk && a.last_code===0 && tsMs>previous.tsMs && date===today) {
          byAcct[key]={...previous,tsMs,date,ts:formatLocalTime(tsMs),result,
            todaySigned:true,needsAttention:false,code:0,http:null,report:''};
        }
        continue;
      }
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
    if (mode !== 'auto' || !preferences(fileCfg).notifications) return { alerts: 0, checked: 0 };
    const reg = loadAutoRegistry();
    const signinByAcct = parseSigninStatus(reg);
    for (const a of reg.accounts || []) {
      const info = signinByAcct[String(a.name || '').toLowerCase()];
      const rejected = info && (info.result === 'AUTH_REJECTED' || Number(info.http) === 401);
      if (rejected && a.uid) {
        const meta = readCredMeta(a.credPath);
        // A later snapshot cannot identify the credential used by an earlier scheduled run.
        if (!meta?.fingerprint || meta.uid !== a.uid || !info.tsMs ||
            a.credMtimeMs > info.tsMs || meta.lastRefreshMs > info.tsMs) continue;
        recordAuthRejection(a.uid, {
          rejectedAtMs: info.tsMs || Date.now(),
          lastRefreshMs: meta?.lastRefreshMs || 0,
          fingerprint: meta?.fingerprint || '',
          source: 'signin_log',
          http: 401,
        });
      }
    }
    const visible = typeof listVisibleProfiles === 'function' ? listVisibleProfiles() : [];
    const cliMap = scanCliAuthLogs(visible, { persistRejections: true });
    const cliAuthAlerts = [];
    for (const p of visible) {
      const summary = cliMap[p.id];
      if (!activeCliRejection(summary)) continue;
      const auth = readProfileAuth(p.id);
      if (auth?.ok && auth.uid && isCredentialNewerThan(auth, auth.uid, summary.latestRejection.tsMs)) continue;
      cliAuthAlerts.push({
        profileId: p.id,
        name: p.name,
        firstRejection: summary.firstRejection,
        latestRejection: summary.latestRejection,
        rejectedCount: summary.rejectedCount,
        crossSiteDetected: summary.crossSiteDetected,
        cooldownSkipCount: summary.cooldownSkipCount,
      });
    }
    const balanceCache = readBalanceCache();
    let prevWatch = null;
    try { prevWatch = JSON.parse(fs.readFileSync(watchStateFile, 'utf8')); } catch {}
    const nowMs = Date.now();
    const { nextWatch, toasts, mergedBalances } = evaluateWatchAlerts(
      prevWatch, signinByAcct, balanceCache, reg.accounts, nowMs, cliAuthAlerts
    );
    for (const t of toasts) {
      log('WARN', `Watch alert: [${t.title}] ${t.message}`);
      showToast(t.message, t.title);
    }
    if (mergedBalances.length > 0) checkLowBalance(mergedBalances, false);
    try { atomicWriteJson(watchStateFile, nextWatch); } catch (e) { log('ERROR', `Save watch state failed: ${e.message}`); }
    return { alerts: toasts.length, checked: Object.keys(signinByAcct).length };
  }

  function getBalances(force, cachedOnly, targets) {
    const cached = readBalanceCache();
    if (cachedOnly || mode === 'read' || (!enabled && !force)) {
      return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, fromCache: true };
    }
    if (!force && cached && Date.now() - cached.ts < BALANCE_CACHE_TTL_MS) {
      return { accounts: cached.accounts, ts: cached.ts, fromCache: true };
    }
    if (enabled && !fs.existsSync(signinPy)) return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, fromCache: true, error: '缺少签到组件' };
    if (!fs.existsSync(balanceHelper)) {
      return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, error: '缺少 cb_balance.py' };
    }
    try {
      const direct = !enabled;
      const listIn = direct ? targets() : null;
      if (direct && !listIn.length) throw Error('没有可查询的账号，请先登录并检查账号身份');
      const inputs = direct ? listIn : loadAutoRegistry().accounts;
      const capture = entries => new Map(entries.map(x => [x.uid, readCredMeta(direct ? x.path : x.credPath)]));
      const before = capture(inputs);
      const r = cp.spawnSync(pythonExe(), direct ? [balanceHelper,'--profiles'] : [balanceHelper], {
        input:direct ? JSON.stringify(listIn) : undefined, encoding:'utf8', timeout:30_000, windowsHide:true
      });
      if (r.error?.code==='ENOENT') throw Error('刷新积分需要 Python 3.10 或更高版本');
      if (r.error) throw r.error;
      if (r.status !== 0) throw Error('余额查询进程异常退出');
      const lines = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const obj = JSON.parse(lines[lines.length - 1] || '{}');
      const after = capture(direct ? listIn : loadAutoRegistry().accounts);
      const list = (Array.isArray(obj.accounts) ? obj.accounts : []).map(row => {
        const uid = row.uid;
        if (uid && (before.has(uid) || after.has(uid)) &&
            !sameRequestCredential(before.get(uid), after.get(uid), uid) &&
            (row.ok || row.status === 'auth_rejected' || Number(row.http) === 401)) {
          return { uid, name: row.name, ok: false, status: 'pending', error: '凭据已变化，请重新刷新' };
        }
        return row;
      });
      const registryOk = obj.registry_ok === true;
      const now = Date.now();
      if (!registryOk) throw Error(obj.error || '无法读取签到清单');
      for (const row of list) {
        if (row.status !== 'network' || !row.uid) continue;
        const last = cached && cached.accounts.find(b => b.uid === row.uid && b.ok);
        if (last) {
          row.ok = true;
          row.remaining = last.remaining;
          row.stale = true;
          row.sampledAt = last.sampledAt || cached.ts;
        }
      }
      try { atomicWriteJson(balanceCacheFile, { ts: now, accounts: list }); }
      catch (e) { log('WARN', 'Write balance cache failed: ' + e.message); }
      for (const row of list) {
        const meta = before.get(row.uid);
        if (!sameRequestCredential(meta, after.get(row.uid), row.uid)) continue;
        if (row.status === 'auth_rejected' || Number(row.http) === 401) {
          recordAuthRejection(row.uid, {
            rejectedAtMs: now,
            lastRefreshMs: meta?.lastRefreshMs || 0,
            fingerprint: meta?.fingerprint || '',
            source: 'balance_probe',
            http: 401,
          });
        } else if (row.ok && !row.stale) {
          clearAuthRejection(row.uid, meta, now);
        }
      }
      if (enabled) checkLowBalance(list, true);
      return { accounts: list, ts: now, fromCache: false, error: obj.error || null };
    } catch (e) {
      log('ERROR', `Balance query failed: ${e.message}`);
      return { accounts: cached ? cached.accounts : [], ts: cached ? cached.ts : 0, fromCache: true, error: e.message };
    }
  }

  function probeAuthFile(authPath) {
    if (mode !== 'auto' || !fs.existsSync(signinPy) || !fs.existsSync(balanceHelper) || !fs.existsSync(authPath)) return null;
    try {
      const meta = readCredMeta(authPath);
      const r = cp.spawnSync(pythonExe(), [balanceHelper, '--probe-file', authPath], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
      const lines = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean);
      const obj = JSON.parse(lines[lines.length - 1] || '{}');
      const result = Array.isArray(obj.accounts) && obj.accounts[0] ? obj.accounts[0] : null;
      if (result) {
        const uid = String(result.uid || meta?.uid || '');
        if (!sameRequestCredential(meta, readCredMeta(authPath), uid)) {
          return { uid, ok: false, status: 'pending' };
        }
        if (uid && (result.status === 'auth_rejected' || Number(result.http) === 401)) {
          recordAuthRejection(uid, {
            rejectedAtMs: Date.now(),
            lastRefreshMs: meta?.lastRefreshMs || 0,
            fingerprint: meta?.fingerprint || '',
            source: 'balance_probe',
            http: 401,
          });
        } else if (uid && result.ok) {
          clearAuthRejection(uid, meta, Date.now());
        }
      }
      return result;
    } catch (e) {
      log('WARN', `Probe auth file failed: ${e.message}`);
      return null;
    }
  }

  function readLastSigninSummary() {
    try {
      if (!enabled) return '';
      const lines = readSigninLogTail().trim().split(/\r?\n/).filter(Boolean);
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

  return { loadAutoRegistry, ensureAutoSignin, getBalances, watchAlerts, probeAuthFile,
    parseSigninStatus, readLastSigninSummary, checkLowBalance, alertStateFile, watchStateFile,
    balanceCacheFile, rejectionsFile, readAuthRejections, recordAuthRejection, clearAuthRejection,
    scanCliAuthLogs, autoDir, pythonExe };
}

module.exports = { createWorkBuddy, snapshotNeeded };
