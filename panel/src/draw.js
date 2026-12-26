// 宿主只负责传递鲢汐选择的画纸与笔触。没有图片、外链、服务选项和授权参数。
export function registerDraw(ctx,brain) {
  if (!ctx?.tools?.register || typeof brain?.drawOwn!=='function') return null
  const coord={type:'number'}
  return ctx.tools.register({
    name:'lianxi_draw', host:'independent',
    description:'Compose and paint one original local PNG artwork as Lianxi using built-in brushes (no external API or upload). Place 1-36 layers back to front in a 0-100 canvas (effort budget <= 100). Never include private chat text, names, or secrets.',
    parameters:{type:'object',additionalProperties:false,required:['title','description','palette','paper','layers'],properties:{
      title:{type:'string',description:'Short single-line title (1-80 chars).'},
      description:{type:'string',description:'Original scene description (1-320 chars), no private quotes or secrets.'},
      palette:{type:'string',enum:['indigo','dawn','jade','peach','ink']},
      paper:{type:'string',enum:['square','portrait','landscape']},
      background:{type:'string',enum:['wash','lake','plain'],description:'Optional background (default wash).'},
      horizon:{type:'number',description:'Optional horizon line 25-85 (default 60).'},
      layers:{type:'array',description:'1-36 brush layers drawn back to front.',items:{type:'object',additionalProperties:false,required:['brush'],properties:{
        brush:{type:'string',enum:['stroke','fill','dot','moon','stars','mist','ridge','island','pine','boat','birds','fireflies','lotus','blossom','petals','koi','lantern','reeds']},
        x:coord,y:coord,size:{type:'number',description:'0.06-10 for stroke/fill; 0.1-130 (percent) for other brushes.'},
        color:{type:'string',description:'#RRGGBB'},
        opacity:{type:'number',description:'Optional 0.08-1 (default 1).'},
        angle:{type:'number',description:'Optional -180 to 180 degrees (default 0).'},
        points:{type:'array',items:coord,description:'0-100 coords [x,y,...] for stroke (4-128 even) or fill (6-128 even).'},
      }}},
    }},
    output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
    async execute(args,exec) {
      const id=exec?.agent?.session?.id
      if (!id || typeof id!=='string' || exec?.signal?.aborted || brain.config?.localDrawingEnabled!==true ||
          !brain.config?.engineEnabled) return 'Unavailable'
      try {
        const state=await brain.drawOwn(id,args,exec?.signal)
        switch (state) {
          case 'drawn':return 'Local artwork saved.'
          case 'invalid':return 'Invalid drawing'
          case 'busy':return 'Studio busy'
          case 'limit':return 'Already drawn this turn'
          case 'capacity':return 'Gallery full'
          case 'failed':return 'Drawing failed'
        }
      } catch { /* 不传播文件路径与内部错误 */ }
      return 'Unavailable'
    },
  })
}
