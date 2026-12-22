// 模型只有在主动查询时才取一次身体与感受。只用固定词表，绝不序列化脑快照。
const names = Object.freeze({
  喜:'joyful', 怒:'angry', 忧:'worried', 思:'thoughtful', 悲:'sad', 恐:'afraid', 惊:'surprised',
  羞愧:'ashamed', 内疚:'guilty', 自豪:'proud', 感激:'grateful', 孤单:'lonely', 无聊:'bored',
})

export function currentFeeling(frame, body, energy) {
  const fields = []
  if (frame) {
    const mood = frame.mood
    const feelings = Object.entries(names)
      .filter(([key])=>Number.isFinite(frame.dims?.[key]) && frame.dims[key]>=.12)
      .sort(([a],[b])=>frame.dims[b]-frame.dims[a]).slice(0,2).map(([,word])=>word)
    fields.push('mood=' + (mood >= .15 ? 'bright' : mood <= -.15 ? 'low' : 'steady'))
    fields.push('feeling=' + (feelings.join('+') || 'calm'))
  }
  fields.push('energy=' + (energy<.25 ? 'low' : energy>.75 ? 'high' : 'normal'))
  fields.push(body.asleep ? 'asleep' : body.tired || body.sleepiness >= .8 ? 'sleepy' : 'awake')
  return fields.join(', ')
}
