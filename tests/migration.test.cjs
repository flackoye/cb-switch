'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const {AUTH_RELATIVE,TOKEN_KEYS}=require('../src/migration.cjs');
function fixture(t) {
  const base=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cb-adopt-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const home=path.join(base,'原用户'),root=path.join(base,'CB Switch'),bin=path.join(root,'bin');
  fs.mkdirSync(home);fs.mkdirSync(bin,{recursive:true});
  for(const f of fs.readdirSync(path.join(__dirname,'../src')).filter(f=>f.endsWith('.cjs')))
    fs.copyFileSync(path.join(__dirname,'../src',f),path.join(bin,f));
  const env={...process.env,USERPROFILE:home,HOME:home,LOCALAPPDATA:path.join(home,'AppData','Local'),
    APPDATA:path.join(home,'AppData','Roaming'),CB_CODEBUDDY_ENTRY:path.join(base,'mock.cjs'),PATH:bin};
  for(const k of [...TOKEN_KEYS,'CODEBUDDY_CONFIG_DIR','WORKBUDDY_CONFIG_DIR','CB_AUTO_SIGNIN_DIR'])delete env[k];
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,"const e=process.env; console.log(JSON.stringify([e.USERPROFILE,e.CODEBUDDY_CONFIG_DIR,!!e.CODEBUDDY_API_KEY]))");
  const auth=path.join(home,...AUTH_RELATIVE),db=path.join(root,'profiles.json');
  function login(uid) {
    fs.mkdirSync(path.dirname(auth),{recursive:true});
    fs.writeFileSync(auth,JSON.stringify({account:{uid},auth:{accessToken:'sample-secret',refreshToken:'sample-refresh'}}));
  }
  function run(file,...args) {
    const r=cp.spawnSync(process.execPath,[path.join(bin,file+'.cjs'),...args],{env,cwd:base,encoding:'utf8',timeout:6000});
    assert.ifError(r.error);
    assert.doesNotMatch(r.stdout+r.stderr,/sample-secret|sample-refresh/);
    return r;
  }
  const plan=()=>JSON.parse(run('migration','plan',root,'1','1').stdout);
  const init=key=>run('migration','init',root,'1','1',key);
  return {base,home,bin,root,env,auth,db,login,run,plan,init};
}

test('empty home and simple settings require no confirmation',t=>{
  const f=fixture(t);
  assert.equal(f.plan().message,'');
  const dir=path.join(f.home,'.codebuddy');
  fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'settings.json'),'{}');
  const plan=f.plan();
  assert.equal(plan.message,'');
  assert.equal(f.init(plan.key).status,0);
  assert.equal(JSON.parse(fs.readFileSync(f.db)).active,'native');
  assert.ok(!fs.existsSync(path.join(f.root,'default')));
});

test('overlapping configuration and ambiguous login directories stop before writes',t=>{
  const f=fixture(t);
  f.env.CODEBUDDY_CONFIG_DIR=f.root;
  assert.notEqual(f.run('migration','plan',f.root,'0','0').status,0);
  delete f.env.CODEBUDDY_CONFIG_DIR;
  f.env.LOCALAPPDATA=path.join(f.base,'redirected');
  const file=path.join(f.env.LOCALAPPDATA,...AUTH_RELATIVE.slice(2));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'{}');
  assert.notEqual(f.run('migration','plan',f.root,'0','0').status,0);
  assert.ok(!fs.existsSync(f.db));
});

test('shared login requires explicit approval and a changed UID invalidates it',t=>{
  const f=fixture(t);
  f.login('one');
  const report=path.join(f.base,'report.txt');
  assert.equal(f.run('migration','wizard',f.root,'1','1',report).status,0);
  const {message,key}=f.plan();
  assert.equal(fs.readFileSync(report,'utf8'),key+message);
  assert.match(message,/快照/);
  assert.notEqual(f.init('').status,0);
  f.login('two');
  assert.notEqual(f.init(key).status,0);
  assert.ok(!fs.existsSync(f.db));
  fs.writeFileSync(f.auth,'broken');
  assert.notEqual(f.run('migration','plan',f.root,'1','1').status,0);
  assert.equal(fs.readFileSync(f.auth,'utf8'),'broken');
});

test('original login survives, additional profiles remain isolated, foreign home fails closed',t=>{
  const f=fixture(t);
  f.login('one');
  f.env.CODEBUDDY_CONFIG_DIR=path.join(f.base,'custom');
  f.env.CODEBUDDY_API_KEY='sample-secret';
  const original=fs.readFileSync(f.auth);
  const plan=f.plan();
  assert.match(plan.message,/API Key/);
  assert.equal(f.init(plan.key).status,0);
  assert.doesNotMatch(fs.readFileSync(f.db,'utf8'),/sample-secret|sample-refresh/);
  const db=JSON.parse(fs.readFileSync(f.db));
  assert.equal(db.profiles[0].boundUid,'one');
  const run=()=>f.run('buddy','run','-p','hello');
  assert.deepEqual(JSON.parse(run().stdout),[f.home,f.env.CODEBUDDY_CONFIG_DIR,true]);
  assert.equal(JSON.parse(f.run('buddy','status-json','--cached').stdout).profiles[0].loggedIn,true);
  const second=path.join(f.root,'second');
  fs.mkdirSync(path.join(second,'.codebuddy','projects','demo'),{recursive:true});
  fs.mkdirSync(path.join(f.home,'.codebuddy','projects'),{recursive:true});
  db.profiles.push({id:'second',name:'other'});db.active='second';
  fs.writeFileSync(f.db,JSON.stringify(db));
  assert.deepEqual(JSON.parse(run().stdout),[second,path.join(second,'.codebuddy'),false]);
  assert.deepEqual(fs.readdirSync(path.join(f.home,'.codebuddy','projects')),[]);
  assert.deepEqual(fs.readFileSync(f.auth),original);
  assert.equal(f.run('buddy','set-active','native').status,0);
  f.login('different');
  assert.notEqual(run().status,0);
  f.env.USERPROFILE=f.base;
  assert.notEqual(f.run('buddy','status-json','--cached').status,0);
});
