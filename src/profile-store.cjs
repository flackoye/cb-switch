'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { withLock, atomicWriteJson, uidHint } = require('./files.cjs');
const { validateProfileName, validateProfileId, detectUidConflicts, assertIdentity } = require('./identity.cjs');

const AUTH_RELATIVE = ['AppData', 'Local', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'Tencent-Cloud.coding-copilot.info'];

function createProfileStore({ root, profilesFile, log }) {
  const home = id => path.join(root, id);
  const profileAuthPath = id => path.join(home(id), ...AUTH_RELATIVE);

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
        hasAccessToken:typeof a.accessToken==='string' && !!a.accessToken.trim(),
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

  function mutate(change) {
    return withLock(profilesFile, log, () => {
      const db = load();
      const previous = JSON.stringify(db);
      change(db);
      if (JSON.stringify(db) !== previous) {
        db.revision = (db.revision || 0) + 1;
        atomicWriteJson(profilesFile + '.bak', JSON.parse(previous));
        atomicWriteJson(profilesFile, db);
      }
      return db;
    });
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

  return { home, profileAuthPath, readProfileAuth, collectAuthState, load, check, select, add, setHidden, bindIdentity, canBind, captureFirst, rename, move, mapProject };
}

module.exports = { createProfileStore };
