/* 檔案用途：專用 Worker 的本機裁切執行引擎，以 BlobSource 分塊讀取與 Mediabunny Conversion 優先快速重封裝並保留音訊軌。所在層：獨立編解碼 Worker 純邏輯。主要關聯：clip-trimmer.js、clip-trimmer-worker.js、pts-input.js、Mediabunny1.65.0。 */
import { CLIP_COPY_BOUNDARY_TOLERANCE_SEC, chooseClipTargetMode, validateClipRange } from './clip-trimmer.js';

/**
 * @typedef {{
 *   Input: typeof import('./mediabunny').Input,
 *   BlobSource: typeof import('./mediabunny').BlobSource,
 *   formats: readonly unknown[],
 *   MP4: unknown,
 *   QTFF: unknown,
 *   Output: typeof import('./mediabunny').Output,
 *   Mp4OutputFormat: typeof import('./mediabunny').Mp4OutputFormat,
 *   BufferTarget: typeof import('./mediabunny').BufferTarget,
 *   AppendOnlyStreamTarget: typeof import('./mediabunny').AppendOnlyStreamTarget,
 *   Conversion: typeof import('./mediabunny').Conversion,
 *   auditEdits: typeof import('./pts-input').auditEdits,
 * }} ClipTrimDeps
 */

/**
 * 執行單次本機片段裁切；不讀整檔 arrayBuffer()、剝除中繼標籤、強制驗證原音訊軌未遺失，
 * 並在取消或失敗時依序釋放 Conversion／Input／Output 資源並回傳清理收據。
 * @param {{ file: Blob, plan: import('./clip-trimmer').ClipTrimPlan }} request
 * @param {AbortSignal} signal
 * @param {(info: import('./clip-trimmer').ClipTrimProgress) => void} progress
 * @param {ClipTrimDeps} deps
 * @returns {Promise<{ blob: Blob, diagnostics: import('./clip-trimmer').ClipTrimDiagnostics }>}
 */
export async function trimClipCore(request, signal, progress, deps) {
  const { file, plan } = request;
  if (!(file instanceof Blob) || !file.size) {
    throw new Error('請提供有效的本機影片，原長片保留。');
  }
  const range = validateClipRange(plan.startMs, plan.endMs, plan.sourceDurationMs);
  const sourceBytes = plan.sourceBytes ?? (Number.isSafeInteger(file.size) && file.size > 0 ? file.size : null);
  const targetMode = chooseClipTargetMode({
    durationMs: range.durationMs,
    sourceDurationMs: plan.sourceDurationMs,
    sourceBytes,
  });
  const startSec = range.startMs / 1000;
  const endSec = range.endMs / 1000;

  /** @type {import('./clip-trimmer').ClipTrimDiagnostics} */
  const diagnostics = {
    backend: 'local-clip-trimmer',
    strategy: plan.preferRemux === false ? 'transcode-pts' : 'remux-preferred',
    targetMode,
    plannedStartMs: range.startMs,
    plannedEndMs: range.endMs,
    plannedDurationMs: range.durationMs,
    sourceBytes,
    hadSourceAudio: false,
    preservedAudio: false,
    output: { mime: 'video/mp4', bytes: 0, targetMode, encodedChunks: 0 },
    memoryPolicy: {
      wholeFileArrayBufferAvoided: true,
      contiguousBufferAvoided: targetMode === 'fragmented',
      targetMode,
      peakMemoryVerified: false,
    },
    cleanupErrors: [],
    cleanupCallsCompleted: false,
    elapsedMs: 0,
  };

  /** @type {any} */
  let input = null;
  /** @type {any} */
  let output = null;
  /** @type {any} */
  let conversion = null;
  /** @type {Promise<void> | undefined} */
  let cancelPromise;
  /** @type {Promise<void> | undefined} */
  let outputCancelPromise;
  /** @type {Blob | undefined} */
  let candidate;
  let finalized = false;
  let failed = false;
  /** @type {unknown} */
  let firstError;

  const began = performance.now();
  const remember = error => {
    if (!failed) {
      failed = true;
      firstError = error;
    }
  };
  const check = () => {
    if (failed) throw firstError;
    signal.throwIfAborted();
  };
  /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  const checked = async work => {
    check();
    const value = await work();
    check();
    return value;
  };
  /** @param {string} name @param {() => unknown | Promise<unknown>} work */
  const cleanup = async (name, work) => {
    try {
      await work();
    } catch (error) {
      remember(error);
      diagnostics.cleanupErrors.push({ name, error: error instanceof Error ? error.name : 'Error' });
    }
  };

  const stop = () => {
    if (conversion && !cancelPromise) {
      cancelPromise = cleanup('conversion.cancel', () => conversion.cancel());
    }
    if (input) {
      try {
        input.dispose();
      } catch (error) {
        remember(error);
        diagnostics.cleanupErrors.push({ name: 'input.dispose.onStop', error: error instanceof Error ? error.name : 'Error' });
      }
    }
    if (output && !finalized && !outputCancelPromise) {
      outputCancelPromise = cleanup('output.cancel.onStop', () => output.cancel());
    }
  };

  const aborted = () => {
    remember(signal.reason ?? new DOMException('已停止裁切，原長片保留。', 'AbortError'));
    stop();
  };
  signal.addEventListener('abort', aborted, { once: true });

  try {
    check();
    progress({ stage: 'input', fraction: 0 });
    // 僅以 BlobSource 分塊讀取本機容器，絕不呼叫 file.arrayBuffer() 整檔載入記憶體。
    input = new deps.Input({ source: new deps.BlobSource(file), formats: /** @type {any} */ (deps.formats) });
    const format = await checked(() => input.getFormat());
    progress({ stage: 'input', fraction: 0 });
    const edits = await deps.auditEdits(file, signal, format === deps.MP4 || format === deps.QTFF);
    check();
    progress({ stage: 'input', fraction: 0 });

    const videoTrack = await checked(() => input.getPrimaryVideoTrack());
    if (!videoTrack) {
      throw new Error('找不到可裁切的視訊軌，原長片保留。');
    }
    const videoEdit = edits.trackBounds?.[videoTrack.id];
    const rawVideoStart = await checked(() => videoTrack.getFirstTimestamp());
    const rawVideoEnd = await checked(() => videoTrack.computeDuration());
    const availStart = Math.max(rawVideoStart, videoEdit?.start ?? -Infinity);
    const availEnd = Math.min(rawVideoEnd, videoEdit?.end ?? Infinity);

    const audioTrack = await checked(() => input.getPrimaryAudioTrack());
    diagnostics.hadSourceAudio = Boolean(audioTrack);
    let audioAvailStart = -Infinity;
    let audioAvailEnd = Infinity;
    if (audioTrack) {
      const audioEdit = edits.trackBounds?.[audioTrack.id];
      const rawAudioStart = await checked(() => audioTrack.getFirstTimestamp());
      const rawAudioEnd = await checked(() => audioTrack.computeDuration());
      audioAvailStart = Math.max(rawAudioStart, audioEdit?.start ?? -Infinity);
      audioAvailEnd = Math.min(rawAudioEnd, audioEdit?.end ?? Infinity);
      if (!Number.isFinite(audioAvailStart) || !Number.isFinite(audioAvailEnd) || audioAvailEnd < audioAvailStart) {
        throw new Error('無法確認原音訊軌有效時間區間，原長片保留。');
      }
      if (Math.max(audioAvailStart, startSec) >= Math.min(audioAvailEnd, endSec)) {
        throw new Error('裁切範圍未涵蓋原音訊軌有效區間，已停止裁切並保留原長片。');
      }
    }

    // 手機錄影的音軌偶爾比最後視訊格長 80–200ms；允許尾端延伸至最長有效軌，但起點必須落在視訊軌內。
    const maxEndSec = audioTrack ? Math.max(availEnd, audioAvailEnd) : availEnd;
    if (!Number.isFinite(availStart) || !Number.isFinite(availEnd) || startSec < availStart - 0.05 || startSec >= availEnd || endSec > maxEndSec + 0.05) {
      throw new Error('裁切範圍超出原片可確認的視訊區間，原長片保留。');
    }
    progress({ stage: 'input', fraction: 0 });

    /** @type {Uint8Array<ArrayBuffer>[]} */
    const parts = [];
    const target =
      targetMode === 'buffer'
        ? new deps.BufferTarget()
        : new deps.AppendOnlyStreamTarget(
            new WritableStream({
              write(bytes) {
                parts.push(new Uint8Array(bytes));
              },
            }),
          );
    const outputFormat = new deps.Mp4OutputFormat(
      targetMode === 'fragmented' ? { fastStart: 'fragmented', minimumFragmentDuration: 1 } : {},
    );
    output = new deps.Output({ target, format: outputFormat });

    conversion = await checked(() =>
      deps.Conversion.init({
        input,
        output,
        tracks: 'primary',
        trim: { start: startSec, end: endSec },
        // 預設優先快速重封裝（keyframe 容差 0.5s 內直接複製封包）；超過容差則退回精準 WebCodecs 重編碼。
        copy:
          diagnostics.strategy === 'remux-preferred'
            ? { mode: 'preferred', boundaryPolicy: 'expand', boundaryTolerance: CLIP_COPY_BOUNDARY_TOLERANCE_SEC }
            : false,
        // 剝除原始容器 metadata 標籤並將 creationTime 設為 null，避免位置、裝置、原檔名或裁切當下時間戳流出。
        tags: { creationTime: null },
        showWarnings: false,
      }),
    );
    progress({ stage: 'input', fraction: 0 });

    if (!conversion.isValid) {
      throw new Error('此瀏覽器目前無法裁切這個影片編碼，原長片保留。');
    }
    const utilized = Array.isArray(conversion.utilizedTracks) ? conversion.utilizedTracks : [];
    const hasVideoOut = utilized.some(track => typeof track?.isVideoTrack === 'function' && track.isVideoTrack());
    if (!hasVideoOut) {
      throw new Error('裁切輸出缺少視訊軌，已停止並保留原長片。');
    }
    const hasAudioOut = utilized.some(track => typeof track?.isAudioTrack === 'function' && track.isAudioTrack());
    // 嚴禁把解碼／編碼失敗的音訊軌靜默丟棄成無聲影片。
    if (diagnostics.hadSourceAudio && !hasAudioOut) {
      throw new Error('無法保留原音訊軌，已停止裁切並保留原長片。');
    }
    diagnostics.preservedAudio = hasAudioOut;

    conversion.onProgress = value => {
      if (signal.aborted || !Number.isFinite(value)) return;
      const clamped = Math.max(0, Math.min(1, value));
      progress({ stage: 'trimming', fraction: clamped });
    };

    await checked(() => conversion.execute());
    finalized = true;
    progress({ stage: 'finalizing', fraction: 1 });

    const mime = (await checked(() => output.getMimeType())) || 'video/mp4';
    if (targetMode === 'buffer') {
      if (!(target instanceof deps.BufferTarget) || !(target.buffer instanceof ArrayBuffer)) {
        throw new Error('裁切輸出緩衝尚未完成，原長片保留。');
      }
      candidate = new Blob([target.buffer], { type: mime });
    } else {
      candidate = new Blob(parts, { type: mime });
    }
    if (!candidate.size) {
      throw new Error('裁切輸出檔案為空，原長片保留。');
    }
    diagnostics.output = {
      mime,
      bytes: candidate.size,
      targetMode,
      encodedChunks: targetMode === 'fragmented' ? parts.length : 1,
    };
  } catch (error) {
    remember(error);
  } finally {
    if (signal.aborted) {
      remember(signal.reason ?? new DOMException('已停止裁切，原長片保留。', 'AbortError'));
    }
    if (cancelPromise) {
      await cancelPromise;
    } else if (conversion && !finalized) {
      await cleanup('conversion.cancel', () => conversion.cancel());
    }
    if (input) {
      await cleanup('input.dispose', () => input.dispose());
    }
    if (outputCancelPromise) {
      await outputCancelPromise;
    } else if (output && !finalized) {
      await cleanup('output.cancel', () => output.cancel());
    }
    signal.removeEventListener('abort', aborted);
    diagnostics.elapsedMs = performance.now() - began;
    diagnostics.cleanupCallsCompleted = diagnostics.cleanupErrors.length === 0;
  }

  if (signal.aborted) {
    remember(signal.reason ?? new DOMException('已停止裁切，原長片保留。', 'AbortError'));
  }
  if (failed || !candidate) {
    const err = firstError instanceof Error ? firstError : new Error(String(firstError ?? '裁切失敗，原長片保留。'));
    throw Object.assign(new Error(err.message, { cause: err }), { name: err.name || 'Error', metadata: diagnostics });
  }
  return { blob: candidate, diagnostics };
}
