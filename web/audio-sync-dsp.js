/* 檔案用途：純瀏覽器本地音軌自動對拍的確定性 DSP 核心（8kHz 抗混疊降採樣、語音抑制頻譜通量、固定速率重採樣與重疊正規化互相關）。所在層：純媒體邏輯。主要關聯：timeline.js、audioSyncDsp.test.ts、RECORD_COMPARE.md。 */

export const TARGET_SAMPLE_RATE = 8000;
export const FFT_FRAME_SIZE = 256;
export const HOP_SAMPLES = 40;
export const HOP_MS = 5;
export const ENVELOPE_HZ = 200;
export const MAX_REF_PRACTICE_MS = 60_000;
export const MAX_SELF_WINDOW_MS = 120_000;
// 容忍 WebM／Matroska 1ms 整數時間戳捨入（±0.5ms）等容器微抖動，但大於 2ms 的缺口須補靜音、大於 2ms 的倒退／重疊須拒絕。
export const PACKET_JITTER_TOLERANCE_SEC = 0.002;
const ZERO_CHUNK_FRAMES = 4096;

/** @type {readonly number[]} */
export const ALLOWED_RATES = Object.freeze([0.5, 0.75, 1]);

// 集中管理信心守門與有效區間常數，避免 UI 或測試另寫一套門檻導致退路不一致。
export const SYNC_THRESHOLDS = Object.freeze({
  minCorrelation: 0.38,
  minPsr: 6.5,
  minPeakRatio: 1.22,
  minAmbiguityCorrelation: 0.30,
  minOverlapMs: 3000,
  maxRequiredOverlapMs: 6000,
  bayesianPriorFrames: 400,
  peakExclusionFrames: 30,
  minSignalRms: 1e-4,
  minActiveOnsets: 6,
});

const LPF_CUTOFF_HZ = 3400;
const BUTTERWORTH_Q = Math.SQRT1_2;
const LOG_COMPRESSION_GAMMA = 20;
const WHITEN_HALF_WINDOW = 150;
const WHITEN_CLIP_SIGMA = 4;
const ONSET_MIN_SPACING_FRAMES = 20;
const MIN_SIDELOBE_FRAMES = 10;
const MAX_FFT_SIZE = 65536;

/**
 * 檢查並確保固定速度比例只接受產品契約規定的三種速度。
 * 絕不從音訊猜測速度比例，避免違背 RECORD_COMPARE.md 契約。
 * @param {number} rate
 * @returns {0.5 | 0.75 | 1}
 */
function assertAllowedRate(rate) {
  if (rate === 0.5 || rate === 0.75 || rate === 1) return rate;
  throw new Error(`不支援的速度比例：${rate}；僅允許 0.5、0.75 或 1。`);
}

/**
 * 建立串流抗混疊降採樣器，逐包混為單聲道並寫入預配置的 8kHz Float32Array。
 * 先通過 3.4kHz 二階 Butterworth 低通濾波再線性抽取，能阻絕高頻混疊並把雙片記憶峰值壓在 8 MiB 內。
 * @param {number} sourceRate
 * @param {number} maxSamples
 */
export function createDownsampler(sourceRate, maxSamples) {
  if (!Number.isFinite(sourceRate) || sourceRate < TARGET_SAMPLE_RATE) {
    throw new Error(`來源取樣率必須大於等於 ${TARGET_SAMPLE_RATE} Hz，收到 ${sourceRate}。`);
  }
  if (!Number.isSafeInteger(maxSamples) || maxSamples <= 0) {
    throw new Error(`maxSamples 必須為正整數，收到 ${maxSamples}。`);
  }

  const ratio = sourceRate / TARGET_SAMPLE_RATE;
  const needFilter = sourceRate > TARGET_SAMPLE_RATE;
  const out = new Float32Array(maxSamples);

  // 雙線性變換二階 Butterworth 低通（Direct Form II Transposed）係數。
  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;
  if (needFilter) {
    const k = Math.tan((Math.PI * LPF_CUTOFF_HZ) / sourceRate);
    const k2 = k * k;
    const norm = 1 / (1 + k / BUTTERWORTH_Q + k2);
    b0 = k2 * norm;
    b1 = 2 * b0;
    b2 = b0;
    a1 = 2 * (k2 - 1) * norm;
    a2 = (1 - k / BUTTERWORTH_Q + k2) * norm;
  }

  let z1 = 0;
  let z2 = 0;
  let totalIn = 0;
  let written = 0;
  let prevFiltered = 0;

  /**
   * 推入一段單聲道或多聲道平面 PCM，寫滿 maxSamples 後即提早停止避免多餘配置。
   * @param {Float32Array | readonly Float32Array[]} channels
   * @returns {number}
   */
  function push(channels) {
    if (written >= maxSamples) return written;
    const list = channels instanceof Float32Array ? [channels] : channels;
    const channelCount = list.length;
    if (channelCount === 0) return written;
    const frameCount = list[0].length;
    for (let c = 1; c < channelCount; c++) {
      if (list[c].length !== frameCount) {
        throw new Error('多聲道平面緩衝區長度不一致。');
      }
    }
    if (frameCount === 0) return written;

    for (let i = 0; i < frameCount; i++) {
      let mono = 0;
      for (let c = 0; c < channelCount; c++) mono += list[c][i];
      mono /= channelCount;

      let y = mono;
      if (needFilter) {
        y = b0 * mono + z1;
        z1 = b1 * mono - a1 * y + z2;
        z2 = b2 * mono - a2 * y;
      }

      const g = totalIn + i;
      // 直接以整數輸出索引乘以 ratio 計算來源位置，跨分塊時才不會產生累積浮點漂移。
      while (written < maxSamples) {
        const srcPos = written * ratio;
        const idx0 = Math.floor(srcPos);
        const frac = srcPos - idx0;
        if (frac === 0) {
          if (idx0 > g) break;
          if (idx0 === g) {
            out[written++] = y;
            continue;
          }
          // idx0 < g 只可能發生在首點對齊後的跳躍，實際因 ratio >= 1 不應落後。
          break;
        }
        const idx1 = idx0 + 1;
        if (idx1 > g) break;
        if (idx1 === g) {
          out[written++] = prevFiltered + frac * (y - prevFiltered);
        } else {
          break;
        }
      }

      prevFiltered = y;
      if (written >= maxSamples) {
        totalIn += i + 1;
        return written;
      }
    }

    totalIn += frameCount;
    return written;
  }

  /**
   * 取得已降採樣的唯讀視圖（零額外複製）。
   * @returns {Float32Array}
   */
  function finish() {
    return out.subarray(0, written);
  }

  return {
    push,
    finish,
    get written() {
      return written;
    },
    get maxSamples() {
      return maxSamples;
    },
  };
}

/**
 * 單次整段降採樣輔助函式，供純單元測試與同步緩衝區呼叫。
 * @param {Float32Array | readonly Float32Array[]} channels
 * @param {number} sourceRate
 * @param {number} [maxSamples]
 * @returns {Float32Array}
 */
export function downsampleTo8kMono(channels, sourceRate, maxSamples) {
  const list = channels instanceof Float32Array ? [channels] : channels;
  const len = list[0]?.length ?? 0;
  const limit = maxSamples ?? Math.max(1, Math.ceil((len * TARGET_SAMPLE_RATE) / sourceRate));
  const downsampler = createDownsampler(sourceRate, limit);
  downsampler.push(list);
  return downsampler.finish();
}

/**
 * 原地迭代 Radix-2 Cooley-Tukey FFT；長度必須為 2 的冪。
 * @param {Float64Array} re
 * @param {Float64Array} im
 * @param {boolean} [inverse=false]
 */
export function fftRadix2(re, im, inverse = false) {
  const n = re.length;
  if (n !== im.length) throw new Error('FFT 實部與虛部陣列長度必須相等。');
  if (n <= 0 || (n & (n - 1)) !== 0) throw new Error(`FFT 長度必須為 2 的冪，收到 ${n}。`);
  if (n === 1) return;

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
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
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * 抽取抑制人聲喊拍與空間殘響的 200Hz 對數頻譜通量 Onset 包絡。
 * 採用雙幀正差分（10ms）消去母音共振峰長尾與殘響衰減，並以 1.5 秒滑動 RMS 白化防止單一爆音主導內積。
 * @param {Float32Array} pcm
 * @param {number} [sampleRate=8000]
 * @returns {{ envelope: Float32Array, rms: number, activeOnsets: number }}
 */
export function extractOnsetEnvelope(pcm, sampleRate = TARGET_SAMPLE_RATE) {
  if (pcm.length === 0) return { envelope: new Float32Array(0), rms: 0, activeOnsets: 0 };

  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) sumSq += pcm[i] * pcm[i];
  const rms = Math.sqrt(sumSq / pcm.length);
  if (pcm.length < FFT_FRAME_SIZE || rms < SYNC_THRESHOLDS.minSignalRms) {
    return { envelope: new Float32Array(0), rms, activeOnsets: 0 };
  }

  // 必須保留精確 5ms（200Hz）浮點步長，避免 44100Hz 等非整除取樣率（220.5 樣本／格）四捨五入後隨片長累積毫秒漂移。
  const hopSamples = (sampleRate * HOP_MS) / 1000;
  if (!Number.isFinite(hopSamples) || hopSamples <= 0) return { envelope: new Float32Array(0), rms, activeOnsets: 0 };
  // 採用零填充置中 STFT（每幀視窗對齊 Math.round(f * hopSamples)），避免非置中半窗（+16ms）在 0.5x/0.75x 慢速重採樣時放大為 >20ms 系統偏差。
  const halfFrame = FFT_FRAME_SIZE >> 1;
  const frames = Math.floor(pcm.length / hopSamples);
  if (frames <= 2) return { envelope: new Float32Array(0), rms, activeOnsets: 0 };

  const hann = new Float64Array(FFT_FRAME_SIZE);
  for (let i = 0; i < FFT_FRAME_SIZE; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_FRAME_SIZE - 1)));
  }

  const halfBins = FFT_FRAME_SIZE >> 1;
  const binHz = sampleRate / FFT_FRAME_SIZE;
  // 切除 <90Hz 地板腳步轟鳴與 >3.6kHz 抗混疊滾降帶，保留主要打擊樂與貝斯頻段。
  const kMin = Math.max(1, Math.min(halfBins - 1, Math.round(93.75 / binHz)));
  const kSpeechLo = Math.max(kMin, Math.round(350 / binHz));
  const kSpeechHi = Math.max(kSpeechLo, Math.round(1400 / binHz));
  const kMax = Math.min(halfBins - 1, Math.round(3593.75 / binHz));

  const weights = new Float64Array(halfBins);
  for (let k = kMin; k <= kMax; k++) {
    if (k < kSpeechLo) weights[k] = 1.15;
    else if (k <= kSpeechHi) weights[k] = 0.65; // 溫和衰減人聲母音共振帶，減少數拍干擾
    else weights[k] = 1.25;
  }

  const fftRe = new Float64Array(FFT_FRAME_SIZE);
  const fftIm = new Float64Array(FFT_FRAME_SIZE);
  // 用奇偶兩個環形對數頻譜緩衝區計算雙幀正差分 (mu = 2)，免除逐幀配置陣列。
  const histEven = new Float64Array(halfBins);
  const histOdd = new Float64Array(halfBins);
  const envelope = new Float32Array(frames);

  for (let f = 0; f < frames; f++) {
    const start = Math.round(f * hopSamples) - halfFrame;
    for (let i = 0; i < FFT_FRAME_SIZE; i++) {
      const idx = start + i;
      fftRe[i] = (idx >= 0 && idx < pcm.length ? pcm[idx] : 0) * hann[i];
      fftIm[i] = 0;
    }
    fftRadix2(fftRe, fftIm, false);

    const hist = (f & 1) === 1 ? histOdd : histEven;
    let flux = 0;
    for (let k = kMin; k <= kMax; k++) {
      const mag = Math.hypot(fftRe[k], fftIm[k]);
      const logMag = Math.log1p(LOG_COMPRESSION_GAMMA * mag);
      if (f >= 2) {
        const diff = logMag - hist[k];
        if (diff > 0) flux += weights[k] * diff;
      }
      hist[k] = logMag;
    }
    envelope[f] = flux;
  }

  // 在白化前先統計原始瞬態峰數與全片標準差，避免純靜音／恆定音被 AGC 放大成假拍點。
  const validCount = frames - 2;
  let rawSum = 0;
  for (let f = 2; f < frames; f++) rawSum += envelope[f];
  const rawMean = rawSum / validCount;
  let rawVar = 0;
  for (let f = 2; f < frames; f++) {
    const d = envelope[f] - rawMean;
    rawVar += d * d;
  }
  const rawStd = Math.sqrt(rawVar / validCount);

  const peakGate = rawMean + Math.max(0.5 * rawStd, 0.25);
  let activeOnsets = 0;
  let lastPeakFrame = -ONSET_MIN_SPACING_FRAMES;
  for (let f = 3; f < frames - 1; f++) {
    const val = envelope[f];
    if (
      val > peakGate &&
      val >= envelope[f - 1] &&
      val > envelope[f + 1] &&
      f - lastPeakFrame >= ONSET_MIN_SPACING_FRAMES
    ) {
      activeOnsets++;
      lastPeakFrame = f;
    }
  }

  // 以 O(N) 前綴和執行 1.5 秒滑動 RMS 白化，局部標準差加下限保護片頭靜音區不放大雜訊。
  const prefSum = new Float64Array(frames + 1);
  const prefSq = new Float64Array(frames + 1);
  for (let f = 0; f < frames; f++) {
    const val = envelope[f];
    prefSum[f + 1] = prefSum[f] + val;
    prefSq[f + 1] = prefSq[f] + val * val;
  }

  const stdFloor = Math.max(1e-4, 0.1 * rawStd);
  for (let f = 0; f < frames; f++) {
    const lo = Math.max(0, f - WHITEN_HALF_WINDOW);
    const hi = Math.min(frames, f + WHITEN_HALF_WINDOW + 1);
    const count = hi - lo;
    const localMean = (prefSum[hi] - prefSum[lo]) / count;
    const localVar = Math.max(0, (prefSq[hi] - prefSq[lo]) / count - localMean * localMean);
    const denom = Math.max(stdFloor, Math.sqrt(localVar));
    const whitened = (envelope[f] - localMean) / denom;
    envelope[f] = Math.max(-WHITEN_CLIP_SIGMA, Math.min(WHITEN_CLIP_SIGMA, whitened));
  }

  return { envelope, rms, activeOnsets };
}

/**
 * 依固定練習速度比例 r 將老師 Onset 包絡重採樣至練習時間軸（5ms 格線）。
 * 先在原頻率抽寬頻 Onset 再重採樣時間軸，才能同時相容保調慢放與自然變調慢放。
 * @param {Float32Array} envelope
 * @param {number} rate
 * @returns {Float32Array}
 */
export function resampleEnvelope(envelope, rate) {
  const validRate = assertAllowedRate(rate);
  const maxFrames = MAX_REF_PRACTICE_MS / HOP_MS;
  if (envelope.length === 0) return new Float32Array(0);
  if (validRate === 1) {
    const len = Math.min(envelope.length, maxFrames);
    return new Float32Array(envelope.subarray(0, len));
  }
  const outLen = Math.min(maxFrames, Math.floor((envelope.length - 1) / validRate) + 1);
  const out = new Float32Array(outLen);
  for (let m = 0; m < outLen; m++) {
    const pos = m * validRate;
    const idx0 = Math.floor(pos);
    const idx1 = Math.min(envelope.length - 1, idx0 + 1);
    const frac = pos - idx0;
    out[m] = envelope[idx0] + frac * (envelope[idx1] - envelope[idx0]);
  }
  return out;
}

/**
 * @typedef {'no-audio-track' | 'segment-too-short' | 'insufficient-onset-energy' | 'ambiguous-periodic-peaks' | 'low-correlation' | 'empty-intersection' | 'unsupported-or-cancelled'} RefusalReason
 */

/**
 * @typedef {{
 *   confident: boolean,
 *   reason: RefusalReason | null,
 *   offsetMs: number | null,
 *   correlation: number,
 *   psr: number,
 *   peakRatio: number,
 *   secondPeak: number,
 *   overlapMs: number,
 *   rate: 0.5 | 0.75 | 1,
 * }} EnvelopeAlignmentResult
 */

/**
 * 比較已抽取之老師（尚未按 r 拉伸）與自己 Onset 包絡，透過單次 64K 雙實數 FFT
 * 與前綴和重疊正規化互相關算出最可靠偏移，並由三項統計門檻把關誠實退路。
 * @param {Float32Array} refEnvelope
 * @param {Float32Array} selfEnvelope
 * @param {{ rate: number, selfWindowStartMs?: number }} options
 * @returns {EnvelopeAlignmentResult}
 */
export function alignAudioEnvelopes(refEnvelope, selfEnvelope, options) {
  const rate = assertAllowedRate(options.rate);
  const selfWindowStartMs = options.selfWindowStartMs ?? 0;
  if (!Number.isFinite(selfWindowStartMs) || selfWindowStartMs < 0) {
    throw new Error(`selfWindowStartMs 無效：${selfWindowStartMs}`);
  }

  const u = resampleEnvelope(refEnvelope, rate);
  const maxSelfFrames = MAX_SELF_WINDOW_MS / HOP_MS;
  const v = selfEnvelope.length > maxSelfFrames ? selfEnvelope.subarray(0, maxSelfFrames) : selfEnvelope;

  const lu = u.length;
  const lv = v.length;
  const minOverlapFrames = Math.max(
    Math.round(SYNC_THRESHOLDS.minOverlapMs / HOP_MS),
    Math.min(
      Math.round(SYNC_THRESHOLDS.maxRequiredOverlapMs / HOP_MS),
      Math.floor(0.5 * Math.min(lu, lv)),
    ),
  );

  if (lu < minOverlapFrames || lv < minOverlapFrames) {
    return {
      confident: false,
      reason: 'segment-too-short',
      offsetMs: null,
      correlation: 0,
      psr: 0,
      peakRatio: 0,
      secondPeak: 0,
      overlapMs: 0,
      rate,
    };
  }

  const linearLen = lu + lv - 1;
  let nFft = 1;
  while (nFft < linearLen) nFft <<= 1;
  if (nFft > MAX_FFT_SIZE) {
    throw new Error(`包絡總長超出 64K FFT 上限（${linearLen} > ${MAX_FFT_SIZE}）。`);
  }

  // 將兩條實數包絡打包進同一組複數緩衝區的實部與虛部，單次 FFT 即可完成雙軌頻譜計算以省半數記憶體。
  const re = new Float64Array(nFft);
  const im = new Float64Array(nFft);
  for (let i = 0; i < lu; i++) re[i] = u[i];
  for (let j = 0; j < lv; j++) im[j] = v[j];

  fftRadix2(re, im, false);

  // 由共軛對稱就地計算互相關頻譜 P[k] = U*[k] * V[k]。
  re[0] = re[0] * im[0];
  im[0] = 0;
  const halfFft = nFft >> 1;
  if (halfFft > 0) {
    re[halfFft] = re[halfFft] * im[halfFft];
    im[halfFft] = 0;
  }
  for (let k = 1; k < halfFft; k++) {
    const mirror = nFft - k;
    const ar = re[k];
    const ai = im[k];
    const br = re[mirror];
    const bi = im[mirror];

    const ur = 0.5 * (ar + br);
    const ui = 0.5 * (ai - bi);
    const vr = 0.5 * (ai + bi);
    const vi = 0.5 * (br - ar);

    const pr = ur * vr + ui * vi;
    const pi = ur * vi - ui * vr;
    re[k] = pr;
    im[k] = pi;
    re[mirror] = pr;
    im[mirror] = -pi;
  }

  fftRadix2(re, im, true);

  // 以平方前綴和 O(1) 算出每個候選延遲實際重疊區間的局部能量，消除邊界短重疊假峰。
  const pu = new Float64Array(lu + 1);
  const pv = new Float64Array(lv + 1);
  for (let i = 0; i < lu; i++) pu[i + 1] = pu[i] + u[i] * u[i];
  for (let j = 0; j < lv; j++) pv[j + 1] = pv[j] + v[j] * v[j];

  const dMin = -(lu - minOverlapFrames);
  const dMax = lv - minOverlapFrames;
  const numLags = dMax - dMin + 1;
  const scores = new Float32Array(numLags);
  const prior = SYNC_THRESHOLDS.bayesianPriorFrames;

  let bestIdx = 0;
  let bestScore = -Infinity;
  let bestOverlap = 0;

  for (let idx = 0; idx < numLags; idx++) {
    const d = dMin + idx;
    const i0 = Math.max(0, -d);
    const i1 = Math.min(lu, lv - d);
    const ov = i1 - i0;
    const j0 = i0 + d;
    const j1 = i1 + d;

    const energyU = pu[i1] - pu[i0];
    const energyV = pv[j1] - pv[j0];
    const denom = Math.sqrt(energyU * energyV + 1e-12);
    const rawDot = re[d >= 0 ? d : nFft + d];
    const shrinkage = Math.sqrt(ov / (ov + prior));
    const ncc = (rawDot / denom) * shrinkage;

    scores[idx] = ncc;
    if (ncc > bestScore) {
      bestScore = ncc;
      bestIdx = idx;
      bestOverlap = ov;
    }
  }

  const bestLag = dMin + bestIdx;
  const overlapMs = bestOverlap * HOP_MS;
  const excl = SYNC_THRESHOLDS.peakExclusionFrames;

  let sideCount = 0;
  let sideSum = 0;
  let sideSq = 0;
  let secondPeak = -Infinity;

  for (let idx = 0; idx < numLags; idx++) {
    if (Math.abs(idx - bestIdx) <= excl) continue;
    const val = scores[idx];
    sideCount++;
    sideSum += val;
    sideSq += val * val;
    if (val > secondPeak) secondPeak = val;
  }

  if (sideCount < MIN_SIDELOBE_FRAMES) {
    return {
      confident: false,
      reason: 'segment-too-short',
      offsetMs: null,
      correlation: bestScore,
      psr: 0,
      peakRatio: 0,
      secondPeak: 0,
      overlapMs,
      rate,
    };
  }

  const sideMean = sideSum / sideCount;
  const sideStd = Math.sqrt(Math.max(0, sideSq / sideCount - sideMean * sideMean));
  const psr = (bestScore - sideMean) / (sideStd + 1e-6);
  const clampedSecond = Math.max(secondPeak, 1e-6);
  const peakRatio = bestScore > 0 ? bestScore / clampedSecond : 0;

  // 先檢驗週期性重複八拍歧義，再檢驗整體相關度與 PSR，確保等距節拍器給出精確拒絕原因。
  if (bestScore >= SYNC_THRESHOLDS.minAmbiguityCorrelation && peakRatio < SYNC_THRESHOLDS.minPeakRatio) {
    return {
      confident: false,
      reason: 'ambiguous-periodic-peaks',
      offsetMs: null,
      correlation: bestScore,
      psr,
      peakRatio,
      secondPeak,
      overlapMs,
      rate,
    };
  }

  if (bestScore < SYNC_THRESHOLDS.minCorrelation || psr < SYNC_THRESHOLDS.minPsr) {
    return {
      confident: false,
      reason: 'low-correlation',
      offsetMs: null,
      correlation: bestScore,
      psr,
      peakRatio,
      secondPeak,
      overlapMs,
      rate,
    };
  }

  // 在最佳整數格左右做拋物線亞幀插值，突破 5ms 格線精度限制。
  let subFrame = 0;
  if (bestIdx > 0 && bestIdx < numLags - 1) {
    const left = scores[bestIdx - 1];
    const center = scores[bestIdx];
    const right = scores[bestIdx + 1];
    const denom = left - 2 * center + right;
    if (denom < -1e-9) {
      const delta = (0.5 * (left - right)) / denom;
      subFrame = Math.max(-0.5, Math.min(0.5, delta));
    }
  }

  const offsetMs = Math.round(selfWindowStartMs + (bestLag + subFrame) * HOP_MS);
  return {
    confident: true,
    reason: null,
    offsetMs,
    correlation: bestScore,
    psr,
    peakRatio,
    secondPeak,
    overlapMs,
    rate,
  };
}

/**
 * 從兩段已降採樣至 8kHz 的單聲道 PCM 執行完整對拍推算。
 * @param {{
 *   refPcm: Float32Array,
 *   selfPcm: Float32Array,
 *   rate: number,
 *   sampleRate?: number,
 *   selfWindowStartMs?: number,
 * }} input
 * @returns {EnvelopeAlignmentResult & { refOnsets: number, selfOnsets: number, refRms: number, selfRms: number }}
 */
export function alignAudioPcm(input) {
  const rate = assertAllowedRate(input.rate);
  const sampleRate = input.sampleRate ?? TARGET_SAMPLE_RATE;
  const selfWindowStartMs = input.selfWindowStartMs ?? 0;

  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`sampleRate 無效：${sampleRate}`);
  }

  const refPracticeMs = (input.refPcm.length / sampleRate) * 1000 / rate;
  const selfDurationMs = (input.selfPcm.length / sampleRate) * 1000;
  if (refPracticeMs < SYNC_THRESHOLDS.minOverlapMs || selfDurationMs < SYNC_THRESHOLDS.minOverlapMs) {
    return {
      confident: false,
      reason: 'segment-too-short',
      offsetMs: null,
      correlation: 0,
      psr: 0,
      peakRatio: 0,
      secondPeak: 0,
      overlapMs: 0,
      rate,
      refOnsets: 0,
      selfOnsets: 0,
      refRms: 0,
      selfRms: 0,
    };
  }

  const refExtracted = extractOnsetEnvelope(input.refPcm, sampleRate);
  const selfExtracted = extractOnsetEnvelope(input.selfPcm, sampleRate);

  if (
    refExtracted.rms < SYNC_THRESHOLDS.minSignalRms ||
    selfExtracted.rms < SYNC_THRESHOLDS.minSignalRms ||
    refExtracted.activeOnsets < SYNC_THRESHOLDS.minActiveOnsets ||
    selfExtracted.activeOnsets < SYNC_THRESHOLDS.minActiveOnsets
  ) {
    return {
      confident: false,
      reason: 'insufficient-onset-energy',
      offsetMs: null,
      correlation: 0,
      psr: 0,
      peakRatio: 0,
      secondPeak: 0,
      overlapMs: 0,
      rate,
      refOnsets: refExtracted.activeOnsets,
      selfOnsets: selfExtracted.activeOnsets,
      refRms: refExtracted.rms,
      selfRms: selfExtracted.rms,
    };
  }

  const aligned = alignAudioEnvelopes(refExtracted.envelope, selfExtracted.envelope, {
    rate,
    selfWindowStartMs,
  });

  return {
    ...aligned,
    refOnsets: refExtracted.activeOnsets,
    selfOnsets: selfExtracted.activeOnsets,
    refRms: refExtracted.rms,
    selfRms: selfExtracted.rms,
  };
}

/**
 * 依練習時間軸驗證有效抽取窗是否至少達最短重疊秒數。
 * 示範片在 0.5×／0.75× 下須先換算為練習時間（÷ rate），避免 2 秒示範片於 0.5×（4 秒練習）被提前誤拒。
 * @param {number} effStartSec
 * @param {number} effEndSec
 * @param {number} [rate=1]
 */
export function isPracticeWindowLongEnough(effStartSec, effEndSec, rate = 1) {
  if (!Number.isFinite(effStartSec) || !Number.isFinite(effEndSec) || !Number.isFinite(rate) || rate <= 0) return false;
  if (effEndSec <= effStartSec) return false;
  return (effEndSec - effStartSec) / rate >= SYNC_THRESHOLDS.minOverlapMs / 1000;
}

/**
 * 建立保時間軸的解碼音訊封包餵送器：
 * - 正向缺口（> 2ms）以有限零塊補齊靜音，保持 PCM 索引嚴格對齊 effStartSec，避免壓縮時間軸導致錯誤高信心偏移。
 * - 負向重疊或倒退封包（< -2ms）或格式突變一律拒絕，絕不靜默拉長或猜測時間軸。
 * - ±2ms 內容器時間戳捨入抖動沿連續取樣推進，不讓 WebM 1ms 量化誤殺合法錄影。
 * @param {{ effStartSec: number, effEndSec: number, sourceRate: number, downsampler: ReturnType<typeof createDownsampler> }} config
 */
export function createPacketTimelineFeeder({ effStartSec, effEndSec, sourceRate, downsampler }) {
  const totalWindowFrames = Math.max(0, Math.round((effEndSec - effStartSec) * sourceRate));
  const jitterFrames = Math.max(1, Math.round(PACKET_JITTER_TOLERANCE_SEC * sourceRate));
  const zeroChunk = new Float32Array(ZERO_CHUNK_FRAMES);
  /** @type {Float32Array[]} */
  let planeBuffers = [];
  let expectedFrame = 0;
  let decodedFrames = 0;
  let filledGapFrames = 0;

  /**
   * 餵入單個解碼後的 AudioSample，回傳是否合法及實際寫入的來源取樣幀數。
   * @param {{
   *   timestamp: number,
   *   sampleRate: number,
   *   numberOfChannels: number,
   *   numberOfFrames: number,
   *   copyTo: (dest: Float32Array, options: { planeIndex: number, format: 'f32-planar', frameOffset: number, frameCount: number }) => void,
   * }} sample
   * @returns {{ ok: true, pushedFrames: number } | { ok: false, reason: 'unsupported-or-cancelled' }}
   */
  function pushSample(sample) {
    if (
      !Number.isFinite(sample.timestamp) ||
      !Number.isFinite(sample.sampleRate) ||
      sample.sampleRate !== sourceRate ||
      !Number.isInteger(sample.numberOfChannels) ||
      sample.numberOfChannels <= 0 ||
      !Number.isInteger(sample.numberOfFrames) ||
      sample.numberOfFrames <= 0
    ) {
      return { ok: false, reason: 'unsupported-or-cancelled' };
    }

    const packetStartFrame = Math.round((sample.timestamp - effStartSec) * sourceRate);
    const packetEndFrame = packetStartFrame + sample.numberOfFrames;
    const winStart = Math.max(0, packetStartFrame);
    const winEnd = Math.min(totalWindowFrames, packetEndFrame);
    if (winEnd <= winStart) return { ok: true, pushedFrames: 0 };

    const delta = winStart - expectedFrame;
    if (delta < -jitterFrames) {
      return { ok: false, reason: 'unsupported-or-cancelled' };
    }
    if (delta > jitterFrames) {
      let remaining = delta;
      while (remaining > 0) {
        const chunk = Math.min(remaining, ZERO_CHUNK_FRAMES);
        downsampler.push(zeroChunk.subarray(0, chunk));
        remaining -= chunk;
      }
      expectedFrame += delta;
      filledGapFrames += delta;
    }

    const trimStart = winStart - packetStartFrame;
    const copyCount = Math.min(winEnd - winStart, totalWindowFrames - expectedFrame);
    if (copyCount <= 0) return { ok: true, pushedFrames: 0 };

    const channels = sample.numberOfChannels;
    if (planeBuffers.length !== channels || planeBuffers[0].length < copyCount) {
      const allocFrames = Math.max(copyCount, planeBuffers[0]?.length ?? 0);
      planeBuffers = Array.from({ length: channels }, () => new Float32Array(allocFrames));
    }
    const views = [];
    for (let ch = 0; ch < channels; ch++) {
      const view = planeBuffers[ch].subarray(0, copyCount);
      sample.copyTo(view, { planeIndex: ch, format: 'f32-planar', frameOffset: trimStart, frameCount: copyCount });
      views.push(view);
    }
    downsampler.push(views);
    expectedFrame += copyCount;
    decodedFrames += copyCount;
    return { ok: true, pushedFrames: copyCount };
  }

  return {
    pushSample,
    stats: () => ({ expectedFrame, decodedFrames, filledGapFrames }),
  };
}
