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
    menuData:()=>({visible,db,current:visible.find(p=>p.id===db.active),snapshot:{profiles:visible.map(p=>({...p,active:p.id===db.active}))}}),
    save:(key,value)=>{writes.push([key,value]);app.prefs[key]=value;},
    store:{load:()=>db,select:id=>{writes.push(id);db.active=id;},move:(...args)=>writes.push(args),
      mapProject:(...args)=>writes.push(args)}, warnings:()=>{}
  };
  const ui={open(){},close(){},show:v=>views.push(v),read(){
    const name=keys.shift();
    if (!name) return {ctrl:true,name:'c'};
    return {name};
  }};
  return {app,writes,views,run:(args=[])=>start(()=>app,args,ui)};
}

test('navigation and cancelled drafts never write, current check stays on the saved row',async()=>{
  const f=fixture(['down','tab','return','down','escape','up','return','return','down','escape','escape','escape']);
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
  const f=fixture(['tab','return','down','return',
    ...Array(4).fill(['down','return','down','return']).flat(),'escape','escape']);
  await f.run();
  assert.deepEqual(f.writes,[['signinMode','read'],['theme','light'],['refreshMinutes',10],['threshold',20],['notifications',false]]);
});
test('ANSI key sequences, redraw and cleanup with a raw stream',async()=>{
  const f=fixture([]);
  const input=new PassThrough(), output=new PassThrough();
  const modes=[];
  input.setRawMode=v=>modes.push(v);
  let buf='';
  output.on('data',chunk=>{buf+=chunk.toString();});
  const run=start(()=>f.app,[],screen(input,output));
  output.emit('resize');
  input.write('kqls\t\x1b[B\r\x1b[B\r\x03');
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

test('ribbon keeps its transparent center, blue and violet halves and aligned borders',async()=>{
  const f=fixture(['escape']);
  await f.run();
  for (const [rows,height] of [[22,5],[26,7]]) {
    const rgb=render(f.views[0],88,rows,true);
    const head=rgb.split('\r\n').slice(1,height+1);
    assert.match(head[0],/38;2;51;196;239/);
    assert.match(head.at(-1),/103;90;252/);
    assert.match(head.join(''),/48;2;/);
    const mono=render(f.views[0],88,rows,false).split('\r\n').slice(1,height+1);
    assert.doesNotMatch(mono.join(''),/\x1b/);
    assert.match(mono[Math.floor(height/2)],/[█▀▄]  +[█▀▄]/);
    for (const line of [...head,...mono]) {
      const plain=line.replace(/\x1b\[[0-9;]*m/g,'').replace(/[\u4e00-\u9fff]/g,'xx');
      assert.equal(plain.length,87);
    }
  }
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
test('health summary keeps technical data and online probes behind Enter',async()=>{
  for (const expand of [false,true]) {
    const f=fixture(['tab','up','up','return',...(expand?['return','return','s']:[]),'escape','escape']);
    let calls=0;
    f.app.activities=()=>[];
    f.app.doctor=()=>({ok:true});
    f.app.diagnose=(_,emit)=>{calls++;emit('UID private-path');};
    await f.run();
    const summary=f.views.find(v=>v.title?.startsWith('健康检查'));
    assert.ok(summary);
    assert.doesNotMatch(JSON.stringify(summary),/private-path/);
    assert.equal(calls,Number(expand));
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
