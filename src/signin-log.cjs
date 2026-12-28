'use strict';
const { formatLocalDate, formatLocalTime } = require('./files.cjs');

function parseLogTimestampMs(tsStr) {
  const m = String(tsStr || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return 0;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
}

function parseSigninLogText(text, todayDate) {
  const today = todayDate || formatLocalDate(Date.now());
  const byAccount = {};
  const lines = String(text || '').split(/\r?\n/);

  const applyRecord = (ts, tsMs, date, rec, parentNeedsAttention) => {
    if (!rec || typeof rec !== 'object') return;
    const rawName = String(rec.account || '').trim();
    if (!rawName) return;
    const key = rawName.toLowerCase();
    const prev = byAccount[key];
    if (prev && prev.tsMs > tsMs) return;

    const result = String(rec.result || '').toUpperCase();
    const report = String(rec.report || '');
    const code = rec.code;
    const streakMatch = report.match(/连续\s*(\d+)\s*天/);
    const totalMatch = report.match(/累计\s*(\d+)\s*积分/);
    const creditsRaw = rec.remaining_credits;
    const hasCredits = creditsRaw !== undefined && creditsRaw !== null && Number.isFinite(Number(creditsRaw));
    const isOkResult = result === 'CLAIMED' || result === 'ALREADY';
    const isErrorResult = ['AUTH_REJECTED', 'FORBIDDEN', 'ERROR', 'NO_AUTH', 'FAILED', 'TIMEOUT'].includes(result);
    const needsAttention = Boolean(
      rec.needs_attention === true ||
      (parentNeedsAttention && !isOkResult) ||
      isErrorResult ||
      (code !== undefined && Number(code) !== 0 && !isOkResult)
    );
    const pending = Array.isArray(rec.pending_activities)
      ? rec.pending_activities.filter(x => x && x.title).map(x => ({
          source: String(x.source || ''),
          task_code: String(x.task_code || ''),
          title: String(x.title || ''),
          reward_credit: Number(x.reward_credit) || 0,
        }))
      : [];

    byAccount[key] = {
      name: rawName,
      ts,
      tsMs,
      date,
      result,
      http: rec.http || null,
      code: code !== undefined ? code : (needsAttention ? 1 : 0),
      report,
      streakDays: streakMatch ? Number(streakMatch[1]) : (prev ? prev.streakDays : null),
      totalEarned: totalMatch ? Number(totalMatch[1]) : (prev ? prev.totalEarned : null),
      todaySigned: Boolean((date === today && isOkResult) || (prev && prev.todaySigned && prev.date === today)),
      remainingCredits: hasCredits ? Number(creditsRaw) : null,
      creditsTsMs: hasCredits ? tsMs : 0,
      pendingActivities: pending.length ? pending : (date === today && prev && prev.date === today ? prev.pendingActivities : pending),
      needsAttention,
    };
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\]\s*(\{.*\})$/);
    if (!m) continue;
    const ts = m[1];
    const tsMs = parseLogTimestampMs(ts);
    const date = ts.slice(0, 10);
    let obj;
    try { obj = JSON.parse(m[2]); } catch { continue; }
    if (obj && Array.isArray(obj.accounts)) {
      for (const sub of obj.accounts) applyRecord(ts, tsMs, date, sub, false);
    } else {
      applyRecord(ts, tsMs, date, obj, obj && obj.needs_attention === true);
    }
  }
  return byAccount;
}

function aggregatePendingActivities(signinByAcct, allowedAccountNames) {
  const allowed = allowedAccountNames
    ? new Set(allowedAccountNames.map(n => String(n || '').toLowerCase()).filter(Boolean))
    : null;
  const map = new Map();
  let maxPerAccount = 0;

  for (const [key, entry] of Object.entries(signinByAcct || {})) {
    if (allowed && !allowed.has(key)) continue;
    if (!entry || !Array.isArray(entry.pendingActivities) || !entry.pendingActivities.length) continue;
    let sum = 0;
    for (const act of entry.pendingActivities) {
      sum += act.reward_credit || 0;
      const actKey = `${act.source}|${act.task_code}|${act.title}`;
      let agg = map.get(actKey);
      if (!agg) {
        agg = { title: act.title, reward: act.reward_credit || 0, accounts: [] };
        map.set(actKey, agg);
      }
      if (!agg.accounts.includes(entry.name)) agg.accounts.push(entry.name);
    }
    if (sum > maxPerAccount) maxPerAccount = sum;
  }

  return {
    items: [...map.values()],
    maxPerAccount,
  };
}

function evaluateWatchAlerts(prevWatch, signinByAcct, balanceCache, regAccounts, nowMs, cliAuthAlerts = []) {
  const isFirstRun = !prevWatch || !Number(prevWatch.lastScanMs);
  const lastScanMs = prevWatch && Number(prevWatch.lastScanMs) ? Number(prevWatch.lastScanMs) : 0;
  const prevAccounts = (prevWatch && prevWatch.accounts && typeof prevWatch.accounts === 'object') ? prevWatch.accounts : {};
  const today = formatLocalDate(nowMs);
  const nowHour = new Date(nowMs).getHours();
  const nextAccounts = Object.assign({}, prevAccounts);
  const toasts = [];
  const mergedBalances = [];

  const acctKeys = new Set([
    ...Object.keys(signinByAcct || {}),
    ...(Array.isArray(regAccounts) ? regAccounts.map(a => String(a.name || '').toLowerCase()).filter(Boolean) : []),
  ]);

  const cacheList = (balanceCache && Array.isArray(balanceCache.accounts)) ? balanceCache.accounts : [];
  const cacheTs = (balanceCache && Number(balanceCache.ts)) ? Number(balanceCache.ts) : 0;

  for (const key of acctKeys) {
    const entry = signinByAcct && signinByAcct[key];
    const prev = prevAccounts[key] || {};
    const next = Object.assign({}, prev);
    const displayName = (entry && entry.name) ||
      ((regAccounts || []).find(a => String(a.name || '').toLowerCase() === key) || {}).name ||
      key;

    if (entry && entry.needsAttention) {
      const alertKey = `${entry.ts}|${entry.result}`;
      // 首次初始化时只对当天的异常报警，避免给昨晚已恢复的历史 401 误弹窗
      const isFresh = isFirstRun ? (entry.date === today) : (entry.tsMs > lastScanMs || entry.date === today);
      if (isFresh && prev.lastAlertKey !== alertKey) {
        const reason = entry.http ? `${entry.result} / HTTP ${entry.http}` : entry.result;
        const hhmm = entry.ts.slice(11, 16);
        toasts.push({
          title: 'CB Switch 签到/登录告警',
          message: `账号「${displayName}」在 ${hhmm} 异常（${reason}），请尽快打开 CB Switch 诊断或重新 /login，以免断签。`,
        });
      }
      next.lastAlertKey = alertKey;
    } else if (entry && !entry.needsAttention && entry.todaySigned) {
      next.lastMissedDate = '';
    }

    // 若过中午 12 点仍无今日成功签到记录（且今天未因错误或漏签弹过），轻量提醒一次
    const isBound = (regAccounts || []).some(a => String(a.name || '').toLowerCase() === key);
    if (isBound && nowHour >= 12 && (!entry || !entry.todaySigned)) {
      const alreadyFailedToday = entry && entry.date === today && entry.needsAttention;
      if (!alreadyFailedToday && prev.lastMissedDate !== today) {
        const hhmm = formatLocalTime(nowMs).slice(11, 16);
        toasts.push({
          title: 'CB Switch 签到提醒',
          message: `截至 ${hhmm}，账号「${displayName}」今日尚无签到成功记录，建议打开 CB Switch 在「设置 → 健康检查」中查看签到。`,
        });
        next.lastMissedDate = today;
      }
    }

    nextAccounts[key] = next;

    // 合并最新余额来源（取 signin.log 与 balance-cache.json 中较新的那一份，零额外请求）
    const cachedBal = cacheList.find(b => b && String(b.name || '').toLowerCase() === key && b.ok && b.remaining !== undefined && b.remaining !== null);
    const hasLogBal = entry && entry.remainingCredits !== null && entry.creditsTsMs > 0;
    if (hasLogBal && (!cachedBal || entry.creditsTsMs >= cacheTs)) {
      mergedBalances.push({ name: displayName, ok: true, remaining: entry.remainingCredits });
    } else if (cachedBal) {
      mergedBalances.push({ name: cachedBal.name, ok: true, remaining: Number(cachedBal.remaining) });
    }
  }

  for (const item of Array.isArray(cliAuthAlerts) ? cliAuthAlerts : []) {
    if (!item || !item.profileId || !item.latestRejection) continue;
    const first = item.firstRejection || item.latestRejection;
    const latest = item.latestRejection;
    const stateKey = `__cli:${item.profileId}`;
    const prev = prevAccounts[stateKey] || {};
    const next = Object.assign({}, prev);
    const alertKey = `${first.tsMs}|${first.httpStatus || 401}`;
    const latestDate = String(latest.ts || '').slice(0, 10);
    const isFresh = isFirstRun ? (latestDate === today) : (latest.tsMs > lastScanMs || latestDate === today);
    if (isFresh && prev.lastCliAlertKey !== alertKey) {
      const hhmm = String(first.ts || '').slice(11, 16) || formatLocalTime(first.tsMs).slice(11, 16);
      const count = Number(item.rejectedCount) || 1;
      const crossNote = item.crossSiteDetected ? '，检测到跨站域名差异' : '';
      toasts.push({
        title: 'CB Switch CLI 认证告警',
        message: `账号「${item.name || item.profileId}」的官方 CLI 日志在 ${hhmm} 首次出现 401 认证被拒（共 ${count} 次${crossNote}），请打开 CB Switch 诊断或重新 /login。`,
      });
    }
    next.lastCliAlertKey = alertKey;
    nextAccounts[stateKey] = next;
  }

  return {
    nextWatch: { lastScanMs: nowMs, accounts: nextAccounts },
    toasts,
    mergedBalances,
  };
}

function computeLowBalanceState(prev, list, threshold, registryOk, now) {
  const next = Object.assign({}, prev && typeof prev === 'object' ? prev : {});
  const alerts = [];
  const seenNames = new Set();

  for (const b of Array.isArray(list) ? list : []) {
    if (!b || !b.name) continue;
    seenNames.add(b.name);
    if (!b.ok || b.remaining === undefined || b.remaining === null) continue;
    const remaining = Number(b.remaining);
    if (!Number.isFinite(remaining)) continue;
    const low = remaining < threshold;
    const wasLow = !!(prev && prev[b.name] && prev[b.name].low);
    if (low && !wasLow) alerts.push({ name: b.name, remaining });
    next[b.name] = { low, remaining, ts: now };
  }

  // 仅在本次完整读取了注册表时才清理已删除账号，避免单次网络失败抹掉 low 状态导致重复弹窗
  if (registryOk === true && seenNames.size > 0) {
    for (const key of Object.keys(next)) {
      if (!seenNames.has(key)) delete next[key];
    }
  }
  return { next, alerts };
}

module.exports = { parseSigninLogText, aggregatePendingActivities, evaluateWatchAlerts, computeLowBalanceState };
