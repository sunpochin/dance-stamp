/* 檔案用途：將節拍器鍵盤事件解析為純操作指令，隔離表單輸入與修飾鍵保護。所在層：純介面邏輯。主要關聯：metronome.js、metronomeShortcuts.test.ts。 */

const IGNORED_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'A', 'VIDEO', 'AUDIO']);

/**
 * @typedef {{
 *   tagName?: string,
 *   isContentEditable?: boolean,
 *   contentEditable?: string,
 *   closest?: (selector: string) => unknown,
 * }} ShortcutTarget
 * @typedef {{
 *   code?: string,
 *   key?: string,
 *   keyCode?: number,
 *   isComposing?: boolean,
 *   repeat?: boolean,
 *   ctrlKey?: boolean,
 *   metaKey?: boolean,
 *   altKey?: boolean,
 *   shiftKey?: boolean,
 *   target?: ShortcutTarget | EventTarget | null,
 * }} ShortcutKeyEvent
 * @typedef {{ type: 'toggle' } | { type: 'tap' } | { type: 'adjustBpm', delta: number }} MetronomeShortcutAction
 */

/**
 * 判斷目前焦點目標是否位於不可搶走按鍵的表單、媒體或可編輯區。
 * @param {ShortcutKeyEvent['target']} target
 * @returns {boolean}
 */
function isIgnoredShortcutTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const candidate = /** @type {ShortcutTarget} */ (target);
  const tag = typeof candidate.tagName === 'string' ? candidate.tagName.toUpperCase() : '';
  if (IGNORED_TAGS.has(tag)) return true;
  if (candidate.isContentEditable === true || candidate.contentEditable === 'true' || candidate.contentEditable === '') return true;
  // 在真實 DOM 中焦點可能落在 contentEditable 容器或開啟的 modal dialog 內，需往祖先鏈確認以免穿透對話框觸發背景節拍器。
  if (typeof candidate.closest === 'function' && candidate.closest('[contenteditable="true"], [contenteditable=""], dialog')) return true;
  return false;
}

/**
 * 將 keydown 事件映射為純節拍器操作；焦點在輸入元件、中文輸入法組字中、含系統修飾鍵或長按重複時回傳 null。
 * @param {ShortcutKeyEvent | null | undefined} event
 * @returns {MetronomeShortcutAction | null}
 */
export function resolveMetronomeShortcut(event) {
  // 中文等 IME 組字期間（isComposing 或傳統 keyCode 229）空白鍵與上下鍵屬於選字操作，不可攔截為節拍器指令。
  if (!event || event.isComposing || event.keyCode === 229 || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (isIgnoredShortcutTarget(event.target)) return null;

  const targetTag = event.target && typeof event.target === 'object' && 'tagName' in event.target && typeof event.target.tagName === 'string'
    ? event.target.tagName.toUpperCase()
    : '';

  if (event.code === 'Space' || event.key === ' ') {
    // 焦點已在按鈕上時交給原生點擊行為處理，避免空白鍵觸發兩次 toggle。
    if (targetTag === 'BUTTON') return null;
    return { type: 'toggle' };
  }

  if (typeof event.key === 'string' && event.key.toLowerCase() === 't') {
    return { type: 'tap' };
  }

  if (event.key === 'ArrowUp') {
    return { type: 'adjustBpm', delta: event.shiftKey ? 5 : 1 };
  }

  if (event.key === 'ArrowDown') {
    return { type: 'adjustBpm', delta: event.shiftKey ? -5 : -1 };
  }

  return null;
}
