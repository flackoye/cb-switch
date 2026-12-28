'use strict';
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
}

function uidHash(uid) {
  return uid ? crypto.createHash('sha256').update('cb-uid:' + String(uid)).digest('hex').slice(0, 24) : '';
}

function tokenSignature(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? 'p:' + crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 32) : '';
  }
  if (value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).sort().join(',') === '$wbEncrypted,envelope' &&
      value.$wbEncrypted === 1 && typeof value.envelope === 'string' && value.envelope.trim()) {
    return 'e:' + crypto.createHash('sha256').update(value.envelope).digest('hex').slice(0, 32);
  }
  return '';
}

function credentialFingerprint(uid, lastRefresh, tokenValue) {
  const sig = tokenSignature(tokenValue);
  if (!uid || !sig) return '';
  return crypto.createHash('sha256')
    .update(String(uid) + '\0' + String(Number(lastRefresh) || 0) + '\0' + sig)
    .digest('hex')
    .slice(0, 32);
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

// Publish a non-empty directory. A stale owner can only remove its own unique marker.
function withLock(file, log, action, timeoutMs = 3000) {
  const lock = file + '.lock';
  const owner = process.pid + '-' + crypto.randomUUID();
  const stage = lock + '.' + owner;
  const deadline = Date.now() + (Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000);
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, owner), '');
  let held = false;
  try {
    for (;;) {
      try { fs.renameSync(stage, lock); held = true; break; }
      catch (e) {
        if (!['EEXIST','ENOTEMPTY','EPERM','EACCES','EBUSY'].includes(e.code)) throw e;
        if (Date.now() >= deadline) {
          const busy = Error('其他进程正在写入配置，请稍后重试');
          busy.code = 'CB_LOCK_BUSY';
          throw busy;
        }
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
    return action();
  } finally {
    const dir = held ? lock : stage;
    fs.unlinkSync(path.join(dir, owner));
    try { fs.rmdirSync(dir); } catch (e) {
      if (!['ENOENT','ENOTEMPTY'].includes(e.code)) log('WARN', 'Lock cleanup: ' + e.code);
    }
  }
}

module.exports = { withLock, uidHint, uidHash, tokenSignature, credentialFingerprint, formatLocalTime, formatLocalDate, atomicWriteJson };
