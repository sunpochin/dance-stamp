/* 檔案用途：驗證課後快剪純規劃邊界、夾限、原片保全、demoActive 守衛、Worker 取消生命週期與 core 音訊／資源清理合約。所在層：單元測試。主要關聯：clip-trimmer.js、clip-trimmer-core.js、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { webFiles } from '../../scripts/web-assets.ts'
import { trimClipCore } from '../../web/clip-trimmer-core.js'
import {
  CLIP_BUFFER_MAX_ESTIMATED_BYTES,
  CLIP_COPY_BOUNDARY_TOLERANCE_SEC,
  MIN_CLIP_DURATION_MS,
  buildTrimmedFilename,
  chooseClipTargetMode,
  clampClipRange,
  formatClipBytes,
  guardClipTrim,
  parseClipRangeSeconds,
  planClipTrim,
  summarizeClipTrimResult,
  trimClipBlob,
  validateClipRange,
} from '../../web/clip-trimmer.js'

function createFakeEnv(hidden = false) {
  const docListeners = new Map<string, Set<EventListener>>()
  const winListeners = new Map<string, Set<EventListener>>()
  const documentRef = {
    hidden,
    addEventListener(type: string, listener: EventListener) {
      let set = docListeners.get(type)
      if (!set) {
        set = new Set()
        docListeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener(type: string, listener: EventListener) {
      docListeners.get(type)?.delete(listener)
    },
    dispatch(type: string) {
      for (const listener of [...(docListeners.get(type) ?? [])]) listener(new Event(type))
    },
    listenerCount(type: string) {
      return docListeners.get(type)?.size ?? 0
    },
  }
  const windowRef = {
    addEventListener(type: string, listener: EventListener) {
      let set = winListeners.get(type)
      if (!set) {
        set = new Set()
        winListeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener(type: string, listener: EventListener) {
      winListeners.get(type)?.delete(listener)
    },
    dispatch(type: string) {
      for (const listener of [...(winListeners.get(type) ?? [])]) listener(new Event(type))
    },
    listenerCount(type: string) {
      return winListeners.get(type)?.size ?? 0
    },
  }
  return { documentRef, windowRef }
}

function asWorker(fake: FakeWorker): Worker {
  return Object.assign(fake, {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false },
  })
}

class FakeWorker {
  onmessage: ((event: any) => void) | null = null
  onerror: ((event: any) => void) | null = null
  onmessageerror: ((event: any) => void) | null = null
  terminated = 0
  posted: any[] = []
  throwOnTerminate = false

  postMessage(message: any) {
    this.posted.push(message)
  }

  terminate() {
    this.terminated++
    if (this.throwOnTerminate) throw new Error('terminate exploded')
  }

  emitMessage(data: any, isTrusted = true, target: any = this) {
    this.onmessage?.({ data, isTrusted, target })
  }

  emitError(message: string, isTrusted = true, target: any = this) {
    let prevented = false
    this.onerror?.({ message, isTrusted, target, preventDefault() { prevented = true } })
    return prevented
  }

  emitMessageError(isTrusted = true, target: any = this) {
    this.onmessageerror?.({ isTrusted, target })
  }
}

describe('課後快剪邊界驗證與夾限', () => {
  test('validateClipRange 接受合法整數毫秒邊界與最小 500ms', () => {
    expect(validateClipRange(0, 500, 10_000)).toEqual({ startMs: 0, endMs: 500, durationMs: 500 })
    expect(validateClipRange(2_500, 22_500, 180_000)).toEqual({
      startMs: 2_500,
      endMs: 22_500,
      durationMs: 20_000,
    })
    expect(validateClipRange(0, 65_001, 65_001)).toEqual({ startMs: 0, endMs: 65_001, durationMs: 65_001 })
  })

  test('validateClipRange 嚴格拒絕越界、反序、過短、浮點與非安全值', () => {
    expect(() => validateClipRange(-1, 5_000, 10_000)).toThrow()
    expect(() => validateClipRange(0, 10_001, 10_000)).toThrow()
    expect(() => validateClipRange(5_000, 5_000, 10_000)).toThrow()
    expect(() => validateClipRange(6_000, 2_000, 10_000)).toThrow()
    expect(() => validateClipRange(1_000, 1_499, 10_000)).toThrow()
    expect(() => validateClipRange(0.5, 2_000, 10_000)).toThrow()
    expect(() => validateClipRange(0, Number.NaN, 10_000)).toThrow()
    expect(() => validateClipRange(0, Number.POSITIVE_INFINITY, 10_000)).toThrow()
    expect(() => validateClipRange(0, 400, 400)).toThrow()
    expect(() => validateClipRange(0, 500, 0)).toThrow()
    expect(() => validateClipRange(0, 500, 10_000, { minDurationMs: 0 })).toThrow()
  })

  test('clampClipRange 正確夾限越界輸入並維持最小長度', () => {
    expect(clampClipRange(-500, 25_000, 20_000)).toEqual({ startMs: 0, endMs: 20_000, durationMs: 20_000 })
    expect(clampClipRange(19_800, 20_000, 20_000)).toEqual({
      startMs: 19_500,
      endMs: 20_000,
      durationMs: MIN_CLIP_DURATION_MS,
    })
    expect(clampClipRange(10_000, 10_100, 20_000)).toEqual({
      startMs: 10_000,
      endMs: 10_500,
      durationMs: MIN_CLIP_DURATION_MS,
    })
    expect(clampClipRange(Number.NaN, Number.POSITIVE_INFINITY, 10_000)).toEqual({
      startMs: 0,
      endMs: 10_000,
      durationMs: 10_000,
    })
    expect(() => clampClipRange(0, 300, 300)).toThrow()
  })

  test('parseClipRangeSeconds 以整數毫秒比對片尾避免浮點往返誤拒', () => {
    expect(parseClipRangeSeconds('0', '65.001', 65_001)).toEqual({
      startMs: 0,
      endMs: 65_001,
      durationMs: 65_001,
    })
    expect(() => parseClipRangeSeconds('', '10', 20_000)).toThrow()
    expect(() => parseClipRangeSeconds('0', 'Infinity', 20_000)).toThrow()
    expect(() => parseClipRangeSeconds('10', '5', 20_000)).toThrow()
  })
})

describe('課後快剪規劃、守衛、摘要與匿名檔名', () => {
  test('planClipTrim 預設另存新副本、保留音訊、不猜測壓縮後大小並依 60s 切換分塊模式', () => {
    const shortPlan = planClipTrim({
      sourceDurationMs: 180_000,
      startMs: 40_000,
      endMs: 60_000,
      sourceBytes: 30_000_000,
    })
    expect(shortPlan.durationMs).toBe(20_000)
    expect(shortPlan.removedDurationMs).toBe(160_000)
    expect(shortPlan.trimmedDurationRatio).toBeCloseTo(160_000 / 180_000, 6)
    expect(shortPlan.estimatedOutputBytes).toBeNull()
    expect(shortPlan.preserveAudio).toBe(true)
    expect(shortPlan.strategy).toBe('remux-preferred')
    expect(shortPlan.targetMode).toBe('buffer')
    expect(shortPlan.withinComparisonLimit).toBe(true)
    expect(shortPlan.defaultAction).toBe('save-new-copy')
    expect(shortPlan.overwriteOriginal).toBe(false)
    expect(shortPlan.uploadAllowed).toBe(false)
    expect(shortPlan.privacy).toEqual({ localOnly: true, stripsOriginalFilename: true, aiScoring: false })
    expect(Object.isFrozen(shortPlan)).toBe(true)

    // 短秒數但高碼率 4K 等比超過 30 MiB 時仍必須切換分塊串流，避免撐爆連續 ArrayBuffer。
    expect(chooseClipTargetMode({ durationMs: 45_000, sourceDurationMs: 60_000, sourceBytes: 200 * 1024 * 1024 })).toBe('fragmented')
    expect(chooseClipTargetMode({ durationMs: 10_000, sourceDurationMs: 60_000, sourceBytes: null })).toBe('fragmented')
    expect(chooseClipTargetMode({ durationMs: 15_000, sourceDurationMs: 60_000, sourceBytes: CLIP_BUFFER_MAX_ESTIMATED_BYTES })).toBe('buffer')

    const longPlan = planClipTrim({
      sourceDurationMs: 400_000,
      startMs: 10_000,
      endMs: 320_000,
      preferRemux: false,
      sourceBytes: -5,
    })
    expect(longPlan.targetMode).toBe('fragmented')
    expect(longPlan.strategy).toBe('transcode-pts')
    expect(longPlan.withinComparisonLimit).toBe(false)
    expect(longPlan.sourceBytes).toBeNull()
  })

  test('summarizeClipTrimResult 僅使用實際 Blob bytes，誠實揭露輸出變大的情況', () => {
    const plan = planClipTrim({
      sourceDurationMs: 120_000,
      startMs: 10_000,
      endMs: 30_000,
      sourceBytes: 10_000_000,
    })
    const smaller = summarizeClipTrimResult({
      plan,
      actualBytes: 2_000_000,
      mimeType: 'video/mp4',
      preservedAudio: true,
      hadSourceAudio: true,
      elapsedMs: 1234.6,
    })
    expect(smaller.savedBytes).toBe(8_000_000)
    expect(smaller.savedRatio).toBeCloseTo(0.8, 6)
    expect(smaller.sizeIncreased).toBe(false)
    expect(smaller.filename).toBe('dance-clip.mp4')
    expect(smaller.elapsedMs).toBe(1235)
    expect(smaller.overwriteOriginal).toBe(false)

    const larger = summarizeClipTrimResult({
      plan,
      actualBytes: 12_500_000,
      mimeType: 'video/webm',
      preservedAudio: true,
      hadSourceAudio: true,
    })
    expect(larger.savedBytes).toBe(-2_500_000)
    expect(larger.savedRatio).toBeCloseTo(-0.25, 6)
    expect(larger.sizeIncreased).toBe(true)
    expect(larger.filename).toBe('dance-clip.webm')

    const noSourceBytesPlan = planClipTrim({ sourceDurationMs: 30_000, startMs: 0, endMs: 10_000 })
    const unknownSavings = summarizeClipTrimResult({
      plan: noSourceBytesPlan,
      actualBytes: 500_000,
      mimeType: 'video/quicktime',
    })
    expect(unknownSavings.savedBytes).toBeNull()
    expect(unknownSavings.savedRatio).toBeNull()
    expect(unknownSavings.filename).toBe('dance-clip.mov')
    expect(() => summarizeClipTrimResult({ plan, actualBytes: 0, mimeType: 'video/mp4' })).toThrow()
  })

  test('guardClipTrim 嚴格阻擋 demoActive、儲存未確認、執行中與缺片狀態', () => {
    expect(guardClipTrim({ storageUnconfirmed: true, demoActive: false, busy: false, sourceDurationMs: 10_000, hasSourceFile: true }).ok).toBe(false)
    const demo = guardClipTrim({ demoActive: true, storageUnconfirmed: false, busy: false, sourceDurationMs: 10_000, hasSourceFile: true })
    expect(demo.ok).toBe(false)
    if (!demo.ok) expect(demo.code).toBe('demo-active')

    const busy = guardClipTrim({ demoActive: false, busy: true, sourceDurationMs: 10_000, hasSourceFile: true })
    expect(busy.ok).toBe(false)
    if (!busy.ok) expect(busy.code).toBe('busy')

    const noSource = guardClipTrim({ demoActive: false, busy: false, sourceDurationMs: 0, hasSourceFile: false })
    expect(noSource.ok).toBe(false)
    if (!noSource.ok) expect(noSource.code).toBe('no-source')

    expect(guardClipTrim({ demoActive: false, busy: false, sourceDurationMs: 10_000, hasSourceFile: true })).toEqual({ ok: true })
  })

  test('buildTrimmedFilename 與 formatClipBytes 維持匿名與可讀格式', () => {
    expect(buildTrimmedFilename('video/mp4; codecs=avc1')).toBe('dance-clip.mp4')
    expect(buildTrimmedFilename('video/quicktime')).toBe('dance-clip.mov')
    expect(buildTrimmedFilename('video/webm')).toBe('dance-clip.webm')
    expect(buildTrimmedFilename('video/x-matroska')).toBe('dance-clip.mkv')
    expect(buildTrimmedFilename('')).toBe('dance-clip.mp4')

    expect(formatClipBytes(512)).toBe('512 B')
    expect(formatClipBytes(2048)).toBe('2.0 KiB')
    expect(formatClipBytes(2 * 1024 * 1024)).toBe('2.00 MiB')
    expect(formatClipBytes(-1)).toBe('—')
  })
})

describe('trimClipBlob Worker 生命週期與取消清理', () => {
  const basePlan = planClipTrim({
    sourceDurationMs: 20_000,
    startMs: 5_000,
    endMs: 10_000,
    sourceBytes: 1_000_000,
  })
  const sourceBlob = new Blob(['synthetic-source-bytes'], { type: 'video/mp4' })

  function validDiagnostics(size: number) {
    return {
      backend: 'local-clip-trimmer',
      strategy: 'remux-preferred',
      targetMode: 'buffer',
      plannedStartMs: basePlan.startMs,
      plannedEndMs: basePlan.endMs,
      plannedDurationMs: basePlan.durationMs,
      sourceBytes: basePlan.sourceBytes,
      hadSourceAudio: true,
      preservedAudio: true,
      output: { mime: 'video/mp4', bytes: size, targetMode: 'buffer', encodedChunks: 1 },
      memoryPolicy: { wholeFileArrayBufferAvoided: true, contiguousBufferAvoided: false, targetMode: 'buffer', peakMemoryVerified: false },
      cleanupErrors: [],
      cleanupCallsCompleted: true,
      elapsedMs: 120,
    }
  }

  test('成功接收合法結果並驗證收據、回報進度且完整卸載監聽與終止 Worker', async () => {
    const worker = new FakeWorker()
    const env = createFakeEnv(false)
    const progresses: Array<{ stage: string, fraction: number }> = []
    const pending = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      progress: info => progresses.push(info),
      createWorker: () => asWorker(worker),
      documentRef: env.documentRef,
      windowRef: env.windowRef,
    })

    const requestId = worker.posted[0].id
    // 非信任、錯 ID 或錯 target 的訊息必須被忽略，不可污染結果。
    worker.emitMessage({ id: requestId, kind: 'error', error: { message: 'spoofed' } }, false)
    worker.emitMessage({ id: 'wrong-id', kind: 'error', error: { message: 'wrong-id' } }, true)
    worker.emitMessage({ id: requestId, kind: 'error', error: { message: 'wrong-target' } }, true, {})

    worker.emitMessage({ id: requestId, kind: 'progress', stage: 'trimming', fraction: 0.5 })
    const outBlob = new Blob(['trimmed-bytes'], { type: 'video/mp4' })
    worker.emitMessage({ id: requestId, kind: 'result', blob: outBlob, diagnostics: validDiagnostics(outBlob.size) })

    const result = await pending
    expect(result.blob).toBe(outBlob)
    expect(result.summary.actualBytes).toBe(outBlob.size)
    expect(result.summary.filename).toBe('dance-clip.mp4')
    expect(progresses).toEqual([{ stage: 'trimming', fraction: 0.5 }])
    expect(worker.terminated).toBe(1)
    expect(env.documentRef.listenerCount('visibilitychange')).toBe(0)
    expect(env.windowRef.listenerCount('pagehide')).toBe(0)
  })

  test('拒絕缺少音訊保留收據或 cleanupErrors 非空的異常結果', async () => {
    const worker = new FakeWorker()
    const env = createFakeEnv(false)
    const pending = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      createWorker: () => asWorker(worker),
      documentRef: env.documentRef,
      windowRef: env.windowRef,
    })
    const outBlob = new Blob(['silent-oops'], { type: 'video/mp4' })
    const badDiag = { ...validDiagnostics(outBlob.size), preservedAudio: false }
    worker.emitMessage({ id: worker.posted[0].id, kind: 'result', blob: outBlob, diagnostics: badDiag })
    await expect(pending).rejects.toThrow('收據不完整')
    expect(worker.terminated).toBe(1)
  })

  test('AbortSignal 取消立即 terminate Worker 且忽略晚到結果', async () => {
    const worker = new FakeWorker()
    const env = createFakeEnv(false)
    const controller = new AbortController()
    const pending = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      signal: controller.signal,
      createWorker: () => asWorker(worker),
      documentRef: env.documentRef,
      windowRef: env.windowRef,
    })

    const requestId = worker.posted[0].id
    controller.abort(new DOMException('使用者按停止', 'AbortError'))
    const outBlob = new Blob(['late-blob'], { type: 'video/mp4' })
    worker.emitMessage({ id: requestId, kind: 'result', blob: outBlob, diagnostics: validDiagnostics(outBlob.size) })

    await expect(pending).rejects.toThrow('使用者按停止')
    expect(worker.terminated).toBe(1)
    expect(env.documentRef.listenerCount('visibilitychange')).toBe(0)
  })

  test('背景切換、離頁、逾時、worker error 與 terminate 錯誤皆正確清理並拒絕', async () => {
    // 離開前景立即停止
    const envHiddenStart = createFakeEnv(true)
    await expect(
      trimClipBlob({
        file: sourceBlob,
        plan: basePlan,
        createWorker: () => asWorker(new FakeWorker()),
        documentRef: envHiddenStart.documentRef,
        windowRef: envHiddenStart.windowRef,
      }),
    ).rejects.toThrow('離開前景')

    // 執行中切換背景
    const wVis = new FakeWorker()
    const envVis = createFakeEnv(false)
    const pVis = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      createWorker: () => asWorker(wVis),
      documentRef: envVis.documentRef,
      windowRef: envVis.windowRef,
    })
    envVis.documentRef.hidden = true
    envVis.documentRef.dispatch('visibilitychange')
    await expect(pVis).rejects.toThrow('離開前景')
    expect(wVis.terminated).toBe(1)

    // 執行中離頁 pagehide
    const wLeave = new FakeWorker()
    const envLeave = createFakeEnv(false)
    const pLeave = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      createWorker: () => asWorker(wLeave),
      documentRef: envLeave.documentRef,
      windowRef: envLeave.windowRef,
    })
    envLeave.windowRef.dispatch('pagehide')
    await expect(pLeave).rejects.toThrow('離開頁面')
    expect(wLeave.terminated).toBe(1)

    // Watchdog 逾時
    const wTimeout = new FakeWorker()
    const envTimeout = createFakeEnv(false)
    const pTimeout = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      watchdogMs: 25,
      createWorker: () => asWorker(wTimeout),
      documentRef: envTimeout.documentRef,
      windowRef: envTimeout.windowRef,
    })
    await expect(pTimeout).rejects.toThrow('逾時')
    expect(wTimeout.terminated).toBe(1)

    // Worker 載入／執行錯誤
    const wErr = new FakeWorker()
    const envErr = createFakeEnv(false)
    const pErr = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      createWorker: () => asWorker(wErr),
      documentRef: envErr.documentRef,
      windowRef: envErr.windowRef,
    })
    expect(wErr.emitError('codec crash')).toBe(true)
    await expect(pErr).rejects.toThrow('codec crash')
    expect(wErr.terminated).toBe(1)

    // terminate 拋例外也不得吞沒結果錯誤記錄
    const wTermFail = new FakeWorker()
    wTermFail.throwOnTerminate = true
    const envTermFail = createFakeEnv(false)
    const pTermFail = trimClipBlob({
      file: sourceBlob,
      plan: basePlan,
      createWorker: () => asWorker(wTermFail),
      documentRef: envTermFail.documentRef,
      windowRef: envTermFail.windowRef,
    })
    const outBlob = new Blob(['ok'], { type: 'video/mp4' })
    wTermFail.emitMessage({ id: wTermFail.posted[0].id, kind: 'result', blob: outBlob, diagnostics: validDiagnostics(outBlob.size) })
    await expect(pTermFail).rejects.toThrow('terminate exploded')
  })
})

describe('trimClipCore 執行引擎與資源清理合約', () => {
  function createMockDeps(overrides: Partial<{
    hasAudio: boolean,
    keepAudioOut: boolean,
    keepVideoOut: boolean,
    isValid: boolean,
    editBounds: Record<number, { start: number, end: number }>,
    executeImpl: () => Promise<void>,
    onInit: (options: any) => void,
    onCancel: () => void,
    onDispose: () => void,
    onOutputCancel: () => void,
    onOutputFormat: (options: any) => void,
    onWriteChunk: (bytes: Uint8Array) => void,
    videoRange: [number, number],
    audioRange: [number, number],
  }> = {}) {
    const events: string[] = []
    let capturedTarget: any = null
    const videoRange = overrides.videoRange ?? [0, 120]
    const audioRange = overrides.audioRange ?? [0, 120]

    class MockBlobSource {
      blob: Blob
      constructor(blob: Blob) {
        this.blob = blob
      }
    }
    class MockBufferTarget {
      buffer = new ArrayBuffer(128)
      constructor() {
        events.push('target:buffer')
        capturedTarget = this
      }
    }
    class MockAppendOnlyStreamTarget {
      stream: WritableStream<Uint8Array>
      constructor(stream: WritableStream<Uint8Array>) {
        events.push('target:fragmented')
        this.stream = stream
        capturedTarget = this
      }
    }
    class MockMp4OutputFormat {
      options: any
      constructor(options: any) {
        this.options = options
        overrides.onOutputFormat?.(options)
      }
    }
    class MockOutput {
      constructor(_opts: any) {}
      async getMimeType() { return 'video/mp4' }
      async cancel() {
        events.push('output.cancel')
        overrides.onOutputCancel?.()
      }
    }
    class MockInput {
      async getFormat() { return 'mp4' }
      async getPrimaryVideoTrack() {
        return {
          id: 1,
          getFirstTimestamp: async () => videoRange[0],
          computeDuration: async () => videoRange[1],
        }
      }
      async getPrimaryAudioTrack() {
        return overrides.hasAudio === false
          ? null
          : {
              id: 2,
              getFirstTimestamp: async () => audioRange[0],
              computeDuration: async () => audioRange[1],
            }
      }
      dispose() {
        events.push('input.dispose')
        overrides.onDispose?.()
      }
    }
    const MockConversion = {
      async init(options: any) {
        overrides.onInit?.(options)
        const utilized: any[] = []
        if (overrides.keepVideoOut !== false) utilized.push({ isVideoTrack: () => true, isAudioTrack: () => false })
        if (overrides.hasAudio !== false && overrides.keepAudioOut !== false) {
          utilized.push({ isVideoTrack: () => false, isAudioTrack: () => true })
        }
        return {
          isValid: overrides.isValid !== false,
          utilizedTracks: utilized,
          onProgress: undefined,
          async execute() {
            this.onProgress?.(0.5)
            if (overrides.executeImpl) {
              await overrides.executeImpl()
              return
            }
            if (capturedTarget instanceof MockAppendOnlyStreamTarget) {
              const writer = capturedTarget.stream.getWriter()
              await writer.write(new Uint8Array([1, 2, 3, 4]))
              await writer.close()
              overrides.onWriteChunk?.(new Uint8Array([1, 2, 3, 4]))
            }
          },
          async cancel() {
            events.push('conversion.cancel')
            overrides.onCancel?.()
          },
        }
      },
    }

    return {
      events,
      deps: {
        Input: MockInput,
        BlobSource: MockBlobSource,
        formats: ['mp4'],
        MP4: 'mp4',
        QTFF: 'qtff',
        Output: MockOutput,
        Mp4OutputFormat: MockMp4OutputFormat,
        BufferTarget: MockBufferTarget,
        AppendOnlyStreamTarget: MockAppendOnlyStreamTarget,
        Conversion: MockConversion,
        auditEdits: async () => ({ container: 'bmff', editsChecked: 0, trackBounds: overrides.editBounds ?? {} }),
      },
    }
  }

  test('優先重封裝設定、剝除 metadata 標籤且絕不呼叫原檔 arrayBuffer()', async () => {
    const file = new Blob(['synthetic-long-video'], { type: 'video/mp4' })
    let wholeArrayBufferCalls = 0
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => {
        wholeArrayBufferCalls++
        throw new Error('must not load whole file')
      },
    })

    let initOptions: any = null
    const mock = createMockDeps({ onInit: opts => { initOptions = opts } })
    const plan = planClipTrim({ sourceDurationMs: 120_000, startMs: 10_000, endMs: 30_000, sourceBytes: file.size })
    const controller = new AbortController()
    const progressEvents: Array<{ stage: string, fraction: number }> = []

    const result = await trimClipCore({ file, plan }, controller.signal, info => progressEvents.push(info), mock.deps)
    expect(wholeArrayBufferCalls).toBe(0)
    expect(initOptions.tracks).toBe('primary')
    expect(initOptions.trim).toEqual({ start: 10, end: 30 })
    expect(initOptions.copy).toEqual({
      mode: 'preferred',
      boundaryPolicy: 'expand',
      boundaryTolerance: CLIP_COPY_BOUNDARY_TOLERANCE_SEC,
    })
    expect(initOptions.tags).toEqual({ creationTime: null })
    expect(result.diagnostics.preservedAudio).toBe(true)
    expect(result.diagnostics.memoryPolicy.wholeFileArrayBufferAvoided).toBe(true)
    expect(result.diagnostics.cleanupCallsCompleted).toBe(true)
    expect(mock.events).toContain('input.dispose')
    // 前置讀取、auditEdits、軌檢、Conversion.init 與執行皆回報心跳，避免誤觸 watchdog。
    expect(progressEvents.length).toBeGreaterThanOrEqual(5)
  })

  test('超過 60 秒切換 AppendOnlyStreamTarget 分塊 fMP4，避免連續 BufferTarget 配置', async () => {
    const file = new Blob(['synthetic-longer-video'], { type: 'video/mp4' })
    let formatOptions: any = null
    const mock = createMockDeps({ onOutputFormat: opts => { formatOptions = opts } })
    const plan = planClipTrim({ sourceDurationMs: 180_000, startMs: 0, endMs: 75_000, sourceBytes: file.size })

    const result = await trimClipCore({ file, plan }, new AbortController().signal, () => {}, mock.deps)
    expect(mock.events).toContain('target:fragmented')
    expect(formatOptions).toEqual({ fastStart: 'fragmented', minimumFragmentDuration: 1 })
    expect(result.diagnostics.memoryPolicy.contiguousBufferAvoided).toBe(true)
    expect(result.blob.size).toBe(4)
  })

  test('原片有音軌卻在輸出遺失時立即拒絕，絕不靜默產出無聲片', async () => {
    const file = new Blob(['audio-video'], { type: 'video/mp4' })
    const mock = createMockDeps({ hasAudio: true, keepAudioOut: false })
    const plan = planClipTrim({ sourceDurationMs: 60_000, startMs: 0, endMs: 10_000, sourceBytes: file.size })

    await expect(
      trimClipCore({ file, plan }, new AbortController().signal, () => {}, mock.deps),
    ).rejects.toThrow('無法保留原音訊軌')
    expect(mock.events).toContain('conversion.cancel')
    expect(mock.events).toContain('input.dispose')
    expect(mock.events).toContain('output.cancel')
  })

  test('超出 edit list 邊界、未涵蓋音訊區間與取消執行時完整釋放資源，且容許尾端微幅音軌延伸', async () => {
    const file = new Blob(['edited-video'], { type: 'video/mp4' })
    const editMock = createMockDeps({ editBounds: { 1: { start: 5, end: 20 } } })
    const outPlan = planClipTrim({ sourceDurationMs: 60_000, startMs: 0, endMs: 10_000, sourceBytes: file.size })
    await expect(
      trimClipCore({ file, plan: outPlan }, new AbortController().signal, () => {}, editMock.deps),
    ).rejects.toThrow('超出原片可確認的視訊區間')
    expect(editMock.events).toContain('input.dispose')

    // 音訊 edit list 未涵蓋裁切區間時必須拒絕，不能靜默產出無聲片。
    const audioOutMock = createMockDeps({ editBounds: { 2: { start: 30, end: 60 } } })
    await expect(
      trimClipCore({ file, plan: outPlan }, new AbortController().signal, () => {}, audioOutMock.deps),
    ).rejects.toThrow('未涵蓋原音訊軌有效區間')
    expect(audioOutMock.events).toContain('input.dispose')

    // 手機錄影常見尾端音軌比視訊長 150ms：預設全段裁切不得誤拒。
    const trailingAudioMock = createMockDeps({ videoRange: [0, 29.85], audioRange: [0, 30] })
    const trailingPlan = planClipTrim({ sourceDurationMs: 30_000, startMs: 0, endMs: 30_000, sourceBytes: file.size })
    const trailingResult = await trimClipCore({ file, plan: trailingPlan }, new AbortController().signal, () => {}, trailingAudioMock.deps)
    expect(trailingResult.diagnostics.preservedAudio).toBe(true)

    const controller = new AbortController()
    const abortMock = createMockDeps({
      executeImpl: async () => {
        controller.abort(new DOMException('使用者停止裁切', 'AbortError'))
        await new Promise(resolve => setTimeout(resolve, 5))
      },
    })
    const validPlan = planClipTrim({ sourceDurationMs: 60_000, startMs: 0, endMs: 10_000, sourceBytes: file.size })
    await expect(trimClipCore({ file, plan: validPlan }, controller.signal, () => {}, abortMock.deps)).rejects.toThrow('使用者停止裁切')
    expect(abortMock.events.filter(event => event === 'output.cancel')).toHaveLength(1)
    expect(abortMock.events).toContain('conversion.cancel')
    expect(abortMock.events).toContain('input.dispose')
  })
})

describe('課後快剪靜態白名單、隱私與 DOM 可見性合約', () => {
  const root = resolve(import.meta.dir, '../..')

  test('所有新模組已納入 scripts/web-assets.ts 且不含外傳 API 或整檔 arrayBuffer()', () => {
    for (const filename of ['clip-trimmer.js', 'clip-trimmer-core.js', 'clip-trimmer-worker.js']) {
      expect(webFiles).toContain(filename)
      const source = readFileSync(resolve(root, 'web', filename), 'utf8')
      const codeOnly = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      expect(codeOnly).not.toMatch(/\.arrayBuffer\s*\(/)
      expect(codeOnly).not.toMatch(/\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket)\s*\(/)
    }
  })

  test('clip-trim-panel 獨立於 #controls／#compare／[data-deferred] 之外，且停止鈕不被 #clip-trim-controls 繼承停用', () => {
    const html = readFileSync(resolve(root, 'web/index.html'), 'utf8')
    const mainJs = readFileSync(resolve(root, 'web/main.js'), 'utf8')
    const controlsEnd = html.indexOf('</fieldset>', html.indexOf('<fieldset id="controls"'))
    const compareStart = html.indexOf('<fieldset id="compare"')
    const panelStart = html.indexOf('<details id="clip-trim-panel"')
    const panelEnd = html.indexOf('</details>', panelStart)
    const clipFieldsetStart = html.indexOf('<fieldset id="clip-trim-controls"', panelStart)
    const clipFieldsetEnd = html.indexOf('</fieldset>', clipFieldsetStart)
    const cancelIndex = html.indexOf('id="clip-trim-cancel"', panelStart)
    // #controls 內含 .segment-settings 子 fieldset，改找緊接在 #clip-trim-panel 之前的 </fieldset>。
    const controlsClose = html.lastIndexOf('</fieldset>', panelStart)
    expect(controlsClose).toBeGreaterThan(controlsEnd)
    expect(panelStart).toBeGreaterThan(controlsClose)
    expect(panelEnd).toBeLessThan(compareStart)
    expect(panelStart).toBeLessThan(compareStart)
    expect(cancelIndex).toBeGreaterThan(clipFieldsetEnd)
    expect(cancelIndex).toBeLessThan(panelEnd)
    const panelBlock = html.slice(panelStart, panelEnd)
    expect(panelBlock).not.toContain('data-deferred')
    expect(panelBlock).not.toContain('name="original"')

    // 確認切換影片筆記、刪除目前影片與載入副本後舊 VS 警示都已接線。
    const openNotesBlock = mainJs.slice(mainJs.indexOf('async function openVideoNotes('), mainJs.indexOf('$(\'open-library\').addEventListener'))
    expect(openNotesBlock).toContain('clearClipTrimResult()')
    const deleteBlock = mainJs.slice(mainJs.indexOf('if (currentVideoId && !state.data.videos.some('), mainJs.indexOf('if ((activeTakeId && !state.data.takes.some('))
    expect(deleteBlock).toContain('clearClipTrimResult()')
    const useRefBlock = mainJs.slice(mainJs.indexOf("$('clip-trim-use-reference').addEventListener"), mainJs.lastIndexOf('syncClipTrimState();'))
    expect(useRefBlock).toContain('這是上一組比較的 VS')
  })
})
