/*
檔案用途：提供可組合的 PR 狀態與討論檢查；所在層：不做 I/O 的核心。
主要關聯：gate.ts、index.ts、tests/unit/readiness.test.ts；不代表完整合併授權。
*/
import { hasInvisibleChars, isPlainObject } from './model.ts';
export type StateRule = { allow: readonly string[]; deny?: never } | { deny: readonly string[]; allow?: never };
export type PrState = { state: string; draft: boolean; baseBranch: string; mergeable: string; mergeState: string };
export type StatePolicy = {
  baseBranches: readonly string[];
  purpose?: 'merge' | 'review';
  mergeable?: StateRule;
  mergeState?: StateRule;
};
export type StateReason = { code: 'closed' | 'draft' | 'base' | 'mergeable' | 'mergeState'; detail?: string };

function isDenseStrings(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i) || typeof value[i] !== 'string') return false;
  }
  return true;
}

function rejected(value: string, rule: StateRule): boolean {
  // deny 只列出已知禁用狀態；缺少或夾帶隱形字元的狀態不是合法值，必須先擋下不完整證據。
  if (typeof value !== 'string' || !value.trim() || hasInvisibleChars(value)) return true;
  // 不可讓互相矛盾的規則或繼承自原型鏈的欄位因優先順序而放行；未經 TS 檢查的設定也要拒絕。
  if (!isPlainObject(rule)) return true;
  const allow = Object.hasOwn(rule, 'allow');
  if (allow === Object.hasOwn(rule, 'deny')) return true;
  const values = allow ? rule.allow : rule.deny;
  if (!isDenseStrings(values)) return true;
  return allow ? !values.includes(value) : values.includes(value);
}

// 預設拒絕未知狀態。deny 是既有系統遷移用的明示政策，不可誤當完整的安全閘門。
export function inspectPrState(pr: PrState, policy: StatePolicy): StateReason[] {
  const reasons: StateReason[] = [];
  if (pr.state !== 'OPEN') reasons.push({ code: 'closed' });
  if (pr.draft !== false) reasons.push({ code: 'draft' });
  // 若呼叫端傳入字串（如 'main-release'），.includes() 會誤做子字串匹配；必須確認是密集字串陣列。
  if (!isDenseStrings(policy.baseBranches) || !policy.baseBranches.includes(pr.baseBranch)) reasons.push({ code: 'base', detail: pr.baseBranch });
  if (policy.purpose !== 'review') {
    // 只為省略的政策補預設；JSON 明示的 null 是無效規則，不能當作未設定。
    if (rejected(pr.mergeable, policy.mergeable === undefined ? { allow: ['MERGEABLE'] } : policy.mergeable)) reasons.push({ code: 'mergeable', detail: pr.mergeable });
    if (rejected(pr.mergeState, policy.mergeState === undefined ? { allow: ['CLEAN'] } : policy.mergeState)) reasons.push({ code: 'mergeState', detail: pr.mergeState });
  }
  return reasons;
}

// 分頁不完整或計數無效都不能當作零條；呼叫端仍負責取得最新的完整證據。
export function inspectThreads(unresolved: number, complete: boolean): Array<{ code: 'threads' | 'threadsIncomplete'; detail?: string }> {
  const reasons: Array<{ code: 'threads' | 'threadsIncomplete'; detail?: string }> = [];
  if (complete !== true || !Number.isSafeInteger(unresolved) || unresolved < 0) reasons.push({ code: 'threadsIncomplete' });
  if (Number.isSafeInteger(unresolved) && unresolved > 0) reasons.push({ code: 'threads', detail: String(unresolved) });
  return reasons;
}
