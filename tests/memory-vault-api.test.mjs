// Owner 专属五层记忆与事项管理 HTTP 接口（/api/lianxi/memory-vault）端到端测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../panel/src/index.js'
import { invokeJson, TEST_OWNER } from '../panel/test/mock-http.mjs'

async function setup(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-vault-api-'))
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    embedMode: 'off',
    modelEnabled: false,
    sleepEnabled: false,
    speakEnabled: false,
    backupEnabled: false,
    archiveEnabled: true,
    archiveAfterDays: 30,
  }))
  const routes = new Map()
  const disposers = []
  const ctx = {
    logger: { warn: () => {} },
    effect: (fn) => {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
      return d
    },
    on: () => () => {},
    agents: { list: () => [] },
    webServer: {
      register: (route) => {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
  await apply(ctx, { engineRoot: join(import.meta.dirname, '..', 'engine'), dataRoot })
  t.after(async () => { for (const d of disposers.reverse()) await d() })
  const call = (url, init = {}, ...rest) => {
    const peer = rest.length ? rest[0] : TEST_OWNER
    const path = url.split('?')[0]
    return invokeJson(routes.get(path), new Request('http://127.0.0.1' + url, init), peer)
  }
  const post = (body, extraHeaders = {}, ...rest) => {
    const peer = rest.length ? rest[0] : TEST_OWNER
    return call('/api/lianxi/memory-vault', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...extraHeaders },
      body: JSON.stringify(body),
    }, peer)
  }
  return { call, post, routes, dataRoot }
}

test('权限、来源、方法与格式校验：非 owner 或跨站或非法报文全部拒绝', async t => {
  const { call, post } = await setup(t)
  const member = { principal: { kind: 'member' }, signal: new AbortController().signal }

  for (const badPeer of [undefined, null, {}, member, { ...TEST_OWNER, signal: AbortSignal.abort() }]) {
    assert.equal((await call('/api/lianxi/memory-vault', {}, badPeer)).status, 403)
    assert.equal((await post({ action: 'sweep-archive' }, {}, badPeer)).status, 403)
  }

  for (const headers of [
    { 'sec-fetch-site': 'cross-site' },
    { origin: 'https://other.invalid' },
  ]) {
    assert.equal((await call('/api/lianxi/memory-vault', { headers }, TEST_OWNER)).status, 403)
    assert.equal((await post({ action: 'sweep-archive' }, headers, TEST_OWNER)).status, 403)
  }

  assert.equal((await call('/api/lianxi/memory-vault', { method: 'DELETE' }, TEST_OWNER)).status, 405)
  assert.equal((await call('/api/lianxi/memory-vault', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }, TEST_OWNER)).status, 415)
  assert.equal((await call('/api/lianxi/memory-vault', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'sweep-archive', pad: 'x'.repeat(2100) }) }, TEST_OWNER)).status, 413)
  assert.equal((await call('/api/lianxi/memory-vault?view=bad', {}, TEST_OWNER)).status, 400)
  assert.equal((await call('/api/lianxi/memory-vault?view=tiers&tier=unknown', {}, TEST_OWNER)).status, 400)
  assert.equal((await call('/api/lianxi/memory-vault?view=tiers&limit=0', {}, TEST_OWNER)).status, 400)
  assert.equal((await call('/api/lianxi/memory-vault?view=tiers&limit=99', {}, TEST_OWNER)).status, 400)
  assert.equal((await call('/api/lianxi/memory-vault?view=tiers&q=' + 'a'.repeat(101), {}, TEST_OWNER)).status, 400)
  assert.equal((await call('/api/lianxi/memory-vault?view=affairs&state=bad', {}, TEST_OWNER)).status, 400)

  for (const bad of [
    {},
    { action: 'unknown' },
    { action: 'sweep-archive', extra: 1 },
    { action: 'protect', id: 'm1', value: 'true' },
    { action: 'protect', id: 'm1', value: true, extra: 1 },
    { action: 'withdraw', id: '' },
    { action: 'affair-state', id: 'm1', state: 'stale' },
  ]) {
    assert.equal((await post(bad)).status, 400)
  }
})

test('Owner 端到端管理流程：写入、列出、保护、撤回、事项改状态、状态计数同步且不含正文', async t => {
  const { call, post, routes, dataRoot } = await setup(t)
  assert.ok(routes.has('/api/lianxi/memory-vault'))

  // 通过独立脑测试不合适（会争锁），改用面板已打开的 store 写入一条通过 /api/lianxi/memory-vault 管理的数据
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(dataRoot, 'state.db'))
  t.after(() => db.close())
  const now = Date.now()
  const oldAt = now - 35 * 86400_000
  const insertNode = db.prepare(`INSERT INTO nodes
    (id, layer, content, created_at, updated_at, importance, protected, sensitivity, session, tags, silenced)
    VALUES (?, ?, ?, ?, ?, 0.5, 0, 'internal', ?, ?, 0)`)
  insertNode.run('m-anchor', 'anchor', '我是身份锚点', now, now, null, '["origin:self"]')
  insertNode.run('m-recent', 'contextual', '[priv-1] 今天买了蓝莓蛋糕', now, now, 'priv-1', '["origin:user","record:speech"]')
  insertNode.run('m-old', 'contextual', '[priv-1] 去年夏天去了厦门鼓浪屿', oldAt, oldAt, 'priv-1', '["origin:user","record:speech"]')
  insertNode.run('m-task', 'contextual', '[priv-1] 明天要买去杭州的车票', now - 1000, now - 1000, 'priv-1', '["origin:user","record:speech"]')
  db.prepare("INSERT OR IGNORE INTO memory_affairs(evidence_id, item_id, state, at) VALUES ('m-task', 'm-task', 'open', ?)").run(now - 1000)

  // 1. 列出近期经历（不含 session，且剥离前缀）
  const recent = await call('/api/lianxi/memory-vault?view=tiers&tier=recent&q=蓝莓')
  assert.equal(recent.status, 200)
  assert.equal(recent.body.total, 1)
  assert.equal(recent.body.items[0].content, '今天买了蓝莓蛋糕')
  assert.ok(!('session' in recent.body.items[0]))

  // 2. 保护 / 取消保护 / 锚点不可撤回 / 撤回
  assert.equal((await post({ action: 'withdraw', id: 'm-anchor' })).status, 409)
  assert.equal((await post({ action: 'protect', id: 'm-recent', value: true })).status, 200)
  assert.equal((await post({ action: 'withdraw', id: 'm-recent' })).status, 409)
  assert.equal((await post({ action: 'protect', id: 'm-recent', value: false })).status, 200)
  assert.equal((await post({ action: 'withdraw', id: 'm-recent' })).status, 200)

  // 3. 整理到期档案 -> 列出 -> 恢复到热层 -> 再次查空
  const swept = await post({ action: 'sweep-archive' })
  assert.equal(swept.status, 200)
  assert.equal(swept.body.result.moved, 1)
  const arch = await call('/api/lianxi/memory-vault?view=tiers&tier=archive&q=鼓浪屿')
  assert.equal(arch.status, 200)
  assert.equal(arch.body.total, 1)
  assert.equal(arch.body.items[0].id, 'm-old')
  assert.equal((await post({ action: 'restore-archive', id: 'm-old' })).status, 200)
  assert.equal((await call('/api/lianxi/memory-vault?view=tiers&tier=archive')).body.total, 0)

  // 4. 事项列表与手动改状态
  const affairs = await call('/api/lianxi/memory-vault?view=affairs&state=open')
  assert.equal(affairs.status, 200)
  assert.ok(affairs.body.items.some(i => i.id === 'm-task'))
  const doneRes = await post({ action: 'affair-state', id: 'm-task', state: 'done' })
  assert.equal(doneRes.status, 200)
  assert.equal(doneRes.body.affairs.done, 1)
  assert.equal((await post({ action: 'affair-state', id: 'm-task', state: 'open' })).body.affairs.open, 1)

  // 5. /api/lianxi/status 仍只含计数，不含任何正文或私聊内容
  const status = await call('/api/lianxi/status')
  assert.equal(status.status, 200)
  const statusJson = JSON.stringify(status.body)
  assert.ok(!statusJson.includes('鼓浪屿'))
  assert.ok(!statusJson.includes('蓝莓蛋糕'))
  assert.ok(!statusJson.includes('杭州的车票'))
})

test('近期经历只读 POST 全文搜索先过滤再分页，长列表不会卡在第 10000 条',async t=>{
  const {call,post,dataRoot}=await setup(t)
  const {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(join(dataRoot,'state.db'))
  t.after(()=>db.close())
  db.exec("WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<10012) "+
    "INSERT INTO nodes(id,layer,content,created_at,updated_at,importance,protected,sensitivity,session,tags,silenced) "+
    "SELECT 'sample-'||i,'contextual','[room-a] 短记录'||i,i,i,0.5,0,'internal','room-a','[]',0 FROM series")
  db.prepare("UPDATE nodes SET content=? WHERE id='sample-1'").run('[room-a] '+'合成保留记录'.repeat(50)+'清池鱼影')
  const body={action:'search',view:'tiers',tier:'recent',q:'清池鱼影',limit:6,offset:0}
  const matched=await post(body)
  assert.equal(matched.status,200)
  assert.equal(matched.body.total,1)
  assert.equal(matched.body.items[0].id,'sample-1')
  assert.doesNotMatch(JSON.stringify(matched.body),/清池鱼影|room-a|"content"/)
  assert.equal((await post({...body,q:'room-a'})).body.total,0)
  const deep=await call('/api/lianxi/memory-vault?view=tiers&tier=recent&limit=6&preview=1&offset=10008')
  assert.equal(deep.body.items.length,4)
  assert.equal(deep.body.items.at(-1).id,'sample-1')
  assert.equal((await post({...body,offset:Number.MAX_SAFE_INTEGER})).body.items.length,0)
  for(const patch of [{tier:'archive',offset:10008},{q:'x'.repeat(101)},{limit:500},{offset:1.5},{offset:-1},
    {q:['bad']},{scope:'other'},{view:'detail'},{tier:'invalid'},{content:true}]) {
    assert.equal((await post({...body,...patch})).status,400)
  }
  assert.equal((await post(body,{},null)).status,403)
  assert.equal((await post(body,{'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await post(body,{},{...TEST_OWNER,signal:AbortSignal.abort()})).status,403)
})
