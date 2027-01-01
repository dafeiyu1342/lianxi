// client.js
// 从鲢汐状态页统一进入此刻、工作和设置。旧的设置标签只供已打开的窗口恢复。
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

// 离屏和后台不预约下一帧。静态模式只按状态变化重绘一次。
function displayFrames(canvas, reduce, paint) {
  let frame = null, stopped = false, visible = typeof IntersectionObserver !== 'function'
  const update = () => {
    if (stopped || frame !== null || !visible || document.hidden) return
    if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(tick)
    else paint(performance.now())
  }
  function tick(now) {
    frame = null
    if (stopped || !visible || document.hidden) return
    paint(now)
    if (!reduce.matches) update()
  }
  function refresh() {
    if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
    frame = null
    update()
  }
  const observer = visible ? null : new IntersectionObserver(items => {
    visible = !!items[items.length - 1]?.isIntersecting
    refresh()
  })
  observer?.observe(canvas)
  reduce.addEventListener?.('change', refresh)
  document.addEventListener?.('visibilitychange', refresh)
  update()
  return {
    update,
    destroy() {
      stopped = true
      observer?.disconnect()
      reduce.removeEventListener?.('change', refresh)
      document.removeEventListener?.('visibilitychange', refresh)
      refresh()
    },
  }
}

function createFace(canvas, wordEl, whyEl, motion = true) {
  // 灯屏的大小可以变（通话时铺满整个屏幕）：多出来的灯匀在脸的四周，脸始终在正中
  let W = FACE_W, H = FACE_H, OX = FACE_OX, OY = FACE_OY;
  canvas.width = W * CELL;
  canvas.height = H * CELL;
  const g = canvas.getContext('2d');
  const reduce = motion && typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches:!motion };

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
    const warmth = data.valence == null ? 1 : clamp(data.valence / .25, 0, 1);
    t.joy = data.asleep ? 0 : warmth * clamp((joy - 0.45) * 2.2, 0, 1);
    // 眉：难过、害怕、羞愧 → 里头挑起（正）；生气 → 里头压下（负）；想事 → 一边挑起
    t.brow = clamp(sad + fear * 0.8 + shame * 0.7 - anger * 1.5);
    t.browY = clamp(surprise + fear * 0.4, 0, 1);
    t.browTilt = clamp(think * 1.4, 0, 1);
    t.anger = clamp(anger * 1.3, 0, 1);
    // 嘴角跟随此刻的核心感受。旧版缺失效价时，沿用心境与各维的估算。
    t.smile = data.valence ?? clamp(data.mood * 0.8 + joy * 0.9 - sad * 0.9 - anger * 0.5 - bored * 0.25);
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
    const good = (data.valence ?? data.mood) > 0.15 && sad < 0.3 && calm;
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
    const cs = getComputedStyle(canvas);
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
  let touchTimer = null;
  const frames = displayFrames(canvas, reduce, (now) => {
    if (!reduce.matches && last && now - last < 50) return;
    if (reduce.matches) { flash = null; blinkUntil = 0; }
    const dt = Math.min(0.2, (now - last) / 1000);
    last = now;
    const t = target(now);
    const k = reduce.matches ? 1 : 1 - Math.exp(-dt * 5);
    for (const key of Object.keys(t)) cur[key] += (t[key] - cur[key]) * (key === 'lookX' || key === 'lookY' ? Math.min(1, k * 2.5) : k);
    draw(now);
  });

  function describe() {
    frames.update();
    const top = data.top?.value >= 0.3 ? data.top : null;
    let word;
    if (data.asleep) word = '睡着了';
    else if (touch) word = { pat: '摸头', poke: '戳脸', feed: '喂饭团' }[touch.kind];
    else if (data.talking) word = '在说话';
    else if (scene === 'listen') word = '在听你说';
    else if (scene === 'think') word = '在想事';
    else if (scene === 'drowsy') word = '困了';
    else if (scene === 'rest') word = '休息中';
    else if (scene === 'eager') word = '跃跃欲试';
    else if (data.label) word = data.label;
    else if (top) word = top.dim;
    else if (data.sleepy > 0.7) word = '困了';
    else word = data.mood > 0.25 ? '心情不错' : data.mood < -0.25 ? '有点低落' : '平静';
    const bits = [];
    if (top && !data.label) bits.push(`${top.dim} ${top.value.toFixed(2)}`);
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
      data.top = p.top;
      data.valence = p.valence;
      data.label = p.label;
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
      clearTimeout(touchTimer);
      touchTimer = setTimeout(() => {
        if (touch?.start === start) { touch = null; describe(); }
      }, touch.until - start);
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
    destroy() { clearTimeout(touchTimer); frames.destroy(); },
  };
}

    const zh = {
      'presence.awake': '醒着',
      'presence.listening': '在听你说',
      'presence.working': '工作模式',
      'presence.rest': '小憩中',
      'presence.asleep': '睡着了',
      'presence.drowsy': '有点困',
      'presence.eager': '有些活跃',
      'presence.offline': '已断开',
      'presence.paused': '已暂停',
      'presence.motion': '动效',
      'presence.attentive': '在听',
      'portrait.scene.01': '花廊回眸',
      'portrait.play.01': '摆尾',
      'portrait.scene.02': '花冠轻语',
      'portrait.play.02': '落花',
      'portrait.scene.03': '侧耳倾听',
      'portrait.play.03': '回声',
      'portrait.scene.05': '午后茶点',
      'portrait.play.05': '甜星',
      'portrait.scene.06': '晨光蝶影',
      'portrait.play.06': '引蝶',
      'portrait.scene.07': '专注时光',
      'portrait.play.07': '纸鹤',
      'portrait.scene.08': '窗边小憩',
      'portrait.play.08': '暖阳',
      'portrait.scene.09': '枕边好梦',
      'portrait.play.09': '梦泡',
      'portrait.scene.10': '花庭鲸影',
      'portrait.play.10': '涟漪',
      'portrait.scene.11': '晨光初醒',
      'portrait.play.11': '晨辉',
      'portrait.hint': '摸摸头顶，点点脸颊或花冠',
      'portrait.audition': '动作预览 · 不影响感受',
      'portrait.noMotion': '开启动效即可预览动作',
      'portrait.systemStill': '系统已启用减少动态',
      'portrait.previewUnavailable': '无法预览动作，仍可选图',
      'portrait.retryClip': '重试视频',
      'portrait.drift': '轻触画面',
      'portrait.patAck': '摸摸头',
      'portrait.pokeAck': '戳戳脸',
      'portrait.feedAck': '尝尝看',
      'portrait.picture': '{companion} · 形象 {id}',
      'portrait.sleeping': '睡得正好',
      'portrait.tidying': '正在整理，稍后再试',
      'portrait.gallery': '形象相册',
      'portrait.pat': '轻摸{companion}的头',
      'portrait.close': '关闭相册',
      'portrait.prev': '上一张',
      'portrait.next': '下一张',
      'portrait.auto': '随心情变化',
      'portrait.use': '设为当前形象',
      'portrait.custom.all': '全部',
      'portrait.custom.builtin': '内置',
      'portrait.custom.mine': '自定义',
      'portrait.custom.import': '导入',
      'portrait.custom.importing': '正在导入…',
      'portrait.custom.importHint': 'PNG / JPG / WebP ≤ 10 MB · MP4 / WebM ≤ 24 MB',
      'portrait.custom.videoTag': '视频',
      'portrait.custom.imageTag': '图片',
      'portrait.custom.empty': '还没有导入自定义形象或状态视频。',
      'portrait.custom.bindTitle': '选择显示状态，再点一次取消',
      'portrait.custom.auto': '按状态切换',
      'portrait.custom.pin': '固定显示',
      'portrait.custom.posterAvatar': '用封面作头像',
      'portrait.custom.slot.awake': '日常',
      'portrait.custom.slot.happy': '开心',
      'portrait.custom.slot.listening': '倾听',
      'portrait.custom.slot.working': '工作',
      'portrait.custom.slot.drowsy': '困倦',
      'portrait.custom.slot.asleep': '入睡',
      'portrait.custom.setAvatar': '设为头像',
      'portrait.custom.clearAvatar': '恢复默认头像',
      'portrait.custom.avatarNow': '当前头像',
      'portrait.custom.activeNow': '当前固定',
      'portrait.custom.delete': '删除',
      'portrait.custom.deleteConfirm': '确认删除这条自定义形象/动画？绑定关系会一并移除。',
      'portrait.custom.err.unsupported-media': '格式不支持，请选择 PNG/JPG/WebP 图片或 MP4/WebM 视频。',
      'portrait.custom.err.too-large': '文件过大：图片上限 10 MB，视频上限 24 MB。',
      'portrait.custom.err.limit': '最多保存 32 个自定义形象与动画。',
      'portrait.custom.err.failed': '操作未能完成，请稍后重试。',
      'portrait.custom.err.stale': '相册有更新，请重新选择。',
      'portrait.custom.err.decode': '这台设备无法读取该文件，请检查格式或编码。',
      'portrait.custom.err.poster': '视频已导入，封面未保存。可在此重试。',
      'portrait.custom.err.unavailable': '自定义相册暂时不可用。',
      'portrait.custom.retryPoster': '重试封面',
      'portrait.custom.retry': '重新加载',
      'portrait.custom.failed': '无法播放',
      'portrait.custom.imageFailed': '图片加载失败',
      'portrait.pixel': '切换到点阵形象',
      'portrait.art': '切换到插画',
      'portrait.slow': '刚刚感受到了，稍等一下',
      'portrait.disabled': '互动需要开启引擎和感受',
      'portrait.unavailable': '暂时没能回应，稍后再试',
      'portrait.sleepFailed': '作息切换失败，请稍后再试',
      'portrait.demo': '离线体验',
      'portrait.calm': '很平静',
      'portrait.bittersweet': '悲喜交集',
      'portrait.mixed': '心情复杂',
      'portrait.dim.喜': '有点开心',
      'portrait.dim.怒': '有些生气',
      'portrait.dim.忧': '有点担心',
      'portrait.dim.思': '若有所思',
      'portrait.dim.悲': '有些难过',
      'portrait.dim.恐': '有点害怕',
      'portrait.dim.惊': '有些意外',
      'portrait.dim.羞愧': '有些不好意思',
      'portrait.dim.内疚': '有点内疚',
      'portrait.dim.自豪': '有些自豪',
      'portrait.dim.感激': '心怀感激',
      'portrait.dim.孤单': '有点孤单',
      'portrait.dim.无聊': '有点无聊',
      'overview.nav': '{companion}面板',
      'overview.status': '此刻',
      'overview.work': '工作',
      'overview.skills': '技能',
      'overview.skillEntry': '打开技能面板',
      'overview.ownerSkills': '这里是鲢汐的技能面板。学习记录、草案和授权只有宿主所有者可以查看。',
      'overview.retryLoad': '重新载入',
      'overview.settings': '设置',
      'overview.memory': '记忆',
      'overview.nodes': '节点',
      'overview.thoughts': '念头',
      'overview.night': '夜间配色',
      'overview.offline': '连接已断开，显示上次收到的状态。',
      'work.focus': '专注工作中',
      'work.normal': '日常相处',
      'work.failed': '未能切换工作模式，请稍后再试。',
      'guide.start': '新手指导',
      'guide.back': '返回',
      'guide.return': '返回新手指导',
      'guide.restricted': '当前仅显示日常设置。请用宿主所有者账号登录，查看指导、模型和权限。',
      'guide.unavailable': '当前无法打开，请先连接支持此功能的宿主。',
      'guide.profile': '认识 {companion}',
      'guide.profileHelp': '可以改名，也可以留空档案。性格、偏好和习惯从实际相处中慢慢形成。',
      'guide.modelHelp': '切换后台任务使用的模型。测试或连接可能收费。',
      'guide.modelSetup': '还没接通后台模型。可选宿主渠道或自填接口，测试和连接可能收费。',
      'guide.budgetHelp': '分别设置日常和睡眠整理的上限。聊天、绘图和连接测试另计。',
      'guide.image': '隐私与绘图',
      'guide.imageHelp': '档案引用需单独授权。启用并配置绘图服务后，画面描述会直接发送给服务商，可能收费。',
      'guide.studioHelp': '从「此刻」打开随笔、画稿和画册。作品不参与自动回忆。',
      'guide.skillsHelp': '授权后从候选起草，回测通过再采纳。全局技能写入 DSH 用户级 SKILL.md，支持技能的项目和 Agent 都能发现。原话和例子留在来源会话。',
      'prefs.model': '对话模型',
      'prefs.budget': '调用预算',
      'prefs.presets': '场景预设',
      'preset.scope': '只改后台预算，所有开关和模型选择保持原样。',
      'preset.economy': '节省调用',
      'preset.quiet': '少打扰',
      'preset.economyHint': '日常最多 12 次，睡眠整理最多 3 次。已有更低上限时保留原值。',
      'preset.quietHint': '主动拟稿份额降为 0，约定提醒也会暂停拟稿。已移交的消息不受影响。',
      'preset.calls': '每日上限（次）',
      'preset.before': '当前',
      'preset.after': '应用后',
      'preset.daily': '日常总额',
      'preset.judge': '情绪判读',
      'preset.speak': '主动拟稿',
      'preset.muse': '走神与写作',
      'preset.sleep': '睡眠整理',
      'preset.auxSleep': '辅助整理',
      'preset.share': '主动份额',
      'preset.total': '后台合计上限',
      'preset.unlimited': '不限',
      'preset.shared': '判读、主动拟稿和走神共用日常总额。随笔和技能复盘也占走神额度。',
      'preset.judgeCap': '辅助判读另限 {n} 次，取它和日常上限中的较低值。',
      'preset.sleepCap': '辅助整理另限 {n} 次，即使睡眠预算不限也受此限制。',
      'preset.sleepRule': '睡眠预算另计，0 表示不限。任一适用额度不足时，相关请求会停止。',
      'preset.reset': '每天午夜按 {zone} 换日。应用或撤销不会清空今天的用量。',
      'preset.system': '宿主系统时区',
      'preset.price': 'DSH 对话单独计量，绘图、搜索、向量服务和连接测试不在表内。单价未知，调用次数不能换算成账单。',
      'preset.off': '后台模型当前已停用。这里只预览预算，不会打开模型。',
      'preset.apply': '应用预设',
      'preset.approve': '确认应用',
      'preset.undo': '撤销上次应用',
      'preset.restore': '确认撤销',
      'preset.restoreHint': '将恢复上一次的预算，可能增加调用次数和费用。',
      'preset.saved': '已应用。离开设置或再次修改配置前，可以撤销。',
      'preset.restored': '已恢复上一次的预算。',
      'preset.same': '当前设置已符合这个预设。',
      'preset.invalid': '预算数据缺失或超出可恢复范围，请先在调用预算中核对。',
      'preset.stale': '设置已变化，请重新核对预览。',
      'preset.failed': '保存未确认，请重新读取设置后再核对。',
      'prefs.back': '全部设置',
      'prefs.usage': '今日已用 {used} / {limit} 次',
      'prefs.limit': '每日上限 {limit} 次',
      'prefs.unlimited': '每日不限次数',
      'prefs.unknown': '未配置',
      'prefs.offline': '未接通',
      'prefs.online': '已接通',
      'prefs.off': '已停用',
      'prefs.quick': '常用',
      'prefs.ai': '工具与服务',
      'prefs.gov': '记忆与维护',
      'prefs.features': '功能开关',
      'prefs.emotion': '名字与表达',
      'prefs.windows': '作息时段',
      'prefs.embed': '语义嵌入',
      'prefs.image': '本子与画图',
      'prefs.search': '联网搜索',
      'prefs.evolution': '回复参数审批',
      'prefs.skill-evolution': '技能进化',
      'prefs.governance': '权限与审计',
      'prefs.archive': '记忆沉淀',
      'prefs.portable': '留念与迁移',
      'portable.keepsake': '留念 HTML',
      'portable.transfer': '迁移 JSON',
      'portable.keepsakeHint': '挑选想留存的条目，下载后可用浏览器离线阅读。',
      'portable.transferHint': '恢复前必须停机。目标目录必须尚未创建，已有空目录也会被拒绝。作品按资料导入，不继承原作者权限。',
      'portable.restore': '如何在新设备恢复',
      'portable.guide': '在插件目录先检查迁移包，再指定新目录名，由恢复工具创建。面板不提供上传或在线覆盖。',
      'portable.folder': '全新目录',
      'portable.profile': '档案',
      'portable.note': '随笔',
      'portable.painting': '画作',
      'portable.categories': '条目类型',
      'portable.scope': '仅列出合格的本机手填档案、署名随笔和在册 PNG 画作。默认排除聊天、凭据、姓名等隐私字段、画稿、提示词和授权。',
      'portable.privacy': '文件为明文，自动筛选无法识别所有隐私。请逐项核对并妥善保管。',
      'portable.count': '已选 {n} 项 · 估计 {size} · 单包上限 32 MiB',
      'portable.excluded': '已排除 {n} 项',
      'portable.preview': '预览清单',
      'portable.confirm': '确认下载',
      'portable.refresh': '刷新清单',
      'portable.clear': '清空选择',
      'portable.clearRefresh': '清空并刷新',
      'portable.prev': '上一页',
      'portable.next': '下一页',
      'portable.limit': '这类已选满 200 项，请分批导出。',
      'portable.transferLimit': '这类已选满 200 项。迁入同一新库的内容需放在一个包里。',
      'portable.transferSize': '超过 32 MiB。请精简成一个包，每包只能恢复到独立的新目录。',
      'portable.busy': '另一个导出请求正在处理，请稍后重试。',
      'portable.list': '正在读取可选清单…',
      'portable.export': '正在准备文件…',
      'portable.download': '已请求下载，请在浏览器中核对文件。',
      'portable.empty': '当前没有可导出的条目。',
      'portable.stale': '条目有变化，已清空选择。请刷新清单后重新核对。',
      'portable.too-large': '文件超过 32 MiB，请减少选择后分批导出。',
      'portable.invalid': '清单或文件未通过检查，请刷新后重试。',
      'portable.unavailable': '当前版本或浏览器暂不支持导出。',
      'portable.storage': '本地资料暂时无法读取，请稍后刷新。',
      'portable.failed': '没有取得完整结果，请检查连接后重试。',
      'prefs.backup': '自动备份',
      'prefs.aux': '辅助模型',
      'aux.scope': '按需把判读或睡眠整理交给一个 DSH 模型。主聊、随笔、技能复盘和主动拟稿照旧。',
      'aux.channel': 'DSH 渠道',
      'aux.choose': '选择已有渠道',
      'aux.missing': '渠道不可用。可以关闭授权，或刷新渠道后重选。',
      'aux.empty': 'DSH 暂无可选渠道。',
      'aux.max': '单次输出上限',
      'aux.judge': '情绪判读',
      'aux.judgeLimit': '每日判读上限',
      'aux.judgeSend': '会发送当轮文字、最近最多四条获准短引文和情绪线索。',
      'aux.sleep': '睡眠整理',
      'aux.sleepLimit': '每日整理上限',
      'aux.sleepSend': '可发送符合条件的历史原话与整理材料。每批限同一会话，排除本子、画册和冷档。',
      'aux.limits': '两项仍受原调用预算限制。更换渠道或模型需重新授权，当日用量不重置。',
      'aux.inactive': '模型总开关已关闭。启用后才会使用已授权的用途。',
      'aux.blocked': '对应功能尚未启用，授权不会代你打开功能。',
      'aux.off': '关闭分工后沿用原后台模型。辅助服务失败时判读走本地规则，整理暂缓，不向其他服务重发。',
      'aux.approve': '授权后台模型',
      'aux.confirm': '将以下任务交给 {provider} 的 {model}，可能消耗该渠道额度。仅在保存后生效。',
      'aux.approveSave': '授权并保存',
      'aux.save': '保存分工',
      'aux.failed': '保存未确认，请核对渠道和限额。',
      'aux.saved': '分工已保存。实际接通情况可在调用预算中查看。',
      'aux.conflict': '设置已在其他窗口更新，请重新核对。',
      'aux.fetchFailed': '未取得候选模型，可手动填写模型 ID。',
      'aux.meter': '辅助模型今日用量',
      'aux.routeTitle': '按用途查看后台调用',
      'aux.usageHint': '自启动以来各用途在当前渠道的调用。切换渠道会更新分项，今日额度继续累计。',
      'aux.calls': '{n} 次调用',
      'aux.coverage': '超时 {timeout} 次 · 截断 {truncated} 次 · 未报缓存 {unreported} 次',
      'aux.cache': '缓存命中 {rate}',
      'aux.primary': '默认后台',
      'aux.muse': '走神、随笔与复盘',
      'aux.speak': '主动拟稿',
      'aux.other': '其他用途',
      'aux.invalidId': '模型名格式无效，请填写模型 ID，不要填网址或密钥。',
      'aux.range': '每日上限为 1–999 次，单次输出为 16–32000 个 token。',
      'aux.reset': '重新读取',
      'aux.needsTarget': '先选渠道并填写模型名，再为需要的任务授权。',
      'aux.noCalls': '本次启动后暂无已计数的后台调用。',
      'aux.unreported': '未报告',
      'prefs.diagnostics': '运行诊断',
      'ops.scope': '只统计最近七天的次数，不记录原话、会话或具体时间。',
      'ops.range': '统计日期',
      'ops.week': '近七天',
      'ops.today': '今天',
      'ops.outside': '所选日期已超出近七天，请重新选择。',
      'ops.refresh': '刷新',
      'ops.loading': '正在读取统计…',
      'ops.error': '暂时无法读取诊断，请刷新重试。',
      'ops.partial': '部分计数缺失，以下结果可能不完整。',
      'ops.clear': '清空诊断',
      'ops.confirm': '清空七天的诊断计数？',
      'ops.impact': '仅删除本机运行诊断。保留记忆、随笔、审计和发送回执，调用额度不变。',
      'ops.cleared': '诊断计数已清空。',
      'ops.clearError': '无法确认清理结果，请先刷新。',
      'ops.judge': '情绪判读',
      'ops.judgeHint': '按已登记的文字消息计，每条只记一次。',
      'ops.speak': '主动联系',
      'ops.speakHint': '只有产生联系意图才计数。每次只记第一个停止原因或最终拟稿结果。',
      'ops.delivery': '传送进度',
      'ops.deliveryHint': '一条消息可经过多个阶段。没有送达回执时，设备是否收到仍未知。',
      'ops.essay': '随笔重试',
      'ops.essayHint': '写作截断后最多重试一次，额度不足会停止。',
      'ops.judgeEmpty': '还没有已登记的文字消息',
      'ops.speakEmpty': '这段时间没有产生联系意图',
      'ops.deliveryEmpty': '暂时没有移交或回执记录',
      'ops.count': '{n} 次',
      'ops.model': '模型判读',
      'ops.cached': '复用本窗判读',
      'ops.supplied': '已提供判读',
      'ops.disabled': '功能未开启',
      'ops.archive': '查档指令走规则',
      'ops.context': '转述或反馈走规则',
      'ops.neutral': '模型未给出情绪，已用规则',
      'ops.unavailable': '模型不可用',
      'ops.budget': '调用额度不足或不可读',
      'ops.timeout': '等待超时',
      'ops.truncated': '输出截断',
      'ops.invalid': '输出无效',
      'ops.cancelled': '取消或已失效',
      'ops.failed': '请求失败',
      'ops.pending': '结果未确认',
      'ops.drafted': '已拟稿',
      'ops.busy': '正在处理其他任务',
      'ops.work': '工作模式',
      'ops.asleep': '睡眠中',
      'ops.window': '静默或非联系时段',
      'ops.quiet': '已要求勿扰',
      'ops.cooling': '冷却期',
      'ops.offline': '会话离线',
      'ops.recipient': '没有可联系的窗口',
      'ops.bucket': '主动联系份额不足',
      'ops.tooLong': '草稿超过 400 字符',
      'ops.repeated': '已说过相同的问候',
      'ops.submitting': '开始移交宿主',
      'ops.output': '宿主已成文',
      'ops.sent': '网关已受理',
      'ops.delivered': '设备已确认送达',
      'ops.unknown': '传送结果未知',
      'ops.retryBudget': '额度不足，未能重试',
      'prefs.retention': '日志清理',
      'prefs.shares': '每日额度分配',
      'overview.settingsTitle': '设置与偏好',
      'overview.search': '搜索设置',
      'overview.clear': '清除搜索',
      'overview.none': '没有匹配的设置。',
      'overview.shortcuts': '设置分组',
      'type.status.label': '{companion} · 状态',
      'type.settings.label': '{companion} · 设置',
      'guide.status.title': '{companion}状态',
      'guide.status.description': '看看{companion}此刻的心情、精力和作息，打开相册或摸摸她的头。',

      'head.sub.status': '此刻',
      'head.sub.settings': '设置',
      'head.sub.work': '工作',
      'head.online': '实时',
      'head.loading': '连接中',
      'head.offline': '没连上',
      'status.loading': '正在读取引擎状态…',
      'status.unavailable': '引擎未加载，面板暂时读不到状态。',
      'status.face.calm': '平静',
      'status.face.dominant': '现在是 {dim}（{value}）',
      'status.emotion.title': '情绪起伏',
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
      'status.loop.title': '内心活动',
      'status.loop.resting': '休息中',
      'status.loop.awake': '清醒',
      'status.loop.urge': '冲动',
      'status.experience.revision': '感受版本',
      'status.experience.title': '最近一次感受',
      'status.experience.locale': 'zh-CN',
      'status.experience.none': '暂时没有记录',
      'status.experience.privateReason': '近期感受已记录；私聊内容不通过状态流展示。',
      'status.experience.privateExpression': '表达倾向仅在当前对话中使用。',
      'status.experience.unknownTime': '暂无时间',
      'status.loop.nextWake': '下次醒来',
      'profiles.title': '档案册',
      'selfSetup.title': '认识 {name}',
      'selfSetup.edit': '编辑自我档案',
      'selfSetup.hint': '自我档案可以留空。性格、偏好和习惯会从聊天、写代码和画画的经历中慢慢形成。',
      'selfSetup.later': '以后可在「档案册 · 自我档案」改名或补充。',
      'selfSetup.name': '名字',
      'selfSetup.nameHint': '留空用默认名「鲢汐」',
      'selfSetup.nameInvalid': '名字限 24 字，请去掉特殊符号和指令。',
      'selfSetup.blankHint.形象': '可以描述外貌，也可留空',
      'selfSetup.mediaHint': '这里只编辑文字。图片或视频可在「此刻」的形象相册里导入。',
      'selfSetup.blankHint.性格': '从日常对话中慢慢形成',
      'selfSetup.blankHint.偏好': '从写代码、画画等经历中慢慢形成',
      'selfSetup.blankHint.习惯': '从反复做过的事中慢慢形成',
      'selfSetup.empty': '已留空',
      'selfSetup.leaveField': '留空',
      'selfSetup.restoreField': '恢复',
      'selfSetup.形象': '形象',
      'selfSetup.性格': '性格',
      'selfSetup.偏好': '偏好',
      'selfSetup.习惯': '习惯',
      'selfSetup.skip': '跳过',
      'selfSetup.customize': '改名或自定义档案',
      'selfSetup.leaveBlank': '全部留空，慢慢成长',
      'selfSetup.clearAll': '全部留空',
      'selfSetup.default': '使用默认档案',
      'selfSetup.restoreAll': '恢复默认档案',
      'selfSetup.optional': '每项都可留空。外貌由你填写，其余从实际相处中慢慢形成。',
      'selfSetup.save': '保存',
      'selfSetup.invalid': '每项可留空，填写时不超过 240 个字且保持单行。',
      'selfSetup.stale': '档案已在别处更新。重新读取会替换这里的草稿。',
      'profiles.intro': '用户、项目、{name} 的自我档案与事件反思',
      'profiles.user': '用户档案',
      'profiles.project': '项目档案',
      'profiles.self': '自我档案',
      'profiles.event': '事件档案',
      'profiles.eventHelp': '这里显示 {name} 的反思和当前私聊的个人复盘。早期整理保留在「仅本机」。',
      'profiles.eventLocal': '这里只看 {name} 自己的反思。切换到私聊可查看该窗的个人复盘。',
      'profiles.eventEmpty': '还没有单独记录的事件。',
      'profiles.searchEvents': '搜索当前范围的事件',
      'profiles.searchEarlier': '搜索早期整理',
      'profiles.noEarlier': '暂无早期整理。',
      'profiles.searchHistory': '搜索历史记录',
      'profiles.earlierEntry': '早期整理 · 第 {n} 条',
      'profiles.backEvents': '返回事件',
      'profiles.pageInfo': '{page}/{pages} 页 · {total} 条',
      'profiles.eventUnavailable': '当前引擎尚未提供事件档案。请升级插件并核对引擎版本。',
      'profiles.eventSubject': '发生的事',
      'profiles.expectation': '原判断',
      'profiles.outcome': '实际结果',
      'profiles.eventNext': '下次做法',
      'profiles.eventOrigin.lianxi': '{name}',
      'profiles.eventOrigin.user': '用户',
      'profiles.earlier': '早期整理',
      'profiles.earlierHelp': '旧记录按原样保留，仅供查阅。',
      'profiles.portrait': '{name} 的自我描述',
      'profiles.selfBlankNote': '等待相处中慢慢形成 · {fields}',
      'profiles.selfBlankReady': '可以根据相处记录填写 · {fields}',
      'profiles.selfBlankWaiting': '还需要更多相处记录 · {fields}',
      'profiles.selfBlankAppearance': '外貌说明可留空，也可随时填写。',
      'profiles.importPortrait': '导入图片或视频',
      'profiles.mediaHint': '展示形象和状态动画不会改写档案文字。',
      'profiles.selfGrowth': '相处记录',
      'profiles.selfTurns': '聊天 {n} 轮',
      'profiles.selfCoding': '写代码 {n} 次',
      'profiles.selfPainting': '画画 {n} 次',
      'profiles.selfWrite': '按相处记录写入',
      'profiles.selfWriteWaiting': '等待更多互动积累',
      'profiles.selfWriteTitle': '根据相处记录补充 {name} 的档案？',
      'profiles.selfWriteHelp': '只补充已有依据的留空项。离线时在本机整理。使用对话模型时只发送概括，不发私聊原文或用户档案，占用 1 次日常与走神额度，可能收费。',
      'profiles.selfWriteConfirm': '按真实记录写入',
      'profiles.selfNotes': '个人设定与备注',
      'profiles.editSelf': '编辑档案',
      'profiles.kinds': '档案类型',
      'profiles.scope': '资料范围',
      'profiles.mine': '我的档案',
      'profiles.others': '其他人',
      'profiles.unassigned': '待归属',
      'profiles.sources': '管理来源',
      'profiles.backProfiles': '返回档案',
      'profiles.noSources': '还没有可整理的私聊来源。',
      'profiles.sourceHelp': '私聊是档案的来源。只把同一个人的私聊归到一起。',
      'profiles.sourceSearch': '搜索渠道、代号或日期',
      'profiles.sourceOwner': '{source} 的归属',
      'profiles.chats': '{n} 个窗口',
      'profiles.noWindow': '已无可见窗口',
      'profiles.fixed': '固定归属',
      'profiles.mixed': '访客或混合来源',
      'profiles.cannotMerge': '不合并',
      'profiles.newPerson': '新建单独档案',
      'profiles.assignTitle': '确认私聊归属？',
      'profiles.assign': '确认归属',
      'profiles.assignHelp': '相关条目的跨窗引用会暂停。原件仍保留在原私聊。',
      'profiles.unassignedHelp': '先在「管理来源」核对私聊归属。待归属资料不能新建条目或开启引用。',
      'profiles.userHelp': '每人一份全局档案。引用需授权。',
      'profiles.sourceCount': '{n} 个私聊来源',
      'profiles.projectHelp': '新建项目条目归入我的档案。',
      'profiles.eventAll': '集中查看个人复盘和 {name} 的反思。',
      'profiles.globalMethods': '全局技能',
      'profiles.localCite': '仅原私聊可引用',
      'profiles.sharedCite': '同一人可引用',
      'profiles.sharedTitle': '允许同一人的私聊查档时引用？',
      'profiles.sharedHelp': '只有归属同一人的私聊明确查档时，才可能发送这项内容给模型。其他人和群聊不可用。',
      'profiles.fieldConflict': '同一字段有冲突，已暂停引用。请先归档不再使用的内容。',
      'profiles.err.unresolved': '仍有多条冲突记录。请先归档旧项，再确认新内容。',
      'profiles.private': '私聊 {code}',
      'profiles.local': '仅本机',
      'profiles.scopeHelp': '各私聊分开保存。确认后再开启引用，查档时才能在原私聊使用。',
      'profiles.localHelp': '仅保存在本机，不用于聊天回复。',
      'profiles.selfHelp': '在这里改名、编辑档案或更换形象。单件事情的反思见「事件档案」。',
      'profiles.identity': '鲢汐',
      'profiles.system': '身份随名字更新',
      'profiles.methods': '这段私聊使用的技能',
      'profiles.noMethods': '当前私聊尚未启用技能。',
      'profiles.version': '第 {n} 版',
      'profiles.close': '关闭档案册',
      'profiles.refresh': '刷新',
      'profiles.retry': '重新读取',
      'profiles.active': '已确认',
      'profiles.pending': '待确认',
      'profiles.history': '历史',
      'profiles.archived': '已归档',
      'profiles.ignored': '已略过',
      'profiles.status': '按状态查看',
      'profiles.projectName': '项目名',
      'profiles.projects': '按项目查看',
      'profiles.all': '全部项目',
      'profiles.field': '字段名',
      'profiles.value': '内容',
      'profiles.userHint': '如用户的称呼、习惯、喜好或边界',
      'profiles.projectHint': '如目标、约定、决策或进度',
      'profiles.selfHint': '如习惯、喜好或成长记录',
      'profiles.search': '搜索当前档案',
      'profiles.add': '新建',
      'profiles.edit': '编辑',
      'profiles.manage': '管理',
      'profiles.fold': '收起管理',
      'profiles.citable': '可引用',
      'profiles.save': '保存',
      'profiles.cancel': '取消',
      'profiles.editHelp': '修改只影响档案，原件不变。保存后需重新开启引用。',
      'profiles.draftHelp': '切换档案或关闭页面会丢弃未保存的草稿。',
      'profiles.pendingHelp': '建议需要你确认，暂不用于回复。',
      'profiles.historyHelp': '归档和略过的记录不会用于回复。',
      'profiles.source': '查看原件',
      'profiles.hide': '收起原件',
      'profiles.origin.user': '用户原话',
      'profiles.origin.reflection': '{name} 的反思',
      'profiles.origin.owner': '主人补充',
      'profiles.origin.edited': '主人修订',
      'profiles.pin': '置顶',
      'profiles.unpin': '取消置顶',
      'profiles.pinned': '已置顶',
      'profiles.cite': '问到时可引用',
      'profiles.needsReview': '有更新待确认，暂停引用',
      'profiles.paused': '原话有变动，请核对后再开启引用。',
      'profiles.citeTitle': '允许在原私聊查档时引用？',
      'profiles.citeHelp': '只有明确要求查档、且宿主支持单次上下文时，这条内容才可能发给对话模型。每次最多两条，日常聊天不附带。',
      'profiles.accept': '确认',
      'profiles.ignore': '略过',
      'profiles.archive': '归档',
      'profiles.restore': '恢复',
      'profiles.remove': '移除',
      'profiles.removeTitle': '移除此条档案？',
      'profiles.removeHelp': '移除后无法从档案册恢复。原件会保留，也不会再次推荐。',
      'profiles.replace': '确认替换',
      'profiles.replaceTitle': '替换已有内容？',
      'profiles.prior': '当前内容',
      'profiles.next': '新内容',
      'profiles.replaceHelp': '确认后旧版会移到历史记录。',
      'profiles.loading': '正在读取档案…',
      'profiles.saving': '正在保存…',
      'profiles.saved': '档案已更新。',
      'profiles.empty': '这里还没有档案。',
      'profiles.noPending': '暂时没有待确认的建议。',
      'profiles.noHistory': '暂无归档或略过的记录。',
      'profiles.noMatch': '当前范围没有匹配的记录。',
      'profiles.review': '已重新读取，请核对最新内容后再保存。',
      'profiles.gone': '原条目已不在当前档案。请先复制需要的草稿，再取消编辑。',
      'profiles.err.stale': '档案已更新，请刷新后重新核对。',
      'profiles.err.not-found': '条目或原件已不可用，请刷新档案。',
      'profiles.err.invalid-input': '请检查字段、长度和必填项。',
      'profiles.err.unsafe': '内容未通过安全检查，请移除敏感信息。',
      'profiles.err.unchanged': '内容没有变化。',
      'profiles.err.forbidden': '仅面板所有者可查看档案。',
      'profiles.err.unsupported': '当前版本不支持档案册。',
      'profiles.err.audit': '审计未通过，请核对后再操作。',
      'profiles.err.limit': '已达档案数量上限。',
      'profiles.err.storage-error': '未能确认结果，请刷新核对。',
      'profiles.err.not-connected': '当前未接通对话模型，且尚无足够的离线成长记录，可先继续相处或接通模型后再试。',
      'profiles.err.insufficient-evidence': '真实互动积累还不够（多聊聊天、一起写代码或生图后再来整理，绝不凭空编造）。',
      'profiles.err.unavailable': '模型服务暂时不可用，请稍后再试。',
      'profiles.err.disabled': '引擎或写作功能未开启，暂时无法自主写作。',
      'profiles.err.busy': '正在写作中，请稍候。',
      'profiles.err.budget': '今日日常或走神额度不足，请明日再试或调整预算。',
      'profiles.err.timeout': '等待模型超时，请稍后再试。',
      'profiles.err.bad-response': '本次生成未通过格式或安全核验，未写入档案，可重试。',
      'profiles.err.cancelled': '本次写作已取消。',
      'status.memory.title': '记忆与事项',
      'status.memory.stats': '记录统计',
      'status.memory.private': '只有面板所有者能查看记忆和事项的内容。',
      'status.memory.nodes': '记忆节点',
      'status.memory.review': '待裁决',
      'status.memory.audit': '审计记录',
      'status.audit.warning': '审计链校验异常{record}，请立即停机检查备份与近期改动。',
      'status.audit.record': '（首条异常记录 #{id}）',
      'status.tiers.title': '五层记忆',
      'status.tiers.identity': '身份与自我',
      'status.tiers.rules': '规则与约定',
      'status.tiers.knowledge': '长期知识',
      'status.tiers.recent': '近期经历',
      'status.tiers.archive': '沉淀档案',
      'status.tiers.help': '按关键词查找前四层。沉淀档案需单独打开。',
      'status.affairs.title': '近期事项',
      'status.affairs.open': '待办',
      'status.affairs.stale': '久未确认',
      'status.affairs.done': '已办',
      'status.affairs.cancelled': '已取消',
      'status.affairs.help': '久未确认的事项仍会保留。单步工作记录只说明这一步的结果。',
      'vault.archiveHelp': '这里只查沉淀档案。档案不参与日常联想。',
      'vault.title': '查找与管理',
      'turnMemory.summary': '本轮读取 {read} · 写入 {wrote} · 翻档 {archive}',
      'turnMemory.hint': '仅列出本轮最终参考与留存的记录，不含预取和中间步骤。',
      'turnMemory.read': '参考',
      'turnMemory.wrote': '写入',
      'turnMemory.archive': '翻档',
      'turnMemory.missing': '该记录已撤回或不可用。',
      'turnMemory.loading': '正在核对记录…',
      'vault.mode.tiers': '查常用四层',
      'vault.mode.affairs': '全部事项',
      'vault.hot': '常用四层',
      'vault.searchPlaceholder': '在{scope}中查找',
      'vault.search': '搜索',
      'vault.reset': '清除搜索',
      'vault.refresh': '刷新',
      'vault.sweep': '整理到期档案',
      'vault.loading': '正在读取…',
      'vault.empty': '当前分类下没有记录。',
      'vault.noMatch': '当前范围内没有匹配的记录。',
      'vault.missing': '记录已更改或不可用，请刷新列表。',
      'vault.changed': '记忆或事项已更新，请刷新查看。',
      'vault.expand': '展开全文',
      'vault.collapse': '收起',
      'vault.protect': '保护',
      'vault.unprotect': '取消保护',
      'vault.protectedBadge': '已保护',
      'vault.anchorBadge': '锚点',
      'vault.withdraw': '撤回',
      'vault.restore': '恢复到常用记忆',
      'vault.removeArchive': '彻底移除',
      'vault.markDone': '标为已办',
      'vault.markCancelled': '取消事项',
      'vault.reopen': '重新打开',
      'vault.workImmutable': '单步工作记录不可改状态',
      'vault.prev': '上一页',
      'vault.next': '下一页',
      'vault.pageInfo': '第 {start}–{end} 条，共 {total} 条',
      'vault.confirm.sweepTitle': '整理所有到期记录？',
      'vault.confirm.sweepBody': '符合归档条件的记录会移到沉淀档案。操作范围包括搜索结果之外的记录。',
      'vault.confirm.withdrawTitle': '撤回这条记忆？',
      'vault.confirm.withdrawBody': '撤回后它将不再参与对话检索和联想（不影响历史消息与已有备份）。确认撤回？',
      'vault.confirm.removeArchiveTitle': '彻底移除这条归档？',
      'vault.confirm.removeArchiveBody': '移除后原窗翻档和本面板均无法再找回此条记录。确认移除？',
      'vault.confirm.ok': '确认',
      'vault.confirm.cancel': '取消',
      'vault.done.protect': '已更新保护状态。',
      'vault.done.withdraw': '已撤回该记录。',
      'vault.done.restore-archive': '已恢复到常用记忆。',
      'vault.done.sweep-archive': '已整理 {n} 条到期档案。',
      'vault.done.affair-state': '已更新事项状态。',
      'vault.err.denied': '仅宿主所有者可访问五层记忆管理。',
      'vault.err.unavailable': '当前预览环境或旧引擎不支持五层记忆管理。',
      'vault.err.failed': '操作未完成，请刷新后重试。',
      'vault.origin.user': '用户原话',
      'vault.origin.self': '{companion}原话',
      'vault.origin.work': '工作记录',
      'vault.origin.derived': '派生记录',
      'vault.origin.unknown': '来源未知',
      'vault.superseded': '旧值，已更正',
      'vault.invalid': '已失效',
      'vault.archivedAt': '归档于 {date}',
      'vault.mentionedAt': '上次提到 {date}',
      'vault.reason.recent': '近期保留',
      'vault.reason.detailed': '详细保留 2 周期',
      'vault.reason.reused': '反复引用 3 周期',
      'vault.reason.stable': '稳定资料不归档',
      'vault.reason.protected': '已保护不归档',
      'vault.reason.uncertain': '疑似未决保留',
      'vault.reason.inactive': '到期可归档',
      'vault.reason.open': '待办保留',
      'vault.reason.stale': '久未确认保留',
      'vault.reason.done': '已办可复核',
      'vault.reason.cancelled': '已取消可复核',
      'vault.reason.disabled': '归档已关闭',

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
      'status.clock.sleptFor': '已睡',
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
      'status.loop.desireGeneric': '一件想做的事',
      'status.loop.boredom': '无聊',
      'status.regions.title': '脑区',
      'status.regions.summary': '{nodes} 个神经元 · {tunnels} 条隧道',
      'status.regions.undeveloped': '还没长出来',
      'status.regions.innate': '天生',
      'status.regions.from': '从{from}旁边长出来',
      'status.regions.silent': '沉默的旧份 {n}',
      'status.regions.noStore': '不存内容，只打标记',
      'status.regions.hot': '最活跃的',
      'status.regions.hotGeneric': '活跃记忆',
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
      'status.voice.turns': '听过几句',
      'status.voice.style': '各会话中观察到的表达习惯',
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
      'status.embed.title': '语义嵌入',
      'status.embed.ready': '已就绪 · {n} 条向量',
      'status.embed.cold': '已配置，未建向量',
      'status.embed.off': '关着',
      'status.embed.readyHint': '她按意思找记忆，不只看字面。向量按编码指纹隔离，切换模型后会自动按需重建。',
      'status.embed.coldHint': '当前模式尚未加载或尚未调用：第一次按意思找记忆时会按需启用。',
      'status.embed.cloudHint': '云端模式通过 OpenAI 兼容 /embeddings 接口算向量，本机不占模型内存；失败时自动退回字面检索。',
      'status.embed.offHint': '只用字面 + 关键词检索。想让她按意思找，可在设置页切换到本地 1024 维或云端模式。',
      'status.embed.mode': '当前模式',
      'status.embed.mode.local': '本地模型（1024 维）',
      'status.embed.mode.cloud': '云端 API',
      'status.embed.mode.off': '不启用（仅字面检索）',
      'status.embed.dim': '向量维度',
      'status.embed.local': '本地通道',
      'status.embed.cloud': '云端通道',
      'status.embed.cloudReady': '已接通 · {n} 条向量',
      'status.embed.cloudConfigured': '已配置 · 待调用',
      'status.embed.cloudUnconfigured': '未配置',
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
      'status.relationship.title': '关系概览',
      'status.relationship.note': '汇总所有会话的交流。{companion}的感受由各会话共享，个人关系只在对应的会话中使用。',
      'status.relationship.chatDays': '交谈天数',
      'status.relationship.visits': '来访次数',
      'status.relationship.turns': '对话轮次',
      'status.psyche.cares': '在乎的事',
      'status.psyche.caresNone': '还没有特别在乎的事。',
      'status.psyche.careGeneric': '一件在乎的事',
      'status.psyche.good': '多半让她好受',
      'status.psyche.bad': '多半让她难受',
      'status.psyche.mixed': '好受难受都有过',
      'status.psyche.habits': '常用的做法',
      'status.psyche.habitsNone': '还没形成习惯。',
      'status.psyche.habitGeneric': '一种常用做法',
      'status.self.title': '我',
      'status.self.prompt': '她眼里的自己',
      'status.self.promptPrivate': '具体描述不通过状态流展示。',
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
      'status.self.conflictsPrivate': '有 {n} 条；细节不通过状态流展示。',
      'status.self.novelty': '新奇感',

      'settings.loading': '正在读取配置…',
      'settings.unavailable': '引擎未加载，面板暂时读不到配置。',
      'settings.accessLost': '访问权限已失效，请重新登录后再试。',
      'settings.saved': '已保存。',
      'settings.features.title': '功能开关',
      'settings.features.engine': '引擎总开关',
      'settings.features.muse': '内循环（自主醒来）',
      'settings.features.speak': '主动说话',
      'settings.features.sleep': '睡眠整理',
      'settings.features.feel': '情绪感受',
      'settings.features.inject': '对话中引用记忆',
      'settings.features.sense': '按需感知状态',
      'settings.features.sense.hint': '私聊问到感受时，模型可以读取心情、精力和睡意。随回复附加的短提示由「实时心境注入」单独控制。',
      'settings.features.evolution': '持续进化',
      'settings.features.evolution.hint': '允许整理原私聊中的陪伴和做事方法。打开技能面板查看进度或设置自主采纳。',
      'settings.emotion.title': '情绪与脾气表现',
      'settings.emotion.name': '陪伴名称',
      'settings.emotion.namePlaceholder': '默认：鲢汐（1–24 字）',
      'settings.emotion.perspective': '换位提示',
      'settings.emotion.perspective.hint': '加一句简短指引，倾诉时先听，工作时先说明能核实的结论。不会增加模型请求。',
      'settings.emotion.liveMood': '实时心境注入',
      'settings.emotion.liveMood.hint': '每轮私聊在有情绪或困意时附带一段短心境指引（≤160字），工作模式与纯平稳状态不注入。',
      'settings.emotion.expression': '表达风格',
      'settings.emotion.expression.vivid': '鲜明鲜活（真脾气、拒客服腔）',
      'settings.emotion.expression.natural': '自然流露（轻重分明）',
      'settings.emotion.expression.restrained': '克制内敛（点到为止）',
      'settings.emotion.sensitivity': '情绪灵敏度（0.5–2.0）',
      'settings.emotion.sensitivity.hint': '倍率越高，怒/委屈/吃醋/兴奋等起伏越明显、余韵越久；不影响工作模式。',
      'settings.emotion.parallelJudge': '独立私聊并行判读',
      'settings.emotion.parallelJudge.hint': '开启「模型读潜台词」后，最多同时判读两个互不关联的私聊。已发出的请求即使取消也可能计费。',
      'settings.emotion.modelJudge': '模型读潜台词',
      'settings.emotion.modelJudge.hint': '用对话模型辅助识别反话、吃醋和委屈。每条私聊最多一次判读请求，连接探测另计。',
      'settings.windows.title': '时段',
      'settings.windows.quiet': '免打扰',
      'settings.windows.speak': '可主动联系',
      'settings.windows.start': '开始',
      'settings.windows.end': '结束',
      'settings.windows.next': '次日结束',
      'settings.windows.noQuiet': '不设免打扰',
      'settings.windows.noSpeak': '全天不主动联系',
      'settings.windows.hint': '按{zone}计时。结束早于开始时跨至次日，起止相同则时段为空。工作模式和免打扰优先。',
      'settings.windows.local': '引擎本地时区',
      'settings.windows.invalid': '请填全四个时间，范围为 00:00 到 23:59。',
      'settings.windows.save': '保存时段',
      'settings.windows.cancel': '撤销修改',
      'settings.windows.saved': '时段已保存',
      'settings.windows.failed': '保存失败，已保留修改，请重试。',
      'settings.windows.deepTidy': '深度整理时刻',
      'settings.windows.timezone': '时区（IANA，留空跟随系统）',
      'settings.windows.timezonePlaceholder': '例如 Asia/Shanghai',
      'settings.budget.title': '预算',
      'settings.budget.cache.title': '输入缓存命中率',
      'settings.budget.cache.scope': '自本次引擎启动以来，仅统计已报告的输入。',
      'settings.budget.cache.dialogue': '私聊步骤（含工具调用）',
      'settings.budget.cache.background': '后台模型调用',
      'settings.budget.cache.tokens': '命中 {cached} / 已统计输入 {input} token',
      'settings.budget.cache.coverage': '已报告 {reported} · 未报告 {unreported}',
      'settings.budget.cache.empty': '已报告输入为 0 token',
      'settings.budget.cache.unknown': '未知',
      'settings.budget.dailyLimit': '每日调用上限',
      'settings.budget.ledger': '今日用量与上限 · {day}',
      'settings.budget.shared': '判读、主动拟稿和走神共用日常总额，睡眠另计。已包含辅助模型用量。',
      'settings.budget.feel': '判读与理解',
      'settings.budget.willpowerLimit': '每日意志力上限（0 = 不否决）',
      'settings.budget.sleepLimit': '睡眠独立预算（0 = 不限）',
      'settings.budget.bucketSharesHint': '每项填 0 到 1，四项合计不超过 1。',
      'settings.budget.sum': '合计 {amount} / 1',
      'settings.budget.range': '每项需要填写 0 到 1 之间的数字。',
      'settings.budget.over': '合计超过 1，请调低其他份额。',
      'settings.budget.conflict': '{label}已在别处改为 {value}，请核对后再保存。',
      'settings.budget.limitFailed': '未能确认保存，上次同步值为 {value}。',
      'settings.budget.sharesFailed': '份额尚未保存，请核对后再试。',
      'settings.budget.save': '保存份额',
      'settings.budget.saveLimit': '保存此值',
      'settings.budget.replace': '确认覆盖',
      'settings.budget.draft': '未保存',
      'settings.budget.bucket.muse': '内循环（muse）',
      'settings.budget.bucket.speak': '主动说话（speak）',
      'settings.budget.bucket.sleep': '睡眠（sleep）',
      'settings.budget.bucket.feel': '感受（feel）',
      'settings.budget.writeGate': '写闸',
      'settings.evolution.title': '回复参数审批',
      'settings.evolution.scope': '只调整回复可引用的记忆条数和每条摘录长度。建议需人工审批，不会改动原始记忆或代码。',
      'settings.evolution.current': '当前最多引用 {memoryLimit} 条记忆，每条最多 {excerptChars} 字。',
      'settings.evolution.disabled': '持续进化已关闭。可在“日常节律”开启。关闭时仍可拒绝建议或回退修改。',
      'settings.evolution.guarded': '审批裁决和审计链都开启后，才可批准建议。',
      'settings.evolution.locked': '当前不能提交新建议。',
      'settings.evolution.pendingKey': '该参数已有待审批的建议，处理后才能再次修改或回退。',
      'settings.evolution.limit': '24 小时内最多提交 6 次建议，请稍后再试。',
      'settings.evolution.notSaved': '保存校验未通过，参数仍保留原值。',
      'settings.evolution.memoryLimit': '记忆条数',
      'settings.evolution.excerptChars': '每条字数',
      'settings.evolution.setting': '调整参数',
      'settings.evolution.value': '建议值（{min}–{max}）',
      'settings.evolution.invalid': '请输入范围内的整数。',
      'settings.evolution.same': '与当前值相同',
      'settings.evolution.propose': '提交建议',
      'settings.evolution.approve': '批准',
      'settings.evolution.reject': '拒绝',
      'settings.evolution.rollback': '回退',
      'settings.evolution.approveTitle': '批准此项修改？',
      'settings.evolution.rollbackTitle': '回退到之前的值？',
      'settings.evolution.pending': '待审批',
      'settings.evolution.expiry': '建议提交后 7 天内可批准。过期后请先拒绝，再重新提交。',
      'settings.evolution.expired': '建议已过期，不能批准。请刷新后核对待办。',
      'settings.evolution.expiredLabel': '已过期',
      'settings.evolution.active': '可回退的修改',
      'settings.evolution.refresh': '刷新',
      'settings.evolution.loading': '正在更新…',
      'settings.evolution.stale': '参数已更新。请刷新并核对最新值。',
      'settings.evolution.unavailable': '当前版本或演示环境不支持回复参数审批。',
      'settings.evolution.denied': '当前没有审批权限。',
      'settings.evolution.failed': '暂时无法确认结果，请刷新后核对。',
      'settings.evolution.proposeDone': '建议已提交，等待审批。',
      'settings.evolution.approveDone': '已批准并生效。',
      'settings.evolution.rejectDone': '已拒绝建议。',
      'settings.evolution.rollbackDone': '已回退修改。',
      'settings.skills.title': '技能进化',
      'settings.skills.write.new': '自己写',
      'settings.skills.write.ai': '让{companion}起草',
      'settings.skills.olderHost': '当前引擎没有提供手写和模型起草功能。请升级面板并核对正在加载的引擎版本。',
      'settings.skills.stage': '按待审阶段筛选',
      'settings.skills.stage.candidate': '候选',
      'settings.skills.stage.drafts': '草拟与回测',
      'settings.skills.stage.adopt': '可采纳',
      'settings.skills.stage.candidateEmpty': '还没有候选。明确可重复的流程或在同一私聊纠正同类问题三次，都能提供学习依据。',
      'settings.skills.stage.draftsEmpty': '暂无草稿。可以自己写、让{companion}起草，或从候选中选一条起草。',
      'settings.skills.stage.adoptEmpty': '暂无通过回测的待采纳技能。已生效的技能在「使用中」。',
      'settings.skills.write.compose': '写一条技能',
      'settings.skills.write.generate': '生成草稿',
      'settings.skills.write.revision': '改进做法',
      'settings.skills.write.redraft': '让{companion}改写',
      'settings.skills.write.edit': '编辑草稿',
      'settings.skills.write.scope': '生效范围',
      'settings.skills.write.choose': '请选择范围',
      'settings.skills.write.local': '仅存本机，暂不绑定',
      'settings.skills.write.bind': '编辑草稿时选择生效范围。',
      'settings.skills.write.localOnly': '本机草稿',
      'settings.skills.write.title': '技能名称',
      'settings.skills.write.titleHint': '例如，收工后的问候',
      'settings.skills.write.triggers': '什么时候用',
      'settings.skills.write.triggersHint': '下班了、收工啦',
      'settings.skills.write.triggersHelp': '填对话里可能出现的短语。用顿号分隔，匹配到任意一个就会考虑采用。',
      'settings.skills.write.method': '做法正文 · Markdown',
      'settings.skills.write.bodyHelp': '支持分段、标题和列表。只有命中时才使用正文，建议尽量简短。',
      'settings.skills.write.download': '导出 SKILL.md',
      'settings.skills.write.confirmDownload': '只下载已采纳的做法，排除私聊代号、用例和历史记录。文件不会自动安装，其他程序不会继承本窗限制。',
      'settings.skills.write.old': '原版',
      'settings.skills.write.next': '草稿',
      'settings.skills.write.methodHint': '先问今天过得怎么样，给对方一点喘息的时间。',
      'settings.skills.write.exceptions': '什么时候不用',
      'settings.skills.write.exceptionsHint': '只聊行程、先别问我',
      'settings.skills.write.instruction': '想让{companion}学会什么',
      'settings.skills.write.instructionHint': '我说下班了，先陪我放松一下。只聊行程时别问工作。',
      'settings.skills.write.rewrite': '希望怎样改',
      'settings.skills.write.rewriteHint': '保留原来的例外，再把开场改得简短一点。',
      'settings.skills.write.cases': '测试题',
      'settings.skills.write.add': '添加测试题',
      'settings.skills.write.remove': '移除此题',
      'settings.skills.write.sample': '模拟输入',
      'settings.skills.write.goal': '通过标准',
      'settings.skills.write.yes': '应该用',
      'settings.skills.write.no': '应该让路',
      'settings.skills.write.sampleHint': '例如，我刚下班了。',
      'settings.skills.write.goalHint': '先回应感受，不布置任务。',
      'settings.skills.write.caseHelp': '至少各写一题适用和例外。每题可填 1–4 项标准，用分号隔开。每项都要通过同题回测。',
      'settings.skills.write.save': '保存草稿',
      'settings.skills.write.cancel': '取消',
      'settings.skills.write.editHelp': '做法只指导交流，不会授权操作。保存草稿占 1 次技能额度。',
      'settings.skills.write.offerHelp': '只把这次填写的内容和选中的做法交给已配置模型。可能收费。',
      'settings.skills.write.needsPermission': '请先在「授权与每日限额」开启模型复盘。未开启时可保存手写稿，不能发起回测。',
      'settings.skills.write.notConnected': '先在「设置」里连接对话模型。你也可以直接手写。',
      'settings.skills.write.test': '本地检查',
      'settings.skills.write.compare': '模型同题回测',
      'settings.skills.write.delegate': '交给{companion}采纳',
      'settings.skills.write.adopt': '采纳',
      'settings.skills.write.reuse': '沿用同一份已通过的盲评，仅占 1 次技能额度，不再调用模型。资料若有变化会停止采纳。',
      'settings.skills.write.verdict': '当前{prior} → 草稿{next}',
      'settings.skills.write.inspect': '最近通过的检查',
      'settings.skills.write.offers': '本版已向回复提供提示 {n} 次',
      'settings.skills.write.adapt': '以此为底稿',
      'settings.skills.write.adaptHelp': '复制成独立草稿。请核对适用条件和例外，采纳前需要重新回测。',
      'settings.skills.write.discard': '放弃草稿',
      'settings.skills.write.withdraw': '撤回',
      'settings.skills.write.restore': '取回为草稿',
      'settings.skills.write.owner': '我写的',
      'settings.skills.write.lianxi': '{companion}起草',
      'settings.skills.write.history': '历史版本',
      'settings.skills.write.draft': '草稿',
      'settings.skills.write.updated': '已更新，原有版本在采纳前保持不变。',
      'settings.skills.write.active': '已按所选范围生效。',
      'settings.skills.write.inactive': '已撤回，保留历史版本。',
      'settings.skills.write.dropped': '已放弃草稿。',
      'settings.skills.write.copied': '已取回为草稿，请重新检查。',
      'settings.skills.write.tested': '已完成检查。',
      'settings.skills.write.matched': '通过',
      'settings.skills.write.failed': '未通过',
      'settings.skills.write.needsTest': '采纳前请先检查。修改会使旧成绩失效。',
      'settings.skills.write.needsModel': '预检通过。还需通过模型同题回测才能采纳。',
      'settings.skills.write.conflict': '关联做法或模型已变化，请重新检查。',
      'settings.skills.write.noGain': '没有明确改善，{companion}没有自动采纳。',
      'settings.skills.write.bad': '还有未通过的测试题。修改后再试。',
      'settings.skills.write.localResult': '本地触发检查',
      'settings.skills.write.modelResult': '同题盲评',
      'settings.skills.write.score': '当前 {before}/{n} → 草稿 {after}/{n}',
      'settings.skills.write.diff': '与当前版本对比',
      'settings.skills.write.edition': '第 {n} 版',
      'settings.skills.write.selectVersion': '选择历史版本',
      'settings.skills.write.invalid': '请检查名称、短语、做法和测试题。不要填写隐私、链接、指令或工具操作。',
      'settings.skills.write.duplicate': '这里已有同名技能。请编辑原稿或换个名称。',
      'settings.skills.write.unchanged': '草稿内容没有变化。',
      'settings.skills.write.unbound': '仅保存草稿，选好范围并通过回测后才能采纳。',
      'settings.skills.write.expired': '这个版本已变化。保留了输入，请先核对最新版本。',
      'settings.skills.write.modelBudget': '日常或走神额度不足，未继续调用模型。',
      'settings.skills.write.working': '模型处理中，离开或取消会停止后续请求。',
      'settings.skills.write.stop': '停止',
      'settings.skills.write.acceptScope': '仅在所选私聊使用，随时可撤回。不安装文件。',
      'settings.skills.write.confirmGenerate': '向已配置的模型提交填写内容、选中方法及其测试题。最多 1 次模型调用，可能收费。生成后只存草稿。',
      'settings.skills.write.confirmCompare': '用当前做法和草稿分别回答相同测试题，再匿名判分。最多 3 次模型调用，可能收费。',
      'settings.skills.write.confirmDelegate': '最多调用模型 3 次，可能收费。全部通过且有改善时，允许{companion}按所选范围采纳，占用最多 2 次技能额度。',
      'settings.skills.write.confirmDiscard': '放弃未采纳的改动。已生效的版本不受影响。',
      'settings.skills.write.confirmWithdraw': '停用当前版本。全局技能也会撤下由插件安装且未经外部修改的文件。历史版本可以取回。',
      'settings.skills.write.confirmRestore': '取回旧版为待审草稿，不会直接替换当前版本。',
      'settings.skills.write.unsaved': '要放弃这次未保存的输入吗？',
      'settings.skills.write.clear': '放弃输入',
      'settings.skills.write.shape': '请填完整。短语每个 2–32 字，最多 6 个。测试题不能重复。',
      'settings.skills.write.needBoth': '回测需要适用和例外两类题，每题请填 1–4 项判断标准。',
      'settings.skills.write.peer': '与已有方法冲突',
      'settings.skills.write.actionFailed': '未能保存。请核对最新状态后重试。',
      'settings.skills.auto': '允许{companion}自主采纳',
      'settings.skills.autoHint': '只自动处理新候选。关闭后暂停自主采纳的技能，手动采纳的继续生效。',
      'settings.skills.limit': '每天共用次数',
      'settings.skills.cost': '整理候选、起草、回测和采纳共用次数。设为 0 暂停推进，查看、拒绝和撤回不计次。',
      'settings.skills.usage': '今日已用 {used} / {limit} 次 · 剩余 {left} 次',
      'settings.skills.exhausted': '可用次数为 0。调整限额或等待次日，已有进度保留。',
      'settings.skills.meterError': '无法核实额度或审计状态，已暂停推进。',
      'settings.skills.applied': '原私聊生效中',
      'settings.skills.dormant': '未用于回复',
      'settings.skills.automatic': '{companion}自主采纳',
      'settings.skills.manual': '由你导出到本机',
      'settings.skills.exported': '已导出',
      'settings.skills.autoPending': '可自主推进',
      'settings.skills.manualPending': '由你审核',
      'settings.skills.relearn': '有效新纠正 {n} / 3。原私聊收齐后，{companion}可另起一稿，重新回测合格才生效。',
      'settings.skills.replacedBy': '已由第 {n} 版接替',
      'settings.skills.withdrawAuto': '停用这条自动采纳的规则，并撤回属于它的未修改全局文件。',
      'settings.skills.confirmFile': '只在本机导出 SKILL.md，不安装或自动启用。',
      'settings.skills.rejectHint': '拒绝后，这批纠正不再用于采纳。',
      'settings.confirm.skillAutoAdoptEnabled.title': '允许{companion}自己改进陪伴和做事方法？',
      'settings.confirm.skillAutoAdoptEnabled.body': '新规则通过回测后可由{companion}采纳为 DSH 用户级技能。其他项目和 Agent 也能读到通用做法。不会安装脚本或共享原话。可随时暂停或撤回。',
      'settings.skills.raw': '查看 SKILL.md 原文',
      'settings.skills.readable': '返回阅读视图',
      'settings.skills.pass': '通过',
      'settings.skills.miss': '未通过',
      'settings.skills.global': '全局',
      'settings.skills.more': '更多操作',
      'settings.skills.quotaShort': '今日 {used} / {limit}',
      'studio.manage': '管理',
      'settings.skills.host': '已安装 {n} 项 DSH 用户技能。支持技能的项目和 Agent 可按需加载。',
      'settings.skills.hostConflict': '有 {n} 项全局文件缺失或被改动。未覆盖外部文件，请在 DSH 技能目录核对。',
      'settings.skills.reason.skill-conflict': '同名技能已存在或文件被改动，未覆盖。',
      'settings.skills.reason.skill-storage': '未能写入 DSH 技能目录，采纳未完成。',
      'settings.skills.appliedGlobal': '全局生效中',
      'settings.skills.activateGlobal': '全局采纳',
      'settings.skills.activateGlobalTitle': '采纳为全局技能？',
      'settings.skills.activateGlobalHint': '只发布通用方法和适用边界。其他项目和 Agent 可加载，不包含聊天原话或证据。',
      'settings.skills.write.global': '全局 · DSH 用户',
      'settings.skills.write.share': '转为全局草稿',
      'settings.skills.write.globalHint': '采纳后会写入 DSH 用户技能目录，可跨项目使用。请勿写入私人信息。',
      'settings.skills.write.globalAccept': '安装为 DSH 用户技能。只保存通用名称、触发条件、做法和例外，不发布测试题或来源。',
      'settings.skills.write.prepare': '起草',
      'settings.skills.write.dismiss': '忽略',
      'settings.skills.write.confirmDismiss': '本次建议会移除。原会话 24 小时内不再提出相同建议。',
      'settings.skills.write.dismissed': '已忽略该建议。',
      'settings.skills.write.once': '单次线索',
      'settings.skills.write.review': '待判断',
      'settings.skills.write.durable': '可复用流程',
      'settings.skills.write.discovery': '发现新做法',
      'settings.skills.write.improvement': '建议改进现有技能',
      'settings.skills.write.support': '{windows} 轮 · {steps} 步 · 依据评分 {score}/100',
      'settings.skills.write.why': '为什么建议起草',
      'settings.skills.write.directive': '明确的长期要求',
      'settings.skills.write.correction': '纠正了做法',
      'settings.skills.write.success': '肯定了上次做法',
      'settings.skills.write.recovery': '失败后换办法成功',
      'settings.skills.write.procedure': '步骤可以复用',
      'settings.skills.write.sourceMissing': '原始依据已失效，停止使用。',
      'settings.skills.scope': '新技能默认全局使用。私聊只共享通过验收的做法，原话和证据留在来源会话。',
      'settings.skills.disabled': '持续进化、审批裁决和审计链需同时开启。暂停时仍可查看、拒绝或撤回。',
      'settings.skills.refresh': '用量与草案',
      'settings.skills.empty': '暂无符合条件的纠正。',
      'settings.skills.concise-reply': '精简回复',
      'settings.skills.answer-first': '结论前置',
      'settings.skills.count': '已核实 {n} 次纠正',
      'settings.skills.candidate': '候选',
      'settings.skills.drafted': '待回测',
      'settings.skills.evaluated': '待审阅',
      'settings.skills.approved': '已采纳',
      'settings.skills.rejected': '已拒绝',
      'settings.skills.rolled_back': '已撤回',
      'settings.skills.draft': '起草',
      'settings.skills.evaluate': '同题回测',
      'settings.skills.approve': '仅导出文件',
      'settings.skills.reject': '拒绝',
      'settings.skills.rollback': '撤回',
      'settings.skills.approveTitle': '仅导出到本机？',
      'settings.skills.rejectTitle': '确认拒绝此项候选？',
      'settings.skills.rollbackTitle': '撤回这条表达规则？',
      'settings.skills.rollbackHint': '停止使用此规则，收回未改动的本地导出。另行安装的副本需要单独处理。',
      'settings.skills.scores': '离线回测 · 原方案 {before} · 本版 {after}',
      'settings.skills.explain': '用合成问题检查是否选对了表达提示。这里没有生成模型回复。',
      'settings.skills.failed': '本次操作未确认。请刷新核对来源、审计和导出目录。',
      'settings.skills.workspace': '技能进度',
      'settings.skills.pages': '技能记录翻页',
      'settings.skills.progressPages': '学习进度翻页',
      'settings.skills.progressPageInfo': '第 {page}/{pages} 页，共 {total} 组',
      'settings.skills.pageInfo': '第 {page}/{pages} 页，共 {total} 条',
      'settings.skills.pageEmpty': '本页没有这类技能。',
      'settings.skills.recentProgress': '这里显示最近 80 组学习进度。',
      'settings.skills.progress': '收集中',
      'settings.skills.pending': '待审核',
      'settings.skills.active': '使用中',
      'settings.skills.history': '历史',
      'settings.skills.options': '授权与每日限额',
      'settings.skills.refreshNow': '刷新',
      'settings.skills.refreshed': '已刷新技能记录。',
      'settings.skills.saved': '已更新这条技能。',
      'settings.skills.enable': '开启{feature}',
      'settings.skills.off': '暂停整理纠正',
      'settings.skills.offHelp': '启用持续进化、审批裁决和审计后，可从纠正和重复流程中整理新做法。',
      'settings.skills.learning': '如何教{companion}',
      'settings.skills.examples': '可以直接说明以后要沿用的做法，也可以在同一私聊纠正上条回复。同类纠正核实三次后会整理成候选。',
      'settings.skills.progressEmpty': '还没有正在积累的纠正。',
      'settings.skills.pendingEmpty': '现在没有等待你审核的技能。',
      'settings.skills.activeEmpty': '还没有用于回复的技能。',
      'settings.skills.historyEmpty': '已导出、暂停、拒绝及撤回的记录会出现在这里。',
      'settings.skills.listen-first': '先倾听',
      'settings.skills.one-step': '一次一步',
      'settings.skills.verify-first': '先核实',
      'settings.skills.confirm-scope': '先确认再操作',
      'settings.skills.example.concise-reply': '你的回答太长了',
      'settings.skills.example.answer-first': '你的回答太绕了，先说结论',
      'settings.skills.example.listen-first': '别讲道理了，先听我说完',
      'settings.skills.example.one-step': '一步一步来就好',
      'settings.skills.example.verify-first': '你先核实再告诉我',
      'settings.skills.example.confirm-scope': '以后改之前先问我',
      'settings.skills.progressCount': '已核实 {count} / {required} 次',
      'settings.skills.improving': '改进已有技能',
      'settings.skills.waiting': '已留存。上一批处理完且有额度时，随原私聊下一次来信继续。',
      'settings.skills.updated': '最近纠正 {at}',
      'settings.skills.private': '原私聊 · {scope}',
      'settings.skills.version': '第 {n} 版',
      'settings.skills.level': '等级 {n}',
      'settings.skills.previous': '上一版 · 第 {n} 版',
      'settings.skills.latest': '最新版',
      'settings.skills.method': '本版做法',
      'settings.skills.recurring': '根据重复纠正，增加了换种问法和例外检查。',
      'settings.skills.beforeMethod': '原有做法',
      'settings.skills.evidence': '纠正日期',
      'settings.skills.usageCount': '已提供提示 {applied} 次，随后同类纠正 {corrected} 次',
      'settings.skills.reason.unchanged': '新方法没有明确改善，保留原有做法。',
      'settings.skills.noChoice': '这次没有选出新做法，未进入同题回测。',
      'settings.skills.reason.unmet': '新稿还有题目未通过，已答对的题目没有退步。',
      'settings.skills.lost': '原来答对的题目中，新稿有失分。',
      'settings.skills.blindTie': '综合得分提高了，但盲评没能确认重点问题改善，暂时保留原做法。',
      'settings.skills.recheck': '重新回测关联',
      'settings.skills.recheckTitle': '按最新关联规则再检查一次？',
      'settings.skills.recheckHint': '重新对照合成情境，使用 1 次技能额度，不调用模型。',
      'settings.skills.ready': '还没开始学习。可以先浏览下面的示例。',
      'settings.skills.pausedMode': '引擎暂停或处于工作模式，暂缓自动复盘。工作时仍按问题选用全局方法。',
      'settings.skills.links': '关联判断',
      'settings.skills.keep': '保留',
      'settings.skills.defer': '暂缓',
      'settings.skills.review': '待复核',
      'settings.skills.pause': '暂停',
      'settings.skills.proposal': '查看草案',
      'settings.skills.input': '合成提问',
      'settings.skills.before': '原方案提示',
      'settings.skills.after': '本版提示',
      'settings.skills.noHint': '不加提示',
      'settings.skills.activate': '采纳到原私聊',
      'settings.skills.activateTitle': '在原私聊中启用？',
      'settings.skills.activateHint': '仅在这条规则所属的私聊中用于回复，不导出文件。',
      'settings.skills.activeByOwner': '由你启用',
      'settings.skills.exportOnly': '未启用',
      'settings.skills.withdrawRule': '停用当前规则，撤回关联的全局技能。',
      'settings.skills.allowModel': '允许模型复盘',
      'settings.skills.modelHint': '只用已授权的方法词、步骤和成败标记。自动复盘最多调用模型 4 次，可能收费。手动起草与回测另行确认。',
      'settings.skills.modelTitle': '模型复盘',
      'settings.skills.model.pending': '等待复盘',
      'settings.skills.model.running': '正在复盘',
      'settings.skills.model.passed': '复盘通过',
      'settings.skills.model.held': '暂缓采纳',
      'settings.skills.model.wait': '复盘仍未结束，稍后可手动刷新。',
      'settings.skills.model.scores': '原答 {a} · 草案 {b} · 共 {total} 项',
      'settings.skills.retry': '重新复盘',
      'settings.skills.retryTitle': '确认重新请求模型复盘？',
      'settings.skills.retryHint': '会再次向已连接的模型提交授权后的必要脱敏片段，可能产生费用。',
      'settings.skills.reason.not-connected': '对话模型未连接。',
      'settings.skills.reason.busy': '另一项技能正在复盘，请稍后重试。本次未扣次数。',
      'settings.skills.reason.budget': '复盘需要日常和走神额度各剩至少 4 次。额度恢复后可重试。',
      'settings.skills.reason.incomplete': '复盘资料不完整。',
      'settings.skills.reason.cancelled': '本次复盘已取消。',
      'settings.skills.reason.withdrawn': '纠正依据已撤回。',
      'settings.skills.reason.privacy': '脱敏检查未通过。',
      'settings.skills.reason.expired': '上次的临时片段已失效，旧稿不会再提交给模型。',
      'settings.skills.reason.bad-response': '无法核对模型返回的结果。',
      'settings.skills.reason.regression': '没有通过全部检查或未见改善。',
      'settings.skills.reason.changed': '依据已更新，请重新核对。',
      'settings.skills.reason.unavailable': '模型复盘暂不可用。',
      'settings.skills.reason.timeout': '复盘超时。',
      'settings.skills.reason.unknown': '复盘结果需要核对。',
      'settings.skills.reason.paused': '技能进化已暂停。',
      'settings.skills.reason.superseded': '已有更新版本。',
      'settings.skills.reason.related-changed': '关联规则已改变，请重新核对。',
      'settings.skills.reason.review-required': '还需要人工复核。',
      'settings.skills.reason.limit': '已达到今天的次数上限。',
      'settings.skills.reason.inactive': '这条规则暂未用于回复。',
      'settings.skills.reason.model': '模型复盘尚未通过，保留原有做法。',
      'settings.skills.reason.stale': '记录已变化，请刷新后重新核对。',
      'settings.skills.reason.integrity': '审计或资料校验失败，请先核对记录。',
      'settings.skills.reason.forbidden': '需要面板所有者权限。',
      'settings.skills.reason.unsupported': '当前版本暂不支持技能进化。',
      'settings.skills.activateKept': '用于原私聊，不另存文件。本机已有的导出保持不变。',
      'settings.skills.retryDisabled': '重新复盘需要单独授权并连接对话模型。',
      'settings.governance.title': '权限与审计',
      'settings.governance.review': '审批裁决',
      'settings.governance.audit': '审计链',
      'settings.governance.encryption': '加密',
      'guide.work.title': '{companion}工作模式',
      'guide.work.description': '减少工作打扰；任务受挫仍会带来感受，回答优先处理结果，主动发言暂停。',
      'topbar.awake': '醒着',
      'topbar.asleep': '睡着',
      'work.title': '工作模式',
      'work.hint': '工作时的变化',
      'work.li1': '任务成功或受挫都会带来相应感受。',
      'work.li2': '优先处理结果，主动发言暂停；对话仍可正常进行。',
      'work.li3': '不会强制入睡，也不会关闭倾听。',
      'work.status.title': '工作状态',
      'work.status.placeholder': '工作模式降低主动打扰，当前任务照常处理。',
      'work.switch.title': '总开关',
      'work.switch.label': '工作模式',
      'work.switch.hint': '优先回应任务，照常感受工作中的顺利和挫折。',
      'work.switch.on': '先处理手头的事。主动联系暂时停下，仍然可以随时聊天。',
      'work.switch.off': '沿用平时的互动节奏，主动联系遵循原有偏好。',
      'settings.secret.title': '密钥',
      'settings.secret.label': 'API 密钥',
      'settings.secret.configured': '已配置',
      'settings.secret.missing': '未配置',
      'settings.secret.masked': '当前值',
      'settings.secret.placeholder': '粘贴密钥',
      'settings.secret.submit': '保存',
      'settings.secret.saved': '密钥已保存。',
      'settings.secret.stale': '设置已变化，请核对当前目标后再试。',
      'settings.secret.mismatch': '原密钥与当前地址无法匹配，请核对地址后重新填写。',
      'settings.model.busy': '相同请求仍在处理中，请稍候。',
      'settings.secret.bind': '请用「保存并连接」将密钥与新地址一起保存。',
      'status.notebook.title': '本子',
      'status.notebook.none': '（还没写过）',
      'status.notebook.privateCount': '有 {n} 篇；正文不通过状态流展示。',
      'status.notebook.chars': '{n} 字',
      'status.paintings.title': '画册',
      'status.paintings.none': '（还没画过）',
      'status.paintings.privateCount': '有 {n} 张；提示和文件位置不通过状态流展示。',
      'studio.title': '本子与创作',
      'studio.private': '点开后才会读取笔记、画稿和作品。',
      'studio.preview': '预览随笔与画作',
      'studio.launch': '本子与画册',
      'studio.peek': '预览',
      'studio.recentNote': '最新随笔',
      'studio.recentArt': '最新画作',
      'studio.startNote': '还没有随笔，打开本子请她写一篇。',
      'studio.startArt': '还没有作品，可以在私聊里请{companion}画一幅。',
      'studio.notes': '本子',
      'studio.draw': '画室',
      'studio.gallery': '画册',
      'studio.searchDraft': '查找画稿',
      'studio.searchFiles': '查找旧资料',
      'studio.materials': '旧资料',
      'studio.materialsInfo': '单独保留以前导入的图片和旧记录，不计入画册。',
      'studio.oldImport': '以前导入的图片',
      'studio.oldDrawing': '早期图片',
      'studio.oldRecord': '原记录',
      'studio.deleteFile': '删除这份旧资料？',
      'studio.oldDraft': '旧稿',
      'studio.author': '{companion}',
      'studio.byline': '{companion}绘',
      'studio.authorIdea': '{companion}的构思',
      'studio.inspiration': '创作灵感',
      'studio.galleryTitle': '{companion}的画册',
      'studio.drawTitle': '{companion}想画的画',
      'studio.drawIntro': '你可以在私聊里请她画画。绘图服务就绪后，她也能自己画，完成的作品收在画册里。只想留个构思时，可以请她存画稿。',
      'studio.galleryIntro': '这里收藏{companion}亲自构思并完成的画。',
      'studio.noDrafts': '还没有留在画室的画稿。',
      'studio.noFiles': '没有旧资料。',
      'studio.draftInfo': '这是{companion}写下的画稿，正文只读。',
      'studio.oldDraftInfo': '这是以前保存的草稿，仅供查阅。',
      'studio.service': '绘图服务',
      'studio.drawingModel': '模型',
      'studio.serviceAddress': '服务地址',
      'studio.pending': '未绘制',
      'studio.retryTitle': '上次绘制结果还未确定',
      'studio.retryRisk': '请先核对绘图服务的作品和账单。若上次已受理，再次绘制可能重复计费。',
      'studio.checked': '已核对，重新绘制',
      'studio.read-only': '这份内容只供阅读。',
      'studio.already-drawn': '这幅画已经完成，请到画册查看。',
      'studio.not-artist': '这条记录不属于{companion}的创作。',
      'studio.draft-changed': '画稿已更新。请重新核对这份画稿。',
      'studio.close': '收起',
      'studio.loading': '正在读取…',
      'studio.saving': '正在保存…',
      'studio.refresh': '刷新',
      'studio.back': '返回目录',
      'studio.cancel': '取消',
      'studio.save': '保存',
      'studio.edit': '编辑',
      'studio.remove': '删除',
      'studio.essayTitle': '{companion}的随笔',
      'studio.essayIntro': '她会按此刻的心情自己选题、写下想法。你可以读、收藏或置顶。',
      'studio.compose': '让{companion}写一篇',
      'studio.composeTitle': '请{companion}现在动笔？',
      'studio.composeBody': '使用已连接的模型。输出截断时最多再试一次，每次请求都计入日常和走神额度，可能收费。只提供创作主题、时段和心情，不发送聊天或旧笔记。',
      'studio.composeYes': '请她写',
      'studio.composing': '{companion}正在写随笔…',
      'studio.essayDisabled': '请先开启引擎和「允许{companion}写本子和画稿」。',
      'studio.essayRest': '她正在休息或工作，等空闲时再请她写吧。',
      'studio.essayModel': '请在设置中接通对话模型后再请她写。',
      'studio.essayBusy': '她正在忙，稍后再请她写吧。',
      'studio.essayBudget': '今天的日常或走神额度已用完。',
      'studio.essayFailed': '这次没有写成，未新增随笔。',
      'studio.essayUnknown': '未确认写作结果。请先刷新本子，避免重复调用。',
      'studio.essayOriginal': '{companion}写下的原文，仅供阅读。',
      'studio.pin': '置顶',
      'studio.unpin': '取消置顶',
      'studio.pinned': '已置顶',
      'studio.star': '标星',
      'studio.unstar': '取消标星',
      'studio.starred': '已标星',
      'studio.onlyStars': '仅标星',
      'studio.search': '查找',
      'studio.searchNotes': '搜索标题或正文',
      'studio.searchArt': '搜索画名或画意',
      'studio.empty': '没有符合条件的内容。',
      'studio.prevPage': '上一页',
      'studio.nextPage': '下一页',
      'studio.resetSearch': '清除筛选',
      'studio.page': '第 {page} / {pages} 页',
      'studio.results': '找到 {n} 条',
      'studio.allBooks': '全部分册',
      'studio.allKinds': '全部类型',
      'studio.filterNotes': '筛选类型、分册和标星',
      'studio.note': '笔记',
      'studio.draft': '画稿',
      'studio.sourceOwner': '我',
      'studio.sourceLianxi': '{companion}',
      'studio.sourceLegacy': '早期记录',
      'studio.untitled': '无标题',
      'studio.book': '分册',
      'studio.bookHint': '留空归入默认分册',
      'studio.name': '标题',
      'studio.titleHint': '留空用正文开头',
      'studio.text': '正文',
      'studio.bodyHint': '写下想留住的一刻…',
      'studio.quota': '共 {n}/{limit} 篇 · {used}/{max} 字',
      'studio.unsaved': '草稿只留在当前面板，切换栏目可继续。离开前请保存。',
      'studio.leaveTitle': '还有未保存的草稿',
      'studio.leaveBody': '离开此刻页会丢失未保存的笔记。留在这里可以继续编辑。',
      'studio.leave': '放弃并离开',
      'studio.stay': '继续编辑',
      'studio.discard': '放弃修改',
      'studio.discardTitle': '放弃未保存的修改？',
      'studio.discardText': '放弃后无法恢复这份草稿。',
      'studio.saved': '已保存到本子。',
      'studio.removed': '已删除。',
      'studio.deleteNote': '删除这篇记录？',
      'studio.deleteArt': '删除这幅画？',
      'studio.removeBody': '“{name}” 将从本机删除，无法撤销。',
      'studio.export': '导出文本',
      'studio.exportTitle': '把这篇笔记下载到设备？',
      'studio.exportBody': '将保存包含标题、分册和完整正文的文本文件。请妥善保管。',
      'studio.local': '本地画笔',
      'studio.tooLong': '画稿超过当前服务的长度限制。可以切换到支持更长内容的服务。',
      'studio.size': '原画幅',
      'studio.square': '方形',
      'studio.portrait': '竖幅',
      'studio.landscape': '横幅',
      'studio.review': '立即绘制',
      'studio.directJob': '直接绘制',
      'studio.fallbackArt': '{companion}已用本地画笔补画，作品在画册中。',
      'studio.fee': '将把下方画稿原文发送到 {target}，绘制一张，可能产生费用。',
      'studio.approvalInfo': '点击「立即绘制」会把画稿发给上方服务，可能收费。',
      'studio.disclaimer': '取消后服务商仍可能计费。',
      'studio.cancelJob': '取消绘制',
      'studio.cancelTitle': '取消这次绘制？',
      'studio.check': '查询进度',
      'studio.inspect': '查看作品',
      'studio.download': '另存原图',
      'studio.expand': '放大查看',
      'studio.missing': '原图未保存在本机，不加载外部图片。',
      'studio.ephemeral': '仅本次运行可用，请及时另存原图。',
      'studio.loadError': '无法读取本机原图。',
      'studio.retry': '重试',
      'studio.working': '正在提交，请稍候…',
      'studio.latest': '最近一次绘制',
      'studio.running': '绘制中',
      'studio.waiting': '绘制中…外部服务最多等待 5 分钟，请勿重复提交。',
      'studio.succeeded': '已画好，作品在画册里。',
      'studio.cancelled': '已取消绘制。',
      'studio.failed': '外部服务绘制失败。',
      'studio.unknown': '暂时无法确认结果。请先查询进度，避免重复计费。',
      'studio.network': '连接中断，请重试。',
      'studio.invalid': '内容或格式不符合要求，请检查后重试。',
      'studio.conflict': '内容已在别处更改。请保留自己的修改，重新读取后再编辑。',
      'studio.capacity': '存储已满，请先整理本子或画册。',
      'studio.not-found': '找不到这条记录，请刷新目录。',
      'studio.forbidden': '当前无权访问，请用所有者身份打开。',
      'studio.storage': '未能写入本地存储，请检查空间和权限。',
      'studio.disabled': '绘图服务已关闭，画稿仍可阅读。',
      'studio.not-configured': '请在设置中配置画图服务、模型和密钥。',
      'studio.privacy': '画稿可能包含私密信息，未发送。请去掉敏感内容再画。',
      'studio.busy': '已有绘制任务，请先查看进度。',
      'studio.image-unavailable': '服务未返回可用的图片。',
      'studio.timeout': '绘图服务超时，请先核实结果再重试。',
      'studio.config-changed': '绘图设置已变化。请核对新服务和模型，再点「立即绘制」。',
      'studio.error': '操作未完成，请重试。',
      'status.tools.title': '工具',
      'status.tools.image': '外部绘图',
      'status.tools.localDrawing': '本地画笔',
      'status.tools.search': '搜索',
      'status.tools.imageReady': '已配置',
      'status.tools.imageOff': '已关闭',
      'status.tools.imageMissing': '配置不完整',
      'status.tools.searchTavily': 'Tavily',
      'status.tools.searchFree': '免费（必应 / 360）',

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
      'settings.archive.title': '记忆沉淀',
      'settings.archive.hint': '短记录和已结束事项保留一个周期，详细经历两个，反复引用的经历三个。偏好、待办和受保护记录继续保留。',
      'settings.archive.enabled': '自动归档',
      'settings.archive.days': '归档与待确认期限（天）',
      'settings.archive.recall': '允许在原私聊按主题翻档',
      'settings.archive.example': '在支持单次注入的宿主中，可说“翻档案，找一下那次旅行的车票”。每次最多两条。',
      'settings.retention.enabled': '定期清理',
      'settings.retention.hint': '每天最多一次；只清已消化 / 已沉寂的，知识层、自我层不碰；审计链是压缩不是删除；天数填 0 = 这一类永不清理',
      'settings.retention.days': '{kind}（天）',

      'settings.image.title': '本子与画图',
      'image.issue.auth': '绘图密钥无效或已过期，请核对后重新保存。',
      'image.issue.access': '没有绘图权限。请核对账号、区域和模型授权。',
      'image.issue.quota': '绘图额度不足。请查看绘图账号的余额和限额。',
      'image.issue.rate_limit': '绘图请求过于频繁，请稍后再试。',
      'image.issue.policy': '内容未通过服务审核。请查看服务商的内容要求。',
      'image.issue.endpoint': '请核对绘图协议和 API 地址，包括版本路径。',
      'image.issue.model': '请核对模型 ID，确认它支持当前协议的图片生成。',
      'image.issue.size': '该模型可能不支持此尺寸，请核对画幅或换用兼容模型。',
      'image.issue.invalid_request': '绘图参数未被接受。请核对协议、模型和画幅。',
      'image.issue.network': '无法连接绘图服务。请检查宿主网络和服务地址。',
      'image.issue.timeout': '绘图服务响应超时，请先核对服务记录。',
      'image.issue.upstream': '绘图服务异常，请查看服务状态和任务记录。',
      'image.issue.bad_response': '服务返回的格式不匹配，请核对接口协议和模型。',
      'image.issue.download': '原图下载失败。请先到服务商查看作品，避免重复计费。',
      'image.issue.storage': '本地保存失败。请检查磁盘空间和目录权限，重画前核对账单。',
      'status.tools.imageRegistered': '已注册',
      'status.tools.imageMissingTool': '未注册',
      'status.tools.imageWork': '工作模式暂停私聊调用',
      'settings.image.engine': '引擎已关闭。请先在「功能开关」启用引擎。',
      'settings.image.off': '外部绘图已关闭，可先填写配置。',
      'settings.image.work': '工作模式暂停私聊外部绘图。请先切回日常模式，再发绘图请求。',
      'settings.image.needEndpoint': '请先填写绘图 API 地址。',
      'settings.image.needKey': '请保存单独的画图密钥，对话密钥不会自动用于绘图。',
      'settings.image.needModel': '请选择或手填支持出图的模型 ID。',
      'settings.image.unregistered': '宿主未注册 lianxi_paint。请确认当前 DSH 已加载面板和工具服务。',
      'settings.image.registered': '宿主已注册 lianxi_paint。当前私聊还需允许工具调用。',
      'settings.image.configured': '已填写绘图配置，当前宿主未报告工具注册状态。',
      'settings.image.localMissing': '本地画笔已开启，但宿主未注册 lianxi_draw。',
      'settings.image.legacy': '此宿主缺少配置版本号。请更新面板及宿主后再修改绘图接口。',
      'settings.image.unsaved': '尚未保存。当前设置仍为「{value}」。',
      'settings.image.invalidEndpoint': '端点必须是 http(s):// 开头的服务地址，不含密钥、查询参数或片段。',
      'settings.image.saveFailed': '绘图设置未确认保存，请重新读取后核对。',
      'settings.image.keyFailed': '画图密钥未确认保存。请核对地址及保存权限。',
      'settings.image.latest': '绘图提示',
      'settings.image.help': '画图前检查',
      'settings.image.toolHelp': '在 DSH 私聊中检查当前预设和对话模型是否允许工具。lianxi_paint 也可能通过 run_code 调用。群聊不提供绘图。',
      'settings.image.costHelp': '画图密钥和余额由绘图服务管理。获取目录只查型号，不能证明能出图。手填模型时请核对协议和画幅。',
      'settings.image.resultHelp': '实际试画可能收费。服务最多等待 5 分钟，宿主或网关可能提前结束。结果不明时先查画室和服务账单，勿重复提交。开启本地画笔后，部分失败可在本机补画。',
      'settings.image.openaiHelp': '填服务商的接口前缀，例如 https://…/v1，也可填完整的 /images/generations 地址。',
      'settings.image.dashHelp': '通义万相使用异步 text2image。留空用百炼默认地址，或填服务根地址、/api/v1、以 /image-synthesis 结尾的完整地址。请勿填聊天地址 /compatible-mode/v1。',
      'settings.image.dashPlaceholder': '留空使用 dashscope.aliyuncs.com',
      'settings.image.useV1': '仅补上 /v1 后查到目录。选择型号会同时保存 /v1 地址，手填不改地址。',
      'settings.image.listed': '已获取 {n} 个模型。请确认所选型号支持出图。',
      'settings.image.enabled': '启用外部绘图服务',
      'settings.image.hint': '配置后，私聊或空闲创作会直接发送画面描述，不逐张确认，可能收费。',
      'settings.image.local': '允许{companion}用本地画笔作画',
      'settings.image.localHint': '她可在本机独立完成作品，无需外部绘图服务。作品收在她的画册里。',
      'settings.image.protocol': '接口协议',
      'settings.image.creative': '允许{companion}写本子和画稿',
      'settings.image.creativeHint': '她可以在私聊中记下自己的想法与创作构思。',
      'settings.image.autoEssay': '空闲时自己写随笔',
      'settings.image.autoEssayHint': '使用已连接的对话模型。按设置的时区每天计次，失败或中断也算一次。手动请她写不占自动次数。',
      'settings.image.essayLimit': '每日自动写作次数',
      'settings.image.essayBudget': '填 0 不限次数。每次模型请求仍计入日常和走神预算，输出截断最多重试一次。',
      'settings.confirm.autoEssayEnabled.title': '允许{companion}空闲时调用模型写随笔？',
      'settings.confirm.autoEssayEnabled.body': '服务商可能收费。她只用时段和心情选题，不发送聊天、记忆或旧手记。关闭走神或本子授权会暂停自动写作。',
      'settings.image.provider': '服务',
      'settings.image.protocol.openai': 'OpenAI 兼容（同步）',
      'settings.image.protocol.dashscope': '阿里百炼通义万相（异步）',
      'settings.image.endpoint': 'API 地址',
      'settings.image.endpointPlaceholder': 'https://…/v1',
      'settings.image.model': '模型',
      'settings.image.catalog': '可直接填写模型 ID，也可从绘图服务获取列表。选择前请核对模型支持出图。',
      'settings.image.noCatalog': '保存绘图地址和密钥后可获取列表，也可手动填写模型 ID。',
      'settings.image.listError': '没有可用的绘图目录，仍可手动填写模型 ID。',
      'settings.image.key': '画图密钥',
      'settings.embed.title': '语义嵌入（本地 1024 维 / 云端并存）',
      'settings.embed.hint': '本地与云端配置各自保存、互不覆盖，可随时热切换；编码指纹不同时旧向量自动按需重建。',
      'settings.embed.mode': '当前模式',
      'settings.embed.mode.local': '本地模型（默认 1024 维）',
      'settings.embed.mode.cloud': '云端 API（/embeddings）',
      'settings.embed.mode.off': '关闭（仅字面检索）',
      'settings.embed.floor': '相似度门槛（0.2~0.95）',
      'settings.embed.localTitle': '本地模型设置',
      'settings.embed.localModel': '本地模型名（留空默认 Xenova/bge-large-zh-v1.5）',
      'settings.embed.localHint': '默认 1024 维 Xenova/bge-large-zh-v1.5，也可改填 Xenova/bge-base-zh-v1.5（768 维）或 Xenova/bge-small-zh-v1.5（512 维）。模型放在数据目录 models/ 下。',
      'settings.embed.cloudTitle': '云端 API 设置',
      'settings.embed.cloudEndpoint': '云端 API 地址（留空不启用）',
      'settings.embed.cloudModel': '云端嵌入模型名',
      'settings.embed.cloudModelPlaceholder': '例如 text-embedding-3-large / bge-m3',
      'settings.embed.cloudDimensions': '输出维度（可选，64~4096，留空自动）',
      'settings.embed.key': '云端嵌入密钥',
      'settings.embed.testCall': '测试云端嵌入',
      'settings.embed.testingCall': '测试中…',
      'settings.embed.testOk': '测试通过（{ms}ms · {dim} 维）',
      'settings.embed.testFail': '测试失败：请检查端点、模型名与密钥',
      'settings.backup.title': '自动全量备份',
      'settings.backup.hint': '定时备份整个数据目录（含数据库），多个槽位滚动覆盖；关闭后不再定时备份。',
      'settings.backup.enabled': '开启定时滚动备份',
      'settings.backup.interval': '备份间隔（小时，1~168）',
      'settings.backup.slots': '保留份数（1~10）',
      'storage.check': '检查备份与快照',
      'storage.checking': '正在检查…',
      'storage.failed': '无法确认存储状态，请稍后再检查。',
      'storage.snapshot': '分钟快照 · 本次启动',
      'storage.saved': '最近写入 {time}',
      'storage.waiting': '本次启动后尚未写入快照。',
      'storage.failures': '累计失败 {n} 次',
      'storage.backup': '全量备份',
      'storage.valid': '初检合格 {n} / {slots}',
      'storage.latest': '最近合格 {time}',
      'storage.empty': '未找到全量备份。',
      'storage.broken': '{n} 份备份未通过初检。',
      'storage.unreadable': '暂时无法检查 {n} 份备份，请检查读取权限和磁盘。',
      'storage.off': '定时备份已关闭。',
      'storage.audit': '审计未通过，已跳过备份。',
      'storage.warning': '审计有异常，请先核查。',
      'storage.space': '数据库或磁盘空间不足，请检查容量。',
      'storage.access': '读写受限，请检查数据库和目录权限。',
      'storage.write': '读取或写入失败，请检查存储状态。',
      'storage.marker': '备份已写入，记录备份时间失败。',
      'storage.cleanup': '已写入，旧文件清理失败。请检查可用空间和权限。',
      'storage.retry': '最早重试 {time}',
      'storage.unknown': '当前版本未提供完整状态。',
      'storage.scope': '时间按此设备的时区显示。初检不能保证备份可恢复。',
      'settings.search.title': '搜索',
      'settings.search.hint': '没配密钥就降级免费搜索（必应 / 360），不报错；密钥独立，不跟主对话共用',
      'settings.search.provider': '服务',
      'settings.search.endpoint': 'API 地址（留空用默认）',
      'settings.search.key': '搜索密钥',
      'settings.model.title': '对话模型',
      'settings.model.enabled': '启用模型',
      'settings.model.hint': '只向可信地址发送密钥和请求头。测试和连接可能收费。',
      'settings.model.hostHint': '宿主渠道使用自己的凭据。测试和连接可能收费。',
      'settings.model.directoryLoading': '正在读取宿主渠道…',
      'settings.model.loadingChoices': '正在读取候选模型，可先手动填写模型名。',
      'settings.model.missingChoices': '未能取得这个渠道的模型清单。可先手填模型名，或点「获取列表」重试。',
      'settings.model.directoryError': '无法读取宿主渠道。',
      'settings.model.directoryRemoved': '当前宿主渠道已移除，请重新选择。',
      'settings.model.directoryRefresh': '宿主渠道有更新，点「获取列表」查看所选渠道的模型。',
      'settings.model.endpoint': '自定义请求地址（API 地址）',
      'settings.model.endpointPlaceholder': 'https://…/v1（留空用默认）',
      'settings.model.name': '模型名',
      'settings.model.namePlaceholder': '可手动输入模型 ID',
      'settings.model.pick': '选择模型',
      'settings.model.current': '当前：{model}',
      'settings.model.none': '暂无列表，可手动输入',
      'settings.model.timeout': '超时（毫秒）',
      'settings.model.maxTokens': '单次输出上限（token）',
      'settings.model.temperature': '温度（0~2）',
      'settings.model.conn.online': '已接通',
      'settings.model.conn.offline': '未接通 · 使用规则',
      'settings.model.lastError': '上次连接失败 · {reason}',
      'settings.model.channel': '接口渠道',
      'settings.model.channel.custom': '自定义 API 渠道',
      'settings.model.channel.hostPrefix': '宿主渠道 · ',
      'settings.model.channel.savedPrefix': '自定义 · ',
      'settings.model.channel.name': '渠道名称',
      'settings.model.channel.namePlaceholder': '例如 OpenCode Go 2号 / 自建网关',
      'settings.model.channel.add': '存为新渠道',
      'settings.model.channel.remove': '删除此渠道',
      'settings.model.apiKey': '主密钥',
      'settings.model.apiKeyPlaceholder': '粘贴新密钥（留空则沿用已保存密钥）',
      'settings.model.headers': '自定义请求头',
      'settings.model.advanced': '高级参数',
      'settings.model.headerCount': '请求头 {n}',
      'settings.model.hostHeaderCount': '请求头 {n} · 宿主忽略',
      'settings.model.headers.add': '添加请求头',
      'settings.model.headers.remove': '删除第 {n} 个请求头',
      'settings.model.headers.batch': '批量粘贴',
      'settings.model.headers.batchApply': '解析填入',
      'settings.model.headers.batchHint': '每行一条 Header: Value，或直接粘贴 JSON 对象',
      'settings.model.headers.keyPlaceholder': 'Header 名 (如 X-Custom-Auth)',
      'settings.model.headers.valPlaceholder': 'Header 值',
      'settings.model.headers.empty': '未配置额外请求头（默认发送 Content-Type 与 Authorization）',
      'settings.model.fetchModels': '获取列表',
      'settings.model.fetchingModels': '获取中…',
      'settings.model.fetchedCount': '已获取 {n} 个模型',
      'settings.model.group.fetched': '当前接口',
      'settings.model.group.host': '宿主模型',
      'settings.model.testCall': '测试调用',
      'settings.model.testingCall': '测试中…',
      'settings.model.testOk': '测试通过 ({ms}ms) · 回复：「{reply}」',
      'settings.model.testFail': '测试调用失败：{reason}',
      'settings.model.saveConnect': '保存并连接',
      'settings.model.saveConnectReady': '保存并启用',
      'settings.model.connecting': '正在连接…',
      'settings.model.connectedOk': '模型已真实接通并保存（{ms} ms）',
      'settings.model.connectFail': '连接失败 · {reason}',
      'settings.model.savedFail': '已保存，但未接通 · {reason}',
      'settings.model.fetchFail': '获取模型失败 · {reason}',
      'settings.model.keyFail': '密钥保存失败，请检查权限。',
      'settings.model.error.auth': '凭据无效或无权使用该模型。',
      'settings.model.error.rate_limit': '请求过于频繁，请稍后再试。',
      'settings.model.error.budget': '额度不足，请检查渠道余额或调用限额。',
      'settings.model.error.timeout': '请求超时，请检查网络或延长超时时间。',
      'settings.model.error.aborted': '请求已取消。',
      'settings.model.autoPaused': '鉴权失败，已暂停自主调用。请检查渠道或密钥后重新连接。',
      'settings.model.error.notStarted': '已取消，未发起调用。',
      'settings.model.error.unconfirmed': '已停止等待，请求可能已发出。',
      'settings.model.error.network': '无法连接服务，请检查网络和服务地址。',
      'settings.model.error.bad_response': '返回格式异常，请核对接口协议。',
      'settings.model.error.unavailable': '渠道或模型不可用，请重新获取模型列表。',
      'settings.model.error.invalid_request': '请求参数不受支持，请核对模型和高级参数。',
      'settings.model.error.missing_credential': '渠道缺少凭据，请在对应渠道登录或配置密钥。',
      'settings.model.error.missing_model': '请先选择模型或填写模型名。',
      'settings.model.error.empty_response': '模型没有返回可用文本。',
      'settings.model.error.truncated': '输出达到上限，未得到完整回复。',
      'settings.model.error.unknown': '未提供可识别的原因，请核对渠道和模型。',
      'settings.field.save': '保存',
      'settings.confirm.accept': '我确认',
      'settings.confirm.cancel': '取消',
      'settings.confirm.skillModelReviewEnabled.title': '允许用已连接的模型复盘技能？',
      'settings.confirm.skillModelReviewEnabled.body': '仅发送授权后的必要方法词、步骤类别、成败标记和合成回测题。每轮自动复盘最多 4 次模型请求，可能收费。不发送聊天正文、文件或工具参数。关闭会取消在途复盘。',
      'settings.confirm.selfEvolutionEnabled.title': '开启持续进化？',
      'settings.confirm.selfEvolutionEnabled.body': '允许整理明确纠正、对指定参数提出建议。参数变更需人工审批，不会自动修改代码。已授权的自主采纳会随此开关恢复。',
      'settings.confirm.reviewEnabled.title': '关闭审批裁决？',
      'settings.confirm.reviewEnabled.body': '关掉后，记忆写入不再经过复核，治理链会变弱。确认关闭？',
      'settings.confirm.auditEnabled.title': '关闭审计链？',
      'settings.confirm.auditEnabled.body': '关掉后，变更不再留下可验签的记录，出问题无法回溯。确认关闭？',
      'tab.status.vitals': '身心',
      'tab.status.brain': '脑区',
      'tab.status.self': '自我',
      'tab.status.vault': '记忆',
      'tab.settings.core': '日常节律',
      'tab.settings.ai': '模型与工具',
      'tab.settings.gov': '记忆维护',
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
      'presence.awake': 'Awake',
      'presence.listening': 'Listening',
      'presence.working': 'Work mode',
      'presence.rest': 'Resting',
      'presence.asleep': 'Asleep',
      'presence.drowsy': 'Drowsy',
      'presence.eager': 'Lively',
      'presence.offline': 'Offline',
      'presence.paused': 'Paused',
      'presence.motion': 'Motion',
      'presence.attentive': 'Listening',
      'portrait.scene.01': 'Fountain garden',
      'portrait.play.01': 'Fin splash',
      'portrait.scene.02': 'Flower crown',
      'portrait.play.02': 'Blossoms',
      'portrait.scene.03': 'Listening',
      'portrait.play.03': 'Echo',
      'portrait.scene.05': 'Tea time',
      'portrait.play.05': 'Sugar stars',
      'portrait.scene.06': 'Morning light',
      'portrait.play.06': 'Butterfly',
      'portrait.scene.07': 'Quiet focus',
      'portrait.play.07': 'Crane',
      'portrait.scene.08': 'By the window',
      'portrait.play.08': 'Sunlight',
      'portrait.scene.09': 'Dreaming',
      'portrait.play.09': 'Bubbles',
      'portrait.scene.10': 'Garden whale',
      'portrait.play.10': 'Ripples',
      'portrait.scene.11': 'First light',
      'portrait.play.11': 'Daybreak',
      'portrait.hint': 'Stroke her hair, tap a cheek or the flowers',
      'portrait.audition': 'Preview · no mood change',
      'portrait.noMotion': 'Turn on motion to preview',
      'portrait.systemStill': 'System motion reduced',
      'portrait.previewUnavailable': 'Motion preview unavailable. You can still choose a portrait.',
      'portrait.retryClip': 'Retry video',
      'portrait.drift': 'Touch the scene',
      'portrait.patAck': 'Head pat',
      'portrait.pokeAck': 'Cheek tap',
      'portrait.feedAck': 'A treat',
      'portrait.picture': '{companion} · Portrait {id}',
      'portrait.sleeping': 'Sleeping',
      'portrait.tidying': 'Organizing notes. Try again shortly.',
      'portrait.gallery': 'Portraits',
      'portrait.pat': 'Pat {companion}',
      'portrait.close': 'Close portraits',
      'portrait.prev': 'Previous portrait',
      'portrait.next': 'Next portrait',
      'portrait.auto': 'Follow mood',
      'portrait.use': 'Use portrait',
      'portrait.custom.all': 'All',
      'portrait.custom.builtin': 'Built-in',
      'portrait.custom.mine': 'Custom',
      'portrait.custom.import': 'Import',
      'portrait.custom.importing': 'Importing…',
      'portrait.custom.importHint': 'PNG / JPG / WebP ≤ 10 MB · MP4 / WebM ≤ 24 MB',
      'portrait.custom.videoTag': 'Video',
      'portrait.custom.imageTag': 'Image',
      'portrait.custom.empty': 'No custom portraits or status videos imported yet.',
      'portrait.custom.bindTitle': 'Choose states. Tap again to remove.',
      'portrait.custom.auto': 'Follow state',
      'portrait.custom.pin': 'Pin portrait',
      'portrait.custom.posterAvatar': 'Use cover as avatar',
      'portrait.custom.slot.awake': 'Awake',
      'portrait.custom.slot.happy': 'Happy',
      'portrait.custom.slot.listening': 'Listening',
      'portrait.custom.slot.working': 'Working',
      'portrait.custom.slot.drowsy': 'Drowsy',
      'portrait.custom.slot.asleep': 'Asleep',
      'portrait.custom.setAvatar': 'Use as avatar',
      'portrait.custom.clearAvatar': 'Reset avatar',
      'portrait.custom.avatarNow': 'Active avatar',
      'portrait.custom.activeNow': 'Pinned',
      'portrait.custom.delete': 'Delete',
      'portrait.custom.deleteConfirm': 'Delete this custom portrait or animation? Its status bindings will also be cleared.',
      'portrait.custom.err.unsupported-media': 'Unsupported format. Choose a PNG/JPG/WebP image or MP4/WebM video.',
      'portrait.custom.err.too-large': 'File too large (images up to 10 MB, videos up to 24 MB).',
      'portrait.custom.err.limit': 'Maximum of 32 custom portraits and animations reached.',
      'portrait.custom.err.failed': 'Action could not be completed. Please try again.',
      'portrait.custom.err.stale': 'The gallery changed. Please select again.',
      'portrait.custom.err.decode': 'Cannot decode this file. Check the format or codec.',
      'portrait.custom.err.poster': 'Video imported. Retry saving the cover.',
      'portrait.custom.err.unavailable': 'Custom portraits are unavailable.',
      'portrait.custom.retryPoster': 'Retry cover',
      'portrait.custom.retry': 'Reload',
      'portrait.custom.failed': 'Playback failed',
      'portrait.custom.imageFailed': 'Image failed to load',
      'portrait.pixel': 'Show pixel face',
      'portrait.art': 'Show illustration',
      'portrait.slow': 'Give it a moment',
      'portrait.disabled': 'Enable the engine and feelings to interact',
      'portrait.unavailable': 'Could not respond. Please try again.',
      'portrait.sleepFailed': 'Could not change sleep state.',
      'portrait.demo': 'Offline demo',
      'portrait.calm': 'At ease',
      'portrait.bittersweet': 'Bittersweet',
      'portrait.mixed': 'Mixed feelings',
      'portrait.dim.喜': 'Happy',
      'portrait.dim.怒': 'Upset',
      'portrait.dim.忧': 'Worried',
      'portrait.dim.思': 'Thoughtful',
      'portrait.dim.悲': 'Sad',
      'portrait.dim.恐': 'Afraid',
      'portrait.dim.惊': 'Surprised',
      'portrait.dim.羞愧': 'Embarrassed',
      'portrait.dim.内疚': 'Remorseful',
      'portrait.dim.自豪': 'Proud',
      'portrait.dim.感激': 'Grateful',
      'portrait.dim.孤单': 'Lonely',
      'portrait.dim.无聊': 'Bored',
      'overview.nav': '{companion} panel',
      'overview.status': 'Now',
      'overview.work': 'Work',
      'overview.skills': 'Skills',
      'overview.skillEntry': 'Open skills',
      'overview.ownerSkills': 'Only the host owner can view learning progress, drafts and permissions here.',
      'overview.retryLoad': 'Reload',
      'overview.settings': 'Settings',
      'overview.memory': 'Memories',
      'overview.nodes': 'Nodes',
      'overview.thoughts': 'Thoughts',
      'overview.night': 'Night palette',
      'overview.offline': 'Disconnected. Showing the last known state.',
      'work.focus': 'Focusing',
      'work.normal': 'Everyday rhythm',
      'work.failed': 'Could not change work mode. Please try again.',
      'guide.start': 'Getting started',
      'guide.back': 'Back',
      'guide.return': 'Back to guide',
      'guide.restricted': 'Only daily settings are available. Sign in as the host owner for the guide, models and permissions.',
      'guide.unavailable': 'Connect to a compatible host to use this feature.',
      'guide.profile': 'Meet {companion}',
      'guide.profileHelp': 'Change the name or leave the profile blank. Personality, preferences and habits can grow from shared experiences.',
      'guide.modelHelp': 'Switch the background model. Tests and connections may incur charges.',
      'guide.modelSetup': 'No background model connected. Choose a host channel or your own endpoint. Tests and connections may incur charges.',
      'guide.budgetHelp': 'Set daily and sleep limits separately. Chat, artwork and connection tests are counted separately.',
      'guide.image': 'Privacy and art costs',
      'guide.imageHelp': 'Profile citation requires separate approval. Once enabled and configured, an art service receives descriptions directly and may charge you.',
      'guide.studioHelp': 'Open Now for notes, sketches and artwork. These stay out of automatic recall.',
      'guide.skillsHelp': 'Allow learning, draft a candidate and test before adopting. A global skill creates a DSH user SKILL.md that projects and agents with skill support can discover. Messages and examples stay in the original chat.',
      'prefs.model': 'Chat model',
      'prefs.budget': 'Budget',
      'prefs.presets': 'Usage presets',
      'preset.scope': 'Only background budgets change. Models and switches stay the same.',
      'preset.economy': 'Fewer calls',
      'preset.quiet': 'Quiet mode',
      'preset.economyHint': 'Cap daily calls at 12 and sleep processing at 3. Keep any lower limits.',
      'preset.quietHint': 'Set the outreach share to 0. This pauses drafting, including reminders. Messages already handed off are unaffected.',
      'preset.calls': 'Calls per day',
      'preset.before': 'Current',
      'preset.after': 'Proposed',
      'preset.daily': 'Daily budget',
      'preset.judge': 'Assessment',
      'preset.speak': 'Outreach drafts',
      'preset.muse': 'Reflection and writing',
      'preset.sleep': 'Sleep processing',
      'preset.auxSleep': 'Auxiliary processing',
      'preset.share': 'Outreach share',
      'preset.total': 'Background cap',
      'preset.unlimited': 'Unlimited',
      'preset.shared': 'Assessment, outreach drafts and reflection share the daily budget. Writing and skill review use the reflection share.',
      'preset.judgeCap': 'Auxiliary assessment uses the lower of {n} calls and the daily cap.',
      'preset.sleepCap': 'Auxiliary processing is also capped at {n} calls, even with unlimited sleep processing.',
      'preset.sleepRule': 'Sleep has a separate budget. Zero means unlimited. A request stops if any applicable budget is insufficient.',
      'preset.reset': 'Counts reset at midnight in {zone}. Applying or undoing a preset keeps today’s usage.',
      'preset.system': 'the host time zone',
      'preset.price': 'DSH chat is metered separately. Images, search, embeddings and connection tests are excluded. Unit prices are unknown, so counts cannot predict a bill.',
      'preset.off': 'Background models are off. Applying a budget will not enable them.',
      'preset.apply': 'Apply preset',
      'preset.approve': 'Confirm',
      'preset.undo': 'Undo last change',
      'preset.restore': 'Confirm undo',
      'preset.restoreHint': 'Restoring the previous budget may increase usage and cost.',
      'preset.saved': 'Applied. Undo is available until you leave settings or change the configuration.',
      'preset.restored': 'Previous budget restored.',
      'preset.same': 'This preset already matches your budget.',
      'preset.invalid': 'Some limits are missing or cannot be restored. Check the budget first.',
      'preset.stale': 'Settings changed. Check the updated preview.',
      'preset.failed': 'Save unconfirmed. Reload settings and check the current limits.',
      'prefs.back': 'All settings',
      'prefs.usage': 'Used {used} / {limit} today',
      'prefs.limit': '{limit} calls per day',
      'prefs.unlimited': 'Unlimited daily calls',
      'prefs.unknown': 'Not configured',
      'prefs.offline': 'Not connected',
      'prefs.online': 'Connected',
      'prefs.off': 'Disabled',
      'prefs.quick': 'Quick access',
      'prefs.ai': 'Tools & services',
      'prefs.gov': 'Data & access',
      'prefs.features': 'Feature switches',
      'prefs.emotion': 'Name & expression',
      'prefs.windows': 'Daily schedule',
      'prefs.embed': 'Embeddings',
      'prefs.image': 'Journal & art',
      'prefs.search': 'Web search',
      'prefs.evolution': 'Reply approvals',
      'prefs.skill-evolution': 'Skill evolution',
      'prefs.governance': 'Permissions & audit',
      'prefs.archive': 'Memory archive',
      'prefs.portable': 'Keepsakes & transfer',
      'portable.keepsake': 'Keepsake HTML',
      'portable.transfer': 'Transfer JSON',
      'portable.keepsakeHint': 'Choose what to keep. Open the downloaded file offline in your browser.',
      'portable.transferHint': 'Stop the service before restoring. The destination must not exist, even as an empty folder. Works become reference material without authorship permissions.',
      'portable.restore': 'Restore on a new device',
      'portable.guide': 'In the plugin folder, inspect the file first. Give the restore tool a new folder name to create. This panel cannot upload files or overwrite live data.',
      'portable.folder': 'new-folder',
      'portable.profile': 'Profiles',
      'portable.note': 'Essays',
      'portable.painting': 'Artwork',
      'portable.categories': 'Item type',
      'portable.scope': 'Only eligible manual local profile entries, signed essays and verified PNG artwork are listed. Chats, credentials, private fields such as names, drafts, prompts and permissions are excluded by default.',
      'portable.privacy': 'Files are unencrypted. Automated checks can miss private details. Review each item and store the file safely.',
      'portable.count': '{n} selected · About {size} · 32 MiB per file',
      'portable.excluded': '{n} excluded',
      'portable.preview': 'Preview list',
      'portable.confirm': 'Download',
      'portable.refresh': 'Refresh list',
      'portable.clear': 'Clear selection',
      'portable.clearRefresh': 'Clear and refresh',
      'portable.prev': 'Prev',
      'portable.next': 'Next',
      'portable.limit': '200 items selected in this category. Export in batches.',
      'portable.transferLimit': '200 items selected in this category. Keep everything for one destination in one file.',
      'portable.transferSize': 'Over 32 MiB. Reduce the selection to one file. Each file needs a separate new folder.',
      'portable.busy': 'Another export request is in progress. Try again later.',
      'portable.list': 'Loading eligible items…',
      'portable.export': 'Preparing file…',
      'portable.download': 'Download requested. Check your browser for the file.',
      'portable.empty': 'There are no eligible items.',
      'portable.stale': 'Items changed. Refresh and review your selection again.',
      'portable.too-large': 'The file exceeds 32 MiB. Select fewer items per download.',
      'portable.invalid': 'The list or file failed validation. Refresh and try again.',
      'portable.unavailable': 'Export is unavailable in this version or browser.',
      'portable.storage': 'Local data cannot be read right now. Refresh later.',
      'portable.failed': 'Incomplete response. Check your connection and try again.',
      'prefs.backup': 'Backups',
      'prefs.aux': 'Auxiliary model',
      'aux.scope': 'Route assessment or sleep processing to a DSH model. Chat, writing, skill review and outreach drafts keep their existing models.',
      'aux.channel': 'DSH provider',
      'aux.choose': 'Choose a configured provider',
      'aux.missing': 'Provider unavailable. Disable access or refresh and choose another.',
      'aux.empty': 'No DSH providers available.',
      'aux.max': 'Max output tokens',
      'aux.judge': 'Emotion assessment',
      'aux.judgeLimit': 'Daily assessment limit',
      'aux.judgeSend': 'Sends the current text, up to four recent permitted excerpts and mood cues.',
      'aux.sleep': 'Sleep processing',
      'aux.sleepLimit': 'Daily processing limit',
      'aux.sleepSend': 'May send eligible original messages and notes for processing, one chat per batch. Journals, artwork and cold archives are excluded.',
      'aux.limits': 'Existing budgets still apply. Switching provider or model requires fresh consent and keeps today\'s usage.',
      'aux.inactive': 'Model use is off. These permissions take effect when it is enabled.',
      'aux.blocked': 'The feature itself is off. Granting access will not switch it on.',
      'aux.off': 'Turning routing off restores the default model. If the auxiliary service fails, assessment uses local rules and sleep processing waits. No resend to another service.',
      'aux.approve': 'Authorize model use',
      'aux.confirm': 'Authorize {model} on {provider} for the tasks below. Calls may cost money. Effective after saving.',
      'aux.approveSave': 'Authorize and save',
      'aux.save': 'Save routing',
      'aux.failed': 'Save unconfirmed. Check the provider and limits.',
      'aux.saved': 'Routing saved. Check usage under Budget after the first call.',
      'aux.conflict': 'Settings changed elsewhere. Review the latest values.',
      'aux.fetchFailed': 'Could not list models. Enter an ID manually.',
      'aux.meter': 'Auxiliary usage today',
      'aux.routeTitle': 'Background calls by task',
      'aux.usageHint': 'Usage by task on current channels since startup. Switching channels resets the breakdown but keeps today\'s usage.',
      'aux.calls': '{n} calls',
      'aux.coverage': 'Timeouts {timeout} · Cut short {truncated} · Cache unreported {unreported}',
      'aux.cache': 'Cache hit rate {rate}',
      'aux.primary': 'Default model',
      'aux.muse': 'Reflection, writing and review',
      'aux.speak': 'Outreach draft',
      'aux.other': 'Other tasks',
      'aux.invalidId': 'Invalid model ID. Do not enter an address or API key.',
      'aux.range': 'Set daily limits from 1 to 999 and max output from 16 to 32000 tokens.',
      'aux.reset': 'Reload settings',
      'aux.needsTarget': 'Choose a provider and a model before granting access.',
      'aux.noCalls': 'No counted background calls since startup.',
      'aux.unreported': 'Not reported',
      'prefs.diagnostics': 'Activity diagnostics',
      'ops.scope': 'Daily counts for the last seven days. No messages, chat IDs or exact times.',
      'ops.range': 'Period',
      'ops.week': 'Last 7 days',
      'ops.today': 'Today',
      'ops.outside': 'This date is outside the last seven days. Select another date.',
      'ops.refresh': 'Refresh',
      'ops.loading': 'Reading counters…',
      'ops.error': 'Diagnostics unavailable. Try refreshing.',
      'ops.partial': 'Some counts are unavailable. Totals may be incomplete.',
      'ops.clear': 'Clear counters',
      'ops.confirm': 'Clear seven days of counters?',
      'ops.impact': 'Only local diagnostic counters are cleared. Memories, journals, audit records, delivery receipts and budgets are unchanged.',
      'ops.cleared': 'Counters cleared.',
      'ops.clearError': 'Clear not confirmed. Refresh to check.',
      'ops.judge': 'Emotion assessment',
      'ops.judgeHint': 'One result per registered text message.',
      'ops.speak': 'Reaching out',
      'ops.speakHint': 'One result per contact opportunity, counted at the first stop or when the draft finishes.',
      'ops.delivery': 'Delivery stages',
      'ops.deliveryHint': 'One message can reach several stages. Arrival is unknown without a device receipt.',
      'ops.essay': 'Journal retries',
      'ops.essayHint': 'A cut-off entry can retry once if budget remains.',
      'ops.judgeEmpty': 'No registered text messages',
      'ops.speakEmpty': 'No contact opportunities in this period',
      'ops.deliveryEmpty': 'No handoffs or receipts',
      'ops.count': '{n} total',
      'ops.model': 'Model',
      'ops.cached': 'Same-chat cache',
      'ops.supplied': 'Provided assessment',
      'ops.disabled': 'Feature off',
      'ops.archive': 'Archive command handled locally',
      'ops.context': 'Reported speech or local feedback',
      'ops.neutral': 'No emotion reported, used rules',
      'ops.unavailable': 'Model unavailable',
      'ops.budget': 'Budget exhausted or unreadable',
      'ops.timeout': 'Timed out',
      'ops.truncated': 'Output cut short',
      'ops.invalid': 'Invalid response',
      'ops.cancelled': 'Cancelled or expired',
      'ops.failed': 'Request failed',
      'ops.pending': 'Unconfirmed result',
      'ops.drafted': 'Draft ready',
      'ops.busy': 'Other work in progress',
      'ops.work': 'Work mode',
      'ops.asleep': 'Asleep',
      'ops.window': 'Quiet hours or outside contact hours',
      'ops.quiet': 'Do not disturb',
      'ops.cooling': 'Cooldown',
      'ops.offline': 'Chat offline',
      'ops.recipient': 'No eligible chat',
      'ops.bucket': 'Contact allocation exhausted',
      'ops.tooLong': 'Draft over 400 characters',
      'ops.repeated': 'Repeated greeting',
      'ops.submitting': 'Handoff started',
      'ops.output': 'Host composed reply',
      'ops.sent': 'Gateway accepted',
      'ops.delivered': 'Device confirmed',
      'ops.unknown': 'Transmission unknown',
      'ops.retryBudget': 'Retry stopped by budget',
      'prefs.retention': 'Log cleanup',
      'prefs.shares': 'Daily allocation',
      'overview.settingsTitle': 'Preferences',
      'overview.search': 'Search settings',
      'overview.clear': 'Clear search',
      'overview.none': 'No matching settings.',
      'overview.shortcuts': 'Setting groups',
      'type.status.label': '{companion} · Status',
      'type.settings.label': '{companion} · Settings',
      'guide.status.title': '{companion} status',
      'guide.status.description': 'Check in on {companion}’s mood, energy and sleep, open her gallery or give her a pat.',
      'guide.work.title': '{companion} work mode',
      'guide.work.description': 'Fewer work interruptions. Setbacks still have an emotional effect; responses focus on outcomes, and proactive messages pause.',
      'topbar.awake': 'Awake',
      'topbar.asleep': 'Asleep',
      'work.title': 'Work mode',
      'work.hint': 'When work mode is on',
      'work.li1': 'Success and setbacks both have an emotional effect.',
      'work.li2': 'Responses focus on outcomes and proactive messages pause; conversations still work normally.',
      'work.li3': 'It does not force sleep or stop listening.',
      'work.status.title': 'Work status',
      'work.status.placeholder': 'Work mode reduces proactive interruptions while current tasks continue.',
      'work.switch.title': 'Master switch',
      'work.switch.label': 'Work mode',
      'work.switch.hint': 'Keep task results in focus while feelings continue to evolve.',
      'work.switch.on': 'Tasks take priority. You can still chat while proactive messages are paused.',
      'work.switch.off': 'Following the usual rhythm and contact preferences.',

      'head.sub.status': 'Now',
      'head.sub.settings': 'Settings',
      'head.sub.work': 'Work',
      'head.online': 'live',
      'head.loading': 'connecting',
      'head.offline': 'offline',
      'status.loading': 'Reading engine status…',
      'status.unavailable': 'The engine is not loaded, so there is no status to show.',
      'status.face.calm': 'Calm',
      'status.face.dominant': 'Now {dim} ({value})',
      'status.emotion.title': 'Emotions',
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
      'status.loop.title': 'Inner life',
      'status.loop.resting': 'Resting',
      'status.loop.awake': 'Awake',
      'status.loop.urge': 'Urge',
      'status.experience.revision': 'Experience revision',
      'status.experience.title': 'Most recent feeling',
      'status.experience.locale': 'en-US',
      'status.experience.none': 'Nothing recorded yet',
      'status.experience.privateReason': 'A recent feeling was recorded; private chat text is not shown in the status stream.',
      'status.experience.privateExpression': 'Expression tendency is used only in the current conversation.',
      'status.experience.unknownTime': 'No time available',
      'status.loop.nextWake': 'Next wake',
      'profiles.title': 'Profiles',
      'selfSetup.title': 'Meet {name}',
      'selfSetup.edit': 'Edit self profile',
      'selfSetup.hint': 'The profile is optional. Personality, preferences and habits can grow from chats, coding and artwork.',
      'selfSetup.later': 'Edit the name or profile later in Profiles → Self.',
      'selfSetup.name': 'Name',
      'selfSetup.nameHint': 'Leave blank for the default name, Lianxi',
      'selfSetup.nameInvalid': 'Use up to 24 characters without special symbols or instructions.',
      'selfSetup.blankHint.形象': 'Describe the appearance or leave it blank',
      'selfSetup.mediaHint': 'This field is text only. Open Portraits in Now to import an image or video.',
      'selfSetup.blankHint.性格': 'Grows from everyday conversations',
      'selfSetup.blankHint.偏好': 'Grows from activities like coding and drawing',
      'selfSetup.blankHint.习惯': 'Grows from repeated actions',
      'selfSetup.empty': 'Blank',
      'selfSetup.leaveField': 'Clear',
      'selfSetup.restoreField': 'Restore',
      'selfSetup.形象': 'Appearance',
      'selfSetup.性格': 'Personality',
      'selfSetup.偏好': 'Preferences',
      'selfSetup.习惯': 'Habits',
      'selfSetup.skip': 'Skip',
      'selfSetup.customize': 'Customize name or profile',
      'selfSetup.leaveBlank': 'Leave all blank to grow',
      'selfSetup.clearAll': 'Clear all',
      'selfSetup.default': 'Use default profile',
      'selfSetup.restoreAll': 'Use defaults',
      'selfSetup.optional': 'All fields are optional. You choose the appearance. Other fields can grow through interaction.',
      'selfSetup.save': 'Save',
      'selfSetup.invalid': 'Fields may be left blank; filled values must be 1–240 single-line characters.',
      'selfSetup.stale': 'The profile changed elsewhere. Reloading will replace your draft.',
      'profiles.intro': 'Personal details, projects, {name} and event reflections',
      'profiles.user': 'Personal',
      'profiles.project': 'Projects',
      'profiles.self': 'Self',
      'profiles.event': 'Events',
      'profiles.eventHelp': '{name}’s reflections and personal accounts from this chat. Earlier summaries are kept under Local only.',
      'profiles.eventLocal': '{name}’s own reflections. Select a private chat to see its personal accounts.',
      'profiles.eventEmpty': 'No individual events yet.',
      'profiles.searchEvents': 'Search events',
      'profiles.searchEarlier': 'Search summaries',
      'profiles.noEarlier': 'No earlier summaries yet.',
      'profiles.searchHistory': 'Search history',
      'profiles.earlierEntry': 'Earlier summary {n}',
      'profiles.backEvents': 'Back to events',
      'profiles.pageInfo': '{page}/{pages} · {total} total',
      'profiles.eventUnavailable': 'This engine does not support events. Upgrade the plugin and check the engine version.',
      'profiles.eventSubject': 'What happened',
      'profiles.expectation': 'Initial assessment',
      'profiles.outcome': 'Actual outcome',
      'profiles.eventNext': 'Next time',
      'profiles.eventOrigin.lianxi': '{name}',
      'profiles.eventOrigin.user': 'User',
      'profiles.earlier': 'Earlier summaries',
      'profiles.earlierHelp': 'These records are preserved for reference only.',
      'profiles.portrait': 'How {name} sees herself',
      'profiles.selfBlankNote': 'Left blank to grow naturally from real chats, coding and drawing: {fields}',
      'profiles.selfBlankReady': 'Ready to write from real interactions: {fields}',
      'profiles.selfBlankWaiting': 'Still gathering real interactions (never made up): {fields}',
      'profiles.selfBlankAppearance': 'Leave the appearance blank or describe it anytime.',
      'profiles.importPortrait': 'Import image or video',
      'profiles.mediaHint': 'Portraits and status animations leave the profile text unchanged.',
      'profiles.selfGrowth': 'Interactions',
      'profiles.selfTurns': '{n} chat turns',
      'profiles.selfCoding': '{n} coding actions',
      'profiles.selfPainting': '{n} drawings',
      'profiles.selfWrite': 'Write from interactions',
      'profiles.selfWriteWaiting': 'Waiting for interactions',
      'profiles.selfWriteTitle': 'Write {name}’s blank self-profile fields from real interactions?',
      'profiles.selfWriteHelp': 'Organizes only blank fields backed by real chat, coding, drawing or note interactions—never invents details and never sends chat text or user records. Uses 1 daily & reflection call when a chat model is connected (may incur charges), or writes locally offline.',
      'profiles.selfWriteConfirm': 'Write from interactions',
      'profiles.selfNotes': 'Personal settings and notes',
      'profiles.editSelf': 'Edit self profile',
      'profiles.kinds': 'Profile type',
      'profiles.scope': 'Scope',
      'profiles.mine': 'My profile',
      'profiles.others': 'Others',
      'profiles.unassigned': 'Unassigned',
      'profiles.sources': 'Manage sources',
      'profiles.backProfiles': 'Back',
      'profiles.noSources': 'No private chats to organize yet.',
      'profiles.sourceHelp': 'Private chats are profile sources. Keep different people in separate profiles.',
      'profiles.sourceSearch': 'Channel, code or date',
      'profiles.sourceOwner': 'Profile for {source}',
      'profiles.chats': '{n} chats',
      'profiles.noWindow': 'No visible chats',
      'profiles.fixed': 'Fixed',
      'profiles.mixed': 'Guest or mixed',
      'profiles.cannotMerge': 'Kept separate',
      'profiles.newPerson': 'Create separate profile',
      'profiles.assignTitle': 'Confirm profile assignment?',
      'profiles.assign': 'Confirm',
      'profiles.assignHelp': 'Cross-chat use of affected entries will pause. Original messages stay in their source chats.',
      'profiles.unassignedHelp': 'Open Manage sources to assign a private chat before adding entries or enabling citation.',
      'profiles.userHelp': 'One global profile per person. Citation requires approval.',
      'profiles.sourceCount': 'Chat sources · {n}',
      'profiles.projectHelp': 'View all projects here. New entries belong to your profile.',
      'profiles.eventAll': 'Review personal accounts and {name}’s reflections together.',
      'profiles.globalMethods': 'Global skills',
      'profiles.localCite': 'Original chat only',
      'profiles.sharedCite': 'Same person only',
      'profiles.sharedTitle': 'Allow lookup in this person’s private chats?',
      'profiles.sharedHelp': 'The model may receive this entry on an explicit lookup in this person’s private chats. Other people and group chats cannot use it.',
      'profiles.fieldConflict': 'Conflicting values paused citation. Archive the entries you no longer use.',
      'profiles.err.unresolved': 'Several entries conflict. Archive the old entries before confirming the new one.',
      'profiles.private': 'Private chat {code}',
      'profiles.local': 'Local only',
      'profiles.scopeHelp': 'Private chats are separate. Only confirmed entries with citation enabled can be used when requested in the original chat.',
      'profiles.localHelp': 'Saved on this device only. Excluded from replies.',
      'profiles.selfHelp': 'Edit the name, profile or portrait here. Open Events for individual reflections.',
      'profiles.identity': 'Lianxi',
      'profiles.system': 'Identity follows the name',
      'profiles.methods': 'Skills used in this chat',
      'profiles.noMethods': 'No skills enabled for this chat.',
      'profiles.version': 'Version {n}',
      'profiles.close': 'Close profiles',
      'profiles.refresh': 'Refresh',
      'profiles.retry': 'Try again',
      'profiles.active': 'Current',
      'profiles.pending': 'Pending',
      'profiles.history': 'History',
      'profiles.archived': 'Archived',
      'profiles.ignored': 'Skipped',
      'profiles.status': 'Filter by status',
      'profiles.projectName': 'Project name',
      'profiles.projects': 'Filter projects',
      'profiles.all': 'All projects',
      'profiles.field': 'Field',
      'profiles.value': 'Value',
      'profiles.userHint': 'The user’s name, routine, likes or boundaries',
      'profiles.projectHint': 'Goal, agreement, decision or progress',
      'profiles.selfHint': 'Habit, preference or growth milestone',
      'profiles.search': 'Search this profile',
      'profiles.add': 'Add',
      'profiles.edit': 'Edit',
      'profiles.manage': 'Manage',
      'profiles.fold': 'Close actions',
      'profiles.citable': 'Citable',
      'profiles.save': 'Save',
      'profiles.cancel': 'Cancel',
      'profiles.editHelp': 'Edits leave the source intact. Enable citation again after saving.',
      'profiles.draftHelp': 'Unsaved edits are discarded when switching profiles or leaving this page.',
      'profiles.pendingHelp': 'Suggestions are excluded from replies until confirmed.',
      'profiles.historyHelp': 'Archived and skipped entries are excluded from replies.',
      'profiles.source': 'View source',
      'profiles.hide': 'Hide source',
      'profiles.origin.user': 'User’s words',
      'profiles.origin.reflection': '{name}’s reflection',
      'profiles.origin.owner': 'Owner note',
      'profiles.origin.edited': 'Owner revision',
      'profiles.pin': 'Pin',
      'profiles.unpin': 'Unpin',
      'profiles.pinned': 'Pinned',
      'profiles.cite': 'Use when asked',
      'profiles.needsReview': 'Update awaiting confirmation. Citation paused.',
      'profiles.paused': 'The source changed. Check it before allowing citations again.',
      'profiles.citeTitle': 'Allow citation in the original chat?',
      'profiles.citeHelp': 'The chat model may receive this entry only on an explicit profile lookup with per-request context. At most two entries are included. Ordinary conversations exclude them.',
      'profiles.accept': 'Confirm',
      'profiles.ignore': 'Skip',
      'profiles.archive': 'Archive',
      'profiles.restore': 'Restore',
      'profiles.remove': 'Remove',
      'profiles.removeTitle': 'Remove this entry?',
      'profiles.removeHelp': 'This entry cannot be restored from profiles. Its source is retained and will not be suggested again.',
      'profiles.replace': 'Replace',
      'profiles.replaceTitle': 'Replace the current value?',
      'profiles.prior': 'Current value',
      'profiles.next': 'New value',
      'profiles.replaceHelp': 'Confirming moves the previous version to history.',
      'profiles.loading': 'Loading profiles…',
      'profiles.saving': 'Saving…',
      'profiles.saved': 'Profile updated.',
      'profiles.empty': 'No entries yet.',
      'profiles.noPending': 'No suggestions awaiting confirmation.',
      'profiles.noHistory': 'No archived or skipped entries.',
      'profiles.noMatch': 'No matches in this view.',
      'profiles.review': 'Reloaded. Check the latest value before saving again.',
      'profiles.gone': 'The original entry is no longer current. Copy any draft you need before cancelling.',
      'profiles.err.stale': 'Profiles changed. Refresh and review again.',
      'profiles.err.not-found': 'The entry or source is unavailable. Refresh profiles.',
      'profiles.err.invalid-input': 'Check field lengths and required values.',
      'profiles.err.unsafe': 'Content failed safety checks. Remove sensitive information.',
      'profiles.err.unchanged': 'No changes to save.',
      'profiles.err.forbidden': 'Only the panel owner can view profiles.',
      'profiles.err.unsupported': 'Profiles are unavailable in this version.',
      'profiles.err.audit': 'Audit verification failed. Check the records before continuing.',
      'profiles.err.limit': 'The profile limit has been reached.',
      'profiles.err.storage-error': 'Could not confirm the result. Refresh to check.',
      'profiles.err.not-connected': 'No chat model is connected and there are not enough offline growth traits yet.',
      'profiles.err.insufficient-evidence': 'Not enough real interaction yet—chat, code or draw together first rather than making details up.',
      'profiles.err.unavailable': 'Model service is temporarily unavailable. Try again later.',
      'profiles.err.disabled': 'Engine or writing is disabled right now.',
      'profiles.err.busy': 'Self-writing is already in progress.',
      'profiles.err.budget': 'Daily or reflection budget is exhausted.',
      'profiles.err.timeout': 'The model request timed out. Try again later.',
      'profiles.err.bad-response': 'The generated draft failed format or safety checks and was not saved.',
      'profiles.err.cancelled': 'Self-writing was cancelled.',
      'status.memory.title': 'Memories & tasks',
      'status.memory.stats': 'Record counts',
      'status.memory.private': 'Only the panel owner can read memories and tasks.',
      'status.memory.nodes': 'Nodes',
      'status.memory.review': 'Pending review',
      'status.memory.audit': 'Audit records',
      'status.audit.warning': 'Audit chain verification failed{record}. Stop the service and check backups and recent changes.',
      'status.audit.record': ' (first invalid record #{id})',
      'status.tiers.title': 'Memory layers',
      'status.tiers.identity': 'Identity and self',
      'status.tiers.rules': 'Rules',
      'status.tiers.knowledge': 'Knowledge',
      'status.tiers.recent': 'Recent events',
      'status.tiers.archive': 'Archive',
      'status.tiers.help': 'Enter a keyword to search the first four layers. Open the archive separately.',
      'status.affairs.title': 'Recent tasks',
      'status.affairs.open': 'Open',
      'status.affairs.stale': 'Unconfirmed',
      'status.affairs.done': 'Done',
      'status.affairs.cancelled': 'Cancelled',
      'status.affairs.help': 'Unconfirmed tasks stay open. Work records cover individual steps.',
      'vault.archiveHelp': 'This search only covers the archive. Routine recall skips archived memories.',
      'vault.title': 'Find and manage',
      'turnMemory.summary': 'Read {read} · Saved {wrote} · Archived sources {archive}',
      'turnMemory.hint': 'Final references and saved entries only. Previews and intermediate steps are excluded.',
      'turnMemory.read': 'Read',
      'turnMemory.wrote': 'Saved',
      'turnMemory.archive': 'Archive',
      'turnMemory.missing': 'This record was withdrawn or is unavailable.',
      'turnMemory.loading': 'Checking record…',
      'vault.mode.tiers': 'Search active layers',
      'vault.mode.affairs': 'All tasks',
      'vault.hot': 'Active layers',
      'vault.searchPlaceholder': 'Search in {scope}',
      'vault.search': 'Search',
      'vault.reset': 'Clear search',
      'vault.refresh': 'Refresh',
      'vault.sweep': 'Archive due',
      'vault.loading': 'Loading…',
      'vault.empty': 'No entries in this view.',
      'vault.noMatch': 'No matches in this view.',
      'vault.missing': 'This record has changed or is unavailable. Refresh the list.',
      'vault.changed': 'Memories or tasks changed. Refresh to see the latest entries.',
      'vault.expand': 'Expand',
      'vault.collapse': 'Collapse',
      'vault.protect': 'Protect',
      'vault.unprotect': 'Unprotect',
      'vault.protectedBadge': 'Protected',
      'vault.anchorBadge': 'Anchor',
      'vault.withdraw': 'Withdraw',
      'vault.restore': 'Restore',
      'vault.removeArchive': 'Remove',
      'vault.markDone': 'Mark done',
      'vault.markCancelled': 'Cancel',
      'vault.reopen': 'Reopen',
      'vault.workImmutable': 'Single tool record is immutable',
      'vault.prev': 'Prev',
      'vault.next': 'Next',
      'vault.pageInfo': '{start}–{end} of {total}',
      'vault.confirm.sweepTitle': 'Archive all due records?',
      'vault.confirm.sweepBody': 'All eligible records will move to the archive, including records outside the search results.',
      'vault.confirm.withdrawTitle': 'Withdraw this memory?',
      'vault.confirm.withdrawBody': 'It will stop appearing in recall and associations. Existing chat history and backups are unchanged.',
      'vault.confirm.removeArchiveTitle': 'Remove this archived memory?',
      'vault.confirm.removeArchiveBody': 'It will no longer be searchable in archive lookup or this panel.',
      'vault.confirm.ok': 'Confirm',
      'vault.confirm.cancel': 'Cancel',
      'vault.done.protect': 'Protection updated.',
      'vault.done.withdraw': 'Entry withdrawn.',
      'vault.done.restore-archive': 'Restored to active layer.',
      'vault.done.sweep-archive': 'Archived {n} due item(s).',
      'vault.done.affair-state': 'Task status updated.',
      'vault.err.denied': 'Owner access required.',
      'vault.err.unavailable': 'Memory manager is unavailable in this preview or engine version.',
      'vault.err.failed': 'Request failed. Refresh and try again.',
      'vault.origin.user': 'User’s words',
      'vault.origin.self': '{companion}’s words',
      'vault.origin.work': 'Work record',
      'vault.origin.derived': 'Derived record',
      'vault.origin.unknown': 'Unknown',
      'vault.superseded': 'Previous value, corrected',
      'vault.invalid': 'No longer valid',
      'vault.archivedAt': 'Archived {date}',
      'vault.mentionedAt': 'Last mentioned {date}',
      'vault.reason.recent': 'Recent',
      'vault.reason.detailed': 'Detailed (2 periods)',
      'vault.reason.reused': 'Reused (3 periods)',
      'vault.reason.stable': 'Stable',
      'vault.reason.protected': 'Protected',
      'vault.reason.uncertain': 'Possibly open',
      'vault.reason.inactive': 'Due to archive',
      'vault.reason.open': 'Open',
      'vault.reason.stale': 'Unconfirmed',
      'vault.reason.done': 'Done',
      'vault.reason.cancelled': 'Cancelled',
      'vault.reason.disabled': 'Disabled',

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
      'status.clock.sleptFor': 'Asleep for',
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
      'status.loop.desireGeneric': 'Something she wants to do',
      'status.loop.boredom': 'Boredom',
      'status.regions.title': 'Brain regions',
      'status.regions.summary': '{nodes} neurons · {tunnels} tunnels',
      'status.regions.undeveloped': 'Not grown yet',
      'status.regions.innate': 'Innate',
      'status.regions.from': 'Grew next to {from}',
      'status.regions.silent': 'Silent old copies {n}',
      'status.regions.noStore': 'Holds no content, only marks',
      'status.regions.hot': 'Most active',
      'status.regions.hotGeneric': 'Active memory',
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
      'status.voice.title': 'Conversation style',
      'status.voice.turns': 'Messages heard',
      'status.voice.style': 'Patterns observed across conversations',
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
      'status.embed.title': 'Semantic embedding',
      'status.embed.ready': 'Ready · {n} vectors',
      'status.embed.cold': 'Configured, not built yet',
      'status.embed.off': 'Off',
      'status.embed.readyHint': 'She finds memories by meaning, not just literal words. Vectors are keyed by encoding fingerprint and rebuild on demand when switching models.',
      'status.embed.coldHint': 'The active mode has not loaded or been called yet: it initializes on demand on the first semantic recall.',
      'status.embed.cloudHint': 'Cloud mode uses an OpenAI-compatible /embeddings endpoint with no local model RAM; failures fall back to literal search.',
      'status.embed.offHint': 'Literal + keyword search only. Switch back to local 1024-dim or cloud mode in Settings to recall by meaning.',
      'status.embed.mode': 'Active mode',
      'status.embed.mode.local': 'Local model (1024-dim)',
      'status.embed.mode.cloud': 'Cloud API',
      'status.embed.mode.off': 'Off (literal only)',
      'status.embed.dim': 'Vector dimensions',
      'status.embed.local': 'Local channel',
      'status.embed.cloud': 'Cloud channel',
      'status.embed.cloudReady': 'Connected · {n} vectors',
      'status.embed.cloudConfigured': 'Configured · idle',
      'status.embed.cloudUnconfigured': 'Not configured',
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
      'status.relationship.title': 'Relationship overview',
      'status.relationship.note': 'Totals across all conversations. {companion} shares one emotional state. Personal relationships stay within their own chats.',
      'status.relationship.chatDays': 'Chat days',
      'status.relationship.visits': 'Visits',
      'status.relationship.turns': 'Turns',
      'status.psyche.cares': 'Cares about',
      'status.psyche.caresNone': 'Nothing she cares about yet.',
      'status.psyche.careGeneric': 'Something she cares about',
      'status.psyche.good': 'Mostly feels good to her',
      'status.psyche.bad': 'Mostly feels bad to her',
      'status.psyche.mixed': 'Has felt both',
      'status.psyche.habits': 'Habits',
      'status.psyche.habitsNone': 'No habits formed yet.',
      'status.psyche.habitGeneric': 'A common behavior',
      'status.self.title': 'Self',
      'status.self.prompt': 'How she sees herself',
      'status.self.promptPrivate': 'Detailed text is not included in the status stream.',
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
      'status.self.conflictsPrivate': '{n} items; details are not included in the status stream.',
      'status.self.novelty': 'Novelty',

      'settings.loading': 'Reading configuration…',
      'settings.unavailable': 'The engine is not loaded, so there is no configuration to show.',
      'settings.accessLost': 'Access lost. Sign in again and retry.',
      'settings.saved': 'Saved.',
      'settings.features.title': 'Feature switches',
      'settings.features.engine': 'Engine master switch',
      'settings.features.muse': 'Inner loop (self-waking)',
      'settings.features.speak': 'Speak proactively',
      'settings.features.sleep': 'Sleep consolidation',
      'settings.features.feel': 'Feel emotions',
      'settings.features.inject': 'Recall memories in chat',
      'settings.features.sense': 'On-demand self-check',
      'settings.features.sense.hint': 'In a private chat, the model can check mood, energy and sleepiness when asked. Live mood anchor controls automatic cues separately.',
      'settings.features.evolution': 'Self evolution',
      'settings.features.evolution.hint': 'Human approval is required for settings changes. Code never changes automatically. You can separately allow automatic adoption of checked reply rules.',
      'settings.emotion.title': 'Emotion & temperament',
      'settings.emotion.name': 'Companion name',
      'settings.emotion.namePlaceholder': 'Default: Lianxi (1–24 chars)',
      'settings.emotion.perspective': 'Perspective hint',
      'settings.emotion.perspective.hint': 'Add a short cue to listen first or lead with verified facts at work. No extra model call.',
      'settings.emotion.liveMood': 'Live mood anchor',
      'settings.emotion.liveMood.hint': 'Adds a compact mood guide (<=160 chars) to private chat turns when emotions or sleepiness are active. Silent when calm or in work mode.',
      'settings.emotion.expression': 'Expression intensity',
      'settings.emotion.expression.vivid': 'Vivid (expressive, no polite template)',
      'settings.emotion.expression.natural': 'Natural (clear and balanced)',
      'settings.emotion.expression.restrained': 'Restrained (subtle touch)',
      'settings.emotion.sensitivity': 'Sensitivity (0.5–2.0)',
      'settings.emotion.sensitivity.hint': 'Higher values amplify anger, hurt, jealousy, and excitement with longer lingering. Does not apply in work mode.',
      'settings.emotion.parallelJudge': 'Parallel private chat assessment',
      'settings.emotion.parallelJudge.hint': 'With subtext judging enabled, assess up to two unrelated private chats at once. Providers may charge for requests sent before cancellation.',
      'settings.emotion.modelJudge': 'Model subtext judge',
      'settings.emotion.modelJudge.hint': 'Use the chat model to help interpret sarcasm, jealousy and subtext. Up to one assessment per private message. Connection checks are separate.',
      'settings.windows.title': 'Time windows',
      'settings.windows.quiet': 'Quiet hours',
      'settings.windows.speak': 'Proactive contact',
      'settings.windows.start': 'Start',
      'settings.windows.end': 'End',
      'settings.windows.next': 'Ends next day',
      'settings.windows.noQuiet': 'No quiet hours',
      'settings.windows.noSpeak': 'No proactive contact',
      'settings.windows.hint': 'Times use {zone}. An earlier end falls on the next day. Equal times leave the window empty. Work mode and quiet hours take priority.',
      'settings.windows.local': 'the engine’s local time zone',
      'settings.windows.invalid': 'Fill in all four times from 00:00 to 23:59.',
      'settings.windows.save': 'Save hours',
      'settings.windows.cancel': 'Discard edits',
      'settings.windows.saved': 'Hours saved',
      'settings.windows.failed': 'Could not save. Your edits are still here. Try again.',
      'settings.windows.deepTidy': 'Deep tidy hour',
      'settings.windows.timezone': 'Timezone (IANA, blank = system)',
      'settings.windows.timezonePlaceholder': 'e.g. Asia/Shanghai',
      'settings.budget.title': 'Budget',
      'settings.budget.cache.title': 'Input cache hit rate',
      'settings.budget.cache.scope': 'Only reported inputs since the engine started.',
      'settings.budget.cache.dialogue': 'Private chat steps (including tool calls)',
      'settings.budget.cache.background': 'Background model calls',
      'settings.budget.cache.tokens': '{cached} cached / {input} reported input tokens',
      'settings.budget.cache.coverage': '{reported} reported · {unreported} unreported',
      'settings.budget.cache.empty': '0 reported input tokens',
      'settings.budget.cache.unknown': 'Unknown',
      'settings.budget.dailyLimit': 'Daily call limit',
      'settings.budget.ledger': 'Usage and limits today · {day}',
      'settings.budget.shared': 'Assessment, outreach and reflection share the daily budget. Sleep is separate. Auxiliary calls are included.',
      'settings.budget.feel': 'Assessment and context',
      'settings.budget.willpowerLimit': 'Daily willpower limit (0 = never veto)',
      'settings.budget.sleepLimit': 'Sleep separate quota (0 = unlimited)',
      'settings.budget.bucketSharesHint': 'Use 0–1 per share. The total cannot exceed 1.',
      'settings.budget.sum': 'Total {amount} / 1',
      'settings.budget.range': 'Enter a number from 0 to 1 for each share.',
      'settings.budget.over': 'The total exceeds 1. Reduce another share.',
      'settings.budget.conflict': '{label} changed elsewhere to {value}. Review before saving.',
      'settings.budget.limitFailed': 'Save unconfirmed. Last synced value was {value}.',
      'settings.budget.sharesFailed': 'Shares were not saved. Review and try again.',
      'settings.budget.save': 'Save shares',
      'settings.budget.saveLimit': 'Save value',
      'settings.budget.replace': 'Confirm overwrite',
      'settings.budget.draft': 'Unsaved',
      'settings.budget.bucket.muse': 'Inner loop (muse)',
      'settings.budget.bucket.speak': 'Proactive speak (speak)',
      'settings.budget.bucket.sleep': 'Sleep (sleep)',
      'settings.budget.bucket.feel': 'Feelings (feel)',
      'settings.budget.writeGate': 'Write gate',
      'settings.evolution.title': 'Reply settings review',
      'settings.evolution.scope': 'Suggestions affect only the number and length of memory excerpts used in replies. They require human approval and cannot modify saved memories or code.',
      'settings.evolution.current': 'Currently up to {memoryLimit} memories per reply and {excerptChars} characters per excerpt.',
      'settings.evolution.disabled': 'Self evolution is off. Turn it on in Daily. You can still reject suggestions or roll back changes.',
      'settings.evolution.guarded': 'Approval requires both review and the audit chain to be enabled.',
      'settings.evolution.locked': 'New suggestions are currently unavailable.',
      'settings.evolution.pendingKey': 'Review the pending suggestion for this setting before changing or rolling it back.',
      'settings.evolution.limit': 'You can submit up to six suggestions in 24 hours. Try again later.',
      'settings.evolution.notSaved': 'Verification failed. The previous settings remain in place.',
      'settings.evolution.memoryLimit': 'Memory count',
      'settings.evolution.excerptChars': 'Excerpt length',
      'settings.evolution.setting': 'Parameter',
      'settings.evolution.value': 'Value ({min}–{max})',
      'settings.evolution.invalid': 'Enter a whole number within range.',
      'settings.evolution.same': 'Unchanged',
      'settings.evolution.propose': 'Suggest',
      'settings.evolution.approve': 'Approve',
      'settings.evolution.reject': 'Reject',
      'settings.evolution.rollback': 'Roll back',
      'settings.evolution.approveTitle': 'Approve this change?',
      'settings.evolution.rollbackTitle': 'Restore the previous value?',
      'settings.evolution.pending': 'Pending approval',
      'settings.evolution.expiry': 'Suggestions expire after 7 days. Reject an expired suggestion before submitting a new one.',
      'settings.evolution.expired': 'This suggestion has expired. Refresh to review the pending items.',
      'settings.evolution.expiredLabel': 'Expired',
      'settings.evolution.active': 'Available rollbacks',
      'settings.evolution.refresh': 'Refresh',
      'settings.evolution.loading': 'Updating…',
      'settings.evolution.stale': 'These settings have changed. Refresh to review the latest values.',
      'settings.evolution.unavailable': 'This version or demo does not support reply settings review.',
      'settings.evolution.denied': 'You do not have permission to review these settings.',
      'settings.evolution.failed': 'Could not confirm the result. Refresh to check the latest settings.',
      'settings.evolution.proposeDone': 'Suggestion submitted for review.',
      'settings.evolution.approveDone': 'Change approved and applied.',
      'settings.evolution.rejectDone': 'Suggestion rejected.',
      'settings.evolution.rollbackDone': 'Change rolled back.',
      'settings.skills.title': 'Skill evolution',
      'settings.skills.write.new': 'Write my own',
      'settings.skills.write.ai': 'Ask {companion}',
      'settings.skills.olderHost': 'This engine does not support manual or model drafting. Upgrade the panel and check the loaded engine version.',
      'settings.skills.stage': 'Filter by review stage',
      'settings.skills.stage.candidate': 'Candidates',
      'settings.skills.stage.drafts': 'Drafts & tests',
      'settings.skills.stage.adopt': 'Ready to adopt',
      'settings.skills.stage.candidateEmpty': 'No candidates yet. Describe a repeatable procedure or correct the same issue three times in one private chat.',
      'settings.skills.stage.draftsEmpty': 'No drafts yet. Write your own, ask {companion}, or draft from a candidate.',
      'settings.skills.stage.adoptEmpty': 'No skills are ready to adopt. See In use for skills already applied.',
      'settings.skills.write.compose': 'Write a skill',
      'settings.skills.write.generate': 'Generate draft',
      'settings.skills.write.revision': 'Revise method',
      'settings.skills.write.redraft': 'Ask for a rewrite',
      'settings.skills.write.edit': 'Edit draft',
      'settings.skills.write.scope': 'Applies in',
      'settings.skills.write.choose': 'Choose a scope',
      'settings.skills.write.local': 'Save locally without a chat',
      'settings.skills.write.bind': 'Choose where this skill applies when editing.',
      'settings.skills.write.localOnly': 'Local draft',
      'settings.skills.write.title': 'Skill name',
      'settings.skills.write.titleHint': 'For example, after work',
      'settings.skills.write.triggers': 'When to use it',
      'settings.skills.write.triggersHint': 'Off work, done for the day',
      'settings.skills.write.triggersHelp': 'Separate phrases with commas. A match on any phrase makes this method eligible.',
      'settings.skills.write.method': 'Method · Markdown',
      'settings.skills.write.bodyHelp': 'Paragraphs, headings and lists are supported. Keep it concise. Only matching turns receive the method.',
      'settings.skills.write.download': 'Export SKILL.md',
      'settings.skills.write.confirmDownload': 'Download the adopted method only, excluding chat IDs, cases and history. No installation. Other tools do not inherit chat restrictions.',
      'settings.skills.write.old': 'Previous',
      'settings.skills.write.next': 'Draft',
      'settings.skills.write.methodHint': 'Start by asking how the day went and give them space.',
      'settings.skills.write.exceptions': 'When to step aside',
      'settings.skills.write.exceptionsHint': 'Just the itinerary, no questions',
      'settings.skills.write.instruction': 'What should {companion} learn?',
      'settings.skills.write.instructionHint': 'Help me unwind after work. Skip work questions if I only ask about travel.',
      'settings.skills.write.rewrite': 'Changes to make',
      'settings.skills.write.rewriteHint': 'Keep the exceptions and shorten the opening.',
      'settings.skills.write.cases': 'Test cases',
      'settings.skills.write.add': 'Add test case',
      'settings.skills.write.remove': 'Remove case',
      'settings.skills.write.sample': 'Sample message',
      'settings.skills.write.goal': 'Pass criterion',
      'settings.skills.write.yes': 'Apply',
      'settings.skills.write.no': 'Step aside',
      'settings.skills.write.sampleHint': 'For example, I just got off work.',
      'settings.skills.write.goalHint': 'Acknowledge feelings without assigning tasks.',
      'settings.skills.write.caseHelp': 'Add both a positive and a negative test. Give each test 1–4 criteria separated by semicolons. All must pass.',
      'settings.skills.write.save': 'Save draft',
      'settings.skills.write.cancel': 'Cancel',
      'settings.skills.write.editHelp': 'Methods guide replies without granting permissions. Saving uses one skill action.',
      'settings.skills.write.offerHelp': 'Only your form and the selected method go to the configured model. Charges may apply.',
      'settings.skills.write.needsPermission': 'Enable model review in Permissions for drafting or comparison. You can still save a manual draft.',
      'settings.skills.write.notConnected': 'Connect a model in Settings or write your own draft.',
      'settings.skills.write.test': 'Check locally',
      'settings.skills.write.compare': 'Compare replies',
      'settings.skills.write.delegate': 'Let {companion} decide',
      'settings.skills.write.adopt': 'Adopt',
      'settings.skills.write.reuse': 'Use this verified comparison for one skill action without another model request. Any change blocks adoption.',
      'settings.skills.write.verdict': 'Current {prior} → Draft {next}',
      'settings.skills.write.inspect': 'Last passing check',
      'settings.skills.write.offers': 'This version was offered to {n} completed replies',
      'settings.skills.write.adapt': 'Use as a starting point',
      'settings.skills.write.adaptHelp': 'This creates a separate draft. Review its scope and exceptions and compare it before adoption.',
      'settings.skills.write.discard': 'Discard draft',
      'settings.skills.write.withdraw': 'Withdraw',
      'settings.skills.write.restore': 'Restore as draft',
      'settings.skills.write.owner': 'Written by me',
      'settings.skills.write.lianxi': 'By {companion}',
      'settings.skills.write.history': 'Version history',
      'settings.skills.write.draft': 'Draft',
      'settings.skills.write.updated': 'Draft saved. The active version stays in place until adoption.',
      'settings.skills.write.active': 'Active in the chosen scope.',
      'settings.skills.write.inactive': 'Withdrawn. History retained.',
      'settings.skills.write.dropped': 'Draft discarded.',
      'settings.skills.write.copied': 'Restored as a draft. Run checks again.',
      'settings.skills.write.tested': 'Checks completed.',
      'settings.skills.write.matched': 'Pass',
      'settings.skills.write.failed': 'Failed',
      'settings.skills.write.needsTest': 'Check before adopting. Editing invalidates older results.',
      'settings.skills.write.needsModel': 'This draft needs model comparison.',
      'settings.skills.write.conflict': 'A related method or model changed. Recheck the draft.',
      'settings.skills.write.noGain': 'No clear improvement. {companion} did not adopt automatically.',
      'settings.skills.write.bad': 'Some cases failed. Edit and try again.',
      'settings.skills.write.localResult': 'Local matching',
      'settings.skills.write.modelResult': 'Blind comparison',
      'settings.skills.write.score': 'Current {before}/{n} → Draft {after}/{n}',
      'settings.skills.write.diff': 'Compare with current version',
      'settings.skills.write.edition': 'Version {n}',
      'settings.skills.write.selectVersion': 'Pick a version',
      'settings.skills.write.invalid': 'Check the name, phrases, method and cases. Exclude private data, links, commands and tool actions.',
      'settings.skills.write.duplicate': 'This chat already has a skill with that name. Edit it or choose another name.',
      'settings.skills.write.unchanged': 'There are no changes to save.',
      'settings.skills.write.unbound': 'Choose a scope and compare this draft before adopting it.',
      'settings.skills.write.expired': 'The version changed. Your input is preserved. Check the latest version first.',
      'settings.skills.write.modelBudget': 'Insufficient daily or background budget. No further model calls were made.',
      'settings.skills.write.working': 'Working. Leaving or cancelling stops subsequent requests.',
      'settings.skills.write.stop': 'Stop',
      'settings.skills.write.acceptScope': 'Only for the selected chat. Reversible. No files installed.',
      'settings.skills.write.confirmGenerate': 'Send the form, selected method and cases to the configured model. Up to one paid call. Only a draft is saved.',
      'settings.skills.write.confirmCompare': 'Compare both versions on identical cases, then grade anonymously. Up to three paid calls.',
      'settings.skills.write.confirmDelegate': 'Up to three metered model calls and two skill actions. Let {companion} adopt in the chosen scope only if all checks pass and quality improves.',
      'settings.skills.write.confirmDiscard': 'Discard unadopted changes and keep the active version.',
      'settings.skills.write.confirmWithdraw': 'Withdraw this version and its unchanged global skill file. You can restore a draft from history.',
      'settings.skills.write.confirmRestore': 'Restore an older draft without replacing the current version.',
      'settings.skills.write.unsaved': 'Discard unsaved input?',
      'settings.skills.write.clear': 'Discard changes',
      'settings.skills.write.shape': 'Complete all fields. Use up to six phrases of 2–32 characters. Cases must be unique.',
      'settings.skills.write.needBoth': 'Include a positive and a negative case, each with 1–4 criteria.',
      'settings.skills.write.peer': 'Conflicts with another active method',
      'settings.skills.write.actionFailed': 'Could not save. Check the latest state and try again.',
      'settings.skills.auto': 'Let {companion} adopt rules',
      'settings.skills.autoHint': 'Only new suggestions qualify. Turning this off pauses automatically adopted skills and keeps manual ones active.',
      'settings.skills.limit': 'Shared daily limit',
      'settings.skills.cost': 'Collection, drafting, comparison and adoption share this limit. Set it to zero to pause. Viewing, rejecting and withdrawing are free.',
      'settings.skills.usage': 'Used {used} of {limit} today · {left} left',
      'settings.skills.exhausted': 'No actions left. Raise the limit or wait until tomorrow. Progress is saved.',
      'settings.skills.meterError': 'The budget or audit could not be verified. Progress is paused.',
      'settings.skills.applied': 'Active in the original private chat',
      'settings.skills.dormant': 'Not in use',
      'settings.skills.automatic': 'Adopted by {companion}',
      'settings.skills.manual': 'Exported locally by you',
      'settings.skills.exported': 'Exported',
      'settings.skills.autoPending': 'Eligible for automatic review',
      'settings.skills.manualPending': 'Manual review',
      'settings.skills.relearn': 'New eligible corrections in this chat · {n} / 3. {companion} can then draft again and must pass a fresh comparison.',
      'settings.skills.replacedBy': 'Superseded by version {n}',
      'settings.skills.withdrawAuto': 'Stop using the automatically adopted rule and remove its unchanged global file.',
      'settings.skills.confirmFile': 'Export SKILL.md locally without installing or activating it.',
      'settings.skills.rejectHint': 'Rejecting excludes these corrections from adoption.',
      'settings.confirm.skillAutoAdoptEnabled.title': 'Let {companion} draft and adopt rules?',
      'settings.confirm.skillAutoAdoptEnabled.body': 'After verification, {companion} can adopt new rules as DSH user skills. Other projects and agents can see the methods. No scripts or chat transcripts are installed. Pause or withdraw at any time.',
      'settings.skills.raw': 'View SKILL.md source',
      'settings.skills.readable': 'Show formatted draft',
      'settings.skills.pass': 'Pass',
      'settings.skills.miss': 'Fail',
      'settings.skills.global': 'Global',
      'settings.skills.more': 'More actions',
      'settings.skills.quotaShort': 'Today {used} / {limit}',
      'studio.manage': 'Manage',
      'settings.skills.host': '{n} DSH user skills installed. Available on demand in projects and agents with skill support.',
      'settings.skills.hostConflict': '{n} skill files are missing or changed. Check DSH skills. External changes were left intact.',
      'settings.skills.reason.skill-conflict': 'Name conflict or external edit. Nothing was overwritten.',
      'settings.skills.reason.skill-storage': 'Could not write to DSH skills. Adoption did not complete.',
      'settings.skills.appliedGlobal': 'Active globally',
      'settings.skills.activateGlobal': 'Adopt globally',
      'settings.skills.activateGlobalTitle': 'Adopt this global skill?',
      'settings.skills.activateGlobalHint': 'Publish the method and its limits for other projects and agents. Chat records and evidence are excluded.',
      'settings.skills.write.global': 'Global · DSH user',
      'settings.skills.write.share': 'Copy as global draft',
      'settings.skills.write.globalHint': 'Adoption writes a DSH user skill across projects. Keep private details out.',
      'settings.skills.write.globalAccept': 'Install as a DSH user skill with a name, triggers, method and exceptions. Source material and tests are excluded.',
      'settings.skills.write.prepare': 'Draft',
      'settings.skills.write.dismiss': 'Dismiss',
      'settings.skills.write.confirmDismiss': 'Remove this suggestion and suppress it in this chat for 24 hours.',
      'settings.skills.write.dismissed': 'Suggestion dismissed.',
      'settings.skills.write.once': 'One observation',
      'settings.skills.write.review': 'Needs review',
      'settings.skills.write.durable': 'Reusable workflow',
      'settings.skills.write.discovery': 'New suggestion',
      'settings.skills.write.improvement': 'Suggested improvement',
      'settings.skills.write.support': '{windows} turns · {steps} steps · Evidence score {score}/100',
      'settings.skills.write.why': 'Why this was suggested',
      'settings.skills.write.directive': 'Long-term instruction',
      'settings.skills.write.correction': 'Method corrected',
      'settings.skills.write.success': 'Method endorsed',
      'settings.skills.write.recovery': 'Recovered using another approach',
      'settings.skills.write.procedure': 'Repeatable steps',
      'settings.skills.write.sourceMissing': 'The supporting evidence is no longer available. Use has stopped.',
      'settings.skills.scope': 'New skills default to global. Only verified methods are shared. Chat text and evidence stay in their source chat.',
      'settings.skills.disabled': 'Enable self evolution, review and the audit log to proceed. You can still inspect, reject or withdraw items while paused.',
      'settings.skills.refresh': 'Usage and drafts',
      'settings.skills.empty': 'No eligible corrections yet.',
      'settings.skills.concise-reply': 'Shorten replies',
      'settings.skills.answer-first': 'Lead with the answer',
      'settings.skills.count': '{n} verified corrections',
      'settings.skills.candidate': 'Candidate',
      'settings.skills.drafted': 'Ready to test',
      'settings.skills.evaluated': 'Ready for review',
      'settings.skills.approved': 'Approved',
      'settings.skills.rejected': 'Rejected',
      'settings.skills.rolled_back': 'Withdrawn',
      'settings.skills.draft': 'Draft',
      'settings.skills.evaluate': 'Compare offline',
      'settings.skills.approve': 'Export only',
      'settings.skills.reject': 'Reject',
      'settings.skills.rollback': 'Withdraw',
      'settings.skills.approveTitle': 'Export locally only?',
      'settings.skills.rejectTitle': 'Reject this candidate?',
      'settings.skills.rollbackTitle': 'Withdraw this rule?',
      'settings.skills.rollbackHint': 'Stop using the rule and remove its unchanged local export. Remove any separately installed copies yourself.',
      'settings.skills.scores': 'Offline checks · Original {before} · Draft {after}',
      'settings.skills.explain': 'These sample questions check which instructions are selected. No model replies were generated.',
      'settings.skills.failed': 'Could not confirm the result. Refresh and check the evidence, audit log and export folder.',
      'settings.skills.workspace': 'Skill activity',
      'settings.skills.pages': 'Skill record pages',
      'settings.skills.progressPages': 'Learning progress pages',
      'settings.skills.progressPageInfo': 'Page {page}/{pages} · {total} groups',
      'settings.skills.pageInfo': 'Page {page}/{pages} · {total} records',
      'settings.skills.pageEmpty': 'No matching skills on this page.',
      'settings.skills.recentProgress': 'Showing the 80 most recent learning groups.',
      'settings.skills.progress': 'Learning',
      'settings.skills.pending': 'To review',
      'settings.skills.active': 'In use',
      'settings.skills.history': 'History',
      'settings.skills.options': 'Permissions and daily limit',
      'settings.skills.refreshNow': 'Refresh',
      'settings.skills.refreshed': 'Skill records refreshed.',
      'settings.skills.saved': 'Skill updated.',
      'settings.skills.enable': 'Enable {feature}',
      'settings.skills.off': 'Learning paused',
      'settings.skills.offHelp': 'Enable evolution, review and auditing to learn from corrections and recurring workflows.',
      'settings.skills.learning': 'How to guide {companion}',
      'settings.skills.examples': 'Point out a problem in the previous reply in the same private chat. Three verified corrections of the same kind can lead to a candidate. Examples in Chinese follow.',
      'settings.skills.progressEmpty': 'No corrections are being collected.',
      'settings.skills.pendingEmpty': 'No skills currently need your review.',
      'settings.skills.activeEmpty': 'No skills are currently guiding replies.',
      'settings.skills.historyEmpty': 'Exports, paused rules, rejections and withdrawals appear here.',
      'settings.skills.listen-first': 'Listen first',
      'settings.skills.one-step': 'One step at a time',
      'settings.skills.verify-first': 'Verify first',
      'settings.skills.confirm-scope': 'Ask before acting',
      'settings.skills.example.concise-reply': '你的回答太长了',
      'settings.skills.example.answer-first': '你的回答太绕了，先说结论',
      'settings.skills.example.listen-first': '别讲道理了，先听我说完',
      'settings.skills.example.one-step': '一步一步来就好',
      'settings.skills.example.verify-first': '你先核实再告诉我',
      'settings.skills.example.confirm-scope': '以后改之前先问我',
      'settings.skills.progressCount': '{count} / {required} verified',
      'settings.skills.improving': 'Refining an existing skill',
      'settings.skills.waiting': 'Saved. Resumes on the next message in this chat once the prior review is closed and quota is available.',
      'settings.skills.updated': 'Last correction {at}',
      'settings.skills.private': 'Private chat · {scope}',
      'settings.skills.version': 'Version {n}',
      'settings.skills.level': 'Level {n}',
      'settings.skills.previous': 'Previous · Version {n}',
      'settings.skills.latest': 'Latest',
      'settings.skills.method': 'This version',
      'settings.skills.blindTie': 'The score rose, but the blind review did not confirm improvement on the main issue. The current method stays in use.',
      'settings.skills.recurring': 'Repeated feedback added checks for a rephrased request and an exception.',
      'settings.skills.beforeMethod': 'Earlier approach',
      'settings.skills.evidence': 'Correction dates',
      'settings.skills.usageCount': 'Hints provided {applied} · Follow-up corrections {corrected}',
      'settings.skills.reason.unchanged': 'No clear improvement. The previous method is unchanged.',
      'settings.skills.noChoice': 'No new method was selected. The comparison did not run.',
      'settings.skills.reason.unmet': 'The draft still missed some cases. It kept all previous passes.',
      'settings.skills.lost': 'The draft missed a case the original passed.',
      'settings.skills.recheck': 'Recheck related skills',
      'settings.skills.recheckTitle': 'Compare with the latest related rules?',
      'settings.skills.recheckHint': 'Runs local cases again using one skill action and no model requests.',
      'settings.skills.ready': 'Learning has not started. Browse the examples below.',
      'settings.skills.pausedMode': 'Automatic review is paused. Global skills remain available during work mode.',
      'settings.skills.links': 'Related rules',
      'settings.skills.keep': 'Keep',
      'settings.skills.defer': 'Defer',
      'settings.skills.review': 'Review',
      'settings.skills.pause': 'Pause',
      'settings.skills.proposal': 'View draft',
      'settings.skills.input': 'Sample question',
      'settings.skills.before': 'Original instruction',
      'settings.skills.after': 'Revised instruction',
      'settings.skills.noHint': 'No instruction added',
      'settings.skills.activate': 'Adopt in original chat',
      'settings.skills.activateTitle': 'Use this in the original private chat?',
      'settings.skills.activateHint': 'Apply this rule only to replies in its original private chat. No file will be exported.',
      'settings.skills.activeByOwner': 'Enabled by you',
      'settings.skills.exportOnly': 'Not enabled',
      'settings.skills.withdrawRule': 'Stop using this rule and withdraw its associated global skill.',
      'settings.skills.allowModel': 'Allow model review',
      'settings.skills.modelHint': 'Automatic review uses authorized method terms, steps and outcomes. It can cost up to four calls. Manual drafting and comparisons require confirmation.',
      'settings.skills.modelTitle': 'Model review',
      'settings.skills.model.pending': 'Queued',
      'settings.skills.model.running': 'Running',
      'settings.skills.model.passed': 'Passed',
      'settings.skills.model.held': 'On hold',
      'settings.skills.model.wait': 'Review is still pending. Refresh later to check again.',
      'settings.skills.model.scores': 'Original {a} · Draft {b} · {total} items',
      'settings.skills.retry': 'Retry review',
      'settings.skills.retryTitle': 'Request another model review?',
      'settings.skills.retryHint': 'This will resend the authorized redacted excerpts to the connected model. Fees may apply.',
      'settings.skills.reason.not-connected': 'The chat model is disconnected.',
      'settings.skills.reason.busy': 'Another skill review is in progress. Retry later. This attempt did not use your allowance.',
      'settings.skills.reason.budget': 'Review needs 4 available calls in both the daily and muse budgets. Retry when both recover.',
      'settings.skills.reason.incomplete': 'Review material is incomplete.',
      'settings.skills.reason.cancelled': 'Review cancelled.',
      'settings.skills.reason.withdrawn': 'Supporting corrections were withdrawn.',
      'settings.skills.reason.privacy': 'Privacy checks failed.',
      'settings.skills.reason.expired': 'The previous excerpts expired. This draft will not be sent to the model again.',
      'settings.skills.reason.bad-response': 'Model result could not be verified.',
      'settings.skills.reason.regression': 'Checks failed or the draft showed no improvement.',
      'settings.skills.reason.changed': 'Evidence changed. Review again.',
      'settings.skills.reason.unavailable': 'Model review is unavailable.',
      'settings.skills.reason.timeout': 'Review timed out.',
      'settings.skills.reason.unknown': 'Review result needs verification.',
      'settings.skills.reason.paused': 'Skill evolution is paused.',
      'settings.skills.reason.superseded': 'A newer version exists.',
      'settings.skills.reason.related-changed': 'Related rules changed. Review again.',
      'settings.skills.reason.review-required': 'Manual review is required.',
      'settings.skills.reason.limit': 'Daily limit reached.',
      'settings.skills.reason.inactive': 'This rule is currently inactive.',
      'settings.skills.reason.model': 'Awaiting model review.',
      'settings.skills.reason.stale': 'The record changed. Refresh and review again.',
      'settings.skills.reason.integrity': 'Audit or record validation failed. Check the records.',
      'settings.skills.reason.forbidden': 'Only the panel owner can access skills.',
      'settings.skills.reason.unsupported': 'Skill evolution is unavailable in this version.',
      'settings.skills.activateKept': 'Use this in the original private chat. Keep the existing export unchanged.',
      'settings.skills.retryDisabled': 'Retry requires review permission and a connected chat model.',
      'settings.governance.title': 'Permissions & audit',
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
      'settings.secret.stale': 'Settings changed. Review the current target and try again.',
      'settings.secret.mismatch': 'The saved key could not be matched to this address. Check the address and enter the key again.',
      'settings.model.busy': 'An identical request is still in progress. Please wait.',
      'settings.secret.bind': 'Use Save & connect to save this key with the new address.',
      'status.notebook.title': 'Notebook',
      'status.notebook.none': '(nothing written yet)',
      'status.notebook.privateCount': '{n} entries; text is not included in the status stream.',
      'status.notebook.chars': '{n} chars',
      'status.paintings.title': 'Paintings',
      'status.paintings.none': '(nothing painted yet)',
      'status.paintings.privateCount': '{n} images; prompts and file locations are not included in the status stream.',
      'studio.title': 'Notes & art',
      'studio.private': 'Notes, drafts and artwork load only when opened.',
      'studio.preview': 'Preview notes and art',
      'studio.launch': 'Notebook & gallery',
      'studio.peek': 'Preview',
      'studio.recentNote': 'Latest essay',
      'studio.recentArt': 'Latest artwork',
      'studio.startNote': 'No essays yet. Open the notebook to ask {companion} to write one.',
      'studio.startArt': 'No artwork yet. Ask {companion} to paint in a private chat.',
      'studio.notes': 'Notes',
      'studio.draw': 'Studio',
      'studio.gallery': 'Artwork',
      'studio.searchDraft': 'Search drafts',
      'studio.searchFiles': 'Search earlier files',
      'studio.materials': 'Earlier files',
      'studio.materialsInfo': 'Older images and imports are kept separately from the gallery.',
      'studio.oldImport': 'Earlier import',
      'studio.oldDrawing': 'Earlier image',
      'studio.oldRecord': 'Original record',
      'studio.deleteFile': 'Delete this earlier file?',
      'studio.oldDraft': 'Earlier draft',
      'studio.author': '{companion}',
      'studio.byline': 'By {companion}',
      'studio.authorIdea': 'Idea by {companion}',
      'studio.inspiration': 'Inspiration',
      'studio.galleryTitle': 'Artwork by {companion}',
      'studio.drawTitle': '{companion} Studio',
      'studio.drawIntro': 'Ask {companion} to paint in a private chat. With an image service ready she can also paint on her own. Finished pieces go to the gallery. Ask for a draft to save just the idea.',
      'studio.galleryIntro': 'Her finished pieces, painted locally or through an image service.',
      'studio.noDrafts': 'No saved art drafts yet.',
      'studio.noFiles': 'No earlier files.',
      'studio.draftInfo': 'This is {companion}’s original draft. Its text is read-only.',
      'studio.oldDraftInfo': 'This earlier draft is kept for reference.',
      'studio.service': 'Image service',
      'studio.drawingModel': 'Model',
      'studio.serviceAddress': 'Service address',
      'studio.pending': 'Not drawn yet',
      'studio.retryTitle': 'The previous drawing is unconfirmed',
      'studio.retryRisk': 'Check your provider’s results and charges first. Submitting this draft again could incur a second charge.',
      'studio.checked': 'I checked, draw again',
      'studio.read-only': 'This entry is read-only.',
      'studio.already-drawn': 'This drawing is complete. Look for it in the gallery.',
      'studio.not-artist': 'This entry is not one of {companion}’s creations.',
      'studio.draft-changed': 'The draft has changed. Review it again before approving.',
      'studio.close': 'Close',
      'studio.loading': 'Loading…',
      'studio.saving': 'Saving…',
      'studio.refresh': 'Refresh',
      'studio.back': 'Back to list',
      'studio.cancel': 'Cancel',
      'studio.save': 'Save',
      'studio.edit': 'Edit',
      'studio.remove': 'Delete',
      'studio.essayTitle': '{companion}’s journal',
      'studio.essayIntro': 'She chooses a subject and writes in her own voice. Read, star or pin her entries.',
      'studio.compose': 'Ask {companion} to write',
      'studio.composeTitle': 'Ask {companion} to write now?',
      'studio.composeBody': 'The connected model may retry once if the output is cut short. Each request uses the daily and reflection budgets and may incur a charge. Only the creative prompt, time of day and mood are shared. Chats and previous entries stay private.',
      'studio.composeYes': 'Ask her to write',
      'studio.composing': '{companion} is writing…',
      'studio.essayDisabled': 'Turn on the engine and let {companion} write notes and art drafts.',
      'studio.essayRest': 'She is resting or working. Ask her when she is free.',
      'studio.essayModel': 'Connect a chat model in Settings first.',
      'studio.essayBusy': 'She is busy. Try again later.',
      'studio.essayBudget': 'The daily or reflection budget is spent.',
      'studio.essayFailed': 'She could not finish this entry. Nothing was added.',
      'studio.essayUnknown': 'The result is unconfirmed. Refresh before trying again to avoid a duplicate charge.',
      'studio.essayOriginal': 'This original entry by {companion} is read-only.',
      'studio.pin': 'Pin',
      'studio.unpin': 'Unpin',
      'studio.pinned': 'Pinned',
      'studio.star': 'Star',
      'studio.unstar': 'Unstar',
      'studio.starred': 'Starred',
      'studio.onlyStars': 'Starred only',
      'studio.search': 'Search',
      'studio.searchNotes': 'Search titles or text',
      'studio.searchArt': 'Search title or description',
      'studio.empty': 'No matching items.',
      'studio.prevPage': 'Previous',
      'studio.nextPage': 'Next',
      'studio.resetSearch': 'Clear filters',
      'studio.page': 'Page {page} of {pages}',
      'studio.results': '{n} matches',
      'studio.allBooks': 'All books',
      'studio.allKinds': 'All types',
      'studio.filterNotes': 'Filter by type, book or stars',
      'studio.note': 'Note',
      'studio.draft': 'Art draft',
      'studio.sourceOwner': 'Me',
      'studio.sourceLianxi': '{companion}',
      'studio.sourceLegacy': 'Older entry',
      'studio.untitled': 'Untitled',
      'studio.book': 'Book',
      'studio.bookHint': 'Leave blank for the default book',
      'studio.name': 'Title',
      'studio.titleHint': 'Leave blank to use the first line',
      'studio.text': 'Text',
      'studio.bodyHint': 'Capture a moment…',
      'studio.quota': '{n}/{limit} entries · {used}/{max} characters',
      'studio.unsaved': 'Drafts stay in this panel while you switch tabs. Save before leaving.',
      'studio.leaveTitle': 'Unsaved drafts',
      'studio.leaveBody': 'Leaving Now will discard your unsaved note. Stay to keep editing.',
      'studio.leave': 'Discard and leave',
      'studio.stay': 'Keep editing',
      'studio.discard': 'Discard changes',
      'studio.discardTitle': 'Discard unsaved changes?',
      'studio.discardText': 'This unsaved draft will be lost.',
      'studio.saved': 'Saved to your notebook.',
      'studio.removed': 'Deleted.',
      'studio.deleteNote': 'Delete this entry?',
      'studio.deleteArt': 'Delete this artwork?',
      'studio.removeBody': '“{name}” will be removed from this device. This cannot be undone.',
      'studio.export': 'Export text',
      'studio.exportTitle': 'Download this note to your device?',
      'studio.exportBody': 'The file includes the title, notebook and full text. Keep it private.',
      'studio.local': 'Local brush',
      'studio.tooLong': 'This draft exceeds the service limit. Choose a service that supports longer drafts.',
      'studio.size': 'Original size',
      'studio.square': 'Square',
      'studio.portrait': 'Portrait',
      'studio.landscape': 'Landscape',
      'studio.review': 'Draw now',
      'studio.directJob': 'Direct drawing',
      'studio.fallbackArt': '{companion} painted a local version and saved it in the gallery.',
      'studio.fee': 'The draft below will be sent to {target} for one image. Charges may apply.',
      'studio.approvalInfo': 'Draw now sends this draft to the service above. Charges may apply.',
      'studio.disclaimer': 'The provider may still charge after cancellation.',
      'studio.cancelJob': 'Cancel drawing',
      'studio.cancelTitle': 'Cancel this drawing?',
      'studio.check': 'Check status',
      'studio.inspect': 'View artwork',
      'studio.download': 'Save original',
      'studio.expand': 'Enlarge image',
      'studio.missing': 'No local original. External images stay blocked.',
      'studio.ephemeral': 'Available for this session only. Save a copy now.',
      'studio.loadError': 'Could not load the local image.',
      'studio.retry': 'Retry',
      'studio.working': 'Submitting…',
      'studio.latest': 'Last drawing',
      'studio.running': 'Drawing',
      'studio.waiting': 'Drawing… The service can take up to 5 minutes. Do not resubmit.',
      'studio.succeeded': 'Finished. The image is in your artwork.',
      'studio.cancelled': 'Drawing cancelled.',
      'studio.failed': 'The external image service failed.',
      'studio.unknown': 'Status uncertain. Check progress before trying again to avoid duplicate charges.',
      'studio.network': 'Connection interrupted. Please try again.',
      'studio.invalid': 'Check your entry and try again.',
      'studio.conflict': 'This item changed elsewhere. Keep a copy of your edits and reload it.',
      'studio.capacity': 'Storage is full. Free up space in your notebook or artwork.',
      'studio.not-found': 'Item not found. Refresh the list.',
      'studio.forbidden': 'Only the owner can open this.',
      'studio.storage': 'Could not save locally. Check storage space and permissions.',
      'studio.disabled': 'The image service is off. You can still read drafts.',
      'studio.not-configured': 'Set up the image service, model and key in settings.',
      'studio.privacy': 'The draft may contain private details. Nothing was sent. Remove those details before drawing.',
      'studio.busy': 'A drawing is already in progress. Check its status.',
      'studio.image-unavailable': 'The service did not return a usable image.',
      'studio.timeout': 'The image service timed out. Check the result before trying again.',
      'studio.config-changed': 'Drawing settings changed. Check the service and model before drawing again.',
      'studio.error': 'Could not complete the action. Please try again.',
      'status.tools.title': 'Tools',
      'status.tools.image': 'Image service',
      'status.tools.localDrawing': 'Local brushes',
      'status.tools.search': 'Search',
      'status.tools.imageReady': 'Configured',
      'status.tools.imageOff': 'Switched off',
      'status.tools.imageMissing': 'Setup incomplete',
      'status.tools.searchTavily': 'Tavily',
      'status.tools.searchFree': 'Free (Bing / 360)',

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
      'settings.archive.title': 'Memory archive',
      'settings.archive.hint': 'Keep short events and closed tasks for one interval, detailed events for two, and frequently cited events for three. Preferences, open tasks and protected records stay available.',
      'settings.archive.enabled': 'Archive automatically',
      'settings.archive.days': 'Days until archival or review',
      'settings.archive.recall': 'Allow topic searches in the original private chat',
      'settings.archive.example': 'On a host with per-request context, try “翻档案，找一下那次旅行的车票”. Each search returns up to two records.',
      'settings.retention.enabled': 'Periodic cleanup',
      'settings.retention.hint': 'At most once a day; only digested / silenced records; knowledge and self layers are never touched; the audit chain is compacted, not deleted; 0 days = never clean that kind',
      'settings.retention.days': '{kind} (days)',

      'settings.image.title': 'Journal and drawing',
      'image.issue.auth': 'The drawing key was rejected. Check it and save it again.',
      'image.issue.access': 'Drawing access denied. Check the account, region and model permissions.',
      'image.issue.quota': 'Check the image service balance and quota.',
      'image.issue.rate_limit': 'The image service is rate limiting requests. Wait before retrying.',
      'image.issue.policy': 'Content was rejected. Check the service’s content rules.',
      'image.issue.endpoint': 'Check the drawing protocol and endpoint, including its version path.',
      'image.issue.model': 'Check the model ID and its image generation support for this protocol.',
      'image.issue.size': 'Check the image size or choose a model that supports it.',
      'image.issue.invalid_request': 'The request was rejected. Check the protocol, model and image size.',
      'image.issue.network': 'Cannot reach the image service. Check the host network and endpoint.',
      'image.issue.timeout': 'The image service timed out. Check the service history first.',
      'image.issue.upstream': 'Check the image service status and job history.',
      'image.issue.bad_response': 'Unexpected response format. Check the protocol and model.',
      'image.issue.download': 'Download failed. Look for the original at the provider before paying for another request.',
      'image.issue.storage': 'Local save failed. Check disk space and folder permissions. Review charges before resubmitting.',
      'status.tools.imageRegistered': 'Registered',
      'status.tools.imageMissingTool': 'Not registered',
      'status.tools.imageWork': 'Chat calls paused in work mode',
      'settings.image.engine': 'The engine is off. Enable it under Feature switches.',
      'settings.image.off': 'External drawing is off. You can still configure it.',
      'settings.image.work': 'External drawing in chat is paused. Leave work mode before sending a new request.',
      'settings.image.needEndpoint': 'Enter the image service endpoint.',
      'settings.image.needKey': 'Save a separate drawing key. The chat key is not used for artwork.',
      'settings.image.needModel': 'Select or enter an image generation model ID.',
      'settings.image.unregistered': 'DSH did not register lianxi_paint. Check that this host loaded the panel and tool service.',
      'settings.image.registered': 'DSH registered lianxi_paint. The current chat must allow tool calls.',
      'settings.image.configured': 'Drawing settings are present. This host does not report tool registration.',
      'settings.image.localMissing': 'Local drawing is on, but DSH has not registered lianxi_draw.',
      'settings.image.legacy': 'No configuration revision is available. Update the panel and host before changing the drawing connection.',
      'settings.image.unsaved': 'Not saved. Current setting is “{value}”.',
      'settings.image.invalidEndpoint': 'Use an HTTP or HTTPS endpoint without credentials, query parameters or fragments.',
      'settings.image.saveFailed': 'Drawing settings were not confirmed. Reload and verify them.',
      'settings.image.keyFailed': 'Drawing key not confirmed. Check the endpoint and permissions.',
      'settings.image.latest': 'Drawing status',
      'settings.image.help': 'Drawing checklist',
      'settings.image.toolHelp': 'In a DSH private chat, check tool support in the active preset and chat model. lianxi_paint may run inside run_code. Group chats cannot draw.',
      'settings.image.costHelp': 'Check your drawing key and balance with the provider. Listing models does not test drawing. Verify the protocol and supported sizes before entering an ID.',
      'settings.image.resultHelp': 'Test images may cost money. The service has up to 5 minutes. The host or gateway may stop sooner. Check the studio and provider bill before retrying. The local brush can handle some failures when enabled.',
      'settings.image.openaiHelp': 'Use the service base, e.g. https://…/v1, or the full /images/generations URL.',
      'settings.image.dashHelp': 'Wanx uses asynchronous text2image. Leave blank for DashScope or use the regional root, /api/v1 or a full URL ending in /image-synthesis. Avoid the chat endpoint /compatible-mode/v1.',
      'settings.image.dashPlaceholder': 'Blank uses dashscope.aliyuncs.com',
      'settings.image.useV1': 'Models were found only under /v1. Selecting one also saves the /v1 endpoint. Manual entry leaves the address unchanged.',
      'settings.image.listed': 'Found {n} models. Verify image support for the selected model.',
      'settings.image.enabled': 'Enable an external image service',
      'settings.image.hint': 'With a URL, model and key, {companion} can draw in private chats and while idle. Image descriptions go directly to the service without per-image confirmation. Charges may apply.',
      'settings.image.local': 'Let {companion} paint locally',
      'settings.image.localHint': 'She can make art on this device without an external image service. The results appear in her gallery.',
      'settings.image.protocol': 'API protocol',
      'settings.image.creative': 'Let {companion} write notes and art drafts',
      'settings.image.creativeHint': 'She may write down her own thoughts and art ideas in private chats.',
      'settings.image.autoEssay': 'Write journal entries while idle',
      'settings.image.autoEssayHint': 'Uses the connected chat model. Automatic attempts count by day in the configured time zone, even on failure or interruption. Manual writing is separate.',
      'settings.image.essayLimit': 'Automatic entries per day',
      'settings.image.essayBudget': 'Set 0 for unlimited attempts. Each request still uses the daily and reflection budgets. Truncated output can retry once.',
      'settings.confirm.autoEssayEnabled.title': 'Let {companion} use the model to write while idle?',
      'settings.confirm.autoEssayEnabled.body': 'Provider fees may apply. Only time of day and mood are used. Chats, memories and earlier entries stay private. Turning off reflection or note writing pauses this feature.',
      'settings.image.provider': 'Service',
      'settings.image.protocol.openai': 'OpenAI-compatible (sync)',
      'settings.image.protocol.dashscope': 'Alibaba DashScope Wanx (async)',
      'settings.image.endpoint': 'API endpoint',
      'settings.image.endpointPlaceholder': 'https://…/v1',
      'settings.image.model': 'Model',
      'settings.image.catalog': 'Enter a model ID or fetch the service list. Choose a model that supports image generation.',
      'settings.image.noCatalog': 'Save the drawing endpoint and key to fetch models, or enter a model ID manually.',
      'settings.image.listError': 'No usable list returned. You can still enter a model ID manually.',
      'settings.image.key': 'Drawing key',
      'settings.embed.title': 'Semantic embedding (local 1024-dim / cloud)',
      'settings.embed.hint': 'Local and cloud configs coexist independently and switch without restart; mismatched fingerprints rebuild vectors on demand.',
      'settings.embed.mode': 'Active mode',
      'settings.embed.mode.local': 'Local model (default 1024-dim)',
      'settings.embed.mode.cloud': 'Cloud API (/embeddings)',
      'settings.embed.mode.off': 'Off (literal only)',
      'settings.embed.floor': 'Similarity floor (0.2–0.95)',
      'settings.embed.localTitle': 'Local model settings',
      'settings.embed.localModel': 'Local model name (blank = Xenova/bge-large-zh-v1.5)',
      'settings.embed.localHint': 'Defaults to 1024-dim Xenova/bge-large-zh-v1.5; also supports Xenova/bge-base-zh-v1.5 (768-dim) or Xenova/bge-small-zh-v1.5 (512-dim) under dataRoot/models/.',
      'settings.embed.cloudTitle': 'Cloud API settings',
      'settings.embed.cloudEndpoint': 'Cloud API endpoint',
      'settings.embed.cloudModel': 'Cloud embedding model',
      'settings.embed.cloudModelPlaceholder': 'e.g. text-embedding-3-large / bge-m3',
      'settings.embed.cloudDimensions': 'Output dimensions (optional, 64–4096, blank = auto)',
      'settings.embed.key': 'Cloud embedding key',
      'settings.embed.testCall': 'Test cloud embedding',
      'settings.embed.testingCall': 'Testing…',
      'settings.embed.testOk': 'Test passed ({ms}ms · {dim}-dim)',
      'settings.embed.testFail': 'Test failed: check endpoint, model name and key',
      'settings.backup.title': 'Automatic full backup',
      'settings.backup.hint': 'Periodically backs up the full data directory (including SQLite) across rotating slots.',
      'settings.backup.enabled': 'Enable rolling backups',
      'settings.backup.interval': 'Backup interval (hours, 1–168)',
      'settings.backup.slots': 'Slots to keep (1–10)',
      'storage.check': 'Check backups and snapshots',
      'storage.checking': 'Checking…',
      'storage.failed': 'Could not verify storage status. Check again later.',
      'storage.snapshot': 'Minute snapshots since startup',
      'storage.saved': 'Last saved {time}',
      'storage.waiting': 'No snapshots saved since startup.',
      'storage.failures': 'Failures since startup · {n}',
      'storage.backup': 'Full backups',
      'storage.valid': 'Passed initial check · {n} / {slots}',
      'storage.latest': 'Latest passing backup · {time}',
      'storage.empty': 'No full backup found.',
      'storage.broken': 'Failed initial check · {n}',
      'storage.unreadable': 'Unable to check {n} backups. Check read permissions and disk access.',
      'storage.off': 'Scheduled backups are off.',
      'storage.audit': 'Backup skipped after a failed audit.',
      'storage.warning': 'The audit found an issue. Review it before proceeding.',
      'storage.space': 'Disk full or database size limit reached. Check capacity.',
      'storage.access': 'Access denied. Check database and folder permissions.',
      'storage.write': 'Read or write failed. Check storage.',
      'storage.marker': 'Backup saved, but its timestamp could not be recorded.',
      'storage.cleanup': 'Saved. Older files could not be removed. Check free space and permissions.',
      'storage.retry': 'Earliest retry · {time}',
      'storage.unknown': 'This version did not report full status.',
      'storage.scope': 'Times use this device’s time zone. An initial check does not guarantee recovery.',
      'settings.search.title': 'Search',
      'settings.search.hint': 'Without a key it falls back to free web search (Bing / 360), no errors; the key is separate from the main chat',
      'settings.search.provider': 'Service',
      'settings.search.endpoint': 'API endpoint (blank = default)',
      'settings.search.key': 'Search key',
      'settings.model.title': 'Chat model',
      'settings.model.enabled': 'Enable model',
      'settings.model.hint': 'Use a trusted URL for keys and headers. Tests and connections may incur charges.',
      'settings.model.hostHint': 'The host uses its own credentials. Tests and connections may incur charges.',
      'settings.model.directoryLoading': 'Loading host providers…',
      'settings.model.loadingChoices': 'Loading models. You can enter a model ID now.',
      'settings.model.missingChoices': 'No model list was returned. Enter a model ID or fetch the list again.',
      'settings.model.directoryError': 'Could not read host providers.',
      'settings.model.directoryRemoved': 'This host provider was removed. Choose another.',
      'settings.model.directoryRefresh': 'Host providers changed. Fetch the list to see models for this provider.',
      'settings.model.endpoint': 'Custom request URL (API endpoint)',
      'settings.model.endpointPlaceholder': 'https://…/v1 (blank = default)',
      'settings.model.name': 'Model name',
      'settings.model.namePlaceholder': 'Enter a model ID',
      'settings.model.pick': 'Choose model',
      'settings.model.current': 'Current: {model}',
      'settings.model.none': 'No models listed. Enter an ID below.',
      'settings.model.timeout': 'Timeout (ms)',
      'settings.model.maxTokens': 'Output limit (tokens)',
      'settings.model.temperature': 'Temperature (0–2)',
      'settings.model.conn.online': 'Connected',
      'settings.model.conn.offline': 'Offline · Rules only',
      'settings.model.lastError': 'Last connection error · {reason}',
      'settings.model.channel': 'API channel',
      'settings.model.channel.custom': 'Custom API channel',
      'settings.model.channel.hostPrefix': 'Host · ',
      'settings.model.channel.savedPrefix': 'Custom · ',
      'settings.model.channel.name': 'Channel name',
      'settings.model.channel.namePlaceholder': 'e.g. OpenCode Go #2 / Custom Gateway',
      'settings.model.channel.add': 'Save as new',
      'settings.model.channel.remove': 'Delete channel',
      'settings.model.apiKey': 'Main API key',
      'settings.model.apiKeyPlaceholder': 'Paste new key (leave blank to keep saved key)',
      'settings.model.headers': 'Custom headers',
      'settings.model.advanced': 'Advanced',
      'settings.model.headerCount': 'Custom headers · {n}',
      'settings.model.hostHeaderCount': 'Headers · {n} ignored by host',
      'settings.model.headers.add': 'Add header',
      'settings.model.headers.remove': 'Remove header {n}',
      'settings.model.headers.batch': 'Batch paste',
      'settings.model.headers.batchApply': 'Parse & apply',
      'settings.model.headers.batchHint': 'One Header: Value per line, or paste a JSON object',
      'settings.model.headers.keyPlaceholder': 'Header name (e.g. X-Custom-Auth)',
      'settings.model.headers.valPlaceholder': 'Header value',
      'settings.model.headers.empty': 'No extra headers (sends Content-Type and Authorization by default)',
      'settings.model.fetchModels': 'Fetch models',
      'settings.model.fetchingModels': 'Fetching…',
      'settings.model.fetchedCount': 'Fetched {n} models',
      'settings.model.group.fetched': 'From this API',
      'settings.model.group.host': 'Host models',
      'settings.model.testCall': 'Test',
      'settings.model.testingCall': 'Testing…',
      'settings.model.testOk': 'Test passed ({ms}ms) · Reply: "{reply}"',
      'settings.model.testFail': 'Test call failed: {reason}',
      'settings.model.saveConnect': 'Save & connect',
      'settings.model.saveConnectReady': 'Save & enable',
      'settings.model.connecting': 'Connecting…',
      'settings.model.connectedOk': 'Connected and saved ({ms} ms)',
      'settings.model.connectFail': 'Connection failed · {reason}',
      'settings.model.savedFail': 'Settings saved, but connection failed · {reason}',
      'settings.model.fetchFail': 'Could not list models · {reason}',
      'settings.model.keyFail': 'Could not save the key. Check your permissions.',
      'settings.model.error.auth': 'Check your credentials and model access.',
      'settings.model.error.rate_limit': 'Rate limit reached. Try again later.',
      'settings.model.error.budget': 'Check the available credit and usage limits.',
      'settings.model.error.timeout': 'Request timed out. Check the network or increase the timeout.',
      'settings.model.error.aborted': 'Request cancelled.',
      'settings.model.autoPaused': 'Automatic calls paused after authentication failed. Check the channel or key and reconnect.',
      'settings.model.error.notStarted': 'Cancelled before the call started.',
      'settings.model.error.unconfirmed': 'Stopped waiting. The request may already have been sent.',
      'settings.model.error.network': 'Could not reach the service. Check the network and endpoint.',
      'settings.model.error.bad_response': 'Unexpected response format. Check the API protocol.',
      'settings.model.error.unavailable': 'Channel or model unavailable. Refresh the model list.',
      'settings.model.error.invalid_request': 'Check the selected model and advanced parameters.',
      'settings.model.error.missing_credential': 'Credentials missing. Sign in or add a key for this channel.',
      'settings.model.error.missing_model': 'Choose a model or enter its name first.',
      'settings.model.error.empty_response': 'The model returned no usable text.',
      'settings.model.error.truncated': 'The output limit was reached before the reply was complete.',
      'settings.model.error.unknown': 'No recognized error details. Check the channel and model.',
      'settings.field.save': 'Save',
      'settings.confirm.accept': 'I understand',
      'settings.confirm.cancel': 'Cancel',
      'settings.confirm.skillModelReviewEnabled.title': 'Allow skill reviews with the connected model?',
      'settings.confirm.skillModelReviewEnabled.body': 'Send only authorized method terms, action types, outcomes and synthetic tests. Automatic review uses up to four metered calls. Chat transcripts, files and tool arguments are excluded. Turning this off cancels pending reviews.',
      'settings.confirm.selfEvolutionEnabled.title': 'Turn on self evolution?',
      'settings.confirm.selfEvolutionEnabled.body': 'Collect clear corrections and suggest changes. Settings changes require manual approval. No code is modified. Authorized auto-adoption will resume.',
      'settings.confirm.reviewEnabled.title': 'Turn off review & ruling?',
      'settings.confirm.reviewEnabled.body': 'Memory writes stop being checked by a reviewer, so the governance chain weakens. Turn it off?',
      'settings.confirm.auditEnabled.title': 'Turn off the audit chain?',
      'settings.confirm.auditEnabled.body': 'Changes leave no verifiable record, so mistakes cannot be traced back. Turn it off?',
      'tab.status.vitals': 'Vitals',
      'tab.status.brain': 'Brain',
      'tab.status.self': 'Self',
      'tab.status.vault': 'Memory',
      'tab.settings.core': 'Daily',
      'tab.settings.ai': 'Tools',
      'tab.settings.gov': 'Memory',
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
.lx-portrait{
  --face-bg:#050505; --face-off:#141414; --face-dim:#3c3c3c; --face-mid:#8e8e8e; --face-on:#f2f2f2;
  --face-hot:#ff5c8a; --face-warn:#ffc857; --face-ok:#5cffa3;
  --face-sea:#729eff; --face-deep:#465a9a; --face-aqua:#63e5ee;
}
/* 花影与潮汐。布局根据 DSH 给本栏的可用宽度变化，独立于宿主窗口大小。 */
.lx-shell,.lx-page,.lx-main{
  --lx-bg:#f6f5fc;--lx-card:#fff;--lx-surface:var(--lx-card);--lx-ink:#353047;--lx-muted:#736e8b;
  --lx-line:#e8e4f1;--lx-soft:#f1eefb;--lx-accent:#7250bc;--lx-accent-soft:#eee7ff;--lx-accent-hi:#906bd8;
  --lx-rose:#b64c7a;--lx-pink:#fce9f1;--lx-mint:#39796c;--lx-green:#e0f3ed;--lx-blue:#507eca;--lx-sky:#e7f0ff;
  --lx-sun:#be7c42;--lx-cream:#fff0e2;--lx-gold:#eab571;--lx-petal:#ea91af;--lx-aqua:#5dbbaa;--lx-orchid:#d194ce;--lx-leaf:#a292eb;
  --lx-danger:#ba405e;--lx-warn:#ae682d;--lx-shadow:0 5px 22px #51427509,0 1px 3px #44326104;
  --lx-deep-shadow:0 22px 64px #2c193743;--lx-glass:#ffffffc9;--lx-haze:#ffffffa8;--lx-white:#fff;
  --lx-scrim:#21173570;--lx-thumb-shadow:0 1px 4px #4435612e;--lx-mist:#fcecf6;--lx-snow:#f1eeff;
  --lx-sheen:#fff8fc;--lx-photo-ink:#433452;--lx-photo-underlay:#fffaff;--lx-fog:#fffaffca;
  --lx-well:#12111f;--lx-well-line:#302c45;--lx-well-dim:#29253b;--lx-well-mid:#665898;
  --lx-well-hi:#baa5fa;--lx-well-warn:#f9cf93;--lx-well-hot:#ff8bb4;--lx-well-text:#edeaff;
  --lx-serif:"Noto Serif CJK SC","Songti SC","STSong","SimSun",serif;
  --lx-sans:"Inter","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif;
  --lx-gap:16px;--lx-radius:21px;--lx-gutter:clamp(12px,3.1cqi,36px);--lx-padding:clamp(16px,2.5cqi,24px);
  --lx-mood-color:var(--lx-accent);--lx-mood-soft:var(--lx-soft);--lx-mood-glow:var(--lx-snow);
  font:14px/1.65 var(--lx-sans);font-variant-numeric:tabular-nums;color:var(--lx-ink);color-scheme:light;
  text-align:start;box-sizing:border-box;min-width:0;-webkit-font-smoothing:antialiased;
}
.lx-shell[data-night=true],.lx-shell[data-night=true] .lx-page{
  color-scheme:dark;--lx-bg:#191724;--lx-card:#252237;--lx-ink:#f6efff;--lx-muted:#beb6cf;
  --lx-line:#403a54;--lx-soft:#34304c;--lx-accent:#c5affe;--lx-accent-hi:#8360ce;--lx-accent-soft:#3e345b;
  --lx-rose:#ffbadc;--lx-pink:#4d3149;--lx-mint:#92dcc8;--lx-green:#21453d;--lx-blue:#9bbafa;--lx-sky:#293957;
  --lx-sun:#f5c485;--lx-cream:#49362f;--lx-danger:#ff92ab;--lx-warn:#ffbe7e;--lx-glass:#29253be6;
  --lx-haze:#322a49b8;--lx-mist:#342139;--lx-snow:#252441;--lx-sheen:#342638;
  --lx-photo-ink:#fffaff;--lx-photo-underlay:#272038;--lx-fog:#29213ace;--lx-scrim:#0b0818b0;
}
.lx-shell *,.lx-page *{box-sizing:border-box;min-width:0}
.lx-main,.lx-rail{height:100%;overflow:auto;overscroll-behavior:contain}
.lx-rail{width:100%;min-height:0;max-height:100%}
.lx-shell,.lx-page{container-name:lx;container-type:inline-size;min-height:100%}
.lx-shell,.lx-page:not(.lx-shell .lx-page){
  background:radial-gradient(ellipse at 0 0,var(--lx-snow),transparent 52%),radial-gradient(ellipse at 95% 10%,var(--lx-mist),transparent 47%),var(--lx-bg);
}
.lx-shell{padding-bottom:32px}
.lx-main .lx-shell{min-height:100%}
.lx-page{padding:14px 14px 28px;display:flex;flex-direction:column;gap:var(--lx-gap)}
.lx-shell-main{max-width:1280px;padding:0 var(--lx-gutter);margin:0 auto;display:block}
.lx-shell .lx-page{padding:0}
.lx-shell button,.lx-page button{font:inherit;line-height:1.35;cursor:pointer;-webkit-tap-highlight-color:transparent}
.lx-shell button:disabled,.lx-page button:disabled{cursor:default}
.lx-self-shade{position:fixed;inset:0;z-index:45;display:grid;place-items:center;background:var(--lx-scrim)}
.lx-self-setup{box-sizing:border-box;width:min(500px,calc(100vw - 24px));max-width:none;max-height:calc(100dvh - 32px);margin:auto;padding:0;overflow:hidden;color:var(--lx-ink);background:var(--lx-card);border:1px solid var(--lx-line);border-radius:22px;box-shadow:var(--lx-deep-shadow)}
.lx-self-setup::backdrop{background:var(--lx-scrim)}
.lx-self-setup form{display:flex;flex-direction:column;max-height:calc(100dvh - 36px)}
.lx-self-setup header,.lx-self-setup footer{display:flex;align-items:center;gap:12px;flex-shrink:0;padding:16px 20px}
.lx-self-setup header{background:linear-gradient(115deg,var(--lx-accent-soft),var(--lx-sky))}
.lx-self-setup header img{border:2px solid var(--lx-card)}
.lx-self-setup h3{margin:0;font:650 19px/1.4 var(--lx-sans)}
.lx-self-setup p{margin:0;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.lx-shell .lx-self-setup button{min-height:44px;padding:9px 14px;border-radius:13px;border:0;font-size:14px;font-weight:600;background:var(--lx-soft);color:var(--lx-accent);cursor:pointer}
.lx-self-setup button:disabled{opacity:.52}
.lx-shell .lx-self-setup header button{display:grid;place-items:center;background:transparent;color:var(--lx-ink);margin-inline-start:auto;min-width:44px;padding:0}
.lx-self-fields{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:16px 20px;overflow-y:auto;overscroll-behavior:contain;scroll-padding-block:15px}
.lx-self-fields span{display:flex;align-items:center;justify-content:space-between;gap:6px;font-weight:600}
.lx-self-field-head,.lx-self-presets{display:flex;align-items:center;gap:8px;min-height:44px;font-weight:600}
.lx-self-field-head small{margin-inline-end:auto}
.lx-shell .lx-self-fields :is(.lx-self-field-head,.lx-self-presets) button{min-width:44px;font-size:13px;padding:6px 12px}
.lx-self-presets button{flex:1}
.lx-self-setup h3{min-width:0;overflow-wrap:anywhere}
.lx-self-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));padding:4px;gap:3px;background:var(--lx-soft);border-radius:15px}
.lx-shell .lx-self-tabs button{font-size:13px;padding:4px 2px;background:none;border-radius:11px;color:var(--lx-muted);overflow-wrap:anywhere}
.lx-shell .lx-self-tabs button[aria-pressed=true]{background:var(--lx-card);color:var(--lx-accent);box-shadow:var(--lx-shadow)}
.lx-self-fields .lx-self-tabs small{display:block;font-size:11px}
.lx-self-field-item{margin-top:-6px}
.lx-self-field-item textarea{min-height:92px}
.lx-self-setup .lx-self-field-item .lx-sub{margin-top:6px}
@media(max-width:432px){.lx-self-tabs:lang(en){grid-template-columns:repeat(2,minmax(0,1fr))}}
.lx-self-setup header img{flex:none}
.lx-self-fields small,.lx-self-intro p+p{color:var(--lx-muted);font-size:13px;font-weight:400}
.lx-self-fields textarea,.lx-self-fields input[type=text]{display:block;width:100%;min-height:44px;margin-top:5px;font:16px/1.5 var(--lx-sans);border-radius:11px;border:1px solid var(--lx-line);padding:8px 10px;background:var(--lx-bg);color:var(--lx-ink)}
.lx-self-fields textarea{field-sizing:content;resize:vertical;min-height:66px;max-height:12rem}
.lx-self-intro p{font-size:15px}
.lx-self-intro p+p{margin-top:-9px}
.lx-shell .lx-self-intro button:first-of-type{color:var(--lx-white);background:var(--lx-accent)}
.lx-image-models,.lx-image-check{display:grid;gap:9px;grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere}
.lx-image-check{padding:11px 13px;border-radius:12px;background:var(--lx-soft);font-size:14px;line-height:1.55}
.lx-page [data-lianxi-group=image]>.lx-row :is(.lx-select,.lx-text){max-width:32em;flex:1}
@container lx (max-width:440px){
  .lx-page [data-lianxi-group=image]>.lx-row:is([data-lianxi-row=text],[data-lianxi-row=select]){display:grid;grid-template-columns:minmax(0,1fr);gap:6px}
  .lx-page [data-lianxi-group=image]>.lx-row :is(.lx-select,.lx-text){width:100%}
}
.lx-image-check summary{display:flex;align-items:center;gap:6px;color:var(--lx-accent);min-height:44px;cursor:pointer;list-style:none}
.lx-image-check details[open] summary .lx-glyph{transform:rotate(90deg)}
.lx-image-check details p+p{margin-top:6px}
.lx-image-check [data-lianxi-image-issue]{color:var(--lx-danger)}
@media(prefers-reduced-motion:no-preference){
  .lx-image-check summary,.lx-image-check summary .lx-glyph{transition:transform .15s}
  .lx-image-check summary:active{transform:scale(.98)}
  .lx-image-check p{animation:lxStatusReveal .16s ease-out}
}
.lx-image-models .lx-model-picker-row>.lx-select{min-width:0}
.lx-shell .lx-image-models .lx-light-act{min-height:44px;padding-inline:12px;font-size:14px;border-radius:11px}
.lx-image-models .lx-notice,.lx-image-models .lx-sub{margin:0}
.lx-self-fields textarea:focus-visible,.lx-self-setup button:focus-visible{outline:2px solid var(--lx-accent);outline-offset:1px}
.lx-self-setup footer{gap:10px;flex-wrap:wrap;border-top:1px solid var(--lx-line);padding-block:12px}
.lx-self-setup footer p{flex-basis:100%;color:var(--lx-danger)}
.lx-shell .lx-self-setup footer button:last-child{flex:1}
.lx-shell .lx-self-setup footer button[data-lianxi-self-action=save]{background:var(--lx-accent);color:var(--lx-white)}
.lx-shell .lx-self-setup footer button[data-lianxi-self-action=skip]{background:transparent;color:var(--lx-muted)}
@media (max-width:420px){.lx-self-setup header,.lx-self-fields,.lx-self-setup footer{padding-inline:14px}.lx-shell .lx-self-setup footer button{padding-inline:10px}}
@media(prefers-reduced-motion:no-preference){
  .lx-self-setup[open],.lx-self-shade,.lx-self-fields,.lx-self-field-item,.lx-self-setup footer p{animation:lxStatusReveal .18s ease}
  .lx-self-setup button{transition:transform .14s,opacity .14s}
  .lx-self-setup button:active:not(:disabled){transform:scale(.975)}
}
.lx-shell :where(button,select,input,a,summary):focus-visible,.lx-page :where(button,select,input,a,summary):focus-visible{outline:2px solid var(--lx-accent);outline-offset:3px}
.lx-page[data-lianxi-mood=joy]{--lx-mood-color:var(--lx-rose);--lx-mood-soft:var(--lx-pink)}
.lx-page[data-lianxi-mood=warm]{--lx-mood-color:var(--lx-sun);--lx-mood-soft:var(--lx-cream)}
.lx-page[data-lianxi-mood=hot]{--lx-mood-color:var(--lx-danger);--lx-mood-soft:var(--lx-pink)}
.lx-page:is([data-lianxi-mood=sad],[data-lianxi-mood=asleep]){--lx-mood-color:var(--lx-blue);--lx-mood-soft:var(--lx-sky)}
.lx-glyph{display:inline-block;flex:none;vertical-align:middle}
.lx-icon-button,.lx-glass-button,.lx-light-act,.lx-primary,.lx-shell-nav-item,.lx-deck-btn,.lx-mini-btn{
  appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;border:0;color:inherit;background:none;
  transition:color .2s,background .2s,transform .2s,box-shadow .2s;
}
.lx-icon-button,.lx-glass-button{width:36px;height:36px;border-radius:50%;padding:0;flex:none}
.lx-icon-button{background:var(--lx-surface);border:1px solid var(--lx-line);color:var(--lx-muted)}
.lx-icon-button:hover,.lx-glass-button:hover{color:var(--lx-accent);transform:translateY(-2px);box-shadow:var(--lx-shadow)}
.lx-primary,.lx-light-act{min-height:41px;padding:10px 17px;border-radius:15px}
.lx-light-act{color:var(--lx-accent);background:var(--lx-accent-soft)}
.lx-primary{background:var(--lx-accent-hi);color:var(--lx-white)}
.lx-light-act:hover,.lx-primary:hover{box-shadow:var(--lx-shadow);transform:translateY(-1px)}
.lx-shell-top,.lx-page-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.lx-shell-top{display:grid;grid-template-columns:1fr auto 1fr;max-width:1280px;padding:23px var(--lx-gutter) 22px;margin:0 auto;position:relative;z-index:2}
.lx-shell .lx-page-head{display:none}
.lx-signature{display:inline-flex;align-items:center;gap:10px;line-height:1;color:var(--lx-accent);min-width:0}
.lx-signature>div{min-width:0}
.lx-signature h1{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:700 24px/1.05 var(--lx-serif);letter-spacing:.14em;color:var(--lx-ink);margin:0}
.lx-signature small{display:block;font:600 9px/1.2 var(--lx-sans);margin-top:5px;color:var(--lx-accent);letter-spacing:.3em}
.lx-signature img{box-shadow:0 0 0 2px var(--lx-card),0 0 0 3px var(--lx-line)}
.lx-motif-c{fill:var(--lx-gold)}
.lx-shell-nav{display:flex;gap:5px;border-radius:30px;padding:5px;background:var(--lx-haze);border:1px solid var(--lx-card);box-shadow:var(--lx-shadow)}
.lx-page .lx-open-skills{min-height:44px;margin-top:8px;transition:transform .15s}
.lx-page .lx-open-skills:active{transform:scale(.97)}
.lx-shell .lx-shell-nav-item{transition:transform .15s,opacity .15s;min-height:44px;border-radius:24px;padding:7px 15px;font-size:14px;font-weight:550;color:var(--lx-muted)}
.lx-shell .lx-shell-nav-item:active{transform:scale(.97)}
.lx-shell-nav-item:hover,.lx-deck-btn:hover{color:var(--lx-accent);background:var(--lx-soft)}
.lx-shell .lx-shell-extra .lx-icon-button{width:44px;height:44px}
.lx-shell .lx-shell-extra .lx-icon-button,.lx-shell .lx-deck-btn,.lx-portrait .lx-mini-btn{transition:transform .15s,opacity .15s}
.lx-shell .lx-shell-extra .lx-icon-button:active,.lx-shell .lx-deck-btn:active{transform:scale(.96)}
.lx-shell .lx-shell-nav-item[aria-current=page]{background:linear-gradient(115deg,var(--lx-accent-hi),var(--lx-leaf));color:var(--lx-white);box-shadow:0 3px 9px color-mix(in srgb,var(--lx-accent-hi) 22%, transparent)}
.lx-shell-extra{justify-self:end;display:flex;align-items:center;gap:18px}
.lx-conn{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--lx-muted)}
.lx-conn:before,.lx-dot{content:"";display:inline-block;width:7px;height:7px;background:var(--lx-gold);border-radius:50%}
.lx-conn[data-lianxi-conn=online]:before{background:var(--lx-mint);box-shadow:0 0 0 4px var(--lx-green)}
.lx-conn[data-lianxi-conn=offline]:before{background:var(--lx-danger)}
.lx-conn[data-lianxi-conn=loading]:before{animation:lxPulse 1.8s ease infinite}
.lx-topbar{display:flex;gap:10px 16px;justify-content:center;flex-wrap:wrap;color:var(--lx-muted);font-size:12px}
.lx-topbar>span{display:inline-flex;align-items:center;gap:6px}
.lx-topbar b{color:var(--lx-ink);font-weight:600}
.lx-topbar .lx-glyph{color:var(--lx-accent)}
.lx-story,.lx-detail,.lx-deck-pane{display:flex;flex-direction:column;min-width:0;gap:var(--lx-gap)}
.lx-dashboard{display:grid;gap:var(--lx-gap);grid-template-columns:minmax(0,1fr);align-items:start}
.lx-dashboard>*{min-width:0}
.lx-deck-pane[hidden]{display:none}
.lx-deck-pane{animation:lxFadeIn .32s ease both}
.lx-blossom{display:block;width:18px;height:18px;color:var(--lx-orchid);flex:none}
.lx-portrait,.lx-section,.lx-experience-summary,.lx-rings,.lx-work-cover{
  position:relative;background:var(--lx-surface);border:1px solid var(--lx-line);
  border-radius:var(--lx-radius);min-width:0;box-shadow:var(--lx-shadow);
}
.lx-portrait{container:lxFace / inline-size;overflow:hidden;isolation:isolate;border-radius:26px;border-color:var(--lx-card)}
.lx-portrait-frame{position:relative;isolation:isolate;aspect-ratio:1/.92;overflow:hidden;background:var(--lx-soft)}
.lx-live-art,.lx-portrait-img{display:block;border:0;position:absolute;inset:0;width:100%;height:100%;padding:0}
.lx-live-art{background:transparent}
/* 首帧和视频始终共用同一取景，移动端也无需等待解码才能确定画幅。 */
.lx-live-art{display:block;isolation:isolate;overflow:hidden;touch-action:manipulation}
.lx-scenes,.lx-picture-layer,.lx-portrait-breath,.lx-garden-light,.lx-petals,.lx-starlight{display:block;position:absolute;pointer-events:none}
.lx-scenes,.lx-garden-light,.lx-petals,.lx-starlight{inset:0;overflow:hidden}
.lx-picture-layer{--lx-crop:0%;top:var(--lx-crop);left:0;width:100%;aspect-ratio:2/3;transform:translateY(calc(-1 * var(--lx-crop)))}
/* 两张全身像都能触摸尾鳍。保留头顶与尾叶，底部渐变避开触点。 */
.lx-portrait:is([data-art="01"],[data-art="10"])[data-pixel=false] .lx-portrait-frame{aspect-ratio:2/3}
.lx-portrait:is([data-art="01"],[data-art="10"])[data-pixel=false] .lx-portrait-frame:after{background:linear-gradient(0deg,var(--lx-photo-underlay),transparent 17%)}
.lx-picture-layer:not([data-pic="03"]):not([data-pic="10"]){aspect-ratio:9/16}
.lx-picture-layer[data-pic="01"]{width:auto;height:100%;left:50%;transform:translateX(-50%)}
.lx-portrait[data-art="10"][data-pixel=false] .lx-portrait-frame{aspect-ratio:auto;padding-top:calc(83.3333% + 132px)}
.lx-picture-layer[data-pic="10"]{aspect-ratio:6/5;top:60px;transform:none}
.lx-picture-layer[data-pic="08"]{--lx-crop:41%}
.lx-picture-layer[data-pic="09"]{--lx-crop:55%}
.lx-picture-layer[data-loaded=false]{opacity:0}
.lx-portrait-breath,.lx-actor,.lx-actor canvas,.lx-actor video{position:absolute;display:block;inset:0;width:100%;height:100%;pointer-events:none}
.lx-actor video{object-fit:contain;opacity:0}
.lx-actor[data-renderer=video] video{opacity:1}
.lx-portrait-breath:has(.lx-actor[data-renderer=video]) .lx-portrait-img{visibility:hidden}
.lx-actor:not([data-renderer]){visibility:hidden}
.lx-portrait-img{object-fit:cover;-webkit-user-drag:none;user-select:none}
:is(.lx-work-art,.lx-preferences-intro-mark):disabled .lx-portrait-breath{animation:none}
.lx-petals{container-type:size}
.lx-portrait .lx-live-art,.lx-gallery .lx-scene-full{touch-action:pan-y pinch-zoom;user-select:none;-webkit-tap-highlight-color:transparent}
.lx-portrait .lx-live-art{cursor:grab}
.lx-portrait .lx-live-art:active{cursor:grabbing}
.lx-portrait .lx-live-art:disabled{cursor:default}
.lx-face-hud .lx-encore{display:inline-flex;align-items:center;gap:6px;border-radius:18px;pointer-events:auto;min-height:44px;margin-inline-start:auto;background:var(--lx-glass);color:var(--lx-accent);font:600 12px/1 var(--lx-sans);padding:7px 12px;border:1px solid var(--lx-haze);box-shadow:var(--lx-shadow);backdrop-filter:blur(12px)}
.lx-encore:hover,.lx-encore:focus-visible{color:var(--lx-ink);background:var(--lx-card)}
.lx-portrait .lx-touch-glow{left:auto;right:5%;top:auto;bottom:22%;transform:none;animation:lxFeedback 1.75s ease both;display:flex;align-items:center;gap:6px;box-shadow:var(--lx-shadow);padding:7px 12px;min-height:30px;font:600 12px var(--lx-sans);border-radius:18px;pointer-events:none}
@keyframes lxFeedback{0%{opacity:0;transform:translateY(5px)}14%,79%{opacity:1;transform:none}100%{opacity:0;transform:translateY(-12px)}}

.lx-garden-light{background:radial-gradient(ellipse at 85% 17%,var(--lx-glass),transparent 39%);animation:lxSunlight 7.8s ease-in-out infinite}
.lx-petals i{position:absolute;display:block;width:2.7%;aspect-ratio:1.65;left:6%;top:-6%;border-radius:92% 5% 80% 20%;background:linear-gradient(48deg,var(--lx-white),var(--lx-petal));opacity:0;animation:lxDrift 10.4s linear -7s infinite}
.lx-petals i:nth-child(2){left:22%;width:3.4%;animation-delay:-3.2s;animation-duration:13.1s}
.lx-petals i:nth-child(3){left:67%;width:1.8%;animation-delay:-1.1s;animation-duration:9.8s}
.lx-petals i:nth-child(4){left:73%;width:4.4%;filter:blur(1px);animation-delay:-6.1s;animation-duration:12s}
.lx-petals i:nth-child(5){left:88%;width:2.1%;animation-delay:-3.9s;animation-duration:8.3s}
.lx-starlight i{position:absolute;left:19%;top:53%;width:3.5%;aspect-ratio:1;background:var(--lx-white);clip-path:polygon(50% 0,60% 38%,98% 50%,60% 60%,50% 100%,40% 60%,2% 50%,40% 40%);animation:lxTwinkle 3.8s ease-in-out infinite}
.lx-starlight i:nth-child(2){left:80%;top:35%;width:2.65%;animation-delay:-1.7s}
.lx-starlight i:nth-child(3){left:71%;top:73%;width:4.3%;animation-delay:-.8s}
.lx-starlight i:nth-child(4){left:8%;top:32%;width:2.3%;animation-delay:-2.9s}
.lx-portrait[data-activity=asleep] .lx-garden-light{background:linear-gradient(135deg,var(--lx-well-mid),var(--lx-well));opacity:.24;animation:none}
.lx-portrait[data-activity=asleep] .lx-petals,.lx-portrait[data-activity=working] .lx-petals{display:none}
.lx-portrait[data-activity=asleep] .lx-starlight i{animation-duration:5.4s}
.lx-live-symbol{position:relative;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:var(--lx-accent)}
.lx-live-symbol:before{content:"";position:absolute;inset:2px;border-radius:50%;background:currentColor;opacity:.12;animation:lxBreathLight 3.2s ease-in-out infinite}
.lx-live-time .lx-glyph{color:inherit;animation:lxMoon 4.6s ease-in-out infinite}
.lx-live-time [role=status]{display:inline-flex;align-items:center;min-height:18px}
.lx-live-time .lx-live-label{display:inline-block;animation:lxStatusReveal .35s ease-out both}
.lx-live-time .lx-live-separator{width:3px;height:3px;border-radius:50%;background:var(--lx-muted)}
.lx-live-time[data-lianxi-activity=awake] .lx-live-symbol{color:var(--lx-sun)}
.lx-live-time[data-lianxi-activity=awake] .lx-glyph{animation:lxSpin 14s linear infinite}
.lx-live-time[data-lianxi-activity=asleep] .lx-live-symbol{color:var(--lx-blue)}
.lx-live-time[data-lianxi-activity=eager] .lx-glyph{animation:lxTwinkle 2s ease-in-out infinite}
.lx-live-time:is([data-lianxi-activity=offline],[data-lianxi-activity=paused]) .lx-live-symbol{color:var(--lx-muted)}
.lx-live-time:is([data-lianxi-activity=offline],[data-lianxi-activity=paused]) .lx-live-symbol:before{display:none}
.lx-listening-bars{display:flex;align-items:center;gap:2px;height:16px}
.lx-listening-bars i{display:block;background:currentColor;border-radius:3px;width:2px;height:6px;animation:lxHear .72s ease-in-out infinite alternate}
.lx-listening-bars i:nth-child(2){height:9px;animation-delay:-.3s}
.lx-listening-bars i:nth-child(3){height:14px;animation-delay:-.7s}
.lx-listening-bars i:nth-child(4){height:11px;animation-delay:-.42s}
.lx-listening-bars i:nth-child(5){height:7px;animation-delay:-.09s}
.lx-portrait:is([data-activity=offline],[data-activity=paused]) *{animation-play-state:paused}
.lx-portrait[data-motion=still] *,.lx-portrait[data-motion=still] *:before{animation:none!important;transition:none!important}
.lx-portrait[data-motion=still] .lx-petals,.lx-portrait[data-motion=still] .lx-starlight{display:none}
.lx-portrait[data-motion=still] .lx-garden-light{opacity:.1}
.lx-portrait[data-motion=still] .lx-touch-glow{animation:none}
.lx-portrait .lx-glass-button,.lx-gallery .lx-icon-button{width:44px;height:44px}
.lx-portrait .lx-encore,.lx-gallery .lx-motion{position:relative}
.lx-portrait .lx-encore:after,.lx-gallery .lx-motion:after{
  content:"";position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);min-width:44px;min-height:44px;width:100%;height:100%;
}
.lx-gallery .lx-motion{padding:6px 8px;border-radius:10px;background:var(--lx-soft);color:var(--lx-accent);font-size:12px;border:0}
.lx-gallery .lx-motion[aria-pressed=false]{color:var(--lx-muted);background:transparent;box-shadow:inset 0 0 0 1px var(--lx-line)}
.lx-page .lx-meter[data-lianxi-bipolar]{grid-template-columns:max-content minmax(30px,1fr) minmax(4.5em,max-content)}
.lx-page .lx-meter[data-lianxi-bipolar] .lx-bar-value{overflow-wrap:anywhere;max-width:8em}
@keyframes lxSunlight{0%,100%{opacity:.05}50%{opacity:.38}}
@keyframes lxDrift{
  0%{opacity:0;transform:translate(0,0) rotate(5deg) rotateX(0)}
  9%{opacity:.72}
  28%{transform:translate(-245%,27cqh) rotate(121deg) rotateX(54deg)}
  52%{transform:translate(140%,49cqh) rotate(203deg) rotateX(148deg)}
  74%{opacity:.8;transform:translate(-130%,73cqh) rotate(312deg) rotateX(68deg)}
  100%{opacity:0;transform:translate(175%,100cqh) rotate(403deg) rotateX(226deg)}
}
@keyframes lxTwinkle{0%,100%{opacity:.1;transform:scale(.38) rotate(0)}47%{opacity:.98;transform:scale(1.15) rotate(42deg)}}
@keyframes lxBreathLight{0%,100%{opacity:.06;transform:scale(.9)}45%{opacity:.23;transform:scale(1.64)}}
@keyframes lxStatusReveal{from{opacity:.7;transform:translateY(2px)}to{opacity:1;transform:none}}
@keyframes lxHear{from{transform:scaleY(.38)}to{transform:scaleY(1.06)}}
@keyframes lxMoon{0%,100%{transform:translateY(1px) rotate(-8deg)}50%{transform:translateY(-1px) rotate(9deg)}}
@media(prefers-reduced-motion:reduce){
  .lx-starlight,.lx-petals{display:none}
  .lx-portrait .lx-garden-light{opacity:.08}
}

.lx-portrait-frame:after{position:absolute;inset:0;pointer-events:none;content:"";background:linear-gradient(0deg,var(--lx-photo-underlay) 0%,var(--lx-fog) 9%,transparent 36%)}
.lx-glass-top{position:absolute;top:15px;left:15px;right:15px;display:flex;align-items:center;justify-content:space-between;pointer-events:none;gap:7px;z-index:2}
.lx-tools{display:flex;gap:8px;pointer-events:auto}
.lx-glass-button,.lx-live-time{background:var(--lx-glass);color:var(--lx-ink);backdrop-filter:blur(12px);border:1px solid var(--lx-haze);box-shadow:var(--lx-shadow)}
.lx-live-time{font:550 12px/1.2 var(--lx-sans);display:inline-flex;align-items:center;gap:7px;padding:8px 11px;border-radius:32px}

.lx-face-hud{display:flex;flex-wrap:wrap;position:absolute;z-index:1;pointer-events:none;align-items:center;gap:9px;bottom:0;left:0;right:0;padding:18px 22px 15px}
.lx-feeling{display:inline-flex;gap:9px;align-items:center}
.lx-face-caption{font:700 clamp(22px,3cqi,28px)/1.45 var(--lx-serif);color:var(--lx-photo-ink);letter-spacing:.04em}
.lx-face-mood-pill{display:inline-flex;flex:0 0 auto;align-items:center;gap:6px;color:var(--lx-mood-color);background:var(--lx-mood-soft);border:1px solid var(--lx-haze);border-radius:20px;font-size:12px;padding:3px 10px;max-width:100%;overflow-wrap:anywhere}
.lx-face-actions{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));padding:15px 10px 17px;align-items:stretch;gap:4px}
.lx-face-actions .lx-mini-btn{flex-direction:column;gap:7px;padding:2px 0;color:var(--lx-ink);font-size:13px;white-space:nowrap;border-radius:14px}
.lx-mini-btn i{display:grid;place-items:center;flex:none;width:41px;height:41px;border-radius:15px;background:var(--lx-soft);color:var(--lx-accent);transition:transform .2s ease}
.lx-mini-btn:nth-child(2) i{background:var(--lx-pink);color:var(--lx-rose)}
.lx-mini-btn:nth-child(3) i{background:var(--lx-cream);color:var(--lx-sun)}
.lx-mini-btn:nth-child(4) i{background:var(--lx-sky);color:var(--lx-blue)}
.lx-mini-btn:hover:not(:disabled) i{transform:translateY(-3px) rotate(-5deg)}
.lx-mini-btn:active:not(:disabled) i{transform:scale(.9)}
.lx-mini-btn:disabled{opacity:.48}
.lx-touch-hint,.lx-touch-glow{position:absolute;z-index:2;left:50%;top:62%;transform:translate(-50%,-50%);pointer-events:none}
.lx-touch-glow{padding:13px;border-radius:50%;background:var(--lx-glass);color:var(--lx-rose);animation:lxFloat 1.2s ease both;display:grid;place-items:center}
.lx-touch-hint:not(:empty){font-size:13px;box-shadow:var(--lx-shadow);text-align:center;background:var(--lx-glass);border-radius:14px;width:max-content;max-width:88%;padding:9px 15px;backdrop-filter:blur(12px)}
.lx-portrait[data-pixel=true] .lx-portrait-frame{background:var(--face-bg)}
.lx-portrait[data-pixel=true] .lx-portrait-frame:after{background:linear-gradient(0deg,var(--lx-well),transparent 22%)}
.lx-portrait[data-pixel=true] .lx-face-caption{color:var(--lx-well-text)}
.lx-face-canvas{width:100%;height:100%;object-fit:contain;image-rendering:pixelated;display:block;cursor:pointer}
.lx-face-canvas[aria-disabled=true]{cursor:default}
.lx-pixel-face{position:absolute;inset:0 0 20px}
.lx-wave-canvas{width:30%;height:18px;position:absolute;bottom:4px;right:15px;pointer-events:none}
@keyframes lxPulse{0%,100%{opacity:1}50%{opacity:.46}}
@keyframes lxSpin{to{transform:rotate(360deg)}}
@keyframes lxAppear{from{opacity:.3}to{opacity:1}}
@keyframes lxFadeIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@keyframes lxFloat{0%{opacity:0;transform:translate(-50%,0) scale(.65)}18%,54%{opacity:1}100%{opacity:0;transform:translate(-50%,-132%) scale(1.1)}}

.lx-matrix-box{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:8px;background:var(--lx-well);border:1px solid var(--lx-well-line);color:var(--lx-well-text)}
.lx-matrix-head{display:flex;align-items:center;justify-content:space-between;font-family:ui-monospace,Consolas,monospace;font-size:10px;letter-spacing:.8px;color:var(--lx-well-mid)}
.lx-matrix-head b{color:var(--lx-well-text);font-weight:600}
.lx-matrix-grid{display:grid;grid-template-columns:repeat(24,minmax(0,1fr));gap:2px;padding:4px 0}
.lx-matrix-cell{aspect-ratio:1;border-radius:1px;background:var(--lx-well-dim);transition:background .35s ease,transform .2s ease}
.lx-matrix-cell[data-lv="1"]{background:var(--lx-well-mid)}
.lx-matrix-cell[data-lv="2"]{background:var(--lx-well-hi);box-shadow:0 0 4px var(--lx-well-hi)}
.lx-matrix-cell[data-lv="3"]{background:var(--lx-well-warn);box-shadow:0 0 5px var(--lx-well-warn);animation:lxPulse 1.6s infinite}
.lx-matrix-cell[data-lv="4"]{background:var(--lx-well-hot);box-shadow:0 0 6px var(--lx-well-hot);animation:lxPulse 1.1s infinite}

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

/* 单向和双向量表 */
.lx-bars{display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none}
.lx-bar-row{display:grid;grid-template-columns:72px 1fr 42px;align-items:center;gap:8px}
.lx-bar-label{font-size:11.5px;color:var(--lx-ink);font-weight:500;overflow-wrap:anywhere}
.lx-bar-track{position:relative;display:block;height:6px;border-radius:1px;background:var(--lx-soft);overflow:hidden}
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
.lx-bipolar-fill{position:absolute;top:0;bottom:0;background:var(--lx-mood-color);transition:width .4s,left .4s}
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
.lx-notice[data-lianxi-audit-warning]{overflow-wrap:anywhere}
@media(prefers-reduced-motion:no-preference){.lx-notice[data-lianxi-audit-warning]{animation:lxStatusReveal .16s ease}}
.lx-notice-detail{margin:0;color:var(--lx-muted);font-size:10.5px;line-height:1.7;overflow-wrap:anywhere}
.lx-turn-memory{max-width:100%;min-width:0;color:var(--dsw-alias-label-secondary,currentColor);font:inherit;font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.lx-turn-memory button{display:flex;align-items:center;gap:7px;max-width:100%;min-height:32px;padding:4px 8px;border:0;background:transparent;border-radius:9px;color:inherit;font:inherit;text-align:start;cursor:pointer}
.lx-turn-memory button:is(:hover,[aria-expanded=true]){background:var(--dsw-alias-interactive-bg-hover,color-mix(in srgb,currentColor 8%,transparent))}
.lx-turn-memory button:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.lx-turn-memory button svg{flex:none}
.lx-turn-list{display:grid;gap:4px;padding:8px 0}
.lx-turn-list button{flex-wrap:wrap;width:100%;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent)}
.lx-turn-list code{min-width:0;font-size:11px;overflow-wrap:anywhere}
.lx-turn-art{width:min(100%,340px);margin:8px 0 12px}
.lx-turn-art a{display:block;min-height:44px;border-radius:16px;overflow:hidden;color:inherit;text-decoration:none}
.lx-turn-art img{display:block;width:100%;height:auto;max-height:52dvh;object-fit:contain;border-radius:16px}
.lx-turn-art figcaption{margin:6px 2px;font-size:13px;overflow-wrap:anywhere}
@media (prefers-reduced-motion:no-preference){
  .lx-turn-art{animation:lxStatusReveal 180ms ease}
  .lx-turn-art a{transition:transform 150ms ease}
  .lx-turn-art a:active{transform:scale(.98)}
}
.lx-turn-list p{margin:4px 8px 10px;white-space:pre-wrap;max-height:16em;overflow:auto;color:var(--dsw-alias-label-primary,currentColor)}
@media (pointer:coarse),(max-width:600px){.lx-turn-memory button{min-height:44px}}
@media(prefers-reduced-motion:no-preference){
  .lx-turn-memory,.lx-turn-list,.lx-turn-list p{animation:lxStatusReveal .16s ease}
  .lx-turn-memory button{transition:transform .13s ease}
  .lx-turn-memory button:active{transform:scale(.98)}
}

/* 开关 / 行 */
.lx-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px dashed var(--lx-line)}
.lx-row:last-child{border-bottom:0}
.lx-row-label{display:flex;flex-direction:column;gap:2px;font-size:12px;color:var(--lx-ink);min-width:0}
.lx-row-hint{color:var(--lx-muted);font-size:10.5px;line-height:1.55}
.lx-cache-usage{padding:12px 14px 6px;border-radius:12px;background:var(--lx-bg);font-variant-numeric:tabular-nums}
.lx-cache-usage h4{margin:0 0 2px;font-weight:600}
.lx-ops,.lx-aux{min-width:0;font-variant-numeric:tabular-nums}
.lx-ops-filter{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.lx-ops-filter .lx-select{flex:1;min-width:128px;min-height:44px;font-size:16px}
.lx-ops button,.lx-aux button{min-height:44px}
.lx-page .lx-aux .lx-ops-filter .lx-input{flex:1;min-width:112px;max-width:none;min-height:44px;font-size:16px;text-align:start}
.lx-page .lx-aux .lx-select,.lx-page .lx-ops .lx-select{width:100%;max-width:none}
.lx-page .lx-aux .lx-ops-filter{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 10px}
.lx-aux .lx-ops-filter>.lx-row-label{grid-column:1/-1}
.lx-page .lx-aux .lx-ops-filter :is(input,select){min-width:0;width:100%}
.lx-aux .lx-ops-filter .lx-light-act{min-width:90px;padding-inline:10px}
.lx-aux .lx-row:last-child{border-bottom:0}
.lx-aux .lx-dialog-body,.lx-ops .lx-dialog-body{white-space:pre-line;overflow-wrap:anywhere;max-height:49dvh;overflow:auto;font-size:14px}
.lx-page :is(.lx-aux,.lx-ops) dialog.lx-dialog::backdrop,.lx-page :is(.lx-aux,.lx-ops) .lx-dialog-backdrop{backdrop-filter:none}
.lx-page .lx-aux .lx-dialog{border-top-color:var(--lx-accent)}
.lx-page .lx-aux .lx-button-danger{color:var(--lx-accent);border-color:var(--lx-accent);background:var(--lx-accent-soft)}
.lx-page [data-lianxi-edit-aux]{display:inline-flex;align-items:center;gap:4px;font-size:13px;padding:8px 12px;min-height:44px}
@media (min-width:900px){
  .lx-page .lx-aux .lx-ops-filter{grid-template-columns:104px minmax(0,1fr) auto}
  .lx-aux .lx-ops-filter>.lx-row-label{grid-column:auto}
}
.lx-aux [data-lianxi-aux-purpose]{border-top:1px solid var(--lx-line);padding-top:6px}
.lx-aux .lx-row-label,.lx-page [data-lianxi-route] .lx-row-hint{overflow-wrap:anywhere;white-space:normal}
.lx-page [data-lianxi-route] .lx-ops-row strong{flex:1;min-width:0}
.lx-page .lx-aux input[aria-invalid=true]{border-color:var(--lx-danger)}
.lx-ops-results{display:grid;gap:16px}
.lx-ops-block{display:grid;gap:8px;min-width:0;border-top:1px solid var(--lx-line);padding-top:15px}
.lx-ops-block h4,.lx-ops-block p{margin:0}
.lx-ops-row{display:flex;gap:12px;align-items:baseline;justify-content:space-between;color:var(--lx-muted);font-size:14px;overflow-wrap:anywhere}
.lx-ops-row strong{color:var(--lx-ink);flex-shrink:0;font-weight:600}
.lx-ops-block h4 strong{color:var(--lx-accent)}
.lx-storage{display:grid;gap:14px;min-width:0}
.lx-page .lx-storage button{justify-self:start;padding-inline:12px;white-space:normal;overflow-wrap:anywhere}
.lx-storage .lx-sub{margin:0;font-size:13px}
.lx-storage .lx-notice time{display:block;font-size:12px}
.lx-presets{min-width:0;font-variant-numeric:tabular-nums}
.lx-presets .lx-sub{font-size:13px;line-height:1.65}
.lx-preset-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin-block:5px 0;padding:4px;background:var(--lx-bg);border-radius:16px}
.lx-page .lx-preset-options button{padding:8px 6px;border:1px solid transparent;border-radius:13px;background:transparent;color:var(--lx-muted);font-size:14px;font-weight:550}
.lx-page .lx-preset-options button[aria-pressed=true]{background:var(--lx-card);border-color:var(--lx-line);color:var(--lx-accent)}
.lx-preset-limits{table-layout:fixed;width:100%;border-collapse:collapse;margin-block:4px;font-size:14px}
.lx-preset-limits :is(th,td){text-align:end;padding:6px 5px;overflow-wrap:anywhere;vertical-align:middle;color:var(--lx-ink);border-bottom:1px solid var(--lx-line);font-weight:450}
.lx-preset-limits th:first-child{width:42%;text-align:start;padding-inline-start:1px}
.lx-preset-limits tr[data-part=true] th{padding-inline-start:12px;color:var(--lx-muted);font-size:13px}
.lx-preset-limits thead th{color:var(--lx-muted);font-size:13px}
.lx-preset-limits [data-changed=true] td:last-child{background:var(--lx-accent-soft);color:var(--lx-accent);font-weight:650;padding-inline-end:6px}
.lx-preset-limits tbody tr:last-child>*{border:none;font-weight:650}
.lx-preset-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-block:4px 10px}
.lx-page .lx-presets button{min-width:44px;min-height:44px;white-space:normal;overflow-wrap:anywhere}
.lx-page .lx-presets .lx-dialog-backdrop,.lx-page .lx-presets dialog.lx-dialog::backdrop{backdrop-filter:none}
.lx-page .lx-presets .lx-dialog{border-top-color:var(--lx-accent)}
.lx-page .lx-presets .lx-dialog-body{white-space:pre-line;font-size:14px;overflow-wrap:anywhere;max-height:48dvh;overflow:auto}
.lx-page .lx-presets .lx-dialog-actions{flex-wrap:wrap}
.lx-page .lx-presets .lx-button-danger{color:var(--lx-accent);background:var(--lx-accent-soft);border-color:var(--lx-accent)}
.lx-portable .lx-preset-options[data-types]{grid-template-columns:repeat(3,minmax(0,1fr))}
.lx-portable button:disabled{opacity:.55}
.lx-portable nav{justify-content:space-between;font-size:13px}
.lx-portable [data-types] small{display:block;font-size:12px;font-weight:400}
.lx-portable-list{max-height:min(38dvh,340px);overflow:auto;overscroll-behavior:contain}
.lx-page .lx-portable-list button{display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;padding:10px 6px;text-align:start;color:var(--lx-ink);background:transparent;border:none;border-bottom:1px solid var(--lx-line);font:inherit;font-size:14px}
.lx-page .lx-portable-list [aria-pressed=true]{background:var(--lx-accent-soft);color:var(--lx-accent)}
.lx-portable-list small{color:var(--lx-muted);font-size:12px}
.lx-portable-mark{display:grid;place-items:center;box-sizing:border-box;width:20px;height:20px;border:1px solid currentColor;border-radius:6px}
.lx-portable .lx-preset-actions button{font-size:14px;padding:8px 12px}
.lx-portable summary{min-height:44px;padding-block:12px;cursor:pointer;color:var(--lx-accent);font-size:14px}
.lx-portable code{display:block;padding:10px;margin-block:8px;border-radius:10px;overflow-wrap:anywhere;font-size:13px;user-select:text;background:var(--lx-bg)}
@media(prefers-reduced-motion:no-preference){
  .lx-portable-list,.lx-portable-mark .lx-glyph{animation:lxStatusReveal .16s ease-out}
  .lx-presets,.lx-preset-limits,.lx-presets .lx-notice,.lx-presets .lx-dialog{animation:lxStatusReveal .18s ease-out}
  .lx-presets button{transition:transform .14s,opacity .14s}
  .lx-presets button:not(:disabled):active{transform:scale(.98)}
}
@media(prefers-reduced-motion:no-preference){
  .lx-ops-results,.lx-aux .lx-notice{animation:lxStatusReveal .18s ease-out}
  .lx-ops button,.lx-aux button{transition:transform .14s,opacity .14s}
  .lx-ops button:active,.lx-aux button:active{transform:scale(.98)}
}
.lx-cache-usage [data-lianxi-cache-rate]{flex:none;color:var(--lx-accent);font-size:16px}
@media (prefers-reduced-motion:no-preference){.lx-cache-usage{animation:lxFadeIn .18s ease-out}}
.lx-row-note{margin:2px 0 0;font-size:10.5px;color:var(--lx-mood-color);font-family:ui-monospace,Consolas,monospace}
.lx-switch{position:relative;flex:0 0 auto;width:44px;height:44px;appearance:none;border:0;background:none;padding:0;cursor:pointer;transition:transform .15s}
.lx-switch::before{content:"";position:absolute;inset:10px 1px;border-radius:16px;background:var(--lx-soft);border:1px solid var(--lx-line)}
.lx-switch[aria-checked=true]::before{background:var(--lx-accent-hi);border-color:var(--lx-accent-hi)}
.lx-switch[data-lianxi-switch=danger][aria-checked=true]::before{background:var(--lx-danger);border-color:var(--lx-danger)}
.lx-switch:disabled{opacity:.45;cursor:wait}
.lx-switch:active:not(:disabled){transform:scale(.94)}
.lx-switch-thumb{position:absolute;top:13px;left:4px;width:18px;height:18px;border-radius:50%;background:var(--lx-white);transition:transform .15s ease;box-shadow:var(--lx-thumb-shadow)}
.lx-switch[aria-checked=true] .lx-switch-thumb{transform:translateX(18px)}
.lx-time-form,.lx-time-group{display:grid;gap:12px;min-width:0}
.lx-time-group{gap:7px}
.lx-time-title,.lx-time-actions{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:7px;font-size:13.5px}
.lx-time-title small{font-size:12px;color:var(--lx-accent)}
.lx-time-pair{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(124px,100%),1fr))}
.lx-time-pair label{display:grid;gap:4px;min-width:0;font-size:12px;color:var(--lx-muted)}
.lx-time-pair input{box-sizing:border-box;min-width:0;width:100%;min-height:44px;border:1px solid var(--lx-line);border-radius:10px;background:var(--lx-soft);color:var(--lx-ink);font:500 16px var(--lx-sans);font-variant-numeric:tabular-nums;padding:6px 9px}
.lx-time-pair input[aria-invalid=true],.lx-page [data-lianxi-group=budget] input[aria-invalid=true]{border-color:var(--lx-danger)}
.lx-time-actions{justify-content:flex-end}
.lx-time-actions .lx-primary,.lx-time-actions .lx-light-act{min-height:44px;border-radius:12px;font-size:13px;padding:9px 14px}
.lx-time-actions [role=status]{margin-inline-end:auto;color:var(--lx-muted);font-size:12px}
.lx-time-actions button:disabled{opacity:.55;cursor:default;transform:none;box-shadow:none}
.lx-time-form .lx-sub{font-size:12px}
.lx-evolution-title,.lx-evolution-actions,.lx-evolution-entry{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.lx-evolution-content{display:grid;gap:12px}
.lx-evolution [data-lianxi-evolution-current]{color:var(--lx-ink);background:var(--lx-soft);font-variant-numeric:tabular-nums}
.lx-evolution .lx-notice[role=status]{color:var(--lx-mint);background:var(--lx-green);border-color:transparent}
.lx-evolution h4{margin:0;font-size:13px}
.lx-evolution-entry{padding:9px 0;border-bottom:1px solid var(--lx-line);font-size:13px;font-variant-numeric:tabular-nums}
.lx-evolution-entry:last-child{border-bottom:0}
.lx-evolution-entry .lx-evolution-actions{margin-inline-start:auto}
.lx-evolution .lx-light-act,.lx-evolution .lx-primary{padding:8px 12px;min-height:44px;border-radius:12px;font-size:13px}
.lx-evolution button:disabled{cursor:default;opacity:.5;box-shadow:none;transform:none}
.lx-skill-panel{font-size:14px;line-height:1.6}
.lx-shell[data-lianxi-view=skills] .lx-signature small{font-size:12px;letter-spacing:.17em;margin-top:2px}
.lx-shell[data-lianxi-view=skills]{padding-bottom:calc(32px + env(safe-area-inset-bottom,0px))}
@media(max-width:720px){
  .lx-shell[data-lianxi-view=skills] .lx-shell-top{padding-top:max(18px,env(safe-area-inset-top,0px))}
}
.lx-skill-panel[data-standalone=true]{width:100%;max-width:880px;margin-inline:auto}
.lx-skill-panel .lx-sub{font-size:13px}
.lx-skill-panel p{margin:0}
.lx-page .lx-skill-panel button{min-width:44px;min-height:44px;max-width:100%;white-space:normal;overflow-wrap:anywhere}
.lx-skill-head,.lx-skill-meta{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:5px 12px}
.lx-skill-head strong{font-size:16px}
.lx-skill-scope,.lx-skill-meta{font-size:12px;color:var(--lx-muted)}
.lx-skill-meta{justify-content:flex-start}
.lx-skill-meta b{color:var(--lx-accent)}
.lx-skill-note,.lx-skill-examples{padding:13px 15px;background:var(--lx-soft);border-radius:14px;display:grid;gap:7px;font-size:13px}
.lx-skill-note .lx-evolution-actions{justify-content:flex-start}
.lx-skill-panel h4{font-size:14px}
.lx-skill-examples dl{margin:0;display:grid;gap:6px 16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr))}
.lx-skill-examples dl>div{border-top:1px solid var(--lx-line);padding-top:7px}
.lx-skill-examples dt,.lx-skill-copy b,.lx-skill-checks b{display:block;color:var(--lx-muted);font-size:12px;font-weight:500}
.lx-skill-examples dd{margin:1px 0 0}
.lx-skill-groups{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:3px;background:var(--lx-soft);border-radius:14px;padding:4px}
.lx-page .lx-skill-groups button{display:flex;flex-direction:column-reverse;align-items:center;justify-content:center;gap:1px;line-height:1.35;padding:6px 0;border:0;border-radius:12px;background:transparent;color:var(--lx-ink);font-size:13px}
.lx-page .lx-skill-groups button[aria-pressed=true]{color:var(--lx-accent);background:var(--lx-surface);box-shadow:var(--lx-shadow);font-weight:600}
.lx-skill-groups b{font-size:16px;font-variant-numeric:tabular-nums}
.lx-skill-stages{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}
.lx-page .lx-skill-stages button{display:flex;align-items:center;justify-content:center;flex-direction:row-reverse;flex-wrap:wrap;min-width:0;min-height:44px;gap:4px;padding:4px;color:var(--lx-muted);font-size:13px;background:transparent;border:none;border-radius:0;border-bottom:2px solid transparent}
.lx-page .lx-skill-stages button[aria-pressed=true]{color:var(--lx-accent);border-bottom-color:currentColor;font-weight:600}
.lx-skill-stages b{font-size:13px;font-variant-numeric:tabular-nums}
.lx-skill-pages{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:6px;text-align:center;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.lx-skill-pages .lx-light-act{padding:8px 10px;font-size:14px;border-radius:12px}
.lx-skill-pages button:disabled{opacity:.55}
.lx-skill-panel dialog.lx-dialog::backdrop,.lx-skill-panel .lx-dialog-backdrop{backdrop-filter:none}
.lx-skill-track{display:flex;gap:4px}
.lx-skill-track i{flex:1;height:5px;border-radius:4px;background:var(--lx-line)}
.lx-skill-track i[data-filled=true]{background:var(--lx-accent)}
.lx-skill-panel code{font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.lx-skill-preview{margin:6px 0;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere;border-radius:12px;background:var(--lx-soft);font:inherit;line-height:1.6}
.lx-skill-meter{margin:4px 0;padding:10px 12px;border-radius:12px;background:var(--lx-soft);color:var(--lx-ink);font-size:14px;font-variant-numeric:tabular-nums}
.lx-page [data-lianxi-group=skill-evolution] .lx-input{min-height:44px;font-size:16px}
.lx-page [data-lianxi-group=skill-evolution] .lx-row{min-height:44px}
.lx-skill-item{display:grid;gap:8px;min-width:0;overflow-wrap:anywhere;padding-top:12px;border-top:1px solid var(--lx-line)}
.lx-skill-item .lx-evolution-actions{justify-content:flex-end}
.lx-skill-panel .lx-primary{--lx-skill-action:color-mix(in srgb,var(--lx-accent-hi) 75%,#361863);background:var(--lx-skill-action)}
.lx-skill-examples :is(.lx-sub,dt),.lx-method-field :is(input,textarea)::placeholder{color:color-mix(in srgb,var(--lx-muted) 68%,var(--lx-ink))}
.lx-method-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.lx-method-pair button,.lx-method-fields>.lx-primary{display:flex;gap:7px;align-items:center;justify-content:center}
.lx-method-pair button[aria-pressed=true]{box-shadow:inset 0 0 0 1.5px currentColor;background:var(--lx-accent-soft);color:var(--lx-accent)}
.lx-method-start{margin:12px 0}
.lx-method-editor,.lx-method-fields,.lx-method-case{display:grid;min-width:0;gap:12px;grid-template-columns:minmax(0,1fr)}
.lx-method-field{display:grid;gap:6px;min-width:0;font-weight:600;font-size:14px;grid-template-columns:minmax(0,1fr)}
.lx-page .lx-method-field :is(input,textarea,select){box-sizing:border-box;width:100%;min-width:0;min-height:46px;border-radius:12px;padding:10px 12px;border:1px solid var(--lx-line);background:var(--lx-soft);color:var(--lx-ink);font:400 16px/1.5 var(--lx-sans)}
.lx-page .lx-method-field textarea{resize:vertical}
.lx-method-field :is(input,textarea)::placeholder{opacity:1}
.lx-method-field :focus-visible{outline:2px solid var(--lx-accent);outline-offset:2px}
.lx-method-case{margin:10px 0;padding:12px;border-radius:14px;border:1px solid var(--lx-line)}
.lx-method-case .lx-skill-head b{color:var(--lx-accent);font-size:14px;font-variant-numeric:tabular-nums}
.lx-method-editor .lx-sub,.lx-method-notes,.lx-method-preview span,.lx-method-example span{margin:0;font-size:13px;line-height:1.55;color:color-mix(in srgb,var(--lx-muted),var(--lx-ink) 20%)}
.lx-method-notes:empty,.lx-skill-panel details:not([open])>:not(summary){display:none}
.lx-method-preview,.lx-method-help,.lx-method-wait{border-radius:14px;padding:12px 14px;display:grid;gap:6px;min-width:0;overflow-wrap:anywhere;color:var(--lx-ink);background:var(--lx-soft);font-size:14px;line-height:1.6}
.lx-method-preview p,.lx-method-example p,.lx-method-notes p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
.lx-method-example,.lx-method-results p{display:grid;gap:4px;padding:8px 0;margin:0;border-top:1px solid var(--lx-line);font-size:14px}
.lx-method-diff :is(del,ins){display:block;white-space:pre-wrap;overflow-wrap:anywhere;padding:8px;border-radius:8px;text-decoration:none;color:var(--lx-ink)}
.lx-method-diff del{background:var(--lx-pink)}
.lx-method-diff ins{background:var(--lx-green)}
.lx-method-wait{grid-template-columns:minmax(0,1fr) auto;align-items:center}
.lx-method-item .lx-evolution-actions{justify-content:flex-start}
.lx-method-item details,.lx-method-item .lx-skill-head{min-width:0}
.lx-method-results{padding:0 12px;background:var(--lx-green);border-radius:12px}
.lx-method-results[data-pass=false]{background:var(--lx-pink)}
.lx-method-results summary,.lx-method-results b{color:color-mix(in srgb,var(--lx-mint),var(--lx-ink) 35%);font-weight:600}
.lx-method-results[data-pass=false] summary,.lx-method-results [data-pass=false] b{color:color-mix(in srgb,var(--lx-danger),var(--lx-ink) 25%)}
.lx-skill-panel summary{cursor:pointer;min-height:44px;box-sizing:border-box;padding:11px 0;color:var(--lx-accent);font-size:13px}
.lx-skill-options{border-top:1px solid var(--lx-line)}
.lx-skill-options>summary{font-weight:600}
.lx-skill-item .lx-skill-source{justify-self:start}
.lx-skill-preview>div+div{margin-top:10px}
.lx-skill-preview h4{margin:0 0 2px}
.lx-skill-checks{list-style:none;padding:0;margin:6px 0}
.lx-skill-checks li{display:grid;gap:6px;padding:10px 0;font-size:13px}
.lx-skill-checks p,.lx-skill-copy{white-space:pre-wrap;overflow-wrap:anywhere}
.lx-skill-checks li+li{border-top:1px solid var(--lx-line)}
.lx-skill-checks span{font-size:12px;font-weight:600;color:var(--lx-ink)}
.lx-skill-options .lx-quota-short{float:right;font-weight:500;color:var(--lx-muted);font-variant-numeric:tabular-nums}
.lx-actions-main,.lx-page .lx-actions-extra{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
.lx-actions-main>button,.lx-actions-main>a{flex:1 1 auto}
.lx-page .lx-actions-more{display:contents}
.lx-page .lx-actions-more>summary{display:flex;align-items:center;justify-content:center;min-width:44px;min-height:44px;padding:6px 10px;box-sizing:border-box;border:1px solid var(--lx-line);border-radius:12px;color:var(--lx-muted);font-size:13px;cursor:pointer;list-style:none}
.lx-actions-more>summary::-webkit-details-marker{display:none}
.lx-page .lx-actions-more[open]>summary{color:var(--lx-accent);background:var(--lx-accent-soft)}
.lx-page .lx-actions-extra{flex-basis:100%;padding:8px 0;border-top:1px solid var(--lx-line)}
.lx-actions-extra>button{flex:1 1 auto}
.lx-page .lx-skill-item .lx-actions-extra button[data-lianxi-write=discard],.lx-page .lx-skill-item button[data-lianxi-write=withdraw]{color:var(--lx-danger)}
.lx-page .lx-dialog[data-intent=accept]{border-top-color:var(--lx-accent)}
.lx-page .lx-dialog[data-intent=accept] .lx-primary{min-width:76px;color:var(--lx-surface)}
@container lx (max-width:330px){
  .lx-page .lx-skill-groups button{font-size:12px}
  .lx-page .lx-skill-panel .lx-skill-stages button{font-size:12px;padding-inline:0}
  .lx-page .lx-actions-main>*{font-size:12px}
}
@media(prefers-reduced-motion:no-preference){
  .lx-actions-more[open] .lx-actions-extra{animation:lx-skill-enter .16s ease-out}
  .lx-actions-main :is(summary,button,a){transition:transform .15s,opacity .15s}
  .lx-actions-main :is(summary,button:not(:disabled),a):active{transform:scale(.97)}
}
@media(prefers-reduced-motion:no-preference){
  .lx-skill-item,.lx-skill-meter,.lx-skill-panel [role=status],.lx-skill-panel details[open]>:not(summary),.lx-skill-examples,
  .lx-method-editor,.lx-method-case,.lx-method-start,.lx-skill-stages{animation:lx-skill-enter .18s ease-out}
  .lx-skill-panel button,.lx-skill-panel summary{transition:transform .15s,opacity .15s}
  .lx-skill-panel button:active:not(:disabled),.lx-skill-panel summary:active{transform:scale(.97)}
}
@keyframes lx-skill-enter{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
.lx-evolution-propose{display:flex;flex-wrap:wrap;gap:9px}
.lx-evolution-propose label{display:grid;flex:1 1 150px;gap:4px;color:var(--lx-muted);font-size:12px}
.lx-evolution-propose .lx-evolution-actions{flex-basis:100%}
.lx-page .lx-evolution-propose :is(input,select){font-size:16px;width:100%;box-sizing:border-box;min-height:44px}
.lx-page .lx-evolution-propose [aria-invalid=true]{border-color:var(--lx-danger)}
.lx-profiles{container:profiles / inline-size;overflow-wrap:anywhere;font-size:14px;line-height:1.6}
.lx-profiles p,.lx-profiles h4,.lx-profiles ul{margin:0}
.lx-profiles ul{padding:0;list-style:none}
.lx-page .lx-profiles button,.lx-profiles :is(input,select,textarea){box-sizing:border-box;min-width:44px;min-height:44px;touch-action:manipulation}
.lx-page .lx-profiles button:disabled{opacity:.55;cursor:default;transform:none}
.lx-page .lx-profiles :is(.lx-light-act,.lx-primary){padding:8px 12px;white-space:normal;border-radius:12px;font-size:13px}
.lx-profile-entry,.lx-profile-head,.lx-profile-line,.lx-profile-meta,.lx-profile-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.lx-page .lx-profile-entry{width:100%;text-align:start;flex-wrap:nowrap;border:0;background:none;color:var(--lx-ink);padding:0;gap:12px}
.lx-profile-entry>span{display:grid;gap:4px;flex:1}
.lx-profile-entry strong{font-size:17px;font-weight:650}
.lx-profile-entry small,.lx-profiles .lx-sub{color:var(--lx-muted);font-size:13px;line-height:1.6}
.lx-profile-entry>.lx-glyph,.lx-profile-head>.lx-glyph{color:var(--lx-accent)}
.lx-profile-entry>.lx-glyph:first-child{width:44px;height:44px;padding:10px;border-radius:15px;background:var(--lx-accent-soft)}
.lx-profile-head>:first-child,.lx-profile-line>:first-child{margin-inline-end:auto}
.lx-profile-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;border-radius:15px;background:var(--lx-soft);padding:4px}
.lx-profile-tabs[data-tabs=kind]{grid-template-columns:repeat(4,minmax(0,1fr))}
@container profiles (max-width:304px){.lx-profile-tabs[data-tabs=kind]{grid-template-columns:repeat(2,minmax(0,1fr))}}
.lx-page .lx-profile-tabs button{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:4px;padding:5px 3px;background:none;border:0;color:var(--lx-muted);font-size:13px;line-height:1.4;border-radius:11px}
.lx-page .lx-profile-tabs button[aria-pressed=true]{background:var(--lx-surface);color:var(--lx-accent);font-weight:650;box-shadow:inset 0 0 0 1px var(--lx-line)}
.lx-profile-tabs small{font-size:12px;font-variant-numeric:tabular-nums}
.lx-profile-form,.lx-profile-list,.lx-profile-entry-row,.lx-profile-group,.lx-profile-about{display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
.lx-profile-field{display:grid;gap:4px;font-size:13px;font-weight:550;color:var(--lx-muted)}
.lx-profile-field>span{display:flex;justify-content:space-between;gap:6px}
.lx-profile-people{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:6px}
.lx-profile-people button:last-child{grid-column:3}
.lx-page .lx-profiles .lx-profile-people button{padding-inline:9px}
.lx-profile-sources label{display:grid;grid-template-columns:minmax(0,1fr) minmax(44%,130px);align-items:center;gap:6px;padding-top:9px;border-top:1px solid var(--lx-line)}
.lx-profile-sources small{display:block;color:var(--lx-muted);font-size:12px}
@container profiles (max-width:304px){
  .lx-profile-sources label{grid-template-columns:minmax(0,1fr)}
  .lx-page .lx-profiles .lx-profile-people button:last-child{max-width:80px;line-height:1.2;padding-block:5px}
  .lx-page .lx-profiles .lx-profile-people select{padding-inline:6px 2px}
}
.lx-profiles :is(input,textarea,select){width:100%;max-width:100%;padding:8px 10px;font:400 16px/1.5 var(--lx-sans);border-radius:12px;border:1px solid var(--lx-line);color:var(--lx-ink);background:var(--lx-surface);text-overflow:ellipsis}
.lx-profiles textarea{resize:vertical;min-height:116px;white-space:pre-wrap}
.lx-profiles textarea:focus-visible{outline:2px solid var(--lx-accent);outline-offset:2px}
.lx-profile-search{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px}
.lx-profile-entry-row{border-top:1px solid var(--lx-line);padding-top:14px;gap:8px}
.lx-profile-manage{display:grid;gap:8px;padding:8px 10px;border:1px solid var(--lx-line);border-radius:13px}
.lx-profiles button[data-lianxi-profile-action=manage]{margin-inline-start:auto}
.lx-profile-entry-row strong{font-size:15px}
.lx-profile-entry-row time,.lx-profile-meta{font-size:12px;color:var(--lx-muted)}
.lx-profile-meta b{background:var(--lx-soft);padding:3px 8px;border-radius:8px;color:var(--lx-accent);font-weight:550}
.lx-profile-text,.lx-profile-source{white-space:pre-wrap;font-size:15px}
.lx-profile-about,.lx-profile-source,.lx-profile-note{padding:12px;border-radius:13px;background:var(--lx-soft);font-size:13px}
.lx-profile-about .lx-profile-line>:first-child{margin-inline-end:0}
.lx-profile-about .lx-profile-line strong{margin-inline-end:auto}
.lx-profile-media{display:flex;align-items:center;flex-wrap:wrap;gap:5px 10px}
.lx-page .lx-profiles .lx-profile-head>[data-lianxi-profile-action=editSelf]{background:var(--lx-card);border:1px solid var(--lx-line)}
.lx-page .lx-profiles .lx-profile-head>.lx-icon-button{height:44px;width:44px}
.lx-profile-pairs .lx-profile-media{margin-top:6px}
.lx-profile-media small{flex:1;min-width:min(100%,175px)}
.lx-page .lx-profile-media .lx-light-act{background:var(--lx-card);border:1px solid var(--lx-line)}
.lx-profile-pairs{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:0;min-width:0}
.lx-profile-pairs>div{display:grid;gap:3px;grid-template-columns:minmax(0,1fr)}
.lx-profile-pairs dt{color:var(--lx-muted);font-size:13px;font-weight:550}
.lx-profile-pairs dd{margin:0;font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere}
.lx-profile-event,.lx-profile-pages{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
.lx-profile-event{padding:0 12px;border-radius:13px;border:1px solid var(--lx-line);background:var(--lx-surface)}
.lx-profile-event :is(.lx-profile-pairs,.lx-profile-text){padding-bottom:12px}
.lx-profile-pages>.lx-profile-line:empty{display:none}
.lx-profile-pager{display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap;color:var(--lx-muted);font-size:13px;font-variant-numeric:tabular-nums}
.lx-profile-pager span{flex:1;text-align:center;overflow-wrap:anywhere}
.lx-page .lx-record-toggle{display:flex;align-items:center;gap:8px;min-height:44px;width:100%;min-width:0;padding:7px 0;text-align:start;color:var(--lx-ink);border:0;background:none;white-space:normal}
.lx-record-toggle>span{min-width:0;display:grid;flex:1;gap:2px}
.lx-record-toggle strong{font-size:14px;line-height:1.45;overflow-wrap:anywhere}
.lx-record-toggle small{font-size:12px;color:var(--lx-muted);font-variant-numeric:tabular-nums}
.lx-record-toggle .lx-glyph{flex:none;color:var(--lx-accent)}
.lx-record-toggle[aria-expanded=true] .lx-glyph{transform:rotate(90deg)}
.lx-profile-entry-row[data-paged=true]{padding-top:4px}
@media(prefers-reduced-motion:no-preference){
  .lx-record-toggle .lx-glyph{transition:transform .16s ease}
  .lx-profile-event .lx-profile-text,.lx-profile-pager{animation:lxFadeIn .18s ease-out}
}
.lx-profile-event .lx-profile-pairs>div:last-child{border-inline-start:3px solid var(--lx-accent);padding-inline-start:10px}
.lx-profile-event .lx-profile-pairs>div:last-child dt{color:var(--lx-accent)}
@container profiles (min-width:430px){.lx-profile-pairs>div{grid-template-columns:minmax(80px,22%) minmax(0,1fr);gap:10px}}
.lx-profile-note[data-lianxi-profile-review]{color:var(--lx-ink);border-inline-start:3px solid var(--lx-gold)}
.lx-profile-source{border-inline-start:3px solid var(--lx-leaf)}
.lx-profile-note[role=alert],.lx-profiles button[data-lianxi-profile-action=remove]{color:var(--lx-danger)}
.lx-profile-note[role=alert]{background:var(--lx-pink)}
.lx-profile-group h4{font-size:15px;color:var(--lx-accent)}
.lx-profile-group+.lx-profile-group{margin-top:8px}
.lx-page .lx-profiles button[aria-pressed=true]:not(.lx-profile-tab){box-shadow:inset 0 0 0 1.5px var(--lx-accent)}
.lx-profiles .lx-dialog-body{white-space:pre-wrap;overflow-wrap:anywhere;max-height:48dvh;overflow:auto;font-size:14px}
.lx-profile-confirm,.lx-profile-confirm>span{display:grid;gap:8px}
.lx-profile-confirm>span{gap:3px;padding:9px 12px;border-radius:10px;background:var(--lx-soft)}
.lx-profile-confirm strong,.lx-profile-confirm b{font-weight:600;color:var(--lx-ink)}
.lx-profile-confirm>span+span{border-inline-start:3px solid var(--lx-accent)}
.lx-profile-form,.lx-profile-manage,.lx-profile-source{scroll-margin-block:12px}
.lx-page .lx-profiles dialog.lx-dialog::backdrop,.lx-page .lx-profiles .lx-dialog-backdrop{backdrop-filter:none}
@container profiles (max-width:349px){.lx-profile-tabs .lx-glyph{display:none}.lx-profile-tabs small{flex-basis:100%}}
@media(prefers-reduced-motion:no-preference){
  .lx-profile-form,.lx-profile-entry-row,.lx-profile-manage,.lx-profile-source,.lx-profile-note,.lx-profile-entry,.lx-profile-head,.lx-profile-event,.lx-profile-pairs{animation:lxFadeIn .18s ease-out}
  .lx-profiles button{transition:transform .15s,opacity .15s}
  .lx-profiles button:active:not(:disabled){transform:scale(.97)}
}
.lx-vault-mgr{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}
.lx-vault-mgr h4,.lx-memory-counts h4{margin:0;font-size:14px;font-weight:600}
.lx-vault-head,.lx-vault-toolbar,.lx-vault-actions,.lx-vault-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.lx-vault-head{justify-content:space-between}
.lx-vault-toolbar input{flex:1 1 114px;min-width:0;min-height:44px;font-size:16px;padding:6px 10px;border-radius:10px;border:1px solid var(--lx-line);background:var(--lx-surface);color:var(--lx-ink)}
.lx-vault-mgr .lx-light-act,.lx-vault-mgr .lx-primary{padding:6px 10px;min-height:44px;border-radius:10px;font-size:13px;overflow-wrap:anywhere;white-space:normal}
.lx-page .lx-vault-mgr button{min-width:44px}
.lx-vault-mgr button[aria-pressed=true]{box-shadow:inset 0 0 0 1.5px var(--lx-accent);color:var(--lx-ink);font-weight:600;background:var(--lx-accent-soft)}
.lx-vault-mgr .lx-sub{margin:0;line-height:1.55}
.lx-vault-stats summary{cursor:pointer;min-height:44px;padding:12px 0;font-size:13px;color:var(--lx-muted)}
.lx-vault-results{display:grid;gap:8px}
.lx-vault-results .lx-vault-head{scroll-margin-top:12px}
@media(prefers-reduced-motion:no-preference){
  .lx-vault-mgr button,.lx-vault-stats summary{transition:transform .14s ease,opacity .14s ease}
  .lx-vault-mgr button:active,.lx-vault-stats summary:active{transform:scale(.97)}
  .lx-vault-entry,.lx-vault-stats[open]>.lx-cards,.lx-vault-mgr [role=status]{animation:lxFadeIn .18s ease-out}
}
.lx-vault-list{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.lx-vault-entry{padding:12px;border-radius:14px;background:var(--lx-surface);border:1px solid var(--lx-line);display:grid;gap:9px}
.lx-vault-entry[data-recent=true]{padding:2px 12px;grid-template-columns:minmax(0,1fr)}
.lx-vault-entry[data-recent=true]>.lx-vault-actions{padding-bottom:10px}
.lx-vault-content{margin:0;font-size:14px;line-height:1.65;color:var(--lx-ink);white-space:pre-wrap;overflow-wrap:anywhere}
.lx-vault-meta{font-size:12px;color:var(--lx-muted)}
.lx-vault-meta time{margin-inline-start:auto;font-variant-numeric:tabular-nums}
.lx-vault-pill{display:inline-flex;align-items:center;padding:3px 7px;border-radius:8px;background:var(--lx-soft);color:var(--lx-muted);font-size:12px}
.lx-vault-pill[data-old]{color:var(--lx-danger);font-weight:600}
.lx-relationship{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:0;padding:14px 0;border-radius:14px;background:var(--lx-soft)}
.lx-relationship div{text-align:center;padding:0 6px;min-width:0}
.lx-relationship div+div{border-inline-start:1px solid var(--lx-line)}
.lx-relationship dt{font-size:12px;color:var(--lx-muted)}
.lx-relationship dd{font:650 20px var(--lx-sans);font-variant-numeric:tabular-nums;margin:4px 0 0;color:var(--lx-ink)}
.lx-memory-counts{display:grid;gap:6px}
.lx-memory-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,105px),1fr));gap:6px}
.lx-page .lx-memory-option{display:flex;gap:5px;align-items:center;justify-content:space-between;text-align:start;min-height:44px;padding:7px 10px;border:0;border-radius:11px;background:var(--lx-soft);color:var(--lx-ink);font-size:13px;overflow-wrap:anywhere}
.lx-memory-option b{white-space:nowrap;font-size:15px;color:var(--lx-accent);font-variant-numeric:tabular-nums}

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

/* 写与画。只按当前容器宽度排版，宿主右栏也可以独立使用。 */
.lx-studio{container-type:inline-size;container-name:studio;overflow-wrap:anywhere;--lx-accent:color-mix(in srgb,var(--lx-blue) 76%,var(--lx-ink));--lx-soft:var(--lx-sky)}
.lx-page .lx-creation-launch,.lx-page .lx-creation-card{display:flex;align-items:center;text-align:start;width:100%;min-height:48px;min-width:0;gap:10px;border:1px solid var(--lx-line);border-radius:15px;padding:10px 12px;background:var(--lx-surface);color:var(--lx-ink);font:600 14px/1.4 var(--lx-sans);overflow-wrap:anywhere}
.lx-creation-launches{display:flex;align-items:stretch;gap:8px}
.lx-page .lx-creation-launches .lx-creation-launch{padding:9px 10px;gap:6px;flex:1 1 0}
.lx-page .lx-creation-launches [data-lianxi-creation-launch]{flex-grow:1.35}
.lx-creation-launch>.lx-glyph,.lx-creation-card>.lx-glyph{color:var(--lx-accent);flex:none}
.lx-creation-launch>.lx-glyph:last-child{margin-inline-start:auto}
.lx-creation-launch span{margin-inline-start:auto;color:var(--lx-accent);font-size:13px}
.lx-creation-pair{display:grid;gap:9px;grid-template-columns:minmax(0,1fr)}
.lx-creation-card>span{display:grid;gap:4px;min-width:0;flex:1}
.lx-creation-card small{display:flex;gap:6px;align-items:center;font:500 12px/1.5 var(--lx-sans);color:var(--lx-accent)}
.lx-creation-card img,.lx-creation-card>.lx-studio-placeholder{flex:none;width:clamp(64px,23cqi,96px);height:auto;aspect-ratio:1;object-fit:contain;border-radius:10px;background:var(--lx-soft)}
.lx-creation-card strong,.lx-creation-card span span{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.lx-creation-card span span{font:400 13px/1.55 var(--lx-sans);color:var(--lx-muted);-webkit-line-clamp:3}
@container studio (min-width:620px){.lx-creation-pair{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(prefers-reduced-motion:no-preference){
  .lx-creation-launch,.lx-creation-pair{animation:lxFadeIn .16s ease-out}
  .lx-page .lx-creation-launch{transition:transform .13s ease,opacity .13s ease}
  .lx-page .lx-creation-launch:active{transform:scale(.98)}
}
.lx-studio :where(button,a,input,textarea,select){touch-action:manipulation}
.lx-studio dialog::backdrop,.lx-studio .lx-dialog-backdrop{backdrop-filter:none}
@media(prefers-reduced-motion:no-preference){
  .lx-studio,.lx-studio :is(.lx-studio-feedback,.lx-studio-body,.lx-studio-list li,.lx-artist-heading,dialog){animation:lxFadeIn .18s ease-out}
  .lx-studio :is(button,a){transition:transform .14s ease,opacity .14s ease}
  .lx-studio :is(button:not(:disabled),a):active{transform:scale(.97)}
  .lx-studio::view-transition-group(*){animation:none}
  .lx-studio::view-transition-old(*){animation:lxFadeIn .13s ease-in reverse both}
  .lx-studio::view-transition-new(*){animation:lxFadeIn .18s ease-out both}
}
.lx-studio .lx-section-title{flex-wrap:wrap}
.lx-studio .lx-section-title button{margin-inline-start:auto}
.lx-studio-nav{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.lx-page .lx-studio-nav button{display:flex;align-items:center;justify-content:center;flex-direction:column;gap:6px;padding:12px 3px;border:1px solid var(--lx-line);border-radius:14px;background:var(--lx-surface);color:var(--lx-ink);font-size:13px;font-weight:600}
.lx-page .lx-studio-nav button[aria-pressed=true]{background:var(--lx-sky);color:var(--lx-accent);border-color:currentColor}
.lx-studio-nav button:hover{border-color:currentColor}
.lx-studio-nav span{display:flex;align-items:baseline;justify-content:center;gap:5px;flex-wrap:wrap}
.lx-studio-nav small{font:500 11px var(--lx-sans);font-variant-numeric:tabular-nums}
.lx-studio-body{display:flex;flex-direction:column;gap:12px}
.lx-studio .lx-studio-legacy{display:flex;align-items:center;gap:8px;padding:9px 12px;min-height:44px;width:100%;border:1px solid var(--lx-line);border-radius:12px;background:var(--lx-surface);font-size:13px;color:var(--lx-muted)}
.lx-studio-legacy small{margin-inline-start:auto;font:600 13px var(--lx-sans)}
.lx-studio .lx-studio-legacy:is([aria-pressed=true],:hover){color:var(--lx-accent);background:var(--lx-soft)}
.lx-artist-heading{display:flex;align-items:flex-start;gap:12px}
.lx-artist-heading h4{margin:0;font-size:17px;line-height:1.45}
.lx-artist-heading>img{width:40px;height:40px;flex:none;border-radius:50%;border:2px solid var(--lx-soft)}
.lx-artist-heading .lx-sub,.lx-artist-heading .lx-studio-meta{margin-top:5px}
.lx-studio .lx-artist-text{font-family:var(--lx-serif);font-size:16px;line-height:1.9;border-inline-start:3px solid var(--lx-leaf);background:linear-gradient(140deg,var(--lx-soft),var(--lx-bg))}
.lx-studio-body h5{margin:4px 0 0;font-size:14px;font-weight:600;color:var(--lx-muted)}
.lx-art-spec{display:grid;gap:5px;margin:0;padding:12px 0;border-block:1px solid var(--lx-line);font-size:13px;line-height:1.65}
.lx-art-spec div{display:flex;flex-wrap:wrap;gap:3px 12px;justify-content:space-between;align-items:baseline}
.lx-art-spec dt{color:var(--lx-muted)}
.lx-art-spec dd{margin:0;overflow-wrap:anywhere;font-weight:550}
.lx-art-caption{display:grid;gap:8px;width:100%;text-align:start}
.lx-art-caption strong{padding-inline:4px}
.lx-studio .lx-art-stamp{gap:6px 12px;justify-content:space-between;width:100%;margin-top:auto}
.lx-studio-list[data-art=true] .lx-art-stamp{padding:0 4px 5px}
.lx-art-stamp time{font-variant-numeric:tabular-nums}
.lx-artist-heading h4,.lx-studio-entry strong{overflow-wrap:anywhere}
.lx-page .lx-studio .lx-icon-button{min-width:44px;height:44px}
.lx-studio .lx-studio-back{display:inline-flex;align-items:center;align-self:flex-start;gap:4px;min-height:44px;padding:4px 6px 4px 0;background:none;border:none;font-size:14px;color:var(--lx-accent)}
.lx-studio .lx-studio-back:hover{text-decoration:underline}
.lx-studio-body h4{margin:0;font-size:17px;line-height:1.45}
.lx-studio .lx-sub{margin:0;line-height:1.65}
.lx-studio-meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:var(--lx-muted);font-size:12px}
.lx-studio-meta b{border-radius:8px;padding:3px 7px;background:var(--lx-soft);color:var(--lx-accent);font-weight:550}
.lx-studio-meta em{font-style:normal;color:var(--lx-rose)}
.lx-note-heading{display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}
.lx-note-heading strong{color:var(--lx-ink);font-size:17px;line-height:1.55}
.lx-note-info{width:100%;gap:6px 18px;line-height:1.6;font-variant-numeric:tabular-nums}
.lx-note-info>span{display:inline-flex;align-items:center;gap:6px;max-width:100%}
.lx-note-info .lx-glyph{color:var(--lx-accent)}
.lx-note-info time{white-space:nowrap}
.lx-note-info>span:last-child{margin-inline-start:auto}
.lx-note-info>span:last-child span{padding-inline-start:10px;margin-inline-start:4px;border-inline-start:1px solid var(--lx-line);white-space:nowrap}
.lx-studio-inline{display:grid;gap:10px}
.lx-studio-feedback{margin:0;border-radius:12px;color:var(--lx-mint);background:var(--lx-green);padding:10px 12px;font-size:13px;line-height:1.55}
.lx-studio-feedback[role=alert]{color:var(--lx-danger);background:var(--lx-pink)}
.lx-studio .lx-studio-alert{color:var(--lx-warn)}
.lx-studio-actions,.lx-studio-search{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.lx-studio .lx-studio-btn,.lx-studio .lx-studio-link{display:inline-flex;align-items:center;justify-content:center;gap:6px;font-size:13px;min-height:44px;min-width:44px;line-height:1.35;padding:9px 13px;white-space:normal;text-align:center;border:1px solid var(--lx-line);border-radius:12px;background:var(--lx-surface);color:var(--lx-ink);text-decoration:none}
.lx-studio .lx-studio-btn:hover,.lx-studio .lx-studio-link:hover{color:var(--lx-accent);border-color:var(--lx-accent)}
.lx-studio .lx-studio-btn[aria-pressed=true]{background:var(--lx-cream);color:var(--lx-sun);border-color:currentColor}
.lx-studio .lx-studio-btn[data-tone=primary]{background:var(--lx-accent);color:var(--lx-surface);border-color:transparent;font-weight:600}
.lx-studio .lx-studio-btn[data-tone=danger]{color:var(--lx-danger)}
.lx-studio button:disabled{opacity:.52}
.lx-studio .lx-studio-field{display:grid;gap:6px;font-weight:550;font-size:13px;color:var(--lx-muted)}
.lx-studio input,.lx-studio textarea,.lx-studio select{box-sizing:border-box;width:100%;min-height:44px;max-width:100%;border:1px solid var(--lx-line);border-radius:12px;padding:10px 11px;color:var(--lx-ink);background:var(--lx-bg);font:400 16px/1.55 var(--lx-sans)}
.lx-studio textarea{resize:vertical;min-height:132px;line-height:1.8}
.lx-studio textarea:focus-visible{outline:2px solid var(--lx-accent);outline-offset:2px}
.lx-studio-search input{flex:1 1 98px}
.lx-page .lx-studio:not([data-lianxi-studio=closed]) .lx-studio-nav button{flex-direction:row;min-height:44px;gap:5px;padding:7px 3px}
.lx-studio:not([data-lianxi-studio=closed]) .lx-studio-nav span{flex-direction:row;align-items:center}
.lx-studio-search [aria-expanded=true]{background:var(--lx-accent-soft);color:var(--lx-accent)}
.lx-studio-brief{line-height:1.5;font-size:13px;color:var(--lx-muted);margin:0}
.lx-studio form.lx-studio-search input{min-width:0}
@media(prefers-reduced-motion:no-preference){
  .lx-studio-search[data-filters]{animation:lx-skill-enter .16s ease-out}
}
@container studio (max-width:350px){
  .lx-studio:not([data-lianxi-studio=closed]) .lx-studio-nav .lx-glyph{display:none}
  .lx-studio:not([data-lianxi-studio=closed]) .lx-studio-nav button{font-size:13px}
  .lx-studio form.lx-studio-search{gap:6px}
  .lx-studio form.lx-studio-search button{flex:0 0 44px}
}
.lx-studio-results,.lx-studio-pager{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;min-width:0;font-size:13px;color:var(--lx-muted);font-variant-numeric:tabular-nums}
.lx-studio-pager{justify-content:center;padding-top:8px;border-top:1px solid var(--lx-line)}
.lx-studio-pager span{flex:1;text-align:center;min-width:44px}
.lx-studio .lx-studio-pager button{padding-inline:10px}
.lx-studio form.lx-studio-search{margin:0}
.lx-studio-search select{flex:1 1 110px;text-overflow:ellipsis}
.lx-studio-list{display:grid;gap:9px;list-style:none;padding:0;margin:0}
.lx-studio .lx-studio-entry{display:flex;flex-direction:column;gap:10px;width:100%;height:100%;text-align:start;color:var(--lx-ink);background:var(--lx-bg);border:1px solid var(--lx-line);border-radius:14px;padding:14px}
.lx-studio .lx-studio-entry:hover{border-color:var(--lx-accent)}
.lx-studio-entry strong{font-size:15px;line-height:1.45}
.lx-studio-excerpt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:13px;line-height:1.6;color:var(--lx-muted)}
.lx-studio-paper{padding:15px;margin:0;border-radius:14px;background:var(--lx-bg);line-height:1.85;font-size:15px;white-space:pre-wrap;overflow-wrap:anywhere}
.lx-studio-list[data-art=true]{grid-template-columns:repeat(auto-fill,minmax(min(118px,100%),1fr))}
.lx-studio-list[data-art=true] .lx-studio-entry{padding:7px}
.lx-studio-list img,.lx-studio-placeholder{display:grid;place-items:center;width:100%;aspect-ratio:1;object-fit:contain;background:var(--lx-soft);color:var(--lx-muted);border-radius:9px}
.lx-studio .lx-studio-image{display:block;position:relative;padding:0;background:var(--lx-bg);border:0;border-radius:14px;overflow:hidden;cursor:zoom-in}
.lx-studio-image img{display:block;width:100%;max-height:52dvh;object-fit:contain}
.lx-studio-image>.lx-glyph{position:absolute;inset:auto 10px 10px auto;box-sizing:content-box;background:var(--lx-glass);color:var(--lx-ink);padding:8px;border-radius:50%}
.lx-studio dialog.lx-studio-zoom{width:min(95vw,1450px);max-width:95vw;max-height:96dvh;border:none;margin:auto;padding:12px;border-radius:16px;background:var(--lx-surface);color:var(--lx-ink)}
.lx-studio-zoom::backdrop{background:var(--lx-scrim)}
.lx-studio-zoom img{display:block;width:100%;height:calc(94dvh - 88px);object-fit:contain;margin:0 auto 10px}
.lx-studio .lx-dialog-body{white-space:pre-wrap;max-height:48dvh;overflow:auto;overflow-wrap:anywhere}
.lx-studio .lx-dialog-actions{flex-wrap:wrap}
.lx-studio .lx-dialog-actions button{white-space:normal;overflow-wrap:anywhere}
@container studio (max-width:350px){
  .lx-studio .lx-studio-btn,.lx-studio .lx-studio-link{padding:9px}
  .lx-studio .lx-studio-search button[type=submit]{min-width:44px}
  .lx-studio-search button[type=submit] span{display:none}
  .lx-studio .lx-studio-actions>*{flex:1 1 auto}
  .lx-studio-nav span{flex-direction:column;align-items:center}
  .lx-note-info{gap:6px 13px}
  .lx-note-info>span:last-child{margin-inline-start:0;flex-basis:100%}
}
@container studio (min-width:450px){
  .lx-page .lx-studio-nav button{flex-direction:row;gap:8px;min-height:56px;font-size:14px}
  .lx-studio-inline{grid-template-columns:minmax(0,1fr) minmax(0,1.5fr)}
  .lx-studio-body[data-collection=gallery]{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center}
  .lx-studio-body[data-collection=gallery]>:not(.lx-studio-search){grid-column:1/-1}
}
@container studio (min-width:500px){
  .lx-studio-list[data-art=true]{grid-template-columns:repeat(4,minmax(0,1fr))}
}
.lx-voice-style{margin:2px 0 6px;padding:6px 9px;border-radius:5px;background:var(--lx-bg);border-left:2px solid var(--lx-mood-color);font-size:11.5px;color:var(--lx-ink)}

/* 对话框 */
.lx-dialog-backdrop{position:fixed;inset:0;background:var(--lx-scrim);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;z-index:40;padding:20px}
.lx-dialog{background:var(--lx-surface);border:1px solid var(--lx-line);border-top:3px solid var(--lx-danger);border-radius:10px;box-shadow:var(--lx-shadow);padding:20px;width:min(420px,92vw);display:flex;flex-direction:column;gap:10px}
dialog.lx-dialog{margin:auto;color:var(--lx-ink);max-width:calc(100vw - 32px)}
dialog.lx-dialog::backdrop{background:var(--lx-scrim);backdrop-filter:blur(3px)}
.lx-page .lx-dialog-actions button{min-height:44px}
.lx-dialog-title{margin:0;font-size:14.5px;font-weight:700}
.lx-dialog-body{margin:0;color:var(--lx-muted);font-size:12px;line-height:1.75}
.lx-dialog-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:4px}

.lx-preferences-intro{display:flex;align-items:center;gap:12px;position:relative;z-index:4}
.lx-preferences-intro-mark{flex:none;display:grid;place-items:center}
.lx-preferences-heading{color:var(--lx-ink)}
.lx-preferences-icon{display:block;flex:none}
.lx-preferences-search-wrap{position:relative;flex:1;margin-inline-start:auto;max-width:440px}
.lx-preferences-search {
  display: flex; align-items: center; gap: 10px; min-height: 43px; padding: 0 12px;
  border: 1px solid var(--lx-line); border-radius: 13px;
  background: var(--lx-card); color: var(--lx-muted);
}
.lx-preferences-search:focus-within { border-color: var(--lx-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--lx-accent) 14%, transparent); }
.lx-preferences-search input { width: 100%; min-width: 0; padding: 10px 0; border: 0; outline: 0; background: transparent; color: var(--lx-ink); font: inherit; font-size: 13px; }
.lx-preferences-search input::placeholder { color: var(--lx-muted); opacity: .85; }
.lx-preferences-clear { flex: 0 0 auto; width: 24px; height: 24px; border: 0; border-radius: 8px; background: var(--lx-soft); color: var(--lx-muted); cursor: pointer; font-size: 17px; line-height: 1; }
.lx-preferences-results { position: absolute; top: calc(100% + 6px); left: 0; right: 0; max-height: min(300px, 48vh); overflow: auto; padding: 5px; border: 1px solid var(--lx-line); border-radius: 14px; background: var(--lx-card); box-shadow: 0 15px 36px var(--lx-line); }
.lx-preferences-result { display: flex; width: 100%; align-items: center; gap: 10px; padding: 10px; border: 0; border-radius: 10px; background: transparent; color: var(--lx-ink); text-align: left; cursor: pointer; }
.lx-preferences-result:hover, .lx-preferences-result:focus-visible { outline: 0; background: var(--lx-soft); }
.lx-preferences-result > span:nth-child(2) { flex: 1; min-width: 0; }
.lx-preferences-result-path { color: var(--lx-muted); font-size: 11px; }
.lx-preferences-no-results { margin: 0; padding: 13px 12px; color: var(--lx-muted); font-size: 13px; }
/* 相册仅在打开时加载其他场景的首帧。短屏为操作区留出空间。 */
.lx-gallery{border:0;padding:0;width:min(552px,94vw);max-width:96vw;max-height:94dvh;background:var(--lx-card);color:var(--lx-ink);border-radius:25px;box-shadow:var(--lx-deep-shadow);overflow:auto;overscroll-behavior:contain}
.lx-gallery::backdrop{background:var(--lx-scrim)}
.lx-gallery-sheet{--lx-film-height:min(55dvh,max(120px,94dvh - 322px));display:flex;flex-direction:column;gap:13px;padding:15px 19px 19px}
.lx-gallery-head,.lx-gallery-head strong,.lx-gallery-choices{display:flex;align-items:center;gap:9px}
.lx-gallery-head strong{font-size:16px;margin-inline-end:auto}.lx-gallery-head>span{color:var(--lx-muted);font-size:12px}
.lx-gallery-picture{position:relative;display:flex;justify-content:center;align-items:center;background:linear-gradient(140deg,var(--lx-snow),var(--lx-mist));border-radius:16px;overflow:hidden}
.lx-gallery .lx-scene-full{position:relative;display:block;flex:none;width:min(100%,calc(var(--lx-film-height)*2/3));aspect-ratio:2/3;background:var(--lx-soft);padding:0;border:0;cursor:grab}
.lx-gallery .lx-scene-full:not([data-scene="03"]):not([data-scene="10"]){aspect-ratio:9/16;max-width:calc(var(--lx-film-height)*9/16)}
.lx-gallery .lx-scene-full[data-scene="10"]{width:min(100%,calc(var(--lx-film-height)*6/5));aspect-ratio:6/5}
.lx-gallery .lx-scene-full .lx-portrait-img{max-height:none;max-width:none}
.lx-scene-title{display:flex;align-items:center;gap:6px;justify-content:space-between;margin-top:1px}
.lx-scene-title strong{font:700 18px/1.5 var(--lx-serif);color:var(--lx-ink);letter-spacing:.05em}
.lx-scene-title span{font:400 12px/1.4 var(--lx-sans);color:var(--lx-muted)}
.lx-gallery .lx-clip-retry,.lx-portrait .lx-clip-retry{padding:8px 12px;min-height:44px;border:0;border-radius:12px;background:var(--lx-soft);color:var(--lx-accent);font:600 13px/1.3 var(--lx-sans);cursor:pointer}
.lx-portrait .lx-clip-retry{position:absolute;z-index:3;bottom:68px;right:12px;background:var(--lx-card)}
@media(prefers-reduced-motion:no-preference){.lx-clip-retry{animation:lxStatusReveal .16s ease;transition:transform .14s}.lx-clip-retry:active{transform:scale(.97)}}
.lx-preview-row{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}
.lx-preview-row button{display:flex;align-items:center;justify-content:center;gap:5px;font:550 13px var(--lx-sans);background:var(--lx-soft);color:var(--lx-accent);padding:7px 2px;min-height:44px;border:0;border-radius:11px}
.lx-preview-row button:is(:hover,[data-playing=true]){background:var(--lx-accent);color:var(--lx-white)}
.lx-gallery .lx-motion{display:inline-flex;align-items:center;gap:4px}
.lx-preview-row button:disabled,.lx-gallery .lx-motion:disabled{opacity:.66;cursor:default}
.lx-gallery .lx-motion[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--lx-accent-hi)}
@media(max-height:780px){.lx-gallery .lx-gallery-sheet{gap:10px}}
@media(max-width:384px){
  .lx-gallery .lx-gallery-head{gap:6px}
  .lx-gallery .lx-gallery-head strong{font-size:14px;gap:5px}
  .lx-gallery .lx-gallery-head>span{font-size:11px}
  .lx-gallery .lx-scene-title strong{font-size:16px}
  .lx-gallery .lx-preview-row button{font-size:12px;gap:3px}
  .lx-gallery .lx-thumbs{gap:4px}
  .lx-gallery .lx-thumbs button{border-radius:6px}
}
@media(max-width:330px){.lx-gallery .lx-gallery-head strong svg,.lx-gallery .lx-preview-row button svg{display:none}}
@container lxFace (max-width:410px){
  .lx-live-time time,.lx-live-time .lx-live-separator{display:none}
  .lx-live-time{padding:8px 10px}
  .lx-face-hud .lx-encore{padding:6px 9px;gap:4px}
  .lx-story .lx-portrait .lx-face-hud{padding:12px 14px;gap:6px}
}
@container lxFace (max-width:340px){
  .lx-face-hud .lx-face-mood-pill{display:none}
  .lx-story .lx-portrait .lx-live-time{max-width:42%;font-size:11px;gap:5px}
}


.lx-gallery .lx-gallery-picture .lx-icon-button{position:absolute;left:9px;background:var(--lx-glass);border:0;color:var(--lx-ink)}
.lx-gallery .lx-gallery-picture .lx-icon-button:last-child{left:auto;right:9px}
.lx-thumbs{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(44px,60px);gap:6px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin;scroll-snap-type:x proximity;padding:4px;margin:-4px}
.lx-thumbs button{padding:0;border:0;overflow:hidden;display:block;aspect-ratio:4/5;border-radius:9px;background:var(--lx-soft);scroll-snap-align:center}
.lx-gallery-choices button{min-height:44px}
.lx-thumbs img{display:block;width:100%;height:100%;object-fit:cover;object-position:center 15%}
.lx-thumbs [data-art="09"] img{object-position:center 55%}
.lx-thumbs [data-art="10"] img{object-position:left center}
.lx-thumbs [aria-pressed=true]{outline:2px solid var(--lx-accent);outline-offset:2px}
.lx-gallery-choices>*{flex:1;font-size:13px!important;padding-inline:5px}
.lx-gallery-choices .lx-light-act[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--lx-accent-hi)}
.lx-gallery-sheet:has(.lx-gallery-tabs){--lx-film-height:min(54dvh,max(130px,94dvh - 430px));gap:9px}
.lx-gallery-sheet:has(.lx-custom-bar){--lx-film-height:min(38dvh,max(130px,94dvh - 530px))}
.lx-gallery button{min-height:44px;min-width:44px}
.lx-gallery .lx-gallery-picture .lx-scene-full[data-scene^="cp_"]{width:100%;max-width:none;height:var(--lx-film-height);aspect-ratio:auto;cursor:default}
.lx-gallery .lx-custom-media{object-fit:contain}
.lx-portrait .lx-picture-layer[data-pic^="cp_"],.lx-page [data-cameo^="cp_"] .lx-cameo-picture{top:0;height:100%;aspect-ratio:auto;transform:none}
.lx-custom-media{object-fit:cover}
.lx-scene-title strong{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lx-scene-title>:last-child:not(strong){max-width:54%;flex:none}
.lx-gallery-tabs{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px}
.lx-gallery-filter{display:flex;gap:3px;padding:3px;border-radius:13px;background:var(--lx-soft)}
.lx-gallery-tabs .lx-gallery-filter button{border:0;color:var(--lx-muted)}
.lx-gallery-tabs .lx-gallery-filter button[aria-pressed=true]{color:var(--lx-accent);background:var(--lx-card);box-shadow:var(--lx-shadow)}
.lx-gallery-tabs button,.lx-custom-slots button{flex:auto;padding:4px 7px;border-radius:10px;border:1px solid var(--lx-line);background:var(--lx-soft);color:var(--lx-ink);font-size:13px;font-weight:600}
.lx-gallery-tabs [data-lianxi-custom-import]{padding-inline:11px;color:var(--lx-white);background:var(--lx-accent);border:0}
.lx-custom-bar{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;padding:9px 12px;border-radius:13px;background:var(--lx-soft)}
.lx-custom-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:space-between}
.lx-custom-slots{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));width:100%;gap:5px}
.lx-custom-slots button{background:var(--lx-card);font-size:12px;font-weight:500;padding:4px}
.lx-custom-slots button[aria-pressed=true]{background:var(--lx-accent);color:var(--lx-white);border-color:var(--lx-accent)}
.lx-custom-row .lx-light-act{background:none;padding:7px;font-size:13px}
.lx-custom-row .lx-danger-act{margin-inline-start:auto}
@media(max-width:520px){
  .lx-gallery-sheet:has(.lx-custom-bar){--lx-film-height:min(34dvh,max(128px,94dvh - 558px));padding:12px 14px}
  .lx-custom-slots{grid-template-columns:repeat(3,minmax(0,1fr))}
  .lx-gallery-tabs button{padding-inline:3px;font-size:12px}
  .lx-gallery-sheet>.lx-sub{font-size:11px}
}
@media(max-width:360px){.lx-gallery-tabs svg,.lx-gallery-filter span{display:none}}
@media(max-height:700px){
  .lx-gallery-choices{position:sticky;bottom:0;z-index:2;background:var(--lx-card);padding-block:6px;margin-block:-6px}
}
@media(prefers-reduced-motion:no-preference){
  .lx-gallery[open],.lx-custom-bar,.lx-gallery .lx-portrait-breath,.lx-gallery .lx-notice,.lx-self-blank-box,.lx-custom-media{animation:lxFadeIn .18s ease-out}
  .lx-shell .lx-gallery button,.lx-portrait .lx-glass-button{transition:transform .14s,opacity .14s}
  .lx-gallery button:active:not(:disabled),.lx-portrait .lx-glass-button:active{transform:scale(.97)}
}
.lx-thumb-badge{position:absolute;right:3px;bottom:3px;padding:1px 4px;border-radius:5px;background:var(--lx-scrim);color:var(--lx-card);font-size:10px;line-height:1.2}
.lx-thumbs button{position:relative}
.lx-thumb-video-ph{display:grid;place-items:center;width:100%;height:100%;background:linear-gradient(135deg,var(--lx-accent-soft),var(--lx-sky));color:var(--lx-accent);font-size:11px;font-weight:600}
.lx-self-blank-box{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:12px;background:var(--lx-soft);border:1px dashed var(--lx-line);margin-top:8px}
.lx-self-blank-meta{display:grid;gap:4px;flex:1;min-width:min(100%,210px)}
.lx-shell .lx-danger-act{color:var(--lx-danger)}
.lx-experience-summary{padding:var(--lx-padding);background:linear-gradient(120deg,var(--lx-surface) 20%,var(--lx-sheen));isolation:isolate;overflow:hidden}
.lx-experience-summary p{margin:0;overflow-wrap:anywhere}
.lx-experience-title-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:5px}
.lx-experience-summary-title{display:flex;align-items:center;gap:9px;color:var(--lx-ink);font-weight:650;font-size:15px}
.lx-experience-summary-title .lx-glyph{color:var(--lx-accent)}
.lx-experience-summary .lx-experience-summary-reason{font-size:15px;line-height:1.75;margin:12px 0 6px}
.lx-experience-summary-expression{color:var(--lx-muted);font-size:13px;line-height:1.75}
.lx-experience-summary-time{color:var(--lx-muted);font-size:11px}
.lx-experience-summary>.lx-blossom{position:absolute;width:104px;height:104px;opacity:.1;right:-21px;bottom:-32px;transform:rotate(-24deg);z-index:-1}
.lx-deck-nav{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);align-items:stretch;border-bottom:1px solid var(--lx-line);gap:4px}
.lx-deck-nav .lx-deck-btn{position:relative;min-height:50px;padding:10px 6px 13px;font-size:14px;font-weight:500;line-height:1.25;color:var(--lx-muted);border-radius:12px 12px 0 0}
.lx-deck-nav .lx-deck-btn[aria-selected=true]{color:var(--lx-accent);font-weight:650}
.lx-deck-nav .lx-deck-btn[aria-selected=true]:after{position:absolute;content:"";height:3px;bottom:-1px;left:13%;right:13%;border-radius:3px;background:linear-gradient(90deg,var(--lx-accent-hi),var(--lx-orchid))}
.lx-rings{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));text-align:center;gap:4px;padding:21px 10px 18px}
.lx-ring{--lx-ring-color:var(--lx-accent-hi);display:grid;align-items:center;justify-items:center;gap:8px}
.lx-ring:nth-child(2){--lx-ring-color:var(--lx-blue)}
.lx-ring:nth-child(3){--lx-ring-color:var(--lx-sun)}
.lx-ring:nth-child(4){--lx-ring-color:var(--lx-rose)}
.lx-ring-dial{width:clamp(58px,12.5cqi,84px);max-width:98%;aspect-ratio:1;position:relative;display:grid;place-items:center}
.lx-ring-svg{width:100%;height:100%;position:absolute;inset:0;transform:rotate(-90deg);fill:none;stroke-width:3.1;stroke-linecap:round}
.lx-ring-trk{stroke:color-mix(in srgb,var(--lx-ring-color) 13%,var(--lx-surface))}
.lx-ring-arc{stroke:var(--lx-ring-color);transition:stroke-dasharray .65s ease}
.lx-ring-val{font-weight:650;letter-spacing:-.5px;font-size:clamp(14px,2.8cqi,19px);z-index:1}
.lx-ring-val small{font-size:.66em;font-weight:500;margin-left:1px}
.lx-ring-key{color:var(--lx-muted);font-size:13px}
.lx-section{display:flex;flex-direction:column;gap:12px;padding:var(--lx-padding);overflow-wrap:anywhere}
.lx-section-title{display:flex;align-items:center;gap:8px;font-size:16px;line-height:1.5;font-weight:650;letter-spacing:.01em;color:var(--lx-ink);margin:0}
.lx-section-title>.lx-glyph{color:var(--lx-accent)}
.lx-section-title>.lx-badge,.lx-section-title>.lx-sub{margin-left:auto}
.lx-dashboard .lx-bars{gap:12px;margin:4px 0 8px}
.lx-dashboard .lx-bar-row{grid-template-columns:62px minmax(0,1fr) 44px;gap:13px}
.lx-dashboard .lx-bar-label,.lx-dashboard .lx-bar-value,.lx-dashboard .lx-meter-label{font-size:13px}
.lx-dashboard .lx-bar-label{display:inline-flex;align-items:center;gap:9px}
.lx-dashboard .lx-bars .lx-bar-label:before{content:"";width:8px;height:8px;border-radius:50%;flex:none;background:var(--lx-dim,var(--lx-accent-hi))}
.lx-dashboard .lx-bar-track,.lx-dashboard .lx-bipolar{height:7px;border-radius:12px;background:var(--lx-soft)}
.lx-dashboard .lx-bars .lx-bar-track{background:color-mix(in srgb,var(--lx-dim,var(--lx-accent-hi)) 10%,var(--lx-card))}
.lx-dashboard .lx-bar-fill,.lx-dashboard .lx-bipolar-fill{border-radius:10px}
.lx-dashboard .lx-bars .lx-bar-fill{background:var(--lx-dim,var(--lx-accent-hi))}
.lx-dashboard .lx-bar-value{font-family:inherit;color:var(--lx-muted);font-weight:500}
.lx-dashboard .lx-stat-value,.lx-dashboard .lx-card-value{font-family:inherit}
.lx-dashboard .lx-stat-label,.lx-dashboard .lx-stat-value,.lx-dashboard .lx-sub,.lx-page .lx-row-label{font-size:13.5px}
.lx-page .lx-row-hint{font-size:12px;line-height:1.7}
.lx-page .lx-select,.lx-page .lx-text,.lx-page .lx-input,.lx-page .lx-button,.lx-page .lx-btn{border-radius:10px;min-height:35px;max-width:100%;font-size:13px}
.lx-page .lx-prose,.lx-page .lx-notice,.lx-page .lx-chip,.lx-page .lx-voice-style{border-radius:10px;font-size:12.5px}
.lx-page .lx-fold{border-radius:16px;overflow:hidden}
.lx-page .lx-fold>.lx-section-title{font-size:14px;padding:15px 18px}
.lx-page .lx-fold-body{padding:14px 18px}
.lx-work-cover{isolation:isolate;overflow:hidden;border:1px solid var(--lx-surface);display:flex;align-items:center;min-height:238px;background:var(--lx-snow)}
.lx-work-cover .lx-work-art{position:absolute;inset:0 0 0 auto;width:62%;height:100%;border:0;background:transparent;overflow:hidden;padding:0}
.lx-cameo-picture{--lx-crop:37%;position:absolute;display:block;width:100%;aspect-ratio:2/3;top:var(--lx-crop);left:0;transform:translateY(calc(-1 * var(--lx-crop)));pointer-events:none}
[data-cameo]:not([data-cameo="03"]) .lx-cameo-picture{aspect-ratio:9/16}
.lx-work-art[data-cameo="07"] .lx-cameo-picture{--lx-crop:8%}
.lx-work-art[data-cameo="09"] .lx-cameo-picture{--lx-crop:52%}
.lx-preferences-intro-mark .lx-cameo-picture{--lx-crop:5%}
.lx-preferences-intro-mark[data-cameo="09"] .lx-cameo-picture{--lx-crop:52%}
.lx-work-art:active,.lx-preferences-intro-mark:active{filter:brightness(1.07)}
.lx-work-cover:after{position:absolute;content:"";inset:0;pointer-events:none;background:linear-gradient(90deg,var(--lx-snow) 39%,transparent 79%)}
.lx-work-content{position:relative;z-index:1;padding:clamp(22px,5cqi,50px);max-width:56%}
.lx-work-content h2,.lx-preferences-intro .lx-preferences-heading{font:700 clamp(24px,3.7cqi,34px)/1.4 var(--lx-serif);letter-spacing:.035em;margin:8px 0}
.lx-work-content p{font-size:14px;max-width:25em;margin:0;line-height:1.85;color:var(--lx-muted)}
.lx-work-tag{display:flex;gap:7px;align-items:center;color:var(--lx-accent);font-weight:550}
.lx-work-note{display:flex;gap:12px;align-items:center;color:var(--lx-muted);padding:9px 0;font-size:14px}
.lx-work-note .lx-glyph{color:var(--lx-accent)}
.lx-work-control .lx-row{padding:0}.lx-work-control .lx-row-label{font-size:16px;font-weight:600}
.lx-work-grid{display:grid;gap:var(--lx-gap);align-items:stretch}
.lx-work .lx-rings{border:none;padding:0;background:transparent;box-shadow:none}
.lx-work .lx-topbar{margin-top:auto}
.lx-quiet-fail{font-size:13px;color:var(--lx-danger);margin:0}

/* 分区按可用栏宽排列。窄右栏不依赖设备宽度，也不会出现横向页面滚动。 */
.lx-page .lx-deck-pane,.lx-page .lx-deck-pane *{min-width:0}
.lx-page .lx-deck-pane>.lx-section{min-width:0}
.lx-page .lx-meter{grid-template-columns:minmax(50px,80px) minmax(0,1fr) 40px}
.lx-page .lx-stat-line{flex-wrap:wrap}
.lx-page .lx-bar-label,.lx-page .lx-stat-label,.lx-page .lx-row-label,.lx-page .lx-sub{overflow-wrap:anywhere}
.lx-page .lx-deck-pane .lx-row{gap:14px}
.lx-page .lx-deck-pane .lx-switch{min-width:44px}
.lx-page .lx-button:not(:disabled):hover,.lx-page .lx-btn:not(:disabled):hover{filter:brightness(.98)}
.lx-page .lx-dialog{max-height:85dvh;overflow:auto}
.lx-page .lx-fold-body{overflow-wrap:anywhere}
.lx-page .lx-preferences-intro-mark{position:relative;padding:0;border-radius:50%;width:58px;height:58px;border:2px solid var(--lx-card);background:var(--lx-soft);overflow:hidden;box-shadow:var(--lx-shadow)}
.lx-page .lx-preferences-intro-mark img{height:100%;width:100%;object-fit:cover}
.lx-page .lx-preferences-heading{margin:2px 0;font-size:23px;letter-spacing:.045em}
.lx-page .lx-preferences-search{border-radius:16px}
.lx-page .lx-preferences-result{font-size:14px;cursor:pointer}
.lx-page .lx-preferences-results{z-index:11;max-height:min(46dvh,398px);overflow:auto}
.lx-preferences .lx-section[data-lianxi-group]{scroll-margin-top:26px}
.lx-preferences .lx-section[data-lianxi-group]:focus{outline:2px solid var(--lx-accent-hi);outline-offset:2px}
.lx-page .lx-section .lx-swatches{flex-wrap:wrap}
@container lx (min-width:780px){
  .lx-dashboard{grid-template-columns:minmax(308px, .85fr) minmax(415px,1.24fr);gap:clamp(20px,2.2cqi,32px)}
  .lx-story{position:sticky;top:16px}
  .lx-portrait-frame{aspect-ratio:1/.98}
  .lx-story .lx-face-actions{padding:17px 13px 20px}
  .lx-story .lx-face-hud{padding:20px 24px 18px}
  .lx-portrait-frame .lx-glass-top{left:20px;right:20px;top:20px}
  .lx-dashboard .lx-detail{gap:20px}
  .lx-dashboard .lx-deck-pane{gap:20px}
  .lx-work-grid{grid-template-columns:1fr 1fr}
  .lx-work-cover{min-height:276px}
  .lx-work .lx-rings .lx-ring-dial{width:68px}
  .lx-work-note{padding-block:13px}
  .lx-work-control .lx-row{padding:4px 6px}

}
@container lx (min-width:1010px){
  .lx-dashboard .lx-deck-pane[data-lianxi-pane=vitals]:not([hidden]){display:grid;grid-template-columns:1fr 1fr;align-items:start}
  .lx-dashboard .lx-rings,.lx-dashboard [data-lianxi-emotions]{grid-column:1/-1}
  .lx-dashboard [data-lianxi-clock],.lx-dashboard [data-lianxi-loop]{height:100%;padding:20px}
  .lx-dashboard .lx-rings{padding-block:23px}
  .lx-dashboard .lx-meter{grid-template-columns:58px minmax(32px,1fr) 38px}
  .lx-story .lx-portrait-frame{aspect-ratio:1/.94}
}
/* 平板宽度下让形象和详情并排，花廊的头顶和尾鳍可以同时触及。 */
@container lx (min-width:620px) and (max-width:779px){
  .lx-dashboard{grid-template-columns:minmax(278px,.94fr) minmax(300px,1.06fr)}
  .lx-detail .lx-rings{padding:16px 5px}
  .lx-detail .lx-ring-key{font-size:12px}
  .lx-deck-nav .lx-deck-btn{gap:5px;padding:8px 2px 12px;font-size:13px;min-height:44px}
}
@container lx (min-width:490px) and (max-width:619px){
  .lx-story .lx-portrait-frame{aspect-ratio:1/.89}
  .lx-story .lx-face-actions .lx-mini-btn{flex-direction:row;gap:10px}
}
@container lx (max-width:365px){.lx-shell-nav-item .lx-glyph{display:none}}
@container lx (max-width:720px){
  .lx-shell-top{grid-template-columns:1fr auto;gap:16px;padding:18px var(--lx-gutter)}
  .lx-page [data-lianxi-group=budget] :is(.lx-input,.lx-select){min-height:44px;font-size:16px}
  .lx-shell-nav{grid-row:2;grid-column:1/-1;width:100%;border-radius:20px;padding:4px}
  .lx-shell .lx-shell-nav-item{flex:1;min-height:44px;gap:4px;padding:8px 2px;border-radius:15px;text-wrap:nowrap}
  .lx-shell .lx-shell-extra .lx-icon-button{width:44px;height:44px}
  .lx-page .lx-studio :is(input,textarea,select){font-size:16px}
  .lx-shell-extra{gap:14px}
  .lx-signature h1{font-size:22px}
  .lx-signature img{width:37px;height:37px}
  .lx-page .lx-work-cover{min-height:214px}
  .lx-work-cover .lx-work-art{width:77%;right:-16%}
  .lx-work-cover .lx-work-art[data-cameo="09"]{right:-4%}
  .lx-work-content{max-width:64%}
}
@container lx (max-width:480px){
  .lx-deck-nav .lx-deck-btn{gap:5px;padding:8px 2px 12px;font-size:13px;min-height:44px}
  .lx-deck-nav .lx-deck-btn>.lx-glyph{width:15px;height:15px}
  .lx-detail .lx-ring-key,.lx-work .lx-ring-key{font-size:12px}
  .lx-detail .lx-rings{padding:15px 5px}
  .lx-dashboard,.lx-story,.lx-detail,.lx-deck-pane{gap:13px}
  .lx-section,.lx-experience-summary{padding:16px}
  .lx-work-cover{min-height:190px}
  .lx-work-content{padding:16px}
  .lx-work-content h2{font-size:22px}
  .lx-work-content p{font-size:13px}
  .lx-work-cover:after{background:linear-gradient(90deg,var(--lx-snow) 40%,transparent 87%)}
  .lx-topbar{font-size:11px;gap:12px}
  .lx-topbar>span{gap:4px}
  .lx-dashboard .lx-section-title{font-size:15px}
  .lx-page .lx-preferences-heading{font-size:19px}
  .lx-page .lx-preferences-intro-mark{width:46px;height:46px}
}
@container lx (max-width:330px){
  .lx-deck-nav .lx-glyph{display:none}
  .lx-deck-nav .lx-deck-btn{font-size:12px}
  .lx-glass-top{left:10px;right:10px;top:10px}
  .lx-glass-top .lx-tools{gap:4px}
  .lx-live-time{padding:7px 9px;gap:4px;font-size:11px}
  .lx-face-hud{padding:12px}
  .lx-face-actions{padding:10px 6px}
  .lx-mini-btn i{width:35px;height:35px;border-radius:13px}
  .lx-feeling{gap:5px}
  .lx-face-caption{font-size:19px}
  .lx-page .lx-topbar{gap:6px}.lx-topbar .lx-glyph{display:none}
  .lx-gallery-sheet{padding:12px}
}
@container lx (max-width:275px){
  .lx-shell-nav-item .lx-glyph,.lx-live-time .lx-glyph,.lx-face-hud .lx-blossom,.lx-preferences-intro-mark{display:none}
  .lx-face-hud{gap:4px}
  .lx-face-mood-pill{padding:2px 6px;font-size:11px}
  .lx-section,.lx-experience-summary{padding:13px}
  .lx-page .lx-meter{grid-template-columns:50px minmax(18px,1fr) 36px}
  .lx-deck-label{overflow-wrap:anywhere}
}
/* 设置目录和详情共用表单，侧栏宽度决定排布。 */
.lx-shell[data-lianxi-view=settings] .lx-signature small{font-size:12px;letter-spacing:.17em;margin-top:2px}
.lx-shell[data-lianxi-view=settings] .lx-signature h1{font-size:21px;line-height:1.28;letter-spacing:.12em}
.lx-shell[data-lianxi-view=settings] .lx-shell-extra .lx-icon-button{width:44px;height:44px}
.lx-shell[data-lianxi-view=settings] .lx-conn,.lx-page.lx-preferences .lx-sub{font-size:13px}
.lx-preferences .lx-row-label{font-size:14px}
.lx-page .lx-preferences-heading{font-size:21px}
.lx-preferences .lx-pref-value,.lx-preferences .lx-pref-category-title{color:color-mix(in srgb,var(--lx-muted),var(--lx-ink) 19%)}
.lx-preferences .lx-preferences-search{min-height:46px;border-radius:15px}
.lx-preferences .lx-preferences-search input{font-size:16px;min-height:44px;padding:8px 0;outline:none}
.lx-preferences-search input::-webkit-search-cancel-button{display:none}
.lx-preferences .lx-preferences-clear{width:44px;height:44px;margin-inline-end:-11px;background:transparent;font-size:20px}
.lx-preferences .lx-preferences-result{min-height:44px;text-align:start;overflow-wrap:anywhere}
.lx-preferences .lx-preferences-intro-mark{width:46px;height:46px;border-radius:15px}
.lx-pref-layout{display:grid;align-items:start;gap:clamp(16px,2cqi,26px)}
.lx-pref-menu,.lx-pref-editor,.lx-guide-page{min-width:0;overflow-wrap:anywhere}
.lx-pref-layout>.lx-pref-editor[hidden]{display:none}
.lx-guide-page>header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:7px}
.lx-guide-page h3{font-size:17px;font-weight:650;color:var(--lx-ink);margin:0}
.lx-guide-page .lx-guide-links{background:var(--lx-card);border:1px solid var(--lx-line);border-radius:18px;box-shadow:var(--lx-shadow)}
.lx-shell button.lx-guide-back{min-height:44px;min-width:44px;padding:6px;display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;color:var(--lx-accent);border-radius:12px;font-size:14px;font-weight:600}
.lx-shell-main>.lx-guide-back{margin-bottom:8px}
.lx-guide-page:focus{outline:none}
.lx-pref-menu [data-lianxi-settings-restricted]{padding:10px 12px;border-radius:12px;background:var(--lx-card)}
.lx-pref-menu [data-lianxi-guide][aria-expanded=true]{background:var(--lx-accent-soft)}
.lx-guide-links button:disabled{opacity:.65}
.lx-shell button[data-lianxi-guide]{display:flex;align-items:center;gap:9px;width:100%;min-height:44px;padding:8px 10px;background:transparent;color:var(--lx-accent);font-size:14px;font-weight:600;border:0;border-radius:12px}
.lx-shell button[data-lianxi-guide]>.lx-glyph:last-child{margin-inline-start:auto}
.lx-guide-links{display:grid;grid-template-columns:minmax(0,1fr)}
.lx-shell .lx-guide-links button{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:10px;align-items:center;text-align:start;background:var(--lx-card);color:var(--lx-accent);border:0;border-radius:0;padding:11px;min-height:44px}
.lx-guide-links button:first-child{border-radius:15px 15px 0 0}
.lx-guide-links button:last-child{border-radius:0 0 15px 15px}
.lx-shell .lx-guide-links button+button{border-top:1px solid var(--lx-line)}
.lx-shell .lx-guide-links span{display:grid;grid-template-columns:minmax(0,1fr);gap:3px;color:var(--lx-ink);font-size:14px;overflow-wrap:anywhere}
.lx-guide-links small{font-weight:400;color:var(--lx-muted);font-size:13px;line-height:1.5}
@media(hover:hover){.lx-shell :is(.lx-guide-links button,button[data-lianxi-guide]):hover{background:var(--lx-soft)}}
@media(prefers-reduced-motion:no-preference){
  .lx-guide-links,.lx-guide-page>header,.lx-shell-main>.lx-guide-back{animation:lxFadeIn .17s ease-out}
  .lx-guide-links button,.lx-shell .lx-guide-back,.lx-pref-editor :is(.lx-light-act,.lx-primary,.lx-icon-button){transition:transform .14s,opacity .14s}
  .lx-guide-links button:active:not(:disabled),.lx-shell .lx-guide-back:active,.lx-pref-editor :is(.lx-light-act,.lx-primary):active:not(:disabled){transform:scale(.98)}
}
.lx-pref-editor:focus{outline:none}
.lx-pref-editor [hidden],.lx-pref-links[hidden]{display:none!important}
.lx-pref-editor>.lx-notice{margin:0 0 12px}
.lx-pref-detail-bar{display:none}
.lx-pref-detail-bar[data-guide-detail=true]{display:flex;justify-content:space-between;gap:10px;margin-bottom:8px}
.lx-page .lx-pref-detail-bar[data-guide-detail=true] button{width:auto;min-width:44px;color:var(--lx-accent);font-weight:600;gap:4px;font-size:14px}
.lx-pref-quick{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:6px}
.lx-page .lx-pref-tile,.lx-page .lx-pref-link,.lx-page .lx-pref-category-title,.lx-pref-detail-bar button{
  appearance:none;border:0;background:transparent;color:var(--lx-ink);text-align:start;
  display:flex;align-items:center;gap:11px;padding:0;width:100%;min-height:44px
}
.lx-page .lx-pref-tile{
  --pref-accent:var(--lx-accent);--pref-wash:var(--lx-accent-soft);
  display:grid;grid-template-columns:1fr auto;gap:8px 4px;padding:14px 15px;
  background:linear-gradient(145deg,var(--lx-surface) 20%,color-mix(in srgb,var(--pref-wash) 70%,var(--lx-surface)));
  border:1px solid color-mix(in srgb,var(--pref-accent) 15%,var(--lx-surface));border-radius:19px;box-shadow:var(--lx-shadow)
}
.lx-page .lx-pref-tile[data-lianxi-setting-link=budget]{--pref-accent:var(--lx-blue);--pref-wash:var(--lx-sky)}
.lx-pref-symbol{flex:none;display:grid;place-items:center;line-height:1;width:30px;height:30px;border-radius:10px;color:var(--lx-accent);background:var(--lx-soft)}
.lx-pref-tile .lx-pref-symbol{grid-area:1/1;width:35px;height:35px;border-radius:12px;color:var(--pref-accent);background:var(--pref-wash)}
.lx-pref-tile>.lx-glyph{grid-area:1/2;color:var(--pref-accent)}
.lx-pref-tile .lx-pref-name{grid-area:2/1/3/-1;font-size:16px;font-weight:650;line-height:1.35}
.lx-pref-value{grid-column:1/-1;display:block;line-height:1.5;color:var(--lx-muted);font-size:13px;margin-top:-4px}
.lx-pref-model{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lx-pref-model[data-connected=true]:before{content:"";display:inline-block;vertical-align:2px;background:var(--lx-mint);border-radius:50%;width:7px;height:7px;margin-inline-end:6px}
.lx-page .lx-pref-category-title{justify-content:space-between;color:var(--lx-muted);font-size:13px;font-weight:600;letter-spacing:.02em;padding:0 6px}
.lx-pref-category-title[aria-expanded=false]>.lx-glyph{transform:rotate(-90deg)}
.lx-pref-links{background:var(--lx-surface);border:1px solid var(--lx-line);border-radius:18px;padding:3px 8px;box-shadow:var(--lx-shadow)}
.lx-page .lx-pref-link{position:relative;border-radius:12px;padding:9px 6px;min-height:54px;font-size:15px;font-weight:500}
.lx-pref-link+.lx-pref-link:before{content:"";position:absolute;inset:0 8px auto 47px;border-top:1px solid var(--lx-line)}
.lx-pref-link>.lx-glyph{margin-inline-start:auto;color:var(--lx-muted);opacity:.75}
.lx-pref-link[data-lianxi-setting-link=emotion] .lx-pref-symbol{background:var(--lx-pink);color:var(--lx-rose)}
.lx-pref-link:is([data-lianxi-setting-link=windows],[data-lianxi-setting-link=embed],[data-lianxi-setting-link=backup]) .lx-pref-symbol{background:var(--lx-sky);color:var(--lx-blue)}
.lx-pref-link:is([data-lianxi-setting-link=search],[data-lianxi-setting-link=governance]) .lx-pref-symbol{background:var(--lx-green);color:var(--lx-mint)}
.lx-pref-link:is([data-lianxi-setting-link=image],[data-lianxi-setting-link=archive]) .lx-pref-symbol{background:var(--lx-cream);color:var(--lx-sun)}
@media (hover:hover){
  .lx-page .lx-pref-link:hover,.lx-pref-detail-bar button:hover{background:var(--lx-soft);color:var(--lx-accent)}
  .lx-page .lx-pref-tile:hover{border-color:var(--pref-accent)}
}
@container lx (min-width:760px){
  .lx-pref-layout{grid-template-columns:clamp(252px,29cqi,322px) minmax(0,1fr)}
  .lx-shell .lx-guide-page .lx-guide-links button{padding:17px 18px;gap:14px}
  .lx-pref-detail-bar[data-guide-detail=true] .lx-pref-jump{display:none}
  .lx-shell .lx-guide-page .lx-guide-links span{font-size:16px}
  .lx-guide-page .lx-guide-links small{font-size:14px}
  .lx-pref-menu{position:sticky;top:12px;max-height:calc(100dvh - 42px);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:3px 6px 12px 3px;margin:-3px -6px 0 -3px}
  .lx-pref-quick{gap:8px;grid-template-columns:1fr}
  .lx-page .lx-pref-tile{grid-template-columns:auto 1fr auto;gap:4px 12px;align-items:center;padding:12px 14px;border-radius:16px}
  .lx-pref-tile .lx-pref-symbol{grid-area:1/1/3/2;width:40px;height:40px}
  .lx-pref-tile .lx-pref-name{grid-area:1/2;font-size:15px}
  .lx-pref-tile .lx-pref-value{grid-area:2/2;font-size:12px;margin:0}
  .lx-pref-tile>.lx-glyph{grid-area:1/3/3/4}
  .lx-page .lx-pref-tile[aria-current=page]{box-shadow:inset 0 0 0 1px var(--pref-accent);border-color:var(--pref-accent);color:var(--pref-accent)}
  .lx-page .lx-pref-link{font-size:14px;min-height:44px;padding-block:5px}
  @media (pointer:fine){
    .lx-page .lx-pref-link,.lx-page .lx-pref-category-title{min-height:38px}
  }
  .lx-pref-menu .lx-pref-link .lx-pref-symbol{width:26px;height:26px;border-radius:8px}
  .lx-page .lx-pref-link+.lx-pref-link:before{inset-inline-start:43px}
  .lx-page .lx-pref-link[aria-current=page]{background:var(--lx-soft);color:var(--lx-accent);font-weight:650}
  .lx-pref-editor{position:sticky;top:12px}
  .lx-pref-editor .lx-model-panel :is(.lx-model-address,.lx-channel-bar[data-lianxi-channel-bar],.lx-model-presets .lx-row,.lx-row[data-lianxi-row=text]){
    display:grid;grid-template-columns:135px minmax(0,1fr);align-items:center;gap:12px
  }
  .lx-page .lx-model-panel>.lx-row .lx-row-label{max-width:none}
  .lx-pref-editor .lx-model-panel .lx-model-actions{display:flex;justify-content:flex-end;gap:10px}
  .lx-page .lx-pref-editor .lx-model-actions button{padding-inline:20px;min-width:125px}
  .lx-pref-editor .lx-model-presets{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px}
  .lx-pref-editor .lx-model-presets .lx-row{border:0;padding-block:0}
  .lx-pref-editor .lx-model-presets .lx-channel-actions{justify-content:flex-end}
  .lx-pref-editor .lx-model-panel .lx-row .lx-row-label{max-width:none}
  .lx-page .lx-pref-editor .lx-model-panel{gap:14px}
}
@container lx (max-width:759.99px){
  .lx-preferences .lx-preferences-intro-copy,.lx-preferences[data-editing=true] .lx-preferences-intro,.lx-preferences[data-editing=true] .lx-pref-menu,.lx-preferences[data-editing=false] .lx-pref-editor{display:none}
  .lx-preferences .lx-preferences-search-wrap{max-width:none}
  .lx-page .lx-pref-link{min-height:48px;padding-block:7px}
  .lx-page .lx-pref-tile{grid-template-columns:auto minmax(0,1fr) auto;padding:12px;gap:8px}
  .lx-pref-tile .lx-pref-symbol{width:30px;height:30px;border-radius:10px}
  .lx-pref-tile .lx-pref-name{grid-area:1/2;font-size:15px}
  .lx-pref-tile>.lx-glyph{grid-area:1/3}
  .lx-pref-tile .lx-pref-value{margin:0}
  .lx-pref-menu button[data-lianxi-guide]{background:var(--lx-card);border:1px solid var(--lx-line);padding-inline:14px}
  .lx-shell .lx-guide-page .lx-guide-links button{padding:10px}
  .lx-shell .lx-self-setup .lx-guide-links button{padding:9px 4px}
  .lx-pref-detail-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px}
  .lx-pref-detail-bar button{width:auto;min-width:44px;color:var(--lx-accent);border-radius:12px;gap:4px;padding:4px 6px;font-weight:600}
  .lx-page .lx-pref-editor :is(input:not([type=checkbox]),select,textarea){min-height:44px;font-size:16px;max-width:100%}
  .lx-page .lx-pref-editor :is(button,summary){min-height:44px;min-width:44px}
}
@container lx (max-width:340px){
  .lx-pref-quick{gap:8px}
  .lx-page .lx-pref-tile{padding:10px;gap:5px}
  .lx-pref-tile>.lx-glyph{display:none}
  .lx-pref-tile .lx-pref-name{font-size:15px}
  .lx-pref-value{font-size:12px}
}
@media(prefers-reduced-motion:no-preference){
  .lx-pref-menu,.lx-pref-editor,.lx-pref-links,.lx-pref-editor .lx-section:not([hidden]){animation:lxStatusReveal .2s ease-out}
  .lx-pref-menu button,.lx-pref-detail-bar button,.lx-pref-category-title svg{transition:transform .15s,opacity .15s}
  .lx-pref-menu button:active,.lx-pref-detail-bar button:active{transform:scale(.98)}
}

.lx-page .lx-model-panel{gap:12px}
.lx-model-top,.lx-model-panel .lx-channel-actions,.lx-pref-limit{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.lx-pref-editor .lx-section-title{font-size:18px;font-weight:650;letter-spacing:.015em}
.lx-model-top .lx-row,.lx-model-panel>.lx-row{padding-block:0;border:0}
.lx-model-top .lx-row-label,.lx-pref-limit span{font-size:13px;color:var(--lx-muted)}
.lx-pref-editor .lx-row{min-height:44px}
.lx-model-panel>.lx-row .lx-row-label{flex-shrink:0;max-width:41%}
.lx-model-panel [data-lianxi-channel-bar]>.lx-row-label{white-space:nowrap}
.lx-model-panel .lx-model-conn{flex-wrap:wrap;border-radius:12px;padding:11px 14px;font-size:13px}
.lx-model-panel .lx-model-conn[data-conn=online]{color:color-mix(in srgb,var(--lx-mint),var(--lx-ink) 17%);background:var(--lx-green);border:0}
.lx-model-panel .lx-model-conn[data-conn=online] .lx-model-conn-dot{background:currentColor;box-shadow:none;animation:none}
.lx-model-name,.lx-model-error,.lx-model-advanced-count{overflow-wrap:anywhere}
.lx-page .lx-model-panel :is(.lx-model-picker-bar,.lx-channel-bar,.lx-headers-box){padding:0;background:none;border:0}
.lx-model-panel [data-lianxi-channel-bar]{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:12px}
.lx-model-panel .lx-model-picker-row{display:grid;grid-template-columns:minmax(0,1fr) auto}
.lx-model-panel .lx-model-actions{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.5fr);border:0;padding:4px 0;gap:10px}
.lx-page .lx-model-panel .lx-model-actions .lx-button-primary{background:var(--lx-accent);border-color:transparent;color:var(--lx-surface)}
.lx-page .lx-model-panel :is(button,select,input,textarea){min-height:44px}
.lx-page .lx-model-panel button{min-width:44px;white-space:normal;padding-inline:9px;transition:transform .15s,opacity .15s;border-radius:12px}
.lx-page .lx-model-panel .lx-secret-input button{flex:none;white-space:nowrap}
.lx-page .lx-model-panel button:active:not(:disabled){transform:scale(.98)}
.lx-page .lx-model-panel .lx-switch{padding:0}
.lx-model-advanced,.lx-pref-allocation{border-top:1px solid var(--lx-line);margin-top:2px}
.lx-pref-editor :is(.lx-model-advanced,.lx-pref-allocation) summary{min-height:44px;line-height:24px;padding-block:10px;cursor:pointer;color:var(--lx-accent);font-weight:600}
.lx-model-advanced-count{margin-inline-start:6px;font-size:12px;color:var(--lx-muted);font-weight:400}
.lx-model-advanced-body{display:grid;gap:6px}
.lx-model-advanced-body .lx-header-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr) 44px}
.lx-pref-editor .lx-input,.lx-pref-editor .lx-select,.lx-pref-editor .lx-text{border-radius:11px;min-height:40px;font-family:inherit;font-size:14px}
.lx-page .lx-pref-editor .lx-select{text-overflow:ellipsis}
.lx-pref-editor .lx-model-panel :is(.lx-text,.lx-select){width:100%;max-width:none}
.lx-model-presets .lx-row-label{flex-shrink:0;max-width:40%}
.lx-pref-editor .lx-model-presets [data-lianxi-channel-name]{width:auto;flex:1;min-width:0}
.lx-pref-emotion{display:flex;align-items:center;gap:12px}
.lx-pref-editor .lx-channel-bar.lx-model-presets{padding-top:14px;border-top:1px solid var(--lx-line);border-radius:0}
.lx-pref-editor .lx-pref-usage-track{height:6px;overflow:hidden;background:var(--lx-sky);border-radius:4px}
.lx-pref-usage-track span{display:block;transform-origin:left;background:var(--lx-blue);height:100%;border-radius:4px}
.lx-pref-editor .lx-cache-usage{margin-block:6px}
.lx-pref-editor .lx-model-note{font-size:13px;line-height:1.6}
@media (pointer:coarse){
  .lx-page .lx-pref-editor :is(.lx-input,.lx-text,.lx-select,textarea){min-height:44px;font-size:16px}
  .lx-page .lx-pref-editor .lx-button{min-height:44px;min-width:44px}
}
@media(prefers-reduced-motion:no-preference){
  .lx-pref-editor details[open]>:not(summary){animation:lxStatusReveal .18s ease-out}
  .lx-pref-usage-track span{transition:transform .28s ease-out}
}
@media(prefers-reduced-motion:reduce){
  .lx-shell *,.lx-page *,.lx-shell *:before,.lx-page *:before{scroll-behavior:auto!important;animation:none!important;transition:none!important}
}
`

    function injectStyles() {
      if (typeof document === 'undefined') return
      // 替换热重载前留下的样式。旧实例释放时只移除自己创建的节点。
      const previous = document.querySelector('style[data-plugin-css="' + STYLE_ID + '"]')
      const tag = document.createElement('style')
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
      previous?.remove?.()
      return () => tag.remove?.()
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

    // 只在展示层保留上次明确的选择。情绪条仍使用本帧的实际数值。
    const pleasant = new Set(['喜', '感激', '自豪'])
    const unpleasant = new Set(['怒', '忧', '悲', '恐', '羞愧', '内疚', '孤单', '无聊'])

    function portraitMood(status, previous) {
      const active = activeEmotions(status.emotion?.dims)
      const first = active[0]
      const prior = active.find(item => item.dim === previous?.top?.dim)
      const top = prior && first.value - prior.value <= .02 ? prior : first
      const positive = active.find(item => pleasant.has(item.dim))
      const negative = active.find(item => unpleasant.has(item.dim))
      const core = status.psyche?.coreAffect
      const valence = Number.isFinite(core?.valence) ? Math.max(-1, Math.min(1, core.valence)) : null
      // 旧引擎和离线演示有时只有核心感受的文字。数值 0 是有效的平衡状态。
      const mood = Number(status.emotion?.mood) || 0
      const balance = (positive?.value || 0) - (negative?.value || 0)
      const feeling = valence ?? Math.max(-1, Math.min(1, .67 * mood + .86 * balance))

      // 进入与退出使用不同的界限，防止心跳在临界值附近反复切景。
      const sign = Math.sign(valence ?? 0)
      const direction = Math.abs(valence ?? 0) >= (previous?.direction === sign ? .08 : .10) ? sign : 0
      const shared = Math.min(positive?.value || 0, negative?.value || 0)
      const conflict = (direction < 0 && pleasant.has(top?.dim)) || (direction > 0 && unpleasant.has(top?.dim))
      // 与 coreAffect 的本帧混合判据一致。只有旧帧缺少效价时才沿用上一帧的强度缓冲。
      const balanced = valence !== null && Math.abs(valence) < .10
      const mixed = shared >= (valence === null && previous?.mixed ? .08 : .10)
        && (conflict || balanced || first.value - shared <= (previous?.mixed ? .05 : .03))
      const bittersweet = positive?.dim === '喜' && negative?.dim === '悲'
      const label = mixed ? (bittersweet ? 'portrait.bittersweet' : 'portrait.mixed') : null
      // 只有上一帧已经在使用本维度的场景，才降低退出门槛。混合退去时不额外切到单侧。
      const themed = !!top && top.value >= (prior === top && previous?.theme === top.meta.mood ? .10 : .12)
      const hot = Number.isFinite(core?.arousal)
        ? core.arousal >= (previous?.theme === 'hot' ? .46 : .50) : top?.meta.mood === 'hot'
      let theme = 'calm'
      if (status.clock?.asleep) theme = 'asleep'
      else if (mixed && (balanced || valence === null)) theme = 'think'
      else if (direction < 0) theme = hot ? 'hot' : 'sad'
      else if (direction > 0) theme = top?.dim === '感激' ? 'warm' : 'joy'
      else if (themed) theme = top.meta.mood
      else if (valence === null && Math.abs(mood) > .25) theme = mood > 0 ? 'joy' : 'sad'
      const fadedPair = balanced && !mixed && !themed && shared >= .035
      const describeCore = conflict || fadedPair || (direction && (!top || top.value < .035))
      const description = describeCore && typeof core?.text === 'string' ? core.text : ''
      return { active, top, mixed, label, description, direction, theme, feeling, valence }
    }

    function dimensionColor(dim) {
      const pigment = {
        喜: 'petal', 怒: 'danger', 忧: 'blue', 思: 'accent-hi', 悲: 'blue', 恐: 'accent', 惊: 'sun',
        羞愧: 'rose', 内疚: 'leaf', 自豪: 'sun', 感激: 'aqua', 孤单: 'leaf', 无聊: 'muted',
      }
      return 'var(--lx-' + (pigment[dim] || 'accent-hi') + ')'
    }

    function activeEmotions(dims) {
      if (dims === null || dims === undefined || typeof dims !== 'object') return []
      // 同分时按固定的十三维顺序排列，和传输中对象的字段顺序无关。
      return Object.keys(EMOTION_META)
        .filter((dim) => Number.isFinite(dims[dim]) && dims[dim] > 0)
        .map((dim) => ({ dim, value: dims[dim], meta: EMOTION_META[dim] }))
        .sort((a, b) => b.value - a.value)
    }

    /** 引擎 status → 脸（face.js）要的那份「心理状态」。只读映射，不改引擎。 */
    function facePsyche(status, portrait, label) {
      const chem = (status && status.neurochem && status.neurochem.levels) || {}
      const clock = (status && status.clock) || {}
      return {
        emotions: portrait.active.map(({ dim, value }) => ({ name: dim, value })),
        mood: Number(status?.emotion?.mood) || 0,
        top: portrait.top, valence: portrait.valence, label,
        body: {
          energy: Number.isFinite(status.psyche?.coreAffect?.energy) ? clamp01(status.psyche.coreAffect.energy) : Number(clock.focus ?? 1),
          sleepiness: Number(clock.sleepiness) || 0,
        },
        chem: { da: chem.da ?? 0.5, ne: chem.ne ?? 0.5, ach: chem.ach ?? 0.5, ht: chem.ht ?? 0.5 },
      }
    }

    /** 实时生命脉搏波形条（照虚穹枢 hud.js 的 wave 频谱，随她的冲动 urge / 情绪 / 睡眠实时跳动）。 */
    function createPulseWave(canvas, motion = true) {
      if (!canvas || typeof canvas.getContext !== 'function') return { update() {}, destroy() {} }
      const g = canvas.getContext('2d')
      if (!g) return { update() {}, destroy() {} }
      const BARS = 36
      const amp = new Float32Array(BARS)
      const st = { asleep: false, urge: 0.2, mood: 0, busy: false, hot: false }
      let last = 0
      const reduce = motion && typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: !motion }

      const frames = displayFrames(canvas, reduce, (now) => {
        if (!reduce.matches && last && now - last < 45) return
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
          amp[i] += (target - amp[i]) * (reduce.matches ? 1 : Math.min(1, dt * 14))
          const bh = Math.max(1.5, amp[i] * (h - 2))
          const peak = !st.asleep && amp[i] > 0.55
          g.fillStyle = st.asleep ? '#54635a' : peak ? (st.hot ? '#ff5c8a' : '#ffc857') : '#5cffa3'
          g.globalAlpha = st.asleep ? 0.45 : (0.45 + Math.min(0.55, amp[i]))
          g.fillRect(i * (bw + gap), mid - bh / 2, bw, bh)
        }
        g.globalAlpha = 1
      })
      return {
        update(next) { Object.assign(st, next); frames.update() },
        destroy: frames.destroy,
      }
    }

    function faceScene(status) {
      const activity = currentActivity(status)
      return { asleep:'sleep', listening:'listen', working:'think', rest:'rest', drowsy:'drowsy', eager:'eager' }[activity] || 'idle'
    }

    // 本地线稿，跟随文字颜色。无需加载外部字体、图标脚本或图床。
    const GLYPH = {
      pause: 'M8 5v14m8-14v14',
      cloud: 'M4.5 7A5.5 5.5 0 0 0 7 17.5h8M10 5a6.2 6.2 0 0 1 8.7 5 4 4 0 0 1 2 6M3 3l18 18',
      heart: 'M12 20.6 4.5 13C-1 7.4 6.4.1 12 6.7 17.6.1 25 7.4 19.5 13Z',
      spark: 'M10 4c.5 6.3 2.2 8 8 8-5.8.6-7.4 2.3-8 8-.4-5.7-2.1-7.4-8-8 5.9-.4 7.6-2.1 8-8Zm8-2v5m-2.5-2.5h5m-1 12v4m-2-2h4',
      sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.5 1.5m11.2 11.2 1.5 1.5M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5',
      moon: 'M20.9 14.3a9 9 0 1 1-11-11.1 7.5 7.5 0 0 0 11 11.1ZM17 2.7V9m-3.1-3.1h6.2',
      search: 'M17.4 10a7.4 7.4 0 1 1-14.8 0 7.4 7.4 0 1 1 14.8 0ZM15.6 15.6l5.3 5.3',
      close: 'M6 6l12 12M6 18 18 6',
      sliders: 'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
      book: 'M12 6C9 4 6 3.8 2.5 4.6v14c3.5-.8 6.5-.6 9.5 1.4 3-2 6-2.2 9.5-1.4v-14C18 3.8 15 4 12 6Zm0 0v14',
      tool: 'M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M5 7h14a2.4 2.4 0 0 1 2.4 2.4V18a2.4 2.4 0 0 1-2.4 2.4H5A2.4 2.4 0 0 1 2.6 18V9.4A2.4 2.4 0 0 1 5 7ZM3 12q9 4 18 0m-9 1v3',
      chevron: 'm9 5 7 7-7 7',
      left: 'm15 5-7 7 7 7',
      shield: 'M12 2.7C9.4 4.5 6.4 5.3 4 5.8V11q0 7.5 8 10.5 8-3 8-10.5V5.8c-2.4-.5-5.4-1.3-8-3.1Zm-3.7 9 2.5 2.6 5-5.4',
      check: 'm4.5 12.4 5 5 10-11',
      gallery: 'M5.7 4h12.6a2.9 2.9 0 0 1 2.9 2.9v10.2a2.9 2.9 0 0 1-2.9 2.9H5.7a2.9 2.9 0 0 1-2.9-2.9V6.9A2.9 2.9 0 0 1 5.7 4Zm-2.5 12.8 4.1-4.1a2.3 2.3 0 0 1 3.3 0l6.9 6.9m-3.8-4 2.8-2.8a1.9 1.9 0 0 1 2.7 0l2 2M16 8.5a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
      expand: 'M9 3H5a2 2 0 0 0-2 2v4m12-6h4a2 2 0 0 1 2 2v4M3 15v4a2 2 0 0 0 2 2h4m6 0h4a2 2 0 0 0 2-2v-4',
      pixel: 'M5 5h14v2h2v11h-2v2H5v-2H3V7h2ZM8 10v2m8-2v2m-6 3h4M12 2v3',
      pat: 'M8.5 12 6 6.8a1.45 1.45 0 0 1 2.6-1.3l2.4 4.8-3-6.1a1.5 1.5 0 0 1 2.7-1.3l3 6-2-4.4a1.45 1.45 0 0 1 2.7-1.2l3.4 7.4-1-2.7a1.42 1.42 0 0 1 2.7-.9l1.1 3.7c2.2 8.3-6.4 13.7-12.6 8.5l-5-4.6c-1.7-1.6.4-3.7 2.1-2.6l4.8 3M2 5.8l1.5 1m15.6 14 1.5-1.7',
      poke: 'M7.7 12V5.7a1.65 1.65 0 0 1 3.3 0v6.1-1.5c0-2.3 3.2-2.3 3.2-.1v1.6c0-2.6 3.1-2.5 3.1-.3v1.2c0-1.9 3.2-2.1 3.2.4v2.5c0 3.4-2.5 6.1-6 6.1h-1.7q-3.2 0-5.2-2.6l-4-5.2c-1.3-1.8.7-3.5 2.4-2.1l1.7 1.6ZM4 3l1 1m9.7-1-1 1M9.3 1.5v.1',
      feed: 'M21.4 12.1a9.4 9.4 0 1 1-9.5-9.5 4.8 4.8 0 0 0 4.7 5.6 4 4 0 0 0 4.8 3.9ZM8 10.2h.3m3.8 5.5h.3m3.8-3.5h.2M7.5 15h.1m9-12h.3m3.5 3.4h.2',
      pulse: 'M2 12h5l3.5-8 3 16 3.5-8h5',
      nodes: 'M14.8 5a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 1 1 5.6 0ZM8 17a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 1 1 8 17Zm13.6 0a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 1 1 5.6 0ZM10.5 7.5 6.7 14.4m6.8-6.9 3.8 6.9M8 17h8',
      feather: 'M4 21 16 9M7 18c-.4-6.7 1.7-10.4 5.6-12.6 2.8-1.6 5.6-2.4 8.8-2.7-.4 4.7-1.6 7.4-3.7 9.5l-4 .7 2.4 1.4C14 17 11 18 7 18Z',
      time: 'M21.3 12a9.3 9.3 0 1 1-18.6 0 9.3 9.3 0 1 1 18.6 0ZM12 6.3v6l3.9 2.2',
      lotus: 'M12 18C5 13 9 6 12 3c3 3 7 10 0 15ZM7.4 10.1C5.9 8.9 4 8.5 2 8.5c.5 7.8 4.1 11 10 11s9.5-3.2 10-11c-2 0-3.9.4-5.4 1.6',
      down: 'm5 9 7 7 7-7',
      gauge: 'M3.4 18a10 10 0 1 1 17.2 0H3.4Zm8.6-4 4-6M7 11l-1-1m6-3V5m5 6 1-1',
      storage: 'M4 6h16M3 4h18v4H3zM5 8v12h14V8m-9 4h4',
      restore: 'M3 4v6h6M3.7 10a8.5 8.5 0 1 1 1.4 7m7-10v5l3 2',
      music: 'M9 17.6a3 2.6 0 1 1-6 0 3 2.6 0 0 1 6 0Zm0 0V6l11-2v11m0 0a3 2.6 0 1 1-6 0 3 2.6 0 0 1 6 0ZM9 9l11-2',
    }
    function Glyph({ name, size = 18 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', className: 'lx-glyph', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('path', { d: GLYPH[name] || GLYPH.spark }))
    }

    // 宿主导航在面板载入前就可以显示。小头像内嵌，离线和子路径安装都不请求外部图片。
    const AVATAR_URL = 'data:image/webp;base64,UklGRtoLAABXRUJQVlA4IM4LAADwJwCdASpgAGAAPnkukUekoqGhObudsJAPCWwAp0bxyZSVLQ2Ygytv30ibdHnefST/ft9Y9Cvpaf8haHe9T8f+L3mb44vj0ck4P7dY++SzACdt2hEBkrSemewL+nfSB0HPXnsEq5J4kgFlM9l7ZX07YSyiXBU2cZbTaH/xfK9A3jlJ7CLuVLyDWsL/cCANy56JoV9vAioxyXkjcxkvxII1+0xGL5Jmk6IAnH4KhVP69bTcgIw0bJZ311ndC2z1AROiyVWKa2iKeEj9tDp0sgv7m80y7NU/x1EzSumz2fCUBVBMYwjSM4QndOpRi0GT1+pU+2GbsjfR2RYCthsWwS/R3F2NMYIhNE2Q2i2pOb1YcxXL9js66ZeXOCs7d8F8KD4/3nBmlB808a9kRjTC6McvWX1AiElxQz+ZYlwBmv0fyNEqHNBF6JMcAP70FW3vtvycH29HPgRxMe4SnmC10Wxa4W7Ejc2NYPACnR/58nWwh/HtayZW5bK3id9LYzKf+QGTLY8uJlfcVzLh1+yq56IiekDaNDADhScipsxYc/AP4oLlovR1ls2V7i3Mg+juPlHw+l99EPFzTf+xkAuktNYZrOhWHEphOXO65JOCg1iJ3Ac4/S/v10qqB60N3O+OM5uPzPr1On1ojN0o1pZcNnjkPyBUwevlE4nSpT9j3f1C1TorqsG8qR9X29PHLvOc9/zDAhIwOQq2QoPw+csx8xMJxm8fSRPuZinq8jHoTfs7uSLygZijSNiUXyeuK7jCGQN7vyIG3uaMtvrsyhox30J+UnxUh+U9+ZaA/TyR49ezxqBysMiLNtpwew0Y5sHzJeORwaS9DzOYm+9i/dINwe1jYLmxtX4B/6oUDyDTLcjP0efWLSmefvDUTZbDg6G7XE8qwHjUPuq0FF/Ow80p7cRb3DeGY7rX8H+KiNiV1AJYg55q/cmoFlQB6Bpx5FqAxX40i748N8vgEEqItOdnN/1ZD0T7ojYaDVVP7AICBrE9mKBuPpusWCDgLJ7uUeWf1C1VuPaOtFELoHkhrLkgcjsbMk5705c/AwqQB0S8CCZvLJsBifr2v5EnquKVxZ8yzEUxmQfCmH+DHA2d5akVX5WhGyWVwjBr16SfTq3eX+Lx+BqhszFBlI8gX+SW2ARdqo0qupEON3Ln7EBexLLYdH/ly16RwY8kTGCCJ2o5wqaREkK9K62YEhtRefA1dsEnqSsE3fMJ3VbgguatYGwe7Pl5h/qfXp/K8Spn2C6eSlWfkNo5IMUaSYEs2+Tydl2EKaGSWQYCElvv8z+lUuwJUWFLsGFGHQhKpKtRBi34TUW5TiyQjNrsa0dEPyzL6S24ce7Jlcdtoy3nuQdOtYbeYWmFBNhBb4D2Qzv/z38PAmeTk7DEAYJulVtp9sGd5hkC9jI+H1PpTecDbuYH1FOGCdJ7zxDMz+PCMwGxl/GgcIXcMpi0RnrG6rNWcaz7sjCNI0tPZNLFxAFXtqduEqFLq05a/GXc8BODm1ZeiBXxnNoxwF+Eb0A0fwC/ojsX/4tSVJtDmBwFPpoEWg1lX4IGzmF3vqWT96yAYTx0axuERLPRoNGZN7BQKMrJAntWW0AlLMN9TqKnykcH391fEk/btnNj+vUPyOR/kLB2aAqfZ1v7xP7ScMfZfcpJ31aeAIQksNPysM9+Z05krQs2b2ErLh0kC6CqrRnohK4LxPW1irGv12z1xDKABt3XXyhiMElnk3NpPmThUXZ0Y3+IFP474XCOpnlaR7P0pPsZGsd8OLwewN64PERqvWjVzLmbjzf940XEPxioZA44ty3ZDYyScjSXZbhKwp23ahbeWvceF2K5idhT8tDqK/m55AL2fxV4xvwPaIBX4oHs6BzUgHi7z25nxv09IbQfur1Yp/QvUdfz925YJVGWLe0V6PwpMZkG0TKMXZ1oEaV63oYYv6UR+Zk/56oI+7PqEV2NGXNl9b0JiZO7VTJ8yxCYw4s2Pkgo+eGW2abPXeeSyNRg0azhCJGITKz24dBlIqjKuIWiZqYkGqTudPNN5s3bk49wLP+NHBgwsFrIeicfMGi499Blq6daMwxoFkCKGNQ9aplJxJe4d7uX70YOwChm6YjFUWQv0UKvB5C/OxvprMUYA2M0312japGa5YeHy8UEm49yY0VcXDzH8sFw4Gjr6nQCzSWu1g7Dgw/bbz5j6WhD4kxhsAMLsnjyaa5J4i2c/ugxQSD0UGXMJrzU/l+j1NoussRnDrA3cwA5tMcsbJPiLyRjuFKLOn5qDHDd4bFhS+CCTP5NHweNk9LVYFjccQsWCX15b+iI2HWboUox6B07ozJIv9z7wecduUzZHJbJT0rOy5TnAMfjisw7aVWH3GVcwrNLHsz2/PYRWZEiG6mbA0faGTYrBQ1FYAsyRfGhTrWzikdWw+RYPJDKLY3TFfx2YnR0AzvQP/tIKjT6AHW0RWuv81JUBju1Sw0BQqWVhTC/Lp41b0fNxUnVwtSouSWZBhQ8WQStHkonzx00LPr7jaxQ2/SJwGaz145zlKArTKWeQp7zJ6BbOIc0rnbnqqWEnWvJ7J0YwyBXdZPlTJi3tQGtyR97KkiE0thfm2uPVPYRJVA1Gz0HA2ptuLc7iB+Mjtk7FvvsZkVCb+xhlvOAIg7n/W5SGq+cDDxSUWBm/lrnnDWpaOe96I1hQgrIDLqNr7oo1AKR7yo8uNi4JulCxrb0ipAwK+aC8J+838PdQrRe5Orw+qPfuAd0at/kfP9WQ8EmRUmVqFnDYo+Mpq/C0ZqdR/WFOruB/pU86IPGoTUJMtvqycheuSBfmuniwUvpXMQsdBEK5tDAW9m1MGotOhxVA7kIZ7zvYC4/l3r/f+ATNl4dyysQmLu7M1xtNuQ+ekFTAqVqHiBsSv9L4PIfDPr1Ynd7avqTbqsKj0vql3+AJbeSank6wCaB00xExBtwVzCorStGAWL0r97XwB4QX8R6FDxMeiUfLOz8+ylt/rZHpyWYg+PRG41uBo/HZ9vk3VIptKrwms3+0g+wqhruN+YWPqbr1XP7PYKPa7WaM8/zoA31w9roHxLu9jX8XBgJIneVxXBrWfZ7zsdYolO5lr09vAiITw+0ce6EX7UfefYdeFy2Ht73GM2/5LZ7EneuieooTPcaWYJQr2v43dKlhNN87cQ9uYwIRssfydv30JbpYYr/XC4+75yFelooeW9GgJw+cQMRPvn404KSziZEUUQqT6glpuFvr/tVsFRj7tKw5OjQp52G9Zlx0LcUU71J8Rni85lnliOglg4usdmUUI139JZyAGwXSEohZbCJXAHGejtZ4hBZDeb3UxtSgRiTXOEYa83fDuB4XTjy5GzX2IiNMVBBvwZMBkVJ2I1LzKyvFatn0ske717auJc+rFVJH17qjz0Pn/GUIT2Vdzt3n+mb2X3JCFB/ZdrRv6dys4LP1og/6NkzkmHEMJmkU8YMX9glAdU66vWIRZEXyIncDW4870BAYcau3g+5eyl2GJeW0BW7OJ1i3zHyL7r4Qnxf2WPxumfSfgdlBItAwmmEyvFPcWvE3v3YG57w2UyuN/5zJLkj2eMFBQjMqVAwwQLCCd5rRLpZujgZLwmqLkzthg8UoqFP0QOBoA4279XItxZcx9CgcR46bbjp5XWMMxm5Z0Ys8RJOPeS7MpTHzo7GOvmAnhp2HcmvGSw6Y9n1+bmZhucRoVGp3Nxyqq67xKA6o305JLE/3kx7YukAh/e23r09r2EqHruBgJf2ObhgAk1jIAtPU3RXjH2FjQvo0+i/nyuwAHj6OEV4bmBiXlRv8psyRq9aJLZ8o1Ocni048I6e5gUqO/dzkACULCICPGw0pxuFiyYrayqT3gnMckEup7dAA+5B/Nf9bVOzBM8D4sxD/CqSdOS3YvpUagnonHw7uDTfwfTd9u+9SZpqQVWnRe+pQxZcOrq8RD3IOb+hJmK7HplXtdT52cceFSNqNmSVGEk60fcGqVEaSW3pOiS3AmdDvF9tDxZl78DJuqhLyDm4X9dfSiRUonKZew+3iicAAAAA'
    function companionNameFrom(status) {
      const raw = status?.config?.companionName
      return typeof raw === 'string' && raw.trim() ? raw.trim() : '鲢汐'
    }
    // 只在界面词条的占位符里填入名字，作品、引文、文件名和手写档案保持原文。
    function namedText(translate) {
      return (key, args) => {
        if (!zh[key]?.includes('{companion}') && !en[key]?.includes('{companion}')) return translate(key, args)
        const name = companionNameFrom(statusHub.latest())
        return translate(key, { companion: name === '鲢汐' ? translate('profiles.identity') : name, ...args })
      }
    }
    function customMediaUrl(id, poster = false) {
      return API_BASE + '/custom-portraits/media?id=' + encodeURIComponent(id) + (poster ? '&poster=1' : '')
    }
    function ownerPortraits(status) {
      if (status?.studio!==true || window.__LIANXI_PREVIEW__) return null
      const data = status.customPortraits
      return Number.isSafeInteger(data?.revision) && Array.isArray(data.items) ? data : null
    }
    function customAvatarFrom(status) {
      const cp = ownerPortraits(status)
      if (!cp?.avatarId || !Array.isArray(cp.items)) return ''
      const item = cp.items.find(i => i?.id === cp.avatarId)
      if (!item) return ''
      return customMediaUrl(item.id, item.kind === 'video')
    }
    function useBrandIdentity() {
      const [id, setId] = useState(() => {
        const s = statusHub.latest?.()
        return { name: companionNameFrom(s), avatar: customAvatarFrom(s), customPortraits: ownerPortraits(s) }
      })
      useEffect(() => statusHub.subscribe(s => {
        const nextName = companionNameFrom(s)
        const nextAvatar = customAvatarFrom(s)
        const nextCp = ownerPortraits(s)
        setId(prev => prev.name === nextName && prev.avatar === nextAvatar && prev.customPortraits === nextCp
          ? prev : { name: nextName, avatar: nextAvatar, customPortraits: nextCp })
      }, () => {}), [])
      return id
    }
    function LianxiAvatar({ size = 18, src = '' } = {}) {
      const [broken, setBroken] = useState(false)
      useEffect(() => { setBroken(false) }, [src])
      const liveSrc = !broken && src ? src : AVATAR_URL
      return h('img', {
        src: liveSrc, width: size, height: size, alt: '', 'aria-hidden': 'true', draggable: false,
        onError: src ? () => setBroken(true) : undefined,
        style: { display: 'block', flex: '0 0 auto', borderRadius: '50%', objectFit: 'cover' },
      })
    }

    function Brand({ title }) {
      const { name, avatar } = useBrandIdentity()
      return h('div', { className: 'lx-signature' },
        h(LianxiAvatar, { size: 42, src: avatar }),
        h('div', null, h('h1', { title:name }, name), (title || name === '鲢汐') && h('small', null, title || 'LIANXI')))
    }

    function Blossom({ className = '' }) {
      return h('svg', { className: 'lx-blossom ' + className, viewBox: '0 0 48 48', 'aria-hidden': true },
        [0, 72, 144, 216, 288].map((a) => h('path', { key: a, transform: 'rotate(' + a + ' 24 24)',
          d: 'M24 24C17 19 12 10 18 4Q21 1 24 6Q27 1 30 4C36 10 31 19 24 24Z', fill: 'currentColor' })),
        h('circle', { cx: 24, cy: 24, r: 3, className: 'lx-motif-c' }))
    }

    function PixelFace({ status, control, portrait, label, touch, disabled, motion }) {
      const { top } = portrait
      const canvasRef = useRef(null)
      const waveRef = useRef(null)
      const faceRef = control
      const pulseRef = useRef(null)
      const prevTopRef = useRef(null)

      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || typeof canvas.getContext !== 'function') return
        const face = createFace(canvas, null, null, motion)
        faceRef.current = face
        const pulse = createPulseWave(waveRef.current, motion)
        pulseRef.current = pulse
        return () => {
          if (faceRef.current) { faceRef.current.destroy(); faceRef.current = null }
          if (pulseRef.current) { pulseRef.current.destroy(); pulseRef.current = null }
        }
      }, [motion])

      useEffect(() => {
        const face = faceRef.current
        if (!face || !status) return
        face.setPsyche(facePsyche(status, portrait, label))
        const asleep = !!status.clock?.asleep
        face.setScene(faceScene(status))
        const curKey = asleep ? 'sleep' : label || top?.dim || 'calm'
        if (prevTopRef.current !== null && prevTopRef.current !== curKey) {
          face.flash(top?.meta?.tone === 'danger' ? 'error' : asleep ? 'recall' : 'wake')
        }
        prevTopRef.current = curKey
        if (pulseRef.current) {
          pulseRef.current.update({
            asleep,
            urge: Number(status.loop?.urge) || 0.15,
            mood: Number(status.emotion?.mood) || 0,
            busy: status.experience?.processing === true,
            hot: top?.meta?.tone === 'danger',
          })
        }
      }, [status, portrait, label, motion])

      const pokeFace = (event) => {
        if (disabled || !faceRef.current) return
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
        touch(kind, gridX < FACE_X ? -1 : 1)
      }
      const keyFace = (event) => {
        if (disabled || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return
        const kind = { '1': 'pat', '2': 'poke', '3': 'feed', Enter: 'poke', ' ': 'poke' }[event.key]
        if (kind) { event.preventDefault(); touch(kind) }
      }

      return h('div', { className: 'lx-pixel-face' },
        h('canvas', { ref: canvasRef, className: 'lx-face-canvas', 'aria-label': companionNameFrom(status) + '的点阵形象',
          role: 'button', tabIndex: disabled ? -1 : 0, 'aria-disabled': disabled, 'aria-keyshortcuts': '1 2 3',
          onKeyDown: keyFace, onClick: pokeFace }),
        h('canvas', { ref: waveRef, className: 'lx-wave-canvas', width: 220, height: 16, 'aria-hidden': 'true' }))
    }

    // 存储的是稳定的原画编号。移除项会回到自动选择，其后的编号不变。
    const PORTRAITS = ['01','02','03','05','06','07','08','09','10','11']
    const PORTRAIT_KEY = 'lianxi.portrait.v1'
    function getPreference(key) {
      try { return window.localStorage?.getItem(key) || '' } catch { return '' }
    }
    function savePreference(key, value) {
      try { window.localStorage?.setItem(key, value) } catch { /* 禁用本地存储时只在本页生效 */ }
    }
    function portraitUrl(id) {
      if (window.__LIANXI_PREVIEW__ === true && window.__LIANXI_ART__?.[id]) return window.__LIANXI_ART__[id]
      return API_BASE + '/portrait?id=' + id + '&poster=first'
    }
    // 状态来自同一帧。短暂的正在倾听有独立事件，断线绝不把缓存当成实时。
    function currentActivity(status, offline = false) {
      if (offline) return 'offline'
      if (status.config?.engineEnabled === false) return 'paused'
      const clock = status.clock || {}
      if (clock.asleep) return 'asleep'
      if (status.experience?.processing) return 'listening'
      if (status.loop?.resting) return 'rest'
      if (clock.tired === true || clock.sleepiness >= 0.7 || clock.pressure >= 0.76 || (clock.focus ?? 1) < 0.2) return 'drowsy'
      if (status.config?.workModeEnabled) return 'working'
      if (status.loop?.urge >= 0.7) return 'eager'
      return 'awake'
    }

    function LiveClock({ status, activity, t }) {
      const icon = {
        asleep: 'moon', drowsy: 'moon', rest: 'lotus', listening: 'pulse',
        working: 'tool', eager: 'spark', awake: 'sun', offline: 'cloud', paused: 'pause',
      }[activity]
      return h('span', { className: 'lx-live-time', 'data-lianxi-activity': activity },
        h('span', { className: 'lx-live-symbol', key: activity, 'aria-hidden': true },
          activity === 'listening'
            ? h('span', { className: 'lx-listening-bars' }, [0,1,2,3,4].map((i) => h('i', { key: i })))
            : h(Glyph, { name: icon, size: 17 })),
        h('time', null, formatHour(status.clock?.hour)),
        h('span', { className: 'lx-live-separator', 'aria-hidden': true }),
        h('span', { role: 'status', 'aria-live': 'polite', 'aria-atomic': true },
          h('span', { key: activity, className: 'lx-live-label' }, t('presence.' + activity))))
    }

    function portraitFor(status, theme, activity) {
      if (status.clock?.asleep) return '09'
      const scene = { listening: '03', drowsy: '08', rest: '08', working: '07', eager: '06' }[activity]
      if (scene) return scene
      const themed = { joy: '02', warm: '02', hot: '01', sad: '08', think: '07' }[theme]
      if (themed) return themed
      return { dawn: '01', morning: '06', noon: '03', afternoon: '03', evening: '05', night: '08' }[dayPhase(status.clock?.hour ?? 12)]
    }

    function ActorSurface({ id, t, control, activity, asleep, motion, active, feeling = 0, onLoad, onError, onMotionError, onClipFailure }) {
      const picture = useRef(null)
      const holder = useRef(null)
      const instance = useRef(null)
      const settings = useRef(null)
      const queued = useRef(null)
      const playing = useRef(false)
      // 解码期间只缓存最近一个明确的按钮动作。未完成命中检测的点按绝不能当成摸头提交。
      const handle = useRef(null)
      if (handle.current?.id !== id) handle.current = {
        id,
        hit: event => instance.current?.hit(event),
        retry: () => instance.current?.retry(),
        play: hit => {
          if (instance.current) instance.current.play(hit)
          else if (settings.current.active && settings.current.motion) queued.current = hit
        },
      }
      settings.current = { activity, asleep, motion, active, feeling, poster:true,
        onClipFailure:failed=>{
          playing.current = !failed
          onClipFailure?.(failed)
          if (!failed) onLoad?.()
          else if (picture.current?.complete && !picture.current.naturalWidth) onError?.()
        } }
      useEffect(() => {
        const img = picture.current
        const node = holder.current
        if (!img || !node) return
        let disposed = false
        const fallback = () => {
          if (disposed) return
          queued.current = null
          // 动画模块不可用时保留原图，浏览和选图仍由图片自身的加载结果决定。
          node.dataset.fallback = 'true'
          onMotionError?.()
        }
        // 海报和原生短片并行装入。即使海报未解码或请求失败，也独立尝试播放。
        import(API_BASE + '/portrait/actor.js').then(runtime => {
          if (disposed) return
          const clip = runtime.clipName?.(id)
          const url = !clip ? '' : window.__LIANXI_PREVIEW__ === true
            ? () => window.__LIANXI_CLIPS__?.[id] : API_BASE + '/portrait/' + clip
          const actor = runtime.mountPortrait(node, img, id, settings.current, url)
          if (!actor) return fallback()
          instance.current = actor
          const pending = queued.current
          queued.current = null
          // 慢设备可能要几秒才能解码。只要还是这幅图、仍开着动效就补播最后一次。
          if (pending && settings.current.active && settings.current.motion) actor.play(pending)
        }).catch(fallback)
        return () => {
          disposed = true
          if (control.current === handle.current) control.current = null
          queued.current = null
          instance.current?.dispose()
          instance.current = null
        }
      }, [id])
      useEffect(() => {
        if (!active || !motion || asleep) queued.current = null
        instance.current?.update(settings.current)
        if (active) control.current = handle.current
        else if (control.current === handle.current) control.current = null
      }, [active,activity,asleep,motion,feeling])
      return h('span', { className: 'lx-portrait-breath' },
        h('img', { ref: picture, className: 'lx-portrait-img', src: portraitUrl(id), alt: t('portrait.picture', { id }),
          'data-art': id, draggable: false, onLoad,
          onError: e=>{ e.currentTarget.style.visibility='hidden'; if(!playing.current)onError?.() } }),
        h('span', { className: 'lx-actor', 'data-actor-id':id, ref: holder, 'aria-hidden':true }))
    }

    // 保留旧画面到目标图载入，快速连续推送时忽略已经过时的加载回调。
    function PortraitLayers({ id, t, asleep, activity, motion, control, active, feeling, onError, onClipFailure }) {
      const [ready, setReady] = useState(null)
      const target = useRef(id)
      target.current = id
      // 保留上一张到新原图就绪；立即移除旧层，避免不同角度的脸同时出现。
      const visible = ready && ready !== id && !asleep && ready !== '09' ? [ready, id] : [id]
      return h('span', { className: 'lx-scenes', 'aria-hidden': 'true' },
        visible.map((pic) => h('span', { className: 'lx-picture-layer', key: pic, 'data-pic': pic,
          'data-front': pic === id, 'data-loaded': pic !== id || visible.length === 1 },
          h(ActorSurface, { id:pic, t, control, motion, activity, asleep, feeling, active:active && pic===id,
            onLoad: () => {
              if (pic !== target.current) return
              onError(null)
              setReady(pic)
            },
            onClipFailure: failed=>{ if (pic === target.current) onClipFailure(failed ? pic : null) },
            onError: () => { if (pic === target.current) { setReady(pic); onError(pic) } } }))),
        h('span', { className: 'lx-garden-light' }),
        h('span', { className: 'lx-petals' }, [0,1,2,3,4].map(i => h('i', { key: i }))),
        h('span', { className: 'lx-starlight' }, [0,1,2].map(i => h('i', { key: i }))))
    }

    // 只有在头顶起手的横向抚摸会触发摸头。保留浏览器的纵向滚动和缩放。
    function usePortraitInput(control, onTouch) {
      const pointer = useRef(null)
      const tap = useRef(null)
      return {
        onPointerDown(event) {
          pointer.current = tap.current = null
          if (event.button !== 0 || event.isPrimary === false) return
          const actor = control.current
          const hit = actor?.hit(event)
          if (!hit) return
          // 首帧解码、横竖切换或睡醒可能改变触点。按下时就确定动作，不在 click 重新命中。
          pointer.current = { id:event.pointerId, x:event.clientX, y:event.clientY, actor, hit }
          if (hit.kind === 'pat') {
            try { event.currentTarget?.setPointerCapture?.(event.pointerId) } catch { /* 系统可能已接管滚动 */ }
          }
        },
        onPointerMove(event) {
          const actor = control.current
          if (event.isPrimary === false) return
          const down = pointer.current
          if (!down || down.id !== event.pointerId) return
          const dx = Math.abs(event.clientX-down.x), dy = Math.abs(event.clientY-down.y)
          if (actor === down.actor && dx <= 13 && dy <= 10) return
          pointer.current = null
          if (actor === down.actor && down.hit.kind === 'pat' && dx > 13 && dx > dy &&
              (event.buttons || event.pointerType === 'touch')) {
            onTouch(down.hit)
          }
        },
        onPointerUp(event) {
          if (event.isPrimary === false) return
          const down = pointer.current
          pointer.current = null
          tap.current = down && down.id === event.pointerId && down.actor === control.current &&
            Math.abs(event.clientX - down.x) <= 13 && Math.abs(event.clientY - down.y) <= 10 ? down : null
        },
        onPointerCancel() { pointer.current=null; tap.current=null },
        // 触屏在 pointerup 与 click 之间也会发 leave，保留已经完成的轻触。
        onPointerLeave() { pointer.current=null },
        onClick(event) {
          const done = tap.current
          pointer.current = tap.current = null
          if (!event?.detail) onTouch({ kind:'pat', side:1 })
          else if (done && done.actor === control.current) onTouch(done.hit)
        },
        onKeyDown(event) {
          const kind = { 1:'pat', 2:'poke', 3:'feed', 4:'special' }[event.key]
          if (kind && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey) {
            event.preventDefault()
            onTouch({ kind, side:1 })
          }
        },
      }
    }


    function feelingName(t, { top, label, description }, asleep) {
      if (asleep) return t('portrait.sleeping')
      if (label) return t(label)
      return description || t(top && top.value >= .035 ? 'portrait.dim.' + top.dim : 'portrait.calm')
    }
    function useSystemStill() {
      const [reduced, setReduced] = useState(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
      useEffect(() => {
        if (typeof matchMedia !== 'function') return
        const media = matchMedia('(prefers-reduced-motion: reduce)')
        const update = () => setReduced(media.matches)
        if (media.addEventListener) media.addEventListener('change', update)
        else media.addListener?.(update)
        update()
        return () => media.removeEventListener ? media.removeEventListener('change', update) : media.removeListener?.(update)
      }, [])
      return reduced
    }

    function dismissDialog(node,done) {
      if (!node?.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return done()
      if (node.inert) return
      node.inert = true
      const exit=node.animate([{opacity:1,transform:'scale(1)'},{opacity:0,transform:'scale(.98)'}],{duration:130,easing:'ease-in',fill:'forwards'})
      exit.onfinish=()=>{if (node.isConnected) done()}
    }

    const CUSTOM_SLOTS = ['awake', 'happy', 'listening', 'working', 'drowsy', 'asleep']
    function statusSlotFor(status, theme, activity) {
      if (status?.clock?.asleep || activity === 'asleep') return 'asleep'
      if (activity === 'working') return 'working'
      if (activity === 'listening') return 'listening'
      if (activity === 'drowsy' || activity === 'rest') return 'drowsy'
      if (theme === 'joy' || theme === 'warm') return 'happy'
      return 'awake'
    }
    function resolveCustomPortrait(data, status, theme, activity, choice) {
      if (!data || choice === 'pixel') return null
      const slot = statusSlotFor(status, theme, activity)
      const id = slot === 'asleep' ? data.slotMap?.asleep :
        data.activeId || (choice === 'auto' && data.slotMap?.[slot])
      return data.items.find(item => item.id === id)
    }

    async function videoPoster(src, signal) {
      const video = document.createElement('video')
      video.muted = video.playsInline = true
      video.preload = 'auto'
      const abort = () => video.removeAttribute('src')
      signal.addEventListener('abort',abort,{once:true})
      try {
        await new Promise((resolve,reject) => {
          const timer = setTimeout(() => reject(new Error('decode')), 12000)
          video.onloadeddata = () => { clearTimeout(timer);resolve() }
          video.onerror = video.onabort = () => { clearTimeout(timer);reject(new Error('decode')) }
          video.src = src
        })
        signal.throwIfAborted()
        const { videoWidth:w, videoHeight:h } = video
        if (!w || !h) throw new Error('decode')
        const scale = Math.min(1,720/Math.max(w,h))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1,Math.round(w*scale))
        canvas.height = Math.max(1,Math.round(h*scale))
        canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height)
        const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',.85))
        if (!blob) throw new Error('decode')
        return blob
      } finally {
        signal.removeEventListener('abort',abort)
        abort()
        video.load()
      }
    }

    async function checkImport(file,signal) {
      const video = /^video\/(mp4|webm)$/u.test(file.type) || (!file.type && /\.(mp4|webm)$/iu.test(file.name))
      if (!video && !/^image\/(png|jpeg|webp)$/u.test(file.type) && (file.type || !/\.(png|jpe?g|webp)$/iu.test(file.name))) {
        throw new Error('unsupported-media')
      }
      if (file.size > (video ? 24 : 10)*1024*1024) throw new Error('too-large')
      const url = URL.createObjectURL(file)
      try {
        if (video) return await videoPoster(url,signal)
        const image = document.createElement('img')
        image.src = url
        await image.decode()
        if (!image.naturalWidth || !image.naturalHeight) throw new Error('decode')
      } finally { URL.revokeObjectURL(url) }
    }

    function CustomPortraitSurface({ item, control, motion, active, activity, onLoad, onError, onClipFailure }) {
      const videoRef = useRef(null)
      const systemStill = useSystemStill()
      const video = item.kind === 'video'
      const canPlay = video && active && motion && !systemStill && activity !== 'offline' && activity !== 'paused'
      useEffect(() => {
        const node = videoRef.current
        if (!node || !canPlay) return
        let disposed = false
        const retry = () => {
          if (disposed || document.hidden) return
          if (node.error) node.load()
          node.play().catch(() => {
            if (!disposed && !document.hidden) onClipFailure?.(true)
          })
        }
        const visibility = () => document.hidden ? node.pause() : retry()
        control.current = { id:item.id, retry }
        document.addEventListener('visibilitychange',visibility)
        retry()
        return () => {
          disposed = true
          document.removeEventListener('visibilitychange',visibility)
          if (control.current?.retry === retry) control.current = null
          node.pause()
        }
      },[item.id,canPlay])
      const media = { className:'lx-portrait-img lx-custom-media', draggable:false }
      return h('span',{className:'lx-portrait-breath'},
        video && (canPlay || !item.hasPoster)
          ? h('video',{...media,ref:videoRef,src:customMediaUrl(item.id),poster:item.hasPoster ? customMediaUrl(item.id,true) : undefined,
              muted:true,loop:true,playsInline:true,disablePictureInPicture:true,'aria-label':item.name,
              onLoadedData:onLoad,onPlaying:()=>onClipFailure?.(false),
              onError:()=>canPlay ? onClipFailure?.(true) : onError?.()})
          : h('img',{...media,src:customMediaUrl(item.id,video),alt:item.name,onLoad,onError}))
    }

    function PortraitGallery({ t, current, chosen, choose, close, opener, initialTab, motion, toggleMotion, customPortraits, owner }) {
      const modal = useRef(null)
      const fileInput = useRef(null)
      const customItems = Array.isArray(customPortraits?.items) ? customPortraits.items : []
      const [tab, setTab] = useState(initialTab)
      const [requested, setSelected] = useState(current)
      const [preview, setPreview] = useState(null)
      const [unavailable, setUnavailable] = useState(false)
      const [motionFailed, setMotionFailed] = useState(false)
      const [clipFailed, setClipFailed] = useState(false)
      const [customBusy, setCustomBusy] = useState(false)
      const [customError, setCustomError] = useState('')
      const [confirmDelete, setConfirmDelete] = useState(null)
      const [retry, setRetry] = useState(0)
      const systemStill = useSystemStill()
      const customById = new Map(customItems.map(i => [i.id, i]))
      const visibleIds = tab === 'builtin'
        ? PORTRAITS
        : tab === 'custom'
          ? customItems.map(i => i.id)
          : [...customItems.map(i => i.id), ...PORTRAITS]
      const selected = visibleIds.includes(requested) ? requested : visibleIds[0]
      const selectedCustom = customById.get(selected)
      const broken = selectedCustom && (unavailable || (motion && !systemStill && clipFailed))
      const isBuiltin = PORTRAITS.includes(selected)
      const allowPreview = isBuiltin && motion && !systemStill && !unavailable && !motionFailed
      const previewHint = unavailable ? 'portrait.unavailable' : systemStill ? 'portrait.systemStill'
        : !motion ? 'portrait.noMotion' : motionFailed ? 'portrait.previewUnavailable' : 'portrait.audition'
      const actor = useRef(null)
      const select = next => { setPreview(null); setConfirmDelete(null); setCustomError(''); setSelected(next) }
      const move = add => {
        if (!visibleIds.length || request.current) return
        select(visibleIds[(visibleIds.indexOf(selected)+add+visibleIds.length)%visibleIds.length])
      }
      const name = id => customById.has(id) ? customById.get(id).name : t('portrait.scene.'+id)
      const caption = kind => t(kind === 'special' || kind === 'ambient' ? 'portrait.play.'+(isBuiltin ? selected : '01') : 'hud.act.'+kind)
      const tryAction = hit => {
        // 画廊预览与真实互动隔离，不请求 /interact，允许连续试播动作。
        if (!allowPreview) return
        setPreview(hit)
      }
      const input = usePortraitInput(actor,tryAction)
      useEffect(() => {
        // 切图与点动作可能在同一轮更新。等新画面接管触点，再交给该画面的角色。
        if (!preview) return
        if (!allowPreview) { setPreview(null); return }
        actor.current?.play(preview)
        const timer = setTimeout(() => setPreview(null), 2200)
        return () => clearTimeout(timer)
      }, [preview, allowPreview])
      useEffect(() => {
        const node = modal.current
        if (!node) return
        if (typeof node.showModal === 'function') node.showModal()
        else node.setAttribute('open', '')
        return () => {
          if (node.open) node.close?.()
          opener.current?.focus?.({ preventScroll: true })
        }
      }, [])
      // 必须在 showModal 后量宽度，否则窄屏重开时最后一幅会留在可视区域外。
      useEffect(() => {
        setUnavailable(false)
        setMotionFailed(false)
        setClipFailed(false)
        const row = modal.current?.querySelector('.lx-thumbs')
        const thumb = row?.querySelector('[aria-pressed=true]')
        if (!thumb) return
        const view = row.getBoundingClientRect(), box = thumb.getBoundingClientRect()
        if (box.left < view.left + 3 || box.right > view.right - 3) row.scrollLeft += (box.left + box.right - view.left - view.right)/2
        if (row.contains(document.activeElement)) thumb.focus({ preventScroll: true })
      }, [selected, tab])
      const request = useRef(null)
      const dismiss = () => {
        request.current?.abort()
        request.current = null
        dismissDialog(modal.current,close)
      }
      const authorized = useRef(false)
      const access = statusHub.accessEpoch()
      useEffect(() => {
        if (!owner) return
        authorized.current = true
        const cancel = () => {
          authorized.current = false
          request.current?.abort()
          request.current = null
        }
        const off = statusHub.subscribe(s => {
          if (!s?.studio || access !== statusHub.accessEpoch()) { cancel();close() }
        },()=>{})
        return () => { off();cancel() }
      },[owner,access])
      // 串行写入，以返回的版本继续上传封面。冲突时只重读一次，不自动重发写入。
      async function runCustomAction(action,after) {
        if (request.current || !customPortraits || !authorized.current || access!==statusHub.accessEpoch() || !ownerPortraits(statusHub.latest())) return
        const controller = request.current = new AbortController()
        const {signal} = controller
        const live = () => request.current===controller && access===statusHub.accessEpoch()
        const timer = setTimeout(()=>controller.abort(),45000)
        const revision = customPortraits.revision
        let failure = 'failed'
        async function send(data,blob) {
          signal.throwIfAborted()
          const path = blob ? '/upload?'+new URLSearchParams(data) : ''
          const response = await fetch(API_BASE+'/custom-portraits'+path,{
            method:data?'POST':'GET',signal,credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',
            ...(data && {headers:{'content-type':blob ? blob.type || 'application/octet-stream' : 'application/json'},
              body:blob || JSON.stringify(data)}),
          })
          if (!live()) return
          if (response.status===401 || response.status===403) return statusHub.revoke()
          const result = await response.json()
          if (!live()) return
          if (!response.ok || result?.ok!==true) {
            if (data && result?.reason==='stale') {
              await send()
              throw new Error('stale')
            }
            throw new Error(result?.reason)
          }
          if (!statusHub.updatePortraits(result)) throw new Error('stale')
          return result
        }
        setCustomBusy(action.file?'upload':'write')
        setCustomError('')
        try {
          if (action.file) {
            const {file} = action
            failure = 'decode'
            const cover = await checkImport(file,signal)
            failure = 'failed'
            const name = [...file.name.replace(/\.[^.]+$/u,'').trim()].slice(0,32).join('')
            const result = await send({revision,...(name && {name})},file)
            if (!live()) return
            const id = result.item.id
            setTab('custom')
            select(id)
            if (cover) {
              failure = 'poster'
              await send({role:'poster',id,revision:result.revision},cover)
            }
          } else if (action.action==='poster') {
            failure = 'poster'
            const cover = await videoPoster(customMediaUrl(action.id),signal)
            await send({id:action.id,role:'poster',revision},cover)
          } else {
            const result = await send({...action,revision})
            if (live() && result) after?.(result)
          }
        } catch (error) {
          if (live()) {
            const code = ['stale','too-large','unsupported-media','limit'].includes(error.message) ? error.message : failure
            setCustomError(t('portrait.custom.err.'+code))
          }
        } finally {
          clearTimeout(timer)
          if (live()) { request.current=null;setCustomBusy(false) }
        }
      }
      function handleUpload(event) {
        const file=event.target.files?.[0]
        event.target.value=''
        if (file) void runCustomAction({file})
      }
      function apply(id) {
        if (customBusy || request.current) return
        const custom = customById.has(id)
        const commit = () => dismissDialog(modal.current,()=>choose(custom ? 'auto' : id))
        if (custom || customPortraits?.activeId) void runCustomAction({action:'select',id:custom ? id : null},commit)
        else commit()
      }
      const activity = { '03':'listening','07':'working','08':'drowsy','09':'rest' }[selected] || 'awake'
      const posIndex = visibleIds.indexOf(selected)
      return h('dialog', { className: 'lx-gallery', ref: modal, 'aria-label': t('portrait.gallery'),
        onCancel: (e) => { e.preventDefault(); dismiss() },
        onClick: (e) => { if (e.target === e.currentTarget) dismiss() },
        onKeyDown: (e) => {
          if (customBusy && e.key!=='Escape') return
          if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault()
            if (visibleIds.length) select(e.key === 'Home' ? visibleIds[0] : visibleIds[visibleIds.length-1])
          }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            move(e.key === 'ArrowRight' ? 1 : -1)
          }
          if (e.key === 'Escape') { e.preventDefault(); dismiss() }
        },
      },
        h('div', { className: 'lx-gallery-sheet' },
          h('div', { className: 'lx-gallery-head' },
            h('strong', null, h(Glyph, { name: 'gallery' }), t('portrait.gallery')),
            h('span', { 'aria-live': 'polite' }, visibleIds.length ? ((posIndex >= 0 ? posIndex : 0) + 1) + ' / ' + visibleIds.length : '0 / 0'),
            h('button', { type: 'button', className: 'lx-motion', 'aria-pressed': motion && !systemStill, disabled:systemStill, onClick: toggleMotion },
              h(Glyph, { name: 'spark', size: 14 }), ' ', t('presence.motion')),
            h('button', { type: 'button', className: 'lx-icon-button', onClick: dismiss, 'aria-label': t('portrait.close') },
              h(Glyph, { name: 'close' }))),
          owner && customPortraits && h('div', { className: 'lx-gallery-tabs' },
            h('div',{className:'lx-gallery-filter',role:'group','aria-label':t('portrait.gallery')},
            [['all','portrait.custom.all'],['builtin','portrait.custom.builtin'],['custom','portrait.custom.mine']].map(([k,labelKey]) =>
              h('button', { key: k, type: 'button', 'aria-pressed': tab === k, 'data-lianxi-gallery-tab': k, disabled:!!customBusy,
                onClick: () => {
                  setTab(k)
                  select(selected)
                } }, t(labelKey), k==='custom' && customItems.length>0 && h('span',null,' '+customItems.length)))),
            h('button', { type: 'button', disabled: !!customBusy,
              'data-lianxi-custom-import': true, onClick: () => fileInput.current?.click() },
              h(Glyph, { name: 'gallery', size: 14 }), ' ', t(customBusy==='upload' ? 'portrait.custom.importing' : 'portrait.custom.import')),
            h('input', { ref: fileInput, type: 'file', hidden: true, 'data-lianxi-custom-file': true,
              accept: 'image/png,image/jpeg,image/webp,video/mp4,video/webm', onChange: handleUpload })),
          owner && h('p', { className: 'lx-sub', style: { margin: 0 } },
            t(customPortraits ? 'portrait.custom.importHint' : 'portrait.custom.err.unavailable')),
          customError && h('p', { className: 'lx-notice', role: 'alert', 'data-lianxi-notice': 'error', style: { margin: 0 } }, customError),
          visibleIds.length === 0 ? h('p', { className: 'lx-notice' }, t('portrait.custom.empty')) : h('div', { className: 'lx-gallery-picture' },
            h(isBuiltin?'button':'div', { className:'lx-scene-full', 'data-scene':selected,
              ...(isBuiltin && {type:'button',disabled:!allowPreview,'aria-label':name(selected)+' · '+t('portrait.hint'),...input}) },
              selectedCustom
                ? h(CustomPortraitSurface, { key:selected+retry, item:selectedCustom, control:actor, motion, activity, active:true,
                    onLoad: () => setUnavailable(false), onError: () => setUnavailable(true), onClipFailure: setClipFailed })
                : h(ActorSurface, { key:selected, id:selected, t, control:actor, motion, activity, asleep:false, active:true,
                    onLoad:()=>setUnavailable(false), onError:()=>setUnavailable(true), onMotionError:()=>setMotionFailed(true), onClipFailure:setClipFailed })),
            visibleIds.length>1 && [-1, 1].map((n) => h('button', { type: 'button', key: n, className: 'lx-icon-button', disabled:!!customBusy,
              onClick: () => move(n), 'aria-label': t(n < 0 ? 'portrait.prev' : 'portrait.next') },
              h(Glyph, { name: n < 0 ? 'left' : 'chevron' })))),
          visibleIds.length > 0 && h('div', { className:'lx-scene-title' },
            h('strong', null, selectedCustom ? (selectedCustom.name + ' · ' + t(selectedCustom.kind === 'video' ? 'portrait.custom.videoTag' : 'portrait.custom.imageTag')) : (selected + ' · ' + name(selected))),
            broken ? h('button',{type:'button',className:'lx-clip-retry','data-lianxi-retry':selected,
              onClick:()=>{if (actor.current?.id===selected) actor.current.retry();else setRetry(n=>n+1)}},
              t(clipFailed?'portrait.custom.failed':'portrait.custom.imageFailed')+' · '+t('portrait.custom.retry'))
              : selectedCustom && selectedCustom.kind==='video' && !selectedCustom.hasPoster && owner
                ? h('button',{type:'button',className:'lx-clip-retry',disabled:!!customBusy,
                    onClick:()=>runCustomAction({action:'poster',id:selected})},t('portrait.custom.retryPoster'))
              : selectedCustom ? h('span',{role:'status'},[
                  customPortraits.activeId===selected && t('portrait.custom.activeNow'),
                  customPortraits.avatarId===selected && t('portrait.custom.avatarNow'),
                  selectedCustom.kind==='video' && (systemStill || !motion) && t(systemStill?'portrait.systemStill':'portrait.noMotion'),
                ].filter(Boolean).join(' · '))
              : clipFailed && motion && !systemStill && !motionFailed ? h('button', { type:'button', className:'lx-clip-retry',
              onClick:()=>{ setClipFailed(false); actor.current?.retry() } }, t('portrait.retryClip'))
              : isBuiltin && h('span', { role:'status' }, t(previewHint))),
          isBuiltin && h('div', { className:'lx-preview-row', role:'group', 'aria-label':t('portrait.audition') },
            ['pat','poke','feed','special'].map(kind=>h('button', { key:kind, type:'button', 'data-preview-action':kind,
              'data-playing':preview?.kind===kind || (kind==='special' && preview?.kind==='ambient'), disabled:!allowPreview,
              onClick:()=>tryAction({ kind }) },
              h(Glyph,{ name:kind==='special'?'spark':kind, size:16 }), caption(kind)))),
          selectedCustom && owner && h('div', { className: 'lx-custom-bar', 'data-lianxi-custom-controls': selectedCustom.id },
            h('div', { className: 'lx-custom-row' },
              h('strong', { style: { fontSize: '12px' } }, t('portrait.custom.bindTitle')),
              h('div', { className: 'lx-custom-slots' },
                CUSTOM_SLOTS.map(slot => {
                  const bound = customPortraits?.slotMap?.[slot] === selectedCustom.id
                  return h('button', { key: slot, type: 'button', 'aria-pressed': bound, disabled: !!customBusy || !!broken && !bound,
                    'data-lianxi-bind-slot': slot,
                    onClick: () => runCustomAction({ action:'bind',slot,id:bound?null:selected },()=>{if (!bound)choose('auto',true)}) },
                    t('portrait.custom.slot.' + slot))
                }))),
            h('div', { className: 'lx-custom-row' },
              selectedCustom.hasPoster && h('button', { type: 'button', className: 'lx-light-act', disabled: !!customBusy || !!broken && customPortraits.avatarId!==selected,
                'data-lianxi-custom-avatar': true,
                onClick: () => runCustomAction({ action: 'avatar', id: customPortraits?.avatarId === selectedCustom.id ? null : selectedCustom.id }) },
                t(customPortraits.avatarId===selected ? 'portrait.custom.clearAvatar' : selectedCustom.kind==='video'?'portrait.custom.posterAvatar':'portrait.custom.setAvatar')),
              confirmDelete!==selected
                ? h('button', { type: 'button', className: 'lx-light-act lx-danger-act', disabled: !!customBusy, 'data-lianxi-custom-delete': true,
                    onClick: () => setConfirmDelete(selected) }, t('portrait.custom.delete'))
                : h('span', { className: 'lx-custom-row' },
                    h('small', null, t('portrait.custom.deleteConfirm')),
                    h('button', { type: 'button', className: 'lx-light-act', disabled: !!customBusy, onClick: () => setConfirmDelete(null) }, t('profiles.cancel')),
                    h('button', { type: 'button', className: 'lx-primary', disabled: !!customBusy, 'data-lianxi-custom-delete-confirm': true,
                      onClick: () => runCustomAction({ action: 'delete', id: selectedCustom.id, confirmed: true }, () => {
                        select(null)
                      }) }, t('portrait.custom.delete'))))),
          h('div', { className: 'lx-thumbs' },
            visibleIds.map((id) => {
              const ci = customById.get(id)
              return h('button', { type:'button', key:id, disabled:!!customBusy, onClick:()=>select(id), title:name(id),
                'data-art': id, 'aria-label': name(id), 'aria-pressed': id === selected },
                ci
                  ? (ci.hasPoster
                      ? h('img', { src: customMediaUrl(ci.id, ci.kind === 'video'), alt: '', draggable: false })
                      : h('span', { className: 'lx-thumb-video-ph' }, t('portrait.custom.videoTag')))
                  : h('img', { src: portraitUrl(id), alt: '', draggable: false }),
                ci && h('span', { className: 'lx-thumb-badge' }, t(ci.kind === 'video' ? 'portrait.custom.videoTag' : 'portrait.custom.imageTag')))
            })),
          selected && h('div', { className: 'lx-gallery-choices' },
            h('button', { type:'button',className:'lx-light-act','data-lianxi-use-portrait':'auto',
              'aria-pressed':chosen==='auto' && !customPortraits?.activeId, disabled:!!customBusy,
              onClick:()=>apply('auto') },h(Glyph,{name:'spark',size:16}),t(customItems.length?'portrait.custom.auto':'portrait.auto')),
            h('button', { type:'button',className:'lx-primary','data-lianxi-use-portrait':selected,
              disabled:!!customBusy || unavailable || !!broken || !selected,onClick:()=>apply(selected) },
              h(Glyph,{name:'check',size:16}),t(selectedCustom?'portrait.custom.pin':'portrait.use')))))
    }

    // 内置场景偏好只存本机，自定义形象以服务端选择为准。
    function FacePanel({ status, portrait, activity, t, gallery, setGallery }) {
      const { top, theme, feeling } = portrait
      const [choice, setChoice] = useState(() => getPreference(PORTRAIT_KEY))
      const galleryButton = useRef(null)
      const [motion, setMotion] = useState(() => getPreference('lianxi.motion') !== 'still')
      const toggleMotion = () => {
        savePreference('lianxi.motion', motion ? 'still' : 'live')
        setMotion(!motion)
      }
      const [failed, setFailed] = useState(null)
      const [clipFailed, setClipFailed] = useState(null)
      const systemStill = useSystemStill()
      const [flash, setFlash] = useState(null)
      const [pending, setPending] = useState(false)
      const [notice, setNotice] = useState('')
      const [sleeping, setSleeping] = useState(false)
      const clock = status.clock || {}
      const asleep = clock.asleep === true
      const customPortraits = ownerPortraits(status)
      const chosen = PORTRAITS.includes(choice) || choice === 'pixel' ? choice : 'auto'
      const activeCustom = resolveCustomPortrait(customPortraits, status, theme, activity, chosen)
      const actor = useRef(null)
      const held = useRef(null)
      // 一次互动始终在点击时的人物上演完，不能因为情绪回执突然换成另一张图。
      const hold = !asleep && (pending || flash) && PORTRAITS.includes(held.current) && held.current
      // 固定场景只决定醒时画面。睡眠暂用原生闭眼片（或绑定的入睡动画），醒来保持本机原有选择。
      const current = activeCustom ? activeCustom.id : asleep ? '09' : PORTRAITS.includes(chosen) ? chosen : hold || portraitFor(status, theme, activity)
      const pixel = chosen === 'pixel'
      const face = useRef(null)
      const timer = useRef(null)
      const seq = useRef(0)
      const busy = useRef(false)
      const alive = useRef(true)
      const off = status.config?.engineEnabled === false || activity === 'offline'
      const disabled = off || status.config?.feelEnabled === false || asleep
      const interactionVersion = useRef(0)
      const clearFlash = () => { clearTimeout(timer.current); setFlash(null); setNotice('') }
      useEffect(() => {
        alive.current = true
        return () => { alive.current = false; clearTimeout(timer.current) }
      }, [])
      useEffect(() => {
        if (disabled) { interactionVersion.current++; clearFlash() }
      }, [disabled])
      const choose = (value,keepOpen=false) => {
        interactionVersion.current++
        clearFlash(); setFailed(null); setChoice(value)
        if (!keepOpen) setGallery(null)
        savePreference(PORTRAIT_KEY, value)
      }
      const tell = (message) => {
        setNotice(message)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => { setFlash(null); setNotice('') }, 2400)
      }
      const touch = async (kind, side = 1, hit) => {
        if (disabled || sleeping || busy.current) return
        const id = globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + (++seq.current) + '-' + Math.random().toString(36).slice(2)
        busy.current = true
        held.current = current
        setPending(true)
        const version = interactionVersion.current
        clearFlash()
        try {
          const result = await postJson('/interact', { kind, eventId: id }, () => alive.current)
          if (!alive.current || version !== interactionVersion.current) return
          if (result?.ok) {
            face.current?.interact(kind, side)
            if (actor.current?.id === current) actor.current.play?.({ kind, side, x:hit?.x, y:hit?.y })
            setFlash({ kind, id })
            timer.current = setTimeout(() => setFlash(null), 2600)
          } else {
            tell(t(result?.reason === 'cooldown' ? 'portrait.slow' : result?.reason === 'asleep' ? 'portrait.sleeping'
              : result?.reason === 'tidying' ? 'portrait.tidying' : 'portrait.unavailable'))
          }
        } finally {
          busy.current = false
          if (alive.current) setPending(false)
        }
      }
      const reactHere = (hit) => {
        if (off || busy.current || sleeping) return
        if (asleep || hit.kind === 'special' || hit.kind === 'ambient') {
          clearFlash()
          held.current = current
          setFlash({ kind:'special', id:++seq.current, hit })
          timer.current=setTimeout(()=>setFlash(null), 2350)
        } else if (disabled) tell(t('portrait.disabled'))
        else touch(hit.kind,hit.side,hit)
      }
      const input = usePortraitInput(actor,reactHere)
      // 回执随点按立即显示。若同一轮刚切图，等触点交给新角色后再播放本地动作。
      useEffect(() => {
        const hit = flash?.hit
        if (!hit || off || gallery || actor.current?.id !== current) return
        const fin = !asleep && current === '01' && (hit.y == null || hit.y < 480)
        actor.current.play({ ...hit, ...(fin ? { x:553, y:565 } : {}), kind:asleep ? 'ambient' : hit.kind })
      }, [flash])
      const sleep = async () => {
        if (sleeping || off || busy.current) return
        setSleeping(true); clearFlash()
        try {
          const result = await postJson('/sleep', { asleep: !asleep }, () => alive.current)
          if (alive.current && !result?.ok) tell(t('portrait.sleepFailed'))
        } finally { if (alive.current) setSleeping(false) }
      }
      const name = feelingName(t, portrait, asleep)
      const label = portrait.label || portrait.description ? name : ''
      const caption = !asleep && !label && top?.value >= .035
        ? t('status.face.dominant', { dim: top.dim, value: top.value.toFixed(2) }) : name
      const toggleMode = () => {
        if (!pixel) choose('pixel')
        else choose('auto')
      }
      return h('section', { className: 'lx-portrait', 'data-lianxi-face': true,
        'data-activity': activity, 'data-motion': motion ? 'live' : 'still', 'data-pixel': pixel, 'data-art': current },
        h('div', { className: 'lx-portrait-frame' },
          pixel ? h(PixelFace, { status, portrait, label, control: face, touch, disabled:disabled || pending || sleeping, motion:motion && !off && !gallery }) :
            h('button', {
              type: 'button', className: 'lx-live-art', 'aria-label': asleep ? t('portrait.sleeping') : t('portrait.hint'),
              title: asleep ? t('portrait.sleeping') : t('portrait.hint'), 'aria-keyshortcuts':'1 2 3 4',
              disabled: off || pending || sleeping,
              ...(activeCustom ? { onClick: () => { if (!disabled) touch('pat', 1) } } : input),
            }, activeCustom
              ? h('span', { className: 'lx-scenes', 'aria-hidden': 'true' },
                  h('span', { className: 'lx-picture-layer', 'data-pic': activeCustom.id, 'data-front': true, 'data-loaded': true },
                    h(CustomPortraitSurface, { key:activeCustom.id, item: activeCustom, control:actor, activity, motion, active: !gallery,
                      onLoad: () => setFailed(null), onError: () => setFailed(activeCustom.id),
                      onClipFailure: failed => setClipFailed(failed ? activeCustom.id : null) })))
              : h(PortraitLayers, { id: current, t, asleep, activity, motion, active:!gallery, control:actor, feeling,
                  onError:setFailed, onClipFailure:setClipFailed })),
          !pixel && !gallery && !off && motion && !systemStill && clipFailed===current &&
            h('button',{type:'button',className:'lx-clip-retry','data-lianxi-retry':current,
              onClick:()=>{ if(actor.current?.id===current)actor.current.retry() }},t('portrait.retryClip')),
          h('div', { className: 'lx-glass-top' },
            h(LiveClock, { status, activity, t }),
            h('div', { className: 'lx-tools' },
              h('button', { type: 'button', 'aria-pressed': pixel, title: t(pixel ? 'portrait.art' : 'portrait.pixel'),
                'aria-label': t(pixel ? 'portrait.art' : 'portrait.pixel'), className: 'lx-glass-button', onClick: toggleMode },
                h(Glyph, { name: pixel ? 'lotus' : 'pixel', size: 17 })),
              h('button', { type: 'button', className: 'lx-glass-button', onClick: () => setGallery({tab:'all',opener:galleryButton}),
                ref: galleryButton, 'data-lianxi-gallery': true, title: t('portrait.gallery'), 'aria-label': t('portrait.gallery') },
                h(Glyph, { name: 'gallery', size: 17 })))),
          h('div', { className: 'lx-face-hud' },
            h('div', { className: 'lx-feeling' },
              h(Blossom),
              h('strong', { className: 'lx-face-caption', title: caption }, name)),
            status.emotion?.moodText && h('span', { className: 'lx-face-mood-pill' }, status.emotion.moodText),
            !pixel && !activeCustom && h('button', { type:'button', className:'lx-encore', disabled:off || pending || sleeping,
              'data-lianxi-encore': current, title:t('portrait.scene.'+current),
              onClick:()=>reactHere({kind:'special',side:1}) },
              h(Glyph,{ name:'spark',size:15 }), t('portrait.play.'+(asleep ? '09' : current)))),
          flash && h('span', { key:flash.id, className:'lx-touch-glow', role:'status' },
            h(Glyph, { name: flash.kind === 'pat' ? 'heart' : flash.kind === 'feed' ? 'feed' : 'spark', size: 15 }),
            t(flash.kind==='special' ? 'portrait.play.'+(asleep ? '09' : current) : 'portrait.'+flash.kind+'Ack')),
          h('span', { role: 'status', className: 'lx-touch-hint' }, notice || (!pixel && failed===current && t(activeCustom?'portrait.custom.imageFailed':'portrait.unavailable')))),
        h('div', { className: 'lx-face-actions' },
          ['pat', 'poke', 'feed'].map((kind) => h('button', {
            type: 'button', key: kind, className: 'lx-mini-btn', 'data-lianxi-interact': kind,
            disabled: disabled || pending || sleeping, onClick: () => touch(kind),
            title: disabled ? t(asleep ? 'portrait.sleeping' : 'portrait.disabled') : t('hud.act.' + kind),
          }, h('i', null, h(Glyph, { name: kind, size: 21 })), h('span', null, t('hud.act.' + kind)))),
          h('button', { type: 'button', className: 'lx-mini-btn', disabled: off || pending || sleeping, onClick: sleep,
            'data-lianxi-sleep': true },
            h('i', null, h(Glyph, { name: asleep ? 'sun' : 'moon', size: 21 })),
            h('span', null, asleep ? t('hud.QuickWake') : t('hud.QuickSleep')))),
        gallery && h(PortraitGallery, { t, current, chosen, choose, motion, toggleMotion, opener:gallery.opener, initialTab:gallery.tab,
          customPortraits, owner: status.studio === true && !window.__LIANXI_PREVIEW__, close: () => setGallery(null) }))
    }

    /** 能量、困意、脑疲劳、心境。心境为双向量，零值落在圆环中点。 */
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
        { key: 'mood', label: t('hud.ring.mood'), pct: moodPct, disp: Math.abs(moodRaw) < .05 ? '0.0' : (moodRaw > 0 ? '+' : '') + moodRaw.toFixed(1), unit: '', tone: moodRaw < -0.25 ? 'danger' : moodRaw > 0.2 ? 'ok' : 'brand' },
      ]
      return h('div', { className: 'lx-rings', 'data-lianxi-rings': true },
        items.map((it) => h('div', { className: 'lx-ring', key: it.key, 'data-tone': it.tone },
          h('div', { className: 'lx-ring-dial' },
            h('svg', { className: 'lx-ring-svg', viewBox: '0 0 48 48', 'aria-hidden': 'true' },
              h('circle', { className: 'lx-ring-trk', cx: 24, cy: 24, r: 20, pathLength: 100 }),
              h('circle', {
                className: 'lx-ring-arc',
                cx: 24, cy: 24, r: 20, pathLength: 100,
                style: { strokeDasharray: `${Math.max(0, it.pct)} 100` },
              }),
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
      const icons = { vitals: 'pulse', brain: 'nodes', self: 'lotus', vault: 'book', core: 'heart', ai: 'spark', gov: 'shield', keys: 'shield' }
      return h('nav', { className: 'lx-deck-nav', role: 'tablist' },
        tabs.map((tab, idx) => h('button', {
          key: tab.id, type: 'button', role: 'tab', className: 'lx-deck-btn',
          'aria-selected': active === tab.id, tabIndex: active === tab.id ? 0 : -1,
          'data-lianxi-subtab': tab.id, onClick: () => onSelect(tab.id),
          onKeyDown: (event) => {
            const n = tabs.length
            const pos = { ArrowRight: (idx + 1) % n, ArrowLeft: (idx - 1 + n) % n, Home: 0, End: n - 1 }[event.key]
            if (pos === undefined) return
            event.preventDefault()
            event.currentTarget.parentNode.children[pos].focus()
            onSelect(tabs[pos].id)
          },
        }, h(Glyph, { name: icons[tab.id], size: 17 }), h('span', { className: 'lx-deck-label' }, tab.label))))
    }

    function TopBar({ status, t }) {
      if (!status) return null
      const network = status.tunnel || {}
      const values = [
        ['book', 'memory', Number(status.memory) || 0],
        ['nodes', 'nodes', Array.isArray(network.nodes) ? network.nodes.length : Number(network.nodes ?? network.total ?? 0)],
        ['spark', 'thoughts', status.loop?.desires?.length || 0],
      ]
      return h('div', { className: 'lx-topbar' }, values.map(([icon, label, count]) =>
        h('span', { key: label }, h(Glyph, { name: icon, size: 15 }), t('overview.' + label), h('b', null, count))))
    }

    function Connection({ conn, t }) {
      const preview = window.__LIANXI_PREVIEW__ === true
      return h('span', { className: 'lx-conn', 'data-lianxi-conn': conn },
        preview ? t('portrait.demo') : t('head.' + conn))
    }

    function GuideLinks({t,go}) {
      const topics=[
        ['profile','heart','guide.profile'],['model','spark','prefs.model'],['budget','gauge','prefs.budget'],
        ['image','shield','guide.image'],['studio','book','studio.launch'],['skills','nodes','overview.skills'],
      ]
      const status=statusHub.latest()
      const access=statusHub.accessEpoch()
      return h('div',{className:'lx-guide-links'},topics.map(([id,icon,title])=>{
        const unavailable=(id==='profile' || id==='studio') && status?.studio!==true
        const hint=unavailable?'unavailable':id==='model' && !status?.model?.connected?'modelSetup':id+'Help'
        return h('button',{key:id,type:'button','data-lianxi-guide-to':id,disabled:unavailable,
          onClick:()=>{if (!unavailable && access===statusHub.accessEpoch()) go(id)}},
          h(Glyph,{name:icon}),h('span',null,h('strong',null,t(title)),h('small',null,t('guide.'+hint))),
          !unavailable && h(Glyph,{name:'chevron',size:15}))
      }))
    }

    function LianxiShell({ t }) {
      const [view, setView] = useState('status')
      const [destination, setDestination] = useState(null)
      const [leaveTarget,setLeaveTarget] = useState(null)
      const studioDirty = useRef(false)
      const [conn, setConn] = useState('loading')
      const [, setName] = useState(null)
      const [night, setNight] = useState(() => getPreference('lianxi.theme') === 'night')
      const shell = useRef(null)
      useEffect(() => statusHub.subscribe(s => { setConn('online');setName(companionNameFrom(s)) }, () => setConn('offline')), [])
      const pages = [
        { id: 'status', icon: 'heart', body: StatusBody },
        { id: 'work', icon: 'tool', body: WorkBody },
        { id: 'skills', icon: 'spark', body: SettingsBody },
        { id: 'settings', icon: 'sliders', body: SettingsBody },
      ]
      const current = pages.find((v) => v.id === view) || pages[0]
      function guideTo(target) {
        if (target==='profile') return window.dispatchEvent(new CustomEvent('lianxi:edit-self-profile'))
        go(target==='studio'?'status':target==='skills'?'skills':'settings',target)
      }
      const fromGuide=destination==='studio'||destination==='skills'
      function navigate(id) {
        if (view==='status' && studioDirty.current) setLeaveTarget(id)
        else go(id)
      }
      function go(id,target=null) {
        setDestination(id==='guide'?'guide':target)
        setLeaveTarget(null)
        setView(id==='guide'?'settings':id)
        shell.current?.scrollIntoView?.({ block:'start' })
      }
      return h('div', { className: 'lx-shell', 'data-night': night, 'data-lianxi-view':view, ref: shell },
        h('header', { className: 'lx-shell-top' },
          h(Brand),
          h('nav', { className: 'lx-shell-nav', 'aria-label': t('overview.nav') },
            pages.map((v) => h('button', { key: v.id, type: 'button', className: 'lx-shell-nav-item',
              'data-view': v.id, 'aria-current': view === v.id ? 'page' : undefined,
              onClick: () => { if (view!==v.id) navigate(v.id) } }, h(Glyph, { name: v.icon, size: 17 }), t('overview.' + v.id)))),
          h('div', { className: 'lx-shell-extra' },
            h(Connection, { conn, t }),
            h('button', { type: 'button', className: 'lx-icon-button', 'aria-label': t('overview.night'),
              'aria-pressed': night, title: t('overview.night'), onClick: () => {
                savePreference('lianxi.theme', night ? 'day' : 'night')
                setNight(!night)
              } }, h(Glyph, { name: night ? 'sun' : 'moon' })))),
        h('main', { className: 'lx-shell-main' },
          fromGuide && h('button',{type:'button',className:'lx-guide-back','data-lianxi-guide-return':true,
            onClick:()=>navigate('guide')},h(Glyph,{name:'left',size:17}),t('guide.return')),
          h(current.body, {key:view,t,studioDirty,destination,guideTo,skillsOnly:view==='skills',onSkills:()=>go('skills')})),
        h(SelfSetup,{t,shell,guideTo}),
        leaveTarget && h(ConfirmDialog, {
          title:t('studio.leaveTitle'), body:t('studio.leaveBody'),
          cancelLabel:t('studio.stay'), confirmLabel:t('studio.leave'),
          onCancel:() => setLeaveTarget(null), onConfirm:() => go(leaveTarget),
        }))
    }

    // 工作页的插画和设置页的小头像共享人物动作，轻触只预览，不代发正式互动。
    function Cameo({ t, id, activity, feeling, small = false }) {
      const { customPortraits } = useBrandIdentity()
      if (activity==='asleep') id='09'
      const customItem = resolveCustomPortrait(customPortraits, { clock: { asleep: activity === 'asleep' } }, '', activity, 'auto')
      const systemStill = useSystemStill()
      const actor = useRef(null)
      const [hover, setHover] = useState(false)
      const [effect, setEffect] = useState(null)
      const timer = useRef(null)
      const still = systemStill || getPreference('lianxi.motion') === 'still'
      const offline = activity === 'offline' || activity === 'paused'
      const action = activity === 'asleep' ? 'ambient' : small ? 'poke' : 'special'
      const title = customItem ? customItem.name : t(small ? 'portrait.pokeAck' : 'portrait.play.'+id)
      useEffect(() => () => clearTimeout(timer.current),[])
      useEffect(() => {
        if (effect && !customItem) actor.current?.play({kind:action, side:1})
      },[effect])
      return h('button', { type:'button', className:small ? 'lx-preferences-intro-mark' : 'lx-work-art',
          'data-cameo':customItem ? customItem.id : id, 'aria-label':title+' · '+t('portrait.audition'), disabled:offline || still, title,
          onPointerEnter:()=>setHover(true),
          onPointerLeave:()=>setHover(false),
          onClick:()=>{
            actor.current?.retry()
            clearTimeout(timer.current)
            setEffect({kind:action})
            timer.current=setTimeout(()=>setEffect(null),2300)
          } },
        h('span', {className:'lx-cameo-picture'},
          customItem
            ? h(CustomPortraitSurface, { key: customItem.id, item: customItem, control:actor, activity,
                motion: !still && (!small || hover || !!effect), active: true })
            : h(ActorSurface, {key:id, id, t, control:actor, activity, asleep:activity==='asleep', feeling,
                motion:!still && (!small || hover || !!effect), active:true })))
    }


    function WorkBody({ t }) {
      const [snapshot, setSnapshot] = useState(null)
      const [error, setError] = useState(null)
      const [pending, setPending] = useState(false)
      const [saveFailed, setSaveFailed] = useState(false)
      const alive = useRef(false)
      useEffect(() => {
        alive.current = true
        const off = statusHub.subscribe((s) => { setSnapshot(s); setError(null) }, (m) => setError(m))
        return () => { alive.current = false; off() }
      }, [])
      const workOn = snapshot?.config?.workModeEnabled === true
      const toggle = async (next) => {
        setPending(true)
        setSaveFailed(false)
        const r = await postJson('/config', { patch: { workModeEnabled: next } }, () => alive.current)
        setPending(false)
        if (r?.ok && r.config) setSnapshot((prev) => prev && { ...prev, config: r.config })
        else setSaveFailed(true)
      }
      if (!snapshot) {
        return h('div', { className: 'lx-page', 'data-lianxi-status': 'loading' },
          h(PageHead, { t, part: 'work', conn: error === null ? 'loading' : 'offline' }),
          h('p', { className: 'lx-notice' }, error === null ? t('status.loading') : t('status.unavailable')))
      }
      return h('div', { className: 'lx-page lx-work', 'data-lianxi-status': 'ready', 'data-work': workOn },
        h(PageHead, { t, part: 'work', conn: error ? 'offline' : 'online' }),
        h('section', { className: 'lx-work-cover' },
          h(Cameo, { t, id:snapshot.clock?.asleep ? '09' : workOn ? '07' : '08',
            activity:currentActivity(snapshot,!!error), feeling:portraitMood(snapshot).feeling }),
          h('div', { className: 'lx-work-content' },
            h('span', { className: 'lx-work-tag' }, h(Glyph, { name: 'tool', size: 17 }), t('work.title')),
            h('h2', null, t(workOn ? 'work.focus' : 'work.normal')),
            h('p', { 'data-lianxi-notice': workOn ? 'ok' : 'info', role: 'status' },
              t(workOn ? 'work.switch.on' : 'work.switch.off')))),
        h('section', { className: 'lx-section lx-work-control' },
          h(SwitchRow, { label: t('work.switch.label'), hint: t('work.switch.hint'),
            checked: workOn, disabled: pending || !!error, onChange: toggle }),
          saveFailed && h('p', { className: 'lx-notice', role: 'alert', 'data-lianxi-notice': 'error' }, t('work.failed'))),
        h('div', { className: 'lx-work-grid' },
          h('section', { className: 'lx-section' },
            h('h3', { className: 'lx-section-title' }, h(Glyph, { name: 'pulse' }), t('work.status.title')),
            h(VitalRings, { clock: snapshot.clock, emotion: snapshot.emotion, t }),
            h(TopBar, { status: snapshot, t })),
          h('section', { className: 'lx-section' },
            h('h3', { className: 'lx-section-title' }, h(Glyph, { name: 'feather' }), t('work.hint')),
            h('ul', { className: 'lx-list' }, ['heart','spark','moon'].map((icon, n) =>
              h('li', { className: 'lx-work-note', key: icon }, h(Glyph, { name: icon, size: 17 }), t('work.li' + (n + 1))))))))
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

    function clamp01(value) {
      return Math.min(1, Math.max(0, Number(value) || 0))
    }

    // 旧配置允许一位小时；原生时间控件及新提交统一为两位小时。
    function formatClockTime(value) {
      return typeof value === 'string' && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(value) ? value.padStart(5, '0') : ''
    }

    // ---- 引擎接口 ----
    // DSH 可以挂在剥离前缀的代理后。模块由宿主装入，import() 也必须从文档的同源根目录计算。
    const API_BASE = (() => {
      const root = '/api/lianxi'
      if (typeof document === 'undefined' || !document.baseURI) return root
      const origin = window.location?.origin
      if (!origin || !/^https?:\/\//.test(origin)) return root
      try {
        const url = new URL('api/lianxi', document.baseURI)
        // 跨源 base 或 //host 形式的路径要锁定源站，避免发送到别的域。
        return url.origin === origin && !url.pathname.startsWith('//') ? url.pathname : origin + root
      } catch { return origin + root }
    })()

    const completedRows = rows => rows?.map(row=>row.models===undefined ? {...row,models:null} : row)

    // 服务端每帧只发一行 JSON。UTF-8 字符和帧边界都可能跨多个网络分块。
    async function readModelStream(response,signal,show) {
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = '', revision, providers
      try {
        while (!signal.aborted) {
          const chunk = await reader.read()
          if (chunk.done || signal.aborted) break
          const lines = (pending+decoder.decode(chunk.value,{stream:true})).split('\n')
          pending = lines.pop()
          for (const line of lines) {
            if (!line.startsWith('data:')) continue
            const frame = JSON.parse(line.slice(5))
            if (frame.type === 'end') {
              if (!providers || !['partial','complete'].includes(frame.reason)) return {ok:false,reason:frame.reason}
              return {ok:true,modelCatalogRevision:revision,providers:completedRows(providers)}
            }
            if (frame.type === 'providers' && !providers && Array.isArray(frame.providers) &&
                frame.providers.every(p=>typeof p?.provider==='string')) {
              providers = frame.providers
              revision = frame.modelCatalogRevision
            } else if (frame.type === 'models' && providers && (frame.models===null || Array.isArray(frame.models))) {
              providers = providers.map(p=>p.provider === frame.provider ? {...p,models:frame.models} : p)
            } else return {ok:false}
            show(providers,revision)
          }
        }
        return {ok:false}
      } finally { reader.cancel().catch(()=>{}) }
    }

    async function getJson(path, controller, stream) {
      // 旧宿主的完整目录可能较慢。仅限制只读请求，写操作不做超时重发。
      const timeout = setTimeout(() => controller.abort(), path === '/models' ? 600_000 : 15_000)
      try {
        const response = await fetch(API_BASE + path, { method: 'GET', signal: controller.signal,
          ...(stream && typeof ReadableStream === 'function' && typeof TextDecoder === 'function' &&
            {headers:{accept:'text/event-stream'},cache:'no-store',mode:'same-origin',redirect:'error'}) })
        if (response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) statusHub.revoke()
          return {ok:false, reason:'forbidden'}
        }
        if (stream && response.ok && response.headers?.get?.('content-type')?.startsWith('text/event-stream')) {
          return await readModelStream(response,controller.signal,stream)
        }
        return await response.json()
      } catch (cause) {
        if (controller.signal.aborted) return { ok: false, reason: 'timeout' }
        return { ok: false, reason: 'network', message: String(cause) }
      } finally {
        clearTimeout(timeout)
      }
    }

    async function postJson(path, body, active, signal) {
      const access = statusHub.accessEpoch()
      try {
        const response = await fetch(API_BASE + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          ...(signal ? {signal,mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store'} : {}),
          body: JSON.stringify(body),
        })
        // 只处理当前页面、当前身份的明确拒绝。已提交的写入不取消、不重试。
        if (response.status === 401 || response.status === 403) {
          if (access === statusHub.accessEpoch() && active()) statusHub.revoke()
          return {ok:false,reason:'forbidden'}
        }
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
     * @returns {{close:() => void, revoke:() => void}} 关闭订阅或撤销旧连接。
     */
    function subscribeStatus(onStatus, onError) {
      let disposed = false
      /** @type {EventSource | null} */
      let source = null
      /** @type {ReturnType<typeof setInterval> | null} */
      let timer = null
      let generation = 0
      let poll = null
      let verifying = false

      /** 退回轮询。 */
      const startPolling = () => {
        if (disposed || timer !== null) return
        const active = ++generation
        const tick = async () => {
          if (disposed || poll || active !== generation) return
          poll = new AbortController()
          const result = await getJson('/status', poll)
          // SSE 已恢复或已再次断开时，旧请求不能覆盖快照或释放新一轮的请求。
          if (disposed || active !== generation) return
          poll = null
          if (result.ok === true && result.status !== undefined) {
            onStatus(result.status)
            if (verifying && result.status && !disposed) {
              verifying = false
              connect()
            }
          } else {
            onError(result.message || result.reason || 'unknown')
          }
        }
        timer = setInterval(tick, POLL_INTERVAL_MS)
        if (!verifying) tick()
      }

      /** 停掉轮询。 */
      const stopPolling = () => {
        if (timer !== null) {
          generation++
          clearInterval(timer)
          timer = null
          poll?.abort()
          poll = null
        }
      }

      function connect() {
        if (typeof EventSource === 'undefined') return startPolling()
        try {
          source = new EventSource(EVENTS_URL)
        } catch (cause) {
          onError(String(cause))
          return startPolling()
        }
        const current = source
        current.addEventListener('message', (event) => {
          if (disposed || source !== current) return
          let frame
          try {
            frame = JSON.parse(event.data)
          } catch {
            return
          }
          if (frame !== null && typeof frame === 'object' && frame.type === 'status' && frame.status !== undefined) {
            // 推到了：把轮询兜底关掉，避免两条路同时刷。
            stopPolling()
            onStatus(frame.status,frame.reason)
          }
        })
        current.addEventListener('error', () => {
          if (!disposed && source === current) startPolling()
        })
      }
      function disconnect() {
        stopPolling()
        const old = source
        source = null
        old?.close()
      }
      connect()
      return {
        close() { disposed = true; disconnect() },
        revoke() {
          // 旧连接仍可能有排队的所有者帧。只凭下一次成功的状态读取重新订阅。
          disconnect()
          verifying = true
          startPolling()
        },
      }
    }

    /**
     * 共用的状态订阅：状态页和设置页同时开着，也只占一条 SSE 连接。
     * 浏览器对同源 HTTP/1.1 连接数有限（通常 6 条），一人一条会很快挤占别的请求；
     * 后来的订阅者立刻拿到最近一帧，不用等下一次变化。最后一个退订时才关连接。
     */
    const statusHub = (() => {
      const listeners = new Set()
      let connection = null
      let last = null
      let lastError = null
      let quoteEpoch = 0
      let accessEpoch = 0
      const owner = status => status?.studio === true || !!status?.memoryTiers
      return {
        latest: () => last,
        updatePortraits(data) {
          const prev = ownerPortraits(last)
          if (!prev || !Number.isSafeInteger(data.revision) || !Array.isArray(data.items) || data.revision < prev.revision) return false
          if (data.revision > prev.revision) {
            last = { ...last, customPortraits:data }
            for (const item of [...listeners]) item.onStatus(last,'custom-portraits')
          }
          return true
        },
        quoteEpoch: () => quoteEpoch,
        accessEpoch: () => accessEpoch,
        revoke() {
          connection?.revoke()
          accessEpoch++
          last = null
          lastError = 'forbidden'
          quoteEpoch++
          for (const item of [...listeners]) {
            item.onStatus(null,'denied')
            item.onError(lastError)
          }
        },
        subscribe(onStatus, onError, passive=false) {
          const listener = { onStatus, onError, passive }
          listeners.add(listener)
          if (last !== null) onStatus(last)
          // 缓存和断线可以同时存在，新订阅者也应保留离线提示并停用互动。
          if (lastError !== null) onError(lastError)
          if (!passive && connection === null) {
            connection = subscribeStatus(
              (status,reason) => {
                if (last !== null && owner(last) !== owner(status)) accessEpoch++
                // 在发出通知前作废旧确认。即使 React 合并了连续两帧，改回原值也不复用授权。
                if (status?.configRevision !== last?.configRevision || status?.studio !== last?.studio ||
                    status?.config?.engineEnabled !== last?.config?.engineEnabled ||
                    status?.config?.imageEnabled !== last?.config?.imageEnabled ||
                    status?.config?.imageProtocol !== last?.config?.imageProtocol) quoteEpoch++
                if (ownerPortraits(status)?.revision < ownerPortraits(last)?.revision) {
                  status = { ...status, customPortraits:last.customPortraits }
                }
                last = status
                lastError = null
                for (const item of [...listeners]) item.onStatus(status,reason)
              },
              (message) => {
                lastError = message
                for (const item of [...listeners]) item.onError(message)
              },
            )
          }
          return () => {
            listeners.delete(listener)
            if (connection !== null && ![...listeners].some(item=>!item.passive)) {
              connection.close()
              accessEpoch++
              connection = null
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

    // 右侧窄栏独立显示标题与连接状态，主区由 LianxiShell 统一提供。
    function PageHead({ t, part, conn }) {
      return h('div', { className: 'lx-page-head', 'data-lianxi-head': part },
        h(Brand, { title: t('head.sub.' + part) }), h(Connection, { t, conn }))
    }

    function RelationshipSummary({ summary, t }) {
      const keys = ['chatDays', 'visits', 'turns']
      if (!summary || !keys.every(key => Number.isSafeInteger(summary[key]) && summary[key] >= 0)) return null
      return h('section', { className:'lx-section', 'data-lianxi-relationship':true },
        h('h3', { className:'lx-section-title' }, h(Glyph, { name:'nodes' }), t('status.relationship.title')),
        h('dl', { className:'lx-relationship' }, keys.map(key => h('div', { key },
          h('dt', null, t('status.relationship.' + key)),
          h('dd', { 'data-lianxi-total':key }, String(summary[key]))))),
        h('p', { className:'lx-sub' }, t('status.relationship.note')))
    }

    const VAULT_TIERS = ['identity', 'rules', 'knowledge', 'recent', 'archive']
    const VAULT_STATES = ['open', 'stale', 'done', 'cancelled']
    const VAULT_RECENT = { mode:'tiers', key:'recent', query:'', offset:0 }
    const validCounts = (data, keys) => data && keys.every(k => Number.isSafeInteger(data[k]) && data[k] >= 0)

    function MemoryCounts({ data, kind, t, selected, onSelect, busy }) {
      const layers = kind === 'tiers'
      const keys = layers ? VAULT_TIERS : VAULT_STATES
      if (!validCounts(data,keys)) return null
      const all = layers ? 'hot' : 'all'
      const attr = layers ? 'data-lianxi-vault-tier' : 'data-lianxi-vault-state'
      const tr = key => t('status.' + kind + '.' + key)
      const action = key => onSelect && {
        type:'button', disabled:busy, 'aria-pressed':selected === key, [attr]:key,
        onClick:() => onSelect(kind,key),
      }
      return h('div', { className:'lx-memory-counts', 'data-lianxi-counts':kind },
        h('div', { className:'lx-vault-head' },
          h('h4', null, tr('title')),
          onSelect && h('button', { ...action(all), className:'lx-light-act', 'data-lianxi-vault-mode':kind },
            layers && h(Glyph,{name:'search',size:15}), t('vault.mode.' + kind))),
        h('div', { className:'lx-memory-options', role:'group', 'aria-label':tr('title'),
          [layers ? 'data-lianxi-vault-tiers' : 'data-lianxi-vault-states']:true },
          keys.map(key => h(onSelect ? 'button' : 'span', { key, className:'lx-memory-option', ...action(key) },
            h('span', null, tr(key)), h('b', null, String(data[key]))))))
    }

    function TurnMemory({sessionId,turn,seq,t}) {
      if (window.__LIANXI_PREVIEW__ || typeof sessionId !== 'string' || !sessionId.trim() ||
          (!/^onebot-private-\d+(?:-[A-Za-z0-9][A-Za-z0-9-]{0,63})?$/u.test(sessionId) &&
            /^(?:[a-z0-9_]+[-:])*group(?:[-:]|$)/i.test(sessionId.trim())) || turn?.status !== 'closed' ||
          !Number.isSafeInteger(turn.turn) ||
          turn.end?.data?.reason?.kind !== 'completed' || turn.end.data.turn !== turn.turn) return null
      // 只接受 DSH 结束节点的持久消息编号。流式片段和不支持该扩展点的旧宿主没有此编号。
      const final = turn.data?.get?.('turn-tail')?.closing?.finalNode
      if (typeof final?.messageId !== 'string' || !final.messageId.trim() ||
          final.turn !== turn.turn || final.seq !== seq || !Number.isSafeInteger(seq)) return null
      const query = new URLSearchParams({session:sessionId,turnId:final.messageId,turn:turn.turn,seq}).toString()
      return h(TurnMemoryRow,{key:query,query,turnId:final.messageId,t})
    }

    function TurnMemoryRow({query,turnId,t}) {
      const [receipt,setReceipt] = useState(null)
      const [artwork,setArtwork] = useState(null)
      const [expanded,setExpanded] = useState(false)
      const [detail,setDetail] = useState(null)
      const request = useRef(null)
      const granted = useRef(false)
      function cancel() {
        request.current?.abort()
        request.current = null
      }
      function close() {
        cancel()
        setExpanded(false)
        setDetail(null)
      }
      function hide() {
        granted.current = false
        close()
        setReceipt(null)
        setArtwork(null)
      }
      async function load(id) {
        if (!granted.current) return
        cancel()
        const controller = new AbortController()
        request.current = controller
        if (id) setDetail({id,pending:true})
        try {
          const view = id ? 'item&id='+encodeURIComponent(id) : 'turn'
          const r = await fetch(API_BASE+'/memory-vault?view='+view+'&'+query,{
            method:'GET',signal:controller.signal,cache:'no-store',mode:'same-origin',credentials:'same-origin',redirect:'error',
          })
          const data = await r.json()
          if (controller !== request.current) return
          if (r.status===401 || r.status===403) return hide()
          if (id) {
            if (r.status===404) {
              setReceipt(null)
              setDetail({missing:true})
              return
            }
            const item = r.ok && data?.ok === true && data.item?.id === id ? data.item : null
            setDetail({id,item})
          } else {
            const row = data?.receipt
            const art = data?.artwork
            setArtwork(r.ok && data?.ok===true && art?.turnId===turnId && imagePath(art,false) ? art : null)
            setReceipt(r.ok && data.ok && row?.turnId === turnId && Array.isArray(row.read) && Array.isArray(row.wrote) ? row : null)
          }
        } catch {
          if (controller !== request.current) return
          if (id) setDetail({id,error:true})
          else setReceipt(null)
        } finally {
          if (controller === request.current) request.current = null
        }
      }
      useEffect(() => {
        let revision, tiers, paintings
        const off = statusHub.subscribe((status,reason) => {
          if (status?.studio !== true || status.config?.engineEnabled === false ||
              (status.config?.stateInjectEnabled===false && !(status.paintings?.count>0))) return hide()
          const removed = (tiers && VAULT_TIERS.some(k=>status.memoryTiers?.[k] < tiers[k])) ||
            status.paintings?.count<paintings
          tiers = status.memoryTiers
          paintings = status.paintings?.count
          if (granted.current && !removed && reason !== 'memory' && revision === status.configRevision) return
          revision = status.configRevision
          granted.current = true
          close()
          setReceipt(null)
          setArtwork(null)
          load()
        },hide)
        return () => { granted.current=false; cancel(); off() }
      },[query])
      const image = artwork && h('figure',{className:'lx-turn-art','data-lianxi-turn-art':artwork.id},
        h('a',{href:imagePath(artwork,false),target:'_blank',rel:'noreferrer',title:t('studio.expand')},
          h(StudioImage,{key:artwork.id,item:artwork,t,full:true})),
        h('figcaption',{dir:'auto'},artwork.title))
      if (!receipt) return image || (detail?.missing ? h('p',{role:'status'},t('turnMemory.missing')) : null)
      const archive = receipt.read.filter(ref=>ref.archived).length
      const label = t('turnMemory.summary',{read:receipt.read.length-archive,wrote:receipt.wrote.length,archive})
      function entry(ref,kind) {
        const open = detail?.id === ref.id
        return h('div',{key:kind+ref.id},
          h('button',{type:'button','aria-expanded':open,'data-lianxi-reference':kind,
            onClick:()=>{if (open) { cancel(); setDetail(null) } else load(ref.id) }},
          h('span',null,t('turnMemory.'+kind)+' · '+t('status.tiers.'+ref.layer)),h('code',null,ref.id)),
          open && h('p',{role:'status',dir:'auto'},detail.pending ? t('turnMemory.loading') :
            detail.error ? t('vault.err.failed') : detail.item ? detail.item.content : t('turnMemory.missing')))
      }
      return h('div',{className:'lx-turn-memory','data-lianxi-turn-memory':true},
        image,
        h('button',{type:'button','aria-expanded':expanded,title:t('turnMemory.hint'),
          onClick:()=>{ if (expanded) close(); else setExpanded(true) }},
          h(Glyph,{name:'nodes',size:15}),label),
        expanded && h('div',{className:'lx-turn-list'},
          receipt.read.map(r=>entry(r,r.archived?'archive':'read')),receipt.wrote.map(r=>entry(r,'wrote'))))
    }

    const PROFILE_KINDS = ['user','project','self','event']
    const PROFILE_ERRORS = new Set(['stale','not-found','invalid-input','unsafe','unchanged','unresolved','forbidden','unsupported','audit','limit','storage-error','not-connected','unavailable','disabled','busy','budget','timeout','bad-response','cancelled','insufficient-evidence'])
    const profileTab = state => state === 'ignored' || state === 'archived' ? 'history' : state
    const profileText = value => typeof value === 'string' && !!value.trim()
    const profileOrigins = ['user','reflection','owner','edited']

    async function profileCall(params, body, signal) {
      const response = await fetch(API_BASE + '/profiles' + (params ? '?' + new URLSearchParams(params) : ''), {
        method:body ? 'POST' : 'GET', signal, cache:'no-store', credentials:'same-origin', mode:'same-origin', redirect:'error',
        headers:{'x-lianxi-profile-pages':'1',...(body && {'content-type':'application/json'})},
        body:body ? JSON.stringify(body) : undefined,
      })
      if (response.status === 401 || response.status === 403) return {reason:'forbidden'}
      if (!params && !body && response.status===404) return {reason:'unsupported'}
      const data = await response.json()
      if (response.ok && data?.ok === true) return data
      if (response.status === 409 && data?.reason === 'conflict') return {reason:'conflict',current:data.current}
      return {reason:PROFILE_ERRORS.has(data?.reason) ? data.reason : 'storage-error'}
    }

    // 主区域和侧栏可能同时挂载。只有看得见的一个面板承接本次建档（首次只作告知，不强制填写）。
    let setupOwner=null, setupShown=false
    const setupFields=['身份','形象','性格','偏好','习惯']
    const editable=setupFields.slice(1)
    function SelfSetup({t,shell,guideTo}) {
      const tr=(key,args)=>t('selfSetup.'+key,args)
      const [view,setView]=useState(null)
      const owner=useRef(false), current=useRef(null), modal=useRef(null)
      const native=typeof HTMLDialogElement!=='undefined' && typeof HTMLDialogElement.prototype.showModal==='function'
      const live=entry=>entry && current.current===entry && setupOwner===entry && owner.current &&
        entry.access===statusHub.accessEpoch() && !window.__LIANXI_PREVIEW__
      function close() {
        const entry=current.current
        if (!entry) return
        current.current=null
        if (setupOwner===entry) setupOwner=null
        entry.request?.abort()
        setView(null)
      }
      function show(entry,screen) {
        entry.screen={...screen,entry}
        setView(entry.screen)
      }
      async function request(entry,fields,nextName) {
        if (!live(entry) || entry.request) return
        const writing=Array.isArray(fields)
        const controller=entry.request=new AbortController()
        if (writing || entry.manual || entry.screen) show(entry,{...entry.screen,busy:true,error:null})
        const timer=setTimeout(()=>controller.abort(),15000)
        let result
        try {
          const target={scope:'local',kind:'self'}
          const body=writing ? {...target,action:'setup',version:entry.screen.version,fields,
            ...(nextName!==undefined && {companionName:nextName})} : null
          result=await profileCall(writing?null:target,body,controller.signal)
        } catch { result={reason:'storage-error'} }
        finally { clearTimeout(timer);entry.request=null }
        if (!live(entry)) return
        // 一次打开只主动读一次。异常由用户重试，后续状态帧不能循环弹窗。
        setupShown=true
        if (result.reason==='forbidden') { owner.current=false;close();return }
        const {setup,version}=result
        if (result.ok && result.scope==='local' && result.kind==='self' && profileText(version) && typeof setup?.pending==='boolean') {
          if (!setup.pending && (writing || !entry.manual)) {
            dismissDialog(modal.current,close)
            if (writing) window.dispatchEvent?.(new CustomEvent('lianxi:self-profile-saved'))
            return
          }
          const rows=setup.fields
          const validRow=(field,r)=>r && typeof r.value==='string' && (field==='身份' ? profileText(r.value) : true)
          if (!writing && Array.isArray(rows) && rows.length===setupFields.length &&
              setupFields.every(field=>validRow(field,rows.find(r=>r?.field===field)))) {
            const initial=Object.fromEntries(rows.map(r=>[r.field,r.value]))
            const initialName=typeof result.companionName==='string' && result.companionName.trim()
              ? result.companionName.trim() : companionNameFrom(statusHub.latest?.())
            const defaults=Array.isArray(setup.defaults) && editable.every(field=>
              setup.defaults.some(r=>r?.field===field && profileText(r.value)))
              ? Object.fromEntries(setup.defaults.map(r=>[r.field,r.value])) : null
            const editing=entry.manual || !!entry.screen?.editing
            return show(entry,{version,initial,values:initial,defaults,initialName,nameValue:initialName,editing})
          }
        }
        const code=PROFILE_ERRORS.has(result.reason)?result.reason:'storage-error'
        show(entry,{...entry.screen,busy:false,error:code})
      }
      useEffect(()=>{
        if (window.__LIANXI_PREVIEW__) return
        let pending=false
        const open=manual=>{
          if (!owner.current || setupOwner || (!manual && (!pending || setupShown))) return
          if (document.visibilityState==='hidden' || shell.current?.checkVisibility?.({visibilityProperty:true})===false) return
          const entry=setupOwner=current.current={manual,access:statusHub.accessEpoch()}
          void request(entry)
        }
        const edit=()=>open(true)
        const off=statusHub.subscribe(status=>{
          owner.current=status?.studio===true
          pending=status?.selfProfileSetup===true
          if (!owner.current) close()
          else open(false)
        },message=>{if(message==='forbidden'){owner.current=false;close()}})
        const reveal=()=>open(false)
        const observer=typeof ResizeObserver==='function' && shell.current?new ResizeObserver(reveal):null
        observer?.observe(shell.current)
        document.addEventListener?.('visibilitychange',reveal)
        window.addEventListener?.('lianxi:edit-self-profile',edit)
        return ()=>{
          owner.current=false
          off()
          observer?.disconnect()
          document.removeEventListener?.('visibilitychange',reveal)
          window.removeEventListener?.('lianxi:edit-self-profile',edit)
          close()
        }
      },[])

      const entry=view?.entry
      const active=()=>live(entry) && entry.screen===view && !entry.request
      const dismiss=()=>{
        if (!live(entry) || entry.screen!==view || (view.version && entry.request)) return
        if (view.guide) return show(entry,{...view,guide:false})
        if (view.fromGuide) return show(entry,{...view,guide:true,fromGuide:false,editing:false,
          values:view.initial,nameValue:view.initialName,error:view.error==='stale'?'stale':null})
        if (entry.manual || !view.version || (view.error && view.error!=='unsafe' && view.error!=='invalid-input')) dismissDialog(modal.current,close)
        else if (!entry.request) void request(entry,[])
      }
      useEffect(()=>{
        if (!native || !entry || !modal.current) return
        const node=modal.current
        node.showModal()
        return ()=>{if(node.open)node.close()}
      },[entry])
      useEffect(()=>{
        if (native || !entry) return
        const escape=event=>{if(event.key==='Escape')dismiss()}
        document.addEventListener('keydown',escape)
        return ()=>document.removeEventListener('keydown',escape)
      },[view])
      useEffect(()=>{
        if (view?.guide) modal.current?.querySelector('[data-lianxi-guide-to]')?.focus({preventScroll:true})
        else if (view?.guide===false && !view.editing) modal.current?.querySelector('[data-lianxi-guide]')?.focus({preventScroll:true})
      },[view?.guide])
      if (!live(entry)) return null
      const {values,initial,defaults,busy,error,initialName,nameValue,editing}=view
      const name=values ? nameValue.normalize('NFKC').trim().replace(/ +/gu,' ') : null
      const nameInvalid=values && nameValue!=='' && ([...name].length>24 ||
        !/^[\p{L}\p{N}][\p{L}\p{N} ·._-]*$/u.test(name) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(nameValue))
      const nameChanged=values && (name || '鲢汐')!==initialName
      const count=field=>[...values[field]].length
      const invalid=field=>count(field)>240 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(values[field])
      const stale=error==='stale'
      const patch=change=>{if(active())show(entry,{...view,...change,error:stale?error:null})}
      const selected=view.selected || editable[0]
      const changes=values && editable.filter(field=>values[field].trim()!==initial[field])
      const canSave=editing && !busy && !stale && !nameInvalid && !editable.some(invalid) && (nameChanged || changes.length>0)
      const submit=()=>{
        if(active() && canSave) void request(entry,changes.map(field=>({field,value:values[field].trim()})),nameChanged?name:undefined)
      }
      const preset=source=>{
        if(!active() || stale)return
        const rows=editable.map(field=>({field,value:source ? source[field] : ''}))
        // 已有自定义内容时先展示草稿，只有主动保存才覆盖。
        if(!editing && defaults && editable.every(field=>initial[field]===defaults[field]))return void request(entry,rows)
        patch({editing:true,values:{...values,...Object.fromEntries(rows.map(r=>[r.field,r.value]))}})
      }
      const button=(action,label,onClick,disabled=busy)=>h('button',{type:'button',
        'data-lianxi-self-action':action,disabled:!!disabled,onClick},label)
      function openTopic(target) {
        if (!active()) return
        if (target==='profile') return patch({editing:true,guide:false,fromGuide:true})
        close()
        guideTo(target)
      }
      const title=view.guide?t('guide.start'):tr(editing || entry.manual?'edit':'title',{name:initialName || companionNameFrom(statusHub.latest())})
      const content=h(native?'dialog':'div',{ref:modal,role:'dialog','aria-modal':true,'aria-label':title,
        className:'lx-self-setup','data-lianxi-dialog':'self-setup',onCancel:e=>{e.preventDefault();dismiss()}},
        h('form',{onSubmit:e=>{e.preventDefault();submit()}},
          h('header',null,h(LianxiAvatar,{size:46,src:customAvatarFrom(statusHub.latest())}),h('h3',null,title),
            h('button',{type:'button','data-lianxi-self-action':'close','aria-label':t('profiles.close'),
              disabled:!!busy && !!view.version,onClick:dismiss},h(Glyph,{name:'close'}))),
          !values ? busy && h('p',{className:'lx-self-fields',role:'status'},t('profiles.loading'))
            : view.guide ? h('div',{className:'lx-self-fields',key:'guide'},h(GuideLinks,{t,go:openTopic}))
            : !editing ? h('div',{className:'lx-self-fields lx-self-intro'},
              h('p',null,tr('hint')),h('p',null,tr('later')),
              button('leaveBlank',tr('leaveBlank'),()=>preset(null),busy || stale),
              button('customize',tr('customize'),()=>patch({editing:true})),
              h('button',{type:'button','data-lianxi-guide':'setup',disabled:!!busy,onClick:()=>patch({guide:true})},
                h(Glyph,{name:'book',size:16}),t('guide.start'),h(Glyph,{name:'chevron',size:15})))
            : h('div',{className:'lx-self-fields',key:'edit'},
              h('label',null,
                h('span',null,tr('name'),h('small',null,[...nameValue].length+' / 24')),
                h('input',{type:'text',maxLength:48,value:nameValue,disabled:!!busy,'aria-invalid':!!nameInvalid,
                  autoComplete:'off',placeholder:tr('nameHint'),'data-lianxi-self-name':true,'aria-label':tr('name'),
                  onChange:e=>patch({nameValue:e.target.value})})),
              !nameChanged && h('p',{className:'lx-sub'},initial['身份']),
              h('p',null,tr('optional')),
              h('div',{className:'lx-self-presets'},
                button('clearAll',tr('clearAll'),()=>preset(null),busy || stale || editable.every(field=>!values[field])),
                defaults && button('restoreAll',tr('restoreAll'),()=>preset(defaults),busy || stale || editable.every(field=>values[field]===defaults[field]))),
              h('div',{className:'lx-self-tabs',role:'group','aria-label':tr('edit')},
                editable.map(field=>h('button',{type:'button',key:field,'aria-pressed':selected===field,
                  'data-lianxi-self-tab':field,disabled:!!busy,onClick:()=>patch({selected:field})},
                  tr(field),!values[field].trim() && h('small',null,tr('empty'))))),
              editable.map(field=>{
                const blank=!values[field].trim()
                const restore=initial[field] || defaults?.[field]
                const update=value=>patch({values:{...values,[field]:value}})
                const fieldId='lx-self-field-'+field
                return h('div',{key:field,hidden:selected!==field,className:'lx-self-field-item'},
                  h('div',{className:'lx-self-field-head'},
                    h('label',{htmlFor:fieldId},tr(field)),h('small',null,count(field)+' / 240'),
                    (!blank || restore) && h('button',{type:'button',disabled:!!busy,
                      [blank?'data-lianxi-self-restore':'data-lianxi-self-clear']:field,
                      onClick:()=>update(blank?restore:'')},tr(blank?'restoreField':'leaveField'))),
                  h('textarea',{id:fieldId,rows:3,maxLength:480,value:values[field],disabled:!!busy,'aria-invalid':invalid(field),
                    placeholder:tr('blankHint.'+field),autoComplete:'off','data-lianxi-self-field':field,
                    'aria-label':tr(field),onChange:e=>update(e.target.value)}),
                  field==='形象' && ownerPortraits(statusHub.latest()) && h('p',{className:'lx-sub'},tr('mediaHint')))
              })),
          view.guide ? h('footer',null,button('back',t('guide.back'),dismiss)) : h('footer',null,
            error ? h('p',{role:'alert'},stale?tr('stale'):error==='invalid-input' && nameChanged ? tr('nameInvalid') : t('profiles.err.'+error))
              : nameInvalid ? h('p',{role:'alert'},tr('nameInvalid'))
              : values && editable.some(invalid) && h('p',{role:'alert'},tr('invalid')),
            entry.manual || editing ? button('cancel',t('profiles.cancel'),dismiss,busy && view.version)
              : button('skip',tr('skip'),dismiss,busy && view.version),
            stale || !values ? button('reload',t('profiles.retry'),()=>{if(active())void request(entry)})
              : editing ? button('save',tr('save'),submit,!canSave)
              : defaults && button('default',tr('default'),()=>preset(defaults)))))
      return native ? content : h('div',{className:'lx-self-shade',role:'presentation'},content)
    }

    const PROFILE_PAGE_SIZE = 6
    const personId=id=>typeof id==='string' && /^person:[a-f0-9]{64}$/u.test(id)
    const profileCode=id=>typeof id==='string' && /^[a-z0-9]{6}$/iu.test(id)
    const personScope=(kind,person)=>kind==='user'?person:kind==='self'?'local':'global'
    function validDirectory(dir) {
      if (!profileText(dir?.version) || !Array.isArray(dir.people) || dir.people[0]?.id!=='mine' || !Array.isArray(dir.sources)) return false
      const people=new Set(dir.people.map(p=>p?.id))
      return people.size===dir.people.length && dir.people.every(p=>p && (p.id==='mine' || p.id==='unassigned' ||
        (personId(p.id) && profileCode(p.label))) && (p.alias===undefined || profileText(p.alias)) && Number.isSafeInteger(p.count) && p.count>=0) &&
        new Set(dir.sources.map(s=>s?.id)).size===dir.sources.length && dir.sources.every(s=>s && /^[a-f0-9]{64}$/u.test(s.id) &&
          profileCode(s.label) && ['DSH','QQ'].includes(s.channel) && (s.lastAt===null || Number.isSafeInteger(s.lastAt)) &&
          people.has(s.person) && typeof s.fixed==='boolean' && Number.isSafeInteger(s.count) && s.count>=0)
    }
    function validProfile(data, scope, kind, browse, directory) {
      if (data.scope!==scope || data.kind!==kind || !profileText(data.version) || !Array.isArray(data.items)) return false
      if (directory && data.items.some(row=>!row || (row.originLabel!==undefined && !profileCode(row.originLabel)) ||
          (row.person!==undefined && (kind==='user'?row.person!==scope:!directory.people.some(p=>p.id===row.person))) ||
          ['shared','conflict','local'].some(k=>row[k]!==undefined && typeof row[k]!=='boolean'))) return false
      const id=browse?.id
      const validPage=(meta,rows)=>meta && Number.isSafeInteger(meta.total) && meta.total>=0 &&
        meta.pages===Math.max(1,Math.ceil(meta.total/PROFILE_PAGE_SIZE)) &&
        meta.page===Math.min(browse ? browse.page : 1,meta.pages) &&
        rows.length===Math.min(PROFILE_PAGE_SIZE,meta.total-(meta.page-1)*PROFILE_PAGE_SIZE) &&
        new Set(rows.map(row=>row?.id)).size===rows.length && (!id || (data.version===browse.version && rows.some(row=>row?.id===id)))
      if (kind==='event') {
        if (!browse || data.earlier!==browse.earlier || !validPage(data.pagination,data.items) || data.legacy!==undefined) return false
        return data.items.every(row=>{
          if (!profileText(row?.id) || !Number.isSafeInteger(row.at)) return false
          if (row.origin==='legacy') return (scope==='local' || (directory && scope==='global')) && (browse.earlier || !!browse.q) &&
            row.subject===undefined && (row.id===id ? profileText(row.text) : row.text===undefined)
          if (browse.earlier || row.text!==undefined || !profileText(row.subject) || (row.origin!=='lianxi' && (scope==='local' || row.origin!=='user'))) return false
          return [row.expectation,row.outcome,row.next].every(value=>row.id===id ? profileText(value) : value===undefined)
        })
      }
      if (kind==='self' && data.portrait!==undefined && (!Array.isArray(data.portrait) ||
          !data.portrait.every(p=>profileText(p?.field) && profileText(p.value)))) return false
      const validProject=project=>kind==='project' ? profileText(project) : project===null
      if (data.history || browse) {
        const old=data.items.filter(row=>profileTab(row?.state)==='history')
        const meta=data.history
        if (!validPage(meta,old) || meta.project!==(browse ? browse.project : '') ||
            (meta.project && old.some(row=>row.project!==meta.project)) || !Array.isArray(meta.counts) ||
            !meta.counts.every(item=>validProject(item?.project) && Number.isSafeInteger(item.count) && item.count>0)) return false
      }
      return data.items.every(row => profileText(row?.id) && profileText(row.field) && validProject(row.project) &&
          (data.history && profileTab(row.state)==='history' && row.id!==id ? row.value===undefined : profileText(row.value)) &&
          ['pending','active','ignored','archived'].includes(row.state) && profileOrigins.includes(row.origin)) &&
        Array.isArray(data.methods) && data.methods.every(m => profileText(m?.category) && profileText(m.method))
    }

    // 详情只占一个展开位。收起、输入新查询或换页时，立即从当前视图移走正文。
    function closeProfileDetail(data) {
      if (data?.kind!=='event' && !data?.history) return data
      const items=data.items.map(row=>{
        if (data.kind==='event') {
          const {id,origin,at,subject,originLabel,person}=row
          return {id,origin,at,subject,originLabel,person}
        }
        if (profileTab(row.state)!=='history') return row
        const {value,...summary}=row
        return summary
      })
      return {...data,items}
    }

    // 仅限当前所有者主动打开。更换范围即清空上一个私聊的列表、原件、确认和未保存内容。
    function ProfileBook({t,active,launch,dismiss,openGallery}) {
      const mediaOpener=useRef(null)
      const [book,setBook] = useState(null)
      const live = useRef(null)
      const pending = useRef(null)
      const mounted = useRef(false)
      const reveal = useRef(null)
      const whoRaw = book?.data?.companionName || companionNameFrom(statusHub.latest?.())
      const whoLabel = whoRaw === '鲢汐' ? t('profiles.identity') : whoRaw
      const tr = (name,values) => t('profiles.'+name,{name:whoLabel,...values})
      const date = at => Number.isFinite(at) ? new Date(at).toLocaleDateString(t('status.experience.locale')) : null
      const show = next => { live.current=next; setBook(next) }
      const patch = fields => { if (live.current) show({...live.current,...fields}) }
      function cancel() {
        pending.current?.abort()
        pending.current = null
      }
      function close() {
        cancel()
        show(null)
      }
      const changed = (reason='stale') => {
        cancel()
        if (live.current?.directory && !live.current.draft) return show({error:reason})
        patch({busy:null, data:null, source:null, confirm:null, notice:null, error:reason})
      }
      function fail(reason) {
        if (reason === 'forbidden' || reason === 'unsupported') {
          show({error:reason})
        } else if (reason === 'stale' || reason === 'not-found') changed(reason)
        else patch({busy:null,source:null,confirm:null,error:reason,notice:null})
      }

      async function run(next, body, scopes=false, open) {
        if (!mounted.current || live.current?.busy==='write' || (body && next.kind==='event')) return
        cancel()
        const controller = new AbortController()
        pending.current = controller
        const paged=!body && (next.kind==='event' || (next.tab==='history' && (!next.data || !!next.data.history)))
        const keep=paged && next.data && !scopes
        const busy = !body ? keep?'page':'read' : body.action==='source' ? 'source' : 'write'
        const manage = body && ['cite','pin'].includes(body.action) ? next.manage : null
        show({...next,busy,manage,error:null,notice:null,source:null,confirm:null,
          ...(!body && {data:keep ? closeProfileDetail(next.data) : null,opened:null})})
        const current = () => pending.current===controller && mounted.current
        const timer = setTimeout(()=>{ if (current()) { cancel(); fail('timeout') } },12000)
        try {
          if (scopes) {
            const result = await profileCall(null,null,controller.signal)
            if (!current()) return
            if (!result.ok) return fail(result.reason)
            if (!Array.isArray(result.scopes) || !result.scopes.length ||
                !result.scopes.every(s=>profileText(s?.id) && profileText(s.label))) return fail('storage-error')
            const {directory}=result
            if (directory!==undefined || next.directory) {
              if (!validDirectory(directory)) return show({error:'storage-error'})
              let person=next.person ?? 'mine'
              if (next.assignedSource) {
                const actual=directory.sources.find(s=>s.id===next.assignedSource)?.person
                if (person==='new' ? !personId(actual) : person!==actual) return show({error:'stale'})
                person=actual
              }
              if (next.kind==='user' && !directory.people.some(p=>p.id===person)) return show({error:'not-found'})
              patch({scopes:result.scopes,directory,person,assignedSource:null,scope:personScope(next.kind,person)})
            } else {
              const scope = next.scope === undefined ? result.scopes[0].id : next.scope
              if (!result.scopes.some(s=>s.id===scope)) return show({error:'not-found'})
              patch({scopes:result.scopes,scope})
            }
          }
          const {scope,kind} = live.current
          const read=paged ? {action:'browse',scope,kind,page:next.page,q:next.query,
            ...(kind==='event'?{earlier:next.earlier}:{project:next.project}),
            ...(open && {id:open,version:next.data.version})} : null
          const result = await profileCall(body || read ? null : {scope,kind},body || read,controller.signal)
          if (!current()) return
          if (!result.ok) {
            if (kind==='event' && ['invalid-input','unsupported'].includes(result.reason)) return fail('eventUnavailable')
            if (result.reason==='conflict' && body && !body.replace && ['accept','add','edit','restore'].includes(body.action)) {
              const old = result.current
              const proposed = body.value ? body : next.data.items.find(row=>row.id===body.id)
              if (profileText(old?.id) && profileText(old.value) && profileText(old.field) && proposed) {
                patch({busy:null,confirm:{action:'replace',old,proposed,body:{...body,replace:old.id,confirmed:true}}})
                return
              }
            }
            return fail(PROFILE_ERRORS.has(result.reason) ? result.reason : 'storage-error')
          }
          if (busy==='source') {
            const source=result.source
            if (!profileText(source?.text) || !['user','reflection'].includes(source.origin)) return fail('not-found')
            return patch({busy:null,source:{id:body.id,origin:source.origin,at:source.at,text:source.text}})
          }
          if (body?.action==='assign') {
            if (result.person!==undefined && (body.person==='new' ? !personId(result.person) : result.person!==body.person)) return changed('storage-error')
            patch({busy:null})
            return opening('user',null,null,result.person ?? body.person,body.source)
          }
          if (!validProfile(result,scope,kind,read,live.current.directory)) return changed('storage-error')
          const updates={busy:null,data:result,opened:open}
          if (read) updates.page=(kind==='event'?result.pagination:result.history).page
          if (busy==='write') {
            // 目录版本包含每份用户档案的修订，切页后分配来源也要使用最新版本。
            if (next.directory && kind==='user') {
              const list=await profileCall(null,null,controller.signal)
              if (!current()) return
              if (!list.ok || !validDirectory(list.directory)) return show({error:list.reason || 'storage-error'})
              if (!list.directory.people.some(p=>p.id===scope)) return show({error:'not-found'})
              updates.directory=list.directory
            }
            const moved={add:'active',edit:'active',accept:'active',restore:'active',archive:'history',ignore:'history'}
            Object.assign(updates,{draft:null,notice:'saved'})
            if (moved[body.action]) Object.assign(updates,{tab:moved[body.action],query:'',search:'',page:1,project:body.project ?? next.project})
          } else if (live.current.draft) updates.notice='review'
          if (next.project && !result.items.some(row=>row.project===next.project) &&
              !result.history?.counts.some(row=>row.project===next.project) && !body?.project) updates.project=''
          patch(updates)
          if (busy==='write' && result.history && live.current.tab==='history' &&
              (live.current.project || live.current.query || live.current.page>1)) run(live.current)
        } catch {
          if (current()) fail('storage-error')
        } finally {
          clearTimeout(timer)
          if (pending.current===controller) pending.current=null
        }
      }

      function opening(kind,scope,scopes,person=live.current?.person,assignedSource) {
        const directory=live.current?.directory
        run({scope:directory?personScope(kind,person):scope,scopes,kind,directory,person,assignedSource,tab:'active',query:'',project:'',
          page:1,search:'',earlier:false},null,!scopes)
      }
      const shelf=useRef(null)
      useEffect(()=>{
        mounted.current=active
        if (!active) { close(); return }
        return ()=>{
          mounted.current=false
          cancel()
          live.current=null
        }
      },[active])
      useEffect(()=>{
        if (launch && active && !live.current) opening('user')
      },[launch])
      useEffect(()=>{
        if (launch && book) shelf.current?.scrollIntoView?.({block:'start'})
      },[launch,!!book])
      useEffect(()=>{
        if (!active || !book) return
        let prior
        return statusHub.subscribe((snapshot,reason)=>{
          const current=live.current
          if (!current) return
          if (!snapshot?.memoryTiers) return close()
          const next={experience:snapshot.experience?.revision,skills:snapshot.skillRevision,
            count:snapshot.memory,tiers:snapshot.memoryTiers}
          const different=k=>prior && Number.isSafeInteger(next[k]) && next[k]!==prior[k]
          const self=current.kind==='self'
          const newSource=self
            ? different('skills') || different('count') || (prior && prior.tiers.identity!==next.tiers.identity)
            : different('experience')
          const invalidated=['memory','profiles'].includes(reason) ||
            (prior && VAULT_TIERS.some(k=>next.tiers[k]<prior.tiers[k]))
          prior=next
          if (current.busy==='write' || !current.scope || !(invalidated || newSource)) return
          if (current.draft || current.confirm) {
            if (invalidated) changed()
            return
          }
          run(current,null,!self || invalidated)
        },close)
      },[active,!!book])
      useEffect(()=>{
        if (book?.draft || book?.manage || book?.source) reveal.current?.scrollIntoView?.({block:'nearest'})
      },[!!book?.draft,book?.manage,book?.source?.id])
      if (!active) return null
      if (!book) return h('section',{className:'lx-section lx-profiles','data-lianxi-profiles':'closed'},
        h('button',{type:'button',className:'lx-profile-entry','data-lianxi-profile-action':'open',
          onClick:()=>{ if (!live.current) opening('user') }},
          h(Glyph,{name:'book',size:24}),
          h('span',null,h('strong',null,tr('title')),h('small',null,tr('intro'))),
          h(Glyph,{name:'chevron'})))

      const {scopes,scope,kind,tab,project,query,busy,data,draft,source,confirm} = book
      const writing = busy==='write'
      const loading = busy==='read'
      const local = scope==='local'
      const projects = kind==='project'
      const self = kind==='self'
      const events = kind==='event'
      const {directory,organizing}=book
      const unassigned=scope==='unassigned'
      const selected = (directory ? directory.people : scopes)?.find(s=>s.id===scope)
      function personName(person) {
        if (person.id==='mine' || person.id==='unassigned') return tr(person.id)
        return [person.alias,person.label].filter(Boolean).join(' · ')
      }
      function originInfo(row) {
        if (!directory) return null
        const person=kind!=='user' && row.person && directory.people.find(p=>p.id===row.person)
        const source=row.local ? tr('local') : row.originLabel
        return [person && personName(person),source!==person?.label && source].filter(Boolean).join(' · ')
      }
      function label(s) {
        if (s.id==='local') return tr('local')
        const code=tr('private',{code:s.label})
        if (profileText(s.alias)) return code+' · '+s.alias
        if (!Number.isFinite(s.lastAt)) return code
        const stamp=new Date(s.lastAt)
        return Number.isFinite(stamp.getTime()) ? code+' · '+stamp.toLocaleDateString(t('status.experience.locale'),
          {month:'short',day:'numeric'}) : code
      }
      const name = row => [row.project,row.field].filter(Boolean).join(' · ')
      function button(action, onClick, options={}) {
        const {primary=false,disabled=false,caption=action,pressed,expanded,icon}=options
        return h('button',{type:'button',className:primary?'lx-primary':'lx-light-act',disabled:writing||disabled,
          'aria-pressed':pressed,'aria-expanded':expanded,'data-lianxi-profile-action':action,onClick:()=>{ if (live.current===book) onClick() }},
          icon && h(Glyph,{name:icon,size:16}),tr(caption))
      }
      function select(fields) {
        if (writing || loading || live.current!==book) return
        cancel()
        patch({busy:null,manage:null,confirm:null,source:null,error:null,notice:null,...fields})
      }
      const canGrant=row=>row.canCite===true && !row.local && !row.needsReview && !row.conflict && !unassigned && row.person!=='unassigned'
      function request(action, row, extra={}) {
        if (live.current!==book || !data || writing || loading) return
        if (action==='source' && busy==='source') return
        if (action==='cite' && (local || self || row.state!=='active' || (extra.enabled && !canGrant(row)))) return
        const body={action,scope,kind,version:data.version,...(row && {id:row.id}),...extra}
        if (action==='remove' || (action==='cite' && extra.enabled)) {
          select({manage:book.manage,confirm:{action,proposed:row,body:{...body,confirmed:true}}})
        } else run(book,body)
      }
      function start(row) {
        select({draft:row ? {id:row.id,field:row.field,value:row.value,project:row.project}
          : {field:'',value:'',project:projects ? project : null}})
      }
      const projectsInView = data && projects ? [...new Set([...data.items,...(data.history?data.history.counts:[])].map(row=>row.project))] : []
      function editor() {
        const prior = draft.id && data?.items.find(row=>row.id===draft.id && row.state==='active')
        const gone = !!(draft.id && data && !prior)
        const current = gone ? data.items.find(row=>row.state==='active' && row.field===draft.field && row.project===draft.project) : prior
        const fields={field:draft.field.trim(),value:draft.value.trim(),project:projects ? draft.project.trim() : null}
        const unchanged = prior && Object.keys(fields).every(k=>fields[k]===prior[k])
        const disabled = !data || writing || gone || unchanged || !fields.field || !fields.value || (projects && !fields.project)
        const input = (key,caption,max,hint) => h('label',{className:'lx-profile-field'},
          h('span',null,tr(caption),h('small',null,draft[key].length+'/'+max)),
          h(key==='value'?'textarea':'input',{value:draft[key],maxLength:max,required:true,disabled:writing,dir:'auto',
            placeholder:hint,spellCheck:false,autoComplete:'off','data-lianxi-profile-input':key,
            onChange:e=>{ if (live.current?.draft===draft) patch({draft:{...draft,[key]:e.target.value}}) }}))
        return h('form',{ref:reveal,className:'lx-profile-form','data-lianxi-profile-form':draft.id?'edit':'add',
          onSubmit:e=>{
            e.preventDefault()
            if (!disabled && live.current===book) request(draft.id?'edit':'add',draft.id ? prior : null,fields)
          }},
          h('h4',null,tr(draft.id?'edit':'add')+' · '+tr(kind)),
          gone && h('p',{className:'lx-profile-note',role:'alert'},tr('gone')),
          current && book.notice==='review' && h('p',{className:'lx-profile-source'},tr('prior')+' · '+name(current)+'\n'+current.value),
          projects && input('project','projectName',36),
          input('field','field',24,tr(kind+'Hint')),
          input('value','value',240),
          h('p',{className:'lx-sub'},draft.id && !self && !local && !prior?.local && tr('editHelp')+' ',tr('draftHelp')),
          h('div',{className:'lx-profile-actions'},
            button('cancel',()=>data ? select({draft:null}) : run({...book,draft:null},null,true),{disabled:loading}),
            h('button',{type:'submit',className:'lx-primary',disabled:!!disabled,'data-lianxi-profile-action':'save'},tr('save'))))
      }
      function entry(row) {
        const {id,state}=row
        const isActive=state==='active'
        const linked=source?.id===id
        const managed=book.manage===id
        const privateEntry=isActive && !local && !row.local && !self
        const compact=(local || row.local) && isActive && !row.hasSource
        const manage=state!=='pending' && button('manage',()=>select({manage:managed?null:id}),
          {caption:managed?'fold':'manage',icon:'sliders',expanded:managed})
        const paged=tab==='history' && !!data.history
        const attrs={key:id,className:'lx-profile-entry-row','data-paged':paged,'data-lianxi-profile-item':id,'data-lianxi-profile-state':state}
        const toggle=paged && disclosure(row,row.field,[tr(state),originInfo(row),date(row.updatedAt)].filter(Boolean).join(' · '))
        if (paged && book.opened!==id) return h('li',attrs,toggle)
        return h('li',attrs,toggle || h('div',{className:'lx-profile-line'},
            h('strong',{dir:'auto'},row.field),
            Number.isFinite(row.updatedAt) && h('time',null,date(row.updatedAt))),
          h('p',{className:'lx-profile-text',dir:'auto'},row.value),
          h('div',{className:'lx-profile-meta'},
            h('b',null,tr('origin.'+row.origin)),
            row.pinned && h('b',null,tr('pinned')),
            !paged && originInfo(row) && h('span',null,originInfo(row)),
            privateEntry && row.cite && !row.needsReview && !row.conflict && !row.paused &&
              h('b',null,tr(directory ? row.shared?'sharedCite':'localCite' : 'citable')),
            !isActive && !paged && h('span',null,tr(state)),
            compact && manage),
          linked && h('div',{ref:reveal,className:'lx-profile-source','data-lianxi-profile-original':true},
            h('strong',null,[tr('origin.'+source.origin),date(source.at)].filter(Boolean).join(' · ')),
            h('p',{dir:'auto'},source.text)),
          isActive && (row.conflict || row.needsReview || row.paused) && h('p',{role:'status',className:'lx-profile-note','data-lianxi-profile-review':true},
            tr(row.conflict?'fieldConflict':row.needsReview?'needsReview':'paused')),
          !compact && h('div',{className:'lx-profile-actions'},
            row.hasSource && button('source',()=>linked ? select({}) : request('source',row),
              {caption:linked?'hide':'source',expanded:linked,disabled:busy==='source'}),
            state==='pending' && button('ignore',()=>request('ignore',row)),
            (state==='pending' || state==='ignored') && button('accept',()=>request('accept',row),{primary:true}),
            state==='archived' && button('restore',()=>request('restore',row),{primary:true}),
            manage),
          managed && h('div',{ref:reveal,className:'lx-profile-manage',role:'group','aria-label':tr('manage')+' · '+name(row)},
            privateEntry && ((row.canCite===true && !unassigned && row.person!=='unassigned') || row.cite===true) && h('div',{className:'lx-profile-line'},
              h('span',null,tr('cite')),
              h('button',{type:'button',className:'lx-switch',role:'switch','aria-checked':row.cite===true,
                'aria-label':tr('cite')+' · '+name(row),disabled:writing || (!row.cite && !canGrant(row)),'data-lianxi-profile-action':'cite',
                onClick:()=>request('cite',row,{enabled:!row.cite})},h('span',{className:'lx-switch-thumb'}))),
            h('div',{className:'lx-profile-actions'},
              isActive && button('pin',()=>request('pin',row,{enabled:!row.pinned}),{caption:row.pinned?'unpin':'pin',pressed:row.pinned}),
              isActive && button('edit',()=>start(row)),
              isActive && button('archive',()=>request('archive',row)),
              button('remove',()=>request('remove',row)))))
      }
      function tabs(keys,value,attr,choose,title,amount) {
        return h('div',{className:'lx-profile-tabs','data-tabs':attr,role:'group','aria-label':tr(title)},
          keys.map(k=>h('button',{key:k,type:'button',className:'lx-profile-tab','aria-pressed':value===k,
            ['data-lianxi-profile-'+attr]:k,disabled:writing,onClick:()=>{ if (live.current===book && k!==value) choose(k) }},
            h('span',null,tr(k)),amount && h('small',null,String(amount(k))))))
      }
      function pairs(rows,media) {
        return h('dl',{className:'lx-profile-pairs'},rows.map(({field,value},i)=>h('div',{key:i},
          h('dt',{dir:'auto'},field),h('dd',{dir:'auto'},value,field==='形象' && media))))
      }
      function browse(fields,open) {
        if (live.current!==book || writing) return
        run({...book,...fields},null,false,open)
      }
      const resetPage={query:'',search:'',page:1,opened:null}
      function pageControls(meta) {
        const hint=tr(events ? book.earlier?'searchEarlier':'searchEvents' : 'searchHistory')
        const search=value=>browse({query:value.trim(),search:value,page:1})
        const link=(action,page,disabled)=>h('button',{type:'button',className:'lx-light-act',
          disabled:!!busy || disabled,'data-lianxi-profile-action':action+'-page',onClick:()=>browse({page})},t('vault.'+action))
        return h('div',{className:'lx-profile-pages'},
          h('form',{className:'lx-profile-search',role:'search','data-lianxi-profile-page-form':true,
            onSubmit:event=>{event.preventDefault();search(book.search)}},
            h('input',{type:'search',value:book.search,placeholder:hint,'aria-label':hint,maxLength:100,
              autoComplete:'off',spellCheck:false,disabled:writing,'data-lianxi-profile-input':'search',
              onChange:e=>{
                const value=e.target.value
                if (!value && query) search('')
                else select({search:value,opened:null,data:closeProfileDetail(data)})
              }}),
            h('button',{type:'submit',className:'lx-primary',disabled:writing},t('vault.search'))),
          h('div',{className:'lx-profile-line'},
            (local || directory) && events && button('earlier',()=>browse({...resetPage,earlier:!book.earlier}),
              {caption:book.earlier?'backEvents':'earlier',expanded:book.earlier}),
            query && h('button',{type:'button',className:'lx-light-act',disabled:writing,onClick:()=>search('')},t('vault.reset'))),
          meta.total>0 && h('nav',{className:'lx-profile-pager','aria-label':hint},
            meta.pages>1 && link('prev',meta.page-1,meta.page===1),
            h('span',{role:'status'},tr('pageInfo',meta)),
            meta.pages>1 && link('next',meta.page+1,meta.page===meta.pages)))
      }
      function disclosure(row,title,meta) {
        const open=book.opened===row.id
        return h('button',{type:'button',className:'lx-record-toggle',disabled:writing,'aria-expanded':open,
          'data-lianxi-profile-expand':row.id,onClick:()=>{
            if (open) select({opened:null,data:closeProfileDetail(data)})
            else browse({},row.id)
          }},
          h('span',null,h('strong',{dir:'auto'},title),h('small',null,meta)),
          h(Glyph,{name:'chevron',size:16}))
      }
      function reflectionList() {
        const {items,pagination}=data
        return h('div',{className:'lx-profile-list'},
          pageControls(pagination),
          book.earlier && h('p',{className:'lx-sub'},tr('earlierHelp')),
          !busy && !items.length && h('p',{className:'lx-profile-note'},tr(query?'noMatch':book.earlier?'noEarlier':'eventEmpty')),
          items.map((row,i)=>{
            const old=row.origin==='legacy'
            const title=old ? tr('earlierEntry',{n:(pagination.page-1)*PROFILE_PAGE_SIZE+i+1}) : row.subject
            const info=old ? date(row.at) : [tr('eventOrigin.'+row.origin),originInfo(row),date(row.at)].filter(Boolean).join(' · ')
            return h('article',{key:row.id,className:'lx-profile-event','data-lianxi-profile-event':row.id},
              disclosure(row,title,info),
              book.opened===row.id && (old
                ? h('p',{className:'lx-profile-text',dir:'auto','data-lianxi-profile-legacy':true},row.text)
                : pairs([{field:tr('expectation'),value:row.expectation},{field:tr('outcome'),value:row.outcome},
                  {field:tr('eventNext'),value:row.next}])))
          }))
      }
      function listings() {
        const rows = data.items.filter(row=>!project || row.project===project)
        const history = tab==='history' && data.history
        const needle=query.trim().toLocaleLowerCase()
        const groups=new Map()
        for (const row of rows) {
          if (profileTab(row.state)!==tab || (!history && needle && !(name(row)+' '+row.value).toLocaleLowerCase().includes(needle))) continue
          if (!groups.has(row.project)) groups.set(row.project,[])
          groups.get(row.project).push(row)
        }
        const count=key=>key==='history' && data.history
          ? data.history.counts.reduce((n,item)=>n+(!project || project===item.project ? item.count : 0),0)
          : rows.filter(row=>profileTab(row.state)===key).length
        function filter(fields) {
          const next={...resetPage,...fields}
          if ((next.tab ?? tab)==='history' && data.history) browse(next)
          else select({...next,data:closeProfileDetail(data)})
        }
        return h('div',{className:'lx-profile-list'},
          projects && projectsInView.length>0 && h('label',{className:'lx-profile-field'},tr('projects'),
            h('select',{value:project,disabled:writing,'data-lianxi-profile-project':true,
              onChange:e=>filter({project:e.target.value})},
              h('option',{value:''},tr('all')),
              projectsInView.map(n=>h('option',{key:n,value:n},n)))),
          tabs(['active','pending','history'],tab,'tab',key=>filter({tab:key}),'status',count),
          history ? pageControls(history) : h('div',{className:unassigned?'lx-profile-field':'lx-profile-search'},
            h('input',{type:'search',value:query,placeholder:tr('search'),'aria-label':tr('search'),autoComplete:'off',
              spellCheck:false,maxLength:120,disabled:writing,'data-lianxi-profile-input':'search',
              onChange:e=>select({query:e.target.value})}),
            !unassigned && button('add',()=>start(),{primary:true,icon:'feather'})),
          tab!=='active' && h('p',{className:'lx-sub'},tr(tab+'Help')),
          !busy && !groups.size && h('p',{className:'lx-profile-note','data-lianxi-profile-empty':true},
            tr(needle ? 'noMatch' : tab==='pending' ? 'noPending' : tab==='history' ? 'noHistory' : 'empty')),
          Array.from(groups,([group,items])=>h('div',{key:group,className:'lx-profile-group'},
            projects && h('h4',{dir:'auto'},group), h('ul',{className:'lx-profile-list'},items.map(entry)))))
      }
      function peopleBar() {
        const mine=scope==='mine', others=directory.people.slice(1)
        const choose=id=>opening('user',id,scopes,id)
        return h('div',{className:'lx-profile-people'},
          button('mine',()=>{ if (!mine || organizing) choose('mine') },{pressed:mine && !organizing,primary:mine && !organizing,disabled:!!draft}),
          others.length>0 && h('select',{'aria-label':tr('others'),value:mine?'':scope,disabled:writing || !!draft,
            'data-lianxi-profile-person':true,onChange:e=>{ if (live.current===book) choose(e.target.value) }},
            h('option',{value:'',disabled:true},tr('others')),
            others.map(p=>h('option',{key:p.id,value:p.id},personName(p)))),
          button('sources',()=>select({organizing:!organizing,sourceQuery:'',sourcePage:1,opened:null,data:closeProfileDetail(data)}),
            {expanded:!!organizing,caption:organizing?'backProfiles':'sources',disabled:!data || !!draft}))
      }
      function sourcesList() {
        if (!directory.sources.length) return h('p',{className:'lx-profile-note'},tr('noSources'))
        const {sourcePage,sourceQuery}=book
        const sourceName=s=>[s.channel,s.label].join(' · ')
        const windows=s=>s.count===0 ? tr('noWindow') : s.count>1 && tr('chats',{n:s.count})
        const people=new Map(directory.people.map(p=>[p.id,personName(p)]))
        const term=sourceQuery.trim().toLowerCase()
        const rows=directory.sources.filter(s=>[sourceName(s),date(s.lastAt),people.get(s.person)].some(v=>v && v.toLowerCase().includes(term)))
        const pages=Math.max(1,Math.ceil(rows.length/PROFILE_PAGE_SIZE)), page=Math.min(sourcePage,pages)
        const offset=(page-1)*PROFILE_PAGE_SIZE
        const link=(key,delta,disabled)=>h('button',{type:'button',className:'lx-light-act',disabled:disabled || writing,
          'data-lianxi-profile-action':key+'-source',onClick:()=>{
            select({sourcePage:page+delta})
            shelf.current?.scrollIntoView?.({block:'start'})
          }},t('vault.'+key))
        const assign=(s,person)=>{
          if (s.fixed || person===s.person || (!people.has(person) && !['new','unassigned'].includes(person))) return
          const target=person==='new'?tr('newPerson'):person==='unassigned'?tr('unassigned'):people.get(person)
          select({confirm:{action:'assign',title:[sourceName(s),windows(s)].filter(Boolean).join(' · '),prior:people.get(s.person),target,
            body:{action:'assign',source:s.id,person,version:directory.version,confirmed:true}}})
        }
        return h('div',{className:'lx-profile-list lx-profile-sources'},
          h('p',{className:'lx-sub'},tr('sourceHelp')),
          h('input',{type:'search',value:sourceQuery,'aria-label':tr('sourceSearch'),placeholder:tr('sourceSearch'),maxLength:100,
            autoComplete:'off',spellCheck:false,disabled:writing,'data-lianxi-profile-input':'source-search',
            onChange:e=>select({sourceQuery:e.target.value,sourcePage:1})}),
          !rows.length && h('p',{className:'lx-profile-note'},tr('noMatch')),
          rows.slice(offset,offset+PROFILE_PAGE_SIZE).map(s=>h('label',{key:s.id},
            h('span',null,h('strong',null,sourceName(s)),h('small',null,
              [date(s.lastAt),windows(s)].filter(Boolean).join(' · '))),
            s.fixed ? h('span',null,s.person==='unassigned' ? tr('mixed') : people.get(s.person),
              h('small',null,tr(s.person==='unassigned'?'cannotMerge':'fixed'))) :
              h('select',{'data-lianxi-profile-assign':s.label,'aria-label':tr('sourceOwner',{source:sourceName(s)}),
                value:s.person,disabled:writing,onChange:e=>assign(s,e.target.value)},
                directory.people.filter(p=>p.id!=='unassigned').map(p=>h('option',{key:p.id,value:p.id},people.get(p.id))),
                h('option',{value:'new'},tr('newPerson')),h('option',{value:'unassigned'},tr('unassigned'))))),
          pages>1 && h('nav',{className:'lx-profile-pager','aria-label':tr('sources')},
            link('prev',-1,page===1),h('span',{role:'status'},tr('pageInfo',{page,pages,total:rows.length})),link('next',1,page===pages)))
      }
      function confirmation() {
        const {action,body,old,proposed}=confirm
        if (action==='assign') return h(ConfirmDialog,{title:tr('assignTitle'),
          body:h('span',{className:'lx-profile-confirm'},h('strong',null,confirm.title),
            h('span',null,confirm.prior+' → '+confirm.target),tr('assignHelp')),
          confirmLabel:tr('assign'),cancelLabel:tr('cancel'),
          onCancel:()=>{ if (live.current===book) patch({confirm:null}) },
          onConfirm:()=>{ if (live.current===book && directory.version===body.version) run(book,body) }})
        if (action==='self-write') {
          const who=data?.companionName || companionNameFrom(statusHub.latest?.())
          return h(ConfirmDialog,{title:tr('selfWriteTitle',{name:who}),
            body:tr('selfWriteHelp'),
            confirmLabel:tr('selfWriteConfirm'),cancelLabel:tr('cancel'),
            onCancel:()=>{ if (live.current===book) patch({confirm:null}) },
            onConfirm:()=>{
              if (live.current===book && data?.version===body.version && confirm===live.current.confirm) run(book,body)
            }})
        }
        const prefix=directory && action==='cite' ? 'shared' : action
        const owner=directory ? kind==='user' ? personName(selected) : originInfo(proposed) : label(selected)
        return h(ConfirmDialog,{title:tr(prefix+'Title'),
          body:h('span',{className:'lx-profile-confirm'},
            h('strong',{dir:'auto'},[owner,name(proposed)].filter(Boolean).join(' · ')),
            old && h('span',null,tr('prior'),h('b',{dir:'auto'},old.value)),
            h('span',null,old && tr('next'),h('b',{dir:'auto'},proposed.value)),
            tr(prefix+'Help')),
          confirmLabel:tr(action==='cite'?'accept':action),cancelLabel:tr('cancel'),
          onCancel:()=>{ if (live.current===book) patch({confirm:null}) },
          onConfirm:()=>{
            if (live.current===book && data?.version===body.version && confirm===live.current.confirm) run(book,body)
          }})
      }
      return h('section',{ref:shelf,className:'lx-section lx-profiles','data-lianxi-profiles':'open','aria-label':tr('title')},
        h('div',{className:'lx-profile-head'},
          h('h3',{className:'lx-section-title'},h(Glyph,{name:'book'}),tr('title')),
          button('refresh',()=>book.scope ? run(book,null,true) : opening('user'),{disabled:loading,caption:scopes?'refresh':'retry'}),
          h('button',{type:'button',className:'lx-icon-button','aria-label':tr('close'),'data-lianxi-profile-action':'close',
            onClick:()=>{close();if (launch) dismiss()}},h(Glyph,{name:'close'}))),
        scopes && tabs(PROFILE_KINDS,kind,'kind',key=>opening(key,scope,scopes),'kinds'),
        directory && kind==='user' && peopleBar(),
        directory && !self && !organizing && h('p',{className:'lx-sub'},
          kind==='user' && selected && personId(scope)
            ? h('span',{'data-lianxi-profile-selected':true},personName(selected),' · ',tr('sourceCount',{n:selected.count}))
            : tr(events?'eventAll':projects?'projectHelp':unassigned?'unassignedHelp':'userHelp')),
        !directory && selected && h('label',{className:'lx-profile-field'},tr('scope'),
          h('select',{value:scope,'data-lianxi-profile-scope':true,disabled:writing,
            onChange:e=>{ if (live.current===book) opening(kind,e.target.value,scopes) }},
            scopes.map(s=>h('option',{key:s.id,value:s.id},label(s))))),
        !directory && selected && !self && h('p',{className:'lx-sub'},tr(events?(local?'eventLocal':'eventHelp'):local?'localHelp':'scopeHelp')),
        (directory || selected) && self && (()=>{
          const who=whoLabel
          const blankList=Array.isArray(data?.setup?.blankFields) ? data.setup.blankFields : []
          const readyList=Array.isArray(data?.setup?.readyFields)
            ? data.setup.readyFields.filter(f=>blankList.includes(f))
            : (data?.setup?.canSelfWrite ? blankList.filter(f=>f!=='形象') : [])
          const waitingList=Array.isArray(data?.setup?.waitingFields)
            ? data.setup.waitingFields.filter(f=>blankList.includes(f))
            : blankList.filter(f=>!readyList.includes(f))
          const waitingGrowable=waitingList.filter(f=>f!=='形象')
          const appearanceBlank=blankList.includes('形象')
          const media=openGallery && h('div',{className:'lx-profile-media'},
            h('button',{type:'button',className:'lx-light-act',ref:mediaOpener,'aria-haspopup':'dialog',
              'data-lianxi-profile-action':'importPortrait',disabled:!!busy || !!confirm,
              onClick:()=>{if (live.current===book && ownerPortraits(statusHub.latest())) openGallery({tab:'custom',opener:mediaOpener})}},
              h(Glyph,{name:'gallery',size:16}),tr('importPortrait')),
            h('small',{className:'lx-sub'},tr('mediaHint')))
          const growth=data?.setup?.growth
          const counts=[['turns','selfTurns'],['codeCount','selfCoding'],['paintCount','selfPainting']]
            .filter(([key])=>Number.isSafeInteger(growth?.[key]) && growth[key]>=0)
            .map(([key,label])=>tr(label,{n:growth[key]}))
          const labels=fields=>fields.map(field=>t('selfSetup.'+field)).join(' / ')
          return h('div',{className:'lx-profile-about'},
            h('div',{className:'lx-profile-line'},h(LianxiAvatar,{size:38,src:customAvatarFrom(statusHub.latest?.())}),
              h('strong',null,who),h('span',{className:'lx-sub'},tr('system'))),
            h('p',{className:'lx-sub'},tr('selfHelp')),
            data?.portrait?.length>0 && h('div',{className:'lx-profile-group','data-lianxi-profile-portrait':true},
              h('div',{className:'lx-profile-head'},h('h4',null,tr('portrait',{name:who})),
                button('editSelf',()=>window.dispatchEvent(new CustomEvent('lianxi:edit-self-profile')),
                  {icon:'feather',disabled:!!busy || !!draft || !!confirm})),
              pairs(data.portrait,media),
              !data.portrait.some(row=>row.field==='形象') && media,
              counts.length>0 && h('p',{className:'lx-sub','data-lianxi-self-growth':true},
                tr('selfGrowth')+' · '+counts.join(' · ')),
              blankList.length>0 && h('div',{className:'lx-self-blank-box','data-lianxi-self-blanks':blankList.join(',')},
                h('div',{className:'lx-self-blank-meta'},
                  readyList.length>0 && h('span',{className:'lx-sub','data-lianxi-self-ready':readyList.join(',')},
                    tr('selfBlankReady',{name:who,fields:labels(readyList)})),
                  waitingGrowable.length>0 && h('span',{className:'lx-sub','data-lianxi-self-waiting':waitingGrowable.join(',')},
                    tr('selfBlankWaiting',{name:who,fields:labels(waitingGrowable)})),
                  !readyList.length && !waitingGrowable.length && !appearanceBlank &&
                    h('span',{className:'lx-sub'},tr('selfBlankNote',{name:who,fields:labels(blankList)})),
                  appearanceBlank && h('span',{className:'lx-sub'},tr('selfBlankAppearance',{name:who}))),
                (readyList.length>0 || waitingGrowable.length>0) && h('button',{type:'button',className:'lx-primary',
                  disabled:!!busy || !!draft || !!confirm || readyList.length===0,
                  'data-lianxi-profile-action':'self-write',
                  onClick:()=>select({confirm:{action:'self-write',body:{action:'self-write',scope:'local',kind:'self',version:data.version,confirmed:true}}})},
                  h(Glyph,{name:'spark',size:15}),' ',tr(readyList.length>0?'selfWrite':'selfWriteWaiting',{name:who})))),
            (directory ? data?.methods.length>0 : !local && data) && h('strong',null,tr(directory?'globalMethods':'methods')),
            !local && data?.methods.length===0 && h('p',{className:'lx-sub'},tr('noMethods')),
            (directory || !local) && data?.methods.map((m,i)=>h('div',{key:i,'data-lianxi-profile-method':true},
              h('b',null,m.category==='authored'?m.title:t('settings.skills.'+m.category),Number.isSafeInteger(m.version) && ' · '+tr('version',{n:m.version})),
              h('p',null,m.method))))
        })(),
        busy && h('p',{className:'lx-sub',role:'status'},tr(writing?'saving':'loading')),
        book.error && h('p',{className:'lx-profile-note',role:'alert','data-lianxi-profile-error':book.error},
          tr(book.error==='eventUnavailable'?'eventUnavailable':'err.'+book.error)),
        book.notice && h('p',{className:'lx-profile-note',role:'status'},tr(book.notice)),
        self && data && !draft && h('h4',null,tr('selfNotes')),
        organizing ? data && sourcesList() : events ? data && reflectionList() : draft ? editor() : data && listings(),
        confirm && confirmation())
    }

    function MemoryVaultManager({ t, tiers, affairs, active }) {
      const [filter, setFilter] = useState(VAULT_RECENT)
      const {mode, key, query, offset} = filter
      const [draftQ, setDraftQ] = useState('')
      const [items, setItems] = useState([])
      const [total, setTotal] = useState(0)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [detail, setDetail] = useState(null)
      const [confirm, setConfirm] = useState(null)
      const reqRef = useRef(null)
      const detailReq = useRef(null)
      const writeReq = useRef(null)
      const results = useRef(null)
      const input = useRef(null)
      const layers = mode === 'tiers'
      const recent = layers && key === 'recent'
      const limit = recent ? PROFILE_PAGE_SIZE : 25
      const hot = layers && key === 'hot'
      const waiting = hot && !query
      const scope = hot ? t('vault.hot') : !layers && key === 'all' ? t('vault.mode.affairs') : t('status.' + mode + '.' + key)
      const canFetch = typeof fetch === 'function' && window.__LIANXI_PREVIEW__ !== true
      const visible = active && canFetch && validCounts(tiers,VAULT_TIERS) && validCounts(affairs,VAULT_STATES)
      const tr = (name,args) => t('vault.' + name,args)

      function closeDetail() {
        detailReq.current?.abort()
        detailReq.current = null
        setDetail(null)
      }
      function cancelRead() {
        if (reqRef.current && reqRef.current !== writeReq.current) {
          reqRef.current.abort()
          reqRef.current = null
          setBusy(false)
        }
        closeDetail()
      }
      function discard() {
        cancelRead()
        setItems([])
        setTotal(0)
        setConfirm(null)
        setNotice('')
        setError('')
      }
      function denied() {
        discard()
        setDraftQ('')
        if (query || offset) setFilter({...filter,query:'',offset:0})
        setError('denied')
      }

      async function load() {
        if (!visible || waiting) return
        const controller = new AbortController()
        reqRef.current?.abort()
        reqRef.current = controller
        setBusy(true)
        setError('')
        setItems([])
        setTotal(0)
        closeDetail()
        try {
          const params = { view:mode, [layers ? 'tier' : 'state']:key, limit, offset }
          const path = query ? '' : '?' + new URLSearchParams({ ...params, ...(layers && { preview:'1' }) })
          const res = await fetch(API_BASE + '/memory-vault' + path, {
            method:query ? 'POST' : 'GET', signal:controller.signal, cache:'no-store',
            credentials:'same-origin', mode:'same-origin', redirect:'error',
            ...(query && { headers:{'content-type':'application/json'}, body:JSON.stringify({action:'search',...params,q:query}) }),
          })
          const data = await res.json().catch(() => null)
          if (reqRef.current !== controller) return
          if (res.status === 401 || res.status === 403 || data?.reason === 'forbidden') return denied()
          if (res.status === 404 || res.status === 405 || res.status === 503 || data?.reason === 'unsupported') {
            setError('unavailable')
            return
          }
          if (!res.ok || !data?.ok || data.view !== mode || (layers ? data.tier : data.state) !== key ||
              !Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < data.items.length ||
              data.items.length > limit || new Set(data.items.map(item=>item?.id)).size !== data.items.length ||
              !data.items.every(item => typeof item?.id === 'string' && item.id && (layers
                ? (hot ? VAULT_TIERS.includes(item.tier) && item.tier !== 'archive' : item.tier === key)
                  && typeof item.preview === 'string' && (typeof item.content === 'string' ||
                    (Number.isSafeInteger(item.chars) && item.chars >= item.preview.length))
                : typeof item.content === 'string' && VAULT_STATES.includes(item.state) && (key === 'all' || key === item.state)))) {
            setError('failed')
            return
          }
          if (offset && data.total <= offset) {
            setFilter({...filter,offset:Math.max(0,Math.ceil(data.total / limit) - 1) * limit})
            return
          }
          setItems(data.items)
          setTotal(data.total)
        } catch {
          if (reqRef.current === controller) setError('failed')
        } finally {
          if (reqRef.current === controller) { reqRef.current = null; setBusy(false) }
        }
      }

      useEffect(() => {
        if (!visible) {
          discard()
          setDraftQ('')
          setFilter(VAULT_RECENT)
          setBusy(false)
          return
        }
        if (error!=='denied') load()
        return () => {
          reqRef.current?.abort()
          reqRef.current = null
          detailReq.current?.abort()
          detailReq.current = null
        }
      }, [visible, filter])

      // 其它页面撤回时，先收起全文和旧摘要。只提示刷新，不自动重查。
      useEffect(() => {
        if (!visible) return
        let previous
        return statusHub.subscribe((status,reason) => {
          const counts = status?.memoryTiers
          const removed = counts && previous && VAULT_TIERS.some(k => counts[k] < previous[k])
          previous = counts
          if (!counts) return discard()
          if (!removed && reason !== 'memory') return
          discard()
          if (writeReq.current && writeReq.current === reqRef.current) return
          setNotice(tr('changed'))
        },discard)
      }, [visible])

      function choose(nextMode,nextKey) {
        discard()
        if (nextKey !== 'hot') setDraftQ('')
        setFilter({mode:nextMode,key:nextKey,query:'',offset:0})
        if (nextKey === 'hot') input.current?.focus()
      }
      const groups = ['tiers','affairs'].map(kind => h(MemoryCounts, {
        key:kind, t, kind, data:kind === 'tiers' ? tiers : affairs, selected:mode === kind ? key : null,
        onSelect:visible ? choose : null, busy,
      }))
      if (!visible) return h('div', null, groups, active && !canFetch && h('p',{className:'lx-sub'},tr('err.unavailable')))

      async function expand(item) {
        const {id,tier} = item
        closeDetail()
        if (detail?.id === id || busy) return
        // 兼容仍随列表返回全文的旧版接口。跨层结果只按记录的实际所属层读取。
        if (typeof item.content === 'string') return setDetail({id,content:item.content})
        const controller = new AbortController()
        detailReq.current = controller
        setDetail({id,pending:true})
        try {
          const params = new URLSearchParams({view:'detail',tier,id})
          const res = await fetch(API_BASE + '/memory-vault?' + params, {
            method:'GET', signal:controller.signal, cache:'no-store', mode:'same-origin', redirect:'error',
          })
          const data = await res.json().catch(() => null)
          if (detailReq.current !== controller) return
          if (res.status === 401 || res.status === 403 || data?.reason === 'forbidden') return denied()
          if (!res.ok || !data?.ok || data.view !== 'detail' || data.item?.id !== id || data.item.tier !== tier || typeof data.item.content !== 'string') {
            if (res.status === 404 || data?.reason === 'not-found' || data?.ok) {
              setDetail(null)
              setItems(rows => rows.filter(row => row.id !== id))
              setTotal(n => n - 1)
              setNotice(tr('missing'))
            } else setDetail({id,error:true})
            return
          }
          // 详情重新通过了来源和权限检查。用本次状态替换目录中的旧标记，收起后不留全文。
          const {content,...fresh}=data.item
          setItems(rows=>rows.map(row=>row.id===id ? fresh : row))
          setDetail({id,content})
        } catch {
          if (detailReq.current === controller) setDetail({id,error:true})
        } finally {
          if (detailReq.current === controller) detailReq.current = null
        }
      }

      async function mutate(payload) {
        if (!visible || busy || reqRef.current) return
        closeDetail()
        const controller = new AbortController()
        reqRef.current = controller
        writeReq.current = controller
        setBusy(true)
        setConfirm(null)
        setError('')
        setNotice('')
        try {
          const res = await fetch(API_BASE + '/memory-vault', {
            method:'POST', signal:controller.signal, cache:'no-store', mode:'same-origin', redirect:'error',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          const data = await res.json().catch(() => null)
          if (reqRef.current !== controller) return
          if (res.ok !== false && data?.ok === true) {
            if (payload.action === 'sweep-archive') {
              if (!Number.isSafeInteger(data.result?.moved)) throw Error('invalid archive count')
              setNotice(tr('done.sweep-archive', { n:data.result.moved }))
            } else setNotice(tr('done.' + payload.action))
            await load()
          } else if (res.status === 401 || res.status === 403 || data?.reason === 'forbidden') {
            denied()
          } else if (res.status === 404 || data?.reason === 'not-found') {
            discard()
            setNotice(tr('missing'))
          } else {
            setError('failed')
          }
        } catch {
          if (reqRef.current === controller) setError('failed')
        } finally {
          if (writeReq.current === controller) writeReq.current = null
          if (reqRef.current === controller) { reqRef.current = null; setBusy(false) }
        }
      }

      const changeSearch = value => {
        if (writeReq.current) return
        cancelRead()
        setDraftQ(value)
        if (!value && query) choose(mode,key)
      }
      const submitSearch = event => {
        event.preventDefault()
        const q = draftQ.trim()
        if (writeReq.current || (hot && !q)) return
        discard()
        setFilter({...filter,query:q,offset:0})
      }
      const page = next => {
        discard()
        setFilter({...filter,offset:next})
        results.current?.scrollIntoView?.({block:'start'})
        results.current?.focus?.({preventScroll:true})
      }
      const date = (at,label) => {
        if (!Number.isFinite(at)) return null
        const time = new Date(at)
        if (!Number.isFinite(time.getTime())) return null
        const value = time.toLocaleDateString(t('status.experience.locale'))
        return h('time', {dateTime:time.toISOString()}, label ? tr(label,{date:value}) : value)
      }
      const hint = hot ? t('status.tiers.help') : key === 'archive' ? tr('archiveHelp') : !layers ? t('status.affairs.help') : null
      const searchText = tr('searchPlaceholder',{scope})
      return h('div', { className:'lx-vault-mgr', 'data-lianxi-vault-mgr':true },
        groups,
        h('div', { className:'lx-vault-results', role:'region', 'aria-label':tr('title') },
          h('div', { className:'lx-vault-head', ref:results, tabIndex:-1 },
            h('h4', null, scope),
            h('div', {className:'lx-vault-actions'},
              layers && (key === 'recent' || key === 'archive') && h('button', {
                type:'button', className:'lx-light-act', disabled:busy, 'data-lianxi-vault-action':'sweep-archive',
                onClick:() => setConfirm({ title:tr('confirm.sweepTitle'), body:tr('confirm.sweepBody'), payload:{action:'sweep-archive'} }),
              }, tr('sweep')),
              !waiting && h('button', {
                type:'button', className:'lx-light-act', disabled:busy, 'data-lianxi-vault-action':'refresh',
                onClick:() => { setNotice(''); load() },
              }, tr('refresh')))),
          hint && h('p',{className:'lx-sub'},hint),
          h('form', { className:'lx-vault-toolbar', onSubmit:submitSearch, role:'search' },
            h('input', {
              ref:input, type:'search', value:draftQ, maxLength:100, autoComplete:'off', spellCheck:false,
              placeholder:searchText, 'aria-label':searchText, 'data-lianxi-vault-search':true,
              disabled:!!writeReq.current, onChange:e => changeSearch(e.target.value),
            }),
            h('button', { type:'submit', className:'lx-primary', disabled:busy || (hot && !draftQ.trim()) }, tr('search')),
            query && h('button',{ type:'button', className:'lx-light-act', disabled:busy,
              'data-lianxi-vault-action':'clear', onClick:() => { setDraftQ(''); choose(mode,key) } },tr('reset'))),
          busy && h('p',{className:'lx-sub',role:'status'},tr('loading')),
          error && h('p',{className:'lx-notice',role:'alert','data-lianxi-vault-error':error},tr('err.'+error)),
          notice && h('p',{className:'lx-notice',role:'status'},notice),
          !busy && !waiting && !error && !notice && draftQ.trim()===query && !items.length && h('p',{className:'lx-sub',role:'status','data-lianxi-vault-empty':true},
            tr(query ? 'noMatch' : 'empty')),
          items.length > 0 && draftQ.trim()===query && (recent && total>limit
            ? h('nav',{className:'lx-profile-pager','aria-label':scope},
              h('button',{type:'button',className:'lx-light-act',disabled:busy || !offset,
                'data-lianxi-vault-action':'prev',onClick:()=>page(offset-limit)},tr('prev')),
              h('span',{role:'status'},t('profiles.pageInfo',{page:offset/limit+1,pages:Math.ceil(total/limit),total})),
              h('button',{type:'button',className:'lx-light-act',disabled:busy || offset+limit>=total,
                'data-lianxi-vault-action':'next',onClick:()=>page(offset+limit)},tr('next')))
            : h('p',{className:'lx-sub',role:'status'},tr('pageInfo',{start:offset+1,end:offset+items.length,total})))),
        items.length > 0 && draftQ.trim()===query && h('ul', { className: 'lx-vault-list', 'data-lianxi-vault-list': true }, items.map((item) => {
          if (mode === 'affairs') {
            return h('li', { key: item.id, className: 'lx-vault-entry', 'data-lianxi-vault-item': item.id },
              h('p', { className: 'lx-vault-content', dir:'auto' }, item.content),
              h('div', { className: 'lx-vault-meta' },
                h('span', { className: 'lx-vault-pill' }, t('status.affairs.' + item.state)),
                date(item.lastMentionAt,'mentionedAt'),
                !item.mutable && h('span', null, t('vault.workImmutable'))),
              item.mutable && h('div', { className: 'lx-vault-actions' },
                (item.state === 'open' || item.state === 'stale') && h('button', {
                  type: 'button', className: 'lx-light-act', disabled: busy,
                  'data-lianxi-vault-action': 'mark-done',
                  onClick: () => mutate({ action: 'affair-state', id: item.id, state: 'done' }),
                }, t('vault.markDone')),
                (item.state === 'open' || item.state === 'stale') && h('button', {
                  type: 'button', className: 'lx-light-act', disabled: busy,
                  'data-lianxi-vault-action': 'mark-cancelled',
                  onClick: () => mutate({ action: 'affair-state', id: item.id, state: 'cancelled' }),
                }, t('vault.markCancelled')),
                item.state !== 'open' && h('button', {
                  type: 'button', className: 'lx-light-act', disabled: busy,
                  'data-lianxi-vault-action': 'reopen',
                  onClick: () => mutate({ action: 'affair-state', id: item.id, state: 'open' }),
                }, t('vault.reopen'))))
          }
          const isArchive = item.tier === 'archive'
          const current = detail?.id === item.id ? detail : null
          const long = (typeof item.content === 'string' ? item.content.length : item.chars) > item.preview.length
          const source = item.recordType === 'work' ? 'work'
            : item.derived === true || ['derived','retelling'].includes(item.recordType) ? 'derived'
            : item.recordType === 'speech' && ['user','self'].includes(item.origin) ? item.origin : 'unknown'
          const old = item.validity === 'superseded' || item.validity === 'invalid'
          const reason = item.archiveDecision?.reason
          const attrs={key:item.id,className:'lx-vault-entry','data-lianxi-vault-item':item.id,'data-recent':recent}
          let toggle
          if (recent) {
            const short=Array.from(item.preview.replace(/\s+/gu,' ').trim()).slice(0,32).join('')
            toggle=h('button',{type:'button',className:'lx-record-toggle',disabled:busy,'aria-expanded':!!current,
              'data-lianxi-vault-action':'expand',onClick:()=>expand(item)},
              h('span',null,h('strong',{dir:'auto'},current ? tr('origin.'+source) :
                short+(long || short.length<item.preview.length?'…':'')),
                h('small',null,!current && tr('origin.'+source)+' · ',!current && item.protected && tr('protectedBadge')+' · ',
                  old && tr(item.validity)+' · ',date(item.createdAt))),
              h(Glyph,{name:'chevron',size:16}))
            if (!current) return h('li',attrs,toggle)
          }
          return h('li',attrs,toggle || h('div', {className:'lx-vault-meta'},
              h('span',{className:'lx-vault-pill'},t('status.tiers.' + item.tier)),
              h('span',{className:'lx-vault-pill'},tr('origin.' + source)),
              old && h('strong',{className:'lx-vault-pill','data-old':item.validity},tr(item.validity)),
              date(item.createdAt)),
            (!recent || current?.content!==undefined) && h('p', {className:'lx-vault-content',dir:'auto'},
              current?.content !== undefined ? current.content : item.preview + (long ? '…' : '')),
            current?.pending && h('p',{className:'lx-sub',role:'status'},tr('loading')),
            current?.error && h('p',{className:'lx-notice',role:'alert'},tr('err.failed')),
            (item.layer === 'anchor' || item.protected || reason || isArchive) && h('div', {className:'lx-vault-meta'},
              item.layer === 'anchor' && h('span',{className:'lx-vault-pill'},tr('anchorBadge')),
              item.protected && h('span',{className:'lx-vault-pill'},tr('protectedBadge')),
              reason && tr('reason.'+reason) !== 'vault.reason.' + reason && h('span',null,tr('reason.'+reason)),
              isArchive && date(item.archivedAt,'archivedAt')),
            (!recent || current?.content!==undefined) && h('div', { className: 'lx-vault-actions' },
              !recent && long && h('button', { type:'button', className:'lx-light-act', disabled:busy, 'aria-expanded':!!current,
                'data-lianxi-vault-action':'expand', onClick:() => expand(item) },tr(current ? 'collapse' : 'expand')),
              !isArchive && h('button', {
                type: 'button', className: 'lx-light-act', disabled: busy,
                'data-lianxi-vault-action': item.protected ? 'unprotect' : 'protect',
                onClick: () => mutate({ action: 'protect', id: item.id, value: !item.protected }),
              }, item.protected ? t('vault.unprotect') : t('vault.protect')),
              !isArchive && h('button', {
                type: 'button', className: 'lx-light-act', disabled: busy || !item.canWithdraw,
                'data-lianxi-vault-action': 'withdraw',
                onClick: () => item.canWithdraw && setConfirm({
                  title: t('vault.confirm.withdrawTitle'),
                  body: t('vault.confirm.withdrawBody'),
                  payload: { action: 'withdraw', id: item.id },
                }),
              }, t('vault.withdraw')),
              isArchive && !old && h('button', {
                type: 'button', className: 'lx-light-act', disabled: busy,
                'data-lianxi-vault-action': 'restore-archive',
                onClick: () => mutate({ action: 'restore-archive', id: item.id }),
              }, t('vault.restore')),
              isArchive && h('button', {
                type: 'button', className: 'lx-light-act', disabled: busy,
                'data-lianxi-vault-action': 'remove-archive',
                onClick: () => setConfirm({
                  title: t('vault.confirm.removeArchiveTitle'),
                  body: t('vault.confirm.removeArchiveBody'),
                  payload: { action: 'withdraw', id: item.id },
                }),
              }, t('vault.removeArchive'))))
        })),
        !recent && total > limit && draftQ.trim()===query && h('div', { className:'lx-vault-actions' },
          h('button', { type:'button', className:'lx-light-act', disabled:busy || offset === 0,
            'data-lianxi-vault-action':'prev', onClick:() => page(Math.max(0,offset - limit)) }, tr('prev')),
          h('span', {className:'lx-sub'},tr('pageInfo',{start:offset+1,end:offset+items.length,total})),
          h('button', { type:'button', className:'lx-light-act', disabled:busy || offset + limit >= total,
            'data-lianxi-vault-action':'next', onClick:() => page(offset + limit) }, tr('next'))),
        confirm && h(ConfirmDialog, {
          title: confirm.title,
          body: confirm.body,
          confirmLabel: t('vault.confirm.ok'),
          cancelLabel: t('vault.confirm.cancel'),
          onConfirm: () => mutate(confirm.payload),
          onCancel: () => setConfirm(null),
        }),
      )
    }

    // 私有目录只在所有者点开后读取。署名作品与旧图使用不同的目录和图片请求。
    const studioReasons = new Set(['invalid','conflict','capacity','not-found','forbidden','storage','disabled',
      'not-configured','busy','image-unavailable','timeout','failed','cancelled','unknown','network','config-changed',
      'read-only','already-drawn','not-artist','draft-changed','privacy',
      'budget','not-connected','bad_response','duplicate'])
    const studioError = reason => studioReasons.has(reason) ? reason : 'error'
    // 上游原文、地址和请求内容不能成为错误提示。
    const imageIssues = new Set(['auth','access','quota','rate_limit','policy','endpoint','model','size','invalid_request',
      'network','timeout','upstream','bad_response','download','storage'])
    function imageIssue(t,issue) {
      return imageIssues.has(issue) ? t('image.issue.'+issue) : null
    }
    function imageToolState(config,tool) {
      if (config?.engineEnabled===false || !tool?.enabled) return 'imageOff'
      if (!tool.configured) return 'imageMissing'
      if (config?.workModeEnabled) return 'imageWork'
      if (tool.registered===false) return 'imageMissingTool'
      return tool.registered===true?'imageRegistered':'imageReady'
    }
    const noteFields = ['book','title','text']
    const paperSizes = { '1024x1024':'square', '1024x1536':'portrait', '1536x1024':'landscape' }
    const studioCollections = { notes:'notes', draw:'drafts', gallery:'paintings', materials:'materials' }
    const requestId = () => globalThis.crypto?.randomUUID?.() ||
      Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
    const artistWork = item => item?.source === 'lianxi' && item.local === true && !item.imported &&
      ['local','service'].includes(item.medium) && typeof item.title === 'string' && item.title.trim().length > 0
    const oldMaterial = item => item && !item.source && !item.medium
    const artistDraft = item => item?.source === 'lianxi' && item.kind === 'draft'
    const imagePath = (item,legacy) => item?.local === true && /^p[1-9]\d{0,15}$/.test(item.id) && (legacy ? oldMaterial(item) : artistWork(item))
      ? API_BASE + '/painting?id=' + item.id + (legacy ? '&legacy=1' : '') : null
    const sourceKey = item => item.source === 'lianxi' ? 'sourceLianxi' : item.source === 'owner' ? 'sourceOwner' : 'sourceLegacy'
    const studioDate = (at,t) => Number.isFinite(at) && Number.isFinite(new Date(at).getTime())
      ? new Date(at).toLocaleDateString(t('status.experience.locale')) : ''
    const sizeText = (size,t) => Object.hasOwn(paperSizes,size)
      ? t('studio.' + paperSizes[size]) + ' · ' + size.replace('x',' × ') : '—'

    async function studioCall(action, fields, signal) {
      try {
        const res = await fetch(API_BASE + '/studio', {
          method:'POST', cache:'no-store', credentials:'same-origin', mode:'same-origin', redirect:'error',
          headers:{ 'content-type':'application/json' }, body:JSON.stringify({ action, ...fields }), signal,
        })
        if (res.status === 401) return { reason:'forbidden' }
        if (res.status === 403) {
          // 单份原稿的署名未通过校验不代表本页丢失了所有者身份。
          const error = await res.json().catch(() => null)
          return { reason:error?.reason === 'not-artist' ? 'not-artist' : 'forbidden' }
        }
        const value = await res.json()
        return res.ok && value?.ok === true ? value : { reason:studioError(value?.reason) }
      } catch { return { reason:'network' } }
    }

    // 服务端只交付最近一篇署名随笔和一幅作品。旧资料与普通手记不进入预览。
    async function studioPreview(signal) {
      const result=await studioCall('preview',{},signal)
      if (!result.ok) return result
      const {note,painting}=result
      if (note!==null && !(note?.source==='lianxi' && note.kind==='note' && /^n[1-9]\d{0,15}$/.test(note.id) &&
          Number.isSafeInteger(note.at) && typeof note.title==='string' && typeof note.preview==='string')) return {reason:'error'}
      if (painting!==null && !(imagePath(painting,false) && Number.isSafeInteger(painting.at))) return {reason:'error'}
      return {ok:true,note,painting}
    }

    function actionRow(label,main,more) {
      return h('div',{className:'lx-actions-main'},...main,
        more.some(Boolean) && h('details',{className:'lx-actions-more'},
          h('summary',null,label),
          h('div',{className:'lx-actions-extra'},...more)))
    }

    function StudioPreview({t,pair,open,browse,blocked}) {
      function card(tab,item,icon,label,empty) {
        return h('button',{type:'button',className:'lx-creation-card','data-lianxi-creation-item':tab,
          disabled:blocked,onClick:()=>item?open(item.id,tab):browse(tab)},
          tab==='gallery' && item && h(StudioImage,{key:item.id,item,t}),
          h('span',null,
            h('small',null,h(Glyph,{name:icon,size:15}),t('studio.'+label)),
            item && h('strong',{dir:'auto'},item.title || t('studio.untitled')),
            !item ? h('span',null,t('studio.'+empty)) :
              h('span',{dir:'auto'},tab==='notes'?item.preview:studioDate(item.at,t))),
          h(Glyph,{name:'chevron',size:16}))
      }
      return h('div',{className:'lx-creation-pair'},
        card('notes',pair.note,'book','recentNote','startNote'),
        card('gallery',pair.painting,'gallery','recentArt','startArt'))
    }

    function StudioImage({ item, t, full, onZoom, legacy }) {
      const [broken, setBroken] = useState(false)
      const src = imagePath(item,legacy)
      const label = item.title || item.preview || t(legacy ? 'studio.oldDrawing' : 'studio.untitled')
      if (!src || broken) {
        const message = t(src ? 'studio.loadError' : 'studio.missing')
        return full ? h('p', { className:'lx-sub' }, message)
          : h('span', { className:'lx-studio-placeholder', title:message }, h(Glyph, { name:'gallery', size:26 }))
      }
      const image = h('img', { src, loading:full ? 'eager' : 'lazy', decoding:'async', referrerPolicy:'no-referrer',
        alt:full ? label : '', onError:() => setBroken(true) })
      return !onZoom ? image : h('button', { type:'button', className:'lx-studio-image',
        'aria-label':t('studio.expand') + ' · ' + label, 'data-lianxi-studio-action':'expand', onClick:onZoom },
        image, h(Glyph, { name:'expand', size:20 }))
    }

    function StudioZoom({ item, t, close, legacy }) {
      const modal = useRef(null)
      const native = typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function'
      useEffect(() => {
        const node = modal.current
        if (!node || !native) return
        node.showModal()
        return () => { if (node.open) node.close() }
      }, [])
      return h(native ? 'dialog' : 'div', { ref:modal, role:'dialog', 'aria-label':t('studio.expand'),
        'aria-modal':true, className:native ? 'lx-studio-zoom' : 'lx-dialog-backdrop lx-studio-zoom',
        onCancel:e => { e.preventDefault(); close() }, onKeyDown:e => { if (e.key === 'Escape') close() } },
        h(StudioImage, { item, t, full:true, legacy }),
        h('button', { type:'button', className:'lx-studio-btn', 'data-lianxi-studio-action':'collapse',
          onClick:close }, h(Glyph, { name:'close' }), t('studio.close')))
    }

    function NoteTitle({ note, t, detail }) {
      return h(detail ? 'h4' : 'span', {className:'lx-note-heading'},
        h('strong', {dir:'auto'}, note.title || t('studio.untitled')),
        (note.pinned || note.favorite || note.kind === 'draft') && h('span', {className:'lx-studio-meta'},
          note.pinned && h('b', null, t('studio.pinned')),
          note.favorite && h('em', null, h(Glyph,{name:'spark',size:14}), t('studio.starred')),
          note.kind === 'draft' && h('b', null, t(artistDraft(note) ? 'studio.draft' : 'studio.oldDraft'))))
    }

    function NoteMeta({ note, t }) {
      const book = note.book && !(note.kind === 'draft' && note.book === '画稿')
      return h('span', { className:'lx-studio-meta lx-note-info' },
        h('span', null, h(Glyph, {name:'feather',size:14}), t('studio.' + sourceKey(note))),
        book && h('span', null, h(Glyph, {name:'book',size:14}), h('span',{dir:'auto'},note.book)),
        h('span', null, h('time',null,studioDate(note.touched || note.at,t)),
          h('span',null,t('status.notebook.chars', {n:note.chars}))))
    }

    // 只在提交搜索或切换筛选条件时发起查询。正文和画稿原文通过单条详情读取。
    function StudioCatalog({ view, t, button, reload, open, refresh }) {
      const { tab, data, filter } = view
      const notes = tab === 'notes', draw = tab === 'draw', legacy = tab === 'materials'
      const art = tab === 'gallery' || legacy
      const [query,setQuery] = useState(filter.q || '')
      const [showFilters,toggleFilters]=useState(!!(filter.kind || filter.book || filter.favorite))
      const filtered=!!(filter.q || filter.kind || filter.favorite || filter.book)
      const tr = key => t('studio.' + key)
      const disabled = !!view.busy && view.busy !== 'paint.status'
      function search(changes) {
        const next = { ...filter, q:query.trim(), ...changes, page:1 }
        for (const key of Object.keys(next)) if (!next[key]) delete next[key]
        reload(next)
      }
      const select = (field, label, choices) => h('select', {
        'aria-label':tr(label), 'data-lianxi-studio-field':field, value:filter[field] || '', disabled,
        onChange:e => search({ [field]:e.target.value }),
      }, h('option', { value:'' }, tr(label)), choices.map(option => h('option', { key:option, value:option },
        field === 'book' ? option : tr(option))))
      function caption(item) {
        if (notes) return h(NoteTitle, { note:item, t })
        if (draw) return h('span', {className:'lx-note-heading'},
          h('strong', {dir:'auto'},item.title || tr('untitled')),
          h('span', {className:'lx-studio-meta'}, h('b',null,tr(item.state))))
        return h('span', {className:'lx-art-caption'},
          h(StudioImage, { item,t,legacy }),
          h('strong', {dir:'auto'},legacy ? tr(item.imported ? 'oldImport' : 'oldDrawing') : item.title))
      }
      const hint = tr(notes ? 'searchNotes' : draw ? 'searchDraft' : legacy ? 'searchFiles' : 'searchArt')
      const empty = data.total ? tr('empty') : notes ? t('status.notebook.none') : draw ? tr('noDrafts')
        : legacy ? tr('noFiles') : t('status.paintings.none')
      const max = data.limits
      return h('div', { className:'lx-studio-body', 'data-collection':tab },
        (notes || data.total > 0 || filter.q) && h('form', { className:'lx-studio-search', onSubmit:e => { e.preventDefault(); search({}) } },
          h('input', { type:'search', value:query, 'aria-label':hint, placeholder:hint, maxLength:120, autoComplete:'off', spellCheck:false,
            disabled, 'data-lianxi-studio-field':'q', onChange:e => setQuery(e.target.value) }),
          h('button', { type:'submit', disabled, className:'lx-studio-btn', 'aria-label':tr('search'),
            'data-lianxi-studio-action':'search' }, h(Glyph, { name:'search', size:16 }), h('span',null,tr('search'))),
          notes && h('button',{type:'button',disabled,className:'lx-icon-button','aria-label':tr('filterNotes'),
            title:tr('filterNotes'),'data-lianxi-studio-action':'filterNotes','aria-expanded':showFilters,
            onClick:()=>toggleFilters(v=>!v)},h(Glyph,{name:'sliders',size:17})),
          !notes && h('button',{type:'button',disabled,className:'lx-icon-button','aria-label':tr('refresh'),
            title:tr('refresh'),'data-lianxi-studio-action':'refresh',onClick:refresh},
            h('svg',{width:17,height:17,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,
              strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M20 12a8 8 0 1 1-2.3-5.7L20 9m0-6v6h-6'})))),
        (notes && showFilters || tab === 'gallery' && data.total > 0) && h('div', { className:'lx-studio-search','data-filters':true },
          notes && select('kind','allKinds',['note','draft']),
          notes && data.books?.length > 0 && select('book','allBooks',data.books),
          button('onlyStars', () => search({ favorite:!filter.favorite }), { pressed:!!filter.favorite })),
        filtered && h('div',{className:'lx-studio-results'},
          h('span',{role:'status'},t('studio.results',{n:data.count})),
          button('resetSearch',()=>{setQuery('');reload({page:1})})),
        data.items.length === 0
          ? h('p', {className:'lx-studio-paper',role:'status'},empty)
          : h('ul', { className:'lx-studio-list', 'data-art':art }, data.items.map(item =>
            h('li', { key:item.id }, h('button', { type:'button', className:'lx-studio-entry', disabled,
                'data-lianxi-studio-id':item.id, onClick:() => open(item.id) },
              caption(item),
              (!art || legacy) && item.preview && item.preview !== item.title &&
                h('span', { className:'lx-studio-excerpt', dir:'auto' },item.preview),
              notes ? h(NoteMeta, {note:item,t}) : h('span', { className:'lx-studio-meta lx-art-stamp' },
                !legacy && item.favorite && h('em', { 'aria-label':tr('starred') }, h(Glyph,{name:'spark',size:14})),
                !legacy && h('span',null,draw ? sizeText(item.size,t) : tr(item.medium)),
                h('time',null,studioDate(item.at,t))))))),
        data.pages>1 && h('nav',{className:'lx-studio-pager','aria-label':tr(tab)},
          button('prevPage',()=>reload({...filter,page:data.page-1}),{disabled:data.page<=1}),
          h('span',{role:'status'},t('studio.page',{page:data.page,pages:data.pages})),
          button('nextPage',()=>reload({...filter,page:data.page+1}),{disabled:data.page>=data.pages})),
        notes && max && h('p', { className:'lx-sub' }, t('studio.quota', {
          n:data.total, limit:max.pieces, used:data.totalChars, max:max.totalChars,
        })))
    }

    function NoteEditor({ draft, change, save, back, t, button, blocked }) {
      const tr = key => t('studio.' + key)
      const field = (key, label, hint, max) => h('label', { className:'lx-studio-field' }, tr(label),
        h(key === 'text' ? 'textarea' : 'input', { value:draft[key], maxLength:max, autoComplete:'off', spellCheck:false,
          disabled:blocked, placeholder:tr(hint), rows:key === 'text' ? 8 : undefined,
          'data-lianxi-studio-field':key, onChange:e => change({ ...draft, [key]:e.target.value }) }))
      return h('div', { className:'lx-studio-body' },
        h('h4', null, tr('edit')),
        h(NoteMeta, { note:draft.base, t }),
        h('div', { className:'lx-studio-inline' },
          field('book','book','bookHint',32), field('title','name','titleHint',80)),
        field('text','text','bodyHint',20000),
        h('div', { className:'lx-studio-meta' }, t('status.notebook.chars', {n:draft.text.length})),
        h('div', { className:'lx-studio-actions' },
          button('save',save,{tone:'primary', disabled:!draft.text.trim()}), button('cancel',back)))
    }

    function ArtistHeading({ t, title, subtitle, item }) {
      return h('div', {className:'lx-artist-heading'},
        h(LianxiAvatar,{size:40,src:customAvatarFrom(statusHub.latest())}),
        h('div',null,h('h4',{dir:'auto'},title),
          item ? h('div', {className:'lx-studio-meta'},
            h('span',null,subtitle), item.medium && h('b',null,t('studio.' + item.medium)),
            h('time',null,studioDate(item.at,t))) : h('p',{className:'lx-sub'},subtitle)))
    }

    function DrawingDesk({ t, meta, job, busy, button, draft, review, cancel, check, inspect, refresh }) {
      const tr = key => t('studio.' + key)
      const running = job?.state === 'running'
      const elsewhere = draft && job && job.draftId !== draft.id
      const issue = imageIssue(t,job?.issue)
      const status = job?.state === 'failed' && !issue ? studioError(job.reason || 'failed') : job?.state
      const fallback = ['failed','unknown'].includes(job?.state) && /^p[1-9]\d{0,15}$/u.test(job.fallbackPaintingId)
      const ready = meta?.ready === true && meta.enabled === true && meta.configToken && meta.target && meta.model && meta.protocol
      const long = draft && draft.text.length > (meta.protocol === 'dashscope' ? 800 : 4000)
      const canDraw = ready && !long && !running && draft && (elsewhere || job?.state!=='succeeded') &&
        ['pending','failed','cancelled','unknown'].includes(draft.state)
      const row = (key,value) => value && h('div',null,h('dt',null,tr(key)),h('dd',{dir:'auto'},value))
      return h('div', { className:'lx-studio-body' },
        draft ? h('article',{className:'lx-studio-body','data-lianxi-studio-draft':draft.id},
          h(ArtistHeading,{ t,item:draft,title:draft.title,subtitle:tr('authorIdea') }),
          h('p',{className:'lx-studio-paper lx-artist-text',dir:'auto'},draft.text),
          h('dl',{className:'lx-art-spec'},
            row('size',sizeText(draft.size,t)), row('serviceAddress',meta.target), row('drawingModel',meta.model)),
          !ready && h('p',{className:'lx-sub lx-studio-alert'},tr(meta.enabled ? 'not-configured' : 'disabled')),
          elsewhere && running && h('p',{className:'lx-sub',role:'status'},tr('busy')),
          long && h('p',{className:'lx-sub lx-studio-alert'},tr('tooLong')),
          canDraw && h('p',{className:'lx-sub'},tr('approvalInfo')),
          draft.state !== 'succeeded' && h('div',{className:'lx-studio-actions'},
            button('review',review,{tone:'primary',disabled:!canDraw}),
            button('refresh',refresh)))
          : h(ArtistHeading,{t,title:tr('drawTitle'),subtitle:tr('drawIntro')}),
        job && !elsewhere && busy !== 'paint.start' && h('div', { className:'lx-studio-body', 'data-lianxi-studio-job':job.state },
          h('div', { className:'lx-studio-meta' }, tr('latest'), !job.draftId && h('b',null,tr('directJob'))),
          h('p', { className:'lx-studio-feedback', role:['failed','unknown'].includes(job.state) ? 'alert' : 'status' },
            job.state === 'unknown' && !issue && ['timeout','image-unavailable'].includes(job.reason) && tr(job.reason) + ' ',
            tr(running ? 'waiting' : status)),
          issue && h('p',{className:'lx-sub lx-studio-alert','data-lianxi-image-issue':job.issue},issue),
          job.state === 'succeeded' && job.reason && h('p', { className:'lx-sub lx-studio-alert' },
            tr(job.reason === 'storage' ? 'ephemeral' : studioError(job.reason))),
          fallback && h('p',{className:'lx-sub',role:'status'},tr('fallbackArt')),
          h('div', { className:'lx-studio-actions' },
            running && button('cancelJob',cancel),
            (job.state === 'unknown' || (!meta && running)) && button('check',check,{disabled:!!busy}),
            (fallback || job.state === 'succeeded' && job.paintingId) &&
              button('inspect',()=>inspect(fallback ? job.fallbackPaintingId : job.paintingId),{tone:'primary'}))))
    }

    function Studio({ t, snapshot, visible, studioDirty, launchPreview, dismissPreview }) {
      const tr = key => t('studio.' + key)
      const [view,setView] = useState({})
      const [draft,setDraft] = useState(null)
      const [job,setJob] = useState(null)
      const [confirm,setConfirm] = useState(null)
      const [denied,setDenied] = useState(false)
      const surface = useRef(null)
      const seenTotal = useRef(null)
      const request = useRef(null)
      const decision = useRef(null)
      const { tab, item, data, filter, busy } = view
      const unsaved = draft && noteFields.some(key => draft[key] !== draft.base[key])
      const allowed = snapshot.studio === true && !window.__LIANXI_PREVIEW__
      const blocked = !!busy && busy !== 'paint.status'
      const legacy = tab === 'materials'
      const gallery = tab === 'gallery'
      const notes = tab === 'notes'
      const draw = tab === 'draw'
      const enabled = snapshot.config?.engineEnabled !== false && snapshot.config?.imageEnabled !== false
      const quoteEpoch = statusHub.quoteEpoch()
      const stale = draw && item && view.quoteEpoch !== quoteEpoch
      const approval = confirm?.accept === 'checked'
      const canApprove = () => enabled && view.quoteEpoch === statusHub.quoteEpoch() && data?.ready && data.configToken
      const total = draw ? snapshot.paintings?.drafts : gallery ? snapshot.paintings?.count : notes ? snapshot.notebook?.count : null
      const drawing = draw && snapshot.paintings?.drawing === true
      const finished = draw ? snapshot.paintings?.count : null
      const currentView = useRef(null)
      useEffect(()=>{
        if (visible && allowed && !denied && draw) currentView.current=view
        return ()=>{currentView.current=null}
      },[visible,allowed,denied,draw,view])
      const essayBlock = !snapshot.config?.engineEnabled || !snapshot.config.creativeNotesEnabled ? 'essayDisabled'
        : snapshot.clock?.asleep || snapshot.config.workModeEnabled ? 'essayRest'
        : !snapshot.model?.connected ? 'essayModel' : null
      // 仅切换当前工作区的显示。不延迟授权、删除或权限收回，也不截取宿主的其他页面。
      function present(change) {
        const node = surface.current
        if (!node?.startViewTransition || !window.matchMedia('(prefers-reduced-motion:no-preference)').matches) return change()
        node.startViewTransition(() => { if (node === surface.current) change() })
      }
      const patch = values => setView(old => ({ ...old, ...values }))
      const actions = (...children) => h('div', { className:'lx-studio-actions' }, ...children)
      const button = (key,onClick,opts = {}) => h('button', {
        className:'lx-studio-btn', type:'button', 'data-lianxi-studio-action':key, 'data-tone':opts.tone,
        'aria-pressed':opts.pressed, disabled:blocked || !!opts.disabled, onClick,
      }, tr(key))

      // 异步操作只属于发起时的这一页。切页、失去权限和卸载均丢弃晚到的结果。
      function stop() {
        currentView.current = null
        request.current?.controller.abort()
        request.current = null
        decision.current = null
      }
      function dismiss() {
        decision.current = null
        setConfirm(null)
      }
      function close(clear) {
        stop()
        setConfirm(null)
        setView({})
        if (clear || !unsaved) setDraft(null)
        if (clear) setJob(null)
      }
      useEffect(() => stop, [])
      useEffect(() => {
        if (!allowed || !visible) close(!allowed)
        if (!allowed) setDenied(false)
      }, [visible,allowed])
      useEffect(() => {
        if (!allowed || !unsaved) return
        if (studioDirty) studioDirty.current = true
        const warn = event => { event.preventDefault(); event.returnValue = '' }
        window.addEventListener?.('beforeunload',warn)
        return () => {
          if (studioDirty) studioDirty.current = false
          window.removeEventListener?.('beforeunload',warn)
        }
      }, [allowed,unsaved,studioDirty])

      function ask(title,body,accept,execute) {
        const intent = { title:tr(title), body, accept, execute }
        decision.current = intent
        setConfirm(intent)
      }
      async function run(action, fields, then, failed) {
        if (request.current?.action === 'paint.status' && action !== 'paint.status') stop()
        if (!allowed || !visible || denied || request.current) return
        const operation = { action, controller:new AbortController() }
        request.current = operation
        patch({ busy:action, error:null, notice:null })
        const timeout = setTimeout(() => operation.controller.abort(),
          action === 'notes.compose' ? snapshot.config.modelTimeoutMs + 5000 : 20000)
        const result = action === 'preview' ? await studioPreview(operation.controller.signal)
          : await studioCall(action,fields,operation.controller.signal)
        clearTimeout(timeout)
        if (operation !== request.current) return
        request.current = null
        patch({ busy:null })
        if (result.reason === 'forbidden') {
          close(true)
          setDenied(true)
        } else if (result.ok) then(result)
        else if (failed) failed(result.reason)
        else patch({ error:studioError(result.reason) })
      }
      function preview() {
        if (unsaved) return switchTab('notes')
        stop()
        setView({preview:true})
        run('preview',{},pair=>patch({pair}))
      }
      useEffect(()=>{
        if (!launchPreview) return
        if (!visible || !allowed || denied) return
        surface.current?.scrollIntoView?.({block:'start'})
        preview()
      },[launchPreview])
      function rememberJob(result) {
        setJob(last => {
          const known = [result.active,result.latest]
          if (last?.state !== 'running' && last?.state !== 'unknown') return known.find(Boolean) || null
          // 列表可能暂时没有回执，或最新一张来自另一个页面。保留本页自己的查询编号。
          const updated = known.find(row => row?.requestId === last.requestId)
          if (updated) return {...last,...updated}
          if (result.active) return result.active
          if (result.draft && result.draft.id !== last.draftId && result.latest) return result.latest
          return { ...last, state:'unknown' }
        })
      }
      function browse(next, query = {}, feedback = {}) {
        stop()
        setConfirm(null)
        const selection={page:1,...query}
        setView({ tab:next, filter:selection })
        run(studioCollections[next] + '.list', selection, result => {
          if (!Array.isArray(result.items)) return patch({ error:'error' })
          if (next === 'draw') rememberJob(result)
          // 旧宿主可能仍把导入图混在画册里。不能靠标题、编号或提示词推断作者。
          const items = next === 'gallery' ? result.items.filter(artistWork)
            : next === 'materials' ? result.items.filter(oldMaterial) : result.items
          const filter=Number.isSafeInteger(result.page) ? {...selection,page:result.page} : selection
          patch({data:{...result,items},filter,...feedback})
        })
      }
      // 只刷新正在查看的目录。阅读、审批和编辑均不被推送打断。
      useEffect(() => {
        if (!allowed || !visible || !Number.isSafeInteger(total) || item || !data) {
          seenTotal.current = null
          return
        }
        if (busy || confirm || view.editing) return
        const last = seenTotal.current
        seenTotal.current = {total,drawing,finished}
        if (last && (last.total!==total || last.drawing!==drawing || last.finished!==finished)) browse(tab,filter)
      }, [total,drawing,finished,tab,visible,allowed,item,data,busy,confirm,view.editing])

      function switchTab(next) {
        if (tab === next) return
        if (next === 'notes' && unsaved) {
          stop()
          setConfirm(null)
          setView({ tab:'notes', editing:true, filter:{} })
        } else browse(next)
      }
      function open(id, next = tab, feedback) {
        run(studioCollections[next] + '.get', { id }, result => {
          const detail = next === 'notes' ? result.note : next === 'draw' ? result.draft : result.painting
          if (!detail || detail.id !== id) return patch({error:'error'})
          if (next === 'gallery' && (!artistWork(detail) || !detail.description)) return patch({error:'not-artist'})
          if (next === 'materials' && !oldMaterial(detail)) return patch({error:'not-found'})
          if (next === 'draw') {
            if (!artistDraft(detail) || !detail.title || !detail.text || !Number.isSafeInteger(detail.version) ||
                detail.version < 1 || !Object.hasOwn(paperSizes,detail.size)) {
              return patch({error:'not-artist'})
            }
            rememberJob(result)
          }
          setView({ tab:next, item:detail, data:next === 'draw' ? result : null, quoteEpoch,
            filter:next === tab ? filter : {}, error:feedback })
        })
      }
      useEffect(() => {
        if (!stale || !allowed || !visible || denied) return
        if (approval) dismiss()
        // 只替换过期的读请求。已提交的任务仍凭原编号查询和取消。
        if (request.current?.action === 'drafts.get') stop()
        if (request.current || job?.state === 'running' || item.state === 'succeeded') return
        patch({quoteEpoch,data:{enabled,ready:false}})
        open(item.id,'draw','config-changed')
      }, [stale,quoteEpoch,visible,allowed,denied,busy,job?.state])
      function compose() {
        if (essayBlock) return
        const id = requestId()
        ask('composeTitle',tr('composeBody'),'composeYes',() => {
          run('notes.compose',{requestId:id,confirmed:true},result=>{
            if (!/^n[1-9]\d*$/u.test(result.id)) return patch({error:'essayUnknown'})
            open(result.id,'notes')
          },reason=>{
            const errors = { disabled:'essayDisabled',busy:'essayBusy','not-connected':'essayModel',budget:'essayBudget',
              failed:'essayFailed',bad_response:'essayFailed',cancelled:'essayFailed',capacity:'capacity',storage:'storage' }
            patch({error:errors[reason] || 'essayUnknown'})
          })
        })
      }
      // 以前由所有者写的手记可以继续编辑，不能替她写新页或改写她的署名。
      function edit(base) {
        if (base.kind === 'draft' || base.source === 'lianxi') return
        setDraft({ base,book:base.book,title:base.title,text:base.text })
        patch({ editing:true, notice:null, error:null })
      }
      function cancelEdit() {
        const done = () => {
          setDraft(null)
          patch({ editing:false, item:draft.base, error:null })
        }
        if (unsaved) ask('discardTitle',tr('discardText'),'discard',done)
        else done()
      }
      function saveNote() {
        const { base, text } = draft
        if (!text.trim()) return
        const fields = Object.fromEntries(noteFields.filter(key => draft[key] !== base[key]).map(key => [key,draft[key]]))
        if (Object.keys(fields).length === 0) return cancelEdit()
        run('notes.update',{ id:base.id, expectedVersion:base.version, patch:fields },result=>{
          if (result.note?.id !== base.id) return patch({ error:'error' })
          setView({ tab:'notes', item:result.note, filter, notice:'saved' })
          setDraft(null)
        })
      }
      function mark(key) {
        const target = { id:item.id, expectedVersion:item.version }
        const flag = { [key]:!item[key] }
        run(gallery ? 'paintings.favorite' : 'notes.update', gallery ? { ...target, ...flag } : { ...target, patch:flag },
          result => {
            const updated = gallery ? result.painting : result.note
            if (updated?.id !== item.id || (gallery && (!artistWork(updated) || !updated.description))) return patch({error:'error'})
            patch({item:updated})
          })
      }
      function remove() {
        const name = item.title || (legacy && item.prompt) || tr('untitled')
        ask(gallery ? 'deleteArt' : legacy ? 'deleteFile' : 'deleteNote',t('studio.removeBody',{name:name.slice(0,80)}),'remove', () => {
          run(studioCollections[tab] + '.remove',{ id:item.id, expectedVersion:item.version }, () => {
            if (gallery && (job?.paintingId === item.id || job?.fallbackPaintingId === item.id)) setJob(null)
            browse(tab,filter,{notice:'removed'})
          })
        })
      }

      function exportNote() {
        ask('exportTitle',tr('exportBody'),'export',()=>{
          try {
            const output=[item.title,item.book,'',item.text].join('\n')
            const url=URL.createObjectURL(new Blob(['\ufeff',output],{type:'text/plain;charset=utf-8'}))
            const link=document.createElement('a')
            link.href=url
            link.download='lianxi-'+item.id+'.txt'
            link.click()
            setTimeout(()=>URL.revokeObjectURL(url),30000)
          } catch { patch({error:'error',notice:null}) }
        })
      }
      function track(action, payload) {
        const id = payload.requestId
        const draftId = payload.draftId ?? job?.draftId
        const record = receipt => {
          const current = { ...receipt, draftId:receipt.draftId ?? draftId }
          setJob(current)
          if (item && item.id === current.draftId) patch({item:{...item,state:current.state}})
        }
        const unknown = () => record({requestId:id,state:'unknown'})
        // 服务端可能在回执到达前就已经受理。留编号用于查询，绝不自动重复提交。
        if (action === 'paint.start') setJob({requestId:id,draftId,state:'unknown'})
        run(action,payload,result => {
          if (result.job?.requestId !== id || (draftId ?? null)!==(result.job.draftId ?? null) ||
              (result.job.state==='succeeded' && !/^p[1-9]\d{0,15}$/u.test(result.job.paintingId))
              || !['running','succeeded','failed','cancelled','unknown'].includes(result.job.state)) {
            return unknown()
          }
          record(result.job)
          // 回执编号也是授权令牌的一部分。只有收到本稿的终态回执后才刷新报价，不重发绘制。
          if (item && result.job.draftId === item.id && ['failed','cancelled','unknown'].includes(result.job.state)) {
            patch({data:{...data,ready:false,configToken:null}})
            open(item.id,'draw')
          }
        }, reason => {
          if (action !== 'paint.start' || ['network','unknown','error','timeout','storage'].includes(reason)) return unknown()
          setJob(job)
          if (reason === 'config-changed' || reason === 'draft-changed') {
            // 旧批准已消费。即使刷新详情失败，也不能用旧令牌再发起绘制。
            patch({data:{ ...data, ready:false, configToken:null }})
            return open(item.id,'draw',reason)
          }
          if (['busy','already-drawn','not-artist','not-found','conflict'].includes(reason)) {
            return browse('draw',filter,{error:reason})
          }
          patch({error:studioError(reason)})
        })
      }
      // 仅在画室可见时查询。重新打开或重试查询都不会触发绘制。
      useEffect(() => {
        if (!visible || !allowed || !draw || !data || busy || confirm || job?.state !== 'running') return
        const timer = setTimeout(() => track('paint.status',{requestId:job.requestId}),1800)
        return () => clearTimeout(timer)
      }, [visible,allowed,draw,data,busy,confirm,job])

      function review() {
        const ready=()=>currentView.current===view && !decision.current && !request.current &&
          !busy && draw && artistDraft(item) && canApprove() && job?.state!=='running' &&
          !(job?.draftId===item.id && job.state==='succeeded')
        if (!ready()) return
        // 「立即绘制」只消费当前详情页的一次点击。稿件与凭据始终由引擎核验。
        const submit=()=>{
          if (!ready()) return
          currentView.current=null
          track('paint.start',{draftId:item.id,expectedVersion:item.version,requestId:requestId(),
            confirmed:true,configToken:data.configToken})
        }
        const uncertain=state=>state==='unknown' || state==='cancelled'
        const checkBill=receipt=>receipt?.draftId===item.id && (uncertain(receipt.state) ||
          (receipt.state==='failed' && (receipt.issue==='storage' || receipt.reason==='storage')))
        if (!uncertain(item.state) && !checkBill(job) && !checkBill(data.latest)) return submit()
        const details = [tr('retryRisk'),item.title,t('studio.fee',{target:data.target}),
          tr('drawingModel') + ' · ' + data.model + ' (' + data.protocol + ')',
          sizeText(item.size,t),'',item.text].join('\n')
        ask('retryTitle',details,'checked',submit)
      }
      function cancelJob() {
        if (busy === 'paint.status') { stop(); patch({busy:null}) }
        ask('cancelTitle',tr('disclaimer'),'cancelJob',() => track('paint.cancel',{requestId:job.requestId}))
      }

      if (!allowed || !visible) return null
      const counts = snapshot.paintings
      const nav = [
        ['notes','book',snapshot.notebook?.count],
        ['draw','feather',counts?.drafts],
        ['gallery','gallery',Number.isSafeInteger(counts?.legacy) ? counts.count : null],
      ]
      const back = () => browse(tab,filter)
      const foreground = blocked && busy!=='preview' && !busy.endsWith('.list') && !busy.endsWith('.get')
      const file = item && (legacy || gallery) ? imagePath(item,legacy) : null
      const readOnlyDraft = item?.kind === 'draft'
      const management = item && !draw && actionRow(tr('manage'),[
        !legacy && button(item.favorite ? 'unstar' : 'star',() => mark('favorite'),{pressed:!!item.favorite}),
        file && h('a',{className:'lx-studio-link',href:file+'&download=1',download:true,
          'data-lianxi-studio-action':'download',referrerPolicy:'no-referrer'},tr('download')),
        notes && !readOnlyDraft && button('export',exportNote),
      ],[
        notes && !readOnlyDraft && item.source!=='lianxi' && button('edit',() => edit(item),{tone:'primary'}),
        notes && button(item.pinned ? 'unpin' : 'pin',() => mark('pinned'),{pressed:!!item.pinned}),
        button('remove',remove,{tone:'danger'}),
      ])
      return h('section', { ref:surface, className:'lx-section lx-studio', 'data-lianxi-studio':tab || 'closed' },
        h('h3', { className:'lx-section-title' }, h(Glyph, { name:'feather' }), tr('title'),
          (tab || view.preview || launchPreview) && h('button', { type:'button', className:'lx-icon-button', 'aria-label':tr('close'),
            'data-lianxi-studio-action':'close', onClick:() => {
              if (launchPreview) { close(false); dismissPreview() }
              else present(() => close(false))
            } },h(Glyph,{name:'close'}))),
        denied ? h('p', { className:'lx-sub' }, tr('forbidden'))
          : h('div', { className:'lx-studio-nav', role:'group', 'aria-label':tr('title') },
            nav.map(([key,icon,n]) => h('button', {
              type:'button', key, 'data-lianxi-studio-tab':key, 'aria-pressed':tab === key,
              disabled:foreground, onClick:() => present(() => switchTab(key)),
            },h(Glyph,{name:icon,size:21}),h('span',null,tr(key),n != null && h('small',null,n))))),
        !denied && (counts?.legacy > 0 || legacy) && h('button',{
          className:'lx-studio-legacy',type:'button','data-lianxi-studio-tab':'materials',
          'aria-pressed':legacy,disabled:foreground,onClick:()=>present(()=>switchTab('materials')),
        }, h(Glyph,{name:'time',size:16}),tr('materials'),h('small',null,counts.legacy),h(Glyph,{name:'chevron',size:15})),
        !tab && !unsaved && !denied && !view.preview && h('div', {className:'lx-studio-actions'},
          button('preview',()=>present(preview)), h('span',{className:'lx-sub'},tr('private'))),
        !denied && view.pair && h(StudioPreview,{t,pair:view.pair,open,browse,blocked}),
        !denied && view.preview && !blocked && button('refresh',preview),
        unsaved && h('p',{className:'lx-sub lx-studio-alert','data-lianxi-studio-dirty':true},tr('unsaved')),
        view.notice && h('p', {className:'lx-studio-feedback',role:'status'},tr(view.notice)),
        view.error && h('p', {className:'lx-studio-feedback',role:'alert'},tr(view.error)),
        blocked && h('p', { className:'lx-sub', role:'status' }, tr(busy === 'notes.compose' ? 'composing' : busy === 'paint.start' ? 'working' : foreground ? 'saving' : 'loading')),
        item && !view.editing && h('button',{type:'button',className:'lx-studio-back',disabled:foreground,
          'data-lianxi-studio-action':'back',onClick:()=>present(back)},h(Glyph,{name:'left',size:17}),tr('back')),
        draw && h(DrawingDesk,{
          t, meta:stale || !enabled ? {enabled,ready:false} : data, draft:item, job, busy, button, review, cancel:cancelJob,
          refresh:() => open(item.id),
          check:() => track('paint.status',{requestId:job.requestId}),
          inspect:id => open(id,'gallery'),
        }),
        gallery && !item && h(ArtistHeading,{t,title:tr('galleryTitle'),subtitle:tr('galleryIntro')}),
        notes && !item && !view.editing && (data?.total>0
          ? essayBlock && h('p',{className:'lx-studio-brief'},tr(essayBlock))
          : h(ArtistHeading,{t,title:tr('essayTitle'),subtitle:tr(essayBlock || 'essayIntro')})),
        legacy && h('p',{className:'lx-sub'},tr('materialsInfo')),
        tab && !item && !view.editing && (notes || !data || (!data.total && !filter.q)) && actions(
          notes && button('compose',compose,{tone:'primary',disabled:!!essayBlock}),
          button('refresh',back)),
        !item && !view.editing && data && h(StudioCatalog,{key:tab,view,t,button,reload:next => {
          surface.current?.scrollIntoView?.({block:'start'})
          browse(tab,next)
        },open,refresh:back}),
        notes && draft && view.editing && h(NoteEditor,{ draft, change:next => {
          dismiss()
          setDraft(next)
          patch({ error:null })
        }, save:saveNote, back:cancelEdit, t, button, blocked }),
        notes && item && !view.editing && h('article', { className:'lx-studio-body', 'data-lianxi-studio-note':item.id },
          h(NoteTitle, {note:item,t,detail:true}), h(NoteMeta, {note:item,t}),
          readOnlyDraft && h('p',{className:'lx-sub'},tr(artistDraft(item) ? 'draftInfo' : 'oldDraftInfo')),
          !readOnlyDraft && item.source==='lianxi' && h('p',{className:'lx-sub'},tr('essayOriginal')),
          h('p',{className:'lx-studio-paper',dir:'auto'},item.text),management),
        (gallery || legacy) && item && h('article', {
          className:'lx-studio-body',
          [legacy ? 'data-lianxi-studio-material' : 'data-lianxi-studio-art']:item.id,
        },
          legacy ? h('div',{className:'lx-studio-meta'},h('b',null,tr(item.imported ? 'oldImport' : 'oldDrawing')),
            h('time',null,studioDate(item.at,t)))
            : h(ArtistHeading,{t,item,title:item.title,subtitle:tr('byline')}),
          h(StudioImage,{key:item.id,item,t,full:true,legacy,onZoom:() => patch({zoom:true})}),
          item.local && item.persisted === false && h('p',{className:'lx-sub lx-studio-alert'},tr('ephemeral')),
          management,
          (!legacy || item.prompt) && h('div',{className:'lx-studio-body'},
            h('h5',null,tr(legacy ? 'oldRecord' : 'inspiration')),
            h('p',{className:'lx-studio-paper',dir:'auto'},legacy ? item.prompt : item.description)),
          view.zoom && h(StudioZoom,{item,t,legacy,close:() => patch({zoom:false})})),
        confirm && (!approval || canApprove()) && h(ConfirmDialog,{
          key:confirm.accept,title:confirm.title,body:confirm.body,confirmLabel:tr(confirm.accept),cancelLabel:tr('cancel'),
          onCancel:dismiss,onConfirm:() => {
            // 同一确认只消费一次，切换项目或关闭后旧回调失效。
            if (decision.current !== confirm || (approval && !canApprove())) return
            dismiss()
            confirm.execute()
          },
        }))
    }

    function StatusBody({ t, studioDirty, destination }) {
      const [frame, setFrame] = useState(null)
      const snapshot = frame?.snapshot ?? null
      const [error, setError] = useState(null)
      const [subTab, setSubTab] = useState('vitals')
      const [quick,setQuick] = useState(null)
      const [gallery,setGallery] = useState(null)
      useEffect(()=>{if(destination==='studio') setQuick('studio')},[destination])

      useEffect(() => statusHub.subscribe(
        (status) => {
          setFrame(previous => status ? { snapshot: status, portrait: portraitMood(status, previous?.portrait) } : null)
          if (status?.studio!==true) setQuick(null)
          else if (!status.memoryTiers) setQuick(current=>current==='profiles'?null:current)
          setError(null)
        },
        (message) => { setError(message);setQuick(null) },
      ), [])

      if (snapshot === null) {
        return h('div', { className: 'lx-page', 'data-lianxi-status': 'loading' },
          h(PageHead, { t, part: 'status', conn: error === null ? 'loading' : 'offline' }),
          h('p', { className: 'lx-notice' },
            error === null ? t('status.loading') : t('status.unavailable')),
          error !== null && h('p', { className: 'lx-notice-detail' }, error === 'forbidden' ? t('settings.accessLost') : error),
        )
      }

      const emotion = snapshot.emotion || {}
      const clock = snapshot.clock || {}
      const sleeping = snapshot.sleeping || null
      const loop = snapshot.loop || {}
      const experience = snapshot.experience || {}
      const neuro = snapshot.neurochem || {}
      const voice = snapshot.voice || {}
      const model = snapshot.model || {}
      const brain = snapshot.tunnel || {}
      const psyche = snapshot.psyche || {}
      const me = snapshot.self || {}
      const { theme: moodTheme } = frame.portrait
      // 只隐藏会显示为 0.00 的条目，表情继续读取原始精度。
      const active = frame.portrait.active.filter(item => item.value >= .005)
      const activity = currentActivity(snapshot, !!error)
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
      const boredom = typeof loop.boredom === 'number' ? { bored: loop.boredom } : loop.boredom
      const hasRecentExperience = Number.isSafeInteger(experience.revision) && experience.revision > 0
      const experienceAt = Number.isFinite(experience.at) ? new Date(experience.at) : null
      const hasExperienceTime = experienceAt !== null && Number.isFinite(experienceAt.getTime())
      const notebook = snapshot.notebook || null
      const paintings = snapshot.paintings || null
      const tools = snapshot.tools || null
      const imageState = imageToolState(snapshot.config,tools?.image)
      const localTool = snapshot.config?.engineEnabled!==false && snapshot.config?.localDrawingEnabled
      const localMissing = localTool && tools?.image?.localRegistered===false
      const lastImageIssue = snapshot.studio===true && imageIssue(t,tools?.image?.lastIssue)
      const embed = snapshot.embed || null
      const studio = snapshot.studio === true && !window.__LIANXI_PREVIEW__
      const audit = studio && snapshot.opsHealth?.audit
      const retention = snapshot.retention || null
      const recallState = snapshot.recall || null

      const STATUS_TABS = [
        { id: 'vitals', label: t('tab.status.vitals') },
        { id: 'brain', label: t('tab.status.brain') },
        { id: 'self', label: t('tab.status.self') },
        { id: 'vault', label: t('tab.status.vault') },
      ]

      return h('div', { className: 'lx-page', 'data-lianxi-status': 'ready', 'data-lianxi-mood': moodTheme },
        h(PageHead, { t, part: 'status', conn: error ? 'offline' : 'online' }),
        error && h('p', { className: 'lx-quiet-fail', role: 'status' }, t('overview.offline')),
        audit?.ok === false && h('p', { className: 'lx-notice', role: 'alert', 'data-lianxi-notice': 'error', 'data-lianxi-audit-warning': true },
          t('status.audit.warning', { record: Number.isSafeInteger(audit.firstBadId) ? t('status.audit.record', { id:audit.firstBadId }) : '' })),
        h('div', { className: 'lx-dashboard' },
          h('div', { className: 'lx-story' },
            h(FacePanel, { status: snapshot, portrait: frame.portrait, activity, t, gallery, setGallery }),
            studio && !error && !quick && subTab!=='vault' && h('div',{className:'lx-creation-launches'},
              h('button',{className:'lx-creation-launch',type:'button','data-lianxi-creation-launch':true,
                onClick:()=>setQuick('studio')},h(Glyph,{name:'gallery',size:17}),t('studio.launch'),h('span',null,t('studio.peek'))),
              snapshot.memoryTiers && h('button',{className:'lx-creation-launch',type:'button','data-lianxi-profile-launch':true,
                onClick:()=>setQuick('profiles')},h(Glyph,{name:'book',size:17}),t('profiles.title'),h(Glyph,{name:'chevron',size:15}))),
            hasRecentExperience && h('section', { className: 'lx-experience-summary', 'data-lianxi-experience-summary': true },
              h(Blossom),
              h('div', { className: 'lx-experience-title-row' },
                h('p', { className: 'lx-experience-summary-title' }, h(Glyph, { name: 'feather' }), t('status.experience.title')),
                hasExperienceTime && h('time', {
                  className: 'lx-experience-summary-time', dateTime: experienceAt.toISOString(),
                  'data-lianxi-experience-time': true,
                }, experienceAt.toLocaleString(t('status.experience.locale'), {
                  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
                }))),
              h('p', { className: 'lx-experience-summary-reason', 'data-lianxi-experience-reason': true },
                typeof experience.reason === 'string' && experience.reason ? experience.reason : t('status.experience.privateReason')),
              h('p', { className: 'lx-experience-summary-expression', 'data-lianxi-experience-expression': true },
                typeof experience.expression === 'string' && experience.expression ? experience.expression : t('status.experience.privateExpression'))),
            h(TopBar, { status: snapshot, t })),
          h('div', { className: 'lx-detail' },
            h(DeckTabs, { tabs: STATUS_TABS, active: subTab, onSelect:id=>{setQuick(null);setSubTab(id)} }),
            h(Studio,{t,snapshot,visible:(quick==='studio' || subTab==='vault') && !error,studioDirty,
              launchPreview:quick==='studio',dismissPreview:()=>setQuick(null)}),
            h(ProfileBook,{t,active:(quick==='profiles' || subTab==='vault') && !!snapshot.memoryTiers && !error && window.__LIANXI_PREVIEW__!==true,
              launch:quick==='profiles',dismiss:()=>setQuick(null),openGallery:ownerPortraits(snapshot) && setGallery}),
            // ─── 子界面 01：体征·心情（四圆环仪表 + 情绪刻度 + 身体时钟 + 内循环） ───
            h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'vitals', hidden: subTab !== 'vitals' },
              h(VitalRings, { clock, emotion, t }),

              // 情绪条 + 心境 / 混合 / 压着 / 反刍
              h('section', { className: 'lx-section', 'data-lianxi-emotions': true },
                h('h3', { className: 'lx-section-title' }, h(Glyph, { name: 'heart' }), t('status.emotion.title')),
                active.length === 0
                  ? h('p', { className: 'lx-notice' }, t('status.emotion.none'))
                  : h('ul', { className: 'lx-bars' }, active.map((item) => h('li', {
                    className: 'lx-bar-row',
                    key: item.dim,
                    style: { '--lx-dim': dimensionColor(item.dim) },
                  },
                    h('span', { className: 'lx-bar-label' }, item.dim),
                    h('span', { className: 'lx-bar-track' }, h('span', {
                      className: 'lx-bar-fill',
                      'data-tone': item.meta.tone,
                      style: {
                        width: Math.min(100, item.value * 100) + '%',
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
                h('h3', { className: 'lx-section-title' }, h(Glyph, { name: 'time' }), t('status.clock.title')),
                h('div', { className: 'lx-stat-line' },
                  h('span', { className: 'lx-stat-value' }, formatHour(hour)),
                  h('span', { className: 'lx-stat-label' }, t('status.clock.phase.' + phase)),
                  h('span', {
                    className: 'lx-badge',
                    'data-lianxi-sleep-state': asleep ? 'asleep' : 'awake',
                    'data-tone': asleep ? 'idle' : 'ok',
                  }, t('presence.' + activity)),
                  !asleep && clock.tired === true && h('span', {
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
                asleep && Number.isFinite(sleeping?.sinceMs) && sleeping.sinceMs > 0 && h('div', { className: 'lx-stat-line', 'data-lianxi-slept-for': true },
                  h('span', { className: 'lx-stat-label' }, t('status.clock.sleptFor')),
                  h('span', { className: 'lx-stat-value' }, formatDuration(Math.max(0, (Date.now() - sleeping.sinceMs) / 1000))),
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
                h('h3', { className: 'lx-section-title' }, h(Glyph, { name: 'spark' }), t('status.loop.title')),
                h('div', { className: 'lx-stat-line' },
                  h('span', {
                    className: 'lx-badge',
                    'data-lianxi-loop-state': asleep ? 'asleep' : resting ? 'resting' : 'awake',
                    'data-tone': asleep || resting ? 'idle' : 'ok',
                  }, asleep ? t('presence.asleep') : resting ? t('status.loop.resting') : t('status.loop.awake')),
                  h('span', { className: 'lx-stat-label' }, t('status.experience.revision')),
                  h('span', { className: 'lx-stat-value', 'data-lianxi-experience-revision': true },
                    Number.isInteger(experience.revision) && experience.revision >= 0 ? String(experience.revision) : '0'),
                ),
                h(Meter, { label: t('status.loop.urge'), value: loop.urge || 0, token: 'brand' }),
                typeof boredom?.bored === 'number' && Number.isFinite(boredom.bored)
                  && h('div', { 'data-lianxi-boredom': boredom.bored },
                    h(Meter, { label: t('status.loop.boredom'), value: boredom.bored, token: 'muted' })),
                resting && loop.nextWake > 0 && h('div', { className: 'lx-stat-line' },
                  h('span', { className: 'lx-stat-label' }, t('status.loop.nextWake')),
                  h('span', { className: 'lx-stat-value' },
                    formatDuration((loop.nextWake - Date.now()) / 1000)),
                ),
                h('div', { 'data-lianxi-desires': true },
                  h('p', { className: 'lx-sub' }, t('status.loop.desires')),
                  desires.length === 0
                    ? h('p', { className: 'lx-notice' }, t('status.loop.desiresNone'))
                    : h('ul', { className: 'lx-list' }, desires.map((d, index) => h(Item, {
                      key: index,
                      text: t('status.loop.desireGeneric'),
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
                  h('ul', { className: 'lx-list' }, hot.slice(0, 5).map((n, index) => h(Item, {
                    key: index,
                    text: n.text || t('status.regions.hotGeneric'),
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

              // 语义嵌入（本地 1024 维 + 云端双通道并存）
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
                  : embed.mode === 'cloud'
                    ? t('status.embed.cloudHint')
                    : embed.ready
                      ? t('status.embed.readyHint')
                      : t('status.embed.coldHint')),
                h('div', { className: 'lx-stat-line', 'data-lianxi-embed-mode': true },
                  h('span', { className: 'lx-stat-label' }, t('status.embed.mode')),
                  h('span', { className: 'lx-stat-value' }, t('status.embed.mode.' + (embed.mode || 'local')))),
                embed.dim != null && h('div', { className: 'lx-stat-line', 'data-lianxi-embed-dim': true },
                  h('span', { className: 'lx-stat-label' }, t('status.embed.dim')),
                  h('span', { className: 'lx-stat-value' }, String(embed.dim))),
                h('div', { className: 'lx-stat-line', 'data-lianxi-embed-floor': true },
                  h('span', { className: 'lx-stat-label' }, t('status.embed.floor')),
                  h('span', { className: 'lx-stat-value' }, embed.floor === undefined ? '—' : Number(embed.floor).toFixed(2))),
                embed.local && h('div', { className: 'lx-stat-line', 'data-lianxi-embed-local': true },
                  h('span', { className: 'lx-stat-label' }, t('status.embed.local')),
                  h('span', { className: 'lx-stat-value' }, (embed.local.ready
                    ? t('status.embed.ready', { n: embed.local.vectors || 0 })
                    : t('status.embed.cold')) + (embed.local.dim ? ` (${embed.local.dim})` : ''))),
                embed.cloud && h('div', { className: 'lx-stat-line', 'data-lianxi-embed-cloud': true },
                  h('span', { className: 'lx-stat-label' }, t('status.embed.cloud')),
                  h('span', { className: 'lx-stat-value' }, (embed.cloud.ready
                    ? t('status.embed.cloudReady', { n: embed.cloud.vectors || 0 })
                    : embed.cloud.configured
                      ? t('status.embed.cloudConfigured')
                      : t('status.embed.cloudUnconfigured')) + (embed.cloud.dim ? ` (${embed.cloud.dim})` : ''))),
                embed.broken && h('p', { className: 'lx-sub', 'data-lianxi-embed-broken': true }, t('status.embed.broken', { why: String(embed.broken).slice(0, 160) })),
              ),
            ),

            // ─── 子界面 03：心智·自我（性格 + 自我 + 说话方式） ───
            h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'self', hidden: subTab !== 'self' },
              h(RelationshipSummary, { summary:snapshot.relationshipSummary, t }),
              // 性格：没有预设的轴，从在乎和习惯里长出来
              snapshot.psyche && h(Fold, {
                id: 'psyche',
                title: t('status.psyche.title'),
                open: true,
              },
                h('p', { className: 'lx-sub' }, t('status.psyche.note')),
                h('div', { 'data-lianxi-cares': true },
                  h('p', { className: 'lx-sub' }, t('status.psyche.cares')),
                  cares.length === 0
                    ? h('p', { className: 'lx-notice' }, t('status.psyche.caresNone'))
                    : h('ul', { className: 'lx-list' }, cares.map((c, index) => h(Item, {
                      key: index,
                      text: c.text || t('status.psyche.careGeneric'),
                      meta: c.valence > 0.3 ? t('status.psyche.good') : c.valence < -0.3 ? t('status.psyche.bad') : t('status.psyche.mixed'),
                      value: c.weight,
                      token: c.valence < -0.3 ? 'danger' : 'ok',
                    })))),
                psyche.reframeSkill !== undefined && h(Meter, { label: t('status.psyche.reframe'), value: psyche.reframeSkill, token: 'ok' }),
                h('div', { 'data-lianxi-habits': true },
                  h('p', { className: 'lx-sub' }, t('status.psyche.habits')),
                  habits.length === 0
                    ? h('p', { className: 'lx-notice' }, t('status.psyche.habitsNone'))
                    : h('ul', { className: 'lx-chips' }, habits.map((x, index) => h(Chip, { key: x.key || index },
                      x.name || t('status.psyche.habitGeneric'), h('span', { className: 'lx-chip-count' }, '×' + x.times))))),
              ),

              // 自我：能动感 / 利害 / 知不知道 / 不对劲
              snapshot.self && h(Fold, { id: 'self', title: t('status.self.title'), meta: t('status.self.novelty') + ' ' + Number(me.novelty || 0).toFixed(2), open: true },
                h('p', { className: 'lx-sub' }, t('status.self.prompt')),
                me.prompt
                  ? h('pre', { className: 'lx-prose', 'data-lianxi-self-prompt': true }, me.prompt)
                  : h('p', { className: 'lx-notice', 'data-lianxi-self-prompt-private': true }, t('status.self.promptPrivate')),
                h('div', { 'data-lianxi-agency': true },
                  h('p', { className: 'lx-sub' }, t('status.self.agency')),
                  agency.length === 0
                    ? h('p', { className: 'lx-notice' }, t('status.self.agencyNone'))
                    : h('ul', { className: 'lx-list' }, agency.slice(0, 4).map((a, index) => h(Item, {
                      key: a.key || index, text: a.label || t('status.psyche.habitGeneric'), meta: a.hit + '/' + a.n, value: a.exp,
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
                    ? h('p', { className: 'lx-notice' }, Number(me.conflictsCount) > 0 ? t('status.self.conflictsPrivate', { n: me.conflictsCount }) : t('status.self.conflictsNone'))
                    : h('ul', { className: 'lx-list' }, conflicts.slice(-4).reverse().map((c) => h(Item, {
                      key: c.label, text: c.label.replace(/^不对劲：/, ''), meta: Number(c.pull).toFixed(2), value: c.pull, token: 'warn',
                    })))),
              ),

              // 说话方式（规格 2.2）
              snapshot.voice && h(Fold, {
                id: 'voice',
                title: t('status.voice.title'),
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
              h('section', { className: 'lx-section', 'data-lianxi-memory': true },
                h('h3', { className: 'lx-section-title' }, h(Glyph,{name:'book'}), t('status.memory.title')),
                snapshot.memoryTiers
                  ? h(MemoryVaultManager, { t, tiers:snapshot.memoryTiers, affairs:snapshot.affairs, active:subTab === 'vault' && !error })
                  : h('p',{className:'lx-sub'},t('status.memory.private')),
                h('details',{className:'lx-vault-stats'},
                  h('summary',null,t('status.memory.stats')),
                  h('div', { className: 'lx-cards' },
                    [['memory',snapshot.memory,'nodes'], ['review',snapshot.reviewPending,'review'], ['audit',snapshot.auditCount,'audit']]
                      .map(([key,value,label]) => Number.isSafeInteger(value) && h('div', { key,className:'lx-card', 'data-lianxi-card':key },
                        h('span', { className:'lx-card-value' }, String(value)),
                        h('span', { className:'lx-card-label' }, t('status.memory.' + label)))))),
              ),

              // 旧宿主、离线演示与非所有者只显示计数，忽略旧状态中附带的文本与外部链接。
              !studio && notebook && h(Fold, { id: 'notebook', title: t('status.notebook.title'), meta: String(notebook.count || 0), open: true },
                h('p', { className: 'lx-notice', 'data-lianxi-notebook-empty': true }, notebook.count > 0 ? t('status.notebook.privateCount', { n: notebook.count }) : t('status.notebook.none'))),
              !studio && paintings && h(Fold, { id: 'paintings', title: t('status.paintings.title'), meta: String(paintings.count || 0), open: true },
                h('p', { className: 'lx-notice', 'data-lianxi-paintings-empty': true }, paintings.count > 0 ? t('status.paintings.privateCount', { n: paintings.count }) : t('status.paintings.none'))),
              tools && h('section', { className:'lx-section' },
                h('div', { 'data-lianxi-tools': true },
                  h('p', { className: 'lx-sub' }, t('status.tools.title')),
                  h('div', { className: 'lx-stat-line' },
                    h('span', { className: 'lx-stat-label' }, t('status.tools.image')),
                    h('span', { className:'lx-stat-value', 'data-lianxi-tool-image':['imageReady','imageRegistered'].includes(imageState)?'ready':'off' },
                      tools.image ? t('status.tools.'+imageState) : '—')),
                  lastImageIssue && h('p',{className:'lx-sub','data-lianxi-image-issue':tools.image.lastIssue},lastImageIssue),
                  typeof snapshot.config?.localDrawingEnabled==='boolean' && h('div',{className:'lx-stat-line'},
                    h('span',{className:'lx-stat-label'},t('status.tools.localDrawing')),
                    h('span',{className:'lx-stat-value','data-lianxi-tool-local':localTool && !localMissing?'on':'off'},
                      t(localMissing?'status.tools.imageMissingTool':localTool?'status.retention.on':'status.retention.off'))),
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
          ),
        ),
      )
    }

    // ---- 面板二：设置 ----
    const GOVERNANCE_GUARDS = ['reviewEnabled', 'auditEnabled']
    const DANGER_GUARDS = ['selfEvolutionEnabled','autoEssayEnabled','skillAutoAdoptEnabled','skillModelReviewEnabled']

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
          // nullable：清空 = 显式设 null（如温度 / 向量维度 = 不发 / 自动）；否则回退原值
          if (nullable) { setDraft(''); if (value !== null && value !== undefined) onCommit(null); return }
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

    // 读取回执必须匹配开始时的配置。写入可能先收到本次操作产生的新版本推送。
    const revisionOf = revision => Number.isSafeInteger(revision) ? { configRevision:revision } : {}
    function staleReceipt(ref, started, result, write = false) {
      const id = result?.configRevision
      if (result?.reason === 'stale') return true
      if (!Number.isSafeInteger(id)) return ref.current !== started
      if (!write) return ref.current !== started || (started !== null && id !== started)
      return id < started || (ref.current !== started && ref.current !== id)
    }
    function sameService(a,b) {
      if (a === b) return true
      try {
        const left = new URL(a), right = new URL(b)
        return /^https?:$/.test(left.protocol) && left.origin === right.origin
      } catch { return false }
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

    const MODEL_FAILURES = new Set(['auth','rate_limit','budget','timeout','aborted','network','bad_response',
      'unavailable','invalid_request','missing_credential','missing_model','empty_response','truncated'])

    /**
     * 模型 API 接口设置工作台（规格 2.5 / 2.6 + 自定义渠道 + 自定义请求地址 + 自定义请求头 + 获取模型 + 已有模型选择 + 测试调用再保存连接）。
     */
    function ModelApiSection({ t, config, secret, modelStatus, pending, toggle, apply, onAttempt, onSecretSaved, onConnected, revision, onStale }) {
      const [providers, setProviders] = useState(null)
      const [loadingChoices,setLoadingChoices] = useState(false)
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
      const [discoveredModels, setDiscoveredModels] = useState(() => config.chatChannel !== 'host' && Array.isArray(config.chatDiscoveredModels) ? config.chatDiscoveredModels : [])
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

      const mounted = useRef(false)
      const modelPanel = useRef(null)
      // 同一目录的分片共用对象。失效后即使又收到相同版本号，旧请求也不能重新生效。
      const directory = useRef(null)
      const retryDirectory = useRef(null)
      const [directoryError,setDirectoryError] = useState(false)
      const channel = useRef(channelSelect)
      channel.current = channelSelect
      useEffect(() => {
        mounted.current = true
        let request, dirty = true, started = false, timer
        function cancel() {
          clearTimeout(timer)
          timer = null
          if (mounted.current && request && !dirty) setProviders(completedRows)
          request?.abort()
          request = null
          if (mounted.current) setLoadingChoices(false)
        }
        // 首次打开保留原有模型清单。后续事件只读本地已注册渠道，模型由用户按需获取。
        const hidden = () => !mounted.current || document.visibilityState === 'hidden' ||
          modelPanel.current?.getClientRects?.().length === 0
        async function read() {
          timer = null
          if (hidden()) return
          const controller = request = new AbortController()
          const path = started ? '/models?providers=1' : '/models'
          started = true
          const show = (rows,rev) => {
            if (request !== controller || controller.signal.aborted || !mounted.current) return
            if (Number.isSafeInteger(rev) && directory.current?.revision !== rev) directory.current = {revision:rev}
            // 来回切页沿用已到的候选，停止等待尚未完成的查询。
            dirty = false
            setProviders(rows)
          }
          const r = await getJson(path,controller,path === '/models' ? (rows,rev)=>{
            show(rows,rev)
            if (request === controller && mounted.current) setLoadingChoices(true)
          } : undefined)
          if (request !== controller || !mounted.current) return
          setLoadingChoices(false)
          if (r?.ok === true && Array.isArray(r.providers)) {
            show(r.providers,r.modelCatalogRevision)
            request = null
            return
          }
          request = null
          // 目录流可能先于状态通知失效。立即废弃旧回执，重读期间也不能向旧渠道发起探测。
          invalidate(directory.current?.revision, r?.reason === 'stale' && path === '/models')
        }
        function visible() {
          if (hidden()) {
            cancel()
            return
          }
          if (!dirty || request || timer) return
          if (started) timer = setTimeout(read,120)
          else read()
        }
        function invalidate(revision, reload = true) {
          directory.current = {revision}
          cancel()
          dirty = reload
          setDirectoryError(!reload)
          setProviders(null)
          if (channel.current.startsWith('host:')) {
            setDiscoveredModels([])
            setFetchNotice(null)
            clearTest()
          }
          visible()
        }
        retryDirectory.current = () => { dirty = true; setDirectoryError(false); visible() }
        const off = statusHub.subscribe((status,reason) => {
          if (reason==='denied' || (Number.isSafeInteger(status?.configRevision) && !status.studio && !status.memoryTiers)) {
            mounted.current = false
            clearTarget()
            cancel()
            return
          }
          const next = status?.modelCatalogRevision
          if (!Number.isSafeInteger(next) || directory.current?.revision === next) return
          if (directory.current === null) directory.current = {revision:next}
          else invalidate(next)
        }, () => {})
        const observer = typeof ResizeObserver === 'function' && modelPanel.current ? new ResizeObserver(visible) : null
        observer?.observe(modelPanel.current)
        document.addEventListener?.('visibilitychange',visible)
        visible()
        return () => {
          mounted.current = false
          off()
          cancel()
          observer?.disconnect()
          document.removeEventListener?.('visibilitychange',visible)
        }
      }, [])

      // 失败只展示已知短码的译文，旧接口的 reason 也须经过同一白名单。
      const failureHint = result => {
        if (result?.reason === 'busy') return t('settings.model.busy')
        const code = result?.errorCode ?? result?.reason
        if (code === 'aborted' && result.dispatch === 'not-started') return t('settings.model.error.notStarted')
        if (code === 'aborted' && result.dispatch === 'unconfirmed') return t('settings.model.error.unconfirmed')
        return t('settings.model.error.' + (MODEL_FAILURES.has(code) ? code : 'unknown'))
      }

      // 密钥草稿只属于当前渠道和地址。查看预算再返回时不改变这两项。
      const clearKeyDraft = () => {
        setApiKeyDraft('')
        setSecretResult(null)
      }

      const clearTest = () => {
        setTestResult(null)
        setTestPassed(false)
      }
      const clearTarget = () => {
        clearKeyDraft()
        clearTest()
        setBatchText('')
        setShowBatchPaste(false)
        editingHeadersRef.current = false
        setHeaderRows([])
        setDiscoveredModels([])
        setFetchNotice(null)
      }
      const savedEndpoint = String(config.chatApiEndpoint || '').trim()
      const commitEndpoint = () => {
        const next = endpointDraft.trim()
        if (channelDraftRef.current || next === savedEndpoint) return
        apply({ chatApiEndpoint:next, ...(!sameService(next,savedEndpoint) && { chatHeaders:{}, chatDiscoveredModels:[] }) })
      }

      useEffect(() => {
        const nextEp = String(config.chatApiEndpoint || '')
        if (nextEp === lastSyncedEndpointRef.current) return
        lastSyncedEndpointRef.current = nextEp
        if (channelDraftRef.current) return
        if (!sameService(nextEp,endpointDraft.trim())) clearTarget()
        else { clearKeyDraft(); clearTest() }
        setEndpointDraft(nextEp)
      }, [config.chatApiEndpoint])

      useEffect(() => {
        const nextMod = String(config.chatModel || '')
        if (nextMod === lastSyncedModelRef.current) return
        lastSyncedModelRef.current = nextMod
        if (channelDraftRef.current) return
        clearTest()
        setModelDraft(nextMod)
      }, [config.chatModel])

      useEffect(() => {
        const nextChKey = `${config.chatChannel || ''}|${config.chatHostProvider || ''}|${config.chatChannelName || ''}`
        if (nextChKey === lastSyncedChannelRef.current) return
        lastSyncedChannelRef.current = nextChKey
        if (channelDraftRef.current) return
        clearTarget()
        if (config.chatChannel !== 'host') {
          setHeaderRows(headersToRows(config.chatHeaders))
          setDiscoveredModels(Array.isArray(config.chatDiscoveredModels) ? config.chatDiscoveredModels : [])
        }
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
        if (editingHeadersRef.current || channelDraftRef.current || config.chatChannel === 'host') return
        clearTest()
        setHeaderRows(headersToRows(config.chatHeaders))
      }, [config.chatHeaders])

      const commitHeaders = (nextRows) => {
        editingHeadersRef.current = false
        if (channelDraftRef.current || endpointDraft.trim() !== savedEndpoint) return
        const nextObj = rowsToHeaders(nextRows)
        const nextJson = JSON.stringify(nextObj)
        lastSyncedHeadersRef.current = nextJson
        const curObj = rowsToHeaders(headersToRows(config.chatHeaders))
        if (nextJson !== JSON.stringify(curObj)) {
          apply({ chatHeaders: nextObj })
        }
      }

      const displayedRevision = revision.current
      const handleSaveMainSecret = async () => {
        const raw = apiKeyDraft.trim()
        if (busy || !sameTarget || raw.length === 0) return
        const started = displayedRevision
        if (started !== revision.current) return onStale()
        setSecretBusy(true)
        setSecretResult(null)
        const answer = await postJson('/secret', { name:'main', value:raw, endpoint:savedEndpoint, ...revisionOf(started) }, () => mounted.current)
        if (!mounted.current) return
        setSecretBusy(false)
        if (staleReceipt(revision,started,answer,true)) {
          clearKeyDraft()
          return onStale()
        }
        if (answer?.ok === true) {
          setApiKeyDraft('')
          setSecretResult({ kind: 'ok', text: t('settings.secret.saved') })
          if (typeof onSecretSaved === 'function' && answer.secret !== undefined) {
            onSecretSaved('main',answer.secret,answer.configRevision)
          }
        } else {
          setSecretResult({ kind: 'error', text: t('settings.model.keyFail') })
        }
      }

      const savedChannels = Array.isArray(config.chatChannels) ? config.chatChannels : []
      const hostFlat = []
      for (const p of providers ?? []) {
        for (const m of p.models ?? []) {
          hostFlat.push({ provider:p, model:m, key:JSON.stringify([p.provider,m.id]) })
        }
      }

      const normalizedDiscovered = (discoveredModels || []).map((m) => (
        typeof m === 'string' ? { id: m, name: m } : { id: String(m?.id || ''), name: String(m?.name || m?.id || '') }
      )).filter((m) => m.id)

      const busy = pending || testingCall || connectingCall || fetchingModels || secretBusy
      const isHostMode = channelSelect.startsWith('host:')
      const sameTarget = isHostMode ? config.chatChannel === 'host' && hostProvider === config.chatHostProvider
        : config.chatChannel !== 'host' && endpointDraft.trim() === savedEndpoint
      const route = isHostMode && providers?.find(p=>p.provider === hostProvider)
      const absent = isHostMode && providers !== null && !route
      const unavailable = absent || (isHostMode && (directoryError || (!providers && directory.current !== null)))
      const listing = route && loadingChoices && route.models === undefined
      const issued = directory.current
      const retired = () => isHostMode && issued !== directory.current
      const keyConfigured = sameTarget && secret?.configured === true
      const sameModel = sameTarget && modelDraft.trim() === config.chatModel &&
        (!modelStatus?.model || modelStatus.model === config.chatModel) &&
        (isHostMode || channelSelect === (config.chatChannel && config.chatChannel !== 'custom' ? 'saved:' + config.chatChannel : 'custom'))
      const isOnline = !unavailable && sameModel && modelStatus?.connected === true
      const requestChannel = isHostMode
        ? { channel:'host', hostProvider, apiKey:'', headers:{} }
        : { channel:'custom', endpoint:endpointDraft.trim(), apiKey:apiKeyDraft.trim(), headers:rowsToHeaders(headerRows) }
      const activeSavedId = channelSelect.startsWith('saved:') ? channelSelect.slice(6) : null

      // 切换渠道（自定义渠道 / 已保存自定义渠道 / DSH 宿主已有渠道）：只修改本地草稿，不污染服务端基线
      const handleChannelChange = (val) => {
        channelDraftRef.current = true
        clearTarget()
        setChannelSelect(val)
        if (val === 'custom') {
          const saved = config.chatChannel === 'custom'
          setEndpointDraft(saved ? savedEndpoint : '')
          if (saved) {
            setHeaderRows(headersToRows(config.chatHeaders))
            setDiscoveredModels(Array.isArray(config.chatDiscoveredModels) ? config.chatDiscoveredModels : [])
          }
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
            setDiscoveredModels(Array.isArray(found.models) ? found.models : [])
          }
          return
        }
        if (val.startsWith('host:')) {
          const pid = val.slice(5)
          setHostProvider(pid)
          const p = (providers || []).find((x) => x.provider === pid)
          if (p) {
            setChannelName(p.displayName || pid)
            setDiscoveredModels([])
            if (p.models?.length && !p.models.some(m => m.id === modelDraft)) setModelDraft(p.models[0].id)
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
        clearKeyDraft()
        setBatchText('')
        setShowBatchPaste(false)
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
        if (busy || unavailable || retired() || listing) return
        onAttempt?.()
        setFetchingModels(true)
        setFetchNotice(null)
        const started = displayedRevision
        const r = await postJson('/model-models', { ...requestChannel,...revisionOf(started) }, () => mounted.current)
        if (!mounted.current) return
        setFetchingModels(false)
        if (retired()) return
        if (staleReceipt(revision,started,r)) return onStale()
        if (r?.ok === true && Array.isArray(r.models)) {
          setDiscoveredModels(r.models)
          if (!isHostMode && r.endpoint && /^https?:\/\//i.test(r.endpoint) && !endpointDraft.trim()) {
            clearKeyDraft()
            setEndpointDraft(r.endpoint)
          }
          if (!modelDraft.trim() && r.models.length > 0 && r.models[0].id) {
            setModelDraft(r.models[0].id)
          }
          setFetchNotice({ kind: 'ok', text: t('settings.model.fetchedCount', { n: r.models.length }) })
        } else {
          setFetchNotice({ kind: 'error', text: t('settings.model.fetchFail', { reason: failureHint(r) }) })
        }
      }

      // 真实测试调用一次模型
      const handleTestCall = async () => {
        if (busy || unavailable || retired()) return
        onAttempt?.()
        setTestingCall(true)
        setTestResult(null)
        const started = displayedRevision
        const r = await postJson('/model-test', {
          ...revisionOf(started),
          ...requestChannel,
          model: modelDraft.trim(),
          timeoutMs: config.modelTimeoutMs ?? 30000,
          ...(config.modelMaxTokens != null && { maxTokens: config.modelMaxTokens }),
          temperature: config.modelTemperature ?? null,
        }, () => mounted.current)
        if (!mounted.current) return
        setTestingCall(false)
        if (retired()) return
        if (staleReceipt(revision,started,r)) {
          clearTest()
          return onStale()
        }
        if (r?.ok === true) {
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
          text: t('settings.model.testFail', { reason: failureHint(r) }),
        })
        return false
      }

      // 测试并保存连接（真正写配置 + 写密钥 + 触发引擎 connectModel）
      const handleSaveAndConnect = async () => {
        if (busy || unavailable || retired()) return
        if (displayedRevision !== revision.current) return onStale()
        onAttempt?.()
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
          chatModel: cleanModel,
          ...(!isHostMode && { chatApiEndpoint: cleanEp, chatHeaders: cleanHeaders, chatChannels: nextChannels }),
          chatDiscoveredModels: normalizedDiscovered.slice(0, 200),
        }
        const started = displayedRevision
        const r = await postJson('/model-connect', {
          ...revisionOf(started),
          apiKey: requestChannel.apiKey,
          patch,
        }, () => mounted.current)
        if (!mounted.current) return
        setConnectingCall(false)
        if (retired() || staleReceipt(revision,started,r,true)) {
          clearTest()
          return onStale()
        }
        if (r?.config !== undefined || r?.saved === true) {
          channelDraftRef.current = false
          editingHeadersRef.current = false
          if (!isHostMode) {
            lastSyncedHeadersRef.current = JSON.stringify(cleanHeaders)
            lastSyncedEndpointRef.current = cleanEp
          }
          lastSyncedChannelRef.current = `${patch.chatChannel || ''}|${patch.chatHostProvider || ''}|${cleanName}`
          lastSyncedModelRef.current = cleanModel
          if (typeof onConnected === 'function') {
            onConnected(r.config, r.secret, r.connected ? r.model : {connected:false}, r.configRevision)
          }
        }
        if (!isHostMode && apiKeyDraft.trim().length > 0 && (r?.secret?.configured || r?.saved === true)) {
          setApiKeyDraft('')
        }
        if (r?.ok === true && r.connected === true) {
          setTestPassed(true)
          setTestResult({
            kind: 'ok',
            text: t('settings.model.connectedOk', { ms: r.latencyMs ?? 1 }),
          })
        } else {
          setTestPassed(false)
          setTestResult({
            kind: 'error',
            text: t(r?.saved === true ? 'settings.model.savedFail' : 'settings.model.connectFail', { reason: failureHint(r) }),
          })
        }
      }

      const totalModelOptions = normalizedDiscovered.length + hostFlat.length
      const currentModel = sameModel ? config.chatModel : modelDraft.trim()
      const headerCount = new Set(Object.keys(rowsToHeaders(headerRows)).map(key => key.toLowerCase())).size

      const directoryHint = directoryError ? 'directoryError' : absent ? 'directoryRemoved'
        : !providers ? 'directoryLoading' : route && !route.models && !fetchNotice
          ? listing ? 'loadingChoices' : route.models===null ? 'missingChoices' : 'directoryRefresh' : null
      return h('section', { ref:modelPanel, className: 'lx-section lx-model-panel', 'data-lianxi-group': 'model' },
        h('div', { className: 'lx-model-top' },
          h('h3', { className: 'lx-section-title' }, t('settings.model.title')),
          h(SwitchRow, {
            label: t('settings.model.enabled'),
            checked: config.modelEnabled === true,
            disabled: busy,
            onChange: (next) => toggle('modelEnabled', next),
          }),
        ),

        // 实时模型接通状态指示条
        h('div', {
          className: 'lx-model-conn',
          role: 'status',
          'data-lianxi-model-conn': isOnline ? 'online' : 'offline',
          'data-conn': isOnline ? 'online' : 'offline',
        },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 } },
            h('span', { className: 'lx-model-conn-dot' }),
            isOnline ? t('settings.model.conn.online') : t('settings.model.conn.offline'),
          ),
          currentModel && h('bdi', { className: 'lx-model-name' }, currentModel),
        ),
        sameModel && config.modelEnabled && !isOnline && !connectingCall &&
        (modelStatus?.autoPaused === true || modelStatus?.lastErrorCode || modelStatus?.lastError) && h('p', {
          className: 'lx-notice lx-model-error', role: 'alert', 'data-lianxi-notice': 'error',
        }, modelStatus.autoPaused === true ? t('settings.model.autoPaused')
          : t('settings.model.lastError', { reason: failureHint({ errorCode: modelStatus.lastErrorCode, reason: modelStatus.lastError }) })),

        // 在选择模型或发起请求前先核对渠道与目标地址。
        h('div', { className: 'lx-channel-bar', 'data-lianxi-channel-bar': true },
          h('span', { className: 'lx-row-label' }, t('settings.model.channel')),
          h('select', {
            className: 'lx-select',
            style: { maxWidth: 'none', width: '100%' },
            value: isHostMode && !route ? '' : channelSelect,
            disabled: busy,
            'aria-label': t('settings.model.channel'),
            'data-lianxi-channel-select': true,
            onChange: (e) => handleChannelChange(e.target.value),
          },
            isHostMode && !route && h('option',{value:'',disabled:true},hostProvider),
            h('option', { value: 'custom', key: 'custom' }, t('settings.model.channel.custom')),
            ...savedChannels.map((c) => h('option', { key: 'saved:' + c.id, value: 'saved:' + c.id },
              t('settings.model.channel.savedPrefix') + c.name + (c.model ? ` (${c.model})` : ''),
            )),
            ...(providers ?? []).map((p) => h('option', { key: 'host:' + p.provider, value: 'host:' + p.provider },
              t('settings.model.channel.hostPrefix') + p.displayName + (p.models ? ` (${p.models.length})` : ''),
            )),
          ),
        ),
        directoryHint && h('p', { className:'lx-sub', role:'status', 'data-lianxi-directory':directoryHint },
          t('settings.model.'+directoryHint),
          directoryError && h('button',{type:'button',className:'lx-light-act',onClick:()=>retryDirectory.current()},t('overview.retryLoad'))),
        // 宿主渠道使用宿主凭据，配置提交不改写自定义渠道的地址与请求头。
        h('div', { className: 'lx-row lx-model-address', hidden:isHostMode, 'data-lianxi-row': 'text' },
          h('span', { className: 'lx-row-label' }, t('settings.model.endpoint')),
          h('input', {
            type: 'text',
            className: 'lx-text',
            value: endpointDraft,
            placeholder: t('settings.model.endpointPlaceholder'),
            disabled: busy,
            autoComplete: 'off',
            spellCheck: false,
            'aria-label': t('settings.model.endpoint'),
            onChange: (e) => {
              const next = e.target.value.trim()
              if (!sameService(next,endpointDraft.trim())) clearTarget()
              else if (next !== endpointDraft.trim()) { clearKeyDraft(); clearTest() }
              setEndpointDraft(e.target.value)
            },
            onBlur: commitEndpoint,
            onKeyDown: (e) => { if (e.key === 'Enter') commitEndpoint() },
          }),
        ),
        h('p', { className: 'lx-sub lx-model-note' }, t(isHostMode ? 'settings.model.hostHint' : 'settings.model.hint')),

        // 内联 API 密钥输入（主密钥 secret:main，直接集成在模型卡片内，去掉独立密钥页的功能重叠）
        h('div', { className: 'lx-channel-bar', 'data-lianxi-group': 'secret', 'data-lianxi-model-key-box': true, hidden:isHostMode },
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
              disabled: busy,
              placeholder: t('settings.model.apiKeyPlaceholder'),
              autoComplete: 'off',
              'aria-label': t('settings.model.apiKey'),
              'data-lianxi-secret-input': true,
              'data-lianxi-model-key-input': true,
              onChange: (e) => {
                setApiKeyDraft(e.target.value)
                clearTest()
              },
            }),
            h('button', {
              type: 'button',
              className: 'lx-button',
              disabled: busy || !sameTarget || apiKeyDraft.trim().length === 0,
              'data-lianxi-secret-submit': true,
              onClick: handleSaveMainSecret,
            }, t('settings.secret.submit')),
          ),
          !sameTarget && h('p',{className:'lx-row-hint'},t('settings.secret.bind')),
          sameTarget && secret?.mismatch && h('p',{className:'lx-row-hint'},t('settings.secret.mismatch')),
          secretResult !== null && h('p', {
            className: 'lx-notice',
            role: secretResult.kind === 'error' ? 'alert' : 'status',
            'data-lianxi-notice': secretResult.kind,
          }, secretResult.text),
        ),

        // 获取模型列表 + 选择已有模型列表（当前渠道拉取到的模型 + DSH 宿主已有模型列表）
        h('div', { className: 'lx-model-picker-bar', 'data-lianxi-row': 'model-picker' },
          h('div', { className: 'lx-headers-head lx-model-picker-row' },
            h('select', {
              className: 'lx-select',
              value: '',
              disabled: busy,
              'aria-label': t('settings.model.pick'),
              onChange: (event) => {
                const rawVal = String(event.target.value)
                if (!rawVal) return
                clearTest()
                setTestResult(null)
                if (rawVal.startsWith('fetched:')) {
                  const idx = Number(rawVal.slice(8))
                  const picked = normalizedDiscovered[idx]
                  if (!picked) return
                  setModelDraft(picked.id)
                  if (!channelDraftRef.current) apply({ chatModel: picked.id })
                  return
                }
                const pick = hostFlat.find(entry=>entry.key === rawVal)
                if (!pick) return
                handleChannelChange('host:' + pick.provider.provider)
                setModelDraft(pick.model.id)
              },
            },
              h('option', { value: '', key: '' }, totalModelOptions || loadingChoices ? t('settings.model.pick') : t('settings.model.none')),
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
                  ...hostFlat.map(o => h('option', { key:o.key, value:o.key },
                    `${o.provider.displayName} · ${o.model.name}`,
                  )),
                ]
                : []),
            ),
            h('button', {
              type: 'button',
              className: 'lx-button lx-btn-xs',
              disabled: busy || unavailable || !!listing,
              'aria-busy': fetchingModels || !!listing,
              'data-lianxi-fetch-models': true,
              onClick: handleFetchModels,
            }, fetchingModels ? t('settings.model.fetchingModels') : t('settings.model.fetchModels')),
          ),
          fetchNotice !== null && h('p', {
            className: 'lx-test-banner',
            role: fetchNotice.kind === 'error' ? 'alert' : 'status',
            'data-test-state': fetchNotice.kind,
            'data-lianxi-fetch-models-result': fetchNotice.kind,
          }, fetchNotice.text),
        ),

        // 模型名称（支持从上面下拉框选，也支持手动输入）
        h('div', { className: 'lx-row', 'data-lianxi-row': 'text' },
          h('span', { className: 'lx-row-label' }, t('settings.model.name')),
          h('input', {
            type: 'text',
            className: 'lx-text',
            value: modelDraft,
            placeholder: t('settings.model.namePlaceholder'),
            disabled: busy,
            autoComplete: 'off',
            spellCheck: false,
            'aria-label': t('settings.model.name'),
            onChange: (e) => {
              setModelDraft(e.target.value)
              setTestResult(null)
              clearTest()
            },
            onBlur: () => {
              const next = modelDraft.trim()
              if (!channelDraftRef.current && next !== String(config.chatModel || '')) apply({ chatModel: next })
            },
            onKeyDown: (e) => {
              if (e.key === 'Enter') {
                const next = modelDraft.trim()
                if (!channelDraftRef.current && next !== String(config.chatModel || '')) apply({ chatModel: next })
              }
            },
          }),
        ),

        // 测试调用结果反馈横幅
        testResult !== null && h('p', {
          className: 'lx-test-banner',
          role: testResult.kind === 'error' ? 'alert' : 'status',
          'data-test-state': testResult.kind,
          'data-lianxi-model-test-result': testResult.kind,
        }, testResult.text),

        // 操作按钮：测试调用 + 保存并立即接通
        h('div', { className: 'lx-model-actions' },
          h('button', {
            type: 'button',
            className: 'lx-button',
            disabled: busy || unavailable,
            'data-lianxi-model-test': true,
            'aria-busy': testingCall,
            onClick: handleTestCall,
          }, testingCall ? t('settings.model.testingCall') : t('settings.model.testCall')),
          h('button', {
            type: 'button',
            className: 'lx-button-primary',
            disabled: busy || unavailable,
            'data-lianxi-model-connect': true,
            'aria-busy': connectingCall,
            onClick: handleSaveAndConnect,
          }, connectingCall
            ? t('settings.model.connecting')
            : (testPassed ? t('settings.model.saveConnectReady') : t('settings.model.saveConnect'))),
        ),


        // 渠道预设沿用原来的失焦保存和显式增删。
        h('div', { className: 'lx-channel-bar lx-model-presets', hidden:isHostMode },
          h('div', { className: 'lx-row', style: { padding: '4px 0 0', borderBottom: 0 } },
            h('span', { className: 'lx-row-label' }, t('settings.model.channel.name')),
            h('input', {
              type: 'text',
              className: 'lx-text',
              value: channelName,
              placeholder: t('settings.model.channel.namePlaceholder'),
              disabled: busy,
              'aria-label': t('settings.model.channel.name'),
              'data-lianxi-channel-name': true,
              onChange: (e) => setChannelName(e.target.value),
              onBlur: () => {
                if (!channelDraftRef.current && channelName.trim() !== String(config.chatChannelName || '')) {
                  apply({ chatChannelName: channelName.trim() })
                }
              },
            }),
          ),
          h('div', { className: 'lx-channel-actions' },
            h('button', {
              type: 'button',
              className: 'lx-button lx-btn-xs',
              disabled: busy,
              'data-lianxi-channel-add': true,
              onClick: handleAddCustomChannel,
            }, t('settings.model.channel.add')),
            activeSavedId !== null && h('button', {
              type: 'button',
              className: 'lx-button-danger lx-btn-xs',
              disabled: busy,
              'data-lianxi-channel-delete': true,
              onClick: handleRemoveCustomChannel,
            }, t('settings.model.channel.remove')),
          ),
        ),

        h('details', { className: 'lx-model-advanced' },
          h('summary', null,
            h('span', null, t('settings.model.advanced')), ' ',
            h('span', { className: 'lx-model-advanced-count' },
              t(isHostMode ? 'settings.model.hostHeaderCount' : 'settings.model.headerCount', { n: headerCount })),
          ),
          h('div', { className: 'lx-model-advanced-body' },
            h(NumberRow, {
              label: t('settings.model.timeout'),
              value: config.modelTimeoutMs ?? 60000,
              min: 1000,
              max: 600000,
              disabled: busy,
              onCommit: (next) => apply({ modelTimeoutMs: next }),
            }),
            h(NumberRow, {
              label: t('settings.model.maxTokens'),
              value: config.modelMaxTokens ?? 800,
              min: 16,
              max: 32000,
              disabled: busy,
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
              disabled: busy,
              onCommit: (next) => apply({ modelTemperature: next }),
            }),

            // 自定义请求头 (Custom Headers) 编辑器
            h('div', { className: 'lx-headers-box', 'data-lianxi-custom-headers': true, hidden:isHostMode },
              h('div', { className: 'lx-headers-head' },
                h('span', { className: 'lx-row-label' }, t('settings.model.headers')),
                h('div', { className: 'lx-channel-actions' },
                  h('button', {
                    type: 'button',
                    className: 'lx-button lx-btn-xs',
                    disabled: busy, 'data-lianxi-header-batch-toggle': true,
                    onClick: () => setShowBatchPaste(!showBatchPaste),
                  }, t('settings.model.headers.batch')),
                  h('button', {
                    type: 'button',
                    className: 'lx-button lx-btn-xs',
                    disabled: busy, 'data-lianxi-header-add': true,
                    onClick: () => {
                      editingHeadersRef.current = true
                      setHeaderRows([...headerRows, { key: '', value: '' }])
                      clearTest()
                    },
                  }, t('settings.model.headers.add')),
                ),
              ),
              showBatchPaste && h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                h('textarea', {
                  className: 'lx-header-textarea',
                  value: batchText,
                  placeholder: t('settings.model.headers.batchHint'),
                  'aria-label': t('settings.model.headers.batch'),
                  disabled: busy, 'data-lianxi-header-batch-input': true,
                  onChange: (e) => setBatchText(e.target.value),
                }),
                h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
                  h('button', {
                    type: 'button',
                    className: 'lx-button lx-btn-xs',
                    disabled: busy, 'data-lianxi-header-batch-apply': true,
                    onClick: () => {
                      const parsed = parseBatchHeadersText(batchText)
                      if (parsed.length > 0) {
                        const mergedRows = [...headerRows.filter((r) => r.key.trim()), ...parsed]
                        setHeaderRows(mergedRows)
                        setBatchText('')
                        setShowBatchPaste(false)
                        clearTest()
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
                    'aria-label': t('settings.model.headers.keyPlaceholder'),
                    disabled: busy, 'data-lianxi-header-key': idx,
                    onChange: (e) => {
                      editingHeadersRef.current = true
                      const next = headerRows.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r))
                      setHeaderRows(next)
                      clearTest()
                    },
                    onBlur: () => commitHeaders(headerRows),
                  }),
                  h('input', {
                    type: 'text',
                    className: 'lx-text',
                    value: row.value,
                    placeholder: t('settings.model.headers.valPlaceholder'),
                    'aria-label': t('settings.model.headers.valPlaceholder'),
                    disabled: busy, 'data-lianxi-header-val': idx,
                    onChange: (e) => {
                      editingHeadersRef.current = true
                      const next = headerRows.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r))
                      setHeaderRows(next)
                      clearTest()
                    },
                    onBlur: () => commitHeaders(headerRows),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'lx-button-danger lx-btn-xs',
                    disabled: busy, 'data-lianxi-header-del': idx,
                    'aria-label': t('settings.model.headers.remove', { n: idx + 1 }),
                    onClick: () => {
                      const next = headerRows.filter((_, i) => i !== idx)
                      setHeaderRows(next)
                      clearTest()
                      commitHeaders(next)
                    },
                  }, '×'),
                )),
            ),
          ),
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
        }, options.map((option) => {
          const optValue = typeof option === 'string' ? option : option.value
          const optLabel = typeof option === 'string' ? option : option.label
          return h('option', { key: optValue, value: optValue }, optLabel)
        })),
      )
    }

    function TextRow({ label, value, placeholder, disabled, onCommit, onEditing }) {
      const [draft, setDraft] = useState(String(value === undefined || value === null ? '' : value))
      useEffect(() => {
        setDraft(String(value === undefined || value === null ? '' : value))
        onEditing?.(false)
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
          onChange: (event) => {
            setDraft(event.target.value)
            onEditing?.(event.target.value.trim() !== String(value ?? ''))
          },
          onBlur: commit,
          onKeyDown: (event) => {
            if (event.key === 'Enter') commit()
          },
        }),
      )
    }

    function BudgetField({label,value,min,max,disabled,invalid,decimal=false,...events}) {
      return h('div',{className:'lx-row','data-lianxi-row':'number'},
        h('span',{className:'lx-row-label'},label),
        h('input',{className:'lx-input',type:'number',inputMode:decimal?'decimal':'numeric',step:decimal?0.05:1,
          'aria-label':label,'aria-invalid':invalid,min,max,disabled,value,...events}))
    }

    function BudgetLimit({name,value,min,max,pending,onSave,t}) {
      const [edit,setEdit]=useState(null)
      const [saveFailed,setFailed]=useState(false)
      const failed=!!edit && saveFailed
      const [saved,setSaved]=useState(null)
      const saving=useRef(false)
      const tr=(key,args)=>t('settings.budget.'+key,args)
      const label=tr(name)
      const raw=edit ? edit.text : String(value)
      const n=Number(raw)
      const invalid=!!raw && (!Number.isSafeInteger(n) || n<min || n>max)
      const conflict=edit && edit.from!==value && (!raw || n!==value)
      const reset=()=>{setEdit(null);setFailed(false);setSaved(null)}
      useEffect(()=>{
        if (edit && raw && n===value) {setEdit(null);setFailed(false)}
        if (saved!==null && saved!==value) setSaved(null)
      },[value])
      const change=e=>{
        const text=e.target.value
        if (text && Number(text)===value) return reset()
        setEdit(previous=>({text,from:previous ? previous.from : value}))
        setFailed(false)
        setSaved(null)
      }
      const commit=async (explicit=false)=>{
        if (!edit || pending || saving.current) return
        if (!raw || n===value) return reset()
        if (invalid || (!explicit && (conflict || failed))) return
        saving.current=true
        try {
          if (await onSave(n)) {
            setEdit(null)
            setFailed(false)
            setSaved(n)
          } else setFailed(true)
        } finally { saving.current=false }
      }
      return h('div',{'data-lianxi-budget-limit':name},
        h(BudgetField,{label,value:raw,min,max,disabled:pending,invalid,
          onChange:change,
          onBlur:()=>commit(),
          onKeyDown:e=>{
            if (e.key==='Enter') {e.preventDefault();commit()}
            if (e.key==='Escape') reset()
          }}),
        (invalid || conflict || failed) && h('p',{className:'lx-notice',role:'alert'},
          invalid ? min+'–'+max+' · '+t('settings.evolution.invalid') : conflict ? tr('conflict',{label,value}) : tr('limitFailed',{value})),
        (invalid || conflict || failed || saved===value) && h('div',{className:'lx-time-actions'},
          saved===value && h('span',{role:'status'},t('settings.saved')),
          edit && h('button',{type:'button',className:'lx-light-act',disabled:pending,
            'data-lianxi-budget-action':'reset-'+name,onClick:reset},t('settings.windows.cancel')),
          (failed || conflict) && !invalid && !!raw && h('button',{type:'button',className:'lx-primary',disabled:pending,
            'data-lianxi-budget-action':'save-'+name,onClick:()=>commit(true)},tr(conflict?'replace':'saveLimit'))))
    }

    const budgetShares=value=>({muse:.4,speak:.2,sleep:.2,feel:.2,...value})

    // 先在本页完成份额之间的调整，只向宿主发送实际改过的项。
    function BudgetShares({value,pending,onSave,t}) {
      const [edits,setEdits]=useState({})
      const [result,setResult]=useState(null)
      const saving=useRef(false)
      const tr=(key,args)=>t('settings.budget.'+key,args)
      const stored=budgetShares(value)
      const keys=['muse','speak','sleep','feel']
      const raw=key=>edits[key] ? edits[key].text : String(stored[key])
      const invalid=key=>!raw(key) || !Number.isFinite(Number(raw(key))) || Number(raw(key))<0 || Number(raw(key))>1
      const total=keys.reduce((sum,key)=>sum+Number(raw(key)),0)
      const changed=keys.filter(k=>edits[k] && (invalid(k) || Number(raw(k))!==stored[k]))
      const conflicts=changed.filter(k=>edits[k].from!==stored[k])
      useEffect(()=>{
        if (Object.keys(edits).length!==changed.length) setEdits(Object.fromEntries(changed.map(k=>[k,edits[k]])))
      },[value])
      const problem=keys.some(invalid)?'range':total>1+1e-9?'over':null
      const dirty=changed.length>0
      const save=async ()=>{
        if (!dirty || pending || saving.current || problem) return
        const patch=Object.fromEntries(changed.map(k=>[k,Number(raw(k))]))
        saving.current=true
        try {
          if (await onSave(patch)) {setEdits({});setResult(patch)}
          else setResult(false)
        } finally {saving.current=false}
      }
      return h('details',{className:'lx-pref-allocation'},
        h('summary',null,t('prefs.shares'),dirty && ' · '+tr('draft')),
        h('p',{className:'lx-sub'},tr('bucketSharesHint')),
        keys.map(k=>h(BudgetField,{key:k,label:tr('bucket.'+k),value:raw(k),decimal:true,min:0,max:1,
          disabled:pending,invalid:invalid(k),onChange:e=>{
            const text=e.target.value
            setResult(null)
            setEdits(previous=>{
              const next={...previous}
              if (text && Number(text)===stored[k]) delete next[k]
              else next[k]={text,from:previous[k] ? previous[k].from : stored[k]}
              return next
            })
          }})),
        problem && h('p',{className:'lx-notice',role:'alert'},tr(problem)),
        !problem && conflicts.map(k=>h('p',{key:k,className:'lx-notice',role:'alert'},
          tr('conflict',{label:tr('bucket.'+k),value:stored[k]}))),
        !problem && !conflicts.length && dirty && result===false && h('p',{className:'lx-notice',role:'alert'},tr('sharesFailed')),
        h('div',{className:'lx-time-actions'},
          problem!=='range' && h('span',{role:'status'},tr('sum',{amount:Number(total.toFixed(9))}),
            result && Object.keys(result).every(k=>stored[k]===result[k]) && ' · '+t('settings.saved')),
          h('button',{type:'button',className:'lx-light-act','data-lianxi-budget-action':'reset',
            disabled:pending || !dirty,onClick:()=>{setEdits({});setResult(null)}},t('settings.windows.cancel')),
          h('button',{type:'button',className:'lx-primary','data-lianxi-budget-action':'save',
            disabled:pending || !dirty || !!problem,onClick:save},tr(conflicts.length?'replace':'save'))))
    }

    function TimeWindows({ config, disabled, onCommit, t }) {
      // 仅覆盖编辑中的字段。其它时间跟随实时推送，保存时也不会把旧值写回。
      const [edits, setEdits] = useState({})
      const [result, setResult] = useState(null)
      const saving = useRef(false)
      const keys = ['quietStart', 'quietEnd', 'speakStart', 'speakEnd']
      const saved = Object.fromEntries(keys.map(key => [key, formatClockTime(config[key])]))
      const values = { ...saved, ...edits }
      const invalid = key => !values[key] || formatClockTime(values[key]) !== values[key]
      const patch = Object.fromEntries(keys.filter(key => values[key] !== saved[key]).map(key => [key, values[key]]))
      const dirty = Object.keys(patch).length > 0
      const incomplete = keys.some(invalid)
      const save = async event => {
        event.preventDefault()
        if (disabled || saving.current || !dirty || incomplete) return
        saving.current = true
        try {
          const ok = await onCommit(patch)
          if (ok) setEdits({})
          setResult(ok ? values : false)
        } finally { saving.current = false }
      }
      const change = (key, value) => {
        setResult(null)
        setEdits(old => {
          const next = { ...old, [key]: value }
          if (value === saved[key]) delete next[key]
          return next
        })
      }
      const row = prefix => {
        const title = t('settings.windows.' + prefix)
        const start = values[prefix+'Start'], end = values[prefix+'End']
        const note = start && end && (start === end
          ? t(prefix === 'quiet' ? 'settings.windows.noQuiet' : 'settings.windows.noSpeak')
          : end < start ? t('settings.windows.next') : '')
        return h('div', { className:'lx-time-group', role:'group', 'aria-label':title, 'data-lianxi-row':'time' },
          h('div', { className:'lx-time-title' }, h('strong', null, title), note && h('small', null, note)),
          h('div', { className:'lx-time-pair' }, ['Start','End'].map(part => {
            const key = prefix + part
            const label = t('settings.windows.' + part.toLowerCase())
            return h('label', { key }, label, h('input', {
              type:'time', name:key, step:60, required:true, disabled, value:values[key],
              'aria-label':title + ' · ' + label, 'aria-invalid':invalid(key),
              onChange:event => change(key, event.target.value),
            }))
          })))
      }
      const zone = typeof config.timezone === 'string' && config.timezone.trim() || t('settings.windows.local')
      return h('form', { className:'lx-time-form', noValidate:true, onSubmit:save, 'data-lianxi-windows':true },
        row('quiet'), row('speak'),
        h('p', { className:'lx-sub' }, t('settings.windows.hint', { zone })),
        (incomplete || result === false) && h('p', { className:'lx-notice', role:'alert', 'data-lianxi-notice':'error' },
          t(incomplete ? 'settings.windows.invalid' : 'settings.windows.failed')),
        h('div', { className:'lx-time-actions' },
          result && keys.every(key => result[key] === saved[key]) && h('span', { role:'status' }, t('settings.windows.saved')),
          dirty && h('button', { className:'lx-light-act', type:'button', disabled,
            onClick:() => { setEdits({}); setResult(null) } }, t('settings.windows.cancel')),
          h('button', { className:'lx-primary', type:'submit', disabled:disabled || !dirty || incomplete },
            t('settings.windows.save'))))
    }

    const REPLY_LIMITS = { memoryLimit:[1,5], excerptChars:[60,120] }
    function validReplyValue(key, value) {
      return Object.hasOwn(REPLY_LIMITS, key) && Number.isInteger(value)
        && value >= REPLY_LIMITS[key][0] && value <= REPLY_LIMITS[key][1]
    }
    function validEvolutionState(state) {
      const validItem = row => row && typeof row.key === 'string'
        && validReplyValue(row.key, row.before) && validReplyValue(row.key, row.after)
        && ((typeof row.pid === 'string' && row.pid.trim()) || Number.isSafeInteger(row.pid))
      return state && typeof state.enabled === 'boolean' && typeof state.canPropose === 'boolean'
        && Number.isSafeInteger(state.revision) && state.revision >= 0
        && Object.keys(REPLY_LIMITS).every(key => validReplyValue(key, state.settings?.[key]))
        && [state.pending, state.active].every(rows => Array.isArray(rows) && rows.every(validItem))
    }

    // 审批只在打开治理页后按需读取，不进入状态订阅。失败后先刷新，避免重投结果未知的操作。
    function EvolutionPanel({ t, config, active }) {
      const [state, setState] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [key, setKey] = useState('memoryLimit')
      const [draft, setDraft] = useState('')
      const [confirm, setConfirm] = useState(null)
      const request = useRef(null)
      const tr = (name, values) => t('settings.evolution.' + name, values)
      const governed = config.reviewEnabled !== false && config.auditEnabled !== false
      const canApprove = !!state?.enabled && governed
      const canPropose = !!state?.enabled && state.canPropose

      async function send(body) {
        if (!active || request.current) return
        const controller = new AbortController()
        request.current = controller
        const timer = setTimeout(() => controller.abort(), 10000)
        setBusy(true)
        setConfirm(null)
        setError('')
        setNotice('')
        try {
          const response = await fetch(API_BASE + '/evolution', {
            signal: controller.signal,
            ...(body ? { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) } : { method:'GET' }),
          })
          const result = await response.json().catch(() => null)
          if (request.current !== controller) return
          if (response.ok !== false && result?.ok === true && validEvolutionState(result.state)) {
            setState(result.state)
            setDraft('')
            if (body) setNotice(body.action + 'Done')
          } else {
            const reason = result?.reason
            setState(null)
            if (['stale','stale-revision'].includes(reason)) setError('stale')
            else if (reason === 'expired') setError('expired')
            else if (reason === 'pending') setError('pendingKey')
            else if (reason === 'limit') setError('limit')
            else if (reason === 'verification-failed') setError('notSaved')
            else if ([401,403].includes(response.status) || ['unauthorized','forbidden'].includes(reason)) setError('denied')
            else if ([404,405].includes(response.status) || ['unsupported','preview-only'].includes(reason) || !result) setError('unavailable')
            else setError('failed')
          }
        } catch {
          if (request.current === controller) {
            setState(null)
            setError(window.__LIANXI_PREVIEW__ === true ? 'unavailable' : 'failed')
          }
        } finally {
          clearTimeout(timer)
          if (request.current === controller) { request.current = null; setBusy(false) }
        }
      }
      useEffect(() => {
        if (!active) return
        setState(null)
        send()
        return () => {
          request.current?.abort()
          request.current = null
        }
      }, [active, config.selfEvolutionEnabled, config.reviewEnabled, config.auditEnabled])

      if (!active) return null
      const [min,max] = REPLY_LIMITS[key]
      const pendingFor = field => state?.pending?.some(p => p.key === field)
      const value = Number(draft)
      const valid = /^\d+$/.test(draft) && validReplyValue(key, value)
      const changed = valid && !pendingFor(key) && value !== state?.settings[key]
      const diff = (key, from, to) => tr(key) + ' ' + from + ' → ' + to
      const propose = event => {
        event.preventDefault()
        if (canPropose && changed && !busy) send({ action:'propose', key, value, revision:state.revision })
      }
      const row = (item, rollback) => {
        const action = rollback ? 'rollback' : 'approve'
        const expired = !rollback && item.expired === true
        const change = rollback ? diff(item.key, item.after, item.before) : diff(item.key, item.before, item.after)
        const intent = { action, pid:item.pid, revision:state.revision }
        return h('li', { key:item.pid, className:'lx-evolution-entry', 'data-lianxi-evolution-item':action },
          h('strong', null, change, expired ? ' · ' + tr('expiredLabel') : ''),
          h('div', { className:'lx-evolution-actions' },
            !rollback && h('button', { type:'button', className:'lx-light-act', disabled:busy,
              'data-lianxi-evolution-action':'reject', onClick:() => send({ ...intent, action:'reject' }) }, tr('reject')),
            h('button', { type:'button', className:'lx-primary', disabled:busy || expired || (rollback ? pendingFor(item.key) : !canApprove),
              'data-lianxi-evolution-action':action, onClick:() => !expired && setConfirm({ intent, change }) }, tr(action))))
      }
      return h('section', { className:'lx-section lx-evolution', 'data-lianxi-group':'evolution' },
        h('div', { className:'lx-evolution-title' },
          h('h3', { className:'lx-section-title' }, tr('title')),
          h('button', { type:'button', className:'lx-light-act', disabled:busy,
            'data-lianxi-evolution-action':'refresh', onClick:() => send() }, tr('refresh'))),
        h('p', { className:'lx-sub' }, tr('scope')),
        busy && h('p', { className:'lx-sub', role:'status' }, tr('loading')),
        error && h('p', { className:'lx-notice', role:'alert', 'data-lianxi-notice':'error', 'data-lianxi-evolution-error':error }, tr(error)),
        notice && h('p', { className:'lx-notice', role:'status' }, tr(notice)),
        state && h('div', { className:'lx-evolution-content' },
          h('p', { className:'lx-notice', 'data-lianxi-evolution-current':true }, tr('current', state.settings)),
          !state.enabled && h('p', { className:'lx-sub' }, tr('disabled')),
          state.enabled && !governed && h('p', { className:'lx-sub' }, tr('guarded')),
          state.enabled && governed && !state.canPropose && h('p', { className:'lx-sub' }, tr(state.pending.length < 2 ? 'limit' : 'locked')),
          pendingFor(key) && h('p', { className:'lx-sub' }, tr('pendingKey')),
          canPropose && h('form', { className:'lx-evolution-propose', noValidate:true, onSubmit:propose },
            h('label', null, tr('setting'), h('select', { className:'lx-select', disabled:busy,
              value:key, onChange:event => {
                if (!Object.hasOwn(REPLY_LIMITS, event.target.value)) return
                setKey(event.target.value); setDraft(''); setNotice('')
              } },
              Object.keys(REPLY_LIMITS).map(id=>h('option', { key:id, value:id }, tr(id))))),
            h('label', null, tr('value', { min,max }), h('input', {
              className:'lx-input', type:'number', inputMode:'numeric', min,max,step:1,required:true,disabled:busy || pendingFor(key),
              value:draft, 'aria-invalid':!!draft && !valid, onChange:event => { setDraft(event.target.value); setNotice('') },
            })),
            h('div', { className:'lx-evolution-actions' },
              h('span', { className:'lx-sub', role:'status' }, changed ? diff(key,state.settings[key],value)
                : draft ? tr(valid ? 'same' : 'invalid') : ''),
              h('button', { className:'lx-primary', type:'submit', disabled:busy || !changed,
                'data-lianxi-evolution-action':'propose' }, tr('propose')))),
          state.pending.length > 0 && h('div', null, h('h4', null, tr('pending')),
            h('p', { className:'lx-sub' }, tr('expiry')),
            h('ul', { className:'lx-list' }, state.pending.map(item=>row(item,false)))),
          state.active.length > 0 && h('div', null, h('h4', null, tr('active')),
            h('ul', { className:'lx-list' }, state.active.map(item=>row(item,true)))),
          confirm && h(ConfirmDialog, { title:tr(confirm.intent.action + 'Title'), body:confirm.change,
            cancelLabel:t('settings.confirm.cancel'), confirmLabel:tr(confirm.intent.action),
            onCancel:() => setConfirm(null), onConfirm:() => {
              if (confirm.intent.revision === state.revision && (confirm.intent.action === 'rollback' || canApprove)) send(confirm.intent)
            } })))
    }

    const displayScope=(scope,tr,wt)=>scope==='global'?wt('global'):scope==='local'?wt('localOnly'):
      tr('private',{scope:scope.slice(0,6).toUpperCase()})
    const methodRef=row=>({scope:row.scope,id:row.id,revision:row.revision})
    const methodWords=s=>s.split(/[、，,；;\n]/u).map(x=>x.trim()).filter(Boolean)

    function SkillEditor({editor,authored,wt,tr,locked,model,busy,submit,cancel,authorize}) {
      const {row,mode}=editor
      const ai=mode==='generate'
      const source=row?.draft?.value ?? row?.active?.value ?? editor.seed?.value
      const [scope,select]=useState(row?.scope ?? editor.seed?.scope ?? (authored.global?'global':authored.scopes.length?'':'local'))
      const [fields,change]=useState(()=>source?{title:source.title,triggers:source.triggers.join('、'),
        method:source.method,exceptions:source.exceptions.join('、'),cases:source.cases,instruction:''}:
        {title:'',triggers:'',method:'',exceptions:'',cases:[],instruction:''})
      const [dirty,mark]=useState(false)
      const [error,warn]=useState(null)
      const set=(key,value)=>{mark(true);warn(null);change(old=>({...old,[key]:value}))}
      const input=(name,value,onChange,maxLength,rows=0,label=name,placeholder=name+'Hint')=>
        h('label',{className:'lx-method-field'},h('span',null,wt(label)),
          h(rows?'textarea':'input',{value,rows:rows||undefined,maxLength,placeholder:wt(placeholder),
            disabled:busy,'data-lianxi-write-field':name,onChange:e=>onChange(e.target.value)}))
      const field=(key,n,rows=0)=>input(key,fields[key],s=>set(key,s),n,rows)
      const editCase=(index,patch)=>set('cases',fields.cases.map((c,i)=>index===i?{...c,...patch}:c))
      const unavailable=!model?'needsPermission':!authored.modelReady?'notConnected':null
      function save() {
        if (!scope) return warn('choose')
        const command=row?{action:mode,...methodRef(row)}:{action:mode,scope}
        if (ai) {
          if (!fields.instruction.trim()) return warn(row?'rewrite':'instruction')
          submit({...command,instruction:fields.instruction.trim()})
          return
        }
        const value={title:fields.title.trim(),method:fields.method.trim(),triggers:methodWords(fields.triggers),
          exceptions:methodWords(fields.exceptions),cases:fields.cases.map(c=>({...c,input:c.input.trim(),check:c.check.trim()}))}
        const valid=phrases=>phrases.length<=6 && phrases.every(x=>[...x].length>=2 && [...x].length<=32)
        if (!value.title || !value.method || !value.triggers.length || !valid(value.triggers) || !valid(value.exceptions) ||
            value.cases.some(c=>!c.input || !c.check) || new Set(value.cases.map(c=>c.input)).size!==value.cases.length) return warn('shape')
        if (row?.scope==='local' && scope!=='local') command.target=scope
        submit({...command,value})
      }
      const title=ai?(row?'redraft':'ai'):(row?.draft?'edit':row?'revision':'compose')
      return h('div',{className:'lx-method-editor','data-lianxi-write-editor':mode},
        h('div',{className:'lx-skill-head'},h('strong',null,wt(title)),
          h('button',{type:'button',className:'lx-light-act',disabled:busy,'data-lianxi-write':'cancel',onClick:()=>cancel(dirty)},wt('cancel'))),
        ai && unavailable ? h('div',{className:'lx-method-help',role:'status'},wt(unavailable),
          !model && h('button',{className:'lx-primary',type:'button',disabled:busy||locked,
            'data-lianxi-write':'authorize',onClick:authorize},tr('allowModel'))) : h('div',{className:'lx-method-fields'},
          row && (scope!=='local' && row.scope!=='local' || ai) ? h('p',{className:'lx-sub'},displayScope(row.scope,tr,wt)) :
            h('label',{className:'lx-method-field'},h('span',null,wt('scope')),
              h('select',{value:scope,disabled:busy,'data-lianxi-write-field':'scope',onChange:e=>{select(e.target.value);warn(null)}},
                authored.global ? h('option',{value:'global'},wt('global')) : h('option',{value:'',disabled:true},wt('choose')),
                authored.scopes.map(s=>h('option',{key:s.id,value:s.id},s.channel+' · '+s.label+' · '+
                  new Date(s.lastAt).toLocaleString(undefined,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}))),
                h('option',{value:'local'},wt('local')))),
          scope==='local' && h('p',{className:'lx-sub'},wt('unbound')),
          scope==='global' && h('p',{className:'lx-sub'},wt('globalHint')),
          editor.seed && h('p',{className:'lx-sub'},wt('adaptHelp')),
          ai ? h('div',{className:'lx-method-fields'},
            source && h('p',{className:'lx-method-preview'},source.method),
            input('instruction',fields.instruction,s=>set('instruction',s),240,4,row?'rewrite':'instruction',row?'rewriteHint':'instructionHint'),
            h('p',{className:'lx-sub'},wt('offerHelp'))) :
          h('div',{className:'lx-method-fields'},field('title',32),field('triggers',196),h('p',{className:'lx-sub'},wt('triggersHelp')),
            field('method',1200,6),
            h('p',{className:'lx-sub'},wt('bodyHelp')+' '+Array.from(fields.method).length+'/1200'),
            field('exceptions',196),
            h('div',{className:'lx-method-cases'},
              h('div',{className:'lx-skill-head'},h('strong',null,wt('cases')+' · '+fields.cases.length),
                h('button',{type:'button',className:'lx-light-act',disabled:busy||fields.cases.length>=6,'data-lianxi-write':'add',
                  onClick:()=>set('cases',[...fields.cases,{input:'',apply:!fields.cases.some(c=>c.apply),check:''}])},wt('add'))),
              h('p',{className:'lx-sub'},wt('caseHelp')),
              fields.cases.map((c,i)=>h('div',{className:'lx-method-case',key:i},
                h('div',{className:'lx-skill-head'},h('b',null,String(i+1).padStart(2,'0')),
                  h('button',{type:'button',className:'lx-light-act',disabled:busy,'data-lianxi-write':'remove',
                    onClick:()=>set('cases',fields.cases.filter((_,j)=>j!==i))},wt('remove'))),
                input('sample',c.input,s=>editCase(i,{input:s}),120),
                h('div',{className:'lx-method-pair'},[true,false].map(apply=>h('button',{key:String(apply),type:'button',className:'lx-light-act',
                  disabled:busy,'aria-pressed':c.apply===apply,onClick:()=>editCase(i,{apply})},wt(apply?'yes':'no')))),
                input('goal',c.check,s=>editCase(i,{check:s}),100)))),
            h('p',{className:'lx-sub'},wt('editHelp'))),
          error && h('p',{className:'lx-notice',role:'alert'},wt(error)),
          h('button',{type:'button',disabled:locked||busy,className:'lx-primary','data-lianxi-write':mode,onClick:save},
            h(Glyph,{name:ai?'spark':'feather',size:17}),wt(mode))))
    }

    function WrittenSkill({row,group,wt,tr,model,ready,automatic,locked,busy,start,submit}) {
      const {active,draft,result,scope}=row
      const reviewing=group==='pending'
      const archived=group==='history'
      const doc=reviewing?draft:active
      const [edition,setEdition]=useState(row.version)
      const ref=methodRef(row)
      const tests=draft?.value.cases
      const paired=tests?.some(c=>c.apply) && tests.some(c=>!c.apply)
      const canModel=paired && model && ready && row.validScope && !row.withdrawn
      const act=(action,primary=false,disabled=locked,extra={})=>h('button',{type:'button',className:primary?'lx-primary':'lx-light-act',
        disabled:busy||disabled,'data-lianxi-write':action,onClick:()=>submit({action,...ref,...extra})},wt(action))
      const edit=(op,label)=>h('button',{type:'button',disabled:locked||busy,className:'lx-light-act','data-lianxi-write':label,
        onClick:()=>start(op,row)},wt(label))
      function info(value) {
        return h('div',{className:'lx-method-preview'},
          h('span',null,wt('triggers')+' · '+value.triggers.join('、')),
          h('p',null,value.method),
          value.exceptions.length>0 && h('span',null,wt('exceptions')+' · '+value.exceptions.join('、')))
      }
      function diff(old,next) {
        const changes=['title','triggers','method','exceptions'].filter(k=>JSON.stringify(old[k])!==JSON.stringify(next[k]))
        const display=v=>Array.isArray(v)?v.join('、'):v
        const changedCases=JSON.stringify(old.cases)!==JSON.stringify(next.cases)
        return h('details',{className:'lx-method-diff'},h('summary',null,wt('diff')+' · '+wt('edition',{n:active.version})),
          changes.map(k=>h('div',{key:k,className:'lx-method-example'},
            h('b',null,wt(k)),h('del',null,wt('old')+' · '+display(old[k])),h('ins',null,wt('next')+' · '+display(next[k])))),
          changedCases && h('div',{className:'lx-method-example'},h('b',null,wt('cases')),
            old.cases.map((c,i)=>h('del',{key:i},c.input+' · '+wt(c.apply?'yes':'no')+' · '+c.check)),
            next.cases.map((c,i)=>h('ins',{key:i},c.input+' · '+wt(c.apply?'yes':'no')+' · '+c.check))))
      }
      function checks(r) {
        return h('details',{className:'lx-method-results','data-pass':r.passed,'data-lianxi-write-results':r.mode},
          h('summary',null,wt(r.mode==='model'?'modelResult':'localResult')+' · '+wt('score',{before:r.currentScore,after:r.draftScore,n:r.checks.length})),
          r.checks.map((c,i)=>h('p',{key:i,'data-pass':c.draft},
            h('b',null,wt('verdict',{prior:wt(c.current?'matched':'failed'),next:wt(c.draft?'matched':'failed')})),
            c.input ? wt(c.apply?'yes':'no')+' · '+c.input : wt('peer'),
            c.marks?.map((mark,j)=>h('span',{key:j,className:'lx-sub'},h('br'),mark.check+' · '+
              wt('verdict',{prior:wt(mark.current?'matched':'failed'),next:wt(mark.draft?'matched':'failed')}))))))
      }
      return h('li',{className:'lx-skill-item lx-method-item','data-lianxi-write-item':row.id},
        h('div',{className:'lx-skill-head'},h('strong',null,doc?.value.title ?? row.lastTitle),
          h('span',{className:'lx-skill-scope'},displayScope(scope,tr,wt))),
        !archived && h('p',{className:'lx-sub'},wt(doc.by)+' · '+(reviewing?wt('draft'):wt('edition',{n:active.version})),
          !reviewing && ' · '+tr(active.adoptedBy==='engine'?'automatic':'activeByOwner')),
        reviewing && active && diff(active.value,doc.value),
        !archived && info(doc.value),
        group==='active' && active.result && h('p',{className:'lx-sub'},wt('inspect')+' · ',
          wt(active.result.mode==='model'?'modelResult':'localResult')+' '+active.result.draftScore+'/'+active.result.total),
        group==='active' && h('p',{className:'lx-sub'},wt('offers',{n:row.offers})),
        reviewing && tests.length>0 && h('details',null,h('summary',null,wt('cases')+' · '+tests.length),
          tests.map((c,i)=>h('div',{className:'lx-method-example',key:i},h('b',null,wt(c.apply?'yes':'no')),h('p',null,c.input),h('span',null,c.check)))),
        reviewing && result?.local && checks(result.local),
        reviewing && result && checks(result),
        reviewing && h('div',{className:'lx-method-notes'},
          !row.validScope && h('p',null,wt('bind')),
          row.withdrawn && h('p',null,wt('sourceMissing')),
          row.needsRetest ? h('p',null,wt('conflict')) :
            !result ? h('p',null,wt('needsTest')) :
            !result.passed ? h('p',null,wt('bad')) :
            result.mode==='local' ? h('p',null,wt('needsModel')) :
            (result.delegated || automatic) && result.improved===false && h('p',null,wt('noGain')),
          !paired && h('p',null,wt('needBoth')),
          !row.canAdopt && (!model || !ready) && h('p',null,wt(model?'notConnected':'needsPermission'))),
        archived && h('label',{className:'lx-method-field'},h('span',null,wt('selectVersion')),
          h('select',{value:edition,disabled:busy||!!draft,'data-lianxi-write-field':'version',onChange:e=>setEdition(Number(e.target.value))},
            Array.from({length:row.version},(_,n)=>row.version-n).map(n=>h('option',{key:n,value:n},wt('edition',{n}))))),
        actionRow(tr('more'),[
          archived && act('restore',true,locked||!!draft,{version:edition}),
          !archived && (reviewing || !draft) && !row.suggestion && edit('save',reviewing?'edit':'revision'),
          reviewing && !canModel && (!result || row.needsRetest) && act('test',true),
          reviewing && canModel && !row.canAdopt && act('compare',true),
          reviewing && row.canAdopt && act('adopt',true),
          !reviewing && active && (!archived || !row.enabled) && act('withdraw',false,false),
        ],[
          !archived && (reviewing || !draft) && !row.suggestion && edit('generate','redraft'),
          reviewing && canModel && (!result || row.needsRetest) && act('test',false),
          reviewing && canModel && row.canAdopt && act('compare',false),
          reviewing && canModel && automatic && (result?.mode!=='model' || (result.improved && row.canAdopt)) && act('delegate'),
          reviewing && act('discard',false,false),
          group==='active' && act('download',false,false),
          group==='active' && scope!=='global' && !draft && h('button',{type:'button',className:'lx-light-act',
            disabled:locked||busy,'data-lianxi-write':'share',onClick:()=>start('save',null,{scope:'global',
              value:{...active.value,cases:[]}})},wt('share')),
        ]))
    }

    const SKILL_TYPES = ['concise-reply','answer-first','listen-first','one-step','verify-first','confirm-scope']
    const SKILL_MESSAGES = new Set(['skill-conflict','skill-storage','unchanged','not-connected','budget','busy','incomplete','cancelled','withdrawn','privacy','bad-response',
      'regression','unmet','expired','changed','unavailable','timeout','paused','superseded','related-changed','review-required',
      'limit','inactive','model','stale','integrity','forbidden','unsupported'])
    const skillGroup = row => ['candidate','drafted','evaluated'].includes(row.state) ? 'pending'
      : row.state === 'approved' && row.active ? 'active' : 'history'

    // 所有者进入独立页才自动读取。旧设置栏保留手动入口，不在后台读取或提交。
    function SkillPanel({t,config,active,pending,toggle,apply,standalone=false}) {
      const [source,setSource]=useState(null)
      const [review,setReview]=useState(null)
      const [editor,setEditor]=useState(null)
      const [modelBusy,setModelBusy]=useState(false)
      const editorStart=useRef(null)
      const [view,setView]=useState(null)
      const [busy,setBusy]=useState(false)
      const [failure,setFailure]=useState(null)
      const [notice,setNotice]=useState(null)
      const [confirm,setConfirm]=useState(null)
      const request=useRef(null)
      const latest=useRef(null)
      const intent=useRef(null)
      const polls=useRef(0)
      const streamRevision=useRef(null)
      const pageStart=useRef(null)
      const [updated,setUpdated]=useState(0)
      const translateSkill=namedText(t)
      const tr=(name,args)=>translateSkill('settings.skills.'+name,args)
      const wt=(name,args)=>tr('write.'+name,args)
      const authored=standalone && Array.isArray(review?.authored?.scopes) && Array.isArray(review.authored.items) && review.authored
      const reason=code=>tr('reason.'+(SKILL_MESSAGES.has(code) ? code : 'unknown'))
      const automatic=config.skillAutoAdoptEnabled===true
      const model=config.skillModelReviewEnabled===true
      const enabled=config.selfEvolutionEnabled===true && config.reviewEnabled===true && config.auditEnabled===true
      const quota=review?.quota
      const exhausted=config.skillDailyLimit===0 || quota?.remaining===0
      const suspended=config.engineEnabled===false || config.workModeEnabled===true
      const paused=!enabled || suspended || review?.enabled===false || !!review?.quotaError
      const running=review?.items.some(row=>['pending','running'].includes(row.modelReview?.status))

      function dismiss() {
        intent.current=null
        setConfirm(null)
      }
      function startEditor(mode,row,seed) {
        setFailure(null)
        setNotice(null)
        setEditor({mode,row,seed})
      }
      function cancelEditor(dirty) {
        if (dirty) return setConfirm({clear:true})
        dismiss()
        setEditor(null)
        setFailure(null)
      }
      function submit(payload) {
        if (payload.action==='save' || payload.action==='test' || payload.action==='prepare') return send(payload,'author',1)
        const explanations={generate:'confirmGenerate',compare:'confirmCompare',delegate:'confirmDelegate',
          adopt:payload.scope==='global'?'globalAccept':'acceptScope',dismiss:'confirmDismiss',discard:'confirmDiscard',withdraw:'confirmWithdraw',restore:'confirmRestore',download:'confirmDownload'}
        intent.current=payload
        const scope=displayScope(payload.scope,tr,wt)
        const sameResult=payload.action==='delegate' && authored.items.find(r=>r.id===payload.id)?.result?.improved
        setConfirm({payload,writing:true,scope,hint:sameResult?'reuse':explanations[payload.action]})
      }
      useEffect(()=>{
        if (editor) editorStart.current?.scrollIntoView?.({block:'nearest'})
      },[editor])
      useEffect(()=>{
        setSource(null)
        setReview(null)
        setEditor(null)
        setModelBusy(false)
        setView(null)
        dismiss()
        setBusy(false)
        setFailure(null)
        setNotice(null)
        if (active && standalone) send(null,'open',1)
        return ()=>{
          request.current?.abort()
          request.current=null
          latest.current=null
          intent.current=null
        }
      },[active,standalone,config.selfEvolutionEnabled,config.reviewEnabled,config.auditEnabled,
        config.engineEnabled,config.workModeEnabled,automatic,model,config.skillDailyLimit])
      // 只有正在查看技能的所有者订阅变更号。模型、技能详情和对话原文均不进推送。
      useEffect(()=>{
        if (!standalone || !active) return
        return statusHub.subscribe(status=>{
          if (status?.studio!==true || !Number.isSafeInteger(status.skillRevision)) return
          const before=streamRevision.current
          streamRevision.current=status.skillRevision
          if (before!==null && before!==status.skillRevision) setUpdated(v=>v+1)
        },()=>{})
      },[standalone,active])
      useEffect(()=>{
        if (!active || !standalone || !updated || busy || pending || confirm || editor) return
        const timer=setTimeout(()=>{ setUpdated(0); send(null,'sync') },180)
        return ()=>clearTimeout(timer)
      },[active,standalone,updated,busy,pending,confirm,editor])
      useEffect(()=>{
        if (!active || !standalone || !model || paused || !running || pending || busy || confirm || editor || polls.current>=5) return
        const timer=setTimeout(()=>send(null,'poll'),3000)
        return ()=>clearTimeout(timer)
      },[active,standalone,model,paused,running,pending,busy,confirm,review,editor])
      if (!active) return null

      async function send(body,why='action',page=review?.pagination?.page,progressPage=review?.progressPagination?.page) {
        if (request.current || (body && (pending || latest.current!==review))) return
        const controller=new AbortController()
        request.current=controller
        const author=why==='author'
        const thinking=author && ['generate','compare','delegate'].includes(body.action) && confirm?.hint!=='reuse'
        const timeout=thinking && Number.isFinite(config.modelTimeoutMs)?config.modelTimeoutMs*3+10000:thinking?190000:10000
        const timer=setTimeout(()=>controller.abort(),timeout)
        setModelBusy(thinking)
        if (author) editorStart.current?.scrollIntoView?.({block:'nearest'})
        if (why==='poll') polls.current++
        else if (why!=='sync') polls.current=0
        dismiss()
        setBusy(true)
        setFailure(null)
        if (why!=='sync') setNotice(null)
        try {
          const params=new URLSearchParams()
          if (author) params.set('author','1')
          if (Number.isSafeInteger(page) && page>1) params.set('page',page)
          if (Number.isSafeInteger(progressPage) && progressPage>1) params.set('progressPage',progressPage)
          const query=params.size ? '?'+params : ''
          const result=await fetch(API_BASE+'/skill-evolution'+query,{
            method:body?'POST':'GET',signal:controller.signal,cache:'no-store',mode:'same-origin',credentials:'same-origin',redirect:'error',
            ...(body?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),
          })
          const data=await result.json()
          if (request.current!==controller) return
          if (author && controller.signal.aborted) {setFailure(reason('cancelled'));return}
          if (author && body.action==='download' && result.ok && data?.ok && typeof data.document==='string') {
            const url=URL.createObjectURL(new Blob([data.document],{type:'text/markdown;charset=utf-8'}))
            const link=document.createElement('a')
            link.href=url
            link.download='SKILL.md'
            link.click()
            setTimeout(()=>URL.revokeObjectURL(url),30000)
            setNotice(t('portable.download'))
            return
          }
          if (result.ok===false || !data?.ok || !Array.isArray(data.state?.items)) {
            const code=data?.reason
            if (author && code!=='forbidden' && code!=='integrity') {
              const hints={'unsafe-draft':'invalid',invalid:'invalid',duplicate:'duplicate',unchanged:'unchanged',
                budget:'modelBudget',incomplete:'needBoth',stale:'expired',withdrawn:'expired',disabled:'needsPermission'}
              setFailure(Object.hasOwn(hints,code)?wt(hints[code]):SKILL_MESSAGES.has(code)?reason(code):wt('actionFailed'))
              return
            }
            setEditor(null)
            setFailure(code==='disabled' ? tr('disabled') : SKILL_MESSAGES.has(code) ? reason(code) : tr('failed'))
            latest.current=null
            setReview(null)
            return
          }
          latest.current=data.state
          setReview(data.state)
          if (author) {
            const changed=data.state.authored?.items.find(item=>item.id===data.focus)
            setEditor(null)
            setView(changed?.draft?'pending':changed?.enabled?'active':changed?'history':null)
            const feedback={save:'updated',generate:'updated',prepare:'updated',dismiss:'dismissed',test:'tested',compare:'tested',delegate:changed?.draft?'tested':'active',
              withdraw:'inactive',adopt:'active',restore:'copied',discard:'dropped'}
            setNotice(wt(feedback[body.action]))
            editorStart.current?.scrollIntoView?.({block:'nearest'})
          } else if (body) {
            const changed=data.state.items.find(row=>row.id===body.id)
            setView(changed ? skillGroup(changed) : null)
            setNotice(tr('saved'))
          } else if (why==='refresh') setNotice(tr('refreshed'))
          else if (why==='page' || why==='progress') {
            setSource(null)
            if (why==='progress') setView('progress')
            else if (!data.state.items.some(row=>skillGroup(row)===view)) setView(null)
            pageStart.current?.scrollIntoView?.({block:'nearest'})
          }
        } catch {
          if (request.current===controller) {
            if (author) {
              setFailure(controller.signal.aborted?reason('cancelled'):wt('actionFailed'))
              return
            }
            latest.current=null
            setReview(null)
            setFailure(tr('failed'))
          }
        } finally {
          clearTimeout(timer)
          if (request.current===controller) {request.current=null;setBusy(false);setModelBusy(false)}
        }
      }

      const stamped=at=>Number.isFinite(at) && Number.isFinite(new Date(at).getTime())
        ? new Date(at).toLocaleDateString(t('status.experience.locale')) : null
      function topic(row) {
        return h('div',{className:'lx-skill-head'},
          h('strong',null,tr(row.category)),
          row.scope && h('span',{className:'lx-skill-scope'},row.audience==='global'?wt('global'):tr('private',{scope:row.scope})))
      }
      function progress(row) {
        const at=stamped(row.lastAt)
        return h('li',{key:row.scope+'-'+row.category,className:'lx-skill-item','data-lianxi-skill-progress':row.category},
          topic(row),
          h('div',{className:'lx-skill-head'},
            h('span',null,tr('progressCount',{count:row.count,required:row.required})),
            at && h('span',{className:'lx-sub'},tr('updated',{at}))),
          h('div',{className:'lx-skill-track','aria-hidden':true},
            Array.from({length:row.required},(_,n)=>h('i',{key:n,'data-filled':n<row.count}))),
          (row.waiting || row.improving) && h('p',{className:'lx-sub'},tr(row.waiting?'waiting':'improving')))
      }
      function examples() {
        return h('div',{className:'lx-skill-examples'},
          h('h4',null,tr('learning')),h('p',{className:'lx-sub'},tr('examples')),
          h('dl',null,SKILL_TYPES.map(kind=>h('div',{key:kind},
            h('dt',null,tr(kind)),h('dd',{lang:'zh'},tr('example.'+kind))))))
      }

      function comparison(row) {
        const total=row.checks?.length
        if (!total) return null
        return h('details',{'data-lianxi-skill-comparison':true},
          h('summary',null,tr('scores',{before:row.currentScore+'/'+total,after:row.draftScore+'/'+total})),
          h('p',{className:'lx-sub'},tr('explain')),
          h('ul',{className:'lx-skill-checks'},row.checks.map((c,index)=>h('li',{key:index},
            h('div',{className:'lx-skill-head'},c.name,h('span',null,tr(c.current?'pass':'miss')+' → '+tr(c.draft?'pass':'miss'))),
            ['input','before','after'].map(field=>typeof c[field]==='string' &&
              h('p',{key:field,dir:'auto'},h('b',null,tr(field)),field!=='input' && c[field]==='' ? tr('noHint') : c[field]))))))
      }
      function reviewStatus(status) {
        if (!status || !['pending','running','passed','held'].includes(status.status)) return null
        const scored=[status.currentScore,status.draftScore,status.total].every(Number.isFinite)
        const complete=scored && Array.isArray(status.checks) && status.checks.length===status.total
        let message=status.reason && reason(status.reason)
        if (status.reason==='unchanged') {
          if (!scored) message=tr('noChoice')
          else if (status.draftScore>status.currentScore) message=tr('blindTie')
        }
        // 早期版本用同一个原因码表示所有未满分的情况。只按已有逐题成绩解释。
        if (complete && status.reason==='regression' && status.draftScore<status.total) {
          message=status.checks.some(c=>c.current && !c.draft)?tr('lost'):reason('unmet')
        }
        return h('div',{className:'lx-skill-note','data-lianxi-skill-model':status.status},
          h('strong',null,tr('modelTitle')+' · '+tr('model.'+status.status)),
          scored && h('p',null,tr('model.scores',{a:status.currentScore,b:status.draftScore,total:status.total})),
          complete &&
            h('ul',{className:'lx-skill-checks'},status.checks.map((c,i)=>h('li',{key:i},
              h('div',{className:'lx-skill-head'},c.name,
                h('span',null,tr(c.current?'pass':'miss')+' → '+tr(c.draft?'pass':'miss')))))),
          message && h('p',null,message))
      }
      function preview({id,markdown}) {
        // 只排版固定模板的二级标题。其余内容始终作为文本节点，不解析 HTML 或外部链接。
        const sections=markdown.split(/^## /mu).slice(1)
        if (!sections.length) return h('pre',{className:'lx-skill-preview'},markdown)
        const raw=source===id
        return h('div',null,
          raw ? h('pre',{className:'lx-skill-preview'},markdown)
            : h('div',{className:'lx-skill-preview'},sections.map((part,i)=>{
              const [title,...body]=part.trim().split('\n')
              return h('div',{key:i},h('h4',null,title),body.join('\n'))
            })),
          h('button',{type:'button',className:'lx-light-act lx-skill-source','aria-pressed':raw,
            onClick:()=>setSource(raw?null:id)},tr(raw?'readable':'raw')))
      }
      const checked=row=>(!row.modelReview || row.modelReview.status==='passed') &&
        row.checks?.length>0 && row.draftScore===row.checks.length &&
        (row.draftScore>row.currentScore || row.modelReview?.status==='passed')
      function item(row) {
        const references=authored && row.active ? authored.scopes.filter(s=>s.label===row.scope) : []
        const {id,state,category,revision}=row
        const byLianxi=row.adoptedBy==='engine'
        const approved=state==='approved'
        const exported=row.exported===true || (row.exported===undefined && approved && !byLianxi && !!row.slug)
        const dates=row.evidence?.map(entry=>stamped(entry.at)).filter(Boolean)
        const latestCheck=checked(row)
        const blocked=['withdrawn','superseded','regression','related-changed','model'].includes(row.blocker)
        const button=(action,hint,locked=false)=>{
          const readOnly=action==='reject' || action==='rollback'
          const free=action==='activate' && approved
          const disabled=busy || pending || locked || (!readOnly && (paused || (!free && exhausted)))
          const choose=()=>{
            if (disabled || request.current || latest.current!==review) return
            const payload={action,id,revision}
            if (!hint) return send(payload)
            intent.current=payload
            setConfirm({payload,hint:action==='activate' && row.audience==='global'?'activateGlobalHint':hint,
              category,scope:row.audience==='global'?wt('global'):row.scope})
          }
          const primary=action==='activate' || (action==='approve' && !row.canActivate)
          const label=action==='activate' && row.audience==='global'?'activateGlobal':action
          return h('button',{type:'button',className:primary?'lx-primary':'lx-light-act',
            disabled,'data-lianxi-skill-action':action,onClick:choose},tr(hint==='recheckHint'?'recheck':label))
        }
        return h('li',{key:id,className:'lx-skill-item','data-lianxi-skill-state':state},
          topic(row),
          h('div',{className:'lx-skill-meta'},
            h('b',null,Number.isSafeInteger(row.replacedBy)?tr('replacedBy',{n:row.replacedBy}):tr(approved && exported && !row.active?'exported':state)),
            Number.isSafeInteger(row.version) && h('span',null,tr('version',{n:row.version})),
            Number.isSafeInteger(row.level) && h('span',null,tr('level',{n:row.level})),
            row.latest===true && h('span',null,tr('latest')),
            Number.isSafeInteger(row.evidenceCount) && h('span',null,tr('count',{n:row.evidenceCount}))),
          approved && h('p',{className:'lx-sub','data-lianxi-adopted':byLianxi?'auto':'owner'},
            tr(byLianxi ? 'automatic' : exported ? 'manual' : 'activeByOwner'),
            typeof row.active==='boolean' && ' · '+tr(row.active?(row.audience==='global'?'appliedGlobal':'applied'):exported?'exportOnly':'dormant')),
          skillGroup(row)==='pending' && h('p',{className:'lx-sub'},
            row.canRelearn && automatic && model && Number.isInteger(row.relearnCount)
              ? tr('relearn',{n:row.relearnCount}) : tr(row.autoEligible && automatic?'autoPending':'manualPending')),
          row.previousMethod && h('p',{className:'lx-skill-copy'},
            h('b',null,Number.isSafeInteger(row.previousVersion) ? tr('previous',{n:row.previousVersion}) : tr('beforeMethod')),row.previousMethod),
          row.method && h('p',{className:'lx-skill-copy'},h('b',null,tr('method')),row.method),
          row.checks?.some(check=>check.name==='同类新说法') && h('p',{className:'lx-sub'},tr('recurring')),
          Number.isSafeInteger(row.usage?.applied) && Number.isSafeInteger(row.usage?.corrected) &&
            h('p',{className:'lx-sub'},tr('usageCount',row.usage)),
          dates?.length>0 && h('p',{className:'lx-sub'},tr('evidence')+' · '+dates.join('、')),
          row.links?.length>0 && h('div',{className:'lx-skill-note'},
            h('h4',null,tr('links')),
            row.links.map((link,i)=>h('p',{key:i},tr(link.category)+' · '+tr(link.decision),link.reason && ' · '+link.reason))),
          row.markdown && h('details',null,h('summary',null,tr('proposal')),preview(row)),
          comparison(row),
          reviewStatus(row.modelReview),
          row.blocker && row.blocker!=='model' && h('p',{className:'lx-sub'},reason(row.blocker)),
          exported && row.slug && h('code',null,'skill-drafts/'+row.slug+'/SKILL.md'),
          h('div',{className:'lx-evolution-actions'},
            references.length===1 && h('button',{type:'button',className:'lx-light-act','data-lianxi-write':'adapt',disabled:locked||busy,
              onClick:()=>startEditor('save',null,{scope:row.audience==='global'?'global':references[0].id,
                value:{title:tr(row.category),method:row.method,triggers:[],exceptions:[],cases:[]}})},wt('adapt')),
            skillGroup(row)==='pending' && button('reject','rejectHint'),
            state==='candidate' && button('draft',null,blocked),
            state==='drafted' && button('evaluate',null,blocked),
            row.canRetry===true && enabled && (!row.modelReview || model) &&
              button('retry',row.modelReview?'retryHint':'recheckHint'),
            state==='evaluated' && button('approve','confirmFile',blocked || !latestCheck),
            row.canActivate===true && (state==='evaluated' || approved) && button('activate',exported?'activateKept':'activateHint',
              blocked || (state==='evaluated' && !latestCheck)),
            approved && row.canRollback!==false && button('rollback',byLianxi?'withdrawAuto':exported?'rollbackHint':'withdrawRule')))
      }

      const groups=[]
      if (review) {
        for (const name of ['pending','progress','active','history']) {
          if (name==='progress' && !Array.isArray(review.progress) && review.enabled) continue
          const items=name==='progress' ? (review.enabled ? review.progress : []) : review.items.filter(row=>skillGroup(row)===name)
          if (authored && name!=='progress' && !(review.pagination?.page>1)) {
            const writing=authored.items.filter(r=>name==='pending'?r.draft || r.suggestion:name==='active'?r.enabled:r.version>0)
            items.unshift(...writing.map(row=>({written:row})))
          }
          groups.push({name,items})
        }
      }
      // 待审核含手写和聊天纠正。仅用服务端的授权与成绩分类，筛选操作不发起回测。
      const stages={candidate:[],drafts:[],adopt:[]}
      if (standalone && groups.length) {
        for (const row of groups.find(group=>group.name==='pending').items) {
          const ready=row.written ? row.written.canAdopt && !row.written.needsRetest
            : row.state==='evaluated' && row.canActivate && !row.blocker && checked(row)
          stages[ready?'adopt':row.state==='candidate' || row.written?.suggestion?'candidate':'drafts'].push(row)
        }
      }
      const stage=standalone && Object.hasOwn(stages,view) ? view : null
      const current=!editor && (groups.find(g=>g.name===(stage?'pending':view)) ||
        (review?.pagination?.pages>1 && groups.find(g=>g.name!=='progress' && g.items.length)) || groups.find(g=>g.items.length) || groups[0])
      const shown=stage ? stages[stage] : current?.items
      const learning=standalone && current?.name==='progress'
      const pages=learning ? review?.progressPagination : review?.pagination
      const paged=!editor && pages?.pages>1
      function pager(top) {
        if (!paged) return null
        const page=pages.page
        const link=(name,n)=>h('button',{type:'button',className:'lx-light-act','data-lianxi-skill-page':name,
          disabled:pending || busy || !!confirm || n<1 || n>pages.pages,
          onClick:()=>learning ? send(null,'progress',undefined,n) : send(null,'page',n)},t('vault.'+name))
        return h('nav',{className:'lx-skill-pages','aria-label':tr(learning?'progressPages':'pages'),ref:top?pageStart:null},
          link('prev',page-1),h('span',{className:'lx-sub',role:top?'status':undefined},
            tr(learning?'progressPageInfo':'pageInfo',pages)),link('next',page+1))
      }
      const controls=h('div',{className:'lx-skill-controls'},
        standalone && config.selfEvolutionEnabled===true && h(SwitchRow,{
          label:t('settings.features.evolution'),checked:true,disabled:busy||pending,onChange:next=>toggle('selfEvolutionEnabled',next),
        }),
        typeof config.skillAutoAdoptEnabled==='boolean' && h(SwitchRow,{
          label:tr('auto'),hint:tr('autoHint'),checked:automatic,
          disabled:busy||pending||(!enabled&&!automatic),onChange:next=>toggle('skillAutoAdoptEnabled',next),
        }),
        typeof config.skillModelReviewEnabled==='boolean' && h(SwitchRow,{
          label:tr('allowModel'),hint:tr('modelHint'),checked:model,
          disabled:busy||pending||(!enabled&&!model),onChange:next=>toggle('skillModelReviewEnabled',next),
        }),
        Number.isSafeInteger(config.skillDailyLimit) && h(NumberRow,{
          label:tr('limit'),value:config.skillDailyLimit,min:0,max:300,disabled:busy||pending,
          onCommit:skillDailyLimit=>apply({skillDailyLimit}),
        }),
        h('p',{className:'lx-sub'},tr('cost')),
        review?.host && h('p',{className:'lx-sub'},tr('host',{n:review.host.count})))
      const locked=paused || exhausted || pending
      function card(entry) {
        if (!entry.written) return item(entry)
        const {suggestion,id}=entry.written
        if (suggestion && current.name==='pending') {
          const ref=methodRef(entry.written)
          return h('li',{key:id,className:'lx-skill-item','data-lianxi-suggestion':id},
            h('div',{className:'lx-skill-head'},h('strong',null,suggestion.title),h('span',{className:'lx-skill-scope'},wt(suggestion.level))),
            h('p',{className:'lx-sub'},wt(suggestion.updating?'improvement':'discovery')+' · '+wt('global')),
            h('p',{className:'lx-skill-copy'},suggestion.method),
            h('details',null,h('summary',null,wt('why')),
              h('p',{className:'lx-sub'},wt('support',{windows:suggestion.windows,steps:suggestion.steps,score:Math.round(suggestion.confidence*100)})),
              h('p',null,suggestion.signals.map(key=>wt(key)).join(' · '))),
            h('div',{className:'lx-evolution-actions'},
              h('button',{type:'button',className:'lx-light-act',disabled:busy,'data-lianxi-write':'dismiss',
                onClick:()=>submit({action:'dismiss',...ref})},wt('dismiss')),
              h('button',{type:'button',className:'lx-primary',disabled:busy||locked,'data-lianxi-write':'prepare',
                onClick:()=>submit({action:'prepare',...ref})},wt('prepare'))))
        }
        return h(WrittenSkill,{key:entry.written.id+'-'+entry.written.revision,row:entry.written,group:current.name,wt,tr,
          model,ready:authored.modelReady,automatic,locked,busy,start:startEditor,submit})
      }
      return h('section',{className:'lx-section lx-evolution lx-skill-panel','data-lianxi-group':'skill-evolution','data-standalone':standalone},
        h('div',{className:'lx-evolution-title'},
          h('h3',{className:'lx-section-title'},h(Glyph,{name:'spark'}),tr('title')),
          !editor && h('button',{type:'button',className:'lx-light-act',disabled:pending||busy,
            'data-lianxi-skill-action':'refresh',onClick:()=>send(null,'refresh')},tr(standalone?'refreshNow':'refresh'))),
        !editor && h('p',{className:'lx-sub'},tr('scope')),
        !editor && review?.host?.conflicts>0 && h('p',{className:'lx-notice',role:'alert'},tr('hostConflict',{n:review.host.conflicts})),
        standalone && review?.enabled && !authored && !paused && !editor &&
          h('p',{className:'lx-notice',role:'status'},tr('olderHost')),
        authored && enabled && !editor && h('div',{className:'lx-method-pair lx-method-start'},
          h('button',{type:'button',className:'lx-primary',disabled:busy||locked,'data-lianxi-write':'new',onClick:()=>startEditor('save')},
            h(Glyph,{name:'feather'}),wt('new')),
          h('button',{type:'button',className:'lx-light-act',disabled:busy||locked,'data-lianxi-write':'ai',onClick:()=>startEditor('generate')},
            h(Glyph,{name:'spark'}),wt('ai'))),
        !enabled && (standalone ? h('div',{className:'lx-skill-note'},
          h('h4',null,tr('off')),
          h('p',null,tr('offHelp')),
          h('div',{className:'lx-evolution-actions'},[
            ['selfEvolutionEnabled','features.evolution'],['reviewEnabled','governance.review'],['auditEnabled','governance.audit'],
          ].map(([key,label])=>config[key]===false && h('button',{type:'button',key,className:'lx-primary',
            disabled:busy||pending,'data-lianxi-skill-enable':key,onClick:()=>toggle(key,true)},
            tr('enable',{feature:t('settings.'+label)}))))) : h('p',{className:'lx-sub'},tr('disabled'))),
        standalone && !editor && h('details',{className:'lx-skill-options'},h('summary',null,tr('options'),
          quota && !review.quotaError && h('span',{className:'lx-quota-short'},tr('quotaShort',quota))),controls,
          quota && !review.quotaError && h('p',{className:'lx-skill-meter'},tr('usage',{...quota,left:quota.remaining}))),
        enabled && suspended && h('p',{className:'lx-notice',role:'status'},tr('pausedMode')),
        (!standalone || editor) && quota && !review.quotaError && h('p',{className:'lx-skill-meter',ref:editorStart},
          tr('usage',{used:quota.used,limit:quota.limit,left:quota.remaining})),
        enabled && (review?.quotaError || exhausted) && h('p',{className:'lx-notice',role:'status'},
          tr(review?.quotaError?'meterError':'exhausted')),
        modelBusy ? h('div',{className:'lx-method-wait',role:'status'},wt('working'),
          h('button',{type:'button',className:'lx-light-act','data-lianxi-write':'stop',onClick:()=>request.current?.abort()},wt('stop'))) :
          busy && h('p',{className:'lx-sub',role:'status'},t('settings.evolution.loading')),
        failure && h('p',{className:'lx-notice',role:'alert','data-lianxi-skill-error':true},failure),
        notice && h('p',{className:'lx-sub',role:'status','data-lianxi-skill-notice':true},notice),
        !busy && running && polls.current>=5 && h('p',{className:'lx-sub',role:'status'},tr('model.wait')),
        editor && authored && h(SkillEditor,{editor,authored,tr,wt,locked,model,busy,submit,cancel:cancelEditor,
          authorize:()=>toggle('skillModelReviewEnabled',true)}),
        pager(true),
        standalone && current && h('div',{className:'lx-skill-groups',role:'group','aria-label':tr('workspace')},
          groups.map(group=>h('button',{type:'button',key:group.name,'data-lianxi-skill-view':group.name,
            'aria-pressed':group===current,onClick:()=>setView(group.name)},tr(group.name),
            h('b',null,String(group.name==='progress' && review.progressPagination ? review.progressPagination.total : group.items.length))))),
        standalone && current?.name==='pending' && h('div',{className:'lx-skill-stages',role:'group','aria-label':tr('stage')},
          Object.keys(stages).map(name=>h('button',{type:'button',key:name,'data-lianxi-skill-stage':name,
            'aria-pressed':stage===name,onClick:()=>setView(stage===name?'pending':name)},
            h('b',null,String(stages[name].length)),tr('stage.'+name)))),
        standalone && current && !shown.length && h('p',{className:'lx-sub',role:'status'},
          tr(paged && current.name!=='progress' ? 'pageEmpty' : !enabled ? 'ready' : (stage?'stage.'+stage:current.name)+'Empty')),
        learning && !pages && current.items.length===80 && h('p',{className:'lx-sub'},tr('recentProgress')),
        standalone && current && shown.length>0 && h('ul',{className:'lx-list lx-evolution-content',key:stage || current.name},
          shown.map(current.name==='progress'?progress:card)),
        standalone && current && (current.name==='progress' || !groups.some(g=>g.items.length)) && examples(),
        !standalone && review?.items.length===0 && h('p',{className:'lx-sub',role:'status'},tr('empty')),
        !standalone && review?.items.length>0 && h('ul',{className:'lx-list lx-evolution-content'},review.items.map(item)),
        (standalone ? current && current.items.length>6 : review?.items.length>6) && pager(false),
        !standalone && controls,
        confirm?.clear && h(ConfirmDialog,{title:wt('cancel'),body:wt('unsaved'),confirmLabel:wt('clear'),
          cancelLabel:t('settings.confirm.cancel'),onCancel:dismiss,onConfirm:()=>cancelEditor(false)}),
        confirm?.writing && h(ConfirmDialog,{title:wt(confirm.payload.action),body:confirm.scope+' · '+wt(confirm.hint),
          positive:!['discard','withdraw','dismiss'].includes(confirm.payload.action),
          cancelLabel:t('settings.confirm.cancel'),confirmLabel:wt(confirm.payload.action),onCancel:dismiss,onConfirm:()=>{
            if (intent.current===confirm.payload) send({...confirm.payload,confirmed:true},'author',1)
          }}),
        confirm && !confirm.clear && !confirm.writing && h(ConfirmDialog,{title:tr(confirm.hint==='recheckHint'?'recheckTitle':confirm.hint==='activateGlobalHint'?'activateGlobalTitle':confirm.payload.action+'Title'),
          positive:!['rollback','reject'].includes(confirm.payload.action),
          body:[tr(confirm.category),confirm.scope,tr(confirm.hint)].filter(Boolean).join(' · '),
          cancelLabel:t('settings.confirm.cancel'),confirmLabel:tr(confirm.hint==='recheckHint'?'recheck':confirm.hint==='activateGlobalHint'?'activateGlobal':confirm.payload.action),
          onCancel:dismiss,onConfirm:()=>{
            if (intent.current===confirm.payload) send({...confirm.payload,confirmed:true})
          }}))
    }

    function ConfirmDialog({ title, body, confirmLabel, cancelLabel, onConfirm, onCancel, positive=false }) {
      // 在宿主窄栏或滚动后的长页中也要让确认框留在视口内，焦点由浏览器限制在弹窗中。
      const native = typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function'
      const modal = useRef(null)
      useEffect(() => {
        const node = modal.current
        if (!native || !node) return
        node.showModal()
        return () => { if (node.open) node.close() }
      }, [])
      useEffect(() => {
        if (native) return
        const onKey = (event) => {
          if (event.key === 'Escape') onCancel()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [onCancel])

      const content = h(native ? 'dialog' : 'div', {
          ref: modal,
          onCancel: event => { event.preventDefault(); onCancel() },
          className: 'lx-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': title,
          'data-lianxi-dialog': 'confirm',
          'data-intent':positive?'accept':'warning',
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
              className: positive?'lx-primary':'lx-button-danger',
              'data-lianxi-confirm': 'accept',
              onClick: onConfirm,
            }, confirmLabel),
          ),
        )
      return native ? content : h('div', { className:'lx-dialog-backdrop', role:'presentation' }, content)
    }

    function ImageCheck({t,config,secret,revision,editing}) {
      const tr=key=>t('settings.image.'+key)
      const status=statusHub.latest()
      const tool=status?.studio===true && status.configRevision===revision ? status.tools?.image : null
      const issue=imageIssue(t,tool?.lastIssue)
      let state='configured'
      if (!Number.isSafeInteger(revision)) state='legacy'
      else if (editing) state='unsaved'
      else if (config.engineEnabled===false) state='engine'
      else if (config.imageEnabled===false) state='off'
      else if (tool?.lastIssue==='endpoint' && !tool.configured) state='endpoint'
      else if (config.imageProtocol!=='dashscope' && !config.imageApiEndpoint) state='needEndpoint'
      else if (secret?.mismatch) state='mismatch'
      else if (!secret?.configured) state='needKey'
      else if (!config.imageModel?.trim()) state='needModel'
      else if (config.workModeEnabled) state='work'
      else if (tool?.registered===false) state='unregistered'
      else if (tool?.registered===true) state='registered'
      return h('div',{className:'lx-image-check','data-lianxi-image-state':state},
        state!=='endpoint' && h('p',{className:'lx-sub',role:'status'},state==='mismatch'?t('settings.secret.mismatch'):
          state==='unsaved'?t('settings.image.unsaved',{value:config.imageApiEndpoint ||
            (config.imageProtocol==='dashscope'?'dashscope.aliyuncs.com':t('prefs.unknown'))}):tr(state)),
        config.engineEnabled && config.localDrawingEnabled && tool?.localRegistered===false &&
          h('p',{className:'lx-sub'},tr('localMissing')),
        issue && h('p',{className:'lx-sub','data-lianxi-image-issue':tool.lastIssue},tr('latest')+' · '+issue),
        h('details',null,h('summary',null,h(Glyph,{name:'chevron',size:15}),tr('help')),
          ['toolHelp','costHelp','resultHelp'].map(key=>h('p',{key,className:'lx-sub'},tr(key)))))
    }

    // 仅使用当前配置的同源路径。目录回执不能指定地址，手填也不改地址。
    function versionedImageEndpoint(endpoint) {
      if (typeof endpoint!=='string' || !/^https?:\/\/[^\s\\?#]+$/iu.test(endpoint)) return null
      let url
      try { url=new URL(endpoint) } catch { return null }
      if (url.username || url.password) return null
      const base=url.pathname.replace(/\/+$/u,'').replace(/\/images\/generations$/u,'')
      if (/\/v\d+$/iu.test(base)) return null
      url.pathname=base+'/v1'
      return url.href
    }

    function ImageModelRow({ config, t, active, configured, disabled, revision, latest, saveImage, onStale }) {
      const [editing,setEditing]=useState(false)
      const [loading,setLoading]=useState(false)
      const [result,setResult]=useState(null)
      const catalog=useRef(null)
      const ready=Number.isSafeInteger(revision) && configured && (config.imageProtocol==='dashscope' || !!config.imageApiEndpoint)
      const idle=active && ready && !disabled && !editing
      function clear() {
        catalog.current?.abort()
        catalog.current=null
      }
      useEffect(()=>{
        setLoading(false)
        setResult(null)
        return clear
      },[idle,revision,config.imageApiEndpoint,config.imageProtocol])
      async function fetchList() {
        if (!idle || loading || latest.current!==revision || (catalog.current && catalog.current!==result?.request)) return
        clear()
        const request=catalog.current=new AbortController()
        setLoading(true)
        setResult(null)
        const timeout=setTimeout(()=>request.abort(),20000)
        const response=await postJson('/image-models',{configRevision:revision},()=>catalog.current===request,request.signal)
        clearTimeout(timeout)
        if (catalog.current!==request) return
        setLoading(false)
        if (staleReceipt(latest,revision,response)) return onStale()
        const ids=!request.signal.aborted && response.ok && response.configRevision===revision && Array.isArray(response.models)
          ? response.models.map(m=>m?.id).filter(id=>typeof id==='string' && id && id.length<=100) : []
        const code=request.signal.aborted?'timeout':response.errorCode
        const message=code==='missing_credential'?t('settings.image.needKey'):
          imageIssue(t,code==='budget'?'quota':code) || t('settings.image.listError')
        const useV1=response.useV1===true && config.imageProtocol==='openai'
        const endpoint=useV1 && versionedImageEndpoint(config.imageApiEndpoint)
        setResult({request,ids:useV1 && !endpoint?[]:ids,endpoint,message})
      }
      function save(id,endpoint) {
        if (disabled || latest.current!==revision || (!endpoint && id===config.imageModel)) return
        clear()
        setResult(null)
        setLoading(false)
        return saveImage({imageModel:id,...(endpoint && {imageApiEndpoint:endpoint})})
      }
      const ids=idle && result?.request===catalog.current ? result.ids : []
      return h('div',{className:'lx-model-panel lx-image-models'},
        h('div',{className:'lx-headers-head lx-model-picker-row'},
          h('select',{className:'lx-select',value:'',disabled:!ids.length,'aria-label':t('settings.model.pick'),
            'data-lianxi-image-model-picker':true,onChange:e=>{
              if (result?.request===catalog.current && ids.includes(e.target.value)) save(e.target.value,result.endpoint)
            }},
            h('option',{value:'',disabled:true},t('settings.model.pick')),
            ids.map(id=>h('option',{key:id,value:id},id))),
          h('button',{type:'button',className:'lx-light-act',disabled:!idle||loading,'aria-busy':loading,
            'data-lianxi-image-models':true,onClick:fetchList},t(loading?'settings.model.fetchingModels':'settings.model.fetchModels'))),
        h(TextRow,{label:t('settings.image.model'),value:config.imageModel,placeholder:t('settings.model.namePlaceholder'),
          disabled,onEditing:changed=>{setEditing(changed);if (changed) { clear();setResult(null);setLoading(false) }},onCommit:save}),
        editing && h('p',{className:'lx-sub',role:'status'},t('settings.image.unsaved',{value:config.imageModel || t('prefs.unknown')})),
        ids.length>0 && result.endpoint && h('p',{className:'lx-sub',role:'status'},t('settings.image.useV1')),
        result && idle && !ids.length
          ? h('p',{className:'lx-notice',role:'alert','data-lianxi-notice':'error'},result.message)
          : !editing && h('p',{className:'lx-sub',role:'status'},ids.length ? t('settings.image.listed',{n:ids.length})
            : t(ready?'settings.image.catalog':'settings.image.noCatalog')))
    }

    function EmbedTestRow({ config, t, disabled, revision, onStale }) {
      const [testing, setTesting] = useState(false)
      const [result, setResult] = useState(null)
      const request = useRef(null)
      useEffect(() => {
        setResult(null)
        setTesting(false)
        return () => { request.current = null }
      },[config.embedApiEndpoint,config.embedModel,config.embedDimensions])
      const runTest = async () => {
        if (disabled || testing) return
        const token = {}, started = revision.current
        request.current = token
        setTesting(true)
        setResult(null)
        const answer = await postJson('/embed-test', {
          ...revisionOf(started),
          endpoint: config.embedApiEndpoint ?? '',
          model: config.embedModel ?? '',
          dimensions: config.embedDimensions ?? null,
        }, () => request.current === token)
        if (request.current !== token) return
        request.current = null
        setTesting(false)
        if (staleReceipt(revision,started,answer)) return onStale()
        if (answer.ok === true) {
          setResult({ kind: 'ok', text: t('settings.embed.testOk', { ms: answer.latencyMs ?? 0, dim: answer.dim ?? '?' }) })
        } else {
          setResult({ kind: 'error', text: t(answer.reason === 'busy' ? 'settings.model.busy' : 'settings.embed.testFail') })
        }
      }
      return h('div', { className: 'lx-row' },
        h('button', {
          type: 'button',
          className: 'lx-button',
          disabled: disabled === true || testing,
          'data-lianxi-embed-test': 'true',
          onClick: runTest,
        }, h(Glyph, { name:'nodes', size:16 }), testing ? t('settings.embed.testingCall') : t('settings.embed.testCall')),
        result !== null && h('span', {
          className: 'lx-notice',
          'data-lianxi-embed-test-result': result.kind,
        }, result.text),
      )
    }

    function SecretBlock({ secret, t, name, label, onSaved, endpoint, imageProtocol, revision, onStale, editing, pending }) {
      const [value, setValue] = useState('')
      const [busy, setBusy] = useState(false)
      const [result, setResult] = useState(null)
      const configured = secret !== null && secret !== undefined && secret.configured === true

      const target = useRef(0)
      useEffect(() => {
        setValue('')
        setResult(null)
        setBusy(false)
        return () => { target.current++ }
      },[endpoint,imageProtocol,editing])
      const started = revision.current
      const submit = async () => {
        if (busy || pending || editing || value.trim().length === 0) return
        const ready = target.current
        if (started !== revision.current) return onStale()
        setBusy(true)
        setResult(null)
        const answer = await postJson('/secret', { name,value,endpoint,imageProtocol,...revisionOf(started) }, () => target.current === ready)
        if (ready !== target.current) return
        setBusy(false)
        if (staleReceipt(revision,started,answer,true)) {
          setValue('')
          return onStale()
        }
        if (answer.ok === true) {
          setValue('')
          setResult({ kind: 'ok', text: t('settings.secret.saved') })
          // 保存成功：把新的「已配置 + 掩码」交回上层，徽标立刻跟着变（不用刷新）
          if (typeof onSaved === 'function' && answer.secret !== undefined) onSaved(name,answer.secret,answer.configRevision)
        } else {
          setResult({ kind: 'error', text: name==='image'?t('settings.image.keyFailed'):answer.message || answer.reason || 'unknown' })
        }
      }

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
            disabled: pending || editing || busy || value.trim().length === 0,
            'data-lianxi-secret-submit': true,
            onClick: submit,
          }, t('settings.secret.submit')),
        ),
        secret?.mismatch && h('p',{className:'lx-row-hint'},t('settings.secret.mismatch')),
        result !== null && h('p', {
          className: 'lx-notice',
          'data-lianxi-notice': result.kind,
        }, result.text),
      )
    }

    function cacheRate(cached,input) {
      const tenths=Math.round(cached/input*1000)
      return cached>0 && tenths===0 ? '<0.1%' : cached<input && tenths===1000 ? '>99.9%' : tenths/10+'%'
    }
    // 仅挂在所有者预算区，沿用状态流。刷新计数不会重建编辑中的预算行。
    function CacheUsage({ t }) {
      const [usage, setUsage] = useState(null)
      useEffect(() => statusHub.subscribe(
        status => setUsage(status?.cacheUsage), () => setUsage(null),
      ), [])
      const sources = ['dialogue', 'background']
      if (!sources.every(key => {
        const row = usage?.[key]
        return row && [row.reported, row.unreported, row.input, row.cached].every(n => Number.isSafeInteger(n) && n >= 0)
          && row.cached <= row.input
      })) return null

      const tr = (key, args) => t('settings.budget.cache.' + key, args)
      const count = n => n.toLocaleString(t('status.experience.locale'))
      return h('div', { className: 'lx-cache-usage', 'data-lianxi-cache-usage': true },
        h('h4', null, tr('title')),
        h('p', { className: 'lx-sub' }, tr('scope')),
        sources.map(key => {
          const { reported, unreported, input, cached } = usage[key]
          const rate=reported && input ? cacheRate(cached,input) : tr('unknown')
          return h('div', { key, className: 'lx-item', 'data-lianxi-cache-source': key },
            h('div', { className: 'lx-item-head' }, tr(key),
              h('strong', { 'data-lianxi-cache-rate': true }, rate)),
            reported > 0 && h('span', { className: 'lx-row-hint' },
              input ? tr('tokens', { cached: count(cached), input: count(input) }) : tr('empty')),
            h('span', { className: 'lx-row-hint' },
              tr('coverage', { reported: count(reported), unreported: count(unreported) })))
        }))
    }

    const portableTypes=['profile','note','painting']
    const packageSizeLimit=32*1024*1024
    const portablePageSize=40

    function validPortableList(value) {
      if (value?.ok!==true || !Number.isSafeInteger(value.excluded) || value.excluded<0 ||
          !Array.isArray(value.items)) return false
      const keys=new Set()
      for (const item of value.items) {
        if (!portableTypes.includes(item?.type) ||
            typeof item.key!=='string' || !/^[a-f0-9]{64}$/.test(item.key) || keys.has(item.key) ||
            !Number.isSafeInteger(item.size) || item.size<=0 || typeof item.label!=='string' ||
            !item.label.trim() || /[\r\n]/.test(item.label)) return false
        keys.add(item.key)
      }
      return true
    }

    function PortablePanel({t,active,lastOwner}) {
      const tr=(key,args)=>t('portable.'+key,args)
      const [format,setFormat]=useState('keepsake')
      const [type,setType]=useState(null)
      const [offset,setOffset]=useState(0)
      const [list,setList]=useState(null)
      const [picked,setPicked]=useState(()=>new Set())
      const [busy,setBusy]=useState(null)
      const [notice,setNotice]=useState(null)
      const [confirm,setConfirm]=useState(null)
      const page=useRef(null)
      const epoch=statusHub.accessEpoch()
      const current=p=>p && p===page.current && p.epoch===statusHub.accessEpoch() &&
        lastOwner.current!==false && lastOwner.current!=='denied'
      const dismiss=()=>{if (page.current) page.current.ticket=null;setConfirm(null)}
      const reset=()=>{dismiss();setList(null);setPicked(new Set());setType(null);setOffset(0)}

      // 页面关闭、撤权、重复确认都不能令旧清单再次发起下载。
      useEffect(()=>{
        if (!active) {
          if (list || confirm) reset()
          return
        }
        const p={epoch}
        page.current=p
        const close=()=>{
          if (p!==page.current) return
          page.current=null
          clearTimeout(p.timeout)
          p.controller?.abort()
          p.release?.()
        }
        const off=statusHub.subscribe(()=>{if (!current(p)) close()},()=>{})
        setFormat('keepsake')
        request(p)
        return ()=>{off();close()}
      },[active,epoch])

      async function request(p,ticket) {
        if (!current(p) || p.controller || (ticket && ticket!==p.ticket)) return
        const action=ticket?'export':'list'
        const controller=new AbortController()
        p.controller=controller
        if (ticket) dismiss()
        else reset()
        setBusy(action)
        setNotice(null)
        p.timeout=setTimeout(()=>controller.abort(),ticket?120000:15000)
        const live=()=>current(p) && !controller.signal.aborted
        try {
          const body=ticket ? {action,format:ticket.format,keys:ticket.keys,confirmed:true} : {action}
          const res=await fetch(API_BASE+'/portable',{
            method:'POST',cache:'no-store',credentials:'same-origin',mode:'same-origin',redirect:'error',
            headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:controller.signal,
          })
          if (!live()) return
          if (res.status===401 || res.status===403) return statusHub.revoke()
          if (res.status===404) return setNotice('unavailable')
          if (res.status!==200) {
            const {reason}=await res.json()
            if (!live()) return
            if (reason==='stale') reset()
            return setNotice(['stale','too-large','invalid','storage','unavailable','busy'].includes(reason)?reason:'failed')
          }
          if (!ticket) {
            const data=await res.json()
            if (!live()) return
            if (!validPortableList(data)) return setNotice('invalid')
            setList(data)
            if (data.items.length) setType(data.items[0].type)
            else setNotice('empty')
            return
          }
          // 不把登录页、JSON 错误或其他格式保存成主人选择的文件。
          const mime=ticket.format==='transfer'?'application/json':'text/html'
          if (res.headers.get('content-type')?.split(';')[0].trim()!==mime ||
              res.headers.get('content-disposition')!=='attachment; filename="'+ticket.name+'"') return setNotice('invalid')
          if (Number(res.headers.get('content-length'))>packageSizeLimit) {
            controller.abort()
            return setNotice('too-large')
          }
          const blob=await res.blob()
          if (!live()) return
          if (!blob.size) return setNotice('invalid')
          if (blob.size>packageSizeLimit) return setNotice('too-large')
          const a=document.createElement('a')
          if (!('download' in a) || typeof URL.createObjectURL!=='function') return setNotice('unavailable')
          p.release?.()
          const url=URL.createObjectURL(blob)
          const release=()=>{clearTimeout(timer);URL.revokeObjectURL(url);p.release=null}
          const timer=setTimeout(release,30000)
          p.release=release
          a.download=ticket.name
          a.href=url
          a.click()
          setNotice('download')
          setPicked(new Set())
        } catch {
          if (current(p)) setNotice('failed')
        } finally {
          clearTimeout(p.timeout)
          p.controller=null
          if (current(p)) setBusy(null)
        }
      }

      if (!active || page.current?.epoch!==epoch) return null
      const rows=list ? list.items.filter(item=>item.type===type) : []
      const chosen=list ? list.items.filter(item=>picked.has(item.key)) : []
      const selected=id=>chosen.filter(item=>item.type===id).length
      const full=selected(type)>=200
      const transfer=format==='transfer'
      const message=transfer && notice==='too-large' ? 'transferSize' : notice
      const summary=tr('count',{n:chosen.length,size:formatBytes(chosen.reduce((n,item)=>n+item.size,0))})
      function preview() {
        const p=page.current
        if (!current(p) || p.controller || !chosen.length) return
        const name=format==='transfer'?'lianxi-transfer.json':'lianxi-keepsake.html'
        const lines=chosen.map(item=>tr(item.type)+' · '+item.label+' · '+formatBytes(item.size))
        p.ticket={format,name,keys:chosen.map(item=>item.key),body:[summary,tr('privacy'),'',...lines].join('\n')}
        setConfirm(p.ticket)
      }
      const button=(id,onClick,disabled=false,style='lx-light-act')=>h('button',{
        type:'button',className:style,'data-lianxi-portable':id,onClick,disabled:!!busy || disabled,
      },tr(id))
      return h('section',{className:'lx-section lx-presets lx-portable','data-lianxi-group':'portable'},
        h('h3',{className:'lx-section-title'},t('prefs.portable')),
        h('div',{className:'lx-preset-options',role:'group','aria-label':t('prefs.portable')},
          ['keepsake','transfer'].map(id=>h('button',{type:'button',key:id,'data-lianxi-portable':id,
            'aria-pressed':id===format,disabled:!!busy,onClick:()=>{dismiss();setFormat(id)}},tr(id)))),
        h('p',{className:'lx-sub'},tr(format+'Hint')),
        format==='transfer' && h('details',null,h('summary',null,tr('restore')),
          h('p',{className:'lx-sub'},tr('guide')),
          h('code',null,'node src/restore-transfer.mjs inspect lianxi-transfer.json'),
          h('code',null,'node src/restore-transfer.mjs restore lianxi-transfer.json '+tr('folder')+' --confirm')),
        list && type && h('div',null,
          h('div',{className:'lx-preset-options','data-types':true,role:'group','aria-label':tr('categories')},
            portableTypes.map(id=>{
              const count=list.items.filter(item=>item.type===id).length
              return h('button',{type:'button',key:id,'data-lianxi-portable-type':id,'aria-pressed':id===type,
                disabled:!!busy || !count,onClick:()=>{setType(id);setOffset(0)}},tr(id),h('small',null,selected(id)+' / '+count))
            })),
          h('div',{className:'lx-portable-list',key:type+offset},rows.slice(offset,offset+portablePageSize).map((item,i)=>
            h('button',{type:'button',key:item.key,'data-lianxi-portable-item':i,'aria-pressed':picked.has(item.key),
              disabled:!!busy || (full && !picked.has(item.key)),onClick:()=>{
                dismiss()
                setNotice(null)
                const next=new Set(picked)
                if (next.has(item.key)) next.delete(item.key)
                else next.add(item.key)
                setPicked(next)
              }},
              h('span',{className:'lx-portable-mark'},picked.has(item.key) && h(Glyph,{name:'check',size:16})),
              h('span',null,item.label),h('small',null,formatBytes(item.size))))),
          rows.length>portablePageSize && h('nav',{className:'lx-preset-actions','aria-label':tr(type)},
            button('prev',()=>setOffset(offset-portablePageSize),!offset),
            h('span',{'aria-live':'polite'},(offset/portablePageSize+1)+' / '+Math.ceil(rows.length/portablePageSize)),
            button('next',()=>setOffset(offset+portablePageSize),offset+portablePageSize>=rows.length)),
          full && h('p',{className:'lx-sub'},tr(transfer?'transferLimit':'limit')),
          h('p',{className:'lx-sub','aria-live':'polite'},summary)),
        (busy || notice) && h('p',{className:'lx-notice',role:'status','data-lianxi-portable-notice':busy || notice},tr(busy || message)),
        h('div',{className:'lx-preset-actions'},
          type && button('preview',preview,!chosen.length,'lx-primary'),
          chosen.length>0 && ['storage','invalid'].includes(notice) ? button('clearRefresh',()=>request(page.current)) :
          chosen.length>0 ? button('clear',()=>{dismiss();setPicked(new Set());setNotice(null)}) :
            button('refresh',()=>request(page.current))),
        h('div',{className:'lx-ops-block'},
          list && h('p',{className:'lx-sub'},tr('excluded',{n:list.excluded})),
          h('p',{className:'lx-sub'},tr('scope')),h('p',{className:'lx-sub'},tr('privacy'))),
        confirm && h(ConfirmDialog,{title:confirm.name,body:confirm.body,confirmLabel:tr('confirm'),
          cancelLabel:t('settings.confirm.cancel'),onCancel:dismiss,onConfirm:()=>request(page.current,confirm)}))
    }

    // 仅允许预设和撤销触碰这三个预算值。模型、凭据和授权都不进入预览快照。
    function presetPatch(before,after) {
      const patch={}
      if (before.daily!==after.daily) patch.dailyLimit=after.daily
      if (before.sleep!==after.sleep) patch.llmLimits={sleep:after.sleep}
      if (before.share!==after.share) patch.bucketShares={speak:after.share}
      return patch
    }

    function ScenePresets({t,config,active,revision,latest,pending,onSave}) {
      const [mode,setMode]=useState('economy')
      const [confirm,setConfirm]=useState(null)
      const [undo,setUndo]=useState(null)
      const [notice,setNotice]=useState(null)
      const permission=useRef(null)
      const saving=useRef(null)
      const dismiss=()=>{permission.current=null;setConfirm(null)}
      useEffect(()=>()=>{permission.current=null;saving.current=null},[])
      useEffect(()=>{
        if (confirm && (!active || pending || confirm.revision!==revision)) {
          dismiss()
          if (active) setNotice('stale')
        }
        if (undo && !pending && (undo.revision!==revision || undo.epoch!==statusHub.accessEpoch())) {
          setUndo(null)
          setNotice('stale')
        }
      },[active,pending,revision,confirm,undo])
      if (!active) return null

      const tr=(key,args)=>t('preset.'+key,args)
      const shares=budgetShares(config.bucketShares)
      const before={daily:config.dailyLimit,sleep:config.llmLimits?.sleep,share:shares.speak}
      const after=mode==='quiet' ? {...before,share:0} : {...before,
        daily:Math.min(12,before.daily),sleep:before.sleep===0 ? 3 : Math.min(3,before.sleep)}
      const limit=(v,min=1)=>Number.isSafeInteger(v) && v>=min && v<=999
      const judgeAux=config.auxJudgeEnabled===true, sleepAux=config.auxSleepEnabled===true
      const valid=limit(before.daily) && limit(before.sleep,0) &&
        (!judgeAux || limit(config.auxJudgeLimit)) && (!sleepAux || limit(config.auxSleepLimit)) &&
        Object.values(shares).every(n=>Number.isFinite(n) && n>=0 && n<=1) &&
        Object.values(shares).reduce((n,x)=>n+x,0)<=1+1e-9
      const locked=pending || !valid || !Number.isSafeInteger(revision)
      const matches=undo && undo.revision===revision && undo.epoch===statusHub.accessEpoch()
      const changed=Object.keys(presetPatch(before,after)).length>0

      function limits({daily,sleep,share}) {
        // 与 core/llm.js 的 bucketLimit 同步。正份额保底一次，精确的整数不丢失一格。
        const cap=ratio=>{
          if (ratio===0) return 0
          const n=Math.floor(daily*ratio)
          return Math.max(1,(n+1)/daily===ratio ? n+1 : n)
        }
        const judge=judgeAux ? Math.min(daily,config.auxJudgeLimit) : daily
        const night=sleep===0 ? Infinity : sleep
        const effective=sleepAux ? Math.min(night,config.auxSleepLimit) : night
        return {daily,judge,speak:cap(share),muse:cap(shares.muse),sleep:night,
          ...(sleepAux && {auxSleep:effective}),total:daily+effective}
      }
      const show=n=>n===Infinity ? tr('unlimited') : String(n)
      const from=limits(before), to=limits(after)
      function review(restore) {
        if (locked || saving.current || (restore ? !matches : !changed) || latest.current!==revision) return
        const target=restore ? undo.previous : after
        const next=limits(target)
        const diff=Object.keys(from).filter(key=>from[key]!==next[key])
          .map(key=>tr(key)+'  '+show(from[key])+' → '+show(next[key]))
        if (before.share!==target.share) diff.unshift(tr('share')+'  '+before.share+' → '+target.share)
        const ticket={revision,epoch:statusHub.accessEpoch(),restore,previous:before,
          patch:presetPatch(before,target),diff}
        permission.current=ticket
        setConfirm(ticket)
      }
      async function save(ticket) {
        if (locked || saving.current || permission.current!==ticket ||
            ticket.epoch!==statusHub.accessEpoch() || latest.current!==ticket.revision) return
        dismiss()
        saving.current=ticket
        const ok=await onSave(ticket.patch)
        if (saving.current!==ticket) return
        saving.current=null
        if (ticket.epoch!==statusHub.accessEpoch()) return
        const version=latest.current
        if (!ok || !Number.isSafeInteger(version) || version===ticket.revision) {
          setNotice(version!==ticket.revision ? 'stale':'failed')
          return
        }
        setUndo(ticket.restore ? null : {revision:version,epoch:ticket.epoch,previous:ticket.previous})
        setNotice(ticket.restore?'restored':'saved')
      }
      const hint=tr(mode+'Hint')
      const feedback=!valid ? 'invalid' : notice || (!changed ? 'same' : null)
      return h('section',{className:'lx-section lx-presets','data-lianxi-group':'presets'},
        h('h3',{className:'lx-section-title'},t('prefs.presets')),
        h('p',{className:'lx-sub'},tr('scope')),
        h('div',{className:'lx-preset-options',role:'group','aria-label':t('prefs.presets')},
          ['economy','quiet'].map(id=>h('button',{type:'button',key:id,'data-lianxi-preset':id,
            'aria-pressed':mode===id,disabled:pending,onClick:()=>{dismiss();setMode(id);setNotice(null)}},tr(id)))),
        h('p',{className:'lx-sub','aria-live':'polite'},hint),
        valid && before.share!==after.share && h('p',{className:'lx-sub'},tr('share')+'  '+before.share+' → '+after.share),
        (config.engineEnabled===false || config.modelEnabled===false) && h('p',{className:'lx-notice'},tr('off')),
        valid && h('table',{className:'lx-preset-limits',key:mode},
          h('thead',null,h('tr',null,['calls','before','after'].map(key=>h('th',{scope:'col',key},tr(key))))),
          h('tbody',null,Object.keys(from).map(key=>h('tr',{key,'data-lianxi-preset-limit':key,
            'data-changed':from[key]!==to[key],'data-part':['judge','speak','muse','auxSleep'].includes(key)},
            h('th',{scope:'row'},tr(key)),h('td',null,show(from[key])),h('td',null,show(to[key])))))),
        feedback && h('p',{className:'lx-notice',role:'status','data-lianxi-preset-notice':feedback},tr(feedback)),
        h('div',{className:'lx-preset-actions'},
          h('button',{type:'button',className:'lx-primary','data-lianxi-preset':'apply',
            disabled:locked || !changed,onClick:()=>review(false)},tr('apply')),
          matches && h('button',{type:'button',className:'lx-light-act','data-lianxi-preset':'undo',
            disabled:locked,onClick:()=>review(true)},tr('undo'))),
        h('div',{className:'lx-ops-block'},
          h('p',{className:'lx-sub'},tr('shared')),
          valid && judgeAux && h('p',{className:'lx-sub'},tr('judgeCap',{n:config.auxJudgeLimit})),
          h('p',{className:'lx-sub'},tr('sleepRule')),
          valid && sleepAux && h('p',{className:'lx-sub'},tr('sleepCap',{n:config.auxSleepLimit})),
          h('p',{className:'lx-sub'},tr('reset',{zone:config.timezone || tr('system')})),
          h('p',{className:'lx-sub'},tr('price'))),
        confirm && !locked && confirm.revision===revision && h(ConfirmDialog,{
          title:confirm.restore?tr('undo'):tr(mode),
          body:[confirm.restore?tr('restoreHint'):hint,'',...confirm.diff].join('\n'),
          confirmLabel:tr(confirm.restore?'restore':'approve'),cancelLabel:t('settings.confirm.cancel'),
          onCancel:dismiss,onConfirm:()=>save(confirm)}))
    }

    const auxFields=['auxHostProvider','auxModel','auxMaxTokens','auxJudgeLimit','auxSleepLimit','auxJudgeEnabled','auxSleepEnabled']
    const auxNumbers=['auxMaxTokens','auxJudgeLimit','auxSleepLimit']
    function AuxModel({t,config,revision,pending,active,onSave}) {
      const tr=(key,args)=>t('aux.'+key,args)
      const [edit,setEdit]=useState(null)
      const [providers,setProviders]=useState(null)
      const [choices,setChoices]=useState(null)
      const [requesting,setRequesting]=useState(false)
      const [notice,setNotice]=useState(null)
      const [confirm,setConfirm]=useState(null)
      const permission=useRef(null)
      function dismiss() {
        permission.current=null
        setConfirm(null)
      }
      const [directory,setDirectory]=useState(0)
      const catalog=useRef(null)
      const listing=useRef(null)
      const saving=useRef(null)
      const value=edit?.values ?? config
      const provider=value.auxHostProvider
      const models=choices?.provider===provider && choices?.revision===revision ? choices.ids : []
      const conflict=edit!==null && edit.revision!==revision
      const busy=pending || !Number.isSafeInteger(revision)
      const list=providers?.find(row=>row.provider===provider)
      const validId=typeof value.auxModel==='string' && value.auxModel.length<=100 &&
        (value.auxModel==='' || (/^[\p{L}\p{N}][\p{L}\p{N}_:.+@/-]*$/u.test(value.auxModel) &&
          !value.auxModel.includes('://') && !/^(?:sk-|Bearer|ghp_|github_pat_|AKIA)/i.test(value.auxModel)))
      const allowed=!!list && validId && !!value.auxModel
      const invalid=name=>{
        const number=Number(value[name])
        return !Number.isInteger(number) || (name==='auxMaxTokens' ? number<16 || number>32000 : number<1 || number>999)
      }
      const changed=auxFields.some(k=>value[k]!==config[k])
      const badLimits=auxNumbers.some(invalid)
      const destinationChanged=provider!==config.auxHostProvider || value.auxModel!==config.auxModel
      const approval=['Judge','Sleep'].filter(name=>value['aux'+name+'Enabled'] &&
        (destinationChanged || !config['aux'+name+'Enabled']))
      const cannotSave=busy || conflict || !changed || badLimits || (!validId && destinationChanged) || (approval.length>0 && !allowed)

      useEffect(()=>statusHub.subscribe(status=>{
        const next=status?.modelCatalogRevision
        if (!Number.isSafeInteger(next)) return
        if (catalog.current!==null && catalog.current!==next) {
          listing.current=null
          dismiss()
          setDirectory(v=>v+1)
        }
        catalog.current=next
      },()=>{}),[])
      useEffect(()=>{
        if (!active) return
        const controller=new AbortController()
        let current=true
        setProviders(null)
        setChoices(null)
        setRequesting(false)
        // 仅获取本地渠道名。模型列表由主人对特定渠道按需获取。
        getJson('/models?providers=1',controller).then(result=>{
          if (!current) return
          if (!result.ok || !Array.isArray(result.providers)) { setProviders([]); return }
          if (Number.isSafeInteger(result.modelCatalogRevision)) catalog.current=result.modelCatalogRevision
          setProviders(result.providers.filter(p=>typeof p?.provider==='string' && p.provider))
        })
        return ()=>{current=false;controller.abort();listing.current=null;permission.current=null}
      },[active,directory])
      useEffect(()=>()=>{saving.current=null},[])
      useEffect(()=>{
        listing.current=null
        setRequesting(false)
        setChoices(null)
        dismiss()
      },[active,provider,revision,directory])
      function change(name,next) {
        dismiss()
        setNotice(null)
        const values=Object.fromEntries(auxFields.map(key=>[key,value[key]]))
        if (name==='auxHostProvider') {
          listing.current=null
          setRequesting(false)
          setChoices(null)
          values.auxModel=''
        }
        if ((name==='auxHostProvider'||name==='auxModel') && values[name]!==next) {
          values.auxJudgeEnabled=values.auxSleepEnabled=false
        }
        values[name]=next
        setEdit({values,revision:edit?.revision ?? revision})
      }
      function reset(){
        dismiss()
        listing.current=null
        setRequesting(false)
        setEdit(null)
        setChoices(null)
        setNotice(null)
      }
      async function fetchList() {
        if (!list || listing.current || busy || conflict) return
        const request=listing.current={}
        setRequesting(true)
        setChoices(null)
        setNotice(null)
        const result=await postJson('/model-models',{channel:'host',hostProvider:provider,configRevision:revision},
          ()=>listing.current===request)
        if (listing.current!==request) return
        listing.current=null
        setRequesting(false)
        const ids=result.ok && result.configRevision===revision && Array.isArray(result.models)
          ? result.models.map(m=>typeof m==='string'?m:m?.id).filter(id=>typeof id==='string' && id && id.length<=100) : []
        setChoices({provider,revision,ids:[...new Set(ids)]})
        if (!ids.length) setNotice('fetchFailed')
      }
      async function save(ticket) {
        if (!active || cannotSave || saving.current || (approval.length && (!ticket || ticket!==permission.current))) return
        dismiss()
        const request=saving.current={}
        // 只提交真正变化的值。改限额不能恢复旧授权；换源必须在本单明确重授。
        const patch={}
        for (const key of auxFields) {
          const next=auxNumbers.includes(key)?Number(value[key]):value[key]
          if (next!==config[key] || (destinationChanged && key.endsWith('Enabled') && next)) patch[key]=next
        }
        const ok=await onSave(patch)
        if (saving.current!==request) return
        saving.current=null
        if (ok) setEdit(null)
        setNotice(ok?'saved':'failed')
      }
      const number=(name,key)=>h(BudgetField,{label:tr(key),min:name==='auxMaxTokens'?16:1,max:name==='auxMaxTokens'?32000:999,
        value:value[name],invalid:invalid(name),disabled:busy || conflict,onChange:e=>change(name,e.target.value)})
      const purpose=(kind,key,blocked)=>{
        const name='aux'+kind+'Enabled'
        return h('div',{'data-lianxi-aux-purpose':key},
          h(SwitchRow,{label:tr(key),hint:tr(key+'Send'),checked:value[name],
            disabled:busy||conflict||(!value[name]&&!allowed),onChange:next=>change(name,next)}),
          value[name] && blocked && h('p',{className:'lx-sub'},tr('blocked')),
          number('aux'+kind+'Limit',key+'Limit'))
      }
      return h('section',{className:'lx-section lx-aux',hidden:!active,'data-lianxi-group':'aux'},
        h('h3',{className:'lx-section-title'},t('prefs.aux')),
        h('p',{className:'lx-sub'},tr('scope')),
        h('div',{className:'lx-ops-filter'},h('span',{className:'lx-row-label'},tr('channel')),
          h('select',{className:'lx-select','aria-label':tr('channel'),'data-lianxi-aux':'channel',
            value:provider,disabled:busy||conflict||!providers,onChange:e=>change('auxHostProvider',e.target.value)},
            h('option',{value:''},tr('choose')),
            provider && !list && h('option',{value:provider,disabled:true},provider),
            providers?.map(p=>h('option',{key:p.provider,value:p.provider},p.displayName || p.provider))),
          h('button',{type:'button',className:'lx-light-act','data-lianxi-aux':'reload',disabled:busy||!providers,
            onClick:()=>setDirectory(n=>n+1)},t('ops.refresh'))),
        providers && !list && (provider || !providers.length) && h('p',{className:'lx-sub',role:'status'},tr(provider?'missing':'empty')),
        h('div',{className:'lx-ops-filter'},h('span',{className:'lx-row-label'},t('settings.model.name')),
          h('input',{className:'lx-input',type:'text',maxLength:100,autoComplete:'off',spellCheck:false,
            disabled:busy||conflict||!provider,'data-lianxi-aux':'model','aria-label':t('settings.model.name'),
            placeholder:t('settings.model.namePlaceholder'),value:typeof value.auxModel==='string'?value.auxModel:undefined,
            'aria-invalid':!validId,onChange:e=>change('auxModel',e.target.value.trim())}),
          h('button',{type:'button',className:'lx-light-act','data-lianxi-aux':'fetch',disabled:busy||!list||requesting||conflict,
            onClick:fetchList},t(requesting?'settings.model.fetchingModels':'settings.model.fetchModels'))),
        models.length>0 && h('select',{className:'lx-select','aria-label':t('settings.model.pick'),'data-lianxi-aux':'pick',
          value:'',disabled:busy||conflict,onChange:e=>{change('auxModel',e.target.value);setChoices(null)}},
          h('option',{value:'',disabled:true},t('settings.model.pick')),models.map(id=>h('option',{key:id,value:id},id))),
        number('auxMaxTokens','max'),
        !validId ? h('p',{className:'lx-notice',role:'alert'},tr('invalidId'))
          : !allowed && h('p',{className:'lx-sub'},tr('needsTarget')),
        config.modelEnabled===false && h('p',{className:'lx-notice'},tr('inactive')),
        purpose('Judge','judge',!config.feelEnabled || !config.modelJudgeEnabled),
        purpose('Sleep','sleep',!config.sleepEnabled),
        h('p',{className:'lx-sub'},tr('limits')),
        h('p',{className:'lx-sub'},tr('off')),
        (conflict||notice||badLimits) && h('p',{className:'lx-notice',role:'status',
          'data-lianxi-notice':!conflict && notice==='saved'?'ok':'error'},tr(conflict?'conflict':badLimits?'range':notice)),
        h('div',{className:'lx-time-actions'},
          edit && h('button',{type:'button',className:'lx-light-act',disabled:busy,'data-lianxi-aux':'reset',
            onClick:reset},conflict?tr('reset'):t('settings.confirm.cancel')),
          h('button',{type:'button',className:'lx-primary',disabled:cannotSave,'data-lianxi-aux':'save',
            onClick:()=>{
              if (!approval.length) return save()
              permission.current={}
              setConfirm(permission.current)
            }},tr('save'))),
        confirm && active && !cannotSave && h(ConfirmDialog,{title:tr('approve'),
          body:tr('confirm',{provider,model:value.auxModel})+'\n\n'+approval.map(k=>tr(k.toLowerCase())+' · '+tr(k.toLowerCase()+'Send')).join('\n'),
          confirmLabel:tr('approveSave'),cancelLabel:t('settings.confirm.cancel'),onCancel:dismiss,onConfirm:()=>save(confirm)}))
    }

    const isDay=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    function DailyUsage({t,usage}) {
      if (!isDay(usage?.day) || !(usage.gates?.sleep || usage.buckets)) return null
      const number=n=>Number.isSafeInteger(n) && n>=0 ? n.toLocaleString(t('status.experience.locale')) : t('settings.budget.cache.unknown')
      const row=(key,label,entry)=>{
        if (!entry) return null
        // 主动份额为零会停用拟稿。睡眠独立闸的零才表示不限。
        const unlimited=key==='sleep' ? entry.limit===0 : entry.limit===null && usage.gates?.daily?.limit===0
        const value=key==='feel' ? number(entry.used) : number(entry.used)+' / '+(unlimited?t('preset.unlimited'):number(entry.limit))
        return h('div',{className:'lx-ops-row','data-lianxi-day-limit':key},
          h('span',null,t(label)),h('strong',null,value))
      }
      return h('div',{className:'lx-ops-block'},
        h('h4',null,t('settings.budget.ledger',{day:usage.day})),
        row('feel','settings.budget.feel',usage.buckets?.feel),
        row('speak','preset.speak',usage.buckets?.speak),
        row('muse','preset.muse',usage.buckets?.muse),
        row('sleep','preset.sleep',usage.gates?.sleep),
        h('p',{className:'lx-sub'},t('settings.budget.shared')))
    }

    function RouteUsage({t,onEdit}) {
      const [record,setRecord]=useState(null)
      useEffect(()=>statusHub.subscribe(
        status=>setRecord(status?.auxUsage),()=>setRecord(null)),[])
      if (!record?.judge || !record.sleep || !Array.isArray(record.routes)) return null
      const tr=(key,args)=>t('aux.'+key,args)
      const number=n=>Number.isSafeInteger(n) && n>=0 ? n.toLocaleString(t('status.experience.locale')) : tr('unreported')
      const buckets=['judge','sleep'].filter(k=>record[k].enabled || record[k].used>0)
      return h('div',{className:'lx-ops-block','data-lianxi-route-usage':true},
        h('div',{className:'lx-pref-limit'},
          h('h4',null,tr(buckets.length?'meter':'routeTitle')),
          h('button',{className:'lx-light-act',type:'button',onClick:onEdit,'data-lianxi-edit-aux':true},
            t('prefs.aux'),h(Glyph,{name:'chevron',size:15}))),
        buckets.map(k=>h('div',{key:k,className:'lx-ops-row','data-lianxi-aux-limit':k},tr(k),
          h('strong',null,number(record[k].used)+' / '+number(record[k].limit)))),
        buckets.length>0 && h('h4',null,tr('routeTitle')),
        h('p',{className:'lx-sub'},tr('usageHint')),
        record.routes.length===0 && h('p',{className:'lx-sub'},tr('noCalls')),
        record.routes.map(row=>{
          if (!['judge','sleep','muse','speak','other'].includes(row?.purpose)) return null
          const valid=Number.isSafeInteger(row.input)&&row.input>0&&Number.isSafeInteger(row.cached)&&row.cached>=0&&row.cached<=row.input
          const rate=valid?cacheRate(row.cached,row.input):tr('unreported')
          const name=[row.auxiliary?t('prefs.aux'):tr('primary'),row.provider,row.model].filter(Boolean).join(' · ')
          return h('div',{className:'lx-item',key:row.purpose,'data-lianxi-route':row.purpose},
            h('div',{className:'lx-ops-row'},h('strong',null,tr(row.purpose)),tr('calls',{n:number(row.calls)})),
            h('span',{className:'lx-row-hint'},name),
            h('span',{className:'lx-row-hint'},tr('coverage',{timeout:number(row.timeout),truncated:number(row.truncated),
              unreported:number(row.unreported)})),
            h('span',{className:'lx-row-hint'},tr('cache',{rate})))
        }))
    }

    const opsKeys={
      judge:['model','cached','supplied','disabled','archive','context','neutral','unavailable','budget','timeout','truncated','invalid','cancelled','failed'],
      speak:['drafted','pending','work','window','quiet','asleep','cooling','offline','recipient','busy','disabled',
        'unavailable','budget','bucket','timeout','truncated','tooLong','invalid','repeated','cancelled','failed'],
      delivery:['submitting','output','sent','delivered','unknown','failed','cancelled'],
      essay:['truncated','retryBudget'],
    }
    // 只保留检查摘要。不要把审计记录、诊断明细或未知错误原文带到卡片里。
    function storageSummary({backup,snapshot,audit}) {
      const validTime=n=>Number.isSafeInteger(n) && n>=0 && n<=8640000000000000
      const slots=backup?.slots
      if (!Array.isArray(slots) || !slots.length || slots.length>10 || typeof backup.enabled!=='boolean' ||
          !slots.every(s=>Number.isInteger(s?.slot) && s.slot>=0 && s.slot<slots.length &&
            typeof s.valid==='boolean' && (s.present===undefined || typeof s.present==='boolean') &&
            (s.unreadable===undefined || typeof s.unreadable==='boolean' && !(s.unreadable && s.valid)) &&
            (!s.valid || (s.present!==false && validTime(s.at)))) ||
          new Set(slots.map(s=>s.slot)).size!==slots.length) return null
      const problem=(value,reasons)=>{
        if (value===null) return null
        return validTime(value?.at) && reasons.includes(value.reason)
          ? {reason:value.reason,at:value.at} : {reason:'unknown'}
      }
      const passed=slots.filter(s=>s.valid)
      return {
        backup:{enabled:backup.enabled,total:slots.length,passed:passed.length,
          latest:passed.length ? Math.max(...passed.map(s=>s.at)) : null,
          empty:slots.every(s=>s.present===false && !s.unreadable),
          broken:slots.filter(s=>s.present && !s.valid && !s.unreadable).length,
          unreadable:slots.filter(s=>s.unreadable).length,
          problem:problem(backup.problem,['space','access','write','audit','marker','cleanup']),
          retry:backup.enabled && backup.problem && validTime(backup.retryAt) ? backup.retryAt : null},
        snapshot:Number.isSafeInteger(snapshot?.failures) && snapshot.failures>=0 &&
          (snapshot.lastSavedAt===null || validTime(snapshot.lastSavedAt))
          ? {saved:snapshot.lastSavedAt,failures:snapshot.failures,problem:problem(snapshot.problem,['space','access','write','cleanup'])}
          : null,
        auditFailed:audit?.ok===false,
      }
    }

    function StorageCheck({t,active,pending,revision,latest,lastOwner,enabled,hours,slots}) {
      const [state,setState]=useState(null)
      const page=useRef(null)
      const allowed=p=>p && p===page.current && p.epoch===statusHub.accessEpoch() &&
        lastOwner.current!==false && lastOwner.current!=='denied' &&
        (!Number.isSafeInteger(revision) || revision===latest.current)
      useEffect(()=>{
        setState(null)
        if (!active || pending) return
        const p={epoch:statusHub.accessEpoch()}
        page.current=p
        const close=()=>{page.current=null;p.request?.abort()}
        // 原状态流只作失效通知。检查整条审计链和备份槽位必须由主人点击触发。
        const off=statusHub.subscribe(()=>{if (!allowed(p)) close()},()=>{})
        return ()=>{off();close()}
      },[active,pending,revision,enabled,hours,slots])
      if (!active) return null
      const tr=(key,params)=>t('storage.'+key,params)
      async function check() {
        const p=page.current
        if (!allowed(p) || p.request) return
        const controller=p.request=new AbortController()
        setState('checking')
        const result=await getJson('/ops',controller)
        if (!allowed(p)) return
        p.request=null
        const report=!controller.signal.aborted && result?.ok===true ? storageSummary(result) : null
        setState(report || 'failed')
      }
      const when=ms=>new Date(ms).toLocaleString(t('status.experience.locale'),{dateStyle:'medium',timeStyle:'medium',hourCycle:'h23'})
      const line=(key,params)=>h('p',{className:'lx-sub'},tr(key,params))
      const issue=problem=>problem && h('p',{className:'lx-notice','data-lianxi-notice':'error'},tr(problem.reason),
        problem.at!==undefined && h('time',{dateTime:new Date(problem.at).toISOString()},when(problem.at)))
      const backup=state?.backup,snap=state?.snapshot
      return h('div',{className:'lx-ops lx-storage'},
        h('button',{type:'button',className:'lx-light-act','data-lianxi-storage':'check',disabled:pending || state==='checking',
          onClick:check},tr(state==='checking'?'checking':'check')),
        state==='failed' && h('p',{role:'status',className:'lx-notice','data-lianxi-notice':'error'},tr('failed')),
        backup && h('div',{className:'lx-ops-results',role:'status','data-lianxi-storage':'result'},
          h('div',{className:'lx-ops-block'},
            h('h4',null,tr('backup')),
            !backup.enabled && line('off'),
            backup.empty ? line('empty') : line('valid',{n:backup.passed,slots:backup.total}),
            backup.latest!==null && line('latest',{time:when(backup.latest)}),
            backup.broken>0 && line('broken',{n:backup.broken}),
            backup.unreadable>0 && line('unreadable',{n:backup.unreadable}),
            state.auditFailed && backup.problem?.reason!=='audit' && issue({reason:'warning'}),
            issue(backup.problem),
            backup.retry!==null && line('retry',{time:when(backup.retry)})),
          h('div',{className:'lx-ops-block'},
            h('h4',null,tr('snapshot')),
            !snap ? line('unknown') : snap.saved===null ? line('waiting') : line('saved',{time:when(snap.saved)}),
            snap && line('failures',{n:snap.failures}),
            issue(snap?.problem)),
          line('scope')))
    }

    function Diagnostics({t,active,lastOwner,revision,checkingReset}) {
      const [report,setReport]=useState(null)
      const [day,setDay]=useState('week')
      const [state,setState]=useState('loading')
      const [confirm,setConfirm]=useState(null)
      const [verifying,setVerifying]=useState(false)
      const permission=useRef(null)
      const page=useRef(null)
      const tr=(key,args)=>t('ops.'+key,args)
      const allowed=p=>p && p===page.current && p.epoch===statusHub.accessEpoch() &&
        lastOwner.current!==false && lastOwner.current!=='denied'
      const dismiss=()=>{permission.current=null;setConfirm(null)}
      async function read(clear=false,automatic=false) {
        const p=page.current
        if (!allowed(p) || p.controller || (clear && p.review)) return
        const controller=p.controller=new AbortController()
        const current=()=>allowed(p) && p.controller===controller
        const started=p.day
        p.clearing=clear
        dismiss()
        setState('loading')
        const path='/ops/diagnostics'
        const result=clear ? await postJson(path,{action:'clear'},current) : await getJson(path,controller)
        if (!current()) return
        p.controller=null
        p.clearing=false
        const data=result?.diagnostics
        const valid=result?.ok===true && Array.isArray(data?.days) && data.days.length===7 &&
          data.days.every(row=>isDay(row?.date) && Object.keys(opsKeys).every(k=>row[k] &&
            Object.values(row[k]).every(n=>Number.isSafeInteger(n) && n>=0)))
        // 自动重读只能更新所见计数，不能证明上一次清空成功。
        if (clear || !automatic) p.clearFailed=clear && !valid
        if (p.reload || (!started && p.day && valid && data.days[0].date!==p.day)) {
          p.reload=false
          return read(false,true)
        }
        if (!valid) {
          setReport(null)
          setState(p.clearFailed?'clearError':'error')
          return
        }
        // 主动刷新可能比跨日推送更早。下一帧必须和实际展示的首日比较。
        p.day=data.days[0].date
        if (!automatic) p.frame=null
        setReport(data)
        setState(p.clearFailed?'clearError':clear?'cleared':'ready')
      }
      useEffect(()=>{
        if (!active) {
          setReport(null)
          dismiss()
          return
        }
        const p={epoch:statusHub.accessEpoch()}
        page.current=p
        setDay('week')
        setVerifying(false)
        setReport(null)
        const close=()=>{
          page.current=null
          permission.current=null
          p.controller?.abort()
        }
        function reload() {
          dismiss()
          setReport(null)
          // 已提交的清空不重投，等写入回执后再取最新日期。
          if (p.clearing) {p.reload=true;return}
          p.controller?.abort()
          p.controller=null
          read(false,true)
        }
        // 以引擎日账为准，切换时区也可能退到前一天。相同日期的常规推送不重读。
        const off=statusHub.subscribe(async status=>{
          if (!allowed(p)) return close()
          let next=status?.llm?.day
          const reset=status?.configRevision<revision.current
          if (reset) {
            // 等设置页原有的配置核对。若只是旧帧，恢复原确认；重启则作废并重读。
            const trial=checkingReset.current, previous=revision.current
            if (!trial?.done || trial.version!==status.configRevision || p.review===trial) return
            p.review=trial
            setVerifying(true)
            const confirmed=await trial.done
            if (!allowed(p) || p.review!==trial) return
            p.review=null
            setVerifying(false)
            if (confirmed===previous && revision.current===previous) return
            if (!Number.isSafeInteger(confirmed) || revision.current!==confirmed) {
              dismiss()
              if (!p.clearing) {
                p.controller?.abort()
                p.controller=null
                setReport(null)
                setState(p.clearFailed?'clearError':'error')
              }
              return
            }
            if (confirmed!==trial.version || !isDay(trial.llm?.day)) {
              // 核对时可能又保存过配置。丢弃无法匹配的推送，以当前诊断接口读回的日期为准。
              p.frame=null
              p.day=null
              return reload()
            }
            dismiss()
            next=trial.llm?.day
          } else if (p.review) {
            p.review=null
            setVerifying(false)
          }
          if (!isDay(next)) return
          // 若读回的日期仍领先，只为同一版本、同一日期的推送核对一次。
          const frame=next+'@'+status.configRevision
          if (!reset && p.frame===frame) return
          p.frame=frame
          if (!reset && p.day===next) return
          const previous=p.day
          p.day=next
          if (!previous) return
          reload()
        },dismiss)
        read()
        return ()=>{off();close()}
      },[active])
      if (!active) return null
      const selected=day==='today'?report?.days[0].date:day
      const period=report?.days.filter(row=>selected==='week'||row.date===selected)
      const outside=period?.length===0
      const block=group=>{
        const rows=opsKeys[group].map(key=>[key,period.reduce((n,row)=>n+(row[group][key]??0),0)]).filter(([,n])=>n)
        const total=rows.reduce((sum,[,n])=>sum+n,0)
        if (!total && group==='essay') return null
        const exclusive=group==='judge'||group==='speak'
        return h('section',{className:'lx-ops-block',key:group,'data-lianxi-ops-group':group},
          h('h4',{className:'lx-item-head'},tr(group),exclusive && h('strong',null,tr('count',{n:total}))),
          h('p',{className:'lx-sub'},tr(group+(total?'Hint':'Empty'))),
          rows.map(([key,n])=>h('div',{className:'lx-ops-row',key,'data-lianxi-metric':group+'.'+key},
            h('span',null,tr(key)),h('strong',null,n.toLocaleString(t('status.experience.locale')),
              exclusive && ' · '+(Math.round(n/total*1000)/10)+'%'))))
      }
      return h('section',{className:'lx-section lx-ops','data-lianxi-group':'diagnostics'},
        h('h3',{className:'lx-section-title'},t('prefs.diagnostics')),
        h('p',{className:'lx-sub'},tr('scope')),
        h('div',{className:'lx-ops-filter'},
          report && h('select',{className:'lx-select','aria-label':tr('range'),value:selected,'data-lianxi-period':true,
            disabled:state==='loading',onChange:e=>setDay(e.target.value===report.days[0].date?'today':e.target.value)},
            h('option',{value:'week'},tr('week')),
            outside && h('option',{value:selected,disabled:true},selected),
            report.days.map((row,i)=>h('option',{key:row.date,value:row.date},(i===0?tr('today')+' · ':'')+row.date))),
          h('button',{type:'button',className:'lx-light-act','data-lianxi-ops':'refresh',
            disabled:state==='loading',onClick:()=>read()},tr('refresh'))),
        state!=='ready' && h('p',{role:'status',className:'lx-sub'},tr(state)),
        report?.incomplete && h('p',{className:'lx-notice','data-lianxi-notice':'error'},tr('partial')),
        outside && h('p',{className:'lx-notice',role:'status'},tr('outside')),
        report && !outside && h('div',{className:'lx-ops-results',key:selected},Object.keys(opsKeys).map(block)),
        report && !outside && h('div',{className:'lx-time-actions'},
          h('button',{type:'button',className:'lx-light-act','data-lianxi-ops':'clear',
            disabled:state==='loading' || verifying,onClick:()=>{permission.current={};setConfirm(permission.current)}},tr('clear'))),
        confirm && !verifying && h(ConfirmDialog,{title:tr('confirm'),body:tr('impact'),confirmLabel:tr('clear'),
          cancelLabel:t('settings.confirm.cancel'),onCancel:dismiss,onConfirm:()=>{
            if (confirm!==permission.current) return
            read(true)
          }}))
    }

    const services = ['main','embed','image','search']
    function savedTarget(config,name) {
      const address = config?.[(name === 'main' ? 'chat' : name) + 'ApiEndpoint']
      return name === 'image' ? JSON.stringify([address,config?.imageProtocol]) : address
    }

    function SettingsBody({ t, skillsOnly=false, onSkills, destination, guideTo }) {
      const [config, setConfig] = useState(null)
      const [secret, setSecret] = useState(null)
      const [secrets, setSecrets] = useState({})
      const [modelStatus, setModelStatus] = useState(null)
      const [notice, setNotice] = useState(null)
      const [pending, setPending] = useState(false)
      const [confirming, setConfirming] = useState(null)
      const [selection, setSelection] = useState(()=>['model','budget','image'].includes(destination)?destination:null)
      const [collapsed, setCollapsed] = useState({gov:true})
      const [guide, setGuide] = useState(destination==='guide'?'open':selection?'detail':null)
      const [dayUsage,setDayUsage] = useState(null)
      const dailyUsed=Number.isSafeInteger(dayUsage?.used) && dayUsage.used>=0 ? dayUsage.used : null
      const [portrait, setPortrait] = useState({ theme: 'calm', feeling: 0 })
      const moodTheme = portrait.theme
      const [settingsSearch, setSettingsSearch] = useState('')
      const configRevisionRef = useRef(null)
      // 状态推送只有版本号和公开项，不能拿它替尚未读取的服务地址签收密钥。
      const [checkedRevision,setCheckedRevision] = useState(null)
      const boundKeys = useRef({})
      const [editingTargets,setEditingTargets] = useState({})
      const configLoad = useRef(0)
      const configRequest = useRef(null)
      const checkingReset = useRef(null)
      const lastOwner = useRef(null)
      const settingsRoot = useRef(null)
      const prefCopy = {
        title: t('overview.settingsTitle'), search: t('overview.search'),
        clear: t('overview.clear'), shortcuts: t('overview.shortcuts'), noResults: t('overview.none'),
      }
      const prefIcon = (name, size = 16) => h(Glyph, { name, size })

      const load = useCallback(async (resetFrame = null) => {
        const revision = ++configLoad.current
        const previous = configRevisionRef.current
        const trial=checkingReset.current=resetFrame===null ? null : {version:resetFrame}
        configRequest.current?.abort()
        configRequest.current = new AbortController()
        const result = await getJson('/config', configRequest.current)
        if (revision !== configLoad.current) return
        configRequest.current = null
        checkingReset.current = null
        if (result.ok === true) {
          // 已收到带版本的非主人状态时，配置响应不能单独恢复主人权限。
          if (lastOwner.current===false && configRevisionRef.current!==null && result.secret) return
          if (Number.isSafeInteger(result.configRevision) && result.configRevision < configRevisionRef.current) {
            // 首帧可能在初次 GET 途中到达，此时还没有其他读取接替它。
            if (previous !== configRevisionRef.current) return load()
            if (resetFrame === null) return
          }
          if (Number.isSafeInteger(result.configRevision)) configRevisionRef.current = result.configRevision
          setNotice(previous => previous?.kind === 'denied' ? null : previous)
          setConfig(result.config === undefined ? null : result.config)
          setCheckedRevision(result.configRevision)
          for (const name of services) boundKeys.current[name] = savedTarget(result.config,name)
          setSecret(result.secret === undefined ? null : result.secret)
          setSecrets(result.secrets === undefined || result.secrets === null ? {} : result.secrets)
          if (!result.secret) {
            setGuide(null)
            setSelection(id => ['features','emotion','windows'].includes(id) ? id : null)
            setConfirming(null)
          } else {
            if (trial && previous!==result.configRevision) {
              setDayUsage(trial.version===result.configRevision ? trial.llm : null)
            }
            return result.configRevision
          }
        } else {
          if (trial) setDayUsage(null)
          setNotice({ kind: 'error', text: result.message || result.reason || 'unknown' })
        }
      }, [])

      useEffect(() => {
        load()
        return () => {
          configLoad.current++
          configRequest.current?.abort()
          configRequest.current = null
        }
      }, [load])

      // 配置被别人改了（比如直接编辑 config.json、另一个窗口的设置面板）时，
      // 这里的开关跟着变，不用刷新页面；同时跟随她的实时情绪主题色。
      useEffect(() => statusHub.subscribe(
        (status,reason) => {
          const denied = reason === 'denied'
          if (!status && !denied) return
          const ownerFrame = status?.studio === true || !!status?.memoryTiers
          const versioned = Number.isSafeInteger(status?.configRevision)
          // 首次推送也可能晚于所有者读取。只有旧宿主的无版本首帧缺少身份标记时继续等配置响应。
          const roleChanged = denied || (lastOwner.current === null ? versioned && !ownerFrame : lastOwner.current !== ownerFrame)
          lastOwner.current = denied ? 'denied' : ownerFrame
          if (roleChanged && !ownerFrame) {
            setNotice(null)
            setDayUsage(null)
            setCheckedRevision(null)
            boundKeys.current = {}
            setEditingTargets({})
            setModelStatus(null)
            setSecret(null)
            setSecrets({})
            setConfirming(null)
            setSelection(null)
            setGuide(null)
            setSettingsSearch('')
            setConfig(status?.config === undefined ? null : status.config)
          }
          if (denied) {
            configLoad.current++
            configRequest.current?.abort()
            configRequest.current = null
            configRevisionRef.current = null
            setCheckedRevision(null)
            setNotice({kind:'denied'})
            return
          }
          setPortrait(previous => portraitMood(status, previous))
          // 同一版本也可能撤权。先收回权限，再区分迟到的旧帧和宿主重启后重置的版本号。
          if (versioned && status.configRevision < configRevisionRef.current) {
            if (roleChanged || checkingReset.current?.version!==status.configRevision || !checkingReset.current.done) {
              const done=load(status.configRevision)
              checkingReset.current.done=done
            }
            if (ownerFrame) checkingReset.current.llm=status.llm
            return
          }
          const changed = versioned && configRevisionRef.current !== null &&
            (configRevisionRef.current !== status.configRevision || checkingReset.current !== null)
          if (status.model !== undefined) setModelStatus(status.model)
          setDayUsage(ownerFrame ? status.llm : null)
          if (versioned) configRevisionRef.current = status.configRevision
          if (changed || roleChanged) load()
          if (status.config === undefined) return
          setConfig((previous) => {
            // SSE carries only public config fields. Keep owner-only channel
            // headers and saved-channel details from the dedicated /config read.
            if (previous === null) return previous
            const merged = { ...previous, ...status.config }
            // 逐字段比（对象/数组按内容序列化比，避免 SSE 每帧 JSON.parse 产生新对象引用导致无谓重渲染与草稿丢失）。
            let changed = false
            const allKeys = new Set([...Object.keys(previous), ...Object.keys(merged)])
            for (const key of allKeys) {
              const a = previous[key]
              const b = merged[key]
              if (a === b) continue
              if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
                if (JSON.stringify(a) === JSON.stringify(b)) continue
              }
              changed = true
              break
            }
            return changed ? merged : previous
          })
        },
        () => {
          // 设置面板已经有 load() 自己拉，出错不额外提示。
          setDayUsage(null)
        },
      ), [])

      const apply = useCallback(async (patch, inline = false, expected) => {
        const sequence = ++configLoad.current
        configRequest.current?.abort()
        configRequest.current = null
        const previous = configRevisionRef.current
        checkingReset.current = null
        setPending(true)
        setNotice(null)
        const result = await postJson('/config', { patch,...revisionOf(expected) }, () => sequence === configLoad.current)
        if (Number.isSafeInteger(expected) && result.reason === 'stale' && sequence === configLoad.current) {
          await load(result.configRevision)
          setPending(false)
          return false
        }
        setPending(false)
        // SSE 触发的新读取优先。旧宿主没有版本号时也按请求先后判断。
        if (sequence !== configLoad.current || previous !== configRevisionRef.current) {
          if (Number.isSafeInteger(expected)) return result.ok === true && result.configRevision === configRevisionRef.current
          if (!inline && result.ok && Number.isSafeInteger(result.configRevision) &&
              result.configRevision === configRevisionRef.current) setNotice({kind:'ok',text:t('settings.saved')})
          return result.ok === true
        }
        if (result.ok === true) {
          // 宿主重启后，保存回执也可能早于第一条新推送。
          if (Number.isSafeInteger(result.configRevision) && result.configRevision < previous) {
            await load(result.configRevision)
            return true
          }
          if (Number.isSafeInteger(result.configRevision)) configRevisionRef.current = result.configRevision
          setConfig(result.config === undefined ? null : result.config)
          setCheckedRevision(result.configRevision)
          if (services.some(name => boundKeys.current[name] !== savedTarget(result.config,name))) load()
          if (!inline) setNotice({ kind: 'ok', text: t('settings.saved') })
        } else if (!inline) {
          const imageField=['imageApiEndpoint','imageProtocol','imageModel'].some(key=>Object.hasOwn(patch,key))
          const error=result.reason==='invalid-values' && Object.hasOwn(patch,'imageApiEndpoint')?'invalidEndpoint':'saveFailed'
          setNotice({kind:'error',text:imageField?t('settings.image.'+error):result.message || result.reason || 'unknown'})
        }
        return result.ok === true
      }, [t,load])

      const settingsSaving = useRef(false)
      const saveChecked = async patch => {
        if (pending || settingsSaving.current || (Number.isSafeInteger(checkedRevision) &&
            (checkedRevision !== configRevisionRef.current || lastOwner.current === false))) return false
        settingsSaving.current = true
        try { return await apply(patch,true,checkedRevision) }
        finally { settingsSaving.current = false }
      }

      const toggle = useCallback((key, next) => {
        const guarded = (DANGER_GUARDS.indexOf(key) >= 0 && next === true)
          || (GOVERNANCE_GUARDS.indexOf(key) >= 0 && next === false)
        if (guarded) {
          setConfirming({ key, next })
          return
        }
        apply({ [key]: next })
      }, [apply])

      // 徽标必须来自同一地址及协议的配置读取，切换目标时不沿用旧掩码。
      const onStale = useCallback(() => {
        if (lastOwner.current === 'denied') return
        setNotice({ kind:'error', text:t('settings.secret.stale') })
        load()
      },[t,load])
      const secretSaved = useCallback((name, state, revision) => {
        if (name === 'main') setSecret(state)
        setSecrets(previous => ({ ...previous, [name]:state }))
        if (Number.isSafeInteger(revision) && revision !== configRevisionRef.current) {
          configRevisionRef.current = revision
          load()
        }
      },[load])
      const targetPending = pending || (Number.isSafeInteger(checkedRevision) && checkedRevision !== configRevisionRef.current)
      const imageSaving=useRef(false)
      const imageLocked=targetPending || !Number.isSafeInteger(checkedRevision)
      const saveImage=async patch=>{
        if (imageLocked || imageSaving.current || configRevisionRef.current!==checkedRevision ||
            lastOwner.current===false || lastOwner.current==='denied') return
        imageSaving.current=true
        try { return await apply(patch,false,checkedRevision) }
        finally { imageSaving.current=false }
      }
      const editTarget = name => editing => setEditingTargets(previous =>
        !!previous[name] === editing ? previous : { ...previous,[name]:editing })
      const keyFor = name => !editingTargets[name] && boundKeys.current[name] === savedTarget(config,name)
        ? (name === 'main' ? secret : secrets[name]) : null
      const secretProps = name => ({
        t,name,pending:targetPending,onStale,revision:configRevisionRef,onSaved:secretSaved,
        editing:!!editingTargets[name],secret:keyFor(name),endpoint:config[name+'ApiEndpoint'] || '',
        ...(name === 'image' && {imageProtocol:config.imageProtocol}),
      })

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
            notice === null ? t('settings.loading') : t(notice.kind === 'denied' ? 'settings.accessLost' : 'settings.unavailable')),
          notice && h('button',{type:'button',className:'lx-light-act',onClick:()=>load()},t('overview.retryLoad')),
        )
      }

      // 专用配置响应只向所有者附带密钥状态，普通状态帧中的开关不代表写权限。
      const owner = secret !== null
      const confirmation = confirming !== null && h(ConfirmDialog, {
        key: confirming.key,
        title: t('settings.confirm.' + confirming.key + '.title'),
        body: t('settings.confirm.' + confirming.key + '.body'),
        confirmLabel: t('settings.confirm.accept'),
        cancelLabel: t('settings.confirm.cancel'),
        onConfirm: confirmYes,
        onCancel: () => setConfirming(null),
      })
      if (skillsOnly) return h('div', { className:'lx-page lx-skills-page', 'data-lianxi-skills': owner ? 'ready' : 'restricted' },
        confirmation,
        notice && h('p',{className:'lx-notice','data-lianxi-notice':notice.kind,role:'status'},notice.text),
        owner ? h(SkillPanel,{t,config,active:true,standalone:true,pending,toggle,apply})
          : h('p',{className:'lx-notice',role:'status'},t('overview.ownerSkills')))
      const openSkills=onSkills && h('button',{type:'button', className:'lx-light-act lx-open-skills',
        'data-lianxi-open-skills':true,onClick:onSkills},h(Glyph,{name:'spark',size:17}),t('overview.skillEntry'))
      const categories = owner ? ['core','ai','gov'] : ['core']
      const icons = {
        model:'spark', budget:'gauge', features:'sliders', emotion:'heart', windows:'moon', embed:'nodes',
        image:'gallery', search:'search', governance:'shield', evolution:'check', 'skill-evolution':'spark',
        archive:'storage', portable:'book', backup:'restore', retention:'time', diagnostics:'pulse', aux:'cloud', presets:'sliders',
      }
      const showAux=owner && auxFields.every(key=>Object.hasOwn(config,key))
      const showPresets=owner && Number.isSafeInteger(checkedRevision) && config.llmLimits?.sleep!==undefined
      const SETTINGS_SEARCH_ITEMS = [
        { id: 'features', pane: 'core', title: t('settings.features.title'), hints: 'switch common engine muse proactive speak sleep feel evolution parameter suggestions state self-check recall 开关 常用 引擎 内循环 主动说话 睡眠 情绪 自主 持续进化 参数建议 按需感知状态 对话中引用记忆' },
        { id: 'emotion', pane: 'core', title: t('settings.emotion.title'), hints: 'name companion 名称 名字 称呼 perspective 换位 倾听 emotion mood personality live vivid sensitivity judge jealousy 情绪 脾气 心情 吃醋 占有欲 鲜明 灵敏度 潜台词 反话 实时注入' },
        { id: 'windows', pane: 'core', title: t('settings.windows.title'), hints: 'quiet hours speak time window bedtime proactive contact timezone 安静时段 安静 免打扰 时段 发言 睡眠 整理 主动联系 跨午夜 时区' },
        { id: 'budget', pane: 'core', title: t('settings.budget.title'), hints: 'limit budget daily quota willpower sleep cache hit tokens 预算 每日调用上限 额度 意志力 睡眠 缓存 命中率',
          advanced: 'daily allocation bucket share 分桶 份额 每日额度分配' },
        ...(showPresets?[{id:'presets',pane:'core',title:t('prefs.presets'),hints:'usage presets reduce cost quiet limits 调用次数 场景预设 节省 少打扰 费用'}]:[]),
        { id: 'model', pane: 'ai', title: t('settings.model.title'), hints: 'model provider endpoint api key channel 模型 服务商 接口渠道 密钥 连接 测试调用',
          advanced: 'advanced headers token temperature timeout 高级参数 请求头 温度 超时 最大输出 单次输出上限' },
        { id: 'image', pane: 'ai', title: t('settings.image.title'), hints: 'image drawing picture provider protocol dashscope wanx key notebook draft 画图 图片 图像 协议 百炼 通义 密钥 本子 画稿 画室 本地画笔' },
        { id: 'search', pane: 'ai', title: t('settings.search.title'), hints: 'web search provider key 搜索 网络 密钥' },
        ...(showAux?[{id:'aux',pane:'ai',title:t('prefs.aux'),hints:'auxiliary model routing DSH 分工 第二模型 双模型 辅助渠道 判读 睡眠 后台 限额'}]:[]),
        { id: 'embed', pane: 'ai', title: t('settings.embed.title'), hints: 'embedding vector local cloud 1024 bge dimensions floor key 语义 嵌入 向量 本地 云端 维度 门槛 密钥' },
        { id: 'governance', pane: 'gov', title: t('settings.governance.title'), hints: 'write gate 写闸 写入 闸门 review audit encryption governance approval 审批 审计 加密 治理' },
        { id: 'evolution', pane: 'gov', title: t('settings.evolution.title'), hints: 'reply settings review approval rollback 回复参数 审批 提案 建议 回退 摘录' },
        { id: 'skill-evolution', pane: 'gov', title: t('settings.skills.title'), hints: 'skill draft 技能 进化 限额 整理 草案 回测 采纳 撤回' },
        ...(typeof config.archiveEnabled==='boolean' ? [{ id:'archive', pane:'gov', title:t('settings.archive.title'),
          hints:'archive memories history recall 冷档 记忆沉淀 归档 翻档 久未确认 待办' }] : []),
        { id:'portable',pane:'gov',title:t('prefs.portable'),hints:'export keepsake transfer download offline restore html json 导出 下载 迁移 留念 换机 档案 随笔 画作' },
        { id: 'backup', pane: 'gov', title: t('settings.backup.title'), hints: 'backup snapshot rolling slots interval storage disk 备份 滚动 槽位 间隔 快照 存储 磁盘' },
        { id: 'retention', pane: 'gov', title: t('settings.retention.title'), hints: 'memory maintenance retention cleanup keep days 记忆清理 记忆维护 维护 清理 保留 天数' },
        { id:'diagnostics',pane:'gov',title:t('prefs.diagnostics'),hints:'diagnostics timeout receipt delivery fallback quiet 运行诊断 为什么没说话 主动联系 判读 截断 超时 冷却 送达 回执' },
      ].filter(item => owner || (item.pane === 'core' && item.id !== 'budget'))
      const current = SETTINGS_SEARCH_ITEMS.find(item => item.id === selection)
        || SETTINGS_SEARCH_ITEMS.find(item => item.id === (owner ? 'model' : 'features'))
      const subTab = current.pane
      const name = item => t('prefs.' + item.id)
      const category = id => t(id === 'core' ? 'tab.settings.core' : 'prefs.' + id)
      const quickIds = ['model','budget']
      const section = item => quickIds.includes(item.id) ? t('prefs.quick') : category(item.pane)
      const searchNeedle = settingsSearch.trim().toLocaleLowerCase()
      const settingsMatches = searchNeedle ? SETTINGS_SEARCH_ITEMS.filter(item =>
        [name(item), item.title, item.hints, item.advanced, section(item)].join(' ').toLocaleLowerCase().includes(searchNeedle)) : []

      // 两种宽度共用一套表单，跳转只改变可见性，保留尚未提交的输入。
      const focusSetting = (selector, expand) => {
        if (typeof window.requestAnimationFrame !== 'function') return
        window.requestAnimationFrame(() => {
          const target = settingsRoot.current?.querySelector(selector)
          if (!target) return
          if (expand) {
            const details = target.querySelector('[data-lianxi-group="' + expand + '"] details')
            details.open = true
            const summary = details.querySelector('summary')
            summary.focus({ preventScroll:true })
            summary.scrollIntoView({ block:'start' })
            return
          }
          target.focus({ preventScroll:true })
          const bar = target.querySelector('.lx-pref-detail-bar')
          if (!bar) {
            if (quickIds.includes(target.dataset.lianxiSettingLink) || target.hasAttribute('data-lianxi-guide-page') || target.hasAttribute('data-lianxi-guide')) {
              const home = target.closest('.lx-shell') || settingsRoot.current
              return home.scrollIntoView({ block:'start' })
            }
            return target.scrollIntoView({ block:'nearest' })
          }
          const actions = target.querySelector('.lx-model-actions')?.getBoundingClientRect()
          if (target.getBoundingClientRect().top < 0 || (bar.offsetHeight && actions?.bottom > window.innerHeight)) {
            target.scrollIntoView({ block:'start' })
          }
        })
      }
      const canGuide=owner && !!guideTo && !window.__LIANXI_PREVIEW__
      const showGuide=canGuide && guide==='open'
      const fromGuide=canGuide && guide==='detail'
      const goToSetting = (item,guided=false) => {
        if (item.id === 'skill-evolution' && onSkills) return onSkills()
        setGuide(guided?'detail':null)
        setSettingsSearch('')
        setSelection(item.id)
        setNotice(null)
        if (!quickIds.includes(item.id) && collapsed[item.pane]) setCollapsed(old => ({ ...old, [item.pane]:false }))
        const expand = searchNeedle && item.advanced?.includes(searchNeedle)
        focusSetting('[data-lianxi-editor="' + item.id + '"]', expand && item.id)
      }
      const toggleGuide = () => {
        setGuide(showGuide?null:'open')
        setSettingsSearch('')
        setSelection(null)
        focusSetting(showGuide?'[data-lianxi-guide=settings]':'[data-lianxi-guide-page]')
      }
      const back = () => {
        setSelection(null)
        if (fromGuide) setGuide('open')
        focusSetting('[data-lianxi-'+(fromGuide?'guide-to':'setting-link')+'="'+current.id+'"]')
      }
      const allowance = config.dailyLimit
      const budgetLabel = !Number.isSafeInteger(allowance) ? t('prefs.unknown') : allowance === 0 ? t('prefs.unlimited')
        : dailyUsed === null ? t('prefs.limit',{limit:allowance}) : t('prefs.usage',{used:dailyUsed,limit:allowance})
      const connected = config.modelEnabled !== false && modelStatus?.connected === true
      const stateLabel = t(config.modelEnabled === false ? 'prefs.off' : connected ? 'prefs.online' : 'prefs.offline')
      const modelLabel = connected && modelStatus.model ? modelStatus.model
        : config.chatModel || t('prefs.unknown')
      const link = (item, quick = false) => h('button', {
        key:item.id, type:'button', className:quick ? 'lx-pref-tile' : 'lx-pref-link',
        'data-lianxi-setting-link':item.id, 'aria-current':!showGuide && current.id === item.id ? 'page' : undefined,
        onClick:() => goToSetting(item),
      }, h('span',{className:'lx-pref-symbol'},prefIcon(icons[item.id],quick ? 21 : 17)),
        h('span',{className:'lx-pref-name'},name(item)), prefIcon('chevron',16),
        quick && h('span',{className:'lx-pref-value'},item.id === 'model'
          ? h('span',{className:'lx-pref-model',title:modelLabel,'data-connected':connected,
              'aria-label':stateLabel+' · '+modelLabel},config.modelEnabled === false ? stateLabel : modelLabel)
          : budgetLabel))
      const quickLinks = owner && h('div',{className:'lx-pref-quick'},
        quickIds.map(id=>link(SETTINGS_SEARCH_ITEMS.find(item=>item.id===id),true)))
      const menu = h('nav',{className:'lx-pref-menu','aria-label':prefCopy.shortcuts},
        quickLinks,
        canGuide && h('button',{type:'button','data-lianxi-guide':'settings','aria-expanded':showGuide,
          onClick:toggleGuide},prefIcon('book',17),t('guide.start'),prefIcon('chevron',16)),
        !owner && h('p',{className:'lx-sub',role:'status','data-lianxi-settings-restricted':true},t('guide.restricted')),
        categories.map(id => {
          const entries = SETTINGS_SEARCH_ITEMS.filter(item => item.pane===id && !quickIds.includes(item.id) &&
            !(onSkills && item.id==='skill-evolution'))
          return h('div',{className:'lx-pref-category',key:id},
            h('button',{type:'button',className:'lx-pref-category-title','data-lianxi-subtab':id,
              'aria-expanded':!collapsed[id],onClick:()=>setCollapsed(old=>({...old,[id]:!old[id]}))},
            category(id),prefIcon('down',15)),
            h('div',{className:'lx-pref-links',hidden:!!collapsed[id]},entries.map(item=>link(item))))
        }))

      return h('div', { ref: settingsRoot, className: 'lx-page lx-preferences', 'data-lianxi-settings': 'ready', 'data-editing': !!selection || showGuide, 'data-lianxi-mood': moodTheme },
        h(PageHead, { t, part: 'settings', conn: 'online' }),
        confirmation,

        h('header', { className: 'lx-preferences-intro' },
          h('div', { className: 'lx-preferences-intro-copy' },
            h('h2', { className: 'lx-preferences-heading' }, prefCopy.title),
          ),
          h('div', { className: 'lx-preferences-search-wrap' },
          h('div', { className: 'lx-preferences-search' },
            prefIcon('search', 17),
            h('input', { type: 'search', onKeyDown: (e) => {
              if (e.key === 'Escape') setSettingsSearch('')
              if (e.key === 'Enter' && !e.nativeEvent?.isComposing && settingsMatches.length) goToSetting(settingsMatches[0])
            }, value: settingsSearch, placeholder: prefCopy.search, 'aria-label': prefCopy.search, 'data-lianxi-settings-search': true, onChange: (event) => setSettingsSearch(event.target.value) }),
            settingsSearch && h('button', { type: 'button', className: 'lx-preferences-clear', 'aria-label': prefCopy.clear, onClick: () => setSettingsSearch('') }, '×'),
          ),
          settingsSearch && h('div', { className: 'lx-preferences-results', role: 'group', 'aria-label': prefCopy.shortcuts, 'data-lianxi-settings-results': true },
            settingsMatches.length > 0
              ? settingsMatches.map(item => h('button', { key:item.id, type:'button', className:'lx-preferences-result',
                'data-lianxi-settings-result':item.id, onClick:()=>goToSetting(item) },
                prefIcon(icons[item.id]), h('span',null,name(item)), h('span',{className:'lx-preferences-result-path'},section(item))))
              : h('p', { className: 'lx-preferences-no-results' }, prefCopy.noResults),
          ),
        ),
        ),
        h('div',{className:'lx-pref-layout'},
          menu,
          showGuide && h('section',{className:'lx-guide-page',tabIndex:-1,'data-lianxi-guide-page':true},
            h('header',null,h('button',{type:'button',className:'lx-guide-back','data-lianxi-guide-back':true,onClick:toggleGuide},
              prefIcon('left',17),t('prefs.back')),h('h3',null,t('guide.start'))),
            h(GuideLinks,{t,go:target=>{
              const setting=SETTINGS_SEARCH_ITEMS.find(item=>item.id===target)
              if (setting) goToSetting(setting,true)
              else guideTo(target)
            }})),
          h('div',{className:'lx-pref-editor',tabIndex:-1,'data-lianxi-editor':current.id,
            role:'region',hidden:showGuide,'aria-label':name(current)},
          h('div',{className:'lx-pref-detail-bar','data-guide-detail':fromGuide},
            h('button',{type:'button',className:'lx-pref-back','data-lianxi-settings-back':true,onClick:back},
              prefIcon('left',17),t(fromGuide?'guide.return':'prefs.back')),
            owner && quickIds.includes(current.id) && h('button',{type:'button',className:'lx-pref-jump',
              'data-lianxi-settings-jump':current.id==='model'?'budget':'model',
              onClick:()=>goToSetting(SETTINGS_SEARCH_ITEMS.find(item=>item.id!==current.id && quickIds.includes(item.id)),fromGuide)},
              t('prefs.'+(current.id==='model'?'budget':'model')),prefIcon('chevron',16))),

        h('p', {
          className: 'lx-notice', hidden: notice === null, role: 'status',
          'data-lianxi-notice': notice?.kind,
        }, notice?.text),
        !pending && targetPending && notice?.kind === 'error' && h('button',{
          type:'button',className:'lx-light-act',onClick:()=>load(),
        },t('overview.retryLoad')),

        // ─── 设置子屏 01：核心·节律（功能开关 + 时段 + 预算） ───
        h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'core', hidden: subTab !== 'core' },
          // 功能开关
          h('section', { className: 'lx-section', 'data-lianxi-group': 'features', hidden: current.id !== 'features' },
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
            owner && typeof config.selfSenseEnabled==='boolean' && h(SwitchRow, {
              label:t('settings.features.sense'),
              hint:t('settings.features.sense.hint'),
              checked:config.selfSenseEnabled,
              disabled:pending,
              onChange:next=>toggle('selfSenseEnabled',next),
            }),
            owner && h(SwitchRow, {
              label: t('settings.features.evolution'),
              hint: t('settings.features.evolution.hint'),
              danger: true,
              checked: config.selfEvolutionEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('selfEvolutionEnabled', next),
            }),
          ),

          // 情绪与脾气表现
          h('section', { className: 'lx-section', 'data-lianxi-group': 'emotion', hidden: current.id !== 'emotion' },
            h('div',{className:'lx-pref-emotion'},
              h(Cameo, { t, small:true, id:'03', feeling:portrait.feeling, activity:config.engineEnabled === false ? 'paused' : moodTheme === 'asleep' ? 'asleep' : 'awake' }),
              h('h3', { className: 'lx-section-title' }, t('settings.emotion.title'))),
            owner && h(TextRow, {
              label: t('settings.emotion.name'),
              value: config.companionName ?? '鲢汐',
              placeholder: t('settings.emotion.namePlaceholder'),
              disabled: pending,
              onCommit: (next) => apply({ companionName: next ? next.trim() : '' }),
            }),
            h(SwitchRow, {
              label: t('settings.emotion.liveMood'),
              hint: t('settings.emotion.liveMood.hint'),
              checked: config.liveMoodEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('liveMoodEnabled', next),
            }),
            h(SelectRow, {
              label: t('settings.emotion.expression'),
              value: config.emotionExpression ?? 'vivid',
              options: [
                { value: 'vivid', label: t('settings.emotion.expression.vivid') },
                { value: 'natural', label: t('settings.emotion.expression.natural') },
                { value: 'restrained', label: t('settings.emotion.expression.restrained') },
              ],
              disabled: pending,
              onCommit: (next) => apply({ emotionExpression: next }),
            }),
            h(NumberRow, {
              label: t('settings.emotion.sensitivity'),
              value: config.emotionSensitivity ?? 1.35,
              min: 0.5,
              max: 2.0,
              float: true,
              step: 0.05,
              disabled: pending,
              onCommit: (next) => apply({ emotionSensitivity: next }),
            }),
            owner && h(SwitchRow, {
              label: t('settings.emotion.perspective'),
              hint: t('settings.emotion.perspective.hint'),
              checked: config.perspectiveHintEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('perspectiveHintEnabled', next),
            }),
            owner && h(SwitchRow, {
              label: t('settings.emotion.modelJudge'),
              hint: t('settings.emotion.modelJudge.hint'),
              checked: config.modelJudgeEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('modelJudgeEnabled', next),
            }),
            owner && h(SwitchRow, {
              label: t('settings.emotion.parallelJudge'),
              hint: t('settings.emotion.parallelJudge.hint'),
              checked: config.parallelJudgeEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('parallelJudgeEnabled', next),
            }),
          ),

          // 时段
          h('section', { className: 'lx-section', 'data-lianxi-group': 'windows', hidden: current.id !== 'windows' },
            h('h3', { className: 'lx-section-title' }, t('settings.windows.title')),
            h(TimeWindows, { t, config, disabled:pending, onCommit:patch => apply(patch, true) }),
            h(NumberRow, {
              label: t('settings.windows.deepTidy'),
              value: config.deepTidyHour,
              min: 0,
              max: 23,
              disabled: pending,
              onCommit: (next) => apply({ deepTidyHour: next }),
            }),
            owner && h(TextRow, {
              label: t('settings.windows.timezone'),
              value: config.timezone ?? '',
              placeholder: t('settings.windows.timezonePlaceholder'),
              disabled: pending,
              onCommit: (next) => apply({ timezone: next ? next : null }),
            }),
          ),

          showPresets && h(ScenePresets,{t,config,active:current.id==='presets',revision:checkedRevision,
            latest:configRevisionRef,pending:targetPending,onSave:saveChecked}),

          // 预算
          owner && h('section', { className: 'lx-section', 'data-lianxi-group': 'budget', hidden: current.id !== 'budget' },
            h('header',{className:'lx-pref-limit'},
              h('h3', { className:'lx-section-title' }, t('prefs.budget')),
              h('span',null,budgetLabel)),
            Number.isSafeInteger(allowance) && allowance > 0 && dailyUsed !== null && h('div',{
              className:'lx-pref-usage-track','aria-hidden':true,
            }, h('span',{style:{transform:'scaleX('+Math.min(1,dailyUsed/allowance)+')'}})),
            h(BudgetLimit,{name:'dailyLimit',value:config.dailyLimit,min:1,max:999,pending,t,
              onSave:dailyLimit=>saveChecked({dailyLimit})}),
            h(BudgetLimit,{name:'willpowerLimit',value:config.willpowerLimit ?? 3,min:0,max:100,pending,t,
              onSave:willpowerLimit=>saveChecked({willpowerLimit})}),
            h(BudgetLimit,{name:'sleepLimit',value:config.llmLimits?.sleep ?? 10,min:0,max:999,pending,t,
              onSave:sleep=>saveChecked({llmLimits:{sleep}})}),
            h(DailyUsage,{t,usage:dayUsage}),
            h(CacheUsage, { t }),
            showAux && h(RouteUsage,{t,onEdit:()=>goToSetting(SETTINGS_SEARCH_ITEMS.find(item=>item.id==='aux'))}),
            h(BudgetShares,{value:config.bucketShares,pending,t,onSave:bucketShares=>saveChecked({bucketShares})}),
          ),
        ),

        // ─── 设置子屏 02：模型·工具（模型接口工作台 + 画图 + 搜索，各服务密钥直接内聚于本卡，消除跨页重叠） ───
        owner && h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'ai', hidden: subTab !== 'ai' },
          // 模型（读情绪的脑子：自定义渠道 + 自定义请求地址 + 主密钥 + 自定义请求头 + 获取模型 + 测试调用并保存连接）
          h('div',{ hidden: current.id !== 'model' },h(ModelApiSection, {
            t,
            config,
            secret: keyFor('main'),
            revision: configRevisionRef,
            onStale,
            modelStatus,
            pending:targetPending,
            toggle,
            apply,
            onAttempt: () => setNotice(previous => previous?.kind === 'ok' || previous?.text === t('settings.secret.stale') ? null : previous),
            onSecretSaved: secretSaved,
            onConnected: (nextCfg, nextSec, nextMod, revision) => {
              if (nextCfg !== undefined && nextCfg !== null) {
                setConfig(nextCfg)
                setCheckedRevision(revision)
              } else load()
              if (nextSec !== undefined && nextSec !== null) {
                boundKeys.current.main = savedTarget(nextCfg,'main')
                secretSaved('main', nextSec, revision)
              }
              if (nextMod !== undefined) setModelStatus(nextMod)
            },
          })),

          showAux && h(AuxModel,{t,config,active:current.id==='aux',pending:targetPending,
            revision:checkedRevision,onSave:saveChecked}),

          // 语义嵌入：本地 1024 维模型与云端 OpenAI 兼容 /embeddings 并存切换
          h('section', { className: 'lx-section', 'data-lianxi-group': 'embed', hidden: current.id !== 'embed' },
            h('h3', { className: 'lx-section-title' }, t('settings.embed.title')),
            h('p', { className: 'lx-sub' }, t('settings.embed.hint')),
            h(SelectRow, {
              label: t('settings.embed.mode'),
              value: config.embedMode || 'local',
              options: [
                { value: 'local', label: t('settings.embed.mode.local') },
                { value: 'cloud', label: t('settings.embed.mode.cloud') },
                { value: 'off', label: t('settings.embed.mode.off') },
              ],
              disabled: pending,
              onCommit: (next) => apply({ embedMode: next }),
            }),
            h(NumberRow, {
              label: t('settings.embed.floor'),
              value: config.embedFloor ?? 0.55,
              min: 0.2,
              max: 0.95,
              float: true,
              step: 0.05,
              disabled: pending,
              onCommit: (next) => apply({ embedFloor: next }),
            }),
            h('p', { className: 'lx-sub' }, t('settings.embed.localTitle') + ' · ' + t('settings.embed.localHint')),
            h(TextRow, {
              label: t('settings.embed.localModel'),
              value: config.embedLocalModel ?? 'Xenova/bge-large-zh-v1.5',
              placeholder: 'Xenova/bge-large-zh-v1.5',
              disabled: pending,
              onCommit: (next) => apply({ embedLocalModel: next }),
            }),
            h('p', { className: 'lx-sub' }, t('settings.embed.cloudTitle')),
            h(TextRow, {
              label: t('settings.embed.cloudEndpoint'),
              value: config.embedApiEndpoint ?? '',
              placeholder: t('settings.image.endpointPlaceholder'),
              disabled: pending,
              onEditing: editTarget('embed'),
              onCommit: (next) => apply({ embedApiEndpoint: next }),
            }),
            h(TextRow, {
              label: t('settings.embed.cloudModel'),
              value: config.embedModel ?? '',
              placeholder: t('settings.embed.cloudModelPlaceholder'),
              disabled: pending,
              onCommit: (next) => apply({ embedModel: next }),
            }),
            h(NumberRow, {
              label: t('settings.embed.cloudDimensions'),
              value: config.embedDimensions ?? null,
              min: 64,
              max: 4096,
              nullable: true,
              disabled: pending,
              onCommit: (next) => apply({ embedDimensions: next }),
            }),
            h(SecretBlock, {
              ...secretProps('embed'),
              label: t('settings.embed.key'),
            }),
            h(EmbedTestRow, {
              config,t,onStale,revision:configRevisionRef,
              disabled: targetPending || !!editingTargets.embed,
            }),
          ),

          // 外部绘图与本地画笔分别按各自的开关和可用条件显示。
          h('section', { className: 'lx-section', 'data-lianxi-group': 'image', hidden: current.id !== 'image' },
            h('h3', { className: 'lx-section-title' }, t('settings.image.title')),
            h(SwitchRow, {
              label: t('settings.image.enabled'),
              hint: t('settings.image.hint'),
              checked: config.imageEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('imageEnabled', next),
            }),
            h(ImageCheck,{t,config,secret:keyFor('image'),revision:checkedRevision,editing:!!editingTargets.image}),
            typeof config.imageProtocol === 'string' ? h(SelectRow, {
              label:t('settings.image.protocol'),value:config.imageProtocol,disabled:imageLocked || !!editingTargets.image,
              options:['openai','dashscope'].map(value=>({value,label:t('settings.image.protocol.'+value)})),
              onCommit:next=>saveImage({imageProtocol:next}),
            }) : h(SelectRow, {
              label:t('settings.image.provider'),value:config.imageProvider,options:['openai','custom'],
              disabled:pending,onCommit:next=>apply({imageProvider:next}),
            }),
            h(TextRow, {
              label:t('settings.image.endpoint'),value:config.imageApiEndpoint,disabled:imageLocked,
              placeholder:t(config.imageProtocol==='dashscope'?'settings.image.dashPlaceholder':'settings.image.endpointPlaceholder'),
              onEditing:editTarget('image'),onCommit:next=>saveImage({imageApiEndpoint:next}),
            }),
            h('p',{className:'lx-sub'},t(config.imageProtocol==='dashscope'?'settings.image.dashHelp':'settings.image.openaiHelp')),
            h(SecretBlock,{...secretProps('image'),label:t('settings.image.key')}),
            h(ImageModelRow,{t,config,saveImage,onStale,active:current.id==='image',
              configured:keyFor('image')?.configured===true,disabled:imageLocked || !!editingTargets.image,
              revision:checkedRevision,latest:configRevisionRef}),
            typeof config.localDrawingEnabled === 'boolean' && h(SwitchRow, {
              label: t('settings.image.local'),
              hint: t('settings.image.localHint'),
              checked: config.localDrawingEnabled,
              disabled: pending,
              onChange: (next) => toggle('localDrawingEnabled', next),
            }),
            typeof config.creativeNotesEnabled === 'boolean' && h(SwitchRow, {
              label: t('settings.image.creative'),
              hint: t('settings.image.creativeHint'),
              checked: config.creativeNotesEnabled,
              disabled: pending,
              onChange: (next) => toggle('creativeNotesEnabled', next),
            }),
            typeof config.autoEssayEnabled === 'boolean' && h(SwitchRow, {
              label: t('settings.image.autoEssay'),
              hint: t('settings.image.autoEssayHint'),
              checked: config.autoEssayEnabled,
              disabled: pending || (!config.autoEssayEnabled && !config.creativeNotesEnabled),
              onChange: next => toggle('autoEssayEnabled', next),
            }),
            Number.isSafeInteger(config.autoEssayDailyLimit) && h('div',{'data-lianxi-essay-limit':true},
              h(NumberRow, { label:t('settings.image.essayLimit'), value:config.autoEssayDailyLimit,
                min:0,max:999,disabled:pending,onCommit:autoEssayDailyLimit=>apply({autoEssayDailyLimit}) }),
              h('p',{className:'lx-sub'},t('settings.image.essayBudget'))),
          ),

          // 搜索：没配密钥就降级免费（内嵌搜索密钥，避免误把密钥填进 API 地址框）
          h('section', { className: 'lx-section', 'data-lianxi-group': 'search', hidden: current.id !== 'search' },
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
              onEditing: editTarget('search'),
              onCommit: (next) => apply({ searchApiEndpoint: next }),
            }),
            h(SecretBlock, {
              ...secretProps('search'),
              label: t('settings.search.key'),
            }),
          ),
        ),

        // ─── 设置子屏 03：治理·清理（治理 + 日志清理） ───
        owner && h('div', { className: 'lx-deck-pane', 'data-lianxi-pane': 'gov', hidden: subTab !== 'gov' },
          h(Diagnostics,{t,active:current.id==='diagnostics',lastOwner,revision:configRevisionRef,checkingReset}),
          // 治理
          h('section', { className: 'lx-section', 'data-lianxi-group': 'governance', hidden: current.id !== 'governance' },
            h('h3', { className: 'lx-section-title' }, t('settings.governance.title')),
            h(SelectRow, {
              label: t('settings.budget.writeGate'),
              value: config.writeGate,
              options: ['warn', 'enforce', 'off'],
              disabled: pending,
              onCommit: (next) => apply({ writeGate: next }),
            }),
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

          h('div',{hidden:current.id!=='evolution'}, h(EvolutionPanel, { t, config, active:current.id === 'evolution' })),
          h('div',{hidden:current.id!=='skill-evolution'},onSkills
            ? h('section',{className:'lx-section','data-lianxi-group':'skill-evolution'},
                h('h3',{className:'lx-section-title'},t('settings.skills.title')),openSkills)
            : h(SkillPanel, { t, config, active:current.id === 'skill-evolution', pending, toggle, apply })),

          typeof config.archiveEnabled === 'boolean' && h('section', { className:'lx-section', 'data-lianxi-group':'archive', hidden: current.id !== 'archive' },
            h('h3', { className:'lx-section-title' }, t('settings.archive.title')),
            h('p', { className:'lx-sub' }, t('settings.archive.hint')),
            h(SwitchRow, { label:t('settings.archive.enabled'), checked:config.archiveEnabled,
              disabled:pending, onChange:next => toggle('archiveEnabled',next) }),
            h(NumberRow, { label:t('settings.archive.days'), value:config.archiveAfterDays ?? 30, min:1, max:3650,
              disabled:pending, onCommit:next => apply({ archiveAfterDays:next }) }),
            h(SwitchRow, { label:t('settings.archive.recall'), checked:config.archiveRecallEnabled === true,
              disabled:pending, onChange:next => toggle('archiveRecallEnabled',next) }),
            h('p', { className:'lx-sub' }, t('settings.archive.example')),
          ),

          h(PortablePanel,{t,active:owner && current.id==='portable',lastOwner}),

          // 自动全量备份：定时滚动备份整个数据目录（含 sqlite）
          h('section', { className: 'lx-section', 'data-lianxi-group': 'backup', hidden: current.id !== 'backup' },
            h('h3', { className: 'lx-section-title' }, t('settings.backup.title')),
            h('p', { className: 'lx-sub' }, t('settings.backup.hint')),
            h(SwitchRow, {
              label: t('settings.backup.enabled'),
              checked: config.backupEnabled === true,
              disabled: pending,
              onChange: (next) => toggle('backupEnabled', next),
            }),
            h(NumberRow, {
              label: t('settings.backup.interval'),
              value: config.backupIntervalHours ?? 12,
              min: 1,
              max: 168,
              disabled: pending || config.backupEnabled !== true,
              onCommit: (next) => apply({ backupIntervalHours: next }),
            }),
            h(NumberRow, {
              label: t('settings.backup.slots'),
              value: config.backupSlots ?? 3,
              min: 1,
              max: 10,
              disabled: pending || config.backupEnabled !== true,
              onCommit: (next) => apply({ backupSlots: next }),
            }),
            h(StorageCheck,{t,active:current.id==='backup',pending:targetPending,revision:checkedRevision,
              latest:configRevisionRef,lastOwner,enabled:config.backupEnabled,hours:config.backupIntervalHours,slots:config.backupSlots}),
          ),

          // 日志清理：每类单独设保留天数，0 = 这一类永不清理
          h('section', { className: 'lx-section', 'data-lianxi-group': 'retention', hidden: current.id !== 'retention' },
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
        )),
      )
    }

    // ---- 注册 ----
    const PACKAGE_ID = '@local/lianxi-panel'
    const STATUS_KIND = 'lianxi-status'
    const SETTINGS_KIND = 'lianxi-settings'

    return {
      inject: ['slots', 'sidebarRightTabs', 'locale'],
      apply(ctx) {
        const t = namedText(ctx.locale.bind(NS))

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'lianxi-panel: dictionaries')
        ctx.effect(() => injectStyles(), 'lianxi-panel: styles')

        // 状态页：形象和实时感受。
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: PACKAGE_ID + '#status',
          kind: STATUS_KIND,
          priority: 'extension',
          title: () => t('type.status.label'),
          guide: [{
            id: 'status',
            order: 20,
            title: () => t('guide.status.title'),
            icon: LianxiAvatar,
            description: () => t('guide.status.description'),
          }],
        }), 'lianxi-panel: 状态页类型')

        // 兼容宿主恢复的旧设置标签，不再向引导页提供独立入口。
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: PACKAGE_ID + '#settings',
          kind: SETTINGS_KIND,
          priority: 'extension',
          title: () => t('type.settings.label'),
        }), 'lianxi-panel: 设置页类型')

        // 两个正文各自注册在 sidebar.right.pane.tab 席位下。
        // key 是 tab 定义的 id，extension 与 builtin 各占一个格位。
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: PACKAGE_ID + '#status', locale: NS },
          props => h('div', {className:'lx-rail'}, h(LianxiShell, { ...props, t: namedText(props.t) })),
        )), 'lianxi-panel: 状态页正文')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: PACKAGE_ID + '#settings', locale: NS },
          props => h('div', {className:'lx-rail'}, h(SettingsBody, { ...props, t: namedText(props.t) })),
        )), 'lianxi-panel: 设置页正文')

        ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register(
          { name:'conversation.chat.turnTail', id:PACKAGE_ID+'#turn-memory', order:40, locale:NS }, TurnMemory,
        )), 'lianxi-panel: 逐轮记忆')

        const id = PACKAGE_ID + '#nav-status'
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => {
          // 宿主缓存列表标签，只在名字变动时更新本插件的注册项。头像跟随同一条状态流。
          let currentName=companionNameFrom(statusHub.latest())
          const register=()=>ctx.slots.register({name:'sidebar.panellist',id,order:41,
            label:()=>t('type.status.label')},NavigationIcon)
          let release=register()
          function NavigationIcon({size}) {
            const [avatar,setAvatar]=useState(()=>customAvatarFrom(statusHub.latest()))
            useEffect(()=>statusHub.subscribe(status=>{
              setAvatar(customAvatarFrom(status))
              const next=companionNameFrom(status)
              if (next!==currentName) {
                currentName=next
                release()
                release=register()
              }
            },()=>{},true),[])
            return h(LianxiAvatar,{size,src:avatar})
          }
          return ()=>release()
        }), 'lianxi-panel: 左侧导航')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: id },
          () => h('div', { className: 'lx-main', 'data-lianxi-main': id }, h(LianxiShell, { t })),
        )), 'lianxi-panel: 主区')
      },
    }
  },
})
