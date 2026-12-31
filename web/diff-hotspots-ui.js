/* 檔案用途：串接 Top-3 客觀動作差異熱點按鈕、本機動態輪廓取樣與點擊跳轉共同時間線。所在層：Web 介面。主要關聯：diff-hotspots.js、main.js、comparison-renderer.js。 */
import { drawLayer } from './comparison-renderer.js';
import {
  computeGridLuma,
  detectProfileDiffHotspots,
  detectTrackDiffHotspots,
  formatHotspotTime,
  summarizeSilhouetteStep,
  trackCoversRange,
} from './diff-hotspots.js';
import { seek } from './recorder.js';
import { comparison, positions } from './timeline.js';

const GRID_SIZE = 24;
const MAX_PROFILE_SAMPLES = 120;
const FRAME_WAIT_FALLBACK_MS = 400;
const KIND_LABELS = /** @type {const} */ ({
  timing_lag: '時間差',
  limb_angle: '肢體角度',
  center_height: '重心高低',
  motion_energy: '動作幅度',
  lateral_shift: '左右偏移',
});

/**
 * 定位並有限度等待新解碼影格：seeked 後若尾段仍落在同一影格，於短逾時後退回繼續取樣，避免整段分析逾時失敗。
 * @param {HTMLVideoElement} video
 * @param {number} seconds
 * @param {AbortSignal} signal
 */
async function seekSampleFrame(video, seconds, signal) {
  signal.throwIfAborted();
  // 暫停中的影片若已停在同一位置，直接回傳以避免等待永遠不會送達的新影格通知。
  if (Math.abs(video.currentTime - seconds) < 0.001 && video.readyState >= 2) return;
  if (typeof video.requestVideoFrameCallback !== 'function') {
    await seek(video, seconds, signal, false);
    return;
  }
  let settled = false;
  /** @type {number | undefined} */
  let frameId;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let fallbackTimer;
  /** @type {() => void} */
  let resolveFrame = () => {};
  /** @type {(reason?: unknown) => void} */
  let rejectFrame = () => {};
  const framePromise = new Promise((resolve, reject) => {
    resolveFrame = () => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    };
    rejectFrame = reason => {
      if (settled) return;
      settled = true;
      reject(reason);
    };
  });
  const onAbort = () => rejectFrame(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  // 訂閱必須先於 seek；seeked 只代表播放位置完成，不能保證 Canvas 已讀到新解碼影格。
  try {
    frameId = video.requestVideoFrameCallback(() => resolveFrame());
  } catch {
    resolveFrame();
  }
  try {
    await seek(video, seconds, signal, false);
    signal.throwIfAborted();
    if (!settled) {
      signal.addEventListener('abort', onAbort, { once: true });
      fallbackTimer = setTimeout(() => resolveFrame(), FRAME_WAIT_FALLBACK_MS);
      await framePromise;
    }
  } finally {
    if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
    signal.removeEventListener('abort', onAbort);
    if (frameId !== undefined && typeof video.cancelVideoFrameCallback === 'function') {
      try { video.cancelVideoFrameCallback(frameId); } catch { /* 已觸發或影片卸載時忽略。 */ }
    }
  }
}

/**
 * @param {HTMLCanvasElement} probeCanvas
 * @param {CanvasRenderingContext2D} probeContext
 * @param {import('./comparison-renderer').Source} source
 * @param {boolean} mirror
 */
function sampleLumaGrid(probeCanvas, probeContext, source, mirror) {
  probeContext.fillStyle = '#000';
  probeContext.fillRect(0, 0, probeCanvas.width, probeCanvas.height);
  drawLayer(probeContext, source, probeCanvas.width, probeCanvas.height, mirror, { scale: 1, x: 0, y: 0 });
  const data = probeContext.getImageData(0, 0, probeCanvas.width, probeCanvas.height).data;
  return computeGridLuma(data, probeCanvas.width, probeCanvas.height);
}

/**
 * @param {{
 *   videos: { reference: HTMLVideoElement, self: HTMLVideoElement },
 *   sources: () => import('./comparison-renderer').Sources,
 *   recipe: () => import('./types').Comparison,
 *   track: (side: 'reference' | 'self') => import('./follow').Track | null,
 *   canAnalyze: () => boolean,
 *   assertCoverage: () => void,
 *   sourceKey: () => string,
 *   signature: () => string,
 *   busy: () => boolean,
 *   operate: (task: (signal: AbortSignal) => Promise<void>) => Promise<void>,
 *   seekTo: (elapsedMs: number, signal: AbortSignal) => Promise<void>,
 *   currentElapsedMs: () => number,
 *   status: (message: string) => void,
 * }} options
 */
export function createDiffHotspotsUI(options) {
  const rawButton = document.getElementById('diff-hotspots-analyze');
  const rawNote = document.getElementById('diff-hotspots-status');
  const rawList = document.getElementById('diff-hotspots-list');
  if (!(rawButton instanceof HTMLButtonElement) || !(rawNote instanceof HTMLParagraphElement) || !(rawList instanceof HTMLOListElement)) {
    throw new Error('缺少差異熱點必要控制。');
  }
  // 透過 instanceof 並賦值新常數，讓閉包函式保留型別縮窄且避免使用強制斷言。
  const button = rawButton;
  const note = rawNote;
  const list = rawList;

  /** @type {import('./diff-hotspots').DiffHotspot[]} */
  let hotspots = [];
  /** @type {import('./diff-hotspots').DiffHotspot[] | null} */
  let renderedHotspots = null;
  let lastSourceKey = '';
  let lastSignature = '';
  let lastMode = '';
  let lastSampleCount = 0;
  let activeHotspotId = '';
  let ephemeralNote = '';
  let ephemeralSignature = '';

  function renderList() {
    const stale = !!lastSignature && lastSignature !== options.signature();
    // 同一批熱點只更新禁用與目前選中狀態，避免重建 DOM 造成鍵盤焦點遺失。
    if (renderedHotspots === hotspots) {
      for (const node of list.querySelectorAll('button.hotspot-item')) {
        if (!(node instanceof HTMLButtonElement)) continue;
        node.disabled = options.busy();
        if (node.dataset.hotspotId === activeHotspotId) node.setAttribute('aria-current', 'true');
        else node.removeAttribute('aria-current');
      }
      list.hidden = hotspots.length === 0;
      if (stale && hotspots.length) {
        note.textContent = '比較設定已變動，以下為先前分析的時間點；請重新分析以對齊目前設定。';
      }
      return;
    }
    list.textContent = '';
    for (const hotspot of hotspots) {
      const item = document.createElement('li');
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'hotspot-item';
      jump.dataset.hotspotId = hotspot.id;
      jump.disabled = options.busy();
      if (hotspot.id === activeHotspotId) jump.setAttribute('aria-current', 'true');

      const time = document.createElement('span');
      time.className = 'hotspot-time';
      time.textContent = formatHotspotTime(hotspot.timeMs);

      const kind = document.createElement('span');
      kind.className = 'hotspot-kind';
      kind.textContent = KIND_LABELS[hotspot.kind] ?? '動作差異';

      const summary = document.createElement('span');
      summary.className = 'hotspot-summary';
      summary.textContent = hotspot.summary;

      jump.append(time, kind, summary);
      jump.addEventListener('click', () => {
        if (options.busy()) return;
        options.operate(async signal => {
          const range = comparison(options.recipe());
          // 切換設定後仍保護跳轉邊界，避免點擊舊熱點觸發超出區間例外。
          const targetMs = Math.max(0, Math.min(range.durationMs, hotspot.timeMs));
          await options.seekTo(targetMs, signal);
          activeHotspotId = hotspot.id;
          renderList();
          options.status(`已跳轉至差異熱點 ${formatHotspotTime(targetMs)}：${hotspot.summary}`);
        });
      });
      item.append(jump);
      list.append(item);
    }
    renderedHotspots = hotspots;
    list.hidden = hotspots.length === 0;
    if (stale && hotspots.length) {
      note.textContent = '比較設定已變動，以下為先前分析的時間點；請重新分析以對齊目前設定。';
    }
  }

  function summaryNote() {
    if (ephemeralNote) return ephemeralNote;
    if (!lastSignature) {
      return options.canAnalyze()
        ? '按下「找出 Top-3 差異熱點」，在本機分析並挑出最值得重看的 3 個時間點。只提供客觀物理差異，不打分數。'
        : '目前比較區間或人物跟隨範圍尚未就緒；請先修正上方對齊或重新分析人物跟隨，再尋找差異熱點。';
    }
    if (!options.canAnalyze()) {
      return hotspots.length
        ? '目前比較區間或人物跟隨範圍尚未就緒；以下保留先前時間點，請先修正上方對齊或重新分析人物跟隨。'
        : '目前比較區間或人物跟隨範圍尚未就緒；請先修正上方對齊或重新分析人物跟隨，再重新尋找差異熱點。';
    }
    const stale = lastSignature !== options.signature();
    if (stale) {
      return hotspots.length
        ? '比較設定已變動，以下為先前分析的時間點；請重新分析以對齊目前設定。'
        : '比較設定已變動，先前分析已過期；請重新分析以對齊目前設定。';
    }
    if (!hotspots.length) {
      return `已用${lastMode}分析（${lastSampleCount} 個取樣點）：目前門檻下未偵測到明顯客觀差異（不打分數）。`;
    }
    return `已用${lastMode}分析（${lastSampleCount} 個取樣點，影像未離機）：列出 ${hotspots.length} 個較明顯的客觀差異時間點（不打分數）。點任一項目即可跳到共同時間線重看。`;
  }

  /** @param {boolean} available */
  function update(available) {
    // 即使暫時不可比較（例如微調參數造成無重疊），仍保留實際來源鍵，
    // 避免誤判換片而清掉既有分析結果並讓下方 ephemeralNote 恢復分支變死碼。
    const sourceKey = options.sourceKey();
    if (sourceKey !== lastSourceKey) {
      // 換片後舊時間點會指向錯誤影片，必須清空；同片微調則保留並標示過期。
      lastSourceKey = sourceKey;
      lastSignature = '';
      lastMode = '';
      lastSampleCount = 0;
      activeHotspotId = '';
      ephemeralNote = '';
      ephemeralSignature = '';
      hotspots = [];
      renderedHotspots = null;
    } else if (ephemeralNote && (!available || options.signature() !== ephemeralSignature)) {
      // 設定變更或比較不可用後清掉暫時停止提示，改顯示最新對齊狀態。
      ephemeralNote = '';
      ephemeralSignature = '';
    }
    const canAnalyze = available && options.canAnalyze();
    button.disabled = !canAnalyze || options.busy();
    if (!available) {
      note.textContent = '載入老師與自己的影片並確認共同區間後，就能找出最值得重看的 3 個動作差異時間點。只列出客觀差異，不打分數。';
      list.hidden = true;
      return;
    }
    renderList();
    if (!options.busy()) {
      note.textContent = summaryNote();
    }
  }

  /** @param {import('./types').Comparison} value @param {AbortSignal} signal */
  async function analyzeByProfile(value, signal) {
    const { durationMs } = comparison(value);
    const stepMs = Math.max(200, Math.ceil(durationMs / MAX_PROFILE_SAMPLES));
    // 明確包含起點 0ms 與終點 durationMs（含無法整除的尾段），避免 1.5s–1.799s 短片因共同跨度不足被丟棄。
    /** @type {number[]} */
    const sampleTimes = [0];
    for (let t = stepMs; t < durationMs; t += stepMs) sampleTimes.push(t);
    if (sampleTimes[sampleTimes.length - 1] < durationMs) sampleTimes.push(durationMs);
    const total = sampleTimes.length;
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = GRID_SIZE;
    probeCanvas.height = GRID_SIZE;
    const probeContext = probeCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!probeContext) throw new Error('無法建立本機動態分析畫布。');

    const previousElapsedMs = Math.max(0, Math.min(durationMs, options.currentElapsedMs()));
    /** @type {import('./diff-hotspots').MotionProfileSample[]} */
    const refProfile = [];
    /** @type {import('./diff-hotspots').MotionProfileSample[]} */
    const selfProfile = [];
    /** @type {Float32Array | null} */
    let prevRef = null;
    /** @type {Float32Array | null} */
    let prevSelf = null;
    let completed = false;

    try {
      options.videos.reference.pause();
      options.videos.self.pause();
      for (let i = 0; i < total; i++) {
        signal.throwIfAborted();
        const elapsedMs = sampleTimes[i];
        const pos = positions(value, elapsedMs);
        await Promise.all([
          seekSampleFrame(options.videos.reference, pos.referenceMs / 1000, signal),
          seekSampleFrame(options.videos.self, pos.selfMs / 1000, signal),
        ]);
        const currentSources = options.sources();
        const refLuma = sampleLumaGrid(probeCanvas, probeContext, currentSources.reference, value.referenceMirror);
        const selfLuma = sampleLumaGrid(probeCanvas, probeContext, currentSources.self, value.selfMirror);
        if (prevRef && prevSelf) {
          refProfile.push({ timeMs: elapsedMs, ...summarizeSilhouetteStep(prevRef, refLuma, GRID_SIZE, GRID_SIZE) });
          selfProfile.push({ timeMs: elapsedMs, ...summarizeSilhouetteStep(prevSelf, selfLuma, GRID_SIZE, GRID_SIZE) });
        } else {
          // 補齊 0ms 基準點，讓後續動態包絡完整覆蓋 [0, durationMs] 全區間。
          refProfile.push({ timeMs: elapsedMs, energy: 0, centroidX: null, centroidY: null });
          selfProfile.push({ timeMs: elapsedMs, energy: 0, centroidX: null, centroidY: null });
        }
        prevRef = refLuma;
        prevSelf = selfLuma;
        note.textContent = `正在本機分析動作差異（${i + 1}/${total}）…影像不會離開裝置。`;
      }
      completed = true;
      return {
        results: detectProfileDiffHotspots(refProfile, selfProfile),
        sampleCount: refProfile.length,
      };
    } finally {
      probeCanvas.width = 0;
      probeCanvas.height = 0;
      // 無論正常完成、取消或失敗，都用限時 2.5 秒的獨立 signal 還原兩側影片與畫布，避免解碼卡住長期鎖死介面。
      const restoreController = new AbortController();
      const restoreTimer = setTimeout(() => restoreController.abort(), 2500);
      try {
        await options.seekTo(previousElapsedMs, restoreController.signal);
      } catch {
        /* 回復畫面失敗不覆蓋分析結果或原錯誤。 */
      } finally {
        clearTimeout(restoreTimer);
      }
      if (signal.aborted) {
        // 即使取樣已完成但於還原預覽期間按停止，仍須暫存停止提示，避免 operation() finally 呼叫 update() 蓋回舊摘要。
        ephemeralNote = lastSignature ? `已停止本次差異分析；${summaryNote()}` : '已停止差異熱點分析；原片與比較設定保留。';
        ephemeralSignature = options.signature();
        note.textContent = ephemeralNote;
      } else if (!completed) {
        note.textContent = summaryNote();
      }
    }
  }

  button.addEventListener('click', () => options.operate(async signal => {
    ephemeralNote = '';
    ephemeralSignature = '';
    const value = options.recipe();
    const { durationMs } = comparison(value);
    if (durationMs < 1500) throw new Error('共同比較長度需至少 1.5 秒，才能分析差異熱點。');
    // 啟用人物跟隨時必須通過範圍覆蓋檢查，禁止以過期被夾住的邊界裁切框做輪廓取樣。
    options.assertCoverage();
    const first = positions(value, 0), last = positions(value, durationMs);
    const refTrack = options.track('reference');
    const selfTrack = options.track('self');
    const useTracks = !!refTrack && !!selfTrack
      && trackCoversRange(refTrack, first.referenceMs / 1000, last.referenceMs / 1000)
      && trackCoversRange(selfTrack, first.selfMs / 1000, last.selfMs / 1000);

    const snapshotSource = options.sourceKey();
    const snapshotSignature = options.signature();
    let results;
    let sampleCount = 0;
    let modeLabel = '';
    if (useTracks && refTrack && selfTrack) {
      const refAspect = options.videos.reference.videoWidth > 0 && options.videos.reference.videoHeight > 0
        ? options.videos.reference.videoWidth / options.videos.reference.videoHeight : 1;
      const selfAspect = options.videos.self.videoWidth > 0 && options.videos.self.videoHeight > 0
        ? options.videos.self.videoWidth / options.videos.self.videoHeight : 1;
      results = detectTrackDiffHotspots(refTrack, selfTrack, value, { refAspect, selfAspect });
      sampleCount = Math.floor(durationMs / 50) + 1;
      modeLabel = '兩側人物跟隨軌跡';
    } else {
      const profileRun = await analyzeByProfile(value, signal);
      results = profileRun.results;
      sampleCount = profileRun.sampleCount;
      modeLabel = '本機動態輪廓';
    }
    signal.throwIfAborted();
    lastSourceKey = snapshotSource;
    lastSignature = snapshotSignature;
    lastMode = modeLabel;
    lastSampleCount = sampleCount;
    activeHotspotId = '';
    hotspots = results;
    renderList();

    if (!hotspots.length) {
      note.textContent = `已用${lastMode}分析（${lastSampleCount} 個取樣點）：目前門檻下未偵測到明顯客觀差異（不打分數）。`;
      options.status('分析完成：未偵測到明顯客觀差異。');
    } else {
      note.textContent = `已用${lastMode}分析（${lastSampleCount} 個取樣點，影像未離機）：列出 ${hotspots.length} 個較明顯的客觀差異時間點（不打分數）。點任一項目即可跳到共同時間線重看。`;
      options.status(`已找出 ${hotspots.length} 個客觀動作差異熱點，點擊項目可跳轉重看。`);
    }
  }));

  return { update };
}
