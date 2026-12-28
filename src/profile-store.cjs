'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { withLock, atomicWriteJson, uidHint, tokenSignature, credentialFingerprint } = require('./files.cjs');
const { validateProfileName, validateProfileId, detectUidConflicts, assertIdentity } = require('./identity.cjs');

const { AUTH_RELATIVE, localHome, same } = require('./migration.cjs');

function createProfileStore({ root, profilesFile, log }) {
  // The CLI overrides USERPROFILE in this process after selecting an isolated profile.
  const initialHome = process.env.USERPROFILE;
  let originalHome;
  const isNative = id => id==='native' && !!originalHome;
  const home = id => isNative(id) ? originalHome : path.join(root, id);
  const profileAuthPath = id => path.join(home(id), ...AUTH_RELATIVE);

  function readProfileAuth(id,parsed) {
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
      const d = parsed ?? JSON.parse(fs.readFileSync(p, 'utf8'));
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
      const lastRefresh = Number(a.lastRefreshTime) || 0;
      const tokenSig = tokenSignature(a.accessToken);
      return {
        ok: true,
        path: p,
        exists: true,
        mtimeMs: st.mtimeMs,
        uid: String(acc.uid),
        hasAccessToken: Boolean(tokenSig),
        tokenSig,
        fingerprint: credentialFingerprint(acc.uid, lastRefresh, a.accessToken),
        nickname: String(acc.nickname || uidHint(acc.uid)),
        domain: String(a.domain || ''),
        lastRefresh,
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

  function load() {
    const db = JSON.parse(fs.readFileSync(profilesFile, 'utf8'));
    if (!db || !Array.isArray(db.profiles)) throw Error('账号清单格式无效');
    if (db.originalHome !== undefined && (typeof db.originalHome !== 'string' ||
        !path.isAbsolute(db.originalHome) || !same(db.originalHome,localHome(initialHome)) ||
        !db.profiles.some(p=>p?.id==='native'))) throw Error('本机账号所属的 Windows 用户目录已变化，已停止访问');
    originalHome = db.originalHome ? localHome(initialHome) : null;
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
    if (isNative(id)) return; // Only the verified Windows home may reuse custom config links.
    for (const dir of [home(id), path.join(home(id), '.codebuddy')]) {
      let st;
      try { st = fs.lstatSync(dir); } catch { throw Error(`目录不存在: ${dir}`); }
      if (!st.isDirectory() || st.isSymbolicLink()) {
        throw Error(`目录为链接或非普通目录，已停止: ${dir}`);
      }
    }
  }

  function mutate(change,rollback,options={}) {
    return withLock(profilesFile, log, () => {
      const db = load();
      const previous = JSON.stringify(db);
      try {
        change(db);
        if (JSON.stringify(db) !== previous) {
          db.revision = (db.revision || 0) + 1;
          atomicWriteJson(profilesFile + '.bak', JSON.parse(previous));
          atomicWriteJson(profilesFile, db);
        }
        return db;
      } catch(e) {
        rollback?.();
        throw e;
      }
    }, options.lockTimeoutMs);
  }

  function select(id) {
    const updated=mutate(db => {
      const p = db.profiles.find(x => x.id === id && !x.hidden);
      if (!p) throw Error('账号不存在或已隐藏');
      check(id);
      const { authMap, conflicts } = collectAuthState(db.profiles);
      assertIdentity(p, authMap[id], conflicts.get(id));
      db.active = id;
    });
    log('INFO','切换默认账号 profile='+id);
    return updated;
  }

  function setHidden(id, hidden) {
    return mutate(db => {
      const p = db.profiles.find(x => x.id === id);
      if (!p || db.active === id) throw Error('账号不存在或已是当前账号');
      p.hidden = hidden;
    });
  }

  // Keep the old file in memory only. Never publish an unchecked browser login.
  // After the first valid save, allow strictly newer same-UID refreshes to stay in sync.
  function prepareLogin(id) {
    const original=load().profiles.find(x=>x.id===id && !x.hidden);
    const target=profileAuthPath(id);
    if(!original) throw Error('账号不可用');
    const snapshot=()=>[target,target+'.logged-out'].map(file=>{
      try { return fs.readFileSync(file,'base64'); }
      catch(e){ if(e.code!=='ENOENT') throw e; return null; }
    });
    const before=snapshot();
    let lastSaved=null;
    const tagged=(message,code)=>{
      const err=Error(message);
      err.code=code;
      return err;
    };
    return (tempId,final=true)=>{
      let payload;
      try { payload=JSON.parse(fs.readFileSync(profileAuthPath(tempId),'utf8')); }
      catch(e) {
        if(lastSaved) return false;
        if(e.code==='ENOENT' || (!final && (e instanceof SyntaxError || ['EPERM','EACCES','EBUSY'].includes(e.code)))) return false;
        throw tagged('无法读取新登录，原账号未变','CB_LOGIN_UNREADABLE');
      }
      const staged=payload && readProfileAuth(tempId,payload);
      if(!canBind(staged)) {
        if(lastSaved || !final) return false;
        throw tagged('新登录无效或已过期，未更新账号','CB_LOGIN_INVALID');
      }
      if(lastSaved) {
        if(staged.uid!==lastSaved.uid) {
          log('WARN','隔离登录保存后检测到不同身份，已保留首次已保存凭据 profile='+id);
          return false;
        }
        const refreshMs=Number(staged.lastRefresh)||0;
        const sig=staged.tokenSig || tokenSignature(payload?.auth?.accessToken);
        if(lastSaved.refreshMs>0 && refreshMs===0) return false;
        const isNewer=(refreshMs>lastSaved.refreshMs) ||
          (refreshMs===lastSaved.refreshMs && Boolean(sig) && sig!==lastSaved.sig);
        if(!isNewer) return false;
        let replaced=false;
        const prevSnap=lastSaved.snapshot;
        const lockOpts={lockTimeoutMs:final?3000:200};
        mutate(db=>{
          check(id);
          const p=db.profiles.find(x=>x.id===id && !x.hidden);
          if(!p || p.boundUid!==lastSaved.uid || snapshot().some((v,i)=>v!==prevSnap[i])) return;
          fs.mkdirSync(path.dirname(target),{recursive:true});
          atomicWriteJson(target,payload);
          replaced=true;
          lastSaved={uid:staged.uid,refreshMs,sig,snapshot:snapshot()};
        },()=>{
          if(replaced) {
            if(prevSnap[0]===null) fs.rmSync(target,{force:true});
            else fs.writeFileSync(target,Buffer.from(prevSnap[0],'base64'));
            if(prevSnap[1]===null) fs.rmSync(target+'.logged-out',{force:true});
            else fs.writeFileSync(target+'.logged-out',Buffer.from(prevSnap[1],'base64'));
          }
        },lockOpts);
        return replaced;
      }
      let replaced=false;
      mutate(db=>{
          check(id);
          const p=db.profiles.find(x=>x.id===id && !x.hidden);
          if(!p || p.boundUid!==original.boundUid || p.name!==original.name ||
             snapshot().some((v,i)=>v!==before[i])) throw tagged('登录期间账号已变化，未覆盖，请重试','CB_LOGIN_CONFLICT');
          const {authMap}=collectAuthState(db.profiles);
          const owner=db.profiles.find(x=>x.id!==id &&
            (x.boundUid===staged.uid || authMap[x.id].uid===staged.uid));
          if(owner) throw tagged('扫码账号已属于「'+owner.name+'」，原登录已保留','CB_LOGIN_UID_MISMATCH');
          const expected=p.boundUid || authMap[id].uid;
          if(expected && expected!==staged.uid) throw tagged('与原账号不符，已保留原登录。换账号请使用「添加账号」','CB_LOGIN_UID_MISMATCH');
          fs.mkdirSync(path.dirname(target),{recursive:true});
          atomicWriteJson(target,payload);
          replaced=true;
          if(before[1]!==null) fs.unlinkSync(target+'.logged-out');
          p.boundUid=staged.uid;
          delete p.firstLoginPending;
      },()=>{
        if(replaced) {
          if(before[0]===null) fs.rmSync(target,{force:true});
          else fs.writeFileSync(target,Buffer.from(before[0],'base64'));
          if(before[1]!==null) fs.writeFileSync(target+'.logged-out',Buffer.from(before[1],'base64'));
        }
      },{lockTimeoutMs:final?3000:200});
      lastSaved={
        uid:staged.uid,
        refreshMs:Number(staged.lastRefresh)||0,
        sig:staged.tokenSig || tokenSignature(payload?.auth?.accessToken),
        snapshot:snapshot(),
      };
      return true;
    };
  }

  function canBind(auth, conflict) {
    return !!(auth?.ok && auth.hasAccessToken && auth.uid && !auth.expired && !auth.refreshExpired && !auth.logoutMarker && !conflict?.length);
  }

  function bindIdentity(id, expected, previous, revision) {
    return mutate(db => {
      const p = db.profiles.find(x => x.id === id && !x.hidden);
      const { authMap, conflicts } = collectAuthState(db.profiles);
      const auth = authMap[id];
      if (!p || !canBind(auth,conflicts.get(id)) || auth.uid!==expected ||
          (revision!==undefined && (db.revision||0)!==revision)) throw Error('账号或登录状态已变化，请重新确认');
      if (p.boundUid===expected) return;
      if (p.boundUid!==previous) throw Error('原绑定已变化，请重新确认');
      check(id);
      p.boundUid = expected;
      delete p.firstLoginPending;
    });
  }

  function captureFirst(p,auth,conflict,startedEmpty=false) {
    if (!p || p.hidden || p.boundUid || !(p.firstLoginPending===true || startedEmpty) ||
        !canBind(auth,conflict)) return false;
    const db=bindIdentity(p.id,auth.uid,p.boundUid);
    p.boundUid=auth.uid;
    delete p.firstLoginPending;
    return db;
  }

  function edit(id, revision, change) {
    return mutate(db => {
      const p = db.profiles.find(x => x.id === id && !x.hidden);
      if (!p || (db.revision || 0) !== (revision || 0)) throw Error('清单已变化，请按新编号操作');
      change(db, p);
    });
  }

  function reservedNames(db, except) {
    return db.profiles.filter(p => p.id !== except)
      .flatMap(p => p.originalName ? [p, { name:p.originalName }] : [p]);
  }

  function rename(id, revision, newName) {
    return edit(id, revision, (db, p) => {
      const result = validateProfileName(newName, reservedNames(db, id));
      if (!result.ok) throw Error(result.error);
      // Both the project links and the upstream account key must survive a local rename.
      p.originalName ??= p.name;
      p.name = result.name;
    });
  }

  function move(id, revision, position) {
    return edit(id, revision, (db, p) => {
      const visible = db.profiles.filter(x => !x.hidden);
      if (!Number.isInteger(position) || position < 1 || position > visible.length) throw Error('位置无效');
      visible.splice(visible.indexOf(p), 1);
      visible.splice(position - 1, 0, p);
      let index = 0;
      db.profiles = db.profiles.map(x => x.hidden ? x : visible[index++]);
    });
  }

  function mapProject(folder, id, revision) {
    if (!path.isAbsolute(folder)) throw Error('请粘贴项目的完整路径');
    const dir = path.normalize(folder).replace(/[\\/]+$/, '') + path.sep;
    return mutate(db => {
      if ((db.revision || 0) !== (revision || 0)) throw Error('清单已变化，请重试');
      const others = (db.projects || []).filter(x => x.dir.toLowerCase() !== dir.toLowerCase());
      if (id) {
        if (!fs.statSync(dir).isDirectory()) throw Error('项目目录不存在');
        const profile = db.profiles.find(p => p.id === id && !p.hidden);
        if (!profile) throw Error('账号不可用');
        check(id);
        const {authMap,conflicts} = collectAuthState(db.profiles);
        assertIdentity(profile,authMap[id],conflicts.get(id));
        others.push({dir,id});
      }
      db.projects = others;
    });
  }

  function add(rawName,activate=true) {
    return mutate(db => {
      const v = validateProfileName(rawName, reservedNames(db));
      if (!v.ok) throw Error(v.error);
      const id = 'id-' + crypto.randomUUID().replaceAll('-', '');
      fs.mkdirSync(home(id));
      fs.mkdirSync(path.join(home(id), '.codebuddy'));
      db.profiles.push({ id, name: v.name, firstLoginPending:true });
      if(activate) db.active = id;
    });
  }

  function collectAuthState(profiles) {
    const authMap = {};
    for (const p of profiles) authMap[p.id] = readProfileAuth(p.id);
    const conflicts = detectUidConflicts(profiles, authMap);
    return { authMap, conflicts };
  }

  return { isNative, prepareLogin, home, profileAuthPath, readProfileAuth, collectAuthState, load, check, select, add, setHidden, bindIdentity, canBind, captureFirst, rename, move, mapProject };
}

module.exports = { createProfileStore };
