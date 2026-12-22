// 模型主动调用。工具没有查询参数，也不能选择会话或读历史。
export function registerSelfState(ctx,brain) {
  if (!ctx?.tools?.register || typeof brain?.senseState !== 'function') return null
  return ctx.tools.register({
    name:'lianxi_state', host:'independent',
    description:'Read your current feelings and energy only when asked. Ignore old readings.',
    parameters:{type:'object',properties:{},additionalProperties:false},
    output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
    isConcurrencySafe:()=>true,
    async execute(args,exec) {
      const sid = exec?.agent?.session?.id
      if (!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).length ||
          !sid || typeof sid!=='string' || exec?.signal?.aborted || brain.config?.engineEnabled === false ||
          brain.config?.selfSenseEnabled !== true) return 'Unavailable'
      try {
        const state=brain.senseState(sid)
        return typeof state==='string' && state.length>0 && state.length<=100 ? state : 'Unavailable'
      } catch { return 'Unavailable' }
    },
  })
}
