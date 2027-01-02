/* 檔案用途：節奏波形與 8 拍刻度視覺時間軸（固定 240–480 bins 正規化、Salsa 1／5 拍重拍區分、鍵盤微調與無音軌刻度降級）。所在層：純繪圖與時間軸互動。主要關聯：audio-sync-dsp.js、beats.js、timeline.js、main.js。 */
import { beatPosition, salsaBeatMeta } from './beats.js';
import { comparison } from './timeline.js';

export const MIN_WAVEFORM_BINS = 240;
export const DEFAULT_WAVEFORM_BINS = 360;
export const MAX_WAVEFORM_BINS = 480;
export const MAX_BEAT_TICKS = 2000;
const KEYBOARD_FALLBACK_STEP_MS = 100;
const KEYBOARD_FINE_STEP_MS = 10;
const BEAT_MATCH_EPSILON_MS = 1;

// 深色背景 #0e1519 上所有前景波形、刻度與文字皆達 WCAG AA ≥ 4.5:1（baseline 屬裝飾性中線，對比度 2.28:1）；另以高度與虛線區分拍種避免單靠顏色。
export const WAVEFORM_PALETTE = Object.freeze({
  background: '#0e1519',
  barPlayed: '#70ba9c',
  barUnplayed: '#6c838c',
  baseline: '#455258',
  beatOne: '#b9f2c8',
  beatFive: '#dfbb72',
  beatAccent: '#b9f2c8',
  beatRest: '#8fa0a8',
  beatStep: '#718087',
  labelPrimary: '#b9f2c8',
  labelAccentFive: '#dfbb72',
  labelSecondary: '#c5ced0',
  playhead: '#f4f2ee',
});

/** @typedef {import('./beats').SalsaAccentStyle} SalsaAccentStyle */
/** @typedef {{ bins: Float32Array, startMs: number, endMs: number }} WaveformWindow */
/**
 * @typedef {{
 *   bins: Float32Array,
 *   binCount: number,
 *   peak: number,
 *   hasWaveform: boolean,
 *   isSilent: boolean,
 *   sourceLength: number,
 * }} BinnedWaveform
 */
/**
 * @typedef {{
 *   index: number,
 *   eight: number,
 *   beat: number,
 *   label: string,
 *   sourceMs: number,
 *   timeMs: number,
 *   ratio: number,
 *   isBarStart: boolean,
 *   isHalfBarAccent: boolean,
 *   isBreak: boolean,
 *   isAccent: boolean,
 *   isRest: boolean,
 *   role: import('./beats').BeatRole,
 *   ariaLabel: string,
 * }} BeatTick
 */
/** @typedef {{ ratio: number, timeMs: number, label: string }} RulerTick */
/**
 * @typedef {{
 *   mode: 'beats' | 'seconds',
 *   hasWaveform: boolean,
 *   isPartialWaveform: boolean,
 *   isSilent: boolean,
 *   binCount: number,
 *   bins: Float32Array,
 *   peak: number,
 *   ticks: BeatTick[],
 *   rulerTicks: RulerTick[],
 *   durationMs: number,
 *   startMs: number,
 *   lowerMs: number,
 *   rate: number,
 *   beatGrid: import('./types').BeatGrid | null,
 *   accentStyle: SalsaAccentStyle,
 * }} WaveformTimelineModel
 */

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/**
 * 將要求的分桶數夾限在 240–480 之間，防止長影片配置過大的繪圖緩衝。
 * @param {number} [bins]
 * @returns {number}
 */
export function clampWaveformBins(bins = DEFAULT_WAVEFORM_BINS) {
  if (typeof bins !== 'number' || !Number.isFinite(bins)) return DEFAULT_WAVEFORM_BINS;
  return clamp(Math.round(bins), MIN_WAVEFORM_BINS, MAX_WAVEFORM_BINS);
}

/**
 * 將 Onset／能量包絡或單聲道 PCM 壓縮為固定 240–480 bins 正規化峰值陣列（0–1）。
 * 不在主執行緒配置整檔解碼緩衝；遇空陣列、全零靜音或非有限值皆防除零並回傳安全零值。
 * @param {Float32Array | ArrayLike<number> | null | undefined} envelope
 * @param {{ bins?: number, valueMode?: 'positive' | 'abs' }} [options]
 * @returns {BinnedWaveform}
 */
export function binWaveformEnvelope(envelope, options = {}) {
  const binCount = clampWaveformBins(options.bins);
  const valueMode = options.valueMode === 'abs' ? 'abs' : 'positive';
  const bins = new Float32Array(binCount);
  const sourceLength = envelope && typeof envelope.length === 'number' && envelope.length > 0
    ? Math.floor(envelope.length)
    : 0;
  if (!envelope || sourceLength === 0) {
    return { bins, binCount, peak: 0, hasWaveform: false, isSilent: true, sourceLength: 0 };
  }

  let maxPeak = 0;
  if (sourceLength >= binCount) {
    // 連續切分並取每桶最大值，避免跳點抽樣漏掉短促的鼓點峰值。
    for (let i = 0; i < binCount; i++) {
      const start = Math.floor((i * sourceLength) / binCount);
      const end = Math.max(start + 1, Math.floor(((i + 1) * sourceLength) / binCount));
      let bucketPeak = 0;
      for (let j = start; j < end && j < sourceLength; j++) {
        const raw = Number(envelope[j]);
        if (!Number.isFinite(raw)) continue;
        const mag = valueMode === 'abs' ? Math.abs(raw) : Math.max(raw, 0);
        if (mag > bucketPeak) bucketPeak = mag;
      }
      bins[i] = bucketPeak;
      if (bucketPeak > maxPeak) maxPeak = bucketPeak;
    }
  } else {
    // 樣本數少於目標桶數時單調映射填滿，避免產生空洞或 NaN。
    for (let i = 0; i < binCount; i++) {
      const idx = Math.min(sourceLength - 1, Math.floor((i * sourceLength) / binCount));
      const raw = Number(envelope[idx]);
      const mag = Number.isFinite(raw)
        ? (valueMode === 'abs' ? Math.abs(raw) : Math.max(raw, 0))
        : 0;
      bins[i] = mag;
      if (mag > maxPeak) maxPeak = mag;
    }
  }

  if (!(maxPeak > 0) || !Number.isFinite(maxPeak)) {
    bins.fill(0);
    return { bins, binCount, peak: 0, hasWaveform: false, isSilent: true, sourceLength };
  }

  for (let i = 0; i < binCount; i++) {
    const normalized = bins[i] / maxPeak;
    bins[i] = Number.isFinite(normalized) ? clamp(normalized, 0, 1) : 0;
  }
  return { bins, binCount, peak: maxPeak, hasWaveform: true, isSilent: false, sourceLength };
}

/**
 * 計算已抽取單聲道 PCM 對應的老師原片毫秒邊界，避免音軌提前結束時把波形拉長漂移。
 * @param {number} effStartSec
 * @param {number} effEndSec
 * @param {number} pcmLength
 * @param {number} sampleRate
 * @returns {{ startMs: number, endMs: number } | null}
 */
export function computeWaveformWindowBounds(effStartSec, effEndSec, pcmLength, sampleRate) {
  if (!Number.isFinite(effStartSec) || !Number.isFinite(effEndSec) || !Number.isFinite(sampleRate) || sampleRate <= 0) return null;
  if (!Number.isFinite(pcmLength) || pcmLength <= 0) return null;
  const startMs = Math.round(effStartSec * 1000);
  const decodedEndMs = Math.round(effStartSec * 1000 + (pcmLength / sampleRate) * 1000);
  const endMs = Math.min(Math.round(effEndSec * 1000), decodedEndMs);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  return { startMs, endMs };
}

/**
 * 依目前比較區間對應的老師原片毫秒範圍，從已抽取的輕量波形視窗切片重取樣。
 * 預設保留既有正規化振幅比例，避免切片落在安靜區時將背景雜訊放大為滿格假鼓點。
 * @param {WaveformWindow | null | undefined} waveform
 * @param {number} windowStartMs
 * @param {number} windowEndMs
 * @param {number} [bins]
 * @param {{ renormalize?: boolean }} [options]
 * @returns {BinnedWaveform}
 */
export function sliceWaveformBinsToWindow(waveform, windowStartMs, windowEndMs, bins = DEFAULT_WAVEFORM_BINS, options = {}) {
  const binCount = clampWaveformBins(bins);
  const out = new Float32Array(binCount);
  if (!waveform || !(waveform.bins instanceof Float32Array) || waveform.bins.length === 0) {
    return { bins: out, binCount, peak: 0, hasWaveform: false, isSilent: true, sourceLength: 0 };
  }
  const srcStart = waveform.startMs;
  const srcEnd = waveform.endMs;
  const srcSpan = srcEnd - srcStart;
  const winSpan = windowEndMs - windowStartMs;
  if (!Number.isFinite(srcSpan) || srcSpan <= 0 || !Number.isFinite(winSpan) || winSpan <= 0) {
    return { bins: out, binCount, peak: 0, hasWaveform: false, isSilent: true, sourceLength: 0 };
  }

  const srcLen = waveform.bins.length;
  let maxPeak = 0;
  for (let i = 0; i < binCount; i++) {
    const t0 = windowStartMs + (i * winSpan) / binCount;
    const t1 = windowStartMs + ((i + 1) * winSpan) / binCount;
    const overlapStart = Math.max(t0, srcStart);
    const overlapEnd = Math.min(t1, srcEnd);
    if (overlapEnd <= overlapStart) continue;
    const idx0 = clamp(Math.floor(((overlapStart - srcStart) / srcSpan) * srcLen), 0, srcLen - 1);
    const idx1 = clamp(Math.ceil(((overlapEnd - srcStart) / srcSpan) * srcLen), idx0 + 1, srcLen);
    let peak = 0;
    for (let j = idx0; j < idx1; j++) {
      const value = waveform.bins[j];
      if (Number.isFinite(value) && value > peak) peak = value;
    }
    const clampedPeak = clamp(peak, 0, 1);
    out[i] = clampedPeak;
    if (clampedPeak > maxPeak) maxPeak = clampedPeak;
  }

  if (!(maxPeak > 0) || !Number.isFinite(maxPeak)) {
    out.fill(0);
    return { bins: out, binCount, peak: 0, hasWaveform: false, isSilent: true, sourceLength: srcLen };
  }
  if (options.renormalize === true) {
    for (let i = 0; i < binCount; i++) out[i] = clamp(out[i] / maxPeak, 0, 1);
  }
  return { bins: out, binCount, peak: maxPeak, hasWaveform: true, isSilent: false, sourceLength: srcLen };
}

/**
 * 檢查可選 BeatGrid 欄位是否合法（不在無拍點或損毀設定時拋例外，優雅回退純秒數尺）。
 * @param {import('./types').BeatGrid | null | undefined} grid
 * @returns {grid is import('./types').BeatGrid}
 */
function isUsableBeatGrid(grid) {
  return !!grid
    && typeof grid === 'object'
    && typeof grid.bpm === 'number'
    && Number.isFinite(grid.bpm)
    && grid.bpm >= 20
    && grid.bpm <= 300
    && typeof grid.firstBeatMs === 'number'
    && Number.isSafeInteger(grid.firstBeatMs)
    && grid.firstBeatMs >= 0
    && (grid.countInBeats === 0 || grid.countInBeats === 4 || grid.countInBeats === 8);
}

/**
 * 產生無拍點時使用的等距秒數刻度尺。
 * @param {number} durationMs
 * @param {number} [divisions]
 * @returns {RulerTick[]}
 */
export function buildSecondsRulerTicks(durationMs, divisions = 4) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  const count = Number.isInteger(divisions) && divisions >= 1 ? Math.min(divisions, 12) : 4;
  /** @type {RulerTick[]} */
  const ticks = [];
  for (let i = 0; i <= count; i++) {
    const ratio = i / count;
    const timeMs = durationMs * ratio;
    ticks.push({
      ratio,
      timeMs,
      label: `${Number((timeMs / 1000).toFixed(2))} 秒`,
    });
  }
  return ticks;
}

/**
 * 依老師原片 BeatGrid 與比較速度（0.5×／0.75×／1×）輸出時間軸每拍 1–8 刻度。
 * 時間映射沿用 timeline.js 定義：referenceMs = startMs + rate * (lowerMs + elapsedMs)。
 * @param {{
 *   durationMs: number,
 *   startMs?: number,
 *   lowerMs?: number,
 *   rate?: number,
 *   beatGrid?: import('./types').BeatGrid | null,
 *   accentStyle?: SalsaAccentStyle,
 *   maxTicks?: number,
 * }} input
 * @returns {BeatTick[]}
 */
export function buildBeatTicks(input) {
  const {
    durationMs,
    startMs = 0,
    lowerMs = 0,
    rate = 1,
    beatGrid,
    accentStyle = 'on1',
    maxTicks = MAX_BEAT_TICKS,
  } = input;
  if (!isUsableBeatGrid(beatGrid)) return [];
  if (!Number.isFinite(durationMs) || durationMs <= 0) return [];
  if (!Number.isFinite(startMs) || !Number.isFinite(lowerMs) || !Number.isFinite(rate) || rate <= 0) return [];

  const safeMaxTicks = Number.isInteger(maxTicks) && maxTicks > 0 ? Math.min(maxTicks, MAX_BEAT_TICKS) : MAX_BEAT_TICKS;
  const style = accentStyle === 'on2' || accentStyle === 'standard' ? accentStyle : 'on1';
  const windowStartSourceMs = startMs + rate * lowerMs;
  const beatMs = 60_000 / beatGrid.bpm;
  // 直接跳算可見區間的第一拍索引，避免長片後段每次重繪都從第 0 拍空轉。
  const firstIndex = Math.max(0, Math.ceil(((windowStartSourceMs - beatGrid.firstBeatMs) * beatGrid.bpm) / 60_000 - 1e-9));
  /** @type {BeatTick[]} */
  const ticks = [];

  for (let offset = 0; offset < safeMaxTicks; offset++) {
    const index = firstIndex + offset;
    const sourceMs = beatGrid.firstBeatMs + index * beatMs;
    const timelineMs = (sourceMs - startMs) / rate - lowerMs;
    if (timelineMs > durationMs + 1e-6) break;
    if (timelineMs < -1e-6) continue;
    const clampedMs = clamp(timelineMs, 0, durationMs);
    const meta = salsaBeatMeta((index % 8) + 1, style, 8);
    ticks.push({
      index,
      eight: Math.floor(index / 8) + 1,
      beat: meta.beat,
      label: meta.label,
      sourceMs,
      timeMs: clampedMs,
      ratio: clamp(clampedMs / durationMs, 0, 1),
      isBarStart: meta.beat === 1,
      isHalfBarAccent: meta.beat === 5,
      isBreak: meta.isBreak,
      isAccent: meta.isAccent,
      isRest: meta.isRest,
      role: meta.role,
      ariaLabel: meta.ariaLabel,
    });
  }
  return ticks;
}

/**
 * 整合波形分桶（或視窗切片）、拍點刻度與無拍點秒數尺回退，產出純繪製模型。
 * @param {{
 *   envelope?: Float32Array | ArrayLike<number> | null,
 *   waveformWindow?: WaveformWindow | null,
 *   valueMode?: 'positive' | 'abs',
 *   bins?: number,
 *   recipe?: import('./types').Comparison | null,
 *   durationMs?: number,
 *   startMs?: number,
 *   lowerMs?: number,
 *   rate?: number,
 *   beatGrid?: import('./types').BeatGrid | null,
 *   accentStyle?: SalsaAccentStyle,
 *   maxTicks?: number,
 * }} input
 * @returns {WaveformTimelineModel}
 */
export function buildWaveformTimelineModel(input) {
  let durationMs = typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs > 0
    ? input.durationMs
    : 0;
  let startMs = typeof input.startMs === 'number' && Number.isFinite(input.startMs) ? input.startMs : 0;
  let lowerMs = typeof input.lowerMs === 'number' && Number.isFinite(input.lowerMs) ? input.lowerMs : 0;
  let rate = typeof input.rate === 'number' && Number.isFinite(input.rate) && input.rate > 0 ? input.rate : 1;

  if (input.recipe) {
    try {
      const range = comparison(input.recipe);
      durationMs = range.durationMs;
      startMs = input.recipe.startMs;
      lowerMs = range.lowerMs;
      rate = input.recipe.rate;
    } catch {
      durationMs = 0;
    }
  }

  const binCount = clampWaveformBins(input.bins);
  const windowStartSourceMs = startMs + rate * lowerMs;
  const windowEndSourceMs = windowStartSourceMs + rate * durationMs;
  const binned = input.waveformWindow && durationMs > 0
    ? sliceWaveformBinsToWindow(input.waveformWindow, windowStartSourceMs, windowEndSourceMs, binCount)
    : binWaveformEnvelope(input.envelope, { bins: binCount, valueMode: input.valueMode });

  const isPartialWaveform = !!(
    input.waveformWindow
    && durationMs > 0
    && binned.hasWaveform
    && (input.waveformWindow.startMs > windowStartSourceMs + 100 || input.waveformWindow.endMs < windowEndSourceMs - 100)
  );
  const accentStyle = input.accentStyle === 'on2' || input.accentStyle === 'standard' ? input.accentStyle : 'on1';
  const usableBeatGrid = isUsableBeatGrid(input.beatGrid)
    ? { bpm: input.beatGrid.bpm, firstBeatMs: input.beatGrid.firstBeatMs, countInBeats: input.beatGrid.countInBeats }
    : null;
  const ticks = buildBeatTicks({
    durationMs,
    startMs,
    lowerMs,
    rate,
    beatGrid: usableBeatGrid,
    accentStyle,
    maxTicks: input.maxTicks,
  });
  const rulerTicks = buildSecondsRulerTicks(durationMs, 4);
  return {
    mode: ticks.length > 0 ? 'beats' : 'seconds',
    hasWaveform: durationMs > 0 && binned.hasWaveform,
    isPartialWaveform,
    isSilent: binned.isSilent,
    binCount: binned.binCount,
    bins: binned.bins,
    peak: binned.peak,
    ticks,
    rulerTicks,
    durationMs,
    startMs,
    lowerMs,
    rate,
    beatGrid: usableBeatGrid,
    accentStyle,
  };
}

/**
 * 將點擊的正規化比例（0–1）換算回時間軸毫秒。
 * @param {WaveformTimelineModel} model
 * @param {number} ratio
 * @returns {number}
 */
export function ratioToTimelineMs(model, ratio) {
  if (!model || !Number.isFinite(model.durationMs) || model.durationMs <= 0 || !Number.isFinite(ratio)) return 0;
  return clamp(ratio, 0, 1) * model.durationMs;
}

/**
 * 以二分搜尋找出最接近指定毫秒的拍點刻度；無拍點時回傳 null。
 * @param {WaveformTimelineModel} model
 * @param {number} targetMs
 * @returns {BeatTick | null}
 */
export function findNearestBeatTick(model, targetMs) {
  const ticks = model?.ticks;
  if (!ticks || ticks.length === 0 || !Number.isFinite(targetMs)) return null;
  let lo = 0;
  let hi = ticks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ticks[mid].timeMs < targetMs) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return ticks[0];
  const prev = ticks[lo - 1];
  const curr = ticks[lo];
  // 距離相同時優先回傳較早的拍點，方便舞者提早半拍準備起跳。
  return Math.abs(targetMs - prev.timeMs) <= Math.abs(curr.timeMs - targetMs) ? prev : curr;
}

/**
 * @param {BeatTick[]} ticks
 * @param {number} currentMs
 * @param {-1 | 1} direction
 * @param {(tick: BeatTick) => boolean} [predicate]
 * @returns {BeatTick | null}
 */
function findAdjacentTick(ticks, currentMs, direction, predicate) {
  if (direction > 0) {
    for (let i = 0; i < ticks.length; i++) {
      if (ticks[i].timeMs > currentMs + BEAT_MATCH_EPSILON_MS && (!predicate || predicate(ticks[i]))) {
        return ticks[i];
      }
    }
    return null;
  }
  for (let i = ticks.length - 1; i >= 0; i--) {
    if (ticks[i].timeMs < currentMs - BEAT_MATCH_EPSILON_MS && (!predicate || predicate(ticks[i]))) {
      return ticks[i];
    }
  }
  return null;
}

/**
 * 格式化無障礙讀屏文字（秒數＋八拍組號與 Salsa 重拍／休止拍語意）。
 * @param {WaveformTimelineModel} model
 * @param {number} currentMs
 * @returns {string}
 */
export function formatTimelineAriaValueText(model, currentMs) {
  const safeMs = model.durationMs > 0 ? clamp(Number.isFinite(currentMs) ? currentMs : 0, 0, model.durationMs) : 0;
  const secondsText = `${(safeMs / 1000).toFixed(3)} 秒`;
  if (model.mode !== 'beats' || model.ticks.length === 0) return secondsText;
  /** @type {BeatTick | null} */
  let currentTick = null;
  for (let i = 0; i < model.ticks.length; i++) {
    if (model.ticks[i].timeMs <= safeMs + BEAT_MATCH_EPSILON_MS) currentTick = model.ticks[i];
    else break;
  }
  if (!currentTick) {
    // 比較區間可能從歌曲拍與拍之間開始，須回推原片時間以播報實際進行中的拍號，避免誤報「第一拍之前」。
    const sourceMs = (model.startMs ?? 0) + (model.rate ?? 1) * ((model.lowerMs ?? 0) + safeMs);
    const inProgress = model.beatGrid ? beatPosition(model.beatGrid, sourceMs) : null;
    if (!inProgress) return `${secondsText}，第一拍之前`;
    const meta = salsaBeatMeta(inProgress.beat, model.accentStyle, 8);
    return `${secondsText}，第 ${inProgress.eight} 組八拍 ${meta.ariaLabel}`;
  }
  return `${secondsText}，第 ${currentTick.eight} 組八拍 ${currentTick.ariaLabel}`;
}

/**
 * 處理鍵盤導覽與微調：
 * - ArrowLeft／ArrowRight：有拍點時逐拍跳轉，無拍點時微調 ±0.1 秒
 * - Shift+ArrowLeft／Shift+ArrowRight：精細微調 ±0.01 秒
 * - PageUp／PageDown：前後 8 拍（一組八拍）或 ±10% 片長（最少 1 秒）
 * - [／]：跳至前一個或下一個主重拍（Salsa On1 為 1／5 拍）
 * - Home／End：跳至起點／終點
 * @param {WaveformTimelineModel} model
 * @param {number} currentMs
 * @param {string} key
 * @param {{ shiftKey?: boolean }} [modifiers]
 * @returns {{ nextMs: number, snappedTick: BeatTick | null, stopPropagation: boolean } | null}
 */
export function stepTimelineByKeyboard(model, currentMs, key, modifiers = {}) {
  if (!model || !Number.isFinite(model.durationMs) || model.durationMs <= 0) return null;
  const safeMs = clamp(Number.isFinite(currentMs) ? currentMs : 0, 0, model.durationMs);
  const ticks = model.ticks;
  const hasBeats = model.mode === 'beats' && ticks.length > 0;
  const shiftKey = !!modifiers.shiftKey;

  if (key === 'Home') return { nextMs: 0, snappedTick: hasBeats && ticks[0].timeMs <= BEAT_MATCH_EPSILON_MS ? ticks[0] : null, stopPropagation: true };
  if (key === 'End') {
    const last = hasBeats ? ticks[ticks.length - 1] : null;
    return { nextMs: model.durationMs, snappedTick: last && Math.abs(last.timeMs - model.durationMs) <= BEAT_MATCH_EPSILON_MS ? last : null, stopPropagation: true };
  }

  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const direction = key === 'ArrowRight' ? 1 : -1;
    if (shiftKey) {
      return {
        nextMs: clamp(safeMs + direction * KEYBOARD_FINE_STEP_MS, 0, model.durationMs),
        snappedTick: null,
        stopPropagation: true,
      };
    }
    if (hasBeats) {
      const target = findAdjacentTick(ticks, safeMs, direction);
      if (target) return { nextMs: target.timeMs, snappedTick: target, stopPropagation: true };
      return { nextMs: direction > 0 ? model.durationMs : 0, snappedTick: null, stopPropagation: true };
    }
    return {
      nextMs: clamp(safeMs + direction * KEYBOARD_FALLBACK_STEP_MS, 0, model.durationMs),
      snappedTick: null,
      stopPropagation: true,
    };
  }

  if (key === 'PageUp' || key === 'PageDown') {
    const direction = key === 'PageDown' ? 1 : -1;
    if (hasBeats) {
      // 以最近所在拍為基準移動 8 拍，讓舞者能一鍵跳過或重看一整組八拍。
      const nearest = findNearestBeatTick(model, safeMs);
      if (nearest) {
        const nearestPos = ticks.indexOf(nearest);
        const targetPos = clamp(nearestPos + direction * 8, 0, ticks.length - 1);
        const target = ticks[targetPos];
        // 僅允許朝要求方向移動，避免播放頭位於首拍前或尾拍後時反而反向跳轉或於端點震盪。
        if (target && direction * (target.timeMs - safeMs) > BEAT_MATCH_EPSILON_MS) {
          return { nextMs: target.timeMs, snappedTick: target, stopPropagation: true };
        }
      }
      return { nextMs: direction > 0 ? model.durationMs : 0, snappedTick: null, stopPropagation: true };
    }
    const strideMs = Math.max(1000, model.durationMs * 0.1);
    return { nextMs: clamp(safeMs + direction * strideMs, 0, model.durationMs), snappedTick: null, stopPropagation: true };
  }

  if (key === '[' || key === ']') {
    const direction = key === ']' ? 1 : -1;
    if (!hasBeats) return null;
    // On1 主重拍為 1／5 拍，On2 為 2／6 拍，standard 為 1 拍；依 accentStyle 精準跳轉避免 On2 誤停在第 5 拍。
    const isMainAccent = (/** @type {BeatTick} */ tick) =>
      model.accentStyle === 'on1' ? (tick.isBarStart || tick.isHalfBarAccent) : tick.isAccent;
    const target = findAdjacentTick(ticks, safeMs, direction, isMainAccent);
    if (target) return { nextMs: target.timeMs, snappedTick: target, stopPropagation: true };
    return { nextMs: direction > 0 ? model.durationMs : 0, snappedTick: null, stopPropagation: true };
  }

  return null;
}

/**
 * 偵測系統減少動態偏好；無瀏覽器環境時回傳 false。
 * @param {{ matchMedia?: (query: string) => { matches: boolean } } | undefined} [win]
 * @returns {boolean}
 */
export function prefersReducedMotion(win = typeof window !== 'undefined' ? window : undefined) {
  try {
    return !!win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * 單次繪製節奏波形與 8 拍刻度畫布（不啟動背景永久 requestAnimationFrame）。
 * 僅在視窗尺寸、BeatGrid、波形包絡或播放頭變動時由呼叫端觸發重繪。
 * @param {HTMLCanvasElement | { width: number, height: number, getContext: (id: '2d') => CanvasRenderingContext2D | null, clientWidth?: number, clientHeight?: number }} canvas
 * @param {WaveformTimelineModel} model
 * @param {{ currentMs?: number, cssWidth?: number, cssHeight?: number, dpr?: number }} [options]
 * @returns {boolean}
 */
export function renderWaveformTimeline(canvas, model, options = {}) {
  const ctx = canvas?.getContext?.('2d');
  if (!ctx || !model) return false;
  const cssWidth = Math.max(0, Number.isFinite(options.cssWidth) ? Number(options.cssWidth) : (canvas.clientWidth || canvas.width || 0));
  const cssHeight = Math.max(0, Number.isFinite(options.cssHeight) ? Number(options.cssHeight) : (canvas.clientHeight || canvas.height || 88));
  if (cssWidth <= 0 || cssHeight <= 0) return false;

  const rawDpr = typeof options.dpr === 'number' && Number.isFinite(options.dpr)
    ? options.dpr
    : (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1);
  // 將繪圖倍率上限鎖在 2×，避免高解析手機分配過大 canvas 緩衝。
  const dpr = clamp(rawDpr, 1, 2);
  const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
  const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

  ctx.save();
  if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  ctx.fillStyle = WAVEFORM_PALETTE.background;
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  const labelBandH = 20;
  const plotTop = labelBandH + 4;
  const plotBottom = cssHeight - 6;
  const plotHeight = Math.max(12, plotBottom - plotTop);
  const midY = plotTop + plotHeight / 2;

  const safeMs = model.durationMs > 0 ? clamp(Number.isFinite(options.currentMs) ? Number(options.currentMs) : 0, 0, model.durationMs) : 0;
  const playheadRatio = model.durationMs > 0 ? safeMs / model.durationMs : 0;
  const playheadX = playheadRatio * cssWidth;

  // 水平基準線維持無音軌／靜音時的視覺參考。
  ctx.strokeStyle = WAVEFORM_PALETTE.baseline;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(cssWidth, midY);
  ctx.stroke();

  if (model.hasWaveform && model.bins.length > 0) {
    const count = model.bins.length;
    const step = cssWidth / count;
    const barWidth = Math.max(1, step * 0.72);
    const maxAmp = Math.max(4, plotHeight * 0.44);
    for (let i = 0; i < count; i++) {
      const amp = clamp(model.bins[i], 0, 1);
      if (amp <= 0) continue;
      const x = i * step + (step - barWidth) / 2;
      const halfH = Math.max(amp > 0.02 ? 1 : 0.5, amp * maxAmp);
      ctx.fillStyle = x + barWidth / 2 <= playheadX ? WAVEFORM_PALETTE.barPlayed : WAVEFORM_PALETTE.barUnplayed;
      ctx.fillRect(x, midY - halfH, barWidth, halfH * 2);
    }
  }

  ctx.font = '600 11px system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'top';

  if (model.mode === 'beats' && model.ticks.length > 0) {
    // 依優先權（1 拍 → 5 拍 → 其他拍）避開文字重疊，確保 300 BPM 長片刻度依然清晰。
    /** @type {{ left: number, right: number }[]} */
    const placedLabels = [];
    const canPlace = (/** @type {number} */ x, /** @type {string} */ text, /** @type {'left' | 'center' | 'right'} */ align) => {
      const measured = typeof ctx.measureText === 'function' ? ctx.measureText(text).width : text.length * 7;
      const w = Math.max(measured, 10) + 4;
      const left = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
      const right = left + w;
      if (left < 0 || right > cssWidth) return false;
      for (let i = 0; i < placedLabels.length; i++) {
        if (!(right + 3 < placedLabels[i].left || left - 3 > placedLabels[i].right)) return false;
      }
      placedLabels.push({ left, right });
      return true;
    };

    const isOn2 = model.accentStyle === 'on2';
    // 先繪製所有拍點垂直刻度線：On1 強調第 1／5 拍，On2 強調第 2／6 拍，4／8 休止拍統一虛線。
    for (let i = 0; i < model.ticks.length; i++) {
      const tick = model.ticks[i];
      const x = tick.ratio * cssWidth;
      ctx.save();
      if (isOn2 && tick.isBreak) {
        const isFirstBreak = tick.beat === 2;
        ctx.strokeStyle = isFirstBreak ? WAVEFORM_PALETTE.beatOne : WAVEFORM_PALETTE.beatFive;
        ctx.lineWidth = isFirstBreak ? 2 : 1.75;
        ctx.beginPath();
        ctx.moveTo(x, isFirstBreak ? plotTop - 2 : plotTop + 2);
        ctx.lineTo(x, isFirstBreak ? plotBottom : plotTop + plotHeight * 0.8);
        ctx.stroke();
        if (isFirstBreak) {
          ctx.fillStyle = WAVEFORM_PALETTE.beatOne;
          ctx.fillRect(clamp(x - 3, 0, Math.max(0, cssWidth - 6)), plotTop - 4, 6, 4);
        }
      } else if (isOn2 && tick.isBarStart) {
        ctx.strokeStyle = WAVEFORM_PALETTE.beatRest;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(x, plotTop + 2);
        ctx.lineTo(x, plotTop + plotHeight * 0.56);
        ctx.stroke();
      } else if (!isOn2 && tick.isBarStart) {
        ctx.strokeStyle = WAVEFORM_PALETTE.beatOne;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, plotTop - 2);
        ctx.lineTo(x, plotBottom);
        ctx.stroke();
        // 頂端小方塊標示八拍起點，非彩色辨識也能一眼區分第 1 拍與第 5 拍；邊界內縮避免 x=0 裁半格。
        ctx.fillStyle = WAVEFORM_PALETTE.beatOne;
        ctx.fillRect(clamp(x - 3, 0, Math.max(0, cssWidth - 6)), plotTop - 4, 6, 4);
      } else if (!isOn2 && tick.isHalfBarAccent) {
        ctx.strokeStyle = WAVEFORM_PALETTE.beatFive;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(x, plotTop + 2);
        ctx.lineTo(x, plotTop + plotHeight * 0.8);
        ctx.stroke();
      } else if (tick.isBreak || tick.isAccent) {
        ctx.strokeStyle = WAVEFORM_PALETTE.beatAccent;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x, plotTop + 3);
        ctx.lineTo(x, plotTop + plotHeight * 0.72);
        ctx.stroke();
      } else if (tick.isRest) {
        ctx.strokeStyle = WAVEFORM_PALETTE.beatRest;
        ctx.lineWidth = 1;
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x, plotTop + plotHeight * 0.14);
        ctx.lineTo(x, plotTop + plotHeight * 0.42);
        ctx.stroke();
      } else {
        ctx.strokeStyle = WAVEFORM_PALETTE.beatStep;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, plotTop + plotHeight * 0.1);
        ctx.lineTo(x, plotTop + plotHeight * 0.46);
        ctx.stroke();
      }
      ctx.restore();
    }

    const tiers = isOn2
      ? [
        (/** @type {BeatTick} */ tick) => tick.isBreak && tick.beat === 2,
        (/** @type {BeatTick} */ tick) => tick.isBreak && tick.beat === 6,
        (/** @type {BeatTick} */ tick) => !tick.isBreak,
      ]
      : [
        (/** @type {BeatTick} */ tick) => tick.isBarStart,
        (/** @type {BeatTick} */ tick) => tick.isHalfBarAccent,
        (/** @type {BeatTick} */ tick) => !tick.isBarStart && !tick.isHalfBarAccent,
      ];
    for (let t = 0; t < tiers.length; t++) {
      const matcher = tiers[t];
      for (let i = 0; i < model.ticks.length; i++) {
        const tick = model.ticks[i];
        if (!matcher(tick)) continue;
        const x = tick.ratio * cssWidth;
        const primaryPhraseMark = isOn2 ? (tick.isBreak && tick.beat === 2) : tick.isBarStart;
        const secondaryBreakMark = isOn2 ? (tick.isBreak && tick.beat === 6) : tick.isHalfBarAccent;
        const text = primaryPhraseMark ? `8×${tick.eight}·${tick.beat}` : tick.label;
        const align = x < 24 ? 'left' : x > cssWidth - 24 ? 'right' : 'center';
        const fallbackText = primaryPhraseMark ? String(tick.beat) : text;
        const label = canPlace(x, text, align) ? text : (primaryPhraseMark && canPlace(x, fallbackText, align) ? fallbackText : null);
        if (!label) continue;
        ctx.textAlign = align;
        ctx.fillStyle = primaryPhraseMark
          ? WAVEFORM_PALETTE.labelPrimary
          : secondaryBreakMark
            ? WAVEFORM_PALETTE.labelAccentFive
            : WAVEFORM_PALETTE.labelSecondary;
        ctx.fillText(label, x, 4);
      }
    }
  } else if (model.rulerTicks.length > 0) {
    // 無 BeatGrid 時優雅降級為純秒數刻度尺。
    for (let i = 0; i < model.rulerTicks.length; i++) {
      const tick = model.rulerTicks[i];
      const x = tick.ratio * cssWidth;
      ctx.strokeStyle = WAVEFORM_PALETTE.beatStep;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, plotTop + 2);
      ctx.lineTo(x, plotTop + plotHeight * 0.45);
      ctx.stroke();

      ctx.fillStyle = WAVEFORM_PALETTE.labelSecondary;
      ctx.textAlign = i === 0 ? 'left' : i === model.rulerTicks.length - 1 ? 'right' : 'center';
      ctx.fillText(tick.label, i === 0 ? 4 : i === model.rulerTicks.length - 1 ? cssWidth - 4 : x, 4);
    }
  }

  // 播放頭使用高對比米白細線與頂部三角形，無動態動畫干擾。
  if (model.durationMs > 0) {
    const px = clamp(playheadX, 1, Math.max(1, cssWidth - 1));
    ctx.strokeStyle = WAVEFORM_PALETTE.playhead;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, labelBandH);
    ctx.lineTo(px, cssHeight);
    ctx.stroke();

    ctx.fillStyle = WAVEFORM_PALETTE.playhead;
    ctx.beginPath();
    ctx.moveTo(px - 5, labelBandH - 1);
    ctx.lineTo(px + 5, labelBandH - 1);
    ctx.lineTo(px, labelBandH + 6);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
  return true;
}

/**
 * 建立主畫面節奏波形與八拍刻度控制器；無背景 rAF，僅於資料、尺寸或播放頭變動時重繪。
 * @param {{
 *   canvas: Pick<HTMLCanvasElement, 'width' | 'height' | 'clientWidth' | 'clientHeight' | 'tabIndex' | 'getContext' | 'getBoundingClientRect' | 'setAttribute' | 'getAttribute' | 'addEventListener' | 'removeEventListener' | 'setPointerCapture' | 'releasePointerCapture' | 'focus'>,
 *   statusEl: { textContent: string | null },
 *   onSeek: (nextMs: number, options: { commit: boolean, snappedTick: BeatTick | null, cancelled?: boolean }) => boolean | void,
 *   accentStyle?: SalsaAccentStyle,
 * }} options
 */
export function createWaveformTimelineUI(options) {
  const { canvas, statusEl, onSeek } = options;
  const accentStyle = options.accentStyle === 'on2' || options.accentStyle === 'standard' ? options.accentStyle : 'on1';
  /** @type {WaveformWindow | null} */
  let waveformWindow = null;
  /** @type {{ recipe?: import('./types').Comparison | null, beatGrid?: import('./types').BeatGrid | null }} */
  let lastSyncParams = { recipe: null, beatGrid: null };
  /** @type {WaveformTimelineModel} */
  let model = buildWaveformTimelineModel({ durationMs: 0, accentStyle });
  let currentMs = 0;
  let disabled = true;
  let disposed = false;
  let dragging = false;
  /** @type {number | null} */
  let activePointerId = null;
  let dragStartMs = 0;
  let lastDrawWidth = -1;
  let lastPlayheadPx = -1;
  /** @type {string} */
  let lastStatusText = '';
  /** @type {ResizeObserver | null} */
  let observer = null;

  const setStatusText = (/** @type {string} */ text) => {
    if (text === lastStatusText) return;
    lastStatusText = text;
    statusEl.textContent = text;
  };

  const syncAria = () => {
    const canInteract = !disabled && model.durationMs > 0;
    canvas.setAttribute('aria-disabled', String(!canInteract));
    canvas.tabIndex = canInteract ? 0 : -1;
    canvas.setAttribute('aria-valuemax', (model.durationMs / 1000).toFixed(3));
    canvas.setAttribute('aria-valuenow', (clamp(currentMs, 0, model.durationMs || 0) / 1000).toFixed(3));
    canvas.setAttribute('aria-valuetext', formatTimelineAriaValueText(model, currentMs));

    let text;
    if (model.durationMs <= 0) {
      text = '載入老師與練習影片後顯示刻度尺；執行音軌自動對齊後會補上本機波形。';
    } else if (model.hasWaveform && model.isPartialWaveform && model.mode === 'beats') {
      text = '已顯示部分區間本機波形（最長 60 秒練習視窗）與八拍刻度（尾段留白非靜音）；方向鍵跳拍、Shift+方向鍵微調 0.01 秒、[／] 跳主重拍。';
    } else if (model.hasWaveform && model.isPartialWaveform) {
      text = '已顯示部分區間本機波形（最長 60 秒練習視窗）與秒數尺（尾段留白非靜音）；方向鍵微調 0.1 秒、Shift+方向鍵微調 0.01 秒。';
    } else if (model.hasWaveform && model.mode === 'beats') {
      text = '已顯示本機波形與 Salsa 八拍刻度（1／5 拍主重拍）；拖曳或按方向鍵跳拍、Shift+方向鍵微調 0.01 秒、[／] 跳主重拍。';
    } else if (model.hasWaveform) {
      text = '已顯示本機波形與秒數尺（未設拍點）；拖曳或按方向鍵微調 0.1 秒、Shift+方向鍵微調 0.01 秒。';
    } else if (model.mode === 'beats') {
      text = '尚未抽取波形或原片無音軌，已顯示純 8 拍刻度尺（1／5 拍主重拍）；按方向鍵逐拍跳轉、[／] 跳主重拍。';
    } else {
      text = '尚未抽取波形且未設拍點，已顯示純秒數刻度尺；執行音軌自動對齊後會補上本機波形，或先手動設拍點。';
    }
    setStatusText(text);
  };

  const draw = (force = false) => {
    if (disposed) return;
    const width = Math.round(canvas.clientWidth || 0);
    const height = Math.round(canvas.clientHeight || 88);
    if (width <= 0 || height <= 0) return;
    const playheadPx = model.durationMs > 0 ? Math.round((clamp(currentMs, 0, model.durationMs) / model.durationMs) * width) : -1;
    if (!force && width === lastDrawWidth && playheadPx === lastPlayheadPx) return;
    lastDrawWidth = width;
    lastPlayheadPx = playheadPx;
    renderWaveformTimeline(canvas, model, { currentMs, cssWidth: width, cssHeight: height });
  };

  const clearWaveformBuffer = () => {
    if (waveformWindow) {
      try { waveformWindow.bins.fill(0); } catch { /* 已 detached 時忽略。 */ }
      waveformWindow = null;
    }
    if (model.bins.length > 0) model.bins.fill(0);
    model = { ...model, hasWaveform: false, isPartialWaveform: false, isSilent: true, peak: 0 };
  };

  /** @param {PointerEvent} event */
  const pointerRatio = event => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return 0;
    return clamp((event.clientX - rect.left) / rect.width, 0, 1);
  };

  /** @param {PointerEvent} event @param {boolean} commit @returns {boolean} */
  const handlePointerSeek = (event, commit) => {
    if (disabled || model.durationMs <= 0) return false;
    const rawMs = ratioToTimelineMs(model, pointerRatio(event));
    // 按住 Alt 點擊或放開時吸附到最近拍點，一般拖曳則保持連續精細定位。
    const snapped = event.altKey && model.mode === 'beats' ? findNearestBeatTick(model, rawMs) : null;
    const nextMs = snapped ? snapped.timeMs : rawMs;
    // 先問宿主是否接受定位，避免儲存未確認或操作鎖拒收時出現畫布與影片不同步。
    if (onSeek(nextMs, { commit, snappedTick: snapped }) === false) return false;
    currentMs = nextMs;
    syncAria();
    draw(false);
    return true;
  };

  const cancelActiveDrag = () => {
    const prevMs = currentMs;
    const startMs = dragStartMs;
    const pointerId = activePointerId;
    // 先解除拖曳與指標狀態再釋放 capture，避免同步觸發的 lostpointercapture 重入。
    dragging = false;
    activePointerId = null;
    if (pointerId !== null) {
      try { canvas.releasePointerCapture(pointerId); } catch { /* 忽略已釋放狀態。 */ }
    }
    if (Math.abs(startMs - prevMs) >= 0.5) {
      // 若宿主拒收還原，保留畫布 currentMs 避免與宿主狀態脫鉤。
      if (onSeek(startMs, { commit: false, snappedTick: null, cancelled: true }) === false) return;
      currentMs = startMs;
      syncAria();
      draw(false);
    }
  };

  /** @param {PointerEvent} event */
  const onPointerDown = event => {
    if (disabled || model.durationMs <= 0 || event.button !== 0 || event.isPrimary === false || dragging) return;
    dragging = true;
    activePointerId = event.pointerId;
    dragStartMs = currentMs;
    try { canvas.setPointerCapture(event.pointerId); } catch { /* 測試或合成事件可能不支援 capture。 */ }
    canvas.focus({ preventScroll: true });
    if (!handlePointerSeek(event, false)) {
      // 宿主拒收起點預覽時立即解除拖曳與指標捕捉，避免卡在 capturing 狀態。
      if (activePointerId === event.pointerId) {
        dragging = false;
        activePointerId = null;
        try { canvas.releasePointerCapture(event.pointerId); } catch { /* 忽略已釋放狀態。 */ }
      }
    }
  };

  /** @param {PointerEvent} event */
  const onPointerMove = event => {
    if (!dragging || event.pointerId !== activePointerId) return;
    handlePointerSeek(event, false);
  };

  /** @param {PointerEvent} event */
  const onPointerUp = event => {
    if (!dragging || event.pointerId !== activePointerId) return;
    // 必須在 releasePointerCapture 之前解除 dragging，避免同步觸發的 lostpointercapture 誤還原已提交拖曳。
    dragging = false;
    activePointerId = null;
    try { canvas.releasePointerCapture(event.pointerId); } catch { /* 忽略已釋放狀態。 */ }
    handlePointerSeek(event, true);
  };

  /** @param {PointerEvent} event */
  const onPointerCancel = event => {
    if (!dragging || event.pointerId !== activePointerId) return;
    cancelActiveDrag();
  };

  /** @param {PointerEvent} event */
  const onLostPointerCapture = event => {
    if (!dragging || event.pointerId !== activePointerId) return;
    cancelActiveDrag();
  };

  /** @param {KeyboardEvent} event */
  const onKeyDown = event => {
    if (
      model.durationMs <= 0
      || event.defaultPrevented
      || event.isComposing
      || event.keyCode === 229
      || event.ctrlKey
      || event.metaKey
      || event.altKey
    ) return;
    const step = stepTimelineByKeyboard(model, currentMs, event.key, { shiftKey: event.shiftKey });
    if (!step) return;
    event.preventDefault();
    if (step.stopPropagation) event.stopPropagation();
    // 停用期間（如 seek 進行中）仍須攔截導覽鍵，避免 PageDown 捲頁或 Shift+方向鍵外洩至 window。
    if (disabled) return;
    if (onSeek(step.nextMs, { commit: true, snappedTick: step.snappedTick }) === false) return;
    currentMs = step.nextMs;
    syncAria();
    draw(false);
  };

  const onResize = () => draw(true);
  if (typeof ResizeObserver === 'function' && typeof Element === 'function' && canvas instanceof Element) {
    observer = new ResizeObserver(onResize);
    observer.observe(canvas);
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', onResize);
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  canvas.addEventListener('lostpointercapture', onLostPointerCapture);
  canvas.addEventListener('keydown', onKeyDown);

  syncAria();

  const rebuildModel = () => {
    model = buildWaveformTimelineModel({
      recipe: lastSyncParams.recipe ?? null,
      beatGrid: lastSyncParams.beatGrid ?? null,
      waveformWindow,
      bins: DEFAULT_WAVEFORM_BINS,
      accentStyle,
    });
    currentMs = model.durationMs > 0 ? clamp(currentMs, 0, model.durationMs) : 0;
  };

  return {
    /**
     * 更新比較區間、拍點與停用狀態並重繪。
     * @param {{
     *   recipe?: import('./types').Comparison | null,
     *   beatGrid?: import('./types').BeatGrid | null,
     *   disabled: boolean,
     *   currentMs?: number,
     * }} next
     */
    sync(next) {
      if (disposed) return;
      disabled = !!next.disabled;
      if (disabled && dragging) cancelActiveDrag();
      lastSyncParams = { recipe: next.recipe ?? null, beatGrid: next.beatGrid ?? null };
      if (typeof next.currentMs === 'number' && Number.isFinite(next.currentMs)) currentMs = next.currentMs;
      rebuildModel();
      syncAria();
      draw(true);
    },
    /** @param {number} elapsedMs */
    setPlayhead(elapsedMs) {
      if (disposed || !Number.isFinite(elapsedMs)) return;
      const clamped = model.durationMs > 0 ? clamp(elapsedMs, 0, model.durationMs) : 0;
      if (Math.abs(clamped - currentMs) < 0.5) return;
      currentMs = clamped;
      canvas.setAttribute('aria-valuenow', (currentMs / 1000).toFixed(3));
      canvas.setAttribute('aria-valuetext', formatTimelineAriaValueText(model, currentMs));
      draw(false);
    },
    /** @param {boolean} nextDisabled */
    setDisabled(nextDisabled) {
      if (disposed) return;
      disabled = !!nextDisabled;
      if (disabled && dragging) cancelActiveDrag();
      syncAria();
    },
    /** @param {WaveformWindow | null} nextWindow */
    setWaveform(nextWindow) {
      if (disposed) return;
      if (
        !nextWindow
        || !(nextWindow.bins instanceof Float32Array)
        || nextWindow.bins.length === 0
        || !Number.isFinite(nextWindow.startMs)
        || !Number.isFinite(nextWindow.endMs)
        || nextWindow.endMs <= nextWindow.startMs
      ) {
        clearWaveformBuffer();
      } else {
        // 轉存入固定 240–480 bins 緩衝，避免呼叫端傳入異常長度陣列。
        const binned = binWaveformEnvelope(nextWindow.bins, { bins: DEFAULT_WAVEFORM_BINS, valueMode: 'abs' });
        waveformWindow = binned.hasWaveform
          ? { bins: binned.bins, startMs: nextWindow.startMs, endMs: nextWindow.endMs }
          : null;
      }
      rebuildModel();
      syncAria();
      draw(true);
    },
    clearWaveform() {
      if (disposed) return;
      clearWaveformBuffer();
      syncAria();
      draw(true);
    },
    /** 離頁時解除所有觀察器與事件並歸零緩衝。 */
    dispose() {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      observer = null;
      if (typeof window !== 'undefined') window.removeEventListener('resize', onResize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      canvas.removeEventListener('lostpointercapture', onLostPointerCapture);
      canvas.removeEventListener('keydown', onKeyDown);
      canvas.setAttribute('aria-disabled', 'true');
      canvas.tabIndex = -1;
      clearWaveformBuffer();
      const ctx = canvas.getContext?.('2d');
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    getModel: () => model,
    /** 供測試確認是否尊重系統減少動態偏好。 */
    reducedMotion: () => prefersReducedMotion(),
  };
}
