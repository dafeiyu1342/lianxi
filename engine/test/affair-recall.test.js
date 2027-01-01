import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createMemory } from '../src/memory/memory.js'
import { createLearn } from '../src/memory/learn.js'
import { createCognition } from '../src/cognition.js'
import { hashOf } from '../src/memory/embed.js'

function diary(t,embedder) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const config={timezone:'Asia/Shanghai',privateSessionGroups:[['home','work']],archiveAfterDays:30}
  let at=Date.UTC(2026,2,2,3)
  const now=()=>at
  const memory=createMemory(db,{now,config})
  const learn=createLearn({config,now,memory,embedder})
  const c=createCognition({brain:{config,learn,memory,promptState:()=>({config})},now})
  function add(id,text,session='home') {
    const m=memory.add({id,session,content:'['+session+'] '+text,createdAt:at++,tags:['origin:user','record:speech']})
    memory.affairs.observe(m)
  }
  async function ask(message,{after,ticket,windowId='home'}={}) {
    const request={windowId,message,excludeId:'new-question'}
    if (ticket) c.noteCandidates(windowId,request.excludeId,[],ticket)
    await c.prime(message,request)
    after?.()
    const text=c.renderBrief(request)
    return {text,ids:c.citedIds(windowId)}
  }
  return {ask,add,memory,advance:days=>{at+=days*86400e3}}
}

test('泛指出行只取同窗已有事项。已结、未建项、绑定私聊和普通对话均不占名额',async t=>{
  const d=diary(t)
  d.add('ticket','下周要买去杭州的高铁票')
  d.add('other','下周要买去杭州的高铁票','work')
  d.add('hotel','下周要预订杭州的酒店')
  d.add('closed','杭州的酒店已经预订好了')
  d.add('mention','下周去杭州的车票')
  d.add('pickup','明天要去北站接人')
  for(let i=0;i<9;i++) d.add('memo'+i,'待办：整理分册'+i)
  for(const q of ['那趟出行还有什么没安排？','去杭州的车票还有哪些待办？']) {
    const r=await d.ask(q)
    assert.deepEqual(r.ids,['ticket'])
    assert.match(r.text,/Open.*去杭州的高铁票/)
  }
  d.add('cancel','去杭州的高铁票已经取消了')
  assert.equal((await d.ask('那趟出行还有什么没安排？')).text,'')
  assert.deepEqual((await d.ask('去杭州的票有哪些已取消的事项？')).ids,['ticket'])
})

test('同名异日或不同目的地先澄清。明确两天则各自核对，不能按相似度擅选',async t=>{
  const d=diary(t)
  d.add('fri','周五要买去杭州的高铁票')
  d.add('sat','周六要买去杭州的高铁票')
  d.add('other','周五要买去南京的高铁票')
  for(const message of ['那趟旅行还有哪些待办？','杭州的车票还有什么未办？']){
    const r=await d.ask(message)
    assert.match(r.text,/ask.*(?:date|task)/i)
    assert.doesNotMatch(r.text,/杭州|南京|高铁票|Open/)
    assert.deepEqual(r.ids,[])
  }
  assert.deepEqual((await d.ask('星期六去杭州的车票还有什么没安排？')).ids,['sat'])
  assert.deepEqual((await d.ask('周五和周六去杭州的高铁票分别还有哪些待办？')).ids.sort(),['fri','sat'])
  assert.equal((await d.ask('下周周五去杭州的车票还有哪些待办？')).text,'')
  d.advance(1)
  assert.deepEqual((await d.ask('周五去南京的车票还有哪些待办？')).ids,['other'])
})

test('相对日按发言日和当前时区比较，日期或主题不相同不补近似内容',async t=>{
  const d=diary(t)
  d.add('report','明天要提交绿洲月报')
  d.add('wrong','明天要提交雨林月报')
  d.advance(1)
  assert.deepEqual((await d.ask('今天的绿洲月报还有哪些待办？')).ids,['report'])
  assert.equal((await d.ask('明天的绿洲月报还有哪些待办？')).text,'')
  assert.equal((await d.ask('今天蓝山月报还有哪些待办？')).text,'')
  assert.equal(d.memory.affairs.status('report').state,'open')
})

test('明确指定票种时同日同城也不能用别的票或住宿补位',async t=>{
  const d=diary(t)
  d.add('rail','明天要买去杭州的高铁票')
  d.add('air','明天要买去杭州的机票')
  d.add('room','明天要预订杭州的酒店')
  const ask=type=>d.ask('明天去杭州的'+type+'还有哪些待办？')
  assert.equal(d.memory.affairs.setState('air','done').entry.state,'done')
  assert.deepEqual((await ask('机票')).ids,[])
  assert.deepEqual((await ask('船票')).ids,[])
  assert.deepEqual((await ask('火车票')).ids,['rail'])
  assert.deepEqual((await ask('宾馆')).ids,['room'])
  assert.deepEqual((await ask('车票')).ids,['rail'])
  assert.deepEqual((await ask('出行')).ids.sort(),['rail','room'])
  assert.equal(d.memory.affairs.setState('rail','done').entry.state,'done')
  assert.equal((await ask('票')).text,'')
})

test('预取后撤回、已办、取消不能留在待办引文，普通回忆仍按原绑定共享',async t=>{
  for(const change of ['done','cancelled','withdrawn']) {
    const d=diary(t)
    d.add('task','我明天要买去杭州的车票')
    d.add('another','我明天要买去杭州的车票','work')
    const r=await d.ask('去杭州的车票还有哪些待办？',{after:()=>{
      if(change==='withdrawn') d.memory.silence('task')
      else d.memory.affairs.setState('task',change)
    }})
    assert.equal(r.text,'')
    assert.deepEqual(r.ids,[])
    d.add('view','我喜欢西湖边傍晚的落日。','work')
    assert.ok((await d.ask('我之前说过西湖边的什么景色？')).ids.includes('view'))
  }
})

test('明确问待办才走事项通道。日期、收件人、工具名和数字标识不能靠相似度替换',async t=>{
  const d=diary(t)
  d.add('tool','我现在使用的待办清单软件叫海棠。')
  assert.ok((await d.ask('我上次说的待办清单软件叫什么？')).ids.includes('tool'))
  d.add('mom','我需要给妈妈寄衣服')
  d.add('sister','我需要给妹妹寄衣服')
  assert.deepEqual((await d.ask('寄给妹妹的衣服还剩什么待办？')).ids,['sister'])
  d.add('a','6月12日要交课程报告')
  d.add('b','6月13日要交课程报告')
  assert.deepEqual((await d.ask('六月十三号的课程报告还有什么待办？')).ids,['b'])
  d.add('id1','待办：检查图纸 AB123')
  d.add('id2','待办：检查图纸 AB1234')
  assert.deepEqual((await d.ask('图纸 AB123 还有什么待办？')).ids,['id1'])
  assert.equal((await d.ask('图纸 AB12 还有什么待办？')).text,'')
})

test('相关事项可以复用本轮向量排序，失效、异窗、旧内容指纹和无关对象在取前几条之前过滤',async t=>{
  const ticket={}
  let calls=0
  const eligible=[]
  const d=diary(t,{near:async(q,opts)=>{
    calls++
    assert.equal(opts.reuse,ticket)
    const keep=new Map()
    for (const id of ['other','false','obsolete','old','hotel','ticket']) {
      const row=d.memory.get(id)
      if(opts.eligible(id,id==='old'?'stale':hashOf(row.content))) {
        eligible.push(id)
        keep.set(id,id==='ticket'?.98:.6)
      }
    }
    return keep
  }})
  d.add('ticket','下周要买去杭州的高铁票')
  d.add('hotel','下周要预订杭州的酒店')
  d.add('false','下周要预订南京的酒店')
  d.add('other','下周要买去杭州的高铁票','work')
  d.add('obsolete','下周要预订杭州的机票')
  d.memory.affairs.setState('obsolete','done')
  d.add('old','下周要预订杭州的宾馆')
  const answer=await d.ask('下周去杭州还有什么没安排？',{ticket})
  assert.equal(calls,1)
  assert.deepEqual(eligible,['hotel','ticket'])
  assert.equal(answer.ids[0],'ticket')
  assert.equal(d.memory.affairs.status('obsolete').state,'done')
})
