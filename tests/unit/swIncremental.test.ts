/* 檔案用途：驗證 SW 增量 SHA-256 複用舊快取大檔、回應政策標頭新鮮度與子路徑託管隔離。所在層：SW 單元回歸。主要關聯：web/sw.js、tests/unit/offlineCache.test.ts。 */
import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { createHash } from 'node:crypto'
import { sourceForVm, vmCoverageContext } from '../app-coverage/instrument'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

type MockAsset = string | { body: string; headers?: Record<string, string> }

const DEFAULT_POLICY = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'",
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
}

function defaultMime(path: string) {
  if (path.endsWith('.wasm')) return 'application/wasm'
  if (path.endsWith('.tflite')) return 'application/octet-stream'
  if (path.endsWith('.js')) return 'text/javascript; charset=utf-8'
  return 'text/html; charset=utf-8'
}

function toStored(path: string, item: MockAsset, policyHeaders: Record<string, string>) {
  if (typeof item === 'string') {
    return { body: item, headers: { ...policyHeaders, 'content-type': defaultMime(path) } }
  }
  return { body: item.body, headers: { ...policyHeaders, 'content-type': defaultMime(path), ...item.headers } }
}

function setupSw({
  version = 'v2',
  scope = 'https://synthetic.invalid/',
  manifestEntries,
  existingCaches = {},
  network,
  cachedPolicy = DEFAULT_POLICY,
  networkPolicy = DEFAULT_POLICY,
  failOpenCaches = [],
}: {
  version?: string
  scope?: string
  manifestEntries: Record<string, string>
  existingCaches?: Record<string, Record<string, MockAsset>>
  network: Record<string, MockAsset>
  cachedPolicy?: Record<string, string>
  networkPolicy?: Record<string, string>
  failOpenCaches?: string[]
}) {
  const stores = new Map<string, Map<string, { body: string; headers: Record<string, string> }>>(
    Object.entries(existingCaches).map(([name, items]) => [
      name,
      new Map(Object.entries(items).map(([k, v]) => [k, toStored(k, v, cachedPolicy)])),
    ]),
  )
  const fetched: string[] = []
  const handlers: Record<string, (event: any) => void> = {}
  const manifestObj = Object.fromEntries(Object.entries(manifestEntries).map(([path, body]) => [path, sha256(body)]))
  // 沿用 offlineCache.test.ts 注入方式，避免 app-coverage Istanbul 儀表化移除 /* __MANIFEST__ */ 註解導致 manifest 為空。
  const source = sourceForVm('web/sw.js')
    .replace('__BUILD__', version)
    .replace('const files =', `Object.assign(manifest, ${JSON.stringify(manifestObj)});\nconst files =`)

  runInNewContext(source, {
    ...vmCoverageContext(),
    self: {
      location: { origin: 'https://synthetic.invalid' },
      registration: { scope },
      clients: { async matchAll() { return [] } },
      async skipWaiting() {},
      addEventListener(type: string, handler: (event: any) => void) { handlers[type] = handler },
    },
    caches: {
      async open(name: string) {
        if (failOpenCaches.includes(name)) throw new Error(`open failed: ${name}`)
        if (!stores.has(name)) stores.set(name, new Map())
        const bucket = stores.get(name)!
        return {
          async match(key: string) {
            const entry = bucket.get(key)
            return entry ? new Response(entry.body, { status: 200, headers: entry.headers }) : undefined
          },
          async put(key: string, response: Response) {
            const headers: Record<string, string> = {}
            response.headers.forEach((value, header) => { headers[header] = value })
            bucket.set(key, { body: await response.text(), headers })
          },
        }
      },
      async keys() { return [...stores.keys()] },
      async delete(name: string) { return stores.delete(name) },
    },
    crypto,
    Response,
    URL,
    Request: class extends Request {
      constructor(path: string, options?: RequestInit) { super(new URL(path, scope), options) }
    },
    async fetch(request: Request) {
      const pathname = new URL(request.url).pathname
      fetched.push(pathname)
      if (!(pathname in network)) return new Response('not found', { status: 404 })
      const entry = toStored(pathname, network[pathname], networkPolicy)
      return new Response(entry.body, { status: 200, headers: entry.headers })
    },
  })

  const install = () => {
    let done: Promise<void> | undefined
    handlers.install({ waitUntil(value: Promise<void>) { done = value } })
    return done!
  }
  const activate = () => {
    let done: Promise<void> | undefined
    handlers.activate({ waitUntil(value: Promise<void>) { done = value } })
    return done!
  }
  const handleFetch = (url: string) => {
    let responded: Promise<Response> | undefined
    handlers.fetch({ request: new Request(url), respondWith(value: Promise<Response>) { responded = value } })
    return responded
  }
  const checkOffline = async () => {
    let done: Promise<void> | undefined
    let reply: any
    handlers.message({
      data: { type: 'CHECK_OFFLINE' },
      ports: [{ postMessage(payload: any) { reply = payload } }],
      waitUntil(value: Promise<void>) { done = value },
    })
    await done
    return reply
  }
  return { stores, fetched, install, activate, handleFetch, checkOffline }
}

test('install 僅在 SHA-256、WASM MIME 與政策白名單標頭皆一致時複用大型二進位（忽略 CDN 動態傳輸標頭）；單一舊快取損壞或不符時可退回其他舊快取', async () => {
  const sw = setupSw({
    version: 'v3',
    failOpenCaches: ['dance-stamp-web-v2-broken'],
    manifestEntries: {
      '/': 'unchanged-html',
      '/timeline.js': 'unchanged-js',
      '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
      '/param-mime.wasm': 'param-wasm-bytes',
      '/wrong-mime.wasm': 'good-wasm-bytes',
      '/efficientdet.tflite': 'unchanged-model',
      '/corrupt.wasm': 'good-wasm-v3',
    },
    existingCaches: {
      'dance-stamp-web-v1': {
        '/': 'unchanged-html',
        '/timeline.js': 'unchanged-js',
        '/vision_wasm_internal.wasm': {
          body: 'unchanged-31mb-wasm',
          headers: {
            'cf-ray': 'old-ray-111-TPE',
            'cf-cache-status': 'HIT',
            'accept-ranges': 'bytes',
            'server-timing': 'cfCacheStatus;desc="HIT"',
          },
        },
        '/param-mime.wasm': {
          body: 'param-wasm-bytes',
          headers: { 'content-type': 'application/wasm; charset=utf-8', 'cf-ray': 'old-ray-112-TPE' },
        },
        '/wrong-mime.wasm': { body: 'good-wasm-bytes', headers: { 'content-type': 'text/plain' } },
        '/efficientdet.tflite': {
          body: 'unchanged-model',
          headers: { 'cf-ray': 'old-ray-113-TPE', 'accept-ranges': 'bytes' },
        },
        '/corrupt.wasm': 'tampered-bytes',
      },
      'dance-stamp-web-v2-stale-policy': {
        '/vision_wasm_internal.wasm': {
          body: 'unchanged-31mb-wasm',
          headers: { 'cross-origin-opener-policy': 'unsafe-none' },
        },
      },
      'dance-stamp-web-v2-broken': { '/vision_wasm_internal.wasm': 'unreachable' },
      'unrelated-cache': { '/corrupt.wasm': 'good-wasm-v3' },
    },
    network: {
      '/': {
        body: 'unchanged-html',
        headers: {
          'cf-ray': 'fresh-ray-999-TPE',
          'cf-cache-status': 'DYNAMIC',
          'content-encoding': 'br',
          vary: 'Accept-Encoding',
        },
      },
      '/timeline.js': 'unchanged-js',
      '/wrong-mime.wasm': 'good-wasm-bytes',
      '/corrupt.wasm': 'good-wasm-v3',
      '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
      '/param-mime.wasm': 'param-wasm-bytes',
      '/efficientdet.tflite': 'unchanged-model',
    },
  })

  await sw.install()
  // HTML／JS 一律重抓；較新的 v2-stale-policy 因跨源隔離政策標頭不符被略過並退回 v1 成功複用；Cloudflare cf-ray／content-encoding／vary 差異不影響複用。
  expect(sw.fetched).toEqual(['/', '/timeline.js', '/wrong-mime.wasm', '/corrupt.wasm'])
  const v3 = sw.stores.get('dance-stamp-web-v3')!
  expect(v3.get('/vision_wasm_internal.wasm')?.body).toBe('unchanged-31mb-wasm')
  expect(v3.get('/param-mime.wasm')?.body).toBe('param-wasm-bytes')
  expect(v3.get('/wrong-mime.wasm')?.headers['content-type']).toBe('application/wasm')
  expect(v3.get('/efficientdet.tflite')?.body).toBe('unchanged-model')
})

test('pagesHeaders 回應政策標頭更新時，即使 WASM／模型 bytes 未變也拒絕沿用舊標頭並重抓；失敗時回滾候選且保留舊快取', async () => {
  const sw = setupSw({
    version: 'v2',
    cachedPolicy: { ...DEFAULT_POLICY, 'content-security-policy': "default-src 'self'" },
    networkPolicy: { ...DEFAULT_POLICY, 'content-security-policy': "default-src 'self'; worker-src 'self'" },
    manifestEntries: {
      '/': 'unchanged-html',
      '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
    },
    existingCaches: {
      'dance-stamp-web-v1': {
        '/': 'unchanged-html',
        '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
      },
    },
    network: {
      '/': 'unchanged-html',
      '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
    },
  })

  await sw.install()
  expect(sw.fetched).toEqual(['/', '/vision_wasm_internal.wasm'])
  expect(sw.stores.get('dance-stamp-web-v2')?.get('/vision_wasm_internal.wasm')?.headers['content-security-policy']).toBe(
    "default-src 'self'; worker-src 'self'",
  )

  // 新增或移除跨源隔離標頭（以及首筆資源本身即為二進位、尚未取得 freshPolicyHeaders）時皆不可盲目複用舊快取。
  const headerRemoved = setupSw({
    version: 'v2-removed',
    cachedPolicy: { ...DEFAULT_POLICY, 'cross-origin-opener-policy': 'same-origin' },
    networkPolicy: DEFAULT_POLICY,
    manifestEntries: { '/first.wasm': 'first-wasm', '/': 'unchanged-html', '/second.wasm': 'second-wasm' },
    existingCaches: {
      'dance-stamp-web-v1': { '/first.wasm': 'first-wasm', '/': 'unchanged-html', '/second.wasm': 'second-wasm' },
    },
    network: { '/first.wasm': 'first-wasm', '/': 'unchanged-html', '/second.wasm': 'second-wasm' },
  })
  await headerRemoved.install()
  expect(headerRemoved.fetched).toEqual(['/first.wasm', '/', '/second.wasm'])

  // 安裝中途失敗時必須刪除未完成的新版快取並完整保留舊版快取。
  const rollback = setupSw({
    version: 'v3-fail',
    manifestEntries: { '/': 'html', '/vision.wasm': 'wasm-ok', '/missing.js': 'expected-js' },
    existingCaches: { 'dance-stamp-web-v2': { '/vision.wasm': 'wasm-ok' } },
    network: { '/': 'html' },
  })
  await expect(rollback.install()).rejects.toThrow()
  expect(rollback.stores.has('dance-stamp-web-v3-fail')).toBe(false)
  expect(rollback.stores.get('dance-stamp-web-v2')?.get('/vision.wasm')?.body).toBe('wasm-ok')
})

test('子路徑 scope 正確對應下載／攔截並隔離同源不同子路徑的快取命名與 activate 清理', async () => {
  const sw = setupSw({
    version: 'sub2',
    scope: 'https://synthetic.invalid/dance-stamp/',
    manifestEntries: {
      '/': 'subpath-index',
      '/timeline.js': 'subpath-timeline',
    },
    existingCaches: {
      'dance-stamp-web-root-v1': { '/': 'root-index' },
      'dance-stamp-web:%2Fdance-stamp:sub1': { '/': 'old-subpath-index' },
      'dance-stamp-web:%2Fdance-stamp-staging:stg1': { '/': 'staging-index' },
    },
    network: {
      '/dance-stamp/': 'subpath-index',
      '/dance-stamp/timeline.js': 'subpath-timeline',
    },
  })

  await sw.install()
  expect(sw.fetched).toEqual(['/dance-stamp/', '/dance-stamp/timeline.js'])
  const indexRes = await sw.handleFetch('https://synthetic.invalid/dance-stamp/')!
  expect(await indexRes.text()).toBe('subpath-index')
  expect(sw.handleFetch('https://synthetic.invalid/timeline.js')).toBeUndefined()
  expect(sw.handleFetch('https://synthetic.invalid/other-app/timeline.js')).toBeUndefined()

  await sw.activate()
  // 只清理同一子路徑的舊版快取，不誤刪根目錄或其他子路徑部署的快取，且 CHECK_OFFLINE 回報完整離線就緒。
  expect(sw.stores.has('dance-stamp-web:%2Fdance-stamp:sub2')).toBe(true)
  expect(sw.stores.has('dance-stamp-web:%2Fdance-stamp:sub1')).toBe(false)
  expect(sw.stores.has('dance-stamp-web-root-v1')).toBe(true)
  expect(sw.stores.has('dance-stamp-web:%2Fdance-stamp-staging:stg1')).toBe(true)
  expect(await sw.checkOffline()).toEqual({ version: 'sub2', complete: true, missing: [] })
})
