/* 檔案用途：執行 MVE-1 本機音訊自動對時（支援合成基準與真實本機檔案）。所在層：scripts/qa/ai-mve。主要關聯：audio-sync.ts、docs/evidence/ai-native-mve-benchmarks.md。 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { estimateAudioOffset } from './audio-sync';

const SAMPLE_RATE = 8000;
const root = resolve(import.meta.dir, '../../..');

function decodePcmViaFfmpeg(filePath: string): Float32Array {
  const result = Bun.spawnSync(
    ['ffmpeg', '-v', 'error', '-i', filePath, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', '-'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  if (result.exitCode !== 0) {
    throw new Error(`FFmpeg 解碼音訊失敗（${basename(filePath)}）：${result.stderr.toString()}`);
  }
  const buf = result.stdout;
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

function writeWav(filePath: string, pcm: Float32Array, sampleRate = SAMPLE_RATE): void {
  const dataBytes = pcm.length * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < pcm.length; i++) {
    const clamped = Math.max(-1, Math.min(1, pcm[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  writeFileSync(filePath, buffer);
}

/** 建立非週期性多頻 Salsa 節奏合成參考音訊，避免等距純拍點造成互相關週期混疊。 */
export function buildSyntheticDanceTrack(seconds = 24, sampleRate = SAMPLE_RATE): Float32Array {
  const pcm = new Float32Array(seconds * sampleRate);
  // 決定性 PRNG 產生多樣音高與切分微調，模擬真實歌曲段落差異。
  let seed = 0x51a7c0de;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const claveBeats = [0, 0.38, 0.78, 1.32, 1.75];
  let t = 0.25;
  let bar = 0;
  while (t < seconds - 0.5) {
    const barScale = 1.9 + 0.12 * Math.sin(bar * 1.3);
    for (let hit = 0; hit < claveBeats.length; hit++) {
      const onset = t + claveBeats[hit] + (rand() - 0.5) * 0.04;
      const start = Math.floor(onset * sampleRate);
      const len = Math.floor(0.14 * sampleRate);
      const baseFreq = hit === 0 ? 140 + (bar % 5) * 28 : 420 + ((bar * 3 + hit) % 7) * 95;
      const amp = 0.45 + 0.3 * rand();
      for (let i = 0; i < len && start + i < pcm.length; i++) {
        const dt = i / sampleRate;
        const env = Math.exp(-dt * 24);
        pcm[start + i] += amp * env * (Math.sin(2 * Math.PI * baseFreq * dt) + 0.5 * Math.sin(2 * Math.PI * baseFreq * 1.5 * dt));
      }
    }
    t += barScale;
    bar++;
  }
  return pcm;
}

function ffmpegTransform(args: string[]): void {
  const result = Bun.spawnSync(['ffmpeg', '-v', 'error', '-y', ...args], { stderr: 'pipe' });
  assert.equal(result.exitCode, 0, `FFmpeg 失敗：${result.stderr.toString()}`);
}

function buildPeriodicClickTrack(seconds = 24, intervalSec = 0.5, sampleRate = SAMPLE_RATE): Float32Array {
  const pcm = new Float32Array(seconds * sampleRate);
  const step = Math.round(intervalSec * sampleRate);
  const len = Math.floor(0.05 * sampleRate);
  for (let start = Math.round(0.25 * sampleRate); start + len < pcm.length; start += step) {
    for (let i = 0; i < len; i++) {
      const dt = i / sampleRate;
      pcm[start + i] = 0.7 * Math.exp(-dt * 45) * Math.sin(2 * Math.PI * 1000 * dt);
    }
  }
  return pcm;
}

function runSyntheticSuite(outputDir: string): void {
  mkdirSync(outputDir, { recursive: true });
  const refWav = resolve(outputDir, 'ref.wav');
  const refPcm = buildSyntheticDanceTrack(24, SAMPLE_RATE);
  writeWav(refWav, refPcm, SAMPLE_RATE);
  const clickWav = resolve(outputDir, 'periodic-ref.wav');
  const clickPcm = buildPeriodicClickTrack(24, 0.5, SAMPLE_RATE);
  writeWav(clickWav, clickPcm, SAMPLE_RATE);

  const cases: Array<{
    name: string;
    ref?: Float32Array;
    expectConfident: boolean;
    expectedRate: number | null;
    expectedOffsetMs: number | null;
    maxAbsErrorMs?: number;
    buildSelf: (wavPath: string) => void;
  }> = [
    {
      name: 'clean-pos-offset',
      expectConfident: true,
      expectedRate: 1,
      expectedOffsetMs: 3200,
      buildSelf: wav => ffmpegTransform(['-i', refWav, '-af', 'adelay=3200|3200', '-t', '22', '-ar', String(SAMPLE_RATE), '-ac', '1', wav]),
    },
    {
      name: 'clean-neg-offset',
      expectConfident: true,
      expectedRate: 1,
      expectedOffsetMs: -2450,
      buildSelf: wav => ffmpegTransform(['-ss', '2.45', '-i', refWav, '-t', '18', '-ar', String(SAMPLE_RATE), '-ac', '1', wav]),
    },
    {
      name: 'reverb-noisy-room',
      expectConfident: true,
      expectedRate: 1,
      expectedOffsetMs: 1850,
      buildSelf: wav =>
        ffmpegTransform([
          '-i', refWav,
          '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.055:sample_rate=8000:duration=24',
          '-filter_complex', '[0:a]adelay=1850|1850,highpass=f=180,lowpass=f=3600,aecho=0.8:0.7:45|95:0.35|0.2[sig];[sig][1:a]amix=inputs=2:duration=first:normalize=0',
          '-t', '22', '-ar', String(SAMPLE_RATE), '-ac', '1', wav,
        ]),
    },
    {
      name: 'slow-0.75x-noisy',
      expectConfident: true,
      expectedRate: 0.75,
      expectedOffsetMs: 1500,
      buildSelf: wav =>
        ffmpegTransform([
          '-i', refWav,
          '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.045:sample_rate=8000:duration=28',
          '-filter_complex', '[0:a]atempo=0.75,adelay=1500|1500,highpass=f=180,lowpass=f=3500,aecho=0.8:0.7:40|85:0.3|0.18[sig];[sig][1:a]amix=inputs=2:duration=first:normalize=0',
          '-t', '26', '-ar', String(SAMPLE_RATE), '-ac', '1', wav,
        ]),
    },
    {
      // 補齊 Issue #269 明確要求之 0.5× 慢速基準（24s 拉長為 48s，加上延遲需足夠雜訊長度）。
      name: 'slow-0.5x-noisy',
      expectConfident: true,
      expectedRate: 0.5,
      expectedOffsetMs: 1500,
      maxAbsErrorMs: 60,
      buildSelf: wav =>
        ffmpegTransform([
          '-i', refWav,
          '-f', 'lavfi', '-i', 'anoisesrc=color=pink:amplitude=0.035:sample_rate=8000:duration=52',
          '-filter_complex', '[0:a]atempo=0.5,adelay=1500|1500,highpass=f=180,lowpass=f=3500,aecho=0.8:0.7:40|85:0.3|0.18[sig];[sig][1:a]amix=inputs=2:duration=first:normalize=0',
          '-t', '50', '-ar', String(SAMPLE_RATE), '-ac', '1', wav,
        ]),
    },
    {
      // 負向控制：固定等距節拍器缺乏唯一時間峰，必須誠實回傳 confident=false。
      name: 'periodic-metronome-reject',
      ref: clickPcm,
      expectConfident: false,
      expectedRate: null,
      expectedOffsetMs: null,
      buildSelf: wav => ffmpegTransform(['-i', clickWav, '-af', 'adelay=1500|1500', '-t', '22', '-ar', String(SAMPLE_RATE), '-ac', '1', wav]),
    },
  ];

  const results = cases.map(item => {
    const selfWav = resolve(outputDir, `${item.name}.wav`);
    item.buildSelf(selfWav);
    const selfPcm = decodePcmViaFfmpeg(selfWav);
    const res = estimateAudioOffset(item.ref ?? refPcm, selfPcm, SAMPLE_RATE);
    const errorMs = item.expectedOffsetMs === null ? null : res.offsetMs - item.expectedOffsetMs;
    const maxErr = item.maxAbsErrorMs ?? 40;
    const passed = item.expectConfident
      ? res.confident && res.rate === item.expectedRate && errorMs !== null && Math.abs(errorMs) <= maxErr && res.elapsedMs < 500
      : !res.confident && res.elapsedMs < 500;
    return {
      case: item.name,
      expectConfident: item.expectConfident,
      expectedRate: item.expectedRate,
      detectedRate: res.rate,
      expectedOffsetMs: item.expectedOffsetMs,
      detectedOffsetMs: res.offsetMs,
      errorMs,
      correlation: res.correlation,
      confidenceRatio: res.confidenceRatio,
      confident: res.confident,
      elapsedMs: res.elapsedMs,
      passed,
      candidates: res.candidates,
    };
  });

  const receipt = {
    scope: 'MVE-1 synthetic audio auto-sync benchmark (no real dance audio).',
    timestamp: new Date().toISOString(),
    sampleRate: SAMPLE_RATE,
    thresholds: { maxAbsErrorMs: 40, slowHalfMaxAbsErrorMs: 60, maxDspElapsedMs: 500 },
    allPassed: results.every(r => r.passed),
    results,
  };
  writeFileSync(resolve(outputDir, 'run.json'), JSON.stringify(receipt, null, 2));
  console.table(results.map(({ case: name, expectedRate, detectedRate, expectedOffsetMs, detectedOffsetMs, errorMs, correlation, confidenceRatio, confident, elapsedMs, passed }) => ({
    case: name, expectedRate, detectedRate, expectedOffsetMs, detectedOffsetMs, errorMs, correlation, confidenceRatio, confident, elapsedMs, passed,
  })));
  console.log(`收據已寫入：${outputDir}/run.json`);
  if (!receipt.allPassed) process.exitCode = 1;
}

function runRealFiles(refPath: string, selfPath: string, rates: number[], anonymize: boolean): void {
  const refPcm = decodePcmViaFfmpeg(refPath);
  const selfPcm = decodePcmViaFfmpeg(selfPath);
  const result = estimateAudioOffset(refPcm, selfPcm, SAMPLE_RATE, { rates });
  const suggestedRecipe = result.offsetMs >= 0
    ? { A_sec: 0, C_sec: Number((result.offsetMs / 1000).toFixed(3)), rate: result.rate }
    : { A_sec: Number(((-result.offsetMs / 1000) * result.rate).toFixed(3)), C_sec: 0, rate: result.rate };

  const output = {
    scope: 'MVE-1 local audio auto-sync measurement (local-only, never upload).',
    refDurationSec: Number((refPcm.length / SAMPLE_RATE).toFixed(2)),
    selfDurationSec: Number((selfPcm.length / SAMPLE_RATE).toFixed(2)),
    ...(anonymize ? {} : { refLabel: basename(refPath), selfLabel: basename(selfPath) }),
    ...result,
    suggestedRecipe,
  };
  console.log(JSON.stringify(output, null, 2));
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const getArg = (flag: string) => {
    const idx = args.indexOf(flag);
    if (idx < 0) return undefined;
    const value = args[idx + 1];
    // 拒絕緊接的另一個長選項旗標（如 --output --anonymize），避免把旗標誤當路徑。
    if (!value || value.startsWith('--')) {
      console.error(`參數 ${flag} 缺少對應數值`);
      process.exit(1);
    }
    return value;
  };
  if (args.includes('--synthetic')) {
    const outValue = getArg('--output');
    const outDir = outValue
      ? resolve(root, outValue)
      : resolve(root, 'output', `mve1-audio-sync-${Date.now()}`);
    runSyntheticSuite(outDir);
  } else {
    const refPath = getArg('--ref');
    const selfPath = getArg('--self');
    if (!refPath || !selfPath) {
      console.error('用法：bun --no-env-file scripts/qa/ai-mve/run-audio-sync.ts --synthetic | --ref <老師片> --self <自己片> [--rates 1,0.75,0.5] [--anonymize]');
      process.exit(1);
    }
    const ratesRaw = getArg('--rates');
    let rates = [1, 0.75, 0.5];
    if (ratesRaw !== undefined) {
      const tokens = ratesRaw.split(',').map(s => s.trim()).filter(Boolean);
      const parsed = tokens.map(Number);
      // 明確拒絕無效倍率，避免靜默濾掉錯誤參數後產生空候選清單。
      if (tokens.length === 0 || parsed.some(n => !Number.isFinite(n) || n <= 0)) {
        console.error(`無效的 --rates 參數：${ratesRaw}（須為逗號分隔之正數）`);
        process.exit(1);
      }
      rates = parsed;
    }
    runRealFiles(resolve(refPath), resolve(selfPath), rates, args.includes('--anonymize'));
  }
}
