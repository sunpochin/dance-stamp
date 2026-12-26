/* 檔案用途：第三波 AI-Native 功能原型（自動 8 拍切片、時間不變手勢遙控、以舞找舞指紋檢索、第 1 vs 5 回客觀進步對照）。所在層：scripts/qa/ai-native。主要關聯：run-mve6-wave3.ts、wave3DanceAiMve.test.ts。 */
import type { LandmarkPoint, PoseFrame } from './dance-semantic-ir.ts';

export interface EightCountSegment {
  index: number;
  startMs: number;
  endMs: number;
  label: string;
}

export interface EightCountSegmentation {
  detected: boolean;
  danceStartMs: number | null;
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
 * 若整段皆未達開跳門檻（純說話影片），回傳 detected=false 與空切片陣列，避免誤切講解段。
 */
export function segmentEightCounts(
  audioEnergy: ArrayLike<number>,
  motionEnergy: ArrayLike<number>,
  hopMs: number,
  bpm: number,
): EightCountSegmentation {
  if (!Number.isFinite(hopMs) || hopMs <= 0) throw new Error('hopMs 必須為正有限數。');
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) {
    return { detected: false, danceStartMs: null, eightCountDurationMs: 0, segments: [] };
  }
  const n = Math.min(audioEnergy.length, motionEnergy.length);
  const eightCountDurationMs = Math.round((8 * 60_000) / bpm);
  if (n < 4) {
    return { detected: false, danceStartMs: null, eightCountDurationMs, segments: [] };
  }

  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(audioEnergy[i]) || !Number.isFinite(motionEnergy[i])) {
      throw new Error('音訊或動作能量陣列包含非有限值。');
    }
  }

  const win = Math.max(3, Math.round(500 / hopMs));
  let danceStartIdx: number | null = null;

  for (let i = 0; i + win <= n; i++) {
    let aSum = 0, mSum = 0;
    for (let k = i; k < i + win; k++) {
      aSum += audioEnergy[k];
      mSum += motionEnergy[k];
    }
    if (aSum / win >= 0.35 && mSum / win >= 0.35) {
      // 確認進入持續跳舞視窗後，取視窗內第一個雙能量同步越檻幀作為精確起跳時間，避免提早半個視窗。
      let onset = i;
      for (let k = i; k < i + win; k++) {
        if (audioEnergy[k] >= 0.35 && motionEnergy[k] >= 0.35) {
          onset = k;
          break;
        }
      }
      danceStartIdx = onset;
      break;
    }
  }

  if (danceStartIdx === null) {
    return { detected: false, danceStartMs: null, eightCountDurationMs, segments: [] };
  }

  const danceStartMs = Math.round(danceStartIdx * hopMs);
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

  return { detected: true, danceStartMs, eightCountDurationMs, segments };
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
 * 免碰手機手勢遙控偵測：以時間歸一化速度 (span/s)、影格斷層重置 (maxGapMs) 與起始錨點半徑上限防止孤立幀、60fps 快速晃動及慢速滑動誤觸。
 */
export function detectHandsFreeGesture(
  frames: PoseFrame[],
  options: {
    minHoldMs?: number;
    maxGapMs?: number;
    maxWristSpeedPerSec?: number;
    maxAnchorDrift?: number;
  } = {},
): GestureDetectionEvent[] {
  const minHoldMs = options.minHoldMs ?? 1500;
  const maxGapMs = options.maxGapMs ?? 400;
  const maxWristSpeedPerSec = options.maxWristSpeedPerSec ?? 0.22;
  const maxAnchorDrift = options.maxAnchorDrift ?? 0.12;
  const events: GestureDetectionEvent[] = [];

  let active: HandsFreeGestureType | null = null;
  let holdStartMs = 0;
  let anchorWrist: { lwX: number; lwY: number; rwX: number; rwY: number } | null = null;
  let triggeredForRun = false;

  const resetTo = (gesture: HandsFreeGestureType | null, frame: PoseFrame) => {
    active = gesture;
    holdStartMs = frame.timeMs;
    triggeredForRun = false;
    const lw = frame.landmarks[15], rw = frame.landmarks[16];
    anchorWrist = gesture && vis(lw) && vis(rw)
      ? { lwX: lw.x, lwY: lw.y, rwX: rw.x, rwY: rw.y }
      : null;
  };

  for (let i = 0; i < frames.length; i++) {
    const curr = frames[i];
    // 非有限時間戳必須同步清空暫存狀態，避免下一幀計算出 NaN 間隔而繞過 maxGapMs 護欄。
    if (!Number.isFinite(curr.timeMs)) {
      resetTo(null, curr);
      continue;
    }
    const gesture = classifyStaticGesture(curr);
    if (!gesture || i === 0 || active !== gesture) {
      resetTo(gesture, curr);
      continue;
    }

    const prev = frames[i - 1];
    const dtMs = curr.timeMs - prev.timeMs;
    // 影格斷層、非有限值或非遞增時間戳視為連續性中斷，必須重新累計靜止秒數。
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > maxGapMs) {
      resetTo(gesture, curr);
      continue;
    }

    const ls = curr.landmarks[11], rs = curr.landmarks[12];
    const la = curr.landmarks[27], ra = curr.landmarks[28];
    const lwA = prev.landmarks[15], rwA = prev.landmarks[16];
    const lwB = curr.landmarks[15], rwB = curr.landmarks[16];
    if (![ls, rs, la, ra, lwA, rwA, lwB, rwB].every(vis) || !anchorWrist) {
      resetTo(null, curr);
      continue;
    }

    const span = Math.max(0.08, Math.abs((la.y + ra.y) / 2 - (ls.y + rs.y) / 2));
    const stepDisp = Math.max(Math.hypot(lwB.x - lwA.x, lwB.y - lwA.y), Math.hypot(rwB.x - rwA.x, rwB.y - rwA.y));
    const speedPerSec = (stepDisp / span) / (dtMs / 1000);
    const anchorDrift = Math.max(
      Math.hypot(lwB.x - anchorWrist.lwX, lwB.y - anchorWrist.lwY),
      Math.hypot(rwB.x - anchorWrist.rwX, rwB.y - anchorWrist.rwY),
    ) / span;

    if (speedPerSec > maxWristSpeedPerSec || anchorDrift > maxAnchorDrift) {
      resetTo(gesture, curr);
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

function jointAngleNorm(a: LandmarkPoint | undefined, b: LandmarkPoint | undefined, c: LandmarkPoint | undefined, aspect: number): number {
  if (!vis(a) || !vis(b) || !vis(c)) return 0.5;
  const bax = (a.x - b.x) * aspect, bay = a.y - b.y;
  const bcx = (c.x - b.x) * aspect, bcy = c.y - b.y;
  const den = Math.hypot(bax, bay) * Math.hypot(bcx, bcy);
  if (den < 1e-6) return 0.5;
  return Math.acos(clamp((bax * bcx + bay * bcy) / den, -1, 1)) / Math.PI;
}

function limbElevationNorm(s: LandmarkPoint | undefined, w: LandmarkPoint | undefined, aspect: number): number {
  if (!vis(s) || !vis(w)) return 0.25;
  const dx = (w.x - s.x) * aspect, dy = w.y - s.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return 0.25;
  return Math.acos(clamp(dy / len, -1, 1)) / Math.PI;
}

/**
 * 抽取平移與縮放不變的 128 維（16 時間格 × 8 幾何特徵）動作指紋，支援長寬比校正，單段 JSON < 4 KB。
 */
export function extractPoseFingerprint(
  id: string,
  label: string,
  frames: PoseFrame[],
  options: { bins?: number; aspectRatio?: number } = {},
): MoveFingerprint {
  const bins = options.bins ?? 16;
  const aspect = options.aspectRatio ?? 1;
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
      acc[0] += limbElevationNorm(lm[11], lm[15], aspect);
      acc[1] += limbElevationNorm(lm[12], lm[16], aspect);
      acc[2] += jointAngleNorm(lm[11], lm[13], lm[15], aspect);
      acc[3] += jointAngleNorm(lm[12], lm[14], lm[16], aspect);
      acc[4] += jointAngleNorm(lm[23], lm[25], lm[27], aspect);
      acc[5] += jointAngleNorm(lm[24], lm[26], lm[28], aspect);
      acc[6] += vis(lm[27]) && vis(lm[28]) ? Math.abs(lm[27].x - lm[28].x) * aspect / bodySpan : 0.2;
      acc[7] += vis(lm[15]) && vis(lm[16]) ? Math.abs(lm[15].x - lm[16].x) * aspect / bodySpan : 0.3;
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
  if (a.length !== b.length) throw new Error(`指紋維度不一致：${a.length} !== ${b.length}`);
  const n = a.length;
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
  const limit = Math.max(0, Math.floor(topK));
  if (limit === 0) return [];
  return library
    .map(item => ({
      id: item.id,
      label: item.label,
      similarity: Number(cosineCentered(query.vector, item.vector).toFixed(4)),
    }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

/**
 * 第 1 回 vs 第 N 回客觀進步對照：以絕對值比較延遲收斂，並將 80ms 作為研究原型換速門檻（非同步品質閘門），絕不產出主觀評分。
 */
export function comparePracticeProgress(attempts: PracticeAttemptSummary[]): ProgressComparison {
  if (!attempts.length) throw new Error('至少需要一筆練習回合紀錄。');
  for (const item of attempts) {
    if (!Number.isFinite(item.meanLagMs) || !Number.isFinite(item.hotspotCount) || !Number.isSafeInteger(item.attemptIndex)) {
      throw new Error('練習回合資料包含無效數值。');
    }
  }
  const sorted = [...attempts].sort((a, b) => a.attemptIndex - b.attemptIndex);
  const first = sorted[0];
  const latest = sorted[sorted.length - 1];
  const absFirst = Math.abs(first.meanLagMs);
  const absLatest = Math.abs(latest.meanLagMs);
  const lagReductionMs = Math.round(absFirst - absLatest);
  const hotspotDelta = first.hotspotCount - latest.hotspotCount;

  let suggestedNextRate: 0.75 | 1 | null = null;
  if (sorted.length >= 2) {
    const prev = sorted[sorted.length - 2];
    if (prev.rate === latest.rate && Math.abs(prev.meanLagMs) < 80 && absLatest < 80) {
      if (latest.rate === 0.5) suggestedNextRate = 0.75;
      else if (latest.rate === 0.75) suggestedNextRate = 1;
    }
  }

  let summary: string;
  if (sorted.length === 1) {
    summary = `第 ${first.attemptIndex} 回紀錄：平均動作延遲誤差 ${absFirst} ms，可於後續回合比較收斂趨勢。`;
  } else if (lagReductionMs >= 0) {
    summary = `第 ${first.attemptIndex} 回 → 第 ${latest.attemptIndex} 回：平均時間誤差從 ${absFirst} ms 縮短到 ${absLatest} ms（改善 ${lagReductionMs} ms）。`;
  } else {
    summary = `第 ${first.attemptIndex} 回 → 第 ${latest.attemptIndex} 回：平均時間誤差為 ${absLatest} ms（較首回多 ${Math.abs(lagReductionMs)} ms）。`;
  }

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
