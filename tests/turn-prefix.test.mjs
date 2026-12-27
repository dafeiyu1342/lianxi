import test from 'node:test'
import assert from 'node:assert/strict'
import { requestBrief } from '../integrations/dsh/lianxi-request.mjs'

const question={id:'u1',role:'user',source:{kind:'user'},content:[{type:'text',text:'合成输入'}]}
const reply=id=>({role:'tool',id:'result-'+id,toolCallId:id,source:{kind:'tool',callId:id},content:[{type:'text',text:'done'}]})
const group=(...ids)=>[
  {role:'assistant',id:'step-'+ids[0],content:ids.map(id=>({type:'tool-call',id,name:'fixture',arguments:'{}'}))},
  ...ids.map(reply),
]
const hint='Mood\n先听一听，回应感受。'+'本轮需要的固定说明。'.repeat(30)
function project(signal,messages,{text=hint,turn=1,generation=0,session='a',onOffer}={}) {
  const brief=requestBrief(session,{signal,turn})
  brief.slot.accept(session,text,onOffer)
  return brief.project(messages,generation)
}

test('同一轮连续工具和重试复用完整前缀，参考仍只在派生请求中出现一次',()=>{
  const {signal}=new AbortController()
  let sent=0
  const opts={onOffer:()=>sent++}
  const raw=Object.freeze([question])
  const first=project(signal,raw,opts)
  const secondRaw=Object.freeze([...raw,...group('t1','t2')])
  const second=project(signal,secondRaw,opts)
  const thirdRaw=Object.freeze([...secondRaw,...group('t3')])
  const third=project(signal,thirdRaw,opts)
  assert.deepEqual(second,[...first,...group('t1','t2')])
  assert.deepEqual(third,[...second,...group('t3')])
  assert.equal(third.filter(m=>!m.id).length,1)
  assert.deepEqual(project(signal,thirdRaw,opts),third)
  assert.equal(sent,4)
  assert.equal(JSON.stringify(thirdRaw).includes('先听一听'),false)
  assert.deepEqual(third.filter(m=>m.id),thirdRaw)
})

test('宿主未提供消息编号时，只认同一轮的同一条历史对象',()=>{
  const {signal}=new AbortController()
  const anchor=Object.freeze({role:'user',source:{kind:'user'},content:[{type:'text',text:'普通消息'}]})
  const first=project(signal,[anchor])
  const next=[anchor,...group('tool')]
  assert.deepEqual(project(signal,next),[...first,...group('tool')])
  const replacement=[{...anchor},...group('tool')]
  assert.deepEqual(project(signal,replacement),[...replacement,first.at(-1)])
})

test('变动、插话、换窗、换轮、上下文重建与不完整工具组均按当前输入重新定位',()=>{
  for (const mode of ['changed','extra','window','turn','signal','replace','bad-call','orphan','malformed','history','new-input']) {
    const {signal}=new AbortController()
    const {signal:other}=new AbortController()
    const head=[question]
    const first=project(signal,head)
    let next=[...head,...group('t1')]
    const opts={}
    if (mode==='changed') opts.text='Mood\n已经被哄好了。'
    if (mode==='extra') next.push({...question,id:'other'})
    if (mode==='window') opts.session='b'
    if (mode==='turn') opts.turn=2
    if (mode==='replace') opts.generation=1
    if (mode==='bad-call') next.pop()
    if (mode==='orphan') next.splice(1,1)
    if (mode==='malformed') next[2].toolCallId='other'
    if (mode==='history') next[0]={...question,id:'new-branch'}
    if (mode==='new-input') next.splice(1,0,{role:'developer',id:'note',content:[]})
    const shown=project(mode==='signal'?other:signal,next,opts)
    assert.deepEqual(shown.slice(0,-1),next,mode)
    if(mode==='changed') {
      assert.ok(!JSON.stringify(shown).includes('先听一听'))
      assert.ok(JSON.stringify(shown).includes('已经被哄好了'))
    } else assert.deepEqual(shown.at(-1),first.at(-1))
  }
})

test('短参考或长结果放末尾。长短交替时，只在较短的工具对前保留原位置',()=>{
  const {signal}=new AbortController()
  const head=[question]
  const short={text:'Mood\n先听对方说完。'}
  const small=group('short')
  const large=group('long')
  large[1].content[0].text='长段返回值'.repeat(500)
  const last=project(signal,head,short).at(-1)
  assert.deepEqual(project(signal,[...head,...small],short),[...head,...small,last])
  const active=project(signal,head)
  const afterShort=[...head,...small]
  assert.deepEqual(project(signal,afterShort),[...active,...small])
  const afterLong=[...afterShort,...large]
  const reset=project(signal,afterLong)
  assert.deepEqual(reset,[...afterLong,active.at(-1)])
  const more=group('next')
  assert.deepEqual(project(signal,[...afterLong,...more]),[...reset,...more])
  for (const kind of ['image','reasoning','unknown']) {
    const tool=group('media')
    tool[1].content=[{type:kind,data:'opaque'}]
    const original=project(signal,head)
    assert.deepEqual(project(signal,[...head,...tool]),[...head,...tool,original.at(-1)])
  }
})

test('缺少本次授权、已中止或清空参考，绝不借用前次的正文或位置',()=>{
  for (const mode of ['absent','empty','wrong-window','abort']) {
    const control=new AbortController()
    const {signal}=control
    const messages=[question]
    const first=project(signal,messages)
    const second=[...messages,...group('call')]
    const brief=requestBrief('a',{signal,turn:1})
    if(mode==='wrong-window') brief.slot.accept('b',hint)
    if(mode==='empty') brief.slot.accept('a','')
    if(mode==='abort') {brief.slot.accept('a',hint);control.abort()}
    assert.deepEqual(brief.project(second,0),second,mode)
    if (!signal.aborted) assert.deepEqual(project(signal,second),[...second,first.at(-1)],mode)
  }
})

test('不能只靠最后一条对象相同来判断旧位置仍在调用组之前',()=>{
  const {signal}=new AbortController()
  const original=[question,{...question,id:'later'}]
  const pair=group('a')
  project(signal,original)
  project(signal,[...original,...pair])
  const swapped=[question,group('b','a')[0],reply('b'),pair[1]]
  assert.deepEqual(project(signal,swapped).slice(0,-1),swapped)
})

test('临发撤权或检查异常时剔除当前与旧参考，不回执、不复用位置',()=>{
  const previous={role:'user',source:{kind:'runtime-context',form:'snapshot',sections:[
    {name:'lianxi:cognition',text:'OLD'},{name:'other',text:'KEEP'},
  ]},content:[{type:'text',text:'<system-reminder>\nThe following information describes your current session:\n\nOLD\n\nKEEP\n</system-reminder>'}]}
  for (const action of ['revoke','abort','throw','changed-signal']) {
    const ctrl=new AbortController()
    const {signal}=ctrl
    const first=project(signal,[question])
    const req=requestBrief('a',{signal,turn:1})
    let delivered=0, valid=true
    req.slot.accept('a',hint,()=>delivered++,()=>{
      if (action==='throw') throw Error('fixture')
      if (action==='changed-signal') ctrl.abort()
      return valid
    })
    if (action==='revoke') valid=false
    if (action==='abort') ctrl.abort()
    const messages=[previous,question]
    const next=req.project(messages,0)
    assert.equal(next.length,2,action)
    assert.doesNotMatch(JSON.stringify(next),/OLD|先听一听/)
    assert.match(JSON.stringify(next),/KEEP/)
    assert.match(JSON.stringify(messages),/OLD/)
    valid=true
    assert.deepEqual(req.project(messages,0),next)
    assert.equal(delivered,0)
    if (!signal.aborted) {
      const second=[question,...group('new')]
      assert.deepEqual(project(signal,second),[...second,first.at(-1)])
    }
  }
})

test('冻结的旧混合快照保留同伴和工具位置，无新贡献时也不再携带旧正文',()=>{
  const sections = Object.freeze([
    Object.freeze({name:'lianxi:cognition',text:'OLD'}),
    Object.freeze({name:'other',text:'KEEP'}),
  ])
  const end = Object.freeze({
    role:'user', source:Object.freeze({kind:'runtime-context',form:'snapshot',sections}),
    content:Object.freeze([Object.freeze({type:'text',
      text:'<system-reminder>\nThe following information describes your current session:\n\nOLD\n\nKEEP\n</system-reminder>'})]),
  })
  const {signal} = new AbortController()
  const messages = [question,end]
  const first = project(signal,messages)
  const tools = group('t')
  const again = project(signal,[...messages,...tools])
  assert.deepEqual(again,[...first,...tools])
  assert.equal(again[1],first[1])
  const empty = requestBrief('a',{signal}).project(messages)
  assert.deepEqual(empty,first.slice(0,2))
  assert.doesNotMatch(JSON.stringify(empty),/OLD/)
  assert.match(JSON.stringify(messages),/OLD/)
})
