/* 檔案用途：驗證自動對拍 Worker owner 的生命週期、取消、背景防護、協議驗證與誠實拒絕訊息。所在層：隔離單元測試。主要關聯：audio-sync.js。 */
import { expect, test } from 'bun:test'
import { synthesizeSalsaTrack } from '../../scripts/benchmark-audio-sync.ts'
import { TARGET_SAMPLE_RATE, alignAudioPcm, createDownsampler, createPacketTimelineFeeder, isPracticeWindowLongEnough } from '../../web/audio-sync-dsp.js'
import { REFUSAL_MESSAGES, autoSyncAudio, refusalMessage } from '../../web/audio-sync.js'

const baseRecipe = {
  startMs: 0,
  endMs: 8000,
  rate: 1,
  offsetMs: 0,
  selfDurationMs: 10000,
  referenceMirror: false,
  selfMirror: false,
}
const blob = new Blob(['synthetic'], { type: 'video/mp4' })

async function withFakeWorker(run: (instances: any[]) => Promise<void>) {
  const saved = {
    Worker: globalThis.Worker,
    document: globalThis.document,
    window: globalThis.window,
  }
  const listeners = new Map<string, Set<Function>>()
  const instances: any[] = []
  class FakeWorker {
    sent: any = null
    terminated = 0
    onmessage: ((event: any) => void) | null = null
    onerror: ((event: any) => void) | null = null
    onmessageerror: ((event: any) => void) | null = null
    constructor(public url: URL, public options: any) {
      instances.push(this)
    }
    postMessage(data: any) {
      this.sent = data
    }
    terminate() {
      this.terminated++
    }
  }
  const addListener = (type: string, fn: Function) => {
    if (!listeners.has(type)) listeners.set(type, new Set())
    listeners.get(type)!.add(fn)
  }
  const removeListener = (type: string, fn: Function) => {
    listeners.get(type)?.delete(fn)
  }
  Object.assign(globalThis, {
    Worker: FakeWorker,
    document: {
      hidden: false,
      addEventListener: addListener,
      removeEventListener: removeListener,
    },
    window: {
      addEventListener: addListener,
      removeEventListener: removeListener,
    },
  })
  try {
    await run(instances)
  } finally {
    Object.assign(globalThis, saved)
  }
}

test('七種誠實拒絕原因都有對應繁體中文提示，未知原因退回安全取消訊息', () => {
  const reasons = [
    'no-audio-track',
    'segment-too-short',
    'insufficient-onset-energy',
    'ambiguous-periodic-peaks',
    'low-correlation',
    'empty-intersection',
    'unsupported-or-cancelled',
  ] as const
  for (const reason of reasons) {
    expect(refusalMessage(reason)).toBe(REFUSAL_MESSAGES[reason])
    expect(refusalMessage(reason).length).toBeGreaterThan(10)
  }
  expect(refusalMessage('unknown-reason')).toBe(REFUSAL_MESSAGES['unsupported-or-cancelled'])
  expect(refusalMessage(null)).toBe(REFUSAL_MESSAGES['unsupported-or-cancelled'])
})

test('預先取消、離開前景與無效 Blob 絕不建立 Worker', async () => {
  await withFakeWorker(async instances => {
    const controller = new AbortController()
    controller.abort(new DOMException('cancelled', 'AbortError'))
    await expect(autoSyncAudio({ reference: blob, self: blob, recipe: baseRecipe, signal: controller.signal })).rejects.toThrow()
    expect(instances).toHaveLength(0)

    ;(globalThis.document as any).hidden = true
    await expect(autoSyncAudio({ reference: blob, self: blob, recipe: baseRecipe })).rejects.toThrow('離開前景')
    expect(instances).toHaveLength(0)
    ;(globalThis.document as any).hidden = false

    await expect(autoSyncAudio({ reference: new Blob([]), self: blob, recipe: baseRecipe })).rejects.toThrow('本機原片')
    expect(instances).toHaveLength(0)
  })
})

test('忽略偽造非 isTrusted 訊息，只在收到同一 id 真實 result 後終止 Worker 並回傳', async () => {
  await withFakeWorker(async instances => {
    const promise = autoSyncAudio({ reference: blob, self: blob, recipe: baseRecipe })
    const worker = instances[0]
    expect(worker.sent.kind).toBe('sync')

    worker.onmessage({ isTrusted: false, target: worker, data: { id: worker.sent.id, kind: 'result', result: { confident: true, offsetMs: 9999 }, diagnostics: { cleanupCallsCompleted: true, cleanupErrors: [] } } })
    expect(worker.terminated).toBe(0)

    worker.onmessage({ isTrusted: true, target: worker, data: { id: 'wrong-id', kind: 'result', result: { confident: true, offsetMs: 9999 }, diagnostics: { cleanupCallsCompleted: true, cleanupErrors: [] } } })
    expect(worker.terminated).toBe(0)

    worker.onmessage({ isTrusted: true, target: worker, data: { id: worker.sent.id, kind: 'progress', stage: 'reference', fraction: 0.5 } })
    expect(worker.terminated).toBe(0)

    worker.onmessage({
      isTrusted: true,
      target: worker,
      data: {
        id: worker.sent.id,
        kind: 'result',
        result: { confident: true, reason: null, offsetMs: 1250, correlation: 0.72, psr: 14.2, peakRatio: 2.1, secondPeak: 0.34, overlapMs: 8000, rate: 1 },
        diagnostics: { elapsedMs: 42, cleanupCallsCompleted: true, cleanupErrors: [] },
      },
    })

    const out = await promise
    expect(out.confident).toBe(true)
    expect(out.offsetMs).toBe(1250)
    expect(out.diagnostics.workerTermination.returned).toBe(true)
    expect(worker.terminated).toBe(1)
  })
})

test('取消、Worker error 與 10 秒無進展 watchdog 都會確定性終止 Worker', async () => {
  await withFakeWorker(async instances => {
    const controller = new AbortController()
    const abortedPromise = autoSyncAudio({ reference: blob, self: blob, recipe: baseRecipe, signal: controller.signal })
    const w0 = instances[0]
    controller.abort(new DOMException('stop', 'AbortError'))
    await expect(abortedPromise).rejects.toMatchObject({ name: 'AbortError' })
    expect(w0.terminated).toBe(1)

    const errorPromise = autoSyncAudio({ reference: blob, self: blob, recipe: baseRecipe })
    const w1 = instances[1]
    w1.onerror({ isTrusted: true, target: w1, message: 'worker load failed', preventDefault() {} })
    await expect(errorPromise).rejects.toMatchObject({ name: 'WorkerError', message: 'worker load failed' })
    expect(w1.terminated).toBe(1)
  })

  const savedTimers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }
  let scheduled: (() => void) | null = null
  Object.assign(globalThis, {
    setTimeout: (cb: () => void) => {
      scheduled = cb
      return 1
    },
    clearTimeout: () => {
      scheduled = null
    },
  })
  try {
    await withFakeWorker(async instances => {
      const promise = autoSyncAudio({ reference: blob, self: blob, recipe: baseRecipe })
      const w2 = instances[0]
      expect(scheduled).toBeFunction()
      scheduled!()
      await expect(promise).rejects.toMatchObject({ name: 'TimeoutError' })
      expect(w2.terminated).toBe(1)
    })
  } finally {
    Object.assign(globalThis, savedTimers)
  }
})

function makePacket(pcm: Float32Array, timestamp: number, sampleRate: number) {
  return {
    timestamp,
    sampleRate,
    numberOfChannels: 1,
    numberOfFrames: pcm.length,
    copyTo(dest: Float32Array, options: { planeIndex: number; format: 'f32-planar'; frameOffset: number; frameCount: number }) {
      dest.set(pcm.subarray(options.frameOffset, options.frameOffset + options.frameCount))
    },
  }
}

test('最短重疊門檻以練習時間計算：0.5× 與 0.75× 接受換算後達 3 秒的老師片段，自拍仍以原速計算', () => {
  expect(isPracticeWindowLongEnough(0, 2.0, 0.5)).toBe(true)
  expect(isPracticeWindowLongEnough(0, 1.49, 0.5)).toBe(false)
  expect(isPracticeWindowLongEnough(0, 2.25, 0.75)).toBe(true)
  expect(isPracticeWindowLongEnough(0, 2.24, 0.75)).toBe(false)
  expect(isPracticeWindowLongEnough(0, 3.0, 1)).toBe(true)
  expect(isPracticeWindowLongEnough(0, 2.99, 1)).toBe(false)
  expect(isPracticeWindowLongEnough(5, 5, 0.5)).toBe(false)
})

test('封包餵送器遇時間戳缺口補齊靜音保持時間軸，不靜默壓縮成錯誤高信心偏移', () => {
  const sampleRate = 48000
  const music = synthesizeSalsaTrack({ durationSec: 6, bpm: 180, seed: 4201, sampleRate })

  // 模擬 Codex #277 情境：0..0.1s 靜音後跳至 1.1s 才送出音樂封包，真偏移應為 1100ms 而非 100ms。
  const refDs = createDownsampler(sampleRate, Math.ceil(6.05 * TARGET_SAMPLE_RATE))
  refDs.push(music)
  const selfDs = createDownsampler(sampleRate, Math.ceil(8.05 * TARGET_SAMPLE_RATE))
  const feeder = createPacketTimelineFeeder({ effStartSec: 0, effEndSec: 8, sourceRate: sampleRate, downsampler: selfDs })
  expect(feeder.pushSample(makePacket(new Float32Array(Math.round(0.1 * sampleRate)), 0, sampleRate))).toEqual({ ok: true, pushedFrames: 4800 })
  expect(feeder.pushSample(makePacket(music, 1.1, sampleRate)).ok).toBe(true)
  expect(feeder.stats().filledGapFrames).toBe(Math.round(1.0 * sampleRate))

  const aligned = alignAudioPcm({ refPcm: refDs.finish(), selfPcm: selfDs.finish(), rate: 1, sampleRate: TARGET_SAMPLE_RATE })
  expect(aligned.confident).toBe(true)
  expect(Math.abs((aligned.offsetMs ?? -9999) - 1100)).toBeLessThanOrEqual(15)

  // 模擬 Codex #278 情境：0..0.5s 靜音後跳至 1.0s 才送出音樂封包，真偏移應為 1000ms 而非 500ms。
  const selfDs2 = createDownsampler(sampleRate, Math.ceil(8.05 * TARGET_SAMPLE_RATE))
  const feeder2 = createPacketTimelineFeeder({ effStartSec: 0, effEndSec: 8, sourceRate: sampleRate, downsampler: selfDs2 })
  expect(feeder2.pushSample(makePacket(new Float32Array(Math.round(0.5 * sampleRate)), 0, sampleRate)).ok).toBe(true)
  expect(feeder2.pushSample(makePacket(music, 1.0, sampleRate)).ok).toBe(true)

  const aligned2 = alignAudioPcm({ refPcm: refDs.finish(), selfPcm: selfDs2.finish(), rate: 1, sampleRate: TARGET_SAMPLE_RATE })
  expect(aligned2.confident).toBe(true)
  expect(Math.abs((aligned2.offsetMs ?? -9999) - 1000)).toBeLessThanOrEqual(15)
})

test('封包餵送器容忍 WebM 1ms 捨入抖動，但明確拒絕超過 2ms 的重疊／倒退封包與格式突變', () => {
  const sampleRate = 48000
  const music = synthesizeSalsaTrack({ durationSec: 4, bpm: 180, seed: 4202, sampleRate })
  const ds = createDownsampler(sampleRate, Math.ceil(5.05 * TARGET_SAMPLE_RATE))
  const feeder = createPacketTimelineFeeder({ effStartSec: 0, effEndSec: 5, sourceRate: sampleRate, downsampler: ds })
  // 1024 樣本 @ 48kHz = 21.333ms，以 WebM 整數毫秒時間戳模擬 ±0.5ms 抖動不應誤拒。
  const packetFrames = 1024
  for (let offset = 0; offset + packetFrames <= music.length; offset += packetFrames) {
    const roundedMsSec = Math.round(((offset / sampleRate) * 1000)) / 1000
    const res = feeder.pushSample(makePacket(music.subarray(offset, offset + packetFrames), roundedMsSec, sampleRate))
    expect(res.ok).toBe(true)
  }
  expect(feeder.stats().filledGapFrames).toBe(0)

  // 超過 2ms 的重疊／倒退封包必須拒絕。
  const dsOverlap = createDownsampler(sampleRate, Math.ceil(2.05 * TARGET_SAMPLE_RATE))
  const overlapFeeder = createPacketTimelineFeeder({ effStartSec: 0, effEndSec: 2, sourceRate: sampleRate, downsampler: dsOverlap })
  expect(overlapFeeder.pushSample(makePacket(new Float32Array(24000), 0, sampleRate)).ok).toBe(true)
  expect(overlapFeeder.pushSample(makePacket(new Float32Array(24000), 0.3, sampleRate))).toEqual({ ok: false, reason: 'unsupported-or-cancelled' })

  // 中途變更 sampleRate 必須拒絕。
  const dsRateChange = createDownsampler(sampleRate, Math.ceil(2.05 * TARGET_SAMPLE_RATE))
  const rateFeeder = createPacketTimelineFeeder({ effStartSec: 0, effEndSec: 2, sourceRate: sampleRate, downsampler: dsRateChange })
  expect(rateFeeder.pushSample(makePacket(new Float32Array(1024), 0, sampleRate)).ok).toBe(true)
  expect(rateFeeder.pushSample(makePacket(new Float32Array(1024), 1024 / sampleRate, 44100))).toEqual({ ok: false, reason: 'unsupported-or-cancelled' })
})
