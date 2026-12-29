// 只验传输边界和回执。临时库和同步释放的假提供方，不运行检索或外部服务。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createBrain} from '../src/core/brain.js'
import {MEANING} from '../src/memory/embed.js'

function fixture(t) {
  const dataRoot=mkdtempSync(join(tmpdir(),'index-transport-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    modelEnabled:false,embedMode:'cloud',embedModel:'fixture',embedDimensions:64,
    embedApiEndpoint:'https://fixture.invalid/v1',backupEnabled:false,sleepEnabled:false,speakEnabled:false,
  }))
  const requests=[],first=Promise.withResolvers(),resume=Promise.withResolvers()
  const brain=createBrain({dataRoot,embedFetch:async(url,{body})=>{
    assert.equal(new URL(url).hostname,'fixture.invalid')
    const {input}=JSON.parse(body)
    requests.push(input)
    if(requests.length===1){first.resolve();await resume.promise}
    return Response.json({data:input.map((_,index)=>({index,embedding:Array(64).fill(.1)}))})
  }})
  brain.saveSecret('embed','synthetic-credential')
  t.after(()=>{resume.resolve();brain.studio.close();brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  const items=Array.from({length:MEANING.batch+2},(_,i)=>brain.memory.add({
    id:'item-'+i,session:'fixture',content:'合成材料'+i,tags:['origin:user','record:speech'],
  }))
  return {brain,items,requests,first:first.promise,resume:resume.resolve}
}

for(const mode of ['withdraw','rewrite','empty','off','engine','switch','intact']) {
  test('向量建库的待发批次与回执重新核权 '+mode,async t=>{
    const {brain:b,items,requests,first,resume}=fixture(t)
    const writing=b.learn.buildIndex(items)
    await Promise.race([first,writing.then(()=>assert.fail('第一批未启动'))])
    const [a,z]=items.slice(-2)
    if(mode==='withdraw'||mode==='empty')assert.ok(b.memory.vault.withdraw(a.id).ok)
    if(mode==='empty')assert.ok(b.memory.vault.withdraw(z.id).ok)
    if(mode==='rewrite')assert.ok(b.memory.update(a.id,{content:'新版本'}))
    if(mode==='off')b.config.embedMode='off'
    if(mode==='engine')b.config.engineEnabled=false
    if(mode==='switch')b.config.embedApiEndpoint='https://other.invalid/v1'
    // 在途原件撤回不能落盘。检查后续批次的发送，不能只看最终数量。
    assert.ok(b.memory.vault.withdraw(items[0].id).ok)
    resume()
    const saved=await writing
    const expected=mode==='intact'?[a,z]:['withdraw','rewrite'].includes(mode)?[z]:[]
    assert.deepEqual(requests.slice(1),expected.length?[expected.map(row=>row.content)]:[])
    const rows=b.store.prepare('SELECT node_id AS id FROM vectors').all()
    assert.equal(rows.length,saved)
    assert.ok(!rows.some(row=>row.id===items[0].id))
    if(['off','engine','switch'].includes(mode))assert.equal(saved,0)
    else assert.equal(saved,MEANING.batch-1+expected.length)
  })
}
