#!/usr/bin/env bun
/*
檔案用途：可獨立安裝的純唯讀命令列入口；所在層：CLI；主要關聯：policy、github、history、messages。
*/
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evaluate } from './gate.ts';
import {
  collectMergedHistory,
  collectSnapshot,
  OperationError,
  runGh,
  type Runner,
} from './github.ts';
import { auditHistory, MAX_HISTORY_LIMIT, parseHistoryBundle } from './history.ts';
import { InputError, integer, parseSnapshot, parseStrictJson, repository } from './model.ts';
import { parsePolicy } from './policy.ts';
import { hasMessageKey, text } from './messages.ts';

const MAX_JSON_FILE_BYTES = 1_048_576;
const VALUE_FLAGS = new Set(['--config', '--repo', '--snapshot', '--snapshots', '--limit']);

type Args = {
  command: string;
  number: number;
  config: string;
  repo: string;
  snapshot?: string;
  snapshots?: string;
  limit?: number;
  json: boolean;
  release: boolean;
};

function wantsJson(argv: string[]): boolean {
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    // 跳過帶值旗標後面的參數值，避免 --config "--json" 誤切錯誤輸出格式。
    if (VALUE_FLAGS.has(token)) {
      i++;
      continue;
    }
    if (token === '--json') json = true;
  }
  return json;
}

export function parseArgs(argv: string[]): Args | null {
  if (!argv.length) return null;
  if (argv[0] === '--help' || argv[0] === '-h') {
    if (argv.length > 1) throw new InputError('argument');
    return null;
  }
  const result: Args = {
    command: argv[0]!,
    number: 0,
    config: '',
    repo: '',
    json: false,
    release: false,
  };
  if (!['check', 'status', 'threads', 'gate', 'audit-history'].includes(result.command)) throw new InputError('command');
  const flags = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const key = argv[i]!;
    if (/^[1-9]\d*$/.test(key) && !result.number) { result.number = integer(Number(key), 'number'); continue; }
    if (flags.has(key)) throw new InputError('duplicateFlag');
    flags.add(key);
    if (key === '--json') result.json = true;
    else if (key === '--release') result.release = true;
    else if (VALUE_FLAGS.has(key)) {
      const value = argv[++i];
      // 拒絕缺值、雙破折號旗標、單獨 '-' 與 '-h' 誤當作檔案路徑或參數值。
      if (!value || value.startsWith('--') || value === '-' || value === '-h') throw new InputError(key);
      if (key === '--config') result.config = value;
      if (key === '--repo') result.repo = repository(value);
      if (key === '--snapshot') result.snapshot = value;
      if (key === '--snapshots') result.snapshots = value;
      if (key === '--limit') {
        if (!/^[1-9]\d*$/.test(value)) throw new InputError('limit');
        const n = integer(Number(value), 'limit', 1);
        if (n > MAX_HISTORY_LIMIT) throw new InputError('limit');
        result.limit = n;
      }
    } else throw new InputError('argument');
  }

  if (result.command !== 'audit-history' && (result.snapshots !== undefined || result.limit !== undefined)) {
    throw new InputError('auditHistoryMode');
  }

  if (result.command === 'audit-history') {
    if (result.number || result.snapshot !== undefined || result.release) {
      throw new InputError('auditHistoryMode');
    }
    if (Boolean(result.snapshots) === Boolean(result.repo)) {
      throw new InputError('auditHistoryMode');
    }
    // 離線 --snapshots 與即時 --limit 不可混用，避免使用者誤以為只審計了前 N 筆。
    if (result.snapshots !== undefined && result.limit !== undefined) {
      throw new InputError('auditHistoryMode');
    }
    return result;
  }

  if (!result.config) throw new InputError('config');
  if (result.command === 'check') {
    if (!result.snapshot || result.number || result.repo) throw new InputError('offline mode');
  } else if (result.snapshot || !result.number || !result.repo) {
    throw new InputError('live mode');
  }
  if (result.release && !['check', 'status'].includes(result.command)) throw new InputError('release');
  return result;
}

function readRegularFileBounded(path: string, maxBytes: number, field: string): string {
  // 拒絕符號連結與非一般檔案，並先檢查位元組上限，防止 symlink 讀取任意檔或超大 payload 耗盡記憶體。
  let stat;
  try { stat = lstatSync(path); } catch { throw new InputError(field); }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) throw new InputError(field);
  try { return readFileSync(path, 'utf8'); } catch { throw new InputError(field); }
}

function jsonFile(path: string): unknown {
  const raw = readRegularFileBounded(path, MAX_JSON_FILE_BYTES, 'JSON file');
  return parseStrictJson(raw, 'JSON file');
}

function safeTerminal(value: string): string {
  // PR 路徑與遠端名稱是資料，剝除控制碼、雙向控制與零寬隱形字元防止偽造終端機輸出。
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '?');
}

export function main(argv: string[], run: Runner = runGh, write: (line: string) => void = console.log): number {
  const json = wantsJson(argv);
  try {
    const args = parseArgs(argv);
    if (!args) { write(text('help')); return 0; }

    if (args.command === 'audit-history') {
      const policy = args.config ? parsePolicy(jsonFile(args.config)) : null;
      const snapshots = args.snapshots
        ? parseHistoryBundle(jsonFile(args.snapshots))
        : collectMergedHistory(run, args.repo, { limit: args.limit, policy });
      const report = auditHistory(snapshots, policy);
      if (args.json) {
        write(JSON.stringify({ schemaVersion: 1, ...report }));
      } else {
        const modeLabel = text(report.mode === 'policy' ? 'historyModePolicy' : 'historyModeBaseline');
        const repoPrefix = safeTerminal(report.repository ?? args.repo);
        write(repoPrefix ? `${repoPrefix} (${modeLabel})` : `(${modeLabel})`);
        write(
          `${text('historySummary')}: ${report.summary.totalMerged} ${text('historyTotal')}, `
          + `${report.summary.cleanMerged} ${text('historyClean')}, `
          + `${report.summary.riskyMerged} ${text('historyRisky')}, `
          + `${report.summary.unpinnedCheckPrs} ${text('historyUnpinned')}`,
        );
        write(
          report.summary.totalMerged === 0
            ? text('historyEmpty')
            : text(report.summary.riskyMerged === 0 ? 'historyAllClean' : 'historyGapsFound'),
        );
        for (const pr of report.pullRequests) {
          if (pr.clean) continue;
          const details = pr.findings
            .map((f) => `${text(f.code)}${f.detail ? ` (${safeTerminal(f.detail)})` : ''}`)
            .join('; ');
          write(`#${pr.number} ${pr.head.slice(0, 10)} @${safeTerminal(pr.baseBranch)}: ${details}`);
        }
      }
      return report.summary.riskyMerged === 0 ? 0 : 1;
    }

    const policy = parsePolicy(jsonFile(args.config));
    const snapshot = args.command === 'check'
      ? parseSnapshot(jsonFile(args.snapshot!))
      : collectSnapshot(run, args.repo, args.number, policy);
    const decision = evaluate(snapshot, policy, {
      releaseAuthorized: args.release,
      purpose: args.command === 'gate' ? 'review' : 'merge',
    });
    if (args.command === 'threads') {
      const unresolved = snapshot.threads.filter((t) => !t.resolved);
      write(args.json ? JSON.stringify({ schemaVersion: 1, threads: unresolved }) : unresolved.map((t) => `${safeTerminal(t.id)} ${safeTerminal(t.path)}`).join('\n'));
      return unresolved.length ? 1 : 0;
    }
    if (args.json) {
      write(JSON.stringify({ schemaVersion: 1, purpose: args.command === 'gate' ? 'review' : 'merge', snapshot, decision }));
    } else {
      write(`${safeTerminal(snapshot.repository)} #${snapshot.number} ${snapshot.head.slice(0, 10)}`);
      write(text(decision.ready ? 'ready' : 'blocked'));
      for (const reason of decision.reasons) write(`${text(reason.code)} ${safeTerminal(reason.detail ?? '')}`.trim());
    }
    return decision.ready ? 0 : 1;
  } catch (error) {
    const code = error instanceof OperationError ? error.code : error instanceof InputError ? 'invalid' : 'error';
    const rawDetail = error instanceof InputError ? safeTerminal(error.field) : undefined;
    const opDetail = error instanceof OperationError && error.detail !== undefined ? safeTerminal(error.detail) : undefined;
    // 僅轉譯專屬參數錯誤鍵 duplicateFlag，避免將 draft/base 等 schema 欄位名稱誤映射成 PR 狀態文案。
    const detail = rawDetail ? (rawDetail === 'duplicateFlag' && !json && hasMessageKey(rawDetail) ? text(rawDetail) : rawDetail) : undefined;
    if (json) {
      write(JSON.stringify({
        schemaVersion: 1,
        error: code,
        ...(detail ? { field: detail } : {}),
        ...(opDetail ? { detail: opDetail } : {}),
      }));
    } else {
      const suffix = detail ?? opDetail;
      write(`${text(code)}${suffix ? `: ${suffix}` : ''}`);
    }
    return 2;
  }
}

function isDirectEntrypoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const currentFile = realpathSync(fileURLToPath(import.meta.url));
    // 不寫 import.meta.main（bun build --target=node --format=esm 會轉成 __require.main 引發 ReferenceError），
    // 且排除 .mjs 打包檔，避免 src/bin.ts 打包進 dist/cli.mjs 時 cli.ts 頂層守衛與 bin.ts 各執行一次 main()。
    if (currentFile.endsWith('.mjs')) return false;
    return realpathSync(entry) === currentFile;
  } catch {
    return false;
  }
}

if (isDirectEntrypoint()) process.exitCode = main(process.argv.slice(2));
