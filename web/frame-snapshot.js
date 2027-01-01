/* 檔案用途：提供逐格微調（±1 frame）計算、快捷鍵守門與高解析 PNG 定格對照圖合成下載。所在層：純媒體輔助與畫面輸出。主要關聯：comparison-renderer.js、main.js。 */
import { drawAdjustedSide, drawOverlay, drawSideBySide } from './comparison-renderer.js';

export const DEFAULT_FRAME_RATE = 30;
export const SNAPSHOT_WIDTH = 1280;
export const SNAPSHOT_HEIGHT = 720;

const BOUNDARY_EPSILON = 1e-9;
const MS_SNAP_EPSILON = 1e-6;
const EDITABLE_NON_BUTTON_INPUT_TYPES = new Set(['range', 'button', 'submit', 'reset', 'checkbox', 'radio']);

/** @param {number} [fps] */
export function frameStepSeconds(fps = DEFAULT_FRAME_RATE) {
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('影格率必須是大於 0 的有限數值。');
  return 1 / fps;
}

/**
 * 計算前後逐格後的秒數並嚴格夾在合法範圍內。
 * @param {number} currentSeconds
 * @param {number} direction
 * @param {number} maxSeconds
 * @param {number} [fps]
 */
export function stepFrameTime(currentSeconds, direction, maxSeconds, fps = DEFAULT_FRAME_RATE) {
  const step = frameStepSeconds(fps);
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0) return 0;
  const current = Number.isFinite(currentSeconds) ? Math.max(0, Math.min(maxSeconds, currentSeconds)) : 0;
  const deltaFrames = Number.isFinite(direction) ? direction : 0;
  const raw = current + deltaFrames * step;
  if (raw <= BOUNDARY_EPSILON) return 0;
  if (maxSeconds - raw <= BOUNDARY_EPSILON) return maxSeconds;
  // 僅在接近整毫秒（1µs 內）時收斂浮點殘差，並保留雙精度讓連按多次 ±1 格不累積漂移。
  const nearestMs = Math.round(raw * 1000) / 1000;
  const snapped = Math.abs(raw - nearestMs) <= MS_SNAP_EPSILON ? nearestMs : raw;
  return Math.max(0, Math.min(maxSeconds, snapped));
}

/**
 * 計算前後逐格後的毫秒數（保留亞毫秒精度，避免 33ms 整數捨入造成累積漂移）。
 * @param {number} currentMs
 * @param {number} direction
 * @param {number} maxMs
 * @param {number} [fps]
 */
export function stepFrameMs(currentMs, direction, maxMs, fps = DEFAULT_FRAME_RATE) {
  if (!Number.isFinite(maxMs) || maxMs <= 0) return 0;
  const rawMs = stepFrameTime(currentMs / 1000, direction, maxMs / 1000, fps) * 1000;
  const nearestMs = Math.round(rawMs);
  const snapped = Math.abs(rawMs - nearestMs) <= MS_SNAP_EPSILON * 1000 ? nearestMs : rawMs;
  return Math.max(0, Math.min(maxMs, snapped));
}

/** @param {number} seconds @param {number} [fps] */
export function frameIndexFromSeconds(seconds, fps = DEFAULT_FRAME_RATE) {
  frameStepSeconds(fps);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.round(seconds * fps);
}

/** @param {number[] | undefined} values */
export function hasAdjustedSideOffset(values) {
  if (!Array.isArray(values) || values.length !== 6) return false;
  for (const offset of [0, 3]) {
    if (values[offset] !== 1 || values[offset + 1] !== 0 || values[offset + 2] !== 0) return true;
  }
  return false;
}

/** @param {number} ms */
export function formatTimecode(ms) {
  const safe = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  const minutes = Math.floor(safe / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

/**
 * 產生不跟著媒體鏡像的定格圖時間標籤文字。
 * @param {{ mode: 'side-by-side' | 'overlay', elapsedMs: number, referenceMs: number, selfMs: number, rate?: number, opacity?: number, adjusted?: boolean }} info
 */
export function formatSnapshotLabel(info) {
  const modeLabel = info.mode === 'overlay'
    ? `疊影 ${Math.round((info.opacity ?? 0.5) * 100)}%`
    : info.adjusted ? '可調並排' : '並排';
  const ratePart = info.rate && info.rate !== 1 ? ` · ${info.rate}×` : '';
  return `${modeLabel} · 共同 ${formatTimecode(info.elapsedMs)} · 示範 ${formatTimecode(info.referenceMs)} · 我 ${formatTimecode(info.selfMs)}${ratePart}`;
}

/**
 * 僅使用模式與時間戳組成檔名，避免意外帶入使用者的原始私人檔名。
 * @param {{ mode: 'side-by-side' | 'overlay', elapsedMs: number, adjusted?: boolean }} info
 */
export function snapshotFilename(info) {
  const kind = info.mode === 'overlay' ? 'overlay' : info.adjusted ? 'side-adjusted' : 'side';
  const stamp = String(Math.max(0, Math.round(Number.isFinite(info.elapsedMs) ? info.elapsedMs : 0))).padStart(7, '0');
  return `dance-stamp-${kind}-${stamp}ms.png`;
}

/**
 * 判斷鍵盤事件是否應觸發逐格微調；輸入框、對話框、原生影片播放器與非時間軸滑桿一律避讓。
 * @param {{ key: string, keyCode?: number, shiftKey?: boolean, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, defaultPrevented?: boolean, isComposing?: boolean }} event
 * @param {{ dialogOpen: boolean, comparisonEnabled: boolean, referenceEnabled: boolean, selfEnabled: boolean, targetTag?: string, targetType?: string, targetEditable?: boolean, targetId?: string }} options
 * @returns {{ scope: 'comparison' | 'reference' | 'self', direction: -1 | 1 } | null}
 */
export function resolveFrameShortcut(event, options) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (options.dialogOpen) return null;
  const tag = (options.targetTag || '').toUpperCase();
  const type = (options.targetType || '').toLowerCase();
  if (options.targetEditable || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'VIDEO') return null;
  if (tag === 'INPUT' && !EDITABLE_NON_BUTTON_INPUT_TYPES.has(type)) return null;
  /** @type {-1 | 1 | null} */
  let direction = null;
  if (event.key === ',' && !event.shiftKey) direction = -1;
  else if (event.key === '.' && !event.shiftKey) direction = 1;
  else if (event.key === 'ArrowLeft' && event.shiftKey) direction = -1;
  else if (event.key === 'ArrowRight' && event.shiftKey) direction = 1;
  if (direction === null) return null;
  if (options.targetId === 'reference-seek') return options.referenceEnabled ? { scope: 'reference', direction } : null;
  if (options.targetId === 'self-seek') return options.selfEnabled ? { scope: 'self', direction } : null;
  // 其他滑桿（如疊影縮放與位置）維持原生鍵盤行為，不搶走方向鍵微調。
  if (tag === 'INPUT' && type === 'range' && options.targetId !== 'scrub') return null;
  return options.comparisonEnabled ? { scope: 'comparison', direction } : null;
}

/**
 * 在比較圖外層繪製高對比時間點膠囊標籤，並排置於頂部黑帶右側以免遮住舞者與既有標籤。
 * @param {CanvasRenderingContext2D} context
 * @param {number} width
 * @param {string} label
 * @param {'side-by-side' | 'overlay'} mode
 */
export function drawSnapshotLabel(context, width, label, mode) {
  context.save();
  try {
    const fontSize = mode === 'side-by-side' ? 15 : 17;
    const padX = 12;
    const boxHeight = mode === 'side-by-side' ? 30 : 34;
    // 並排需避開右半邊 x=662 的「我」字，疊影則留出左右邊距置中。
    const maxWidth = mode === 'side-by-side' ? Math.max(120, width - 728) : Math.max(120, width - 32);
    context.font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const measured = typeof context.measureText === 'function' ? context.measureText(label).width : label.length * fontSize * 0.6;
    const boxWidth = Math.min(maxWidth, Math.ceil(measured) + padX * 2);
    const x = mode === 'side-by-side' ? width - 16 - boxWidth : Math.round((width - boxWidth) / 2);
    const y = mode === 'side-by-side' ? 9 : 12;
    context.fillStyle = 'rgba(8, 12, 14, 0.84)';
    if (typeof context.roundRect === 'function') {
      context.beginPath();
      context.roundRect(x, y, boxWidth, boxHeight, 8);
      context.fill();
      context.strokeStyle = 'rgba(185, 242, 200, 0.45)';
      context.lineWidth = 1;
      context.stroke();
    } else {
      context.fillRect(x, y, boxWidth, boxHeight);
    }
    context.fillStyle = '#e8f2ed';
    context.textBaseline = 'middle';
    context.textAlign = 'left';
    context.fillText(label, x + padX, y + boxHeight / 2, boxWidth - padX * 2);
  } finally {
    context.restore();
  }
}

/**
 * @typedef {Pick<CanvasRenderingContext2D, 'globalAlpha' | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'font' | 'textBaseline' | 'textAlign' | 'save' | 'restore' | 'translate' | 'scale' | 'fillRect' | 'fillText' | 'drawImage' | 'beginPath' | 'rect' | 'clip' | 'stroke' | 'fill'> & { measureText?: (text: string) => { width: number }, roundRect?: CanvasRenderingContext2D['roundRect'] }} SnapshotCanvasContext
 * @typedef {{ width: number, height: number, getContext: (kind: '2d', opts?: CanvasRenderingContext2DSettings) => SnapshotCanvasContext | null, toBlob: HTMLCanvasElement['toBlob'] }} SnapshotCanvas
 */

/** @param {SnapshotCanvas} canvas */
function getOpaque2dContext(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('無法建立定格對照圖繪圖環境。');
  return /** @type {CanvasRenderingContext2D} */ (ctx);
}

/**
 * 複用 comparison-renderer.js 合成高解析定格對照圖，不碰觸畫面上任何既有 canvas。
 * @param {{
 *   sources: import('./comparison-renderer').Sources,
 *   value: import('./types').Comparison,
 *   mode: 'side-by-side' | 'overlay',
 *   presentation?: import('./types').OverlayPresentation,
 *   adjustedSideValues?: number[],
 *   loupe?: Partial<import('./types').LoupeState> | null,
 *   elapsedMs: number,
 *   referenceMs: number,
 *   selfMs: number,
 *   width?: number,
 *   height?: number,
 *   createCanvas?: (width: number, height: number) => SnapshotCanvas,
 * }} options
 */
export function renderSnapshotCanvas(options) {
  const { sources, value, mode, presentation, adjustedSideValues, loupe = null, elapsedMs, referenceMs, selfMs } = options;
  if (!sources.reference.frame || !sources.self.frame) {
    throw new Error('影片影格尚未就緒，請先定位後再匯出定格圖。');
  }
  // drawSideBySide 固定輸出 1280×720 版面，避免傳入其他尺寸導致右半框與標籤錯位。
  const width = mode === 'side-by-side' ? SNAPSHOT_WIDTH : (options.width ?? SNAPSHOT_WIDTH);
  const height = mode === 'side-by-side' ? SNAPSHOT_HEIGHT : (options.height ?? SNAPSHOT_HEIGHT);
  const createCanvas = options.createCanvas ?? ((w, h) => {
    const element = document.createElement('canvas');
    element.width = w;
    element.height = h;
    return element;
  });
  const adjusted = mode === 'side-by-side' && hasAdjustedSideOffset(adjustedSideValues);
  const canvas = createCanvas(width, height);
  try {
    const ctx = getOpaque2dContext(canvas);
    if (mode === 'overlay') {
      const overlayState = presentation ?? {
        layout: 'overlay',
        opacity: 0.5,
        reference: { scale: 1, x: 0, y: 0 },
        self: { scale: 1, x: 0, y: 0 },
      };
      drawOverlay(ctx, width, height, sources, value, overlayState, loupe);
    } else if (adjusted && adjustedSideValues) {
      // 可調並排沿用既有 drawAdjustedSide 的像素快取策略，底圖與調整側皆須帶入放大鏡狀態以維持未調整側一致。
      const baseCanvas = createCanvas(width, height);
      try {
        drawSideBySide(getOpaque2dContext(baseCanvas), sources, value, loupe);
        drawAdjustedSide(ctx, /** @type {HTMLCanvasElement} */ (baseCanvas), sources, value, adjustedSideValues, loupe);
      } finally {
        baseCanvas.width = 0;
        baseCanvas.height = 0;
      }
    } else {
      drawSideBySide(ctx, sources, value, loupe);
    }
    const label = formatSnapshotLabel({
      mode,
      elapsedMs,
      referenceMs,
      selfMs,
      rate: value.rate,
      opacity: presentation?.opacity,
      adjusted,
    });
    const filename = snapshotFilename({ mode, elapsedMs, adjusted });
    drawSnapshotLabel(ctx, width, label, mode);
    return {
      canvas,
      label,
      filename,
      adjusted,
      width,
      height,
      dispose() {
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  } catch (error) {
    canvas.width = 0;
    canvas.height = 0;
    throw error;
  }
}

/** @param {SnapshotCanvas} canvas @returns {Promise<Blob>} */
function encodePng(canvas) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('定格對照圖編碼失敗，請重試。'));
      }, 'image/png');
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * @typedef {Pick<HTMLAnchorElement, 'href' | 'download' | 'hidden' | 'click'> & { remove?: () => void }} SnapshotAnchor
 */

/**
 * 透過臨時 Blob URL 觸發直接下載，延遲撤銷避免非同步下載被提前取消。
 * @param {Blob} blob
 * @param {string} filename
 * @param {{
 *   createObjectURL?: (blob: Blob) => string,
 *   revokeObjectURL?: (url: string) => void,
 *   createAnchor?: () => SnapshotAnchor,
 *   appendAnchor?: (anchor: SnapshotAnchor) => void,
 *   schedule?: (fn: () => void, ms: number) => unknown,
 *   revokeDelayMs?: number,
 * }} [deps]
 */
export function triggerPngDownload(blob, filename, deps = {}) {
  const createObjectURL = deps.createObjectURL ?? (target => URL.createObjectURL(target));
  const revokeObjectURL = deps.revokeObjectURL ?? (url => URL.revokeObjectURL(url));
  const createAnchor = deps.createAnchor ?? (() => document.createElement('a'));
  const appendAnchor = deps.appendAnchor ?? (anchor => {
    if (anchor instanceof Node) document.body?.append(anchor);
  });
  const schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const revokeDelayMs = deps.revokeDelayMs ?? 1000;
  const url = createObjectURL(blob);
  const anchor = createAnchor();
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  try {
    appendAnchor(anchor);
    anchor.click();
  } finally {
    if (typeof anchor.remove === 'function') anchor.remove();
    // 瀏覽器可能在 click() 返回後才讀 Blob URL，延遲釋放才能避免下載 silently 失敗。
    schedule(() => revokeObjectURL(url), revokeDelayMs);
  }
}

/**
 * 一鍵合成高解析 PNG 定格對照圖並直接觸發下載，不覆寫既有影片與筆記。
 * @param {Parameters<typeof renderSnapshotCanvas>[0] & {
 *   now?: () => number,
 *   toPngBlob?: (canvas: SnapshotCanvas) => Promise<Blob>,
 *   downloadDeps?: Parameters<typeof triggerPngDownload>[2],
 * }} options
 */
export async function exportSnapshotPng(options) {
  const now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const started = now();
  const rendered = renderSnapshotCanvas(options);
  const toPngBlob = options.toPngBlob ?? encodePng;
  let blob;
  try {
    blob = await toPngBlob(rendered.canvas);
  } finally {
    // 編碼完成或失敗皆立即釋放離屏畫布緩衝，避免連續截圖占用記憶體。
    rendered.dispose();
  }
  triggerPngDownload(blob, rendered.filename, options.downloadDeps);
  return {
    filename: rendered.filename,
    label: rendered.label,
    adjusted: rendered.adjusted,
    width: rendered.width,
    height: rendered.height,
    byteLength: blob.size,
    elapsedMs: Math.max(0, now() - started),
  };
}
