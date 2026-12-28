/* 檔案用途：純數學動作差異熱點偵測核心，以非極大值抑制選出 Top-3 客觀差異時間點（嚴禁 AI 打分數）。所在層：純畫面邏輯。主要關聯：diff-hotspots-ui.js、follow.js、timeline.js。 */
import { cropAt } from './follow.js';
import { comparison, positions } from './timeline.js';

export const DEFAULT_MAX_HOTSPOTS = 3;
export const DEFAULT_NMS_GAP_MS = 1500;
const KEY_POSE_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const MIN_POSE_VIS = 0.3;

/** @typedef {'timing_lag' | 'limb_angle' | 'center_height' | 'motion_energy' | 'lateral_shift'} HotspotKind */
/** @typedef {'full_body' | 'left_arm' | 'right_arm' | 'center_of_mass'} HotspotBodyPart */
/** @typedef {{id:string,timeMs:number,windowStartMs:number,windowEndMs:number,kind:HotspotKind,bodyPart:HotspotBodyPart,magnitude:number,unit:'ms'|'deg'|'%',direction:string,summary:string}} DiffHotspot */
/** @typedef {{timeMs:number,windowStartMs:number,windowEndMs:number,kind:HotspotKind,bodyPart:HotspotBodyPart,magnitude:number,unit:'ms'|'deg'|'%',direction:string,summary:string,severity:number}} CandidateHotspot */
/** @typedef {{x:number,y:number,z?:number,visibility?:number}} LandmarkPoint */
/** @typedef {{timeMs:number,landmarks:LandmarkPoint[]}} PoseFrame */
/** @typedef {{timeMs:number,energy:number,centroidX:number|null,centroidY:number|null}} MotionProfileSample */

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** @param {number[]} values */
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** @param {number[]} values @param {number} ratio */
function percentile(values, ratio) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp(Math.floor((sorted.length - 1) * ratio), 0, sorted.length - 1);
  return sorted[idx];
}

/** @param {LandmarkPoint | undefined} pt @returns {pt is LandmarkPoint} */
function isVisibleLandmark(pt) {
  return !!pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) && (pt.visibility ?? 1) >= MIN_POSE_VIS;
}

/** @param {PoseFrame} frame */
function poseGeometry(frame) {
  const ls = frame.landmarks[11], rs = frame.landmarks[12];
  const lh = frame.landmarks[23], rh = frame.landmarks[24];
  const la = frame.landmarks[27], ra = frame.landmarks[28];
  if (!isVisibleLandmark(ls) || !isVisibleLandmark(rs) || !isVisibleLandmark(lh) || !isVisibleLandmark(rh) || !isVisibleLandmark(la) || !isVisibleLandmark(ra)) {
    return null;
  }
  const shoulderY = (ls.y + rs.y) / 2;
  const ankleY = (la.y + ra.y) / 2;
  const bodySpan = Math.abs(ankleY - shoulderY);
  if (!Number.isFinite(bodySpan) || bodySpan < 0.05) return null;
  return {
    bodySpan,
    hipX: (lh.x + rh.x) / 2,
    hipY: (lh.y + rh.y) / 2,
  };
}

/** @param {PoseFrame[]} frames @param {number} timeMs @returns {PoseFrame | null} */
function interpolatePose(frames, timeMs) {
  if (!frames.length) return null;
  if (timeMs <= frames[0].timeMs) return frames[0];
  if (timeMs >= frames[frames.length - 1].timeMs) return frames[frames.length - 1];
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (frames[mid].timeMs < timeMs) lo = mid + 1;
    else hi = mid;
  }
  const b = frames[lo];
  const a = frames[Math.max(0, lo - 1)];
  const span = b.timeMs - a.timeMs;
  const t = span > 0 ? clamp((timeMs - a.timeMs) / span, 0, 1) : 0;
  const count = Math.min(a.landmarks.length, b.landmarks.length);
  /** @type {LandmarkPoint[]} */
  const landmarks = new Array(count);
  for (let i = 0; i < count; i++) {
    const pa = a.landmarks[i], pb = b.landmarks[i];
    landmarks[i] = {
      x: pa.x + (pb.x - pa.x) * t,
      y: pa.y + (pb.y - pa.y) * t,
      z: (pa.z ?? 0) + ((pb.z ?? 0) - (pa.z ?? 0)) * t,
      visibility: Math.min(pa.visibility ?? 1, pb.visibility ?? 1),
    };
  }
  return { timeMs, landmarks };
}

/** @param {PoseFrame[]} frames @param {number} hopMs */
function poseMotionEnvelope(frames, hopMs) {
  if (frames.length < 4) return new Float64Array(0);
  const start = frames[0].timeMs;
  const end = frames[frames.length - 1].timeMs;
  const count = Math.floor((end - start) / hopMs) + 1;
  if (count < 4) return new Float64Array(0);
  /** @type {PoseFrame[]} */
  const sampled = [];
  /** @type {number[]} */
  const spans = [];
  for (let i = 0; i < count; i++) {
    const frame = interpolatePose(frames, start + i * hopMs);
    if (!frame) continue;
    sampled.push(frame);
    const geo = poseGeometry(frame);
    if (geo) spans.push(geo.bodySpan);
  }
  // 用中位數身高正規化關節位移，讓遠近不同的鏡位也能直接比較運動速度曲線。
  const normSpan = median(spans) ?? 0.5;
  const env = new Float64Array(sampled.length);
  for (let i = 1; i < sampled.length; i++) {
    const prev = sampled[i - 1], curr = sampled[i];
    let energy = 0, used = 0;
    for (const idx of KEY_POSE_JOINTS) {
      const pa = prev.landmarks[idx], pb = curr.landmarks[idx];
      if (!isVisibleLandmark(pa) || !isVisibleLandmark(pb)) continue;
      energy += Math.hypot(pb.x - pa.x, pb.y - pa.y) / normSpan;
      used++;
    }
    env[i] = used > 0 ? energy / used : 0;
  }
  return env;
}

/** @param {PoseFrame} frame @param {'left' | 'right'} side */
function armElevationDeg(frame, side) {
  const s = frame.landmarks[side === 'left' ? 11 : 12];
  const w = frame.landmarks[side === 'left' ? 15 : 16];
  if (!isVisibleLandmark(s) || !isVisibleLandmark(w)) return null;
  const len = Math.hypot(w.x - s.x, w.y - s.y);
  if (len < 0.02) return null;
  // 以向下垂直向量 (0, 1) 為 0°、平舉 90°、高舉 180°，避免左右鏡像翻轉干擾角度比較。
  return (Math.acos(clamp((w.y - s.y) / len, -1, 1)) * 180) / Math.PI;
}

/** @param {ArrayLike<number>} refSpeed @param {ArrayLike<number>} selfSpeed @param {number} start @param {number} end @param {number} lag */
function windowCorrelation(refSpeed, selfSpeed, start, end, lag) {
  let sumR = 0, sumS = 0, n = 0;
  for (let k = start; k < end; k++) {
    const j = k + lag;
    if (j < 0 || j >= selfSpeed.length) continue;
    sumR += refSpeed[k];
    sumS += selfSpeed[j];
    n++;
  }
  if (n < Math.floor((end - start) * 0.7)) return null;
  const mR = sumR / n, mS = sumS / n;
  let num = 0, dR = 0, dS = 0;
  for (let k = start; k < end; k++) {
    const j = k + lag;
    if (j < 0 || j >= selfSpeed.length) continue;
    const a = refSpeed[k] - mR, b = selfSpeed[j] - mS;
    num += a * b;
    dR += a * a;
    dS += b * b;
  }
  const den = Math.sqrt(dR * dS);
  return den > 1e-9 ? num / den : null;
}

/**
 * 在滑動視窗內偵測局部時間延遲；同分時優先保留 lag = 0，避免對稱動作誤報偏移。
 * @param {ArrayLike<number>} refSpeed
 * @param {ArrayLike<number>} selfSpeed
 * @param {number} hopMs
 * @param {number} commonStart
 * @param {number} commonEnd
 * @param {number} minCorr
 * @param {number} minCorrGain
 * @param {number} minLagMs
 * @returns {CandidateHotspot[]}
 */
function collectLocalLagCandidates(refSpeed, selfSpeed, hopMs, commonStart, commonEnd, minCorr, minCorrGain, minLagMs) {
  /** @type {CandidateHotspot[]} */
  const candidates = [];
  const winFrames = Math.max(4, Math.round(2500 / hopMs));
  const stepFrames = Math.max(1, Math.round(250 / hopMs));
  const maxLocalLag = Math.max(1, Math.round(600 / hopMs));
  for (let start = 0; start + winFrames <= refSpeed.length; start += stepFrames) {
    const end = start + winFrames;
    let sumR = 0;
    for (let k = start; k < end; k++) sumR += refSpeed[k];
    const meanR = sumR / winFrames;
    let varR = 0;
    for (let k = start; k < end; k++) varR += (refSpeed[k] - meanR) ** 2;
    if (Math.sqrt(varR / winFrames) < 1e-4) continue;

    const zeroCorr = windowCorrelation(refSpeed, selfSpeed, start, end, 0) ?? -1;
    let bestLag = 0, bestCorr = zeroCorr;
    for (let lag = -maxLocalLag; lag <= maxLocalLag; lag++) {
      if (lag === 0) continue;
      const corr = windowCorrelation(refSpeed, selfSpeed, start, end, lag);
      if (corr === null) continue;
      const better = corr > bestCorr + 1e-9;
      const tieCloser = Math.abs(corr - bestCorr) <= 1e-9 && Math.abs(lag) < Math.abs(bestLag);
      if (better || tieCloser) {
        bestCorr = corr;
        bestLag = lag;
      }
    }
    const lagMs = bestLag * hopMs;
    if (bestCorr >= minCorr && Math.abs(lagMs) >= minLagMs && bestCorr - zeroCorr >= minCorrGain) {
      const centerTime = Math.round(clamp(commonStart + (start + winFrames / 2) * hopMs, commonStart, commonEnd));
      const direction = lagMs > 0 ? '晚於老師' : '早於老師';
      const magnitude = Math.abs(Math.round(lagMs));
      candidates.push({
        timeMs: centerTime,
        windowStartMs: Math.round(Math.max(commonStart, centerTime - 1000)),
        windowEndMs: Math.round(Math.min(commonEnd, centerTime + 1000)),
        kind: 'timing_lag',
        bodyPart: 'full_body',
        magnitude,
        unit: 'ms',
        direction,
        summary: `動作時間${direction}約 ${magnitude} ms`,
        // 乘上相關係數讓高信心延遲優先於雜訊峰值，避免擠掉明顯的幅度或重心差異。
        severity: (magnitude / 100) * bestCorr,
      });
    }
  }
  return candidates;
}

/**
 * 格式化共同時間線毫秒為簡潔可讀的 mm:ss.t 字串（零評分資訊）。
 * @param {number} timeMs
 */
export function formatHotspotTime(timeMs) {
  const safe = Number.isFinite(timeMs) && timeMs > 0 ? timeMs : 0;
  const totalTenths = Math.round(safe / 100);
  const tenths = totalTenths % 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

/**
 * 以非極大值抑制（NMS）去掉相鄰重複點，選出最多 Top-3 個差異時間點並依時間排序。
 * 回傳物件刻意不含任何 severity、score、grade 或 rating 欄位，防止下游誤當成 AI 評分。
 * @param {CandidateHotspot[]} candidates
 * @param {{maxHotspots?:number,nmsGapMs?:number}} [options]
 * @returns {DiffHotspot[]}
 */
export function selectTopHotspots(candidates, options = {}) {
  const rawMax = options.maxHotspots ?? DEFAULT_MAX_HOTSPOTS;
  const maxHotspots = Number.isFinite(rawMax) ? Math.max(0, Math.floor(rawMax)) : DEFAULT_MAX_HOTSPOTS;
  const rawGap = options.nmsGapMs ?? DEFAULT_NMS_GAP_MS;
  const nmsGapMs = Number.isFinite(rawGap) ? Math.max(0, rawGap) : DEFAULT_NMS_GAP_MS;
  if (!candidates.length || maxHotspots === 0) return [];

  const ranked = [...candidates]
    .filter(item => Number.isFinite(item.timeMs) && Number.isFinite(item.severity) && item.severity > 0)
    .sort((a, b) => (b.severity - a.severity) || (a.timeMs - b.timeMs) || a.kind.localeCompare(b.kind) || a.bodyPart.localeCompare(b.bodyPart));

  /** @type {CandidateHotspot[]} */
  const picked = [];
  for (const cand of ranked) {
    if (picked.some(item => {
      if (Math.abs(item.timeMs - cand.timeMs) < nmsGapMs) return true;
      // 局部延遲使用 2.5 秒滑動視窗，同方向且視窗重疊的平台點只保留最強峰值。
      return cand.kind === 'timing_lag' && item.kind === 'timing_lag'
        && item.direction === cand.direction && Math.abs(item.timeMs - cand.timeMs) < 2500;
    })) continue;
    picked.push(cand);
    if (picked.length >= maxHotspots) break;
  }

  // 選出後再依共同時間線由早到晚排列，方便舞者照順序重看片段。
  return picked.sort((a, b) => a.timeMs - b.timeMs).map((item, index) => ({
    id: `hotspot-${index + 1}`,
    timeMs: item.timeMs,
    windowStartMs: item.windowStartMs,
    windowEndMs: item.windowEndMs,
    kind: item.kind,
    bodyPart: item.bodyPart,
    magnitude: item.magnitude,
    unit: item.unit,
    direction: item.direction,
    summary: item.summary,
  }));
}

/**
 * 33 點骨架序列的客觀差異熱點分析（對應 #272 MVE-3 核心，供未來姿態模型直接接入）。
 * @param {PoseFrame[]} refFrames
 * @param {PoseFrame[]} selfFrames
 * @param {{offsetMs?:number,hopMs?:number,maxHotspots?:number,nmsGapMs?:number}} [options]
 * @returns {DiffHotspot[]}
 */
export function detectPoseDiffHotspots(refFrames, selfFrames, options = {}) {
  if (refFrames.length < 6 || selfFrames.length < 6) return [];
  const hopMs = options.hopMs ?? 50;
  const offsetMs = options.offsetMs ?? 0;
  const refStart = refFrames[0].timeMs;
  const refEnd = refFrames[refFrames.length - 1].timeMs;
  const commonStart = Math.max(refStart, selfFrames[0].timeMs - offsetMs);
  const commonEnd = Math.min(refEnd, selfFrames[selfFrames.length - 1].timeMs - offsetMs);
  const duration = commonEnd - commonStart;
  if (duration < 1500) return [];

  const steps = Math.floor(duration / hopMs) + 1;
  /** @type {PoseFrame[]} */
  const refAligned = [];
  /** @type {PoseFrame[]} */
  const selfAligned = [];
  /** @type {number[]} */
  const refHipYs = [];
  /** @type {number[]} */
  const selfHipYs = [];
  /** @type {number[]} */
  const refSpans = [];
  /** @type {number[]} */
  const selfSpans = [];
  for (let i = 0; i < steps; i++) {
    const t = commonStart + i * hopMs;
    const rf = interpolatePose(refFrames, t);
    const sf = interpolatePose(selfFrames, t + offsetMs);
    if (!rf || !sf) continue;
    refAligned.push({ ...rf, timeMs: t });
    selfAligned.push({ ...sf, timeMs: t });
    const rg = poseGeometry(rf), sg = poseGeometry(sf);
    if (rg) { refHipYs.push(rg.hipY); refSpans.push(rg.bodySpan); }
    if (sg) { selfHipYs.push(sg.hipY); selfSpans.push(sg.bodySpan); }
  }
  const refBaseHipY = median(refHipYs) ?? 0.5;
  const selfBaseHipY = median(selfHipYs) ?? 0.5;
  const refSpan = median(refSpans) ?? 0.5;
  const selfSpan = median(selfSpans) ?? 0.5;

  const refSpeed = poseMotionEnvelope(refAligned, hopMs);
  const selfSpeed = poseMotionEnvelope(selfAligned, hopMs);
  const candidates = collectLocalLagCandidates(refSpeed, selfSpeed, hopMs, commonStart, commonEnd, 0.55, 0.05, 100);

  const evalWindow = Math.max(3, Math.round(400 / hopMs));
  const step = Math.max(1, Math.round(150 / hopMs));
  for (let i = 0; i < refAligned.length; i += step) {
    const lo = Math.max(0, i - Math.floor(evalWindow / 2));
    const hi = Math.min(refAligned.length, lo + evalWindow);
    const t = Math.round(refAligned[i].timeMs);

    for (const side of /** @type {const} */ (['left', 'right'])) {
      /** @type {number[]} */
      const diffs = [];
      for (let k = lo; k < hi; k++) {
        const ra = armElevationDeg(refAligned[k], side);
        const sa = armElevationDeg(selfAligned[k], side);
        if (ra !== null && sa !== null) diffs.push(sa - ra);
      }
      if (diffs.length >= 2) {
        const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
        if (Math.abs(meanDiff) >= 18) {
          const magnitude = Math.round(Math.abs(meanDiff));
          const armLabel = side === 'left' ? '左臂' : '右臂';
          const direction = meanDiff < 0 ? '低於老師' : '高於老師';
          candidates.push({
            timeMs: t,
            windowStartMs: Math.round(Math.max(commonStart, t - 1000)),
            windowEndMs: Math.round(Math.min(commonEnd, t + 1000)),
            kind: 'limb_angle',
            bodyPart: side === 'left' ? 'left_arm' : 'right_arm',
            magnitude,
            unit: 'deg',
            direction,
            summary: `${armLabel}舉幅${direction}約 ${magnitude}°`,
            severity: Math.abs(meanDiff) / 18,
          });
        }
      }
    }

    /** @type {number[]} */
    const hipDiffs = [];
    for (let k = lo; k < hi; k++) {
      const rg = poseGeometry(refAligned[k]), sg = poseGeometry(selfAligned[k]);
      if (!rg || !sg) continue;
      // 影像座標 y 越小代表越高，因此 refRel - selfRel > 0 代表自己重心偏高。
      hipDiffs.push(((rg.hipY - refBaseHipY) / refSpan - (sg.hipY - selfBaseHipY) / selfSpan) * 100);
    }
    if (hipDiffs.length >= 2) {
      const meanHipDiff = hipDiffs.reduce((a, b) => a + b, 0) / hipDiffs.length;
      if (Math.abs(meanHipDiff) >= 8) {
        const magnitude = Math.round(Math.abs(meanHipDiff));
        const direction = meanHipDiff > 0 ? '偏高' : '偏低';
        candidates.push({
          timeMs: t,
          windowStartMs: Math.round(Math.max(commonStart, t - 1000)),
          windowEndMs: Math.round(Math.min(commonEnd, t + 1000)),
          kind: 'center_height',
          bodyPart: 'center_of_mass',
          magnitude,
          unit: '%',
          direction,
          summary: `身體重心比老師${direction}約 ${magnitude}%`,
          severity: Math.abs(meanHipDiff) / 8,
        });
      }
    }
  }
  return selectTopHotspots(candidates, options);
}

/**
 * 檢查單側人物跟隨軌跡是否涵蓋目前比較區間（保留 1ms 容差，對齊 follow-ui.js）。
 * @param {import('./follow').Track | null | undefined} track
 * @param {number} startSec
 * @param {number} endSec
 */
export function trackCoversRange(track, startSec, endSec) {
  return !!track && track.samples.length >= 2 && startSec >= track.start - 0.001 && endSec <= track.end + 0.001;
}

/**
 * 使用既有 follow.js 人物框軌跡對齊共同時間線（含 0.5×／0.75×／1× 與鏡像），計算 Top-3 客觀差異。
 * @param {import('./follow').Track} refTrack
 * @param {import('./follow').Track} selfTrack
 * @param {import('./types').Comparison} recipe
 * @param {{hopMs?:number,maxHotspots?:number,nmsGapMs?:number}} [options]
 * @returns {DiffHotspot[]}
 */
export function detectTrackDiffHotspots(refTrack, selfTrack, recipe, options = {}) {
  const { durationMs } = comparison(recipe);
  if (durationMs < 1500) return [];
  const first = positions(recipe, 0), last = positions(recipe, durationMs);
  if (!trackCoversRange(refTrack, first.referenceMs / 1000, last.referenceMs / 1000)
    || !trackCoversRange(selfTrack, first.selfMs / 1000, last.selfMs / 1000)) {
    return [];
  }
  const hopMs = options.hopMs ?? 50;
  const steps = Math.floor(durationMs / hopMs) + 1;
  if (steps < 6) return [];

  /** @type {Array<{timeMs:number,cx:number,cy:number,h:number}>} */
  const refSeries = [];
  /** @type {Array<{timeMs:number,cx:number,cy:number,h:number}>} */
  const selfSeries = [];
  for (let i = 0; i < steps; i++) {
    const elapsedMs = i * hopMs;
    const pos = positions(recipe, elapsedMs);
    const rb = cropAt(refTrack, pos.referenceMs / 1000);
    const sb = cropAt(selfTrack, pos.selfMs / 1000);
    const refCx = rb.x + rb.width / 2;
    const selfCx = sb.x + sb.width / 2;
    // 套用與畫面一致的鏡像方向，避免一側鏡像時左右移動差異反向計算。
    refSeries.push({ timeMs: elapsedMs, cx: recipe.referenceMirror ? 1 - refCx : refCx, cy: rb.y + rb.height / 2, h: rb.height });
    selfSeries.push({ timeMs: elapsedMs, cx: recipe.selfMirror ? 1 - selfCx : selfCx, cy: sb.y + sb.height / 2, h: sb.height });
  }
  const refH = median(refSeries.map(p => p.h));
  const selfH = median(selfSeries.map(p => p.h));
  const refBaseCx = median(refSeries.map(p => p.cx));
  const refBaseCy = median(refSeries.map(p => p.cy));
  const selfBaseCx = median(selfSeries.map(p => p.cx));
  const selfBaseCy = median(selfSeries.map(p => p.cy));
  if (!refH || !selfH || refH < 0.05 || selfH < 0.05 || refBaseCx === null || refBaseCy === null || selfBaseCx === null || selfBaseCy === null) {
    return [];
  }

  const refSpeed = new Float64Array(refSeries.length);
  const selfSpeed = new Float64Array(selfSeries.length);
  for (let i = 1; i < refSeries.length; i++) {
    refSpeed[i] = Math.hypot(refSeries[i].cx - refSeries[i - 1].cx, refSeries[i].cy - refSeries[i - 1].cy) / refH;
    selfSpeed[i] = Math.hypot(selfSeries[i].cx - selfSeries[i - 1].cx, selfSeries[i].cy - selfSeries[i - 1].cy) / selfH;
  }

  // 框高軌跡較粗糙，提高相關門檻至 0.70 以減少爆發動作被誤判成局部延遲。
  const candidates = collectLocalLagCandidates(refSpeed, selfSpeed, hopMs, 0, durationMs, 0.7, 0.08, 100);
  const evalWindow = Math.max(3, Math.round(400 / hopMs));
  const step = Math.max(1, Math.round(150 / hopMs));
  for (let i = 0; i < refSeries.length; i += step) {
    const lo = Math.max(0, i - Math.floor(evalWindow / 2));
    const hi = Math.min(refSeries.length, lo + evalWindow);
    const t = Math.round(refSeries[i].timeMs);

    let sumY = 0, sumX = 0;
    for (let k = lo; k < hi; k++) {
      // 以各自站立中位數為原點、各自框高為尺度，消除拍攝距離與構圖高度差。
      sumY += ((refSeries[k].cy - refBaseCy) / refH - (selfSeries[k].cy - selfBaseCy) / selfH) * 100;
      sumX += ((selfSeries[k].cx - selfBaseCx) / selfH - (refSeries[k].cx - refBaseCx) / refH) * 100;
    }
    const count = hi - lo;
    const meanY = sumY / count;
    const meanX = sumX / count;
    if (Math.abs(meanY) >= 8) {
      const magnitude = Math.round(Math.abs(meanY));
      const direction = meanY > 0 ? '偏高' : '偏低';
      candidates.push({
        timeMs: t,
        windowStartMs: Math.round(Math.max(0, t - 1000)),
        windowEndMs: Math.round(Math.min(durationMs, t + 1000)),
        kind: 'center_height',
        bodyPart: 'center_of_mass',
        magnitude,
        unit: '%',
        direction,
        summary: `追蹤中心比老師${direction}約 ${magnitude}%`,
        severity: Math.abs(meanY) / 8,
      });
    }
    if (Math.abs(meanX) >= 12) {
      const magnitude = Math.round(Math.abs(meanX));
      const direction = meanX > 0 ? '偏右' : '偏左';
      candidates.push({
        timeMs: t,
        windowStartMs: Math.round(Math.max(0, t - 1000)),
        windowEndMs: Math.round(Math.min(durationMs, t + 1000)),
        kind: 'lateral_shift',
        bodyPart: 'center_of_mass',
        magnitude,
        unit: '%',
        direction,
        summary: `水平重心比老師${direction}約 ${magnitude}%`,
        severity: Math.abs(meanX) / 12,
      });
    }
  }
  return selectTopHotspots(candidates, options);
}

/**
 * 將小尺寸 RGBA 畫面轉為 Rec.601 灰階陣列，供本機動態輪廓差分使用。
 * @param {ArrayLike<number>} rgba
 * @param {number} width
 * @param {number} height
 * @returns {Float32Array}
 */
export function computeGridLuma(rgba, width, height) {
  const count = width * height;
  const luma = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    luma[i] = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
  }
  return luma;
}

/**
 * 計算相鄰兩格灰階畫面的動態能量與活動輪廓重心（低於雜訊門檻回傳 null）。
 * @param {ArrayLike<number>} prevLuma
 * @param {ArrayLike<number>} currLuma
 * @param {number} width
 * @param {number} height
 * @returns {{energy:number,centroidX:number|null,centroidY:number|null}}
 */
export function summarizeSilhouetteStep(prevLuma, currLuma, width, height) {
  const count = width * height;
  if (count <= 0 || prevLuma.length < count || currLuma.length < count) {
    return { energy: 0, centroidX: null, centroidY: null };
  }
  let total = 0, weighted = 0, sumX = 0, sumY = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const diff = Math.abs(currLuma[idx] - prevLuma[idx]);
      total += diff;
      // 忽略小於 6 階灰階的編碼微閃爍，避免靜止背景拉偏動態重心。
      if (diff >= 6) {
        weighted += diff;
        sumX += diff * ((x + 0.5) / width);
        sumY += diff * ((y + 0.5) / height);
      }
    }
  }
  const energy = total / count;
  if (weighted < count * 2) return { energy, centroidX: null, centroidY: null };
  return { energy, centroidX: sumX / weighted, centroidY: sumY / weighted };
}

/**
 * 從已對齊共同時間線的動態輪廓能量與重心曲線偵測 Top-3 客觀差異熱點。
 * @param {MotionProfileSample[]} refProfile
 * @param {MotionProfileSample[]} selfProfile
 * @param {{maxHotspots?:number,nmsGapMs?:number}} [options]
 * @returns {DiffHotspot[]}
 */
export function detectProfileDiffHotspots(refProfile, selfProfile, options = {}) {
  const length = Math.min(refProfile.length, selfProfile.length);
  if (length < 6) return [];
  const commonStart = refProfile[0].timeMs;
  const commonEnd = refProfile[length - 1].timeMs;
  const duration = commonEnd - commonStart;
  if (duration < 1500) return [];
  const hopMs = Math.max(50, Math.round(duration / Math.max(1, length - 1)));

  const refActive = refProfile.slice(0, length).map(s => s.energy).filter(v => v >= 1);
  const selfActive = selfProfile.slice(0, length).map(s => s.energy).filter(v => v >= 1);
  // 用各自第 90 百分位動態能量正規化，消除兩支影片整體亮度與對比差異。
  const refScale = percentile(refActive, 0.9);
  const selfScale = percentile(selfActive, 0.9);
  if (!refScale && !selfScale) return [];

  const refNorm = new Float64Array(length);
  const selfNorm = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    refNorm[i] = refScale ? refProfile[i].energy / refScale : 0;
    selfNorm[i] = selfScale ? selfProfile[i].energy / selfScale : 0;
  }

  // 動態能量曲線較易受單次大動作影響，要求至少 0.70 相關係數才回報局部時間差。
  const candidates = collectLocalLagCandidates(refNorm, selfNorm, hopMs, commonStart, commonEnd, 0.7, 0.08, Math.max(100, hopMs));
  const evalWindow = Math.max(2, Math.round(400 / hopMs));
  for (let i = 0; i < length; i++) {
    const lo = Math.max(0, i - Math.floor(evalWindow / 2));
    const hi = Math.min(length, lo + evalWindow);
    const t = Math.round(refProfile[i].timeMs);

    let energyDiffSum = 0;
    /** @type {number[]} */
    const cyDiffs = [];
    for (let k = lo; k < hi; k++) {
      energyDiffSum += (selfNorm[k] - refNorm[k]) * 100;
      const rc = refProfile[k].centroidY, sc = selfProfile[k].centroidY;
      if (rc !== null && sc !== null) cyDiffs.push((rc - sc) * 100);
    }
    const meanEnergyDiff = energyDiffSum / (hi - lo);
    if (Math.abs(meanEnergyDiff) >= 45) {
      const magnitude = Math.min(200, Math.round(Math.abs(meanEnergyDiff)));
      const direction = meanEnergyDiff > 0 ? '幅值較大' : '幅值較小';
      candidates.push({
        timeMs: t,
        windowStartMs: Math.round(Math.max(commonStart, t - 1000)),
        windowEndMs: Math.round(Math.min(commonEnd, t + 1000)),
        kind: 'motion_energy',
        bodyPart: 'full_body',
        magnitude,
        unit: '%',
        direction,
        summary: `動作幅度比老師${meanEnergyDiff > 0 ? '大' : '小'}約 ${magnitude}%`,
        severity: Math.abs(meanEnergyDiff) / 45,
      });
    }
    if (cyDiffs.length >= 2) {
      const meanCyDiff = cyDiffs.reduce((a, b) => a + b, 0) / cyDiffs.length;
      if (Math.abs(meanCyDiff) >= 12) {
        const magnitude = Math.round(Math.abs(meanCyDiff));
        const direction = meanCyDiff > 0 ? '偏高' : '偏低';
        candidates.push({
          timeMs: t,
          windowStartMs: Math.round(Math.max(commonStart, t - 1000)),
          windowEndMs: Math.round(Math.min(commonEnd, t + 1000)),
          kind: 'center_height',
          bodyPart: 'center_of_mass',
          magnitude,
          unit: '%',
          direction,
          summary: `動態重心比老師${direction}約 ${magnitude}%`,
          severity: Math.abs(meanCyDiff) / 12,
        });
      }
    }
  }
  return selectTopHotspots(candidates, options);
}
