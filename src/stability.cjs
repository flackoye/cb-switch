'use strict';
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const {withLock}=require('./files.cjs');

// Only count processes started through this installation. Ignore stale PIDs.
function sessions(root,log) {
  const dir=path.join(root,'.sessions');
  function list(id) {
    if(!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(name=>{
      const m=/^(\d+)-(login|cli)-(.+)$/.exec(name);
      if(!m || m[3]!==id) return false;
      try { process.kill(Number(m[1]),0); }
      catch(e){ if(e.code==='ESRCH') return false; }
      return true;
    });
  }
  function enter(id,login) {
    fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,process.pid+'-'+(login?'login':'cli')+'-'+id);
    withLock(dir,log,()=>{
      const others=list(id);
      if(others.some(name=>login || /^\d+-login-/.test(name)))
        throw Error('此账号正在使用，请先关闭对应的 CLI 或 Orca 会话再登录');
      fs.writeFileSync(file,'',{flag:'wx'});
    });
    const release=()=>{
      process.off('exit',release);
      try { fs.rmSync(file,{force:true}); } catch(e){log('WARN','会话标记清理失败 '+e.code);}
    };
    process.once('exit',release);
    return release;
  }
  return {enter,count:id=>list(id).length};
}

async function loginIsolated({root,store,id,entry,env,sessions,log}) {
  store.check(id);
  const release=sessions.enter(id,true);
  let dir;
  try {
    const commit=store.prepareLogin(id);
    dir=fs.mkdtempSync(path.join(root,'.login-'));
    fs.mkdirSync(path.join(dir,'.codebuddy'));
    const isolated=env(dir);
    isolated.LOCALAPPDATA=path.join(dir,'AppData','Local');
    isolated.APPDATA=path.join(dir,'AppData','Roaming');
    for(const d of [isolated.LOCALAPPDATA,isolated.APPDATA]) fs.mkdirSync(d,{recursive:true});
    const tempId=path.basename(dir);
    let saved=false, failure;
    // One authorization per login window. A partial write is not a failed login.
    function capture(final=false) {
      if(saved || failure) return;
      try {
        saved=commit(tempId,final);
      } catch(e) {
        failure=e;
      }
      if(saved || failure) clearInterval(timer);
      if(saved) log('INFO','隔离登录已核对并保存 profile='+id);
    }
    const child=cp.spawn(process.execPath,[entry],{
      env:isolated,cwd:dir,stdio:'inherit'
    });
    // Windows may signal console closure before the next polling tick.
    const onClose=()=>capture();
    if(process.platform==='win32') process.once('SIGHUP',onClose);
    const timer=setInterval(capture,150);
    let code;
    try {
      code=await new Promise((resolve,reject)=>{
        child.once('error',reject);
        child.once('close',resolve);
      });
    } finally {
      clearInterval(timer);
      if(process.platform==='win32') process.off('SIGHUP',onClose);
    }
    capture(true);
    if(failure) throw failure;
    if(!saved && code!==0) throw Error('登录程序异常退出，未更新账号');
    return saved;
  } catch(e) {
    log('WARN','隔离登录未完成 profile='+id);
    throw e;
  } finally {
    release();
    if(dir) {
      try { fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}); }
      catch(e){log('WARN','临时登录目录清理失败 '+dir+' '+e.code);}
    }
  }
}

// Only installations explicitly registered for PATH participate in routing.
function managedBin(bin) {
  const local=process.env.LOCALAPPDATA;
  if(!local || !fs.existsSync(path.join(bin,'.cb-managed'))) return bin;
  const file=path.join(local,'CB-Switch-Entry','active.json');
  if(!fs.existsSync(file)) return bin;
  let target;
  try { target=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')).bin; }
  catch {throw Error('无法读取 CB Switch 入口登记，请重新安装并勾选终端入口');}
  if(typeof target!=='string' || !/^[A-Za-z]:[\\/]/.test(target) ||
     !['.cb-managed','buddy.cjs','codebuddy.cmd','stability.cjs'].every(f=>fs.existsSync(path.join(target,f))))
    throw Error('已登记的 CB Switch 入口不可用，请在目标目录重新安装并勾选终端入口');
  return target;
}

function entryStatus(bin) {
  const lookup=[process.cwd(),...(process.env.PATH||'').split(path.delimiter)];
  for(const folder of lookup) {
    if(!folder) continue;
    for(const ext of (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(Boolean)) {
      const candidate=path.resolve(folder.replace(/^"|"$/g,''),'codebuddy'+ext);
      if(!fs.existsSync(candidate)) continue;
      let resolved=path.dirname(candidate);
      if(ext==='.cmd') {
        try { resolved=managedBin(resolved); }
        catch {return {path:candidate+' · 登记入口失效',current:false};}
      }
      const routed=resolved.toLowerCase()!==path.dirname(candidate).toLowerCase();
      return {path:candidate+(routed?' → '+resolved:''),current:
        ext==='.cmd' && resolved.toLowerCase()===path.resolve(bin).toLowerCase()};
    }
  }
  return {path:'未找到 codebuddy',current:false};
}
module.exports={managedBin,sessions,loginIsolated,entryStatus};
