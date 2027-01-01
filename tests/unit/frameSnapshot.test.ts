/* 檔案用途：驗證逐格微調邊界、快捷鍵避讓、PNG 對照圖合成與下載清理流程。所在層：純邏輯單元測試。主要關聯：web/frame-snapshot.js、web/comparison-renderer.js。 */
import { expect, test } from 'bun:test'
import type { Frame, Sources } from '../../web/comparison-renderer.js'
import {
  DEFAULT_FRAME_RATE,
  SNAPSHOT_HEIGHT,
  SNAPSHOT_WIDTH,
  exportSnapshotPng,
  formatSnapshotLabel,
  formatTimecode,
  frameIndexFromSeconds,
  frameStepSeconds,
  hasAdjustedSideOffset,
  renderSnapshotCanvas,
  resolveFrameShortcut,
  snapshotFilename,
  stepFrameMs,
  stepFrameTime,
  triggerPngDownload,
} from '../../web/frame-snapshot.js'
import { loupeLabel, presetLoupe } from '../../web/zoom-loupe.js'

const sampleRecipe = {
  startMs: 12000,
  endMs: 15000,
  rate: 1,
  offsetMs: 4000,
  selfDurationMs: 10000,
  referenceMirror: true,
  selfMirror: false,
}

const sampleOverlay = {
  layout: 'overlay' as const,
  opacity: 0.4,
  reference: { scale: 1.25, x: 0.1, y: -0.05 },
  self: { scale: 0.9, x: -0.05, y: 0.02 },
}

type MockCanvas = NonNullable<Parameters<typeof renderSnapshotCanvas>[0]['createCanvas']> extends (w: number, h: number) => infer C ? C : never
type MockCanvasContext = NonNullable<ReturnType<MockCanvas['getContext']>>
type MockAnchor = NonNullable<NonNullable<Parameters<typeof triggerPngDownload>[2]>['createAnchor']> extends () => infer A ? A : never

interface MockCanvasState {
  width: number
  height: number
  calls: unknown[][]
  canvas: MockCanvas | null
}

function createMockCanvasFactory(options: { toBlobResult?: Blob | null; throwOnToBlob?: Error; withRoundRect?: boolean } = {}) {
  const created: MockCanvasState[] = []
  const factory = (width: number, height: number): MockCanvas => {
    const calls: unknown[][] = []
    const stack: number[] = []
    const context: MockCanvasContext = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      font: '',
      textBaseline: 'alphabetic',
      textAlign: 'start',
      save() { stack.push(Number(this.globalAlpha)); calls.push(['save']) },
      restore() { this.globalAlpha = stack.pop() ?? 1; calls.push(['restore']) },
      translate(x: number, y: number) { calls.push(['translate', x, y]) },
      scale(x: number, y: number) { calls.push(['scale', x, y]) },
      fillRect(x: number, y: number, w: number, h: number) { calls.push(['fillRect', x, y, w, h]) },
      fillText(text: string, x: number, y: number, maxWidth?: number) { calls.push(maxWidth === undefined ? ['fillText', text, x, y] : ['fillText', text, x, y, maxWidth]) },
      drawImage(...args: unknown[]) { calls.push(['drawImage', ...args]) },
      beginPath() { calls.push(['beginPath']) },
      rect(x: number, y: number, w: number, h: number) { calls.push(['clipRect', x, y, w, h]) },
      clip() { calls.push(['clip']) },
      stroke() { calls.push(['stroke']) },
      fill() { calls.push(['fill']) },
      measureText(text: string) { return { width: text.length * 9 } },
    }
    if (options.withRoundRect !== false) {
      context.roundRect = (x: number, y: number, w: number, h: number, radii?: number | DOMPointInit | Iterable<number | DOMPointInit>) => { calls.push(['roundRect', x, y, w, h, radii]) }
    }
    const entry: MockCanvasState = {
      width,
      height,
      calls,
      canvas: null,
    }
    const canvas: MockCanvas = {
      get width() { return entry.width },
      set width(value: number) { entry.width = value },
      get height() { return entry.height },
      set height(value: number) { entry.height = value },
      getContext(kind: '2d') {
        if (kind !== '2d') return null
        return context
      },
      toBlob(callback: BlobCallback, mime?: string) {
        calls.push(['toBlob', mime])
        if (options.throwOnToBlob) throw options.throwOnToBlob
        callback(options.toBlobResult === undefined ? new Blob(['synthetic-png'], { type: mime || 'image/png' }) : options.toBlobResult)
      },
    }
    entry.canvas = canvas
    created.push(entry)
    return canvas
  }
  return { factory, created }
}

function makeSources(drawn: unknown[][] = [], withFollow = false): Sources {
  const track = withFollow
    ? {
        start: 12,
        end: 14,
        held: 0,
        samples: [
          { time: 12, x: 0.1, y: 0.1, width: 0.4, height: 0.8 },
          { time: 14, x: 0.3, y: 0.1, width: 0.4, height: 0.8 },
        ],
      }
    : null
  const makeFrame = (tag: string, time: number): Frame => ({
    width: 320,
    height: 240,
    time,
    draw(ctx, sx, sy, sw, sh, dx, dy, dw, dh) {
      drawn.push([tag, ctx.globalAlpha, sx, sy, sw, sh, dx, dy, dw, dh])
    },
  })
  return {
    reference: { frame: makeFrame('reference', 13), track },
    self: { frame: makeFrame('self', 5), track: null },
  }
}

test('逐格微調依預設 30fps 精確計算，連按三次無漂移且夾在合法邊界內', () => {
  expect(DEFAULT_FRAME_RATE).toBe(30)
  expect(frameStepSeconds()).toBeCloseTo(1 / 30, 12)
  expect(() => frameStepSeconds(0)).toThrow(RangeError)
  expect(() => frameStepSeconds(-30)).toThrow(RangeError)
  expect(() => frameStepSeconds(Number.NaN)).toThrow(RangeError)

  let t = 1
  for (let i = 0; i < 3; i++) t = stepFrameTime(t, 1, 3)
  expect(t).toBe(1.1)
  expect(frameIndexFromSeconds(t)).toBe(33)

  let ms = 1000
  for (let i = 0; i < 3; i++) ms = stepFrameMs(ms, 1, 3000)
  expect(ms).toBe(1100)
  for (let i = 0; i < 3; i++) ms = stepFrameMs(ms, -1, 3000)
  expect(ms).toBe(1000)

  expect(stepFrameTime(0, -1, 3)).toBe(0)
  expect(stepFrameTime(0.01, -1, 3)).toBe(0)
  expect(stepFrameTime(2.99, 1, 3)).toBe(3)
  expect(stepFrameTime(3, 1, 3)).toBe(3)
  expect(stepFrameTime(Number.NaN, 1, 3)).toBeCloseTo(1 / 30, 6)
  expect(stepFrameTime(1, 1, 0)).toBe(0)
  expect(stepFrameTime(1, 1, -2)).toBe(0)
  expect(stepFrameMs(10, -1, 3000)).toBe(0)
  expect(stepFrameMs(2990, 1, 3000)).toBe(3000)
  expect(stepFrameTime(1, 1, 3, 60)).toBeCloseTo(1 + 1 / 60, 6)
})

test('時間標籤與檔名格式正確且不含原始私人檔名', () => {
  expect(formatTimecode(0)).toBe('00:00.000')
  expect(formatTimecode(-50)).toBe('00:00.000')
  expect(formatTimecode(65123)).toBe('01:05.123')
  expect(formatSnapshotLabel({ mode: 'side-by-side', elapsedMs: 1033, referenceMs: 13033, selfMs: 5033, rate: 1 }))
    .toBe('並排 · 共同 00:01.033 · 示範 00:13.033 · 我 00:05.033')
  expect(formatSnapshotLabel({ mode: 'side-by-side', elapsedMs: 1033, referenceMs: 13033, selfMs: 5033, rate: 0.75, adjusted: true }))
    .toBe('可調並排 · 共同 00:01.033 · 示範 00:13.033 · 我 00:05.033 · 0.75×')
  expect(formatSnapshotLabel({ mode: 'overlay', elapsedMs: 2500, referenceMs: 14500, selfMs: 6500, opacity: 0.4 }))
    .toBe('疊影 40% · 共同 00:02.500 · 示範 00:14.500 · 我 00:06.500')
  expect(snapshotFilename({ mode: 'side-by-side', elapsedMs: 1033 })).toBe('dance-stamp-side-0001033ms.png')
  expect(snapshotFilename({ mode: 'side-by-side', elapsedMs: 1033, adjusted: true })).toBe('dance-stamp-side-adjusted-0001033ms.png')
  expect(snapshotFilename({ mode: 'overlay', elapsedMs: 1033 })).toBe('dance-stamp-overlay-0001033ms.png')
  expect(hasAdjustedSideOffset([1, 0, 0, 1, 0, 0])).toBe(false)
  expect(hasAdjustedSideOffset([1.2, 0, 0, 1, 0, 0])).toBe(true)
  expect(hasAdjustedSideOffset([1, 0, 0, 1, 0, -0.05])).toBe(true)
})

test('鍵盤快捷鍵僅在安全情境觸發，並避讓表單、對話框與非時間軸滑桿', () => {
  const base = { dialogOpen: false, comparisonEnabled: true, referenceEnabled: true, selfEnabled: true }
  expect(resolveFrameShortcut({ key: ',' }, base)).toEqual({ scope: 'comparison', direction: -1 })
  expect(resolveFrameShortcut({ key: '.' }, base)).toEqual({ scope: 'comparison', direction: 1 })
  expect(resolveFrameShortcut({ key: 'ArrowLeft', shiftKey: true }, base)).toEqual({ scope: 'comparison', direction: -1 })
  expect(resolveFrameShortcut({ key: 'ArrowRight', shiftKey: true }, base)).toEqual({ scope: 'comparison', direction: 1 })

  // 未加 Shift 的方向鍵與空白鍵必須留給原生控制。
  expect(resolveFrameShortcut({ key: 'ArrowLeft' }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: 'ArrowRight' }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: ' ' }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: ',', ctrlKey: true }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: '.', metaKey: true }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: '.', altKey: true }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: '.', isComposing: true }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: '.', defaultPrevented: true }, base)).toBeNull()
  expect(resolveFrameShortcut({ key: '.', shiftKey: true }, base)).toBeNull()

  // 對話框開啟時不可干擾人物選框 Shift+方向鍵。
  expect(resolveFrameShortcut({ key: 'ArrowLeft', shiftKey: true }, { ...base, dialogOpen: true })).toBeNull()
  expect(resolveFrameShortcut({ key: ',' }, { ...base, targetTag: 'TEXTAREA' })).toBeNull()
  expect(resolveFrameShortcut({ key: '.' }, { ...base, targetTag: 'SELECT' })).toBeNull()
  expect(resolveFrameShortcut({ key: '.' }, { ...base, targetTag: 'INPUT', targetType: 'text' })).toBeNull()
  expect(resolveFrameShortcut({ key: '.' }, { ...base, targetTag: 'INPUT', targetType: 'number' })).toBeNull()
  expect(resolveFrameShortcut({ key: '.' }, { ...base, targetEditable: true })).toBeNull()

  // 焦點在個別來源定位尺時只微調該側播放器；其他滑桿則不攔截。
  expect(resolveFrameShortcut({ key: ',' }, { ...base, targetTag: 'INPUT', targetType: 'range', targetId: 'reference-seek' }))
    .toEqual({ scope: 'reference', direction: -1 })
  expect(resolveFrameShortcut({ key: 'ArrowRight', shiftKey: true }, { ...base, targetTag: 'INPUT', targetType: 'range', targetId: 'self-seek' }))
    .toEqual({ scope: 'self', direction: 1 })
  expect(resolveFrameShortcut({ key: 'ArrowRight', shiftKey: true }, { ...base, targetTag: 'INPUT', targetType: 'range', targetId: 'scrub' }))
    .toEqual({ scope: 'comparison', direction: 1 })
  expect(resolveFrameShortcut({ key: 'ArrowRight', shiftKey: true }, { ...base, targetTag: 'INPUT', targetType: 'range', targetId: 'overlay-reference-x' }))
    .toBeNull()
})

test('PNG 合成複用既有 renderer，支援並排、可調並排、疊影、鏡像與跟隨裁切', () => {
  // 缺影格時直接拒絕，不能產出空白定格圖。
  expect(() => renderSnapshotCanvas({
    sources: { reference: { frame: null, track: null }, self: { frame: null, track: null } },
    value: sampleRecipe,
    mode: 'side-by-side',
    elapsedMs: 1000,
    referenceMs: 13000,
    selfMs: 5000,
    createCanvas: createMockCanvasFactory().factory,
  })).toThrow('影片影格尚未就緒')

  // 預設並排只建立單一 1280×720 畫布，並繪製不鏡像的時間點標籤。
  const sideDrawn: unknown[][] = []
  const sideFactory = createMockCanvasFactory()
  const side = renderSnapshotCanvas({
    sources: makeSources(sideDrawn, true),
    value: sampleRecipe,
    mode: 'side-by-side',
    adjustedSideValues: [1, 0, 0, 1, 0, 0],
    elapsedMs: 1000,
    referenceMs: 13000,
    selfMs: 5000,
    createCanvas: sideFactory.factory,
  })
  expect(sideFactory.created.length).toBe(1)
  expect(side.width).toBe(SNAPSHOT_WIDTH)
  expect(side.height).toBe(SNAPSHOT_HEIGHT)
  expect(side.adjusted).toBe(false)
  expect(side.filename).toBe('dance-stamp-side-0001000ms.png')
  // 老師啟用跟隨裁切時來源裁切寬高應縮小，不維持完整 320×240。
  expect(sideDrawn[0]?.slice(2, 6)).toEqual([64, 24, 128, 192])
  expect(sideDrawn[1]?.slice(2, 6)).toEqual([0, 0, 320, 240])
  expect(sideFactory.created[0]?.calls.some(row => row[0] === 'fillText' && String(row[1]).includes('並排 · 共同 00:01.000'))).toBe(true)

  // 可調並排建立暫存底圖並即時歸零釋放，輸出標示為可調並排。
  const adjustedDrawn: unknown[][] = []
  const adjustedFactory = createMockCanvasFactory()
  const adjusted = renderSnapshotCanvas({
    sources: makeSources(adjustedDrawn),
    value: sampleRecipe,
    mode: 'side-by-side',
    adjustedSideValues: [1.5, 0.1, -0.05, 1, 0, 0],
    elapsedMs: 1000,
    referenceMs: 13000,
    selfMs: 5000,
    createCanvas: adjustedFactory.factory,
  })
  expect(adjustedFactory.created.length).toBe(2)
  expect(adjustedFactory.created[1]?.width).toBe(0)
  expect(adjustedFactory.created[1]?.height).toBe(0)
  expect(adjusted.adjusted).toBe(true)
  expect(adjusted.filename).toBe('dance-stamp-side-adjusted-0001000ms.png')
  expect(adjustedFactory.created[0]?.calls.some(row => row[0] === 'clipRect' && row[1] === 0)).toBe(true)

  // 疊影模式沿用目前透明度、雙層縮放位移、鏡像與跟隨裁切，並輸出無 roundRect 回退。
  const overlayDrawn: unknown[][] = []
  const overlayFactory = createMockCanvasFactory({ withRoundRect: false })
  const overlay = renderSnapshotCanvas({
    sources: makeSources(overlayDrawn, true),
    value: sampleRecipe,
    mode: 'overlay',
    presentation: sampleOverlay,
    elapsedMs: 2000,
    referenceMs: 14000,
    selfMs: 6000,
    createCanvas: overlayFactory.factory,
  })
  expect(overlay.filename).toBe('dance-stamp-overlay-0002000ms.png')
  expect(overlayDrawn[0]?.[1]).toBe(1)
  expect(overlayDrawn[1]?.[1]).toBe(0.4)
  expect(overlayDrawn[1]?.slice(2, 6)).toEqual([64, 24, 128, 192])
  expect(overlayFactory.created[0]?.calls.some(row => row[0] === 'fillText' && String(row[1]).includes('疊影 40%'))).toBe(true)
})

test('PNG 下載延遲釋放 Blob URL、即時釋放離屏畫布且不覆寫原始資料', async () => {
  const recipeSnapshot = JSON.stringify(sampleRecipe)
  const mockFactory = createMockCanvasFactory()
  const events: string[] = []
  const scheduled: Array<() => void> = []
  const fakeAnchor: MockAnchor = {
    href: '',
    download: '',
    hidden: false,
    click() { events.push(`click:${this.download}:${this.href}`) },
    remove() { events.push('remove') },
  }
  let nowValue = 10
  const result = await exportSnapshotPng({
    sources: makeSources(),
    value: sampleRecipe,
    mode: 'overlay',
    presentation: sampleOverlay,
    elapsedMs: 1033,
    referenceMs: 13033,
    selfMs: 5033,
    createCanvas: mockFactory.factory,
    now: () => { const current = nowValue; nowValue += 18; return current },
    downloadDeps: {
      createObjectURL: () => 'blob:synthetic-snapshot',
      revokeObjectURL: url => { events.push(`revoke:${url}`) },
      createAnchor: () => fakeAnchor,
      appendAnchor: () => { events.push('append') },
      schedule: fn => { scheduled.push(fn); return 1 },
    },
  })
  expect(result.filename).toBe('dance-stamp-overlay-0001033ms.png')
  expect(result.elapsedMs).toBe(18)
  expect(result.byteLength).toBeGreaterThan(0)
  expect(mockFactory.created[0]?.width).toBe(0)
  expect(mockFactory.created[0]?.height).toBe(0)
  expect(events).toEqual(['append', 'click:dance-stamp-overlay-0001033ms.png:blob:synthetic-snapshot', 'remove'])
  expect(scheduled.length).toBe(1)
  scheduled[0]?.()
  expect(events.at(-1)).toBe('revoke:blob:synthetic-snapshot')
  expect(JSON.stringify(sampleRecipe)).toBe(recipeSnapshot)

  // toBlob 失敗或回傳 null 時仍必須歸零釋放離屏畫布且不觸發下載。
  const failFactory = createMockCanvasFactory({ toBlobResult: null })
  let clicked = false
  await expect(exportSnapshotPng({
    sources: makeSources(),
    value: sampleRecipe,
    mode: 'side-by-side',
    elapsedMs: 0,
    referenceMs: 12000,
    selfMs: 4000,
    createCanvas: failFactory.factory,
    downloadDeps: {
      createObjectURL: () => { clicked = true; return 'blob:unused' },
    },
  })).rejects.toThrow('編碼失敗')
  expect(failFactory.created[0]?.width).toBe(0)
  expect(failFactory.created[0]?.height).toBe(0)
  expect(clicked).toBe(false)

  // 獨立驗證 triggerPngDownload 即使 click() 拋錯仍會清理節點並排程釋放 URL。
  const revokeCalls: string[] = []
  let removed = false
  const throwAnchor: MockAnchor = {
    href: '',
    download: '',
    hidden: false,
    click() { throw new Error('blocked') },
    remove() { removed = true },
  }
  expect(() => triggerPngDownload(new Blob(['x'], { type: 'image/png' }), 'test.png', {
    createObjectURL: () => 'blob:err',
    revokeObjectURL: url => { revokeCalls.push(url) },
    createAnchor: () => throwAnchor,
    appendAnchor: () => {},
    schedule: fn => { fn(); return 0 },
  })).toThrow('blocked')
  expect(removed).toBe(true)
  expect(revokeCalls).toEqual(['blob:err'])

  // 原生 <video> 元素焦點與中文輸入法組字（keyCode=229）一律避讓，不攔截播放器快捷鍵。
  const baseShortcut = { dialogOpen: false, comparisonEnabled: true, referenceEnabled: true, selfEnabled: true }
  expect(resolveFrameShortcut({ key: '.' }, { ...baseShortcut, targetTag: 'VIDEO' })).toBeNull()
  expect(resolveFrameShortcut({ key: ',', keyCode: 229 }, baseShortcut)).toBeNull()
})

test('PNG 定格合成轉送非預設局部放大鏡狀態，涵蓋並排、可調並排與疊影模式', () => {
  const footwork = presetLoupe('footwork')
  const expectedLabel = loupeLabel(footwork)

  // 並排模式須裁切至下半部腳步區域，並印出局部放大鏡標籤。
  const sideDrawn: unknown[][] = []
  const sideFactory = createMockCanvasFactory()
  renderSnapshotCanvas({
    sources: makeSources(sideDrawn),
    value: sampleRecipe,
    mode: 'side-by-side',
    loupe: footwork,
    elapsedMs: 1000,
    referenceMs: 13000,
    selfMs: 5000,
    createCanvas: sideFactory.factory,
  })
  expect(sideDrawn.length).toBe(2)
  // footwork 預設 zoom=2、anchorY=0.75，240px 高來源應裁切到 y=120、高度 120。
  expect(sideDrawn[0]?.[3]).toBeCloseTo(120, 6)
  expect(sideDrawn[0]?.[5]).toBeCloseTo(120, 6)
  expect(sideDrawn[1]?.[3]).toBeCloseTo(120, 6)
  expect(sideDrawn[1]?.[5]).toBeCloseTo(120, 6)
  expect(sideFactory.created[0]?.calls.some(row => row[0] === 'fillText' && row[1] === expectedLabel)).toBe(true)

  // 可調並排模式須同步將放大鏡傳入底圖與調整側，避免兩側視角不一致。
  const adjustedDrawn: unknown[][] = []
  const adjustedFactory = createMockCanvasFactory()
  renderSnapshotCanvas({
    sources: makeSources(adjustedDrawn),
    value: sampleRecipe,
    mode: 'side-by-side',
    adjustedSideValues: [1.5, 0.1, -0.05, 1, 0, 0],
    loupe: footwork,
    elapsedMs: 1000,
    referenceMs: 13000,
    selfMs: 5000,
    createCanvas: adjustedFactory.factory,
  })
  // 底圖畫兩側 + 調整側重畫老師側，三次 draw 都應維持 120px 高度的腳步裁切。
  expect(adjustedDrawn.length).toBe(3)
  for (const row of adjustedDrawn) {
    expect(row[3]).toBeCloseTo(120, 6)
    expect(row[5]).toBeCloseTo(120, 6)
  }

  // 疊影模式亦須把放大鏡裁切轉送給兩層圖層。
  const overlayDrawn: unknown[][] = []
  const overlayFactory = createMockCanvasFactory()
  renderSnapshotCanvas({
    sources: makeSources(overlayDrawn),
    value: sampleRecipe,
    mode: 'overlay',
    presentation: sampleOverlay,
    loupe: footwork,
    elapsedMs: 1000,
    referenceMs: 13000,
    selfMs: 5000,
    createCanvas: overlayFactory.factory,
  })
  expect(overlayDrawn.length).toBe(2)
  expect(overlayDrawn[0]?.[3]).toBeCloseTo(120, 6)
  expect(overlayDrawn[0]?.[5]).toBeCloseTo(120, 6)
  expect(overlayDrawn[1]?.[3]).toBeCloseTo(120, 6)
  expect(overlayDrawn[1]?.[5]).toBeCloseTo(120, 6)
})
