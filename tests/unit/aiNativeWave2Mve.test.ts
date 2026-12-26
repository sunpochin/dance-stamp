/* 檔案用途：驗證 MVE-4／MVE-5 Tier 0 筆記產出、強化版零幻覺／零評分守衛、意圖解析與 Tool Registry 深度隔離。所在層：tests/unit。主要關聯：scripts/qa/ai-native/note-drafts.ts。 */
import { describe, expect, test } from 'bun:test';
import { buildDanceSemanticIR } from '../../scripts/qa/ai-native/dance-semantic-ir.ts';
import { makeSyntheticPoseSequence } from '../../scripts/qa/ai-native/run-mve3-semantic.ts';
import {
  buildDeterministicNoteDrafts,
  createDanceToolRegistry,
  hasForbiddenScoringText,
  parseDanceIntent,
  validateGroundedDrafts,
} from '../../scripts/qa/ai-native/note-drafts.ts';

function makeSampleIr(startMs = 0) {
  const ref = makeSyntheticPoseSequence({ durationMs: 16_000, startMs });
  const self = makeSyntheticPoseSequence({
    durationMs: 16_000,
    startMs,
    scale: 0.72,
    dx: 0.12,
    dy: -0.06,
    leftArmDeltaAtMs: { start: startMs + 3500, end: startMs + 4600, deltaDeg: -28 },
    hipLiftAtMs: { start: startMs + 8000, end: startMs + 9000, deltaPct: 12 },
    localLagAtMs: { start: startMs + 11000, end: startMs + 14000, lagMs: 200 },
  });
  return buildDanceSemanticIR(ref, self, { offsetMs: 0 });
}

describe('MVE-4 / MVE-5 接地筆記與 WebMCP 工具層', () => {
  test('Tier 0 確定性筆記在零起點與非零起點影片皆通過零幻覺與零評分守衛', () => {
    for (const startMs of [0, 5000]) {
      const ir = makeSampleIr(startMs);
      const drafts = buildDeterministicNoteDrafts(ir);
      expect(drafts.length).toBe(3);

      const check = validateGroundedDrafts(drafts, ir);
      expect(check.ok).toBe(true);
      expect(check.violations).toEqual([]);
    }
  });

  test('評分守衛不誤傷正常練舞時間詞，且確實攔截全形、英文及分數變體', () => {
    expect(hasForbiddenScoringText('1分30秒進拍')).toBe(false);
    expect(hasForbiddenScoringText('1分30.5秒進拍')).toBe(false);
    expect(hasForbiddenScoringText('2026/9/10 練習 4分音符')).toBe(false);
    expect(hasForbiddenScoringText('練 2 分鐘 A-B 循環')).toBe(false);
    for (const bad of ['這段 85分', '８５分', 'scored 90', '9/10', 'A+', '這段：A+', '90 pts', '分數：90', '得分85', '85/100pts']) {
      expect(hasForbiddenScoringText(bad)).toBe(true);
    }
  });

  test('守衛必須攔截非陣列、重複 ID、無效速率、未涵蓋熱點、捏造數據與主觀評分', () => {
    const ir = makeSampleIr();
    expect(validateGroundedDrafts('not-array', ir).ok).toBe(false);

    const base = buildDeterministicNoteDrafts(ir);
    const spot0 = ir.hotspots[0];
    const tampered = [
      { ...base[0], id: 'dup', hotspotId: spot0.id, startMs: spot0.windowStartMs, endMs: spot0.windowStartMs + 10 },
      { ...base[1], id: 'dup', title: '', suggestedRate: 99 },
      { ...base[2], title: '這段 85分', note: '表現 85/100pts' },
    ];
    const check = validateGroundedDrafts(tampered, ir);
    expect(check.ok).toBe(false);
    expect(check.violations.length).toBeGreaterThanOrEqual(4);

    // Codex PRRT_kwDOVY7M3M7JAAge：即使 hotspotId 與時間皆合法，捏造錯誤部位與數值也必須被擋下。
    const hallucinatedClaim = [{
      ...base[0],
      title: '右臂高於老師',
      note: '右臂高於老師 90°，延遲 800 ms',
    }];
    const claimCheck = validateGroundedDrafts(hallucinatedClaim, ir);
    expect(claimCheck.ok).toBe(false);
    expect(claimCheck.violations.some(v => v.includes('量測敘述') || v.includes('錯置部位'))).toBe(true);
  });

  test('自然語言意圖解析過濾日期、子字串速率、無效秒數與否定子句', () => {
    expect(parseDanceIntent('2026-12 練習 10.5倍，不要開疊影，關閉對齊', { offsetMs: 300 })).toEqual([]);
    expect(parseDanceIntent('0:90 到 0:95 循環')).toEqual([]);
    const okActions = parseDanceIntent('把 0:04 到 0:09 放慢到 0.75 倍循環，並開啟自動疊影', {
      overlay: { scale: 1.38, x: -0.1, y: 0.05 },
      durationMs: 16_000,
    });
    expect(okActions.map(a => a.tool)).toEqual(['set_loop', 'auto_overlay_fit']);
  });

  test('5 工具結果與內部狀態完全深隔離，越界或評分拒絕不改變既有狀態', () => {
    const ir = makeSampleIr();
    const registry = createDanceToolRegistry({
      durationMs: ir.durationMs,
      offsetMs: 0,
      rate: 1,
      loopStartMs: null,
      loopEndMs: null,
      overlay: { scale: 1, x: 0, y: 0 },
      markers: [],
      hotspots: ir.hotspots,
    });

    const overlayRes = registry.call('auto_overlay_fit', { scale: 1.2, x: 0.1, y: -0.1 });
    const diffsRes = registry.call('inspect_diffs', { maxHotspots: 3 });
    const markerRes = registry.call('create_marker_draft', buildDeterministicNoteDrafts(ir)[0]);
    expect(overlayRes.ok && diffsRes.ok && markerRes.ok).toBe(true);

    // 刻意竄改回傳 result 物件，確認內部狀態不被污染。
    (overlayRes.result as { scale: number }).scale = 999;
    (diffsRes.result as Array<{ magnitude: number }>)[0].magnitude = 777;
    (markerRes.result as { title: string }).title = '100分 評分';

    const cleanState = registry.getState();
    expect(cleanState.overlay.scale).toBe(1.2);
    expect(cleanState.hotspots[0].magnitude).not.toBe(777);
    expect(cleanState.markers[0].title).not.toContain('100分');

    const snapshot = JSON.stringify(cleanState);
    expect(registry.call('set_loop', { startMs: 1000, endMs: 99_999, rate: 0.75 }).ok).toBe(false);
    expect(registry.call('create_marker_draft', { hotspotId: 'missing', startMs: 1000, endMs: 3000, title: '筆記', note: '內容' }).ok).toBe(false);
    expect(registry.call('create_marker_draft', { startMs: 1000, endMs: 3000, title: '1分30秒', note: 'ok' }).ok).toBe(true);
    // 撤銷剛才合法新增以驗證拒絕案例確實不改狀態
    const afterValid = JSON.stringify(registry.getState());
    expect(registry.call('create_marker_draft', { startMs: 1000, endMs: 3000, title: '85分', note: '不錯' }).ok).toBe(false);
    expect(registry.call('auto_overlay_fit', { scale: 10, x: 0, y: 0 }).ok).toBe(false);
    expect(JSON.stringify(registry.getState())).toBe(afterValid);
    expect(snapshot).not.toBe(afterValid);
  });
});
