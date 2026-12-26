/* 檔案用途：合併斷網重開與容量、快取損壞降級及雙舊分頁 SW 更新生命週期回歸。所在層：隔離 PWA 瀏覽器回歸。主要關聯：helpers.js、web/offline.js、web/sw.js、web/storage.js。 */
import { resolve } from 'node:path';
import { assert, openComparisonPair, openPanel, readLibrarySnapshot, setField, waitControlsEnabled, waitOfflineReady, withIdbPutFault } from './helpers.js';

async function runOfflineStorage(page, media) {
  const origin = new URL(page.url()).origin;
  await page.addInitScript(() => {
    window.syntheticPersistMode = 'denied'; window.syntheticPersistCalls = 0;
    Object.defineProperty(navigator.storage, 'persist', { value: async () => { window.syntheticPersistCalls++; if (window.syntheticPersistMode === 'error') throw new Error('synthetic persist'); return window.syntheticPersistMode === 'allowed'; } });
    Object.defineProperty(navigator.storage, 'estimate', { value: async () => ({ usage: 15 * 1048576, quota: 16 * 1048576 }) });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { throw new Error('此測試禁止相機'); } });
  });
  await page.goto(origin); await waitControlsEnabled(page); await waitOfflineReady(page);
  await openComparisonPair(page, resolve(media, 'comparison/reference.mp4'), resolve(media, 'comparison/self-1.mp4'));
  await page.locator('#copy-reference').click(); await waitControlsEnabled(page);
  await page.locator('#copy-self').click(); await waitControlsEnabled(page);
  await page.locator('#mark').click(); await page.locator('#marker-title').fill('離線前合成標記');
  await page.locator('#marker-form').evaluate(f => f.requestSubmit()); await waitControlsEnabled(page);
  const saved = await readLibrarySnapshot(page);
  for (const mode of ['quota', 'abort', 'cancel']) {
    await withIdbPutFault(page, { storeName: 'media', mode, cancelId: 'stop', errorMessage: 'synthetic storage quota' }, async () => {
      await page.locator('#copy-reference').click(); await waitControlsEnabled(page);
    });
    assert(JSON.stringify(await readLibrarySnapshot(page)) === JSON.stringify(saved) && await page.evaluate(async id => !!await (await import('/storage.js')).readMedia(id), saved.data.assets.find(a => a.kind === 'reference').id), mode + ' 破壞舊副本或筆記');
  }
  await openPanel(page, 'offline-panel');
  assert(await page.evaluate(() => window.syntheticPersistCalls === 0), '未點按就請求 persist');
  assert((await page.locator('#capacity-status').textContent()).includes('可用 1.0 MiB'), '容量沒有顯示實際 API 回傳估計');
  for (const mode of ['denied', 'error', 'allowed']) {
    await page.evaluate(value => { window.syntheticPersistMode = value; }, mode);
    await page.locator('#request-persist').click(); await page.waitForFunction(() => !document.getElementById('request-persist').disabled);
    const text = await page.locator('#persistence-status').textContent();
    assert(text.includes(mode === 'denied' ? '未允許' : mode === 'error' ? '失敗' : '已允許'), 'persist 結果說法不實');
    assert(JSON.stringify(await readLibrarySnapshot(page)) === JSON.stringify(saved), 'persist 改了筆記');
  }
  await page.context().setOffline(true); await page.reload(); await waitControlsEnabled(page);
  assert(await page.evaluate(() => !!navigator.serviceWorker.controller), '斷網後沒有受離線服務控制');
  await page.locator('#library').selectOption(saved.data.videos[0].id); await page.locator('#open-library').click(); await waitControlsEnabled(page);
  await page.getByRole('button', { name: '開啟自拍／恢復', exact: true }).click(); await waitControlsEnabled(page);
  assert(await page.locator('#reference').evaluate(v => v.readyState >= 2) && await page.locator('#self').evaluate(v => v.readyState >= 2), '斷網重開沒有取回保存雙片');
  assert(JSON.stringify((await readLibrarySnapshot(page)).data.markers) === JSON.stringify(saved.data.markers), '斷網重開丟失標記');
  for (const [id, value] of [['start', '12'], ['end', '17'], ['offset', '4']]) await setField(page, id, value);
  await page.locator('#export').click(); await waitControlsEnabled(page);
  assert((await page.locator('#status').textContent()).includes('已成檔'), '斷網雙片無法輸出');
  const download = page.waitForEvent('download'); await page.locator('#output-download').click(); await (await download).saveAs(resolve(media, 'media-probe/offline-existing-vs.mp4'));
  // 直接移除這個隔離 context 的一個公開資源，必須回報不完整而非只看 SW 是否註冊。
  const afterExport = await readLibrarySnapshot(page);
  await page.evaluate(async () => { const keys = await caches.keys(); for (const key of keys.filter(k => k.startsWith('dance-stamp-web-'))) await (await caches.open(key)).delete('/timeline.js'); });
  await openPanel(page, 'offline-panel'); await page.locator('#check-offline').click();
  await page.waitForFunction(() => document.getElementById('offline-status').textContent.includes('不完整'));
  assert(JSON.stringify(await readLibrarySnapshot(page)) === JSON.stringify(afterExport), '快取缺檔改動私人資料');
  await page.context().setOffline(false); await page.evaluate(async () => { await fetch('/timeline.js'); });
  await page.locator('#check-offline').click(); await waitOfflineReady(page);
  await page.setViewportSize({ width: 390, height: 844 });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), '離線容量窄版溢出');
  await page.screenshot({ path: resolve(media, 'offline13-status.png'), fullPage: true });
  await page.locator('#offline-panel').screenshot({ path: resolve(media, 'offline13-capacity.png') });
  const first = await page.context().browser().newContext();
  try { await first.setOffline(true); const empty = await first.newPage(); let failed = false; try { await empty.goto(origin); } catch { failed = true; } assert(failed, '未快取環境竟冒充可首次離線開站'); }
  finally { await first.close(); }
  return { persistOnlyOnClick: true, deniedErrorAndAllowedTruthful: true, quotaAbortAndCancelKeepOldCopy: true, estimatedCapacityNotGuarantee: true, offlineReopensNotesAndTwoCopies: true, offlineExportsRealVs: true, missingCacheReportedAndRepaired: true, firstOfflineStartUnsupported: true, narrowLayout: true };
}

async function runCacheFailure(entry) {
  const context = await entry.context().browser().newContext(), page = await context.newPage();
  const snapshot = () => page.evaluate(async () => {
    const { readLibrary, readMedia } = await import('/storage.js'), library = await readLibrary();
    return { library, blob: await (await readMedia(library.data.assets[0].id)).text() };
  });
  try {
    await page.goto(new URL(entry.url()).origin); await waitOfflineReady(page); await page.reload(); await waitOfflineReady(page);
    const expected = await page.evaluate(async () => await (await fetch('/timeline.js')).text());
    // 只保存合成描述與不可播放的 sentinel bytes；不需要真人媒體或相機。
    await page.evaluate(async () => {
      const { readLibrary, writeLibrary } = await import('/storage.js'), { data, revision } = await readLibrary();
      const videoId = crypto.randomUUID(), assetId = crypto.randomUUID(), blob = new Blob(['synthetic preserved bytes']);
      data.videos.push({ id: videoId, title: '合成快取故障筆記', durationMs: 15000, revision: 1 });
      data.assets.push({ id: assetId, videoId, kind: 'reference', byteLength: blob.size, mimeType: 'video/mp4' });
      data.markers.push({ id: crypto.randomUUID(), videoId, title: '合成標記', note: '保留', startMs: 1000, revision: 1 });
      await writeLibrary(data, revision, { id: assetId, blob });
    });
    const before = await snapshot(), worker = context.serviceWorkers().find(w => new URL(w.url()).pathname === '/sw.js');
    assert(worker, '沒有真正的 Service Worker');
    await page.evaluate(() => {
      const descriptor = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
      window.offlineOrderResponses = []; window.offlineOrderDescriptor = descriptor;
      // 只旁聽真正訊息送達；原 handler 接收同一個事件，避免靠固定等待猜遲到回覆已被處理。
      Object.defineProperty(MessagePort.prototype, 'onmessage', { ...descriptor, set(handler) {
        descriptor.set.call(this, typeof handler === 'function' ? function (event) {
          const result = handler.call(this, event);
          if (typeof event.data?.complete === 'boolean') window.offlineOrderResponses.push({ complete: event.data.complete, trusted: event.isTrusted });
          return result;
        } : handler);
      } });
    });
    await worker.evaluate(() => {
      const original = MessagePort.prototype.postMessage; let done, holding = true;
      self.offlineOrder = { original, ready: new Promise(r => { done = r; }) };
      // 明示延遲一份真正完整性回覆；不偽造結果，後續查詢仍由原 worker 核對實際快取。
      MessagePort.prototype.postMessage = function (value, ...args) {
        if (holding && typeof value?.complete === 'boolean') {
          holding = false; self.offlineOrder.send = () => original.call(this, value, ...args); done(value); return;
        }
        return original.call(this, value, ...args);
      };
    });
    await openPanel(page, 'offline-panel'); await page.locator('#check-offline').click();
    assert((await worker.evaluate(() => self.offlineOrder.ready)).complete === true, '未攔到真正的完整快取回覆');
    await page.evaluate(async () => { for (const name of (await caches.keys()).filter(k => k.startsWith('dance-stamp-web-'))) await (await caches.open(name)).delete('/timeline.js'); });
    await page.locator('#check-offline').click(); await page.waitForFunction(() => document.getElementById('offline-status').textContent.includes('不完整'));
    const latestStatus = await page.locator('#offline-status').textContent();
    await worker.evaluate(() => self.offlineOrder.send());
    await page.waitForFunction(() => window.offlineOrderResponses.length === 2);
    const orderedResponses = await page.evaluate(() => window.offlineOrderResponses);
    assert(orderedResponses[0].complete === false && orderedResponses[1].complete === true && orderedResponses.every(reply => reply.trusted), '沒有收到新不完整、舊完整兩份原生回覆');
    assert(await page.locator('#offline-status').textContent() === latestStatus && JSON.stringify(await snapshot()) === JSON.stringify(before), '遲到回覆誤報可離線或改動舊資料');
    await worker.evaluate(() => { MessagePort.prototype.postMessage = self.offlineOrder.original; delete self.offlineOrder; });
    await page.evaluate(() => { Object.defineProperty(MessagePort.prototype, 'onmessage', window.offlineOrderDescriptor); });
    await page.evaluate(async () => { await (await fetch('/timeline.js', { cache: 'reload' })).arrayBuffer(); });
    await page.locator('#check-offline').click(); await waitOfflineReady(page);
    await worker.evaluate(() => {
      const open = CacheStorage.prototype.open, match = Cache.prototype.match, put = Cache.prototype.put;
      const timeline = key => new URL(typeof key === 'string' ? key : key.url, self.location.origin).pathname === '/timeline.js';
      CacheStorage.prototype.open = function (...args) { if (self.cacheFault === 'open') return Promise.reject(new DOMException('synthetic cache unavailable', 'UnknownError')); return open.apply(this, args); };
      Cache.prototype.match = function (key, ...args) { if (self.cacheFault === 'match' && timeline(key)) return Promise.reject(new DOMException('synthetic cache read failure', 'UnknownError')); return match.call(this, key, ...args); };
      Cache.prototype.put = function (key, ...args) { if (self.cacheFault === 'put' && timeline(key)) return Promise.reject(new DOMException('synthetic cache quota', 'QuotaExceededError')); return put.call(this, key, ...args); };
    });
    for (const mode of ['put', 'open', 'match']) {
      await page.evaluate(async () => {
        for (const name of (await caches.keys()).filter(k => k.startsWith('dance-stamp-web-'))) await (await caches.open(name)).put('/timeline.js', new Response('synthetic corrupt module'));
      });
      await worker.evaluate(value => { self.cacheFault = value; }, mode);
      const result = await page.evaluate(async () => {
        try { const response = await fetch('/timeline.js', { cache: 'reload' }); return { status: response.status, text: await response.text() }; }
        catch (error) { return { error: String(error) }; }
      });
      assert(result.status === 200 && result.text === expected, `${mode} 快取故障阻止正確在線資源：${JSON.stringify(result)}`);
      await page.reload();
      await page.waitForFunction(() => !document.getElementById('controls')?.disabled && document.getElementById('offline-status')?.textContent.includes('不完整'));
      assert(JSON.stringify(await snapshot()) === JSON.stringify(before), `${mode} 故障改動筆記或合成副本`);
      await worker.evaluate(() => { self.cacheFault = ''; });
    }
    await page.evaluate(async () => { await fetch('/timeline.js', { cache: 'reload' }); });
    await openPanel(page, 'offline-panel'); await page.locator('#check-offline').click(); await waitOfflineReady(page);
    await context.setOffline(true); await page.reload(); await waitOfflineReady(page);
    assert(JSON.stringify(await snapshot()) === JSON.stringify(before), '修復後離線重開改動資料');
    return { realWorker: true, orderedResponses, staleRealReplyCannotClaimOfflineReady: true, corruptCacheNeverServed: true, quotaOpenAndReadFailureKeepOnlineAppUsable: true, incompleteUntilRepair: true, repairedOfflineReload: true, notesAndSyntheticBytesPreserved: true };
  } finally { await context.close(); }
}

async function runMultiTab(entry) {
  const { origin, hostname } = await entry.evaluate(() => ({ origin: location.origin, hostname: location.hostname }));
  assert(hostname === '127.0.0.1', '只能在自己的 loopback 更新主機執行');
  assert((await entry.request.get(origin + '/__test__/version?mode=current')).ok(), '不是明確啟用的更新測試主機');
  // 每輪獨立 context；測試不能把日常瀏覽器的筆記、worker 或 cache 清掉。
  const context = await entry.context().browser().newContext({ viewport: { width: 1280, height: 960 } });
  await context.addInitScript(() => {
    window.__twoTabMediaCalls = 0;
    for (const method of ['getUserMedia', 'getDisplayMedia']) if (navigator.mediaDevices?.[method]) {
      navigator.mediaDevices[method] = async () => { window.__twoTabMediaCalls++; throw new Error('此無媒體測試禁止擷取'); };
    }
  });
  const info = page => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const query = worker => new Promise((done, reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => { channel.port1.close(); reject(new Error('worker 版本回覆逾時')); }, 5000);
      channel.port1.onmessage = event => { clearTimeout(timer); channel.port1.close(); done(event.data); };
      worker.postMessage({ type: 'CHECK_OFFLINE' }, [channel.port2]);
    });
    return { active: await query(registration.active), waiting: registration.waiting ? await query(registration.waiting) : null,
      unchanged: navigator.serviceWorker.controller === window.__twoTabController,
      controllerChanges: window.__twoTabControllerChanges, mediaCalls: window.__twoTabMediaCalls,
      sentinel: window.__twoTabSentinel };
  });
  try {
    const first = await context.newPage();
    await first.goto(origin); await waitOfflineReady(first); await first.reload(); await waitControlsEnabled(first, { timeout: 15_000 }); await waitOfflineReady(first);
    await first.getByText('分類搜尋與動作庫', { exact: true }).click();
    await first.locator('#move-name').fill('合成更新保留'); await first.locator('#move-style').fill('Salsa');
    await first.locator('#move-status').selectOption('practicing'); await first.locator('#move-form button[type=submit]').click(); await waitControlsEnabled(first, { timeout: 15_000 });
    const initial = await readLibrarySnapshot(first); assert(initial.data.moves.length === 1, '基線筆記未保存');
    await first.evaluate(async () => { await (await caches.open('synthetic-twin-unrelated')).put('/synthetic-twin-sentinel', new Response('kept')); });
    // 第二個頁面必須在更新前就受舊 worker 控制；事後重開頁不能代替這個條件。
    const second = await context.newPage(); await second.goto(origin); await waitControlsEnabled(second, { timeout: 15_000 }); await waitOfflineReady(second);
    for (const page of [first, second]) await page.evaluate(() => {
      if (!navigator.serviceWorker.controller) throw new Error('舊頁尚未受控制');
      window.__twoTabController = navigator.serviceWorker.controller; window.__twoTabControllerChanges = 0;
      window.__twoTabSentinel = crypto.randomUUID();
      navigator.serviceWorker.addEventListener('controllerchange', () => window.__twoTabControllerChanges++);
    });
    const before = await info(second); assert(before.active.complete && !before.waiting, '基線版本不完整或已有候選');
    assert(await second.locator('#update-notice').isHidden(), '沒有候選卻出現頂部新版提醒');
    await first.bringToFront();
    await first.locator('#move-name').fill('合成尚未儲存草稿');
    // 只切主機並發出頁面還原事件；不得手動呼叫 update，否則測不到產品自動檢查。
    await first.evaluate(async () => { await fetch('/__test__/version?mode=next'); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
    // 等產品收到真正 waiting 訊號，再讀原生 registration；送出 update 不代表安裝已完成。
    await second.waitForFunction(() => document.getElementById('update-status').textContent.includes('新版已備妥'), null, { timeout: 15_000 });
    // 等候更新的說明不能只藏在已收合的離線面板；仍保留原草稿與舊分頁控制。
    assert(await second.locator('#update-notice').isVisible(), '候選就緒卻沒有頂部新版提醒');
    assert(await second.locator('#update-notice').textContent() === await second.locator('#update-status').textContent(), '兩處更新說明不同步');
    const bothOpen = await info(second), firstInfo = await info(first);
    assert(await first.locator('#move-name').inputValue() === '合成尚未儲存草稿', '自動檢查新版遺失尚未儲存草稿');
    assert(firstInfo.mediaCalls === 0 && firstInfo.unchanged && firstInfo.controllerChanges === 0, '第一個舊頁要求擷取或被重載／接管');
    assert(bothOpen.active.version === before.active.version && bothOpen.waiting?.version === before.active.version + '-next', '兩個舊頁開著時版本不符：' + JSON.stringify({ before, bothOpen, firstInfo }));
    assert(bothOpen.unchanged && bothOpen.controllerChanges === 0, '兩個舊頁開著時被接管');
    // 明確按更新也不能繞過本頁草稿，或把另一個分頁的工作一起強制接管。
    await first.locator('#apply-update').click();
    await first.getByText('請先停止播放／相機、完成錄影或匯出，並保存或取消未完成編輯，再按「立即更新」。目前工作保留。', { exact: true }).waitFor();
    assert(await first.locator('#move-name').inputValue() === '合成尚未儲存草稿', '立即更新丟失本頁草稿');
    await second.locator('#apply-update').click();
    await second.getByText('其他本站分頁仍開著。請先保存並關閉其他分頁，再按「立即更新」；目前工作保留。', { exact: true }).waitFor();
    assert((await info(second)).unchanged && (await info(first)).unchanged, '多分頁拒絕後仍被接管');
    await first.close();
    // 用真正保存與新導航跨過事件循環，不靠固定睡眠猜測 waiting 是否還在。
    await second.getByText('分類搜尋與動作庫', { exact: true }).click();
    await second.getByRole('button', { name: '編輯動作／狀態', exact: true }).click();
    await second.locator('#move-name').fill('合成更新保留完成'); await second.locator('#move-form button[type=submit]').click(); await waitControlsEnabled(second, { timeout: 15_000 });
    const saved = await readLibrarySnapshot(second);
    assert(saved.data.moves.length === 1 && saved.data.moves[0].id === initial.data.moves[0].id && saved.data.moves[0].name === '合成更新保留完成', '第一頁關閉後第二頁不能保存原筆記');
    const survivor = await info(second);
    assert(survivor.unchanged && survivor.controllerChanges === 0 && survivor.sentinel === before.sentinel && survivor.waiting?.version === before.active.version + '-next', '第二個舊頁仍在時候選已接管或重載');
    const third = await context.newPage(); await third.goto(origin); await waitControlsEnabled(third, { timeout: 15_000 }); await waitOfflineReady(third);
    const thirdInfo = await info(third);
    assert(thirdInfo.active.version === before.active.version && thirdInfo.waiting?.version === before.active.version + '-next', '第二舊頁仍在時新導航已換版');
    assert(survivor.mediaCalls === 0 && thirdInfo.mediaCalls === 0, '無媒體演練卻要求擷取');
    await second.close(); await third.close();
    const reopened = await context.newPage(); await reopened.goto(origin); await waitControlsEnabled(reopened, { timeout: 15_000 });
    await reopened.waitForFunction(() => document.getElementById('offline-status').textContent.includes('-next'), null, { timeout: 15_000 });
    const after = await info(reopened);
    assert(await reopened.locator('#update-notice').isHidden(), '已更新卻仍顯示等待提醒');
    assert(after.active.version === before.active.version + '-next' && !after.waiting, '全部舊頁關閉後候選未啟用');
    assert(JSON.stringify(await readLibrarySnapshot(reopened)) === JSON.stringify(saved), '新版本改動了已保存資料');
    assert(await reopened.evaluate(async () => (await (await caches.open('synthetic-twin-unrelated')).match('/synthetic-twin-sentinel'))?.text()) === 'kept', '更新清除了無關 cache');
    assert(after.mediaCalls === 0, '重開頁要求擷取');
    // 保留原來「關閉全部舊頁」的全部斷言，再以另一個真正候選驗證單頁同意後立即換版。
    await reopened.evaluate(async () => { await fetch('/__test__/version?mode=current'); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
    await reopened.locator('#apply-update').waitFor({ state: 'visible' });
    const beforeConsent = await info(reopened);
    assert(beforeConsent.active.version === after.active.version && beforeConsent.waiting?.version === before.active.version, '未同意前已套用另一候選');
    await Promise.all([reopened.waitForEvent('load'), reopened.locator('#apply-update').click()]);
    await waitControlsEnabled(reopened, { timeout: 15_000 }); await waitOfflineReady(reopened);
    assert((await info(reopened)).active.version === before.active.version, '按立即更新後沒有載入候選');
    assert(await reopened.locator('#apply-update').isHidden(), '換版後仍顯示立即更新');
    assert(JSON.stringify(await readLibrarySnapshot(reopened)) === JSON.stringify(saved), '立即換版改動已存筆記');
    assert(await reopened.evaluate(async () => (await (await caches.open('synthetic-twin-unrelated')).match('/synthetic-twin-sentinel'))?.text()) === 'kept', '立即換版清除無關 cache');
    return { automaticPageshowCheckWithoutManualUpdate: true, unsavedDraftPreserved: true,
      twoOldControlledPagesBeforeUpdate: true, candidateWaitsWithBothOpen: true, firstPageClosedSecondPageStillControlled: true,
      survivorSavesSameMove: true, survivorNotReloadedOrTakenOver: true, thirdNavigationUsesOldActiveWorker: true,
      activatesAfterRemainingOldPagesClose: true, exactSavedLibraryPreserved: true, unrelatedCachePreserved: true,
      explicitUpdateBlocksDraftAndOtherTabs: true, singleTabConsentActivatesAndReloads: true,
      cameraMicrophoneAndScreenCaptureCalls: 0, beforeVersion: before.active.version, afterVersion: after.active.version };
  } finally { await context.close(); }
}

export default async function offlineSuite(page, { mode, media }) {
  if (mode === 'storage') return runOfflineStorage(page, media);
  if (mode === 'cache-failure') return runCacheFailure(page);
  if (mode === 'multi-tab') return runMultiTab(page);
  throw new Error(`未知 offline-suite 模式：${mode}`);
}
