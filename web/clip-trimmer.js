/* 檔案用途：純本機精華片段裁切規劃、邊界夾限、隱私安全檔名、沙盒守衛與 Worker 生命週期管理。所在層：純邏輯與本機 Worker adapter。主要關聯：clip-trimmer-core.js、clip-trimmer-worker.js、pts-plan.js、timeline.js、main.js。 */
import { MAX_COMPARISON_MS } from './timeline.js';
import { FRAGMENTED_TARGET_THRESHOLD_MS, chooseExportTargetMode } from './pts-plan.js';

export const MIN_CLIP_DURATION_MS = 500;
export const MAX_CLIP_DURATION_MS = MAX_COMPARISON_MS;
export const CLIP_FRAGMENTED_THRESHOLD_MS = FRAGMENTED_TARGET_THRESHOLD_MS;
// 內部記憶體安全門檻（約等於 1280×720 4 Mbps × 60 秒）；不作為對使用者顯示的預估檔大小。
export const CLIP_BUFFER_MAX_ESTIMATED_BYTES = 30 * 1024 * 1024;
export const CLIP_WATCHDOG_TIMEOUT_MS = 30_000;
export const CLIP_DEFAULT_OUTPUT_BASENAME = 'dance-clip';
export const CLIP_COPY_BOUNDARY_TOLERANCE_SEC = 0.5;

/**
 * 依片段長度與來源平均位元率挑選輸出緩衝策略，避免短秒數 4K 高碼率直接重封裝時撐爆連續 ArrayBuffer。
 * 僅供內部記憶體分流判斷，絕不當成壓縮後檔案大小對使用者預估。
 * @param {{ durationMs: number, sourceDurationMs: number, sourceBytes?: number | null }} input
 * @returns {ClipTargetMode}
 */
export function chooseClipTargetMode({ durationMs, sourceDurationMs, sourceBytes = null }) {
  if (chooseExportTargetMode(durationMs) === 'fragmented') return 'fragmented';
  if (typeof sourceBytes !== 'number' || !Number.isSafeInteger(sourceBytes) || sourceBytes <= 0) {
    return 'fragmented';
  }
  if (!Number.isSafeInteger(sourceDurationMs) || sourceDurationMs <= 0) {
    return 'fragmented';
  }
  const estimatedCopiedBytes = (sourceBytes * durationMs) / sourceDurationMs;
  return estimatedCopiedBytes > CLIP_BUFFER_MAX_ESTIMATED_BYTES ? 'fragmented' : 'buffer';
}

/**
 * @typedef {'remux-preferred' | 'transcode-pts'} ClipStrategy
 * @typedef {'buffer' | 'fragmented'} ClipTargetMode
 * @typedef {{
 *   sourceDurationMs: number,
 *   startMs: number,
 *   endMs: number,
 *   durationMs: number,
 *   startSec: number,
 *   endSec: number,
 *   durationSec: number,
 *   removedDurationMs: number,
 *   trimmedDurationRatio: number,
 *   sourceBytes: number | null,
 *   estimatedOutputBytes: null,
 *   preserveAudio: boolean,
 *   preferRemux: boolean,
 *   strategy: ClipStrategy,
 *   targetMode: ClipTargetMode,
 *   withinComparisonLimit: boolean,
 *   defaultAction: 'save-new-copy',
 *   overwriteOriginal: false,
 *   uploadAllowed: false,
 *   privacy: {
 *     localOnly: true,
 *     stripsOriginalFilename: true,
 *     aiScoring: false,
 *   },
 * }} ClipTrimPlan
 * @typedef {{
 *   actualBytes: number,
 *   sourceBytes: number | null,
 *   savedBytes: number | null,
 *   savedRatio: number | null,
 *   sizeIncreased: boolean,
 *   strategy: ClipStrategy,
 *   targetMode: ClipTargetMode,
 *   preservedAudio: boolean,
 *   hadSourceAudio: boolean,
 *   elapsedMs: number | null,
 *   durationMs: number,
 *   mimeType: string,
 *   filename: string,
 *   overwriteOriginal: false,
 * }} ClipTrimSummary
 * @typedef {{
 *   stage: string,
 *   fraction: number,
 * }} ClipTrimProgress
 * @typedef {{
 *   backend: 'local-clip-trimmer',
 *   strategy: ClipStrategy,
 *   targetMode: ClipTargetMode,
 *   plannedStartMs: number,
 *   plannedEndMs: number,
 *   plannedDurationMs: number,
 *   sourceBytes: number | null,
 *   hadSourceAudio: boolean,
 *   preservedAudio: boolean,
 *   output: { mime: string, bytes: number, targetMode: ClipTargetMode, encodedChunks: number },
 *   memoryPolicy: {
 *     wholeFileArrayBufferAvoided: true,
 *     contiguousBufferAvoided: boolean,
 *     targetMode: ClipTargetMode,
 *     peakMemoryVerified: false,
 *   },
 *   cleanupErrors: { name: string, error: string }[],
 *   cleanupCallsCompleted: boolean,
 *   elapsedMs: number,
 *   ownerElapsedMs?: number,
 *   workerTermination?: { called: boolean, returned: boolean, physicalResourceExitIndependentlyVerified: boolean },
 *   ownerCleanupErrors?: { name: string, error: string }[],
 * }} ClipTrimDiagnostics
 */

/**
 * 嚴格驗證裁切整數毫秒邊界；不自動交換或靜默夾限，避免誤裁錯誤動作片段。
 * @param {number} startMs
 * @param {number} endMs
 * @param {number} sourceDurationMs
 * @param {{ minDurationMs?: number }} [options]
 * @returns {{ startMs: number, endMs: number, durationMs: number }}
 */
export function validateClipRange(startMs, endMs, sourceDurationMs, options = {}) {
  const minDurationMs = options.minDurationMs ?? MIN_CLIP_DURATION_MS;
  if (!Number.isSafeInteger(minDurationMs) || minDurationMs <= 0) {
    throw new Error('最小裁切長度設定無效。');
  }
  if (!Number.isSafeInteger(sourceDurationMs) || sourceDurationMs <= 0) {
    throw new Error('尚未取得有效的原片長度，無法規劃裁切。');
  }
  if (sourceDurationMs < minDurationMs) {
    throw new Error(`原片長度短於 ${(minDurationMs / 1000).toFixed(1)} 秒，不需裁切。`);
  }
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)) {
    throw new Error('裁切起訖必須是整數毫秒。');
  }
  if (startMs < 0 || endMs > sourceDurationMs) {
    throw new Error('裁切起訖超出原片長度範圍，原長片保留。');
  }
  if (endMs <= startMs) {
    throw new Error('裁切終點必須晚於起點，不會自動交換。');
  }
  const durationMs = endMs - startMs;
  if (durationMs < minDurationMs) {
    throw new Error(`精華片段至少需 ${(minDurationMs / 1000).toFixed(1)} 秒，請加長區間。`);
  }
  return { startMs, endMs, durationMs };
}

/**
 * 將滑桿輸入值夾限在原片合法範圍內並維持最小長度，供即時調整介面使用。
 * 實際執行裁切前仍必須再通過 validateClipRange 嚴格驗證。
 * @param {number} startMs
 * @param {number} endMs
 * @param {number} sourceDurationMs
 * @param {number} [minDurationMs]
 * @returns {{ startMs: number, endMs: number, durationMs: number }}
 */
export function clampClipRange(startMs, endMs, sourceDurationMs, minDurationMs = MIN_CLIP_DURATION_MS) {
  if (!Number.isSafeInteger(minDurationMs) || minDurationMs <= 0) {
    throw new Error('最小裁切長度設定無效。');
  }
  if (!Number.isSafeInteger(sourceDurationMs) || sourceDurationMs < minDurationMs) {
    throw new Error(`原片長度至少需 ${(minDurationMs / 1000).toFixed(1)} 秒才能裁切。`);
  }
  const rawStart = Number.isFinite(startMs) ? Math.round(startMs) : 0;
  const rawEnd = Number.isFinite(endMs) ? Math.round(endMs) : sourceDurationMs;
  let clampedStart = Math.max(0, Math.min(sourceDurationMs - minDurationMs, rawStart));
  let clampedEnd = Math.max(minDurationMs, Math.min(sourceDurationMs, rawEnd));

  if (clampedEnd - clampedStart < minDurationMs) {
    if (clampedStart + minDurationMs <= sourceDurationMs) {
      clampedEnd = clampedStart + minDurationMs;
    } else {
      clampedStart = sourceDurationMs - minDurationMs;
      clampedEnd = sourceDurationMs;
    }
  }
  return { startMs: clampedStart, endMs: clampedEnd, durationMs: clampedEnd - clampedStart };
}

/**
 * 解析秒數表單欄位為整數毫秒並嚴格驗證；比對整數毫秒以避免浮點往返誤拒完整片尾。
 * @param {string} startValue
 * @param {string} endValue
 * @param {number} sourceDurationMs
 * @param {{ minDurationMs?: number }} [options]
 * @returns {{ startMs: number, endMs: number, durationMs: number }}
 */
export function parseClipRangeSeconds(startValue, endValue, sourceDurationMs, options = {}) {
  const startText = typeof startValue === 'string' ? startValue.trim() : '';
  const endText = typeof endValue === 'string' ? endValue.trim() : '';
  if (!startText || !endText) {
    throw new Error('請填寫裁切的開始與結束秒數。');
  }
  const startSec = Number(startText);
  const endSec = Number(endText);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) {
    throw new Error('裁切秒數必須為有效數字。');
  }
  return validateClipRange(Math.round(startSec * 1000), Math.round(endSec * 1000), sourceDurationMs, options);
}

/**
 * 檢查目前工作台狀態是否允許啟動課後快剪，阻擋內建範例沙盒與未確認儲存狀態。
 * @param {{
 *   demoActive?: boolean,
 *   storageUnconfirmed?: boolean,
 *   busy?: boolean,
 *   sourceDurationMs?: number,
 *   hasSourceFile?: boolean,
 * }} state
 * @returns {{ ok: true } | { ok: false, code: 'demo-active' | 'storage-unconfirmed' | 'busy' | 'no-source', message: string }}
 */
export function guardClipTrim(state) {
  if (state.storageUnconfirmed) {
    return {
      ok: false,
      code: 'storage-unconfirmed',
      message: '保存狀態未確認，已暫停裁切；請先另存原片與筆記後重新開啟頁面。',
    };
  }
  if (state.demoActive) {
    return {
      ok: false,
      code: 'demo-active',
      message: '目前為內建範例模式，無法裁切範例影片；請先按「清除範例」並選取自己的影片。',
    };
  }
  if (state.busy) {
    return {
      ok: false,
      code: 'busy',
      message: '目前有其他媒體操作進行中，請先停止或等待完成後再裁切。',
    };
  }
  if (!state.hasSourceFile || !Number.isSafeInteger(state.sourceDurationMs) || (state.sourceDurationMs ?? 0) <= 0) {
    return {
      ok: false,
      code: 'no-source',
      message: '請先選取左邊示範影片，再開始本機快剪。',
    };
  }
  return { ok: true };
}

/**
 * 建立不可變的純本機裁切計畫；不估算壓縮後檔案大小，且預設另存新副本不覆蓋原長片。
 * @param {{
 *   sourceDurationMs: number,
 *   startMs: number,
 *   endMs: number,
 *   sourceBytes?: number | null,
 *   hasAudioTrack?: boolean,
 *   preferRemux?: boolean,
 *   minDurationMs?: number,
 * }} input
 * @returns {ClipTrimPlan}
 */
export function planClipTrim(input) {
  const range = validateClipRange(input.startMs, input.endMs, input.sourceDurationMs, {
    minDurationMs: input.minDurationMs,
  });
  const removedDurationMs = input.sourceDurationMs - range.durationMs;
  const trimmedDurationRatio = removedDurationMs / input.sourceDurationMs;
  const preferRemux = input.preferRemux !== false;
  const sourceBytes =
    typeof input.sourceBytes === 'number' && Number.isSafeInteger(input.sourceBytes) && input.sourceBytes > 0
      ? input.sourceBytes
      : null;

  // 超過 60 秒或來源等比拷貝量超過 30 MiB（或未知大小）時切換分塊 fMP4，避免 iOS Safari 連續配置大 ArrayBuffer。
  const targetMode = chooseClipTargetMode({
    durationMs: range.durationMs,
    sourceDurationMs: input.sourceDurationMs,
    sourceBytes,
  });
  return Object.freeze({
    sourceDurationMs: input.sourceDurationMs,
    startMs: range.startMs,
    endMs: range.endMs,
    durationMs: range.durationMs,
    startSec: range.startMs / 1000,
    endSec: range.endMs / 1000,
    durationSec: range.durationMs / 1000,
    removedDurationMs,
    trimmedDurationRatio,
    sourceBytes,
    // 不猜測有損壓縮體積，必須等實際輸出 Blob 誕生後才呈現真實 bytes。
    estimatedOutputBytes: null,
    preserveAudio: input.hasAudioTrack !== false,
    preferRemux,
    strategy: preferRemux ? 'remux-preferred' : 'transcode-pts',
    targetMode,
    withinComparisonLimit: range.durationMs <= MAX_CLIP_DURATION_MS,
    defaultAction: 'save-new-copy',
    overwriteOriginal: false,
    uploadAllowed: false,
    privacy: Object.freeze({
      localOnly: true,
      stripsOriginalFilename: true,
      aiScoring: false,
    }),
  });
}

/**
 * 依實際輸出容器 MIME 產生匿名檔名，絕不帶入使用者原檔名。
 * @param {string} mimeType
 * @returns {string}
 */
export function buildTrimmedFilename(mimeType) {
  const mime = typeof mimeType === 'string' ? mimeType.toLowerCase() : '';
  if (mime.includes('quicktime')) return `${CLIP_DEFAULT_OUTPUT_BASENAME}.mov`;
  if (mime.startsWith('video/webm')) return `${CLIP_DEFAULT_OUTPUT_BASENAME}.webm`;
  if (mime.includes('matroska')) return `${CLIP_DEFAULT_OUTPUT_BASENAME}.mkv`;
  return `${CLIP_DEFAULT_OUTPUT_BASENAME}.mp4`;
}

/**
 * 僅依實際輸出 Blob bytes 計算真實節省量，誠實揭露重新編碼後檔案可能變大的情況。
 * @param {{
 *   plan: ClipTrimPlan,
 *   actualBytes: number,
 *   mimeType: string,
 *   strategy?: ClipStrategy,
 *   preservedAudio?: boolean,
 *   hadSourceAudio?: boolean,
 *   elapsedMs?: number | null,
 * }} input
 * @returns {ClipTrimSummary}
 */
export function summarizeClipTrimResult(input) {
  if (!Number.isSafeInteger(input.actualBytes) || input.actualBytes <= 0) {
    throw new Error('輸出檔案大小無效，未接受本次裁切結果。');
  }
  const sourceBytes = input.plan.sourceBytes;
  const savedBytes = sourceBytes !== null ? sourceBytes - input.actualBytes : null;
  const savedRatio = sourceBytes !== null && savedBytes !== null ? savedBytes / sourceBytes : null;
  const elapsedMs =
    typeof input.elapsedMs === 'number' && Number.isFinite(input.elapsedMs) && input.elapsedMs >= 0
      ? Math.round(input.elapsedMs)
      : null;

  return Object.freeze({
    actualBytes: input.actualBytes,
    sourceBytes,
    savedBytes,
    savedRatio,
    sizeIncreased: savedBytes !== null && savedBytes < 0,
    strategy: input.strategy ?? input.plan.strategy,
    targetMode: input.plan.targetMode,
    preservedAudio: Boolean(input.preservedAudio),
    hadSourceAudio: Boolean(input.hadSourceAudio),
    elapsedMs,
    durationMs: input.plan.durationMs,
    mimeType: input.mimeType,
    filename: buildTrimmedFilename(input.mimeType),
    overwriteOriginal: false,
  });
}

/**
 * 格式化本機檔案位元組數為人類可讀字串。
 * @param {number} bytes
 * @returns {string}
 */
export function formatClipBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

/**
 * @typedef {{
 *   file: Blob,
 *   plan: ClipTrimPlan,
 *   signal?: AbortSignal,
 *   progress?: (info: ClipTrimProgress) => void,
 *   createWorker?: () => Worker,
 *   documentRef?: Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>,
 *   windowRef?: Pick<Window, 'addEventListener' | 'removeEventListener'>,
 *   watchdogMs?: number,
 * }} TrimClipBlobOptions
 */

/**
 * 在獨立 Module Worker 中執行本機片段裁切；取消、背景切換或逾時皆確定性 terminate Worker。
 * 絕不接受晚到結果，且不觸碰原本的播放器、原長片或既有筆記。
 * @param {TrimClipBlobOptions} options
 * @returns {Promise<{ blob: Blob, diagnostics: ClipTrimDiagnostics, summary: ClipTrimSummary }>}
 */
export async function trimClipBlob({
  file,
  plan,
  signal,
  progress = () => {},
  createWorker = () => new Worker(new URL('./clip-trimmer-worker.js', import.meta.url), { type: 'module', name: 'dance-stamp-clip-trimmer' }),
  documentRef = document,
  windowRef = window,
  watchdogMs = CLIP_WATCHDOG_TIMEOUT_MS,
}) {
  const parent = signal ?? new AbortController().signal;
  parent.throwIfAborted();
  if (documentRef.hidden) {
    throw new Error('離開前景，未啟動裁切；原長片保留。');
  }
  if (!(file instanceof Blob) || !file.size) {
    throw new Error('請先選取有效的本機影片再裁切。');
  }
  // 在啟動 Worker 前重新驗證計畫邊界，防止外部傳入已被篡改的範圍。
  validateClipRange(plan.startMs, plan.endMs, plan.sourceDurationMs);

  return new Promise((resolve, reject) => {
    /** @type {Worker | null} */
    let worker = null;
    let terminal = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let watchdog;
    const id = crypto.randomUUID();
    const began = performance.now();

    /** @param {boolean} ok @param {unknown} value @param {Record<string, unknown> | null} [diagnostics] */
    const finish = (ok, value, diagnostics = null) => {
      if (terminal) return;
      terminal = true;
      clearTimeout(watchdog);
      parent.removeEventListener('abort', aborted);
      documentRef.removeEventListener('visibilitychange', visibility);
      windowRef.removeEventListener('pagehide', leaving);

      const own = worker;
      worker = null;
      const cleanupErrors = [];
      const termination = {
        called: !!own,
        returned: false,
        physicalResourceExitIndependentlyVerified: false,
      };
      try {
        if (own) {
          own.onmessage = null;
          own.onerror = null;
          own.onmessageerror = null;
          own.terminate();
          termination.returned = true;
        }
      } catch (error) {
        cleanupErrors.push({ name: 'worker.terminate', error: error instanceof Error ? error.name : 'Error' });
        if (ok) {
          ok = false;
          value = error;
        }
      }

      const ownerElapsedMs = performance.now() - began;
      const metadata = {
        ...(diagnostics ?? {}),
        workerTermination: termination,
        ownerCleanupErrors: cleanupErrors,
        ownerElapsedMs,
      };

      // 首結果先佔終態；取消或離頁先到時，永遠不接收晚到的裁切 Blob。
      if (ok) {
        const blob = /** @type {Blob} */ (value);
        const diag = /** @type {ClipTrimDiagnostics} */ (metadata);
        const summary = summarizeClipTrimResult({
          plan,
          actualBytes: blob.size,
          mimeType: blob.type || diag.output?.mime || 'video/mp4',
          strategy: diag.strategy,
          preservedAudio: diag.preservedAudio,
          hadSourceAudio: diag.hadSourceAudio,
          elapsedMs: diag.elapsedMs ?? ownerElapsedMs,
        });
        resolve({ blob, diagnostics: diag, summary });
      } else {
        const err = value instanceof Error ? value : new Error(String(value));
        reject(Object.assign(new Error(err.message, { cause: err }), { name: err.name || 'Error', metadata }));
      }
    };

    const aborted = () => finish(false, parent.reason ?? new DOMException('已停止裁切，原長片保留。', 'AbortError'));
    const visibility = () => {
      if (documentRef.hidden) {
        finish(false, new DOMException('離開前景，已停止裁切；原長片保留。', 'AbortError'));
      }
    };
    const leaving = () => finish(false, new DOMException('離開頁面，已停止裁切；原長片保留。', 'AbortError'));
    const armWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        finish(false, new DOMException('裁切等待進展逾時，已停止並保留原長片。', 'TimeoutError'));
      }, watchdogMs);
    };

    parent.addEventListener('abort', aborted, { once: true });
    documentRef.addEventListener('visibilitychange', visibility);
    windowRef.addEventListener('pagehide', leaving);

    try {
      parent.throwIfAborted();
      worker = createWorker();
      worker.onmessage = event => {
        if (terminal || !event.isTrusted || event.target !== worker || event.data?.id !== id) return;
        const message = event.data;
        if (parent.aborted) {
          aborted();
          return;
        }
        if (documentRef.hidden) {
          visibility();
          return;
        }

        if (message.kind === 'progress') {
          if (!Number.isFinite(message.fraction) || message.fraction < 0 || message.fraction > 1) {
            finish(false, new Error('裁切進度協定無效，原長片保留。'));
            return;
          }
          armWatchdog();
          try {
            progress({ stage: typeof message.stage === 'string' ? message.stage : 'trimming', fraction: message.fraction });
          } catch (error) {
            finish(false, error);
          }
        } else if (message.kind === 'error') {
          const err = new Error(typeof message.error?.message === 'string' ? message.error.message : '裁切失敗，原長片保留。');
          err.name = typeof message.error?.name === 'string' && message.error.name.trim() ? message.error.name : 'Error';
          finish(false, err, message.diagnostics ?? null);
        } else if (message.kind === 'result') {
          const { blob, diagnostics } = message;
          if (
            !(blob instanceof Blob) ||
            !blob.size ||
            !blob.type.startsWith('video/') ||
            diagnostics?.backend !== 'local-clip-trimmer' ||
            diagnostics.output?.bytes !== blob.size ||
            diagnostics.plannedStartMs !== plan.startMs ||
            diagnostics.plannedEndMs !== plan.endMs ||
            diagnostics.plannedDurationMs !== plan.durationMs ||
            diagnostics.memoryPolicy?.wholeFileArrayBufferAvoided !== true ||
            diagnostics.cleanupCallsCompleted !== true ||
            !Array.isArray(diagnostics.cleanupErrors) ||
            diagnostics.cleanupErrors.length > 0 ||
            (diagnostics.hadSourceAudio === true && diagnostics.preservedAudio !== true)
          ) {
            finish(false, new Error('裁切副本或清理收據不完整，已保留原長片。'), diagnostics ?? null);
            return;
          }
          finish(true, blob, diagnostics);
        } else {
          finish(false, new Error('裁切 Worker 回覆格式無效。'));
        }
      };
      worker.onerror = event => {
        if (!event.isTrusted || event.target !== worker) return;
        event.preventDefault();
        const err = new Error(event.message || '裁切 Worker 失敗，原長片保留。');
        err.name = 'WorkerError';
        finish(false, err);
      };
      worker.onmessageerror = event => {
        if (!event.isTrusted || event.target !== worker) return;
        finish(false, new DOMException('無法接收裁切 Worker 回覆。', 'DataCloneError'));
      };

      armWatchdog();
      worker.postMessage({ kind: 'trim', id, request: { file, plan } });
    } catch (error) {
      finish(false, error);
    }
  });
}
