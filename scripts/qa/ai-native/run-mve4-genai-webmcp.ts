/* 檔案用途：MVE-4／MVE-5 隔離瀏覽器探針排程器，實測本機 Chrome LanguageModel 與 WebMCP 真實支援度及降級安全性。所在層：scripts/qa/ai-native。主要關聯：mve4-runner.js、note-drafts.ts、aiNativeWave2Mve.test.ts。 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { buildDanceSemanticIR } from './dance-semantic-ir.ts';
import { makeSyntheticPoseSequence } from './run-mve3-semantic.ts';

const root = resolve(import.meta.dir, '../../..');
const bunVersion = readFileSync(resolve(root, '.bun-version'), 'utf8').trim();
assert.equal(Bun.version, bunVersion, `請使用 Bun ${bunVersion}，目前為 ${Bun.version}`);

function resolveBrowserExecutable(): string {
  const candidates = [
    process.env.DANCE_STAMP_CHROMIUM,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => !!p);
  const found = candidates.find(p => existsSync(p));
  if (!found) throw new Error('找不到本機 Chrome / Chromium 執行檔，請設定 DANCE_STAMP_CHROMIUM。');
  return found;
}

const directory = resolve(root, 'output', `mve4-genai-webmcp-${Date.now()}`);
const lock = resolve(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'dance-stamp-p0-media-test.lock');
const nonce = randomUUID();

writeFileSync(lock, JSON.stringify({ owner: 'ai-mve4-genai-webmcp', pid: process.pid, nonce }), { flag: 'wx' });

const evidence: Record<string, any> = {
  scope: 'MVE-4/5 local Chrome LanguageModel & WebMCP probe with Tier-0 fallback verification (synthetic IR).',
  started: new Date().toISOString(),
  probe: null,
  errors: [],
};
const save = () => {
  if (existsSync(directory)) writeFileSync(resolve(directory, 'run.json'), JSON.stringify(evidence, null, 2));
};

let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let attempted = false;
let closed = false;

try {
  mkdirSync(directory, { recursive: true });
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, 'note-drafts.ts')],
    target: 'browser',
    format: 'esm',
    write: false,
  });
  assert(built.success && built.outputs.length === 1, '無法編譯 note-drafts.ts');
  const noteDraftsJs = await built.outputs[0].text();

  const html = readFileSync(resolve(import.meta.dir, 'mve4-page.html'));
  const runnerJs = readFileSync(resolve(import.meta.dir, 'mve4-runner.js'));

  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/') return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      if (url.pathname === '/mve4-runner.js') return new Response(runnerJs, { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });
      if (url.pathname === '/note-drafts.js') return new Response(noteDraftsJs, { headers: { 'Content-Type': 'application/javascript; charset=utf-8' } });
      return new Response('Not found', { status: 404 });
    },
  });

  const ref = makeSyntheticPoseSequence({ durationMs: 16_000 });
  const self = makeSyntheticPoseSequence({
    durationMs: 16_000,
    scale: 0.72,
    dx: 0.12,
    dy: -0.06,
    leftArmDeltaAtMs: { start: 3500, end: 4600, deltaDeg: -28 },
    hipLiftAtMs: { start: 8000, end: 9000, deltaPct: 12 },
    localLagAtMs: { start: 11000, end: 14000, lagMs: 200 },
  });
  const ir = buildDanceSemanticIR(ref, self, { offsetMs: 0 });

  const executablePath = resolveBrowserExecutable();
  attempted = true;
  // 保留 Chromium 預設沙箱（與 scripts/benchmark-follow.ts 一致）。
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--mute-audio'],
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', err => evidence.errors.push(`pageerror: ${err.message}`));

  await page.goto(String(server.url), { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof (globalThis as any).__runMve4Probe === 'function');
  const probeResult = await page.evaluate(inputIr => (globalThis as any).__runMve4Probe(inputIr), ir);
  evidence.probe = probeResult;

  assert(probeResult.tier0Fallback.validation.ok, 'Tier 0 接地檢驗失敗');
  assert(probeResult.tier0Fallback.draftsCount === 3, 'Tier 0 應產出 3 筆草稿');
  if (probeResult.languageModel.multimodalExecuted) {
    assert(probeResult.languageModel.builtInValidation?.ok, 'Chrome Built-in AI 輸出未通過接地守衛');
  }
  assert(probeResult.webMcp.allValidToolCallsOk, 'WebMCP / ToolRegistry 正常工具呼叫失敗');
  assert(probeResult.webMcp.rejectGuardOk, '越界與評分拒絕後未能完整保留原狀態');

  console.table([
    { probe: 'Chrome LanguageModel API', status: probeResult.languageModel.apiPresent ? 'PRESENT' : 'ABSENT', detail: JSON.stringify(probeResult.languageModel.availability) },
    { probe: 'Tier 0 Deterministic Fallback', status: probeResult.tier0Fallback.validation.ok ? 'PASS' : 'FAIL', detail: `${probeResult.tier0Fallback.draftsCount} drafts in ${probeResult.tier0Fallback.elapsedMs}ms` },
    { probe: 'WebMCP document.modelContext', status: probeResult.webMcp.webMcpDocumentNative ? 'NATIVE' : 'ABSENT (fallback tested)', detail: `toolsOk=${probeResult.webMcp.allValidToolCallsOk}, rejectGuard=${probeResult.webMcp.rejectGuardOk}` },
  ]);

  evidence.status = evidence.errors.length === 0 ? 'passed' : 'failed';
  if (evidence.status !== 'passed') process.exitCode = 1;
  await context.close();
} catch (error) {
  evidence.status = 'failed';
  evidence.failure = String(error);
  process.exitCode = 1;
  console.error(error);
} finally {
  let failure: unknown;
  try {
    if (browser) {
      let auditError: unknown;
      try {
        const cdp = await browser.newBrowserCDPSession();
        const info = await cdp.send('SystemInfo.getProcessInfo');
        assert(info.processInfo.length && info.processInfo.every((row: any) => Number.isSafeInteger(row.id) && row.id > 0), '缺少自有 PID');
        evidence.knownProcessIds = info.processInfo.map((row: any) => row.id);
      } catch (error) {
        auditError = error;
        evidence.processAuditError = String(error);
      }
      await browser.close();
      assert(!auditError, '程序稽核失敗，保留鎖');
      for (let attempt = 0; attempt < 40; attempt++) {
        const state = Bun.spawnSync(['ps', '-p', evidence.knownProcessIds.join(','), '-o', 'pid=,stat=,comm=']);
        assert([0, 1].includes(state.exitCode) && !state.stderr.length);
        evidence.remainingProcesses = state.stdout.toString().trim();
        if (!evidence.remainingProcesses) break;
        await Bun.sleep(100);
      }
      assert.equal(evidence.remainingProcesses, '', '自有瀏覽器程序未全退出，保留鎖');
      closed = true;
    }
    assert(!attempted || closed, '瀏覽器關閉狀態未知，保留鎖');
  } catch (error) {
    failure = error;
    evidence.browserCleanupFailure = String(error);
  }
  try {
    if (server) {
      const url = server.url;
      await server.stop(true);
      assert.equal(await fetch(String(url)).then(() => true, () => false), false, '自有主機仍可連線');
    }
    evidence.serverStopped = true;
  } catch (error) {
    failure ||= error;
    evidence.serverCleanupFailure = String(error);
  }
  try {
    assert(!failure && evidence.serverStopped, '自有資源未確認，保留鎖');
    if (!attempted || closed) {
      assert.equal(JSON.parse(readFileSync(lock, 'utf8')).nonce, nonce);
      unlinkSync(lock);
      evidence.lockReleased = true;
    }
  } catch (error) {
    failure ||= error;
    evidence.lockCleanupFailure = String(error);
  }
  if (failure) {
    evidence.cleanupFailure = String(failure);
    evidence.status = 'failed';
    process.exitCode = 1;
  }
  evidence.finished = new Date().toISOString();
  save();
  console.log(JSON.stringify({ directory, status: evidence.status, lockReleased: evidence.lockReleased }));
}
