/* 檔案用途：驗證 MVE-4／MVE-5 Tier 0 筆記產出、零幻覺／零評分守衛、意圖解析與 Tool Registry 狀態保全。所在層：tests/unit。主要關聯：scripts/qa/ai-native/note-drafts.ts。 */
import { describe, expect, test } from 'bun:test';
import { buildDanceSemanticIR } from '../../scripts/qa/ai-native/dance-semantic-ir.ts';
import { makeSyntheticPoseSequence } from '../../scripts/qa/ai-native/run-mve3-semantic.ts';
import {
  buildDeterministicNoteDrafts,
  createDanceToolRegistry,
  parseDanceIntent,
  validateGroundedDrafts,
} from '../../scripts/qa/ai-native/note-drafts.ts';

function makeSampleIr() {
  const ref = makeSyntheticPoseSequence({ durationMs: 16_000 });
  const self = makeSyntheticPoseSequence({
    durationMs: 16_000,
    scale: 0.72,
    dx: 0.12,
    dy: -0.06,
    leftArmDeltaAtMs: { start: 3500, end: 4600, deltaDeg: -28 },
    hipLiftAtMs: { start: 8000, end: 9000, deltaPct: 12 },
    localLagAtMs: { start: 11000, end: 14000, lagMs: 200 },
  });
  return buildDanceSemanticIR(ref, self, { offsetMs: 0 });
}

describe('MVE-4 / MVE-5 接地筆記與 WebMCP 工具層', () => {
  test('Tier 0 確定性筆記全部通過零幻覺與零評分守衛', () => {
    const ir = makeSampleIr();
    const drafts = buildDeterministicNoteDrafts(ir);
    expect(drafts.length).toBe(3);

    const check = validateGroundedDrafts(drafts, ir);
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  test('守衛必須攔截捏造時間戳與主觀評分文字', () => {
    const ir = makeSampleIr();
    const base = buildDeterministicNoteDrafts(ir);
    const tampered = [
      { ...base[0], hotspotId: 'hotspot-999' },
      { ...base[1], startMs: 0, endMs: 200 },
      { ...base[2], title: '這段 85分', note: '表現 85/100 評分良好' },
    ];
    const check = validateGroundedDrafts(tampered, ir);
    expect(check.ok).toBe(false);
    expect(check.violations.length).toBeGreaterThanOrEqual(3);
  });

  test('自然語言意圖解析可轉為確定性工具序列且 5 工具越界時保留原狀態', () => {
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

    const actions = parseDanceIntent('把 0:04 到 0:09 放慢到 0.75 倍循環，並開啟自動疊影', {
      overlay: { scale: ir.overlayAlignment.scale, x: ir.overlayAlignment.x, y: ir.overlayAlignment.y },
    });
    expect(actions.map(a => a.tool)).toEqual(['set_loop', 'auto_overlay_fit']);
    for (const act of actions) expect(registry.call(act.tool, act.args).ok).toBe(true);
    expect(registry.call('auto_align', { offsetMs: 1400, rate: 0.75 }).ok).toBe(true);
    expect(registry.call('inspect_diffs', { maxHotspots: 3 }).ok).toBe(true);
    expect(registry.call('create_marker_draft', buildDeterministicNoteDrafts(ir)[0]).ok).toBe(true);

    const snapshot = JSON.stringify(registry.getState());
    expect(registry.call('set_loop', { startMs: 1000, endMs: 99_999, rate: 0.75 }).ok).toBe(false);
    expect(registry.call('create_marker_draft', { startMs: 1000, endMs: 3000, title: '85分', note: '不錯' }).ok).toBe(false);
    expect(registry.call('auto_overlay_fit', { scale: 10, x: 0, y: 0 }).ok).toBe(false);
    expect(JSON.stringify(registry.getState())).toBe(snapshot);
  });
});
