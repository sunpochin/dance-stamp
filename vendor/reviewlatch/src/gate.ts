/*
檔案用途：依結構化 GitHub 審查版本、討論與 CI 決定是否放行；所在層：不做 I/O 的核心。
主要關聯：model.ts、policy.ts、readiness.ts、tests/unit/gate.test.ts；來源脈絡見 NOTICE.md。
*/
import { ASCII_LOGIN_RE, hasInvisibleChars, parseIsoInstant } from './model.ts';
import type { Review, Snapshot } from './model.ts';
import type { Policy } from './policy.ts';
import { inspectPrState, inspectThreads } from './readiness.ts';

export type ReasonCode = 'closed' | 'draft' | 'base' | 'release' | 'mergeable' | 'mergeState' |
  'checkMissing' | 'checkFailed' | 'reviewMissing' | 'changesRequested' | 'threads' | 'threadsIncomplete' | 'dependents';
export type Reason = { code: ReasonCode; detail?: string };
export type Decision = { ready: boolean; reasons: Reason[]; reviewers: string[] };

export function reviewTimeInstant(value: string): number {
  const parsed = parseIsoInstant(value, { allowSubMsNonZero: true });
  return parsed === null ? Number.NaN : parsed;
}

export function reviewTiePriority(state: string): number {
  // 同時刻衝突必須 fail closed：CHANGES_REQUESTED > DISMISSED > APPROVED。
  if (state === 'CHANGES_REQUESTED') return 3;
  if (state === 'DISMISSED') return 2;
  if (state === 'APPROVED') return 1;
  return 0;
}

export type LatestTrustedReview = {
  review: Review;
  instant: number;
  priority: number;
};

// 由 gate.ts 與 history.ts 共用同一份信任審查排序與過濾邏輯，避免線上門閂與歷史審計對新舊訊號判定漂移。
export function latestTrustedReviews(snapshot: Snapshot, policy: Policy): Map<string, LatestTrustedReview> {
  const trusted = new Set(policy.review.logins);
  const authorNorm = hasInvisibleChars(snapshot.author) ? null : snapshot.author.trim().toLowerCase();
  const latest = new Map<string, LatestTrustedReview>();
  for (const r of snapshot.reviews) {
    // 非 ASCII 帳號（如 Kelvin 符號）不可折疊成 ASCII 政策帳號。
    if (!ASCII_LOGIN_RE.test(r.login)) continue;
    const login = r.login.toLowerCase();
    if (!trusted.has(login) || authorNorm === null || login === authorNorm) continue;
    // 僅採計結構化的正式 GitHub 審查狀態；一般 COMMENTED 不滿足也不撤銷正式 approval。
    if (r.state !== 'APPROVED' && r.state !== 'CHANGES_REQUESTED' && r.state !== 'DISMISSED') continue;
    const instant = reviewTimeInstant(r.at);
    if (!Number.isFinite(instant)) continue;
    const priority = reviewTiePriority(r.state);
    const prev = latest.get(login);
    if (!prev || instant > prev.instant || (instant === prev.instant && priority >= prev.priority)) {
      latest.set(login, { review: r, instant, priority });
    }
  }
  return latest;
}

export function currentReviewers(snapshot: Snapshot, policy: Policy): string[] {
  const baseChangeInstant = snapshot.lastBaseChange ? reviewTimeInstant(snapshot.lastBaseChange) : null;
  return [...latestTrustedReviews(snapshot, policy).entries()].filter(([, entry]) => {
    const r = entry.review;
    if (r.state !== 'APPROVED' || r.commit !== snapshot.head) return false;
    if (baseChangeInstant !== null && (!Number.isFinite(baseChangeInstant) || entry.instant <= baseChangeInstant)) return false;
    return true;
  }).map(([login]) => login).sort();
}

export function evaluate(snapshot: Snapshot, policy: Policy, options: { releaseAuthorized?: boolean; purpose?: 'merge' | 'review' } = {}): Decision {
  const reasons: Reason[] = [];
  const add = (code: ReasonCode, detail?: string) => reasons.push(detail ? { code, detail } : { code });
  const merging = options.purpose !== 'review';
  const stateReasons = inspectPrState(snapshot, { baseBranches: policy.baseBranches, purpose: options.purpose });
  reasons.push(...stateReasons.filter((r) => r.code !== 'mergeable' && r.code !== 'mergeState'));
  if (merging && policy.releaseBranches.includes(snapshot.baseBranch) && options.releaseAuthorized !== true) add('release', snapshot.baseBranch);
  // review status 若等待自己的 required check 變綠會形成死結；合併命令才檢查完整 CI／GitHub 狀態。
  reasons.push(...stateReasons.filter((r) => r.code === 'mergeable' || r.code === 'mergeState'));
  for (const required of merging ? policy.requiredChecks : []) {
    const found = snapshot.checks.filter((c) => c.name === required.name && (required.appId === null || required.appId === c.appId));
    if (!found.length) add('checkMissing', required.name);
    // skipped／neutral／未知都不代表必要測試成功；同名結果不一致也不猜。
    else if (found.some((c) => c.state !== 'SUCCESS')) add('checkFailed', required.name);
  }
  const latest = new Map<string, { state: string; instant: number; priority: number }>();
  for (const r of snapshot.reviews) {
    // 只有明確的大寫狀態可推進審查狀態機；PENDING、小寫 pending 或未知狀態絕不可清除 CHANGES_REQUESTED。
    if (r.state !== 'APPROVED' && r.state !== 'DISMISSED' && r.state !== 'CHANGES_REQUESTED') continue;
    const instant = reviewTimeInstant(r.at);
    if (!Number.isFinite(instant)) continue;
    const key = ASCII_LOGIN_RE.test(r.login) ? r.login.toLowerCase() : r.login;
    const priority = reviewTiePriority(r.state);
    const prev = latest.get(key);
    if (!prev || instant > prev.instant || (instant === prev.instant && priority >= prev.priority)) {
      latest.set(key, { state: r.state, instant, priority });
    }
  }
  if ([...latest.values()].some((r) => r.state === 'CHANGES_REQUESTED')) add('changesRequested');
  const reviewers = currentReviewers(snapshot, policy);
  if (reviewers.length < policy.review.minimum) add('reviewMissing');
  const unresolved = snapshot.threads.filter((t) => !t.resolved);
  reasons.push(...inspectThreads(unresolved.length, true));
  // 第一版不自動改別張 PR 的 base，避免合併刪分支時關閉下游 PR。
  if (merging && snapshot.dependents.length) add('dependents', snapshot.dependents.join(', '));
  return { ready: reasons.length === 0, reasons, reviewers };
}

export function sameRevision(a: Snapshot, b: Snapshot): boolean {
  return a.repository.toLowerCase() === b.repository.toLowerCase() && a.number === b.number &&
    a.head === b.head && a.base === b.base && a.baseBranch === b.baseBranch &&
    a.headBranch === b.headBranch && a.lastBaseChange === b.lastBaseChange;
}
