import test from 'node:test'
import assert from 'node:assert/strict'
import {hasPerceptibleChange,StatusWatcher} from '../panel/src/watch.js'
import {createBus} from '../engine/src/bus/bus.js'

test('感受版本或收件状态已变，直接判定有变化；同版本继续比较配置与其他字段',()=>{
  let reads=0
  const frame=(revision,processing,level=1)=>({
    revision, experience:{processing}, get config(){ reads++; return {level} },
  })
  assert.equal(hasPerceptibleChange(frame(2,false),frame(3,false)),true)
  assert.equal(hasPerceptibleChange(frame(3,false),frame(3,true)),true)
  assert.equal(reads,0)
  assert.equal(hasPerceptibleChange(frame(3,true),frame(3,true,1.0001)),true)
  assert.equal(hasPerceptibleChange(frame(3,true),frame(3,true)),false)
})

test('同一版本下仍推送配置、画稿和档案，并在最后一位订阅者离开时停止读取',()=>{
  const bus=createBus()
  let reads=0, draft=0, enabled=false
  const watcher=new StatusWatcher({read(){reads++;return {revision:1,experience:{processing:false},
    config:{enabled},paintings:{draft}}}})
  watcher.start(bus)
  const reasons=[]
  const off=watcher.subscribe((_,reason)=>reasons.push(reason))
  enabled=true
  watcher.sampleNow('config')
  draft++
  bus.emit('studio:changed')
  watcher.sampleNow('profiles')
  assert.deepEqual(reasons,['config','bus:studio:changed','profiles'])
  off()
  const at=reads
  bus.emit('window:message')
  assert.equal(reads,at)
  watcher.stop()
})

function fixture(t,coalesce) {
  const bus=createBus(), seen=[]
  let revision=0,processing=false,reads=0,drafts=0,modelCatalogRevision=0,configRevision=0
  const watcher=new StatusWatcher({coalesce,read(){reads++;return {revision,experience:{processing},
    paintings:{drafts},configRevision,modelCatalogRevision}}})
  watcher.start(bus)
  const off=watcher.subscribe((s,r)=>seen.push([r,s.revision,s.experience.processing]))
  t.after(()=>watcher.stop())
  const send=(type,payload)=>bus.emit(type,payload)
  const busy=value=>{processing=value;send('experience:processing',{processing})}
  const commit=()=>send('experience:committed',{windowId:'a',revision,source:'human'})
  const message=()=>{revision++;processing=false;send('window:message',{windowId:'a'})}
  function update(reason) {
    if (reason==='bus:studio:changed') {drafts++;send('studio:changed');return}
    if (reason==='models') modelCatalogRevision++
    if (reason==='config') configRevision++
    watcher.sampleNow(reason)
  }
  return {bus,seen,watcher,off,busy,message,commit,update,reads:()=>reads,change:()=>revision++,draw:()=>drafts++}
}

test('面板同一条消息只读开始和完成，两帧内容、原因和顺序与独立订阅相同',async t=>{
  for(const mode of [undefined,true]){
    const f=fixture(t,mode)
    const start=f.reads()
    f.busy(true); f.message(); f.commit(); f.busy(false)
    assert.deepEqual(f.seen,[['bus:experience:processing',0,true],['bus:window:message',1,false]])
    await Promise.resolve()
    assert.equal(f.reads()-start,mode?2:4)
  }
})

test('同步监听者能修改状态时即时逐帧读取，不合并工作室、独立协作消息或缺失结尾',async t=>{
  const f=fixture(t,true)
  const remove=f.bus.on('window:message',f.change)
  f.busy(true); f.message(); f.commit(); f.busy(false)
  assert.deepEqual(f.seen.map(s=>s[1]),[0,1,2])
  remove()
  f.busy(true);f.message()
  await Promise.resolve()
  assert.deepEqual(f.seen.at(-1),['bus:window:message',3,false])
  f.change(); f.bus.emit('studio:changed')
  assert.deepEqual(f.seen.at(-1),['bus:studio:changed',4,false])
  f.change(); f.commit()
  assert.deepEqual(f.seen.at(-1),['bus:experience:committed',5,false])
})

test('挂起时退订、重订和停止不向下一条连接推送旧帧',async t=>{
  const f=fixture(t,true)
  f.busy(true);f.message();f.off()
  const seen=[]
  f.watcher.subscribe(s=>seen.push(s))
  const at=f.reads()
  await Promise.resolve()
  assert.equal(f.reads(),at)
  assert.deepEqual(seen,[])
  f.busy(true);f.message();f.watcher.stop()
  const end=f.reads()
  await Promise.resolve()
  assert.equal(f.reads(),end)
})

test('提交之间插入同版本的画稿、配置或档案更新仍即时逐帧推送',t=>{
  for(const reason of ['bus:studio:changed','config','profiles','models']){
    const f=fixture(t,true)
    f.busy(true);f.message()
    f.update(reason)
    assert.deepEqual(f.seen.map(s=>s[0]),['bus:experience:processing','bus:window:message',reason])
    f.commit();f.busy(false)
    assert.equal(f.reads(),6)
  }
})

test('异窗、版本不符、工作回执及跨微任务不得沿用已推状态',async t=>{
  for(const change of [{windowId:'b'},{revision:2},{source:'work'},null]){
    const f=fixture(t,true)
    f.busy(true); f.message()
    assert.deepEqual(f.seen.at(-1),['bus:window:message',1,false])
    if(!change) await Promise.resolve()
    f.draw()
    f.bus.emit('experience:committed',{source:'human',windowId:'a',revision:1,...change})
    assert.deepEqual(f.seen.at(-1),['bus:experience:committed',1,false])
  }
})
