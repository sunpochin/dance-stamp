/* 檔案用途：驗證 MVE-3 Dance Semantic IR（drawLayer 投影對齊、非零起點對時、相對時間熱點與零評分原則）。所在層：tests/unit。主要關聯：scripts/qa/ai-native/dance-semantic-ir.ts。 */
import { describe, expect, test } from 'bun:test';
import {
  alignPosesByMotion,
  buildDanceSemanticIR,
  computeAutoOverlayAlignment,
  detectDiffHotspots,
} from '../../scripts/qa/ai-native/dance-semantic-ir.ts';
import { makeSyntheticPoseSequence, projectViaDrawLayer } from '../../scripts/qa/ai-native/run-mve3-semantic.ts';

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
    expect(JSON.stringify(ir)).not.toMatch(/"(?:score|grade|rating)"/);
  });

  test('自動等高疊影能經 drawLayer 精確重合重心（含偏離中心、縮放、鏡像與跨比例 16:9 vs 9:16）', () => {
    // 1. 同比例偏移＋縮放（selfHip=(0.62, 0.46), scale=0.72）
    const ref = makeSyntheticPoseSequence({ durationMs: 12_000 });
    const self = makeSyntheticPoseSequence({ durationMs: 12_000, scale: 0.72, dx: 0.12, dy: -0.06 });
    const fit = computeAutoOverlayAlignment(ref, self);
    expect(fit.confident).toBe(true);
    const pRef = projectViaDrawLayer(0.5, 0.52, { scale: 1, x: 0, y: 0 });
    const pSelf = projectViaDrawLayer(0.62, 0.46, fit);
    expect(Math.hypot(pSelf.x - pRef.x, pSelf.y - pRef.y)).toBeLessThanOrEqual(0.005);

    // 2. 偏離中心＋鏡像＋不同長寬比（ref 16:9，self 9:16 鏡像）
    const refOff = makeSyntheticPoseSequence({ durationMs: 10_000, dx: -0.2, dy: 0.05 });
    const selfOff = makeSyntheticPoseSequence({ durationMs: 10_000, scale: 0.5, dx: -0.2, dy: -0.1 });
    const fitMirrorAspect = computeAutoOverlayAlignment(refOff, selfOff, {
      refAspect: 16 / 9,
      selfAspect: 9 / 16,
      canvasAspect: 16 / 9,
      referenceMirror: false,
      selfMirror: true,
    });
    const projRef = projectViaDrawLayer(0.3, 0.57, { scale: 1, x: 0, y: 0, sourceAspect: 16 / 9 });
    const projSelf = projectViaDrawLayer(0.3, 0.42, { ...fitMirrorAspect, mirror: true, sourceAspect: 9 / 16 });
    expect(Math.hypot(projSelf.x - projRef.x, projSelf.y - projRef.y)).toBeLessThanOrEqual(0.005);
  });

  test('Top-3 客觀差異熱點能精確定位部位、方向與時間且純延遲不衍生假手臂熱點', () => {
    const ref = makeSyntheticPoseSequence({ durationMs: 16_000 });
    const self = makeSyntheticPoseSequence({
      durationMs: 16_000,
      leftArmDeltaAtMs: { start: 3500, end: 4600, deltaDeg: -28 },
      hipLiftAtMs: { start: 8000, end: 9000, deltaPct: 12 },
      localLagAtMs: { start: 11000, end: 14000, lagMs: 200 },
    });

    const hotspots = detectDiffHotspots(ref, self, { offsetMs: 0 });
    expect(hotspots.length).toBe(3);

    const arm = hotspots.find(h => h.kind === 'limb_angle')!;
    const hip = hotspots.find(h => h.kind === 'center_height')!;
    const lag = hotspots.find(h => h.kind === 'timing_lag')!;

    expect(arm.bodyPart).toBe('left_arm');
    expect(arm.direction).toBe('低於老師');
    expect(Math.abs(arm.magnitude - 28)).toBeLessThanOrEqual(5);
    expect(arm.timeMs).toBeGreaterThanOrEqual(3500);
    expect(arm.timeMs).toBeLessThanOrEqual(4600);

    expect(hip.bodyPart).toBe('center_of_mass');
    expect(hip.direction).toBe('偏高');
    expect(Math.abs(hip.magnitude - 12)).toBeLessThanOrEqual(3);

    expect(lag.bodyPart).toBe('full_body');
    expect(Math.abs(lag.magnitude - 200)).toBeLessThanOrEqual(50);

    // 僅注入純局部延遲時，不得衍生額外的手臂角度熱點。
    const lagOnlySelf = makeSyntheticPoseSequence({
      durationMs: 16_000,
      localLagAtMs: { start: 11000, end: 14000, lagMs: 200 },
    });
    const lagOnlyHotspots = detectDiffHotspots(ref, lagOnlySelf, { offsetMs: 0 });
    expect(lagOnlyHotspots.some(h => h.kind === 'limb_angle')).toBe(false);
  });

  test('無聲兜底與非零起始時間戳：ref 與 self 起點不同時仍算出精確 offsetMs 與合法相對 IR 時間', () => {
    const refShiftedStart = makeSyntheticPoseSequence({ durationMs: 16_000, startMs: 5000 });
    const selfWithShift = makeSyntheticPoseSequence({
      durationMs: 16_000,
      startMs: 3000,
      timeShiftMs: 1400,
      leftArmDeltaAtMs: { start: 8500, end: 9600, deltaDeg: -28 },
    });
    // ref 與 self 原點差 2000ms 且 self 內容又晚 1400ms：
    // 當 ref_time = 5000（內容 t=5s），self 須在 self_time = 5000 + 1400 = 6400 取樣（因為 startMs=3000 涵蓋 [3000, 19000]），因此正確 offsetMs = +1400ms。
    const sync = alignPosesByMotion(refShiftedStart, selfWithShift);
    expect(sync.confident).toBe(true);
    expect(Math.abs(sync.offsetMs - 1400)).toBeLessThanOrEqual(100);

    // 若內容時間完全不變，僅 ref 切片從 t=2000 開始、self 從 t=0 開始，則 t_self = t_ref - 2000（offsetMs = -2000ms）。
    const refSlice = makeSyntheticPoseSequence({ durationMs: 14_000, startMs: 2000, timeShiftMs: 2000 });
    const selfSlice = makeSyntheticPoseSequence({ durationMs: 14_000, startMs: 0, timeShiftMs: 0 });
    const sliceSync = alignPosesByMotion(refSlice, selfSlice);
    expect(sliceSync.confident).toBe(true);
    expect(Math.abs(sliceSync.offsetMs - (-2000))).toBeLessThanOrEqual(100);

    const irNonZero = buildDanceSemanticIR(refShiftedStart, selfWithShift, { offsetMs: 1400 });
    expect(irNonZero.clipStartMs).toBe(5000);
    expect(irNonZero.durationMs).toBe(16_000);
    for (const spot of irNonZero.hotspots) {
      expect(spot.windowStartMs).toBeGreaterThanOrEqual(0);
      expect(spot.windowEndMs).toBeLessThanOrEqual(irNonZero.durationMs);
    }
  });

  test('空序列、非正 hopMs 或未排序時間戳應安全處理', () => {
    expect(computeAutoOverlayAlignment([], []).confident).toBe(false);
    expect(alignPosesByMotion([], []).confident).toBe(false);
    expect(() => alignPosesByMotion([], [], { hopMs: 0 })).toThrow();
    const unsorted = makeSyntheticPoseSequence({ durationMs: 3000 }).reverse();
    expect(() => alignPosesByMotion(unsorted, unsorted)).toThrow();
  });
});
