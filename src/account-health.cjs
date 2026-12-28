'use strict';
const {formatLocalTime}=require('./files.cjs');
const {activeCliRejection,isCredentialNewerThan,balanceStaleThresholdMs}=require('./status.cjs');

// Only associate cached events through a UID. An account label can be reused.
function accountCheck(data,p,previous) {
  const {authMap,reg,balRes,signinByAcct,snapshot}=data;
  const auth=authMap[p.id];
  const row=snapshot.profiles.find(r=>r.id===p.id);
  const problems=[], notes=[], evidence=[];
  const add=(label,tip)=>problems.push({label,tip});
  if (auth.ok && p.boundUid && auth.uid!==p.boundUid)
    add('身份不符','登录身份与原绑定不同，可能切错账号或被覆盖。请先核对登录账号。');
  if (row.conflictWith?.length)
    add('撞号','与 '+row.conflictWith.join('、')+' 使用同一身份，请检查是否重复登录。');
  const other=auth.ok && data.db.profiles.find(x=>x.id!==p.id && x.boundUid===auth.uid);
  if (other && !row.conflictWith?.includes(other.name))
    add('跨配置登录','当前身份也绑定在 '+other.name+'，请确认是否登录错了配置。');
  if (auth.logoutMarker) add('已登出','本地存在登出标记，请确认是否主动退出。');
  if (!auth.ok) add(auth.exists?'凭据不可读':'无凭据','当前没有可用的本地登录记录。');
  if (auth.refreshExpired) add('刷新已过期','刷新凭据已过期，可能需要重新登录。');
  if (auth.expired) add('访问已过期','访问凭据已过期，仅凭过期无法判断是否串号。');
  if (row.blockedReason==='name_collision') add('签到同名','签到记录中的同名账号绑定了其他身份。');

  if (previous?.ok && auth.ok && previous.uid!==auth.uid)
    add('身份变化','与上一次读取相比，登录身份发生变化，请核对是否重新登录或被覆盖。');
  else if (auth.ok && !auth.logoutMarker && previous &&
           (previous.logoutMarker || (!previous.ok && !previous.exists)))
    notes.push('本次观察到凭据恢复，可能重新登录');
  else if (auth.ok && previous?.ok && previous.mtimeMs!==auth.mtimeMs)
    notes.push('凭据文件有更新，正常刷新也会写入');

  const uid=p.boundUid || (auth.ok && auth.uid);
  if (p.boundUid && auth.ok && p.boundUid!==auth.uid) notes.push('签到和余额记录按原绑定身份显示。');
  const accounts=reg.accounts;
  const bindings=uid ? accounts.filter(a=>a.uid===uid) : [];
  const binding=bindings.length===1 ? bindings[0] : null;
  const name=binding?.name.toLowerCase();
  const signin=name && accounts.filter(a=>a.name.toLowerCase()===name).length===1
    ? signinByAcct[name] : null;
  const balance=uid && balRes.accounts.find(b=>b?.uid && String(b.uid)===uid);
  const cliAuth=data.cliAuthByProfile?.[p.id] || null;
  const staleAfterMs=balanceStaleThresholdMs(snapshot.refreshMinutes);
  const date=t=>Number.isFinite(t) && t>0 ? formatLocalTime(t) : '时间未知';
  if (balance?.status==='mismatch') add('快照不符','余额缓存记录的签到快照与登记身份不符，请检查账号关联。');
  const failures=[];
  for (const [source,event,time] of [['签到',signin,signin?.tsMs],['余额',balance,balance?.sampledAt || balRes.ts]]) {
    if (!event) continue;
    const http401=Number(event.http)===401;
    const rejected=http401 || event.status==='auth_rejected' || event.result==='AUTH_REJECTED';
    const label=http401?'401':rejected?'认证被拒':event.result || event.status || '无状态';
    const ageNote=source==='余额' && event.ok && time>0 && Date.now()-time>staleAfterMs
      ? '（缓存较旧）' : '';
    evidence.push(source+'记录  '+date(time)+' · '+label+ageNote);
    if (rejected) failures.push({source,label,time});
  }
  if (cliAuth?.latestRejection) {
    const r=cliAuth.latestRejection;
    const flags=[cliAuth.crossSiteDetected?'跨站':'',cliAuth.cooldownSkipCount?'冷却跳过 '+cliAuth.cooldownSkipCount:''].filter(Boolean).join(' · ');
    evidence.push('CLI 日志  '+date(r.tsMs)+' · 401'+(flags?'（'+flags+'）':''));
    if (activeCliRejection(cliAuth)) failures.push({source:'CLI 日志',label:'401',time:r.tsMs});
    else notes.push('CLI 在此 401 后已续期成功');
  } else if (cliAuth?.crossSiteDetected) {
    evidence.push('CLI 日志  检测到认证域名与请求域名不一致');
  }
  if (failures.length) {
    const past=failures.every(f=>isCredentialNewerThan(auth,uid,f.time));
    const label=failures.some(f=>f.label==='401')?'401':'认证被拒';
    const tip=failures.map(f=>f.source+'曾返回 '+f.label).join('、');
    if (past) notes.unshift(tip+'，之后凭据有更新，是否恢复未知');
    else add('曾遇 '+label,tip+'。检查其他会话是否还在用旧登录，无法据此确定重连原因。');
  } else if (signin?.needsAttention || balance?.status==='network' || balance?.status==='forbidden') {
    notes.push('有查询异常，不能据此判断登录被覆盖');
  }
  const noHistory=auth.ok && !p.boundUid;
  if (noHistory) evidence.push('未保存原账号标识，无法判断这个位置以前登录的是谁。');
  if (auth.mtimeMs) evidence.push('凭据文件更新  '+date(auth.mtimeMs));
  if (auth.lastRefresh) evidence.push('上次刷新  '+date(auth.lastRefresh));
  if (auth.refreshExpiresAt) evidence.push('刷新凭据到期  '+date(auth.refreshExpiresAt));
  const labels=problems.map(x=>x.label);
  return {profile:p, attention:!!problems.length,
    summary:labels.join(' · ') || notes[0] || (noHistory?'已登录 · 暂无历史对照':'与原账号一致'),
    tip:problems[0]?.tip || notes[0] || (noHistory
      ? '无需重新登录。在账号页选择「确认账号身份」，以后就能核对是否换过号。'
      : '当前账号与本地记录一致。其他客户端的连接状态需另行确认。'),
    details:[...problems.map(x=>x.label+' · '+x.tip),...notes,...evidence]};
}
module.exports={accountCheck};
