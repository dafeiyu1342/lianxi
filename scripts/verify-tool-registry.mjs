// Tool-only mode of verify-agent-loop.mjs. Real Cordis panel and DSH registries,
// an in-memory engine double, no provider, database, web listener or user files.
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mock } from 'node:test'
import * as panel from '../panel/src/index.js'
import { EngineHost } from '../panel/src/engine.js'

export async function ptcPlugins(loadDsh, dataRoot) {
  const plugins = []
  for (const name of ['fs-local','subprocess-local','sandbox-local','sandbox-policy','working-directory','ptc-runtime-node']) {
    const plugin = await loadDsh('@deepseek-ai/dsh-' + name)
    const options = name === 'sandbox-policy' ? { mode:'read-only', workspaceRoot:dataRoot }
      : name === 'ptc-runtime-node' ? { disableNodeApi:true, timeoutMs:10000 } : undefined
    plugins.push([plugin.default, options])
  }
  return [...plugins, [await loadDsh('@deepseek-ai/dsh-tool-registry-ptc')]]
}

const all = ['lianxi_draw','lianxi_jot','lianxi_search','lianxi_state']
const search = ['lianxi_search']
const plan = {title:'星渡',description:'月光照着小舟',palette:'indigo',paper:'landscape',
  layers:[{brush:'moon',x:70,y:24,size:12},{brush:'boat',x:38,y:72,size:18}]}

export async function verifyTools({ctx,cordis,makeFixture,dataRoot,calls,toolPlans,textOf,mode}) {
  const ptc = mode === 'ptc'
  const effects = [], searches = [], config = {
    engineEnabled:true, selfSenseEnabled:true, creativeNotesEnabled:true, localDrawingEnabled:true,
  }
  const brain = {
    config, view:()=>({config}),
    senseState(id) { effects.push(['lianxi_state',id]); return 'mood=calm' },
    jotIdea(id) { effects.push(['lianxi_jot',id]); return 'saved' },
    drawOwn(id) { effects.push(['lianxi_draw',id]); return 'drawn' },
    claimSearch(id) { effects.push(['lianxi_search',id]); return {ok:true} },
    search(query,{limit}) { searches.push([query,limit]); return {reached:true,results:[]} },
  }
  let save, mounted, dispatches = 0
  await ctx.plugin(class extends cordis.Service {
    constructor(scope) { super(scope,'webServer') }
    register(route) {
      if (route.path === panel.API_BASE+'/config') save = route.handler
      return () => {}
    }
  })
  const start = mock.method(EngineHost.prototype,'start',async function () {
    this.brain = brain
    this.nerveRoute = null
    this.saveConfig = patch => Object.assign(config,patch)
    this.stop = () => { this.brain = null }
  })
  async function change(patch) {
    const req = Readable.from([Buffer.from(JSON.stringify({patch}))])
    req.headers = {'content-type':'application/json'}
    req.method = 'POST'
    let result
    await save(req,{end:bytes=>{result=JSON.parse(bytes.toString())}},{principal:{kind:'owner'}})
    assert.equal(result.ok,true)
  }

  async function trial(handle,expected,name,args,answer,nativeCall = false) {
    const {agent} = handle, offset = calls.length, before = effects.length
    const seq = agent.session.seq
    if (name) {
      const code = 'inspect(await tools.' + name + '(' + JSON.stringify(args) + '))'
      toolPlans.set(agent.id, [ptc && !nativeCall ? {name:'run_code',args:{code,description:'Verify synthetic panel tool call'}} : {name,args}])
    }
    agent.followup({role:'user',source:{kind:'user'},content:[{type:'text',text:'Synthetic tool check'}]})
    await agent.whenIdle()
    toolPlans.delete(agent.id)
    assert.equal(calls.length-offset,name ? 2 : 1)
    const request = calls[offset]
    const names = (request.tools ?? []).map(t=>t.name).sort()
    if (ptc) {
      assert.deepEqual(names,['run_code'])
      // Older declaration snapshots remain in history. Only the latest SDK governs this step.
      // 0.3 used ToolArgsMap. 0.4 lists each tools.<name> signature separately.
      const sdk = textOf(request.messages.findLast(m=>m.role==='system')).split('interface ToolOutputMap')[0]
      const bindings = [...sdk.matchAll(/^(?:tools\.|  )(lianxi_\w+): (.*)$/gmu)]
      assert.deepEqual(bindings.map(match=>match[1]).sort(),expected)
      for (const [,tool,type] of bindings) assert.doesNotMatch(type,/\bunknown\b/u,tool+' lost its parameter types')
      if (expected.includes('lianxi_search')) {
        assert.match(sdk,/query: string/u)
        assert.match(sdk,/limit\?: 1 \| 2 \| 3 \| 4 \| 5/u)
      }
    } else {
      assert.deepEqual(names,expected)
      const params = request.tools?.find(t=>t.name==='lianxi_search')?.parameters
      if (expected.includes('lianxi_search')) {
        assert.deepEqual(params.required,['query'])
        assert.equal(params.properties.query.type,'string')
        assert.equal(params.properties.limit.type,'integer')
        assert.deepEqual(params.properties.limit.enum,[1,2,3,4,5])
      }
    }
    if (!name) return
    const result = textOf(calls.at(-1).messages.findLast(m=>m.role==='tool'))
    if (answer) assert.ok(result.includes(answer),result)
    else assert.match(result,/unknown tool|not a function/i)
    const accepted = answer && answer !== 'Invalid search query'
    assert.deepEqual(effects.slice(before),accepted ? [[name,agent.session.id]] : [])
    if (ptc) {
      const events = agent.session.snapshotEvents(seq).filter(e=>e.type==='tool/ptc-dispatch')
      assert.deepEqual(events.map(e=>e.data.name),answer ? [name] : [])
      if (answer) assert.deepEqual(events[0].data.arguments,args)
      dispatches += events.length
    }
  }

  try {
    const existing = await makeFixture('onebot-group-12345')
    mounted = ctx.plugin(panel,{dataRoot})
    await mounted
    const direct = await makeFixture('onebot-private-111-group-suffix')
    const group = await makeFixture('dsh-onebot-group-54321')
    await trial(direct,all,'lianxi_state',{},'mood=calm')
    if (ptc) await trial(direct,all,'lianxi_state',{},null,true)
    await trial(direct,all,'lianxi_jot',{kind:'note',text:'合成随笔'},'Local note saved.')
    await trial(direct,all,'lianxi_draw',plan,'Local artwork saved.')
    await trial(direct,all,'lianxi_search',{query:'紫藤',limit:1},'No relevant results found.')
    for (const limit of [2,3,4,5]) await trial(group,search,'lianxi_search',{query:'樱花',limit},'No relevant results found.')
    await trial(group,search,'lianxi_search',{query:'樱花'},'No relevant results found.')
    await trial(group,search,'lianxi_search',{limit:1},'Invalid search query')
    for (const limit of [0,1.5,6]) await trial(group,search,'lianxi_search',{query:'樱花',limit},'Invalid search query')
    assert.deepEqual(searches,[['紫藤',1],['樱花',2],['樱花',3],['樱花',4],['樱花',5],['樱花',5]])
    await trial(existing,search,'lianxi_state',{})
    await trial(group,search,'lianxi_jot',{kind:'note',text:'合成随笔'})
    await trial(group,search,'lianxi_draw',plan)
    for (const [setting,name,args] of [
      ['selfSenseEnabled','lianxi_state',{}],
      ['creativeNotesEnabled','lianxi_jot',{kind:'note',text:'合成随笔'}],
      ['localDrawingEnabled','lianxi_draw',plan],
    ]) {
      await change({[setting]:false})
      await trial(direct,all.filter(n=>n!==name),name,args)
      await change({[setting]:true})
    }
    await change({engineEnabled:false})
    await trial(direct,[],'lianxi_state',{})
    await trial(group,[],'lianxi_search',{query:'樱花'})
    await change({engineEnabled:true})
    await trial(direct,all)
    await trial(existing,search)
    await mounted.dispose()
    mounted = null
    await trial(direct,[],'lianxi_state',{})
    const release = ctx.tools.register({
      name:'lianxi_state',host:'independent',description:'Check that scoped restrictions were lifted.',
      parameters:{type:'object',properties:{},additionalProperties:false},
      output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
      async execute(){return 'fixture'},
    })
    try { await trial(existing,['lianxi_state']) } finally { await release() }
    mounted = ctx.plugin(panel,{dataRoot})
    await mounted
    await trial(existing,search)
    await trial(direct,all,'lianxi_state',{},'mood=calm')
    return {privateTools:all,groupTools:search,ptcSubcalls:dispatches,effects:effects.length,searches:searches.length,reloaded:true}
  } finally {
    await mounted?.dispose()
    start.mock.restore()
  }
}
