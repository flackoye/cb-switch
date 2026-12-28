'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const srcDir = path.resolve(__dirname, '../src');
const { createApp } = require(path.join(srcDir, 'buddy.cjs'));
const { snapshotNeeded } = require(path.join(srcDir, 'workbuddy.cjs'));
const { isCredentialNewerThan, summarize } = require(path.join(srcDir, 'status.cjs'));
const { accountCheck } = require(path.join(srcDir, 'account-health.cjs'));
const { parseCliAuthLogText, scanProfileCliAuthLogs } = require(path.join(srcDir, 'cli-auth-log.cjs'));
const { evaluateWatchAlerts } = require(path.join(srcDir, 'signin-log.cjs'));
const { cleanupStaleLoginDirs, loginIsolated, sessions } = require(path.join(srcDir, 'stability.cjs'));
const { formatLocalDate, uidHash, credentialFingerprint } = require(path.join(srcDir, 'files.cjs'));

function makeFixture(t, config = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-stab-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }));
  const root = path.join(base, 'CB Switch');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  for (const file of fs.readdirSync(srcDir).filter(f => f.endsWith('.cjs') || f === 'codebuddy.cmd')) {
    fs.copyFileSync(path.join(srcDir, file), path.join(bin, file));
  }
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  write(path.join(bin, 'config.json'), config);
  const entry = path.join(base, 'fake.cjs');
  write(entry, "console.log('FAKE_OK')");
  const app = createApp({ root, config, entry });
  fs.mkdirSync(path.join(root, 'a', '.codebuddy'), { recursive: true });
  write(app.profilesFile, { active: 'a', profiles: [{ id: 'a', name: 'a' }] });
  const env = { ...process.env, USERPROFILE: base, HOME: base, CB_AUTO_SIGNIN_DIR: '', CB_CODEBUDDY_ENTRY: entry };
  const run = (args) => cp.spawnSync(process.execPath, [path.join(bin, 'buddy.cjs'), ...args], {
    cwd: base, env, encoding: 'utf8', timeout: 10000,
  });
  return { base, root, bin, app, entry, env, write, run };
}

test('snapshotNeeded heals corrupt snapshots, handles missing lastRefreshTime and compares $wbEncrypted by value', t => {
  const { base, write } = makeFixture(t);
  const credPath = path.join(base, 'snap.info');
  const authPath = path.join(base, 'auth.info');
  const makeAuth = (lastRefresh, mtimeMs) => ({
    uid: 'u1', path: authPath, lastRefresh, mtimeMs,
  });
  const encA = { $wbEncrypted: 1, envelope: 'ENVELOPE_AAA' };
  const encB = { $wbEncrypted: 1, envelope: 'ENVELOPE_BBB' };

  // Missing snapshot
  assert.equal(snapshotNeeded(makeAuth(100, 100), { exists: false, uid: 'u1', credPath, credMtimeMs: 0 }), true);

  // Corrupt JSON: heals only when registry UID matches
  write(credPath, '{broken');
  assert.equal(snapshotNeeded(makeAuth(100, 100), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), true);
  assert.equal(snapshotNeeded(makeAuth(100, 100), { exists: true, uid: 'other', credPath, credMtimeMs: 50 }), false);

  // Missing account.uid or empty accessToken in snapshot
  write(credPath, { account: {}, auth: { accessToken: 'tok' } });
  assert.equal(snapshotNeeded(makeAuth(100, 100), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), true);
  write(credPath, { account: { uid: 'u1' }, auth: { accessToken: '' } });
  assert.equal(snapshotNeeded(makeAuth(100, 100), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), true);

  // Different UID in snapshot never overwritten
  write(credPath, { account: { uid: 'other' }, auth: { accessToken: 'tok', lastRefreshTime: 10 } });
  assert.equal(snapshotNeeded(makeAuth(100, 200), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), false);

  // Snapshot lacks lastRefreshTime, profile has one -> upgrade
  write(credPath, { account: { uid: 'u1' }, auth: { accessToken: 'tok' } });
  assert.equal(snapshotNeeded(makeAuth(100, 10), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), true);

  // Snapshot has lastRefreshTime, profile lacks it -> does not permanently stick false
  write(credPath, { account: { uid: 'u1' }, auth: { accessToken: 'tok1', lastRefreshTime: 100 } });
  write(authPath, { account: { uid: 'u1' }, auth: { accessToken: 'tok2' } });
  assert.equal(snapshotNeeded(makeAuth(0, 200), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), true);
  assert.equal(snapshotNeeded(makeAuth(0, 20), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), false);
  write(authPath, { account: { uid: 'u1' }, auth: { accessToken: 'tok1' } });
  assert.equal(snapshotNeeded(makeAuth(0, 200), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), false);

  // $wbEncrypted compared structurally, not by JS object reference
  write(credPath, { account: { uid: 'u1' }, auth: { accessToken: encA, lastRefreshTime: 100 } });
  write(authPath, { account: { uid: 'u1' }, auth: { accessToken: { ...encA }, lastRefreshTime: 100 } });
  assert.equal(snapshotNeeded(makeAuth(100, 200), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), false);
  write(authPath, { account: { uid: 'u1' }, auth: { accessToken: encB, lastRefreshTime: 100 } });
  assert.equal(snapshotNeeded(makeAuth(100, 200), { exists: true, uid: 'u1', credPath, credMtimeMs: 50 }), true);
});

test('unified 401 freshness forbids mtimeMs-only clearing across status and accountCheck', () => {
  const failTs = 10_000;
  const auth = { ok: true, uid: 'u1', hasAccessToken: true, mtimeMs: 90_000, lastRefresh: 5_000 };
  assert.equal(isCredentialNewerThan(auth, 'u1', failTs), false);
  assert.equal(isCredentialNewerThan({ ...auth, lastRefresh: 10_500 }, 'u1', failTs), false);
  assert.equal(isCredentialNewerThan({ ...auth, lastRefresh: 0 }, 'u1', failTs), false);
  assert.equal(isCredentialNewerThan({ ...auth, lastRefresh: 20_000, hasAccessToken: false }, 'u1', failTs), false);
  assert.equal(isCredentialNewerThan({ ...auth, lastRefresh: 20_000, expired: true }, 'u1', failTs), false);
  assert.equal(isCredentialNewerThan({ ...auth, lastRefresh: 20_000, refreshExpired: true }, 'u1', failTs), false);
  assert.equal(isCredentialNewerThan({ ...auth, lastRefresh: 20_000, logoutMarker: true }, 'u1', failTs), false);
  assert.equal(isCredentialNewerThan({ ...auth, lastRefresh: 20_000 }, 'u1', failTs), true);

  const p = { id: 'a', name: 'acct', boundUid: 'u1' };
  const db = { active: 'a', profiles: [p] };
  const states = { a: { linked: true, name: 'acct', uid: 'u1' } };
  const signin = { acct: { todaySigned: true, needsAttention: true, result: 'AUTH_REJECTED', http: 401, tsMs: failTs } };
  const balances = { ts: 5_000, accounts: [{ uid: 'u1', ok: true, remaining: 50, sampledAt: 5_000 }] };

  const row1 = summarize(db, { a: auth }, new Map(), states, balances, signin, 'auto', {}).profiles[0];
  const chk1 = accountCheck(
    { db, authMap: { a: auth }, snapshot: { profiles: [p], refreshMinutes: 15 }, reg: { accounts: [{ name: 'acct', uid: 'u1' }] }, balRes: balances, signinByAcct: signin },
    p
  );
  assert.equal(row1.severity, 'error');
  assert.equal(row1.signinPending, false);
  assert.equal(chk1.attention, true);

  const refreshed = { ...auth, lastRefresh: 20_000 };
  const row2 = summarize(db, { a: refreshed }, new Map(), states, balances, signin, 'auto', {}).profiles[0];
  const chk2 = accountCheck(
    { db, authMap: { a: refreshed }, snapshot: { profiles: [p], refreshMinutes: 15 }, reg: { accounts: [{ name: 'acct', uid: 'u1' }] }, balRes: balances, signinByAcct: signin },
    p
  );
  assert.equal(row2.signinPending, true);
  assert.equal(row2.signinError, false);
  assert.equal(chk2.attention, false);
});

test('stale balance cache surfaces age and is immediately overridden by newer signin, CLI or stored 401', () => {
  const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);
  const tenHoursAgo = nowMs - 10 * 60 * 60 * 1000;
  const p = { id: 'a', name: 'acct', boundUid: 'u1' };
  const db = { active: 'a', profiles: [p] };
  const auth = { ok: true, uid: 'u1', hasAccessToken: true, lastRefresh: tenHoursAgo - 60_000, fingerprint: 'fp-dead' };
  const states = { a: { linked: true, name: 'acct', uid: 'u1' } };
  const balances = { ts: tenHoursAgo, accounts: [{ uid: 'u1', ok: true, remaining: 88, sampledAt: tenHoursAgo }] };

  const staleOnly = summarize(db, { a: auth }, new Map(), states, balances, {}, 'off', { refreshMinutes: 15 }, { nowMs }).profiles[0];
  assert.equal(staleOnly.balanceOk, true);
  assert.equal(staleOnly.stale, true);
  assert.equal(staleOnly.balanceAgeMs, 10 * 60 * 60 * 1000);

  const bySignin = summarize(db, { a: auth }, new Map(), states, balances, {
    acct: { todaySigned: false, needsAttention: true, result: 'AUTH_REJECTED', http: 401, tsMs: tenHoursAgo + 1000 },
  }, 'auto', {}, { nowMs }).profiles[0];
  assert.equal(bySignin.balanceOk, false);
  assert.equal(bySignin.balanceStatus, 'auth_rejected');
  assert.equal(bySignin.severity, 'error');

  const freshBal = { ts: nowMs - 60_000, accounts: [{ uid: 'u1', ok: true, remaining: 88, sampledAt: nowMs - 60_000 }] };
  const byCli = summarize(db, { a: auth }, new Map(), states, freshBal, {}, 'auto', {}, {
    nowMs,
    cliAuthByProfile: {
      a: {
        latestRejection: { tsMs: nowMs - 10_000, event: 'model_401', httpStatus: 401 },
        firstRejection: { tsMs: nowMs - 30_000, event: 'auth_refresh_error_401', httpStatus: 401 },
        crossSiteDetected: true,
        cooldownSkipCount: 3,
      },
    },
  }).profiles[0];
  assert.equal(byCli.balanceOk, false);
  assert.equal(byCli.balanceStatus, 'auth_rejected');
  assert.equal(byCli.cliAuthRejected, true);
  assert.equal(byCli.cliAuthCrossSite, true);
  assert.equal(byCli.cliAuthCooldownSkips, 3);
  assert.equal(byCli.severity, 'error');

  const byStored = summarize(db, { a: auth }, new Map(), states, freshBal, {}, 'auto', {}, {
    nowMs,
    uidHash,
    rejectionsByUidHash: {
      [uidHash('u1')]: { rejectedAtMs: nowMs - 5_000, lastRefreshMs: auth.lastRefresh, fingerprint: 'fp-dead', source: 'balance_probe', http: 401 },
    },
  }).profiles[0];
  assert.equal(byStored.balanceOk, false);
  assert.equal(byStored.balanceStatus, 'auth_rejected');
});

test('sync-snapshots blocks dead 02:47 token after 02:52 CLI 401 and allows genuine 06:00 re-login', t => {
  const { base, app, root, write, run } = makeFixture(t, { signinMode: 'auto' });
  const dir = path.join(base, 'workbuddy-auto-signin');
  const marker = path.join(dir, 'bound.log');
  write(path.join(dir, 'accounts', 'accounts.json'), { accounts: [{ uid: 'PRIVATE_UID_999', name: 'a', credential: 'a.info' }] });
  write(path.join(dir, 'signin.py'), [
    'import sys, pathlib',
    `pathlib.Path(${JSON.stringify(marker)}).write_text('bound', encoding='utf-8')`,
    'print(\'{"result":"BOUND"}\')',
  ].join('\n'));

  const t0201 = new Date(2026, 11, 28, 2, 1, 0).getTime();
  const t0247 = new Date(2026, 11, 28, 2, 47, 8).getTime();
  const t0600 = new Date(2026, 11, 28, 6, 0, 0).getTime();
  write(path.join(dir, 'accounts', 'a.info'), { account: { uid: 'PRIVATE_UID_999' }, auth: { accessToken: 'tok-0201', lastRefreshTime: t0201 } });
  write(app.profileAuthPath('a'), { account: { uid: 'PRIVATE_UID_999' }, auth: { accessToken: 'tok-0247-dead', lastRefreshTime: t0247 } });
  write(path.join(root, 'a', '.codebuddy', 'logs', '2026-12-28', 'session.log'), [
    '[2026/12/28 02:47:08.333] [Info] [pid=100] [AuthenticationManager]  [] [AuthRefresh] succeeded: durationMs=2755, sessionPublished=true',
    '[2026/12/28 02:52:56.366] [Warning] [pid=100] [AuthInterceptor] business API 401, deferring to refreshSession: baseURL=https://copilot.tencent.com',
    '[2026/12/28 02:52:56.400] [Error] [pid=100] [abc]  refresh token error: Error: Request failed with status code 401',
    '[2026/12/28 02:52:56.401] [Warning] [pid=100] [AuthenticationManager] [SignError: Failed to refresh token (session site mismatch)]  [] [AuthRefresh] failed: kind=transient, durationMs=10, retry=true, sessionPreserved=true',
  ].join('\n'));

  assert.equal(run(['sync-snapshots']).status, 0);
  assert.equal(fs.existsSync(marker), false, 'dead token must NOT be synced to snapshot');
  const rejRaw = fs.readFileSync(app.rejectionsFile, 'utf8');
  assert.doesNotMatch(rejRaw, /PRIVATE_UID_999|tok-0247-dead/);
  assert.equal(JSON.parse(rejRaw).rejections[uidHash('PRIVATE_UID_999')].source, 'cli_log');

  // Re-login after 02:52:56 with a new token and newer lastRefreshTime -> allowed
  write(app.profileAuthPath('a'), { account: { uid: 'PRIVATE_UID_999' }, auth: { accessToken: 'tok-0600-fresh', lastRefreshTime: t0600 } });
  assert.equal(run(['sync-snapshots']).status, 0);
  assert.equal(fs.existsSync(marker), true, 'genuinely newer re-login should sync');
});

test('signin.log AUTH_REJECTED blocks re-syncing same dead snapshot token but allows newer replacement login', t => {
  const { base, app, write } = makeFixture(t, { signinMode: 'auto' });
  const dir = path.join(base, 'workbuddy-auto-signin');
  const marker = path.join(dir, 'bound.log');
  write(path.join(dir, 'accounts', 'accounts.json'), { accounts: [{ uid: 'u1', name: 'a', credential: 'a.info' }] });
  write(path.join(dir, 'signin.py'), [
    'import pathlib',
    `pathlib.Path(${JSON.stringify(marker)}).write_text('bound', encoding='utf-8')`,
    'print(\'{"result":"BOUND"}\')',
  ].join('\n'));
  const t0201 = new Date(2026, 11, 28, 2, 1, 0).getTime();
  const t0205 = new Date(2026, 11, 28, 2, 5, 0).getTime();
  const t0500 = new Date(2026, 11, 28, 5, 0, 0).getTime();
  write(path.join(dir, 'accounts', 'a.info'), { account: { uid: 'u1' }, auth: { accessToken: 'tok-0201', lastRefreshTime: t0201 } });
  write(app.profileAuthPath('a'), { account: { uid: 'u1' }, auth: { accessToken: 'tok-0201', lastRefreshTime: t0201 } });
  const reg = app.loadAutoRegistry();
  const fp0201 = credentialFingerprint('u1', t0201, 'tok-0201');
  const signinByAcct = { a: { result: 'AUTH_REJECTED', http: 401, tsMs: t0500 } };
  const rejections = { [uidHash('u1')]: { rejectedAtMs: t0500, lastRefreshMs: t0201, fingerprint: fp0201, source: 'signin_log', http: 401 } };

  // Same dead token (force corrupt snapshot so snapshotNeeded returns true) -> still blocked
  write(path.join(dir, 'accounts', 'a.info'), '{corrupt');
  const blocked = app.ensureAutoSignin({ id: 'a', name: 'a' }, app.readProfileAuth('a'), null, reg, { allowBind: true, rejections, signinByAcct });
  assert.equal(blocked.blockedReason, 'auth_rejected');
  assert.equal(fs.existsSync(marker), false);

  // Newer replacement login (02:05 > 02:01, different fingerprint) -> allowed even before 05:00
  write(path.join(dir, 'accounts', 'a.info'), { account: { uid: 'u1' }, auth: { accessToken: 'tok-0201', lastRefreshTime: t0201 } });
  write(app.profileAuthPath('a'), { account: { uid: 'u1' }, auth: { accessToken: 'tok-0205', lastRefreshTime: t0205 } });
  const allowed = app.ensureAutoSignin({ id: 'a', name: 'a' }, app.readProfileAuth('a'), null, app.loadAutoRegistry(), { allowBind: true, rejections, signinByAcct });
  assert.equal(allowed.changed, true);
  assert.equal(fs.existsSync(marker), true);
});

test('CLI auth log extractor returns strictly redacted summaries, ignores memwatch/symlinks and deduplicates alerts', t => {
  const { base, write } = makeFixture(t);
  const profileHome = path.join(base, 'prof');
  const secretToken = 'SECRET_BEARER_TOKEN_1234567890';
  const secretEmail = 'user@example-private.invalid';
  const secretPrompt = 'CONFIDENTIAL_PROMPT_TEXT_XYZ';
  const secretUid = '999988887777666655554444';
  const day = formatLocalDate(Date.now());
  const logLines = [
    `[2026/12/28 00:30:43.479] [Error] [pid=10] [x]  refresh token error: Error: Request failed with status code 401`,
    `[2026/12/28 02:47:08.333] [Info] [pid=20] [AuthenticationManager]  [] [AuthRefresh] succeeded: durationMs=2755, sessionPublished=true`,
    `[2026/12/28 02:47:09.000] [Info] [pid=20] [Chat] user prompt: ${secretPrompt} Bearer ${secretToken} ${secretEmail} uid=${secretUid}`,
    `[2026/12/28 02:52:55.900] [Warning] [pid=20] [abc]  [AuthRefresh] endpoint https://copilot.tencent.com mismatches session domain www.codebuddy.cn; pin refresh to https://www.codebuddy.cn`,
    `[2026/12/28 02:52:56.366] [Error] [pid=20] [ModelProvider]  [cbc-kw=MODEL_REQUEST] [ModelProvider] Error response: status=401, code=undefined, message=Request failed with status code 401 Bearer ${secretToken}`,
    `[2026/12/28 02:52:56.400] [Error] [pid=20] [x]  refresh token error: Error: Request failed with status code 401`,
    `[2026/12/28 02:52:56.401] [Warning] [pid=20] [AuthenticationManager] [SignError: Failed to refresh token (session site mismatch)]  [] [AuthRefresh] failed: kind=transient, durationMs=200, retry=true, sessionPreserved=true`,
    `[2026/12/28 02:53:01.000] [Info] [pid=20] [AuthenticationManager]  [AuthRefresh] skipped: reason=attempt-cooldown, remainingMs=25000`,
    `[2026/12/28 02:58:01.000] [Warning] [pid=20] [cbc-kw=ACP] Prompt failed: sessionId=${secretUid}, rpcCode=-32000, httpStatus=401, bizCode=401, category=auth`,
  ].join('\n');
  write(path.join(profileHome, '.codebuddy', 'logs', day, 'chat.log'), logLines);
  write(path.join(profileHome, '.codebuddy', 'logs', 'memwatch', 'cli-memwatch-1.log'), logLines);
  const direct = parseCliAuthLogText(logLines);
  assert.ok(direct.cooldownSkipCount === 1);

  const summary = scanProfileCliAuthLogs(profileHome);
  assert.equal(summary.scannedFiles, 1);
  assert.equal(summary.crossSiteDetected, true);
  assert.equal(summary.cooldownSkipCount, 1);
  assert.equal(summary.activeRejection, true);
  assert.equal(summary.firstRejection.event, 'model_401');
  assert.equal(summary.latestRejection.event, 'acp_401');
  const failedEvt = summary.events.find(e => e.event === 'auth_refresh_failed');
  assert.equal(failedEvt.httpStatus, 401);
  assert.equal(failedEvt.crossSite, true);
  assert.equal(failedEvt.kind, 'transient');
  assert.equal(failedEvt.retry, true);
  assert.equal(failedEvt.sessionPreserved, true);
  const serialized = JSON.stringify(summary);
  for (const secret of [secretToken, secretEmail, secretPrompt, secretUid]) {
    assert.equal(serialized.includes(secret), false, `must not leak ${secret}`);
  }

  // Watch alert fires once per episode
  const nowMs = Date.now();
  const alertItem = {
    profileId: 'a',
    name: 'acct',
    firstRejection: { ts: `${day} 02:52:56`, tsMs: nowMs - 60_000, httpStatus: 401 },
    latestRejection: { ts: `${day} 02:58:01`, tsMs: nowMs - 30_000, httpStatus: 401 },
    rejectedCount: 3,
    crossSiteDetected: true,
    cooldownSkipCount: 1,
  };
  const r1 = evaluateWatchAlerts(null, {}, null, [], nowMs, [alertItem]);
  assert.equal(r1.toasts.length, 1);
  assert.match(r1.toasts[0].message, /401/);
  const r2 = evaluateWatchAlerts(r1.nextWatch, {}, null, [], nowMs + 60_000, [
    { ...alertItem, latestRejection: { ts: `${day} 03:03:01`, tsMs: nowMs + 30_000, httpStatus: 401 }, rejectedCount: 4 },
  ]);
  assert.equal(r2.toasts.length, 0);
});

test('post-save refresh in isolated login persists newer same-UID token and ignores different UID', async t => {
  const { app, root, entry } = makeFixture(t, { signinMode: 'off' });
  const target = app.profileAuthPath('a');
  const rel = path.relative(app.home('a'), target);
  const t1 = Date.now() - 10_000;
  const t2 = t1 + 5_000;
  const t3 = t2 + 5_000;
  fs.writeFileSync(entry, `
    const fs=require('fs'),path=require('path');
    const f=path.join(process.env.HOME,${JSON.stringify(rel)});
    const real=${JSON.stringify(target)};
    const readTok=()=>{try{return JSON.parse(fs.readFileSync(real,'utf8')).auth.accessToken;}catch{return '';}};
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,JSON.stringify({account:{uid:'u1'},auth:{accessToken:'tok-1',lastRefreshTime:${t1}}}));
    let stage=1;
    const iv=setInterval(()=>{
      if(stage===1 && readTok()==='tok-1'){
        stage=2;
        fs.writeFileSync(f,JSON.stringify({account:{uid:'u1'},auth:{accessToken:'tok-2',lastRefreshTime:${t2}}}));
      } else if(stage===2 && readTok()==='tok-2'){
        stage=3;
        fs.writeFileSync(f,JSON.stringify({account:{uid:'u2'},auth:{accessToken:'tok-wrong',lastRefreshTime:${t3}}}));
        setTimeout(()=>{clearInterval(iv);process.exit(0);},300);
      }
    },40);
    setTimeout(()=>{clearInterval(iv);process.exit(2);},4000);
  `);
  const saved = await loginIsolated({
    root,
    store: app.terminalContext().store,
    id: 'a',
    entry,
    env: dir => app.cliEnvironment(dir, { ...process.env }),
    sessions: sessions(root, app.log),
    log: app.log,
  });
  assert.equal(saved, true);
  const finalPayload = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(finalPayload.account.uid, 'u1');
  assert.equal(finalPayload.auth.accessToken, 'tok-2');
  assert.equal(finalPayload.auth.lastRefreshTime, t2);
});

test('capture(false) retries transient lock errors and wrong UID emits immediate feedback', async t => {
  const { app, root, entry } = makeFixture(t, { signinMode: 'off' });
  const rel = path.relative(app.home('a'), app.profileAuthPath('a'));
  const lockDir = app.profilesFile + '.lock';
  fs.mkdirSync(lockDir);
  // Hold the lock from a real external process so Node's synchronous sleepSync does not block its release.
  const holder = cp.spawn(process.execPath, ['-e',
    `const fs=require('fs'),p=require('path');` +
    `fs.writeFileSync(p.join(process.argv[1],process.pid+'-busy'),'');` +
    `setTimeout(()=>{fs.rmSync(process.argv[1],{recursive:true,force:true});process.exit(0);},450);`,
    lockDir,
  ], { stdio: 'ignore' });
  await new Promise(resolve => {
    const waitLock = setInterval(() => {
      if (fs.readdirSync(lockDir).length) { clearInterval(waitLock); resolve(); }
    }, 10);
  });
  fs.writeFileSync(entry, `
    const fs=require('fs'),path=require('path');
    const f=path.join(process.env.HOME,${JSON.stringify(rel)});
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,JSON.stringify({account:{uid:'u1'},auth:{accessToken:'tok-retry',lastRefreshTime:${Date.now()}}}));
    setTimeout(()=>process.exit(0),1100);
  `);
  const res = await loginIsolated({
    root,
    store: app.terminalContext().store,
    id: 'a',
    entry,
    env: dir => app.cliEnvironment(dir, { ...process.env }),
    sessions: sessions(root, app.log),
    log: app.log,
  });
  if (holder.exitCode === null) await new Promise(resolve => holder.once('close', resolve));
  assert.equal(res, true);
  assert.equal(JSON.parse(fs.readFileSync(app.profileAuthPath('a'), 'utf8')).auth.accessToken, 'tok-retry');

  // Wrong UID feedback fires immediately before CLI exits
  const notices = [];
  let sawBeforeExit = false;
  fs.writeFileSync(entry, `
    const fs=require('fs'),path=require('path');
    const f=path.join(process.env.HOME,${JSON.stringify(rel)});
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,JSON.stringify({account:{uid:'wrong-uid'},auth:{accessToken:'tok-bad'}}));
    setTimeout(()=>process.exit(0),500);
  `);
  await assert.rejects(() => loginIsolated({
    root,
    store: app.terminalContext().store,
    id: 'a',
    entry,
    env: dir => app.cliEnvironment(dir, { ...process.env }),
    sessions: sessions(root, app.log),
    log: app.log,
    onFeedback: msg => { notices.push(msg); sawBeforeExit = true; },
  }), /不符/);
  assert.equal(sawBeforeExit, true);
  assert.match(notices.join(''), /不符/);
  assert.equal(JSON.parse(fs.readFileSync(app.profileAuthPath('a'), 'utf8')).account.uid, 'u1');
});

test('loginIsolated cleans up .login-* and session marker when interrupted by SIGINT', async t => {
  const { app, root, entry } = makeFixture(t, { signinMode: 'off' });
  const beforeSig = process.listenerCount('SIGINT');
  fs.writeFileSync(entry, `setTimeout(()=>process.exit(0),2000);`);
  const task = loginIsolated({
    root,
    store: app.terminalContext().store,
    id: 'a',
    entry,
    env: dir => app.cliEnvironment(dir, { ...process.env }),
    sessions: sessions(root, app.log),
    log: app.log,
  });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(process.listenerCount('SIGINT'), beforeSig + 1);
  // Two SIGINTs within 1.5s terminate a stalled login child and trigger cleanup.
  process.emit('SIGINT');
  process.emit('SIGINT');
  await assert.rejects(() => task, /异常退出/);
  assert.equal(process.listenerCount('SIGINT'), beforeSig);
  assert.equal(fs.readdirSync(root).some(x => x.startsWith('.login-')), false);
  assert.equal(sessions(root, app.log).count('a'), 0);
});

test('cleanupStaleLoginDirs deletes dead-owner and stale legacy dirs while protecting active ones', t => {
  const { root } = makeFixture(t);
  const nowMs = Date.now();
  const mk = (name, owner, ageMs) => {
    const d = path.join(root, name);
    fs.mkdirSync(path.join(d, '.codebuddy'), { recursive: true });
    if (owner !== null) fs.writeFileSync(path.join(d, '.cb-owner'), String(owner));
    if (ageMs) {
      const old = new Date(nowMs - ageMs);
      fs.utimesSync(path.join(d, '.codebuddy'), old, old);
      fs.utimesSync(d, old, old);
    }
    return d;
  };
  const deadOwner = mk('.login-dead11', 99999999, 0);
  const liveOwner = mk('.login-live11', process.pid, 48 * 3600 * 1000);
  const oldLegacy = mk('.login-oldleg', null, 48 * 3600 * 1000);
  const newLegacy = mk('.login-newleg', null, 1000);
  const unrelated = mk('other-folder', null, 48 * 3600 * 1000);

  // When a live login session exists, legacy dirs are preserved.
  const sessDir = path.join(root, '.sessions');
  fs.mkdirSync(sessDir, { recursive: true });
  const liveSess = path.join(sessDir, `${process.pid}-login-a`);
  fs.writeFileSync(liveSess, '');
  const r1 = cleanupStaleLoginDirs(root, () => {}, { nowMs });
  assert.deepEqual(r1, ['.login-dead11']);
  assert.equal(fs.existsSync(deadOwner), false);
  assert.equal(fs.existsSync(oldLegacy), true);

  // Once no live login session exists, >24h legacy dir is removed; live owner, fresh legacy, unrelated stay.
  fs.rmSync(liveSess);
  const r2 = cleanupStaleLoginDirs(root, () => {}, { nowMs });
  assert.deepEqual(r2, ['.login-oldleg']);
  assert.equal(fs.existsSync(oldLegacy), false);
  assert.equal(fs.existsSync(liveOwner), true);
  assert.equal(fs.existsSync(newLegacy), true);
  assert.equal(fs.existsSync(unrelated), true);
});

test('cliEnvironment removes auth tokens and normalizes isolated keys case-insensitively without altering APPDATA', t => {
  const { app, base } = makeFixture(t);
  const dir = path.join(base, 'iso');
  const appData = path.join(base, 'OrigRoaming');
  const localAppData = path.join(base, 'OrigLocal');
  const out = app.cliEnvironment(dir, {
    userprofile: base,
    home: base,
    codebuddy_config_dir: 'C:\\bad',
    workbuddy_config_dir: 'C:\\bad2',
    codebuddy_api_key: 's1',
    CodeBuddy_Auth_Token: 's2',
    workbuddy_api_key: 's3',
    WorkBuddy_Auth_Token: 's4',
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
  });
  assert.equal(out.USERPROFILE, dir);
  assert.equal(out.HOME, dir);
  assert.equal(out.CODEBUDDY_CONFIG_DIR, path.join(dir, '.codebuddy'));
  assert.equal(out.WORKBUDDY_CONFIG_DIR, path.join(dir, '.workbuddy'));
  assert.equal(out.home, undefined);
  assert.equal(out.userprofile, undefined);
  assert.equal(out.codebuddy_config_dir, undefined);
  assert.equal(out.workbuddy_config_dir, undefined);
  for (const k of Object.keys(out)) {
    assert.doesNotMatch(k, /^(codebuddy|workbuddy)_(api_key|auth_token)$/i);
  }
  assert.equal(out.APPDATA, appData);
  assert.equal(out.LOCALAPPDATA, localAppData);
});

test('in-flight probe and batch 401 cannot poison replacement credentials', t => {
  const {base,bin,app,write}=makeFixture(t,{signinMode:'auto',pythonExe:process.execPath});
  const dir=path.join(base,'workbuddy-auto-signin');
  const file=app.profileAuthPath('a'),snap=path.join(dir,'accounts','a.info');
  write(path.join(dir,'signin.py'),'');
  write(path.join(dir,'accounts','accounts.json'),{accounts:[{uid:'u',name:'a',credential:'a.info'}]});
  const login=n=>({account:{uid:'u'},auth:{accessToken:'fake'+n,lastRefreshTime:n}});
  for(const target of [file,snap]){
    write(target,login(1));
    write(path.join(bin,'cb_balance.py'),[
      "require('fs').writeFileSync("+JSON.stringify(target)+","+JSON.stringify(JSON.stringify(login(2)))+");",
      "console.log(JSON.stringify({registry_ok:true,accounts:[{uid:'u',http:401,status:'auth_rejected'}]}));"
    ].join('\n'));
    if(target===file) assert.match(app.terminalContext().onlineCheck('a'),/变化/);
    else assert.equal(app.getBalances(true,false).accounts[0].status,'pending');
    assert.ok(!fs.existsSync(app.rejectionsFile));
  }
});

test('direct sync, diagnostics, cache and persistent CLI rejection agree after a quick refresh', t=>{
  const {base,root,app,write}=makeFixture(t,{signinMode:'auto'});
  const dir=path.join(base,'workbuddy-auto-signin');
  write(path.join(dir,'signin.py'),'');
  write(path.join(dir,'accounts','accounts.json'),{accounts:[{uid:'u',name:'a',credential:'a.info'}]});
  const p={id:'a',name:'a',boundUid:'u'};
  write(app.profilesFile,{active:'a',profiles:[p]});
  const log=path.join(root,'a','.codebuddy','logs','2026-12-28','session.log');
  const reject='[2026/12/28 01:00:00.000] [Warning] [pid=42] [AuthInterceptor] business API 401, deferring to refreshSession';
  const ts=new Date(2026,11,28,1).getTime();
  const login=n=>write(app.profileAuthPath('a'),{account:{uid:'u'},auth:{accessToken:'fake'+n,lastRefreshTime:n}});
  login(ts-2000);
  write(log,reject);
  const check=()=>app.ensureAutoSignin(p,app.readProfileAuth('a'),null,app.loadAutoRegistry(),{allowBind:false});
  assert.equal(check().blockedReason,'auth_rejected');
  app.syncSnapshots();
  assert.ok(fs.existsSync(app.rejectionsFile));
  login(ts+420);
  write(log,reject+'\n[2026/12/28 01:00:00.450] [Info] [pid=42] [AuthRefresh] succeeded: sessionPublished=true');
  assert.equal(check().needsSync,true);
  const data=app.terminalContext().menuData(false,true);
  assert.equal(data.snapshot.profiles[0].cliAuthRejected,false);
  assert.equal(accountCheck(data,p).attention,false);
  app.syncSnapshots();
  assert.equal(JSON.parse(fs.readFileSync(app.rejectionsFile)).rejections[uidHash('u')],undefined);
});

test('orphan sweep preserves a pending login even if its parent is gone', t=>{
  const {app,root,write}=makeFixture(t);
  const id='.login-pend01';
  write(path.join(root,id,'.cb-owner'),'99999999');
  write(app.profileAuthPath(id),{account:{uid:'u'},auth:{accessToken:'pending'}});
  assert.deepEqual(cleanupStaleLoginDirs(root),[]);
  assert.equal(app.readProfileAuth(id).uid,'u');
});

test('failed write keeps staged credentials for recovery without auto-importing them', async t=>{
  const {root,app,entry,write}=makeFixture(t,{signinMode:'off'});
  const rel=path.relative(app.home('a'),app.profileAuthPath('a'));
  write(entry,`
    const fs=require('fs'), path=require('path');
    const file=path.join(process.env.HOME,${JSON.stringify(rel)});
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,JSON.stringify({account:{uid:'u'},auth:{accessToken:'pending'}}));
  `);
  fs.mkdirSync(app.profilesFile+'.bak');
  await assert.rejects(app.isolated('a'),/EISDIR|EPERM|EACCES|EEXIST|ENOTEMPTY/);
  const dir=fs.readdirSync(root).find(x=>x.startsWith('.login-'));
  assert.ok(dir);
  assert.equal(app.readProfileAuth(dir).uid,'u');
  assert.equal(app.readProfileAuth('a').exists,false);
});
