/* 檔案用途：第三波 AI-Native 功能原型（自動 8 拍切片、1.5 秒靜止手勢遙控、以舞找舞指紋檢索、第 1 vs 5 回客觀進步對照）。所在層：scripts/qa/ai-native。主要關聯：run-mve6-wave3.ts、wave3DanceAiMve.test.ts。 */
import type { LandmarkPoint, PoseFrame } from './dance-semantic-ir.ts';

export interface EightCountSegment {
  index: number;
  startMs: number;
  endMs: number;
  label: string;
}

export interface EightCountSegmentation {
  danceStartMs: number;
  eightCountDurationMs: number;
  segments: EightCountSegment[];
}

export type HandsFreeGestureType = 'raise_right_hand' | 'arms_cross_overhead' | 'hands_on_hips';

export interface GestureDetectionEvent {
  gesture: HandsFreeGestureType;
  triggeredAtMs: number;
  holdDurationMs: number;
}

export interface MoveFingerprint {
  id: string;
  label: string;
  vector: number[];
  byteSize: number;
}

export interface PracticeAttemptSummary {
  attemptIndex: number;
  rate: 0.5 | 0.75 | 1;
  meanLagMs: number;
  hotspotCount: number;
}

export interface ProgressComparison {
  firstAttemptIndex: number;
  latestAttemptIndex: number;
  firstLagMs: number;
  latestLagMs: number;
  lagReductionMs: number;
  hotspotDelta: number;
  suggestedNextRate: 0.75 | 1 | null;
  summary: string;
}

const MIN_VIS = 0.3;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const vis = (p: LandmarkPoint | undefined): p is LandmarkPoint => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.visibility ?? 1) >= MIN_VIS;

/**
 * 結合音訊與骨架動作雙重能量門檻跳過老師講解段，並依 BPM 切出 8 拍練習區間。
 */
export function segmentEightCounts(
  audioEnergy: ArrayLike<number>,
  motionEnergy: ArrayLike<number>,
  hopMs: number,
  bpm: number,
): EightCountSegmentation {
  const n = Math.min(audioEnergy.length, motionEnergy.length);
  const eightCountDurationMs = Math.round((8 * 60_000) / bpm);
  if (n < 4 || !Number.isFinite(bpm) || bpm < 20 || bpm > 300) {
    return { danceStartMs: 0, eightCountDurationMs: 0, segments: [] };
  }

  const win = Math.max(3, Math.round(500 / hopMs));
  let danceStartIdx = 0;
  let found = false;

  for (let i = 0; i + win <= n; i++) {
    let aSum = 0, mSum = 0;
    for (let k = i; k < i + win; k++) {
      aSum += audioEnergy[k];
      mSum += motionEnergy[k];
    }
    // 只有當音樂響起且舞者開始持續移動（排除講解期靜止說話）才認定開跳。
    if (aSum / win >= 0.35 && mSum / win >= 0.35) {
      danceStartIdx = i;
      found = true;
      break;
    }
  }

  const danceStartMs = found ? Math.round(danceStartIdx * hopMs) : 0;
  const totalMs = Math.round(n * hopMs);
  const segments: EightCountSegment[] = [];

  for (let cursor = danceStartMs, idx = 1; cursor + 1500 <= totalMs; cursor += eightCountDurationMs, idx++) {
    const endMs = Math.min(totalMs, cursor + eightCountDurationMs);
    segments.push({
      index: idx,
      startMs: cursor,
      endMs,
      label: `第 ${idx} 個 8 拍`,
    });
  }

  return { danceStartMs, eightCountDurationMs, segments };
}

function classifyStaticGesture(frame: PoseFrame): HandsFreeGestureType | null {
  const ls = frame.landmarks[11], rs = frame.landmarks[12];
  const le = frame.landmarks[13], re = frame.landmarks[14];
  const lw = frame.landmarks[15], rw = frame.landmarks[16];
  const lh = frame.landmarks[23], rh = frame.landmarks[24];
  const la = frame.landmarks[27], ra = frame.landmarks[28];
  if (![ls, rs, le, re, lw, rw, lh, rh, la, ra].every(vis)) return null;

  const shoulderY = (ls.y + rs.y) / 2;
  const ankleY = (la.y + ra.y) / 2;
  const span = Math.abs(ankleY - shoulderY);
  if (span < 0.08) return null;

  const rightHigh = rw.y < rs.y - 0.14 * span;
  const leftHigh = lw.y < ls.y - 0.14 * span;
  const leftLow = lw.y > ls.y + 0.04 * span;

  if (rightHigh && leftHigh && Math.abs(lw.x - rw.x) < 0.25 * span) {
    return 'arms_cross_overhead';
  }
  if (rightHigh && leftLow) {
    return 'raise_right_hand';
  }

  const nearLeftHip = Math.hypot(lw.x - lh.x, lw.y - lh.y) < 0.22 * span;
  const nearRightHip = Math.hypot(rw.x - rh.x, rw.y - rh.y) < 0.22 * span;
  const elbowsFlared = Math.abs(le.x - re.x) > Math.abs(ls.x - rs.x) * 1.15;
  if (nearLeftHip && nearRightHip && elbowsFlared) {
    return 'hands_on_hips';
  }
  return null;
}

/**
 * 免碰手機手勢遙控偵測：必須靜止維持 >= minHoldMs（預設 1500ms）才觸發，避免正常跳舞甩手誤觸。
 */
export function detectHandsFreeGesture(
  frames: PoseFrame[],
  options: { minHoldMs?: number; maxWristStepNorm?: number } = {},
): GestureDetectionEvent[] {
  const minHoldMs = options.minHoldMs ?? 1500;
  const maxWristStepNorm = options.maxWristStepNorm ?? 0.025;
  const events: GestureDetectionEvent[] = [];

  let active: HandsFreeGestureType | null = null;
  let holdStartMs = 0;
  let triggeredForRun = false;

  for (let i = 0; i < frames.length; i++) {
    const curr = frames[i];
    const gesture = classifyStaticGesture(curr);
    let steady = true;

    if (i > 0 && gesture && active === gesture) {
      const prev = frames[i - 1];
      const ls = curr.landmarks[11], rs = curr.landmarks[12];
      const la = curr.landmarks[27], ra = curr.landmarks[28];
      const lwA = prev.landmarks[15], rwA = prev.landmarks[16];
      const lwB = curr.landmarks[15], rwB = curr.landmarks[16];
      if (vis(ls) && vis(rs) && vis(la) && vis(ra) && vis(lwA) && vis(rwA) && vis(lwB) && vis(rwB)) {
        const span = Math.max(0.08, Math.abs((la.y + ra.y) / 2 - (ls.y + rs.y) / 2));
        const move = Math.max(Math.hypot(lwB.x - lwA.x, lwB.y - lwA.y), Math.hypot(rwB.x - rwA.x, rwB.y - rwA.y)) / span;
        if (move > maxWristStepNorm) steady = false;
      }
    }

    if (!gesture || gesture !== active || !steady) {
      active = gesture;
      holdStartMs = curr.timeMs;
      triggeredForRun = false;
      continue;
    }

    const held = curr.timeMs - holdStartMs;
    if (!triggeredForRun && held >= minHoldMs) {
      events.push({ gesture, triggeredAtMs: Math.round(curr.timeMs), holdDurationMs: Math.round(held) });
      triggeredForRun = true;
    }
  }
  return events;
}

function jointAngleNorm(a: LandmarkPoint | undefined, b: LandmarkPoint | undefined, c: LandmarkPoint | undefined): number {
  if (!vis(a) || !vis(b) || !vis(c)) return 0.5;
  const bax = a.x - b.x, bay = a.y - b.y;
  const bcx = c.x - b.x, bcy = c.y - b.y;
  const den = Math.hypot(bax, bay) * Math.hypot(bcx, bcy);
  if (den < 1e-6) return 0.5;
  return Math.acos(clamp((bax * bcx + bay * bcy) / den, -1, 1)) / Math.PI;
}

function limbElevationNorm(s: LandmarkPoint | undefined, w: LandmarkPoint | undefined): number {
  if (!vis(s) || !vis(w)) return 0.25;
  const dx = w.x - s.x, dy = w.y - s.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return 0.25;
  return Math.acos(clamp(dy / len, -1, 1)) / Math.PI;
}

/**
 * 抽取平移與縮放不變的 128 維（16 時間格 × 8 幾何特徵）動作指紋，單段 JSON < 4 KB。
 */
export function extractPoseFingerprint(id: string, label: string, frames: PoseFrame[], bins = 16): MoveFingerprint {
  const featsPerBin = 8;
  const vector = new Array<number>(bins * featsPerBin).fill(0);
  if (!frames.length) {
    return { id, label, vector, byteSize: 0 };
  }

  const start = frames[0].timeMs;
  const spanMs = Math.max(1, frames[frames.length - 1].timeMs - start);

  for (let b = 0; b < bins; b++) {
    const tLo = start + (b / bins) * spanMs;
    const tHi = start + ((b + 1) / bins) * spanMs;
    const slice = frames.filter(f => f.timeMs >= tLo && (b === bins - 1 ? f.timeMs <= tHi : f.timeMs < tHi));
    const bucket = slice.length ? slice : [frames[Math.min(frames.length - 1, Math.floor((b / bins) * frames.length))]];

    const acc = new Array<number>(featsPerBin).fill(0);
    for (const f of bucket) {
      const lm = f.landmarks;
      const bodySpan = vis(lm[11]) && vis(lm[12]) && vis(lm[27]) && vis(lm[28])
        ? Math.max(0.08, Math.abs((lm[27].y + lm[28].y) / 2 - (lm[11].y + lm[12].y) / 2))
        : 0.5;
      acc[0] += limbElevationNorm(lm[11], lm[15]);
      acc[1] += limbElevationNorm(lm[12], lm[16]);
      acc[2] += jointAngleNorm(lm[11], lm[13], lm[15]);
      acc[3] += jointAngleNorm(lm[12], lm[14], lm[16]);
      acc[4] += jointAngleNorm(lm[23], lm[25], lm[27]);
      acc[5] += jointAngleNorm(lm[24], lm[26], lm[28]);
      acc[6] += vis(lm[27]) && vis(lm[28]) ? Math.abs(lm[27].x - lm[28].x) / bodySpan : 0.2;
      acc[7] += vis(lm[15]) && vis(lm[16]) ? Math.abs(lm[15].x - lm[16].x) / bodySpan : 0.3;
    }
    for (let k = 0; k < featsPerBin; k++) {
      vector[b * featsPerBin + k] = Number((acc[k] / bucket.length).toFixed(4));
    }
  }

  const base = { id, label, vector };
  const byteSize = new TextEncoder().encode(JSON.stringify(base)).length;
  return { ...base, byteSize };
}

function cosineCentered(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  const meanA = a.reduce((s, v) => s + v, 0) / n;
  const meanB = b.reduce((s, v) => s + v, 0) / n;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    dot += da * db;
    normA += da * da;
    normB += db * db;
  }
  const den = Math.sqrt(normA * normB);
  return den > 1e-9 ? dot / den : 0;
}

/**
 * 純本機以舞找舞：計算動作指紋的中心化餘弦相似度並回傳 Top-K 最相似片段。
 */
export function searchSimilarMoves(
  query: MoveFingerprint,
  library: MoveFingerprint[],
  topK = 3,
): Array<{ id: string; label: string; similarity: number }> {
  return library
    .map(item => ({
      id: item.id,
      label: item.label,
      similarity: Number(cosineCentered(query.vector, item.vector).toFixed(4)),
    }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topK);
}

/**
 * 第 1 回 vs 第 N 回客觀進步對照：僅回報延遲與差異事件變化，絕不產出主觀評分。
 */
export function comparePracticeProgress(attempts: PracticeAttemptSummary[]): ProgressComparison {
  if (!attempts.length) throw new Error('至少需要一筆練習回合紀錄。');
  const first = attempts[0];
  const latest = attempts[attempts.length - 1];
  const lagReductionMs = Math.round(first.meanLagMs - latest.meanLagMs);
  const hotspotDelta = first.hotspotCount - latest.hotspotCount;

  let suggestedNextRate: 0.75 | 1 | null = null;
  if (attempts.length >= 2) {
    const prev = attempts[attempts.length - 2];
    if (prev.rate === latest.rate && prev.meanLagMs < 80 && latest.meanLagMs < 80) {
      if (latest.rate === 0.5) suggestedNextRate = 0.75;
      else if (latest.rate === 0.75) suggestedNextRate = 1;
    }
  }

  const summary = lagReductionMs >= 0
    ? `第 ${first.attemptIndex} 回 → 第 ${latest.attemptIndex} 回：平均動作延遲從 ${first.meanLagMs} ms 縮短到 ${latest.meanLagMs} ms（改善 ${lagReductionMs} ms）。`
    : `第 ${first.attemptIndex} 回 → 第 ${latest.attemptIndex} 回：平均動作延遲為 ${latest.meanLagMs} ms（較首回多 ${Math.abs(lagReductionMs)} ms）。`;

  return {
    firstAttemptIndex: first.attemptIndex,
    latestAttemptIndex: latest.attemptIndex,
    firstLagMs: first.meanLagMs,
    latestLagMs: latest.meanLagMs,
    lagReductionMs,
    hotspotDelta,
    suggestedNextRate,
    summary,
  };
}
