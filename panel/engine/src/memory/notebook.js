// src/memory/notebook.js
// 本子 —— 她的记事本（对齐虚穹枢 memory.js 的 notebook）。
//
// 她自己随手记下的话、待办、想法，存在这里，跟「记忆」是两回事：
//   - 记忆：她「经历过、记住」的东西（受治理）
//   - 本子：她「主动写下来」的东西（她想记的，像真的笔记本）
//
// 书名、标题、正文的长度单位和浏览器 maxlength 一致。配额只累计正文。
export const NOTEBOOK_LIMITS = Object.freeze({ pieces:200, totalChars:20000, book:32, title:80, q:120 })
const LIMIT = NOTEBOOK_LIMITS

// 迁移时只建表。首次写入或导入旧快照时才设置编号，删空本子也不清除此标记。
export function ensureNotebookSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notebook_meta(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      next_id INTEGER NOT NULL CHECK(next_id>=1)
    );
    CREATE TABLE IF NOT EXISTS notebook_entries(
      seq INTEGER PRIMARY KEY CHECK(seq>=1),
      book TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL,
      at INTEGER NOT NULL, touched INTEGER NOT NULL,
      pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
      favorite INTEGER NOT NULL CHECK(favorite IN (0,1)),
      version INTEGER NOT NULL CHECK(version>=1),
      source TEXT NOT NULL CHECK(source IN ('owner','lianxi','legacy')),
      kind TEXT NOT NULL CHECK(kind IN ('note','draft'))
    );
  `)
}

const mutable = new Set(['book','title','text','pinned','favorite'])
const authored = p => p.source === 'lianxi'
const validVersion = n => Number.isSafeInteger(n) && n > 0
const seq = id => typeof id === 'string' && /^n[1-9]\d{0,15}$/u.test(id) && Number(id.slice(1)) < Number.MAX_SAFE_INTEGER
  ? Number(id.slice(1)) : 0
const invalid = error => ({ code:'invalid', error })
const conflict = () => ({ code:'conflict', error:'这页已更新，请重新打开后再试' })
const capacity = error => ({ code:'capacity', error })
const object = value => value != null && typeof value === 'object' && !Array.isArray(value)
const chars = rows => rows.reduce((n,p) => n + p.text.length, 0)
const clean = value => typeof value === 'string' && value.isWellFormed() && /[^\s\p{Cf}]/u.test(value)
  && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value) ? value.trim() : ''
const heading = (value, limit) => {
  const s = clean(value)
  return s && s.length <= limit && !/[\t\r\n\u2028\u2029]/u.test(value) ? s : ''
}
const autoTitle = text => Array.from(text.trim().replace(/\s+/gu,' ')).slice(0,12).join('').trimEnd()

function fields({ book = '默认', title = '', text, pinned = false, favorite = false }) {
  const body = clean(text)
  if (!body) return invalid('正文不能为空或包含无效字符')
  if (body.length > LIMIT.totalChars) return capacity('本子字数到上限了')
  const name = heading(book,LIMIT.book)
  if (!name) return invalid('请填写 1 至 32 字的单行书名')
  const caption = title === '' ? autoTitle(body) : heading(title,LIMIT.title)
  if (!caption) return invalid('请填写 1 至 80 字的单行标题')
  if (typeof pinned !== 'boolean' || typeof favorite !== 'boolean') return invalid('置顶和收藏必须为布尔值')
  return { book:name, title:caption, text:body, pinned, favorite }
}

// 没传 store 时保留原有的独立用法。对外始终给副本，调用者修改返回值不能绕过版本检查。
function volatilePages() {
  const pages = new Map()
  let next = 1
  return {
    atomic: fn => fn(),
    all: () => Array.from(pages.values(), p => ({...p})),
    counts: () => {
      let notes = 0, drafts = 0
      for (const p of pages.values()) if (p.source === 'lianxi') p.kind === 'draft' ? drafts++ : notes++
      return { notes, drafts }
    },
    usage: () => ({pieces:pages.size, used:chars([...pages.values()])}),
    get: id => pages.has(id) ? {...pages.get(id)} : null,
    save: p => pages.set(p.id,{...p}),
    drop: id => pages.delete(id),
    next: () => next,
    advance: n => { next = n },
    reset: () => pages.clear(),
  }
}

function storedPages(store) {
  ensureNotebookSchema(store)
  const cursor = store.prepare(`SELECT max(coalesce((SELECT next_id FROM notebook_meta WHERE singleton=1),1),
    coalesce((SELECT max(seq) FROM notebook_entries),0)+1) AS next`)
  const initialized = store.prepare(`SELECT EXISTS(SELECT 1 FROM notebook_meta)
    OR EXISTS(SELECT 1 FROM notebook_entries) AS ready`)
  const advance = store.prepare(`INSERT INTO notebook_meta(singleton,next_id) VALUES(1,?)
    ON CONFLICT(singleton) DO UPDATE SET next_id=max(notebook_meta.next_id,excluded.next_id)`)
  // SQLite length() 按码点计，浏览器 maxlength 按 UTF-16 计。只返回配额数字。
  store.function('notebook_units',{ deterministic:true, directOnly:true }, text => text.length)
  const usage = store.prepare('SELECT count(*) pieces, coalesce(sum(notebook_units(text)),0) used FROM notebook_entries')
  const all = store.prepare('SELECT * FROM notebook_entries ORDER BY seq')
  const tally = store.prepare("SELECT kind, count(*) n FROM notebook_entries WHERE source='lianxi' GROUP BY kind")
  const get = store.prepare('SELECT * FROM notebook_entries WHERE seq=?')
  const insert = store.prepare(`INSERT INTO notebook_entries
    (book,title,text,touched,pinned,favorite,seq,at,version,source,kind) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  const edit = store.prepare(`UPDATE notebook_entries SET book=?,title=?,text=?,touched=?,pinned=?,favorite=?,
    version=version+1 WHERE seq=? AND version=? AND source!='lianxi'`)
  const mark = store.prepare(`UPDATE notebook_entries SET touched=?,pinned=?,favorite=?,version=version+1
    WHERE seq=? AND version=? AND source='lianxi'`)
  const drop = store.prepare('DELETE FROM notebook_entries WHERE seq=? AND version=?')
  const decode = row => {
    if (!row) return null
    const { seq, pinned, favorite, ...p } = row
    return { id:'n'+seq, ...p, pinned:!!pinned, favorite:!!favorite }
  }
  function atomic(fn) {
    // 独立编辑先取得写锁再复核配额与版本；嵌入外层事务时只收回自己的保存点。
    const outer = store.isTransaction === false
    store.exec(outer ? 'BEGIN IMMEDIATE' : 'SAVEPOINT notebook_change')
    try {
      const result = fn()
      store.exec(outer ? 'COMMIT' : 'RELEASE notebook_change')
      return result
    } catch (cause) {
      store.exec(outer ? 'ROLLBACK' : 'ROLLBACK TO notebook_change; RELEASE notebook_change')
      throw cause
    }
  }
  return {
    atomic,
    initialized: () => !!initialized.get().ready,
    next: () => cursor.get().next,
    advance: n => advance.run(n),
    all: () => all.all().map(decode),
    counts() {
      const out = { notes: 0, drafts: 0 }
      for (const row of tally.all()) out[row.kind === 'draft' ? 'drafts' : 'notes'] = row.n
      return out
    },
    usage: () => usage.get(),
    get: id => decode(get.get(seq(id))),
    save(p, oldVersion) {
      if (oldVersion !== undefined && authored(p)) {
        return mark.run(p.touched,+p.pinned,+p.favorite,seq(p.id),oldVersion).changes === 1
      }
      const data = [p.book,p.title,p.text,p.touched,+p.pinned,+p.favorite,seq(p.id)]
      if (oldVersion !== undefined) return edit.run(...data,oldVersion).changes === 1
      insert.run(...data,p.at,p.version,p.source,p.kind)
      return true
    },
    drop: (id, version) => drop.run(seq(id),version).changes === 1,
  }
}

function filtered(rows, filters = {}) {
  if (!object(filters)) return []
  const {book='', q='', favorite=false, kind=''} = filters
  if (typeof book !== 'string' || typeof q !== 'string' || q.length>LIMIT.q ||
      typeof favorite !== 'boolean' || !['','note','draft'].includes(kind)) return []
  const needle = q.trim().toLowerCase()
  return rows.filter(p => (!book || p.book === book) && (!kind || p.kind === kind) && (!favorite || p.favorite)
      && (!needle || [p.book,p.title,p.text].some(s => s.toLowerCase().includes(needle))))
    .sort((a,b) => Number(b.pinned)-Number(a.pinned) || b.touched-a.touched || seq(b.id)-seq(a.id))
}

export function createNotebook({ now = Date.now, store = null, artistKey } = {}) {
  const pages = store ? storedPages(store) : volatilePages()
  const tally = store?.prepare('SELECT count(*) n FROM notebook_entries')
  const count = () => tally ? tally.get().n : pages.all().length
  // 只统计鲢汐署名页的数量，不读取任何正文。
  const authoredCounts = () => pages.counts()
  let pendingImport = null
  const read = id => seq(id) ? pages.get(id) : null
  const list = filters => filtered(pages.all(),filters)
  function snapshot(filters) {
    const rows = pages.all()
    const pieces = filtered(rows,filters)
    return { pieces, count:pieces.length, total:rows.length, totalChars:chars(rows),
      books:[...new Set(rows.map(p => p.book))], limits:LIMIT }
  }

  // 只把剩余额度交给写作模块，不暴露已有页面。
  function remaining() {
    if (pendingImport) return 0
    const {pieces,used} = pages.usage()
    return pieces >= LIMIT.pieces ? 0 : Math.max(0,LIMIT.totalChars-used)
  }

  function change(fn) {
    // 工作室写入还有外层回执事务，不能在其中重试首次导入。只由恢复或快照流程单独重试。
    if (pendingImport) throw new Error('本子旧快照尚未导入')
    return pages.atomic(fn)
  }
  function write(text, options = {}, key) {
    if (!object(options)) return invalid('笔记参数无效')
    const {source='owner', kind='note'} = options
    // 作者权限只随引擎内部调用传递。普通页面、JSON 和旧快照均不能授予该权限。
    const artist = typeof artistKey === 'symbol' && key === artistKey && source === 'lianxi'
    if (!(artist && (kind === 'note' || kind === 'draft')) && !(source === 'owner' && kind === 'note')) {
      return invalid('笔记来源或种类无效')
    }
    const data = fields({...options,text})
    if (data.error) return data
    return change(() => {
      const {pieces,used} = pages.usage()
      if (pieces >= LIMIT.pieces) return capacity('本子写满了')
      if (used+data.text.length > LIMIT.totalChars) return capacity('本子字数到上限了')
      const next = pages.next()
      if (!validVersion(next+1)) return capacity('本子编号已达上限')
      const at = Math.trunc(now())
      const piece = { id:'n'+next, ...data, at, touched:at, version:1, source, kind }
      pages.save(piece)
      pages.advance(next+1)
      return piece
    })
  }

  function update(id, patch, expectedVersion) {
    if (!object(patch) || !Object.keys(patch).length || Object.keys(patch).some(k => !mutable.has(k))) {
      return invalid('只能修改书名、标题、正文、置顶和收藏')
    }
    if (expectedVersion !== undefined && !validVersion(expectedVersion)) return invalid('版本号无效')
    return change(() => {
      const old = read(id)
      if (!old) return null
      if (expectedVersion !== undefined && expectedVersion !== old.version) return conflict()
      if (authored(old)) {
        // 只调整展示属性，不重整鲢汐署名页的书名、标题和正文。混合操作也整体拒绝。
        if (Object.keys(patch).some(k => k !== 'pinned' && k !== 'favorite')) {
          return { code:'read-only', error:'鲢汐署名的内容不可修改' }
        }
        const {pinned=old.pinned, favorite=old.favorite} = patch
        if (typeof pinned !== 'boolean' || typeof favorite !== 'boolean') return invalid('置顶和收藏必须为布尔值')
        const marked = {...old,pinned,favorite,touched:Math.max(old.touched,Math.trunc(now())),version:old.version+1}
        return pages.save(marked,old.version) ? marked : conflict()
      }
      const data = fields({...old,...patch})
      if (data.error) return data
      // 旧版允许编辑页首缩进与尾部换行。仅调整收藏等属性时保留原样。
      if (!Object.hasOwn(patch,'text')) data.text = old.text
      if (chars(pages.all())-old.text.length+data.text.length > LIMIT.totalChars) return capacity('改完超上限')
      const piece = { ...old, ...data, touched:Math.max(old.touched,Math.trunc(now())), version:old.version+1 }
      return pages.save(piece,old.version) ? piece : conflict()
    })
  }

  function edit(id, text, options = {}) {
    if (!object(options)) return invalid('笔记参数无效')
    const {expectedVersion, ...patch} = options
    return update(id,{...patch,text},expectedVersion)
  }

  function remove(id, expectedVersion) {
    if (expectedVersion !== undefined && !validVersion(expectedVersion)) return invalid('版本号无效')
    return change(() => {
      const old = read(id)
      if (!old) return false
      if (expectedVersion !== undefined && expectedVersion !== old.version) return conflict()
      // 即使读到一个只有明细、缺少计数行的旧库，也先保住已分配过的最大编号。
      if (store) pages.advance(pages.next())
      return pages.drop(id,old.version) || conflict()
    })
  }

  function state() {
    // SQLite 已是唯一恢复来源，周期快照不再重复收录私人正文。
    if (pendingImport) finishImport()
    const nextId = pages.next()
    return store ? { stored:true, nextId } : { pieces:pages.all(), nextId, format:1 }
  }

  // 写入中断后只重试先前校验过的这一批，不能让后来的空快照顶替它。
  function finishImport() {
    const {saved,nextId} = pendingImport
    const imported = pages.atomic(() => {
      if (store && pages.initialized()) return false
      if (!store) pages.reset()
      for (const p of saved.values()) pages.save(p)
      pages.advance(nextId)
      return true
    })
    pendingImport = null
    return imported
  }

  function loadState(s) {
    if (pendingImport) return finishImport()
    if (!object(s) || !Array.isArray(s.pieces) || (store && pages.initialized())) return false
    const saved = new Map()
    let nextId = validVersion(s.nextId) ? s.nextId : 1
    let used = 0
    for (const p of s.pieces) {
      if (!object(p) || !seq(p.id) || saved.has(p.id) || !clean(p.text)) continue
      if (used+p.text.length > LIMIT.totalChars) continue
      const at = Number.isSafeInteger(p.at) ? p.at : 0
      const touched = Number.isSafeInteger(p.touched) ? Math.max(at,p.touched) : at
      const local = !store && s.format === 1
      saved.set(p.id, {
        id:p.id, book:heading(p.book,LIMIT.book) || '默认',
        title:heading(p.title,LIMIT.title) || autoTitle(p.text), text:p.text, at, touched,
        pinned:p.pinned === true, favorite:p.favorite === true,
        version:local && validVersion(p.version) ? p.version : 1,
        source:local && p.source === 'owner' ? 'owner' : 'legacy',
        kind:local && p.kind==='draft' ? 'draft' : 'note',
      })
      used += p.text.length
      nextId = Math.max(nextId,seq(p.id)+1)
      if (saved.size === LIMIT.pieces) break
    }
    if (s.pieces.length && !saved.size) return false
    pendingImport = {saved,nextId}
    return finishImport()
  }

  return { write, read, edit, update, remove, list, snapshot, state, loadState, count, authoredCounts, remaining }
}
