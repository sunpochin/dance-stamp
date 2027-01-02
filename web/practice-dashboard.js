/* 檔案用途：彙整近 30 天練舞熱度日曆、動作庫熟練度分佈與舞會倒數的純邏輯模組。所在層：純資料統計。主要關聯：library.js、storage.js、practice-dashboard-ui.js、TECHNICAL.md。 */
import { practiceHistory } from './library.js';

export const PARTY_GOAL_KEY = 'practice-dashboard-goal-v1';
// 分享檔為了隱藏練習日期會寫入固定佔位時間，熱度日曆不可誤算為真實練舞紀錄。
export const SHARE_PLACEHOLDER_DATE = '1970-01-01T00:00:00.000Z';
export const DEFAULT_HEATMAP_DAYS = 30;
const MS_PER_DAY = 86_400_000;
const MAX_PARTY_NAME_LENGTH = 120;
const MAX_TARGET_MOVES = 100;
const MAX_CUSTOM_TARGETS = 20;
const MAX_CUSTOM_TARGET_LENGTH = 120;
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const masteryLabels = {
  notStarted: '尚未開始',
  slowPracticing: '慢速練習中',
  fullSpeed: '已達原速',
};

export const masteryBasisLabels = {
  'manual-learned': '本人標記會了',
  'full-speed-take': '已有 1× 完成紀錄',
  'slow-take': '已有慢速完成紀錄',
  'manual-practicing': '本人標記練習中',
  'no-record': '尚無完成紀錄',
};

/** @param {unknown} value @param {string} message */
function assertValid(value, message) {
  if (!value) throw new Error(message);
}

/** @param {unknown} value @param {WeakSet<object>} [seen] */
function rejectDangerousKeys(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object') return;
  // 防止直接傳入循環參照物件時遞迴爆棧；離開堆疊即移除以保留合法共用參考。
  assertValid(!seen.has(value), '舞會目標不可包含循環參照。');
  seen.add(value);
  try {
    for (const key of Object.keys(value)) {
      assertValid(!DANGEROUS_KEYS.has(key), '舞會目標包含不允許的欄位名稱。');
      rejectDangerousKeys(value[key], seen);
    }
  } finally {
    seen.delete(value);
  }
}

/** @param {number} year @param {number} month @param {number} day */
function utcMidnightMs(year, month, day) {
  const date = new Date(0);
  // 透過 setUTCFullYear 避免 0000–0099 年份被 Date.UTC 自動加上 1900。
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime();
}

/** @param {number} year @param {number} month @param {number} day */
function formatYmd(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * 驗證是否為真實公曆日期 YYYY-MM-DD（拒絕 2026-02-30 等不存在日期）。
 * @param {unknown} value
 * @returns {value is string}
 */
export function isValidDateKey(value) {
  if (typeof value !== 'string') return false;
  const match = DATE_KEY_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(utcMidnightMs(year, month, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

/** @param {string} dateKey */
function parseDateParts(dateKey) {
  assertValid(isValidDateKey(dateKey), '日期格式須為有效的 YYYY-MM-DD。');
  const match = DATE_KEY_PATTERN.exec(dateKey);
  if (!match) throw new Error('日期格式須為有效的 YYYY-MM-DD。');
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/**
 * 以純公曆日期加減天數，避免夏令時間 23／25 小時造成跨日偏移。
 * @param {string} dateKey
 * @param {number} deltaDays
 * @returns {string}
 */
export function addCalendarDays(dateKey, deltaDays) {
  assertValid(Number.isSafeInteger(deltaDays), '天數偏移必須是安全整數。');
  const { year, month, day } = parseDateParts(dateKey);
  const shifted = new Date(utcMidnightMs(year, month, day) + deltaDays * MS_PER_DAY);
  return formatYmd(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}

/**
 * 計算兩個公曆日期相隔的整數天數（toDateKey - fromDateKey）。
 * @param {string} fromDateKey
 * @param {string} toDateKey
 * @returns {number}
 */
export function calendarDayDiff(fromDateKey, toDateKey) {
  const from = parseDateParts(fromDateKey);
  const to = parseDateParts(toDateKey);
  return Math.round((utcMidnightMs(to.year, to.month, to.day) - utcMidnightMs(from.year, from.month, from.day)) / MS_PER_DAY);
}

/** @param {string} timeZone */
function createDateKeyFormatter(timeZone) {
  // 採 formatToParts 而非字串切片，確保不同語系與 DST 轉換邊界都能取得精確年月日。
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** @param {Date | number | string} input @param {Intl.DateTimeFormat | null} formatter */
function formatLocalDateKey(input, formatter) {
  const timestamp = input instanceof Date ? input.getTime() : typeof input === 'number' ? input : typeof input === 'string' ? Date.parse(input) : Number.NaN;
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (formatter) {
    const parts = formatter.formatToParts(date);
    const year = parts.find(part => part.type === 'year')?.value;
    const month = parts.find(part => part.type === 'month')?.value;
    const day = parts.find(part => part.type === 'day')?.value;
    if (!year || !month || !day) return null;
    const candidate = `${year}-${month}-${day}`;
    return isValidDateKey(candidate) ? candidate : null;
  }
  const candidate = formatYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
  return isValidDateKey(candidate) ? candidate : null;
}

/**
 * 將時間戳轉換為指定時區（或裝置當地時區）的 YYYY-MM-DD 日期鍵，避免 UTC 切片錯日。
 * @param {Date | number | string} input
 * @param {string} [timeZone]
 * @returns {string | null}
 */
export function localDateKey(input, timeZone) {
  return formatLocalDateKey(input, timeZone !== undefined ? createDateKeyFormatter(timeZone) : null);
}

/** @param {Date | number | string | undefined} now @param {string | undefined} timeZone */
function resolveTodayKey(now, timeZone) {
  if (typeof now === 'string' && isValidDateKey(now)) return now;
  const key = localDateKey(now ?? Date.now(), timeZone);
  assertValid(key !== null, '無法解析目前日期。');
  return key ?? '';
}

/**
 * 以白名單驗證使用者自訂的舞會倒數目標；只保存於本機 IndexedDB metadata，不改動 v1/v2 備份結構。
 * @param {unknown} input
 * @returns {import('./types').PartyGoal}
 */
export function validatePartyGoal(input) {
  assertValid(input && typeof input === 'object' && !Array.isArray(input), '舞會目標格式無效。');
  rejectDangerousKeys(input);
  const record = /** @type {Record<string, unknown>} */ (input);
  const partyName = typeof record.partyName === 'string' ? record.partyName.trim() : '';
  assertValid(record.partyName === undefined || typeof record.partyName === 'string', '舞會名稱必須是文字。');
  assertValid(partyName.length <= MAX_PARTY_NAME_LENGTH, `舞會名稱不可超過 ${MAX_PARTY_NAME_LENGTH} 字。`);
  const targetDate = typeof record.targetDate === 'string' ? record.targetDate.trim() : '';
  assertValid(record.targetDate === undefined || typeof record.targetDate === 'string', '舞會日期必須是文字。');
  assertValid(targetDate === '' || isValidDateKey(targetDate), '舞會日期不是有效的公曆日期（YYYY-MM-DD）。');

  const rawMoveIds = record.targetMoveIds === undefined ? [] : record.targetMoveIds;
  if (!Array.isArray(rawMoveIds) || rawMoveIds.length > MAX_TARGET_MOVES) {
    throw new Error(`目標動作不可超過 ${MAX_TARGET_MOVES} 項，且必須為陣列。`);
  }
  /** @type {string[]} */
  const targetMoveIds = [];
  const seenMoves = new Set();
  for (const item of rawMoveIds) {
    assertValid(typeof item === 'string' && UUID_PATTERN.test(item), '目標動作識別碼無效。');
    if (typeof item === 'string' && !seenMoves.has(item)) {
      seenMoves.add(item);
      targetMoveIds.push(item);
    }
  }

  const rawCustom = record.customTargets === undefined ? [] : record.customTargets;
  if (!Array.isArray(rawCustom) || rawCustom.length > MAX_CUSTOM_TARGETS) {
    throw new Error(`自訂目標不可超過 ${MAX_CUSTOM_TARGETS} 項，且必須為陣列。`);
  }
  /** @type {string[]} */
  const customTargets = [];
  const seenCustom = new Set();
  for (const item of rawCustom) {
    assertValid(typeof item === 'string', '自訂目標必須是文字。');
    const text = typeof item === 'string' ? item.trim() : '';
    if (!text) continue;
    assertValid(text.length <= MAX_CUSTOM_TARGET_LENGTH, `單項自訂目標不可超過 ${MAX_CUSTOM_TARGET_LENGTH} 字。`);
    if (!seenCustom.has(text)) {
      seenCustom.add(text);
      customTargets.push(text);
    }
  }

  const rawUpdated = record.updatedAt;
  assertValid(rawUpdated === undefined || (typeof rawUpdated === 'string' && Number.isFinite(Date.parse(rawUpdated))), '舞會目標更新時間無效。');
  const updatedAt = typeof rawUpdated === 'string' ? rawUpdated : new Date().toISOString();

  // 重新組裝白名單物件，排除額外裝置欄位或未知屬性。
  return { partyName, targetDate, targetMoveIds, customTargets, updatedAt };
}

/**
 * 讀回本機保存的舞會目標；遇到空值或損壞資料時安全回傳 null，不阻斷筆記開啟。
 * @param {unknown} input
 * @returns {import('./types').PartyGoal | null}
 */
export function parsePartyGoal(input) {
  if (input === null || input === undefined) return null;
  try {
    return validatePartyGoal(input);
  } catch {
    return null;
  }
}

/**
 * 將單日完成次數轉為 0–3 離散熱度層級，搭配文字與邊框避免僅靠顏色辨識。
 * @param {number} count
 * @returns {0 | 1 | 2 | 3}
 */
export function heatmapLevel(count) {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  return 3;
}

/**
 * 彙整近 N 天（預設 30 天）的練舞熱度日曆。
 * 只把 state === 'ready' 視為有跟跳紀錄，避免倒數取消或分享佔位時間虛增次數。
 * @param {import('./types').Library} library
 * @param {{now?: Date | number | string, timeZone?: string, windowDays?: number}} [options]
 */
export function buildPracticeHeatmap(library, options = {}) {
  const windowDays = options.windowDays ?? DEFAULT_HEATMAP_DAYS;
  assertValid(Number.isSafeInteger(windowDays) && windowDays >= 1 && windowDays <= 366, '統計天數須介於 1 到 366 天。');
  const endDate = resolveTodayKey(options.now, options.timeZone);
  const startDate = addCalendarDays(endDate, -(windowDays - 1));

  /** @type {Map<string, {date: string, count: number, slowCount: number, fullSpeedCount: number, interruptedCount: number, failedCount: number, recordingCount: number}>} */
  const buckets = new Map();
  for (let offset = 0; offset < windowDays; offset++) {
    const date = addCalendarDays(startDate, offset);
    buckets.set(date, { date, count: 0, slowCount: 0, fullSpeedCount: 0, interruptedCount: 0, failedCount: 0, recordingCount: 0 });
  }

  let skippedPlaceholderCount = 0;
  let skippedInvalidDateCount = 0;
  let outOfWindowCount = 0;

  // 指定時區時重用單一 Intl.DateTimeFormat，避免每筆練習紀錄重複建構。
  const formatter = options.timeZone !== undefined ? createDateKeyFormatter(options.timeZone) : null;
  for (const take of library.takes || []) {
    if (take.createdAt === SHARE_PLACEHOLDER_DATE) {
      skippedPlaceholderCount++;
      continue;
    }
    const key = formatLocalDateKey(take.createdAt, formatter);
    if (!key) {
      skippedInvalidDateCount++;
      continue;
    }
    const bucket = buckets.get(key);
    if (!bucket) {
      outOfWindowCount++;
      continue;
    }
    if (take.state === 'ready') {
      bucket.count++;
      if (take.rate >= 1) bucket.fullSpeedCount++;
      else bucket.slowCount++;
    } else if (take.state === 'interrupted') {
      bucket.interruptedCount++;
    } else if (take.state === 'failed') {
      bucket.failedCount++;
    } else if (take.state === 'recording') {
      bucket.recordingCount++;
    }
  }

  const days = [...buckets.values()].map(day => ({
    ...day,
    practiced: day.count > 0,
    level: heatmapLevel(day.count),
  }));

  let activeDays = 0;
  let totalSessions = 0;
  let longestStreakDays = 0;
  let runningStreak = 0;
  for (const day of days) {
    if (day.practiced) {
      activeDays++;
      totalSessions += day.count;
      runningStreak++;
      if (runningStreak > longestStreakDays) longestStreakDays = runningStreak;
    } else {
      runningStreak = 0;
    }
  }

  // 目前連續天數嚴格從今天往回算；若今天未練即為 0，不在介面用來催促使用者。
  let currentStreakDays = 0;
  for (let index = days.length - 1; index >= 0; index--) {
    if (days[index].practiced) currentStreakDays++;
    else break;
  }

  return {
    windowDays,
    startDate,
    endDate,
    activeDays,
    totalSessions,
    currentStreakDays,
    longestStreakDays,
    skippedPlaceholderCount,
    skippedInvalidDateCount,
    outOfWindowCount,
    days,
  };
}

/**
 * 統計動作庫的熟練度分佈（尚未開始／慢速練習中／已達原速）。
 * 直接重用 library.js 的 practiceHistory，維持與 #17 相同的片段重疊邊界，不修改 move.status。
 * @param {import('./types').Library} library
 */
export function buildMoveMastery(library) {
  /** @type {Map<string, import('./types').Marker[]>} */
  const markersByMove = new Map();
  for (const marker of library.markers || []) {
    if (!marker.moveId) continue;
    const list = markersByMove.get(marker.moveId) || [];
    list.push(marker);
    markersByMove.set(marker.moveId, list);
  }

  const counts = { total: 0, notStarted: 0, slowPracticing: 0, fullSpeed: 0 };
  const manualStatusCounts = { wanted: 0, practicing: 0, learned: 0 };

  const items = (library.moves || []).map(move => {
    counts.total++;
    manualStatusCounts[move.status]++;
    const markers = markersByMove.get(move.id) || [];
    const readyTakes = markers.length
      ? practiceHistory(library, markers).filter(take => take.state === 'ready')
      : [];
    const fullSpeedTakeCount = readyTakes.filter(take => take.rate >= 1).length;
    const slowTakeCount = readyTakes.filter(take => take.rate < 1).length;
    const lastPracticedAt = readyTakes.find(take => take.createdAt !== SHARE_PLACEHOLDER_DATE)?.createdAt ?? null;

    /** @type {'notStarted' | 'slowPracticing' | 'fullSpeed'} */
    let bucket;
    /** @type {'manual-learned' | 'full-speed-take' | 'slow-take' | 'manual-practicing' | 'no-record'} */
    let basis;
    if (move.status === 'learned') {
      bucket = 'fullSpeed';
      basis = 'manual-learned';
    } else if (fullSpeedTakeCount > 0) {
      bucket = 'fullSpeed';
      basis = 'full-speed-take';
    } else if (slowTakeCount > 0) {
      bucket = 'slowPracticing';
      basis = 'slow-take';
    } else if (move.status === 'practicing') {
      bucket = 'slowPracticing';
      basis = 'manual-practicing';
    } else {
      bucket = 'notStarted';
      basis = 'no-record';
    }
    counts[bucket]++;

    return {
      id: move.id,
      name: move.name,
      danceStyle: move.danceStyle,
      status: move.status,
      bucket,
      basis,
      markerCount: markers.length,
      readyTakeCount: readyTakes.length,
      slowTakeCount,
      fullSpeedTakeCount,
      lastPracticedAt,
    };
  });

  return { counts, manualStatusCounts, items };
}

/**
 * 計算下次舞會的日曆倒數天數與目標動作狀態，缺漏／已刪除的目標動作 ID 會安全獨立列出。
 * @param {import('./types').PartyGoal | null | undefined} goal
 * @param {Date | number | string | undefined} nowOrToday
 * @param {ReturnType<typeof buildMoveMastery>} [mastery]
 * @param {string} [timeZone]
 */
export function computePartyCountdown(goal, nowOrToday, mastery, timeZone) {
  const todayDate = resolveTodayKey(nowOrToday, timeZone);
  const safeGoal = parsePartyGoal(goal);
  const partyName = safeGoal?.partyName ?? '';
  const targetDate = safeGoal?.targetDate ?? '';
  const customTargets = safeGoal?.customTargets ?? [];
  const masteryById = new Map((mastery?.items || []).map(item => [item.id, item]));

  /** @type {Array<{id: string, name: string, danceStyle: string, status: 'wanted' | 'practicing' | 'learned', bucket: 'notStarted' | 'slowPracticing' | 'fullSpeed', readyTakeCount: number}>} */
  const targetMoves = [];
  /** @type {string[]} */
  const missingMoveIds = [];
  for (const moveId of safeGoal?.targetMoveIds ?? []) {
    const found = masteryById.get(moveId);
    if (found) {
      targetMoves.push({
        id: found.id,
        name: found.name,
        danceStyle: found.danceStyle,
        status: found.status,
        bucket: found.bucket,
        readyTakeCount: found.readyTakeCount,
      });
    } else {
      missingMoveIds.push(moveId);
    }
  }

  if (!targetDate) {
    return {
      status: /** @type {'unset'} */ ('unset'),
      todayDate,
      partyName,
      targetDate: '',
      daysRemaining: null,
      label: '尚未設定下次舞會日期',
      targetMoves,
      missingMoveIds,
      customTargets,
    };
  }

  const daysRemaining = calendarDayDiff(todayDate, targetDate);
  if (daysRemaining > 0) {
    return {
      status: /** @type {'upcoming'} */ ('upcoming'),
      todayDate,
      partyName,
      targetDate,
      daysRemaining,
      label: `距離舞會還有 ${daysRemaining} 天`,
      targetMoves,
      missingMoveIds,
      customTargets,
    };
  }
  if (daysRemaining === 0) {
    return {
      status: /** @type {'today'} */ ('today'),
      todayDate,
      partyName,
      targetDate,
      daysRemaining: 0,
      label: '就是今天，去享受舞會吧',
      targetMoves,
      missingMoveIds,
      customTargets,
    };
  }
  return {
    status: /** @type {'past'} */ ('past'),
    todayDate,
    partyName,
    targetDate,
    daysRemaining,
    label: `已過 ${Math.abs(daysRemaining)} 天，可設定下一場舞會`,
    targetMoves,
    missingMoveIds,
    customTargets,
  };
}

/**
 * 一次彙整練舞儀表板所需的全部純統計結果。
 * @param {import('./types').Library} library
 * @param {import('./types').PartyGoal | null | undefined} [goal]
 * @param {{now?: Date | number | string, timeZone?: string, windowDays?: number}} [options]
 */
export function buildPracticeDashboard(library, goal = null, options = {}) {
  const heatmap = buildPracticeHeatmap(library, options);
  const mastery = buildMoveMastery(library);
  const countdown = computePartyCountdown(goal, heatmap.endDate, mastery, options.timeZone);
  return {
    todayDate: heatmap.endDate,
    timeZone: options.timeZone ?? null,
    heatmap,
    mastery,
    countdown,
  };
}
