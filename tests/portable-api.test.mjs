import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {cpSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {apply} from '../panel/src/index.js'
import {createBrain} from '../engine/src/index.js'
import {createStudio} from '../engine/src/core/studio.js'
import {createNotebook} from '../engine/src/memory/notebook.js'
import {createPaintings} from '../engine/src/memory/paintings.js'
import {openStore} from '../engine/src/core/store.js'
import {decodeTransfer} from '../panel/src/portable-format.js'
import {invokeRoute,TEST_OWNER as owner} from '../panel/test/mock-http.mjs'

const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const local='/api/lianxi/'
async function fixture(t,observe,install=apply,duplicates=false) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-export-'))
  const effects=[],routes=new Map(),tools=new Set()
  t.after(async()=>{
    for(const off of effects.reverse()) await off()
    rmSync(dataRoot,{recursive:true,force:true})
  })
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({backupEnabled:false,modelEnabled:false,
    speakEnabled:false,sleepEnabled:false,museEnabled:false,embedMode:'off',creativeNotesEnabled:true}))
  const artistKey=Symbol()
  const store=openStore(dataRoot)
  const now=()=>1700000000000
  const notebook=createNotebook({store,artistKey,now})
  const paintings=createPaintings({artistKey,dir:join(dataRoot,'paintings'),now})
  const studio=createStudio({store,artistKey,paintings,notebook})
  try {
    const note={book:'随想',kind:'note',title:'秋天 & 春天',text:'我看见叶子落了。\n我把它夹进书页。'}
    assert.ok(studio.jot(note,randomUUID(),artistKey).ok)
    assert.ok(studio.jot({...note,title:'补充',text:'我的生日只用作测试'},randomUUID(),artistKey).ok)
    assert.ok(studio.jot({...note,title:'未完成画稿',kind:'draft',book:'画稿'},randomUUID(),artistKey).ok)
    assert.ok(studio.jot({...note,title:'异常副本'},randomUUID(),artistKey).ok)
    store.exec("UPDATE notebook_entries SET text='替换原稿' WHERE seq=4")
    assert.ok(notebook.write('隐去无来源的文字').id)
    assert.ok(studio.saveLocal({medium:'local',title:'竹影',description:'青藤原名的画笔说明'},image,artistKey).ok)
    assert.ok(paintings.add({prompt:'未署名素材',b64:image.toString('base64'),imported:true}).persisted)
    if (duplicates) {
      for (const text of ['晨雾','暮雨']) {
        assert.ok(studio.jot({...note,title:'同题',text},randomUUID(),artistKey).ok)
      }
      assert.ok(studio.saveLocal({medium:'local',title:'竹影',description:'另一种构图'},image,artistKey).ok)
      for (const [title,text] of [['山 风  月','夜雨'],['山  风 月','晚霞'],['山 风 月','春雪'],
        ['','青山远水白云微风落叶飞 甲'],['','青山远水白云微风落叶飞 乙']]) {
        assert.ok(studio.jot({...note,title,text},randomUUID(),artistKey).ok)
      }
      // 旧版的自动标题有时会以第 12 个字符的空格结尾。
      store.prepare('UPDATE notebook_entries SET title=? WHERE text=?').run('青山远水白云微风落叶飞 ','青山远水白云微风落叶飞 甲')
    }
  } finally { studio.close();store.close() }
  const brain=createBrain({dataRoot,chatFetch:()=>assert.fail('offline')})
  try {
    await brain.receive({windowId:'web:fixture',payload:'这句话只属于私聊',eventId:randomUUID()})
    const add=(kind,field,value,project=null)=>{
      const {version}=brain.profiles.view('local',kind,owner)
      const result=brain.profiles.act({action:'add',kind,version,scope:'local',field,value,project},owner)
      assert.equal(result.ok,true,result.reason)
    }
    add('user','喜欢','桂花')
    add('user','姓名','青藤原名')
    add('self','颜色','蓝色')
    add('project','目标','种三朵花','花园')
  } finally { brain.studio.close();brain.store.close() }
  await install({
    webServer:{register(r){routes.set(r.path,r);return ()=>routes.delete(r.path)}},
    tools:{register(tool){tools.add(tool.name);return ()=>tools.delete(tool.name)}},
    effect(fn){const off=fn();if(off)effects.push(off)},
    on(){return ()=>{}},agents:{list:()=>[]},
  },{dataRoot,engineRoot:fileURLToPath(new URL('../engine/',import.meta.url))})
  assert.equal(routes.get(local+'portable')?.auth,'required')
  assert.equal([...tools].some(name=>/portable|transfer|export/u.test(name)),false)
  assert.ok(!routes.has(local+'import'))
  observe?.(dataRoot)
  return (body,{route='portable',peer=owner,headers={},method='POST'}={})=>invokeRoute(routes.get(local+route),
    new Request('http://127.0.0.1'+local+route,{method,headers:{'content-type':'application/json',...headers},
      body:body && JSON.stringify(body)}),peer)
}

const list={action:'list'}
const submit=(items,format='transfer')=>({action:'export',format,confirmed:true,keys:items.map(x=>x.key)})

test('同一毫秒同题同大小也能分辨，选择码始终只对应选中作品',async t=>{
  const call=await fixture(t,null,apply,true)
  const {items}=await (await call(list)).json()
  const selected=[]
  for (const label of ['同题','竹影']) {
    const pair=items.filter(x=>x.label.includes(label))
    assert.equal(pair.length,2)
    assert.equal(pair[0].size,pair[1].size)
    assert.notEqual(pair[0].label,pair[1].label)
    assert.notEqual(pair[0].key,pair[1].key)
    for (const item of pair) {
      const result=await call(submit([item]))
      const records=decodeTransfer(Buffer.from(await result.arrayBuffer()))
      assert.equal(records.length,1)
      if (item.type==='note') selected.push(records[0].text)
    }
  }
  assert.deepEqual(selected.sort(),['晨雾','暮雨'])
})

test('清单按浏览器折叠空白后的标题判重，迁移保留手填标题中的原始空格',async t=>{
  const call=await fixture(t,null,apply,true)
  const {items}=await (await call(list)).json()
  const notes=items.filter(item=>item.label.includes('山 ') && item.label.includes('月'))
  assert.equal(notes.length,3)
  assert.equal(new Set(notes.map(item=>item.label.replace(/\s+/gu,' '))).size,3)
  const records=decodeTransfer(Buffer.from(await (await call(submit(notes))).arrayBuffer()))
  assert.deepEqual(records.map(r=>r.title).sort(),['山 风  月','山  风 月','山 风 月'].sort())
})

test('自动标题恰好截到空白时新旧作品都可迁移，原库的旧标题不被改写',async t=>{
  const call=await fixture(t,null,apply,true)
  const title='青山远水白云微风落叶飞'
  const pages=async()=>(await (await call({action:'notes.list'},{route:'studio'})).json()).items.filter(p=>p.title.startsWith(title))
  const before=await pages()
  assert.deepEqual(before.map(p=>p.title).sort(),[title,title+' '])
  const selection=(await (await call(list)).json()).items.filter(item=>item.label.includes(title))
  assert.equal(selection.length,2)
  const records=decodeTransfer(Buffer.from(await (await call(submit(selection))).arrayBuffer()))
  assert.deepEqual(records.map(r=>r.title),[title,title])
  assert.deepEqual(records.map(r=>r.text).sort(),[title+' 甲',title+' 乙'].sort())
  assert.deepEqual(await pages(),before)
})

test('随笔回执与实际保存的空白处理一致，重复请求不增页，画稿仍排除',t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-note-identity-'))
  t.after(()=>rmSync(dataRoot,{recursive:true,force:true}))
  const artistKey=Symbol()
  function open() {
    const store=openStore(dataRoot)
    const notebook=createNotebook({store,artistKey})
    const paintings=createPaintings({dir:join(dataRoot,'paintings'),artistKey})
    const studio=createStudio({store,artistKey,paintings,notebook})
    return {notebook,studio,close(){studio.close();store.close()}}
  }
  const book=open()
  try {
    for (const title of ['秋风','  秋风  ','']) {
      const id=randomUUID()
      const input={book:'随想',kind:'note',title,text:'  落叶。\n'}
      assert.equal(book.studio.jot(input,id,artistKey).ok,true)
      assert.equal(book.studio.jot(input,id,artistKey).ok,true)
      assert.equal(book.studio.jot({...input,text:'不同的正文'},id,artistKey).reason,'conflict')
    }
    assert.equal(book.notebook.count(),3)
    assert.equal(book.studio.originalNotes().length,3)
  } finally { book.close() }
  const reopened=open()
  try {
    assert.deepEqual(reopened.studio.originalNotes().map(row=>row.text),Array(3).fill('落叶。'))
  } finally { reopened.close() }
})

test('宿主指定外部引擎但未附导出依赖时，仅导出不可用，面板仍能访问',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lx-entry-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const src=fileURLToPath(new URL('../panel/',import.meta.url))
  cpSync(join(src,'package.json'),join(dir,'package.json'))
  cpSync(join(src,'src'),join(dir,'src'),{recursive:true})
  const entry=await import(pathToFileURL(join(dir,'src/index.js')))
  const call=await fixture(t,null,entry.apply)
  const res=await call(list)
  assert.equal(res.status,503)
  assert.deepEqual(await res.json(),{ok:false,reason:'unavailable'})
  assert.equal((await call({action:'notes.list'},{route:'studio'})).status,200)
})

test('留念和迁移只开放同源主人 POST，不接受默认全选、重复、额外字段或路径',async t=>{
  const call=await fixture(t)
  for(const options of [{peer:{principal:{kind:'member'}}},{peer:{principal:{kind:'owner'},signal:AbortSignal.abort()}},
    {headers:{'sec-fetch-site':'cross-site'}},{headers:{origin:'https://example.invalid'}}]) {
    assert.equal((await call(list,options)).status,403)
  }
  assert.equal((await call(null,{method:'GET'})).status,405)
  assert.equal((await call(list,{headers:{'content-type':'text/plain'}})).status,415)
  const {items}=await (await call(list)).json()
  const action=submit(items)
  for(const bad of [submit([]),submit([items[0],items[0]]),{...list,path:'somewhere'},
    {...action,confirmed:false},{...action,format:'all'},{...action,originals:true},
    {...action,keys:['*']},{action:'restore'}]) assert.equal((await call(bad)).status,400)
})

test('手填本地档案、原稿和签名画作可独立挑选，选择时不返回正文，不夹带草稿、聊天或密钥',async t=>{
  const call=await fixture(t)
  const inventory=await (await call(list)).json()
  assert.ok(inventory.ok)
  assert.deepEqual(inventory.items.map(x=>x.type).sort(),['note','painting','profile','profile','profile'])
  assert.ok(inventory.excluded>=4)
  for (const item of inventory.items) {
    assert.deepEqual(Object.keys(item).sort(),['key','label','size','type'])
    assert.match(item.key,/^[0-9a-f]{64}$/u)
    assert.ok(item.size>0)
  }
  assert.doesNotMatch(JSON.stringify(inventory),/夹进书页|青藤原名|生日|隐去|未完成画稿|替换原稿|只属于私聊|未署名素材/u)
  const chosen=inventory.items.filter(x=>x.type!=='profile' || x.label.includes('桂花'))
  const payload=await call(submit(chosen))
  assert.equal(payload.status,200)
  const buf=Buffer.from(await payload.arrayBuffer())
  const transfer=decodeTransfer(buf)
  assert.equal(transfer.length,3)
  assert.match(buf.toString(),/夹进书页/u)
  assert.doesNotMatch(buf.toString(),/web:|只属于私聊|生日|标题外|未署名素材|提示词|画笔说明|画稿|颜色|蓝色|花园|青藤原名|姓名|apiKey|secret|requestId|source|scope|proof|audit|config/u)
  assert.equal(transfer.find(x=>x.type==='painting').png,image.toString('base64'))
  const page=await call(submit(chosen,'keepsake'))
  assert.equal(page.status,200)
  assert.match(page.headers.get('content-type'),/^text\/html/u)
  const html=await page.text()
  assert.match(html,/秋天 &amp; 春天/u)
  assert.match(html,/夹进书页/u)
  assert.match(html,/桂花/u)
  assert.match(html,/data:image\/png;base64,/u)
  assert.doesNotMatch(html,/<script|<iframe|https?:\/\/|只属于私聊|生日|画笔说明|未完成画稿|花园|姓名/u)
})

test('预览后修改任一选中条目立即拒绝整包，不能越过重新选择取到新内容',async t=>{
  const call=await fixture(t)
  const {items}=await (await call(list)).json()
  assert.equal((await call({action:'notes.remove',id:'n1',expectedVersion:1},{route:'studio'})).status,200)
  for(const wanted of ['keepsake','transfer']) {
    const stale=await call(submit(items,wanted))
    assert.equal(stale.status,409)
    assert.deepEqual(await stale.json(),{ok:false,reason:'stale'})
  }
  assert.equal((await call(submit(items.filter(x=>x.type==='painting')))).status,200)
})

test('原作文件同长度换字节后不可下载，混合选择也不部分返回',async t=>{
  let root
  const call=await fixture(t,dir=>{root=dir})
  const {items}=await (await call(list)).json()
  assert.ok(items.some(x=>x.type==='painting'))
  const replacement=Buffer.from(image)
  replacement[45]^=1
  writeFileSync(join(root,'paintings','p1.png'),replacement)
  const result=await call(submit(items))
  assert.equal(result.status,409)
  assert.deepEqual(await result.json(),{ok:false,reason:'stale'})
  assert.ok(!(await (await call(list)).json()).items.some(x=>x.type==='painting'))
})

test('导出图片让出事件循环后核对当前身份，撤权后不再交付，串行限制可释放',async t=>{
  const call=await fixture(t)
  const {items}=await (await call(list)).json()
  const peer={principal:{kind:'owner'}}
  const first=call(submit(items),{peer})
  const busy=await call(list)
  assert.equal(busy.status,409)
  assert.deepEqual(await busy.json(),{ok:false,reason:'busy'})
  peer.principal.kind='member'
  const stopped=await first
  assert.equal(stopped.status,403)
  assert.deepEqual(await stopped.json(),{ok:false,reason:'forbidden'})
  assert.equal((await call(list)).status,200)
})
