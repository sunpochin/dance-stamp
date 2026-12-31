/* 檔案用途：驗證 Top-3 客觀動作差異熱點偵測（零評分原則、NMS 去重與時間排序、姿態／追蹤／動態輪廓三路徑與白名單）。所在層：tests/unit。主要關聯：web/diff-hotspots.js、web/diff-hotspots-ui.js、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  computeGridLuma,
  detectPoseDiffHotspots,
  detectProfileDiffHotspots,
  detectTrackDiffHotspots,
  formatHotspotTime,
  selectTopHotspots,
  summarizeSilhouetteStep,
} from '../../web/diff-hotspots.js';
import type { DiffHotspot, LandmarkPoint, MotionProfileSample, PoseFrame } from '../../web/diff-hotspots.js';
import type { Track } from '../../web/follow.js';
import type { Comparison } from '../../web/types.js';
import { webFiles } from '../../scripts/web-assets.ts';

const FORBIDDEN_KEY_PATTERN = /"(?:score|grade|rating|rank|stars|points|accuracy|quality|severity|pass|fail)"/i;
const FORBIDDEN_WORD_PATTERN = /(?:分數|評分|評級|等級|及格|不及格|優秀|太差|扣分|表現良好|表現不佳|正確率|相似分數)/;

function assertNoScoringLanguage(hotspots: DiffHotspot[]) {
  const serialized = JSON.stringify(hotspots);
  expect(serialized).not.toMatch(FORBIDDEN_KEY_PATTERN);
  for (const spot of hotspots) {
    expect(spot.summary).not.toMatch(FORBIDDEN_WORD_PATTERN);
    expect(spot.direction).not.toMatch(FORBIDDEN_WORD_PATTERN);
  }
}

function makeSyntheticPoseSequence(options: {
  durationMs: number;
  fps?: number;
  scale?: number;
  dx?: number;
  dy?: number;
  mirrorX?: boolean;
  leftArmDeltaAtMs?: { start: number; end: number; deltaDeg: number };
  hipLiftAtMs?: { start: number; end: number; deltaPct: number };
  localLagAtMs?: { start: number; end: number; lagMs: number };
}): PoseFrame[] {
  const fps = options.fps ?? 20;
  const stepMs = 1000 / fps;
  const scale = options.scale ?? 1;
  const dx = options.dx ?? 0;
  const dy = options.dy ?? 0;
  const count = Math.floor(options.durationMs / stepMs) + 1;
  const frames: PoseFrame[] = [];

  for (let i = 0; i < count; i++) {
    const timeMs = i * stepMs;
    let tSec = timeMs / 1000;
    if (options.localLagAtMs && timeMs >= options.localLagAtMs.start && timeMs <= options.localLagAtMs.end) {
      tSec -= options.localLagAtMs.lagMs / 1000;
    }
    const groove = Math.sin(2.1 * tSec) + 0.55 * Math.sin(5.3 * tSec + 0.7) + 0.35 * Math.cos(8.7 * tSec);
    const bounce = 0.015 * Math.sin(4.2 * tSec) * scale;
    const sway = 0.03 * Math.sin(1.9 * tSec + 0.4) * scale;
    let hipDeltaY = 0;
    if (options.hipLiftAtMs && timeMs >= options.hipLiftAtMs.start && timeMs <= options.hipLiftAtMs.end) {
      hipDeltaY = -(options.hipLiftAtMs.deltaPct / 100) * 0.46 * scale;
    }
    const cx = 0.5 + dx + sway;
    const baseHipY = 0.52 + dy + bounce + hipDeltaY;
    const shoulderY = baseHipY - 0.18 * scale;
    const ankleY = baseHipY + 0.28 * scale;

    let leftArmRad = (35 + 25 * groove) * (Math.PI / 180);
    if (options.leftArmDeltaAtMs && timeMs >= options.leftArmDeltaAtMs.start && timeMs <= options.leftArmDeltaAtMs.end) {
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
    if (options.mirrorX) {
      for (const pt of landmarks) pt.x = 1 - pt.x;
    }
    frames.push({ timeMs, landmarks });
  }
  return frames;
}

function makeSyntheticTrack(options: {
  startSec: number;
  endSec: number;
  stepSec?: number;
  scale?: number;
  dx?: number;
  dy?: number;
  mirrorX?: boolean;
  rate?: number;
  hipLiftAtSec?: { start: number; end: number; deltaPct: number };
  lateralAtSec?: { start: number; end: number; deltaPct: number };
  localLagAtSec?: { start: number; end: number; lagSec: number };
}): Track {
  const stepSec = options.stepSec ?? 0.05;
  const scale = options.scale ?? 1;
  const dx = options.dx ?? 0;
  const dy = options.dy ?? 0;
  const rate = options.rate ?? 1;
  const samples = [];
  for (let t = options.startSec; t <= options.endSec + 1e-6; t += stepSec) {
    let eff = (t - options.startSec) / rate;
    if (options.localLagAtSec && eff >= options.localLagAtSec.start && eff <= options.localLagAtSec.end) {
      eff -= options.localLagAtSec.lagSec;
    }
    const baseHeight = 0.45 * scale;
    const width = 0.18 * scale;
    const sway = 0.025 * Math.sin(2.4 * eff) * scale + 0.015 * Math.sin(6.1 * eff) * scale;
    const bounce = 0.018 * Math.sin(4.3 * eff) * scale;
    let liftY = 0;
    if (options.hipLiftAtSec && eff >= options.hipLiftAtSec.start && eff <= options.hipLiftAtSec.end) {
      liftY = -(options.hipLiftAtSec.deltaPct / 100) * baseHeight;
    }
    let shiftX = 0;
    if (options.lateralAtSec && eff >= options.lateralAtSec.start && eff <= options.lateralAtSec.end) {
      shiftX = (options.lateralAtSec.deltaPct / 100) * baseHeight;
    }
    const rawCx = 0.5 + dx + sway + shiftX;
    const cx = options.mirrorX ? 1 - rawCx : rawCx;
    const cy = 0.52 + dy + bounce + liftY;
    samples.push({
      time: Number(t.toFixed(4)),
      x: cx - width / 2,
      y: cy - baseHeight / 2,
      width,
      height: baseHeight,
    });
  }
  return { start: options.startSec, end: options.endSec, samples, held: 0 };
}

function makeSyntheticProfile(options: {
  durationMs: number;
  stepMs?: number;
  energyScale?: number;
  burstAtMs?: { start: number; end: number; addEnergy: number };
  centroidLiftAtMs?: { start: number; end: number; deltaY: number };
  localLagAtMs?: { start: number; end: number; lagMs: number };
}): MotionProfileSample[] {
  const stepMs = options.stepMs ?? 200;
  const energyScale = options.energyScale ?? 1;
  const count = Math.floor(options.durationMs / stepMs) + 1;
  const samples: MotionProfileSample[] = [];
  for (let i = 0; i < count; i++) {
    const timeMs = i * stepMs;
    let effSec = timeMs / 1000;
    if (options.localLagAtMs && timeMs >= options.localLagAtMs.start && timeMs <= options.localLagAtMs.end) {
      effSec -= options.localLagAtMs.lagMs / 1000;
    }
    const pulse = 10 + 8 * (0.5 + 0.5 * Math.sin(1.9 * effSec) * Math.cos(4.7 * effSec));
    let extra = 0;
    if (options.burstAtMs && timeMs >= options.burstAtMs.start && timeMs <= options.burstAtMs.end) {
      extra = options.burstAtMs.addEnergy;
    }
    let cy = 0.55 + 0.02 * Math.sin(2.5 * effSec);
    if (options.centroidLiftAtMs && timeMs >= options.centroidLiftAtMs.start && timeMs <= options.centroidLiftAtMs.end) {
      cy -= options.centroidLiftAtMs.deltaY;
    }
    samples.push({
      timeMs,
      energy: (pulse + extra) * energyScale,
      centroidX: 0.5,
      centroidY: cy,
    });
  }
  return samples;
}

describe('Top-3 客觀動作差異熱點核心', () => {
  test('selectTopHotspots：NMS 去重、最多 3 筆、依共同時間線升冪排序且不含分數欄位', () => {
    const picked = selectTopHotspots([
      {
        timeMs: 9000, windowStartMs: 8000, windowEndMs: 10000, kind: 'center_height', bodyPart: 'center_of_mass',
        magnitude: 14, unit: '%', direction: '偏高', summary: '身體重心比老師偏高約 14%', severity: 1.75,
      },
      {
        timeMs: 9400, windowStartMs: 8400, windowEndMs: 10400, kind: 'limb_angle', bodyPart: 'left_arm',
        magnitude: 20, unit: 'deg', direction: '低於老師', summary: '左臂舉幅低於老師約 20°', severity: 1.11,
      },
      {
        timeMs: 2500, windowStartMs: 1500, windowEndMs: 3500, kind: 'timing_lag', bodyPart: 'full_body',
        magnitude: 200, unit: 'ms', direction: '晚於老師', summary: '動作時間晚於老師約 200 ms', severity: 2.0,
      },
      {
        timeMs: 5500, windowStartMs: 4500, windowEndMs: 6500, kind: 'motion_energy', bodyPart: 'full_body',
        magnitude: 60, unit: '%', direction: '幅值較大', summary: '動作幅度比老師大約 60%', severity: 1.33,
      },
      {
        timeMs: 13000, windowStartMs: 12000, windowEndMs: 14000, kind: 'lateral_shift', bodyPart: 'center_of_mass',
        magnitude: 15, unit: '%', direction: '偏右', summary: '水平重心比老師偏右約 15%', severity: 1.25,
      },
    ]);

    expect(picked.length).toBe(3);
    // 9400ms 與 9000ms 間距小於 1500ms，必須只保留 severity 較高的 9000ms，且最後依時間排序。
    expect(picked.map(item => item.timeMs)).toEqual([2500, 5500, 9000]);
    expect(picked.map(item => item.id)).toEqual(['hotspot-1', 'hotspot-2', 'hotspot-3']);
    assertNoScoringLanguage(picked);
  });

  test('selectTopHotspots：maxHotspots=0 與空清單安全回傳空陣列', () => {
    expect(selectTopHotspots([])).toEqual([]);
    expect(selectTopHotspots([
      {
        timeMs: 3000, windowStartMs: 2000, windowEndMs: 4000, kind: 'timing_lag', bodyPart: 'full_body',
        magnitude: 150, unit: 'ms', direction: '晚於老師', summary: '動作時間晚於老師約 150 ms', severity: 1.5,
      },
    ], { maxHotspots: 0 })).toEqual([]);
    // 同方向且位於 2.5 秒滑動視窗內的局部延遲平台應去重，只保留最強點。
    const dedupedLag = selectTopHotspots([
      {
        timeMs: 10300, windowStartMs: 9300, windowEndMs: 11300, kind: 'timing_lag', bodyPart: 'full_body',
        magnitude: 400, unit: 'ms', direction: '晚於老師', summary: '動作時間晚於老師約 400 ms', severity: 2.7,
      },
      {
        timeMs: 11900, windowStartMs: 10900, windowEndMs: 12900, kind: 'timing_lag', bodyPart: 'full_body',
        magnitude: 400, unit: 'ms', direction: '晚於老師', summary: '動作時間晚於老師約 400 ms', severity: 3.9,
      },
    ]);
    expect(dedupedLag.length).toBe(1);
    expect(dedupedLag[0].timeMs).toBe(11900);
  });

  test('姿態模式：相同序列零誤報，並支援注入手臂角度、重心與局部延遲（對齊 #272）', () => {
    const ref = makeSyntheticPoseSequence({ durationMs: 16_000 });
    const same = makeSyntheticPoseSequence({ durationMs: 16_000 });
    expect(detectPoseDiffHotspots(ref, same)).toEqual([]);

    const mirrorDiff = detectPoseDiffHotspots(ref, makeSyntheticPoseSequence({ durationMs: 16_000, mirrorX: true }));
    expect(mirrorDiff).toEqual([]);

    const injected = makeSyntheticPoseSequence({
      durationMs: 16_000,
      leftArmDeltaAtMs: { start: 3500, end: 4600, deltaDeg: -28 },
      hipLiftAtMs: { start: 8000, end: 9000, deltaPct: 12 },
      localLagAtMs: { start: 11000, end: 14000, lagMs: 200 },
    });
    const hotspots = detectPoseDiffHotspots(ref, injected);
    expect(hotspots.length).toBe(3);
    expect(hotspots[0].timeMs).toBeLessThan(hotspots[1].timeMs);
    expect(hotspots[1].timeMs).toBeLessThan(hotspots[2].timeMs);

    const arm = hotspots.find(h => h.kind === 'limb_angle');
    const hip = hotspots.find(h => h.kind === 'center_height');
    const lag = hotspots.find(h => h.kind === 'timing_lag');
    expect(arm).toBeDefined();
    expect(Math.abs((arm?.magnitude ?? 0) - 28)).toBeLessThanOrEqual(5);
    expect(hip).toBeDefined();
    expect(Math.abs((hip?.magnitude ?? 0) - 12)).toBeLessThanOrEqual(3);
    expect(lag).toBeDefined();
    expect(Math.abs((lag?.magnitude ?? 0) - 200)).toBeLessThanOrEqual(50);
    assertNoScoringLanguage(hotspots);
  });

  test('追蹤軌跡模式：0.75× 速度與鏡像對齊下零誤報並抓出三類客觀偏移', () => {
    const recipe: Comparison = {
      startMs: 2000,
      endMs: 14000,
      rate: 0.75,
      offsetMs: 1000,
      selfDurationMs: 18000,
      referenceMirror: false,
      selfMirror: true,
    };
    const refTrack = makeSyntheticTrack({ startSec: 2, endSec: 14, rate: 0.75 });
    const sameSelf = makeSyntheticTrack({ startSec: 1, endSec: 17, scale: 0.75, dx: 0.1, dy: -0.05, mirrorX: true });
    expect(detectTrackDiffHotspots(refTrack, sameSelf, recipe)).toEqual([]);

    const diffSelf = makeSyntheticTrack({
      startSec: 1,
      endSec: 17,
      scale: 0.85,
      mirrorX: true,
      hipLiftAtSec: { start: 3, end: 4, deltaPct: 16 },
      lateralAtSec: { start: 8, end: 9, deltaPct: 22 },
      localLagAtSec: { start: 11.5, end: 15, lagSec: 0.25 },
    });
    const hotspots = detectTrackDiffHotspots(refTrack, diffSelf, recipe);
    expect(hotspots.length).toBeGreaterThanOrEqual(2);
    expect(hotspots.length).toBeLessThanOrEqual(3);
    expect(hotspots.some(h => h.kind === 'center_height')).toBe(true);
    expect(hotspots.some(h => h.kind === 'lateral_shift')).toBe(true);
    for (let i = 1; i < hotspots.length; i++) {
      expect(hotspots[i].timeMs - hotspots[i - 1].timeMs).toBeGreaterThanOrEqual(1500);
    }
    assertNoScoringLanguage(hotspots);
  });

  test('動態輪廓模式：灰階與亮度正規化、相同序列零誤報、抓出幅度與重心差異', () => {
    const prev = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
    const curr = new Uint8ClampedArray([200, 200, 200, 255, 200, 200, 200, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
    const step = summarizeSilhouetteStep(computeGridLuma(prev, 2, 2), computeGridLuma(curr, 2, 2), 2, 2);
    expect(step.energy).toBeCloseTo(100, 3);
    expect(step.centroidY).toBeCloseTo(0.25, 3);

    const quiet = summarizeSilhouetteStep(computeGridLuma(prev, 2, 2), computeGridLuma(prev, 2, 2), 2, 2);
    expect(quiet.energy).toBe(0);
    expect(quiet.centroidY).toBeNull();

    const refProfile = makeSyntheticProfile({ durationMs: 14_000 });
    const brightSame = makeSyntheticProfile({ durationMs: 14_000, energyScale: 2.2 });
    expect(detectProfileDiffHotspots(refProfile, brightSame)).toEqual([]);

    const diffProfile = makeSyntheticProfile({
      durationMs: 14_000,
      burstAtMs: { start: 3000, end: 3800, addEnergy: 22 },
      centroidLiftAtMs: { start: 7000, end: 7800, deltaY: 0.22 },
      localLagAtMs: { start: 10_000, end: 13_200, lagMs: 400 },
    });
    const hotspots = detectProfileDiffHotspots(refProfile, diffProfile);
    expect(hotspots.length).toBe(3);
    expect(hotspots.some(h => h.kind === 'motion_energy')).toBe(true);
    expect(hotspots.some(h => h.kind === 'center_height')).toBe(true);
    expect(hotspots.some(h => h.kind === 'timing_lag')).toBe(true);
    expect(hotspots[0].timeMs).toBeLessThan(hotspots[1].timeMs);
    expect(hotspots[1].timeMs).toBeLessThan(hotspots[2].timeMs);
    assertNoScoringLanguage(hotspots);

    // 1.5s–1.799s 短片含 0ms 基準與非整除尾段（例如 1550ms）：中位數正規化須精準定位 600–1000ms 爆發，不能誤報 400ms。
    const shortTimes = [0, 200, 400, 600, 800, 1000, 1200, 1400, 1550];
    const shortRef = shortTimes.map(timeMs => ({ timeMs, energy: timeMs === 0 ? 0 : 8, centroidX: 0.5, centroidY: 0.5 }));
    const shortSelf = shortTimes.map(timeMs => ({
      timeMs,
      energy: timeMs === 0 ? 0 : (timeMs >= 600 && timeMs <= 1000 ? 36 : 8),
      centroidX: 0.5,
      centroidY: 0.5,
    }));
    const shortHotspots = detectProfileDiffHotspots(shortRef, shortSelf);
    expect(shortHotspots.length).toBeGreaterThanOrEqual(1);
    expect(shortHotspots[0].kind).toBe('motion_energy');
    expect(shortHotspots[0].direction).toBe('幅值較大');
    expect(shortHotspots[0].timeMs).toBeGreaterThanOrEqual(600);
    expect(shortHotspots[0].timeMs).toBeLessThanOrEqual(1000);
    expect(shortHotspots.some(h => h.timeMs === 400)).toBe(false);
    assertNoScoringLanguage(shortHotspots);

    // 相對百分比必須有合理下界（老師 80、自己 10 時為小約 88%，絕不能說比老師小 200%）。
    const dropRef = Array.from({ length: 16 }, (_, i) => ({
      timeMs: i * 200,
      energy: i >= 6 && i <= 8 ? 80 : 10,
      centroidX: 0.5,
      centroidY: 0.5,
    }));
    const dropSelf = Array.from({ length: 16 }, (_, i) => ({
      timeMs: i * 200,
      energy: 10,
      centroidX: 0.5,
      centroidY: 0.5,
    }));
    const dropHotspots = detectProfileDiffHotspots(dropRef, dropSelf);
    const dropEnergy = dropHotspots.find(h => h.kind === 'motion_energy');
    expect(dropEnergy).toBeDefined();
    expect(dropEnergy?.direction).toBe('幅值較小');
    expect(dropEnergy?.magnitude).toBe(88);
    expect(dropEnergy?.unit).toBe('%');
    assertNoScoringLanguage(dropHotspots);

    // 老師同期動態微弱時改用 pts 描述，不除以趨近零的值。
    const quietRef = Array.from({ length: 16 }, (_, i) => ({
      timeMs: i * 200,
      energy: i >= 6 && i <= 8 ? 0.5 : 10,
      centroidX: 0.5,
      centroidY: 0.5,
    }));
    const activeSelf = Array.from({ length: 16 }, (_, i) => ({
      timeMs: i * 200,
      energy: 10,
      centroidX: 0.5,
      centroidY: 0.5,
    }));
    const quietHotspots = detectProfileDiffHotspots(quietRef, activeSelf);
    const quietEnergy = quietHotspots.find(h => h.kind === 'motion_energy');
    expect(quietEnergy?.unit).toBe('pts');
    assertNoScoringLanguage(quietHotspots);

    // 固定 gain 跨門檻（0.5→1.1、2→4.4）時，配對比例中位數正規化不得誤報任何幅度差異。
    const gainRef = Array.from({ length: 16 }, (_, i) => ({
      timeMs: i * 200,
      energy: i === 0 ? 0 : (i >= 6 && i <= 8 ? 2 : 0.5),
      centroidX: null,
      centroidY: null,
    }));
    const gainSelf = gainRef.map(sample => ({ ...sample, energy: sample.energy * 2.2 }));
    expect(detectProfileDiffHotspots(gainRef, gainSelf)).toEqual([]);

    // 多數區段皆為爆發能量時，起始補齊用 0ms 零能量基準點不得在 0ms 誤報「幅值較小」。
    const majorityBurstSelf = shortTimes.map(timeMs => ({
      timeMs,
      energy: timeMs === 0 ? 0 : (timeMs >= 400 && timeMs <= 1400 ? 36 : 8),
      centroidX: 0.5,
      centroidY: 0.5,
    }));
    expect(detectProfileDiffHotspots(shortRef, majorityBurstSelf).some(h => h.timeMs === 0)).toBe(false);

    // 固定相機構圖平移（24×24 向下平移 4 列）在能量相同時不得誤報 center_height。
    const shiftedRef = makeSyntheticProfile({ durationMs: 14_000 });
    const shiftedSelf = shiftedRef.map(sample => ({ ...sample, centroidY: (sample.centroidY ?? 0.5) + 4 / 24 }));
    expect(detectProfileDiffHotspots(shiftedRef, shiftedSelf)).toEqual([]);

    // 長片粗取樣（60s / 500ms 與 300s / 2500ms）且無時間偏移時，即使含 ±40% 振幅雜訊也不得誤報 timing_lag。
    for (const [durationMs, stepMs] of [[60_000, 500], [300_000, 2500]] as const) {
      const n = Math.floor(durationMs / stepMs) + 1;
      const refLong = Array.from({ length: n }, (_, i) => ({
        timeMs: i * stepMs,
        energy: i === 0 ? 0 : 12 + 4 * Math.sin(i * 0.7),
        centroidX: 0.5,
        centroidY: 0.5,
      }));
      const selfLong = refLong.map((sample, i) => ({
        ...sample,
        energy: i === 0 ? 0 : sample.energy * (1 + 0.4 * Math.sin(i * 2.3 + 0.5)),
      }));
      expect(detectProfileDiffHotspots(refLong, selfLong).some(h => h.kind === 'timing_lag')).toBe(false);
    }

    // 單側靜止（無法建立配對比例校準）時不得誤報為「無差異」；兩側輪流靜止與交錯動作都要能抓出。
    const still4s = Array.from({ length: 21 }, (_, i) => ({
      timeMs: i * 200,
      energy: 0,
      centroidX: null,
      centroidY: null,
    }));
    const moving4s = Array.from({ length: 21 }, (_, i) => ({
      timeMs: i * 200,
      energy: i === 0 ? 0 : 20,
      centroidX: 0.5,
      centroidY: 0.5,
    }));
    const selfOnly = detectProfileDiffHotspots(still4s, moving4s);
    expect(selfOnly.length).toBeGreaterThanOrEqual(1);
    expect(selfOnly.every(h => h.kind === 'motion_energy' && h.direction === '幅值較大' && h.unit === 'pts')).toBe(true);
    assertNoScoringLanguage(selfOnly);

    const refOnly = detectProfileDiffHotspots(moving4s, still4s);
    expect(refOnly.length).toBeGreaterThanOrEqual(1);
    expect(refOnly.every(h => h.kind === 'motion_energy' && h.direction === '幅值較小' && h.unit === 'pts')).toBe(true);
    assertNoScoringLanguage(refOnly);

    // 雙側皆靜止或僅含微弱雜訊（低於門檻 4）仍不得誤報。
    const noisyStill = still4s.map((sample, i) => ({ ...sample, energy: i === 0 ? 0 : 0.2 }));
    expect(detectProfileDiffHotspots(still4s, noisyStill)).toEqual([]);
    expect(detectProfileDiffHotspots(still4s, still4s)).toEqual([]);

    // 兩側動作完全不重疊（前半老師動、後半自己動）時仍應同時辨識兩側差異。
    const altRef = Array.from({ length: 21 }, (_, i) => ({
      timeMs: i * 200,
      energy: i >= 1 && i <= 10 ? 20 : 0,
      centroidX: i >= 1 && i <= 10 ? 0.5 : null,
      centroidY: i >= 1 && i <= 10 ? 0.5 : null,
    }));
    const altSelf = Array.from({ length: 21 }, (_, i) => ({
      timeMs: i * 200,
      energy: i >= 11 ? 20 : 0,
      centroidX: i >= 11 ? 0.5 : null,
      centroidY: i >= 11 ? 0.5 : null,
    }));
    const altHotspots = detectProfileDiffHotspots(altRef, altSelf);
    expect(altHotspots.some(h => h.kind === 'motion_energy' && h.direction === '幅值較小')).toBe(true);
    expect(altHotspots.some(h => h.kind === 'motion_energy' && h.direction === '幅值較大')).toBe(true);
    assertNoScoringLanguage(altHotspots);
  });

  test('橫直拍寬高比轉換與無效 hopMs 防護', () => {
    const recipe: Comparison = {
      startMs: 0,
      endMs: 4000,
      rate: 1,
      offsetMs: 0,
      selfDurationMs: 4000,
      referenceMirror: false,
      selfMirror: false,
    };
    const makeAspectTrack = (aspect: number): Track => {
      const samples = [];
      for (let t = 0; t <= 4.0001; t += 0.05) {
        const h = 0.5;
        const w = 0.2;
        const shiftHeightUnits = 0.25 * h * Math.sin(t * 2.2);
        const cx = 0.5 + shiftHeightUnits / aspect;
        samples.push({ time: Number(t.toFixed(4)), x: cx - w / 2, y: 0.5 - h / 2, width: w, height: h });
      }
      return { start: 0, end: 4, samples, held: 0 };
    };
    const landscape = makeAspectTrack(16 / 9);
    const portrait = makeAspectTrack(9 / 16);
    expect(detectTrackDiffHotspots(landscape, portrait, recipe, { refAspect: 16 / 9, selfAspect: 9 / 16 })).toEqual([]);

    // 非法或過小的 hopMs 必須安全回傳空陣列，不得陷入無窮迴圈。
    for (const badHop of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, 0.05]) {
      expect(detectTrackDiffHotspots(landscape, landscape, recipe, { hopMs: badHop })).toEqual([]);
    }
    const poseSeq = makeSyntheticPoseSequence({ durationMs: 3000 });
    for (const badHop of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, 0.05]) {
      expect(detectPoseDiffHotspots(poseSeq, poseSeq, { hopMs: badHop })).toEqual([]);
    }
  });

  test('時間格式化、資源白名單與 UI 文案不得出現分數或好壞評價用語', () => {
    expect(formatHotspotTime(4200)).toBe('0:04.2');
    expect(formatHotspotTime(65_340)).toBe('1:05.3');
    expect(formatHotspotTime(-100)).toBe('0:00.0');
    expect(webFiles).toContain('diff-hotspots.js');
    expect(webFiles).toContain('diff-hotspots-ui.js');

    const root = resolve(import.meta.dir, '../..');
    const html = readFileSync(resolve(root, 'web/index.html'), 'utf8');
    const section = html.match(/<section class="diff-hotspots"[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(section.length).toBeGreaterThan(0);
    expect(section).toContain('不打分數');
    // 移除明確的「不打分數」免責聲明後，UI 文案不得夾帶任何評分或好壞評價字詞。
    const withoutDisclaimers = section.replaceAll('不會給分數', '').replaceAll('不打分數', '');
    expect(withoutDisclaimers).not.toMatch(FORBIDDEN_WORD_PATTERN);
    const uiSource = readFileSync(resolve(root, 'web/diff-hotspots-ui.js'), 'utf8');
    const uiWithoutDisclaimers = uiSource.replaceAll('不打分數', '');
    expect(uiWithoutDisclaimers).not.toMatch(FORBIDDEN_WORD_PATTERN);
    expect(uiSource).not.toContain('innerHTML');
    // 單側啟用人物跟隨時，輪廓取樣必須兩側皆使用全畫面（track: null），避免單側裁切製造假性幅度差異。
    const mainSource = readFileSync(resolve(root, 'web/main.js'), 'utf8');
    const wiring = mainSource.match(/createDiffHotspotsUI\(\{[\s\S]*?recipe,/)?.[0] ?? '';
    expect(wiring).toContain('reference: { frame: videoFrame(reference), track: null }');
    expect(wiring).toContain('self: { frame: videoFrame(self), track: null }');
    // 動態輪廓取樣須有限度等待新影格，並於已在目標位置時提早返回。
    expect(uiSource).toContain('seekSampleFrame');
    expect(uiSource).toContain('requestVideoFrameCallback');
    expect(uiSource).toContain('FRAME_WAIT_FALLBACK_MS');
    const coreSource = readFileSync(resolve(root, 'web/diff-hotspots.js'), 'utf8');
    const coreWithoutComments = coreSource.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    expect(coreWithoutComments).not.toMatch(FORBIDDEN_WORD_PATTERN);
  });
});
