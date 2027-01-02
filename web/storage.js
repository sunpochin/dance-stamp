/* 檔案用途：版本化初始化、筆記 revision 與媒體短交易。所在層：IndexedDB 儲存。主要關聯：library.js、main.js、DATA_FORMAT.md。 */
import { assembleChunks } from './recorder.js';
import { newLibrary, validateBackup, migrateLibrary } from './library.js';
import { PARTY_GOAL_KEY, validatePartyGoal } from './practice-dashboard.js';
/** @type {Promise<IDBDatabase> | null} */
let database = null;
const stores = ['metadata', 'media', 'chunks'];
// 一旦缺少交易結束收據，本頁不能靠重開連線或重試覆蓋來猜測結果；重新導航後才重新讀回。
const storageFailure = new AbortController();
export const storageUnconfirmedMessage = '保存狀態未確認，不能確認這次寫入已完成或已回滾。本頁已暫停儲存；請先另存筆記、原片與 VS，再重新開啟同一頁讀回。';
export function storageUnconfirmed() { return storageFailure.signal.aborted; }
/** @template T @param {IDBRequest<T>} req @returns {Promise<T>} */
function request(req) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { req.onsuccess = null; req.onerror = null; storageFailure.signal.removeEventListener('abort', unknown); };
    const unknown = () => { cleanup(); reject(storageFailure.signal.reason); };
    req.onsuccess = () => { cleanup(); resolve(req.result); };
    req.onerror = () => { cleanup(); reject(req.error); };
    storageFailure.signal.addEventListener('abort', unknown, { once: true });
    if (storageUnconfirmed()) unknown();
  });
}
/** @param {IDBDatabase} db @param {number} oldVersion */
export function upgradeSchema(db, oldVersion) {
  // 目前只有 0→1；未知升級必須回滾，不能猜 schema 或刪庫來繞過 migration。
  if (oldVersion !== 0) throw new Error('沒有可用的資料版本升級路徑，舊資料保留。');
  for (const name of stores) db.createObjectStore(name);
}
export async function openStore() {
  storageFailure.signal.throwIfAborted();
  if (database) return database;
  database = new Promise((resolve, reject) => {
    let blocked = false, upgradeError;
    const req = indexedDB.open('dance-stamp', 1);
    req.onupgradeneeded = e => {
      try { upgradeSchema(req.result, e.oldVersion); }
      catch (error) { upgradeError = error; req.transaction?.abort(); }
    };
    req.onblocked = () => { blocked = true; database = null; reject(new Error('請先關閉其他 Dance Stamp 分頁，再重新開啟。')); };
    req.onerror = () => { database = null; reject(upgradeError || req.error); };
    req.onsuccess = () => {
      if (blocked) { req.result.close(); return; }
      if (!stores.every(name => req.result.objectStoreNames.contains(name))) {
        req.result.close(); database = null; reject(new Error('資料庫結構不完整；沒有刪除舊資料，請先保留備份。')); return;
      }
      req.result.onversionchange = () => { req.result.close(); database = null; };
      resolve(req.result);
    };
  });
  return database;
}
/** @param {IDBTransaction} tx @param {AbortSignal} [signal] */
function completed(tx, signal) {
  let abort = () => {};
  /** @type {Promise<void>} */
  const done = new Promise((resolve, reject) => {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      tx.removeEventListener('complete', complete); tx.removeEventListener('abort', aborted); tx.removeEventListener('error', watch, true);
      signal?.removeEventListener('abort', abort); storageFailure.signal.removeEventListener('abort', unknown);
    };
    const complete = () => { cleanup(); resolve(); };
    const aborted = () => { cleanup(); reject(tx.error || new Error('資料未寫入，請保留草稿後重試。')); };
    const unknown = () => { cleanup(); reject(storageFailure.signal.reason); };
    const watch = () => {
      // error／取消後等一段結束通知寬限；期限只代表「未確認」，絕不代表成功或回滾。
      timer ??= setTimeout(() => {
        const error = new Error(storageUnconfirmedMessage); error.name = 'StorageUnconfirmedError';
        storageFailure.abort(error);
        // 盡力停止原生寫入；abort 返回也不是結束收據，不能改稱已回滾。
        try { tx.abort(); } catch { /* 未確認狀態保持到本頁重新導航。 */ }
        // close 只停止接受新交易，不能證明卡住的交易已結束，也不清除資料。
        try { tx.db.close(); } catch { /* 本頁仍以共同旗標阻止重用連線。 */ }
      }, 1000);
    };
    abort = () => { watch(); try { tx.abort(); } catch { /* 仍等原生收據；沒有收據就回報未確認。 */ } };
    tx.addEventListener('complete', complete); tx.addEventListener('abort', aborted); tx.addEventListener('error', watch, true);
    signal?.addEventListener('abort', abort, { once: true });
    storageFailure.signal.addEventListener('abort', unknown, { once: true });
    if (signal?.aborted) abort();
  });
  return { done, abort };
}
/** @returns {Promise<import('./types').LibraryState>} */
export async function readLibrary() {
  const db = await openStore(), tx = db.transaction(['metadata', 'media']);
  const [saved, keys] = await Promise.all([request(tx.objectStore('metadata').get('library')), request(tx.objectStore('media').getAllKeys())]);
  if (!saved) return { revision: 0, data: newLibrary() };
  if (!Number.isSafeInteger(saved.revision) || saved.revision < 1) throw new Error('筆記版本無效；沒有重置資料。');
  validateBackup(saved.data);
  /** @type {import('./types').LibraryState} */
  const result = { ...saved, data: migrateLibrary(saved.data) };
  const present = new Set(keys);
  const unfinished = new Set(result.data.takes.filter(t => ['recording', 'interrupted'].includes(t.state)).map(t => t.cameraAssetId));
  for (const asset of result.data.assets) {
    asset.storageKind = present.has(asset.id) ? 'indexeddb' : 'external';
    asset.state = present.has(asset.id) ? 'ready' : 'missing';
    if (!present.has(asset.id) && unfinished.has(asset.id)) asset.state = 'interrupted';
  }
  // 讀取不改寫正在錄製的 take；另一分頁可能仍握有錄影鎖，只有明確恢復才能 finalize。
  return result;
}
/** @param {import('./types').Library} next @param {number} expectedRevision @param {{id: string, blob?: Blob} | Array<{id: string, blob?: Blob}>} [mediaChange] @param {AbortSignal} [signal] @param {{mediaIds: string[], chunkIds: string[]}} [cleanup] */
export async function writeLibrary(next, expectedRevision, mediaChange, signal, cleanup) {
  validateBackup(next);
  // 一份雲端快照可含兩側原片；沿同一交易批次落盤，quota／取消不能留下半份接續資料。
  const mediaChanges = mediaChange ? Array.isArray(mediaChange) ? mediaChange : [mediaChange] : [];
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('筆記版本無效，未寫入。');
  if (mediaChanges.some(change => !next.assets.some(a => a.id === change.id)) || new Set(mediaChanges.map(c => c.id)).size !== mediaChanges.length) throw new Error('媒體沒有對應資料記錄或重複，未寫入。');
  if (cleanup) {
    const retained = new Set(next.assets.map(a => a.id));
    if ([...cleanup.mediaIds, ...cleanup.chunkIds].some(id => retained.has(id))) throw new Error('清理仍有關聯的資料遭拒，原資料保留。');
  }
  const db = await openStore(); signal?.throwIfAborted();
  const tx = db.transaction(cleanup ? ['metadata', 'media', 'chunks'] : ['metadata', 'media'], 'readwrite');
  const { done, abort } = completed(tx, signal), store = tx.objectStore('metadata');
  // 取消匯入或重連須取消同一個原生交易，不能只關畫面後仍偷偷寫入。
  let failure;
  const req = store.get('library');
  req.onsuccess = () => {
    // revision 與 metadata／Blob 在同一交易；失敗不能留下半份配方或蓋過其他分頁。
    if (storageUnconfirmed()) { abort(); return; }
    if ((req.result?.revision || 0) !== expectedRevision) { failure = new Error('另一分頁已更新筆記。請先保留草稿，再重新開啟此頁。'); abort(); return; }
    try {
      store.put({ revision: expectedRevision + 1, data: next }, 'library');
      for (const change of mediaChanges) change.blob ? tx.objectStore('media').put(change.blob, change.id) : tx.objectStore('media').delete(change.id);
      // metadata、失去關聯的副本及 chunks 同一交易；中斷不能留下半刪的筆記。
      if (cleanup) {
        for (const id of cleanup.mediaIds) tx.objectStore('media').delete(id);
        for (const id of cleanup.chunkIds) tx.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
      }
    } catch (error) { failure = error; abort(); }
  };
  try { await done; } catch (error) { throw storageUnconfirmed() ? storageFailure.signal.reason : signal?.aborted ? signal.reason : failure || error; }
  finally { req.onsuccess = null; }
  return { revision: expectedRevision + 1, data: next };
}
/** @param {string} id @returns {Promise<Blob | undefined>} */
export async function readMedia(id) { const db = await openStore(); return request(db.transaction('media').objectStore('media').get(id)); }
export async function readMediaKeys() { const db = await openStore(); return request(db.transaction('media').objectStore('media').getAllKeys()); }
const cloudWorkUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export async function readCloudWork(id) {
  if (typeof id !== 'string' || !cloudWorkUuid.test(id)) return undefined;
  const db = await openStore(); return request(db.transaction('metadata').objectStore('metadata').get(`cloud-work:${id}`));
}
export async function saveCloudWork(id, work, signal) {
  if (typeof id !== 'string' || !cloudWorkUuid.test(id)) throw new Error('雲端工作識別無效。');
  const db = await openStore(); signal?.throwIfAborted();
  const tx = db.transaction('metadata', 'readwrite'), { done } = completed(tx, signal);
  // 工作採新增且不可改寫，另一分頁不會把已開始的快照改成不同來源；保留中斷工作供明確重試。
  tx.objectStore('metadata').add(work, `cloud-work:${id}`); await done;
}
/** @param {unknown} value */
function partyGoalRevision(value) {
  if (value === undefined || value === null) return 0;
  if (value && typeof value === 'object' && !Array.isArray(value) && 'revision' in value && 'goal' in value) {
    return Number.isSafeInteger(value.revision) && Number(value.revision) >= 1 ? Number(value.revision) : null;
  }
  // 舊版未包 revision 的目標紀錄視作 revision 1，避免與新版多分頁檢查失配。
  return 1;
}
/** 讀取獨立保存於 metadata store 的舞會倒數目標與版本，不影響 Library 與 v1/v2 備份結構。 @returns {Promise<import('./types').PartyGoalState>} */
export async function readPartyGoal() {
  const db = await openStore();
  const raw = await request(db.transaction('metadata').objectStore('metadata').get(PARTY_GOAL_KEY));
  if (raw === undefined || raw === null) return { revision: 0, goal: null };
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'revision' in raw && 'goal' in raw) {
    if (!Number.isSafeInteger(raw.revision) || Number(raw.revision) < 1) throw new Error('舞會目標版本無效；沒有重置資料。');
    const goal = raw.goal === null ? null : (() => { try { return validatePartyGoal(raw.goal); } catch { return null; } })();
    return { revision: Number(raw.revision), goal };
  }
  // 相容舊版直接存放的目標物件，視作 revision 1。
  const goal = (() => { try { return validatePartyGoal(raw); } catch { return null; } })();
  return { revision: 1, goal };
}
/** @param {import('./types').PartyGoal | null} goal @param {number} expectedRevision @param {AbortSignal} [signal] @returns {Promise<import('./types').PartyGoalState>} */
export async function writePartyGoal(goal, expectedRevision, signal) {
  const validated = goal === null ? null : validatePartyGoal(goal);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error('舞會目標版本無效，未寫入。');
  const db = await openStore(); signal?.throwIfAborted();
  const tx = db.transaction('metadata', 'readwrite'), { done, abort } = completed(tx, signal), store = tx.objectStore('metadata');
  let failure;
  const req = store.get(PARTY_GOAL_KEY);
  req.onsuccess = () => {
    // 同一 readwrite 交易內比對版本（清除也保留遞增墓碑），避免多分頁靜默互相覆蓋或 ABA 誤刪。
    if (storageUnconfirmed()) { abort(); return; }
    const currentRevision = partyGoalRevision(req.result);
    if (currentRevision === null || currentRevision !== expectedRevision) {
      failure = new Error(currentRevision === null
        ? '舞會目標版本無效；原資料保留，未寫入。'
        : '另一分頁已更新舞會目標。請保留草稿後，重新開啟此頁再儲存。');
      abort();
      return;
    }
    try {
      store.put({ revision: expectedRevision + 1, goal: validated }, PARTY_GOAL_KEY);
    } catch (error) { failure = error; abort(); }
  };
  try { await done; } catch (error) { throw storageUnconfirmed() ? storageFailure.signal.reason : signal?.aborted ? signal.reason : failure || error; }
  finally { req.onsuccess = null; }
  return { revision: expectedRevision + 1, goal: validated };
}
/** @param {string} id @param {number} index @param {Blob} blob */
export async function saveChunk(id, index, blob) {
  if (!Number.isSafeInteger(index) || index < 0 || !(blob instanceof Blob) || !blob.size) throw new Error('錄影片段的順序或內容無效，未寫入。');
  const db = await openStore(), tx = db.transaction('chunks', 'readwrite'), { done, abort } = completed(tx);
  // 同一塊不能覆寫；重複通知必須保留第一份並回報錯誤。
  let failure;
  try { tx.objectStore('chunks').add(blob, [id, index]); } catch (error) { failure = error; abort(); }
  try { await done; } catch (error) { throw storageUnconfirmed() ? storageFailure.signal.reason : failure || error; }
}
/** @param {string} id */
export async function recoverChunks(id) {
  const db = await openStore(), store = db.transaction('chunks').objectStore('chunks'), range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
  const [chunks, keys] = await Promise.all([request(store.getAll(range)), request(store.getAllKeys(range))]);
  const blob = assembleChunks(chunks.map((blob, index) => ({ index: Array.isArray(keys[index]) && keys[index].length === 2 ? Number(keys[index][1]) : -1, blob })));
  // Safari 可能讓組合 Blob 仍共用 chunks 的底層檔案；先取得獨立 bytes，清 chunks 才不會連新原片一起失效。
  const bytes = await blob.arrayBuffer();
  if (bytes.byteLength !== blob.size) throw new Error('錄影片段讀回長度不符；原片段仍保留，請重試。');
  return new Blob([bytes], { type: blob.type });
}
/** @param {string} id */
export async function clearChunks(id) {
  const db = await openStore(), tx = db.transaction('chunks', 'readwrite'), { done, abort } = completed(tx);
  let failure;
  try { tx.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])); } catch (error) { failure = error; abort(); }
  try { await done; } catch (error) { throw storageUnconfirmed() ? storageFailure.signal.reason : failure || error; }
}
/** @template T @param {string} id @param {() => Promise<T>} action @returns {Promise<T>} */
export async function withTakeLock(id, action) {
  if (!navigator.locks) throw new Error('此瀏覽器無法安全處理錄影恢復，請改用受測的桌面 Chrome；筆記與播放器仍可使用。');
  return navigator.locks.request(`dance-stamp:take:${id}`, { ifAvailable: true }, lock => {
    if (!lock) throw new Error('另一個分頁仍在錄影或恢復這個 take，請先停止該分頁。');
    return action();
  });
}
