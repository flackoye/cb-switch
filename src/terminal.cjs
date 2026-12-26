'use strict';
const path = require('node:path');
const { screen } = require('./screen.cjs');
const tabs = ['账号','项目','设置','诊断'];
const settings = [
  ['theme','托盘主题',['system','light','dark'],['跟随系统','浅色','深色'],'调整托盘外观，终端沿用你的配色'],
  ['refreshMinutes','余额刷新间隔',[1,5,10,15,30,60],null,'打开托盘时检查缓存，间隔范围为 1 至 1440 分钟'],
  ['threshold','低余额提醒',[5,10,20,50,100],null,'余额低于此值时标黄，支持大于零的小数'],
  ['notifications','本地通知',[true,false],['开启','关闭'],'控制本机通知'],
  ['signinMode','签到联动',['off','read','auto'],['关闭','只读','自动'], '只读仅查看本地记录，自动模式需要已安装的签到组件']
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
  let app, data, tab=direct==='settings'?2:0, notice='', base, forced=false;
  let navigating=false;
  const cursor = [0,0,0,0];
  function refresh() {
    app = factory();
    data = app.menuData(forced);
    base = {snapshot:data.snapshot,preview:app.preview};
    if (forced) notice = data.snapshot.error || (data.snapshot.signinMode==='auto'?'余额已刷新':'已重新读取本地数据');
    forced=false;
  }
  function guard() {
    if (!app.unchanged()) throw Error('设置已在其他窗口更新，请重新选择');
  }
  async function read(view) {
    ui.show({...base,...view});
    const k=await ui.read();
    if (k.ctrl && ['c','d'].includes(k.name)) throw quit;
    return k;
  }
  async function choose(view, index=0) {
    const n=view.items.length;
    if (!n) throw Error('暂无可选项');
    index=Math.min(index,n-1);
    while (true) {
      const k=await read({hint:'↑↓ 选择    Enter 确认    Esc 返回',...view,index,notice});
      notice='';
      const key=k.name;
      if (key==='escape') return null;
      if (view.discard && ['up','down','home','end'].includes(key)) {
        view.discard(index);
        return {index:key==='home'?0:key==='end'?n-1:(index+(key==='up'?-1:1)+n)%n,key:'move'};
      }
      if (key==='up' || key==='down') index=(index+(key==='up'?-1:1)+n)%n;
      else if (key==='home') index=0;
      else if (key==='end') index=n-1;
      else if (key==='return' || key==='enter') return {index,key:'return'};
      else if (view.tabs && (key==='tab' || view.keys.includes(key))) return {index,key,shift:k.shift};
      else if (!view.tabs && ['left','right'].includes(key)) index=(index+(key==='left'?-1:1)+n)%n;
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
      const k=await read({title,items:[],input:value,help,hint:'Enter 确认    Esc 取消    Ctrl+U 清空'});
      if (k.name==='escape') return;
      if (k.name==='return'||k.name==='enter') return value.trim() || undefined;
      if (k.name==='backspace') value=[...value].slice(0,-1).join('');
      else if (k.ctrl && k.name==='u') value='';
      else if (!k.ctrl && !k.meta && k.text && !/[\x00-\x1f\x7f]/.test(k.text)) value+=k.text;
    }
  }
  async function preferences() {
    const pending=settings.map(spec=>{
      const options=choices(spec,app.prefs[spec[0]]);
      const saved=options.findIndex(x=>x.value===app.prefs[spec[0]]);
      return {options,saved,pos:saved};
    });
    while (true) {
      const items=settings.map(([,label,,,help],i)=>{
        const {options,saved,pos}=pending[i];
        const changed=pos!==saved;
        return {cells:[label,'← '+options[pos].label+' →',changed?'待保存':'✓'],
          tones:[null,changed?'amber':'mint',changed?'amber':'green'],
          detail:changed?'当前为 '+options[saved].label+'  ·  Enter 保存，Esc 放弃':help};
      });
      const a=await home(items,{keys:['left','right'],discard:i=>{pending[i].pos=pending[i].saved;},head:['偏好设置','选项','状态'],
        widths:w=>[Math.min(24,Math.floor(w*.37)),Math.min(24,Math.floor(w*.39))],
        hint:'↑↓ 选择    ←→ 调整    Enter 保存    Tab 切换    Esc 返回'});
      if (!a) return;
      if (a.key==='move') continue;
      const i=a.index, [key,label,,labels,help]=settings[i], p=pending[i];
      if (a.key==='left'||a.key==='right') {
        p.pos=(p.pos+(a.key==='left'?-1:1)+p.options.length)%p.options.length;
        continue;
      }
      if (p.pos===p.saved) {
        const selected=await pick(label,p.options.map((o,j)=>item(o.label+(j===p.saved?'   ✓':''),help,j===p.saved?'green':null)),p.saved);
        if (selected===undefined) continue;
        p.pos=selected;
      }
      let value=p.options[p.pos].value;
      if (value===undefined && !labels) {
        const v=await text(label,help);
        if (!v) {p.pos=p.saved;continue;}
        value=Number(v);
      }
      if (key==='signinMode' && value==='auto' &&
          !await confirm('启用自动联动？','开启凭据快照同步和在线查询，不会新建计划任务')) {
        p.pos=p.saved;continue;
      }
      guard();
      if (value!==app.prefs[key]) app.save(key,value);
      notice='✓ '+label+'  ·  '+(labels ? p.options[p.pos].label : value);
      return;
    }
  }
  async function home(items,opts={}) {
    const a=await choose({tabs,tab,items, ...opts,keys:['q','p','k','s','b',...(opts.keys||[])]},cursor[tab]);
    navigating=!a || ['tab','k','p','s'].includes(a.key);
    if (!a) { if (!tab) throw quit; tab=0; return; }
    cursor[tab]=a.index;
    if (a.key==='q') throw quit;
    if (a.key==='tab') { tab=(tab+(a.shift?3:1))%4; return; }
    if (a.key==='k'||a.key==='p') {tab=a.key==='k'?2:1;return;}
    if (a.key==='s') {tab=3;return;}
    if (a.key==='b') {
      ui.show({...base,title:'刷新余额',items:[],notice:'正在读取余额…',hint:''});
      forced=true;
      return;
    }
    return a;
  }
  async function projects() {
    const {db,visible}=data;
    const rules=db.projects || [];
    const items=rules.map(r=>{
      const p=db.profiles.find(x=>x.id===r.id);
      return {cells:[p ? p.name+(p.hidden?' (隐藏)':''):'不可用',r.dir],tones:[null,'muted'],detail:r.dir};
    });
    items.push(item('＋ 新建绑定','选择文件夹和账号，仅影响新开的 CLI','mint'));
    const a=await home(items,{head:['绑定账号','项目文件夹'],widths:w=>[Math.min(24,Math.floor(w*.38))],
      hint:'↑↓ 选择    Enter 管理    Tab 切换    Esc 返回'});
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
    const warnings=[];
    ui.show({...base,title:p.name,items:[],notice:'正在检查会话…',hint:''});
    app.warnings(t=>warnings.push(t));
    const title=login?'登录修复  ·  '+p.name:'当前默认  ·  '+p.name;
    const row=data.snapshot.profiles.find(x=>x.id===p.id);
    const info=login?'请用隐私窗口打开登录链接，在 CLI 输入 /login':
      (!row?.loggedIn || row.severity==='error'?'此账号可能需要在 CLI 内执行 /login':'原有会话保持原账号');
    const options=[item('返回账号列表',info),item(login?'启动登录修复':'启动 CodeBuddy',info,'mint')];
    if (warnings.length && await pick('切换提醒',warnings.map(t=>item(t,t)))===undefined) return;
    if (await pick(title,options,login?1:0)!==1) return;
    guard();
    ui.close();
    let post;
    try { post=await app.launchAndSync(p.id,login); }
    finally { ui.open(); }
    process.exitCode=post.code;
    notice=post.ensure ? app.describeEnsure(post.profile || p,post.ensure) : 'CLI 已退出，退出码 '+post.code;
    if (post.ensure?.blockedReason==='uid_mismatch' && post.auth?.ok && post.profile) {
      notice='';
      if (await confirm('更新 '+post.profile.name+' 的绑定？',post.auth.nickname+' · UID '+app.uidHint(post.auth.uid)+' · 自动模式将同步签到')) {
        guard();
        notice=app.rebind(post);
      } else notice='已保留原绑定';
    }
  }
  async function accounts() {
    const {snapshot,db,visible}=data;
    const items=snapshot.profiles.map(p=>{
      const health=app.health(p), sign=app.signin(p);
      return {cells:[p.name+(p.active?'  ✓':''),health,sign],
        tones:[p.active?'mint':null,p.severity==='error'?'red':p.low || p.stale?'amber':'green',
          p.signinError?'red':p.todaySigned?'green':'muted'],
        detail:p.name+'  ·  '+(p.active?'当前默认':'Enter 设为默认')+'  ·  '+health+'  ·  '+sign};
    });
    const keys=['a','n','m','d','r','l'];
    const a=await home(items,{head:['账号  ✓ 默认','余额 / 状态','今日签到'],
      widths:w=>[Math.min(27,Math.floor(w*.32)),Math.min(23,Math.floor(w*.31))],
      hint:'↑↓ 选择    Enter 切换    → 操作    Tab 分区    Q 退出',
      extra:'A 添加   N 改名   M 排序   D 隐藏   R 恢复   L 登录   B 刷新   P 项目   K 设置   S 诊断',
      keys:[...keys,'right','space']});
    if (!a) return;
    const p=visible[a.index];
    let key=a.key;
    if (key==='right'||key==='space') {
      const i=await pick('账号操作  ·  '+p.name,[
        item('＋ 添加账号','添加后设为默认'),item('✎ 修改备注',p.name),item('↕ 调整顺序',p.name),
        item('− 隐藏账号','保留全部本地数据'),item('↶ 恢复账号','从隐藏列表选择'),item('登录修复','保持默认账号不变')
      ]);
      if (i===undefined) return;
      key=keys[i];
    }
    guard();
    if (key==='n') return rename(p);
    if (key==='m') {
      const i=await pick('移动 '+p.name+' 到',visible.map((x,j)=>item((j+1)+'   '+x.name+(x===p?'  ✓':''),'同步调整托盘顺序')),a.index);
      if (i===undefined || i===a.index) return;
      guard();
      app.store.move(p.id,db.revision,i+1);
      cursor[0]=i;
      notice='✓ 顺序已更新';
    } else if (key==='d') {
      if (p.id===db.active) throw Error('请先切换默认账号，再隐藏此账号');
      if (await confirm('隐藏 '+p.name+'？','保留账号数据，按 R 可恢复')) {
        guard();
        app.store.setHidden(p.id,true);
        notice='✓ 已隐藏 '+p.name;
      }
    } else if (key==='r') {
      const list=db.profiles.filter(x=>x.hidden);
      if (!list.length) throw Error('没有隐藏的账号');
      const i=await pick('恢复账号',list.map(x=>item(x.name,'恢复到账号列表')));
      if (i===undefined) return;
      guard();
      app.store.setHidden(list[i].id,false);
      notice='✓ 已恢复 '+list[i].name;
    } else if (key==='l') return launch(p,true);
    else {
      let target=p;
      if (key==='a') {
        const name=await text('添加账号','输入不带空格的备注，添加后设为默认');
        if (!name) return;
        guard();
        const added=app.store.add(name);
        target=added.profiles.find(x=>x.id===added.active);
        cursor[0]=visible.length;
      } else app.store.select(p.id);
      base={...base,snapshot:{...data.snapshot,profiles:app.store.load().profiles.filter(x=>!x.hidden)
        .map(x=>({...x,active:x.id===target.id}))}};
      notice='✓ 默认账号  ·  '+target.name;
      await launch(target,false);
    }
  }
  async function diagnostics() {
    const items=[item('运行诊断','检查默认账号、进程与路径，按配置探活凭据')];
    for (const x of app.activities(data)) items.push(item(x.title+'  +'+x.reward,x.accounts.join(', ')));
    const a=await home(items,{hint:'Enter 查看    Tab 切换    Esc 返回'});
    if (!a || a.index) return;
    guard();
    const lines=[];
    ui.show({...base,title:'诊断',items:[],notice:'正在检查默认账号和进程…',hint:''});
    app.diagnose(data,t=>{
      if (t.startsWith('{')) {
        const report=JSON.parse(t);
        const labels={ok:'环境正常',configValid:'配置有效',node:'Node',version:'版本',entry:'官方入口',
          workspace:'工作目录就绪',signinMode:'签到模式',signinAvailable:'签到组件可用',python:'Python'};
        for (const [key,value] of Object.entries(report)) {
          lines.push((labels[key] || key)+'   '+(value===true?'是':value===false?'否':value ?? '—'));
        }
      } else lines.push(...t.split('\n').filter(Boolean));
    });
    await pick('诊断结果  ·  '+data.current.name, lines.map(t=>item(t.trim(),t)));
  }
  ui.open();
  try {
    refresh();
    cursor[0]=Math.max(0,data.visible.findIndex(p=>p.id===data.db.active));
    while (true) {
      try {
        if (!notice) notice=data.snapshot.error;
        if (direct==='rename') await rename(data.visible.find(p=>p.id===id));
        else await [accounts,projects,preferences,diagnostics][tab]();
      } catch (e) {
        if (e===quit) return;
        notice='! '+e.message;
      }
      direct=null;
      if (!navigating || !app.unchanged()) refresh();
      navigating=false;
    }
  } finally { ui.close(); }
}

module.exports = { start };
