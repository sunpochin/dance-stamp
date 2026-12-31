/* 檔案用途：用閉式數學反解 drawLayer 參數，計算疊影等高縮放與位移並守住偵測信度。所在層：純畫面幾何邏輯（零 DOM／網路）。主要關聯：comparison-renderer.js、timeline.js、overlay-align-ui.js、main.js。 */
import { contain } from './timeline.js';

/** @typedef {{x:number,y:number,width:number,height:number}} Box */
/** @typedef {{x:number,y:number,z?:number,visibility?:number}} LandmarkPoint */
/** @typedef {{timeMs:number,landmarks:LandmarkPoint[]}} PoseFrame */
/** @typedef {{scale:number,x:number,y:number}} OverlayLayer */
/** @typedef {{span:number,anchorX:number,anchorY:number}} BodyGeometry */
/** @typedef {'single'|'dominant'|'no-person'|'too-small'|'multiple-people'|'invalid'} BoxSelectionReason */
/** @typedef {{box:Box|null,confident:boolean,reason:BoxSelectionReason,count:number}} BoxSelection */
/** @typedef {{refAspect?:number,selfAspect?:number,canvasAspect?:number,referenceMirror?:boolean,selfMirror?:boolean,referenceLayer?:OverlayLayer}} OverlayAlignmentOptions */
/** @typedef {{scale:number,x:number,y:number,refBodySpan:number|null,selfBodySpan:number|null,validRefFrames:number,validSelfFrames:number,confident:boolean,clamped:boolean,reason:string,failedSide?:'reference'|'self',selection?:{reference:BoxSelectionReason,self:BoxSelectionReason}}} OverlayAlignmentResult */

export const OVERLAY_SCALE_MIN = 0.25;
export const OVERLAY_SCALE_MAX = 4;
export const OVERLAY_OFFSET_MIN = -2;
export const OVERLAY_OFFSET_MAX = 2;
export const MIN_POSE_VISIBILITY = 0.3;
export const MIN_BODY_SPAN = 0.05;
export const MIN_BOX_HEIGHT = 0.08;
export const MIN_BOX_WIDTH = 0.03;
export const DOMINANT_AREA_RATIO = 1.8;
export const DOMINANT_HEIGHT_RATIO = 1.35;

const DEFAULT_LAYER = /** @type {OverlayLayer} */ ({ scale: 1, x: 0, y: 0 });
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const normalizeZero = value => (Object.is(value, -0) || value === 0 ? 0 : value);
const round4 = value => normalizeZero(Number(value.toFixed(4)));

/** @param {number[]} values */
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** @param {LandmarkPoint|undefined} pt */
function isVisible(pt) {
  return !!pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) && (pt.visibility ?? 1) >= MIN_POSE_VISIBILITY;
}

/** @param {Box|null|undefined} raw @returns {Box|null} */
function normalizeBox(raw) {
  if (!raw || ![raw.x, raw.y, raw.width, raw.height].every(Number.isFinite)) return null;
  if (raw.width <= 0 || raw.height <= 0) return null;
  // 原框已在 [0, 1] 範圍內就直接沿用，避免 (x + width) - x 產生浮點尾數誤差。
  if (raw.x >= 0 && raw.y >= 0 && raw.x + raw.width <= 1 && raw.y + raw.height <= 1) {
    return { x: raw.x, y: raw.y, width: raw.width, height: raw.height };
  }
  const left = clamp(raw.x, 0, 1);
  const top = clamp(raw.y, 0, 1);
  const right = clamp(raw.x + raw.width, 0, 1);
  const bottom = clamp(raw.y + raw.height, 0, 1);
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  return { x: left, y: top, width, height };
}

/**
 * 與 web/timeline.js contain() 共用單一等比填滿公式，避免投影比例漂移。
 * @param {number} sourceAspect
 * @param {number} canvasAspect
 */
export function containScaleRatios(sourceAspect, canvasAspect) {
  if (!Number.isFinite(sourceAspect) || sourceAspect <= 0 || !Number.isFinite(canvasAspect) || canvasAspect <= 0) {
    throw new Error('長寬比必須為正有限數。');
  }
  const rect = contain(sourceAspect, 1, canvasAspect, 1);
  return { rwRatio: rect.width / canvasAspect, rhRatio: rect.height };
}

/**
 * 嚴格反解 comparison-renderer.js drawLayer 的中心縮放、鏡像與 contain 變換，
 * 將「自己」對齊到目前「老師」圖層（預設老師位於 scale=1, x=0, y=0）。
 * @param {BodyGeometry} refGeo
 * @param {BodyGeometry} selfGeo
 * @param {OverlayAlignmentOptions} [options]
 * @returns {{scale:number,x:number,y:number,clamped:boolean}}
 */
export function solveOverlayLayer(refGeo, selfGeo, options = {}) {
  const canvasAspect = options.canvasAspect ?? 16 / 9;
  const refAspect = options.refAspect ?? canvasAspect;
  const selfAspect = options.selfAspect ?? canvasAspect;
  const refLayer = options.referenceLayer ?? DEFAULT_LAYER;
  if (![refLayer.scale, refLayer.x, refLayer.y].every(Number.isFinite) || refLayer.scale <= 0) {
    throw new Error('老師圖層參數必須為有效數值。');
  }
  if (![refGeo.span, selfGeo.span, refGeo.anchorX, refGeo.anchorY, selfGeo.anchorX, selfGeo.anchorY].every(Number.isFinite)
    || refGeo.span <= 0 || selfGeo.span <= 0) {
    throw new Error('人物幾何範圍必須為正有限數。');
  }
  const refRect = containScaleRatios(refAspect, canvasAspect);
  const selfRect = containScaleRatios(selfAspect, canvasAspect);
  const refSign = options.referenceMirror ? -1 : 1;
  const selfSign = options.selfMirror ? -1 : 1;

  // drawLayer 先平移至 (W/2 + x*W, H/2 + y*H) 再以影像中心縮放與鏡像：
  // X/W = 0.5 + x + scale * sign * (u - 0.5) * rwRatio，所以位移必須在螢幕空間反解。
  const rawScale = (refLayer.scale * refGeo.span * refRect.rhRatio) / (selfGeo.span * selfRect.rhRatio);
  const scaleNum = clamp(rawScale, OVERLAY_SCALE_MIN, OVERLAY_SCALE_MAX);
  const rawX = refLayer.x + refLayer.scale * refSign * (refGeo.anchorX - 0.5) * refRect.rwRatio
    - scaleNum * selfSign * (selfGeo.anchorX - 0.5) * selfRect.rwRatio;
  const rawY = refLayer.y + refLayer.scale * (refGeo.anchorY - 0.5) * refRect.rhRatio
    - scaleNum * (selfGeo.anchorY - 0.5) * selfRect.rhRatio;
  const xNum = clamp(rawX, OVERLAY_OFFSET_MIN, OVERLAY_OFFSET_MAX);
  const yNum = clamp(rawY, OVERLAY_OFFSET_MIN, OVERLAY_OFFSET_MAX);
  return {
    scale: round4(scaleNum),
    x: round4(xNum),
    y: round4(yNum),
    clamped: scaleNum !== rawScale || xNum !== rawX || yNum !== rawY,
  };
}

/**
 * 從單格人物框清單選出主舞者；多人大小相近或框過小時誠實拒絕，避免對錯人。
 * @param {Box[]} boxes
 * @param {{minHeight?:number,minWidth?:number,dominantAreaRatio?:number,dominantHeightRatio?:number}} [options]
 * @returns {BoxSelection}
 */
export function selectPrimaryPersonBox(boxes, options = {}) {
  const minHeight = options.minHeight ?? MIN_BOX_HEIGHT;
  const minWidth = options.minWidth ?? MIN_BOX_WIDTH;
  const dominantAreaRatio = options.dominantAreaRatio ?? DOMINANT_AREA_RATIO;
  const dominantHeightRatio = options.dominantHeightRatio ?? DOMINANT_HEIGHT_RATIO;
  if (!Array.isArray(boxes) || boxes.length === 0) {
    return { box: null, confident: false, reason: 'no-person', count: 0 };
  }
  const valid = boxes.map(normalizeBox).filter(box => box !== null);
  if (!valid.length) {
    return { box: null, confident: false, reason: 'invalid', count: 0 };
  }
  valid.sort((a, b) => (b.width * b.height) - (a.width * a.height));
  const largest = valid[0];
  if (largest.height < minHeight || largest.width < minWidth) {
    return { box: null, confident: false, reason: 'too-small', count: valid.length };
  }
  if (valid.length >= 2) {
    const largestArea = largest.width * largest.height;
    // 背景旁人明顯較小時仍鎖定前景主舞者；所有其餘有效候選框都須同時通過面積與高度門檻，避免高瘦第三人漏檢。
    const ambiguous = valid.slice(1).some(candidate => (
      largestArea / (candidate.width * candidate.height) < dominantAreaRatio
      || largest.height / candidate.height < dominantHeightRatio
    ));
    if (ambiguous) {
      return { box: null, confident: false, reason: 'multiple-people', count: valid.length };
    }
    return { box: largest, confident: true, reason: 'dominant', count: valid.length };
  }
  return { box: largest, confident: true, reason: 'single', count: 1 };
}

/** @param {PoseFrame} frame */
function poseFrameGeometry(frame) {
  const ls = frame.landmarks[11], rs = frame.landmarks[12];
  const lh = frame.landmarks[23], rh = frame.landmarks[24];
  const la = frame.landmarks[27], ra = frame.landmarks[28];
  if (!isVisible(ls) || !isVisible(rs) || !isVisible(lh) || !isVisible(rh) || !isVisible(la) || !isVisible(ra)) {
    return null;
  }
  const bodySpan = Math.abs((la.y + ra.y) / 2 - (ls.y + rs.y) / 2);
  if (!Number.isFinite(bodySpan) || bodySpan < MIN_BODY_SPAN) return null;
  return {
    bodySpan,
    hipX: (lh.x + rh.x) / 2,
    hipY: (lh.y + rh.y) / 2,
  };
}

/**
 * 保留 MVE-3（#272）33 點骨架中位數閉式對齊入口，未來接入骨架模型時可直接共用同一組投影求解。
 * @param {PoseFrame[]} refFrames
 * @param {PoseFrame[]} selfFrames
 * @param {OverlayAlignmentOptions & {minFrames?:number}} [options]
 * @returns {OverlayAlignmentResult}
 */
export function computeAutoOverlayAlignment(refFrames, selfFrames, options = {}) {
  const minFrames = options.minFrames ?? 3;
  const refGeos = refFrames.map(poseFrameGeometry).filter(g => g !== null);
  const selfGeos = selfFrames.map(poseFrameGeometry).filter(g => g !== null);
  const refBodySpan = median(refGeos.map(g => g.bodySpan));
  const selfBodySpan = median(selfGeos.map(g => g.bodySpan));
  const refHipX = median(refGeos.map(g => g.hipX));
  const refHipY = median(refGeos.map(g => g.hipY));
  const selfHipX = median(selfGeos.map(g => g.hipX));
  const selfHipY = median(selfGeos.map(g => g.hipY));

  if (
    refBodySpan === null || selfBodySpan === null
    || refHipX === null || refHipY === null || selfHipX === null || selfHipY === null
    || refGeos.length < minFrames || selfGeos.length < minFrames
  ) {
    return {
      scale: 1,
      x: 0,
      y: 0,
      refBodySpan,
      selfBodySpan,
      validRefFrames: refGeos.length,
      validSelfFrames: selfGeos.length,
      confident: false,
      clamped: false,
      reason: 'insufficient-frames',
      failedSide: refGeos.length < minFrames ? 'reference' : 'self',
    };
  }

  const solved = solveOverlayLayer(
    { span: refBodySpan, anchorX: refHipX, anchorY: refHipY },
    { span: selfBodySpan, anchorX: selfHipX, anchorY: selfHipY },
    options,
  );
  return {
    ...solved,
    refBodySpan: round4(refBodySpan),
    selfBodySpan: round4(selfBodySpan),
    validRefFrames: refGeos.length,
    validSelfFrames: selfGeos.length,
    confident: true,
    reason: 'ok',
  };
}

/**
 * 由一格或多格人物框計算等高縮放與中心位移；單格互動預設 minFrames=1，多格批次可提高門檻取中位數。
 * @param {(Box|null|undefined)[]} refBoxes
 * @param {(Box|null|undefined)[]} selfBoxes
 * @param {OverlayAlignmentOptions & {minFrames?:number,minHeight?:number,minWidth?:number,anchorYRatio?:number}} [options]
 * @returns {OverlayAlignmentResult}
 */
export function computeBoxOverlayAlignment(refBoxes, selfBoxes, options = {}) {
  const minFrames = options.minFrames ?? 1;
  const minHeight = options.minHeight ?? MIN_BOX_HEIGHT;
  const minWidth = options.minWidth ?? MIN_BOX_WIDTH;
  const anchorYRatio = options.anchorYRatio ?? 0.5;
  if (!Number.isFinite(anchorYRatio) || anchorYRatio < 0 || anchorYRatio > 1) {
    throw new Error('anchorYRatio 必須介於 0 到 1。');
  }
  const toGeo = box => {
    const normalized = normalizeBox(box);
    if (!normalized || normalized.height < minHeight || normalized.width < minWidth) return null;
    return {
      span: normalized.height,
      anchorX: normalized.x + normalized.width / 2,
      anchorY: normalized.y + normalized.height * anchorYRatio,
    };
  };
  const refGeos = refBoxes.map(toGeo).filter(g => g !== null);
  const selfGeos = selfBoxes.map(toGeo).filter(g => g !== null);
  const refBodySpan = median(refGeos.map(g => g.span));
  const selfBodySpan = median(selfGeos.map(g => g.span));
  const refAnchorX = median(refGeos.map(g => g.anchorX));
  const refAnchorY = median(refGeos.map(g => g.anchorY));
  const selfAnchorX = median(selfGeos.map(g => g.anchorX));
  const selfAnchorY = median(selfGeos.map(g => g.anchorY));

  if (
    refBodySpan === null || selfBodySpan === null
    || refAnchorX === null || refAnchorY === null || selfAnchorX === null || selfAnchorY === null
    || refGeos.length < minFrames || selfGeos.length < minFrames
  ) {
    return {
      scale: 1,
      x: 0,
      y: 0,
      refBodySpan,
      selfBodySpan,
      validRefFrames: refGeos.length,
      validSelfFrames: selfGeos.length,
      confident: false,
      clamped: false,
      reason: 'insufficient-frames',
      failedSide: refGeos.length < minFrames ? 'reference' : 'self',
    };
  }

  const solved = solveOverlayLayer(
    { span: refBodySpan, anchorX: refAnchorX, anchorY: refAnchorY },
    { span: selfBodySpan, anchorX: selfAnchorX, anchorY: selfAnchorY },
    options,
  );
  return {
    ...solved,
    refBodySpan: round4(refBodySpan),
    selfBodySpan: round4(selfBodySpan),
    validRefFrames: refGeos.length,
    validSelfFrames: selfGeos.length,
    confident: true,
    reason: 'ok',
  };
}

/**
 * 串接 person-worker.js 的單格偵測結果：先各自做主舞者守門，通過後才計算閉式疊影參數。
 * @param {Box[]} refDetections
 * @param {Box[]} selfDetections
 * @param {OverlayAlignmentOptions & {minHeight?:number,minWidth?:number,anchorYRatio?:number}} [options]
 * @returns {OverlayAlignmentResult}
 */
export function alignDetectedOverlay(refDetections, selfDetections, options = {}) {
  const refSelection = selectPrimaryPersonBox(refDetections, options);
  if (!refSelection.confident || !refSelection.box) {
    return {
      scale: 1,
      x: 0,
      y: 0,
      refBodySpan: null,
      selfBodySpan: null,
      validRefFrames: 0,
      validSelfFrames: 0,
      confident: false,
      clamped: false,
      reason: refSelection.reason,
      failedSide: 'reference',
    };
  }
  const selfSelection = selectPrimaryPersonBox(selfDetections, options);
  if (!selfSelection.confident || !selfSelection.box) {
    return {
      scale: 1,
      x: 0,
      y: 0,
      refBodySpan: round4(refSelection.box.height),
      selfBodySpan: null,
      validRefFrames: 1,
      validSelfFrames: 0,
      confident: false,
      clamped: false,
      reason: selfSelection.reason,
      failedSide: 'self',
    };
  }
  const aligned = computeBoxOverlayAlignment([refSelection.box], [selfSelection.box], { ...options, minFrames: 1 });
  return { ...aligned, selection: { reference: refSelection.reason, self: selfSelection.reason } };
}

/**
 * 轉成 web/index.html 疊影滑桿可精確表達的百分比（scale 步長 1%、x/y 步長 0.5%），避免 -0%。
 * @param {{scale:number,x:number,y:number,clamped?:boolean}} alignment
 * @returns {{scale:number,x:number,y:number,clamped:boolean}}
 */
export function overlayAlignmentToSliderValues(alignment) {
  const rawScale = Math.round(alignment.scale * 100);
  const rawX = Math.round(alignment.x * 200) / 2;
  const rawY = Math.round(alignment.y * 200) / 2;
  const scale = normalizeZero(clamp(rawScale, OVERLAY_SCALE_MIN * 100, OVERLAY_SCALE_MAX * 100));
  const x = normalizeZero(clamp(rawX, OVERLAY_OFFSET_MIN * 100, OVERLAY_OFFSET_MAX * 100));
  const y = normalizeZero(clamp(rawY, OVERLAY_OFFSET_MIN * 100, OVERLAY_OFFSET_MAX * 100));
  return {
    scale,
    x,
    y,
    clamped: Boolean(alignment.clamped) || scale !== rawScale || x !== rawX || y !== rawY,
  };
}

/**
 * 產生誠實且可操作的繁體中文失敗提示；失敗時產品必須保留使用者原本的手動設定。
 * @param {string} reason
 * @param {'reference'|'self'|undefined} failedSide
 */
export function formatAutoAlignFailure(reason, failedSide) {
  const side = failedSide === 'reference' ? '老師畫面' : failedSide === 'self' ? '自己的畫面' : '目前畫面';
  if (reason === 'no-person') {
    return `${side}偵測不到明確人物，已保留原本手動設定；可換一格全身清楚的畫面再試，或手動微調。`;
  }
  if (reason === 'multiple-people') {
    return `${side}有多位大小相近的人物，為避免對錯人，已保留原本手動設定；可先用上方「框選並自動跟隨」隔離舞者，或手動微調。`;
  }
  if (reason === 'too-small') {
    return `${side}偵測到的人物過小，信度不足，已保留原本手動設定；請換一格人物較清楚的畫面再試，或手動微調。`;
  }
  if (reason === 'insufficient-frames') {
    return `${side}有效畫面不足，已保留原本手動設定；請換一格全身清楚的畫面再試，或手動微調。`;
  }
  return `${side}無法取得有效人物比例，已保留原本手動設定；可手動微調或稍後重試。`;
}
