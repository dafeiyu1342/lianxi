// 私密预览与技能阶段只走同源接口。使用真实客户端和内存夹具，无模型、私聊或外部传输。
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import * as React from '../panel/test/mini-react.mjs'

const script=readFileSync(new URL('../panel/client.js',import.meta.url),'utf8')
const walk=n=>!n || typeof n!=='object'?[]:[n,...n.children.flatMap(walk)]
const text=n=>!n || typeof n!=='object'?String(n??''):n.children.map(text).join(' ')
const noop=()=>{}
const tick=()=>new Promise(resolve=>setImmediate(resolve))

function fixture(t,{allowed=true,review,studio}={}) {
  React.resetInstances()
  t.after(()=>React.unmountAll())
  const requests=[]
  let factory,dict,main,push,tree
  const win={__ModuleLoader__:{load:b=>{factory=b.factory}},location:{origin:'https://host.invalid'},
    localStorage:{getItem:()=>null,setItem:()=>assert.fail('No private cache')}}
  const doc={baseURI:win.location.origin+'/',createElement:()=>({dataset:{}}),head:{appendChild:noop},querySelector:()=>null,
    addEventListener:noop,removeEventListener:noop}
  const config={engineEnabled:true,creativeNotesEnabled:true,reviewEnabled:true,auditEnabled:true,
    selfEvolutionEnabled:true,skillAutoAdoptEnabled:false,skillModelReviewEnabled:true,skillDailyLimit:30}
  class Events {
    addEventListener(kind,fn){if(kind==='message')push=fn}
    close(){}
  }
  async function fetch(url,opts) {
    const body=JSON.parse(opts.body||'{}')
    requests.push({url,body,opts})
    if(url==='/api/lianxi/config')return Response.json({ok:true,config,secret:{configured:false}})
    if(url==='/api/lianxi/skill-evolution')return Response.json({ok:true,state:review})
    if(url==='/api/lianxi/studio')return studio(body,opts)
    return Response.json({ok:false},{status:404})
  }
  new Function('window','document','EventSource','fetch','setTimeout','clearTimeout',script)(win,doc,Events,fetch,fn=>fn,noop)
  const tr=(key,args={})=>(dict.zh[key]??key).replace(/\{(\w+)\}/g,(_,k)=>String(args[k]))
  factory(()=>React).apply({effect:fn=>fn(),locale:{bind:()=>tr,register:(_,d)=>{dict=d}},
    sidebarRightTabs:{register:noop},slots:{inject:(_,fn)=>fn(),register:(options,component)=>{
      if(options.key?.endsWith('#nav-status'))main=component
      return noop
    }}})
  const render=()=>{tree=React.renderToTree(main,{t:tr})}
  const status=studio=>{
    push({data:JSON.stringify({type:'status',status:{studio,clock:{hour:12},emotion:{dims:{}},config,
      memoryTiers:{identity:0,rules:0,knowledge:0,recent:0,archive:0},
      notebook:{count:1,recent:[{title:'PRIVATE_METADATA'}]},paintings:{count:1,legacy:0,drafts:0,recent:[]}}})})
    render()
  }
  const find=(attribute,value)=>walk(tree).find(n=>n.props[attribute]===value)
  const press=async(attribute,value)=>{
    const button=find(attribute,value)
    assert.ok(button,attribute+'='+value)
    assert.ok(!button.props.disabled)
    button.props.onClick()
    render();await tick();render();await tick();render()
  }
  render()
  status(allowed)
  return {find,press,status,render,requests,read:()=>text(tree)}
}

test('从此刻主动打开真实预览，最新署名随笔和本地原图可点开，旧素材不冒充作品',async t=>{
  const note={id:'n2',title:'风来时',kind:'note',source:'lianxi',at:42,preview:'屋檐上的风铃'}
  const painting={id:'p3',title:'晚霞',medium:'service',local:true,source:'lianxi',at:47}
  const f=fixture(t,{studio:body=>{
    const res={
      preview:{note,painting},
      'notes.get':{note:{...note,text:'屋檐上的风铃响了几声。'}},
      'paintings.get':{painting:{...painting,description:'光落在湖面。'}},
    }[body.action]
    return Response.json({ok:true,...res})
  }})
  assert.equal(f.requests.length,0)
  await f.press('data-lianxi-creation-launch',true)
  assert.deepEqual(f.requests.map(r=>r.body),[{action:'preview'}])
  assert.ok(f.requests.every(r=>r.opts.mode==='same-origin'&&r.opts.redirect==='error'&&r.opts.cache==='no-store'))
  assert.match(f.read(),/风来时.*屋檐上的风铃/s)
  assert.doesNotMatch(f.read(),/较早的置顶|旧日手记|旧导入|PRIVATE_METADATA|响了几声|光落在湖面/)
  assert.ok(f.find('src','/api/lianxi/painting?id=p3'))
  await f.press('data-lianxi-creation-item','notes')
  assert.match(f.read(),/响了几声/)
  await f.press('data-lianxi-studio-action','close')
  await f.press('data-lianxi-subtab','vault')
  await f.press('data-lianxi-studio-action','preview')
  await f.press('data-lianxi-creation-item','gallery')
  assert.match(f.read(),/光落在湖面/)
  assert.ok(f.find('data-lianxi-studio-action','expand'))
  assert.equal(f.requests.filter(r=>r.body.action?.endsWith('.get')).length,2)
})

test('未授权不读，离开预览后取消迟到请求，空画册提供下一步',async t=>{
  const slow=Promise.withResolvers()
  let empty=false
  const f=fixture(t,{allowed:false,studio:body=>empty?Response.json(body.action==='preview'
    ? {ok:true,note:null,painting:null} : {ok:true,items:[],count:0,total:0,page:1,pages:1}):slow.promise})
  assert.equal(f.find('data-lianxi-creation-launch',true),undefined)
  assert.equal(f.find('data-lianxi-profile-launch',true),undefined)
  assert.equal(f.requests.length,0)
  f.status(true)
  assert.ok(f.find('data-lianxi-profile-launch',true))
  await f.press('data-lianxi-creation-launch',true)
  assert.equal(f.find('data-lianxi-profile-kind','self'),undefined)
  await f.press('data-lianxi-subtab','brain')
  assert.ok(f.requests.every(req=>req.opts.signal.aborted))
  slow.resolve(Response.json({ok:true,note:{id:'n6',title:'过期',preview:'不应显示',at:7,kind:'note',source:'lianxi'},painting:null}))
  await tick();f.render()
  empty=true
  await f.press('data-lianxi-creation-launch',true)
  assert.doesNotMatch(f.read(),/过期|不应显示|PRIVATE_METADATA/)
  assert.match(f.read(),/私聊.*画/)
  await f.press('data-lianxi-creation-item','notes')
  assert.ok(f.find('data-lianxi-studio-action','compose'))
  f.status(false)
  assert.equal(f.find('data-lianxi-creation-item','notes'),undefined)
})

test('预览请求时权限被撤回，不显示响应里的内容或服务端原始错误',async t=>{
  const f=fixture(t,{studio:()=>Response.json({ok:false,reason:'PRIVATE_ERROR',
    note:{id:'n7',at:12,title:'PRIVATE_NOTE',source:'lianxi',kind:'note',preview:'PRIVATE_BODY'}},{status:403})})
  await f.press('data-lianxi-creation-launch',true)
  assert.doesNotMatch(f.read(),/PRIVATE_NOTE|PRIVATE_BODY|PRIVATE_ERROR/)
  assert.equal(f.find('data-lianxi-creation-item','notes'),undefined)
  assert.equal(f.find('data-lianxi-studio-tab','notes'),undefined)
  assert.equal(f.requests.length,1)
})

test('预览收到旧资料或非署名笔记时不展示，也不再请求整份目录',async t=>{
  const f=fixture(t,{studio:()=>Response.json({ok:true,
    note:{id:'n7',at:12,title:'旧日手记',source:'owner',kind:'note',preview:'不可展示'},
    painting:{id:'p9',title:'旧导入',imported:true,at:14,medium:'local',local:true}})})
  await f.press('data-lianxi-creation-launch',true)
  assert.doesNotMatch(f.read(),/旧日手记|不可展示|旧导入/)
  assert.equal(f.requests.length,1)
})

test('没有候选也能手写或让鲢汐起草，阶段空态说明门槛，浏览不会触发写入',async t=>{
  const f=fixture(t,{review:{enabled:true,items:[],progress:[],quota:{used:0,limit:30,remaining:30},
    authored:{modelReady:true,scopes:[],items:[]}}})
  await f.press('data-view','skills')
  for (const action of ['new','ai']) assert.ok(!f.find('data-lianxi-write',action).props.disabled)
  for (const [stage,hint] of [['candidate',/纠正同类问题三次/],['drafts',/自己写、让鲢汐起草/],['adopt',/通过回测/]]) {
    await f.press('data-lianxi-skill-stage',stage)
    assert.match(f.read(),hint)
  }
  assert.ok(!f.find('data-lianxi-write','adopt'))
  assert.ok(f.requests.every(r=>r.opts.method==='GET'))
})

test('技能按候选、草拟及可采纳分开，失分稿不得进入采纳列表',async t=>{
  const base={category:'one-step',scope:'A1',version:1,evidenceCount:3,revision:1}
  const review={enabled:true,progress:[],quota:{used:3,limit:30,remaining:27},items:[
    {...base,id:'candidate',state:'candidate',method:'只说下一步'},
    {...base,id:'drafted',state:'drafted',method:'尚待回测'},
    {...base,id:'held',state:'evaluated',method:'应当暂缓',blocker:'model',modelReview:{status:'held',reason:'unmet'}},
    {...base,id:'ready',state:'evaluated',method:'合格的方法',canActivate:true,currentScore:1,draftScore:2,
      checks:[{name:'适用',current:false,draft:true},{name:'例外',current:true,draft:true}]},
  ]}
  const f=fixture(t,{review})
  await f.press('data-view','skills')
  assert.match(f.read(),/手写.*升级|升级.*手写/)
  await f.press('data-lianxi-skill-stage','candidate')
  assert.ok(f.find('data-lianxi-skill-action','draft'))
  assert.doesNotMatch(f.read(),/尚待回测|合格的方法/)
  await f.press('data-lianxi-skill-stage','drafts')
  assert.match(f.read(),/尚待回测.*应当暂缓/s)
  assert.ok(f.find('data-lianxi-skill-action','evaluate'))
  assert.equal(f.find('data-lianxi-skill-action','activate'),undefined)
  await f.press('data-lianxi-skill-stage','adopt')
  assert.match(f.read(),/合格的方法/)
  assert.doesNotMatch(f.read(),/应当暂缓/)
  assert.ok(!f.find('data-lianxi-skill-action','activate').props.disabled)
  assert.ok(f.requests.every(req=>req.opts.method!=='POST'))
})

test('技能编辑默认全局，切到使用中和历史时收起审核筛选，不触发模型和发布',async t=>{
  const review={enabled:true,items:[],progress:[],host:{count:2,conflicts:0,target:'user-dsh'},
    quota:{used:9,limit:30,remaining:21},authored:{global:true,modelReady:true,scopes:[],items:[]}}
  const f=fixture(t,{review})
  await f.press('data-view','skills')
  assert.ok(f.find('data-lianxi-skill-stage','candidate'))
  await f.press('data-lianxi-write','new')
  assert.equal(f.find('data-lianxi-write-field','scope').props.value,'global')
  assert.match(f.read(),/DSH 用户技能目录/)
  await f.press('data-lianxi-write','cancel')
  for (const tab of ['active','history','progress']) {
    await f.press('data-lianxi-skill-view',tab)
    assert.equal(f.find('data-lianxi-skill-stage','candidate'),undefined)
  }
  await f.press('data-lianxi-skill-view','pending')
  assert.ok(f.find('data-lianxi-skill-stage','candidate'))
  assert.ok(f.requests.every(r=>r.opts.method==='GET'))
})

test('流程建议只展示通用方法与依据汇总，待选择时不出现越级采纳按钮',async t=>{
  const review={enabled:true,items:[],progress:[],host:{count:1,conflicts:1,target:'user-dsh'},
    quota:{used:1,limit:30,remaining:29},authored:{global:true,modelReady:true,scopes:[],
      items:[{id:'sample',scope:'global',version:0,revision:1,canAdopt:false,suggestion:{
        title:'核对资料',method:'核对时间与来源。',level:'once',windows:1,steps:3,
        confidence:.75,signals:['directive','procedure']}}]}}
  const f=fixture(t,{review})
  await f.press('data-view','skills')
  await f.press('data-lianxi-skill-stage','candidate')
  assert.match(f.read(),/全局文件缺失或被改动/)
  assert.match(f.read(),/明确的长期要求/)
  assert.ok(f.find('data-lianxi-write','prepare'))
  assert.ok(f.find('data-lianxi-write','dismiss'))
  assert.equal(f.find('data-lianxi-write','adopt'),undefined)
  assert.ok(f.requests.every(r=>r.opts.method==='GET'))
})
