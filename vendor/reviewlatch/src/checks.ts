/*
檔案用途：分類 GitHub rollup 並保留同名檢查的最新結果；所在層：純函式。
主要關聯：index.ts、tests/unit/readiness.test.ts；來源與必要檢查政策仍由呼叫端驗證。
*/
import { parseIsoInstant } from './model.ts';
export type CheckOutcome = 'pass' | 'fail' | 'pending' | 'skipped';
export type CheckRollup = {
  __typename: string; name?: string | null; context?: string | null;
  status?: string | null; conclusion?: string | null; state?: string | null;
  startedAt?: string | null; detailsUrl?: string | null; targetUrl?: string | null;
};

const VALID_PENDING_STATUSES = new Set(['QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED', 'PENDING']);

function asciiUpper(value: unknown): string | null {
  // 先驗證純 ASCII 再轉大寫，防止長 s (U+017F) 等 Unicode 字元折疊成 ASCII 'SUCCESS'。
  if (typeof value !== 'string' || !/^[A-Za-z_]+$/.test(value)) return null;
  return value.toUpperCase();
}

export function checkOutcome(item: CheckRollup, options: { neutralIsSuccess?: boolean } = {}): CheckOutcome {
  if (item.__typename === 'StatusContext') {
    const state = asciiUpper(item.state);
    if (state === 'SUCCESS') return 'pass';
    if (state === 'PENDING' || state === 'EXPECTED') return 'pending';
    return 'fail';
  }
  if (item.__typename !== 'CheckRun') return 'fail';
  const status = asciiUpper(item.status);
  // 未知或非法 status 不可歸類為 pending，必須 fail closed 回傳 fail。
  if (status !== 'COMPLETED') return status && VALID_PENDING_STATUSES.has(status) ? 'pending' : 'fail';
  const conclusion = asciiUpper(item.conclusion);
  // JSON 呼叫端的 "false" 也是 truthy，且必須是 own 屬性，防止原型污染放寬政策。
  const neutralOk = options !== null && typeof options === 'object'
    && Object.hasOwn(options, 'neutralIsSuccess') && options.neutralIsSuccess === true;
  if (conclusion === 'SUCCESS' || (conclusion === 'NEUTRAL' && neutralOk)) return 'pass';
  if (conclusion === 'SKIPPED') return 'skipped';
  return 'fail';
}

function parseCheckTimestamp(startedAt: string): number {
  if (typeof startedAt !== 'string') throw new RangeError('invalid-check-timestamp');
  // 允許純日期 YYYY-MM-DD（補零曆法有效）以相容既有日期格式，但拒絕 '2026-1-1' 與缺時區的日期時間。
  if (/^\d{4}-\d{2}-\d{2}$/.test(startedAt)) {
    const instant = parseIsoInstant(`${startedAt}T00:00:00Z`);
    if (instant === null) throw new RangeError('invalid-check-timestamp');
    return instant;
  }
  // Date.parse 會截掉毫秒以後的小數；超過三位且含非零數字就拒絕，避免新失敗被當成與舊成功同時。
  if (/\.\d{3}\d*[1-9]/.test(startedAt)) throw new RangeError('unsupported-check-timestamp-precision');
  const instant = parseIsoInstant(startedAt);
  if (instant === null) throw new RangeError('invalid-check-timestamp');
  return instant;
}

// 同時刻維持輸入最後一筆；同名有缺時間的結果就無法排序，不能猜測它是較舊的一筆。
// 嚴格 evaluator 仍檢查所有同名必要結果，不能偷偷換成只看最新而放行衝突證據。
export function latestChecksByName<T extends { name: string; startedAt: string | null }>(checks: readonly T[]): T[] {
  const latest = new Map<string, { check: T; time: number | null }>();
  for (const check of checks) {
    // 時區與小數精度會讓字串排序顛倒；無效時間或非字串（如 Date 物件）必須中止，避免丟掉可能失敗的證據。
    const time = check.startedAt === null ? null : parseCheckTimestamp(check.startedAt);
    const previous = latest.get(check.name);
    if (!previous) {
      latest.set(check.name, { check, time });
      continue;
    }
    // queued 重跑可以尚無 startedAt；直接丟掉它會讓舊成功遮住仍在等待的 CI。
    if (time === null || previous.time === null) throw new RangeError('ambiguous-check-timestamps');
    if (time >= previous.time) latest.set(check.name, { check, time });
  }
  return [...latest.values()].map(({ check }) => check).sort((a, b) => a.name.localeCompare(b.name));
}
