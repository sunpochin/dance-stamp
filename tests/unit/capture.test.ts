/* 檔案用途：驗證新錄影時長、錯誤提示與暫存片段完整性。所在層：媒體純邏輯測試。主要關聯：timeline.js、recorder.js、storage.js。 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { captureDuration } from '../../web/timeline.js'
import { assembleChunks, cameraError, normalizedVideo } from '../../web/recorder.js'
import { newLibrary, validateBackup } from '../../web/library.js'

test('等待期間跨過 B 仍檢查聲音狀態與原 100ms 界線', async () => {
  const main = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const source = main.match(/status\('錄影中。[^]*?(?=\n      } finally \{)/)![0]
  const completion = main.match(/info\.interrupted = signal\.aborted[^;]*;/)![0]
  // 直接跑產品迴圈；只模擬 await 期間原生影像已跨 B，防止測試複製檢查而漏掉收尾位置。
  // 暫停案刻意對齊時鐘，才能獨立驗證狀態檢查。
  for (const [state, elapsed, rejected, at, ended] of [
    ['running', 15.068, false, 15.068, false], ['running', 14.969, false, 15.068, false],
    ['running', 14.967, true, 15.068, false], ['suspended', 15.068, true, 15.068, false],
    ['running', 15.15, false, 15, true], ['suspended', 15.15, true, 15, true], ['running', 15.15, true, 15.15, false],
  ] as const) {
    const reference = { currentTime: 14.93, ended: false, paused: false }, audio = { state: 'running', currentTime: 14.93 }
    const info = { interrupted: false }
    const pending = runInNewContext(`(async () => { let captureIntegrityError; try { ${source} } finally { ${completion} } })()`, {
      reference, audio, info, value: { startMs: 0, endMs: 15_000, rate: 1 }, expectedDurationMs: 15_000, captureSource: {}, captureAudioAt: 0,
      began: 0, performance: { now: () => 0 }, signal: new AbortController().signal, status() {}, renderBeatPosition() {},
      wait: async () => { reference.currentTime = at; reference.ended = ended; audio.state = state; audio.currentTime = elapsed },
    })
    if (rejected) await expect(pending).rejects.toThrow('示範聲音中斷或不同步')
    else await expect(pending).resolves.toBeUndefined()
    expect(info.interrupted).toBe(rejected)
  }
})

test('有界供聲的 EOF 成功片仍守住未四捨五入的 ±100ms，不擋中斷保全或其他聲路', () => {
  const main = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const source = main.match(/info\.durationMs = candidate\.duration;[^]*?(?=\n              return Promise\.resolve\(\);)/)![0]
  // 直接跑提交前檢查；100.1ms 即使 metadata 四捨五入為 100，也不能因聲音時鐘有終點而冒充成功。
  for (const [duration, ended, hasSound, interrupted, rejected] of [
    [14900, true, true, false, false], [15100, true, true, false, false],
    [14899.9, true, true, false, true], [15100.1, true, true, false, true],
    [15150, false, true, false, false], [15150, true, false, false, false], [15150, true, true, true, false],
  ] as const) {
    const info = { interrupted }
    const run = () => runInNewContext(`(() => { let captureIntegrityError; ${source} return info; })()`, {
      candidate: { duration: Math.round(duration) }, self: { duration: duration / 1000 }, reference: { ended },
      captureSource: hasSound ? {} : undefined, expectedDurationMs: 15_000, info,
    })
    if (rejected) expect(run).toThrow('原片長度不符')
    else expect(run()).toBe(info)
    expect(info.interrupted).toBe(interrupted || rejected)
  }
})

test('EBML 容器依文件類型辨識 WebM 與 Matroska，補正 MIME 不更動原片 bytes', async () => {
  // 兩種容器共用 EBML magic；只看開頭四 bytes 會把 Matroska 誤叫成 WebM。
  for (const [docType, mime] of [['\x42\x82\x84webm', 'video/webm'], ['\x42\x82\x88matroska', 'video/x-matroska']]) {
    const original = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), Uint8Array.from(docType, character => character.charCodeAt(0))], { type: 'application/octet-stream' })
    const normalized = await normalizedVideo(original)
    expect(normalized.type).toBe(mime)
    expect(await normalized.arrayBuffer()).toEqual(await original.arrayBuffer())
    expect(original.type).toBe('application/octet-stream')
  }
})

test('以實際錄製時間限制 15–60 秒，三種速度共用同一邊界', () => {
  for (const rate of [0.5, 0.75, 1]) for (const duration of [15_000, 30_000, 60_000]) {
    expect(captureDuration({ startMs: 2000, endMs: 2000 + duration * rate, rate })).toBe(duration)
  }
  for (const rate of [0.5, 0.75, 1]) for (const duration of [14_000, 61_000]) {
    expect(() => captureDuration({ startMs: 0, endMs: duration * rate, rate })).toThrow()
  }
  expect(() => captureDuration({ startMs: 0, endMs: 30_000, rate: 2 })).toThrow()
})
test('只組合從零連續且容器一致的非空 chunks，拒絕後不改原件', async () => {
  const first = new Blob(['first'], { type: 'video/mp4' }), last = new Blob(['last'], { type: 'video/mp4;codecs=avc1' })
  expect(await assembleChunks([{ index: 0, blob: first }, { index: 1, blob: last }]).text()).toBe('firstlast')
  for (const rows of [[], [{ index: 1, blob: first }], [{ index: 0, blob: first }, { index: 2, blob: last }], [{ index: 0, blob: first }, { index: 0, blob: last }], [{ index: 0, blob: new Blob([]) }], [{ index: 0, blob: first }, { index: 1, blob: new Blob(['x'], { type: 'video/webm' }) }]]) expect(() => assembleChunks(rows)).toThrow()
  expect(await first.text()).toBe('first')
})
test('相機拒絕、占用、缺少後鏡頭與未知錯誤都有可重試的中文說明', () => {
  expect(cameraError({ name: 'NotAllowedError', message: 'synthetic private camera label' }, 'user').message).toContain('允許相機')
  expect(cameraError({ name: 'NotReadableError' }, 'user').message).toContain('其他程式')
  expect(cameraError({ name: 'OverconstrainedError' }, 'environment').message).toContain('後鏡頭')
  expect(cameraError({ name: 'NotFoundError' }, 'user').message).toContain('找不到')
  expect(cameraError({ name: 'unknown' }, 'user').message).toContain('重試')
})
test('錄影觀測值可往返、只接受整數毫秒並排除裝置欄位，不假定非同步事件順序', () => {
  const data = newLibrary(), videoId = crypto.randomUUID(), assetId = crypto.randomUUID()
  data.videos.push({ id: videoId, title: '合成時間對照', durationMs: 60_000, revision: 1 })
  data.assets.push({ id: assetId, kind: 'take', byteLength: 1, mimeType: 'video/mp4' })
  const captureTiming = { recorderRequestedMs: 100, recorderStartedMs: 107, referencePlayResolvedMs: 105, referenceAtPlayMs: 250 }
  data.takes.push({ id: crypto.randomUUID(), referenceVideoId: videoId, cameraAssetId: assetId, referenceStartMs: 0, referenceEndMs: 15_000, rate: 1, state: 'interrupted', createdAt: new Date().toISOString(), captureTiming })
  Object.assign(captureTiming, { deviceId: 'synthetic-only' })
  expect(validateBackup(data).takes[0].captureTiming).toEqual({ recorderRequestedMs: 100, recorderStartedMs: 107, referencePlayResolvedMs: 105, referenceAtPlayMs: 250 })
  for (const change of [{ recorderRequestedMs: -1 }, { recorderStartedMs: 1.5 }, { referencePlayResolvedMs: NaN }, { referenceAtPlayMs: 60_001 }]) {
    const bad = structuredClone(data); Object.assign(bad.takes[0].captureTiming, change); expect(() => validateBackup(bad)).toThrow()
  }
})

// 直接擷取實際產品函式執行；spy讀取次數與首錯收據，不另抄判定公式當測試。
function audioGuardHarness(initial: { state?: string; reference?: number; audio?: number; source?: boolean; startMs?: number; rate?: number; expected?: number; audioAt?: number; info?: any; output?: object; now?: number } = {}) {
  const source = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8').match(/let previousCaptureOutputTimestamp;[^]*?\n        };/)![0]
  const values = { state: 'running', reference: 0, audio: 0, ...initial }, reads: string[] = [], info = initial.info ?? {}
  const reference = { get currentTime() { reads.push('reference.currentTime'); return values.reference } }
  const audio = { get state() { reads.push('audio.state'); return values.state }, get currentTime() { reads.push('audio.currentTime'); return values.audio } }
  Object.defineProperties(audio, Object.getOwnPropertyDescriptors(initial.output ?? { baseLatency: 0, outputLatency: 0, sampleRate: 48000 }))
  const check = runInNewContext(`(() => { let captureIntegrityError; ${source} return checkCaptureAudio; })()`, {
    captureSource: initial.source === false ? undefined : {}, reference, audio, info,
    value: { startMs: initial.startMs ?? 0, rate: initial.rate ?? 1 }, captureAudioAt: initial.audioAt ?? 0, expectedDurationMs: initial.expected ?? 15000,
    performance: { now() { reads.push('postDecisionAt'); return values.now ?? 1234.5 } },
  })
  return { check, values, reads, info, audio }
}
test('錄影聲音100ms兩側邊界原樣，成功不配置packet或讀診斷時鐘', () => {
  for (const reference of [0, .1, -.1]) {
    const h = audioGuardHarness({ reference }); expect(h.check).not.toThrow()
    expect(h.reads).toEqual(['audio.state', 'reference.currentTime', 'audio.currentTime'])
    expect(Object.hasOwn(h.info, 'audioGuardFailure')).toBe(false)
  }
  for (const reference of [.100001, -.100001]) {
    const h = audioGuardHarness({ reference }); expect(h.check).toThrow('示範聲音中斷或不同步，請重新錄影。')
    expect(h.info.audioGuardFailure.reason).toBe('clock-drift')
    expect(h.info.audioGuardFailure.mappedElapsedMs).toBeCloseTo(reference * 1000, 6)
    expect(h.info.audioGuardFailure.pcmElapsedMs).toBe(0)
    expect(h.reads).toEqual(['audio.state', 'reference.currentTime', 'audio.currentTime', 'postDecisionAt', 'postDecisionAt', 'postDecisionAt'])
  }
})
test('原聲路不存在不讀state，非running短路不碰兩時鐘，packet如實null', () => {
  const none = audioGuardHarness({ source: false }); expect(none.check).not.toThrow(); expect(none.reads).toEqual([]); expect(none.info).toEqual({})
  for (const state of ['suspended', 'closed', 'interrupted']) {
    const h = audioGuardHarness({ state }); expect(h.check).toThrow('示範聲音中斷或不同步')
    expect(h.reads).toEqual(['audio.state', 'postDecisionAt', 'postDecisionAt', 'postDecisionAt'])
    expect(h.info.audioGuardFailure).toEqual({ reason: 'context-not-running', state, referenceTime: null, audioTime: null, mappedElapsedMs: null, pcmElapsedMs: null, captureAudioAt: 0, startMs: 0, rate: 1, expectedDurationMs: 15000, postDecisionAtMs: 1234.5, decisionClock: { mode: 'state-only', reason: 'context-not-running', contextTime: null, performanceTime: null, readAtMs: null, renderPcmElapsedMs: null, lowerTime: null, upperTime: null, lowerElapsedMs: null, upperElapsedMs: null }, outputObservation: { readBeforeMs: 1234.5, readAfterMs: 1234.5, timestampStatus: 'unsupported', contextTime: null, performanceTime: null, baseLatency: 0, outputLatency: 0, sampleRate: 48000, errors: [] } })
  }
})
test('守門首次原始讀值按A/速度及PCM終點保存，後次失敗不覆寫或再讀診斷時鐘', () => {
  const h = audioGuardHarness({ reference: 2.2, audio: 1.2, audioAt: 1, startMs: 2000, rate: .5 })
  expect(h.check).toThrow('示範聲音中斷或不同步'); const first = h.info.audioGuardFailure
  expect(first.referenceTime).toBe(2.2); expect(first.audioTime).toBe(1.2); expect(first.mappedElapsedMs).toBeCloseTo(400); expect(first.pcmElapsedMs).toBeCloseTo(200)
  h.values.reference = 2.4; expect(h.check).toThrow('示範聲音中斷或不同步')
  expect(h.info.audioGuardFailure).toBe(first); expect(h.reads.filter(name => name === 'postDecisionAt')).toHaveLength(3)
  const tail = audioGuardHarness({ reference: 15.1, audio: 50 }); expect(tail.check).not.toThrow(); expect(tail.info).toEqual({})
})
test('診斷不可吞原聲音錯誤，非finite讀值JSON不悄悄變null', () => {
  const broken = audioGuardHarness({ reference: .2, info: Object.defineProperty({}, 'audioGuardFailure', { get() { throw Error('synthetic diagnostic getter failure') } }) }); expect(broken.check).toThrow('示範聲音中斷或不同步')
  const nonfinite = audioGuardHarness({ reference: Infinity }); expect(nonfinite.check).toThrow('示範聲音中斷或不同步')
  expect(JSON.parse(JSON.stringify(nonfinite.info)).audioGuardFailure.referenceTime).toBe('Infinity')
  expect(JSON.parse(JSON.stringify(nonfinite.info)).audioGuardFailure.mappedElapsedMs).toBe('Infinity')
})


test('首拒絕後只讀一次原生輸出鐘並保留receiver、raw零值與舊timestamp', () => {
  const calls: string[] = []; let receiver: unknown
  const output = {
    get getOutputTimestamp() { calls.push('method'); return function(this: unknown) { receiver = this; calls.push('call'); return { get contextTime() { calls.push('contextTime'); return 0 }, get performanceTime() { calls.push('performanceTime'); return 1 } } } },
    get baseLatency() { calls.push('baseLatency'); return 0 },
    get outputLatency() { calls.push('outputLatency'); return .12 },
    get sampleRate() { calls.push('sampleRate'); return 48000 },
  }
  const h = audioGuardHarness({ state: 'suspended', output })
  expect(h.check).toThrow('示範聲音中斷或不同步')
  expect(receiver).toBe(h.audio)
  expect(calls).toEqual(['method', 'call', 'contextTime', 'performanceTime', 'baseLatency', 'outputLatency', 'sampleRate'])
  expect(h.info.audioGuardFailure.outputObservation).toEqual({ readBeforeMs: 1234.5, readAfterMs: 1234.5, timestampStatus: 'returned', contextTime: 0, performanceTime: 1, baseLatency: 0, outputLatency: .12, sampleRate: 48000, errors: [] })
  const first = h.info.audioGuardFailure; expect(h.check).toThrow('示範聲音中斷或不同步'); expect(h.info.audioGuardFailure).toBe(first); expect(calls).toHaveLength(7)
})
test('未提供輸出API或getter失敗如實記錄，不能遮原拒絕或補造時鐘', () => {
  const unsupported = audioGuardHarness({ reference: .2, output: {} })
  expect(unsupported.check).toThrow('示範聲音中斷或不同步')
  expect(unsupported.info.audioGuardFailure.outputObservation).toEqual({ readBeforeMs: 1234.5, readAfterMs: 1234.5, timestampStatus: 'unsupported', contextTime: null, performanceTime: null, baseLatency: null, outputLatency: null, sampleRate: null, errors: ['baseLatency:unsupported', 'outputLatency:unsupported', 'sampleRate:unsupported'] })
  const broken = audioGuardHarness({ state: 'suspended', output: {
    getOutputTimestamp() { throw new Error('synthetic private diagnostic detail') },
    get baseLatency() { throw new Error('synthetic private diagnostic detail') }, outputLatency: 0, sampleRate: Infinity,
  } })
  expect(broken.check).toThrow('示範聲音中斷或不同步')
  expect(broken.reads).not.toContain('reference.currentTime'); expect(broken.reads).not.toContain('audio.currentTime')
  const observation = broken.info.audioGuardFailure.outputObservation
  expect(observation.timestampStatus).toBe('error'); expect(observation.contextTime).toBe(null); expect(observation.performanceTime).toBe(null)
  expect(observation.baseLatency).toBe(null); expect(observation.outputLatency).toBe(0); expect(observation.sampleRate).toBe('Infinity')
  expect(observation.errors).toEqual(['getOutputTimestamp:Error', 'baseLatency:Error'])
  expect(JSON.stringify(observation)).not.toContain('private diagnostic detail')
})
test('成功不配置拒絕診斷，無聲路完全不碰輸出API', () => {
  const output = { get getOutputTimestamp() { throw new Error('must not read') }, get baseLatency() { throw new Error('must not read') } }
  for (const initial of [{ reference: .1, output }, { source: false, output }]) {
    const h = audioGuardHarness(initial); expect(h.check).not.toThrow(); expect(h.info).toEqual({})
    expect(h.reads).not.toContain('postDecisionAt')
  }
})

test('原生timestamp全零也保留原值，不以不可用判斷改寫成null', () => {
  const h = audioGuardHarness({ state: 'suspended', output: { getOutputTimestamp() { return { contextTime: 0, performanceTime: 0 } }, baseLatency: 0, outputLatency: 0, sampleRate: 48000 } })
  expect(h.check).toThrow('示範聲音中斷或不同步')
  expect(h.info.audioGuardFailure.outputObservation.timestampStatus).toBe('returned')
  expect(h.info.audioGuardFailure.outputObservation.contextTime).toBe(0)
  expect(h.info.audioGuardFailure.outputObservation.performanceTime).toBe(0)
})


// 執行產品guard；兩端必須各自守100ms，不以抄公式的鏡像測試或放寬門檻代替。
test('88b原始render跨100而原生模型區間兩端未跨，保留讀序與receiver', () => {
  let receiver: unknown, calls = 0
  const h = audioGuardHarness({ reference: .005021, audio: 6.421333333333333, audioAt: 6.303333333333333, rate: .5, now: 12308.1,
    output: { getOutputTimestamp() { receiver = this; calls++; return { contextTime: 6.403394, performanceTime: 12305.7 } } } })
  expect(h.check).not.toThrow(); expect(h.info).toEqual({}); expect(receiver).toBe(h.audio); expect(calls).toBe(1)
  expect(h.reads).toEqual(['audio.state', 'reference.currentTime', 'audio.currentTime', 'postDecisionAt'])
  const legacy = audioGuardHarness({ reference: .005021, audio: 6.421333333333333, audioAt: 6.303333333333333, rate: .5, output: {} })
  expect(legacy.check).toThrow('示範聲音中斷或不同步'); expect(legacy.info.audioGuardFailure.pcmElapsedMs).toBeCloseTo(118)
})
test('模型兩端各守正負100ms與100.001ms，任一端超限仍拒絕', () => {
  // now==performanceTime讓兩端重合；整數秒先除1000，避免測試資料自造的浮點100邊界誤差。
  for (const [reference, contextTime, rejected] of [[0, .1, false], [0, .100001, true], [.1, 0, false], [.100001, 0, true]] as const) {
    const h = audioGuardHarness({ reference, audio: .2, now: 1000, output: { getOutputTimestamp() { return { contextTime, performanceTime: 1000 } } } })
    if (rejected) expect(h.check).toThrow('示範聲音中斷或不同步'); else expect(h.check).not.toThrow()
  }
  for (const [reference, now, rejected] of [[0, 1100, false], [0, 1100.001, true], [.1, 1100, false], [.100001, 1100, true]] as const) {
    const h = audioGuardHarness({ reference, audio: .2, now, output: { getOutputTimestamp() { return { contextTime: 0, performanceTime: 1000 } } } })
    if (rejected) expect(h.check).toThrow('示範聲音中斷或不同步'); else expect(h.check).not.toThrow()
  }
  // 下端落後超100，或上端超前超100，各自都必須拒；不能只看靠近reference那一端。
  for (const [reference, pair, now] of [[.15, {contextTime: .04, performanceTime: 1000}, 1100], [0, {contextTime: .01, performanceTime: 1000}, 1100]] as const) {
    const h = audioGuardHarness({ reference, audio: .2, now, output: { getOutputTimestamp() { return pair } } })
    expect(h.check).toThrow('示範聲音中斷或不同步'); expect(h.info.audioGuardFailure.decisionClock.mode).toBe('presentation-interval')
  }
})
test('固定pair但render與reference同步前進的已知反例不再誤過', () => {
  const h = audioGuardHarness({ reference: .02, audio: .05, now: 1000, output: { getOutputTimestamp() { return { contextTime: .02, performanceTime: 1000 } } } })
  expect(h.check).not.toThrow()
  h.values.reference = .22; h.values.audio = .25; h.values.now = 1200
  expect(h.check).toThrow('示範聲音中斷或不同步')
  expect(h.info.audioGuardFailure.decisionClock.mode).toBe('presentation-interval')
  expect(h.info.audioGuardFailure.decisionClock.lowerElapsedMs).toBe(20); expect(h.info.audioGuardFailure.decisionClock.upperElapsedMs).toBe(220)
  expect(h.info.audioGuardFailure.decisionClock.renderPcmElapsedMs).toBe(250)
})
test('同pair與單分量相等可合法，只有嚴格回退／失效在有效後拒絕且不降回render', () => {
  for (const next of [{ contextTime: .02, performanceTime: 1000 }, {contextTime: .03, performanceTime: 1000}, {contextTime: .02, performanceTime: 1010}]) {
    let pair = { contextTime: .02, performanceTime: 1000 }
    const h = audioGuardHarness({ reference: .03, audio: .05, now: 1010, output: { getOutputTimestamp() { return pair } } })
    expect(h.check).not.toThrow(); pair = next; expect(h.check).not.toThrow()
  }
  for (const next of [undefined, null, {contextTime: .01, performanceTime: 1000}, {contextTime: .02, performanceTime: 999}, {contextTime: 0, performanceTime: 0}, {contextTime: NaN, performanceTime: 1000}, {contextTime: .02, performanceTime: 2000}, {contextTime: .2, performanceTime: 1000}]) {
    let pair: any = { contextTime: .02, performanceTime: 1000 }
    const output: any = { getOutputTimestamp() { return pair } }
    const h = audioGuardHarness({ reference: .03, audio: .05, now: 1010, output })
    expect(h.check).not.toThrow(); pair = next
    expect(h.check).toThrow('示範聲音中斷或不同步')
    expect(h.info.audioGuardFailure.reason).toBe('output-clock-unconfirmed'); expect(h.info.audioGuardFailure.decisionClock.mode).toBe('presentation-unconfirmed'); expect(h.info.audioGuardFailure.pcmElapsedMs).toBe(null)
    // 曾有效的歷史不能被失效清空；即使下一次方法消失，也不能變回從未支援的相容路徑。
    Object.defineProperty(h.audio, 'getOutputTimestamp', { value: undefined, configurable: true })
    expect(h.check).toThrow('示範聲音中斷或不同步')
  }
})
test('首unsupported throw 全零 nonfinite future只有從未有效時回原render，state短路優先', () => {
  for (const output of [{}, { getOutputTimestamp() { throw Error('synthetic') } },
    ...[{contextTime: 0, performanceTime: 0}, {contextTime: NaN, performanceTime: 1000}, {contextTime: .1, performanceTime: Infinity}, {contextTime: .1, performanceTime: 1001}, {contextTime: .3, performanceTime: 1000}, {contextTime: -.1, performanceTime: 1000}].map(pair => ({ getOutputTimestamp() { return pair } })),
  ]) {
    const h = audioGuardHarness({ reference: 0, audio: .2, now: 1000, output }); expect(h.check).toThrow('示範聲音中斷或不同步')
    expect(h.info.audioGuardFailure.decisionClock.mode).toBe('render-fallback'); expect(h.info.audioGuardFailure.pcmElapsedMs).toBe(200)
    const aligned = audioGuardHarness({ reference: .2, audio: .2, now: 1000, output }); expect(aligned.check).not.toThrow()
  }
  const stopped = audioGuardHarness({ state: 'suspended', output: { getOutputTimestamp() { throw Error('postdecision only') } } })
  expect(stopped.check).toThrow('示範聲音中斷或不同步'); expect(stopped.info.audioGuardFailure.decisionClock.mode).toBe('state-only')
  expect(stopped.reads).not.toContain('reference.currentTime'); expect(stopped.reads).not.toContain('audio.currentTime')
})
test('排程前兩端為0、尾段cap原expected、upper不超render且不sort逆區間', () => {
  for (const options of [
    { reference: 0, audio: 5.005, audioAt: 5.01, expected: 15000, pair: { contextTime: 5, performanceTime: 1000 }, now: 1000 },
    { reference: .1, audio: .1, audioAt: 0, expected: 15000, pair: { contextTime: .09, performanceTime: 900 }, now: 1000 },
    { reference: 15.1, audio: 20, audioAt: 0, expected: 15000, pair: { contextTime: 19, performanceTime: 1000 }, now: 1000 },
  ]) { const h = audioGuardHarness({ ...options, output: { getOutputTimestamp() { return options.pair } } }); expect(h.check).not.toThrow() }
  const invalid = audioGuardHarness({ reference: .2, audio: .2, now: 1000, output: { getOutputTimestamp() { return {contextTime: .3, performanceTime: 1000} } } })
  expect(invalid.check).not.toThrow() // 從未有效，所以原render相容；不把逆序資料sort成有效區間。
})
test('真正判定packet不拿事後API值冒充，首packet保持且每次新capture歷史重置', () => {
  let calls = 0
  const output = { getOutputTimestamp() { calls++; return { contextTime: calls === 1 ? .12 : .18, performanceTime: 1000 } } }
  const h = audioGuardHarness({ reference: .005, audio: .2, now: 1000, output })
  expect(h.check).toThrow('示範聲音中斷或不同步')
  const first = h.info.audioGuardFailure
  expect(first.pcmElapsedMs).toBe(120); expect(first.decisionClock.lowerElapsedMs).toBe(120); expect(first.decisionClock.upperElapsedMs).toBe(120); expect(first.outputObservation.contextTime).toBe(.18)
  expect(h.check).toThrow('示範聲音中斷或不同步'); expect(h.info.audioGuardFailure).toBe(first)
  const fresh = audioGuardHarness({ reference: .02, audio: .05, now: 1000, output: { getOutputTimestamp() { return {contextTime: .02, performanceTime: 1000} } } })
  expect(fresh.check).not.toThrow()
})

test('有界供聲等待示範首格真正推進後才以來源偏移啟動，吸收冷啟播延遲且停滯逾時不建節點', async () => {
  const main = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const startup = main.match(/const began = performance\.now\(\);\n        if \(captureBuffer\) \{[^]*?(?=\n        status\('錄影中。)/)![0]
  const { presentedFrame } = await import('../../web/recorder.js')
  const starts: number[][] = []
  let frameCb: ((now: number, meta: any) => void) | undefined, nodesCreated = 0
  const reference: any = {
    currentTime: 2, volume: 0.8, ended: false,
    play() { return Promise.resolve() },
    requestVideoFrameCallback(cb: any) { frameCb = cb; return 1 },
    cancelVideoFrameCallback() { frameCb = undefined },
  }
  const audio: any = {
    state: 'running', currentTime: 6.0, destination: {},
    createBufferSource() {
      nodesCreated++
      return { playbackRate: { value: 1 }, buffer: null, connect() { return audio.createGain() }, start(...args: number[]) { starts.push(args) } }
    },
    createGain() { return { gain: { value: 1 }, connect() { return audio.destination } } },
  }
  const info: any = {}
  const pending = runInNewContext(`(async () => { let captureSource, captureGain, captureAudioAt = NaN, captureIntegrityError; ${startup}; return { captureSource, captureAudioAt, info }; })()`, {
    performance: { now: () => 12416 }, captureBuffer: { duration: 7.5 }, presentedFrame, reference, audio, info,
    value: { startMs: 2000, rate: 0.5 }, signal: new AbortController().signal, AbortController, setTimeout, clearTimeout, Error, Math, Promise,
  })
  await Promise.resolve()
  // 冷啟播 play() 已 resolve 但 currentTime 仍停在 A、或收到不符本輪容差的舊影格時，不得提前建節點偷跑聲音。
  expect(nodesCreated).toBe(0)
  frameCb!(12260, { mediaTime: 2.0 })
  expect(nodesCreated).toBe(0)
  reference.currentTime = 2.005; frameCb!(12290, { mediaTime: 2.2 })
  expect(nodesCreated).toBe(0)
  // 模擬 170ms 後視訊真正推進至 2.015s（練習時間 30ms），此時 audio.currentTime 已走到 6.17s。
  audio.currentTime = 6.17; reference.currentTime = 2.015; frameCb!(12416, { mediaTime: 2.015 })
  const started = await pending
  expect(nodesCreated).toBe(1)
  expect(starts).toHaveLength(1)
  expect(starts[0][0]).toBeCloseTo(6.18, 6)
  expect(starts[0][1]).toBeCloseTo(0.015, 6)
  expect(started.captureAudioAt).toBeCloseTo(6.15, 6)
  expect(started.info.referenceAtPlayMs).toBe(2015)
  // 隨即進入正式 100ms 輸出鐘守門（對應 CI 41688456155 的 17ms output lag），兩端均落在容差內。
  const guard = audioGuardHarness({
    reference: 2.015154, audio: 6.187333, audioAt: started.captureAudioAt, startMs: 2000, rate: 0.5, now: 12446.5,
    output: { getOutputTimestamp: () => ({ contextTime: 6.170225, performanceTime: 12445.2 }) },
  })
  expect(guard.check).not.toThrow()

  // 首格送達時若示範已依播放速度前進超過 100ms（含半速 0.051s→102ms 與 0.3s→600ms），須於建節點前拒絕並設定 captureIntegrityError。
  for (const [atSec, shouldReject] of [[2.05, false], [2.051, true], [2.3, true]] as const) {
    let checkedNodes = 0, cb: ((now: number, meta: any) => void) | undefined
    const ref: any = {
      currentTime: 2, volume: 0.8, ended: false, play: () => Promise.resolve(),
      requestVideoFrameCallback(fn: any) { cb = fn; return 1 }, cancelVideoFrameCallback() {},
    }
    const localInfo: any = {}
    const run = runInNewContext(`(async () => { let captureSource, captureGain, captureAudioAt = NaN, captureIntegrityError; try { ${startup}; return { captureIntegrityError }; } catch (e) { return { error: e, captureIntegrityError }; } })()`, {
      performance: { now: () => 12416 }, captureBuffer: { duration: 7.5 }, presentedFrame, reference: ref,
      audio: {
        state: 'running', currentTime: 6.0, destination: {},
        createBufferSource() { checkedNodes++; return { playbackRate: { value: 1 }, buffer: null, connect() { return this }, start() {} } },
        createGain() { return { gain: { value: 1 }, connect() {} } },
      },
      info: localInfo, value: { startMs: 2000, rate: 0.5 }, signal: new AbortController().signal, AbortController, setTimeout, clearTimeout, Error, Math, Promise,
    })
    await Promise.resolve()
    ref.currentTime = atSec; cb!(12416, { mediaTime: atSec })
    const out = await run
    if (shouldReject) {
      expect(out.error?.message).toContain('示範聲音中斷或不同步')
      expect(out.captureIntegrityError).toBe(out.error)
      expect(checkedNodes).toBe(0)
    } else {
      expect(out.error).toBeUndefined()
      expect(out.captureIntegrityError).toBeUndefined()
      expect(checkedNodes).toBe(1)
    }
  }

  // 畫面完全卡死超過 2000ms 時誠實拒絕，不殘留未 start 的 BufferSource。
  let stalledNodes = 0, timeoutFn: (() => void) | undefined
  const stalledRef: any = {
    currentTime: 0, volume: 1, ended: false, play: () => Promise.resolve(),
    requestVideoFrameCallback() { return 7 }, cancelVideoFrameCallback() {},
  }
  const stalledPending = runInNewContext(`(async () => { let captureSource, captureGain, captureAudioAt = NaN, captureIntegrityError; ${startup}; })()`, {
    performance: { now: () => 1000 }, captureBuffer: { duration: 7.5 }, presentedFrame, reference: stalledRef,
    audio: { ...audio, createBufferSource() { stalledNodes++; return {} } }, info: {},
    value: { startMs: 0, rate: 0.5 }, signal: new AbortController().signal, AbortController,
    setTimeout: (fn: () => void, ms: number) => { if (ms === 2000) timeoutFn = fn; return 99 }, clearTimeout() {}, Error, Math, Promise,
  })
  await Promise.resolve(); timeoutFn!()
  await expect(stalledPending).rejects.toThrow('示範畫面啟動逾時')
  expect(stalledNodes).toBe(0)

  // 有 rAF 時不必等半速下一張 67–133ms 的 rVFC 影格才供聲；時鐘剛推進即解除等待並撤銷尚未觸發的 rVFC，停滯與超限仍拒絕。
  let rafIdSeq = 0
  const rafQueue = new Map<number, () => void>(), cancelledRaf: number[] = []
  let cancelledRvfc = 0
  const rafRef: any = {
    currentTime: 2, volume: 0.8, ended: false,
    play() { return Promise.resolve() },
    requestVideoFrameCallback() { return 42 },
    cancelVideoFrameCallback(id: number) { if (id === 42) cancelledRvfc++ },
  }
  const rafStarts: number[][] = []
  const rafInfo: any = {}
  const rafPending = runInNewContext(`(async () => { let captureSource, captureGain, captureAudioAt = NaN, captureIntegrityError; ${startup}; return { captureAudioAt, info }; })()`, {
    performance: { now: () => 12300 }, captureBuffer: { duration: 7.5 }, presentedFrame, reference: rafRef,
    audio: {
      state: 'running', currentTime: 6.0, destination: {},
      createBufferSource() { return { playbackRate: { value: 1 }, buffer: null, connect() { return this }, start(...args: number[]) { rafStarts.push(args) } } },
      createGain() { return { gain: { value: 1 }, connect() { return {} } } },
    },
    info: rafInfo, value: { startMs: 2000, rate: 0.5 }, signal: new AbortController().signal,
    requestAnimationFrame(cb: () => void) { const id = ++rafIdSeq; rafQueue.set(id, cb); return id },
    cancelAnimationFrame(id: number) { cancelledRaf.push(id); rafQueue.delete(id) },
    AbortController, setTimeout, clearTimeout, Error, DOMException, Math, Promise,
  })
  await Promise.resolve()
  const firstTick = rafQueue.get(1)!; rafQueue.delete(1); firstTick()
  expect(rafQueue.size).toBe(1)
  expect(rafStarts).toHaveLength(0)
  rafRef.currentTime = 2.005
  const secondTick = rafQueue.get(2)!; rafQueue.delete(2); secondTick()
  const rafOut = await rafPending
  expect(cancelledRvfc).toBe(1)
  expect(rafStarts).toHaveLength(1)
  expect(rafStarts[0][1]).toBeCloseTo(0.005, 6)
  expect(rafOut.info.referenceAtPlayMs).toBe(2005)

  // rAF 模式下若時鐘超過 2000ms 仍停滯，必須取消 rAF 並誠實逾時；若一口氣跳過 >100ms 練習時間仍拒絕建節點。
  const rafStallQueue = new Map<number, () => void>(), rafStallCancelled: number[] = []
  let rafTimeoutFn: (() => void) | undefined
  const rafStallPending = runInNewContext(`(async () => { let captureSource, captureGain, captureAudioAt = NaN, captureIntegrityError; ${startup}; })()`, {
    performance: { now: () => 1000 }, captureBuffer: { duration: 7.5 }, presentedFrame,
    reference: { currentTime: 0, volume: 1, ended: false, play: () => Promise.resolve(), requestVideoFrameCallback() { return 7 }, cancelVideoFrameCallback() {} },
    audio: { ...audio, createBufferSource() { throw new Error('must not create node on timeout') } },
    info: {}, value: { startMs: 0, rate: 0.5 }, signal: new AbortController().signal,
    requestAnimationFrame(cb: () => void) { rafStallQueue.set(1, cb); return 1 },
    cancelAnimationFrame(id: number) { rafStallCancelled.push(id); rafStallQueue.delete(id) },
    AbortController, setTimeout: (fn: () => void, ms: number) => { if (ms === 2000) rafTimeoutFn = fn; return 99 }, clearTimeout() {}, Error, DOMException, Math, Promise,
  })
  await Promise.resolve(); rafTimeoutFn!()
  await expect(rafStallPending).rejects.toThrow('示範畫面啟動逾時')
  expect(rafStallCancelled).toEqual([1])

  // 無有界供聲（Chrome 或靜音示範）維持直接 play()，不呼叫 presentedFrame。
  let directPlayed = 0
  await runInNewContext(`(async () => { let captureSource, captureGain, captureAudioAt = NaN, captureIntegrityError; ${startup}; })()`, {
    performance: { now: () => 500 }, captureBuffer: undefined,
    presentedFrame() { throw new Error('must not await presentedFrame without captureBuffer') },
    reference: { currentTime: 0, play() { directPlayed++; return Promise.resolve() } }, audio: {}, info: {},
    value: { startMs: 0, rate: 1 }, signal: new AbortController().signal, AbortController, setTimeout, clearTimeout, Error, Math, Promise,
  })
  expect(directPlayed).toBe(1)
})
