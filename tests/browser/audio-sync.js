/* 檔案用途：驗證預設介面下的雙片音軌自動對拍、一鍵還原、靜音／異曲誠實拒絕與途中取消保全。所在層：隔離瀏覽器回歸。主要關聯：audio-sync.js、audio-sync-worker.js、main.js。 */
async page => {
  const origin = new URL(page.url()).origin, errors = [], outside = [];
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const idle = () => page.waitForFunction(() => !document.getElementById('controls').disabled && document.getElementById('compare').getAttribute('aria-busy') !== 'true', null, { timeout: 20_000 });
  const read = () => page.evaluate(async () => JSON.stringify((await (await import('/storage.js')).readLibrary()).data));
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if ((!request.url().startsWith(origin + '/') && !request.url().startsWith('blob:')) || !['GET', 'HEAD'].includes(request.method())) {
      outside.push(request.method() + ' ' + request.url());
    }
  });

  await page.addInitScript(() => {
    window.confirm = () => true;
    for (const key of ['getUserMedia', 'getDisplayMedia']) {
      if (navigator.mediaDevices?.[key]) {
        navigator.mediaDevices[key] = () => { throw new Error('自動對拍回歸禁止擷取硬體'); };
      }
    }
  });

  await page.goto(origin);
  await idle();
  assert(await page.locator('body').getAttribute('data-comparison-only') !== null, '沒有測到真正預設簡化介面');
  assert(!await page.locator('#auto-sync').isEnabled(), '未載入雙片前自動對齊按鈕仍可點擊');

  await page.locator('#reference-file').setInputFiles('output/audio-sync/reference.mp4');
  await idle();
  await page.locator('#self-file').setInputFiles('output/audio-sync/self-offset.mp4');
  await idle();

  assert(await page.locator('#auto-sync').isEnabled(), '雙片就緒後未啟用自動對齊按鈕');
  assert(!await page.locator('#auto-sync-undo').isVisible(), '尚未自動對齊就顯示還原按鈕');

  // 先把共同時間軸拖到中段，確認自動對齊成功 seek 到 0 時也會同步重設 #scrub 為 0。
  await page.locator('#scrub').fill('3');
  await page.locator('#scrub').dispatchEvent('change');
  await idle();
  assert(Number(await page.locator('#scrub').inputValue()) > 2.5, '前置測試未成功移動 #scrub');

  await page.locator('#auto-sync').click();
  await idle();
  const syncedText = await page.locator('#auto-sync-status').textContent();
  assert(syncedText.includes('已依音軌自動對齊起點'), '自動對齊成功未更新狀態：' + syncedText);
  const syncedOffsetSec = Number(await page.locator('#offset').inputValue());
  assert(Math.abs(syncedOffsetSec - 1.25) <= 0.025, `自動對齊誤差超過 25ms：${syncedOffsetSec}`);
  assert(Number(await page.locator('#scrub').inputValue()) === 0, '自動對齊成功後未重設 #scrub 為 0');
  assert(await page.locator('#auto-sync-undo').isVisible() && await page.locator('#auto-sync-undo').isEnabled(), '自動對齊後未顯示還原按鈕');

  const syncedLib = JSON.parse(await read());
  assert(Math.abs(syncedLib.recipes.at(-1).offsetMs - 1250) <= 25, '自動對齊偏移未透過既有配方保存');

  // 驗證一鍵還原原起點
  await page.locator('#auto-sync-undo').click();
  await idle();
  assert(Number(await page.locator('#offset').inputValue()) === 0, '還原原起點未恢復為 0 秒');
  assert(!await page.locator('#auto-sync-undo').isVisible(), '還原後應收起還原按鈕');

  // 負向 0：Worker 回傳高信心結果後，若在套用對齊階段（align）被使用者按下停止，不得覆寫 offset、#scrub 或 IndexedDB 配方。
  await page.locator('#scrub').fill('2');
  await page.locator('#scrub').dispatchEvent('change');
  await idle();
  const beforeAlignAbort = await read();
  await page.evaluate(() => {
    const ref = document.getElementById('reference');
    const originalAdd = ref.addEventListener.bind(ref);
    window.__autoSyncAlignHold = { armed: true, reached: false };
    ref.addEventListener = function (type, listener, options) {
      if (type === 'seeked' && window.__autoSyncAlignHold.armed) {
        window.__autoSyncAlignHold.armed = false;
        window.__autoSyncAlignHold.reached = true;
        window.__autoSyncAlignHold.release = () => originalAdd(type, listener, options);
        return;
      }
      return originalAdd(type, listener, options);
    };
    window.__autoSyncRestoreRefAdd = () => { ref.addEventListener = originalAdd; };
  });
  try {
    await page.locator('#auto-sync').click();
    await page.waitForFunction(() => window.__autoSyncAlignHold?.reached === true, null, { timeout: 20_000 });
    await page.waitForFunction(() => document.getElementById('stop').hasAttribute('data-stoppable'));
    await page.locator('#stop').click();
    await idle();
  } finally {
    await page.evaluate(() => { window.__autoSyncRestoreRefAdd?.(); delete window.__autoSyncAlignHold; delete window.__autoSyncRestoreRefAdd; });
  }
  assert(Number(await page.locator('#offset').inputValue()) === 0, '套用對齊途中取消竟覆寫 offset');
  assert(Math.abs(Number(await page.locator('#scrub').inputValue()) - 2) < 0.05, '套用對齊途中取消竟改動 #scrub');
  assert(!await page.locator('#auto-sync-undo').isVisible(), '套用對齊途中取消不應顯示還原按鈕');
  assert(await read() === beforeAlignAbort, '套用對齊途中取消竟改動 IndexedDB 配方');

  // 再次自動對齊並輸出真實 VS，作為後續拒絕／取消情境的既有成品保全基準
  await page.locator('#auto-sync').click();
  await idle();
  await page.locator('#end').fill('4');
  await page.locator('#end').dispatchEvent('change');
  await idle();
  await page.locator('#export').click();
  await idle();
  assert((await page.locator('#status').textContent()).includes('已成檔'), '未成功產生基準 VS');
  const baselineOutputHref = await page.locator('#output-download').getAttribute('href');

  // 負向 1：靜音練習片必須誠實拒絕（no-audio-track），零改動配方與舊 VS
  await page.locator('#self-picker summary').click().catch(() => {});
  await page.locator('#self-file').setInputFiles('output/comparison/silent.mp4');
  await idle();
  await page.locator('#self-seek').fill('0.5');
  await page.locator('#self-seek').dispatchEvent('input');
  await page.waitForFunction(() => !document.getElementById('self').seeking && Math.abs(document.getElementById('self').currentTime - 0.5) < 0.02);
  await page.locator('#self-start').click();
  await idle();
  const beforeSilent = await read();
  await page.locator('#auto-sync').click();
  await idle();
  const silentStatus = await page.locator('#auto-sync-status').textContent();
  assert(silentStatus.includes('沒有音軌'), '靜音影片未回報 no-audio-track：' + silentStatus);
  assert(Math.abs(Number(await page.locator('#offset').inputValue()) - 0.5) < 0.002, '靜音拒絕竟改動 offset');
  assert(!await page.locator('#auto-sync-undo').isVisible(), '靜音拒絕不應顯示還原按鈕');
  assert(await read() === beforeSilent, '靜音拒絕竟改動 IndexedDB');
  assert(await page.locator('#output-download').getAttribute('href') === baselineOutputHref, '靜音拒絕撤銷了舊 VS');

  // 負向 2：不同歌曲必須誠實拒絕，零改動配方與舊 VS
  await page.locator('#self-picker summary').click().catch(() => {});
  await page.locator('#self-file').setInputFiles('output/audio-sync/self-different.mp4');
  await idle();
  await page.locator('#self-seek').fill('0.3');
  await page.locator('#self-seek').dispatchEvent('input');
  await page.waitForFunction(() => !document.getElementById('self').seeking && Math.abs(document.getElementById('self').currentTime - 0.3) < 0.02);
  await page.locator('#self-start').click();
  await idle();
  const beforeDiff = await read();
  await page.locator('#auto-sync').click();
  await idle();
  const diffStatus = await page.locator('#auto-sync-status').textContent();
  assert(diffStatus.includes('無法可靠對齊') || diffStatus.includes('重複八拍'), '不同歌曲未誠實拒絕：' + diffStatus);
  assert(Math.abs(Number(await page.locator('#offset').inputValue()) - 0.3) < 0.002, '異曲拒絕竟改動 offset');
  assert(await read() === beforeDiff, '異曲拒絕竟改動 IndexedDB');
  assert(await page.locator('#output-download').getAttribute('href') === baselineOutputHref, '異曲拒絕撤銷了舊 VS');

  // 負向 3：途中按停止取消（延遲 Worker 腳本載入／回覆）仍完整保全配方與舊 VS
  const workerURL = origin + '/audio-sync-worker.js';
  let releaseWorker = () => {}, reachedWorker = () => {};
  const workerReached = new Promise(resolve => { reachedWorker = resolve; });
  const workerHold = new Promise(resolve => { releaseWorker = resolve; });
  const routeHandler = async route => {
    const response = await route.fetch();
    reachedWorker();
    await workerHold;
    try { await route.fulfill({ response }); } catch { /* 頁面已終止 Worker 時可能已自動中止請求。 */ }
  };
  await page.context().route(workerURL, routeHandler);
  try {
    await page.locator('#auto-sync').click();
    await workerReached;
    await page.waitForFunction(() => document.getElementById('stop').hasAttribute('data-stoppable'));
    await page.locator('#stop').click();
    await idle();
  } finally {
    releaseWorker();
    await page.context().unroute(workerURL, routeHandler).catch(() => {});
  }
  const cancelStatus = await page.locator('#auto-sync-status').textContent();
  assert(cancelStatus.includes('已取消'), '取消自動對拍未更新狀態：' + cancelStatus);
  assert(Math.abs(Number(await page.locator('#offset').inputValue()) - 0.3) < 0.002, '取消竟改動 offset');
  assert(await read() === beforeDiff, '取消竟改動 IndexedDB');
  assert(await page.locator('#output-download').getAttribute('href') === baselineOutputHref, '取消撤銷了舊 VS');

  assert(errors.length === 0 && outside.length === 0, '頁面錯誤或對外請求：' + JSON.stringify({ errors, outside }));
  return {
    syncedOffsetSec,
    undoRestoredToZero: true,
    silentRefusedPreservingData: true,
    differentSongRefusedPreservingData: true,
    midRunCancellationPreservingData: true,
    pageErrors: errors,
    outsideRequests: outside,
  };
}
