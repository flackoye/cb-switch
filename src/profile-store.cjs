'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { sleepSync, atomicWriteJson, uidHint } = require('./files.cjs');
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

  return { home, profileAuthPath, readProfileAuth, collectAuthState, load, check, select, add, setHidden, bindIdentity };
}

module.exports = { createProfileStore };
