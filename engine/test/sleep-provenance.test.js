// 睡眠整理只使用临时库和合成材料，模型回调均由测试传入。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openStore } from '../src/core/store.js'
import { createBrain } from '../src/core/brain.js'
import { createAudit } from '../src/governance/audit.js'
import { createMemory, memoryMetadata, shareable } from '../src/memory/memory.js'
import { createTunnel } from '../src/memory/tunnel.js'
import { createSleep } from '../src/loop/sleep.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sleep-origins-'))
  const db = openStore(root)
  t.after(() => { db.close(); rmSync(root, { recursive:true, force:true }) })
  const memory = createMemory(db)
  const audit = createAudit(db, 'synthetic-test')
  const pending = new Set()
  const sleep = createSleep({ memory, audit, holds:id => pending.has(id), config:{ writeGate:'enforce' } })
  const original = (id, content, patch = {}) => memory.add({
    id, session:'garden', content, createdAt:100, tags:['origin:user', 'record:speech'], ...patch,
  })
  function jot(id, text, patch = {}) {
    original(id, '[garden] ' + text, patch)
    return original(id + '-jot', text, { tags:['origin:user','jot','record:speech','source-id:' + id] })
  }
  return { db, memory, audit, sleep, pending, original, jot }
}

const references = m => m.tags.filter(t => t.startsWith('derived-from:')).map(t => t.slice(13)).sort()

test('复述另存且仅写一次，保留原文、原说话人和原时间，复述不能跨窗或冒充发言', async t => {
  const { sleep, memory, audit, jot } = fixture(t)
  const text = '周末一起看荷花，记得带上蓝色水壶。'
  jot('flower', text)
  const sent = []
  const llm = async ({ content }) => { sent.push(content); return { text:'周末赏荷' } }
  const { byModel } = await sleep.retell({ llm })
  assert.equal(byModel, 1)
  assert.equal((await sleep.retell({ llm })).retold, 0)
  assert.deepEqual(sent, [text])
  const before = memory.get('flower')
  assert.equal(before.content, '[garden] ' + text)
  assert.ok(before.tags.includes('retell-checked:v4'))
  assert.equal(memory.get('flower-jot').content, text)
  assert.equal(memoryMetadata(before).speaker, 'user')
  assert.equal(memoryMetadata(before).at, 100)
  const products = memory.list({layer:'knowledge'})
  assert.equal(products.length, 1)
  const [row] = products
  assert.equal(row.content, '周末赏荷')
  assert.equal(row.session, 'garden')
  assert.deepEqual(references(row), ['flower'])
  const meta = memoryMetadata(row)
  assert.equal(meta.recordType, 'retelling')
  assert.equal(meta.origin, 'self')
  assert.equal(meta.speaker, null)
  assert.equal(meta.at, null)
  assert.equal(shareable(row), false)
  assert.equal(audit.verify().ok, true)
})

test('会话前缀不计算进长度，空白、过长和错误响应不能写成知识', async t => {
  const { sleep, memory, original } = fixture(t)
  for (const [index, answer] of ['', '比内容长', '红花', null, 42, new Error('unavailable')].entries()) {
    const row = original('short-' + index, '[garden] 红花')
    const result = await sleep.retell({ llm:async () => {
      if (answer instanceof Error) throw answer
      return answer
    } })
    assert.equal(result.byModel, 0)
    assert.equal(memory.get(row.id).content, '[garden] 红花')
  }
  assert.equal(memory.count({layer:'knowledge'}), 0)
})

test('归纳只用本会话有效摘记，同时追溯摘记与原件；无归属材料不能发给模型', async t => {
  const { memory, sleep, original, jot, pending } = fixture(t)
  jot('first','我喜欢吃鱼')
  jot('second','午饭有鱼汤')
  jot('withdrawn','鱼汤已撤回')
  memory.silence('withdrawn')
  jot('other','鱼汤来自另一窗口',{session:'another'})
  jot('held','鱼汤待联系')
  pending.add('held')
  jot('erased','鱼汤已改口',{tags:['origin:user','record:speech','superseded']})
  jot('work','鱼汤工作记录',{tags:['origin:user','record:speech','scope:work']})
  jot('disproved','鱼汤已证伪',{layer:'rejected'})
  original('missing','鱼汤旧摘记',{tags:['jot','origin:user','source-id:absent']})
  for (const value of ['我喜欢鱼汤', '鱼汤很好喝']) {
    original('unknown-' + value, value, {session:null,tags:['jot','origin:user']})
  }
  const requests = []
  const llm = async ({ content }) => { requests.push(content); return '喜欢鱼类' }
  await sleep.generalize({ llm })
  await sleep.generalize({ llm })
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].sort(), ['我喜欢吃鱼','午饭有鱼汤'].sort())
  const rows = memory.list({layer:'knowledge',sessions:['garden']})
  assert.equal(rows.length, 1)
  const [row] = rows
  assert.deepEqual(references(row), ['first','first-jot','second','second-jot'])
  assert.equal(memoryMetadata(row).recordType, 'generalization')
  assert.equal(memoryMetadata(row).speaker, null)
  assert.equal(shareable(row), false)
})

test('同一源在并发整理时最多生成一份复述，模型等待期间的新撤回或改口阻断提交', async t => {
  const { db, sleep, memory, original, jot } = fixture(t)
  original('one','花园里有一株紫色风信子')
  // Node 22 尚无 db.isTransaction，用可否开启独立事务验证模型等待不在写事务内。
  const llm = async () => { db.exec('BEGIN; ROLLBACK'); return '紫风信子' }
  const replies = await Promise.all([sleep.retell({llm}), sleep.retell({llm})])
  assert.equal(replies.reduce((n,x)=>n+x.byModel,0), 1)
  original('more','改日前往另一个花园散步')
  const race = await sleep.retell({llm:async () => {
    memory.update('more',{tags:['origin:user','record:speech','superseded']})
    return '花园散步'
  }})
  assert.equal(race.retold,0)
  jot('book','偏爱读历史书籍')
  jot('fiction','偏爱读侦探小说')
  const result = await sleep.generalize({llm:async () => {
    memory.silence('fiction')
    return '偏爱读书'
  }})
  assert.equal(result.generalized,0)
  assert.ok(!memory.get('book-jot').tags.includes('generalized'))
  assert.equal(memory.count({layer:'knowledge'}),1)
})

test('沉淀保留独立原文，只输出有界主题，区分会话、来源与待办', t => {
  const { sleep, memory, original, pending } = fixture(t)
  const lines = ['我喜欢吃鱼，约好周六去东湖。','我喜欢的花是晚香玉。','城南的茶铺周日不开门。','青色的长椅在槐树下面。']
  lines.forEach((s,n)=>original('line-'+n, '[garden] ' + s + '门前的小石头'.repeat(120)))
  original('other','我喜欢吃鱼，周六去西湖。',{session:'other'})
  original('reply','我想这次可以去看雪。',{tags:['origin:self','record:speech']})
  original('reserved','这是一条留给以后处理的消息。')
  pending.add('reserved')
  original('private','这是一条敏感经历。',{sensitivity:'private'})
  original('protected','这是一条受保护的原件。',{protectedFlag:true})
  original('derived','这是旧版衍生物。',{tags:['origin:user','record:summary']})
  original('broken','不应重复衍生。',{tags:['origin:user','record:speech','derived-from:unknown']})
  const result=sleep.consolidate()
  assert.equal(result.merged,6)
  assert.equal(sleep.consolidate().merged,0)
  const products=memory.list({layer:'knowledge',sessions:['garden']})
  assert.equal(products.length,2)
  const summary=products.find(m=>memoryMetadata(m).origin==='user')
  assert.equal(memoryMetadata(summary).recordType,'summary')
  assert.equal(memoryMetadata(summary).at,null)
  assert.deepEqual(references(summary),['line-0','line-1','line-2','line-3'])
  assert.ok(summary.content.length<=180)
  assert.match(summary.content,/东湖/)
  assert.match(summary.content,/晚香玉/)
  assert.doesNotMatch(summary.content,/西湖|去看雪|garden|敏感|受保护|[。；]/)
  for (const [i,line] of lines.entries()) {
    const m=memory.get('line-'+i)
    assert.equal(m.silenced,true)
    assert.ok(m.content.startsWith('[garden] '+line))
    assert.ok(m.tags.includes('consolidated'))
  }
  for (const id of ['reserved','private','protected','derived','broken']) assert.equal(memory.get(id).silenced,false)
})

test('来源标注或审计写入失败会回退整批，不会留下未标注产物或提前消化原件', async t => {
  const { sleep, memory, original, audit } = fixture(t)
  original('rain','街角的花店每周四下午关门。')
  const update = memory.update
  memory.update=(id,patch)=>{if (id==='rain' && patch.tags?.includes('consolidated')) throw Error('simulated incomplete write');return update(id,patch)}
  assert.throws(()=>sleep.consolidate(),/simulated/)
  assert.equal(memory.count({layer:'knowledge'}),0)
  assert.equal(memory.get('rain').silenced,false)
  assert.equal(audit.verify().count,0)
  memory.update=update
  audit.record=()=>{throw Error('simulated missing audit')}
  await assert.rejects(sleep.retell({llm:async ()=>'周四关门'}),/simulated/)
  assert.equal(memory.count({layer:'knowledge'}),0)
  assert.ok(!memory.get('rain').tags.includes('retold'))
})

test('明确没有共同规律时不发布拒答、不消费证据，也不把它当作故障反复请求', async t => {
  const { memory, sleep, jot, pending } = fixture(t)
  jot('peach', '后院桃花比去年晚开了两周。')
  jot('chair', '后院的椅子修好了。')
  const ids=['peach','chair','peach-jot','chair-jot']
  const original=ids.map(id=>memory.get(id))
  for (const answer of ['两条内容彼此无关，无法提炼出共同常识。', {text:'没有共同规律。'}, {text:'无法从中归纳出稳定的规律。'},
    {text:'不同情境下的偶发记录未必有共同规律，应各自据实对待，不宜强行概括。'},
    {text:'两条记录为彼此无关的偶发片段，不存在可泛化的共同规律。'},
    {text:'两条素材均属独立偶发信息，并无共同规律，不足以总结为恒定常识。'}]) {
    let calls=0
    const result=await sleep.generalize({pending,llm:async()=>{ calls++; return answer },plant:()=>assert.fail('拒答不建节点')})
    assert.equal(result.generalized,0)
    assert.equal(calls,1)
    assert.equal(pending.size,0)
    assert.deepEqual(ids.map(id=>memory.get(id)),original)
    assert.equal(memory.list({layer:'knowledge'}).length,0)
  }
  const result=await sleep.generalize({llm:async()=>({text:'后院的花期和椅子的修缮没有固定的先后顺序。'})})
  assert.equal(result.generalized,1)
})

test('没有原件链接的旧摘记拒答后不重复花额度，内容、同组证据或原窗变化独立判断', async t => {
  const { memory, sleep, pending } = fixture(t)
  const add=(content,session='garden')=>memory.add({layer:'contextual',session,content,tags:['jot','origin:user']})
  const a=add('后院的桃花开了')
  add('后院的椅子修好了')
  let calls=0
  const run=()=>sleep.generalize({pending,llm:async()=>{calls++;return {text:'无法提炼共同常识，故省略。'}}})
  assert.equal((await run()).generalized,0)
  assert.equal((await run()).generalized,0)
  assert.equal(calls,1)
  assert.equal((await sleep.generalize()).generalized,0)
  memory.update(a.id,{content:'后院的梨花开了'})
  await run()
  assert.equal(calls,2)
  add('后院的桃树还很小')
  await run()
  assert.equal(calls,3)
  add('后院的梨花开了','second')
  add('后院的椅子修好了','second')
  await run()
  await run()
  assert.equal(calls,4)
  assert.equal(pending.size,0)
  assert.equal(memory.list({layer:'knowledge'}).length,0)
  assert.equal(memory.get(a.id).silenced,false)
})

test('重评不能替原件决定明早的行动，同批有依据的看法仍可缓和情绪', async t => {
  const { memory, audit, original } = fixture(t)
  const tunnel=createTunnel({now:()=>1000})
  const sleep=createSleep({memory,audit,tunnel,now:()=>1000})
  const add=(id,text)=>{
    original(id,text)
    const node=tunnel.plant(text,{id,origin:'user',emotion:{name:'忧',value:.8}})
    node.calmer=true
    return node
  }
  const first=add('a','我答应陪朋友去看画展，但还没有买票。')
  const second=add('b','我明早打算去买票，担心来不及。')
  const third=add('c','我今天很累，有点着急。')
  let calls=0,skills=0
  const pending=new Set()
  const result=await sleep.reappraiseNodes({nature:{忧:{v:-1}},pending,onSkill(){skills++},reframe:async()=>{
    calls++
    return {a:'我确实还没买票，今晚躺着着急也办不成，明早醒来先去买。',b:'我明早去买票，现在不必着急。',c:'我今晚可以慢慢平静下来。'}
  }})
  assert.equal(first.reframe,undefined)
  assert.equal(first.emotion.value,.8)
  assert.equal(first.calmer,true)
  assert.ok(second.reframe && third.reframe)
  assert.equal(result.reframed,2)
  assert.equal(skills,2)
  assert.equal(calls,1)
  assert.equal(pending.size,0)
})

test('正常沉淀后原件仍可核对，主动撤回连同摘记、复述、归纳和摘要一起失效', async t => {
  const { memory, sleep, jot } = fixture(t)
  jot('peach', '后院桃花比去年晚开了两周')
  jot('pear', '后院梨花上周刚开')
  const generalized = await sleep.generalize()
  assert.equal(generalized.generalized, 1)
  for (const id of ['peach-jot', 'pear-jot']) assert.equal(memory.silence(id, 'reflected'), true)
  await sleep.retell({ llm: async () => '后院开花' })
  const summary = sleep.consolidate()
  assert.equal(summary.merged, 2)
  const products = memory.list({ layer:'knowledge' }).filter(row => references(row).includes('peach'))
  assert.deepEqual(products.map(r => memoryMetadata(r).recordType).sort(), ['generalization','retelling','summary'])
  assert.ok(products.every(row => memory.validParents(row)))
  assert.equal(memory.getForReply('peach',['garden']).content, '[garden] 后院桃花比去年晚开了两周')
  assert.equal(memory.getForReply('peach',['other']), null)
  assert.equal(memory.silence('peach'), true)
  for (const id of ['peach','peach-jot',...products.map(r => r.id)]) {
    assert.equal(memory.getForReply(id,['garden']), null)
  }
  assert.ok(products.every(row => !memory.validParents(row)))
  assert.equal(memory.getForReply('pear',['garden']).content, '[garden] 后院梨花上周刚开')
  assert.ok(memory.archiveDue().moved > 0)
  assert.equal(memory.archiveMatches('garden', '查档案 桃花').length, 0)
})

test('冷档原件和衍生物不参与再次整理，明确回查只展示对应的原话', async t => {
  const { memory, sleep, original } = fixture(t)
  const text = '晚香玉种在紫藤架旁边，我想等它开花。'
  original('flower', '[garden] ' + text)
  await sleep.retell({ llm:async () => '晚香玉在庭院' })
  assert.equal(sleep.consolidate().merged, 1)
  const derived = memory.list({layer:'knowledge'})
  assert.equal(derived.length, 2)
  assert.equal(memory.archiveDue().moved, 3)
  for (const id of ['flower', ...derived.map(r=>r.id)]) {
    const stub = memory.get(id)
    assert.equal(stub.archived, true)
    assert.equal(stub.content, '')
    assert.equal(memory.getForReply(id,['garden']), null)
  }
  assert.equal(memory.list().length, 0)
  let calls = 0
  const llm = async () => { calls++; return '不该出现' }
  await sleep.retell({llm})
  await sleep.generalize({llm})
  assert.equal(sleep.consolidate().merged, 0)
  assert.equal(calls,0)
  assert.deepEqual(memory.archiveMatches('garden', '查档案 晚香玉').map(r=>r.id), ['flower'])
  assert.equal(memory.archiveMatches('another', '查档案 晚香玉').length, 0)
  assert.equal(memory.archiveMatches('garden', '晚香玉在哪里').length, 0)
})

test('原话的重复摘记不能当作两次证据；无有效主题的记录不挤占小结名额', async t => {
  const { memory, sleep, original, jot } = fixture(t)
  jot('lily','池塘里开满了睡莲')
  original('lily-second','池塘里开满了睡莲',{tags:['origin:user','record:speech','jot','source-id:lily']})
  assert.equal((await sleep.generalize()).generalized,0)
  for (let i=0;i<201;i++) original('symbols-' + i, '！！？', {createdAt:200+i})
  const r = sleep.consolidate()
  assert.equal(r.merged, 1)
  assert.deepEqual(references(memory.get(r.groups[0].node)), ['lily'])
  assert.match(memory.get(r.groups[0].node).content, /睡莲/)
  assert.equal(memory.get('symbols-0').silenced, false)
})

test('删除、旧版复述和明确证伪都不能再变成可流通的新知识', async t => {
  const { db, memory, sleep, original } = fixture(t)
  original('legacy', '旧版改写后的摘要', {tags:['origin:user','record:speech','retold']})
  original('false', '曾确认是误会的细节', {layer:'rejected'})
  original('false-flag', '后来已经被证伪', {verificationState:'rejected'})
  original('lost', '散步经过河上新修的石板桥')
  const sent = []
  const r = await sleep.retell({ llm:async ({content}) => {
    sent.push(content)
    db.prepare('DELETE FROM nodes WHERE id = ?').run('lost')
    return '石板桥'
  } })
  assert.deepEqual(sent, ['散步经过河上新修的石板桥'])
  assert.equal(r.retold, 0)
  assert.equal(memory.get('lost'),null)
  assert.ok(!memory.get('legacy').tags.includes('retell-checked:v4'))
  assert.equal(sleep.consolidate().merged, 0)
  assert.equal(memory.count({layer:'knowledge'}), 0)
})

test('模型返回前重新核对隧道原件，整批撤回时复述与重评都不能回写', async t => {
  const { memory, audit, original } = fixture(t)
  const now = () => 100_000
  const tunnel = createTunnel({ now })
  const sleep = createSleep({ memory, audit, tunnel, now })
  const text = '山谷里的缆车再次停在高处，我有点害怕，等了很久才下来。'
  original('cabin',text)
  const n = tunnel.plant(text, { id:'cabin', emotion:{name:'恐',value:.9} })
  n.rewrite = true
  n.calmer = true
  n.recalls = 4
  let calls = 0
  const retelling = await sleep.retellNodes({ llm:async () => {
    calls++
    memory.silence('cabin')
    return {cabin:'撤回后的复述'}
  } })
  assert.equal(calls,1)
  assert.equal(retelling.byModel, 0)
  assert.equal(n.text, text)
  original('other',text)
  const other = tunnel.plant(text,{id:'other',emotion:{name:'恐',value:.9}})
  other.calmer = true
  const reappraised = await sleep.reappraiseNodes({ nature:{恐:{v:-1}}, reframe:async () => {
    calls++
    memory.archiveDue()
    return {other:'归档后的新看法'}
  } })
  assert.equal(calls,2)
  assert.equal(reappraised.reframed, 0)
  assert.equal(other.reframe, undefined)
})

test('同轮两窗的摘要中途失败不留半组，重试只关联原窗', async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'sleep-groups-'))
  const brain=createBrain({dataRoot})
  t.after(()=>{brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  Object.assign(brain.config,{embedMode:'off',modelEnabled:false,writeGate:'warn'})
  const {memory,audit}=brain
  const rows=[['one','上午去植物园浇花'],['two','傍晚想带水杯登山']].map(([session,text])=>
    memory.add({layer:'contextual',session,content:'['+session+'] '+text,tags:['origin:user','record:speech']}).id)
  const silence=memory.silence
  let writes=0
  memory.silence=(id,reason)=>{
    if (reason==='consolidated' && ++writes===2) throw Error('第二组失败')
    return silence(id,reason)
  }
  await assert.rejects(brain.sleepCycle(),/第二组失败/)
  assert.equal(memory.count({layer:'knowledge'}),0)
  assert.ok(rows.every(id=>!memory.get(id).silenced))
  assert.ok(audit.verify().ok)
  memory.silence=silence
  await brain.sleepCycle()
  const products=memory.list({layer:'knowledge'})
  assert.equal(products.length,2)
  for (const id of rows) {
    const source=memory.get(id)
    assert.ok(source.silenced)
    const summary=products.find(p=>p.session===source.session)
    assert.deepEqual(summary.tags.filter(tag=>tag.startsWith('derived-from:')),['derived-from:'+id])
  }
  assert.ok(audit.verify().ok)
})
