'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const source = path.resolve(__dirname,'../src/buddy.cjs');
const {createApp, parseSigninLogText} = require(source);

function fixture(t, config={}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-spec-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(base,'CB Switch');
  const bin = path.join(root,'bin');
  fs.mkdirSync(bin,{recursive:true});
  for (const file of fs.readdirSync(path.dirname(source)).filter(f=>f.endsWith('.cjs'))) {
    fs.copyFileSync(path.join(path.dirname(source),file),path.join(bin,file));
  }
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file, JSON.stringify(value));
  };
  write(path.join(bin,'config.json'), config);
  const app = createApp({root,config});
  const env = {...process.env,USERPROFILE:base,HOME:base,CB_AUTO_SIGNIN_DIR:'',
    CB_CODEBUDDY_ENTRY:path.join(base,'fake.cjs')};
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,"console.log('FAKE_OK')");
  const run = (args,input='') => cp.spawnSync(process.execPath,[path.join(bin,'buddy.cjs'),...args],
    {cwd:base,env,encoding:'utf8',input,timeout:10000});
  fs.mkdirSync(path.join(root,'a','.codebuddy'),{recursive:true});
  write(app.profilesFile,{active:'a',profiles:[{id:'a',name:'a'}]});
  const login = (id,uid) => write(app.profileAuthPath(id),{account:{uid},auth:{}});
  return {base,root,bin,app,write,run,login,env};
}

test('commands report original error; repair works without workspace',t=>{
  const {run,env,root} = fixture(t);
  const res = run(['menu'],'L\n');
  assert.equal(res.status,0,res.stderr);
  assert.match(res.stdout,/FAKE_OK/);
  assert.ok(fs.existsSync(path.join(root,'workspace')));
  fs.unlinkSync(env.CB_CODEBUDDY_ENTRY);
  const bad = run(['run','--version']);
  assert.equal(bad.status,1);
  assert.match(bad.stderr,/codebuddyEntry/);
  assert.equal(bad.stdout,'');
  assert.equal(JSON.parse(run(['set-active','unknown']).stdout).ok,false);
});

test('simultaneous writers preserve every profile and recover an abandoned lock',async t=>{
  const {root,app} = fixture(t);
  const lock = app.profilesFile+'.lock';
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock,'99999999-abcd'),'');
  await Promise.all(['one','two','three','four'].map(name=>new Promise((resolve,reject)=>{
    cp.execFile(process.execPath,['-e',"require(process.argv[1]).createApp({root:process.argv[2]}).add(process.argv[3])",source,root,name],
      {timeout:6000},err=>err?reject(err):resolve());
  })));
  const db=app.select('a');
  assert.deepEqual(db.profiles.map(p=>p.name).sort(),['a','four','one','three','two']);
  assert.equal(db.revision,5);
  assert.equal(JSON.parse(fs.readFileSync(app.profilesFile+'.bak')).revision,4);
  assert.throws(()=>app.setHidden('a',true));
});

test('identity guards do not depend on signin; stale confirmation rejected',t=>{
  const {app,login,run}=fixture(t);
  const b=app.add('work').active;
  login('a','u1');login(b,'u1');
  assert.equal(JSON.parse(run(['set-active','a']).stdout).ok,false);
  assert.equal(app.load().active,b);
  assert.equal(JSON.parse(run(['status-json','--cached']).stdout).profiles[0].blockedReason,'duplicate_uid');
  login(b,'u2');
  assert.throws(()=>app.bindIdentity(b,'u1',undefined));
  app.bindIdentity(b,'u2',undefined);
  login(b,'u3');
  assert.throws(()=>app.select(b));
  assert.equal(run(['run','-p','text']).status,1);
  assert.equal(run(['repair',b]).status,0);
});

test('off mode ignores adjacent script, including direct CLI and watcher',t=>{
  const {base,run,login,app} = fixture(t);
  const dir=path.join(base,'workbuddy-auto-signin');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'signin.py'),"open('called','w').close()");
  login('a','u1');
  assert.equal(run(['run','-p','text']).stdout.trim(),'FAKE_OK');
  assert.equal(run(['watch']).status,0);
  assert.ok(!fs.existsSync(path.join(dir,'called')));
  assert.ok(!fs.existsSync(app.watchStateFile));
});

test('same identity counted once, no name fallback to conflicting UID',t=>{
  const {app,write,login,run}=fixture(t,{signinMode:'read'});
  const b=app.add('work').active;
  login('a','u');login(b,'u');
  write(app.balanceCacheFile,{ts:Date.now(),accounts:[{name:'a',uid:'x',ok:true,remaining:42},{name:'work',uid:'u',ok:true,remaining:27}]});
  assert.equal(JSON.parse(run(['status-json','--cached']).stdout).total,27);
});

test('successful check-in and a subsequent error are both preserved',()=>{
  const text=['CLAIMED','AUTH_REJECTED'].map((result,i)=>
    '[2026-01-01 0'+(i+1)+':00:00] '+JSON.stringify({account:'work',result})).join('\n');
  const item=parseSigninLogText(text,'2026-01-01').work;
  assert.ok(item.todaySigned && item.needsAttention);
  assert.equal(parseSigninLogText(text,'2026-01-02').work.todaySigned,false);
});
