/*
檔案用途：PR review threads 的顯式結案與回覆（嚴格遵循先 resolve 後 REST reply 順序與預設 dry-run）；所在層：寫入邊界。
主要關聯：github.ts、cli.ts、review-loop.ts；絕不自動結案未指定項目。
*/
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OperationError, type Runner } from './github.ts';
import { array, boolean, InputError, integer, object, repository, string } from './model.ts';
import { assertNoCodexMention } from './review-loop.ts';

export type DetailedThread = {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  firstCommentId: number | null;
};

export type ThreadMutationResult = {
  dryRun: boolean;
  repository: string;
  prNumber: number;
  resolved: string[];
  replied: Array<{ id: string; url: string | null }>;
  pendingReplyIds: string[];
};

export function validateReplyBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) throw new InputError('reply');
  if (trimmed.length > 65_536) throw new InputError('reply');
  assertNoCodexMention(trimmed, 'reply');
  return trimmed;
}

export function selectThreadTargets(
  threads: DetailedThread[],
  requestedIds: string[],
): { targets: DetailedThread[]; missing: string[] } {
  const uniqueIds = [...new Set(requestedIds.map((id) => id.trim()).filter(Boolean))];
  if (!uniqueIds.length) throw new InputError('threadIds');
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const targets: DetailedThread[] = [];
  const missing: string[] = [];
  for (const id of uniqueIds) {
    const found = byId.get(id);
    if (found) targets.push(found);
    else missing.push(id);
  }
  return { targets, missing };
}

const DETAILED_THREADS_QUERY = `query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor} nodes{id isResolved isOutdated path line comments(first:1){nodes{databaseId}}}}}}}`;

export function fetchDetailedThreads(run: Runner, repoSlug: string, prNumber: number): DetailedThread[] {
  const [owner, name] = repository(repoSlug).split('/') as [string, string];
  const number = integer(prNumber, 'number');
  const seen = new Set<string>();
  const threads: DetailedThread[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < 100; page++) {
    const args = ['graphql', '-f', `query=${DETAILED_THREADS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`];
    if (cursor) args.push('-f', `cursor=${cursor}`);
    const resp = object(run(args), 'graphql');
    if (resp.errors) throw new OperationError('github');
    const data = object(resp.data, 'graphql.data');
    const prRaw = object(data.repository, 'repository').pullRequest;
    if (!prRaw || typeof prRaw !== 'object') throw new OperationError('github');
    const conn = object(object(prRaw, 'pullRequest').reviewThreads, 'reviewThreads');
    const nodes = array(conn.nodes, 'nodes');
    for (const rawNode of nodes) {
      const n = object(rawNode, 'thread');
      const comments = object(n.comments, 'comments');
      const commentNodes = array(comments.nodes, 'commentNodes');
      const firstComment = commentNodes[0] ? object(commentNodes[0], 'firstComment') : null;
      threads.push({
        id: string(n.id, 'thread.id'),
        isResolved: boolean(n.isResolved, 'thread.isResolved'),
        isOutdated: typeof n.isOutdated === 'boolean' ? n.isOutdated : false,
        path: string(n.path, 'thread.path'),
        line: typeof n.line === 'number' && Number.isSafeInteger(n.line) ? n.line : null,
        firstCommentId: firstComment && typeof firstComment.databaseId === 'number' && Number.isSafeInteger(firstComment.databaseId)
          ? firstComment.databaseId
          : null,
      });
    }
    const info = object(conn.pageInfo, 'pageInfo');
    if (info.hasNextPage === false) return threads;
    if (info.hasNextPage !== true || typeof info.endCursor !== 'string' || !info.endCursor || seen.has(info.endCursor)) {
      throw new OperationError('github');
    }
    cursor = info.endCursor;
    seen.add(cursor);
  }
  throw new OperationError('github');
}

const RESOLVE_MUTATION = 'mutation($threadId:ID!){resolveReviewThread(input:{threadId:$threadId}){thread{id isResolved}}}';

export function mutateReviewThreads(
  run: Runner,
  repoSlug: string,
  prNumber: number,
  options: {
    resolveIds: string[];
    replyIds: string[];
    replyBody?: string;
    execute: boolean;
  },
): ThreadMutationResult {
  const fullRepo = repository(repoSlug);
  const [owner, name] = fullRepo.split('/') as [string, string];
  const number = integer(prNumber, 'number');
  const validatedReply = options.replyBody !== undefined ? validateReplyBody(options.replyBody) : undefined;
  if (options.replyIds.length > 0 && validatedReply === undefined) throw new InputError('reply');

  const allRequestedIds = [...new Set([...options.resolveIds, ...options.replyIds])];
  if (!allRequestedIds.length) throw new InputError('threadIds');

  const threads = fetchDetailedThreads(run, fullRepo, number);
  const { targets: resolveTargets, missing: missingResolve } = options.resolveIds.length
    ? selectThreadTargets(threads, options.resolveIds)
    : { targets: [], missing: [] };
  const { targets: replyTargets, missing: missingReply } = options.replyIds.length
    ? selectThreadTargets(threads, options.replyIds)
    : { targets: [], missing: [] };
  const missing = [...new Set([...missingResolve, ...missingReply])];
  if (missing.length) {
    throw new InputError(`threadNotFound:${missing.join(',')}`);
  }
  for (const t of replyTargets) {
    if (t.firstCommentId === null) throw new InputError(`threadCommentMissing:${t.id}`);
  }

  const toResolve = resolveTargets.filter((t) => !t.isResolved);

  if (!options.execute) {
    return {
      dryRun: true,
      repository: fullRepo,
      prNumber: number,
      resolved: toResolve.map((t) => t.id),
      replied: [],
      pendingReplyIds: replyTargets.map((t) => t.id),
    };
  }

  // 結案順序不可逆轉：先 resolveReviewThread 全部未結案目標，再以 REST replies 觸發遠端閘門重評。
  const resolved: string[] = [];
  for (const thread of toResolve) {
    const resp = object(
      run(['graphql', '-f', `query=${RESOLVE_MUTATION}`, '-f', `threadId=${thread.id}`]),
      'resolveThread',
    );
    if (resp.errors) throw new OperationError('github');
    // 必須確認 GraphQL 回傳 data.resolveReviewThread.thread 帶回相同 id 且 isResolved === true，缺證據時不可繼續發送 reply。
    const data = resp.data as Record<string, unknown> | undefined;
    const resolvePayload = data && typeof data === 'object' ? (data.resolveReviewThread as Record<string, unknown> | undefined) : undefined;
    const resolvedThread = resolvePayload && typeof resolvePayload === 'object' ? (resolvePayload.thread as Record<string, unknown> | undefined) : undefined;
    if (
      !resolvedThread ||
      typeof resolvedThread !== 'object' ||
      resolvedThread.id !== thread.id ||
      resolvedThread.isResolved !== true
    ) {
      throw new OperationError('github');
    }
    resolved.push(thread.id);
  }

  const replied: Array<{ id: string; url: string | null }> = [];
  if (replyTargets.length > 0 && validatedReply !== undefined) {
    const tempDir = mkdtempSync(join(tmpdir(), 'reviewlatch-reply-'));
    try {
      const bodyFile = join(tempDir, 'reply.md');
      writeFileSync(bodyFile, validatedReply, 'utf8');
      for (const thread of replyTargets) {
        const resp = object(
          run([
            `repos/${owner}/${name}/pulls/${number}/comments/${thread.firstCommentId}/replies`,
            '--method',
            'POST',
            '-F',
            `body=@${bodyFile}`,
          ]),
          'replyComment',
        );
        replied.push({
          id: thread.id,
          url: typeof resp.html_url === 'string' ? resp.html_url : null,
        });
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  return {
    dryRun: false,
    repository: fullRepo,
    prNumber: number,
    resolved,
    replied,
    pendingReplyIds: [],
  };
}
