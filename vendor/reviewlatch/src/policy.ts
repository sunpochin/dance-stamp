/*
檔案用途：把專案政策與通用判斷分離；所在層：設定邊界。
主要關聯：gate.ts、reviewlatch.json、docs/configuration.md。
*/
import { array, ASCII_LOGIN_RE, assertOwnKeys, InputError, integer, isReviewLatchCheckName, nonBlankString, object } from './model.ts';

export type ReviewKind = 'approval';
// 僅允許結構化的正式 GitHub 審查（approval），移除脆性 bot 純文字解析模式。
function parseReviewKind(value: unknown): ReviewKind | null {
  return value === 'approval' ? 'approval' : null;
}

export type Policy = {
  schemaVersion: 1;
  baseBranches: string[];
  releaseBranches: string[];
  requiredChecks: { name: string; appId: number | null }[];
  review: { kind: ReviewKind; logins: string[]; minimum: number };
};
function strings(value: unknown, field: string): string[] {
  const result = array(value, field).map((v) => nonBlankString(v, field));
  if (new Set(result).size !== result.length) throw new InputError(field);
  return result;
}
function keys(value: Record<string, unknown>, allowed: string[], field: string): void {
  // 設定打錯字、多餘欄位或 own __proto__ 都應停止，不能把拼錯的安全條件默默忽略。
  assertOwnKeys(value, allowed, field);
}
export function parsePolicy(value: unknown): Policy {
  const v = object(value, 'policy');
  keys(v, ['schemaVersion', 'baseBranches', 'releaseBranches', 'requiredChecks', 'review'], 'policy.keys');
  if (v.schemaVersion !== 1) throw new InputError('policy.schemaVersion');
  const baseBranches = strings(v.baseBranches, 'baseBranches');
  const releaseBranches = strings(v.releaseBranches, 'releaseBranches');
  if (!baseBranches.length || releaseBranches.some((b) => !baseBranches.includes(b))) throw new InputError('baseBranches');
  const seenChecks = new Set<string>();
  const requiredChecks = array(v.requiredChecks, 'requiredChecks').map((item) => {
    const c = object(item, 'requiredCheck');
    keys(c, ['name', 'appId'], 'requiredCheck.keys');
    const name = nonBlankString(c.name, 'requiredCheck.name');
    if (isReviewLatchCheckName(name)) throw new InputError('requiredCheck.recursion');
    const appId = c.appId === null ? null : integer(c.appId, 'requiredCheck.appId');
    const dedupKey = `${name}\0${appId ?? 'null'}`;
    if (seenChecks.has(dedupKey)) throw new InputError('requiredChecks');
    seenChecks.add(dedupKey);
    return { name, appId };
  });
  if (!requiredChecks.length) throw new InputError('requiredChecks');
  const r = object(v.review, 'review');
  keys(r, ['kind', 'logins', 'minimum'], 'review.keys');
  const kind = parseReviewKind(r.kind);
  if (kind === null) throw new InputError('review.kind');
  const rawLogins = strings(r.logins, 'review.logins');
  // 必須先驗證純 ASCII 字元再轉小寫（同時容許大小寫 [BOT] 後綴），防止 U+212A (Kelvin 符號) 折疊成 'k' 繞過檢查。
  if (rawLogins.some((login) => !ASCII_LOGIN_RE.test(login))) throw new InputError('review.logins');
  const logins = rawLogins.map((login) => login.toLowerCase());
  if (new Set(logins).size !== logins.length) throw new InputError('review.logins');
  const minimum = integer(r.minimum, 'review.minimum', 0);
  // 禁止在 minimum 為 0（單人維護者模式）時仍列出 logins，避免誤以為有審核門檻卻實際關閉。
  if (minimum === 0 && logins.length > 0) throw new InputError('review.logins');
  if (minimum > logins.length) throw new InputError('review.minimum');
  return { schemaVersion: 1, baseBranches, releaseBranches, requiredChecks,
    review: { kind, logins, minimum } };
}
