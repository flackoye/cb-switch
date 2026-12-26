'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { withLock, atomicWriteJson } = require('./files.cjs');

function preferences(cfg) {
  const threshold = Number(process.env.CB_BALANCE_ALERT_THRESHOLD || cfg.threshold);
  return {
    threshold: Number.isFinite(threshold) && threshold > 0 ? threshold : 10,
    refreshMinutes: Number.isInteger(cfg.refreshMinutes) && cfg.refreshMinutes >= 1 && cfg.refreshMinutes <= 1440 ? cfg.refreshMinutes : 5,
    notifications: cfg.notifications !== false,
    theme: ['light','dark'].includes(cfg.theme) ? cfg.theme : 'system',
    signinMode: ['auto','read'].includes(cfg.signinMode) ? cfg.signinMode : 'off'
  };
}

function changeSetting(file, log, key, value) {
  return withLock(file, log, () => {
    const cfg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')) : {};
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw Error('配置格式无效');
    if (key === 'signinMode' && value === 'auto') {
      const dir = process.env.CB_AUTO_SIGNIN_DIR || cfg.autoSigninDir;
      if (!dir || !path.isAbsolute(dir) || !fs.existsSync(path.join(dir,'signin.py')))
        throw Error('请先通过安装程序配置自动签到组件');
    }
    const valid = preferences({[key]:value});
    if (!Object.hasOwn(valid,key) || valid[key] !== value) throw Error('设置值无效或被环境变量覆盖');
    cfg[key] = value;
    atomicWriteJson(file,cfg);
  });
}

async function settingsMenu(ask, cfg, file, log) {
  const current = preferences(cfg);
  const choices = [
    ['theme','托盘主题','system / light / dark'],
    ['refreshMinutes','打开托盘自动刷新间隔','1–1440 分钟'],
    ['threshold','低余额阈值','大于 0 的积分数'],
    ['notifications','本地通知','on / off'],
    ['signinMode','签到联动','off 关闭 / read 只读 / auto 已安装联动']
  ];
  console.log('\nCB Switch · 偏好设置');
  choices.forEach(([key,label],i) => console.log((i+1)+'. '+label+'   '+current[key]));
  const option = choices[Number(await ask('选择编号（回车返回）> '))-1];
  if (!option) return false;
  const [key,label,hint] = option;
  const answer = ((await ask(label+'（'+hint+'，回车取消）> ')) || '').toLowerCase();
  if (!answer) return false;
  let value = answer;
  if (key === 'threshold' || key === 'refreshMinutes') value = Number(answer);
  if (key === 'notifications') value = answer === 'on' ? true : answer === 'off' ? false : null;
  if (key === 'signinMode' && value === 'auto' &&
      !/^y$/i.test(await ask('启用凭据快照同步与在线查询？不会新建计划任务 [y/N] '))) return false;
  changeSetting(file,log,key,value);
  console.log('已保存 · '+label);
  return true;
}

module.exports = { preferences, settingsMenu, changeSetting };
