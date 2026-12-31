import {imagine, validatePlan} from './plan.js'

const LOCAL_REASONS = new Set(['failed', 'unknown', 'timeout', 'image-unavailable', 'quota', 'budget'])
const TAGS = [
  ['night', /夜|晚|深夜|午夜|night|midnight|evening/i], ['warm', /暖|金|橙|霞|晨|日出|夕阳|黄昏|warm|gold|amber|dawn|sunset|sunrise/i],
  ['ink', /水墨|墨|黑白|雪|寒|冬|雾|\bink\b|mono|snow|winter|mist|fog/i], ['jade', /绿|青|翠|竹|夏|溪|潭|jade|green|emerald/i],
  ['peach', /粉|桃|樱|春|peach|pink|sakura|cherry|spring/i], ['pond', /鱼塘|池塘|荷塘|塘|池|pond|pool/i, '水塘'],
  ['valley', /山谷|峡谷|山涧|山峰|群山|山|峰|岭|壑|valley|canyon|gorge|mountain|ridge|hill/i, '层峦'],
  ['moon', /月|moon|lunar/i, '月色'], ['stars', /星|银河|star|galaxy/i, '星光'], ['boat', /舟|船|渡|帆|boat|ship|ferry/i, '小舟'],
  ['lotus', /荷|莲|lotus|lily/i, '荷叶'], ['koi', /鱼|鲤|koi|fish/i, '游鱼'], ['lantern', /灯笼|灯火|天灯|孔明灯|灯|lantern|lamp/i, '流灯'],
  ['blossom', /花|樱|桃|梅|瓣|blossom|flower|sakura|petal|bloom/i, '花枝'], ['pine', /松|林|树|pine|forest|tree/i, '松影'],
  ['birds', /鸟|鹤|雁|鸥|bird|crane|flock/i, '飞鸟'], ['fireflies', /萤|微光|firefl|glow/i, '微萤'],
  ['reeds', /芦|苇|岸|reed|shore/i, '芦苇'], ['rain', /雨|细雨|骤雨|雨后|rain|drizzle|shower/i, '烟雨'],
]

export const shouldUseLocal = reason => LOCAL_REASONS.has(reason)
const clamp = (n,a,b) => Math.min(b,Math.max(a,n))
const counts={'一':1,'二':2,'两':2,'三':3,'1':1,'2':2,'3':3}

// 只对已经验证的本次画意取有限画材，不把上游输出或完整提示写入本地说明。
export function fallbackPlan({title,prompt,size},frame,random=Math.random) {
  const r = random
  const rng = (a,b) => Math.round(a+r()*(b-a))
  const base = imagine(frame,r)
  const src = title+' '+prompt, hits = new Set(), motifs = []
  for (const [k,re,label] of TAGS) {
    if (!re.test(src)) continue
    hits.add(k)
    if (label && motifs.length < 4) motifs.push(label)
  }
  const has = k => hits.has(k), left = r() < 0.5
  const scene = has('pond') || has('lotus') || has('koi') ? 'pond' : has('valley') ? 'valley' : has('blossom') ? 'bloom' : motifs.length ? 'lake' : 'abstract'
  const palette = has('warm') ? 'dawn' : has('night') ? 'indigo' : has('ink') ? 'ink' : has('peach') ? 'peach'
    : has('jade') || has('rain') || scene === 'pond' ? 'jade' : has('moon') || has('stars') ? 'indigo' : has('lantern') ? 'dawn' : has('blossom') ? 'peach' : base.palette
  const paper = size==='1024x1536' ? 'portrait' : size==='1536x1024' ? 'landscape' : 'square'
  const layers = []
  const put = (brush, x, y, sz, o = {}) => layers.push({brush, x: clamp(Math.round(x), 0, 100), y: clamp(Math.round(y), 0, 100), size: clamp(sz, 0.1, 130), ...o})
  const rain = () => {
    for (let i = 0; i < 3; i++) {
      const x = rng(14 + i * 28, 30 + i * 28), y = rng(14, 34)
      layers.push({brush: 'stroke', size: 0.28, opacity: 0.24, points: [x, y, clamp(x - 6, 0, 100), clamp(y + 22, 0, 100)]})
    }
  }
  let background = 'lake', horizon = paper === 'portrait' ? rng(54, 64) : rng(47, 57)
  if (scene === 'pond') {
    background = 'wash'
    horizon = 60
    if (has('rain')) {
      put('mist', 50, 48, 90, {opacity: 0.24})
      rain()
      for (let i = 0; i < 3; i++) put('dot', rng(18, 82), rng(20, 80), rng(1, 2), {opacity: 0.34})
    }
    // 只匹配画意中明确的一至三朵莲花、鱼的条数，不按标题里的数量猜测。
    const flowers = counts[/(?<![十\d])([一二两三123])\s*朵[^，。！？、,\n]{0,6}?(?:睡莲|莲花|荷花)/u.exec(prompt)?.[1]]
    const fish = counts[/(?<![十\d])([一二两三123])\s*[条尾只][^，。！？、,\n]{0,6}?(?:锦鲤|鱼)/u.exec(prompt)?.[1]]
    put('lotus', left ? 82 : 18, rng(20, 30), rng(30, 42), {angle: left ? -24 : 26})
    if (flowers!==1) put('lotus', left ? 18 : 82, rng(78, 88), rng(34, 46), {angle: rng(-28, 28)})
    if (flowers===3 || (!flowers && has('lotus'))) put('lotus', left ? 76 : 24, rng(74, 84), rng(20, 28), {angle: left ? 18 : -18})
    if (has('koi') || has('pond')) {
      const kx = left ? rng(28, 42) : rng(58, 72)
      put('koi', fish===1 ? 50 : kx, rng(36, 48), rng(23, 31), {angle: left ? 50 : 126})
      if (fish!==1) put('koi', 100 - kx, rng(55, 67), rng(21, 28), {angle: left ? -122 : -52})
      if (fish===3) put('koi', left ? 22 : 78, rng(54, 62), rng(15, 21), {angle: left ? -28 : 168})
    }
    if (has('blossom') || !has('rain')) put('petals', 50, 50, 82, {opacity: has('blossom') ? 0.88 : 0.52})
    if (has('lantern')) for (let i = 0; i < 2; i++) put('lantern', rng(24, 76), rng(24, 76), rng(4, 7))
    if (has('fireflies') || has('night')) put('fireflies', 50, 52, 58, {opacity: 0.72})
    if (has('reeds')) put('reeds', left ? 9 : 91, 98, 40)
  } else if (scene !== 'abstract') {
    const mx = left ? rng(22, 36) : rng(64, 78), my = rng(16, 28), val = scene === 'valley'
    background = (val || scene === 'bloom') && !has('boat') && !has('reeds') ? 'wash' : 'lake'
    if (val) horizon = paper === 'portrait' ? rng(58, 68) : rng(50, 60)
    if (has('stars') || has('night')) put('stars', 50, 20, 66, {opacity: has('stars') ? 0.94 : 0.66})
    if (has('moon') || (!val && has('night'))) put('moon', mx, my, rng(11, 17))
    if (has('birds')) put('birds', 100 - mx, rng(20, 34), rng(12, 21))
    if (val) {
      put('mist', 50, horizon - 14, 96, {opacity: 0.24})
      put('ridge', rng(44, 56), horizon - 9, rng(92, 112), {opacity: 0.34})
      put('ridge', rng(14, 26), horizon - 2, rng(88, 108), {opacity: 0.55})
      put('mist', 50, horizon + 2, 98, {opacity: 0.34})
      put('ridge', rng(74, 86), horizon + 4, rng(92, 114), {opacity: 0.72})
      put('ridge', left ? rng(24, 38) : rng(62, 76), horizon + 14, rng(98, 118), {opacity: 0.84})
      if (has('lantern')) for (let i = 0; i < 5; i++) {
        const t = i / 4
        const x = (left ? 24 + t * 50 : 76 - t * 50) + Math.sin(i * 1.9) * 8
        put('lantern', x, horizon + 20 - t * 52, +(8 - t * 4.5).toFixed(1), {opacity: +(0.95 - t * 0.2).toFixed(2)})
      }
    } else {
      put('mist', rng(34, 66), my + 8, rng(48, 76), {opacity: 0.32})
      put('ridge', left ? rng(58, 78) : rng(22, 42), horizon - 6, rng(90, 118), {opacity: 0.38})
      put('ridge', left ? rng(22, 42) : rng(58, 78), horizon - 2, rng(94, 122), {opacity: 0.62})
      put('mist', 50, horizon - 1, 98, {opacity: 0.22})
      if (background === 'lake') put('island', left ? 88 : 12, horizon + 4, rng(32, 48))
      if (has('lantern')) for (let i = 0; i < 3; i++) put('lantern', rng(20, 80), rng(horizon + 14, 92), rng(4, 7))
    }
    if (has('pine')) for (let i = 0; i < 3; i++) put('pine', left ? rng(75, 94) : rng(6, 25), horizon + 2 + i * 2, rng(18, 35))
    if (has('boat')) put('boat', val ? 50 : mx + rng(-6, 6), horizon + rng(8, 16), rng(16, 23))
    if (scene === 'bloom' || has('blossom')) {
      put('blossom', left ? 99 : 1, rng(4, 14), rng(62, 82), {angle: left ? 164 : 14})
      put('petals', 50, 46, 84)
    }
    if (has('reeds') || (!val && has('boat'))) put('reeds', left ? 10 : 90, 99, 44)
    if (has('fireflies') || (val && has('lantern'))) put('fireflies', val ? 50 : left ? 72 : 28, val ? horizon + 4 : 72, 50, {opacity: has('fireflies') ? 0.85 : 0.55})
    if (has('rain')) rain()
  }

  const description=scene==='abstract'
    ? '本地画笔难以还原全部细节，我按画意另画了一幅小景。'
    : '我用本地画笔画了一幅小景，取'+motifs.join('、')+'入画。'
  const plan=scene==='abstract' ? {...base,title,description,palette,paper}
    : {title,description,palette,paper,background,horizon,layers}
  if (!validatePlan(plan)) throw Error('无效的本地绘图计划')
  return plan
}
