/* 檔案用途：免碰手機手勢遙控純邏輯狀態機（時間不變穩定停留、冷卻與動作對應）。所在層：Web 純邏輯模組。主要關聯：gesture-remote-ui.js、main.js、gestureRemote.test.ts。 */

/** @typedef {'raise_right_hand' | 'arms_cross_overhead' | 'hands_on_hips'} HandsFreeGestureType */
/** @typedef {'replay_loop' | 'toggle_playback' | 'cycle_rate'} GestureRemoteAction */
/** @typedef {{ x: number, y: number, visibility?: number }} LandmarkPoint */
/** @typedef {{ timeMs: number, landmarks: ArrayLike<LandmarkPoint | undefined> }} PoseFrame */
/** @typedef {{ gesture: HandsFreeGestureType, action: GestureRemoteAction, label: string, gestureLabel: string, triggeredAtMs: number, holdDurationMs: number }} GestureDetectionEvent */
/** @typedef {'idle' | 'holding' | 'triggered' | 'cooldown'} GestureMachineStatus */
/** @typedef {{ status: GestureMachineStatus, gesture: HandsFreeGestureType | null, action: GestureRemoteAction | null, holdElapsedMs: number, holdProgress: number, cooldownRemainingMs: number, awaitingRelease: boolean, event: GestureDetectionEvent | null, resetReason: string | null }} GestureMachineSnapshot */
/** @typedef {{ minHoldMs?: number, cooldownMs?: number, maxGapMs?: number, maxWristSpeedPerSec?: number, maxAnchorDrift?: number, minVisibility?: number, minBodySpan?: number }} GestureStateMachineOptions */

// 門檻沿用 #274（commit 633d270）隔離合成驗證：動態甩手／轉圈 0/10 誤觸，靜止 1.8 秒 3/3 命中。
export const GESTURE_REMOTE_DEFAULTS = Object.freeze({
  minHoldMs: 1500,
  cooldownMs: 2500,
  maxGapMs: 400,
  maxWristSpeedPerSec: 0.22,
  maxAnchorDrift: 0.12,
  minVisibility: 0.3,
  minBodySpan: 0.08,
});

/** @type {Readonly<Record<HandsFreeGestureType, { action: GestureRemoteAction, label: string, gestureLabel: string }>>} */
export const GESTURE_ACTIONS = Object.freeze({
  raise_right_hand: Object.freeze({
    action: 'replay_loop',
    label: '重播目前 A–B 循環',
    gestureLabel: '舉右手並停住',
  }),
  arms_cross_overhead: Object.freeze({
    action: 'toggle_playback',
    label: '暫停／播放',
    gestureLabel: '雙手舉過頭交叉並停住',
  }),
  hands_on_hips: Object.freeze({
    action: 'cycle_rate',
    label: '切換降速',
    gestureLabel: '雙手叉腰並停住',
  }),
});

/** @type {readonly (1 | 0.75 | 0.5)[]} */
export const SLOW_PRACTICE_RATES = Object.freeze([1, 0.75, 0.5]);

/** @param {number} currentRate @returns {1 | 0.75 | 0.5} */
export function nextSlowPracticeRate(currentRate) {
  if (!Number.isFinite(currentRate)) return 1;
  // 遠距練舞常需在原速與慢速間循環；若原本在加速檔（如 1.5×），直接切入 0.75× 便於即時放慢確認動作。
  if (currentRate === 1) return 0.75;
  if (currentRate === 0.75) return 0.5;
  if (currentRate === 0.5) return 1;
  return 0.75;
}

/** @param {LandmarkPoint | undefined} point @param {number} minVisibility @returns {point is LandmarkPoint} */
function isVisiblePoint(point, minVisibility) {
  return !!point
    && Number.isFinite(point.x)
    && Number.isFinite(point.y)
    && (point.visibility ?? 1) >= minVisibility;
}

/**
 * 確認 10 個關鍵關節皆可見且人體比例有效，避免遮擋或空幀被誤判為「已放下手解除鎖定」。
 * @param {ArrayLike<LandmarkPoint | undefined> | null | undefined} landmarks
 * @param {number} minVisibility
 * @param {number} minBodySpan
 * @returns {number | null}
 */
function readValidatedBodySpan(landmarks, minVisibility, minBodySpan) {
  if (!landmarks || landmarks.length < 29) return null;
  const ls = landmarks[11];
  const rs = landmarks[12];
  const le = landmarks[13];
  const re = landmarks[14];
  const lw = landmarks[15];
  const rw = landmarks[16];
  const lh = landmarks[23];
  const rh = landmarks[24];
  const la = landmarks[27];
  const ra = landmarks[28];
  if (
    !isVisiblePoint(ls, minVisibility)
    || !isVisiblePoint(rs, minVisibility)
    || !isVisiblePoint(le, minVisibility)
    || !isVisiblePoint(re, minVisibility)
    || !isVisiblePoint(lw, minVisibility)
    || !isVisiblePoint(rw, minVisibility)
    || !isVisiblePoint(lh, minVisibility)
    || !isVisiblePoint(rh, minVisibility)
    || !isVisiblePoint(la, minVisibility)
    || !isVisiblePoint(ra, minVisibility)
  ) return null;
  const shoulderY = (ls.y + rs.y) / 2;
  const ankleY = (la.y + ra.y) / 2;
  const span = Math.abs(ankleY - shoulderY);
  // 人體比例過小時通常代表遠距截圖失敗或被遮擋，直接放棄判斷以免除數放大雜訊。
  if (!Number.isFinite(span) || span < minBodySpan) return null;
  return span;
}

/**
 * 依據 33 點 MediaPipe 相容骨架座標辨識單幀靜態手勢。
 * 只檢查關鍵關節幾何相對比例，避免受拍攝距離、身高與畫面平移影響。
 * @param {ArrayLike<LandmarkPoint | undefined> | null | undefined} landmarks
 * @param {{ minVisibility?: number, minBodySpan?: number }} [options]
 * @returns {HandsFreeGestureType | null}
 */
export function classifyStaticGesture(landmarks, options = {}) {
  const minVisibility = options.minVisibility ?? GESTURE_REMOTE_DEFAULTS.minVisibility;
  const minBodySpan = options.minBodySpan ?? GESTURE_REMOTE_DEFAULTS.minBodySpan;
  const span = readValidatedBodySpan(landmarks, minVisibility, minBodySpan);
  if (span === null || !landmarks) return null;

  const ls = /** @type {LandmarkPoint} */ (landmarks[11]);
  const rs = /** @type {LandmarkPoint} */ (landmarks[12]);
  const le = /** @type {LandmarkPoint} */ (landmarks[13]);
  const re = /** @type {LandmarkPoint} */ (landmarks[14]);
  const lw = /** @type {LandmarkPoint} */ (landmarks[15]);
  const rw = /** @type {LandmarkPoint} */ (landmarks[16]);
  const lh = /** @type {LandmarkPoint} */ (landmarks[23]);
  const rh = /** @type {LandmarkPoint} */ (landmarks[24]);

  const rightHigh = rw.y < rs.y - 0.14 * span;
  const leftHigh = lw.y < ls.y - 0.14 * span;
  const leftLow = lw.y > ls.y + 0.04 * span;

  if (rightHigh && leftHigh && Math.abs(lw.x - rw.x) < 0.25 * span) {
    return 'arms_cross_overhead';
  }
  if (rightHigh && leftLow) {
    return 'raise_right_hand';
  }

  const nearLeftHip = Math.hypot(lw.x - lh.x, lw.y - lh.y) < 0.22 * span;
  const nearRightHip = Math.hypot(rw.x - rh.x, rw.y - rh.y) < 0.22 * span;
  const elbowsFlared = Math.abs(le.x - re.x) > Math.abs(ls.x - rs.x) * 1.15;
  if (nearLeftHip && nearRightHip && elbowsFlared) {
    return 'hands_on_hips';
  }
  return null;
}

/** @param {number} value @param {string} name @param {boolean} allowZero */
function requireThreshold(value, name, allowZero) {
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(`${name} 必須為${allowZero ? '非負' : '正'}有限數。`);
  }
  return value;
}

/**
 * 讀取並複製手腕座標快照，確保狀態機不持有外部陣列參考，也不留存影像資訊。
 * @param {ArrayLike<LandmarkPoint | undefined>} landmarks
 * @param {number} minVisibility
 */
function readWristPair(landmarks, minVisibility) {
  const lw = landmarks[15];
  const rw = landmarks[16];
  if (!isVisiblePoint(lw, minVisibility) || !isVisiblePoint(rw, minVisibility)) return null;
  return { lwX: lw.x, lwY: lw.y, rwX: rw.x, rwY: rw.y };
}

/**
 * @param {ArrayLike<LandmarkPoint | undefined>} landmarks
 * @param {number} minVisibility
 * @param {number} minBodySpan
 */
function readBodySpan(landmarks, minVisibility, minBodySpan) {
  const ls = landmarks[11];
  const rs = landmarks[12];
  const la = landmarks[27];
  const ra = landmarks[28];
  if (
    !isVisiblePoint(ls, minVisibility)
    || !isVisiblePoint(rs, minVisibility)
    || !isVisiblePoint(la, minVisibility)
    || !isVisiblePoint(ra, minVisibility)
  ) return null;
  return Math.max(minBodySpan, Math.abs((la.y + ra.y) / 2 - (ls.y + rs.y) / 2));
}

/**
 * 建立具穩定停留窗口、時間不變速度防護、跨次冷卻與同次手勢鎖定的串流狀態機。
 * @param {GestureStateMachineOptions} [options]
 */
export function createGestureStateMachine(options = {}) {
  const minHoldMs = requireThreshold(options.minHoldMs ?? GESTURE_REMOTE_DEFAULTS.minHoldMs, 'minHoldMs', false);
  const cooldownMs = requireThreshold(options.cooldownMs ?? GESTURE_REMOTE_DEFAULTS.cooldownMs, 'cooldownMs', true);
  const maxGapMs = requireThreshold(options.maxGapMs ?? GESTURE_REMOTE_DEFAULTS.maxGapMs, 'maxGapMs', false);
  const maxWristSpeedPerSec = requireThreshold(options.maxWristSpeedPerSec ?? GESTURE_REMOTE_DEFAULTS.maxWristSpeedPerSec, 'maxWristSpeedPerSec', false);
  const maxAnchorDrift = requireThreshold(options.maxAnchorDrift ?? GESTURE_REMOTE_DEFAULTS.maxAnchorDrift, 'maxAnchorDrift', false);
  const minVisibility = options.minVisibility ?? GESTURE_REMOTE_DEFAULTS.minVisibility;
  // minBodySpan 會作為速度與位移飄移的分母；若為 0 或 NaN，會算出 NaN 導致 > 比較永遠為 false 而繞過防抖。
  const minBodySpan = requireThreshold(options.minBodySpan ?? GESTURE_REMOTE_DEFAULTS.minBodySpan, 'minBodySpan', false);
  if (!Number.isFinite(minVisibility) || minVisibility < 0 || minVisibility > 1) {
    throw new Error('minVisibility 必須介於 0 與 1 之間。');
  }

  /** @type {HandsFreeGestureType | null} */
  let active = null;
  let holdStartMs = 0;
  /** @type {{ lwX: number, lwY: number, rwX: number, rwY: number } | null} */
  let anchorWrist = null;
  /** @type {{ timeMs: number, lwX: number, lwY: number, rwX: number, rwY: number } | null} */
  let prevWrist = null;
  /** @type {number | null} */
  let lastTriggeredAtMs = null;
  // 觸發後鎖定同一手勢直到放開或切換，避免使用者一直舉著手在冷卻結束後重複誤觸。
  /** @type {HandsFreeGestureType | null} */
  let lockedGesture = null;

  /** @type {GestureMachineSnapshot} */
  let snapshot = {
    status: 'idle',
    gesture: null,
    action: null,
    holdElapsedMs: 0,
    holdProgress: 0,
    cooldownRemainingMs: 0,
    awaitingRelease: false,
    event: null,
    resetReason: null,
  };

  function clearHold() {
    active = null;
    holdStartMs = 0;
    anchorWrist = null;
  }

  /**
   * @param {GestureMachineStatus} status
   * @param {HandsFreeGestureType | null} gesture
   * @param {number} holdElapsedMs
   * @param {number} cooldownRemainingMs
   * @param {boolean} awaitingRelease
   * @param {GestureDetectionEvent | null} event
   * @param {string | null} resetReason
   * @returns {GestureMachineSnapshot}
   */
  function publish(status, gesture, holdElapsedMs, cooldownRemainingMs, awaitingRelease, event, resetReason) {
    const action = gesture ? GESTURE_ACTIONS[gesture].action : null;
    snapshot = {
      status,
      gesture,
      action,
      holdElapsedMs,
      holdProgress: gesture && status !== 'cooldown' ? Math.max(0, Math.min(1, holdElapsedMs / minHoldMs)) : 0,
      cooldownRemainingMs,
      awaitingRelease,
      event,
      resetReason,
    };
    return snapshot;
  }

  /** @param {PoseFrame | null | undefined} frame @returns {GestureMachineSnapshot} */
  function push(frame) {
    if (!frame || !Number.isFinite(frame.timeMs)) {
      // 非有限時間戳必須同步清空上一幀，否則下一幀會算出 NaN 間隔而繞過 maxGapMs 護欄。
      clearHold();
      prevWrist = null;
      const cooling = lastTriggeredAtMs !== null && cooldownMs > 0;
      return publish(cooling ? 'cooldown' : 'idle', null, 0, cooling ? cooldownMs : 0, lockedGesture !== null, null, 'invalid-time');
    }

    const timeMs = frame.timeMs;
    const bodyObserved = readValidatedBodySpan(frame.landmarks, minVisibility, minBodySpan) !== null;
    const gesture = bodyObserved ? classifyStaticGesture(frame.landmarks, { minVisibility, minBodySpan }) : null;
    const wrists = gesture ? readWristPair(frame.landmarks, minVisibility) : null;

    if (lastTriggeredAtMs !== null) {
      const sinceTrigger = timeMs - lastTriggeredAtMs;
      // 若時鐘倒退或非有限，保留冷卻鎖定而不放行重複觸發。
      if (!Number.isFinite(sinceTrigger) || sinceTrigger < 0) {
        clearHold();
        prevWrist = null;
        return publish('cooldown', gesture, 0, cooldownMs, lockedGesture !== null, null, 'non-monotonic-time');
      }
      if (sinceTrigger < cooldownMs) {
        clearHold();
        prevWrist = wrists ? { timeMs, ...wrists } : null;
        // 僅在真的觀測到完整骨架且非鎖定手勢時解除鎖定，避免缺幀或遮擋被誤當放手。
        if (bodyObserved && gesture !== lockedGesture) lockedGesture = null;
        return publish('cooldown', gesture, 0, Math.ceil(cooldownMs - sinceTrigger), lockedGesture !== null, null, 'cooldown');
      }
      lastTriggeredAtMs = null;
    }

    if (!gesture || !wrists) {
      clearHold();
      prevWrist = null;
      // 追蹤遺失（空陣列／遮擋／低可見度）不等於使用者已放下手，必須保留 lockedGesture 防止重連即誤觸。
      if (bodyObserved) lockedGesture = null;
      const locked = lockedGesture !== null;
      return publish(locked ? 'cooldown' : 'idle', null, 0, 0, locked, null, bodyObserved ? null : 'body-lost');
    }

    if (gesture === lockedGesture) {
      clearHold();
      prevWrist = { timeMs, ...wrists };
      return publish('cooldown', gesture, 0, 0, true, null, 'awaiting-release');
    }
    lockedGesture = null;

    if (!prevWrist || !anchorWrist || active !== gesture) {
      active = gesture;
      holdStartMs = timeMs;
      anchorWrist = { ...wrists };
      prevWrist = { timeMs, ...wrists };
      return publish('holding', gesture, 0, 0, false, null, null);
    }

    const dtMs = timeMs - prevWrist.timeMs;
    // 影格斷層或非遞增時間戳視為連續性中斷，必須重新計算穩定停留秒數。
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > maxGapMs) {
      const reason = dtMs > maxGapMs ? 'frame-gap' : 'non-monotonic-time';
      active = gesture;
      holdStartMs = timeMs;
      anchorWrist = { ...wrists };
      prevWrist = { timeMs, ...wrists };
      return publish('holding', gesture, 0, 0, false, null, reason);
    }

    const span = readBodySpan(frame.landmarks, minVisibility, minBodySpan);
    if (span === null) {
      clearHold();
      prevWrist = null;
      return publish('idle', null, 0, 0, false, null, 'body-lost');
    }

    const stepDisp = Math.max(
      Math.hypot(wrists.lwX - prevWrist.lwX, wrists.lwY - prevWrist.lwY),
      Math.hypot(wrists.rwX - prevWrist.rwX, wrists.rwY - prevWrist.rwY),
    );
    // 以每秒相對身高距離判斷速度，同時擋下 60fps 小幅來回甩動與慢速飄移。
    const speedPerSec = (stepDisp / span) / (dtMs / 1000);
    const anchorDrift = Math.max(
      Math.hypot(wrists.lwX - anchorWrist.lwX, wrists.lwY - anchorWrist.lwY),
      Math.hypot(wrists.rwX - anchorWrist.rwX, wrists.rwY - anchorWrist.rwY),
    ) / span;

    if (speedPerSec > maxWristSpeedPerSec || anchorDrift > maxAnchorDrift) {
      const reason = speedPerSec > maxWristSpeedPerSec ? 'wrist-too-fast' : 'anchor-drift';
      active = gesture;
      holdStartMs = timeMs;
      anchorWrist = { ...wrists };
      prevWrist = { timeMs, ...wrists };
      return publish('holding', gesture, 0, 0, false, null, reason);
    }

    prevWrist = { timeMs, ...wrists };
    const heldMs = timeMs - holdStartMs;
    if (heldMs >= minHoldMs) {
      const meta = GESTURE_ACTIONS[gesture];
      const event = {
        gesture,
        action: meta.action,
        label: meta.label,
        gestureLabel: meta.gestureLabel,
        triggeredAtMs: Math.round(timeMs),
        holdDurationMs: Math.round(heldMs),
      };
      clearHold();
      lastTriggeredAtMs = timeMs;
      lockedGesture = gesture;
      return publish('triggered', gesture, heldMs, cooldownMs, true, event, null);
    }

    return publish('holding', gesture, heldMs, 0, false, null, null);
  }

  function reset() {
    clearHold();
    prevWrist = null;
    lastTriggeredAtMs = null;
    lockedGesture = null;
    snapshot = {
      status: 'idle',
      gesture: null,
      action: null,
      holdElapsedMs: 0,
      holdProgress: 0,
      cooldownRemainingMs: 0,
      awaitingRelease: false,
      event: null,
      resetReason: null,
    };
  }

  /**
   * 推論中斷或追蹤暫失時僅清空穩定停留連續性，保留冷卻與同次手勢釋放鎖，防止誤重觸發。
   * @param {string} [reason]
   * @param {number} [timeMs]
   */
  function interruptHold(reason = 'tracking-lost', timeMs = Number.NaN) {
    clearHold();
    prevWrist = null;
    let remaining = 0;
    if (lastTriggeredAtMs !== null && cooldownMs > 0) {
      const sinceTrigger = timeMs - lastTriggeredAtMs;
      if (Number.isFinite(sinceTrigger) && sinceTrigger >= cooldownMs) {
        lastTriggeredAtMs = null;
      } else {
        remaining = Number.isFinite(sinceTrigger) && sinceTrigger >= 0
          ? Math.ceil(cooldownMs - sinceTrigger)
          : cooldownMs;
      }
    }
    const locked = lockedGesture !== null;
    const cooling = remaining > 0;
    return publish(cooling || locked ? 'cooldown' : 'idle', null, 0, remaining, locked, null, reason);
  }

  /** @returns {GestureMachineSnapshot} */
  function getState() {
    return { ...snapshot };
  }

  return { push, reset, interruptHold, getState };
}

/**
 * 批次處理骨架序列並回傳所有觸發事件，共用串流狀態機避免兩套規則漂移。
 * @param {PoseFrame[]} frames
 * @param {GestureStateMachineOptions} [options]
 * @returns {GestureDetectionEvent[]}
 */
export function detectHandsFreeGesture(frames, options = {}) {
  const machine = createGestureStateMachine(options);
  /** @type {GestureDetectionEvent[]} */
  const events = [];
  for (const frame of frames) {
    const result = machine.push(frame);
    if (result.event) events.push(result.event);
  }
  return events;
}
