'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {start}=require('../src/terminal.cjs');
const {screen,render,fit}=require('../src/screen.cjs');
const {preferences}=require('../src/preferences.cjs');

function fixture(keys) {
  const visible=[{name:'工作',id:'a'},{name:'personal',id:'b'}];
  const db={profiles:visible,active:'a',revision:7,projects:[{dir:'C:\\test',id:'a'}]};
  const writes=[], views=[];
  const app={
    prefs:preferences({}), unchanged:()=>true, health:()=> '余额 33', signin:()=> '已签',
    menuData:()=>({visible,db,authMap:{a:{ok:true,uid:'1'},b:{ok:true,uid:'2'}},reg:{accounts:[]},balRes:{accounts:[]},current:visible.find(p=>p.id===db.active),snapshot:{profiles:visible.map(p=>({...p,active:p.id===db.active}))}}),
    save:(key,value)=>{writes.push([key,value]);app.prefs[key]=value;},
    store:{load:()=>db,select:id=>{writes.push(id);db.active=id;},move:(...args)=>writes.push(args),
      mapProject:(...args)=>writes.push(args)}, warnings:()=>{}
  };
  const ui={open(){},close(){},show:v=>views.push(v),read(){
    const name=keys.shift();
    if (!name) return {ctrl:true,name:'c'};
    return {name,text:name.length===1?name:undefined};
  }};
  return {app,writes,views,run:(args=[])=>start(()=>app,args,ui)};
}

test('check-in dots match the Chinese status without tinting a valid balance red',async()=>{
  const {signin}=require('../src/buddy.cjs').createApp({config:{signinMode:'read'}}).terminalContext();
  for(const [state,tone,label] of [
    [{todaySigned:true,streakDays:12},'green','● 今日已签 · 连签 12 天'],
    [{todaySigned:true,signinPending:true},'amber','● 今日已签 · 凭据已更新，等待复检'],
    [{signinPending:true},'amber','● 今日未签 · 凭据已更新，等待复检'],
    [{signinError:true,signinResult:'AUTH_REJECTED',severity:'error'},'red','● 今日未签 · 签到认证被拒'],
    [{blockedReason:'expired'},'red','● 登录失效 · 请重新登录']
  ]){
    const f=fixture(['escape']);
    const data=f.app.menuData();
    Object.assign(data.snapshot.profiles[0],{signinEnabled:true,balanceOk:true},state);
    f.app.menuData=()=>data;
    f.app.signin=signin;
    await f.run();
    const row=f.views[0].items[0];
    assert.equal(row.cells[2],label);
    assert.equal(row.tones[2],tone);
    if(!state.blockedReason) assert.equal(row.tones[1],'green');
  }
});

test('navigation and cancelled drafts never write, current check stays on the saved row',async()=>{
  const f=fixture(['down','tab','right','down','left','tab','escape']);
  await f.run();
  assert.deepEqual(f.writes,[]);
  assert.equal(f.views[1].index,1);
  assert.match(f.views[1].items[0].cells[0],/✓/);
  assert.equal(f.views[4].index,1);
  assert.equal(f.views.at(-1).tab,0);
});
test('account, position and project use the highlighted id and revision',async()=>{
  const f=fixture(['up','up','return','down','down','return','down','return','up','return',
    'down','return','tab','up','return','return','down','return','escape','escape']);
  await f.run();
  assert.deepEqual(f.writes,[['b',7,1],'b',['C:\\test','b',7]]);
});
test('all five settings work from arrows alone',async()=>{
  const f=fixture(['tab','right','return',
    ...Array(4).fill(['down','right','return']).flat(),'escape','escape']);
  await f.run();
  assert.deepEqual(f.writes,[['signinMode','read'],['theme','light'],['refreshMinutes',10],['threshold',20],['notifications',false]]);
});
test('ANSI key sequences, redraw and cleanup with a raw stream',async()=>{
  const f=fixture([]);
  const input=new PassThrough(), output=new PassThrough();
  Object.assign(output,{isTTY:true,columns:96,rows:30});
  const modes=[];
  input.setRawMode=v=>modes.push(v);
  let buf='';
  output.on('data',chunk=>{buf+=chunk.toString();});
  const run=start(()=>f.app,[],screen(input,output));
  output.emit('resize');
  input.write('kqls\t\x1b[B\x1b[C\r\x03');
  await run;
  assert.deepEqual(f.writes,[['theme','light']]);
  assert.deepEqual(modes,[true,false]);
  assert.ok(buf.includes('跟随系统') && buf.includes('浅色') && buf.endsWith('\x1b[?1049l'));
});
test('CJK clipping, control removal and short screen scrolling',async()=>{
  assert.equal(fit('工作abc',5),'工作…');
  const f=fixture(['tab','escape','escape']);
  await f.run();
  const view=f.views.find(v=>v.tab===1);
  const text=render({...view,notice:'\x1b[2J'},44,10,false);
  assert.match(text,/❯ 自动签到/);
  assert.ok(!text.includes('\x1b'));
  assert.ok(text.split('\r\n').length<=10);
});

test('header uses original motion frame and remains aligned in both sizes',async()=>{
  const f=fixture(['escape']);
  await f.run();
  const {artwork}=require('../src/cb_motion.cjs');
  for (const columns of [70,88]) {
    const rgb=render(f.views[0],columns,28,true);
    const head=rgb.split('\r\n').slice(1,8);
    const mono=render(f.views[0],columns,28,false).split('\r\n').slice(1,8);
    const expected=artwork(1,true,columns===70);
    assert.doesNotMatch(mono.join(''),/\x1b/);
    head.forEach((line,i)=>assert.ok(line.includes(expected[i])));
    for (const line of [...head,...mono]) {
      const plain=line.replace(/\x1b\[[0-9;]*m/g,'').replace(/[\u4e00-\u9fff]/g,'xx');
      assert.equal(plain.length,columns-1);
    }
  }
  assert.notEqual(render(f.views[0],88,28,true,0.3),render(f.views[0],88,28,true,1));
});

test('inline left wraps, Enter saves, unchanged Enter never opens a list',async()=>{
  const f=fixture(['down','return','left','return','right','escape','escape']);
  await f.run(['settings']);
  assert.deepEqual(f.writes,[['theme','dark']]);
  assert.match(f.views[3].items[1].cells[1],/← 深色 →/);
  assert.ok(f.views.every(v=>v.tabs));
});

test('letters, space and horizontal arrows are inert, Esc exits from accounts',async()=>{
  const keys=[...'anmdrlbpksq','space','right','left','escape','down'];
  const f=fixture(keys);
  await f.run();
  assert.deepEqual(keys,['down']);
  assert.deepEqual(f.writes,[]);
  assert.ok(f.views.every(v=>v.tab===0 && v.index===0 && v.hint.includes('Esc 退出')));
});
test('switch stays on accounts, repeated Enter does not launch or write again',async()=>{
  const f=fixture(['down','return','return','escape']);
  await f.run();
  assert.deepEqual(f.writes,['b']);
  assert.ok(f.views.every(v=>v.tab===0 && !v.notice?.startsWith('!')));
});
test('health summary keeps technical data behind Enter and browses without switching',async()=>{
  for (const expand of [false,true]) {
    const f=fixture(['tab','up','up','return',...(expand?['down','return','return','s']:[]),'escape','escape']);
    let calls=0;
    f.app.activities=()=>[];
    let inspected;
    const load=f.app.menuData;
    let localReads=0;
    f.app.menuData=(force,local)=>{if(local) {localReads++;assert.equal(force,false);}return load();};
    f.app.diagnose=(_,emit)=>{calls++;inspected=_.current.id;emit('UID private-path');};
    await f.run();
    const summary=f.views.find(v=>v.title?.startsWith('健康检查'));
    assert.ok(summary);
    assert.doesNotMatch(JSON.stringify(summary),/private-path/);
    assert.equal(localReads,1);
    assert.equal(calls,Number(expand));
    assert.equal(inspected,expand?'b':undefined);
    assert.deepEqual(f.writes,[]);
    assert.equal(f.views.filter(v=>v.readOnly).length,expand?3:0);
    assert.equal(f.views.at(-1).tab,0);
  }
});

test('view errors before input close the terminal without looping',async()=>{
  const f=fixture([]);
  let closed=false, calls=0;
  f.app.health=()=>{if (++calls===1) throw Error('bad view');return 'ok';};
  await assert.rejects(start(()=>f.app,[],{open(){},close(){closed=true;},show(){},read(){return {name:'escape'};}}),/bad view/);
  assert.equal(closed,true);
  assert.equal(calls,1);
});

test('tray management link opens actions directly and Esc returns to accounts',async()=>{
  const f=fixture(['escape','escape']);
  await f.run(['manage']);
  assert.equal(f.views[0].title,'账号管理');
  assert.ok(f.views[0].items.some(i=>i.cells[0]==='登录修复'));
  assert.equal(f.views[1].tab,0);
  assert.deepEqual(f.writes,[]);
});

test('add goes straight to login, only successful login switches and requests balances',async()=>{
  for(const ok of [true,false]){
    const f=fixture(['return','n','return','escape']);
    const db=f.app.store.load(), p={name:'n',id:'n'};
    f.app.store.add=(name,activate)=>{
      f.writes.push([name,activate]);
      db.profiles.push(p);
      return db;
    };
    const original=f.app.menuData;
    f.app.menuData=force=>{if(force) f.writes.push('refresh'); return original();};
    f.app.describeEnsure=()=>'';
    f.app.launchAndSync=async(id,login)=>{
      f.writes.push([id,login]);
      return {code:0,auth:{ok},ensure:{blockedReason:ok?'':'not_logged_in'}};
    };
    await f.run(['manage']);
    assert.deepEqual(f.writes,[['n',false],['n',true],...(ok?['n','refresh']:[])]);
    assert.equal(db.active,ok?'n':'a');
  }
});

test('legacy confirmation defaults to cancel, only explicit confirmation binds',async()=>{
  for(const accept of [false,true]){
    const f=fixture(['up','return',...(accept?['down']:[]),'return','escape']);
    const data=f.app.menuData();
    f.app.menuData=()=>({...data,unbound:[data.visible[0]]});
    f.app.uidHint=()=> 'masked';
    f.app.store.bindIdentity=(...args)=>f.writes.push(args);
    await f.run();
    assert.deepEqual(f.writes,accept?[['a','1',undefined,7]]:[]);
  }
});
