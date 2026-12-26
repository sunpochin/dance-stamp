/* 檔案用途：執行 MVE-3 合成骨架基準（等高疊影經 drawLayer 投影、Top-3 差異熱點與無聲對時），並產出匿名 JSON 收據。所在層：scripts/qa/ai-native。主要關聯：dance-semantic-ir.ts、danceSemanticIrMve.test.ts。 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  alignPosesByMotion,
  buildDanceSemanticIR,
  computeAutoOverlayAlignment,
  detectDiffHotspots,
  type LandmarkPoint,
  type PoseFrame,
} from './dance-semantic-ir.ts';

const root = resolve(import.meta.dir, '../../..');
const bunVersion = readFileSync(resolve(root, '.bun-version'), 'utf8').trim();
assert.equal(Bun.version, bunVersion, `請使用 Bun ${bunVersion}，目前為 ${Bun.version}`);

/**
 * 依據 web/comparison-renderer.js drawLayer 的中心縮放／鏡像／contain 變換投影歸一化點位。
 */
export function projectViaDrawLayer(
  u: number,
  v: number,
  opts: { scale: number; x: number; y: number; mirror?: boolean; sourceAspect?: number; canvasAspect?: number },
): { x: number; y: number } {
  const canvasAspect = opts.canvasAspect ?? 16 / 9;
  const sourceAspect = opts.sourceAspect ?? canvasAspect;
  const rwRatio = sourceAspect >= canvasAspect ? 1 : sourceAspect / canvasAspect;
  const rhRatio = sourceAspect >= canvasAspect ? canvasAspect / sourceAspect : 1;
  const sign = opts.mirror ? -1 : 1;
  return {
    x: 0.5 + opts.x + opts.scale * sign * (u - 0.5) * rwRatio,
    y: 0.5 + opts.y + opts.scale * (v - 0.5) * rhRatio,
  };
}

/**
 * 產生包含真實舞步律動（手腳擺動 + 律動重心 + 複雜加速包絡）的合成 33 點骨架幀。
 */
export function makeSyntheticPoseSequence(options: {
  durationMs: number;
  startMs?: number;
  fps?: number;
  scale?: number;
  dx?: number;
  dy?: number;
  timeShiftMs?: number;
  leftArmDeltaAtMs?: { start: number; end: number; deltaDeg: number };
  hipLiftAtMs?: { start: number; end: number; deltaPct: number };
  localLagAtMs?: { start: number; end: number; lagMs: number };
}): PoseFrame[] {
  const fps = options.fps ?? 20;
  const startMs = options.startMs ?? 0;
  const stepMs = 1000 / fps;
  const scale = options.scale ?? 1;
  const dx = options.dx ?? 0;
  const dy = options.dy ?? 0;
  const timeShiftMs = options.timeShiftMs ?? 0;
  const count = Math.floor(options.durationMs / stepMs) + 1;
  const frames: PoseFrame[] = [];

  const poseAt = (tSec: number, frameTimeMs: number): PoseFrame => {
    const groove = Math.sin(2.1 * tSec) + 0.55 * Math.sin(5.3 * tSec + 0.7) + 0.35 * Math.cos(8.7 * tSec);
    const bounce = 0.015 * Math.sin(4.2 * tSec) * scale;
    const sway = 0.03 * Math.sin(1.9 * tSec + 0.4) * scale;

    let hipDeltaY = 0;
    if (options.hipLiftAtMs && frameTimeMs >= options.hipLiftAtMs.start && frameTimeMs <= options.hipLiftAtMs.end) {
      hipDeltaY = -(options.hipLiftAtMs.deltaPct / 100) * 0.46 * scale;
    }

    const cx = 0.5 + dx + sway;
    const baseHipY = 0.52 + dy + bounce + hipDeltaY;
    const shoulderY = baseHipY - 0.18 * scale;
    const ankleY = baseHipY + 0.28 * scale;

    let leftArmRad = (35 + 25 * groove) * (Math.PI / 180);
    if (options.leftArmDeltaAtMs && frameTimeMs >= options.leftArmDeltaAtMs.start && frameTimeMs <= options.leftArmDeltaAtMs.end) {
      leftArmRad += options.leftArmDeltaAtMs.deltaDeg * (Math.PI / 180);
    }
    const rightArmRad = (35 - 22 * groove) * (Math.PI / 180);
    const armLen = 0.16 * scale;

    const landmarks: LandmarkPoint[] = Array.from({ length: 33 }, () => ({ x: cx, y: baseHipY, visibility: 0.98 }));
    landmarks[11] = { x: cx - 0.06 * scale, y: shoulderY, visibility: 0.98 };
    landmarks[12] = { x: cx + 0.06 * scale, y: shoulderY, visibility: 0.98 };
    landmarks[13] = { x: landmarks[11].x - Math.sin(leftArmRad) * armLen * 0.5, y: shoulderY + Math.cos(leftArmRad) * armLen * 0.5, visibility: 0.98 };
    landmarks[14] = { x: landmarks[12].x + Math.sin(rightArmRad) * armLen * 0.5, y: shoulderY + Math.cos(rightArmRad) * armLen * 0.5, visibility: 0.98 };
    landmarks[15] = { x: landmarks[11].x - Math.sin(leftArmRad) * armLen, y: shoulderY + Math.cos(leftArmRad) * armLen, visibility: 0.98 };
    landmarks[16] = { x: landmarks[12].x + Math.sin(rightArmRad) * armLen, y: shoulderY + Math.cos(rightArmRad) * armLen, visibility: 0.98 };
    landmarks[23] = { x: cx - 0.04 * scale, y: baseHipY, visibility: 0.98 };
    landmarks[24] = { x: cx + 0.04 * scale, y: baseHipY, visibility: 0.98 };
    landmarks[25] = { x: cx - 0.045 * scale + 0.02 * groove * scale, y: baseHipY + 0.14 * scale, visibility: 0.98 };
    landmarks[26] = { x: cx + 0.045 * scale - 0.02 * groove * scale, y: baseHipY + 0.14 * scale, visibility: 0.98 };
    landmarks[27] = { x: cx - 0.05 * scale + 0.03 * groove * scale, y: ankleY, visibility: 0.98 };
    landmarks[28] = { x: cx + 0.05 * scale - 0.03 * groove * scale, y: ankleY, visibility: 0.98 };
    return { timeMs: frameTimeMs, landmarks };
  };

  for (let i = 0; i < count; i++) {
    const timeMs = startMs + i * stepMs;
    let effectiveSec = (timeMs - timeShiftMs) / 1000;
    if (options.localLagAtMs && timeMs >= options.localLagAtMs.start && timeMs <= options.localLagAtMs.end) {
      effectiveSec -= options.localLagAtMs.lagMs / 1000;
    }
    frames.push(poseAt(effectiveSec, timeMs));
  }
  return frames;
}

if (import.meta.main) {
  const dir = resolve(root, 'output', `mve3-semantic-${Date.now()}`);
  mkdirSync(dir, { recursive: true });

  // 案例 1：完全一致負控制（誤報率必須為 0）
  const refIdentical = makeSyntheticPoseSequence({ durationMs: 16_000 });
  const selfIdentical = makeSyntheticPoseSequence({ durationMs: 16_000 });
  const irIdentical = buildDanceSemanticIR(refIdentical, selfIdentical, { offsetMs: 0 });
  const passIdentical = Math.abs(irIdentical.overlayAlignment.scale - 1) <= 0.01 && irIdentical.hotspots.length === 0;

  // 案例 2：身高縮放 0.72x + 平移 (dx=+0.12, dy=-0.06)，直接經 drawLayer 投影核對兩側重心誤差 <= 1%
  const selfScaled = makeSyntheticPoseSequence({ durationMs: 16_000, scale: 0.72, dx: 0.12, dy: -0.06 });
  const overlayFit = computeAutoOverlayAlignment(refIdentical, selfScaled);
  const expectedScale = 1 / 0.72;
  const scaleErrPct = Math.abs(overlayFit.scale - expectedScale) / expectedScale * 100;
  const projectedSelfHip = projectViaDrawLayer(0.62, 0.52 - 0.06, overlayFit);
  const projectedRefHip = projectViaDrawLayer(0.5, 0.52, { scale: 1, x: 0, y: 0 });
  const projErrPct = Math.hypot(projectedSelfHip.x - projectedRefHip.x, projectedSelfHip.y - projectedRefHip.y) * 100;
  const passFit = overlayFit.confident && scaleErrPct <= 1 && projErrPct <= 1;

  // 案例 3：注入 Top-3 客觀差異（4.0s 左臂低 28°、8.5s 重心高 12%、12.5s 延遲 +200ms）
  const selfDiffs = makeSyntheticPoseSequence({
    durationMs: 16_000,
    leftArmDeltaAtMs: { start: 3500, end: 4600, deltaDeg: -28 },
    hipLiftAtMs: { start: 8000, end: 9000, deltaPct: 12 },
    localLagAtMs: { start: 11000, end: 14000, lagMs: 200 },
  });
  const hotspots = detectDiffHotspots(refIdentical, selfDiffs, { offsetMs: 0 });
  const armSpot = hotspots.find(h => h.kind === 'limb_angle');
  const hipSpot = hotspots.find(h => h.kind === 'center_height');
  const lagSpot = hotspots.find(h => h.kind === 'timing_lag');
  const passDiffs = hotspots.length === 3
    && !!armSpot && Math.abs(armSpot.magnitude - 28) <= 5
    && !!hipSpot && Math.abs(hipSpot.magnitude - 12) <= 3
    && !!lagSpot && Math.abs(lagSpot.magnitude - 200) <= 50;

  // 案例 4：無聲場景注入 +1400ms 偏移，由骨架速度包絡對齊
  const selfShifted = makeSyntheticPoseSequence({ durationMs: 16_000, timeShiftMs: 1400 });
  const syncRes = alignPosesByMotion(refIdentical, selfShifted);
  const syncErrMs = Math.abs(syncRes.offsetMs - 1400);
  const passSync = syncRes.confident && syncErrMs <= 100;

  const summary = [
    { case: 'identical-control', result: passIdentical ? 'PASS' : 'FAIL', metric: `hotspots=${irIdentical.hotspots.length}, scale=${irIdentical.overlayAlignment.scale}` },
    { case: 'scale-translate-fit', result: passFit ? 'PASS' : 'FAIL', metric: `scale=${overlayFit.scale} (scaleErr=${scaleErrPct.toFixed(2)}%, drawLayerProjErr=${projErrPct.toFixed(2)}%), x=${overlayFit.x}, y=${overlayFit.y}` },
    { case: 'injected-diffs-top3', result: passDiffs ? 'PASS' : 'FAIL', metric: hotspots.map(h => `${h.kind}:${h.magnitude}${h.unit}@${h.timeMs}ms`).join(' | ') },
    { case: 'silent-motion-sync', result: passSync ? 'PASS' : 'FAIL', metric: `offset=${syncRes.offsetMs}ms (err=${syncErrMs}ms), corr=${syncRes.correlation}, dsp=${syncRes.elapsedMs}ms` },
  ];
  console.table(summary);

  const receipt = {
    scope: 'MVE-3 synthetic 33-point pose semantic IR benchmark (not real dance footage).',
    timestamp: new Date().toISOString(),
    cases: summary,
    sampleIR: buildDanceSemanticIR(refIdentical, selfDiffs, { offsetMs: 0 }),
    passed: passIdentical && passFit && passDiffs && passSync,
  };
  writeFileSync(resolve(dir, 'run.json'), JSON.stringify(receipt, null, 2));
  console.log(`MVE-3 收據已寫入：${dir}/run.json`);
  if (!receipt.passed) process.exitCode = 1;
}
