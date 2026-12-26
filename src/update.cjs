'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const cp=require('node:child_process');
const {atomicWriteJson}=require('./files.cjs');
const version='1.3.3';
const root=path.dirname(__dirname);
const stateFile=path.join(root,'update-state.json');
const repo='flackoye/cb-switch';
const valid=/^v(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})$/;
function newer(tag) {
  if (!valid.test(tag)) return false;
  const old=version.split('.');
  for (const [i,v] of tag.slice(1).split('.').entries()) {
    if (+v!==+old[i]) return +v>+old[i];
  }
  return false;
}
function state(){
  try {return JSON.parse(fs.readFileSync(stateFile,'utf8'));}
  catch(e){if(e.code==='ENOENT')return {};throw e;}
}
function save(changes){atomicWriteJson(stateFile,{...state(),...changes});}
function release(data){
  const tag=data.tag_name;
  if(data.draft || data.prerelease || typeof tag!=='string' || !valid.test(tag)) throw Error('版本信息无效');
  if(!newer(tag)) return null;
  const name='CB-Switch-Setup-'+tag+'.exe';
  const url='https://github.com/'+repo+'/releases/download/'+tag+'/'+name;
  const a=data.assets.find(x=>x.name===name && x.browser_download_url===url && x.state==='uploaded');
  if(!a || !/^sha256:[a-f0-9]{64}$/.test(a.digest) || !Number.isSafeInteger(a.size) || a.size<1 || a.size>64*1024*1024)
    throw Error('缺少可校验的安装包');
  return {tag,url,size:a.size,digest:a.digest};
}
async function latest(){
  const res=await fetch('https://api.github.com/repos/'+repo+'/releases/latest',
    {redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!res.ok) throw Error('GitHub HTTP '+res.status);
  return release(await res.json());
}
async function check(manual=false){
  const s=state();
  if(!manual && s.auto===false) return s.manual && newer(s.available) && s.ignore!==s.available ? s.available : '';
  const elapsed=Date.now()-s.checked;
  let tag=s.available;
  if(manual || !(elapsed>=0 && elapsed<86400000)){
    save({checked:Date.now()});
    tag=(await latest())?.tag || '';
    save({available:tag,manual});
  }
  return newer(tag) && (manual || tag!==s.ignore) ? tag : '';
}
function verify(bytes,asset){
  if(bytes.length!==asset.size || 'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')!==asset.digest)
    throw Error('安装包校验失败');
}
function backup(dir,dest){
  fs.mkdirSync(path.join(dest,'bin','icons'),{recursive:true});
  const files=['profiles.json','bin/config.json','install.ps1','tasks.ps1','uninstall.ps1','README.md','LICENSE','config.example.json'];
  for(const name of fs.readdirSync(path.join(dir,'bin')))
    if(/\.(cjs|cmd|pyw?|ps1|cs)$/.test(name) || name==='cb_tray.exe') files.push('bin/'+name);
  for(const name of ['buddy-ribbon-v1.ico','buddy-ribbon-v1-256.png']) files.push('bin/icons/'+name);
  if(fs.existsSync(path.join(dir,'bin/workbuddy'))){
    fs.mkdirSync(path.join(dest,'bin/workbuddy'));
    files.push('bin/workbuddy/signin.py','bin/workbuddy/LICENSE');
  }
  const saved=files.filter(f=>fs.existsSync(path.join(dir,f)));
  for(const f of saved) fs.copyFileSync(path.join(dir,f),path.join(dest,f));
  return saved;
}
function restore(dir,dest,saved){
  for(const f of saved){
    if(f==='profiles.json'||f==='bin/config.json') continue; // Never revert concurrent user changes.
    fs.copyFileSync(path.join(dest,f),path.join(dir,f));
  }
}
async function install(tag,pid){
  if(!Number.isSafeInteger(pid)||pid<1 || !fs.existsSync(path.join(root,'unins000.exe')) ||
     !fs.existsSync(path.join(root,'profiles.json'))) throw Error('需要安装版');
  const asset=await latest();
  if(!asset || tag!==asset.tag) throw Error('版本已变化');
  const res=await fetch(asset.url,{signal:AbortSignal.timeout(90000)});
  if(!res.ok || !res.url.startsWith('https://')) throw Error('下载失败');
  const chunks=[];
  let size=0, progress=-1;
  for await(const buf of res.body){
    size+=buf.length;
    if(size>asset.size) throw Error('长度异常');
    chunks.push(buf);
    const percent=Math.floor(size*100/asset.size);
    if(percent!==progress){process.stdout.write('PROGRESS '+percent+'\n');progress=percent;}
  }
  const bytes=Buffer.concat(chunks);
  verify(bytes,asset);
  const dest=fs.mkdtempSync(path.join(root,'backup-'+version+'-'));
  const exe=path.join(dest,'setup.exe');
  fs.writeFileSync(exe,bytes,{flag:'wx'});
  try{
    const files=backup(root,dest);
    process.stdout.write('READY\n');
    for(let n=0;;n++){
      try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')break;throw e;}
      if(n>=150)throw Error('托盘尚未退出');
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    try{
      verify(fs.readFileSync(exe),asset);
      const result=cp.spawnSync(exe,['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOCLOSEAPPLICATIONS',
        '/CBUPDATE=1','/DIR='+root,'/TASKS='],{windowsHide:true,stdio:'ignore'});
      const installed=cp.spawnSync(process.execPath,['-p',"require('./update.cjs').version"],{cwd:__dirname,windowsHide:true,encoding:'utf8',timeout:5000});
      if(result.status!==0 || installed.status!==0 || 'v'+installed.stdout.trim()!==tag)
        throw Error('安装失败');
      save({available:'',result:'更新成功 '+tag});
    }catch(e){
      try{restore(root,dest,files);save({result:'更新失败，已恢复旧程序'});}
      catch(err){save({result:'恢复未完成，请查看 '+dest});throw err;}
    }finally{
      cp.spawn(path.join(__dirname,'cb_tray.exe'),[],{detached:true,stdio:'ignore'}).unref();
    }
  }finally{fs.unlinkSync(exe);}
}
module.exports={version,check,state,save,release,verify,backup,restore};
if(require.main===module){
  const [, ,cmd,tag,pid]=process.argv;
  (async()=>{
    if(cmd==='install')return install(tag,Number(pid));
    if(cmd==='check'){
      const s=state();
      if(s.result){console.log(s.result);save({result:''});return;}
      console.log(await check());
    }
  })().catch(e=>{console.error(e.message);process.exitCode=1;});
}
