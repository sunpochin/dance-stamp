/* 檔案用途：本機純 TS 頻譜通量互相關音訊對時原型（MVE-1），不改動產品程式。所在層：scripts/qa/ai-mve。主要關聯：run-audio-sync.ts、audioSyncMve.test.ts。 */

export interface RateCandidate {
  rate: number;
  offsetMs: number;
  correlation: number;
  confidenceRatio: number;
}

export interface AudioSyncResult {
  offsetMs: number;
  rate: number;
  correlation: number;
  confidenceRatio: number;
  confident: boolean;
  elapsedMs: number;
  candidates: RateCandidate[];
}

export interface AudioSyncOptions {
  rates?: number[];
  hopMs?: number;
  maxOffsetSec?: number;
}

/** 原地迭代基 2 Cooley-Tukey FFT，長度必須為 2 的冪。 */
export function fftRadix2(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  if (n <= 1 || (n & (n - 1)) !== 0) {
    if (n === 1) return;
    throw new Error(`FFT 長度必須為 2 的冪，收到 ${n}`);
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wReStep = Math.cos(angle);
    const wImStep = Math.sin(angle);
    for (let start = 0; start < n; start += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const even = start + k;
        const odd = even + half;
        const tRe = wRe * re[odd] - wIm * im[odd];
        const tIm = wRe * im[odd] + wIm * re[odd];
        re[odd] = re[even] - tRe;
        im[odd] = im[even] - tIm;
        re[even] += tRe;
        im[even] += tIm;
        const nextWRe = wRe * wReStep - wIm * wImStep;
        wIm = wRe * wImStep + wIm * wReStep;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * 抽取正半波對數頻譜通量包絡，抵抗教室空間殘響與手機麥克風頻率衰減。
 * 預設在 8 kHz 下每 10ms 一格（frameSize=256 / 32ms），只看每個節拍起音變化而非絕對音量。
 */
export function spectralFluxEnvelope(pcm: Float32Array, sampleRate = 8000, hopMs = 10): Float64Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`sampleRate 必須為正有限數值，收到 ${sampleRate}`);
  }
  if (!Number.isFinite(hopMs) || hopMs <= 0) {
    throw new RangeError(`hopMs 必須為正有限數值，收到 ${hopMs}`);
  }
  const frameSize = 256;
  const hopSamples = Math.max(1, Math.round((sampleRate * hopMs) / 1000));
  if (pcm.length < frameSize) return new Float64Array(0);
  const frames = Math.floor((pcm.length - frameSize) / hopSamples) + 1;
  const hann = new Float64Array(frameSize);
  for (let i = 0; i < frameSize; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameSize - 1)));

  const halfBins = frameSize >> 1;
  const prevLog = new Float64Array(halfBins);
  const flux = new Float64Array(frames);
  const re = new Float64Array(frameSize);
  const im = new Float64Array(frameSize);

  for (let f = 0; f < frames; f++) {
    const offset = f * hopSamples;
    for (let i = 0; i < frameSize; i++) {
      re[i] = pcm[offset + i] * hann[i];
      im[i] = 0;
    }
    fftRadix2(re, im, false);
    let sum = 0;
    // 略過 DC (k=0)，減少低頻風聲或直流偏壓干擾。
    for (let k = 1; k < halfBins; k++) {
      const mag = Math.hypot(re[k], im[k]);
      const logMag = Math.log1p(10 * mag);
      if (f > 0) {
        const diff = logMag - prevLog[k];
        if (diff > 0) sum += diff;
      }
      prevLog[k] = logMag;
    }
    flux[f] = sum;
  }

  let mean = 0;
  for (let i = 0; i < frames; i++) mean += flux[i];
  mean /= frames;
  let variance = 0;
  for (let i = 0; i < frames; i++) {
    const d = flux[i] - mean;
    variance += d * d;
  }
  const std = Math.sqrt(variance / frames);
  if (std < 1e-7) return new Float64Array(frames);
  const normalized = new Float64Array(frames);
  for (let i = 0; i < frames; i++) normalized[i] = (flux[i] - mean) / std;
  return normalized;
}

/** 依示範播放速度 rate 重取樣包絡：0.75× 示範代表 self 時間前進 1 秒時，ref 只前進 0.75 秒。 */
export function resampleEnvelope(env: Float64Array, rate: number): Float64Array {
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new RangeError(`rate 必須為正有限數值，收到 ${rate}`);
  }
  if (rate === 1 || env.length < 2) return env;
  const outLength = Math.floor((env.length - 1) / rate) + 1;
  const out = new Float64Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const src = i * rate;
    const lo = Math.floor(src);
    const hi = Math.min(env.length - 1, lo + 1);
    const frac = src - lo;
    out[i] = env[lo] * (1 - frac) + env[hi] * frac;
  }
  return out;
}

function prefixSums(arr: Float64Array): { sum: Float64Array; sumSq: Float64Array } {
  const sum = new Float64Array(arr.length + 1);
  const sumSq = new Float64Array(arr.length + 1);
  for (let i = 0; i < arr.length; i++) {
    sum[i + 1] = sum[i] + arr[i];
    sumSq[i + 1] = sumSq[i] + arr[i] * arr[i];
  }
  return { sum, sumSq };
}

/**
 * FFT 線性互相關 + 重疊區間精確 Pearson 正規化。
 * 回傳最佳 lag（單位：包絡格數），正值表示 self 晚於 ref 開始（即 self 含片頭緩衝，C = lag * hopMs）。
 */
export function crossCorrelateFft(
  refEnv: Float64Array,
  selfEnv: Float64Array,
  hopMs = 10,
  maxOffsetSec?: number,
): { lag: number; offsetMs: number; correlation: number; confidenceRatio: number } {
  if (!Number.isFinite(hopMs) || hopMs <= 0) {
    throw new RangeError(`hopMs 必須為正有限數值，收到 ${hopMs}`);
  }
  if (maxOffsetSec !== undefined && (!Number.isFinite(maxOffsetSec) || maxOffsetSec < 0)) {
    throw new RangeError(`maxOffsetSec 必須為非負有限數值，收到 ${maxOffsetSec}`);
  }
  const m = refEnv.length;
  const n = selfEnv.length;
  const minOverlap = Math.max(Math.round(2000 / hopMs), Math.floor(Math.min(m, n) * 0.4));
  if (m < minOverlap || n < minOverlap) {
    return { lag: 0, offsetMs: 0, correlation: 0, confidenceRatio: 0 };
  }

  let p = 1;
  while (p < m + n) p <<= 1;
  const selfRe = new Float64Array(p);
  const selfIm = new Float64Array(p);
  const refRe = new Float64Array(p);
  const refIm = new Float64Array(p);
  selfRe.set(selfEnv);
  refRe.set(refEnv);

  fftRadix2(selfRe, selfIm, false);
  fftRadix2(refRe, refIm, false);

  const prodRe = new Float64Array(p);
  const prodIm = new Float64Array(p);
  for (let k = 0; k < p; k++) {
    // IFFT(FFT(self) * conj(FFT(ref))) 直接對應 sum_i self[i + lag] * ref[i]。
    prodRe[k] = selfRe[k] * refRe[k] + selfIm[k] * refIm[k];
    prodIm[k] = selfIm[k] * refRe[k] - selfRe[k] * refIm[k];
  }
  fftRadix2(prodRe, prodIm, true);

  const refPref = prefixSums(refEnv);
  const selfPref = prefixSums(selfEnv);
  // 區分明確傳入 0（僅搜尋零延遲）與未指定（不限制延遲），避免 falsy 判斷誤放寬成 Infinity。
  const lagLimit = maxOffsetSec !== undefined ? Math.round((maxOffsetSec * 1000) / hopMs) : Infinity;
  const minLag = Math.max(-(m - minOverlap), -lagLimit);
  const maxLag = Math.min(n - minOverlap, lagLimit);
  const count = maxLag - minLag + 1;
  if (count <= 0) return { lag: 0, offsetMs: 0, correlation: 0, confidenceRatio: 0 };

  const scores = new Float64Array(count);
  let bestIdx = 0;
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const iStart = Math.max(0, -lag);
    const iEnd = Math.min(m, n - lag);
    const overlap = iEnd - iStart;
    if (overlap < minOverlap) continue;
    const rawDot = prodRe[lag >= 0 ? lag : p + lag];
    const sumR = refPref.sum[iEnd] - refPref.sum[iStart];
    const sumS = selfPref.sum[iEnd + lag] - selfPref.sum[iStart + lag];
    const varR = Math.max(0, refPref.sumSq[iEnd] - refPref.sumSq[iStart] - (sumR * sumR) / overlap);
    const varS = Math.max(0, selfPref.sumSq[iEnd + lag] - selfPref.sumSq[iStart + lag] - (sumS * sumS) / overlap);
    const denom = Math.sqrt(varR * varS);
    const corr = denom > 1e-9 ? (rawDot - (sumR * sumS) / overlap) / denom : 0;
    const idx = lag - minLag;
    scores[idx] = corr;
    if (corr > bestScore) {
      bestScore = corr;
      bestIdx = idx;
    }
  }

  // 避開主峰 ±250ms 的肩部，找第二高獨立峰計算區辨比（confidenceRatio）。
  const excludeRadius = Math.max(1, Math.round(250 / hopMs));
  let secondBest = 0;
  let hasSecondPeak = false;
  for (let i = 0; i < count; i++) {
    if (Math.abs(i - bestIdx) <= excludeRadius) continue;
    hasSecondPeak = true;
    if (scores[i] > secondBest) secondBest = scores[i];
  }

  // 三點拋物線內插僅在嚴格凹向下（denom < 0）時微調極大值，避免平坦或凹向上區間推離主峰。
  let refinedLag = minLag + bestIdx;
  if (bestIdx > 0 && bestIdx < count - 1) {
    const left = scores[bestIdx - 1];
    const center = scores[bestIdx];
    const right = scores[bestIdx + 1];
    const denom = left - 2 * center + right;
    if (denom < -1e-9) {
      const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denom));
      refinedLag += delta;
    }
  }

  // 若搜尋視窗窄到肩部外無任何可比較樣本（如 maxOffsetSec=0），不可用 1e-6 分母偽造超高區辨比。
  const confidenceRatio = hasSecondPeak && bestScore > 0 ? bestScore / Math.max(secondBest, 1e-6) : 0;
  return {
    lag: refinedLag,
    offsetMs: Math.round(refinedLag * hopMs),
    correlation: Math.max(0, bestScore),
    confidenceRatio,
  };
}

/**
 * 估計兩段單聲道 PCM 的時間偏移與播放速度比。
 * 符號約定：t_self = (t_ref / rate) + offsetMs / 1000。
 */
export function estimateAudioOffset(
  refPcm: Float32Array,
  selfPcm: Float32Array,
  sampleRate = 8000,
  options: AudioSyncOptions = {},
): AudioSyncResult {
  const started = performance.now();
  const hopMs = options.hopMs ?? 10;
  const rates = options.rates ?? [1, 0.75, 0.5];
  for (const rate of rates) {
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new RangeError(`rates 內每筆倍率必須為正有限數值，收到 ${rate}`);
    }
  }
  const refEnv = spectralFluxEnvelope(refPcm, sampleRate, hopMs);
  const selfEnv = spectralFluxEnvelope(selfPcm, sampleRate, hopMs);

  const candidates: RateCandidate[] = [];
  for (const rate of rates) {
    const stretchedRef = resampleEnvelope(refEnv, rate);
    const match = crossCorrelateFft(stretchedRef, selfEnv, hopMs, options.maxOffsetSec);
    candidates.push({
      rate,
      offsetMs: match.offsetMs,
      correlation: Number(match.correlation.toFixed(4)),
      confidenceRatio: Number(match.confidenceRatio.toFixed(3)),
    });
  }
  candidates.sort((a, b) => b.correlation - a.correlation);
  const best = candidates[0] ?? { rate: 1, offsetMs: 0, correlation: 0, confidenceRatio: 0 };
  const elapsedMs = Number((performance.now() - started).toFixed(2));
  const confident = best.correlation >= 0.25 && best.confidenceRatio >= 1.35;

  return {
    offsetMs: best.offsetMs,
    rate: best.rate,
    correlation: best.correlation,
    confidenceRatio: best.confidenceRatio,
    confident,
    elapsedMs,
    candidates,
  };
}
