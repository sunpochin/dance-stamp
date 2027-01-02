/* 檔案用途：驗證疊影等高自動對齊的閉式幾何、drawLayer 投影精度、多人誠實拒絕與 Worker 資源釋放。所在層：純合成單元測試。主要關聯：web/overlay-align.js、web/overlay-align-ui.js、web/comparison-renderer.js。 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { drawLayer, type Frame } from '../../web/comparison-renderer.js';
import {
  alignDetectedOverlay,
  computeAutoOverlayAlignment,
  computeBoxOverlayAlignment,
  containScaleRatios,
  formatAutoAlignFailure,
  overlayAlignmentToSliderValues,
  selectPrimaryPersonBox,
  solveOverlayLayer,
  type Box,
  type LandmarkPoint,
  type OverlayLayer,
  type PoseFrame,
} from '../../web/overlay-align.js';
import { detectOverlayPeople } from '../../web/overlay-align-ui.js';

interface TransformState {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

/**
 * 直接呼叫 web/comparison-renderer.js drawLayer 並擷取實際 2D 變換矩陣，
 * 避免測試內重寫一份投影公式而掩蓋真實渲染漂移。
 */
function projectThroughDrawLayer(
  u: number,
  v: number,
  sourceWidth: number,
  sourceHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  mirror: boolean,
  layer: OverlayLayer,
): { x: number; y: number } {
  let state: TransformState = { tx: 0, ty: 0, sx: 1, sy: 1 };
  const stack: TransformState[] = [];
  let drawArea = { dx: 0, dy: 0, dw: 0, dh: 0 };
  // 必須在 frame.draw 執行當下擷取矩陣；drawLayer 返回前會在 finally 執行 restore 還原狀態。
  let capturedTransform: TransformState = { tx: 0, ty: 0, sx: 1, sy: 1 };

  const fakeContext: Pick<CanvasRenderingContext2D, 'globalAlpha' | 'save' | 'restore' | 'translate' | 'scale'> = {
    globalAlpha: 1,
    save() { stack.push({ ...state }); },
    restore() { state = stack.pop() ?? { tx: 0, ty: 0, sx: 1, sy: 1 }; },
    translate(dx: number, dy: number) {
      state.tx += dx * state.sx;
      state.ty += dy * state.sy;
    },
    scale(sx: number, sy: number) {
      state.sx *= sx;
      state.sy *= sy;
    },
  };
  const frame: Frame = {
    width: sourceWidth,
    height: sourceHeight,
    time: 0,
    draw(_ctx, _sx, _sy, _sw, _sh, dx, dy, dw, dh) {
      capturedTransform = { ...state };
      drawArea = { dx, dy, dw, dh };
    },
  };

  // 測試替身僅實作 drawLayer 實際使用的 5 個 Canvas2D 成員；CanvasRenderingContext2D 介面含數百成員無法完整手寫，此處集中轉型一次。
  drawLayer(
    fakeContext as CanvasRenderingContext2D,
    { frame, track: null },
    canvasWidth,
    canvasHeight,
    mirror,
    layer,
  );
  const localX = drawArea.dx + u * drawArea.dw;
  const localY = drawArea.dy + v * drawArea.dh;
  return {
    x: (capturedTransform.tx + localX * capturedTransform.sx) / canvasWidth,
    y: (capturedTransform.ty + localY * capturedTransform.sy) / canvasHeight,
  };
}

function makePoseSequence(opts: { frames?: number; scale?: number; dx?: number; dy?: number } = {}): PoseFrame[] {
  const frames = opts.frames ?? 6;
  const scale = opts.scale ?? 1;
  const dx = opts.dx ?? 0;
  const dy = opts.dy ?? 0;
  const basePoint = (x: number, y: number): LandmarkPoint => ({
    x: 0.5 + dx + (x - 0.5) * scale,
    y: 0.52 + dy + (y - 0.52) * scale,
    visibility: 0.99,
  });
  const result: PoseFrame[] = [];
  for (let i = 0; i < frames; i++) {
    const landmarks: LandmarkPoint[] = Array.from({ length: 33 }, () => ({ x: 0.5 + dx, y: 0.52 + dy, visibility: 0.5 }));
    landmarks[11] = basePoint(0.42, 0.25);
    landmarks[12] = basePoint(0.58, 0.25);
    landmarks[23] = basePoint(0.45, 0.52);
    landmarks[24] = basePoint(0.55, 0.52);
    landmarks[27] = basePoint(0.46, 0.85);
    landmarks[28] = basePoint(0.54, 0.85);
    result.push({ timeMs: i * 100, landmarks });
  }
  return result;
}

describe('web/overlay-align.js 純函式閉式對齊與信度守門', () => {
  test('containScaleRatios 與 web/timeline.js 保持一致並拒絕無效長寬比', () => {
    expect(containScaleRatios(16 / 9, 16 / 9)).toEqual({ rwRatio: 1, rhRatio: 1 });
    const portrait = containScaleRatios(9 / 16, 16 / 9);
    expect(portrait.rhRatio).toBe(1);
    expect(Math.abs(portrait.rwRatio - ((9 / 16) / (16 / 9)))).toBeLessThan(1e-6);
    expect(() => containScaleRatios(0, 16 / 9)).toThrow();
    expect(() => containScaleRatios(16 / 9, -1)).toThrow();
  });

  test('骨架負控制回傳單位變換且輸出不含任何主觀評分欄位', () => {
    const ref = makePoseSequence();
    const self = makePoseSequence();
    const fit = computeAutoOverlayAlignment(ref, self);
    expect(fit.confident).toBe(true);
    expect(fit.clamped).toBe(false);
    expect(Math.abs(fit.scale - 1)).toBeLessThanOrEqual(0.001);
    expect(Math.abs(fit.x)).toBeLessThanOrEqual(0.001);
    expect(Math.abs(fit.y)).toBeLessThanOrEqual(0.001);
    expect(JSON.stringify(fit)).not.toMatch(/"(?:score|grade|rating)"/);
  });

  test('人物框與骨架經真實 drawLayer 投影後，等高比例與重心誤差遠低於 1%', () => {
    const refBox: Box = { x: 0.35, y: 0.14, width: 0.24, height: 0.72 };
    const selfBox: Box = { x: 0.56, y: 0.22, width: 0.16, height: 0.48 };
    const refLayer: OverlayLayer = { scale: 1.15, x: -0.08, y: 0.04 };
    const aligned = alignDetectedOverlay([refBox], [selfBox], {
      refAspect: 16 / 9,
      selfAspect: 9 / 16,
      canvasAspect: 16 / 9,
      referenceMirror: false,
      selfMirror: true,
      referenceLayer: refLayer,
    });
    expect(aligned.confident).toBe(true);
    expect(aligned.clamped).toBe(false);
    expect(JSON.stringify(aligned)).not.toMatch(/"(?:score|grade|rating)"/);

    const refTop = projectThroughDrawLayer(refBox.x + refBox.width / 2, refBox.y, 1280, 720, 960, 540, false, refLayer);
    const refBot = projectThroughDrawLayer(refBox.x + refBox.width / 2, refBox.y + refBox.height, 1280, 720, 960, 540, false, refLayer);
    const selfTop = projectThroughDrawLayer(selfBox.x + selfBox.width / 2, selfBox.y, 720, 1280, 960, 540, true, aligned);
    const selfBot = projectThroughDrawLayer(selfBox.x + selfBox.width / 2, selfBox.y + selfBox.height, 720, 1280, 960, 540, true, aligned);

    const refHeight = Math.abs(refBot.y - refTop.y);
    const selfHeight = Math.abs(selfBot.y - selfTop.y);
    expect(Math.abs(selfHeight - refHeight) / refHeight).toBeLessThanOrEqual(0.005);

    const refCenter = { x: (refTop.x + refBot.x) / 2, y: (refTop.y + refBot.y) / 2 };
    const selfCenter = { x: (selfTop.x + selfBot.x) / 2, y: (selfTop.y + selfBot.y) / 2 };
    expect(Math.hypot(selfCenter.x - refCenter.x, selfCenter.y - refCenter.y)).toBeLessThanOrEqual(0.005);

    // 同步驗證 MVE-3 骨架入口對非預設尺寸、偏移與鏡像同樣精準對齊。
    const refPose = makePoseSequence({ dx: -0.1, dy: 0.03 });
    const selfPose = makePoseSequence({ scale: 0.72, dx: 0.12, dy: -0.06 });
    const poseFit = computeAutoOverlayAlignment(refPose, selfPose, {
      refAspect: 16 / 9,
      selfAspect: 9 / 16,
      canvasAspect: 16 / 9,
      selfMirror: true,
    });
    expect(poseFit.confident).toBe(true);
    const pRef = projectThroughDrawLayer(0.4, 0.55, 1280, 720, 960, 540, false, { scale: 1, x: 0, y: 0 });
    const pSelf = projectThroughDrawLayer(0.62, 0.46, 720, 1280, 960, 540, true, poseFit);
    expect(Math.hypot(pSelf.x - pRef.x, pSelf.y - pRef.y)).toBeLessThanOrEqual(0.005);
  });

  test('多人守門：忽略明顯較小的背景旁人，體型相近與低信度則誠實拒絕', () => {
    const dancer: Box = { x: 0.3, y: 0.12, width: 0.25, height: 0.76 };
    const bystander: Box = { x: 0.78, y: 0.42, width: 0.1, height: 0.32 };
    const dominant = selectPrimaryPersonBox([bystander, dancer]);
    expect(dominant.confident).toBe(true);
    expect(dominant.reason).toBe('dominant');
    expect(dominant.box).toEqual(dancer);

    const peer: Box = { x: 0.62, y: 0.16, width: 0.22, height: 0.68 };
    const ambiguous = selectPrimaryPersonBox([dancer, peer]);
    expect(ambiguous.confident).toBe(false);
    expect(ambiguous.reason).toBe('multiple-people');

    // 三人情境：第二大框雖明顯較小，但第三個窄高候選框與主舞者身高接近，仍須誠實拒絕。
    const tallThird: Box = { x: 0.72, y: 0.14, width: 0.15, height: 0.75 };
    const mediumSecond: Box = { x: 0.5, y: 0.45, width: 0.4, height: 0.4 };
    const wideLead: Box = { x: 0.05, y: 0.1, width: 0.4, height: 0.8 };
    expect(selectPrimaryPersonBox([wideLead, mediumSecond, tallThird])).toEqual({
      box: null,
      confident: false,
      reason: 'multiple-people',
      count: 3,
    });
    const smallThird: Box = { x: 0.8, y: 0.5, width: 0.1, height: 0.3 };
    expect(selectPrimaryPersonBox([wideLead, mediumSecond, smallThird])).toEqual({
      box: wideLead,
      confident: true,
      reason: 'dominant',
      count: 3,
    });

    expect(selectPrimaryPersonBox([]).reason).toBe('no-person');
    expect(selectPrimaryPersonBox([{ x: 0.4, y: 0.4, width: 0.04, height: 0.05 }]).reason).toBe('too-small');
    expect(selectPrimaryPersonBox([{ x: Number.NaN, y: 0.1, width: 0.2, height: 0.6 }]).reason).toBe('invalid');

    const refused = alignDetectedOverlay([dancer], [dancer, peer]);
    expect(refused.confident).toBe(false);
    expect(refused.failedSide).toBe('self');
    expect(refused.reason).toBe('multiple-people');
    expect(formatAutoAlignFailure(refused.reason, refused.failedSide)).toContain('保留原本手動設定');
  });

  test('滑桿步長轉換與夾限保護：避免 -0% 且標記 clamped', () => {
    expect(overlayAlignmentToSliderValues({ scale: 1.3889, x: -0.1667, y: 0.0756 })).toEqual({
      scale: 139,
      x: -16.5,
      y: 7.5,
      clamped: false,
    });
    const zeroNeg = overlayAlignmentToSliderValues({ scale: 1, x: -0.0001, y: 0 });
    expect(Object.is(zeroNeg.x, -0)).toBe(false);
    expect(zeroNeg.x).toBe(0);

    const capped = solveOverlayLayer(
      { span: 0.9, anchorX: 0.95, anchorY: 0.95 },
      { span: 0.1, anchorX: 0.05, anchorY: 0.05 },
    );
    expect(capped.clamped).toBe(true);
    expect(capped.scale).toBe(4);
    expect(overlayAlignmentToSliderValues({ scale: 5.2, x: -2.4, y: 2.3 })).toEqual({
      scale: 400,
      x: -200,
      y: 200,
      clamped: true,
    });
  });

  test('空序列、不足影格與無效比例安全處理', () => {
    expect(computeAutoOverlayAlignment([], []).confident).toBe(false);
    expect(computeAutoOverlayAlignment(makePoseSequence({ frames: 2 }), makePoseSequence({ frames: 5 })).confident).toBe(false);
    expect(computeBoxOverlayAlignment([null], [{ x: 0.3, y: 0.2, width: 0.2, height: 0.6 }]).failedSide).toBe('reference');
    expect(() => computeBoxOverlayAlignment([], [], { anchorYRatio: 1.5 })).toThrow();
  });
});

interface FakeBitmap {
  closed: boolean;
  close: () => void;
}

class FakeWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  messages: Array<{ bitmap: FakeBitmap; compatibility?: boolean }> = [];
  constructor(private readonly responder: (msg: { bitmap: FakeBitmap; compatibility?: boolean }, index: number, worker: FakeWorker) => void) {}
  postMessage(message: { bitmap: FakeBitmap; compatibility?: boolean }) {
    this.messages.push(message);
    queueMicrotask(() => this.responder(message, this.messages.length - 1, this));
  }
  terminate() { this.terminated = true; }
}

function makeFakeVideo(readyState = 2): HTMLVideoElement {
  // 偵測轉接只讀取 readyState 與 videoWidth/videoHeight，以最小替身驗證避免依賴真實 DOM。
  return { readyState, videoWidth: 640, videoHeight: 360 } as HTMLVideoElement;
}

function makeFakeBitmap(): { mock: FakeBitmap; value: ImageBitmap } {
  const mock: FakeBitmap = { closed: false, close() { this.closed = true; } };
  // Bun 測試環境無原生 ImageBitmap 建構子，以最小 close 追蹤替身取代。
  return { mock, value: mock as unknown as ImageBitmap };
}

function makeWorkerAdapter(worker: FakeWorker): Worker {
  // 替身只覆蓋 detectOverlayPeople 使用的 postMessage/terminate/onmessage/onerror。
  return worker as unknown as Worker;
}

describe('web/overlay-align-ui.js Worker 生命週期與取消保護', () => {
  test('單次點擊共用同一個 Worker 並支援一次冷 Worker 相容回退，結束立即 terminate', async () => {
    const workers: FakeWorker[] = [];
    const bitmaps: FakeBitmap[] = [];
    const controller = new AbortController();

    const result = await detectOverlayPeople(
      {
        reference: { video: makeFakeVideo(), area: { x: 0, y: 0, width: 640, height: 360 } },
        self: { video: makeFakeVideo(), area: { x: 0, y: 0, width: 640, height: 360 } },
      },
      controller.signal,
      {
        captureBitmap: async () => {
          const bmp = makeFakeBitmap();
          bitmaps.push(bmp.mock);
          return bmp.value;
        },
        createWorker: () => {
          const id = workers.length;
          const worker = new FakeWorker((msg, _idx, selfWorker) => {
            if (id === 0) {
              selfWorker.onmessage?.(new MessageEvent('message', { data: { retryCompatibility: true, bitmap: msg.bitmap } }));
              return;
            }
            selfWorker.onmessage?.(new MessageEvent('message', { data: { boxes: [{ x: 0.25, y: 0.1, width: 0.2, height: 0.7 }] } }));
          });
          workers.push(worker);
          return makeWorkerAdapter(worker);
        },
      },
    );

    expect(workers.length).toBe(2);
    expect(workers[0].terminated).toBe(true);
    expect(workers[1].terminated).toBe(true);
    expect(workers[1].messages.length).toBe(2);
    expect(workers[1].messages.every(m => m.compatibility === true)).toBe(true);
    expect(result.reference.length).toBe(1);
    expect(result.self.length).toBe(1);
    expect(bitmaps.length).toBe(2);
  });

  test('推論途中取消會終止 Worker 並拒絕為 AbortError', async () => {
    const workers: FakeWorker[] = [];
    const bitmaps: FakeBitmap[] = [];
    const controller = new AbortController();

    const pending = detectOverlayPeople(
      {
        reference: { video: makeFakeVideo(), area: { x: 0, y: 0, width: 640, height: 360 } },
        self: { video: makeFakeVideo(), area: { x: 0, y: 0, width: 640, height: 360 } },
      },
      controller.signal,
      {
        captureBitmap: async () => {
          const bmp = makeFakeBitmap();
          bitmaps.push(bmp.mock);
          return bmp.value;
        },
        createWorker: () => {
          const worker = new FakeWorker(() => {
            controller.abort(new DOMException('操作已停止', 'AbortError'));
          });
          workers.push(worker);
          return makeWorkerAdapter(worker);
        },
      },
    );

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0].terminated).toBe(true);
    expect(bitmaps.length).toBe(1);
  });

  test('擷取影格期間被取消會立刻關閉 bitmap 且不建立 Worker', async () => {
    const workers: FakeWorker[] = [];
    const bitmaps: FakeBitmap[] = [];
    const controller = new AbortController();

    const pending = detectOverlayPeople(
      {
        reference: { video: makeFakeVideo(), area: { x: 0, y: 0, width: 640, height: 360 } },
        self: { video: makeFakeVideo(), area: { x: 0, y: 0, width: 640, height: 360 } },
      },
      controller.signal,
      {
        captureBitmap: async () => {
          const bmp = makeFakeBitmap();
          bitmaps.push(bmp.mock);
          controller.abort(new DOMException('操作已停止', 'AbortError'));
          return bmp.value;
        },
        createWorker: () => {
          const worker = new FakeWorker(() => {});
          workers.push(worker);
          return makeWorkerAdapter(worker);
        },
      },
    );

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers.length).toBe(0);
    expect(bitmaps.length).toBe(1);
    expect(bitmaps[0].closed).toBe(true);
  });
});

function extractMainClickHandler(mainSource: string, id: string): string {
  const marker = `$('${id}').addEventListener('click', () => operation(async signal => {`;
  const start = mainSource.indexOf(marker);
  if (start === -1) throw new Error(`找不到 #${id} click handler`);
  const end = mainSource.indexOf('\n}));', start);
  if (end === -1) throw new Error(`找不到 #${id} click handler 結尾`);
  return mainSource.slice(start + `$('${id}').addEventListener('click', () => operation(`.length, end + 2);
}

describe('web/main.js 疊影自動對齊 handler 回歸保護', () => {
  const mainSource = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8');

  test('currentTime 已符合目標但 seeking 仍為 true 時，必須先等 seeked 完成才擷取畫面', async () => {
    const handlerSource = extractMainClickHandler(mainSource, 'overlay-auto-align');
    const elements: Record<string, { value: string; textContent: string }> = {
      scrub: { value: '1', textContent: '' },
      'overlay-auto-align-status': { value: '', textContent: '' },
      'overlay-self-scale': { value: '100', textContent: '' },
      'overlay-self-scale-value': { value: '', textContent: '100%' },
      'overlay-self-x': { value: '0', textContent: '' },
      'overlay-self-x-value': { value: '', textContent: '0%' },
      'overlay-self-y': { value: '0', textContent: '' },
      'overlay-self-y-value': { value: '', textContent: '0%' },
    };
    const makeVideo = () => ({
      currentTime: 1,
      seeking: true,
      readyState: 2,
      videoWidth: 640,
      videoHeight: 360,
      pause() {},
    });
    const reference = makeVideo();
    const self = makeVideo();
    const pendingResolvers: Array<() => void> = [];
    let detectCalls = 0;
    let alignCalls = 0;

    const run = new Function(
      'deps',
      `const { $, urls, recipe, comparison, overlayPresentation, following, isDefaultLoupe, loupeState, reference, self, mediaAction, abortIfNeeded, positions, align, status, frameCrop, overlay, detectOverlayPeople, alignDetectedOverlay, formatAutoAlignFailure, overlayAlignmentToSliderValues, drawOverlay, updateIntersection } = deps;
       return (${handlerSource});`,
    )({
      $: (id: string) => elements[id],
      urls: new Map([['reference', 'blob:ref'], ['self', 'blob:self']]),
      recipe: () => ({ referenceMirror: false, selfMirror: false }),
      comparison: () => ({ durationMs: 4000 }),
      overlayPresentation: () => ({ reference: { scale: 1, x: 0, y: 0 } }),
      following: { assertCoverage() {}, track: () => null },
      isDefaultLoupe: () => true,
      loupeState: { preset: 'full', zoom: 1, panX: 0, panY: 0 },
      reference,
      self,
      mediaAction: (video: typeof reference, eventName: string) => {
        expect(eventName).toBe('seeked');
        return new Promise<void>(resolve => {
          pendingResolvers.push(() => { video.seeking = false; resolve(); });
        });
      },
      abortIfNeeded: () => {},
      positions: () => ({ referenceMs: 1000, selfMs: 1000 }),
      align: async () => { alignCalls += 1; },
      status: () => {},
      frameCrop: (width: number, height: number) => ({ x: 0, y: 0, width, height }),
      overlay: { width: 640, height: 360, hidden: false },
      detectOverlayPeople: async () => {
        detectCalls += 1;
        return {
          reference: [{ x: 0.3, y: 0.1, width: 0.25, height: 0.8 }],
          self: [{ x: 0.3, y: 0.1, width: 0.25, height: 0.8 }],
        };
      },
      alignDetectedOverlay,
      formatAutoAlignFailure,
      overlayAlignmentToSliderValues,
      drawOverlay: () => {},
      updateIntersection: () => {},
    }) as (signal: AbortSignal) => Promise<void>;

    const promise = run(new AbortController().signal);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(pendingResolvers.length).toBe(2);
    expect(detectCalls).toBe(0);
    expect(alignCalls).toBe(0);

    for (const resolve of pendingResolvers) resolve();
    await promise;
    expect(detectCalls).toBe(1);
    expect(alignCalls).toBe(0);
  });

  test('局部放大鏡啟用時誠實拒絕自動等高對齊，避免 frameCrop 與 loupeCrop 投影不一致', async () => {
    const handlerSource = extractMainClickHandler(mainSource, 'overlay-auto-align');
    const elements: Record<string, { value: string; textContent: string }> = {
      'overlay-auto-align-status': { value: '', textContent: '' },
      'overlay-self-scale': { value: '125', textContent: '' },
    };
    let detectCalls = 0;
    const statuses: string[] = [];
    const run = new Function(
      'deps',
      `const { $, urls, recipe, comparison, overlayPresentation, following, isDefaultLoupe, loupeState, status, detectOverlayPeople } = deps;
       return (${handlerSource});`,
    )({
      $: (id: string) => elements[id],
      urls: new Map([['reference', 'blob:ref'], ['self', 'blob:self']]),
      recipe: () => ({ referenceMirror: false, selfMirror: false }),
      comparison: () => ({ durationMs: 4000 }),
      overlayPresentation: () => ({ reference: { scale: 1, x: 0, y: 0 } }),
      following: { assertCoverage() {}, track: () => null },
      isDefaultLoupe: () => false,
      loupeState: { preset: 'footwork', zoom: 2, panX: 0, panY: 0 },
      status: (msg: string) => statuses.push(msg),
      detectOverlayPeople: async () => { detectCalls += 1; return { reference: [], self: [] }; },
    }) as (signal: AbortSignal) => Promise<void>;

    await run(new AbortController().signal);
    expect(detectCalls).toBe(0);
    expect(elements['overlay-self-scale'].value).toBe('125');
    expect(elements['overlay-auto-align-status'].textContent).toContain('全身 1×');
    expect(statuses[0]).toContain('全身 1×');
  });

  test('音軌自動對齊成功更新 offset 與重設 scrub 時，會清除先前疊影對齊摘要', async () => {
    const handlerSource = extractMainClickHandler(mainSource, 'auto-sync');
    const elements: Record<string, { value: string; textContent: string }> = {
      offset: { value: '0.000', textContent: '' },
      scrub: { value: '2.5', textContent: '' },
      'auto-sync-status': { value: '', textContent: '' },
      'overlay-auto-align-status': { value: '', textContent: '已依目前畫面自動等高對齊：舊摘要' },
    };
    const run = new Function(
      'deps',
      `const { $, currentReferenceFile, takeBlob, activeTakeId, recipe, clearAutoSyncUndo, status, autoSyncAudio, self, diagnostics, refusalMessage, comparison, align, saveCurrentRecipe, updateIntersection, updateSourceTimelines, waveformTimeline } = deps;
       let lastAutoSyncUndo = null;
       return (${handlerSource});`,
    )({
      $: (id: string) => elements[id],
      currentReferenceFile: {},
      takeBlob: {},
      activeTakeId: 'take-1',
      recipe: (patch?: Record<string, unknown>) => ({ offsetMs: 0, ...patch }),
      clearAutoSyncUndo: () => {},
      status: () => {},
      autoSyncAudio: async () => ({
        confident: true,
        offsetMs: 420,
        correlation: 0.91,
        psr: 8,
        peakRatio: 2.1,
        overlapMs: 5000,
        rate: 1,
        diagnostics: { ownerElapsedMs: 120 },
      }),
      self: { currentTime: 0 },
      diagnostics: {},
      refusalMessage: () => 'refused',
      comparison: () => ({ durationMs: 5000 }),
      align: async () => {},
      saveCurrentRecipe: async () => {},
      updateIntersection: () => {},
      updateSourceTimelines: () => {},
      // 補齊 #349 波形控制器最小 stub，維持原有疊影摘要清除斷言不變。
      waveformTimeline: { setWaveform: () => {}, clearWaveform: () => {} },
    }) as (signal: AbortSignal) => Promise<void>;

    await run(new AbortController().signal);
    expect(elements.offset.value).toBe('0.420');
    expect(elements.scrub.value).toBe('0');
    expect(elements['overlay-auto-align-status'].textContent).toBe('');
  });
});
