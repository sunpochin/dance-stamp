/* 檔案用途：節拍器純排程視窗、防卡頓判斷、視覺拍點佇列、點拍取樣與分析世代狀態機。所在層：純拍點邏輯。主要關聯：metronome.js、tempo.js、metronomeEngine.test.ts。 */

/** @typedef {{ at: number, beat: number, accent: boolean }} ScheduledBeat */
/** @typedef {{ at: number, beat: number }} VisualBeat */
/** @typedef {{ generation: number, seek: boolean, rate: boolean }} OwnSourceChanges */
/** @typedef {'idle' | 'starting' | 'playing'} MetronomePlayState */
/** @typedef {'idle' | 'starting' | 'analyzing'} MetronomeAnalysisState */

/**
 * 正規化 BPM 數值；超出 20–300 或非有限值一律拒絕。
 * @param {number} value
 * @returns {number | null}
 */
export function normalizeBpm(value) {
  if (!Number.isFinite(value) || value < 20 || value > 300) return null;
  return Math.round(value * 10) / 10;
}

/**
 * 規劃當前音訊時鐘視窗內需要預排的拍點，若落後超過上限則宣告卡頓中斷。
 * @param {{
 *   nowSec: number,
 *   nextBeatSec: number,
 *   beat: number,
 *   bpm: number,
 *   beatsPerBar: number,
 *   lookaheadSec?: number,
 *   maxLagSec?: number,
 * }} params
 * @returns {{ stalled: boolean, events: ScheduledBeat[], nextBeatSec: number, beat: number }}
 */
export function planMetronomeWindow({
  nowSec,
  nextBeatSec,
  beat,
  bpm,
  beatsPerBar,
  lookaheadSec = 0.1,
  maxLagSec = 0.15,
}) {
  // 主執行緒卡住或分頁進入背景時絕不補打一串過期拍點，交給呼叫端安全停止。
  if (
    !Number.isFinite(nowSec) ||
    !Number.isFinite(nextBeatSec) ||
    !Number.isFinite(bpm) ||
    bpm <= 0 ||
    !Number.isInteger(beatsPerBar) ||
    beatsPerBar < 1 ||
    !Number.isFinite(lookaheadSec) ||
    lookaheadSec < 0 ||
    !Number.isFinite(maxLagSec) ||
    maxLagSec < 0 ||
    nowSec - nextBeatSec > maxLagSec
  ) {
    return { stalled: true, events: [], nextBeatSec, beat };
  }

  /** @type {ScheduledBeat[]} */
  const events = [];
  let cursorTime = nextBeatSec;
  let cursorBeat = beat;
  const intervalSec = 60 / bpm;
  const horizonSec = nowSec + lookaheadSec;

  while (cursorTime < horizonSec) {
    events.push({ at: cursorTime, beat: cursorBeat + 1, accent: cursorBeat === 0 });
    cursorTime += intervalSec;
    cursorBeat = (cursorBeat + 1) % beatsPerBar;
  }

  return { stalled: false, events, nextBeatSec: cursorTime, beat: cursorBeat };
}

/**
 * 不可變地取出佇列前方已到期的視覺拍點，保留尚未到期的項目。
 * @param {readonly VisualBeat[]} queue
 * @param {number} nowSec
 * @returns {{ due: VisualBeat[], pending: VisualBeat[], current: VisualBeat | null }}
 */
export function drainDueVisualBeats(queue, nowSec) {
  let splitIndex = 0;
  while (splitIndex < queue.length && queue[splitIndex].at <= nowSec) splitIndex++;
  const due = queue.slice(0, splitIndex);
  const pending = queue.slice(splitIndex);
  return {
    due,
    pending,
    current: due.length ? due[due.length - 1] : null,
  };
}

/**
 * 不可變地追加一次點拍時間戳；超過間隔上限時自動重開新的一組取樣。
 * @param {readonly number[]} samples
 * @param {number} nowMs
 * @param {number} [maxGapMs]
 * @param {number} [maxSamples]
 * @returns {number[]}
 */
export function updateTapSamples(samples, nowMs, maxGapMs = 3000, maxSamples = 9) {
  const last = samples.length ? samples[samples.length - 1] : 0;
  const base = nowMs - last > maxGapMs ? [] : samples;
  return [...base, nowMs].slice(-maxSamples);
}

/**
 * 建立節拍器播放與分析世代狀態機，集中保護單次消費的內部媒體事件與過期結果。
 */
export function createMetronomeLifecycle() {
  /** @type {MetronomePlayState} */
  let playState = 'idle';
  let playGeneration = 0;
  /** @type {MetronomeAnalysisState} */
  let analysisState = 'idle';
  let analysisGeneration = 0;
  /** @type {OwnSourceChanges | null} */
  let ownSourceChanges = null;

  return {
    /**
     * 讀取目前不可變快照；回傳副本避免外部誤改內部旗標。
     */
    snapshot() {
      return Object.freeze({
        playState,
        starting: playState === 'starting',
        playing: playState === 'playing',
        playGeneration,
        analysisState,
        analysisStarting: analysisState === 'starting',
        analyzing: analysisState === 'analyzing',
        analysisGeneration,
        ownSourceChanges: ownSourceChanges ? { ...ownSourceChanges } : null,
      });
    },

    /** @returns {number | null} */
    beginPlay() {
      if (playState !== 'idle') return null;
      playState = 'starting';
      return ++playGeneration;
    },

    /**
     * @param {number} token
     * @returns {boolean}
     */
    activatePlay(token) {
      if (token !== playGeneration || playState !== 'starting') return false;
      playState = 'playing';
      return true;
    },

    /** @returns {number} */
    stopPlay() {
      playState = 'idle';
      return ++playGeneration;
    },

    /** @returns {number | null} */
    beginAnalysis() {
      if (analysisState !== 'idle') return null;
      analysisState = 'starting';
      ownSourceChanges = null;
      return ++analysisGeneration;
    },

    /** @returns {{ wasStarting: boolean, wasAnalyzing: boolean, generation: number }} */
    cancelAnalysis() {
      const wasStarting = analysisState === 'starting';
      const wasAnalyzing = analysisState === 'analyzing';
      analysisState = 'idle';
      ownSourceChanges = null;
      return { wasStarting, wasAnalyzing, generation: ++analysisGeneration };
    },

    /**
     * 登記本次分析啟動自己觸發的 seek／ratechange，僅允許對應世代單次消費。
     * @param {number} token
     * @param {{ seek: boolean, rate: boolean }} changes
     * @returns {boolean}
     */
    armOwnSourceChanges(token, changes) {
      if (token !== analysisGeneration || analysisState !== 'starting') return false;
      ownSourceChanges = {
        generation: token,
        seek: Boolean(changes.seek),
        rate: Boolean(changes.rate),
      };
      return true;
    },

    /**
     * 消耗單次預期中的內部原生事件；非預期或已消耗過則回傳 false。
     * @param {'seeking' | 'ratechange'} eventName
     * @param {number} value
     * @returns {boolean}
     */
    consumeOwnSourceChange(eventName, value) {
      if (!ownSourceChanges || ownSourceChanges.generation !== analysisGeneration) return false;
      if (eventName === 'seeking' && ownSourceChanges.seek && value === 0) {
        ownSourceChanges.seek = false;
        return true;
      }
      if (eventName === 'ratechange' && ownSourceChanges.rate && value === 1) {
        ownSourceChanges.rate = false;
        return true;
      }
      return false;
    },

    /**
     * @param {number} token
     * @returns {boolean}
     */
    activateAnalysis(token) {
      if (token !== analysisGeneration || analysisState !== 'starting') return false;
      analysisState = 'analyzing';
      return true;
    },

    /**
     * 驗證分析結果是否仍屬於當前活躍世代；過期訊息不可覆寫新結果。
     * @param {number} id
     * @returns {boolean}
     */
    acceptAnalysisResult(id) {
      if (id !== analysisGeneration || analysisState !== 'analyzing') return false;
      analysisState = 'idle';
      ownSourceChanges = null;
      return true;
    },
  };
}
