/* 檔案用途：第二波本機多模態 GenAI（接地練習筆記草稿、嚴禁雲端語音之老師口述轉標記）、WebMCP 嚴格工具層與規則意圖解析（#273）。所在層：純 Web 模組（零外部相依、零雲端上傳）。主要關聯：timeline.js、web-assets.ts、wave2Genai.test.ts。 */
import { MAX_COMPARISON_MS, validateMarkerRange } from './timeline.js';

export const CLOUD_SPEECH_POLICY = 'forbidden';
// 限制單次本機音訊大小，避免行動裝置或 Safari 載入過大檔案造成記憶體壓力。
export const MAX_LOCAL_AUDIO_BYTES = 20 * 1024 * 1024;
/** @type {readonly (0.5 | 0.75 | 1)[]} */
export const ALLOWED_RATES = Object.freeze([0.5, 0.75, 1]);
const MAX_TITLE_LENGTH = 500;
const MAX_NOTE_LENGTH = 20_000;
const HOTSPOT_WINDOW_TOLERANCE_MS = 1000;
const MEASUREMENT_TOLERANCE = 1;
const ALLOWED_LOCAL_AUDIO_ENGINES = new Set(['chrome-built-in-ai-audio', 'local-offline-opt-in']);
const DEFAULT_OUTPUT_LANGUAGES = Object.freeze(['zh-Hant']);
// 音訊 MIME 主型別與參數分開驗證，避免拒絕 audio/webm;codecs=opus 等合法錄音格式。
const AUDIO_BASE_MIME_PATTERN = /^audio\/[a-z0-9.+-]+$/i;
const MIME_PARAM_PATTERN = /^[a-z0-9!#$&^_.+-]+=(?:[a-z0-9!#$&^_.+-]+|"[^"\r\n]*")$/i;
const MEASURE_UNIT_PATTERN = /(\d+(?:\.\d+)?)\s*(ms|毫秒|°|度|%)/gi;
/** @type {Record<NonNullable<DiffHotspot['bodyPart']>, string>} */
const BODY_PART_LABELS = {
  left_arm: '左臂',
  right_arm: '右臂',
  center: '重心',
  full_body: '全身',
};
/** @type {Record<NonNullable<DiffHotspot['bodyPart']>, { positive: RegExp; opposite: RegExp | null; oppositeLabel?: string }>} */
const BODY_PART_PATTERNS = {
  left_arm: { positive: /左(?:手)?臂|左手|left[\s_-]*arm/i, opposite: /右(?:手)?臂|右手|right[\s_-]*arm/i, oppositeLabel: '右臂' },
  right_arm: { positive: /右(?:手)?臂|右手|right[\s_-]*arm/i, opposite: /左(?:手)?臂|左手|left[\s_-]*arm/i, oppositeLabel: '左臂' },
  center: { positive: /重心|質心|雙髖|髖部|center|hip[s]?/i, opposite: null },
  full_body: { positive: /全身|起步|啟動|整體|full[\s_-]*body|whole[\s_-]*body|overall/i, opposite: null },
};
/** @type {Record<string, { positive: RegExp; opposite: RegExp }>} */
const DIRECTION_PATTERNS = {
  '低於老師': {
    positive: /低於老師|比老師低|偏低|lower\s+than|below\s+(?:the\s+)?teacher/i,
    opposite: /高於老師|比老師高|偏高|higher\s+than|above\s+(?:the\s+)?teacher/i,
  },
  '高於老師': {
    positive: /高於老師|比老師高|偏高|higher\s+than|above\s+(?:the\s+)?teacher/i,
    opposite: /低於老師|比老師低|偏低|lower\s+than|below\s+(?:the\s+)?teacher/i,
  },
  '偏高': {
    positive: /偏高|高於老師|比老師高|higher\s+than|above/i,
    opposite: /偏低|低於老師|比老師低|lower\s+than|below/i,
  },
  '偏低': {
    positive: /偏低|低於老師|比老師低|lower\s+than|below/i,
    opposite: /偏高|高於老師|比老師高|higher\s+than|above/i,
  },
  '晚於老師': {
    positive: /晚於老師|比老師晚|慢於老師|比老師慢|偏晚|延遲|lag(?:s|ged|ging)?|later\s+than|behind\s+(?:the\s+)?teacher/i,
    opposite: /早於老師|比老師早|快於老師|比老師快|偏早|搶拍|earlier\s+than|ahead\s+of\s+(?:the\s+)?teacher/i,
  },
  '早於老師': {
    positive: /早於老師|比老師早|快於老師|比老師快|偏早|搶拍|earlier\s+than|ahead\s+of\s+(?:the\s+)?teacher/i,
    opposite: /晚於老師|比老師晚|慢於老師|比老師慢|偏晚|延遲|lag(?:s|ged|ging)?|later\s+than|behind\s+(?:the\s+)?teacher/i,
  },
};
// 嚴格攔截主觀評分、分數與等第；NFKC 正規化後排除「1分30.5秒」「4分音符」「2026/9/10」等正常時間與拍號詞。
const FORBIDDEN_SCORING_PATTERN = /(?:評分|分數|得分|打分|給分|成績|滿分|\b\d{1,3}\s*\/\s*(?:10|100)(?:\s*pts?)?(?=\b|[^a-z0-9])|\b\d{1,3}\s*(?:pts?|points?)\b|\b(?:score[sd]?|scoring|grade[sd]?|rating[s]?)\b|(?:^|[\s:：,，。(（[【「『])[A-F][+-](?=$|[\s,，。.)）\]】」』])|(?:^|[^\d])\d{1,3}\s*分(?!(?:鐘|半|音符|\s*\d+(?:\.\d+)?\s*秒)))/i;

/**
 * @typedef {{
 *   id: string;
 *   kind: 'timing_lag' | 'limb_angle' | 'center_height';
 *   timeMs: number;
 *   windowStartMs: number;
 *   windowEndMs: number;
 *   magnitude: number;
 *   unit: 'ms' | 'deg' | '%';
 *   bodyPart?: 'left_arm' | 'right_arm' | 'center' | 'full_body';
 *   direction?: string;
 *   summary: string;
 * }} DiffHotspot
 * @typedef {{ durationMs: number; hotspots: DiffHotspot[] }} DanceSemanticIRLike
 * @typedef {{
 *   id: string;
 *   hotspotId: string;
 *   startMs: number;
 *   endMs: number;
 *   title: string;
 *   note: string;
 *   suggestedRate: 0.5 | 0.75 | 1;
 *   source: 'tier0-deterministic' | 'chrome-built-in-ai';
 * }} MarkerDraft
 * @typedef {{
 *   id: string;
 *   startMs: number;
 *   endMs?: number;
 *   title: string;
 *   note: string;
 *   source: 'chrome-built-in-ai-audio';
 *   optInConfirmed: true;
 * }} AudioMarkerDraft
 * @typedef {{ ok: boolean; violations: string[] }} GroundingValidationResult
 * @typedef {{
 *   durationMs: number;
 *   offsetMs: number;
 *   rate: 0.5 | 0.75 | 1;
 *   loopStartMs: number | null;
 *   loopEndMs: number | null;
 *   overlay: { scale: number; x: number; y: number };
 *   markers: Array<{ id: string; hotspotId?: string; startMs: number; endMs: number; title: string; note: string }>;
 *   hotspots: DiffHotspot[];
 * }} DanceToolState
 * @typedef {{ ok: boolean; tool: string; error?: string; result?: unknown; state: DanceToolState }} ToolCallResult
 * @typedef {{ tool: 'set_loop' | 'auto_overlay_fit' | 'auto_align' | 'inspect_diffs'; args: Record<string, unknown> }} ParsedIntentAction
 */

export const NOTE_DRAFT_RESPONSE_SCHEMA = Object.freeze({
  type: 'array',
  items: {
    type: 'object',
    properties: {
      hotspotId: { type: 'string' },
      startMs: { type: 'integer', minimum: 0 },
      endMs: { type: 'integer', minimum: 1 },
      title: { type: 'string', minLength: 1, maxLength: MAX_TITLE_LENGTH },
      note: { type: 'string', maxLength: MAX_NOTE_LENGTH },
    },
    required: ['hotspotId', 'startMs', 'endMs', 'title', 'note'],
    additionalProperties: false,
  },
});

export const TEACHER_AUDIO_MARKER_SCHEMA = Object.freeze({
  type: 'array',
  items: {
    type: 'object',
    properties: {
      startMs: { type: 'integer', minimum: 0 },
      endMs: { type: 'integer', minimum: 1 },
      title: { type: 'string', minLength: 1, maxLength: MAX_TITLE_LENGTH },
      note: { type: 'string', maxLength: MAX_NOTE_LENGTH },
    },
    required: ['startMs', 'title', 'note'],
    additionalProperties: false,
  },
});

/** @param {unknown} value @returns {value is Record<string, any>} */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is 0.5 | 0.75 | 1} */
function isAllowedRate(value) {
  return value === 0.5 || value === 0.75 || value === 1;
}

/** @returns {Error} */
function createAbortError() {
  const error = new Error('操作已取消。');
  error.name = 'AbortError';
  return error;
}

/** @param {unknown} candidate @returns {any} */
function resolveLanguageModel(candidate) {
  if (candidate !== undefined) {
    // 允許單元測試注入 mock 物件或函式；未注入時僅採信瀏覽器原生函式介面。
    return typeof candidate === 'function' || isPlainObject(candidate) ? candidate : null;
  }
  const host = /** @type {Record<string, any>} */ (globalThis);
  return typeof host.LanguageModel === 'function' ? host.LanguageModel : null;
}

/** @param {string} mime */
function isValidAudioMimeType(mime) {
  if (typeof mime !== 'string') return false;
  const parts = mime.split(';');
  if (!AUDIO_BASE_MIME_PATTERN.test(parts[0].trim())) return false;
  for (let i = 1; i < parts.length; i++) {
    const param = parts[i].trim();
    if (!param || !MIME_PARAM_PATTERN.test(param)) return false;
  }
  return true;
}

/** @param {string[] | undefined} languages @returns {string[]} */
function resolveOutputLanguages(languages) {
  return Array.isArray(languages) && languages.length ? languages.slice() : [...DEFAULT_OUTPUT_LANGUAGES];
}

/** @param {string[]} languages */
function describeOutputLanguage(languages) {
  return languages.some(lang => /^zh(?:-(?:hant|tw|hk|mo))?$/i.test(lang))
    ? `Traditional Chinese (${languages.join(', ')})`
    : languages.join(', ');
}

/** @param {DiffHotspot} spot */
function formatHotspotMeasurement(spot) {
  const unitLabel = spot.unit === 'deg' ? '°' : spot.unit === 'ms' ? ' ms' : '%';
  return `${spot.magnitude}${unitLabel}`;
}

/** @param {string} text @param {DiffHotspot} spot */
function hasMatchingMeasureInText(text, spot) {
  const normalized = text.normalize('NFKC');
  for (const match of normalized.matchAll(MEASURE_UNIT_PATTERN)) {
    const value = Number(match[1]);
    const rawUnit = match[2].toLowerCase();
    const unitGroup = rawUnit === 'ms' || rawUnit === '毫秒' ? 'ms' : rawUnit === '°' || rawUnit === '度' ? 'deg' : '%';
    if (unitGroup === spot.unit && Math.abs(value - spot.magnitude) <= MEASUREMENT_TOLERANCE) return true;
  }
  return false;
}

/** @param {string} text @param {DiffHotspot['bodyPart']} bodyPart */
function hasExpectedBodyPart(text, bodyPart) {
  if (!bodyPart) return true;
  const rule = BODY_PART_PATTERNS[bodyPart];
  return rule ? rule.positive.test(text) : false;
}

/** @param {string} text @param {string | undefined} direction */
function hasExpectedDirection(text, direction) {
  if (typeof direction !== 'string' || !direction.trim()) return true;
  const normalizedDir = direction.trim();
  const rule = DIRECTION_PATTERNS[normalizedDir];
  return rule ? rule.positive.test(text) : text.toLowerCase().includes(normalizedDir.toLowerCase());
}

/** @param {DiffHotspot} spot */
function buildStructuredHotspotClause(spot) {
  const measurement = formatHotspotMeasurement(spot);
  const bodyLabel = spot.bodyPart ? (BODY_PART_LABELS[spot.bodyPart] ?? '') : '';
  const direction = typeof spot.direction === 'string' ? spot.direction.trim() : '';
  const summary = typeof spot.summary === 'string' ? spot.summary.trim() : '';
  if (!summary) return [bodyLabel, direction, measurement].filter(Boolean).join(' ');
  // 由結構化欄位補齊 summary 可能省略的部位、方向或實測值，避免 Tier 0 草稿違反自身守衛。
  /** @type {string[]} */
  const missing = [];
  if (bodyLabel && !hasExpectedBodyPart(summary, spot.bodyPart)) missing.push(bodyLabel);
  if (direction && !hasExpectedDirection(summary, direction)) missing.push(direction);
  if (!hasMatchingMeasureInText(summary, spot)) missing.push(measurement);
  return missing.length > 0 ? `${summary}（${missing.join('、')}）` : summary;
}

/** @param {number} ms */
function formatMsShort(ms) {
  const sec = Math.max(0, ms) / 1000;
  const mins = Math.floor(sec / 60);
  const rem = (sec - mins * 60).toFixed(1).padStart(4, '0');
  return `${String(mins).padStart(2, '0')}:${rem}`;
}

/** @param {string} text */
export function hasForbiddenScoringText(text) {
  if (typeof text !== 'string') return false;
  // 先遮罩 YYYY/M/D 日期格式，避免「2026/9/10 練習」誤判成 9/10 分數。
  const normalized = text.normalize('NFKC').replace(/\b\d{4}\/\d{1,2}\/\d{1,2}\b/g, ' ');
  return FORBIDDEN_SCORING_PATTERN.test(normalized);
}

/**
 * 明確封鎖傳統 Web Speech API 與任何雲端辨識引擎，避免使用者音訊離機。
 * @param {string} [engine]
 */
export function assertLocalAudioOnly(engine = 'chrome-built-in-ai-audio') {
  if (typeof engine !== 'string' || !ALLOWED_LOCAL_AUDIO_ENGINES.has(engine)) {
    throw new Error(`已禁止非本機語音辨識引擎（${String(engine)}）；本專案嚴禁使用會上傳音訊的 Web Speech API 或雲端辨識。`);
  }
  return true;
}

/** @param {DanceSemanticIRLike} ir */
function assertSemanticIr(ir) {
  if (!isPlainObject(ir) || !Number.isSafeInteger(ir.durationMs) || ir.durationMs <= 0 || !Array.isArray(ir.hotspots)) {
    throw new Error('DanceSemanticIR 格式無效：必須包含正整數 durationMs 與 hotspots 陣列。');
  }
  for (const spot of ir.hotspots) {
    if (!isPlainObject(spot) || typeof spot.id !== 'string' || !spot.id.trim()) {
      throw new Error('DanceSemanticIR 熱點缺少有效 id。');
    }
    if (spot.kind !== 'timing_lag' && spot.kind !== 'limb_angle' && spot.kind !== 'center_height') {
      throw new Error(`DanceSemanticIR 熱點種類無效：${String(spot.kind)}`);
    }
    if (spot.unit !== 'ms' && spot.unit !== 'deg' && spot.unit !== '%') {
      throw new Error(`DanceSemanticIR 熱點單位無效：${String(spot.unit)}`);
    }
    if (!Number.isFinite(spot.magnitude) || spot.magnitude < 0) {
      throw new Error(`DanceSemanticIR 熱點數值無效：${spot.id}`);
    }
    if (!Number.isSafeInteger(spot.timeMs) || spot.timeMs < 0 || spot.timeMs > ir.durationMs) {
      throw new Error(`DanceSemanticIR 熱點時間超出範圍：${spot.id}`);
    }
    validateMarkerRange(spot.windowStartMs, spot.windowEndMs, ir.durationMs);
  }
}

/**
 * Tier 0 確定性模板引擎：在 Safari / iOS 或無內建 LLM 權重時 0ms 產出完全接地且無評分的練習筆記草稿。
 * @param {DanceSemanticIRLike} ir
 * @returns {MarkerDraft[]}
 */
export function buildDeterministicNoteDrafts(ir) {
  assertSemanticIr(ir);
  /** @type {Record<DiffHotspot['kind'], string>} */
  const labelMap = {
    timing_lag: '節奏時間差',
    limb_angle: '手部角度差',
    center_height: '重心高度差',
  };
  return ir.hotspots.map((spot, idx) => {
    /** @type {0.5 | 0.75 | 1} */
    const suggestedRate = spot.kind === 'timing_lag' ? 0.75 : 0.5;
    /** @type {Record<DiffHotspot['kind'], string>} */
    const tipMap = {
      timing_lag: `用 ${suggestedRate}× 循環確認啟動拍點，先把進入時機對齊示範。`,
      limb_angle: `先在鏡像＋疊影下定格檢查舉手高度，再用 ${suggestedRate}× 帶過。`,
      center_height: `注意蹲低幅度與膝蓋彈性，用 ${suggestedRate}× 對照雙髖高度變化。`,
    };
    return {
      id: `draft-${idx + 1}`,
      hotspotId: spot.id,
      startMs: spot.windowStartMs,
      endMs: spot.windowEndMs,
      title: `${formatMsShort(spot.timeMs)} ${labelMap[spot.kind]}`,
      note: `${buildStructuredHotspotClause(spot)}；${tipMap[spot.kind]}`,
      suggestedRate,
      source: 'tier0-deterministic',
    };
  });
}

/**
 * 零幻覺與零評分守衛：檢驗結構、唯一識別、時間邊界、評分禁詞與部位／方向／單位數值一致性。
 * @param {unknown} drafts
 * @param {DanceSemanticIRLike} ir
 * @param {{ requireAllHotspots?: boolean }} [options]
 * @returns {GroundingValidationResult}
 */
export function validateGroundedDrafts(drafts, ir, options = {}) {
  try {
    assertSemanticIr(ir);
  } catch (error) {
    return { ok: false, violations: [error instanceof Error ? error.message : String(error)] };
  }
  /** @type {string[]} */
  const violations = [];
  if (!Array.isArray(drafts)) {
    return { ok: false, violations: ['草稿清單必須是陣列。'] };
  }
  const hotspotMap = new Map(ir.hotspots.map(spot => [spot.id, spot]));
  const seenIds = new Set();
  const seenHotspots = new Set();

  for (let idx = 0; idx < drafts.length; idx++) {
    const raw = drafts[idx];
    if (!isPlainObject(raw)) {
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
    const spot = hotspotMap.get(raw.hotspotId);
    if (!spot) continue;

    if (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > MAX_TITLE_LENGTH) {
      violations.push(`草稿 ${label} 標題不可為空且不可超過 ${MAX_TITLE_LENGTH} 字`);
    }
    if (typeof raw.note !== 'string' || raw.note.length > MAX_NOTE_LENGTH) {
      violations.push(`草稿 ${label} 筆記必須是字串且不可超過 ${MAX_NOTE_LENGTH} 字`);
    }
    if (!isAllowedRate(raw.suggestedRate)) {
      violations.push(`草稿 ${label} 的 suggestedRate 必須為 0.5 / 0.75 / 1`);
    }

    let rangeOk = false;
    try {
      if (!Number.isSafeInteger(raw.endMs)) throw new Error('草稿必須包含整數 endMs。');
      validateMarkerRange(raw.startMs, raw.endMs, ir.durationMs);
      rangeOk = true;
    } catch {
      violations.push(`草稿 ${label} 時間區間 [${String(raw.startMs)}, ${String(raw.endMs)}] 無效或超出影片範圍 [0, ${ir.durationMs}]`);
    }
    if (rangeOk) {
      if (Math.abs(raw.startMs - spot.windowStartMs) > HOTSPOT_WINDOW_TOLERANCE_MS || Math.abs(raw.endMs - spot.windowEndMs) > HOTSPOT_WINDOW_TOLERANCE_MS) {
        violations.push(`草稿 ${label} 時間區間偏離對應熱點 ${spot.id} 超過 ${HOTSPOT_WINDOW_TOLERANCE_MS}ms`);
      }
      if (spot.timeMs < raw.startMs || spot.timeMs > raw.endMs) {
        violations.push(`草稿 ${label} 時間區間未涵蓋熱點瞬間 ${spot.timeMs}ms`);
      }
    }

    const text = `${typeof raw.title === 'string' ? raw.title : ''} ${typeof raw.note === 'string' ? raw.note : ''}`.normalize('NFKC');
    if (hasForbiddenScoringText(text)) {
      violations.push(`草稿 ${label} 含禁止的主觀評分字樣`);
    }

    // 強制比對「數值＋單位」配對，避免時間戳數字（如 00:28.0）冒充遺漏的實測數值（如 28°）。
    let hasMatchingMeasurement = false;
    for (const match of text.matchAll(MEASURE_UNIT_PATTERN)) {
      const value = Number(match[1]);
      const rawUnit = match[2].toLowerCase();
      const unitGroup = rawUnit === 'ms' || rawUnit === '毫秒' ? 'ms' : rawUnit === '°' || rawUnit === '度' ? 'deg' : '%';
      if (unitGroup !== spot.unit || Math.abs(value - spot.magnitude) > MEASUREMENT_TOLERANCE) {
        violations.push(`草稿 ${label} 的量測敘述（${match[0]}）與熱點 ${spot.id}（${spot.magnitude}${spot.unit}）不符`);
      } else {
        hasMatchingMeasurement = true;
      }
    }
    if (!hasMatchingMeasurement) {
      violations.push(`草稿 ${label} 缺少熱點 ${spot.id} 的對應單位實測數值（${spot.magnitude}${spot.unit}）`);
    }

    // 部位與方向皆採「攔截相反詞＋強制確認正面詞」，避免「右手臂比老師高」這類換詞漏檢。
    if (spot.bodyPart !== undefined) {
      const partRule = BODY_PART_PATTERNS[spot.bodyPart];
      if (!partRule) {
        violations.push(`草稿 ${label} 無法驗證熱點部位（${String(spot.bodyPart)}）`);
      } else {
        if (partRule.opposite?.test(text)) {
          violations.push(`草稿 ${label} 錯置部位為${partRule.oppositeLabel}（熱點為 ${spot.bodyPart}）`);
        }
        if (!partRule.positive.test(text)) {
          violations.push(`草稿 ${label} 未確認熱點部位（${spot.bodyPart}）`);
        }
      }
    }
    if (typeof spot.direction === 'string' && spot.direction.trim()) {
      const dir = spot.direction.trim();
      const dirRule = DIRECTION_PATTERNS[dir];
      if (!dirRule) {
        if (!text.toLowerCase().includes(dir.toLowerCase())) {
          violations.push(`草稿 ${label} 無法確認熱點方向（${dir}）`);
        }
      } else {
        if (dirRule.opposite.test(text)) {
          violations.push(`草稿 ${label} 方向敘述與熱點（${dir}）相反`);
        }
        if (!dirRule.positive.test(text)) {
          violations.push(`草稿 ${label} 未確認熱點方向（${dir}）`);
        }
      }
    }
  }

  if (options.requireAllHotspots && seenHotspots.size !== hotspotMap.size) {
    violations.push(`草稿未涵蓋全部熱點（${seenHotspots.size}/${hotspotMap.size}）`);
  }

  return { ok: violations.length === 0, violations };
}

/** @param {number} startedAt */
function elapsedMsSince(startedAt) {
  const now = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  return Number((now - startedAt).toFixed(3));
}

/**
 * 優先嘗試 Chrome Built-in AI `LanguageModel` 產生接地筆記；不可用或驗證失敗時立即平滑降級 Tier 0。
 * @param {DanceSemanticIRLike} ir
 * @param {{
 *   languageModel?: unknown;
 *   preferBuiltInAi?: boolean;
 *   languages?: string[];
 *   image?: unknown;
 *   signal?: AbortSignal;
 * }} [options]
 */
export async function generateGroundedNoteDrafts(ir, options = {}) {
  const startedAt = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  assertSemanticIr(ir);
  if (options.signal?.aborted) throw createAbortError();

  /** @param {string} fallbackReason @param {boolean} apiPresent @param {string} availability */
  const fallback = (fallbackReason, apiPresent, availability) => {
    const drafts = buildDeterministicNoteDrafts(ir);
    const validation = validateGroundedDrafts(drafts, ir, { requireAllHotspots: true });
    // 退回模板仍未通過守衛時絕不回傳違規草稿，改以空陣列與失敗原因誠實回報。
    if (!validation.ok) {
      return {
        source: /** @type {'tier0-deterministic'} */ ('tier0-deterministic'),
        apiPresent,
        availability,
        fallbackReason: `${fallbackReason}|fallback-validation-failed:${validation.violations[0]}`,
        drafts: /** @type {MarkerDraft[]} */ ([]),
        validation,
        elapsedMs: elapsedMsSince(startedAt),
      };
    }
    return {
      source: /** @type {'tier0-deterministic'} */ ('tier0-deterministic'),
      apiPresent,
      availability,
      fallbackReason,
      drafts,
      validation,
      elapsedMs: elapsedMsSince(startedAt),
    };
  };

  if (ir.hotspots.length === 0) return fallback('no-hotspots', false, 'skipped');
  if (options.preferBuiltInAi === false) return fallback('disabled-by-option', false, 'skipped');

  const languageModel = resolveLanguageModel(options.languageModel);
  if (!languageModel) return fallback('api-absent', false, 'unavailable');

  // 預設對齊產品繁體中文語系；模型不支援時維持既有 Tier 0 降級。
  const languages = resolveOutputLanguages(options.languages);
  const outputLanguageLabel = describeOutputLanguage(languages);
  const expectedInputs = options.image ? [{ type: 'text', languages }, { type: 'image' }] : [{ type: 'text', languages }];
  const expectedOutputs = [{ type: 'text', languages }];

  let availability = 'unknown';
  try {
    if (typeof languageModel.availability !== 'function') return fallback('missing-availability-method', true, 'unknown');
    availability = String(await languageModel.availability({ expectedInputs, expectedOutputs }));
  } catch (error) {
    if (options.signal?.aborted) throw createAbortError();
    return fallback(`availability-error:${error instanceof Error ? error.message : String(error)}`, true, 'error');
  }
  if (options.signal?.aborted) throw createAbortError();
  if (availability !== 'available') return fallback(`availability:${availability}`, true, availability);

  /** @type {any} */
  let session = null;
  try {
    session = await languageModel.create({ expectedInputs, expectedOutputs, ...(options.signal ? { signal: options.signal } : {}) });
    if (options.signal?.aborted) throw createAbortError();
    /** @type {Array<{ type: string; value: unknown }>} */
    const content = [{
      type: 'text',
      value: `Convert DanceSemanticIR hotspots JSON into a JSON array of practice notes written in ${outputLanguageLabel}, grounded strictly to each hotspotId, windowStartMs/windowEndMs, exact measurement magnitude+unit, bodyPart, and direction. No scores, grades, or points: ${JSON.stringify(ir.hotspots)}`,
    }];
    if (options.image) content.push({ type: 'image', value: options.image });
    const raw = await session.prompt([{ role: 'user', content }], {
      responseConstraint: NOTE_DRAFT_RESPONSE_SCHEMA,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (options.signal?.aborted) throw createAbortError();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback('invalid-ai-output:not-array', true, availability);
    const rateById = new Map(ir.hotspots.map(spot => [spot.id, /** @type {0.5 | 0.75 | 1} */ (spot.kind === 'timing_lag' ? 0.75 : 0.5)]));
    const candidates = parsed.map((item, idx) => ({
      id: `ai-draft-${idx + 1}`,
      hotspotId: isPlainObject(item) ? item.hotspotId : undefined,
      startMs: isPlainObject(item) ? item.startMs : undefined,
      endMs: isPlainObject(item) ? item.endMs : undefined,
      title: isPlainObject(item) ? item.title : undefined,
      note: isPlainObject(item) ? item.note : undefined,
      suggestedRate: isPlainObject(item) ? (rateById.get(item.hotspotId) ?? 0.75) : 0.75,
      source: /** @type {'chrome-built-in-ai'} */ ('chrome-built-in-ai'),
    }));
    const validation = validateGroundedDrafts(candidates, ir, { requireAllHotspots: true });
    if (!validation.ok) return fallback(`grounding-rejected:${validation.violations[0]}`, true, availability);
    return {
      source: /** @type {'chrome-built-in-ai'} */ ('chrome-built-in-ai'),
      apiPresent: true,
      availability,
      fallbackReason: null,
      drafts: /** @type {MarkerDraft[]} */ (candidates),
      validation,
      elapsedMs: elapsedMsSince(startedAt),
    };
  } catch (error) {
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw createAbortError();
    return fallback(`ai-error:${error instanceof Error ? error.message : String(error)}`, true, availability);
  } finally {
    session?.destroy?.();
  }
}

/**
 * 將明確 Opt-in 之本機音訊透過 Chrome Built-in AI 轉為待確認標記草稿；絕不啟用麥克風或雲端辨識。
 * @param {Blob | ArrayBuffer | Uint8Array} audioInput
 * @param {{
 *   optInLocalAudio: boolean;
 *   durationMs: number;
 *   mimeType?: string;
 *   engine?: string;
 *   languages?: string[];
 *   languageModel?: unknown;
 *   signal?: AbortSignal;
 * }} options
 */
export async function transcribeTeacherAudioToMarkers(audioInput, options) {
  assertLocalAudioOnly(options?.engine ?? 'chrome-built-in-ai-audio');
  if (options?.optInLocalAudio !== true) {
    throw new Error('老師口述轉標記需要使用者明確勾選本機離線分析（optInLocalAudio: true）。');
  }
  if (!Number.isSafeInteger(options.durationMs) || options.durationMs <= 0) {
    throw new Error('音訊長度 durationMs 必須是正整數毫秒。');
  }
  if (options.signal?.aborted) throw createAbortError();

  /** @type {Blob} */
  let audioBlob;
  const fallbackMime = options.mimeType ?? 'audio/wav';
  if (!isValidAudioMimeType(fallbackMime)) {
    throw new Error('不支援的音訊 MIME 格式。');
  }
  if (typeof Blob !== 'undefined' && audioInput instanceof Blob) {
    if (audioInput.size <= 0 || audioInput.size > MAX_LOCAL_AUDIO_BYTES) {
      throw new Error(`本機音訊大小必須介於 1 byte 與 ${MAX_LOCAL_AUDIO_BYTES} bytes 之間。`);
    }
    if (audioInput.type && !isValidAudioMimeType(audioInput.type)) {
      throw new Error(`拒絕非音訊檔案類型：${audioInput.type}`);
    }
    audioBlob = audioInput.type ? audioInput : new Blob([audioInput], { type: fallbackMime });
  } else if (audioInput instanceof ArrayBuffer) {
    if (audioInput.byteLength <= 0 || audioInput.byteLength > MAX_LOCAL_AUDIO_BYTES) {
      throw new Error(`本機音訊大小必須介於 1 byte 與 ${MAX_LOCAL_AUDIO_BYTES} bytes 之間。`);
    }
    audioBlob = new Blob([audioInput.slice(0)], { type: fallbackMime });
  } else if (ArrayBuffer.isView(audioInput) && audioInput instanceof Uint8Array) {
    if (audioInput.byteLength <= 0 || audioInput.byteLength > MAX_LOCAL_AUDIO_BYTES) {
      throw new Error(`本機音訊大小必須介於 1 byte 與 ${MAX_LOCAL_AUDIO_BYTES} bytes 之間。`);
    }
    // 僅複製檢視區段，避免將父 ArrayBuffer 未授權的相鄰位元組一併交給推論層。
    const copy = audioInput.slice();
    audioBlob = new Blob([copy], { type: fallbackMime });
  } else {
    throw new Error('老師口述轉標記只接受本機音訊 Blob、ArrayBuffer 或 Uint8Array。');
  }

  /** @param {string} reason @param {boolean} apiPresent @param {string} availability */
  const unavailable = (reason, apiPresent, availability) => ({
    ok: false,
    cloudSpeechBlocked: true,
    optInConfirmed: true,
    apiPresent,
    availability,
    fallback: /** @type {'manual-marker'} */ ('manual-marker'),
    reason,
    /** @type {AudioMarkerDraft[]} */
    drafts: [],
  });

  const languageModel = resolveLanguageModel(options.languageModel);
  if (!languageModel) return unavailable('api-absent', false, 'unavailable');

  // 預設對齊產品繁體中文語系；模型不支援時誠實回退 manual-marker。
  const languages = resolveOutputLanguages(options.languages);
  const outputLanguageLabel = describeOutputLanguage(languages);
  const expectedInputs = [{ type: 'text', languages }, { type: 'audio' }];
  const expectedOutputs = [{ type: 'text', languages }];

  let availability = 'unknown';
  try {
    if (typeof languageModel.availability !== 'function') return unavailable('missing-availability-method', true, 'unknown');
    availability = String(await languageModel.availability({ expectedInputs, expectedOutputs }));
  } catch (error) {
    if (options.signal?.aborted) throw createAbortError();
    return unavailable(`availability-error:${error instanceof Error ? error.message : String(error)}`, true, 'error');
  }
  if (options.signal?.aborted) throw createAbortError();
  if (availability !== 'available') return unavailable(`availability:${availability}`, true, availability);

  /** @type {any} */
  let session = null;
  try {
    session = await languageModel.create({ expectedInputs, expectedOutputs, ...(options.signal ? { signal: options.signal } : {}) });
    if (options.signal?.aborted) throw createAbortError();
    const raw = await session.prompt([{
      role: 'user',
      content: [
        { type: 'text', value: `Extract dance teacher cue timestamps and concise practice marker notes written in ${outputLanguageLabel}, strictly within 0..${options.durationMs} ms as JSON. No scores or grades.` },
        { type: 'audio', value: audioBlob },
      ],
    }], {
      responseConstraint: TEACHER_AUDIO_MARKER_SCHEMA,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (options.signal?.aborted) throw createAbortError();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return unavailable('invalid-audio-ai-output:not-array', true, availability);
    /** @type {AudioMarkerDraft[]} */
    const drafts = [];
    for (let idx = 0; idx < parsed.length; idx++) {
      const item = parsed[idx];
      if (!isPlainObject(item) || typeof item.title !== 'string' || typeof item.note !== 'string') {
        return unavailable('invalid-audio-ai-output:item-shape', true, availability);
      }
      const title = item.title.trim();
      const note = item.note.trim();
      if (!title || title.length > MAX_TITLE_LENGTH || note.length > MAX_NOTE_LENGTH) {
        return unavailable('invalid-audio-ai-output:text-bounds', true, availability);
      }
      if (hasForbiddenScoringText(`${title} ${note}`)) {
        return unavailable('audio-ai-output-contained-scoring', true, availability);
      }
      try {
        validateMarkerRange(item.startMs, item.endMs, options.durationMs);
      } catch {
        return unavailable('audio-ai-output-out-of-range', true, availability);
      }
      drafts.push({
        id: `audio-marker-${idx + 1}`,
        startMs: item.startMs,
        ...(item.endMs === undefined ? {} : { endMs: item.endMs }),
        title,
        note,
        source: 'chrome-built-in-ai-audio',
        optInConfirmed: true,
      });
    }
    return {
      ok: true,
      cloudSpeechBlocked: true,
      optInConfirmed: true,
      apiPresent: true,
      availability,
      fallback: null,
      reason: null,
      drafts,
    };
  } catch (error) {
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw createAbortError();
    return unavailable(`audio-ai-error:${error instanceof Error ? error.message : String(error)}`, true, availability);
  } finally {
    session?.destroy?.();
  }
}

/** @param {DanceToolState} state @returns {DanceToolState} */
function cloneState(state) {
  return structuredClone(state);
}

/**
 * 建立受嚴格 Schema、深拷貝隔離與狀態保全保護的 5 個語意工具。
 * @param {DanceToolState} initialState
 */
export function createDanceToolRegistry(initialState) {
  if (!isPlainObject(initialState) || !Number.isSafeInteger(initialState.durationMs) || initialState.durationMs <= 0) {
    throw new Error('Tool registry 初始狀態缺少有效的正整數 durationMs。');
  }
  if (!Number.isSafeInteger(initialState.offsetMs) || Math.abs(initialState.offsetMs) > MAX_COMPARISON_MS) {
    throw new Error('Tool registry 初始 offsetMs 無效或超出 5 分鐘上限。');
  }
  if (!isAllowedRate(initialState.rate)) {
    throw new Error('Tool registry 初始 rate 必須為 0.5 / 0.75 / 1。');
  }
  if (!isPlainObject(initialState.overlay) || !Number.isFinite(initialState.overlay.scale) || !Number.isFinite(initialState.overlay.x) || !Number.isFinite(initialState.overlay.y)) {
    throw new Error('Tool registry 初始 overlay 無效。');
  }
  if (!Array.isArray(initialState.markers) || !Array.isArray(initialState.hotspots)) {
    throw new Error('Tool registry 初始 markers 與 hotspots 必須為陣列。');
  }

  const state = cloneState(initialState);
  let nextMarkerSeq = state.markers.length + 1;
  const allocateMarkerId = () => {
    const used = new Set(state.markers.map(marker => marker.id));
    while (used.has(`marker-${nextMarkerSeq}`)) nextMarkerSeq += 1;
    const id = `marker-${nextMarkerSeq}`;
    nextMarkerSeq += 1;
    return id;
  };

  const tools = [
    {
      name: 'auto_align',
      description: '設定兩支影片的時間偏移毫秒與比較速率 (0.5 / 0.75 / 1)',
      inputSchema: {
        type: 'object',
        properties: {
          offsetMs: { type: 'integer', minimum: -MAX_COMPARISON_MS, maximum: MAX_COMPARISON_MS },
          rate: { type: 'number', enum: [...ALLOWED_RATES] },
        },
        required: ['offsetMs', 'rate'],
        additionalProperties: false,
      },
      /** @param {unknown} args @returns {ToolCallResult} */
      execute: (args) => {
        if (!isPlainObject(args) || !Number.isSafeInteger(args.offsetMs) || Math.abs(args.offsetMs) > MAX_COMPARISON_MS || !isAllowedRate(args.rate)) {
          return { ok: false, tool: 'auto_align', error: '無效的對齊偏移或速度參數，已保留原狀態。', state: cloneState(state) };
        }
        // 在修改任何欄位前先檢查既有循環區間套用新速度後是否超過 5 分鐘上限。
        if (
          state.loopStartMs !== null
          && state.loopEndMs !== null
          && (state.loopEndMs - state.loopStartMs) / args.rate > MAX_COMPARISON_MS
        ) {
          return { ok: false, tool: 'auto_align', error: '新速度會使既有循環區間超過 5 分鐘上限，已保留原狀態。', state: cloneState(state) };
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
        additionalProperties: false,
      },
      /** @param {unknown} args @returns {ToolCallResult} */
      execute: (args) => {
        const limit = isPlainObject(args) && args.maxHotspots !== undefined ? args.maxHotspots : 3;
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
          rate: { type: 'number', enum: [...ALLOWED_RATES] },
        },
        required: ['startMs', 'endMs', 'rate'],
        additionalProperties: false,
      },
      /** @param {unknown} args @returns {ToolCallResult} */
      execute: (args) => {
        if (!isPlainObject(args) || !Number.isSafeInteger(args.startMs) || !Number.isSafeInteger(args.endMs) || !isAllowedRate(args.rate)) {
          return { ok: false, tool: 'set_loop', error: '循環區間越界、慢速超過 5 分鐘上限或速度無效，已保留原狀態。', state: cloneState(state) };
        }
        try {
          validateMarkerRange(args.startMs, args.endMs, state.durationMs);
        } catch {
          return { ok: false, tool: 'set_loop', error: '循環區間越界、慢速超過 5 分鐘上限或速度無效，已保留原狀態。', state: cloneState(state) };
        }
        if ((args.endMs - args.startMs) / args.rate > MAX_COMPARISON_MS) {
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
          title: { type: 'string', minLength: 1, maxLength: MAX_TITLE_LENGTH },
          note: { type: 'string', maxLength: MAX_NOTE_LENGTH },
        },
        required: ['startMs', 'endMs', 'title', 'note'],
        additionalProperties: false,
      },
      /** @param {unknown} args @returns {ToolCallResult} */
      execute: (args) => {
        if (!isPlainObject(args) || typeof args.title !== 'string' || typeof args.note !== 'string') {
          return { ok: false, tool: 'create_marker_draft', error: '標題與筆記必須為字串，已保留原狀態。', state: cloneState(state) };
        }
        if (args.hotspotId !== undefined && (typeof args.hotspotId !== 'string' || !state.hotspots.some(spot => spot.id === args.hotspotId))) {
          return { ok: false, tool: 'create_marker_draft', error: '引用的 hotspotId 不存在，已保留原狀態。', state: cloneState(state) };
        }
        const title = args.title.trim();
        const note = args.note.trim();
        if (!title || title.length > MAX_TITLE_LENGTH || note.length > MAX_NOTE_LENGTH || !Number.isSafeInteger(args.endMs)) {
          return { ok: false, tool: 'create_marker_draft', error: '標記區間或標題無效，已保留原狀態。', state: cloneState(state) };
        }
        try {
          validateMarkerRange(args.startMs, args.endMs, state.durationMs);
        } catch {
          return { ok: false, tool: 'create_marker_draft', error: '標記區間或標題無效，已保留原狀態。', state: cloneState(state) };
        }
        if (hasForbiddenScoringText(`${title} ${note}`)) {
          return { ok: false, tool: 'create_marker_draft', error: '標記內容不可包含主觀評分字樣，已保留原狀態。', state: cloneState(state) };
        }
        const created = {
          id: allocateMarkerId(),
          ...(args.hotspotId ? { hotspotId: args.hotspotId } : {}),
          startMs: args.startMs,
          endMs: args.endMs,
          title,
          note,
        };
        state.markers.push(created);
        // 回傳深拷貝避免外部直接改寫內部已驗證標記。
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
        additionalProperties: false,
      },
      /** @param {unknown} args @returns {ToolCallResult} */
      execute: (args) => {
        if (
          !isPlainObject(args)
          || !Number.isFinite(args.scale) || args.scale < 0.25 || args.scale > 4.0
          || !Number.isFinite(args.x) || Math.abs(args.x) > 2.0
          || !Number.isFinite(args.y) || Math.abs(args.y) > 2.0
        ) {
          return { ok: false, tool: 'auto_overlay_fit', error: '疊影參數超出安全範圍，已保留原狀態。', state: cloneState(state) };
        }
        state.overlay = { scale: args.scale, x: args.x, y: args.y };
        return { ok: true, tool: 'auto_overlay_fit', result: structuredClone(state.overlay), state: cloneState(state) };
      },
    },
  ];

  const byName = new Map(tools.map(tool => [tool.name, tool]));
  return {
    tools,
    getState: () => cloneState(state),
    /** @param {string} name @param {unknown} args @returns {ToolCallResult} */
    call: (name, args) => {
      const tool = byName.get(name);
      if (!tool) return { ok: false, tool: name, error: `未知工具：${name}`, state: cloneState(state) };
      return tool.execute(args);
    },
  };
}

/**
 * 偵測並註冊標準 WebMCP `document.modelContext.registerTool()`；舊版 `navigator.modelContext` 僅作診斷記錄，不靜默註冊。
 * @param {ReturnType<typeof createDanceToolRegistry>} registry
 * @param {{ document?: any; navigator?: any; signal?: AbortSignal }} [options]
 */
export async function registerWebMcpTools(registry, options = {}) {
  const doc = options.document !== undefined ? options.document : (typeof document !== 'undefined' ? document : null);
  const nav = options.navigator !== undefined ? options.navigator : (typeof navigator !== 'undefined' ? navigator : null);
  const supported = !!(doc && 'modelContext' in doc && typeof doc.modelContext?.registerTool === 'function');
  const legacyNavigatorDetected = !!(nav && 'modelContext' in nav && typeof nav.modelContext?.registerTool === 'function');
  /** @type {Array<{ tool: string; ok: boolean; error?: string }>} */
  const registered = [];
  /** @type {Array<() => void>} */
  const disposers = [];

  if (!supported || options.signal?.aborted) {
    return {
      supported,
      legacyNavigatorDetected,
      registered,
      unregister: () => {},
    };
  }

  for (const tool of registry.tools) {
    if (options.signal?.aborted) break;
    try {
      const handle = await doc.modelContext.registerTool({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        /** @param {unknown} args */
        execute: async (args) => {
          const outcome = registry.call(tool.name, args);
          return {
            content: [{ type: 'text', text: JSON.stringify(outcome) }],
            isError: !outcome.ok,
          };
        },
      });
      if (typeof handle === 'function') disposers.push(handle);
      else if (handle && typeof handle.unregister === 'function') disposers.push(() => handle.unregister());
      // 部分實作不回傳 handle，須改透過 unregisterTool(name) 確保卸載與取消不殘留工具。
      else if (typeof doc.modelContext.unregisterTool === 'function') {
        disposers.push(() => doc.modelContext.unregisterTool(tool.name));
      }
      registered.push({ tool: tool.name, ok: true });
    } catch (error) {
      registered.push({ tool: tool.name, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const unregister = () => {
    options.signal?.removeEventListener('abort', unregister);
    while (disposers.length) {
      const dispose = disposers.pop();
      try { dispose?.(); } catch { /* 清理單一工具失敗時仍繼續卸載其餘工具。 */ }
    }
  };
  // 註冊 await 期間若 signal 已觸發中止，事後補綁監聽不會執行，必須立即卸載已完成註冊的工具。
  if (options.signal?.aborted) unregister();
  else if (options.signal) options.signal.addEventListener('abort', unregister, { once: true });

  return { supported, legacyNavigatorDetected, registered, unregister };
}

/** @param {string} token @returns {number | null} */
function parseTimeTokenToMs(token) {
  if (token.includes(':')) {
    const parts = token.split(':');
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0 || secs >= 60) return null;
    return Math.round((mins * 60 + secs) * 1000);
  }
  const secs = Number(token);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
}

const NEGATION_PATTERN = /(?:不要|別|不用|無需|無須|不必|取消|關閉|停止|關掉|移除|不開啟|不開|不顯示|不看|不進行|不執行|不做|不設|\b(?:do\s+not|don['’]?t|never|no|not|without|stop|cancel|disable|remove|turn\s+off|avoid)\b)/i;
const SUBCLAUSE_BREAK_PATTERN = /(?:但是|但|不過|可是|並且|然後|而且|並|而|\b(?:but|however|then|and)\b)/gi;
const OTHER_ACTION_KEYWORD_PATTERN = /(?:對齊|對時|sync|疊影|等高|overlay|差異|哪裡差|熱點|diff)/i;
const LOOP_WORD_PATTERN = /(?:循環|重播|重複|放慢|慢放|倍|x|×|loop|repeat|slow)/i;
const ANY_RATE_PATTERN = /(?<![\d.])(-?\d+(?:\.\d+)?)\s*(?:倍|x|×)/gi;

/** @param {string} clause @param {number} index @param {number} length */
function getSubclauseBounds(clause, index, length) {
  let start = 0;
  let end = clause.length;
  for (const br of clause.matchAll(SUBCLAUSE_BREAK_PATTERN)) {
    const brStart = br.index ?? 0;
    const brEnd = brStart + br[0].length;
    if (brEnd <= index) start = brEnd;
    else if (brStart >= index + length) {
      end = brStart;
      break;
    }
  }
  return { start, end };
}

/** @param {string} clause @param {number} index @param {number} length */
function hasNegationPrefix(clause, index, length) {
  const { start } = getSubclauseBounds(clause, index, length);
  const prefix = clause.slice(Math.max(start, index - 24), index);
  return NEGATION_PATTERN.test(prefix);
}

/** @param {string} clause @param {RegExp} keyword */
function hasNegationBefore(clause, keyword) {
  const match = keyword.exec(clause);
  if (!match) return false;
  return hasNegationPrefix(clause, match.index, match[0].length);
}

/**
 * 檢查時間區間前後的否定詞；後方否定若只修飾另一個動作（如「不要開疊影」）則不誤擋循環。
 * @param {string} clause
 * @param {RegExpMatchArray} rangeMatch
 */
function isRangeNegated(clause, rangeMatch) {
  const matchIndex = rangeMatch.index ?? 0;
  if (hasNegationPrefix(clause, matchIndex, rangeMatch[0].length)) return true;
  const { end } = getSubclauseBounds(clause, matchIndex, rangeMatch[0].length);
  const suffix = clause.slice(matchIndex + rangeMatch[0].length, Math.min(end, matchIndex + rangeMatch[0].length + 24));
  const negMatch = NEGATION_PATTERN.exec(suffix);
  if (!negMatch) return false;
  const tail = suffix.slice(negMatch.index + negMatch[0].length);
  if (OTHER_ACTION_KEYWORD_PATTERN.test(tail) && !LOOP_WORD_PATTERN.test(tail)) return false;
  return true;
}

/** @typedef {{ status: 'omitted' | 'valid' | 'unsupported'; rate?: 0.5 | 0.75 | 1 }} ClauseRate */

/** @param {string} clause @returns {ClauseRate} */
function extractClauseRate(clause) {
  /** @type {Array<0.5 | 0.75 | 1>} */
  const validRates = [];
  for (const match of clause.matchAll(ANY_RATE_PATTERN)) {
    const idx = match.index ?? 0;
    if (hasNegationPrefix(clause, idx, match[0].length)) continue;
    const value = Number(match[1]);
    if (!isAllowedRate(value)) return { status: 'unsupported' };
    validRates.push(value);
  }
  return validRates.length > 0 ? { status: 'valid', rate: validRates[0] } : { status: 'omitted' };
}

/**
 * 純本機規則意圖解析器：無內建 LLM 時將常見繁中／英文練舞指令轉為確定性工具呼叫，並過濾日期、否定子句與不支援倍速。
 * @param {string} text
 * @param {{ overlay?: { scale: number; x: number; y: number }; offsetMs?: number; durationMs?: number }} [defaults]
 * @returns {ParsedIntentAction[]}
 */
export function parseDanceIntent(text, defaults = {}) {
  if (typeof text !== 'string') return [];
  /** @type {ParsedIntentAction[]} */
  const actions = [];
  const clauses = text.split(/[，,。；;\n]+/).map(part => part.trim()).filter(Boolean);

  // 時間區間必須含 ':' 或 '秒' 單位，防止把 '2026-12' 等日期誤判成循環區間。
  const timeToken = '(?:\\d+:\\d{1,2}(?:\\.\\d+)?|\\d+(?:\\.\\d+)?\\s*秒)';
  const rangeRegex = new RegExp(`(${timeToken})\\s*(?:到|至|~|-|–|\\bto\\b)\\s*(${timeToken})`, 'i');
  const alignRegex = /對齊|對時|sync/i;
  const overlayRegex = /疊影|等高|overlay/i;
  const diffRegex = /差異|哪裡差|熱點|diff/i;

  /** @type {ClauseRate} */
  let sharedRate = { status: 'omitted' };
  for (const clause of clauses) {
    // 僅採獨立速度子句作為跨子句共用速度，避免把其他動作（例如疊影縮放倍數）或被拒絕片段的倍速污染到別的指令。
    const hasActionKeyword = rangeRegex.test(clause) || alignRegex.test(clause) || overlayRegex.test(clause) || diffRegex.test(clause);
    if (!hasActionKeyword) {
      const candidate = extractClauseRate(clause);
      if (candidate.status !== 'omitted') {
        sharedRate = candidate;
        break;
      }
    }
  }

  for (const clause of clauses) {
    const clauseRate = extractClauseRate(clause);
    const effectiveRate = clauseRate.status !== 'omitted' ? clauseRate : sharedRate;

    const rangeMatch = clause.match(rangeRegex);
    if (rangeMatch && !isRangeNegated(clause, rangeMatch) && effectiveRate.status !== 'unsupported') {
      const rate = effectiveRate.status === 'valid' && effectiveRate.rate !== undefined ? effectiveRate.rate : 0.75;
      const startMs = parseTimeTokenToMs(rangeMatch[1].replace(/秒/g, '').trim());
      const endMs = parseTimeTokenToMs(rangeMatch[2].replace(/秒/g, '').trim());
      const withinDuration = defaults.durationMs === undefined || (endMs !== null && endMs <= defaults.durationMs);
      const withinSlowCap = startMs !== null && endMs !== null && (endMs - startMs) / rate <= MAX_COMPARISON_MS;
      if (startMs !== null && endMs !== null && startMs >= 0 && endMs > startMs && withinDuration && withinSlowCap) {
        actions.push({ tool: 'set_loop', args: { startMs, endMs, rate } });
      }
    }
    if (alignRegex.test(clause) && !hasNegationBefore(clause, alignRegex) && defaults.offsetMs !== undefined && effectiveRate.status !== 'unsupported') {
      const rate = effectiveRate.status === 'valid' && effectiveRate.rate !== undefined ? effectiveRate.rate : 0.75;
      actions.push({ tool: 'auto_align', args: { offsetMs: defaults.offsetMs, rate } });
    }
    if (overlayRegex.test(clause) && !hasNegationBefore(clause, overlayRegex)) {
      actions.push({ tool: 'auto_overlay_fit', args: defaults.overlay ? { ...defaults.overlay } : { scale: 1, x: 0, y: 0 } });
    }
    if (diffRegex.test(clause) && !hasNegationBefore(clause, diffRegex)) {
      actions.push({ tool: 'inspect_diffs', args: { maxHotspots: 3 } });
    }
  }
  return actions;
}

/**
 * 唯讀探測當前瀏覽器的 Chrome Built-in AI 與 WebMCP 原生支援現狀，不觸發模型下載或麥克風權限。
 * @param {{ languageModel?: unknown; document?: any; navigator?: any; languages?: string[] }} [options]
 */
export async function probeWave2Capabilities(options = {}) {
  const languageModel = resolveLanguageModel(options.languageModel);
  const host = /** @type {Record<string, any>} */ (globalThis);
  const legacyAiPresent = !!host.ai?.languageModel;
  const languages = resolveOutputLanguages(options.languages);
  /** @type {Record<string, string>} */
  const availability = {};

  if (languageModel) {
    /** @type {Array<[string, Record<string, unknown>]>} */
    const probes = [
      ['text', { expectedInputs: [{ type: 'text', languages }], expectedOutputs: [{ type: 'text', languages }] }],
      ['image', { expectedInputs: [{ type: 'text', languages }, { type: 'image' }], expectedOutputs: [{ type: 'text', languages }] }],
      ['audio', { expectedInputs: [{ type: 'text', languages }, { type: 'audio' }], expectedOutputs: [{ type: 'text', languages }] }],
    ];
    for (const [name, opts] of probes) {
      try {
        availability[name] = typeof languageModel.availability === 'function'
          ? String(await languageModel.availability(opts))
          : 'no-availability-method';
      } catch (error) {
        availability[name] = `error:${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }

  const doc = options.document !== undefined ? options.document : (typeof document !== 'undefined' ? document : null);
  const nav = options.navigator !== undefined ? options.navigator : (typeof navigator !== 'undefined' ? navigator : null);

  return {
    cloudSpeechPolicy: CLOUD_SPEECH_POLICY,
    microphonePolicy: 'not-requested',
    languageModel: {
      apiPresent: !!languageModel,
      legacyAiPresent,
      availability,
    },
    webMcp: {
      documentNative: !!(doc && 'modelContext' in doc && typeof doc.modelContext?.registerTool === 'function'),
      navigatorLegacy: !!(nav && 'modelContext' in nav && typeof nav.modelContext?.registerTool === 'function'),
    },
  };
}
