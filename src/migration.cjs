'use strict';
// Kept dependency-free so Setup can run this same probe before copying any files.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const AUTH_RELATIVE = ['AppData','Local','CodeBuddyExtension','Data','Public','auth','Tencent-Cloud.coding-copilot.info'];
const TOKEN_KEYS = ['CODEBUDDY_AUTH_TOKEN','CODEBUDDY_API_KEY','WORKBUDDY_AUTH_TOKEN','WORKBUDDY_API_KEY'];

function stat(file) {
  try { return fs.lstatSync(file); }
  catch (e) { if (e.code !== 'ENOENT') throw Error('无法检查原目录权限，请先检查文件是否可读。'); }
}
function same(a,b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}
function localHome(home) {
  if (!home || !path.isAbsolute(home)) throw Error('无法确认 Windows 用户目录。');
  return path.resolve(home);
}
function plan(root,auto,route) {
  const home = localHome(process.env.USERPROFILE);
  const authFile = path.join(home,...AUTH_RELATIVE);
  const issues = [];
  const env = process.env;
  const dirs = [path.join(home,'.codebuddy'),path.join(home,'.workbuddy')];
  const custom = ['CODEBUDDY_CONFIG_DIR','WORKBUDDY_CONFIG_DIR'].filter(k=>env[k]);
  for (const key of custom) {
    if (!path.isAbsolute(env[key])) throw Error(key+' 为相对路径，无法确定原配置位置。请先改为绝对路径。');
    dirs.push(env[key]);
  }
  if (same(home,root)) throw Error('安装位置不能是 Windows 用户目录本身，请选择独立子目录。');
  const tokens = TOKEN_KEYS.some(k=>env[k]);
  const auth = stat(authFile);
  const loggedOut = !!stat(authFile+'.logged-out');
  let found = !!(auth || loggedOut || custom.length || tokens);
  const inside = (target,parent) => {
    const rel = path.relative(parent,target);
    return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+path.sep));
  };
  for (const dir of [...dirs,path.dirname(authFile)]) {
    if (inside(root,dir) || inside(dir,root))
      throw Error('安装目录与原配置或登录目录重叠，请更换安装位置。');
  }
  for (const dir of dirs) {
    const item = stat(dir);
    if (!item) continue;
    const target = fs.realpathSync(dir);
    if (inside(root,target) || inside(target,root)) throw Error('原配置链接指向安装目录，请更换安装位置。');
    if (!fs.statSync(dir).isDirectory()) throw Error('原配置目录不可用，请先检查目录或链接。');
    if (item.isSymbolicLink()) issues.push('原配置目录使用链接，将继续使用其目标。移动或删除目标会影响原账号。');
    if (item.isSymbolicLink() || fs.readdirSync(dir).length) found = true;
  }
  if (env.LOCALAPPDATA) {
    const alternate = path.join(env.LOCALAPPDATA,...AUTH_RELATIVE.slice(2));
    if (stat(alternate) && (!auth || !same(fs.realpathSync(alternate),fs.realpathSync(authFile))))
      throw Error('发现重定向的登录目录，无法唯一确定账号。请先核对 LOCALAPPDATA 和用户目录。');
  }
  if (stat(path.join(root,'default')) || stat(path.join(root,'native')))
    throw Error('目标目录存在未登记的账号文件夹，请恢复 profiles.json 或更换空目录，避免混用。');
  const profile = found ? {id:'native',name:'本机'} : {id:'default',name:'default'};
  if (auth) {
    if (!auth.isFile() || auth.nlink !== 1) throw Error('原登录文件是链接或特殊文件，请先核对来源。');
    let data;
    try { data = JSON.parse(fs.readFileSync(authFile,'utf8')); }
    catch { throw Error('原登录文件无法读取或格式损坏。请先用官方 CLI 修复，原文件不会被覆盖。'); }
    const uid=data?.account?.uid;
    if (typeof uid !== 'string' || !uid.trim()) throw Error('无法确认原账号身份，请先检查官方 CLI 登录。');
    profile.boundUid=uid;
    const a=data.auth || {};
    if (!a.accessToken || [a.expiresAt,a.refreshExpiresAt].some(t=>Number(t)>0 && Number(t)<=Date.now()))
      issues.push('原登录凭据缺失或已过期，可能仍需在官方 CLI 登录。');
    issues.push('首个账号沿用原登录。切换官方登录、退出或修复该账号会影响双方，身份改变时会阻止误用。');
  } else profile.firstLoginPending=true;
  if (loggedOut) issues.push('原账号有退出标记，无法恢复已退出的会话，需要重新登录。');
  if (custom.length) issues.push('原配置依赖 '+custom.join('、')+'。仅在当前终端设置的变量不会自动传给其他终端或托盘。');
  if (tokens) issues.push('检测到环境变量凭据。仅原环境沿用，其他账号不继承。仅用 API Key 时无法核实账号或查询积分。');
  if (auth && auto) issues.push('开启自动签到会在本机保存登录快照并定时联网。取消后可返回取消勾选自动签到。');
  const existingCLI = route && (env.PATH||'').split(path.delimiter).some(dir =>
    path.isAbsolute(dir) && ['codebuddy.cmd','codebuddy.exe','codebuddy.ps1'].some(file =>
      fs.existsSync(path.join(dir,file))));
  if (existingCLI) issues.push('将尝试让 codebuddy 优先经过 CB Switch。切号影响新会话，固定路径和已有会话不变。');
  const db={active:profile.id,profiles:[profile]};
  if (found) db.originalHome=home;
  const message=[...new Set(issues)].join('\r\n\r\n');
  const key=crypto.createHash('sha256').update(JSON.stringify([path.resolve(root).toLowerCase(),db,message,custom.map(k=>env[k])])).digest('hex');
  return {db,message,key};
}
function init(root,auto,route,approval) {
  const {db,message,key}=plan(root,auto,route);
  if ((message || approval) && approval!==key) throw Error('原环境或安装选项发生变化，请重新运行安装检查。');
  if (!db.originalHome) fs.mkdirSync(path.join(root,'default','.codebuddy'),{recursive:true});
  const dest=path.join(root,'profiles.json');
  const tmp=dest+'.'+crypto.randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(db,null,2),{flag:'wx'});
  try { fs.linkSync(tmp,dest); } finally { fs.unlinkSync(tmp); }
}
module.exports={AUTH_RELATIVE,TOKEN_KEYS,plan,init,localHome,same};
if (require.main===module) {
  const [action,root,auto,route,arg]=process.argv.slice(2);
  try {
    if (action==='init') init(root,auto==='1',route==='1',arg);
    else {
      const {message,key}=plan(root,auto==='1',route==='1');
      if (action==='wizard') {
        fs.writeFileSync(arg,key+message,'utf8');
      } else process.stdout.write(JSON.stringify({message,key}));
    }
  } catch(e) {
    const reason=e.code?'原环境读取或初始化失败，请检查文件权限和路径。':e.message;
    if (action==='wizard') fs.writeFileSync(arg,reason,'utf8');
    else console.error(reason);
    process.exitCode=1;
  }
}
