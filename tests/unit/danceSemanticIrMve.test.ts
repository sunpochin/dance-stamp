/* 檔案用途：驗證 MVE-3 Dance Semantic IR（閉式疊影、Top-3 客觀差異、無聲對時與零評分原則）。所在層：tests/unit。主要關聯：scripts/qa/ai-native/dance-semantic-ir.ts。 */
import { describe, expect, test } from 'bun:test';
import {
  alignPosesByMotion,
  buildDanceSemanticIR,
  computeAutoOverlayAlignment,
  detectDiffHotspots,
} from '../../scripts/qa/ai-native/dance-semantic-ir.ts';
import { makeSyntheticPoseSequence } from '../../scripts/qa/ai-native/run-mve3-semantic.ts';

describe('MVE-3 Dance Semantic IR 與閉式對齊', () => {
  test('相同骨架負控制：疊影參數近似單位變換且零誤報熱點', () => {
    const ref = makeSyntheticPoseSequence({ durationMs: 14_000 });
    const self = makeSyntheticPoseSequence({ durationMs: 14_000 });
    const ir = buildDanceSemanticIR(ref, self, { offsetMs: 0 });

    expect(ir.overlayAlignment.confident).toBe(true);
    expect(Math.abs(ir.overlayAlignment.scale - 1)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(ir.overlayAlignment.x)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(ir.overlayAlignment.y)).toBeLessThanOrEqual(0.01);
    expect(ir.hotspots).toEqual([]);
    // 嚴格禁止出現任何主觀評分欄位。
    expect(JSON.stringify(ir)).not.toMatch(/"(?:score|grade|rating)"/);
  });

  test('自動等高疊影能準確還原 0.72× 縮放與平移偏移（誤差 <= 3%）', () => {
    const ref = makeSyntheticPoseSequence({ durationMs: 12_000 });
    const self = makeSyntheticPoseSequence({ durationMs: 12_000, scale: 0.72, dx: 0.12, dy: -0.06 });
    const fit = computeAutoOverlayAlignment(ref, self);

    expect(fit.confident).toBe(true);
    expect(Math.abs(fit.scale - 1 / 0.72) / (1 / 0.72)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(fit.x - (-0.12))).toBeLessThanOrEqual(0.03);
    expect(Math.abs(fit.y - 0.06)).toBeLessThanOrEqual(0.03);
  });

  test('Top-3 客觀差異熱點能精確定位手臂角度、重心高低與局部時間延遲', () => {
    const ref = makeSyntheticPoseSequence({ durationMs: 16_000 });
    const self = makeSyntheticPoseSequence({
      durationMs: 16_000,
      leftArmDeltaAtMs: { start: 3500, end: 4600, deltaDeg: -28 },
      hipLiftAtMs: { start: 8000, end: 9000, deltaPct: 12 },
      localLagAtMs: { start: 11000, end: 14000, lagMs: 200 },
    });

    const hotspots = detectDiffHotspots(ref, self, { offsetMs: 0 });
    expect(hotspots.length).toBe(3);

    const arm = hotspots.find(h => h.kind === 'limb_angle');
    const hip = hotspots.find(h => h.kind === 'center_height');
    const lag = hotspots.find(h => h.kind === 'timing_lag');

    expect(arm).toBeDefined();
    expect(Math.abs(arm!.magnitude - 28)).toBeLessThanOrEqual(5);
    expect(hip).toBeDefined();
    expect(Math.abs(hip!.magnitude - 12)).toBeLessThanOrEqual(3);
    expect(lag).toBeDefined();
    expect(Math.abs(lag!.magnitude - 200)).toBeLessThanOrEqual(50);
  });

  test('無聲兜底：純骨架速度包絡能偵測 +1400ms 偏移且誤差 <= 100ms', () => {
    const ref = makeSyntheticPoseSequence({ durationMs: 16_000 });
    const self = makeSyntheticPoseSequence({ durationMs: 16_000, timeShiftMs: 1400 });
    const sync = alignPosesByMotion(ref, self);

    expect(sync.confident).toBe(true);
    expect(Math.abs(sync.offsetMs - 1400)).toBeLessThanOrEqual(100);
  });

  test('空序列或低可見度資料應標記 confident=false，不硬算錯誤參數', () => {
    const emptyFit = computeAutoOverlayAlignment([], []);
    expect(emptyFit.confident).toBe(false);
    expect(emptyFit.scale).toBe(1);

    const syncEmpty = alignPosesByMotion([], []);
    expect(syncEmpty.confident).toBe(false);
  });
});
