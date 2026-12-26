/* 檔案用途：管理自動對拍專用 Worker 的生命週期、取消、離頁終止與誠實拒絕訊息契約。所在層：主執行緒媒體 adapter。主要關聯：audio-sync-worker.js、main.js。 */

/** @type {Readonly<Record<import('./types').AutoSyncRefusalReason, string>>} */
export const REFUSAL_MESSAGES = Object.freeze({
  'no-audio-track': '其中一支影片沒有音軌（例如靜音自拍），未改動起點；請用上方畫面「設為起點」與 ±10／50 毫秒微調。',
  'segment-too-short': '可比較片段短於 3 秒，拍點不足以自動對齊；請拉長片段或直接手動設起點。',
  'insufficient-onset-energy': '音軌音量過低或缺少清楚節拍，未猜測起點；請直接用畫面手動設為起點。',
  'ambiguous-periodic-peaks': '這段音樂有多個極相似的重複八拍，為避免對錯小節未自動改動起點；請手動定位動作起點。',
  'low-correlation': '兩片音軌節拍無法可靠對齊（可能音樂不同、人聲蓋過音樂，或上方速度比例與跟跳速度不同）；未改動起點，請手動設為起點。',
  'empty-intersection': '推算的音樂位置超出兩片可重疊畫面範圍，未改動起點；請確認選取片段或手動設起點。',
  'unsupported-or-cancelled': '已取消或此音訊格式暫不支援自動對拍，原起點與影片均保留；可直接使用手動設起點。',
});

/**
 * 依拒絕原因碼取得繁體中文白話提示。
 * @param {string | null | undefined} reason
 * @returns {string}
 */
export function refusalMessage(reason) {
  if (reason && Object.hasOwn(REFUSAL_MESSAGES, reason)) {
    return REFUSAL_MESSAGES[/** @type {import('./types').AutoSyncRefusalReason} */ (reason)];
  }
  return REFUSAL_MESSAGES['unsupported-or-cancelled'];
}

/**
 * 在獨立 Module Worker 中執行有界音軌自動對拍；取消、背景切換或逾時都會確定性 terminate Worker。
 * @param {{
 *   reference: Blob,
 *   self: Blob,
 *   recipe: import('./types').Comparison,
 *   selfFocusMs?: number,
 *   signal?: AbortSignal,
 *   progress?: (info: { stage: string, fraction: number }) => void,
 * }} options
 * @returns {Promise<import('./types').AutoSyncResult & { diagnostics: import('./types').AutoSyncWorkerDiagnostics }>}
 */
export async function autoSyncAudio({ reference, self, recipe, selfFocusMs = 0, signal, progress = () => {} }) {
  const parent = signal ?? new AbortController().signal;
  parent.throwIfAborted();
  if (document.hidden) throw new Error('離開前景，未啟動自動對拍；原起點與影片保留。');
  if (!(reference instanceof Blob) || !reference.size || !(self instanceof Blob) || !self.size) {
    throw new Error('需要兩支本機原片才能自動對拍。');
  }

  return new Promise((resolve, reject) => {
    /** @type {Worker | null} */
    let worker = null;
    let terminal = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let watchdog;
    const id = crypto.randomUUID();
    const began = performance.now();

    /** @param {boolean} ok @param {unknown} value @param {any} [diagnostics] */
    const finish = (ok, value, diagnostics) => {
      if (terminal) return;
      terminal = true;
      clearTimeout(watchdog);
      parent.removeEventListener('abort', aborted);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leaving);

      const own = worker;
      worker = null;
      const cleanupErrors = [];
      const termination = { called: !!own, returned: false };
      try {
        if (own) {
          own.onmessage = null;
          own.onerror = null;
          own.onmessageerror = null;
          own.terminate();
          termination.returned = true;
        }
      } catch (error) {
        cleanupErrors.push({ name: 'worker.terminate', error: error instanceof Error ? error.name : 'Error' });
        if (ok) {
          ok = false;
          value = error;
        }
      }

      const ownerElapsedMs = performance.now() - began;
      const metadata = { ...(diagnostics ?? {}), workerTermination: termination, ownerCleanupErrors: cleanupErrors, ownerElapsedMs };
      // 先到終態立即鎖定，絕不接收取消或離開前景後才送達的晚到對拍結果。
      if (ok) {
        resolve({ ...(/** @type {any} */ (value)), diagnostics: metadata });
      } else {
        const err = value instanceof Error ? value : new Error(String(value));
        reject(Object.assign(new Error(err.message, { cause: err }), { name: err.name || 'Error', metadata }));
      }
    };

    const aborted = () => finish(false, parent.reason ?? new DOMException('已停止自動對拍。', 'AbortError'));
    const visibility = () => {
      if (document.hidden) finish(false, new DOMException('離開前景，已停止自動對拍。', 'AbortError'));
    };
    const leaving = () => finish(false, new DOMException('離開頁面，已停止自動對拍。', 'AbortError'));
    const armWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => finish(false, new DOMException('自動對拍等待逾時，已保留原起點。', 'TimeoutError')), 10_000);
    };

    parent.addEventListener('abort', aborted, { once: true });
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leaving);

    try {
      parent.throwIfAborted();
      worker = new Worker(new URL('./audio-sync-worker.js', import.meta.url), { type: 'module', name: 'dance-stamp-audio-sync' });
      worker.onmessage = event => {
        if (terminal || !event.isTrusted || event.target !== worker || event.data?.id !== id) return;
        const message = event.data;
        if (parent.aborted) { aborted(); return; }
        if (document.hidden) { visibility(); return; }

        if (message.kind === 'progress') {
          if (!Number.isFinite(message.fraction) || message.fraction < 0 || message.fraction > 1) {
            finish(false, new Error('自動對拍進度協定無效。'));
            return;
          }
          armWatchdog();
          try {
            progress({ stage: message.stage, fraction: message.fraction });
          } catch (error) {
            finish(false, error);
          }
        } else if (message.kind === 'error') {
          const error = new Error(typeof message.error?.message === 'string' ? message.error.message : '自動對拍失敗，原起點與影片保留。');
          error.name = typeof message.error?.name === 'string' && message.error.name.trim() ? message.error.name : 'Error';
          finish(false, error, message.diagnostics);
        } else if (message.kind === 'result') {
          const { result, diagnostics } = message;
          if (
            !result ||
            typeof result.confident !== 'boolean' ||
            (result.confident && !Number.isInteger(result.offsetMs)) ||
            diagnostics?.cleanupCallsCompleted !== true ||
            !Array.isArray(diagnostics?.cleanupErrors) ||
            diagnostics.cleanupErrors.length
          ) {
            finish(false, new Error('自動對拍結果或清理收據不完整。'), diagnostics);
            return;
          }
          finish(true, result, diagnostics);
        } else {
          finish(false, new Error('自動對拍 Worker 回覆無效。'));
        }
      };

      worker.onerror = event => {
        if (terminal || !event.isTrusted || event.target !== worker) return;
        event.preventDefault();
        const error = new Error(event.message || '自動對拍 Worker 失敗，原起點保留。');
        error.name = 'WorkerError';
        finish(false, error);
      };

      worker.onmessageerror = event => {
        if (terminal || !event.isTrusted || event.target !== worker) return;
        finish(false, new DOMException('無法接收自動對拍 Worker 回覆。', 'DataCloneError'));
      };

      armWatchdog();
      worker.postMessage({ kind: 'sync', id, request: { reference, self, recipe, selfFocusMs } });
    } catch (error) {
      finish(false, error);
    }
  });
}
