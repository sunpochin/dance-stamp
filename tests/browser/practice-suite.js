/* 檔案用途：合併練習區間重定位、RAF／音高降級、自然播完與操作外原生錯誤保全回歸。所在層：隔離合成瀏覽器回歸。主要關聯：helpers.js、web/main.js、practice.js。 */
import { resolve } from 'node:path';
import { assert, readLibrarySnapshot, readMediaDigestSnapshot, saveAndVerifyDownload, setField, waitControlsEnabled, waitIdle } from './helpers.js';

async function runRangeChange(page, media) {
  const origin = new URL(page.url()).origin;
  const change = async (id, value) => { await page.locator(`#${id}`).fill(value); await page.locator(`#${id}`).dispatchEvent('change'); };
  await page.goto(origin); await page.bringToFront();
  assert(await page.locator('#end').inputValue() === '', '未選片仍預填固定結束秒數');
  // 短片與長片都讀真正解碼片長，避免把 15 秒換成另一個固定上限。
  const fullRanges = [];
  for (const file of ['media-probe/short/reference.mp4', 'export-failure/reference.mp4', 'media-probe/reference.mp4']) {
    await page.locator('#reference-file').setInputFiles(resolve(media, file)); await waitControlsEnabled(page);
    const range = await page.evaluate(() => ({ start: Number(document.getElementById('start').value), end: Number(document.getElementById('end').value), duration: document.getElementById('reference').duration }));
    assert(range.start === 0 && Math.abs(range.end - range.duration) < 0.001, '新選片未預設完整片長：' + JSON.stringify(range));
    fullRanges.push(range);
  }
  await change('end', '20');
  await page.locator('#open-library').click(); await waitControlsEnabled(page);
  assert(Number(await page.locator('#end').inputValue()) === fullRanges.at(-1).end, '重開筆記仍只選 15 秒');
  // 完整 65 秒仍可循環練習；媒體的 60 秒護欄不應誤套到練習播放。
  await page.locator('#loop').click();
  await page.waitForFunction(() => !document.getElementById('reference').paused && document.getElementById('reference').currentTime > 0.1);
  await page.locator('#stop').click(); await waitControlsEnabled(page);
  await change('start', '1'); await change('end', '20');
  await page.locator('#loop').click();
  await page.waitForFunction(() => !document.getElementById('reference').paused && document.getElementById('reference').currentTime > 1.1);
  await page.evaluate(() => {
    const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    window.rangeOverlaps = 0; window.rangeRestarted = false;
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { ...clock, set(value) {
      if (this.id === 'reference' && this.seeking) window.rangeOverlaps++;
      clock.set.call(this, value);
      if (this.id === 'reference' && value === 10 && !window.rangeRestarted) {
        window.rangeRestarted = true;
        // 固定在舊 seek 尚未完成時按停止再重啟，才能穩定重現慢裝置上的交錯。
        queueMicrotask(() => { document.getElementById('stop').click(); document.getElementById('loop').click(); });
      }
    } });
  });
  await change('start', '10');
  // 一秒內必須跳到新 A；不能等原播放自然走到 10 秒才冒充符合新區間。
  await page.waitForFunction(() => document.getElementById('reference').currentTime >= 9.99 && !document.getElementById('reference').paused, null, { timeout: 1000 });
  const aligned = await page.locator('#reference').evaluate(video => video.currentTime);
  assert(aligned < 20, '修改起點後超過新 B');
  assert(await page.evaluate(() => window.rangeRestarted && window.rangeOverlaps === 0), '快速重啟與原生 seek 重疊');
  await change('end', '9');
  await page.waitForFunction(() => document.getElementById('reference').paused && document.getElementById('loop').textContent === '開始 A–B 循環');
  assert((await page.locator('#status').textContent()).includes('合法'), '逆序 A/B 沒有明確停止與提示');
  return { movingARealignsWithinOneSecond: true, restartWaitsForNativeSeek: true, invalidRangeStops: true, fullRanges, reopenUsesFullRange: true, fullLengthPracticePlays: true, aligned };
}

async function runFallback(page, media) {
  const origin = new URL(page.url()).origin;
  await page.addInitScript(() => {
    // 只在合成測試頁移除能力，確認產品未把 API 存在當成必要條件。
    delete HTMLVideoElement.prototype.requestVideoFrameCallback;
    delete HTMLMediaElement.prototype.preservesPitch;
    const frame = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window), pending = new Set();
    const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    window.practiceFallback = { pending, maximum: 0, boundaries: [] };
    window.requestAnimationFrame = callback => {
      const id = frame(time => { pending.delete(id); callback(time); }); pending.add(id);
      window.practiceFallback.maximum = Math.max(window.practiceFallback.maximum, pending.size); return id;
    };
    window.cancelAnimationFrame = id => { pending.delete(id); cancel(id); };
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { ...clock, set(value) {
      if (this.id === 'reference' && value === 1 && clock.get.call(this) >= 1.25) window.practiceFallback.boundaries.push((clock.get.call(this) - 1.25) * 1000);
      clock.set.call(this, value);
    } });
  });
  await page.goto(origin); await page.bringToFront();
  await page.locator('#reference-file').setInputFiles(resolve(media, 'media-probe/reference.mp4'));
  // Playwright 預設的 RAF 輪詢會把觀察器自己算進來；改用固定輪詢，不放寬產品的單 callback 門檻。
  await waitControlsEnabled(page, { polling: 50 });
  await page.locator('#start').fill('1'); await page.locator('#end').fill('1.25'); await page.locator('#practice-rate').selectOption('2');
  await page.locator('#loop').click();
  await page.waitForFunction(() => window.practiceFallback.boundaries.length >= 20, null, { timeout: 20_000, polling: 50 });
  await page.locator('#loop').click();
  const result = await page.evaluate(() => ({ loops: window.practiceFallback.boundaries.length, maximumBoundaryMs: Math.max(...window.practiceFallback.boundaries), maximumCallbacks: window.practiceFallback.maximum, pending: window.practiceFallback.pending.size, paused: document.getElementById('reference').paused, pitchWarning: document.getElementById('pitch-status').textContent.includes('未提供音高保持') }));
  assert(result.loops >= 20 && result.maximumBoundaryMs <= 150 && result.maximumCallbacks <= 1 && result.pending === 0 && result.paused && result.pitchWarning, JSON.stringify(result));
  return result;
}

async function runNaturalEnd(page, media) {
  const origin = new URL(page.url()).origin;
  await page.addInitScript(() => {
    const request = HTMLVideoElement.prototype.requestVideoFrameCallback, cancel = HTMLVideoElement.prototype.cancelVideoFrameCallback;
    window.naturalEnd = { events: [], frames: new Set(), maximumFrames: 0 };
    // 只包住產品自己的 callback；額外訂閱影格可能改變尾端時序，也不能手動派送 ended 冒充播完。
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
      if (this.id !== 'reference') return request.call(this, callback);
      const id = request.call(this, (...args) => { window.naturalEnd.frames.delete(id); callback(...args); });
      window.naturalEnd.frames.add(id); window.naturalEnd.maximumFrames = Math.max(window.naturalEnd.maximumFrames, window.naturalEnd.frames.size); return id;
    };
    HTMLVideoElement.prototype.cancelVideoFrameCallback = function (id) { if (this.id === 'reference') window.naturalEnd.frames.delete(id); return cancel.call(this, id); };
    document.addEventListener('DOMContentLoaded', () => {
      const video = document.getElementById('reference');
      // capture 先讀原生尾端，再讓產品 handler 回捲；事後讀值已是 A，不能誤判成沒有播完。
      for (const type of ['ended', 'pause', 'playing', 'seeked']) video.addEventListener(type, event => window.naturalEnd.events.push({ type, trusted: event.isTrusted, time: performance.now(), at: video.currentTime, ended: video.ended }), true);
    });
  });
  await page.goto(origin);
  await page.locator('#reference-file').setInputFiles(resolve(media, 'media-probe/player/sample.mov'));
  await waitControlsEnabled(page);
  const duration = await page.locator('#reference').evaluate(video => video.duration);
  assert(duration > 0 && duration < 5, '自然播完測試必須使用既有短合成影片');
  const controlBaseline = await readLibrarySnapshot(page);
  const selected = [];
  for (const [id, seconds] of [['set-a', 0.4], ['set-b', 2.8]]) {
    await page.locator('#reference').evaluate(async (video, target) => { const done = new Promise(doneSeek => video.addEventListener('seeked', doneSeek, { once: true })); video.currentTime = target; await done; }, seconds);
    const at = await page.locator('#reference').evaluate(video => video.currentTime);
    // 先經真正 seek，再按公開按鈕；直接填 A/B 不會驗到「當下設為」的播放位置與毫秒轉換。
    await page.locator(`#${id}`).press('Enter');
    const value = await page.locator(id === 'set-a' ? '#start' : '#end').inputValue();
    assert(value === at.toFixed(3), '當下設為 A/B 沒有使用真正播放位置'); selected.push({ id, at, value });
  }
  assert(JSON.stringify(await readLibrarySnapshot(page)) === JSON.stringify(controlBaseline), '練習選段改動已保存資料');
  await page.evaluate(() => { window.naturalEnd.events = []; });
  await page.locator('#start').fill('0.4'); await page.locator('#end').fill(String(duration)); await page.locator('#practice-rate').selectOption('2');
  const before = await readLibrarySnapshot(page);
  await page.locator('#loop').click();
  await page.waitForFunction(() => window.naturalEnd.events.filter(event => event.type === 'ended').length >= 2 && !document.getElementById('reference').paused && document.getElementById('reference').currentTime > 0.4, null, { timeout: 15_000 });
  await page.locator('#loop').click();
  const stopped = await page.evaluate(() => ({ events: window.naturalEnd.events, maximumFrames: window.naturalEnd.maximumFrames, pending: window.naturalEnd.frames.size, paused: document.getElementById('reference').paused, at: document.getElementById('reference').currentTime }));
  const ends = stopped.events.filter(event => event.type === 'ended');
  assert(ends.length >= 2 && ends.every(event => event.trusted && event.ended && event.at === duration), '沒有真正到影片尾端');
  for (const end of ends) assert(stopped.events.some(event => event.type === 'playing' && event.time > end.time && event.at < 0.6), '自然播完後沒有回到 A 繼續實播');
  assert(stopped.paused && stopped.pending === 0 && stopped.maximumFrames <= 1, '停止時遺留影格工作或重複 owner');
  // 等過原片下一次播完的時間，才能發現晚到的 ended／seek 讓停止後又自行播放。
  await page.waitForTimeout(duration / 2 * 1000 + 300);
  assert(await page.evaluate(at => { const video = document.getElementById('reference'); return video.paused && video.currentTime === at && window.naturalEnd.frames.size === 0 && document.getElementById('loop').textContent === '開始 A–B 循環'; }, stopped.at), '停止後被晚到的工作重新播放');
  assert(JSON.stringify(await readLibrarySnapshot(page)) === JSON.stringify(before), '循環播放改動筆記資料');
  return { selectedAtNativePlayhead: selected, duration, nativeEnds: ends.length, allEventsTrusted: stopped.events.every(event => event.trusted), maximumFrames: stopped.maximumFrames, pendingAfterStop: stopped.pending, noLateRestart: true, libraryPreserved: true, events: stopped.events };
}

async function runNativeError(page, media, errorMode) {
  const origin = new URL(page.url()).origin;
  try {
    await page.addInitScript(() => {
      const request = HTMLVideoElement.prototype.requestVideoFrameCallback, cancel = HTMLVideoElement.prototype.cancelVideoFrameCallback;
      const NativeAudio = AudioContext, resume = NativeAudio.prototype.resume, play = HTMLMediaElement.prototype.play, revoke = URL.revokeObjectURL;
      window.practiceErrors = { frames: new Set(), maximum: 0, events: [], resumes: [], contexts: [], revoked: [], captureCalls: 0, audioFail: false, failAfterEnd: false, rejectPlay: false, playRejections: 0 };
      // 觀察真正 owner 的訂閱，不能額外訂閱影格而改變循環尾端時序。
      HTMLVideoElement.prototype.requestVideoFrameCallback = function (callback) {
        if (this.id !== 'reference') return request.call(this, callback);
        const state = window.practiceErrors, id = request.call(this, (...args) => { state.frames.delete(id); callback(...args); });
        state.frames.add(id); state.maximum = Math.max(state.maximum, state.frames.size); return id;
      };
      HTMLVideoElement.prototype.cancelVideoFrameCallback = function (id) { if (this.id === 'reference') window.practiceErrors.frames.delete(id); return cancel.call(this, id); };
      window.AudioContext = class extends NativeAudio { constructor(...args) { super(...args); window.practiceErrors.contexts.push(this); } };
      NativeAudio.prototype.resume = function () {
        const state = window.practiceErrors, injected = state.audioFail;
        state.resumes.push({ injected, before: this.state });
        // 只拒絕本輪恢復邊界；仍用原生 context／節點，解除後必須真的 running 才算重試。
        if (injected) { state.audioFail = false; return Promise.reject(new DOMException('合成音訊恢復拒絕', 'NotAllowedError')); }
        return resume.call(this);
      };
      HTMLMediaElement.prototype.play = function () {
        if (this.id === 'reference' && window.practiceErrors.rejectPlay) {
          window.practiceErrors.rejectPlay = false; window.practiceErrors.playRejections++;
          return Promise.reject(new DOMException('合成尾端重啟拒絕', 'NotAllowedError'));
        }
        return play.call(this);
      };
      URL.revokeObjectURL = function (url) { window.practiceErrors.revoked.push(url); return revoke.call(this, url); };
      for (const key of ['getUserMedia', 'getDisplayMedia']) if (navigator.mediaDevices?.[key]) navigator.mediaDevices[key] = async () => { window.practiceErrors.captureCalls++; throw new Error('練習錯誤回歸只使用合成檔案'); };
      document.addEventListener('DOMContentLoaded', () => {
        for (const id of ['reference', 'self', 'output']) for (const type of ['error', 'play', 'playing', 'pause', 'ended', 'seeked']) document.getElementById(id).addEventListener(type, event => {
          const video = event.target, state = window.practiceErrors;
          state.events.push({ id, type, trusted: event.isTrusted, at: video.currentTime, ended: video.ended, code: video.error?.code, time: performance.now() });
          // 必須先收到真正 ended 才拒絕下一次 play，不手動呼叫 handler 或派送假事件。
          if (id === 'reference' && type === 'ended' && state.failAfterEnd) { state.failAfterEnd = false; state.rejectPlay = true; }
        }, true);
      });
    });
    await page.goto(origin); await waitIdle(page);
    await page.locator('#reference-file').setInputFiles(resolve(media, 'export-failure/reference.mp4')); await waitIdle(page);
    await page.locator('#self-file').setInputFiles(resolve(media, 'export-failure/self.mp4')); await waitIdle(page);
    for (const id of ['copy-reference', 'copy-self']) { await page.locator(`#${id}`).click(); await waitIdle(page); }
    await page.locator('#mark').click(); await page.locator('#marker-title').fill('合成練習錯誤保全'); await page.locator('#marker-note').fill('停止與重試必須保留完整舊資料');
    await page.locator('#marker-form button[type=submit]').click(); await waitIdle(page);
    await setField(page, 'end', '3');
    await page.locator('#export').click(); await waitIdle(page);
    // 配對後的 A/B 會保存並重新定位；先等這些真正交易完成，才固定錯誤前基準，避免把設定變更誤當資料遺失。
    const duration = await page.locator('#reference').evaluate(video => video.duration);
    for (const [id, value] of [['start', '0.4'], ['end', String(duration)]]) {
      await page.locator(`#${id}`).fill(value); await page.locator(`#${id}`).press('Tab'); await waitIdle(page);
    }
    await page.locator('#practice-rate').selectOption('2'); await waitIdle(page);
    const before = await readMediaDigestSnapshot(page), artifact = before.library.data.exports.at(-1), expected = before.media.find(row => row.id === artifact?.assetId);
    assert(expected && before.media.length === 3 && before.library.data.markers.length > 0 && await page.locator('#output-download').isVisible(), '沒有真正保存原片、非空筆記與 VS 基準');
    const sources = await page.evaluate(() => ['reference', 'self', 'output'].map(id => document.getElementById(id).getAttribute('src')));
    await page.waitForFunction(() => window.practiceErrors.frames.size === 0 && window.practiceErrors.contexts.length === 1 && window.practiceErrors.contexts[0].state === 'suspended');
    await page.evaluate(() => { window.practiceErrors.events = []; window.practiceErrors.resumes = []; window.practiceErrors.maximum = 0; });
    const stopped = async () => {
      await page.waitForFunction(() => ['reference', 'self'].every(id => document.getElementById(id).paused) && window.practiceErrors.frames.size === 0 && document.getElementById('loop').textContent === '開始 A–B 循環');
      const at = await page.locator('#reference').evaluate(video => video.currentTime);
      // 等過一整輪，才能抓到拒絕後晚到的 seek／play 又自行開始。
      await page.waitForTimeout(4500);
      assert(await page.evaluate(current => document.getElementById('reference').paused && document.getElementById('reference').currentTime === current && window.practiceErrors.frames.size === 0, at), '錯誤停止後又被晚到工作重新播放');
      assert(await page.evaluate(() => !document.getElementById('controls').disabled && document.getElementById('compare').getAttribute('aria-busy') !== 'true' && document.getElementById('storage-recovery').hidden && window.practiceErrors.contexts.every(context => context.state === 'suspended')), '停止後仍忙碌、保存未知或繼續音訊運算');
      assert(JSON.stringify(await readMediaDigestSnapshot(page)) === JSON.stringify(before), '錯誤停止改掉完整筆記、revision、媒體 bytes 或下載連結');
    };
    const retryLoop = async () => {
      const count = await page.evaluate(() => window.practiceErrors.events.filter(event => event.id === 'reference' && event.type === 'playing').length);
      await page.locator('#loop').click();
      await page.waitForFunction(n => window.practiceErrors.events.filter(event => event.id === 'reference' && event.type === 'playing').length > n && document.getElementById('reference').currentTime > 0.5 && !document.getElementById('reference').paused, count);
      assert(await page.evaluate(() => window.practiceErrors.contexts[0].state === 'running'), '重試沒有恢復原生音訊');
      await page.locator('#stop').click(); await stopped();
    };
    if (errorMode === 'decode') {
      for (const [index, id] of ['reference', 'self', 'output'].entries()) {
        await page.locator('#loop').click();
        await page.waitForFunction(() => !document.getElementById('reference').paused && window.practiceErrors.frames.size === 1);
        await page.locator(`#${id}`).evaluate(video => {
          // 明示替換這個播放器的輸入，讓原生解碼器自行送 trusted error；不碰保存 Blob 或產品內部 state。
          window.practiceErrors.badUrl = URL.createObjectURL(new Blob(['synthetic invalid video bytes'], { type: 'video/mp4' }));
          video.src = window.practiceErrors.badUrl; video.load();
        });
        await page.waitForFunction(() => document.getElementById('status').textContent.includes('播放中斷'));
        assert(await page.evaluate(target => window.practiceErrors.events.some(event => event.id === target && event.type === 'error' && event.trusted && event.code > 0), id), '沒有真正的原生影片錯誤');
        await stopped();
        assert(await page.evaluate(urls => urls.every(url => !window.practiceErrors.revoked.includes(url)), sources), '錯誤撤銷了原本仍可用的影片 URL');
        // 撤除測試故障後仍是同一份 URL／bytes；真正重試由公開循環按鈕發起。
        await page.locator(`#${id}`).evaluate(async (video, src) => {
          const loaded = new Promise((done, reject) => { video.addEventListener('loadeddata', done, { once: true }); video.addEventListener('error', reject, { once: true }); });
          video.src = src; video.load(); await loaded; URL.revokeObjectURL(window.practiceErrors.badUrl);
        }, sources[index]);
        await retryLoop();
      }
    } else if (errorMode === 'audio') {
      await page.evaluate(() => { window.practiceErrors.audioFail = true; });
      // 原生播放器的 Space 由可信鍵盤操作發起，不能直接呼叫產品的 play listener。
      await page.locator('#reference').focus(); await page.locator('#reference').press('Space');
      await page.waitForFunction(() => document.getElementById('status').textContent === '合成音訊恢復拒絕');
      assert(await page.evaluate(() => window.practiceErrors.resumes.filter(row => row.injected && row.before === 'suspended').length === 1 && window.practiceErrors.events.some(event => event.type === 'play' && event.trusted)), '沒有從原生播放進入音訊恢復拒絕');
      await stopped();
      const retryAt = await page.locator('#reference').evaluate(video => video.currentTime);
      await page.locator('#reference').focus(); await page.locator('#reference').press('Space');
      await page.waitForFunction(at => !document.getElementById('reference').paused && document.getElementById('reference').currentTime > at + 0.1 && window.practiceErrors.contexts[0].state === 'running' && window.practiceErrors.frames.size === 1, retryAt);
      await page.locator('#stop').click(); await stopped();
    } else if (errorMode === 'ended') {
      await page.evaluate(() => { window.practiceErrors.failAfterEnd = true; }); await page.locator('#loop').click();
      await page.waitForFunction(() => window.practiceErrors.playRejections === 1);
      assert(await page.evaluate(d => window.practiceErrors.events.some(event => event.id === 'reference' && event.type === 'ended' && event.trusted && event.ended && event.at === d), duration), '沒有從真正自然播完進入重啟失敗');
      await stopped(); await retryLoop();
    } else throw new Error('未知錯誤情境');
    assert(await page.evaluate(urls => ['reference', 'self', 'output'].every((id, index) => document.getElementById(id).getAttribute('src') === urls[index]) && window.practiceErrors.maximum <= 1 && window.practiceErrors.captureCalls === 0, sources), '重試改掉來源、重複訂閱或誤觸擷取');
    // 真正下載才能證明保留的舊 VS 仍可用，不能只比較相同 href 字串。
    const { path } = await saveAndVerifyDownload(page, page.locator('#output-download'), download => resolve(media, `export-failure/practice-${errorMode}-${artifact.id}-${download.suggestedFilename()}`), expected, `practice-${errorMode}`);
    const result = await page.evaluate(() => ({ events: window.practiceErrors.events, resumes: window.practiceErrors.resumes, playRejections: window.practiceErrors.playRejections, maximumFrames: window.practiceErrors.maximum, pendingFrames: window.practiceErrors.frames.size, audioStates: window.practiceErrors.contexts.map(context => context.state), captureCalls: window.practiceErrors.captureCalls }));
    await page.reload(); await waitIdle(page);
    const reloaded = await readMediaDigestSnapshot(page);
    assert(JSON.stringify(reloaded.library) === JSON.stringify(before.library) && JSON.stringify(reloaded.media) === JSON.stringify(before.media), '重開後完整筆記與媒體不同');
    return { mode: errorMode, ...result, fault: { decode: 'explicit source replacement; native decoder error', audio: 'explicit one-shot AudioContext.resume rejection', ended: 'native trusted ended; explicit one-shot play rejection' }[errorMode], metadataRevisionAndAllMediaHashesPreserved: true, noLateRestart: true, samePageRetry: true, reloadPreservesAllData: true, actualVsDownload: path, expectedVs: expected };
  } catch (caught) {
    // 失敗時保留純合成的事件／控制狀態，區分準備階段與真正故障，不放寬等待或產品條件。
    const diagnostic = await page.evaluate(() => ({ status: document.getElementById('status')?.textContent, busy: document.getElementById('compare')?.getAttribute('aria-busy'), range: ['start', 'end'].map(id => document.getElementById(id)?.value), loop: document.getElementById('loop')?.textContent, controlsDisabled: document.getElementById('controls')?.disabled, storageUnknown: !document.getElementById('storage-recovery')?.hidden, audioStates: window.practiceErrors?.contexts.map(context => context.state), paused: document.getElementById('reference')?.paused, at: document.getElementById('reference')?.currentTime, frames: window.practiceErrors?.frames.size, events: window.practiceErrors?.events, resumes: window.practiceErrors?.resumes })).catch(() => null);
    throw new Error(String(caught) + ' ' + JSON.stringify(diagnostic));
  }
}

export default async function practiceSuite(page, { mode, media }) {
  if (mode === 'range-change') return runRangeChange(page, media);
  if (mode === 'fallback') return runFallback(page, media);
  if (mode === 'natural-end') return runNaturalEnd(page, media);
  if (mode.startsWith('native-')) return runNativeError(page, media, mode.slice('native-'.length));
  throw new Error(`未知 practice-suite 模式：${mode}`);
}
