// src/memory/notebook.test.js
// 本子测试：写/读/改/删 + 上限。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createNotebook } from './notebook.js'

test('本子：能写、读、改', () => {
  const nb = createNotebook({ now: () => 0 })
  const p = nb.write('明天记得买牛奶')
  assert.ok(p.id, '写应有 id')
  assert.equal(nb.read(p.id).text, '明天记得买牛奶', '能读回')
  nb.edit(p.id, '明天记得买牛奶和鸡蛋')
  assert.equal(nb.read(p.id).text, '明天记得买牛奶和鸡蛋', '能改')
})

test('本子：字数/篇数上限防膨胀', () => {
  const nb = createNotebook({ now: () => 0 })
  // 写一个超长会报错（这里用正常长度验证 list 上限）
  const r = nb.write('x'.repeat(21000))
  assert.ok(r && r.error, '超字数应报错')
})

test('本子：list 按 touched 排序（最近改的在前）', () => {
  let t = 0
  const nb = createNotebook({ now: () => t })
  const a = nb.write('第一条', { at: 0 })
  t = 1000
  const b = nb.write('第二条')
  const list = nb.list()
  assert.equal(list[0].id, b.id, '最近写的应在前')
})

test('本子：state/loadState 往返，编号只增不回头（删掉的号不复用）', () => {
  const nb = createNotebook({ now: () => 5 })
  nb.write('甲'); const b = nb.write('乙'); nb.write('丙')
  nb.remove(b.id)
  const saved = JSON.parse(JSON.stringify(nb.state()))
  const u = createNotebook({ now: () => 9 })
  assert.equal(u.loadState(saved), true)
  assert.deepEqual(u.list().map((p) => p.text).sort(), ['丙', '甲'])
  assert.equal(u.write('丁').id, 'n4', '新编号接着往后，不复用已删的 n2')
})

test('本子：loadState 遇到坏数据不崩、坏的篇丢掉、上限照守', () => {
  const nb = createNotebook()
  assert.equal(nb.loadState(null), false)
  assert.equal(nb.loadState({ pieces: 'x' }), false)
  assert.equal(nb.loadState({ pieces: [null, { id: 5, text: 'x' }, { id: 'n1', text: '好的' }, { id: 'n1', text: '重号' }, { id: 'n2' }] }), true)
  assert.deepEqual(nb.list().map((p) => p.id), ['n1'], '只留下合格且不重号的')
  const big = Array.from({ length: 300 }, (_, i) => ({ id: `n${i + 1}`, text: 'x' }))
  nb.loadState({ pieces: big })
  assert.ok(nb.list().length <= 200, '篇数上限')
})

test('独立本子：返回值及快照是副本，旧接口仍可编辑、删除和往返', () => {
  let time = 5
  const nb = createNotebook({ now:() => time })
  const p = nb.write('一起来画月亮')
  p.title = '不能篡改'
  nb.read(p.id).text = '不能篡改'
  nb.list()[0].version = 123
  nb.snapshot().pieces[0].source = 'lianxi'
  nb.state().pieces[0].kind = 'draft'
  assert.equal(nb.read(p.id).title,'一起来画月亮')
  assert.equal(nb.read(p.id).text,'一起来画月亮')
  assert.equal(nb.read(p.id).source,'owner')
  assert.equal(nb.read(p.id).kind,'note')
  time = 10
  const saved = nb.edit(p.id,'月亮映在水里', { expectedVersion:1, favorite:true })
  assert.equal(saved.version,2)
  assert.equal(saved.touched,10)
  const copy = createNotebook()
  assert.ok(copy.loadState(JSON.parse(JSON.stringify(nb.state()))))
  assert.deepEqual(copy.list(),nb.list())
  assert.equal(copy.remove(p.id),true)
  assert.equal(copy.read(p.id),null)
  assert.equal(copy.remove(p.id),false)
  assert.equal(copy.write('新页').id,'n2')
})

test('校验书名、标题、正文与只读字段，失败不占编号或改动版本', () => {
  const nb = createNotebook({ now:()=>0 })
  for (const text of ['', ' \n\t', '\u200b\u200d', null, {}, 42, '空\x00字', '\ud83d']) {
    assert.equal(nb.write(text)?.code,'invalid')
  }
  for (const options of [{book:'  '}, {book:'日\n记'}, {book:'书'.repeat(33)}, {book:{}}, {title:'   '},
    {title:'第一行\n第二行'}, {title:false}, {title:'题'.repeat(81)}, {favorite:1}, {pinned:'1'},
    {kind:'album'}, {source:'legacy'}, {source:'user'}]) {
    assert.equal(nb.write('正文',options).code,'invalid')
  }
  const text = '一二三四五六七八九十甲🐟\n第一行\n第二行'
  const p = nb.write('  '+text+'  ')
  assert.equal(p.id,'n1')
  assert.equal(p.title,'一二三四五六七八九十甲🐟')
  assert.equal(p.text,text)
  assert.equal(p.book,'默认')
  assert.equal(p.source,'owner')
  assert.equal(p.kind,'note')
  for (const patch of [{text:' \n '},{book:null},{title:'\t'},{source:'lianxi'},{kind:'draft'},
    {version:3},{at:0},{id:'n2'},{pinned:123},{favorite:'true'},{}]) {
    assert.equal(nb.update(p.id,patch,1)?.code,'invalid')
  }
  assert.deepEqual(nb.read(p.id),p)
  assert.equal(nb.update('n01',{book:'另一本'},1),null)
  assert.equal(nb.update(p.id,{book:'书'.repeat(32),title:'题'.repeat(80)},1).version,2)
})

test('置顶与收藏彼此独立，筛选支持本子、画稿、标题和正文中的字面关键词', () => {
  let time = 100
  const artistKey = Symbol()
  const nb = createNotebook({now:()=>time,artistKey})
  const first = nb.write('第一篇',{book:'旅行',title:'渡口',pinned:true})
  time += 10
  const draft = nb.write('雾中有一只小船',{book:'画册',title:'Moon 100%_',source:'lianxi',kind:'draft',favorite:true},artistKey)
  const last = nb.write('在渡口看船',{book:'旅行',favorite:true})
  assert.deepEqual(nb.list().map(p=>p.id),[first.id,last.id,draft.id])
  assert.deepEqual(nb.list({book:'旅行',q:'渡口',favorite:true}).map(p=>p.id),[last.id])
  assert.deepEqual(nb.list({kind:'draft',q:'moon 100%_'}).map(p=>p.id),[draft.id])
  assert.deepEqual(nb.list({q:'画册'}).map(p=>p.id),[draft.id])
  const snap = nb.snapshot({q:'小船',kind:'draft'})
  assert.deepEqual(snap.pieces,[draft])
  assert.equal(snap.count,1)
  assert.equal(snap.total,3)
  assert.equal(snap.totalChars,first.text.length+draft.text.length+last.text.length)
  assert.deepEqual(snap.books,['旅行','画册'])
  assert.equal(snap.limits.q,120)
  assert.deepEqual(nb.list({kind:'bogus'}),[])
  nb.write('甲'.repeat(121))
  assert.equal(nb.list({q:'甲'.repeat(120)}).length,1)
  assert.equal(nb.list({q:'甲'.repeat(121)}).length,0)
})

test('作者权限只接受该实例的 Symbol，不能从用户名、相同描述或快照取得', () => {
  const draft = { source:'lianxi',kind:'draft' }
  for (const key of [undefined,null,false,'artist',{},Symbol]) {
    const nb = createNotebook({artistKey:key})
    assert.equal(nb.write('假冒画稿',draft,key).code,'invalid')
    assert.equal(nb.write('假冒随想',{source:'lianxi'},key).code,'invalid')
    assert.equal(nb.count(),0)
  }
  const artistKey = Symbol('artist')
  const nb = createNotebook({artistKey})
  for (const key of [undefined,'artist',Symbol('artist'),Symbol.for('artist')]) {
    assert.equal(nb.write('假冒画稿',{...draft,artistKey},key).code,'invalid')
  }
  assert.equal(nb.write('普通用户不能创建画稿',{kind:'draft'}).code,'invalid')
  assert.equal(nb.write('有权限也不能伪造 owner 画稿',{source:'owner',kind:'draft'},artistKey).code,'invalid')
  const page = nb.write('山色',{...draft,book:'画稿',title:'清晨'},artistKey)
  assert.equal(page.id,'n1')
  assert.equal(nb.edit(page.id,'换一页').code,'read-only')
  assert.equal(nb.update(page.id,{title:'换标题',pinned:true},1).code,'read-only')
  assert.deepEqual(nb.read(page.id),page)
  const thought = nb.write('随手一记',{source:'lianxi',kind:'note'},artistKey)
  assert.equal(thought.source,'lianxi')
  assert.equal(nb.update(thought.id,{kind:'draft'},1).code,'invalid')
  const copy = createNotebook({artistKey})
  const state = JSON.parse(JSON.stringify(nb.state()))
  state.pieces[0].text='被改过的内容'
  assert.ok(copy.loadState(state))
  assert.equal(copy.read(page.id).source,'legacy')
  assert.equal(copy.read(page.id).kind,'draft')
  assert.equal(copy.read(thought.id).source,'legacy')
})

test('鲢汐署名随笔与画稿都只可整理，旧作者与主人自己的内容不受影响',()=>{
  const artistKey=Symbol()
  const nb=createNotebook({artistKey})
  const own=nb.write('人的原文')
  assert.equal(nb.edit(own.id,'人的新内容').text,'人的新内容')
  const idea=nb.write('我想收起雾里的光。',{source:'lianxi',kind:'note'},artistKey)
  for(const patch of [{text:'替换内容'},{title:'手改标题'},{book:'换本子'},{favorite:true,text:'替写'}]){
    assert.equal(nb.update(idea.id,patch,1).code,'read-only')
    assert.deepEqual(nb.read(idea.id),idea)
  }
  const marked=nb.update(idea.id,{pinned:true,favorite:true},1)
  assert.equal(marked.text,idea.text)
  assert.equal(marked.source,'lianxi')
  assert.equal(nb.remove(idea.id,marked.version),true)
})
