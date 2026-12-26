/* 檔案用途：只快取靜態應用資源，讓已載入的 Web 版可離線重開。所在層：Service Worker。主要關聯：build-web.ts、main.js。 */
/** @type {ServiceWorkerGlobalScope} */
const worker = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
const version = '__BUILD__', cacheName = `dance-stamp-web-${version}`;
/** @type {Record<string, string>} */
const manifest = /* __MANIFEST__ */ {};
const files = Object.keys(manifest);
function scopePrefix() {
  const scope = worker.registration?.scope;
  if (!scope) return '';
  // 根目錄部署時前綴為空字串；子路徑（如 /dance-stamp/）去除尾斜線以正確映射 manifest 路徑。
  const pathname = new URL(scope).pathname;
  return pathname === '/' ? '' : pathname.replace(/\/+$/, '');
}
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
async function matches(response, path) {
  if (!response?.ok) return false;
  const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer());
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, '0')).join('') === manifest[path];
}
/** @param {string} path @param {Cache[]} previousCaches */
async function reuseVerified(path, previousCaches) {
  // 僅對純二進位大型模型／WASM（約 31 MB）進行舊快取複用；HTML／JS／CSS 等帶回應政策標頭（CSP／Permissions-Policy）之資源每次升版皆須重抓。
  if (!/\.(?:wasm|tflite)$/.test(path)) return undefined;
  for (const previous of previousCaches) {
    try {
      const cached = await previous.match(path);
      // 只有既有快取的實際 bytes 通過新版 manifest SHA-256 驗證才複用，避免每次小改都重抓 ~31 MB 未變動 WASM／模型檔。
      if (cached && await matches(cached, path)) return cached;
    } catch { /* 舊快取讀取失敗時直接退回網路重新下載與驗證。 */ }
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
        for (const key of await caches.keys()) {
          if (key.startsWith('dance-stamp-web-') && key !== cacheName) previousCaches.push(await caches.open(key));
        }
      } catch { /* 列舉舊快取失敗不影響全新網路安裝。 */ }
      for (const path of files) {
        const reused = await reuseVerified(path, previousCaches);
        const response = reused ?? await fetch(new Request(resolveAsset(path), { cache: 'reload' }));
        if (!reused && !await matches(response, path)) throw new Error('應用資源不完整，舊版保留。');
        await cache.put(path, response);
      }
    } catch (error) { await caches.delete(cacheName); throw error; }
  })());
});
worker.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('dance-stamp-web-') && k !== cacheName).map(k => caches.delete(k))))));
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
