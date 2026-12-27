'use strict';
const path = require('node:path');
const { accountCheck } = require('./account-health.cjs');
const { screen } = require('./screen.cjs');
const tabs = ['账号','设置'];
const settings = [
  ['signinMode','自动签到',['off','read','auto'],['关闭','只读','自动'], '关闭后仍可手动刷新积分。只读模式仅看缓存。首次开启签到请运行安装向导。'],
  ['theme','托盘主题',['system','light','dark'],['跟随系统','浅色','深色'],'调整托盘外观，终端沿用你的配色'],
  ['refreshMinutes','余额刷新间隔',[1,5,10,15,30,60],null,'打开托盘时检查缓存，间隔范围为 1 至 1440 分钟'],
  ['threshold','低余额提醒',[5,10,20,50,100],null,'余额低于此值时标黄，支持大于零的小数'],
  ['notifications','本地通知',[true,false],['开启','关闭'],'控制本机通知'],

];
function choices([key,,values,labels],current) {
  const list = [...values];
  if (!labels && !list.includes(current)) list.push(current);
  const options = list.map((value,i)=>({
    value, label:labels ? labels[i] : value+(key==='threshold'?' 积分':' 分钟')
  }));
  if (!labels) options.push({label:'自定义…'});
  return options;
}
const item = (label,detail,tone) => ({cells:[label],detail,tones:[tone]});
const quit = Symbol('quit');
async function start(factory, [direct,id]=[], ui=screen(process.stdin,process.stdout)) {
  let app, data, tab=direct==='settings'?tabs.indexOf('设置'):0, notice='', base, forced=false;
  let navigating=false, receivedKey=false;
  const cursor = tabs.map(()=>0);
  function refresh() {
    app = factory();
    data = app.menuData(forced);
    base = {snapshot:data.snapshot,preview:app.preview};
    if (forced) notice=data.snapshot.error || (data.snapshot.signinMode==='read'?'只读模式 · 已读取本地记录':
      data.snapshot.profiles.some(p=>p.balanceOk && !p.stale)?'余额已刷新':'未取得最新积分，请检查账号状态或网络');
    forced=false;
  }
  function guard() {
    if (!app.unchanged()) throw Error('设置已在其他窗口更新，请重新选择');
  }
  async function read(view) {
    ui.show({...base,...view});
    const k=await ui.read();
    receivedKey=true;
    if (k.ctrl && ['c','d'].includes(k.name)) throw quit;
    return k;
  }
  async function choose(view, index=0) {
    const n=view.items.length;
    if (!n) throw Error('暂无可选项');
    index=Math.min(index,n-1);
    let selected=view.items[index].saved;
    while (true) {
      const row=view.items[index];
      const adjustable=!!row.options;
      let items=view.items;
      if (adjustable) {
        const changed=selected!==row.saved;
        const value=row.options[selected].label;
        const detail=changed ? '当前为 '+row.options[row.saved].label+' · Enter 保存，移开或 Esc 取消' : row.detail;
        items=view.items.slice();
        items[index]={...row,cells:[row.cells[0],'← '+value+' →'+(changed?'  *':'')],
          tones:[null,changed?'amber':'mint'],detail};
      }
      const hint=adjustable ? 'Esc 返回    ↑↓ 选择    ←→ 调整    Enter 保存' : view.hint;
      const k=await read({...view,items,hint:hint || 'Esc 返回    ↑↓ 选择    Enter 确认',index,notice});
      if (adjustable && (k.name==='left' || k.name==='right')) {
        selected=(selected+(k.name==='left'?-1:1)+row.options.length)%row.options.length;
        notice='';
        continue;
      }
      const key=k.name;
      if (key==='escape') return null;
      if (key==='up' || key==='down') {
        index=(index+(key==='up'?-1:1)+n)%n;
        selected=view.items[index].saved;
        notice='';
      } else if (view.tabs && key==='tab') return {index,key,shift:k.shift};
      else if (!view.readOnly && (key==='return' || key==='enter')) {
        notice='';
        if (adjustable && selected===row.saved) continue;
        return {index,key:'return',selected};
      }
    }
  }
  async function pick(title,items,index=0) {
    return (await choose({title,items},index))?.index;
  }
  async function confirm(title,detail) {
    return await pick(title,[item('取消',detail),item('确认',detail,'amber')])===1;
  }
  async function text(title,help) {
    let value='';
    while (true) {
      const k=await read({title,items:[],input:value,help,hint:'Esc 取消    Enter 确认'});
      if (k.name==='escape') return;
      if (k.name==='return'||k.name==='enter') return value.trim() || undefined;
      if (k.name==='backspace') value=[...value].slice(0,-1).join('');
      else if (k.ctrl && k.name==='u') value='';
      else if (!k.ctrl && !k.meta && k.text && !/[\x00-\x1f\x7f]/.test(k.text)) value+=k.text;
    }
  }
  async function preferences() {
    const items=settings.map(spec=>{
      const [key,label,,,detail]=spec;
      const options=choices(spec,app.prefs[key]);
      const saved=options.findIndex(o=>o.value===app.prefs[key]);
      return {cells:[label,options[saved].label],tones:[null,'mint'],detail,options,saved};
    });
    items.push(item('版本更新','检查 GitHub 正式版 · 设置自动检查和忽略版本'),
      item('健康检查','本地筛查身份变化、撞号、登录过期和认证被拒的记录'),
      item('项目绑定','高级选项 · 从指定文件夹启动时自动使用对应账号，不改变默认账号'));
    const a=await home(items,{head:['偏好设置','选项'],widths:w=>[Math.min(26,Math.floor(w*.48))]});
    if (!a) return;
    if (a.index===settings.length) return updates();
    if (a.index===settings.length+1) return diagnostics();
    if (a.index===settings.length+2) return projects();
    const [key,label,,,help]=settings[a.index];
    let value=items[a.index].options[a.selected].value;
    if (value===undefined) {
      const v=await text(label,help);
      if (!v) return;
      value=Number(v);
    }
    if (key==='signinMode' && value==='auto' &&
        !await confirm('启用自动联动？','开启凭据快照同步和在线查询，不会新建计划任务')) return;
    guard();
    app.save(key,value);
    notice='✓ 已保存  ·  '+label;
  }
  async function home(items,opts={}) {
    const hint=tab ? 'Esc 返回    ↑↓ 选择    Enter 打开    Tab 分区' :
      'Esc 退出    ↑↓ 选择    Enter 确认    Tab 设置';
    const a=await choose({tabs,tab,items,hint,...opts},cursor[tab]);
    navigating=!a || a.key==='tab';
    if (!a) { if (!tab) throw quit; tab=0; notice=''; return; }
    cursor[tab]=a.index;
    if (a.key==='tab') {
      tab=(tab+tabs.length+(a.shift?-1:1))%tabs.length;
      notice='';
      return;
    }
    return a;
  }
  async function updates() {
    if(app.preview){notice='离线体验不检查更新';return;}
    const u=require('./update.cjs'), s=u.state();
    const options=[item('立即检查','只查询 GitHub，不自动下载或安装'),
      item(s.auto===false?'恢复自动检查':'关闭自动检查','托盘每 24 小时自动检查一次')];
    if(s.ignore) options.push(item('恢复版本提醒',s.ignore));
    const i=await pick('版本更新  ·  v'+u.version,options);
    if(i===undefined)return;
    if(i===1){u.save({auto:s.auto===false,manual:false}); notice=s.auto===false?'已开启自动检查':'已关闭自动检查';return;}
    if(i===2){u.save({ignore:''});notice='已恢复提醒';return;}
    ui.show({...base,title:'版本更新',items:[],notice:'正在检查 GitHub…',hint:''});
    const tag=await u.check(true);
    if(!tag){notice='当前已是最新正式版';return;}
    const choice=await pick('发现新版本  '+tag,[
      item('提醒我更新','请打开托盘，点击底部更新提示'),
      item('忽略此版本','下个正式版仍会提醒')]);
    if(choice!==undefined){
      u.save({ignore:choice===1?tag:''});
      notice=choice===1?'已忽略 '+tag:'请打开托盘，点击底部更新提示';
    }
  }

  async function projects() {
    const {db,visible}=data;
    const rules=db.projects || [];
    const items=rules.map(r=>{
      const p=db.profiles.find(x=>x.id===r.id);
      return {cells:[p ? p.name+(p.hidden?' (隐藏)':''):'不可用',r.dir],tones:[null,'muted'],detail:r.dir};
    });
    items.push(item('＋ 新建绑定','选择文件夹和账号，仅影响新开的 CLI','mint'));
    const a=await choose({title:'项目绑定',items,head:['绑定账号','项目文件夹'],widths:w=>[Math.min(24,Math.floor(w*.38))]});
    if (!a) return;
    const rule=rules[a.index];
    let dir=rule?.dir;
    if (!dir) {
      const how=await pick('选择项目目录',[item('粘贴完整路径','可直接粘贴带引号的路径'),item('当前工作目录',process.cwd())]);
      if (how===undefined) return;
      dir=how ? process.cwd() : (await text('项目文件夹','粘贴项目的完整路径'))?.replace(/^"|"$/g,'');
      if (!dir) return;
    }
    const list=visible.map(p=>item(p.name+(p.id===rule?.id?'   ✓':''),dir));
    if (rule) list.push(item('解除绑定',dir,'amber'));
    const i=await pick('绑定到账号',list,Math.max(0,visible.findIndex(x=>x.id===rule?.id)));
    if (i===undefined) return;
    const target=visible[i];
    if (!target && !await confirm('解除绑定？',dir)) return;
    if (!rule && rules.some(r=>path.resolve(r.dir).toLowerCase()===path.resolve(dir).toLowerCase()) &&
        !await confirm('覆盖已有绑定？',dir)) return;
    guard();
    app.store.mapProject(dir,target?.id || null,db.revision);
    notice='✓ 项目绑定已更新，仅影响新启动的 CLI';
  }
  async function rename(p) {
    if (!p) throw Error('账号已隐藏或移除');
    const name=await text('修改备注  ·  '+p.name,'输入新备注，原目录和签到名保持不变');
    if (name) {
      guard();
      app.store.rename(p.id,data.db.revision,name);
      notice='✓ 已改名为 '+name;
    }
  }
  async function launch(p,login) {
    if(!login){
      const warnings=[];
      ui.show({...base,title:p.name,items:[],notice:'正在检查会话…',hint:''});
      app.warnings(t=>warnings.push(t));
      const info=warnings.join('  ') || '已有会话保持原账号';
      if(await pick('当前默认  ·  '+p.name,[item('取消',info),item('启动 CodeBuddy',info,'mint')])!==1)return;
    }
    guard();
    if(login && app.sessions?.count(p.id)){notice='请先关闭此账号的 CLI 或 Orca 会话，再登录修复';return false;}
    ui.close();
    let post;
    try {
      if(login && process.stdout.isTTY) process.stdout.write('进入 CodeBuddy 后，在 > 后输入 /login 并回车。授权成功后输入 /exit 返回。\n');
      post=await app.launchAndSync(p.id,login);
    }
    finally { ui.open(); }
    process.exitCode=post.code;
    if(post.notice){notice=post.notice;return false;}
    notice=post.ensure ? app.describeEnsure(post.profile || p,post.ensure) : 'CLI 已退出，退出码 '+post.code;
    if(login && post.auth?.ok && !post.auth.expired && !post.auth.logoutMarker && post.ensure && !post.ensure.blockedReason){
      if(!post.ensure.error) forced=true;
      else notice='已登录，签到联动失败：'+post.ensure.error;
      return true;
    }
    if(login && !post.auth?.ok && post.code===0) notice='登录未完成，选中该账号按 Enter 重试';
    if(post.ensure?.blockedReason==='uid_mismatch') notice='身份不符，请在账号管理中登录修复';
  }
  async function accounts() {
    const {snapshot,db,visible}=data;
    const items=snapshot.profiles.map(p=>{
      const health=app.health(p), sign=app.signin(p);
      return {cells:[p.name+(p.active?'  ✓':''),health,sign],
        tones:[p.active?'mint':null,p.blockedReason || (!p.balanceOk && p.severity==='error')?'red':p.low || p.stale || (!p.balanceOk && p.balanceStatus)?'amber':'green',
          !p.signinEnabled?'muted':p.blockedReason || p.signinError?'red':p.signinPending || !p.todaySigned?'amber':'green'],
        detail:p.loggedIn===false ? 'Enter 登录此账号' : p.blockedReason ? health+' · 在「账号管理」中选择登录修复' :
          p.active ? '当前默认账号 · 切换只影响新会话' : 'Enter 将 '+p.name+' 设为默认账号'};
    });
    items.push(item('刷新余额','重新读取所有账号的余额'),item('账号管理','添加、改名、排序、登录修复、隐藏或恢复'),
      item('启动 CodeBuddy','使用默认账号 '+data.current.name));
    if (data.unbound?.length) items.push(item('确认账号身份','首次设置一次，方便以后发现登错账号或登录被覆盖。不会切号。'));
    const a=await home(items,{head:['账号  ✓ 默认','余额 / 状态','今日签到'],
      widths:w=>[Math.min(27,Math.floor(w*.32)),Math.min(23,Math.floor(w*.31))]});
    if (!a) return;
    if (a.index>=visible.length) {
      const action=a.index-visible.length;
      cursor[0]=visible.findIndex(x=>x.id===db.active);
      guard();
      if (action===1) return manage();
      if (action===2) return launch(data.current,false);
      if (action===3) {
        const choices=data.unbound.map(p=>{
          const auth=data.authMap[p.id];
          return item(p.name+'  ·  '+auth.nickname,'核对当前登录账号，确认后将其作为今后的对照。');
        });
        const i=choices.length===1?0:await pick('选一个账号核对身份',choices);
        if(i===undefined) return;
        const profile=data.unbound[i],auth=data.authMap[profile.id];
        if(!await confirm('记住 '+profile.name+' 的当前身份？',auth.nickname+' · '+app.uidHint(auth.uid)+' · 只保存在本机，不会重新登录。')) return;
        guard();
        app.store.bindIdentity(profile.id,auth.uid,profile.boundUid,db.revision||0);
        notice='✓ 已记住 '+profile.name+' 的身份，以后登录不符时会提醒你';
        return;
      }
      ui.show({...base,title:'刷新余额',items:[],notice:'正在读取余额…',hint:''});
      forced=true;
      return;
    }
    const p=visible[a.index];
    if(snapshot.profiles[a.index].loggedIn===false && !app.preview) return launch(p,true);
    if (p.id===db.active) { navigating=true; return; }
    guard();
    app.store.select(p.id);
    const warnings=[];
    app.warnings(t=>warnings.push(t));
    notice='✓ 默认账号  ·  '+p.name+'    '+(warnings.join('  ') || '已有会话保持原账号');
  }
  async function manage() {
    const {db,visible}=data;
    const actions=[
      ['add','添加账号','输入备注后直接登录，成功后设为默认'],['rename','修改备注','保留登录状态和原目录'],
      ['move','调整顺序','同步调整托盘顺序'],['login','登录修复','保持默认账号不变'],
      ['restore','恢复账号','从隐藏列表选择'],['hide','隐藏账号','保留本地数据']
    ];
    const action=await pick('账号管理',actions.map(([,label,help])=>item(label,help)));
    if (action===undefined) return;
    const [key,label]=actions[action];
    let index, p;
    if (key!=='add' && key!=='restore') {
      index=await pick(label,visible.map(x=>item(x.name,x.id===db.active?'当前默认账号':label+' · '+x.name)),cursor[0]);
      if (index===undefined) return;
      p=visible[index];
    }
    guard();
    if (key==='rename') return rename(p);
    if (key==='move') {
      const i=await pick('移动 '+p.name+' 到',visible.map((x,j)=>item((j+1)+'   '+x.name+(x===p?'  ✓':''),'同步调整托盘顺序')),index);
      if (i===undefined || i===index) return;
      guard();
      app.store.move(p.id,db.revision,i+1);
      cursor[0]=i;
      notice='✓ 顺序已更新';
    } else if (key==='hide') {
      if (p.id===db.active) throw Error('请先切换默认账号，再隐藏此账号');
      if (!await confirm('隐藏 '+p.name+'？','保留账号数据，可在管理中恢复')) return;
      guard();
      app.store.setHidden(p.id,true);
      notice='✓ 已隐藏 '+p.name;
    } else if (key==='restore') {
      const list=db.profiles.filter(x=>x.hidden);
      if (!list.length) throw Error('没有隐藏的账号');
      const i=await pick('恢复账号',list.map(x=>item(x.name,'恢复到账号列表')));
      if (i===undefined) return;
      guard();
      app.store.setHidden(list[i].id,false);
      notice='✓ 已恢复 '+list[i].name;
    } else if (key==='login') return launch(p,true);
    else if (key==='add') {
      const name=await text('添加账号','输入备注后将打开官方登录，按提示扫码，完成后退出 CLI');
      if (!name) return;
      guard();
      const added=app.store.add(name,!!app.preview);
      const profile=added.profiles.at(-1);
      cursor[0]=added.profiles.filter(x=>!x.hidden).length-1;
      if(app.preview){notice='✓ 默认账号  ·  '+name;return;}
      if(await launch(profile,true)){
        guard();
        if(app.store.load().active===db.active) app.store.select(profile.id);
      }
    }
  }
  async function diagnostics() {
    navigating=true;
    guard();
    const previous=data.authMap;
    data=app.menuData(false,true);
    base={snapshot:data.snapshot,preview:app.preview};
    const checks=data.visible.map(p=>accountCheck(data,p,previous[p.id]));
    const count=checks.filter(check=>check.attention).length;
    const route=app.preview?null:app.entryStatus?.();
    const summary=route && !route.current?'终端入口不同，请查看详情':count ? count+' 个账号需检查' : '本地未发现冲突';
    const items=checks.map(({profile,summary,tip,attention})=>({
      cells:[profile.name+(profile.id===data.db.active?'  ✓':''),summary+(app.sessions?.count(profile.id)?' · 使用中':'')],
      tones:[null,attention?'amber':'muted'],detail:tip
    }));
    if(!app.preview && app.onlineCheck && data.snapshot.signinMode==='auto')
      items.push({cells:['在线核验','选择账号…'],detail:'只读查询余额接口，不刷新登录凭据'});
    const a=await choose({title:'健康检查  ·  '+summary,items,
      head:['账号  ✓ 默认','本地记录'],widths:w=>[Math.min(25,Math.floor(w*.32))],
      hint:'Esc 返回账号    ↑↓ 浏览    Enter 打开'},checks.findIndex(c=>c.profile.id===data.db.active));
    tab=0;
    if (!a) return;
    guard();
    if(a.index===checks.length){
      const i=await pick('在线核验 · 选择账号',checks.map(c=>item(c.profile.name,'Enter 向余额接口发起一次只读查询')));
      if(i===undefined) return;
      guard();
      ui.show({...base,title:'在线核验',items:[],notice:'正在查询余额接口…',hint:''});
      notice=checks[i].profile.name+' · '+app.onlineCheck(checks[i].profile.id);
      return;
    }
    const {profile,details}=checks[a.index];
    const lines=details.slice();
    if(route) lines.push('当前终端入口 '+route.path, '本安装启动的会话 '+app.sessions.count(profile.id)+' 个',
      route.current?'新会话按项目绑定或默认账号启动':'请检查 PATH 并完全退出宿主后重开，已有会话不会换号');
    lines.push('本地记录无法识别写入程序或证明客户端重连。');
    for (const x of app.activities(data)) {
      if (x.accounts.includes(data.states[profile.id]?.name)) lines.push(x.title+'  +'+x.reward);
    }
    ui.show({...base,title:'诊断',items:[],notice:'正在读取本地详情…',hint:''});
    app.diagnose({...data,current:profile},t=>{
      if (t.startsWith('{')) {
        const report=JSON.parse(t);
        const labels={ok:'环境正常',configValid:'配置有效',node:'Node',version:'版本',entry:'官方入口',
          workspace:'工作目录就绪',signinMode:'签到模式',signinAvailable:'签到组件可用',python:'Python'};
        for (const [key,value] of Object.entries(report)) {
          lines.push((labels[key] || key)+'   '+(value===true?'是':value===false?'否':value ?? '—'));
        }
      } else lines.push(...t.split('\n').filter(Boolean));
    });
    await choose({title:'技术详情  ·  '+profile.name,items:lines.map(t=>item(t.trim(),t)),
      readOnly:true,hint:'Esc 返回账号    ↑↓ 浏览'});
  }
  ui.open();
  try {
    refresh();
    cursor[0]=Math.max(0,data.visible.findIndex(p=>p.id===data.db.active));
    while (true) {
      try {
        receivedKey=false;
        if (!notice) notice=data.snapshot.error;
        if (direct==='rename') await rename(data.visible.find(p=>p.id===id));
        else if (direct==='manage') await manage();
        else await [accounts,preferences][tab]();
      } catch (e) {
        if (e===quit) return;
        // A broken view cannot recover by redrawing without input.
        if (!receivedKey && !direct) throw e;
        notice='! '+e.message;
      }
      direct=null;
      if (!navigating || !app.unchanged()) refresh();
      navigating=false;
    }
  } finally { ui.close(); }
}

module.exports = { start };
