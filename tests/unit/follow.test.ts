/* 檔案用途：驗證人物不隨鏡像換身分、歧義拒絕、60 秒前置護欄與時間裁切。所在層：純邏輯回歸。主要關聯：web/follow.js、web/follow-ui.js、web/follow-export.js。 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { validBox, matchPerson, followBox, cropAt, smoothTrack, followSize, MAX_FOLLOW_MS, validateFollowRange, followAudioSchedule } from '../../web/follow.js'
import { advanceCaptureBudget } from '../../web/timeline.js'

test('跟隨同一個移動目標，遠方旁人與重疊歧義不能直接接手', () => {
  const first = { x: .1, y: .1, width: .2, height: .7 }, next = { ...first, x: .14 }, other = { ...first, x: .7 }
  expect(matchPerson([other, next], first)).toEqual(next)
  expect(matchPerson([other], first)).toBeNull()
  expect(matchPerson([next, { ...next, x: .15 }], first)).toBeNull()
  expect(matchPerson([], first)).toBeNull()
  const selection = { x: .05, y: .05, width: .3, height: .85 }
  expect(followBox(selection, first, next).x).toBeCloseTo(.09)
  expect(followBox(selection, first, next).width).toBeCloseTo(.3)
})
test('單側輸出保留裁切比例、限制長邊並使用可編碼的偶數尺寸', () => {
  const track = { start: 0, end: 3, held: 0, samples: [{ time: 0, x: .1, y: .05, width: .25, height: .9 }] }
  expect(followSize({ videoWidth: 3840, videoHeight: 2160 } as HTMLVideoElement, track)).toEqual({ width: 632, height: 1280 })
  const small = { ...track, samples: [{ ...track.samples[0], width: .5, height: .5 }] }
  expect(followSize({ videoWidth: 320, videoHeight: 240 } as HTMLVideoElement, small)).toEqual({ width: 160, height: 120 })
})
test('裁切插值依來源秒數，seek 順序與輸出尺寸不改路徑', () => {
  const a = { time: 12, x: .05, y: .05, width: .3, height: .85 }, b = { ...a, time: 14, x: .45 }
  const track = { start: 12, end: 14, samples: [a, b], held: 0 }
  expect(cropAt(track, 13).x).toBeCloseTo(.25)
  expect(cropAt(track, 14).x).toBeCloseTo(.45)
  expect(cropAt(track, 12).x).toBeCloseTo(.05)
  expect(cropAt(track, 13).x).toBeCloseTo(.25)
  expect(validBox({ x: 2, y: -1, width: .3, height: .8 })).toEqual({ x: .7, y: 0, width: .3, height: .8 })
  expect(() => validBox({ ...a, width: 0 })).toThrow()
  expect(() => validBox({ ...a, x: NaN })).toThrow()
  const smoothed = smoothTrack([a, { ...a, time: 13, x: .25 }, b])
  expect(smoothed[1].x).toBeCloseTo(.25)
  expect(smoothed.map(p => p.time)).toEqual([12, 13, 14])
})
test('單側跟隨區間上限 60 秒（含 1ms 浮點容差）在分析前即拒絕超長與無效區間', () => {
  expect(MAX_FOLLOW_MS).toBe(60_000)
  expect(validateFollowRange(0.4, 3.4)).toBeCloseTo(3000)
  expect(validateFollowRange(10, 70)).toBe(60_000)
  expect(validateFollowRange(0, 60.0005)).toBeCloseTo(60_000.5)
  for (const [start, end] of [[0, 60.002], [10, 190], [5, 5], [5, 4], [NaN, 10], [0, Infinity]] as const) {
    expect(() => validateFollowRange(start, end)).toThrow('最多 60 秒')
  }
})
test('單側跟隨起音依 playing 時實際影片位移對齊，避免啟動延遲誤判失步', () => {
  const zero = followAudioSchedule(2.0, 5.0, 5.0, 10)!
  expect(zero.scheduleAt).toBeCloseTo(2.01)
  expect(zero.offset).toBe(0)
  expect(zero.audioStart).toBeCloseTo(2.01)
  // 影片進入 playing 時已前進 35ms，audioStart 須前移 35ms 以與 elapsed 對齊。
  const advanced = followAudioSchedule(2.5, 5.035, 5.0, 10)!
  expect(advanced.scheduleAt).toBeCloseTo(2.51)
  expect(advanced.offset).toBeCloseTo(0.035)
  expect(advanced.audioStart).toBeCloseTo(2.475)
  expect((2.51 - advanced.audioStart) * 1000).toBeCloseTo(35)
  // 影片進入 playing 時若已前進超過 100ms，須直接拒絕而非靜默丟棄開頭原音。
  expect(() => followAudioSchedule(2.5, 5.25, 5.0, 10)).toThrow('超過 100ms')
  // 影片在 playing 前若已超過片段結尾或數值異常，不呼叫越界 start。
  expect(followAudioSchedule(2.0, 15.0, 5.0, 10)).toBeNull()
  expect(followAudioSchedule(NaN, 5.0, 5.0, 10)).toBeNull()
})
test('follow-export 的 paint 閉包沿用共用 30fps 預算推進，不重用同拍點', () => {
  const source = readFileSync(new URL('../../web/follow-export.js', import.meta.url), 'utf8')
  const begin = source.indexOf('      const paint = now => {')
  const end = source.indexOf('      const watch = () => {', begin)
  expect(begin).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(begin)
  const paintCode = source.slice(begin, end)
  const captures = new Function('times', 'advanceCaptureBudget', `
    let lastCapture = -1000 / 30, current;
    const out = [];
    const context = null, video = null, track = null, mirror = false;
    const drawFollow = () => {};
    const canvasTrack = { requestFrame: () => out.push(current) };
    ${paintCode}
    for (current of times) paint(current);
    return out;
  `)([0, 0, 32.5, 33, 33.4, 100, 100, 100.1], advanceCaptureBudget)
  expect(captures).toEqual([0, 32.5, 100])
})
test('follow-export 於 record() 前後雙重取樣起音排程，避免錄影啟動耗時造成過期排程並防止未啟動 stop()', () => {
  const source = readFileSync(new URL('../../web/follow-export.js', import.meta.url), 'utf8')
  const playingAt = source.indexOf("await mediaAction(video, 'playing', () => video.play(), signal);")
  const preCheckAt = source.indexOf('if (!followAudioSchedule(sound.currentTime, video.currentTime, track.start, durationMs / 1000))')
  const recordAt = source.indexOf('recording = record(stream, undefined, undefined, { webmOnly: bounded });')
  const abortAfterRecordAt = source.indexOf('signal.throwIfAborted();', recordAt)
  const liveScheduleAt = source.indexOf('const liveSchedule = followAudioSchedule(sound.currentTime, video.currentTime, track.start, durationMs / 1000);')
  const nonBufferPostCheckAt = source.indexOf('else if (video.currentTime - track.start > 0.1)', liveScheduleAt)
  const startAt = source.indexOf('bufferSource.start(liveSchedule.scheduleAt, liveSchedule.offset);')
  expect(playingAt).toBeGreaterThan(-1)
  expect(preCheckAt).toBeGreaterThan(playingAt)
  expect(recordAt).toBeGreaterThan(preCheckAt)
  expect(abortAfterRecordAt).toBeGreaterThan(recordAt)
  expect(liveScheduleAt).toBeGreaterThan(abortAfterRecordAt)
  expect(startAt).toBeGreaterThan(liveScheduleAt)
  expect(nonBufferPostCheckAt).toBeGreaterThan(startAt)
  expect(source).toContain('if (audioStarted) bufferSource.stop();')

  // 模擬 record() 同步阻塞 75ms：重取樣後 scheduleAt 仍位於最新 sound.currentTime 之後，且 tick 100ms 護欄基準不失真。
  const blockAt75ms = followAudioSchedule(2.075, 5.075, 5.0, 10)!
  expect(blockAt75ms.scheduleAt).toBeGreaterThan(2.075)
  expect(blockAt75ms.offset).toBeCloseTo(0.075)
  expect(((2.085 - blockAt75ms.audioStart) * 1000) - ((5.075 - 5.0) * 1000)).toBeCloseTo(0)
  // 若 record() 同步阻塞達 120ms，重取樣必須直接拋錯中止，交由 finally 停止並清理 recording。
  expect(() => followAudioSchedule(2.12, 5.12, 5.0, 10)).toThrow('超過 100ms')
})
