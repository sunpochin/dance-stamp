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
});
