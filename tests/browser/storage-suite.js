/* 檔案用途：合併 IndexedDB migration 回滾、chunk 邊界與啟動版本拒絕回歸。所在層：隔離本機資料回歸。主要關聯：helpers.js、web/storage.js、DATA_FORMAT.md。 */
import { resolve } from 'node:path';
import { assert, readLibrarySnapshot } from './helpers.js';

async function runMigration(page) {
  const origin = new URL(page.url()).origin;
  await page.goto(origin);
  const migration = await page.evaluate(async () => {
    const { upgradeSchema } = await import('/storage.js');
    const name = `synthetic-migration-${crypto.randomUUID()}`;
    const original = IDBDatabase.prototype.createObjectStore;
    const open = version => new Promise((done, reject) => {
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = e => { try { upgradeSchema(req.result, e.oldVersion); } catch { req.transaction.abort(); } };
      req.onerror = () => reject(req.error); req.onsuccess = () => done(req.result);
    });
    let failed = false;
    IDBDatabase.prototype.createObjectStore = function (key, ...args) {
      if (this.name === name && key === 'media') throw new DOMException('synthetic migration failure', 'AbortError');
      return original.call(this, key, ...args);
    };
    try { await open(1); } catch { failed = true; }
    finally { IDBDatabase.prototype.createObjectStore = original; }
    let db = await open(1);
    const recovered = db.objectStoreNames.length === 3;
    await new Promise((done, reject) => { const tx = db.transaction('metadata', 'readwrite'); tx.objectStore('metadata').put('synthetic-kept', 'sentinel'); tx.oncomplete = done; tx.onabort = reject; });
    db.close();
    let unknownRejected = false;
    try { await open(2); } catch { unknownRejected = true; }
    db = await open(1);
    const sentinel = await new Promise((done, reject) => { const req = db.transaction('metadata').objectStore('metadata').get('sentinel'); req.onsuccess = () => done(req.result); req.onerror = reject; });
    const oldVersionPreserved = db.version === 1 && sentinel === 'synthetic-kept'; db.close();
    return { failed, recovered, unknownRejected, oldVersionPreserved };
  });
  assert(Object.values(migration).every(Boolean), 'migration 未完整回滾或無法恢復');
  const takeId = await page.evaluate(async () => {
    const { readLibrary, writeLibrary } = await import('/storage.js');
    const saved = await readLibrary(), data = structuredClone(saved.data);
    const videoId = crypto.randomUUID(), assetId = crypto.randomUUID(), id = crypto.randomUUID();
    data.videos.push({ id: videoId, title: '合成恢復鎖', durationMs: 15000, revision: 1 });
    data.assets.push({ id: assetId, kind: 'take', byteLength: 0, mimeType: 'video/mp4', state: 'copying' });
    data.takes.push({ id, referenceVideoId: videoId, cameraAssetId: assetId, referenceStartMs: 0, referenceEndMs: 15000, rate: 1, state: 'recording', createdAt: new Date().toISOString() });
    await writeLibrary(data, saved.revision);
    return id;
  });
  const before = (await readLibrarySnapshot(page)).revision;
  const other = await page.context().newPage();
  try {
    await other.goto(origin);
    await other.waitForFunction(() => document.getElementById('storage-status').textContent.includes('份影片筆記'));
    const observed = await other.evaluate(async id => {
      const data = await (await import('/storage.js')).readLibrary();
      return { revision: data.revision, state: data.data.takes.find(t => t.id === id).state };
    }, takeId);
    assert(observed.revision === before && observed.state === 'recording', '開另一頁誤改正在錄製的 take');
    await page.evaluate(async id => {
      const { withTakeLock } = await import('/storage.js');
      window.keepTakeLock = withTakeLock(id, async () => { window.takeLockHeld = true; await new Promise(done => { window.releaseTakeLock = done; }); });
    }, takeId);
    await page.waitForFunction(() => window.takeLockHeld);
    const rejected = await other.evaluate(async id => {
      try { await (await import('/storage.js')).withTakeLock(id, async () => true); return false; }
      catch (error) { return error.message.includes('另一個分頁'); }
    }, takeId);
    assert(rejected, '另一頁可搶走錄製／恢復中的 take');
    await page.evaluate(async () => { window.releaseTakeLock(); await window.keepTakeLock; });
    const reusable = await other.evaluate(async id => (await import('/storage.js')).withTakeLock(id, async () => true), takeId);
    assert(reusable, '停止後無法恢復同一 take');
  } finally { await other.close(); }
  return { migration, openingAnotherTabPreservesRecording: true, concurrentTakeRecoveryRejected: true, lockReusableAfterRelease: true };
}

async function runBoundaries(page) {
  const result = await page.evaluate(async () => {
    const store = await import('/storage.js'), initial = await store.readLibrary();
    await store.writeLibrary(initial.data, initial.revision);
    const before = await store.readLibrary();
    const rejected = async (action, message) => { try { await action(); return false; } catch (error) { return error.message.includes(message); } };
    const checks = [];
    for (const revision of [-1, 0.5, NaN]) checks.push(await rejected(() => store.writeLibrary(before.data, revision), '版本無效'));
    checks.push(await rejected(() => store.writeLibrary(before.data, before.revision, { id: crypto.randomUUID() }), '沒有對應'));
    const next = structuredClone(before.data), id = crypto.randomUUID();
    next.assets.push({ id, kind: 'take', byteLength: 4, mimeType: 'video/mp4' });
    checks.push(await rejected(() => store.writeLibrary(next, before.revision, undefined, undefined, { mediaIds: [id], chunkIds: [] }), '仍有關聯'));
    for (const [index, blob] of [[-1, new Blob(['x'])], [0.5, new Blob(['x'])], [0, new Blob([])], [0, 'synthetic']]) checks.push(await rejected(() => store.saveChunk(id, index, blob), '順序或內容'));
    const other = crypto.randomUUID(), chunk = text => new Blob([text], { type: 'video/mp4' });
    await store.saveChunk(id, 0, chunk('head')); await store.saveChunk(id, 1, chunk('tail')); await store.saveChunk(other, 0, chunk('other'));
    checks.push(await (await store.recoverChunks(id)).text() === 'headtail');
    checks.push(await store.saveChunk(id, 0, chunk('overwrite')).then(() => false, error => error.name === 'ConstraintError'));
    checks.push(await (await store.recoverChunks(id)).text() === 'headtail');
    await store.clearChunks(id);
    checks.push(await rejected(() => store.recoverChunks(id), '沒有可恢復'));
    checks.push(await (await store.recoverChunks(other)).text() === 'other');
    await store.saveChunk(id, 1, chunk('missing-head'));
    checks.push(await rejected(() => store.recoverChunks(id), '不完整'));
    checks.push(JSON.stringify(await store.readLibrary()) === JSON.stringify(before));
    // 刪除 metadata、媒體與殘塊必須同一交易；其他 take 的 chunks 不能被一併清除。
    const removedId = crypto.randomUUID(), withCopy = structuredClone(before.data);
    withCopy.assets.push({ id: removedId, kind: 'take', byteLength: 3, mimeType: 'video/mp4' });
    const saved = await store.writeLibrary(withCopy, before.revision, { id: removedId, blob: chunk('old') });
    await store.saveChunk(removedId, 0, chunk('residue'));
    const cleaned = await store.writeLibrary(before.data, saved.revision, undefined, undefined, { mediaIds: [removedId], chunkIds: [removedId] });
    checks.push(!await store.readMedia(removedId), await rejected(() => store.recoverChunks(removedId), '沒有可恢復'), cleaned.revision === before.revision + 2, JSON.stringify(cleaned.data) === JSON.stringify(before.data), await (await store.recoverChunks(other)).text() === 'other');
    const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    try { checks.push(await rejected(() => store.withTakeLock(id, async () => true), '無法安全處理')); }
    finally { if (locks) Object.defineProperty(navigator, 'locks', locks); else delete navigator.locks; }
    return checks;
  });
  assert(result.every(Boolean), 'chunk／失敗操作未保留原資料：' + JSON.stringify(result));
  const opening = await page.evaluate(async () => {
    const nativeOpen = indexedDB.open.bind(indexedDB), name = `synthetic-incomplete-${crypto.randomUUID()}`;
    const request = nativeOpen(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('metadata');
    const incomplete = await new Promise((done, reject) => { request.onsuccess = () => done(request.result); request.onerror = reject; });
    incomplete.close();
    const original = indexedDB.open;
    indexedDB.open = () => nativeOpen(name, 1);
    let refused = false;
    try { await (await import('/storage.js?incomplete')).openStore(); }
    catch (error) { refused = error.message.includes('結構不完整'); }
    finally { indexedDB.open = original; }
    const check = nativeOpen(name, 1), preserved = await new Promise((done, reject) => { check.onsuccess = () => done(check.result); check.onerror = reject; });
    const kept = preserved.objectStoreNames.length === 1 && preserved.objectStoreNames.contains('metadata'); preserved.close();
    // 以真實 VersionError 驗證開啟失敗會清掉 rejected cache，之後可正常再開原庫。
    const upgrade = nativeOpen(name, 2);
    await new Promise((done, reject) => { upgrade.onsuccess = () => { upgrade.result.close(); done(); }; upgrade.onerror = reject; });
    indexedDB.open = () => nativeOpen(name, 1);
    const retry = await import('/storage.js?retry');
    let failed = false;
    try { await retry.openStore(); } catch (error) { failed = error.name === 'VersionError'; }
    finally { indexedDB.open = original; }
    const reopened = await retry.openStore();
    return { refused, kept, failed, reopened: reopened.objectStoreNames.length === 3 };
  });
  assert(Object.values(opening).every(Boolean), '不完整 schema／開啟失敗沒有保留或無法重試：' + JSON.stringify(opening));
  return { nativeIndexedDB: true, invalidInputsNeverWrite: true, duplicateChunkPreservesFirst: true, orderedRecovery: true, scopedCleanup: true, incompleteSchemaPreserved: true, failedOpenRetry: true };
}

async function runStartupFailure(controller, media) {
  const origin = new URL(controller.url()).origin, context = await controller.context().browser().newContext(), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await context.addInitScript(() => {
      const open = IDBFactory.prototype.open; window.__futureStorageErrors = [];
      IDBFactory.prototype.open = function (...args) {
        const request = open.apply(this, args);
        if (args[0] === 'dance-stamp' && args[1] === 1) request.addEventListener('error', event => window.__futureStorageErrors.push({ name: request.error.name, trusted: event.isTrusted }));
        return request;
      };
      // 在空白的自有 context 先建立 v2；VersionError 由真正引擎產生，不替產品 throw 假錯誤或重置資料。
      window.__futureStorageSeed = new Promise((done, reject) => {
        const request = open.call(indexedDB, 'dance-stamp', 2);
        request.onupgradeneeded = event => {
          if (event.oldVersion !== 0) throw new Error('QA 拒絕改寫已有資料庫');
          const db = request.result;
          db.createObjectStore('metadata').put({ revision: 41, future: { schema: 2, note: '合成未知格式，必須逐值保留' } }, 'library');
          db.createObjectStore('media').put(new Blob(['synthetic-future-media'], { type: 'application/octet-stream' }), 'future-media');
          db.createObjectStore('chunks').put({ bytes: [0, 255, 17] }, 'future-chunk');
          db.createObjectStore('future-only').put({ untouched: ['合成', 2] }, 'future-field');
        };
        request.onsuccess = () => { request.result.close(); done(); }; request.onerror = () => reject(request.error);
      });
    });
    const rejected = async () => {
      await page.waitForFunction(() => document.getElementById('storage-status').textContent.startsWith('本機儲存無法開啟：'));
      await page.evaluate(() => window.__futureStorageSeed);
      const native = await page.evaluate(() => window.__futureStorageErrors);
      assert(native.length === 1 && native[0].name === 'VersionError' && native[0].trusted, '不是較新版本造成的真正原生拒絕');
      assert((await page.locator('#storage-status').textContent()).includes('沒有重置或刪除舊資料'), '啟動失敗沒有清楚提示保留舊資料');
    };
    const snapshot = () => page.evaluate(async () => {
      const request = indexedDB.open('dance-stamp', 2), db = await new Promise((done, reject) => { request.onsuccess = () => done(request.result); request.onerror = () => reject(request.error); });
      try {
        const read = req => new Promise((done, reject) => { req.onsuccess = () => done(req.result); req.onerror = () => reject(req.error); });
        const names = [...db.objectStoreNames], tx = db.transaction(names), rows = await Promise.all(names.map(async name => ({ name, keys: await read(tx.objectStore(name).getAllKeys()), values: await read(tx.objectStore(name).getAll()) })));
        for (const row of rows) row.values = await Promise.all(row.values.map(async value => value instanceof Blob ? { type: value.type, bytes: [...new Uint8Array(await value.arrayBuffer())] } : value));
        return { version: db.version, rows };
      } finally { db.close(); }
    });
    await page.goto(origin); await rejected(); const before = await snapshot();
    // 第一次讀回就核對預置原值，不能只比較兩次錯誤後的快照而漏掉首次損壞。
    const expected = { version: 2, rows: [
      { name: 'chunks', keys: ['future-chunk'], values: [{ bytes: [0, 255, 17] }] },
      { name: 'future-only', keys: ['future-field'], values: [{ untouched: ['合成', 2] }] },
      { name: 'media', keys: ['future-media'], values: [{ type: 'application/octet-stream', bytes: [...new TextEncoder().encode('synthetic-future-media')] }] },
      { name: 'metadata', keys: ['library'], values: [{ revision: 41, future: { schema: 2, note: '合成未知格式，必須逐值保留' } }] },
    ] };
    assert(JSON.stringify(before) === JSON.stringify(expected), '首次拒絕已改掉預置的未知欄位、完整 bytes 或資料庫版本');
    await page.reload(); await rejected(); const after = await snapshot();
    assert(JSON.stringify(after) === JSON.stringify(before) && errors.length === 0, '重新開啟後未知欄位、完整 bytes 或資料庫版本改變');
    await page.locator('#library-panel').screenshot({ path: resolve(media, 'playwright/storage-startup-failure.png') });
    return { nativeTrustedVersionError: true, clearFailureWithoutReset: true, futureSchemaAndAllRawValuesPreservedAfterReload: true, databaseVersion: after.version, objectStores: after.rows.map(row => row.name), pageErrors: errors };
  } finally { await context.close(); }
}

export default async function storageSuite(page, { mode, media }) {
  if (mode === 'migration') return runMigration(page);
  if (mode === 'boundaries') return runBoundaries(page);
  if (mode === 'startup-failure') return runStartupFailure(page, media);
  throw new Error(`未知 storage-suite 模式：${mode}`);
}
