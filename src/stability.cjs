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

const {AUTH_RELATIVE}=require('./migration.cjs');

function containsLogin(dir) {
  try { fs.lstatSync(path.join(dir,...AUTH_RELATIVE)); return true; }
  catch(e) { return e.code!=='ENOENT'; }
}

const LOGIN_DIR_RE=/^\.login-[A-Za-z0-9]{6,}$/;
const LOGIN_OWNER_FILE='.cb-owner';
const DEFAULT_STALE_LOGIN_MS=24*60*60*1000;
const TRANSIENT_LOGIN_CODES=new Set(['EPERM','EACCES','EBUSY','EAGAIN','ETIMEDOUT','CB_LOCK_BUSY']);

function pidAlive(pid) {
  if(!Number.isInteger(pid) || pid<=0) return false;
  try { process.kill(pid,0); return true; }
  catch(e) { return e.code!=='ESRCH'; }
}

function isTransientLoginError(err) {
  return Boolean(err && TRANSIENT_LOGIN_CODES.has(err.code));
}

function hasLiveLoginSession(root,ignorePid=0) {
  const dir=path.join(root,'.sessions');
  if(!fs.existsSync(dir)) return false;
  try {
    return fs.readdirSync(dir).some(name=>{
      const m=/^(\d+)-login-.+$/.exec(name);
      if(!m) return false;
      const pid=Number(m[1]);
      if(ignorePid && pid===ignorePid) return false;
      return pidAlive(pid);
    });
  } catch {
    return true;
  }
}

function cleanupStaleLoginDirs(root,log=()=>{},options={}) {
  const nowMs=Number(options.nowMs)>0 ? Number(options.nowMs) : Date.now();
  const staleMs=Number.isFinite(options.staleMs) && options.staleMs>=0 ? options.staleMs : DEFAULT_STALE_LOGIN_MS;
  const ignoreDir=options.ignoreDir ? path.resolve(options.ignoreDir).toLowerCase() : '';
  const hasOtherLogin=options.skipSessionCheck===true ? false : hasLiveLoginSession(root,Number(options.ignorePid)||0);
  const removed=[];
  let entries;
  try { entries=fs.readdirSync(root); } catch { return removed; }
  for(const name of entries) {
    if(!LOGIN_DIR_RE.test(name)) continue;
    const target=path.join(root,name);
    if(ignoreDir && path.resolve(target).toLowerCase()===ignoreDir) continue;
    let st;
    try { st=fs.lstatSync(target); } catch { continue; }
    if(!st.isDirectory() || st.isSymbolicLink()) continue;
    let canRemove=false;
    const ownerPath=path.join(target,LOGIN_OWNER_FILE);
    let ownerRaw=null;
    try { ownerRaw=fs.readFileSync(ownerPath,'utf8').trim(); } catch {}
    if(ownerRaw!==null) {
      const ownerPid=Number(ownerRaw);
      if(Number.isInteger(ownerPid) && ownerPid>0) {
        canRemove=!pidAlive(ownerPid);
      }
    } else if(!hasOtherLogin) {
      let newestMs=st.mtimeMs;
      const cbDir=path.join(target,'.codebuddy');
      try {
        const cbStat=fs.lstatSync(cbDir);
        if(cbStat.mtimeMs>newestMs) newestMs=cbStat.mtimeMs;
      } catch {}
      canRemove=nowMs-newestMs>=staleMs;
    }
    if(!canRemove || containsLogin(target)) continue;
    try {
      fs.rmSync(target,{recursive:true,force:true,maxRetries:3,retryDelay:50});
      removed.push(name);
    } catch(e) {
      log('WARN','残留登录目录清理失败 '+name+' '+(e.code||e.message));
    }
  }
  return removed;
}

async function loginIsolated({root,store,id,entry,env,sessions,log,onFeedback}) {
  store.check(id);
  const release=sessions.enter(id,true);
  let dir, preserve=false;
  const feedback=typeof onFeedback==='function'
    ? onFeedback
    : msg=>{ try { process.stderr.write(msg); } catch {} };
  try {
    // Sweep only dead-owner dirs or >24h legacy dirs when no other login session is active.
    cleanupStaleLoginDirs(root,log,{ignorePid:process.pid});
    const commit=store.prepareLogin(id);
    dir=fs.mkdtempSync(path.join(root,'.login-'));
    try { fs.writeFileSync(path.join(dir,LOGIN_OWNER_FILE),String(process.pid),{flag:'wx'}); } catch {}
    fs.mkdirSync(path.join(dir,'.codebuddy'));
    const isolated=env(dir);
    isolated.LOCALAPPDATA=path.join(dir,'AppData','Local');
    isolated.APPDATA=path.join(dir,'AppData','Roaming');
    for(const d of [isolated.LOCALAPPDATA,isolated.APPDATA]) fs.mkdirSync(d,{recursive:true});
    const tempId=path.basename(dir);
    let saved=false, failure, loggedTransient=false, warnedFailure=false;
    let resyncTimer=null;
    let lastSigintAt=0;
    // One authorization per login window; after initial save keep syncing strictly newer refreshes.
    function capture(final=false) {
      if(failure) return;
      try {
        const updated=commit(tempId,final);
        if(updated && !saved) {
          saved=true;
          clearInterval(timer);
          if(!final && !resyncTimer) {
            resyncTimer=setInterval(()=>capture(false),500);
            resyncTimer.unref?.();
          }
          log('INFO','隔离登录已核对并保存 profile='+id);
        } else if(updated && saved) {
          log('INFO','隔离登录凭据已在退出前同步更新 profile='+id);
        }
      } catch(e) {
        if(saved) {
          if(final) preserve=true;
          log('WARN','隔离登录保存后同步刷新失败 profile='+id+' '+(e.code||e.message));
          return;
        }
        if(!final && isTransientLoginError(e)) {
          if(!loggedTransient) {
            loggedTransient=true;
            log('WARN','隔离登录保存暂忙，将自动重试 profile='+id+' '+(e.code||''));
          }
          return;
        }
        failure=e;
        clearInterval(timer);
        if(resyncTimer) { clearInterval(resyncTimer); resyncTimer=null; }
        if(!warnedFailure && e.code==='CB_LOGIN_UID_MISMATCH') {
          warnedFailure=true;
          feedback('\n[CB Switch] '+e.message+'。请切换浏览器账号后重试，或关闭此窗口。\n');
        }
      }
    }
    const child=cp.spawn(process.execPath,[entry],{
      env:isolated,cwd:dir,stdio:'inherit'
    });
    // Keep polling alive on Ctrl+C so the parent doesn't abandon .login-* before the CLI exits.
    const onSigint=()=>{
      const now=Date.now();
      capture(false);
      if(now-lastSigintAt<1500) {
        try { child.kill(); } catch {}
      }
      lastSigintAt=now;
    };
    const onTerminate=()=>{
      capture(false);
      try { child.kill(); } catch {}
    };
    const onClose=()=>capture(false);
    process.on('SIGINT',onSigint);
    process.once('SIGTERM',onTerminate);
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
      if(resyncTimer) { clearInterval(resyncTimer); resyncTimer=null; }
      process.off('SIGINT',onSigint);
      process.off('SIGTERM',onTerminate);
      if(process.platform==='win32') process.off('SIGHUP',onClose);
    }
    capture(true);
    if(failure) throw failure;
    if(!saved && code!==0) throw Error('登录程序异常退出，未更新账号');
    return saved;
  } catch(e) {
    // Keep the only copy after I/O or lock failures. Never import orphan files automatically.
    preserve = !['CB_LOGIN_INVALID','CB_LOGIN_UID_MISMATCH','CB_LOGIN_CONFLICT'].includes(e.code);
    log('WARN','隔离登录未完成 profile='+id);
    throw e;
  } finally {
    release();
    if(dir && preserve && containsLogin(dir)) {
      log('WARN','登录未写入，已保留临时目录 '+path.basename(dir));
    } else if(dir) {
      try { fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:50}); }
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
module.exports={managedBin,sessions,loginIsolated,entryStatus,cleanupStaleLoginDirs};
