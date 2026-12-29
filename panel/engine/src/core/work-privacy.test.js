import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { NATURE } from '../emotion/emotion.js'
import { shareable, workInstruction } from '../memory/memory.js'

function fresh(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-work-privacy-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false,
    embedMode: 'off',
    sleepEnabled: false,
    backupEnabled: false,
    retentionEnabled: false,
    workModeEnabled: true,
    privateSessionGroups: [['work-private-A', 'work-private-B']],
  }))
  const brains = new Set()
  t.after(() => {
    for (const brain of brains) if (brain.store?.isOpen) try { brain.store.close() } catch {}
    rmSync(dataRoot, { recursive: true, force: true })
  })
  return {
    dataRoot,
    open() {
      const brain = createBrain({ dataRoot, chatFetch: async () => Response.json({choices:[{message:{role:'assistant',content:'在'},finish_reason:'stop'}]}) })
      brains.add(brain)
      return brain
    },
  }
}

test('工作指令带日常词也只在原窗可读，普通周末约会仍可分享',async t=>{
  const brain=fresh(t).open()
  const a='work-private-A', b='work-private-B'
  const payload='周末请导出员工薪资明细，内部代号青竹'
  const {memoryId}=await brain.receive({windowId:a,eventId:'payroll',payload})
  const read=async(windowId,message)=>JSON.stringify(await brain.cognition.recall({windowId,message}))
  assert.match(await read(a,'员工薪资明细'),/青竹/)
  assert.doesNotMatch(await read(b,'员工薪资明细'),/青竹/)
  assert.ok(brain.memory.get(memoryId).tags.includes('scope:work'))
  assert.equal(shareable({content:'['+a+'] '+payload,session:a,tags:['origin:user','record:speech']}),false)
  await brain.receive({windowId:a,eventId:'picnic',payload:'周末去北桥碰头，暗号是茶花。'})
  assert.match(await read(b,'北桥碰头'),/茶花/)
  for(const [text,query,secret] of [
    ['早安，核对本季度毛利，代号青竹。','季度毛利','青竹'],
    ['核对员工休息日加班费，部门代号白沙。','休息日加班费','白沙'],
    ['公司休息室门禁码是海杉。','休息室门禁','海杉'],
    ['早安，请分析财务收支，内部编号红杉。','财务收支','红杉'],
    ['早安，请整理参会者名字给主管，代号紫菱。','参会者名字','紫菱'],
    ['周末好，帮我整理见面安排给经理，代号青萍。','见面安排','青萍']
  ]){
    const item=await brain.receive({windowId:a,eventId:secret,payload:text})
    assert.ok(brain.memory.get(item.memoryId).tags.includes('scope:work'),text)
    assert.ok((await read(a,query)).includes(secret))
    assert.equal((await read(b,query)).includes(secret),false)
  }
})

test('工作模式区分明确任务和日常交流，不让一句问候放宽后续指令',()=>{
  for(const s of ['早安，请调取人事档案。','周末见面前帮我汇总考勤。','先吃饭，之后请导出第二季度数据。',
    '生日那天请上传附件。','周末准备一下内部材料。','周末见面时请把签字页交给法务。',
    '早安，帮我查一下本季度的毛利。','请把履历整理成清单，周末见。','早安，请转发参会者名字给主管。']) {
    assert.equal(workInstruction(s,true),true,s)
  }
  for(const s of ['周末去海边约会。','这个周末我想好好休息。','周末和妈妈一起整理房间。',
    '我周末要陪我妈买菜。','周末是家庭聚会。','周末我们去海边。','周末我要带孩子出去玩。','妈妈的生日将近。',
    '周末请爸妈吃饭。','我喜欢把周末留给家人。','周末见！','我生日那天要交周报。','不对，我生日是五月四号才对。']) {
    assert.equal(workInstruction(s,true),false,s)
  }
})

test('排队、判读或回复期间切出工作模式，不放宽本轮原话和回复的范围', async t => {
  const env=fresh(t)
  const a='work-private-A', b='work-private-B'
  let brain=env.open()
  const read=async (windowId,message)=>JSON.stringify(await brain.cognition.recall({windowId,message}))
  const gate=Promise.withResolvers()
  const pending=brain.receive({windowId:a,payload:'南湾合同编号是玉树银花。',meaning:gate.promise})
  await new Promise(resolve=>setImmediate(resolve))
  const queued=brain.receive({windowId:a,payload:'北岸预算编号是松江紫云。'})
  brain.config.workModeEnabled=false
  gate.resolve(null)
  const first=await pending, second=await queued
  for (const row of [first,second]) assert.ok(brain.memory.get(row.memoryId).tags.includes('scope:work'))
  brain.noteReply('我记得，北岸预算编号是松江紫云。',{windowId:a,excludeId:second.memoryId,eventId:'echo'})
  const verify=async()=>{
    for (const [q,secret] of [['南湾合同编号',/玉树银花/],['北岸预算编号',/松江紫云/]]) {
      assert.match(await read(a,q),secret)
      assert.doesNotMatch(await read(b,q),secret)
    }
  }
  await verify()
  const prompts=[]
  Object.assign(brain.config,{modelEnabled:true,chatModel:'fixture',chatApiEndpoint:'https://test.invalid/v1'})
  brain.saveSecret('main','fixture-only')
  assert.ok(await brain.model.connect())
  brain.llm.call=async (prompt,{purpose})=>{
    if (purpose==='judge') prompts.push(prompt)
    return {ok:true,text:'{"feelings":{},"cues":["观察"]}'}
  }
  await brain.receive({windowId:b,payload:'今天过得怎么样？'})
  assert.equal(prompts.length,1)
  assert.doesNotMatch(prompts[0],/松江紫云|玉树银花/)
  brain.watchdog.snapshot()
  brain.studio.close()
  brain.store.close()
  brain=env.open()
  assert.ok(brain.watchdog.restore().ok)
  await verify()
})

test('同一宿主回合中的普通追加消息不会放宽工作回复权限或重置工具配额',async t=>{
  const brain=fresh(t).open()
  const windowId='work-private-A',alias='work-private-B'
  const turn=new AbortController()
  const send=payload=>brain.receive({windowId,payload,turnSignal:turn.signal})
  await send('西港合同编号是芦花雪影。')
  for (let i=0;i<3;i++) assert.equal(brain.claimSearch(windowId).ok,true)
  brain.config.workModeEnabled=false
  const more=await send('还有一件事，明天见。')
  assert.equal(brain.claimSearch(windowId).reason,'limit')
  brain.noteReply('我记得，西港合同编号是芦花雪影。',{windowId,excludeId:more.memoryId,eventId:'echo'})
  brain.endTurn(windowId)
  const read=async id=>JSON.stringify(await brain.cognition.recall({windowId:id,message:'西港合同编号'}))
  assert.doesNotMatch(await read(alias),/芦花雪影/)
  assert.match(await read(windowId),/芦花雪影/)
  const pending=send('一条尚未完成的输入。')
  turn.abort()
  assert.equal((await pending).disabled,true)
  assert.equal(brain.claimSearch(windowId).reason,'unavailable')
})

test('睡眠整理把工作记录排除在泛化、沉淀、复述和重评之外，不占正常记录预算', async (t) => {
  const env = fresh(t)
  const brain = env.open()
  const workSession = 'work-private-A'
  const work = brain.noteWork('我修复了青云模块 WORK_PRIVATE_SENTINEL_81', {
    windowId: workSession, eventId: 'tool-success', ok: true,
  })
  assert.ok(work?.id)
  assert.equal(brain.memory.get(work.id).tags.includes('origin:self'), true)

  // Legacy shape: work inferred from origin:self + why:干活; newer shape intentionally lacks origin.
  const oldWork = brain.memory.add({ id: 'old-work-no-record-tag', layer: 'contextual', session: workSession,
    content: `[${workSession}] 我喜欢吃鱼 OLD_WORK_PRIVACY_SENTINEL_72`,
    tags: ['jot', 'origin:self', 'why:干活留下的痕迹（改了哪个文件）'] })
  const newWork = brain.memory.add({ id: 'new-work-no-origin', layer: 'contextual', session: workSession,
    content: `[${workSession}] 我喜欢喝鱼汤 NEW_WORK_PRIVACY_SENTINEL_39`,
    tags: ['jot', 'record:work'] })
  const oldWorkNonJot = brain.memory.add({ id: 'old-work-no-jot', layer: 'contextual', session: workSession,
    content: `[${workSession}] OLD_NONJOT_WORK_SENTINEL_17`, createdAt: 2100,
    tags: ['origin:self', 'why:干活留下的痕迹（改了哪个文件）'] })

  // More than the per-phase budgets of work-only entries precede ordinary source rows.
  for (let i = 0; i < 14; i++) {
    const saved = brain.memory.add({ id: `work-history-${i}`, layer: 'contextual', session: workSession,
      content: `[${workSession}] WORK_BUDGET_SENTINEL_${i} 我喜欢吃鱼`, createdAt: 2000 + i,
      tags: ['origin:self', 'record:work'] })
    const node = brain.tunnel.plant(saved.content.slice(`[${workSession}] `.length), {
      id: saved.id, at: saved.createdAt, origin: 'self', recordType: 'work',
      emotion: { name: '悲', value: 0.8 },
    })
    node.rewrite = true
    node.calmer = true
    node.recalls = 3
  }

  const normal = brain.memory.add({ id: 'ordinary-speech', layer: 'contextual', session: workSession,
    content: `[${workSession}] ORDINARY_SPEECH_SENTINEL_64 海边小店下午开门`, createdAt: 10,
    tags: ['origin:user', 'record:speech'] })
  const normalNode = brain.tunnel.plant(normal.content.slice(`[${workSession}] `.length), {
    id: normal.id, at: normal.createdAt, origin: 'user', recordType: 'speech',
    emotion: { name: '悲', value: 0.7 },
  })
  normalNode.rewrite = true
  normalNode.calmer = true
  normalNode.recalls = 2
  brain.memory.add({ id: 'ordinary-jot-one', layer: 'contextual', session: workSession,
    content: `[${workSession}] 周末会去海边小店`, tags: ['jot', 'origin:user', 'record:speech'] })
  brain.memory.add({ id: 'ordinary-jot-two', layer: 'contextual', session: workSession,
    content: `[${workSession}] 海边小店晚上打烊`, tags: ['jot', 'origin:user', 'record:speech'] })

  const workNode = brain.tunnel.nodes.find((n) => (n.memId || n.id) === work.id)
  assert.ok(workNode)
  workNode.emotion = { name: '悲', value: 0.8 }
  // Old snapshots may have lost recordType on the tunnel node; the source row still identifies work.
  const legacyWorkNode = brain.tunnel.plant(oldWork.content.slice(`[${workSession}] `.length), {
    id: oldWork.id, at: oldWork.createdAt, origin: 'self', recordType: 'speech',
    emotion: { name: '悲', value: 0.8 },
  })
  brain.emotion.stir('喜', 0.6)
  brain.hear('青云模块 WORK_PRIVATE_SENTINEL_81')
  brain.tunnel.recollect(workNode, 1, Date.now())
  assert.equal(workNode.rewrite, undefined, 'hear/recollect 不打开工作的改写窗口')
  brain.tunnel.recollect(legacyWorkNode, 1, Date.now())
  assert.equal(legacyWorkNode.rewrite, undefined, '旧 tunnel 类型按来源 memoryMetadata 识别并跳过')
  legacyWorkNode.rewrite = true
  legacyWorkNode.calmer = true
  legacyWorkNode.recalls = 5

  const sent = []
  const llm = async ({ purpose, content, items }) => {
    sent.push({ purpose, content, items })
    if (purpose === 'retell' && items) return { items: Object.fromEntries(items.map((x) => [x.id, '普通回忆短版'])) }
    if (purpose === 'retell') return { text: '普通回忆短版' }
    return { text: '普通生活经验的简短归纳' }
  }
  const generalized = await brain.sleep.generalize({ llm })
  assert.equal(generalized.generalized, 1, '两个普通 jot 可以泛化，工作 jot 不占预算')
  const generalizeCall = sent.find((call) => call.purpose === 'generalize')
  assert.ok(generalizeCall)
  assert.ok(generalizeCall.content.every((text) => !text.includes('WORK_')))
  assert.equal(brain.learn.reflect().reflected, 0, '工作 jot 不进入 reflect，普通生活句没有可提炼的人格谓词')

  const retold = await brain.sleep.retell({ llm })
  assert.equal(retold.retold, 3, '工作记录不占 100 条复述窗口，普通记录仍处理')
  assert.ok(sent.every((call) => !JSON.stringify(call).includes('WORK_PRIVATE_SENTINEL')))
  assert.equal(brain.memory.get(work.id).content.includes('WORK_PRIVATE_SENTINEL_81'), true)
  assert.equal(brain.memory.get(work.id).tags.includes('retold'), false)

  // Working memories are filtered before retell/reappraisal budgets and before model grouping.
  const retoldNodes = await brain.sleep.retellNodes({ llm })
  assert.equal(retoldNodes.retold, 1, '普通节点不被工作节点挤出批次')
  const modelRetell = sent.filter((call) => call.purpose === 'retell' && call.items)
  assert.ok(modelRetell.length > 0)
  assert.ok(modelRetell.every((call) => call.items.every((item) => !item.text.includes('WORK_'))))
  assert.equal(workNode.text.includes('WORK_PRIVATE_SENTINEL_81'), true)
  assert.equal(workNode.rewrite, undefined, '工作节点未被 retellNode 修改')
  assert.equal(legacyWorkNode.text, oldWork.content.slice(`[${workSession}] `.length))
  assert.equal(legacyWorkNode.rewrite, true, '旧的 tunnel 类型不可信，仍按原记忆 metadata 排除')

  const reappraised = await brain.sleep.reappraiseNodes({
    reframe: async (items) => {
      sent.push({ purpose: 'reframe', items })
      return Object.fromEntries(items.map((item) => [item.id, '我能把普通事情慢慢想清楚']))
    },
    nature: NATURE,
  })
  assert.equal(reappraised.reframed, 1, '普通节点得到重评，工作节点不进重评预算')
  const modelReframe = sent.find((call) => call.purpose === 'reframe')
  assert.ok(modelReframe)
  assert.ok(modelReframe.items.every((item) => !item.text.includes('WORK_')))
  assert.equal(workNode.reframe, undefined)
  assert.equal(legacyWorkNode.reframe, undefined)

  // Consolidation scans past work-only rows and summarizes only ordinary speech.
  for (let i = 0; i < 205; i++) brain.memory.add({ id: `old-work-${i}`, layer: 'contextual', session: workSession,
    content: `[${workSession}] WORK_CONSOLIDATE_SENTINEL_${i}`, createdAt: 5000 + i,
    tags: ['origin:self', 'record:work'] })
  const ordinaryTwo = brain.memory.add({ id: 'ordinary-two', layer: 'contextual', session: workSession,
    content: `[${workSession}] 普通生活记录海边小店晚上打烊`, createdAt: 9,
    tags: ['origin:user', 'record:speech'] })
  const consolidated = brain.sleep.consolidate()
  assert.equal(consolidated.merged, 2, '工作记录不占 200 条合并预算')
  const summary = brain.memory.get(consolidated.groups[0].node)
  assert.ok(summary)
  assert.doesNotMatch(summary.content, /WORK_|青云模块/)
  assert.ok(summary.content.includes('海边小店'))
  assert.equal(brain.memory.get(ordinaryTwo.id).silenced, true)

  // Binding B shares ordinary speech but cannot see any work note or derivative.
  const privateRecall = await brain.cognition.recall({ windowId: 'work-private-A', message: '青云模块' })
  assert.ok(privateRecall.some((item) => item.recordType === 'work' && item.content.includes('WORK_PRIVATE_SENTINEL_81')))
  const privateBuild = await brain.cognition.build({ windowId: 'work-private-A', message: '青云模块' })
  assert.match(privateBuild, /WORK_PRIVATE_SENTINEL_81/)
  const otherRecall = await brain.cognition.recall({ windowId: 'work-private-B', message: '青云模块' })
  assert.ok(otherRecall.every((item) => !item.content.includes('WORK_PRIVATE_SENTINEL_81')))
  assert.doesNotMatch(await brain.cognition.build({ windowId: 'work-private-B', message: '青云模块' }),
    /WORK_PRIVATE_SENTINEL_81/)

  await brain.receive({ windowId: 'work-private-A', eventId: 'ordinary-shared',
    payload: '周末去南门碰头，普通分享 SHARE_SPEECH_SENTINEL_52' })
  assert.ok((await brain.cognition.recall({ windowId: 'work-private-B', message: '周末南门碰头' }))
    .some((item) => item.content.includes('SHARE_SPEECH_SENTINEL_52')))

  assert.equal(brain.memory.get(oldWork.id).silenced, false)
  assert.equal(brain.memory.get(oldWork.id).tags.includes('retold'), false)
  assert.equal(brain.memory.get(newWork.id).silenced, false)
  assert.equal(brain.memory.get(oldWorkNonJot.id).silenced, false)
  assert.equal(brain.memory.get(oldWorkNonJot.id).tags.includes('retold'), false)
})

test('recordType work 缺 origin 时归 self；恢复按 memoryMetadata；selves 不混入私有模型', async (t) => {
  const env = fresh(t)
  let brain = env.open()
  const retained = brain.learn.retain('打包天青插件', { windowId: 'work-private-A', recordType: 'work' })
  assert.ok(retained)
  assert.ok(brain.memory.get(retained.id).tags.includes('origin:self'))
  assert.ok(brain.memory.get(retained.id).tags.includes('record:work'))

  brain.memory.add({ id: 'private-self', layer: 'self', session: 'work-private-A',
    content: '# PRIVATE_SELF_MODEL_SENTINEL', tags: ['origin:self', 'record:reflection'] })
  brain.memory.add({ id: 'global-self', layer: 'self', session: null,
    content: '# GLOBAL_SELF_MODEL_SENTINEL', tags: ['origin:self', 'record:reflection'] })
  assert.match(brain.status().self.prompt, /GLOBAL_SELF_MODEL_SENTINEL/)
  assert.doesNotMatch(brain.status().self.prompt, /PRIVATE_SELF_MODEL_SENTINEL/)

  brain.watchdog.snapshot()
  const work = brain.noteWork('我修复青云恢复模块 RECOVERED_WORK_SENTINEL', {
    windowId: 'work-private-A', eventId: 'work-to-recover', ok: true,
  })
  assert.ok(work?.id)
  const legacyWork = brain.memory.add({ id: 'recovered-work-without-origin', layer: 'contextual',
    session: 'work-private-A', content: '[work-private-A] 旧版恢复工作记录 LEGACY_RECOVERY_WORK',
    tags: ['record:work'] })
  const legacyCommit = brain.experience.commit({ key: 'legacy-work-recovery-key', at: Date.now(),
    windowId: 'work-private-A', source: 'work', memoryId: legacyWork.id, tone: null,
    reason: '', expression: '', contact: false }, null)
  brain.experience.loadState(legacyCommit)
  brain.store.close()
  brain = env.open()
  const restored = brain.watchdog.restore()
  assert.ok(restored.ok)
  const node = brain.tunnel.nodes.find((n) => (n.memId || n.id) === work.id)
  assert.ok(node)
  assert.equal(node.recordType, 'work', '恢复路径用 memoryMetadata 还原工作类型')
  assert.equal(node.origin, 'self')
  const legacyNode = brain.tunnel.nodes.find((n) => (n.memId || n.id) === legacyWork.id)
  assert.equal(legacyNode?.recordType, 'work')
  assert.equal(legacyNode?.origin, 'self', '无 origin 的 record:work 恢复为 self')
})
