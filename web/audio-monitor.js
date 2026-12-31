/* 檔案用途：雙軌預覽音訊監聽增益、聲道分配與單例節點管理（僅限預覽，不影響 VS 匯出）。所在層：純音訊邏輯與輕量 WebAudio 路由。主要關聯：main.js、RECORD_COMPARE.md。 */

/** @typedef {'reference' | 'self' | 'blend' | 'split-lr'} MonitorMode */
/** @typedef {'native' | 'stereo-panner' | 'channel-merger' | 'native-fallback' | 'export-locked'} MonitorRoute */
/** @typedef {null | 'safari-native-audio' | 'no-split-node'} MonitorFallbackReason */
/** @typedef {{ mode: MonitorMode, blendReference: number, blendSelf: number }} MonitorState */
/**
 * @typedef {{
 *   exporting?: boolean,
 *   practicing?: boolean,
 *   allowElementSource?: boolean,
 *   hasStereoPanner?: boolean,
 *   hasChannelMerger?: boolean,
 * }} MonitorOptions
 */
/**
 * @typedef {{
 *   mode: MonitorMode,
 *   route: MonitorRoute,
 *   referenceGain: number,
 *   selfGain: number,
 *   referenceMuted: boolean,
 *   selfMuted: boolean,
 *   referencePan: number,
 *   selfPan: number,
 *   limiterScale: number,
 *   fallbackReason: MonitorFallbackReason,
 * }} MonitorPlan
 */
/**
 * @typedef {{
 *   context: AudioContext,
 *   source: MediaElementAudioSourceNode,
 * }} CachedMediaSource
 */

export const MONITOR_MODES = /** @type {const} */ (['reference', 'self', 'blend', 'split-lr']);
export const DEFAULT_BLEND = /** @type {const} */ ({ reference: 0.7, self: 0.5 });

// HTMLMediaElement 一生只能呼叫一次 createMediaElementSource；改以模組級 WeakMap 鎖住所有權，避免重試或重掛監聽時拋錯。
/** @type {WeakMap<HTMLMediaElement, CachedMediaSource>} */
const elementSources = new WeakMap();

/** @param {unknown} value @param {number} [fallback] */
export function clampUnit(value, fallback = 0) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, num));
}

/** @param {unknown} value @returns {MonitorMode} */
export function normalizeMonitorMode(value) {
  return value === 'self' || value === 'blend' || value === 'split-lr' ? value : 'reference';
}

/** @param {Partial<MonitorState>} [input] @returns {MonitorState} */
export function normalizeMonitorState(input = {}) {
  return {
    mode: normalizeMonitorMode(input.mode),
    blendReference: clampUnit(input.blendReference, DEFAULT_BLEND.reference),
    blendSelf: clampUnit(input.blendSelf, DEFAULT_BLEND.self),
  };
}

/**
 * 計算雙軌混音增益與防爆音縮放係數；總和超過 1 時等比縮小，維持使用者設定比例。
 * @param {number} blendReference
 * @param {number} blendSelf
 */
function computeBlendGains(blendReference, blendSelf) {
  const ref = clampUnit(blendReference, DEFAULT_BLEND.reference);
  const slf = clampUnit(blendSelf, DEFAULT_BLEND.self);
  const sum = ref + slf;
  const limiterScale = sum > 1 ? 1 / sum : 1;
  const referenceGain = ref * limiterScale;
  const selfGain = slf * limiterScale;
  return {
    referenceGain,
    selfGain,
    referenceMuted: referenceGain === 0,
    selfMuted: selfGain === 0,
    limiterScale,
  };
}

/**
 * 純函式計算預覽音訊增益、靜音狀態與聲道路由；不直接觸碰 DOM 或 AudioContext。
 * @param {Partial<MonitorState>} [input]
 * @param {MonitorOptions} [options]
 * @returns {MonitorPlan}
 */
export function computeMonitorGains(input = {}, options = {}) {
  const state = normalizeMonitorState(input);
  if (options.exporting) {
    // VS 匯出期間強制封鎖預覽監聽喇叭與自己音軌，確保匯出與回放皆不混入自己現場音。
    return {
      mode: state.mode,
      route: 'export-locked',
      referenceGain: 0,
      selfGain: 0,
      referenceMuted: true,
      selfMuted: true,
      referencePan: 0,
      selfPan: 0,
      limiterScale: 1,
      fallbackReason: null,
    };
  }
  if (options.practicing || state.mode === 'reference') {
    // 單片練習／錄影／預設模式皆只聽老師原音，與現行既有行為完全一致。
    return {
      mode: state.mode,
      route: 'native',
      referenceGain: 1,
      selfGain: 0,
      referenceMuted: false,
      selfMuted: true,
      referencePan: 0,
      selfPan: 0,
      limiterScale: 1,
      fallbackReason: null,
    };
  }
  if (state.mode === 'self') {
    return {
      mode: state.mode,
      route: 'native',
      referenceGain: 0,
      selfGain: 1,
      referenceMuted: true,
      selfMuted: false,
      referencePan: 0,
      selfPan: 0,
      limiterScale: 1,
      fallbackReason: null,
    };
  }
  if (state.mode === 'blend') {
    const blend = computeBlendGains(state.blendReference, state.blendSelf);
    return {
      mode: state.mode,
      route: 'native',
      referenceGain: blend.referenceGain,
      selfGain: blend.selfGain,
      referenceMuted: blend.referenceMuted,
      selfMuted: blend.selfMuted,
      referencePan: 0,
      selfPan: 0,
      limiterScale: blend.limiterScale,
      fallbackReason: null,
    };
  }
  // split-lr：Safari 有界音訊路徑禁掛 MediaElementAudioSourceNode，避免永久重觸發開頭漏音。
  if (options.allowElementSource === false) {
    const blend = computeBlendGains(state.blendReference, state.blendSelf);
    return {
      mode: state.mode,
      route: 'native-fallback',
      referenceGain: blend.referenceGain,
      selfGain: blend.selfGain,
      referenceMuted: blend.referenceMuted,
      selfMuted: blend.selfMuted,
      referencePan: 0,
      selfPan: 0,
      limiterScale: blend.limiterScale,
      fallbackReason: 'safari-native-audio',
    };
  }
  if (options.hasStereoPanner !== false) {
    return {
      mode: state.mode,
      route: 'stereo-panner',
      referenceGain: 1,
      selfGain: 1,
      referenceMuted: false,
      selfMuted: false,
      referencePan: -1,
      selfPan: 1,
      limiterScale: 1,
      fallbackReason: null,
    };
  }
  if (options.hasChannelMerger !== false) {
    return {
      mode: state.mode,
      route: 'channel-merger',
      referenceGain: 1,
      selfGain: 1,
      referenceMuted: false,
      selfMuted: false,
      referencePan: -1,
      selfPan: 1,
      limiterScale: 1,
      fallbackReason: null,
    };
  }
  const blend = computeBlendGains(state.blendReference, state.blendSelf);
  return {
    mode: state.mode,
    route: 'native-fallback',
    referenceGain: blend.referenceGain,
    selfGain: blend.selfGain,
    referenceMuted: blend.referenceMuted,
    selfMuted: blend.selfMuted,
    referencePan: 0,
    selfPan: 0,
    limiterScale: blend.limiterScale,
    fallbackReason: 'no-split-node',
  };
}

/**
 * 產生 `#audio-status` 顯示文案；預設 reference 模式保留既有偵測文字以相容既有檢查。
 * @param {MonitorPlan} plan
 * @param {boolean | undefined} hasReferenceAudio
 */
export function formatReferenceAudioStatus(plan, hasReferenceAudio) {
  if (plan.mode === 'reference') {
    return hasReferenceAudio === false
      ? '老師影片未偵測到音軌，將輸出無聲影片；我的影片不混音。'
      : hasReferenceAudio === true
        ? '只播放老師影片的聲音，我的影片靜音。'
        : '只使用老師影片音訊；沒有音軌時輸出無聲。請下載後重播確認聲音。';
  }
  return formatMonitorControlStatus(plan);
}

/**
 * 產生監聽控制區狀態文字，明確提醒僅影響預覽且不改變 VS 匯出規格。
 * @param {MonitorPlan} plan
 */
export function formatMonitorControlStatus(plan) {
  if (plan.route === 'export-locked') {
    return 'VS 匯出中：已暫時靜音預覽監聽與自己音軌，成檔仍只含老師音訊。';
  }
  if (plan.mode === 'reference') {
    return '僅限預覽：老師原音 100%、自己靜音。VS 匯出仍只含老師音訊。';
  }
  if (plan.mode === 'self') {
    return '僅限預覽：只播放我的練習片現場音（檢查腳步與口頭數拍）。VS 匯出仍只含老師音訊。';
  }
  if (plan.mode === 'blend') {
    const refPct = Math.round(plan.referenceGain * 100);
    const selfPct = Math.round(plan.selfGain * 100);
    const protectedText = plan.limiterScale < 1 ? '（已套用防爆音縮放）' : '';
    return `僅限預覽：雙軌混音 老師 ${refPct}% ／ 自己 ${selfPct}%${protectedText}。VS 匯出仍只含老師音訊。`;
  }
  if (plan.fallbackReason === 'safari-native-audio') {
    const refPct = Math.round(plan.referenceGain * 100);
    const selfPct = Math.round(plan.selfGain * 100);
    return `Safari 為避免匯出漏音不啟用硬分軌，已僅限預覽改用防爆音雙軌混音（老師 ${refPct}% ／ 自己 ${selfPct}%）。VS 匯出仍只含老師音訊。`;
  }
  if (plan.fallbackReason === 'no-split-node') {
    const refPct = Math.round(plan.referenceGain * 100);
    const selfPct = Math.round(plan.selfGain * 100);
    return `此瀏覽器不支援左右分軌節點，已僅限預覽改用防爆音雙軌混音（老師 ${refPct}% ／ 自己 ${selfPct}%）。VS 匯出仍只含老師音訊。`;
  }
  if (plan.route === 'channel-merger') {
    return '僅限預覽（耳機左右分軌／聲道合併備援）：左耳老師音樂、右耳自己現場音。VS 匯出仍只含老師音訊。';
  }
  return '僅限預覽（耳機左右分軌）：左耳老師音樂、右耳自己現場音。VS 匯出仍只含老師音訊。';
}

/** @param {AudioNode | null | undefined} node @param {AudioNode | null | undefined} [target] */
function safeDisconnect(node, target) {
  if (!node) return;
  try {
    if (target) node.disconnect(target);
    else node.disconnect();
  } catch {
    // 節點可能尚未連線或已斷開，忽略避免影響狀態切換與收尾。
  }
}

/**
 * 取得或單例建立某個 video 對應的 MediaElementAudioSourceNode。
 * 若該元素已綁定到不同 AudioContext，回傳 null 以免拋出 InvalidStateError。
 * @param {AudioContext} context
 * @param {HTMLMediaElement} media
 * @returns {MediaElementAudioSourceNode | null}
 */
function getOrCreateSource(context, media) {
  const existing = elementSources.get(media);
  if (existing) return existing.context === context ? existing.source : null;
  const source = context.createMediaElementSource(media);
  elementSources.set(media, { context, source });
  return source;
}

/**
 * 建立雙軌預覽監聽控制器；預設在未啟用 split-lr 時不對 self 建立任何 WebAudio 節點。
 * @param {{
 *   reference: HTMLMediaElement,
 *   self: HTMLMediaElement,
 *   allowElementSource?: boolean,
 * }} config
 */
export function createAudioMonitor(config) {
  const { reference, self, allowElementSource = true } = config;
  /** @type {MonitorState} */
  let state = normalizeMonitorState();
  /** @type {AudioContext | null} */
  let audioContext = null;
  /** @type {GainNode | null} */
  let refGain = null;
  /** @type {MediaElementAudioSourceNode | null} */
  let refSource = null;
  /** @type {MediaElementAudioSourceNode | null} */
  let selfSource = null;
  /** @type {GainNode | null} */
  let selfGain = null;
  /** @type {StereoPannerNode | null} */
  let refPanner = null;
  /** @type {StereoPannerNode | null} */
  let selfPanner = null;
  /** @type {ChannelMergerNode | null} */
  let merger = null;
  /** @type {'direct' | 'stereo-panner' | 'channel-merger'} */
  let graphRoute = 'direct';
  let splitGraphUnavailable = false;
  /** @type {{ muted: boolean, volume: number } | null} */
  let nativeReferenceSnapshot = null;

  /** @param {AudioContext} context */
  const capabilities = context => ({
    hasStereoPanner: typeof context?.createStereoPanner === 'function',
    hasChannelMerger: typeof context?.createChannelMerger === 'function',
  });

  /**
   * 綁定主程式已建立的共用 AudioContext 與老師來源節點，絕不重複呼叫 createMediaElementSource(reference)。
   * @param {{
   *   context: AudioContext,
   *   referenceSource: MediaElementAudioSourceNode,
   *   referenceGain: GainNode,
   * }} attached
   */
  function attach(attached) {
    audioContext = attached.context;
    refSource = attached.referenceSource;
    refGain = attached.referenceGain;
    // 同步寫入模組級 WeakMap，保證其他入口也不會再次對同一 reference 元素建立來源節點。
    if (!elementSources.has(reference)) {
      elementSources.set(reference, { context: attached.context, source: attached.referenceSource });
    }
  }

  /** @param {MonitorOptions} [options] @returns {MonitorPlan} */
  function plan(options = {}) {
    // 執行期建立或接線分軌節點失敗後，plan() 必須同步反映降級，避免介面誤稱左右分軌成功。
    const caps = splitGraphUnavailable
      ? { hasStereoPanner: false, hasChannelMerger: false }
      : audioContext
        ? capabilities(audioContext)
        : {
            hasStereoPanner: typeof globalThis.StereoPannerNode === 'function',
            hasChannelMerger: typeof globalThis.ChannelMergerNode === 'function',
          };
    return computeMonitorGains(state, {
      allowElementSource,
      hasStereoPanner: caps.hasStereoPanner,
      hasChannelMerger: caps.hasChannelMerger,
      ...options,
    });
  }

  function ensureSelfGraph() {
    if (!audioContext || !allowElementSource) return false;
    try {
      if (!selfSource) {
        selfSource = getOrCreateSource(audioContext, self);
        if (!selfSource) return false;
      }
      if (!selfGain) {
        selfGain = audioContext.createGain();
        selfSource.connect(selfGain);
        selfGain.connect(audioContext.destination);
      }
      return true;
    } catch {
      return false;
    }
  }

  function restoreDirectGraph() {
    if (!audioContext) return;
    if (graphRoute === 'stereo-panner') {
      if (refPanner) refPanner.pan.value = 0;
      if (selfPanner) selfPanner.pan.value = 0;
      return;
    }
    if (graphRoute === 'channel-merger') {
      if (refGain && merger) safeDisconnect(refGain, merger);
      if (selfGain && merger) safeDisconnect(selfGain, merger);
      if (merger) safeDisconnect(merger, audioContext.destination);
      if (refGain) refGain.connect(audioContext.destination);
      if (selfGain) selfGain.connect(audioContext.destination);
      graphRoute = 'direct';
    }
  }

  function rollbackToDirectGraph() {
    if (!audioContext) return;
    if (refPanner) {
      safeDisconnect(refGain, refPanner);
      safeDisconnect(refPanner, audioContext.destination);
    }
    if (selfPanner) {
      safeDisconnect(selfGain, selfPanner);
      safeDisconnect(selfPanner, audioContext.destination);
    }
    if (merger) {
      safeDisconnect(refGain, merger);
      safeDisconnect(selfGain, merger);
      safeDisconnect(merger, audioContext.destination);
    }
    refPanner = null;
    selfPanner = null;
    merger = null;
    if (refGain) {
      safeDisconnect(refGain, audioContext.destination);
      refGain.connect(audioContext.destination);
    }
    if (selfGain) {
      safeDisconnect(selfGain, audioContext.destination);
      selfGain.connect(audioContext.destination);
    }
    graphRoute = 'direct';
  }

  /** @param {MonitorPlan} next */
  function activateSplitGraph(next) {
    if (!audioContext || !refGain || !refSource) return false;
    if (!ensureSelfGraph() || !selfGain) return false;
    try {
      if (next.route === 'stereo-panner') {
        if (graphRoute === 'channel-merger') restoreDirectGraph();
        if (!refPanner || !selfPanner) {
          const nextRefPanner = audioContext.createStereoPanner();
          const nextSelfPanner = audioContext.createStereoPanner();
          refPanner = nextRefPanner;
          selfPanner = nextSelfPanner;
          safeDisconnect(refGain, audioContext.destination);
          refGain.connect(nextRefPanner);
          nextRefPanner.connect(audioContext.destination);
          safeDisconnect(selfGain, audioContext.destination);
          selfGain.connect(nextSelfPanner);
          nextSelfPanner.connect(audioContext.destination);
          graphRoute = 'stereo-panner';
        }
        refPanner.pan.value = next.referencePan;
        selfPanner.pan.value = next.selfPan;
        return true;
      }
      if (next.route === 'channel-merger') {
        if (graphRoute !== 'channel-merger') {
          if (!merger) merger = audioContext.createChannelMerger(2);
          // 由直連或 StereoPanner 切換至 ChannelMerger 時先斷舊輸出，避免左右耳疊加造成雙倍音量。
          if (graphRoute === 'stereo-panner') {
            if (refPanner) {
              safeDisconnect(refGain, refPanner);
              safeDisconnect(refPanner, audioContext.destination);
            }
            if (selfPanner) {
              safeDisconnect(selfGain, selfPanner);
              safeDisconnect(selfPanner, audioContext.destination);
            }
            refPanner = null;
            selfPanner = null;
          } else {
            safeDisconnect(refGain, audioContext.destination);
            safeDisconnect(selfGain, audioContext.destination);
          }
          refGain.connect(merger, 0, 0);
          selfGain.connect(merger, 0, 1);
          merger.connect(audioContext.destination);
          graphRoute = 'channel-merger';
        }
        return true;
      }
    } catch {
      // 建立或接線失敗時立即還原直連，防止斷線後預覽永久靜音，並退回混音降級。
      rollbackToDirectGraph();
      return false;
    }
    return false;
  }

  /**
   * 開始共同預覽前保存原生老師音量與靜音狀態，避免 Safari 無節點路徑覆蓋使用者手動靜音。
   */
  function captureNativeReference() {
    if (refSource || nativeReferenceSnapshot) return;
    nativeReferenceSnapshot = { muted: reference.muted, volume: reference.volume };
  }

  function restoreNativeReference() {
    if (refSource || !nativeReferenceSnapshot) return;
    reference.muted = nativeReferenceSnapshot.muted;
    reference.volume = nativeReferenceSnapshot.volume;
    nativeReferenceSnapshot = null;
  }

  /**
   * 套用當前監聽狀態到原生媒體屬性或 WebAudio 節點。
   * @param {MonitorOptions} [options]
   * @returns {MonitorPlan}
   */
  function apply(options = {}) {
    let next = plan(options);
    const useSplit = next.route === 'stereo-panner' || next.route === 'channel-merger';
    if (useSplit && audioContext && refSource && refGain) {
      if (!activateSplitGraph(next)) {
        splitGraphUnavailable = true;
        next = computeMonitorGains(state, {
          allowElementSource,
          ...options,
          hasStereoPanner: false,
          hasChannelMerger: false,
        });
      }
    } else if (audioContext && refGain) {
      restoreDirectGraph();
    }

    // 老師端：已掛 element source（非 Safari）一律只改監聽 GainNode，絕不碰 reference.muted 以免影響 audioDestination 匯出。
    if (refSource && refGain) {
      refGain.gain.value = next.referenceGain;
    } else if (!options.exporting) {
      if (options.practicing) {
        restoreNativeReference();
      } else {
        captureNativeReference();
        reference.muted = next.referenceMuted;
        reference.volume = next.referenceGain;
      }
    }

    // 自己端：未掛 element source 時走零節點原生 .muted/.volume；一旦建立過則統一交由 selfGain 並將原生 volume 固定為 1 避免雙重衰減。
    if (selfSource && selfGain) {
      selfGain.gain.value = next.selfGain;
      self.muted = next.selfMuted;
      self.volume = 1;
    } else {
      self.muted = next.selfMuted;
      self.volume = next.selfGain;
    }
    return next;
  }

  /** @param {Partial<MonitorState>} partial */
  function setState(partial) {
    state = normalizeMonitorState({ ...state, ...partial });
    return { ...state };
  }

  function getState() {
    return { ...state };
  }

  /** 斷開本控制器附加之分軌節點並還原老師直連，不關閉主程式共用的 AudioContext。 */
  function dispose() {
    if (audioContext) {
      if (graphRoute === 'stereo-panner') {
        if (refPanner) {
          safeDisconnect(refGain, refPanner);
          safeDisconnect(refPanner, audioContext.destination);
        }
        if (selfPanner) {
          safeDisconnect(selfGain, selfPanner);
          safeDisconnect(selfPanner, audioContext.destination);
        }
        refPanner = null;
        selfPanner = null;
        if (refGain) refGain.connect(audioContext.destination);
        if (selfGain) selfGain.connect(audioContext.destination);
        graphRoute = 'direct';
      } else if (graphRoute === 'channel-merger') {
        restoreDirectGraph();
      }
    }
    restoreNativeReference();
  }

  return {
    attach,
    plan,
    apply,
    setState,
    getState,
    captureNativeReference,
    restoreNativeReference,
    dispose,
    hasSelfSource: () => !!selfSource,
    getGraphRoute: () => graphRoute,
  };
}
