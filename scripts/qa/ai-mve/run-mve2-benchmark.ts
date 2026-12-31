/* 檔案用途：MVE-2 隔離瀏覽器基準排程器，比較現行 seek+EfficientDet 與 VideoSampleSink+PoseLandmarker。所在層：scripts/qa/ai-mve。主要關聯：mve2-runner.js、benchmark-follow.ts。 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, constants, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { ensureVisionModel } from '../../web-assets';

const root = resolve(import.meta.dir, '../../..');
const bunVersion = readFileSync(resolve(root, '.bun-version'), 'utf8').trim();
assert.equal(Bun.version, bunVersion, `請使用 Bun ${bunVersion}，目前為 ${Bun.version}`);

const POSE_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task';

function parseArgs(argv: string[]) {
  const get = (flag: string) => {
    const idx = argv.indexOf(flag);
    if (idx < 0) return undefined;
    const value = argv[idx + 1];
    // 拒絕緊接的另一個長選項旗標（如 --model --seconds），避免把旗標誤當檔名建立或下載。
    if (!value || value.startsWith('--')) throw new Error(`參數 ${flag} 缺少對應數值`);
    return value;
  };
  const secondsRaw = get('--seconds');
  const seconds = secondsRaw !== undefined ? Number(secondsRaw) : 60;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`--seconds 必須為正有限數值，收到 ${secondsRaw}`);
  }
  const video = get('--video');
  const model = get('--model');
  return {
    videoPath: video ? resolve(video) : undefined,
    seconds,
    modelPath: resolve(model ?? resolve(root, 'output/ai-mve-models/pose_landmarker_lite.task')),
  };
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function runCmd(cmd: string[]) {
  const res = Bun.spawnSync(cmd, { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  assert.equal(res.exitCode, 0, `${cmd[0]} 失敗：${res.stderr.toString()}`);
  return res.stdout.toString().trim();
}

async function ensurePoseModel(modelPath: string) {
  if (existsSync(modelPath)) return;
  mkdirSync(resolve(modelPath, '..'), { recursive: true });
  console.log(`正在下載官方 PoseLandmarker Lite 模型至 ${modelPath}…`);
  const res = await fetch(POSE_MODEL_URL);
  if (!res.ok) throw new Error(`模型下載失敗：HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  writeFileSync(modelPath, bytes);
}

const args = parseArgs(Bun.argv.slice(2));
const directory = resolve(root, 'output', `mve2-pose-benchmark-${Date.now()}`);
const lock = resolve(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'dance-stamp-p0-media-test.lock');
const nonce = randomUUID();
// 在取得全域媒體測試鎖前先確保 .cache 模型備妥，避免冷啟動下載佔用互斥鎖。
const effModelPath = await ensureVisionModel(root);

// 沿用專案原子鎖契約，確保一次只跑一個媒體瀏覽器基準。
writeFileSync(lock, JSON.stringify({ owner: 'ai-mve2-pose-benchmark', pid: process.pid, nonce }), { flag: 'wx' });

const evidence: Record<string, any> = {
  scope: args.videoPath
    ? 'MVE-2 real local video benchmark (local-only, anonymized receipt).'
    : 'MVE-2 synthetic 60s long-GOP benchmark only; not real dance or physical device acceptance.',
  started: new Date().toISOString(),
  results: [],
  errors: [],
};
const save = () => writeFileSync(resolve(directory, 'run.json'), JSON.stringify(evidence, null, 2));

let server: ReturnType<typeof Bun.serve> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let attempted = false;
let closed = false;

try {
  mkdirSync(directory, { recursive: true });
  await ensurePoseModel(args.modelPath);

  evidence.sourceHead = runCmd(['git', 'rev-parse', 'HEAD']);
  evidence.trackedChanges = Boolean(runCmd(['git', 'status', '--porcelain', '--untracked-files=no']));

  const fixturePath = resolve(directory, 'benchmark-input.mp4');
  if (args.videoPath) {
    assert(existsSync(args.videoPath), `找不到指定影片：${args.videoPath}`);
    copyFileSync(args.videoPath, fixturePath, constants.COPYFILE_EXCL);
  } else {
    const image = resolve(root, 'tests/fixtures/follow-person.jpg');
    runCmd([
      'ffmpeg', '-v', 'error', '-n',
      '-f', 'lavfi', '-i', `color=c=0xcccccc:s=960x540:r=30:d=${args.seconds}`,
      '-loop', '1', '-i', image,
      '-f', 'lavfi', '-i', `sine=frequency=660:sample_rate=48000:duration=${args.seconds}`,
      '-filter_complex', "[1:v]scale=320:480[person];[0:v][person]overlay=x='240+180*sin(t/2)':y=30:shortest=1[v]",
      '-map', '[v]', '-map', '2:a', '-t', String(args.seconds),
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-g', '300', '-keyint_min', '300', '-sc_threshold', '0',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', fixturePath,
    ]);
  }

  const probe = JSON.parse(runCmd([
    'ffprobe', '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,r_frame_rate:format=duration', '-of', 'json', fixturePath,
  ]));
  const videoDuration = Number(probe.format.duration);
  const analyzeSeconds = Math.min(args.seconds, Math.floor(videoDuration * 10) / 10);

  const poseModelBytes = readFileSync(args.modelPath);
  const effModelBytes = readFileSync(effModelPath);
  evidence.fixture = {
    synthetic: !args.videoPath,
    width: probe.streams[0].width,
    height: probe.streams[0].height,
    rFrameRate: probe.streams[0].r_frame_rate,
    durationSeconds: Number(videoDuration.toFixed(3)),
    analyzedSeconds: analyzeSeconds,
    bytes: statSync(fixturePath).size,
    ...(args.videoPath ? {} : { sha256: sha256(readFileSync(fixturePath)) }),
  };
  evidence.models = {
    efficientDet: { bytes: effModelBytes.byteLength, sha256: sha256(effModelBytes) },
    poseLandmarkerLite: { bytes: poseModelBytes.byteLength, sha256: sha256(poseModelBytes) },
  };
  evidence.environment = {
    bun: Bun.version,
    platform: process.platform,
    cpu: process.platform === 'darwin' ? runCmd(['sysctl', '-n', 'machdep.cpu.brand_string']) : runCmd(['uname', '-m']),
    os: process.platform === 'darwin' ? runCmd(['sw_vers', '-productVersion']) : runCmd(['uname', '-sr']),
  };

  const simdJs = readFileSync(resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js'), 'utf8')
    .replaceAll(JSON.stringify(['', 'home', 'web_user'].join('/')), '"/home/example"');
  const nosimdJs = readFileSync(resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js'), 'utf8')
    .replaceAll(JSON.stringify(['', 'home', 'web_user'].join('/')), '"/home/example"');

  const routeMap = new Map<string, { file?: string; text?: string; mime: string }>([
    ['/', { file: resolve(import.meta.dir, 'mve2-page.html'), mime: 'text/html; charset=utf-8' }],
    ['/mve2-runner.js', { file: resolve(import.meta.dir, 'mve2-runner.js'), mime: 'text/javascript' }],
    ['/mediabunny.mjs', { file: resolve(root, 'node_modules/mediabunny/dist/bundles/mediabunny.mjs'), mime: 'text/javascript' }],
    ['/vision-bundle.js', { file: resolve(root, 'node_modules/@mediapipe/tasks-vision/vision_bundle.js'), mime: 'text/javascript' }],
    ['/vision-simd.js', { text: simdJs, mime: 'text/javascript' }],
    ['/vision-simd.wasm', { file: resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm'), mime: 'application/wasm' }],
    ['/vision-wasm.js', { text: nosimdJs, mime: 'text/javascript' }],
    ['/vision-wasm.wasm', { file: resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm'), mime: 'application/wasm' }],
    ['/efficientdet.tflite', { file: effModelPath, mime: 'application/octet-stream' }],
    ['/pose-landmarker.task', { file: args.modelPath, mime: 'application/octet-stream' }],
    ['/fixture.video', { file: fixturePath, mime: extname(fixturePath).toLowerCase() === '.mov' ? 'video/quicktime' : 'video/mp4' }],
  ]);

  const csp = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob:; media-src 'self' blob:; img-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      const entry = routeMap.get(url.pathname);
      if (!entry) return new Response('not found', { status: 404 });
      const headers = { 'Cache-Control': 'no-store', 'Content-Type': entry.mime, 'Content-Security-Policy': csp };
      return new Response(entry.text ?? Bun.file(entry.file!), { headers });
    },
  });

  const executablePath = process.env.DANCE_STAMP_CHROMIUM
    || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : Bun.which('google-chrome'));
  assert(executablePath && existsSync(executablePath), '找不到本機 Chrome 執行檔');

  attempted = true;
  browser = await chromium.launch({ executablePath, headless: true, args: ['--mute-audio', '--enable-unsafe-swiftshader'] });
  evidence.environment.browser = browser.version();

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.setDefaultTimeout(300_000);
  await page.goto(String(server.url));

  const modes = [
    'baseline-seek-efficientdet',
    'mediabunny-efficientdet',
    'mediabunny-pose-cpu',
    'mediabunny-pose-gpu',
    'mediabunny-export-10s',
  ];

  for (const mode of modes) {
    try {
      const result = await page.evaluate(
        opts => (globalThis as any).__runMve2(opts),
        { mode, startSec: 0, endSec: analyzeSeconds, hz: 8 },
      );
      evidence.results.push(result);
    } catch (error) {
      // GPU delegate 在部分無頭環境可能不支援，誠實記錄失敗但不覆蓋其餘組別。
      evidence.results.push({ mode, failed: true, error: String(error) });
    }
    save();
  }

  const baseline = evidence.results.find((r: any) => r.mode === 'baseline-seek-efficientdet' && !r.failed);
  const summaryRows = evidence.results.map((r: any) => {
    if (r.failed) return { mode: r.mode, status: 'FAILED', totalMs: '-', fps: '-', speedup: '-', detectionRate: '-', error: r.error.slice(0, 80) };
    if (r.mode === 'mediabunny-export-10s') {
      return {
        mode: r.mode,
        status: 'OK',
        totalMs: r.totalExportMs,
        fps: `${r.framesEncoded}f`,
        speedup: `${r.realtimeSpeedup}x vs 1x realtime`,
        detectionRate: `bytes=${r.outputBytes}`,
        error: '',
      };
    }
    const speedup = baseline ? `${(baseline.totalAnalysisMs / r.totalAnalysisMs).toFixed(2)}x` : '-';
    return {
      mode: r.mode,
      status: 'OK',
      totalMs: r.totalAnalysisMs,
      fps: r.framesPerSecond,
      speedup,
      detectionRate: r.detectionRate,
      error: `decode=${r.decode.totalMs}ms infer=${r.infer.totalMs}ms`,
    };
  });
  console.table(summaryRows);
  // 只有選用的 GPU delegate 在無頭環境不支援時可容許失敗；其餘基準模式失敗必須讓狀態與退出碼同步失敗。
  const optionalModes = new Set(['mediabunny-pose-gpu']);
  const requiredFailures = evidence.results.filter((r: any) => r.failed && !optionalModes.has(r.mode));
  if (requiredFailures.length > 0) {
    evidence.requiredFailures = requiredFailures.map((r: any) => ({ mode: r.mode, error: r.error }));
    process.exitCode = 1;
  }
  evidence.status = evidence.errors.length === 0 && requiredFailures.length === 0 ? 'passed' : 'failed';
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
