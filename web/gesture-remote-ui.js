/* 檔案用途：手勢遙控本機相機生命週期、隱私釋放與畫面狀態控制。所在層：Web 介面控制。主要關聯：gesture-remote.js、main.js、gestureRemote.test.ts。 */
import { createGestureStateMachine, GESTURE_ACTIONS, GESTURE_REMOTE_DEFAULTS } from './gesture-remote.js';

/**
 * @typedef {{
 *   stop?: () => void,
 *   addEventListener?: (type: string, listener: () => void, options?: { once?: boolean, signal?: AbortSignal }) => void,
 * }} MediaTrackLike
 */

/**
 * @typedef {{
 *   getTracks: () => ArrayLike<MediaTrackLike>,
 * }} MediaStreamLike
 */

/**
 * 完整停止串流上的每條軌道，重複呼叫安全無副作用。
 * @param {MediaStreamLike | null | undefined} stream
 * @returns {number}
 */
export function stopMediaStream(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return 0;
  let stopped = 0;
  const tracks = stream.getTracks();
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (typeof track?.stop === 'function') {
      // 單條軌道若已異常或分離而拋錯，仍須繼續停止其餘軌道與執行後續狀態清理，避免鏡頭殘留開啟。
      try {
        track.stop();
        stopped++;
      } catch { /* 繼續釋放剩餘軌道。 */ }
    }
  }
  return stopped;
}

/**
 * @typedef {{
 *   active: boolean,
 *   starting: boolean,
 *   poseProviderReady: boolean,
 *   machine: import('./gesture-remote').GestureMachineSnapshot,
 *   message: string,
 *   lastActionLabel: string | null,
 * }} GestureRemoteUIState
 */

/**
 * @typedef {{ ok: boolean, message?: string, aborted?: boolean }} GestureActionResult
 */

/**
 * @template {MediaStreamLike} [S=MediaStream]
 * @typedef {{
 *   previewVideo?: HTMLVideoElement | null,
 *   attachPreview?: ((stream: S | null) => Promise<void> | void) | null,
 *   mediaDevices?: { getUserMedia?: (constraints: MediaStreamConstraints) => Promise<S> } | null,
 *   isSecureContext?: boolean,
 *   now?: () => number,
 *   scheduleFrame?: (callback: () => void) => number,
 *   cancelFrame?: (id: number) => void,
 *   canEnable?: () => boolean,
 *   beforeOpen?: () => void,
 *   estimateLandmarks?: ((video: HTMLVideoElement | null, timeMs: number, signal: AbortSignal) => Promise<ArrayLike<import('./gesture-remote').LandmarkPoint | undefined> | null> | ArrayLike<import('./gesture-remote').LandmarkPoint | undefined> | null) | null,
 *   onAction?: (action: import('./gesture-remote').GestureRemoteAction, event: import('./gesture-remote').GestureDetectionEvent | null, source: 'gesture' | 'manual') => unknown,
 *   onStateChange?: (state: GestureRemoteUIState) => void,
 *   minHoldMs?: number,
 *   cooldownMs?: number,
 *   inferenceErrorBackoffMs?: number,
 * }} GestureRemoteControllerDeps
 */

const MANUAL_ACTION_LABELS = Object.freeze({
  replay_loop: GESTURE_ACTIONS.raise_right_hand.label,
  toggle_playback: GESTURE_ACTIONS.arms_cross_overhead.label,
  cycle_rate: GESTURE_ACTIONS.hands_on_hips.label,
});

/** @param {unknown} error */
function describeCameraError(error) {
  const errObj = error && typeof error === 'object' ? /** @type {{ name?: unknown, message?: unknown }} */ (error) : null;
  const name = typeof errObj?.name === 'string' ? errObj.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '未取得相機權限，手勢遙控維持關閉；影像不會上傳。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '找不到可用相機，請確認裝置鏡頭或改用上方按鈕控制。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '相機正被其他程式占用，請先關閉後再試。';
  }
  const msg = typeof errObj?.message === 'string' ? errObj.message : '';
  return msg || '無法開啟手勢遙控相機，請稍後重試。';
}

const DEFAULT_INFERENCE_ERROR_BACKOFF_MS = 500;
const READY_MESSAGE = '手勢遙控開啟中（影像僅留本機，不上傳）。舉右手重播 A–B、頭頂交叉暫停／播放、叉腰切換降速。';
const CAMERA_ONLY_MESSAGE = '相機已在本機開啟（不使用麥克風，影像絕不上傳）。目前建置版尚未內建 33 點骨架模型，手勢自動觸發待後續模型接入；你仍可先確認遠距取景並使用下方控制按鈕。';

/** @param {unknown} result @returns {{ ok: boolean, message?: string, aborted?: boolean }} */
function normalizeActionResult(result) {
  if (result === false) return { ok: false };
  if (result && typeof result === 'object' && 'ok' in result) {
    const record = /** @type {{ ok?: unknown, message?: unknown, aborted?: unknown }} */ (result);
    return {
      ok: Boolean(record.ok),
      message: typeof record.message === 'string' ? record.message : undefined,
      aborted: Boolean(record.aborted),
    };
  }
  return { ok: true };
}

/**
 * 建立僅在使用者明確點按後才開啟本機前鏡頭的手勢遙控控制器。
 * 關閉、取消、軌道中斷與離頁均會同步釋放 MediaStream tracks 並重置狀態機。
 * @template {MediaStreamLike} [S=MediaStream]
 * @param {GestureRemoteControllerDeps<S>} [deps]
 */
export function createGestureRemoteController(deps = {}) {
  const machine = createGestureStateMachine({
    minHoldMs: deps.minHoldMs ?? GESTURE_REMOTE_DEFAULTS.minHoldMs,
    cooldownMs: deps.cooldownMs ?? GESTURE_REMOTE_DEFAULTS.cooldownMs,
  });
  const now = deps.now ?? (() => performance.now());
  const scheduleFrame = deps.scheduleFrame ?? (callback => requestAnimationFrame(callback));
  const cancelFrame = deps.cancelFrame ?? (id => cancelAnimationFrame(id));
  const poseProviderReady = typeof deps.estimateLandmarks === 'function';
  const inferenceErrorBackoffMs = deps.inferenceErrorBackoffMs ?? DEFAULT_INFERENCE_ERROR_BACKOFF_MS;
  // 非法退避時間會導致 frameTimeMs >= nextInferenceAtMs 永久為 false，首次錯誤後便永遠停擺推論。
  if (!Number.isFinite(inferenceErrorBackoffMs) || inferenceErrorBackoffMs < 0) {
    throw new Error('inferenceErrorBackoffMs 必須為非負有限數。');
  }

  /** @type {S | null} */
  let stream = null;
  /** @type {AbortController | null} */
  let sessionController = null;
  /** @type {number | null} */
  let frameId = null;
  let sessionToken = 0;
  let actionSeq = 0;
  let active = false;
  let starting = false;
  let inferenceBusy = false;
  let poseErrorActive = false;
  let nextInferenceAtMs = 0;
  let actionPending = false;
  let lastActionSucceeded = false;
  /** @type {string | null} */
  let lastActionLabel = null;
  let message = '手勢遙控已關閉，未開啟相機。';

  function emit() {
    deps.onStateChange?.({
      active,
      starting,
      poseProviderReady,
      machine: machine.getState(),
      message,
      lastActionLabel,
    });
  }

  function clearFrameLoop() {
    if (frameId !== null) {
      cancelFrame(frameId);
      frameId = null;
    }
  }

  function clearPreviewVideo() {
    if (deps.attachPreview) {
      Promise.resolve(deps.attachPreview(null)).catch(() => {});
    }
    if (!deps.previewVideo) return;
    deps.previewVideo.pause?.();
    deps.previewVideo.srcObject = null;
    deps.previewVideo.hidden = true;
  }

  /** @param {string} [reason] */
  function disable(reason = '手勢遙控已關閉，相機已釋放。') {
    const hadSession = active || starting || stream !== null || sessionController !== null || frameId !== null;
    sessionToken++;
    actionSeq++;
    clearFrameLoop();
    sessionController?.abort();
    sessionController = null;
    const oldStream = stream;
    stream = null;
    stopMediaStream(oldStream);
    clearPreviewVideo();
    active = false;
    starting = false;
    inferenceBusy = false;
    poseErrorActive = false;
    nextInferenceAtMs = 0;
    actionPending = false;
    lastActionSucceeded = false;
    machine.reset();
    if (hadSession || reason !== '手勢遙控已關閉，相機已釋放。') {
      message = reason;
      emit();
    }
  }

  /**
   * 僅在回呼確認執行成功後才更新「已執行」狀態，避免影片未載入、操作忙碌或區間無效時誤報成功。
   * @param {import('./gesture-remote').GestureRemoteAction} action
   * @param {import('./gesture-remote').GestureDetectionEvent | null} event
   * @param {'gesture' | 'manual'} source
   * @param {string} successLabel
   * @param {string} successMessage
   * @param {string} actionLabel
   */
  function dispatchAction(action, event, source, successLabel, successMessage, actionLabel) {
    if (!deps.onAction) {
      lastActionLabel = successLabel;
      message = successMessage;
      emit();
      return undefined;
    }
    const seq = ++actionSeq;
    const token = sessionToken;
    actionPending = false;
    lastActionSucceeded = false;
    /** @param {unknown} rawResult */
    const applyOutcome = rawResult => {
      if (seq !== actionSeq || token !== sessionToken) return;
      actionPending = false;
      const outcome = normalizeActionResult(rawResult);
      if (outcome.ok) {
        lastActionSucceeded = true;
        lastActionLabel = successLabel;
        message = successMessage;
        emit();
        return;
      }
      if (outcome.aborted) {
        // 取消時仍須離開「正在執行：…」狀態，避免按鈕或手勢中止後文字永久卡住。
        message = `已取消：${actionLabel}。`;
        emit();
        return;
      }
      message = outcome.message || `無法執行：${actionLabel}。`;
      emit();
    };
    let raw;
    try {
      raw = deps.onAction(action, event, source);
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : `無法執行：${actionLabel}。`;
      applyOutcome({ ok: false, message: msg });
      return undefined;
    }
    if (raw && typeof (/** @type {{ then?: unknown }} */ (raw).then) === 'function') {
      // 若自訂 onAction 在回傳 Promise 前已同步呼叫 disable()，不可用「正在執行：…」蓋掉關閉訊息。
      if (seq === actionSeq && token === sessionToken) {
        actionPending = true;
        message = `正在執行：${actionLabel}…`;
        emit();
      }
      return Promise.resolve(raw).then(applyOutcome, error => {
        const msg = error instanceof Error && error.message ? error.message : `無法執行：${actionLabel}。`;
        applyOutcome({ ok: false, message: msg });
      });
    }
    applyOutcome(raw);
    return undefined;
  }

  /**
   * 餵入一幀本機骨架座標；僅在手勢遙控開啟期間處理，避免關閉後殘留回呼誤觸播放控制。
   * @param {ArrayLike<import('./gesture-remote').LandmarkPoint | undefined> | null | undefined} landmarks
   * @param {number} [timeMs]
   */
  function processLandmarks(landmarks, timeMs = now()) {
    if (!active) return null;
    const prev = machine.getState();
    const snapshot = machine.push({ timeMs, landmarks: landmarks ?? [] });
    if (snapshot.event) {
      const event = snapshot.event;
      dispatchAction(
        event.action,
        event,
        'gesture',
        `${event.label}（${event.gestureLabel}）`,
        `已執行：${event.label}；冷卻中，請先放下手再做下一次。`,
        event.label,
      );
      return snapshot;
    }
    // 狀態文字只隨離散階段轉換更新，避免每幀把跳動百分比或秒數寫入 aria-live="polite" 轟炸螢幕閱讀器。
    if (snapshot.status === 'holding' && snapshot.gesture) {
      if (prev.status !== 'holding' || prev.gesture !== snapshot.gesture) {
        const meta = GESTURE_ACTIONS[snapshot.gesture];
        message = `偵測到「${meta.gestureLabel}」，請保持靜止以${meta.label}。`;
      }
    } else if (snapshot.status === 'cooldown') {
      if (snapshot.awaitingRelease && snapshot.cooldownRemainingMs <= 0) {
        // 非同步指令尚未完成時保留「正在執行：…」提示，避免冷卻到期先誤導使用者重試。
        if (!actionPending) {
          // 上次動作若失敗或取消，冷卻結束仍要求放手時不可誤報「動作已執行」。
          message = lastActionSucceeded
            ? '動作已執行，請先放下雙手回到自然姿勢再做下一次手勢。'
            : '請先放下雙手回到自然姿勢，再試一次手勢。';
        }
      } else if (prev.status !== 'cooldown' && prev.status !== 'triggered') {
        // 保留剛觸發幀寫入的成功／失敗／執行中訊息，避免下一幀（約 16–66ms）立刻被冷卻提示蓋掉。
        message = '冷卻中，避免連續誤觸。';
      }
    } else if (prev.status !== 'idle' || poseErrorActive) {
      message = poseProviderReady ? READY_MESSAGE : CAMERA_ONLY_MESSAGE;
    }
    poseErrorActive = false;
    emit();
    return snapshot;
  }

  function startFrameLoop(token, controller) {
    if (!poseProviderReady || !deps.estimateLandmarks || (!deps.previewVideo && !deps.attachPreview)) return;
    const estimate = deps.estimateLandmarks;
    const video = deps.previewVideo ?? null;
    const tick = () => {
      if (!active || token !== sessionToken || controller.signal.aborted) return;
      const frameTimeMs = now();
      if (!inferenceBusy && frameTimeMs >= nextInferenceAtMs) {
        inferenceBusy = true;
        Promise.resolve()
          .then(() => estimate(video, frameTimeMs, controller.signal))
          .then(
            landmarks => ({ ok: true, landmarks }),
            () => ({ ok: false, landmarks: null }),
          )
          .then(result => {
            if (!active || token !== sessionToken || controller.signal.aborted) return;
            if (!result.ok) {
              // 骨架推論失敗加入退避節流並保留冷卻／釋放鎖定，避免暫時錯誤洗掉防連發保護。
              nextInferenceAtMs = now() + inferenceErrorBackoffMs;
              machine.interruptHold('inference-error', frameTimeMs);
              if (!poseErrorActive) {
                poseErrorActive = true;
                message = '本機骨架偵測暫時失敗，已保留相機預覽與手動按鈕；影像不會上傳。';
                emit();
              }
              return;
            }
            nextInferenceAtMs = 0;
            processLandmarks(result.landmarks, frameTimeMs);
          })
          .finally(() => {
            if (token === sessionToken) inferenceBusy = false;
          });
      }
      if (active && token === sessionToken && !controller.signal.aborted) {
        frameId = scheduleFrame(tick);
      }
    };
    frameId = scheduleFrame(tick);
  }

  /**
   * 必須由使用者明確點擊觸發，才會向瀏覽器請求無麥克風的前鏡頭串流。
   * @returns {Promise<boolean>}
   */
  async function enable() {
    if (deps.canEnable && !deps.canEnable()) {
      message = '目前無法開啟手勢遙控（請先開啟影片筆記，並確認沒有其他操作或未確認保存）。';
      emit();
      return false;
    }
    const secure = deps.isSecureContext ?? globalThis.isSecureContext;
    const mediaDevices = deps.mediaDevices === undefined ? globalThis.navigator?.mediaDevices : deps.mediaDevices;
    if (!secure || !mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      message = '手勢遙控相機需要 HTTPS 或此電腦的 localhost；你仍可使用下方按鈕操作。';
      emit();
      return false;
    }

    // 開啟前先清掉上一次或錄影中的相機連線，避免硬體權限重疊或重複串流外漏。
    deps.beforeOpen?.();
    disable('正在請求前鏡頭權限（不使用麥克風，影像絕不上傳）…');
    const token = ++sessionToken;
    const controller = new AbortController();
    sessionController = controller;
    starting = true;
    emit();

    let acquired;
    try {
      acquired = await mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'user' },
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 15 },
        },
        audio: false,
      });
    } catch (error) {
      if (token !== sessionToken || controller.signal.aborted) return false;
      starting = false;
      sessionController = null;
      message = describeCameraError(error);
      emit();
      return false;
    }

    // 瀏覽器權限視窗無法由 AbortController 關閉；使用者先取消後才回傳的串流必須立即釋放所有軌道。
    if (token !== sessionToken || controller.signal.aborted) {
      stopMediaStream(acquired);
      return false;
    }

    stream = acquired;
    const onInterrupted = () => {
      if (token === sessionToken && stream === acquired) {
        disable('手勢遙控鏡頭已中斷，已釋放相機；可重新開啟。');
      }
    };
    const tracks = acquired.getTracks();
    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      track.addEventListener?.('ended', onInterrupted, { once: true, signal: controller.signal });
      track.addEventListener?.('mute', onInterrupted, { once: true, signal: controller.signal });
    }

    if (deps.attachPreview || deps.previewVideo) {
      try {
        if (deps.attachPreview) {
          await deps.attachPreview(acquired);
        } else if (deps.previewVideo) {
          // 若執行環境無全域 MediaStream，避免拋出 ReferenceError；跨領域串流請改用 attachPreview。
          deps.previewVideo.srcObject = typeof MediaStream !== 'undefined' && acquired instanceof MediaStream ? acquired : null;
          deps.previewVideo.hidden = false;
          await deps.previewVideo.play();
        }
      } catch (error) {
        if (token !== sessionToken || controller.signal.aborted) {
          stopMediaStream(acquired);
          // 只有沒有新會話接管預覽時才清空，避免舊會話遲到失敗把新會話畫面洗掉。
          if (!stream && !active && !starting) clearPreviewVideo();
          return false;
        }
        disable(describeCameraError(error));
        return false;
      }
    }

    if (token !== sessionToken || controller.signal.aborted) {
      stopMediaStream(acquired);
      if (!stream && !active && !starting) clearPreviewVideo();
      return false;
    }

    starting = false;
    active = true;
    machine.reset();
    message = poseProviderReady ? READY_MESSAGE : CAMERA_ONLY_MESSAGE;
    emit();
    startFrameLoop(token, controller);
    return true;
  }

  /** @param {import('./gesture-remote').GestureRemoteAction} action */
  function triggerManualAction(action) {
    const label = MANUAL_ACTION_LABELS[action];
    return dispatchAction(
      action,
      null,
      'manual',
      `${label}（手動按鈕）`,
      `已執行：${label}。`,
      label,
    );
  }

  return {
    enable,
    disable,
    processLandmarks,
    triggerManualAction,
    isActive: () => active || starting,
    isRunning: () => active,
    hasPoseProvider: () => poseProviderReady,
    getState: () => ({
      active,
      starting,
      poseProviderReady,
      machine: machine.getState(),
      message,
      lastActionLabel,
    }),
  };
}
