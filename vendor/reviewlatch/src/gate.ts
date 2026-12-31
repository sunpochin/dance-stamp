/*
檔案用途：依審查版本、討論與 CI 決定是否放行；所在層：不做 I/O 的核心。
主要關聯：model.ts、policy.ts、tests/unit/gate.test.ts；來源脈絡見 NOTICE.md。
*/
import type { Review, Snapshot } from './model.ts';
import type { Policy, ReviewKind } from './policy.ts';
import { inspectPrState, inspectThreads } from './readiness.ts';

export type ReasonCode = 'closed' | 'draft' | 'base' | 'release' | 'mergeable' | 'mergeState' |
  'checkMissing' | 'checkFailed' | 'reviewMissing' | 'changesRequested' | 'threads' | 'threadsIncomplete' | 'dependents';
export type Reason = { code: ReasonCode; detail?: string };
export type Decision = { ready: boolean; reasons: Reason[]; reviewers: string[] };

// 從原閘門抽出：只認明確的 commit 證據，不把表情、空白追問或一般留言當成完整審查。
export function reviewedCommit(body: string): string | null {
  return /\*\*Reviewed commit:\*\*\s*`([0-9a-f]{7,40})`/i.exec(body)?.[1]?.toLowerCase() ?? null;
}

const CODEX_SUMMARY_MARKER = '<!-- codex-pull-request-review-summary -->';
const CODEX_SUMMARY_STATE_PATTERN = /^<!-- codex-review-state:v1 (\{[^\n]+\}) -->$/gm;
const CODEX_USAGE_LIMIT_PATTERN = /reached your Codex usage limits/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validIsoTime(value: string | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? new Date(time).toISOString() : null;
}

export function isCodexSummary(body: string): boolean {
  return body.includes('codex-pull-request-review-summary') || body.includes('codex-review-state:');
}

// 嚴格驗證 Codex v1 結構化摘要與 Code Review 列，未知格式、執行中、仍有未解決意見或用量受限時一律回傳 null（fail closed）。
export function completedCodexSummary(body: string): { sha: string; at: string } | null {
  if (!body.startsWith(`${CODEX_SUMMARY_MARKER}\n`) || CODEX_USAGE_LIMIT_PATTERN.test(body)) return null;
  if (body.split('codex-review-state:').length !== 2) return null;
  const states = [...body.matchAll(new RegExp(CODEX_SUMMARY_STATE_PATTERN, 'gm'))];
  if (states.length !== 1 || states[0]!.index !== CODEX_SUMMARY_MARKER.length + 1) return null;
  let state: unknown;
  try { state = JSON.parse(states[0]![1]!); } catch { return null; }
  if (!isPlainRecord(state) || !isPlainRecord(state.code_review)) return null;
  const review = state.code_review;
  if (
    review.status !== 'completed' ||
    typeof review.commit_sha !== 'string' ||
    !/^[0-9a-f]{40}$/i.test(review.commit_sha) ||
    typeof review.has_any_findings !== 'boolean' ||
    review.has_unresolved_findings !== false
  ) return null;
  const rows = body.split('\n').filter((line) => /^\|[^|]*\*\*Code Review\*\*[^|]*\|/.test(line));
  if (rows.length !== 1) return null;
  const cells = rows[0]!.split('|');
  const completed = /^\s*✅ \*\*Completed\*\* <relative-time datetime="([^"]+)">\1<\/relative-time>\s*$/.exec(cells[2] ?? '');
  const shortSha = /^\s*`([0-9a-f]{7,40})`\s*$/i.exec(cells[3] ?? '')?.[1];
  const at = validIsoTime(completed?.[1]);
  const fullSha = review.commit_sha.toLowerCase();
  if (!at || !shortSha || !fullSha.startsWith(shortSha.toLowerCase())) return null;
  return { sha: fullSha, at };
}

export function codexReviewedCommit(body: string): string | null {
  if (isCodexSummary(body)) return completedCodexSummary(body)?.sha ?? null;
  return reviewedCommit(body);
}

export const CODERABBIT_LOGIN = 'coderabbitai[bot]';
export const CODEX_LOGIN = 'chatgpt-codex-connector[bot]';

const CODERABBIT_FAILURE_RE =
  /<!--\s*This is an auto-generated comment:\s*(?:rate limited|skip review|review in progress) by coderabbit\.ai\s*-->|^ {0,3}#{1,3}\s*Review limit reached\b|Review skipped\b|Automatic review is disabled|review paused|incremental review skipped|(?:rate|review)\s+limit\s+(?:exceeded|reached)|(?:unable|could not|failed) to (?:complete|perform|generate) (?:the |this )?(?:code )?review/im;
const CODERABBIT_RISK_COVERAGE_RE = /<!--\s*final_review_risk_coverage:(\{[^\n]+\})\s*-->/g;

// 偵測 CodeRabbit 的限流、跳過或審查失敗標記；遇此訊號一律視為未完成審查（fail closed）。
export function isCodeRabbitFailure(body: string): boolean {
  return CODERABBIT_FAILURE_RE.test(body);
}

// 驗證 CodeRabbit 的結構化 final_review_risk_coverage 摘要，必須剛好一筆、kind 為 reviewed 且精確涵蓋預期 40 碼 HEAD SHA。
export function completedCodeRabbitSummary(body: string, expectedHead?: string): { sha: string } | null {
  if (isCodeRabbitFailure(body)) return null;
  const matches = [...body.matchAll(new RegExp(CODERABBIT_RISK_COVERAGE_RE, 'g'))];
  if (matches.length !== 1) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(matches[0]![1]!); } catch { return null; }
  if (!isPlainRecord(parsed)) return null;
  if (parsed.kind !== 'reviewed' || typeof parsed.coveredCommitId !== 'string' || !/^[0-9a-f]{40}$/i.test(parsed.coveredCommitId)) return null;
  const fullSha = parsed.coveredCommitId.toLowerCase();
  if (expectedHead !== undefined && fullSha !== expectedHead.toLowerCase()) return null;
  return { sha: fullSha };
}

// CodeRabbit 審查須綁定最新 HEAD、狀態有效且不含失敗標記；行內問題另由 unresolvedThreads === 0 閘門阻擋。
export function isValidCodeRabbitReview(review: Review, head: string): boolean {
  if (review.commit.toLowerCase() !== head.toLowerCase()) return false;
  if (review.state !== 'APPROVED' && review.state !== 'COMMENTED') return false;
  if (isCodeRabbitFailure(review.body)) return false;
  return completedCodeRabbitSummary(review.body, head) !== null || review.body.includes('<!-- coderabbit-ai-generated:v1 -->');
}

function isValidCodexReview(r: Review, head: string): boolean {
  const stated = codexReviewedCommit(r.body);
  return ['APPROVED', 'COMMENTED'].includes(r.state) && Boolean(stated && head.startsWith(stated));
}

function isValidReviewForPolicy(login: string, r: Review, head: string, kind: ReviewKind): boolean {
  switch (kind) {
    case 'approval':
      return r.state === 'APPROVED';
    case 'codex':
      return isValidCodexReview(r, head);
    case 'coderabbit':
      return login === CODERABBIT_LOGIN && isValidCodeRabbitReview(r, head);
    case 'any-bot':
      if (login === CODERABBIT_LOGIN) return isValidCodeRabbitReview(r, head);
      if (login === CODEX_LOGIN) return isValidCodexReview(r, head);
      return false;
  }
}

export function currentReviewers(snapshot: Snapshot, policy: Policy): string[] {
  const trusted = new Set(policy.review.logins);
  const latest = new Map<string, Review>();
  for (const r of [...snapshot.reviews].sort((a, b) => a.at.localeCompare(b.at))) {
    const login = r.login.toLowerCase();
    if (!trusted.has(login) || login === snapshot.author.toLowerCase()) continue;
    // 一般 COMMENTED 不撤銷人工 approval；bot 模式也略過不符合有效審查格式的留言，避免覆蓋既有合格紀錄。
    if (r.state === 'COMMENTED' && (policy.review.kind === 'approval' || !isValidReviewForPolicy(login, r, snapshot.head, policy.review.kind))) continue;
    latest.set(login, r);
  }
  return [...latest.entries()].filter(([login, r]) => {
    if (r.commit !== snapshot.head || (snapshot.lastBaseChange && r.at <= snapshot.lastBaseChange)) return false;
    return isValidReviewForPolicy(login, r, snapshot.head, policy.review.kind);
  }).map(([login]) => login).sort();
}
export function evaluate(snapshot: Snapshot, policy: Policy, options: { releaseAuthorized?: boolean; purpose?: 'merge' | 'review' } = {}): Decision {
  const reasons: Reason[] = [];
  const add = (code: ReasonCode, detail?: string) => reasons.push(detail ? { code, detail } : { code });
  const merging = options.purpose !== 'review';
  const stateReasons = inspectPrState(snapshot, { baseBranches: policy.baseBranches, purpose: options.purpose });
  reasons.push(...stateReasons.filter((r) => r.code !== 'mergeable' && r.code !== 'mergeState'));
  if (merging && policy.releaseBranches.includes(snapshot.baseBranch) && !options.releaseAuthorized) add('release', snapshot.baseBranch);
  // review status 若等待自己的 required check 變綠會形成死結；合併命令才檢查完整 CI／GitHub 狀態。
  reasons.push(...stateReasons.filter((r) => r.code === 'mergeable' || r.code === 'mergeState'));
  for (const required of merging ? policy.requiredChecks : []) {
    const found = snapshot.checks.filter((c) => c.name === required.name && (required.appId === null || required.appId === c.appId));
    if (!found.length) add('checkMissing', required.name);
    // skipped／neutral／未知都不代表必要測試成功；同名結果不一致也不猜。
    else if (found.some((c) => c.state !== 'SUCCESS')) add('checkFailed', required.name);
  }
  const latest = new Map<string, Review>();
  for (const r of [...snapshot.reviews].sort((a, b) => a.at.localeCompare(b.at))) {
    if (r.state !== 'COMMENTED') latest.set(r.login.toLowerCase(), r);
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
    a.head === b.head && a.base === b.base && a.baseBranch === b.baseBranch && a.headBranch === b.headBranch;
}
