/* 檔案用途：合併合成相機故障與恢復、有拍數倒數完整錄影及早停／短片完整性回歸。所在層：隔離合成媒體回歸。主要關聯：helpers.js、web/main.js、web/storage.js。 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { assert, openComparisonPair, openPanel, readLibrary, saveAndVerifyDownload, setField, verifyFileDigest, waitControlsEnabled, waitIdle } from './helpers.js';

async function openCameraControl(page, buttonId) {
  await openPanel(page, 'camera-tools');
  await page.locator(`#${buttonId}`).click();
  await waitIdle(page);
}

async function runFaults(page, media) {
  const origin = new URL(page.url()).origin, checks = {};
  const stage = value => page.evaluate(v => { window.capture9Stage = v; }, value);
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices), NativeRecorder = window.MediaRecorder;
    window.captureTracks = []; window.captureRequests = []; window.captureRecorders = []; window.captureRecorderEvents = new WeakMap();
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!window.__danceSyntheticCameraOnly) throw new Error('必須使用合成相機');
      window.captureRequests.push(constraints);
      if (window.captureFailNext) { const name = window.captureFailNext; window.captureFailNext = null; throw new DOMException('synthetic device error', name); }
      const stream = await original(constraints); window.captureTracks.push(...stream.getTracks()); return stream;
    };
    window.MediaRecorder = class extends NativeRecorder {
      constructor(...args) {
        super(...args); window.captureRecorders.push(this);
        // 從建立時旁聽，才不漏掉已由 timeslice 送出的非空資料；stop 的最後一包可合法為空。
        // 每個實例分開記錄，格式啟動失敗後的 fallback 不能混進本輪成功編碼器。
        const events = []; window.captureRecorderEvents.set(this, events);
        for (const name of ['start', 'dataavailable', 'stop', 'error']) this.addEventListener(name, event => events.push({ name, trusted: event.isTrusted, bytes: event.data?.size }));
      }
    };
    window.confirm = () => true;
  });
  await page.goto(origin);
  await page.locator('#reference-file').setInputFiles(resolve(media, 'media-probe/reference.mp4')); await waitIdle(page);
  await page.locator('#end').fill('15');
  await page.locator('#copy-reference').click(); await waitIdle(page);
  const videoId = await page.locator('#library').inputValue();
  await page.locator('#self-file').setInputFiles(resolve(media, 'media-probe/reference.mp4')); await waitIdle(page);
  await page.locator('#copy-self').click(); await waitIdle(page);
  const originalTake = (await readLibrary(page)).takes.at(-1);
  for (const button of ['capture', 'new-take']) {
    await openCameraControl(page, 'camera');
    await page.evaluate(() => { window.confirm = () => false; });
    await page.locator(`#${button}`).click(); await waitIdle(page);
    assert((await readLibrary(page)).takes.length === 1 && await page.evaluate(() => window.captureTracks.every(t => t.readyState === 'ended') && !document.getElementById('preview').srcObject), '確認框取消後仍開相機或變更舊 take');
    await page.evaluate(() => { window.confirm = () => true; });
  }
  checks.decliningCaptureOrNextTakeClosesPreview = true;
  for (const [name, message] of [['NotAllowedError', '允許相機'], ['NotReadableError', '其他程式']]) {
    await page.evaluate(value => { window.captureFailNext = value; }, name);
    await openCameraControl(page, 'camera');
    assert((await page.locator('#status').textContent()).includes(message) && await page.locator('#preview').evaluate(v => !v.srcObject), '相機失敗沒有中文重試說明或仍留串流');
  }
  const calls = await page.evaluate(() => window.captureRequests.length);
  await openPanel(page, 'camera-tools'); await page.locator('#camera-facing').selectOption('environment');
  assert(await page.evaluate(() => window.captureRequests.length) === calls, '切鏡頭選項就自動取用相機');
  await page.evaluate(() => { window.captureFailNext = 'OverconstrainedError'; });
  await openCameraControl(page, 'camera');
  assert((await page.locator('#status').textContent()).includes('後鏡頭') && await page.evaluate(() => window.captureRequests.at(-1).video.facingMode.exact === 'environment'), '後鏡頭缺少被靜默換成前鏡頭');
  await openPanel(page, 'camera-tools'); await page.locator('#camera-facing').selectOption('user');
  await openCameraControl(page, 'camera');
  assert(await page.locator('.body-guide').isVisible() && await page.locator('#preview').evaluate(v => v.muted && v.srcObject.getAudioTracks().length === 0), '缺少全身取景框或開啟麥克風');
  await page.locator('#capture').click(); await page.waitForFunction(() => document.getElementById('status').textContent.includes('秒後開始'));
  await page.locator('#stop').click(); await waitIdle(page);
  await setField(page, 'offset', '0.1');
  let data = await readLibrary(page);
  assert(data.takes.at(-1).state === 'failed' && data.recipes.find(r => r.takeId === originalTake.id).offsetMs === 100 && data.recipes.find(r => r.takeId === data.takes.at(-1).id).offsetMs === 0, '倒數取消後仍錯綁舊自拍');
  checks.permissionBusyRearRetryAndCountdownCancel = true;
  await openCameraControl(page, 'new-take');
  assert(await page.locator('#start').isEnabled() && (await readLibrary(page)).takes.some(t => t.id === originalTake.id), '準備新段刪掉舊 take 或沒有解鎖');
  await page.locator('#end').fill('14'); await openCameraControl(page, 'camera');
  const countBeforeInvalid = (await readLibrary(page)).takes.length;
  await page.locator('#capture').click(); await waitIdle(page);
  assert((await page.locator('#status').textContent()).includes('15 到 60 秒') && (await readLibrary(page)).takes.length === countBeforeInvalid, '短錄影未拒絕或產生假工作');
  await page.locator('#end').fill('15'); await openCameraControl(page, 'camera');
  await page.locator('#capture').click(); await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('錄影中'));
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.captureTracks.at(-1).dispatchEvent(new Event('mute'))); await waitIdle(page);
  data = await readLibrary(page); const partial = data.takes.at(-1);
  assert(partial.state === 'interrupted' && await page.evaluate(() => window.captureTracks.every(t => t.readyState === 'ended')), '相機 mute 沒有停止／標示中斷／釋放');
  await page.locator('#takes li').last().getByRole('button', { name: '開啟自拍／恢復', exact: true }).click(); await waitIdle(page);
  assert((await readLibrary(page)).takes.find(t => t.id === partial.id).state === 'interrupted' && (await page.locator('#status').textContent()).includes('仍標示中斷'), '開啟中斷原片後被當成完整成功');
  checks.partialStaysInterruptedOnReopen = true;
  await openCameraControl(page, 'new-take'); await openCameraControl(page, 'camera');
  await page.locator('#capture').click(); await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('錄影中'));
  await page.waitForTimeout(1200); await page.evaluate(() => window.captureRecorders.at(-1).dispatchEvent(new Event('error'))); await waitIdle(page);
  assert((await readLibrary(page)).takes.at(-1).state === 'interrupted' && await page.evaluate(() => window.captureTracks.every(t => t.readyState === 'ended')), '編碼 error 被標成成功或相機未關');
  checks.encoderFailureKeepsRecoverableState = true;
  const interruptedCases = [];
  for (const cause of ['ended', 'rotation', 'freeze', 'visibility', 'resize']) {
    await stage(cause);
    await openCameraControl(page, 'new-take'); await openCameraControl(page, 'camera');
    await page.locator('#capture').click(); await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('錄影中'));
    await page.waitForTimeout(1100);
    await page.evaluate(value => {
      if (value === 'ended') window.captureTracks.at(-1).dispatchEvent(new Event('ended'));
      if (value === 'rotation') window.dispatchEvent(new Event('orientationchange'));
      if (value === 'freeze') document.dispatchEvent(new Event('freeze'));
      if (value === 'visibility') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        try { document.dispatchEvent(new Event('visibilitychange')); } finally { delete document.hidden; }
      }
      if (value === 'resize') {
        const video = document.getElementById('preview'); Object.defineProperty(video, 'videoWidth', { configurable: true, value: video.videoWidth + 1 });
        try { video.dispatchEvent(new Event('resize')); } finally { delete video.videoWidth; }
      }
    }, cause);
    await waitIdle(page);
    const take = (await readLibrary(page)).takes.at(-1);
    assert(take.state === 'interrupted' && await page.evaluate(() => window.captureTracks.every(t => t.readyState === 'ended')), `合成 ${cause} 中斷沒有停止並保留狀態`);
    interruptedCases.push({ cause, state: take.state });
  }
  checks.simulatedInterruptions = interruptedCases;
  for (const target of ['chunks', 'media']) {
    await stage(`quota:${target}`);
    await openCameraControl(page, 'new-take'); await openCameraControl(page, 'camera');
    await page.evaluate(storeTarget => {
      const method = storeTarget === 'chunks' ? 'add' : 'put', original = IDBObjectStore.prototype[method];
      window.restoreCaptureQuota = () => { IDBObjectStore.prototype[method] = original; };
      IDBObjectStore.prototype[method] = function (...args) { if (this.name === storeTarget) throw new DOMException('synthetic quota', 'QuotaExceededError'); return original.apply(this, args); };
    }, target);
    try {
      await page.locator('#capture').click();
      if (target === 'media') {
        await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('錄影中')); await page.waitForTimeout(1100); await page.locator('#stop').click();
      }
      await waitIdle(page);
      const take = (await readLibrary(page)).takes.at(-1);
      assert(take.state === 'interrupted' && await page.locator('#take-download').isVisible(), `${target} quota 錯誤未保留原片或被當成成功`);
    } finally { await page.evaluate(() => window.restoreCaptureQuota()); }
  }
  checks.chunkAndMediaQuotaKeepRawDownload = true;
  await stage('chunk-recovery');
  const cases = await page.evaluate(async originalId => {
    const store = await import('/storage.js'), saved = await store.readLibrary(), original = saved.data.takes.find(t => t.id === originalId), originalBlob = await store.readMedia(original.cameraAssetId);
    const results = [];
    for (const kind of ['valid', 'gap', 'corrupt']) {
      const assetId = crypto.randomUUID(), takeId = crypto.randomUUID();
      saved.data.assets.push({ id: assetId, kind: 'take', byteLength: 0, mimeType: 'video/mp4' });
      saved.data.takes.push({ ...original, id: takeId, cameraAssetId: assetId, state: 'recording', captureTiming: undefined });
      saved.data.recipes.push({ id: crypto.randomUUID(), takeId, offsetMs: 0, referenceMirror: false, selfMirror: false, layout: 'side-by-side', audioSource: 'reference', revision: 1 });
      const blob = kind === 'corrupt' ? new Blob(['synthetic undecodable'], { type: 'video/mp4' }) : originalBlob, bytes = await blob.arrayBuffer(), middle = Math.floor(bytes.byteLength / 2);
      // 每塊使用獨立 bytes，貼近 MediaRecorder 輸出，避免 Safari 的持久化 slice 共用母片干擾恢復驗證。
      await store.saveChunk(assetId, 0, new Blob([bytes.slice(0, middle)], { type: blob.type })); await store.saveChunk(assetId, kind === 'gap' ? 2 : 1, new Blob([bytes.slice(middle)], { type: blob.type }));
      let duplicateRejected = false;
      try { await store.saveChunk(assetId, 0, new Blob(['overwrite'], { type: blob.type })); } catch { duplicateRejected = true; }
      if (!duplicateRejected) throw new Error('重複 index 覆寫原 chunk');
      results.push({ kind, assetId, takeId, index: saved.data.takes.length - 1 });
    }
    await store.writeLibrary(saved.data, saved.revision); return results;
  }, originalTake.id);
  await page.reload(); await page.locator('#library').selectOption(videoId); await page.locator('#open-library').click(); await waitIdle(page);
  const valid = cases.find(c => c.kind === 'valid');
  await page.locator('#takes li').nth(valid.index).getByRole('button', { name: '開啟自拍／恢復', exact: true }).click(); await waitIdle(page);
  assert((await readLibrary(page)).takes.find(t => t.id === valid.takeId).state === 'interrupted' && await page.locator('#self').evaluate(v => v.readyState >= 2), '連續 chunks 恢復沒有讀回或誤稱完整錄影');
  const corrupt = cases.find(c => c.kind === 'corrupt'), beforeSource = await page.locator('#self').getAttribute('src');
  await page.locator('#takes li').nth(corrupt.index).getByRole('button', { name: '開啟自拍／恢復', exact: true }).click(); await waitIdle(page);
  assert((await readLibrary(page)).takes.find(t => t.id === corrupt.takeId).state === 'interrupted' && await page.locator('#self').getAttribute('src') === beforeSource, '壞暫存被標成成功或破壞原播放器');
  const gap = cases.find(c => c.kind === 'gap');
  await page.locator('#takes li').nth(gap.index).getByRole('button', { name: '開啟自拍／恢復', exact: true }).click(); await waitIdle(page);
  const recovery = await page.evaluate(async rows => {
    const store = await import('/storage.js'), saved = await store.readLibrary(), db = await new Promise(done => { const req = indexedDB.open('dance-stamp', 1); req.onsuccess = () => done(req.result); });
    try {
      const counts = await Promise.all(rows.map(c => new Promise(done => { const req = db.transaction('chunks').objectStore('chunks').count(IDBKeyRange.bound([c.assetId, 0], [c.assetId, Number.MAX_SAFE_INTEGER])); req.onsuccess = () => done({ kind: c.kind, chunks: req.result }); })));
      return { counts, ready: rows.map(c => ({ kind: c.kind, state: saved.data.takes.find(t => t.id === c.takeId).state, present: saved.data.assets.find(a => a.id === c.assetId).state })) };
    } finally { db.close(); }
  }, cases);
  assert(recovery.counts.find(c => c.kind === 'valid').chunks === 0 && recovery.counts.filter(c => c.kind !== 'valid').every(c => c.chunks === 2) && recovery.ready.every(c => c.state !== 'ready'), `恢復刪掉壞資料或誤標成功：${JSON.stringify(recovery)}`);
  checks.chunkSequenceDuplicateDecodeAndRecovery = recovery;
  assert(await page.evaluate(() => window.captureRequests.every(c => c.audio === false) && window.captureTracks.every(t => t.readyState === 'ended')), '測試結束仍有相機或曾請求麥克風');
  // 當頁能播放可能仍借用舊 chunks；重新載入後比完整 bytes，才證明清理沒有破壞已存原片。
  await page.reload(); await waitIdle(page);
  checks.recoveredBytesAfterReload = await page.evaluate(async ids => {
    const store = await import('/storage.js'), source = await store.readMedia(ids[0]), recovered = await store.readMedia(ids[1]);
    if (!source || !recovered) return false;
    const left = new Uint8Array(await source.arrayBuffer()), right = new Uint8Array(await recovered.arrayBuffer());
    return left.length > 0 && left.length === right.length && left.every((byte, index) => byte === right[index]);
  }, [originalTake.cameraAssetId, valid.assetId]);
  assert(checks.recoveredBytesAfterReload, '清 chunks 後重開的恢復原片缺少或 bytes 改變');
  // 原恢復案例全部完成後才追加：狀態更新也可能失敗，不能因第二個錯誤弄丟真正早停的原片。
  const full = () => page.evaluate(async () => {
    const store = await import('/storage.js'), db = await store.openStore();
    const read = request => new Promise((done, reject) => { request.onsuccess = () => done(request.result); request.onerror = () => reject(request.error); });
    const tx = db.transaction(['metadata', 'media', 'chunks']);
    const values = await Promise.all([read(tx.objectStore('metadata').get('library')), read(tx.objectStore('media').getAllKeys()), read(tx.objectStore('media').getAll()), read(tx.objectStore('chunks').getAllKeys()), read(tx.objectStore('chunks').getAll())]);
    const rows = async (keys, blobs) => Promise.all(blobs.map(async (blob, index) => ({ id: keys[index], bytes: blob.size, type: blob.type, hash: [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('') })));
    return { saved: values[0], media: await rows(values[1], values[2]), chunks: await rows(values[3], values[4]) };
  });
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  await page.locator('#library').selectOption(videoId); await page.locator('#open-library').click(); await waitIdle(page);
  await page.locator(`[data-focus-key="take:${originalTake.id}:open"]`).click(); await waitIdle(page);
  await page.locator('#end').fill('3'); await page.locator('#end').press('Tab'); await waitIdle(page);
  await page.locator('#export').click(); await waitIdle(page); assert(await page.locator('#output-download').isVisible(), '停止狀態失敗基準沒有真正 VS');
  await page.locator('#end').fill('15'); await page.locator('#end').press('Tab'); await waitIdle(page);
  await page.locator('#mark').click(); await page.locator('#marker-title').fill('合成狀態失敗保留'); await page.locator('#marker-note').fill('新片狀態保存失敗不能刪掉這份筆記'); await page.locator('#marker-form button[type=submit]').click(); await waitIdle(page);
  const before = await full(), artifact = before.saved.data.exports.at(-1), expectedVs = before.media.find(row => row.id === artifact?.assetId);
  assert(expectedVs && before.saved.data.markers.some(row => row.note === '新片狀態保存失敗不能刪掉這份筆記') && before.chunks.length > 0, '沒有非空筆記、舊 VS 與其他待恢復 chunks 可驗保全');
  await openCameraControl(page, 'camera');
  await page.locator('#capture').click(); await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('錄影中'));
  const started = await full(), target = started.saved.data.takes.at(-1);
  assert(target.state === 'recording' && !before.saved.data.takes.some(t => t.id === target.id) && started.saved.revision === before.saved.revision + 1, '新錄影沒有單獨建立工作記錄');
  for (const [table, rows] of Object.entries(before.saved.data)) if (Array.isArray(rows)) assert(started.saved.data[table].length === rows.length + (['assets', 'takes', 'recipes'].includes(table) ? 1 : 0) && equal(started.saved.data[table].filter(row => rows.some(old => old.id === row.id)), rows), '建立新錄影改動原資料表：' + table);
  // 固定 SDK 的 poller 把 Promise 物件當 truthy；先以同步原生事件等到本輪真的有資料，再明確 await 讀回交易。
  await page.waitForFunction(() => {
    const recorder = window.captureRecorders.at(-1), events = window.captureRecorderEvents.get(recorder) || [];
    return recorder?.state === 'recording' && events.some(event => event.name === 'start' && event.trusted) && events.some(event => event.name === 'dataavailable' && event.trusted && event.bytes > 0);
  });
  const chunkCount = await page.evaluate(async id => {
    const db = await (await import('/storage.js')).openStore();
    return await new Promise((done, reject) => { const req = db.transaction('chunks').objectStore('chunks').count(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])); req.onsuccess = () => done(req.result); req.onerror = () => reject(req.error); });
  }, target.cameraAssetId);
  assert(chunkCount > 0, '本輪原生非空錄影資料尚未真正落盤');
  await page.evaluate(id => {
    const put = IDBObjectStore.prototype.put;
    const audit = window.stoppedStateFailure = { puts: 0, errors: [], aborts: [], recorderEvents: [], unhandled: [], restored: false };
    window.addEventListener('unhandledrejection', event => audit.unhandled.push(String(event.reason)));
    IDBObjectStore.prototype.put = function (value, ...args) {
      const request = put.call(this, value, ...args);
      if (this.name === 'metadata' && value?.data?.takes.some(t => t.id === id && t.state === 'interrupted')) {
        // 只中止早停之後的狀態更新；原生 chunks 寫入與所有既有資料不受注入影響。
        audit.puts++; IDBObjectStore.prototype.put = put; audit.restored = true;
        request.addEventListener('error', event => audit.errors.push({ trusted: event.isTrusted, name: request.error.name }));
        this.transaction.addEventListener('abort', event => audit.aborts.push({ trusted: event.isTrusted, mode: this.transaction.mode, stores: [...this.transaction.objectStoreNames] }));
        this.transaction.abort();
      }
      return request;
    };
    const recorder = window.captureRecorders.at(-1);
    if (recorder.state !== 'recording') throw new Error('原生編碼器已提前結束，不能當成本次早停證據');
    audit.recorderEvents = window.captureRecorderEvents.get(recorder);
    audit.stopRequestedAt = audit.recorderEvents.length;
    recorder.stop();
  }, target.id);
  await waitIdle(page);
  const failed = await full(), audit = await page.evaluate(() => window.stoppedStateFailure);
  assert(audit.puts === 1 && audit.restored && audit.errors.length === 1 && audit.errors[0].trusted && audit.errors[0].name === 'AbortError' && audit.aborts.length === 1 && audit.aborts[0].trusted && audit.aborts[0].mode === 'readwrite' && audit.unhandled.length === 0, '不是指定狀態寫入的原生中止或留下未處理拒絕');
  const events = audit.recorderEvents, stopAt = events.findIndex(event => event.name === 'stop');
  console.log('停止狀態原生錄影事件：', JSON.stringify({ events, stopRequestedAt: audit.stopRequestedAt }));
  assert(events[0]?.name === 'start' && events.filter(event => event.name === 'start').length === 1 && events.filter(event => event.name === 'stop').length === 1 && events.some(event => event.name === 'dataavailable' && event.bytes > 0) && events.every(event => event.trusted) && !events.some(event => event.name === 'error') && stopAt > audit.stopRequestedAt && events[stopAt - 1]?.name === 'dataavailable', '沒有完整原生錄影資料與停止順序：' + JSON.stringify(audit));
  assert(equal(failed.saved, started.saved) && equal(failed.media, before.media) && equal(failed.chunks.filter(row => row.id[0] !== target.cameraAssetId), before.chunks), '狀態失敗改掉已確認 metadata、原媒體或其他 chunks');
  assert((await page.locator('#status').textContent()).includes('錄影未完成') && await page.locator('#partial-download').isVisible() && await page.evaluate(() => window.captureRequests.every(c => c.audio === false) && window.captureTracks.every(t => t.readyState === 'ended') && !document.getElementById('preview').srcObject && document.getElementById('storage-recovery').hidden), '早停失敗沒有救援原片、停止相機、禁用麥克風或保留原完整性提示');
  const stoppedBytes = await page.evaluate(async id => {
    const blob = await (await import('/storage.js')).recoverChunks(id);
    return { bytes: blob.size, type: blob.type, hash: [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('') };
  }, target.cameraAssetId);
  const downloads = [];
  const captureDownload = async (control, label, expected) => {
    const { path } = await saveAndVerifyDownload(page, control, file => resolve(media, `export-failure/stopped-state-${label}-${file.suggestedFilename()}`), expected, label);
    downloads.push({ path, ...expected });
  };
  await captureDownload(page.locator('#partial-download'), 'partial', stoppedBytes);
  await page.reload(); await waitIdle(page); assert(equal(await full(), failed), '同 profile 重開改寫狀態或遺失原片／chunks');
  await page.locator('#library').selectOption(videoId); await page.locator('#open-library').click(); await waitIdle(page);
  await page.locator(`[data-focus-key="take:${target.id}:open"]`).click(); await waitIdle(page);
  const recovered = await full(), recoveredMedia = recovered.media.find(row => row.id === target.cameraAssetId);
  // recording 先明確記為 interrupted，再保存完整原片；兩個原交易各增加一次 revision，不能省略其中一個。
  assert(recovered.saved.revision === failed.saved.revision + 2 && recovered.saved.data.takes.find(t => t.id === target.id).state === 'interrupted' && recoveredMedia && recoveredMedia.bytes === stoppedBytes.bytes && recoveredMedia.hash === stoppedBytes.hash, '公開恢復沒有保留同一份原片、原兩筆交易或誤標完整成功');
  assert(equal(recovered.media.filter(row => row.id !== target.cameraAssetId), before.media) && equal(recovered.chunks, before.chunks), '公開恢復清掉其他媒體或其他待恢復 chunks');
  for (const [table, rows] of Object.entries(before.saved.data)) if (Array.isArray(rows)) assert(equal(recovered.saved.data[table].filter(row => rows.some(old => old.id === row.id)), rows), '恢復改動其他資料表：' + table);
  await captureDownload(page.locator('#take-download'), 'recovered', stoppedBytes);
  await page.locator(`[data-focus-key="export:${artifact.id}:download"]`).click(); await waitIdle(page);
  await captureDownload(page.locator('#output-download'), 'old-vs', expectedVs);
  await page.reload(); await waitIdle(page); assert(equal(await full(), recovered), '恢復後再次重開資料不符');
  checks.stoppedStateWriteFailure = { audit, targetTakeId: target.id, oldMetadataAndMediaAndOtherChunksPreserved: true, failedStatusRemainsRecording: true, actualPartialDownload: true, sameProfileReopenAndPublicRecovery: true, recoveredRemainsInterrupted: true, downloads };
  return checks;
}

async function runSuccess(page, media) {
  assert(await page.evaluate(() => window.__danceSyntheticCameraOnly === true), '必須是專用合成相機');
  await page.locator('#reference-file').setInputFiles(resolve(media, 'media-probe/reference.mp4')); await waitIdle(page);
  await page.locator('#practice details summary').click();
  await page.locator('#beat-bpm').fill('300'); await page.locator('#beat-first').fill('0'); await page.locator('#beat-count-in').selectOption('4');
  await page.locator('#beat-save').click(); await waitIdle(page);
  await page.locator('#camera-tools > summary').click();
  await page.locator('#end').fill('15'); await page.locator('#camera').click(); await waitIdle(page);
  await page.locator('#capture').click(); await page.waitForFunction(() => document.getElementById('status').textContent.includes('拍後開始'));
  assert(await page.locator('#start').isDisabled(), '倒數期間未鎖設定');
  await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('錄影中'));
  await waitControlsEnabled(page, { timeout: 22_000 });
  const saved = await page.evaluate(async () => {
    const store = await import('/storage.js'), state = await store.readLibrary(), take = state.data.takes.at(-1), blob = await store.readMedia(take.cameraAssetId);
    const stream = document.getElementById('preview').srcObject;
    return { take, bytes: blob?.size, duration: document.getElementById('self').duration, released: !stream || stream.getTracks().every(track => track.readyState === 'ended') };
  });
  assert(saved.take.state === 'ready' && saved.bytes > 0 && Math.abs(saved.duration - 15) < 0.2 && saved.released, '完整錄影未保存或資源未釋放：' + JSON.stringify(saved));
  assert(saved.take.beatGrid.countInBeats === 4 && Number.isSafeInteger(saved.take.captureTiming.recorderStartedMs), '倒數快照或原生開始觀測遺失');
  const waiting = page.waitForEvent('download'); await page.locator('#take-download').click();
  const download = await waiting; assert(await download.failure() === null, '完整原片無法下載');
  return { realRecorderWithSyntheticCamera: true, nativeIndexedDB: true, beatCountIn: true, readyTake: true, bytes: saved.bytes, durationMs: saved.duration * 1000, tracksReleased: true };
}

async function runIntegrity(page, media, origin) {
  assert(await page.evaluate(() => window.__danceSyntheticCameraOnly === true), '只允許既有合成相機');
  mkdirSync(resolve(media, 'media-feasibility'), { recursive: true });
  const label = 'app-coverage';
  const fingerprint = () => page.evaluate(async () => {
    const a = window.captureIntegrity, store = await import('/storage.js'), { data } = await store.readLibrary();
    const selected = Object.fromEntries(Object.entries(a.originalIds).map(([key, ids]) => [key, data[key].filter(row => ids.includes(row.id))]));
    const blobs = [a.files.get('reference-file'), a.files.get('self-file'), await store.readMedia(a.oldTakeAsset), await store.readMedia(a.oldVsAsset)];
    const hashes = await Promise.all(blobs.map(async blob => {
      if (!(blob instanceof Blob)) throw new Error('舊媒體已遺失');
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('');
    }));
    const urls = ['reference', 'self', 'take-download', 'output-download'].map(id => document.getElementById(id)[id.endsWith('download') ? 'href' : 'src']);
    return { selected, hashes, urls, oldUrlsRevoked: a.oldUrls.some(url => a.revoked.includes(url)) };
  });
  const step = async (phase, mode = '') => {
    if (phase === 'prepare') {
      await page.context().addInitScript(() => {
        window.confirm = () => true;
        const a = window.captureIntegrity = { mode: '', files: new Map(), blobs: new Map(), revoked: [], recordings: [], streams: [], errors: [], outcomes: [] };
        document.addEventListener('change', event => {
          const input = event.target;
          if (input instanceof HTMLInputElement && input.files?.[0]) a.files.set(input.id, input.files[0]);
        }, true);
        const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
        URL.createObjectURL = blob => { const url = create.call(URL, blob); a.blobs.set(url, blob); return url; };
        URL.revokeObjectURL = url => { a.revoked.push(url); a.blobs.delete(url); return revoke.call(URL, url); };
        window.addEventListener('unhandledrejection', event => a.errors.push(String(event.reason)));
        const Native = MediaRecorder;
        window.MediaRecorder = class extends Native {
          constructor(stream, config) {
            super(stream, config); a.streams.push(stream);
            this.audit = { camera: stream.getAudioTracks().length === 0, mode: a.mode, events: [] }; a.recordings.push(this.audit);
            for (const name of ['start', 'stop', 'error', 'dataavailable']) this.addEventListener(name, event => this.audit.events.push({ name, trusted: event.isTrusted, at: performance.now(), bytes: event.data?.size }));
            if (this.audit.camera && a.mode === 'short') {
              let sent = false;
              // 使用先前原生早停真正成檔的 bytes；只注入資料，不假造播放器片長。
              this.addEventListener('dataavailable', event => {
                a.shortInjected = (a.shortInjected || 0) + 1;
                Object.defineProperty(event, 'data', { value: sent ? new Blob([], { type: this.mimeType }) : a.shortBlob }); sent = true;
              });
            }
          }
          start(...args) {
            const result = super.start(...args);
            if (this.audit.camera && this.audit.mode === 'early') setTimeout(() => { if (this.state !== 'inactive') Native.prototype.stop.call(this); }, 1200);
            return result;
          }
        };
      });
      await page.goto(origin);
      await openComparisonPair(page, resolve(media, 'media-probe/reference.mp4'), resolve(media, 'comparison/silent.mp4'), { existingMode: true });
      await page.locator('#copy-self').click(); await waitIdle(page);
      await page.locator('#video-title').fill('合成完整性筆記'); await page.locator('#save-title').click(); await waitIdle(page);
      await page.locator('#mark').click(); await page.locator('#marker-title').fill('合成保留標記'); await page.locator('#marker-note').fill('合成保留筆記'); await page.locator('#marker-form button[type=submit]').click(); await waitIdle(page);
      await setField(page, 'end', '3');
      await page.locator('#export').click(); await waitIdle(page);
      assert(await page.locator('#output-download').isVisible(), '基準 VS 未完成');
      await setField(page, 'end', '15');
      await page.evaluate(async () => {
        const a = window.captureIntegrity, { data } = await (await import('/storage.js')).readLibrary();
        a.originalIds = Object.fromEntries(['videos', 'assets', 'markers', 'takes', 'recipes', 'exports', 'moves'].map(key => [key, data[key].map(row => row.id)]));
        a.oldTakeAsset = data.takes.at(-1).cameraAssetId; a.oldVsAsset = data.exports.at(-1).assetId;
        a.oldUrls = ['reference', 'self', 'take-download', 'output-download'].map(id => document.getElementById(id)[id.endsWith('download') ? 'href' : 'src']);
      });
      const before = await fingerprint(); await page.evaluate(v => { window.captureIntegrity.before = v; }, before);
      return { baseline: before, exports: (await readLibrary(page)).exports.length };
    }
    if (phase === 'start') {
      await page.evaluate(v => { window.captureIntegrity.mode = v; }, mode);
      await openCameraControl(page, 'camera');
      await page.locator('#capture').click();
      return { started: true, mode };
    }
    if (phase === 'verify-fault') {
      const before = await page.evaluate(() => window.captureIntegrity.before), after = await fingerprint();
      assert(JSON.stringify(before) === JSON.stringify(after), mode + ' 改變舊筆記／take／recipe／VS bytes 或下載／播放器 URL');
      assert((await page.locator('#status').textContent()).includes('錄影未完成'), mode + ' 未明確拒絕');
      assert(await page.locator('#partial-download').isVisible(), mode + ' 未提供未完成原片另存');
      const outcome = await page.evaluate(async faultMode => {
        const a = window.captureIntegrity, store = await import('/storage.js'), { data } = await store.readLibrary(), take = data.takes.at(-1);
        if (take.state !== 'interrupted' || a.originalIds.takes.includes(take.id)) throw new Error('新工作誤標 ready 或改了舊 take');
        if (await store.readMedia(take.cameraAssetId)) throw new Error('拒絕前就把新片 finalize');
        const partial = a.blobs.get(document.getElementById('partial-download').href), chunks = await store.recoverChunks(take.cameraAssetId);
        const sha = async blob => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('');
        const partialSha = await sha(partial); if (partial.size !== chunks.size || partialSha !== await sha(chunks)) throw new Error('失敗 bytes／chunks 不一致或已被清除');
        const video = document.createElement('video'), url = URL.createObjectURL(partial); video.muted = true;
        let durationMs;
        try { durationMs = await (await import('/recorder.js')).load(video, url); }
        finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
        if (durationMs >= 14500 || !a.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))) throw new Error('不是真短片或本輪資源未釋放');
        if (!a.recordings.filter(row => row.camera && row.mode === faultMode).every(row => row.events.some(e => e.name === 'stop' && e.trusted))) throw new Error('未收到真正原生 stop');
        if (faultMode === 'early') a.shortBlob = partial;
        if (faultMode === 'short' && !a.shortInjected) throw new Error('未注入真短 bytes');
        const result = { mode: faultMode, takeId: take.id, takeState: take.state, partialBytes: partial.size, partialSha, decodedDurationMs: durationMs, chunksPreserved: true, oldStateAndUrlsRetained: true, tracksReleased: true }; a.outcomes.push(result); return result;
      }, mode);
      const { path } = await saveAndVerifyDownload(page, page.locator('#partial-download'), download => resolve(media, `media-feasibility/${label}-${mode}-${outcome.takeId}-partial.${download.suggestedFilename().split('.').pop()}`), { bytes: outcome.partialBytes, sha256: outcome.partialSha }, `integrity-${mode}`);
      return { ...outcome, actualPartialDownload: path };
    }
    if (phase === 'verify-retry') {
      const data = await readLibrary(page), capture = await page.evaluate(() => JSON.parse(document.getElementById('diagnostics').textContent).capture);
      assert(data.takes.at(-1).state === 'ready' && !capture.interrupted && capture.durationMs > 14500 && (await page.locator('#status').textContent()).includes('已錄好'), '同頁重試未真正錄完整');
      const old = await page.evaluate(() => window.captureIntegrity.before), now = await fingerprint();
      assert(JSON.stringify(old.selected) === JSON.stringify(now.selected) && JSON.stringify(old.hashes) === JSON.stringify(now.hashes), '重試改變舊筆記或保存媒體');
      assert(now.urls[3] === old.urls[3], '重試撤銷舊 VS');
      assert(await page.evaluate(() => !window.captureIntegrity.errors.length && window.captureIntegrity.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended'))), '有未處理錯誤或相機未釋放');
      const expectedDownload = await page.evaluate(async () => {
        const blob = window.captureIntegrity.blobs.get(document.getElementById('take-download').href);
        return { bytes: blob.size, sha256: [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('') };
      });
      const { path } = await saveAndVerifyDownload(page, page.locator('#take-download'), download => resolve(media, `media-feasibility/${label}-${data.takes.at(-1).id}-retry-take.${download.suggestedFilename().split('.').pop()}`), expectedDownload, 'integrity-retry');
      return { samePageRetry: true, capture, expectedDownload, outcomes: await page.evaluate(() => window.captureIntegrity.outcomes), actualRetryDownload: path };
    }
    if (phase === 'verify-deletion') {
      const outcomes = await page.evaluate(() => window.captureIntegrity.outcomes), target = outcomes.find(row => row.mode === 'short'), unrelated = outcomes.find(row => row.mode === 'early');
      const partial = await page.locator('#partial-download').getAttribute('href');
      const remove = async (id, confirm) => {
        await page.locator(`[data-focus-key="take:${id}:delete"]`).click(); await page.locator('#delete-dialog').waitFor({ state: 'visible' });
        await page.locator(confirm ? '#delete-confirm' : '#delete-cancel').click(); await waitIdle(page);
      };
      await remove(target.takeId, false);
      assert(await page.locator('#partial-download').getAttribute('href') === partial && await page.locator('#partial-download').isVisible(), '取消刪除丟掉救援原片');
      await remove(unrelated.takeId, true);
      assert(await page.locator('#partial-download').getAttribute('href') === partial && await page.locator('#partial-download').isVisible(), '刪無關 take 丟掉救援原片');
      await remove(target.takeId, true);
      assert(await page.locator('#partial-download').isHidden() && !await page.locator('#partial-download').getAttribute('href') && await page.evaluate(url => window.captureIntegrity.revoked.includes(url) && !window.captureIntegrity.blobs.has(url), partial), '刪除該 take 後仍可下載已刪原片');
      return { cancelledRetainsPartial: true, unrelatedDeletionRetainsPartial: true, matchingTakeDeletionRevokesPartial: true };
    }
    if (phase === 'reset-baseline') {
      await page.evaluate(async () => {
        const a = window.captureIntegrity, { data } = await (await import('/storage.js')).readLibrary();
        a.originalIds = Object.fromEntries(['videos', 'assets', 'markers', 'takes', 'recipes', 'exports', 'moves'].map(key => [key, data[key].map(row => row.id)]));
        a.oldTakeAsset = data.takes.at(-1).cameraAssetId;
        a.oldUrls = ['reference', 'self', 'take-download', 'output-download'].map(id => document.getElementById(id)[id.endsWith('download') ? 'href' : 'src']);
      });
      const before = await fingerprint(); await page.evaluate(v => { window.captureIntegrity.before = v; }, before); return before;
    }
    if (phase === 'delete-video') {
      const partial = await page.locator('#partial-download').getAttribute('href');
      assert(await page.locator('#partial-download').isVisible(), '影片刪除控制缺少原片');
      await openPanel(page, 'note-tools');
      await page.locator('#delete-video').click(); await page.locator('#delete-dialog').waitFor({ state: 'visible' }); await page.locator('#delete-confirm').click(); await waitIdle(page);
      assert(await page.locator('#partial-download').isHidden() && !await page.locator('#partial-download').getAttribute('href') && await page.evaluate(url => window.captureIntegrity.revoked.includes(url) && !window.captureIntegrity.blobs.has(url), partial), '刪整份影片仍留下救援原片');
      return { matchingVideoDeletionRevokesPartial: true, remainingVideos: (await readLibrary(page)).videos.length };
    }
    throw new Error(`未知 capture-integrity 階段：${phase}`);
  };
  const phases = [];
  const run = async (phase, mode = '') => {
    const value = await step(phase, mode);
    const downloadedPath = value.actualPartialDownload || value.actualRetryDownload;
    if (downloadedPath) await verifyFileDigest(downloadedPath, value.expectedDownload || { bytes: value.partialBytes, sha256: value.partialSha }, `${phase}:${mode}`);
    phases.push({ phase, mode, result: value });
    return value;
  };
  await run('prepare');
  for (const mode of ['early', 'short']) { await run('start', mode); await waitIdle(page, { timeout: 30_000 }); await run('verify-fault', mode); }
  await run('start'); await waitIdle(page, { timeout: 30_000 }); await run('verify-retry'); await run('verify-deletion');
  await run('reset-baseline'); await run('start', 'early'); await waitIdle(page, { timeout: 30_000 }); await run('verify-fault', 'early'); await run('delete-video');
  return { phases, actualDownloadsMatchedFullBlobHashes: true };
}

export default async function captureSuite(page, { mode, media, origin }) {
  if (mode === 'faults') return runFaults(page, media);
  if (mode === 'success') return runSuccess(page, media);
  if (mode === 'integrity') return runIntegrity(page, media, origin || new URL(page.url()).origin);
  throw new Error(`未知 capture-suite 模式：${mode}`);
}
