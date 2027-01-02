/* 檔案用途：驗證 8 拍小抄卡時間規劃、排版幾何、標註隱私與可取消資源保全。所在層：純合成單元測試。主要關聯：contact-sheet.js、beats.js、comparison-renderer.js。 */
import { describe, expect, test } from 'bun:test'
import { beatPosition, beatTimestampMs } from '../../web/beats.js'
import {
  buildContactSheetFilename,
  captureContactSheet,
  contactSheetGeometry,
  drawContactSheetCell,
  matchMarkersForBeat,
  planContactSheetFrames,
  resolveMaxEight,
  summarizeMarkerTitles,
  trackCoversPlan,
  type ContactSheetLayout,
  type ContactSheetMode,
} from '../../web/contact-sheet.js'
import type { BeatGrid, Comparison, Marker } from '../../web/types.js'
import type { Frame } from '../../web/comparison-renderer.js'

const sampleGrid: BeatGrid = { bpm: 120, firstBeatMs: 1250, countInBeats: 8 }
const baseComparison: Comparison = {
  startMs: 1000,
  endMs: 9000,
  rate: 1,
  offsetMs: 500,
  selfDurationMs: 12000,
  referenceMirror: true,
  selfMirror: false,
}

interface DrawOp {
  op: string
  args: unknown[]
}

function createFakeCanvas(width: number, height: number) {
  const ops: DrawOp[] = []
  const alphaStack: number[] = []
  const state = {
    width,
    height,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    save() {
      alphaStack.push(this.globalAlpha)
      ops.push({ op: 'save', args: [] })
    },
    restore() {
      const prev = alphaStack.pop()
      if (prev !== undefined) this.globalAlpha = prev
      ops.push({ op: 'restore', args: [] })
    },
    translate(...args: number[]) { ops.push({ op: 'translate', args }) },
    scale(...args: number[]) { ops.push({ op: 'scale', args }) },
    beginPath() { ops.push({ op: 'beginPath', args: [] }) },
    rect(...args: number[]) { ops.push({ op: 'rect', args }) },
    clip() { ops.push({ op: 'clip', args: [] }) },
    fillRect(...args: number[]) { ops.push({ op: 'fillRect', args }) },
    strokeRect(...args: number[]) { ops.push({ op: 'strokeRect', args }) },
    fillText(...args: unknown[]) { ops.push({ op: 'fillText', args }) },
    drawImage(...args: unknown[]) { ops.push({ op: 'drawImage', args }) },
  }
  const canvasObj = {
    get width() { return state.width },
    set width(value: number) { state.width = value },
    get height() { return state.height },
    set height(value: number) { state.height = value },
    getContext() { return state },
  }
  return {
    canvasObj,
    contextObj: state,
    ops,
  }
}

function createFakeVideo(initialTime: number, paused = true) {
  let currentTime = initialTime
  let isPaused = paused
  let playCalls = 0
  let pauseCalls = 0
  return {
    video: {
      get currentTime() { return currentTime },
      set currentTime(value: number) { currentTime = value },
      get paused() { return isPaused },
      readyState: 2,
      videoWidth: 1280,
      videoHeight: 720,
      pause() { isPaused = true; pauseCalls++ },
      async play() { isPaused = false; playCalls++ },
    },
    stats() { return { currentTime, paused: isPaused, playCalls, pauseCalls } },
    setTime(value: number) { currentTime = value },
  }
}

function toCaptureVideo(fake: ReturnType<typeof createFakeVideo>['video']): HTMLVideoElement {
  // 以 Reflect.set／Proxy-free 方式建立滿足 captureContactSheet 所需欄位的最小物件。
  const base = Object.create(Object.prototype)
  Object.defineProperties(base, {
    currentTime: { get: () => fake.currentTime, set: (v: number) => { fake.currentTime = v } },
    paused: { get: () => fake.paused },
    readyState: { get: () => fake.readyState },
    videoWidth: { get: () => fake.videoWidth },
    videoHeight: { get: () => fake.videoHeight },
    pause: { value: () => fake.pause() },
    play: { value: () => fake.play() },
  })
  return base
}

function toCanvasPair(fake: ReturnType<typeof createFakeCanvas>): { canvas: HTMLCanvasElement, context: CanvasRenderingContext2D } {
  const canvas = Object.create(Object.prototype)
  Object.defineProperties(canvas, {
    width: { get: () => fake.canvasObj.width, set: (v: number) => { fake.canvasObj.width = v } },
    height: { get: () => fake.canvasObj.height, set: (v: number) => { fake.canvasObj.height = v } },
  })
  return { canvas, context: fake.contextObj }
}

describe('beatTimestampMs 與八拍規劃', () => {
  test('beatTimestampMs 與 beatPosition 精確互逆，並拒絕無效輸入', () => {
    const fractional: BeatGrid = { bpm: 137.5, firstBeatMs: 920, countInBeats: 4 }
    for (let eight = 1; eight <= 4; eight++) {
      for (let beat = 1; beat <= 8; beat++) {
        const ts = beatTimestampMs(fractional, eight, beat)
        expect(beatPosition(fractional, ts)).toEqual({ eight, beat })
      }
    }
    expect(() => beatTimestampMs(sampleGrid, 0, 1)).toThrow()
    expect(() => beatTimestampMs(sampleGrid, 1, 9)).toThrow()
    expect(() => beatTimestampMs({ bpm: 10, firstBeatMs: 0, countInBeats: 0 }, 1, 1)).toThrow()
    expect(resolveMaxEight(sampleGrid, 1250 + 8000)).toBe(2)
    expect(resolveMaxEight(sampleGrid, 1250 + 8001)).toBe(3)
    expect(resolveMaxEight(undefined, 5000)).toBe(1)
  })

  test('無 BeatGrid 時依 A–B 區間等分 8 格且不越過影片長度', () => {
    const plan = planContactSheetFrames({
      mode: 'reference',
      durationMs: 10000,
      startMs: 2000,
      endMs: 6000,
    })
    expect(plan.sourceKind).toBe('even')
    expect(plan.slots.map(slot => slot.label)).toEqual([
      '8×1 · 1', '8×1 · 2', '8×1 · 3', '8×1 · 4',
      '8×1 · 5', '8×1 · 6', '8×1 · 7', '8×1 · 8',
    ])
    expect(plan.slots.map(slot => slot.referenceMs)).toEqual([2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500])
    expect(plan.slots.every(slot => !slot.blank && slot.selfMs === null)).toBe(true)
    expect(plan.subtitle).toContain('A–B 區間等分 8 拍')
  })

  test('有 BeatGrid 時依拍點取樣，超出影片長度或共同比較區間改標空白格', () => {
    const refPlan = planContactSheetFrames({
      mode: 'reference',
      durationMs: 6500,
      startMs: 0,
      endMs: 6500,
      grid: { bpm: 120, firstBeatMs: 0, countInBeats: 8 },
      eight: 2,
    })
    // 第 2 組八拍為 4000..7500ms；6500ms 起必須標記空白，不能越界 seek。
    expect(refPlan.slots.map(slot => slot.referenceMs)).toEqual([4000, 4500, 5000, 5500, 6000, null, null, null])
    expect(refPlan.slots.slice(5).every(slot => slot.blank && slot.outOfRange && slot.reason === '超出影片長度')).toBe(true)

    const compPlan = planContactSheetFrames({
      mode: 'side-by-side',
      durationMs: 12000,
      grid: { bpm: 120, firstBeatMs: 0, countInBeats: 8 },
      eight: 1,
      comparisonValue: { ...baseComparison, startMs: 1000, endMs: 5000, rate: 0.5, offsetMs: 1000, selfDurationMs: 6000 },
    })
    // 共同區間對應老師 1000..3500ms（self 1000..6000ms @ 0.5×）；前兩拍超出，最後拍安全夾至 5999ms 避開片尾。
    expect(compPlan.slots.map(slot => slot.blank)).toEqual([true, true, false, false, false, false, false, false])
    expect(compPlan.slots[2].referenceMs).toBe(1000)
    expect(compPlan.slots[2].selfMs).toBe(1000)
    expect(compPlan.slots[7].referenceMs).toBe(3500)
    expect(compPlan.slots[7].selfMs).toBe(5999)
  })

  test('比較模式無 BeatGrid 時依共同區間與速度正確映射老師／自己毫秒', () => {
    const plan = planContactSheetFrames({
      mode: 'overlay',
      durationMs: 10000,
      comparisonValue: { ...baseComparison, startMs: 1000, endMs: 5000, rate: 0.5, offsetMs: -200, selfDurationMs: 4000 },
    })
    // lowerMs = 200, upperMs = 4200, durationMs = 4000；等分 8 格每格 elapsed +500ms。
    expect(plan.slots[0].referenceMs).toBe(1100)
    expect(plan.slots[0].selfMs).toBe(0)
    expect(plan.slots[7].referenceMs).toBe(2850)
    expect(plan.slots[7].selfMs).toBe(3500)
    expect(plan.subtitle).toContain('半透明疊影')
    expect(plan.subtitle).toContain('示範 0.5×')
    expect(plan.subtitle).toContain('老師鏡像')
  })

  test('Marker 摘要採半開區間避免重複、處理 Emoji 截斷並排除隱私／評分字樣', () => {
    const markers: Marker[] = [
      { id: '1', videoId: 'v', startMs: 1250, title: '右轉起手', note: '忽略正文', revision: 1 },
      { id: '2', videoId: 'v', startMs: 1750, title: 'Cross\n  Body', note: '', revision: 1 },
      { id: '3', videoId: 'v', startMs: 1500, endMs: 2500, title: '踩穩重心', note: '', revision: 1 },
      { id: '4', videoId: 'v', startMs: 1700, title: '踩穩重心', note: '', revision: 1 },
    ]
    expect(matchMarkersForBeat(markers, 1250, 500)).toBe('右轉起手 / 踩穩重心')
    expect(matchMarkersForBeat(markers, 1750, 500)).toBe('Cross Body / 踩穩重心')
    // 終點剛好壓在下一拍邊界 1750ms 的區間標記不應重複出現於第 2 拍。
    const boundaryMarker: Marker[] = [{ id: 'b', videoId: 'v', startMs: 1250, endMs: 1750, title: '收拍邊界', note: '', revision: 1 }]
    expect(matchMarkersForBeat(boundaryMarker, 1250, 500)).toBe('收拍邊界')
    expect(matchMarkersForBeat(boundaryMarker, 1750, 500)).toBe('')
    expect(summarizeMarkerTitles(['💃💃💃💃💃💃💃💃💃💃'], 6)).toBe('💃💃💃💃💃…')
    expect(buildContactSheetFilename('overlay', '2x4', 3)).toBe('dance-8count-2x4-overlay-e3.png')
    expect(buildContactSheetFilename('reference', '4x2', undefined)).toBe('dance-8count-4x2-reference.png')
  })

  test('僅老師示範模式反映鏡像標籤，且 trackCoversPlan 阻擋部分超出追蹤區間的跟隨裁切', () => {
    const mirroredPlan = planContactSheetFrames({
      mode: 'reference',
      durationMs: 12000,
      startMs: 1250,
      endMs: 6000,
      grid: sampleGrid,
      comparisonValue: { ...baseComparison, referenceMirror: true, selfMirror: true },
    })
    expect(mirroredPlan.subtitle).toContain('老師鏡像')
    expect(mirroredPlan.subtitle).not.toContain('自己鏡像')
    expect(mirroredPlan.subtitle).not.toContain('示範 1×')

    const coveredTrack = { start: 1.25, end: 5.0, held: 0, samples: [{ time: 1.25, x: 0.1, y: 0.1, width: 0.4, height: 0.8 }] }
    const shortTrack = { start: 1.25, end: 3.0, held: 0, samples: [{ time: 1.25, x: 0.1, y: 0.1, width: 0.4, height: 0.8 }] }
    expect(trackCoversPlan(coveredTrack, mirroredPlan)).toBe(true)
    expect(trackCoversPlan(shortTrack, mirroredPlan)).toBe(false)
    expect(trackCoversPlan(null, mirroredPlan)).toBe(false)
  })
})

describe('排版幾何與繪圖器重用', () => {
  test('2x4 與 4x2 在所有模式下 8 格皆不重疊且嚴格落於畫布內', () => {
    const layouts: ContactSheetLayout[] = ['2x4', '4x2']
    const modes: ContactSheetMode[] = ['reference', 'side-by-side', 'overlay']
    for (const layout of layouts) {
      for (const mode of modes) {
        const aspectRatio = mode === 'reference' ? 9 / 16 : 16 / 9
        const geo = contactSheetGeometry({ layout, mode, aspectRatio })
        expect(geo.cells).toHaveLength(8)
        expect(geo.header.y + geo.header.height).toBeLessThanOrEqual(geo.cells[0].y)
        expect(geo.cells[7].y + geo.cells[7].height).toBeLessThanOrEqual(geo.footer.y)
        if (layout === '2x4') expect(geo.height).toBeGreaterThan(geo.width)
        else expect(geo.width).toBeGreaterThan(geo.height)
        for (let i = 0; i < geo.cells.length; i++) {
          const a = geo.cells[i]
          expect(a.x).toBeGreaterThanOrEqual(0)
          expect(a.y).toBeGreaterThanOrEqual(0)
          expect(a.x + a.width).toBeLessThanOrEqual(geo.width)
          expect(a.y + a.height).toBeLessThanOrEqual(geo.height)
          expect(a.media.y + a.media.height).toBe(a.caption.y)
          for (let j = i + 1; j < geo.cells.length; j++) {
            const b = geo.cells[j]
            const separated = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
            expect(separated).toBe(true)
          }
        }
      }
    }
  })

  test('重用 comparison-renderer：空白格不繪製影格，疊影與並排保留鏡像與跟隨裁切', () => {
    const sheet = createFakeCanvas(2000, 1000)
    const scratch = createFakeCanvas(1280, 720)
    const geo = contactSheetGeometry({ layout: '4x2', mode: 'overlay' })
    const drawn: unknown[][] = []
    const track = {
      start: 0,
      end: 4,
      held: 0,
      samples: [
        { time: 0, x: 0.1, y: 0.1, width: 0.4, height: 0.8 },
        { time: 4, x: 0.3, y: 0.1, width: 0.4, height: 0.8 },
      ],
    }
    const frame: Frame = { width: 320, height: 240, time: 2, draw: (_ctx, sx, sy, sw, sh) => drawn.push([sx, sy, sw, sh]) }
    const plan = planContactSheetFrames({
      mode: 'overlay',
      durationMs: 10000,
      grid: { bpm: 120, firstBeatMs: 0, countInBeats: 8 },
      comparisonValue: { ...baseComparison, startMs: 0, endMs: 2500 },
    })
    drawContactSheetCell(
      sheet.contextObj,
      geo.cells[7],
      plan.slots[7],
      'overlay',
      { reference: { frame, track }, self: { frame, track: null } },
      baseComparison,
      { layout: 'overlay', opacity: 0.4, reference: { scale: 1, x: 0, y: 0 }, self: { scale: 1, x: 0, y: 0 } },
      toCanvasPair(scratch),
    )
    expect(drawn).toHaveLength(0)
    expect(sheet.ops.some(op => op.op === 'fillText' && op.args[0] === '超出共同比較區間')).toBe(true)

    drawContactSheetCell(
      sheet.contextObj,
      geo.cells[0],
      plan.slots[0],
      'overlay',
      { reference: { frame, track }, self: { frame, track: null } },
      baseComparison,
      { layout: 'overlay', opacity: 0.4, reference: { scale: 1, x: 0, y: 0 }, self: { scale: 1, x: 0, y: 0 } },
      toCanvasPair(scratch),
    )
    // 疊影先畫完整 self，再畫跟隨裁切後的 reference（x=0.2*320=64）。
    expect(drawn).toEqual([[0, 0, 320, 240], [64, 24, 128, 192]])
    expect(scratch.ops.some(op => op.op === 'scale' && op.args[0] === -1)).toBe(true)
  })
})

describe('captureContactSheet 可取消與資源保全', () => {
  test('正常匯出 8 格後歸零畫布並還原播放時間與狀態，且不含檔名或 AI 評分字樣', async () => {
    const refFake = createFakeVideo(3.2, false)
    const selfFake = createFakeVideo(1.8, true)
    const refVideo = toCaptureVideo(refFake.video)
    const selfVideo = toCaptureVideo(selfFake.video)
    const created: ReturnType<typeof createFakeCanvas>[] = []
    const seeks: number[] = []
    const progress: number[] = []
    const plan = planContactSheetFrames({
      mode: 'side-by-side',
      durationMs: 10000,
      grid: sampleGrid,
      comparisonValue: baseComparison,
      markers: [{ id: 'm1', videoId: 'v1', startMs: 1250, title: '起手準備', note: '', revision: 1 }],
    })
    const result = await captureContactSheet({
      plan,
      layout: '2x4',
      comparisonValue: baseComparison,
      videos: { reference: refVideo, self: selfVideo },
      signal: new AbortController().signal,
      onProgress: (done, total) => progress.push(done / total),
      createCanvas: (w, h) => {
        const fake = createFakeCanvas(w, h)
        created.push(fake)
        return toCanvasPair(fake)
      },
      seekFrame: async (video, seconds) => {
        seeks.push(Math.round(seconds * 1000))
        video.currentTime = seconds
      },
      frameFor: video => ({ width: 320, height: 180, time: video.currentTime, draw() {} }),
      toBlob: async () => new Blob(['png-bytes'], { type: 'image/png' }),
    })

    expect(result.filename).toBe('dance-8count-2x4-side-by-side-e1.png')
    expect(result.blob.type).toBe('image/png')
    expect(progress).toHaveLength(8)
    expect(seeks.length).toBe(16)
    expect(created.every(c => c.canvasObj.width === 0 && c.canvasObj.height === 0)).toBe(true)
    expect(refFake.stats().currentTime).toBeCloseTo(3.2, 3)
    expect(refFake.stats().paused).toBe(false)
    expect(selfFake.stats().currentTime).toBeCloseTo(1.8, 3)
    expect(selfFake.stats().paused).toBe(true)

    const allText = created
      .flatMap(c => c.ops.filter(op => op.op === 'fillText').map(op => String(op.args[0])))
      .join('\n')
    expect(allText).toContain('8×1 · 1')
    expect(allText).toContain('起手準備')
    expect(allText).not.toMatch(/AI|評分|得分|score|grade|\.mp4|\.mov/i)
  })

  test('取樣途中 Abort 後停止後續 seek、保持暫停、還原時間並歸零畫布', async () => {
    const controller = new AbortController()
    const refFake = createFakeVideo(4.5, false)
    const refVideo = toCaptureVideo(refFake.video)
    const created: ReturnType<typeof createFakeCanvas>[] = []
    let seekCount = 0
    const plan = planContactSheetFrames({
      mode: 'reference',
      durationMs: 10000,
      startMs: 0,
      endMs: 8000,
    })

    await expect(captureContactSheet({
      plan,
      layout: '4x2',
      comparisonValue: baseComparison,
      videos: { reference: refVideo },
      signal: controller.signal,
      createCanvas: (w, h) => {
        const fake = createFakeCanvas(w, h)
        created.push(fake)
        return toCanvasPair(fake)
      },
      seekFrame: async (video, seconds) => {
        seekCount++
        video.currentTime = seconds
        if (seekCount === 3) controller.abort(new DOMException('使用者取消', 'AbortError'))
      },
      frameFor: video => ({ width: 320, height: 180, time: video.currentTime, draw() {} }),
      toBlob: async () => new Blob(['should-not-happen'], { type: 'image/png' }),
    })).rejects.toThrow()

    expect(seekCount).toBe(3)
    expect(created).toHaveLength(1)
    expect(created[0].canvasObj.width).toBe(0)
    expect(created[0].canvasObj.height).toBe(0)
    expect(refFake.stats().currentTime).toBeCloseTo(4.5, 3)
    expect(refFake.stats().paused).toBe(true)
  })

  test('空白格不呼叫 seek，toBlob 回傳 null 時仍正確釋放資源並拋錯', async () => {
    const refFake = createFakeVideo(2.0, true)
    const refVideo = toCaptureVideo(refFake.video)
    const created: ReturnType<typeof createFakeCanvas>[] = []
    let seekCount = 0
    const plan = planContactSheetFrames({
      mode: 'reference',
      durationMs: 2000,
      grid: { bpm: 120, firstBeatMs: 0, countInBeats: 8 },
      eight: 1,
    })
    // 只有前 4 拍（0, 500, 1000, 1500ms）在 2000ms 內。
    await expect(captureContactSheet({
      plan,
      layout: '2x4',
      comparisonValue: baseComparison,
      videos: { reference: refVideo },
      signal: new AbortController().signal,
      createCanvas: (w, h) => {
        const fake = createFakeCanvas(w, h)
        created.push(fake)
        return toCanvasPair(fake)
      },
      seekFrame: async (video, seconds) => {
        seekCount++
        video.currentTime = seconds
      },
      frameFor: video => ({ width: 320, height: 180, time: video.currentTime, draw() {} }),
      toBlob: async () => null,
    })).rejects.toThrow('無法產生小抄卡 PNG')

    expect(seekCount).toBe(4)
    expect(created[0].canvasObj.width).toBe(0)
    expect(created[0].canvasObj.height).toBe(0)
    expect(refFake.stats().currentTime).toBeCloseTo(2.0, 3)
  })
})
