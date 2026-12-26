import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {createBrain} from '../engine/src/core/brain.js'
import {apply} from '../panel/src/index.js'
import {invokeJson,TEST_OWNER} from '../panel/test/mock-http.mjs'

test('技能草案只向同源宿主所有者开放，普通状态与模型工具均无审批权限',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-skill-api-'))
  const engineRoot=fileURLToPath(new URL('../engine/',import.meta.url))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:false,embedMode:'off',sleepEnabled:false,
    backupEnabled:false,speakEnabled:false,selfEvolutionEnabled:true,reviewEnabled:true,auditEnabled:true}))
  const brain=createBrain({dataRoot})
  const windowId='sample-room'
  try {
    for(let i=0;i<3;i++) {
      const r=await brain.receive({windowId,eventId:'question-'+i,payload:'合成私聊问题'+i})
      brain.noteReply('合成私聊正文'.repeat(36),{windowId,eventId:'response-'+i,excludeId:r.memoryId})
      brain.endTurn(windowId)
      await brain.receive({windowId,eventId:'correction-'+i,payload:'你的回答太啰嗦了'})
    }
  } finally {brain.studio.close();brain.store.close()}
  const routes=new Map(),tools=new Set(),effects=[]
  await apply({
    webServer:{register(r){routes.set(r.path,r);return ()=>routes.delete(r.path)}},
    tools:{register(tool){tools.add(tool.name);return ()=>tools.delete(tool.name)}},
    effect(fn){const off=fn();if(off)effects.push(off)},
    on(){return ()=>{}},agents:{list:()=>[]},
  },{engineRoot,dataRoot})
  t.after(async()=>{
    for(const off of effects.reverse())await off()
    rmSync(dataRoot,{recursive:true,force:true})
  })
  assert.ok(![...tools].some(name=>name.includes('skill')))
  const path='/api/lianxi/skill-evolution'
  const route=routes.get(path)
  assert.equal(route?.auth,'required')
  const call=(body,peer=TEST_OWNER,headers={},method=body?'POST':'GET')=>invokeJson(route,new Request('http://127.0.0.1'+path,
    {method,headers:{'content-type':'application/json',...headers},body:body?JSON.stringify(body):undefined}),peer)
  const read=await call()
  assert.equal(read.status,200)
  const [first]=read.body.state.items
  assert.equal(first.evidenceCount,3)
  const command=(action,row)=>({action,id:row.id,revision:row.revision})
  for(const peer of [null,{},{principal:{kind:'member'}},{...TEST_OWNER,signal:AbortSignal.abort()}]){
    assert.equal((await call(null,peer)).status,403)
    assert.equal((await call(command('draft',first),peer,{'x-role':'owner'})).status,403)
  }
  for(const h of [{origin:'https://unrelated.invalid'},{'sec-fetch-site':'cross-site'}]) {
    assert.equal((await call(null,TEST_OWNER,h)).status,403)
    assert.equal((await call(command('draft',first),TEST_OWNER,h)).status,403)
  }
  assert.equal((await call(null,TEST_OWNER,{},'DELETE')).status,405)
  assert.equal((await call({},TEST_OWNER,{'content-type':'text/plain'})).status,415)
  assert.equal((await call({...command('draft',first),text:'写入任意内容'})).status,400)
  const draft=(await call(command('draft',first))).body.state.items[0]
  assert.equal((await call(command('draft',first))).status,409)
  const assessed=(await call(command('evaluate',draft))).body.state.items[0]
  assert.ok(assessed.draftScore>assessed.currentScore)
  assert.equal((await call(command('approve',assessed))).status,400)
  const approval={...command('approve',assessed),confirmed:true}
  assert.equal((await call(approval,{principal:{kind:'member'}})).status,403)
  assert.equal((await call(approval,TEST_OWNER,{'sec-fetch-site':'cross-site'})).status,403)
  const saved=(await call(approval)).body.state.items[0]
  assert.equal(saved.state,'approved')
  assert.equal(existsSync(join(dataRoot,'skills')),false)
  assert.ok(existsSync(join(dataRoot,'skill-drafts',saved.slug,'SKILL.md')))
  const status=await invokeJson(routes.get('/api/lianxi/status'),new Request('http://127.0.0.1/api/lianxi/status'),TEST_OWNER)
  assert.ok(!JSON.stringify(status.body).includes(saved.id))
  assert.doesNotMatch(JSON.stringify([first,draft,assessed,saved]),/合成私聊|sample-room|owner_hash|reply_key|seal|回答太啰嗦/)
  assert.equal((await call({...command('rollback',saved),confirmed:true})).body.state.items[0].state,'rolled_back')
})
