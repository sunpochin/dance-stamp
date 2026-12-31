/*
檔案用途：集中純英文 CLI 訊息；所在層：呈現層；主要關聯：cli.ts、gate.ts、history.ts。
*/
import type { ReasonCode } from './gate.ts';
import type { HistoryFindingCode } from './history.ts';

const messages = {
  ready: 'Ready for the requested operation.',
  blocked: 'Blocked.',
  duplicateFlag: 'Duplicate flag provided',
  invalid: 'Invalid input',
  error: 'Operation failed',
  github: 'GitHub could not be read. Check gh authentication, network and repository permissions.',
  repoMismatch: 'Repository nameWithOwner does not match --repo (renamed or transferred); update --repo to the canonical repository',
  changed: 'The revision changed during verification. Inspect the PR before trying again.',
  closed: 'The PR is not open.',
  draft: 'The PR is a draft.',
  base: 'The target branch is not allowed.',
  release: 'This branch requires explicit release authorization (--release).',
  mergeable: 'GitHub has not confirmed conflict-free merging.',
  mergeState: 'GitHub merge readiness is not CLEAN.',
  checkMissing: 'A required check is missing or came from another app.',
  checkFailed: 'A required check has not succeeded.',
  reviewMissing: 'Not enough trusted reviews cover the current head after the last retarget.',
  changesRequested: 'A reviewer still requests changes.',
  threads: 'Unresolved review threads remain.',
  threadsIncomplete: 'Review thread evidence is incomplete.',
  dependents: 'Other open PRs depend on this branch; handle the stack before merging.',
  unreviewedHead: 'Merged head commit lacked qualifying review coverage.',
  staleReview: 'Commits were pushed or base changed after the last qualifying review.',
  unresolvedThreads: 'Merged with unresolved review threads.',
  baseNotAllowed: 'Merged into a branch outside policy baseBranches.',
  historyModePolicy: 'policy audit',
  historyModeBaseline: 'baseline audit',
  historySummary: 'Summary',
  historyTotal: 'merged',
  historyClean: 'clean',
  historyRisky: 'gaps',
  historyUnpinned: 'unpinned-checks',
  historyEmpty: 'No merged pull requests found to audit.',
  historyAllClean: 'All audited merged PRs had complete review, thread, and CI evidence.',
  historyGapsFound: 'Delivery evidence gaps detected in merged PR history.',
  help: [
    'ReviewLatch — strictly read-only PR delivery latch.',
    'Commands:',
    '  check --config FILE --snapshot FILE [--release] [--json]',
    '  status N --repo OWNER/REPO --config FILE [--release] [--json]',
    '  threads N --repo OWNER/REPO --config FILE [--json]',
    '  gate N --repo OWNER/REPO --config FILE [--json]',
    '  audit-history (--snapshots FILE | --repo OWNER/REPO [--limit N]) [--config FILE] [--json]',
    'Exit codes: 0 ready/clean, 1 blocked/gaps, 2 invalid input or API error.',
    'ReviewLatch never mutates GitHub. For an authorized merge after status exits 0:',
    '  gh pr merge <N> --repo OWNER/REPO --match-head-commit <FULL_40_CHAR_SHA>',
  ].join('\n'),
} satisfies Record<string | ReasonCode | HistoryFindingCode, string>;

export type MessageKey = keyof typeof messages;

export function listMessageKeys(): MessageKey[] {
  return Object.keys(messages) as MessageKey[];
}

export function hasMessageKey(key: string): key is MessageKey {
  return typeof key === 'string' && Object.hasOwn(messages, key);
}

export function text(key: MessageKey): string {
  // 阻擋原型鍵（__proto__ / constructor / toString），避免洩漏函式或回傳 undefined。
  if (typeof key !== 'string' || !Object.hasOwn(messages, key)) throw new RangeError('invalid-message-key');
  return messages[key];
}
