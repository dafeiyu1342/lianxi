// 触点统一映射到 768×1152。原画按自身比例显示，坐标独立于设备像素和裁切。
// head 是头骨椭球，neck 为颈部支点，torso 为肩背，arm 为手腕或衣袖。
// 每束头发有根部、中段、末梢和影响宽度。尾鳍另有独立关节。
export const WIDTH = 768
export const HEIGHT = 1152
export const POSES = {
  '01': {
    head: [328, 111, 122, 119], neck: [321, 204], torso: [304, 357, 152, 222],
    arm: [221, 247, 50, 75], flower: [396, 55], ear: [429, 168],
    hair: [[382,137,498,306,588,452,116],[355,143,382,319,486,415,86],[260,148,182,265,129,382,58]],
    special: 'fin', point: [574, 932], tempo: 5.6,
  },
  '02': {
    head: [362, 180, 202, 190], neck: [416, 337], torso: [423, 504, 222, 237],
    arm: [520, 387, 113, 78], flower: [204, 155], ear: [209, 332],
    hair: [[270,266,139,452,44,654,103],[480,183,585,322,713,534,78],[292,280,217,437,172,545,44]],
    special: 'blossom', point: [427, 38], tempo: 5.1,
  },
  '03': {
    head: [355, 179, 193, 190], neck: [402, 330], torso: [422, 499, 221, 240],
    arm: [530, 396, 119, 78], flower: [216, 154], ear: [207, 336],
    hair: [[248,254,143,459,56,639,105],[481,201,608,309,695,524,85],[257,266,234,398,158,478,47]],
    special: 'echo', point: [199, 332], tempo: 4.8,
  },
  '05': {
    head: [346, 200, 183, 183], neck: [399, 348], torso: [412, 472, 221, 207],
    arm: [274, 556, 56, 107], flower: [199, 181], ear: [190, 300],
    hair: [[246,230,141,423,46,584,102],[475,195,577,358,721,499,108],[498,302,632,527,662,678,78]],
    special: 'tea', point: [557, 110], tempo: 4.25,
  },
  '06': {
    head: [351, 122, 151, 145], neck: [377, 246], torso: [391, 420, 158, 206],
    arm: [423, 567, 80, 80], flower: [244, 94], ear: [224, 207],
    hair: [[257,174,157,375,94,571,95],[474,184,571,312,667,502,106],[284,229,252,395,201,505,68]],
    special: 'butterfly', point: [576, 269], tempo: 4.6,
  },
  '07': {
    head: [352, 183, 193, 187], neck: [403, 337], torso: [422, 503, 222, 226],
    arm: [517, 392, 104, 82], flower: [209, 147], ear: [204, 325],
    hair: [[240,257,147,418,94,651,99],[464,188,612,325,707,533,87],[262,306,232,394,151,553,52]],
    special: 'paper', point: [599, 234], tempo: 5.2,
  },
  '08': {
    head: [391, 400, 154, 155], neck: [423, 533], torso: [432, 644, 164, 168],
    arm: [453, 770, 71, 70], flower: [264, 364], ear: [278, 504],
    hair: [[305,466,208,546,158,708,89],[477,433,575,527,629,665,105],[367,458,290,580,274,654,48]],
    special: 'sunbeam', point: [560, 295], tempo: 6.5,
  },
  '09': {
    head: [561, 532, 157, 156], neck: [459, 626], torso: [357, 695, 179, 127],
    arm: [536, 695, 97, 55], flower: [528, 421], ear: [416, 488],
    hair: [[466,500,288,518,137,634,87],[440,557,281,605,140,678,61],[473,551,382,644,367,790,53]],
    special: 'dream', point: [641, 417], tempo: 7,
  },
  '10': {
    original: [853,1280], head: [268,109,113,104], flower: [334,44], ear: [361,166],
    special: 'fin', point: [596,790], tempo: 5.6,
  },
  '11': {
    original: [720,1280], head: [269,216,135,116], flower: [158,218], ear: [395,239],
    special: 'sunbeam', point: [592,175], tempo: 6.5,
  },
}

export const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const ease = x => x * x * (3 - 2 * x)
const ramp = (a, b, t) => ease(clamp((t - a) / (b - a)))
const pulse = (t, a, b, c, d) => ramp(a, b, t) * (1 - ramp(c, d, t))
const { PI, sin, cos, sqrt, abs, max, min, exp } = Math
const TAU = PI * 2
const rad = PI / 180

function oval(x, y, [cx, cy, rx, ry], inner = 0.35) {
  const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2
  return 1 - ramp(inner, 1, d)
}

function along(x, y, chain) {
  const [ax, ay, bx, by, cx, cy, r] = chain
  let best = 0, fraction = 0
  for (let i = 0; i < 2; i++) {
    const [ox, oy, dx, dy] = i === 0 ? [ax, ay, bx - ax, by - ay] : [bx, by, cx - bx, cy - by]
    const t = clamp(((x - ox) * dx + (y - oy) * dy) / (dx * dx + dy * dy))
    const weight = oval(x, y, [ox + t * dx, oy + t * dy, r, r], 0.08)
    if (weight > best) { best = weight; fraction = (i + t) * 0.5 }
  }
  return [best, fraction]
}

const tail = [440,550,700,688,594,888,116]
const fluke = [492,950,605,866,634,1003,96]
const gardenTail = [365,519,552,626,606,736,62]
const gardenFluke = [446,903,604,750,674,1059,91]

// 不向后台传坐标、任意文本或用户选择的场景。花冠、窗光和鳍只改变本地动画。
export function hitRegion(id, x, y) {
  const p = POSES[id]
  if (!p || !Number.isFinite(x) || !Number.isFinite(y)) return 'ambient'
  const f = FACES[id]
  const [cx, cy, rx, ry] = p.head
  const r = Math.max(42, rx * .29)
  if (oval(x, y, [...p.flower, r, r]) || oval(x, y, [...p.ear, 40, 36])) return 'special'
  if (id === '01' && y > 552 && (along(x, y, tail)[0] || along(x, y, fluke)[0])) return 'special'
  if (id === '10' && y > 490 && (along(x, y, gardenTail)[0] || along(x, y, gardenFluke)[0])) return 'special'
  const [a, b] = f.eyes
  const eyeX = (a[0] + b[0]) / 2
  const eyeY = (a[1] + b[1]) / 2
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
  const u = (x - eyeX) * cos(angle) + (y - eyeY) * sin(angle)
  const v = (y - eyeY) * cos(angle) - (x - eyeX) * sin(angle)
  if (Math.abs(u) < rx * .63 && v > -ry * .18 && v < ry * .53) return 'poke'
  if (oval(x,y,[cx,cy,rx,ry]) && v <= 0) return 'pat'
  return 'ambient'
}


// 每眼独立的瞳孔中心/半径和眼睑轮廓 (cx,cy,w,h,倾角)。特别处理侧脸、斜躺和刘海遮挡。
export const FACES = {
  '01': { eyes: [[271,119,8, 267,115,32,23,58],[318,137,10, 319,135,39,24,27]], mouth:[278,159,13,31], skin:'#ffe8eb' },
  '02': { eyes: [[343,260,16, 332,264,69,39,-32],[432,202,17, 432,198,72,42,-26]], mouth:[414,289,29,-33], skin:'#ffe5e9' },
  '03': { eyes: [[341,254,16, 331,255,63,41,-25],[423,201,18, 425,199,71,43,-19]], mouth:[400,280,33,-27], skin:'#ffe7e8' },
  '05': { eyes: [[326,265,16, 319,266,66,38,-27],[413,213,16, 416,212,70,43,-22]], mouth:[395,291,30,-24], skin:'#ffe4e5' },
  '06': { eyes: [[344,166,12, 340,166,45,26,-27],[403,132,12, 406,132,47,29,-19]], mouth:[392,182,20,-23], skin:'#ffe6e9' },
  '07': { eyes: [[342,256,17, 332,257,69,40,-27],[427,204,17, 430,201,71,44,-20]], mouth:[409,282,32,-27], skin:'#ffe4e6' },
  '08': { eyes: [[367,460,13, 363,459,51,32,-17],[442,425,14, 445,424,54,34,-19]], mouth:[420,485,25,-20], skin:'#f6d4d0' },
  '09': { eyes: [[507,550,14, 506,548,60,35,24],[580,605,14, 587,606,57,35,33]], mouth:[516,621,28,39], skin:'#f9dada' },
  '10': { eyes: [[229,120,9, 228,119,32,26,43],[277,146,11, 276,144,43,29,26]], mouth:[236,163,12,31], skin:'#ffe7eb' },
  '11': { eyes: [[251,280,13, 250,278,54,35,-25],[320,245,14, 319,244,55,34,-21]], mouth:[305,300,25,-20], skin:'#ffe6dc' },
}

function recoil(t, frequency, damping) {
  return sin(t * frequency) * exp(-damping * t)
}

// 同一组动作叠加到当前姿势。视线先行，头部和肩膀跟进，发饰和发尾延迟回落。
export function poseFrame(id, time, state) {
  const pose = POSES[id]
  const face = FACES[id]
  const { activity, asleep, reduced, kind = '', elapsed: dt = 0, x, y, side = 1 } = state
  const live = reduced ? 0 : 1
  const feeling = asleep ? 0 : clamp(Number(state.feeling) || 0,-1,1)
  const low = ramp(.12,.68,-feeling)
  const happy = ramp(.2,.79,feeling)
  const t = live * time
  const s = t / pose.tempo * TAU
  const rest = activity === 'rest' || activity === 'drowsy'
  const listen = !asleep && activity === 'listening'
  const work = !asleep && activity === 'working'
  const breath = (1 - cos(asleep ? t * .97 : s)) * .5
  const beat = (t + Number(id) * .58) % (pose.tempo * 1.68)
  const drift = sin(s * .55)
  const gust = (1 + sin(s * .6)) / 2
  const toss = pulse(beat, .45, 1.6, 2.42, 4.19)
  const touch = kind === 'special' || kind === 'ambient'
  const pat = kind === 'pat' ? pulse(dt, 0, .32, 1.05, 1.94) : 0
  const poke = kind === 'poke' ? recoil(dt, 11, 3.9) : 0
  const surprise = kind === 'poke' ? pulse(dt, 0, .09, .29, .79) : 0
  const eat = kind === 'feed' ? pulse(dt,.05,.54,.82,1.54) : 0
  const bite = kind === 'feed' ? pulse(dt,.35,.62,.78,.92) : 0
  const chew = kind === 'feed' ? pulse(dt,.82,1.01,1.73,2.22) * (.5 + .5*cos((dt-.85)*15)) : 0
  const ripple = touch ? pulse(dt,0,.34,.62,2.1) : 0
  const spring = touch ? recoil(dt, 9, 2.7) : 0
  const comfort = pat * (.75 + .25*sin(dt*9))
  const [cx,cy,rx,ry] = pose.head
  const [mx,my] = face.mouth
  const level = live * (asleep ? (id === '09' ? .5 : .2) : rest ? .63 : 1)
  const target = !asleep && !!state.gaze ? state.gaze : null
  let yaw = 0, roll = 0, pitch = 0, lean = 0, dip = 0, arm = 0
  let air = .45, gazeX = sin(.87*s) * .25, gazeY = .12 * cos(s*.65), eyelid = 0
  let smile = 0, ear = 0, skirt = 0
  switch (id) {
    case '01': // 花廊里回头，摆尾时身体有反向的小幅平衡
      lean = -4.5*drift
      roll = -3.8*toss + 1.4*drift
      yaw = 4.6*toss + 1.2*sin(s)
      pitch = 1.8*sin(s-.5)
      gazeX -= toss*.7
      arm = sin(s)*2
      air = .9 + ripple
      break
    case '02': // 轻轻欠身，指尖随花冠动作收回
      roll = -4.2*toss + 1.5*drift
      dip = toss*7
      yaw = -3*toss
      arm = -6*toss - 3.8*breath
      smile = .5*toss
      ear = 1.8*drift
      break
    case '03': { // 留意说话声，慢倾头后连续点两下
      const nod = pulse(beat,.1,.37,.44,.9) + .7*pulse(beat,.85,1.14,1.24,1.73)
      pitch = 4.2*nod
      dip = 6.1*nod
      roll = 3.4*drift - 1.2*nod
      arm = -2.2*nod
      ear = 5*toss+6*nod
      gazeX *= .3
      break
    }
    case '05': // 茶点前抬头张望
      roll = 3.6*drift
      pitch = -2.5*toss
      dip = -5.2*toss
      gazeX += .65*toss
      gazeY -= .5*toss
      arm = -4.6*ripple
      smile = .6*ripple
      break
    case '06': // 窗边双脚站定，以腰为支点换重心，目光随蝶
      lean = 11*drift
      roll = 2.6*drift - 2.35*toss
      yaw = 3.6*cos(.72*s)
      skirt = 7.6*sin(s-.72)
      arm = -4.5*breath
      gazeX += .63*cos(.72*s)
      air = .85 + .57*gust
      break
    case '07': // 阅读时逐行移动视线，抬头回应触摸
      gazeX = -.67 + (t%3.8)/3
      gazeY = .73
      dip = 6.2 + 2.8*drift - 7.6*ripple
      roll = 2.2*sin(s*.72)
      pitch = 4.8 + 1.5*drift
      arm = 3.1*drift
      air = .34
      break
    case '08': { // 困倦时点头，额发随后落下
      const doze = pulse(beat,.14,2.85,3.66,4.42)
      dip = 14*doze
      pitch = 6.2*doze
      roll = -5.2*doze + 1.24*drift
      gazeY = .72*doze
      eyelid = pulse(beat,2.35,2.79,3.64,4.02)
      arm = 2.2*doze
      break
    }
    case '09': // 躺下时重量落在枕头上，胸廓和颈部沿不同方向呼吸
      dip = 3.3*breath + 2.1*sin(s-.9)
      roll = 2.6*drift - 1.35*ripple
      lean = -3.2*breath
      arm = 2.2*sin(s-.61)
      // 枕边发梢随缓慢的呼吸起落，拂过后延迟停下，双眼保持闭合。
      air = .68 + .48*ripple
      eyelid = pulse(beat,1.76,2.27,3.95,4.49)
      break
  }
  // 情绪是底色，交互可暂时缓和低落，结束后回到实时的感受。
  dip += 6*low - 2.3*happy
  gazeY += .62*low - .1*happy
  roll += 1.2*low - .9*happy
  smile = smile*(1-low) + .29*happy
  if (target) {
    const follow = clamp(target[2])
    gazeX += (clamp((target[0] - cx)/(rx*1.25),-1,1) - gazeX)*follow
    gazeY += (clamp((target[1] - cy)/(ry*1.35),-1,1) - gazeY)*follow
  }
  if (touch && !asleep) {
    gazeX += (clamp((x-cx)/rx,-1,1)-gazeX)*ripple
    gazeY += (clamp((y-cy)/ry,-1,1)-gazeY)*ripple
  }
  if (listen) { roll -= 2.5; gazeX *= .3; gazeY *= .3; ear += 4 }
  if (work && id !== '07') { gazeY += .45; pitch += 1.9 }
  if (rest) { dip += 4; pitch += 3 }
  if (asleep) { gazeX = 0; gazeY = 0 }
  if (eat) { gazeX *= 1-eat; gazeY += (.82-gazeY)*eat }
  const beatBlink = t % (3.63 + Number(id)*.144)
  const blink = max(pulse(beatBlink, 1.33,1.424,1.461,1.59), pulse(t%13.7, 7.94,8.04,8.07,8.22))
  const eyes = max(eyelid * (1 - (target?.[2] || 0)*.98) * (kind ? 0 : 1), blink,
    kind === 'pat' ? pulse(dt,.07,.25,1.14,1.41) : 0,
    kind === 'feed' ? pulse(dt,.73,.9,1.44,1.76) : 0)
  const eyelids = [-1,1].map(i => asleep ? 1 : live*max(eyes, side === i ? surprise : 0))
  const scale = rx/185
  const shift = (lean + 3.8*gazeX - 19*side*poke + 12*side*comfort + 3*spring)*level*scale
  const bob = (dip + 14*comfort + 5.2*chew - 6.4*eat - 3.8*surprise + 3.2*spring)*level*scale - breath*live*(asleep ? 1.9 : 3.8)
  roll = (roll + 3.9*side*comfort - 8.2*side*poke - 2.9*eat + 2.8*spring)*level*rad
  pitch = (pitch + 3.7*gazeY + 4.2*pat - 2.3*eat - 3.5*surprise)*level*rad
  yaw = (yaw + 4.1*gazeX - 6.4*side*poke + side*comfort*2.7)*level*rad
  const headMotion = {
    cosR: cos(roll), sinR:sin(roll), cosY:cos(yaw), sinY:sin(yaw), cosP:cos(pitch), sinP:sin(pitch),
    shift, bob, mx, my, scale, rx, ry,
  }
  return {
    id, pose, face, t, s, x, y, side, kind, elapsed:dt, activity, asleep, reduced, ...headMotion,
    low, happy, breath:breath*live, lean:lean*level, skirt:skirt*level, arm:(arm - 6*pat + 8*poke - 3*eat)*level,
    air:air*level, ear:(ear + 13*spring + 8*pat)*level, gust:gust*level,
    gazeX:clamp(gazeX,-1,1)*level, gazeY:clamp(gazeY,-1,1)*level, eyelids,
    smile:clamp(smile + pat + .8*chew)*level, surprise, comfort, poke, pat, bite, chew, eat, ripple, spring,
    flick:level*(5*sin(s) + 21*spring - 16*poke + 12*pat),
  }
}

// 封闭边界上的规则三角网格。表面深度来自椭球颅骨和肩背，颈部有独立的三轴支点。
// 蒙皮权重只在换场时计算一次。指针和运行状态不会重建网格。
export function makeMesh(id) {
  const p = POSES[id], face = FACES[id]
  const [cx,cy,rx,ry] = p.head
  const [nx,ny] = p.neck
  const [mx,my] = face.mouth
  const step = 12, cols = WIDTH / step + 1, rows = HEIGHT / step + 1
  const base = new Float32Array(cols*rows*2)
  const xy = new Float32Array(base.length)
  const indices = new Uint16Array((cols-1)*(rows-1)*6)
  const joints = []
  let index = 0
  for (let j=0; j<rows; j++) for (let i=0; i<cols; i++) {
    const k = j*cols+i
    const x = i*step, y = j*step
    base[k*2] = x
    base[k*2 + 1] = y
    if (i < cols-1 && j < rows-1) {
      indices.set([k,k+1,k+cols,k+1,k+cols+1,k+cols], index)
      index += 6
    }
    const dist = ((x-cx)/rx)**2 + ((y-cy)/ry)**2
    const depth = sqrt(max(0, 1.4 - dist))*rx*.67
    const head = 1-ramp(.62,1.72,dist)
    const torso = oval(x,y,p.torso,.25)
    const arm = oval(x,y,p.arm,.18)
    const jaw = oval(x,y,[mx,my+10,rx*.31,ry*.29],.02)
    const ear = oval(x,y,[...p.ear,rx*.44,ry*.34],.07)
    const flower = oval(x,y,[...p.flower,rx*.44,ry*.4],.16)
    const skirt = id==='06' ? oval(x,y,[400,580,261,147]) * (1-arm) : 0
    const [fin,finT] = id==='01' ? along(x,y,tail) : [0,0]
    const tip = id==='01' ? along(x,y,fluke)[0] : 0
    const iris = max(...face.eyes.map(([a,b,r]) => oval(x,y,[a,b,r*1.26,r*1.26],.03)))
    const lock = p.hair.map(segment=>along(x,y,segment))
    const length = max(...lock.map(([w,t])=>w*t))
    const total = lock.reduce((acc, [w,t]) => acc+w*t, 0)
    const lag = lock.reduce((acc,[w,t],n) => acc+w*t*(t*1.64+n*.58), 0)/max(.01,total)
    const hair = length * (1-head*.88)*(1-arm*.64)
    if (!(head || torso || ear || flower || hair || fin || tip || arm || skirt || iris)) continue
    const freeX = ramp(0,72,min(x,WIDTH-x))
    const freeY = ramp(0,64,min(y,HEIGHT-y))
    joints.push({ k:k*2, x,y, dx:x-nx,dy:y-ny, depth, head, torso, arm, jaw, ear, flower, skirt, iris,
      hair, lag, fin:fin*finT, tip, freeX, freeY })
  }
  xy.set(base)
  const relaxed = new Float32Array(base.length)
  const row = cols*2
  function move(f) {
    const { sinR,cosR,sinY,cosY,sinP,cosP,scale,breath,shift,bob,lean,air,s } = f
    const curl = sin(s*.85-1.4)
    const finPulse = f.flick + (f.reduced ? 0 : 11*curl)
    const tailSway = sin(s*.85) * (f.reduced ? 0 : 12)
    for (const v of joints) {
      // 依次俯仰、偏航、侧倾。沿局部法线朝相机的部分投影更大。
      const vy = v.dy*cosP - v.depth*sinP
      const vz = v.dy*sinP + v.depth*cosP
      const vx = v.dx*cosY + vz*sinY
      const lens = 1260 / (1260 - (vz*cosY - v.dx*sinY - v.depth))
      const hx = (vx*cosR - vy*sinR)*lens - v.dx + shift
      const hy = (vx*sinR + vy*cosR)*lens - v.dy + bob
      const tail = max(v.fin,v.tip)
      const body = v.torso*(1-v.head)
      const inhale = breath*body
      let dx = hx*v.head + lean*body + (v.x-p.torso[0])*.011*inhale
      let dy = hy*v.head - (id==='09' ? 3.7 : 5.3)*inhale + f.arm*v.arm
      if (id==='09') dx -= 4*inhale
      dx += v.skirt*f.skirt + v.flower*f.flick*.34 - v.ear*f.ear*.23
      dy += v.ear*f.ear + v.flower*f.flick*.24
      if (v.hair) {
        const wave = sin(s - v.lag) + .37*sin(1.63*s - v.lag*.67)
        dx += v.hair*(air*(11*wave+6*f.gust) + f.flick*.7 + shift*.32)
        dy += v.hair*(air*(6*cos(s-v.lag)-4*f.gust) + bob*.28)
      }
      if (tail) {
        dx += tail*(tailSway + finPulse*.68)
        dy += tail*(.36*tailSway - .41*finPulse) + (v.x-595)*v.tip*finPulse*.006
      }
      xy[v.k] = v.x + dx*v.freeX
      xy[v.k+1] = v.y + dy*v.freeY
    }
    // 缝合相邻发束和颈肩的影响区，保持边界锚点。眼球和下巴随后独立运动。
    for (let j = 1; j < rows-1; j++) {
      for (let n = j*row+2; n < (j+1)*row-2; n++) {
        relaxed[n] = (xy[n-2] + 2*xy[n] + xy[n+2])*.25
      }
    }
    for (const v of joints) {
      const k = v.k
      if (v.freeX && v.freeY && k >= row*2 && k < xy.length-row*2 && k%row>=4 && k%row<row-4) {
        xy[k] = (relaxed[k-row] + 2*relaxed[k] + relaxed[k+row])*.25 + v.iris*f.gazeX*3.95*scale
        xy[k+1] = (relaxed[k+1-row] + 2*relaxed[k+1] + relaxed[k+1+row])*.25 +
          v.iris*f.gazeY*3.25*scale + v.jaw*scale*(4.8*f.bite+2.9*f.chew+1.8*f.surprise)
      }
    }
  }

  // 五官、配饰、点心也使用同一三角面的重心坐标，避免人物转头时浮在原处。
  function point(x,y) {
    const u = clamp(x/step,0,cols-1), v = clamp(y/step,0,rows-1)
    const i = min(Math.floor(u),cols-2), j = min(Math.floor(v),rows-2)
    const a = u-i, b = v-j
    const k = (j*cols+i)*2, row=cols*2
    const axis = n => (a+b<=1
      ? xy[n]*(1-a-b)+xy[n+2]*a+xy[n+row]*b
      : xy[n+row+2]*(a+b-1)+xy[n+row]*(1-a)+xy[n+2]*(1-b))
    return [axis(k),axis(k+1)]
  }

  // 反向找触点在原画上的位置，局部修正眼睛、发饰与尾鳍位移。
  function locate(x,y) {
    let u=x,v=y
    for (let i=0;i<4;i++) {
      const q = point(u,v)
      u += x-q[0]
      v += y-q[1]
    }
    return [u,v]
  }

  return { cols, rows, base, xy, indices, move, point, locate }
}
