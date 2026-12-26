// 只写工具不接收窗口、现成记录 ID、模型设置或确认位。不给模型返回本子内容。
export function registerJot(ctx,brain) {
  if (!ctx?.tools?.register || typeof brain?.jotIdea!=='function') return null
  return ctx.tools.register({
    name:'lianxi_jot', host:'independent',
    description: 'Save one original local note or propose one artwork draft for owner approval via the image API (no direct generation, read, edit, or delete). Never include private chat text, names, or secrets. One entry per kind per turn.',
    parameters:{type:'object',additionalProperties:false,required:['kind','text'],properties:{
      kind:{type:'string',enum:['note','draft'],description:'note: personal idea; draft: image prompt proposal for owner review.'},
      text:{type:'string',description:'Original note (1-2000 chars) or artwork draft (1-4000 chars). Exclude private quotes, names and secrets.'},
      title:{type:'string',description:'Optional single-line title (1-80 chars).'},
      size:{type:'string',enum:['1024x1024','1024x1536','1536x1024'],description:'Optional aspect ratio, draft only.'},
    }},
    output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
    async execute(args,exec) {
      const sid=exec?.agent?.session?.id
      if (!sid || typeof sid!=='string' || exec?.signal?.aborted ||
          !brain.config?.engineEnabled || !brain.config?.creativeNotesEnabled) return 'Unavailable'
      try {
        const result=brain.jotIdea(sid,args)
        if (result==='saved') return args.kind==='draft' ? 'Local draft saved. Owner approval needed to draw.' : 'Local note saved.'
        if (result==='invalid') return 'Invalid entry'
        if (result==='capacity') return 'Notebook full'
        if (result==='limit') return 'Already saved this turn'
      } catch { /* 不向工具结果写入数据库错误 */ }
      return 'Unavailable'
    },
  })
}
