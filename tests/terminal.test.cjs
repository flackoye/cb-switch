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
    menuData:()=>({visible,db,snapshot:{profiles:visible.map(p=>({...p,active:p.id===db.active}))}}),
    save:(key,value)=>{writes.push([key,value]);app.prefs[key]=value;},
    store:{load:()=>db,select:id=>{writes.push(id);db.active=id;},move:(...args)=>writes.push(args),
      mapProject:(...args)=>writes.push(args)}, warnings:()=>{}
  };
  const ui={open(){},close(){},show:v=>views.push(v),read(){
    const name=keys.shift();
    if (!name) return {ctrl:true,name:'c'};
    return {name};
  }};
  return {app,writes,views,run:()=>start(()=>app,[],ui)};
}

test('navigation and cancelled drafts never write, current check stays on the saved row',async()=>{
  const f=fixture(['down','k','right','escape','p','return','down','escape','q']);
  await f.run();
  assert.deepEqual(f.writes,[]);
  assert.equal(f.views[1].index,1);
  assert.match(f.views[1].items[0].cells[0],/✓/);
  assert.equal(f.views[3].items[0].cells[2],'待保存');
  assert.equal(f.views.at(-1).tab,1);
});
test('account, position and project use the highlighted id and revision',async()=>{
  const f=fixture(['down','return','escape','m','up','return','p','return','down','return','q']);
  await f.run();
  assert.deepEqual(f.writes,['b',['b',7,1],['C:\\test','b',7]]);
});
test('all five settings work from arrows alone',async()=>{
  const f=fixture(['tab','tab','return','down','return','down','right','return','down','right','return',
    'down','right','return','down','right','return','q']);
  await f.run();
  assert.deepEqual(f.writes,[['theme','light'],['refreshMinutes',10],['threshold',20],['notifications',false],['signinMode','read']]);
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
  input.write('k\x1b[C\rq');
  await run;
  assert.deepEqual(f.writes,[['theme','light']]);
  assert.deepEqual(modes,[true,false]);
  assert.ok(buf.includes('跟随系统') && buf.includes('浅色') && buf.endsWith('\x1b[?1049l'));
});
test('CJK clipping, control removal and short screen scrolling',async()=>{
  assert.equal(fit('工作abc',5),'工作…');
  const f=fixture(['k','end','q']);
  await f.run();
  const view=f.views.at(-1);
  const text=render({...view,notice:'\x1b[2J'},44,10,false);
  assert.match(text,/❯ 签到联动/);
  assert.ok(!text.includes('\x1b'));
  assert.ok(text.split('\r\n').length<=10);
});

test('ribbon keeps its transparent center, blue and violet halves and aligned borders',async()=>{
  const f=fixture(['q']);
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
