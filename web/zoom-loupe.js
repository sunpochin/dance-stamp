/* 檔案用途：鏡像感知的同步局部放大鏡純幾何裁切模組。所在層：純畫面邏輯。主要關聯：comparison-renderer.js、follow.js、main.js。 */
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export const MIN_LOUPE_ZOOM = 1;
export const MAX_LOUPE_ZOOM = 3;
// Safari 與 Chrome 的 drawImage 若收到 <= 1px 或越界來源矩形，可能靜默不畫或閃黑；保留最小 2px（來源不足 2px 時夾到來源寬高）。
export const MIN_CROP_PX = 2;

/**
 * 預設視角對焦於全身框（或跟隨人物框）的相對垂直區間：
 * - footwork：下方 45%–100%，預設 2× 落在 50%–100%，確保腳尖與地面接觸區不被裁掉。
 * - upper-frame：上方 5%–60%，預設 2× 落在 7.5%–57.5%，保留雙人手勢與肩頸框架。
 */
export const LOUPE_PRESETS = Object.freeze({
  full: Object.freeze({ id: 'full', label: '全身', zoom: 1, yStart: 0, yEnd: 1, anchorY: 0.5 }),
  footwork: Object.freeze({ id: 'footwork', label: '腳步特寫', zoom: 2, yStart: 0.45, yEnd: 1, anchorY: 0.75 }),
  'upper-frame': Object.freeze({ id: 'upper-frame', label: '手勢框架', zoom: 2, yStart: 0.05, yEnd: 0.6, anchorY: 0.325 }),
});

/** @typedef {import('./types').LoupePreset} LoupePreset */
/** @typedef {import('./types').LoupeState} LoupeState */
/** @typedef {{x:number,y:number,width:number,height:number}} CropRect */

/** @param {string | null | undefined} preset @returns {LoupePreset} */
function validPreset(preset) {
  return preset && Object.hasOwn(LOUPE_PRESETS, preset) ? /** @type {LoupePreset} */ (preset) : 'full';
}

/** @param {LoupePreset} [preset] @returns {LoupeState} */
export function presetLoupe(preset = 'full') {
  const key = validPreset(preset);
  return { preset: key, zoom: LOUPE_PRESETS[key].zoom, panX: 0, panY: 0 };
}

/** @param {Partial<LoupeState> | null | undefined} loupe @returns {LoupeState} */
export function normalizeLoupe(loupe) {
  const preset = validPreset(loupe?.preset);
  const rawZoom = loupe?.zoom;
  const zoom = typeof rawZoom === 'number' && Number.isFinite(rawZoom)
    ? clamp(rawZoom, MIN_LOUPE_ZOOM, MAX_LOUPE_ZOOM)
    : LOUPE_PRESETS[preset].zoom;
  const rawPanX = loupe?.panX;
  const rawPanY = loupe?.panY;
  const panX = typeof rawPanX === 'number' && Number.isFinite(rawPanX) ? clamp(rawPanX, -1, 1) : 0;
  const panY = typeof rawPanY === 'number' && Number.isFinite(rawPanY) ? clamp(rawPanY, -1, 1) : 0;
  return { preset, zoom, panX, panY };
}

/** @param {Partial<LoupeState> | null | undefined} loupe */
export function isDefaultLoupe(loupe) {
  if (!loupe) return true;
  const state = normalizeLoupe(loupe);
  // 1× 且無平移時與原始完整裁切等價，走快路徑可維持既有畫面逐像素一致。
  return state.zoom === MIN_LOUPE_ZOOM && state.panX === 0 && state.panY === 0;
}

/** @param {Partial<LoupeState> | null | undefined} loupe */
export function loupeLabel(loupe) {
  const state = normalizeLoupe(loupe);
  const label = LOUPE_PRESETS[state.preset].label;
  return `${label} ${state.zoom.toFixed(1)}×`;
}

/**
 * 將任意來源裁切框嚴格夾限於 [0, sourceWidth] × [0, sourceHeight]，且保證寬高大於 1px。
 * @param {CropRect} rect
 * @param {number} sourceWidth
 * @param {number} sourceHeight
 * @returns {CropRect}
 */
export function clampCrop(rect, sourceWidth, sourceHeight) {
  if (!(Number.isFinite(sourceWidth) && sourceWidth > 1 && Number.isFinite(sourceHeight) && sourceHeight > 1)) {
    throw new Error('來源影片尺寸無效。');
  }
  const minW = Math.min(sourceWidth, MIN_CROP_PX);
  const minH = Math.min(sourceHeight, MIN_CROP_PX);
  const rawW = Number.isFinite(rect.width) ? rect.width : sourceWidth;
  const rawH = Number.isFinite(rect.height) ? rect.height : sourceHeight;
  let width = clamp(rawW, minW, sourceWidth);
  let height = clamp(rawH, minH, sourceHeight);
  const rawX = Number.isFinite(rect.x) ? rect.x : 0;
  const rawY = Number.isFinite(rect.y) ? rect.y : 0;
  let x = clamp(rawX, 0, Math.max(0, sourceWidth - width));
  let y = clamp(rawY, 0, Math.max(0, sourceHeight - height));
  // 處理 IEEE 754 浮點誤差造成的微小溢界，確保 x + width <= sourceWidth 嚴格成立。
  if (x + width > sourceWidth) {
    if (x > 0) x = Math.max(0, sourceWidth - width);
    if (x + width > sourceWidth) width = Math.max(minW, sourceWidth - x);
  }
  if (y + height > sourceHeight) {
    if (y > 0) y = Math.max(0, sourceHeight - height);
    if (y + height > sourceHeight) height = Math.max(minH, sourceHeight - y);
  }
  return { x, y, width, height };
}

/**
 * 計算鏡像感知的局部放大裁切框。
 * @param {number} sourceWidth
 * @param {number} sourceHeight
 * @param {CropRect} baseCrop
 * @param {Partial<LoupeState> | null | undefined} loupe
 * @param {{mirror?:boolean,targetWidth?:number,targetHeight?:number}} [options]
 * @returns {CropRect}
 */
export function loupeCrop(sourceWidth, sourceHeight, baseCrop, loupe, options = {}) {
  const base = clampCrop(baseCrop, sourceWidth, sourceHeight);
  const state = normalizeLoupe(loupe);
  if (state.zoom === MIN_LOUPE_ZOOM && state.panX === 0 && state.panY === 0) return base;

  const preset = LOUPE_PRESETS[state.preset];
  const minW = Math.min(base.width, MIN_CROP_PX);
  const minH = Math.min(base.height, MIN_CROP_PX);
  const minSubW = clamp(base.width / state.zoom, minW, base.width);
  const subH = clamp(base.height / state.zoom, minH, base.height);
  const { targetWidth, targetHeight } = options;
  // 直式素材放進接近正方形的半框時，先以垂直 1/zoom 鎖定細節高度，再在 base 框內適度放寬寬度以貼齊半框比例，
  // 同時不小於 base.width / zoom（避免橫式 16:9 切掉寬手勢）且不超出 base 框（避免混入跟隨框外旁人）。
  const subW = typeof targetWidth === 'number' && Number.isFinite(targetWidth) && targetWidth > 0
    && typeof targetHeight === 'number' && Number.isFinite(targetHeight) && targetHeight > 0
    ? clamp(subH * (targetWidth / targetHeight), minSubW, base.width)
    : minSubW;

  const slackX = Math.max(0, base.width - subW);
  const slackY = Math.max(0, base.height - subH);
  // 水平鏡像翻轉會把來源右側放到螢幕左側；反轉 panX 才能讓「往左移＝看螢幕左側」在鏡像前後保持一致。
  const effectivePanX = options.mirror ? -state.panX : state.panX;
  const x = base.x + slackX * (0.5 + 0.5 * effectivePanX);

  const defaultY = clamp(base.y + preset.anchorY * base.height - subH / 2, base.y, base.y + slackY);
  // 以預設焦點為 0 分段線性插值至上下邊界，避免腳步特寫 preset 的 panY 出現無效死區。
  const y = state.panY < 0
    ? defaultY + state.panY * (defaultY - base.y)
    : defaultY + state.panY * (base.y + slackY - defaultY);

  return clampCrop({ x, y, width: subW, height: subH }, sourceWidth, sourceHeight);
}
