/* 檔案用途：操作生命週期純狀態機、錯誤分類、焦點回復判定與練習區間驗證。所在層：純控制邏輯。主要關聯：main.js、operationLifecycle.test.ts、practiceRange.test.ts、storageCompletion.test.ts。 */

/** @typedef {'idle' | 'queued' | 'running' | 'cancelling' | 'failed' | 'unconfirmed' | 'completed'} OperationState */
/** @typedef {'storage-unconfirmed' | 'cancelled' | 'storage-full' | 'operation-failed'} OperationErrorCode */
/**
 * @typedef {{
 *   state: OperationState,
 *   generation: number,
 *   ownerId: number | null,
 *   lastError: OperationErrorCode | null,
 * }} OperationMachineState
 */
/**
 * @typedef {
 *   | { type: 'enqueue' }
 *   | { type: 'start', generation: number }
 *   | { type: 'cancel', generation: number }
 *   | { type: 'fail', generation: number, errorCode: OperationErrorCode }
 *   | { type: 'complete', generation: number }
 *   | { type: 'reset', generation: number }
 * } OperationEvent
 */
/** @typedef {{ snapshot: OperationMachineState, accepted: boolean }} OperationTransitionResult */
/** @typedef {{ diagnosticCode: OperationErrorCode, statusMessage: string }} OperationFailureInfo */

/** @type {readonly OperationState[]} */
export const OPERATION_STATES = Object.freeze([
  'idle',
  'queued',
  'running',
  'cancelling',
  'failed',
  'unconfirmed',
  'completed',
]);

/**
 * 建立操作生命週期狀態機初始快照；世代號隨每次入列單調遞增。
 * @returns {OperationMachineState}
 */
export function createOperationMachine() {
  return Object.freeze({
    state: 'idle',
    generation: 0,
    ownerId: null,
    lastError: null,
  });
}

/**
 * 判斷目前是否有單一操作持有執行槽。
 * @param {OperationMachineState} snapshot
 * @returns {boolean}
 */
export function isOperationActive(snapshot) {
  return snapshot.state !== 'idle';
}

/**
 * 執行不可變狀態轉移；過期世代號或非法事件一律拒絕而不覆寫現狀。
 * @param {OperationMachineState} current
 * @param {OperationEvent} event
 * @returns {OperationTransitionResult}
 */
export function transitionOperation(current, event) {
  if (event.type === 'enqueue') {
    if (current.state !== 'idle') return { snapshot: current, accepted: false };
    const generation = current.generation + 1;
    // 新任務一律取得更高世代號，避免前次非同步回呼晚到時誤改這次狀態。
    return {
      accepted: true,
      snapshot: Object.freeze({
        state: 'queued',
        generation,
        ownerId: generation,
        lastError: null,
      }),
    };
  }

  // 非入列事件必須符合當前持有世代號，否則視為過期訊號直接忽略。
  if (event.generation !== current.generation || current.ownerId !== current.generation) {
    return { snapshot: current, accepted: false };
  }

  switch (event.type) {
    case 'start':
      if (current.state !== 'queued') return { snapshot: current, accepted: false };
      return {
        accepted: true,
        snapshot: Object.freeze({ ...current, state: 'running' }),
      };
    case 'cancel':
      if (current.state !== 'queued' && current.state !== 'running') {
        return { snapshot: current, accepted: false };
      }
      return {
        accepted: true,
        snapshot: Object.freeze({ ...current, state: 'cancelling' }),
      };
    case 'fail': {
      if (current.state !== 'queued' && current.state !== 'running' && current.state !== 'cancelling') {
        return { snapshot: current, accepted: false };
      }
      // 儲存未確認必須保留獨立終態，不能被後續一般失敗或取消訊號降級覆寫。
      const nextState = event.errorCode === 'storage-unconfirmed' ? 'unconfirmed' : 'failed';
      return {
        accepted: true,
        snapshot: Object.freeze({
          ...current,
          state: nextState,
          lastError: event.errorCode,
        }),
      };
    }
    case 'complete':
      if (current.state !== 'running' && current.state !== 'cancelling') {
        return { snapshot: current, accepted: false };
      }
      return {
        accepted: true,
        snapshot: Object.freeze({ ...current, state: 'completed' }),
      };
    case 'reset':
      if (
        current.state !== 'cancelling' &&
        current.state !== 'failed' &&
        current.state !== 'unconfirmed' &&
        current.state !== 'completed'
      ) {
        return { snapshot: current, accepted: false };
      }
      // 收尾僅釋放 owner 槽位，保留世代號與 lastError 供後續診斷與過期防護使用。
      return {
        accepted: true,
        snapshot: Object.freeze({
          state: 'idle',
          generation: current.generation,
          ownerId: null,
          lastError: current.lastError,
        }),
      };
    default:
      return { snapshot: current, accepted: false };
  }
}

/**
 * 將操作例外轉為隱私安全的診斷分類與使用者提示文案。
 * @param {unknown} caught
 * @param {{
 *   storageUnconfirmed: boolean,
 *   storageUnconfirmedMessage: string,
 *   comparisonPlayback?: unknown,
 * }} options
 * @returns {OperationFailureInfo}
 */
export function classifyOperationFailure(caught, options) {
  const error = caught instanceof Error ? caught : new Error(String(caught));
  // 儲存是否提交未知優先級最高，避免文案誤導使用者再次覆寫本機資料。
  if (options.storageUnconfirmed) {
    return {
      diagnosticCode: 'storage-unconfirmed',
      statusMessage: options.storageUnconfirmedMessage,
    };
  }
  if (error.name === 'AbortError') {
    return {
      diagnosticCode: 'cancelled',
      statusMessage: options.comparisonPlayback
        ? '兩片已一起暫停；可繼續播放或拖動共同時間線。'
        : '已停止，原片與上次成功的輸出仍保留。',
    };
  }
  const diagnosticCode = error.name === 'QuotaExceededError' ? 'storage-full' : 'operation-failed';
  return {
    diagnosticCode,
    statusMessage: `${error.message} 原片仍保留，可重試。`,
  };
}

/**
 * 判定操作結束後是否應把焦點移回觸發控制或明確指定的下一步控制。
 * @param {{
 *   current: unknown,
 *   trigger: unknown,
 *   requested: unknown,
 *   isDocumentRoot: boolean,
 *   sameDialog: boolean,
 * }} params
 * @returns {boolean}
 */
export function shouldRestoreOperationFocus({ current, trigger, requested, isDocumentRoot, sameDialog }) {
  if (isDocumentRoot) return true;
  // 使用者主動移到頁面其他控制（如停止鍵）時不搶焦，只在停於原控制或同對話框時引導。
  return Boolean(requested && (current === trigger || sameDialog));
}

/**
 * 解析並驗證 A–B 練習秒數區間，以整數毫秒比對片長避免秒數浮點往返誤拒。
 * @param {string} startValue
 * @param {string} endValue
 * @param {number} referenceDurationMs
 * @returns {{ a: number, b: number }}
 */
export function parsePracticeRange(startValue, endValue, referenceDurationMs) {
  const a = Number(startValue);
  const b = Number(endValue);
  // 與配方同以整數毫秒比較；65001ms 的秒數往返誤差不能誤拒完整片段。
  if (
    !startValue ||
    !endValue ||
    !referenceDurationMs ||
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    a < 0 ||
    b <= a ||
    Math.round(b * 1000) > referenceDurationMs
  ) {
    throw new Error('請填合法的 A–B 起訖；不會自動交換。');
  }
  return { a, b };
}
