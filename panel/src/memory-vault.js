// Owner 专属五层记忆与事项管理路由。普通账号、未认证或跨站请求一律拒绝。

const TIERS = new Set(['identity', 'rules', 'knowledge', 'recent', 'archive'])
const AFFAIR_FILTER_STATES = new Set(['all', 'open', 'stale', 'done', 'cancelled'])
const AFFAIR_MUTABLE_STATES = new Set(['open', 'done', 'cancelled'])

function exactKeys(obj, keys) {
  const actual = Object.keys(obj)
  return actual.length === keys.length && keys.every(k => Object.hasOwn(obj, k))
}

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 120
}

function readTurn(params, brain, fail, send) {
  const receipts=brain.turnMemory
  const detail = params.get('view') === 'item'
  const scoped = !detail || params.size > 2
  const names = ['view', ...(detail ? ['id'] : []), ...(scoped ? ['session','turnId','turn','seq'] : [])]
  if (params.size !== names.length || names.some(k => !params.has(k))) return fail(400,'invalid-query')
  const id = params.get('id')
  if (detail && !validId(id)) return fail(400,'invalid-query')
  let scope
  if (scoped) {
    const session = params.get('session'), turnId = params.get('turnId')
    if (![session,turnId].every(x=>x.trim() && x.length<=256) ||
        !['turn','seq'].every(k => /^(0|[1-9]\d*)$/.test(params.get(k)) && Number.isSafeInteger(+params.get(k)))) {
      return fail(400,'invalid-query')
    }
    scope = {session,turnId,turn:+params.get('turn'),seq:+params.get('seq')}
  }
  if (!detail) {
    const artwork=brain.config?.engineEnabled===true && brain.studio?.turnPainting?.(scope)
    return send({ok:true,view:'turn',receipt:receipts?.lookup(scope) ?? null,...(artwork?{artwork}:{})})
  }
  const item = receipts?.item(id,scope)
  return item ? send({ok:true,view:'item',item}) : fail(404,'withdrawn-or-unavailable')
}

function parseIntParam(raw, fallback, min, max) {
  if (raw === null || raw === '') return { ok: true, value: fallback }
  if (!/^\d+$/.test(raw)) return { ok: false }
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n < min || n > max) return { ok: false }
  return { ok: true, value: n }
}

function reasonStatus(reason) {
  if (reason === 'not-found') return 404
  if (reason === 'protected' || reason === 'immutable') return 409
  if (reason === 'bad-request' || reason?.startsWith?.('invalid-')) return 400
  return 500
}

export function registerMemoryVault(ctx, { engine, apiBase, owner, sameOrigin, jsonAction, readJsonBody, sendJson, publishChange }) {
  return ctx.webServer.register({
    kind: 'exact',
    path: `${apiBase}/memory-vault`,
    auth: 'required',
    handler: async (req, res, peer) => {
      const fail = (status, reason) => sendJson(res, status, { ok: false, reason })
      if (!owner(peer) || !sameOrigin(req)) return fail(403, 'forbidden')
      if (!['GET', 'POST'].includes(req.method)) return fail(405, 'method-not-allowed')
      const memory = engine.brain?.memory
      const vault = memory?.vault
      if (!vault || typeof memory.tiers !== 'function' || typeof memory.affairs?.counts !== 'function') {
        return fail(503, 'unsupported')
      }

      function list(view, key, q, limit, offset, preview) {
        const layers = view === 'tiers'
        if (layers ? (key === 'hot' ? !q.trim() : !TIERS.has(key)) : !AFFAIR_FILTER_STATES.has(key)) {
          return fail(400, 'invalid-query')
        }
        try {
          const rows = layers ? vault.list({ tier:key, q, limit, offset, preview })
            : vault.listAffairs({ states:key === 'all' ? undefined : [key], q, limit, offset })
          if (!rows.ok) return fail(reasonStatus(rows.reason), rows.reason)
          return sendJson(res, 200, {
            ok:true, view, [layers ? 'tier' : 'state']:key,
            tiers:memory.tiers(), affairs:memory.affairs.counts(), total:rows.total, items:rows.items,
          })
        } catch { return fail(500, 'storage-error') }
      }

      if (req.method === 'GET') {
        let params
        try { params = new URL(req.url || '/', 'http://localhost').searchParams }
        catch { return fail(400, 'invalid-query') }
        const view = params.get('view') ?? 'tiers'
        if (view === 'turn' || view === 'item') {
          try {
            return readTurn(params,engine.brain,fail,body => sendJson(res,200,body))
          } catch { return fail(500,'storage-error') }
        }
        if (view === 'detail') {
          const tier = params.get('tier'), id = params.get('id')
          if (params.size !== 3 || !TIERS.has(tier) || !validId(id)) return fail(400, 'invalid-query')
          if (typeof vault.detail !== 'function') return fail(503, 'unsupported')
          try {
            const item = vault.detail(tier,id)
            return item ? sendJson(res,200,{ok:true,view,item}) : fail(404,'not-found')
          } catch { return fail(500,'storage-error') }
        }
        if (view !== 'tiers' && view !== 'affairs') return fail(400, 'invalid-query')
        const q = params.get('q') ?? ''
        if (q.length > 100) return fail(400, 'invalid-query')
        const limitP = parseIntParam(params.get('limit'), 25, 1, 50)
        const recent = view === 'tiers' && (!params.has('tier') || params.get('tier') === 'recent')
        const offsetP = parseIntParam(params.get('offset'), 0, 0, recent ? Number.MAX_SAFE_INTEGER : 10000)
        if (!limitP.ok || !offsetP.ok) return fail(400, 'invalid-query')

        const preview = params.get('preview')
        if (preview !== null && (view !== 'tiers' || !['0','1'].includes(preview))) return fail(400,'invalid-query')
        return list(view, view === 'tiers' ? params.get('tier') ?? 'recent' : params.get('state') ?? 'all',
          q, limitP.value, offsetP.value, preview === '1')
      }

      if (!jsonAction(req)) return fail(415, 'json-required')
      let body
      try { body = await readJsonBody(req, 2048) }
      catch (error) { return error?.message === 'too-large' ? fail(413, 'too-large') : fail(400, 'bad-json') }
      if (!owner(peer) || !sameOrigin(req)) return fail(403, 'forbidden')
      if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad-request')

      const { action } = body
      if (action === 'search') {
        const { view, q, limit, offset } = body
        const key = view === 'tiers' ? 'tier' : 'state'
        if (req.url.includes('?') || !['tiers','affairs'].includes(view) ||
            !exactKeys(body, ['action','view',key,'q','limit','offset']) ||
            typeof q !== 'string' || q.length > 100 || !q.isWellFormed() || /[\p{Cc}\p{Cf}]/u.test(q) ||
            !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
            !Number.isSafeInteger(offset) || offset < 0 || (offset > 10000 && body.tier !== 'recent')) {
          return fail(400,'invalid-query')
        }
        return list(view, body[key], q, limit, offset, true)
      }
      let result
      try {
        if (action === 'protect') {
          if (!exactKeys(body, ['action', 'id', 'value']) || !validId(body.id) || typeof body.value !== 'boolean') {
            return fail(400, 'bad-request')
          }
          result = vault.setProtected(body.id, body.value)
        } else if (action === 'withdraw') {
          if (!exactKeys(body, ['action', 'id']) || !validId(body.id)) return fail(400, 'bad-request')
          result = vault.withdraw(body.id)
        } else if (action === 'restore-archive') {
          if (!exactKeys(body, ['action', 'id']) || !validId(body.id)) return fail(400, 'bad-request')
          result = vault.restoreArchive(body.id)
        } else if (action === 'sweep-archive') {
          if (!exactKeys(body, ['action'])) return fail(400, 'bad-request')
          result = vault.sweepArchive()
        } else if (action === 'affair-state') {
          if (!exactKeys(body, ['action', 'id', 'state']) || !validId(body.id) || !AFFAIR_MUTABLE_STATES.has(body.state)) {
            return fail(400, 'bad-request')
          }
          result = vault.setAffairState(body.id, body.state)
        } else {
          return fail(400, 'bad-request')
        }
      } catch {
        return fail(500, 'storage-error')
      }

      if (result?.ok !== true) {
        const reason = typeof result?.reason === 'string' ? result.reason : 'bad-request'
        return fail(reasonStatus(reason), reason)
      }
      publishChange?.('memory')
      return sendJson(res, 200, {
        ok: true,
        action,
        result,
        tiers: memory.tiers(),
        affairs: memory.affairs.counts(),
      })
    },
  })
}
