/* 檔案用途：盲練遮罩記憶抽考的純狀態機，不碰 DOM、牆鐘或評分。所在層：Web 練習邏輯。主要關聯：main.js、beats.js、TECHNICAL.md。 */
import { beatPosition } from './beats.js';

/** @typedef {'off' | 'alternate' | 'half-eight' | 'audio-only'} RecallMode */
/** @typedef {{ mode: RecallMode, loopIndex: number, peeking: boolean }} RecallState */
/** @typedef {'off' | 'suspended' | 'paused' | 'peek' | 'demo-loop' | 'recall-loop' | 'missing-beat-grid' | 'before-first-beat' | 'cue-beats' | 'recall-beats' | 'audio-only'} RecallReason */

export const RECALL_MODES = /** @type {const} */ (['off', 'alternate', 'half-eight', 'audio-only']);

export const RECALL_MODE_LABELS = /** @type {const} */ ({
  off: '關閉',
  alternate: '輪替抽考',
  'half-eight': '後半八拍遮罩',
  'audio-only': '全遮純聽音樂',
});

/** @param {unknown} mode @returns {RecallMode} */
export function normalizeRecallMode(mode) {
  return RECALL_MODES.find(item => item === mode) || 'off';
}

/** @param {unknown} [mode] @returns {RecallState} */
export function createRecallState(mode = 'off') {
  return { mode: normalizeRecallMode(mode), loopIndex: 0, peeking: false };
}

/** @param {RecallState} state */
function safeLoopIndex(state) {
  return Number.isSafeInteger(state?.loopIndex) && state.loopIndex >= 0 ? state.loopIndex : 0;
}

/** @param {RecallState} _state @param {unknown} mode @returns {RecallState} */
export function setRecallMode(_state, mode) {
  // 切換模式時重設輪次與暫時揭曉，避免上一模式的盲練狀態誤套到新模式。
  return createRecallState(mode);
}

/** @param {RecallState} state @returns {RecallState} */
export function resetRecallLoop(state) {
  return { mode: normalizeRecallMode(state?.mode), loopIndex: 0, peeking: false };
}

/** @param {RecallState} state @returns {RecallState} */
export function advanceRecallLoop(state) {
  const mode = normalizeRecallMode(state?.mode);
  // 進到下一輪時收起上一輪的暫時揭曉，讓輪替與全遮模式重新按規則運作。
  return { mode, loopIndex: safeLoopIndex(state) + 1, peeking: false };
}

/** @param {RecallState} state @param {boolean} peeking @returns {RecallState} */
export function setRecallPeek(state, peeking) {
  const mode = normalizeRecallMode(state?.mode);
  return { mode, loopIndex: safeLoopIndex(state), peeking: mode !== 'off' && Boolean(peeking) };
}

/** @param {RecallState} state @returns {RecallState} */
export function toggleRecallPeek(state) {
  return setRecallPeek(state, !state?.peeking);
}

/**
 * 依原片時間、拍點與循環輪次決定是否遮蔽示範畫面；只回饋狀態，不計算任何分數或對錯。
 * @param {RecallState} state
 * @param {{
 *   sourceMs?: number,
 *   beatGrid?: import('./types').BeatGrid,
 *   paused?: boolean,
 *   looping?: boolean,
 *   suspended?: boolean,
 * }} [context]
 */
export function evaluateRecallMask(state, context = {}) {
  const mode = normalizeRecallMode(state?.mode);
  const loopIndex = safeLoopIndex(state);
  const round = loopIndex + 1;
  const sourceMs = typeof context.sourceMs === 'number' && Number.isFinite(context.sourceMs) ? context.sourceMs : NaN;
  // 與 beats.js 共用原片時間計拍，避免 0.5×／0.75×／1× 變速時依牆鐘漂移。
  const beat = beatPosition(context.beatGrid, sourceMs);
  const beatText = beat ? `第 ${beat.eight} 組八拍 · 第 ${beat.beat} 拍` : context.beatGrid ? '第一拍之前' : '';
  const bigCue = beat ? String(beat.beat) : mode === 'alternate' ? `第 ${round} 輪` : '聽音樂';

  /** @param {boolean} masked @param {RecallReason} reason @param {string} label @param {boolean} canPeek */
  const result = (masked, reason, label, canPeek) => ({ mode, masked, reason, round, beat, beatText, bigCue, label, canPeek });

  if (mode === 'off') return result(false, 'off', '盲練遮罩已關閉。', false);
  // 錄影（beginTake）、匯出 VS 與比較播放期間強制隔離遮罩，避免干擾操作或誤以為成片會被遮蔽。
  if (context.suspended) return result(false, 'suspended', '錄影／匯出或比較中，已暫停盲練遮罩。', false);
  // 暫停立即揭曉，讓舞者能直接核對當下姿勢，不需先關閉盲練模式。
  if (context.paused) return result(false, 'paused', `已暫停，顯示示範畫面供核對姿勢（${RECALL_MODE_LABELS[mode]}）。`, false);

  if (mode === 'audio-only') {
    if (state?.peeking) return result(false, 'peek', '暫時揭開畫面供核對姿勢（再按空白鍵或點擊可遮回）。', true);
    return result(true, 'audio-only', '盲練中 · 全遮純聽音樂（點擊畫面或按空白鍵揭曉）。', true);
  }

  if (mode === 'alternate') {
    if (loopIndex % 2 === 0) {
      const hint = context.looping ? '下一輪自動遮住畫面' : '開始 A–B 循環後將自動輪替';
      return result(false, 'demo-loop', `第 ${round} 輪 · 看示範（${hint}）。`, false);
    }
    if (state?.peeking) return result(false, 'peek', `第 ${round} 輪 · 暫時揭開畫面供核對姿勢。`, true);
    return result(true, 'recall-loop', `第 ${round} 輪 · 盲練抽考（保留原音訊，點擊或按空白鍵揭曉）。`, true);
  }

  // 後半八拍遮罩需依賴手動拍點；缺拍點或尚未進入第一拍時回退顯示原畫面，不亂猜節拍。
  if (!context.beatGrid) {
    return result(false, 'missing-beat-grid', '尚未設定拍點，暫時顯示示範畫面；請先設定 BPM 與第一拍，或改用輪替／全遮模式。', false);
  }
  if (!beat) return result(false, 'before-first-beat', '第一拍之前，先顯示示範畫面。', false);
  if (beat.beat <= 4) return result(false, 'cue-beats', `第 ${beat.eight} 組八拍 · 前 4 拍看起手示範。`, false);
  if (state?.peeking) return result(false, 'peek', `第 ${beat.eight} 組八拍 · 暫時揭開畫面供核對姿勢。`, true);
  return result(true, 'recall-beats', `第 ${beat.eight} 組八拍 · 後 4 拍盲練（聽音樂自己收尾）。`, true);
}
