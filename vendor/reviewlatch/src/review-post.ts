/*
檔案用途：將獨立多模型 PR 審查結果寫入 GitHub（預設 dry-run，須明確帶 --execute 才寫入）；所在層：寫入邊界。
主要關聯：review-loop.ts、github.ts、cli.ts；使用暫存 --body-file 與參數陣列呼叫 gh api，不經過 shell。
*/
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OperationError, type Runner } from './github.ts';
import { object, repository } from './model.ts';
import {
  buildInlineThreadApiArgs,
  evaluateRoundDecision,
  formatInlineThreadBody,
  formatPrSummaryComment,
  isBlockingFinding,
  type LoopStopDecision,
  type ReviewRoundPayload,
} from './review-loop.ts';

export type ReviewPostResult = {
  dryRun: boolean;
  repository: string;
  prNumber: number;
  headSha: string;
  round: number;
  decision: LoopStopDecision;
  summaryMarkdown: string;
  summaryUrl: string | null;
  blockingFindingsCount: number;
  nonBlockingFindingsCount: number;
  postedThreads: Array<{ path: string; line: number | null; level: 'line' | 'file'; url: string | null }>;
  failedThreads: Array<{ path: string; line: number | null; error: string }>;
};

export function postReviewRound(
  run: Runner,
  repoSlug: string,
  payload: ReviewRoundPayload,
  options: { execute: boolean },
): ReviewPostResult {
  const fullRepo = repository(repoSlug);
  const [owner, name] = fullRepo.split('/') as [string, string];
  const decision = evaluateRoundDecision({
    round: payload.round,
    maxRounds: payload.maxRounds,
    findings: payload.findings,
    disputedCount: payload.disputedCount,
    headAdvanced: payload.headAdvanced,
  });
  const summaryMarkdown = formatPrSummaryComment(payload);
  const blockingFindings = payload.findings.filter(isBlockingFinding);
  const nonBlockingFindingsCount = payload.findings.length - blockingFindings.length;

  if (!options.execute) {
    return {
      dryRun: true,
      repository: fullRepo,
      prNumber: payload.prNumber,
      headSha: payload.headSha,
      round: payload.round,
      decision,
      summaryMarkdown,
      summaryUrl: null,
      blockingFindingsCount: blockingFindings.length,
      nonBlockingFindingsCount,
      postedThreads: [],
      failedThreads: [],
    };
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'reviewlatch-post-'));
  try {
    const summaryPath = join(tempDir, 'summary.md');
    writeFileSync(summaryPath, summaryMarkdown, 'utf8');
    // 使用 GitHub issues/comments REST API，確保回傳標準 JSON 並相容 runGh 與測試替身。
    const summaryResp = object(
      run([`repos/${owner}/${name}/issues/${payload.prNumber}/comments`, '--method', 'POST', '-F', `body=@${summaryPath}`]),
      'issueComment',
    );
    const summaryUrl = typeof summaryResp.html_url === 'string' ? summaryResp.html_url : null;

    const postedThreads: ReviewPostResult['postedThreads'] = [];
    const failedThreads: ReviewPostResult['failedThreads'] = [];

    for (const [index, finding] of blockingFindings.entries()) {
      const body = formatInlineThreadBody(finding, { round: payload.round, reviewerModel: payload.reviewerModel });
      const bodyPath = join(tempDir, `thread-${index}.md`);
      writeFileSync(bodyPath, body, 'utf8');

      let level: 'line' | 'file' = finding.line !== undefined ? 'line' : 'file';
      try {
        const resp = object(run(buildInlineThreadApiArgs({ owner, name }, payload, finding, bodyPath, false)), 'reviewComment');
        postedThreads.push({
          path: finding.path,
          line: finding.line ?? null,
          level,
          url: typeof resp.html_url === 'string' ? resp.html_url : null,
        });
      } catch (lineError) {
        // 僅在確認 GitHub 明確因 422 行號／hunk 驗證拒絕時，才降級為檔案層級 thread；逾時或不明失敗必須 fail closed 停在 failedThreads。
        if (finding.line !== undefined && lineError instanceof OperationError && lineError.invalidLine) {
          level = 'file';
          try {
            const resp = object(run(buildInlineThreadApiArgs({ owner, name }, payload, finding, bodyPath, true)), 'reviewComment');
            postedThreads.push({
              path: finding.path,
              line: null,
              level,
              url: typeof resp.html_url === 'string' ? resp.html_url : null,
            });
            continue;
          } catch (fileError) {
            failedThreads.push({
              path: finding.path,
              line: finding.line ?? null,
              error: fileError instanceof Error ? fileError.message : String(fileError),
            });
            continue;
          }
        }
        failedThreads.push({
          path: finding.path,
          line: finding.line ?? null,
          error: lineError instanceof Error ? lineError.message : String(lineError),
        });
      }
    }

    return {
      dryRun: false,
      repository: fullRepo,
      prNumber: payload.prNumber,
      headSha: payload.headSha,
      round: payload.round,
      decision,
      summaryMarkdown,
      summaryUrl,
      blockingFindingsCount: blockingFindings.length,
      nonBlockingFindingsCount,
      postedThreads,
      failedThreads,
    };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
