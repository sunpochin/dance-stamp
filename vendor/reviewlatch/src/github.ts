/*
檔案用途：透過既有 gh 登入取得完整 GitHub 證據；所在層：外部 API adapter。
主要關聯：model.ts、gate.ts、history.ts；固定 github.com 並以 argv 呼叫，避免 shell 注入。
*/
import { spawnSync } from 'node:child_process';
import { array, boolean, InputError, integer, nonBlankString, object, parseIsoInstant, parseSnapshot, repository, sha, UNKNOWN_COMMIT_SHA, type Snapshot } from './model.ts';
import { sameRevision } from './gate.ts';
import { DEFAULT_HISTORY_LIMIT, MAX_HISTORY_LIMIT } from './history.ts';
import { parsePolicy, type Policy } from './policy.ts';

export type Runner = (args: string[]) => unknown;
export type OperationErrorCode = 'github' | 'changed' | 'repoMismatch';
export class OperationError extends Error {
  // 改用顯式欄位宣告而非 parameter property，確保 Node.js >= 22.6 strip-types 模式不需額外轉譯即可載入。
  public code: OperationErrorCode;
  public detail?: string;
  constructor(code: OperationErrorCode, detail?: string) {
    super(code);
    this.name = 'OperationError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

const REST_CHECK_PENDING_STATUSES = new Set(['QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED', 'PENDING']);

function asciiStateUpper(value: unknown): string {
  // 先驗證純 ASCII 再轉大寫，防止 U+017F (長 s) 經 toUpperCase() 折疊成 ASCII 'SUCCESS'。
  if (typeof value !== 'string' || !/^[A-Za-z_]+$/.test(value)) throw new OperationError('github');
  return value.toUpperCase();
}

export function runGh(args: string[]): unknown {
  const result = spawnSync('gh', ['api', '--hostname', 'github.com', ...args], {
    encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' },
  });
  if (result.error || result.status !== 0) throw new OperationError('github');
  try { return JSON.parse(result.stdout); } catch { throw new OperationError('github'); }
}
const PR_FIELDS = 'number author { login } state isDraft isCrossRepository headRefOid headRefName baseRefOid baseRefName mergeable mergeStateStatus mergeCommit { oid }';
const PR_QUERY = `query($owner:String!,$name:String!,$number:Int!){ repository(owner:$owner,name:$name){ nameWithOwner pullRequest(number:$number){ ${PR_FIELDS} } } }`;
function assertMatchingRepo(actual: unknown, expected: string): void {
  // 防止 Kelvin 符號等 Unicode 折疊造成 nameWithOwner 誤配；格式異常仍回傳通用 github 錯誤。
  if (typeof actual !== 'string' || !/^[a-zA-Z0-9._/-]+$/.test(actual)) {
    throw new OperationError('github');
  }
  // 區分 repo 更名／轉移造成的 canonical nameWithOwner 不符，避免靜默跟隨重新導向。
  if (actual.toLowerCase() !== expected.toLowerCase()) {
    throw new OperationError('repoMismatch', actual);
  }
}
function gql(run: Runner, query: string, variables: Record<string, string | number>): Record<string, unknown> {
  const args = ['graphql', '-f', `query=${query}`];
  for (const [key, value] of Object.entries(variables)) args.push(typeof value === 'number' ? '-F' : '-f', `${key}=${value}`);
  const response = object(run(args), 'graphql');
  // GraphQL 規範無錯誤時省略 errors 欄位；即使值為 null/false/0/"" 也代表回應異常。
  if (Object.hasOwn(response, 'errors') && response.errors !== undefined) throw new OperationError('github');
  return object(response.data, 'graphql.data');
}
function variables(repo: string, number: number): { owner: string; name: string; number: number } {
  const [owner, name] = repository(repo).split('/');
  if (!Number.isSafeInteger(number) || number < 1) throw new InputError('number');
  return { owner: owner!, name: name!, number };
}
export function readRevision(run: Runner, repo: string, number: number): Record<string, unknown> {
  const data = gql(run, PR_QUERY, variables(repo, number));
  const result = object(data.repository, 'repository');
  assertMatchingRepo(result.nameWithOwner, repo);
  const pr = object(result.pullRequest, 'pullRequest');
  sha(pr.headRefOid, 'headRefOid'); sha(pr.baseRefOid, 'baseRefOid');
  if (pr.number !== number) throw new OperationError('github');
  return pr;
}
function restPages(run: Runner, endpoint: string, key?: string): Record<string, unknown>[] {
  const pages = array(run([endpoint, '--paginate', '--slurp']), 'pages');
  // --paginate --slurp 至少應回傳一頁（如 [[]]）；空陣列代表回應缺失。
  if (!pages.length) throw new OperationError('github');
  const items: Record<string, unknown>[] = [];
  let expectedTotal: number | null = null;
  for (const page of pages) {
    if (key) {
      const pageObj = object(page, 'page');
      if (Object.hasOwn(pageObj, 'total_count') && pageObj.total_count !== undefined) {
        if (typeof pageObj.total_count !== 'number' || !Number.isSafeInteger(pageObj.total_count) || pageObj.total_count < 0) {
          throw new OperationError('github');
        }
        expectedTotal = expectedTotal === null ? pageObj.total_count : Math.max(expectedTotal, pageObj.total_count);
      }
      items.push(...array(pageObj[key], 'page').map((item) => object(item, 'item')));
    } else {
      items.push(...array(page, 'page').map((item) => object(item, 'item')));
    }
  }
  if (expectedTotal !== null && items.length < expectedTotal) throw new OperationError('github');
  return items;
}
// 每次只查一條 connection，完整分頁；缺游標、空白游標、重複游標、跨 repo/PR 或重複節點 ID 都停止。
// extraArgs 僅供內部呼叫端傳入固定 GraphQL 過濾參數；遇到非預期的 null 節點仍維持 fail closed（不可靜默略過）。
function connection(run: Runner, repo: string, number: number, name: string, selection: string, extraArgs = ''): Record<string, unknown>[] {
  const query = `query($owner:String!,$name:String!,$number:Int!,$cursor:String){ repository(owner:$owner,name:$name){ nameWithOwner pullRequest(number:$number){ number ${name}(first:100,after:$cursor${extraArgs ? `,${extraArgs}` : ''}){ nodes{ ${selection} } pageInfo{hasNextPage endCursor} } } } }`;
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  const seenIds = new Set<string>();
  const nodes: Record<string, unknown>[] = [];
  for (let page = 0; page < 100; page++) {
    const vars: Record<string, string | number> = variables(repo, number);
    if (cursor) vars.cursor = cursor;
    const data = gql(run, query, vars);
    const repoObj = object(data.repository, 'repository');
    if (repoObj.nameWithOwner !== undefined) assertMatchingRepo(repoObj.nameWithOwner, repo);
    const pr = object(repoObj.pullRequest, 'pullRequest');
    if (pr.number !== undefined && pr.number !== number) throw new OperationError('github');
    const result = object(pr[name], name);
    for (const rawNode of array(result.nodes, 'nodes')) {
      const node = object(rawNode, 'node');
      if (typeof node.id === 'string') {
        if (seenIds.has(node.id)) throw new OperationError('github');
        seenIds.add(node.id);
      }
      nodes.push(node);
    }
    const info = object(result.pageInfo, 'pageInfo');
    if (info.hasNextPage === false) return nodes;
    if (info.hasNextPage !== true || typeof info.endCursor !== 'string' || !info.endCursor.trim() || seenCursors.has(info.endCursor)) {
      throw new OperationError('github');
    }
    cursor = info.endCursor; seenCursors.add(cursor);
  }
  throw new OperationError('github');
}
function dedupClassicStatuses(
  statuses: Record<string, unknown>[],
  asOfInstant?: number,
): Array<{ name: string; state: string; appId: null }> {
  const byContext = new Map<string, { state: string; instant: number | null; id: number | null; conflicted: boolean }>();
  for (const status of statuses) {
    if (typeof status.context !== 'string' || !status.context.trim() || typeof status.state !== 'string') {
      throw new OperationError('github');
    }
    const context = status.context;
    const rawState = asciiStateUpper(status.state);
    const id = status.id === undefined || status.id === null ? null : integer(status.id, 'status.id');
    const hasCreated = status.created_at !== undefined && status.created_at !== null;
    const instant = hasCreated
      ? (typeof status.created_at === 'string' ? parseIsoInstant(status.created_at, { allowSubMsNonZero: true }) : null)
      : null;
    if (hasCreated && instant === null) throw new OperationError('github');
    // 歷史審計模式下忽略合併後才建立的傳統 status，缺時間戳則 fail closed 記為 UNKNOWN。
    if (asOfInstant !== undefined) {
      if (instant !== null && instant > asOfInstant) continue;
    }
    const state = asOfInstant !== undefined && instant === null ? 'UNKNOWN' : rawState;
    const prev = byContext.get(context);
    if (!prev) {
      byContext.set(context, { state, instant, id, conflicted: false });
      continue;
    }
    // GitHub commits/statuses 明確保證由新到舊排序（第一筆最新）；同秒 pending -> success 轉換具有相同秒級 created_at，
    // 除非亂序輸入帶有更大的 status.id，否則同秒時應保留第一筆最新紀錄，不可誤判為衝突 FAILURE。
    if (prev.instant === null && instant === null) continue;
    if (prev.instant === null || instant === null) {
      byContext.set(context, { state: 'FAILURE', instant: prev.instant ?? instant, id: prev.id ?? id, conflicted: true });
      continue;
    }
    if (instant > prev.instant) {
      byContext.set(context, { state, instant, id, conflicted: false });
    } else if (instant === prev.instant) {
      if ((id === null) !== (prev.id === null) && state !== prev.state) {
        byContext.set(context, { state: 'FAILURE', instant, id: prev.id ?? id, conflicted: true });
      } else if (id !== null && prev.id !== null) {
        if (id > prev.id) {
          byContext.set(context, { state, instant, id, conflicted: false });
        } else if (id === prev.id && state !== prev.state) {
          byContext.set(context, { state: 'FAILURE', instant, id, conflicted: true });
        }
      }
    }
  }
  return [...byContext.entries()].map(([name, info]) => ({
    name, state: info.conflicted ? 'FAILURE' : info.state, appId: null,
  }));
}
function parseOptionalGitHubInstant(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new OperationError('github');
  const parsed = parseIsoInstant(raw, { allowSubMsNonZero: true });
  if (parsed === null) throw new OperationError('github');
  return parsed;
}

function collectHistoricalCheckRuns(
  checks: Record<string, unknown>[],
  asOfInstant: number,
): Array<{ name: string; state: string; appId: number }> {
  // 歷史審計改以 filter=all 收集，並按 (appId, check_suite.id, name) 保留合併時刻（asOfInstant）前最後一次啟動的執行紀錄，
  // 防止合併後補跑 CI 覆蓋合併當時的未完成或失敗狀態；不同 check_suite 各自保留，避免同 app 同名工作流互相遮蔽。
  const byCheckKey = new Map<string, {
    name: string;
    state: string;
    appId: number;
    startedInstant: number | null;
    id: number | null;
    conflicted: boolean;
  }>();
  for (const c of checks) {
    const name = nonBlankString(c.name, 'check.name');
    const appId = integer(object(c.app, 'check.app').id, 'check.app.id');
    const suiteRaw = c.check_suite;
    const suiteId = suiteRaw !== undefined && suiteRaw !== null
      ? String(integer(object(suiteRaw, 'check.check_suite').id, 'check.check_suite.id'))
      : 'no-suite';
    const statusUpper = asciiStateUpper(c.status);
    const startedInstant = parseOptionalGitHubInstant(c.started_at);
    const completedInstant = parseOptionalGitHubInstant(c.completed_at);
    if (startedInstant !== null && startedInstant > asOfInstant) continue;

    let state: string;
    if (startedInstant === null || (statusUpper === 'COMPLETED' && completedInstant === null)) {
      state = 'UNKNOWN';
    } else if (completedInstant === null || completedInstant > asOfInstant) {
      state = 'PENDING';
    } else if (statusUpper === 'COMPLETED') {
      state = asciiStateUpper(c.conclusion);
    } else if (REST_CHECK_PENDING_STATUSES.has(statusUpper)) {
      state = 'PENDING';
    } else {
      throw new OperationError('github');
    }

    const id = c.id === undefined || c.id === null ? null : integer(c.id, 'check.id');
    const key = `${appId}:${suiteId}:${name}`;
    const prev = byCheckKey.get(key);
    if (!prev) {
      byCheckKey.set(key, { name, state, appId, startedInstant, id, conflicted: false });
      continue;
    }
    // 同組只要任一筆缺 started_at 就無法排序；若同時間同 id（或 id 存在性不一致）且結果衝突也必須 fail closed 為 UNKNOWN。
    if (startedInstant === null || prev.startedInstant === null) {
      byCheckKey.set(key, { name, state: 'UNKNOWN', appId, startedInstant: null, id: prev.id ?? id, conflicted: true });
      continue;
    }
    if (startedInstant > prev.startedInstant) {
      byCheckKey.set(key, { name, state, appId, startedInstant, id, conflicted: false });
    } else if (startedInstant === prev.startedInstant) {
      if ((id === null) !== (prev.id === null) && state !== prev.state) {
        byCheckKey.set(key, { name, state: 'UNKNOWN', appId, startedInstant, id: prev.id ?? id, conflicted: true });
      } else if (id !== null && prev.id !== null) {
        if (id > prev.id) {
          byCheckKey.set(key, { name, state, appId, startedInstant, id, conflicted: false });
        } else if (id === prev.id && state !== prev.state) {
          byCheckKey.set(key, { name, state: 'UNKNOWN', appId, startedInstant, id, conflicted: true });
        }
      } else if (state !== prev.state) {
        byCheckKey.set(key, { name, state: 'UNKNOWN', appId, startedInstant, id: null, conflicted: true });
      }
    }
  }
  return [...byCheckKey.values()].map(({ name, state, appId, conflicted }) => ({
    name,
    state: conflicted ? 'UNKNOWN' : state,
    appId,
  }));
}

function collectSnapshotInternal(
  run: Runner,
  repo: string,
  number: number,
  options: { includeDependents: boolean; asOfInstant?: number },
): Snapshot {
  const first = readRevision(run, repo, number);
  const head = sha(first.headRefOid, 'headRefOid');
  if (head === UNKNOWN_COMMIT_SHA) throw new OperationError('github');
  const firstCrossRepo = boolean(first.isCrossRepository, 'isCrossRepository');
  const endpoint = `repos/${repository(repo)}`;
  const asOfInstant = options.asOfInstant;
  const rawReviews = restPages(run, `${endpoint}/pulls/${number}/reviews?per_page=100`)
    .filter((r) => {
      if (r.state === 'PENDING') return false;
      if (asOfInstant === undefined) return true;
      const submittedInstant = parseOptionalGitHubInstant(r.submitted_at);
      if (submittedInstant === null) throw new OperationError('github');
      return submittedInstant <= asOfInstant;
    });
  const reviews = rawReviews.map((r, idx) => {
    let login: unknown;
    if (r.user === null) {
      // GitHub REST 在帳號刪除後會回傳 user: null；每筆須以 review id（無 id 則退回索引）唯一標記，
      // 不可共用 'ghost'，避免兩位不同已刪除帳號碰撞後互相清除 CHANGES_REQUESTED，並藉 '#' 排除於可信白名單外。
      const reviewKey = typeof r.id === 'number' && Number.isSafeInteger(r.id) && r.id >= 1
        ? String(r.id)
        : `idx-${idx}`;
      login = `deleted-user#${reviewKey}`;
    } else {
      login = object(r.user, 'review.user').login;
    }
    return {
      login,
      state: r.state,
      // GitHub REST 在 force-push 回收舊 commit 後會回傳 commit_id: null（包含 APPROVED 與 CHANGES_REQUESTED）。
      // 不可丟棄該紀錄（否則會靜默解除 CHANGES_REQUESTED 或 DISMISSED），改以 Git 空 OID 佔位：
      // 既維持 Schema v1 的 40 位 hex 型別契約，又確保無法匹配 head（fail closed）並保留狀態機阻擋力。
      // 僅接受明確 null；空字串、undefined 或畸形 SHA 仍交由 parseSnapshot 拒絕。
      commit: r.commit_id === null ? UNKNOWN_COMMIT_SHA : r.commit_id,
      body: r.body ?? '',
      at: r.submitted_at,
    };
  });
  const threadSelection = asOfInstant !== undefined ? 'id isResolved path comments(first:1){ nodes{ createdAt } }' : 'id isResolved path';
  const rawThreads = connection(run, repo, number, 'reviewThreads', threadSelection);
  const threads = asOfInstant === undefined
    ? rawThreads
    : rawThreads.filter((t) => {
        if (t.comments === undefined) return true;
        const firstNodes = array(object(t.comments, 'thread.comments').nodes, 'thread.comments.nodes');
        if (firstNodes.length === 0) return true;
        const createdInstant = parseOptionalGitHubInstant(object(firstNodes[0], 'thread.comments.nodes[0]').createdAt);
        if (createdInstant === null) throw new OperationError('github');
        return createdInstant <= asOfInstant;
      });
  // 未過濾的 timelineItems 會把已遮蔽／受限的非相關事件靜默回傳為 null（實證 500-repo canary 中約 6.15% 受影響）並浪費分頁配額；
  // 改以 itemTypes 僅抓 BaseRefChangedEvent，同時維持 connection() 對非預期 null 節點嚴格 fail closed。
  const timeline = connection(run, repo, number, 'timelineItems', '__typename ... on BaseRefChangedEvent { createdAt }', 'itemTypes:[BASE_REF_CHANGED_EVENT]');
  const dateInstants: number[] = [];
  for (const e of timeline) {
    if (e.__typename !== 'BaseRefChangedEvent') continue;
    if (typeof e.createdAt !== 'string') throw new OperationError('github');
    const instant = parseIsoInstant(e.createdAt, { allowSubMsNonZero: true });
    if (instant === null) throw new OperationError('github');
    if (asOfInstant !== undefined && instant > asOfInstant) continue;
    dateInstants.push(instant);
  }
  dateInstants.sort((a, b) => a - b);
  const checkRunsFilter = asOfInstant !== undefined ? 'all' : 'latest';
  const checks = restPages(run, `${endpoint}/commits/${head}/check-runs?filter=${checkRunsFilter}&per_page=100`, 'check_runs');
  for (const c of checks) {
    if (c.head_sha !== undefined && c.head_sha !== head) throw new OperationError('github');
  }
  const statuses = restPages(run, `${endpoint}/commits/${head}/statuses?per_page=100`);
  // 已合併的歷史 PR 無法也不應以「當下仍開啟的下游 PR」回推合併當時的疊接狀態，略過此查詢可避免誤判並節省 API 配額。
  // fork 的同名分支不是本 repo 的分支，不能把 main 上所有 PR（甚至自己）誤認為下游。
  const children = (!options.includeDependents || firstCrossRepo) ? [] :
    restPages(run, `${endpoint}/pulls?state=open&base=${encodeURIComponent(String(first.headRefName))}&per_page=100`).filter((c) => c.number !== number);
  for (const child of children) {
    if (child.base !== undefined && object(child.base, 'dependent.base').ref !== first.headRefName) {
      throw new OperationError('github');
    }
  }
  const snapshot = parseSnapshot({
    schemaVersion: 1, repository: repo, number, author: object(first.author, 'author').login,
    state: first.state, draft: first.isDraft, head, headBranch: first.headRefName,
    base: first.baseRefOid, baseBranch: first.baseRefName, mergeable: first.mergeable, mergeState: first.mergeStateStatus,
    lastBaseChange: dateInstants.length ? new Date(dateInstants.at(-1)!).toISOString() : null,
    reviews, threads: threads.map((t) => ({ id: t.id, resolved: t.isResolved, path: t.path })),
    checks: [
      ...(asOfInstant !== undefined
        ? collectHistoricalCheckRuns(checks, asOfInstant)
        : checks.map((c) => {
            const statusUpper = asciiStateUpper(c.status);
            if (statusUpper === 'COMPLETED') {
              return { name: c.name, state: asciiStateUpper(c.conclusion), appId: integer(object(c.app, 'check.app').id, 'check.app.id') };
            }
            if (!REST_CHECK_PENDING_STATUSES.has(statusUpper)) throw new OperationError('github');
            return { name: c.name, state: 'PENDING', appId: integer(object(c.app, 'check.app').id, 'check.app.id') };
          })),
      ...dedupClassicStatuses(statuses, asOfInstant),
    ],
    dependents: children.map((c) => c.number),
  });
  const last = readRevision(run, repo, number);
  if (
    last.headRefOid !== snapshot.head
    || last.baseRefOid !== snapshot.base
    || last.baseRefName !== snapshot.baseBranch
    || last.headRefName !== snapshot.headBranch
    || boolean(last.isCrossRepository, 'isCrossRepository') !== firstCrossRepo
    || last.mergeStateStatus !== snapshot.mergeState
    || last.mergeable !== snapshot.mergeable
    || last.state !== snapshot.state
    || last.isDraft !== snapshot.draft
  ) throw new OperationError('changed');
  return snapshot;
}

export function collectSnapshot(run: Runner, repo: string, number: number, _policy?: Policy | null): Snapshot {
  return collectSnapshotInternal(run, repo, number, { includeDependents: true });
}

const MERGED_PRS_PAGE_SIZE = 100;
const MAX_MERGED_PR_PAGES = 20;
const MERGED_UPDATED_SKEW_MS = 60_000;
const MERGED_PRS_QUERY = 'query($owner:String!,$name:String!,$pageSize:Int!,$cursor:String){ repository(owner:$owner,name:$name){ nameWithOwner pullRequests(states:[MERGED],first:$pageSize,after:$cursor,orderBy:{field:UPDATED_AT,direction:DESC}){ nodes{ id number mergedAt updatedAt } pageInfo{ hasNextPage endCursor } } } }';

export function collectMergedHistory(
  run: Runner,
  repo: string,
  options: { limit?: number; policy?: Policy | null } = {},
): Snapshot[] {
  const targetRepo = repository(repo);
  const limit = options.limit === undefined ? DEFAULT_HISTORY_LIMIT : integer(options.limit, 'limit', 1);
  if (limit > MAX_HISTORY_LIMIT) throw new InputError('limit');
  if (options.policy !== undefined && options.policy !== null) parsePolicy(options.policy);

  const [owner, name] = targetRepo.split('/');
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  const seenIds = new Set<string>();
  const seenNumbers = new Set<number>();
  const candidates: Array<{ number: number; mergedInstant: number }> = [];
  let completed = false;

  for (let page = 0; page < MAX_MERGED_PR_PAGES; page++) {
    const vars: Record<string, string | number> = { owner: owner!, name: name!, pageSize: MERGED_PRS_PAGE_SIZE };
    if (cursor) vars.cursor = cursor;
    const data = gql(run, MERGED_PRS_QUERY, vars);
    const repoObj = object(data.repository, 'repository');
    assertMatchingRepo(repoObj.nameWithOwner, targetRepo);
    const prs = object(repoObj.pullRequests, 'pullRequests');
    const nodes = array(prs.nodes, 'nodes');
    if (nodes.length > MERGED_PRS_PAGE_SIZE) throw new OperationError('github');
    const info = object(prs.pageInfo, 'pageInfo');
    if (nodes.length === 0 && info.hasNextPage === true) throw new OperationError('github');

    let pageMinUpdatedInstant: number | null = null;
    for (const rawNode of nodes) {
      const node = object(rawNode, 'node');
      if (typeof node.id === 'string') {
        if (seenIds.has(node.id)) throw new OperationError('github');
        seenIds.add(node.id);
      }
      const num = integer(node.number, 'number');
      if (seenNumbers.has(num)) throw new OperationError('github');
      seenNumbers.add(num);
      if (typeof node.mergedAt !== 'string' || typeof node.updatedAt !== 'string') throw new OperationError('github');
      const mergedInstant = parseIsoInstant(node.mergedAt, { allowSubMsNonZero: true });
      const updatedInstant = parseIsoInstant(node.updatedAt, { allowSubMsNonZero: true });
      if (mergedInstant === null || updatedInstant === null) throw new OperationError('github');
      candidates.push({ number: num, mergedInstant });
      // 取整頁最小 updatedAt 而非最後一筆，防止回傳陣列微幅亂序導致過早停止分頁。
      pageMinUpdatedInstant = pageMinUpdatedInstant === null ? updatedInstant : Math.min(pageMinUpdatedInstant, updatedInstant);
    }

    if (info.hasNextPage === false) {
      completed = true;
      break;
    }
    if (
      info.hasNextPage !== true
      || typeof info.endCursor !== 'string'
      || !info.endCursor.trim()
      || seenCursors.has(info.endCursor)
    ) {
      throw new OperationError('github');
    }

    if (candidates.length >= limit && pageMinUpdatedInstant !== null) {
      const sortedTop = [...candidates].sort((a, b) => b.mergedInstant - a.mergedInstant || b.number - a.number);
      const kthMergedInstant = sortedTop[limit - 1]!.mergedInstant;
      // GitHub GraphQL 僅支援 UPDATED_AT 排序；合併後任何互動只會推高 updatedAt >= mergedAt，
      // 因此當本頁最小 updatedAt（含 60 秒時鐘誤差寬限）仍早於第 K 大 mergedAt 時，後續頁不可能再出現更新的合併。
      if (pageMinUpdatedInstant + MERGED_UPDATED_SKEW_MS < kthMergedInstant) {
        completed = true;
        break;
      }
    }

    cursor = info.endCursor;
    seenCursors.add(cursor);
  }

  if (!completed) throw new OperationError('github');

  const selected = [...candidates]
    .sort((a, b) => b.mergedInstant - a.mergedInstant || b.number - a.number)
    .slice(0, limit);

  const snapshots: Snapshot[] = [];
  for (const candidate of selected) {
    const snap = collectSnapshotInternal(run, targetRepo, candidate.number, {
      includeDependents: false,
      asOfInstant: candidate.mergedInstant,
    });
    if (snap.state !== 'MERGED') throw new OperationError('github');
    snapshots.push(snap);
  }
  return snapshots;
}

export { sameRevision };
