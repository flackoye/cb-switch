'use strict';
const path = require('node:path');

const PROFILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;
const RESERVED_PROFILE_IDS = new Set(['bin', 'workspace', 'backups', 'workbuddy-auto-signin']);
// 与 workbuddy-auto-signin/signin.py 的 ACCOUNT_NAME_RE 保持完全一致
const ACCOUNT_NAME_RE = /^[0-9A-Za-z\u4e00-\u9fff][0-9A-Za-z\u4e00-\u9fff._-]{0,31}$/;
const RESERVED_ACCOUNT_NAMES = new Set(['current', 'client']);
function validateProfileId(id, rootDir) {
  if (typeof id !== 'string' || !PROFILE_ID_RE.test(id) || id === '.' || id === '..') return false;
  if (id.endsWith('.') || /^(con|aux|prn|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(id) || RESERVED_PROFILE_IDS.has(id.toLowerCase())) return false;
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
    return { ok: false, error: '备注已存在，已移出列表的账号可在「账号管理」中恢复' };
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
  // A logged-out profile can still own the identity being used elsewhere.
  for (const p of profiles) {
    const uid=authMap[p.id]?.uid;
    if (!uid) continue;
    const owners=profiles.filter(x=>x.id!==p.id && x.boundUid===uid);
    if (owners.length) conflicts.set(p.id,[...new Set([...(conflicts.get(p.id)||[]),...owners.map(x=>x.name)])]);
  }
  return conflicts;
}

function assertIdentity(p, auth, conflict) {
  const reason = identityReason(p, auth, conflict);
  if (reason === 'duplicate_uid') throw Error('账号撞号，请在终端「账号管理」中选择「登录修复」');
  if (reason === 'uid_mismatch') throw Error('身份与绑定不符，请在「账号管理」中选择「登录修复」');
  if (reason === 'invalid_auth' || reason === 'logged_out') throw Error('凭据无法读取，请在「账号管理」中选择「登录修复」');
}


function identityReason(p, auth, conflicts) {
  if (conflicts && conflicts.length) return 'duplicate_uid';
  if (auth.logoutMarker) return 'logged_out';
  if (!auth.ok) return auth.exists ? 'invalid_auth' : 'not_logged_in';
  if (p.boundUid && auth.uid !== p.boundUid) return 'uid_mismatch';
  if (auth.expired) return 'expired';
  return '';
}

module.exports = { PROFILE_ID_RE, ACCOUNT_NAME_RE, RESERVED_ACCOUNT_NAMES, validateProfileId, validateProfileName, detectUidConflicts, identityReason, assertIdentity };
