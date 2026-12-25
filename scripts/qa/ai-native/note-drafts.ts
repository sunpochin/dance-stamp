/* 檔案用途：Tier 0 確定性練舞筆記、零幻覺與零評分守衛、自然語言意圖解析及 WebMCP 共用工具層（MVE-4／MVE-5）。所在層：scripts/qa/ai-native。主要關聯：dance-semantic-ir.ts、mve4-runner.js、aiNativeWave2Mve.test.ts。 */
import type { DanceSemanticIR, DiffHotspot } from './dance-semantic-ir.ts';

export interface MarkerDraft {
  id: string;
  hotspotId: string;
  startMs: number;
  endMs: number;
  title: string;
  note: string;
  suggestedRate: 0.5 | 0.75 | 1;
  source: 'tier0-deterministic' | 'chrome-built-in-ai';
}

export interface GroundingValidationResult {
  ok: boolean;
  violations: string[];
}

export interface DanceToolState {
  durationMs: number;
  offsetMs: number;
  rate: 0.5 | 0.75 | 1;
  loopStartMs: number | null;
  loopEndMs: number | null;
  overlay: { scale: number; x: number; y: number };
  markers: Array<{ id: string; hotspotId?: string; startMs: number; endMs: number; title: string; note: string }>;
  hotspots: DiffHotspot[];
}

export interface ToolCallResult {
  ok: boolean;
  tool: string;
  error?: string;
  result?: unknown;
  state: DanceToolState;
}

export interface ParsedIntentAction {
  tool: 'set_loop' | 'auto_overlay_fit' | 'auto_align' | 'inspect_diffs';
  args: Record<string, unknown>;
}

// 嚴格禁止出現主觀評分、等第或分數用語，遵守 PRODUCT_PLAN.md 不做 AI 評分的原則。
const FORBIDDEN_SCORING_PATTERN = /(?:評分|滿分|\b\d{1,3}\s*\/\s*100\b|\b(?:score|grade|rating)\b|(?:^|[^\d])\d{1,3}\s*分(?!鐘))/i;

function formatMsShort(ms: number): string {
  const sec = Math.max(0, ms) / 1000;
  const mins = Math.floor(sec / 60);
  const rem = (sec - mins * 60).toFixed(1).padStart(4, '0');
  return `${String(mins).padStart(2, '0')}:${rem}`;
}

/**
 * Tier 0 確定性模板引擎：在 Safari / iOS 或無內建 LLM 的環境下 0ms 產出完全接地的練習筆記草稿。
 */
export function buildDeterministicNoteDrafts(ir: DanceSemanticIR): MarkerDraft[] {
  return ir.hotspots.map((spot, idx) => {
    const labelMap: Record<DiffHotspot['kind'], string> = {
      timing_lag: '節奏時間差',
      limb_angle: '手部角度差',
      center_height: '重心高度差',
    };
    const rate: 0.5 | 0.75 | 1 = spot.kind === 'timing_lag' ? 0.75 : 0.5;
    const tipMap: Record<DiffHotspot['kind'], string> = {
      timing_lag: `用 ${rate}× 循環確認啟動拍點，先把進入時機對齊示範。`,
      limb_angle: `先在鏡像＋疊影下定格檢查舉手高度，再用 ${rate}× 帶過。`,
      center_height: `注意蹲低幅度與膝蓋彈性，用 ${rate}× 對照雙髖高度變化。`,
    };
    return {
      id: `draft-${idx + 1}`,
      hotspotId: spot.id,
      startMs: spot.windowStartMs,
      endMs: spot.windowEndMs,
      title: `${formatMsShort(spot.timeMs)} ${labelMap[spot.kind]}`,
      note: `${spot.summary}；${tipMap[spot.kind]}`,
      suggestedRate: rate,
      source: 'tier0-deterministic',
    };
  });
}

/**
 * 零幻覺與零評分守衛：確保每筆草稿的時間戳與事件都真實來自 IR，且不含任何打分數文字。
 */
export function validateGroundedDrafts(drafts: MarkerDraft[], ir: DanceSemanticIR): GroundingValidationResult {
  const violations: string[] = [];
  const hotspotMap = new Map(ir.hotspots.map(h => [h.id, h]));

  for (const draft of drafts) {
    const spot = hotspotMap.get(draft.hotspotId);
    if (!spot) {
      violations.push(`草稿 ${draft.id} 引用了不存在的 hotspotId: ${draft.hotspotId}`);
      continue;
    }
    if (!Number.isFinite(draft.startMs) || !Number.isFinite(draft.endMs) || draft.startMs < 0 || draft.endMs > ir.durationMs || draft.endMs <= draft.startMs) {
      violations.push(`草稿 ${draft.id} 時間區間 [${draft.startMs}, ${draft.endMs}] 超出影片範圍 [0, ${ir.durationMs}]`);
    }
    // 時間戳必須緊貼對應熱點視窗，防止小模型捏造未觀測到的片段。
    if (Math.abs(draft.startMs - spot.windowStartMs) > 1000 || Math.abs(draft.endMs - spot.windowEndMs) > 1000) {
      violations.push(`草稿 ${draft.id} 時間區間偏離對應熱點 ${spot.id} 超過 1000ms`);
    }
    const text = `${draft.title} ${draft.note}`;
    if (FORBIDDEN_SCORING_PATTERN.test(text)) {
      violations.push(`草稿 ${draft.id} 含禁止的主觀評分字樣`);
    }
  }

  return { ok: violations.length === 0, violations };
}

function cloneState(state: DanceToolState): DanceToolState {
  return structuredClone(state);
}

/**
 * 建立受嚴格 Schema 與狀態保全約束的 5 個語意工具，供站內意圖列與 WebMCP 共用。
 */
export function createDanceToolRegistry(initialState: DanceToolState) {
  let state = cloneState(initialState);

  const tools = [
    {
      name: 'auto_align',
      description: '設定兩支影片的時間偏移毫秒與比較速率 (0.5 / 0.75 / 1)',
      inputSchema: {
        type: 'object',
        properties: {
          offsetMs: { type: 'integer', minimum: -300000, maximum: 300000 },
          rate: { type: 'number', enum: [0.5, 0.75, 1] },
        },
        required: ['offsetMs', 'rate'],
      },
      execute: (args: { offsetMs: number; rate: 0.5 | 0.75 | 1 }): ToolCallResult => {
        if (!Number.isSafeInteger(args?.offsetMs) || Math.abs(args.offsetMs) > 300_000 || ![0.5, 0.75, 1].includes(args?.rate)) {
          return { ok: false, tool: 'auto_align', error: '無效的對齊偏移或速度參數，已保留原狀態。', state: cloneState(state) };
        }
        state.offsetMs = args.offsetMs;
        state.rate = args.rate;
        return { ok: true, tool: 'auto_align', result: { offsetMs: state.offsetMs, rate: state.rate }, state: cloneState(state) };
      },
    },
    {
      name: 'inspect_diffs',
      description: '讀取客觀動作差異熱點清單（不含主觀評分）',
      inputSchema: {
        type: 'object',
        properties: {
          maxHotspots: { type: 'integer', minimum: 1, maximum: 5 },
        },
        required: [],
      },
      execute: (args: { maxHotspots?: number } = {}): ToolCallResult => {
        const limit = args.maxHotspots ?? 3;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5) {
          return { ok: false, tool: 'inspect_diffs', error: 'maxHotspots 必須為 1 到 5 的整數。', state: cloneState(state) };
        }
        return { ok: true, tool: 'inspect_diffs', result: state.hotspots.slice(0, limit), state: cloneState(state) };
      },
    },
    {
      name: 'set_loop',
      description: '設定 A-B 慢速練習循環區間與播放速率',
      inputSchema: {
        type: 'object',
        properties: {
          startMs: { type: 'integer', minimum: 0 },
          endMs: { type: 'integer', minimum: 1 },
          rate: { type: 'number', enum: [0.5, 0.75, 1] },
        },
        required: ['startMs', 'endMs', 'rate'],
      },
      execute: (args: { startMs: number; endMs: number; rate: 0.5 | 0.75 | 1 }): ToolCallResult => {
        if (
          !Number.isSafeInteger(args?.startMs)
          || !Number.isSafeInteger(args?.endMs)
          || args.startMs < 0
          || args.endMs <= args.startMs
          || args.endMs > state.durationMs
          || ![0.5, 0.75, 1].includes(args?.rate)
        ) {
          return { ok: false, tool: 'set_loop', error: '循環區間越界或速度無效，已保留原狀態。', state: cloneState(state) };
        }
        state.loopStartMs = args.startMs;
        state.loopEndMs = args.endMs;
        state.rate = args.rate;
        return { ok: true, tool: 'set_loop', result: { startMs: state.loopStartMs, endMs: state.loopEndMs, rate: state.rate }, state: cloneState(state) };
      },
    },
    {
      name: 'create_marker_draft',
      description: '新增一條不含評分的練舞時間標記筆記',
      inputSchema: {
        type: 'object',
        properties: {
          hotspotId: { type: 'string' },
          startMs: { type: 'integer', minimum: 0 },
          endMs: { type: 'integer', minimum: 1 },
          title: { type: 'string', minLength: 1 },
          note: { type: 'string' },
        },
        required: ['startMs', 'endMs', 'title', 'note'],
      },
      execute: (args: { hotspotId?: string; startMs: number; endMs: number; title: string; note: string }): ToolCallResult => {
        const title = String(args?.title ?? '').trim();
        const note = String(args?.note ?? '').trim();
        if (
          !title
          || !Number.isSafeInteger(args?.startMs)
          || !Number.isSafeInteger(args?.endMs)
          || args.startMs < 0
          || args.endMs <= args.startMs
          || args.endMs > state.durationMs
        ) {
          return { ok: false, tool: 'create_marker_draft', error: '標記區間或標題無效，已保留原狀態。', state: cloneState(state) };
        }
        if (FORBIDDEN_SCORING_PATTERN.test(`${title} ${note}`)) {
          return { ok: false, tool: 'create_marker_draft', error: '標記內容不可包含主觀評分字樣，已保留原狀態。', state: cloneState(state) };
        }
        const created = {
          id: `marker-${state.markers.length + 1}`,
          ...(args.hotspotId ? { hotspotId: args.hotspotId } : {}),
          startMs: args.startMs,
          endMs: args.endMs,
          title,
          note,
        };
        state.markers.push(created);
        return { ok: true, tool: 'create_marker_draft', result: created, state: cloneState(state) };
      },
    },
    {
      name: 'auto_overlay_fit',
      description: '套用等高疊影縮放與重心偏移參數',
      inputSchema: {
        type: 'object',
        properties: {
          scale: { type: 'number', minimum: 0.35, maximum: 3.0 },
          x: { type: 'number', minimum: -0.5, maximum: 0.5 },
          y: { type: 'number', minimum: -0.5, maximum: 0.5 },
        },
        required: ['scale', 'x', 'y'],
      },
      execute: (args: { scale: number; x: number; y: number }): ToolCallResult => {
        if (
          !Number.isFinite(args?.scale) || args.scale < 0.35 || args.scale > 3.0
          || !Number.isFinite(args?.x) || Math.abs(args.x) > 0.5
          || !Number.isFinite(args?.y) || Math.abs(args.y) > 0.5
        ) {
          return { ok: false, tool: 'auto_overlay_fit', error: '疊影參數超出安全範圍，已保留原狀態。', state: cloneState(state) };
        }
        state.overlay = { scale: args.scale, x: args.x, y: args.y };
        return { ok: true, tool: 'auto_overlay_fit', result: state.overlay, state: cloneState(state) };
      },
    },
  ];

  const byName = new Map(tools.map(t => [t.name, t]));
  return {
    tools,
    getState: () => cloneState(state),
    call: (name: string, args: unknown): ToolCallResult => {
      const tool = byName.get(name);
      if (!tool) return { ok: false, tool: name, error: `未知工具：${name}`, state: cloneState(state) };
      return tool.execute(args as never);
    },
  };
}

function parseTimeTokenToMs(token: string): number {
  if (token.includes(':')) {
    const [m, s] = token.split(':').map(Number);
    return Math.round((m * 60 + s) * 1000);
  }
  return Math.round(Number(token) * 1000);
}

/**
 * 純本機規則意圖解析器：無內建 LLM 時仍能把舞者常見自然語言指令轉為確定性工具呼叫。
 */
export function parseDanceIntent(
  text: string,
  defaults: { overlay?: { scale: number; x: number; y: number }; offsetMs?: number; durationMs?: number } = {},
): ParsedIntentAction[] {
  const actions: ParsedIntentAction[] = [];
  const rateMatch = text.match(/(0\.5|0\.75|1(?:\.0)?)\s*(?:倍|x|×)/i);
  const parsedRate = rateMatch ? Number(rateMatch[1]) : 0.75;
  const rate: 0.5 | 0.75 | 1 = parsedRate === 0.5 || parsedRate === 1 ? parsedRate : 0.75;

  const rangeMatch = text.match(/(\d+:\d{1,2}(?:\.\d+)?|\d+(?:\.\d+)?\s*秒?)\s*(?:到|至|~|-|–)\s*(\d+:\d{1,2}(?:\.\d+)?|\d+(?:\.\d+)?\s*秒?)/);
  if (rangeMatch) {
    const startMs = parseTimeTokenToMs(rangeMatch[1].replace(/秒/g, '').trim());
    const endMs = parseTimeTokenToMs(rangeMatch[2].replace(/秒/g, '').trim());
    actions.push({ tool: 'set_loop', args: { startMs, endMs, rate } });
  }

  if (/對齊|對時|sync/i.test(text) && defaults.offsetMs !== undefined) {
    actions.push({ tool: 'auto_align', args: { offsetMs: defaults.offsetMs, rate } });
  }
  if (/疊影|等高|overlay/i.test(text)) {
    const fit = defaults.overlay ?? { scale: 1, x: 0, y: 0 };
    actions.push({ tool: 'auto_overlay_fit', args: fit });
  }
  if (/差異|哪裡差|熱點|diff/i.test(text)) {
    actions.push({ tool: 'inspect_diffs', args: { maxHotspots: 3 } });
  }
  return actions;
}
