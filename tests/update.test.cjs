'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const os=require('node:os');
const crypto=require('node:crypto');
const u=require('../src/update.cjs');
function fixture(t){
  // where.exe expands 8.3 paths such as RUNNER~1 to their long names.
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'cb upgrade ')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const bin=path.join(root,'bin');
  fs.mkdirSync(bin);
  for(const name of fs.readdirSync(path.join(__dirname,'../src')).filter(n=>n.endsWith('.cjs')||n==='codebuddy.cmd'))
    fs.copyFileSync(path.join(__dirname,'../src',name),path.join(bin,name));
  return {root,bin};
}
test('stable numeric versions, trusted URL, digest, daily cache and opt-out',async t=>{
  const {bin}=fixture(t),local=require(path.join(bin,'update.cjs'));
  const tag='v1.4.10', name='CB-Switch-Setup-'+tag+'.exe';
  const bytes=Buffer.from('test');
  const a={state:'uploaded',name,browser_download_url:'https://github.com/flackoye/cb-switch/releases/download/'+tag+'/'+name,
    size:4,digest:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')};
  const data={tag_name:tag,assets:[a]};
  assert.equal(u.release({tag_name:'v1.3.1'}),null);
  assert.throws(()=>u.release({...data,prerelease:true}));
  assert.throws(()=>u.release({...data,assets:[{...a,browser_download_url:'https://example.com'}]}));
  u.verify(bytes,u.release(data));
  assert.throws(()=>u.verify(Buffer.from('oops'),u.release(data)));
  let calls=0;
  const original=global.fetch;
  t.after(()=>global.fetch=original);
  global.fetch=async()=>{calls++;return {ok:true,json:async()=>data};};
  assert.equal(await local.check(),tag);
  assert.equal(await local.check(),tag);
  local.save({ignore:tag});
  assert.equal(await local.check(),'');
  local.save({auto:false,checked:0,ignore:''});
  assert.equal(await local.check(),'');
  assert.equal(calls,1);
  assert.equal(await local.check(true),tag);
  assert.equal(calls,2);
});
test('program rollback leaves concurrent account data intact',t=>{
  const {root,bin}=fixture(t),dest=path.join(root,'backup');
  const db=path.join(root,'profiles.json'),tray=path.join(bin,'cb_tray.exe');
  fs.writeFileSync(db,'old');fs.writeFileSync(tray,'v1');
  const files=u.backup(root,dest);
  fs.writeFileSync(db,'new');fs.writeFileSync(tray,'v2');
  u.restore(root,dest,files);
  assert.equal(fs.readFileSync(db,'utf8'),'new');
  assert.equal(fs.readFileSync(tray,'utf8'),'v1');
});
test('Orca command resolves via PATH and passes ACP through fresh isolated homes',{skip:process.platform!=='win32'},t=>{
  const {root,bin}=fixture(t);
  const env={...process.env,USERPROFILE:root,HOME:root,CB_NODE_EXE:process.execPath,CB_CODEBUDDY_ENTRY:path.join(root,'fake.cjs'),CODEBUDDY_API_KEY:'dummy'};
  for(const key of Object.keys(env))if(key.toLowerCase()==='path')env[key]=bin+';'+env[key];
  fs.writeFileSync(env.CB_CODEBUDDY_ENTRY,"console.log(JSON.stringify([process.argv.slice(2),process.env.USERPROFILE,process.env.CODEBUDDY_CONFIG_DIR,process.env.CODEBUDDY_API_KEY]))");
  const profiles=['work','personal'].map(id=>({id,name:id}));
  fs.writeFileSync(path.join(root,'profiles.json'),JSON.stringify({active:'work',profiles}));
  const opts={cwd:root,env,encoding:'utf8',timeout:8000};
  assert.equal(cp.execFileSync('where.exe',['codebuddy'],opts).split(/\r?\n/)[0].toLowerCase(),path.join(bin,'codebuddy.cmd').toLowerCase());
  for(const {id} of profiles){
    const home=path.join(root,id);
    fs.mkdirSync(path.join(home,'.codebuddy'),{recursive:true});
    const auth=path.join(home,'AppData/Local/CodeBuddyExtension/Data/Public/auth/Tencent-Cloud.coding-copilot.info');
    fs.mkdirSync(path.dirname(auth),{recursive:true});
    fs.writeFileSync(auth,JSON.stringify({account:{uid:id},auth:{}}));
    const out=cp.execFileSync(process.execPath,[path.join(bin,'buddy.cjs'),'set-active',id],opts);
    assert.ok(JSON.parse(out).ok);
    const raw=cp.execFileSync(process.env.ComSpec,['/d','/c','codebuddy --acp'],opts);
    assert.deepEqual(JSON.parse(raw),[['--acp'],home,path.join(home,'.codebuddy'),null]);
  }
});

for(const fail of [false,true]) test('update handoff with simulated installer: '+(fail?'rollback':'success'),t=>{
  const {root,bin}=fixture(t);
  fs.writeFileSync(path.join(root,'profiles.json'),'keep');
  fs.writeFileSync(path.join(bin,'config.json'),'keep');
  fs.writeFileSync(path.join(root,'unins000.exe'),'fixture');
  fs.writeFileSync(path.join(bin,'cb_tray.exe'),'old');
  const preload=path.join(root,'mock.cjs');
  fs.writeFileSync(preload,[
    "const cp=require('node:child_process'),fs=require('node:fs'),assert=require('node:assert/strict');",
    "const name='CB-Switch-Setup-v1.4.10.exe',url='https://github.com/flackoye/cb-switch/releases/download/v1.4.10/'+name;",
    "const bytes=Buffer.from('fake setup'),digest='sha256:'+require('node:crypto').createHash('sha256').update(bytes).digest('hex');",
    "global.fetch=async x=>x===url?{ok:true,url,body:[bytes]}:{ok:true,json:async()=>({tag_name:'v1.4.10',assets:[{name,browser_download_url:url,size:bytes.length,digest,state:'uploaded'}]})};",
    "process.kill=(pid,sig)=>{assert.equal(sig,0);throw Object.assign(Error(),{code:'ESRCH'})};",
    "const real=cp.spawnSync;",
    "cp.spawnSync=(file,args,opts)=>{if(file===process.execPath)return real(file,args,opts);",
    "assert.deepEqual(fs.readFileSync(file),bytes);assert.ok(args.includes('/DIR='+__dirname));assert.ok(args.includes('/CBUPDATE=1'));",
    "fs.writeFileSync('cb_tray.exe','new');fs.writeFileSync('update.cjs',\"module.exports={version:'1.4.10'}\");return {status:"+Number(fail)+"};};",
    "cp.spawn=file=>({unref(){fs.writeFileSync('restarted',fs.readFileSync(file))}});"
  ].join('\n'));
  const output=cp.execFileSync(process.execPath,['-r',preload,'update.cjs','install','v1.4.10','123'],{cwd:bin,encoding:'utf8',timeout:8000});
  assert.match(output,/PROGRESS 100\nREADY/);
  assert.equal(fs.readFileSync(path.join(bin,'restarted'),'utf8'),fail?'old':'new');
  assert.equal(fs.readFileSync(path.join(root,'profiles.json'),'utf8'),'keep');
  assert.equal(fs.readFileSync(path.join(bin,'config.json'),'utf8'),'keep');
  assert.match(JSON.parse(fs.readFileSync(path.join(root,'update-state.json'))).result,fail?/恢复/:/成功/);
});

test('rate limit gives local retry time, avoids repeated requests and distinguishes access denial',async t=>{
  const {bin}=fixture(t),local=require(path.join(bin,'update.cjs'));
  const original=global.fetch;
  t.after(()=>global.fetch=original);
  let calls=0;
  global.fetch=async()=>{calls++;return new Response('',{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(Math.floor(Date.now()/1000)+180)}});};
  await assert.rejects(local.check(true),/限制.*\d\d:\d\d 后重试/);
  await assert.rejects(local.check(true),/限制/);
  assert.equal(calls,1);
  assert.equal(local.state().checked,undefined);
  local.save({retryAt:0});
  global.fetch=async()=>new Response('',{status:403});
  await assert.rejects(local.check(true),/拒绝访问/);
});
