/* 檔案用途：驗證純 JS 音軌自動對拍 DSP 核心的降採樣精度、18 組合成 Salsa 正例、7 組誠實拒絕與 <8MiB 資源預算。所在層：純媒體單元測試。主要關聯：web/audio-sync-dsp.js、scripts/benchmark-audio-sync.ts。 */

import { expect, test } from 'bun:test';
import {
  ALLOWED_RATES,
  FFT_FRAME_SIZE,
  SYNC_THRESHOLDS,
  TARGET_SAMPLE_RATE,
  alignAudioEnvelopes,
  alignAudioPcm,
  createDownsampler,
  downsampleTo8kMono,
  extractOnsetEnvelope,
  fftRadix2,
  resampleEnvelope,
} from '../../web/audio-sync-dsp.js';
import {
  POSITIVE_CASES,
  buildNegativeCases,
  createPrng,
  measureTypedArrayAllocation,
  runPositiveCase,
  runStress60x120,
  shiftPcmByOffset,
  synthesizeSalsaTrack,
} from '../../scripts/benchmark-audio-sync.js';

test('串流抗混疊降採樣器正確混音、截斷上限並抑制 6kHz 混疊訊號', () => {
  const sourceRate = 48000;
  const durationSec = 1;
  const len = sourceRate * durationSec;
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sourceRate;
    // 左聲道放 1kHz 帶內訊號、右聲道同相疊加，另混入應被 3.4kHz LPF 衰減的 6kHz 帶外高頻
    const inBand = 0.6 * Math.sin(2 * Math.PI * 1000 * t);
    const outBand = 0.6 * Math.sin(2 * Math.PI * 6000 * t);
    left[i] = inBand + outBand;
    right[i] = inBand + outBand;
  }

  // 分多段不規則大小 chunk 推入，驗證跨分塊線性插值不漂移
  const ds = createDownsampler(sourceRate, 8000);
  for (let start = 0; start < len; start += 1024) {
    const end = Math.min(len, start + 1024);
    ds.push([left.subarray(start, end), right.subarray(start, end)]);
  }
  const mono8k = ds.finish();
  expect(mono8k.length).toBe(TARGET_SAMPLE_RATE);

  // 量測純 1kHz vs 純 6kHz／12kHz 各自降採樣後的穩態 RMS，驗證二階 3.4kHz Butterworth 抗混疊衰減（6kHz > 10dB、12kHz > 20dB）
  const only1k = new Float32Array(len);
  const only6k = new Float32Array(len);
  const only12k = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sourceRate;
    only1k[i] = Math.sin(2 * Math.PI * 1000 * t);
    only6k[i] = Math.sin(2 * Math.PI * 6000 * t);
    only12k[i] = Math.sin(2 * Math.PI * 12000 * t);
  }
  const out1k = downsampleTo8kMono(only1k, sourceRate, 8000);
  const out6k = downsampleTo8kMono(only6k, sourceRate, 8000);
  const out12k = downsampleTo8kMono(only12k, sourceRate, 8000);
  const rms = (arr: Float32Array) => {
    let s = 0;
    for (let i = 800; i < arr.length; i++) s += arr[i] * arr[i];
    return Math.sqrt(s / (arr.length - 800));
  };
  expect(20 * Math.log10(rms(out1k) / rms(out6k))).toBeGreaterThan(10);
  expect(20 * Math.log10(rms(out1k) / rms(out12k))).toBeGreaterThan(20);

  // 超過 maxSamples 時硬截斷，不寫越界
  const capped = createDownsampler(44100, 123);
  capped.push(new Float32Array(44100));
  expect(capped.finish().length).toBe(123);
});

// CI --coverage 插樁下合成 18 組多軌音訊會跨過 Bun 預設 5 秒單測上限，拆成乾淨與干擾兩項並明確設定 30s 逾時。
test('18 組合成 Salsa 乾淨正向案例皆高信心對齊（<=10ms）', () => {
  for (const spec of POSITIVE_CASES) {
    const clean = runPositiveCase(spec, true);
    expect(clean.result.confident, `${spec.id} clean`).toBe(true);
    expect(clean.absErrorMs, `${spec.id} clean error`).toBeLessThanOrEqual(10);
  }
}, 30_000);

test('18 組合成 Salsa 殘響數拍噪音正向案例皆高信心對齊（<=20ms）', () => {
  for (const spec of POSITIVE_CASES) {
    const degraded = runPositiveCase(spec, false);
    expect(degraded.result.confident, `${spec.id} degraded`).toBe(true);
    expect(degraded.result.reason).toBeNull();
    expect(degraded.absErrorMs, `${spec.id} degraded error`).toBeLessThanOrEqual(20);
  }
}, 30_000);

test('7 組負向誠實拒絕案例達到 0% 假陽性', () => {
  for (const spec of buildNegativeCases()) {
    const result = spec.run();
    expect(result.confident, `${spec.id} must refuse`).toBe(false);
    expect(result.offsetMs).toBeNull();
    if (spec.expectedReason !== 'any-refusal') {
      expect(result.reason, `${spec.id} reason`).toBe(spec.expectedReason);
    }
  }
});

test('邊界條件：短於 3 秒拒絕、非合約速度拋錯、selfWindowStartMs 偏移相加、FFT 防呆', () => {
  const shortPcm = synthesizeSalsaTrack({ durationSec: 2.5, bpm: 180, seed: 7001 });
  const longPcm = synthesizeSalsaTrack({ durationSec: 15, bpm: 180, seed: 7001 });

  const tooShortSelf = alignAudioPcm({ refPcm: longPcm, selfPcm: shortPcm, rate: 1 });
  expect(tooShortSelf.confident).toBe(false);
  expect(tooShortSelf.reason).toBe('segment-too-short');

  // 2 秒老師片段在 r = 0.5 下等於 4 秒練習時間（>= 3 秒）仍可對齊；r = 1 則低於 3 秒必須拒絕
  const ref2s = synthesizeSalsaTrack({ durationSec: 2.0, bpm: 180, seed: 7001 });
  const tooShortRef = alignAudioPcm({ refPcm: ref2s, selfPcm: longPcm, rate: 1 });
  expect(tooShortRef.confident).toBe(false);
  expect(tooShortRef.reason).toBe('segment-too-short');

  expect(ALLOWED_RATES).toEqual([0.5, 0.75, 1]);
  expect(() => resampleEnvelope(new Float32Array(100), 0.85)).toThrow();
  expect(() => alignAudioPcm({ refPcm: longPcm, selfPcm: longPcm, rate: 1.25 })).toThrow();
  expect(() => fftRadix2(new Float64Array(6), new Float64Array(6))).toThrow();

  // selfWindowStartMs 非零視窗偏移正確加回最終 offsetMs
  const refEnv = extractOnsetEnvelope(longPcm).envelope;
  const selfEnv = extractOnsetEnvelope(longPcm).envelope;
  const shifted = alignAudioEnvelopes(refEnv, selfEnv, { rate: 1, selfWindowStartMs: 25_000 });
  expect(shifted.confident).toBe(true);
  expect(shifted.offsetMs).toBe(25_000);

  // 空訊號與不足一幀不崩潰
  expect(extractOnsetEnvelope(new Float32Array(FFT_FRAME_SIZE - 1)).envelope.length).toBe(0);

  // 44.1kHz 非整除步長（220.5 樣本／5ms）須維持精確 200Hz 格線，30 秒片段大偏移不得累積漂移
  const sr441 = 44100;
  const ref441 = synthesizeSalsaTrack({ durationSec: 30, bpm: 180, sampleRate: sr441, seed: 7044 });
  const shiftSamples = Math.round(18.76 * sr441);
  const self441 = new Float32Array(shiftSamples + ref441.length);
  self441.set(ref441, shiftSamples);
  const aligned441 = alignAudioPcm({ refPcm: ref441, selfPcm: self441, rate: 1, sampleRate: sr441 });
  expect(aligned441.confident).toBe(true);
  expect(Math.abs((aligned441.offsetMs ?? 0) - 18760)).toBeLessThanOrEqual(10);
});

// 直接執行單輪 60s × 120s 壓力對拍並保留 30s 逾時，避免在 --coverage 插樁下重複跑完整套件而超時。
test('60s 老師 × 120s 自己極限對拍誤差 <= 20ms 且總 TypedArray 記憶體 < 8 MiB', () => {
  const stress = runStress60x120(1);
  expect(stress.confident).toBe(true);
  expect(stress.absErrorMs).toBeLessThanOrEqual(20);
  expect(stress.totalTypedArrayBytes).toBeLessThan(8 * 1024 * 1024);

  // 另驗證 measureTypedArrayAllocation 確實能捕捉內部 TypedArray 配置
  const probe = measureTypedArrayAllocation(() => new Float32Array(1024));
  expect(probe.allocatedBytes).toBe(4096);
}, 30_000);

test('擴充邊界：近零訊號、極短重疊、非法速率、0.5x 慢速及硬削波／高噪聲行為', () => {
  const ref = synthesizeSalsaTrack({ durationSec: 15, bpm: 180, seed: 8101 });

  // 1. 純靜音與低於 minSignalRms (1e-4) 的近零訊號都必須誠實拒絕。
  const nearZero = new Float32Array(ref.length);
  for (let i = 0; i < nearZero.length; i++) nearZero[i] = 1e-5 * Math.sin(i * 0.1);
  const zeroRes = alignAudioPcm({ refPcm: ref, selfPcm: new Float32Array(ref.length), rate: 1 });
  const nearZeroSelf = alignAudioPcm({ refPcm: ref, selfPcm: nearZero, rate: 1 });
  const nearZeroRef = alignAudioPcm({ refPcm: nearZero, selfPcm: ref, rate: 1 });
  for (const res of [zeroRes, nearZeroSelf, nearZeroRef]) {
    expect(res.confident).toBe(false);
    expect(res.offsetMs).toBeNull();
    expect(res.reason).toBe('insufficient-onset-energy');
  }
  expect(nearZeroSelf.selfRms).toBeLessThan(SYNC_THRESHOLDS.minSignalRms);
  expect(nearZeroSelf.selfOnsets).toBe(0);

  // 2. 小於 minOverlapMs (3000ms) 的極短包絡或 0.5x 速率下不足 3 秒練習時長皆拒絕。
  const shortEnv = new Float32Array(599).fill(0.5);
  const longEnv = new Float32Array(1200).fill(0.5);
  const shortEnvRes = alignAudioEnvelopes(shortEnv, longEnv, { rate: 1 });
  expect(shortEnvRes.confident).toBe(false);
  expect(shortEnvRes.reason).toBe('segment-too-short');

  const ref1490Ms = synthesizeSalsaTrack({ durationSec: 1.49, bpm: 180, seed: 8102 });
  const halfRateTooShort = alignAudioPcm({ refPcm: ref1490Ms, selfPcm: ref, rate: 0.5 });
  expect(halfRateTooShort.confident).toBe(false);
  expect(halfRateTooShort.reason).toBe('segment-too-short');

  // 3. 明確驗證 0.5x 慢速在足夠練習時長下可高信心對準，且合約外速率一律拋錯。
  const refSlow = synthesizeSalsaTrack({ durationSec: 12, bpm: 180, seed: 8103 });
  const selfSlow = synthesizeSalsaTrack({ durationSec: 24, bpm: 180, seed: 8103, timeStretchRate: 0.5 });
  const alignedHalf = alignAudioPcm({
    refPcm: refSlow,
    selfPcm: shiftPcmByOffset(selfSlow, 1600),
    rate: 0.5,
  });
  expect(alignedHalf.confident).toBe(true);
  expect(Math.abs((alignedHalf.offsetMs ?? 0) - 1600)).toBeLessThanOrEqual(10);

  for (const badRate of [0, -0.5, 0.25, 0.6, 1.5, 2, NaN, Infinity]) {
    expect(() => resampleEnvelope(longEnv, badRate)).toThrow();
    expect(() => alignAudioEnvelopes(longEnv, longEnv, { rate: badRate })).toThrow();
    expect(() => alignAudioPcm({ refPcm: ref, selfPcm: ref, rate: badRate })).toThrow();
  }

  // 4. 硬削波（hard-clipped）等距方波鼓點觸發週期歧義拒絕；硬削波高增益雜訊則觸發低相關拒絕。
  const hardDrum = new Float32Array(15 * TARGET_SAMPLE_RATE);
  for (let beat = 0; beat < 30; beat++) {
    const start = beat * 4000;
    for (let k = 0; k < 200 && start + k < hardDrum.length; k++) hardDrum[start + k] = k % 2 === 0 ? 1 : -1;
  }
  const clippedDrumRes = alignAudioPcm({
    refPcm: hardDrum,
    selfPcm: shiftPcmByOffset(hardDrum, 900),
    rate: 1,
  });
  expect(clippedDrumRes.confident).toBe(false);
  expect(clippedDrumRes.offsetMs).toBeNull();
  expect(clippedDrumRes.reason).toBe('ambiguous-periodic-peaks');

  const rand = createPrng(8104);
  const clippedNoise = new Float32Array(ref.length);
  for (let i = 0; i < clippedNoise.length; i++) clippedNoise[i] = Math.max(-1, Math.min(1, (rand() * 2 - 1) * 10));
  const clippedNoiseRes = alignAudioPcm({ refPcm: ref, selfPcm: clippedNoise, rate: 1 });
  expect(clippedNoiseRes.confident).toBe(false);
  expect(clippedNoiseRes.offsetMs).toBeNull();
  expect(clippedNoiseRes.reason).toBe('low-correlation');
});
