/* 檔案用途：驗證節拍器純排程視窗、防卡頓補打保護、視覺拍點佇列、點拍樣本與分析世代狀態機。所在層：純邏輯單元測試。主要關聯：web/metronome-engine.js、web/metronome.js。 */
import { expect, test } from 'bun:test'
import {
  createMetronomeLifecycle,
  drainDueVisualBeats,
  normalizeBpm,
  planMetronomeWindow,
  updateTapSamples,
} from '../../web/metronome-engine.js'

test('normalizeBpm 僅接受 20–300 有限數值並保留一位小數', () => {
  expect(normalizeBpm(120)).toBe(120)
  expect(normalizeBpm(95.67)).toBe(95.7)
  expect(normalizeBpm(20)).toBe(20)
  expect(normalizeBpm(300)).toBe(300)
  for (const invalid of [19.9, 300.1, 0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(normalizeBpm(invalid)).toBeNull()
  }
})

test('planMetronomeWindow 正確預排 lookahead 拍點並在落後超過上限時拒絕補打', () => {
  const plan = planMetronomeWindow({
    nowSec: 1.0,
    nextBeatSec: 1.0,
    beat: 0,
    bpm: 120,
    beatsPerBar: 4,
    lookaheadSec: 0.6,
    maxLagSec: 0.15,
  })
  expect(plan.stalled).toBe(false)
  expect(plan.events).toEqual([
    { at: 1.0, beat: 1, accent: true },
    { at: 1.5, beat: 2, accent: false },
  ])
  expect(plan.nextBeatSec).toBe(2.0)
  expect(plan.beat).toBe(2)

  // 剛好等於 maxLagSec (0.15s) 仍允許；嚴格大於 0.15s 才視為卡頓中斷。
  expect(planMetronomeWindow({
    nowSec: 1.15,
    nextBeatSec: 1.0,
    beat: 0,
    bpm: 120,
    beatsPerBar: 4,
  }).stalled).toBe(false)

  const stalled = planMetronomeWindow({
    nowSec: 1.151,
    nextBeatSec: 1.0,
    beat: 3,
    bpm: 120,
    beatsPerBar: 4,
  })
  expect(stalled).toEqual({ stalled: true, events: [], nextBeatSec: 1.0, beat: 3 })
  expect(planMetronomeWindow({ nowSec: 1, nextBeatSec: 1, beat: 0, bpm: 0, beatsPerBar: 4 }).stalled).toBe(true)
  expect(planMetronomeWindow({ nowSec: 1, nextBeatSec: 1, beat: 0, bpm: 120, beatsPerBar: 0 }).stalled).toBe(true)
})

test('drainDueVisualBeats 不可變切分已到期與待顯示拍點', () => {
  const queue = Object.freeze([
    { at: 1.0, beat: 1 },
    { at: 1.5, beat: 2 },
    { at: 2.0, beat: 3 },
  ])
  const drained = drainDueVisualBeats(queue, 1.5)
  expect(drained.due).toEqual([
    { at: 1.0, beat: 1 },
    { at: 1.5, beat: 2 },
  ])
  expect(drained.pending).toEqual([{ at: 2.0, beat: 3 }])
  expect(drained.current).toEqual({ at: 1.5, beat: 2 })
  expect(queue).toHaveLength(3)

  expect(drainDueVisualBeats(queue, 0.5)).toEqual({
    due: [],
    pending: [...queue],
    current: null,
  })
})

test('updateTapSamples 逾時重開並保留最多 9 筆樣本（不可變）', () => {
  const s1 = updateTapSamples([], 1000)
  expect(s1).toEqual([1000])
  const s2 = updateTapSamples(s1, 1500)
  expect(s2).toEqual([1000, 1500])
  expect(s1).toEqual([1000])

  // 停頓超過 3000ms 應重置點拍歷史，不混入舊速度。
  expect(updateTapSamples(s2, 4501)).toEqual([4501])
  expect(updateTapSamples(s2, 4500)).toEqual([1000, 1500, 4500])

  const many = [100, 200, 300, 400, 500, 600, 700, 800, 900]
  expect(updateTapSamples(many, 1000)).toEqual([200, 300, 400, 500, 600, 700, 800, 900, 1000])
})

test('createMetronomeLifecycle 管理播放／分析世代、ownSourceChanges 單次消費與過期結果拒絕', () => {
  const engine = createMetronomeLifecycle()

  // 播放生命週期與重複啟動防護。
  const p1 = engine.beginPlay()
  expect(p1).toBe(1)
  expect(engine.beginPlay()).toBeNull()
  expect(engine.activatePlay(999)).toBe(false)
  expect(engine.activatePlay(1)).toBe(true)
  expect(engine.snapshot().playing).toBe(true)
  const pStop = engine.stopPlay()
  expect(pStop).toBe(2)
  expect(engine.snapshot().playState).toBe('idle')
  expect(engine.activatePlay(1)).toBe(false)

  // 分析啟動與 ownSourceChanges 單次消費。
  const a1 = engine.beginAnalysis()
  expect(a1).toBe(1)
  expect(engine.beginAnalysis()).toBeNull()
  expect(engine.armOwnSourceChanges(999, { seek: true, rate: true })).toBe(false)
  expect(engine.armOwnSourceChanges(1, { seek: true, rate: true })).toBe(true)

  // 第一次符合條件的內部事件會被消費；非預期目標值或第二次事件必須回傳 false。
  expect(engine.consumeOwnSourceChange('seeking', 2.5)).toBe(false)
  expect(engine.consumeOwnSourceChange('seeking', 0)).toBe(true)
  expect(engine.consumeOwnSourceChange('seeking', 0)).toBe(false)
  expect(engine.consumeOwnSourceChange('ratechange', 0.75)).toBe(false)
  expect(engine.consumeOwnSourceChange('ratechange', 1)).toBe(true)
  expect(engine.consumeOwnSourceChange('ratechange', 1)).toBe(false)

  expect(engine.activateAnalysis(999)).toBe(false)
  expect(engine.activateAnalysis(1)).toBe(true)
  expect(engine.snapshot().analyzing).toBe(true)

  // 取消後再開新世代，舊世代結果不得被接受。
  const cancelled = engine.cancelAnalysis()
  expect(cancelled).toEqual({ wasStarting: false, wasAnalyzing: true, generation: 2 })
  expect(engine.acceptAnalysisResult(1)).toBe(false)

  const a2 = engine.beginAnalysis()
  expect(a2).toBe(3)
  expect(engine.activateAnalysis(3)).toBe(true)
  expect(engine.acceptAnalysisResult(1)).toBe(false)
  expect(engine.acceptAnalysisResult(3)).toBe(true)
  expect(engine.snapshot().analysisState).toBe('idle')

  // 確認 snapshot 的 ownSourceChanges 是複本，外部無法直接污染內部狀態。
  const a3 = engine.beginAnalysis()!
  engine.armOwnSourceChanges(a3, { seek: true, rate: false })
  const snap = engine.snapshot()
  snap.ownSourceChanges!.seek = false
  expect(engine.snapshot().ownSourceChanges?.seek).toBe(true)
})
