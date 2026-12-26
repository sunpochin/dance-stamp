/* 檔案用途：只快取靜態應用資源，讓已載入的 Web 版可離線重開。所在層：Service Worker。主要關聯：build-web.ts、main.js。 */
/** @type {ServiceWorkerGlobalScope} */
const worker = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
const version = '__BUILD__';
/** @type {Record<string, string>} */
const manifest = /* __MANIFEST__ */ {};
const files = Object.keys(manifest);
// 只比對安全、快取與跨源隔離政策標頭，忽略 Cloudflare／CDN 每次請求或依壓縮格式變動的傳輸標頭（如 cf-ray、cf-cache-status、content-encoding、vary、accept-ranges）。
const POLICY_HEADERS = [
  'cache-control',
  'content-security-policy',
  'content-security-policy-report-only',
  'permissions-policy',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'strict-transport-security',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-expose-headers',
  'timing-allow-origin',
  'document-policy',
  'origin-agent-cluster',
  'x-robots-tag',
];
function scopePrefix() {
  const scope = worker.registration?.scope;
  if (!scope) return '';
  // 根目錄部署時前綴為空字串；子路徑（如 /dance-stamp/）去除尾斜線以正確映射 manifest 路徑。
  const pathname = new URL(scope).pathname;
  return pathname === '/' ? '' : pathname.replace(/\/+$/, '');
}
function cachePrefix() {
  const prefix = scopePrefix();
  // 根目錄維持既有前綴以相容舊版快取清理；子路徑以 encodeURIComponent 不會產出的冒號結尾，防止 /dance-stamp 誤匹配 /dance-stamp-staging。
  return prefix ? `dance-stamp-web:${encodeURIComponent(prefix)}:` : 'dance-stamp-web-';
}
const prefixKey = cachePrefix(), cacheName = `${prefixKey}${version}`;
/** @param {string} path */
function resolveAsset(path) {
  const prefix = scopePrefix();
  if (!prefix) return path;
  return path === '/' ? `${prefix}/` : `${prefix}${path}`;
}
/** @param {string} pathname */
function manifestPath(pathname) {
  const prefix = scopePrefix();
  if (!prefix) return files.includes(pathname) ? pathname : null;
  if (pathname === `${prefix}/`) return files.includes('/') ? '/' : null;
  if (!pathname.startsWith(`${prefix}/`)) return null;
  const key = pathname.slice(prefix.length);
  return files.includes(key) ? key : null;
}
/** @param {Headers} cachedHeaders @param {Headers} freshHeaders */
function samePolicyHeaders(cachedHeaders, freshHeaders) {
  return POLICY_HEADERS.every(name => cachedHeaders.get(name) === freshHeaders.get(name));
}
async function matches(response, path) {
  if (!response?.ok) return false;
  const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('') === manifest[path];
}
/** @param {string} path @param {Cache[]} previousCaches @param {Headers | null} freshPolicyHeaders */
async function reuseVerified(path, previousCaches, freshPolicyHeaders) {
  // 僅對純二進位大型模型／WASM（約 31 MB）評估複用，且須先取得本輪新鮮網路回應的政策標頭供比對。
  // 前提：scripts/web-assets.ts 的 pagesHeaders 對全站靜態資源採單一 /* 政策；若未來引入分路徑政策規則，須改為依個別路徑核對。
  if (!/\.(?:wasm|tflite)$/.test(path) || !freshPolicyHeaders) return undefined;
  for (const previous of previousCaches) {
    try {
      const cached = await previous.match(path);
      if (!cached) continue;
      // WASM 串流編譯依賴正確 MIME；同時核對政策白名單標頭與最新主機政策完全一致，避免 pagesHeaders 更新後沿用舊標頭。
      if (path.endsWith('.wasm') && (cached.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/wasm') continue;
      if (!samePolicyHeaders(cached.headers, freshPolicyHeaders)) continue;
      if (await matches(cached, path)) return cached;
    } catch { /* 單一舊快取讀取失敗時繼續嘗試其他舊快取，最後才退回網路重抓。 */ }
  }
  return undefined;
}
/** @param {Response} response @param {Request} request */
function navigationResponse(response, request) {
  // 主機可能將 .html 轉成乾淨網址；導航不可重用帶轉址紀錄的回應，bytes 已先通過 manifest。
  return request.mode === 'navigate' && response.redirected ? new Response(response.body, response) : response;
}
worker.addEventListener('install', e => {
  // 安裝不自動 skipWaiting／claim；整批驗證後才等待，失敗只移除這個未完成的新版 cache。
  e.waitUntil((async () => {
    try {
      const cache = await caches.open(cacheName);
      /** @type {Cache[]} */
      const previousCaches = [];
      try {
        for (const key of (await caches.keys()).reverse()) {
          if (key.startsWith(prefixKey) && key !== cacheName) {
            try { previousCaches.push(await caches.open(key)); } catch { /* 單一舊快取損壞時略過，不中斷其餘快取複用。 */ }
          }
        }
      } catch { /* 列舉舊快取失敗不影響全新網路安裝。 */ }
      /** @type {Headers | null} */
      let freshPolicyHeaders = null;
      for (const path of files) {
        const reused = await reuseVerified(path, previousCaches, freshPolicyHeaders);
        const response = reused ?? await fetch(new Request(resolveAsset(path), { cache: 'reload' }));
        if (!reused) {
          if (!await matches(response, path)) throw new Error('應用資源不完整，舊版保留。');
          freshPolicyHeaders ??= response.headers;
        }
        await cache.put(path, response);
      }
    } catch (error) { await caches.delete(cacheName); throw error; }
  })());
});
worker.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(prefixKey) && k !== cacheName).map(k => caches.delete(k))))));
worker.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // 影片、筆記、其他 origin 及非 GET 不進 SW；媒體保存在獨立的本機儲存層。
  const key = e.request.method === 'GET' && url.origin === worker.location.origin ? manifestPath(url.pathname) : null;
  if (!key) return;
  e.respondWith((async () => {
    /** @type {Cache | undefined} */
    let cache;
    try {
      cache = await caches.open(cacheName);
      const cached = await cache.match(key);
      if (cached && await matches(cached, key)) return navigationResponse(cached, e.request);
    } catch { /* 快取暫時無法讀取時仍可在線取回，但不能略過下面的版本驗證。 */ }
    // 舊版缺檔時不能從新版主機混入不相容模組；符合本版雜湊才可補回。
    // 導航的原請求採 manual；補檔必須先取得轉址後 bytes，才能做既有雜湊驗證。
    const response = await fetch(e.request, { redirect: 'follow' });
    if (!await matches(response, key)) return new Response('應用版本不完整，請先備份並關閉所有本站分頁後重開。', { status: 503 });
    // 容量不足不能讓正確的在線頁面也失效；未補存仍由離線檢查誠實回報不完整。
    try { await cache?.put(key, response.clone()); } catch { /* 本次回應可用，不代表已保存副本。 */ }
    return navigationResponse(response, e.request);
  })());
});
worker.addEventListener('message', e => {
  if (e.data?.type === 'ACTIVATE_UPDATE' && e.ports[0]) {
    e.waitUntil((async () => {
      try {
        // 同意只涵蓋發起的分頁；其他舊頁可能正在錄影或有草稿，不能一併強制接管。
        const pages = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (pages.length !== 1 || !e.source || !('id' in e.source) || pages[0].id !== e.source.id) throw new Error('其他本站分頁仍開著。請先保存並關閉其他分頁，再按「立即更新」；目前工作保留。');
        await worker.skipWaiting();
      } catch (error) { e.ports[0].postMessage({ error: error instanceof Error ? error.message : '更新未完成，請稍後再試。' }); }
    })());
    return;
  }
  if (e.data?.type !== 'CHECK_OFFLINE' || !e.ports[0]) return;
  e.waitUntil((async () => {
    try {
      const cache = await caches.open(cacheName), missing = [];
      // API 存在不能當成離線就緒；被清掉或損壞的實際資源也要顯示缺少。
      for (const path of files) if (!await matches(await cache.match(path), path)) missing.push(path);
      e.ports[0].postMessage({ version, complete: files.length > 0 && missing.length === 0, missing });
    } catch { e.ports[0].postMessage({ version, complete: false }); }
  })());
});
