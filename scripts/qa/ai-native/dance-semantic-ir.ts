/* 檔案用途：從 33 點骨架序列計算閉式等高疊影對齊、無聲動作對時與 Top-3 客觀差異熱點（MVE-3）。所在層：scripts/qa/ai-native。主要關聯：run-mve3-semantic.ts、danceSemanticIrMve.test.ts、web/comparison-renderer.js。 */

export interface LandmarkPoint {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export interface PoseFrame {
  timeMs: number;
  landmarks: LandmarkPoint[];
}

export interface OverlayAlignmentOptions {
  refAspect?: number;
  selfAspect?: number;
  canvasAspect?: number;
  referenceMirror?: boolean;
  selfMirror?: boolean;
}

export interface AutoOverlayAlignment {
  scale: number;
  x: number;
  y: number;
  refBodySpan: number | null;
  selfBodySpan: number | null;
  validRefFrames: number;
  validSelfFrames: number;
  confident: boolean;
}

export interface MotionSyncResult {
  offsetMs: number;
  correlation: number;
  confidenceRatio: number;
  confident: boolean;
  elapsedMs: number;
}

export type HotspotKind = 'timing_lag' | 'limb_angle' | 'center_height';
export type BodyPart = 'full_body' | 'left_arm' | 'right_arm' | 'center_of_mass';

export interface DiffHotspot {
  id: string;
  timeMs: number;
  windowStartMs: number;
  windowEndMs: number;
  kind: HotspotKind;
  bodyPart: BodyPart;
  magnitude: number;
  unit: 'ms' | 'deg' | '%';
  direction: string;
  summary: string;
}

export interface DanceSemanticIR {
  schemaVersion: 1;
  clipStartMs: number;
  durationMs: number;
  overlayAlignment: AutoOverlayAlignment;
  motionSync: MotionSyncResult;
  hotspots: DiffHotspot[];
  serializedBytes: number;
}

const KEY_JOINTS = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
const MIN_VIS = 0.3;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isVisible(pt: LandmarkPoint | undefined): pt is LandmarkPoint {
  return !!pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) && (pt.visibility ?? 1) >= MIN_VIS;
}

function assertSortedFrames(frames: PoseFrame[], label: string): void {
  for (let i = 0; i < frames.length; i++) {
    if (!Number.isFinite(frames[i].timeMs)) throw new Error(`${label} 包含非有限時間戳`);
    if (i > 0 && frames[i].timeMs < frames[i - 1].timeMs) throw new Error(`${label} 時間戳必須遞增排序`);
  }
}

function containScaleRatios(sourceAspect: number, canvasAspect: number): { rwRatio: number; rhRatio: number } {
  // 與 web/timeline.js contain(width, height, boxWidth, boxHeight) 相同：在目標畫布內等比填滿長邊。
  if (sourceAspect >= canvasAspect) {
    return { rwRatio: 1, rhRatio: canvasAspect / sourceAspect };
  }
  return { rwRatio: sourceAspect / canvasAspect, rhRatio: 1 };
}

function frameGeometry(frame: PoseFrame): { bodySpan: number; hipX: number; hipY: number } | null {
  const ls = frame.landmarks[11], rs = frame.landmarks[12];
  const lh = frame.landmarks[23], rh = frame.landmarks[24];
  const la = frame.landmarks[27], ra = frame.landmarks[28];
  if (!isVisible(ls) || !isVisible(rs) || !isVisible(lh) || !isVisible(rh) || !isVisible(la) || !isVisible(ra)) {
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

/**
 * 閉式反解疊影等高與重心對齊參數，嚴格匹配 web/comparison-renderer.js drawLayer 的中心縮放／鏡像／contain 語意。
 */
export function computeAutoOverlayAlignment(
  refFrames: PoseFrame[],
  selfFrames: PoseFrame[],
  options: OverlayAlignmentOptions = {},
): AutoOverlayAlignment {
  const refGeos = refFrames.map(frameGeometry).filter((g): g is NonNullable<typeof g> => g !== null);
  const selfGeos = selfFrames.map(frameGeometry).filter((g): g is NonNullable<typeof g> => g !== null);

  const refBodySpan = median(refGeos.map(g => g.bodySpan));
  const selfBodySpan = median(selfGeos.map(g => g.bodySpan));
  const refHipX = median(refGeos.map(g => g.hipX));
  const refHipY = median(refGeos.map(g => g.hipY));
  const selfHipX = median(selfGeos.map(g => g.hipX));
  const selfHipY = median(selfGeos.map(g => g.hipY));

  if (
    refBodySpan === null || selfBodySpan === null
    || refHipX === null || refHipY === null || selfHipX === null || selfHipY === null
    || refGeos.length < 3 || selfGeos.length < 3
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
    };
  }

  const canvasAspect = options.canvasAspect ?? 16 / 9;
  const refAspect = options.refAspect ?? canvasAspect;
  const selfAspect = options.selfAspect ?? canvasAspect;
  if (![canvasAspect, refAspect, selfAspect].every(v => Number.isFinite(v) && v > 0)) {
    throw new Error('長寬比必須為正有限數。');
  }
  const refRect = containScaleRatios(refAspect, canvasAspect);
  const selfRect = containScaleRatios(selfAspect, canvasAspect);
  const refSign = options.referenceMirror ? -1 : 1;
  const selfSign = options.selfMirror ? -1 : 1;

  // drawLayer 先平移 (width/2 + x*width, height/2 + y*height) 再以影像中心縮放與鏡像：
  // X/W = 0.5 + x + scale * sign * (u - 0.5) * rwRatio，因此必須用中心差乘上 scale 與各自 contain 比例反解。
  const rawScale = (refBodySpan * refRect.rhRatio) / (selfBodySpan * selfRect.rhRatio);
  const scaleNum = clamp(rawScale, 0.25, 4.0);
  const rawX = refSign * (refHipX - 0.5) * refRect.rwRatio - scaleNum * selfSign * (selfHipX - 0.5) * selfRect.rwRatio;
  const rawY = (refHipY - 0.5) * refRect.rhRatio - scaleNum * (selfHipY - 0.5) * selfRect.rhRatio;

  return {
    scale: Number(scaleNum.toFixed(4)),
    x: Number(clamp(rawX, -2.0, 2.0).toFixed(4)),
    y: Number(clamp(rawY, -2.0, 2.0).toFixed(4)),
    refBodySpan: Number(refBodySpan.toFixed(4)),
    selfBodySpan: Number(selfBodySpan.toFixed(4)),
    validRefFrames: refGeos.length,
    validSelfFrames: selfGeos.length,
    confident: true,
  };
}

function interpolatePose(frames: PoseFrame[], timeMs: number): PoseFrame | null {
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
  const landmarks: LandmarkPoint[] = new Array(count);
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

function motionEnvelope(frames: PoseFrame[], hopMs: number): Float64Array {
  if (frames.length < 4) return new Float64Array(0);
  const start = frames[0].timeMs;
  const end = frames[frames.length - 1].timeMs;
  const count = Math.floor((end - start) / hopMs) + 1;
  if (count < 4) return new Float64Array(0);

  const sampled: PoseFrame[] = [];
  const spans: number[] = [];
  for (let i = 0; i < count; i++) {
    const frame = interpolatePose(frames, start + i * hopMs);
    if (!frame) continue;
    sampled.push(frame);
    const geo = frameGeometry(frame);
    if (geo) spans.push(geo.bodySpan);
  }
  const normSpan = median(spans) ?? 0.5;
  const env = new Float64Array(sampled.length);

  for (let i = 1; i < sampled.length; i++) {
    const prev = sampled[i - 1], curr = sampled[i];
    let energy = 0, used = 0;
    for (const idx of KEY_JOINTS) {
      const pa = prev.landmarks[idx], pb = curr.landmarks[idx];
      if (!isVisible(pa) || !isVisible(pb)) continue;
      energy += Math.hypot(pb.x - pa.x, pb.y - pa.y) / normSpan;
      used++;
    }
    env[i] = used > 0 ? energy / used : 0;
  }
  return env;
}

function pearsonAtLag(refEnv: Float64Array, selfEnv: Float64Array, lag: number): number {
  const iStart = Math.max(0, -lag);
  const iEnd = Math.min(refEnv.length, selfEnv.length - lag);
  const n = iEnd - iStart;
  if (n < 10) return 0;

  let sumR = 0, sumS = 0;
  for (let i = iStart; i < iEnd; i++) {
    sumR += refEnv[i];
    sumS += selfEnv[i + lag];
  }
  const meanR = sumR / n, meanS = sumS / n;
  let num = 0, dR = 0, dS = 0;
  for (let i = iStart; i < iEnd; i++) {
    const dr = refEnv[i] - meanR;
    const ds = selfEnv[i + lag] - meanS;
    num += dr * ds;
    dR += dr * dr;
    dS += ds * ds;
  }
  const den = Math.sqrt(dR * dS);
  return den > 1e-9 ? num / den : 0;
}

/**
 * 無聲或強回音場景的兜底對時：透過骨架關節運動速度包絡計算時間偏移。
 * 明確納入兩支影片起始時間戳差 (selfStart - refStart)，回傳符合 t_self = t_ref + offsetMs 的偏移值。
 */
export function alignPosesByMotion(
  refFrames: PoseFrame[],
  selfFrames: PoseFrame[],
  options: { hopMs?: number; maxOffsetMs?: number } = {},
): MotionSyncResult {
  const began = performance.now();
  const hopMs = options.hopMs ?? 50;
  const maxOffsetMs = options.maxOffsetMs ?? 8000;
  if (!Number.isFinite(hopMs) || hopMs <= 0) throw new Error('hopMs 必須為正有限數。');
  if (!Number.isFinite(maxOffsetMs) || maxOffsetMs < 0) throw new Error('maxOffsetMs 必須為非負有限數。');
  assertSortedFrames(refFrames, 'refFrames');
  assertSortedFrames(selfFrames, 'selfFrames');

  const refEnv = motionEnvelope(refFrames, hopMs);
  const selfEnv = motionEnvelope(selfFrames, hopMs);
  const minOverlap = Math.max(Math.round(2000 / hopMs), Math.floor(Math.min(refEnv.length, selfEnv.length) * 0.4));

  if (refEnv.length < minOverlap || selfEnv.length < minOverlap) {
    return { offsetMs: 0, correlation: 0, confidenceRatio: 0, confident: false, elapsedMs: Number((performance.now() - began).toFixed(3)) };
  }

  const startDeltaMs = selfFrames[0].timeMs - refFrames[0].timeMs;
  const minLag = Math.max(-(refEnv.length - minOverlap), Math.round((-maxOffsetMs - startDeltaMs) / hopMs));
  const maxLag = Math.min(selfEnv.length - minOverlap, Math.round((maxOffsetMs - startDeltaMs) / hopMs));
  if (maxLag < minLag) {
    return { offsetMs: 0, correlation: 0, confidenceRatio: 0, confident: false, elapsedMs: Number((performance.now() - began).toFixed(3)) };
  }

  const lags: number[] = [];
  const scores: number[] = [];
  let bestIdx = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const corr = pearsonAtLag(refEnv, selfEnv, lag);
    const idx = lags.length;
    lags.push(lag);
    scores.push(corr);
    if (corr > scores[bestIdx]) bestIdx = idx;
  }

  const bestScore = scores[bestIdx] ?? 0;
  const bestLag = lags[bestIdx] ?? 0;

  let subLag = bestLag;
  if (bestIdx > 0 && bestIdx < scores.length - 1) {
    const left = scores[bestIdx - 1], center = scores[bestIdx], right = scores[bestIdx + 1];
    const denom = left - 2 * center + right;
    if (Math.abs(denom) > 1e-9) {
      subLag += clamp(0.5 * (left - right) / denom, -0.5, 0.5);
    }
  }

  const exclusion = Math.max(3, Math.round(350 / hopMs));
  let secondBest = 0;
  for (let i = 0; i < scores.length; i++) {
    if (Math.abs(i - bestIdx) <= exclusion) continue;
    if (scores[i] > secondBest) secondBest = scores[i];
  }
  const confidenceRatio = secondBest > 1e-4 ? bestScore / secondBest : bestScore > 0.35 ? 3 : 0;
  const confident = bestScore >= 0.45 && confidenceRatio >= 1.25;

  return {
    offsetMs: Math.round(startDeltaMs + subLag * hopMs),
    correlation: Number(bestScore.toFixed(4)),
    confidenceRatio: Number(confidenceRatio.toFixed(3)),
    confident,
    elapsedMs: Number((performance.now() - began).toFixed(3)),
  };
}

function armElevationDeg(frame: PoseFrame, side: 'left' | 'right'): number | null {
  const shoulderIdx = side === 'left' ? 11 : 12;
  const wristIdx = side === 'left' ? 15 : 16;
  const s = frame.landmarks[shoulderIdx], w = frame.landmarks[wristIdx];
  if (!isVisible(s) || !isVisible(w)) return null;
  const dx = w.x - s.x, dy = w.y - s.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.02) return null;
  return (Math.acos(clamp(dy / len, -1, 1)) * 180) / Math.PI;
}

interface CandidateHotspot {
  timeMs: number;
  windowStartMs: number;
  windowEndMs: number;
  kind: HotspotKind;
  bodyPart: BodyPart;
  magnitude: number;
  unit: 'ms' | 'deg' | '%';
  direction: string;
  summary: string;
  severity: number;
}

/**
 * 在對齊後共同時間線上計算 Top-3 客觀差異事件；時間統一正規化到示範片段相對時間 [0, durationMs]，完全不產出任何主觀分數。
 */
export function detectDiffHotspots(
  refFrames: PoseFrame[],
  selfFrames: PoseFrame[],
  options: {
    offsetMs?: number;
    hopMs?: number;
    maxHotspots?: number;
    nmsGapMs?: number;
    referenceMirror?: boolean;
    selfMirror?: boolean;
  } = {},
): DiffHotspot[] {
  const hopMs = options.hopMs ?? 50;
  if (!Number.isFinite(hopMs) || hopMs <= 0) throw new Error('hopMs 必須為正有限數。');
  assertSortedFrames(refFrames, 'refFrames');
  assertSortedFrames(selfFrames, 'selfFrames');
  if (refFrames.length < 6 || selfFrames.length < 6) return [];

  const offsetMs = options.offsetMs ?? 0;
  const maxHotspots = options.maxHotspots ?? 3;
  const nmsGapMs = options.nmsGapMs ?? 1500;
  const mirrorSwapped = Boolean(options.referenceMirror) !== Boolean(options.selfMirror);

  const refStart = refFrames[0].timeMs;
  const refEnd = refFrames[refFrames.length - 1].timeMs;
  const commonStart = Math.max(refStart, selfFrames[0].timeMs - offsetMs);
  const commonEnd = Math.min(refEnd, selfFrames[selfFrames.length - 1].timeMs - offsetMs);
  const duration = commonEnd - commonStart;
  if (duration < 1500) return [];

  const relMin = Math.max(0, Math.round(commonStart - refStart));
  const relMax = Math.round(commonEnd - refStart);
  const clampWindow = (centerAbs: number) => {
    const relTime = Math.round(centerAbs - refStart);
    return {
      timeMs: relTime,
      windowStartMs: Math.max(relMin, relTime - 1000),
      windowEndMs: Math.min(relMax, relTime + 1000),
    };
  };

  const steps = Math.floor(duration / hopMs) + 1;
  const refAligned: PoseFrame[] = [];
  const selfAligned: PoseFrame[] = [];
  const refHipYs: number[] = [];
  const selfHipYs: number[] = [];
  const refSpans: number[] = [];
  const selfSpans: number[] = [];

  for (let i = 0; i < steps; i++) {
    const t = commonStart + i * hopMs;
    const rf = interpolatePose(refFrames, t);
    const sf = interpolatePose(selfFrames, t + offsetMs);
    if (!rf || !sf) continue;
    refAligned.push({ ...rf, timeMs: t });
    selfAligned.push({ ...sf, timeMs: t });
    const rg = frameGeometry(rf), sg = frameGeometry(sf);
    if (rg) { refHipYs.push(rg.hipY); refSpans.push(rg.bodySpan); }
    if (sg) { selfHipYs.push(sg.hipY); selfSpans.push(sg.bodySpan); }
  }

  const refBaseHipY = median(refHipYs) ?? 0.5;
  const selfBaseHipY = median(selfHipYs) ?? 0.5;
  const refSpan = median(refSpans) ?? 0.5;
  const selfSpan = median(selfSpans) ?? 0.5;

  const candidates: CandidateHotspot[] = [];
  const lagWindows: Array<{ start: number; end: number; lagMs: number }> = [];

  // 1. 先偵測局部時間延遲（滑動 2.5 秒視窗），後續姿勢差異會先扣除此局部時間差以避免純延遲引發假角度熱點。
  const refSpeed = motionEnvelope(refAligned, hopMs);
  const selfSpeed = motionEnvelope(selfAligned, hopMs);
  const winFrames = Math.round(2500 / hopMs);
  const stepFrames = Math.max(2, Math.round(250 / hopMs));
  const maxLocalLag = Math.round(600 / hopMs);

  for (let start = 0; start + winFrames <= refSpeed.length; start += stepFrames) {
    const end = start + winFrames;
    let bestLag = 0, bestCorr = -1;
    let varR = 0, meanR = 0;
    for (let k = start; k < end; k++) meanR += refSpeed[k];
    meanR /= winFrames;
    for (let k = start; k < end; k++) varR += (refSpeed[k] - meanR) ** 2;
    if (Math.sqrt(varR / winFrames) < 1e-4) continue;

    for (let lag = -maxLocalLag; lag <= maxLocalLag; lag++) {
      let sumR = 0, sumS = 0, n = 0;
      for (let k = start; k < end; k++) {
        const j = k + lag;
        if (j < 0 || j >= selfSpeed.length) continue;
        sumR += refSpeed[k];
        sumS += selfSpeed[j];
        n++;
      }
      if (n < Math.floor(winFrames * 0.7)) continue;
      const mR = sumR / n, mS = sumS / n;
      let num = 0, dR = 0, dS = 0;
      for (let k = start; k < end; k++) {
        const j = k + lag;
        if (j < 0 || j >= selfSpeed.length) continue;
        const a = refSpeed[k] - mR, b = selfSpeed[j] - mS;
        num += a * b; dR += a * a; dS += b * b;
      }
      const corr = num / (Math.sqrt(dR * dS) || 1);
      if (corr > bestCorr) { bestCorr = corr; bestLag = lag; }
    }

    const lagMs = bestLag * hopMs;
    if (bestCorr >= 0.55 && Math.abs(lagMs) >= 100) {
      const centerAbs = commonStart + (start + winFrames / 2) * hopMs;
      const direction = lagMs > 0 ? '晚於老師' : '早於老師';
      const win = clampWindow(centerAbs);
      lagWindows.push({ start: commonStart + start * hopMs, end: commonStart + end * hopMs, lagMs });
      candidates.push({
        ...win,
        kind: 'timing_lag',
        bodyPart: 'full_body',
        magnitude: Math.abs(lagMs),
        unit: 'ms',
        direction,
        summary: `動作時間${direction}約 ${Math.abs(lagMs)} ms`,
        severity: Math.abs(lagMs) / 100,
      });
    }
  }

  // 2. 偵測左右手臂角度差與重心高低差；若處於強烈時間延遲窗內，先對自己骨架做局部時間補償後再比對姿勢。
  const evalWindow = Math.max(3, Math.round(400 / hopMs));
  for (let i = 0; i < refAligned.length; i += Math.max(1, Math.round(150 / hopMs))) {
    const lo = Math.max(0, i - Math.floor(evalWindow / 2));
    const hi = Math.min(refAligned.length, lo + evalWindow);
    const centerAbs = refAligned[i].timeMs;
    const matchedLag = lagWindows.find(w => centerAbs >= w.start && centerAbs <= w.end);
    const localCompMs = matchedLag ? matchedLag.lagMs : 0;

    for (const side of ['left', 'right'] as const) {
      const selfSide: 'left' | 'right' = mirrorSwapped ? (side === 'left' ? 'right' : 'left') : side;
      const diffs: number[] = [];
      for (let k = lo; k < hi; k++) {
        const rf = refAligned[k];
        const sf = localCompMs !== 0 ? interpolatePose(selfFrames, rf.timeMs + offsetMs + localCompMs) : selfAligned[k];
        if (!sf) continue;
        const ra = armElevationDeg(rf, side);
        const sa = armElevationDeg(sf, selfSide);
        if (ra !== null && sa !== null) diffs.push(sa - ra);
      }
      if (diffs.length >= 2) {
        const meanDiff = diffs.reduce((a, b) => a + b, 0) / diffs.length;
        if (Math.abs(meanDiff) >= 18) {
          const armLabel = side === 'left' ? '左臂' : '右臂';
          const direction = meanDiff < 0 ? '低於老師' : '高於老師';
          const win = clampWindow(centerAbs);
          candidates.push({
            ...win,
            kind: 'limb_angle',
            bodyPart: side === 'left' ? 'left_arm' : 'right_arm',
            magnitude: Math.round(Math.abs(meanDiff)),
            unit: 'deg',
            direction,
            summary: `${armLabel}舉幅${direction}約 ${Math.round(Math.abs(meanDiff))}°`,
            severity: Math.abs(meanDiff) / 18,
          });
        }
      }
    }

    const hipDiffs: number[] = [];
    for (let k = lo; k < hi; k++) {
      const rf = refAligned[k];
      const sf = localCompMs !== 0 ? interpolatePose(selfFrames, rf.timeMs + offsetMs + localCompMs) : selfAligned[k];
      if (!sf) continue;
      const rg = frameGeometry(rf), sg = frameGeometry(sf);
      if (!rg || !sg) continue;
      const refRel = (rg.hipY - refBaseHipY) / refSpan;
      const selfRel = (sg.hipY - selfBaseHipY) / selfSpan;
      hipDiffs.push((refRel - selfRel) * 100);
    }
    if (hipDiffs.length >= 2) {
      const meanHipDiff = hipDiffs.reduce((a, b) => a + b, 0) / hipDiffs.length;
      if (Math.abs(meanHipDiff) >= 8) {
        const direction = meanHipDiff > 0 ? '偏高' : '偏低';
        const win = clampWindow(centerAbs);
        candidates.push({
          ...win,
          kind: 'center_height',
          bodyPart: 'center_of_mass',
          magnitude: Math.round(Math.abs(meanHipDiff)),
          unit: '%',
          direction,
          summary: `身體重心比老師${direction}約 ${Math.round(Math.abs(meanHipDiff))}%`,
          severity: Math.abs(meanHipDiff) / 8,
        });
      }
    }
  }

  candidates.sort((a, b) => b.severity - a.severity);
  const selected: DiffHotspot[] = [];
  for (const cand of candidates) {
    if (selected.some(item => Math.abs(item.timeMs - cand.timeMs) < nmsGapMs)) continue;
    selected.push({
      id: `hotspot-${selected.length + 1}`,
      timeMs: cand.timeMs,
      windowStartMs: cand.windowStartMs,
      windowEndMs: cand.windowEndMs,
      kind: cand.kind,
      bodyPart: cand.bodyPart,
      magnitude: cand.magnitude,
      unit: cand.unit,
      direction: cand.direction,
      summary: cand.summary,
    });
    if (selected.length >= maxHotspots) break;
  }

  return selected.sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * 整合單輪對照的閉式疊影、動作對時與客觀差異事件，產出給 GenAI 接地的純 JSON IR。
 */
export function buildDanceSemanticIR(
  refFrames: PoseFrame[],
  selfFrames: PoseFrame[],
  options: {
    offsetMs?: number;
    maxHotspots?: number;
    overlayOptions?: OverlayAlignmentOptions;
  } = {},
): DanceSemanticIR {
  assertSortedFrames(refFrames, 'refFrames');
  assertSortedFrames(selfFrames, 'selfFrames');
  const overlayAlignment = computeAutoOverlayAlignment(refFrames, selfFrames, options.overlayOptions);
  const motionSync = options.offsetMs !== undefined
    ? { offsetMs: options.offsetMs, correlation: 1, confidenceRatio: 3, confident: true, elapsedMs: 0 }
    : alignPosesByMotion(refFrames, selfFrames);
  const effectiveOffset = options.offsetMs ?? (motionSync.confident ? motionSync.offsetMs : 0);
  const hotspots = detectDiffHotspots(refFrames, selfFrames, {
    offsetMs: effectiveOffset,
    maxHotspots: options.maxHotspots ?? 3,
    referenceMirror: options.overlayOptions?.referenceMirror,
    selfMirror: options.overlayOptions?.selfMirror,
  });

  const clipStartMs = refFrames.length ? Math.round(refFrames[0].timeMs) : 0;
  const durationMs = refFrames.length >= 2
    ? Math.max(0, Math.round(refFrames[refFrames.length - 1].timeMs - refFrames[0].timeMs))
    : 0;

  const base = { schemaVersion: 1 as const, clipStartMs, durationMs, overlayAlignment, motionSync, hotspots };
  const serializedBytes = new TextEncoder().encode(JSON.stringify({ ...base, serializedBytes: 0 })).length;
  return { ...base, serializedBytes };
}
