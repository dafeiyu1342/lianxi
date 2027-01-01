import test from 'node:test'
import assert from 'node:assert/strict'
import threads from 'node:worker_threads'
import {EventEmitter} from 'node:events'
import {syncBuiltinESMExports} from 'node:module'
import {createArtist} from '../src/artist/paint.js'

// 只替换工作线程和时间。验证等待期间没有再次落笔、伪造画作或忽略取消。
function draw(t) {
  t.mock.timers.enable({apis:['setTimeout']})
  const original=threads.Worker
  let worker,stops=0,saves=0,valid=true
  threads.Worker=class extends EventEmitter {
    constructor(){super();worker=this}
    async terminate(){stops++}
  }
  syncBuiltinESMExports()
  t.after(()=>{threads.Worker=original;syncBuiltinESMExports()})
  const studio={hasRoom:()=>true,saveLocal(_,bytes){
    saves++
    assert.deepEqual([...bytes],[1,2,3])
    return {ok:true,id:'p1',persisted:true}
  }}
  const artist=createArtist({studio,now:Date.now,config:{engineEnabled:true,localDrawingEnabled:true}})
  const ctrl=new AbortController()
  const promise=artist.paint({title:'月色',description:'水上月亮',palette:'jade',paper:'square',
    layers:[{brush:'moon',x:54,y:21,size:7}]},()=>valid,ctrl.signal)
  const progress=()=>worker.emit('message','progress')
  const finish=()=>worker.emit('message',Uint8Array.of(1,2,3))
  return {promise,progress,finish,abort:()=>ctrl.abort(),revoke:()=>{valid=false},
    check(saved){assert.equal(artist.busy,false);assert.equal(saves,saved);assert.equal(stops,1)}}
}

test('慢画笔报告进展可以跨过首个十五秒，完成前不入册',async t=>{
  const d=draw(t)
  for(let n=0;n<3;n++){t.mock.timers.tick(10000);d.progress()}
  d.finish()
  assert.equal(await d.promise,'drawn')
  d.check(1)
})

for(const mode of ['stall','deadline','abort','revoke']) {
  test('慢画笔停止且拒收迟到结果 '+mode,async t=>{
    const d=draw(t)
    if(mode==='stall') t.mock.timers.tick(15000)
    else if(mode==='deadline') {
      for(let n=0;n<6;n++){t.mock.timers.tick(10000);d.progress()}
    } else {
      d.progress()
      if(mode==='abort') d.abort()
      else d.revoke()
    }
    d.finish()
    assert.equal(await d.promise,['abort','revoke'].includes(mode)?'unavailable':'failed')
    d.check(0)
  })
}
