'use strict';
const { preferences } = require('./preferences.cjs');
const { identityReason } = require('./identity.cjs');

function findBalance(list, state) {
  if (!state.uid || state.blockedReason === 'uid_mismatch') return null;
  return list.find(b => b && String(b.uid || '') === state.uid);
}

// Rendering clients share a single identity, health and accounting decision.
function summarize(db, authMap, conflicts, states, balances, signin, mode, cfg) {
  const { threshold, refreshMinutes, theme } = preferences(cfg || {});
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
    let bal = findBalance(balances.accounts, state);
    // Only use log balances for a verified UID binding in local-only mode.
    if (mode === 'read' && info && !blockedReason && info.remainingCredits != null &&
        (!bal || info.creditsTsMs > (bal.sampledAt || balances.ts))) {
      bal = { ok:true, remaining:info.remainingCredits, sampledAt:info.creditsTsMs };
    }
    const balanceOk = Boolean(bal && bal.ok && bal.remaining != null && Number.isFinite(Number(bal.remaining)));
    const balance = balanceOk ? Number(bal.remaining) : null;
    if (balanceOk && !counted.has(state.uid)) {
      total += balance;
      counted.add(state.uid);
    }
    if (name && !linked.has(name)) {
      linked.add(name);
      if (info && info.todaySigned) signed++;
    }
    const balanceStatus = bal ? bal.status || (balanceOk ? 'ok' : 'error') : '';
    const signinError = Boolean((info && info.needsAttention) || (mode !== 'off' && state.error && !blockedReason));
    const todaySigned = Boolean(info && info.todaySigned);
    const low = balanceOk && balance < threshold;
    const bad = blockedReason || signinError || ['auth_rejected','expired','mismatch'].includes(balanceStatus);
    const warn = low || balances.error || (mode !== 'off' && !todaySigned) || (balanceStatus && balanceStatus !== 'ok');
    return {
      id:p.id, name:p.name, active:p.id === db.active, loggedIn:auth.ok && !auth.logoutMarker,
      blockedReason, conflictWith,
      balanceOk, balance, balanceStatus, balanceError:bal && bal.error || '',
      stale:Boolean(balanceOk && (bal.stale || balances.error)),
      sampledAt:balanceOk ? bal.sampledAt || balances.ts : 0,
      signinEnabled:mode !== 'off', todaySigned, streakDays:info ? info.streakDays ?? null : null,
      signinError, signinResult:info ? info.result : '', low,
      severity:bad ? 'error' : warn ? 'warning' : 'ok',
    };
  });
  return {
    schemaVersion:2, refreshMinutes, theme, ok:true, active:db.active, revision:db.revision || 0,
    total:counted.size ? Math.round(total * 100) / 100 : null, counted:counted.size,
    linked:linked.size, signed, signinMode:mode, updatedAt:profiles.reduce((ts,p) => Math.max(ts,p.sampledAt),0),
    fromCache:Boolean(balances.fromCache), error:balances.error || '', threshold, profiles,
  };
}

module.exports = { findBalance, summarize };
