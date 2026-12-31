/* 檔案用途：來源拍點、慢速倒數及 v1 備份相容回歸。所在層：純資料測試。主要關聯：beats.js、library.js。 */
import { expect, test } from 'bun:test'
import { validateBeatGrid, beatPosition, beatTimestampMs, formatBeatLabel, countInPlan, scheduleCountIn, shiftBeatGridPhase, scaleBeatGridBpm } from '../../web/beats.js'
import { newLibrary, validateBackup, parseBackup, planBackupImport } from '../../web/library.js'
import { positions } from '../../web/timeline.js'
const grid = { bpm: 120, firstBeatMs: 1250, countInBeats: 8 }
test('提示音依音訊時鐘排程、只接監聽端；已停止的音節點仍全部釋放', () => {
  const nodes: any[] = [], destination = {}
  const audio = {
    destination,
    createOscillator() {
      const node = { frequency: { value: 0 }, starts: [] as number[], stops: [] as (number | undefined)[], disconnected: false,
        connect(target: any) { node.target = target; return target }, target: undefined as any,
        start(at: number) { node.starts.push(at) }, stop(at?: number) { node.stops.push(at); if (at === undefined) throw new Error('synthetic already stopped') },
        disconnect() { node.disconnected = true } }
      nodes.push(node); return node
    },
    createGain() {
      return { gain: { values: [] as number[][], setValueAtTime(value: number, at: number) { this.values.push([value, at]) }, linearRampToValueAtTime(value: number, at: number) { this.values.push([value, at]) } },
        target: undefined as any, disconnected: false, connect(target: any) { this.target = target }, disconnect() { this.disconnected = true } }
    },
  }
  const plan = countInPlan({ ...grid, countInBeats: 4 }, 0.5)
  const cancel = scheduleCountIn(audio as unknown as BaseAudioContext, plan, 10)
  expect(nodes.map(node => node.starts)).toEqual([[10], [11], [12], [13]])
  expect(nodes.map(node => node.frequency.value)).toEqual([880, 660, 660, 660])
  for (const [index, node] of nodes.entries()) {
    expect(node.stops).toEqual([10 + index + 0.065])
    expect(node.target.target).toBe(destination)
    expect(node.target.gain.values).toEqual([[0, 10 + index], [0.12, 10 + index + 0.005], [0, 10 + index + 0.06]])
  }
  // 取消可能晚於原生 stop；仍須清掉每一拍，避免下次錄影殘留提示音。
  cancel()
  for (const node of nodes) { expect(node.disconnected).toBe(true); expect(node.target.disconnected).toBe(true); expect(node.stops).toHaveLength(2) }
})
test('八拍只跟來源時間走；三速度對應相同第一拍及八拍邊界', () => {
  expect(beatPosition(undefined, 2000)).toBeNull()
  expect(beatPosition(grid, 1249.999)).toBeNull()
  for (const rate of [0.5, 0.75, 1]) {
    const recipe = { startMs: 1250, endMs: 16250, rate, offsetMs: 200, selfDurationMs: 60000 }
    for (let i = 0; i <= 24; i++) {
      const sourceMs = positions(recipe, i * 500 / rate).referenceMs
      expect(beatPosition(grid, sourceMs)).toEqual({ eight: Math.floor(i / 8) + 1, beat: i % 8 + 1 })
      if (i) expect(beatPosition(grid, sourceMs - 0.01)?.beat).toBe((i + 7) % 8 + 1)
    }
    expect(countInPlan(grid, rate)).toEqual({ beats: 8, intervalMs: 500 / rate, durationMs: 4000 / rate })
  }
  const fractional = { ...grid, bpm: 137.5 }
  expect(beatPosition(fractional, 1250 + 8 * 60000 / 137.5)).toEqual({ eight: 2, beat: 1 })
  expect(countInPlan({ ...grid, bpm: 20 }, 0.5).durationMs).toBe(48000)
})
test('beatTimestampMs 與 formatBeatLabel 往返三速度與小數 BPM，並拒絕越界與無效輸入', () => {
  for (const bpm of [60, 120, 137.5]) {
    const testGrid = { bpm, firstBeatMs: 1250, countInBeats: 8 }
    for (const rate of [0.5, 0.75, 1]) {
      const recipe = { startMs: 1250, endMs: 25000, rate, offsetMs: 200, selfDurationMs: 60000 }
      for (let eight = 1; eight <= 3; eight++) {
        for (let beat = 1; beat <= 8; beat++) {
          const sourceMs = beatTimestampMs(testGrid, eight, beat)
          expect(sourceMs).not.toBeNull()
          if (sourceMs === null) continue
          expect(beatPosition(testGrid, sourceMs)).toEqual({ eight, beat })
          expect(formatBeatLabel(beatPosition(testGrid, sourceMs))).toBe(`8×${eight} · ${beat}`)
          if (sourceMs <= recipe.endMs) {
            const elapsedMs = (sourceMs - recipe.startMs) / rate
            expect(beatPosition(testGrid, positions(recipe, elapsedMs).referenceMs)).toEqual({ eight, beat })
          }
        }
      }
    }
  }
  // 片長邊界採半開區間 [0, durationMs)：剛好落在片尾或超過片長回傳 null。
  expect(beatTimestampMs(grid, 1, 1, 1250)).toBeNull()
  expect(beatTimestampMs(grid, 1, 1, 1251)).toBe(1250)
  expect(beatTimestampMs(grid, 2, 1, 5250)).toBeNull()
  expect(beatTimestampMs(grid, 2, 1, 5251)).toBe(5250)
  expect(beatTimestampMs(grid, 1, 1, 0)).toBeNull()
  expect(beatTimestampMs(grid, 1, 1, -100)).toBeNull()
  expect(beatTimestampMs(grid, 1, 1, NaN)).toBeNull()
  // 無效拍點設定、非正整數八拍或越界拍號皆安全回傳 null。
  expect(beatTimestampMs(undefined, 1, 1)).toBeNull()
  expect(beatTimestampMs({ bpm: 19, firstBeatMs: 0, countInBeats: 8 }, 1, 1)).toBeNull()
  expect(beatTimestampMs({ bpm: 301, firstBeatMs: 0, countInBeats: 8 }, 1, 1)).toBeNull()
  expect(beatTimestampMs({ bpm: 120, firstBeatMs: -1, countInBeats: 8 }, 1, 1)).toBeNull()
  for (const badEight of [0, -1, 1.5, NaN]) expect(beatTimestampMs(grid, badEight, 1)).toBeNull()
  for (const badBeat of [0, 9, -2, 2.5, NaN]) expect(beatTimestampMs(grid, 1, badBeat)).toBeNull()
  // formatBeatLabel 明確契約：有效位置回傳 `8×{eight} · {beat}`，null 或異常欄位回傳 null。
  expect(formatBeatLabel({ eight: 2, beat: 5 })).toBe('8×2 · 5')
  expect(formatBeatLabel(null)).toBeNull()
  expect(formatBeatLabel(undefined)).toBeNull()
  expect(formatBeatLabel({ eight: 0, beat: 1 })).toBeNull()
  expect(formatBeatLabel({ eight: 1, beat: 9 })).toBeNull()
})
test('邊界共用嚴格驗證，不把空值、文字或極端值猜成拍點', () => {
  for (const bpm of [NaN, Infinity, -1, 0, 19.99, 300.01, '120', null]) expect(() => validateBeatGrid({ ...grid, bpm }, 20000)).toThrow()
  for (const firstBeatMs of [-1, 20000, Number.MAX_SAFE_INTEGER, Infinity, 1.5, null]) expect(() => validateBeatGrid({ ...grid, firstBeatMs }, 20000)).toThrow()
  for (const countInBeats of [-1, 1, 16, '4', null]) expect(() => validateBeatGrid({ ...grid, countInBeats }, 20000)).toThrow()
  expect(() => validateBeatGrid(null, 20000)).toThrow()
  expect(validateBeatGrid({ bpm: 300, firstBeatMs: 0, countInBeats: 0 }, 1).bpm).toBe(300)
  expect(() => countInPlan({ ...grid, countInBeats: 0 }, 1)).toThrow()
  expect(() => countInPlan(grid, 2)).toThrow()
})
test('舊 v1 沒拍點仍能重讀；新 metadata 備份、重匯與衝突副本保留關聯', async () => {
  const data = newLibrary(), videoId = crypto.randomUUID(), assetId = crypto.randomUUID(), takeId = crypto.randomUUID()
  data.videos.push({ id: videoId, title: '合成拍點', durationMs: 20000, revision: 1 })
  expect(parseBackup(JSON.stringify(data)).videos[0]).not.toHaveProperty('beatGrid')
  data.videos[0].beatGrid = grid
  data.assets.push({ id: assetId, kind: 'take', byteLength: 100, mimeType: 'video/mp4' })
  data.takes.push({ id: takeId, referenceVideoId: videoId, cameraAssetId: assetId, referenceStartMs: 1250, referenceEndMs: 16250, rate: 1, state: 'ready', createdAt: new Date().toISOString(), beatGrid: { ...grid } })
  Object.assign(data.videos[0].beatGrid, { arbitraryPath: 'synthetic-only' })
  const restored = parseBackup(JSON.stringify(data))
  expect(restored.videos[0].beatGrid).toEqual({ bpm: 120, firstBeatMs: 1250, countInBeats: 8 })
  expect(restored.takes[0].beatGrid).toEqual(restored.videos[0].beatGrid)
  expect((await planBackupImport(restored, restored)).added).toBe(0)
  const incoming = structuredClone(restored); incoming.videos[0].beatGrid!.bpm = 100
  const plan = await planBackupImport(restored, incoming)
  expect(plan.data.videos.find(v => v.id === videoId)?.beatGrid?.bpm).toBe(120)
  const copy = plan.data.videos.find(v => v.id !== videoId)!
  expect(copy.beatGrid?.bpm).toBe(100)
  expect(plan.data.takes.some(t => t.referenceVideoId === copy.id && t.beatGrid?.bpm === 120)).toBe(true)
  expect((await planBackupImport(plan.data, incoming)).added).toBe(0)
  const before = JSON.stringify(restored)
  incoming.takes[0].beatGrid!.firstBeatMs = 20001
  expect(() => validateBackup(incoming)).toThrow('拍點')
  expect(JSON.stringify(restored)).toBe(before)
})
test('相位平移支援 Salsa 1↔5 對調、半拍與負偏移正規化且不修改原物件', () => {
  const base = Object.freeze({ bpm: 120, firstBeatMs: 1250, countInBeats: 8 })
  // +4 拍後原第 5 拍（3250ms）應精確轉為第 1 拍，原第 2 個八拍第 1 拍（5250ms）轉為第 5 拍。
  expect(beatPosition(base, 3250)).toEqual({ eight: 1, beat: 5 })
  expect(beatPosition(base, 5250)).toEqual({ eight: 2, beat: 1 })
  const swapped = shiftBeatGridPhase(base, 4)!
  expect(swapped).toEqual({ bpm: 120, firstBeatMs: 3250, countInBeats: 8 })
  expect(swapped).not.toBe(base)
  expect(beatPosition(swapped, 3250)).toEqual({ eight: 1, beat: 1 })
  expect(beatPosition(swapped, 5250)).toEqual({ eight: 1, beat: 5 })
  // ±1 拍、±0.5 拍與 0 拍皆不 mutate 原物件。
  expect(shiftBeatGridPhase(base, 1)?.firstBeatMs).toBe(1750)
  expect(shiftBeatGridPhase(base, -1)?.firstBeatMs).toBe(750)
  expect(shiftBeatGridPhase(base, 0.5)?.firstBeatMs).toBe(1500)
  expect(shiftBeatGridPhase(base, -0.5)?.firstBeatMs).toBe(1000)
  const zeroShift = shiftBeatGridPhase(base, 0)!
  expect(zeroShift).toEqual(base)
  expect(zeroShift).not.toBe(base)
  // 負偏移以完整 8 拍週期向後正規化至 >= 0，維持 1↔5 相位。
  const early = Object.freeze({ bpm: 120, firstBeatMs: 500, countInBeats: 4 })
  const negSwapped = shiftBeatGridPhase(early, -4)!
  expect(negSwapped.firstBeatMs).toBe(2500)
  expect(beatPosition(early, 2500)).toEqual({ eight: 1, beat: 5 })
  expect(beatPosition(negSwapped, 2500)).toEqual({ eight: 1, beat: 1 })
  expect(shiftBeatGridPhase({ bpm: 120, firstBeatMs: 100, countInBeats: 8 }, -0.5)?.firstBeatMs).toBe(3850)
  // 整除負週期與非整數 BPM 不得因浮點誤差多加一輪 8 拍或產生 -0。
  const exactNegCycle = shiftBeatGridPhase({ bpm: 130, firstBeatMs: 0, countInBeats: 8 }, -24)!
  expect(exactNegCycle.firstBeatMs).toBe(0)
  expect(Object.is(exactNegCycle.firstBeatMs, 0)).toBe(true)
  // 提供 durationMs 時，超出或等於影片長度須回傳 null。
  expect(shiftBeatGridPhase(early, -4, 2500)).toBeNull()
  expect(shiftBeatGridPhase(early, -4, 2501)?.firstBeatMs).toBe(2500)
  expect(shiftBeatGridPhase(base, 4, 3250)).toBeNull()
  expect(shiftBeatGridPhase(base, 4, 3251)?.firstBeatMs).toBe(3250)
  // 非法輸入須明確拒絕。
  for (const badOffset of [NaN, Infinity, -Infinity]) expect(() => shiftBeatGridPhase(base, badOffset)).toThrow()
  expect(() => Reflect.apply(shiftBeatGridPhase, undefined, [base, '4'])).toThrow()
  for (const badDuration of [0, -100, NaN, Infinity]) expect(() => shiftBeatGridPhase(base, 1, badDuration)).toThrow()
  expect(() => shiftBeatGridPhase({ ...base, bpm: 10 }, 1)).toThrow()
  expect(base).toEqual({ bpm: 120, firstBeatMs: 1250, countInBeats: 8 })
})
test('BPM 倍速／半速在 20–300 範圍外採 fail-closed 回傳 null 且不修改原物件', () => {
  const salsaHalf = Object.freeze({ bpm: 95, firstBeatMs: 1250, countInBeats: 8 })
  const doubled = scaleBeatGridBpm(salsaHalf, 2)!
  expect(doubled).toEqual({ bpm: 190, firstBeatMs: 1250, countInBeats: 8 })
  expect(doubled).not.toBe(salsaHalf)
  expect(salsaHalf).toEqual({ bpm: 95, firstBeatMs: 1250, countInBeats: 8 })
  // 邊界含括與超過 20..300 安全拒絕。
  expect(scaleBeatGridBpm({ bpm: 150, firstBeatMs: 0, countInBeats: 0 }, 2)?.bpm).toBe(300)
  expect(scaleBeatGridBpm({ bpm: 40, firstBeatMs: 0, countInBeats: 0 }, 0.5)?.bpm).toBe(20)
  expect(scaleBeatGridBpm({ bpm: 180, firstBeatMs: 500, countInBeats: 8 }, 2)).toBeNull()
  expect(scaleBeatGridBpm({ bpm: 30, firstBeatMs: 500, countInBeats: 8 }, 0.5)).toBeNull()
  expect(scaleBeatGridBpm({ bpm: 39.99, firstBeatMs: 0, countInBeats: 8 }, 0.5)).toBeNull()
  expect(scaleBeatGridBpm({ bpm: 150.01, firstBeatMs: 0, countInBeats: 8 }, 2)).toBeNull()
  expect(scaleBeatGridBpm({ bpm: 137.5, firstBeatMs: 100, countInBeats: 4 }, 0.5)?.bpm).toBe(68.75)
  // 非法倍率與非法 grid 處理。
  for (const badFactor of [0, -0.5, NaN, Infinity]) expect(scaleBeatGridBpm(salsaHalf, badFactor)).toBeNull()
  expect(Reflect.apply(scaleBeatGridBpm, undefined, [salsaHalf, '2'])).toBeNull()
  expect(() => scaleBeatGridBpm({ ...salsaHalf, firstBeatMs: -1 }, 2)).toThrow()
})
