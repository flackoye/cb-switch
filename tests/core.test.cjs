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
  for (const file of fs.readdirSync(path.dirname(source)).filter(f=>f.endsWith('.cjs') || f==='codebuddy.cmd')) {
    fs.copyFileSync(path.join(path.dirname(source),file),path.join(bin,file));
  }
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file, JSON.stringify(value));
  };
  write(path.join(bin,'config.json'), config);
  const app = createApp({root,config,entry:path.join(base,'fake.cjs')});
  const env = {...process.env,USERPROFILE:base,HOME:base,CB_AUTO_SIGNIN_DIR:'',
    CB_CODEBUDDY_ENTRY:path.join(base,'fake.cjs')};
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,"console.log('FAKE_OK')");
  const run = (args,input='') => cp.spawnSync(process.execPath,[path.join(bin,'buddy.cjs'),...args],
    {cwd:base,env,encoding:'utf8',input,timeout:10000});
  fs.mkdirSync(path.join(root,'a','.codebuddy'),{recursive:true});
  write(app.profilesFile,{active:'a',profiles:[{id:'a',name:'a'}]});
  const login = (id,uid) => write(app.profileAuthPath(id),{account:{uid},auth:{accessToken:'test-only'}});
  return {base,root,bin,app,write,run,login,env};
}

test('existing npm CLI runs with an isolated home and preserves existing settings and project folders',t=>{
  const {base,root,env,run,write}=fixture(t);
  delete env.CB_CODEBUDDY_ENTRY;
  env.APPDATA=path.join(base,'Roaming');
  env.LOCALAPPDATA=path.join(base,'Local');
  env.CODEBUDDY_CONFIG_DIR=path.join(base,'custom');
  env.CODEBUDDY_API_KEY='fixture-only';
  const script=path.join(env.APPDATA,'npm','node_modules','@tencent-ai','codebuddy-code','bin','codebuddy');
  fs.mkdirSync(path.dirname(script),{recursive:true});
  fs.writeFileSync(script,"const e=process.env; console.log(JSON.stringify([e.USERPROFILE,e.HOME,e.CODEBUDDY_CONFIG_DIR,e.WORKBUDDY_CONFIG_DIR,!!e.CODEBUDDY_API_KEY]))");
  const original=path.join(base,'.codebuddy','projects','profile-a-demo');
  const custom=path.join(env.CODEBUDDY_CONFIG_DIR,'settings.json');
  write(custom,{theme:'original'});
  write(path.join(original,'history.json'),{id:1});
  const home=path.join(root,'a');
  fs.mkdirSync(path.join(home,'.codebuddy','projects','demo'),{recursive:true});
  const res=run(['run','-p','probe']);
  assert.equal(res.status,0,res.stderr);
  assert.deepEqual(JSON.parse(res.stdout),[home,home,path.join(home,'.codebuddy'),path.join(home,'.workbuddy'),false]);
  assert.equal(fs.readFileSync(custom,'utf8'),'{"theme":"original"}');
  assert.equal(fs.readFileSync(path.join(original,'history.json'),'utf8'),'{"id":1}');
  assert.ok(!fs.lstatSync(original).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(home,'.codebuddy','settings.json')));
});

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

test('old 401 requires recheck, fresh 401 stays visible and duplicate identity takes priority',()=>{
  const {summarize}=require('../src/status.cjs');
  const db={active:'a',profiles:[{id:'a',name:'work',boundUid:'u'}]};
  const auth={ok:true,uid:'u',hasAccessToken:true,lastRefresh:6000};
  const conflicts=new Map();
  const states={a:{linked:true,name:'work',uid:'u'}};
  const balances={ts:3000,accounts:[{uid:'u',status:'auth_rejected',http:401}]};
  const signin={work:{todaySigned:true,needsAttention:true,result:'AUTH_REJECTED',tsMs:3000}};
  const row=()=>summarize(db,{a:auth},conflicts,states,balances,signin,'auto').profiles[0];
  assert.equal(row().balanceStatus,'pending');
  assert.equal(row().severity,'warning');
  assert.ok(row().signinPending && row().todaySigned && !row().balanceOk);
  balances.ts=7000;
  assert.equal(row().balanceStatus,'auth_rejected');
  assert.equal(row().severity,'error');
  signin.work.tsMs=7000;
  assert.ok(row().signinError && !row().signinPending);
  conflicts.set('a',['personal']);
  assert.equal(row().blockedReason,'duplicate_uid');
  assert.equal(row().balanceStatus,'');
});

test('only a newer successful registry poll clears a rejected check-in log',t=>{
  const {base,login,write,app}=fixture(t,{signinMode:'read'});
  const day=require('../src/files.cjs').formatLocalDate(Date.now());
  const dir=path.join(base,'workbuddy-auto-signin');
  login('a','u');
  const row=(time,code)=>{
    write(path.join(dir,'accounts','accounts.json'),{accounts:[{
      uid:'u',name:'work',last_run_at:day+'T'+time,last_result:'ALREADY',last_code:code
    }]});
    fs.writeFileSync(path.join(dir,'signin.log'),'['+day+' 01:00:00] '+JSON.stringify({account:'work',result:'AUTH_REJECTED',http:401}));
    return app.status(false,true).profiles[0];
  };
  assert.equal(row('00:30:00',0).signinError,true);
  assert.equal(row('02:00:00',1).signinError,true);
  const recovered=row('02:00:00',0);
  assert.ok(recovered.todaySigned && !recovered.signinError);
});

test('successful check-in and a subsequent error are both preserved',()=>{
  const text=['CLAIMED','AUTH_REJECTED'].map((result,i)=>
    '[2026-01-01 0'+(i+1)+':00:00] '+JSON.stringify({account:'work',result})).join('\n');
  const item=parseSigninLogText(text,'2026-01-01').work;
  assert.ok(item.todaySigned && item.needsAttention);
  assert.equal(parseSigninLogText(text,'2026-01-02').work.todaySigned,false);
});

test('read mode consumes existing check-in data without binding or invoking Python',t=>{
  const {app,base,write,login,run}=fixture(t,{signinMode:'read'});
  const dir=path.join(base,'workbuddy-auto-signin');
  write(path.join(dir,'accounts','accounts.json'),{accounts:[{uid:'u',name:'work'}]});
  fs.writeFileSync(path.join(dir,'signin.py'),"open('called','w').close()");
  const day=require('../src/files.cjs').formatLocalDate(Date.now());
  fs.writeFileSync(path.join(dir,'signin.log'),'['+day+' 00:10:00] {"account":"work","result":"CLAIMED","remaining_credits":54}');
  login('a','u');
  const res=run(['status-json','--refresh']);
  const payload=JSON.parse(res.stdout);
  assert.equal(payload.signed,1);
  assert.equal(payload.total,54);
  assert.equal(payload.profiles[0].severity,'ok');
  assert.equal(run(['run','-p','fake']).status,0);
  assert.ok(!fs.existsSync(path.join(dir,'called')));
  assert.ok(!fs.existsSync(app.balanceCacheFile));
});

test('auto mode binds a fake identity and preserves last balance only for network errors',t=>{
  const {app,base,bin,write,login,run}=fixture(t,{signinMode:'auto'});
  const dir=path.join(base,'workbuddy-auto-signin');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'signin.py'),"import sys\nopen('called','w').write(sys.argv[1])\nprint('{\"result\":\"BOUND\"}')");
  login('a','u');
  const launch=run(['run','-p','fake']);
  assert.equal(launch.status,0,launch.stderr);
  assert.equal(fs.readFileSync(path.join(dir,'called'),'utf8'),'bind');
  write(app.balanceCacheFile,{ts:12345,accounts:[{uid:'u',name:'a',ok:true,remaining:17}]});
  for (const status of ['network','auth_rejected']) {
    const response={registry_ok:true,accounts:[{uid:'u',name:'a',ok:false,status}]};
    fs.writeFileSync(path.join(bin,'cb_balance.py'),"print('"+JSON.stringify(response)+"')");
    const payload=JSON.parse(run(['status-json','--refresh']).stdout);
    assert.equal(payload.total,status==='network'?17:null);
    assert.equal(payload.profiles[0].sampledAt,status==='network'?12345:0);
    assert.equal(payload.profiles[0].severity,status==='network'?'warning':'error');
  }
});

test('malformed profile list is not overwritten; no profile identifiers leak in status',t=>{
  const {app,login,run}=fixture(t);
  login('a','PRIVATE_TEST_UID');
  const res=run(['status-json','--cached']);
  assert.equal(JSON.parse(res.stdout).profiles[0].severity,'ok');
  assert.ok(!res.stdout.includes('PRIVATE_TEST_UID'));
  fs.writeFileSync(app.profilesFile,'{');
  assert.equal(JSON.parse(run(['set-active','a']).stdout).ok,false);
  assert.equal(fs.readFileSync(app.profilesFile,'utf8'),'{');
});

test('scheduled launcher only runs upstream when explicitly enabled', t=>{
  const {base,bin,env,write}=fixture(t);
  const script=path.join(bin,'cb_watch.pyw');
  const marker=path.join(base,'record.txt');
  fs.copyFileSync(path.join(path.dirname(source),'cb_watch.pyw'),script);
  fs.writeFileSync(path.join(base,'signin.py'),"import sys\nopen('record.txt','w').write(sys.argv[1])");
  for (const mode of ['off','read','auto']) {
    write(path.join(bin,'config.json'),{signinMode:mode,autoSigninDir:base});
    const child=cp.spawnSync('python',[script,'silent-poll'],{cwd:base,env,timeout:5000});
    assert.equal(child.status,0);
    assert.equal(fs.existsSync(marker),mode==='auto');
  }
  assert.equal(fs.readFileSync(marker,'utf8'),'silent-poll');
});

test('invalid config blocks updates and doctor reports failure', t=>{
  const {bin,run,app}=fixture(t);
  const b=app.add('B').active;
  fs.writeFileSync(path.join(bin,'config.json'),'{');
  assert.equal(JSON.parse(run(['doctor']).stdout).configValid,false);
  assert.equal(JSON.parse(run(['set-active','a']).stdout).ok,false);
  assert.equal(app.load().active,b);
});

test('terminal rename and reorder keep IDs, UID, upstream key and active profile', t=>{
  const {app,run,login} = fixture(t);
  const id=app.add('work').active;
  login(id,'u');
  app.bindIdentity(id,'u',undefined);
  const r=run(['menu'],'N\n2\nteam\nM\n2\n1\nN\n1\na\nQ\n');
  assert.equal(r.status,0,r.stderr);
  const db=app.load();
  assert.equal(db.active,id);
  assert.throws(()=>app.add('work'));
  assert.deepEqual(db.profiles[0],{id,name:'team',originalName:'work',boundUid:'u'});
  assert.equal(JSON.parse(run(['status-json','--cached']).stdout).profiles[0].name,'team');
});

test('settings preserve custom fields, reload immediately and reject unsafe values', t=>{
  const {bin,run}=fixture(t,{other:24});
  const r=run(['menu','settings'],'1\ndark\nK\n2\n12\nK\n3\n25\nK\n4\noff\nK\n5\nread\nK\n2\n-1\nQ\n');
  assert.equal(r.status,0,r.stderr);
  const cfg=JSON.parse(fs.readFileSync(path.join(bin,'config.json')));
  assert.deepEqual(cfg,{other:24,theme:'dark',refreshMinutes:12,threshold:25,notifications:false,signinMode:'read'});
  const view=JSON.parse(run(['status-json','--cached']).stdout);
  assert.equal(view.theme,'dark');
  assert.equal(view.refreshMinutes,12);
  assert.equal(view.threshold,25);
});

test('CLI uses nearest mapped project and refuses hidden accounts without changing default',t=>{
  const {app,base,run,env,bin}=fixture(t);
  const id=app.add('work').active;
  const parent=path.join(base,'team'), child=path.join(parent,'docs');
  fs.mkdirSync(child,{recursive:true});
  const other=path.join(base,'teamx');
  fs.mkdirSync(other);
  const result=run(['menu'],'P\n'+parent+'\n1\nP\n'+child+'\n2\nQ\n');
  assert.equal(result.status,0,result.stderr);
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,"console.log(require('node:path').basename(process.env.USERPROFILE))");
  const start=cwd=>cp.spawnSync(process.execPath,[path.join(bin,'buddy.cjs'),'run','-p','hi'],{cwd,env,encoding:'utf8',timeout:5000});
  assert.equal(start(parent).stdout.trim(),'a');
  assert.equal(start(other).stdout.trim(),id);
  assert.equal(start(child).stdout.trim(),id);
  app.setHidden('a',true);
  assert.equal(start(parent).status,1);
  assert.equal(app.load().active,id);
  assert.equal(run(['menu'],'P\n-1\nQ\n').status,0);
  assert.equal(start(parent).stdout.trim(),id);
});

test('card shortcut targets stable ID, without switching default', t=>{
  const {app,run}=fixture(t);
  const active=app.add('second').active;
  const r=run(['menu','rename','a'],'first\nQ\n');
  assert.equal(r.status,0,r.stderr);
  assert.equal(app.load().profiles[0].name,'first');
  assert.equal(app.load().active,active);
});

test('local account check keeps overlapping conflicts and never binds or probes',t=>{
  const {app,base,bin,write,login}=fixture(t,{signinMode:'auto'});
  const {accountCheck}=require('../src/account-health.cjs');
  const dir=path.join(base,'workbuddy-auto-signin');
  const marker=path.join(base,'unexpected');
  fs.mkdirSync(dir);
  for (const script of [path.join(dir,'signin.py'),path.join(bin,'cb_balance.py')])
    fs.writeFileSync(script,"open("+JSON.stringify(marker)+",'w').close()");
  const b=app.add('work').active;
  login('a','orig');
  login(b,'other');
  const db=app.load();
  db.profiles.find(x=>x.id==='a').boundUid='orig';
  write(app.profilesFile,db);
  const ctx=app.terminalContext();
  const before=ctx.menuData(false,true);
  write(app.profileAuthPath('a'),{account:{uid:'other'},auth:{expiresAt:1,refreshExpiresAt:1}});
  const data=ctx.menuData(false,true);
  const p=data.visible.find(x=>x.id==='a');
  const result=accountCheck(data,p,before.authMap.a);
  for(const signal of ['撞号','身份不符','访问已过期','刷新已过期','身份变化']) assert.ok(result.summary.includes(signal));
  assert.ok(result.details.some(x=>x.includes('work')));
  assert.equal(app.load().active,b);
  assert.ok(!fs.existsSync(marker));
});

test('401 evidence stays with its UID and older errors do not prove a reconnect',()=>{
  const {accountCheck}=require('../src/account-health.cjs');
  const p={id:'one',name:'work',boundUid:'u'};
  const auth={ok:true,uid:'u',hasAccessToken:true,mtimeMs:100,lastRefresh:100};
  const data={db:{profiles:[p]},authMap:{one:auth},snapshot:{profiles:[p]},
    reg:{accounts:[{name:'personal',uid:'u'},{name:'work',uid:'different'}]},
    balRes:{ts:5000,accounts:[{uid:'different',http:401},{uid:'u',status:'network'}]},
    signinByAcct:{work:{http:401},personal:{tsMs:2000,result:'CLAIMED'}}};
  const check=()=>accountCheck(data,p,{...auth,mtimeMs:1});
  assert.equal(check().attention,false);
  assert.doesNotMatch(check().details.join(' '),/401|重连/);
  data.signinByAcct.personal={tsMs:2000,http:401};
  assert.match(check().summary,/401/);
  // mtimeMs alone must never clear a 401 without a newer lastRefreshTime.
  auth.mtimeMs=6000;
  assert.equal(check().attention,true);
  assert.match(check().summary,/401/);
  auth.lastRefresh=6000;
  assert.equal(check().attention,false);
  assert.match(check().summary,/401.*更新/);
  data.balRes.accounts[1]={uid:'u',status:'auth_rejected',http:401};
  data.balRes.ts=8000;
  assert.match(check().summary,/401/);
  assert.equal(check().attention,true);
});

test('manual off-mode refresh uses only visible matching profiles and persists balance without binding',t=>{
  const {app,bin,run,login,write}=fixture(t,{signinMode:'off'});
  login('a','u');
  write(app.profilesFile,{active:'a',profiles:[{id:'a',name:'a'},{id:'b',name:'b',hidden:true},{id:'c',name:'c',boundUid:'old'}]});
  login('b','b');login('c','new');
  fs.copyFileSync(path.join(__dirname,'../src/cb_balance.py'),path.join(bin,'cb_balance.py'));
  fs.mkdirSync(path.join(bin,'workbuddy'));
  fs.writeFileSync(path.join(bin,'workbuddy/signin.py'),[
    'import json','def load_session(file): return json.load(open(file))',
    'def resolve_session(s): return s','def build_headers(s): return {}',
    'def session_endpoint(s): return "https://test.invalid"',
    'def post(*args): return 200, {"TotalCredits": 42}',
  ].join('\n'));
  const result=JSON.parse(run(['status-json','--refresh']).stdout);
  assert.equal(result.signinMode,'off');
  assert.equal(result.linked,0);
  assert.equal(result.total,42);
  assert.deepEqual(JSON.parse(fs.readFileSync(app.balanceCacheFile)).accounts.map(x=>x.uid),['u']);
  assert.equal(JSON.parse(run(['status-json','--cached']).stdout).total,42);
});

test('missing history is informational and never masks a conflict',()=>{
  const {accountCheck}=require('../src/account-health.cjs');
  const p={id:'a'},row={id:'a'};
  const data={db:{profiles:[p]},authMap:{a:{ok:true,uid:'1'}},snapshot:{profiles:[row]},reg:{accounts:[]},balRes:{accounts:[]},signinByAcct:{}};
  const result=accountCheck(data,p);
  assert.equal(result.attention,false);
  assert.match(result.summary,/已登录/);
  assert.match(result.tip,/无需重新登录/);
  row.conflictWith=['b'];
  assert.match(accountCheck(data,p).summary,/撞号/);
});

test('first login through direct ACP is captured at exit, never overwritten on refresh',t=>{
  const {app,run,env}=fixture(t);
  const id=app.add('fresh').active;
  const file=app.profileAuthPath(id);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,"require('fs').writeFileSync("+JSON.stringify(file)+",JSON.stringify({account:{uid:'user1'},auth:{accessToken:'fake'}}))");
  const out=run(['run','--acp']);
  assert.equal(out.stdout,'');
  assert.equal(out.status,0,out.stderr);
  const profile=()=>app.load().profiles.find(p=>p.id===id);
  assert.equal(profile().boundUid,'user1');
  assert.equal(profile().firstLoginPending,undefined);
  fs.writeFileSync(file,JSON.stringify({account:{uid:'other'},auth:{accessToken:'fake'}}));
  assert.equal(app.terminalContext().menuData(false).snapshot.profiles.find(p=>p.id===id).blockedReason,'uid_mismatch');
  assert.equal(profile().boundUid,'user1');
});
test('legacy identities require explicit, current confirmation; cancelled login cannot bind',async t=>{
  const {app,login,run}=fixture(t);
  login('a','legacy');
  const ctx=app.terminalContext();
  assert.equal(run(['run','--acp']).status,0);
  await ctx.launchAndSync('a',true);
  const view=ctx.menuData(false);
  assert.equal(view.unbound.length,1);
  assert.equal(app.load().profiles[0].boundUid,undefined);
  login('a','different');
  assert.throws(()=>app.bindIdentity('a','legacy',undefined,0));
  app.bindIdentity('a','different',undefined,0);
  assert.equal(ctx.menuData(false).unbound.length,0);
});
test('interrupted login recovery respects read-only checks, expiry, logout and hidden owners',t=>{
  const {app,login,write}=fixture(t);
  login('a','owner');
  app.bindIdentity('a','owner',undefined);
  const id=app.add('second').active;
  app.setHidden('a',true);
  fs.unlinkSync(app.profileAuthPath('a'));
  const ctx=app.terminalContext(),file=app.profileAuthPath(id);
  const check=()=>app.load().profiles.find(p=>p.id===id).boundUid;
  login(id,'owner');
  assert.equal(ctx.menuData(false).snapshot.profiles[0].blockedReason,'duplicate_uid');
  assert.equal(check(),undefined);
  for(const auth of [{},{accessToken:'t',expiresAt:1},{accessToken:'t',refreshExpiresAt:1}]){
    write(file,{account:{uid:'second'},auth});
    ctx.menuData(false);
    assert.equal(check(),undefined);
  }
  login(id,'second');
  fs.writeFileSync(file+'.logged-out','');
  ctx.menuData(false);
  assert.equal(check(),undefined);
  fs.unlinkSync(file+'.logged-out');
  ctx.menuData(false,true);
  assert.equal(check(),undefined);
  ctx.menuData(false);
  assert.equal(check(),'second');
});

test('repair does not send /login as a model prompt even with an older parent',t=>{
  const {run,env}=fixture(t);
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,"console.log(JSON.stringify(process.argv.slice(2)))");
  for(const args of [['repair','a','/login'],['repair','a']]){
    const out=run(args);
    assert.equal(out.status,0,out.stderr);
    assert.deepEqual(JSON.parse(out.stdout),[]);
  }
  assert.deepEqual(JSON.parse(run(['repair','a','--acp']).stdout),['--acp']);
});

test('isolated login saves while CLI is open, tolerates partial writes and abnormal exit',async t=>{
  const {app,env,base,root}=fixture(t);
  const file=app.profileAuthPath('a');
  const marker=path.join(base,'observed');
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,`
    const fs=require('fs'),path=require('path');
    const file=path.join(process.env.HOME,${JSON.stringify(path.relative(app.home('a'),file))});
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'{');
    setTimeout(()=>fs.writeFileSync(file,JSON.stringify({
      account:{uid:'first'},auth:{accessToken:'test'}
    })),350);
    setInterval(()=>{
      if(fs.existsSync(${JSON.stringify(file)}) &&
         JSON.parse(fs.readFileSync(${JSON.stringify(app.profilesFile)})).profiles[0].boundUid==='first'){
        fs.writeFileSync(${JSON.stringify(marker)},'seen');
        process.exit(17);
      }
    },40);
    setTimeout(()=>process.exit(18),4000);
  `);
  const result=await app.terminalContext().launchAndSync('a',true);
  assert.ok(fs.existsSync(marker),'binding must be visible before CLI closes');
  assert.equal(result.auth.uid,'first');
  assert.equal(app.load().revision,1);
  assert.ok(!fs.readdirSync(root).some(x=>x.startsWith('.login-')));
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,'process.exit(17)');
  assert.match((await app.terminalContext().launchAndSync('a',true)).notice,/异常退出/);
  assert.equal(app.readProfileAuth('a').uid,'first');
});

test('repair survives termination of the parent before the CLI returns',async t=>{
  const {app,bin,base,env,login}=fixture(t,{signinMode:'off'});
  // SIGKILL can land between the credential commit and the first log append.
  fs.appendFileSync(app.logFile,'');
  login('a','original');
  app.bindIdentity('a','original',undefined);
  const file=app.profileAuthPath('a');
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,`
    const fs=require('fs'),path=require('path');
    const file=path.join(process.env.HOME,${JSON.stringify(path.relative(app.home('a'),file))});
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,JSON.stringify({account:{uid:'original'},auth:{accessToken:'replacement'}}));
    // Inherit the simulated console. Exit if the test closes its input.
    process.stdin.resume();
    process.stdin.on('end',()=>process.exit(0));
    setTimeout(()=>process.exit(19),10000);
  `);
  const repair=cp.spawn(process.execPath,[path.join(bin,'buddy.cjs'),'repair','a'],
    {cwd:base,env,stdio:['pipe','inherit','inherit']});
  const exited=require('node:events').once(repair,'exit');
  const saved=()=>JSON.parse(fs.readFileSync(file,'utf8')).auth.accessToken==='replacement';
  try {
    const deadline=Date.now()+5000;
    while(!saved()){
      assert.ok(Date.now()<deadline,'credentials must be committed while CLI is open');
      await new Promise(resolve=>setTimeout(resolve,40));
    }
    assert.equal(repair.exitCode,null);
    assert.equal(repair.signalCode,null);
  } finally {
    const killed=repair.kill('SIGKILL');
    repair.stdin.end();
    await exited;
    assert.ok(killed,'repair must still be running when interrupted');
  }
  assert.ok(saved());
  assert.equal(app.load().profiles[0].boundUid,'original');
  assert.equal(app.terminalContext().sessions.count('a'),0);
  assert.ok(!fs.readFileSync(app.logFile,'utf8').includes('replacement'));
});

test('isolated login preserves the original on cancellation, wrong UID, hidden owner and concurrent changes',async t=>{
  const {app,env,root,login,write}=fixture(t);
  const ctx=app.terminalContext();
  const b=app.add('other').active;
  login(b,'other');app.bindIdentity(b,'other',undefined);
  app.select('a');app.setHidden(b,true);
  login('a','original'); app.bindIdentity('a','original',undefined);
  const target=app.profileAuthPath('a');
  const old=fs.readFileSync(target);
  const fake=(uid,extra='')=>fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,[
    "const fs=require('fs'),path=require('path'),assert=require('assert');",
    "assert.equal(process.env.HOME,process.env.USERPROFILE);assert.equal(process.argv.length,2);",
    "const file=path.join(process.env.HOME,"+JSON.stringify(path.relative(app.home('a'),target))+");",
    "fs.mkdirSync(path.dirname(file),{recursive:true});",
    "fs.writeFileSync(file, JSON.stringify({account:{uid:"+JSON.stringify(uid)+"},auth:{accessToken:'new-test'}}));",extra
  ].join('\n'));
  assert.match((await ctx.launchAndSync('a',true)).notice,/取消/);
  for(const uid of ['other','unknown']){
    fake(uid);
    const post=await ctx.launchAndSync('a',true);
    assert.match(post.notice,uid==='other'?/属于/:/不符/);
    assert.deepEqual(fs.readFileSync(target),old);
  }
  fake('original',"fs.appendFileSync("+JSON.stringify(target)+",' ');");
  assert.match((await ctx.launchAndSync('a',true)).notice,/期间/);
  assert.equal(fs.readFileSync(target,'utf8'),old.toString()+' ');
  fake('original');
  fs.writeFileSync(target+'.logged-out','1');
  assert.equal((await ctx.launchAndSync('a',true)).auth.uid,'original');
  assert.equal(app.readProfileAuth('a').logoutMarker,false);
  assert.equal(JSON.parse(fs.readFileSync(target)).auth.accessToken,'new-test');
  assert.ok(!fs.readdirSync(root).some(x=>x.startsWith('.login-')));
  assert.ok(!fs.readFileSync(app.logFile,'utf8').includes('new-test'));
  const release=ctx.sessions.enter('a',false);
  try {assert.match((await ctx.launchAndSync('a',true)).notice,/正在使用/);}
  finally {release();}
  assert.equal(ctx.sessions.count('a'),0);
  const id=app.add('first').active;
  fake('first');
  assert.equal((await ctx.launchAndSync(id,true)).auth.uid,'first');
  assert.equal(app.load().profiles.find(x=>x.id===id).boundUid,'first');
});

test('scheduled snapshot sync compares refresh times and never overwrites a newer snapshot',t=>{
  const {base,app,run,write}=fixture(t,{signinMode:'auto'});
  const dir=path.join(base,'workbuddy-auto-signin'),called=path.join(dir,'called');
  write(path.join(dir,'accounts','accounts.json'),{accounts:[{uid:'u',name:'a',credential:'a.info'}]});
  fs.writeFileSync(path.join(dir,'signin.py'),"open('called','w').write('bind')\nprint('{\"result\":\"BOUND\"}')");
  const auth=n=>({account:{uid:'u'},auth:{accessToken:'test'+n,lastRefreshTime:n}});
  write(path.join(dir,'accounts','a.info'),auth(2));
  write(app.profileAuthPath('a'),auth(1));
  assert.equal(run(['sync-snapshots']).status,0);
  assert.ok(!fs.existsSync(called));
  write(app.profileAuthPath('a'),auth(3));
  assert.equal(run(['status-json','--cached']).status,0);
  assert.ok(!fs.existsSync(called));
  assert.equal(run(['sync-snapshots']).status,0);
  assert.ok(fs.existsSync(called));
});

test('managed stale launcher delegates ACP to the chosen installation only',t=>{
  const {base,bin,env,run,login,app,write}=fixture(t);
  const second=fixture(t);
  env.LOCALAPPDATA=base;
  login('a','old');
  second.login('a','new');
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,'console.log(JSON.stringify([process.env.HOME,...process.argv.slice(2)]))');
  const file=path.join(base,'CB-Switch-Entry','active.json');
  write(file,{bin:second.bin});
  const args=['run','--acp','project with spaces'];
  assert.equal(JSON.parse(run(args).stdout)[0],app.home('a'));
  for(const x of [bin,second.bin]) fs.writeFileSync(path.join(x,'.cb-managed'),'');
  const child=run(args);
  assert.equal(child.status,0,child.stderr);
  assert.deepEqual(JSON.parse(child.stdout),[second.app.home('a'),...args.slice(1)]);
  write(file,{bin:path.join(base,'missing')});
  assert.equal(run(args).status,1);
});

test('online check reports the scope of a probe and skips conflicting accounts',t=>{
  const {base,bin,app,login}=fixture(t,{signinMode:'auto'});
  const upstream=path.join(base,'workbuddy-auto-signin');
  fs.mkdirSync(upstream);
  fs.writeFileSync(path.join(upstream,'signin.py'),'');
  const probe=app.terminalContext().onlineCheck;
  login('a','one');
  const fake=result=>fs.writeFileSync(path.join(bin,'cb_balance.py'),"print('"+JSON.stringify({accounts:[result]})+"')");
  fake({ok:true,uid:'one'});
  assert.match(probe('a'),/接受/);
  fake({http:401,uid:'one'});
  assert.match(probe('a'),/拒绝/);
  fake({status:'network'});
  assert.match(probe('a'),/无法判断/);
  login(app.add('b').active,'one');
  assert.match(probe('a'),/本地身份/);
});

test('failed profile write restores previous login and logout marker',t=>{
  const {app,login}=fixture(t);
  login('a','old');
  const file=app.profileAuthPath('a');
  const old=fs.readFileSync(file);
  fs.writeFileSync(file+'.logged-out','marker');
  const commit=app.terminalContext().store.prepareLogin('a');
  login('staged','old');
  fs.appendFileSync(app.profileAuthPath('staged'),' ');
  fs.mkdirSync(app.profilesFile+'.bak');
  assert.throws(()=>commit('staged'),/EISDIR|EPERM|EACCES|EEXIST|ENOTEMPTY/);
  assert.deepEqual(fs.readFileSync(file),old);
  assert.equal(fs.readFileSync(file+'.logged-out','utf8'),'marker');
  assert.equal(app.load().profiles[0].boundUid,undefined);
});
