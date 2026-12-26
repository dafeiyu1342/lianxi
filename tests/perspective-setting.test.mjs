import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../panel/src/index.js'
import { invokeJson, TEST_OWNER } from '../panel/test/mock-http.mjs'

test('换位提示仅允许所有者开关，保存后随工作模式生效，关闭时不输出',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-perspective-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:false,embedMode:'off',speakEnabled:false,sleepEnabled:false}))
  const routes=new Map(),sections=new Map(),effects=[]
  await apply({
    webServer:{register(r){routes.set(r.path,r);return ()=>routes.delete(r.path)}},
    tools:{register(){return ()=>{}}},
    effect(fn){const off=fn();if(off)effects.push(off)},
    systemPrompt:{section(s){sections.set(s.name,s);return ()=>sections.delete(s.name)},context(){return ()=>{}}},
    on(){return ()=>{}},agents:{list:()=>[]},
  },{dataRoot})
  t.after(async()=>{
    for (const off of effects.reverse()) await off()
    rmSync(dataRoot,{recursive:true,force:true})
  })
  const url='/api/lianxi/config'
  const set=(patch,peer=TEST_OWNER)=>invokeJson(routes.get(url),new Request('http://127.0.0.1'+url,
    {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({patch})}),peer)
  const hint=()=>sections.get('lianxi:perspective')?.text()
  assert.ok(!hint())
  const enable={perspectiveHintEnabled:true}
  assert.equal((await set(enable,{principal:{kind:'member'}})).status,403)
  assert.equal((await set({perspectiveHintEnabled:'true'})).status,400)
  assert.equal((await set(enable)).status,200)
  assert.match(hint(),/倾诉/)
  assert.equal((await set({workModeEnabled:true})).status,200)
  assert.match(hint(),/未验证|没验证/)
  assert.equal((await set({perspectiveHintEnabled:false})).status,200)
  assert.ok(!hint())
})
