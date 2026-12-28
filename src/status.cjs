'use strict';
const { preferences } = require('./preferences.cjs');
const { identityReason } = require('./identity.cjs');

const CREDENTIAL_CLOCK_SKEW_MS = 1000;

function balanceStaleThresholdMs(refreshMinutes) {
  const mins = Number(refreshMinutes);
  const safeMins = Number.isFinite(mins) && mins > 0 ? mins : 15;
  return Math.max(safeMins * 2, 60) * 60 * 1000;
}

// Single source of truth for whether local credentials are strictly newer than a rejection event.
// Never relies on file mtimeMs because non-refresh rewrites/copies update mtimeMs without issuing a new token.
function isCredentialNewerThan(auth, expectedUid, eventTimeMs, blockedReason = '', stateError = '') {
  const t = Number(eventTimeMs) || 0;
  const lastRefresh = Number(auth?.lastRefresh) || 0;
  return Boolean(
    !blockedReason &&
    !stateError &&
    auth &&
    auth.ok &&
    !auth.logoutMarker &&
    auth.hasAccessToken === true &&
    !auth.expired &&
    !auth.refreshExpired &&
    expectedUid &&
    auth.uid === expectedUid &&
    t > 0 &&
    lastRefresh > t + CREDENTIAL_CLOCK_SKEW_MS
  );
}

function activeCliRejection(summary) {
  if (!summary?.latestRejection || summary.activeRejection === false) return null;
  return summary.latestRejection;
}

function isCredentialRejected(auth, rejection, cliSummary) {
  if (rejection?.source === 'cli_log' &&
      cliSummary?.latestRefreshOk?.tsMs >= rejection.rejectedAtMs) return false;
  if (!auth || !auth.ok || !rejection) return false;
  if (rejection.fingerprint && auth.fingerprint && rejection.fingerprint === auth.fingerprint) return true;
  if (rejection.source === 'cli_log' || !rejection.fingerprint) {
    if (rejection.rejectedAtMs > 0 && !isCredentialNewerThan(auth, auth.uid, rejection.rejectedAtMs)) return true;
    return false;
  }
  // When a rejection came from a snapshot/probe with a known fingerprint, only block a different token
  // if it is NOT strictly newer than the rejected credential's refresh time.
  if (rejection.lastRefreshMs > 0) {
    const authRefresh = Number(auth.lastRefresh) || 0;
    if (authRefresh === 0 || authRefresh <= rejection.lastRefreshMs) return true;
  }
  return false;
}

function findBalance(list, state) {
  if (!state.uid || state.blockedReason === 'uid_mismatch') return null;
  return list.find(b => b && String(b.uid || '') === state.uid);
}

// Rendering clients share a single identity, health and accounting decision.
function summarize(db, authMap, conflicts, states, balances, signin, mode, cfg, extras = {}) {
  const { threshold, refreshMinutes, theme } = preferences(cfg || {});
  const nowMs = Number(extras.nowMs) > 0 ? Number(extras.nowMs) : Date.now();
  const staleAfterMs = balanceStaleThresholdMs(refreshMinutes);
  const cliAuthByProfile = extras.cliAuthByProfile || {};
  const rejectionsByUidHash = extras.rejectionsByUidHash || {};
  const uidHashFn = extras.uidHash || null;
  const counted = new Set();
  const linked = new Set();
  let signed = 0;
  let total = 0;
  const profiles = db.profiles.filter(p => !p.hidden).map(p => {
    const auth = authMap[p.id];
    const state = states[p.id];
    const conflictWith = conflicts.get(p.id) || [];
    const blockedReason = identityReason(p, auth, conflictWith) || state.blockedReason || '';
    const name = state.linked && state.name && state.name.toLowerCase();
    const info = name && signin[name];
    const cliAuth = cliAuthByProfile[p.id] || null;
    const targetUid = state.uid || (!blockedReason && auth?.ok ? auth.uid : '');
    const storedRejection = targetUid && uidHashFn ? rejectionsByUidHash[uidHashFn(targetUid)] || null : null;
    let bal = findBalance(balances.accounts, state);
    if (blockedReason && bal?.status === 'auth_rejected') bal = null;
    // A later credential refresh makes the old rejection inconclusive, not successful.
    const newerCredentials = time => isCredentialNewerThan(auth, state.uid, time, blockedReason, state.error);
    if (bal?.status === 'auth_rejected' && newerCredentials(balances.ts)) {
      bal = { ok: false, status: 'pending', error: '凭据已更新，余额待刷新' };
    }
    // Only use log balances for a verified UID binding in local-only mode.
    if (mode === 'read' && info && !blockedReason && info.remainingCredits != null &&
        (!bal || info.creditsTsMs > (bal.sampledAt || balances.ts))) {
      bal = { ok: true, remaining: info.remainingCredits, sampledAt: info.creditsTsMs };
    }
    const rejected = info?.result === 'AUTH_REJECTED' || Number(info?.http) === 401;
    const cliLatestReject = activeCliRejection(cliAuth);
    const cliRejectActive = Boolean(
      cliLatestReject &&
      !blockedReason &&
      !isCredentialNewerThan(auth, targetUid, cliLatestReject.tsMs, blockedReason, state.error)
    );
    // Any unrecovered 401 newer than the cached balance immediately invalidates a stale ok balance.
    const balSampledAt = bal ? (bal.sampledAt || balances.ts || 0) : 0;
    if (bal && bal.ok && !blockedReason) {
      const candidates = [];
      if (rejected && info?.tsMs > balSampledAt && !newerCredentials(info.tsMs)) {
        candidates.push({ tsMs: info.tsMs, error: '签到返回 401，余额缓存已失效' });
      }
      if (cliRejectActive && cliLatestReject.tsMs > balSampledAt) {
        candidates.push({ tsMs: cliLatestReject.tsMs, error: '官方 CLI 日志出现较新的 401，请重新登录' });
      }
      if (storedRejection && storedRejection.rejectedAtMs > balSampledAt && isCredentialRejected(auth, storedRejection, cliAuth)) {
        candidates.push({ tsMs: storedRejection.rejectedAtMs, error: '当前凭据已被拒绝 (401)，请重新登录' });
      }
      if (candidates.length) {
        candidates.sort((a, b) => b.tsMs - a.tsMs);
        bal = { ok: false, status: 'auth_rejected', http: 401, error: candidates[0].error, sampledAt: balSampledAt };
      }
    }
    const balanceOk = Boolean(bal && bal.ok && bal.remaining != null && Number.isFinite(Number(bal.remaining)));
    const balance = balanceOk ? Number(bal.remaining) : null;
    const sampledAt = balanceOk ? (bal.sampledAt || balances.ts || 0) : 0;
    const balanceAgeMs = balanceOk && sampledAt > 0 ? Math.max(0, nowMs - sampledAt) : 0;
    const staleByAge = Boolean(balanceOk && sampledAt > 0 && balanceAgeMs > staleAfterMs);
    if (balanceOk && !counted.has(state.uid)) {
      total += balance;
      counted.add(state.uid);
    }
    if (name && !linked.has(name)) {
      linked.add(name);
      if (info && info.todaySigned) signed++;
    }
    const balanceStatus = bal ? bal.status || (balanceOk ? 'ok' : 'error') : '';
    const signinPending = Boolean(rejected && info.needsAttention && newerCredentials(info.tsMs));
    const signinError = !signinPending && Boolean(info?.needsAttention || (mode !== 'off' && state.error && !blockedReason));
    const todaySigned = Boolean(info && info.todaySigned);
    const low = balanceOk && balance < threshold;
    const bad = blockedReason || signinError || cliRejectActive || ['auth_rejected', 'expired', 'mismatch'].includes(balanceStatus);
    const warn = signinPending || low || balances.error || (mode !== 'off' && !todaySigned) || (balanceStatus && balanceStatus !== 'ok');
    return {
      id: p.id, name: p.name, active: p.id === db.active, loggedIn: auth.ok && !auth.logoutMarker,
      blockedReason, conflictWith,
      balanceOk, balance, balanceStatus,
      balanceError: balanceStatus === 'auth_rejected' ? (bal && bal.error || '余额认证被拒 (401)') : bal && bal.error || '',
      stale: Boolean(balanceOk && (bal.stale || balances.error || staleByAge)),
      sampledAt,
      balanceAgeMs,
      signinEnabled: mode !== 'off', todaySigned, streakDays: info ? info.streakDays ?? null : null,
      signinPending, signinError, signinResult: info ? info.result : '', low,
      cliAuthRejected: cliRejectActive,
      cliAuthRejectionAt: cliRejectActive ? cliLatestReject.tsMs : 0,
      cliAuthFirstRejectionAt: cliRejectActive && cliAuth.firstRejection ? cliAuth.firstRejection.tsMs : 0,
      cliAuthCrossSite: Boolean(cliAuth?.crossSiteDetected),
      cliAuthCooldownSkips: Number(cliAuth?.cooldownSkipCount) || 0,
      severity: bad ? 'error' : warn ? 'warning' : 'ok',
    };
  });
  return {
    schemaVersion: 2, refreshMinutes, theme, ok: true, active: db.active, revision: db.revision || 0,
    total: counted.size ? Math.round(total * 100) / 100 : null, counted: counted.size,
    linked: linked.size, signed, signinMode: mode, updatedAt: profiles.reduce((ts, p) => Math.max(ts, p.sampledAt), 0),
    fromCache: Boolean(balances.fromCache), error: balances.error || '', threshold, profiles,
  };
}

module.exports = {
  CREDENTIAL_CLOCK_SKEW_MS,
  balanceStaleThresholdMs,
  isCredentialNewerThan,
  activeCliRejection, isCredentialRejected,
  findBalance,
  summarize,
};
