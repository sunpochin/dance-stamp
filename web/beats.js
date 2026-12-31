/* 檔案用途：手動來源拍點、八拍位置、Salsa Son Clave 時間表與可取消提示音。所在層：Web 拍點邏輯。主要關聯：main.js、metronome.js、library.js、RECORD_COMPARE.md。 */
/** @typedef {'standard' | 'on1' | 'on2'} SalsaAccentStyle */
/** @typedef {'none' | '2-3' | '3-2'} ClavePattern */
/** @typedef {'break' | 'accent' | 'step' | 'beat' | 'rest'} BeatRole */

// 以 2 小節 4/4 拍（8 拍 × 2 個八分音符 = 16 槽位 0..15）定義標準 Son Clave 擊打位置，避免浮點誤差。
/** @type {Readonly<Record<'2-3' | '3-2', readonly number[]>>} */
export const SON_CLAVE_SLOTS = Object.freeze({
  '2-3': Object.freeze([2, 4, 8, 11, 14]),
  '3-2': Object.freeze([0, 3, 6, 10, 12]),
});

/** @param {unknown} input @param {number} durationMs @returns {import('./types').BeatGrid} */
export function validateBeatGrid(input, durationMs) {
  const grid = /** @type {import('./types').BeatGrid} */ (input);
  if (!grid || typeof grid !== 'object' || typeof grid.bpm !== 'number' || !Number.isFinite(grid.bpm) || grid.bpm < 20 || grid.bpm > 300
    || !Number.isSafeInteger(grid.firstBeatMs) || grid.firstBeatMs < 0 || grid.firstBeatMs >= durationMs
    || ![0, 4, 8].includes(grid.countInBeats)) throw new Error('拍點無效：BPM 須為 20–300，第一拍須在原片內，倒數選秒數、4 或 8 拍。');
  // 白名單不帶裝置資訊；可選欄位讓沒有拍點的 v1 備份完全沿用原秒數。
  return { bpm: grid.bpm, firstBeatMs: grid.firstBeatMs, countInBeats: grid.countInBeats };
}
/** @param {import('./types').BeatGrid | undefined} grid @param {number} sourceMs */
export function beatPosition(grid, sourceMs) {
  if (!grid || !Number.isFinite(sourceMs) || sourceMs < grid.firstBeatMs) return null;
  // 只用原片時間；變速、暫停及 seek 不可累加牆鐘，極小容差只處理浮點邊界。
  const index = Math.floor((sourceMs - grid.firstBeatMs) * grid.bpm / 60_000 + 1e-9);
  return { eight: Math.floor(index / 8) + 1, beat: index % 8 + 1 };
}
/** @param {import('./types').BeatGrid} grid @param {number} eight @param {number} [beat] */
export function beatTimestampMs(grid, eight, beat = 1) {
  // 對齊 validateBeatGrid 契約：firstBeatMs 須為非負安全整數，countInBeats 須為 0／4／8。
  if (!grid || typeof grid !== 'object' || typeof grid.bpm !== 'number' || !Number.isFinite(grid.bpm) || grid.bpm < 20 || grid.bpm > 300
    || !Number.isSafeInteger(grid.firstBeatMs) || grid.firstBeatMs < 0
    || ![0, 4, 8].includes(grid.countInBeats)) {
    throw new Error('拍點設定無效，無法反查時間。');
  }
  if (!Number.isSafeInteger(eight) || eight < 1 || !Number.isSafeInteger(beat) || beat < 1 || beat > 8) {
    throw new Error('八拍編號須為正整數，拍數須介於 1–8。');
  }
  // 與 beatPosition 使用同一原片時間基準，避免慢速或重複 seek 累積浮點漂移。
  return grid.firstBeatMs + ((eight - 1) * 8 + (beat - 1)) * 60_000 / grid.bpm;
}
/**
 * 將八拍位置格式化為精簡標記（例如 `8×2 · 5`）；當位置為 null 或欄位無效時安全回傳 null。
 * @param {{ eight: number, beat: number } | null | undefined} position
 * @returns {string | null}
 */
export function formatBeatLabel(position) {
  if (!position || typeof position !== 'object' || !Number.isSafeInteger(position.eight) || position.eight < 1
    || !Number.isSafeInteger(position.beat) || position.beat < 1 || position.beat > 8) return null;
  return `8×${position.eight} · ${position.beat}`;
}
/** @param {import('./types').BeatGrid} grid @param {number} rate */
export function countInPlan(grid, rate) {
  if (![0.5, 0.75, 1].includes(rate) || ![4, 8].includes(grid.countInBeats)) throw new Error('請先保存拍數倒數及有效錄影速度。');
  const intervalMs = 60_000 / grid.bpm / rate;
  return { beats: grid.countInBeats, intervalMs, durationMs: grid.countInBeats * intervalMs };
}
/**
 * 依據八分音符槽位回傳指定 Son Clave 的 5 個擊打描述。
 * @param {ClavePattern} pattern
 */
export function claveHitsForPattern(pattern) {
  if (pattern === 'none') return [];
  if (pattern !== '2-3' && pattern !== '3-2') throw new Error(`不支援的 Clave 型態：${pattern}`);
  const slots = SON_CLAVE_SLOTS[pattern];
  return slots.map((slot, index) => {
    const beat = Math.floor(slot / 2) + 1;
    const upbeat = slot % 2 === 1;
    return {
      slot,
      beat,
      upbeat,
      beatOffset: slot / 2,
      label: upbeat ? `${beat}&` : String(beat),
      isFirstHit: index === 0,
    };
  });
}
/**
 * 計算指定速度與起算時間的 Son Clave 擊打時間表。
 * @param {'2-3' | '3-2'} pattern
 * @param {number} bpm
 * @param {number} startSeconds
 * @param {number} [cycles]
 * @param {number} [rate]
 */
export function claveSchedule(pattern, bpm, startSeconds, cycles = 1, rate = 1) {
  if (pattern !== '2-3' && pattern !== '3-2') throw new Error(`不支援的 Clave 型態：${pattern}`);
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) throw new Error('BPM 須為 20–300 的有限數值。');
  if (!Number.isFinite(startSeconds)) throw new Error('起算秒數須為有限數值。');
  if (!Number.isInteger(cycles) || cycles < 1) throw new Error('循環數須為正整數。');
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('播放速度須為正數。');
  // 一拍 = 60 / bpm / rate 秒；每個八分音符槽位剛好是半拍，統一乘以 slot 避免反覆累加誤差。
  const eighthSeconds = 30 / bpm / rate;
  const hits = claveHitsForPattern(pattern);
  /** @type {{cycle: number, slot: number, beat: number, upbeat: boolean, at: number, label: string, isFirstHit: boolean}[]} */
  const events = [];
  for (let cycle = 0; cycle < cycles; cycle++) {
    const cycleOffset = cycle * 16;
    for (const hit of hits) {
      events.push({
        cycle: cycle + 1,
        slot: hit.slot,
        beat: hit.beat,
        upbeat: hit.upbeat,
        at: startSeconds + (cycleOffset + hit.slot) * eighthSeconds,
        label: hit.label,
        isFirstHit: hit.isFirstHit,
      });
    }
  }
  return events;
}
/**
 * 取得拍號的視覺與可及性語意；On1 強調 1、5，On2 強調 2、6，兩者皆將 4、8 標為休止拍。
 * @param {number} beat 1-indexed 拍號
 * @param {SalsaAccentStyle} [style]
 * @param {number} [meter]
 * @returns {{beat: number, label: string, isRest: boolean, isAccent: boolean, isBreak: boolean, role: BeatRole, ariaLabel: string}}
 */
export function salsaBeatMeta(beat, style = 'standard', meter = 8) {
  if (!Number.isInteger(meter) || meter < 1) throw new Error('拍號循環須為正整數。');
  if (!Number.isInteger(beat) || beat < 1 || beat > meter) throw new Error(`拍號須為 1–${meter} 的整數。`);
  if (style !== 'standard' && style !== 'on1' && style !== 'on2') throw new Error(`不支援的重拍模式：${style}`);
  if (meter === 8 && (style === 'on1' || style === 'on2')) {
    if (beat === 4 || beat === 8) {
      return {
        beat,
        label: `(${beat})`,
        isRest: true,
        isAccent: false,
        isBreak: false,
        role: 'rest',
        ariaLabel: `第 ${beat} 拍（休止拍）`,
      };
    }
    const isBreak = style === 'on1' ? (beat === 1 || beat === 5) : (beat === 2 || beat === 6);
    const styleName = style === 'on1' ? 'On1' : 'On2';
    return {
      beat,
      label: String(beat),
      isRest: false,
      isAccent: isBreak,
      isBreak,
      role: isBreak ? 'break' : 'step',
      ariaLabel: isBreak ? `第 ${beat} 拍（${styleName} 重拍）` : `第 ${beat} 拍（踏步拍）`,
    };
  }
  const isAccent = beat === 1;
  return {
    beat,
    label: String(beat),
    isRest: false,
    isAccent,
    isBreak: false,
    role: isAccent ? 'accent' : 'beat',
    ariaLabel: isAccent ? '第 1 拍（重音）' : `第 ${beat} 拍`,
  };
}
/**
 * 依老師原片當下位置與播放速度，計算微弱拍點引導的下一個未排程拍點。
 * @param {import('./types').BeatGrid | undefined} grid
 * @param {number} sourceMs
 * @param {number} rate
 * @param {number} [lastIndex]
 * @param {SalsaAccentStyle} [style]
 */
export function beatGuideNextEvent(grid, sourceMs, rate, lastIndex = -1, style = 'on1') {
  if (!grid || !Number.isFinite(sourceMs) || sourceMs < 0 || !Number.isFinite(rate) || rate <= 0) return null;
  const beatMs = 60_000 / grid.bpm;
  let nextIndex = 0;
  if (sourceMs >= grid.firstBeatMs) {
    const currentIndex = Math.floor((sourceMs - grid.firstBeatMs) * grid.bpm / 60_000 + 1e-9);
    const currentStartMs = grid.firstBeatMs + currentIndex * beatMs;
    // 剛起播或剛越過拍點起點 15ms 內且尚未排過該拍時補播當拍，避免第一聲總是漏掉。
    if (currentIndex > lastIndex && sourceMs - currentStartMs <= 15) nextIndex = currentIndex;
    else nextIndex = Math.max(currentIndex + 1, lastIndex + 1);
  } else if (lastIndex >= 0) {
    nextIndex = lastIndex + 1;
  }
  const targetSourceMs = grid.firstBeatMs + nextIndex * beatMs;
  const delaySeconds = Math.max(0, (targetSourceMs - sourceMs) / 1000 / rate);
  const beat = nextIndex % 8 + 1;
  return { index: nextIndex, beat, sourceMs: targetSourceMs, delaySeconds, meta: salsaBeatMeta(beat, style, 8) };
}
/** @param {BaseAudioContext} audio @param {ReturnType<typeof countInPlan>} plan @param {number} startSeconds */
export function scheduleCountIn(audio, plan, startSeconds) {
  const nodes = [];
  for (let i = 0; i < plan.beats; i++) {
    const oscillator = audio.createOscillator(), gain = audio.createGain(), at = startSeconds + i * plan.intervalMs / 1000;
    oscillator.frequency.value = i === 0 ? 880 : 660;
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(0.12, at + 0.005); gain.gain.linearRampToValueAtTime(0, at + 0.06);
    // 提示音只往監聽端，不接影片輸出音軌；倒數完成後才開始錄影與原片。
    oscillator.connect(gain).connect(audio.destination); oscillator.start(at); oscillator.stop(at + 0.065);
    nodes.push({ oscillator, gain });
  }
  return () => { for (const { oscillator, gain } of nodes) { try { oscillator.stop(); } catch { /* 已結束仍可清理。 */ } oscillator.disconnect(); gain.disconnect(); } };
}
/**
 * @typedef {{ gain: { setValueAtTime: (value: number, at: number) => void, linearRampToValueAtTime: (value: number, at: number) => void }, connect: (target: any) => any, disconnect: () => void }} GuideGainNode
 * @typedef {{ type: OscillatorType, frequency: { value: number }, onended: ((this: any, ev: any) => any) | null, connect: (target: any) => any, start: (at: number) => void, stop: (at?: number) => void, disconnect: () => void }} GuideOscillatorNode
 * @typedef {{ destination: any, createOscillator: () => GuideOscillatorNode, createGain: () => GuideGainNode }} GuideAudioContext
 */

/**
 * 合成單記硬木 Son Clave 敲擊聲（雙振盪器短促衰減），僅接監聽端不進匯出音軌。
 * @param {GuideAudioContext} audio
 * @param {number} at
 * @param {{level?: number, accent?: boolean}} [options]
 */
export function scheduleClaveHit(audio, at, options = {}) {
  const level = Math.max(0, Math.min(0.4, options.level ?? 0.14));
  const accent = Boolean(options.accent);
  // 兩顆非整數比高頻合成硬木棍泛音；比單純嗶聲更接近 Clave 且完全不需外部音檔。
  /** @type {{type: OscillatorType, freq: number, peak: number, duration: number}[]} */
  const specs = [
    { type: 'sine', freq: accent ? 2520 : 2380, peak: accent ? level : level * 0.8, duration: 0.04 },
    { type: 'triangle', freq: accent ? 1720 : 1620, peak: (accent ? level : level * 0.8) * 0.35, duration: 0.028 },
  ];
  const items = specs.map(spec => {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = spec.type;
    oscillator.frequency.value = spec.freq;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(spec.peak, at + 0.002);
    gain.gain.linearRampToValueAtTime(0, at + spec.duration);
    oscillator.connect(gain).connect(audio.destination);
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      oscillator.disconnect();
      gain.disconnect();
    };
    oscillator.onended = cleanup;
    oscillator.start(at);
    oscillator.stop(at + spec.duration + 0.005);
    return { oscillator, gain, cleanup };
  });
  return () => {
    for (const item of items) {
      try { item.oscillator.stop(); } catch { /* 已結束仍可釋放。 */ }
      item.cleanup();
    }
  };
}
/**
 * 合成主練習畫面專用的微弱拍點引導音，休止拍降音量但不略過，維持拍感連續。
 * @param {GuideAudioContext} audio
 * @param {number} at
 * @param {ReturnType<typeof salsaBeatMeta>} meta
 * @param {number} [level]
 */
export function scheduleGuideBeat(audio, at, meta, level = 0.06) {
  const safeLevel = Math.max(0, Math.min(0.2, level));
  const isStrong = meta.role === 'break' || meta.role === 'accent';
  const freq = isStrong ? (meta.beat === 1 || meta.beat === 2 ? 920 : 820) : meta.role === 'rest' ? 440 : 640;
  const peak = safeLevel * (isStrong ? (meta.beat === 1 || meta.beat === 2 ? 1 : 0.85) : meta.role === 'rest' ? 0.38 : 0.68);
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.value = freq;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(peak, at + 0.003);
  gain.gain.linearRampToValueAtTime(0, at + 0.042);
  // 只往監聽端播放，確保練習引導音絕不會混進比較匯出或錄影成品音軌。
  oscillator.connect(gain).connect(audio.destination);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    oscillator.disconnect();
    gain.disconnect();
  };
  oscillator.onended = cleanup;
  oscillator.start(at);
  oscillator.stop(at + 0.048);
  return () => {
    try { oscillator.stop(); } catch { /* 已結束仍可釋放。 */ }
    cleanup();
  };
}
/**
 * 平移拍點第一拍相位（例如 +4 拍用於 Salsa 1↔5 對調，或 ±0.5 拍微調）。
 * 平移後若為負值，會以完整 8 拍週期（8 * 60000 / bpm）向後正規化至 >= 0，
 * 以維持 beatPosition() 的八拍拍號語意（例如 +4 拍後原第 5 拍成為第 1 拍）。
 * 若提供 durationMs 且最小合法第一拍 >= durationMs，則回傳 null。
 * @param {import('./types').BeatGrid} grid
 * @param {number} beatOffset
 * @param {number} [durationMs]
 * @returns {import('./types').BeatGrid | null}
 */
export function shiftBeatGridPhase(grid, beatOffset, durationMs) {
  if (durationMs !== undefined && (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0)) {
    throw new Error('影片長度須為正有限數值。');
  }
  const valid = validateBeatGrid(grid, durationMs ?? Number.POSITIVE_INFINITY);
  if (typeof beatOffset !== 'number' || !Number.isFinite(beatOffset)) {
    throw new Error('拍點偏移須為有限數值。');
  }
  const msPerBeat = 60_000 / valid.bpm;
  const cycleMs = 8 * msPerBeat;
  let shiftedMs = valid.firstBeatMs + beatOffset * msPerBeat;
  // 以整組 8 拍而非單拍正規化負偏移，才能保留舞曲「第 1 拍／第 5 拍」的樂句相位。
  if (Math.round(shiftedMs) < 0) {
    // 扣除極小浮點誤差，避免整除倍數（如 -24 拍）因進位多加一組 8 拍。
    const cycles = Math.ceil((-shiftedMs - 1e-9) / cycleMs);
    shiftedMs += cycles * cycleMs;
  }
  // 加 0 將 -0 轉為 +0，避免嚴格比對時與預期整數 0 不符。
  const nextFirstBeatMs = Math.round(shiftedMs) + 0;
  if (!Number.isSafeInteger(nextFirstBeatMs) || nextFirstBeatMs < 0) return null;
  if (durationMs !== undefined && nextFirstBeatMs >= durationMs) return null;
  return { bpm: valid.bpm, firstBeatMs: nextFirstBeatMs, countInBeats: valid.countInBeats };
}
/**
 * 依倍率縮放拍點 BPM（例如 0.5 倍半速或 2 倍倍速）。
 * 若倍率非正有限數值，或縮放後超出 20–300 BPM 合法範圍，採 fail-closed 回傳 null。
 * @param {import('./types').BeatGrid} grid
 * @param {number} factor
 * @returns {import('./types').BeatGrid | null}
 */
export function scaleBeatGridBpm(grid, factor) {
  const valid = validateBeatGrid(grid, Number.POSITIVE_INFINITY);
  if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) return null;
  const rawBpm = valid.bpm * factor;
  // 先以原始乘積配合極小容差檢查邊界，避免 39.99 × 0.5 四捨五入誤入 20 BPM，同時容許 60 × (1/3) 的浮點誤差。
  if (!Number.isFinite(rawBpm) || rawBpm < 20 - 1e-9 || rawBpm > 300 + 1e-9) return null;
  // 保留兩位小數以兼容半速後的 0.25／0.75 拍速（如 137.5 × 0.5 = 68.75）。
  const nextBpm = Math.round(rawBpm * 100) / 100;
  if (nextBpm < 20 || nextBpm > 300) return null;
  return { bpm: nextBpm, firstBeatMs: valid.firstBeatMs, countInBeats: valid.countInBeats };
}
