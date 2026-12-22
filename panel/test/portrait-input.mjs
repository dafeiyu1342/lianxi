// node --test panel/test/portrait-input.mjs
// 走实际的状态页和点击处理器。只替换画面的命中检测和网络，记录真正会提交的互动。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import * as React from './mini-react.mjs'
import { hitRegion } from '../src/portrait/rig.js'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const settle = () => new Promise(resolve => setImmediate(resolve))
const noop = () => {}

function fixture(t, firstHit = 'poke') {
  React.resetInstances()
  t.after(React.resetInstances)
  let factory, Status, push, input, control, hit = firstHit
  const writes = [], effects = []
  const win = {
    __ModuleLoader__: { load: bundle => { factory = bundle.factory } },
    localStorage: { getItem: key => key === 'lianxi.portrait.v1' ? '10' : null },
  }
  const doc = {
    head: { appendChild: noop }, createElement: () => ({ dataset: {} }),
    querySelector: () => null, addEventListener: noop, removeEventListener: noop,
  }
  class Events {
    addEventListener(type, fn) { if (type === 'message') push = fn }
    close() {}
  }
  const fetch = async (url, options) => {
    writes.push([url, options.method, JSON.parse(options.body).kind])
    return { json: async () => ({ ok: true }) }
  }
  new Function('window', 'document', 'EventSource', 'fetch', 'setTimeout', 'clearTimeout', client)(
    win, doc, Events, fetch, noop, noop)
  const ui = factory(name => {
    assert.equal(name, 'react')
    return { ...React, createElement(type, props, ...children) {
      if (type?.name === 'ActorSurface' && props.active) control = props.control
      if (props?.className === 'lx-live-art') input = props
      return React.createElement(type, props, ...children)
    } }
  })
  ui.apply({
    effect: fn => fn(), locale: { bind: () => key => key, register: noop },
    sidebarRightTabs: { register: noop },
    slots: { inject: (_, fn) => fn(), register: (options, component) => {
      if (options.key?.endsWith('#status')) Status = component
      return noop
    } },
  })
  const render = () => React.renderToTree(Status, { t: key => key })
  render()
  push({ data: JSON.stringify({ type: 'status', status: { clock: { hour: 14 }, emotion: { dims: {} } } }) })
  render()
  assert.ok(input && !input.disabled)
  const actor = (id = '10') => ({
    id, look: noop, play: cue => effects.push(cue.kind),
    hit: () => hit && { kind: hit, x: 65, y: 96, side: -1 },
  })
  control.current = actor()
  const send = (name, changes = {}) => input['on' + name]({
    clientX: 65, clientY: 96, button: 0, buttons: name === 'PointerUp' ? 0 : 1,
    pointerType: 'touch', pointerId: 1, isPrimary: true, detail: 1,
    currentTarget: { setPointerCapture: noop }, preventDefault: noop, ...changes,
  })
  return {
    send, render, effects, setHit: kind => { hit = kind }, swap: id => { control.current = actor(id) },
    expectWrites: (...kinds) => assert.deepEqual(writes, kinds.map(kind => ['/api/lianxi/interact', 'POST', kind])),
  }
}

test('10 横幅首帧到达，同一坐标从背景变为脸颊，仍只播放背景反馈', t => {
  // 375px 手机，卡片宽 349，原图 2:3，视频 6:5，上方留 60px。
  const x = 65 / 349 * 768
  const still = hitRegion('10', x, 96 / (349 * 1.5) * 1152)
  const playing = hitRegion('10', (x - 13) / .565, ((96 - 60) / (349 / 1.2) * 1152 - 27) / .96)
  assert.deepEqual([still, playing], ['ambient', 'poke'])
  const s = fixture(t, still)
  s.send('PointerDown')
  s.setHit(playing)
  s.send('PointerUp')
  s.send('Click')
  s.render()
  s.expectWrites()
  assert.deepEqual(s.effects, ['ambient'])
})

for (const [label, position] of [['花冠', [334,44]], ['尾鳍', [596,790]], ['尚未解码', null]]) {
  test(label + '按下时没有真实互动，抬手时不能变成摸头', t => {
    const start = position && hitRegion('10', ...position)
    if (position) assert.equal(start, 'special')
    const s = fixture(t, start)
    s.send('PointerDown')
    s.setHit('pat')
    s.send('PointerUp')
    s.send('Click')
    s.render()
    s.expectWrites()
    assert.deepEqual(s.effects, start ? ['special'] : [])
  })
}

test('轻触保留按下时的戳脸，触屏先 leave 再 click 也只提交一次', async t => {
  const s = fixture(t)
  s.send('PointerDown')
  s.setHit('ambient')
  s.send('PointerMove', { clientX: 69 })
  s.send('PointerUp', { clientX: 69 })
  s.send('PointerLeave')
  s.send('Click')
  await settle()
  s.send('Click')
  s.expectWrites('poke')
})

for (const stage of ['move', 'up', 'click']) {
  test('换景时丢弃旧手势 ' + stage, t => {
    const s = fixture(t, 'pat')
    s.send('PointerDown')
    if (stage === 'click') s.send('PointerUp')
    s.swap('11')
    if (stage === 'move') s.send('PointerMove', { clientX: 100 })
    if (stage !== 'click') s.send('PointerUp')
    s.send('Click')
    s.expectWrites()
  })
}

for (const [what, events] of [
  ['纵向滚动', [['PointerMove', { clientY: 118 }], ['PointerUp']]],
  ['非头顶横滑', [['PointerMove', { clientX: 94 }], ['PointerUp']]],
  ['没有 move 的大幅位移', [['PointerUp', { clientX: 94 }]]],
  ['系统取消', [['PointerCancel'], ['PointerUp']]],
  ['抬手后取消', [['PointerUp'], ['PointerCancel']]],
  ['按住时离开', [['PointerLeave'], ['PointerUp']]],
  ['另一根手指抬起', [['PointerUp', { pointerId: 2 }]]],
  ['多指缩放', [['PointerDown', { pointerId: 2, isPrimary: false }], ['PointerUp']]],
]) {
  test(what + '，随后 click 不能写入互动', t => {
    const s = fixture(t)
    s.send('PointerDown')
    for (const args of events) s.send(...args)
    s.send('Click')
    s.expectWrites()
  })
}

test('头顶横抚在移动时触发，松手及合成 click 不重发，下一次轻触仍可用', async t => {
  const s = fixture(t, 'pat')
  s.send('PointerDown')
  s.send('PointerMove', { clientX: 84, buttons: 0 })
  s.expectWrites('pat')
  await settle()
  s.send('PointerMove', { clientX: 105 })
  s.send('PointerUp', { clientX: 105 })
  s.send('Click')
  s.expectWrites('pat')
  s.setHit('poke')
  s.send('PointerDown')
  s.send('PointerUp')
  s.send('Click')
  s.expectWrites('pat', 'poke')
})

test('鼠标拒绝右键与松键后的移动，捕获不可用也不丢失一次正常点击', t => {
  const s = fixture(t, 'pat')
  const mouse = { pointerType: 'mouse', currentTarget: {
    setPointerCapture() { throw new DOMException('pointer released', 'NotFoundError') },
  } }
  s.send('PointerDown', { ...mouse, button: 2 })
  s.send('PointerUp', mouse)
  s.send('Click', mouse)
  s.send('PointerDown', mouse)
  s.send('PointerMove', { ...mouse, buttons: 0, clientX: 120 })
  s.send('PointerUp', mouse)
  s.send('Click', mouse)
  s.expectWrites()
  s.send('PointerDown', mouse)
  s.send('PointerUp', mouse)
  s.send('Click', mouse)
  s.expectWrites('pat')
})

test('键盘激活无需指针，数字键防重复，4 只播放本地反馈', async t => {
  const s = fixture(t, null)
  s.send('Click', { detail: 0 })
  await settle()
  for (const key of ['1', '2', '3', '4']) {
    s.send('KeyDown', { key })
    await settle()
    s.send('KeyDown', { key, repeat: true })
    s.send('KeyDown', { key, ctrlKey: true })
  }
  s.render()
  s.expectWrites('pat', 'pat', 'poke', 'feed')
  assert.equal(s.effects.at(-1), 'special')
})
