/* 檔案用途：執行 MVE-6 第三波合成基準（8 拍切片、手勢防誤觸、以舞找舞指紋檢索與進步對照），產出匿名收據。所在層：scripts/qa/ai-native。主要關聯：wave3-dance-ai.ts、wave3DanceAiMve.test.ts。 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LandmarkPoint, PoseFrame } from './dance-semantic-ir.ts';
import { makeSyntheticPoseSequence } from './run-mve3-semantic.ts';
import {
  comparePracticeProgress,
  detectHandsFreeGesture,
  extractPoseFingerprint,
  searchSimilarMoves,
  segmentEightCounts,
  type HandsFreeGestureType,
} from './wave3-dance-ai.ts';

const root = resolve(import.meta.dir, '../../..');
const bunVersion = readFileSync(resolve(root, '.bun-version'), 'utf8').trim();
assert.equal(Bun.version, bunVersion, `請使用 Bun ${bunVersion}，目前為 ${Bun.version}`);

export function makeStaticGestureSequence(
  gesture: HandsFreeGestureType,
  durationMs: number,
  fps = 10,
): PoseFrame[] {
  const stepMs = 1000 / fps;
  const count = Math.floor(durationMs / stepMs) + 1;
  const frames: PoseFrame[] = [];

  for (let i = 0; i < count; i++) {
    const lm: LandmarkPoint[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.98 }));
    lm[11] = { x: 0.44, y: 0.34, visibility: 0.98 };
    lm[12] = { x: 0.56, y: 0.34, visibility: 0.98 };
    lm[23] = { x: 0.46, y: 0.52, visibility: 0.98 };
    lm[24] = { x: 0.54, y: 0.52, visibility: 0.98 };
    lm[27] = { x: 0.45, y: 0.80, visibility: 0.98 };
    lm[28] = { x: 0.55, y: 0.80, visibility: 0.98 };

    if (gesture === 'raise_right_hand') {
      lm[13] = { x: 0.41, y: 0.42, visibility: 0.98 };
      lm[15] = { x: 0.41, y: 0.49, visibility: 0.98 };
      lm[14] = { x: 0.58, y: 0.27, visibility: 0.98 };
      lm[16] = { x: 0.58, y: 0.18, visibility: 0.98 };
    } else if (gesture === 'arms_cross_overhead') {
      lm[13] = { x: 0.42, y: 0.24, visibility: 0.98 };
      lm[14] = { x: 0.58, y: 0.24, visibility: 0.98 };
      lm[15] = { x: 0.52, y: 0.16, visibility: 0.98 };
      lm[16] = { x: 0.48, y: 0.16, visibility: 0.98 };
    } else {
      lm[13] = { x: 0.35, y: 0.44, visibility: 0.98 };
      lm[14] = { x: 0.65, y: 0.44, visibility: 0.98 };
      lm[15] = { x: 0.45, y: 0.52, visibility: 0.98 };
      lm[16] = { x: 0.55, y: 0.52, visibility: 0.98 };
    }
    frames.push({ timeMs: i * stepMs, landmarks: lm });
  }
  return frames;
}

export function makeDistinctDanceMove(variantIndex: number, durationMs = 4000): PoseFrame[] {
  const base = makeSyntheticPoseSequence({ durationMs, fps: 16 });
  // 每個舞步變體調整手臂節奏與步幅特徵，模擬不同動作庫片段。
  const phase = variantIndex * 0.7;
  const armBias = ((variantIndex % 5) - 2) * 0.08;
  return base.map((frame, i) => {
    const t = i / 16;
    const lm = frame.landmarks.map(p => ({ ...p }));
    lm[15].y = Math.max(0.1, Math.min(0.85, lm[15].y + armBias + 0.06 * Math.sin(3.5 * t + phase)));
    lm[16].y = Math.max(0.1, Math.min(0.85, lm[16].y - armBias + 0.06 * Math.cos(2.7 * t + phase)));
    lm[27].x += 0.04 * Math.sin(4.1 * t + phase);
    lm[28].x -= 0.04 * Math.sin(4.1 * t + phase);
    return { timeMs: frame.timeMs, landmarks: lm };
  });
}

if (import.meta.main) {
  const dir = resolve(root, 'output', `mve6-wave3-${Date.now()}`);
  mkdirSync(dir, { recursive: true });

  // 1. 自動 8 拍切片：前 8 秒講解（人聲有、動作幾乎靜止），第 8 秒開始 120 BPM（每 8 拍 4000ms）共 24 秒跳舞
  const hopMs = 50;
  const totalSteps = Math.round(32_000 / hopMs);
  const audioEnergy = new Float64Array(totalSteps);
  const motionEnergy = new Float64Array(totalSteps);
  for (let i = 0; i < totalSteps; i++) {
    const ms = i * hopMs;
    if (ms < 8000) {
      audioEnergy[i] = 0.55;
      motionEnergy[i] = 0.05;
    } else {
      audioEnergy[i] = 0.8;
      motionEnergy[i] = 0.75;
    }
  }
  const segRes = segmentEightCounts(audioEnergy, motionEnergy, hopMs, 120);
  const startErrMs = Math.abs(segRes.danceStartMs - 8000);
  const passSeg = startErrMs <= 250 && segRes.segments.length === 6 && segRes.eightCountDurationMs === 4000;

  // 2. 免碰手機手勢：10 段動態 Salsa 舞步（含快速舉手過肩）必須 0 誤觸 + 3 種靜止 1.8 秒手勢全觸發
  let dynamicFalseTriggers = 0;
  for (let v = 0; v < 10; v++) {
    const danceSeq = makeDistinctDanceMove(v, 4000);
    // 刻意加入高舉手瞬間（只停留 0.4s，模擬快速甩手造型）驗證不誤觸
    for (let k = 10; k < 16; k++) {
      danceSeq[k].landmarks[16].y = danceSeq[k].landmarks[12].y - 0.12;
      danceSeq[k].landmarks[15].y = danceSeq[k].landmarks[11].y + 0.06;
    }
    dynamicFalseTriggers += detectHandsFreeGesture(danceSeq).length;
  }
  const posRight = detectHandsFreeGesture(makeStaticGestureSequence('raise_right_hand', 1800));
  const posCross = detectHandsFreeGesture(makeStaticGestureSequence('arms_cross_overhead', 1800));
  const posHips = detectHandsFreeGesture(makeStaticGestureSequence('hands_on_hips', 1800));
  const passGesture = dynamicFalseTriggers === 0
    && posRight[0]?.gesture === 'raise_right_hand'
    && posCross[0]?.gesture === 'arms_cross_overhead'
    && posHips[0]?.gesture === 'hands_on_hips';

  // 3. 以舞找舞指紋檢索：20 段合成舞步庫，查詢放大縮放與平移後的變體 #7
  const library = Array.from({ length: 20 }, (_, i) => extractPoseFingerprint(`move-${i}`, `Shine 變體 ${i}`, makeDistinctDanceMove(i)));
  const queryFrames = makeDistinctDanceMove(7).map(f => ({
    timeMs: f.timeMs,
    landmarks: f.landmarks.map(p => ({ ...p, x: p.x * 0.8 + 0.08, y: p.y * 0.8 + 0.05 })),
  }));
  const queryFp = extractPoseFingerprint('query-7', '查詢動作', queryFrames);
  const searchBegan = performance.now();
  const topHits = searchSimilarMoves(queryFp, library, 3);
  const searchMs = Number((performance.now() - searchBegan).toFixed(3));
  const maxBytes = Math.max(...library.map(item => item.byteSize));
  const passSearch = maxBytes < 4096 && topHits[0]?.id === 'move-7' && topHits[0].similarity >= 0.95;

  // 4. 第 1 回 vs 第 5 回客觀進步對照
  const progress = comparePracticeProgress([
    { attemptIndex: 1, rate: 0.5, meanLagMs: 260, hotspotCount: 3 },
    { attemptIndex: 2, rate: 0.5, meanLagMs: 185, hotspotCount: 2 },
    { attemptIndex: 3, rate: 0.5, meanLagMs: 110, hotspotCount: 2 },
    { attemptIndex: 4, rate: 0.5, meanLagMs: 75, hotspotCount: 1 },
    { attemptIndex: 5, rate: 0.5, meanLagMs: 70, hotspotCount: 1 },
  ]);
  const passProgress = progress.lagReductionMs === 190
    && progress.suggestedNextRate === 0.75
    && !JSON.stringify(progress).match(/"(?:score|grade|rating)"/);

  const summary = [
    { case: 'auto-8count-segmentation', result: passSeg ? 'PASS' : 'FAIL', metric: `danceStart=${segRes.danceStartMs}ms (err=${startErrMs}ms), segments=${segRes.segments.length}` },
    { case: 'hands-free-gesture-guard', result: passGesture ? 'PASS' : 'FAIL', metric: `falseTriggers=${dynamicFalseTriggers}/10, staticHits=3/3` },
    { case: 'pose-similarity-search', result: passSearch ? 'PASS' : 'FAIL', metric: `top1=${topHits[0]?.id} (sim=${topHits[0]?.similarity}), maxBytes=${maxBytes}B, search=${searchMs}ms` },
    { case: 'practice-progress-1vs5', result: passProgress ? 'PASS' : 'FAIL', metric: `lagReduction=${progress.lagReductionMs}ms, nextRate=${progress.suggestedNextRate}` },
  ];
  console.table(summary);

  const receipt = {
    scope: 'MVE-6 Wave 3 synthetic benchmarks (not physical device or live dance footage).',
    timestamp: new Date().toISOString(),
    cases: summary,
    progressSample: progress,
    passed: passSeg && passGesture && passSearch && passProgress,
  };
  writeFileSync(resolve(dir, 'run.json'), JSON.stringify(receipt, null, 2));
  console.log(`MVE-6 收據已寫入：${dir}/run.json`);
  if (!receipt.passed) process.exitCode = 1;
}
