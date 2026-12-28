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
      track.stop();
      stopped++;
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
 *   onAction?: (action: import('./gesture-remote').GestureRemoteAction, event: import('./gesture-remote').GestureDetectionEvent | null, source: 'gesture' | 'manual') => void,
 *   onStateChange?: (state: GestureRemoteUIState) => void,
 *   minHoldMs?: number,
 *   cooldownMs?: number,
 * }} GestureRemoteControllerDeps
 */

const MANUAL_ACTION_LABELS = Object.freeze({
  replay_loop: GESTURE_ACTIONS.raise_right_hand.label,
  toggle_playback: GESTURE_ACTIONS.arms_cross_overhead.label,
  cycle_rate: GESTURE_ACTIONS.hands_on_hips.label,
});

/** @param {unknown} error */
function describeCameraError(error) {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return '未取得相機權限，手勢遙控維持關閉；影像不會上傳。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '找不到可用相機，請確認裝置鏡頭或改用上方按鈕控制。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '相機正被其他程式占用，請先關閉後再試。';
  }
  return error instanceof Error && error.message ? error.message : '無法開啟手勢遙控相機，請稍後重試。';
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

  /** @type {S | null} */
  let stream = null;
  /** @type {AbortController | null} */
  let sessionController = null;
  /** @type {number | null} */
  let frameId = null;
  let sessionToken = 0;
  let active = false;
  let starting = false;
  let inferenceBusy = false;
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
    deps.previewVideo.srcObject = null;
    deps.previewVideo.hidden = true;
  }

  /** @param {string} [reason] */
  function disable(reason = '手勢遙控已關閉，相機已釋放。') {
    const hadSession = active || starting || stream !== null || sessionController !== null || frameId !== null;
    sessionToken++;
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
    machine.reset();
    if (hadSession || reason !== '手勢遙控已關閉，相機已釋放。') {
      message = reason;
      emit();
    }
  }

  /**
   * 餵入一幀本機骨架座標；僅在手勢遙控開啟期間處理，避免關閉後殘留回呼誤觸播放控制。
   * @param {ArrayLike<import('./gesture-remote').LandmarkPoint | undefined> | null | undefined} landmarks
   * @param {number} [timeMs]
   */
  function processLandmarks(landmarks, timeMs = now()) {
    if (!active) return null;
    const snapshot = machine.push({ timeMs, landmarks: landmarks ?? [] });
    if (snapshot.event) {
      lastActionLabel = `${snapshot.event.label}（${snapshot.event.gestureLabel}）`;
      message = `已執行：${snapshot.event.label}；冷卻中，請先放下手再做下一次。`;
      emit();
      deps.onAction?.(snapshot.event.action, snapshot.event, 'gesture');
      return snapshot;
    }
    if (snapshot.status === 'holding' && snapshot.gesture) {
      const meta = GESTURE_ACTIONS[snapshot.gesture];
      message = `偵測到「${meta.gestureLabel}」，請保持靜止以${meta.label}（${Math.round(snapshot.holdProgress * 100)}%）`;
    } else if (snapshot.status === 'cooldown') {
      if (snapshot.awaitingRelease && snapshot.cooldownRemainingMs <= 0) {
        message = '動作已執行，請先放下雙手回到自然姿勢再做下一次手勢。';
      } else if (snapshot.cooldownRemainingMs > 0) {
        message = `冷卻中（剩餘 ${(snapshot.cooldownRemainingMs / 1000).toFixed(1)} 秒），避免連續誤觸。`;
      }
    } else if (poseProviderReady) {
      message = '手勢遙控開啟中（影像僅留本機，不上傳）。舉右手重播 A–B、頭頂交叉暫停／播放、叉腰切換降速。';
    }
    emit();
    return snapshot;
  }

  function startFrameLoop(token, controller) {
    if (!poseProviderReady || !deps.estimateLandmarks || (!deps.previewVideo && !deps.attachPreview)) return;
    const estimate = deps.estimateLandmarks;
    const video = deps.previewVideo ?? null;
    const tick = () => {
      if (!active || token !== sessionToken || controller.signal.aborted) return;
      if (!inferenceBusy) {
        inferenceBusy = true;
        const frameTimeMs = now();
        Promise.resolve()
          .then(() => estimate(video, frameTimeMs, controller.signal))
          .then(landmarks => {
            if (!active || token !== sessionToken || controller.signal.aborted) return;
            processLandmarks(landmarks, frameTimeMs);
          })
          .catch(() => {
            if (!active || token !== sessionToken || controller.signal.aborted) return;
            machine.reset();
            message = '本機骨架偵測暫時失敗，已保留相機預覽與手動按鈕；影像不會上傳。';
            emit();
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
      message = '目前正在處理其他操作或保存未確認，暫時無法開啟手勢遙控。';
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
          deps.previewVideo.srcObject = acquired instanceof MediaStream ? acquired : null;
          deps.previewVideo.hidden = false;
          await deps.previewVideo.play();
        }
      } catch (error) {
        if (token !== sessionToken || controller.signal.aborted) {
          stopMediaStream(acquired);
          return false;
        }
        disable(describeCameraError(error));
        return false;
      }
    }

    if (token !== sessionToken || controller.signal.aborted) {
      stopMediaStream(acquired);
      return false;
    }

    starting = false;
    active = true;
    machine.reset();
    message = poseProviderReady
      ? '手勢遙控已開啟（影像僅留本機，不上傳）。舉右手重播 A–B、頭頂交叉暫停／播放、叉腰切換降速。'
      : '相機已在本機開啟（不使用麥克風，影像絕不上傳）。目前建置版尚未內建 33 點骨架模型，手勢自動觸發待後續模型接入；你仍可先確認遠距取景並使用下方控制按鈕。';
    emit();
    startFrameLoop(token, controller);
    return true;
  }

  /** @param {import('./gesture-remote').GestureRemoteAction} action */
  function triggerManualAction(action) {
    const label = MANUAL_ACTION_LABELS[action];
    lastActionLabel = `${label}（手動按鈕）`;
    message = `已執行：${label}。`;
    emit();
    deps.onAction?.(action, null, 'manual');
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
