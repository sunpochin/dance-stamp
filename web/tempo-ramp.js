/* 檔案用途：管理自動爬坡加速練習的純狀態機、速度階梯與倒數計畫。所在層：Web 純邏輯模組。主要關聯：main.js、beats.js、tempoRamp.test.ts。 */

export const MIN_RAMP_RATE = 0.25;
export const MAX_RAMP_RATE = 2;
export const MIN_RAMP_STEP = 0.05;
export const MAX_RAMP_STEP = 1.5;
export const MAX_RAMP_ROUNDS = 32;
export const MIN_REST_BEATS = 1;
export const MAX_REST_BEATS = 16;
export const MAX_REST_SECONDS = 10;

const RATE_EPSILON = 1e-6;

/** @type {import('./types').TempoRampConfig} */
export const DEFAULT_TEMPO_RAMP_CONFIG = Object.freeze({
  startRate: 0.6,
  targetRate: 1,
  mode: 'step',
  step: 0.1,
  rounds: 4,
  restMode: 'seconds',
  restBeats: 4,
  restSeconds: 3,
});

/**
 * 固定捨入到指定小數倍率，避免 0.6 + 0.1 + 0.1 出現 0.7999999999999999 浮點誤差。
 * @param {number} value
 * @param {number} [scale]
 */
export function roundRate(value, scale = 1000) {
  return Math.round(value * scale) / scale;
}

/** @param {number} rate */
export function formatRate(rate) {
  const rounded = roundRate(rate);
  if (Number.isInteger(rounded)) return `${rounded.toFixed(1)}×`;
  return `${rounded}×`;
}

/**
 * 驗證並正規化爬坡練習設定；不猜測未保存的 BPM，也不靜默交換起始與目標速度。
 * @param {unknown} input
 * @param {{ bpm?: number }} [options]
 * @returns {import('./types').TempoRampConfig}
 */
export function validateTempoRampConfig(input, options = {}) {
  if (!input || typeof input !== 'object') {
    throw new Error('爬坡練習設定無效，請重新檢查輸入欄位。');
  }
  const raw = /** @type {Record<string, unknown>} */ (input);
  const startRate = Number(raw.startRate);
  const targetRate = Number(raw.targetRate);
  const mode = raw.mode;
  const step = Number(raw.step ?? DEFAULT_TEMPO_RAMP_CONFIG.step);
  const rounds = Number(raw.rounds ?? DEFAULT_TEMPO_RAMP_CONFIG.rounds);
  const restMode = raw.restMode;
  const restBeats = Number(raw.restBeats ?? DEFAULT_TEMPO_RAMP_CONFIG.restBeats);
  const restSeconds = Number(raw.restSeconds ?? DEFAULT_TEMPO_RAMP_CONFIG.restSeconds);

  if (!Number.isFinite(startRate) || startRate < MIN_RAMP_RATE || startRate > MAX_RAMP_RATE) {
    throw new Error(`起始速度須介於 ${MIN_RAMP_RATE}× 到 ${MAX_RAMP_RATE}× 之間。`);
  }
  if (!Number.isFinite(targetRate) || targetRate < MIN_RAMP_RATE || targetRate > MAX_RAMP_RATE) {
    throw new Error(`目標速度須介於 ${MIN_RAMP_RATE}× 到 ${MAX_RAMP_RATE}× 之間。`);
  }
  // 先正規化至三位小數再比較順序與最少輪數，避免未捨入端點通過檢查卻產出倒序或單輪跳躍序列。
  const normalizedStartRate = roundRate(startRate);
  const normalizedTargetRate = roundRate(targetRate);
  if (normalizedTargetRate < normalizedStartRate) {
    throw new Error('目標速度不可低於起始速度；不會自動交換兩者。');
  }
  if (mode !== 'step' && mode !== 'rounds') {
    throw new Error('請選擇有效的爬坡方式（每輪增量或指定總輪數）。');
  }
  if (mode === 'step') {
    if (!Number.isFinite(step) || step <= 0 || step > MAX_RAMP_STEP) {
      throw new Error(`每輪增量須大於 0 且不超過 ${MAX_RAMP_STEP}×。`);
    }
  } else {
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_RAMP_ROUNDS) {
      throw new Error(`總輪數須為 1–${MAX_RAMP_ROUNDS} 的整數。`);
    }
    if (normalizedTargetRate > normalizedStartRate && rounds < 2) {
      throw new Error('目標速度高於起始速度時，總輪數至少須為 2 輪。');
    }
  }

  if (restMode !== 'beats' && restMode !== 'seconds') {
    throw new Error('請選擇有效的輪間倒數緩衝方式（拍數或秒數）。');
  }
  /** @type {number | undefined} */
  let bpm;
  if (restMode === 'beats') {
    if (!Number.isInteger(restBeats) || restBeats < MIN_REST_BEATS || restBeats > MAX_REST_BEATS) {
      throw new Error(`倒數拍數須為 ${MIN_REST_BEATS}–${MAX_REST_BEATS} 的整數。`);
    }
    const rawBpm = options.bpm !== undefined ? options.bpm : raw.bpm;
    const parsedBpm = Number(rawBpm);
    if (!Number.isFinite(parsedBpm) || parsedBpm < 20 || parsedBpm > 300) {
      throw new Error('選擇拍數倒數前，請先在上方「手動 BPM 與八拍」保存有效 BPM（20–300），或改用秒數倒數。');
    }
    bpm = parsedBpm;
  } else if (!Number.isFinite(restSeconds) || restSeconds < 0 || restSeconds > MAX_REST_SECONDS) {
    throw new Error(`倒數秒數須介於 0–${MAX_REST_SECONDS} 秒之間。`);
  }

  /** @type {import('./types').TempoRampConfig} */
  const config = {
    startRate: normalizedStartRate,
    targetRate: normalizedTargetRate,
    mode,
    step: roundRate(step),
    rounds: Math.round(rounds),
    restMode,
    restBeats: Math.round(restBeats),
    restSeconds: roundRate(restSeconds),
  };
  if (bpm !== undefined) config.bpm = bpm;
  // 先試算一次速度序列，確保超長增量設定（例如 0.001×）在驗證階段就被擋下。
  buildTempoRampSchedule(config);
  return config;
}

/**
 * 產生從起始到目標的無累加漂移速度序列。
 * @param {import('./types').TempoRampConfig} config
 * @returns {number[]}
 */
export function buildTempoRampSchedule(config) {
  const start = roundRate(config.startRate);
  const target = roundRate(config.targetRate);
  if (config.mode === 'rounds') {
    if (config.rounds === 1) return [start];
    const schedule = [];
    for (let i = 0; i < config.rounds; i++) {
      if (i === 0) schedule.push(start);
      else if (i === config.rounds - 1) schedule.push(target);
      // 內插與端點統一取三位小數，確保單調不遞減且不會超出 [start, target]。
      else schedule.push(roundRate(start + ((target - start) * i) / (config.rounds - 1)));
    }
    return schedule;
  }

  if (Math.abs(target - start) <= RATE_EPSILON) return [start];
  const schedule = [];
  for (let i = 0; i < MAX_RAMP_ROUNDS; i++) {
    // 以 start + i * step 直接計算每一輪，避免重複 += step 造成浮點偏移。
    const candidate = roundRate(start + i * config.step);
    if (candidate >= target - RATE_EPSILON) {
      schedule.push(target);
      return schedule;
    }
    schedule.push(candidate);
  }
  throw new Error(`每輪增量過小，產生輪數超過上限 ${MAX_RAMP_ROUNDS} 輪；請加大增量或改用指定總輪數。`);
}

/**
 * 依下一輪練習速度計算輪間休息倒數；拍數倒數會跟著下一輪速度放慢，讓舞者提早抓到新節奏。
 * @param {import('./types').TempoRampConfig} config
 * @param {number} nextRate
 * @returns {import('./types').TempoRampRestPlan}
 */
export function computeRestPlan(config, nextRate) {
  if (config.restMode === 'beats') {
    if (typeof config.bpm !== 'number' || !Number.isFinite(config.bpm) || config.bpm < 20 || config.bpm > 300) {
      throw new Error('拍數倒數缺少有效 BPM（20–300）。');
    }
    if (!Number.isFinite(nextRate) || nextRate <= 0) {
      throw new Error('下一輪練習速度無效，無法計算拍數倒數。');
    }
    const intervalMs = 60_000 / config.bpm / nextRate;
    return {
      mode: 'beats',
      beats: config.restBeats,
      intervalMs,
      durationMs: config.restBeats * intervalMs,
    };
  }
  return {
    mode: 'seconds',
    beats: 0,
    intervalMs: 1000,
    durationMs: Math.round(config.restSeconds * 1000),
  };
}

/**
 * 建立初始 idle 狀態；回傳全新物件供不可變狀態轉移使用。
 * @param {unknown} input
 * @param {{ bpm?: number }} [options]
 * @returns {import('./types').TempoRampState}
 */
export function createTempoRampState(input, options = {}) {
  const config = validateTempoRampConfig(input, options);
  const schedule = buildTempoRampSchedule(config);
  return {
    phase: 'idle',
    config,
    schedule,
    roundIndex: 0,
    completedRounds: 0,
    currentRate: schedule[0],
    nextRoundIndex: null,
    nextRate: null,
    restDurationMs: 0,
    restRemainingMs: 0,
    restBeatTotal: 0,
    restBeatIntervalMs: 0,
    restBeatRemaining: 0,
    pausedFrom: null,
  };
}

/** @param {number} remainingMs @param {number} intervalMs @param {number} totalBeats */
function remainingBeats(remainingMs, intervalMs, totalBeats) {
  if (totalBeats <= 0 || intervalMs <= 0 || remainingMs <= 0) return 0;
  return Math.min(totalBeats, Math.max(1, Math.ceil(remainingMs / intervalMs - RATE_EPSILON)));
}

/**
 * 計算拍數倒數（含暫停後於拍間續數）對齊原拍格的提示音數量與首音延遲，確保最後一拍到開跳仍是完整一拍。
 * @param {number} remainingMs
 * @param {number} intervalMs
 * @param {number} totalBeats
 */
export function planRestBeatCues(remainingMs, intervalMs, totalBeats) {
  if (totalBeats <= 0 || intervalMs <= 0 || remainingMs <= 0) {
    return { beats: 0, firstCueDelayMs: 0 };
  }
  const beats = Math.min(totalBeats, Math.floor(remainingMs / intervalMs + RATE_EPSILON));
  if (beats <= 0) return { beats: 0, firstCueDelayMs: 0 };
  const firstCueDelayMs = Math.max(0, remainingMs - beats * intervalMs);
  return { beats, firstCueDelayMs };
}

/**
 * 在逾時與中止訊號保護下嘗試解鎖音訊，避免 browser 掛起 audio.resume() 卡死休息倒數。
 * 若逾時或中止後才完成解鎖，會呼叫 onLateUnlock 交由呼叫端視閒置狀態釋放音訊環境。
 * @param {() => Promise<unknown>} prepare
 * @param {{ signal: AbortSignal, timeoutMs?: number, onLateUnlock?: () => void }} options
 * @returns {Promise<'ready' | 'fallback'>}
 */
export async function unlockAudioForRest(prepare, { signal, timeoutMs = 300, onLateUnlock }) {
  signal.throwIfAborted();
  let settled = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {() => void} */
  let onAbort = () => {};
  /** @type {Promise<unknown>} */
  let rawPrepare;
  try {
    // 同步觸發 prepare() 以保留任何剩餘的使用者互動授權視窗。
    rawPrepare = Promise.resolve(prepare());
  } catch {
    return 'fallback';
  }
  /** @type {Promise<'ready' | 'fallback'>} */
  const preparePromise = rawPrepare.then(
    () => {
      if (settled || signal.aborted) {
        onLateUnlock?.();
        return 'fallback';
      }
      return 'ready';
    },
    () => 'fallback',
  );
  const guardPromise = new Promise((resolve, reject) => {
    onAbort = () => {
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      reject(signal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    timer = setTimeout(() => {
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve('fallback');
    }, timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return /** @type {'ready' | 'fallback'} */ (await Promise.race([preparePromise, guardPromise]));
  } finally {
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * 爬坡練習純狀態轉移；所有非法或過期事件都保持原狀態不變，防止雙重觸發跳輪。
 * @param {import('./types').TempoRampState} state
 * @param {import('./types').TempoRampEvent} event
 * @returns {import('./types').TempoRampState}
 */
export function transitionTempoRamp(state, event) {
  switch (event.type) {
    case 'START':
      return {
        ...state,
        phase: 'playing',
        roundIndex: 0,
        completedRounds: 0,
        currentRate: state.schedule[0],
        nextRoundIndex: null,
        nextRate: null,
        restDurationMs: 0,
        restRemainingMs: 0,
        restBeatTotal: 0,
        restBeatIntervalMs: 0,
        restBeatRemaining: 0,
        pausedFrom: null,
      };

    case 'ROUND_ENDED': {
      // 只有正在播放當輪時才接受完成通知，擋下 tick 與 ended 同時抵達造成的連跳兩輪。
      if (state.phase !== 'playing') return state;
      const completedRounds = state.roundIndex + 1;
      if (completedRounds >= state.schedule.length) {
        return {
          ...state,
          phase: 'completed',
          completedRounds: state.schedule.length,
          currentRate: state.schedule[state.schedule.length - 1],
          nextRoundIndex: null,
          nextRate: null,
          restDurationMs: 0,
          restRemainingMs: 0,
          restBeatTotal: 0,
          restBeatIntervalMs: 0,
          restBeatRemaining: 0,
          pausedFrom: null,
        };
      }
      const nextRoundIndex = completedRounds;
      const nextRate = state.schedule[nextRoundIndex];
      const rest = computeRestPlan(state.config, nextRate);
      if (rest.durationMs <= 0) {
        return {
          ...state,
          phase: 'playing',
          roundIndex: nextRoundIndex,
          completedRounds,
          currentRate: nextRate,
          nextRoundIndex: null,
          nextRate: null,
          restDurationMs: 0,
          restRemainingMs: 0,
          restBeatTotal: 0,
          restBeatIntervalMs: 0,
          restBeatRemaining: 0,
          pausedFrom: null,
        };
      }
      return {
        ...state,
        phase: 'resting',
        completedRounds,
        nextRoundIndex,
        nextRate,
        restDurationMs: rest.durationMs,
        restRemainingMs: rest.durationMs,
        restBeatTotal: rest.beats,
        restBeatIntervalMs: rest.intervalMs,
        restBeatRemaining: rest.beats,
        pausedFrom: null,
      };
    }

    case 'REST_TICK': {
      if (state.phase !== 'resting' || state.nextRoundIndex === null || state.nextRate === null) return state;
      const rawRemaining = Number.isFinite(event.remainingMs) ? event.remainingMs : state.restRemainingMs;
      const restRemainingMs = Math.max(0, Math.min(state.restDurationMs, rawRemaining));
      if (restRemainingMs <= 0) {
        return {
          ...state,
          phase: 'playing',
          roundIndex: state.nextRoundIndex,
          currentRate: state.nextRate,
          nextRoundIndex: null,
          nextRate: null,
          restDurationMs: 0,
          restRemainingMs: 0,
          restBeatTotal: 0,
          restBeatIntervalMs: 0,
          restBeatRemaining: 0,
          pausedFrom: null,
        };
      }
      return {
        ...state,
        restRemainingMs,
        restBeatRemaining: remainingBeats(restRemainingMs, state.restBeatIntervalMs, state.restBeatTotal),
      };
    }

    case 'PAUSE':
      if (state.phase !== 'playing' && state.phase !== 'resting') return state;
      return {
        ...state,
        phase: 'paused',
        pausedFrom: state.phase,
      };

    case 'RESUME':
      if (state.phase !== 'paused' || !state.pausedFrom) return state;
      return {
        ...state,
        phase: state.pausedFrom,
        pausedFrom: null,
      };

    case 'CANCEL':
      if (state.phase !== 'playing' && state.phase !== 'resting' && state.phase !== 'paused') return state;
      return {
        ...state,
        phase: 'cancelled',
        nextRoundIndex: null,
        nextRate: null,
        restDurationMs: 0,
        restRemainingMs: 0,
        restBeatTotal: 0,
        restBeatIntervalMs: 0,
        restBeatRemaining: 0,
        pausedFrom: null,
      };

    case 'RESET':
      return {
        ...state,
        phase: 'idle',
        roundIndex: 0,
        completedRounds: 0,
        currentRate: state.schedule[0],
        nextRoundIndex: null,
        nextRate: null,
        restDurationMs: 0,
        restRemainingMs: 0,
        restBeatTotal: 0,
        restBeatIntervalMs: 0,
        restBeatRemaining: 0,
        pausedFrom: null,
      };
  }
}

/**
 * 產生爬坡預覽摘要，讓舞者在啟動前看懂總輪數、速度階梯與緩衝方式。
 * @param {import('./types').TempoRampConfig} config
 * @param {number[]} schedule
 */
export function formatTempoRampPlan(config, schedule) {
  const steps = schedule.map(formatRate).join(' → ');
  if (schedule.length <= 1) return `共 1 輪：${steps}（無輪間緩衝）`;
  const restLabel = config.restMode === 'beats'
    ? `輪間 ${config.restBeats} 拍緩衝（依下一輪速度放慢）`
    : config.restSeconds > 0
      ? `輪間 ${config.restSeconds} 秒緩衝`
      : '無輪間緩衝';
  return `共 ${schedule.length} 輪：${steps} · ${restLabel}`;
}

/**
 * 將目前狀態轉換成介面進度文字與 `<progress>` 數值；僅以 completedRounds 計數，不虛報尚未跳完的輪次。
 * @param {import('./types').TempoRampState} state
 */
export function describeTempoRampState(state) {
  const total = state.schedule.length;
  const currentRound = state.roundIndex + 1;
  const nextRound = state.nextRoundIndex !== null ? state.nextRoundIndex + 1 : currentRound;
  switch (state.phase) {
    case 'idle':
      return {
        status: `準備就緒 · ${total} 輪（${formatRate(state.schedule[0])} → ${formatRate(state.schedule[total - 1])}）`,
        countdown: '',
        progressValue: 0,
        progressMax: total,
      };
    case 'playing':
      return {
        status: `第 ${currentRound}/${total} 輪 · ${formatRate(state.currentRate)}`,
        countdown: '',
        progressValue: state.completedRounds,
        progressMax: total,
      };
    case 'resting': {
      const countdown = state.restBeatTotal > 0
        ? `倒數 ${state.restBeatRemaining}/${state.restBeatTotal} 拍`
        : `倒數 ${Math.max(1, Math.ceil(state.restRemainingMs / 1000))} 秒`;
      return {
        status: `休息緩衝 · 下一輪第 ${nextRound}/${total} 輪 · ${formatRate(state.nextRate ?? state.currentRate)}`,
        countdown,
        progressValue: state.completedRounds,
        progressMax: total,
      };
    }
    case 'paused':
      if (state.pausedFrom === 'resting') {
        const countdown = state.restBeatTotal > 0
          ? `剩餘 ${state.restBeatRemaining}/${state.restBeatTotal} 拍`
          : `剩餘 ${Math.max(1, Math.ceil(state.restRemainingMs / 1000))} 秒`;
        return {
          status: `已暫停（休息中）· 下一輪第 ${nextRound}/${total} 輪 · ${formatRate(state.nextRate ?? state.currentRate)}`,
          countdown,
          progressValue: state.completedRounds,
          progressMax: total,
        };
      }
      return {
        status: `已暫停 · 第 ${currentRound}/${total} 輪 · ${formatRate(state.currentRate)}`,
        countdown: '',
        progressValue: state.completedRounds,
        progressMax: total,
      };
    case 'completed':
      return {
        status: `已完成 ${total}/${total} 輪 · 最終 ${formatRate(state.schedule[total - 1])}`,
        countdown: '',
        progressValue: total,
        progressMax: total,
      };
    case 'cancelled':
      return {
        status: `已停止爬坡 · 停在第 ${currentRound}/${total} 輪（已完成 ${state.completedRounds} 輪）`,
        countdown: '',
        progressValue: state.completedRounds,
        progressMax: total,
      };
  }
}
