/* 檔案用途：驗證自動對拍 Worker owner 的生命週期、取消、背景防護、協議驗證與誠實拒絕訊息。所在層：隔離單元測試。主要關聯：audio-sync.js。 */
import { expect, test } from 'bun:test'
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
