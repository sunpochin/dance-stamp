/* 檔案用途：規劃並離線繪製 8 拍分解動作小抄卡 PNG，重用拍點反查與比較繪圖器。所在層：純排版／離線拼圖邏輯。主要關聯：beats.js、comparison-renderer.js、timeline.js、recorder.js、main.js。 */
import { beatPosition, beatTimestampMs } from './beats.js';
import { drawLayer, drawOverlay, drawSideBySide, videoFrame } from './comparison-renderer.js';
import { seek } from './recorder.js';
import { comparison, contain, positions } from './timeline.js';

export const CONTACT_SHEET_MODES = /** @type {const} */ (['reference', 'side-by-side', 'overlay']);
export const CONTACT_SHEET_LAYOUTS = /** @type {const} */ (['2x4', '4x2']);
export const CONTACT_SHEET_SLOTS = 8;
export const MODE_LABELS = /** @type {const} */ ({
  reference: '僅老師示範',
  'side-by-side': '並排 VS 對照',
  overlay: '半透明疊影',
});

/** @typedef {'reference' | 'side-by-side' | 'overlay'} ContactSheetMode */
/** @typedef {'2x4' | '4x2'} ContactSheetLayout */
/** @typedef {{index: number, eight: number, beat: number, label: string, referenceMs: number | null, selfMs: number | null, blank: boolean, outOfRange: boolean, reason: string, markerSummary: string}} ContactSheetSlot */
/** @typedef {{mode: ContactSheetMode, sourceKind: 'beat-grid' | 'even', eight: number, bpm: number | null, stepMs: number, headerTitle: string, subtitle: string, footerText: string, slots: ContactSheetSlot[]}} ContactSheetPlan */
/** @typedef {{x: number, y: number, width: number, height: number}} Rect */
/** @typedef {{index: number, col: number, row: number, x: number, y: number, width: number, height: number, media: Rect, caption: Rect}} ContactSheetCell */
/** @typedef {{width: number, height: number, columns: number, rows: number, header: Rect, footer: Rect, cells: ContactSheetCell[]}} ContactSheetGeometry */

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const clampInt = (value, min, max) => Math.max(min, Math.min(max, Math.round(value)));

/** @param {string} raw */
function cleanLabelText(raw) {
  let out = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    // 過濾 ASCII 控制字元，避免異常標記標題污染小抄卡文字排版，也避開 regex 控制字元警告。
    out += code <= 0x1f || code === 0x7f ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** @param {string[]} titles @param {number} [maxChars] */
export function summarizeMarkerTitles(titles, maxChars = 24) {
  const unique = [];
  const seen = new Set();
  for (const raw of titles) {
    const text = cleanLabelText(raw);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    unique.push(text);
  }
  if (!unique.length) return '';
  const joined = unique.join(' / ');
  // 以 Unicode 字碼點截斷，避免切斷 emoji 或代理對字元造成亂碼。
  const points = Array.from(joined);
  return points.length > maxChars ? `${points.slice(0, Math.max(1, maxChars - 1)).join('')}…` : joined;
}

/** @param {import('./types').Marker[] | undefined} markers @param {number} slotStartMs @param {number} stepMs */
export function matchMarkersForBeat(markers, slotStartMs, stepMs) {
  if (!markers?.length || !Number.isFinite(slotStartMs) || !Number.isFinite(stepMs) || stepMs <= 0) return '';
  const slotEndMs = slotStartMs + stepMs;
  const matched = [];
  for (const marker of markers) {
    if (!marker || typeof marker.title !== 'string' || !Number.isFinite(marker.startMs)) continue;
    // 點標記與區間標記都採半開區間（含起點、排除剛好壓在下一拍邊界的終點），避免標題重複出現在相鄰兩格。
    if (marker.endMs === undefined) {
      if (marker.startMs >= slotStartMs - 0.5 && marker.startMs < slotEndMs - 0.5) matched.push(marker.title);
    } else if (Number.isFinite(marker.endMs) && marker.startMs < slotEndMs - 0.5 && marker.endMs > slotStartMs + 0.5) {
      matched.push(marker.title);
    }
  }
  return summarizeMarkerTitles(matched);
}

/** @param {import('./follow').Track | null | undefined} track @param {ContactSheetPlan} plan */
export function trackCoversPlan(track, plan) {
  if (!track) return false;
  const times = plan.slots
    .filter(slot => !slot.blank && slot.referenceMs !== null)
    .map(slot => (slot.referenceMs ?? 0) / 1000);
  if (!times.length) return false;
  // 若選到的八拍超出已分析的跟隨區間，沿用邊界裁切可能切掉人物；須全數涵蓋才啟用。
  return times.every(time => time >= track.start - 0.05 && time <= track.end + 0.05);
}

/** @param {import('./types').BeatGrid | undefined} grid @param {number} durationMs */
export function resolveMaxEight(grid, durationMs) {
  if (!grid || !Number.isFinite(durationMs) || durationMs <= grid.firstBeatMs) return 1;
  const totalBeats = Math.ceil(((durationMs - grid.firstBeatMs) * grid.bpm) / 60_000);
  return Math.max(1, Math.min(999, Math.ceil(totalBeats / 8)));
}

/** @param {ContactSheetMode} mode @param {ContactSheetLayout} layout @param {number | undefined} eight */
export function buildContactSheetFilename(mode, layout, eight) {
  // 固定公開模板，避免將使用者原檔名、課程標題或裝置資訊帶入下載檔名。
  return `dance-8count-${layout}-${mode}${eight ? `-e${eight}` : ''}.png`;
}

/**
 * @param {{
 *   mode: ContactSheetMode,
 *   durationMs: number,
 *   startMs?: number,
 *   endMs?: number,
 *   grid?: import('./types').BeatGrid,
 *   eight?: number,
 *   comparisonValue?: import('./types').Comparison,
 *   markers?: import('./types').Marker[],
 * }} input
 * @returns {ContactSheetPlan}
 */
export function planContactSheetFrames(input) {
  const { mode, durationMs, grid, eight, comparisonValue, markers } = input;
  if (!CONTACT_SHEET_MODES.includes(mode)) throw new Error('不支援的小抄卡來源模式。');
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('示範影片長度無效，無法規劃 8 拍小抄卡。');

  const maxRefSeekMs = Math.max(0, Math.floor(durationMs) - 1);
  let effectiveStartMs = clamp(input.startMs ?? 0, 0, durationMs);
  let effectiveEndMs = clamp(input.endMs ?? durationMs, 0, durationMs);
  /** @type {{lowerMs: number, upperMs: number, durationMs: number} | null} */
  let range = null;
  let maxSelfSeekMs = 0;

  if (mode !== 'reference') {
    if (!comparisonValue) throw new Error('請先載入練習影片並設定有效的比較配方。');
    range = comparison(comparisonValue);
    maxSelfSeekMs = Math.max(0, Math.floor(comparisonValue.selfDurationMs) - 1);
    effectiveStartMs = comparisonValue.startMs + comparisonValue.rate * range.lowerMs;
    effectiveEndMs = comparisonValue.startMs + comparisonValue.rate * range.upperMs;
  } else if (effectiveEndMs <= effectiveStartMs) {
    throw new Error('請先設定有效的 A–B 片段區間（終點需晚於起點）。');
  }

  /** @type {ContactSheetSlot[]} */
  const slots = [];
  const sourceKind = grid ? 'beat-grid' : 'even';
  const resolvedEight = grid
    ? (typeof eight === 'number' && Number.isSafeInteger(eight) && eight >= 1
      ? eight
      : (beatPosition(grid, effectiveStartMs)?.eight ?? 1))
    : 1;
  const stepMs = grid
    ? 60_000 / grid.bpm
    : (mode !== 'reference' && range && comparisonValue
      ? (range.durationMs * comparisonValue.rate) / CONTACT_SHEET_SLOTS
      : (effectiveEndMs - effectiveStartMs) / CONTACT_SHEET_SLOTS);

  for (let i = 0; i < CONTACT_SHEET_SLOTS; i++) {
    const beat = i + 1;
    const label = `8×${resolvedEight} · ${beat}`;
    if (grid) {
      const rawRefMs = beatTimestampMs(grid, resolvedEight, beat);
      if (mode !== 'reference' && range && comparisonValue) {
        const timeMs = (rawRefMs - comparisonValue.startMs) / comparisonValue.rate;
        const elapsedMs = timeMs - range.lowerMs;
        // 共同區間以外的拍點留白標示，避免觸發越界 seek 或硬把尾幀當成該拍動作。
        if (rawRefMs < -0.5 || rawRefMs >= durationMs || elapsedMs < -0.5 || elapsedMs > range.durationMs + 0.5) {
          slots.push({ index: i, eight: resolvedEight, beat, label, referenceMs: null, selfMs: null, blank: true, outOfRange: true, reason: '超出共同比較區間', markerSummary: '' });
          continue;
        }
        const mapped = positions(comparisonValue, clamp(elapsedMs, 0, range.durationMs));
        const referenceMs = clampInt(mapped.referenceMs, 0, maxRefSeekMs);
        const selfMs = clampInt(mapped.selfMs, 0, maxSelfSeekMs);
        slots.push({ index: i, eight: resolvedEight, beat, label, referenceMs, selfMs, blank: false, outOfRange: false, reason: '', markerSummary: matchMarkersForBeat(markers, rawRefMs, stepMs) });
      } else {
        if (rawRefMs < -0.5 || rawRefMs >= durationMs) {
          slots.push({ index: i, eight: resolvedEight, beat, label, referenceMs: null, selfMs: null, blank: true, outOfRange: true, reason: '超出影片長度', markerSummary: '' });
          continue;
        }
        const referenceMs = clampInt(rawRefMs, 0, maxRefSeekMs);
        slots.push({ index: i, eight: resolvedEight, beat, label, referenceMs, selfMs: null, blank: false, outOfRange: false, reason: '', markerSummary: matchMarkersForBeat(markers, rawRefMs, stepMs) });
      }
    } else if (mode !== 'reference' && range && comparisonValue) {
      // 等分採用 i / 8（而非 i / 7），對齊「第 1–8 拍起點」且天然避開影片片尾邊界。
      const elapsedMs = (i * range.durationMs) / CONTACT_SHEET_SLOTS;
      const mapped = positions(comparisonValue, elapsedMs);
      const referenceMs = clampInt(mapped.referenceMs, 0, maxRefSeekMs);
      const selfMs = clampInt(mapped.selfMs, 0, maxSelfSeekMs);
      slots.push({ index: i, eight: resolvedEight, beat, label, referenceMs, selfMs, blank: false, outOfRange: false, reason: '', markerSummary: matchMarkersForBeat(markers, mapped.referenceMs, stepMs) });
    } else {
      const rawRefMs = effectiveStartMs + (i * (effectiveEndMs - effectiveStartMs)) / CONTACT_SHEET_SLOTS;
      const referenceMs = clampInt(rawRefMs, 0, maxRefSeekMs);
      slots.push({ index: i, eight: resolvedEight, beat, label, referenceMs, selfMs: null, blank: false, outOfRange: false, reason: '', markerSummary: matchMarkersForBeat(markers, rawRefMs, stepMs) });
    }
  }

  /** @type {string[]} */
  const parts = [MODE_LABELS[mode]];
  if (grid) parts.push(`${grid.bpm} BPM · 第 ${resolvedEight} 組八拍`);
  else parts.push(mode === 'reference' ? 'A–B 區間等分 8 拍' : '共同區間等分 8 拍');
  if (comparisonValue && mode !== 'reference') parts.push(`示範 ${comparisonValue.rate}×`);
  if (comparisonValue?.referenceMirror) parts.push('老師鏡像');
  if (mode !== 'reference' && comparisonValue?.selfMirror) parts.push('自己鏡像');

  return {
    mode,
    sourceKind,
    eight: resolvedEight,
    bpm: grid?.bpm ?? null,
    stepMs,
    headerTitle: '8 拍分解動作小抄卡',
    subtitle: parts.join(' · '),
    footerText: 'Dance Stamp · 僅於本機離線產生 · 供動作複習參考',
    slots,
  };
}

/**
 * @param {{layout: ContactSheetLayout, mode: ContactSheetMode, aspectRatio?: number}} options
 * @returns {ContactSheetGeometry}
 */
export function contactSheetGeometry({ layout, mode, aspectRatio = 16 / 9 }) {
  if (!CONTACT_SHEET_LAYOUTS.includes(layout)) throw new Error('不支援的小抄卡排版方向。');
  if (!CONTACT_SHEET_MODES.includes(mode)) throw new Error('不支援的小抄卡來源模式。');
  const columns = layout === '2x4' ? 2 : 4;
  const rows = layout === '2x4' ? 4 : 2;
  const padding = 24;
  const gap = 16;
  const headerHeight = 96;
  const footerHeight = 40;
  const captionHeight = 68;
  const cellWidth = layout === '2x4' ? 520 : 480;
  // 並排與疊影沿用 comparison-renderer 的 1280×720 比例；僅老師示範則夾住直式比例避免手機圖卡過長。
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? clamp(aspectRatio, 0.75, 16 / 9) : 16 / 9;
  const mediaHeight = mode === 'reference' ? Math.round(cellWidth / safeAspect) : Math.round((cellWidth * 9) / 16);
  const cellHeight = mediaHeight + captionHeight;
  const gridWidth = columns * cellWidth + (columns - 1) * gap;
  const gridHeight = rows * cellHeight + (rows - 1) * gap;
  const width = padding * 2 + gridWidth;
  const height = headerHeight + gridHeight + footerHeight;

  /** @type {ContactSheetCell[]} */
  const cells = [];
  for (let i = 0; i < CONTACT_SHEET_SLOTS; i++) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = padding + col * (cellWidth + gap);
    const y = headerHeight + row * (cellHeight + gap);
    cells.push({
      index: i,
      col,
      row,
      x,
      y,
      width: cellWidth,
      height: cellHeight,
      media: { x, y, width: cellWidth, height: mediaHeight },
      caption: { x, y: y + mediaHeight, width: cellWidth, height: captionHeight },
    });
  }

  return {
    width,
    height,
    columns,
    rows,
    header: { x: padding, y: 0, width: gridWidth, height: headerHeight },
    footer: { x: padding, y: height - footerHeight, width: gridWidth, height: footerHeight },
    cells,
  };
}

/** @param {CanvasRenderingContext2D} context @param {ContactSheetPlan} plan @param {ContactSheetGeometry} geometry */
function drawSheetChrome(context, plan, geometry) {
  context.fillStyle = '#141c20';
  context.fillRect(0, 0, geometry.width, geometry.height);
  context.textBaseline = 'top';
  context.textAlign = 'left';
  context.fillStyle = '#f4f2ee';
  context.font = '700 34px system-ui, sans-serif';
  context.fillText(plan.headerTitle, geometry.header.x, 22);
  context.fillStyle = '#b9f2c8';
  context.font = '500 19px system-ui, sans-serif';
  context.fillText(plan.subtitle, geometry.header.x, 62);
  context.fillStyle = '#8fa1a8';
  context.font = '400 15px system-ui, sans-serif';
  context.textBaseline = 'middle';
  context.fillText(plan.footerText, geometry.footer.x, geometry.footer.y + geometry.footer.height / 2);
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {ContactSheetCell} cell
 * @param {ContactSheetSlot} slot
 * @param {ContactSheetMode} mode
 * @param {import('./comparison-renderer').Sources} sources
 * @param {import('./types').Comparison} comparisonValue
 * @param {import('./types').OverlayPresentation | undefined} presentation
 * @param {{canvas: HTMLCanvasElement, context: CanvasRenderingContext2D} | null} scratch
 */
export function drawContactSheetCell(context, cell, slot, mode, sources, comparisonValue, presentation, scratch) {
  context.fillStyle = '#1b272c';
  context.fillRect(cell.x, cell.y, cell.width, cell.height);
  context.fillStyle = '#080c0e';
  context.fillRect(cell.media.x, cell.media.y, cell.media.width, cell.media.height);

  if (slot.blank) {
    context.fillStyle = '#202b30';
    context.fillRect(cell.media.x, cell.media.y, cell.media.width, cell.media.height);
    context.fillStyle = '#9aaab0';
    context.font = '500 20px system-ui, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(slot.reason || '超出區間', cell.media.x + cell.media.width / 2, cell.media.y + cell.media.height / 2);
  } else if (mode === 'reference') {
    context.save();
    try {
      context.beginPath();
      context.rect(cell.media.x, cell.media.y, cell.media.width, cell.media.height);
      context.clip();
      context.translate(cell.media.x, cell.media.y);
      drawLayer(context, sources.reference, cell.media.width, cell.media.height, comparisonValue.referenceMirror, { scale: 1, x: 0, y: 0 }, 1, 0.5);
    } finally {
      context.restore();
    }
  } else if (scratch) {
    // 重用 1280×720 繪圖介面，保留左右中線標籤、鏡像、疊影透明度／偏移與跟隨裁切一致。
    if (mode === 'overlay') {
      const layer = presentation || { layout: 'overlay', opacity: 0.5, reference: { scale: 1, x: 0, y: 0 }, self: { scale: 1, x: 0, y: 0 } };
      drawOverlay(scratch.context, 1280, 720, sources, comparisonValue, layer);
    } else {
      drawSideBySide(scratch.context, sources, comparisonValue);
    }
    const fitted = contain(1280, 720, cell.media.width, cell.media.height);
    context.drawImage(scratch.canvas, 0, 0, 1280, 720, cell.media.x + fitted.x, cell.media.y + fitted.y, fitted.width, fitted.height);
  }

  // 字幕區統一以左拍號、右秒數、第二行標記摘要排版，不含任何私人檔名或評分用語。
  context.fillStyle = '#b9f2c8';
  context.font = '700 20px system-ui, sans-serif';
  context.textAlign = 'left';
  context.textBaseline = 'top';
  context.fillText(slot.label, cell.caption.x + 12, cell.caption.y + 10);

  const timeText = slot.blank || slot.referenceMs === null
    ? '空白格'
    : mode !== 'reference' && slot.selfMs !== null
      ? `${(slot.referenceMs / 1000).toFixed(2)}s · 我 ${(slot.selfMs / 1000).toFixed(2)}s`
      : `${(slot.referenceMs / 1000).toFixed(2)}s`;
  context.fillStyle = '#c5ced0';
  context.font = '500 16px system-ui, sans-serif';
  context.textAlign = 'right';
  context.fillText(timeText, cell.caption.x + cell.caption.width - 12, cell.caption.y + 12);

  if (slot.markerSummary) {
    context.fillStyle = '#ead4a8';
    context.font = '500 15px system-ui, sans-serif';
    context.textAlign = 'left';
    context.fillText(slot.markerSummary, cell.caption.x + 12, cell.caption.y + 40);
  }

  context.strokeStyle = '#455258';
  context.lineWidth = 1;
  context.strokeRect(cell.x + 0.5, cell.y + 0.5, cell.width - 1, cell.height - 1);
}

/** @param {number} width @param {number} height */
function defaultCreateCanvas(width, height) {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  const ctx = element.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('無法啟動小抄卡 2D 畫面。');
  return { canvas: element, context: ctx };
}

/** @param {HTMLCanvasElement} canvas @returns {Promise<Blob | null>} */
function defaultToBlob(canvas) {
  return new Promise(resolve => {
    canvas.toBlob(blob => resolve(blob), 'image/png');
  });
}

/** @param {HTMLVideoElement} video @param {number} seconds @param {AbortSignal} signal */
async function defaultSeekFrame(video, seconds, signal) {
  // 暫停中的影片若已停在同一位置，再等 presentedFrame 可能永遠收不到新影格通知而逾時。
  if (Math.abs(video.currentTime - seconds) < 0.001 && video.readyState >= 2) return;
  await seek(video, seconds, signal, typeof video.requestVideoFrameCallback === 'function');
}

/** @param {HTMLVideoElement} video @param {number} seconds */
async function restoreVideoTime(video, seconds) {
  if (Math.abs(video.currentTime - seconds) < 0.001) return;
  // 取消時的 signal 已中斷，改用獨立短期限還原播放位置，避免收尾卡死或覆蓋原錯誤。
  const restore = new AbortController();
  const timer = setTimeout(() => restore.abort(), 5_000);
  try {
    await seek(video, seconds, restore.signal, false);
  } catch {
    /* 影片已卸載或無效時保留原錯誤，不以收尾例外掩蓋主流程。 */
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {{
 *   plan: ContactSheetPlan,
 *   layout: ContactSheetLayout,
 *   aspectRatio?: number,
 *   comparisonValue: import('./types').Comparison,
 *   presentation?: import('./types').OverlayPresentation,
 *   videos: { reference: HTMLVideoElement, self?: HTMLVideoElement },
 *   tracks?: { reference?: import('./follow').Track | null, self?: import('./follow').Track | null },
 *   signal: AbortSignal,
 *   onProgress?: (done: number, total: number) => void,
 *   seekFrame?: (video: HTMLVideoElement, seconds: number, signal: AbortSignal) => Promise<void>,
 *   createCanvas?: (width: number, height: number) => { canvas: HTMLCanvasElement, context: CanvasRenderingContext2D },
 *   toBlob?: (canvas: HTMLCanvasElement) => Promise<Blob | null>,
 *   frameFor?: (video: HTMLVideoElement) => import('./comparison-renderer').Frame | null,
 * }} options
 */
export async function captureContactSheet(options) {
  const {
    plan,
    layout,
    aspectRatio = 16 / 9,
    comparisonValue,
    presentation,
    videos,
    tracks = {},
    signal,
    onProgress,
    seekFrame = defaultSeekFrame,
    createCanvas = defaultCreateCanvas,
    toBlob = defaultToBlob,
    frameFor = videoFrame,
  } = options;
  signal.throwIfAborted();
  const needsSelf = plan.mode !== 'reference';
  if (needsSelf && !videos.self) throw new Error('缺少練習影片，無法產生對照小抄卡。');

  const geometry = contactSheetGeometry({ layout, mode: plan.mode, aspectRatio });
  const savedReference = { currentTime: videos.reference.currentTime, paused: videos.reference.paused };
  const savedSelf = needsSelf && videos.self ? { currentTime: videos.self.currentTime, paused: videos.self.paused } : null;

  /** @type {{canvas: HTMLCanvasElement, context: CanvasRenderingContext2D} | null} */
  let sheet = null;
  /** @type {{canvas: HTMLCanvasElement, context: CanvasRenderingContext2D} | null} */
  let scratch = null;

  try {
    videos.reference.pause();
    if (needsSelf && videos.self) videos.self.pause();

    sheet = createCanvas(geometry.width, geometry.height);
    if (needsSelf) scratch = createCanvas(1280, 720);
    drawSheetChrome(sheet.context, plan, geometry);

    for (let i = 0; i < plan.slots.length; i++) {
      signal.throwIfAborted();
      const slot = plan.slots[i];
      const cell = geometry.cells[i];
      if (!slot.blank && slot.referenceMs !== null) {
        const seeks = [seekFrame(videos.reference, slot.referenceMs / 1000, signal)];
        if (needsSelf && videos.self && slot.selfMs !== null) seeks.push(seekFrame(videos.self, slot.selfMs / 1000, signal));
        await Promise.all(seeks);
        signal.throwIfAborted();
      }
      const sources = {
        reference: { frame: slot.blank ? null : frameFor(videos.reference), track: tracks.reference ?? null },
        self: { frame: !needsSelf || slot.blank || !videos.self ? null : frameFor(videos.self), track: tracks.self ?? null },
      };
      drawContactSheetCell(sheet.context, cell, slot, plan.mode, sources, comparisonValue, presentation, scratch);
      onProgress?.(i + 1, plan.slots.length);
    }

    signal.throwIfAborted();
    const blob = await toBlob(sheet.canvas);
    if (!blob) throw new Error('無法產生小抄卡 PNG，請重試。');
    const filename = buildContactSheetFilename(plan.mode, layout, plan.sourceKind === 'beat-grid' ? plan.eight : undefined);
    return { blob, width: geometry.width, height: geometry.height, filename };
  } finally {
    // 優先歸零暫存畫布釋放像素記憶體，再還原播放器時間與暫停狀態。
    if (scratch) { scratch.canvas.width = 0; scratch.canvas.height = 0; }
    if (sheet) { sheet.canvas.width = 0; sheet.canvas.height = 0; }
    await restoreVideoTime(videos.reference, savedReference.currentTime);
    if (needsSelf && videos.self && savedSelf) await restoreVideoTime(videos.self, savedSelf.currentTime);
    if (!signal.aborted && !savedReference.paused) {
      Promise.resolve(videos.reference.play()).catch(() => {});
    } else if (savedReference.paused) {
      videos.reference.pause();
    }
    if (needsSelf && videos.self && savedSelf) {
      if (!signal.aborted && !savedSelf.paused) {
        Promise.resolve(videos.self.play()).catch(() => {});
      } else if (savedSelf.paused) {
        videos.self.pause();
      }
    }
  }
}
