/* 檔案用途：驗證節奏波形與 8 拍刻度時間軸的分桶正規化、靜音防除零、變速對齊、鍵盤微調、WCAG AA 對比與無音軌降級。所在層：單元測試。主要關聯：web/waveform-timeline.js、web/beats.js、web/timeline.js、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { webFiles } from '../../scripts/web-assets.ts';
import { positions } from '../../web/timeline.js';
import {
  DEFAULT_WAVEFORM_BINS,
  MAX_BEAT_TICKS,
  MAX_WAVEFORM_BINS,
  MIN_WAVEFORM_BINS,
  WAVEFORM_PALETTE,
  binWaveformEnvelope,
  buildBeatTicks,
  buildSecondsRulerTicks,
  buildWaveformTimelineModel,
  clampWaveformBins,
  computeWaveformWindowBounds,
  createWaveformTimelineUI,
  findNearestBeatTick,
  formatTimelineAriaValueText,
  prefersReducedMotion,
  ratioToTimelineMs,
  renderWaveformTimeline,
  sliceWaveformBinsToWindow,
  stepTimelineByKeyboard,
} from '../../web/waveform-timeline.js';

function srgbChannelToLinear(hexChannel: string): number {
  const value = Number.parseInt(hexChannel, 16) / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = srgbChannelToLinear(clean.slice(0, 2));
  const g = srgbChannelToLinear(clean.slice(2, 4));
  const b = srgbChannelToLinear(clean.slice(4, 6));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

interface DrawRecord {
  op: string;
  args: unknown[];
  strokeStyle?: string;
  fillStyle?: string;
  lineWidth?: number;
  dash?: number[];
}

function createMockCanvas(cssWidth = 600, cssHeight = 88) {
  const records: DrawRecord[] = [];
  let dash: number[] = [];
  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    save() {
      records.push({ op: 'save', args: [] });
    },
    restore() {
      records.push({ op: 'restore', args: [] });
      dash = [];
    },
    setTransform(...args: unknown[]) {
      records.push({ op: 'setTransform', args });
    },
    setLineDash(next: number[]) {
      dash = [...next];
      records.push({ op: 'setLineDash', args: [dash] });
    },
    clearRect(...args: unknown[]) {
      records.push({ op: 'clearRect', args });
    },
    fillRect(...args: unknown[]) {
      records.push({ op: 'fillRect', args, fillStyle: ctx.fillStyle });
    },
    fillText(...args: unknown[]) {
      records.push({ op: 'fillText', args, fillStyle: ctx.fillStyle });
    },
    beginPath() {
      records.push({ op: 'beginPath', args: [] });
    },
    moveTo(...args: unknown[]) {
      records.push({ op: 'moveTo', args });
    },
    lineTo(...args: unknown[]) {
      records.push({ op: 'lineTo', args });
    },
    closePath() {
      records.push({ op: 'closePath', args: [] });
    },
    stroke() {
      records.push({
        op: 'stroke',
        args: [],
        strokeStyle: ctx.strokeStyle,
        lineWidth: ctx.lineWidth,
        dash: [...dash],
      });
    },
    fill() {
      records.push({ op: 'fill', args: [], fillStyle: ctx.fillStyle });
    },
  };

  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const attrs = new Map<string, string>();
  const capturedPointers: number[] = [];
  const releasedPointers: number[] = [];
  const canvas = {
    width: cssWidth,
    height: cssHeight,
    clientWidth: cssWidth,
    clientHeight: cssHeight,
    tabIndex: -1,
    getContext(id: '2d') {
      return id === '2d' ? ctx : null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: cssWidth, height: cssHeight };
    },
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    addEventListener(name: string, fn: (event: unknown) => void) {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      set.add(fn);
    },
    removeEventListener(name: string, fn: (event: unknown) => void) {
      listeners.get(name)?.delete(fn);
    },
    setPointerCapture(pointerId: number) {
      capturedPointers.push(pointerId);
    },
    releasePointerCapture(pointerId: number) {
      releasedPointers.push(pointerId);
    },
    focus() {},
    emit(name: string, event: unknown) {
      for (const fn of listeners.get(name) ?? []) fn(event);
    },
  };
  return { canvas, ctx, records, attrs, listeners, capturedPointers, releasedPointers };
}

describe('waveform-timeline 分桶正規化與安全防護', () => {
  test('clampWaveformBins 固定夾限在 240–480 之間並處理非有限值', () => {
    expect(clampWaveformBins()).toBe(DEFAULT_WAVEFORM_BINS);
    expect(clampWaveformBins(10)).toBe(MIN_WAVEFORM_BINS);
    expect(clampWaveformBins(10_000)).toBe(MAX_WAVEFORM_BINS);
    expect(clampWaveformBins(240)).toBe(240);
    expect(clampWaveformBins(480)).toBe(480);
    expect(clampWaveformBins(Number.NaN)).toBe(DEFAULT_WAVEFORM_BINS);
    expect(clampWaveformBins(Number.POSITIVE_INFINITY)).toBe(DEFAULT_WAVEFORM_BINS);
  });

  test('binWaveformEnvelope 支援 Onset 正向半波整流與 PCM 絕對值峰值分桶', () => {
    // 模擬 SuperFlux 白化 Onset 包絡（負值為安靜谷值，正值為鼓點瞬態）。
    const onset = new Float32Array(1200);
    onset.fill(-1.5);
    onset[0] = 2.0;
    onset[600] = 4.0;
    const binnedOnset = binWaveformEnvelope(onset, { bins: 240, valueMode: 'positive' });
    expect(binnedOnset.binCount).toBe(240);
    expect(binnedOnset.bins.length).toBe(240);
    expect(binnedOnset.hasWaveform).toBe(true);
    expect(binnedOnset.isSilent).toBe(false);
    expect(binnedOnset.peak).toBeCloseTo(4.0, 5);
    expect(binnedOnset.bins[0]).toBeCloseTo(0.5, 5);
    expect(binnedOnset.bins[120]).toBeCloseTo(1.0, 5);
    expect(binnedOnset.bins[50]).toBe(0);

    // 模擬雙極性單聲道 PCM，負峰值也必須保留能量。
    const pcm = new Float32Array(480);
    pcm[10] = -0.8;
    pcm[240] = 0.4;
    const binnedPcm = binWaveformEnvelope(pcm, { bins: 240, valueMode: 'abs' });
    expect(binnedPcm.hasWaveform).toBe(true);
    expect(binnedPcm.peak).toBeCloseTo(0.8, 5);
    expect(binnedPcm.bins[5]).toBeCloseTo(1.0, 5);
    expect(binnedPcm.bins[120]).toBeCloseTo(0.5, 5);
  });

  test('靜音全零、空陣列、null 與含 NaN／Infinity 的輸入皆防除零且數值安全', () => {
    const silent = binWaveformEnvelope(new Float32Array(2000));
    expect(silent.hasWaveform).toBe(false);
    expect(silent.isSilent).toBe(true);
    expect(silent.peak).toBe(0);
    expect(silent.bins.every(v => v === 0 && Number.isFinite(v))).toBe(true);

    const empty = binWaveformEnvelope([]);
    expect(empty.hasWaveform).toBe(false);
    expect(empty.binCount).toBe(DEFAULT_WAVEFORM_BINS);

    const missing = binWaveformEnvelope(null);
    expect(missing.hasWaveform).toBe(false);

    const poisoned = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.25, 0.5];
    const safe = binWaveformEnvelope(poisoned, { bins: 240, valueMode: 'abs' });
    expect(safe.hasWaveform).toBe(true);
    expect(safe.bins.every(v => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
    expect(safe.bins[safe.bins.length - 1]).toBeCloseTo(1, 5);
  });

  test('超長 5 分鐘音訊包絡仍維持固定上限 bins，短樣本亦能單調填滿不留 NaN', () => {
    const fiveMinAt200Hz = new Float32Array(60_000);
    fiveMinAt200Hz[30_000] = 3.2;
    const longBinned = binWaveformEnvelope(fiveMinAt200Hz, { bins: 999 });
    expect(longBinned.binCount).toBe(MAX_WAVEFORM_BINS);
    expect(longBinned.bins.length).toBe(MAX_WAVEFORM_BINS);
    expect(longBinned.bins[MAX_WAVEFORM_BINS / 2]).toBeCloseTo(1, 5);

    const shortArr = new Float32Array([0.2, 0.6, 1.0]);
    const shortBinned = binWaveformEnvelope(shortArr, { bins: 240 });
    expect(shortBinned.binCount).toBe(240);
    expect(shortBinned.bins[0]).toBeCloseTo(0.2, 5);
    expect(shortBinned.bins[100]).toBeCloseTo(0.6, 5);
    expect(shortBinned.bins[239]).toBeCloseTo(1.0, 5);
  });

  test('sliceWaveformBinsToWindow 依原片視窗精準切片並在重疊區外補零', () => {
    const bins = new Float32Array(240);
    // 在原片 5000ms（中點）放一個強拍。
    bins[120] = 1.0;
    const windowData = { bins, startMs: 0, endMs: 10_000 };
    const sliced = sliceWaveformBinsToWindow(windowData, 2_500, 12_500, 240);
    expect(sliced.hasWaveform).toBe(true);
    // 5000ms 落在 [2500, 12500] 的 25% 位置（bin 60）。
    expect(sliced.bins[60]).toBeCloseTo(1.0, 5);
    // 10000ms 之後超出已抽取範圍，應補零。
    expect(sliced.bins[220]).toBe(0);

    // 預設保留既有正規化比例，避免安靜區底噪在切片後被放大成滿格假鼓點。
    const quietBins = new Float32Array(240);
    quietBins[10] = 1.0;
    quietBins[180] = 0.01;
    const preserved = sliceWaveformBinsToWindow({ bins: quietBins, startMs: 0, endMs: 10_000 }, 5_000, 10_000, 240);
    expect(preserved.hasWaveform).toBe(true);
    expect(preserved.bins[120]).toBeCloseTo(0.01, 5);
    const renormalized = sliceWaveformBinsToWindow({ bins: quietBins, startMs: 0, endMs: 10_000 }, 5_000, 10_000, 240, { renormalize: true });
    expect(renormalized.bins[120]).toBeCloseTo(1.0, 5);

    const disjoint = sliceWaveformBinsToWindow(windowData, 15_000, 20_000, 240);
    expect(disjoint.hasWaveform).toBe(false);
    expect(disjoint.isSilent).toBe(true);
  });

  test('computeWaveformWindowBounds 依實際解碼樣本夾住尾端，防止短音軌波形拉長漂移', () => {
    expect(computeWaveformWindowBounds(1, 11, 40_000, 8000)).toEqual({ startMs: 1000, endMs: 6000 });
    expect(computeWaveformWindowBounds(1, 5, 80_000, 8000)).toEqual({ startMs: 1000, endMs: 5000 });
    expect(computeWaveformWindowBounds(1, 5, 0, 8000)).toBeNull();
    expect(computeWaveformWindowBounds(5, 5, 8000, 8000)).toBeNull();
  });
});

describe('waveform-timeline 變速刻度對齊與無 BeatGrid 回退', () => {
  const beatGrid = { bpm: 120, firstBeatMs: 1000, countInBeats: 4 };

  test('0.5× / 0.75× / 1× 三種比較速度皆精確對齊 timeline.js positions()', () => {
    for (const rate of [0.5, 0.75, 1]) {
      const recipe = {
        startMs: 1000,
        endMs: 9000,
        rate,
        offsetMs: -500,
        selfDurationMs: 20_000,
        referenceMirror: false,
        selfMirror: false,
      };
      const model = buildWaveformTimelineModel({ recipe, beatGrid, accentStyle: 'on1' });
      expect(model.mode).toBe('beats');
      expect(model.rate).toBe(rate);
      expect(model.ticks.length).toBeGreaterThan(8);
      for (const tick of model.ticks) {
        const mapped = positions(recipe, tick.timeMs);
        expect(Math.abs(mapped.referenceMs - tick.sourceMs)).toBeLessThan(0.01);
        expect(tick.ratio).toBeGreaterThanOrEqual(0);
        expect(tick.ratio).toBeLessThanOrEqual(1);
      }
    }
  });

  test('Salsa On1 區分第 1／5 拍主重拍與第 4／8 拍休止拍；On2 強調 2／6 拍', () => {
    const on1Ticks = buildBeatTicks({
      durationMs: 4000,
      startMs: 0,
      rate: 1,
      beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
      accentStyle: 'on1',
    });
    expect(on1Ticks.slice(0, 8).map(t => t.beat)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(on1Ticks[0].isBarStart).toBe(true);
    expect(on1Ticks[0].isBreak).toBe(true);
    expect(on1Ticks[0].ariaLabel).toContain('第 1 拍');
    expect(on1Ticks[0].ariaLabel).toContain('On1 重拍');
    expect(on1Ticks[4].isHalfBarAccent).toBe(true);
    expect(on1Ticks[4].isBreak).toBe(true);
    expect(on1Ticks[4].ariaLabel).toContain('第 5 拍');
    expect(on1Ticks[4].ariaLabel).toContain('On1 重拍');
    expect(on1Ticks[3].isRest).toBe(true);
    expect(on1Ticks[7].isRest).toBe(true);

    const on2Ticks = buildBeatTicks({
      durationMs: 4000,
      startMs: 0,
      rate: 1,
      beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
      accentStyle: 'on2',
    });
    expect(on2Ticks[1].isBreak).toBe(true);
    expect(on2Ticks[5].isBreak).toBe(true);
    expect(on2Ticks[0].isBreak).toBe(false);
    expect(on2Ticks[4].isBreak).toBe(false);
  });

  test('無 BeatGrid 或無效 BeatGrid 時優雅回退為純秒數刻度尺', () => {
    const noGrid = buildWaveformTimelineModel({ durationMs: 8000, beatGrid: null });
    expect(noGrid.mode).toBe('seconds');
    expect(noGrid.ticks).toEqual([]);
    expect(noGrid.rulerTicks.length).toBe(5);
    expect(noGrid.rulerTicks[0].label).toBe('0 秒');
    expect(noGrid.rulerTicks[4].label).toBe('8 秒');

    const badGrid = buildWaveformTimelineModel({
      durationMs: 8000,
      beatGrid: { bpm: 999, firstBeatMs: -10, countInBeats: 3 },
    });
    expect(badGrid.mode).toBe('seconds');
    expect(badGrid.ticks).toEqual([]);
    expect(buildSecondsRulerTicks(0)).toEqual([]);
  });

  test('超高速 300 BPM 長片刻度數真正觸發 MAX_BEAT_TICKS 上限保護', () => {
    const ticks = buildBeatTicks({
      durationMs: 500_000,
      beatGrid: { bpm: 300, firstBeatMs: 0, countInBeats: 0 },
    });
    expect(ticks.length).toBe(MAX_BEAT_TICKS);
  });

  test('比較區間超過已抽取 60 秒音訊視窗時標記 isPartialWaveform', () => {
    const bins = new Float32Array(240);
    bins[100] = 0.8;
    const partial = buildWaveformTimelineModel({
      durationMs: 120_000,
      waveformWindow: { bins, startMs: 0, endMs: 60_000 },
      beatGrid: null,
    });
    expect(partial.hasWaveform).toBe(true);
    expect(partial.isPartialWaveform).toBe(true);
  });
});

describe('waveform-timeline 點擊吸附、鍵盤微調與讀屏文字', () => {
  const beatModel = buildWaveformTimelineModel({
    durationMs: 8000,
    beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
    accentStyle: 'on1',
  });
  const secondsModel = buildWaveformTimelineModel({ durationMs: 8000, beatGrid: null });

  test('findNearestBeatTick 與 ratioToTimelineMs 正確吸附並處理平手偏好較早拍', () => {
    expect(ratioToTimelineMs(beatModel, 0.5)).toBeCloseTo(4000, 5);
    expect(ratioToTimelineMs(beatModel, 2)).toBeCloseTo(8000, 5);
    expect(ratioToTimelineMs(beatModel, -1)).toBe(0);
    // 120 BPM 每拍 500ms；750ms 正好位於第 2 拍（500ms）與第 3 拍（1000ms）中點。
    const tied = findNearestBeatTick(beatModel, 750);
    expect(tied?.beat).toBe(2);
    expect(findNearestBeatTick(secondsModel, 1000)).toBeNull();
  });

  test('鍵盤支援逐拍、Shift+方向鍵 0.01 秒微調、PageUp／PageDown 八拍、[／] 主重拍與 Home／End', () => {
    expect(stepTimelineByKeyboard(beatModel, 0, 'ArrowRight')?.nextMs).toBeCloseTo(500, 5);
    expect(stepTimelineByKeyboard(beatModel, 500, 'ArrowLeft')?.nextMs).toBeCloseTo(0, 5);
    expect(stepTimelineByKeyboard(beatModel, 1000, 'ArrowRight', { shiftKey: true })?.nextMs).toBeCloseTo(1010, 5);
    expect(stepTimelineByKeyboard(beatModel, 1000, 'ArrowLeft', { shiftKey: true })?.nextMs).toBeCloseTo(990, 5);
    expect(stepTimelineByKeyboard(beatModel, 0, 'PageDown')?.nextMs).toBeCloseTo(4000, 5);
    expect(stepTimelineByKeyboard(beatModel, 4000, 'PageUp')?.nextMs).toBeCloseTo(0, 5);
    // [／] 在 Salsa On1 中只停在第 1 拍（0ms, 4000ms）與第 5 拍（2000ms, 6000ms）。
    expect(stepTimelineByKeyboard(beatModel, 0, ']')?.nextMs).toBeCloseTo(2000, 5);
    expect(stepTimelineByKeyboard(beatModel, 2000, ']')?.nextMs).toBeCloseTo(4000, 5);
    expect(stepTimelineByKeyboard(beatModel, 4000, '[')?.nextMs).toBeCloseTo(2000, 5);
    expect(stepTimelineByKeyboard(beatModel, 3200, 'Home')?.nextMs).toBe(0);
    expect(stepTimelineByKeyboard(beatModel, 3200, 'End')?.nextMs).toBe(8000);

    // On2 模式下 [／] 只跳轉第 2／6 拍（500ms, 2500ms）。
    const on2Model = buildWaveformTimelineModel({
      durationMs: 4000,
      beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
      accentStyle: 'on2',
    });
    expect(stepTimelineByKeyboard(on2Model, 0, ']')?.nextMs).toBeCloseTo(500, 5);
    expect(stepTimelineByKeyboard(on2Model, 500, ']')?.nextMs).toBeCloseTo(2500, 5);

    // 播放頭在首拍前或尾拍後時，PageUp／PageDown 須停在對應端點，不可反向跳轉震盪。
    const edgeBeatModel = buildWaveformTimelineModel({
      durationMs: 4000,
      beatGrid: { bpm: 120, firstBeatMs: 250, countInBeats: 0 },
    });
    expect(stepTimelineByKeyboard(edgeBeatModel, 100, 'PageUp')).toMatchObject({ nextMs: 0, snappedTick: null });
    expect(stepTimelineByKeyboard(edgeBeatModel, 3900, 'PageDown')).toMatchObject({ nextMs: 4000, snappedTick: null });
    expect(stepTimelineByKeyboard(edgeBeatModel, 4000, 'PageDown')).toMatchObject({ nextMs: 4000, snappedTick: null });
    expect(stepTimelineByKeyboard(edgeBeatModel, 3700, 'PageDown')?.nextMs).toBeCloseTo(3750, 5);
    expect(stepTimelineByKeyboard(edgeBeatModel, 300, 'PageUp')?.nextMs).toBeCloseTo(250, 5);

    // 無 BeatGrid 時左右鍵微調 ±0.1 秒，[／] 不攔截。
    expect(stepTimelineByKeyboard(secondsModel, 1000, 'ArrowRight')?.nextMs).toBeCloseTo(1100, 5);
    expect(stepTimelineByKeyboard(secondsModel, 1000, 'ArrowLeft')?.nextMs).toBeCloseTo(900, 5);
    expect(stepTimelineByKeyboard(secondsModel, 1000, ']')).toBeNull();
  });

  test('formatTimelineAriaValueText 清楚播報秒數、八拍組號與重拍語意', () => {
    expect(formatTimelineAriaValueText(beatModel, 2000)).toBe('2.000 秒，第 1 組八拍 第 5 拍（On1 重拍）');
    expect(formatTimelineAriaValueText(secondsModel, 1500)).toBe('1.500 秒');
    const offsetModel = buildWaveformTimelineModel({
      durationMs: 4000,
      beatGrid: { bpm: 120, firstBeatMs: 1000, countInBeats: 0 },
    });
    expect(formatTimelineAriaValueText(offsetModel, 500)).toBe('0.500 秒，第一拍之前');

    // 從拍與拍之間開播時，須依原片時間回報已在進行中的拍號，不可誤報「第一拍之前」。
    const midStartModel = buildWaveformTimelineModel({
      durationMs: 4000,
      startMs: 1250,
      beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
    });
    expect(formatTimelineAriaValueText(midStartModel, 0)).toBe('0.000 秒，第 1 組八拍 第 3 拍（踏步拍）');
    expect(formatTimelineAriaValueText(midStartModel, 250)).toBe('0.250 秒，第 1 組八拍 第 4 拍（休止拍）');
    const slowedMidStartModel = buildWaveformTimelineModel({
      durationMs: 4000,
      startMs: 1250,
      lowerMs: 250,
      rate: 0.5,
      beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
    });
    expect(formatTimelineAriaValueText(slowedMidStartModel, 0)).toBe('0.000 秒，第 1 組八拍 第 3 拍（踏步拍）');
  });
});

describe('waveform-timeline 繪圖、控制器生命週期、WCAG AA 與安全契約', () => {
  test('WAVEFORM_PALETTE 在深色背景上皆達 WCAG AA 對比門檻', () => {
    const bg = WAVEFORM_PALETTE.background;
    expect(contrastRatio(WAVEFORM_PALETTE.barPlayed, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.barUnplayed, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.beatOne, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.beatFive, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.beatRest, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.beatStep, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.labelPrimary, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.labelAccentFive, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.labelSecondary, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WAVEFORM_PALETTE.playhead, bg)).toBeGreaterThanOrEqual(4.5);
  });

  test('renderWaveformTimeline 鎖定 DPR 上限 2×、區分 1／5 拍且無音軌時不畫假波形條', () => {
    const { canvas, records } = createMockCanvas(640, 88);
    const wave = new Float32Array(240);
    wave[60] = 0.8;
    wave[180] = 1.0;
    const model = buildWaveformTimelineModel({
      envelope: wave,
      durationMs: 4000,
      beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
      accentStyle: 'on1',
    });
    expect(renderWaveformTimeline(canvas, model, { currentMs: 1000, cssWidth: 640, cssHeight: 88, dpr: 4 })).toBe(true);
    expect(canvas.width).toBe(1280);
    expect(canvas.height).toBe(176);
    expect(records.some(r => r.op === 'stroke' && r.strokeStyle === WAVEFORM_PALETTE.beatOne)).toBe(true);
    expect(records.some(r => r.op === 'stroke' && r.strokeStyle === WAVEFORM_PALETTE.beatFive)).toBe(true);
    expect(records.some(r => r.op === 'stroke' && r.strokeStyle === WAVEFORM_PALETTE.beatRest && (r.dash?.length ?? 0) > 0)).toBe(true);

    // 無音軌降級為純刻度尺，不應繪製 waveform barPlayed／barUnplayed。
    const fallback = createMockCanvas(640, 88);
    const pureRuler = buildWaveformTimelineModel({ durationMs: 4000, beatGrid: null });
    expect(renderWaveformTimeline(fallback.canvas, pureRuler, { currentMs: 0, cssWidth: 640, cssHeight: 88 })).toBe(true);
    expect(fallback.records.some(r => r.op === 'fillRect' && (r.fillStyle === WAVEFORM_PALETTE.barPlayed || r.fillStyle === WAVEFORM_PALETTE.barUnplayed))).toBe(false);
    expect(fallback.records.some(r => r.op === 'fillText' && r.args[0] === '0 秒')).toBe(true);
    expect(renderWaveformTimeline(fallback.canvas, pureRuler, { cssWidth: 0, cssHeight: 88 })).toBe(false);

    // On2 模式須強調第 2／6 拍而非第 1／5 拍，且 x=0 方塊不可向左裁切。
    const on2Canvas = createMockCanvas(640, 88);
    const on2Model = buildWaveformTimelineModel({
      envelope: wave,
      durationMs: 4000,
      beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 },
      accentStyle: 'on2',
    });
    expect(renderWaveformTimeline(on2Canvas.canvas, on2Model, { currentMs: 0, cssWidth: 640, cssHeight: 88 })).toBe(true);
    expect(on2Canvas.records.some(r => r.op === 'fillText' && r.args[0] === '8×1·2' && r.fillStyle === WAVEFORM_PALETTE.labelPrimary)).toBe(true);
    expect(on2Canvas.records.some(r => r.op === 'fillText' && r.args[0] === '6' && r.fillStyle === WAVEFORM_PALETTE.labelAccentFive)).toBe(true);
    const caps = on2Canvas.records.filter(r => r.op === 'fillRect' && r.fillStyle === WAVEFORM_PALETTE.beatOne);
    expect(caps.every(r => Number(r.args[0]) >= 0)).toBe(true);
  });

  test('createWaveformTimelineUI 支援 setWaveform、鍵盤保護、指標取消還原與 dispose 清理', () => {
    const { canvas, attrs, listeners } = createMockCanvas(600, 88);
    const statusEl = { textContent: '' };
    const seeks: Array<{ ms: number; commit: boolean }> = [];
    let rejectSeek = false;
    const ui = createWaveformTimelineUI({
      canvas,
      statusEl,
      onSeek: (nextMs, info) => {
        if (rejectSeek) return false;
        seeks.push({ ms: nextMs, commit: info.commit });
        return true;
      },
    });
    const recipe = {
      startMs: 0,
      endMs: 4000,
      rate: 1,
      offsetMs: 0,
      selfDurationMs: 4000,
      referenceMirror: false,
      selfMirror: false,
    };
    ui.sync({ recipe, beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 0 }, disabled: false, currentMs: 0 });
    expect(attrs.get('aria-disabled')).toBe('false');
    expect(canvas.tabIndex).toBe(0);
    expect(statusEl.textContent).toContain('純 8 拍刻度尺');

    const bins = new Float32Array(240);
    bins[100] = 0.9;
    ui.setWaveform({ bins, startMs: 0, endMs: 4000 });
    expect(ui.getModel().hasWaveform).toBe(true);
    expect(statusEl.textContent).toContain('已顯示本機波形');

    // 畸形視窗（endMs <= startMs）須安全清除並回退純刻度尺。
    ui.setWaveform({ bins, startMs: 4000, endMs: 1000 });
    expect(ui.getModel().hasWaveform).toBe(false);
    expect(ui.getModel().peak).toBe(0);
    ui.setWaveform({ bins, startMs: 0, endMs: 4000 });
    expect(ui.getModel().hasWaveform).toBe(true);

    // 鍵盤須略過修飾鍵與 IME 組字，避免攔截瀏覽器快捷鍵。
    canvas.emit('keydown', { key: 'ArrowRight', shiftKey: false, ctrlKey: true, preventDefault() {}, stopPropagation() {} });
    canvas.emit('keydown', { key: 'ArrowLeft', shiftKey: false, metaKey: true, preventDefault() {}, stopPropagation() {} });
    canvas.emit('keydown', { key: 'ArrowLeft', shiftKey: false, altKey: true, preventDefault() {}, stopPropagation() {} });
    canvas.emit('keydown', { key: ']', shiftKey: false, isComposing: true, preventDefault() {}, stopPropagation() {} });
    canvas.emit('keydown', { key: ']', shiftKey: false, keyCode: 229, preventDefault() {}, stopPropagation() {} });
    canvas.emit('keydown', { key: ']', shiftKey: false, defaultPrevented: true, preventDefault() {}, stopPropagation() {} });
    expect(seeks).toEqual([]);

    canvas.emit('keydown', { key: ']', shiftKey: false, preventDefault() {}, stopPropagation() {} });
    expect(seeks).toEqual([{ ms: 2000, commit: true }]);

    // 宿主拒收 onSeek 時不得提前改寫 aria-valuenow。
    rejectSeek = true;
    canvas.emit('keydown', { key: ']', shiftKey: false, preventDefault() {}, stopPropagation() {} });
    expect(attrs.get('aria-valuenow')).toBe('2.000');
    rejectSeek = false;

    // 指標拖曳途中遭 cancel 必須還原拖曳前位置；次要手指（isPrimary=false）不得劫持。
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 450, altKey: false });
    canvas.emit('pointerdown', { button: 0, isPrimary: false, pointerId: 2, clientX: 100, altKey: false });
    expect(attrs.get('aria-valuenow')).toBe('3.000');
    canvas.emit('pointercancel', { pointerId: 1 });
    expect(attrs.get('aria-valuenow')).toBe('2.000');

    // Alt 點擊吸附最近拍點，pointerup 後同步觸發 lostpointercapture 不得誤還原。
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 3, clientX: 160, altKey: true });
    canvas.emit('pointerup', { pointerId: 3, clientX: 160, altKey: true });
    canvas.emit('lostpointercapture', { pointerId: 3 });
    expect(attrs.get('aria-valuenow')).toBe('1.000');

    const internalBins = ui.getModel().bins;
    ui.dispose();
    expect(internalBins.every(v => v === 0)).toBe(true);
    expect(ui.getModel().hasWaveform).toBe(false);
    expect(ui.getModel().peak).toBe(0);
    expect(attrs.get('aria-disabled')).toBe('true');
    expect(canvas.tabIndex).toBe(-1);
    expect(listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(listeners.get('lostpointercapture')?.size ?? 0).toBe(0);
  });

  test('prefersReducedMotion 在有無 matchMedia 環境下皆安全回傳', () => {
    expect(prefersReducedMotion(undefined)).toBe(false);
    expect(prefersReducedMotion({ matchMedia: () => ({ matches: true }) })).toBe(true);
    expect(prefersReducedMotion({ matchMedia: () => ({ matches: false }) })).toBe(false);
  });

  test('已登記 scripts/web-assets.ts 且嚴禁主執行緒整檔 decodeAudioData／arrayBuffer 與背景永久 rAF', () => {
    expect(webFiles).toContain('waveform-timeline.js');
    const source = readFileSync(resolve(import.meta.dir, '../../web/waveform-timeline.js'), 'utf8');
    expect(source).not.toContain('decodeAudioData');
    expect(source).not.toContain('.arrayBuffer(');
    expect(source).not.toMatch(/\brequestAnimationFrame\s*\(/);
  });

  test('setDisabled／sync 停用取消拖曳、onPointerDown 拒收釋放 capture 且 cancelActiveDrag 尊重宿主拒收', () => {
    const { canvas, attrs, capturedPointers, releasedPointers } = createMockCanvas(400, 88);
    const statusEl = { textContent: '' };
    const seeks: Array<{ ms: number; commit: boolean; cancelled?: boolean }> = [];
    let rejectSeek = false;
    const ui = createWaveformTimelineUI({
      canvas,
      statusEl,
      onSeek: (nextMs, info) => {
        if (rejectSeek) return false;
        seeks.push({ ms: nextMs, commit: info.commit, cancelled: info.cancelled });
        return true;
      },
    });
    const recipe = {
      startMs: 0,
      endMs: 4000,
      rate: 1,
      offsetMs: 0,
      selfDurationMs: 4000,
      referenceMirror: false,
      selfMirror: false,
    };
    ui.sync({ recipe, beatGrid: null, disabled: false, currentMs: 1000 });

    // onPointerDown 遭宿主拒收時，須立即解除 dragging 並釋放 capture，避免後續指標事件卡死。
    rejectSeek = true;
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 10, clientX: 300, altKey: false });
    expect(capturedPointers).toEqual([10]);
    expect(releasedPointers).toEqual([10]);
    expect(attrs.get('aria-valuenow')).toBe('1.000');
    rejectSeek = false;
    canvas.emit('pointermove', { pointerId: 10, clientX: 350, altKey: false });
    canvas.emit('pointerup', { pointerId: 10, clientX: 350, altKey: false });
    expect(seeks).toEqual([]);

    // 拖曳途中 setDisabled(true) 須釋放 capture、還原 dragStartMs 並忽略舊 pointerId 的 pointerup。
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 11, clientX: 300, altKey: false });
    expect(attrs.get('aria-valuenow')).toBe('3.000');
    ui.setDisabled(true);
    expect(releasedPointers).toEqual([10, 11]);
    expect(attrs.get('aria-disabled')).toBe('true');
    expect(attrs.get('aria-valuenow')).toBe('1.000');
    expect(seeks.at(-1)).toEqual({ ms: 1000, commit: false, cancelled: true });
    canvas.emit('pointerup', { pointerId: 11, clientX: 300, altKey: false });
    expect(seeks.filter(s => s.commit)).toEqual([]);

    // sync({ disabled: true }) 拖曳途中停用亦須釋放 capture 並還原。
    ui.setDisabled(false);
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 12, clientX: 250, altKey: false });
    expect(attrs.get('aria-valuenow')).toBe('2.500');
    ui.sync({ recipe, beatGrid: null, disabled: true });
    expect(releasedPointers).toEqual([10, 11, 12]);
    expect(attrs.get('aria-valuenow')).toBe('1.000');
    expect(seeks.at(-1)).toEqual({ ms: 1000, commit: false, cancelled: true });

    // cancelActiveDrag 遇宿主拒收還原時，保留畫布 currentMs 不與宿主脫鉤，仍須釋放 capture。
    ui.setDisabled(false);
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 13, clientX: 300, altKey: false });
    expect(attrs.get('aria-valuenow')).toBe('3.000');
    rejectSeek = true;
    canvas.emit('pointercancel', { pointerId: 13 });
    expect(releasedPointers).toEqual([10, 11, 12, 13]);
    expect(attrs.get('aria-valuenow')).toBe('3.000');
  });

  test('波形畫布保留垂直捲頁 touch-action: pan-y，且停用期間鍵盤導覽仍攔截捲頁與冒泡', () => {
    const cssSource = readFileSync(resolve(import.meta.dir, '../../web/style.css'), 'utf8');
    const ruleMatch = cssSource.match(/\.waveform-timeline-canvas\s*\{[^}]*\}/);
    expect(ruleMatch).not.toBeNull();
    expect(ruleMatch![0]).toMatch(/touch-action:\s*pan-y\s*;/);

    const { canvas, attrs } = createMockCanvas(400, 88);
    const statusEl = { textContent: '' };
    const seeks: number[] = [];
    const ui = createWaveformTimelineUI({
      canvas,
      statusEl,
      onSeek: nextMs => {
        seeks.push(nextMs);
        return true;
      },
    });
    const recipe = {
      startMs: 0,
      endMs: 4000,
      rate: 1,
      offsetMs: 0,
      selfDurationMs: 4000,
      referenceMirror: false,
      selfMirror: false,
    };
    ui.sync({ recipe, beatGrid: null, disabled: false, currentMs: 1000 });
    ui.setDisabled(true);

    let pageDownPrevented = false;
    let pageDownStopped = false;
    canvas.emit('keydown', {
      key: 'PageDown',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 34,
      preventDefault: () => { pageDownPrevented = true; },
      stopPropagation: () => { pageDownStopped = true; },
    });
    expect(pageDownPrevented).toBe(true);
    expect(pageDownStopped).toBe(true);

    let shiftArrowPrevented = false;
    let shiftArrowStopped = false;
    canvas.emit('keydown', {
      key: 'ArrowRight',
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      defaultPrevented: false,
      isComposing: false,
      keyCode: 39,
      preventDefault: () => { shiftArrowPrevented = true; },
      stopPropagation: () => { shiftArrowStopped = true; },
    });
    expect(shiftArrowPrevented).toBe(true);
    expect(shiftArrowStopped).toBe(true);
    expect(seeks).toEqual([]);
    expect(attrs.get('aria-valuenow')).toBe('1.000');
  });

  test('main.js 接線保留真實拖曳起點，align 失敗、operation 任務前拒收與中途停用皆正確還原', async () => {
    const mainSource = readFileSync(resolve(import.meta.dir, '../../web/main.js'), 'utf8');
    const match = mainSource.match(
      /\/\*\* @type \{\{ ms: number, scrubValue: string \} \| null\} \*\/\nlet waveformDragOrigin = null;\nconst waveformTimeline = createWaveformTimelineUI\(\{[\s\S]*?\n\}\);\nfunction disabledByOperation\(\) \{[\s\S]*?\n\}/,
    );
    expect(match).not.toBeNull();

    const { canvas, attrs, releasedPointers } = createMockCanvas(400, 88);
    const statusEl = { textContent: '' };
    const scrubEl = { value: '1' };
    const frameReadoutEl = { textContent: '' };
    const statuses: string[] = [];
    let alignHandler: (recipe: unknown, nextMs: number, signal: AbortSignal) => Promise<void> = async () => {};
    let operationHandler: (task: (signal: AbortSignal) => Promise<void>) => Promise<void> = async task => {
      await task(new AbortController().signal);
    };
    let locked = false;

    const context: {
      createWaveformTimelineUI: typeof createWaveformTimelineUI;
      AbortController: typeof AbortController;
      setTimeout: typeof setTimeout;
      clearTimeout: typeof clearTimeout;
      $: (id: string) => unknown;
      active: object | null;
      storageUnconfirmed: () => boolean;
      comparisonElapsedMs: number;
      syncFrameReadout: (elapsedMs: number) => void;
      operation: (task: (signal: AbortSignal) => Promise<void>) => Promise<void>;
      align: (currentRecipe: unknown, nextMs: number, signal: AbortSignal) => Promise<void>;
      recipe: () => {
        startMs: number;
        endMs: number;
        rate: number;
        offsetMs: number;
        selfDurationMs: number;
        referenceMirror: boolean;
        selfMirror: boolean;
      };
      status: (msg: string) => number;
      formatTimecode: (ms: number) => string;
      waveformTimeline?: ReturnType<typeof createWaveformTimelineUI>;
    } = {
      createWaveformTimelineUI,
      AbortController,
      setTimeout,
      clearTimeout,
      $: (id: string) => {
        if (id === 'waveform-timeline-canvas') return canvas;
        if (id === 'waveform-timeline-status') return statusEl;
        if (id === 'scrub') return scrubEl;
        if (id === 'frame-readout') return frameReadoutEl;
        if (id === 'compare') return { disabled: locked };
        throw new Error(`未預期的元素 ${id}`);
      },
      active: null,
      storageUnconfirmed: () => locked,
      comparisonElapsedMs: 1000,
      syncFrameReadout: (elapsedMs: number) => {
        frameReadoutEl.textContent = `${(elapsedMs / 1000).toFixed(3)} 秒`;
        context.waveformTimeline?.setPlayhead(elapsedMs);
      },
      operation: (task: (signal: AbortSignal) => Promise<void>) => operationHandler(task),
      align: (currentRecipe: unknown, nextMs: number, signal: AbortSignal) => alignHandler(currentRecipe, nextMs, signal),
      recipe: () => ({
        startMs: 0,
        endMs: 4000,
        rate: 1,
        offsetMs: 0,
        selfDurationMs: 4000,
        referenceMirror: false,
        selfMirror: false,
      }),
      status: (msg: string) => statuses.push(msg),
      formatTimecode: (ms: number) => `${(ms / 1000).toFixed(2)}s`,
    };
    runInNewContext(
      `${match![0]}\nglobalThis.waveformTimeline = waveformTimeline;`,
      context,
    );
    const ui = context.waveformTimeline;
    if (!ui) throw new Error('waveformTimeline 未初始化');
    ui.sync({ recipe: context.recipe(), beatGrid: null, disabled: false, currentMs: 1000 });

    // 1. 拖曳預覽期間不改寫 comparisonElapsedMs 與 #scrub；align() 失敗須還原至真實起點 1000ms。
    let rejectAlign: ((reason?: unknown) => void) | null = null;
    let firstAlignCalls = 0;
    alignHandler = (_recipe, _ms, _signal) => {
      firstAlignCalls += 1;
      return firstAlignCalls === 1
        ? new Promise((_, reject) => { rejectAlign = reject; })
        : Promise.resolve();
    };
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 1, clientX: 250, altKey: false });
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('2.500 秒');
    canvas.emit('pointermove', { pointerId: 1, clientX: 350, altKey: false });
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('3.500 秒');
    canvas.emit('pointerup', { pointerId: 1, clientX: 350, altKey: false });
    await Promise.resolve();
    expect(context.comparisonElapsedMs).toBe(3500);
    rejectAlign?.(new Error('align failed'));
    await new Promise(resolveTick => setTimeout(resolveTick, 0));
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('1.000 秒');
    expect(attrs.get('aria-valuenow')).toBe('1.000');

    // 2. align() 遭 AbortError 中斷須以未中止的獨立 signal 還原媒體至起點，且還原錯誤不得覆蓋原始錯誤。
    const events: string[] = [];
    const seenCalls: Array<{ ms: number; abortedAtCall: boolean; signal: AbortSignal }> = [];
    let activeController = new AbortController();
    operationHandler = async task => {
      activeController = new AbortController();
      try {
        await task(activeController.signal);
        events.push('resolved');
      } catch (err) {
        events.push(`rejected:${err instanceof Error ? err.name : String(err)}`);
      }
    };
    alignHandler = async (_recipe, ms, signal) => {
      seenCalls.push({ ms, abortedAtCall: signal.aborted, signal });
      events.push(`align:${ms}`);
      if (ms !== 1000) {
        activeController.abort();
        throw new DOMException('Aborted', 'AbortError');
      }
      // 模擬恢復時媒體層回報新錯誤，外層仍須保留原始 AbortError。
      throw new Error('recovery failed');
    };
    const origSyncFrameReadout = context.syncFrameReadout;
    context.syncFrameReadout = (elapsedMs: number) => {
      if (elapsedMs === 1000 && seenCalls.length === 2) events.push('restoreOrigin');
      origSyncFrameReadout(elapsedMs);
    };
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 2, clientX: 300, altKey: false });
    canvas.emit('pointerup', { pointerId: 2, clientX: 300, altKey: false });
    await new Promise(resolveTick => setTimeout(resolveTick, 0));
    context.syncFrameReadout = origSyncFrameReadout;
    expect(seenCalls.length).toBe(2);
    expect(seenCalls[0].ms).toBe(3000);
    expect(seenCalls[1].ms).toBe(1000);
    expect(seenCalls[1].abortedAtCall).toBe(false);
    expect(seenCalls[1].signal.aborted).toBe(false);
    expect(seenCalls[1].signal).not.toBe(seenCalls[0].signal);
    expect(events).toEqual(['align:3000', 'align:1000', 'restoreOrigin', 'rejected:AbortError']);
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('1.000 秒');
    expect(attrs.get('aria-valuenow')).toBe('1.000');

    // 2b. 還原期間 recipe() 若因媒體卸載拋錯，不可二次崩潰，仍須還原起點並保留原始錯誤。
    const origRecipe = context.recipe;
    let recipeCalls = 0;
    let caughtName = '';
    operationHandler = async task => {
      try {
        await task(new AbortController().signal);
      } catch (err) {
        caughtName = err instanceof Error ? err.message : String(err);
      }
    };
    alignHandler = async () => { throw new Error('seek boom'); };
    context.recipe = () => {
      recipeCalls += 1;
      if (recipeCalls >= 2) throw new Error('media unloaded');
      return origRecipe();
    };
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 6, clientX: 310, altKey: false });
    canvas.emit('pointerup', { pointerId: 6, clientX: 310, altKey: false });
    await new Promise(resolveTick => setTimeout(resolveTick, 0));
    context.recipe = origRecipe;
    expect(caughtName).toBe('seek boom');
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('1.000 秒');
    expect(attrs.get('aria-valuenow')).toBe('1.000');

    // 3. operation() 在任務開始前拒收（模擬 await ready/comparisonSave 後 storageUnconfirmed() 拋錯）仍須完整還原。
    operationHandler = async () => {
      await Promise.resolve();
      throw new Error('storageUnconfirmed');
    };
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 3, clientX: 320, altKey: false });
    canvas.emit('pointerup', { pointerId: 3, clientX: 320, altKey: false });
    await new Promise(resolveTick => setTimeout(resolveTick, 0));
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('1.000 秒');
    expect(attrs.get('aria-valuenow')).toBe('1.000');

    // 4. 拖曳中途啟動其他操作（active != null 且 setDisabled(true)）須取消拖曳、釋放 capture 並還原預覽讀數。
    operationHandler = async task => { await task(new AbortController().signal); };
    alignHandler = async () => {};
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 4, clientX: 300, altKey: false });
    expect(frameReadoutEl.textContent).toBe('3.000 秒');
    context.active = {};
    ui.setDisabled(true);
    expect(releasedPointers).toContain(4);
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('1.000 秒');
    expect(attrs.get('aria-valuenow')).toBe('1.000');
    context.active = null;
    ui.setDisabled(false);

    // 5. disabledByOperation() 在 pointerup 前變為 true 時，須清掉拖曳預覽並還原讀數與播放頭。
    canvas.emit('pointerdown', { button: 0, isPrimary: true, pointerId: 5, clientX: 280, altKey: false });
    expect(frameReadoutEl.textContent).toBe('2.800 秒');
    locked = true;
    canvas.emit('pointerup', { pointerId: 5, clientX: 280, altKey: false });
    expect(context.comparisonElapsedMs).toBe(1000);
    expect(scrubEl.value).toBe('1');
    expect(frameReadoutEl.textContent).toBe('1.000 秒');
    expect(attrs.get('aria-valuenow')).toBe('1.000');
    expect(statuses).toEqual([]);
  });
});
