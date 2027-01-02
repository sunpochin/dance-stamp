/* 檔案用途：零成本本機離線語音報速與喊拍提示（僅使用瀏覽器原生 Web Speech API）。所在層：Web 練習邏輯與薄瀏覽器轉接。主要關聯：main.js、index.html、scripts/web-assets.ts。 */

/** @typedef {{ lang?: string, name?: string, localService?: boolean, default?: boolean }} VoiceLike */
/** @typedef {{ lang: string, voice: VoiceLike | null, rate: number, pitch: number, volume: number }} UtteranceLike */
/** @typedef {{ speak: (utterance: UtteranceLike) => void, cancel: () => void, getVoices?: () => VoiceLike[], addEventListener?: (type: string, listener: () => void) => void, removeEventListener?: (type: string, listener: () => void) => void }} SpeechSynthesisLike */
/** @typedef {{ speak: (utterance: SpeechSynthesisUtterance) => void, cancel: () => void, getVoices?: () => SpeechSynthesisVoice[], addEventListener?: (type: string, listener: () => void) => void, removeEventListener?: (type: string, listener: () => void) => void }} NativeSpeechSynthesisLike */
/** @typedef {{ speechSynthesis?: SpeechSynthesisLike | NativeSpeechSynthesisLike, SpeechSynthesisUtterance?: (new (text: string) => UtteranceLike) | (new (text: string) => SpeechSynthesisUtterance), document?: { hidden?: boolean }, setTimeout?: (callback: () => void, ms: number) => unknown, clearTimeout?: (handle: number) => void }} VoiceCueWindowLike */
/** @typedef {(Window & typeof globalThis) | VoiceCueWindowLike} VoiceCueHost */
/** @typedef {'rate' | 'loop' | 'count-in' | 'export' | 'status'} VoiceCueCategory */
/** @typedef {'start' | 'repeat' | 'end'} LoopCueEvent */
/** @typedef {'ready' | 'failed' | 'cancelled' | 'contact-sheet-ready'} ExportCueOutcome */
/** @typedef {{ category?: VoiceCueCategory, key?: string, priority?: 'normal' | 'high', force?: boolean, bypassThrottle?: boolean }} AnnounceOptions */
/** @typedef {{ spoken: boolean, reason: string, text?: string, deferred?: boolean, voiceLang?: string }} AnnounceResult */
/** @typedef {{ supported: boolean, unsupportedReason: string, enabled: boolean, muted: boolean, hasLocalVoice: boolean, lastSpokenText: string, preferredVoiceLang: string | null }} VoiceCueState */

export const DEFAULT_VOICE_CUE_THROTTLE_MS = 350;
export const MAX_VOICE_CUE_TEXT_LENGTH = 60;
export const VOICE_CUE_UNSUPPORTED_REASON = '此瀏覽器不支援本機離線語音合成（Web Speech API），已自動停用；練習、錄影與匯出功能不受影響。';

/**
 * 檢查執行環境是否具備可用的原生 Web Speech API 語音合成介面。
 * 刻意在存取屬性時加上例外防護，避免受限瀏覽器環境拋出安全性例外。
 * @param {VoiceCueHost | null | undefined} win
 * @returns {boolean}
 */
export function isVoiceCueSupported(win) {
  if (!win || typeof win !== 'object') return false;
  try {
    const synth = win.speechSynthesis;
    const Utterance = win.SpeechSynthesisUtterance;
    return Boolean(
      synth &&
      typeof synth === 'object' &&
      typeof synth.speak === 'function' &&
      typeof synth.cancel === 'function' &&
      typeof Utterance === 'function',
    );
  } catch {
    return false;
  }
}

/**
 * @param {VoiceCueHost | null | undefined} win
 * @returns {string}
 */
export function getVoiceCueUnsupportedReason(win) {
  return isVoiceCueSupported(win) ? '' : VOICE_CUE_UNSUPPORTED_REASON;
}

/** @param {unknown} lang */
function normalizeLangTag(lang) {
  return typeof lang === 'string' ? lang.trim().toLowerCase().replace(/_/g, '-') : '';
}

/**
 * 僅選擇經瀏覽器標記為本機離線服務（localService === true）的中文語音：
 * 優先順序為 zh-TW > zh-TW-* > zh-Hant > zh；
 * 刻意排除遠端語音（localService !== true），若無本機中文語音則回傳 null 並停播，
 * 避免靜默退回遠端語音服務而違反本機離線隱私承諾。
 * @param {ArrayLike<VoiceLike> | null | undefined} voices
 * @returns {VoiceLike | null}
 */
export function pickPreferredVoice(voices) {
  if (!voices || typeof voices.length !== 'number') return null;
  /** @type {VoiceLike | null} */
  let best = null;
  let bestScore = -1;
  for (let i = 0; i < voices.length; i++) {
    const voice = voices[i];
    if (!voice || typeof voice !== 'object') continue;
    // 嚴格只採用 localService === true 的本機離線語音，不把短句文字送到遠端合成服務。
    if (voice.localService !== true) continue;
    const tag = normalizeLangTag(voice.lang);
    if (!tag) continue;
    let tier = 0;
    if (tag === 'zh-tw') tier = 40;
    else if (tag.startsWith('zh-tw-')) tier = 35;
    else if (tag === 'zh-hant' || tag.startsWith('zh-hant-')) tier = 30;
    else if (tag === 'zh' || tag.startsWith('zh-')) tier = 20;
    if (tier === 0) continue;
    const score = tier + (voice.default === true ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }
  return best;
}

/** @param {unknown} rate @returns {number | null} */
export function normalizeVoiceRate(rate) {
  const value = typeof rate === 'number' ? rate : Number(rate);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100) / 100;
}

/** @param {unknown} rate @returns {string} */
export function formatRateCueText(rate) {
  const normalized = normalizeVoiceRate(rate);
  if (normalized === null) return '';
  return normalized === 1 ? '原速 1 倍' : `${normalized} 倍`;
}

/** @param {LoopCueEvent} event @param {unknown} [round] @returns {string} */
export function formatLoopCueText(event, round) {
  const hasRound = typeof round === 'number' && Number.isSafeInteger(round) && round >= 1;
  if (event === 'start') return hasRound ? `第 ${round} 輪，開始` : '開始循環';
  if (event === 'repeat') return hasRound ? `第 ${round} 輪，重播` : '循環重播';
  if (event === 'end') return '循環結束';
  return '';
}

/** @param {unknown} beat @returns {string} */
export function formatCountInCueText(beat) {
  const value = typeof beat === 'number' ? beat : Number(beat);
  if (!Number.isSafeInteger(value) || value < 1 || value > 99) return '';
  return String(value);
}

/** @param {ExportCueOutcome} outcome @returns {string} */
export function formatExportCueText(outcome) {
  if (outcome === 'ready') return '匯出完成';
  if (outcome === 'failed') return '匯出失敗';
  if (outcome === 'cancelled') return '已取消匯出';
  if (outcome === 'contact-sheet-ready') return '小抄卡已完成';
  return '';
}

/** @param {unknown} text */
function sanitizeCueText(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_VOICE_CUE_TEXT_LENGTH);
}

/**
 * 讀取目前瀏覽器提供的語音清單，每次播報前重讀以相容 Chrome 延遲載入 voices 的行為。
 * @param {SpeechSynthesisLike | NativeSpeechSynthesisLike | undefined} synth
 * @returns {VoiceLike[]}
 */
function readVoicesSafely(synth) {
  if (!synth || typeof synth.getVoices !== 'function') return [];
  try {
    const list = synth.getVoices();
    if (Array.isArray(list)) return list;
    if (list && typeof list === 'object' && 'length' in list) return Array.from(/** @type {ArrayLike<VoiceLike>} */ (list));
    return [];
  } catch {
    return [];
  }
}

/**
 * 建立本機離線語音報速與喊拍控制器（預設關閉 opt-in，絕不發起任何外部網路或雲端語音請求）。
 * @param {{
 *   windowLike?: VoiceCueHost | null,
 *   enabled?: boolean,
 *   throttleMs?: number,
 *   now?: () => number,
 *   onStateChange?: (state: VoiceCueState) => void,
 * }} [options]
 */
export function createVoiceCueController(options = {}) {
  const rawWindow = options.windowLike !== undefined ? options.windowLike : (typeof window !== 'undefined' ? window : undefined);
  const supported = isVoiceCueSupported(rawWindow);
  const unsupportedReason = supported ? '' : VOICE_CUE_UNSUPPORTED_REASON;
  const rawThrottle = typeof options.throttleMs === 'number' && Number.isFinite(options.throttleMs) ? options.throttleMs : DEFAULT_VOICE_CUE_THROTTLE_MS;
  const throttleMs = Math.max(0, rawThrottle);
  const now = typeof options.now === 'function'
    ? options.now
    : () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;

  /** @param {() => void} callback @param {number} ms @returns {unknown} */
  const scheduleTimeout = (callback, ms) => {
    if (rawWindow && typeof rawWindow.setTimeout === 'function') return rawWindow.setTimeout(callback, ms);
    return globalThis.setTimeout(callback, ms);
  };
  /** @param {unknown} handle */
  const cancelTimeout = handle => {
    if (rawWindow && typeof rawWindow.clearTimeout === 'function') {
      if (typeof handle === 'number') rawWindow.clearTimeout(handle);
      else if (handle && typeof handle === 'object') rawWindow.clearTimeout(/** @type {number} */ (/** @type {unknown} */ (handle)));
      return;
    }
    if (typeof handle === 'number') globalThis.clearTimeout(handle);
    else if (handle && typeof handle === 'object') globalThis.clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (/** @type {unknown} */ (handle)));
  };

  let enabled = supported && Boolean(options.enabled);
  let muted = false;
  let lastSpokenText = '';
  let lastSpokenKey = '';
  let lastSpokenAt = -Infinity;
  let hasSpoken = false;
  let disposed = false;
  let generation = 0;
  /** @type {unknown} */
  let pendingTimer = null;
  /** @type {{ text: string, key: string, generation: number } | null} */
  let pendingPayload = null;

  function synthOrNull() {
    if (!supported || !rawWindow) return null;
    try {
      return rawWindow.speechSynthesis ?? null;
    } catch {
      return null;
    }
  }

  /** @returns {VoiceCueState} */
  function getState() {
    const preferred = supported ? pickPreferredVoice(readVoicesSafely(synthOrNull() ?? undefined)) : null;
    return {
      supported,
      unsupportedReason,
      enabled,
      muted,
      hasLocalVoice: Boolean(preferred),
      lastSpokenText,
      preferredVoiceLang: preferred && typeof preferred.lang === 'string' ? preferred.lang : null,
    };
  }

  function emitState() {
    if (onStateChange) onStateChange(getState());
  }

  function clearPending() {
    if (pendingTimer !== null) {
      cancelTimeout(pendingTimer);
      pendingTimer = null;
    }
    pendingPayload = null;
  }

  function cancelSpeech() {
    const hadPending = pendingTimer !== null || pendingPayload !== null;
    generation++;
    clearPending();
    if (!supported) return;
    // 未曾啟用、未排隊且未播報時不碰系統語音佇列，避免誤打斷讀屏或其他功能的朗讀。
    if (!enabled && !hasSpoken && !hadPending) return;
    hasSpoken = false;
    const synth = synthOrNull();
    if (!synth) return;
    try {
      synth.cancel();
    } catch {
      /* 瀏覽器卸載或背景限流時忽略取消例外，確保不影響影片播放與頁面釋放。 */
    }
  }

  /** @param {string} cleanText @param {string} key @returns {AnnounceResult} */
  function speakNow(cleanText, key) {
    const synth = synthOrNull();
    if (!synth) return { spoken: false, reason: 'unsupported' };
    // 嚴格只允許經瀏覽器驗證的本機離線中文語音（localService === true），缺包時停播不退回遠端預設。
    const voice = pickPreferredVoice(readVoicesSafely(synth));
    if (!voice) return { spoken: false, reason: 'no-local-voice', text: cleanText };
    try {
      // 播報前先取消舊語音，避免連續變速或重播時堆積過時佇列。
      synth.cancel();
    } catch {
      /* 某些引擎在空佇列呼叫 cancel() 可能拋錯，不阻斷當次播報。 */
    }
    try {
      const Utterance = rawWindow?.SpeechSynthesisUtterance;
      if (typeof Utterance !== 'function') return { spoken: false, reason: 'unsupported' };
      const utterance = new Utterance(cleanText);
      const voiceLang = typeof voice.lang === 'string' && voice.lang.trim() ? voice.lang.trim() : 'zh-TW';
      utterance.lang = voiceLang;
      utterance.voice = /** @type {SpeechSynthesisVoice} */ (voice);
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.volume = 1;
      // 同時相容原生 SpeechSynthesis 與單元測試注入的精簡介面。
      /** @type {(u: UtteranceLike) => void} */ (synth.speak).call(synth, utterance);
      // 僅在 speak() 成功返回後更新狀態，避免拋錯時污染 lastSpokenText 或誤觸節流去重。
      lastSpokenText = cleanText;
      lastSpokenKey = key;
      lastSpokenAt = now();
      hasSpoken = true;
      return { spoken: true, reason: 'spoken', text: cleanText, voiceLang };
    } catch {
      return { spoken: false, reason: 'error', text: cleanText };
    }
  }

  /**
   * 依目前狀態、靜音、背景可見度與節流規則播報短句；預設關閉，未啟用前絕不呼叫 speak()。
   * @param {unknown} rawText
   * @param {AnnounceOptions} [announceOptions]
   * @returns {AnnounceResult}
   */
  function announce(rawText, announceOptions = {}) {
    if (disposed) return { spoken: false, reason: 'disposed' };
    if (!supported) return { spoken: false, reason: 'unsupported' };
    if (!enabled) return { spoken: false, reason: 'disabled' };
    if (muted) return { spoken: false, reason: 'muted' };
    if (rawWindow?.document?.hidden === true) {
      cancelSpeech();
      return { spoken: false, reason: 'hidden' };
    }
    const cleanText = sanitizeCueText(rawText);
    if (!cleanText) return { spoken: false, reason: 'empty' };

    const key = typeof announceOptions.key === 'string' && announceOptions.key ? announceOptions.key : cleanText;
    const force = announceOptions.force === true;
    const bypassThrottle = announceOptions.bypassThrottle === true || announceOptions.priority === 'high';
    const currentNow = now();
    const elapsed = currentNow - lastSpokenAt;

    if (!force && key === lastSpokenKey && elapsed < throttleMs) {
      // 若剛從目標值快速切過中間值又切回，清掉過時的尾隨計時器即可。
      clearPending();
      return { spoken: false, reason: 'deduped', text: cleanText };
    }

    if (!bypassThrottle && hasSpoken && elapsed < throttleMs) {
      clearPending();
      const targetGeneration = generation;
      pendingPayload = { text: cleanText, key, generation: targetGeneration };
      const delay = Math.max(0, throttleMs - elapsed);
      pendingTimer = scheduleTimeout(() => {
        pendingTimer = null;
        const payload = pendingPayload;
        pendingPayload = null;
        // 必須核對世代與可見度，避免計時器在暫停、靜音、關閉或切背景後仍發出過期語音。
        if (!payload || payload.generation !== generation || disposed || !enabled || muted || rawWindow?.document?.hidden === true) return;
        speakNow(payload.text, payload.key);
      }, delay);
      return { spoken: false, deferred: true, reason: 'throttled', text: cleanText };
    }

    clearPending();
    return speakNow(cleanText, key);
  }

  /** @param {boolean} next @returns {boolean} */
  function setEnabled(next) {
    if (disposed || !supported) {
      enabled = false;
      emitState();
      return false;
    }
    const desired = Boolean(next);
    if (desired === enabled) return enabled;
    if (!desired) {
      // 先取消佇列再關閉旗標，確保 cancelSpeech() 仍會通知瀏覽器清除先前語音。
      cancelSpeech();
      enabled = false;
    } else {
      enabled = true;
    }
    emitState();
    return enabled;
  }

  /** @param {boolean} next */
  function setMuted(next) {
    if (disposed) return;
    const desired = Boolean(next);
    if (desired === muted) return;
    muted = desired;
    if (muted) cancelSpeech();
    emitState();
  }

  const onVoicesChanged = () => {
    if (!disposed) emitState();
  };
  const initialSynth = synthOrNull();
  if (initialSynth && typeof initialSynth.addEventListener === 'function') {
    try {
      initialSynth.addEventListener('voiceschanged', onVoicesChanged);
    } catch {
      /* 忽略不支援 voiceschanged 監聽的環境，播報時仍會即時重讀 getVoices()。 */
    }
  }

  function dispose() {
    if (disposed) return;
    cancelSpeech();
    disposed = true;
    enabled = false;
    const synth = synthOrNull();
    if (synth && typeof synth.removeEventListener === 'function') {
      try {
        synth.removeEventListener('voiceschanged', onVoicesChanged);
      } catch {
        /* 離頁清理失敗不拋出例外。 */
      }
    }
  }

  return {
    isSupported: () => supported,
    getUnsupportedReason: () => unsupportedReason,
    isEnabled: () => enabled,
    setEnabled,
    setMuted,
    cancel: cancelSpeech,
    announce,
    /** @param {unknown} rate */
    announceRate: rate => {
      const normalized = normalizeVoiceRate(rate);
      if (normalized === null) return { spoken: false, reason: 'empty' };
      return announce(formatRateCueText(normalized), { category: 'rate', key: `rate:${normalized}` });
    },
    /** @param {LoopCueEvent} event @param {unknown} [round] */
    announceLoop: (event, round) => {
      const text = formatLoopCueText(event, round);
      const roundKey = typeof round === 'number' && Number.isSafeInteger(round) && round >= 1 ? String(round) : '';
      return announce(text, {
        category: 'loop',
        key: `loop:${event}:${roundKey}`,
        priority: event === 'end' ? 'high' : 'normal',
      });
    },
    /** @param {unknown} beat */
    announceCountIn: beat => {
      const text = formatCountInCueText(beat);
      return announce(text, {
        category: 'count-in',
        key: `count-in:${text}`,
        priority: 'high',
      });
    },
    /** @param {ExportCueOutcome} outcome */
    announceExport: outcome => {
      const text = formatExportCueText(outcome);
      return announce(text, {
        category: 'export',
        key: `export:${outcome}`,
        priority: 'high',
      });
    },
    getState,
    dispose,
  };
}
