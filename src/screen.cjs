'use strict';
const readline = require('node:readline');

const clean = text => String(text ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ');
function width(c) {
  if (/\p{Mark}/u.test(c)) return 0;
  return /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\u{1f300}-\u{1faff}\u{20000}-\u{3ffff}]/u.test(c) ? 2 : 1;
}
function fit(value, size, pad = true) {
  let result = '', used = 0;
  for (const c of clean(value)) {
    if (used + width(c) > size) {
      const chars = [...result];
      while (used >= size && chars.length) used -= width(chars.pop());
      result = size ? chars.join('') + '…' : '';
      used++;
      break;
    }
    result += c;
    used += width(c);
  }
  return result + (pad ? ' '.repeat(Math.max(0,size-used)) : '');
}

const palette = {
  mint:'44;199;167', green:'103;207;143', amber:'255;191;80', red:'255;119;116',
  muted:'143;155;175', line:'64;132;129', ink:'19;38;43'
};

const { artwork, duration } = require('./cb_motion.cjs');
const wide = (columns,rows) => columns>=73 && rows>=24;
const staticArt = [false,true].map(compact=>({
  mono:artwork(1,false,compact), rgb:artwork(1,true,compact)
}));

function render(view, columns, rows, color, progress=1) {
  const {snapshot:s, preview, tabs, tab, title, items, index, hint, notice, input} = view;
  const w = Math.min(98,Math.max(1,columns-1));
  const full = w >= 60 && rows >= 23;
  const lines = [];
  const paint = (k,t) => color && palette[k] ? '\x1b[38;2;'+palette[k]+'m'+t+'\x1b[0m' : t;
  const line = (k,t) => lines.push(paint(k,fit(t,w,false)));
  const border = (a,b) => line('line', a+'─'.repeat(Math.max(0,w-2))+b);
  const brand = 'CB Switch  v'+require('./update.cjs').version + (preview ? '  ·  离线体验' : '');
  const summary = '积分  '+(s.total ?? '—')+'    '+({auto:'自动签到',read:'签到只读',off:'签到关闭'}[s.signinMode] || '签到')+'  '+(s.linked ? s.signed+'/'+s.linked : '—')+
    (s.fromCache && s.counted ? '    本地缓存' : '');
  if (full) {
    const compact = !wide(columns,rows);
    const art = progress<1 && color && !compact ? artwork(progress,true,false)
      : staticArt[Number(compact)][color?'rgb':'mono'];
    const current = '默认  '+(s.profiles.find(x=>x.active)?.name || '—')+'    ·    '+s.profiles.length+' 个账号';
    border('╭','╮');
    if (compact) {
      const info = [null,['mint',brand],null,['amber',summary],null,['muted',current]];
      art.forEach((row,i)=>{
        const [tone,text]=info[i] || [];
        lines.push(paint('line','│')+row+paint('line','│  ')+paint(tone,fit(text,w-25))+paint('line','│'));
      });
    } else {
      const left = Math.floor((w-72)/2);
      const edge = paint('line','│');
      for (const row of art) lines.push(edge+' '.repeat(left)+row+' '.repeat(w-72-left)+edge);
    }
    border('╰','╯');
    if (!compact) {
      line('mint','  '+brand+'    '+current);
      line('amber','  '+summary);
    }
  } else if (rows >= 12) {
    line('mint',brand);
    line('amber',summary);
  }
  if (tabs) {
    if (w < tabs.length*10-2) line('mint',tabs[tab]+'  ·  Tab 切换');
    else lines.push(tabs.map((t,i)=>i!==tab ? paint('muted','  '+t+'  ') :
      color ? '\x1b[48;2;44;199;167m'+paint('ink','  '+t+'  ') : '[ '+t+' ]').join('  '));
  } else line('mint',' › '+title);
  if (rows >= 15) lines.push('');
  const widths = view.widths?.(w);
  function cells(values, tones, active) {
    let left = Math.max(0,w-4);
    const parts = [];
    for (let i=0; i<values.length && left>0; i++) {
      const size = Math.min(left,widths?.[i] ?? left);
      const tone = i===0 && active ? 'mint' : tones?.[i];
      parts.push(paint(tone,fit(values[i],size)));
      left -= size;
    }
    return parts.join('');
  }
  if (view.head && rows >= 14) lines.push('    '+cells(view.head,view.head.map(()=> 'muted')));
  const detail = items[index] || {};
  const boxed = rows>=15 && (!full || rows>=28);
  const room = Math.max(1,rows-lines.length-(boxed ? 6 : 3));
  const start = Math.max(0,Math.min(index-Math.floor(room/2),items.length-room));
  items.slice(start,start+room).forEach((item,i)=>{
    const selected = i+start===index;
    lines.push((selected ? paint('mint','  ❯ ') : '    ')+cells(item.cells,item.tones,selected));
  });
  if (input !== undefined) line('mint','  ❯ '+input+'▏');
  if (boxed) {
    lines.push('');
    border('╭','╮');
  }
  const info = notice || detail.detail || (input !== undefined ? view.help : '');
  if (boxed && w>6) {
    lines.push(paint('line','│ ')+paint(notice ? 'amber' : 'muted',fit(info,w-4))+paint('line',' │'));
    border('╰','╯');
    lines.push('');
  } else line(notice?'amber':'muted',info);
  if (hint) line('mint',w<46 ? hint.replaceAll('    ',' ') : hint);
  return lines.slice(0,rows).join('\r\n');
}

// Own the alternate buffer only while CB Switch is reading keys.
function screen(input, output) {
  const queue=[];
  let current, pending, active=false, started=false, timer, idle, progress=1;
  const enabled=()=>active && output.isTTY && wide(output.columns,output.rows) &&
    process.env.NO_COLOR===undefined && !['off','static'].includes(process.env.CB_MOTION);
  function finishMotion() {
    clearInterval(timer);
    clearTimeout(idle);
    timer=idle=undefined;
    progress=1;
  }
  function scheduleIdle() {
    clearTimeout(idle);
    if (enabled() && current?.input===undefined && !timer) {
      idle=setTimeout(()=>play('idle'),10000);
    }
  }
  function play(kind) {
    finishMotion();
    if (!enabled()) return;
    const intro=kind==='intro';
    const length=intro?duration:kind==='idle'?1300:900;
    const strength=kind==='idle'?0.36:0.68;
    const start=performance.now();
    if (intro) progress=0;
    timer=setInterval(()=>{
      if (!enabled()) { finishMotion(); return; }
      const t=Math.min(1,(performance.now()-start)/length);
      if (intro) progress=t;
      // Only redraw the logo cells. Leave the menu and current selection alone.
      const rows=t===1 ? staticArt[Number(!intro)].rgb :
        intro ? artwork(t,true,false) : artwork(1,true,true,{phase:t,strength});
      const col=2+Math.floor((Math.min(98,output.columns-1)-72)/2);
      output.write(rows.map((row,y)=>'\x1b['+(y+2)+';'+col+'H'+row).join(''));
      if (t===1) { finishMotion(); scheduleIdle(); }
    },40);
  }
  const draw = () => {
    if (current && active) output.write('\x1b[H'+render(current,output.columns || 80,output.rows || 24,
      process.env.NO_COLOR === undefined,progress).replaceAll('\r\n','\x1b[K\r\n')+'\x1b[J');
  };
  function resize() {
    finishMotion();
    draw();
    scheduleIdle();
  }
  function key(text,k) {
    if (!k) return;
    finishMotion();
    if (pending) {
      const done = pending;
      pending = null;
      done({...k,text});
    } else if (queue.length < 4096) queue.push({...k,text});
  }
  function open() {
    input.setRawMode(true);
    active = true;
    input.on('keypress',key);
    output.on('resize',resize);
    input.resume();
    output.write('\x1b[?1049h\x1b[?25l');
  }
  function close() {
    if (!active) return;
    finishMotion();
    active = false;
    queue.length=0;
    input.off('keypress',key);
    output.off('resize',resize);
    input.pause();
    input.setRawMode(false);
    output.write('\x1b[0m\x1b[?25h\x1b[?1049l');
  }
  readline.emitKeypressEvents(input);
  return {
    open,close,
    show(view) {
      const switched=current && current.snapshot.active!==view.snapshot.active;
      const refreshed=current?.title==='刷新余额' && view.snapshot!==current.snapshot && !view.snapshot.error;
      current=view;
      if (!started || switched) play('intro');
      else if (refreshed) play('refresh');
      started=true;
      draw();
      scheduleIdle();
    },
    read() { return queue.shift() || new Promise(resolve=>{ pending=resolve; }); }
  };
}
module.exports = { screen, render, fit };
