/* 檔案用途：驗證局部放大鏡純幾何轉換、鏡像平移對稱性、人物框疊加與共用繪圖器邊界夾限。所在層：純邏輯回歸。主要關聯：web/zoom-loupe.js、web/comparison-renderer.js、web/follow.js。 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import {
  LOUPE_PRESETS,
  MIN_CROP_PX,
  clampCrop,
  isDefaultLoupe,
  loupeCrop,
  loupeLabel,
  normalizeLoupe,
  presetLoupe,
} from '../../web/zoom-loupe.js'
import { drawAdjustedSide, drawLayer, drawOverlay, drawSideBySide, type Frame } from '../../web/comparison-renderer.js'
import { frameCrop } from '../../web/follow.js'

function assertWithinSource(rect: { x: number; y: number; width: number; height: number }, w: number, h: number) {
  expect(Number.isFinite(rect.x)).toBe(true)
  expect(Number.isFinite(rect.y)).toBe(true)
  expect(Number.isFinite(rect.width)).toBe(true)
  expect(Number.isFinite(rect.height)).toBe(true)
  expect(rect.x).toBeGreaterThanOrEqual(0)
  expect(rect.y).toBeGreaterThanOrEqual(0)
  expect(rect.width).toBeGreaterThan(1)
  expect(rect.height).toBeGreaterThan(1)
  expect(rect.x + rect.width).toBeLessThanOrEqual(w)
  expect(rect.y + rect.height).toBeLessThanOrEqual(h)
}

function surface() {
  const calls: unknown[][] = [], stack: { globalAlpha: number; textAlign: string }[] = []
  const context = {
    globalAlpha: 1, fillStyle: '', font: '', textAlign: 'start',
    save() { stack.push({ globalAlpha: this.globalAlpha, textAlign: this.textAlign }); calls.push(['save']) },
    restore() { const prev = stack.pop()!; this.globalAlpha = prev.globalAlpha; this.textAlign = prev.textAlign; calls.push(['restore']) },
    translate(...args: number[]) { calls.push(['translate', ...args]) },
    scale(...args: number[]) { calls.push(['scale', ...args]) },
    fillRect(...args: number[]) { calls.push(['fillRect', ...args]) },
    fillText(...args: unknown[]) { calls.push(['label', ...args]) },
    drawImage(...args: unknown[]) { calls.push(['drawImage', ...args]) },
    beginPath() {}, rect(...args: number[]) { calls.push(['clipRect', ...args]) }, clip() {},
  }
  // 單元測試不啟用 DOM，僅實作渲染器實際呼叫到的最小 2D 繪圖介面作為測試替身。
  return { context: context as unknown as CanvasRenderingContext2D, calls }
}

test('預設視角正規化與快路徑判定：未知預設、越界倍率與 NaN 皆安全收斂', () => {
  expect(presetLoupe('full')).toEqual({ preset: 'full', zoom: 1, panX: 0, panY: 0 })
  expect(presetLoupe('footwork')).toEqual({ preset: 'footwork', zoom: 2, panX: 0, panY: 0 })
  expect(presetLoupe('upper-frame')).toEqual({ preset: 'upper-frame', zoom: 2, panX: 0, panY: 0 })
  expect(isDefaultLoupe(null)).toBe(true)
  expect(isDefaultLoupe(presetLoupe('full'))).toBe(true)
  expect(isDefaultLoupe({ preset: 'footwork', zoom: 1, panX: 0, panY: 0 })).toBe(true)
  expect(isDefaultLoupe(presetLoupe('footwork'))).toBe(false)
  expect(isDefaultLoupe({ preset: 'full', zoom: 1, panX: 0.2, panY: 0 })).toBe(false)

  const unknownPreset = { ...JSON.parse('{"preset":"unknown"}'), zoom: 99, panX: -5, panY: Number.NaN }
  expect(normalizeLoupe(unknownPreset)).toEqual({
    preset: 'full', zoom: 3, panX: -1, panY: 0,
  })
  expect(normalizeLoupe({ preset: 'footwork', zoom: Number.NaN, panX: 4, panY: -2 })).toEqual({
    preset: 'footwork', zoom: 2, panX: 1, panY: -1,
  })
  expect(loupeLabel({ preset: 'upper-frame', zoom: 2.5, panX: 0, panY: 0 })).toBe('手勢框架 2.5×')
})

test('腳步與手勢框架預設落在目標垂直區間，且腳底與手勢皆不越界', () => {
  const base = { x: 0, y: 0, width: 1080, height: 1920 }
  const foot = loupeCrop(1080, 1920, base, presetLoupe('footwork'), { targetWidth: 640, targetHeight: 672 })
  assertWithinSource(foot, 1080, 1920)
  expect(foot.height).toBeCloseTo(960)
  expect(foot.y / 1920).toBeGreaterThanOrEqual(LOUPE_PRESETS.footwork.yStart)
  expect((foot.y + foot.height) / 1920).toBeCloseTo(1)
  // 直式 9:16 放進 640×672 半框時，寬度適度展開以貼齊半框比例，避免左右留過寬黑邊。
  expect(foot.width / foot.height).toBeCloseTo(640 / 672)

  const upper = loupeCrop(1080, 1920, base, presetLoupe('upper-frame'), { targetWidth: 640, targetHeight: 672 })
  assertWithinSource(upper, 1080, 1920)
  expect(upper.height).toBeCloseTo(960)
  expect(upper.y / 1920).toBeGreaterThanOrEqual(LOUPE_PRESETS['upper-frame'].yStart)
  expect((upper.y + upper.height) / 1920).toBeLessThanOrEqual(LOUPE_PRESETS['upper-frame'].yEnd)

  // footwork 預設貼底，panY 往負值可平滑往上移至頂端，不會出現死區或跳變。
  const footUp = loupeCrop(1080, 1920, base, { preset: 'footwork', zoom: 2, panX: 0, panY: -1 })
  expect(footUp.y).toBeCloseTo(0)
  const footMid = loupeCrop(1080, 1920, base, { preset: 'footwork', zoom: 2, panX: 0, panY: -0.5 })
  expect(footMid.y).toBeCloseTo(foot.y / 2)
  const footDown = loupeCrop(1080, 1920, base, { preset: 'footwork', zoom: 2, panX: 0, panY: 1 })
  expect(footDown.y).toBeCloseTo(foot.y)
})

test('鏡像感知水平平移對稱性：往左移永遠對準螢幕左側畫面', () => {
  const w = 1920, h = 1080, base = { x: 200, y: 100, width: 1200, height: 800 }
  for (const panX of [-1, -0.6, -0.25, 0, 0.25, 0.6, 1]) {
    const loupe = { preset: 'full' as const, zoom: 2, panX, panY: 0 }
    const normal = loupeCrop(w, h, base, loupe, { mirror: false, targetWidth: 640, targetHeight: 672 })
    const mirrored = loupeCrop(w, h, base, loupe, { mirror: true, targetWidth: 640, targetHeight: 672 })
    assertWithinSource(normal, w, h)
    assertWithinSource(mirrored, w, h)
    expect(mirrored.width).toBeCloseTo(normal.width)
    expect(mirrored.height).toBeCloseTo(normal.height)
    expect(mirrored.y).toBeCloseTo(normal.y)
    // 鏡像後來源右側映射到螢幕左側，故兩者 x 相對於 base 必須精準對稱。
    expect((mirrored.x - base.x) + normal.width).toBeCloseTo(base.width - (normal.x - base.x))
  }
  const leftNormal = loupeCrop(w, h, base, { preset: 'full', zoom: 2, panX: -1 }, { mirror: false })
  const leftMirror = loupeCrop(w, h, base, { preset: 'full', zoom: 2, panX: -1 }, { mirror: true })
  expect(leftNormal.x).toBeCloseTo(base.x)
  expect(leftMirror.x + leftMirror.width).toBeCloseTo(base.x + base.width)
})

test('極端長寬比（直式 9:16 vs 橫式 16:9）與人物跟隨框疊加皆不越界且不拉出旁人', () => {
  const track = {
    start: 10, end: 12, held: 0,
    samples: [
      { time: 10, x: 0.25, y: 0.1, width: 0.3, height: 0.8 },
      { time: 12, x: 0.45, y: 0.1, width: 0.3, height: 0.8 },
    ],
  }
  for (const [w, h] of [[1080, 1920], [1920, 1080], [2160, 3840], [3840, 2160]] as const) {
    const base = frameCrop(w, h, 11, track)
    for (const preset of ['full', 'footwork', 'upper-frame'] as const) {
      for (const zoom of [1, 1.5, 2, 3]) {
        for (const panX of [-1, 0, 1]) {
          for (const panY of [-1, 0, 1]) {
            for (const mirror of [false, true]) {
              const rect = loupeCrop(w, h, base, { preset, zoom, panX, panY }, { mirror, targetWidth: 640, targetHeight: 672 })
              assertWithinSource(rect, w, h)
              // 疊加於跟隨框之上時，結果必須完全位於人物框內，避免帶入旁邊路人。
              expect(rect.x).toBeGreaterThanOrEqual(base.x - 1e-9)
              expect(rect.y).toBeGreaterThanOrEqual(base.y - 1e-9)
              expect(rect.x + rect.width).toBeLessThanOrEqual(base.x + base.width + 1e-9)
              expect(rect.y + rect.height).toBeLessThanOrEqual(base.y + base.height + 1e-9)
            }
          }
        }
      }
    }
  }
  // 橫式 16:9 保留至少 base.width / zoom 的寬度，避免過度裁掉雙人手勢框架。
  const landscapeFoot = loupeCrop(1920, 1080, { x: 0, y: 0, width: 1920, height: 1080 }, presetLoupe('upper-frame'), { targetWidth: 640, targetHeight: 672 })
  expect(landscapeFoot.width).toBeCloseTo(960)
  expect(landscapeFoot.height).toBeCloseTo(540)
})

test('clampCrop 嚴格保證 > 1px 且不超出來源尺寸，並拒絕無效來源', () => {
  const tiny = loupeCrop(3, 3, { x: -5, y: 5, width: 100, height: -2 }, { preset: 'footwork', zoom: 3, panX: 1, panY: 1 })
  assertWithinSource(tiny, 3, 3)
  expect(tiny.width).toBeGreaterThanOrEqual(MIN_CROP_PX)
  expect(tiny.height).toBeGreaterThanOrEqual(MIN_CROP_PX)

  const twoByTwo = clampCrop({ x: 1.9, y: 1.9, width: 0.2, height: 0.2 }, 2, 2)
  assertWithinSource(twoByTwo, 2, 2)
  expect(twoByTwo).toEqual({ x: 0, y: 0, width: 2, height: 2 })

  expect(() => clampCrop({ x: 0, y: 0, width: 10, height: 10 }, 1, 100)).toThrow('來源影片尺寸無效')
  expect(() => clampCrop({ x: 0, y: 0, width: 10, height: 10 }, Number.NaN, 100)).toThrow('來源影片尺寸無效')
})

test('comparison-renderer 整合：單側鏡像同步放大、標籤保持正向、無跟隨仍不讀 frame.time', () => {
  const value = { startMs: 0, endMs: 3000, rate: 1, offsetMs: 0, selfDurationMs: 3000, referenceMirror: true, selfMirror: false }
  const drawn: number[][] = []
  let timeReads = 0
  const frame: Frame = {
    width: 1080, height: 1920,
    get time() { timeReads++; return 5 },
    draw(_ctx, sx, sy, sw, sh) { drawn.push([sx, sy, sw, sh]) },
  }
  const { context, calls } = surface()
  const loupe = { preset: 'footwork' as const, zoom: 2, panX: -1, panY: 0 }
  drawSideBySide(context, { reference: { frame, track: null }, self: { frame, track: null } }, value, loupe)
  expect(timeReads).toBe(0)
  expect(drawn).toHaveLength(2)
  // 左側老師已鏡像，panX = -1 應取來源最右側；右側自己未鏡像，panX = -1 應取來源最左側。
  expect(drawn[0][0] + drawn[0][2]).toBeCloseTo(1080)
  expect(drawn[1][0]).toBeCloseTo(0)
  expect(drawn[0][1]).toBeCloseTo(960)
  expect(drawn[1][1]).toBeCloseTo(960)
  expect(calls.filter(row => row[0] === 'label')).toEqual([
    ['label', '示範', 22, 33],
    ['label', '我', 662, 33],
    ['label', '腳步特寫 2.0×', 620, 32],
  ])
  expect(context.textAlign).toBe('start')

  // drawOverlay 與 drawAdjustedSide 同樣傳遞鏡像感知放大參數並在失敗時還原狀態。
  const overlayDrawn: number[][] = []
  const overlayFrame: Frame = {
    width: 1080, height: 1920, time: 0,
    draw(_ctx, sx, sy, sw, sh) { overlayDrawn.push([sx, sy, sw, sh]) },
  }
  const identity = { scale: 1, x: 0, y: 0 }
  drawOverlay(context, 1280, 720, { reference: { frame: overlayFrame, track: null }, self: { frame: overlayFrame, track: null } }, value,
    { layout: 'overlay', opacity: 0.5, reference: identity, self: identity }, loupe)
  // drawOverlay 先畫未鏡像的 self（x = 0），再畫鏡像的 reference（靠右緣）。
  expect(overlayDrawn[0][0]).toBeCloseTo(0)
  expect(overlayDrawn[1][0] + overlayDrawn[1][2]).toBeCloseTo(1080)

  const throwingFrame: Frame = { width: 1080, height: 1920, time: 0, draw() { throw new Error('boom') } }
  const sources = { reference: { frame: throwingFrame, track: null }, self: { frame: throwingFrame, track: null } }
  expect(() => drawLayer(context, sources.reference, 640, 672, true, identity, 0.5, 0.5, loupe)).toThrow('boom')
  expect(context.globalAlpha).toBe(1)
  // drawAdjustedSide 只把 original 原樣轉交給替身 context.drawImage，無需完整 DOM HTMLCanvasElement。
  expect(() => drawAdjustedSide(context, {} as HTMLCanvasElement, sources, value, [1, 0, 0, 2, 0, 0], loupe)).toThrow('boom')
  expect(calls.slice(-2)).toEqual([['restore'], ['restore']])
})

test('main.js 未勾選匯出放大鏡時明確回傳 null，避免觸發 draw/drawOverlay 預設參數誤烘預覽放大鏡', () => {
  const source = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  expect(source).toContain("function currentExportLoupe() { return $('loupe-export').checked && !isDefaultLoupe(loupeState) ? currentLoupe() : null; }")
  expect(source).toContain('drawOverlay(value, canvas, context, presentation, exportLoupe)')
  expect(source).toContain('draw(value, false, exportLoupe)')
  expect(source).toContain('loupe: exportLoupe')
  expect(source).toContain('outputRecipe = recipeSignature(value, exportLoupe)')
  const ptsCore = readFileSync(new URL('../../web/export-pts-core.js', import.meta.url), 'utf8')
  expect(ptsCore).toContain('drawOverlay(context, 1280, 720, sources, recipe, presentation, loupe)')
  expect(ptsCore).toContain('drawSideBySide(context, sources, recipe, loupe)')
  expect(ptsCore).toContain("throw Error('放大鏡設定無效。')")
})

function extractMainFunction(source: string, name: string): string {
  const multiline = source.match(new RegExp(`function ${name}\\([^\\n]*\\n[^]*?\\n\\}`))
  if (multiline) return multiline[0]
  const singleLine = source.match(new RegExp(`function ${name}\\([^\\n]*\\{[^\\n]*\\}`))
  if (singleLine) return singleLine[0]
  throw new Error(`找不到函式：${name}`)
}

test('loupe-export 匯出後變更來源 URL（例如重開已保存 take），#output-status 立即提示這是先前設定的 VS', () => {
  const source = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const nodes = new Map<string, {
    value: string
    defaultValue: string
    textContent: string
    checked: boolean
    disabled: boolean
    hidden: boolean
    max: string
    attributes: Map<string, string>
    setAttribute(name: string, val: string): void
  }>()
  const node = (id: string) => {
    const existing = nodes.get(id)
    if (existing) return existing
    const created = {
      value: id.endsWith('-scale') ? '100' : id.endsWith('-x') || id.endsWith('-y') ? '0' : '',
      defaultValue: id.endsWith('-scale') ? '100' : id.endsWith('-x') || id.endsWith('-y') ? '0' : '',
      textContent: '',
      checked: false,
      disabled: false,
      hidden: false,
      max: '0',
      attributes: new Map<string, string>(),
      setAttribute(name: string, val: string) { this.attributes.set(name, val) },
    }
    nodes.set(id, created)
    return created
  }
  node('export-layout').value = 'side-by-side'
  node('overlay-opacity').value = '50'
  node('scrub').value = '0'
  node('loupe-export').checked = true

  const overlay = node('overlay')
  const adjustedSide = node('adjusted-side')
  const urls = new Map<string, string>([
    ['reference', 'blob:ref-1'],
    ['self', 'blob:self-1'],
  ])
  const comparisonValue = {
    startMs: 0,
    endMs: 3000,
    rate: 1,
    offsetMs: 0,
    selfDurationMs: 3000,
    referenceMirror: false,
    selfMirror: false,
  }
  const overlayLayoutFields = [
    ['overlay-reference-scale', 'overlay-reference-scale-value'],
    ['overlay-reference-x', 'overlay-reference-x-value'],
    ['overlay-reference-y', 'overlay-reference-y-value'],
    ['overlay-self-scale', 'overlay-self-scale-value'],
    ['overlay-self-x', 'overlay-self-x-value'],
    ['overlay-self-y', 'overlay-self-y-value'],
  ] as const
  const adjustedSideFields = [
    ['adjusted-reference-scale', 'adjusted-reference-scale-value'],
    ['adjusted-reference-x', 'adjusted-reference-x-value'],
    ['adjusted-reference-y', 'adjusted-reference-y-value'],
    ['adjusted-self-scale', 'adjusted-self-scale-value'],
    ['adjusted-self-x', 'adjusted-self-x-value'],
    ['adjusted-self-y', 'adjusted-self-y-value'],
  ] as const
  const loupePresetButtons = [
    ['full', 'loupe-full'],
    ['footwork', 'loupe-footwork'],
    ['upper-frame', 'loupe-upper-frame'],
  ] as const

  const context: Record<string, unknown> = {
    $: node,
    urls,
    overlay,
    adjustedSide,
    active: null,
    referenceDurationMs: 3000,
    selfDurationMs: 3000,
    activeTakeId: 'take-1',
    pendingTakeId: null,
    pendingLinkId: null,
    currentVideoId: 'video-1',
    state: { data: { takes: [{ id: 'take-1', cameraAssetId: 'asset-1' }] } },
    overlaySources: 'blob:ref-1\nblob:self-1',
    loupeState: presetLoupe('footwork'),
    overlayLayoutFields,
    adjustedSideFields,
    loupePresetButtons,
    comparisonElapsedMs: 0,
    outputBlob: new Blob(['synthetic-vs']),
    outputRecipe: undefined,
    presetLoupe,
    normalizeLoupe,
    isDefaultLoupe,
    loupeLabel,
    recipe: () => comparisonValue,
    comparison: () => ({ durationMs: 3000, lowerMs: 0 }),
    following: {
      assertCoverage() {},
      signature: () => 'none',
    },
    draw() {},
    drawOverlay() {},
    drawAdjustedSide() {},
    updateOverlayControls() {
      overlay.hidden = !context.overlayAvailable()
    },
    updateSourceTimelines() {},
    Error,
    Math,
    Number,
    String,
    JSON,
  }
  const functions = [
    'overlayAvailable',
    'syncOverlaySources',
    'resetOverlayLayout',
    'resetAdjustedSide',
    'currentLoupe',
    'currentExportLoupe',
    'updateLoupeStatus',
    'syncLoupeControls',
    'resetLoupe',
    'overlayPresentation',
    'currentPresentation',
    'recipeSignature',
    'updateIntersection',
  ].map(name => extractMainFunction(source, name))

  // 直接在隔離 VM 執行 main.js 真實控制函式，確保重設順序不會在日後重構時回退。
  const vmApi = runInNewContext(
    `${functions.join('\n')}\n;({ updateIntersection, recipeSignature, currentExportLoupe, overlayAvailable })`,
    context,
  )
  context.overlayAvailable = vmApi.overlayAvailable
  context.outputRecipe = vmApi.recipeSignature(comparisonValue, vmApi.currentExportLoupe())

  // 來源未變時仍對應目前放大鏡設定；重開 take 取得新 URL 後，必須先重設放大鏡再比對 outputRecipe。
  vmApi.updateIntersection()
  expect(node('output-status').textContent).toBe('這支左右並排影片對應目前的比較設定。')

  urls.set('self', 'blob:self-reopened')
  vmApi.updateIntersection()
  expect(context.overlaySources).toBe('blob:ref-1\nblob:self-reopened')
  expect(context.loupeState).toEqual(presetLoupe('full'))
  expect(node('loupe-export').checked).toBe(false)
  expect(node('output-status').textContent).toBe('這是先前設定的 VS，原檔仍保留；若要目前設定的畫面，請重新匯出。')

  // 疊影自訂版面匯出後若來源 URL 變更，同樣應先重設版面滑桿再判定是否符合目前設定。
  node('export-layout').value = 'overlay'
  node('overlay-self-scale').value = '125'
  context.outputRecipe = vmApi.recipeSignature(comparisonValue, null)
  vmApi.updateIntersection()
  expect(node('output-status').textContent).toBe('這支疊影影片對應目前的比較設定。')

  urls.set('self', 'blob:self-reopened-2')
  vmApi.updateIntersection()
  expect(node('overlay-self-scale').value).toBe('100')
  expect(node('output-status').textContent).toBe('這是先前設定的 VS，原檔仍保留；若要目前設定的畫面，請重新匯出。')
})
