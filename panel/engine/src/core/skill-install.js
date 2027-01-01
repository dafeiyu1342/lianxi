// 宿主传入用户级技能根目录和已经审核的文档。这里仅验证落盘归属，不扫描或修改其他技能。
import {createHash} from 'node:crypto'
import {closeSync,constants,fstatSync,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,
  readFileSync,readdirSync,renameSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {dirname,isAbsolute,join,resolve} from 'node:path'

const stat=path=>lstatSync(path,{bigint:true,throwIfNoEntry:false})
const identity=s=>s && [s.dev,s.ino,s.birthtimeNs].join(':')
const owned=s=>!process.getuid || (s.uid===BigInt(process.getuid()) && !(s.mode & 0o022n))
const validSlug=s=>typeof s==='string' && s.length<=64 && /^lianxi-[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(s)
const document=s=>typeof s==='string' && s.trim() && s.isWellFormed() && !s.includes('\0') && Buffer.byteLength(s)<=65536
const conflict=()=>{throw Error('skill-conflict')}

function syncDirectory(dir) {
  if (process.platform==='win32') return
  const fd=openSync(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

// 逐级核对，不能在指向别处的父目录下递归创建目录。
function ensureRoot(root,create) {
  const path=[]
  for (let p=root; p!==dirname(p); p=dirname(p)) path.push(p)
  for (const dir of path.reverse()) {
    if (!stat(dir)) {
      if (!create) return false
      try { mkdirSync(dir,{mode:0o700}) }
      catch (error) { if (error.code!=='EEXIST') throw error }
      syncDirectory(dirname(dir))
    }
    const entry=stat(dir)
    if (!entry?.isDirectory() || (dir===root && !owned(entry))) conflict()
  }
  return true
}

function checkedFile(path,expected) {
  const s=stat(path)
  if (!s?.isFile() || s.nlink!==1n || !owned(s) || s.size!==BigInt(Buffer.byteLength(expected))) conflict()
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const opened=fstatSync(fd,{bigint:true})
    if (identity(opened)!==identity(s) || opened.ctimeNs!==s.ctimeNs ||
        !readFileSync(fd).equals(Buffer.from(expected))) conflict()
    const current=stat(path)
    if (identity(current)!==identity(s) || current.ctimeNs!==s.ctimeNs || current.nlink!==1n) conflict()
  } finally { closeSync(fd) }
  return s
}

function write(path,text) {
  const fd=openSync(path,'wx',0o600)
  let created
  try {
    try {
      created=fstatSync(fd,{bigint:true})
      writeFileSync(fd,text)
      fsyncSync(fd)
    } finally { closeSync(fd) }
    return checkedFile(path,text)
  } catch (error) {
    if (created && identity(stat(path))===identity(created)) unlinkSync(path)
    throw error
  }
}

// 将原件、目录和文档字节绑定。仅复制同名文件、同一份 Markdown 或整个目录都不转移归属。
const stamp=(slug,dir,file,text)=>createHash('sha256')
  .update(JSON.stringify(['lianxi-skill-v1',slug,identity(dir),identity(file),String(file.mtimeNs),text])).digest('hex')

function verify(dir,slug,text) {
  const folder=stat(dir)
  if (!folder?.isDirectory() || !owned(folder) || readdirSync(dir).length!==2) conflict()
  const file=checkedFile(join(dir,'SKILL.md'),text)
  const proof=stamp(slug,folder,file,text)
  checkedFile(join(dir,'.lianxi-owner'),proof)
  if (identity(stat(dir))!==identity(folder)) conflict()
  return proof
}

function remove(dir,slug,text,proof) {
  const folder=stat(dir), marker=join(dir,'.lianxi-owner'), file=join(dir,'SKILL.md')
  if (verify(dir,slug,text)!==proof) conflict()
  unlinkSync(marker)
  try {
    unlinkSync(file)
    rmdirSync(dir)
  } catch (error) {
    // 清理到一半时，在仍属原件的目录内独占补回已删部分，不能接管刚出现的文件。
    if (identity(stat(dir))!==identity(folder)) conflict()
    const original=stat(file)
    if (original && stamp(slug,folder,original,text)!==proof) conflict()
    const saved=original ? checkedFile(file,text) : write(file,text)
    write(marker,stamp(slug,folder,saved,text))
    syncDirectory(dir)
    throw error
  }
}

export function createSkillInstaller(root) {
  if (typeof root!=='string' || !isAbsolute(root) || root.includes('\0') || resolve(root)!==root || dirname(root)===root) conflict()

  function inspect(slug,expected) {
    if (!validSlug(slug) || (expected!==null && !document(expected))) return 'changed'
    try {
      if (!ensureRoot(root,false)) return 'missing'
      const dir=join(root,slug)
      if (stat(dir+'.md') || stat(join(root,'.'+slug+'.pending'))) return 'changed'
      if (!stat(dir)) return 'missing'
      if (expected===null) return 'changed'
      verify(dir,slug,expected)
      return 'ready'
    } catch { return 'changed' }
  }

  function change(slug,previous,next,prior,recovering=false) {
    if (!validSlug(slug) || (previous===null && next===null) ||
        [previous,next].some(s=>s!==null && !document(s))) conflict()
    if (!ensureRoot(root,previous===null && !prior)) conflict()
    const target=identity(stat(root))
    if (prior && target!==prior.target) conflict()
    const dir=join(root,slug), pending=join(root,'.'+slug+'.pending')
    const old=join(pending,'old'), staged=join(pending,'new')
    // 互斥只针对同一技能。未决痕迹可能是断电前的原件，绝不自动清除或接管。
    mkdirSync(pending,{mode:0o700})
    const lock=identity(stat(pending))
    let before,after,folder,stagedFile,moved=false,finished=false
    try {
      if (stat(dir+'.md')) conflict()
      if (previous===null) {
        if (stat(dir)) conflict()
      } else {
        before=verify(dir,slug,previous)
        if (prior && prior.proof!==before) conflict()
      }
      if (next!==null) stagedFile=write(staged,next)
      syncDirectory(pending)
      syncDirectory(root)
      if (before) {
        renameSync(dir,old)
        moved=true
        if (verify(old,slug,previous)!==before) conflict()
        syncDirectory(pending)
      }
      if (next!==null) {
        mkdirSync(dir,{mode:0o700})
        folder=stat(dir)
        if (!folder?.isDirectory() || !owned(folder)) conflict()
        after=stamp(slug,folder,stagedFile,next)
        write(join(dir,'.lianxi-owner'),after)
        // 只发布已 fsync 的完整文件。目标被其他写入者占用时，link 不会覆盖它。
        linkSync(staged,join(dir,'SKILL.md'))
        unlinkSync(staged)
        syncDirectory(dir)
        if (verify(dir,slug,next)!==after) conflict()
      }
      if (stat(dir+'.md') || (next===null && stat(dir))) conflict()
      syncDirectory(root)
      if (moved) remove(old,slug,previous,before)
      finished=true
    } catch (error) {
      if (identity(stat(root))!==target || identity(stat(pending))!==lock) conflict()
      if (stagedFile && identity(stat(staged))===identity(stagedFile)) unlinkSync(staged)
      if (folder && identity(stat(dir))===identity(folder)) {
        if (stat(join(dir,'SKILL.md'))) remove(dir,slug,next,after)
        else {
          const marker=join(dir,'.lianxi-owner')
          if (stat(marker)) { checkedFile(marker,after); unlinkSync(marker) }
          rmdirSync(dir)
        }
      }
      if (moved) {
        if (stat(dir)) conflict()
        renameSync(old,dir)
      }
      throw error
    } finally {
      if (identity(stat(root))!==target || identity(stat(pending))!==lock) conflict()
      try {
        if (!readdirSync(pending).length) rmdirSync(pending)
        syncDirectory(root)
      } catch (error) {
        // 末次目录同步仍可能失败。和上层事务失败一样，校验已发布版本后最多补偿一次。
        if (finished && !recovering) {
          if (identity(stat(pending))===lock) rmdirSync(pending)
          change(slug,next,previous,{target,proof:after},true)
        }
        throw error
      }
    }
    return {target,proof:after}
  }

  function apply(slug,previous,next) {
    function run(from,to,prior) {
      try { return change(slug,from,to,prior) }
      catch (error) {
        if (error.message==='skill-conflict' || ['EEXIST','ENOTEMPTY','ELOOP','ENOTDIR'].includes(error.code)) conflict()
        throw Error('skill-storage')
      }
    }
    const installed=run(previous,next)
    return ()=>{run(next,previous,installed)}
  }
  return {apply,inspect}
}
