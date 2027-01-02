/* 檔案用途：驗證免碰手機手勢遙控純邏輯狀態機、誤觸防呆、冷卻鎖定與相機資源釋放。所在層：純合成單元測試。主要關聯：web/gesture-remote.js、web/gesture-remote-ui.js。 */
import { describe, expect, test } from 'bun:test';
import {
  classifyStaticGesture,
  createGestureStateMachine,
  detectHandsFreeGesture,
  GESTURE_ACTIONS,
  nextSlowPracticeRate,
  type GestureRemoteAction,
  type HandsFreeGestureType,
  type LandmarkPoint,
  type PoseFrame,
} from '../../web/gesture-remote.js';
import {
  createGestureRemoteController,
  stopMediaStream,
} from '../../web/gesture-remote-ui.js';

function makeStaticPose(gesture: HandsFreeGestureType): LandmarkPoint[] {
  const lm: LandmarkPoint[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.98 }));
  lm[11] = { x: 0.44, y: 0.34, visibility: 0.98 };
  lm[12] = { x: 0.56, y: 0.34, visibility: 0.98 };
  lm[23] = { x: 0.46, y: 0.52, visibility: 0.98 };
  lm[24] = { x: 0.54, y: 0.52, visibility: 0.98 };
  lm[27] = { x: 0.45, y: 0.80, visibility: 0.98 };
  lm[28] = { x: 0.55, y: 0.80, visibility: 0.98 };

  if (gesture === 'raise_right_hand') {
    lm[13] = { x: 0.41, y: 0.42, visibility: 0.98 };
    lm[15] = { x: 0.41, y: 0.49, visibility: 0.98 };
    lm[14] = { x: 0.58, y: 0.27, visibility: 0.98 };
    lm[16] = { x: 0.58, y: 0.18, visibility: 0.98 };
  } else if (gesture === 'arms_cross_overhead') {
    lm[13] = { x: 0.42, y: 0.24, visibility: 0.98 };
    lm[14] = { x: 0.58, y: 0.24, visibility: 0.98 };
    lm[15] = { x: 0.52, y: 0.16, visibility: 0.98 };
    lm[16] = { x: 0.48, y: 0.16, visibility: 0.98 };
  } else {
    lm[13] = { x: 0.35, y: 0.44, visibility: 0.98 };
    lm[14] = { x: 0.65, y: 0.44, visibility: 0.98 };
    lm[15] = { x: 0.45, y: 0.52, visibility: 0.98 };
    lm[16] = { x: 0.55, y: 0.52, visibility: 0.98 };
  }
  return lm;
}

function makeNeutralPose(): LandmarkPoint[] {
  const lm = makeStaticPose('raise_right_hand');
  lm[14] = { x: 0.59, y: 0.42, visibility: 0.98 };
  lm[16] = { x: 0.59, y: 0.49, visibility: 0.98 };
  return lm;
}

function makeSequence(
  gesture: HandsFreeGestureType | 'neutral',
  startMs: number,
  durationMs: number,
  fps = 10,
): PoseFrame[] {
  const stepMs = 1000 / fps;
  const count = Math.floor(durationMs / stepMs) + 1;
  const frames: PoseFrame[] = [];
  for (let i = 0; i < count; i++) {
    frames.push({
      timeMs: startMs + i * stepMs,
      landmarks: gesture === 'neutral' ? makeNeutralPose() : makeStaticPose(gesture),
    });
  }
  return frames;
}

function makeDynamicDanceSequence(variantIndex: number, durationMs = 4000, fps = 16): PoseFrame[] {
  const stepMs = 1000 / fps;
  const count = Math.floor(durationMs / stepMs) + 1;
  const phase = variantIndex * 0.7;
  const armBias = ((variantIndex % 5) - 2) * 0.08;
  const frames: PoseFrame[] = [];

  for (let i = 0; i < count; i++) {
    const t = i / fps;
    const lm = makeNeutralPose();
    lm[15].y = Math.max(0.1, Math.min(0.85, lm[15].y + armBias + 0.06 * Math.sin(3.5 * t + phase)));
    lm[16].y = Math.max(0.1, Math.min(0.85, lm[16].y - armBias + 0.06 * Math.cos(2.7 * t + phase)));
    lm[27].x += 0.04 * Math.sin(4.1 * t + phase);
    lm[28].x -= 0.04 * Math.sin(4.1 * t + phase);
    // 模擬舞者瞬間抬右手甩手，確認動態過程不觸發靜態遙控。
    if (i >= 10 && i < 16) {
      lm[16].y = lm[12].y - 0.12;
      lm[15].y = lm[11].y + 0.06;
    }
    frames.push({ timeMs: i * stepMs, landmarks: lm });
  }
  return frames;
}

interface MockTrack {
  stopCalls: number;
  listeners: Map<string, Array<() => void>>;
  stop: () => void;
  addEventListener: (type: string, handler: () => void, options?: { signal?: AbortSignal }) => void;
  emit: (type: string) => void;
}

function createMockTrack(): MockTrack {
  const listeners = new Map<string, Array<() => void>>();
  const track: MockTrack = {
    stopCalls: 0,
    listeners,
    stop() {
      track.stopCalls++;
    },
    addEventListener(type, handler, options) {
      if (options?.signal?.aborted) return;
      const list = listeners.get(type) ?? [];
      list.push(handler);
      listeners.set(type, list);
      options?.signal?.addEventListener('abort', () => {
        const next = (listeners.get(type) ?? []).filter(item => item !== handler);
        listeners.set(type, next);
      }, { once: true });
    },
    emit(type) {
      const list = [...(listeners.get(type) ?? [])];
      for (const handler of list) handler();
    },
  };
  return track;
}

function createMockStream(trackCount = 2) {
  const tracks = Array.from({ length: trackCount }, () => createMockTrack());
  return {
    tracks,
    getTracks: () => tracks,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeScheduler() {
  let nextId = 1;
  const callbacks = new Map<number, () => void>();
  return {
    schedule: (cb: () => void) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    },
    cancel: (id: number) => {
      callbacks.delete(id);
    },
    pendingCount: () => callbacks.size,
    flushOne: () => {
      const first = callbacks.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      callbacks.delete(id);
      cb();
      return true;
    },
  };
}

describe('免碰手機手勢遙控純邏輯狀態機', () => {
  test('三種靜態控制手勢停留滿 1.5 秒皆準確映射到對應動作', () => {
    const cases: Array<[HandsFreeGestureType, GestureRemoteAction]> = [
      ['raise_right_hand', 'replay_loop'],
      ['arms_cross_overhead', 'toggle_playback'],
      ['hands_on_hips', 'cycle_rate'],
    ];

    for (const [gesture, expectedAction] of cases) {
      expect(classifyStaticGesture(makeStaticPose(gesture))).toBe(gesture);
      const events = detectHandsFreeGesture(makeSequence(gesture, 0, 1800));
      expect(events.length).toBe(1);
      expect(events[0].gesture).toBe(gesture);
      expect(events[0].action).toBe(expectedAction);
      expect(events[0].label).toBe(GESTURE_ACTIONS[gesture].label);
      expect(events[0].triggeredAtMs).toBe(1500);
    }
  });

  test('停留不足門檻不觸發，且回報遞增穩定進度', () => {
    const machine = createGestureStateMachine({ minHoldMs: 1500, cooldownMs: 2500 });
    const frames = makeSequence('raise_right_hand', 0, 1400);
    let lastProgress = -1;

    for (const frame of frames) {
      const snap = machine.push(frame);
      expect(snap.event).toBeNull();
      expect(snap.status).toBe('holding');
      expect(snap.holdProgress).toBeGreaterThanOrEqual(lastProgress);
      lastProgress = snap.holdProgress;
    }
    expect(lastProgress).toBeCloseTo(1400 / 1500, 3);
  });

  test('冷卻與同次手勢鎖定：持續舉手不連發，冷卻期內重舉被擋下，冷卻後可再次觸發', () => {
    const machine = createGestureStateMachine({ minHoldMs: 1500, cooldownMs: 2500 });

    // 1. 連續舉右手 6 秒：即使超過冷卻時間仍要求先放下手，絕不重複觸發。
    const longHold = makeSequence('raise_right_hand', 0, 6000);
    const firstRunEvents = longHold.map(f => machine.push(f).event).filter(Boolean);
    expect(firstRunEvents.length).toBe(1);
    const heldAfterCooldown = machine.getState();
    expect(heldAfterCooldown.status).toBe('cooldown');
    expect(heldAfterCooldown.awaitingRelease).toBe(true);
    expect(heldAfterCooldown.cooldownRemainingMs).toBe(0);

    // 2. 放下手並於冷卻期內重新舉起（模擬新的短冷卻案例）。
    const coolingMachine = createGestureStateMachine({ minHoldMs: 1500, cooldownMs: 2500 });
    for (const f of makeSequence('raise_right_hand', 0, 1500)) coolingMachine.push(f);
    expect(coolingMachine.getState().status).toBe('triggered');

    // 在 t=1600 放下手，於 t=2000–3600 再舉起 1.6 秒（仍落入 t=4000 前的冷卻窗）。
    coolingMachine.push({ timeMs: 1600, landmarks: makeNeutralPose() });
    const blocked = makeSequence('raise_right_hand', 2000, 1600)
      .map(f => coolingMachine.push(f).event)
      .filter(Boolean);
    expect(blocked.length).toBe(0);
    expect(coolingMachine.getState().status).toBe('cooldown');
    expect(coolingMachine.getState().cooldownRemainingMs).toBeGreaterThan(0);

    // 時鐘倒退與 NaN 不得繞過冷卻保護。
    expect(coolingMachine.push({ timeMs: 1000, landmarks: makeStaticPose('raise_right_hand') }).status).toBe('cooldown');
    expect(coolingMachine.push({ timeMs: Number.NaN, landmarks: makeStaticPose('raise_right_hand') }).status).toBe('cooldown');

    // 3. 超過 t=4000 冷卻到期後，完整停留 1.5 秒即可正常再次觸發。
    coolingMachine.push({ timeMs: 4100, landmarks: makeNeutralPose() });
    const secondEvents = makeSequence('raise_right_hand', 4200, 1600)
      .map(f => coolingMachine.push(f).event)
      .filter(Boolean);
    expect(secondEvents.length).toBe(1);
    expect(secondEvents[0]?.triggeredAtMs).toBe(5700);
  });

  test('10 段動態舞蹈負控制誤觸率 0/10，且擋下斷層、60fps 甩動、慢速滑動與低可見度', () => {
    let falseTriggers = 0;
    for (let v = 0; v < 10; v++) {
      falseTriggers += detectHandsFreeGesture(makeDynamicDanceSequence(v, 4000)).length;
    }
    expect(falseTriggers).toBe(0);

    // 孤立兩幀超過 maxGapMs 且混入 NaN 時間戳
    const gapped = makeSequence('raise_right_hand', 0, 100, 10).slice(0, 1);
    gapped.push({ timeMs: Number.NaN, landmarks: makeStaticPose('raise_right_hand') });
    gapped.push({ timeMs: 2000, landmarks: makeStaticPose('raise_right_hand') });
    expect(detectHandsFreeGesture(gapped)).toEqual([]);

    // 60fps 快速來回抖動
    const jitter60fps = makeSequence('raise_right_hand', 0, 1800, 60).map((f, idx) => {
      const lm = Array.from(f.landmarks, p => (p ? { ...p } : undefined));
      if (lm[16]) lm[16].x += 0.008 * Math.sin(idx * 0.7);
      return { timeMs: f.timeMs, landmarks: lm };
    });
    expect(detectHandsFreeGesture(jitter60fps)).toEqual([]);

    // 慢速連續飄移超出起始錨點半徑
    const slowDrift = makeSequence('raise_right_hand', 0, 1800, 10).map((f, idx) => {
      const lm = Array.from(f.landmarks, p => (p ? { ...p } : undefined));
      if (lm[16]) lm[16].x += idx * 0.008;
      return { timeMs: f.timeMs, landmarks: lm };
    });
    expect(detectHandsFreeGesture(slowDrift)).toEqual([]);

    // 非遞增時間戳重置停留
    const nonMonotonic = [
      ...makeSequence('raise_right_hand', 0, 1000),
      ...makeSequence('raise_right_hand', 900, 1000),
    ];
    expect(detectHandsFreeGesture(nonMonotonic)).toEqual([]);

    // 低可見度與骨架過小（遠距遮擋）一律拒絕
    const lowVis = makeStaticPose('raise_right_hand');
    lowVis[16].visibility = 0.1;
    expect(classifyStaticGesture(lowVis)).toBeNull();

    const tinyBody = makeStaticPose('raise_right_hand').map(p => ({ ...p, y: 0.5 + (p.y - 0.5) * 0.05 }));
    expect(classifyStaticGesture(tinyBody)).toBeNull();
  });

  test('降速循環 helper 與參數驗證符合預期', () => {
    expect(nextSlowPracticeRate(1)).toBe(0.75);
    expect(nextSlowPracticeRate(0.75)).toBe(0.5);
    expect(nextSlowPracticeRate(0.5)).toBe(1);
    expect(nextSlowPracticeRate(1.5)).toBe(0.75);
    expect(nextSlowPracticeRate(Number.NaN)).toBe(1);

    expect(() => createGestureStateMachine({ minHoldMs: 0 })).toThrow();
    expect(() => createGestureStateMachine({ cooldownMs: -1 })).toThrow();
    expect(() => createGestureStateMachine({ maxGapMs: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => createGestureStateMachine({ minVisibility: 1.5 })).toThrow();
    expect(() => createGestureStateMachine({ minBodySpan: 0 })).toThrow();
    expect(() => createGestureStateMachine({ minBodySpan: Number.NaN })).toThrow();
    expect(() => createGestureRemoteController({ inferenceErrorBackoffMs: Number.NaN })).toThrow();
    expect(() => createGestureRemoteController({ inferenceErrorBackoffMs: -1 })).toThrow();
    expect(() => createGestureRemoteController({ inferenceErrorBackoffMs: Number.POSITIVE_INFINITY })).toThrow();
  });
});

type MockStream = ReturnType<typeof createMockStream>;

describe('手勢遙控相機隱私與資源釋放', () => {
  test('建立控制器不請求相機，開啟時不要求麥克風，關閉與離頁完整釋放 tracks', async () => {
    let getUserMediaCalls = 0;
    let lastConstraints: MediaStreamConstraints | undefined;
    const stream = createMockStream(2);
    const scheduler = createFakeScheduler();
    let attachedStream: MockStream | null = null;
    const dispatched: Array<{ action: GestureRemoteAction; source: string }> = [];
    let currentTime = 0;
    let pose = makeStaticPose('raise_right_hand');

    const controller = createGestureRemoteController<MockStream>({
      attachPreview: next => {
        attachedStream = next;
      },
      isSecureContext: true,
      mediaDevices: {
        getUserMedia: async constraints => {
          getUserMediaCalls++;
          lastConstraints = constraints;
          return stream;
        },
      },
      now: () => currentTime,
      scheduleFrame: scheduler.schedule,
      cancelFrame: scheduler.cancel,
      estimateLandmarks: async () => pose,
      onAction: (action, _event, source) => dispatched.push({ action, source }),
    });

    // 初始化階段絕不得請求硬體權限。
    expect(getUserMediaCalls).toBe(0);
    expect(controller.isActive()).toBe(false);

    const enabled = await controller.enable();
    expect(enabled).toBe(true);
    expect(getUserMediaCalls).toBe(1);
    expect(lastConstraints?.audio).toBe(false);
    expect(attachedStream).not.toBeNull();
    expect(scheduler.pendingCount()).toBe(1);

    // 連續推送滿 1.5 秒骨架，驗證實際觸發 replay_loop。
    for (let t = 0; t <= 1600; t += 100) {
      currentTime = t;
      controller.processLandmarks(pose, t);
    }
    expect(dispatched).toEqual([{ action: 'replay_loop', source: 'gesture' }]);

    // 關閉後必須完整停止每條 track、清空預覽並取消排程影格。
    controller.disable('使用者關閉');
    expect(controller.isActive()).toBe(false);
    expect(stream.tracks.every(track => track.stopCalls === 1)).toBe(true);
    expect(attachedStream).toBeNull();
    expect(scheduler.pendingCount()).toBe(0);

    // 關閉後即使殘留回呼送入骨架，也不得再次觸發控制。
    pose = makeStaticPose('arms_cross_overhead');
    for (let t = 5000; t <= 7000; t += 100) {
      controller.processLandmarks(pose, t);
    }
    expect(dispatched.length).toBe(1);

    // 手動按鈕路徑仍可正常派發動作。
    controller.triggerManualAction('cycle_rate');
    expect(dispatched.at(-1)).toEqual({ action: 'cycle_rate', source: 'manual' });
  });

  test('授權視窗等待期間取消（遲到串流）、重複開啟與播放失敗都必須立即釋放所有 tracks', async () => {
    const pending = createDeferred<MockStream>();
    let attachedStream: MockStream | null = null;

    const lateController = createGestureRemoteController<MockStream>({
      attachPreview: next => {
        attachedStream = next;
      },
      isSecureContext: true,
      mediaDevices: {
        getUserMedia: async () => pending.promise,
      },
    });

    const enabling = lateController.enable();
    expect(lateController.isActive()).toBe(true);
    lateController.disable('等待權限時取消');
    const lateStream = createMockStream(2);
    pending.resolve(lateStream);
    expect(await enabling).toBe(false);
    expect(lateStream.tracks.every(track => track.stopCalls === 1)).toBe(true);
    expect(attachedStream).toBeNull();

    // 連續兩次 enable() 時，較早完成的舊串流必須被立即釋放，只保留最新串流。
    const firstPending = createDeferred<MockStream>();
    const secondPending = createDeferred<MockStream>();
    let callIndex = 0;
    let currentAttached: MockStream | null = null;
    const raceController = createGestureRemoteController<MockStream>({
      attachPreview: next => {
        currentAttached = next;
      },
      isSecureContext: true,
      mediaDevices: {
        getUserMedia: () => {
          callIndex++;
          return callIndex === 1 ? firstPending.promise : secondPending.promise;
        },
      },
    });
    const firstAttempt = raceController.enable();
    const secondAttempt = raceController.enable();
    const firstStream = createMockStream(1);
    const secondStream = createMockStream(1);
    secondPending.resolve(secondStream);
    firstPending.resolve(firstStream);
    expect(await secondAttempt).toBe(true);
    expect(await firstAttempt).toBe(false);
    expect(firstStream.tracks[0].stopCalls).toBe(1);
    expect(secondStream.tracks[0].stopCalls).toBe(0);
    expect(currentAttached).toBe(secondStream);
    raceController.disable('收尾');
    expect(secondStream.tracks[0].stopCalls).toBe(1);

    // preview.play() 失敗也必須釋放已取得的串流。
    const failStream = createMockStream(1);
    let failAttached: MockStream | null = null;
    const playFailController = createGestureRemoteController<MockStream>({
      attachPreview: async next => {
        failAttached = next;
        if (next) throw new Error('播放預覽失敗');
      },
      isSecureContext: true,
      mediaDevices: {
        getUserMedia: async () => failStream,
      },
    });
    expect(await playFailController.enable()).toBe(false);
    expect(failStream.tracks[0].stopCalls).toBe(1);
    expect(failAttached).toBeNull();
  });

  test('非安全環境拒開相機、軌道中斷自動釋放，且純邏輯模組無網路外傳呼叫', async () => {
    let called = 0;
    const insecure = createGestureRemoteController<MockStream>({
      isSecureContext: false,
      mediaDevices: {
        getUserMedia: async () => {
          called++;
          return createMockStream(1);
        },
      },
    });
    expect(await insecure.enable()).toBe(false);
    expect(called).toBe(0);
    expect(insecure.getState().message).toContain('HTTPS');

    // 軌道 ended 事件應自動釋放並切回關閉狀態。
    const stream = createMockStream(1);
    let attachedStream: MockStream | null = null;
    const interruptController = createGestureRemoteController<MockStream>({
      attachPreview: next => {
        attachedStream = next;
      },
      isSecureContext: true,
      mediaDevices: {
        getUserMedia: async () => stream,
      },
    });
    expect(await interruptController.enable()).toBe(true);
    stream.tracks[0].emit('ended');
    expect(interruptController.isActive()).toBe(false);
    expect(stream.tracks[0].stopCalls).toBe(1);
    expect(attachedStream).toBeNull();

    // 驗證 stopMediaStream 對 null／無軌道安全且可冪等執行。
    expect(stopMediaStream(null)).toBe(0);
    expect(stopMediaStream(undefined)).toBe(0);

    // 確保兩個新產品模組不含任何上傳／聯網 API。
    const fs = await import('node:fs');
    const path = await import('node:path');
    for (const file of ['web/gesture-remote.js', 'web/gesture-remote-ui.js']) {
      const code = fs.readFileSync(path.resolve(import.meta.dir, '../..', file), 'utf8');
      expect(code).not.toMatch(/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon)\s*\(/);
    }
  });

  test('單條 track.stop() 拋錯仍停止剩餘軌道並完整清理狀態', () => {
    const goodTrack = createMockTrack();
    const badTrack = createMockTrack();
    badTrack.stop = () => {
      badTrack.stopCalls++;
      throw new Error('track already detached');
    };
    const stream = { getTracks: () => [badTrack, goodTrack] };
    expect(stopMediaStream(stream)).toBe(1);
    expect(badTrack.stopCalls).toBe(1);
    expect(goodTrack.stopCalls).toBe(1);
  });

  test('onAction 失敗或取消時不誤報「已執行」，且非同步遲到結果不覆蓋關閉後狀態', async () => {
    const lateAction = createDeferred<{ ok: boolean, message?: string }>();
    let callCount = 0;
    const states: Array<{ message: string, lastActionLabel: string | null }> = [];
    const controller = createGestureRemoteController<MockStream>({
      isSecureContext: true,
      mediaDevices: { getUserMedia: async () => createMockStream(1) },
      onAction: () => {
        callCount++;
        if (callCount === 1) return { ok: false, message: '請先載入示範影片，再開始播放。' };
        if (callCount === 2) return lateAction.promise;
        return { ok: true };
      },
      onStateChange: ui => states.push({ message: ui.message, lastActionLabel: ui.lastActionLabel }),
    });

    await controller.triggerManualAction('toggle_playback');
    expect(controller.getState().message).toBe('請先載入示範影片，再開始播放。');
    expect(controller.getState().lastActionLabel).toBeNull();

    // 非同步執行期間關閉控制器，遲到的成功結果不得寫回 lastActionLabel 或蓋掉關閉訊息。
    expect(await controller.enable()).toBe(true);
    const pending = controller.triggerManualAction('replay_loop');
    expect(controller.getState().message).toContain('正在執行');
    controller.disable('已手動關閉');
    lateAction.resolve({ ok: true });
    await pending;
    expect(controller.getState().message).toBe('已手動關閉');
    expect(controller.getState().lastActionLabel).toBeNull();
  });

  test('frame loop 推論失敗具退避節流、live region 不混入浮動百分比，且 onAction 例外不誤報為推論失敗', async () => {
    let nowMs = 0;
    let estimateCalls = 0;
    let shouldFailEstimate = true;
    const scheduler = createFakeScheduler();
    const pose = makeStaticPose('raise_right_hand');
    const controller = createGestureRemoteController<MockStream>({
      attachPreview: () => {},
      isSecureContext: true,
      mediaDevices: { getUserMedia: async () => createMockStream(1) },
      now: () => nowMs,
      scheduleFrame: scheduler.schedule,
      cancelFrame: scheduler.cancel,
      inferenceErrorBackoffMs: 500,
      estimateLandmarks: async () => {
        estimateCalls++;
        if (shouldFailEstimate) throw new Error('model failed');
        return pose;
      },
      onAction: () => {
        throw new Error('區間無效');
      },
    });

    const flushMicrotasks = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(await controller.enable()).toBe(true);
    // 第一次失敗後，退避期間內的後續 frame 不得立刻重試推論。
    scheduler.flushOne();
    await flushMicrotasks();
    expect(estimateCalls).toBe(1);
    expect(controller.getState().message).toContain('本機骨架偵測暫時失敗');

    nowMs = 200;
    scheduler.flushOne();
    await flushMicrotasks();
    expect(estimateCalls).toBe(1);

    // 退避期滿恢復推論；停留期間 message 不含跳動百分比。
    shouldFailEstimate = false;
    for (const t of [600, 1000, 1400, 1800, 2100]) {
      nowMs = t;
      scheduler.flushOne();
      await flushMicrotasks();
      if (t < 2100) {
        expect(controller.getState().message).not.toMatch(/\d+%/);
      }
    }
    // onAction 拋錯必須回報真實動作錯誤，且下一幀進入冷卻時仍保留該錯誤，不可被覆蓋或誤報為「動作已執行」。
    expect(controller.getState().message).toBe('區間無效');
    expect(controller.getState().lastActionLabel).toBeNull();
    nowMs = 2200;
    scheduler.flushOne();
    await flushMicrotasks();
    expect(controller.getState().message).toBe('區間無效');
    nowMs = 4700;
    scheduler.flushOne();
    await flushMicrotasks();
    expect(controller.getState().message).toBe('請先放下雙手回到自然姿勢，再試一次手勢。');
    controller.disable('測試結束');
  });

  test('舊會話 attachPreview 遲到結算不洗掉新會話預覽，且 aborted 動作會離開執行中提示', async () => {
    const firstAttach = createDeferred<void>();
    const firstStream = createMockStream(1);
    const secondStream = createMockStream(1);
    let getCount = 0;
    let attachCount = 0;
    let currentAttached: MockStream | null = null;
    const controller = createGestureRemoteController<MockStream>({
      isSecureContext: true,
      mediaDevices: {
        getUserMedia: async () => {
          getCount++;
          return getCount === 1 ? firstStream : secondStream;
        },
      },
      attachPreview: next => {
        currentAttached = next;
        if (next === firstStream) {
          attachCount++;
          return firstAttach.promise;
        }
      },
      onAction: async () => ({ ok: false, aborted: true }),
    });

    const firstEnable = controller.enable();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(attachCount).toBe(1);
    controller.disable('切換會話');
    expect(await controller.enable()).toBe(true);
    expect(currentAttached).toBe(secondStream);

    // 舊會話的 attachPreview 此時才 resolve，不可呼叫 attachPreview(null) 清空第二會話的畫面。
    firstAttach.resolve();
    expect(await firstEnable).toBe(false);
    expect(currentAttached).toBe(secondStream);
    // stopMediaStream 採冪等防禦：disable() 與遲到結算兩處皆會安全呼叫 stop()，重點是至少釋放一次且未誤停新串流。
    expect(firstStream.tracks[0].stopCalls).toBeGreaterThanOrEqual(1);
    expect(secondStream.tracks[0].stopCalls).toBe(0);

    // aborted 結果須離開「正在執行：…」並顯示已取消。
    await controller.triggerManualAction('replay_loop');
    expect(controller.getState().message).toContain('已取消');
    expect(controller.getState().lastActionLabel).toBeNull();
    controller.disable('收尾');
  });

  test('main.js togglePracticePlayback 在 play 事件遞增 practiceToken 後仍回報成功，且 stopPractice 與暫停會取消遲到提示', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const vm = await import('node:vm');
    const source = fs.readFileSync(path.resolve(import.meta.dir, '../..', 'web/main.js'), 'utf8');
    const startIdx = source.indexOf('function clearPracticeWatch()');
    const endIdx = source.indexOf("$('loop').addEventListener");
    const stopIdx = source.indexOf('function stopPractice()');
    const fnIdx = source.indexOf('function togglePracticePlayback(');
    expect(startIdx).toBeGreaterThan(-1);
    expect(stopIdx).toBeGreaterThan(startIdx);
    expect(fnIdx).toBeGreaterThan(stopIdx);
    expect(endIdx).toBeGreaterThan(fnIdx);
    const clearWatchEnd = source.indexOf('function ', startIdx + 1);
    const applyIdx = source.indexOf('function applyPracticeSettings()', stopIdx);
    expect(clearWatchEnd).toBeGreaterThan(startIdx);
    expect(applyIdx).toBeGreaterThan(stopIdx);
    // 分別擷取 clearPracticeWatch 與 stopPractice，避免合併進 #320／#303 後誤把中間無關的 recall／beatGuide 函式一起帶進 VM 沙盒。
    const clearWatchSrc = `${source.slice(startIdx, clearWatchEnd)}\n${source.slice(stopIdx, applyIdx)}`;
    const toggleSrc = source.slice(fnIdx, endIdx);

    let lastStatus = '';
    const deferredPlay = createDeferred<void>();
    let playImpl: () => Promise<void> = () => deferredPlay.promise;
    const ref = {
      paused: true,
      pause() {
        ref.paused = true;
      },
      play() {
        ref.paused = false;
        return playImpl();
      },
      cancelVideoFrameCallback() {},
    };
    const context: {
      active: null,
      looping: boolean,
      practiceStarting: boolean,
      practiceController: null,
      practiceSeek: null,
      practiceFrame: undefined,
      practiceFrameUsesVideo: boolean,
      practiceToken: number,
      practicePlaybackSession: number,
      referenceDurationMs: number,
      storageUnconfirmed: () => boolean,
      $: () => { textContent: string, checked?: boolean },
      recallState: null,
      setRecallPeek: (state: null, _peek: boolean) => null,
      stopBeatGuide: (_options?: { close?: boolean }) => void,
      voiceCue: { cancel: () => void },
      suppressStopPracticeVoiceCancel: boolean,
      isRampRunning: () => boolean,
      isRampPaused: () => boolean,
      rampOwnsPlayback: () => boolean,
      stopRampInternal: (_resetToIdle: boolean) => void,
      renderRecallMask: () => void,
      updateStopControl: () => void,
      applyPracticeSettings: () => void,
      status: (msg: string) => void,
      reference: typeof ref,
      cancelAnimationFrame: () => void,
      clearPracticeWatch?: () => void,
      stopPractice?: () => void,
      togglePracticePlayback?: (src: 'gesture' | 'manual') => Promise<{ ok: boolean, aborted?: boolean }>,
    } = {
      active: null,
      looping: false,
      practiceStarting: false,
      practiceController: null,
      practiceSeek: null,
      practiceFrame: undefined,
      practiceFrameUsesVideo: false,
      practiceToken: 0,
      practicePlaybackSession: 0,
      referenceDurationMs: 10000,
      storageUnconfirmed: () => false,
      $: () => ({ textContent: '', checked: false }),
      // 補齊 main.js 合併 #320 盲練遮罩、#303 拍點引導、#311 自動爬坡與 #354 語音提示後在 stopPractice()／togglePracticePlayback() 新增的協作函式 stub，保留原有全部斷言。
      recallState: null,
      setRecallPeek: () => null,
      stopBeatGuide: () => {},
      voiceCue: { cancel: () => {} },
      suppressStopPracticeVoiceCancel: false,
      isRampRunning: () => false,
      isRampPaused: () => false,
      rampOwnsPlayback: () => false,
      stopRampInternal: () => {},
      renderRecallMask: () => {},
      updateStopControl: () => {},
      applyPracticeSettings: () => {},
      status: (msg: string) => { lastStatus = msg; },
      reference: ref,
      cancelAnimationFrame: () => {},
    };
    // 模擬 HTMLMediaElement 在 play() resolve 前先觸發 play 事件並透過 watchPractice() 呼叫 clearPracticeWatch()。
    playImpl = () => {
      context.clearPracticeWatch?.();
      return deferredPlay.promise;
    };
    vm.runInNewContext(`${clearWatchSrc}\n${toggleSrc}`, context);
    expect(typeof context.togglePracticePlayback).toBe('function');
    expect(typeof context.stopPractice).toBe('function');
    const toggle = context.togglePracticePlayback;
    const stopPractice = context.stopPractice;
    if (!toggle || !stopPractice) throw new Error('expected extracted practice functions');

    // 1. 正常 resume：即使 practiceToken 因 play 事件遞增，仍須回傳 ok: true 並更新狀態。
    const first = toggle('gesture');
    expect(context.practiceToken).toBeGreaterThan(0);
    deferredPlay.resolve();
    expect(await first).toEqual({ ok: true });
    expect(lastStatus).toBe('已透過手勢遙控繼續播放。');

    // 2. 播放啟動期間呼叫 stopPractice()：遲到 resolve 不得覆蓋狀態。
    const secondPlay = createDeferred<void>();
    ref.paused = true;
    playImpl = () => secondPlay.promise;
    lastStatus = '已停止';
    const second = toggle('manual');
    stopPractice();
    secondPlay.resolve();
    expect(await second).toEqual({ ok: false, aborted: true });
    expect(lastStatus).toBe('已停止');
  });

  test('推論失敗與缺幀不清除冷卻與釋放鎖，且 pending 指令在冷卻到期後仍保留執行中狀態', async () => {
    // 1. 空幀／遮擋不等於放手：lockedGesture 必須保留直到觀測到完整自然姿勢。
    const machine = createGestureStateMachine({ minHoldMs: 1500, cooldownMs: 2500 });
    for (const f of makeSequence('raise_right_hand', 0, 1500)) machine.push(f);
    expect(machine.getState().status).toBe('triggered');
    const lost = machine.push({ timeMs: 1600, landmarks: [] });
    expect(lost.status).toBe('cooldown');
    expect(lost.awaitingRelease).toBe(true);
    const retriggeredWithoutRelease = makeSequence('raise_right_hand', 4100, 1600)
      .map(f => machine.push(f).event)
      .filter(Boolean);
    expect(retriggeredWithoutRelease).toEqual([]);
    // 完整觀測到自然姿勢後才解除鎖定，並於下一次停留 1.5 秒正常觸發。
    machine.push({ timeMs: 5800, landmarks: makeNeutralPose() });
    const afterRelease = makeSequence('raise_right_hand', 5900, 1500)
      .map(f => machine.push(f).event)
      .filter(Boolean);
    expect(afterRelease.length).toBe(1);

    // 2. frame loop 推論失敗保留冷卻與鎖定（不可在 t=3600ms 誤重觸發），且恢復後未放手仍不觸發。
    let nowMs = 0;
    let shouldFail = false;
    let latestMessage = '';
    const scheduler = createFakeScheduler();
    let actionCalls = 0;
    const ctrl = createGestureRemoteController({
      isSecureContext: true,
      now: () => nowMs,
      scheduleFrame: scheduler.schedule,
      cancelFrame: scheduler.cancel,
      attachPreview: async () => {},
      mediaDevices: { getUserMedia: async () => createMockStream(1) },
      estimateLandmarks: async () => {
        if (shouldFail) throw new Error('synthetic pose error');
        return makeStaticPose('raise_right_hand');
      },
      onAction: () => {
        actionCalls++;
        return { ok: true };
      },
      onStateChange: ui => { latestMessage = ui.message; },
      minHoldMs: 1500,
      cooldownMs: 2500,
      inferenceErrorBackoffMs: 100,
    });
    expect(await ctrl.enable()).toBe(true);
    const step = async (t: number) => {
      nowMs = t;
      scheduler.flushOne();
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    for (let t = 0; t <= 1500; t += 150) await step(t);
    expect(actionCalls).toBe(1);
    shouldFail = true;
    await step(1600);
    expect(latestMessage).toContain('暫時失敗');
    shouldFail = false;
    for (let t = 2100; t <= 4200; t += 150) await step(t);
    expect(actionCalls).toBe(1);
    ctrl.disable();

    // 3. pending async onAction 跨越冷卻到期（t=4000ms 仍持續舉手）時，不得覆蓋為「再試一次手勢」。
    const pendingAction = createDeferred<{ ok: boolean }>();
    let pendingMessage = '';
    const pendingCtrl = createGestureRemoteController({
      isSecureContext: true,
      now: () => nowMs,
      scheduleFrame: scheduler.schedule,
      cancelFrame: scheduler.cancel,
      attachPreview: async () => {},
      mediaDevices: { getUserMedia: async () => createMockStream(1) },
      onAction: () => pendingAction.promise,
      onStateChange: ui => { pendingMessage = ui.message; },
      minHoldMs: 1500,
      cooldownMs: 2500,
    });
    expect(await pendingCtrl.enable()).toBe(true);
    for (const f of makeSequence('raise_right_hand', 0, 1500)) pendingCtrl.processLandmarks(f.landmarks, f.timeMs);
    expect(pendingMessage).toContain('正在執行');
    pendingCtrl.processLandmarks(makeStaticPose('raise_right_hand'), 4000);
    expect(pendingMessage).toContain('正在執行');
    pendingAction.resolve({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(pendingMessage).toContain('已執行');
    pendingCtrl.disable();
  });
});
