/* 檔案用途：窮舉操作生命週期純狀態機轉移矩陣、世代號防護、錯誤分類、焦點判定與練習區間驗證。所在層：純邏輯單元測試。主要關聯：web/operation-lifecycle.js、web/main.js。 */
import { expect, test } from 'bun:test'
import {
  OPERATION_STATES,
  classifyOperationFailure,
  createOperationMachine,
  isOperationActive,
  parsePracticeRange,
  shouldRestoreOperationFocus,
  transitionOperation,
  type OperationErrorCode,
  type OperationEvent,
  type OperationMachineState,
  type OperationState,
} from '../../web/operation-lifecycle.js'

function stateSnapshot(state: OperationState): OperationMachineState {
  if (state === 'idle') return createOperationMachine()
  const queued = transitionOperation(createOperationMachine(), { type: 'enqueue' }).snapshot
  if (state === 'queued') return queued
  if (state === 'running') {
    return transitionOperation(queued, { type: 'start', generation: queued.generation }).snapshot
  }
  if (state === 'cancelling') {
    return transitionOperation(queued, { type: 'cancel', generation: queued.generation }).snapshot
  }
  if (state === 'failed') {
    return transitionOperation(queued, { type: 'fail', generation: queued.generation, errorCode: 'operation-failed' }).snapshot
  }
  if (state === 'unconfirmed') {
    return transitionOperation(queued, { type: 'fail', generation: queued.generation, errorCode: 'storage-unconfirmed' }).snapshot
  }
  const running = transitionOperation(queued, { type: 'start', generation: queued.generation }).snapshot
  return transitionOperation(running, { type: 'complete', generation: running.generation }).snapshot
}

test('窮舉 7 狀態 × 全部合法／非法事件轉移矩陣（含單一 owner 與不變性）', () => {
  const expected: Record<OperationState, Record<string, OperationState | null>> = {
    idle: { enqueue: 'queued', start: null, cancel: null, fail: null, 'fail-unconfirmed': null, complete: null, reset: null },
    queued: { enqueue: null, start: 'running', cancel: 'cancelling', fail: 'failed', 'fail-unconfirmed': 'unconfirmed', complete: null, reset: null },
    running: { enqueue: null, start: null, cancel: 'cancelling', fail: 'failed', 'fail-unconfirmed': 'unconfirmed', complete: 'completed', reset: null },
    cancelling: { enqueue: null, start: null, cancel: null, fail: 'failed', 'fail-unconfirmed': 'unconfirmed', complete: 'completed', reset: 'idle' },
    failed: { enqueue: null, start: null, cancel: null, fail: null, 'fail-unconfirmed': null, complete: null, reset: 'idle' },
    unconfirmed: { enqueue: null, start: null, cancel: null, fail: null, 'fail-unconfirmed': null, complete: null, reset: 'idle' },
    completed: { enqueue: null, start: null, cancel: null, fail: null, 'fail-unconfirmed': null, complete: null, reset: 'idle' },
  }

  for (const state of OPERATION_STATES) {
    const base = stateSnapshot(state)
    expect(isOperationActive(base)).toBe(state !== 'idle')
    const events: Array<[string, OperationEvent]> = [
      ['enqueue', { type: 'enqueue' }],
      ['start', { type: 'start', generation: base.generation }],
      ['cancel', { type: 'cancel', generation: base.generation }],
      ['fail', { type: 'fail', generation: base.generation, errorCode: 'operation-failed' }],
      ['fail-unconfirmed', { type: 'fail', generation: base.generation, errorCode: 'storage-unconfirmed' }],
      ['complete', { type: 'complete', generation: base.generation }],
      ['reset', { type: 'reset', generation: base.generation }],
    ]
    for (const [label, event] of events) {
      const result = transitionOperation(base, event)
      const target = expected[state][label]
      if (target === null) {
        expect(result.accepted).toBe(false)
        expect(result.snapshot).toBe(base)
      } else {
        expect(result.accepted).toBe(true)
        expect(result.snapshot.state).toBe(target)
        expect(result.snapshot.ownerId).toBe(target === 'idle' ? null : result.snapshot.generation)
      }
    }
  }
})

test('世代號單調遞增且拒絕過期完成、失敗、取消與重置', () => {
  const m0 = createOperationMachine()
  const run1 = transitionOperation(m0, { type: 'enqueue' }).snapshot
  const run1Active = transitionOperation(run1, { type: 'start', generation: 1 }).snapshot
  const run1Done = transitionOperation(run1Active, { type: 'complete', generation: 1 }).snapshot
  const idleAfter1 = transitionOperation(run1Done, { type: 'reset', generation: 1 }).snapshot

  expect(idleAfter1.state).toBe('idle')
  expect(idleAfter1.generation).toBe(1)
  expect(idleAfter1.ownerId).toBeNull()

  const run2 = transitionOperation(idleAfter1, { type: 'enqueue' }).snapshot
  expect(run2.generation).toBe(2)
  expect(run2.ownerId).toBe(2)

  // 前一個操作的過期訊號不可干擾第二個操作。
  for (const stale of [
    { type: 'start', generation: 1 },
    { type: 'cancel', generation: 1 },
    { type: 'fail', generation: 1, errorCode: 'storage-unconfirmed' satisfies OperationErrorCode },
    { type: 'complete', generation: 1 },
    { type: 'reset', generation: 1 },
  ] satisfies OperationEvent[]) {
    const res = transitionOperation(run2, stale)
    expect(res.accepted).toBe(false)
    expect(res.snapshot).toBe(run2)
  }

  // 儲存未確認進入獨立終態後，不可被遲到的 complete 或 cancelled 覆寫。
  const unconfirmed = transitionOperation(run2, {
    type: 'fail',
    generation: 2,
    errorCode: 'storage-unconfirmed',
  }).snapshot
  expect(unconfirmed.state).toBe('unconfirmed')
  expect(transitionOperation(unconfirmed, { type: 'complete', generation: 2 }).accepted).toBe(false)
  expect(transitionOperation(unconfirmed, { type: 'fail', generation: 2, errorCode: 'cancelled' }).accepted).toBe(false)
  const reset = transitionOperation(unconfirmed, { type: 'reset', generation: 2 }).snapshot
  expect(reset.state).toBe('idle')
  expect(reset.generation).toBe(2)
  expect(reset.lastError).toBe('storage-unconfirmed')
})

test('classifyOperationFailure 精確對齊診斷碼與使用者文案優先順序', () => {
  const unconfirmedMessage = '保存狀態未確認，請先備份。'
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
  const quota = Object.assign(new Error('空間不足。'), { name: 'QuotaExceededError' })

  expect(classifyOperationFailure(abort, {
    storageUnconfirmed: true,
    storageUnconfirmedMessage: unconfirmedMessage,
    comparisonPlayback: 'preview',
  })).toEqual({
    diagnosticCode: 'storage-unconfirmed',
    statusMessage: unconfirmedMessage,
  })

  expect(classifyOperationFailure(abort, {
    storageUnconfirmed: false,
    storageUnconfirmedMessage: unconfirmedMessage,
    comparisonPlayback: 'preview',
  })).toEqual({
    diagnosticCode: 'cancelled',
    statusMessage: '兩片已一起暫停；可繼續播放或拖動共同時間線。',
  })

  expect(classifyOperationFailure(abort, {
    storageUnconfirmed: false,
    storageUnconfirmedMessage: unconfirmedMessage,
    comparisonPlayback: null,
  })).toEqual({
    diagnosticCode: 'cancelled',
    statusMessage: '已停止，原片與上次成功的輸出仍保留。',
  })

  expect(classifyOperationFailure(quota, {
    storageUnconfirmed: false,
    storageUnconfirmedMessage: unconfirmedMessage,
  })).toEqual({
    diagnosticCode: 'storage-full',
    statusMessage: '空間不足。 原片仍保留，可重試。',
  })

  expect(classifyOperationFailure('非 Error 字串', {
    storageUnconfirmed: false,
    storageUnconfirmedMessage: unconfirmedMessage,
  })).toEqual({
    diagnosticCode: 'operation-failed',
    statusMessage: '非 Error 字串 原片仍保留，可重試。',
  })
})

test('shouldRestoreOperationFocus 與 parsePracticeRange 涵蓋邊界條件', () => {
  const trigger = { id: 'trigger' }
  const requested = { id: 'next' }
  const other = { id: 'stop' }

  // 焦點落回文件根節點時，一律安全回復焦點。
  expect(shouldRestoreOperationFocus({ current: other, trigger, requested: null, isDocumentRoot: true, sameDialog: false })).toBe(true)
  // 使用者已移往頁面其他控制（如停止鍵），不可搶回。
  expect(shouldRestoreOperationFocus({ current: other, trigger, requested, isDocumentRoot: false, sameDialog: false })).toBe(false)
  // 有明確下一步且停留在原觸發控制或同一個對話框內時，允許引導焦點。
  expect(shouldRestoreOperationFocus({ current: trigger, trigger, requested, isDocumentRoot: false, sameDialog: false })).toBe(true)
  expect(shouldRestoreOperationFocus({ current: other, trigger, requested, isDocumentRoot: false, sameDialog: true })).toBe(true)
  expect(shouldRestoreOperationFocus({ current: trigger, trigger, requested: null, isDocumentRoot: false, sameDialog: true })).toBe(false)

  expect(parsePracticeRange('0', '10.5', 10500)).toEqual({ a: 0, b: 10.5 })
  expect(() => parsePracticeRange('5', '5', 10500)).toThrow('合法')
})
