/* 檔案用途：驗證 SW 增量 SHA-256 複用舊快取大檔與子路徑託管比對。所在層：SW 單元回歸。主要關聯：web/sw.js、tests/unit/offlineCache.test.ts。 */
import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { createHash } from 'node:crypto'
import { sourceForVm, vmCoverageContext } from '../app-coverage/instrument'

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

function setupSw({
  version = 'v2',
  scope = 'https://synthetic.invalid/',
  manifestEntries,
  existingCaches = {},
  network,
}: {
  version?: string
  scope?: string
  manifestEntries: Record<string, string>
  existingCaches?: Record<string, Record<string, string>>
  network: Record<string, string>
}) {
  const stores = new Map<string, Map<string, string>>(
    Object.entries(existingCaches).map(([name, items]) => [name, new Map(Object.entries(items))]),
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
        if (!stores.has(name)) stores.set(name, new Map())
        const bucket = stores.get(name)!
        return {
          async match(key: string) { return bucket.has(key) ? new Response(bucket.get(key)) : undefined },
          async put(key: string, response: Response) { bucket.set(key, await response.text()) },
        }
      },
      async keys() { return [...stores.keys()] },
      async delete(name: string) { return stores.delete(name) },
    },
    crypto,
    Response,
    URL,
    Request: class extends Request {
      constructor(path: string, options?: RequestInit) { super(new URL(path, 'https://synthetic.invalid'), options) }
    },
    async fetch(request: Request) {
      const pathname = new URL(request.url).pathname
      fetched.push(pathname)
      if (!(pathname in network)) return new Response('not found', { status: 404 })
      return new Response(network[pathname], { status: 200 })
    },
  })

  const install = () => {
    let done: Promise<void> | undefined
    handlers.install({ waitUntil(value: Promise<void>) { done = value } })
    return done!
  }
  const handleFetch = (url: string) => {
    let responded: Promise<Response> | undefined
    handlers.fetch({ request: new Request(url), respondWith(value: Promise<Response>) { responded = value } })
    return responded
  }
  return { stores, fetched, install, handleFetch }
}

test('install 僅複用通過 SHA-256 驗證的舊快取大型二進位（WASM／模型）；文件／程式資源一律重抓以套用最新回應政策標頭', async () => {
  const sw = setupSw({
    version: 'v2',
    manifestEntries: {
      '/': 'unchanged-html-new-csp',
      '/timeline.js': 'unchanged-js-new-headers',
      '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
      '/efficientdet.tflite': 'unchanged-model',
      '/corrupt.wasm': 'good-wasm-v2',
    },
    existingCaches: {
      'dance-stamp-web-v1': {
        '/': 'unchanged-html-new-csp',
        '/timeline.js': 'unchanged-js-new-headers',
        '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
        '/efficientdet.tflite': 'unchanged-model',
        '/corrupt.wasm': 'tampered-bytes',
      },
      // 無關快取絕不列入複用來源。
      'unrelated-cache': { '/corrupt.wasm': 'good-wasm-v2' },
    },
    network: {
      '/': 'unchanged-html-new-csp',
      '/timeline.js': 'unchanged-js-new-headers',
      '/corrupt.wasm': 'good-wasm-v2',
      '/vision_wasm_internal.wasm': 'unchanged-31mb-wasm',
      '/efficientdet.tflite': 'unchanged-model',
    },
  })

  await sw.install()
  // 未變動的 WASM 與模型直接由舊快取經 SHA-256 驗證複用；HTML／JS 即使位元組未變也一律重抓以更新回應標頭，損壞 WASM 亦須重抓。
  expect(sw.fetched).toEqual(['/', '/timeline.js', '/corrupt.wasm'])
  const v2 = sw.stores.get('dance-stamp-web-v2')!
  expect(v2.get('/vision_wasm_internal.wasm')).toBe('unchanged-31mb-wasm')
  expect(v2.get('/efficientdet.tflite')).toBe('unchanged-model')
  expect(v2.get('/')).toBe('unchanged-html-new-csp')
  expect(v2.get('/timeline.js')).toBe('unchanged-js-new-headers')
  expect(v2.get('/corrupt.wasm')).toBe('good-wasm-v2')
})

test('子路徑部署（如 /dance-stamp/）正確對應 install 下載與 fetch 攔截，且不接管範圍外路徑', async () => {
  const sw = setupSw({
    version: 'sub1',
    scope: 'https://synthetic.invalid/dance-stamp/',
    manifestEntries: {
      '/': 'subpath-index',
      '/timeline.js': 'subpath-timeline',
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
  const jsRes = await sw.handleFetch('https://synthetic.invalid/dance-stamp/timeline.js')!
  expect(await jsRes.text()).toBe('subpath-timeline')
  // 範圍外的根路徑不應由子路徑 SW 接管。
  expect(sw.handleFetch('https://synthetic.invalid/timeline.js')).toBeUndefined()
  expect(sw.handleFetch('https://synthetic.invalid/other-app/timeline.js')).toBeUndefined()
})
