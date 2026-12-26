/* 檔案用途：驗證 MVE-6 第三波功能（8 拍切片、時間不變手勢防誤觸、以舞找舞指紋與進步對照）。所在層：tests/unit。主要關聯：scripts/qa/ai-native/wave3-dance-ai.ts。 */
import { describe, expect, test } from 'bun:test';
import {
  comparePracticeProgress,
  detectHandsFreeGesture,
  extractPoseFingerprint,
  searchSimilarMoves,
  segmentEightCounts,
} from '../../scripts/qa/ai-native/wave3-dance-ai.ts';
import { makeDistinctDanceMove, makeStaticGestureSequence } from '../../scripts/qa/ai-native/run-mve6-wave3.ts';

describe('MVE-6 第三波 AI-Native 練舞功能原型', () => {
  test('自動 8 拍切片能跳過 8 秒老師講解段，且純說話片段不硬切片', () => {
    const hopMs = 50;
    const total = Math.round(32_000 / hopMs);
    const audio = Array.from({ length: total }, (_, i) => (i * hopMs < 8000 ? 0.55 : 0.8));
    const motion = Array.from({ length: total }, (_, i) => (i * hopMs < 8000 ? 0.05 : 0.75));

    const res = segmentEightCounts(audio, motion, hopMs, 120);
    expect(res.detected).toBe(true);
    expect(res.danceStartMs).toBe(8000);
    expect(res.eightCountDurationMs).toBe(4000);
    expect(res.segments.length).toBe(6);
    expect(res.segments[0].label).toBe('第 1 個 8 拍');

    // 純說話低動作能量負控制：不應切片
    const talkingOnly = segmentEightCounts(audio, new Float64Array(total).fill(0.05), hopMs, 120);
    expect(talkingOnly.detected).toBe(false);
    expect(talkingOnly.danceStartMs).toBeNull();
    expect(talkingOnly.segments).toEqual([]);
  });

  test('手勢遙控嚴格防護：孤立斷層、60fps 快速晃動與慢速滑動皆不誤觸', () => {
    const dynamic = makeDistinctDanceMove(3, 4000);
    expect(detectHandsFreeGesture(dynamic)).toEqual([]);

    const shortHold = makeStaticGestureSequence('raise_right_hand', 900);
    expect(detectHandsFreeGesture(shortHold)).toEqual([]);

    // 1. 孤立兩幀間隔 2000ms（超過 maxGapMs）及中間混入 NaN 時間戳：皆不得誤觸
    const gapped = makeStaticGestureSequence('raise_right_hand', 100, 10).slice(0, 1);
    gapped.push({ ...gapped[0], timeMs: Number.NaN });
    gapped.push({ ...gapped[0], timeMs: 2000 });
    expect(detectHandsFreeGesture(gapped)).toEqual([]);

    // 2. 60fps 快速來回擺動（每幀小於 0.025 span 但實際每秒 1.2 span）：不得誤觸
    const fast60fps = makeStaticGestureSequence('raise_right_hand', 1800, 60).map((f, idx) => {
      const lm = f.landmarks.map(p => ({ ...p }));
      lm[16].x += 0.008 * Math.sin(idx * 0.7);
      return { timeMs: f.timeMs, landmarks: lm };
    });
    expect(detectHandsFreeGesture(fast60fps)).toEqual([]);

    // 3. 慢速連續滑移（每幀微移但 1.5s 累計偏移 > 0.25 span）：不得誤觸
    const slowDrift = makeStaticGestureSequence('raise_right_hand', 1800, 10).map((f, idx) => {
      const lm = f.landmarks.map(p => ({ ...p }));
      lm[16].x += idx * 0.008;
      return { timeMs: f.timeMs, landmarks: lm };
    });
    expect(detectHandsFreeGesture(slowDrift)).toEqual([]);

    const validHold = makeStaticGestureSequence('arms_cross_overhead', 1800);
    const events = detectHandsFreeGesture(validHold);
    expect(events.length).toBe(1);
    expect(events[0].gesture).toBe('arms_cross_overhead');
  });

  test('以舞找舞指紋小於 4 KB、拒絕維度不符且具備縮放平移與長寬比校正', () => {
    const lib = Array.from({ length: 12 }, (_, i) => extractPoseFingerprint(`m-${i}`, `Move ${i}`, makeDistinctDanceMove(i)));
    expect(Math.max(...lib.map(item => item.byteSize))).toBeLessThan(4096);

    const shiftedQuery = makeDistinctDanceMove(5).map(f => ({
      timeMs: f.timeMs,
      landmarks: f.landmarks.map(p => ({ ...p, x: p.x * 0.75 + 0.1, y: p.y * 0.75 + 0.05 })),
    }));
    const queryFp = extractPoseFingerprint('q-5', 'Query', shiftedQuery);
    const hits = searchSimilarMoves(queryFp, lib, 3);
    expect(hits[0].id).toBe('m-5');
    expect(hits[0].similarity).toBeGreaterThan(0.95);
    expect(searchSimilarMoves(queryFp, lib, -1)).toEqual([]);

    const badQuery = extractPoseFingerprint('bad', 'Bad', shiftedQuery, { bins: 4 });
    expect(() => searchSimilarMoves(badQuery, lib, 3)).toThrow();
  });

  test('第 1 回 vs 第 5 回對照正確處理負延遲（提早）與無序輸入且不含評分', () => {
    const res = comparePracticeProgress([
      { attemptIndex: 5, rate: 0.5, meanLagMs: 70, hotspotCount: 1 },
      { attemptIndex: 1, rate: 0.5, meanLagMs: 260, hotspotCount: 3 },
      { attemptIndex: 4, rate: 0.5, meanLagMs: 75, hotspotCount: 1 },
    ]);
    expect(res.lagReductionMs).toBe(190);
    expect(res.suggestedNextRate).toBe(0.75);
    expect(JSON.stringify(res)).not.toMatch(/"(?:score|grade|rating)"/);

    // 負延遲 -190ms（早 190ms）不得因為 -190 < 80 就建議提速
    const earlyRes = comparePracticeProgress([
      { attemptIndex: 1, rate: 0.5, meanLagMs: -200, hotspotCount: 2 },
      { attemptIndex: 2, rate: 0.5, meanLagMs: -190, hotspotCount: 2 },
    ]);
    expect(earlyRes.lagReductionMs).toBe(10);
    expect(earlyRes.suggestedNextRate).toBeNull();
  });
});
