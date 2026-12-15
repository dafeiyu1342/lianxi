// src/memory/regions.js
// 脑区和细胞活跃度 —— 逐条对齐虚穹枢 regions.js + systems.js（快慢系统 / 海马→皮层巩固）。
//
// 每个神经元长在某个脑区里，各区管各自的事；用得多的亮，不用的慢慢暗下去。
// 这里只有规则，不规定哪件事最后落在哪。
//
// 皮层下的几块（海马、杏仁核、纹状体）是天生就有的“原型区”，管的是功能：
//   海马把一次次经历索引起来；杏仁核给要紧的事打上情绪标记、让它记得更牢（自己不存内容）；纹状体管习惯和熟练。
// 其余的内容区随经历长出来：某种职责的第一个神经元出现时，那个区才从当时连着的区旁边长出来。

export const REGIONS = {
  hippocampus: { name: '海马', role: '新的经历', innate: true }, // 快系统：所有新经历先到这里，一次就记住，但存不牢，要靠睡眠转给皮层
  temporal: { name: '颞叶', role: '知识' },                       // 慢系统：睡眠里反复回放、巩固下来的经历和读来的东西，总结出的常识
  occipital: { name: '腹侧视觉区', role: '看到的' },              // 慢系统：巩固下来的画面。细节褪得快，大意留得久
  amygdala: { name: '杏仁核', role: '情绪标记', innate: true },   // 不存内容：给要紧的事打标记，调着别处记得多牢
  striatum: { name: '纹状体', role: '习惯', innate: true },       // 练熟、不用想就会的（程序性记忆）
  prefrontal: { name: '前额叶', role: '判断' },                   // 心得、看法、还没弄明白的事、巩固下来的自己的想法；也管把注意力拉住、把情绪压住，累了最先不灵
  cingulate: { name: '扣带回', role: '冲突与不确定' },            // 不存内容：想起的事对不上、预料落空、以为知道却想不起来时发出“不对劲”
  medial: { name: '内侧前额叶', role: '自我' },                   // 对自己的认识
}

// near：同一个脑区里的隧道，走起来像短了这么多，所以同类的事想起来快。
// 职责变了：不是把记忆搬过去，而是在新区里长出一份新的，旧的那份慢慢沉默（还在，但很难再被想起，褪得快）。
// 够了的那一觉全都搬，不限件数。新旧之间先留一条粗隧道（老路），新的和新区里最像的几个连得很近
export const REGION = { near: 0.7, neighbors: 2, bridgeLength: 3, bridgeWidth: 4, copyFade: 3 }

// 活跃度 0~1：用一次亮一点，不用就按半衰期暗下去。越活跃，越容易被一句话点亮
export const VIGOR = { halfLifeDays: 7, read: 0.3, pass: 0.05, seed: 0.3 }

// 快系统和慢系统（互补学习系统，McClelland 等 1995）：新经历先进海马；睡眠里回放、隔开想起的天数够了，才在皮层长出一份，
// 海马那份慢慢沉默。海马里的记忆再怎么想起也牢不过 hippoMaxDays；皮层的没有这个限。
export const CLS = { consolidateDays: 3, hippoMaxDays: 90 }

// 看到的画面：细节比别的褪得快这么多倍，大意照常
export const VISUAL = { detailFaster: 3 }

// 练熟（程序性记忆）：隔开练够 days 天、想起够 recalls 次，睡觉时变成「不用想就会」的（skill），搬去纹状体
export const SKILL = { days: 7, recalls: 12, rustDays: 30 }

// 保持度（稳定度，单位：天）：想起一次照常推迟遗忘，隔开想起（≥ spacedHours）涨得多
export const FADE = { stability: 30, emotionBoost: 2, importantBoost: 2, maxStability: 3650, spacedHours: 6, spacedGrowth: 1.6, massedGrowth: 1.1 }

// 没有任何连接的神经元，内容褪色快这么多倍
export const ISOLATED = { speed: 1.5 }

// 先后：先后兴奋的两件事（几秒到半小时内），隧道带上方向，先的指向后的
export const ORDER = { windowMinutes: 30, minGapMs: 2000, rate: 0.2, recent: 12 }

/**
 * 加工出来的东西（练熟的、对自己的认识、心得、看法、空缺、总结出的常识）本身就是皮层或纹状体加工的结果，直接在那里；
 * 别的都是一次经历。情绪不决定位置：它是打在记忆上的标记。
 */
export function productRegion(f) {
  if (!f) return null
  if (f.skill) return 'striatum'
  if (f.kind === 'self') return 'medial'
  if (f.kind === 'lesson' || f.kind === 'belief') return 'prefrontal'
  if (f.kind === 'gap') return f.open ? 'prefrontal' : 'temporal'
  if (f.semantic) return 'temporal'
  return null
}

/** 一段经历巩固下来以后，在皮层哪块长出新的一份：看到的去视觉区，自己想的去前额叶，别的去颞叶。 */
export function cortexFor(f) {
  if (f.origin === 'image') return 'occipital'
  if (f.origin === 'self') return 'prefrontal'
  return 'temporal'
}

/** 新来的东西落在哪：加工出来的在加工它的地方，经历一律先进海马。 */
export function regionFor(f, current = null) {
  if (!f) return current || 'hippocampus'
  return productRegion(f) || 'hippocampus'
}

/** 一件事刚想起/被点亮：保持度往上长（隔开想起长得多）；海马里的长不过上限。返回新的稳定度（天）。 */
export function growStability(node, { spaced, k = 1, hippo = false }) {
  const before = node.stability
  let next = Math.min(FADE.maxStability, before * (spaced ? FADE.spacedGrowth : FADE.massedGrowth) ** k)
  // 海马里的长不过上限（原来就高过上限的不往下砍，只是不再长）
  if (hippo && next > CLS.hippoMaxDays) next = Math.max(CLS.hippoMaxDays, Math.min(before, next))
  return Math.round(next * 100) / 100
}

/** 初始稳定度：基础 × (1 + 情绪加成 × 情绪强度) × (要紧的加成)。杏仁核给要紧的事打标记，调着别处记得多牢。 */
export function initialStability(emotion, important = false) {
  return FADE.stability * (1 + FADE.emotionBoost * (emotion ? emotion.value : 0)) * (important ? FADE.importantBoost : 1)
}
