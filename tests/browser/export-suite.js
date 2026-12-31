/* 檔案用途：合併編碼／讀回失敗保全與影音準備取消／拒播回歸。所在層：#11 合成回歸。主要關聯：helpers.js、web/main.js、web/recorder.js、MEDIA_PROBE.md。 */
import { resolve } from 'node:path';
import { assert, openComparisonPair, readLibrary, setField, waitIdle } from './helpers.js';

async function disableMediaDevices(page, { stubConfirm = false } = {}) {
  await page.addInitScript(withConfirm => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    if (withConfirm) window.confirm = () => true;
  }, stubConfirm);
}

async function saveNamedDownload(page, id, targetPath) {
  const waiting = page.waitForEvent('download');
  await page.locator(`#${id}`).click();
  const download = await waiting;
  const extension = download.suggestedFilename().split('.').pop();
  const path = typeof targetPath === 'function' ? targetPath(extension) : targetPath;
  await download.saveAs(path);
  return path;
}

async function runExportFailure(page, { media, origin }) {
  const folder = resolve(media, 'export-failure');
  const idle = () => waitIdle(page, { timeout: 30_000 });
  const setLongField = async (id, value) => {
    await page.locator(`#${id}`).fill(value);
    await page.locator(`#${id}`).dispatchEvent('change');
    await idle();
  };
  await disableMediaDevices(page, { stubConfirm: true });
  await page.goto(origin); await idle();
  await page.locator('#existing-mode').click();
  await page.locator('#reference-file').setInputFiles(resolve(folder, 'reference.mp4')); await idle();
  await page.locator('#self-file').setInputFiles(resolve(folder, 'self.mp4')); await idle();
  for (const [id, value] of [['start', '2'], ['end', '5'], ['offset', '1']]) await setLongField(id, value);
  await page.locator('#self-mirror').setChecked(true); await idle();
  const state = () => page.evaluate(async () => {
    const library = await (await import('/storage.js')).readLibrary();
    return { data: library.data, reference: document.getElementById('reference-download').href, take: document.getElementById('take-download').href, output: document.getElementById('output-download').href };
  });
  await page.locator('#export').click(); await idle();
  assert((await page.locator('#status').textContent()).includes('已成檔'), '基準輸出未完成');
  const baseline = await state();
  const files = [
    await saveNamedDownload(page, 'output-download', ext => resolve(folder, `baseline.${ext}`)),
    await saveNamedDownload(page, 'reference-download', ext => resolve(folder, `reference-before.${ext}`)),
    await saveNamedDownload(page, 'take-download', ext => resolve(folder, `self-before.${ext}`)),
  ];
  await page.evaluate(() => {
    const NativeRecorder = MediaRecorder, nativeLoad = HTMLMediaElement.prototype.load;
    const capture = HTMLCanvasElement.prototype.captureStream;
    window.exportFailure = { mode: '', attempted: [], streams: [], readbacks: 0, decodeErrors: 0, injected: 0 };
    HTMLCanvasElement.prototype.captureStream = function (rate) {
      const stream = capture.call(this, rate); window.exportFailure.streams.push(stream); return stream;
    };
    // 只破壞本輪新輸出；主播放器與上次成功檔不能因故障注入而被測試自行撤銷。
    HTMLMediaElement.prototype.load = function () {
      const test = window.exportFailure;
      if (!this.isConnected && this.src.startsWith('blob:') && ['readback', 'cancel-readback'].includes(test.mode)) {
        test.readbacks++;
        if (test.mode === 'cancel-readback') {
          // 設定 src 本身就會開始載入；只略過 load() 仍可能在按取消前完成，須攔住完成事件。
          test.injected++; this.addEventListener('loadeddata', event => event.stopImmediatePropagation(), { once: true, capture: true }); return;
        }
        this.addEventListener('error', () => { test.decodeErrors++; }, { once: true });
      }
      return nativeLoad.call(this);
    };
    window.MediaRecorder = class extends NativeRecorder {
      static isTypeSupported(type) { return window.exportFailure.mode === 'unavailable' || super.isTypeSupported(type); }
      constructor(stream, options) {
        const test = window.exportFailure;
        test.attempted.push(options?.mimeType || 'default');
        if (test.mode === 'unavailable' || (test.mode === 'webm' && options?.mimeType?.startsWith('video/mp4'))) {
          test.injected++; throw new DOMException('synthetic unsupported encoder', 'NotSupportedError');
        }
        super(stream, options);
        if (test.mode === 'encoder') this.addEventListener('start', () => setTimeout(() => { test.injected++; this.dispatchEvent(new Event('error')); }, 200), { once: true });
        // 讓真正的解碼器拒絕壞 bytes；只在 load() 丟例外無法驗證媒體 error 的路徑。
        if (test.mode === 'readback') this.addEventListener('dataavailable', event => {
          test.injected++; Object.defineProperty(event, 'data', { value: new Blob(['synthetic invalid video'], { type: event.data.type }) });
        });
      }
    };
  });
  const failures = [];
  for (const mode of ['unavailable', 'encoder', 'readback', 'cancel-readback']) {
    await page.evaluate(value => { const test = window.exportFailure; test.mode = value; test.readbacks = 0; test.decodeErrors = 0; test.injected = 0; }, mode);
    await page.locator('#export').click();
    if (mode === 'cancel-readback') {
      await page.waitForFunction(() => window.exportFailure.readbacks > 0);
      await page.locator('#stop').click();
    }
    await idle();
    const after = await state(), status = await page.locator('#status').textContent();
    const observed = await page.evaluate(() => ({ injected: window.exportFailure.injected, decodeErrors: window.exportFailure.decodeErrors, stopped: window.exportFailure.streams.every(s => s.getTracks().every(t => t.readyState === 'ended')) }));
    assert(observed.injected > 0 && observed.stopped, `${mode} 未真正注入或遺漏 track 清理`);
    const changed = Object.keys(after.data).filter(key => JSON.stringify(after.data[key]) !== JSON.stringify(baseline.data[key]));
    assert(!changed.length, `${mode} 寫入半成品或改動原配方：${changed.join(',')}`);
    assert(after.reference === baseline.reference && after.take === baseline.take && after.output === baseline.output, `${mode} 破壞原片／成功 VS`);
    assert(mode === 'readback' ? observed.decodeErrors > 0 && /無法播放|解碼失敗|無法解碼/.test(status) : status.includes(mode === 'cancel-readback' ? '已停止' : mode === 'encoder' ? '編碼失敗' : '無法啟動任何'), `${mode} 未誠實回報失敗`);
    // 每輪真的點舊連結並下載，避免只比較相同 URL 卻漏掉已被撤銷的 Blob。
    files.push(await saveNamedDownload(page, 'output-download', ext => resolve(folder, `preserved-${mode}.${ext}`)));
    failures.push({ mode, status, ...observed });
  }
  await page.evaluate(() => { window.exportFailure.mode = 'webm'; window.exportFailure.attempted = []; });
  await page.locator('#export').click(); await idle();
  assert((await page.locator('#status').textContent()).includes('已成檔'), '故障後無法在同頁重試');
  const retry = await state(), info = JSON.parse(await page.locator('#diagnostics').textContent()).export;
  assert(retry.data.exports.length === baseline.data.exports.length + 1 && info.mime.startsWith('video/webm'), 'WebM 重試未新增真正輸出');
  assert(retry.take === baseline.take && retry.data.takes.length === baseline.data.takes.length, '重試替換原片');
  const attempted = await page.evaluate(() => window.exportFailure.attempted);
  assert(attempted.some(type => type.startsWith('video/mp4')) && attempted.some(type => type.startsWith('video/webm')), '未驗證宣稱支援但建構失敗的格式備援');
  files.push(
    await saveNamedDownload(page, 'output-download', ext => resolve(folder, `retry.${ext}`)),
    await saveNamedDownload(page, 'reference-download', ext => resolve(folder, `reference-after.${ext}`)),
    await saveNamedDownload(page, 'take-download', ext => resolve(folder, `self-after.${ext}`)),
  );
  return { failures, attempted, files, retry: info, cameraApiAbsent: await page.evaluate(() => navigator.mediaDevices === undefined) };
}

async function runExportReady(page, { media, origin }) {
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && await page.evaluate(() => window.__danceSyntheticCameraOnly === true), '只可使用隔離本機合成環境');
  await disableMediaDevices(page);
  const idle = () => waitIdle(page, { timeout: 95_000 });
  await page.goto(origin); await idle(); assert((await readLibrary(page)).videos.length === 0, '必須使用空的合成庫');
  await openComparisonPair(page, resolve(media, 'comparison/reference.mp4'), resolve(media, 'comparison/self-1.mp4'), { end: '15', existingMode: true });
  for (const [id, value] of [['start', '12'], ['end', '14'], ['offset', '4']]) await setField(page, id, value);
  await page.locator('#export').click(); await idle(); assert((await page.locator('#status').textContent()).includes('已成檔'), '基準片未成檔');
  const before = await readLibrary(page), previous = await page.locator('#output-download').getAttribute('href');
  await page.evaluate(() => {
    const request = HTMLVideoElement.prototype.requestVideoFrameCallback, cancel = HTMLVideoElement.prototype.cancelVideoFrameCallback, Recorder = MediaRecorder;
    window.readyTest = { hold: true, pending: new Set(), held: new Map(), streams: [], created: 0, request, cancel, Recorder };
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
      if (!['reference', 'self'].includes(this.id)) return request.call(this, callback);
      const key = id => `${this.id}:${id}`;
      const id = request.call(this, (now, metadata) => {
        if (window.readyTest.hold) window.readyTest.held.set(key(id), callback);
        else { window.readyTest.pending.delete(key(id)); callback(now, metadata); }
      }); window.readyTest.pending.add(key(id)); return id;
    };
    HTMLVideoElement.prototype.cancelVideoFrameCallback = function (id) { const key = `${this.id}:${id}`; window.readyTest.pending.delete(key); window.readyTest.held.delete(key); return cancel.call(this, id); };
    window.MediaRecorder = class extends Recorder { constructor(stream, ...args) { super(stream, ...args); window.readyTest.created++; window.readyTest.streams.push(stream); } };
  });
  try {
    await page.locator('#export').click(); await page.waitForFunction(() => window.readyTest.held.size === 2);
    assert(await page.evaluate(() => window.readyTest.created === 0), '畫面未就緒就啟動編碼');
    await page.locator('#stop').click(); await idle();
    assert(await page.evaluate(() => window.readyTest.pending.size === 0 && window.readyTest.held.size === 0 && window.readyTest.created === 0), '取消準備沒有清理影格等待');
    assert(await page.locator('#output-download').getAttribute('href') === previous && JSON.stringify(await readLibrary(page)) === JSON.stringify(before), '準備取消破壞舊片或資料');
    await page.evaluate(() => { window.readyTest.hold = false; }); await page.locator('#export').click(); await idle();
    assert((await page.locator('#status').textContent()).includes('已成檔'), '取消後無法重試');
    await saveNamedDownload(page, 'output-download', ext => resolve(media, `comparison/ready-retry.${ext}`));
    const saved = await readLibrary(page), output = await page.locator('#output-download').getAttribute('href');
    for (const rejectAt of [1, 2]) {
      await page.evaluate(limit => { const video = document.getElementById('self'); window.readyTest.play = video.play; let calls = 0; video.play = function () { return ++calls === limit ? Promise.reject(new Error('synthetic ready play rejection')) : window.readyTest.play.call(this); }; }, rejectAt);
      await page.locator('#export').click(); await idle(); await page.evaluate(() => { document.getElementById('self').play = window.readyTest.play; });
      assert((await page.locator('#status').textContent()).includes('synthetic ready play rejection'), '未觸發準備／正式播放拒絕');
      assert(await page.locator('#output-download').getAttribute('href') === output && JSON.stringify(await readLibrary(page)) === JSON.stringify(saved), '拒播覆蓋成功片或資料');
      assert(await page.evaluate(() => window.readyTest.pending.size === 0 && window.readyTest.streams.every(s => s.getTracks().every(t => t.readyState === 'ended')) && document.getElementById('reference').paused && document.getElementById('self').paused), '拒播殘留影格／串流／播放');
    }
    return { warmingCancelledWithoutRecorder: true, nativeFrameWaitsReleased: true, retryEncodedAndDownloaded: true, firstAndSecondPlayRejectionsPreserveOutput: true, noMediaInputApi: true };
  } finally {
    await page.evaluate(() => {
      HTMLVideoElement.prototype.requestVideoFrameCallback = window.readyTest.request;
      HTMLVideoElement.prototype.cancelVideoFrameCallback = window.readyTest.cancel;
      window.MediaRecorder = window.readyTest.Recorder;
    });
  }
}

const modes = { failure: runExportFailure, ready: runExportReady };

export default async function exportSuite(page, options = {}) {
  const handler = modes[options.mode];
  assert(handler, `未知的匯出回歸模式：${options.mode}`);
  return handler(page, options);
}
