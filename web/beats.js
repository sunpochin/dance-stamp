/* 檔案用途：手動來源拍點、八拍位置及可取消提示音。所在層：Web 拍點邏輯。主要關聯：main.js、library.js、RECORD_COMPARE.md。 */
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
/**
 * 由八拍位置反推原片時間戳（毫秒），作為 beatPosition 的精確反函數；輸入無效或超出片長時回傳 null。
 * @param {import('./types').BeatGrid | undefined} grid
 * @param {number} eight
 * @param {number} beat
 * @param {number} [durationMs]
 * @returns {number | null}
 */
export function beatTimestampMs(grid, eight, beat, durationMs) {
  if (!grid || typeof grid !== 'object' || typeof grid.bpm !== 'number' || !Number.isFinite(grid.bpm) || grid.bpm < 20 || grid.bpm > 300
    || typeof grid.firstBeatMs !== 'number' || !Number.isFinite(grid.firstBeatMs) || grid.firstBeatMs < 0) return null;
  if (!Number.isSafeInteger(eight) || eight < 1 || !Number.isSafeInteger(beat) || beat < 1 || beat > 8) return null;
  const index = (eight - 1) * 8 + (beat - 1);
  const sourceMs = grid.firstBeatMs + index * 60_000 / grid.bpm;
  // 片長邊界與 validateBeatGrid 一致採用半開區間 [0, durationMs)，剛好等於片尾時已無下一拍可跳轉。
  if (durationMs !== undefined && (!Number.isFinite(durationMs) || durationMs <= 0 || sourceMs >= durationMs)) return null;
  return sourceMs;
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
/** @param {BaseAudioContext} audio @param {ReturnType<typeof countInPlan>} plan @param {number} startSeconds */
export function scheduleCountIn(audio, plan, startSeconds) {
  const nodes = [];
  for (let i = 0; i < plan.beats; i++) {
    const oscillator = audio.createOscillator(), gain = audio.createGain(), at = startSeconds + i * plan.intervalMs / 1000;
    oscillator.frequency.value = i === 0 ? 880 : 660;
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(0.12, at + 0.005); gain.gain.linearRampToValueAtTime(0, at + 0.06);
    // 提示音只往監聽端，不接影片輸出音軌；倒數完成後才啟動錄影與原片。
    oscillator.connect(gain).connect(audio.destination); oscillator.start(at); oscillator.stop(at + 0.065);
    nodes.push({ oscillator, gain });
  }
  return () => { for (const { oscillator, gain } of nodes) { try { oscillator.stop(); } catch { /* 已結束仍可清理。 */ } oscillator.disconnect(); gain.disconnect(); } };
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
