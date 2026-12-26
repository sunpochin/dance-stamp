/* 檔案用途：專用 Module Worker 有界抽取雙片音軌、即時降採樣至 8kHz 並執行確定性自動對拍。所在層：背景媒體分析。主要關聯：audio-sync.js、audio-sync-dsp.js、pts-input.js。 */
import { Input, BlobSource, MP4, QTFF, WEBM, MATROSKA, AudioSampleSink } from './mediabunny.js';
import { auditEdits } from './pts-input.js';
import {
  TARGET_SAMPLE_RATE,
  MAX_REF_PRACTICE_MS,
  MAX_SELF_WINDOW_MS,
  SYNC_THRESHOLDS,
  createDownsampler,
  alignAudioPcm,
} from './audio-sync-dsp.js';

let started = false;

/**
 * 以 BlobSource 分塊讀取單支影片的有界時間窗音訊，逐包降採樣至 8kHz 單聲道並即時釋放原生 AudioData。
 * 絕不在記憶體駐留整支影片或 48kHz 全段 PCM，避免 iPhone Safari 發生 Jetsam OOM。
 * @param {Blob} blob
 * @param {{ startSec: number, endSec: number, maxDurationSec: number, role: 'reference' | 'self' }} options
 * @param {AbortSignal} signal
 * @param {(info: { stage: 'reference' | 'self', fraction: number }) => void} onProgress
 */
async function extractBoundedMono8k(blob, options, signal, onProgress) {
  if (typeof AudioDecoder !== 'function' || typeof AudioData !== 'function') {
    return { status: /** @type {const} */ ('refused'), reason: /** @type {const} */ ('unsupported-or-cancelled'), cleanupErrors: [] };
  }

  const cleanupErrors = [];
  /** @type {Input | null} */
  let input = null;
  /** @type {AsyncGenerator<any, void, unknown> | null} */
  let iterator = null;
  const checked = async work => {
    signal.throwIfAborted();
    const value = await work();
    signal.throwIfAborted();
    return value;
  };

  try {
    const activeInput = new Input({ source: new BlobSource(blob), formats: [MP4, QTFF, WEBM, MATROSKA] });
    input = activeInput;
    const format = await checked(() => activeInput.getFormat());
    const edits = await auditEdits(blob, signal, format === MP4 || format === QTFF);
    signal.throwIfAborted();

    const track = await checked(() => activeInput.getPrimaryAudioTrack());
    if (!track) {
      return { status: /** @type {const} */ ('refused'), reason: /** @type {const} */ ('no-audio-track'), cleanupErrors };
    }
    if (!await checked(() => track.canDecode())) {
      return { status: /** @type {const} */ ('refused'), reason: /** @type {const} */ ('unsupported-or-cancelled'), cleanupErrors };
    }

    const rawStart = await checked(() => track.getFirstTimestamp());
    const rawEnd = await checked(() => track.computeDuration());
    const edit = edits.trackBounds?.[track.id];
    const availStart = Math.max(rawStart, edit?.start ?? -Infinity);
    const availEnd = Math.min(rawEnd, edit?.end ?? Infinity);
    const effStart = Math.max(options.startSec, availStart);
    const effEnd = Math.min(options.endSec, availEnd, effStart + options.maxDurationSec);

    if (!Number.isFinite(effStart) || !Number.isFinite(effEnd) || effEnd - effStart < SYNC_THRESHOLDS.minOverlapMs / 1000) {
      return { status: /** @type {const} */ ('refused'), reason: /** @type {const} */ ('segment-too-short'), cleanupErrors };
    }

    const windowDurationSec = effEnd - effStart;
    const maxSamples = Math.ceil((windowDurationSec + 0.05) * TARGET_SAMPLE_RATE);
    /** @type {ReturnType<typeof createDownsampler> | null} */
    let downsampler = null;
    /** @type {Float32Array[]} */
    let planeBuffers = [];
    let packetIndex = 0;

    const stream = new AudioSampleSink(track).samples(effStart, effEnd);
    iterator = stream;
    while (true) {
      signal.throwIfAborted();
      const item = await stream.next();
      if (item.done) break;
      const sample = item.value;
      try {
        signal.throwIfAborted();
        if (!downsampler) {
          if (!Number.isFinite(sample.sampleRate) || sample.sampleRate < TARGET_SAMPLE_RATE) {
            return { status: /** @type {const} */ ('refused'), reason: /** @type {const} */ ('unsupported-or-cancelled'), cleanupErrors };
          }
          downsampler = createDownsampler(sample.sampleRate, maxSamples);
        }

        const channels = sample.numberOfChannels;
        const frames = sample.numberOfFrames;
        if (channels > 0 && frames > 0) {
          const trimStart = Math.max(0, Math.round((effStart - sample.timestamp) * sample.sampleRate));
          const trimEnd = Math.min(frames, Math.round((effEnd - sample.timestamp) * sample.sampleRate));
          const copyCount = trimEnd - trimStart;
          if (copyCount > 0) {
            if (planeBuffers.length !== channels || planeBuffers[0].length < copyCount) {
              const allocFrames = Math.max(copyCount, planeBuffers[0]?.length ?? 0);
              planeBuffers = Array.from({ length: channels }, () => new Float32Array(allocFrames));
            }
            const views = [];
            for (let ch = 0; ch < channels; ch++) {
              const view = planeBuffers[ch].subarray(0, copyCount);
              sample.copyTo(view, { planeIndex: ch, format: 'f32-planar', frameOffset: trimStart, frameCount: copyCount });
              views.push(view);
            }
            downsampler.push(views);
          }
        }

        packetIndex++;
        if (packetIndex % 10 === 0) {
          const fraction = Math.min(1, Math.max(0, (sample.timestamp - effStart) / windowDurationSec));
          onProgress({ stage: options.role, fraction });
        }
      } finally {
        // 每個解碼出的 AudioSample 都必須立即關閉，避免 WebCodecs 內部緩衝池耗盡。
        try { sample.close(); } catch (error) { cleanupErrors.push({ name: 'sample.close', error: error instanceof Error ? error.name : 'Error' }); }
      }
    }

    if (!downsampler) {
      return { status: /** @type {const} */ ('refused'), reason: /** @type {const} */ ('insufficient-onset-energy'), cleanupErrors };
    }

    return {
      status: /** @type {const} */ ('ok'),
      pcm: downsampler.finish(),
      effStartSec: effStart,
      effEndSec: effEnd,
      cleanupErrors,
    };
  } finally {
    if (iterator) {
      try { await iterator.return(); } catch (error) { cleanupErrors.push({ name: 'iterator.return', error: error instanceof Error ? error.name : 'Error' }); }
    }
    if (input) {
      try { input.dispose(); } catch (error) { cleanupErrors.push({ name: 'input.dispose', error: error instanceof Error ? error.name : 'Error' }); }
    }
  }
}

self.onmessage = async event => {
  if (started || !event.isTrusted || event.data?.kind !== 'sync' || typeof event.data.id !== 'string') return;
  started = true;
  const { id, request } = event.data;
  const controller = new AbortController();
  const began = performance.now();
  /** @type {{ name: string, error: string }[]} */
  const cleanupErrors = [];

  try {
    const { reference, self: selfBlob, recipe, selfFocusMs = 0 } = request;
    if (!(reference instanceof Blob) || !reference.size || !(selfBlob instanceof Blob) || !selfBlob.size) {
      throw new Error('需要兩支本機原片才能自動對拍。');
    }

    const refMaxSec = (MAX_REF_PRACTICE_MS / 1000) * recipe.rate;
    const refStartSec = recipe.startMs / 1000;
    const refEndSec = Math.min(recipe.endMs / 1000, refStartSec + refMaxSec);

    const selfTotalSec = recipe.selfDurationMs / 1000;
    const selfMaxSec = MAX_SELF_WINDOW_MS / 1000;
    let selfStartSec = 0;
    let selfEndSec = selfTotalSec;
    if (selfTotalSec > selfMaxSec) {
      const focusSec = Number.isFinite(selfFocusMs) && selfFocusMs > 0 ? selfFocusMs / 1000 : 0;
      selfStartSec = focusSec <= 0 ? 0 : Math.max(0, Math.min(selfTotalSec - selfMaxSec, focusSec - selfMaxSec / 2));
      selfEndSec = selfStartSec + selfMaxSec;
    }

    const refRes = await extractBoundedMono8k(
      reference,
      { startSec: refStartSec, endSec: refEndSec, maxDurationSec: refMaxSec, role: 'reference' },
      controller.signal,
      progress => self.postMessage({ id, kind: 'progress', ...progress }),
    );
    cleanupErrors.push(...refRes.cleanupErrors);
    if (refRes.status !== 'ok') {
      self.postMessage({
        id,
        kind: 'result',
        result: {
          confident: false,
          reason: refRes.reason,
          offsetMs: null,
          correlation: 0,
          psr: 0,
          peakRatio: 0,
          secondPeak: 0,
          overlapMs: 0,
          rate: recipe.rate,
        },
        diagnostics: {
          elapsedMs: performance.now() - began,
          cleanupCallsCompleted: cleanupErrors.length === 0,
          cleanupErrors,
          refWindowMs: null,
          selfWindowMs: null,
        },
      });
      return;
    }

    const selfRes = await extractBoundedMono8k(
      selfBlob,
      { startSec: selfStartSec, endSec: selfEndSec, maxDurationSec: selfMaxSec, role: 'self' },
      controller.signal,
      progress => self.postMessage({ id, kind: 'progress', ...progress }),
    );
    cleanupErrors.push(...selfRes.cleanupErrors);
    if (selfRes.status !== 'ok') {
      self.postMessage({
        id,
        kind: 'result',
        result: {
          confident: false,
          reason: selfRes.reason,
          offsetMs: null,
          correlation: 0,
          psr: 0,
          peakRatio: 0,
          secondPeak: 0,
          overlapMs: 0,
          rate: recipe.rate,
        },
        diagnostics: {
          elapsedMs: performance.now() - began,
          cleanupCallsCompleted: cleanupErrors.length === 0,
          cleanupErrors,
          refWindowMs: { startMs: Math.round(refRes.effStartSec * 1000), endMs: Math.round(refRes.effEndSec * 1000) },
          selfWindowMs: null,
        },
      });
      return;
    }

    self.postMessage({ id, kind: 'progress', stage: 'correlating', fraction: 0.95 });
    const selfWindowStartMs = Math.round(selfRes.effStartSec * 1000);
    // 若示範片因開頭空 edit 導致實聲晚於 recipe.startMs，須扣除其換算後的練習時間前導差。
    const refLeadPracticeMs = Math.max(0, (refRes.effStartSec * 1000 - recipe.startMs) / recipe.rate);
    const aligned = alignAudioPcm({
      refPcm: refRes.pcm,
      selfPcm: selfRes.pcm,
      rate: recipe.rate,
      sampleRate: TARGET_SAMPLE_RATE,
      selfWindowStartMs,
    });
    const adjustedOffsetMs = aligned.confident && aligned.offsetMs !== null
      ? Math.round(aligned.offsetMs - refLeadPracticeMs)
      : null;

    self.postMessage({
      id,
      kind: 'result',
      result: { ...aligned, offsetMs: adjustedOffsetMs },
      diagnostics: {
        elapsedMs: performance.now() - began,
        cleanupCallsCompleted: cleanupErrors.length === 0,
        cleanupErrors,
        refWindowMs: { startMs: Math.round(refRes.effStartSec * 1000), endMs: Math.round(refRes.effEndSec * 1000) },
        selfWindowMs: { startMs: selfWindowStartMs, endMs: Math.round(selfRes.effEndSec * 1000) },
      },
    });
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    self.postMessage({
      id,
      kind: 'error',
      error: { name: error.name || 'Error', message: error.message || String(error) },
      diagnostics: {
        elapsedMs: performance.now() - began,
        cleanupCallsCompleted: cleanupErrors.length === 0,
        cleanupErrors,
      },
    });
  }
};
