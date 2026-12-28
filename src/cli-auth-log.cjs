'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MAX_FILES = 6;
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_EVENTS = 20;
const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;
const LINE_PREFIX_RE = /^\[(\d{4})[\/-](\d{2})[\/-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?\]\s+\[(Info|Warning|Error|Debug|Trace)\]\s+\[pid=(\d+)\]\s+(.*)$/;
const KIND_RE = /\bkind=([A-Za-z0-9_-]{1,24})\b/;
const RETRY_RE = /\bretry=(true|false)\b/;
const PRESERVED_RE = /\bsessionPreserved=(true|false)\b/;
const PUBLISHED_RE = /\bsessionPublished=(true|false)\b/;
const STATUS_CODE_RE = /\bstatus code\s+(401|403)\b/i;
const STATUS_EQ_RE = /\b(?:httpStatus|http_status_code|status)["']?\s*[:=]\s*(401|403)\b/i;

function parseCliTimestamp(match) {
  const [, y, mo, d, h, mi, s, msRaw] = match;
  const ms = msRaw ? Number(msRaw.padEnd(3, '0').slice(0, 3)) : 0;
  const dt = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), ms);
  const tsMs = dt.getTime();
  if (!Number.isFinite(tsMs) || tsMs <= 0) return null;
  const pad = n => String(n).padStart(2, '0');
  return {
    tsMs,
    ts: `${y}-${mo}-${d} ${pad(h)}:${pad(mi)}:${pad(s)}`,
  };
}

function readTailUtf8(filePath, maxBytes) {
  const st = fs.lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink()) return null;
  if (st.size <= maxBytes) return fs.readFileSync(filePath, 'utf8');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const read = fs.readSync(fd, buf, 0, maxBytes, st.size - maxBytes);
    const raw = buf.subarray(0, read).toString('utf8');
    const nl = raw.indexOf('\n');
    return nl >= 0 ? raw.slice(nl + 1) : raw;
  } finally {
    fs.closeSync(fd);
  }
}

// Extract strictly redacted auth/401 metadata. Never emit raw log lines, tokens, URLs, prompts or UIDs.
function parseCliAuthLogText(text, state) {
  const ctx = state || {
    events: [],
    rejections: [],
    latestRefreshOk: null,
    cooldownSkipCount: 0,
    crossSiteDetected: false,
    crossSiteByPid: new Map(),
    lastRefreshHttpByPid: new Map(),
  };
  const lines = String(text || '').split(/\r?\n/);
  for (const rawLine of lines) {
    if (!rawLine || rawLine.length > 64 * 1024) continue;
    const m = LINE_PREFIX_RE.exec(rawLine);
    if (!m) continue;
    const stamp = parseCliTimestamp(m);
    if (!stamp) continue;
    const pid = Number(m[9]) || 0;
    const body = m[10];
    const { ts, tsMs } = stamp;

    const pushEvent = (evt) => {
      ctx.events.push(evt);
      if (evt.httpStatus === 401) ctx.rejections.push(evt);
    };

    if (/\[AuthRefresh\]\s+endpoint\b.*mismatches session domain\b/i.test(body)) {
      ctx.crossSiteDetected = true;
      ctx.crossSiteByPid.set(pid, tsMs);
      pushEvent({
        ts, tsMs, event: 'auth_refresh_cross_site', module: 'AuthenticationManager',
        httpStatus: null, crossSite: true, kind: '', retry: null, sessionPreserved: null, pid,
      });
      continue;
    }

    if (/\[AuthRefresh\]\s+succeeded:/i.test(body)) {
      const pubM = PUBLISHED_RE.exec(body);
      const evt = {
        ts, tsMs, event: 'auth_refresh_succeeded', module: 'AuthenticationManager',
        httpStatus: null, crossSite: false, kind: '', retry: null, sessionPreserved: null,
        sessionPublished: pubM ? pubM[1] === 'true' : null, pid,
      };
      if (!ctx.latestRefreshOk || tsMs >= ctx.latestRefreshOk.tsMs) ctx.latestRefreshOk = evt;
      pushEvent(evt);
      continue;
    }

    if (/\[AuthRefresh\]\s+skipped:\s*reason=attempt-cooldown\b/i.test(body)) {
      ctx.cooldownSkipCount += 1;
      continue;
    }

    if (/\b401 ignored \(endpoint mismatch\):/i.test(body)) {
      ctx.crossSiteDetected = true;
      ctx.crossSiteByPid.set(pid, tsMs);
      ctx.lastRefreshHttpByPid.set(pid, { status: 401, tsMs });
      pushEvent({
        ts, tsMs, event: 'auth_refresh_ignored_401', module: 'AuthInterceptor',
        httpStatus: 401, crossSite: true, kind: '', retry: null, sessionPreserved: null, pid,
      });
      continue;
    }

    if (/\brefresh token error:/i.test(body)) {
      const sm = STATUS_CODE_RE.exec(body);
      if (sm) {
        const httpStatus = Number(sm[1]);
        ctx.lastRefreshHttpByPid.set(pid, { status: httpStatus, tsMs });
        if (httpStatus === 401) {
          pushEvent({
            ts, tsMs, event: 'auth_refresh_error_401', module: 'AuthenticationManager',
            httpStatus: 401,
            crossSite: Boolean(ctx.crossSiteByPid.has(pid) && tsMs - ctx.crossSiteByPid.get(pid) <= 30_000),
            kind: '', retry: null, sessionPreserved: null, pid,
          });
        }
      }
      continue;
    }

    if (/\[AuthRefresh\]\s+failed:/i.test(body)) {
      const kindM = KIND_RE.exec(body);
      const retryM = RETRY_RE.exec(body);
      const presM = PRESERVED_RE.exec(body);
      const mismatchMsg = /session site mismatch/i.test(body);
      const crossSite = mismatchMsg || Boolean(ctx.crossSiteByPid.has(pid) && tsMs - ctx.crossSiteByPid.get(pid) <= 30_000);
      if (crossSite) ctx.crossSiteDetected = true;
      const lastHttp = ctx.lastRefreshHttpByPid.get(pid);
      const httpStatus = lastHttp && Math.abs(tsMs - lastHttp.tsMs) <= 5_000 ? lastHttp.status : null;
      pushEvent({
        ts, tsMs, event: 'auth_refresh_failed', module: 'AuthenticationManager',
        httpStatus, crossSite,
        kind: kindM ? kindM[1] : '',
        retry: retryM ? retryM[1] === 'true' : null,
        sessionPreserved: presM ? presM[1] === 'true' : null,
        pid,
      });
      continue;
    }

    if (/\[AuthInterceptor\]\s+business API 401\b/i.test(body)) {
      pushEvent({
        ts, tsMs, event: 'business_401', module: 'AuthInterceptor',
        httpStatus: 401,
        crossSite: Boolean(ctx.crossSiteByPid.has(pid) && tsMs - ctx.crossSiteByPid.get(pid) <= 300_000),
        kind: '', retry: null, sessionPreserved: null, pid,
      });
      continue;
    }

    if (/\[ModelProvider\].*Error response:.*\bstatus=401\b/i.test(body)) {
      pushEvent({
        ts, tsMs, event: 'model_401', module: 'ModelProvider',
        httpStatus: 401,
        crossSite: Boolean(ctx.crossSiteByPid.has(pid) && tsMs - ctx.crossSiteByPid.get(pid) <= 300_000),
        kind: '', retry: null, sessionPreserved: null, pid,
      });
      continue;
    }

    if (/\[CloudProductManager\].*\bstatus=401\b/i.test(body)) {
      pushEvent({
        ts, tsMs, event: 'remote_config_401', module: 'CloudProductManager',
        httpStatus: 401, crossSite: false, kind: '', retry: null, sessionPreserved: null, pid,
      });
      continue;
    }

    if (/\[cbc-kw=ACP\]\s+Prompt failed:/i.test(body)) {
      const sm = STATUS_EQ_RE.exec(body);
      if (sm && Number(sm[1]) === 401) {
        pushEvent({
          ts, tsMs, event: 'acp_401', module: 'ACP',
          httpStatus: 401, crossSite: false, kind: '', retry: null, sessionPreserved: null, pid,
        });
      }
    }
  }
  return ctx;
}

function finalizeSummary(ctx, scannedFiles, maxEvents, error = null) {
  const latestRefreshOk = ctx.latestRefreshOk;
  const sortedRejections = ctx.rejections.slice().sort((a, b) => a.tsMs - b.tsMs);
  const latestRejection = sortedRejections.length ? sortedRejections[sortedRejections.length - 1] : null;
  const afterRefresh = latestRefreshOk
    ? sortedRejections.filter(e => e.tsMs > latestRefreshOk.tsMs)
    : sortedRejections;
  const firstRejection = afterRefresh.length ? afterRefresh[0] : (sortedRejections[0] || null);
  const activeRejection = Boolean(latestRejection && (!latestRefreshOk || latestRejection.tsMs > latestRefreshOk.tsMs));
  const sortedEvents = ctx.events.slice().sort((a, b) => a.tsMs - b.tsMs);
  const capped = sortedEvents.length > maxEvents ? sortedEvents.slice(-maxEvents) : sortedEvents;
  return {
    scannedFiles,
    rejectedCount: sortedRejections.length,
    cooldownSkipCount: ctx.cooldownSkipCount,
    crossSiteDetected: ctx.crossSiteDetected,
    activeRejection,
    firstRejection: activeRejection ? afterRefresh[0] : firstRejection,
    latestRejection,
    latestRefreshOk,
    events: capped,
    error,
  };
}

function scanProfileCliAuthLogs(profileHome, options = {}) {
  const maxFiles = Number.isInteger(options.maxFiles) && options.maxFiles > 0 ? options.maxFiles : DEFAULT_MAX_FILES;
  const maxBytesPerFile = Number.isInteger(options.maxBytesPerFile) && options.maxBytesPerFile > 0 ? options.maxBytesPerFile : DEFAULT_MAX_BYTES;
  const maxEvents = Number.isInteger(options.maxEvents) && options.maxEvents > 0 ? options.maxEvents : DEFAULT_MAX_EVENTS;
  const sinceMs = Number(options.sinceMs) || 0;
  const ctx = parseCliAuthLogText('');
  if (!profileHome) return finalizeSummary(ctx, 0, maxEvents);

  const logsRoot = path.join(profileHome, '.codebuddy', 'logs');
  let rootStat;
  try { rootStat = fs.lstatSync(logsRoot); }
  catch { return finalizeSummary(ctx, 0, maxEvents); }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return finalizeSummary(ctx, 0, maxEvents);

  const candidates = [];
  let dateEntries;
  try { dateEntries = fs.readdirSync(logsRoot, { withFileTypes: true }); }
  catch (e) { return finalizeSummary(ctx, 0, maxEvents, e.code || 'READ_FAILED'); }

  for (const entry of dateEntries) {
    if (!DATE_DIR_RE.test(entry.name)) continue;
    const dayDir = path.join(logsRoot, entry.name);
    let dayStat;
    try { dayStat = fs.lstatSync(dayDir); } catch { continue; }
    if (!dayStat.isDirectory() || dayStat.isSymbolicLink()) continue;
    let files;
    try { files = fs.readdirSync(dayDir); } catch { continue; }
    for (const file of files) {
      if (!file.toLowerCase().endsWith('.log')) continue;
      const fullPath = path.join(dayDir, file);
      let st;
      try { st = fs.lstatSync(fullPath); } catch { continue; }
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (sinceMs > 0 && st.mtimeMs < sinceMs - 1000) continue;
      candidates.push({ fullPath, mtimeMs: st.mtimeMs });
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const selected = candidates.slice(0, maxFiles).reverse();
  let scanned = 0;
  for (const item of selected) {
    try {
      const content = readTailUtf8(item.fullPath, maxBytesPerFile);
      if (content === null) continue;
      parseCliAuthLogText(content, ctx);
      scanned++;
    } catch {}
  }
  return finalizeSummary(ctx, scanned, maxEvents);
}

module.exports = { parseCliAuthLogText, scanProfileCliAuthLogs };
