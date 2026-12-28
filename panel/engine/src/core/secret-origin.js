import { getMeta, setMeta } from './store.js'
import { getSecret, maskSecret, setSecret } from './credentials.js'

// 凭据最小授权范围是 HTTP(S) 同源地址。只有明确的空端点才采用该通道自己的默认值。
export function secretOrigin(endpoint, defaultEndpoint) {
  if (endpoint != null && typeof endpoint !== 'string') return null
  if (typeof endpoint === 'string' && /[\u0000-\u001f\u007f]/u.test(endpoint)) return null
  const value = endpoint?.trim() ? endpoint : defaultEndpoint
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f\\]/u.test(value)) return null
  const raw = value.trim()
  if (!/^https?:\/\/[^\s/?#@]+(?:[/?#]|$)/iu.test(raw) || /\s/u.test(raw)) return null
  const parsed = URL.parse(raw)
  return parsed && !parsed.username && !parsed.password ? parsed.origin : null
}

const binding = name => 'secret-origin:' + name
const validOrigin = origin => typeof origin === 'string' && !!origin && secretOrigin(origin) === origin

// 只在启动且旧密钥确有存量时执行。无法确定旧目的地，写空标记，换址或重启都不能将其重新归属。
export function ensureSecretOrigin(store, name, origin) {
  const key = binding(name)
  if (getMeta(store,key)!==null || !store.prepare("SELECT 1 FROM meta WHERE key=? AND value<>''").get('secret:'+name)) return
  const scope = validOrigin(origin) ? origin : ''
  store.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES (?,?)').run(key,scope)
  if (getMeta(store,key)!==scope) throw Error('secret-save-failed')
}

// 仅新版本明确先存后配的两类空地址允许一次配对。升级时的来源不明标记永不配对。
const pending = (name,origin) => (name === 'image' || name === 'embed') && origin === 'pending'
export function bindPendingSecret(store, name, origin) {
  const key = binding(name)
  if (!validOrigin(origin) || getMeta(store,key)!=='pending') return
  store.prepare("UPDATE meta SET value=? WHERE key=? AND value='pending'").run(origin,key)
  if (getMeta(store,key)!==origin) throw Error('secret-save-failed')
}

function stored(store, name) {
  const value = getSecret(store, name)
  return name === 'main' && value === 'auth-via-header-or-host' ? null : value
}

export function boundSecret(store, name, origin) {
  if (!validOrigin(origin) || getMeta(store, binding(name)) !== origin) return null
  return stored(store, name)
}

export function boundState(store, name, origin) {
  const value = stored(store, name)
  if (!value) return { configured:false, masked:null }
  if ((!validOrigin(origin) && !pending(name,origin)) || getMeta(store, binding(name)) !== origin) {
    return { configured:false, masked:null, mismatch:true }
  }
  return { configured:true, masked:maskSecret(value) }
}

// 可嵌入宿主已有的配置事务。失败时保留旧密钥和旧归属，不允许半次更新。
export function saveBoundSecret(store, name, value, origin, options) {
  if (typeof value !== 'string') throw Error('invalid-secret')
  const text = value.trim()
  const present = text.length > 0
  if (present && !validOrigin(origin) && !pending(name,origin)) throw Error('invalid-secret-origin')
  store.exec('SAVEPOINT credential_binding')
  try {
    const result = setSecret(store, name, text, options)
    const scope = present ? origin : ''
    setMeta(store, binding(name), scope)
    // 已配置可能指上一次的旧值。密钥或配对记录任一未落库，均回退整个保存点。
    if (result.configured !== present || getMeta(store, binding(name)) !== scope ||
        getSecret(store,name,options) !== (present ? text : null)) throw Error('secret-save-failed')
    store.exec('RELEASE credential_binding')
    return result
  } catch (error) {
    store.exec('ROLLBACK TO credential_binding; RELEASE credential_binding')
    throw error
  }
}
