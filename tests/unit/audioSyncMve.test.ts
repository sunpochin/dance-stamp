/* 檔案用途：驗證 MVE-1 本機頻譜互相關音訊對時純邏輯。所在層：單元測試。主要關聯：scripts/qa/ai-mve/audio-sync.ts。 */
import { describe, expect, test } from 'bun:test';
import { estimateAudioOffset } from '../../scripts/qa/ai-mve/audio-sync';

const RATE = 8000;

function makeNonPeriodicSignal(seconds: number): Float32Array {
  const pcm = new Float32Array(seconds * RATE);
  let seed = 0x12345678;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  let t = 0.2;
  let step = 0;
  while (t < seconds - 0.3) {
    const start = Math.floor(t * RATE);
    const freq = 180 + ((step * 53) % 520);
    const len = Math.floor(0.11 * RATE);
    for (let i = 0; i < len && start + i < pcm.length; i++) {
      const dt = i / RATE;
      pcm[start + i] += 0.6 * Math.exp(-dt * 26) * Math.sin(2 * Math.PI * freq * dt);
    }
    t += 0.22 + rand() * 0.36;
    step++;
  }
  return pcm;
}

function shiftSignal(src: Float32Array, offsetMs: number, noiseAmp = 0): Float32Array {
  const shiftSamples = Math.round((offsetMs / 1000) * RATE);
  const out = new Float32Array(src.length);
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0x100000000) * 2 - 1;
  };
  for (let i = 0; i < out.length; i++) {
    const j = i - shiftSamples;
    const base = j >= 0 && j < src.length ? src[j] : 0;
    out[i] = base + noiseAmp * rand();
  }
  return out;
}

function stretchSignal(src: Float32Array, rate: number): Float32Array {
  const out = new Float32Array(Math.floor(src.length / rate));
  for (let i = 0; i < out.length; i++) {
    const pos = i * rate;
    const lo = Math.floor(pos);
    const hi = Math.min(src.length - 1, lo + 1);
    const frac = pos - lo;
    out[i] = src[lo] * (1 - frac) + src[hi] * frac;
  }
  return out;
}

describe('MVE-1 本機音訊互相關對時', () => {
  const ref = makeNonPeriodicSignal(16);

  test('能準確辨識正偏移與負偏移', () => {
    const pos = estimateAudioOffset(ref, shiftSignal(ref, 2100), RATE, { rates: [1] });
    expect(pos.confident).toBe(true);
    expect(Math.abs(pos.offsetMs - 2100)).toBeLessThanOrEqual(20);

    const neg = estimateAudioOffset(ref, shiftSignal(ref, -1750), RATE, { rates: [1] });
    expect(neg.confident).toBe(true);
    expect(Math.abs(neg.offsetMs - -1750)).toBeLessThanOrEqual(20);
  });

  test('存在加性雜訊時仍維持穩定辨識', () => {
    const noisy = estimateAudioOffset(ref, shiftSignal(ref, 1400, 0.04), RATE, { rates: [1] });
    expect(noisy.confident).toBe(true);
    expect(Math.abs(noisy.offsetMs - 1400)).toBeLessThanOrEqual(30);
  });

  test('能同時識別 0.75× 與 0.5× 慢速示範與對應偏移', () => {
    const slowed75 = shiftSignal(stretchSignal(ref, 0.75), 1200, 0.015);
    const res75 = estimateAudioOffset(ref, slowed75, RATE, { rates: [1, 0.75, 0.5] });
    expect(res75.confident).toBe(true);
    expect(res75.rate).toBe(0.75);
    expect(Math.abs(res75.offsetMs - 1200)).toBeLessThanOrEqual(40);

    const slowed50 = shiftSignal(stretchSignal(ref, 0.5), 1500, 0.015);
    const res50 = estimateAudioOffset(ref, slowed50, RATE, { rates: [1, 0.75, 0.5] });
    expect(res50.confident).toBe(true);
    expect(res50.rate).toBe(0.5);
    expect(Math.abs(res50.offsetMs - 1500)).toBeLessThanOrEqual(60);
  });

  test('等距節拍器缺乏唯一主峰時應拒絕給出高信心偏移', () => {
    const clicks = new Float32Array(16 * RATE);
    const step = Math.round(0.5 * RATE);
    const len = Math.floor(0.05 * RATE);
    for (let start = Math.round(0.25 * RATE); start + len < clicks.length; start += step) {
      for (let i = 0; i < len; i++) {
        const dt = i / RATE;
        clicks[start + i] = 0.7 * Math.exp(-dt * 45) * Math.sin(2 * Math.PI * 1000 * dt);
      }
    }
    const shifted = shiftSignal(clicks, 1500);
    const res = estimateAudioOffset(clicks, shifted, RATE, { rates: [1] });
    expect(res.confident).toBe(false);
  });

  test('maxOffsetSec 為 0 時應嚴格限制零延遲且不偽造高區辨比', () => {
    const res = estimateAudioOffset(ref, shiftSignal(ref, 2100), RATE, { rates: [1], maxOffsetSec: 0 });
    expect(res.offsetMs).toBe(0);
    expect(res.confidenceRatio).toBe(0);
    expect(res.confident).toBe(false);
  });

  test('無效倍率、hopMs、sampleRate 或負 maxOffsetSec 應拋出 RangeError', () => {
    expect(() => estimateAudioOffset(ref, ref, RATE, { rates: [0] })).toThrow(RangeError);
    expect(() => estimateAudioOffset(ref, ref, RATE, { rates: [-0.5] })).toThrow(RangeError);
    expect(() => estimateAudioOffset(ref, ref, RATE, { rates: [Number.NaN] })).toThrow(RangeError);
    expect(() => estimateAudioOffset(ref, ref, RATE, { hopMs: 0 })).toThrow(RangeError);
    expect(() => estimateAudioOffset(ref, ref, 0, { rates: [1] })).toThrow(RangeError);
    expect(() => estimateAudioOffset(ref, ref, RATE, { maxOffsetSec: -1 })).toThrow(RangeError);
  });

  test('靜音片段應明確標記為不可信，避免誤導使用者', () => {
    const silent = new Float32Array(10 * RATE);
    const res = estimateAudioOffset(ref, silent, RATE, { rates: [1] });
    expect(res.confident).toBe(false);
  });
});
