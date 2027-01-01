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
  const call=(body,peer=TEST_OWNER,headers={},method=body?'POST':'GET',query='')=>invokeJson(route,new Request('http://127.0.0.1'+path+query,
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
  for(const query of ['?page=','?page=0','?page=-1','?page=1.2','?page=1e2','?page=0x10','?page=1&page=2','?page=1&%70age=2',
    '?progressPage=', '?progressPage=0','?progressPage=-1','?progressPage=1.5','?progressPage=1e2',
    '?page=2&progressPage=1&%70rogressPage=2','?progressPage=1&page=2&page=3']) {
    assert.equal((await call(null,TEST_OWNER,{},'GET',query)).status,400)
    assert.equal((await call(command('draft',first),TEST_OWNER,{},'POST',query)).status,400)
  }
  assert.equal((await call(null,null,{},'GET','?page=0')).status,403)
  assert.equal((await call(null,TEST_OWNER,{origin:'https://unrelated.invalid'},'GET','?page=2')).status,403)
  const single={page:1,pages:1,total:1}
  assert.deepEqual((await call(null,TEST_OWNER,{},'GET','?page=2')).body.state.pagination,single)
  const absolute={handler:(req,res,peer)=>route.handler({...req,url:new URL(req.url,'http://localhost').href},res,peer)}
  const query=new Request('http://localhost'+path+'?page=99999999999999999999')
  assert.deepEqual((await invokeJson(absolute,query,TEST_OWNER)).body.state.pagination,single)
  assert.equal((await call({...command('draft',first),page:2})).status,400)
  assert.equal((await call({...command('draft',first),progressPage:2})).status,400)
  assert.equal((await call(null,null,{},'GET','?progressPage=2')).status,403)
  const empty={page:1,pages:1,total:0}
  assert.deepEqual((await call(null,TEST_OWNER,{},'GET','?progressPage=2')).body.state.progressPagination,empty)
  const result=await call(command('draft',first),TEST_OWNER,{},'POST','?page=2&progressPage=2')
  assert.deepEqual(result.body.state.pagination,single)
  assert.deepEqual(result.body.state.progressPagination,empty)
  const draft=result.body.state.items[0]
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

test('DSH 技能目录仅随发布回执刷新，重新挂载和卸载均解除旧监听',async t=>{
  const {EngineHost}=await import('../panel/src/engine.js')
  const listeners=new Set(),effects=[],warnings=[]
  let mount
  t.mock.method(EngineHost.prototype,'start',async function(){
    this.brain={config:{},skillEvolution:{
      watchPublication(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    }}
  })
  const ctx={
    inject(names,attach){if(names.includes('skills'))mount=attach},
    effect(fn){const off=fn();if(off)effects.push(off)},
    logger:{warn:msg=>warnings.push(msg)},
    webServer:{register:()=>()=>{}},
  }
  await apply(ctx,{})
  t.after(async()=>{for(const off of effects.reverse())await off()})
  assert.equal(typeof mount,'function')
  assert.equal(listeners.size,0)
  mount(ctx)
  mount({...ctx,skills:{registerProvider(){throw Error('private-path')}}})
  assert.equal(listeners.size,0)
  assert.doesNotMatch(warnings.join(' '),/private-path/)
  let refresh=0
  function connect(){
    const lifecycle=new AbortController()
    let provider,dispose
    mount({...ctx,effect(fn){dispose=fn()},skills:{
      registerProvider(create){
        provider=create({signal:lifecycle.signal,invalidate(){refresh++}})
        return ()=>lifecycle.abort()
      },
    }})
    assert.equal(listeners.size,1)
    return {provider,dispose}
  }
  const first=connect()
  assert.deepEqual(await first.provider.list(),[])
  assert.equal(await first.provider.get({name:'existing'}),undefined)
  assert.equal(refresh,0)
  const [old]=listeners
  old()
  assert.equal(refresh,1)
  first.dispose()
  assert.equal(listeners.size,0)
  const second=connect()
  old()
  assert.equal(refresh,1)
  for(const publish of listeners)publish()
  assert.equal(refresh,2)
  second.dispose()
  assert.equal(listeners.size,0)
})
