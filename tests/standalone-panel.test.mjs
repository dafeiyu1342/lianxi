// tests/standalone-panel.test.mjs —— 面板独立包验收测试。
// 用临时目录复制 panel（排除依赖和运行数据）并隔离根 engine 与宿主环境变量，
// 验证无兄弟目录时面板入口可加载、定位到内嵌引擎、用临时数据启停一次且无舞台，不触碰真实用户数据。

import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { CLIPS, clipName } from '../panel/src/portrait/clips.js'
import { requestBrief } from '../integrations/dsh/lianxi-request.mjs'

const PANEL_SRC = join(import.meta.dirname, '..', 'panel')

test('请求级参考只处理可验证的鲢汐动态段，保留用户引文、系统头、工具配对与压缩摘要', () => {
  const old = { name:'lianxi:cognition', text:'旧动态正文' }
  const other = { name:'other', text:'原插件指引 {{literal}} </system-reminder>' }
  const snapshot = sections => ({
    role:'user', id:'snapshot', source:{ kind:'runtime-context', form:'snapshot', sections },
    content:[{ type:'text', text:'<system-reminder>\nThe following information describes your current session:\n\n'
      + sections.map(s => s.text).join('\n\n').replaceAll('</system-reminder>', '<\\/system-reminder>') + '\n</system-reminder>' }],
  })
  const single = snapshot([old]), mixed = snapshot([old, other])
  const user = { ...single, source:{ kind:'user' } }
  const unchanged = [
    { role:'system', content:single.content }, user,
    { role:'user', source:{ kind:'user' }, content:[{ type:'text', text:'Memory\n[User 2026-02-09] "用户引用的内容"' }] },
    { ...single, source:{ kind:'compact-checkpoint' } },
    { ...single, source:{ kind:'runtime-context' } },
    { ...mixed, content:[{ type:'text', text:'内容和来源不匹配' }] },
    { role:'assistant', content:[{ type:'tool-call', id:'t' }] },
    { role:'tool', toolCallId:'t', content:single.content },
  ]
  const messages = Object.freeze([...unchanged, single, mixed])
  const before = structuredClone(messages)
  const request = requestBrief('a')
  request.slot.accept('b', '不属于这个会话')
  assert.deepEqual(request.project(messages), [...unchanged, snapshot([other])])
  assert.equal(request.project(unchanged), unchanged)
  request.slot.accept('a', 'Memory\n[User 2026-02-09] "原文</system-reminder>"')
  request.slot.accept('a', '不能出现第二份')
  const result = request.project(messages)
  for (const [i, message] of unchanged.entries()) assert.equal(result[i], message)
  assert.deepEqual(result.slice(unchanged.length), [
    snapshot([other]),
    { role:'user', content:[{ type:'text', text:'<system-reminder>\nMemory\n[User 2026-02-09] "原文<\\/system-reminder>"\n</system-reminder>' }] },
  ])
  const empty = requestBrief('a')
  empty.slot.accept('a', '')
  assert.deepEqual(empty.project(messages), [...unchanged, snapshot([other])])
  assert.deepEqual(messages, before)
})

const EXCLUDED_DIRS = new Set(['node_modules', '.git', '.npm', '.cache', '.venv', '__pycache__', 'snapshots', 'paintings', 'backups'])
const EXCLUDED_FILE_RE = /(?:\.sqlite(?:-(?:wal|shm))?|\.db(?:-(?:wal|shm))?|\.log|^\.DS_Store)$/i

function shouldCopy(src) {
  const rel = relative(PANEL_SRC, src)
  if (!rel) return true
  const parts = rel.split(sep)
  if (parts.some((p) => EXCLUDED_DIRS.has(p))) return false
  const name = basename(src)
  if (name === 'config.json' || EXCLUDED_FILE_RE.test(name)) return false
  return true
}

function makeStandalonePanel() {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-standalone-'))
  const bundleParent = join(root, 'bundle #鲢汐')
  const panelDir = join(bundleParent, 'panel')
  const cwd = join(root, 'empty-cwd')
  const home = join(root, 'fake-home')
  const dataDir = join(root, 'data')
  mkdirSync(bundleParent, { recursive: true })
  mkdirSync(cwd, { recursive: true })
  mkdirSync(home, { recursive: true })
  mkdirSync(dataDir, { recursive: true })
  cpSync(PANEL_SRC, panelDir, { recursive: true, filter: shouldCopy })
  return {
    root,
    bundleParent,
    panelDir,
    cwd,
    home,
    dataDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function isolatedEnv({ home, dataRoot = null } = {}) {
  const env = { ...process.env }
  for (const key of ['LIANXI_ENGINE_ROOT', 'LIANXI_DATA_ROOT', 'DSH_PROFILE', 'DSH_PROFILE_ROOT', 'LIANXI_PROFILE_ROOT']) {
    delete env[key]
  }
  env.HOME = home
  env.USERPROFILE = home
  env.DSH_HOME = join(home, '.dsh')
  if (dataRoot !== null) env.LIANXI_DATA_ROOT = dataRoot
  return env
}

function runIsolated(script, { cwd, env }) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 20_000,
  })
}

function assertExclusiveLockReleased(dir) {
  const lockFile = join(dir, '.writer.sqlite')
  assert.equal(existsSync(lockFile), true, `锁文件应存在：${lockFile}`)
  const db = new DatabaseSync(lockFile)
  try {
    db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
    db.exec('ROLLBACK')
  } finally {
    db.close()
  }
}

test('独立包布局：复制 panel 排除依赖与运行数据，隔离兄弟目录且无舞台目录', () => {
  const env = makeStandalonePanel()
  try {
    // 隔离确认：同级没有 engine/ 或 repo/，工作目录也没有 lianxi-engine-src/
    assert.equal(existsSync(join(env.bundleParent, 'engine')), false)
    assert.equal(existsSync(join(env.bundleParent, 'repo')), false)
    assert.equal(existsSync(join(env.cwd, 'lianxi-engine-src')), false)
    assert.equal(existsSync(join(env.panelDir, 'node_modules')), false)
    assert.equal(existsSync(join(env.panelDir, 'engine', 'node_modules')), false)

    // 入口与内嵌引擎清单核实
    const pkg = JSON.parse(readFileSync(join(env.panelDir, 'package.json'), 'utf8'))
    assert.equal(pkg.exports['.'], './src/index.js')
    assert.equal(pkg.exports['./client'], './client.js')
    assert.equal(pkg.exports['./package.json'], './package.json')
    assert.ok(pkg.files.includes('src') && pkg.files.includes('engine'))
    assert.equal(existsSync(join(env.panelDir, 'src', 'index.js')), true)
    assert.equal(existsSync(join(env.panelDir, 'client.js')), true)
    assert.equal(existsSync(join(env.panelDir, 'cordis.patch.yml')), true)
    assert.equal(existsSync(join(env.panelDir, 'engine', 'src', 'index.js')), true)

    // 内嵌引擎零依赖且无舞台源码目录
    const enginePkg = JSON.parse(readFileSync(join(env.panelDir, 'engine', 'package.json'), 'utf8'))
    assert.deepEqual(enginePkg.dependencies || {}, {})
    assert.equal(enginePkg.optionalDependencies, undefined)
    assert.equal(existsSync(join(env.panelDir, 'engine', 'src', 'stage')), false, '独立包内嵌引擎不应包含 stage 目录')
  } finally {
    env.cleanup()
  }
})

test('npm 交付清单只含十张指定原画、已审核短片、动画与运行时，排除测试和开发机文件', () => {
  const env = makeStandalonePanel()
  try {
    // 使用 npm 的实际打包规则，验证嵌套的 .npmignore 不会误排引擎或把开发数据装进包。
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const result = spawnSync(npm, ['pack', '--dry-run', '--ignore-scripts', '--json', '--offline'], {
      cwd: env.panelDir,
      env: { ...isolatedEnv(env), npm_config_cache: join(env.root, 'npm-cache') },
      encoding: 'utf8',
      timeout: 30_000,
    })
    assert.equal(result.status, 0, result.stderr || result.error?.message)
    const [archive] = JSON.parse(result.stdout)
    const paths = new Set(archive.files.map((item) => item.path))
    for (const name of ['package.json', 'client.js', 'icon.svg', 'src/index.js', 'src/lianxi-request.mjs', 'cordis.patch.yml',
      'locale/zh.json', 'locale/en.json', 'engine/src/index.js', 'engine/package.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
      'docs/DETAIL.md', 'docs/images/now.jpg', 'docs/images/mobile.jpg']) {
      assert.ok(paths.has(name), name)
    }
    for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
      assert.deepEqual(readFileSync(join(env.panelDir, file)), readFileSync(join(PANEL_SRC, '..', file)), file)
    }
    const ids = ['01', '02', '03', '05', '06', '07', '08', '09', '10', '11']
    const art = [...paths].filter(path => /^art\/[^/]+\.(?:jpe?g|png|webp)$/i.test(path)).sort()
    assert.deepEqual(art, ids.map(id => 'art/' + id + '.jpg'))
    assert.deepEqual([...paths].filter(p => p.startsWith('art/posters/')).sort(), ids.map(id => 'art/posters/' + id + '.jpg'))
    assert.ok(![...paths].some(path => /^art\/(?:clips\/)?04\./i.test(path)), '已移除场景不得进入安装包')
    for (const name of ['actor', 'paint', 'raster', 'rig', 'scenery', 'clips']) assert.ok(paths.has('src/portrait/' + name + '.js'), name)
    assert.ok(paths.has('src/portrait-video.js'))
    assert.ok(paths.has('src/web-search.js'))
    assert.ok(paths.has('src/memory-vault.js'))
    assert.deepEqual(Object.keys(CLIPS).sort(), ids)
    assert.equal(new Set(Object.values(CLIPS).map(c => c.video)).size, ids.length, '每个场景应有独立成片')
    const approved = Object.keys(CLIPS).map(id => 'art/clips/' + id + '.mp4')
    assert.deepEqual([...paths].filter(path => /\.mp4$/i.test(path)).sort(), approved.sort())
    const hash = path => createHash('sha256').update(readFileSync(join(env.panelDir, path))).digest('hex')
    for (const [id, entry] of Object.entries(CLIPS)) {
      assert.ok(ids.includes(id), '短片必须对应现有原画')
      assert.ok(clipName(id))
      assert.equal(hash('art/' + id + '.jpg'), entry.image, id + ' 原画发生变化，请重新核对人物')
      assert.equal(hash('art/clips/' + id + '.mp4'), entry.video, id + ' 视频与审核记录不一致')
      assert.equal(hash('art/posters/' + id + '.jpg'), entry.poster, id + ' 首帧与审核记录不一致')
      const video = readFileSync(join(env.panelDir, 'art/clips', id + '.mp4'))
      assert.ok(video.length > 0 && video.length <= 8 * 1024 * 1024)
      const start = video.indexOf('moov'), end = video.indexOf('mdat')
      assert.equal(video.toString('ascii',4,8), 'ftyp')
      assert.ok(start >= 8 && start < end, id + ' 元数据应位于媒体数据之前')
      const movie = video.subarray(start, end)
      assert.ok(movie.includes('avc1') && movie.includes('vide') && !movie.includes('soun'), id + ' 必须为静音 H.264')
      const track = movie.indexOf('tkhd')
      assert.ok(track >= 4)
      const trackEnd = track - 4 + movie.readUInt32BE(track - 4)
      assert.deepEqual([movie.readUInt32BE(trackEnd-8) / 65536, movie.readUInt32BE(trackEnd-4) / 65536],
        [entry.width, entry.height], id + ' 短片宽高与播放清单一致')
    }
    for (const file of paths) {
      assert.doesNotMatch(file, /(?:^|\/)(?:node_modules|test|scripts|snapshots|backups|paintings)\/|\.test\.m?js$|(?:^|\/)config\.json$|\.(?:sqlite|db|log)$/)
      if (file.startsWith('engine/')) assert.match(file, /^engine\/(?:src\/.*\.js|package\.json)$/)
    }
  } finally {
    env.cleanup()
  }
})

test('插件头像内嵌同一份 PNG，介绍图在仓库和安装包中均可离线读取', () => {
  const file = name => readFileSync(join(PANEL_SRC, name))
  const avatar = file('../assets/icon-180.png')
  assert.equal(avatar.toString('hex',0,8),'89504e470d0a1a0a')
  assert.equal(avatar.readUInt32BE(16),180)
  assert.equal(avatar.readUInt32BE(20),180)
  const iconPath = JSON.parse(file('package.json')).exports['./icon']
  const icon = file(iconPath)
  assert.ok(icon.length <= 256 * 1024)
  const inline = icon.toString().match(/xlink:href="data:image\/png;base64,([^"]+)"/)
  assert.ok(inline)
  assert.deepEqual(Buffer.from(inline[1],'base64'),avatar)
  const intro = file('../README.md').toString()
  for (const locale of ['zh','en']) {
    const { meta } = JSON.parse(file('locale/' + locale + '.json'))
    assert.ok(meta.description.trim())
    const images = [...file(meta.detail).toString().matchAll(/!\[([^\]]+)\]\(\.\/(images\/[^)]+\.jpg)\)/g)]
    assert.equal(images.length,2)
    for (const [,alt,path] of images) {
      assert.ok(alt.length > 3 && !path.includes('..'))
      const data = file('docs/' + path)
      assert.equal(data.readUInt16BE(),0xffd8)
      assert.ok(data.length < 5 * 1024 * 1024)
      assert.ok(intro.includes('(panel/docs/' + path + ')'))
    }
  }
})

test('市场支持从 Git 地址读取头像，安装目标不可引用可移动分支', () => {
  const read = name => JSON.parse(readFileSync(join(PANEL_SRC,name),'utf8'))
  const pkg = read('package.json')
  const plugin = read('../index.json').plugins.find(p => p.name === pkg.name)
  assert.ok(plugin)
  const icon = plugin.icon.match(/^data:image\/webp;base64,([A-Za-z0-9+/]+=*)$/)
  assert.ok(icon, 'Git 类型的索引不支持相对图标路径')
  const bytes = Buffer.from(icon[1],'base64')
  assert.ok(bytes.length > 12 && bytes.length <= 32 * 1024)
  assert.equal(bytes.toString('ascii',0,4),'RIFF')
  assert.equal(bytes.toString('ascii',8,12),'WEBP')
  assert.equal(bytes.readUInt32LE(4) + 8,bytes.length)
  assert.ok(plugin.versions.length)
  assert.equal(new Set(plugin.versions.map(v => v.version)).size, plugin.versions.length)
  for (const { source } of plugin.versions) {
    if (source.type !== 'git') continue
    assert.match(source.commit,/^[a-f0-9]{40}$/)
    assert.equal(source.path,'panel')
  }
  for (const lang of ['zh','en']) {
    assert.equal(plugin.description[lang],read('locale/' + lang + '.json').meta.description)
  }
})

test('独立包入口：无兄弟目录时自动定位内嵌引擎，用临时数据启动一次、响应状态并干净关闭且无舞台', () => {
  const env = makeStandalonePanel()
  try {
    const script = `
      import assert from 'node:assert/strict'
      import { join } from 'node:path'
      import { pathToFileURL } from 'node:url'

      const panelDir = ${JSON.stringify(env.panelDir)}
      const dataDir = ${JSON.stringify(env.dataDir)}
      const expectedEngine = join(panelDir, 'engine')

      const { defaultEngineRoot } = await import(pathToFileURL(join(panelDir, 'src/engine.js')).href)
      assert.equal(defaultEngineRoot({ cwd: process.cwd() }), expectedEngine)

      const mod = await import(pathToFileURL(join(panelDir, 'src/index.js')).href)
      assert.equal(typeof mod.apply, 'function')
      // 真实 Cordis 只读取 validate 的 value。直接传原配置会掩盖插件启动失败。
      const validate = (raw) => mod.Config['~standard'].validate(raw)
      assert.deepEqual(validate({}).value, { engineRoot: '', dataRoot: '' })
      assert.deepEqual(validate(undefined).value, { engineRoot: '', dataRoot: '' })
      assert.ok(validate({ dataRoot: 42 }).issues?.length)
      const config = validate({ dataRoot: dataDir }).value
      assert.deepEqual(config, { engineRoot: '', dataRoot: dataDir })

      const routes = new Map()
      const listeners = {}
      const sections = []
      const cleanups = []
      const warnings = []
      const ctx = {
        logger: { warn: (m) => warnings.push(String(m)) },
        effect: (fn) => {
          const dispose = fn()
          if (typeof dispose === 'function') cleanups.push(dispose)
        },
        on: (evt, fn) => {
          (listeners[evt] ??= []).push(fn)
          return () => {
            const list = listeners[evt] || []
            const i = list.indexOf(fn)
            if (i >= 0) list.splice(i, 1)
          }
        },
        agents: { list: () => [] },
        webServer: {
          register: (route) => {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        systemPrompt: {
          section: (s) => {
            sections.push(s)
            return () => {
              const i = sections.indexOf(s)
              if (i >= 0) sections.splice(i, 1)
            }
          },
        },
      }

      // 登记中断后，宿主只能回收已经登记过的资源。原目录应能直接重载。
      const interruptedCatalog = { ...ctx, on(type, fn) {
        if (type === 'llm/models-updated') throw Error('catalog interrupted')
        return ctx.on(type, fn)
      } }
      await assert.rejects(mod.apply(interruptedCatalog, config), /catalog interrupted/)
      for (const release of cleanups.splice(0).reverse()) await release()
      assert.equal(listeners['llm/adapters-updated'].length, 0)
      const interrupted = { ...ctx, webServer: { register(route) {
        if (route.path === mod.API_BASE + '/studio') throw Error('registration interrupted')
        return ctx.webServer.register(route)
      } } }
      await assert.rejects(mod.apply(interrupted, config), /registration interrupted/)
      for (const release of cleanups.splice(0).reverse()) await release()
      assert.equal(routes.size, 0)
      assert.equal(sections.length, 0)
      try {
        await mod.apply(ctx, config)
        assert.deepEqual(warnings, [], '独立包加载内嵌引擎不应产生告警: ' + warnings.join('; '))
        assert.deepEqual(sections.map(s => s.name).sort(),
          [mod.SECTION_NAME, 'lianxi:cognition-rules', 'lianxi:perspective'])
        const hint = sections.find(s => s.name === 'lianxi:perspective')
        assert.equal(hint.interpolate, false)
        assert.equal(hint.text(), '', '旧宿主默认不输出换位提示')
        assert.equal(typeof sections.find(s => s.name === mod.SECTION_NAME)?.text, 'function')
        assert.equal(typeof sections.find(s => s.name === 'lianxi:cognition-rules')?.text, 'string')

        const statusRoute = routes.get(mod.API_BASE + '/status')
        assert.ok(statusRoute && typeof statusRoute.resource === 'function')
        const res0 = await statusRoute.resource()
        assert.equal(res0.status, 200)
        const body0 = await res0.json()
        assert.equal(body0.ok, true)
        assert.equal(Object.prototype.hasOwnProperty.call(body0.status, 'stage'), false, '状态快照不应包含 stage')
        assert.equal(body0.status.stage, undefined)
        assert.equal(typeof body0.status.experience, 'object')
        assert.equal(body0.status.experience.revision, 0)

        // 触发一次真人消息，验证经历推进且依然无舞台
        for (const fn of listeners['session/event'] || []) {
          await fn({ id: 'win-standalone' }, {
            type: 'user/message',
            data: { source: { kind: 'user' }, content: [{ type: 'text', text: '今天状态挺好' }] },
          })
        }
        let body1 = body0
        const deadline = Date.now() + 3000
        while (Date.now() < deadline) {
          const r = await statusRoute.resource()
          body1 = await r.json()
          if (body1.status?.experience?.revision >= 1) break
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        assert.ok(body1.status.experience.revision >= 1, '真人消息应推进 experience.revision')
        assert.equal(Object.prototype.hasOwnProperty.call(body1.status, 'stage'), false)
      } finally {
        for (let i = cleanups.length - 1; i >= 0; i--) await cleanups[i]()
      }

      console.log(JSON.stringify({ ok: true, routesLeft: routes.size, sectionsLeft: sections.length }))
    `
    const run = runIsolated(script, { cwd: env.cwd, env: isolatedEnv({ home: env.home }) })
    assert.equal(run.signal, null, `子进程不应超时或被信号终止（可能残留定时器）：stderr=${run.stderr}`)
    assert.equal(run.status, 0, `独立包启动/关闭失败：\nstdout=${run.stdout}\nstderr=${run.stderr}`)
    const out = JSON.parse(run.stdout.trim().split('\n').pop())
    assert.equal(out.ok, true)
    assert.equal(out.routesLeft, 0)
    assert.equal(out.sectionsLeft, 0)

    // 验证数据只落在临时目录、未触碰默认用户目录，且独占锁已释放
    assert.equal(existsSync(join(env.dataDir, 'config.json')), true)
    assert.equal(existsSync(join(env.dataDir, 'state.db')), true)
    assert.equal(existsSync(join(env.home, '.lianxi-engine')), false, '显式传入临时 dataRoot 时不得创建默认用户目录')
    assertExclusiveLockReleased(env.dataDir)
  } finally {
    env.cleanup()
  }
})

test('独立包 EngineHost：未传 engineRoot 时锁定包内引擎，brain 无 stage/step 且关闭释放锁', () => {
  const env = makeStandalonePanel()
  try {
    const script = `
      import assert from 'node:assert/strict'
      import { join } from 'node:path'
      import { pathToFileURL } from 'node:url'

      const panelDir = ${JSON.stringify(env.panelDir)}
      const dataDir = ${JSON.stringify(env.dataDir)}
      const { EngineHost } = await import(pathToFileURL(join(panelDir, 'src/engine.js')).href)

      const host = new EngineHost({ dataRoot: dataDir })
      assert.equal(host.engineRoot, join(panelDir, 'engine'))
      assert.equal(host.enginePresent, true)
      await host.start()
      try {
        assert.equal(host.error, null)
        assert.ok(host.brain !== null)
        assert.equal(host.brain.stage, undefined, 'brain 不应暴露 stage')
        assert.equal(host.brain.step, undefined, 'brain 不应暴露 step')
        const st = host.status()
        assert.equal(st.stage, undefined)
        assert.equal(Object.prototype.hasOwnProperty.call(st, 'stage'), false)
        assert.equal(st.experience.revision, 0)
      } finally {
        host.stop()
      }
      console.log('HOST_OK')
    `
    const run = runIsolated(script, { cwd: env.cwd, env: isolatedEnv({ home: env.home }) })
    assert.equal(run.signal, null, `子进程不应卡住：stderr=${run.stderr}`)
    assert.equal(run.status, 0, `EngineHost 启停失败：\nstdout=${run.stdout}\nstderr=${run.stderr}`)
    assert.match(run.stdout, /HOST_OK/)
    assert.equal(existsSync(join(env.dataDir, 'state.db')), true)
    assert.equal(existsSync(join(env.home, '.lianxi-engine')), false)
    assertExclusiveLockReleased(env.dataDir)
  } finally {
    env.cleanup()
  }
})

test('默认数据目录隔离：未传 dataRoot 时落盘到隔离 HOME 下的临时目录，不触碰真实用户目录', () => {
  const env = makeStandalonePanel()
  try {
    const script = `
      import assert from 'node:assert/strict'
      import { join } from 'node:path'
      import { pathToFileURL } from 'node:url'

      const panelDir = ${JSON.stringify(env.panelDir)}
      const mod = await import(pathToFileURL(join(panelDir, 'src/index.js')).href)
      const routes = new Map()
      const cleanups = []
      const ctx = {
        logger: { warn: () => {} },
        effect: (fn) => {
          const dispose = fn()
          if (typeof dispose === 'function') cleanups.push(dispose)
        },
        on: () => () => {},
        agents: { list: () => [] },
        webServer: {
          register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) },
        },
      }
      try {
        await mod.apply(ctx, { engineRoot: '', dataRoot: '' })
        const res = await routes.get(mod.API_BASE + '/status').resource()
        assert.equal(res.status, 200)
        const body = await res.json()
        assert.equal(body.ok, true)
        assert.equal(body.status.stage, undefined)
      } finally {
        for (let i = cleanups.length - 1; i >= 0; i--) cleanups[i]()
      }
      console.log('DEFAULT_HOME_OK')
    `
    const run = runIsolated(script, { cwd: env.cwd, env: isolatedEnv({ home: env.home }) })
    assert.equal(run.signal, null, `子进程不应卡住：stderr=${run.stderr}`)
    assert.equal(run.status, 0, `默认数据目录隔离失败：\nstdout=${run.stdout}\nstderr=${run.stderr}`)
    assert.match(run.stdout, /DEFAULT_HOME_OK/)

    const isolatedDefaultData = join(env.home, '.lianxi-engine')
    assert.equal(existsSync(join(isolatedDefaultData, 'config.json')), true)
    assert.equal(existsSync(join(isolatedDefaultData, 'state.db')), true)
    assertExclusiveLockReleased(isolatedDefaultData)
  } finally {
    env.cleanup()
  }
})

test('宿主只读取插件入口时无需提前找到内嵌引擎',async t=>{
  const root=mkdtempSync(join(tmpdir(),'panel-entry-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  cpSync(join(PANEL_SRC,'package.json'),join(root,'package.json'))
  cpSync(join(PANEL_SRC,'src'),join(root,'src'),{recursive:true})
  const entry=await import(join(root,'src/index.js'))
  assert.equal(typeof entry.apply,'function')
  assert.equal(existsSync(join(root,'engine')),false)
})
