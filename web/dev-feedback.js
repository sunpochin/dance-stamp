/* 檔案用途：僅於本機開發環境啟用的結構化回饋快照與無網路 Markdown 回饋卡。所在層：Web 開發輔助模組。主要關聯：main.js、metronome.js、web-assets.ts。 */

const DEFAULT_RING_CAPACITY = 10;
const MIN_RING_CAPACITY = 1;
const MAX_RING_CAPACITY = 25;
const MAX_ERROR_CHARS = 240;
const MAX_NOTE_CHARS = 2000;
const MAX_PATH_CHARS = 120;

const ALLOWED_CATEGORIES = new Set([
  'general',
  'visual-layout',
  'audio-sync',
  'beat-grid',
  'playback-export',
  'a11y-keyboard',
]);

const ALLOWED_SCREENS = new Set(['workspace', 'metronome']);
const ALLOWED_UI_MODES = new Set(['comparison-only', 'full', 'standalone-metronome']);
const ALLOWED_AUDIO_PATHS = new Set(['bounded-aac-v1', 'media-element', 'web-audio-synth', 'unknown']);
const ALLOWED_COMPARISON_MODES = new Set(['idle', 'side-by-side', 'overlay']);
const ALLOWED_EXPORT_LAYOUTS = new Set(['side-by-side', 'overlay', 'none']);
const ALLOWED_MONITOR_MODES = new Set(['reference', 'self', 'blend', 'split-lr', 'none']);
const ALLOWED_LOUPE_PRESETS = new Set(['full', 'footwork', 'upper-frame', 'custom', 'none']);
const ALLOWED_RECALL_MODES = new Set(['off', 'alternate', 'half-eight', 'audio-only', 'none']);
const ALLOWED_ACCENT_MODES = new Set(['standard', 'on1', 'on2', 'none']);
const ALLOWED_CLAVE_PATTERNS = new Set(['none', '2-3', '3-2']);
const ALLOWED_ERROR_SOURCES = new Set(['console.error', 'window.error', 'unhandledrejection']);

const NETWORK_URL_PATTERN = /\bhttps?:\/\/([^\s/?#)'"`<>]+)(\/[^\s?#)'"`<>:]*)?(?:\?[^\s#)'"`<>:]*)?(?:#[^\s)'"`<>:]*)?((?::\d+){1,2})?/gi;
const SCHEME_AUTHORITY_PREFIX = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i;
const LOCAL_URI_PATTERN = /\b(?:blob|data|file|filesystem):[^\s)'"`<>]+/gi;
const UNIX_PRIVATE_PATH_PATTERN = /(?:\/Users|\/home|\/private\/var|\/var\/folders|\/Volumes|\/tmp)\/[^\s)'"`<>:]+/g;
const WINDOWS_PATH_PATTERN = /\b[A-Za-z]:\\[^\s)'"`<>]+/g;
const PRIVATE_FILENAME_PATTERN = /\b[^\s/\\'":()[\]<>]+\.(?:mov|mp4|m4v|webm|mkv|avi|m4a|mp3|wav|aac|ogg|flac|json|heic|png|jpg|jpeg|gif)\b/gi;
const BEARER_SECRET_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const KEY_VALUE_SECRET_PATTERN = /\b(?:access_token|refresh_token|id_token|client_secret|api_key|apikey|secret|password|authorization|token|code)\s*[:=]\s*[^\s,&;'")\]}]+/gi;
const TOKEN_BLOB_PATTERN = /\b(?:gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|ya29\.[A-Za-z0-9._-]+|sk-[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{12,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?)\b/g;
const EMAIL_PATTERN = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g;
const LOCAL_BUNDLE_PATH_PATTERN = /^\/[a-z0-9._-]+\.(?:js|mjs|html|css|wasm)$/i;

/**
 * @typedef {'general' | 'visual-layout' | 'audio-sync' | 'beat-grid' | 'playback-export' | 'a11y-keyboard'} FeedbackCategory
 * @typedef {'console.error' | 'window.error' | 'unhandledrejection'} ErrorSource
 * @typedef {{
 *   source: ErrorSource,
 *   timeOffsetSec: number,
 *   message: string,
 * }} SanitizedErrorEntry
 * @typedef {{
 *   entries: SanitizedErrorEntry[],
 *   totalCaptured: number,
 *   droppedCount: number,
 * }} ErrorBufferSnapshot
 */

/**
 * 判斷是否啟用本機開發回饋快照工具。
 * 僅限本機 loopback 主機或明確附加 ?devFeedback=1；一般正式網域完全隱藏且零監聽開銷。
 * @param {{ hostname?: string, search?: string } | null | undefined} locationLike
 * @returns {boolean}
 */
export function isDevFeedbackEnabled(locationLike) {
  if (!locationLike || typeof locationLike !== 'object') return false;
  const host = typeof locationLike.hostname === 'string' ? locationLike.hostname.trim().toLowerCase() : '';
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
    return true;
  }
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost$/.test(host)) {
    return true;
  }
  const search = typeof locationLike.search === 'string' ? locationLike.search : '';
  if (!search) return false;
  try {
    return new URLSearchParams(search).get('devFeedback') === '1';
  } catch {
    return false;
  }
}

/**
 * @param {string} value
 * @param {number} maxCodePoints
 */
function truncateCodePoints(value, maxCodePoints) {
  const points = [...value];
  if (points.length <= maxCodePoints) return value;
  return `${points.slice(0, maxCodePoints).join('')}…`;
}

/**
 * 移除控制字元並摺疊空白，防止多行堆疊或不可見字元破壞結構化卡片。
 * @param {string} text
 */
function collapseWhitespace(text) {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) out += ' ';
    else out += ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * 只保留純結構路由路徑，剝除 query、hash、本機家目錄與任何媒體檔名。
 * @param {unknown} rawPathname
 * @returns {string}
 */
export function sanitizePathname(rawPathname) {
  if (typeof rawPathname !== 'string') return '/';
  let cleaned = collapseWhitespace(rawPathname);
  if (!cleaned) return '/';
  cleaned = cleaned.replace(SCHEME_AUTHORITY_PREFIX, '');
  const queryIndex = cleaned.indexOf('?');
  if (queryIndex !== -1) cleaned = cleaned.slice(0, queryIndex);
  const hashIndex = cleaned.indexOf('#');
  if (hashIndex !== -1) cleaned = cleaned.slice(0, hashIndex);
  cleaned = cleaned
    .replace(UNIX_PRIVATE_PATH_PATTERN, '/[redacted-path]')
    .replace(WINDOWS_PATH_PATTERN, '/[redacted-path]')
    .replace(PRIVATE_FILENAME_PATTERN, '[redacted-file]');
  if (!cleaned.startsWith('/')) cleaned = `/${cleaned}`;
  return truncateCodePoints(cleaned, MAX_PATH_CHARS);
}

/**
 * 清洗錯誤訊息與堆疊片段，剔除 blob/file/query URL、家目錄路徑、私人媒體檔名、信箱與憑證。
 * @param {unknown} rawText
 * @returns {string}
 */
export function sanitizeErrorText(rawText) {
  const text = typeof rawText === 'string' ? rawText : String(rawText ?? '');
  const collapsed = collapseWhitespace(text);
  if (!collapsed) return '(empty error)';
  const redacted = collapsed
    .replace(LOCAL_URI_PATTERN, '[redacted-uri]')
    .replace(NETWORK_URL_PATTERN, (_full, _host, pathPart, lineCol) => {
      const candidate = typeof pathPart === 'string' ? pathPart : '';
      const suffix = typeof lineCol === 'string' ? lineCol : '';
      return LOCAL_BUNDLE_PATH_PATTERN.test(candidate) ? `${candidate}${suffix}` : '[redacted-url]';
    })
    .replace(BEARER_SECRET_PATTERN, 'Bearer [redacted-secret]')
    .replace(KEY_VALUE_SECRET_PATTERN, '[redacted-secret]')
    .replace(TOKEN_BLOB_PATTERN, '[redacted-secret]')
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(UNIX_PRIVATE_PATH_PATTERN, '[redacted-path]')
    .replace(WINDOWS_PATH_PATTERN, '[redacted-path]')
    .replace(PRIVATE_FILENAME_PATTERN, '[redacted-file]');
  return truncateCodePoints(redacted, MAX_ERROR_CHARS);
}

/**
 * 安全格式化 console / rejection 參數；絕不展開 File.name、DOM 內容或任意使用者物件屬性。
 * @param {unknown} value
 * @returns {string}
 */
export function formatCapturedArg(value) {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value === 'string') return sanitizeErrorText(value);
  if (typeof Blob !== 'undefined' && value instanceof Blob) return '[Blob]';
  if (typeof Element !== 'undefined' && value instanceof Element) return `<${value.tagName.toUpperCase()}>`;
  if (value instanceof Error) {
    return sanitizeErrorText(`${value.name || 'Error'}: ${value.message || ''}`);
  }
  if (typeof value === 'object') {
    const maybeErr = /** @type {{ name?: unknown, message?: unknown }} */ (value);
    if (typeof maybeErr.name === 'string' && typeof maybeErr.message === 'string' && /Error|Exception/i.test(maybeErr.name)) {
      return sanitizeErrorText(`${maybeErr.name}: ${maybeErr.message}`);
    }
    return '[Object]';
  }
  return sanitizeErrorText(String(value));
}

/**
 * @param {number} value
 * @param {number} decimals
 * @returns {number | null}
 */
function finiteRounded(value, decimals = 3) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * @template {string} T
 * @param {unknown} value
 * @param {Set<string>} allowed
 * @param {T} fallback
 * @returns {T}
 */
function pickEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.has(value) ? /** @type {T} */ (value) : fallback;
}

/**
 * 建立固定上限的近期錯誤環狀緩衝區，超出容量時丟棄最舊紀錄並累計 droppedCount。
 * @param {number} [maxEntries]
 * @param {() => number} [nowMs]
 */
export function createErrorRingBuffer(maxEntries = DEFAULT_RING_CAPACITY, nowMs = () => performance.now()) {
  const capacity = Number.isFinite(maxEntries)
    ? Math.min(MAX_RING_CAPACITY, Math.max(MIN_RING_CAPACITY, Math.trunc(maxEntries)))
    : DEFAULT_RING_CAPACITY;
  /** @type {SanitizedErrorEntry[]} */
  const entries = [];
  let totalCaptured = 0;

  return {
    capacity,
    /**
     * @param {ErrorSource} source
     * @param {unknown} rawMessage
     * @param {number} [explicitOffsetSec]
     */
    push(source, rawMessage, explicitOffsetSec) {
      const safeSource = pickEnum(source, ALLOWED_ERROR_SOURCES, 'console.error');
      const offsetCandidate = explicitOffsetSec !== undefined ? explicitOffsetSec : nowMs() / 1000;
      const timeOffsetSec = Math.max(0, finiteRounded(offsetCandidate, 2) ?? 0);
      const message = sanitizeErrorText(rawMessage);
      totalCaptured += 1;
      if (entries.length >= capacity) entries.shift();
      entries.push({ source: safeSource, timeOffsetSec, message });
    },
    /** @returns {ErrorBufferSnapshot} */
    snapshot() {
      return {
        entries: entries.map(entry => ({ ...entry })),
        totalCaptured,
        droppedCount: Math.max(0, totalCaptured - entries.length),
      };
    },
    clear() {
      entries.length = 0;
      totalCaptured = 0;
    },
  };
}

/**
 * @param {unknown} stage
 * @returns {string}
 */
function sanitizeStageToken(stage) {
  if (typeof stage !== 'string') return 'idle';
  const trimmed = stage.trim();
  return /^[a-z0-9_-]{1,32}$/i.test(trimmed) ? trimmed : 'idle';
}

/**
 * 清洗測試者主動填寫的觀察文字：保留換行以利重現步驟閱讀，但同樣遮罩意外貼入的憑證與本機家目錄。
 * @param {unknown} rawNote
 * @returns {string}
 */
function sanitizeTesterNote(rawNote) {
  if (typeof rawNote !== 'string') return '';
  const normalized = rawNote
    .replace(/\r\n?/g, '\n')
    .replace(LOCAL_URI_PATTERN, '[redacted-uri]')
    .replace(BEARER_SECRET_PATTERN, 'Bearer [redacted-secret]')
    .replace(KEY_VALUE_SECRET_PATTERN, '[redacted-secret]')
    .replace(TOKEN_BLOB_PATTERN, '[redacted-secret]')
    .replace(UNIX_PRIVATE_PATH_PATTERN, '[redacted-path]')
    .replace(WINDOWS_PATH_PATTERN, '[redacted-path]')
    .trim();
  return truncateCodePoints(normalized, MAX_NOTE_CHARS);
}

/**
 * 以白名單欄位建立純結構化快照，未知欄位（如原檔名、影片標題、筆記或網址）一律丟棄。
 * @param {Record<string, any> | null | undefined} input
 */
export function buildDevFeedbackSnapshot(input) {
  const src = input && typeof input === 'object' ? input : {};
  const rawViewport = src.viewport && typeof src.viewport === 'object' ? src.viewport : {};
  const rawPlayback = src.playback && typeof src.playback === 'object' ? src.playback : {};
  const rawFollow = rawPlayback.followEnabled && typeof rawPlayback.followEnabled === 'object' ? rawPlayback.followEnabled : {};
  const rawBeat = src.beatGrid && typeof src.beatGrid === 'object' ? src.beatGrid : {};
  const rawErrors = src.errors && typeof src.errors === 'object' ? src.errors : {};

  const width = typeof rawViewport.width === 'number' && Number.isFinite(rawViewport.width) && rawViewport.width >= 0
    ? Math.round(rawViewport.width)
    : 0;
  const height = typeof rawViewport.height === 'number' && Number.isFinite(rawViewport.height) && rawViewport.height >= 0
    ? Math.round(rawViewport.height)
    : 0;
  const devicePixelRatio = finiteRounded(rawViewport.devicePixelRatio, 2) ?? 1;

  const rawEntries = Array.isArray(rawErrors.entries) ? rawErrors.entries.slice(-MAX_RING_CAPACITY) : [];
  /** @type {SanitizedErrorEntry[]} */
  const safeEntries = rawEntries.map(item => {
    const row = item && typeof item === 'object' ? item : {};
    return {
      source: pickEnum(row.source, ALLOWED_ERROR_SOURCES, 'console.error'),
      timeOffsetSec: Math.max(0, finiteRounded(row.timeOffsetSec, 2) ?? 0),
      message: sanitizeErrorText(row.message),
    };
  });
  const totalCaptured = typeof rawErrors.totalCaptured === 'number' && Number.isFinite(rawErrors.totalCaptured) && rawErrors.totalCaptured >= safeEntries.length
    ? Math.trunc(rawErrors.totalCaptured)
    : safeEntries.length;
  const droppedCount = Math.max(0, totalCaptured - safeEntries.length);

  return {
    category: pickEnum(src.category, ALLOWED_CATEGORIES, 'general'),
    screen: pickEnum(src.screen, ALLOWED_SCREENS, 'workspace'),
    uiMode: pickEnum(src.uiMode, ALLOWED_UI_MODES, 'comparison-only'),
    pathname: sanitizePathname(src.pathname),
    viewport: { width, height, devicePixelRatio },
    stage: sanitizeStageToken(src.stage),
    audioPath: pickEnum(src.audioPath, ALLOWED_AUDIO_PATHS, 'unknown'),
    busy: Boolean(src.busy),
    storageUnconfirmed: Boolean(src.storageUnconfirmed),
    playback: {
      referenceLoaded: Boolean(rawPlayback.referenceLoaded),
      selfLoaded: Boolean(rawPlayback.selfLoaded),
      outputReady: Boolean(rawPlayback.outputReady),
      referencePaused: rawPlayback.referencePaused !== undefined ? Boolean(rawPlayback.referencePaused) : true,
      selfPaused: rawPlayback.selfPaused !== undefined ? Boolean(rawPlayback.selfPaused) : true,
      looping: Boolean(rawPlayback.looping),
      comparisonMode: pickEnum(rawPlayback.comparisonMode, ALLOWED_COMPARISON_MODES, 'idle'),
      exportLayout: pickEnum(rawPlayback.exportLayout, ALLOWED_EXPORT_LAYOUTS, 'none'),
      referenceTimeSec: finiteRounded(rawPlayback.referenceTimeSec, 3),
      selfTimeSec: finiteRounded(rawPlayback.selfTimeSec, 3),
      referenceDurationSec: finiteRounded(rawPlayback.referenceDurationSec, 3),
      selfDurationSec: finiteRounded(rawPlayback.selfDurationSec, 3),
      segmentStartSec: finiteRounded(rawPlayback.segmentStartSec, 3),
      segmentEndSec: finiteRounded(rawPlayback.segmentEndSec, 3),
      offsetSec: finiteRounded(rawPlayback.offsetSec, 3),
      rate: finiteRounded(rawPlayback.rate, 2),
      referenceMirror: Boolean(rawPlayback.referenceMirror),
      selfMirror: Boolean(rawPlayback.selfMirror),
      monitorMode: pickEnum(rawPlayback.monitorMode, ALLOWED_MONITOR_MODES, 'none'),
      loupePreset: pickEnum(rawPlayback.loupePreset, ALLOWED_LOUPE_PRESETS, 'none'),
      loupeZoom: finiteRounded(rawPlayback.loupeZoom, 2),
      recallMode: pickEnum(rawPlayback.recallMode, ALLOWED_RECALL_MODES, 'none'),
      followEnabled: {
        reference: Boolean(rawFollow.reference),
        self: Boolean(rawFollow.self),
      },
    },
    beatGrid: {
      configured: Boolean(rawBeat.configured),
      bpm: finiteRounded(rawBeat.bpm, 2),
      firstBeatMs: finiteRounded(rawBeat.firstBeatMs, 1),
      countInBeats: typeof rawBeat.countInBeats === 'number' && Number.isFinite(rawBeat.countInBeats)
        ? Math.trunc(rawBeat.countInBeats)
        : null,
      beatGuideEnabled: Boolean(rawBeat.beatGuideEnabled),
      metronomeRunning: Boolean(rawBeat.metronomeRunning),
      meter: typeof rawBeat.meter === 'number' && Number.isFinite(rawBeat.meter) ? Math.trunc(rawBeat.meter) : null,
      accentMode: pickEnum(rawBeat.accentMode, ALLOWED_ACCENT_MODES, 'none'),
      clavePattern: pickEnum(rawBeat.clavePattern, ALLOWED_CLAVE_PATTERNS, 'none'),
      claveOnly: Boolean(rawBeat.claveOnly),
    },
    errors: {
      entries: safeEntries,
      totalCaptured,
      droppedCount,
    },
    note: sanitizeTesterNote(src.note),
  };
}

/**
 * 依內容中的連續反引號長度決定外層圍欄，避免測試者輸入 ``` 截斷 Markdown 區塊。
 * @param {string} body
 * @param {number} [minLength]
 */
function fenceFor(body, minLength = 3) {
  let longest = 0;
  let current = 0;
  for (const ch of body) {
    if (ch === '`') {
      current += 1;
      if (current > longest) longest = current;
    } else {
      current = 0;
    }
  }
  return '`'.repeat(Math.max(minLength, longest + 1));
}

/**
 * 輸出可直接貼入 AI 協作對話的無隱私結構化 Markdown 回饋卡。
 * @param {ReturnType<typeof buildDevFeedbackSnapshot>} snapshot
 * @returns {string}
 */
export function formatDevFeedbackMarkdown(snapshot) {
  const safe = buildDevFeedbackSnapshot(snapshot);
  const noteBody = safe.note || '(no tester note entered)';
  const noteFence = fenceFor(noteBody, 3);
  const stateJson = JSON.stringify(
    {
      playback: safe.playback,
      beatGrid: safe.beatGrid,
    },
    null,
    2,
  );
  const jsonFence = fenceFor(stateJson, 3);
  const errorLines = safe.errors.entries.length === 0
    ? ['- None captured']
    : safe.errors.entries.map(entry => {
      const inlineFence = fenceFor(entry.message, 1);
      return `- \`[+${entry.timeOffsetSec.toFixed(2)}s] [${entry.source}]\` ${inlineFence}${entry.message}${inlineFence}`;
    });

  return [
    '## Dance Stamp Dev Feedback Snapshot',
    '',
    `- **Category**: \`${safe.category}\``,
    `- **Screen / Mode**: \`${safe.screen}\` (\`${safe.uiMode}\`)`,
    `- **Route**: \`${safe.pathname}\``,
    `- **Viewport**: \`${safe.viewport.width}x${safe.viewport.height}\` (\`dpr=${safe.viewport.devicePixelRatio}\`)`,
    `- **Stage / Audio**: \`${safe.stage}\` / \`${safe.audioPath}\` (\`busy=${safe.busy}\`, \`storageUnconfirmed=${safe.storageUnconfirmed}\`)`,
    '',
    '### Tester Note',
    `${noteFence}text`,
    noteBody,
    noteFence,
    '',
    '### Structural State',
    `${jsonFence}json`,
    stateJson,
    jsonFence,
    '',
    `### Recent Errors (${safe.errors.entries.length} shown, ${safe.errors.droppedCount} dropped)`,
    ...errorLines,
    '',
  ].join('\n');
}

const CATEGORY_OPTIONS = /** @type {const} */ ([
  ['general', '一般介面／互動觀察'],
  ['visual-layout', '版面／RWD／視覺對齊'],
  ['audio-sync', '音訊監聽／對時偏移'],
  ['beat-grid', 'BPM／八拍／節拍引導'],
  ['playback-export', '雙片預覽／VS 合成匯出'],
  ['a11y-keyboard', '鍵盤焦點／無障礙操作'],
]);

/**
 * 在通過本機／devFeedback=1 閘門時掛載回饋按鈕、原生 modal dialog 與有界錯誤環狀緩衝區；
 * 未通過閘門時回傳 null，不建立任何 DOM 節點，也不掛載任何全域事件或 console 攔截。
 * @param {{
 *   getState: () => Record<string, any>,
 *   windowObject?: Window & typeof globalThis,
 *   documentObject?: Document,
 *   maxErrors?: number,
 * }} options
 */
export function mountDevFeedback(options) {
  const win = options.windowObject ?? window;
  const doc = options.documentObject ?? document;
  if (!isDevFeedbackEnabled(win.location)) return null;

  const ringBuffer = createErrorRingBuffer(options.maxErrors ?? DEFAULT_RING_CAPACITY, () => win.performance.now());
  const originalConsoleError = console.error;
  /** @type {(...args: unknown[]) => void} */
  const wrappedConsoleError = (...args) => {
    try {
      const text = args.map(arg => formatCapturedArg(arg)).join(' ');
      ringBuffer.push('console.error', text);
    } catch {
      /* 診斷擷取失敗不得干擾既有 console 輸出。 */
    }
    Reflect.apply(originalConsoleError, console, args);
  };
  console.error = wrappedConsoleError;

  /** @param {ErrorEvent} event */
  const onWindowError = event => {
    try {
      if (event?.error !== undefined && event.error !== null) {
        ringBuffer.push('window.error', formatCapturedArg(event.error));
        return;
      }
      if (typeof event?.message === 'string' && event.message.trim()) {
        const suffix = typeof event.lineno === 'number' && event.lineno > 0 ? `:${event.lineno}` : '';
        ringBuffer.push('window.error', `${event.message}${suffix}`);
        return;
      }
      const target = event?.target;
      if (typeof Element !== 'undefined' && target instanceof Element) {
        ringBuffer.push('window.error', `<${target.tagName.toUpperCase()}> resource error`);
      }
    } catch {
      /* 忽略擷取自身例外。 */
    }
  };

  /** @param {PromiseRejectionEvent} event */
  const onUnhandledRejection = event => {
    try {
      ringBuffer.push('unhandledrejection', formatCapturedArg(event?.reason));
    } catch {
      /* 忽略擷取自身例外。 */
    }
  };

  win.addEventListener('error', onWindowError, true);
  win.addEventListener('unhandledrejection', onUnhandledRejection);

  const mainRoot = doc.querySelector('main') ?? doc.body;
  const headerActions = doc.querySelector('header > div.actions:not([data-deferred])');
  /** @type {HTMLDivElement | null} */
  let createdWrapper = null;
  let triggerContainer = headerActions;
  if (!triggerContainer) {
    const header = doc.querySelector('header');
    const wrapper = doc.createElement('div');
    wrapper.className = 'actions dev-feedback-actions';
    (header ?? mainRoot).append(wrapper);
    createdWrapper = wrapper;
    triggerContainer = wrapper;
  }

  const triggerButton = doc.createElement('button');
  triggerButton.type = 'button';
  triggerButton.id = 'dev-feedback-open';
  triggerButton.className = 'dev-feedback-trigger';
  triggerButton.setAttribute('aria-haspopup', 'dialog');
  triggerButton.textContent = '開發回饋快照（Dev）';
  triggerContainer.append(triggerButton);

  const dialog = doc.createElement('dialog');
  dialog.id = 'dev-feedback-dialog';
  dialog.className = 'dev-feedback-dialog';
  dialog.setAttribute('aria-labelledby', 'dev-feedback-title');
  dialog.setAttribute('aria-describedby', 'dev-feedback-desc');

  const title = doc.createElement('h2');
  title.id = 'dev-feedback-title';
  title.textContent = '本機開發回饋快照（Dev Only）';

  const desc = doc.createElement('p');
  desc.id = 'dev-feedback-desc';
  desc.className = 'hint';
  desc.textContent = '僅在本機整理視窗尺寸、播放／拍點結構狀態與近期錯誤摘要，零網路請求、不含影片或私人檔名。複製後可直接貼給 AI 協作代理排查。';

  const categoryLabel = doc.createElement('label');
  categoryLabel.htmlFor = 'dev-feedback-category';
  categoryLabel.textContent = '問題類型';
  const categorySelect = doc.createElement('select');
  categorySelect.id = 'dev-feedback-category';
  for (const [value, labelText] of CATEGORY_OPTIONS) {
    categorySelect.add(new Option(labelText, value));
  }
  categoryLabel.append(categorySelect);

  const noteLabel = doc.createElement('label');
  noteLabel.htmlFor = 'dev-feedback-note';
  noteLabel.textContent = '觀察描述／重現步驟（選填）';
  const noteInput = doc.createElement('textarea');
  noteInput.id = 'dev-feedback-note';
  noteInput.rows = 3;
  noteInput.maxLength = MAX_NOTE_CHARS;
  noteInput.placeholder = '例如：390px 寬度下切換疊影預覽時按鈕換行或拍點偏移…';
  noteLabel.append(noteInput);

  const actions = doc.createElement('div');
  actions.className = 'actions';

  const copyButton = doc.createElement('button');
  copyButton.type = 'button';
  copyButton.id = 'dev-feedback-copy';
  copyButton.className = 'primary';
  copyButton.textContent = '複製 Markdown 回饋卡';

  const refreshButton = doc.createElement('button');
  refreshButton.type = 'button';
  refreshButton.id = 'dev-feedback-refresh';
  refreshButton.textContent = '重新擷取狀態';

  const clearErrorsButton = doc.createElement('button');
  clearErrorsButton.type = 'button';
  clearErrorsButton.id = 'dev-feedback-clear-errors';
  clearErrorsButton.textContent = '清空錯誤紀錄';

  const closeButton = doc.createElement('button');
  closeButton.type = 'button';
  closeButton.id = 'dev-feedback-close';
  closeButton.textContent = '關閉';

  actions.append(copyButton, refreshButton, clearErrorsButton, closeButton);

  // 使用 role="status" 而非 role="alert"，避免與保存救援區塊的唯一 assertive alert 語意衝突。
  const statusLine = doc.createElement('p');
  statusLine.id = 'dev-feedback-status';
  statusLine.className = 'hint';
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  const outputLabel = doc.createElement('label');
  outputLabel.htmlFor = 'dev-feedback-output';
  outputLabel.textContent = 'Agent-Ready Markdown 回饋卡（可直接全選複製）';
  const outputTextarea = doc.createElement('textarea');
  outputTextarea.id = 'dev-feedback-output';
  outputTextarea.className = 'dev-feedback-output';
  outputTextarea.rows = 12;
  outputTextarea.readOnly = true;
  outputTextarea.spellcheck = false;
  outputLabel.append(outputTextarea);

  dialog.append(title, desc, categoryLabel, noteLabel, actions, statusLine, outputLabel);
  mainRoot.append(dialog);

  /** @type {HTMLElement | null} */
  let openerElement = null;

  function computeSnapshot() {
    let rawState = {};
    try {
      rawState = options.getState() ?? {};
    } catch (error) {
      ringBuffer.push('console.error', formatCapturedArg(error));
    }
    return buildDevFeedbackSnapshot({
      ...rawState,
      category: categorySelect.value,
      note: noteInput.value,
      pathname: win.location.pathname,
      viewport: {
        width: win.innerWidth,
        height: win.innerHeight,
        devicePixelRatio: win.devicePixelRatio || 1,
      },
      errors: ringBuffer.snapshot(),
    });
  }

  function renderOutput() {
    const markdown = formatDevFeedbackMarkdown(computeSnapshot());
    outputTextarea.value = markdown;
    return markdown;
  }

  function selectFallbackOutput() {
    outputTextarea.focus();
    outputTextarea.select();
    try {
      outputTextarea.setSelectionRange(0, outputTextarea.value.length);
    } catch {
      /* 部分合成測試環境未實作 setSelectionRange 時僅依賴 select()。 */
    }
  }

  function openDialog() {
    if (dialog.open) return;
    openerElement = doc.activeElement instanceof HTMLElement ? doc.activeElement : triggerButton;
    renderOutput();
    statusLine.textContent = '已擷取目前結構狀態；可補充觀察後按「複製 Markdown 回饋卡」。';
    dialog.showModal();
    noteInput.focus();
  }

  function closeDialog() {
    if (!dialog.open) return;
    dialog.close();
    const target = openerElement?.isConnected && !openerElement.matches(':disabled') && openerElement.getClientRects().length > 0
      ? openerElement
      : triggerButton;
    openerElement = null;
    if (target.isConnected && !target.matches(':disabled')) target.focus();
  }

  triggerButton.addEventListener('click', openDialog);
  closeButton.addEventListener('click', closeDialog);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeDialog();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeDialog();
    }
  });
  categorySelect.addEventListener('change', () => {
    renderOutput();
  });
  noteInput.addEventListener('input', () => {
    renderOutput();
  });
  refreshButton.addEventListener('click', () => {
    renderOutput();
    statusLine.textContent = '已重新擷取最新畫面與播放狀態。';
  });
  clearErrorsButton.addEventListener('click', () => {
    ringBuffer.clear();
    renderOutput();
    statusLine.textContent = '已清空本頁近期錯誤紀錄。';
  });
  copyButton.addEventListener('click', async () => {
    const markdown = renderOutput();
    statusLine.textContent = '正在複製回饋卡…';
    const clipboard = win.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(markdown);
        statusLine.textContent = '已複製 Markdown 回饋卡到剪貼簿。';
        return;
      } catch {
        /* 剪貼簿遭拒或不安全環境時自動退回全選文字框。 */
      }
    }
    selectFallbackOutput();
    statusLine.textContent = '剪貼簿無法直接寫入，已自動全選下方回饋卡文字，請按 Cmd/Ctrl+C 複製。';
  });

  return {
    open: openDialog,
    close: closeDialog,
    refresh: renderOutput,
    getSnapshot: computeSnapshot,
    getMarkdown: () => formatDevFeedbackMarkdown(computeSnapshot()),
    dispose() {
      closeDialog();
      win.removeEventListener('error', onWindowError, true);
      win.removeEventListener('unhandledrejection', onUnhandledRejection);
      if (console.error === wrappedConsoleError) console.error = originalConsoleError;
      triggerButton.remove();
      createdWrapper?.remove();
      dialog.remove();
    },
  };
}
