#!/usr/bin/env node
// 迁移包只恢复到全新的本地数据目录。不得把路径、正文或底层错误写进终端。
import {randomBytes} from 'node:crypto'
import {closeSync,constants,fstatSync,fsyncSync,lstatSync,mkdirSync,mkdtempSync,openSync,
  readdirSync,readSync,realpathSync,renameSync,rmdirSync,rmSync,writeFileSync} from 'node:fs'
import {basename,dirname,join,resolve,sep} from 'node:path'
import {decodeTransfer,MAX_TRANSFER_BYTES,encodeTransfer} from './portable-format.js'

const owner={principal:{kind:'owner'}}
const stat=path=>lstatSync(path,{throwIfNoEntry:false})
const same=(a,b)=>a && b && a.dev===b.dev && a.ino===b.ino
class Refusal extends Error {}
function check(value,reason='verify-failed') {
  if (!value) throw new Refusal(reason)
}

function pathOf(arg) {
  check(arg && !arg.startsWith('-') && !arg.includes('\0') && !arg.split(sep).includes('..'),'invalid-path')
  const path=resolve(arg),parent=dirname(path)
  check(realpathSync.native(parent)===parent,'invalid-path')
  return path
}

function readTransfer(path) {
  const source=stat(path)
  check(source?.isFile() && source.nlink===1 && source.size>0 && source.size<=MAX_TRANSFER_BYTES,'unsafe-input')
  const fd=openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const valid=info=>same(source,info) && info.nlink===1 && info.isFile() &&
      info.size===source.size && info.ctimeMs===source.ctimeMs && info.mtimeMs===source.mtimeMs
    check(valid(fstatSync(fd)),'unsafe-input')
    const bytes=Buffer.alloc(source.size)
    for (let n=0;n<bytes.length;) {
      const read=readSync(fd,bytes,n,bytes.length-n,n)
      check(read>0,'invalid-transfer')
      n+=read
    }
    check(valid(fstatSync(fd)) && valid(stat(path)),'unsafe-input')
    return bytes
  } finally { closeSync(fd) }
}

function destination(path) {
  const parent=dirname(path),info=stat(parent)
  check(!stat(path) && !stat(path+'.backup'),'destination-exists')
  check(info?.isDirectory() && dirname(parent)!==parent && realpathSync.native(parent)===parent &&
    (!process.getuid || info.uid===process.getuid() && !(info.mode & 0o022)),'unsafe-parent')
  check(!path.split(sep).some(p=>p.endsWith('.backup') || p.includes('.broken.')) &&
    !readdirSync(parent).some(p=>p.startsWith(basename(path)+'.broken.')),'unsafe-destination')
  for (let dir=parent;dir!==dirname(dir);dir=dirname(dir)) {
    check(!stat(join(dir,'state.db')) && !stat(join(dir,'.writer.sqlite')),'unsafe-destination')
  }
  return info
}

function addProfile(profiles,row) {
  const {kind,field,value,project,pinned}=row
  const {version}=profiles.view('local',kind,owner)
  const added=profiles.act({scope:'local',kind,version,action:'add',field,value,project},owner)
  check(added.ok,added.reason==='conflict'?'profile-conflict':'profile-rejected')
  const item=added.items.find(p=>p.project===project && p.field===field && p.value===value)
  check(item)
  if (pinned) check(profiles.act({scope:'local',kind,version:added.version,action:'pin',id:item.id,enabled:true},owner).ok)
  return item.id
}

function addPainting(paintings,row) {
  const image=paintings.add({prompt:'迁移资料',b64:row.png,ext:'png',imported:true})
  check(image?.persisted && image.imported && !image.artist,'painting-rejected')
  if (row.favorite) check(paintings.setFavorite(image.id,true,image.version).ok)
  return image.id
}

function verify(brain,records,ids,counts,bytes) {
  const {store,profiles,notebook,paintings}=brain
  check(store.prepare('PRAGMA integrity_check').get().integrity_check==='ok' &&
    !store.prepare('PRAGMA foreign_key_check').get() && brain.audit.verify().ok)
  check(!brain.memory.count() && !brain.experience.snapshot().revision && !brain.config.engineEnabled &&
    !store.prepare("SELECT 1 FROM meta WHERE key LIKE 'secret:%'").get() &&
    store.prepare("SELECT 1 FROM meta WHERE key='audit_secret' AND length(value)=64").get())
  const local=new Map()
  for (const kind of ['user','self','project']) {
    const view=profiles.view('local',kind,owner)
    check(view.ok)
    for (const p of view.items) {
      check(p.origin==='owner' && p.state==='active' && !p.hasSource && !p.cite && !p.canCite)
      local.set(p.id,{type:'profile',kind,project:p.project,field:p.field,value:p.value,pinned:p.pinned})
    }
  }
  check(local.size===counts.profiles && notebook.count()===counts.notes &&
    paintings.count()===counts.paintings && paintings.counts().imported===counts.paintings)
  const recovered=records.map((record,index)=>{
    const id=ids[index],type=record.type
    let row
    if (type==='profile') row=local.get(id)
    else if (type==='note') {
      const item=notebook.read(id)
      check(item?.source==='legacy' && item.kind==='note')
      const {book,title,text,pinned,favorite,at}=item
      row={type,book,title,text,pinned,favorite,at}
    } else {
      const p=paintings.get(id),image=paintings.read(id)
      check(p?.persisted && p.imported && !p.artist && !p.requestId && !p.url && image?.ext==='png')
      row={type,png:image.bytes.toString('base64'),favorite:p.favorite,at:p.at}
    }
    check(row)
    // 文件校验覆盖属性顺序。这里只借用已验证的顺序，值全部取自重开的新库。
    return Object.fromEntries(Object.keys(record).map(key=>[key,row[key]]))
  })
  check(encodeTransfer(recovered).equals(bytes))
}

function syncDirectory(path) {
  if (process.platform==='win32') return
  const fd=openSync(path,'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

async function restore(path,records,counts,bytes) {
  const parent=dirname(path),base=destination(path)
  process.umask(0o077)
  for (const key of Object.keys(process.env)) if (key.startsWith('LIANXI_')) delete process.env[key]
  const {createBrain}=await import('../engine/src/core/brain.js')
  const dataRoot=mkdtempSync(join(parent,'.lianxi-transfer-'))
  const staging=lstatSync(dataRoot)
  let reservation,published=false
  try {
    const config={engineEnabled:false,speakEnabled:false,museEnabled:false,sleepEnabled:false,modelEnabled:false,
      chatAutoConnect:false,modelJudgeEnabled:false,auxJudgeEnabled:false,auxSleepEnabled:false,embedMode:'off',
      stateInjectEnabled:false,selfSenseEnabled:false,archiveRecallEnabled:false,creativeNotesEnabled:false,
      localDrawingEnabled:false,imageEnabled:false,autoEssayEnabled:false,selfEvolutionEnabled:false,
      skillAutoAdoptEnabled:false,skillModelReviewEnabled:false,privateSessionGroups:[],auditEnabled:true,encryptionEnabled:true}
    const exclusive={flag:'wx',mode:0o600,flush:true}
    writeFileSync(join(dataRoot,'config.json'),JSON.stringify(config),exclusive)
    writeFileSync(join(dataRoot,'.credentials.key'),randomBytes(32).toString('hex')+'\n',exclusive)
    const started=Date.now()
    let at=started
    const offline=()=>{throw new Refusal('offline-only')}
    const open=()=>createBrain({dataRoot,now:()=>at,chatFetch:offline,embedFetch:offline,paintFetch:offline,paintLookup:offline})
    const close=brain=>{try{brain.studio.close()}finally{brain.store.close()}}
    const ids=[]
    const brain=open()
    try {
      // 迁入的随笔不由主人署名，也不借用新设备的画笔授权。沿用本子首次恢复通路。
      const pieces=records.filter(row=>row.type==='note').map((row,i)=>({...row,id:'n'+(i+1)}))
      if (pieces.length) check(brain.notebook.loadState({pieces}),'note-rejected')
      let noteIndex=0
      for (const row of records) {
        if (row.type==='note') ids.push(pieces[noteIndex++].id)
        else if (row.type==='profile') ids.push(addProfile(brain.profiles,row))
        else {
          at=row.at
          ids.push(addPainting(brain.paintings,row))
          at=started
        }
      }
    } finally { close(brain) }
    at=started
    const loaded=open()
    try { verify(loaded,records,ids,counts,bytes) } finally { close(loaded) }
    syncDirectory(dataRoot)
    check(same(base,destination(path)) && same(staging,stat(dataRoot)),'destination-changed')
    // POSIX rename 会替换已有空目录。只能替换本次刚独占创建的空占位。
    if (process.platform!=='win32') {
      mkdirSync(path,{mode:0o700})
      reservation=lstatSync(path)
      check(reservation.isDirectory() && same(reservation,stat(path)),'destination-changed')
    }
    renameSync(dataRoot,path)
    published=true
    try { syncDirectory(parent) } catch { throw new Refusal('published-sync-failed') }
  } finally {
    if (!published && same(base,stat(parent))) {
      try {
        if (reservation && same(reservation,stat(path))) rmdirSync(path)
      } finally {
        if (same(staging,stat(dataRoot))) rmSync(dataRoot,{recursive:true})
      }
    }
  }
}

async function main(args) {
  const [action,input,target,confirm]=args
  check((action==='inspect' && args.length===2) ||
    (action==='restore' && args.length===4 && confirm==='--confirm'),'usage')
  const bytes=readTransfer(pathOf(input))
  let records
  try { records=decodeTransfer(bytes) } catch { throw new Refusal('invalid-transfer') }
  const counts={profiles:0,notes:0,paintings:0}
  for (const row of records) counts[row.type+'s']++
  if (action==='restore') await restore(pathOf(target),records,counts,bytes)
  console.log(JSON.stringify(counts))
}

// 插件目录可能由宿主以链接挂载。这里只解析命令入口，输入和目标仍按原路径严格检查。
if (process.argv[1] && stat(process.argv[1]) &&
    realpathSync.native(process.argv[1])===realpathSync.native(import.meta.filename)) {
  try { await main(process.argv.slice(2)) }
  catch (error) {
    console.error(error instanceof Refusal ? error.message : 'transfer-failed')
    process.exitCode=1
  }
}
