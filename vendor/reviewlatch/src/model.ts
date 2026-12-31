/*
檔案用途：定義與驗證可重播的 PR 快照；所在層：純資料邊界。
主要關聯：github.ts 讀取、gate.ts 判斷、CLI 的離線範例。
*/
export type Review = {
  login: string; state: string; commit: string; body: string; at: string;
};
export type Check = { name: string; state: string; appId: number | null };
export type Thread = { id: string; resolved: boolean; path: string };
export type Snapshot = {
  schemaVersion: 1; repository: string; number: number; author: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED'; draft: boolean;
  head: string; headBranch: string; base: string; baseBranch: string;
  mergeable: string; mergeState: string; lastBaseChange: string | null;
  checks: Check[]; reviews: Review[]; threads: Thread[]; dependents: number[];
};

export class InputError extends Error {
  // 改用顯式欄位宣告而非 parameter property，確保 Node.js >= 22.6 strip-types 模式可直接執行 src/cli.ts。
  public field: string;
  constructor(field: string) {
    super(field);
    this.name = 'InputError';
    this.field = field;
  }
}
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
export function object(value: unknown, field = 'object'): Record<string, unknown> {
  if (!isPlainObject(value)) throw new InputError(field);
  return value;
}
export function assertOwnKeys(value: Record<string, unknown>, allowed: readonly string[], field: string): void {
  // 用 getOwnPropertyNames 連不可列舉的 own __proto__ 也能攔截，避免原型污染或拼錯的安全欄位被默默忽略。
  const names = Object.getOwnPropertyNames(value);
  if (Object.hasOwn(value, '__proto__') || names.some((key) => !allowed.includes(key))) {
    throw new InputError(field);
  }
}
export const INVISIBLE_CHAR_PATTERN = /[\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/;
export const ASCII_LOGIN_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*(?:\[[bB][oO][tT]\])?$/;
const GLOBAL_INVISIBLE_CHAR_RE = new RegExp(INVISIBLE_CHAR_PATTERN.source, 'g');
export function hasInvisibleChars(value: string): boolean {
  return INVISIBLE_CHAR_PATTERN.test(value);
}
export function isReviewLatchCheckName(name: string): boolean {
  // 先做 NFKC（將全形斜線折疊為 ASCII）再剝除隱形字元，確保 policy 與歷史審計對 reviewlatch/ 前綴判定完全一致。
  return name.normalize('NFKC').replace(GLOBAL_INVISIBLE_CHAR_RE, '').trim().toLowerCase().startsWith('reviewlatch/');
}
export function string(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.length) throw new InputError(field);
  return value;
}
export function nonBlankString(value: unknown, field: string): string {
  const s = string(value, field);
  if (!s.trim().length) throw new InputError(field);
  return s;
}
export function denseArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw new InputError(field);
  // 稀疏陣列空洞會被 map/some/every 略過，必須逐格確認 own index 存在。
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new InputError(field);
  }
  return value;
}
export function array(value: unknown, field: string): unknown[] {
  return denseArray(value, field);
}
export function integer(value: unknown, field: string, min = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new InputError(field);
  return value;
}
export function boolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new InputError(field);
  return value;
}
export const UNKNOWN_COMMIT_SHA = '0000000000000000000000000000000000000000';
export function sha(value: unknown, field: string): string {
  const text = string(value, field);
  if (!/^[a-f0-9]{40}$/.test(text)) throw new InputError(field);
  return text;
}
export function repository(value: unknown): string {
  const name = string(value, 'repository');
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\/[a-zA-Z0-9](?:[a-zA-Z0-9_.-]*[a-zA-Z0-9_-])?$/.test(name)) throw new InputError('repository');
  return name;
}
const ISO_OFFSET_PATTERN = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/;
export function parseIsoInstant(value: string, options: { allowSubMsNonZero?: boolean } = {}): number | null {
  const match = ISO_OFFSET_PATTERN.exec(value);
  if (!match) return null;
  const [, ys, ms, ds, Hs, Ms, Ss, frac, tz] = match;
  const y = Number(ys), m = Number(ms), d = Number(ds), H = Number(Hs), M = Number(Ms), S = Number(Ss);
  if (m < 1 || m > 12 || d < 1 || d > 31 || H > 23 || M > 59 || S > 59) return null;
  // 驗證曆法進位：2026-02-30 會被 Date.UTC 靜默捲成 2026-03-02。
  const check = new Date(Date.UTC(y, m - 1, d, H, M, S));
  if (
    check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== m || check.getUTCDate() !== d ||
    check.getUTCHours() !== H || check.getUTCMinutes() !== M || check.getUTCSeconds() !== S
  ) return null;
  if (tz !== 'Z') {
    const offH = Number(tz!.slice(1, 3));
    const offM = Number(tz!.slice(4, 6));
    if (offH > 23 || offM > 59) return null;
  }
  if (!options.allowSubMsNonZero && frac && frac.length > 3 && /[1-9]/.test(frac.slice(3))) return null;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : null;
}
// 拒絕重複 JSON key，防止後寫鍵靜默覆寫 releaseBranches、severity 或 has_unresolved_findings。
export function parseStrictJson(raw: string, field = 'JSON'): unknown {
  if (typeof raw !== 'string') throw new InputError(field);
  let i = 0;
  const len = raw.length;
  const skipWs = () => {
    while (i < len && (raw.charCodeAt(i) === 32 || raw.charCodeAt(i) === 9 || raw.charCodeAt(i) === 10 || raw.charCodeAt(i) === 13)) i++;
  };
  const checkValue = (): void => {
    skipWs();
    if (i >= len) throw new InputError(field);
    const ch = raw[i]!;
    if (ch === '{') {
      i++;
      const keys = new Set<string>();
      skipWs();
      if (raw[i] === '}') { i++; return; }
      while (true) {
        skipWs();
        if (raw[i] !== '"') throw new InputError(field);
        const key = parseStringToken();
        if (key === '__proto__' || keys.has(key)) throw new InputError(field);
        keys.add(key);
        skipWs();
        if (raw[i] !== ':') throw new InputError(field);
        i++;
        checkValue();
        skipWs();
        if (raw[i] === '}') { i++; return; }
        if (raw[i] !== ',') throw new InputError(field);
        i++;
      }
    } else if (ch === '[') {
      i++;
      skipWs();
      if (raw[i] === ']') { i++; return; }
      while (true) {
        checkValue();
        skipWs();
        if (raw[i] === ']') { i++; return; }
        if (raw[i] !== ',') throw new InputError(field);
        i++;
      }
    } else if (ch === '"') {
      parseStringToken();
    } else {
      const start = i;
      while (i < len && !',]} \t\r\n'.includes(raw[i]!)) i++;
      if (i === start) throw new InputError(field);
    }
  };
  const parseStringToken = (): string => {
    const start = i;
    i++; // opening quote
    while (i < len) {
      const c = raw[i]!;
      if (c === '\\') { i += 2; continue; }
      if (c === '"') {
        i++;
        try { return JSON.parse(raw.slice(start, i)) as string; } catch { throw new InputError(field); }
      }
      i++;
    }
    throw new InputError(field);
  };
  // 先驗證原始結構不含重複鍵與 own __proto__，再交由標準 JSON.parse 產出值（相容合法數值與跳脫字元）。
  checkValue();
  skipWs();
  if (i !== len) throw new InputError(field);
  try { return JSON.parse(raw); } catch { throw new InputError(field); }
}
export function time(value: unknown, field: string): string {
  const text = string(value, field);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(text)) throw new InputError(field);
  const instant = parseIsoInstant(text);
  if (instant === null) throw new InputError(field);
  return new Date(instant).toISOString();
}
export function parseSnapshot(value: unknown): Snapshot {
  const v = object(value, 'snapshot');
  assertOwnKeys(v, [
    'schemaVersion', 'repository', 'number', 'author', 'state', 'draft',
    'head', 'headBranch', 'base', 'baseBranch', 'mergeable', 'mergeState',
    'lastBaseChange', 'checks', 'reviews', 'threads', 'dependents',
  ], 'snapshot.keys');
  if (v.schemaVersion !== 1) throw new InputError('schemaVersion');
  const state = string(v.state, 'state');
  if (!['OPEN', 'CLOSED', 'MERGED'].includes(state)) throw new InputError('state');
  const number = integer(v.number, 'number');
  const author = nonBlankString(v.author, 'author');
  if (hasInvisibleChars(author)) throw new InputError('author');
  const dependents = array(v.dependents, 'dependents').map((item) => integer(item, 'dependent'));
  if (dependents.includes(number)) throw new InputError('dependents');
  return {
    schemaVersion: 1, repository: repository(v.repository), number,
    author, state: state as Snapshot['state'], draft: boolean(v.draft, 'draft'),
    head: sha(v.head, 'head'), base: sha(v.base, 'base'),
    headBranch: nonBlankString(v.headBranch, 'headBranch'), baseBranch: nonBlankString(v.baseBranch, 'baseBranch'),
    mergeable: nonBlankString(v.mergeable, 'mergeable'), mergeState: nonBlankString(v.mergeState, 'mergeState'),
    lastBaseChange: v.lastBaseChange === null ? null : time(v.lastBaseChange, 'lastBaseChange'),
    checks: array(v.checks, 'checks').map((item) => {
      const c = object(item, 'check');
      assertOwnKeys(c, ['name', 'state', 'appId'], 'check.keys');
      return { name: nonBlankString(c.name, 'check.name'), state: nonBlankString(c.state, 'check.state'), appId: c.appId === null ? null : integer(c.appId, 'check.appId') };
    }),
    reviews: array(v.reviews, 'reviews').map((item) => {
      const r = object(item, 'review');
      assertOwnKeys(r, ['login', 'state', 'commit', 'body', 'at'], 'review.keys');
      if (typeof r.body !== 'string') throw new InputError('review.body');
      const parsed: Review = { login: nonBlankString(r.login, 'review.login'), state: nonBlankString(r.state, 'review.state'),
        commit: sha(r.commit, 'review.commit'), body: r.body, at: time(r.at, 'review.at') };
      return parsed;
    }),
    threads: array(v.threads, 'threads').map((item) => {
      const t = object(item, 'thread');
      assertOwnKeys(t, ['id', 'path', 'resolved'], 'thread.keys');
      return { id: nonBlankString(t.id, 'thread.id'), path: nonBlankString(t.path, 'thread.path'), resolved: boolean(t.resolved, 'thread.resolved') };
    }),
    dependents,
  };
}
