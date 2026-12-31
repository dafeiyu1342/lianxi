import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../panel/src/index.js'
import { invokeJson,TEST_OWNER as owner } from '../panel/test/mock-http.mjs'

test('档案只给同源所有者，拒绝过期覆盖和附带参数，状态与模型工具不提供正文',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-profile-api-'))
  const engineRoot=fileURLToPath(new URL('../engine/',import.meta.url))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:false,embedMode:'off',
    backupEnabled:false,sleepEnabled:false,speakEnabled:false,museEnabled:false}))
  const routes=new Map(),tools=new Set(),effects=[]
  t.after(async()=>{
    for(const off of effects.reverse())await off()
    rmSync(dataRoot,{recursive:true,force:true})
  })
  await apply({
    webServer:{register(r){routes.set(r.path,r);return ()=>routes.delete(r.path)}},
    tools:{register(tool){tools.add(tool.name);return ()=>tools.delete(tool.name)}},
    effect(fn){const off=fn();if(off)effects.push(off)},
    on(){return ()=>{}},agents:{list:()=>[]},
  },{engineRoot,dataRoot})
  const path='/api/lianxi/profiles'
  const route=routes.get(path)
  assert.equal(route?.auth,'required')
  assert.ok(![...tools].some(name=>name.includes('profile')))
  async function call({query='',body,peer=owner,method=body?'POST':'GET',headers={}}={}) {
    const req=new Request('http://127.0.0.1'+path+query,{method,headers:{'content-type':'application/json',...headers},
      body:body ? JSON.stringify(body) : undefined})
    return invokeJson(route,req,peer)
  }
  const query='?scope=local&kind=user'
  const start=(await call({query})).body
  assert.equal(start.ok,true)
  assert.deepEqual(start.items,[])
  const setupQuery='?scope=local&kind=self'
  const initial=(await call({query:setupQuery})).body
  assert.equal(initial.setup.pending,true)
  const setup={scope:'local',kind:'self',action:'setup',fields:[],version:initial.version}
  const currentStatus=async peer=>(await invokeJson(routes.get('/api/lianxi/status'),
    new Request('https://panel.invalid/api/lianxi/status'),peer)).body
  const initialStatus=await currentStatus(owner)
  assert.equal(initialStatus.status.selfProfileSetup,true)
  assert.equal((await currentStatus({principal:{kind:'member'}})).status.selfProfileSetup,undefined)
  assert.ok(!JSON.stringify(initialStatus).includes(initial.setup.fields[1].value))
  assert.equal((await call({query:'?scope=local&kind=event',peer:{principal:{kind:'member'}}})).status,403)
  assert.equal((await call({body:setup,headers:{'sec-fetch-site':'cross-site'}})).status,403)
  assert.equal((await call({body:setup})).body.setup.pending,false)
  assert.equal((await currentStatus(owner)).status.selfProfileSetup,false)
  assert.equal((await call({body:setup})).status,409)
  const body={action:'add',scope:'local',kind:'user',field:'称呼',value:'合成档案标记',project:null,version:start.version}
  for (const peer of [null,{},{principal:{kind:'member'}},{...owner,signal:AbortSignal.abort()}]) {
    assert.equal((await call({peer,query})).status,403)
    assert.equal((await call({peer,body,headers:{'x-role':'owner'}})).status,403)
  }
  for (const headers of [{origin:'https://cross.invalid'},{'sec-fetch-site':'cross-site'}]) {
    assert.equal((await call({headers})).status,403)
    assert.equal((await call({headers,body})).status,403)
  }
  for (const invalid of ['?kind=user','?scope=local&scope=local&kind=user','?scope=local&kind=other','?scope=a&kind=user','?raw=1']) {
    assert.equal((await call({query:invalid})).status,400)
  }
  assert.equal((await call({method:'DELETE'})).status,405)
  assert.equal((await call({body,query})).status,400)
  assert.equal((await call({body,headers:{'content-type':'text/plain'}})).status,415)
  assert.equal((await call({body:{...body,value:'A'.repeat(5000)}})).status,413)
  assert.equal((await call({body:{...body,owner:true}})).status,400)
  assert.equal((await call({body:{...body,action:'__proto__'}})).status,400)
  const created=await call({body})
  assert.equal(created.status,200)
  assert.equal(created.body.items[0].value,body.value)
  assert.equal((await call({body})).status,409)
  const clash=await call({body:{...body,version:created.body.version,value:'新的合成名'}})
  assert.equal(clash.status,409)
  assert.equal(clash.body.reason,'conflict')
  assert.equal(clash.body.current.value,body.value)
  assert.deepEqual((await call({query})).body,created.body)
  for (const peer of [owner,{principal:{kind:'member'}}]) {
    const url='/api/lianxi/status'
    const status=await invokeJson(routes.get(url),new Request('http://127.0.0.1'+url),peer)
    assert.equal(status.status,200)
    assert.ok(!JSON.stringify(status.body).includes(body.value))
  }
})
