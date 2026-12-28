'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const readline = require('node:readline');

const { preferences, settingsMenu } = require('./preferences.cjs');
const { createProfileStore } = require('./profile-store.cjs');
const { createWorkBuddy } = require('./workbuddy.cjs');
const { uidHint, uidHash, formatLocalTime } = require('./files.cjs');
const { PROFILE_ID_RE, ACCOUNT_NAME_RE, validateProfileId, validateProfileName, detectUidConflicts, assertIdentity, identityReason } = require('./identity.cjs');
const { parseSigninLogText, aggregatePendingActivities, evaluateWatchAlerts, computeLowBalanceState } = require('./signin-log.cjs');
const { findBalance, summarize } = require('./status.cjs');
const ISOLATED_ENV_KEYS = new Set(['USERPROFILE', 'HOME', 'CODEBUDDY_CONFIG_DIR', 'WORKBUDDY_CONFIG_DIR']);

const LOG_MAX_BYTES = 256 * 1024;
const { TOKEN_KEYS: AUTH_TOKEN_ENV_KEYS } = require('./migration.cjs');

function readJsonSafe(filePath) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return null; }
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

function createApp(opts = {}) {
  const root = opts.root || path.dirname(__dirname);
  const binDir = opts.binDir || path.join(root, 'bin');
  const configPath = path.join(binDir, 'config.json');
  const initialConfig = opts.config || readJsonSafe(configPath);
  const configValid = !fs.existsSync(configPath) || Boolean(initialConfig && typeof initialConfig === 'object' && !Array.isArray(initialConfig));
  const fileCfg = configValid && initialConfig || {};
  function requireConfig() {
    if (!configValid) throw Error('bin/config.json 无法读取，请先修复配置');
  }
  const mode = preferences(fileCfg).signinMode;
  const enabled = mode !== 'off';
  const profilesFile = opts.profilesFile || fileCfg.profilesFile || path.join(root, 'profiles.json');
  const prefixes = [path.join(path.dirname(root), 'CodeBuddy'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'npm'),
    path.dirname(process.execPath), ...(process.env.PATH || '').split(path.delimiter)];
  const defaultEntry = prefixes.filter(p => p && path.isAbsolute(p))
    .map(p => path.join(p, 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'))
    .find(p => fs.existsSync(p));
  const entry = opts.entry || process.env.CB_CODEBUDDY_ENTRY || fileCfg.codebuddyEntry || defaultEntry;
  const logFile = opts.logFile || path.join(binDir, 'switch.log');
  const projectsBaseOverride = opts.projectsBase || null;
  const origHome = process.env.USERPROFILE || os.homedir();

  const stability=require('./stability.cjs');
  const sessions=stability.sessions(root,log);
  const store = createProfileStore({ root, profilesFile, log });
  const { home, profileAuthPath, readProfileAuth, collectAuthState, load, check, select, add, setHidden, bindIdentity } = store;
  const AUTH_TOKEN_ENV_KEYS_UPPER = new Set(AUTH_TOKEN_ENV_KEYS.map(k => k.toUpperCase()));
  const adapter = createWorkBuddy({
    opts, root, binDir, mode, fileCfg, log, readProfileAuth, home,
    listVisibleProfiles: () => {
      try { return load().profiles.filter(p => !p.hidden); }
      catch { return []; }
    },
  });
  const { loadAutoRegistry, ensureAutoSignin, getBalances, watchAlerts, probeAuthFile,
    parseSigninStatus, readLastSigninSummary, checkLowBalance, alertStateFile,
    watchStateFile, balanceCacheFile, rejectionsFile, readAuthRejections, scanCliAuthLogs } = adapter;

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

  function describeEnsure(p, st) {
    if (mode === 'off' && !st.blockedReason) return '自动签到未启用';
    if (st.skipped === 'read') return '只读模式 · 未关联签到';
    if (st.blockedReason === 'duplicate_uid') return `⚠ 撞号告警：${st.error}`;
    if (st.blockedReason === 'uid_mismatch') return `⚠ 身份不符：${st.error}`;
    if (st.blockedReason === 'name_collision') return `⚠ 同名冲突：${st.error}`;
    if (st.blockedReason === 'auth_rejected') return `⚠ 凭据被拒：${st.error}`;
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

  function formatHealthTag(row, c) {
    const labels = { duplicate_uid:'撞号', uid_mismatch:'身份不符', invalid_auth:'凭据损坏',
      logged_out:'已登出', expired:'已过期', not_logged_in:'未登录', name_collision:'签到同名冲突' };
    if (row.blockedReason) return c.red(labels[row.blockedReason] || row.blockedReason);
    if (row.balanceOk) {
      const label = (row.stale ? '缓存余额 ' : '余额 ') + row.balance;
      return row.low || row.stale ? c.yellow(label) : c.green(label);
    }
    if (row.balanceStatus) return c.yellow(row.balanceError || row.balanceStatus);
    return c.green('已登录');
  }

  function isProfileUnhealthy(st, bal) {
    if (st.blockedReason) return true;
    if (!st.loggedIn) return true;
    if (bal && (bal.status === 'auth_rejected' || bal.status === 'expired' || bal.status === 'mismatch')) return true;
    return false;
  }

  function formatSigninTag(row, c) {
    if (!row.signinEnabled) return c.dim('签到未启用');
    const label = row.todaySigned ? '今日已签' : '今日未签';
    if (['expired','logged_out','invalid_auth'].includes(row.blockedReason))
      return c.red('● 登录失效 · 请重新登录');
    if (row.blockedReason) return c.red('● '+label+' · 请核对账号');
    if (row.signinPending) return c.yellow('● '+label+' · 凭据已更新，等待复检');
    if (row.signinError) return c.red('● '+label+(row.signinResult==='AUTH_REJECTED'?' · 签到认证被拒':' · 签到检查异常'));
    const text = '● '+label + (row.streakDays != null ? ' · 连签 '+row.streakDays+' 天' : '');
    return row.todaySigned ? c.green(text) : c.yellow(text);
  }

  function balanceTargets(db,authMap,conflicts) {
    return db.profiles.filter(p=>!p.hidden && !identityReason(p,authMap[p.id],conflicts.get(p.id)))
      .map(p=>({uid:authMap[p.id].uid,path:profileAuthPath(p.id)}));
  }

  function cliEnvironment(dir, env = { ...process.env }) {
    for (const key of Object.keys(env)) {
      const upper = key.toUpperCase();
      if (AUTH_TOKEN_ENV_KEYS_UPPER.has(upper) || (env !== process.env && ISOLATED_ENV_KEYS.has(upper))) {
        delete env[key];
      }
    }
    Object.assign(env, {
      USERPROFILE: dir,
      HOME: dir,
      CODEBUDDY_CONFIG_DIR: path.join(dir, '.codebuddy'),
      WORKBUDDY_CONFIG_DIR: path.join(dir, '.workbuddy'),
    });
    return env;
  }

  function isolated(id) {
    requireConfig();
    load(); // Validate the original Windows home before choosing a repair target.
    if(!entry || !path.isAbsolute(entry) || !fs.existsSync(entry))
      throw Error('未找到官方 CodeBuddy CLI，请检查 codebuddyEntry');
    return stability.loginIsolated({root,store,id,entry,env:cliEnvironment,sessions,log});
  }

  function onlineCheck(id) {
    requireConfig();
    const db=load();
    const p=db.profiles.find(x=>x.id===id && !x.hidden);
    const {authMap,conflicts}=collectAuthState(db.profiles);
    const auth=authMap[id];
    if(!p || !store.canBind(auth,conflicts.get(id)) || identityReason(p,auth,conflicts.get(id)))
      return '本地身份异常或登录已过期，请先在账号管理中登录修复';
    const result=probeAuthFile(auth.path);
    const after=readProfileAuth(id);
    if(result?.status==='pending' || after.uid!==auth.uid || after.mtimeMs!==auth.mtimeMs || after.logoutMarker)
      return '检查期间登录状态有变化，请重新检查';
    if(!result) return '未能检查，请确认已安装签到组件和 Python';
    if(result.uid && String(result.uid)!==auth.uid) return '查询身份不符，请核对账号';
    if(result.ok) return '余额接口接受了当前登录，不代表已有对话已切换';
    if(result.status==='auth_rejected' || result.http===401)
      return '余额接口拒绝当前登录，请在账号管理中登录修复，再新建对话';
    return '余额查询未成功，请稍后重试，暂时无法判断登录是否有效';
  }

  function syncSnapshots() {
    requireConfig();
    if(mode!=='auto') return;
    const db=load();
    const {authMap,conflicts}=collectAuthState(db.profiles);
    const reg=loadAutoRegistry();
    const signinByAcct=parseSigninStatus(reg);
    const cliAuthByProfile=scanCliAuthLogs(db.profiles.filter(p=>!p.hidden),{persistRejections:true});
    const rejections=readAuthRejections();
    for(const p of db.profiles) {
      if(p.hidden || !store.canBind(authMap[p.id],conflicts.get(p.id)) ||
        identityReason(p,authMap[p.id],conflicts.get(p.id))) continue;
      const result=ensureAutoSignin(p,authMap[p.id],null,reg,{
        allowBind:true, rejections, cliAuthSummary:cliAuthByProfile[p.id], signinByAcct,
      });
      if(result.error) log('WARN','签到同步未完成 profile='+p.id+' reason='+(result.blockedReason||'error'));
    }
  }

  function status(force, cachedOnly) {
    if(force && !cachedOnly) syncSnapshots();
    requireConfig();
    const balances = getBalances(force, cachedOnly,()=>{
      const before=load();
      const {authMap,conflicts}=collectAuthState(before.profiles);
      return balanceTargets(before,authMap,conflicts);
    });
    // Read identities after the potentially slow network operation.
    const db = load();
    const visible = db.profiles.filter(p => !p.hidden);
    const { authMap, conflicts } = collectAuthState(db.profiles);
    const reg = loadAutoRegistry();
    const signinByAcct = parseSigninStatus(reg);
    const cliAuthByProfile = scanCliAuthLogs(visible, { persistRejections: Boolean(force && !cachedOnly) });
    const rejectionsByUidHash = readAuthRejections();
    const states = {};
    for (const p of visible) {
      states[p.id] = ensureAutoSignin(p, authMap[p.id], conflicts.get(p.id), reg, {
        allowBind: false, rejections: rejectionsByUidHash, cliAuthSummary: cliAuthByProfile[p.id], signinByAcct,
      });
    }
    return summarize(db, authMap, conflicts, states, balances, signinByAcct, mode, fileCfg, {
      cliAuthByProfile, rejectionsByUidHash, uidHash,
    });
  }

  function doctor() {
    let ready = false;
    try { ready = Boolean(entry && path.isAbsolute(entry) && fs.statSync(entry).isFile()); }
    catch (e) { if (e.code !== 'ENOENT') log('WARN', 'Entry check: ' + e.code); }
    return { ok:configValid && ready && Number(process.versions.node.split('.')[0]) >= 18, configValid,
      node:process.execPath, version:process.version, entry:entry || null,
      workspace:fs.existsSync(path.join(root,'workspace')), signinMode:mode,
      signinAvailable:enabled && fs.existsSync(path.join(adapter.autoDir,'signin.py')),
      python:mode === 'auto' ? adapter.pythonExe() : null };
  }

  function syncProjectLinks(db) {
    if (db.originalHome) return; // Keep isolated histories out of the adopted environment.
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
        const label = String(p.originalName || p.name || p.id).replace(/[\\/:*?"<>|\s]+/g, '_');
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
            if (linkStat) continue; // Never replace links owned by other installations.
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

  function run(db, args, standalone = true) {
    check(db.active);
    requireConfig();
    if (!entry || !path.isAbsolute(entry) || !fs.existsSync(entry)) {
      throw Error('未找到官方 CodeBuddy CLI，请安装或在 bin/config.json 指定 codebuddyEntry');
    }
    const quick = isQuickInfoArgs(args);
    const nonInteractive = isNonInteractiveArgs(args);

    if (!quick) {
      sessions.enter(db.active,false);
      log('INFO','CLI 启动 profile='+db.active+' pid='+process.pid);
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
        } else if (mode === 'auto' && checkOnly.needsSync) {
          const synced = ensureAutoSignin(activeProfile, auth, conflictWith, reg, { allowBind: true });
          if (synced.error && (!nonInteractive || process.stderr.isTTY)) {
            process.stderr.write(`[CB Switch] ${describeEnsure(activeProfile, synced)}\n`);
          }
        }
      }
    }

    if (!quick) {
      syncProjectLinks(db);
      const p=db.profiles.find(x=>x.id===db.active);
      if (standalone && p && !p.boundUid) {
        const initial=readProfileAuth(p.id);
        const startedEmpty=!initial.exists && !initial.logoutMarker;
        // Also cover direct codebuddy / ACP launches with no parent terminal.
        if(startedEmpty || p.firstLoginPending===true){
          function observe(){
            try {
              const auth=readProfileAuth(p.id);
              if (!store.canBind(auth)) return;
              const fresh=load();
              const current=fresh.profiles.find(x=>x.id===p.id);
              if(current && !current.hidden && !current.boundUid)
                store.captureFirst(current,auth,collectAuthState(fresh.profiles).conflicts.get(p.id),startedEmpty);
              clearInterval(timer);
              process.off('exit',observe);
            } catch(e){ log('WARN','首次登录身份未保存：'+e.message); }
          }
          const timer=setInterval(observe,2500);
          timer.unref();
          process.once('exit',observe);
          if(initial.ok) observe();
        }
      }
    }
    const env = process.env;
    const dir = home(db.active);
    const cwdResolved = path.resolve(process.cwd()).toLowerCase();
    if (!store.isNative(db.active) && origHome && cwdResolved === path.resolve(origHome).toLowerCase()) {
      const ws = path.join(root, 'workspace');
      if (fs.existsSync(ws)) process.chdir(ws);
    }
    if (!store.isNative(db.active)) cliEnvironment(dir,env);
    process.argv = [process.execPath, entry, ...args];
    require(entry);
  }

  function printProcessWarnings(procInfo, c, contextLabel, emit = console.log) {
    if (!procInfo || !procInfo.ok) return;
    if (procInfo.conflicts.length > 0) {
      const names = [...new Set(procInfo.conflicts.map(x => `${x.name}(PID ${x.pid})`))].join(', ');
      emit(c.red(`⚠ 高危提醒：检测到 ${names} 正在运行！与 CLI 共用账号并刷新令牌可能导致 401 吊销。`));
    }
    if (procInfo.codebuddy.length > 0) {
      const pids = procInfo.codebuddy.map(x => x.pid).join(', ');
      emit(c.yellow(`提示：${contextLabel}检测到 ${procInfo.codebuddy.length} 个运行中的 CodeBuddy 进程（PID ${pids}）。旧会话不会自动切号，建议关闭旧会话或重启 Orca，避免并发刷新。`));
    }
  }

  async function launchAndSync(id, loginFlow) {
    fs.mkdirSync(path.join(root, 'workspace'), { recursive: true });
    if(loginFlow) {
      try {
        if(!await isolated(id)) return {code:0,notice:'登录已取消，原账号未变'};
        const fresh=load();
        const profile=fresh.profiles.find(x=>x.id===id && !x.hidden);
        if(!profile) return {code:1,notice:'账号已隐藏或移除'};
        const {authMap,conflicts}=collectAuthState(fresh.profiles);
        const auth=authMap[id];
        const ensure=ensureAutoSignin(profile,auth,conflicts.get(id),loadAutoRegistry(),{allowBind:true});
        return {code:0,profile,auth,ensure};
      } catch(e) {return {code:1,notice:e.message};}
    }
    const startAuth=readProfileAuth(id);
    const startMtime = startAuth.ok ? startAuth.mtimeMs : 0;
    const child = cp.spawn(process.execPath, [__filename,'selected',id], {
      stdio:'inherit',cwd:path.join(root,'workspace')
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
        store.captureFirst(prof,st,null,!startAuth.exists && !startAuth.logoutMarker);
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
        store.captureFirst(prof,st,conflictWith,!startAuth.exists && !startAuth.logoutMarker);
        const res = ensureAutoSignin(prof, st, conflictWith, reg, { allowBind: true });
        post.profile = prof;
        post.auth = st;
        post.ensure = res;
      }
    } catch (e) {
      log('ERROR', `Post-exit sync failed: ${e.message}`);
    }
    return post;
  }

  function projectAccount(db, cwd) {
    const dir = path.resolve(cwd).toLowerCase().replace(/[\\/]+$/, '') + path.sep;
    const rule = (db.projects || []).filter(x => dir.startsWith(x.dir.toLowerCase()))
      .sort((a,b) => b.dir.length - a.dir.length)[0];
    if (!rule) return db.active;
    if (!db.profiles.some(p => p.id === rule.id && !p.hidden)) throw Error('项目绑定账号已隐藏或移除，请在「设置 → 项目绑定」中修改');
    return rule.id;
  }

  function menuData(forceBalance, localOnly=false) {
    requireConfig();
    let db = load();
    let {authMap,conflicts}=collectAuthState(db.profiles);
    if (!localOnly) {
      // Recover a first login if the CLI was closed before its exit handler ran.
      const before=db;
      for(const p of before.profiles) {
        db=store.captureFirst(p,authMap[p.id],conflicts.get(p.id)) || db;
      }
      if(db!==before) ({authMap,conflicts}=collectAuthState(db.profiles));
    }
    const visible = db.profiles.filter(p => !p.hidden);
    const current = visible.find(p => p.id === db.active);
    const reg = loadAutoRegistry();
    const signinByAcct = parseSigninStatus(reg);
    const cliAuthByProfile = scanCliAuthLogs(visible, { persistRejections: !localOnly && forceBalance });
    const rejectionsByUidHash = readAuthRejections();
    const states = {};
    for (const p of visible) {
      states[p.id] = ensureAutoSignin(p, authMap[p.id], conflicts.get(p.id) || null, reg, {
        allowBind: !localOnly, rejections: rejectionsByUidHash, cliAuthSummary: cliAuthByProfile[p.id], signinByAcct,
      });
    }
    const balRes = getBalances(forceBalance, localOnly,()=>balanceTargets(db,authMap,conflicts));
    const latestRejections = readAuthRejections();

    const snapshot = summarize(db, authMap, conflicts, states, balRes, signinByAcct, mode, fileCfg, {
      cliAuthByProfile, rejectionsByUidHash: latestRejections, uidHash,
    });
    const linkedNames = Object.values(states).filter(st => st.linked).map(st => st.name);
    const unbound=visible.filter(p=>!p.boundUid && store.canBind(authMap[p.id],conflicts.get(p.id)));
    return { db, visible, current, authMap, reg, states, balRes, signinByAcct, cliAuthByProfile, snapshot, linkedNames, unbound };
  }

  function diagnostics({current, authMap, states, cliAuthByProfile}, c, emit, localOnly=false) {
    emit(JSON.stringify(doctor(), null, 2));
    emit(`\n检查账号：${current.name}  (${home(current.id)})`);
    const auth = authMap[current.id];
    emit(`绑定 UID：${current.boundUid ? uidHint(current.boundUid) : '未锁定'}  |  当前凭据 UID：${auth && auth.ok ? `${uidHint(auth.uid)} (${auth.nickname})` : '无'}`);
    if (auth && auth.ok) {
      emit(`域名：${auth.domain || '-'}  |  上次刷新：${auth.lastRefresh ? formatLocalTime(auth.lastRefresh) : '-'}  |  过期：${auth.expiresAt ? formatLocalTime(auth.expiresAt) : '-'}`);
      if (auth.logoutMarker) emit(c.red(`登出标记：存在（${auth.logoutReason || 'logged-out'}）`));
      const probe = !localOnly && probeAuthFile(auth.path);
      if (probe) {
        emit(`在线探活：${probe.ok ? c.green(`正常（余额 ${probe.remaining}）`) : c.red(`${probe.status}: ${probe.error}`)}`);
      }
    } else {
      emit(`凭据文件：未就绪 (${profileAuthPath(current.id)})`);
    }
    emit(describeEnsure(current, states[current.id]));
    const cliSummary = cliAuthByProfile && cliAuthByProfile[current.id];
    if (cliSummary && cliSummary.scannedFiles > 0) {
      if (cliSummary.latestRejection) {
        const firstTs = cliSummary.firstRejection ? formatLocalTime(cliSummary.firstRejection.tsMs) : '-';
        const lastTs = formatLocalTime(cliSummary.latestRejection.tsMs);
        emit(`CLI 日志认证：检测到 ${cliSummary.rejectedCount} 次 401（首次 ${firstTs}，最近 ${lastTs}，crossSite=${cliSummary.crossSiteDetected ? '是' : '否'}，冷却跳过 ${cliSummary.cooldownSkipCount} 次）`);
      } else {
        emit(`CLI 日志认证：已扫描 ${cliSummary.scannedFiles} 个近期日志，未见 401${cliSummary.crossSiteDetected ? '（检测到跨站域名差异）' : ''}`);
      }
    }
    const procInfo = detectRunningProcesses();
    printProcessWarnings(procInfo, c, '诊断时', emit);
    if (procInfo.ok && !procInfo.codebuddy.length && !procInfo.conflicts.length) {
      emit(c.green('进程检查：未发现冲突进程或残留 CodeBuddy 会话。'));
    }
    const lastSignin = !localOnly && readLastSigninSummary();
    if (lastSignin) emit(`最近签到：${lastSignin}`);
    emit(`运行日志：${logFile}`);
  }

  function terminalContext() {
    const plain = makeColors(false);
    return {
      preview:false, onlineCheck, store, menuData, doctor, launchAndSync, sessions, entryStatus:()=>stability.entryStatus(binDir), describeEnsure, uidHint,
      prefs:preferences(fileCfg),
      health:row => formatHealthTag(row, plain),
      signin:row => formatSigninTag(row, plain),
      unchanged:() => JSON.stringify(readJsonSafe(configPath) || {}) === JSON.stringify(fileCfg),
      save:(key,value) => require('./preferences.cjs').changeSetting(configPath,log,key,value),
      warnings:emit => printProcessWarnings(detectRunningProcesses(), plain, '切号时', emit),
      diagnose:(data,emit) => diagnostics(data,plain,emit,true),
      activities:data => process.env.CB_SHOW_ACTIVITIES === '1'
        ? aggregatePendingActivities(data.signinByAcct,data.linkedNames).items : []
    };
  }

  async function menu() {
    if (process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== 'dumb') {
      return require('./terminal.cjs').start(() => createApp(opts).terminalContext(), process.argv.slice(3));
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const lines = rl[Symbol.asyncIterator]();
    try {
      let session = { menuSession };
      let direct = process.argv[3];
      while (await session.menuSession(lines,direct)) {
        session = createApp(opts);
        direct = false;
      }
    } finally { rl.close(); }
  }

  async function menuSession(lines, direct) {
    const c = makeColors(process.stdout.isTTY && !process.env.NO_COLOR);
    requireConfig();
    const ask = async msg => {
      process.stdout.write(msg);
      const ans = await lines.next();
      return ans.done ? null : ans.value.trim();
    };
    const yes = async q => /^y$/i.test((await ask(q)) || '');

    if (direct) {
      try {
        if (direct === 'settings') await settingsMenu(ask, fileCfg, configPath, log);
        if (direct === 'rename') {
          const db = load();
          const target = db.profiles.find(x => x.id === process.argv[4] && !x.hidden);
          if (!target) throw Error('账号已隐藏或移除');
          const name = await ask(target.name + ' · 新备注（回车取消）> ');
          if (name) store.rename(target.id, db.revision, name);
        }
      }
      catch (e) { console.log(c.red(e.message)); }
      return true;
    }
    let launch = false;
    let launchLogin = false;
    let db;

    let forceBalance = false;
    while (true) {
      const data = menuData(forceBalance);
      forceBalance = false;
      const { visible, current, authMap, reg, states, balRes, signinByAcct, snapshot, linkedNames } = data;
      db = data.db;
      const totalText = snapshot.total !== null ? '总积分 ' + snapshot.total + '（计入 ' + snapshot.counted + ' 个账号）' : '';
      const signText = snapshot.linked ? '今日已签 ' + snapshot.signed + '/' + snapshot.linked : '';
      const poolSummary = [totalText, signText].filter(Boolean).join(' · ');
      const cacheTag = balRes.fromCache && snapshot.counted ? c.dim('（缓存）') : '';
      console.log(`\n${c.bold('CodeBuddy 账号管理')}    ${c.cyan('*')} 当前默认配置${poolSummary ? `    ${c.green(poolSummary)}` : ''}${cacheTag}`);
      snapshot.profiles.forEach((row, i) => {
        console.log((i+1) + '. ' + (row.active ? c.cyan('* ') : '  ') + row.name + ' | ' +
          formatHealthTag(row, c) + ' | ' + formatSigninTag(row, c));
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
      console.log(c.dim('N 改名    M 排序    P 项目绑定    K 设置'));
      const cmd = ((await ask('输入编号切换，或输入字母 > ')) || '').toUpperCase();
      if (!cmd || cmd === 'Q') return;
      if (JSON.stringify(readJsonSafe(configPath) || {}) !== JSON.stringify(fileCfg)) {
        console.log(c.yellow('设置已在其他窗口更新，请重新选择'));
        return true;
      }

      try {
        if (cmd === 'K') {
          if (await settingsMenu(ask,fileCfg,configPath,log)) return true;
          continue;
        }
        if (cmd === 'N' || cmd === 'M') {
          const index = await ask('账号编号（回车取消）> ');
          if (!index) continue;
          const selected = visible[Number(index)-1];
          if (!selected) throw Error('账号编号无效');
          const value = await ask(selected.name + (cmd === 'N' ? ' · 新备注 > ' : ' · 移到第几位 > '));
          if (!value) continue;
          if (cmd === 'N') store.rename(selected.id,db.revision,value);
          else store.move(selected.id,db.revision,Number(value));
          continue;
        }
        if (cmd === 'P') {
          const rules = db.projects || [];
          rules.forEach((rule,i) => {
            const target = db.profiles.find(p => p.id === rule.id);
            console.log((i+1)+'. '+rule.dir+' → '+(target ? target.name + (target.hidden ? '（隐藏）' : '') : '不可用'));
          });
          const input = await ask('粘贴项目完整路径，或输入 -编号 解除绑定（回车返回）> ');
          if (!input) continue;
          if (/^-\d+$/.test(input)) {
            const rule = rules[-Number(input)-1];
            if (!rule) throw Error('绑定编号无效');
            store.mapProject(rule.dir,null,db.revision);
          } else {
            const target = visible[Number(await ask('绑定到账号编号 > '))-1];
            if (!target) throw Error('账号编号无效');
            store.mapProject(input.replace(/^"|"$/g,''),target.id,db.revision);
          }
          console.log('项目绑定已更新 · 仅影响新启动的 CLI');
          continue;
        }
        if (cmd === 'B') { forceBalance = true; continue; }

        if (cmd === 'S') {
          diagnostics(data, c, console.log);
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
      if(post.notice) console.log(post.notice);
      if (post.ensure) {
        console.log('\n' + describeEnsure(post.profile || db.profiles.find(p => p.id === db.active), post.ensure));
        if (post.ensure.blockedReason === 'duplicate_uid') {
          console.log(c.red('请勿让两个配置共享同一账号，建议重启并改用无痕窗口重新 /login 为正确账号。'));
        } else if(post.ensure.blockedReason==='uid_mismatch') console.log('身份不符，请使用登录修复');
      }
      process.exitCode = post.code;
    }
  }

  return {
    root,
    terminalContext,
    menuSession,
    projectAccount,
    profilesFile,
    logFile,
    alertStateFile,
    watchStateFile,
    balanceCacheFile,
    rejectionsFile,
    cliEnvironment,
    home,
    profileAuthPath,
    load, isolated, syncSnapshots,
    status,
    doctor,
    enabled,
    entry,
    log,
    setHidden,
    bindIdentity,
    check,
    select(id) {
      requireConfig();
      return select(id);
    },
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

function main() {
  const app = createApp();
  const cmd = process.argv[2];
  if (cmd === 'menu') {
    app.menu().catch(e => {
      app.log('ERROR', `menu fatal: ${e && e.stack ? e.stack : e}`);
      console.error(e.message || String(e));
      process.exitCode = 1;
    });
  } else if(cmd==='sync-snapshots') {
    try { app.syncSnapshots(); } catch(e){ app.log('ERROR',e.message);process.exitCode=1; }
  } else if (cmd === 'doctor') {
    const report = app.doctor();
    process.stdout.write(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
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
      const force = process.argv.includes('--refresh');
      process.stdout.write(JSON.stringify(app.status(force, !force && process.argv.includes('--cached'))));
    } catch (e) {
      app.log('ERROR', `status-json fatal: ${e && e.stack ? e.stack : e}`);
      process.stdout.write(JSON.stringify({ ok: false, error: e.message || String(e) }));
      process.exitCode = 1;
    }
  } else {
    try {
      const db = app.load();
      if (cmd === 'run') db.active = app.projectAccount(db,process.cwd());
      if (cmd === 'repair') {
        if (!db.profiles.some(p => p.id === process.argv[3] && !p.hidden)) throw Error('账号不可用');
        db.active = process.argv[3];
      }
      if (cmd === 'selected' && db.active !== process.argv[3]) {
        throw Error('默认账号已变化，请重新选择');
      }
      // A running pre-fix parent can still pass /login as an initial chat prompt.
      const args = process.argv.slice(['selected','repair'].includes(cmd) ? 4 : 3);
      if (cmd === 'repair' && args.length === 1 && args[0] === '/login') args.pop();
      if(cmd==='repair' && !args.length) app.isolated(db.active).catch(e=>{
        console.error(e.message);
        process.exitCode=1;
      });
      else app.run(db, args, cmd==='run');
    } catch (e) {
      app.log('ERROR', `run fatal: ${e && e.stack ? e.stack : e}`);
      console.error(e.message || String(e));
      process.exitCode = 1;
    }
  }
}

if(require.main===module) {
  try {
    const bin=process.argv[2]==='run'?require('./stability.cjs').managedBin(__dirname):__dirname;
    if(bin.toLowerCase()===__dirname.toLowerCase()) main();
    else {
      process.argv[1]=path.join(bin,'buddy.cjs');
      require(process.argv[1]).main();
    }
  } catch(e) {console.error(e.message);process.exitCode=1;}
} else {
  module.exports = {
    main, createApp,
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
