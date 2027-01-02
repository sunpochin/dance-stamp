/* 檔案用途：組裝純本機、匿名淨化後的診斷回饋小卡 Markdown，絕不含檔名、路徑、網址或筆記正文。所在層：純邏輯／隱私淨化。主要關聯：main.js、feedbackCard.test.ts。 */

export const MAX_ERROR_TOKEN_LENGTH = 48;
export const MAX_USER_DESCRIPTION_LENGTH = 500;

const VALID_VIEWPORT_BUCKETS = new Set(['mobile-narrow', 'mobile', 'tablet', 'desktop', 'unknown']);
const VALID_AUDIO_PATHS = new Set(['bounded-aac-v1', 'media-element', 'unknown']);
const DEFAULT_MODE_KEYS = /** @type {const} */ (['compare', 'loop', 'mirror', 'ramp']);
const SENSITIVE_KEY_PATTERN = /(?:file|path|url|uri|name|title|note|email|token|secret|password|key)/i;
const ERROR_NAME_PATTERN = /^(?:[A-Za-z][A-Za-z0-9_]{0,46}(?:Error|Exception)|Error)$/;
// 檔名本體允許成對的短 ASCII 括號／方括號（如 (1)、(copy)、[1]），並排除全形句子括號與 [redacted] 佔位符避免誤吃外層說明。
const FILENAME_BOUNDARY_CLASS = '\\s/\\\\"\'<>()[\\]{},，。；;「」『』（）【】《》、：:！？!?';
const FILENAME_BODY_CHAR = `[^${FILENAME_BOUNDARY_CLASS}]`;
const FILENAME_PAREN_GROUP = '\\([^()[\\]\\r\\n/\\\\"\'<>,，。；;「」『』（）【】《》、：:！？!?]{1,24}\\)';
const FILENAME_BRACKET_GROUP = '\\[(?!redacted\\])[^()[\\]\\r\\n/\\\\"\'<>,，。；;「」『』（）【】《》、：:！？!?]{1,24}\\]';
const FILENAME_BODY_TOKEN = `(?:${FILENAME_BODY_CHAR}|${FILENAME_PAREN_GROUP}|${FILENAME_BRACKET_GROUP})+`;
const FILENAME_EXT_PATTERN = '(?:mp4|mov|m4v|webm|mkv|avi|3gp|wmv|flv|mp3|wav|aac|m4a|flac|ogg|opus|heic|heif|json|png|jpe?g|webp|txt|csv|md|pdf|docx?|xlsx?|pptx?|zip|log|srt|vtt|html|js|ts)';
const FILENAME_URI_SPACED_REGEX = new RegExp(`\\b(?:file|sftp|smb):\\/\\/[^\\n"'<>，。；;「」『』（）【】《》、：:！？!?]{0,512}?\\.${FILENAME_EXT_PATTERN}(?=$|[^A-Za-z0-9_])`, 'gi');
// 以 lookbehind 鎖定 token 邊界起點，避免超長無空白字串從每個字元重試造成二次方回溯。
const FILENAME_REGEX = new RegExp(`(?<=^|[${FILENAME_BOUNDARY_CLASS}])(?:${FILENAME_BODY_TOKEN}[ \\t]+){0,8}${FILENAME_BODY_TOKEN}\\.${FILENAME_EXT_PATTERN}(?=$|[^A-Za-z0-9_])`, 'gi');

/**
 * 將 ASCII 控制字元替換為空白（保留或依參數移除換行），避免在 regex 中直接寫入控制碼觸發 lint 警告。
 * @param {string} text
 * @param {boolean} allowNewline
 * @returns {string}
 */
function stripControlChars(text, allowNewline) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10 && allowNewline) {
      out += '\n';
    } else if (code === 13 && allowNewline) {
      if (text.charCodeAt(i + 1) !== 10) out += '\n';
    } else if (code < 32 || code === 127) {
      out += ' ';
    } else {
      out += text[i];
    }
  }
  return out;
}

/**
 * 依 UTF-16 code point 安全截斷字串並附加省略號，避免從高代理字元中間切斷表情符號。
 * @param {string} text
 * @param {number} maxLength
 * @returns {string}
 */
function truncateSafely(text, maxLength) {
  if (text.length <= maxLength) return text;
  let end = Math.max(0, maxLength - 1);
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end)}…`;
}

/**
 * 從字串中剝除網址、行動端 URI、路徑、Unicode 與含空白檔名、email、憑證樣式、IP 與電話，防止誤貼私密資訊外洩。
 * @param {string} text
 * @returns {{ text: string, changed: boolean }}
 */
function sanitizeSensitiveText(text) {
  const current = text
    // 先移除含空白的本機／遠端檔案 URI（至副檔名止），避免後續僅截到第一個空白而殘留 Folder/clip (1).mp4。
    .replace(FILENAME_URI_SPACED_REGEX, ' [redacted] ')
    // 再移除各類協定網址與行動端媒體 URI，避免後面的冒號或斜線比對把 scheme 當成一般前綴。
    .replace(/\b(?:https?|blob|file|data|ftp|sftp|smb|wss?|mailto|content|ph|assets-library|javascript|vbscript):[^\s]*/gi, ' [redacted] ')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, ' [redacted] ')
    // 移除 Bearer（含結尾 = 填充）、GitHub 各類 token、雲端／AI 含連字號金鑰與無前導問號之機密鍵值（含複合名稱與等號前後空白）。
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*(?=$|\s|[),.;'"])/gi, ' [redacted] ')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9_]+|sk_test_[A-Za-z0-9_]+|xox[baprs]-[A-Za-z0-9-]+|glpat-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?|sk-[A-Za-z0-9_-]{16,})\b/gi, ' [redacted] ')
    .replace(/\b(?:token|secret|password|passwd|pwd|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|client[-_]?secret|session[-_]?token|authorization|auth)(?:\s*=\s*|\s*[:：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s&;，。；]+)/gi, ' [redacted] ')
    .replace(/[?&][A-Za-z0-9_.-]+=[^\s&]*/g, ' [redacted] ')
    // 清除引號內以路徑根符號開頭之含空白路徑，保留引號外無路徑語意的一般字串。
    .replace(/(["'])(?:[A-Za-z]:\\|\\\\|\/\/|~\/|\/)[^"'\n]+\1/g, '$1[redacted]$1')
    // 清除 Windows UNC（\\server\share）與 //server/share 網路路徑（含中段含空白資料夾）。
    .replace(/\\\\[^\\/\s,;'"()<>]+(?:\\[^\\/\n,;'"()<>]+)*\\[^\s\\/,;'"()<>]+/g, ' [redacted] ')
    .replace(/(^|[\s"'(=:[{])(\/\/[^\s/\\,;'"()<>]+(?:\/[^\s,;'"()<>]+)+)/g, '$1[redacted]')
    // 清除 Windows 磁碟機路徑與 ~/ 家目錄路徑（支援中段空白資料夾，保留前導 =/: 等符號）。
    .replace(/(^|[\s"'(=:[{])([A-Za-z]:\\(?:[^\\/\n,;'"()<>]+\\)*[^\s\\/,;'"()<>]+|~\/(?:[^/\n,;'"()<>]+\/)*[^\s/,;'"()<>]*)/g, '$1[redacted]')
    // 清除知名系統根目錄（含中段空白資料夾如 /Volumes/My Drive/private-song）。
    .replace(/(^|[\s"'(=:[{])(\/(?:Users|home|var|tmp|private|Volumes|sdcard|storage|mnt|etc|opt|srv|root|Desktop|Documents|Downloads|Movies|Pictures|Music)(?:\/[^/\n,;'"()<>]+)*\/[^\s,;'"()<>]+|\/(?:Users|home|var|tmp|private|Volumes|sdcard|storage|mnt|etc|opt|srv|root|Desktop|Documents|Downloads|Movies|Pictures|Music)\/[^\s,;'"()<>]*)/gi, '$1[redacted]')
    // 清除其他雙層以上之 POSIX／Windows 相對與絕對路徑，保留單純 "Chrome / Safari" 空格分隔文字。
    .replace(/(^|[\s"'(=:[{])(\/[^\s/\\,;'"()<>]+\/[^\s,;'"()<>]*)/g, '$1[redacted]')
    .replace(/(^|[\s"'(=:[{])((?:[^\s/\\,;'"()<>]+[\\/]){2,}[^\s,;'"()<>]+)/g, '$1[redacted]')
    // 最後針對非空格的 "=/" 或 ":/" 前綴路徑兜底抹除，再清理含 Unicode 與空白之完整檔名。
    .replace(/(^|[^\s])([:=])(\/[^\s,;'"()<>]+)/g, (_match, prev, sep) => `${prev}${sep}[redacted]`)
    .replace(FILENAME_REGEX, '[redacted]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' [redacted] ')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ' [redacted] ')
    .replace(/\b09\d{2}[-\s]?\d{3}[-\s]?\d{3}\b/g, ' [redacted] ');

  return { text: current, changed: current !== text };
}

/**
 * 將任意錯誤物件或訊息淨化為安全且有長度上限的錯誤代碼／類別，絕不輸出路徑、網址、檔名或長字串。
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeErrorToken(value) {
  if (value === null || value === undefined) return 'none';
  /** @type {string} */
  let raw;
  try {
    if (value instanceof Error) {
      // Error.message 常夾帶原生檔案或路徑描述，只取 Error.name 再走統一淨化。
      raw = typeof value.name === 'string' && value.name.trim() ? value.name : 'Error';
    } else if (typeof value === 'string') {
      raw = value;
    } else if (typeof value === 'object') {
      if ('code' in value && typeof value.code === 'string') {
        raw = value.code;
      } else if ('name' in value && typeof value.name === 'string' && ERROR_NAME_PATTERN.test(value.name.trim())) {
        // 支援跨 realm 或 Worker 序列化之純物件錯誤名稱（絕不讀取 message）。
        raw = value.name;
      } else {
        return 'unknown-error';
      }
    } else {
      return 'unknown-error';
    }
  } catch {
    return 'unknown-error';
  }

  const normalized = stripControlChars(raw, false).replace(/\s+/g, ' ').trim();
  if (!normalized) return 'none';

  // 先剝除所有路徑、網址、email、token 與檔名後再做代碼判斷，避免網址 scheme 誤判為錯誤前綴。
  const redactedResult = sanitizeSensitiveText(normalized);
  const cleaned = redactedResult.text
    .replace(/[\\/]+/g, ' ')
    .replace(/\[redacted\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 'redacted';

  // 僅在原始 normalized 字串開頭即為標準 Error/Exception，且前綴本身未觸發 redact 時放行前綴；
  // 避免前段網址或路徑被剝除後，讓後方的私有字詞補位成錯誤前綴而外洩。
  const errorPrefix = normalized.match(/^([A-Za-z][A-Za-z0-9_]{0,46}(?:Error|Exception)|Error)(?:\s*:|\s|$)/);
  if (errorPrefix) {
    if (errorPrefix[1].length > MAX_ERROR_TOKEN_LENGTH) return 'redacted';
    if (!sanitizeSensitiveText(errorPrefix[1]).changed) return errorPrefix[1];
    return 'redacted';
  }

  // 若剝除敏感片段後仍有殘餘文字（如網址後方附帶雜訊），一律遮罩以免殘餘字詞外洩。
  if (redactedResult.changed) {
    return 'redacted';
  }

  // 只允許簡短、無空白的 ASCII 錯誤代碼，同時擋掉含連字號高熵字串／長代碼以免筆記或金鑰殘留。
  if (
    cleaned.length <= MAX_ERROR_TOKEN_LENGTH &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$/.test(cleaned) &&
    !/^[0-9a-f]{24,}$/i.test(cleaned) &&
    !/^[A-Za-z0-9_]{28,}$/.test(cleaned)
  ) {
    return cleaned;
  }

  return 'redacted';
}

/**
 * 將螢幕視窗尺寸轉換為匿名級距，不輸出精確像素指紋。
 * @param {number} width
 * @param {number} height
 * @returns {'mobile-narrow' | 'mobile' | 'tablet' | 'desktop' | 'unknown'}
 */
export function bucketViewport(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 'unknown';
  }
  if (width < 380) return 'mobile-narrow';
  if (width < 768) return 'mobile';
  if (width < 1024) return 'tablet';
  return 'desktop';
}

/**
 * 安全偵測瀏覽器核心媒體與離線能力布林值，不讀取 userAgent 等指紋字串。
 * @param {Record<string, any>} [env]
 * @returns {{ WebCodecs: boolean, MediaRecorder: boolean, SpeechSynthesis: boolean, ServiceWorker: boolean, indexedDB: boolean }}
 */
export function detectFeedbackCapabilities(env = globalThis) {
  /** @param {() => boolean} probe */
  const check = probe => {
    try {
      return Boolean(probe());
    } catch {
      return false;
    }
  };
  return {
    WebCodecs: check(() => typeof env?.VideoEncoder === 'function' && typeof env?.VideoDecoder === 'function'),
    MediaRecorder: check(() => typeof env?.MediaRecorder === 'function'),
    SpeechSynthesis: check(() => Boolean(env?.speechSynthesis)),
    ServiceWorker: check(() => Boolean(env?.navigator?.serviceWorker)),
    indexedDB: check(() => Boolean(env?.indexedDB)),
  };
}

/**
 * 淨化使用者選填的卡點描述為純文字：限長、移除控制碼、遮罩誤貼路徑/網址，並替換圍欄與尖括號避免跳脫或 HTML 解析。
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeUserDescription(value) {
  if (typeof value !== 'string') return '';
  const stripped = stripControlChars(value, true).trim();
  if (!stripped) return '';
  const redacted = sanitizeSensitiveText(stripped).text
    .replace(/```|~~~/g, "'''")
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return truncateSafely(redacted, MAX_USER_DESCRIPTION_LENGTH);
}

/**
 * 過濾並整理模式布林旗標，只輸出明確的布林值，絕不輸出字串或疑似路徑／名稱欄位。
 * @param {unknown} modes
 * @returns {Array<[string, boolean]>}
 */
function sanitizeModeFlags(modes) {
  /** @type {Map<string, boolean>} */
  const flags = new Map(DEFAULT_MODE_KEYS.map(key => [key, false]));
  if (modes && typeof modes === 'object' && !Array.isArray(modes)) {
    for (const [key, rawValue] of Object.entries(modes)) {
      if (typeof rawValue !== 'boolean') continue;
      if (!/^[a-z][a-zA-Z0-9_-]{0,23}$/.test(key)) continue;
      if (SENSITIVE_KEY_PATTERN.test(key)) continue;
      flags.set(key, rawValue);
    }
  }
  return [...flags.entries()];
}

/**
 * @typedef {{
 *   viewport?: { width?: number, height?: number },
 *   viewportBucket?: string,
 *   capabilities?: Partial<Record<'WebCodecs' | 'webCodecs' | 'MediaRecorder' | 'mediaRecorder' | 'SpeechSynthesis' | 'speechSynthesis' | 'ServiceWorker' | 'serviceWorker' | 'indexedDB', boolean>>,
 *   playbackRate?: number,
 *   modes?: Record<string, unknown>,
 *   diagnostics?: { stage?: unknown, audioPath?: unknown, lastError?: unknown, autoSyncReason?: unknown },
 *   userDescription?: string,
 * }} FeedbackSnapshot
 */

/**
 * 將匿名快照組裝為可供使用者檢視後手動複製的純文字 Markdown 回饋小卡。
 * @param {FeedbackSnapshot} [snapshot]
 * @returns {string}
 */
export function buildFeedbackCardMarkdown(snapshot = {}) {
  const safeSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const viewportWidth = safeSnapshot.viewport?.width;
  const viewportHeight = safeSnapshot.viewport?.height;
  const hasValidViewport =
    typeof viewportWidth === 'number' &&
    typeof viewportHeight === 'number' &&
    Number.isFinite(viewportWidth) &&
    Number.isFinite(viewportHeight) &&
    viewportWidth > 0 &&
    viewportHeight > 0;
  const viewportLabel = hasValidViewport
    ? bucketViewport(viewportWidth, viewportHeight)
    : typeof safeSnapshot.viewportBucket === 'string' && VALID_VIEWPORT_BUCKETS.has(safeSnapshot.viewportBucket)
      ? safeSnapshot.viewportBucket
      : 'unknown';

  const caps = safeSnapshot.capabilities && typeof safeSnapshot.capabilities === 'object' ? safeSnapshot.capabilities : {};
  const capLine = [
    `WebCodecs=${Boolean(caps.WebCodecs ?? caps.webCodecs)}`,
    `MediaRecorder=${Boolean(caps.MediaRecorder ?? caps.mediaRecorder)}`,
    `SpeechSynthesis=${Boolean(caps.SpeechSynthesis ?? caps.speechSynthesis)}`,
    `ServiceWorker=${Boolean(caps.ServiceWorker ?? caps.serviceWorker)}`,
    `indexedDB=${Boolean(caps.indexedDB)}`,
  ].join(', ');

  const rate = safeSnapshot.playbackRate;
  const rateLabel =
    typeof rate === 'number' && Number.isFinite(rate) && rate > 0 && rate <= 16
      ? `${Number(rate.toFixed(2))}x`
      : 'unknown';

  const modeLine = sanitizeModeFlags(safeSnapshot.modes)
    .map(([key, enabled]) => `${key}=${enabled}`)
    .join(', ');

  const diag = safeSnapshot.diagnostics && typeof safeSnapshot.diagnostics === 'object' ? safeSnapshot.diagnostics : {};
  const stage = sanitizeErrorToken(diag.stage ?? 'idle');
  const audioPath = typeof diag.audioPath === 'string' && VALID_AUDIO_PATHS.has(diag.audioPath) ? diag.audioPath : 'unknown';
  const lastError = sanitizeErrorToken(diag.lastError);
  const autoSyncReason = diag.autoSyncReason != null ? sanitizeErrorToken(diag.autoSyncReason) : null;

  const description = sanitizeUserDescription(safeSnapshot.userDescription);

  const lines = [
    '## Dance Stamp 匿名診斷回饋',
    '',
    `- 視窗級距：${viewportLabel}`,
    `- 瀏覽器能力：${capLine}`,
    `- 播放倍率：${rateLabel}`,
    `- 執行階段：${stage}`,
    `- 音訊路徑：${audioPath}`,
    `- 模式旗標：${modeLine}`,
    `- 最後錯誤代碼：${lastError}`,
  ];
  if (autoSyncReason && autoSyncReason !== 'none') {
    lines.push(`- 自動對齊狀態：${autoSyncReason}`);
  }
  lines.push(
    '',
    '### 卡點描述（使用者選填）',
    description || '（未填寫）',
    '',
    '> 完全本機產生，不會自動上傳，不含影片、檔名、路徑、網址與筆記正文。',
  );
  return lines.join('\n');
}

/**
 * 安全嘗試對焦並全選唯讀預覽框，僅在實際呼叫到選取方法且未拋錯時回傳 true，避免空物件誤報成功。
 * @param {{ focus?: () => void, select?: () => void, setSelectionRange?: (start: number, end: number) => void } | null | undefined} previewElement
 * @param {number} length
 * @returns {boolean}
 */
export function selectFeedbackPreview(previewElement, length) {
  if (!previewElement) return false;
  try {
    let selected = false;
    previewElement.focus?.();
    if (typeof previewElement.select === 'function') {
      previewElement.select();
      selected = true;
    }
    if (typeof previewElement.setSelectionRange === 'function') {
      previewElement.setSelectionRange(0, length);
      selected = true;
    }
    return selected;
  } catch {
    // 某些環境下只讀欄位焦點切換失敗時，仍保留畫面上的預覽純文字讓使用者手動選取。
    return false;
  }
}

/**
 * 嘗試寫入系統剪貼簿；若權限遭拒或 API 不可用，改為全選預覽文字框以便使用者手動複製。
 * @param {{
 *   text: string,
 *   clipboard?: { writeText?: (text: string) => Promise<void> } | null,
 *   previewElement?: { focus?: () => void, select?: () => void, setSelectionRange?: (start: number, end: number) => void } | null,
 * }} options
 * @returns {Promise<{ copied: boolean, fallbackSelected: boolean, reason: 'clipboard' | 'clipboard-denied' | 'clipboard-unavailable' }>}
 */
export async function copyFeedbackText({ text, clipboard, previewElement }) {
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return { copied: true, fallbackSelected: false, reason: 'clipboard' };
    } catch {
      const fallbackSelected = selectFeedbackPreview(previewElement, text.length);
      return { copied: false, fallbackSelected, reason: 'clipboard-denied' };
    }
  }
  const fallbackSelected = selectFeedbackPreview(previewElement, text.length);
  return { copied: false, fallbackSelected, reason: 'clipboard-unavailable' };
}
