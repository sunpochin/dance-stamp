/* 檔案用途：合併原生相機權限拒絕與預覽取消／自然中斷回歸。所在層：隔離合成相機回歸。主要關聯：helpers.js、web/main.js、web/recorder.js、issue #103。 */
import { resolve } from 'node:path';
import { assert, openPanel, readMediaDigestSnapshot, saveAndVerifyDownload, waitIdle } from './helpers.js';

async function captureCameraSnapshot(page, mediaIds = ['reference', 'self', 'take-download']) {
  const { library, media } = await readMediaDigestSnapshot(page);
  const urls = await page.evaluate(ids => ids.map(id => document.getElementById(id).getAttribute(id.endsWith('download') ? 'href' : 'src')), mediaIds);
  return { saved: library, media, urls };
}

async function runPolicyDenial(controller, { media }) {
  const origin = new URL(controller.url()).origin;
  // SW 可能沿用快取的舊回應標頭；此案例只隔離權限政策，不把快取行為混進拒絕／重試。
  const context = await controller.context().browser().newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const referencePath = resolve(media, 'media-probe/reference.mp4');
  try {
    await context.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.cameraPolicy = { requests: [], errors: [], tracks: [], clicks: [] };
      // 呼叫真正 API 並保留原生錯誤；相機裝置由既有 runner 固定為合成測片。
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (!window.__danceSyntheticCameraOnly || constraints.audio !== false) throw new Error('只允許合成相機且禁止麥克風');
        window.cameraPolicy.requests.push(constraints);
        try {
          const stream = await original(constraints);
          window.cameraPolicy.tracks.push(...stream.getTracks());
          return stream;
        } catch (error) {
          window.cameraPolicy.errors.push({ name: error.name, native: error instanceof DOMException });
          throw error;
        }
      };
      document.addEventListener('click', event => { if (event.target.closest('#camera')) window.cameraPolicy.clicks.push(event.isTrusted); }, true);
    });
    await page.route(`${origin}/`, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'permissions-policy': 'camera=(), microphone=(), display-capture=()' } });
    });
    await page.goto(origin);
    assert(await page.evaluate(() => !(document.permissionsPolicy || document.featurePolicy).allowsFeature('camera')), '原生政策沒有禁止相機');
    await page.locator('#reference-file').setInputFiles(referencePath); await waitIdle(page);
    // 新選片預設全長；此比較案例明確選 15 秒，保留原本的媒體護欄與測試範圍。
    await page.locator('#end').fill('15');
    await page.locator('#copy-reference').click(); await waitIdle(page);
    const videoId = await page.locator('#library').inputValue();
    await page.locator('#self-file').setInputFiles(referencePath); await waitIdle(page);
    await page.locator('#copy-self').click(); await waitIdle(page);
    const before = await captureCameraSnapshot(page);
    for (let attempt = 0; attempt < 2; attempt++) {
      await openPanel(page, 'camera-tools');
      await page.locator('#camera').click(); await waitIdle(page);
      assert((await page.locator('#status').textContent()).includes('允許相機'), '權限拒絕缺少重試說明');
      assert(await page.evaluate(() => !document.getElementById('preview').srcObject && document.getElementById('capture').disabled), '拒絕後留下預覽或錄影入口');
      const current = await captureCameraSnapshot(page);
      assert(JSON.stringify({ saved: current.saved, media: current.media }) === JSON.stringify({ saved: before.saved, media: before.media }), '權限拒絕改動已保存資料或影片 bytes');
      assert(JSON.stringify(current.urls) === JSON.stringify(before.urls), '權限拒絕換掉原片連結');
    }
    const denied = await page.evaluate(() => ({ requests: window.cameraPolicy.requests, errors: window.cameraPolicy.errors, clicks: window.cameraPolicy.clicks, tracks: window.cameraPolicy.tracks.length }));
    assert(denied.requests.length === 2 && denied.errors.length === 2 && denied.errors.every(error => error.name === 'NotAllowedError' && error.native) && denied.clicks.every(Boolean) && denied.tracks === 0, '沒有取得兩次原生拒絕或偷偷開啟串流');
    await page.unroute(`${origin}/`); await page.reload(); await waitIdle(page);
    assert(await page.evaluate(() => (document.permissionsPolicy || document.featurePolicy).allowsFeature('camera')), '解除測試政策後仍禁止相機');
    const reloaded = await captureCameraSnapshot(page);
    assert(JSON.stringify({ saved: reloaded.saved, media: reloaded.media }) === JSON.stringify({ saved: before.saved, media: before.media }), '拒絕後重開遺失資料');
    await page.locator('#library').selectOption(videoId); await page.locator('#open-library').click(); await waitIdle(page);
    // 重開筆記預設全長；權限重試仍使用原本合法的 15 秒錄影範圍。
    await page.locator('#end').fill('15');
    await openPanel(page, 'camera-tools'); await page.locator('#camera').click(); await waitIdle(page);
    const retry = await page.evaluate(() => ({ preview: document.getElementById('preview').videoWidth > 0 && !!document.getElementById('preview').srcObject, audio: document.getElementById('preview').srcObject?.getAudioTracks().length, errors: window.cameraPolicy.errors, tracks: window.cameraPolicy.tracks.length, trusted: window.cameraPolicy.clicks.every(Boolean) }));
    assert(retry.preview && retry.audio === 0 && retry.errors.length === 0 && retry.tracks > 0 && retry.trusted, '解除政策後未能重試原生合成相機');
    await page.locator('#stop').click(); await waitIdle(page);
    assert(await page.evaluate(() => window.cameraPolicy.tracks.every(track => track.readyState === 'ended') && !document.getElementById('preview').srcObject), '停止沒有釋放重試的串流');
    const afterStop = await captureCameraSnapshot(page);
    assert(JSON.stringify({ saved: afterStop.saved, media: afterStop.media }) === JSON.stringify({ saved: before.saved, media: before.media }), '相機重試或停止改動原有資料');
    return { denied, retry, metadataAndFullMediaHashesPreserved: true, reloadPreserved: true, retryTracksEnded: true };
  } finally {
    await context.close();
  }
}

async function runPreviewCancel(page, { media, origin }) {
  const mediaIds = ['reference', 'self', 'output', 'take-download', 'output-download'];
  const referencePath = resolve(media, 'export-failure/reference.mp4');
  const selfPath = resolve(media, 'export-failure/self.mp4');
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.previewCancellation = { streams: [], requests: [], heldEvents: [], suppressReady: true, clicks: [] };
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!window.__danceSyntheticCameraOnly || constraints.audio !== false) throw new Error('只允許合成相機，不開麥克風');
      window.previewCancellation.requests.push(constraints);
      const stream = await original(constraints); window.previewCancellation.streams.push(stream); return stream;
    };
    document.addEventListener('click', event => { if (['camera', 'stop'].includes(event.target.id)) window.previewCancellation.clicks.push({ id: event.target.id, trusted: event.isTrusted }); }, true);
    document.addEventListener('DOMContentLoaded', () => {
      document.getElementById('preview').addEventListener('loadeddata', event => {
        if (!window.previewCancellation.suppressReady) return;
        // 明示遮住已發生的原生就緒通知，保留可取消的等待窗口；不假造事件、時鐘或播放承諾。
        window.previewCancellation.heldEvents.push({ trusted: event.isTrusted, width: event.target.videoWidth, height: event.target.videoHeight });
        event.stopImmediatePropagation();
      }, true);
    });
  });
  await page.goto(origin);
  await page.locator('#reference-file').setInputFiles(referencePath); await waitIdle(page);
  await page.locator('#self-file').setInputFiles(selfPath); await waitIdle(page);
  for (const id of ['copy-reference', 'copy-self']) { await page.locator(`#${id}`).click(); await waitIdle(page); }
  await page.locator('#mark').click(); await page.locator('#marker-title').fill('合成預覽取消保留'); await page.locator('#marker-form button[type="submit"]').click(); await waitIdle(page);
  await page.locator('#end').fill('3'); await page.locator('#end').dispatchEvent('change'); await waitIdle(page);
  await page.locator('#export').click(); await waitIdle(page);
  assert(await page.locator('#output-download').isVisible(), '基準 VS 沒有真正成檔');
  const before = await captureCameraSnapshot(page, mediaIds);
  await openPanel(page, 'camera-tools'); await page.locator('#camera').click();
  await page.waitForFunction(() => window.previewCancellation.heldEvents.length > 0);
  assert(await page.evaluate(() => document.getElementById('controls').disabled && !!document.getElementById('preview').srcObject && window.previewCancellation.streams.length === 1 && window.previewCancellation.streams[0].getVideoTracks()[0].readyState === 'live'), '沒有在真正串流已到、產品仍等就緒通知時取消');
  await page.locator('#stop').click(); await waitIdle(page);
  assert((await page.locator('#status').textContent()).includes('已停止'), '預覽取消沒有停止提示');
  assert(await page.evaluate(() => window.previewCancellation.streams[0].getTracks().every(track => track.readyState === 'ended') && !document.getElementById('preview').srcObject && document.getElementById('capture').disabled), '取消留下串流、預覽或錄影入口');
  assert(await page.locator('#self').isVisible() && await page.locator('#self').evaluate(video => video.readyState >= 2 && !video.error), '取消沒有恢復舊自拍畫面');
  assert(JSON.stringify(await captureCameraSnapshot(page, mediaIds)) === JSON.stringify(before), '預覽取消改動舊筆記、原片、VS 或連結');
  await page.evaluate(() => { window.previewCancellation.suppressReady = false; });
  await openPanel(page, 'camera-tools'); await page.locator('#camera').click(); await waitIdle(page);
  assert(await page.evaluate(() => window.previewCancellation.streams.length === 2 && document.getElementById('preview').srcObject === window.previewCancellation.streams[1] && window.previewCancellation.streams[1].getVideoTracks()[0].readyState === 'live' && !document.getElementById('capture').disabled), '取消後無法用原生合成相機重試');
  await page.locator('#stop').click(); await waitIdle(page);
  assert(await page.evaluate(() => window.previewCancellation.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')) && !document.getElementById('preview').srcObject), '重試停止沒有釋放所有串流');
  assert(JSON.stringify(await captureCameraSnapshot(page, mediaIds)) === JSON.stringify(before), '重試或停止改動原有資料');
  // 真正下載再比整份指紋；網址字串相同仍可能已被撤銷，不能只核對 href。
  const artifact = before.saved.data.exports.at(-1);
  const expected = before.media.find(row => row.id === artifact.assetId);
  const { path } = await saveAndVerifyDownload(
    page,
    page.locator('#output-download'),
    download => resolve(media, `export-failure/preview-cancel-${artifact.id}-${download.suggestedFilename()}`),
    expected,
    '取消與重試後的真正 VS 下載已改變',
  );
  const result = await page.evaluate(() => ({ heldEvents: window.previewCancellation.heldEvents, requests: window.previewCancellation.requests, clicks: window.previewCancellation.clicks, tracksEnded: window.previewCancellation.streams.every(stream => stream.getTracks().every(track => track.readyState === 'ended')) }));
  assert(result.heldEvents.every(event => event.trusted && event.width > 0 && event.height > 0) && result.clicks.length === 4 && result.clicks.every(event => event.trusted) && result.requests.every(request => request.audio === false), '不是原生就緒通知或真實按鈕操作');
  // 前段受控取消全部保留；有限長度的合成影片另驗真正來源耗盡，不能派送 ended／mute 冒充。
  await page.evaluate(() => {
    const input = document.createElement('input'); input.type = 'file'; input.id = 'synthetic-camera-source'; input.hidden = true; document.body.append(input);
    const a = window.nativeCameraEnd = { mode: 'preview', sources: [], recorders: [], requests: [], hardwareCalls: 0 };
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (!window.__danceSyntheticCameraOnly || constraints.audio !== false || !constraints.video) throw new Error('只允許合成影片，不取用硬體或麥克風');
      a.requests.push(constraints);
      const source = document.createElement('video'); source.muted = true; source.playsInline = true; source.hidden = true; document.body.append(source);
      const row = { mode: a.mode, source, events: [] }; a.sources.push(row);
      source.src = URL.createObjectURL(input.files[0]); await source.play();
      // 只把既有8秒合成檔的影像交給App；檔案的聲音不是麥克風，也不能混入相機原片。
      const captured = source.captureStream(); captured.getAudioTracks().forEach(track => { track.stop(); });
      const stream = new MediaStream(captured.getVideoTracks()); row.stream = stream; row.tracks = stream.getTracks();
      if (stream.getVideoTracks().length !== 1 || stream.getAudioTracks().length) throw new Error('合成來源必須只有一條影像');
      // 只旁聽原生通知；不改軌道、編碼器、時鐘或停止順序。產品可先處理 mute 再清掉 ended 監聽。
      for (const [target, who, names] of [[source, 'source', ['ended', 'error']], [stream.getVideoTracks()[0], 'track', ['mute', 'ended']]]) {
        for (const name of names) target.addEventListener(name, event => row.events.push({ who, name, trusted: event.isTrusted, time: source.currentTime, duration: source.duration, trackState: stream.getVideoTracks()[0]?.readyState || 'removed' }));
      }
      return stream;
    };
    navigator.mediaDevices.getDisplayMedia = () => { a.hardwareCalls++; throw new Error('合成回歸禁止擷取螢幕'); };
    const Native = MediaRecorder;
    window.MediaRecorder = class extends Native {
      constructor(...args) { super(...args); const row = { mode: a.mode, events: [] }; a.recorders.push(row); for (const name of ['start', 'dataavailable', 'stop', 'error']) this.addEventListener(name, event => row.events.push({ name, trusted: event.isTrusted, bytes: event.data?.size })); }
    };
    window.confirm = () => true;
  });
  await page.locator('#synthetic-camera-source').setInputFiles(selfPath);
  const nativeBaseline = await captureCameraSnapshot(page, mediaIds);
  await openPanel(page, 'camera-tools'); await page.locator('#camera').click(); await waitIdle(page);
  assert(await page.evaluate(() => !document.getElementById('capture').disabled && document.getElementById('preview').srcObject === window.nativeCameraEnd.sources[0].stream), '自然結束前沒有真正相機預覽');
  await page.waitForFunction(() => window.nativeCameraEnd.sources[0].source.ended); await waitIdle(page);
  assert(await page.locator('#status').textContent().then(text => text.includes('相機畫面已中斷')), '自然結束沒有中斷提示');
  assert(JSON.stringify(await captureCameraSnapshot(page, mediaIds)) === JSON.stringify(nativeBaseline), '預覽來源自然結束改動舊資料或連結');
  assert(await page.evaluate(() => !document.getElementById('preview').srcObject && document.getElementById('capture').disabled), '預覽來源結束仍留下相機入口');

  // 原8秒示範以半速取7.5秒，仍遵守15秒錄影契約；合成相機自行播完，不縮短倒數或原生時間。
  // 開過相機後舊take的範圍會鎖住；沿公開「準備下一段」解鎖，不能直接改disabled或內部狀態。
  await page.locator('#new-take').click(); await waitIdle(page);
  await page.locator('#end').fill('7.5'); await page.locator('#end').dispatchEvent('change'); await waitIdle(page);
  await page.locator('#rate').selectOption('0.5'); await waitIdle(page);
  await page.evaluate(() => { window.nativeCameraEnd.mode = 'recording'; });
  await openPanel(page, 'camera-tools'); await page.locator('#camera').click(); await waitIdle(page);
  await page.locator('#capture').click(); await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('錄影中'));
  await page.waitForFunction(() => window.nativeCameraEnd.sources[1].source.ended); await waitIdle(page);
  const stopped = await captureCameraSnapshot(page, mediaIds);
  const take = stopped.saved.data.takes.at(-1);
  const asset = stopped.saved.data.assets.find(row => row.id === take.cameraAssetId);
  const original = stopped.media.find(row => row.id === take.cameraAssetId);
  assert(take.state === 'interrupted' && asset.state === 'ready' && asset.durationMs > 1000 && asset.durationMs < 15000 && original.bytes > 0, '自然中斷沒有保存可播放原片，或誤稱完整錄影');
  const preserveOld = current => {
    for (const [key, rows] of Object.entries(nativeBaseline.saved.data)) if (Array.isArray(rows)) assert(JSON.stringify(current.saved.data[key].filter(row => rows.some(old => old.id === row.id))) === JSON.stringify(rows), `自然中斷改動既有 ${key}`);
    assert(JSON.stringify(current.media.filter(row => nativeBaseline.media.some(old => old.id === row.id))) === JSON.stringify(nativeBaseline.media), '自然中斷改動舊媒體完整指紋');
  };
  preserveOld(stopped);
  assert(stopped.saved.revision === nativeBaseline.saved.revision + 2 && stopped.saved.data.takes.length === nativeBaseline.saved.data.takes.length + 1, '自然中斷沒有只建立及完成新段');
  const native = await page.evaluate(() => {
    const a = window.nativeCameraEnd;
    return { sources: a.sources.map(row => ({ mode: row.mode, events: row.events, ended: row.source.ended, duration: row.source.duration, tracksEnded: row.tracks.length === 1 && row.tracks.every(track => track.readyState === 'ended') })), recorders: a.recorders, requests: a.requests, hardwareCalls: a.hardwareCalls, previewReleased: !document.getElementById('preview').srcObject };
  });
  assert(native.sources.length === 2 && native.sources.every(row => row.ended && row.tracksEnded && row.events.some(event => event.who === 'source' && event.name === 'ended' && event.trusted) && row.events.some(event => event.who === 'track' && ['mute', 'ended'].includes(event.name) && event.trusted)), '缺真正來源播完及原生track中斷通知');
  assert(native.recorders.length === 1 && native.recorders[0].events.every(event => event.trusted) && native.recorders[0].events.some(event => event.name === 'dataavailable' && event.bytes > 0) && native.recorders[0].events.some(event => event.name === 'stop') && !native.recorders[0].events.some(event => event.name === 'error'), '沒有真正編碼，或編碼器發生錯誤');
  assert(native.previewReleased && native.hardwareCalls === 0 && native.requests.length === 2 && native.requests.every(row => row.audio === false), '自然中斷未釋放相機或越過無硬體邊界');
  const downloads = [];
  const saveDownload = async (label, id, fingerprint) => {
    const { download, path: target } = await saveAndVerifyDownload(
      page,
      page.locator(`#${id}`),
      file => resolve(media, `export-failure/native-camera-${take.id}-${label}-${file.suggestedFilename()}`),
      fingerprint,
      label,
    );
    assert(await download.failure() === null, `真正下載失敗：${label}`);
    downloads.push({ label, path: target, expected: fingerprint });
  };
  await saveDownload('interrupted', 'take-download', original);
  await saveDownload('old-vs', 'output-download', expected);
  await page.reload(); await waitIdle(page);
  const reopened = await captureCameraSnapshot(page, mediaIds); preserveOld(reopened);
  assert(JSON.stringify(reopened.saved) === JSON.stringify(stopped.saved) && JSON.stringify(reopened.media) === JSON.stringify(stopped.media), '同profile重開改動原片、筆記或中斷狀態');
  await page.locator('#library').selectOption(take.referenceVideoId); await page.locator('#open-library').click(); await waitIdle(page);
  await page.locator('#takes li').nth(stopped.saved.data.takes.findIndex(row => row.id === take.id)).getByRole('button', { name: '開啟自拍／恢復', exact: true }).click(); await waitIdle(page);
  await saveDownload('reopened', 'take-download', original);
  assert(JSON.stringify((await captureCameraSnapshot(page, mediaIds)).saved) === JSON.stringify(stopped.saved), '公開開啟中斷原片不應重寫已存資料');
  return { ...result, notificationSuppression: 'explicit controlled loadeddata interception', originalMetadataAndFullMediaHashesPreserved: true, samePageRetry: true, actualVsDownload: path, expectedVs: expected, nativeSourceEnd: { ...native, take, asset, original, downloads, sameProfileReopenPreserved: true, oldDataAndMediaPreserved: true } };
}

const modes = { 'policy-denial': runPolicyDenial, 'preview-cancel': runPreviewCancel };

export default async function cameraSuite(page, options = {}) {
  const handler = modes[options.mode];
  assert(handler, `未知的相機回歸模式：${options.mode}`);
  return handler(page, options);
}
