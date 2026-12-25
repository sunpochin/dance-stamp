/* 檔案用途：驗證 MVE-6 第三波功能（8 拍切片、手勢誤觸防護、以舞找舞指紋與第 1 vs 5 回進步對照）。所在層：tests/unit。主要關聯：scripts/qa/ai-native/wave3-dance-ai.ts。 */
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
  test('自動 8 拍切片能跳過 8 秒老師講解段並精準切出 6 個 8 拍', () => {
    const hopMs = 50;
    const total = Math.round(32_000 / hopMs);
    const audio = Array.from({ length: total }, (_, i) => (i * hopMs < 8000 ? 0.55 : 0.8));
    const motion = Array.from({ length: total }, (_, i) => (i * hopMs < 8000 ? 0.05 : 0.75));

    const res = segmentEightCounts(audio, motion, hopMs, 120);
    expect(Math.abs(res.danceStartMs - 8000)).toBeLessThanOrEqual(250);
    expect(res.eightCountDurationMs).toBe(4000);
    expect(res.segments.length).toBe(6);
    expect(res.segments[0].label).toBe('第 1 個 8 拍');
  });

  test('手勢遙控僅於連續靜止 1.5 秒以上觸發，動態甩手絕不誤觸', () => {
    const dynamic = makeDistinctDanceMove(3, 4000);
    expect(detectHandsFreeGesture(dynamic)).toEqual([]);

    const shortHold = makeStaticGestureSequence('raise_right_hand', 900);
    expect(detectHandsFreeGesture(shortHold)).toEqual([]);

    const validHold = makeStaticGestureSequence('arms_cross_overhead', 1800);
    const events = detectHandsFreeGesture(validHold);
    expect(events.length).toBe(1);
    expect(events[0].gesture).toBe('arms_cross_overhead');
  });

  test('以舞找舞指紋小於 4 KB 且具備縮放平移不變性', () => {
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
  });

  test('第 1 回 vs 第 5 回對照只呈現客觀延遲變化且不含評分欄位', () => {
    const res = comparePracticeProgress([
      { attemptIndex: 1, rate: 0.5, meanLagMs: 260, hotspotCount: 3 },
      { attemptIndex: 4, rate: 0.5, meanLagMs: 75, hotspotCount: 1 },
      { attemptIndex: 5, rate: 0.5, meanLagMs: 70, hotspotCount: 1 },
    ]);
    expect(res.lagReductionMs).toBe(190);
    expect(res.suggestedNextRate).toBe(0.75);
    expect(JSON.stringify(res)).not.toMatch(/"(?:score|grade|rating)"/);
  });
});
