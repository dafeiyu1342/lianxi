import test from 'node:test'
import assert from 'node:assert/strict'
import { FACES, HEIGHT, POSES, WIDTH, hitRegion, makeMesh, poseFrame } from '../src/portrait/rig.js'

const MESH_IDS = ['01', '02', '03', '05', '06', '07', '08', '09']
const IDS = [...MESH_IDS, '10', '11']
const TIMES = [0, 0.23, 0.71, 1.37, 2.64, 4.8, 8.15, 13.2]

function inputFor(id, kind, time, extra = {}) {
  const pose = POSES[id]
  const [cx, cy] = pose.head
  return {
    activity: 'awake', kind, elapsed: time,
    x: cx, y: cy, side: 1,
    ...extra,
  }
}

function statesFor(id, time) {
  const [cx, cy, rx, ry] = POSES[id].head
  return [
    ['natural', inputFor(id, '', time)],
    ['resting', inputFor(id, '', time, { activity: 'rest' })],
    ['drowsy', inputFor(id, '', time, { activity: 'drowsy' })],
    ['listening', inputFor(id, '', time, { activity: 'listening' })],
    ['working', inputFor(id, '', time, { activity: 'working' })],
    ['sleeping', inputFor(id, '', time, { asleep: true })],
    ['pat', inputFor(id, 'pat', time, { x: cx, y: cy })],
    ['poke-left', inputFor(id, 'poke', time, { x: cx - rx * 0.35, y: cy, side: -1 })],
    ['poke-right', inputFor(id, 'poke', time, { x: cx + rx * 0.35, y: cy, side: 1 })],
    ['feed', inputFor(id, 'feed', time, { x: cx, y: cy + ry * 0.1 })],
    ['special', inputFor(id, 'special', time, { x: POSES[id].flower[0], y: POSES[id].flower[1] })],
    ['ambient', inputFor(id, 'ambient', time, { x: POSES[id].point[0], y: POSES[id].point[1] })],
    ['reduced-motion', inputFor(id, '', time, { reduced: true })],
  ]
}

test('all ten portraits have matching gesture calibration, only the original eight use the mesh', () => {
  // 10 and 11 are integer property names in JavaScript, so compare the registered set in ID order.
  assert.deepEqual(Object.keys(POSES).sort(), IDS)
  assert.deepEqual(Object.keys(FACES).sort(), IDS)
  assert.equal(WIDTH, 768)
  assert.equal(HEIGHT, 1152)
  const actions = ['fin', 'blossom', 'echo', 'tea', 'butterfly', 'paper', 'sunbeam', 'dream', 'fin', 'sunbeam']
  for (const [i, id] of IDS.entries()) {
    const pose = POSES[id]
    const face = FACES[id]
    assert.ok(pose && face, `missing pose or face data for ${id}`)
    assert.equal(pose.head.length, 4)
    assert.equal(face.eyes.length, 2)
    assert.equal(pose.special, actions[i], id)
    if (!MESH_IDS.includes(id)) continue
    assert.equal(pose.neck.length, 2)
    assert.equal(pose.torso.length, 4)
    assert.equal(pose.arm.length, 4)
    assert.equal(face.mouth.length, 4)
    assert.ok(pose.tempo > 0)
    const mesh = makeMesh(id)
    assert.equal(mesh.base.length, mesh.xy.length)
    assert.ok(mesh.indices.length > 0)
  }
})

test('hit regions separate hair/ear specials, forehead pats, eyes pokes and ambient space', () => {
  for (const id of IDS) {
    const [cx, cy, rx, ry] = POSES[id].head
    const face = FACES[id]
    assert.equal(hitRegion(id, ...POSES[id].flower), 'special', `${id}: flower`)
    assert.equal(hitRegion(id, ...POSES[id].ear), 'special', `${id}: ear`)
    assert.equal(hitRegion(id, cx, cy), 'pat', `${id}: head center`)
    for (const eye of face.eyes) assert.equal(hitRegion(id, eye[0], eye[1]), 'poke', `${id}: eye`)
    assert.equal(hitRegion(id, cx, cy + ry * 0.65), 'poke', `${id}: lower face`)
    assert.equal(hitRegion(id, -1, -1), 'ambient', `${id}: outside`)
  }
  assert.equal(hitRegion('04', 363, 168), 'ambient')
  assert.equal(hitRegion('missing', 100, 100), 'ambient')
  assert.equal(hitRegion('03', Number.NaN, 100), 'ambient')
})

test('poseFrame keeps identity and facial controls valid across scenes and actions', () => {
  for (const id of MESH_IDS) {
    const mesh = makeMesh(id)
    for (const time of TIMES) {
      for (const [name, state] of statesFor(id, time)) {
        const frame = poseFrame(id, time, state)
        assert.equal(frame.id, id, `${id}/${name}: rig identity changed`)
        assert.equal(frame.pose, POSES[id])
        assert.equal(frame.face, FACES[id])
        assert.equal(frame.eyelids.length, 2)
        assert.ok(frame.eyelids.every((v) => Number.isFinite(v) && v >= 0 && v <= 1), `${id}/${name}: eyelid range`)
        for (const key of ['mx', 'my', 'scale', 'gazeX', 'gazeY', 'smile', 'bite', 'chew', 'eat', 'surprise', 'breath', 'arm', 'ear', 'air']) {
          assert.ok(Number.isFinite(frame[key]), `${id}/${name}: ${key} is not finite`)
        }
        assert.ok(frame.gazeX >= -1 && frame.gazeX <= 1)
        assert.ok(frame.gazeY >= -1 && frame.gazeY <= 1)
        mesh.move(frame)
        assert.equal(mesh.cols, WIDTH / 12 + 1)
        assert.equal(mesh.rows, HEIGHT / 12 + 1)
      }
    }
  }
})

test('sleep closes both eyelids, while reduced motion freezes idle animation', () => {
  for (const id of MESH_IDS) {
    const idleA = poseFrame(id, 0.2, inputFor(id, '', 0.2, { activity: 'rest' }))
    const idleB = poseFrame(id, 2.5, inputFor(id, '', 2.5, { activity: 'rest' }))
    assert.ok(['breath', 'lean', 'skirt', 'arm', 'air', 'ear', 'gazeX', 'gazeY', 'smile', 'flick']
      .some((key) => Math.abs(idleA[key] - idleB[key]) > 1e-4), `${id}: idle animation should move`)

    const sleeping = poseFrame(id, 2.7, inputFor(id, '', 2.7, { asleep: true, activity: 'rest' }))
    assert.deepEqual(sleeping.eyelids, [1, 1], `${id}: asleep eyelids`)
    assert.equal(sleeping.gazeX, 0)
    assert.equal(sleeping.gazeY, 0)

    const slowA = poseFrame(id, 0.25, inputFor(id, '', 0.25, { reduced: true }))
    const slowB = poseFrame(id, 12.75, inputFor(id, '', 12.75, { reduced: true }))
    for (const key of ['t', 's', 'breath', 'lean', 'skirt', 'arm', 'air', 'ear', 'gust', 'gazeX', 'gazeY', 'smile', 'flick']) {
      assert.equal(slowA[key], slowB[key], `${id}: reduced motion changed ${key}`)
    }
  }
})

test('actions have different facial and body responses without changing the portrait', () => {
  for (const id of MESH_IDS) {
    const base = inputFor(id, '', 1.1)
    const neutral = poseFrame(id, 1.1, base)
    const pat = poseFrame(id, 1.1, { ...base, kind: 'pat', elapsed: 0.55 })
    const left = poseFrame(id, 1.1, { ...base, kind: 'poke', elapsed: 0.2, side: -1 })
    const right = poseFrame(id, 1.1, { ...base, kind: 'poke', elapsed: 0.2, side: 1 })
    const feed = poseFrame(id, 1.1, { ...base, kind: 'feed', elapsed: 0.7 })
    const special = poseFrame(id, 1.1, { ...base, kind: 'special', elapsed: 0.55 })
    for (const frame of [neutral, pat, left, right, feed, special]) assert.equal(frame.id, id)
    assert.ok(pat.comfort > 0 && pat.smile > neutral.smile, `${id}: pat should soften expression`)
    assert.ok(left.poke > 0 && right.poke > 0, `${id}: poke reaction missing`)
    assert.notEqual(left.shift, right.shift, `${id}: left/right poke is not distinct`)
    assert.ok(feed.eat > 0 && (feed.bite > 0 || feed.chew > 0), `${id}: feeding has no mouth motion`)
    assert.ok(Math.abs(special.spring) > 0 && special.ripple > 0, `${id}: special touch feedback missing`)
  }
})

test('touch points round-trip through the deformed original-art mesh', () => {
  for (const id of MESH_IDS) {
    const mesh = makeMesh(id)
    const face = FACES[id]
    const [cx, cy] = POSES[id].head
    const points = [[cx, cy], [face.eyes[0][0], face.eyes[0][1]], [face.eyes[1][0], face.eyes[1][1]], face.mouth.slice(0, 2), POSES[id].flower]
    const scenarios = [
      inputFor(id, '', 1.3),
      inputFor(id, 'pat', 1.3, { x: cx, y: cy }),
      inputFor(id, 'poke', 1.3, { x: cx - 18, y: cy, side: -1 }),
      inputFor(id, 'feed', 1.3, { x: cx + 12, y: cy + 8 }),
      inputFor(id, 'special', 1.3, { x: POSES[id].flower[0], y: POSES[id].flower[1] }),
    ]
    for (const state of scenarios) {
      mesh.move(poseFrame(id, 1.3, state))
      for (const [x, y] of points) {
        const screen = mesh.point(x, y)
        const original = mesh.locate(...screen)
        const error = Math.hypot(original[0] - x, original[1] - y)
        assert.ok(error < 1.5, `${id}: projected point ${x},${y} round-trip error ${error.toFixed(3)} px`)
      }
    }
  }
})

test('sampled idle, touch, scene and reduced-motion frames keep mesh triangles oriented and in bounds', () => {
  const triangleCount = 6 * (WIDTH / 12) * (HEIGHT / 12)
  let checkedFrames = 0
  for (const id of MESH_IDS) {
    const mesh = makeMesh(id)
    for (const time of TIMES) {
      for (const [name, state] of statesFor(id, time)) {
        mesh.move(poseFrame(id, time, state))
        const xy = mesh.xy
        for (let i = 0; i < xy.length; i += 2) {
          assert.ok(Number.isFinite(xy[i]) && Number.isFinite(xy[i + 1]), `${id}/${name}: non-finite vertex`)
          assert.ok(xy[i] >= -1e-4 && xy[i] <= WIDTH + 1e-4, `${id}/${name}: x out of bounds ${xy[i]}`)
          assert.ok(xy[i + 1] >= -1e-4 && xy[i + 1] <= HEIGHT + 1e-4, `${id}/${name}: y out of bounds ${xy[i + 1]}`)
        }
        for (let i = 0; i < mesh.indices.length; i += 3) {
          const a = mesh.indices[i] * 2
          const b = mesh.indices[i + 1] * 2
          const c = mesh.indices[i + 2] * 2
          const area = (xy[b] - xy[a]) * (xy[c + 1] - xy[a + 1]) - (xy[b + 1] - xy[a + 1]) * (xy[c] - xy[a])
          assert.ok(area > 0, `${id}/${name}: reversed or collapsed triangle at indices ${i / 3} (area=${area})`)
        }
        checkedFrames++
      }
    }
  }
  assert.equal(checkedFrames, MESH_IDS.length * TIMES.length * 13)
  assert.ok(triangleCount > 10_000)
})
