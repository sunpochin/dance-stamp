/* 檔案用途：驗證自動爬坡加速練習狀態機、速度階梯、倒數緩衝與邊界防抖。所在層：純資料與狀態機單元測試。主要關聯：web/tempo-ramp.js、web/main.js。 */
import { expect, test } from 'bun:test'
import {
  DEFAULT_TEMPO_RAMP_CONFIG,
  buildTempoRampSchedule,
  computeRestPlan,
  createTempoRampState,
  describeTempoRampState,
  formatRate,
  formatTempoRampPlan,
  planRestBeatCues,
  transitionTempoRamp,
  unlockAudioForRest,
  validateTempoRampConfig,
} from '../../web/tempo-ramp.js'

test('固定增量與指定輪數模式產生精確、無浮點漂移的速度序列', () => {
  const byStep = validateTempoRampConfig({
    ...DEFAULT_TEMPO_RAMP_CONFIG,
    startRate: 0.6,
    targetRate: 1.0,
    mode: 'step',
    step: 0.1,
  })
  expect(buildTempoRampSchedule(byStep)).toEqual([0.6, 0.7, 0.8, 0.9, 1])

  // 非整除增量最後一輪必須精準收斂到目標速度，不可超過 targetRate。
  const clipped = validateTempoRampConfig({
    ...DEFAULT_TEMPO_RAMP_CONFIG,
    startRate: 0.6,
    targetRate: 1.0,
    mode: 'step',
    step: 0.15,
  })
  expect(buildTempoRampSchedule(clipped)).toEqual([0.6, 0.75, 0.9, 1])

  const byRounds = validateTempoRampConfig({
    ...DEFAULT_TEMPO_RAMP_CONFIG,
    startRate: 0.6,
    targetRate: 1.0,
    mode: 'rounds',
    rounds: 4,
  })
  expect(buildTempoRampSchedule(byRounds)).toEqual([0.6, 0.733, 0.867, 1])

  // 細微區間與相同端點必須維持三位小數精度、單調不遞減且落在 [start, target] 內。
  const narrow = validateTempoRampConfig({
    ...DEFAULT_TEMPO_RAMP_CONFIG,
    startRate: 0.251,
    targetRate: 0.252,
    mode: 'rounds',
    rounds: 3,
  })
  const narrowSchedule = buildTempoRampSchedule(narrow)
  expect(narrowSchedule).toEqual([0.251, 0.252, 0.252])
  expect(narrowSchedule.every((rate, idx) => rate >= 0.251 && rate <= 0.252 && (idx === 0 || rate >= narrowSchedule[idx - 1]))).toBe(true)

  const equalThree = validateTempoRampConfig({
    ...DEFAULT_TEMPO_RAMP_CONFIG,
    startRate: 0.255,
    targetRate: 0.255,
    mode: 'rounds',
    rounds: 3,
  })
  expect(buildTempoRampSchedule(equalThree)).toEqual([0.255, 0.255, 0.255])

  const equal = validateTempoRampConfig({
    ...DEFAULT_TEMPO_RAMP_CONFIG,
    startRate: 0.75,
    targetRate: 0.75,
    mode: 'rounds',
    rounds: 1,
  })
  expect(buildTempoRampSchedule(equal)).toEqual([0.75])

  expect(formatRate(0.6)).toBe('0.6×')
  expect(formatRate(0.75)).toBe('0.75×')
  expect(formatRate(1)).toBe('1.0×')
  expect(formatTempoRampPlan(byStep, [0.6, 0.7, 0.8, 0.9, 1])).toContain('共 5 輪：0.6× → 0.7× → 0.8× → 0.9× → 1.0×')
})

test('邊界驗證拒絕非法速度、反向區間、超上限輪數與缺少 BPM 的拍數倒數', () => {
  expect(() => validateTempoRampConfig(null)).toThrow('無效')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, startRate: 0.2 })).toThrow('起始速度')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, targetRate: 2.5 })).toThrow('目標速度')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, startRate: 1.0, targetRate: 0.6 })).toThrow('不會自動交換')
  // 端點捨入至三位小數後才驗證排序與最少輪數，擋下 0.601→0.600 與 0.600→0.601 單輪邊界。
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, startRate: 0.6005001, targetRate: 0.6004999, mode: 'rounds', rounds: 3 })).toThrow('不會自動交換')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, startRate: 0.6004999, targetRate: 0.6005001, mode: 'rounds', rounds: 1 })).toThrow('至少須為 2 輪')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, mode: 'step', step: 0 })).toThrow('增量')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, mode: 'step', step: 0.001 })).toThrow('上限 32 輪')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, mode: 'rounds', rounds: 1 })).toThrow('至少須為 2 輪')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, mode: 'rounds', rounds: 33 })).toThrow('1–32')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, restMode: 'beats', restBeats: 4 })).toThrow('BPM')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, restMode: 'beats', restBeats: 0 }, { bpm: 120 })).toThrow('倒數拍數')
  expect(() => validateTempoRampConfig({ ...DEFAULT_TEMPO_RAMP_CONFIG, restMode: 'seconds', restSeconds: 11 })).toThrow('0–10 秒')
  expect(() => computeRestPlan({ ...DEFAULT_TEMPO_RAMP_CONFIG, restMode: 'beats', restBeats: 4 }, 0.75)).toThrow('BPM')
})

test('完整生命週期涵蓋輪次前進、秒數倒數、防重複 ROUND_ENDED 與完成狀態', () => {
  let state = createTempoRampState({
    startRate: 0.6,
    targetRate: 0.9,
    mode: 'step',
    step: 0.15,
    restMode: 'seconds',
    restSeconds: 3,
  })
  expect(state.schedule).toEqual([0.6, 0.75, 0.9])
  expect(describeTempoRampState(state).progressValue).toBe(0)
  expect(describeTempoRampState(state).progressMax).toBe(3)

  // idle 時的無效事件不應改變狀態。
  expect(transitionTempoRamp(state, { type: 'ROUND_ENDED' })).toBe(state)
  expect(transitionTempoRamp(state, { type: 'PAUSE' })).toBe(state)
  expect(transitionTempoRamp(state, { type: 'RESUME' })).toBe(state)

  state = transitionTempoRamp(state, { type: 'START' })
  expect(state.phase).toBe('playing')
  expect(describeTempoRampState(state)).toMatchObject({ status: '第 1/3 輪 · 0.6×', progressValue: 0, progressMax: 3 })

  // 模擬第 1 輪結束，並連發第二次 ROUND_ENDED 驗證不會連跳兩輪。
  state = transitionTempoRamp(state, { type: 'ROUND_ENDED' })
  expect(state.phase).toBe('resting')
  expect(state.completedRounds).toBe(1)
  expect(state.nextRoundIndex).toBe(1)
  expect(state.nextRate).toBe(0.75)
  expect(transitionTempoRamp(state, { type: 'ROUND_ENDED' })).toBe(state)
  expect(describeTempoRampState(state).countdown).toBe('倒數 3 秒')

  state = transitionTempoRamp(state, { type: 'REST_TICK', remainingMs: 1400 })
  expect(describeTempoRampState(state).countdown).toBe('倒數 2 秒')
  state = transitionTempoRamp(state, { type: 'REST_TICK', remainingMs: 0 })
  expect(state.phase).toBe('playing')
  expect(state.roundIndex).toBe(1)
  expect(state.currentRate).toBe(0.75)
  expect(describeTempoRampState(state)).toMatchObject({ status: '第 2/3 輪 · 0.75×', progressValue: 1, progressMax: 3 })

  // 完成第 2 輪與倒數，進入第 3 輪 0.9× 並完成全部。
  state = transitionTempoRamp(state, { type: 'ROUND_ENDED' })
  state = transitionTempoRamp(state, { type: 'REST_TICK', remainingMs: 0 })
  expect(describeTempoRampState(state)).toMatchObject({ status: '第 3/3 輪 · 0.9×', progressValue: 2, progressMax: 3 })

  state = transitionTempoRamp(state, { type: 'ROUND_ENDED' })
  expect(state.phase).toBe('completed')
  expect(state.completedRounds).toBe(3)
  expect(describeTempoRampState(state)).toMatchObject({ status: '已完成 3/3 輪 · 最終 0.9×', progressValue: 3, progressMax: 3 })
})

test('拍數倒數依下一輪速度計算間隔，且暫停與繼續精準保留休息剩餘時間', () => {
  let state = createTempoRampState(
    {
      startRate: 0.6,
      targetRate: 1.0,
      mode: 'rounds',
      rounds: 3,
      restMode: 'beats',
      restBeats: 4,
    },
    { bpm: 120 },
  )
  // 120 BPM 下，下一輪 0.8× 的每拍為 500 / 0.8 = 625ms，4 拍共 2500ms。
  state = transitionTempoRamp(state, { type: 'START' })
  state = transitionTempoRamp(state, { type: 'ROUND_ENDED' })
  expect(state.phase).toBe('resting')
  expect(state.nextRate).toBe(0.8)
  expect(state.restBeatIntervalMs).toBeCloseTo(625, 6)
  expect(state.restDurationMs).toBeCloseTo(2500, 6)
  expect(describeTempoRampState(state).countdown).toBe('倒數 4/4 拍')

  state = transitionTempoRamp(state, { type: 'REST_TICK', remainingMs: 1200 })
  expect(state.restBeatRemaining).toBe(2)
  expect(describeTempoRampState(state).countdown).toBe('倒數 2/4 拍')

  // 休息途中暫停應記住 pausedFrom='resting' 與剩餘毫秒，繼續時無縫續數。
  state = transitionTempoRamp(state, { type: 'PAUSE' })
  expect(state.phase).toBe('paused')
  expect(state.pausedFrom).toBe('resting')
  expect(state.restRemainingMs).toBe(1200)
  expect(describeTempoRampState(state).status).toContain('已暫停（休息中）')

  state = transitionTempoRamp(state, { type: 'RESUME' })
  expect(state.phase).toBe('resting')
  expect(state.restRemainingMs).toBe(1200)
  expect(state.restBeatRemaining).toBe(2)

  // 播放途中暫停／繼續亦保留原輪次與速度。
  state = transitionTempoRamp(state, { type: 'REST_TICK', remainingMs: 0 })
  state = transitionTempoRamp(state, { type: 'PAUSE' })
  expect(state.pausedFrom).toBe('playing')
  expect(describeTempoRampState(state).status).toBe('已暫停 · 第 2/3 輪 · 0.8×')
  state = transitionTempoRamp(state, { type: 'RESUME' })
  expect(state.phase).toBe('playing')
  expect(state.currentRate).toBe(0.8)

  // 取消保留目前進度供畫面回報；重設回到第 1 輪 idle。
  const cancelled = transitionTempoRamp(state, { type: 'CANCEL' })
  expect(cancelled.phase).toBe('cancelled')
  expect(cancelled.completedRounds).toBe(1)
  expect(describeTempoRampState(cancelled).status).toContain('停在第 2/3 輪')

  const reset = transitionTempoRamp(cancelled, { type: 'RESET' })
  expect(reset.phase).toBe('idle')
  expect(reset.roundIndex).toBe(0)
  expect(reset.completedRounds).toBe(0)
  expect(reset.currentRate).toBe(0.6)
})

test('零秒緩衝直接跳入下一輪，不進入休息倒數階段', () => {
  let state = createTempoRampState({
    startRate: 0.75,
    targetRate: 1.0,
    mode: 'step',
    step: 0.25,
    restMode: 'seconds',
    restSeconds: 0,
  })
  state = transitionTempoRamp(state, { type: 'START' })
  state = transitionTempoRamp(state, { type: 'ROUND_ENDED' })
  expect(state.phase).toBe('playing')
  expect(state.roundIndex).toBe(1)
  expect(state.completedRounds).toBe(1)
  expect(state.currentRate).toBe(1)
  state = transitionTempoRamp(state, { type: 'ROUND_ENDED' })
  expect(state.phase).toBe('completed')
})

test('拍間暫停續數時保留原拍格相位與最後一拍完整間隔', () => {
  // 120 BPM * 0.8x = 625ms；剩 1562.5ms 應於延遲 312.5ms 後播 2 拍（1250、625ms）。
  expect(planRestBeatCues(1562.5, 625, 4)).toEqual({ beats: 2, firstCueDelayMs: 312.5 })
  // 剛好落在拍點上（1875ms = 3 拍）直接立即播 3 拍。
  expect(planRestBeatCues(1875, 625, 4)).toEqual({ beats: 3, firstCueDelayMs: 0 })
  // 剩不到 1 拍時不再重複補響，僅交給倒數時鐘走完尾端。
  expect(planRestBeatCues(312.5, 625, 4)).toEqual({ beats: 0, firstCueDelayMs: 0 })
})

test('audio.resume() 永久掛起時逾時退回視覺倒數，晚到完成會通知清理且支援中止', async () => {
  const controller = new AbortController()
  let lateUnlocked = 0
  let resolveResume: (() => void) | undefined
  const pendingResume = new Promise<void>(resolve => { resolveResume = resolve })
  const result = await unlockAudioForRest(() => pendingResume, {
    signal: controller.signal,
    timeoutMs: 25,
    onLateUnlock: () => { lateUnlocked += 1 },
  })
  expect(result).toBe('fallback')
  expect(lateUnlocked).toBe(0)

  // 模擬逾時後瀏覽器才解鎖 audio.resume()，必須觸發 onLateUnlock 讓呼叫端掛起閒置音訊。
  resolveResume?.()
  await pendingResume
  await Promise.resolve()
  expect(lateUnlocked).toBe(1)

  const readyResult = await unlockAudioForRest(() => Promise.resolve(), {
    signal: controller.signal,
    timeoutMs: 100,
    onLateUnlock: () => { lateUnlocked += 1 },
  })
  expect(readyResult).toBe('ready')
  expect(lateUnlocked).toBe(1)

  const aborted = new AbortController()
  aborted.abort(new DOMException('Cancelled', 'AbortError'))
  await expect(unlockAudioForRest(() => new Promise(() => {}), { signal: aborted.signal, timeoutMs: 100 })).rejects.toThrow('Cancelled')
})
