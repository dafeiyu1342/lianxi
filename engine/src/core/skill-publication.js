// DSH 用户级目录只在宿主接线时传入。独立引擎不探测用户主目录。
import {getMeta} from './store.js'
import {closeSync,constants,fsyncSync,fstatSync,lstatSync,openSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createSkillInstaller} from './skill-install.js'
import {policySummary} from './skill-policy.js'
import {method,planOf} from './skill-context.js'
import {validMethod} from './skill-method.js'

export function installedName(row) {
  const suffix=row.category ?? row.id
  if (typeof suffix!=='string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(suffix) || suffix.length>54) throw Error('unsafe-draft')
  return 'lianxi-'+suffix
}

// 与下载版分开。只输出已经检查过的方法和触发边界，不导出用例、依据、授权或回合编号。
export function installedDocument(row) {
  const name=installedName(row)
  let title,scope,exception,rule,version
  if (row.category) {
    const plan=planOf(row)
    const summary=policySummary(plan)
    title=summary.title
    scope=summary.scope
    exception=summary.exception
    rule=method(plan)
    version=row.policy.version
  } else {
    const {value}=row.active
    if (!validMethod(value)) throw Error('unsafe-draft')
    title=value.title
    scope='对方提出与「'+value.triggers.join('」「')+'」相符的请求'
    exception=value.exceptions.length?'遇到「'+value.exceptions.join('」「')+'」时让路。':'遇到本轮相反的要求时让路。'
    rule=value.method
    version=row.active.version
  }
  const description=title+' · v'+version+'。适用于'+scope+'。'+exception
  return ['---','name: '+name,'description: '+JSON.stringify(description),'---','',
    '# '+title,'','## 适用条件',scope,'','## 做法',rule,'','## 例外',exception,'',
    '仅用于组织回答。以当前明确要求为准，不推断身份、既有事实、授权或任务结果，不代替工具权限。',''].join('\n')
}

export function createPublication({root,dataRoot,store,sign,saveMeta,documents}) {
  if (!root) return null
  const files=createSkillInstaller(root)
  const key='skill:installed:'+sign(['dsh-root',root])
  const pending=join(dataRoot,'.skill-publication.pending')
  const marker=()=>lstatSync(pending,{throwIfNoEntry:false})
  function flushRoot() {
    if (process.platform==='win32') return
    const fd=openSync(dataRoot,constants.O_RDONLY|constants.O_DIRECTORY)
    try { fsyncSync(fd) } finally { closeSync(fd) }
  }
  function clear(file) {
    const current=marker()
    if (!current || current.ino!==file.ino || current.dev!==file.dev || current.nlink!==1) throw Error('skill-conflict')
    unlinkSync(pending)
    flushRoot()
  }
  function manifest() {
    const raw=getMeta(store,key)
    if (raw===null) return new Map()
    const {entries,seal}=JSON.parse(raw)
    if (!Array.isArray(entries) || sign([key,entries])!==seal) throw Error('integrity')
    return new Map(entries)
  }
  function status() {
    let count=0,conflicts=marker()?1:0,wanted
    for (const [slug,text] of manifest()) {
      if (text===null) {
        if (files.inspect(slug,null)!=='missing' && (wanted ??= documents()).has(slug)) conflicts++
        continue
      }
      if (files.inspect(slug,text)==='ready') count++
      else conflicts++
    }
    return {target:'user-dsh',count,conflicts}
  }

  // SQLite 提交与文件替换之间可能硬退出。先在私有数据目录持久登记变更，重启按已提交的清单恢复。
  // 若有人改过文件或替换了目录，安装器会拒绝接管，保留现场供核对。
  function recover() {
    const file=marker()
    if (!file) return
    if (!file.isFile() || file.nlink!==1 || file.size>16*1024*1024) throw Error('skill-conflict')
    const fd=openSync(pending,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    let data
    try {
      const actual=fstatSync(fd)
      if (actual.ino!==file.ino || actual.dev!==file.dev) throw Error('skill-conflict')
      data=JSON.parse(readFileSync(fd,'utf8'))
    } finally { closeSync(fd) }
    const {ops,seal}=data
    if (!Array.isArray(ops) || seal!==sign([key,'pending',ops])) throw Error('skill-conflict')
    const saved=manifest()
    for (const [slug,previous,text] of ops) {
      const expected=saved.get(slug) ?? null
      if (expected!==previous && expected!==text) throw Error('skill-conflict')
      const fits=value=>files.inspect(slug,value)===(value===null?'missing':'ready')
      if (fits(expected)) continue
      const other=expected===text?previous:text
      if (!fits(other)) throw Error('skill-conflict')
      files.apply(slug,other,expected)
    }
    clear(file)
  }

  function stage(ops) {
    const raw=JSON.stringify({ops,seal:sign([key,'pending',ops])})
    if (Buffer.byteLength(raw)>16*1024*1024) throw Error('skill-storage')
    const fd=openSync(pending,'wx',0o600)
    const created=fstatSync(fd)
    try {
      try {
        writeFileSync(fd,raw)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      flushRoot()
      return created
    } catch (error) {
      // 此时还没有触碰任何技能。仅清理自己刚创建的空标记或不完整标记。
      clear(created)
      throw error
    }
  }

  // 取得过发布许可的技能才随开关暂停和恢复。换用户目录、升级或发现手工修改时不接管文件。
  function sync(explicit) {
    if (marker()) throw Error('skill-conflict')
    const before=manifest()
    if (!explicit && !before.size) return
    const wanted=documents()
    const next=new Map(before)
    const undo=[],ops=[]
    let file
    const commit=()=>{ if (file) clear(file) }
    const rollback=()=>{ for (const restore of undo.reverse()) restore(); commit() }
    try {
      const names=explicit ? new Set([...before.keys(),explicit]) : before.keys()
      let dirty=false
      for (const slug of names) {
        const previous=before.get(slug) ?? null
        const text=wanted.get(slug) ?? null
        if (previous===text) continue
        // 暂停项恢复时也要先确认目标为空，避免一个重名阻塞其他技能撤回。
        const state=files.inspect(slug,previous)
        if (state!==(previous===null?'missing':'ready')) {
          if (slug===explicit && text!==null) throw Error('skill-conflict')
          if (state==='missing' && text===null) {
            next.delete(slug)
            dirty=true
          }
          continue
        }
        ops.push([slug,previous,text])
        if (slug===explicit && text===null) next.delete(slug)
        else next.set(slug,text)
        dirty=true
      }
      if (!dirty) return
      if (ops.length) {
        file=stage(ops)
        for (const op of ops) undo.push(files.apply(...op))
      }
      const entries=Array.from(next)
      saveMeta(key,JSON.stringify({entries,seal:sign([key,entries])}))
      return {commit,rollback}
    } catch (error) {
      rollback()
      if (error.code) throw Error('skill-storage')
      throw error
    }
  }
  return {sync,status,recover}
}
