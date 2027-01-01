/*
檔案用途：對已合併 PR 歷史快照執行純函式風險審計；所在層：不做 I/O 的核心。
主要關聯：model.ts、policy.ts、gate.ts、github.ts、cli.ts、index.ts。
*/
import {
  ASCII_LOGIN_RE,
  assertOwnKeys,
  denseArray,
  hasInvisibleChars,
  InputError,
  isReviewLatchCheckName,
  object,
  parseSnapshot,
  type Review,
  type Snapshot,
} from './model.ts';
import { parsePolicy, type Policy } from './policy.ts';
import {
  currentReviewers,
  latestTrustedReviews,
  reviewTiePriority,
  reviewTimeInstant,
} from './gate.ts';

export const DEFAULT_HISTORY_LIMIT = 20;
export const MAX_HISTORY_LIMIT = 50;

export type HistoryFindingCode =
  | 'unreviewedHead'
  | 'staleReview'
  | 'changesRequested'
  | 'unresolvedThreads'
  | 'baseNotAllowed'
  | 'checkMissing'
  | 'checkFailed';

export type HistoryFinding = { code: HistoryFindingCode; detail?: string };

export type AuditedPullRequest = {
  number: number;
  head: string;
  baseBranch: string;
  author: string;
  clean: boolean;
  reviewers: string[];
  unresolvedThreads: number;
  unpinnedChecks: boolean;
  findings: HistoryFinding[];
};

export type HistorySummary = {
  totalMerged: number;
  cleanMerged: number;
  riskyMerged: number;
  unreviewedOrStale: number;
  changesRequested: number;
  unresolvedThreads: number;
  checkGaps: number;
  baseViolations: number;
  unpinnedCheckPrs: number;
};

export type HistoryAuditReport = {
  repository: string | null;
  mode: 'policy' | 'baseline';
  summary: HistorySummary;
  pullRequests: AuditedPullRequest[];
};

function validateMergedSnapshots(snapshotsInput: unknown): Snapshot[] {
  const raw = denseArray(snapshotsInput, 'snapshots');
  const snapshots = raw.map((item) => parseSnapshot(item));
  const seenNumbers = new Set<number>();
  let firstRepoLower: string | null = null;
  for (const s of snapshots) {
    // 歷史審計只應統計實際已合併的 PR；若混入 OPEN 或 CLOSED 會扭曲歷史交付風險比例。
    if (s.state !== 'MERGED') throw new InputError('historyState');
    if (seenNumbers.has(s.number)) throw new InputError('duplicatePr');
    seenNumbers.add(s.number);
    const repoLower = s.repository.toLowerCase();
    if (firstRepoLower === null) firstRepoLower = repoLower;
    else if (repoLower !== firstRepoLower) throw new InputError('repositoryMismatch');
  }
  return snapshots;
}

export function parseHistoryBundle(value: unknown): Snapshot[] {
  const v = object(value, 'historyBundle');
  assertOwnKeys(v, ['schemaVersion', 'snapshots'], 'historyBundle.keys');
  if (v.schemaVersion !== 1) throw new InputError('schemaVersion');
  return validateMergedSnapshots(v.snapshots);
}

function evaluateReviewCoverage(
  snapshot: Snapshot,
  policy: Policy | null,
): { reviewers: string[]; gapCode: 'staleReview' | 'unreviewedHead' | null } {
  const authorNorm = hasInvisibleChars(snapshot.author) ? null : snapshot.author.trim().toLowerCase();
  const baseChangeInstant = snapshot.lastBaseChange ? reviewTimeInstant(snapshot.lastBaseChange) : null;

  if (policy !== null) {
    const reviewers = currentReviewers(snapshot, policy);
    if (reviewers.length >= policy.review.minimum) {
      return { reviewers, gapCode: null };
    }
    const reviewerSet = new Set(reviewers);
    const latest = latestTrustedReviews(snapshot, policy);
    let hasStalePositive = false;
    for (const [login, entry] of latest.entries()) {
      if (reviewerSet.has(login)) continue;
      if (entry.review.state === 'APPROVED') { hasStalePositive = true; break; }
    }
    return { reviewers, gapCode: hasStalePositive ? 'staleReview' : 'unreviewedHead' };
  }

  // 在無設定檔（baseline）模式下沒有可信 bot 名單，只採計 GitHub 正式審查狀態（APPROVED／CHANGES_REQUESTED／DISMISSED），
  // 不採計一般 COMMENTED 文字標記，避免公開 repo 任意留言者偽造審查通過。
  const latestFormal = new Map<string, { review: Review; instant: number; priority: number }>();
  for (const r of snapshot.reviews) {
    if (!ASCII_LOGIN_RE.test(r.login)) continue;
    const login = r.login.toLowerCase();
    if (authorNorm === null || login === authorNorm) continue;
    if (r.state !== 'APPROVED' && r.state !== 'CHANGES_REQUESTED' && r.state !== 'DISMISSED') continue;
    const instant = reviewTimeInstant(r.at);
    if (!Number.isFinite(instant)) continue;
    const priority = reviewTiePriority(r.state);
    const prev = latestFormal.get(login);
    if (!prev || instant > prev.instant || (instant === prev.instant && priority >= prev.priority)) {
      latestFormal.set(login, { review: r, instant, priority });
    }
  }

  const reviewers: string[] = [];
  let hasStaleApproval = false;
  for (const [login, entry] of latestFormal.entries()) {
    if (entry.review.state !== 'APPROVED') continue;
    const freshCommit = entry.review.commit === snapshot.head;
    const afterBase = baseChangeInstant === null || (Number.isFinite(baseChangeInstant) && entry.instant > baseChangeInstant);
    if (freshCommit && afterBase) reviewers.push(login);
    else hasStaleApproval = true;
  }
  reviewers.sort();
  if (reviewers.length >= 1) return { reviewers, gapCode: null };
  return { reviewers, gapCode: hasStaleApproval ? 'staleReview' : 'unreviewedHead' };
}

function hasOutstandingChangesRequested(snapshot: Snapshot): boolean {
  const latest = new Map<string, { state: string; instant: number; priority: number }>();
  for (const r of snapshot.reviews) {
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
  return [...latest.values()].some((entry) => entry.state === 'CHANGES_REQUESTED');
}

export function auditHistory(snapshotsInput: readonly Snapshot[], policyInput?: Policy | null): HistoryAuditReport {
  const snapshots = validateMergedSnapshots(snapshotsInput);
  const policy = policyInput === undefined || policyInput === null ? null : parsePolicy(policyInput);

  const pullRequests: AuditedPullRequest[] = [];
  let cleanMerged = 0;
  let riskyMerged = 0;
  let unreviewedOrStale = 0;
  let changesRequestedCount = 0;
  let unresolvedThreadsPrs = 0;
  let checkGaps = 0;
  let baseViolations = 0;
  let unpinnedCheckPrs = 0;

  for (const snapshot of snapshots) {
    const findings: HistoryFinding[] = [];
    const { reviewers, gapCode } = evaluateReviewCoverage(snapshot, policy);
    if (gapCode !== null) findings.push({ code: gapCode });
    if (hasOutstandingChangesRequested(snapshot)) findings.push({ code: 'changesRequested' });

    const unresolvedCount = snapshot.threads.filter((t) => !t.resolved).length;
    if (unresolvedCount > 0) findings.push({ code: 'unresolvedThreads', detail: String(unresolvedCount) });

    if (policy !== null && !policy.baseBranches.includes(snapshot.baseBranch)) {
      findings.push({ code: 'baseNotAllowed', detail: snapshot.baseBranch });
    }

    if (policy !== null) {
      for (const required of policy.requiredChecks) {
        const found = snapshot.checks.filter((c) => c.name === required.name && (required.appId === null || required.appId === c.appId));
        if (!found.length) findings.push({ code: 'checkMissing', detail: required.name });
        else if (found.some((c) => c.state !== 'SUCCESS')) findings.push({ code: 'checkFailed', detail: required.name });
      }
    } else {
      const ciChecks = snapshot.checks.filter((c) => !isReviewLatchCheckName(c.name));
      if (ciChecks.length === 0) {
        findings.push({ code: 'checkMissing' });
      } else {
        const failedNames = [...new Set(ciChecks.filter((c) => c.state !== 'SUCCESS').map((c) => c.name))].sort();
        for (const name of failedNames) findings.push({ code: 'checkFailed', detail: name });
      }
    }

    // unpinnedChecks 僅作來源透明度提示，不在 baseline 或 policy 單獨構成阻擋，避免把既有 classic status repo 全部判紅。
    const unpinnedChecks = snapshot.checks.some((c) => c.appId === null && !isReviewLatchCheckName(c.name));
    const clean = findings.length === 0;
    if (clean) cleanMerged++;
    else riskyMerged++;

    if (findings.some((f) => f.code === 'unreviewedHead' || f.code === 'staleReview')) unreviewedOrStale++;
    if (findings.some((f) => f.code === 'changesRequested')) changesRequestedCount++;
    if (unresolvedCount > 0) unresolvedThreadsPrs++;
    if (findings.some((f) => f.code === 'checkMissing' || f.code === 'checkFailed')) checkGaps++;
    if (findings.some((f) => f.code === 'baseNotAllowed')) baseViolations++;
    if (unpinnedChecks) unpinnedCheckPrs++;

    pullRequests.push({
      number: snapshot.number,
      head: snapshot.head,
      baseBranch: snapshot.baseBranch,
      author: snapshot.author,
      clean,
      reviewers,
      unresolvedThreads: unresolvedCount,
      unpinnedChecks,
      findings,
    });
  }

  return {
    repository: snapshots[0]?.repository ?? null,
    mode: policy ? 'policy' : 'baseline',
    summary: {
      totalMerged: pullRequests.length,
      cleanMerged,
      riskyMerged,
      unreviewedOrStale,
      changesRequested: changesRequestedCount,
      unresolvedThreads: unresolvedThreadsPrs,
      checkGaps,
      baseViolations,
      unpinnedCheckPrs,
    },
    pullRequests,
  };
}
