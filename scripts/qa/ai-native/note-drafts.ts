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

// 嚴格禁止主觀評分、等第與分數；NFKC 正規化後排除「1分30.5秒」「4分音符」「2026/9/10」等正常練舞時間或拍號詞。
const FORBIDDEN_SCORING_PATTERN = /(?:評分|分數|得分|打分|給分|成績|滿分|\b\d{1,3}\s*\/\s*(?:10|100)(?:\s*pts?)?(?=\b|[^a-z0-9])|\b\d{1,3}\s*(?:pts?|points?)\b|\b(?:score[sd]?|scoring|grade[sd]?|rating[s]?)\b|(?:^|[\s:：,，。(（\[【「『])[A-F][+-](?=$|[\s,，。.)）\]】」』])|(?:^|[^\d])\d{1,3}\s*分(?!(?:鐘|半|音符|\s*\d+(?:\.\d+)?\s*秒)))/i;

export function hasForbiddenScoringText(text: string): boolean {
  // 先遮罩 YYYY/M/D 日期格式，避免「2026/9/10 練習」誤中 9/10 分數格式。
  const normalized = text.normalize('NFKC').replace(/\b\d{4}\/\d{1,2}\/\d{1,2}\b/g, ' ');
  return FORBIDDEN_SCORING_PATTERN.test(normalized);
}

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
 * 零幻覺與零評分守衛：檢驗結構型別、唯一識別、時間邊界涵蓋與禁止評分文字。
 */
export function validateGroundedDrafts(drafts: unknown, ir: DanceSemanticIR): GroundingValidationResult {
  const violations: string[] = [];
  if (!Array.isArray(drafts)) {
    return { ok: false, violations: ['草稿清單必須是陣列。'] };
  }
  const hotspotMap = new Map(ir.hotspots.map(h => [h.id, h]));
  const seenIds = new Set<string>();
  const seenHotspots = new Set<string>();

  for (let idx = 0; idx < drafts.length; idx++) {
    const raw = drafts[idx] as Partial<MarkerDraft> | null | undefined;
    if (!raw || typeof raw !== 'object') {
      violations.push(`第 ${idx + 1} 筆草稿不是有效物件`);
      continue;
    }
    const label = typeof raw.id === 'string' && raw.id.trim() ? raw.id : `#${idx + 1}`;
    if (typeof raw.id !== 'string' || !raw.id.trim()) {
      violations.push(`草稿 ${label} 缺少有效字串 id`);
    } else if (seenIds.has(raw.id)) {
      violations.push(`草稿 id 重複：${raw.id}`);
    } else {
      seenIds.add(raw.id);
    }

    if (typeof raw.hotspotId !== 'string' || !hotspotMap.has(raw.hotspotId)) {
      violations.push(`草稿 ${label} 引用了不存在的 hotspotId: ${String(raw.hotspotId)}`);
      continue;
    }
    if (seenHotspots.has(raw.hotspotId)) {
      violations.push(`草稿 ${label} 重複引用 hotspotId: ${raw.hotspotId}`);
    } else {
      seenHotspots.add(raw.hotspotId);
    }
    const spot = hotspotMap.get(raw.hotspotId)!;

    if (typeof raw.title !== 'string' || !raw.title.trim()) {
      violations.push(`草稿 ${label} 標題不可為空`);
    }
    if (typeof raw.note !== 'string') {
      violations.push(`草稿 ${label} 筆記必須是字串`);
    }
    if (![0.5, 0.75, 1].includes(raw.suggestedRate as number)) {
      violations.push(`草稿 ${label} 的 suggestedRate 必須為 0.5 / 0.75 / 1`);
    }

    if (!Number.isSafeInteger(raw.startMs) || !Number.isSafeInteger(raw.endMs) || raw.startMs! < 0 || raw.endMs! > ir.durationMs || raw.endMs! <= raw.startMs!) {
      violations.push(`草稿 ${label} 時間區間 [${String(raw.startMs)}, ${String(raw.endMs)}] 無效或超出影片範圍 [0, ${ir.durationMs}]`);
    } else {
      if (Math.abs(raw.startMs! - spot.windowStartMs) > 1000 || Math.abs(raw.endMs! - spot.windowEndMs) > 1000) {
        violations.push(`草稿 ${label} 時間區間偏離對應熱點 ${spot.id} 超過 1000ms`);
      }
      if (spot.timeMs < raw.startMs! || spot.timeMs > raw.endMs!) {
        violations.push(`草稿 ${label} 時間區間未涵蓋熱點瞬間 ${spot.timeMs}ms`);
      }
    }

    const text = `${typeof raw.title === 'string' ? raw.title : ''} ${typeof raw.note === 'string' ? raw.note : ''}`.normalize('NFKC');
    if (hasForbiddenScoringText(text)) {
      violations.push(`草稿 ${label} 含禁止的主觀評分字樣`);
    }

    // 事實現實檢核（PRRT_kwDOVY7M3M7JAAge）：文字中的物理量測、部位與方向不得與對應熱點矛盾，且須含實測數值。
    const expectedUnitGroup = spot.unit;
    const measurements = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(ms|毫秒|°|度|%)/gi)];
    for (const match of measurements) {
      const value = Number(match[1]);
      const rawUnit = match[2].toLowerCase();
      const unitGroup = rawUnit === 'ms' || rawUnit === '毫秒' ? 'ms' : (rawUnit === '°' || rawUnit === '度' ? 'deg' : '%');
      if (unitGroup !== expectedUnitGroup || Math.abs(value - spot.magnitude) > 1) {
        violations.push(`草稿 ${label} 的量測敘述（${match[0]}）與熱點 ${spot.id}（${spot.magnitude}${spot.unit}）不符`);
      }
    }
    if (!new RegExp(`(?<!\\d)${spot.magnitude}(?!\\d)`).test(text)) {
      violations.push(`草稿 ${label} 缺少熱點 ${spot.id} 的實測數值（${spot.magnitude}${spot.unit}）`);
    }
    if (spot.bodyPart === 'left_arm' && /右臂|right[\s_-]*arm/i.test(text)) {
      violations.push(`草稿 ${label} 錯置部位為右臂（熱點為 left_arm）`);
    } else if (spot.bodyPart === 'right_arm' && /左臂|left[\s_-]*arm/i.test(text)) {
      violations.push(`草稿 ${label} 錯置部位為左臂（熱點為 right_arm）`);
    }
    if (spot.direction === '低於老師' && /高於老師|higher\s+than/i.test(text)) {
      violations.push(`草稿 ${label} 方向敘述與熱點（低於老師）相反`);
    } else if (spot.direction === '高於老師' && /低於老師|lower\s+than/i.test(text)) {
      violations.push(`草稿 ${label} 方向敘述與熱點（高於老師）相反`);
    } else if (spot.direction === '偏高' && /偏低|lower\s+than/i.test(text)) {
      violations.push(`草稿 ${label} 重心方向與熱點（偏高）相反`);
    } else if (spot.direction === '偏低' && /偏高|higher\s+than/i.test(text)) {
      violations.push(`草稿 ${label} 重心方向與熱點（偏低）相反`);
    } else if (spot.direction === '晚於老師' && /早於老師|earlier\s+than/i.test(text)) {
      violations.push(`草稿 ${label} 時間方向與熱點（晚於老師）相反`);
    } else if (spot.direction === '早於老師' && /晚於老師|later\s+than/i.test(text)) {
      violations.push(`草稿 ${label} 時間方向與熱點（早於老師）相反`);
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
  const state = cloneState(initialState);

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
        const limit = args?.maxHotspots ?? 3;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5) {
          return { ok: false, tool: 'inspect_diffs', error: 'maxHotspots 必須為 1 到 5 的整數。', state: cloneState(state) };
        }
        return { ok: true, tool: 'inspect_diffs', result: structuredClone(state.hotspots.slice(0, limit)), state: cloneState(state) };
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
          || (args.endMs - args.startMs) / args.rate > 300_000
        ) {
          return { ok: false, tool: 'set_loop', error: '循環區間越界、慢速超過 5 分鐘上限或速度無效，已保留原狀態。', state: cloneState(state) };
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
        if (typeof args?.title !== 'string' || typeof args?.note !== 'string') {
          return { ok: false, tool: 'create_marker_draft', error: '標題與筆記必須為字串，已保留原狀態。', state: cloneState(state) };
        }
        if (args.hotspotId !== undefined && (typeof args.hotspotId !== 'string' || !state.hotspots.some(h => h.id === args.hotspotId))) {
          return { ok: false, tool: 'create_marker_draft', error: '引用的 hotspotId 不存在，已保留原狀態。', state: cloneState(state) };
        }
        const title = args.title.trim();
        const note = args.note.trim();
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
        if (hasForbiddenScoringText(`${title} ${note}`)) {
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
        // 回傳深拷貝避免外部直接改寫已保存物件而繞過驗證守衛。
        return { ok: true, tool: 'create_marker_draft', result: structuredClone(created), state: cloneState(state) };
      },
    },
    {
      name: 'auto_overlay_fit',
      description: '套用等高疊影縮放與重心偏移參數',
      inputSchema: {
        type: 'object',
        properties: {
          scale: { type: 'number', minimum: 0.25, maximum: 4.0 },
          x: { type: 'number', minimum: -2.0, maximum: 2.0 },
          y: { type: 'number', minimum: -2.0, maximum: 2.0 },
        },
        required: ['scale', 'x', 'y'],
      },
      execute: (args: { scale: number; x: number; y: number }): ToolCallResult => {
        if (
          !Number.isFinite(args?.scale) || args.scale < 0.25 || args.scale > 4.0
          || !Number.isFinite(args?.x) || Math.abs(args.x) > 2.0
          || !Number.isFinite(args?.y) || Math.abs(args.y) > 2.0
        ) {
          return { ok: false, tool: 'auto_overlay_fit', error: '疊影參數超出安全範圍，已保留原狀態。', state: cloneState(state) };
        }
        state.overlay = { scale: args.scale, x: args.x, y: args.y };
        return { ok: true, tool: 'auto_overlay_fit', result: structuredClone(state.overlay), state: cloneState(state) };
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

function parseTimeTokenToMs(token: string): number | null {
  if (token.includes(':')) {
    const parts = token.split(':');
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]), secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0 || secs >= 60) return null;
    return Math.round((mins * 60 + secs) * 1000);
  }
  const secs = Number(token);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
}

function hasNegationBefore(clause: string, keyword: RegExp): boolean {
  const m = keyword.exec(clause);
  if (!m) return false;
  const prefix = clause.slice(Math.max(0, m.index - 8), m.index);
  return /(?:不要|別|不用|取消|關閉|停止|關掉|移除)/.test(prefix);
}

/**
 * 純本機規則意圖解析器：無內建 LLM 時仍能把舞者常見自然語言指令轉為確定性工具呼叫，並過濾日期與否定子句。
 */
export function parseDanceIntent(
  text: string,
  defaults: { overlay?: { scale: number; x: number; y: number }; offsetMs?: number; durationMs?: number } = {},
): ParsedIntentAction[] {
  const actions: ParsedIntentAction[] = [];
  const clauses = text.split(/[，,。；;\n]+/).map(s => s.trim()).filter(Boolean);

  const rateMatch = text.match(/(?<![\d.])(0\.5|0\.75|1(?:\.0)?)\s*(?:倍|x|×)/i);
  const parsedRate = rateMatch ? Number(rateMatch[1]) : 0.75;
  const rate: 0.5 | 0.75 | 1 = parsedRate === 0.5 || parsedRate === 1 ? parsedRate : 0.75;

  // 時間區間必須帶 ':' 或 '秒' 單位，避免把 '2026-12' 等日期誤判成循環區間。
  const timeToken = '(?:\\d+:\\d{1,2}(?:\\.\\d+)?|\\d+(?:\\.\\d+)?\\s*秒)';
  const rangeRegex = new RegExp(`(${timeToken})\\s*(?:到|至|~|-|–)\\s*(${timeToken})`);

  for (const clause of clauses) {
    const rangeMatch = clause.match(rangeRegex);
    if (rangeMatch && !hasNegationBefore(clause, rangeRegex)) {
      const startMs = parseTimeTokenToMs(rangeMatch[1].replace(/秒/g, '').trim());
      const endMs = parseTimeTokenToMs(rangeMatch[2].replace(/秒/g, '').trim());
      const withinDuration = defaults.durationMs === undefined || (endMs !== null && endMs <= defaults.durationMs);
      if (startMs !== null && endMs !== null && startMs >= 0 && endMs > startMs && withinDuration) {
        actions.push({ tool: 'set_loop', args: { startMs, endMs, rate } });
      }
    }
    if (/對齊|對時|sync/i.test(clause) && !hasNegationBefore(clause, /對齊|對時|sync/i) && defaults.offsetMs !== undefined) {
      actions.push({ tool: 'auto_align', args: { offsetMs: defaults.offsetMs, rate } });
    }
    if (/疊影|等高|overlay/i.test(clause) && !hasNegationBefore(clause, /疊影|等高|overlay/i)) {
      actions.push({ tool: 'auto_overlay_fit', args: defaults.overlay ?? { scale: 1, x: 0, y: 0 } });
    }
    if (/差異|哪裡差|熱點|diff/i.test(clause) && !hasNegationBefore(clause, /差異|哪裡差|熱點|diff/i)) {
      actions.push({ tool: 'inspect_diffs', args: { maxHotspots: 3 } });
    }
  }
  return actions;
}
