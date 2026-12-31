/* 檔案用途：盲練遮罩記憶抽考狀態機與靜態接線回歸測試。所在層：純邏輯測試。主要關聯：web/recall-mask.js、web/beats.js、web/timeline.js。 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  RECALL_MODES,
  advanceRecallLoop,
  createRecallState,
  evaluateRecallMask,
  normalizeRecallMode,
  resetRecallLoop,
  setRecallMode,
  setRecallPeek,
  toggleRecallPeek,
} from '../../web/recall-mask.js'
import { positions } from '../../web/timeline.js'

const grid = { bpm: 120, firstBeatMs: 1250, countInBeats: 8 }
const root = resolve(import.meta.dir, '../..')

test('預設關閉且不產生任何評分或對錯欄位', () => {
  const state = createRecallState()
  expect(state).toEqual({ mode: 'off', loopIndex: 0, peeking: false })
  const view = evaluateRecallMask(state, { sourceMs: 2000, beatGrid: grid, paused: false, looping: true })
  expect(view.masked).toBe(false)
  expect(view.reason).toBe('off')
  expect(view.canPeek).toBe(false)
  for (const forbidden of ['score', 'grade', 'accuracy', 'pass', 'passed', 'correct']) {
    expect(forbidden in view).toBe(false)
  }
  expect(normalizeRecallMode('unknown-mode')).toBe('off')
  expect(RECALL_MODES).toEqual(['off', 'alternate', 'half-eight', 'audio-only'])
})

test('輪替抽考依 A–B 循環輪次交替遮罩，並在換輪時清除暫時揭曉', () => {
  let state = createRecallState('alternate')
  const r1 = evaluateRecallMask(state, { sourceMs: 2000, beatGrid: grid, paused: false, looping: true })
  expect(r1.masked).toBe(false)
  expect(r1.reason).toBe('demo-loop')
  expect(r1.round).toBe(1)

  state = advanceRecallLoop(state)
  const r2 = evaluateRecallMask(state, { sourceMs: 2000, beatGrid: undefined, paused: false, looping: true })
  expect(r2.masked).toBe(true)
  expect(r2.reason).toBe('recall-loop')
  expect(r2.round).toBe(2)
  expect(r2.bigCue).toBe('第 2 輪')
  expect(r2.canPeek).toBe(true)

  // 第 2 輪按揭曉後進入第 3 輪，再進第 4 輪必須重新遮罩而不是維持揭開狀態。
  state = toggleRecallPeek(state)
  expect(evaluateRecallMask(state, { sourceMs: 2000, paused: false, looping: true }).masked).toBe(false)
  expect(evaluateRecallMask(state, { sourceMs: 2000, paused: false, looping: true }).reason).toBe('peek')

  state = advanceRecallLoop(state)
  expect(state.peeking).toBe(false)
  expect(evaluateRecallMask(state, { sourceMs: 2000, paused: false, looping: true }).reason).toBe('demo-loop')

  state = advanceRecallLoop(state)
  expect(evaluateRecallMask(state, { sourceMs: 2000, paused: false, looping: true }).masked).toBe(true)
  expect(evaluateRecallMask(state, { sourceMs: 2000, paused: false, looping: true }).round).toBe(4)

  state = resetRecallLoop(state)
  expect(state).toEqual({ mode: 'alternate', loopIndex: 0, peeking: false })
  expect(evaluateRecallMask(state, { sourceMs: 2000, paused: false, looping: false }).reason).toBe('demo-loop')
})

test('後半八拍遮罩在無 BeatGrid 與第一拍前安全回退不遮蔽', () => {
  const state = createRecallState('half-eight')
  const noGrid = evaluateRecallMask(state, { sourceMs: 5000, beatGrid: undefined, paused: false, looping: true })
  expect(noGrid.masked).toBe(false)
  expect(noGrid.reason).toBe('missing-beat-grid')
  expect(noGrid.canPeek).toBe(false)

  const beforeFirst = evaluateRecallMask(state, { sourceMs: 1249.999, beatGrid: grid, paused: false, looping: true })
  expect(beforeFirst.masked).toBe(false)
  expect(beforeFirst.reason).toBe('before-first-beat')
  expect(beforeFirst.beatText).toBe('第一拍之前')
})

test('後半八拍遮罩只跟原片時間走；0.5×／0.75×／1× 三種速度切點一致', () => {
  const state = createRecallState('half-eight')
  for (const rate of [0.5, 0.75, 1]) {
    const recipe = { startMs: 1250, endMs: 16250, rate, offsetMs: 0, selfDurationMs: 60000 }
    for (let i = 0; i < 24; i++) {
      const sourceMs = positions(recipe, (i * 500) / rate).referenceMs
      const beat = (i % 8) + 1
      const view = evaluateRecallMask(state, { sourceMs, beatGrid: grid, paused: false, looping: true })
      expect(view.beat).toEqual({ eight: Math.floor(i / 8) + 1, beat })
      expect(view.bigCue).toBe(String(beat))
      expect(view.masked).toBe(beat >= 5)
      expect(view.reason).toBe(beat <= 4 ? 'cue-beats' : 'recall-beats')
    }
  }
  const fractional = { ...grid, bpm: 137.5 }
  const beat5 = evaluateRecallMask(state, { sourceMs: 1250 + (4 * 60_000) / 137.5, beatGrid: fractional, paused: false })
  expect(beat5.masked).toBe(true)
  expect(beat5.beat).toEqual({ eight: 1, beat: 5 })
})

test('全遮純聽音樂支援暫時揭曉、暫停即揭曉與錄影／匯出隔離', () => {
  let state = createRecallState('audio-only')
  expect(evaluateRecallMask(state, { sourceMs: 2000, beatGrid: grid, paused: false }).masked).toBe(true)

  state = toggleRecallPeek(state)
  const peeked = evaluateRecallMask(state, { sourceMs: 2000, beatGrid: grid, paused: false })
  expect(peeked.masked).toBe(false)
  expect(peeked.reason).toBe('peek')
  expect(peeked.canPeek).toBe(true)

  state = setRecallPeek(state, false)
  expect(evaluateRecallMask(state, { sourceMs: 2000, paused: false }).masked).toBe(true)

  // 切換模式時必須重設輪次與暫時揭曉，避免舊狀態洩漏到新模式。
  state = setRecallMode(advanceRecallLoop(setRecallPeek(state, true)), 'half-eight')
  expect(state).toEqual({ mode: 'half-eight', loopIndex: 0, peeking: false })

  // 暫停立即揭曉且涵蓋全部三種主動模式。
  for (const mode of ['alternate', 'half-eight', 'audio-only'] as const) {
    const active = advanceRecallLoop(createRecallState(mode))
    const pausedView = evaluateRecallMask(active, { sourceMs: 3500, beatGrid: grid, paused: true, looping: true })
    expect(pausedView.masked).toBe(false)
    expect(pausedView.reason).toBe('paused')

    const suspendedView = evaluateRecallMask(active, { sourceMs: 3500, beatGrid: grid, paused: false, looping: true, suspended: true })
    expect(suspendedView.masked).toBe(false)
    expect(suspendedView.reason).toBe('suspended')
    expect(suspendedView.canPeek).toBe(false)
  }

  // 示範輪、缺拍點、第一拍前與後半八拍的前 4 拍即使帶 peeking=true 仍不可揭曉（canPeek=false）。
  const peekedHalf = setRecallPeek(createRecallState('half-eight'), true)
  expect(evaluateRecallMask(peekedHalf, { sourceMs: 1250, beatGrid: grid, paused: false })).toMatchObject({ reason: 'cue-beats', canPeek: false, masked: false })
  expect(evaluateRecallMask(peekedHalf, { sourceMs: 500, beatGrid: grid, paused: false })).toMatchObject({ reason: 'before-first-beat', canPeek: false, masked: false })
  expect(evaluateRecallMask(peekedHalf, { sourceMs: 3500, beatGrid: undefined, paused: false })).toMatchObject({ reason: 'missing-beat-grid', canPeek: false, masked: false })
  expect(evaluateRecallMask(peekedHalf, { sourceMs: 3500, beatGrid: grid, paused: false })).toMatchObject({ reason: 'peek', canPeek: true, masked: false })
  expect(evaluateRecallMask(setRecallPeek(createRecallState('alternate'), true), { sourceMs: 2000, paused: false, looping: true })).toMatchObject({ reason: 'demo-loop', canPeek: false, masked: false })

  // off 模式與異常輸入皆採安全回退，不拋例外也不誤遮蔽。
  expect(setRecallPeek(createRecallState('off'), true).peeking).toBe(false)
  const badState = { mode: 'alternate' as const, loopIndex: -3, peeking: false }
  expect(evaluateRecallMask(badState, { sourceMs: Number.NaN, paused: false, looping: true }).round).toBe(1)
})

test('靜態接線保留減少動態、無障礙宣告與既有 #practice details 選擇器契約', () => {
  const html = readFileSync(resolve(root, 'web/index.html'), 'utf8')
  const css = readFileSync(resolve(root, 'web/style.css'), 'utf8')
  const assets = readFileSync(resolve(root, 'scripts/web-assets.ts'), 'utf8')
  const main = readFileSync(resolve(root, 'web/main.js'), 'utf8')

  expect(assets).toContain("'recall-mask.js'")
  expect(html).toContain('id="recall-controls"')
  expect(html).toContain('id="recall-status"')
  expect(html).toContain('role="status"')
  expect(html).toContain('aria-pressed="true"')
  expect(html).toContain('id="reference-stage"')
  expect(html).toContain('id="recall-fullscreen"')
  expect(html).toContain('id="recall-fs-bar"')
  expect(html).toContain('id="recall-fs-peek"')
  expect(html).toContain('id="recall-fs-exit"')
  expect(html).toContain('id="reference-recall-curtain"')
  expect(html).toContain('id="practice-recall-curtain"')
  expect(css).toContain('prefers-reduced-motion: reduce')
  expect(css).toContain('.reference-stage:fullscreen')
  expect(css).toContain('.reference-stage:fullscreen .recall-fs-bar')
  expect(main).toContain('disablePictureInPicture')
  expect(main).toContain('enterpictureinpicture')
  expect(main).toContain('fullscreenchange')
  expect(main).toContain('recallWasFullscreen')
  expect(main).toContain('(!guardMedia || !referenceDurationMs) && document.fullscreenElement === stage')
  expect(main).toContain('if (!currentRecallView().canPeek) return;')

  // tests/browser/beats.js 會點選 #practice details summary，不可在 #practice 內新增第二個 details。
  const practiceBlock = html.slice(html.indexOf('<fieldset id="practice"'), html.indexOf('<section id="library-panel"'))
  expect(practiceBlock.match(/<details\b/g)?.length ?? 0).toBe(1)
})
