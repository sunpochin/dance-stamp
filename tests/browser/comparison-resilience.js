/* 檔案用途：合併既有比較還原、設定保存故障恢復與無 requestFrame 備援回歸。所在層：合成資料與媒體回歸。主要關聯：helpers.js、existing-comparison.js、storage.js。 */
import { resolve } from 'node:path';
import { assert, blockCamera, bumpTitleInOtherTab, openComparisonPair, readLibrary, setField, waitIdle, withIdbPutFault } from './helpers.js';

async function runRecovery(page, media) {
  const origin = new URL(page.url()).origin, context = await page.context().browser().newContext();
  const restored = await context.newPage();
  await blockCamera(context, '備份驗收禁止相機');
  try {
    await restored.goto(origin); await waitIdle(restored);
    assert((await readLibrary(restored)).takes.length === 0, '還原環境不是空白資料集');
    await restored.locator('#restore').setInputFiles(resolve(media, 'media-probe/existing-backup.json')); await waitIdle(restored);
    await restored.locator('#import-dialog').waitFor({ state: 'visible' }); await restored.locator('#import-confirm').click(); await waitIdle(restored);
    const before = await readLibrary(restored);
    const take = before.takes.find(t => t.referenceStartMs === 12000 && t.referenceEndMs === 17000 && before.recipes.some(r => r.takeId === t.id && r.offsetMs === 4000));
    assert(take, 'JSON 未還原雙片配方');
    assert(await restored.evaluate(async id => !(await (await import('/storage.js')).readMedia(id)), take.cameraAssetId), 'JSON 夾帶原片');
    await restored.locator('#restore').setInputFiles(resolve(media, 'media-probe/existing-backup.json')); await waitIdle(restored);
    await restored.locator('#import-dialog').waitFor({ state: 'visible' }); await restored.locator('#import-confirm').click(); await waitIdle(restored);
    assert((await readLibrary(restored)).takes.length === before.takes.length, '重匯產生重複配方');
    await restored.locator('#restore').setInputFiles({ name: 'synthetic-future.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...before, schemaVersion: 99 })) }); await waitIdle(restored);
    assert((await readLibrary(restored)).takes.length === before.takes.length, '未知版本部分寫入');
    await restored.locator('#library').selectOption(take.referenceVideoId); await restored.locator('#open-library').click(); await waitIdle(restored);
    await restored.locator('#reference-file').setInputFiles(resolve(media, 'media-probe/reference.mp4')); await waitIdle(restored);
    await restored.locator('#confirm-link').click(); await waitIdle(restored);
    const index = before.takes.filter(t => t.referenceVideoId === take.referenceVideoId).findIndex(t => t.id === take.id);
    await restored.getByRole('button', { name: '開啟自拍／恢復', exact: true }).nth(index).click(); await waitIdle(restored);
    await restored.locator('#self-file').setInputFiles(resolve(media, 'media-probe/reference.mp4')); await waitIdle(restored);
    assert(await restored.locator('#export').isDisabled(), '還原原片沒有人工確認');
    await restored.locator('#confirm-take').click(); await waitIdle(restored);
    assert(Number(await restored.locator('#offset').inputValue()) === 4, '還原重連後對齊錯誤');
    await withIdbPutFault(restored, { storeName: 'media', mode: 'quota', errorMessage: 'synthetic quota' }, async () => {
      await restored.locator('#copy-self').click(); await waitIdle(restored);
    });
    assert(await restored.evaluate(async id => !(await (await import('/storage.js')).readMedia(id)), take.cameraAssetId), 'quota 後留下部分副本');
    assert(await restored.locator('#self').evaluate(v => v.videoWidth > 0), 'quota 破壞當次原片');
    await bumpTitleInOtherTab(context, origin, take.referenceVideoId, '合成另一分頁版本', { close: false });
    await restored.locator('#copy-self').click(); await waitIdle(restored);
    assert((await restored.locator('#status').textContent()).includes('另一分頁'), '舊 revision 未被拒絕');
    const after = await readLibrary(restored);
    assert(after.videos.find(v => v.id === take.referenceVideoId).title === '合成另一分頁版本', '舊頁覆寫新版本');
    assert(await restored.evaluate(async id => !(await (await import('/storage.js')).readMedia(id)), take.cameraAssetId), '衝突交易部分寫入影片');
    return { restoresInFreshContext: true, jsonHasNoMedia: true, reimportIdempotent: true, futureVersionAtomicRejection: true, explicitTwoSideRelink: true, quotaRollbackPreservesFile: true, realTabConflictPreservesNewerData: true };
  } finally { await context.close(); }
}

async function runSaveFailure(page, media) {
  const origin = new URL(page.url()).origin, checks = {};
  for (const failure of ['quota', 'seek', 'revision']) {
    const context = await page.context().browser().newContext(), current = await context.newPage();
    const download = async id => {
      const [file] = await Promise.all([current.waitForEvent('download', { timeout: 3000 }), current.locator(`#${id}`).click()]);
      assert(await file.failure() === null, `${failure} 後下載失敗`);
    };
    await blockCamera(context, '恢復驗收禁止相機');
    try {
      await current.goto(origin); await waitIdle(current);
      await openComparisonPair(current, resolve(media, 'comparison/reference.mp4'), resolve(media, 'comparison/self-1.mp4'));
      await setField(current, 'end', '2');
      const before = await readLibrary(current), take = before.takes.at(-1);
      const urls = await current.evaluate(() => ['reference', 'self'].map(id => document.getElementById(id).src));
      if (failure === 'quota') await current.evaluate(() => {
        window.nativeComparisonPut = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name === 'metadata') throw new DOMException('synthetic setting quota', 'QuotaExceededError');
          return window.nativeComparisonPut.apply(this, args);
        };
      });
      if (failure === 'seek') await current.evaluate(() => {
        window.nativeComparisonTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
        Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { ...window.nativeComparisonTime, set(value) {
          if (this.id === 'self') throw new Error('synthetic setting seek');
          window.nativeComparisonTime.set.call(this, value);
        } });
      });
      if (failure === 'revision') await bumpTitleInOtherTab(context, origin, take.referenceVideoId, '合成較新版本');
      await setField(current, 'offset', '1');
      const message = await current.locator('#status').textContent();
      assert(message.includes(failure === 'revision' ? '另一分頁' : `synthetic setting ${failure}`), `未觸發 ${failure} 設定失敗`);
      await current.evaluate(kind => {
        if (kind === 'quota') IDBObjectStore.prototype.put = window.nativeComparisonPut;
        if (kind === 'seek') Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', window.nativeComparisonTime);
      }, failure);
      await current.locator('#note-tools').evaluate(details => { details.open = true; });
      await download('backup'); await waitIdle(current);
      assert(Number(await current.locator('#offset').inputValue()) === 1, '備份抹掉失敗時的輸入');
      assert(JSON.stringify(await current.evaluate(() => ['reference', 'self'].map(id => document.getElementById(id).src))) === JSON.stringify(urls), '失敗恢復丟失當次 File');
      await download('reference-download'); await download('take-download');
      await current.locator('#copy-self').click(); await waitIdle(current);
      if (failure === 'revision') {
        const data = await readLibrary(current);
        assert((await current.locator('#status').textContent()).includes('另一分頁'), '恢復佇列繞過 revision 保護');
        assert(data.videos.find(v => v.id === take.referenceVideoId).title === '合成較新版本', '舊頁覆寫較新資料');
        assert(await current.evaluate(async id => !(await (await import('/storage.js')).readMedia(id)), take.cameraAssetId), '版本衝突部分寫入副本');
      } else {
        assert(await current.evaluate(async id => !!(await (await import('/storage.js')).readMedia(id)), take.cameraAssetId), '故障解除後無法保存副本');
        await current.locator('#export').click(); await waitIdle(current);
        assert((await current.locator('#status').textContent()).includes('已成檔'), '故障解除後無法重試匯出');
        assert((await readLibrary(current)).recipes.find(r => r.takeId === take.id).offsetMs === 1000, '匯出未重新保存目前設定');
        await current.locator('#self-file').setInputFiles(resolve(media, 'comparison/self-1.mp4')); await waitIdle(current);
        assert((await readLibrary(current)).takes.at(-1).id !== take.id, '故障解除後無法重新選片');
      }
      checks[failure] = { failureShown: true, backupAndOriginalsAvailable: true, sessionFilesPreserved: true, recoveryOrRevisionProtection: true };
    } finally { await context.close(); }
  }
  return checks;
}

async function runCaptureFallback(page, media) {
  const origin = new URL(page.url()).origin;
  await page.goto(origin); await waitIdle(page);
  await page.evaluate(() => {
    const capture = HTMLCanvasElement.prototype.captureStream;
    const request = HTMLVideoElement.prototype.requestVideoFrameCallback, cancel = HTMLVideoElement.prototype.cancelVideoFrameCallback;
    window.pendingComparisonFrames = new Map();
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
      const pending = window.pendingComparisonFrames.get(this) || new Set(); window.pendingComparisonFrames.set(this, pending);
      const id = request.call(this, (now, metadata) => { pending.delete(id); callback(now, metadata); }); pending.add(id); return id;
    };
    HTMLVideoElement.prototype.cancelVideoFrameCallback = function (id) { window.pendingComparisonFrames.get(this)?.delete(id); return cancel.call(this, id); };
    window.fallbackStreams = [];
    HTMLCanvasElement.prototype.captureStream = function (rate) {
      const stream = capture.call(this, rate);
      stream.getVideoTracks().forEach(track => Object.defineProperty(track, 'requestFrame', { value: undefined }));
      window.fallbackStreams.push({ rate, stream }); return stream;
    };
  });
  await openComparisonPair(page, resolve(media, 'comparison/reference.mp4'), resolve(media, 'comparison/self-1.mp4'));
  await setField(page, 'end', '2');
  await page.locator('#export').click(); await waitIdle(page);
  assert((await page.locator('#status').textContent()).includes('已成檔'), '擷取備援未成檔');
  const result = await page.evaluate(() => ({ rates: window.fallbackStreams.map(s => s.rate), stopped: window.fallbackStreams.every(s => s.stream.getTracks().every(t => t.readyState === 'ended')), pendingFrames: [...window.pendingComparisonFrames.values()].reduce((n, s) => n + s.size, 0) }));
  assert(JSON.stringify(result.rates) === '[0,30]' && result.stopped && result.pendingFrames === 0, '備援遺漏釋放串流或影格 callback');
  return { missingRequestFrameFallsBack: true, discardedStreamStopped: true, exportStreamStopped: true, frameCallbacksReleased: true };
}

const handlers = { recovery: runRecovery, 'save-failure': runSaveFailure, 'capture-fallback': runCaptureFallback };

export default async function runComparisonResilience(page, { mode, media = 'output' }) {
  const handler = handlers[mode];
  if (!handler) throw new Error(`未知 comparison-resilience 模式：${mode}`);
  return handler(page, media);
}
