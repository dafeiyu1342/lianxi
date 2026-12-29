import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {apply} from '../panel/src/index.js'
import {invokeJson,TEST_OWNER} from '../panel/test/mock-http.mjs'

test('辅助模型配置由主人单独提交、强制版本核对，不暴露给普通会话或探测服务',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'aux-config-'))
  const routes=new Map(),effects=[],events=new Map()
  let requests=0
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({embedMode:'off',sleepEnabled:false,
    backupEnabled:false,speakEnabled:false,modelEnabled:true,chatAutoConnect:false}))
  const start=()=>apply({
    webServer:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path)}},
    llm:{listProviders:()=>[{id:'fixture-one'},{id:'fixture-two'}],
      async listModels(){requests++; return []},async *stream(){requests++;throw Error('unexpected')}},
    tools:{register(){return ()=>{}}},on(name,fn){events.set(name,fn);return ()=>{}},agents:{list:()=>[]},
    systemPrompt:{section(){return ()=>{}},context(){return ()=>{}},refreshContext(){}},
    effect(fn){const off=fn();if(off)effects.push(off)},
  },{dataRoot})
  const stop=async()=>{for(const off of effects.splice(0).reverse())await off()}
  t.after(async()=>{await stop();rmSync(dataRoot,{recursive:true,force:true})})
  await start()
  const call=(name,data,peer=TEST_OWNER)=>{
    const path='/api/lianxi/'+name
    return invokeJson(routes.get(path),new Request('http://127.0.0.1'+path,data?{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}:{}),peer)
  }
  const initial=(await call('config')).body
  const patch={auxHostProvider:'fixture-one',auxModel:'small',auxMaxTokens:128,auxJudgeEnabled:true,
    auxSleepEnabled:true,auxJudgeLimit:3,auxSleepLimit:1}
  const rev=initial.configRevision, member={principal:{kind:'member'}}
  const save=(fields,configRevision=rev,peer)=>call('config',{patch:fields,configRevision},peer)
  for (const unsafe of [{auxHostProvider:'https://fake.invalid/path'},{auxModel:'demo?access=data'},{auxModel:'Bearer-short'}]) {
    assert.equal((await save(unsafe)).status,400)
  }
  assert.equal((await save(patch,rev,member)).status,403)
  assert.equal((await call('config',{patch})).status,409)
  for(const invalid of [{auxJudgeEnabled:1},{auxHostProvider:'missing'},{auxModel:''},{auxModel:'https://fixture.invalid'},
    {auxJudgeLimit:0},{auxSleepLimit:1000},{auxMaxTokens:15},{auxMaxTokens:32001},{dailyLimit:20}]) {
    assert.equal((await save({...patch,...invalid})).status,400,JSON.stringify(invalid))
  }
  const accepted=await save(patch)
  assert.equal(accepted.status,200)
  assert.equal(accepted.body.config.auxSleepEnabled,true)
  assert.equal((await save(patch)).status,409)
  const changed=await save({auxHostProvider:'fixture-two',auxJudgeEnabled:true},accepted.body.configRevision)
  assert.equal(changed.body.config.auxSleepEnabled,false)
  assert.equal(changed.body.config.auxJudgeEnabled,true)
  assert.equal(changed.body.config.chatModel,initial.config.chatModel)
  assert.equal((await call('status')).body.status.auxUsage.judge.enabled,true)
  for(const route of ['config','status']) {
    assert.doesNotMatch(JSON.stringify((await call(route,null,member)).body),/aux(?:Model|Usage|Host|Sleep|Judge|Max)|fixture-one|fixture-two/)
  }
  events.get('llm/adapters-updated')()
  assert.equal(requests,0)
  // 同一张旧限额表在重启前后都不能恢复已撤销授权。
  await stop()
  await start()
  const prior=(await call('config')).body
  assert.equal(prior.config.auxJudgeEnabled,true)
  assert.equal((await save({auxJudgeEnabled:false},prior.configRevision)).status,200)
  await stop()
  await start()
  assert.equal((await save({auxJudgeLimit:40,auxJudgeEnabled:true},prior.configRevision)).status,409)
  const current=(await call('config')).body
  assert.notEqual(current.configRevision,prior.configRevision)
  assert.equal(current.config.auxJudgeEnabled,false)
  assert.equal(current.config.auxJudgeLimit,3)
  assert.equal(requests,0)
})
