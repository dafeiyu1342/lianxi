// Light, image-specific scenery overlays for the portrait layer.
// ctx is already in 768 x 1152 source coordinates.
const TAU = Math.PI * 2
const clamp01 = (n) => Math.max(0, Math.min(1, n))
const finite = (n, fallback) => Number.isFinite(n) ? n : fallback

function petal(ctx, x, y, r, angle, color, alpha = 0.65) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.globalAlpha *= alpha
  ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(0, -r)
  ctx.bezierCurveTo(r * 0.8, -r * 0.45, r * 0.65, r * 0.65, 0, r)
  ctx.bezierCurveTo(-r * 0.65, r * 0.65, -r * 0.8, -r * 0.45, 0, -r); ctx.fill(); ctx.restore()
}
function bubble(ctx, x, y, r, phase = 0, alpha = 0.4) {
  ctx.save(); ctx.globalAlpha *= alpha; ctx.strokeStyle = '#d5f3ef'; ctx.lineWidth = 2.2
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke()
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8; ctx.beginPath()
  ctx.arc(x - r * 0.22, y - r * 0.2, r * 0.68, Math.PI * 1.05 + phase * .03, Math.PI * 1.55 + phase * .03); ctx.stroke()
  ctx.restore()
}
function sparkle(ctx, x, y, r, phase, color = '#ffe8b8', alpha = 0.55) {
  const s = 0.75 + Math.sin(phase) * 0.12
  ctx.save(); ctx.translate(x, y); ctx.rotate(phase * 0.15); ctx.globalAlpha *= alpha
  ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.4, r * 0.13); ctx.lineCap = 'round'
  ctx.beginPath(); ctx.moveTo(-r * s, 0); ctx.quadraticCurveTo(0, -r * .12, r * s, 0)
  ctx.moveTo(0, -r * s); ctx.quadraticCurveTo(r * .12, 0, 0, r * s); ctx.stroke(); ctx.restore()
}
function wind(ctx, x, y, length, phase, color = '#d9f3ee', alpha = 0.38) {
  const sway = Math.sin(phase) * 18
  ctx.save(); ctx.globalAlpha *= alpha; ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.lineCap = 'round'
  ctx.beginPath(); ctx.moveTo(x, y); ctx.bezierCurveTo(x + length * .3, y - 22 + sway, x + length * .7, y + 24 - sway, x + length, y + sway * .25); ctx.stroke()
  ctx.restore()
}
function butterfly(ctx, x, y, phase, scale = 1, alpha = 0.68) {
  const flap = 0.68 + Math.abs(Math.sin(phase * 3.2)) * .32
  ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale); ctx.globalAlpha *= alpha
  ctx.fillStyle = '#d4b7f2'; ctx.strokeStyle = '#9d82c8'; ctx.lineWidth = 1.4
  ctx.beginPath(); ctx.ellipse(-11, -1, 12, 17 * flap, -.42, 0, TAU); ctx.ellipse(11, -1, 12, 17 * flap, .42, 0, TAU); ctx.fill(); ctx.stroke()
  ctx.strokeStyle = '#806493'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(0, 12)
  ctx.moveTo(0, -8); ctx.quadraticCurveTo(-4, -16, -7, -16); ctx.moveTo(0, -8); ctx.quadraticCurveTo(4, -16, 7, -16); ctx.stroke(); ctx.restore()
}
function crane(ctx, x, y, phase, scale = 1, alpha = 0.46) {
  const lift = Math.sin(phase * 1.6) * 5
  ctx.save(); ctx.translate(x, y + lift); ctx.scale(scale, scale); ctx.globalAlpha *= alpha
  ctx.fillStyle = '#f8f0ff'; ctx.strokeStyle = '#af91c6'; ctx.lineWidth = 2; ctx.lineJoin = 'round'
  ctx.beginPath(); ctx.moveTo(-35, 0); ctx.lineTo(-4, -12); ctx.lineTo(3, -4); ctx.lineTo(30, -22); ctx.lineTo(22, 3); ctx.lineTo(42, 10); ctx.lineTo(7, 10); ctx.lineTo(-4, 26); ctx.lineTo(-9, 8); ctx.closePath(); ctx.fill(); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(-4, -12); ctx.lineTo(7, 10); ctx.lineTo(22, 3); ctx.moveTo(-4, -12); ctx.lineTo(-9, 8); ctx.stroke(); ctx.restore()
}
function touchPoint(frame, fallback, safe) {
  if (frame.kind !== 'special' && frame.kind !== 'ambient') return fallback
  let p = null
  if (typeof frame.point === 'function' && Number.isFinite(frame.x) && Number.isFinite(frame.y)) {
    try { p = frame.point(frame.x, frame.y) } catch { p = null }
  }
  if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) p = [frame.x, frame.y]
  if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !safe(p[0], p[1])) return fallback
  return [p[0], p[1]]
}
function burst(ctx, x, y, t, color, mode = 'spark') {
  const elapsed = Math.max(0, finite(t, 0)); const k = clamp01(1 - elapsed / 2.6)
  if (k <= 0) return
  ctx.save(); ctx.globalAlpha *= k
  if (mode === 'water') {
    for (let i = 0; i < 3; i++) {
      const r = 12 + elapsed * (20 + i * 8)
      ctx.strokeStyle = color; ctx.lineWidth = 2.4 - i * .45; ctx.beginPath(); ctx.ellipse(x, y + i * 2, r, r * .42, 0, 0, TAU); ctx.stroke()
    }
    for (let i = 0; i < 5; i++) bubble(ctx, x + Math.sin(i * 8) * (18 + elapsed * 17), y - 12 - elapsed * (26 + i * 4), 3 + i % 2, t, .52 * k)
  } else {
    for (let i = 0; i < 5; i++) sparkle(ctx, x + Math.cos(i * 1.26) * (13 + elapsed * 12), y + Math.sin(i * 1.26) * (12 + elapsed * 10), 7 + i % 3, t + i, color, .72 * k)
  }
  ctx.restore()
}

// 睡着后无论固定哪幅形象，轻触只会吹出梦泡。泡泡偏离脸颊并按各自的速度消散。
function dream(ctx, frame, phase, elapsed, effect) {
  const [cx, cy, rx, ry] = frame.pose?.head || [561,532,157,156]
  const dir = cx < 410 ? 1 : -1
  const cloudX = cx + dir * rx * 1.64
  const cloudY = Math.max(126, cy - ry * .72)
  const rise = Math.sin(phase * .72) * 16
  const emit = (x,y,r,a,shine) => {
    ctx.save(); ctx.translate(x,y); ctx.globalAlpha = a
    const fill = ctx.createRadialGradient(-r*.3,-r*.45,1,0,0,r*1.1)
    fill.addColorStop(0, '#ffffffbf')
    fill.addColorStop(.54, '#dfedff30')
    fill.addColorStop(.89, '#af92df75')
    fill.addColorStop(1, '#fff0f6b0')
    ctx.beginPath(); ctx.arc(0,0,r,0,TAU); ctx.fillStyle=fill; ctx.fill()
    bubble(ctx,0,0,r,phase,.94)
    if (shine) sparkle(ctx,r*.45,-r*.62,Math.max(5,r*.42),phase,'#fff6cb',.96)
    ctx.restore()
  }
  for (let i=0;i<3;i++) {
    const r = 7+i*i*4
    emit(cloudX + dir * (i-1)*39 + Math.sin(phase+i)*9, cloudY-(i-1)*33-rise*(.6+.3*i), r, .67, i === 2)
  }
  if (!effect) return
  const position = touchPoint(frame,[cloudX,cloudY],(x,y) =>
    x > 54 && x < 714 && y > 92 && y < 1040 && ((x-cx)/rx)**2+((y-cy)/ry)**2 > 1.14)
  for (let i=0;i<6;i++) {
    const q=clamp01((elapsed-i*.115)/1.98)
    if (q<=0 || q>=1) continue
    const x = position[0] + (i-2.5)*16*Math.sin(q*2.1) + Math.sin(4.6*q+i)*23
    const y = position[1] - q*(94+(i%3)*36) - 27*Math.sin(q*Math.PI)
    emit(x,y,(10+(i%3)*8)*Math.min(1,q*6),Math.min(1,q*8,(1-q)*3),i%2===0)
  }
}

export function paintScenery(ctx, frame = {}) {
  const id = String(frame.id || '01').padStart(2, '0')
  if (!['01','02','03','04','05','06','07','08','09'].includes(id)) return
  const reduced = frame.reduced === true
  const t = reduced ? 0 : finite(frame.t, 0)
  const activity = frame.activity || 'awake'
  const phase = t * (activity === 'drowsy' ? .36 : .72)
  const elapsed = reduced ? 0 : Math.max(0, finite(frame.elapsed, 0))
  const effect = frame.kind === 'special' || frame.kind === 'ambient'
  const point = (fallback, safe) => touchPoint(frame, fallback, safe)
  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round'

  if (frame.asleep) {
    dream(ctx,frame,phase,elapsed,effect)
  } else if (id === '01') {
    const p = point([552, 574], (x, y) => x > 452 && y > 505 && y < 1080)
    bubble(ctx, 558 + Math.sin(phase) * 6, 571 + Math.cos(phase * .8) * 11, 10, phase, .68)
    bubble(ctx, 531, 538 + Math.sin(phase * .7) * 8, 6, phase, .56)
    bubble(ctx, 633 + Math.sin(phase) * 4, 752 + Math.cos(phase * .8) * 8, 11, phase, .34)
    bubble(ctx, 682, 816 + Math.sin(phase * .7) * 7, 6, phase, .28)
    if (effect) burst(ctx, p[0], p[1], elapsed, '#c9f4f0', 'water')
  } else if (id === '02') {
    for (let i = 0; i < 5; i++) {
      const x = 65 + i * 145 + Math.sin(phase + i) * 8
      const y = ((t * (18 + i * 3) + i * 147) % 780) + 145
      petal(ctx, x, y, 7 + i % 3, phase + i, i % 2 ? '#efbdd8' : '#fff0f3', .40)
    }
    if (effect) { const p = point([520, 120], (x, y) => x < 250 && y < 270); for (let i = 0; i < 9; i++) petal(ctx, p[0] + Math.sin(i * 2.3) * (18 + elapsed * 24), p[1] - elapsed * (18 + i * 3), 7 + i % 3, phase + i, i % 2 ? '#f2c1da' : '#fff0f5', .70) }
  } else if (id === '03') {
    const listen = activity === 'listening'
    const p = point([638, 315], (x, y) => x > 520 || y > 380)
    for (let i = 0; i < (listen ? 3 : 2); i++) {
      const r = 20 + i * 22 + (listen && !reduced ? (phase * 14) % 18 : 0)
      ctx.globalAlpha = .34 - i * .055; ctx.strokeStyle = '#d8d7f5'; ctx.lineWidth = 2
      ctx.beginPath(); ctx.ellipse(642, 303, r, r * .48, -.14, Math.PI * 1.06, Math.PI * 1.92); ctx.stroke()
    }
    ctx.globalAlpha = 1; sparkle(ctx, 676, 285, 8, phase, '#e7d6f5', .5)
    if (effect) { ctx.globalAlpha = .68; for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(p[0], p[1], 12 + i * 15 + (reduced ? 0 : phase * 5) % 12, Math.PI, TAU); ctx.strokeStyle = '#d2d3f3'; ctx.lineWidth = 2; ctx.stroke() } ctx.globalAlpha = 1 }
  } else if (id === '04') {
    const p = point([630, 335], (x, y) => x > 500 || y > 370)
    for (let i = 0; i < 3; i++) wind(ctx, 500 + i * 12, 285 + i * 44, 185, phase + i * .7, i === 1 ? '#f2d7ee' : '#d4eee8', .36)
    if (effect) { const angle = Math.atan2(p[1] - 335, p[0] - 630); ctx.save(); ctx.translate(p[0], p[1]); ctx.rotate(angle); wind(ctx, -10, 0, 125, phase, '#d3f1e8', .56); ctx.restore() }
  } else if (id === '05') {
    sparkle(ctx, 634, 175 + Math.sin(phase) * 8, 12, phase, '#fff0ba', .45)
    sparkle(ctx, 682, 225 + Math.cos(phase * .8) * 6, 7, phase + 1, '#f7d2e2', .38)
    if (effect) { const p = point([620, 290], (x, y) => x < 210 || x > 560 || y > 510); burst(ctx, p[0], p[1], elapsed, '#f4d7a8') }
  } else if (id === '06') {
    const x = 636 + Math.sin(phase * .72) * (reduced ? 0 : 28)
    const y = 345 + Math.cos(phase * .9) * (reduced ? 0 : 22)
    butterfly(ctx, x, y, phase, .82, .66)
    if (effect) { const p = point([590, 430], (px, py) => px > 520 || py > 420); butterfly(ctx, p[0], p[1], phase + (elapsed || 0) * 3, .56, .74 * clamp01(1 - (elapsed || 0) / 2.6)) }
  } else if (id === '07') {
    const y = 275 + Math.sin(phase * .7) * (reduced ? 0 : 18)
    crane(ctx, 650, y, phase, .82, .46)
    if (effect) { const p = point([604, 350], (x, py) => x > 520 || py > 410); crane(ctx, p[0], p[1] - (elapsed || 0) * 15, phase + (elapsed || 0) * 2, .64, .7 * clamp01(1 - (elapsed || 0) / 2.6)) }
  } else if (id === '08') {
    for (let i = 0; i < 7; i++) {
      const x = 75 + (i * 113) % 625
      const y = 185 + ((i * 79 + (t * (reduced ? 0 : 5))) % 620)
      sparkle(ctx, x, y, 5 + i % 4, phase + i * .7, i % 2 ? '#fff1c3' : '#e9d9f4', .22)
    }
    if (effect) { const p = point([130, 500], (x, y) => x < 245 || x > 625); for (let i = 0; i < 4; i++) sparkle(ctx, p[0] + i * 14 - 20, p[1] - i * 17, 7, phase + i, '#fff0c4', .58 * clamp01(1 - (elapsed || 0) / 2.6)) }
  } else {
    dream(ctx,frame,phase,elapsed,effect)
  }
  ctx.restore()
}
