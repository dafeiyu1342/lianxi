// client.js
// 浏览器半边 —— 注册两个平级、独立的右侧 Sidebar 入口：
//
//   侧边栏
//   ├── 【鲢汐 · 状态】   实时可视化（只读）
//   └── 【鲢汐 · 设置】   配置管理（写配置）
//
// 两个入口平级，不是「设置页里嵌套可视化」——这是面板规格 §0 的明确要求。
// 脑图不做。
//
// 数据通路：同源 fetch → Host 的 /api/lianxi/* 路由 → 引擎的 brain.status()
//           与 saveConfig(patch)。面板不碰 sqlite，不碰配置文件。
//
// 这个包不构建、不打包，所以：
//   - 组件用 React.createElement，不写 JSX（没人编译）
//   - 样式是字符串，运行时挂 <style>，不用 CSS module 工具链
//   - 依赖只有 react（宿主提供，不要自己装）

window.__ModuleLoader__.load({
  id: '@local/lianxi-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // React hooks 从 React 里取；宿主不把 react 当独立模块发。
    const { useCallback, useEffect, useState, useRef } = React

    // ---- 文案 ----
    // 命名空间 key 集以 zh 为准，en 是必备的第二语言。
    const NS = 'lianxiPanel'

    // ---- 脸：基于虚穹枢 xuqiongshu-src/public/face.js（MIT）的像素灯屏 ----
    // 输入是真实状态（情绪 13 维 + 心境 + 精力/困意 + 递质 + 睡着/说话/想事/打字），
    // 正脸平视半身（参照开屏动画形象）：女仆荷叶边发箍、斜刘海、双侧蝴蝶结与鲸鱼鳍耳、
    // 飘逸长发、纤细脖颈、白褶立领与蓝宝石领结、露肩荷叶边背带、百褶衬衣与泡泡袖、身后鲸尾，与五官共用灯阵。
    // 注意：它读 CSS 变量 --face-*（背景/四档灯色/点缀色），面板的样式里要定义。
const R = 2; // 每个“格”拆成 R×R 个灯
const FACE_W = 54 * R, FACE_H = 44 * R, CELL = 8;
const FACE_OX = -3, FACE_OY = -5;
const FACE_X = FACE_OX + FACE_W / (2 * R), MOUTH_Y = 21.5;
const EYE_OFFSET = 6, EYE_Y = 14;

const OFF = 0, DIM = 1, MID = 2, ON = 3;

function createFace(canvas, wordEl, whyEl) {
  // 灯屏的大小可以变（通话时铺满整个屏幕）：多出来的灯匀在脸的四周，脸始终在正中
  let W = FACE_W, H = FACE_H, OX = FACE_OX, OY = FACE_OY;
  canvas.width = W * CELL;
  canvas.height = H * CELL;
  const g = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  // 现在的数据（真实的）
  const data = { emo: {}, mood: 0, energy: 1, sleepy: 0, chem: { da: 0.5, ne: 0.5, ach: 0.5, ht: 0.5 }, asleep: false, talking: false, busy: '', listening: false };
  // 画面参数：往目标慢慢靠
  const cur = { open: 1, wide: 0, brow: 0, browY: 0, browTilt: 0, smile: 0, mouthO: 0, side: 0, blush: 0, tear: 0, sweat: 0, lookX: 0, lookY: 0, joy: 0, shade: 0, anger: 0 };
  let blinkUntil = 0, nextBlink = performance.now() + 2500;
  let wanderX = 0, wanderY = 0, nextWander = 0;
  let flash = null; // { color, until }
  let plain = false; // 通话时铺满全屏：不闪边框、不故障、四角不压暗（只留扫描线）
  // 待机小动作
  let idle = null; // { kind, start, until }
  let touch = null; // 独立于待机和状态推送，连点只替换当前动作
  let scene = 'idle';
  let nextIdle = performance.now() + 4000;
  let tilt = 0, bob = 0; // 歪头（剪切）、呼吸起伏（格）
  let colors = null; let colorsAt = 0;

  const e = (k) => data.emo[k] || 0;
  const clamp = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));

  function target(now) {
    const joy = clamp(e('喜') + e('自豪') * 0.8 + e('感激') * 0.7, 0, 1);
    const sad = clamp(e('悲') + e('忧') * 0.8 + e('孤单') * 0.7 + e('内疚') * 0.6, 0, 1);
    const anger = e('怒'), fear = e('恐'), surprise = e('惊'), think = e('思'), bored = e('无聊'), shame = e('羞愧');
    const ne = data.chem.ne ?? 0.5;
    const t = {};
    t.wide = clamp(surprise * 1.2 + fear * 0.9 + Math.max(0, ne - 0.5) * 1.4, 0, 1);
    // 眼皮：困、没精神、无聊 → 耷下来；吃惊、害怕 → 睁大；生气 → 眯一点
    t.open = data.asleep ? 0 : clamp(1 - data.sleepy * 0.55 - Math.max(0, 0.4 - data.energy) * 0.8 - bored * 0.45 - anger * 0.25 + t.wide * 0.3, 0.2, 1);
    // 高兴到一定程度，眼睛弯成 ^^
    t.joy = data.asleep ? 0 : clamp((joy - 0.45) * 2.2, 0, 1);
    // 眉：难过、害怕、羞愧 → 里头挑起（正）；生气 → 里头压下（负）；想事 → 一边挑起
    t.brow = clamp(sad + fear * 0.8 + shame * 0.7 - anger * 1.5);
    t.browY = clamp(surprise + fear * 0.4, 0, 1);
    t.browTilt = clamp(think * 1.4, 0, 1);
    t.anger = clamp(anger * 1.3, 0, 1);
    // 嘴：心境打底，情绪往两边拉；想事、自豪时嘴歪向一边
    t.smile = clamp(data.mood * 0.8 + joy * 0.9 - sad * 0.9 - anger * 0.5 - bored * 0.25);
    t.mouthO = data.talking ? 0 : clamp(surprise * 1.1 + fear * 0.45, 0, 1);
    t.side = clamp(think * 1.2 + e('自豪') * 0.8 + bored * 0.6, 0, 1);
    t.blush = clamp(shame * 1.2 + e('感激') * 0.6 + e('自豪') * 0.3, 0, 1);
    t.tear = data.asleep ? 0 : Math.max(0, e('悲') - 0.35) * 1.6;
    // 冷汗：害怕、发愁得厉害时额角一滴
    t.sweat = data.asleep ? 0 : clamp((fear + e('忧') * 0.7 - 0.45) * 2, 0, 1);
    // 阴影：难过、孤单、困的时候眼下发暗
    t.shade = clamp(sad * 0.9 + data.sleepy * 0.6 + e('孤单') * 0.5, 0, 1);
    // 看哪：你在打字 → 往下看你写；它在想事 → 往上看；孤单、内疚 → 往下；不然偶尔瞟一下
    if (!reduce.matches && now > nextWander) {
      nextWander = now + 1800 + Math.random() * 3200;
      const big = Math.random() < 0.35;
      wanderX = big ? (Math.random() < 0.5 ? -1 : 1) : 0;
      wanderY = big && Math.random() < 0.3 ? -1 : 0;
    }
    // 待机小动作：能做的时候隔几秒挑一个；一有事（说话、想事、听你说、睡着）马上停
    if (touch && now >= touch.until) { touch = null; describe(); }
    const free = !touch && !data.asleep && !data.talking && !data.busy && !data.listening && !reduce.matches;
    if (!free) idle = null;
    else if (idle && now > idle.until) { idle = null; nextIdle = now + 4500 + Math.random() * 6500; }
    else if (!idle && now > nextIdle) idle = pickIdle(now, { bored, joy, sad, anger, fear });
    if (data.asleep) { t.lookX = 0; t.lookY = 0; }
    else if (data.listening) { t.lookX = -0.6; t.lookY = 1; }
    else if (data.busy) { t.lookX = 1; t.lookY = -1; }
    else if (data.talking) { t.lookX = 0; t.lookY = 0; }
    else if (e('孤单') > 0.4 || e('内疚') > 0.4 || shame > 0.5) { t.lookX = -0.7; t.lookY = 1; }
    else if (bored > 0.4) { t.lookX = 1; t.lookY = 0; }
    else { t.lookX = reduce.matches ? 0 : wanderX; t.lookY = (reduce.matches ? 0 : wanderY) + (think > 0.4 ? -1 : 0); }
    tilt = 0;
    if (idle) {
      const ph = (now - idle.start) / (idle.until - idle.start); // 0 → 1
      const env = Math.sin(Math.PI * Math.min(1, Math.max(0, ph))); // 进、停、出
      switch (idle.kind) {
        case 'scan': // 东张西望：先看一边，再慢慢扫到另一边
          t.lookX = Math.cos(ph * Math.PI * 2) * -idle.dir; t.lookY = ph > 0.4 && ph < 0.6 ? -0.4 : 0; break;
        case 'tilt': // 歪头，眼睛跟着往那边瞟一下，眉毛挑一点
          tilt = idle.dir * 0.09 * env; t.lookX = idle.dir * 0.6; t.browY = Math.max(t.browY, 0.35 * env); break;
        case 'curious': // 好奇：往上看、一边眉挑起，旁边冒个问号
          t.lookX = idle.dir * 0.5; t.lookY = -1; t.browTilt = Math.max(t.browTilt, env); tilt = -idle.dir * 0.05 * env; break;
        case 'glance': // 看你一眼，嘴角松一点
          t.lookX = 0; t.lookY = 0.2; t.smile = Math.max(t.smile, t.smile + 0.35 * env); break;
        case 'happy': // 心情好：眯眼笑一下
          t.joy = Math.max(t.joy, env > 0.35 ? 1 : 0); t.smile = Math.max(t.smile, 0.6 * env); break;
        case 'hum': // 哼歌：嘴撅成小 o，头一点一点，冒音符
          t.mouthO = 0.45; t.lookY = -0.4; t.side = 0.2; tilt = Math.sin(ph * Math.PI * 6) * 0.04; break;
        case 'sigh': // 叹气：眼皮耷一点、瞟向一边，呼出一小团气
          t.open = Math.min(t.open, 0.55); t.lookX = idle.dir; t.lookY = 0.5; t.smile = Math.min(t.smile, -0.15); break;
        case 'yawn': // 打哈欠：眯眼、嘴张大，眼角挤出一点泪
          t.open = Math.min(t.open, env > 0.3 ? 0.08 : 1 - env); t.mouthO = env > 0.25 ? 1 : 0; t.lookY = -0.5; break;
      }
    }
    bob = reduce.matches || data.asleep ? 0 : Math.sin(now / 1700) * 0.5; // 呼吸：上下一格细灯
    if (scene === 'listen') t.browY = Math.max(t.browY, 0.35);
    if (scene === 'think') t.browTilt = Math.max(t.browTilt, 0.75);
    if (scene === 'rest' || scene === 'drowsy') t.open *= 0.7;
    if (scene === 'eager' && !reduce.matches) bob -= Math.abs(Math.sin(now / 380)) * 0.65;
    if (touch) {
      const p = touchProgress(now);
      const wave = Math.sin(Math.PI * p);
      t.lookX = 0; t.lookY = 0; t.side = 0;
      if (touch.kind === 'pat') {
        tilt = 0.055 * Math.sin(p * Math.PI * 3); bob += wave;
        t.joy = 1; t.smile = 0.85; t.blush = 1; t.mouthO = 0;
      } else if (touch.kind === 'poke') {
        tilt = -touch.side * 0.08 * wave; t.lookX = touch.side;
        t.joy = 0; t.wide = 1; t.mouthO = 0.95; t.browY = 1;
      } else {
        t.lookY = 1; t.mouthO = p < 0.55 ? 1 : 0; t.smile = 0.8;
        if (p > 0.55) bob += 0.5 * Math.sin(p * 12 * Math.PI);
        t.joy = p > 0.5 ? 1 : 0; t.blush = 0.65;
      }
    }
    return t;
  }

  function touchProgress(now) {
    return reduce.matches ? 0.4 : clamp((now - touch.start) / (touch.until - touch.start), 0, 1);
  }

  // 挑一个待机小动作。能挑哪些看真实状态
  function pickIdle(now, { bored, joy, sad, anger, fear }) {
    const calm = anger < 0.3 && fear < 0.3;
    const good = data.mood > 0.15 && sad < 0.3 && calm;
    const opts = [
      ['scan', 3, 2600], ['tilt', 3, 2200], ['blink2', 2, 600], ['curious', 2, 2600], ['glance', 2, 1800],
      ['happy', good ? 2 : 0, 1600], ['hum', good ? 2 : 0, 3600],
      ['sigh', bored > 0.3 || sad > 0.4 ? 3 : 0, 2400],
      ['yawn', data.sleepy > 0.45 ? 3 : 0, 2600],
    ].filter((o) => o[1] > 0 && (!idle || o[0] !== idle.kind));
    let r = Math.random() * opts.reduce((n, o) => n + o[1], 0);
    const [kind, , dur] = opts.find((o) => (r -= o[1]) < 0) || opts[0];
    if (kind === 'blink2') { blinkUntil = now + 110; nextBlink = now + 260; } // 眨两下：现在一下，紧跟着再一下
    return { kind, start: now, until: now + dur, dir: Math.random() < 0.5 ? -1 : 1 };
  }

  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => cs.getPropertyValue(n).trim() || d;
    colors = {
      bg: v('--face-bg', '#050505'),
      levels: [v('--face-off', '#141414'), v('--face-dim', '#3c3c3c'), v('--face-mid', '#8e8e8e'), v('--face-on', '#f2f2f2')],
      red: v('--face-hot', '#ff5c8a'), amber: v('--face-warn', '#ffc857'), pass: v('--face-ok', '#5cffa3'),
      sea: v('--face-sea', '#729eff'), deep: v('--face-deep', '#465a9a'), aqua: v('--face-aqua', '#63e5ee'),
      glint: '#ffffff',
    };
  }

  // "#rrggbb" / "#rgb" / "rgb(…)" → [r, g, b]；认不出就当灰
  const rgbCache = new Map();
  function rgb(color) {
    if (rgbCache.has(color)) return rgbCache.get(color);
    let out = [128, 128, 128];
    const s = String(color).trim();
    let m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) out = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    else if ((m = /^#([0-9a-f]{3})$/i.exec(s))) out = [...m[1]].map((h) => parseInt(h + h, 16));
    else if ((m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s))) out = [+m[1], +m[2], +m[3]];
    rgbCache.set(color, out);
    return out;
  }

  // 屏幕质感：扫描线（每三行一道暗线）和四角暗下去，画一次反复用；通话时只要扫描线
  let overlay = null, plainOverlay = null;
  function screenOverlay() {
    if (plain) {
      if (plainOverlay) return plainOverlay;
      plainOverlay = document.createElement('canvas');
      plainOverlay.width = canvas.width; plainOverlay.height = canvas.height;
      const p = plainOverlay.getContext('2d');
      p.fillStyle = 'rgba(0,0,0,.28)';
      for (let y = 0; y < plainOverlay.height; y += 3) p.fillRect(0, y, plainOverlay.width, 1);
      return plainOverlay;
    }
    if (overlay) return overlay;
    overlay = document.createElement('canvas');
    overlay.width = canvas.width; overlay.height = canvas.height;
    const o = overlay.getContext('2d');
    o.fillStyle = 'rgba(0,0,0,.28)';
    for (let y = 0; y < overlay.height; y += 3) o.fillRect(0, y, overlay.width, 1);
    const r = Math.hypot(overlay.width, overlay.height) / 2;
    const vg = o.createRadialGradient(overlay.width / 2, overlay.height / 2, r * 0.45, overlay.width / 2, overlay.height / 2, r);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,.55)');
    o.fillStyle = vg;
    o.fillRect(0, 0, overlay.width, overlay.height);
    return overlay;
  }

  // 画好就不变的东西各画一次：灭着的灯整屏（底），亮灯的整色层（拿来晕光）
  let base = null, baseKey = '';
  let glowLayer = null;
  const GAP = 2, S = CELL - GAP, O = GAP / 2;
  const STRIPE = S / 3;
  const GLOW = [0, 0.12, 0.3, 1]; // 各档晕光的浓淡
  // 一个灯 = 红绿蓝三根竖条，每根的亮度取这个颜色的那一分量；lit 时底下先垫一层淡淡的整色，条子提亮一点
  function subpixels(c, x, y, color, alpha, under = 0) {
    const [r, gg, b] = rgb(color).map((v) => Math.min(255, Math.round(v * (under ? 1.6 : 1))));
    const x0 = x * CELL + O, y0 = y * CELL + O;
    if (under) { c.globalAlpha = under; c.fillStyle = color; c.fillRect(x0, y0, S, S); }
    c.globalAlpha = alpha;
    c.fillStyle = 'rgb(' + r + ',0,0)'; c.fillRect(x0, y0, STRIPE - 0.5, S);
    c.fillStyle = 'rgb(0,' + gg + ',0)'; c.fillRect(x0 + STRIPE, y0, STRIPE - 0.5, S);
    c.fillStyle = 'rgb(0,0,' + b + ')'; c.fillRect(x0 + STRIPE * 2, y0, STRIPE - 0.5, S);
    c.globalAlpha = 1;
  }
  function offscreen() { const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height; return c; }
  function baseScreen() {
    const key = colors.bg + colors.levels[OFF];
    if (base && baseKey === key) return base;
    base = base || offscreen(); baseKey = key;
    const b = base.getContext('2d');
    b.globalCompositeOperation = 'source-over';
    b.fillStyle = colors.bg; b.fillRect(0, 0, base.width, base.height);
    b.globalCompositeOperation = 'lighter';
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) subpixels(b, x, y, colors.levels[OFF], 1);
    b.globalCompositeOperation = 'source-over';
    return base;
  }

  // 轮廓（头部、鲸鳍耳、长发、脖颈、领结胸针、露肩女仆上半身、身后鲸尾）与五官共用灯阵。
  // useTilt=false 用于脖颈、上半身与背景鲸尾，使头部歪头时身体稳住、只随呼吸轻柔起伏。
  function drawSilhouette(put, now) {
    const { sea, deep, aqua, glint, amber } = colors;
    const stroke = (color, points, useTilt = true) => {
      for (let i = 2; i < points.length; i += 2) {
        const x = points[i - 2], y = points[i - 1];
        const dx = points[i] - x, dy = points[i + 1] - y;
        const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * R));
        for (let k = 0; k <= n; k++) put(x + dx * k / n, y + dy * k / n, color, useTilt);
      }
    };
    const wave = reduce.matches ? 0 : Math.sin(now / (scene === 'eager' || cur.joy > 0.5 ? 190 : 730));
    const sway = reduce.matches ? 0 : Math.sin(now / 1100) * 0.7 + tilt * 9;
    const lift = (data.listening ? 1.2 : 0) + cur.joy * 0.9 - cur.shade * 0.8 + wave * 0.45;
    const tailSway = reduce.matches ? 0 : Math.sin(now / 1350) * 0.8;

    // 1. 身后右侧探出的鲸鱼尾鳍（呼应开屏动画右下角分叉带白浪花边的蓝色鲸尾）
    stroke(deep, [35, 38, 37, 34, 39, 30, 41 + tailSway * 0.5, 26], false);
    stroke(sea, [41 + tailSway * 0.5, 26, 39 + tailSway, 22, 37 + tailSway, 19, 39 + tailSway, 18, 42 + tailSway, 20, 44 + tailSway * 0.6, 24], false);
    stroke(sea, [44 + tailSway * 0.6, 24, 47 + tailSway, 20, 49.5 + tailSway, 19, 50 + tailSway, 22, 48 + tailSway * 0.7, 26, 44, 31, 40, 37], false);
    stroke(aqua, [37 + tailSway, 19, 39 + tailSway, 18, 41 + tailSway, 19.5, 43 + tailSway * 0.7, 22, 44 + tailSway * 0.6, 24, 46 + tailSway * 0.8, 21, 48 + tailSway, 19.5, 49.5 + tailSway, 19], false);
    stroke(deep, [41, 28, 40 + tailSway * 0.6, 23], false);
    stroke(deep, [43, 28, 46 + tailSway * 0.6, 23], false);

    // 2. 两侧对称的发箍、蝴蝶结、鲸鳍耳、长发、下颌、脖颈、白褶立领、领结、露肩、荷叶边背带、泡泡袖与胸口
    for (const side of [-1, 1]) {
      const edge = (color, points, useTilt = true) => stroke(color, points.map((v, i) => i % 2 ? v : FACE_X + side * v), useTilt);

      // 白色荷叶边女仆发箍（顶部波浪褶边 + 折痕）
      edge(ON, [0, -1.8, 1.5, -2.5, 3, -1.8, 4.5, -2.4, 6, -1.5, 7.5, -2.0, 9, -0.8, 10.5, -1.1, 11.8, 0.4, 13, 0.3, 14, 2.0, 14.8, 3.8, 14.8, 6.0]);
      edge(MID, [0, -0.3, 4, 0.1, 8, 1.3, 11, 3.2, 13.5, 6.0]);
      edge(MID, [3, -1.8, 2.8, -0.5]);
      edge(MID, [6, -1.5, 5.6, 0.0]);
      edge(MID, [9, -0.8, 8.4, 0.8]);
      edge(MID, [11.8, 0.4, 11.0, 2.0]);

      // 太阳穴旁的水蓝色蝴蝶结发饰（位于鳍耳根部上方）
      edge(aqua, [14.2, 6.5, 16.8, 5.2, 17.2, 7.2, 14.2, 7.2]);
      edge(aqua, [14.2, 7.2, 16.5, 9.0, 14.8, 9.5, 13.8, 7.5]);
      put(FACE_X + side * 14.2, 7.0, glint);

      // 横向舒展的鲸鱼鳍状耳（上沿深海蓝、下沿白色与亮青羽毛浪花边，随情绪与倾听微微扇动）
      const finY = 12.5 - lift * 0.9;
      edge(sea, [13.5, 8.5, 16.5, 9.2, 20.0, 10.5, 23.5, finY - 0.5, 24.8, finY]);
      edge(deep, [14.0, 9.5, 17.5, 10.5, 21.0, finY - 0.2]);
      edge(ON, [24.8, finY, 22.8, finY + 1.2, 21.2, finY + 0.6, 19.5, finY + 1.6, 17.8, finY + 0.9, 16.0, finY + 1.7, 14.2, finY + 0.8, 12.8, 13.0]);
      edge(aqua, [23.5, finY + 0.4, 20.2, finY + 0.8, 16.8, finY + 1.0, 13.5, 12.2]);

      // 头顶圆润发冠与贴着脸颊内扣的鬓发
      edge(deep, [0, -0.8, 5, 0.0, 9.5, 1.8, 12.8, 5.0, 13.8, 8.5]);
      edge(sea, [12.5, 8.5, 13.2, 12.5, 12.8, 16.5, 11.2, 20.0, 9.0, 22.5, 7.5, 23.5]);
      edge(aqua, [11.8, 13.0, 11.5, 17.5, 9.8, 21.0]);
      edge(deep, [10.2, 21.5, 9.2, 24.5, 7.8, 26.5]);

      // 披散到肩臂外侧的波浪长发（随海流轻轻摇曳）
      const hairSway = side * sway * 0.6;
      edge(deep, [15.0, 13.5, 18.0, 16.5, 20.5 + hairSway, 20.5, 22.0 + hairSway, 25.0, 23.0 + hairSway, 30.0, 21.5 + hairSway, 34.5], false);
      edge(sea, [13.8, 15.0, 16.2, 19.0, 18.0 + hairSway, 23.5, 19.5 + hairSway, 28.5, 20.5 + hairSway, 33.5, 19.0 + hairSway, 37.0], false);
      edge(aqua, [14.5, 18.0, 16.0 + hairSway * 0.5, 22.5, 16.8 + hairSway * 0.5, 27.0], false);

      // 收窄的日漫下颌与精致尖下巴
      edge(MID, [11.2, 15.5, 10.4, 19.0, 8.2, 22.0, 4.2, 24.4, 1.2, 25.2, 0, 25.3]);

      // ---- 脖颈与女仆装上半身 ----
      // 纤细脖颈与锁骨微影
      edge(MID, [3.2, 24.8, 3.0, 26.2, 3.3, 27.5], false);
      edge(DIM, [3.8, 28.2, 6.8, 28.6], false);

      // 白色木耳褶高立领
      edge(ON, [0, 27.2, 1.8, 26.7, 3.5, 27.3, 4.8, 26.6, 5.2, 27.8, 3.2, 28.2, 0, 28.3], false);

      // 颈前蝴蝶结领结与垂带
      edge(ON, [1.2, 28.2, 4.8, 27.2, 6.0, 28.5, 5.2, 30.5, 1.2, 29.3], false);
      edge(MID, [1.5, 28.6, 4.2, 28.0, 4.6, 29.6, 1.5, 29.0], false);
      edge(ON, [1.2, 29.5, 3.5, 32.5, 1.8, 32.8, 0.6, 29.8], false);

      // 露肩圆润肩线与上臂
      edge(MID, [5.2, 27.8, 8.5, 28.3, 11.8, 29.2, 13.8, 30.8, 14.5, 32.8], false);

      // 胸前两侧竖向白色荷叶边 + 深色背带
      edge(ON, [7.8, 28.2, 9.2, 29.0, 8.2, 30.2, 9.5, 31.4, 8.4, 32.6, 9.6, 33.8, 8.5, 35.0, 9.4, 36.2], false);
      edge(MID, [7.0, 28.2, 7.6, 32.0, 7.2, 36.0, 6.5, 38.0], false);

      // 白色百褶衬衣胸口轮廓与竖褶纹
      edge(ON, [6.8, 30.5, 8.2, 33.0, 8.0, 35.8, 6.2, 37.2, 2.5, 37.6, 0, 37.6], false);
      edge(DIM, [3.2, 31.5, 3.6, 34.5, 3.0, 36.8], false);
      edge(DIM, [5.4, 31.0, 6.0, 34.2, 5.2, 36.8], false);

      // 上臂黑色分离式泡泡袖 + 袖口小蝴蝶结
      edge(ON, [12.2, 32.8, 14.8, 32.2, 16.8, 33.5, 17.2, 36.0, 15.8, 38.0], false);
      edge(MID, [12.5, 33.5, 12.0, 36.0, 12.8, 38.0], false);
      edge(sea, [14.2, 32.2, 15.5, 31.4, 15.8, 32.8, 14.2, 32.5, 13.0, 31.6, 12.8, 32.8, 14.2, 32.5], false);

      // 底部深色束腰马甲上沿
      edge(MID, [0, 37.6, 6.2, 37.2, 6.8, 38.5], false);
    }

    // 领结正中的发光蓝宝石胸针（左上带白高光）
    for (const dx of [-0.5, 0, 0.5]) {
      for (const dy of [-0.5, 0, 0.5]) put(FACE_X + dx, 28.8 + dy, aqua, false);
    }
    put(FACE_X - 0.5, 28.3, glint, false);
    put(FACE_X, 28.8, sea, false);

    // 胸前中线门襟、三颗扣子与底部束腰双金扣
    stroke(DIM, [FACE_X, 31.5, FACE_X, 37.5], false);
    for (const by of [32.8, 34.6, 36.4]) put(FACE_X, by, ON, false);
    put(FACE_X - 2.8, 38.2, amber, false);
    put(FACE_X + 2.8, 38.2, amber, false);

    // 额前自然分层的齐刘海与头顶呆毛，眉眼正对屏幕
    stroke(sea, [24, -0.8, 22.5, -2.8, 24.0, -4.0, 26.5 + sway, -3.8]);
    stroke(sea, [22, 0.2, 18, 2.2, 14.5, 5.8, 12.5, 10.5, 15.5, 7.2, 18.5, 4.5]);
    stroke(sea, [23, 0.5, 20.5, 4.5, 19.2, 9.5, 21.5, 6.5, 23.2, 3.0]);
    stroke(sea, [24, 0.5, 23.2, 5.5, 24.0, 10.8, 25.0, 5.8, 24.2, 1.0]);
    stroke(aqua, [24.0, 6.5, 24.0, 9.8]);
    stroke(sea, [25, 0.5, 27.5, 4.5, 28.8, 9.5, 26.5, 6.5, 25.0, 3.0]);
    stroke(sea, [26, 0.2, 30, 2.2, 33.5, 5.8, 35.5, 10.5, 32.5, 7.2, 29.5, 4.5]);

    // 身周轻盈上浮的深海气泡微粒（呼应开屏动画里的气泡光点）
    const bShift = reduce.matches ? 0 : ((now / 2600) % 1) * 2.5;
    for (const [bx, by] of [[1.5, 6.5], [0.5, 16.5], [46.5, 7.5], [47.5, 14.5]]) {
      const yy = by - bShift;
      put(bx, yy, aqua, false); put(bx + 0.5, yy, deep, false);
      put(bx, yy + 0.5, deep, false); put(bx + 0.5, yy + 0.5, aqua, false);
    }
  }

  function draw(now) {
    if (!colors || now - colorsAt > 1500) { readColors(); colorsAt = now; }
    const px = new Map(); // "x,y"（细灯）→ 档位（数字）或颜色（字符串）
    // 坐标都按“格”给（可以带小数），落到最近的细灯上；useTilt=false 时不随歪头剪切
    const put = (x, y, c = ON, useTilt = true) => {
      y += useTilt ? (x - FACE_X) * tilt + bob : bob * 0.6;
      x = Math.round((x - OX) * R); y = Math.round((y - OY) * R);
      if (x < 0 || x >= W || y < 0 || y >= H) return;
      const k = x + ',' + y;
      const old = px.get(k);
      if (typeof c === 'number' && typeof old === 'number' && old > c) return; // 亮的盖住暗的
      if (typeof c === 'number' && typeof old === 'string') return; // 点缀色（高光、红、黄）不被灰盖掉
      px.set(k, c);
    };
    const STEP = 1 / R;
    // 一条横着走的线：y = fy(x)，相邻两点断开时竖着补上，线就是连着的；th 是粗细（细灯数）
    const curve = (x0, x1, fy, c = ON, th = () => 1) => {
      let prev = null;
      for (let x = x0; x <= x1 + 1e-6; x += STEP) {
        const y = fy(x), t = th(x);
        for (let k = 0; k < t; k++) put(x, y + k * STEP, c);
        if (prev !== null) {
          const a = Math.round(prev * R), b = Math.round(y * R);
          for (let yy = Math.min(a, b) + 1; yy < Math.max(a, b); yy++) put(x, yy / R, c);
        }
        prev = y;
      }
    };
    const line = (x0, x1, y, c) => { for (let x = x0; x <= x1 + 1e-6; x += STEP) put(x, y, c); };
    drawSilhouette(put, now);

    // 眨眼：困了眨得慢、眨得久；去甲肾上腺素高时眨得少
    if (!data.asleep && !reduce.matches && now > nextBlink) {
      blinkUntil = now + 110 + data.sleepy * 200;
      nextBlink = now + (2200 + Math.random() * 3800) * (1 + Math.max(0, (data.chem.ne ?? 0.5) - 0.5) * 2);
      if (idle && idle.kind === 'yawn') blinkUntil = now; // 打哈欠时不眨
    }
    const blinking = now < blinkUntil;

    const bowl = (x, cx, half) => Math.max(0, 1 - ((x - cx) / half) ** 2); // 中间 1、两头 0
    for (const side of [-1, 1]) {
      const cx = FACE_X + side * EYE_OFFSET, yMid = EYE_Y, A = 3.25;
      const open = blinking || (touch?.kind === 'poke' && touch.side === side) ? 0 : cur.open;
      const outer = side; // 左眼外侧在左边
      // 眼下的阴影：两道弧
      if (cur.shade > 0.25) {
        curve(cx - 2.5, cx + 2.5, (x) => yMid + 4 + bowl(x, cx, 2.5) * 0.4, cur.shade > 0.6 ? MID : DIM);
        if (cur.shade > 0.6) curve(cx - 1.5, cx + 1.5, (x) => yMid + 5 + bowl(x, cx, 1.5) * 0.3, DIM);
      }
      if (cur.joy > 0.5 && !blinking) {
        // ^^：弯弯的眼（中间粗两头细），下面一道暗灰是鼓起来的笑肌
        curve(cx - A, cx + A, (x) => yMid + 1.5 - bowl(x, cx, A) * 2.2, ON, (x) => (Math.abs(x - cx) < A * 0.6 ? 3 : 2));
        curve(cx - 1.8, cx + 1.8, (x) => yMid + 3.2 - bowl(x, cx, 1.8) * 0.3, DIM);
      } else if (open < 0.12) {
        // 闭着：一道粗弧，睡着时往下弯（︶）、眨眼时往上（︵）；外眼角带一根睫毛
        const dir = data.asleep ? 1 : -0.6;
        curve(cx - A, cx + A, (x) => yMid + 1.8 + bowl(x, cx, A) * dir, ON, (x) => (Math.abs(x - cx) < A * 0.6 ? 3 : 2));
        put(cx + outer * (A + 0.5), yMid + (data.asleep ? 1.8 : 2.3), ON);
        put(cx + outer * (A + 1), yMid + (data.asleep ? 2.3 : 2.8), MID);
      } else {
        // 日漫的眼：上沿平一些、下沿圆；眼白暗灰；大眼珠占大半个眼：
        //   上半被睫毛压着发暗，中间中灰，下沿一道亮的反光，正中一个深的瞳孔，左上一块白高光、右下一点小高光
        const b = 1.25 + open * 1.25 + cur.wide * 0.5; // 半高（格）
        const ey = yMid + 2.4 - b; // 底边大致不动，睁大往上长
        const topAt = (x) => ey - b * Math.max(0, 1 - Math.abs((x - cx) / A) ** 2.4) ** 0.45;
        const botAt = (x) => ey + b * Math.sqrt(Math.max(0, 1 - ((x - cx) / A) ** 2));
        const lidY = ey - b + (1 - open) * 2 * b * 0.55;
        const small = cur.wide > 0.6; // 吓到了：眼珠、瞳孔缩小
        const rx = small ? 1.1 : A * 0.65, ry = small ? 1.4 : 2.1;
        const ix = cx + clamp(cur.lookX, -1, 1) * (small ? 1.5 : 1.0);
        const iy = ey + 0.4 + cur.lookY * 0.6;
        for (let y = ey - b; y <= ey + b + 1e-6; y += STEP) for (let x = cx - A; x <= cx + A + 1e-6; x += STEP) {
          if (y < topAt(x) || y > botAt(x) || y < lidY) continue;
          const nx = (x - ix) / rx, ny = (y - iy) / ry, d = nx * nx + ny * ny;
          if (d > 1) { put(x, y, MID); continue; } // 眼白
          const pd = ((x - ix) / (rx * 0.42)) ** 2 + ((y - iy - 0.2) / (ry * 0.45)) ** 2;
          if (pd <= 1) put(x, y, OFF); // 瞳孔：全黑
          else if (d > 0.62 && ny > 0.3) put(x, y, colors.aqua); // 下沿一弯亮海蓝反光
          else if (ny > 0.05) put(x, y, d > 0.35 ? colors.sea : colors.deep); // 宝蓝渐变虹膜
          else put(x, y, colors.deep); // 上半深海蓝被睫毛压暗
        }
        // 高光：白的，被眼皮挡住就不画；多巴胺高时多一点
        const glint = (x, y) => { if (y >= lidY && y >= topAt(x)) put(x, y, colors.glint); };
        const gx = ix - rx * 0.45, gy = iy - ry * 0.4;
        glint(gx, gy);
        if (!small) { glint(gx + 0.5, gy); glint(gx, gy + 0.5); glint(gx + 0.5, gy + 0.5); }
        glint(ix + rx * 0.45, iy + ry * 0.35);
        if ((data.chem.da ?? 0.5) > 0.6 && !small) glint(ix + rx * 0.5, iy - ry * 0.1);
        // 上睫毛：粗，沿眼眶上沿（眼皮下来了就沿眼皮），外眼角拖出一截尾巴往下翘，再挑起一根
        const lash = (x) => Math.max(topAt(x), lidY) - STEP;
        curve(cx - A + 0.2, cx + A - 0.2, lash, ON, (x) => (Math.abs(x - cx) < A * 0.75 ? 3 : 2));
        const c0 = lash(cx + outer * (A - 0.4));
        for (let i = 0; i <= 3; i++) { const t = i / 3; put(cx + outer * (A - 0.2 + t * 1.3), c0 + t * t * 0.8, ON); put(cx + outer * (A - 0.2 + t * 1.3), c0 + STEP + t * t * 0.8, i < 3 ? ON : MID); }
        put(cx + outer * (A + 0.2), c0 - STEP, ON); put(cx + outer * (A + 0.6), c0 - 1, ON);
        put(cx - outer * (A - 0.1), lash(cx - outer * (A - 0.4)) + 0.5, MID); // 内眼角
        // 下睫毛：只在外侧一半，细，暗；外眼角一小撇亮的
        curve(Math.min(cx, cx + outer * A * 0.85), Math.max(cx, cx + outer * A * 0.85), (x) => botAt(x) + STEP, MID);
        put(cx + outer * (A * 0.9), botAt(cx + outer * A * 0.85) + STEP, ON);
      }
      // 眉：细、高、短一点；内侧按 brow 上下挪；想事时右眉单独挑起；生气时里头加粗、往里压
      const inner = -side;
      const raise = cur.browY * 2 + (side > 0 ? cur.browTilt * 2 : 0);
      const fIn = (x) => ((x - cx) * inner + 3) / 6; // 0 外头 → 1 里头
      const browY = (x) => {
        const droop = cur.brow > -0.3 ? Math.max(0, Math.abs(x - cx) - 2) * 0.5 : 0; // 眉梢往下收
        return yMid - 4.5 - raise - cur.brow * (fIn(x) - 0.5) * 3.2 - bowl(x, cx, 3) * 0.5 + droop;
      };
      curve(cx - 3, cx + 3, browY, ON, (x) => (cur.anger > 0.4 && fIn(x) > 0.4 ? 2 : 1));
    }
    // 生气：眉心两道皱纹（往里收的 ︶ 形）
    if (cur.anger > 0.55) {
      for (const side of [-1, 1]) {
        put(FACE_X + side, 11, DIM); put(FACE_X + side * 0.5, 11.5, DIM);
      }
    }
    // 鼻子：日漫只点一下：一小撇暗灰
    put(FACE_X, 18, DIM); put(FACE_X, 18.5, DIM);
    // 生气：额角一个“井”字形的青筋记号（红）
    if (cur.anger > 0.6 && !touch && !data.asleep) {
      const ax = 3, ay = 1.5;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const kx = ax + sx * 0.5, ky = ay + sy * 0.5;
        put(kx, ky, colors.red); put(kx + sx * 0.5, ky, colors.red); put(kx + sx, ky, colors.red);
        put(kx, ky + sy * 0.5, colors.red); put(kx, ky + sy, colors.red);
      }
    }
    // 两边脸颊对称泛红。
    if (cur.blush > 0.15) for (const side of [-1, 1]) {
      const n = cur.blush > 0.4 ? 3 : 2;
      for (let i = 0; i < n; i++) {
        const x = FACE_X + side * (5 + i * 1.25);
        put(x, 18.5, colors.red); put(x + side * 0.5, 18, colors.red);
      }
    }
    // 眼泪：从左眼外角往下流，一道中灰，末端亮的一滴（上尖下圆）
    if (cur.tear > 0.1) {
      const n = 1 + cur.tear * (reduce.matches ? 1.5 : 1.5 * ((now / 1800) % 1));
      const dx = FACE_X - EYE_OFFSET - 1, dy = EYE_Y + 2.5 + n;
      for (let i = 0; i <= n * R; i++) put(dx, EYE_Y + 2.5 + i / R, colors.sea);
      put(dx, dy, colors.aqua); put(dx - 0.5, dy + 0.5, colors.aqua); put(dx, dy + 0.5, ON); put(dx + 0.5, dy + 0.5, colors.aqua);
      put(dx - 0.5, dy + 1, ON); put(dx, dy + 1, colors.glint); put(dx + 0.5, dy + 1, ON); put(dx, dy + 1.5, ON);
    }
    // 嘴：日漫的小嘴
    const my = MOUTH_Y, mx = FACE_X;
    const shift = cur.side; // 嘴歪向一边
    // 张开的小嘴：上沿 yTop，下沿往下鼓 depth；轮廓亮，嘴里暗灰
    const openMouth = (half, yTop, depth, flatTop = true) => {
      const lo = (x) => yTop + depth * Math.sqrt(bowl(x, mx + shift, half));
      const up = (x) => (flatTop ? yTop : yTop - depth * 0.35 * Math.sqrt(bowl(x, mx + shift, half)));
      for (let x = mx + shift - half; x <= mx + shift + half + 1e-6; x += STEP) for (let y = up(x) + STEP; y < lo(x); y += STEP) put(x, y, DIM);
      curve(mx + shift - half, mx + shift + half, up, ON);
      curve(mx + shift - half, mx + shift + half, lo, ON);
    };
    if (data.talking && !reduce.matches) {
      // 说话：小嘴一张一合
      const k = (Math.sin(now / 90) + Math.sin(now / 53)) * 0.75 + 1.5; // 0..3，连续
      const depth = Math.max(0, k - 0.6) * 0.45;
      if (depth < 0.4) curve(mx - 1.3, mx + 1.3, () => my, ON);
      else openMouth(1.3 + Math.max(0, cur.smile) * 0.3, my - 0.2, depth, cur.smile > 0.2);
    } else if (cur.mouthO > 0.35) {
      // 吃惊、害怕：一个小小的 o，越吃惊越圆
      const yawning = idle && idle.kind === 'yawn';
      const d = yawning ? 2.2 : cur.mouthO > 0.7 ? 1.3 : 0.9;
      openMouth(yawning ? 1.4 : cur.mouthO > 0.7 ? 0.9 : 1.1, my - d * 0.3, d, false);
    } else if (cur.smile > 0.45 && cur.joy > 0.3) {
      // 很开心：张开笑（上沿平、下沿圆），嘴里靠下一点粉舌头，右上唇角露出小虎牙（参照开屏图）
      openMouth(1.8, my - 0.5, 1.2 + cur.smile * 0.4);
      put(mx + shift - 0.25, my + 0.6, colors.red); put(mx + shift + 0.25, my + 0.6, colors.red);
      put(mx + shift + 0.85, my, colors.glint);
    } else {
      // 一小条线，两头按 smile 往上（笑）或往下（难过，成“へ”）弯；歪嘴时一边高一边低
      const half = cur.anger > 0.5 ? 1.1 : 1.5;
      const bend = cur.smile * 1.4;
      const tilt = cur.side > 0.3 ? -cur.side * 1.2 : 0;
      const mouthY = (x) => { const d = (x - mx - shift) / half; return my - bend * d * d + d * tilt; };
      curve(mx - half + shift, mx + half + shift, mouthY, ON);
      const xl = mx - half + shift, xr = mx + half + shift;
      if (cur.smile > 0.3) { put(xl - 0.5, mouthY(xl) - 0.5, MID); put(xr + 0.5, mouthY(xr) - 0.5, MID); } // 嘴角翘
      else if (cur.smile < -0.4) { put(xl - 0.5, mouthY(xl) + 0.5, MID); put(xr + 0.5, mouthY(xr) + 0.5, MID); }
    }
    const glyph = (rows, gx, gy, color) => rows.forEach((row, j) => [...row].forEach((ch, i) => { if (ch === '#') put(gx + i * STEP, gy + j * STEP, color); }));
    // 待机小动作的点缀（琥珀色）：问号、音符；叹气呼出的一小团气是灰的
    if (idle) {
      const ph = (now - idle.start) / (idle.until - idle.start);
      const side = idle.dir > 0 ? 44 : 1;
      if (idle.kind === 'curious' && ph > 0.2 && ph < 0.92) {
        glyph(['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'], side, 4 - Math.min(1, ph * 3) * 0.5, colors.amber);
      } else if (idle.kind === 'hum') {
        for (let i = 0; i < 2; i++) {
          const q = (ph * 1.6 + i * 0.5) % 1; // 每个音符往上斜着飘
          if (q > 0.9) continue;
          const nx = 41 + i * 2.5 + q * 2, ny = 6 - q * 6;
          glyph(['..##', '..#.#', '..#..', '..#..', '###..', '###..'], nx, ny, colors.amber);
        }
      } else if (idle.kind === 'yawn' && ph > 0.45 && ph < 0.85) { // 眼角挤出一点泪光
        for (const side of [-1, 1]) put(FACE_X + side * (EYE_OFFSET + 3), EYE_Y + 2.5, colors.glint);
      } else if (idle.kind === 'sigh' && ph > 0.3 && ph < 0.95) { // 叹气：嘴边呼出一小团气，往外飘、慢慢散
        const q = (ph - 0.3) / 0.65, d = idle.dir;
        const px0 = mx + d * (3 + q * 4), py0 = my - q * 1.5;
        const col = q < 0.6 ? MID : DIM;
        glyph(['.##.', '#..#', '.##.'], px0 - 1, py0 - 0.75, col);
        if (q > 0.3) glyph(['.#.', '#.#', '.#.'], px0 + d * 2.2 - 0.5, py0 - 1.2, DIM);
      }
    }
    // 点击只暂时盖住场景特效，SSE 在动作期间照常改变底层情绪。
    const phase = reduce.matches ? 0.5 : (now / 1500) % 1;
    const star = ['..#..', '..#..', '#####', '..#..', '..#..'];
    if (touch) {
      const p = touchProgress(now);
      if (touch.kind === 'pat') {
        for (const x of [1, 43]) glyph(['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'], x, 5 - 6 * p, colors.red);
      } else if (touch.kind === 'poke') {
        const x = touch.side > 0 ? 44 : 2;
        glyph(['#...#', '.#.#.', '.....', '.#.#.', '#...#'], x, 8 - 3 * p, colors.amber);
        glyph(star, x - touch.side * 2, 2 - p * 2, colors.glint);
      } else if (p < 0.56) {
        const y = my + 4 - 10 * p;
        glyph(['...##...', '..####..', '.######.', '########', '##....##', '##....##'], mx - 1.75, y, colors.glint);
      } else {
        for (const x of [2, 44]) glyph(star, x, 7 - p * 6, colors.amber);
      }
    } else if (data.asleep) {
      const t = reduce.matches ? 0 : (now / 1400) % 1;
      [[41, 5, 2.5], [44, 1, 3.5]].forEach(([zx, zy, s], i) => {
        const yy = zy - ((t + i * 0.5) % 1) * 3;
        const e = s - 0.5;
        line(zx, zx + e, yy, colors.amber);
        line(zx, zx + e, yy + e, colors.amber);
        for (let k = STEP; k < e; k += STEP) put(zx + e - k, yy + k, colors.amber);
      });
    } else if (cur.sweat > 0.2) {
      glyph(['..#..', '..#..', '.###.', '.###.', '#####', '#####', '.###.'], 44, phase * 2, colors.aqua);
      put(44.5, phase * 2 + 2, colors.glint);
    } else if (scene === 'listen') {
      for (const x of cur.anger > 0.6 ? [45] : [0, 45]) {
        for (let i = 0; i < 4; i++) {
          const height = 0.5 + Math.abs(Math.sin(phase * Math.PI * 4 + i)) * 1.5;
          for (let y = 0; y <= height; y += STEP) { put(x + i, 3 + y, colors.sea); put(x + i, 3 - y, colors.sea); }
        }
      }
    } else if (scene === 'think') {
      for (let i = 0; i < 3; i++) glyph(['.##.', '#..#', '.##.'], 40 + 2.5 * i, 4 - i * 2, Math.floor(phase * 3) === i ? colors.amber : MID);
    } else if (!idle && e('惊') > 0.4) {
      glyph(['##', '##', '##', '##', '.#', '..', '##'], 44, 1, colors.amber);
    } else if (!idle && e('感激') > 0.35) {
      glyph(['.##.##.', '#..#..#', '#.....#', '.#...#.', '..#.#..', '...#...'], 43, 4 - phase * 3, colors.red);
    } else if (!idle && (scene === 'eager' || cur.joy > 0.5)) {
      glyph(star, 44, 1 + phase * 2, colors.amber);
      glyph(star, 2, 4 - phase * 2, colors.glint);
    } else if (!idle && scene === 'drowsy') {
      glyph(['#####', '...#.', '..#..', '.#...', '#####'], 44, 3 - phase * 2, colors.amber);
    } else if (!idle && scene === 'rest') {
      glyph(['.##.', '#..#', '.##.'], 44, 5 - phase * 4, MID);
    }

    // 画：灭的灯是缓存好的底；亮的灯先整体晕开一层光，再一个个画成红绿蓝三根竖条
    g.globalCompositeOperation = 'source-over';
    g.drawImage(baseScreen(), 0, 0);
    const lit = [];
    for (const [k, c] of px) { if (c === OFF) continue; const [x, y] = k.split(',').map(Number); lit.push([x, y, typeof c === 'number' ? colors.levels[c] : c, typeof c === 'number' ? GLOW[c] : 1]); }
    if ('filter' in g) {
      glowLayer = glowLayer || offscreen();
      const l = glowLayer.getContext('2d');
      l.clearRect(0, 0, glowLayer.width, glowLayer.height);
      // 只有亮线和点缀色晕得开；眼白、阴影这些中暗的灯只晕一点，不然五官糊成一团
      for (const [x, y, color, glow] of lit) { l.globalAlpha = glow; l.fillStyle = color; l.fillRect(x * CELL, y * CELL, CELL, CELL); }
      l.globalAlpha = 1;
      g.globalCompositeOperation = 'lighter';
      g.filter = 'blur(' + CELL * 1.4 + 'px)'; g.globalAlpha = 0.75; g.drawImage(glowLayer, 0, 0);
      g.filter = 'blur(' + CELL * 0.4 + 'px)'; g.globalAlpha = 0.45; g.drawImage(glowLayer, 0, 0);
      g.filter = 'none'; g.globalAlpha = 1;
    }
    g.globalCompositeOperation = 'lighter';
    // 窄屏下每个灯只剩约两个 CSS 像素，保留整色底，避免 RGB 条纹采样盖过蓝色发丝。
    for (const [x, y, color] of lit) subpixels(g, x, y, color, 0.48, 0.52);
    g.globalCompositeOperation = 'source-over';
    // 真发生了什么：边框闪一下，同时几条横带错开几格（画面“故障”一下）
    if (flash && now < flash.until && !plain) {
      const left = (flash.until - now) / 600;
      if (!reduce.matches && left > 0.4) {
        for (let i = 0; i < 3; i++) {
          const y0 = Math.floor(Math.random() * H) * CELL, h = CELL * (2 + Math.floor(Math.random() * 5));
          const dx = (Math.random() < 0.5 ? -1 : 1) * CELL * (1 + Math.floor(Math.random() * 4));
          g.drawImage(canvas, 0, y0, canvas.width, h, dx, y0, canvas.width, h);
        }
      }
      g.globalAlpha = left;
      g.strokeStyle = flash.color;
      g.shadowColor = flash.color;
      g.shadowBlur = CELL * 1.5;
      g.lineWidth = 4;
      g.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);
      g.shadowBlur = 0;
      g.globalAlpha = 1;
    }
    g.drawImage(screenOverlay(), 0, 0);
  }

  let last = 0;
  let onScreen = false;
  let stopped = false;
  const obs = new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; });
  obs.observe(canvas);
  function tick(now) {
    if (stopped) return;
    requestAnimationFrame(tick);
    if (now - last < 50 || document.hidden || !onScreen) return; // 20 帧就够
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now;
    const t = target(now);
    const k = reduce.matches ? 1 : 1 - Math.exp(-dt * 5);
    for (const key of Object.keys(t)) cur[key] += (t[key] - cur[key]) * (key === 'lookX' || key === 'lookY' ? Math.min(1, k * 2.5) : k);
    draw(now);
  }
  requestAnimationFrame(tick);

  function describe() {
    const list = Object.entries(data.emo).sort((a, b) => b[1] - a[1]);
    const top = list[0] && list[0][1] >= 0.3 ? list[0] : null;
    let word;
    if (data.asleep) word = '睡着了';
    else if (touch) word = { pat: '摸头', poke: '戳脸', feed: '喂饭团' }[touch.kind];
    else if (data.talking) word = '在说话';
    else if (scene === 'listen') word = '在听你说';
    else if (scene === 'think') word = '在想事';
    else if (scene === 'drowsy') word = '困了';
    else if (scene === 'rest') word = '休息中';
    else if (scene === 'eager') word = '跃跃欲试';
    else if (top) word = top[0];
    else if (data.sleepy > 0.7) word = '困了';
    else word = data.mood > 0.25 ? '心情不错' : data.mood < -0.25 ? '有点低落' : '平静';
    const bits = [];
    if (top) bits.push(`${top[0]} ${top[1].toFixed(2)}`);
    bits.push(`心境 ${data.mood >= 0 ? '+' : ''}${data.mood.toFixed(2)}`);
    bits.push(`困意 ${data.sleepy.toFixed(2)}`);
    if (wordEl) wordEl.textContent = word;
    if (whyEl) whyEl.textContent = bits.join(' · ');
    const hint = data.asleep ? '' : ' · 1 摸头 / 2 戳脸 / 3 喂饭团';
    canvas.title = `它的脸：${word}（${bits.join(' · ')}）${hint}`;
    canvas.setAttribute('aria-label', `它的表情：${word}${hint}`);
  }
  describe();

  return {
    setPsyche(p) {
      if (!p) return;
      data.emo = Object.fromEntries((p.emotions || []).map(({ name, value }) => [name, Number(value) || 0]));
      data.mood = Number(p.mood) || 0;
      if (p.body) { data.energy = p.body.energy ?? data.energy; data.sleepy = p.body.sleepiness ?? data.sleepy; }
      if (p.chem) data.chem = { ...data.chem, ...p.chem };
      describe();
    },
    setScene(next) {
      scene = next;
      data.asleep = scene === 'sleep';
      data.listening = scene === 'listen';
      data.busy = scene === 'think' ? 'busy' : '';
      if (data.asleep) touch = null;
      describe();
    },
    setTalking(v) { data.talking = !!v; describe(); },
    interact(kind, side = 1) {
      if (data.asleep) return;
      const start = performance.now();
      touch = { kind, side, start, until: start + (kind === 'feed' ? 2100 : 1650) };
      idle = null;
      nextIdle = touch.until + 3500;
      describe();
    },
    /** 通话时铺满全屏：不要边上的特效（闪边框、故障、四角暗角） */
    setPlain(v) { plain = !!v; if (plain) flash = null; },
    /**
     * 把灯屏铺满 boxW×boxH（CSS 像素）的地方：灯的大小按“整张脸放得下、占高度约六成”来定，
     * 剩下的地方补上更多的灯（宽高都加），脸在正中。返回画布该显示的大小；不传就回到默认尺寸。
     */
    fit(boxW, boxH) {
      let cols = FACE_W, rows = FACE_H, lamp = 0;
      if (boxW > 0 && boxH > 0) {
        lamp = Math.min(boxW * 0.88 / FACE_W, boxH * 0.58 / FACE_H);
        cols = Math.ceil(boxW / lamp); rows = Math.ceil(boxH / lamp);
        cols += (cols - FACE_W) % 2; rows += (rows - FACE_H) % 2; // 两边多出来的一样多
      }
      if (cols !== W || rows !== H) {
        W = cols; H = rows;
        OX = FACE_OX - (W - FACE_W) / 2 / R; OY = FACE_OY - (H - FACE_H) / 2 / R;
        canvas.width = W * CELL; canvas.height = H * CELL;
        base = null; overlay = null; plainOverlay = null; glowLayer = null;
        draw(performance.now());
      }
      return lamp ? { width: W * lamp, height: H * lamp } : null;
    },
    /** 马上做一个待机小动作（scan、tilt、blink2、curious、glance、happy、hum、sigh、yawn），调试和演示用 */
    play(kind, ms = 2600) { const now = performance.now(); idle = { kind, start: now, until: now + ms, dir: 1 }; },
    /** 真发生了什么时灯屏的边闪一下：recall 橘黄、error 红、wake 绿 */
    flash(kind) {
      if (!colors) readColors();
      flash = { color: kind === 'error' ? colors.red : kind === 'wake' ? colors.pass : colors.amber, until: performance.now() + 600 };
    },
    /** 停掉 rAF 循环和观察器（React 组件卸载时调，别让循环在组件没了之后还空转）。 */
    destroy() { stopped = true; if (obs) obs.disconnect(); },
  };
}

    const zh = {
      'type.status.label': '鲢汐 · 状态',
      'type.settings.label': '鲢汐 · 设置',
      'guide.status.title': '鲢汐状态',
      'guide.status.description': '实时看她的情绪与心境、身体、想要的、脑区、性格、自我，以及本子和画册',
      'guide.settings.title': '鲢汐设置',
      'guide.settings.description': '开关功能、改时段和预算、配画图和搜索、管密钥',

      'head.sub.status': 'STATE / 状态',
      'head.sub.settings': 'SETTINGS / 设置',
      'head.sub.work': 'WORKSPACE / 工作',
      'head.online': '实时',
      'head.loading': '连接中',
      'head.offline': '没连上',
      'status.loading': '正在读取引擎状态…',
      'status.unavailable': '引擎未加载，面板暂时读不到状态。',
      'status.face.calm': '平静',
      'status.face.dominant': '现在是 {dim}（{value}）',
      'status.emotion.title': '情绪',
      'status.emotion.none': '此刻没有明显的情绪波动。',
      'status.clock.title': '身体时钟',
      'status.clock.phase.dawn': '清晨',
      'status.clock.phase.morning': '上午',
      'status.clock.phase.noon': '中午',
      'status.clock.phase.afternoon': '下午',
      'status.clock.phase.evening': '傍晚',
      'status.clock.phase.night': '深夜',
      'status.clock.tired': '困意',
      'status.clock.fatigue': '疲劳',
      'status.clock.gap': '距上次见面',
      'status.loop.title': '内循环',
      'status.loop.resting': '休息中',
      'status.loop.awake': '清醒',
      'status.loop.urge': '冲动',
      'status.loop.stage': '舞台排队',
      'status.loop.nextWake': '下次醒来',
      'status.memory.title': '记忆 & 治理',
      'status.memory.nodes': '记忆节点',
      'status.memory.review': '待裁决',
      'status.memory.audit': '审计记录',

      'status.emotion.mood': '心境',
      'status.emotion.blends': '混在一起的感受',
      'status.emotion.pent': '压着、没流露的',
      'status.emotion.rumination': '总忍不住想起「{text}」',
      'status.emotion.ruminationUnknown': '总忍不住想起一件难受的事',
      'status.clock.asleep': '睡着了',
      'status.clock.awakeNow': '醒着',
      'status.clock.sleepy': '该睡了',
      'status.clock.pressure': '困意',
      'status.clock.strain': '脑力疲劳',
      'status.clock.focus': '注意力',
      'status.clock.awakeFor': '醒了',
      'status.clock.debt': '欠觉（急债）',
      'status.clock.slow': '欠觉（慢债）',
      'status.clock.feel': '身体的感觉',
      'status.neuro.title': '神经化学',
      'status.neuro.da': '多巴胺',
      'status.neuro.ne': '去甲肾上腺素',
      'status.neuro.ach': '乙酰胆碱',
      'status.neuro.ht': '血清素',
      'status.neuro.cortisol': '皮质醇',
      'status.neuro.oxytocin': '催产素',
      'status.neuro.transmitters': '递质（快）',
      'status.neuro.hormones': '激素（慢）',
      'status.loop.desires': '想要的',
      'status.loop.desiresNone': '心里没有特别想要的事。',
      'status.loop.boredom': '无聊',
      'status.regions.title': '脑区',
      'status.regions.summary': '{nodes} 个神经元 · {tunnels} 条隧道',
      'status.regions.undeveloped': '还没长出来',
      'status.regions.innate': '天生',
      'status.regions.from': '从{from}旁边长出来',
      'status.regions.silent': '沉默的旧份 {n}',
      'status.regions.noStore': '不存内容，只打标记',
      'status.regions.hot': '最活跃的',
      'status.recall.title': '浮现',
      'status.recall.context': '当下情境 {n}',
      'status.recall.context.hint': '最近兴奋过的事；记下新事时会带着它',
      'status.recall.compete': '竞争压住 {n}',
      'status.recall.compete.hint': '同时被勾起的相似记忆里，最亮的压住其余的',
      'status.recall.correct': '纠正压住 {n}',
      'status.recall.correct.hint': '被指出弄错之后，补上的那件压住当时弄错的那件',
      'status.recall.tips': '话到嘴边 {n}',
      'status.recall.tips.hint': '有点印象却想不起来，过一阵会自己冒出来',
      'status.psyche.reframe': '换个角度想的本事',
      'status.regions.name.hippocampus': '海马',
      'status.regions.name.temporal': '颞叶',
      'status.regions.name.occipital': '腹侧视觉区',
      'status.regions.name.amygdala': '杏仁核',
      'status.regions.name.striatum': '纹状体',
      'status.regions.name.prefrontal': '前额叶',
      'status.regions.name.cingulate': '扣带回',
      'status.regions.name.medial': '内侧前额叶',
      'status.voice.title': '说话方式',
      'status.voice.closeness': '亲近度',
      'status.voice.turns': '听过几句',
      'status.voice.style': '用户说话的样子（量出来的是事实；往哪边靠由熟悉程度决定）：',
      'status.voice.avg': '量到的特征（0~1）',
      'status.voice.length': '平均句长',
      'status.voice.lengthValue': '{n} 字',
      'status.voice.mark.laugh': '笑',
      'status.voice.mark.emoji': '表情',
      'status.voice.mark.exclaim': '感叹号',
      'status.voice.mark.tilde': '波浪号',
      'status.voice.mark.ellipsis': '省略号',
      'status.voice.mark.particle': '语气词',
      'status.voice.mark.question': '提问',
      'status.voice.mark.polite': '客气',
      'status.voice.mark.swear': '粗口',
      'status.voice.mark.english': '中英混',
      'status.embed.title': '本地嵌入',
      'status.embed.ready': '已装 · {n} 条向量',
      'status.embed.cold': '装好了，还没用上',
      'status.embed.off': '关着',
      'status.embed.readyHint': '她按意思找记忆，不只看字面。向量是这次装上以后自己建的，第一次召回会慢一点。',
      'status.embed.coldHint': '模型还没加载：她第一次需要按意思找记忆时才会加载（大约 0.4 秒）。',
      'status.embed.offHint': '只用字面 + 关键词检索。想让她按意思找，在设置里把嵌入方式改回 local。',
      'status.embed.mode': '模式',
      'status.embed.mode.local': '本地 bge-small-zh',
      'status.embed.mode.cloud': '本地 bge-small-zh（cloud 也是这个）',
      'status.embed.mode.off': '不加载模型',
      'status.embed.floor': '门槛',
      'status.embed.broken': '加载失败：{why}',
      'status.model.title': '规则还是模型',
      'status.model.connected': '接上模型了',
      'status.model.rulesOnly': '只有规则',
      'status.model.connectedHint': '这些通路已经由模型来做；数字是实际用模型做了多少次。',
      'status.model.rulesOnlyHint': '现在全部走规则：没接模型时，联想 / 意思相近 / 复述 / 重评只有入口，重评不会写出新看法。',
      'status.model.judge': '感受判断',
      'status.model.related': '联想',
      'status.model.meaning': '意思相近',
      'status.model.retell': '复述',
      'status.model.reframe': '重评',
      'status.model.byRules': '规则（{n} 次）',
      'status.model.byModel': '模型（{n} 次）',
      'status.psyche.title': '性格',
      'status.psyche.note': '没有预设的性格轴：她是什么样的人，看她在乎什么、常怎么做。',
      'status.psyche.closeness': '和你',
      'status.psyche.cares': '在乎的事',
      'status.psyche.caresNone': '还没有特别在乎的事。',
      'status.psyche.good': '多半让她好受',
      'status.psyche.bad': '多半让她难受',
      'status.psyche.mixed': '好受难受都有过',
      'status.psyche.habits': '常用的做法',
      'status.psyche.habitsNone': '还没形成习惯。',
      'status.self.title': '我',
      'status.self.prompt': '她眼里的自己',
      'status.self.agency': '做得到什么',
      'status.self.agencyNone': '还没试过，不知道自己能影响什么。',
      'status.self.needs': '缺什么、满什么',
      'status.self.needsNone': '没有察觉到缺或满。',
      'status.self.need.contact': '和人说话',
      'status.self.need.novelty': '新东西',
      'status.self.need.understood': '被接住',
      'status.self.know': '知不知道',
      'status.self.knowLine': '觉得自己知道的时候，{right}/{n} 回是对的',
      'status.self.knowNone': '还没核对过。',
      'status.self.conflicts': '不对劲',
      'status.self.conflictsNone': '没有不对劲。',
      'status.self.novelty': '新奇感',

      'settings.loading': '正在读取配置…',
      'settings.unavailable': '引擎未加载，面板暂时读不到配置。',
      'settings.saved': '已保存。',
      'settings.features.title': '功能开关',
      'settings.features.engine': '引擎总开关',
      'settings.features.muse': '内循环（自主醒来）',
      'settings.features.speak': '主动说话',
      'settings.features.sleep': '睡眠整理',
      'settings.features.feel': '情绪感受',
      'settings.features.inject': '状态注入会话',
      'settings.features.evolution': '持续进化',
      'settings.features.evolution.hint': '高危：开启后她可以修改自己的代码',
      'settings.windows.title': '时段',
      'settings.windows.quiet': '免打扰',
      'settings.windows.speak': '可说话',
      'settings.windows.deepTidy': '深度整理时刻',
      'settings.budget.title': '预算',
      'settings.budget.dailyLimit': '每日调用上限',
      'settings.budget.writeGate': '写闸',
      'settings.governance.title': '治理',
      'settings.governance.review': '审批裁决',
      'settings.governance.audit': '审计链',
      'settings.governance.encryption': '加密',
      'type.work.label': '鲢汐 · 工作',
      'guide.work.title': '鲢汐工作模式',
      'guide.work.description': '不参与情绪系统的编码工作区：写代码、让模型干活，不惊动她的情绪、记忆和性格',
      'topbar.awake': '醒着',
      'topbar.asleep': '睡着',
      'work.title': '工作模式',
      'work.hint': '这里是编码工作区，和她的情绪系统隔开：',
      'work.li1': '这里的对话和代码，不写进她的记忆，不改她的情绪，也不影响她的性格。',
      'work.li2': '适合写代码、整理资料、让模型干重活——她不跟着动情。',
      'work.li3': '等她「看一眼」的事、和她惦记的事，仍走她自己的通道。',
      'work.status.title': '工作状态',
      'work.status.placeholder': '工作通道待接入：这一块是界面和入口，实际「不参与情绪的模型通道」下一步接。',
      'work.switch.title': '总开关',
      'work.switch.label': '工作模式',
      'work.switch.hint': '开着：她在放假，DSH 的对话不进她的情绪、记忆、性格，她也不主动说话；关着：恢复普通，会动情。',
      'work.switch.on': '工作模式开着：她在放假，这些对话不惊动她。',
      'work.switch.off': '工作模式关着：恢复普通，她会听到、会动情。',
      'settings.secret.title': '密钥',
      'settings.secret.label': 'API 密钥',
      'settings.secret.configured': '已配置',
      'settings.secret.missing': '未配置',
      'settings.secret.masked': '当前值',
      'settings.secret.placeholder': '粘贴密钥',
      'settings.secret.submit': '保存',
      'settings.secret.saved': '密钥已保存。',
      'status.notebook.title': '本子',
      'status.notebook.none': '（还没写过）',
      'status.notebook.chars': '{n} 字',
      'status.paintings.title': '画册',
      'status.paintings.none': '（还没画过）',
      'status.paintings.noPreview': '图片数据在引擎里，面板暂不预览',
      'status.tools.title': '工具',
      'status.tools.image': '画图',
      'status.tools.search': '搜索',
      'status.tools.imageReady': '已就绪',
      'status.tools.imageOff': '开关关着',
      'status.tools.imageMissing': '没配好，默认不画',
      'status.tools.searchTavily': 'Tavily',
      'status.tools.searchFree': '免费（空结果）',

      'status.retention.title': '日志清理',
      'status.retention.on': '已开启',
      'status.retention.off': '已关闭',
      'status.retention.last': '上次清理',
      'status.retention.never': '还没跑过',
      'status.retention.ago': '{t}前',
      'status.retention.purged': '清掉 {n} 条',
      'status.retention.nothing': '没有可清的',
      'status.retention.size': '数据库',
      'status.retention.snapshots': '快照',
      'status.retention.keep': '保留 {d} 天',
      'status.retention.forever': '永不清理',
      'status.retention.kind.events': '事件流水',
      'status.retention.kind.evidence': '因果证据（已消化）',
      'status.retention.kind.review': '审核单（已裁决）',
      'status.retention.kind.audit': '审计链（压缩，不删）',
      'status.retention.kind.contextual': '情景记录（已沉淀）',

      'settings.retention.title': '日志清理',
      'settings.retention.enabled': '定期清理',
      'settings.retention.hint': '每天最多一次；只清已消化 / 已沉寂的，知识层、自我层不碰；审计链是压缩不是删除；天数填 0 = 这一类永不清理',
      'settings.retention.days': '{kind}（天）',

      'settings.image.title': '画图',
      'settings.image.enabled': '允许画图',
      'settings.image.hint': 'API 没配好就默认不画，不报错',
      'settings.image.provider': '服务',
      'settings.image.endpoint': 'API 地址',
      'settings.image.endpointPlaceholder': 'https://…/v1',
      'settings.image.model': '模型',
      'settings.image.key': '画图密钥',
      'settings.search.title': '搜索',
      'settings.search.hint': '没配密钥就降级免费（空结果），不报错；密钥独立，不跟主对话共用',
      'settings.search.provider': '服务',
      'settings.search.endpoint': 'API 地址（留空用默认）',
      'settings.search.key': '搜索密钥',
      'settings.model.title': '模型（读情绪的脑子）',
      'settings.model.enabled': '接上模型',
      'settings.model.hint': '接上后，反话、试探、言外之意由模型读；支持自定义渠道、自定义请求地址与自定义请求头，可获取模型并测试调用后再保存连接。',
      'settings.model.endpoint': '自定义请求地址（API 地址）',
      'settings.model.endpointPlaceholder': 'https://…/v1（留空用默认）',
      'settings.model.name': '模型名',
      'settings.model.namePlaceholder': '例如 claude-sonnet-5.5',
      'settings.model.pick': '从已配置的模型里选…',
      'settings.model.current': '当前：{model}',
      'settings.model.none': '（拉不到模型列表，可以手动填下面）',
      'settings.model.timeout': '超时（毫秒）',
      'settings.model.maxTokens': '单次最大输出（字）',
      'settings.model.temperature': '温度（0~2）',
      'settings.model.conn.online': '已接通 · 正在使用模型',
      'settings.model.conn.offline': '未接通 · 当前走规则版',
      'settings.model.channel': '接口渠道',
      'settings.model.channel.custom': '自定义 API 渠道',
      'settings.model.channel.hostPrefix': '宿主渠道 · ',
      'settings.model.channel.savedPrefix': '自定义 · ',
      'settings.model.channel.name': '渠道名称',
      'settings.model.channel.namePlaceholder': '例如 OpenCode Go 2号 / 自建网关',
      'settings.model.channel.add': '+ 存为新渠道',
      'settings.model.channel.remove': '删除该渠道',
      'settings.model.apiKey': 'API 密钥（主密钥）',
      'settings.model.apiKeyPlaceholder': '粘贴新密钥（留空则沿用已保存密钥）',
      'settings.model.headers': '自定义请求头 (Headers)',
      'settings.model.headers.add': '+ 添加请求头',
      'settings.model.headers.batch': '批量粘贴',
      'settings.model.headers.batchApply': '解析填入',
      'settings.model.headers.batchHint': '每行一条 Header: Value，或直接粘贴 JSON 对象',
      'settings.model.headers.keyPlaceholder': 'Header 名 (如 X-Custom-Auth)',
      'settings.model.headers.valPlaceholder': 'Header 值',
      'settings.model.headers.empty': '未配置额外请求头（默认发送 Content-Type 与 Authorization）',
      'settings.model.fetchModels': '↻ 获取模型列表',
      'settings.model.fetchingModels': '获取中…',
      'settings.model.fetchedCount': '已获取 {n} 个模型',
      'settings.model.group.fetched': '── 当前接口获取的模型 ──',
      'settings.model.group.host': '── 宿主当前已有的模型 ──',
      'settings.model.testCall': '⚡ 测试调用',
      'settings.model.testingCall': '测试中…',
      'settings.model.testOk': '测试通过 ({ms}ms) · 回复：「{reply}」',
      'settings.model.testFail': '测试调用失败：{reason}',
      'settings.model.saveConnect': '✓ 测试并保存连接',
      'settings.model.saveConnectReady': '✓ 保存并立即连接',
      'settings.model.connecting': '正在连接…',
      'settings.model.connectedOk': '模型已真实接通并保存（耗时 {ms}ms）！',
      'settings.model.connectFail': '配置已保存，但接通失败：{reason}',
      'settings.field.save': '保存',
      'settings.confirm.accept': '我确认',
      'settings.confirm.cancel': '取消',
      'settings.confirm.selfEvolutionEnabled.title': '开启持续进化？',
      'settings.confirm.selfEvolutionEnabled.body': '开启后她将获得自我修改代码的能力，改动受审批与审计约束，但风险实实在在。你确认要开吗？',
      'settings.confirm.reviewEnabled.title': '关闭审批裁决？',
      'settings.confirm.reviewEnabled.body': '关掉后，记忆写入不再经过复核，治理链会变弱。确认关闭？',
      'settings.confirm.auditEnabled.title': '关闭审计链？',
      'settings.confirm.auditEnabled.body': '关掉后，变更不再留下可验签的记录，出问题无法回溯。确认关闭？',
      'tab.status.vitals': '体征·心情',
      'tab.status.brain': '脑区·网络',
      'tab.status.self': '心智·自我',
      'tab.status.vault': '本子·治理',
      'tab.settings.core': '核心·节律',
      'tab.settings.ai': '模型·工具',
      'tab.settings.gov': '治理·清理',
      'tab.settings.keys': '密钥·凭据',
      'hud.pulse': 'PULSE / 脉搏',
      'hud.matrix': 'NEURON MATRIX / 神经阵列',
      'hud.ring.energy': '精力',
      'hud.ring.sleepy': '困意',
      'hud.ring.strain': '脑疲劳',
      'hud.ring.mood': '心境',
      'hud.QuickSleep': '哄睡',
      'hud.QuickWake': '叫醒',
      'hud.act.pat': '摸头',
      'hud.act.poke': '戳脸',
      'hud.act.feed': '投喂',
    }

    const en = {
      'type.status.label': 'Lianxi · Status',
      'type.settings.label': 'Lianxi · Settings',
      'guide.status.title': 'Lianxi status',
      'guide.status.description': 'Live view of her emotions and mood, body, wants, brain regions, character, self, notebook and paintings',
      'guide.settings.title': 'Lianxi settings',
      'guide.settings.description': 'Toggle features, set windows and budget, set up drawing and search, manage keys',
      'type.work.label': 'Lianxi · Work',
      'guide.work.title': 'Lianxi work mode',
      'guide.work.description': 'A coding workspace outside the emotion system: write code and run the model without touching her emotions, memory or personality',
      'topbar.awake': 'Awake',
      'topbar.asleep': 'Asleep',
      'work.title': 'Work mode',
      'work.hint': 'A coding workspace, walled off from her emotion system:',
      'work.li1': 'What happens here is not written into her memory, does not change her emotions, and does not shape her personality.',
      'work.li2': 'Good for writing code, digesting material, and heavy model work — she does not get pulled in.',
      'work.li3': 'Things that need her to "take a look" still go through her own channel.',
      'work.status.title': 'Work status',
      'work.status.placeholder': 'Work channel pending: this is the UI and entry; the actual model channel outside the emotion system is wired next.',
      'work.switch.title': 'Master switch',
      'work.switch.label': 'Work mode',
      'work.switch.hint': 'On: she is off duty, DSH chat does not enter her emotions, memory or personality, and she does not speak up. Off: back to normal, she reacts.',
      'work.switch.on': 'Work mode on: she is off duty, these chats do not reach her.',
      'work.switch.off': 'Work mode off: back to normal, she listens and reacts.',

      'head.sub.status': 'STATE / status',
      'head.sub.settings': 'SETTINGS / settings',
      'head.sub.work': 'WORKSPACE / work',
      'head.online': 'live',
      'head.loading': 'connecting',
      'head.offline': 'offline',
      'status.loading': 'Reading engine status…',
      'status.unavailable': 'The engine is not loaded, so there is no status to show.',
      'status.face.calm': 'Calm',
      'status.face.dominant': 'Now {dim} ({value})',
      'status.emotion.title': 'Emotion',
      'status.emotion.none': 'No notable emotional movement right now.',
      'status.clock.title': 'Body clock',
      'status.clock.phase.dawn': 'Dawn',
      'status.clock.phase.morning': 'Morning',
      'status.clock.phase.noon': 'Noon',
      'status.clock.phase.afternoon': 'Afternoon',
      'status.clock.phase.evening': 'Evening',
      'status.clock.phase.night': 'Night',
      'status.clock.tired': 'Sleepy',
      'status.clock.fatigue': 'Fatigue',
      'status.clock.gap': 'Since last meeting',
      'status.loop.title': 'Inner loop',
      'status.loop.resting': 'Resting',
      'status.loop.awake': 'Awake',
      'status.loop.urge': 'Urge',
      'status.loop.stage': 'Stage queue',
      'status.loop.nextWake': 'Next wake',
      'status.memory.title': 'Memory & governance',
      'status.memory.nodes': 'Nodes',
      'status.memory.review': 'Pending review',
      'status.memory.audit': 'Audit records',

      'status.emotion.mood': 'Mood',
      'status.emotion.blends': 'Mixed feelings',
      'status.emotion.pent': 'Held back',
      'status.emotion.rumination': 'Keeps coming back to "{text}"',
      'status.emotion.ruminationUnknown': 'Keeps coming back to something painful',
      'status.clock.asleep': 'Asleep',
      'status.clock.awakeNow': 'Awake',
      'status.clock.sleepy': 'Time to sleep',
      'status.clock.pressure': 'Sleepiness',
      'status.clock.strain': 'Mental strain',
      'status.clock.focus': 'Focus',
      'status.clock.awakeFor': 'Awake for',
      'status.clock.debt': 'Sleep debt (acute)',
      'status.clock.slow': 'Sleep debt (chronic)',
      'status.clock.feel': 'Body feels',
      'status.neuro.title': 'Neurochemistry',
      'status.neuro.da': 'Dopamine',
      'status.neuro.ne': 'Norepinephrine',
      'status.neuro.ach': 'Acetylcholine',
      'status.neuro.ht': 'Serotonin',
      'status.neuro.cortisol': 'Cortisol',
      'status.neuro.oxytocin': 'Oxytocin',
      'status.neuro.transmitters': 'Transmitters (fast)',
      'status.neuro.hormones': 'Hormones (slow)',
      'status.loop.desires': 'Wants',
      'status.loop.desiresNone': 'Nothing in particular on her mind.',
      'status.loop.boredom': 'Boredom',
      'status.regions.title': 'Brain regions',
      'status.regions.summary': '{nodes} neurons · {tunnels} tunnels',
      'status.regions.undeveloped': 'Not grown yet',
      'status.regions.innate': 'Innate',
      'status.regions.from': 'Grew next to {from}',
      'status.regions.silent': 'Silent old copies {n}',
      'status.regions.noStore': 'Holds no content, only marks',
      'status.regions.hot': 'Most active',
      'status.recall.title': 'Recall',
      'status.recall.context': 'Current context {n}',
      'status.recall.context.hint': 'Things lately excited; new memories are stamped with it',
      'status.recall.compete': 'Suppressed by competition {n}',
      'status.recall.compete.hint': 'Among similar memories evoked together, the brightest suppresses the rest',
      'status.recall.correct': 'Suppressed by correction {n}',
      'status.recall.correct.hint': 'After being corrected, the new one suppresses the mistaken one',
      'status.recall.tips': 'On the tip of the tongue {n}',
      'status.recall.tips.hint': 'A faint impression she cannot recall yet; it may pop up later',
      'status.psyche.reframe': 'Skill at seeing things differently',
      'status.regions.name.hippocampus': 'Hippocampus',
      'status.regions.name.temporal': 'Temporal lobe',
      'status.regions.name.occipital': 'Ventral visual area',
      'status.regions.name.amygdala': 'Amygdala',
      'status.regions.name.striatum': 'Striatum',
      'status.regions.name.prefrontal': 'Prefrontal cortex',
      'status.regions.name.cingulate': 'Cingulate cortex',
      'status.regions.name.medial': 'Medial prefrontal',
      'status.voice.title': 'How you talk',
      'status.voice.closeness': 'Closeness',
      'status.voice.turns': 'Messages heard',
      'status.voice.style': 'How the user talks (measured, not prescribed; closeness decides how far to lean):',
      'status.voice.avg': 'Measured traits (0–1)',
      'status.voice.length': 'Average length',
      'status.voice.lengthValue': '{n} chars',
      'status.voice.mark.laugh': 'laugh',
      'status.voice.mark.emoji': 'emoji',
      'status.voice.mark.exclaim': 'exclaim',
      'status.voice.mark.tilde': 'tilde',
      'status.voice.mark.ellipsis': 'ellipsis',
      'status.voice.mark.particle': 'particles',
      'status.voice.mark.question': 'questions',
      'status.voice.mark.polite': 'polite',
      'status.voice.mark.swear': 'swearing',
      'status.voice.mark.english': 'mixed English',
      'status.embed.title': 'Local embedding',
      'status.embed.ready': 'Installed · {n} vectors',
      'status.embed.cold': 'Installed, not used yet',
      'status.embed.off': 'Off',
      'status.embed.readyHint': 'She finds memories by meaning, not just literal words. Vectors were built on the fly; the first recall is a bit slower.',
      'status.embed.coldHint': 'The model is not loaded yet: it loads the first time she needs to recall by meaning (about 0.4s).',
      'status.embed.offHint': 'Literal + keyword search only. Set the embedding mode back to local to recall by meaning.',
      'status.embed.mode': 'Mode',
      'status.embed.mode.local': 'local bge-small-zh',
      'status.embed.mode.cloud': 'local bge-small-zh (cloud means the same)',
      'status.embed.mode.off': 'model not loaded',
      'status.embed.floor': 'Floor',
      'status.embed.broken': 'Failed to load: {why}',
      'status.model.title': 'Rules or model',
      'status.model.connected': 'Model connected',
      'status.model.rulesOnly': 'Rules only',
      'status.model.connectedHint': 'These paths are done by the model; the numbers are how many times it actually ran.',
      'status.model.rulesOnlyHint': 'Everything runs on rules right now: without a model, association / meaning / retell / reappraise only have an entry point, and reappraise will not write a new view.',
      'status.model.judge': 'Feelings',
      'status.model.related': 'Association',
      'status.model.meaning': 'Meaning',
      'status.model.retell': 'Retell',
      'status.model.reframe': 'Reappraise',
      'status.model.byRules': 'rules ({n})',
      'status.model.byModel': 'model ({n})',
      'status.psyche.title': 'Character',
      'status.psyche.note': 'No preset personality axes: who she is shows in what she cares about and how she tends to act.',
      'status.psyche.closeness': 'With you',
      'status.psyche.cares': 'Cares about',
      'status.psyche.caresNone': 'Nothing she cares about yet.',
      'status.psyche.good': 'Mostly feels good to her',
      'status.psyche.bad': 'Mostly feels bad to her',
      'status.psyche.mixed': 'Has felt both',
      'status.psyche.habits': 'Habits',
      'status.psyche.habitsNone': 'No habits formed yet.',
      'status.self.title': 'Self',
      'status.self.prompt': 'How she sees herself',
      'status.self.agency': 'What she can do',
      'status.self.agencyNone': 'Has not tried yet, so she does not know what she can affect.',
      'status.self.needs': 'What is lacking or too much',
      'status.self.needsNone': 'Nothing felt lacking or excessive.',
      'status.self.need.contact': 'Talking with people',
      'status.self.need.novelty': 'New things',
      'status.self.need.understood': 'Being understood',
      'status.self.know': 'Knowing what she knows',
      'status.self.knowLine': 'When she felt she knew, she was right {right}/{n} times',
      'status.self.knowNone': 'Not checked yet.',
      'status.self.conflicts': 'Something is off',
      'status.self.conflictsNone': 'Nothing is off.',
      'status.self.novelty': 'Novelty',

      'settings.loading': 'Reading configuration…',
      'settings.unavailable': 'The engine is not loaded, so there is no configuration to show.',
      'settings.saved': 'Saved.',
      'settings.features.title': 'Feature switches',
      'settings.features.engine': 'Engine master switch',
      'settings.features.muse': 'Inner loop (self-waking)',
      'settings.features.speak': 'Speak proactively',
      'settings.features.sleep': 'Sleep consolidation',
      'settings.features.feel': 'Feel emotions',
      'settings.features.inject': 'Inject state into sessions',
      'settings.features.evolution': 'Self evolution',
      'settings.features.evolution.hint': 'High risk: once on, she can edit her own code',
      'settings.windows.title': 'Time windows',
      'settings.windows.quiet': 'Quiet hours',
      'settings.windows.speak': 'Speaking hours',
      'settings.windows.deepTidy': 'Deep tidy hour',
      'settings.budget.title': 'Budget',
      'settings.budget.dailyLimit': 'Daily call limit',
      'settings.budget.writeGate': 'Write gate',
      'settings.governance.title': 'Governance',
      'settings.governance.review': 'Review & ruling',
      'settings.governance.audit': 'Audit chain',
      'settings.governance.encryption': 'Encryption',
      'settings.secret.title': 'Secret',
      'settings.secret.label': 'API key',
      'settings.secret.configured': 'Configured',
      'settings.secret.missing': 'Not configured',
      'settings.secret.masked': 'Current value',
      'settings.secret.placeholder': 'Paste the key',
      'settings.secret.submit': 'Save',
      'settings.secret.saved': 'Key saved.',
      'status.notebook.title': 'Notebook',
      'status.notebook.none': '(nothing written yet)',
      'status.notebook.chars': '{n} chars',
      'status.paintings.title': 'Paintings',
      'status.paintings.none': '(nothing painted yet)',
      'status.paintings.noPreview': 'The image data lives in the engine; no preview here',
      'status.tools.title': 'Tools',
      'status.tools.image': 'Drawing',
      'status.tools.search': 'Search',
      'status.tools.imageReady': 'Ready',
      'status.tools.imageOff': 'Switched off',
      'status.tools.imageMissing': 'Not set up, so it will not draw',
      'status.tools.searchTavily': 'Tavily',
      'status.tools.searchFree': 'Free (empty results)',

      'status.retention.title': 'Log cleanup',
      'status.retention.on': 'On',
      'status.retention.off': 'Off',
      'status.retention.last': 'Last cleanup',
      'status.retention.never': 'Never run',
      'status.retention.ago': '{t} ago',
      'status.retention.purged': 'Removed {n}',
      'status.retention.nothing': 'Nothing to clean',
      'status.retention.size': 'Database',
      'status.retention.snapshots': 'Snapshots',
      'status.retention.keep': 'Keep {d} days',
      'status.retention.forever': 'Never cleaned',
      'status.retention.kind.events': 'Event stream',
      'status.retention.kind.evidence': 'Cause evidence (digested)',
      'status.retention.kind.review': 'Review tickets (decided)',
      'status.retention.kind.audit': 'Audit chain (compacted, not deleted)',
      'status.retention.kind.contextual': 'Episodic records (consolidated)',

      'settings.retention.title': 'Log cleanup',
      'settings.retention.enabled': 'Periodic cleanup',
      'settings.retention.hint': 'At most once a day; only digested / silenced records; knowledge and self layers are never touched; the audit chain is compacted, not deleted; 0 days = never clean that kind',
      'settings.retention.days': '{kind} (days)',

      'settings.image.title': 'Drawing',
      'settings.image.enabled': 'Allow drawing',
      'settings.image.hint': 'Without a working API she simply does not draw, no errors',
      'settings.image.provider': 'Service',
      'settings.image.endpoint': 'API endpoint',
      'settings.image.endpointPlaceholder': 'https://…/v1',
      'settings.image.model': 'Model',
      'settings.image.key': 'Drawing key',
      'settings.search.title': 'Search',
      'settings.search.hint': 'Without a key it falls back to free (empty results), no errors; the key is separate from the main chat',
      'settings.search.provider': 'Service',
      'settings.search.endpoint': 'API endpoint (blank = default)',
      'settings.search.key': 'Search key',
      'settings.model.title': 'Model (the mind that reads feelings)',
      'settings.model.enabled': 'Connect the model',
      'settings.model.hint': 'When connected, sarcasm, probing and subtext are read by the model; supports custom channels, custom request URLs and headers, model discovery, and test calls before saving.',
      'settings.model.endpoint': 'Custom request URL (API endpoint)',
      'settings.model.endpointPlaceholder': 'https://…/v1 (blank = default)',
      'settings.model.name': 'Model name',
      'settings.model.namePlaceholder': 'e.g. claude-sonnet-5.5',
      'settings.model.pick': 'Pick from configured models…',
      'settings.model.current': 'Current: {model}',
      'settings.model.none': '(no model list; fill in below manually)',
      'settings.model.timeout': 'Timeout (ms)',
      'settings.model.maxTokens': 'Max output per call (tokens)',
      'settings.model.temperature': 'Temperature (0–2)',
      'settings.model.conn.online': 'Connected · Model active',
      'settings.model.conn.offline': 'Disconnected · Rules only',
      'settings.model.channel': 'API channel',
      'settings.model.channel.custom': 'Custom API channel',
      'settings.model.channel.hostPrefix': 'Host · ',
      'settings.model.channel.savedPrefix': 'Custom · ',
      'settings.model.channel.name': 'Channel name',
      'settings.model.channel.namePlaceholder': 'e.g. OpenCode Go #2 / Custom Gateway',
      'settings.model.channel.add': '+ Save as channel',
      'settings.model.channel.remove': 'Delete channel',
      'settings.model.apiKey': 'API key (main key)',
      'settings.model.apiKeyPlaceholder': 'Paste new key (leave blank to keep saved key)',
      'settings.model.headers': 'Custom headers',
      'settings.model.headers.add': '+ Add header',
      'settings.model.headers.batch': 'Batch paste',
      'settings.model.headers.batchApply': 'Parse & apply',
      'settings.model.headers.batchHint': 'One Header: Value per line, or paste a JSON object',
      'settings.model.headers.keyPlaceholder': 'Header name (e.g. X-Custom-Auth)',
      'settings.model.headers.valPlaceholder': 'Header value',
      'settings.model.headers.empty': 'No extra headers (sends Content-Type and Authorization by default)',
      'settings.model.fetchModels': '↻ Fetch models',
      'settings.model.fetchingModels': 'Fetching…',
      'settings.model.fetchedCount': 'Fetched {n} models',
      'settings.model.group.fetched': '── Fetched from current endpoint ──',
      'settings.model.group.host': '── Existing host models ──',
      'settings.model.testCall': '⚡ Test call',
      'settings.model.testingCall': 'Testing…',
      'settings.model.testOk': 'Test passed ({ms}ms) · Reply: "{reply}"',
      'settings.model.testFail': 'Test call failed: {reason}',
      'settings.model.saveConnect': '✓ Test & Save Connection',
      'settings.model.saveConnectReady': '✓ Save & Connect Now',
      'settings.model.connecting': 'Connecting…',
      'settings.model.connectedOk': 'Model connected and saved ({ms}ms)!',
      'settings.model.connectFail': 'Saved, but connection failed: {reason}',
      'settings.field.save': 'Save',
      'settings.confirm.accept': 'I understand',
      'settings.confirm.cancel': 'Cancel',
      'settings.confirm.selfEvolutionEnabled.title': 'Turn on self evolution?',
      'settings.confirm.selfEvolutionEnabled.body': 'Once on, she can modify her own code. Changes stay under review and audit, but the risk is real. Are you sure?',
      'settings.confirm.reviewEnabled.title': 'Turn off review & ruling?',
      'settings.confirm.reviewEnabled.body': 'Memory writes stop being checked by a reviewer, so the governance chain weakens. Turn it off?',
      'settings.confirm.auditEnabled.title': 'Turn off the audit chain?',
      'settings.confirm.auditEnabled.body': 'Changes leave no verifiable record, so mistakes cannot be traced back. Turn it off?',
      'tab.status.vitals': 'Vitals & Mood',
      'tab.status.brain': 'Brain & Net',
      'tab.status.self': 'Mind & Self',
      'tab.status.vault': 'Vault & Log',
      'tab.settings.core': 'Core & Clock',
      'tab.settings.ai': 'Model & Tools',
      'tab.settings.gov': 'Gov & Cleanup',
      'tab.settings.keys': 'Keys & Secrets',
      'hud.pulse': 'PULSE / activity',
      'hud.matrix': 'NEURON MATRIX / array',
      'hud.ring.energy': 'Energy',
      'hud.ring.sleepy': 'Sleepy',
      'hud.ring.strain': 'Strain',
      'hud.ring.mood': 'Mood',
      'hud.QuickSleep': 'Sleep',
      'hud.QuickWake': 'Wake',
      'hud.act.pat': 'Pat',
      'hud.act.poke': 'Poke',
      'hud.act.feed': 'Feed',
    }

    // ---- 样式 ----
    // 不用 CSS module：没有构建期换类名这一步。
    // 类名统一 lx- 前缀，避免和宿主、别的插件撞名。
    const STYLE_ID = 'lianxi-panel-styles'
    const CSS = `
/* 鲢汐面板样式：仿生遥测仪 + 情绪主题联动（--lx-mood-hue 动态共振）+ 分屏按钮矩阵。
   不用 CSS module：没有构建期换类名这一步。类名统一 lx- 前缀，避免和宿主、别的插件撞名。 */
/* 像素灯屏脸的灯色（照虚穹枢 face.js 的四档 + 三种点缀色）。定义在 :root 上，face.js 从 documentElement 读。 */
:root{
  --face-bg:#050505; --face-off:#141414; --face-dim:#3c3c3c; --face-mid:#8e8e8e; --face-on:#f2f2f2;
  --face-hot:#ff5c8a; --face-warn:#ffc857; --face-ok:#5cffa3;
  --face-sea:#729eff; --face-deep:#465a9a; --face-aqua:#63e5ee;
}
.lx-main,.lx-page{
  --lx-bg:#f8f9f7; --lx-surface:#ffffff; --lx-ink:#1e2622; --lx-muted:#6c7770; --lx-line:#e2e8e3;
  --lx-soft:#edf2ee; --lx-accent:#2e6b4e; --lx-accent-soft:#e6f0ea; --lx-danger:#c2453a;
  --lx-warn:#c87a1c; --lx-shadow:0 18px 65px #17221b14;
  --lx-scrim:#121b1570; --lx-thumb-shadow:0 1px 3px #0003;
  --lx-well:#0b0e0c; --lx-well-line:#222a25; --lx-well-dim:#242c27; --lx-well-mid:#54635a;
  --lx-well-hi:#5cffa3; --lx-well-warn:#ffc857; --lx-well-hot:#ff5c8a; --lx-well-text:#d8e2dc;
  --lx-mood-color:#2e6b4e; --lx-mood-soft:#e6f0ea; --lx-mood-glow:#2e6b4e26;
  --lx-cut-mask:repeating-linear-gradient(to right,#000 0 5px,transparent 5px 7px);
}
/* 情绪主题联动：整个面板的主色、光晕、选中胶囊随她此刻主导情绪/心境/睡眠状态实时共振 */
.lx-page[data-lianxi-mood=joy]{--lx-mood-color:#1e8a5e;--lx-mood-soft:#e2f5ec;--lx-mood-glow:#1e8a5e2e;--lx-accent:#1e8a5e;--lx-accent-soft:#e2f5ec}
.lx-page[data-lianxi-mood=warm]{--lx-mood-color:#c46238;--lx-mood-soft:#faece6;--lx-mood-glow:#c462382e;--lx-accent:#c46238;--lx-accent-soft:#faece6}
.lx-page[data-lianxi-mood=hot]{--lx-mood-color:#c24136;--lx-mood-soft:#fae8e6;--lx-mood-glow:#c241362e;--lx-accent:#c24136;--lx-accent-soft:#fae8e6}
.lx-page[data-lianxi-mood=sad]{--lx-mood-color:#3b6e8c;--lx-mood-soft:#e6eff5;--lx-mood-glow:#3b6e8c2e;--lx-accent:#3b6e8c;--lx-accent-soft:#e6eff5}
.lx-page[data-lianxi-mood=think]{--lx-mood-color:#5b548a;--lx-mood-soft:#eceaf6;--lx-mood-glow:#5b548a2e;--lx-accent:#5b548a;--lx-accent-soft:#eceaf6}
.lx-page[data-lianxi-mood=asleep]{--lx-mood-color:#5c6670;--lx-mood-soft:#ebedef;--lx-mood-glow:#5c667024;--lx-accent:#5c6670;--lx-accent-soft:#ebedef}

@keyframes lxPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.45;transform:scale(.88)}}
@keyframes lxSpin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes lxFadeIn{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:translateY(0)}}

.lx-page{
  display:flex;flex-direction:column;gap:12px;padding:14px 16px 28px;
  background:radial-gradient(120% 240px at 50% 0%,var(--lx-mood-soft),transparent 72%),var(--lx-bg);
  color:var(--lx-ink);
  font-family:Inter,"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  font-size:13px;line-height:1.55;color-scheme:light;
  min-height:100%;box-sizing:border-box;
  transition:background .45s ease;
}
.lx-main{height:100%;overflow:auto;background:var(--lx-bg)}
.lx-main .lx-page{max-width:880px;margin:0 auto;padding:22px 26px 40px}

/* 顶部抬头与状态芯片条 */
.lx-page-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:8px;border-bottom:1px solid var(--lx-line)}
.lx-page-title{display:flex;align-items:baseline;gap:8px;min-width:0}
.lx-page-title h1{margin:0;font-size:17px;font-weight:700;letter-spacing:-.3px;color:var(--lx-ink)}
.lx-page-title small{color:var(--lx-mood-color);font-size:10px;font-weight:600;letter-spacing:1.4px;text-transform:uppercase;font-family:ui-monospace,Consolas,monospace}
.lx-conn{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:500;color:var(--lx-muted);padding:2px 8px;border-radius:99px;background:var(--lx-surface);border:1px solid var(--lx-line)}
.lx-conn:before{content:"";width:6px;height:6px;border-radius:50%;background:var(--lx-muted)}
.lx-conn[data-lianxi-conn=online]{color:var(--lx-mood-color);border-color:var(--lx-mood-color)}
.lx-conn[data-lianxi-conn=online]:before{background:var(--lx-mood-color);animation:lxPulse 2.4s ease-in-out infinite}
.lx-conn[data-lianxi-conn=offline]{color:var(--lx-danger);border-color:var(--lx-danger)}
.lx-conn[data-lianxi-conn=offline]:before{background:var(--lx-danger)}

.lx-topbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 10px;border:1px solid var(--lx-line);border-radius:8px;background:var(--lx-surface);box-shadow:0 2px 10px var(--lx-mood-glow)}
.lx-topbar .lx-chip{padding:2px 7px;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;border-radius:4px;background:var(--lx-bg)}
.lx-topbar .lx-chip b{color:var(--lx-muted);font-weight:600;letter-spacing:.4px}
.lx-dot{width:7px;height:7px;border-radius:50%;background:var(--lx-mood-color);box-shadow:0 0 6px var(--lx-mood-color);animation:lxPulse 2.2s infinite}
.lx-chip[data-state=asleep] .lx-dot{background:var(--lx-muted);box-shadow:none;animation:none}
.lx-clock{margin-left:auto;font-family:ui-monospace,Consolas,monospace;font-size:12px;font-weight:600;color:var(--lx-ink);font-variant-numeric:tabular-nums}

/* 像素灯屏脸 + FUI 微切角 + 实时生命脉搏波形条 */
.lx-face-stage{position:relative;display:flex;flex-direction:column;border-radius:10px;overflow:hidden;border:1px solid var(--lx-well-line);background:var(--lx-well);box-shadow:0 8px 24px var(--lx-mood-glow)}
.lx-face-stage:before,.lx-face-stage:after{content:"";position:absolute;width:8px;height:8px;pointer-events:none;z-index:2;border:1.5px solid var(--lx-well-warn)}
.lx-face-stage:before{left:6px;top:6px;border-right:0;border-bottom:0}
.lx-face-stage:after{right:6px;top:6px;border-left:0;border-bottom:0}
.lx-face-canvas{display:block;width:100%;height:auto;max-height:220px;object-fit:contain;image-rendering:pixelated;background:var(--face-bg)}
.lx-face-canvas[aria-disabled=false]{cursor:pointer;touch-action:manipulation}
.lx-face-canvas:focus-visible{outline:2px solid var(--face-aqua);outline-offset:-3px}
.lx-face-box{display:flex;flex-direction:column;gap:0}
.lx-face-hud{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 11px;background:var(--lx-well);border-top:1px solid var(--lx-well-line);color:var(--lx-well-text)}
.lx-face-caption{margin:0;color:var(--lx-well-text);font-size:11.5px;font-weight:500;display:flex;align-items:center;gap:6px}
.lx-face-mood-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:4px;font-size:10.5px;font-family:ui-monospace,Consolas,monospace;background:var(--lx-well-dim);color:var(--lx-well-hi);border:1px solid var(--lx-well-line)}
.lx-wave-bar{display:flex;align-items:center;gap:8px;height:24px;padding:0 11px;background:var(--lx-well);border-top:1px solid var(--lx-well-line)}
.lx-wave-label{flex:0 0 auto;font-family:ui-monospace,Consolas,monospace;font-size:9px;letter-spacing:1.2px;color:var(--lx-well-mid);text-transform:uppercase}
.lx-wave-canvas{flex:1;min-width:0;height:15px;display:block}
.lx-face-actions{display:flex;align-items:center;gap:5px}
.lx-mini-btn{border:1px solid var(--lx-well-line);background:var(--lx-well-dim);color:var(--lx-well-text);border-radius:4px;padding:2px 7px;font-size:10px;cursor:pointer;font-family:inherit;transition:border-color .15s,color .15s}
.lx-mini-btn:hover{border-color:var(--lx-well-hi);color:var(--lx-well-hi)}

/* 分屏切换导航按钮条（告别长墙上下滑动，点按钮直接切屏） */
.lx-deck-nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(64px,1fr));gap:4px;padding:4px;background:var(--lx-soft);border:1px solid var(--lx-line);border-radius:9px;position:sticky;top:4px;z-index:4;box-shadow:0 2px 8px var(--lx-mood-glow)}
.lx-deck-btn{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;padding:6px 4px;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--lx-muted);cursor:pointer;font:inherit;transition:all .16s ease}
.lx-deck-btn:hover{color:var(--lx-ink);background:var(--lx-surface)}
.lx-deck-btn[aria-selected=true]{background:var(--lx-surface);color:var(--lx-mood-color);border-color:var(--lx-mood-color);box-shadow:0 1px 4px var(--lx-mood-glow);font-weight:600}
.lx-deck-no{font-family:ui-monospace,Consolas,monospace;font-size:9.5px;letter-spacing:.8px;opacity:.75}
.lx-deck-label{font-size:11.5px;line-height:1.2;white-space:nowrap}
.lx-deck-pane{display:flex;flex-direction:column;gap:11px;animation:lxFadeIn .18s ease-out}
.lx-deck-pane[hidden]{display:none !important}

/* 四圆环动态仪表盘（精力、困意、脑疲劳、心境，照虚穹枢 SVG 分段切口环） */
.lx-rings{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;padding:10px 8px;background:var(--lx-surface);border:1px solid var(--lx-line);border-radius:9px}
.lx-ring{display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0}
.lx-ring-dial{position:relative;width:100%;max-width:56px;aspect-ratio:1}
.lx-ring-dial:before{content:"";position:absolute;inset:-3px;border-radius:50%;border:1px dashed var(--lx-line);pointer-events:none;animation:lxSpin 38s linear infinite}
.lx-ring[data-tone=warn] .lx-ring-dial:before{border-color:var(--lx-warn)}
.lx-ring[data-tone=danger] .lx-ring-dial:before{border-color:var(--lx-danger)}
.lx-ring-svg{width:100%;height:100%;display:block;transform:rotate(-90deg)}
.lx-ring-svg circle{fill:none;stroke-width:4.5}
.lx-ring-trk{stroke:var(--lx-soft)}
.lx-ring-arc{stroke:var(--lx-mood-color);transition:stroke-dasharray .55s cubic-bezier(.2,.8,.2,1),stroke .3s}
.lx-ring[data-tone=ok] .lx-ring-arc{stroke:var(--lx-accent)}
.lx-ring[data-tone=warn] .lx-ring-arc{stroke:var(--lx-warn)}
.lx-ring[data-tone=danger] .lx-ring-arc{stroke:var(--lx-danger)}
.lx-ring-cut{stroke:var(--lx-surface);stroke-width:6;stroke-dasharray:.9 4.1}
.lx-ring-val{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Consolas,monospace;font-size:12px;font-weight:600;color:var(--lx-ink);font-variant-numeric:tabular-nums}
.lx-ring-val small{font-size:8.5px;color:var(--lx-muted);margin-left:1px}
.lx-ring-key{font-size:10.5px;color:var(--lx-muted);letter-spacing:.3px;white-space:nowrap}

/* 神经元 24 列动态闪烁矩阵（照虚穹枢 .grid-act） */
.lx-matrix-box{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:8px;background:var(--lx-well);border:1px solid var(--lx-well-line);color:var(--lx-well-text)}
.lx-matrix-head{display:flex;align-items:center;justify-content:space-between;font-family:ui-monospace,Consolas,monospace;font-size:10px;letter-spacing:.8px;color:var(--lx-well-mid)}
.lx-matrix-head b{color:var(--lx-well-text);font-weight:600}
.lx-matrix-grid{display:grid;grid-template-columns:repeat(24,minmax(0,1fr));gap:2px;padding:4px 0}
.lx-matrix-cell{aspect-ratio:1;border-radius:1px;background:var(--lx-well-dim);transition:background .35s ease,transform .2s ease}
.lx-matrix-cell[data-lv="1"]{background:var(--lx-well-mid)}
.lx-matrix-cell[data-lv="2"]{background:var(--lx-well-hi);box-shadow:0 0 4px var(--lx-well-hi)}
.lx-matrix-cell[data-lv="3"]{background:var(--lx-well-warn);box-shadow:0 0 5px var(--lx-well-warn);animation:lxPulse 1.6s infinite}
.lx-matrix-cell[data-lv="4"]{background:var(--lx-well-hot);box-shadow:0 0 6px var(--lx-well-hot);animation:lxPulse 1.1s infinite}

/* 鲢汐外壳：虚穹枢那样的自包含排布（顶栏 + 编号左导航 + 主区） */
.lx-shell-root{height:100%;overflow:auto;background:var(--lx-bg)}
.lx-shell{display:flex;flex-direction:column;min-height:100%}
.lx-shell-top{display:flex;align-items:center;gap:16px;padding:12px 16px;border-bottom:1px solid var(--lx-line);background:var(--lx-surface);position:sticky;top:0;z-index:5}
.lx-shell-top .lx-topbar{border:0;background:transparent;padding:0;flex:1;box-shadow:none}
.lx-shell-brand{display:flex;align-items:baseline;gap:8px;font-size:16px;font-weight:600;white-space:nowrap;color:var(--lx-ink)}
.lx-shell-brand i{font-style:normal;color:var(--lx-muted);font-size:11px;letter-spacing:1px}
.lx-shell-body{display:flex;flex:1;min-height:0}
.lx-shell-nav{width:186px;flex:0 0 auto;display:flex;flex-direction:column;gap:2px;padding:14px 10px;border-right:1px solid var(--lx-line);background:var(--lx-surface)}
.lx-shell-nav-label{font-size:10px;letter-spacing:1px;color:var(--lx-muted);padding:0 8px 8px;text-transform:uppercase}
.lx-shell-nav-label span{color:var(--lx-ink);font-weight:600}
.lx-shell-nav-item{display:flex;align-items:baseline;gap:8px;padding:7px 9px;border:0;border-radius:6px;background:transparent;color:var(--lx-muted);cursor:pointer;text-align:left;font:inherit}
.lx-shell-nav-item:hover{background:var(--lx-soft);color:var(--lx-ink)}
.lx-shell-nav-item.lx-is-active{background:var(--lx-mood-soft);color:var(--lx-mood-color)}
.lx-shell-nav-item .lx-no{font-family:ui-monospace,Consolas,monospace;font-size:11px;opacity:.65}
.lx-shell-nav-item .lx-en{font-size:11px;letter-spacing:.6px;font-weight:600}
.lx-shell-nav-item small{font-size:11px;opacity:.85}
.lx-shell-main{flex:1;min-width:0;overflow:auto;background:var(--lx-bg)}

/* 分区：紧凑仪器板，左侧带情绪联动细标尺 */
.lx-section{display:flex;flex-direction:column;gap:8px;background:var(--lx-surface);border:1px solid var(--lx-line);border-left:2.5px solid var(--lx-mood-color);border-radius:8px;padding:12px 14px;transition:border-color .35s ease}
.lx-section-title{margin:0;font-size:12.5px;font-weight:600;letter-spacing:.03em;color:var(--lx-ink);display:flex;align-items:center;justify-content:space-between}
.lx-sub{margin:0;color:var(--lx-muted);font-size:11.5px;line-height:1.65}
.lx-prose{margin:0;padding:8px 10px;border-radius:6px;background:var(--lx-bg);border:1px solid var(--lx-line);font-size:11.5px;line-height:1.75;color:var(--lx-ink);white-space:pre-wrap;overflow-wrap:anywhere}
.lx-hint{color:var(--lx-muted);font-size:11px}
.lx-warn{color:var(--lx-warn);font-size:11.5px;font-weight:600}

/* 数字卡 */
.lx-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(80px,1fr));gap:0;border:1px solid var(--lx-line);border-radius:7px;overflow:hidden;background:var(--lx-bg)}
.lx-card{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-right:1px solid var(--lx-line);min-width:0}
.lx-card:last-child{border-right:0}
.lx-card-value{font-family:ui-monospace,Consolas,monospace;font-size:20px;font-weight:600;letter-spacing:-.5px;line-height:1.1;color:var(--lx-mood-color);font-variant-numeric:tabular-nums}
.lx-card-label{font-size:10px;color:var(--lx-muted)}

/* 一行状态 */
.lx-stat-line{display:flex;align-items:center;gap:8px;font-size:12px;padding:5px 0;border-bottom:1px dashed var(--lx-line)}
.lx-stat-line:last-child{border-bottom:0}
.lx-stat-label{color:var(--lx-muted)}
.lx-stat-value{color:var(--lx-ink);font-weight:500;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.lx-stat-value:not(:last-child){margin-right:6px}

/* 列表项 */
.lx-list{display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
.lx-item{display:flex;flex-direction:column;gap:5px;padding:8px 0;border-bottom:1px dashed var(--lx-line)}
.lx-item:last-child{border-bottom:0}
.lx-item-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.lx-item-text{font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.lx-item-meta{flex:0 0 auto;color:var(--lx-muted);font-family:ui-monospace,Consolas,monospace;font-size:10px;font-variant-numeric:tabular-nums}
.lx-item-dim{opacity:.52}

/* 分段刻度条（照虚穹枢 5px 实 / 2px 虚 mask 精密刻度读数） */
.lx-bars{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.lx-bar-row{display:grid;grid-template-columns:72px 1fr 42px;align-items:center;gap:8px}
.lx-bar-label{font-size:11.5px;color:var(--lx-ink);font-weight:500;overflow-wrap:anywhere}
.lx-bar-track{position:relative;display:block;height:6px;border-radius:1px;background:var(--lx-soft);-webkit-mask-image:var(--lx-cut-mask);mask-image:var(--lx-cut-mask);overflow:hidden}
.lx-bar-fill{position:absolute;inset:0 auto 0 0;background:var(--lx-mood-color);transition:width .4s cubic-bezier(.2,.8,.2,1),background .3s}
.lx-bar-fill[data-tone=ok]{background:var(--lx-accent)}
.lx-bar-fill[data-tone=warn]{background:var(--lx-warn)}
.lx-bar-fill[data-tone=danger]{background:var(--lx-danger)}
.lx-bar-fill[data-tone=muted]{background:var(--lx-muted)}
.lx-bar-value{text-align:right;font-family:ui-monospace,Consolas,monospace;font-size:10.5px;color:var(--lx-muted);font-variant-numeric:tabular-nums}
.lx-meter{display:grid;grid-template-columns:72px 1fr 42px;align-items:center;gap:8px}
.lx-meter-label{font-size:11.5px;color:var(--lx-muted);overflow-wrap:anywhere}
.lx-bipolar{position:relative;display:block;height:6px;border-radius:1px;background:var(--lx-soft);overflow:hidden}
.lx-bipolar:after{content:"";position:absolute;left:50%;top:0;bottom:0;width:1.5px;background:var(--lx-ink);opacity:.45}
.lx-bipolar-fill{position:absolute;top:0;bottom:0;background:var(--lx-mood-color);-webkit-mask-image:var(--lx-cut-mask);mask-image:var(--lx-cut-mask);transition:width .4s,left .4s}
.lx-bipolar-fill[data-tone=ok]{background:var(--lx-accent)}
.lx-bipolar-fill[data-tone=danger]{background:var(--lx-danger)}
.lx-face{display:flex;align-items:center;justify-content:center;width:76px;height:76px;border-radius:50%;margin:0 auto;background:var(--lx-soft);border:1px solid var(--lx-line)}
.lx-face-glyph{font-size:34px;line-height:1}

/* 标签与状态徽标 */
.lx-chips{display:flex;flex-wrap:wrap;gap:5px;margin:0;padding:0;list-style:none}
.lx-chip{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border:1px solid var(--lx-line);border-radius:4px;background:var(--lx-bg);font-size:10.5px;color:var(--lx-muted)}
.lx-chip[data-tone=warn]{color:var(--lx-warn);border-color:var(--lx-warn);background:var(--lx-surface)}
.lx-chip[data-tone=danger]{color:var(--lx-danger);border-color:var(--lx-danger)}
.lx-chip[data-tone=ok]{color:var(--lx-accent);border-color:var(--lx-accent)}
.lx-chip-count{color:var(--lx-ink);font-family:ui-monospace,Consolas,monospace;font-weight:600}
.lx-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border:1px solid var(--lx-line);border-radius:4px;font-size:10.5px;font-weight:600;color:var(--lx-ink);background:var(--lx-soft)}
.lx-badge[data-tone=ok]{background:var(--lx-accent-soft);color:var(--lx-accent);border-color:var(--lx-accent)}
.lx-badge[data-tone=warn]{background:var(--lx-surface);color:var(--lx-warn);border-color:var(--lx-warn)}
.lx-badge[data-tone=danger]{background:var(--lx-surface);color:var(--lx-danger);border-color:var(--lx-danger)}
.lx-badge[data-tone=idle]{background:var(--lx-soft);color:var(--lx-muted);border-color:var(--lx-line)}

/* 提示块 */
.lx-notice{margin:0;padding:9px 12px;border-radius:6px;background:var(--lx-mood-soft);color:var(--lx-mood-color);font-size:11.5px;line-height:1.65;border:1px solid var(--lx-line)}
.lx-notice[data-lianxi-notice=error]{background:transparent;color:var(--lx-danger);border-color:var(--lx-danger)}
.lx-notice-detail{margin:0;color:var(--lx-muted);font-size:10.5px;line-height:1.7;overflow-wrap:anywhere}

/* 开关 / 行 */
.lx-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px dashed var(--lx-line)}
.lx-row:last-child{border-bottom:0}
.lx-row-label{display:flex;flex-direction:column;gap:2px;font-size:12px;color:var(--lx-ink);min-width:0}
.lx-row-hint{color:var(--lx-muted);font-size:10.5px;line-height:1.55}
.lx-row-note{margin:2px 0 0;font-size:10.5px;color:var(--lx-mood-color);font-family:ui-monospace,Consolas,monospace}
.lx-switch{position:relative;flex:0 0 auto;width:36px;height:20px;border-radius:10px;border:1px solid var(--lx-line);background:var(--lx-soft);padding:0;cursor:pointer;transition:background .15s ease,border-color .15s ease}
.lx-switch[aria-checked=true]{background:var(--lx-mood-color);border-color:var(--lx-mood-color)}
.lx-switch[data-lianxi-switch=danger][aria-checked=true]{background:var(--lx-danger);border-color:var(--lx-danger)}
.lx-switch:disabled{opacity:.45;cursor:wait}
.lx-switch-thumb{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--lx-surface);transition:transform .15s ease;box-shadow:var(--lx-thumb-shadow)}
.lx-switch[aria-checked=true] .lx-switch-thumb{transform:translateX(16px)}
.lx-time-value{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;color:var(--lx-ink);font-variant-numeric:tabular-nums;padding:2px 7px;border-radius:4px;background:var(--lx-bg);border:1px solid var(--lx-line)}

/* 输入 */
.lx-input,.lx-text,.lx-select{border:1px solid var(--lx-line);background:var(--lx-bg);color:var(--lx-ink);border-radius:5px;padding:5px 9px;font:inherit;font-size:12px;outline:none;transition:border-color .15s}
.lx-input{width:88px;text-align:right;font-family:ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums}
.lx-text{flex:1 1 auto;min-width:0;max-width:180px}
.lx-select{max-width:180px}
.lx-secret-input{display:flex;align-items:center;gap:8px;margin-top:4px}
.lx-secret-input .lx-input{flex:1 1 auto;width:auto;text-align:left}
.lx-input:focus,.lx-text:focus,.lx-select:focus{border-color:var(--lx-mood-color);background:var(--lx-surface)}
.lx-masked{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:var(--lx-muted);padding:1px 6px;border-radius:4px;background:var(--lx-bg)}
.lx-button,.lx-button-danger,.lx-button-primary{border:1px solid var(--lx-line);background:var(--lx-surface);color:var(--lx-ink);border-radius:5px;padding:5px 12px;font:inherit;font-size:11.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:all .15s}
.lx-button:hover{border-color:var(--lx-mood-color);color:var(--lx-mood-color)}
.lx-button:disabled,.lx-button-primary:disabled{opacity:.45;cursor:wait}
.lx-button-primary{background:var(--lx-mood-color);color:var(--lx-surface);border-color:var(--lx-mood-color);font-weight:600}
.lx-button-primary:hover{opacity:.92}
.lx-button-danger{color:var(--lx-danger);border-color:var(--lx-danger)}
.lx-button-danger:hover{background:var(--lx-danger);color:var(--lx-surface)}
.lx-btn-xs{padding:3px 8px;font-size:10.5px;border-radius:4px}

/* 模型 API 渠道与请求头工作台 */
.lx-model-conn{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:6px;background:var(--lx-bg);border:1px solid var(--lx-line);font-size:11.5px}
.lx-model-conn[data-conn=online]{background:var(--lx-mood-soft);border-color:var(--lx-mood-color);color:var(--lx-mood-color)}
.lx-model-conn-dot{width:7px;height:7px;border-radius:50%;background:var(--lx-muted);flex:0 0 auto}
.lx-model-conn[data-conn=online] .lx-model-conn-dot{background:var(--lx-mood-color);box-shadow:0 0 6px var(--lx-mood-color);animation:lxPulse 2.2s infinite}
.lx-channel-bar{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:6px;background:var(--lx-bg);border:1px solid var(--lx-line)}
.lx-channel-top{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.lx-channel-actions{display:flex;align-items:center;gap:5px}
.lx-headers-box{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:6px;background:var(--lx-bg);border:1px solid var(--lx-line)}
.lx-headers-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.lx-header-row{display:grid;grid-template-columns:1fr 1fr auto;gap:5px;align-items:center}
.lx-header-row .lx-text{max-width:none;width:100%;padding:4px 7px;font-size:11px;font-family:ui-monospace,Consolas,monospace}
.lx-header-textarea{width:100%;min-height:62px;border:1px solid var(--lx-line);border-radius:5px;background:var(--lx-surface);color:var(--lx-ink);padding:6px 8px;font-family:ui-monospace,Consolas,monospace;font-size:11px;resize:vertical;box-sizing:border-box}
.lx-model-picker-bar{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:6px;background:var(--lx-bg);border:1px solid var(--lx-line)}
.lx-model-picker-bar .lx-select{max-width:none;width:100%}
.lx-model-actions{display:flex;align-items:center;justify-content: flex-end;gap:8px;flex-wrap:wrap;padding-top:6px;border-top:1px dashed var(--lx-line)}
.lx-test-banner{margin:0;padding:8px 10px;border-radius:6px;font-size:11.5px;line-height:1.6;border:1px solid var(--lx-line);background:var(--lx-bg);overflow-wrap:anywhere}
.lx-test-banner[data-test-state=ok]{background:var(--lx-mood-soft);border-color:var(--lx-mood-color);color:var(--lx-mood-color)}
.lx-test-banner[data-test-state=error]{background:transparent;border-color:var(--lx-danger);color:var(--lx-danger)}

/* 折叠（保留 <details> 契约，但做成紧凑无套娃感面板） */
.lx-fold{display:block;background:var(--lx-surface);border:1px solid var(--lx-line);border-left:2.5px solid var(--lx-mood-color);border-radius:8px;padding:0}
.lx-fold>.lx-section-title{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;margin:0;cursor:pointer;list-style:none}
.lx-fold>.lx-section-title::-webkit-details-marker{display:none}
.lx-fold-body{display:flex;flex-direction:column;gap:8px;padding:10px 14px 12px}
.lx-fold[open]>.lx-section-title{border-bottom:1px solid var(--lx-line);background:var(--lx-bg)}

/* 画册 */
.lx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(68px,1fr));gap:7px;margin:0;padding:0;list-style:none}
.lx-thumb{display:block;width:100%;aspect-ratio:1;border-radius:6px;object-fit:cover;background:var(--lx-soft);border:1px solid var(--lx-line)}
.lx-thumb-empty{display:flex;align-items:center;justify-content:center;aspect-ratio:1;border-radius:6px;font-size:18px;background:var(--lx-soft);color:var(--lx-muted);border:1px solid var(--lx-line)}
.lx-voice-style{margin:2px 0 6px;padding:6px 9px;border-radius:5px;background:var(--lx-bg);border-left:2px solid var(--lx-mood-color);font-size:11.5px;color:var(--lx-ink)}

/* 对话框 */
.lx-dialog-backdrop{position:fixed;inset:0;background:var(--lx-scrim);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:40;padding:20px}
.lx-dialog{background:var(--lx-surface);border:1px solid var(--lx-line);border-top:3px solid var(--lx-danger);border-radius:10px;box-shadow:var(--lx-shadow);padding:20px;width:min(420px,92vw);display:flex;flex-direction:column;gap:10px}
.lx-dialog-title{margin:0;font-size:14.5px;font-weight:700}
.lx-dialog-body{margin:0;color:var(--lx-muted);font-size:12px;line-height:1.75}
.lx-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}
`

    function injectStyles() {
      if (typeof document === 'undefined') return
      if (document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]') !== null) return
      const tag = document.createElement('style')
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    // ---- 情绪映射 & 主题联动 ----
    // 13 维情绪（中文键）的表情、语义色档与联动主题模式。
    const EMOTION_META = {
      喜: { face: '😊', tone: 'ok', mood: 'joy' },
      怒: { face: '😠', tone: 'danger', mood: 'hot' },
      忧: { face: '😟', tone: 'warn', mood: 'sad' },
      思: { face: '🤔', tone: 'muted', mood: 'think' },
      悲: { face: '😢', tone: 'danger', mood: 'sad' },
      恐: { face: '😨', tone: 'danger', mood: 'hot' },
      惊: { face: '😲', tone: 'warn', mood: 'warm' },
      羞愧: { face: '😳', tone: 'warn', mood: 'warm' },
      内疚: { face: '😔', tone: 'warn', mood: 'sad' },
      自豪: { face: '😌', tone: 'ok', mood: 'joy' },
      感激: { face: '🥰', tone: 'ok', mood: 'warm' },
      孤单: { face: '🥺', tone: 'muted', mood: 'sad' },
      无聊: { face: '😶', tone: 'muted', mood: 'calm' },
    }

    /** 把旧的 token 名或语义名统一映成面板自己的 data-tone（不再散落 --dsw-alias-*）。 */
    function resolveTone(token) {
      if (!token) return 'brand'
      if (token === 'ok' || token === 'warn' || token === 'danger' || token === 'muted' || token === 'idle') return token
      if (token.includes('success')) return 'ok'
      if (token.includes('warn') || token.includes('warning')) return 'warn'
      if (token.includes('error') || token.includes('danger')) return 'danger'
      if (token.includes('idle')) return 'idle'
      if (token.includes('secondary')) return 'muted'
      return 'brand'
    }

    /** 根据当前状态算出整页联动的主题色情绪档位（joy / warm / hot / sad / think / asleep / calm）。 */
    function moodThemeOf(status, top) {
      if (!status) return 'calm'
      if (status.clock?.asleep === true) return 'asleep'
      if (top && top.value >= 0.12 && top.meta?.mood) return top.meta.mood
      const moodVal = Number(status.emotion?.mood) || 0
      if (moodVal > 0.25) return 'joy'
      if (moodVal < -0.25) return 'sad'
      return 'calm'
    }

    function activeEmotions(dims) {
      if (dims === null || dims === undefined || typeof dims !== 'object') return []
      return Object.keys(dims)
        .filter((dim) => typeof dims[dim] === 'number' && dims[dim] > 0 && dim in EMOTION_META)
        .map((dim) => ({ dim, value: dims[dim], meta: EMOTION_META[dim] }))
        .sort((a, b) => b.value - a.value)
    }

    function dominantEmotion(dims) {
      const active = activeEmotions(dims)
      return active.length === 0 ? null : active[0]
    }

    /** 引擎 status → 脸（face.js）要的那份「心理状态」。只读映射，不改引擎。 */
    function facePsyche(status) {
      const emo = (status && status.emotion && status.emotion.dims) || {}
      const chem = (status && status.neurochem && status.neurochem.levels) || {}
      const clock = (status && status.clock) || {}
      return {
        emotions: Object.entries(emo).map(([name, value]) => ({ name, value: Number(value) || 0 })),
        mood: Number(status?.emotion?.mood) || 0,
        body: {
          // 鲢汐没有直接的「精力 0~1」字段：用专注度 focus 近似（1 = 有精神，影响眼皮耷不耷）
          energy: Number(clock.focus ?? 1),
          sleepiness: Number(clock.sleepiness) || 0,
        },
        chem: { da: chem.da ?? 0.5, ne: chem.ne ?? 0.5, ach: chem.ach ?? 0.5, ht: chem.ht ?? 0.5 },
      }
    }

    /** 实时生命脉搏波形条（照虚穹枢 hud.js 的 wave 频谱，随她的冲动 urge / 情绪 / 睡眠实时跳动）。 */
    function createPulseWave(canvas) {
      if (!canvas || typeof canvas.getContext !== 'function') return { update() {}, destroy() {} }
      const g = canvas.getContext('2d')
      if (!g) return { update() {}, destroy() {} }
      const BARS = 36
      const amp = new Float32Array(BARS)
      const st = { asleep: false, urge: 0.2, mood: 0, busy: false, hot: false }
      let stopped = false
      let last = 0
      const reduce = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false }

      function tick(now) {
        if (stopped) return
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(tick)
        if (now - last < 45) return
        const dt = Math.min(0.2, (now - last) / 1000 || 0.045)
        last = now
        const w = canvas.width || 220
        const h = canvas.height || 18
        g.clearRect(0, 0, w, h)
        const baseLevel = st.asleep ? 0.06 : Math.min(1, 0.18 + st.urge * 0.65 + (st.busy ? 0.35 : 0))
        const gap = 2
        const bw = Math.max(1.5, (w - gap * (BARS - 1)) / BARS)
        const mid = h / 2
        for (let i = 0; i < BARS; i++) {
          const x = i / (BARS - 1)
          const env = Math.sin(Math.PI * x) ** 0.65
          const osc = 0.5 + 0.5 * Math.sin(now / (st.busy ? 65 : 110) + i * 0.75) * Math.cos(now / 170 - i * 0.35)
          const target = reduce.matches ? baseLevel * env * 0.6 : baseLevel * env * (0.25 + 0.75 * osc)
          amp[i] += (target - amp[i]) * Math.min(1, dt * 14)
          const bh = Math.max(1.5, amp[i] * (h - 2))
          const peak = !st.asleep && amp[i] > 0.55
          g.fillStyle = st.asleep ? '#54635a' : peak ? (st.hot ? '#ff5c8a' : '#ffc857') : '#5cffa3'
          g.globalAlpha = st.asleep ? 0.45 : (0.45 + Math.min(0.55, amp[i]))
          g.fillRect(i * (bw + gap), mid - bh / 2, bw, bh)
        }
        g.globalAlpha = 1
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(tick)
      return {
        update(next) { Object.assign(st, next) },
        destroy() { stopped = true },
      }
    }

    function faceScene({ clock, stage, loop }) {
      if (clock?.asleep) return 'sleep'
      if (stage?.pending > 0 || stage?.current?.source === 'human') return 'listen'
      if (stage?.current) return 'think'
      if (clock?.sleepiness >= 0.7 || (clock?.focus ?? 1) < 0.2) return 'drowsy'
      if (loop?.resting) return 'rest'
      if (loop?.urge >= 0.7) return 'eager'
      return 'idle'
    }

    /** 脸：虚穹枢的像素灯屏（canvas）+ 实时脉搏频谱条 + 哄睡/叫醒快捷交互。 */
    function FacePanel({ status, top, t }) {
      const canvasRef = useRef(null)
      const waveRef = useRef(null)
      const faceRef = useRef(null)
      const pulseRef = useRef(null)
      const prevTopRef = useRef(null)

      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || typeof canvas.getContext !== 'function') return
        const face = createFace(canvas, null, null)
        faceRef.current = face
        const pulse = createPulseWave(waveRef.current)
        pulseRef.current = pulse
        return () => {
          if (faceRef.current) { faceRef.current.destroy(); faceRef.current = null }
          if (pulseRef.current) { pulseRef.current.destroy(); pulseRef.current = null }
        }
      }, [])

      useEffect(() => {
        const face = faceRef.current
        if (!face || !status) return
        face.setPsyche(facePsyche(status))
        const asleep = !!status.clock?.asleep
        face.setScene(faceScene(status))
        const curKey = top ? `${top.dim}:${asleep}` : `calm:${asleep}`
        if (prevTopRef.current !== null && prevTopRef.current !== curKey) {
          face.flash(top?.meta?.tone === 'danger' ? 'error' : asleep ? 'recall' : 'wake')
        }
        prevTopRef.current = curKey
        if (pulseRef.current) {
          pulseRef.current.update({
            asleep,
            urge: Number(status.loop?.urge) || 0.15,
            mood: Number(status.emotion?.mood) || 0,
            busy: !!status.stage?.current,
            hot: top?.meta?.tone === 'danger',
          })
        }
      }, [status, top])

      const asleep = status?.clock?.asleep === true
      const toggleSleep = () => { postJson('/sleep', { asleep: !asleep }) }
      const pokeFace = (event) => {
        if (asleep || !faceRef.current) return
        // object-fit:contain 在宽主区会留黑边。先还原实际灯阵内的相对坐标。
        const canvas = event.currentTarget
        const box = canvas.getBoundingClientRect()
        const scale = Math.min(box.width / canvas.width, box.height / canvas.height)
        if (!scale) return
        const x = (event.clientX - box.left - box.width / 2) / (canvas.width * scale)
        const y = (event.clientY - box.top - box.height / 2) / (canvas.height * scale) + 0.5
        if (Math.abs(x) > 0.5 || y < 0 || y > 1) return
        const gridX = FACE_OX + (x + 0.5) * FACE_W / R
        const gridY = FACE_OY + y * FACE_H / R
        const kind = gridY < 8 ? 'pat' : (Math.abs(gridY - MOUTH_Y) < 3.5 && Math.abs(gridX - FACE_X) < 3.5) || (gridY >= 26.5 && gridY <= 33 && Math.abs(gridX - FACE_X) < 5) ? 'feed' : 'poke'
        faceRef.current.interact(kind, gridX < FACE_X ? -1 : 1)
      }
      const keyFace = (event) => {
        if (asleep || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
        const kind = { '1': 'pat', '2': 'poke', '3': 'feed', Enter: 'poke', ' ': 'poke' }[event.key]
        if (kind) { event.preventDefault(); faceRef.current?.interact(kind) }
      }

      return h('div', { className: 'lx-face-stage' },
        h('div', { className: 'lx-face-box' },
          h('canvas', {
            ref: canvasRef,
            className: 'lx-face-canvas',
            'aria-label': '它的脸',
            role: 'button', tabIndex: asleep ? -1 : 0, 'aria-disabled': asleep,
            'aria-keyshortcuts': '1 2 3', onKeyDown: keyFace,
            onClick: pokeFace,
          }),
          h('div', { className: 'lx-face-hud' },
            h('div', { className: 'lx-face-caption' },
              top === null
                ? t('status.face.calm')
                : t('status.face.dominant', { dim: top.dim, value: top.value.toFixed(2) })),
            h('div', { className: 'lx-face-actions' },
              status?.emotion?.moodText && h('span', { className: 'lx-face-mood-pill' }, status.emotion.moodText),
              !asleep && h('button', {
                type: 'button',
                className: 'lx-mini-btn',
                'data-lianxi-interact': 'pat',
                onClick: () => faceRef.current?.interact('pat', 1),
              }, t('hud.act.pat')),
              !asleep && h('button', {
                type: 'button',
                className: 'lx-mini-btn',
                'data-lianxi-interact': 'poke',
                onClick: () => faceRef.current?.interact('poke', 1),
              }, t('hud.act.poke')),
              !asleep && h('button', {
                type: 'button',
                className: 'lx-mini-btn',
                'data-lianxi-interact': 'feed',
                onClick: () => faceRef.current?.interact('feed', 1),
              }, t('hud.act.feed')),
              h('button', {
                type: 'button',
                className: 'lx-mini-btn',
                onClick: toggleSleep,
              }, asleep ? t('hud.QuickWake') : t('hud.QuickSleep')),
            ),
          ),
          h('div', { className: 'lx-wave-bar' },
            h('span', { className: 'lx-wave-label' }, t('hud.pulse')),
            h('canvas', { ref: waveRef, className: 'lx-wave-canvas', width: 220, height: 16, 'aria-hidden': 'true' }),
          ),
        ),
      )
    }

    /** 四个 SVG 分段切口圆环仪表（精力、困意、脑疲劳、心境，照虚穹枢 ring 系统）。 */
    function VitalRings({ clock, emotion, t }) {
      const focus = clamp01(clock?.focus ?? 1)
      const sleepy = clamp01(clock?.pressure ?? clock?.sleepiness ?? 0)
      const strain = clamp01(clock?.strain ?? clock?.fatigue ?? 0)
      const moodRaw = Math.min(1, Math.max(-1, Number(emotion?.mood) || 0))
      const moodPct = Math.round(((moodRaw + 1) / 2) * 100)
      const items = [
        { key: 'energy', label: t('hud.ring.energy'), pct: Math.round(focus * 100), disp: Math.round(focus * 100), unit: '%', tone: focus < 0.35 ? 'warn' : 'ok' },
        { key: 'sleepy', label: t('hud.ring.sleepy'), pct: Math.round(sleepy * 100), disp: Math.round(sleepy * 100), unit: '%', tone: sleepy > 0.75 ? 'danger' : sleepy > 0.45 ? 'warn' : 'ok' },
        { key: 'strain', label: t('hud.ring.strain'), pct: Math.round(strain * 100), disp: Math.round(strain * 100), unit: '%', tone: strain > 0.7 ? 'danger' : strain > 0.4 ? 'warn' : 'ok' },
        { key: 'mood', label: t('hud.ring.mood'), pct: moodPct, disp: (moodRaw >= 0 ? '+' : '') + moodRaw.toFixed(1), unit: '', tone: moodRaw < -0.25 ? 'danger' : moodRaw > 0.2 ? 'ok' : 'brand' },
      ]
      return h('div', { className: 'lx-rings', 'data-lianxi-rings': true },
        items.map((it) => h('div', { className: 'lx-ring', key: it.key, 'data-tone': it.tone },
          h('div', { className: 'lx-ring-dial' },
            h('svg', { className: 'lx-ring-svg', viewBox: '0 0 48 48', 'aria-hidden': 'true' },
              h('circle', { className: 'lx-ring-trk', cx: 24, cy: 24, r: 20, pathLength: 100 }),
              h('circle', {
                className: 'lx-ring-arc',
                cx: 24, cy: 24, r: 20, pathLength: 100,
                style: { strokeDasharray: `${Math.max(2, it.pct)} 100` },
              }),
              h('circle', { className: 'lx-ring-cut', cx: 24, cy: 24, r: 20, pathLength: 100 }),
            ),
            h('b', { className: 'lx-ring-val' }, String(it.disp), it.unit && h('small', null, it.unit)),
          ),
          h('span', { className: 'lx-ring-key' }, it.label),
        )),
      )
    }

    /** 24 列神经元活跃度动态点阵（照虚穹枢 .grid-act，反映脑区真实发育与热度）。 */
    function NeuronMatrix({ brain, t }) {
      const total = Number(brain?.nodes) || 0
      const tunnels = Number(brain?.tunnels) || 0
      const regions = Array.isArray(brain?.regions) ? brain.regions : []
      const hot = Array.isArray(brain?.hot) ? brain.hot : []
      const CELLS = 48
      const cells = []
      const activeCount = regions.reduce((acc, r) => acc + (r.developed ? (r.count || 1) : 0), 0)
      for (let i = 0; i < CELLS; i++) {
        let lv = 0
        if (i < hot.length * 2) {
          const hNode = hot[Math.floor(i / 2)]
          lv = (hNode?.vigor ?? 0.5) > 0.75 ? 4 : 3
        } else if (total > 0 && i < Math.min(CELLS, Math.max(6, Math.round((activeCount / Math.max(1, total)) * CELLS)))) {
          const r = regions[i % Math.max(1, regions.length)]
          lv = r && r.developed ? ((r.vigor ?? 0.4) > 0.55 ? 2 : 1) : 0
        }
        cells.push(h('i', { key: i, className: 'lx-matrix-cell', 'data-lv': String(lv) }))
      }
      return h('div', { className: 'lx-matrix-box', 'data-lianxi-matrix': true },
        h('div', { className: 'lx-matrix-head' },
          h('span', null, t('hud.matrix')),
          h('b', null, `${total} N · ${tunnels} T`),
        ),
        h('div', { className: 'lx-matrix-grid' }, cells),
      )
    }

    /** 分屏切换按钮栏：每个子界面一个按钮，点击直接切屏，不再长墙上下滑。 */
    function DeckTabs({ tabs, active, onSelect }) {
      return h('nav', { className: 'lx-deck-nav', role: 'tablist' },
        tabs.map((tab, idx) => h('button', {
          key: tab.id,
          type: 'button',
          role: 'tab',
          className: 'lx-deck-btn',
          'aria-selected': active === tab.id,
          'data-lianxi-subtab': tab.id,
          onClick: () => onSelect(tab.id),
        },
        h('span', { className: 'lx-deck-no' }, String(idx + 1).padStart(2, '0')),
        h('span', { className: 'lx-deck-label' }, tab.label))),
      )
    }

    /** 顶栏：醒着/睡着、记忆、隧道、念头、时钟（照虚穹枢顶上的状态 chips）。每个页面顶部都放。 */
    function TopBar({ status, t }) {
      if (status === null || status === undefined) return null
      const clock = status.clock || {}
      const loop = status.loop || {}
      const tunnel = status.tunnel || {}
      const asleep = clock.asleep === true
      const memory = Number(status.memory) || 0
      const nodes = Array.isArray(tunnel.nodes) ? tunnel.nodes.length : 0
      const thoughts = Array.isArray(loop.desires) ? loop.desires.length : 0
      return h('div', { className: 'lx-topbar' },
        h('span', { className: 'lx-chip', 'data-state': asleep ? 'asleep' : 'awake' },
          h('span', { className: 'lx-dot' }), asleep ? t('topbar.asleep') : t('topbar.awake')),
        h('span', { className: 'lx-chip' }, h('b', null, 'MEM'), ' ', memory),
        h('span', { className: 'lx-chip' }, h('b', null, 'TUNNEL'), ' ', nodes),
        h('span', { className: 'lx-chip' }, h('b', null, 'THOUGHT'), ' ', thoughts),
        h('span', { className: 'lx-clock' }, formatHour(clock.hour)),
      )
    }

    /** 鲢汐外壳：虚穹枢那样的自包含排布——顶栏 + 编号左导航 + 主区，模块切换走 React 状态，不靠宿主侧栏。 */
    function LianxiShell({ t }) {
      const [view, setView] = useState('status')
      const [snapshot, setSnapshot] = useState(null)
      useEffect(() => statusHub.subscribe((s) => { setSnapshot(s) }, () => {}), [])

      const VIEWS = [
        { id: 'work', en: 'WORK', zh: t('type.work.label'), body: WorkBody },
        { id: 'status', en: 'STATE', zh: t('type.status.label'), body: StatusBody },
        { id: 'settings', en: 'SETTINGS', zh: t('type.settings.label'), body: SettingsBody },
      ]
      const current = VIEWS.find((v) => v.id === view) || VIEWS[0]

      return h('div', { className: 'lx-shell' },
        h('header', { className: 'lx-shell-top' },
          h('div', { className: 'lx-shell-brand' }, h('b', null, '鲢汐'), h('i', null, '/ LIANXI')),
          h(TopBar, { status: snapshot, t }),
        ),
        h('div', { className: 'lx-shell-body' },
          h('nav', { className: 'lx-shell-nav' },
            h('div', { className: 'lx-shell-nav-label' }, 'MODULES', h('span', null, '// 模块')),
            VIEWS.map((v, i) => h('button', {
              key: v.id,
              type: 'button',
              className: 'lx-shell-nav-item' + (view === v.id ? ' lx-is-active' : ''),
              'aria-pressed': view === v.id,
              onClick: () => setView(v.id),
            },
            h('span', { className: 'lx-no' }, String(i + 1).padStart(2, '0')),
            h('span', { className: 'lx-en' }, v.en),
            h('small', null, v.zh))),
          ),
          h('main', { className: 'lx-shell-main' }, h(current.body, { t })),
        ),
      )
    }

    /** 工作模式：不参与情绪系统的编码工作区。这里写代码、让模型干活，不惊动她的情绪、记忆、性格。 */
    function WorkBody({ t }) {
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState(null)
      const [pending, setPending] = useState(false)
      useEffect(() => statusHub.subscribe((s) => { setSnapshot(s); setError(null) }, (m) => setError(m)), [])

      const workOn = snapshot?.config?.workModeEnabled === true
      const toggle = async (next) => {
        setPending(true)
        const r = await postJson('/config', { patch: { workModeEnabled: next } })
        setPending(false)
        // 立刻反映到页面上（不等下一帧推送）
        if (r.ok === true && r.config) setSnapshot((prev) => (prev === null ? prev : { ...prev, config: r.config }))
      }

      if (snapshot === null) {
        return h('div', { className: 'lx-page', 'data-lianxi-status': 'loading' },
          h(PageHead, { t, part: 'work', conn: error === null ? 'loading' : 'offline' }),
          h('p', { className: 'lx-notice' }, error === null ? t('status.loading') : t('status.unavailable')))
      }

      return h('div', { className: 'lx-page', 'data-lianxi-status': 'ready' },
        h(PageHead, { t, part: 'work', conn: 'online' }),
        h(TopBar, { status: snapshot, t }),
        h('section', { className: 'lx-section' },
          h('h3', { className: 'lx-section-title' }, t('work.title')),
          h('p', { className: 'lx-sub' }, t('work.hint')),
          h('ul', { className: 'lx-list' },
            [t('work.li1'), t('work.li2'), t('work.li3')].map((text) => h('li', { className: 'lx-row', key: text }, text)),
          ),
        ),
        h('section', { className: 'lx-section' },
          h('h3', { className: 'lx-section-title' }, t('work.switch.title')),
          h(SwitchRow, {
            label: t('work.switch.label'),
            hint: t('work.switch.hint'),
            checked: workOn,
            disabled: pending,
            onChange: toggle,
          }),
        ),
        h('section', { className: 'lx-section' },
          h('h3', { className: 'lx-section-title' }, t('work.status.title')),
          h('p', { className: 'lx-notice', 'data-lianxi-notice': workOn ? 'ok' : 'info' },
            workOn ? t('work.switch.on') : t('work.switch.off')),
        ),
      )
    }

    function dayPhase(hour) {
      if (hour >= 5 && hour < 8) return 'dawn'
      if (hour >= 8 && hour < 12) return 'morning'
      if (hour >= 12 && hour < 14) return 'noon'
      if (hour >= 14 && hour < 18) return 'afternoon'
      if (hour >= 18 && hour < 23) return 'evening'
      return 'night'
    }

    function formatDuration(seconds) {
      if (!Number.isFinite(seconds)) return '—'
      if (seconds < 60) return Math.round(seconds) + ' 秒'
      if (seconds < 3600) return Math.round(seconds / 60) + ' 分钟'
      return (seconds / 3600).toFixed(1) + ' 小时'
    }

    /** 0~24 带分钟的小数小时 → HH:MM。（引擎的时钟带分钟，不能再当整数小时拼 ':00'。） */
    function formatHour(value) {
      const hour = Number(value)
      if (!Number.isFinite(hour)) return '—'
      const total = Math.floor(((hour % 24) + 24) % 24 * 60)
      return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0')
    }

    function formatBytes(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0) return '—'
      if (n < 1024) return n + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
      return (n / 1024 / 1024).toFixed(1) + ' MB'
    }

    const RETENTION_KINDS = ['events', 'evidence', 'review', 'audit', 'contextual']
    const RETENTION_DEFAULT_DAYS = { events: 30, evidence: 30, review: 90, audit: 180, contextual: 90 }

    /** 画册缩略图只认 http(s) 链接，挡掉 javascript: / data: / file: 之类。 */
    function safeImageUrl(value) {
      return typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value) ? value : null
    }

    function clamp01(value) {
      return Math.min(1, Math.max(0, Number(value) || 0))
    }

    function formatClockTime(value) {
      return typeof value === 'string' && /^\d{1,2}:\d{2}$/.test(value) ? value : '—'
    }

    // ---- 引擎接口 ----
    const API_BASE = '/api/lianxi'

    async function getJson(path) {
      try {
        const response = await fetch(API_BASE + path, { method: 'GET' })
        return await response.json()
      } catch (cause) {
        return { ok: false, reason: 'network', message: String(cause) }
      }
    }

    async function postJson(path, body) {
      try {
        const response = await fetch(API_BASE + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        return await response.json()
      } catch (cause) {
        return { ok: false, reason: 'network', message: String(cause) }
      }
    }

    // ---- 实时订阅 ----
    // 首选 SSE：数据一变就推，不变就不推。
    // SSE 不可用（EventSource 不存在、连接断了、宿主没开这条路由）时，
    // 自动退回轮询，面板不会变成死图。

    /** 轮询兜底周期（毫秒）。只在 SSE 用不了时生效。 */
    const POLL_INTERVAL_MS = 2000

    /** SSE 端点。 */
    const EVENTS_URL = API_BASE + '/events'

    /**
     * 订阅引擎状态的实时变化。
     *
     * @param {(status: any) => void} onStatus - 状态变化回调。
     * @param {(message: string) => void} onError - 出错回调。
     * @returns {() => void} 取消订阅。
     */
    function subscribeStatus(onStatus, onError) {
      let disposed = false
      /** @type {EventSource | null} */
      let source = null
      /** @type {ReturnType<typeof setInterval> | null} */
      let timer = null

      /** 退回轮询。 */
      const startPolling = () => {
        if (disposed || timer !== null) return
        const tick = async () => {
          if (disposed) return
          const result = await getJson('/status')
          if (disposed) return
          if (result.ok === true && result.status !== undefined) {
            onStatus(result.status)
          } else {
            onError(result.message || result.reason || 'unknown')
          }
        }
        tick()
        timer = setInterval(tick, POLL_INTERVAL_MS)
      }

      /** 停掉轮询。 */
      const stopPolling = () => {
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
      }

      // 没有 EventSource（老浏览器 / 非浏览器环境）：直接轮询。
      if (typeof EventSource === 'undefined') {
        startPolling()
        return () => {
          disposed = true
          stopPolling()
        }
      }

      try {
        source = new EventSource(EVENTS_URL)
      } catch (cause) {
        onError(String(cause))
        startPolling()
        return () => {
          disposed = true
          stopPolling()
        }
      }

      source.addEventListener('message', (event) => {
        if (disposed) return
        let frame
        try {
          frame = JSON.parse(event.data)
        } catch {
          return
        }
        if (frame !== null && typeof frame === 'object' && frame.type === 'status' && frame.status !== undefined) {
          // 推到了：把轮询兜底关掉，避免两条路同时刷。
          stopPolling()
          onStatus(frame.status)
        }
      })

      // 连接失败：EventSource 自己会重连，但如果是宿主压根没这条路由，
      // 它会一直重连不上。所以一失败就同时起轮询，保证面板还有数据。
      source.addEventListener('error', () => {
        if (disposed) return
        startPolling()
      })

      return () => {
        disposed = true
        stopPolling()
        if (source !== null) {
          source.close()
          source = null
        }
      }
    }

    /**
     * 共用的状态订阅：状态页和设置页同时开着，也只占一条 SSE 连接。
     * 浏览器对同源 HTTP/1.1 连接数有限（通常 6 条），一人一条会很快挤占别的请求；
     * 后来的订阅者立刻拿到最近一帧，不用等下一次变化。最后一个退订时才关连接。
     */
    const statusHub = (() => {
      const listeners = new Set()
      let stop = null
      let last = null
      let lastError = null
      return {
        subscribe(onStatus, onError) {
          const listener = { onStatus, onError }
          listeners.add(listener)
          if (last !== null) onStatus(last)
          else if (lastError !== null) onError(lastError)
          if (stop === null) {
            stop = subscribeStatus(
              (status) => {
                last = status
                lastError = null
                for (const item of [...listeners]) item.onStatus(status)
              },
              (message) => {
                lastError = message
                for (const item of [...listeners]) item.onError(message)
              },
            )
          }
          return () => {
            listeners.delete(listener)
            if (listeners.size === 0 && stop !== null) {
              stop()
              stop = null
              last = null
              lastError = null
            }
          }
        },
      }
    })()

    function Meter({ label, value, token }) {
      const clamped = Math.min(1, Math.max(0, Number(value) || 0))
      const tone = resolveTone(token)
      return h('div', { className: 'lx-meter' },
        h('span', { className: 'lx-meter-label' }, label),
        h('span', { className: 'lx-bar-track' }, h('span', {
          className: 'lx-bar-fill',
          'data-tone': tone,
          style: {
            width: Math.max(2, clamped * 100) + '%',
          },
        })),
        h('span', { className: 'lx-bar-value' }, clamped.toFixed(2)),
      )
    }

    // ---- 小部件 ----

    /** 可折叠的区块：新增的区块（神经化学、脑区、性格、自我）用它，状态页不会长成一面墙。 */
    function Fold({ id, title, meta, open, children }) {
      return h('details', { className: 'lx-section lx-fold', open: open === true, 'data-lianxi-fold': id },
        h('summary', { className: 'lx-section-title' }, h('span', null, title), meta !== undefined && h('span', { className: 'lx-item-meta' }, meta)),
        h('div', { className: 'lx-fold-body' }, children),
      )
    }

    function Chip({ children, title, tone }) {
      return h('li', { className: 'lx-chip', title, 'data-tone': tone === undefined ? undefined : resolveTone(tone) }, children)
    }

    /** 有正有负的量（-1 ~ 1）：从中线往两边长。心境用它。 */
    function Bipolar({ label, value, text }) {
      const v = Math.min(1, Math.max(-1, Number(value) || 0))
      const width = Math.abs(v) * 50
      return h('div', { className: 'lx-meter', 'data-lianxi-bipolar': label },
        h('span', { className: 'lx-meter-label' }, label),
        h('span', { className: 'lx-bipolar' }, h('span', {
          className: 'lx-bipolar-fill',
          'data-tone': v >= 0 ? 'ok' : 'danger',
          style: {
            left: (v >= 0 ? 50 : 50 - width) + '%',
            width: Math.max(1, width) + '%',
          },
        })),
        h('span', { className: 'lx-bar-value' }, text === undefined ? v.toFixed(2) : text),
      )
    }

    /** 一条带数值的小条：欲望、在乎、做得到。 */
    function Item({ text, meta, value, token, dim }) {
      return h('li', { className: 'lx-item' + (dim === true ? ' lx-item-dim' : '') },
        h('div', { className: 'lx-item-head' },
          h('span', { className: 'lx-item-text', title: text }, text),
          meta !== undefined && h('span', { className: 'lx-item-meta' }, meta)),
        value !== undefined && h('span', { className: 'lx-bar-track' }, h('span', {
          className: 'lx-bar-fill',
          'data-tone': resolveTone(token || 'brand'),
          style: { width: Math.max(2, clamp01(value) * 100) + '%' },
        })),
      )
    }

    /** 三页共用的抬头：鲢汐 + 分区名 + 连接状态（照灵枢那套）。 */
    function PageHead({ t, part, conn }) {
      const label = conn === 'online' ? t('head.online') : conn === 'loading' ? t('head.loading') : t('head.offline')
      return h('div', { className: 'lx-page-head', 'data-lianxi-head': part },
        h('div', { className: 'lx-page-title' },
          h('h1', null, '鲢汐'),
          h('small', null, t('head.sub.' + part))),
        h('span', { className: 'lx-conn', 'data-lianxi-conn': conn }, label))
    }

    function StatusBody({ t }) {
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState(null)
      const [subTab, setSubTab] = useState('vitals')

      useEffect(() => statusHub.subscribe(
        (status) => {
          setSnapshot(status)
          setError(null)
        },
        (message) => { setError(message) },
      ), [])

      if (snapshot === null) {
        return h('div', { className: 'lx-page', 'data-lianxi-status': 'loading' },
          h(PageHead, { t, part: 'status', conn: error === null ? 'loading' : 'offline' }),
          h('p', { className: 'lx-notice' },
            error === null ? t('status.loading') : t('status.unavailable')),
          error !== null && h('p', { className: 'lx-notice-detail' }, error),
        )
      }

      const emotion = snapshot.emotion || {}
      const clock = snapshot.clock || {}
      const loop = snapshot.loop || {}
      const stage = snapshot.stage || {}
      const neuro = snapshot.neurochem || {}
      const voice = snapshot.voice || {}
      const model = snapshot.model || {}
      const brain = snapshot.tunnel || {}
      const psyche = snapshot.psyche || {}
      const me = snapshot.self || {}
      const dims = emotion.dims || {}
      const active = activeEmotions(dims)
      const top = dominantEmotion(dims)
      const moodTheme = moodThemeOf(snapshot, top)
      const hour = clock.hour === undefined ? 0 : clock.hour
      const phase = dayPhase(hour)
      const resting = loop.resting === true
      const asleep = clock.asleep === true
      const blends = Array.isArray(emotion.blends) ? emotion.blends : []
      const pent = Object.entries(emotion.pent || {})
      const desires = Array.isArray(loop.desires) ? loop.desires : []
      const regions = Array.isArray(brain.regions) ? brain.regions : []
      const hot = Array.isArray(brain.hot) ? brain.hot : []
      const regionName = (r) => t('status.regions.name.' + r.key) || r.name
      const regionNameByKey = (key) => {
        const found = regions.find((r) => r.key === key)
        return found === undefined ? String(key) : regionName(found)
      }
      const ruminationNode = emotion.rumination ? hot.find((n) => n.id === emotion.rumination) : undefined
      const needs = Array.isArray(me.needs) ? me.needs : []
      const agency = Array.isArray(me.agency) ? me.agency : []
      const conflicts = Array.isArray(me.conflicts) ? me.conflicts : []
      const know = me.know || {}
      const cares = Array.isArray(psyche.cares) ? psyche.cares : []
      const habits = Array.isArray(psyche.habits) ? psyche.habits : []
      const pressure = Number(clock.pressure ?? clock.sleepiness) || 0
      const notebook = snapshot.notebook || null
      const paintings = snapshot.paintings || null
      const tools = snapshot.tools || null
      const embed = snapshot.embed || null
      const notes = notebook && Array.isArray(notebook.recent) ? notebook.recent : []
      const pictures = paintings && Array.isArray(paintings.recent) ? paintings.recent : []
      const retention = snapshot.retention || null
      const recallState = snapshot.recall || null

      const STATUS_TABS = [
        { id: 'vitals', label: t('tab.status.vitals') },
        { id: 'brain', label: t('tab.status.brain') },
        { id: 'self', label: t('tab.status.self') },
        { id: 'vault', label: t('tab.status.vault') },
      ]

      return h('div', { className: 'lx-page', 'data-lianxi-status': 'ready', 'data-lianxi-mood': moodTheme },
        h(PageHead, { t, part: 'status', conn: 'online' }),
        h(TopBar, { status: snapshot, t }),
        // 脸（虚穹枢的像素灯屏 + 实时生命脉搏波形 + 哄睡/叫醒）常驻首屏
        h('section', { className: 'lx-section', 'data-lianxi-face': true, style: { padding: 0, border: 0, background: 'transparent' } },
          h(FacePanel, { status: snapshot, top, t })),

        // 分屏切换按钮栏：每个子界面一个按钮，点击直接切过去，告别上下滑长墙
        h(DeckTabs, { tabs: STATUS_TABS, active: subTab, onSelect: setSubTab }),

        // ─── 子界面 01：体征·心情（四圆环仪表 + 情绪刻度 + 身体时钟 + 内循环） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'vitals', hidden: subTab !== 'vitals' },
          h(VitalRings, { clock, emotion, t }),

          // 情绪条 + 心境 / 混合 / 压着 / 反刍
          h('section', { className: 'lx-section', 'data-lianxi-emotions': true },
            h('h3', { className: 'lx-section-title' }, t('status.emotion.title')),
            active.length === 0
              ? h('p', { className: 'lx-notice' }, t('status.emotion.none'))
              : h('ul', { className: 'lx-bars' }, active.map((item) => h('li', {
                className: 'lx-bar-row',
                key: item.dim,
              },
                h('span', { className: 'lx-bar-label' }, item.dim),
                h('span', { className: 'lx-bar-track' }, h('span', {
                  className: 'lx-bar-fill',
                  'data-tone': item.meta.tone,
                  style: {
                    width: Math.min(100, Math.max(2, item.value * 100)) + '%',
                  },
                })),
                h('span', { className: 'lx-bar-value' }, item.value.toFixed(2)),
              ))),
            emotion.mood !== undefined && h(Bipolar, {
              label: t('status.emotion.mood'),
              value: emotion.mood,
              text: emotion.moodText,
            }),
            blends.length > 0 && h('div', { 'data-lianxi-blends': true },
              h('p', { className: 'lx-sub' }, t('status.emotion.blends')),
              h('ul', { className: 'lx-chips' }, blends.map((b) => h(Chip, { key: b.name }, b.name)))),
            pent.length > 0 && h('div', { 'data-lianxi-pent': true },
              h('p', { className: 'lx-sub' }, t('status.emotion.pent')),
              h('ul', { className: 'lx-chips' }, pent.map(([name, value]) => h(Chip, { key: name, tone: 'warn' },
                name, h('span', { className: 'lx-chip-count' }, Number(value).toFixed(2)))))),
            emotion.rumination && h('p', { className: 'lx-notice', 'data-lianxi-rumination': true },
              ruminationNode === undefined
                ? t('status.emotion.ruminationUnknown')
                : t('status.emotion.rumination', { text: ruminationNode.text })),
          ),

          // 身体时钟
          h('section', { className: 'lx-section', 'data-lianxi-clock': true },
            h('h3', { className: 'lx-section-title' }, t('status.clock.title')),
            h('div', { className: 'lx-stat-line' },
              h('span', { className: 'lx-stat-value' }, formatHour(hour)),
              h('span', { className: 'lx-stat-label' }, t('status.clock.phase.' + phase)),
              h('span', {
                className: 'lx-badge',
                'data-lianxi-sleep-state': asleep ? 'asleep' : 'awake',
                'data-tone': asleep ? 'idle' : 'ok',
              }, asleep ? t('status.clock.asleep') : t('status.clock.awakeNow')),
              clock.tired === true && h('span', {
                className: 'lx-badge',
                'data-lianxi-tired': true,
                'data-tone': 'warn',
              }, t('status.clock.sleepy')),
            ),
            h(Meter, { label: t('status.clock.pressure'), value: pressure, token: 'warn' }),
            h(Meter, { label: t('status.clock.strain'), value: clock.strain ?? clock.fatigue ?? 0, token: 'danger' }),
            clock.focus !== undefined && h(Meter, { label: t('status.clock.focus'), value: clock.focus, token: 'brand' }),
            h('div', { className: 'lx-stat-line' },
              h('span', { className: 'lx-stat-label' }, t('status.clock.awakeFor')),
              h('span', { className: 'lx-stat-value' }, formatDuration((clock.awakeHours || 0) * 3600)),
            ),
            (clock.debtHours || 0) > 0 && h('div', { className: 'lx-stat-line', 'data-lianxi-debt': true },
              h('span', { className: 'lx-stat-label' }, t('status.clock.debt')),
              h('span', { className: 'lx-stat-value lx-warn' }, formatDuration((clock.debtHours || 0) * 3600))),
            (clock.slowHours || 0) > 0 && h('div', { className: 'lx-stat-line', 'data-lianxi-slow-debt': true },
              h('span', { className: 'lx-stat-label' }, t('status.clock.slow')),
              h('span', { className: 'lx-stat-value lx-warn' }, formatDuration((clock.slowHours || 0) * 3600))),
            h('div', { className: 'lx-stat-line' },
              h('span', { className: 'lx-stat-label' }, t('status.clock.gap')),
              h('span', { className: 'lx-stat-value' }, formatDuration((clock.gapHours || 0) * 3600)),
            ),
            psyche.coreAffect && h('div', { className: 'lx-stat-line', 'data-lianxi-core-affect': true },
              h('span', { className: 'lx-stat-label' }, t('status.clock.feel')),
              h('span', { className: 'lx-stat-value' }, psyche.coreAffect.text)),
          ),

          // 内循环 + 想要的 + 无聊
          h('section', { className: 'lx-section', 'data-lianxi-loop': true },
            h('h3', { className: 'lx-section-title' }, t('status.loop.title')),
            h('div', { className: 'lx-stat-line' },
              h('span', {
                className: 'lx-badge',
                'data-lianxi-loop-state': resting ? 'resting' : 'awake',
                'data-tone': resting ? 'idle' : 'ok',
              }, resting ? t('status.loop.resting') : t('status.loop.awake')),
              h('span', { className: 'lx-stat-label' }, t('status.loop.stage')),
              h('span', { className: 'lx-stat-value' }, String(stage.pending || 0)),
            ),
            h(Meter, { label: t('status.loop.urge'), value: loop.urge || 0, token: 'brand' }),
            loop.boredom && h(Meter, { label: t('status.loop.boredom'), value: loop.boredom.bored || 0, token: 'muted' }),
            resting && loop.nextWake > 0 && h('div', { className: 'lx-stat-line' },
              h('span', { className: 'lx-stat-label' }, t('status.loop.nextWake')),
              h('span', { className: 'lx-stat-value' },
                formatDuration((loop.nextWake - Date.now()) / 1000)),
            ),
            h('div', { 'data-lianxi-desires': true },
              h('p', { className: 'lx-sub' }, t('status.loop.desires')),
              desires.length === 0
                ? h('p', { className: 'lx-notice' }, t('status.loop.desiresNone'))
                : h('ul', { className: 'lx-list' }, desires.map((d) => h(Item, {
                  key: d.id,
                  text: d.word + ' ' + d.text,
                  meta: Number(d.strength).toFixed(2),
                  value: d.strength,
                  token: d.sign < 0 ? 'danger' : 'brand',
                }))),
            ),
          ),
        ),

        // ─── 子界面 02：脑区·网络（24列神经元动态闪烁点阵 + 脑区发育 + 神经化学 + 嵌入/模型） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'brain', hidden: subTab !== 'brain' },
          h(NeuronMatrix, { brain, t }),

          // 脑区
          regions.length > 0 && h(Fold, {
            id: 'regions',
            title: t('status.regions.title'),
            meta: t('status.regions.summary', { nodes: brain.nodes || 0, tunnels: brain.tunnels || 0 }),
            open: true,
          },
            h('ul', { className: 'lx-list', 'data-lianxi-regions': true }, regions.map((r) => h(Item, {
              key: r.key,
              dim: !r.developed,
              text: regionName(r),
              meta: !r.developed
                ? t('status.regions.undeveloped')
                : !r.stores
                  ? t('status.regions.noStore')
                  : r.count + (r.silent > 0 ? ' · ' + t('status.regions.silent', { n: r.silent }) : ''),
              value: r.developed && r.stores ? r.vigor : undefined,
              token: 'brand',
            }))),
            // 发育：大脑的形状是长出来的，不是画好的
            h('ul', { className: 'lx-chips', 'data-lianxi-development': true }, regions
              .filter((r) => r.developed)
              .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
              .map((r) => h(Chip, {
                key: r.key,
                title: r.innate ? t('status.regions.innate') : t('status.regions.from', { from: regionNameByKey(r.from) }),
              }, (r.order + 1) + ' ' + regionName(r)))),
            // 浮现：当下情境、抑制连接（竞争/纠正）、话到嘴边
            recallState && h('ul', { className: 'lx-chips', 'data-lianxi-recall': true },
              h(Chip, { key: 'context', title: t('status.recall.context.hint') }, t('status.recall.context', { n: recallState.context || 0 })),
              h(Chip, { key: 'compete', title: t('status.recall.compete.hint') }, t('status.recall.compete', { n: recallState.compete || 0 })),
              h(Chip, { key: 'correct', title: t('status.recall.correct.hint') }, t('status.recall.correct', { n: recallState.correct || 0 })),
              h(Chip, { key: 'tips', title: t('status.recall.tips.hint') }, t('status.recall.tips', { n: recallState.tips || 0 }))),
            hot.length > 0 && h('div', { 'data-lianxi-hot': true },
              h('p', { className: 'lx-sub' }, t('status.regions.hot')),
              h('ul', { className: 'lx-list' }, hot.slice(0, 5).map((n) => h(Item, {
                key: n.id,
                text: n.text,
                meta: regionNameByKey(n.region),
                value: n.vigor,
                token: 'ok',
              })))),
          ),

          // 神经化学
          neuro.transmitters && h(Fold, { id: 'neuro', title: t('status.neuro.title'), open: true },
            h('p', { className: 'lx-sub' }, t('status.neuro.transmitters')),
            Object.entries(neuro.transmitters).map(([key, value]) => h(Meter, {
              key, label: t('status.neuro.' + key), value, token: 'brand',
            })),
            neuro.hormones && h('p', { className: 'lx-sub' }, t('status.neuro.hormones')),
            neuro.hormones && Object.entries(neuro.hormones).map(([key, value]) => h(Meter, {
              key, label: t('status.neuro.' + key), value, token: 'warn',
            })),
          ),

          // 哪条通路在用规则、哪条在用模型（规格 2.5 / 2.6）
          snapshot.model && h(Fold, {
            id: 'model',
            title: t('status.model.title'),
            meta: model.connected ? t('status.model.connected') : t('status.model.rulesOnly'),
            open: true,
          },
            h('p', { className: 'lx-sub' }, model.connected ? t('status.model.connectedHint') : t('status.model.rulesOnlyHint')),
            h('div', { className: 'lx-stat-line', 'data-lianxi-model-judge': true },
              h('span', { className: 'lx-stat-label' }, t('status.model.judge')),
              h('span', { className: 'lx-stat-value' }, model.judge > 0 ? t('status.model.byModel', { n: model.judge }) : t('status.model.byRules', { n: model.rules || 0 })),
            ),
            h('ul', { className: 'lx-list' }, [
              ['related', t('status.model.related')],
              ['meaning', t('status.model.meaning')],
              ['retell', t('status.model.retell')],
              ['reframe', t('status.model.reframe')],
            ].map(([k, label]) => h(Item, {
              key: k,
              text: label,
              meta: Number(model[k] || 0) > 0 ? t('status.model.byModel', { n: model[k] }) : t('status.model.byRules', { n: 0 }),
              token: Number(model[k] || 0) > 0 ? 'ok' : 'muted',
              dim: !(Number(model[k] || 0) > 0),
            }))),
          ),

          // 本地嵌入（语义召回）
          embed && h(Fold, {
            id: 'embed',
            title: t('status.embed.title'),
            meta: embed.mode === 'off'
              ? t('status.embed.off')
              : embed.ready
                ? t('status.embed.ready', { n: embed.vectors || 0 })
                : t('status.embed.cold'),
            open: true,
          },
            h('p', { className: 'lx-sub' }, embed.mode === 'off'
              ? t('status.embed.offHint')
              : embed.ready
                ? t('status.embed.readyHint')
                : t('status.embed.coldHint')),
            h('div', { className: 'lx-stat-line', 'data-lianxi-embed-mode': true },
              h('span', { className: 'lx-stat-label' }, t('status.embed.mode')),
              h('span', { className: 'lx-stat-value' }, t('status.embed.mode.' + (embed.mode || 'local')))),
            h('div', { className: 'lx-stat-line', 'data-lianxi-embed-floor': true },
              h('span', { className: 'lx-stat-label' }, t('status.embed.floor')),
              h('span', { className: 'lx-stat-value' }, embed.floor === undefined ? '—' : Number(embed.floor).toFixed(2))),
            embed.broken && h('p', { className: 'lx-sub', 'data-lianxi-embed-broken': true }, t('status.embed.broken', { why: String(embed.broken).slice(0, 160) })),
          ),
        ),

        // ─── 子界面 03：心智·自我（性格 + 自我 + 说话方式） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'self', hidden: subTab !== 'self' },
          // 性格：没有预设的轴，从在乎和习惯里长出来
          snapshot.psyche && h(Fold, {
            id: 'psyche',
            title: t('status.psyche.title'),
            meta: t('status.psyche.closeness') + ' ' + (psyche.closenessText || ''),
            open: true,
          },
            h('p', { className: 'lx-sub' }, t('status.psyche.note')),
            h('div', { 'data-lianxi-cares': true },
              h('p', { className: 'lx-sub' }, t('status.psyche.cares')),
              cares.length === 0
                ? h('p', { className: 'lx-notice' }, t('status.psyche.caresNone'))
                : h('ul', { className: 'lx-list' }, cares.map((c) => h(Item, {
                  key: c.text,
                  text: c.text,
                  meta: c.valence > 0.3 ? t('status.psyche.good') : c.valence < -0.3 ? t('status.psyche.bad') : t('status.psyche.mixed'),
                  value: c.weight,
                  token: c.valence < -0.3 ? 'danger' : 'ok',
                })))),
            psyche.reframeSkill !== undefined && h(Meter, { label: t('status.psyche.reframe'), value: psyche.reframeSkill, token: 'ok' }),
            h('div', { 'data-lianxi-habits': true },
              h('p', { className: 'lx-sub' }, t('status.psyche.habits')),
              habits.length === 0
                ? h('p', { className: 'lx-notice' }, t('status.psyche.habitsNone'))
                : h('ul', { className: 'lx-chips' }, habits.map((x) => h(Chip, { key: x.tag },
                  x.name, h('span', { className: 'lx-chip-count' }, '×' + x.times))))),
          ),

          // 自我：能动感 / 利害 / 知不知道 / 不对劲
          snapshot.self && h(Fold, { id: 'self', title: t('status.self.title'), meta: t('status.self.novelty') + ' ' + Number(me.novelty || 0).toFixed(2), open: true },
            h('p', { className: 'lx-sub' }, t('status.self.prompt')),
            h('pre', { className: 'lx-prose', 'data-lianxi-self-prompt': true }, me.prompt || ''),
            h('div', { 'data-lianxi-agency': true },
              h('p', { className: 'lx-sub' }, t('status.self.agency')),
              agency.length === 0
                ? h('p', { className: 'lx-notice' }, t('status.self.agencyNone'))
                : h('ul', { className: 'lx-list' }, agency.slice(0, 4).map((a) => h(Item, {
                  key: a.name, text: a.label, meta: a.hit + '/' + a.n, value: a.exp,
                  token: a.exp >= 0.5 ? 'ok' : 'danger',
                })))),
            h('div', { 'data-lianxi-needs': true },
              h('p', { className: 'lx-sub' }, t('status.self.needs')),
              needs.filter((n) => n.felt).length === 0
                ? h('p', { className: 'lx-notice' }, t('status.self.needsNone'))
                : h('ul', { className: 'lx-list' }, needs.filter((n) => n.felt).map((n) => h(Item, {
                  key: n.key, text: n.text || t('status.self.need.' + n.key), meta: n.level.toFixed(2) + ' / ' + n.set.toFixed(2),
                  value: n.level, token: n.off < 0 ? 'warn' : 'danger',
                })))),
            h('div', { 'data-lianxi-know': true },
              h('p', { className: 'lx-sub' }, t('status.self.know')),
              (know.n || 0) === 0
                ? h('p', { className: 'lx-notice' }, t('status.self.knowNone'))
                : h('p', { className: 'lx-notice' }, t('status.self.knowLine', { right: know.right, n: know.n }))),
            h('div', { 'data-lianxi-conflicts': true },
              h('p', { className: 'lx-sub' }, t('status.self.conflicts')),
              conflicts.length === 0
                ? h('p', { className: 'lx-notice' }, t('status.self.conflictsNone'))
                : h('ul', { className: 'lx-list' }, conflicts.slice(-4).reverse().map((c) => h(Item, {
                  key: c.label, text: c.label.replace(/^不对劲：/, ''), meta: Number(c.pull).toFixed(2), value: c.pull, token: 'warn',
                })))),
          ),

          // 说话方式（规格 2.2）
          snapshot.voice && h(Fold, {
            id: 'voice',
            title: t('status.voice.title'),
            meta: t('status.voice.closeness') + ' ' + Number(voice.closeness || 0).toFixed(2) + (voice.closenessText ? '（' + voice.closenessText + '）' : ''),
            open: true,
          },
            h('div', { className: 'lx-stat-line', 'data-lianxi-voice': true },
              h('span', { className: 'lx-stat-label' }, t('status.voice.turns')),
              h('span', { className: 'lx-stat-value' }, String(voice.turns || 0)),
            ),
            h('p', { className: 'lx-sub' }, t('status.voice.style')),
            h('p', { className: 'lx-voice-style', 'data-lianxi-voice-style': true }, String(voice.style || '—')),
            voice.avg && h('div', { 'data-lianxi-voice-avg': true },
              h('p', { className: 'lx-sub' }, t('status.voice.avg')),
              h('ul', { className: 'lx-chips' }, Object.entries(voice.avg)
                .filter(([k, v]) => k !== 'length' && Number(v) > 0.05)
                .sort((a, b) => Number(b[1]) - Number(a[1]))
                .map(([k, v]) => h(Chip, { key: k, title: t('status.voice.mark.' + k) || k }, (t('status.voice.mark.' + k) || k) + ' ' + Number(v).toFixed(2)))),
              h('div', { className: 'lx-stat-line' },
                h('span', { className: 'lx-stat-label' }, t('status.voice.length')),
                h('span', { className: 'lx-stat-value' }, t('status.voice.lengthValue', { n: Math.round(Number(voice.avg.length) || 0) })))),
          ),
        ),

        // ─── 子界面 04：本子·治理（记忆&治理 + 本子 + 画册 + 日志清理） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'vault', hidden: subTab !== 'vault' },
          // 记忆 & 治理
          h('section', { className: 'lx-section', 'data-lianxi-memory': true },
            h('h3', { className: 'lx-section-title' }, t('status.memory.title')),
            h('div', { className: 'lx-cards' },
              h('div', { className: 'lx-card', 'data-lianxi-card': 'memory' },
                h('span', { className: 'lx-card-value' }, String(snapshot.memory || 0)),
                h('span', { className: 'lx-card-label' }, t('status.memory.nodes'))),
              h('div', { className: 'lx-card', 'data-lianxi-card': 'review' },
                h('span', { className: 'lx-card-value' }, String(snapshot.reviewPending || 0)),
                h('span', { className: 'lx-card-label' }, t('status.memory.review'))),
              h('div', { className: 'lx-card', 'data-lianxi-card': 'audit' },
                h('span', { className: 'lx-card-value' }, String(snapshot.auditCount || 0)),
                h('span', { className: 'lx-card-label' }, t('status.memory.audit'))),
            ),
          ),

          // 本子：她自己写下来的
          notebook && h(Fold, { id: 'notebook', title: t('status.notebook.title'), meta: String(notebook.count || 0), open: true },
            notes.length === 0
              ? h('p', { className: 'lx-notice', 'data-lianxi-notebook-empty': true }, t('status.notebook.none'))
              : h('ul', { className: 'lx-list', 'data-lianxi-notebook': true }, notes.map((n) => h('li', { className: 'lx-item', key: n.id },
                h('div', { className: 'lx-item-head' },
                  h('span', { className: 'lx-item-text', title: n.title }, n.title),
                  h('span', { className: 'lx-item-meta' }, t('status.notebook.chars', { n: n.chars }))),
                h('span', { className: 'lx-sub' }, n.preview)))),
          ),

          // 画册：她画的画
          paintings && h(Fold, { id: 'paintings', title: t('status.paintings.title'), meta: String(paintings.count || 0), open: true },
            pictures.length === 0
              ? h('p', { className: 'lx-notice', 'data-lianxi-paintings-empty': true }, t('status.paintings.none'))
              : h('ul', { className: 'lx-grid', 'data-lianxi-paintings': true }, pictures.map((p) => {
                const src = safeImageUrl(p.url)
                return h('li', { key: p.id, title: p.prompt },
                  src === null
                    ? h('span', { className: 'lx-thumb-empty', title: p.hasImage ? t('status.paintings.noPreview') : p.prompt, 'aria-label': p.prompt }, '🖼')
                    : h('img', { className: 'lx-thumb', src, alt: p.prompt, loading: 'lazy', referrerPolicy: 'no-referrer' }))
              })),
            tools && h('div', { 'data-lianxi-tools': true },
              h('p', { className: 'lx-sub' }, t('status.tools.title')),
              h('div', { className: 'lx-stat-line' },
                h('span', { className: 'lx-stat-label' }, t('status.tools.image')),
                h('span', { className: 'lx-stat-value', 'data-lianxi-tool-image': tools.image && tools.image.configured ? 'ready' : 'off' },
                  !tools.image ? '—' : !tools.image.enabled ? t('status.tools.imageOff') : tools.image.configured ? t('status.tools.imageReady') : t('status.tools.imageMissing'))),
              h('div', { className: 'lx-stat-line' },
                h('span', { className: 'lx-stat-label' }, t('status.tools.search')),
                h('span', { className: 'lx-stat-value', 'data-lianxi-tool-search': tools.search && tools.search.configured ? 'ready' : 'free' },
                  !tools.search ? '—' : tools.search.provider === 'tavily' && tools.search.configured ? t('status.tools.searchTavily') : t('status.tools.searchFree')))),
          ),

          // 日志清理
          retention && h(Fold, {
            id: 'retention',
            title: t('status.retention.title'),
            meta: retention.enabled ? t('status.retention.on') : t('status.retention.off'),
            open: true,
          },
            h('div', { className: 'lx-stat-line', 'data-lianxi-retention-last': true },
              h('span', { className: 'lx-stat-label' }, t('status.retention.last')),
              h('span', { className: 'lx-stat-value' },
                !retention.last
                  ? t('status.retention.never')
                  : t('status.retention.ago', { t: formatDuration((Date.now() - retention.last.at) / 1000) })
                    + ' · ' + (retention.last.total > 0 ? t('status.retention.purged', { n: retention.last.total }) : t('status.retention.nothing')))),
            h('ul', { className: 'lx-list', 'data-lianxi-retention-kinds': true }, RETENTION_KINDS.map((kind) => {
              const days = retention.days ? retention.days[kind] : undefined
              return h('li', { className: 'lx-item', key: kind },
                h('div', { className: 'lx-item-head' },
                  h('span', { className: 'lx-item-text' }, t('status.retention.kind.' + kind)),
                  h('span', { className: 'lx-item-meta' }, String((retention.counts && retention.counts[kind]) ?? 0))),
                h('span', { className: 'lx-sub' }, days === 0 ? t('status.retention.forever') : t('status.retention.keep', { d: days })))
            })),
            h('div', { className: 'lx-stat-line', 'data-lianxi-retention-size': true },
              h('span', { className: 'lx-stat-label' }, t('status.retention.size')),
              h('span', { className: 'lx-stat-value' }, formatBytes(retention.bytes))),
            retention.snapshots && h('div', { className: 'lx-stat-line' },
              h('span', { className: 'lx-stat-label' }, t('status.retention.snapshots')),
              h('span', { className: 'lx-stat-value' }, retention.snapshots.count + ' · ' + formatBytes(retention.snapshots.bytes))),
          ),
        ),
      )
    }

    // ---- 面板二：设置 ----
    const GOVERNANCE_GUARDS = ['reviewEnabled', 'auditEnabled']
    const DANGER_GUARDS = ['selfEvolutionEnabled']

    function SwitchRow({ label, hint, checked, disabled, danger, onChange }) {
      return h('div', { className: 'lx-row', 'data-lianxi-row': 'switch' },
        h('span', { className: 'lx-row-label' },
          label,
          hint !== undefined && h('span', { className: 'lx-row-hint' }, hint),
        ),
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked,
          'aria-label': label,
          className: 'lx-switch',
          'data-lianxi-switch': danger === true ? 'danger' : 'normal',
          disabled: disabled === true,
          onClick: () => onChange(!checked),
        }, h('span', { className: 'lx-switch-thumb' })),
      )
    }

    function NumberRow({ label, value, min, max, disabled, onCommit, float = false, step = 1, nullable = false }) {
      const [draft, setDraft] = useState(value === undefined || value === null ? '' : String(value))
      useEffect(() => {
        setDraft(value === undefined || value === null ? '' : String(value))
      }, [value])

      const commit = useCallback(() => {
        const raw = draft.trim()
        if (raw === '') {
          // nullable：清空 = 显式设 null（如温度 = 不发）；否则回退原值
          if (nullable) { setDraft(''); onCommit(null); return }
          setDraft(value === undefined || value === null ? '' : String(value))
          return
        }
        const parsed = float ? Number.parseFloat(raw) : Number.parseInt(raw, 10)
        if (!Number.isFinite(parsed)) {
          setDraft(value === undefined || value === null ? '' : String(value))
          return
        }
        const clamped = Math.min(max, Math.max(min, parsed))
        setDraft(String(clamped))
        if (clamped !== value) onCommit(clamped)
      }, [draft, value, min, max, onCommit, float, nullable])

      return h('div', { className: 'lx-row', 'data-lianxi-row': 'number' },
        h('span', { className: 'lx-row-label' }, label),
        h('input', {
          type: 'number',
          className: 'lx-input',
          value: draft,
          min,
          max,
          step,
          disabled: disabled === true,
          'aria-label': label,
          onChange: (event) => setDraft(event.target.value),
          onBlur: commit,
          onKeyDown: (event) => {
            if (event.key === 'Enter') commit()
          },
        }),
      )
    }

    /** 把 headers 对象转换成可编辑行数组 [{ key, value }]。 */
    function headersToRows(headersObj) {
      if (!headersObj || typeof headersObj !== 'object' || Array.isArray(headersObj)) return []
      return Object.entries(headersObj).map(([k, v]) => ({ key: String(k), value: String(v ?? '') }))
    }

    /** 把可编辑行数组 [{ key, value }] 规整回普通对象。 */
    function rowsToHeaders(rows) {
      const out = {}
      for (const r of rows || []) {
        const k = String(r?.key ?? '').trim()
        if (!k) continue
        out[k] = String(r?.value ?? '').replace(/[\r\n]+/g, ' ').trim()
      }
      return out
    }

    /** 解析批量粘贴的请求头文本（支持 JSON 对象或每行 Key: Value）。 */
    function parseBatchHeadersText(rawText) {
      const text = String(rawText ?? '').trim()
      if (!text) return []
      if (text.startsWith('{')) {
        try {
          const obj = JSON.parse(text)
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            return headersToRows(obj)
          }
        } catch { /* 退回按行解析 */ }
      }
      const rows = []
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue
        const idx = trimmed.indexOf(':')
        if (idx <= 0) continue
        const key = trimmed.slice(0, idx).trim()
        const value = trimmed.slice(idx + 1).trim()
        if (key) rows.push({ key, value })
      }
      return rows
    }

    /**
     * 模型 API 接口设置工作台（规格 2.5 / 2.6 + 自定义渠道 + 自定义请求地址 + 自定义请求头 + 获取模型 + 已有模型选择 + 测试调用再保存连接）。
     */
    function ModelApiSection({ t, config, secret, modelStatus, pending, toggle, apply, onSecretSaved, onConnected }) {
      const [providers, setProviders] = useState(null)
      const [channelSelect, setChannelSelect] = useState(() => {
        if (config.chatChannel === 'host' && config.chatHostProvider) return 'host:' + config.chatHostProvider
        if (config.chatChannel && config.chatChannel !== 'custom' && config.chatChannel !== 'host') return 'saved:' + config.chatChannel
        return 'custom'
      })
      const [channelName, setChannelName] = useState(String(config.chatChannelName || ''))
      const [hostProvider, setHostProvider] = useState(String(config.chatHostProvider || ''))
      const [endpointDraft, setEndpointDraft] = useState(String(config.chatApiEndpoint || ''))
      const [modelDraft, setModelDraft] = useState(String(config.chatModel || ''))
      const [apiKeyDraft, setApiKeyDraft] = useState('')
      const [secretBusy, setSecretBusy] = useState(false)
      const [secretResult, setSecretResult] = useState(null)
      const [headerRows, setHeaderRows] = useState(() => headersToRows(config.chatHeaders))
      const [showBatchPaste, setShowBatchPaste] = useState(false)
      const [batchText, setBatchText] = useState('')
      const [discoveredModels, setDiscoveredModels] = useState(() => Array.isArray(config.chatDiscoveredModels) ? config.chatDiscoveredModels : [])
      const [fetchingModels, setFetchingModels] = useState(false)
      const [fetchNotice, setFetchNotice] = useState(null)
      const [testingCall, setTestingCall] = useState(false)
      const [connectingCall, setConnectingCall] = useState(false)
      const [testResult, setTestResult] = useState(null)
      const [testPassed, setTestPassed] = useState(false)
      const lastSyncedHeadersRef = useRef(JSON.stringify(rowsToHeaders(headersToRows(config.chatHeaders))))
      const lastSyncedChannelRef = useRef(`${config.chatChannel || ''}|${config.chatHostProvider || ''}|${config.chatChannelName || ''}`)
      const lastSyncedEndpointRef = useRef(String(config.chatApiEndpoint || ''))
      const lastSyncedModelRef = useRef(String(config.chatModel || ''))
      const editingHeadersRef = useRef(false)
      const channelDraftRef = useRef(false)

      useEffect(() => {
        let alive = true
        getJson('/models').then((r) => { if (alive) setProviders(r.ok === true ? (r.providers || []) : []) })
        return () => { alive = false }
      }, [])

      useEffect(() => {
        const nextEp = String(config.chatApiEndpoint || '')
        if (nextEp === lastSyncedEndpointRef.current) return
        lastSyncedEndpointRef.current = nextEp
        if (channelDraftRef.current) return
        setEndpointDraft(nextEp)
      }, [config.chatApiEndpoint])

      useEffect(() => {
        const nextMod = String(config.chatModel || '')
        if (nextMod === lastSyncedModelRef.current) return
        lastSyncedModelRef.current = nextMod
        if (channelDraftRef.current) return
        setModelDraft(nextMod)
      }, [config.chatModel])

      useEffect(() => {
        const nextChKey = `${config.chatChannel || ''}|${config.chatHostProvider || ''}|${config.chatChannelName || ''}`
        if (nextChKey === lastSyncedChannelRef.current) return
        lastSyncedChannelRef.current = nextChKey
        if (channelDraftRef.current) return
        if (config.chatChannel === 'host' && config.chatHostProvider) {
          setChannelSelect('host:' + config.chatHostProvider)
          setHostProvider(String(config.chatHostProvider))
        } else if (config.chatChannel && config.chatChannel !== 'custom' && config.chatChannel !== 'host') {
          setChannelSelect('saved:' + config.chatChannel)
        } else {
          setChannelSelect('custom')
          setHostProvider('')
        }
        setChannelName(String(config.chatChannelName || ''))
      }, [config.chatChannel, config.chatHostProvider, config.chatChannelName])

      useEffect(() => {
        const incomingObj = rowsToHeaders(headersToRows(config.chatHeaders))
        const incomingJson = JSON.stringify(incomingObj)
        if (incomingJson === lastSyncedHeadersRef.current) return
        lastSyncedHeadersRef.current = incomingJson
        if (editingHeadersRef.current || channelDraftRef.current) return
        setHeaderRows(headersToRows(config.chatHeaders))
      }, [config.chatHeaders])

      const commitHeaders = (nextRows) => {
        editingHeadersRef.current = false
        const nextObj = rowsToHeaders(nextRows)
        const nextJson = JSON.stringify(nextObj)
        lastSyncedHeadersRef.current = nextJson
        const curObj = rowsToHeaders(headersToRows(config.chatHeaders))
        if (nextJson !== JSON.stringify(curObj)) {
          apply({ chatHeaders: nextObj })
        }
      }

      const handleSaveMainSecret = async () => {
        const raw = apiKeyDraft.trim()
        if (raw.length === 0) return
        setSecretBusy(true)
        setSecretResult(null)
        const answer = await postJson('/secret', { value: raw })
        setSecretBusy(false)
        if (answer.ok === true) {
          setApiKeyDraft('')
          setSecretResult({ kind: 'ok', text: t('settings.secret.saved') })
          if (typeof onSecretSaved === 'function' && answer.secret !== undefined) {
            onSecretSaved(answer.secret)
          }
        } else {
          setSecretResult({ kind: 'error', text: answer.message || answer.reason || 'unknown' })
        }
      }

      const savedChannels = Array.isArray(config.chatChannels) ? config.chatChannels : []
      const hostFlat = []
      for (const p of providers ?? []) {
        for (const m of p.models ?? []) {
          hostFlat.push({ provider: p, model: m })
        }
      }

      const normalizedDiscovered = (discoveredModels || []).map((m) => (
        typeof m === 'string' ? { id: m, name: m } : { id: String(m?.id || ''), name: String(m?.name || m?.id || '') }
      )).filter((m) => m.id)

      const keyConfigured = secret !== null && secret !== undefined && secret.configured === true
      const isOnline = modelStatus?.connected === true
      const isHostMode = channelSelect.startsWith('host:')
      const activeSavedId = channelSelect.startsWith('saved:') ? channelSelect.slice(6) : null

      // 切换渠道（自定义渠道 / 已保存自定义渠道 / DSH 宿主已有渠道）：只修改本地草稿，不污染服务端基线
      const handleChannelChange = (val) => {
        channelDraftRef.current = true
        setChannelSelect(val)
        setTestPassed(false)
        setTestResult(null)
        setFetchNotice(null)
        if (val === 'custom') {
          setHostProvider('')
          setChannelName('')
          return
        }
        if (val.startsWith('saved:')) {
          const cid = val.slice(6)
          const found = savedChannels.find((c) => c.id === cid)
          if (found) {
            setChannelName(found.name || '')
            setHostProvider(found.hostProvider || '')
            setEndpointDraft(found.endpoint || '')
            if (found.model) setModelDraft(found.model)
            const nextHdrs = headersToRows(found.headers)
            editingHeadersRef.current = true
            setHeaderRows(nextHdrs)
            if (Array.isArray(found.models) && found.models.length > 0) setDiscoveredModels(found.models)
          }
          return
        }
        if (val.startsWith('host:')) {
          const pid = val.slice(5)
          setHostProvider(pid)
          const p = (providers || []).find((x) => x.provider === pid)
          if (p) {
            setChannelName(p.displayName || pid)
            if (p.baseURL) {
              let ep = String(p.baseURL).replace(/\/+$/, '')
              if (!/\/v\d+$/i.test(ep)) ep += '/v1'
              setEndpointDraft(ep)
            }
            if (Array.isArray(p.models) && p.models.length > 0) {
              setDiscoveredModels(p.models)
              if (!modelDraft) setModelDraft(p.models[0].id)
            }
          }
        }
      }

      // 存为新的自定义渠道预设
      const handleAddCustomChannel = async () => {
        const newId = 'ch_' + Date.now().toString(36)
        const name = channelName.trim() || (`自定义渠道 ${savedChannels.length + 1}`)
        const entry = {
          id: newId,
          name,
          endpoint: endpointDraft.trim(),
          model: modelDraft.trim(),
          headers: rowsToHeaders(headerRows),
          ...(hostProvider ? { hostProvider } : {}),
          ...(normalizedDiscovered.length > 0 ? { models: normalizedDiscovered.slice(0, 100) } : {}),
        }
        const nextList = [...savedChannels.filter((c) => c.id !== newId), entry].slice(-20)
        setChannelName(name)
        setChannelSelect('saved:' + newId)
        channelDraftRef.current = false
        editingHeadersRef.current = false
        lastSyncedHeadersRef.current = JSON.stringify(entry.headers)
        lastSyncedChannelRef.current = `${newId}|${hostProvider || ''}|${name}`
        lastSyncedEndpointRef.current = entry.endpoint
        lastSyncedModelRef.current = entry.model
        await apply({
          chatChannels: nextList,
          chatChannel: newId,
          chatChannelName: name,
          chatApiEndpoint: entry.endpoint,
          chatModel: entry.model,
          chatHeaders: entry.headers,
        })
      }

      // 删除已保存的自定义渠道预设
      const handleRemoveCustomChannel = async () => {
        if (!activeSavedId) return
        const nextList = savedChannels.filter((c) => c.id !== activeSavedId)
        setChannelSelect('custom')
        setChannelName('')
        setHostProvider('')
        setEndpointDraft('')
        setModelDraft('')
        setHeaderRows([])
        setDiscoveredModels([])
        setTestPassed(false)
        setTestResult(null)
        setFetchNotice(null)
        channelDraftRef.current = false
        editingHeadersRef.current = false
        lastSyncedHeadersRef.current = JSON.stringify({})
        lastSyncedChannelRef.current = 'custom||'
        lastSyncedEndpointRef.current = ''
        lastSyncedModelRef.current = ''
        await apply({
          chatChannels: nextList,
          chatChannel: 'custom',
          chatChannelName: '',
          chatHostProvider: '',
          chatApiEndpoint: '',
          chatModel: '',
          chatHeaders: {},
          chatDiscoveredModels: [],
        })
      }

      // 从当前填写的接口地址 + 密钥 + 自定义请求头实时获取模型列表
      const handleFetchModels = async () => {
        setFetchingModels(true)
        setFetchNotice(null)
        const r = await postJson('/model-models', {
          channel: isHostMode ? 'host' : 'custom',
          hostProvider: isHostMode ? hostProvider : '',
          endpoint: endpointDraft.trim(),
          apiKey: apiKeyDraft.trim(),
          headers: rowsToHeaders(headerRows),
        })
        setFetchingModels(false)
        if (r.ok === true && Array.isArray(r.models)) {
          setDiscoveredModels(r.models)
          if (r.endpoint && /^https?:\/\//i.test(r.endpoint) && !endpointDraft.trim()) {
            setEndpointDraft(r.endpoint)
          }
          if (!modelDraft.trim() && r.models.length > 0 && r.models[0].id) {
            setModelDraft(r.models[0].id)
          }
          setFetchNotice({ kind: 'ok', text: t('settings.model.fetchedCount', { n: r.models.length }) })
        } else {
          setFetchNotice({ kind: 'error', text: r.message || r.reason || 'fetch-models-failed' })
        }
      }

      // 真实测试调用一次模型
      const handleTestCall = async () => {
        setTestingCall(true)
        setTestResult(null)
        const r = await postJson('/model-test', {
          channel: isHostMode ? 'host' : 'custom',
          hostProvider: isHostMode ? hostProvider : '',
          endpoint: endpointDraft.trim(),
          model: modelDraft.trim(),
          apiKey: apiKeyDraft.trim(),
          headers: rowsToHeaders(headerRows),
          timeoutMs: config.modelTimeoutMs ?? 30000,
          maxTokens: 64,
          temperature: config.modelTemperature ?? null,
        })
        setTestingCall(false)
        if (r.ok === true) {
          setTestPassed(true)
          setTestResult({
            kind: 'ok',
            text: t('settings.model.testOk', { ms: r.latencyMs ?? 1, reply: r.reply || 'OK' }),
          })
          return true
        }
        setTestPassed(false)
        setTestResult({
          kind: 'error',
          text: t('settings.model.testFail', { reason: r.message || r.reason || 'unknown' }),
        })
        return false
      }

      // 测试并保存连接（真正写配置 + 写密钥 + 触发引擎 connectModel）
      const handleSaveAndConnect = async () => {
        setConnectingCall(true)
        setTestResult(null)
        const cleanHeaders = rowsToHeaders(headerRows)
        const cleanEp = endpointDraft.trim()
        const cleanModel = modelDraft.trim()
        const cleanName = channelName.trim()
        let nextChannels = savedChannels
        if (activeSavedId) {
          nextChannels = savedChannels.map((c) => (c.id === activeSavedId ? {
            ...c,
            name: cleanName || c.name,
            endpoint: cleanEp,
            model: cleanModel,
            headers: cleanHeaders,
            models: normalizedDiscovered.slice(0, 100),
          } : c))
        }
        const patch = {
          modelEnabled: true,
          chatChannel: isHostMode ? 'host' : (activeSavedId || 'custom'),
          chatChannelName: cleanName,
          chatHostProvider: isHostMode ? hostProvider : '',
          chatApiEndpoint: cleanEp,
          chatModel: cleanModel,
          chatHeaders: cleanHeaders,
          chatChannels: nextChannels,
          chatDiscoveredModels: normalizedDiscovered.slice(0, 200),
        }
        const r = await postJson('/model-connect', {
          apiKey: apiKeyDraft.trim(),
          patch,
        })
        setConnectingCall(false)
        if (r.config !== undefined) {
          channelDraftRef.current = false
          editingHeadersRef.current = false
          lastSyncedHeadersRef.current = JSON.stringify(cleanHeaders)
          lastSyncedChannelRef.current = `${patch.chatChannel || ''}|${patch.chatHostProvider || ''}|${cleanName}`
          lastSyncedEndpointRef.current = cleanEp
          lastSyncedModelRef.current = cleanModel
          if (typeof onConnected === 'function') {
            onConnected(r.config, r.secret, r.model)
          }
        }
        if (apiKeyDraft.trim().length > 0 && r.secret?.configured) {
          setApiKeyDraft('')
        }
        if (r.ok === true && r.connected === true) {
          setTestPassed(true)
          setTestResult({
            kind: 'ok',
            text: t('settings.model.connectedOk', { ms: r.latencyMs ?? 1 }),
          })
        } else {
          setTestPassed(false)
          setTestResult({
            kind: 'error',
            text: t('settings.model.connectFail', { reason: r.reason || r.message || 'unknown' }),
          })
        }
      }

      const totalModelOptions = normalizedDiscovered.length + hostFlat.length

      return h('section', { className: 'lx-section', 'data-lianxi-group': 'model' },
        h('h3', { className: 'lx-section-title' }, t('settings.model.title')),
        h('p', { className: 'lx-sub' }, t('settings.model.hint')),

        // 实时模型接通状态指示条
        h('div', {
          className: 'lx-model-conn',
          'data-lianxi-model-conn': isOnline ? 'online' : 'offline',
          'data-conn': isOnline ? 'online' : 'offline',
        },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 } },
            h('span', { className: 'lx-model-conn-dot' }),
            isOnline ? t('settings.model.conn.online') : t('settings.model.conn.offline'),
          ),
          h('span', { className: 'lx-item-meta' },
            isOnline
              ? (modelStatus?.model || config.chatModel || '')
              : (modelStatus?.lastError ? String(modelStatus.lastError).slice(0, 38) : (config.chatModel || '')),
          ),
        ),

        h(SwitchRow, {
          label: t('settings.model.enabled'),
          checked: config.modelEnabled === true,
          disabled: pending,
          onChange: (next) => toggle('modelEnabled', next),
        }),

        // 渠道选择与自定义渠道管理栏
        h('div', { className: 'lx-channel-bar', 'data-lianxi-channel-bar': true },
          h('div', { className: 'lx-channel-top' },
            h('span', { className: 'lx-row-label' }, t('settings.model.channel')),
            h('div', { className: 'lx-channel-actions' },
              h('button', {
                type: 'button',
                className: 'lx-button lx-btn-xs',
                disabled: pending,
                'data-lianxi-channel-add': true,
                onClick: handleAddCustomChannel,
              }, t('settings.model.channel.add')),
              activeSavedId !== null && h('button', {
                type: 'button',
                className: 'lx-button-danger lx-btn-xs',
                disabled: pending,
                'data-lianxi-channel-delete': true,
                onClick: handleRemoveCustomChannel,
              }, t('settings.model.channel.remove')),
            ),
          ),
          h('select', {
            className: 'lx-select',
            style: { maxWidth: 'none', width: '100%' },
            value: channelSelect,
            disabled: pending,
            'aria-label': t('settings.model.channel'),
            'data-lianxi-channel-select': true,
            onChange: (e) => handleChannelChange(e.target.value),
          },
            h('option', { value: 'custom', key: 'custom' }, t('settings.model.channel.custom')),
            ...savedChannels.map((c) => h('option', { key: 'saved:' + c.id, value: 'saved:' + c.id },
              t('settings.model.channel.savedPrefix') + c.name + (c.model ? ` (${c.model})` : ''),
            )),
            ...(providers ?? []).map((p) => h('option', { key: 'host:' + p.provider, value: 'host:' + p.provider },
              t('settings.model.channel.hostPrefix') + p.displayName + ` (${(p.models || []).length})`,
            )),
          ),
          h('div', { className: 'lx-row', style: { padding: '4px 0 0', borderBottom: 0 } },
            h('span', { className: 'lx-row-label' }, t('settings.model.channel.name')),
            h('input', {
              type: 'text',
              className: 'lx-text',
              value: channelName,
              placeholder: t('settings.model.channel.namePlaceholder'),
              disabled: pending,
              'aria-label': t('settings.model.channel.name'),
              'data-lianxi-channel-name': true,
              onChange: (e) => setChannelName(e.target.value),
              onBlur: () => {
                if (channelName.trim() !== String(config.chatChannelName || '')) {
                  apply({ chatChannelName: channelName.trim() })
                }
              },
            }),
          ),
        ),

        // API 接口地址（兼容原有 aria-label 与 onBlur 提交）
        h('div', { className: 'lx-row', 'data-lianxi-row': 'text' },
          h('span', { className: 'lx-row-label' }, t('settings.model.endpoint')),
          h('input', {
            type: 'text',
            className: 'lx-text',
            value: endpointDraft,
            placeholder: t('settings.model.endpointPlaceholder'),
            disabled: pending,
            autoComplete: 'off',
            spellCheck: false,
            'aria-label': t('settings.model.endpoint'),
            onChange: (e) => {
              setEndpointDraft(e.target.value)
              setTestPassed(false)
            },
            onBlur: () => {
              const next = endpointDraft.trim()
              if (next !== String(config.chatApiEndpoint || '')) apply({ chatApiEndpoint: next })
            },
            onKeyDown: (e) => {
              if (e.key === 'Enter') {
                const next = endpointDraft.trim()
                if (next !== String(config.chatApiEndpoint || '')) apply({ chatApiEndpoint: next })
              }
            },
          }),
        ),

        // 内联 API 密钥输入（主密钥 secret:main，直接集成在模型卡片内，去掉独立密钥页的功能重叠）
        h('div', { className: 'lx-channel-bar', 'data-lianxi-group': 'secret', 'data-lianxi-model-key-box': true },
          h('div', { className: 'lx-channel-top' },
            h('span', { className: 'lx-row-label' }, t('settings.model.apiKey')),
            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
              keyConfigured && secret.masked ? h('code', { className: 'lx-masked' }, secret.masked) : null,
              h('span', {
                className: 'lx-badge',
                'data-lianxi-secret-state': keyConfigured ? 'configured' : 'missing',
                'data-tone': keyConfigured ? 'ok' : 'warn',
              }, keyConfigured ? t('settings.secret.configured') : t('settings.secret.missing')),
            ),
          ),
          h('div', { className: 'lx-secret-input' },
            h('input', {
              type: 'password',
              className: 'lx-input',
              value: apiKeyDraft,
              placeholder: t('settings.model.apiKeyPlaceholder'),
              autoComplete: 'off',
              'data-lianxi-secret-input': true,
              'data-lianxi-model-key-input': true,
              onChange: (e) => {
                setApiKeyDraft(e.target.value)
                setTestPassed(false)
              },
            }),
            h('button', {
              type: 'button',
              className: 'lx-button',
              disabled: secretBusy || apiKeyDraft.trim().length === 0,
              'data-lianxi-secret-submit': true,
              onClick: handleSaveMainSecret,
            }, t('settings.secret.submit')),
          ),
          secretResult !== null && h('p', {
            className: 'lx-notice',
            'data-lianxi-notice': secretResult.kind,
          }, secretResult.text),
        ),

        // 自定义请求头 (Custom Headers) 编辑器
        h('div', { className: 'lx-headers-box', 'data-lianxi-custom-headers': true },
          h('div', { className: 'lx-headers-head' },
            h('span', { className: 'lx-row-label' },
              t('settings.model.headers'),
              headerRows.length > 0 ? ` (${headerRows.length})` : '',
            ),
            h('div', { className: 'lx-channel-actions' },
              h('button', {
                type: 'button',
                className: 'lx-button lx-btn-xs',
                'data-lianxi-header-batch-toggle': true,
                onClick: () => setShowBatchPaste(!showBatchPaste),
              }, t('settings.model.headers.batch')),
              h('button', {
                type: 'button',
                className: 'lx-button lx-btn-xs',
                'data-lianxi-header-add': true,
                onClick: () => {
                  editingHeadersRef.current = true
                  setHeaderRows([...headerRows, { key: '', value: '' }])
                  setTestPassed(false)
                },
              }, t('settings.model.headers.add')),
            ),
          ),
          showBatchPaste && h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
            h('textarea', {
              className: 'lx-header-textarea',
              value: batchText,
              placeholder: t('settings.model.headers.batchHint'),
              'data-lianxi-header-batch-input': true,
              onChange: (e) => setBatchText(e.target.value),
            }),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
              h('button', {
                type: 'button',
                className: 'lx-button lx-btn-xs',
                'data-lianxi-header-batch-apply': true,
                onClick: () => {
                  const parsed = parseBatchHeadersText(batchText)
                  if (parsed.length > 0) {
                    const mergedRows = [...headerRows.filter((r) => r.key.trim()), ...parsed]
                    setHeaderRows(mergedRows)
                    setBatchText('')
                    setShowBatchPaste(false)
                    setTestPassed(false)
                    commitHeaders(mergedRows)
                  }
                },
              }, t('settings.model.headers.batchApply')),
            ),
          ),
          headerRows.length === 0
            ? h('span', { className: 'lx-hint' }, t('settings.model.headers.empty'))
            : headerRows.map((row, idx) => h('div', { className: 'lx-header-row', key: idx },
              h('input', {
                type: 'text',
                className: 'lx-text',
                value: row.key,
                placeholder: t('settings.model.headers.keyPlaceholder'),
                'data-lianxi-header-key': idx,
                onChange: (e) => {
                  editingHeadersRef.current = true
                  const next = headerRows.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r))
                  setHeaderRows(next)
                  setTestPassed(false)
                },
                onBlur: () => commitHeaders(headerRows),
              }),
              h('input', {
                type: 'text',
                className: 'lx-text',
                value: row.value,
                placeholder: t('settings.model.headers.valPlaceholder'),
                'data-lianxi-header-val': idx,
                onChange: (e) => {
                  editingHeadersRef.current = true
                  const next = headerRows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r))
                  setHeaderRows(next)
                  setTestPassed(false)
                },
                onBlur: () => commitHeaders(headerRows),
              }),
              h('button', {
                type: 'button',
                className: 'lx-button-danger lx-btn-xs',
                'data-lianxi-header-del': idx,
                onClick: () => {
                  const next = headerRows.filter((_, i) => i !== idx)
                  setHeaderRows(next)
                  setTestPassed(false)
                  commitHeaders(next)
                },
              }, '×'),
            )),
        ),

        // 获取模型列表 + 选择已有模型列表（当前渠道拉取到的模型 + DSH 宿主已有模型列表）
        h('div', { className: 'lx-model-picker-bar', 'data-lianxi-row': 'model-picker' },
          h('div', { className: 'lx-headers-head' },
            h('span', { className: 'lx-row-label' }, t('settings.model.pick')),
            h('button', {
              type: 'button',
              className: 'lx-button lx-btn-xs',
              disabled: fetchingModels || pending,
              'data-lianxi-fetch-models': true,
              onClick: handleFetchModels,
            }, fetchingModels ? t('settings.model.fetchingModels') : t('settings.model.fetchModels')),
          ),
          fetchNotice !== null && h('p', {
            className: 'lx-test-banner',
            'data-test-state': fetchNotice.kind,
            'data-lianxi-fetch-models-result': fetchNotice.kind,
          }, fetchNotice.text),
          h('select', {
            className: 'lx-select',
            value: '',
            disabled: pending,
            'aria-label': t('settings.model.pick'),
            onChange: (event) => {
              const rawVal = String(event.target.value)
              if (!rawVal) return
              setTestPassed(false)
              if (rawVal.startsWith('fetched:')) {
                const idx = Number(rawVal.slice(8))
                const picked = normalizedDiscovered[idx]
                if (!picked) return
                setModelDraft(picked.id)
                apply({ chatModel: picked.id })
                return
              }
              const pick = hostFlat[Number(rawVal)]
              if (!pick) return
              setModelDraft(pick.model.id)
              const patch = { chatModel: pick.model.id }
              if (pick.provider.baseURL) {
                let ep = String(pick.provider.baseURL).replace(/\/+$/, '')
                if (!/\/v\d+$/i.test(ep)) ep += '/v1'
                setEndpointDraft(ep)
                patch.chatApiEndpoint = ep
              }
              apply(patch)
            },
          },
            h('option', { value: '', key: '' }, totalModelOptions === 0 ? t('settings.model.none') : t('settings.model.pick')),
            ...(normalizedDiscovered.length > 0
              ? [
                h('option', { value: '', key: 'grp-fetched', disabled: true }, t('settings.model.group.fetched')),
                ...normalizedDiscovered.map((m, i) => h('option', { key: 'f-' + i, value: 'fetched:' + i },
                  m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id,
                )),
              ]
              : []),
            ...(hostFlat.length > 0
              ? [
                h('option', { value: '', key: 'grp-host', disabled: true }, t('settings.model.group.host')),
                ...hostFlat.map((o, i) => h('option', { key: 'h-' + i, value: String(i) },
                  `${o.provider.displayName} · ${o.model.name}`,
                )),
              ]
              : []),
          ),
        ),

        // 模型名称（支持从上面下拉框选，也支持手动输入）
        h('div', { className: 'lx-row', 'data-lianxi-row': 'text' },
          h('span', { className: 'lx-row-label' }, t('settings.model.name')),
          h('input', {
            type: 'text',
            className: 'lx-text',
            value: modelDraft,
            placeholder: t('settings.model.namePlaceholder'),
            disabled: pending,
            autoComplete: 'off',
            spellCheck: false,
            'aria-label': t('settings.model.name'),
            onChange: (e) => {
              setModelDraft(e.target.value)
              setTestPassed(false)
            },
            onBlur: () => {
              const next = modelDraft.trim()
              if (next !== String(config.chatModel || '')) apply({ chatModel: next })
            },
            onKeyDown: (e) => {
              if (e.key === 'Enter') {
                const next = modelDraft.trim()
                if (next !== String(config.chatModel || '')) apply({ chatModel: next })
              }
            },
          }),
        ),

        h(NumberRow, {
          label: t('settings.model.timeout'),
          value: config.modelTimeoutMs ?? 60000,
          min: 1000,
          max: 600000,
          disabled: pending,
          onCommit: (next) => apply({ modelTimeoutMs: next }),
        }),
        h(NumberRow, {
          label: t('settings.model.maxTokens'),
          value: config.modelMaxTokens ?? 800,
          min: 16,
          max: 32000,
          disabled: pending,
          onCommit: (next) => apply({ modelMaxTokens: next }),
        }),
        h(NumberRow, {
          label: t('settings.model.temperature'),
          value: config.modelTemperature ?? null,
          min: 0,
          max: 2,
          float: true,
          step: 0.1,
          nullable: true,
          disabled: pending,
          onCommit: (next) => apply({ modelTemperature: next }),
        }),

        // 测试调用结果反馈横幅
        testResult !== null && h('p', {
          className: 'lx-test-banner',
          'data-test-state': testResult.kind,
          'data-lianxi-model-test-result': testResult.kind,
        }, testResult.text),

        // 底部操作按钮：测试调用 + 保存并立即接通
        h('div', { className: 'lx-model-actions' },
          h('button', {
            type: 'button',
            className: 'lx-button',
            disabled: testingCall || connectingCall || pending,
            'data-lianxi-model-test': true,
            onClick: handleTestCall,
          }, testingCall ? t('settings.model.testingCall') : t('settings.model.testCall')),
          h('button', {
            type: 'button',
            className: 'lx-button-primary',
            disabled: connectingCall || testingCall || pending,
            'data-lianxi-model-connect': true,
            onClick: handleSaveAndConnect,
          }, connectingCall
            ? t('settings.model.connecting')
            : (testPassed ? t('settings.model.saveConnectReady') : t('settings.model.saveConnect'))),
        ),
      )
    }

    function SelectRow({ label, value, options, disabled, onCommit }) {
      return h('div', { className: 'lx-row', 'data-lianxi-row': 'select' },
        h('span', { className: 'lx-row-label' }, label),
        h('select', {
          className: 'lx-select',
          value: String(value === undefined ? '' : value),
          disabled: disabled === true,
          'aria-label': label,
          onChange: (event) => onCommit(event.target.value),
        }, options.map((option) => h('option', { key: option, value: option }, option))),
      )
    }

    function TextRow({ label, value, placeholder, disabled, onCommit }) {
      const [draft, setDraft] = useState(String(value === undefined || value === null ? '' : value))
      useEffect(() => {
        setDraft(String(value === undefined || value === null ? '' : value))
      }, [value])
      const commit = useCallback(() => {
        const next = draft.trim()
        if (next !== String(value === undefined || value === null ? '' : value)) onCommit(next)
      }, [draft, value, onCommit])
      return h('div', { className: 'lx-row', 'data-lianxi-row': 'text' },
        h('span', { className: 'lx-row-label' }, label),
        h('input', {
          type: 'text',
          className: 'lx-text',
          value: draft,
          placeholder,
          disabled: disabled === true,
          autoComplete: 'off',
          spellCheck: false,
          'aria-label': label,
          onChange: (event) => setDraft(event.target.value),
          onBlur: commit,
          onKeyDown: (event) => {
            if (event.key === 'Enter') commit()
          },
        }),
      )
    }

    function TimeRow({ label, value, end }) {
      return h('div', { className: 'lx-row', 'data-lianxi-row': 'time' },
        h('span', { className: 'lx-row-label' }, label),
        h('span', { className: 'lx-time-value' }, value + ' – ' + end),
      )
    }

    function ConfirmDialog({ title, body, confirmLabel, cancelLabel, onConfirm, onCancel }) {
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onCancel()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [onCancel])

      return h('div', { className: 'lx-dialog-backdrop', role: 'presentation' },
        h('div', {
          className: 'lx-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': title,
          'data-lianxi-dialog': 'confirm',
        },
          h('h4', { className: 'lx-dialog-title' }, title),
          h('p', { className: 'lx-dialog-body' }, body),
          h('div', { className: 'lx-dialog-actions' },
            h('button', {
              type: 'button',
              className: 'lx-button',
              'data-lianxi-confirm': 'cancel',
              onClick: onCancel,
            }, cancelLabel),
            h('button', {
              type: 'button',
              className: 'lx-button-danger',
              'data-lianxi-confirm': 'accept',
              onClick: onConfirm,
            }, confirmLabel),
          ),
        ),
      )
    }

    function SecretBlock({ secret, t, name, label, onSaved }) {
      const [value, setValue] = useState('')
      const [busy, setBusy] = useState(false)
      const [result, setResult] = useState(null)
      const configured = secret !== null && secret !== undefined && secret.configured === true

      const submit = useCallback(async () => {
        if (value.trim().length === 0) return
        setBusy(true)
        setResult(null)
        const answer = await postJson('/secret', name === undefined ? { value } : { name, value })
        setBusy(false)
        if (answer.ok === true) {
          setValue('')
          setResult({ kind: 'ok', text: t('settings.secret.saved') })
          // 保存成功：把新的「已配置 + 掩码」交回上层，徽标立刻跟着变（不用刷新）
          if (typeof onSaved === 'function' && answer.secret !== undefined) onSaved(name === undefined ? 'main' : name, answer.secret)
        } else {
          setResult({ kind: 'error', text: answer.message || answer.reason || 'unknown' })
        }
      }, [value, t, name, onSaved])

      return h('div', { className: 'lx-channel-bar', 'data-lianxi-group': name === undefined ? 'secret' : 'secret-' + name },
        h('div', { className: 'lx-channel-top' },
          h('span', { className: 'lx-row-label' }, label === undefined ? t('settings.secret.label') : label),
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
            configured && secret.masked ? h('code', { className: 'lx-masked' }, secret.masked) : null,
            h('span', {
              className: 'lx-badge',
              'data-lianxi-secret-state': configured ? 'configured' : 'missing',
              'data-tone': configured ? 'ok' : 'warn',
            }, configured ? t('settings.secret.configured') : t('settings.secret.missing')),
          ),
        ),
        h('div', { className: 'lx-secret-input' },
          h('input', {
            type: 'password',
            className: 'lx-input',
            value,
            placeholder: t('settings.secret.placeholder'),
            autoComplete: 'off',
            'data-lianxi-secret-input': true,
            onChange: (event) => setValue(event.target.value),
          }),
          h('button', {
            type: 'button',
            className: 'lx-button',
            disabled: busy || value.trim().length === 0,
            'data-lianxi-secret-submit': true,
            onClick: submit,
          }, t('settings.secret.submit')),
        ),
        result !== null && h('p', {
          className: 'lx-notice',
          'data-lianxi-notice': result.kind,
        }, result.text),
      )
    }

    function SettingsBody({ t }) {
      const [config, setConfig] = useState(null)
      const [secret, setSecret] = useState(null)
      const [secrets, setSecrets] = useState({})
      const [modelStatus, setModelStatus] = useState(null)
      const [notice, setNotice] = useState(null)
      const [pending, setPending] = useState(false)
      const [confirming, setConfirming] = useState(null)
      const [subTab, setSubTab] = useState('core')
      const [moodTheme, setMoodTheme] = useState('calm')

      const load = useCallback(async () => {
        const result = await getJson('/config')
        if (result.ok === true) {
          setConfig(result.config === undefined ? null : result.config)
          setSecret(result.secret === undefined ? null : result.secret)
          setSecrets(result.secrets === undefined || result.secrets === null ? {} : result.secrets)
        } else {
          setNotice({ kind: 'error', text: result.message || result.reason || 'unknown' })
        }
      }, [])

      useEffect(() => {
        load()
      }, [load])

      // 配置被别人改了（比如直接编辑 config.json、另一个窗口的设置面板）时，
      // 这里的开关跟着变，不用刷新页面；同时跟随她的实时情绪主题色。
      useEffect(() => statusHub.subscribe(
        (status) => {
          if (status === null || status === undefined) return
          setMoodTheme(moodThemeOf(status, dominantEmotion(status.emotion?.dims)))
          if (status.model !== undefined) setModelStatus(status.model)
          if (status.config === undefined) return
          setConfig((previous) => {
            if (previous === null) return status.config
            // 逐字段比（对象/数组按内容序列化比，避免 SSE 每帧 JSON.parse 产生新对象引用导致无谓重渲染与草稿丢失）。
            let changed = false
            const allKeys = new Set([...Object.keys(previous), ...Object.keys(status.config)])
            for (const key of allKeys) {
              const a = previous[key]
              const b = status.config[key]
              if (a === b) continue
              if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
                if (JSON.stringify(a) === JSON.stringify(b)) continue
              }
              changed = true
              break
            }
            return changed ? status.config : previous
          })
        },
        () => {
          // 设置面板已经有 load() 自己拉，出错不额外提示。
        },
      ), [])

      const apply = useCallback(async (patch) => {
        setPending(true)
        setNotice(null)
        const result = await postJson('/config', { patch })
        setPending(false)
        if (result.ok === true) {
          setConfig(result.config === undefined ? null : result.config)
          setNotice({ kind: 'ok', text: t('settings.saved') })
        } else {
          setNotice({ kind: 'error', text: result.message || result.reason || 'unknown' })
        }
      }, [t])

      const toggle = useCallback((key, next) => {
        const guarded = (DANGER_GUARDS.indexOf(key) >= 0 && next === true)
          || (GOVERNANCE_GUARDS.indexOf(key) >= 0 && next === false)
        if (guarded) {
          setConfirming({ key, next })
          return
        }
        apply({ [key]: next })
      }, [apply])

      // 密钥保存成功：上层的「已配置 / 掩码」立刻更新
      const secretSaved = useCallback((name, state) => {
        if (name === 'main') setSecret(state)
        setSecrets((previous) => ({ ...previous, [name]: state }))
      }, [])

      const confirmYes = useCallback(() => {
        if (confirming === null) return
        const target = confirming
        setConfirming(null)
        apply({ [target.key]: target.next })
      }, [confirming, apply])

      if (config === null) {
        return h('div', { className: 'lx-page', 'data-lianxi-settings': 'loading' },
          h(PageHead, { t, part: 'settings', conn: 'loading' }),
          h('p', { className: 'lx-notice' },
            notice === null ? t('settings.loading') : t('settings.unavailable')),
        )
      }

      const SETTINGS_TABS = [
        { id: 'core', label: t('tab.settings.core') },
        { id: 'ai', label: t('tab.settings.ai') },
        { id: 'gov', label: t('tab.settings.gov') },
      ]

      return h('div', { className: 'lx-page', 'data-lianxi-settings': 'ready', 'data-lianxi-mood': moodTheme },
        h(PageHead, { t, part: 'settings', conn: 'online' }),
        confirming !== null && h(ConfirmDialog, {
          key: confirming.key,
          title: t('settings.confirm.' + confirming.key + '.title'),
          body: t('settings.confirm.' + confirming.key + '.body'),
          confirmLabel: t('settings.confirm.accept'),
          cancelLabel: t('settings.confirm.cancel'),
          onConfirm: confirmYes,
          onCancel: () => setConfirming(null),
        }),

        h(DeckTabs, {
          tabs: SETTINGS_TABS,
          active: subTab,
          onSelect: (id) => {
            setSubTab(id)
            setNotice(null)
          },
        }),

        notice !== null && h('p', {
          className: 'lx-notice',
          'data-lianxi-notice': notice.kind,
        }, notice.text),

        // ─── 设置子屏 01：核心·节律（功能开关 + 时段 + 预算） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'core', hidden: subTab !== 'core' },
          // 功能开关
          h('section', { className: 'lx-section', 'data-lianxi-group': 'features' },
            h('h3', { className: 'lx-section-title' }, t('settings.features.title')),
            h(SwitchRow, {
              label: t('settings.features.engine'),
              checked: config.engineEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('engineEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.features.muse'),
              checked: config.museEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('museEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.features.speak'),
              checked: config.speakEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('speakEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.features.sleep'),
              checked: config.sleepEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('sleepEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.features.feel'),
              checked: config.feelEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('feelEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.features.inject'),
              checked: config.stateInjectEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('stateInjectEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.features.evolution'),
              hint: t('settings.features.evolution.hint'),
              danger: true,
              checked: config.selfEvolutionEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('selfEvolutionEnabled', next),
            }),
          ),

          // 时段
          h('section', { className: 'lx-section', 'data-lianxi-group': 'windows' },
            h('h3', { className: 'lx-section-title' }, t('settings.windows.title')),
            h(TimeRow, {
              label: t('settings.windows.quiet'),
              value: formatClockTime(config.quietStart),
              end: formatClockTime(config.quietEnd),
            }),
            h(TimeRow, {
              label: t('settings.windows.speak'),
              value: formatClockTime(config.speakStart),
              end: formatClockTime(config.speakEnd),
            }),
            h(NumberRow, {
              label: t('settings.windows.deepTidy'),
              value: config.deepTidyHour,
              min: 0,
              max: 23,
              disabled: pending,
              onCommit: (next) => apply({ deepTidyHour: next }),
            }),
          ),

          // 预算
          h('section', { className: 'lx-section', 'data-lianxi-group': 'budget' },
            h('h3', { className: 'lx-section-title' }, t('settings.budget.title')),
            h(NumberRow, {
              label: t('settings.budget.dailyLimit'),
              value: config.dailyLimit,
              min: 1,
              max: 999,
              disabled: pending,
              onCommit: (next) => apply({ dailyLimit: next }),
            }),
            h(SelectRow, {
              label: t('settings.budget.writeGate'),
              value: config.writeGate,
              options: ['warn', 'enforce', 'off'],
              disabled: pending,
              onCommit: (next) => apply({ writeGate: next }),
            }),
          ),
        ),

        // ─── 设置子屏 02：模型·工具（模型接口工作台 + 画图 + 搜索，各服务密钥直接内聚于本卡，消除跨页重叠） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'ai', hidden: subTab !== 'ai' },
          // 模型（读情绪的脑子：自定义渠道 + 自定义请求地址 + 主密钥 + 自定义请求头 + 获取模型 + 测试调用并保存连接）
          h(ModelApiSection, {
            t,
            config,
            secret,
            modelStatus,
            pending,
            toggle,
            apply,
            onSecretSaved: (state) => secretSaved('main', state),
            onConnected: (nextCfg, nextSec, nextMod) => {
              if (nextCfg !== undefined && nextCfg !== null) setConfig(nextCfg)
              if (nextSec !== undefined && nextSec !== null) secretSaved('main', nextSec)
              if (nextMod !== undefined) setModelStatus(nextMod)
            },
          }),

          // 画图：API 没配好就默认不画（内嵌画图密钥，不再拆去独立标签页重叠）
          h('section', { className: 'lx-section', 'data-lianxi-group': 'image' },
            h('h3', { className: 'lx-section-title' }, t('settings.image.title')),
            h(SwitchRow, {
              label: t('settings.image.enabled'),
              hint: t('settings.image.hint'),
              checked: config.imageEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('imageEnabled', next),
            }),
            h(SelectRow, {
              label: t('settings.image.provider'),
              value: config.imageProvider,
              options: ['openai', 'custom'],
              disabled: pending,
              onCommit: (next) => apply({ imageProvider: next }),
            }),
            h(TextRow, {
              label: t('settings.image.endpoint'),
              value: config.imageApiEndpoint,
              placeholder: t('settings.image.endpointPlaceholder'),
              disabled: pending,
              onCommit: (next) => apply({ imageApiEndpoint: next }),
            }),
            h(TextRow, {
              label: t('settings.image.model'),
              value: config.imageModel,
              disabled: pending,
              onCommit: (next) => apply({ imageModel: next }),
            }),
            h(SecretBlock, {
              secret: secrets.image,
              t,
              name: 'image',
              label: t('settings.image.key'),
              onSaved: secretSaved,
            }),
          ),

          // 搜索：没配密钥就降级免费（内嵌搜索密钥，避免误把密钥填进 API 地址框）
          h('section', { className: 'lx-section', 'data-lianxi-group': 'search' },
            h('h3', { className: 'lx-section-title' }, t('settings.search.title')),
            h('p', { className: 'lx-sub' }, t('settings.search.hint')),
            h(SelectRow, {
              label: t('settings.search.provider'),
              value: config.searchProvider,
              options: ['tavily', 'free'],
              disabled: pending,
              onCommit: (next) => apply({ searchProvider: next }),
            }),
            h(TextRow, {
              label: t('settings.search.endpoint'),
              value: config.searchApiEndpoint,
              placeholder: t('settings.image.endpointPlaceholder'),
              disabled: pending,
              onCommit: (next) => apply({ searchApiEndpoint: next }),
            }),
            h(SecretBlock, {
              secret: secrets.search,
              t,
              name: 'search',
              label: t('settings.search.key'),
              onSaved: secretSaved,
            }),
          ),
        ),

        // ─── 设置子屏 03：治理·清理（治理 + 日志清理） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'gov', hidden: subTab !== 'gov' },
          // 治理
          h('section', { className: 'lx-section', 'data-lianxi-group': 'governance' },
            h('h3', { className: 'lx-section-title' }, t('settings.governance.title')),
            h(SwitchRow, {
              label: t('settings.governance.review'),
              checked: config.reviewEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('reviewEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.governance.audit'),
              checked: config.auditEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('auditEnabled', next),
            }),
            h(SwitchRow, {
              label: t('settings.governance.encryption'),
              checked: config.encryptionEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('encryptionEnabled', next),
            }),
          ),

          // 日志清理：每类单独设保留天数，0 = 这一类永不清理
          h('section', { className: 'lx-section', 'data-lianxi-group': 'retention' },
            h('h3', { className: 'lx-section-title' }, t('settings.retention.title')),
            h('p', { className: 'lx-sub' }, t('settings.retention.hint')),
            h(SwitchRow, {
              label: t('settings.retention.enabled'),
              checked: config.retentionEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('retentionEnabled', next),
            }),
            RETENTION_KINDS.map((kind) => h(NumberRow, {
              key: kind,
              label: t('settings.retention.days', { kind: t('status.retention.kind.' + kind) }),
              value: (config.retentionDays && config.retentionDays[kind]) ?? RETENTION_DEFAULT_DAYS[kind],
              min: 0,
              max: 3650,
              disabled: pending || config.retentionEnabled !== true,
              onCommit: (next) => apply({ retentionDays: { ...RETENTION_DEFAULT_DAYS, ...(config.retentionDays || {}), [kind]: next } }),
            })),
          ),
        ),
      )
    }

    // ---- 左侧导航的图标（细线，跟着主题色；和别的插件一个风格） ----
    function navIcon(paths) {
      return function NavIcon(props) {
        return h('svg', {
          width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': 'true', style: { display: 'block', flex: '0 0 auto' },
        }, paths.map((d, i) => h('path', { key: i, d })))
      }
    }
    const NAV_STATUS = navIcon(['M12 3.5 20 7.5v9L12 20.5 4 16.5v-9L12 3.5Z', 'M4 7.5 12 11.5l8-4', 'M12 11.5v9'])
    const NAV_SETTINGS = navIcon(['M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z', 'M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z'])
    const NAV_WORK = navIcon(['M3.5 8.5 8.5 4l2 1.5L6 9.5 3.5 8.5Z', 'M8.5 4 12 6.5l-6 8-3.5-2.5 6-8Z', 'M12 6.5l3.5 2L13 12l-1-5.5Z', 'M15.5 8.5 20 12l-3 2-3.5-2 2-3.5Z', 'M8 13.5l2 1.5', 'M14 11.5l2 1.5'])

    // ---- 注册 ----
    const PACKAGE_ID = '@local/lianxi-panel'
    const STATUS_KIND = 'lianxi-status'
    const SETTINGS_KIND = 'lianxi-settings'

    return {
      inject: ['slots', 'sidebarRightTabs', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'lianxi-panel: dictionaries')
        ctx.effect(() => injectStyles(), 'lianxi-panel: styles')

        // 状态页：只读可视化。
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: PACKAGE_ID + '#status',
          kind: STATUS_KIND,
          priority: 'extension',
          title: () => t('type.status.label'),
          guide: [{
            id: 'status',
            order: 20,
            title: () => t('guide.status.title'),
            description: () => t('guide.status.description'),
          }],
        }), 'lianxi-panel: 状态页类型')

        // 设置页：配置管理。
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: PACKAGE_ID + '#settings',
          kind: SETTINGS_KIND,
          priority: 'extension',
          title: () => t('type.settings.label'),
          guide: [{
            id: 'settings',
            order: 21,
            title: () => t('guide.settings.title'),
            description: () => t('guide.settings.description'),
          }],
        }), 'lianxi-panel: 设置页类型')

        // 两个正文各自注册在 sidebar.right.pane.tab 席位下。
        // key 是 tab 定义的 id，extension 与 builtin 各占一个格位。
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: PACKAGE_ID + '#status', locale: NS },
          StatusBody,
        )), 'lianxi-panel: 状态页正文')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: PACKAGE_ID + '#settings', locale: NS },
          SettingsBody,
        )), 'lianxi-panel: 设置页正文')

        // ---- 左侧主导航（三行）+ 主区页面 ----
        // 左边那栏的契约（读 dsh-client-ui-sidebar / -layout 源码确认）：
        //   sidebar.panellist  注册 { id, order, label }：点击后框架调 layout.selectPanel(id)
        //   main               注册 { name:'main', key: id }：主区按 activePanelId 当 entryKey 取用
        // 两个 slot 的 id 必须完全一致，否则点左边那行会抛 `main panel "x" is not registered`。
        const NAV = [
          { key: PACKAGE_ID + '#nav-work', order: 40, label: () => t('type.work.label'), icon: NAV_WORK, body: WorkBody },
          { key: PACKAGE_ID + '#nav-status', order: 41, label: () => t('type.status.label'), icon: NAV_STATUS, body: StatusBody },
          { key: PACKAGE_ID + '#nav-settings', order: 43, label: () => t('type.settings.label'), icon: NAV_SETTINGS, body: SettingsBody },
        ]
        for (const item of NAV) {
          ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
            { name: 'sidebar.panellist', id: item.key, order: item.order, label: item.label },
            (props) => h(item.icon, props || {}),
          )), `lianxi-panel: 左侧导航 ${item.key}`)
          ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register(
            { name: 'main', key: item.key },
            () => h('div', { className: 'lx-main', 'data-lianxi-main': item.key }, h(item.body, { t })),
          )), `lianxi-panel: 主区 ${item.key}`)
        }
      },
    }
  },
})
