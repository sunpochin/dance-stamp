/*
檔案用途：多模型獨立 PR 審查的純函式契約（payload 驗證、阻擋判定、停損決策、留言與行內 thread 組裝）；所在層：純決策。
主要關聯：review-post.ts、cli.ts、index.ts；不直接呼叫外部指令或讀寫檔案系統。
*/
import { InputError, sha } from './model.ts';

export type ReviewSeverity = 'P0' | 'P1' | 'P2' | 'P3';
export type ReviewerContext = 'clean-subagent' | 'workflow-agent';
export type ThreadSide = 'RIGHT' | 'LEFT';

export type ReviewFinding = {
  severity: ReviewSeverity;
  impactClass: boolean;
  path: string;
  line?: number;
  side?: ThreadSide;
  title: string;
  detail: string;
  suggestedFix: string;
};

export type ReviewRoundPayload = {
  prNumber: number;
  round: number;
  maxRounds: number;
  headSha: string;
  baseRef: string;
  mergeBaseSha: string;
  reviewerModel: string;
  implementerModel: string;
  reviewerContext: ReviewerContext;
  checkedAreas: string[];
  verificationCommands: string[];
  limitations: string[];
  findings: ReviewFinding[];
  previousCommentUrl?: string;
  highRiskNotice?: boolean;
  disputedCount?: number;
  headAdvanced?: boolean;
};

export type LoopAction = 'clean' | 'fix_and_continue' | 'stop_loss' | 'needs_owner_decision';
export type NextFixerRole = 'none' | 'implementer' | 'escalated';

export type LoopStopDecision = {
  action: LoopAction;
  reason: string;
  p0Count: number;
  p1Count: number;
  p2Count: number;
  p3Count: number;
  blockingCount: number;
  nextFixerRole: NextFixerRole;
};

export type AgyReviewReceiptV1 = {
  round: number;
  head_sha: string;
  base_ref: string;
  merge_base_sha: string;
  reviewer_model: string;
  p0: number;
  p1: number;
  blocking: number;
  status: LoopAction;
};

// 最多 3 輪停損上限，避免自動審查與修正之間無止盡重開 commit。
export const MAX_AGY_REVIEW_ROUNDS = 3;

// 禁止在獨立審查留言中提及外部 bot 觸發字樣，避免意外消耗額外額度。
export const CODEX_MENTION_PATTERN = /@codex\b/i;

const VALID_SEVERITIES: ReadonlySet<string> = new Set(['P0', 'P1', 'P2', 'P3']);
const VALID_CONTEXTS: ReadonlySet<string> = new Set(['clean-subagent', 'workflow-agent']);
const VALID_SIDES: ReadonlySet<string> = new Set(['RIGHT', 'LEFT']);

export function assertNoCodexMention(text: string, fieldName: string): void {
  if (CODEX_MENTION_PATTERN.test(text)) {
    throw new InputError(`codexMention:${fieldName}`);
  }
}

export function isBlockingFinding(finding: ReviewFinding): boolean {
  return finding.severity === 'P0' || finding.severity === 'P1' || finding.impactClass;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new InputError(fieldName);
  }
  const trimmed = value.trim();
  assertNoCodexMention(trimmed, fieldName);
  return trimmed;
}

function requireStringArray(value: unknown, fieldName: string): string[] {
  if (!Array.isArray(value)) throw new InputError(fieldName);
  return value.map((item, index) => requireNonEmptyString(item, `${fieldName}[${index}]`));
}

function requirePositiveInteger(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new InputError(fieldName);
  }
  return value;
}

function validateFinding(raw: unknown, index: number): ReviewFinding {
  if (!isPlainObject(raw)) throw new InputError(`findings[${index}]`);
  const severity = raw.severity;
  if (typeof severity !== 'string' || !VALID_SEVERITIES.has(severity)) {
    throw new InputError(`findings[${index}].severity`);
  }
  if (typeof raw.impactClass !== 'boolean') {
    throw new InputError(`findings[${index}].impactClass`);
  }
  const path = requireNonEmptyString(raw.path, `findings[${index}].path`);
  // 拒絕絕對路徑與跨目錄跳脫，確保行內 thread 路徑對應 repo 相對檔名。
  if (path.startsWith('/') || path.split(/[\\/]/).includes('..')) {
    throw new InputError(`findings[${index}].path`);
  }

  let line: number | undefined;
  if (raw.line !== undefined) {
    line = requirePositiveInteger(raw.line, `findings[${index}].line`);
  }

  let side: ThreadSide | undefined;
  if (raw.side !== undefined) {
    if (typeof raw.side !== 'string' || !VALID_SIDES.has(raw.side)) {
      throw new InputError(`findings[${index}].side`);
    }
    side = raw.side as ThreadSide;
  }

  return {
    severity: severity as ReviewSeverity,
    impactClass: raw.impactClass,
    path,
    ...(line !== undefined ? { line } : {}),
    ...(side !== undefined ? { side } : {}),
    title: requireNonEmptyString(raw.title, `findings[${index}].title`),
    detail: requireNonEmptyString(raw.detail, `findings[${index}].detail`),
    suggestedFix: requireNonEmptyString(raw.suggestedFix, `findings[${index}].suggestedFix`),
  };
}

export function validateReviewPayload(raw: unknown): ReviewRoundPayload {
  if (!isPlainObject(raw)) throw new InputError('payload');

  const prNumber = requirePositiveInteger(raw.prNumber, 'prNumber');
  const maxRounds = requirePositiveInteger(raw.maxRounds, 'maxRounds');
  if (maxRounds > MAX_AGY_REVIEW_ROUNDS) throw new InputError('maxRounds');
  const round = requirePositiveInteger(raw.round, 'round');
  if (round > maxRounds) throw new InputError('round');

  const headSha = sha(raw.headSha, 'headSha');
  const mergeBaseSha = sha(raw.mergeBaseSha, 'mergeBaseSha');
  const baseRef = requireNonEmptyString(raw.baseRef, 'baseRef');
  const reviewerModel = requireNonEmptyString(raw.reviewerModel, 'reviewerModel');
  const implementerModel = requireNonEmptyString(raw.implementerModel, 'implementerModel');

  if (typeof raw.reviewerContext !== 'string' || !VALID_CONTEXTS.has(raw.reviewerContext)) {
    throw new InputError('reviewerContext');
  }

  const checkedAreas = requireStringArray(raw.checkedAreas, 'checkedAreas');
  const verificationCommands = requireStringArray(raw.verificationCommands, 'verificationCommands');
  const limitations = requireStringArray(raw.limitations, 'limitations');
  if (!Array.isArray(raw.findings)) throw new InputError('findings');
  const findings = raw.findings.map((item, index) => validateFinding(item, index));

  let previousCommentUrl: string | undefined;
  if (raw.previousCommentUrl !== undefined) {
    if (round === 1) throw new InputError('previousCommentUrl');
    const urlText = requireNonEmptyString(raw.previousCommentUrl, 'previousCommentUrl');
    if (/[\s()<>[\]{}"'\\]/.test(urlText)) throw new InputError('previousCommentUrl');
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(urlText);
    } catch {
      throw new InputError('previousCommentUrl');
    }
    if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname) throw new InputError('previousCommentUrl');
    previousCommentUrl = parsedUrl.toString();
  }

  let highRiskNotice: boolean | undefined;
  if (raw.highRiskNotice !== undefined) {
    if (typeof raw.highRiskNotice !== 'boolean') throw new InputError('highRiskNotice');
    highRiskNotice = raw.highRiskNotice;
  }

  let disputedCount: number | undefined;
  if (raw.disputedCount !== undefined) {
    if (typeof raw.disputedCount !== 'number' || !Number.isInteger(raw.disputedCount) || raw.disputedCount < 0) {
      throw new InputError('disputedCount');
    }
    disputedCount = raw.disputedCount;
  }

  let headAdvanced: boolean | undefined;
  if (raw.headAdvanced !== undefined) {
    if (typeof raw.headAdvanced !== 'boolean') throw new InputError('headAdvanced');
    headAdvanced = raw.headAdvanced;
  }

  return {
    prNumber,
    round,
    maxRounds,
    headSha,
    baseRef,
    mergeBaseSha,
    reviewerModel,
    implementerModel,
    reviewerContext: raw.reviewerContext as ReviewerContext,
    checkedAreas,
    verificationCommands,
    limitations,
    findings,
    ...(previousCommentUrl !== undefined ? { previousCommentUrl } : {}),
    ...(highRiskNotice !== undefined ? { highRiskNotice } : {}),
    ...(disputedCount !== undefined ? { disputedCount } : {}),
    ...(headAdvanced !== undefined ? { headAdvanced } : {}),
  };
}

export function evaluateRoundDecision(input: {
  round: number;
  maxRounds: number;
  findings: ReviewFinding[];
  disputedCount?: number;
  headAdvanced?: boolean;
}): LoopStopDecision {
  let p0Count = 0;
  let p1Count = 0;
  let p2Count = 0;
  let p3Count = 0;
  let blockingCount = 0;

  for (const finding of input.findings) {
    if (finding.severity === 'P0') p0Count += 1;
    else if (finding.severity === 'P1') p1Count += 1;
    else if (finding.severity === 'P2') p2Count += 1;
    else p3Count += 1;
    if (isBlockingFinding(finding)) blockingCount += 1;
  }

  if ((input.disputedCount ?? 0) > 0 || input.headAdvanced === false) {
    return {
      action: 'needs_owner_decision',
      reason: input.headAdvanced === false
        ? 'The fix round did not advance HEAD; owner confirmation required.'
        : 'Disputed findings remain; owner confirmation required.',
      p0Count,
      p1Count,
      p2Count,
      p3Count,
      blockingCount,
      nextFixerRole: 'none',
    };
  }

  if (blockingCount === 0) {
    return {
      action: 'clean',
      reason: 'No P0, P1, or impact-class blocking findings remain.',
      p0Count,
      p1Count,
      p2Count,
      p3Count,
      blockingCount,
      nextFixerRole: 'none',
    };
  }

  const effectiveCap = Math.min(input.maxRounds, MAX_AGY_REVIEW_ROUNDS);
  if (input.round >= effectiveCap) {
    return {
      action: 'stop_loss',
      reason: `Stop-loss reached at round ${input.round}/${effectiveCap} with ${blockingCount} blocking finding(s).`,
      p0Count,
      p1Count,
      p2Count,
      p3Count,
      blockingCount,
      nextFixerRole: 'none',
    };
  }

  // 第 2 輪起仍須修正時升階至更高推理模型，避免同模型原地打轉。
  const nextFixerRole: NextFixerRole = input.round >= 2 ? 'escalated' : 'implementer';
  return {
    action: 'fix_and_continue',
    reason: `${blockingCount} blocking finding(s) remain; route to ${nextFixerRole} fixer.`,
    p0Count,
    p1Count,
    p2Count,
    p3Count,
    blockingCount,
    nextFixerRole,
  };
}

export function formatPrSummaryComment(payload: ReviewRoundPayload): string {
  const decision = evaluateRoundDecision({
    round: payload.round,
    maxRounds: payload.maxRounds,
    findings: payload.findings,
    disputedCount: payload.disputedCount,
    headAdvanced: payload.headAdvanced,
  });
  const shortHead = payload.headSha.slice(0, 7);
  const shortMergeBase = payload.mergeBaseSha.slice(0, 7);

  const lines: string[] = [];
  lines.push(`## AGY Independent PR Review — Round ${payload.round}/${payload.maxRounds} (\`${shortHead}\`)`);
  if (payload.previousCommentUrl) {
    lines.push('');
    lines.push(`Previous round: [Round ${payload.round - 1}](${payload.previousCommentUrl})`);
  }

  lines.push('');
  lines.push('### 1. Reviewers');
  lines.push(`- **Reviewer**: \`${payload.reviewerModel}\` (${payload.reviewerContext})`);
  lines.push(`- **Implementer**: \`${payload.implementerModel}\``);
  if (payload.highRiskNotice) {
    lines.push('- **High-risk notice**: Local independent review; existing high-risk repository review rules still apply.');
  }

  lines.push('');
  lines.push('### 2. Scope');
  lines.push(`- **Revision**: \`${payload.headSha}\` against \`${payload.baseRef}\` (merge-base \`${shortMergeBase}\` / \`${payload.mergeBaseSha}\`)`);
  lines.push(`- **Checked areas**: ${payload.checkedAreas.length > 0 ? payload.checkedAreas.join(', ') : 'unspecified'}`);

  lines.push('');
  lines.push('### 3. Findings');
  lines.push(`- **Summary**: P0=${decision.p0Count}, P1=${decision.p1Count}, P2=${decision.p2Count}, P3=${decision.p3Count} (blocking=${decision.blockingCount})`);
  if (payload.findings.length === 0) {
    lines.push('- No findings.');
  } else {
    for (const finding of payload.findings) {
      const location = finding.line ? `\`${finding.path}:${finding.line}\`` : `\`${finding.path}\``;
      const blockLabel = isBlockingFinding(finding) ? 'blocking' : 'non-blocking';
      lines.push(`- **[${finding.severity}] ${finding.title}** (${blockLabel}) — ${location}`);
      lines.push(`  - Detail: ${finding.detail}`);
      lines.push(`  - Suggested fix: ${finding.suggestedFix}`);
    }
  }

  lines.push('');
  lines.push('### 4. Verification');
  if (payload.verificationCommands.length === 0) {
    lines.push('- Static diff review only');
  } else {
    for (const command of payload.verificationCommands) {
      lines.push(`- \`${command}\``);
    }
  }

  lines.push('');
  lines.push('### 5. Limitations & Next Step');
  if (payload.limitations.length === 0) {
    lines.push('- None noted');
  } else {
    for (const limitation of payload.limitations) {
      lines.push(`- ${limitation}`);
    }
  }
  lines.push(`- **Decision (${decision.action})**: ${decision.reason}`);

  const receipt: AgyReviewReceiptV1 = {
    round: payload.round,
    head_sha: payload.headSha,
    base_ref: payload.baseRef,
    merge_base_sha: payload.mergeBaseSha,
    reviewer_model: payload.reviewerModel,
    p0: decision.p0Count,
    p1: decision.p1Count,
    blocking: decision.blockingCount,
    status: decision.action,
  };
  lines.push('');
  lines.push(`<!-- agy-review-state:v1 ${JSON.stringify(receipt)} -->`);

  const output = lines.join('\n');
  assertNoCodexMention(output, 'summaryComment');
  return output;
}

export function formatInlineThreadBody(
  finding: ReviewFinding,
  meta: { round: number; reviewerModel: string },
): string {
  const impactText = finding.impactClass ? 'impact-class' : 'standard';
  const lines = [
    `**[${finding.severity}] ${finding.title}**`,
    '',
    `- Source: AGY Independent Review Round ${meta.round} (\`${meta.reviewerModel}\`) | Class: ${impactText}`,
    `- Detail: ${finding.detail}`,
    `- Suggested fix: ${finding.suggestedFix}`,
  ];
  const output = lines.join('\n');
  assertNoCodexMention(output, 'inlineThreadBody');
  return output;
}

export function buildInlineThreadApiArgs(
  repo: { owner: string; name: string },
  payload: ReviewRoundPayload,
  finding: ReviewFinding,
  bodyFilePath: string,
  forceFileLevel = false,
): string[] {
  const baseArgs = [
    `repos/${repo.owner}/${repo.name}/pulls/${payload.prNumber}/comments`,
    '--method',
    'POST',
    '-F',
    `body=@${bodyFilePath}`,
    '-f',
    `commit_id=${payload.headSha}`,
    '-f',
    `path=${finding.path}`,
  ];
  if (finding.line !== undefined && !forceFileLevel) {
    return [...baseArgs, '-F', `line=${finding.line}`, '-f', `side=${finding.side ?? 'RIGHT'}`];
  }
  return [...baseArgs, '-f', 'subject_type=file'];
}
