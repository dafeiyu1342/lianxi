// 只写工具不接收窗口、现成记录 ID、模型设置或确认位。不给模型返回本子内容。
export function registerJot(ctx,brain) {
  if (!ctx?.tools?.register || typeof brain?.jotIdea!=='function') return null
  return ctx.tools.register({
    name:'lianxi_jot', host:'independent',
    description: 'Save an original local note or propose an image API draft for owner approval (no direct generation, read, edit, or delete). One per kind per turn. Never include private chat text, names, or secrets.',
    parameters:{type:'object',additionalProperties:false,required:['kind','text'],properties:{
      kind:{type:'string',enum:['note','draft']},
      text:{type:'string',description:'Personal note (1-2000 chars) or original image prompt draft (1-4000 chars).'},
      title:{type:'string',description:'Single line, 1-80 chars.'},
      size:{type:'string',enum:['1024x1024','1024x1536','1536x1024'],description:'Draft only.'},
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
