/* 檔案用途：合成 Salsa 多軌音訊與基準評估工具，輸出對拍誤差、拒絕率、運算耗時與記憶體配置；不進產品包。所在層：開發基準工具。主要關聯：web/audio-sync-dsp.js、tests/unit/audioSyncDsp.test.ts。 */

import {
  HOP_MS,
  MAX_REF_PRACTICE_MS,
  MAX_SELF_WINDOW_MS,
  SYNC_THRESHOLDS,
  TARGET_SAMPLE_RATE,
  alignAudioPcm,
} from '../web/audio-sync-dsp.js';

export interface SalsaSynthOptions {
  durationSec: number;
  bpm?: number;
  seed?: number;
  sampleRate?: number;
  pattern?: 'salsa-2-3' | 'rock-straight' | 'metronome';
  /** 設為 0.5 / 0.75 可產生保調時間拉伸的慢放音樂事件；若要自然變調慢放，請用 resamplePcmRate。 */
  timeStretchRate?: number;
}

export interface DegradeOptions {
  seed: number;
  reverb?: boolean;
  highPassHz?: number;
  vocalCountingDb?: number;
  footsteps?: boolean;
  noiseSnrDb?: number;
  sampleRate?: number;
}

/** 固定種子 Mulberry32 PRNG，確保所有合成聲音與 CI 測試 100% 可重現。 */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addTransient(
  out: Float32Array,
  startSample: number,
  durationSamples: number,
  sampleRate: number,
  freqHz: number,
  decay: number,
  amp: number,
  noiseMix = 0,
  rand?: () => number,
): void {
  const end = Math.min(out.length, startSample + durationSamples);
  for (let n = Math.max(0, startSample); n < end; n++) {
    const t = (n - startSample) / sampleRate;
    const env = Math.exp(-decay * t);
    const tone = Math.sin(2 * Math.PI * freqHz * t);
    const burst = noiseMix > 0 && rand ? (rand() * 2 - 1) * noiseMix : 0;
    out[n] += amp * env * (tone + burst);
  }
}

/**
 * 合成零版權依賴的多軌 Salsa 音樂（2-3 Son Clave、Tumbao Conga、Cowbell、Bass Montuno
 * 與每 4 小節獨特過門裝飾音），或對照用異構節奏／等距節拍器。
 */
export function synthesizeSalsaTrack(options: SalsaSynthOptions): Float32Array {
  const sampleRate = options.sampleRate ?? TARGET_SAMPLE_RATE;
  const bpm = options.bpm ?? 180;
  const pattern = options.pattern ?? 'salsa-2-3';
  const stretch = options.timeStretchRate ?? 1;
  const seed = options.seed ?? 20261226;
  const rand = createPrng(seed);
  const noiseRand = createPrng(seed + 12345);
  const totalSamples = Math.round(options.durationSec * sampleRate);
  const out = new Float32Array(totalSamples);

  const eighthSec = (60 / bpm / 2) / stretch;
  if (pattern === 'metronome') {
    const beatSec = (60 / bpm) / stretch;
    const totalBeats = Math.floor(options.durationSec / beatSec);
    for (let b = 0; b < totalBeats; b++) {
      const idx = Math.round(b * beatSec * sampleRate);
      addTransient(out, idx, Math.round(0.03 * sampleRate), sampleRate, 1600, 120, 0.55);
    }
    return out;
  }

  if (pattern === 'rock-straight') {
    // 採用獨立曲風與不同起始相位（3/4 華爾滋重音＋反拍破音吉他掃弦，避免鎖在同相位 180 BPM 網格）
    const quarterSec = (60 / bpm) / stretch;
    const totalBeats = Math.floor((options.durationSec - 0.08) / quarterSec);
    for (let b = 0; b < totalBeats; b++) {
      const tBeat = 0.08 + b * quarterSec + (rand() - 0.5) * 0.008;
      const idx = Math.round(tBeat * sampleRate);
      const inMeasure = b % 3;
      if (inMeasure === 0) {
        addTransient(out, idx, Math.round(0.12 * sampleRate), sampleRate, 92, 22, 0.65);
      } else {
        addTransient(out, idx, Math.round(0.07 * sampleRate), sampleRate, 1320 + (b % 5) * 180, 42, 0.45, 0.65, noiseRand);
      }
      if (b % 4 === 2) {
        addTransient(out, idx + Math.round((quarterSec * 0.33) * sampleRate), Math.round(0.05 * sampleRate), sampleRate, 2400, 75, 0.38, 0.5, noiseRand);
      }
    }
    for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i]);
    return out;
  }

  // 2-3 Son Clave 16 個八分音符位置（2 小節一組）
  const claveSteps = new Set([0, 2, 4, 7, 10, 12, 15]);
  const totalEighths = Math.floor(options.durationSec / eighthSec);
  let tCursor = 0;

  // 加入真人演奏微幅律動搖擺（12ms 切分感＋±9ms 微時差＋每小節呼吸感）與非重複段落配置，避免人工結晶週期格線
  for (let step = 0; step < totalEighths; step++) {
    const bar = Math.floor(step / 8);
    const stepInBar = step % 8;
    const stepIn2Bars = step % 16;
    const swingSec = ((stepInBar % 2 === 1 ? 0.012 : 0) + (rand() - 0.5) * 0.018) / stretch;
    const t0 = Math.round((tCursor + swingSec) * sampleRate);
    tCursor += eighthSec * (1 + 0.015 * Math.sin(bar * 0.7 + seed));
    if (t0 >= out.length) break;

    const r = rand();
    // Son Clave 木擊（2150Hz）
    if (claveSteps.has(stepIn2Bars) && r > 0.25) {
      addTransient(out, t0, Math.round(0.04 * sampleRate), sampleRate, 2150, 85, 0.32 * (0.6 + r));
    }
    // Bass Montuno（95–143Hz）
    if ((stepInBar === 0 || stepInBar === 3) && r > 0.2) {
      addTransient(out, t0, Math.round(0.12 * sampleRate), sampleRate, 95 + (bar % 4) * 16, 18, 0.34);
    }
    // 鋼琴 Montuno／銅管重音／Conga Slap（依固定亂數產生非重複樂句）
    if (r > 0.55) {
      addTransient(out, t0, Math.round(0.06 * sampleRate), sampleRate, 1500 + Math.floor(r * 1700), 48, 0.55, 0.6, noiseRand);
    }
    // 每 4 小節尾端 Timbales 過門
    if (bar % 4 === 3 && stepInBar >= 5) {
      addTransient(out, t0, Math.round(0.07 * sampleRate), sampleRate, 2900, 40, 0.65, 0.8, noiseRand);
    }
  }

  // 軟限幅避免多軌疊加削波
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.tanh(out[i]);
  }
  return out;
}

/** 自然變調時間伸縮：將 PCM 直接以速度 rate 播放（音高與拍距同步乘以 rate）。 */
export function timeScalePcmPitchShift(pcm: Float32Array, rate: number): Float32Array {
  const outLen = Math.floor(pcm.length / rate);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * rate;
    const idx0 = Math.floor(pos);
    const idx1 = Math.min(pcm.length - 1, idx0 + 1);
    const frac = pos - idx0;
    out[i] = pcm[idx0] + frac * (pcm[idx1] - pcm[idx0]);
  }
  return out;
}

/** 裁切或平移訊號以製造精確已知 offsetMs（支援正負偏移），模擬自己練習影片截段。 */
export function shiftPcmByOffset(pcm: Float32Array, offsetMs: number, sampleRate = TARGET_SAMPLE_RATE): Float32Array {
  const shiftSamples = Math.round((offsetMs * sampleRate) / 1000);
  if (shiftSamples >= 0) {
    // offsetMs > 0 代表 self 開頭有前置片段，真正的同步點落在 self 的 offsetMs 位置
    const out = new Float32Array(pcm.length + shiftSamples);
    out.set(pcm, shiftSamples);
    return out;
  }
  // offsetMs < 0 代表 self 較晚開始，略過了示範前 |offsetMs|
  const skip = -shiftSamples;
  if (skip >= pcm.length) return new Float32Array(0);
  return pcm.slice(skip);
}

/**
 * 施加真實練舞教室聲學干擾：房間殘響 RIR（RT60=0.6s, DRR -3dB）、手機喇叭 180Hz 高通、
 * 離拍 +45ms 的大聲人聲數拍共振峰（F0=210, F1=720, F2=1240Hz）、55Hz 腳步與背景噪音。
 */
export function degradeWithRoomAndVocals(clean: Float32Array, options: DegradeOptions): Float32Array {
  const sampleRate = options.sampleRate ?? TARGET_SAMPLE_RATE;
  const rand = createPrng(options.seed);
  const work = new Float32Array(clean);

  // 1. 稀疏房間脈衝響應 (RT60 = 0.60s, DRR = -3 dB)
  if (options.reverb !== false) {
    const rirLen = Math.round(0.6 * sampleRate);
    const taps: Array<{ delay: number; gain: number }> = [];
    let tailEnergy = 0;
    for (let t = Math.round(0.015 * sampleRate); t < rirLen; t += Math.round((0.008 + rand() * 0.014) * sampleRate)) {
      const sec = t / sampleRate;
      const decay = Math.exp((-6.908 * sec) / 0.6);
      const gain = (rand() * 2 - 1) * decay;
      taps.push({ delay: t, gain });
      tailEnergy += gain * gain;
    }
    // DRR = -3 dB => tailEnergy / directEnergy = 10^(3/10) ≈ 2.0
    const scale = Math.sqrt(2.0 / (tailEnergy || 1));
    const reverbed = new Float32Array(work.length);
    for (let i = 0; i < work.length; i++) reverbed[i] = work[i];
    for (const tap of taps) {
      const g = tap.gain * scale;
      for (let i = tap.delay; i < work.length; i++) {
        reverbed[i] += g * work[i - tap.delay];
      }
    }
    work.set(reverbed);
  }

  // 2. 手機喇叭高通滾降（一階 180Hz HPF）
  const hpHz = options.highPassHz ?? 180;
  if (hpHz > 0) {
    const rc = 1 / (2 * Math.PI * hpHz);
    const dt = 1 / sampleRate;
    const alpha = rc / (rc + dt);
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < work.length; i++) {
      const x = work[i];
      const y = alpha * (prevY + x - prevX);
      prevX = x;
      prevY = y;
      work[i] = y;
    }
  }

  // 量測當前音樂 RMS 作為疊加干擾基準
  let musicSq = 0;
  for (let i = 0; i < work.length; i++) musicSq += work[i] * work[i];
  const musicRms = Math.sqrt(musicSq / (work.length || 1)) || 0.1;

  // 3. 近距離口頭數拍（180ms 母音共振峰，刻意偏離正拍 +45ms）與 55Hz 腳步碰撞
  const vocalDb = options.vocalCountingDb ?? 4.5;
  if (Number.isFinite(vocalDb)) {
    const vocalAmp = musicRms * Math.pow(10, vocalDb / 20);
    const countIntervalSamples = Math.round(0.36 * sampleRate);
    const offsetSamples = Math.round(0.045 * sampleRate);
    const durSamples = Math.round(0.18 * sampleRate);
    for (let start = Math.round(0.25 * sampleRate) + offsetSamples; start + durSamples < work.length; start += countIntervalSamples) {
      if (rand() < 0.25) continue; // 模擬數「1, 2, 3... 5, 6, 7」停頓拍
      for (let i = 0; i < durSamples; i++) {
        const t = i / sampleRate;
        const win = Math.sin((Math.PI * i) / durSamples);
        const f0 = 210 + 15 * Math.sin(2 * Math.PI * 3 * t);
        const pulse =
          0.35 * Math.sin(2 * Math.PI * f0 * t) +
          0.45 * Math.sin(2 * Math.PI * 720 * t) +
          0.25 * Math.sin(2 * Math.PI * 1240 * t);
        work[start + i] += vocalAmp * win * pulse;
      }
    }
  }

  if (options.footsteps !== false) {
    const footAmp = musicRms * 0.8;
    const stepSamples = Math.round(0.41 * sampleRate);
    for (let start = Math.round(0.12 * sampleRate); start < work.length; start += stepSamples) {
      addTransient(work, start, Math.round(0.06 * sampleRate), sampleRate, 55, 45, footAmp);
    }
  }

  // 4. 加性白噪音
  const snrDb = options.noiseSnrDb ?? 6;
  if (Number.isFinite(snrDb)) {
    const noiseStd = musicRms / Math.pow(10, snrDb / 20);
    for (let i = 0; i < work.length; i++) {
      // Box-Muller 簡化近似（兩均勻亂數之和近似常態）
      const white = (rand() + rand() - 1) * 2.44949;
      work[i] += white * noiseStd;
    }
  }

  return work;
}

export interface PositiveCaseSpec {
  id: string;
  offsetMs: number;
  rate: 0.5 | 0.75 | 1;
  pitchPreserved: boolean;
  refDurationSec: number;
  seed: number;
}

export const POSITIVE_OFFSETS_MS = [-8420, -1250, 0, 375, 4235, 18760] as const;
export const POSITIVE_RATES = [1, 0.75, 0.5] as const;

export const POSITIVE_CASES: PositiveCaseSpec[] = POSITIVE_RATES.flatMap((rate, rIdx) =>
  POSITIVE_OFFSETS_MS.map((offsetMs, oIdx) => ({
    id: `pos-r${rate}-off${offsetMs}`,
    offsetMs,
    rate,
    // 慢速案例交替驗證「保調拉伸」與「自然變調」兩種跟跳音軌
    pitchPreserved: rate === 1 ? true : (rIdx + oIdx) % 2 === 0,
    refDurationSec: rate === 0.5 ? 24 : 36,
    seed: 1000 + rIdx * 100 + oIdx,
  })),
);

export interface NegativeCaseSpec {
  id: string;
  expectedReason: 'insufficient-onset-energy' | 'ambiguous-periodic-peaks' | 'low-correlation' | 'any-refusal';
  run: () => ReturnType<typeof alignAudioPcm>;
}

export function buildNegativeCases(): NegativeCaseSpec[] {
  const baseRef = synthesizeSalsaTrack({ durationSec: 25, bpm: 180, seed: 5001 });

  return [
    {
      id: 'neg-silence',
      expectedReason: 'insufficient-onset-energy',
      run: () =>
        alignAudioPcm({
          refPcm: baseRef,
          selfPcm: new Float32Array(25 * TARGET_SAMPLE_RATE),
          rate: 1,
        }),
    },
    {
      id: 'neg-white-noise',
      expectedReason: 'any-refusal',
      run: () => {
        const rand = createPrng(5002);
        const noise = new Float32Array(25 * TARGET_SAMPLE_RATE);
        for (let i = 0; i < noise.length; i++) noise[i] = (rand() * 2 - 1) * 0.25;
        return alignAudioPcm({ refPcm: baseRef, selfPcm: noise, rate: 1 });
      },
    },
    {
      id: 'neg-different-bpm',
      expectedReason: 'low-correlation',
      run: () => {
        const ref165 = synthesizeSalsaTrack({ durationSec: 25, bpm: 165, seed: 5003 });
        const self192 = synthesizeSalsaTrack({ durationSec: 25, bpm: 192, seed: 5004 });
        return alignAudioPcm({ refPcm: ref165, selfPcm: self192, rate: 1 });
      },
    },
    {
      id: 'neg-different-rhythm-same-bpm',
      expectedReason: 'low-correlation',
      run: () => {
        const selfRock = synthesizeSalsaTrack({ durationSec: 25, bpm: 180, seed: 5005, pattern: 'rock-straight' });
        return alignAudioPcm({ refPcm: baseRef, selfPcm: selfRock, rate: 1 });
      },
    },
    {
      id: 'neg-overwhelming-vocals-snr-minus-18db',
      expectedReason: 'low-correlation',
      run: () => {
        const rand = createPrng(5006);
        const quietMusic = new Float32Array(baseRef.length);
        // 將音樂衰減 -18dB，並疊加不相關的極大聲口語數拍（僅含少許拍點但徹底淹沒背景音樂）
        for (let i = 0; i < baseRef.length; i++) quietMusic[i] = baseRef[i] * 0.125;
        const noisy = degradeWithRoomAndVocals(quietMusic, {
          seed: 5007,
          vocalCountingDb: 22,
          noiseSnrDb: 4,
          footsteps: true,
        });
        // 追加隨口說話脈衝確保完全蓋過原本 Salsa 結構
        for (let i = 0; i < noisy.length; i += 3200) {
          addTransient(noisy, i, 640, TARGET_SAMPLE_RATE, 780 + Math.floor(rand() * 300), 12, 0.9);
        }
        return alignAudioPcm({ refPcm: baseRef, selfPcm: noisy, rate: 1 });
      },
    },
    {
      id: 'neg-rate-mismatch',
      expectedReason: 'low-correlation',
      run: () => {
        const selfSlow = timeScalePcmPitchShift(baseRef, 0.75);
        return alignAudioPcm({ refPcm: baseRef, selfPcm: selfSlow, rate: 1 });
      },
    },
    {
      id: 'neg-equidistant-metronome',
      expectedReason: 'ambiguous-periodic-peaks',
      run: () => {
        const metroRef = synthesizeSalsaTrack({ durationSec: 25, bpm: 150, seed: 5008, pattern: 'metronome' });
        const metroSelf = shiftPcmByOffset(metroRef, 1200);
        return alignAudioPcm({ refPcm: metroRef, selfPcm: metroSelf, rate: 1 });
      },
    },
  ];
}

export function runPositiveCase(spec: PositiveCaseSpec, clean = false) {
  const refPcm = synthesizeSalsaTrack({
    durationSec: spec.refDurationSec,
    bpm: 180,
    seed: spec.seed,
  });

  // 依照時間契約 t_self = t + offsetMs 產生練習片：
  // 先將老師片依 rate 對應至練習時間軸，再平移 offsetMs 並裁剪至合法練習窗。
  let selfBase: Float32Array;
  if (spec.rate === 1) {
    selfBase = new Float32Array(refPcm);
  } else if (spec.pitchPreserved) {
    selfBase = synthesizeSalsaTrack({
      durationSec: spec.refDurationSec / spec.rate,
      bpm: 180,
      seed: spec.seed,
      timeStretchRate: spec.rate,
    });
  } else {
    selfBase = timeScalePcmPitchShift(refPcm, spec.rate);
  }

  let selfShifted = shiftPcmByOffset(selfBase, spec.offsetMs);
  const maxSelfSamples = Math.round((MAX_SELF_WINDOW_MS / 1000) * TARGET_SAMPLE_RATE);
  if (selfShifted.length > maxSelfSamples) {
    selfShifted = selfShifted.subarray(0, maxSelfSamples);
  }

  // 當 offsetMs > 0 時，開頭前置 padding 若全為零，真實房間仍會有背景數拍或底噪，先填上另一段前奏雜訊免於空段假線索
  if (spec.offsetMs > 0) {
    const padSamples = Math.round((spec.offsetMs * TARGET_SAMPLE_RATE) / 1000);
    const intro = synthesizeSalsaTrack({ durationSec: spec.offsetMs / 1000 + 0.5, bpm: 155, seed: spec.seed + 77 });
    for (let i = 0; i < Math.min(padSamples, selfShifted.length, intro.length); i++) {
      selfShifted[i] = intro[i] * 0.4;
    }
  }

  const selfPcm = clean
    ? selfShifted
    : degradeWithRoomAndVocals(selfShifted, {
        seed: spec.seed + 999,
        reverb: true,
        highPassHz: 180,
        vocalCountingDb: 4.5,
        footsteps: true,
        noiseSnrDb: 6,
      });

  const result = alignAudioPcm({ refPcm, selfPcm, rate: spec.rate });
  const absErrorMs = result.offsetMs === null ? Infinity : Math.abs(result.offsetMs - spec.offsetMs);
  return { spec, result, absErrorMs };
}

/** 追蹤單次呼叫內全部 TypedArray 配置總位元組數（含輸入長度驗證，確保不破 8 MiB 預算）。 */
export function measureTypedArrayAllocation<T>(fn: () => T): { value: T; allocatedBytes: number } {
  const OrigF32 = globalThis.Float32Array;
  const OrigF64 = globalThis.Float64Array;
  let allocatedBytes = 0;

  const TrackedF32 = new Proxy(OrigF32, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget) as Float32Array;
      allocatedBytes += instance.byteLength;
      return instance;
    },
  });
  const TrackedF64 = new Proxy(OrigF64, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget) as Float64Array;
      allocatedBytes += instance.byteLength;
      return instance;
    },
  });

  globalThis.Float32Array = TrackedF32;
  globalThis.Float64Array = TrackedF64;
  try {
    const value = fn();
    return { value, allocatedBytes };
  } finally {
    globalThis.Float32Array = OrigF32;
    globalThis.Float64Array = OrigF64;
  }
}

// 獨立匯出壓力基準讓單元測試不必重複重跑 18 正例＋7 負例與 5 輪基準熱身，避免 CI 開啟 --coverage 時逾時，同時維持 CLI 報表結構不變。
export function runStress60x120(iterations = 5) {
  // 壓力基準：60s 老師 × 120s 自己（8kHz mono）
  const ref60 = synthesizeSalsaTrack({ durationSec: MAX_REF_PRACTICE_MS / 1000, bpm: 180, seed: 8801 });
  const self120Raw = synthesizeSalsaTrack({ durationSec: MAX_SELF_WINDOW_MS / 1000, bpm: 180, seed: 8801 });
  const self120 = degradeWithRoomAndVocals(shiftPcmByOffset(self120Raw, 15240).subarray(0, 120 * TARGET_SAMPLE_RATE), {
    seed: 8802,
    reverb: true,
    vocalCountingDb: 4,
    noiseSnrDb: 6,
  });

  const durationsMs: number[] = [];
  let maxPeakBytes = 0;
  let stressResult: ReturnType<typeof alignAudioPcm> | null = null;
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const { value, allocatedBytes } = measureTypedArrayAllocation(() =>
      alignAudioPcm({ refPcm: ref60, selfPcm: self120, rate: 1 }),
    );
    durationsMs.push(performance.now() - t0);
    stressResult = value;
    maxPeakBytes = Math.max(maxPeakBytes, ref60.byteLength + self120.byteLength + allocatedBytes);
  }
  const sortedTimes = [...durationsMs].sort((a, b) => a - b);
  const p50Ms = sortedTimes[Math.floor(sortedTimes.length * 0.5)];
  const p95Ms = sortedTimes[sortedTimes.length - 1];

  return {
    confident: stressResult?.confident ?? false,
    offsetMs: stressResult?.offsetMs ?? null,
    expectedOffsetMs: 15240,
    absErrorMs: stressResult?.offsetMs == null ? Infinity : Math.abs(stressResult.offsetMs - 15240),
    p50Ms: Number(p50Ms.toFixed(2)),
    p95Ms: Number(p95Ms.toFixed(2)),
    totalTypedArrayBytes: maxPeakBytes,
    totalTypedArrayMiB: Number((maxPeakBytes / (1024 * 1024)).toFixed(2)),
  };
}

export function runBenchmarkSuite() {
  const positiveResults = POSITIVE_CASES.map(spec => runPositiveCase(spec, false));
  const negativeResults = buildNegativeCases().map(spec => ({ spec, result: spec.run() }));
  const stress60x120 = runStress60x120(5);

  const errors = positiveResults.map(r => r.absErrorMs).sort((a, b) => a - b);
  const maxAbsErrorMs = errors[errors.length - 1];
  const p95AbsErrorMs = errors[Math.min(errors.length - 1, Math.ceil(errors.length * 0.95) - 1)];
  const positivePassed = positiveResults.filter(r => r.result.confident && r.absErrorMs <= 20).length;
  const negativeRejected = negativeResults.filter(({ spec, result }) => {
    if (result.confident || result.offsetMs !== null) return false;
    return spec.expectedReason === 'any-refusal' || result.reason === spec.expectedReason;
  }).length;

  return {
    thresholds: SYNC_THRESHOLDS,
    hopMs: HOP_MS,
    positivePassed,
    positiveTotal: positiveResults.length,
    maxAbsErrorMs,
    p95AbsErrorMs,
    negativeRejected,
    negativeTotal: negativeResults.length,
    stress60x120,
    positiveDetails: positiveResults.map(r => ({
      id: r.spec.id,
      pitchPreserved: r.spec.pitchPreserved,
      expected: r.spec.offsetMs,
      actual: r.result.offsetMs,
      absErrorMs: r.absErrorMs,
      correlation: Number(r.result.correlation.toFixed(3)),
      psr: Number(r.result.psr.toFixed(2)),
      peakRatio: Number(r.result.peakRatio.toFixed(2)),
    })),
    negativeDetails: negativeResults.map(r => ({
      id: r.spec.id,
      expected: r.spec.expectedReason,
      actual: r.result.reason,
      confident: r.result.confident,
      correlation: Number(r.result.correlation.toFixed(3)),
      psr: Number(r.result.psr.toFixed(2)),
      peakRatio: Number(r.result.peakRatio.toFixed(2)),
    })),
  };
}

if (import.meta.main) {
  const report = runBenchmarkSuite();
  console.log(JSON.stringify(report, null, 2));
  const ok =
    report.positivePassed === report.positiveTotal &&
    report.negativeRejected === report.negativeTotal &&
    report.stress60x120.confident &&
    report.stress60x120.absErrorMs <= 20 &&
    report.stress60x120.totalTypedArrayBytes < 8 * 1024 * 1024;
  if (!ok) process.exitCode = 1;
}
