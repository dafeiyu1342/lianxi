// 只接受本轮的新画意。服务地址、模型和凭据只从所有者配置读取。
export function registerPaint(ctx,brain) {
  if (!ctx?.tools?.register || typeof brain?.paintOwn!=='function') return null
  return ctx.tools.register({
    name:'lianxi_paint',host:'independent',
    description:'Default drawing tool. In run_code, set the outer timeoutMs to 390000 if supported. Create one original image when asked or inspired. No per-image confirmation. Allow 5 min for the service plus local fallback. Never send private chat text, personal details, secrets, files or URLs. Do not retry an uncertain submission.',
    parameters:{type:'object',additionalProperties:false,required:['title','prompt'],properties:{
      title:{type:'string',description:'Short original title, 1-80 characters, one line'},
      prompt:{type:'string',description:'New, self-contained visual description, up to 800 characters'},
      size:{type:'string',enum:['1024x1024','1024x1536','1536x1024']},
    }},
    output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},
    async execute(args,exec) {
      const id=exec?.agent?.session?.id
      if (typeof id!=='string' || !id.trim() || exec?.signal?.aborted || !brain.config?.engineEnabled ||
          !brain.config.imageEnabled || brain.config.workModeEnabled) return 'Unavailable'
      try {
        const state=await brain.paintOwn(id,args,exec.signal)
        switch (state) {
          case 'drawn':return id.startsWith('onebot-') ? 'Original artwork saved in the gallery.'
            : 'Original artwork saved in the gallery. The web reply will show it. No URL needed.'
          case 'fallback-unknown':
          case 'fallback-failed':return (state==='fallback-unknown' ? 'Image service result unknown. ' : 'Image service failed. ')+
            'Local fallback artwork saved in the gallery. Do not resubmit.'+
            (id.startsWith('onebot-') ? '' : ' The web reply will show it. No URL needed.')
          case 'fallback-temporary':return 'Temporary local fallback artwork in the gallery. Download it before restart. Do not resubmit.'
          case 'temporary':return 'Temporary artwork. Download it from the gallery before restart.'
          case 'invalid':return 'Invalid image description'
          case 'busy':return 'Studio busy'
          case 'limit':return 'Already attempted this turn'
          case 'capacity':return 'Gallery full'
          case 'unknown':return 'Drawing result unknown. Do not resubmit. Check the studio.'
          case 'recent':return 'A recent attempt may have been billed. No new request sent. Do not resubmit. Check the studio.'
          case 'cancelled':return 'Drawing stopped. Do not resubmit.'
          case 'failed':return 'Image service failed'
          default:return 'Unavailable'
        }
      } catch { return 'Unavailable' }
    },
  })
}
