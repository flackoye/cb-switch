'use strict';

// Each terminal cell holds two independent pixels, one above the other.
const ribbon = [
  '      aaaa    ',
  '     aaaaaaaa ',
  '    aaaaaaaaaa',
  '   aaaaaaaaaa ',
  '  aaaaa   aaa ',
  ' aaaaa     ss ',
  'aaaaa     bbbb',
  'aaaa     bbbbb',
  'saa     bbbbb ',
  '  s    bbbbb  ',
  '  bbbbbbbbb   ',
  ' bbbbbbbbb    ',
  '  bbbbbbb     ',
  '     bbb      ',
];
const letters = {
  C: [14,17,16,16,16,17,14], B: [30,17,17,30,17,17,30],
  S: [15,16,16,14,1,1,30], W: [17,17,17,21,21,21,10],
  I: [14,4,4,4,4,4,14], T: [31,4,4,4,4,4,4], H: [17,17,17,31,17,17,17],
};
const duration = 1800;
const mix = (a,b,t) => a.map((n,i) => Math.round(n + (b[i]-n)*t));
const clamp = n => Math.max(0, Math.min(1,n));
const ice = [230,255,255];

function frame(progress, shimmer) {
  const pixels = Array.from({length:14}, () => Array(70).fill(null));
  const sweep = progress * 92 - 12;
  function light(x,y,rgb) {
    if (shimmer) {
      const t=shimmer.phase;
      const offset=x+0.46*y-(t*32-5);
      const glow=shimmer.strength*Math.sin(Math.PI*t)**2*Math.exp(-offset*offset/14);
      pixels[y][x]=mix(rgb,ice,glow);
      return;
    }
    const distance = x + y*0.46 - sweep;
    const glare = Math.exp(-distance*distance / 8);
    const shade = Math.exp(-((distance+5)**2) / 14);
    const fade = clamp(0.18 + progress*4.5 - x*0.012);
    pixels[y][x] = mix(mix([26,36,78],rgb,fade*(1-0.34*shade)),ice,glare*0.97);
  }
  ribbon.forEach((line,y) => [...line].forEach((part,x) => {
    if (part === ' ') return;
    const color = part === 's' ? [32,47,163] : part === 'a'
      ? mix([64,223,237],[0,102,251],clamp((x+2*y-5)/14))
      : mix([35,78,242],[143,112,255],clamp((x+y-11)/10));
    light(x+3,y,color);
  }));
  if (shimmer) return pixels;
  [...'CBSWITCH'].forEach((letter,k) => {
    const left = 21 + k*6 + (k >= 2 ? 3 : 0) - (k >= 4 ? 1 : 0) - (k >= 5 ? 1 : 0);
    letters[letter].forEach((mask,y) => {
      for (let x=0;x<5;x++) {
        if (!(mask & (16 >> x))) continue;
        const color = k<2 ? mix([86,223,255],[85,134,255],y/6)
          : mix([205,223,255],[155,149,246],(x+left-32+y)/44);
        light(left+x,3+y,color);
      }
    });
  });

  // Deterministic arcs converge on the ribbon. A few sparks follow the highlight.
  for (let i=0;i<46;i++) {
    const t = clamp((progress - (i%7)*0.029)*1.65);
    if (t === 1) continue;
    const angle = i*2.4 + t*1.1;
    const radius = 4 + (1-t)*(5+i%9);
    const x = Math.round(10 + Math.cos(angle)*radius);
    const y = Math.round(7 + Math.sin(angle)*radius*0.76);
    if (x>=0 && x<20 && y>=0 && y<14 && !pixels[y][x]) {
      pixels[y][x] = mix([49,69,165],i%2 ? [97,223,255] : [177,141,255],(1-t)*(0.45+i%4*0.18));
    }
  }
  for (let i=0;i<22;i++) {
    const x = 20 + (i*17)%50;
    const age = (sweep-x)/14;
    if (age<=0 || age>=1) continue;
    const y = i%2 ? 2-Math.floor(age*3) : 10+Math.floor(age*4);
    pixels[y][x] = mix([132,234,255],[65,66,146],age);
  }
  return pixels;
}

function artwork(progress, color, compact, shimmer) {
  const pixels = frame(progress, shimmer);
  const rows = [];
  for (let y=0;y<pixels.length;y+=2) {
    let row = '';
    for (let x=0;x<(compact ? 20 : pixels[y].length);x++) {
      const top = pixels[y][x], bottom = pixels[y+1][x];
      if (!top && !bottom) { row += ' '; continue; }
      if (!color) { row += top && bottom ? '█' : top ? '▀' : '▄'; continue; }
      const bg = top && bottom ? ';48;2;' + bottom.join(';') : '';
      row += '\x1b[38;2;' + (top || bottom).join(';') + bg + 'm' +
        (top ? '▀' : '▄') + '\x1b[0m';
    }
    rows.push(row);
  }
  return rows;
}

module.exports = { artwork, duration };
