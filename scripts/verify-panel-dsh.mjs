#!/usr/bin/env node
// Optional offline check of the panel entry points against an installed DSH.
// No server, engine, account, browser, package manager, or provider is started.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  root: { type: 'string' }, panel: { type: 'string' }, help: { type: 'boolean', short: 'h' },
} })
if (values.help || !values.root) {
  console.log('Usage: node scripts/verify-panel-dsh.mjs --root <DSH package directory> [--panel <panel package directory>]')
  process.exit(values.help ? 0 : 1)
}
const panel = resolve(values.panel ?? join(import.meta.dirname, '..', 'panel'))
const dsh = resolve(values.root, 'package.json')
const manifest = path => JSON.parse(readFileSync(path, 'utf8'))
assert.equal(manifest(dsh).name, '@deepseek-ai/dsh')
const packageId = manifest(join(panel, 'package.json')).name
assert.equal(packageId, '@local/lianxi-panel')
const { Context, resolveConfig } = await import(pathToFileURL(createRequire(dsh).resolve('@deepseek-ai/cordis')))

await test('Cordis resolves defaults and overrides in a fresh profile', async () => {
  // Do not let a developer profile or checkout dependency mask a broken fallback.
  const root = mkdtempSync(join(tmpdir(), 'lianxi-panel-contract-'))
  const cwd = process.cwd()
  const env = process.env
  try {
    process.chdir(root)
    process.env = { HOME: root, DSH_HOME: join(root, '.dsh') }
    cpSync(join(panel, 'package.json'), join(root, 'package.json'))
    cpSync(join(panel, 'src'), join(root, 'src'), { recursive: true })
    const plugin = await import(pathToFileURL(join(root, 'src', 'index.js')))
    assert.deepEqual(resolveConfig(plugin, {}), { engineRoot: '', dataRoot: '' })
    const config = { engineRoot: 'fixture-engine', dataRoot: 'fixture-data' }
    assert.deepEqual(resolveConfig(plugin, { ...config }), config)
  } finally {
    process.env = env
    process.chdir(cwd)
    rmSync(root, { recursive: true, force: true })
  }
})

await test('DSH client exposes one Lianxi entry with an internal view switcher', async () => {
  let registration
  const window = { __ModuleLoader__: { load: entry => { registration = entry } } }
  new Function('window', 'document', readFileSync(join(panel, 'client.js'), 'utf8'))(window, undefined)
  assert.equal(registration.id, packageId)
  const plugin = registration.factory(name => {
    assert.equal(name, 'react')
    // Stop at the shell boundary. No component effects or network requests run.
    return { createElement: (type, props, ...children) => ({ type, props, children }) }
  })
  const main = new Map()
  const nav = new Set()
  const guides = []
  const ctx = new Context()
  // A sibling plugin is essential. Services provided on the root itself may be
  // readable by descendants even when their own inject declaration is missing.
  const services = ctx.plugin(scope => {
    scope.provide('locale', { bind: () => key => key, register() {} })
    scope.provide('sidebarRightTabs', { register({ guide }) { if (guide) guides.push(...guide) } })
    scope.provide('slots', {
      inject: (_name, register) => register(),
      register({ name, id, key }, component) {
        if (name === 'sidebar.panellist') nav.add(id)
        if (name === 'main') main.set(key, component)
      },
    })
  })
  let client
  try {
    await services
    client = ctx.plugin(plugin)
    await client
    const id = packageId + '#nav-status'
    assert.deepEqual([...nav], [id])
    assert.deepEqual([...main.keys()], [id])
    assert.deepEqual(guides.map(g => g.id), ['status'])
    const frame = main.get(id)({})
    assert.equal(frame.props['data-lianxi-main'], id)
    assert.equal(typeof frame.children[0].type, 'function')
  } finally {
    await client?.dispose()
    await services.dispose()
  }
})
