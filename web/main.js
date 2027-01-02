/* 檔案用途：串起 M0 選片、相機、校正與單一 VS 成檔。所在層：獨立 Web 原型。主要關聯：timeline.js、recorder.js、MEDIA_PROBE.md。 */
import { comparison, positions, contain, validateMarkerRange, captureDuration, MAX_COMPARISON_MS, advanceCaptureBudget } from './timeline.js';
import { event, normalizedVideo, mediaAction, presentedFrame, seek, load, record, extension, cameraError } from './recorder.js';
import { validateBackup, parseBackup, planBackupImport, createShare, mediaInventory, videoLabels, planDeletion, moveStatuses, videoRoles, searchLibrary, practiceHistory, newLibrary, MAX_BACKUP_BYTES, EMPTY_PREPARATIONS_ENVELOPE_BYTES } from './library.js';
import { formatVideoAngleBadge, formatAngleDisplayLabel, createMoveAngleIndex, listAnglesForMove, listSiblingAnglesForVideo, evaluateAngleSwitchGuard, clampComparisonRangeForAngle } from './multi-angle.js';
import { DEMO_IDS, DEMO_SPEC, buildDemoLibrary, guardDemoActivation, hasDemoRecords, hasUserData, isDemoId, synthesizeDemoPair } from './demo-synth.js';
import { startOffline } from './offline.js';
import { safariAudio, decodeLocalAudio } from './local-audio.js';
import { createAudioMonitor, formatMonitorControlStatus, formatReferenceAudioStatus, normalizeMonitorMode } from './audio-monitor.js';
import { validateBeatGrid, beatPosition, countInPlan, scheduleCountIn, beatGuideNextEvent, scheduleGuideBeat } from './beats.js';
import { createTempoRampState, transitionTempoRamp, validateTempoRampConfig, buildTempoRampSchedule, formatTempoRampPlan, describeTempoRampState, formatRate, planRestBeatCues, unlockAudioForRest } from './tempo-ramp.js';
import { createRecallState, setRecallMode, resetRecallLoop, advanceRecallLoop, setRecallPeek, toggleRecallPeek, evaluateRecallMask } from './recall-mask.js';
import { createVoiceCueController } from './voice-cue.js';
import { readLibrary, writeLibrary, readMedia, readMediaKeys, readPartyGoal, writePartyGoal, saveChunk, recoverChunks, clearChunks, withTakeLock, storageUnconfirmed, storageUnconfirmedMessage } from './storage.js';
import { videoFrame, drawSideBySide, drawOverlay as renderOverlay, drawAdjustedSide as renderAdjustedSide } from './comparison-renderer.js';
import { DEFAULT_FRAME_RATE, exportSnapshotPng, formatTimecode, frameIndexFromSeconds, hasAdjustedSideOffset, resolveFrameShortcut, stepFrameMs, stepFrameTime } from './frame-snapshot.js';
import { frameCrop } from './follow.js';
import { alignDetectedOverlay, formatAutoAlignFailure, overlayAlignmentToSliderValues } from './overlay-align.js';
import { detectOverlayPeople } from './overlay-align-ui.js';
import { isDefaultLoupe, loupeLabel, normalizeLoupe, presetLoupe } from './zoom-loupe.js';
import { captureContactSheet, planContactSheetFrames, resolveMaxEight, trackCoversPlan } from './contact-sheet.js';
import { createFollowUI } from './follow-ui.js';
import { createDiffHotspotsUI } from './diff-hotspots-ui.js';
import { createWaveformTimelineUI } from './waveform-timeline.js';
import { exportExplicitPts } from './export-pts.js';
import { chooseExportTargetMode } from './pts-plan.js';
import { autoSyncAudio, refusalMessage } from './audio-sync.js';
import { createCloudUI } from './cloud-ui.js';
import { createPreparationUI } from './preparation-ui.js';
import { nextSlowPracticeRate } from './gesture-remote.js';
import { createGestureRemoteController, stopMediaStream } from './gesture-remote-ui.js';
import { createOperationMachine, transitionOperation, classifyOperationFailure, shouldRestoreOperationFocus, parsePracticeRange } from './operation-lifecycle.js';
import { createPracticeDashboardUI } from './practice-dashboard-ui.js';
import { buildFeedbackCardMarkdown, copyFeedbackText, detectFeedbackCapabilities, selectFeedbackPreview } from './feedback-card.js';
import { MAX_QR_CARD_BYTES, buildQrNoteCardSvgElement, decodeQrNoteCard, qrCardToShareLibrary } from './qr-note-card.js';
import { formatClipBytes, guardClipTrim, parseClipRangeSeconds, planClipTrim, trimClipBlob } from './clip-trimmer.js';

/** @template {keyof import('./types').Elements} K @param {K} id @returns {import('./types').Elements[K]} */
function $(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少必要控制：${id}`);
  // ID 與 HTML 有明確對照，避免把非輸入元素誤當 value／disabled 控制。
  return /** @type {import('./types').Elements[K]} */ (element);
}
function drawingContext(canvas) {
  const value = canvas.getContext('2d', { alpha: false });
  if (!value) throw new Error('無法啟動 2D 畫面。');
  return value;
}
const reference = $('reference'), self = $('self'), preview = $('preview'), output = $('output');
const canvas = $('canvas'), context = drawingContext(canvas);
const overlay = $('overlay-canvas'), overlayContext = drawingContext(overlay);
const adjustedSide = $('adjusted-side-canvas'), adjustedSideContext = drawingContext(adjustedSide);
const localAudio = safariAudio();
// 監聽模組僅影響預覽；Safari 禁掛 element source 以免重觸發匯出與錄影的開頭漏音。
const audioMonitor = createAudioMonitor({ reference, self, allowElementSource: !localAudio });
// 只控制當前開放的介面；不改既有資料格式，也不刪除之後要恢復的功能。
const comparisonOnly = document.body.hasAttribute('data-comparison-only');
let camera, cameraWatch, active, referenceDurationMs = 0, selfDurationMs = 0, takeBlob, outputBlob;
let audio, audioSource, monitor, audioDestination;
// 拍點引導使用獨立 AudioContext，絕不綁定 <video> 來源或混入匯出音軌，停止／離頁即可直接 close() 釋放資源。
/** @type {AudioContext | undefined} */ let beatGuideAudio;
let beatGuideTimer = 0, beatGuideLastIndex = -1, beatGuideToken = 0, beatGuideWaiting = false;
/** @type {Set<() => void>} */ const beatGuideStops = new Set();
const urls = new Map();
const following = createFollowUI({ reference, self }, {
  source: side => urls.get(side), busy: () => !!active || storageUnconfirmed(), operate: operation,
  file: side => side === 'reference' ? currentReferenceFile : takeBlob,
  mirror: side => side === 'reference' ? $('reference-mirror').checked : $('self-mirror').checked,
  status, focus: focusControl, playbackChanged: updateStopControl,
  range: side => {
    const value = recipe(), range = comparison(value), first = positions(value, 0), last = positions(value, range.durationMs);
    return side === 'reference' ? [first.referenceMs / 1000, last.referenceMs / 1000] : [first.selfMs / 1000, last.selfMs / 1000];
  },
  changed: () => {
    $('overlay-auto-align-status').textContent = '';
    updateIntersection();
    try { draw(recipe()); } catch { /* 無有效共同區間時保留原片。 */ }
  },
});
const diffHotspots = createDiffHotspotsUI({
  videos: { reference, self },
  // 動態輪廓取樣必須兩側皆用全畫面（track: null），避免只有一側開啟人物跟隨時把裁切位移誤判成動作差異；成對軌跡模式仍由 track() 提供。
  sources: () => ({
    reference: { frame: videoFrame(reference), track: null },
    self: { frame: videoFrame(self), track: null },
  }),
  recipe,
  track: side => following.track(side),
  canAnalyze: () => !$('export').disabled,
  assertCoverage: () => following.assertCoverage(),
  sourceKey: () => `${urls.get('reference') ?? ''}\n${urls.get('self') ?? ''}`,
  signature: () => JSON.stringify({ ...recipe(), following: following.signature() }),
  busy: () => !!active || storageUnconfirmed(),
  operate: operation,
  currentElapsedMs: () => Number($('scrub').value) * 1000,
  seekTo: async (elapsedMs, signal) => {
    $('scrub').value = String(elapsedMs / 1000);
    await align(recipe(), elapsedMs, signal);
  },
  status,
});
/** @type {{ ms: number, scrubValue: string } | null} */
let waveformDragOrigin = null;
const waveformTimeline = createWaveformTimelineUI({
  canvas: $('waveform-timeline-canvas'),
  statusEl: $('waveform-timeline-status'),
  onSeek: (nextMs, { commit, snappedTick, cancelled }) => {
    if (cancelled) {
      waveformDragOrigin = null;
      // 取消拖曳只還原未提交的預覽讀數，避免操作鎖啟動時留下停在拖曳終點的畫面。
      syncFrameReadout(comparisonElapsedMs);
      return true;
    }
    if (disabledByOperation()) {
      if (waveformDragOrigin) {
        waveformDragOrigin = null;
        syncFrameReadout(comparisonElapsedMs);
      }
      return false;
    }
    const scrub = $('scrub');
    const currentOrigin = waveformDragOrigin
      && waveformDragOrigin.ms === comparisonElapsedMs
      && waveformDragOrigin.scrubValue === scrub.value
      ? waveformDragOrigin
      : null;
    // 在首次未提交預覽記下拖曳前的真實位置，避免 pointermove 或 pointerup 覆蓋成未提交目標。
    if (!commit) {
      if (!currentOrigin) waveformDragOrigin = { ms: comparisonElapsedMs, scrubValue: scrub.value };
      syncFrameReadout(nextMs);
      return true;
    }
    const origin = currentOrigin ?? { ms: comparisonElapsedMs, scrubValue: scrub.value };
    waveformDragOrigin = null;
    const restoreOrigin = () => {
      comparisonElapsedMs = origin.ms;
      scrub.value = origin.scrubValue;
      syncFrameReadout(origin.ms);
    };
    let taskStarted = false;
    // 若 operation() 在進入任務前就提早結束或拋錯（如 storageUnconfirmed），也要還原未提交預覽。
    Promise.resolve(operation(async signal => {
      taskStarted = true;
      comparisonElapsedMs = nextMs;
      scrub.value = String(nextMs / 1000);
      syncFrameReadout(nextMs);
      let alignAttempted = false;
      try {
        const targetRecipe = recipe();
        alignAttempted = true;
        await align(targetRecipe, nextMs, signal);
      } catch (error) {
        if (alignAttempted) {
          /** @type {import('./types').Comparison | null} */
          let recoveryRecipe = null;
          try { recoveryRecipe = recipe(); } catch { recoveryRecipe = null; }
          if (recoveryRecipe) {
            const targetRecoveryRecipe = recoveryRecipe;
            const recoveryController = new AbortController();
            /** @type {ReturnType<typeof setTimeout> | undefined} */
            let recoveryTimer;
            try {
              // 不可沿用已中止的 signal；以獨立短逾時還原媒體影格，並吞掉還原錯誤以保留原始錯誤。
              const recoveryTask = Promise.resolve()
                .then(() => align(targetRecoveryRecipe, origin.ms, recoveryController.signal))
                .catch(() => {});
              const recoveryTimeout = new Promise(resolve => {
                recoveryTimer = setTimeout(() => {
                  recoveryController.abort(new Error('還原位置逾時'));
                  resolve(undefined);
                }, 1500);
              });
              await Promise.race([recoveryTask, recoveryTimeout]);
            } finally {
              if (recoveryTimer !== undefined) clearTimeout(recoveryTimer);
            }
          }
        }
        restoreOrigin();
        throw error;
      }
      status(snappedTick
        ? `已跳轉至 ${formatTimecode(nextMs)}（第 ${snappedTick.eight} 組八拍 ${snappedTick.ariaLabel}）。`
        : `已定位至 ${formatTimecode(nextMs)}。`);
    })).then(
      () => { if (!taskStarted) restoreOrigin(); },
      () => { if (!taskStarted) restoreOrigin(); },
    );
    return true;
  },
});
function disabledByOperation() {
  return !!active || storageUnconfirmed() || $('compare').disabled;
}
function syncWaveformTimeline(available) {
  if (typeof waveformTimeline === 'undefined') return;
  /** @type {import('./types').Comparison | null} */
  let currentRecipe = null;
  if (available) {
    try { currentRecipe = recipe(); } catch { currentRecipe = null; }
  }
  const beatGrid = state && currentVideoId ? (currentVideo()?.beatGrid ?? null) : null;
  waveformTimeline.sync({
    recipe: currentRecipe,
    beatGrid,
    disabled: !available || !!active || storageUnconfirmed() || $('compare').disabled,
    currentMs: comparisonElapsedMs,
  });
}
let overlaySources = '';
let contactSheetReferenceSource = '';
const overlayLayoutFields = /** @type {const} */ ([
  ['overlay-reference-scale', 'overlay-reference-scale-value'], ['overlay-reference-x', 'overlay-reference-x-value'], ['overlay-reference-y', 'overlay-reference-y-value'],
  ['overlay-self-scale', 'overlay-self-scale-value'], ['overlay-self-x', 'overlay-self-x-value'], ['overlay-self-y', 'overlay-self-y-value'],
]);
const adjustedSideFields = /** @type {const} */ ([
  ['adjusted-reference-scale', 'adjusted-reference-scale-value'], ['adjusted-reference-x', 'adjusted-reference-x-value'], ['adjusted-reference-y', 'adjusted-reference-y-value'],
  ['adjusted-self-scale', 'adjusted-self-scale-value'], ['adjusted-self-x', 'adjusted-self-x-value'], ['adjusted-self-y', 'adjusted-self-y-value'],
]);
let loupeState = presetLoupe('full');
const loupePresetButtons = /** @type {const} */ ([
  ['full', 'loupe-full'],
  ['footwork', 'loupe-footwork'],
  ['upper-frame', 'loupe-upper-frame'],
]);
const sourceTimelines = [
  { video: reference, slider: $('reference-seek'), time: $('reference-seek-time'), ruler: $('reference-ruler'), chosen: $('reference-chosen-start'), buttons: $('reference-seek-buttons'), duration: () => referenceDurationMs, start: () => Number($('start').value) },
  { video: self, slider: $('self-seek'), time: $('self-seek-time'), ruler: $('self-ruler'), chosen: $('self-chosen-start'), buttons: $('self-seek-buttons'), duration: () => selfDurationMs, start: () => Number($('offset').value) },
];
// File 只保留在本次頁面；不為了重開配方而暗中複製使用者的原片。
const sessionMedia = new Map();
let importDraft, relinkDraft, deleteDraft, inventoryToken = 0, outputAssetId;
/** @type {Set<string>} */
let availableMediaIds = new Set();
let inventoryReady = false;
let operationTrigger, operationFocus, comparisonPlayback, exportingVs = false, operationMachine = createOperationMachine();
let comparisonElapsedMs = 0, snapshotBusy = false;
/** @type {{ takeId: string, previousOffsetMs: number, appliedOffsetMs: number } | null} */
let lastAutoSyncUndo = null;
/** @type {{ file: File, revision: number } | null} */
let shareDraft = null;
let shareSending = false;

let existingMode = false, outputRecipe, comparisonSave = Promise.resolve(), comparisonSaveVersion = 0;
/** @type {import('./types').Diagnostics} */
// 原生測試要辨識真正執行的聲路；只有主機檔案版本不能排除舊 SW 仍控制頁面。
const diagnostics = { stage: 'idle', camera: null, capture: null, export: null, audioPath: localAudio ? 'bounded-aac-v1' : 'media-element' };
/** @type {import('./types').LibraryState} */
let state;
let ready, currentVideoId, currentReferenceFile, pendingLinkId, pendingTakeId, activeTakeId, partialAssetId, markerEditingId;
let markerVideoId;
let moveEditingId, moveDirty = false;
let metadataVideoId;
let beatEditorVideoId, beatDirty = false;
// 內建範例採記憶體沙盒模式，絕不寫入 IndexedDB，避免覆蓋或汙染使用者既有筆記與媒體。
let demoActive = false;
/** @type {import('./types').LibraryState | null} */
let savedUserState = null;

/** @type {{a: number, b: number} | null} */
let practiceOnce = null;
let looping = false, practiceStarting = false, practiceController, practiceSeek, practiceFrame, practiceFrameUsesVideo, practiceToken = 0, practicePlaybackSession = 0;

const preparation = createPreparationUI({
  // 範例沙盒期間唯讀顯示使用者真實筆記並停用所有建立／更新／完成寫入，避免合成資料混入正式紀錄。
  data: () => (demoActive && savedUserState ? savedUserState.data : state?.data), currentVideo: () => currentVideoId, pendingVideo: () => pendingLinkId, duration: () => referenceDurationMs,
  position: () => Math.round(reference.currentTime * 1000), range: () => ({ a: Number($('start').value), b: Number($('end').value) }),
  setSettings: plan => {
    $('practice-rate').value = String(plan.rate);
    $('practice-mirror').checked = plan.mirror;
    $('practice-canvas').hidden = !plan.mirror;
    applyPracticeSettings();
    // 影片已載入且暫停時切換鏡像，須立即重繪畫布才不會保留舊影格或未翻轉畫面。
    if (!active) drawPractice();
  },
  settings: () => ({ rate: Number($('practice-rate').value), mirror: $('practice-mirror').checked }),
  save: (change, signal) => {
    if (demoActive) throw new Error('範例模式不會寫入準備紀錄；請先按「清除範例」。');
    return saveData(change, undefined, signal);
  }, operate: operation,
  busy: () => !!active || demoActive || storageUnconfirmed(), status, focus: focusControl, stop: stopPractice,
  play: async (plan, full) => {
    if (active || demoActive || storageUnconfirmed()) throw new Error('請先完成目前操作。');
    // 同一支已連結示範片原地重播不切選取，只擋目標表單與其他草稿，讓使用者可先重看再決定回饋。
    const sameLoadedVideo = currentVideoId === plan.videoId && referenceDurationMs > 0 && !pendingLinkId;
    if (sameLoadedVideo ? hasNonFeedbackUnsavedWork() : hasUnsavedWork()) throw new Error('請先保存或取消目前草稿，再開始跟跳。');
    if (selfDurationMs || camera) throw new Error('請先完成目前雙片比較／相機工作，再回到單片練習。');
    if (currentVideoId !== plan.videoId || !referenceDurationMs) {
      let opened = false, aborted = false;
      await operation(async signal => {
        // 停止鍵會中止 operation 的 signal，且外層 operation() 自行攔截錯誤並回傳 undefined；
        // 必須記錄實際開片成功與取消狀態，才能避免取消或錯誤後繼續播片或覆蓋狀態列。
        signal.addEventListener('abort', () => { aborted = true; }, { once: true });
        if (signal.aborted) { aborted = true; return; }
        opened = Boolean(await openVideoNotes(plan.videoId, signal));
        if (signal.aborted) aborted = true;
      });
      if (aborted) return;
      if (!opened) {
        const preparationMessage = document.getElementById('preparation-message');
        if (preparationMessage) preparationMessage.textContent = $('status').textContent;
        return;
      }
    }
    if (currentVideoId !== plan.videoId || !referenceDurationMs || pendingLinkId) throw new Error('示範尚未連結。請在上方選片、預覽並確認，原準備進度保留。');
    const a = (full ? plan.targetStartMs : plan.starterStartMs) / 1000, b = (full ? plan.targetEndMs : plan.starterEndMs) / 1000;
    if (Math.round(b * 1000) > referenceDurationMs) throw new Error('這支原片短於所選片段，請重新連結完整原片；原選段保留。');
    stopPractice(); practiceOnce = { a, b };
    const controller = new AbortController(); practiceController = controller; looping = true;
    try {
      await playLoopFromA(controller);
      if (controller === practiceController && !controller.signal.aborted) status('播放所選片段一次；是否有跟跳，收尾由你確認。');
    } catch (error) {
      if (controller === practiceController) stopPractice();
      if (error instanceof Error && error.name === 'AbortError') return;
      throw error;
    }
  },
});
function setPreparationMode(open) {
  document.body.toggleAttribute('data-preparation-mode', open);
  /** @type {HTMLElement} */ (document.getElementById('preparation-panel')).hidden = !open;
  /** @type {HTMLElement} */ (document.getElementById('open-preparation')).setAttribute('aria-pressed', String(open));
  if (open) { preparation.render(); focusControl(document.getElementById('preparation-title')); }
}
document.getElementById('open-preparation')?.addEventListener('click', () => {
  const open = !document.body.hasAttribute('data-preparation-mode');
  if (open && demoActive) {
    status('範例模式不開放寫入準備紀錄；請先按「清除範例」。'); return;
  }
  // 僅進入單片準備模式時擋下進行中的即時相機；離開模式須放行（忙線或保存未確認除外），避免卡在隱藏右卡的畫面。
  if (active || storageUnconfirmed() || (open && camera)) {
    status(open ? '請先停止相機後，再選單支示範練舞。' : '請先完成目前操作或確認保存狀態，再離開準備模式。'); return;
  }
  if (open && (selfDurationMs || pendingTakeId)) {
    if (!confirm('結束目前雙片比較畫面並回到單支示範準備？（已保存的練習段、下載連結與未存準備草稿都會保留）')) {
      status('已保留目前雙片比較畫面。'); return;
    }
    // 非破壞性卸載右側比較播放器，保留下載救援連結、IndexedDB 紀錄與未存準備草稿。
    self.pause(); self.removeAttribute('src'); self.load();
    const oldSelf = urls.get('self'); if (oldSelf) { URL.revokeObjectURL(oldSelf); urls.delete('self'); }
    selfDurationMs = 0; takeBlob = null; activeTakeId = null; pendingTakeId = null;
    $('confirm-take').hidden = true; $('offset').value = '0'; resetComparisonScrub(); clearAutoSyncUndo(true);
    stopPractice(); setPreparationMode(true); updateControls();
    status('已回到單支示範準備；先前保存的練習段與草稿仍保留。');
    return;
  }
  stopPractice(); setPreparationMode(open);
});
/** @type {number | null} */
let practiceSeekTarget = null;
/** @type {import('./types').TempoRampState | null} */
let rampState = null;
/** @type {(() => void) | null} */
let rampRestCancel = null;
// 爬坡提示音使用獨立 AudioContext，避免呼叫 prepareAudio() 不可逆綁定 reference 聲路。
/** @type {AudioContext | undefined} */ let rampCueAudio;
let rampAdvancing = false, rampNeedsRewind = false, rampLastStatus = '', rampLastCountdown = '';
/** @type {{ mode: 'audio' | 'clock', startSec: number, deadlineMs: number, totalMs: number } | null} */
let rampRestClock = null;

function isRampRunning() { return !!rampState && (rampState.phase === 'playing' || rampState.phase === 'resting'); }
function isRampPaused() { return rampState?.phase === 'paused'; }
function rampOwnsPlayback() { return isRampRunning() || isRampPaused(); }
let recallState = createRecallState(), lastRecallStatus = '', lastRecallReason = '', lastRecallCue = '';
let internalReferenceMute = false, mutedBeforeInternalMute = false;
// 記錄匯出收尾呼叫 reference.pause() 所排程的原生 pause 事件，避免非同步事件切斷剛開始播報的匯出結果語音。
let ignoreExportPauseCue = false, suppressStopPracticeVoiceCancel = false;
/** @param {import('./voice-cue').VoiceCueState} snapshot */
function syncVoiceCueUI(snapshot) {
  const toggle = $('voice-cue-toggle'), note = $('voice-cue-status');
  if (!snapshot.supported) {
    toggle.checked = false;
    toggle.disabled = true;
    note.textContent = snapshot.unsupportedReason;
    return;
  }
  toggle.disabled = false;
  toggle.checked = snapshot.enabled;
  if (!snapshot.enabled) note.textContent = '預設關閉；需要時再開啟本機語音報速提示。';
  else if (snapshot.muted) note.textContent = '已開啟，但目前示範影片靜音中，已暫停語音提示。';
  else if (snapshot.hasLocalVoice && snapshot.preferredVoiceLang) note.textContent = `已開啟本機離線語音提示（已驗證本機語音：${snapshot.preferredVoiceLang}）；暫停、關閉或切到背景會立即停止。`;
  else note.textContent = '已開啟，但尚未偵測到瀏覽器驗證的本機離線中文語音（localService），暫停播報以避免誤用遠端語音服務；待系統載入本機語音包後會自動啟用。';
}
// 嚴格預設關閉（opt-in），僅使用瀏覽器原生 speechSynthesis 且只允許 localService === true 本機語音。
const voiceCue = createVoiceCueController({ windowLike: window, enabled: false, onStateChange: syncVoiceCueUI });
voiceCue.setMuted(reference.muted || reference.volume === 0);
syncVoiceCueUI(voiceCue.getState());
$('voice-cue-toggle').addEventListener('change', () => {
  voiceCue.setEnabled($('voice-cue-toggle').checked);
});
reference.addEventListener('volumechange', () => {
  // 錄影或匯出改走有界音訊時只暫時修改 reference.muted，仍須即時反應使用者將音量調到 0。
  const userMuted = internalReferenceMute ? mutedBeforeInternalMute : reference.muted;
  voiceCue.setMuted(userMuted || reference.volume === 0);
});

let lastGestureRunning = false;
const gestureRemote = createGestureRemoteController({
  previewVideo: $('gesture-remote-preview'),
  canEnable: () => !active && !storageUnconfirmed() && !!currentVideoId,
  beforeOpen: () => {
    const hadCamera = !!camera;
    releaseRecordingCamera();
    if (hadCamera) status('已關閉錄影相機。');
  },
  onAction: (action, _event, source) => {
    if (active || storageUnconfirmed()) {
      return { ok: false, message: '目前正在處理其他操作或保存未確認，無法執行手勢指令。' };
    }
    if (action === 'replay_loop') {
      return startPracticeLoop(source === 'gesture' ? '已透過手勢遙控重播目前 A–B 循環。' : '已重播目前 A–B 循環。');
    }
    if (action === 'toggle_playback') {
      return togglePracticePlayback(source);
    }
    if (action === 'cycle_rate') {
      // 自動爬坡擁有並停用 #practice-rate；進行或暫停中不得由手勢遙控搶改速度。
      if (rampOwnsPlayback()) {
        return { ok: false, message: '自動爬坡練習進行中，請先停止爬坡再切換練習速度。' };
      }
      const next = nextSlowPracticeRate(Number($('practice-rate').value));
      $('practice-rate').value = String(next);
      applyPracticeSettings();
      status(source === 'gesture' ? `已透過手勢遙控切換練習速度為 ${next}×。` : `已切換練習速度為 ${next}×。`);
      return { ok: true };
    }
    return { ok: false };
  },
  onStateChange: ui => {
    const toggle = $('gesture-remote-toggle');
    const running = ui.active || ui.starting;
    toggle.setAttribute('aria-pressed', String(running));
    toggle.textContent = running ? '關閉手勢遙控並釋放相機' : '開啟手勢遙控';
    const statusEl = $('gesture-remote-status');
    // 文字相同時不重複寫入 aria-live="polite"，避免部分螢幕閱讀器反覆朗讀。
    if (statusEl.textContent !== ui.message) statusEl.textContent = ui.message;
    const progress = $('gesture-remote-progress');
    progress.value = ui.machine.holdProgress;
    progress.textContent = `${Math.round(ui.machine.holdProgress * 100)}%`;
    const cooldown = $('gesture-remote-cooldown');
    cooldown.textContent = ui.machine.cooldownRemainingMs > 0
      ? `冷卻中：剩餘 ${(ui.machine.cooldownRemainingMs / 1000).toFixed(1)} 秒`
      : ui.machine.awaitingRelease
        ? '請先放下手，再進行下一次手勢。'
        : ui.lastActionLabel
          ? `最近執行：${ui.lastActionLabel}`
          : '';
    if (running !== lastGestureRunning) {
      lastGestureRunning = running;
      updateStopControl();
    }
  },
});
function clearAutoSyncUndo(resetStatus = false) {
  lastAutoSyncUndo = null;
  $('auto-sync-undo').hidden = true;
  $('auto-sync-undo').disabled = true;
  if (resetStatus) {
    $('auto-sync-status').textContent = '';
    if (typeof waveformTimeline !== 'undefined') waveformTimeline.clearWaveform();
  }
}
function status(message) { $('status').textContent = message; }
function updateStopControl() {
  const stoppable = !!active || !!camera || gestureRemote.isActive() || looping || practiceStarting || isRampRunning() || !reference.paused || !self.paused || following.playing();
  $('stop').toggleAttribute('data-stoppable', stoppable);
  if (typeof updateQrCardControls === 'function' && $('qr-card-dialog').open) updateQrCardControls();
  // 閒置會收起停止鍵，先交回可見控制，避免鍵盤焦點落在已隱藏的按鈕。
  if (comparisonOnly && !stoppable && document.activeElement === $('stop')) focusControl(operationTrigger || (referenceDurationMs ? reference : $('select-video')));
}
function showStorageRecovery() {
  if (!storageUnconfirmed()) return;
  // 使用記憶體中的原片／VS 與最後確認的筆記另存；不重新讀取可能仍卡住的 DB。
  const first = $('storage-recovery').hidden;
  $('storage-recovery').hidden = false;
  $('storage-status').textContent = storageUnconfirmedMessage; status(storageUnconfirmedMessage);
  // modal 會讓外面的救援控制無法操作；只關視窗，不清預覽 File、表單或現有下載 URL。
  for (const id of /** @type {const} */ (['import-dialog', 'media-dialog', 'delete-dialog', 'share-dialog', 'qr-card-dialog'])) if ($(id).open) $(id).close();
  releaseCamera(); stopPractice();
  if (first) focusControl($('storage-backup'));
}
function focusControl(element) {
  if (!(element instanceof HTMLElement)) return;
  // 先等 fieldset 重新啟用；直接 focus 停用中的輸入不會生效。
  if (active) { operationFocus = element; return; }
  /** @type {HTMLElement | null} */
  let target = element;
  if (!element.isConnected) {
    const key = element.dataset.focusKey;
    target = key ? document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`) : null;
    if (!target && key?.startsWith('asset:')) target = document.querySelector(`[data-asset-id="${CSS.escape(key.split(':')[1])}"] button`) || $('refresh-media');
    target ||= key?.startsWith('marker:') ? $('mark') : $('library');
  }
  const modal = document.querySelector('dialog[open]');
  if (target && !target.matches(':disabled') && target.getClientRects().length && (!modal || modal.contains(target))) target.focus();
}
function report() { $('diagnostics').textContent = JSON.stringify(diagnostics, null, 2); }
function urlFor(key, blob) {
  const previous = urls.get(key);
  const url = URL.createObjectURL(blob);
  urls.set(key, url);
  if (previous) URL.revokeObjectURL(previous);
  return url;
}
/** @param {Blob} blob @param {string} prefix @param {boolean} [output] */
function mediaFilename(blob, prefix, output = false) {
  const originalSuffix = blob instanceof File ? blob.name.match(/\.(mp4|mov|webm|mkv|m4v)$/i)?.[1]?.toLowerCase() : undefined;
  // 原片下載沿用真實容器；未知格式保留 bytes 為 bin，不冒充轉碼。
  const suffix = output ? extension(blob.type) : originalSuffix || (blob.type.includes('quicktime') ? 'mov' : blob.type.startsWith('video/mp4') ? 'mp4' : blob.type.startsWith('video/webm') ? 'webm' : blob.type.includes('matroska') ? 'mkv' : 'bin');
  return `${prefix}.${suffix}`;
}
/** @param {'reference-download' | 'take-download' | 'output-download' | 'partial-download'} id @param {Blob} blob @param {string} prefix */
function download(id, blob, prefix) {
  const link = $(id); link.href = urlFor(id, blob); link.download = mediaFilename(blob, prefix, id === 'output-download'); link.hidden = false;
}
function canShareOutputFile() {
  // Web Share Level 1 僅實作 navigator.share 而無 navigator.canShare（不支援檔案分享且點擊路徑會立即拒絕），必須同判為不可分享以免在精簡介面露出失效按鈕。
  if (!outputBlob || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    // 以既有 outputBlob 建立輕量 File 參照檢查影片檔分享能力（不複製底層 bytes），避免在僅支援網址分享的瀏覽器露出無法分享影片的按鈕。
    const file = new File([outputBlob], $('output-download').download || mediaFilename(outputBlob, 'dance-vs', true), { type: outputBlob.type });
    return navigator.canShare({ files: [file] });
  } catch { return false; }
}
function syncShareControl() {
  const button = $('share'), hasOutput = !!outputBlob;
  // 精簡比較介面只在已成檔且瀏覽器實際支援系統檔案分享（如 iPhone Safari 存相簿／AirDrop）時顯示；
  // 完整介面維持既有行為（成檔後一律顯示，由點擊當下執行 navigator.canShare 並回報退路訊息）。
  const visible = hasOutput && (!comparisonOnly || canShareOutputFile());
  button.hidden = !visible;
  button.disabled = comparisonOnly ? !visible : !hasOutput;
}
// 獨立釋放錄影相機而不觸發 gestureRemote.disable()，讓開啟手勢遙控前切換鏡頭時不產生多餘狀態閃爍。
function releaseRecordingCamera() {
  cameraWatch?.abort(); cameraWatch = null;
  stopMediaStream(camera);
  camera = null;
  preview.srcObject = null;
  preview.hidden = true;
  $('preview-frame').hidden = true;
  self.hidden = false;
  $('capture').disabled = true;
}
function releaseCamera() {
  releaseRecordingCamera();
  gestureRemote.disable();
  updateStopControl();
}
function stop() {
  active?.abort();
  following.pauseResults();
  closeImportDialog(); closeMediaDialog(); closeDeleteDialog(); closeShareDialog();
  reference.pause(); self.pause();
  releaseCamera();
  ignoreExportPauseCue = false;
  stopPractice();
  if (typeof voiceCue !== 'undefined') voiceCue.cancel();
  // 原生錯誤可能先把影片變成 paused，pause() 就不再發事件；閒置停止仍須明確暫停音訊。
  // active 的成檔保全由 operation 收尾持有，不能借一般停止提早截斷它的音訊生命週期。
  if (!active && audio?.state === 'running') audio.suspend().catch(() => {});
  updateStopControl();
}
function updateControls() {
  preparation.updateControls();
  for (const id of /** @type {const} */ (['inventory-controls', 'import-controls', 'relink-controls', 'delete-controls'])) $(id).disabled = !!active;
  $('share-controls').disabled = !!active || shareSending;
  $('share-download').disabled = !shareDraft || shareSending;
  $('relink-confirm').disabled = demoActive || !relinkDraft?.candidate || !!relinkDraft.candidate.blocked || !$('relink-checked').checked;
  $('camera').disabled = demoActive || !referenceDurationMs || !currentVideoId;
  // 自己的影片必須有老師筆記可配對；停用時在欄位旁交代原因，避免誤選成左片。
  $('select-self-video').disabled = demoActive || !referenceDurationMs || !currentVideoId;
  // 摘要綁目前來源 URL；切到另一段錄影時，不能留下上一段的檔名。
  for (const [video, duration, picker, label, role] of /** @type {const} */ ([
    [reference, referenceDurationMs, $('reference-picker'), $('reference-selection'), '示範影片'],
    [self, selfDurationMs, $('self-picker'), $('self-selection'), '練習影片'],
  ])) {
    if (!duration) { picker.open = true; label.textContent = '尚未選擇'; delete label.dataset.source; }
    else if (label.dataset.source !== video.getAttribute('src')) {
      label.textContent = `已載入${role}`; label.dataset.source = video.getAttribute('src') || ''; picker.open = false;
    }
  }
  $('reference-file-hint').textContent = referenceDurationMs ? `已載入示範影片 · ${(referenceDurationMs / 1000).toFixed(1)} 秒${pendingLinkId ? '；請先預覽並確認連結。' : '。'}` : '支援 MOV／MP4 等；選片不會自動上傳。';
  $('self-file-hint').textContent = selfDurationMs ? `已載入練習影片 · ${(selfDurationMs / 1000).toFixed(1)} 秒${pendingTakeId ? '；請先預覽並確認連結。' : '。'}` : !currentVideoId ? '先選左邊示範影片；若正在重連，請先預覽並確認。' : comparisonOnly ? '選自己已錄好的練習影片，放在右邊比較。' : '選已錄好的影片放在右邊；還沒錄好可展開下方相機錄影。';
  $('new-take').disabled = demoActive || !referenceDurationMs || !currentVideoId || !!active;
  $('capture').disabled = demoActive || !camera;
  $('compare').disabled = !referenceDurationMs || !selfDurationMs || !!pendingTakeId || !activeTakeId || !!active;
  const canAutoSync = !active && !pendingTakeId && !!currentReferenceFile && !!takeBlob && !!activeTakeId && referenceDurationMs > 0 && selfDurationMs > 0 && !storageUnconfirmed();
  $('auto-sync').disabled = !canAutoSync;
  const canUndoAutoSync = !active && !storageUnconfirmed() && !!lastAutoSyncUndo && lastAutoSyncUndo.takeId === activeTakeId;
  $('auto-sync-undo').hidden = !canUndoAutoSync;
  $('auto-sync-undo').disabled = !canUndoAutoSync;
  $('existing-mode').disabled = !!active;
  $('existing-mode').setAttribute('aria-pressed', String(existingMode));
  for (const id of /** @type {const} */ (['reference-start', 'reference-end'])) $(id).disabled = !referenceDurationMs || !existingMode || !!active;
  $('self-start').disabled = !selfDurationMs || !existingMode || !!pendingTakeId || !!active;
  $('copy-self').disabled = !activeTakeId || !takeBlob || !!active;
  // 錄製後固定來源區間與速度，避免調校時悄悄改變自拍的時間意義。
  for (const id of /** @type {const} */ (['start', 'end', 'rate'])) $(id).disabled = !!selfDurationMs && !existingMode;
  $('practice').disabled = !currentVideoId || !!active;
  $('ramp-controls').disabled = !currentVideoId || !!active;
  $('beat-guide').disabled = !currentVideoId || !!active;
  $('try-demo').disabled = !!active || storageUnconfirmed();
  $('clear-demo').hidden = !demoActive;
  $('clear-demo').disabled = !!active;
  $('demo-strip').hidden = !demoActive;
  $('demo-align').disabled = !demoActive || !!active;
  $('demo-loop').disabled = !demoActive || !!active;
  // 範例模式暫停雲端與寫庫操作，避免把合成示範混入個人雲端或覆蓋既有資料。
  $('open-preparation').disabled = !!active || demoActive || storageUnconfirmed();
  $('open-cloud').disabled = !!active || demoActive || storageUnconfirmed();
  for (const el of $('library-panel').querySelectorAll('button, input, select')) (/** @type {HTMLButtonElement | HTMLInputElement | HTMLSelectElement} */ (el)).disabled = !!active;
  if (storageUnconfirmed()) {
    // 停止接受可能改寫或換掉當次影片的操作；原生下載連結及救援備份在 fieldset 外，仍可使用。
    for (const id of /** @type {const} */ (['controls', 'clip-trim-controls', 'compare', 'practice', 'ramp-controls', 'beat-guide', 'inventory-controls', 'import-controls', 'relink-controls', 'delete-controls', 'share-controls'])) $(id).disabled = true;
    for (const el of $('library-panel').querySelectorAll('button, input, select')) (/** @type {HTMLButtonElement | HTMLInputElement | HTMLSelectElement} */ (el)).disabled = el.id !== 'backup' || !!active;
    showStorageRecovery();
  }
  // 相容獨立 VM 抽取 updateControls 的儲存保全單元測試，同時在正式畫面同步更新拍點引導狀態列。
  if (!active && typeof refreshBeatGuideStatus === 'function') refreshBeatGuideStatus();
  if (typeof updateQrCardControls === 'function') updateQrCardControls();
  updateOverlayControls(); updateSourceTimelines(); updateStopControl();
  // storageCompletion 測試會單獨抽出本函式進 VM 執行，未載入模組底部初始化，須先判斷 dashboard 是否存在。
  if (typeof dashboard !== 'undefined') dashboard.syncLock();
  // #angle-switcher 位於 #library-panel 之外，解除 active 或進入 storageUnconfirmed 時都必須同步鎖定狀態。
  if (typeof syncAngleSwitcherLock === 'function') syncAngleSwitcherLock();
  if (typeof syncClipTrimState === 'function') syncClipTrimState();
}
function currentComparisonDurationMs() {
  try { return comparison(recipe()).durationMs; } catch { return 0; }
}
function activeComparisonElapsedMs(durationMs) {
  const sliderMs = Number($('scrub').value) * 1000;
  // range 的 step=0.01 會把 1/30 秒捨入到 ±5ms；只有差距達半格以上才視為外部直接改寫滑桿。
  const baseMs = Math.abs(sliderMs - comparisonElapsedMs) >= 10 ? sliderMs : comparisonElapsedMs;
  return Math.max(0, Math.min(durationMs, baseMs));
}
function syncFrameReadout(elapsedMs) {
  const safeMs = Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0);
  $('frame-readout').textContent = `${(safeMs / 1000).toFixed(3)} 秒 · 第 ${frameIndexFromSeconds(safeMs / 1000)} 格`;
  if (typeof waveformTimeline !== 'undefined') waveformTimeline.setPlayhead(safeMs);
}
function resetComparisonScrub() {
  // 換片或切換練習段時重設共同時間軸與高精度微秒快取，避免殘留上一段的定位時間。
  comparisonElapsedMs = 0;
  $('scrub').value = '0';
  syncFrameReadout(0);
}
function updateFrameControls(available, previewing) {
  const maxMs = available ? currentComparisonDurationMs() : 0;
  const clampedMs = Math.max(0, Math.min(maxMs, available ? activeComparisonElapsedMs(maxMs) : 0));
  if (available) comparisonElapsedMs = clampedMs;
  const coverageBlocked = $('export').disabled;
  const stepDisabled = !available || coverageBlocked || !!active || storageUnconfirmed();
  $('frame-prev').disabled = stepDisabled || clampedMs <= 0;
  $('frame-next').disabled = stepDisabled || clampedMs >= maxMs;
  // 預覽播放中仍允許一鍵截取目前畫面；人物跟隨未涵蓋、匯出影片或儲存未確認時一律鎖住。
  const snapshotDisabled = !available || coverageBlocked || storageUnconfirmed() || snapshotBusy || (!!active && !previewing);
  for (const id of /** @type {const} */ (['snapshot-export', 'side-snapshot', 'overlay-snapshot'])) $(id).disabled = snapshotDisabled;
  syncFrameReadout(clampedMs);
}
function overlayAvailable() {
  let available = !!referenceDurationMs && !!selfDurationMs && !!activeTakeId && !pendingTakeId && !pendingLinkId;
  try { if (available) recipe(); } catch { available = false; }
  return available;
}
function syncOverlaySources(available = overlayAvailable()) {
  if (!available) return;
  // 只認已提交成功的來源 URL；壞檔與取消回復舊片時，不能順便丟掉使用者的對齊與放大鏡視角。
  const sources = `${urls.get('reference')}\n${urls.get('self')}`;
  if (sources === overlaySources) return;
  overlaySources = sources;
  resetOverlayLayout(false);
  resetAdjustedSide(false);
  resetLoupe(false);
}
function updateOverlayControls() {
  const available = overlayAvailable();
  const previewing = !$('pause-comparison').hidden;
  // 正在預覽的入口要能暫停；另一區、準備中與合成仍沿用操作鎖，避免重複啟動聲音。
  for (const [id, label] of /** @type {const} */ ([['play', '左右比較'], ['overlay-play', '疊影比較']])) {
    const playing = previewing && comparisonPlayback === id;
    $(id).disabled = !available || storageUnconfirmed() || !playing && ($('compare').disabled || $('export').disabled);
    const resumable = Number($('scrub').value) > 0 && Number($('scrub').value) * 1000 < Number($('scrub').max) * 1000 - 20;
    $(id).textContent = `${playing ? '暫停' : resumable ? '繼續' : '播放'}${label}`;
  }
  following.update(available);
  diffHotspots.update(available);
  syncWaveformTimeline(available);
  overlay.hidden = !available; $('overlay-empty').hidden = available;
  $('overlay-opacity').disabled = !available || !!active && !previewing;
  $('overlay-layout').disabled = $('overlay-opacity').disabled;
  // 預覽播放中仍保留手動滑桿微調；自動偵測須走獨立操作鎖，且須通過與匯出相同的人物跟隨覆蓋檢查。
  $('overlay-auto-align').disabled = $('overlay-layout').disabled || !!active || $('export').disabled;
  // 控制始終可見，停用時要交代缺片或處理中的原因，避免使用者以為滑桿消失。
  $('overlay-layout-status').textContent = !available ? '先選好老師與自己的影片，並確認兩片有共同的比較區間，即可使用下方滑桿。' : $('overlay-layout').disabled ? '正在處理影片，完成後即可繼續調整。' : '拖動下方的大小、左右位置與上下位置，讓老師與自己的身體對齊。';
  adjustedSide.hidden = !available; $('adjusted-side-empty').hidden = available;
  $('adjusted-side-layout').disabled = $('overlay-layout').disabled;
  $('adjusted-side-status').textContent = !available || $('adjusted-side-layout').disabled ? $('overlay-layout-status').textContent : '左右各自調大小與位置，試著讓兩邊的人物一樣大、靠近中間。';
  $('loupe-controls').disabled = $('overlay-layout').disabled;
  syncOverlaySources(available);
  updateLoupeStatus(available);
  $('export-controls').disabled = !available || !!active || storageUnconfirmed();
  $('audio-monitor-controls').disabled = !available || storageUnconfirmed() || (!!active && !comparisonPlayback);
  updateAudioMonitorUI();
  updateFrameControls(available, previewing);
  if (available && !active) { const value = recipe(); drawOverlay(value); drawAdjustedSide(value); }
  updateContactSheetControls(available);
}
/** @param {string} value @returns {import('./contact-sheet').ContactSheetMode} */
function contactSheetModeValue(value) {
  return value === 'side-by-side' || value === 'overlay' ? value : 'reference';
}
/** @param {string} value @returns {import('./contact-sheet').ContactSheetLayout} */
function contactSheetLayoutValue(value) {
  return value === '4x2' ? '4x2' : '2x4';
}
/** @param {Blob} blob @returns {Promise<string>} */
function blobToDataUrl(blob) {
  // 站台 CSP 的 img-src 只允許 'self' data:；轉成 data URL 可維持原政策並支援手機長按存圖。
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('無法建立小抄卡預覽。'));
    }, { once: true });
    reader.addEventListener('error', () => reject(new Error('無法建立小抄卡預覽。')), { once: true });
    reader.readAsDataURL(blob);
  });
}
function clearContactSheetOutput() {
  const previous = urls.get('contact-sheet-download');
  if (previous) { URL.revokeObjectURL(previous); urls.delete('contact-sheet-download'); }
  const link = $('contact-sheet-download'); link.hidden = true; link.removeAttribute('href');
  const previewImage = $('contact-sheet-preview'); previewImage.hidden = true; previewImage.removeAttribute('src');
}
function referenceSegmentBounds() {
  const startMs = Math.round(Number($('start').value) * 1000);
  const rawEnd = $('end').value.trim();
  const endMs = rawEnd ? Math.round(Number(rawEnd) * 1000) : referenceDurationMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs || endMs > referenceDurationMs) return null;
  return { startMs, endMs };
}
function updateContactSheetControls(comparisonAvailable = false) {
  const currentSource = urls.get('reference') || '';
  if (currentSource !== contactSheetReferenceSource) {
    contactSheetReferenceSource = currentSource;
    clearContactSheetOutput();
  }
  const mode = contactSheetModeValue($('contact-sheet-mode').value);
  const grid = state && currentVideo()?.beatGrid;
  const eightSelect = $('contact-sheet-eight');
  const hasRef = referenceDurationMs > 0;
  if (grid && hasRef) {
    const maxEight = resolveMaxEight(grid, referenceDurationMs);
    const bounds = referenceSegmentBounds();
    const defaultEight = bounds ? (beatPosition(grid, bounds.startMs)?.eight ?? 1) : 1;
    const previousEight = Number(eightSelect.value);
    const signature = `${grid.bpm}:${grid.firstBeatMs}:${maxEight}`;
    if (eightSelect.dataset.gridSignature !== signature) {
      eightSelect.dataset.gridSignature = signature;
      eightSelect.replaceChildren();
      for (let e = 1; e <= maxEight; e++) {
        const option = document.createElement('option');
        option.value = String(e);
        option.textContent = `第 ${e} 組八拍`;
        eightSelect.append(option);
      }
      eightSelect.value = String(Math.min(maxEight, Math.max(1, Number.isSafeInteger(previousEight) && previousEight >= 1 ? previousEight : defaultEight)));
    }
    eightSelect.disabled = !!active || storageUnconfirmed();
  } else {
    if (eightSelect.dataset.gridSignature !== 'even') {
      eightSelect.dataset.gridSignature = 'even';
      eightSelect.replaceChildren();
      const option = document.createElement('option');
      option.value = '1';
      option.textContent = '無拍點（依區間等分 8 拍）';
      eightSelect.append(option);
    }
    eightSelect.disabled = true;
  }

  const controlsDisabled = !hasRef || !!active || storageUnconfirmed();
  $('contact-sheet-controls').disabled = controlsDisabled;
  if (controlsDisabled) {
    $('contact-sheet-export').disabled = true;
    $('contact-sheet-status').textContent = storageUnconfirmed() ? storageUnconfirmedMessage : !hasRef ? '先選好示範影片，即可產生「僅老師示範」小抄卡；載入練習影片後開放並排與疊影模式。' : '正在處理中，完成後即可繼續匯出小抄卡。';
    return;
  }
  if (mode !== 'reference' && !comparisonAvailable) {
    $('contact-sheet-export').disabled = true;
    $('contact-sheet-status').textContent = '並排與疊影模式需要先載入練習影片並確認有效的共同比較區間，或改選「僅老師示範」。';
    return;
  }
  if (mode === 'reference' && !referenceSegmentBounds()) {
    $('contact-sheet-export').disabled = true;
    $('contact-sheet-status').textContent = '請先設定有效的開始與結束秒數（終點須晚於起點且不超過示範片長）。';
    return;
  }
  $('contact-sheet-export').disabled = false;
  if (!$('contact-sheet-download').hidden) return;
  $('contact-sheet-status').textContent = grid
    ? `將依已保存的 ${grid.bpm} BPM 拍點抓取第 ${eightSelect.value} 組八拍；超出區間的格會標示空白格，不會越界。`
    : '尚未設定手動拍點，將依目前區間等分 8 格產生分解小抄卡。';
}
function updateSourceTimelines() {
  for (const entry of sourceTimelines) {
    const duration = entry.duration() / 1000;
    const disabled = !duration || !!active || storageUnconfirmed() || $('compare').getAttribute('aria-busy') === 'true';
    entry.slider.disabled = disabled;
    for (const button of entry.buttons.querySelectorAll('button')) button.disabled = disabled;
    entry.slider.max = String(duration || 1);
    const time = Math.max(0, Math.min(duration, entry.video.currentTime || 0));
    entry.slider.value = String(time); entry.time.value = `${time.toFixed(3)} 秒`; entry.slider.setAttribute('aria-valuetext', `${time.toFixed(3)} 秒`);
    const start = entry.start();
    entry.chosen.textContent = !duration ? '尚未選片' : start < 0 ? `原片從 0 秒開始；比較偏移 ${start.toFixed(3)} 秒` : `已設起點 ${start.toFixed(3)} 秒`;
    // 刻度只隨來源長度重建；播放位置更新不能每次換掉滑桿或鍵盤焦點。
    if (entry.ruler.dataset.duration !== String(duration)) {
      entry.ruler.dataset.duration = String(duration); entry.ruler.replaceChildren();
      for (let i = 0; i <= 4; i++) {
        const tick = document.createElement('span'); tick.textContent = `${Number((duration * i / 4).toFixed(2))} 秒`; entry.ruler.append(tick);
      }
    }
  }
}
function locateSource(entry, seconds) {
  if (entry.slider.disabled || active) return;
  // 共同比較的偏移只能明確設起點時改；此處只讓使用者在原片中找同一個動作。
  stopPractice(); entry.video.pause();
  try { entry.video.currentTime = Math.max(0, Math.min(entry.duration() / 1000, seconds)); updateSourceTimelines(); }
  catch { status('影片尚未就緒，請重新選片後再定位；原片與起點保留。'); }
}
for (const entry of sourceTimelines) {
  entry.slider.addEventListener('input', () => locateSource(entry, Number(entry.slider.value)));
  for (const button of entry.buttons.querySelectorAll('button')) button.addEventListener('click', () => {
    const target = button.dataset.frameStep
      ? stepFrameTime(entry.video.currentTime, Number(button.dataset.frameStep), entry.duration() / 1000, DEFAULT_FRAME_RATE)
      : entry.video.currentTime + Number(button.dataset.seek);
    locateSource(entry, target);
  });
  for (const name of ['timeupdate', 'seeked']) entry.video.addEventListener(name, updateSourceTimelines);
}
async function operation(task) {
  if (active) return;
  if (storageUnconfirmed()) { showStorageRecovery(); return; }
  const queued = transitionOperation(operationMachine, { type: 'enqueue' });
  if (!queued.accepted) return;
  operationMachine = queued.snapshot;
  const { generation } = operationMachine;
  const controller = new AbortController(), trigger = document.activeElement;
  const onAbort = () => {
    operationMachine = transitionOperation(operationMachine, { type: 'cancel', generation }).snapshot;
  };
  controller.signal.addEventListener('abort', onAbort, { once: true });
  operationTrigger = trigger; operationFocus = null;
  active = controller; preparation.updateControls(); gestureRemote.disable(); updateStopControl();
  for (const id of /** @type {const} */ (['controls', 'compare', 'practice', 'library-panel', 'contact-sheet-section', 'angle-switcher'])) $(id).setAttribute('aria-busy', 'true');
  for (const id of /** @type {const} */ (['inventory-controls', 'import-controls', 'relink-controls', 'delete-controls'])) $(id).disabled = true;
  $('share-controls').disabled = true;
  $('existing-mode').disabled = true;
  for (const id of /** @type {const} */ (['reference-start', 'reference-end', 'self-start'])) $(id).disabled = true;
  stopPractice();
  $('controls').disabled = true; $('compare').disabled = true;
  if (typeof waveformTimeline !== 'undefined') waveformTimeline.setDisabled(true);
  $('auto-sync').disabled = true; $('auto-sync-undo').disabled = true;
  reference.controls = false; self.controls = false;
  updateOverlayControls();
  $('practice').disabled = true;
  $('ramp-controls').disabled = true;
  $('clip-trim-controls').disabled = true;
  $('beat-guide').disabled = true;
  for (const el of $('library-panel').querySelectorAll('button, input, select')) (/** @type {HTMLButtonElement | HTMLInputElement | HTMLSelectElement} */ (el)).disabled = true;
  if (typeof dashboard !== 'undefined') dashboard.syncLock();
  // 操作開始時即使未重繪角度列，也須立刻鎖住篩選與切換按鈕，並保留獨立抽取測試的 typeof 防護。
  if (typeof syncAngleSwitcherLock === 'function') syncAngleSwitcherLock();
  try {
    await ready; await comparisonSave;
    // 等待期間也可能轉為未確認；已排隊的換片不能越過封鎖，否則仍會清掉當次自拍。
    if (storageUnconfirmed()) throw new Error(storageUnconfirmedMessage);
    operationMachine = transitionOperation(operationMachine, { type: 'start', generation }).snapshot;
    await task(controller.signal);
    operationMachine = transitionOperation(operationMachine, { type: 'complete', generation }).snapshot;
  }
  catch (caught) {
    const failure = classifyOperationFailure(caught, {
      storageUnconfirmed: storageUnconfirmed(),
      storageUnconfirmedMessage,
      comparisonPlayback,
    });
    operationMachine = transitionOperation(operationMachine, { type: 'fail', generation, errorCode: failure.diagnosticCode }).snapshot;
    releaseCamera();
    status(failure.statusMessage);
    // 原生錯誤可能含檔名／裝置資訊；可帶走的診斷只留分類，詳細說明留在本機狀態。
    diagnostics.lastError = failure.diagnosticCode;
  } finally {
    controller.signal.removeEventListener('abort', onAbort);
    reference.pause(); self.pause();
    // 離開共同預覽或匯出後恢復單片練習監聽（老師 100%、自己靜音），並還原 Safari 原生音量快照。
    audioMonitor.apply({ exporting: false, practicing: true });
    if (audio?.state === 'running') await audio.suspend().catch(() => {});
    active = null; comparisonPlayback = null;
    operationMachine = transitionOperation(operationMachine, { type: 'reset', generation }).snapshot;
    $('controls').disabled = false; $('pause-comparison').hidden = true;
    // 比較結束先收起暫停控制，再恢復練習速度，避免下一次播放沿用合成設定。
    applyPracticeSettings(); drawPractice();
    reference.controls = true; self.controls = true;
    for (const id of /** @type {const} */ (['controls', 'compare', 'practice', 'library-panel', 'contact-sheet-section', 'angle-switcher'])) $(id).setAttribute('aria-busy', 'false');
    updateControls(); report();
    const current = document.activeElement, requested = operationFocus;
    const currentDialog = current?.closest?.('dialog') ?? null;
    const requestedDialog = requested?.closest?.('dialog') ?? null;
    operationTrigger = null; operationFocus = null;
    // 明確下一步且仍停在觸發控制時也要換焦；使用者已移到停止鍵等處則不搶回。
    if (shouldRestoreOperationFocus({
      current,
      trigger,
      requested,
      isDocumentRoot: current === document.body || current === document.documentElement,
      sameDialog: Boolean(currentDialog && currentDialog === requestedDialog),
    })) focusControl(requested || trigger);
  }
}
function abortIfNeeded(signal) { signal.throwIfAborted(); }
/** @returns {Promise<void>} */
function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', aborted); resolve(); }, ms);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}
/** @param {Partial<import('./types').Comparison>} [overrides] */
function recipe(overrides = {}) {
  const value = { startMs: Math.round(Number($('start').value) * 1000), endMs: Math.round(Number($('end').value) * 1000), rate: Number($('rate').value), offsetMs: Math.round(Number($('offset').value) * 1000), selfDurationMs,
    referenceMirror: $('reference-mirror').checked, selfMirror: $('self-mirror').checked, ...overrides };
  if (!referenceDurationMs || value.endMs > referenceDurationMs) throw new Error('片段終點超過示範影片長度。');
  // 右片未載入時只驗設定；真正共同區間等實片載入後才計算。
  comparison({ ...value, selfDurationMs: selfDurationMs || MAX_COMPARISON_MS });
  return value;
}
function mirrors() {
  // 只翻轉媒體層，避免連控制文字一起反向；取景與輸出刻意使用不同欄位。
  preview.classList.toggle('mirror', $('preview-mirror').checked);
  // 原生 video 控制不翻轉；真正的鏡像比較以 canvas 與同一份配方呈現。
  if (referenceDurationMs && selfDurationMs && !active) {
    try { draw(recipe()); } catch { /* 尚未填好配方時保留上一幀。 */ }
  }
}
async function prepareAudio() {
  if (!audio) {
    audio = new AudioContext();
    monitor = audio.createGain();
    // Safari 直接播放原片；一旦掛上元素來源便無法還原原生聲路，會再次觸發開頭漏音。
    if (!localAudio) {
      audioSource = audio.createMediaElementSource(reference);
      audioDestination = audio.createMediaStreamDestination();
      // 同一個 video 一生只能掛一個來源節點；重試匯出時重用，避免第二次無聲或拋錯。
      audioSource.connect(monitor).connect(audio.destination);
      audioSource.connect(audioDestination);
      // 交給監聽控制器接管已建立的單例節點，絕不再次對 reference 呼叫 createMediaElementSource。
      audioMonitor.attach({ context: audio, referenceSource: audioSource, referenceGain: monitor });
    }
  }
  await audio.resume();
  if (audio.state !== 'running') throw new Error('音訊尚未啟動，請再次點按重試。');
}
async function countIn(grid, rate, signal) {
  const plan = countInPlan(grid, rate), start = audio.currentTime + 0.05;
  const cancel = scheduleCountIn(audio, plan, start), deadline = performance.now() + plan.durationMs + 2050;
  let lastCueBeat = -1, completed = false;
  try {
    while (audio.currentTime < start + plan.durationMs / 1000) {
      abortIfNeeded(signal);
      if (audio.state !== 'running' || performance.now() > deadline) throw new Error('拍數倒數中斷，請重新點按錄影。');
      // 聲音與文字跟同一音訊時鐘；不逐拍累加 setTimeout，避免慢速倒數越來越偏。
      const passed = Math.max(0, (audio.currentTime - start) * 1000);
      const beat = Math.max(1, plan.beats - Math.floor(passed / plan.intervalMs));
      status(`${beat} 拍後開始（${rate}×），請就定位。`);
      if (beat !== lastCueBeat) { lastCueBeat = beat; voiceCue.announceCountIn(beat); }
      await wait(30, signal);
    }
    completed = true;
  } finally { cancel(); if (!completed) voiceCue.cancel(); }
}
function resetOverlayLayout(repaint = true) {
  for (const [input, output] of overlayLayoutFields) {
    $(input).value = $(input).defaultValue; $(output).textContent = `${$(input).value}%`;
  }
  $('overlay-auto-align-status').textContent = '';
  if (repaint && !overlay.hidden) drawOverlay(recipe());
}
function resetAdjustedSide(repaint = true) {
  for (const [input, output] of adjustedSideFields) {
    $(input).value = $(input).defaultValue; $(output).textContent = `${$(input).value}%`;
  }
  if (repaint && !adjustedSide.hidden) drawAdjustedSide(recipe());
}
function currentLoupe() { return normalizeLoupe(loupeState); }
// 回傳 null 而非 undefined，避免傳入 draw／drawOverlay 時誤觸預設參數 currentLoupe() 而把預覽放大鏡烘進未勾選的匯出成品。
function currentExportLoupe() { return $('loupe-export').checked && !isDefaultLoupe(loupeState) ? currentLoupe() : null; }
function updateLoupeStatus(available = !overlay.hidden) {
  $('loupe-status').textContent = !available
    ? '先選好老師與自己的影片，並確認兩片有共同的比較區間，即可使用腳步／手勢局部放大鏡。'
    : $('loupe-controls').disabled
      ? '正在處理影片，完成後即可繼續調整放大鏡。'
      : `目前：${loupeLabel(loupeState)}（兩側同步放大，左右平移已配合單側鏡像）。`;
}
function syncLoupeControls() {
  const state = currentLoupe();
  for (const [preset, id] of loupePresetButtons) $(id).setAttribute('aria-pressed', String(state.preset === preset));
  $('loupe-zoom').value = String(state.zoom); $('loupe-zoom-value').textContent = `${state.zoom.toFixed(1)}×`;
  const panX = Math.round(state.panX * 100), panY = Math.round(state.panY * 100);
  $('loupe-pan-x').value = String(panX); $('loupe-pan-x-value').textContent = `${panX}%`;
  $('loupe-pan-y').value = String(panY); $('loupe-pan-y-value').textContent = `${panY}%`;
}
function applyLoupe(next, repaint = true) {
  loupeState = normalizeLoupe(next);
  syncLoupeControls();
  updateLoupeStatus();
  if (repaint && !overlay.hidden && !active) draw(recipe());
  if ($('loupe-export').checked) updateIntersection();
}
function resetLoupe(repaint = true) {
  loupeState = presetLoupe('full');
  $('loupe-export').checked = false;
  syncLoupeControls();
  updateLoupeStatus();
  if (repaint && !overlay.hidden && !active) draw(recipe());
}
function comparisonSources() {
  return {
    reference: { frame: videoFrame(reference), track: following.track('reference') },
    self: { frame: videoFrame(self), track: following.track('self') },
  };
}
/** @param {import('./types').Comparison} value @param {HTMLCanvasElement} [target] @param {CanvasRenderingContext2D} [targetContext] @param {import('./types').OverlayPresentation} [presentation] @param {import('./types').LoupeState | null} [loupe] */
function drawOverlay(value, target = overlay, targetContext = overlayContext, presentation = overlayPresentation(), loupe = currentLoupe()) {
  renderOverlay(targetContext, target.width, target.height, comparisonSources(), value, presentation, loupe);
}
/** @param {import('./types').Comparison} value @param {import('./types').LoupeState | null} [loupe] */
function drawAdjustedSide(value, loupe = currentLoupe()) {
  if (adjustedSide.hidden) return;
  const values = adjustedSideFields.map(([input]) => Number($(input).value) / 100);
  renderAdjustedSide(adjustedSideContext, canvas, comparisonSources(), value, values, loupe);
}
/** @param {import('./types').Comparison} value @param {boolean} [withOverlay] @param {import('./types').LoupeState | null} [loupe] */
function draw(value, withOverlay = true, loupe = currentLoupe()) {
  drawSideBySide(context, comparisonSources(), value, loupe);
  // 合成時只畫輸出來源，額外試看框不增加編碼期間的繪圖負擔。
  if (withOverlay) { drawOverlay(value, overlay, overlayContext, overlayPresentation(), loupe); drawAdjustedSide(value, loupe); }
}
async function align(value, elapsedMs, signal, waitForFrame = false) {
  reference.pause(); self.pause();
  // 慢速音高處理曾讓成檔聲音早於畫面；預覽與輸出共用自然變調，結束後才恢復練習音高。
  if ('preservesPitch' in reference) reference.preservesPitch = false;
  const target = positions(value, elapsedMs);
  comparisonElapsedMs = elapsedMs;
  await Promise.all([seek(reference, target.referenceMs / 1000, signal, waitForFrame), seek(self, target.selfMs / 1000, signal, waitForFrame)]);
  draw(value);
  syncFrameReadout(elapsedMs);
}
async function timeline(value, signal, exporting, captureFrame = () => {}, startOutput = () => {}, outputAudioTime = () => NaN, render = () => draw(value, !exporting)) {
  const { durationMs } = comparison(value);
  const first = positions(value, 0);
  reference.playbackRate = value.rate; self.playbackRate = 1;
  // 匯出強制鎖定老師單軌輸出並靜音監聽；共同預覽才套用使用者所選的監聽模式並同步最新實際狀態。
  audioMonitor.apply({ exporting, practicing: false });
  if (!exporting) updateAudioMonitorUI();
  const starting = new AbortController(), cancelStart = () => starting.abort(signal.reason);
  signal.addEventListener('abort', cancelStart, { once: true }); if (signal.aborted) cancelStart();
  try {
    // Safari 先看到真正前進的來源影格，回零後的 seek 才會產生新的目標影格通知。
    const frames = exporting ? [presentedFrame(reference, starting.signal, frame => !localAudio || frame.mediaTime > first.referenceMs / 1000 + 0.001), presentedFrame(self, starting.signal, frame => !localAudio || frame.mediaTime > first.selfMs / 1000 + 0.001)] : [];
    await Promise.all([...frames, Promise.resolve().then(() => reference.play()), Promise.resolve().then(() => self.play())]);
    // 先喚醒解碼與音訊，再回到配方起點；不能靠錄晚一點而省略自拍開頭。
    if (exporting) await align(value, 0, starting.signal, localAudio);
    // 錄製先接受輸入再啟播；不能等依賴後續影格的 start 通知，否則彼此等待。
    abortIfNeeded(signal); await startOutput(); abortIfNeeded(signal);
    if (exporting) await Promise.all([reference.play(), self.play()]);
  } finally { starting.abort(); signal.removeEventListener('abort', cancelStart); }
  const began = performance.now();
  let maxDriftMs = 0, maxRenderGapMs = 0, lastFrameAt = began, lastCaptureAt = began - 1000 / 30, lastProgress = began, lastElapsed = 0;
  await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
    let frame, finished = false;
    const videoFrames = new Map();
    const finish = error => {
      if (finished) return;
      finished = true; cancelAnimationFrame(frame); signal.removeEventListener('abort', aborted);
      for (const [video, id] of videoFrames) video.cancelVideoFrameCallback(id);
      videoFrames.clear(); error ? reject(error) : resolve();
    };
    const paint = now => {
      if (now - lastCaptureAt >= 1000 / 30 - 1) {
        // 每輪只畫選定的輸出佈局，兩種影片沿用同一時鐘與編碼護欄。
        render(); captureFrame();
        lastCaptureAt = advanceCaptureBudget(lastCaptureAt, now);
      }
    };
    const watchVideo = video => {
      if (!video.requestVideoFrameCallback || finished) return;
      const id = video.requestVideoFrameCallback(() => {
        if (finished || signal.aborted) return;
        try { paint(performance.now()); watchVideo(video); } catch (error) { finish(error); }
      });
      videoFrames.set(video, id);
    };
    // 影片元素捲出可見區時仍須消費實際影格更新；只看 currentTime 不代表像素已換新。
    // rAF 保持共同時鐘與輸出節奏，影格通知則讓兩側解碼內容持續進入合成。
    watchVideo(reference); watchVideo(self);
    const aborted = () => finish(signal.reason);
    signal.addEventListener('abort', aborted, { once: true });
    const tick = () => {
      if (signal.aborted) return aborted();
      const elapsedMs = (reference.currentTime * 1000 - first.referenceMs) / value.rate;
      // BufferSource 不會跟著影片等 play 或停滯；沿用 G2 的 100ms 限制，超標先拒絕，不能保存錯位影片。
      const audioElapsedMs = outputAudioTime();
      if (exporting && !Number.isNaN(audioElapsedMs) && Math.abs(audioElapsedMs - elapsedMs) > 100) return finish(new Error('音訊與畫面偏移超過 100ms，未完成合成；請降低負載後重試。'));
      if (elapsedMs >= durationMs - 20 || (reference.ended && elapsedMs >= durationMs - 100)) return finish();
      if (reference.ended || self.ended || reference.paused || self.paused) return finish(new Error('播放提前中斷，未完成合成。'));
      const now = performance.now();
      maxRenderGapMs = Math.max(maxRenderGapMs, now - lastFrameAt); lastFrameAt = now;
      if (elapsedMs > lastElapsed + 1) { lastProgress = now; lastElapsed = elapsedMs; }
      if (now - lastProgress > 1000 || now - began > durationMs + 10_000) return finish(new Error('播放停滯，請降低負載後重試。'));
      const driftMs = self.currentTime * 1000 - (first.selfMs + elapsedMs);
      maxDriftMs = Math.max(maxDriftMs, Math.abs(driftMs));
      // 小偏差用速率輕調，不逐幀 seek；大偏差停止輸出，避免把壞同步標成成功。
      self.playbackRate = Math.max(0.95, Math.min(1.05, 1 - driftMs / 2000));
      if (exporting && Math.abs(driftMs) > 250 && now - began > 500) return finish(new Error('兩側偏移超過 250ms，請重新校正／降低負載。'));
      try { paint(now); } catch (error) { return finish(error); }
      comparisonElapsedMs = Math.max(0, Math.min(durationMs, elapsedMs));
      $('progress').value = Math.max(0, elapsedMs / durationMs);
      $('scrub').value = String(Math.max(0, elapsedMs / 1000));
      syncFrameReadout(comparisonElapsedMs);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }));
  reference.pause(); self.pause(); self.playbackRate = 1;
  $('progress').value = 1;
  return { elapsedMs: Math.round(performance.now() - began), observedMaxDriftMs: Math.round(maxDriftMs), maxRenderGapMs: Math.round(maxRenderGapMs) };
}
/** @param {Blob} file @param {HTMLVideoElement} video @param {string} key @param {AbortSignal} [signal] @param {(selection: {file: Blob, duration: number}) => Promise<void>} [beforeCommit] */
async function loadCandidate(file, video, key, signal, beforeCommit = async _selection => {}) {
  const previous = urls.get(key), previousTime = video.currentTime, previousRate = video.playbackRate;
  let nextUrl;
  try {
    if (!file.size) throw new Error('這是空檔案，請重新選取。');
    nextUrl = URL.createObjectURL(file);
    const duration = await load(video, nextUrl, signal);
    signal?.throwIfAborted();
    // metadata 寫入失敗時也要還原舊影片；不能先換掉畫面再發現配方無法保存。
    await beforeCommit({ file, duration });
    signal?.throwIfAborted();
    // 新片解碼成功才釋放舊 URL；取消或壞檔仍能回到原先位置，不破壞筆記綁定。
    if (previous) URL.revokeObjectURL(previous);
    urls.set(key, nextUrl);
    return duration;
  } catch (caught) {
    if (nextUrl) {
      URL.revokeObjectURL(nextUrl);
      if (previous) {
        try { const duration = await load(video, previous); await seek(video, Math.min(previousTime, duration / 1000)); }
        catch { /* 解碼資源不足仍保留舊 URL 與筆記，供重新選檔，不以重置解決。 */ }
        video.playbackRate = previousRate;
      } else { video.removeAttribute('src'); video.load(); }
    }
    throw caught;
  }
}
async function chooseFile(input, video, key, signal, beforeCommit = async _selection => {}) {
  try {
    const selected = input.files?.[0]; if (!selected) return null;
    const file = await normalizedVideo(selected);
    const duration = await loadCandidate(file, video, key, signal, beforeCommit);
    const picker = key === 'reference' ? $('reference-picker') : $('self-picker');
    // 解碼與資料提交成功才收合；壞檔、取消或保存失敗要留在原選片位置重試。
    const label = key === 'reference' ? $('reference-selection') : $('self-selection');
    label.textContent = selected.name; label.dataset.source = video.getAttribute('src') || '';
    picker.open = false;
    focusControl(picker.querySelector('summary'));
    return { file, duration };
  } finally { input.value = ''; }
}
$('existing-mode').addEventListener('click', () => {
  if (active) return;
  releaseCamera(); stopPractice(); existingMode = true;
  if (!activeTakeId) $('rate').value = '1';
  updateControls();
  status('先選左邊示範影片，再選右邊練習影片；各自播放找到同一個動作，設為起點。全程不開相機。');
  const choosingSelf = referenceDurationMs && currentVideoId;
  // 入口可能在上次成功選片後收起，先展開才能把鍵盤焦點交給選片按鈕。
  (choosingSelf ? $('self-picker') : $('reference-picker')).open = true;
  (choosingSelf ? $('select-self-video') : $('select-video')).focus();
});
// 每張卡片只開自己的原生欄位；清空檔案欄位以便同檔重試後，仍用旁邊狀態顯示已載入。
$('select-video').addEventListener('click', () => $('reference-file').click());
$('select-self-video').addEventListener('click', () => $('self-file').click());
$('reference-file').addEventListener('change', () => operation(async signal => {
  if (!$('reference-file').files?.[0]) return;
  if (keepMarkerDraft() || keepPreparationFormDraft(pendingLinkId)) { $('reference-file').value = ''; return; }
  if (demoActive) {
    // 使用者改選自己影片時先安全退出範例沙盒，確保真實檔案只存入真正的本機筆記庫。
    await exitDemoMode();
  } else if (takeBlob && !pendingLinkId && !confirm(comparisonOnly ? '更換示範影片前，請先下載目前的 VS。確定更換？' : '更換示範前，請先下載自拍與 VS。確定改選？')) { $('reference-file').value = ''; return; }
  releaseCamera();
  const videoId = crypto.randomUUID(), assetId = crypto.randomUUID();
  const selected = await chooseFile($('reference-file'), reference, 'reference', signal, async candidate => {
    if (pendingLinkId) return;
    await saveData(data => {
      data.videos.push({ id: videoId, title: `練舞影片 ${data.videos.length + 1}`, durationMs: candidate.duration, revision: 1 });
      data.assets.push({ id: assetId, videoId, kind: 'reference', byteLength: candidate.file.size, mimeType: candidate.file.type, durationMs: candidate.duration, mediaIncluded: false, state: 'session-only', storageKind: 'session' });
    }, undefined, signal);
  });
  if (!selected) return;
  stopBeatGuide({ close: true });
  stopRampCueAudio({ close: true });
  clearClipTrimResult();
  clearMarkerEditor(); referenceDurationMs = selected.duration; currentReferenceFile = selected.file;
  download('reference-download', selected.file, 'dance-reference'); updateAudioStatus();
  if (pendingLinkId) {
    currentVideoId = null; $('confirm-link').hidden = false;
    status('請播放並核對標記位置，再點「確認連結到這份筆記」。'); return;
  }
  // 選片先給完整範圍，避免每次練整支影片都要手動解除 15 秒預設。
  $('start').value = '0'; $('end').value = String(selected.duration / 1000);
  $('offset').value = '0'; $('rate').value = '1'; resetComparisonScrub();
  selfDurationMs = 0; takeBlob = null; activeTakeId = null; pendingTakeId = null; $('confirm-take').hidden = true; clearAutoSyncUndo(true);
  if (outputBlob) $('output-status').textContent = '這是上一組比較的 VS；原檔仍保留，新片請重新對齊及匯出。';
  self.pause(); self.removeAttribute('src'); self.load();
  const previous = urls.get('self'); if (previous) URL.revokeObjectURL(previous); urls.delete('self');
  currentVideoId = videoId; sessionMedia.set(assetId, selected.file);
  recallState = resetRecallLoop(recallState); renderRecallMask();
  $('video-title').value = requireCurrentVideo().title; renderLibrary();
  status(`示範影片已載入：${reference.videoWidth}×${reference.videoHeight}，${(selected.duration / 1000).toFixed(1)} 秒。請選右邊練習影片，對齊同一個動作。`);
}));
$('self-file').addEventListener('change', () => operation(async signal => {
  if (demoActive) { $('self-file').value = ''; throw new Error('目前為內建範例模式；請先按「清除範例」並選取自己的示範影片。'); }
  if (!referenceDurationMs || !currentVideoId) throw new Error('請先載入並連結示範影片。');
  if (takeBlob && !pendingTakeId && !confirm(comparisonOnly ? '確定更換練習影片？已匯出的 VS 仍會保留。' : '請先下載上一段自拍。確定載入另一段？')) { $('self-file').value = ''; return; }
  releaseCamera();
  let savedTake;
  const selected = await chooseFile($('self-file'), self, 'self', signal, async candidate => {
    if (pendingTakeId) return;
    const value = recipe({ rate: 1, offsetMs: 0, selfDurationMs: candidate.duration });
    comparison(value);
    const assetId = crypto.randomUUID();
    // 外部影片直接建立 ready 配對；不經相機 recording／chunks，也不自動寫入 Blob。
    await saveData(data => {
      data.assets.push({ id: assetId, kind: 'take', byteLength: candidate.file.size, mimeType: candidate.file.type, durationMs: candidate.duration, mediaIncluded: false, state: 'session-only', storageKind: 'session' });
      savedTake = addComparison(data, value, assetId);
    }, undefined, signal);
  });
  if (!selected) return;
  selfDurationMs = selected.duration; takeBlob = selected.file; self.muted = true;
  existingMode = true; download('take-download', takeBlob, 'dance-self');
  if (pendingTakeId) { $('confirm-take').hidden = false; status('請播放預覽自拍原片，再確認連結到待恢復的 take。'); return; }
  activeTakeId = savedTake.id; $('rate').value = '1'; $('offset').value = '0'; resetComparisonScrub(); clearAutoSyncUndo(true);
  sessionMedia.set(savedTake.cameraAssetId, selected.file);
  status(comparisonOnly ? '兩片已載入。設定同一個動作的起點，再一起預覽或輸出 VS。原片不會自動上傳。' : '兩片已載入，原片只在本次開啟。各自選起點，或直接共同預覽；需要重開自動取回時再保存副本。'); updateIntersection(); draw(recipe());
}));
$('camera-facing').addEventListener('change', () => {
  if (active) return;
  releaseCamera(); $('camera').textContent = $('camera-facing').value === 'environment' ? '開啟後相機' : '開啟前相機';
  status('鏡頭選擇已變更，請按開啟相機；尚未存取新鏡頭。');
});
$('new-take').addEventListener('click', () => operation(async () => {
  if (demoActive) throw new Error('目前為內建範例模式；請先按「清除範例」再開啟自己的相機或練習段。');
  if (takeBlob && !confirm('請先下載目前自拍與 VS。準備新一段後，已保存的舊 take 仍會保留，確定繼續？')) { releaseCamera(); status('已取消準備下一段，原自拍仍保留。'); return; }
  releaseCamera(); self.pause(); self.removeAttribute('src'); self.load();
  const old = urls.get('self'); if (old) { URL.revokeObjectURL(old); urls.delete('self'); }
  selfDurationMs = 0; takeBlob = null; activeTakeId = null; pendingTakeId = null; $('confirm-take').hidden = true; $('offset').value = '0'; resetComparisonScrub(); clearAutoSyncUndo(true);
  $('intersection').textContent = '請設定新片段與速度，再開啟相機。'; status('已準備下一段；原有錄影與筆記仍保留。');
}));
$('camera').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('目前為內建範例模式；請先按「清除範例」再開啟相機。');
  recipe();
  existingMode = false;
  if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('相機需要受信任的 HTTPS 或此電腦的 localhost。');
  releaseCamera(); status('請在瀏覽器中允許相機；不會要求麥克風。');
  const facing = $('camera-facing').value;
  if (!['user', 'environment'].includes(facing)) throw new Error('請選擇前或後鏡頭。');
  // 後鏡頭缺少時明確失敗，不悄悄改用前鏡頭；桌面 webcam 仍可用預設前鏡頭。
  const pending = navigator.mediaDevices.getUserMedia({ video: { facingMode: facing === 'environment' ? { exact: 'environment' } : { ideal: 'user' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false }).catch(error => { throw signal.aborted ? signal.reason : cameraError(error, facing); });
  const stream = await /** @type {Promise<MediaStream>} */ (new Promise((resolve, reject) => {
    const cancelled = () => reject(signal.reason);
    signal.addEventListener('abort', cancelled, { once: true });
    pending.then(value => {
      signal.removeEventListener('abort', cancelled);
      if (signal.aborted) { value.getTracks().forEach(track => { track.stop(); }); reject(signal.reason); }
      else resolve(value);
    }, error => { signal.removeEventListener('abort', cancelled); reject(error); });
    if (signal.aborted) cancelled();
  }));
  // 權限對話框不能被 AbortController 關閉；遲到的串流仍要立即停止，不能漏開相機。
  if (signal.aborted) { stream.getTracks().forEach(track => { track.stop(); }); abortIfNeeded(signal); }
  camera = stream;
  const watch = new AbortController(); cameraWatch = watch;
  try {
    await mediaAction(preview, 'loadeddata', () => {
      preview.srcObject = stream; preview.hidden = false; $('preview-frame').hidden = false; self.hidden = true;
      return preview.play();
    }, signal);
    const interrupted = () => { if (camera === stream) { stop(); status('相機畫面已中斷，請重新開啟；已錄到的部分會保留。'); } };
    const track = stream.getVideoTracks()[0], width = preview.videoWidth, height = preview.videoHeight;
    track.addEventListener('ended', interrupted, { once: true, signal: watch.signal });
    track.addEventListener('mute', interrupted, { once: true, signal: watch.signal });
    preview.addEventListener('resize', () => { if (camera === stream && (preview.videoWidth !== width || preview.videoHeight !== height)) interrupted(); }, { signal: watch.signal });
    const cameraSettings = stream.getVideoTracks()[0].getSettings();
    // 裝置 label／deviceId 可能識別個人設備；診斷只留下必要能力數字。
    diagnostics.camera = Object.fromEntries(['width', 'height', 'frameRate', 'facingMode'].map(k => [k, cameraSettings[k]]));
    mirrors(); status(`相機已就緒${cameraSettings.facingMode ? '' : '（裝置未回報鏡頭方向，請自行確認畫面）'}。請把全身與腳步放在框內，再點倒數錄影。`);
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); releaseCamera(); throw error; }
}));
$('capture').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('目前為內建範例模式；請先按「清除範例」再開始錄影。');
  if (!camera) throw new Error('請先開啟相機。');
  if (beatDirty) throw new Error('請先保存或取消拍點編輯，再開始錄影。');
  const value = recipe(), expectedDurationMs = captureDuration(value);
  // 確認框的取消也會關閉預覽，避免使用者退出重錄後相機仍持續開啟。
  if (takeBlob && !confirm('請先下載目前自拍與 VS。重錄會建立新 take，已保存的舊段仍會保留，確定繼續？')) { releaseCamera(); status('已取消新錄影，原自拍與已保存的舊段都保留。'); return; }
  const info = /** @type {import('./types').CaptureInfo} */ ({ rate: value.rate, interrupted: true }); diagnostics.capture = info;
  let recording, take, partialBlob, captureIntegrityError, captureBuffer, captureSource, captureGain, captureAudioAt = NaN, stopRequested = false, chunkQueue = Promise.resolve(), chunkError, persistenceError, chunkIndex = 0;
  const muted = reference.muted;
  try {
    take = await beginTake(value);
    // 與恢復操作共用原生鎖，避免另一分頁把尚在錄製的 take 當成中斷接管。
    await withTakeLock(take.id, async () => {
      try {
        await prepareAudio();
        if (localAudio) {
          // Safari 切回音高保持會回跳；示範維持音高設定並靜音，只從同一原片準備本輪有界聲音。
          mutedBeforeInternalMute = muted;
          internalReferenceMute = true;
          reference.muted = true;
          if ('preservesPitch' in reference && !reference.preservesPitch) reference.preservesPitch = true;
          if (!muted && reference.volume > 0) captureBuffer = await decodeLocalAudio(currentReferenceFile, audio, value.startMs / 1000, (value.endMs - value.startMs) / 1000, signal);
        }
        await seek(reference, value.startMs / 1000, signal);
        if (localAudio) {
          // 先用非原速喚醒真實影格再回 A；否則原速長段在下一次改速播放仍可能退回關鍵影格。
          const warming = new AbortController(), cancelWarm = () => warming.abort(signal.reason);
          const timer = setTimeout(() => warming.abort(new Error('示範畫面準備逾時，請重新錄影。')), 2000);
          signal.addEventListener('abort', cancelWarm, { once: true });
          if (signal.aborted) cancelWarm();
          try {
            reference.playbackRate = 2;
            // 回 A 後可能收到前輪 17 秒的舊通知；位置真的前進且影格符合本輪 2× 的原 100ms 容差才算暖機。
            await Promise.all([presentedFrame(reference, warming.signal, frame => frame.mediaTime > value.startMs / 1000 + 0.001 && reference.currentTime > value.startMs / 1000 + 0.001 && Math.abs(frame.mediaTime - reference.currentTime) * 1000 / 2 <= 100), reference.play()]);
            reference.pause();
            await seek(reference, value.startMs / 1000, warming.signal);
          } finally { reference.pause(); warming.abort(); clearTimeout(timer); signal.removeEventListener('abort', cancelWarm); }
        }
        reference.playbackRate = value.rate;
        if (take.beatGrid?.countInBeats) await countIn(take.beatGrid, value.rate, signal);
        else for (let n = Number($('countdown').value); n > 0; n--) { status(`${n} 秒後開始，請就定位。`); await wait(1000, signal); }
        abortIfNeeded(signal);
        info.recorderRequestedMs = Math.round(performance.now());
        recording = record(camera, blob => {
          chunkQueue = chunkQueue.then(() => saveChunk(take.cameraAssetId, chunkIndex++, blob)).catch(error => {
            chunkError = error;
            // 舊 take 的遲到寫入失敗不能中止下一個操作；仍保留該 take 的 chunks 供恢復。
            if (active?.signal === signal && !signal.aborted) { active.abort(new Error('錄影片段保存失敗，請先下載原片。')); stop(); }
          });
        }, startedMs => { info.recorderStartedMs = startedMs; });
        // 原生也可能提早成功 stop；只有本輪明確要求的停止才可進完整錄影收尾。
        recording.done.then(() => {
          if (!stopRequested && active?.signal === signal && !signal.aborted) {
            captureIntegrityError = new Error('錄影未完成：錄製提早停止。未完成原片可另存；舊自拍與 VS 保留。');
            active.abort(captureIntegrityError); stop();
          }
        }, error => { if (active?.signal === signal && !signal.aborted) { active.abort(error); stop(); } });
        const began = performance.now();
        if (captureBuffer) {
          // 冷啟播或無螢幕 runner 下 play() 完成時 currentTime 可能仍停在 A 逾百毫秒；
          // 但半速 30fps 的 rVFC 僅每 67–133ms 觸發一次，單等影格容易在首兩格就超過 100ms 練習時間，故與 rAF 競速以時鐘推進為準。
          const starting = new AbortController(), cancelStart = () => starting.abort(signal.reason);
          const startTimer = setTimeout(() => starting.abort(new Error('示範畫面啟動逾時，請重新錄影。')), 2000);
          signal.addEventListener('abort', cancelStart, { once: true });
          if (signal.aborted) cancelStart();
          try {
            const targetTime = value.startMs / 1000;
            const clockAdvanced = typeof requestAnimationFrame === 'function'
              ? /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
                let rafId = 0, settled = false;
                /** @param {unknown} [error] */
                const done = error => {
                  if (settled) return;
                  settled = true;
                  if (rafId) cancelAnimationFrame(rafId);
                  starting.signal.removeEventListener('abort', onAbort);
                  if (error !== undefined) reject(error); else resolve();
                };
                const onAbort = () => done(starting.signal.reason || new DOMException('操作已停止', 'AbortError'));
                const tick = () => {
                  if (settled) return;
                  if (reference.currentTime > targetTime + 0.001 || reference.ended) { done(); return; }
                  rafId = requestAnimationFrame(tick);
                };
                if (starting.signal.aborted) { onAbort(); return; }
                starting.signal.addEventListener('abort', onAbort, { once: true });
                rafId = requestAnimationFrame(tick);
              }))
              : null;
            const frameReady = presentedFrame(reference, starting.signal, frame => (reference.currentTime > targetTime + 0.001 && frame.mediaTime >= targetTime && Math.abs(frame.mediaTime - reference.currentTime) * 1000 / value.rate <= 100) || reference.ended);
            await Promise.all([clockAdvanced ? Promise.race([frameReady, clockAdvanced]) : frameReady, reference.play()]);
          } finally { starting.abort(); clearTimeout(startTimer); signal.removeEventListener('abort', cancelStart); }
        } else await reference.play();
        info.referencePlayResolvedMs = Math.round(performance.now()); info.referenceAtPlayMs = Math.round(reference.currentTime * 1000); info.interrupted = false;
        if (captureBuffer) {
          // 啟播延遲若使練習時間已前進超過 100ms 才送達首格，再略過對應 PCM 會悄悄遺失開頭聲音，須於排程前依播放速度拒絕並保留中斷原片。
          const skippedPracticeMs = Math.max(0, reference.currentTime * 1000 - value.startMs) / value.rate;
          if (skippedPracticeMs > 100) {
            captureIntegrityError = new Error('示範聲音中斷或不同步，請重新錄影。');
            throw captureIntegrityError;
          }
          captureSource = audio.createBufferSource(); captureGain = audio.createGain();
          captureSource.buffer = captureBuffer; captureSource.playbackRate.value = value.rate;
          captureGain.gain.value = reference.volume;
          captureSource.connect(captureGain).connect(audio.destination);
          // 錄影仍先於示範；以首格推進後實際走過的來源秒數對齊 PCM 起點與時鐘原點，不減延遲常數也不放寬 ±100ms。
          const sourceOffsetSec = Math.max(0, Math.min(Math.max(0, captureBuffer.duration - 0.001), reference.currentTime - value.startMs / 1000));
          try {
            const scheduleAt = audio.currentTime + 0.01;
            captureAudioAt = scheduleAt - sourceOffsetSec / value.rate;
            captureSource.start(scheduleAt, sourceOffsetSec);
          } catch (error) { captureIntegrityError = error instanceof Error ? error : new Error('示範聲音無法啟動。'); throw captureIntegrityError; }
        }
        status('錄影中。示範到片段終點會停止，也可隨時按停止。');
        /** @type {{contextTime: number, performanceTime: number} | undefined} */
        let previousCaptureOutputTimestamp;
        const checkCaptureAudio = () => {
          // 聲音與示範沿同一 A／r 映射；時鐘超過原 100ms 就保留中斷原片，不能把錯位錄影標成功。
          // PCM 播完後 context 時鐘仍前進；只界定真正已播出的聲音位置，不改示範或 B 的讀值。
          if (!captureSource) return;
          const state = audio.state;
          /** @type {number | null} */ let referenceTime = null;
          /** @type {number | null} */ let audioTime = null;
          /** @type {number | null} */ let mappedElapsedMs = null;
          /** @type {number | null} */ let pcmElapsedMs = null;
          /** @type {import('./types').CaptureAudioDecisionClock} */
          const decisionClock = { mode: 'state-only', reason: 'context-not-running', contextTime: null, performanceTime: null, readAtMs: null, renderPcmElapsedMs: null, lowerTime: null, upperTime: null, lowerElapsedMs: null, upperElapsedMs: null };
          // 保留原短路及getter順序／次數；非running時沒有讀過的時鐘不可補讀猜值。
          let rejected = state !== 'running';
          if (!rejected) {
            referenceTime = reference.currentTime;
            mappedElapsedMs = (referenceTime * 1000 - value.startMs) / value.rate;
            audioTime = /** @type {AudioContext} */ (audio).currentTime;
            pcmElapsedMs = Math.min((audioTime - captureAudioAt) * 1000, expectedDurationMs);
            decisionClock.mode = 'render-fallback'; decisionClock.reason = 'unsupported'; decisionClock.renderPcmElapsedMs = Number.isFinite(pcmElapsedMs) ? pcmElapsedMs : String(pcmElapsedMs);
            try {
              const getTimestamp = audio.getOutputTimestamp;
              if (typeof getTimestamp === 'function') {
                const timestamp = getTimestamp.call(audio);
                const contextTime = timestamp.contextTime, performanceTime = timestamp.performanceTime, readAtMs = performance.now();
                decisionClock.contextTime = typeof contextTime === 'number' ? (Number.isFinite(contextTime) ? contextTime : String(contextTime)) : null;
                decisionClock.performanceTime = typeof performanceTime === 'number' ? (Number.isFinite(performanceTime) ? performanceTime : String(performanceTime)) : null;
                decisionClock.readAtMs = Number.isFinite(readAtMs) ? readAtMs : String(readAtMs);
                decisionClock.reason = 'invalid-pair';
                if (Number.isFinite(contextTime) && Number.isFinite(performanceTime) && Number.isFinite(readAtMs) && Number.isFinite(audioTime)
                  && contextTime >= 0 && performanceTime >= 0 && (contextTime !== 0 || performanceTime !== 0) && performanceTime <= readAtMs && contextTime <= audioTime) {
                  // 同值配對可能是合法更新間隔；嚴格回退不可拿render冒充輸出，不另猜裝置freshness常數。
                  if (previousCaptureOutputTimestamp && (contextTime < previousCaptureOutputTimestamp.contextTime || performanceTime < previousCaptureOutputTimestamp.performanceTime)) decisionClock.reason = 'regressed-pair';
                  else {
                    const lowerTime = contextTime, upperTime = Math.min(audioTime, contextTime + (readAtMs - performanceTime) / 1000);
                    if (Number.isFinite(upperTime) && upperTime >= lowerTime) {
                      // 這是原生配對的模型區間，不是硬體保證；兩端都守原100ms，舊pair不能只靠外推假裝聲音前進。
                      const lowerElapsedMs = Math.max(0, Math.min((lowerTime - captureAudioAt) * 1000, expectedDurationMs));
                      const upperElapsedMs = Math.max(0, Math.min((upperTime - captureAudioAt) * 1000, expectedDurationMs));
                      decisionClock.lowerTime = lowerTime; decisionClock.upperTime = upperTime;
                      decisionClock.lowerElapsedMs = lowerElapsedMs; decisionClock.upperElapsedMs = upperElapsedMs;
                      pcmElapsedMs = lowerElapsedMs;
                      decisionClock.mode = 'presentation-interval'; decisionClock.reason = 'native-pair';
                      previousCaptureOutputTimestamp = { contextTime, performanceTime };
                    }
                  }
                }
              }
            } catch { decisionClock.reason = 'timestamp-error'; }
            // 有效後失去配對只能拒絕；從未可用才保留原render相容路徑，不能聲稱那條路已驗硬體輸出。
            if (decisionClock.mode !== 'presentation-interval' && previousCaptureOutputTimestamp) decisionClock.mode = 'presentation-unconfirmed';
            rejected = decisionClock.mode === 'presentation-unconfirmed' || (decisionClock.mode === 'presentation-interval'
              ? Math.abs(mappedElapsedMs - /** @type {number} */ (decisionClock.lowerElapsedMs)) > 100 || Math.abs(mappedElapsedMs - /** @type {number} */ (decisionClock.upperElapsedMs)) > 100
              : Math.abs(mappedElapsedMs - pcmElapsedMs) > 100);
            if (decisionClock.mode === 'presentation-unconfirmed') pcmElapsedMs = null;
          }
          if (rejected) {
            captureIntegrityError = new Error('示範聲音中斷或不同步，請重新錄影。');
            try {
              /** @param {number} number */
              const scalar = number => Number.isFinite(number) ? number : String(number);
              // 只在原拒絕已確定後留首次固定大小收據；成功不讀診斷時鐘，非finite也不被JSON偷轉null。
              info.audioGuardFailure ??= {
                reason: state !== 'running' ? 'context-not-running' : decisionClock.mode === 'presentation-unconfirmed' ? 'output-clock-unconfirmed' : 'clock-drift', state,
                referenceTime: referenceTime === null ? null : scalar(referenceTime), audioTime: audioTime === null ? null : scalar(audioTime),
                mappedElapsedMs: mappedElapsedMs === null ? null : scalar(mappedElapsedMs), pcmElapsedMs: pcmElapsedMs === null ? null : scalar(pcmElapsedMs),
                captureAudioAt: scalar(captureAudioAt), startMs: value.startMs, rate: value.rate, expectedDurationMs,
                postDecisionAtMs: scalar(performance.now()), decisionClock,
                // 輸出鐘只在首個原拒絕後讀一次；raw零值／舊值不校正，且非原子快照不能充當補償。
                outputObservation: (() => {
                  /** @type {import('./types').CaptureAudioOutputObservation} */
                  const observed = { readBeforeMs: null, readAfterMs: null, timestampStatus: 'unsupported', contextTime: null, performanceTime: null, baseLatency: null, outputLatency: null, sampleRate: null, errors: [] };
                  /** @param {string} field @param {unknown} error */
                  const failed = (field, error) => observed.errors.push(`${field}:${error instanceof Error ? error.name : 'Error'}`);
                  /** @param {string} field @param {() => number | undefined} getter */
                  const read = (field, getter) => {
                    try { const result = getter(); if (typeof result === 'number') return scalar(result); observed.errors.push(`${field}:unsupported`); return null; }
                    catch (error) { failed(field, error); return null; }
                  };
                  observed.readBeforeMs = read('readBeforeMs', () => performance.now());
                  try {
                    const getTimestamp = audio.getOutputTimestamp;
                    if (typeof getTimestamp === 'function') {
                      // 保留原生receiver；方法與回傳欄位各只讀一次，不在成功路徑或正式迴圈旁聽。
                      const timestamp = getTimestamp.call(audio);
                      observed.timestampStatus = 'returned';
                      observed.contextTime = read('contextTime', () => timestamp.contextTime);
                      observed.performanceTime = read('performanceTime', () => timestamp.performanceTime);
                    }
                  } catch (error) { observed.timestampStatus = 'error'; failed('getOutputTimestamp', error); }
                  observed.baseLatency = read('baseLatency', () => audio.baseLatency);
                  observed.outputLatency = read('outputLatency', () => audio.outputLatency);
                  observed.sampleRate = read('sampleRate', () => audio.sampleRate);
                  observed.readAfterMs = read('readAfterMs', () => performance.now());
                  return observed;
                })(),
              };
            } catch { /* 診斷失敗不能遮掉原聲音完整性錯誤；沒有packet就保持未觀測。 */ }
            throw captureIntegrityError;
          }
        };
        while (reference.currentTime * 1000 < value.endMs && !reference.ended) {
          if (performance.now() - began > 62_000) throw new Error('播放／錄影逾時。');
          if (reference.paused) throw new Error('示範播放中斷。');
          checkCaptureAudio();
          await wait(30, signal);
          renderBeatPosition();
        }
        // 原生播放可在主執行緒忙碌時跨過 B；收尾再查一次，避免最後一段聲音中斷被迴圈條件略過。
        checkCaptureAudio();
      } finally {
        reference.pause();
        // 先停聲再等編碼／保存尾段；取消或失敗也不能留下播放中的本輪音訊。
        if (captureSource) { try { captureSource.stop(); } catch { /* 尚未排程也必須斷線。 */ } captureSource.disconnect(); captureSource.buffer = null; }
        captureGain?.disconnect(); captureBuffer = null;
        if (recording) {
          // 跨過 B 不代表聲音完整；診斷也須保留本輪已確定的完整性錯誤。
          info.interrupted = signal.aborted || !!captureIntegrityError || reference.currentTime * 1000 < value.endMs - 100;
          try {
            // 必須先標記，再 stop／關相機；否則正常完成的 done 也會被誤當提早停止。
            stopRequested = true;
            const stopped = recording.stop(); releaseCamera();
            const blob = await stopped; partialBlob = blob;
            info.mime = blob.type;
            const durationMs = await loadCandidate(blob, self, 'self', undefined, candidate => {
              info.durationMs = candidate.duration;
              if (captureIntegrityError) throw captureIntegrityError;
              // 沿原 media-feasibility 的 expected−500ms 下限；驗證前不能撤銷舊播放器／下載或清 chunks。
              if (!info.interrupted && candidate.duration <= expectedDurationMs - 500) {
                info.interrupted = true;
                captureIntegrityError = new Error('錄影未完成：原片長度不足。未完成原片可另存；舊自拍與 VS 保留。');
                throw captureIntegrityError;
              }
              // EOF 的聲音時鐘有終點，須另守住原生未四捨五入片長，不能把晚停的長片當成功。
              if (!info.interrupted && captureSource && reference.ended && Math.abs(self.duration * 1000 - expectedDurationMs) > 100) {
                info.interrupted = true;
                captureIntegrityError = new Error('錄影未完成：原片長度不符。未完成原片可另存；舊自拍與 VS 保留。');
                throw captureIntegrityError;
              }
              return Promise.resolve();
            });
            download('take-download', blob, 'dance-self');
            // 新原片解碼成功才切換關聯；倒數取消或壞檔不能把舊畫面綁到新 take。
            takeBlob = blob; selfDurationMs = durationMs; activeTakeId = take.id; pendingTakeId = null; $('confirm-take').hidden = true; $('offset').value = '0'; resetComparisonScrub();
            await chunkQueue;
            info.interrupted ||= signal.aborted || !!chunkError;
            const captureTiming = info.recorderRequestedMs === undefined ? undefined : { recorderRequestedMs: info.recorderRequestedMs, ...Object.fromEntries(['recorderStartedMs', 'referencePlayResolvedMs', 'referenceAtPlayMs'].filter(key => info[key] !== undefined).map(key => [key, info[key]])) };
            try { await finalizeTake(take, blob, durationMs, info.interrupted, captureTiming); }
            catch (error) { persistenceError = error instanceof Error ? error : new Error('儲存發生錯誤。'); }

          } finally {
            releaseCamera();
            // 編碼或讀回失敗也要持鎖等尾塊落盤，否則另一分頁會恢復尚未收齊的片段。
            await chunkQueue;
          }
        } else releaseCamera();
      }
      if (persistenceError) throw persistenceError;
      if (chunkError) throw new Error('錄影片段落盤曾失敗；已保留可下載原片，請先下載。');
      status('自拍已錄好。先下載原片，再校正與合成。'); updateIntersection();
    });
  } catch (error) {
    // 失敗原片另給下載，不能為了保全新片覆蓋舊自拍連結；chunks 留待明確恢復。
    if (partialBlob && takeBlob !== partialBlob) { download('partial-download', partialBlob, 'dance-self-incomplete'); partialAssetId = take?.cameraAssetId; }
    if (take) await markStoppedTake(take, recording ? 'interrupted' : 'failed').catch(() => { diagnostics.lastError = '錄影狀態無法更新；原片與 chunks 保留，請下載原片後重開。'; });
    if (captureIntegrityError) throw captureIntegrityError;
    if (persistenceError) throw new Error(`自拍無法保存在此瀏覽器，請立即下載自拍原片。${persistenceError.message}`);
    throw error;
  } finally {
    internalReferenceMute = false;
    mutedBeforeInternalMute = false;
    reference.muted = muted;
    voiceCue.setMuted(reference.muted || reference.volume === 0);
    releaseCamera();
    await chunkQueue;
  }
}));
function updateIntersection() {
  try {
    const value = recipe(), range = comparison(value);
    following.assertCoverage();
    $('scrub').max = String(range.durationMs / 1000); $('scrub').value = String(Math.min(Number($('scrub').value), range.durationMs / 1000));
    comparisonElapsedMs = Math.min(comparisonElapsedMs, range.durationMs);
    $('intersection').textContent = `共同長度 ${(range.durationMs / 1000).toFixed(2)} 秒；老師 ${((value.startMs + value.rate * range.lowerMs) / 1000).toFixed(3)} 秒／我 ${((range.lowerMs + value.offsetMs) / 1000).toFixed(3)} 秒起跳，示範 ${value.rate}×。${range.durationMs < (value.endMs - value.startMs) / value.rate ? '片尾不足，只輸出兩片都有畫面的區間。' : ''}`;
    $('export').disabled = false;
    // 先重設新來源綁定的疊影與放大鏡設定，再比對 outputRecipe，避免舊局部放大成品在重開或換片時暫時誤標為目前設定。
    syncOverlaySources();
    if (outputBlob) $('output-status').textContent = outputRecipe === recipeSignature(value) ? `這支${$('export-layout').value === 'overlay' ? '疊影' : '左右並排'}影片對應目前的比較設定。` : '這是先前設定的 VS，原檔仍保留；若要目前設定的畫面，請重新匯出。';
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); $('intersection').textContent = error.message; $('export').disabled = true; }
  updateOverlayControls(); updateSourceTimelines();
}
for (const id of /** @type {const} */ (['start', 'end', 'rate', 'offset', 'reference-mirror', 'self-mirror', 'preview-mirror'])) $(id).addEventListener('change', () => {
  if (id !== 'preview-mirror') $('overlay-auto-align-status').textContent = '';
  // 改變老師片起訖或速度後清除舊範圍的波形快取，避免不同片段殘留過期波形。
  if (id === 'start' || id === 'end' || id === 'rate') waveformTimeline.clearWaveform();
  mirrors();
  if (selfDurationMs) updateIntersection();
  else updateContactSheetControls(false);
});
// 空間設定只留本頁並烘焙進新疊影；變更後須提示舊輸出不會跟著改。
$('overlay-opacity').addEventListener('input', () => {
  $('overlay-opacity-value').textContent = `${$('overlay-opacity').value}%`;
  if (!overlay.hidden) drawOverlay(recipe());
  updateIntersection();
});
for (const [input, output] of overlayLayoutFields) $(input).addEventListener('input', () => {
  $(output).textContent = `${$(input).value}%`;
  // 手動微調後清除舊自動對齊摘要，避免畫面顯示與實際滑桿不一致。
  $('overlay-auto-align-status').textContent = '';
  if (!overlay.hidden) drawOverlay(recipe());
  updateIntersection();
});
$('overlay-auto-align').addEventListener('click', () => operation(async signal => {
  const sourceKey = `${urls.get('reference')}\n${urls.get('self')}`;
  if (!urls.get('reference') || !urls.get('self')) return;
  const value = recipe(), range = comparison(value), presentation = overlayPresentation();
  // 先驗證人物跟隨範圍覆蓋並對齊共同時間線，避免拿過期邊界裁切框或未配對影格覆寫手動滑桿。
  following.assertCoverage();
  // 局部放大鏡啟用時 drawOverlay() 改用 loupeCrop，與自動對齊使用的 frameCrop 投影基準不一致；誠實拒絕且不改動放大視角。
  if (!isDefaultLoupe(loupeState)) {
    const message = '目前正在使用局部放大鏡，請先切回「全身 1×」再執行自動等高對齊，已保留原本放大視角與手動設定。';
    $('overlay-auto-align-status').textContent = message; status(message); return;
  }
  // operation() 的 stopPractice() 只會暫停老師；略過 align() 前先停住兩支影片，避免自拍仍往前播放。
  reference.pause(); self.pause();
  // 原生跳轉進行中時 currentTime 可能已回報目標秒數；先等既有 seeked 完成再檢查 50ms 偏差，避免略過等待而混用舊影格。
  await Promise.all([
    reference.seeking ? mediaAction(reference, 'seeked', () => {}, signal) : Promise.resolve(),
    self.seeking ? mediaAction(self, 'seeked', () => {}, signal) : Promise.resolve(),
  ]);
  abortIfNeeded(signal);
  const targetMs = Math.max(0, Math.min(range.durationMs, Number($('scrub').value) * 1000));
  const expected = positions(value, targetMs);
  if (Math.abs(reference.currentTime * 1000 - expected.referenceMs) > 50 || Math.abs(self.currentTime * 1000 - expected.selfMs) > 50) {
    await align(value, targetMs, signal);
    abortIfNeeded(signal);
  }
  if (reference.readyState < 2 || self.readyState < 2) {
    const message = '影片畫面尚未就緒，請先定位到要對齊的畫面再試，已保留原本手動設定。';
    $('overlay-auto-align-status').textContent = message; status(message); return;
  }
  const refTrack = following.track('reference'), selfTrack = following.track('self');
  // 與 comparison-renderer.js 一致：僅在啟用跟隨裁切時讀 currentTime，並使用裁切後比例反解。
  const refArea = frameCrop(reference.videoWidth, reference.videoHeight, refTrack ? reference.currentTime : 0, refTrack);
  const selfArea = frameCrop(self.videoWidth, self.videoHeight, selfTrack ? self.currentTime : 0, selfTrack);
  const autoStatus = $('overlay-auto-align-status');
  autoStatus.textContent = '只在本機偵測兩側人物，計算等高對齊中；可隨時停止。';
  try {
    const detected = await detectOverlayPeople({
      reference: { video: reference, area: refArea },
      self: { video: self, area: selfArea },
    }, signal);
    signal.throwIfAborted();
    if (`${urls.get('reference')}\n${urls.get('self')}` !== sourceKey) return;
    const alignment = alignDetectedOverlay(detected.reference, detected.self, {
      refAspect: refArea.width / refArea.height,
      selfAspect: selfArea.width / selfArea.height,
      canvasAspect: overlay.width / overlay.height,
      referenceMirror: value.referenceMirror,
      selfMirror: value.selfMirror,
      referenceLayer: presentation.reference,
    });
    if (!alignment.confident) {
      // 無法偵測或信度不足時誠實拒絕，絕不覆蓋使用者原本的手動設定與老師可見度。
      const message = formatAutoAlignFailure(alignment.reason, alignment.failedSide);
      autoStatus.textContent = message; status(message); return;
    }
    const slider = overlayAlignmentToSliderValues(alignment);
    const updates = /** @type {const} */ ([
      ['overlay-self-scale', 'overlay-self-scale-value', slider.scale],
      ['overlay-self-x', 'overlay-self-x-value', slider.x],
      ['overlay-self-y', 'overlay-self-y-value', slider.y],
    ]);
    for (const [input, output, next] of updates) {
      $(input).value = String(next);
      $(output).textContent = `${next}%`;
    }
    if (!overlay.hidden) drawOverlay(recipe());
    updateIntersection();
    const notes = [];
    if (alignment.selection?.reference === 'dominant' || alignment.selection?.self === 'dominant') notes.push('已忽略明顯較小的背景旁人');
    if (slider.clamped) notes.push('部分數值已達滑桿上下限');
    const suffix = notes.length ? `（${notes.join('；')}）` : '';
    const message = `已依目前畫面自動等高對齊：自己縮放 ${slider.scale}%、左右 ${slider.x}%、上下 ${slider.y}%${suffix}；老師位置與可見度未更動，可再手動微調或重設。`;
    autoStatus.textContent = message; status(message);
  } catch (caught) {
    const isAbort = !!caught && typeof caught === 'object' && 'name' in caught && caught.name === 'AbortError';
    const detail = caught instanceof Error ? caught.message : String(caught);
    autoStatus.textContent = isAbort ? '已停止自動對齊，已保留原本手動設定。' : `${detail} 已保留原本手動設定。`;
    throw caught;
  }
}));
$('overlay-layout-reset').addEventListener('click', () => { resetOverlayLayout(); updateIntersection(); });
for (const [input, output] of adjustedSideFields) $(input).addEventListener('input', () => {
  $(output).textContent = `${$(input).value}%`;
  // 試看不寫配方，也不改原並排、疊影與匯出，方便同頁比較效果。
  if (!adjustedSide.hidden) drawAdjustedSide(recipe());
});
$('adjusted-side-reset').addEventListener('click', () => resetAdjustedSide());
for (const [preset, id] of loupePresetButtons) $(id).addEventListener('click', () => applyLoupe(presetLoupe(preset)));
$('loupe-zoom').addEventListener('input', () => applyLoupe({ ...loupeState, zoom: Number($('loupe-zoom').value) }));
$('loupe-pan-x').addEventListener('input', () => applyLoupe({ ...loupeState, panX: Number($('loupe-pan-x').value) / 100 }));
$('loupe-pan-y').addEventListener('input', () => applyLoupe({ ...loupeState, panY: Number($('loupe-pan-y').value) / 100 }));
$('loupe-export').addEventListener('change', updateIntersection);
$('loupe-reset').addEventListener('click', () => { resetLoupe(); updateIntersection(); });
syncLoupeControls();
$('export-layout').addEventListener('change', updateIntersection);
for (const id of /** @type {const} */ (['contact-sheet-mode', 'contact-sheet-layout', 'contact-sheet-eight'])) $(id).addEventListener('change', () => {
  if (selfDurationMs) updateIntersection();
  else updateOverlayControls();
});
$('contact-sheet-export').addEventListener('click', () => operation(async signal => {
  if (!referenceDurationMs) throw new Error('請先選好示範影片。');
  const mode = contactSheetModeValue($('contact-sheet-mode').value);
  const layout = contactSheetLayoutValue($('contact-sheet-layout').value);
  const video = state && currentVideo();
  const grid = video?.beatGrid;
  const markers = video ? state.data.markers.filter(m => m.videoId === video.id) : [];
  const eight = grid ? Number($('contact-sheet-eight').value) : undefined;
  /** @type {import('./types').Comparison} */
  let compValue;
  let startMs = 0;
  let endMs = referenceDurationMs;
  if (mode !== 'reference') {
    following.assertCoverage();
    compValue = recipe();
  } else {
    const bounds = referenceSegmentBounds();
    if (!bounds) throw new Error('請先設定有效的開始與結束秒數。');
    startMs = bounds.startMs;
    endMs = bounds.endMs;
    compValue = {
      startMs,
      endMs,
      rate: 1,
      offsetMs: 0,
      selfDurationMs: referenceDurationMs,
      referenceMirror: $('reference-mirror').checked,
      selfMirror: false,
    };
  }
  const plan = planContactSheetFrames({
    mode,
    durationMs: referenceDurationMs,
    startMs,
    endMs,
    grid,
    eight,
    comparisonValue: compValue,
    markers,
  });
  const rawReferenceTrack = following.track('reference');
  const referenceTrackCovered = mode !== 'reference' || !rawReferenceTrack || trackCoversPlan(rawReferenceTrack, plan);
  const referenceTrack = referenceTrackCovered ? rawReferenceTrack : null;
  const presentation = mode === 'overlay' ? overlayPresentation() : undefined;
  const aspectRatio = reference.videoWidth > 0 && reference.videoHeight > 0 ? reference.videoWidth / reference.videoHeight : 16 / 9;
  const expectedSource = urls.get('reference') || '';
  $('contact-sheet-status').textContent = '正在逐格產生 8 拍小抄卡（0/8）…可隨時按「停止／取消」。';
  const result = await captureContactSheet({
    plan,
    layout,
    aspectRatio,
    comparisonValue: compValue,
    presentation,
    videos: { reference, self: mode !== 'reference' ? self : undefined },
    tracks: { reference: referenceTrack, self: mode !== 'reference' ? following.track('self') : null },
    signal,
    onProgress: (done, total) => {
      $('contact-sheet-status').textContent = `正在逐格產生 8 拍小抄卡（${done}/${total}）…可隨時按「停止／取消」。`;
    },
  });
  const previewUrl = await blobToDataUrl(result.blob);
  abortIfNeeded(signal);
  if ((urls.get('reference') || '') !== expectedSource) return;
  const link = $('contact-sheet-download');
  link.href = urlFor('contact-sheet-download', result.blob);
  link.download = result.filename;
  link.hidden = false;
  const previewImage = $('contact-sheet-preview');
  previewImage.src = previewUrl;
  previewImage.hidden = false;
  const blankCount = plan.slots.filter(slot => slot.blank).length;
  const fallbackNote = !referenceTrackCovered ? '；部分拍點超出跟隨範圍，已自動改用完整畫面' : '';
  const detail = `已產生 ${result.width}×${result.height} PNG${blankCount ? `（含 ${blankCount} 格超出區間空白格）` : ''}${fallbackNote}；可直接下載或長按圖片存進相簿。`;
  $('contact-sheet-status').textContent = detail;
  status(`8 拍分解動作小抄卡已產生。${detail}`);
  voiceCue.announceExport('contact-sheet-ready');
}));
$('scrub').addEventListener('input', () => {
  comparisonElapsedMs = Number($('scrub').value) * 1000;
  syncFrameReadout(comparisonElapsedMs);
});
$('scrub').addEventListener('change', () => operation(async signal => {
  const targetMs = Number($('scrub').value) * 1000;
  comparisonElapsedMs = targetMs;
  await align(recipe(), targetMs, signal);
  status('已定位兩側畫面。');
}));
function stepComparisonFrame(direction) {
  if (active || storageUnconfirmed() || $('compare').disabled) return;
  return operation(async signal => {
    const value = recipe(), durationMs = comparison(value).durationMs;
    const currentMs = activeComparisonElapsedMs(durationMs);
    const nextMs = stepFrameMs(currentMs, direction, durationMs, DEFAULT_FRAME_RATE);
    if (nextMs === currentMs) {
      status(`已位於合法${direction < 0 ? '起點' : '終點'}（${formatTimecode(currentMs)}）。`);
      return;
    }
    comparisonElapsedMs = nextMs;
    $('scrub').value = String(nextMs / 1000);
    await align(value, nextMs, signal);
    status(`已定位至 ${formatTimecode(nextMs)}（第 ${frameIndexFromSeconds(nextMs / 1000)} 格／${DEFAULT_FRAME_RATE}fps）。`);
  });
}
/** @param {'side-by-side' | 'overlay'} mode @param {AbortSignal} [signal] */
async function performSnapshotExport(mode, signal) {
  const value = recipe(), range = comparison(value);
  following.assertCoverage();
  const first = positions(value, 0);
  // 播放中同時取樣老師與自拍當下實際秒數，避免追幀漂移時把理論映射時間錯標到自拍上；閒置時先等既有跳轉完成再對齊。
  const capturedReferenceTime = comparisonPlayback ? reference.currentTime : 0;
  const capturedSelfTime = comparisonPlayback ? self.currentTime : 0;
  const elapsedMs = comparisonPlayback
    ? Math.max(0, Math.min(range.durationMs, (capturedReferenceTime * 1000 - first.referenceMs) / value.rate))
    : activeComparisonElapsedMs(range.durationMs);
  if (!comparisonPlayback && signal) {
    // 原生跳轉進行中時 currentTime 可能已回報目標值，align() 內的 seek() 會提早返回；先等兩側既有 seeked 完成再對齊。
    await Promise.all([
      reference.seeking ? mediaAction(reference, 'seeked', () => {}, signal) : Promise.resolve(),
      self.seeking ? mediaAction(self, 'seeked', () => {}, signal) : Promise.resolve(),
    ]);
    abortIfNeeded(signal);
    await align(value, elapsedMs, signal);
    abortIfNeeded(signal);
  }
  const { referenceMs, selfMs } = comparisonPlayback
    ? { referenceMs: Math.round(capturedReferenceTime * 1000), selfMs: Math.round(capturedSelfTime * 1000) }
    : positions(value, elapsedMs);
  const presentation = mode === 'overlay' ? overlayPresentation() : undefined;
  const adjustedSideValues = mode === 'side-by-side'
    ? adjustedSideFields.map(([input]) => Number($(input).value) / 100)
    : undefined;
  const result = await exportSnapshotPng({
    sources: comparisonSources(),
    value,
    mode,
    presentation,
    adjustedSideValues,
    // 定格圖須與預覽畫面所見即所得，同步帶入目前啟用的局部放大鏡視角。
    loupe: currentLoupe(),
    elapsedMs,
    referenceMs,
    selfMs,
  });
  const modeName = mode === 'overlay' ? '疊影' : hasAdjustedSideOffset(adjustedSideValues) ? '可調並排' : '並排';
  status(`已下載${modeName}定格對照圖（${formatTimecode(elapsedMs)} · ${Math.round(result.elapsedMs)} ms）；原片、影片輸出與筆記皆未變動。`);
}
/** @param {'side-by-side' | 'overlay'} mode */
async function captureSnapshot(mode) {
  if (snapshotBusy || storageUnconfirmed() || $('export').disabled || (active && !comparisonPlayback)) return;
  if (!comparisonPlayback) {
    snapshotBusy = true;
    updateOverlayControls();
    try {
      await operation(async signal => { await performSnapshotExport(mode, signal); });
    } finally {
      snapshotBusy = false;
      updateOverlayControls();
    }
    return;
  }
  snapshotBusy = true;
  updateOverlayControls();
  try {
    await performSnapshotExport(mode);
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    status(`定格圖匯出失敗：${error.message}`);
  } finally {
    snapshotBusy = false;
    updateOverlayControls();
  }
}
$('frame-prev').addEventListener('click', () => { stepComparisonFrame(-1); });
$('frame-next').addEventListener('click', () => { stepComparisonFrame(1); });
$('snapshot-export').addEventListener('click', () => { captureSnapshot($('export-layout').value === 'overlay' ? 'overlay' : 'side-by-side'); });
$('side-snapshot').addEventListener('click', () => { captureSnapshot('side-by-side'); });
$('overlay-snapshot').addEventListener('click', () => { captureSnapshot('overlay'); });
window.addEventListener('keydown', event => {
  const target = event.target instanceof HTMLElement ? event.target : null;
  const targetType = target instanceof HTMLInputElement ? target.type : undefined;
  const mediaBusy = !!active || storageUnconfirmed() || !!camera || looping || practiceStarting || !!practiceSeek || !reference.paused || !self.paused || !output.paused || following.playing() || $('compare').getAttribute('aria-busy') === 'true';
  const comparisonReady = !$('compare').disabled && !$('export').disabled && currentComparisonDurationMs() > 0 && !mediaBusy;
  const action = resolveFrameShortcut(event, {
    dialogOpen: !!document.querySelector('dialog[open]'),
    comparisonEnabled: comparisonReady,
    referenceEnabled: !$('reference-seek').disabled && !mediaBusy,
    selfEnabled: !$('self-seek').disabled && !mediaBusy,
    targetTag: target?.tagName,
    targetType,
    targetEditable: target?.isContentEditable,
    targetId: target?.id,
  });
  if (!action) return;
  event.preventDefault();
  if (action.scope === 'comparison') {
    stepComparisonFrame(action.direction);
    return;
  }
  const entry = sourceTimelines.find(item => item.video === (action.scope === 'reference' ? reference : self));
  if (!entry) return;
  const nextTime = stepFrameTime(entry.video.currentTime, action.direction, entry.duration() / 1000, DEFAULT_FRAME_RATE);
  locateSource(entry, nextTime);
  status(`${action.scope === 'reference' ? '老師' : '我的'}影片已微調至 ${nextTime.toFixed(3)} 秒（${action.direction > 0 ? '+1' : '−1'} 格／${DEFAULT_FRAME_RATE}fps）。`);
});
// 兩區各有清楚入口，但共用操作鎖與時間映射，不能同時啟動兩套音訊或播放迴圈。
for (const [id, label] of /** @type {const} */ ([['play', '左右比較'], ['overlay-play', '疊影比較']])) $(id).addEventListener('click', () => {
  if (active && comparisonPlayback === id) { stop(); return; }
  return operation(async signal => {
    following.assertCoverage();
    const value = recipe(), durationMs = comparison(value).durationMs;
    // 沿用共同時間線續播；片尾才回頭，暫停不重設起點或另建播放器。
    const startMs = activeComparisonElapsedMs(durationMs);
    await saveCurrentRecipe(value, signal); await prepareAudio(); await align(value, startMs >= durationMs - 20 ? 0 : startMs, signal);
    comparisonPlayback = id; $('pause-comparison').hidden = false; updateOverlayControls();
    status(`共同預覽中：${label}；再按同一按鈕可暫停，之後從原位置繼續。`);
    diagnostics.preview = await timeline(value, signal, false);
    // 最後一幀可能略早於片尾；完成後明確標到終點，下次按播放才會從頭開始。
    comparisonElapsedMs = durationMs;
    $('scrub').value = String(durationMs / 1000); syncFrameReadout(durationMs); status('預覽結束，可調整對齊或輸出。');
  });
});
$('export').addEventListener('click', () => operation(async signal => {
  following.assertCoverage();
  const value = recipe(), presentation = currentPresentation(), exportLoupe = currentExportLoupe();
  // 操作鎖固定本輪可見度、位置與放大鏡；未勾選匯出放大時 exportLoupe 為 null，不會誤用預覽視角。
  const render = () => presentation ? drawOverlay(value, canvas, context, presentation, exportLoupe) : draw(value, false, exportLoupe);
  let stream, recording, blob, buffer, bufferSource, destination, audioStartedAt;
  const muted = reference.muted;
  /** @type {'ready' | 'failed' | null} */
  let exportCueOutcome = null;
  let exportAbortError = false;
  ignoreExportPauseCue = false;
  await saveCurrentRecipe(value, signal);
  try {
    exportingVs = true;
    updateAudioMonitorUI();
    if (localAudio) {
      audioMonitor.apply({ exporting: true, practicing: false });
      status('正在逐格合成，請保持此頁在前景；取消後原片與前次 VS 保留。');
      // 原配方先保存，再把本輪 Blob／空間與跟隨快照交給自己的 Worker；失敗不默退已知失步聲路。
      let result;
      try {
        result = await exportExplicitPts({ reference: currentReferenceFile, self: takeBlob, recipe: value, presentation, loupe: exportLoupe,
        targetMode: chooseExportTargetMode(comparison(value).durationMs),
        tracks: { reference: following.track('reference'), self: following.track('self') }, signal,
        progress: ({ stage, fraction }) => {
          // 音畫並行，audio 只是局部百分比；沿逐格進度且等兩軌提交完 finalizing 才滿格，避免倒退或提早100%。
          if (stage === 'finalizing') $('progress').value = fraction;
          else if (stage === 'input' || stage === 'encoding') $('progress').value = Math.min(fraction, 0.99);
        } });
      } catch (error) {
        // Worker 的首錯與清理收據留在診斷，不讓 operation 的通用錯誤文案蓋掉根因。
        if (error instanceof Error && 'metadata' in error) diagnostics.exportFailure = error.metadata;
        throw error;
      }
      blob = result.blob;
      diagnostics.export = { ...result.diagnostics, backend: 'explicit-pts', mime: blob.type, bytes: blob.size,
        requestedWidth: 1280, requestedHeight: 720, recipe: value, ...(presentation ? { presentation } : {}), ...(exportLoupe ? { loupe: exportLoupe } : {}) };
    } else {
      await prepareAudio();
      if (localAudio) {
        status('正在準備 Safari 相容音訊，可隨時取消；原片保留。');
        const first = positions(value, 0);
        buffer = await decodeLocalAudio(currentReferenceFile, audio, first.referenceMs / 1000, comparison(value).durationMs * value.rate / 1000, signal);
        mutedBeforeInternalMute = muted;
        internalReferenceMute = true;
        reference.muted = true;
      }
      await align(value, 0, signal); abortIfNeeded(signal);
      audioMonitor.apply({ exporting: true, practicing: false });
      /** @type {CanvasCaptureMediaStreamTrack | undefined} */
      let canvasTrack;
      status('正在準備比較畫面，請保持此頁在前景。');
      // 兩側真正呈現後才建立輸出流，不裁首尾或硬填音訊延遲來掩蓋啟播差。
      const measured = await timeline(value, signal, true, () => canvasTrack?.requestFrame?.(), async () => {
        render();
        // ponytail: 前景即時合成免轉碼套件；通過 M0 實測後才評估更快的編碼路徑。
        // 明確在畫面畫好後請求擷取，避免慢速素材與自動擷取計時器互相錯開而留住舊畫面。
        stream = canvas.captureStream(0);
        canvasTrack = /** @type {CanvasCaptureMediaStreamTrack} */ (stream.getVideoTracks()[0]);
        if (typeof canvasTrack.requestFrame !== 'function') {
          stream.getTracks().forEach(track => { track.stop(); });
          stream = canvas.captureStream(30); canvasTrack = /** @type {CanvasCaptureMediaStreamTrack} */ (stream.getVideoTracks()[0]);
        }
        if (localAudio) {
          // 每輪自己的目的端與一次性來源都由 finally 釋放；無音軌就保持真正無聲，不猜測壞解碼為靜音。
          if (buffer) {
            destination = audio.createMediaStreamDestination(); bufferSource = audio.createBufferSource();
            bufferSource.buffer = buffer; bufferSource.playbackRate.value = value.rate; bufferSource.connect(destination);
            destination.stream.getAudioTracks().forEach(track => { stream.addTrack(track.clone()); });
          }
          // start 事件可依賴後續影格，不能等它才啟播；start() 已成功回傳才啟動音畫，仍用原偏移護欄拒絕失步。
          recording = record(stream, undefined, undefined, { webmOnly: true });
          // 10ms 只給原生音訊排程留前置；不是量測後硬填的裝置補償，來源零點與片長都不改。
          audioStartedAt = audio.currentTime + 0.01;
          bufferSource?.start(audioStartedAt);
        } else {
          audioDestination.stream.getAudioTracks().forEach(track => { stream.addTrack(track.clone()); });
          recording = record(stream);
        }
        recording.done.catch(error => { if (active?.signal === signal && !signal.aborted) active.abort(error); });
        status('合成中，請保持此頁在前景。取消後仍可重試。');
      }, () => !bufferSource ? NaN : audio.state === 'running' ? Math.max(0, (audio.currentTime - audioStartedAt) * 1000) : Infinity, render);
      blob = await recording.stop();
      diagnostics.export = { ...measured, mime: blob.type, bytes: blob.size, requestedWidth: 1280, requestedHeight: 720, recipe: value, ...(presentation ? { presentation } : {}), ...(exportLoupe ? { loupe: exportLoupe } : {}) };
    }
    const exportInfo = diagnostics.export;
    if (!exportInfo) throw new Error('新合成檔診斷缺失，原片與前次 VS 保留。');
    const temporary = URL.createObjectURL(blob), validationVideo = document.createElement('video');
    validationVideo.muted = true; validationVideo.playsInline = true;
    // 用獨立元素驗證新檔，取消或壞檔不能破壞上一個成功輸出的播放器。
    try {
      exportInfo.decodedDurationMs = await load(validationVideo, temporary, signal);
      // 可播放不代表錄完整；沿原 100ms 覆蓋容差，確認共同片長後才能替換舊 VS 並保存新檔。
      const rawDurationMs = validationVideo.duration * 1000;
      if (!Number.isFinite(rawDurationMs) || Math.abs(rawDurationMs - comparison(value).durationMs) > 100) throw new Error('匯出片長與共同區間不符，未完成合成；原片與前次 VS 保留。');
    }
    finally { validationVideo.removeAttribute('src'); validationVideo.load(); URL.revokeObjectURL(temporary); }
    abortIfNeeded(signal);
    outputBlob = blob; outputAssetId = null; outputRecipe = recipeSignature(value, exportLoupe); exportCueOutcome = 'ready'; download('output-download', blob, presentation ? 'dance-overlay' : 'dance-vs');
    $('output-download').textContent = presentation ? '下載疊影影片' : '下載 VS 影片';
    $('output-status').textContent = `這支${$('export-layout').value === 'overlay' ? '疊影' : '左右並排'}影片對應目前的比較設定。`;
    output.pause(); output.src = urls.get('output-download'); output.hidden = false;
    syncShareControl();
    try {
      if (demoActive) {
        status('範例 VS 影片已合成，可用下方連結播放與下載（範例模式不寫入本機資料庫，以免覆蓋既有資料）。');
      } else {
        await persistExport(blob, exportInfo.decodedDurationMs, presentation);
        status('VS 影片已成檔並保存在此瀏覽器。請下載，離開本站後重新播放驗證。');
      }
    } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught));
      if (storageUnconfirmed()) $('output-status').textContent = 'VS 已成檔可下載；這次保存狀態未確認。';
      status(storageUnconfirmed() ? `VS 已成檔可下載。${storageUnconfirmedMessage}` : `VS 已成檔但無法保存到此瀏覽器：${error.message} 請立即下載；原片仍保留。`);
    }
  } catch (caught) {
    exportAbortError = caught instanceof Error && caught.name === 'AbortError';
    exportCueOutcome = exportAbortError ? null : 'failed';
    throw caught;
  } finally {
    exportingVs = false;
    // recording.done 失敗也會呼叫 active.abort(error)，只有真正 AbortError 才壓掉失敗播報。
    const shouldCancelExportCue = exportAbortError || (signal.aborted && exportCueOutcome !== 'failed');
    // 只有本次將播報匯出結果且影片仍在播放（pause() 會非同步排程原生 pause 事件）時才標記略過，避免旗標殘留。
    ignoreExportPauseCue = !shouldCancelExportCue && !!exportCueOutcome && !reference.paused;
    reference.pause(); self.pause();
    internalReferenceMute = false;
    mutedBeforeInternalMute = false;
    reference.muted = muted;
    voiceCue.setMuted(reference.muted || reference.volume === 0);
    if (shouldCancelExportCue) voiceCue.cancel();
    else if (exportCueOutcome) voiceCue.announceExport(exportCueOutcome);
    // 取消、背景或原生錯誤立即停聲並放開 PCM，不能等編碼收尾才釋放來源。
    if (bufferSource) { try { bufferSource.stop(); } catch { /* 尚未排程也需斷線。 */ } bufferSource.disconnect(); bufferSource.buffer = null; }
    buffer = null;
    destination?.stream.getTracks().forEach(track => { track.stop(); }); destination?.disconnect();
    if (recording) await recording.stop().catch(() => {});
    stream?.getTracks().forEach(track => { track.stop(); });
    // 共用擷取畫布在成檔後還原左右預覽；否則疊影會留在標示左右的框內。
    draw(value);
  }
}));
$('share').addEventListener('click', async () => {
  if (!outputBlob) return;
  const file = new File([outputBlob], $('output-download').download, { type: outputBlob.type });
  if (!navigator.canShare?.({ files: [file] })) { status('此瀏覽器無法分享影片檔，請改用下載。'); return; }
  try { await navigator.share({ files: [file] }); status('已交給系統分享；請到目的端核對保存結果。'); }
  catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); status(error.name === 'AbortError' ? '已取消分享，影片仍保留。' : '分享失敗，影片仍可下載或重試。'); }
});
$('pause-comparison').addEventListener('click', () => { stop(); status('兩片已一起暫停；可拖動共同時間線再預覽。'); });
$('stop').addEventListener('click', () => {
  const working = !!active; stop();
  // 非同步保全的結果由 operation 回報；一般暫停不冒稱仍在保存錄影。
  if (!comparisonOnly) status('已要求停止，正在保留已錄到的資料。');
  else if (!working) status('已暫停。');
});
for (const video of [reference, self]) for (const type of ['play', 'pause', 'ended']) video.addEventListener(type, updateStopControl);
document.addEventListener('visibilitychange', () => { if (document.hidden) { stop(); voiceCue.cancel(); } });
window.addEventListener('orientationchange', () => { stop(); voiceCue.cancel(); });
document.addEventListener('freeze', () => { stop(); voiceCue.cancel(); audio?.suspend().catch(() => {}); stopRampCueAudio({ close: false }); });
window.addEventListener('pagehide', e => {
  gestureRemote.disable('離頁已停止手勢遙控並釋放相機。');
  stop();
  stopBeatGuide({ close: !e.persisted });
  stopRampCueAudio({ close: !e.persisted });
  // BFCache 返回後仍沿用同一個控制器、video／音訊來源與事件監聽，不能關掉 context 後再建立第二個來源節點；只有真正離頁才 dispose 並撤銷 URL。
  if (e.persisted) { voiceCue.cancel(); audio?.suspend().catch(() => {}); return; }
  voiceCue.dispose();
  if (typeof waveformTimeline !== 'undefined') waveformTimeline.dispose();
  audio?.close().catch(() => {});
  revokeQrCardSvgUrl();
  urls.forEach(url => { URL.revokeObjectURL(url); }); urls.clear(); sessionMedia.clear();
});
// BFCache 仍是原模組與原連線；返回上一頁不能解除未確認旗標，必須真正重新導航讀回。
window.addEventListener('pageshow', e => { if (e.persisted) { status(comparisonOnly ? '已返回頁面。請確認兩側影片與起點，再繼續比較。' : '已返回頁面。錄影保持停止，請確認片段後重新開啟相機。'); updateControls(); } });
// 更新與離頁共用草稿判斷，不能讓「立即更新」繞過原本的保存保護。
function isVideoMetadataDirty() {
  const video = state?.data.videos.find(value => value.id === currentVideoId);
  // 與 save-title 一致先做 trim（含已匯入備份的前後空白），避免誤判為未保存草稿。
  return Boolean(video && /** @type {const} */ ([['title', 'video-title'], ['teacher', 'video-teacher'], ['danceStyle', 'video-style'], ['recordedDate', 'video-date'], ['role', 'video-role'], ['angleLabel', 'video-angle']]).some(([field, id]) => $(id).value.trim() !== (video[field] || '').trim()));
}
function hasUnsavedWork() {
  // 保持函式自足，相容 practiceDashboard.test.ts 單獨擷取 hasUnsavedWork 進 VM 執行的回歸測試。
  const video = state?.data.videos.find(value => value.id === currentVideoId);
  const metadataDirty = video && /** @type {const} */ ([['title', 'video-title'], ['teacher', 'video-teacher'], ['danceStyle', 'video-style'], ['recordedDate', 'video-date'], ['role', 'video-role'], ['angleLabel', 'video-angle']]).some(([field, id]) => $(id).value.trim() !== (video[field] || '').trim());
  // 儀表板未儲存草稿與寫入中交易都要納入離頁與更新保護；保留 typeof 防護以相容抽函式進 VM 執行的單元測試。
  let dashboardDirty = false;
  if (typeof dashboard !== 'undefined') dashboardDirty = dashboard.isDirty() || dashboard.isBusy();
  return preparation.dirty() || storageUnconfirmed() || active || cloud.busy() || beatDirty || moveDirty || metadataDirty || dashboardDirty || !$('marker-form').hidden || $('import-dialog').open || $('media-dialog').open || $('delete-dialog').open || $('share-dialog').open || $('qr-card-dialog').open;
}
// 僅供同一支已載入示範片原地重播使用，保留未存回饋草稿；hasUnsavedWork() 維持獨立完整定義以相容 VM 切片測試。
function hasNonFeedbackUnsavedWork() {
  const video = state?.data.videos.find(value => value.id === currentVideoId);
  const metadataDirty = video && /** @type {const} */ ([['title', 'video-title'], ['teacher', 'video-teacher'], ['danceStyle', 'video-style'], ['recordedDate', 'video-date'], ['role', 'video-role'], ['angleLabel', 'video-angle']]).some(([field, id]) => $(id).value.trim() !== (video[field] || '').trim());
  let dashboardDirty = false;
  if (typeof dashboard !== 'undefined') dashboardDirty = dashboard.isDirty() || dashboard.isBusy();
  return preparation.formDirty() || storageUnconfirmed() || active || cloud.busy() || beatDirty || moveDirty || metadataDirty || dashboardDirty || !$('marker-form').hidden || $('import-dialog').open || $('media-dialog').open || $('delete-dialog').open || $('share-dialog').open || $('qr-card-dialog').open;
}
window.addEventListener('beforeunload', e => { if (hasUnsavedWork()) { e.preventDefault(); e.returnValue = ''; } });


function currentVideo() { return state.data.videos.find(v => v.id === currentVideoId); }
function requireCurrentVideo() { const video = currentVideo(); if (!video) throw new Error('影片筆記已失聯，請重新開啟。'); return video; }
function beatLabel(grid, sourceMs) {
  const position = beatPosition(grid, sourceMs);
  return position ? `第 ${position.eight} 組八拍 · 第 ${position.beat} 拍` : grid ? '第一拍之前' : '';
}
function renderBeatPosition() {
  const grid = state && currentVideo()?.beatGrid;
  // 秒數顯示已取整到毫秒，拍號也用同一快照，避免邊界時畫面時間與拍號互相矛盾。
  const sourceMs = Math.round(reference.currentTime * 1000);
  $('beat-position').textContent = grid && referenceDurationMs ? `原片 ${(sourceMs / 1000).toFixed(3)} 秒 · ${beatLabel(grid, sourceMs)}` : '尚未設定拍點或影片未連結；仍可使用秒數與秒倒數。';
}
function resetBeatEditor() {
  const video = state && currentVideo(), grid = video?.beatGrid;
  beatEditorVideoId = currentVideoId; beatDirty = false;
  $('beat-bpm').value = grid ? String(grid.bpm) : ''; $('beat-first').value = grid ? String(grid.firstBeatMs / 1000) : '';
  $('beat-count-in').value = String(grid?.countInBeats || 0);
  $('beat-status').textContent = grid ? `已保存：原速 ${grid.bpm} BPM，第一拍 ${grid.firstBeatMs / 1000} 秒；${grid.countInBeats ? `${grid.countInBeats} 拍提示音倒數` : '使用秒倒數'}。` : '未設定拍點；使用秒數與秒倒數。';
  renderBeatPosition();
  renderRampPlan();
  renderRecallMask();
  if ($('beat-guide').checked) {
    if (!grid || !referenceDurationMs) stopBeatGuide({ close: true });
    else if (!active && !reference.paused) resetBeatGuideSchedule();
    else refreshBeatGuideStatus();
  }
  updateOverlayControls();
}
for (const id of /** @type {const} */ (['beat-bpm', 'beat-first', 'beat-count-in'])) $(id).addEventListener('input', () => {
  beatDirty = true; $('beat-status').textContent = '拍點輸入尚未保存，現有拍點與倒數設定仍保留。';
});
$('beat-set-first').addEventListener('click', () => {
  if (active || !referenceDurationMs) return;
  $('beat-first').value = reference.currentTime.toFixed(3); beatDirty = true; $('beat-status').textContent = '第一拍位置尚未保存。';
});
$('beat-cancel').addEventListener('click', () => { if (!active) resetBeatEditor(); });
for (const id of /** @type {const} */ (['beat-save', 'beat-clear'])) $(id).addEventListener('click', () => operation(async signal => {
  const video = requireCurrentVideo();
  if (beatEditorVideoId !== video.id) throw new Error('拍點草稿不屬於目前影片，請取消編輯後重試。');
  let grid;
  if (id === 'beat-save') {
    if (!$('beat-bpm').value.trim() || !$('beat-first').value.trim()) throw new Error('請填寫 BPM 與第一拍原片秒數；不設定時可取消或移除拍點。');
    const firstMs = Number($('beat-first').value) * 1000;
    if (!Number.isFinite(firstMs) || firstMs < 0 || firstMs >= video.durationMs) throw new Error('第一拍須在原片內，不能是負數或超出片長。');
    grid = validateBeatGrid({ bpm: Number($('beat-bpm').value), firstBeatMs: Math.round(firstMs), countInBeats: Number($('beat-count-in').value) }, video.durationMs);
  }
  // 只提交 metadata；quota、取消或另一分頁衝突時，舊設定與表單草稿都還在。
  await saveData(data => { const row = data.videos.find(v => v.id === video.id); if (grid) row.beatGrid = grid; else delete row.beatGrid; row.revision++; }, undefined, signal);
  if (!grid) {
    resetBeatEditor();
    status('已移除拍點，仍可使用秒數與秒倒數。');
    return;
  }
  resetBeatEditor(); status('拍點已保存，影片與比較配方不變。');
}));
// 縱深防禦：無論哪個 UI 入口呼叫，只要處於範例模式或負載含範例 UUID，一律拒絕觸碰真實 IndexedDB。
async function commitUserLibrary(next, expectedRevision, mediaChange, signal, cleanup) {
  if (demoActive || hasDemoRecords(next)) {
    throw new Error('範例資料僅供記憶體沙盒預覽，禁止寫入本機資料庫；請先按「清除範例」。');
  }
  return writeLibrary(next, expectedRevision, mediaChange, signal, cleanup);
}

// UI 入口明確傳自己的 signal；不能借用 active，否則停止會連帶取消錄影保全或別次比較佇列。
async function saveData(change, mediaChange, signal) {
  const next = structuredClone(state.data); change(next); validateBackup(next);
  if (demoActive) {
    // 範例模式只更新記憶體沙盒，不觸碰 IndexedDB，從根本阻斷覆蓋使用者資料的可能。
    state = { revision: state.revision + 1, data: next };
    $('storage-status').textContent = '內建範例模式：變更僅留於本次預覽，不會寫入本機資料庫。';
    renderLibrary();
    return;
  }
  if (typeof hasDemoRecords === 'function' && hasDemoRecords(next)) {
    throw new Error('範例資料僅供記憶體沙盒預覽，禁止寫入本機資料庫；請先按「清除範例」。');
  }
  state = await writeLibrary(next, state.revision, mediaChange, signal);
  $('storage-status').textContent = '已保存在此瀏覽器。JSON 備份及影片請另行下載。';
  renderLibrary();
}

function linkedMime(previous, file) {
  // 相同容器保留備份已有的 codec 描述；File.type 沒有 codec 不能當成已驗證它變了。
  return previous.split(';')[0] === file.type.split(';')[0] ? previous : file.type;
}
function closeImportDialog(abort = true) {
  if (!importDraft && !$('import-dialog').open) return;
  if (abort) active?.abort(); importDraft = null; $('import-dialog').close();
  focusControl($('restore'));
  if (abort) status('已取消匯入，原資料保留。');
}
function invalidateShare() {
  shareDraft = null; $('share-content').textContent = ''; $('share-readable').replaceChildren(); $('share-summary').textContent = '請先預覽，再下載或交給系統分享。';
  $('share-download').disabled = true; $('share-system').hidden = true;
  const url = urls.get('share-notes'); if (url) URL.revokeObjectURL(url); urls.delete('share-notes');
}
function closeShareDialog() {
  const wasOpen = $('share-dialog').open; invalidateShare(); $('share-dialog').close();
  // 取消可能發生在控制仍停用時；沿用共用的延後焦點，且未開分享時不搶焦。
  if (wasOpen) focusControl($('share-notes'));
}
function shareChoice(parent, table, value, text) {
  const label = document.createElement('label'), input = document.createElement('input');
  label.className = 'check-label'; input.type = 'checkbox'; input.value = value; input.dataset.table = table;
  label.append(input, document.createTextNode(text)); parent.append(label);
}
function closeMediaDialog(abort = true) {
  if (!relinkDraft && !$('media-dialog').open) return;
  const opener = relinkDraft?.opener;
  if (abort) active?.abort(); relinkDraft = null;
  const video = $('relink-preview'); video.pause(); video.removeAttribute('src'); video.load();
  const url = urls.get('relink-preview'); if (url) URL.revokeObjectURL(url); urls.delete('relink-preview');
  $('relink-file').value = ''; $('media-dialog').close();
  focusControl(opener || $('refresh-media'));
  if (abort) status('已取消重連，原資料與比較畫面保留。');
}
function sessionFile(id) {
  if (sessionMedia.has(id)) return sessionMedia.get(id);
  if (currentVideoId && currentReferenceFile && state.data.assets.some(a => a.id === id && a.kind === 'reference' && a.videoId === currentVideoId)) return currentReferenceFile;
  if (!pendingTakeId && takeBlob && state.data.takes.some(t => t.id === activeTakeId && t.cameraAssetId === id)) return takeBlob;
}
async function getAvailableMedia(id) { return sessionFile(id) || await readMedia(id); }
async function refreshMediaInventory() {
  if (!state) return;
  const token = ++inventoryToken, data = state.data;
  const keys = await readMediaKeys();
  if (token !== inventoryToken || data !== state.data) return;
  const stored = new Set(keys.filter(key => typeof key === 'string')), session = new Set(data.assets.filter(a => sessionFile(a.id)).map(a => a.id));
  availableMediaIds = new Set([...stored, ...session]);
  inventoryReady = true;
  renderAngleSwitcher();
  // 媒體清查完成後同步更新搜尋結果裡的角度按鈕，保留焦點且避免重連或初次載入後狀態停留在舊文字。
  syncMoveAngleAvailability();
  const rows = mediaInventory(data, stored, session), labels = { reference: '示範', take: '自己原片', vs: 'VS' };
  $('media-summary').textContent = 'JSON 不含影片。共 ' + rows.length + ' 份描述：本機副本 ' + rows.filter(r => r.availability === 'stored').length + '、本次連結 ' + rows.filter(r => r.availability === 'session').length + '、缺片 ' + rows.filter(r => r.availability === 'missing').length + '。本機副本仍須另行備份，瀏覽器可能清除資料。';
  const focused = $('media-items').contains(document.activeElement) ? document.activeElement : null;
  $('media-items').replaceChildren();
  for (const row of rows) {
    const li = document.createElement('li'); li.dataset.assetId = row.asset.id; li.dataset.availability = row.availability;
    const statusText = row.availability === 'stored' ? '已存瀏覽器副本' : row.availability === 'session' ? '本次已連結，未存瀏覽器副本' : '缺片，需要另選原檔';
    li.append(document.createTextNode(labels[row.asset.kind] + ' · ' + row.owner + ' · ' + statusText + (row.interrupted ? '（錄影／中斷片段，需檢查完整性）' : '') + '。描述大小 ' + (row.asset.byteLength / 1048576).toFixed(2) + ' MiB。 '));
    if (row.availability === 'missing') li.append(button('選片並預覽重連', () => openMediaRelink(row.asset.id, row.owner), `asset:${row.asset.id}:link`));
    else {
      li.append(button('另存影片檔', async () => {
        const original = await getAvailableMedia(row.asset.id); if (!original) throw new Error('原片已不在，請重新檢查清單並選片。');
        // 保留救援下載；無法識別容器時仍可帶走原始 bytes，不改成假的 MP4。
        const blob = await normalizedVideo(original).catch(() => original), link = document.createElement('a');
        link.href = urlFor('inventory:' + row.asset.id, blob); link.download = mediaFilename(blob, 'dance-' + row.asset.kind); link.click();
        status('已交給瀏覽器另存影片；請確認下載完成，JSON 本身不含影片。');
      }, `asset:${row.asset.id}:download`));
      if (row.availability === 'session') li.append(button('保存瀏覽器副本', async signal => {
        const blob = await getAvailableMedia(row.asset.id); if (!blob) throw new Error('原片已不在，請重新連結。');
        if (blob.size > 200 * 1024 * 1024) throw new Error('副本初期限 200 MiB；仍可另存影片檔。');
        if (demoActive) {
          // 範例媒體不寫入 IndexedDB；誠實提示僅留記憶體預覽，避免誤報「已保存副本」。
          status('內建範例僅留於本次預覽，不會保存至瀏覽器資料庫；可按「另存影片檔」下載試看。');
          return;
        }
        await saveData(data => {
          const asset = data.assets.find(a => a.id === row.asset.id); if (!asset) throw new Error('媒體描述已失聯。');
          Object.assign(asset, { byteLength: blob.size, mimeType: linkedMime(asset.mimeType, blob), state: 'ready', storageKind: 'indexeddb' });
        }, { id: row.asset.id, blob }, signal);
        status('已保存副本，仍請另存影片與 JSON。');
      }, `asset:${row.asset.id}:save`));
      if (row.availability === 'stored') li.append(button('移除此瀏覽器副本…', () => showDelete('copy', row.asset.id), `asset:${row.asset.id}:remove`));
    }
    $('media-items').append(li);
  }
  if (focused) focusControl(focused);
}
async function openMediaRelink(assetId, owner) {
  if (demoActive) throw new Error('範例資料未寫入本機資料庫，請直接使用上方「清除範例」。');
  if (await getAvailableMedia(assetId)) { await refreshMediaInventory(); status('這支影片已可用，原比較畫面保留。'); return; }
  const asset = state.data.assets.find(a => a.id === assetId); if (!asset) throw new Error('媒體描述已失聯，原資料保留。');
  releaseCamera(); closeMediaDialog(false);
  relinkDraft = { assetId, revision: state.revision, candidate: null, opener: operationTrigger };
  $('media-title').textContent = ({ reference: '示範', take: '自己原片', vs: 'VS' })[asset.kind] + ' · ' + owner;
  $('relink-file-label').textContent = asset.kind === 'vs' ? '已合成的單一 VS（不取代比較原片）' : '未合成的' + (asset.kind === 'reference' ? '老師原片' : '自己原片') + '（請勿用 VS 代替）';
  $('relink-checked').checked = false; $('relink-save').checked = false; $('relink-file').value = '';
  $('relink-summary').textContent = '請選片並預覽。備份描述 ' + (asset.byteLength / 1048576).toFixed(2) + ' MiB' + (asset.durationMs ? '、' + (asset.durationMs / 1000).toFixed(3) + ' 秒' : '') + '；本期預設只在這次連結。';
  $('media-dialog').showModal(); focusControl($('relink-file'));
}
function button(text, action, focusKey) {
  const el = document.createElement('button'); el.type = 'button'; el.textContent = text;
  if (focusKey) el.dataset.focusKey = focusKey;
  el.addEventListener('click', () => operation(action)); return el;
}
function closeDeleteDialog(abort = true) {
  if (!deleteDraft && !$('delete-dialog').open) return;
  const opener = deleteDraft?.opener;
  if (abort) active?.abort(); deleteDraft = null; $('delete-dialog').close();
  focusControl(opener || $('library'));
}
async function showDelete(kind, id) {
  if (demoActive) throw new Error('範例資料未寫入本機資料庫，請直接使用上方「清除範例」。');
  if (keepMarkerDraft()) return;
  const plan = planDeletion(state.data, kind, id), keys = new Set(await readMediaKeys());
  // 新動作刪除也保留開啟來源，確認框結束後才能找回鍵盤焦點。
  deleteDraft = { plan, revision: state.revision, opener: operationTrigger };
  const names = { copy: '只移除此瀏覽器副本', take: '刪除此練習影片與比較', export: '刪除此 VS 輸出', video: '刪除整份影片筆記', move: '移除動作並解除標記關聯' };
  // 按 ID 各查一次，避免大型備份的三層關聯搜尋卡住刪除預覽。
  const artifact = kind === 'export' ? state.data.exports.find(e => e.id === id) : undefined;
  const relatedRecipe = artifact && state.data.recipes.find(r => r.id === artifact.recipeId);
  const targetTake = state.data.takes.find(t => t.id === (kind === 'take' ? id : relatedRecipe?.takeId));
  const videoId = kind === 'video' ? id : targetTake?.referenceVideoId || state.data.assets.find(a => a.id === id)?.videoId;
  const owner = state.data.videos.find(v => v.id === videoId)?.title;
  $('delete-title').textContent = names[kind] + (owner ? ` · ${owner}` : '');
  const c = plan.counts;
  $('delete-summary').textContent = `將移除：影片筆記 ${c.videos}、標記 ${c.markers}、練習影片 ${c.takes}、配方 ${c.recipes}、VS 輸出 ${c.exports}、準備／收尾 ${(state.data.preparations || []).filter(p => kind === 'video' && p.videoId === id).length}；本機影片副本 ${plan.mediaIds.filter(id => keys.has(id)).length} 份。${kind === 'copy' ? '保留筆記、配方與媒體描述；本次已開啟的影片可繼續使用，下次需要重連。' : '共用原片仍有其他練習使用時保留；移除的練習同時清理其殘留錄影片段。'}`;
  if (kind === 'move') $('delete-summary').textContent = `將移除動作「${state.data.moves.find(m => m.id === id)?.name}」，並解除 ${state.data.markers.filter(m => m.moveId === id).length} 個標記關聯。全部標記、筆記、練習、比較與影片保留。`;
  releaseCamera(); $('delete-dialog').showModal(); $('delete-cancel').focus();
}
function clearDeletedPlayer(id, keys) {
  const video = $(id); video.pause(); video.removeAttribute('src'); video.load();
  for (const key of keys) { const url = urls.get(key); if (url) URL.revokeObjectURL(url); urls.delete(key); }
}
$('delete-video').addEventListener('click', () => operation(() => {
  if (demoActive) throw new Error('範例資料未寫入本機資料庫，請直接使用上方「清除範例」。');
  return showDelete('video', $('library').value);
}));
$('delete-cancel').addEventListener('click', () => { closeDeleteDialog(); status('已取消移除，原資料保留。'); });
$('delete-dialog').addEventListener('cancel', () => { closeDeleteDialog(); status('已取消移除，原資料保留。'); });
$('delete-confirm').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('範例資料未寫入本機資料庫，請直接使用上方「清除範例」。');
  const draft = deleteDraft; if (!draft) return;
  if (draft.revision !== state.revision) throw new Error('預覽後資料已改變，請取消並重新檢查。');
  const { plan } = draft, retained = plan.kind === 'copy' ? await getAvailableMedia(plan.id) : null;
  const remove = async index => {
    // 先取得所有受影響 take 的鎖，避免別頁仍錄製／恢復時刪掉來源或分段。
    if (index < plan.locks.length) return withTakeLock(plan.locks[index], () => remove(index + 1));
    state = await commitUserLibrary(plan.data, draft.revision, plan.kind === 'copy' ? { id: plan.id } : undefined, signal, plan.kind === 'copy' ? undefined : plan);
  };
  await remove(0);
  if (retained) sessionMedia.set(plan.id, retained);
  for (const id of plan.mediaIds) if (plan.kind !== 'copy') {
    sessionMedia.delete(id);
    const key = `inventory:${id}`, url = urls.get(key); if (url) URL.revokeObjectURL(url); urls.delete(key);
  }
  // 只在明確刪到這份原片後撤銷救援 URL；取消、無關刪除或一般換片仍須保留。
  if (partialAssetId && plan.kind !== 'copy' && plan.mediaIds.includes(partialAssetId)) {
    const url = urls.get('partial-download'); if (url) URL.revokeObjectURL(url); urls.delete('partial-download');
    $('partial-download').hidden = true; $('partial-download').removeAttribute('href'); partialAssetId = null;
  }
  if (currentVideoId && !state.data.videos.some(v => v.id === currentVideoId)) {
    clearDeletedPlayer('reference', ['reference', 'reference-download']); $('reference-download').hidden = true;
    currentVideoId = null; pendingLinkId = null; referenceDurationMs = 0; currentReferenceFile = null; $('confirm-link').hidden = true;
    clearClipTrimResult();
    clearMarkerEditor(); $('video-title').value = '';
    recallState = resetRecallLoop(recallState); renderRecallMask();
  }
  if ((activeTakeId && !state.data.takes.some(t => t.id === activeTakeId)) || (pendingTakeId && !state.data.takes.some(t => t.id === pendingTakeId))) {
    clearDeletedPlayer('self', ['self', 'take-download']); $('take-download').hidden = true;
    activeTakeId = null; pendingTakeId = null; takeBlob = null; selfDurationMs = 0; $('confirm-take').hidden = true; resetComparisonScrub(); clearAutoSyncUndo(true);
  }
  if (outputAssetId && !state.data.assets.some(a => a.id === outputAssetId)) {
    clearDeletedPlayer('output', ['output-download']); $('output-download').hidden = true; output.hidden = true;
    outputAssetId = null; outputBlob = null; outputRecipe = undefined; syncShareControl(); $('output-status').textContent = '此 VS 已移除，仍可用保留的原片重新合成。';
  }
  closeDeleteDialog(false); renderLibrary();
  status('指定的本站資料已移除；原始檔、原相簿與其他筆記保留。');
}));
function renderLibrary() {
  preparation.render();
  const focused = document.activeElement;
  if (beatEditorVideoId !== currentVideoId) resetBeatEditor();
  renderBeatPosition();

  refreshMediaInventory().catch(() => { $('media-summary').textContent = '暫時無法檢查媒體，原資料保留；仍可下載 JSON。'; });
  const selected = $('library').value;
  $('library').replaceChildren(new Option('選擇影片筆記', ''));
  const names = videoLabels(state.data.videos);
  for (const video of state.data.videos) $('library').add(new Option(names.get(video.id), video.id));
  $('library').value = currentVideoId || pendingLinkId || selected;
  if (metadataVideoId !== currentVideoId) {
    metadataVideoId = currentVideoId;
    const video = currentVideo();
    $('video-teacher').value = video?.teacher || ''; $('video-style').value = video?.danceStyle || ''; $('video-date').value = video?.recordedDate || '';
    $('video-role').value = video?.role || ''; $('video-angle').value = video?.angleLabel || '';
  }
  renderAngleSwitcher();
  const moveSelection = $('marker-move').value;
  $('marker-move').replaceChildren(new Option('不連結動作', ''));
  for (const move of state.data.moves) $('marker-move').add(new Option(`${move.name} · ${move.danceStyle} · ${moveStatuses[move.status]}`, move.id));
  $('marker-move').value = moveSelection;
  renderSearch();
  dashboard?.refresh();
  $('markers').replaceChildren(); $('takes').replaceChildren();
  for (const marker of state.data.markers.filter(m => m.videoId === currentVideoId).sort((a, b) => a.startMs - b.startMs)) {
    const li = document.createElement('li'), text = document.createElement('p');
    const move = state.data.moves.find(m => m.id === marker.moveId), grid = currentVideo()?.beatGrid;
    text.textContent = `${(marker.startMs / 1000).toFixed(3)}s${marker.endMs === undefined ? '' : `–${(marker.endMs / 1000).toFixed(3)}s`} · ${marker.title}${move ? ` · ${move.name}（${moveStatuses[move.status]}）` : ''}${grid ? ` · ${beatLabel(grid, marker.startMs)}${marker.endMs === undefined ? '' : ` → ${beatLabel(grid, marker.endMs)}`}` : ''}\n${marker.note}`;

    li.append(text);
    const outside = referenceDurationMs > 0 && (marker.endMs ?? marker.startMs) > referenceDurationMs;
    if (outside) text.append(document.createTextNode('（超出目前影片，請編輯修復）'));
    const jump = button('跳到這裡', async signal => {
      if (!referenceDurationMs || (marker.endMs ?? marker.startMs) > referenceDurationMs) throw new Error('請先重連足夠長度的示範，或修復超界標記。');
      await seek(reference, marker.startMs / 1000, signal);
      if (!selfDurationMs && marker.endMs !== undefined) { $('start').value = String(marker.startMs / 1000); $('end').value = String(marker.endMs / 1000); }
      status(marker.endMs === undefined ? '已跳到標記。' : selfDurationMs ? '已跳到標記；已有自拍，錄影片段維持原設定。' : '已跳到標記，並將區間設為下一次練習片段。');
    }, `marker:${marker.id}:jump`);
    jump.disabled = outside;
    li.append(jump, button('編輯', async () => editMarker(marker), `marker:${marker.id}:edit`), button('刪除標記', async signal => {
      if (keepMarkerDraft()) return;
      if (!confirm('確定刪除這個標記？其他筆記與影片不受影響。')) return;
      await saveData(data => { data.markers = data.markers.filter(m => m.id !== marker.id); }, undefined, signal);
    }, `marker:${marker.id}:delete`));
    $('markers').append(li);
  }
  for (const take of state.data.takes.filter(t => t.referenceVideoId === currentVideoId)) {
    const li = document.createElement('li');
    const asset = state.data.assets.find(a => a.id === take.cameraAssetId);
    const mediaState = sessionMedia.has(take.cameraAssetId) && asset?.state !== 'ready' ? 'session-only' : asset?.state;
    const label = take.state === 'failed' ? '未錄成；可重新錄製' : take.state === 'interrupted' ? mediaState === 'ready' ? '中斷片段已保存' : '中斷待恢復' : mediaState === 'missing' ? '原片待重連' : take.state === 'ready' ? mediaState === 'session-only' ? '當次開啟，原片請另存' : '已保存' : '可能錄製中／待恢復';
    li.append(document.createTextNode(`${take.rate}× · ${((take.referenceEndMs - take.referenceStartMs) / take.rate / 1000).toFixed(1)} 秒 · ${label} `));
    li.append(button('開啟自拍／恢復', signal => openTake(take, signal), `take:${take.id}:open`), button('刪除此練習與比較…', () => showDelete('take', take.id), `take:${take.id}:delete`));
    for (const artifact of state.data.exports.filter(e => state.data.recipes.some(r => r.id === e.recipeId && r.takeId === take.id))) {
      const savedRecipe = state.data.recipes.find(r => r.id === artifact.recipeId);
      const name = artifact.presentation ? '疊影' : 'VS';
      li.append(button(artifact.recipeRevision === savedRecipe?.revision ? `下載已存 ${name}` : `下載舊版 ${name}（設定已變更）`, async () => {
        const blob = await getAvailableMedia(artifact.assetId); if (!blob) throw new Error('找不到這個 VS，請用另存的影片或原片重新合成。');
        outputBlob = blob; outputAssetId = artifact.assetId; outputRecipe = undefined; download('output-download', blob, artifact.presentation ? 'dance-overlay' : 'dance-vs');
        $('output-download').textContent = artifact.presentation ? '下載疊影影片' : '下載 VS 影片';
        $('output-status').textContent = `已取回當時保存的${artifact.presentation ? '疊影影片' : 'VS'}；影片對應其原本的比較設定。`;
        output.src = urls.get('output-download'); output.hidden = false; syncShareControl();
        status('已取回保存的 VS，可用下方連結下載。');
      }, `export:${artifact.id}:download`));
      li.append(button('刪除此 VS 輸出…', () => showDelete('export', artifact.id), `export:${artifact.id}:delete`));
    }
    $('takes').append(li);
  }
  if (focused instanceof HTMLElement && focused.dataset.focusKey && !focused.isConnected) focusControl(focused);
}
function isReferenceAssetKnownMissing(asset) {
  if (!asset) return true;
  if (sessionFile(asset.id)) return false;
  // 首次讀取本機媒體鍵成功前先視為狀態未知，避免把已存副本暫時誤標為「缺片」。
  if (!inventoryReady) return false;
  return !availableMediaIds.has(asset.id);
}
function syncMoveAngleAvailability() {
  // 直接原地更新既有按鈕文字與缺片標記，避免清查完成時重建整個搜尋清單而掉焦點或重置捲動位置。
  for (const btn of $('move-results').querySelectorAll('button[data-angle-base-label]')) {
    if (!(btn instanceof HTMLButtonElement)) continue;
    const assetId = btn.dataset.angleAssetId;
    // 共用缺片判斷，確保已選取的暫存原檔（sessionFile）與角度切換列一致，不會在搜尋列被誤標為缺片。
    const missing = isReferenceAssetKnownMissing(assetId ? { id: assetId } : null);
    btn.textContent = `${btn.dataset.angleBaseLabel}${missing ? '（缺片）' : ''}`;
    if (missing) btn.dataset.missing = 'true';
    else delete btn.dataset.missing;
  }
}
function syncAngleSwitcherLock() {
  const locked = !!active || storageUnconfirmed();
  // #angle-switcher 位於 #library-panel 之外，改以原地更新鎖定屬性，避免操作結束後永久停用或重建 DOM 掉焦點。
  $('angle-switcher').setAttribute('aria-busy', String(!!active));
  $('angle-switcher-role').disabled = locked;
  for (const btn of $('angle-switcher-list').querySelectorAll('button')) {
    const isCurrent = btn.getAttribute('aria-pressed') === 'true';
    (/** @type {HTMLButtonElement} */ (btn)).disabled = isCurrent || locked;
  }
}
function renderAngleSwitcher() {
  const container = $('angle-switcher'), list = $('angle-switcher-list'), statusEl = $('angle-switcher-status');
  if (!state || !currentVideoId) {
    container.hidden = true;
    list.replaceChildren();
    statusEl.textContent = '';
    return;
  }
  const roleFilter = $('angle-switcher-role').value;
  const group = listSiblingAnglesForVideo(state.data, currentVideoId, { role: roleFilter });
  if (group.sharedMoves.length === 0) {
    container.hidden = true;
    list.replaceChildren();
    statusEl.textContent = '';
    return;
  }
  container.hidden = false;
  $('angle-switcher-title').textContent = `同動作示範視角（${group.sharedMoves.map(m => m.name).join('、')}）`;
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  list.replaceChildren();
  for (const entry of group.angles) {
    const missing = isReferenceAssetKnownMissing(entry.referenceAsset);
    const label = `${entry.displayLabel}${missing ? '（缺片）' : ''}`;
    const btn = button(label, signal => switchReferenceAngle(entry.video.id, signal), `angle:${entry.video.id}:switch`);
    btn.className = 'angle-switcher-btn';
    btn.setAttribute('aria-pressed', String(entry.isCurrent));
    if (missing) btn.dataset.missing = 'true';
    list.append(btn);
  }
  syncAngleSwitcherLock();
  if (focused instanceof HTMLElement && focused.dataset.focusKey && !focused.isConnected) focusControl(focused);
  statusEl.textContent = group.angles.length === 0
    ? '這個角色篩選目前沒有對應示範視角，請改回「全部」。'
    : `共 ${group.allAngles.length} 個示範視角，切換前會保護未保存草稿與既有拍點。`;
}
$('angle-switcher-role').addEventListener('change', () => { if (state && !active) renderAngleSwitcher(); });
async function switchReferenceAngle(targetVideoId, signal) {
  const targetVideo = state?.data.videos.find(v => v.id === targetVideoId);
  const targetAsset = targetVideo ? state.data.assets.find(a => a.videoId === targetVideo.id && a.kind === 'reference') : null;
  const targetLabel = targetVideo ? formatAngleDisplayLabel(targetVideo) : '';
  const metadataDirty = isVideoMetadataDirty();
  // 準備模式會同時顯示 #angle-switcher 與 .move-angle-bar；在讀取 IndexedDB 或切換 currentVideoId 前須先擋下未保存的目標與回饋草稿。
  const preparationDirty = Boolean(preparation?.dirty());
  const hasDraftBlock = beatDirty || !$('marker-form').hidden || metadataDirty || moveDirty || preparationDirty;
  // 待重連的舊角度 take（pendingTakeId）也須納入比較確認與清除，避免跨角度殘留導致選自拍失敗。
  const hasActiveComparison = selfDurationMs > 0 || !!takeBlob || !!activeTakeId || !!pendingTakeId;
  // 草稿未保存或同片點擊時直接拒絕，避免多餘的 IndexedDB 讀取。
  const targetBlob = (!hasDraftBlock && targetVideo && targetVideoId !== currentVideoId && targetAsset) ? await getAvailableMedia(targetAsset.id) : null;
  signal?.throwIfAborted();
  const guard = evaluateAngleSwitchGuard({
    targetVideoExists: !!targetVideo,
    isSameVideo: targetVideoId === currentVideoId,
    beatDirty,
    markerFormOpen: !$('marker-form').hidden,
    metadataDirty,
    moveDirty,
    preparationDirty,
    targetHasAsset: !!targetAsset,
    targetMediaAvailable: !!targetBlob,
    hasActiveComparison,
    targetLabel,
  });
  if (guard.action === 'error' || !targetVideo) throw new Error(guard.message || '找不到要切換的示範角度影片筆記，原角度資料保留。');
  if (guard.action === 'noop') { status(guard.message); return false; }
  if (guard.action === 'blocked') {
    status(guard.message);
    if (guard.reason === 'beat-dirty') focusControl($('beat-bpm'));
    else if (guard.reason === 'marker-dirty') focusControl($('marker-title'));
    else if (guard.reason === 'metadata-dirty') {
      const current = state.data.videos.find(v => v.id === currentVideoId);
      const dirtyField = /** @type {const} */ ([['title', 'video-title'], ['teacher', 'video-teacher'], ['danceStyle', 'video-style'], ['recordedDate', 'video-date'], ['role', 'video-role'], ['angleLabel', 'video-angle']]).find(([field, id]) => current && $(id).value.trim() !== (current[field] || '').trim())?.[1] || 'video-title';
      focusControl($(dirtyField));
    }
    else if (guard.reason === 'move-dirty') focusControl($('move-name'));
    else if (guard.reason === 'preparation-dirty') {
      if ($('preparation-panel')?.hidden) {
        focusControl($('open-preparation'));
      } else if (preparation?.formDirty()) {
        const planEl = $('preparation-plan');
        if (planEl) planEl.open = true;
        focusControl($('preparation-name'));
      } else {
        focusControl($('preparation-danced'));
      }
    }
    return false;
  }
  if (guard.action === 'missing-media') {
    status(guard.message);
    if (guard.openRelink && targetAsset && !demoActive) {
      const names = videoLabels(state.data.videos);
      await openMediaRelink(targetAsset.id, names.get(targetVideo.id) || targetVideo.title);
    }
    return false;
  }
  if (guard.action === 'confirm-switch' && !confirm(guard.confirmMessage)) return false;
  // 先解碼並驗證目標視角影片；失敗或取消時 loadCandidate 會還原舊影片，其餘狀態與原角度 BeatGrid 皆不變。
  const nextDuration = await loadCandidate(targetBlob, reference, 'reference', signal);
  const prevStartMs = Math.round(Number($('start').value || '0') * 1000);
  const prevEndMs = Math.round(Number($('end').value || '0') * 1000);
  const prevRate = Number($('rate').value || '1');
  const nextRange = clampComparisonRangeForAngle({ startMs: prevStartMs, endMs: prevEndMs, rate: prevRate }, nextDuration);
  releaseCamera(); stopPractice(); clearMarkerEditor();
  // 須在 loadCandidate 成功後才清除舊角度快剪結果，避免失敗或中止時誤刪原結果，或切換後殘留舊角度副本可供下載與載入。
  clearClipTrimResult();
  // 切換角度一律清除舊角度待重連的 take，避免後續選自拍誤走重連流程。
  pendingTakeId = null; $('confirm-take').hidden = true;
  if (hasActiveComparison) {
    // 解除舊角度 take 綁定避免後續保存寫歪原角度；已存 take、配方與原角度拍點都完整留在 state.data。
    selfDurationMs = 0; takeBlob = null; activeTakeId = null;
    clearAutoSyncUndo(true); resetComparisonScrub();
    self.pause(); self.removeAttribute('src'); self.load();
    const previousSelf = urls.get('self'); if (previousSelf) URL.revokeObjectURL(previousSelf); urls.delete('self');
    $('intersection').textContent = '已切換示範角度；請重新選擇右側練習影片並對齊。';
    $('export').disabled = true;
    if (outputBlob) $('output-status').textContent = '這是上一組比較的 VS；原檔保留，新角度請重新選自拍對齊及匯出。';
  }
  currentVideoId = targetVideo.id; pendingLinkId = null;
  referenceDurationMs = nextDuration; currentReferenceFile = targetBlob;
  download('reference-download', targetBlob, 'dance-reference'); updateAudioStatus();
  recallState = resetRecallLoop(recallState); renderRecallMask();
  $('video-title').value = targetVideo.title; $('confirm-link').hidden = true;
  $('start').value = String(nextRange.startMs / 1000);
  $('end').value = String(nextRange.endMs / 1000);
  renderLibrary();
  status(`已切換示範角度：${targetLabel}${nextRange.clamped ? '（區間已依新片長調整）' : ''}。原角度的拍點與筆記已保留。`);
  return true;
}
function renderSearch() {
  const filters = { keyword: $('library-keyword').value, danceStyle: $('library-style').value, teacher: $('library-teacher').value, from: $('library-from').value, to: $('library-to').value, status: $('library-status').value, role: $('library-role').value, angleLabel: $('library-angle').value };
  const result = searchLibrary(state.data, filters), names = videoLabels(state.data.videos);
  $('search-summary').textContent = filters.from && filters.to && filters.from > filters.to ? '起日比迄日晚，請修正日期範圍。' : `找到 ${result.videos.length} 堂課程、${result.moves.length} 個動作。缺片時仍可開啟筆記及重連。`;
  $('search-videos').replaceChildren(); $('move-results').replaceChildren();
  for (const video of result.videos) {
    const li = document.createElement('li');
    const angleBadge = formatVideoAngleBadge(video);
    li.append(document.createTextNode([names.get(video.id), angleBadge, video.danceStyle, video.teacher, video.recordedDate].filter(Boolean).join(' · ') + ' '), button('開啟課程', signal => openVideoNotes(video.id, signal)));
    $('search-videos').append(li);
  }
  // 單次搜尋只建立一份動作／影片／參考媒體索引，避免每個動作重複掃描整個資料表。
  const angleIndex = createMoveAngleIndex(state.data);
  for (const { move, markers } of result.moves) {
    const li = document.createElement('li'), heading = document.createElement('h4'), clips = document.createElement('ul');
    heading.textContent = `${move.name} · ${move.danceStyle} · ${moveStatuses[move.status]}`;
    li.append(heading, button('編輯動作／狀態', async () => {
      if (keepMoveDraft()) return;
      moveEditingId = move.id; $('move-name').value = move.name; $('move-style').value = move.danceStyle; $('move-status').value = move.status; focusControl($('move-name'));
    }), button('移除動作…', () => showDelete('move', move.id)));
    const angleInfo = listAnglesForMove(state.data, move.id, currentVideoId, filters, angleIndex);
    if (angleInfo.angles.length > 0) {
      const angleBar = document.createElement('div');
      angleBar.className = 'actions move-angle-bar';
      for (const entry of angleInfo.angles) {
        const missing = isReferenceAssetKnownMissing(entry.referenceAsset);
        const baseLabel = `${entry.isCurrent ? '目前角度：' : '切換角度：'}${entry.displayLabel}`;
        const switchBtn = button(`${baseLabel}${missing ? '（缺片）' : ''}`, signal => switchReferenceAngle(entry.video.id, signal), `move:${move.id}:angle:${entry.video.id}`);
        switchBtn.className = 'angle-switcher-btn';
        switchBtn.dataset.angleBaseLabel = baseLabel;
        if (entry.referenceAsset) switchBtn.dataset.angleAssetId = entry.referenceAsset.id;
        switchBtn.setAttribute('aria-pressed', String(entry.isCurrent));
        if (entry.isCurrent) switchBtn.disabled = true;
        if (missing) switchBtn.dataset.missing = 'true';
        angleBar.append(switchBtn);
      }
      li.append(angleBar);
    }
    for (const marker of markers) {
      const clip = document.createElement('li'), text = document.createElement('p');
      const markerVideo = angleIndex.videosById.get(marker.videoId);
      const markerBadge = formatVideoAngleBadge(markerVideo);
      text.textContent = `${names.get(marker.videoId)}${markerBadge ? ` · ${markerBadge}` : ''} · ${(marker.startMs / 1000).toFixed(3)}s${marker.endMs === undefined ? '' : `–${(marker.endMs / 1000).toFixed(3)}s`} · ${marker.title}\n${marker.note}`;
      clip.append(text, button('開啟指定片段', async signal => {
        if (!await openVideoNotes(marker.videoId, signal)) return;
        if (!referenceDurationMs) { status('筆記仍在，示範尚未連結；請選片預覽確認後，再點指定片段。'); return; }
        if ((marker.endMs ?? marker.startMs) > referenceDurationMs) throw new Error('這個片段超出目前原片，請重連完整影片或編輯修復。');
        await seek(reference, marker.startMs / 1000, signal);
        $('start').value = String(marker.startMs / 1000);
        $('end').value = String((marker.endMs ?? Math.min(marker.startMs + 15000, referenceDurationMs)) / 1000);
        status('已開啟動作片段，可慢速循環練習。');
      }), button('編輯片段／關聯', async signal => { if (await openVideoNotes(marker.videoId, signal)) editMarker(marker); }));
      clips.append(clip);
    }
    li.append(clips);
    const history = document.createElement('ul'), label = document.createElement('p');
    const takes = practiceHistory(state.data, markers);
    label.textContent = `${markers.length} 個片段 · ${takes.length} 次涵蓋片段的練習（新到舊）`;
    li.append(label, history);
    for (const take of takes) {
      const item = document.createElement('li'), row = state.data.recipes.find(r => r.takeId === take.id);
      const takeState = { ready: '可開啟（原片依保存清單）', interrupted: '中斷待檢查', failed: '未完成', recording: '錄製中／待恢復' };
      item.append(document.createTextNode(`${new Date(take.createdAt).toLocaleString()} · ${names.get(take.referenceVideoId)} · ${take.referenceStartMs / 1000}–${take.referenceEndMs / 1000}s · ${take.rate}× · ${takeState[take.state]}${row ? ` · 配方第 ${row.revision} 版／偏移 ${row.offsetMs / 1000}s` : ' · 無比較配方'} `));
      if (row) item.append(button('開啟這次比較配方', async signal => {
        if (!await openVideoNotes(take.referenceVideoId, signal)) return;
        if (!referenceDurationMs) { status('練習歷史與配方仍在，示範尚未連結；請先重連原片再開啟這次比較。'); return; }
        await openTake(take, signal);
      }));
      history.append(item);
    }
    $('move-results').append(li);
  }
}
for (const id of /** @type {const} */ (['library-keyword', 'library-style', 'library-teacher', 'library-from', 'library-to', 'library-status', 'library-role', 'library-angle'])) $(id).addEventListener('input', () => { if (state && !active) renderSearch(); });
$('library-reset').addEventListener('click', () => {
  for (const id of /** @type {const} */ (['library-keyword', 'library-style', 'library-teacher', 'library-from', 'library-to', 'library-status', 'library-role', 'library-angle'])) $(id).value = '';
  renderSearch();
});
function keepMoveDraft() {
  if (!moveDirty) return false;
  // 切換只讀編輯也不能蓋掉輸入；失敗時不清旗標，直到明確保存或取消。
  status('動作欄位尚未保存，請先儲存或取消動作編輯。'); focusControl($('move-name')); return true;
}
$('move-form').addEventListener('input', () => { moveDirty = true; });
$('cancel-move').addEventListener('click', () => { moveEditingId = null; moveDirty = false; $('move-form').reset(); focusControl($('move-name')); });
$('move-form').addEventListener('submit', e => {
  e.preventDefault(); operation(async signal => {
    const name = $('move-name').value.trim(); if (!name) throw new Error('請填寫動作名稱。');
    await saveData(data => {
      const old = data.moves.find(m => m.id === moveEditingId);
      if (moveEditingId && !old) throw new Error('動作已移除，請保留草稿後重新新增。');
      const row = { id: old?.id || crypto.randomUUID(), name, danceStyle: $('move-style').value.trim(), status: /** @type {import('./types').Move['status']} */ ($('move-status').value), revision: (old?.revision || 0) + 1 };
      if (old) Object.assign(old, row); else data.moves.push(row);
    }, undefined, signal);
    moveEditingId = null; moveDirty = false; $('move-form').reset(); status('動作與你選擇的練習狀態已保存。');
  });
});
async function beginTake(value) {
  if (!currentVideoId) throw new Error('請先開啟並連結影片筆記。');
  /** @type {import('./types').Take} */
  const take = { id: crypto.randomUUID(), referenceVideoId: currentVideoId, cameraAssetId: crypto.randomUUID(), referenceStartMs: value.startMs, referenceEndMs: value.endMs, rate: value.rate, state: 'recording', createdAt: new Date().toISOString(), ...(requireCurrentVideo().beatGrid ? { beatGrid: structuredClone(requireCurrentVideo().beatGrid) } : {}) };
  await saveData(data => {
    data.assets.push({ id: take.cameraAssetId, kind: 'take', byteLength: 0, mimeType: '', mediaIncluded: false, state: 'copying', storageKind: 'indexeddb' });
    data.takes.push(take);
    data.recipes.push({ id: crypto.randomUUID(), takeId: take.id, offsetMs: 0, referenceMirror: value.referenceMirror, selfMirror: value.selfMirror, layout: 'side-by-side', audioSource: 'reference', revision: 1 });
  });
  // 建立工作記錄不代表已換片，倒數取消時必須保留原自拍與配方的關聯。
  return take;
}
/** @param {import('./types').Take} take @param {Blob} blob @param {number} durationMs @param {boolean} interrupted @param {import('./types').CaptureTiming} [captureTiming] */
async function finalizeTake(take, blob, durationMs, interrupted = false, captureTiming) {
  await saveData(data => {
    const asset = data.assets.find(a => a.id === take.cameraAssetId);
    if (!asset) throw new Error('自拍媒體記錄失聯；原片仍可下載。');
    Object.assign(asset, { byteLength: blob.size, mimeType: blob.type, durationMs, state: 'ready', storageKind: 'indexeddb' });
    const savedTake = data.takes.find(t => t.id === take.id);
    if (!savedTake) throw new Error('自拍記錄失聯，未刪除任何媒體。');
    savedTake.state = interrupted ? 'interrupted' : 'ready';
    if (captureTiming) savedTake.captureTiming = captureTiming;
  }, { id: take.cameraAssetId, blob });
  await clearChunks(take.cameraAssetId).catch(() => { diagnostics.chunkCleanup = 'pending'; });
}
async function markStoppedTake(take, nextState) {
  const saved = state.data.takes.find(t => t.id === take.id);
  if (!saved || saved.state === 'ready' || saved.state === nextState) return;
  await saveData(data => {
    const row = data.takes.find(t => t.id === take.id), asset = data.assets.find(a => a.id === take.cameraAssetId);
    row.state = nextState;
    if (asset && !asset.durationMs) asset.state = nextState;
  });
}
function addComparison(data, value, assetId) {
  const take = { id: crypto.randomUUID(), referenceVideoId: currentVideoId, cameraAssetId: assetId, referenceStartMs: value.startMs, referenceEndMs: value.endMs, rate: value.rate, state: /** @type {const} */ ('ready'), createdAt: new Date().toISOString() };
  data.takes.push(take);
  data.recipes.push({ id: crypto.randomUUID(), takeId: take.id, offsetMs: value.offsetMs, referenceMirror: value.referenceMirror, selfMirror: value.selfMirror, layout: 'side-by-side', audioSource: 'reference', revision: 1 });
  return take;
}
/** @returns {import('./types').OverlayPresentation} */
function overlayPresentation() {
  const values = overlayLayoutFields.map(([input]) => Number($(input).value) / 100);
  const layer = offset => ({ scale: values[offset], x: values[offset + 1], y: values[offset + 2] });
  return { layout: 'overlay', opacity: Number($('overlay-opacity').value) / 100, reference: layer(0), self: layer(3) };
}
function currentPresentation() { return $('export-layout').value === 'overlay' ? overlayPresentation() : undefined; }
function recipeSignature(value, exportLoupe = currentExportLoupe()) {
  // 相同時間與原片仍可能輸出不同外觀；調整疊影或匯出放大視角不能誤標舊片為新結果。
  return JSON.stringify({ referenceVideoId: currentVideoId, selfAssetId: state.data.takes.find(t => t.id === activeTakeId)?.cameraAssetId, ...value, presentation: currentPresentation(), ...(exportLoupe && !isDefaultLoupe(exportLoupe) ? { loupe: exportLoupe } : {}), following: following.signature() });
}
/** @param {import('./types').Comparison} [value] @param {AbortSignal} [signal] */
async function saveCurrentRecipe(value = recipe(), signal) {
  // 預覽／匯出可取消自己的準備交易；changeComparison 不傳 signal，仍由獨立佇列完成保存。
  if (!activeTakeId) return;
  const take = state.data.takes.find(t => t.id === activeTakeId);
  if (!take || take.referenceVideoId !== currentVideoId) throw new Error('比較配對已失聯，請重新開啟。');
  if (take.referenceStartMs !== value.startMs || take.referenceEndMs !== value.endMs || take.rate !== value.rate) {
    let savedTake;
    // take 沒有 revision；另建紀錄才能讓已輸出的影片仍保有原本的時間意義。
    await saveData(data => { savedTake = addComparison(data, value, take.cameraAssetId); }, undefined, signal);
    activeTakeId = savedTake.id; renderLibrary(); return;
  }
  await saveData(data => {
    const row = data.recipes.find(r => r.takeId === activeTakeId);
    if (row.offsetMs !== value.offsetMs || row.referenceMirror !== value.referenceMirror || row.selfMirror !== value.selfMirror) {
      Object.assign(row, { offsetMs: value.offsetMs, referenceMirror: value.referenceMirror, selfMirror: value.selfMirror, revision: row.revision + 1 });
    }
  }, undefined, signal);
}
/** @param {Blob} blob @param {number} durationMs @param {import('./types').OverlayPresentation} [presentation] */
async function persistExport(blob, durationMs, presentation) {
  const row = state.data.recipes.find(r => r.takeId === activeTakeId), assetId = crypto.randomUUID();
  if (!row) throw new Error('找不到比較配方。');
  await saveData(data => {
    data.assets.push({ id: assetId, kind: 'vs', byteLength: blob.size, mimeType: blob.type, durationMs, mediaIncluded: false, state: 'ready', storageKind: 'indexeddb' });
    data.exports.push({ id: crypto.randomUUID(), recipeId: row.id, recipeRevision: row.revision, assetId, mimeType: blob.type, state: 'ready', createdAt: new Date().toISOString(), ...(presentation ? { presentation } : {}) });
  }, { id: assetId, blob });
  outputAssetId = assetId;
}
function openTake(take, signal) { return withTakeLock(take.id, () => openTakeUnlocked(take, signal)); }
async function openTakeUnlocked(take, signal) {
  if (!referenceDurationMs) throw new Error('請先重連示範影片，再開啟自拍。');
  if (takeBlob && activeTakeId !== take.id && !confirm('請先下載目前自拍。開啟另一段後，已保存的舊 take 仍保留，確定繼續？')) return;
  const row = state.data.recipes.find(r => r.takeId === take.id);
  if (!row) throw new Error('找不到此自拍的比較配方，沒有變更原畫面。');
  // 已持有同一 take 的恢復鎖，才可把無 owner 的工作狀態改成中斷。
  if (take.state === 'recording') await markStoppedTake(take, 'interrupted');
  releaseCamera();
  let blob = sessionMedia.get(take.cameraAssetId) || await readMedia(take.cameraAssetId);
  const recovered = !blob;
  if (!blob) {
    try { blob = await recoverChunks(take.cameraAssetId); }
    catch {
      existingMode = true;
      $('start').value = String(take.referenceStartMs / 1000); $('end').value = String(take.referenceEndMs / 1000); $('rate').value = String(take.rate);
      $('offset').value = String(row.offsetMs / 1000); $('reference-mirror').checked = row.referenceMirror; $('self-mirror').checked = row.selfMirror;
      selfDurationMs = 0; activeTakeId = null; takeBlob = null; resetComparisonScrub(); clearAutoSyncUndo(true);
      self.removeAttribute('src'); self.load();
      pendingTakeId = take.id;
      // 缺片提示會引導使用者操作右側「選擇練習影片」；必須先退出單片隱藏模式，否則右卡仍看不見。
      if (document.body.hasAttribute('data-preparation-mode')) setPreparationMode(false);
      status('自拍原片缺少或暫存片段不完整；原有筆記與錄影片段都保留。請用右邊「選擇練習影片」載入另存原片，預覽後確認連結。'); return;
    }
  }
  const durationMs = await loadCandidate(blob, self, 'self', signal, async () => {
    if (!recovered) return;
    // 中斷 MP4 可能只剩檔頭，loadeddata／尺寸仍可成功；真正呈現影格後才能保存並清 chunks。
    if (!self.requestVideoFrameCallback) throw new Error('此瀏覽器無法確認恢復片段的影格；錄影片段與舊原片都保留，請改用受測 Chrome。');
    const waiting = new AbortController(), cancel = () => waiting.abort(signal?.reason);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try { await Promise.all([presentedFrame(self, waiting.signal), self.play()]); }
    finally { self.pause(); waiting.abort(); signal?.removeEventListener('abort', cancel); }
    await seek(self, 0, signal);
  });
  // 原片讀回成功才一起切換配方與下載；壞檔或取消不得把另一段設定寫進舊 take。
  download('take-download', blob, 'dance-self'); existingMode = true;
  selfDurationMs = durationMs; takeBlob = blob; activeTakeId = take.id; resetComparisonScrub();
  // 從準備模式直接開啟已存比較／練習時，同步離開單片隱藏模式以顯示右側播放器，保留未存準備草稿。
  if (document.body.hasAttribute('data-preparation-mode')) setPreparationMode(false);
  pendingTakeId = null; $('confirm-take').hidden = true;
  $('start').value = String(take.referenceStartMs / 1000); $('end').value = String(take.referenceEndMs / 1000); $('rate').value = String(take.rate);
  $('offset').value = String(row.offsetMs / 1000); $('reference-mirror').checked = row.referenceMirror; $('self-mirror').checked = row.selfMirror;
  const interrupted = recovered || take.state !== 'ready';
  // 只有從 chunks 組回的原片需要落盤；外部 File 與已存中斷片段不能因狀態標籤被自動複製。
  if (recovered) await finalizeTake(take, blob, selfDurationMs, true);
  clearAutoSyncUndo(true);
  updateIntersection(); draw(recipe()); status(interrupted ? '已取回可播放的中斷片段，仍標示中斷；請檢查長度並下載原片。' : '自拍與校正配方已取回。原片可另外下載。');
}
$('confirm-take').addEventListener('click', () => operation(async signal => {
  const take = state.data.takes.find(t => t.id === pendingTakeId);
  if (!take || take.referenceVideoId !== currentVideoId || !takeBlob || !selfDurationMs) throw new Error('請先載入要重連的自拍原片。');
  await withTakeLock(take.id, async () => {
    // 人工確認只重新連結，不把外部原片當新錄影自動複製，也不改掉原配方。
    if (takeBlob.size !== state.data.assets.find(a => a.id === take.cameraAssetId)?.byteLength && !confirm('此檔與原片大小不同。請確認內容與時間對齊，仍要連結？')) return;
    const value = { ...recipe(), selfDurationMs }; comparison(value);
    // 人工選回的原片一律只連結；即使原紀錄是中斷，也要另按保存才可建立瀏覽器副本。
    sessionMedia.set(take.cameraAssetId, takeBlob); activeTakeId = take.id; pendingTakeId = null; $('confirm-take').hidden = true;
    await openTakeUnlocked(take, signal);
  });
}));
async function openVideoNotes(id, signal) {
  if (keepMarkerDraft() || keepPreparationFormDraft(id)) return;
  const video = state.data.videos.find(v => v.id === id); if (!video) throw new Error('請先選一份影片筆記。');
  releaseCamera(); reference.pause(); currentVideoId = id; pendingLinkId = null; pendingTakeId = null; $('confirm-take').hidden = true; selfDurationMs = 0; activeTakeId = null; takeBlob = null; resetComparisonScrub(); clearAutoSyncUndo(true);
  $('video-title').value = video.title; $('confirm-link').hidden = true; clearMarkerEditor(); clearClipTrimResult();
  const asset = state.data.assets.find(a => a.videoId === id && a.kind === 'reference');
  const blob = asset && (sessionMedia.get(asset.id) || await readMedia(asset.id));
  referenceDurationMs = 0; currentReferenceFile = null;
  if (blob) {
    referenceDurationMs = await load(reference, urlFor('reference', blob), signal); currentReferenceFile = blob; download('reference-download', blob, 'dance-reference'); updateAudioStatus();
    status('已開啟此瀏覽器保存的示範及筆記。');
  } else {
    const previous = urls.get('reference'); if (previous) URL.revokeObjectURL(previous); urls.delete('reference');
    reference.removeAttribute('src'); reference.load(); pendingLinkId = id;
    status('筆記仍在，示範尚未連結。請選片、預覽後確認；不會依同名自動配對。');
  }
  // 重開筆記與新選片使用相同預設；指定 take 仍由 openTakeUnlocked 還原原配方。
  // 重連短片必須能練完整的實際媒體；舊筆記片長／超界標記仍保留，缺片時才顯示原筆記範圍。
  recallState = resetRecallLoop(recallState); renderRecallMask();
  $('start').value = '0'; $('end').value = String((referenceDurationMs || video.durationMs) / 1000); renderLibrary();
  return true;
}
$('open-library').addEventListener('click', () => operation(signal => openVideoNotes($('library').value, signal)));
$('confirm-link').addEventListener('click', () => operation(async signal => {
  if (!pendingLinkId || !referenceDurationMs) throw new Error('請先選取要預覽的示範影片。');
  const linkedId = pendingLinkId;
  const hadReferenceAsset = state.data.assets.some(a => a.videoId === linkedId && a.kind === 'reference');
  const previousVideoDurationMs = state.data.videos.find(v => v.id === linkedId)?.durationMs ?? 0;
  if (!hadReferenceAsset) {
    await saveData(data => {
      data.assets.push({ id: crypto.randomUUID(), videoId: linkedId, kind: 'reference', byteLength: currentReferenceFile.size, mimeType: currentReferenceFile.type, durationMs: referenceDurationMs, mediaIncluded: false });
      const targetVideo = data.videos.find(v => v.id === linkedId);
      // 練舞小卡或無原片分享在連結前沒有 reference asset，原 durationMs 僅為暫估下限；首次確認連結更長實片時同步更新為真實片長，避免無法在實片上新增後續標記。
      if (targetVideo && referenceDurationMs > targetVideo.durationMs) {
        targetVideo.durationMs = referenceDurationMs;
        targetVideo.revision += 1;
      }
    }, undefined, signal);
  }
  currentVideoId = pendingLinkId; pendingLinkId = null; $('confirm-link').hidden = true;
  const linkedAsset = state.data.assets.find(a => a.videoId === currentVideoId && a.kind === 'reference');
  if (!linkedAsset) throw new Error('找不到示範媒體記錄，請重新開啟筆記。');
  sessionMedia.set(linkedAsset.id, currentReferenceFile);
  // 先四捨五入至毫秒整數再比對，避免 IEEE 754 浮點誤差（如 2.007 * 1000 === 2007.0000000000002）誤判為超過原暫估片長。
  if (!hadReferenceAsset && previousVideoDurationMs > 0 && referenceDurationMs > previousVideoDurationMs && Math.round(Number($('end').value) * 1000) <= previousVideoDurationMs && !state.data.takes.some(t => t.referenceVideoId === linkedId)) {
    $('end').value = String(referenceDurationMs / 1000);
  }
  $('video-title').value = requireCurrentVideo().title; renderLibrary();
  status(referenceDurationMs < requireCurrentVideo().durationMs ? '影片已連結；此檔較短，超界標記保留並需要修復。' : '影片已連結，筆記與配方保持原有時間。');
}));
$('copy-reference').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('範例模式不會將合成示範片寫入本機資料庫；請先按「清除範例」。');
  if (!currentReferenceFile) throw new Error('請先連結示範影片。');
  if (currentReferenceFile.size > 200 * 1024 * 1024) throw new Error('副本初期限制 200 MiB；仍可選片練習並保存筆記。');
  const asset = state.data.assets.find(a => a.videoId === currentVideoId && a.kind === 'reference');
  if (!asset) throw new Error('示範媒體記錄不存在，請重新連結。');
  status('正在保存示範副本，失敗時筆記仍會保留。');
  // 停止也要取消副本交易，不能只停播放器後仍在背景寫入。
  await saveData(data => { const savedAsset = data.assets.find(a => a.id === asset.id); if (savedAsset) Object.assign(savedAsset, { state: 'ready', storageKind: 'indexeddb', byteLength: currentReferenceFile.size, mimeType: currentReferenceFile.type, durationMs: referenceDurationMs }); }, { id: asset.id, blob: currentReferenceFile }, signal); status('已保存本機示範副本；瀏覽器仍可能清除資料，請自行備份。');
}));
$('remove-copy').addEventListener('click', () => operation(async () => {
  if (demoActive) throw new Error('範例資料未寫入本機資料庫，請直接使用上方「清除範例」。');
  const asset = state.data.assets.find(a => a.videoId === currentVideoId && a.kind === 'reference');
  if (!asset) throw new Error('示範媒體記錄不存在，請重新連結。');
  await showDelete('copy', asset.id);
}));
$('save-title').addEventListener('click', () => operation(async signal => {
  const title = $('video-title').value.trim(); if (!title) throw new Error('請填寫影片標題。');
  await saveData(data => {
    const video = data.videos.find(v => v.id === currentVideoId);
    video.title = title; video.revision++;
    for (const [field, element] of /** @type {const} */ ([['teacher', 'video-teacher'], ['danceStyle', 'video-style'], ['recordedDate', 'video-date'], ['angleLabel', 'video-angle']])) {
      // 空白表示使用者清除分類；日期不從檔案時間或建立 take 的時間推測。
      const value = $(element).value.trim(); if (value) video[field] = value; else delete video[field];
    }
    const roleValue = $('video-role').value;
    if (roleValue === 'lead' || roleValue === 'follow' || roleValue === 'solo' || roleValue === 'unspecified') video.role = roleValue;
    else if (!roleValue) delete video.role;
    else throw new Error(`不支援的角色標籤：${Object.keys(videoRoles).join('／')}`);
  }, undefined, signal);
  // 寫回 trim 後的值，避免輸入欄位與已保存內容差一個空白而被誤判為未保存草稿。
  for (const element of /** @type {const} */ (['video-title', 'video-teacher', 'video-style', 'video-date', 'video-angle'])) {
    $(element).value = $(element).value.trim();
  }
  status('標題與課程分類已保存。');
}));
function clearMarkerEditor() {
  // 換片不能沿用舊標記 ID，否則存檔會把原筆記移到另一支影片。
  markerEditingId = null; markerVideoId = null; $('marker-form').reset(); $('marker-form').hidden = true;
}
function keepMarkerDraft() {
  if (beatDirty) { status('拍點尚未保存，請先保存或取消拍點編輯。'); return true; }
  if ($('marker-form').hidden) return false;
  // 不讓換片或另一個編輯入口靜默吃掉草稿；使用者可明確保存或取消。
  status('這份標記尚未保存，請先儲存或取消編輯。'); return true;
}
function keepPreparationFormDraft(targetVideoId = null) {
  if (!preparation?.formDirty()) return false;
  // 尚未載入任何影片時允許先選第一支示範片；一旦已有對應影片或待重連筆記，切換他片前必須先保存或取消目標草稿。
  const ownerId = preparation.formVideo?.() || currentVideoId || pendingLinkId;
  if (!ownerId || (targetVideoId && targetVideoId === ownerId)) return false;
  status('準備練舞的新目標草稿尚未保存，請先保存或取消目標草稿，再切換示範影片。');
  if ($('preparation-panel')?.hidden) {
    focusControl($('open-preparation'));
  } else {
    const planEl = $('preparation-plan');
    if (planEl) planEl.open = true;
    focusControl($('preparation-name'));
  }
  return true;
}
function editMarker(marker, clickedMs = Math.round(reference.currentTime * 1000)) {
  if (keepMarkerDraft()) return;
  markerEditingId = marker?.id;
  markerVideoId = currentVideoId;
  $('marker-start').value = String((marker?.startMs ?? clickedMs) / 1000);
  $('marker-end').value = marker?.endMs === undefined ? '' : String(marker.endMs / 1000);
  $('marker-title').value = marker?.title || ''; $('marker-note').value = marker?.note || '';
  $('marker-move').value = marker?.moveId || '';
  $('marker-form').hidden = false; focusControl($('marker-title'));
}
$('mark').addEventListener('click', () => {
  // 在點擊事件內先取時間；後續打字、非同步保存或播放進度不能改寫它。
  const clickedMs = Math.round(reference.currentTime * 1000);
  if (!active && referenceDurationMs) editMarker(undefined, clickedMs);
});
$('cancel-marker').addEventListener('click', () => { clearMarkerEditor(); focusControl($('mark')); });
$('marker-form').addEventListener('submit', e => {
  e.preventDefault(); operation(async signal => {
    const video = requireCurrentVideo();
    if (markerVideoId !== video.id) throw new Error('這份草稿不屬於目前影片，請取消後重新開啟編輯。');
    if (!$('marker-start').value.trim()) throw new Error('請填寫標記起點。');
    const startMs = Math.round(Number($('marker-start').value) * 1000), endMs = $('marker-end').value === '' ? undefined : Math.round(Number($('marker-end').value) * 1000);
    validateMarkerRange(startMs, endMs, Math.min(video.durationMs, referenceDurationMs || video.durationMs));
    const title = $('marker-title').value.trim(); if (!title) throw new Error('請填寫標記標題。');
    status('正在保存時間標記…');
    /** @type {import('./types').Marker} */
    const row = { id: markerEditingId || crypto.randomUUID(), videoId: markerVideoId, startMs, ...(endMs === undefined ? {} : { endMs }), title, note: $('marker-note').value, revision: 1, ...($('marker-move').value ? { moveId: $('marker-move').value } : {}) };
    await saveData(data => {
      const index = data.markers.findIndex(m => m.id === row.id);
      // 即使殘留編輯事件晚到，也不允許跨影片更新既有標記。
      if (markerEditingId && data.markers[index]?.videoId !== row.videoId) throw new Error('這份標記已不屬於目前影片，請重新開啟編輯。');
      if (index < 0) data.markers.push(row); else { row.revision = data.markers[index].revision + 1; data.markers[index] = row; }
    }, undefined, signal);
    clearMarkerEditor(); focusControl($('mark')); status('時間標記已保存；點「跳到這裡」即可回看。');
  });
});
function downloadBackup() {
  $('media-inventory').open = true;
  // 即使在範例模式觸發救援備份（#storage-backup），也必須匯出真實個人資料快照而非合成範例；typeof 守衛同時相容獨立 VM 備份單元測試。
  const targetState = typeof demoActive === 'boolean' && demoActive && typeof savedUserState === 'object' && savedUserState ? savedUserState : state;
  const data = validateBackup({ ...targetState.data, exportedAt: new Date().toISOString() });
  // 匯入上限按實際 UTF-8 bytes 計算；額外縮排會讓接近上限的合法筆記無法還原。
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = urlFor('backup', blob); a.download = 'notes.dance-stamp.json'; a.click();
  status(storageUnconfirmed() ? '已交給瀏覽器另存本頁最後確認的筆記；不含未保存的表單草稿或影片。請確認下載完成，並另存原片與 VS。' : '筆記與配方備份已下載，不含影片。請另存示範、自拍與 VS。');
}
// 救援備份只讀記憶體，刻意繞過已封鎖的操作佇列；不把未確認的交易結果合進備份。
$('backup').addEventListener('click', () => {
  if (demoActive) { status('目前為內建範例模式；為避免範例紀錄混入個人備份，請先按「清除範例」再下載筆記備份。'); return; }
  if (storageUnconfirmed()) downloadBackup(); else operation(async () => downloadBackup());
});
$('storage-backup').addEventListener('click', downloadBackup);
$('storage-reopen').addEventListener('click', () => {
  if (confirm('請先確認筆記、原片與 VS 已下載完成。未保存的表單草稿不會自動帶回。要重新開啟同一頁讀回保存結果嗎？')) location.reload();
});
$('share-notes').addEventListener('click', () => operation(async () => {
  if (demoActive) { status('目前為內建範例模式，請先按「清除範例」再分享個人筆記。'); return; }
  if (keepMarkerDraft()) return;
  invalidateShare(); $('share-items').replaceChildren();
  for (const input of $('share-fields').querySelectorAll('input')) input.checked = false;
  const names = videoLabels(state.data.videos);
  for (const video of state.data.videos) {
    const group = document.createElement('fieldset'), legend = document.createElement('legend'); legend.textContent = names.get(video.id) || video.title; group.append(legend);
    shareChoice(group, 'videos', video.id, '只含這份影片筆記的標題與媒體描述（不含全部標記）');
    for (const marker of state.data.markers.filter(m => m.videoId === video.id).sort((a, b) => a.startMs - b.startMs)) shareChoice(group, 'markers', marker.id, `${(marker.startMs / 1000).toFixed(3)} 秒 · ${marker.title}`);
    for (const take of state.data.takes.filter(t => t.referenceVideoId === video.id)) {
      shareChoice(group, 'takes', take.id, `加入練習配方 ${take.referenceStartMs / 1000}–${take.referenceEndMs / 1000} 秒／${take.rate}×（自己原片另傳）`);
      for (const artifact of state.data.exports.filter(e => state.data.recipes.some(r => r.id === e.recipeId && r.takeId === take.id))) shareChoice(group, 'exports', artifact.id, '加入 VS 描述與所需練習配方（VS 檔另傳）');
    }
    $('share-items').append(group);
  }
  $('share-dialog').showModal(); $('share-cancel').focus();
}));
for (const id of /** @type {const} */ (['share-items', 'share-fields'])) $(id).addEventListener('change', invalidateShare);
$('share-preview').addEventListener('click', () => operation(async () => {
  invalidateShare();
  const selected = table => [...$('share-items').querySelectorAll('input:checked')].filter(input => /** @type {HTMLInputElement} */ (input).dataset.table === table).map(input => /** @type {HTMLInputElement} */ (input).value);
  const fields = [...$('share-fields').querySelectorAll('input:checked')].map(input => /** @type {HTMLInputElement} */ (input).value);
  const data = createShare(state.data, { videoIds: selected('videos'), markerIds: selected('markers'), takeIds: selected('takes'), exportIds: selected('exports'), fields });
  const content = JSON.stringify(data, null, 2), file = new File([content], 'shared-notes.dance-stamp.json', { type: 'application/json' });
  // 驗證實際下載的 UTF-8 大小，避免縮排後超限而產生自己也無法匯入的分享檔。
  if (file.size > 10 * 1024 * 1024) throw new Error('分享檔超過 10 MiB，請減少選取的片段或正文。');
  shareDraft = { file, revision: state.revision }; $('share-content').textContent = content;
  const line = text => { const p = document.createElement('p'); p.textContent = text; $('share-readable').append(p); };
  // 人先看得懂實際會傳的文字，再提供完整 JSON；兩份預覽都從同一個已篩選物件產生。
  const shareStateLabels = { ready: '完成', interrupted: '中斷', failed: '失敗', recording: '錄影中' };
  for (const video of data.videos) {
    line('影片筆記：' + video.title);
    if (video.teacher !== undefined) line('老師：' + video.teacher);
    if (video.danceStyle !== undefined) line('舞風：' + video.danceStyle);
    if (video.recordedDate !== undefined) line('拍攝日期：' + video.recordedDate);
    for (const marker of data.markers.filter(m => m.videoId === video.id)) line(`${marker.startMs / 1000}${marker.endMs === undefined ? '' : '–' + marker.endMs / 1000} 秒 · ${marker.title}\n${fields.includes('note') ? marker.note : '（不含筆記正文）'}`);
    // 練習與 VS 描述也列在白話預覽，避免使用者不展開原始 JSON 就漏核對時間範圍、對齊與疊影參數。
    for (const take of data.takes.filter(t => t.referenceVideoId === video.id)) {
      line(`練習：${take.referenceStartMs / 1000}–${take.referenceEndMs / 1000} 秒／${take.rate}×（狀態：${shareStateLabels[take.state] || take.state}，原片另傳）`);
      for (const recipe of data.recipes.filter(r => r.takeId === take.id)) {
        line(`配方：對齊偏移 ${recipe.offsetMs} ms、老師${recipe.referenceMirror ? '鏡像' : '原向'}、自己${recipe.selfMirror ? '鏡像' : '原向'}`);
        for (const artifact of data.exports.filter(e => e.recipeId === recipe.id)) {
          const layout = artifact.presentation?.layout === 'overlay' ? `、疊影透明度 ${artifact.presentation.opacity}` : '';
          line(`VS 描述：${artifact.mimeType}（狀態：${shareStateLabels[artifact.state] || artifact.state}${layout}，VS 檔另傳）`);
        }
      }
    }
  }
  for (const asset of data.assets) if (asset.originalName !== undefined) line('原檔名：' + asset.originalName);
  const allowed = [...$('share-fields').querySelectorAll('label')].filter(label => label.querySelector('input')?.checked).map(label => label.textContent);
  $('share-summary').textContent = `筆記檔預覽：${data.videos.length} 份影片筆記、${data.markers.length} 個標記、${data.takes.length} 份練習、${data.exports.length} 份 VS 描述；${file.size} bytes，不含影片。額外欄位：${allowed.length ? allowed.join('、') : '無'}。`;
  try { $('share-system').hidden = !(typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })); } catch { $('share-system').hidden = true; }
}));
$('share-download').addEventListener('click', () => operation(async () => {
  if (!shareDraft || shareDraft.revision !== state.revision) {
    invalidateShare();
    // modal 開啟時底層 #status 被遮住，同步在 #share-summary 提示才能立即看到並重預覽。
    $('share-summary').textContent = '內容已變更，請重新預覽。';
    throw new Error('內容已變更，請重新預覽。');
  }
  try {
    const a = document.createElement('a'); a.href = urlFor('share-notes', shareDraft.file); a.download = shareDraft.file.name; a.click();
    $('share-summary').textContent = '已交給瀏覽器下載筆記檔；請確認下載完成，再自行傳送。沒有確認對方接收結果。';
  } catch (error) {
    $('share-summary').textContent = '下載未完成，原資料保留；請重試或改用其他傳送途徑。';
    throw error;
  }
}));
$('share-system').addEventListener('click', async () => {
  if (active || shareSending || !shareDraft) return;
  if (shareDraft.revision !== state.revision) {
    // 防止版本變動後按鈕靜默無反應且留下舊預覽，清掉草稿並要求重新預覽。
    invalidateShare();
    $('share-summary').textContent = '內容已變更，請重新預覽。';
    return;
  }
  const draft = shareDraft;
  shareSending = true; updateControls();
  try {
    // 必須在明確點按當下交給系統，不能先 await 儲存而失去瀏覽器的使用者啟動資格。
    await navigator.share({ files: [draft.file] });
    if (shareDraft === draft) $('share-summary').textContent = '已交給系統分享；無法確認對方是否下載或匯入。仍可下載此檔。';
  } catch (error) {
    if (shareDraft === draft) $('share-summary').textContent = error instanceof Error && error.name === 'AbortError' ? '已取消系統分享，原資料保留；仍可下載。' : '系統分享未完成，原資料保留；請改用下載筆記檔。';
  } finally { shareSending = false; updateControls(); }
});
$('share-cancel').addEventListener('click', closeShareDialog);
$('share-dialog').addEventListener('cancel', e => { e.preventDefault(); closeShareDialog(); });
$('restore').addEventListener('change', () => operation(async signal => {
  if (demoActive) { $('restore').value = ''; throw new Error('目前為內建範例模式，請先按「清除範例」再匯入個人備份。'); }
  const file = $('restore').files?.[0]; $('restore').value = ''; if (!file) return;
  if (file.size > MAX_BACKUP_BYTES + EMPTY_PREPARATIONS_ENVELOPE_BYTES) throw new Error('備份超過 10 MiB。');
  releaseCamera();
  const revision = state.revision, incoming = parseBackup(await file.text());
  const plan = await planBackupImport(state.data, incoming, signal); signal.throwIfAborted();
  importDraft = { plan, revision };
  $('import-title').textContent = incoming.kind === 'share' ? '匯入分享筆記預覽（重建 ID）' : '還原筆記預覽';
  $('import-content').textContent = JSON.stringify(incoming, null, 2);
  $('import-summary').textContent = `將新增 ${plan.additions.videos} 份影片筆記、${plan.additions.markers} 個標記、${plan.additions.moves} 個動作、${plan.additions.takes} 個練習、${plan.additions.recipes} 個配方、${plan.additions.exports} 個 VS 描述、${plan.additions.preparations} 份準備／收尾。已存在 ${plan.skipped} 筆。${plan.conflicts.length ? `有 ${plan.conflicts.length} 處內容衝突，會為衝突與相關項目另存副本，原資料不變。` : plan.differentSource ? '這是另一個來源，將分開匯入，不與本機同名資料混合。' : ''}`;

  const count = kind => incoming.assets.filter(a => a.kind === kind).length;
  $('import-media').textContent = `JSON 不含影片：示範 ${count('reference')}、自己 ${count('take')}、VS ${count('vs')} 份描述。確認後請核對保存清單，缺片須另外選取並預覽確認。`;
  $('import-media').textContent += (incoming.kind === 'share' ? ' 分享筆記涵蓋影片：' : ' 備份影片：') + incoming.videos.slice(0, 10).map(v => v.title).join('、') + (incoming.videos.length > 10 ? `等 ${incoming.videos.length} 份。` : '。');
  $('import-confirm').textContent = !plan.added ? '完成，沒有新資料' : plan.conflicts.length ? '另存衝突副本' : '確認匯入';
  $('import-dialog').showModal(); $('import-cancel').focus();
}));
$('import-confirm').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('目前為內建範例模式，請先按「清除範例」再匯入個人備份。');
  const draft = importDraft; if (!draft) return;
  if (state.revision !== draft.revision) throw new Error('預覽後資料已改變，請取消後重新選擇備份。');
  if (draft.plan.added) { state = await commitUserLibrary(draft.plan.data, draft.revision, undefined, signal); renderLibrary(); }
  closeImportDialog(false); $('media-inventory').open = true;
  status(draft.plan.added ? '筆記與配方已原子匯入，原資料保留。請另存或重新連結清單中的影片。' : '這份備份內容已在本機，沒有新增或覆寫資料。');
}));
$('import-cancel').addEventListener('click', () => closeImportDialog());
$('import-dialog').addEventListener('cancel', e => { e.preventDefault(); closeImportDialog(); });
$('refresh-media').addEventListener('click', () => operation(refreshMediaInventory));
$('relink-cancel').addEventListener('click', () => closeMediaDialog());
$('media-dialog').addEventListener('cancel', e => { e.preventDefault(); closeMediaDialog(); });
$('relink-checked').addEventListener('change', updateControls);
$('relink-file').addEventListener('change', () => operation(async signal => {
  const selected = $('relink-file').files?.[0]; $('relink-file').value = ''; if (!selected || !relinkDraft) return;
  const old = relinkDraft.candidate, video = $('relink-preview');
  try {
    const file = await normalizedVideo(selected), durationMs = await loadCandidate(file, video, 'relink-preview', signal);
    await mediaAction(video, 'timeupdate', () => video.play(), signal);
    while (video.currentTime <= 0 && !video.ended) await event(video, 'timeupdate', signal);
    video.pause(); await seek(video, 0, signal); signal.throwIfAborted();
    if (!relinkDraft) throw new DOMException('已取消', 'AbortError');
    $('relink-checked').checked = false;
    const asset = state.data.assets.find(a => a.id === relinkDraft.assetId);
    if (!asset) throw new Error('媒體描述已失聯，沒有變更原資料。');
    // 比較原片必須涵蓋已存 B；裁切候選可以預覽，但不能悄悄綁成完整老師原片。
    const blocked = asset.kind === 'reference' && state.data.takes.some(t => t.referenceVideoId === asset.videoId && t.referenceEndMs > durationMs);
    relinkDraft.candidate = { file, durationMs, blocked };
    const mismatch = asset.byteLength !== file.size || asset.durationMs && asset.durationMs !== durationMs;
    $('relink-summary').textContent = `候選 ${(durationMs / 1000).toFixed(3)} 秒、${(file.size / 1048576).toFixed(2)} MiB。${blocked ? '原片短於既有比較結尾，不能連結；請改選完整老師原片。' : mismatch ? '與備份描述不同：請核對是否裁切／轉碼；舊時間與配方保留，超界處需修復。' : '請核對內容與標記位置，不能只憑檔名判斷。'}`;
  } catch (error) { if (old && $('media-dialog').open) await loadCandidate(old.file, video, 'relink-preview').catch(() => {}); throw error; }
  finally { video.pause(); }
}));
$('relink-confirm').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('範例資料未寫入本機資料庫，請直接使用上方「清除範例」。');
  const draft = relinkDraft, candidate = draft?.candidate;
  if (!draft || !candidate || candidate.blocked || !$('relink-checked').checked) throw new Error('請先選片、實播預覽並確認。');
  if (state.revision !== draft.revision || await getAvailableMedia(draft.assetId)) throw new Error('此片資料已改變，原片保留；請取消後重新檢查清單。');
  const copy = $('relink-save').checked;
  if (copy && candidate.file.size > 200 * 1024 * 1024) throw new Error('副本初期限 200 MiB；取消勾選仍可只在本次連結。');
  await saveData(data => {
    const asset = data.assets.find(a => a.id === draft.assetId); if (!asset) throw new Error('媒體描述已失聯，原資料保留。');
    Object.assign(asset, { byteLength: candidate.file.size, mimeType: linkedMime(asset.mimeType, candidate.file), durationMs: candidate.durationMs, state: copy ? 'ready' : 'session-only', storageKind: copy ? 'indexeddb' : 'session' });
    if (asset.kind === 'vs') for (const artifact of data.exports.filter(e => e.assetId === asset.id)) artifact.mimeType = linkedMime(artifact.mimeType, candidate.file);
  }, copy ? { id: draft.assetId, blob: candidate.file } : undefined, signal);
  sessionMedia.set(draft.assetId, candidate.file); closeMediaDialog(false); await refreshMediaInventory();
  status('影片已確認連結，原比較畫面與配方保留。可另存影片，或從對應筆記開啟。');
}));
function clearPracticeWatch() {
  practiceToken++;
  // frame ID 只屬於原 API；暫停時也清理，避免沒有新影格而永遠掛住的 callback。
  if (practiceFrame !== undefined) {
    if (practiceFrameUsesVideo) reference.cancelVideoFrameCallback(practiceFrame);
    else cancelAnimationFrame(practiceFrame);
  }
  practiceFrame = undefined;
}
function cancelRampRestAudio() {
  const cancel = rampRestCancel;
  rampRestCancel = null;
  if (cancel) cancel();
}
/** @param {{ close?: boolean }} [options] */
function stopRampCueAudio({ close = false } = {}) {
  cancelRampRestAudio();
  if (close && rampCueAudio) {
    // 先摘除參考再 close，避免關閉期間另一道 async 啟動誤關新的 AudioContext。
    const ctx = rampCueAudio;
    rampCueAudio = undefined;
    ctx.close().catch(() => {});
  } else if (!close && rampCueAudio) {
    rampCueAudio.suspend().catch(() => {});
  }
}
function snapshotRampRestRemaining() {
  if (rampState?.phase !== 'resting' || !rampRestClock) return;
  const elapsedMs = rampRestClock.mode === 'audio' && rampCueAudio?.state === 'running'
    ? Math.max(0, (rampCueAudio.currentTime - rampRestClock.startSec) * 1000)
    : Math.max(0, rampRestClock.totalMs - (rampRestClock.deadlineMs - performance.now()));
  const remainingMs = Math.max(0, rampRestClock.totalMs - elapsedMs);
  rampState = transitionTempoRamp(rampState, { type: 'REST_TICK', remainingMs });
}
function readRampInput() {
  const bpm = state ? currentVideo()?.beatGrid?.bpm : undefined;
  return {
    bpm,
    input: {
      startRate: $('ramp-start').value,
      targetRate: $('ramp-target').value,
      mode: $('ramp-mode').value,
      step: $('ramp-step').value,
      rounds: $('ramp-rounds').value,
      restMode: $('ramp-rest-mode').value,
      restBeats: $('ramp-rest-beats').value,
      restSeconds: $('ramp-rest-seconds').value,
    },
  };
}
function syncRampModeFields() {
  const byStep = $('ramp-mode').value === 'step';
  $('ramp-step-label').hidden = !byStep;
  $('ramp-rounds-label').hidden = byStep;
  const byBeats = $('ramp-rest-mode').value === 'beats';
  $('ramp-rest-beats-label').hidden = !byBeats;
  $('ramp-rest-seconds-label').hidden = byBeats;
}
function renderRampPlan() {
  syncRampModeFields();
  if (!$('ramp-enabled').checked) return;
  const { input, bpm } = readRampInput();
  try {
    const config = validateTempoRampConfig(input, { bpm });
    const schedule = buildTempoRampSchedule(config);
    let hint = formatTempoRampPlan(config, schedule);
    if (config.restMode === 'beats' && schedule.length > 1) {
      const sampleSec = (config.restBeats * 60) / (config.bpm ?? 120) / schedule[1];
      hint += `（下一輪首次約 ${sampleSec.toFixed(1)} 秒）`;
    } else if (config.restMode === 'seconds' && bpm) {
      hint += ` · 已保存 ${bpm} BPM，可切換拍數倒數`;
    }
    $('ramp-plan').textContent = hint;
    if (!rampState || rampState.phase === 'idle') {
      rampState = createTempoRampState(input, { bpm });
      renderRampUI();
    }
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    $('ramp-plan').textContent = error.message;
    // 設定驗證失敗且尚未鎖定播放時，同步清掉舊狀態並重繪，避免殘留已完成／已停止進度。
    if (!rampOwnsPlayback()) {
      rampState = null;
      renderRampUI();
    }
  }
}
function renderRampUI() {
  const enabled = $('ramp-enabled').checked;
  $('ramp-config').hidden = !enabled;
  const locked = rampOwnsPlayback();
  for (const id of /** @type {const} */ (['ramp-enabled', 'ramp-start', 'ramp-target', 'ramp-mode', 'ramp-step', 'ramp-rounds', 'ramp-rest-mode', 'ramp-rest-beats', 'ramp-rest-seconds', 'practice-rate'])) {
    $(id).disabled = locked;
  }
  if (!enabled) return;
  if (!rampState) {
    rampLastStatus = '請先確認上方爬坡設定。';
    rampLastCountdown = '';
    $('ramp-status').textContent = rampLastStatus;
    $('ramp-countdown').hidden = true;
    $('ramp-progress').max = 1;
    $('ramp-progress').value = 0;
    $('ramp-start-btn').textContent = '開始爬坡';
    $('ramp-pause-btn').hidden = true;
    $('ramp-stop-btn').hidden = true;
    return;
  }
  const view = describeTempoRampState(rampState);
  // 只在輪次或階段文字真的改變時寫入 live region，避免倒數更新洗版干擾讀屏器。
  if (view.status !== rampLastStatus) {
    $('ramp-status').textContent = view.status;
    rampLastStatus = view.status;
  }
  if (view.countdown !== rampLastCountdown) {
    $('ramp-countdown').textContent = view.countdown;
    $('ramp-countdown').hidden = !view.countdown;
    rampLastCountdown = view.countdown;
  }
  $('ramp-progress').max = Math.max(1, view.progressMax);
  $('ramp-progress').value = view.progressValue;
  const phase = rampState.phase;
  $('ramp-start-btn').textContent = phase === 'idle' ? '開始爬坡' : phase === 'completed' || phase === 'cancelled' ? '重新開始' : '重跑';
  $('ramp-pause-btn').hidden = phase !== 'playing' && phase !== 'resting' && phase !== 'paused';
  $('ramp-pause-btn').textContent = phase === 'paused' ? '繼續' : '暫停';
  $('ramp-stop-btn').hidden = phase !== 'playing' && phase !== 'resting' && phase !== 'paused';
}
function stopRampInternal(resetToIdle) {
  stopRampCueAudio({ close: false });
  // 停止爬坡時同步清空排隊語音，避免爬坡結束後仍有舊提示繼續朗讀。
  if (typeof voiceCue !== 'undefined' && !suppressStopPracticeVoiceCancel) voiceCue.cancel();
  // 輪間倒數時 reference 已是 paused，再次 pause() 不會觸發 pause 事件，需主動暫停非 operation 持有的主音訊圖。
  if (!active && audio?.state === 'running') audio.suspend().catch(() => {});
  rampRestClock = null;
  rampAdvancing = false;
  rampNeedsRewind = false;
  if (rampState) {
    if (resetToIdle) rampState = transitionTempoRamp(rampState, { type: 'RESET' });
    else if (rampState.phase === 'playing' || rampState.phase === 'resting' || rampState.phase === 'paused') {
      rampState = transitionTempoRamp(rampState, { type: 'CANCEL' });
    }
  }
  renderRampUI();
}
function currentRecallView() {
  const grid = state && currentVideo()?.beatGrid;
  // 與拍號顯示同樣取整到毫秒，避免畫面秒數、拍號與後半八拍遮罩切換點不一致。
  const sourceMs = Math.round(reference.currentTime * 1000);
  return evaluateRecallMask(recallState, {
    sourceMs,
    beatGrid: grid,
    paused: reference.paused,
    looping,
    // 錄影（beginTake）、匯出 VS 與比較播放皆持有 active 鎖；期間自動隔離遮罩避免誤導或影響操作。
    suspended: !!active,
  });
}
let recallWasFullscreen = false;
function syncRecallMediaGuards() {
  const guardMedia = recallState.mode !== 'off' && !active;
  // 盲練開啟時阻擋單一影片的子母畫面與原生全螢幕，避免布幕被留在原頁面而露出示範畫面。
  if ('disablePictureInPicture' in reference && reference.disablePictureInPicture !== guardMedia) reference.disablePictureInPicture = guardMedia;
  if (guardMedia) {
    if (reference.getAttribute('controlslist') !== 'nofullscreen') reference.setAttribute('controlslist', 'nofullscreen');
  } else if (reference.hasAttribute('controlslist')) {
    reference.removeAttribute('controlslist');
  }
  if (guardMedia && document.pictureInPictureElement === reference) {
    document.exitPictureInPicture().catch(() => {});
    status('盲練遮罩開啟中已離開子母畫面，以免遮罩失效；若需子母畫面請先關閉盲練遮罩。');
  }
  if (guardMedia && document.fullscreenElement === reference) {
    document.exitFullscreen().catch(() => {});
    status('已離開單一影片全螢幕，請改用「全螢幕盲練（含遮罩）」以免遮罩失效。');
  }
  const stage = $('reference-stage'), fsButton = $('recall-fullscreen');
  // 切換關閉盲練、進入錄影／匯出或刪除示範片時退出容器全螢幕，避免殘留無控制出口的全螢幕層。
  if ((!guardMedia || !referenceDurationMs) && document.fullscreenElement === stage) {
    document.exitFullscreen().catch(() => {});
  }
  const isStageFullscreen = document.fullscreenElement === stage;
  const canStageFullscreen = !!document.fullscreenEnabled && typeof stage.requestFullscreen === 'function';
  fsButton.hidden = !guardMedia || !referenceDurationMs || !canStageFullscreen;
  fsButton.textContent = isStageFullscreen ? '離開全螢幕盲練' : '全螢幕盲練（含遮罩）';
  // 全螢幕後容器外的 #recall-fullscreen 不可見，須把焦點移入容器內；
  // 無遮罩／暫停時退回容器本體而非退出鈕，避免按空白鍵誤退出全螢幕。
  if (isStageFullscreen && !recallWasFullscreen) {
    const focusTarget = !$('reference-recall-curtain').hidden
      ? $('reference-recall-reveal')
      : !$('recall-fs-peek').hidden
        ? $('recall-fs-peek')
        : stage;
    focusTarget.focus();
  } else if (!isStageFullscreen && recallWasFullscreen && !fsButton.hidden) {
    fsButton.focus();
  }
  recallWasFullscreen = isStageFullscreen;
}
function renderRecallMask() {
  let view = currentRecallView();
  // 離開可揭曉區間（如進入下一組八拍前 4 拍、缺拍點回退或輪替示範輪）即清掉 peeking，確保下次盲練照常遮罩。
  if (recallState.peeking && !view.canPeek) {
    recallState = setRecallPeek(recallState, false);
    view = currentRecallView();
  }
  for (const button of $('recall-controls').querySelectorAll('button[data-recall-mode]')) {
    button.setAttribute('aria-pressed', String(button.getAttribute('data-recall-mode') === view.mode));
  }
  const showRef = view.masked && referenceDurationMs > 0;
  const showPractice = showRef && !$('practice-canvas').hidden;
  const subText = view.beatText || (view.mode === 'alternate' ? `第 ${view.round} 輪 · 盲練抽考` : '盲練抽考中');
  const cueKey = `${view.bigCue}|${subText}`;
  if (cueKey !== lastRecallCue) {
    lastRecallCue = cueKey;
    $('reference-recall-cue').textContent = view.bigCue;
    $('reference-recall-sub').textContent = subText;
    $('practice-recall-cue').textContent = view.bigCue;
    $('practice-recall-sub').textContent = subText;
  }
  $('reference-recall-curtain').hidden = !showRef;
  $('practice-recall-curtain').hidden = !showPractice;
  const peekButton = $('recall-peek');
  peekButton.hidden = !view.canPeek || !referenceDurationMs;
  peekButton.setAttribute('aria-pressed', String(recallState.peeking));
  peekButton.textContent = recallState.peeking ? '重新遮住畫面' : '暫時揭開畫面';
  const fsPeekButton = $('recall-fs-peek');
  fsPeekButton.hidden = peekButton.hidden;
  fsPeekButton.setAttribute('aria-pressed', String(recallState.peeking));
  fsPeekButton.textContent = peekButton.textContent;
  // 先更新布幕與切換鈕 hidden 再同步全螢幕守衛與焦點，避免讀到上一影格的顯示狀態。
  syncRecallMediaGuards();
  const stage = $('reference-stage');
  if (document.fullscreenElement === stage && ((document.activeElement === $('reference-recall-reveal') && !showRef) || (document.activeElement === fsPeekButton && fsPeekButton.hidden))) {
    stage.focus();
  }
  // 僅在狀態原因或文案變化時更新 aria-live，避免影格迴圈連續洗版讀屏器。
  if (view.reason !== lastRecallReason || view.label !== lastRecallStatus) {
    lastRecallReason = view.reason;
    lastRecallStatus = view.label;
    $('recall-status').textContent = view.label;
  }
}
function toggleRecallPeekUI(moveFocus = false) {
  if (active || recallState.mode === 'off' || reference.paused) return;
  // 僅於目前確實處於可揭曉盲練狀態時切換，防止前 4 拍或示範輪誤觸空白鍵提前解除後續遮罩。
  if (!currentRecallView().canPeek) return;
  recallState = toggleRecallPeek(recallState);
  renderRecallMask();
  // 點擊布幕揭曉後布幕會隱藏；全螢幕時把焦點留在容器內可見切換鈕或容器本體，避免誤聚焦退出鈕或掉回 body。
  if (moveFocus) {
    if (document.fullscreenElement === $('reference-stage')) {
      (!$('recall-fs-peek').hidden ? $('recall-fs-peek') : $('reference-stage')).focus();
    } else if (!$('recall-peek').hidden) {
      $('recall-peek').focus();
    }
  }
}
function beatGuideBlocked() {
  return (typeof storageUnconfirmed === 'function' && storageUnconfirmed()) || !!reference.seeking || beatGuideWaiting;
}
function beatGuideGrid() {
  return state && referenceDurationMs ? currentVideo()?.beatGrid : undefined;
}
function refreshBeatGuideStatus(message) {
  if (message) { $('beat-guide-status').textContent = message; return; }
  // 儲存狀態未確認時控制項已被鎖定，狀態列須如實提示暫停並保持 VM 抽測相容。
  if (typeof storageUnconfirmed === 'function' && storageUnconfirmed()) {
    // 未勾選時控制項僅被鎖定而非中斷播放，文字須如實區分以免誤導使用者。
    $('beat-guide-status').textContent = $('beat-guide').checked
      ? '儲存狀態尚未確認，已暫停微弱拍點引導並鎖定控制。'
      : '儲存狀態尚未確認，已鎖定微弱拍點引導控制。';
    return;
  }
  if (!$('beat-guide').checked) {
    $('beat-guide-status').textContent = '預設關閉。依已保存的 BPM 與第一拍於練習播放時發出輕量拍點（不混入錄影與匯出音軌）。';
    return;
  }
  const grid = beatGuideGrid();
  if (!grid) {
    $('beat-guide-status').textContent = '尚未設定 BPM 與第一拍，保存後播放即可聽見微弱拍點。';
    return;
  }
  if (active) {
    $('beat-guide-status').textContent = '錄影／匯出期間暫停微弱拍點引導，不混入成品音軌。';
    return;
  }
  if (reference.paused) {
    $('beat-guide-status').textContent = `已開啟微弱拍點引導（${grid.bpm} BPM，On1）；播放老師影片後將依第一拍發聲。`;
    return;
  }
  $('beat-guide-status').textContent = beatGuideTimer && beatGuideAudio?.state === 'running'
    ? `微弱拍點引導播放中（${grid.bpm} BPM，${reference.playbackRate}×，On1，僅監聽不錄製）。`
    : `微弱拍點引導尚未啟動（${grid.bpm} BPM，On1）；請再次播放影片重試。`;
}
function clearBeatGuideQueue() {
  clearInterval(beatGuideTimer); beatGuideTimer = 0;
  for (const stopHit of beatGuideStops) stopHit();
  beatGuideStops.clear();
  beatGuideLastIndex = -1;
}
/** @param {{ close?: boolean, message?: string }} [options] */
function stopBeatGuide({ close = true, message } = {}) {
  beatGuideToken++;
  beatGuideWaiting = false;
  clearBeatGuideQueue();
  if (close && beatGuideAudio) {
    // 先摘除參考再 close，避免關閉期間另一道 async 啟動誤關新的 AudioContext。
    const ctx = beatGuideAudio;
    beatGuideAudio = undefined;
    ctx.close().catch(() => {});
  } else if (!close && beatGuideAudio) {
    beatGuideAudio.suspend().catch(() => {});
  }
  refreshBeatGuideStatus(message);
}
function scheduleBeatGuideTick(ctx) {
  const grid = beatGuideGrid();
  const storageLocked = typeof storageUnconfirmed === 'function' && storageUnconfirmed();
  if (!grid || !$('beat-guide').checked || active || storageLocked || reference.seeking || beatGuideWaiting || reference.paused || document.hidden || ctx.state !== 'running') {
    if (beatGuideWaiting && grid && $('beat-guide').checked && !active && !storageLocked && !reference.seeking && !reference.paused && !document.hidden) {
      // 緩衝等待期間僅清佇列，不可清掉 beatGuideWaiting 或 suspend，以免 playing 無法自動恢復。
      clearBeatGuideQueue();
      refreshBeatGuideStatus();
      return false;
    }
    // 影片仍在播放但音訊系統中斷時給明確訊息，避免 stopBeatGuide() 後誤顯示「播放中」。
    const interrupted = grid && $('beat-guide').checked && !active && !storageLocked && !reference.seeking && !beatGuideWaiting && !reference.paused && !document.hidden && ctx.state !== 'running';
    stopBeatGuide({
      close: !$('beat-guide').checked,
      message: interrupted ? '微弱拍點引導已中斷（音訊暫停），請重新播放影片重試。' : undefined,
    });
    return false;
  }
  const rate = reference.playbackRate || 1;
  const sourceMs = reference.currentTime * 1000;
  // 單次最多預排 4 拍，避免高速 BPM 或主執行緒卡頓時一口氣塞入過多音訊節點。
  for (let step = 0; step < 4; step++) {
    const next = beatGuideNextEvent(grid, sourceMs, rate, beatGuideLastIndex, 'on1');
    if (!next || next.delaySeconds > 0.12) break;
    const at = ctx.currentTime + next.delaySeconds;
    const stopHit = scheduleGuideBeat(ctx, at, next.meta, 0.06);
    beatGuideStops.add(stopHit);
    const cleanupMs = Math.max(80, Math.round((next.delaySeconds + 0.12) * 1000));
    window.setTimeout(() => beatGuideStops.delete(stopHit), cleanupMs);
    beatGuideLastIndex = next.index;
  }
  return true;
}
function resetBeatGuideSchedule() {
  clearBeatGuideQueue();
  if (!$('beat-guide').checked || active || beatGuideBlocked() || reference.paused || document.hidden) { refreshBeatGuideStatus(); return; }
  if (beatGuideAudio?.state !== 'running') { void startBeatGuide(); return; }
  const ctx = beatGuideAudio;
  // 若首輪 tick 已觸發自停，不要再掛上多餘的 interval。
  if (!scheduleBeatGuideTick(ctx)) return;
  beatGuideTimer = window.setInterval(() => { scheduleBeatGuideTick(ctx); }, 25);
  refreshBeatGuideStatus();
}
function warmBeatGuideAudio() {
  try {
    if (!beatGuideAudio || beatGuideAudio.state === 'closed') beatGuideAudio = new AudioContext();
    const ctx = beatGuideAudio;
    // 趁使用者勾選手勢同步解鎖同一個 AudioContext；立即掛上 catch，避免早退路徑觸發未捕捉的 rejection。
    const resuming = ctx.resume();
    resuming.catch(() => {});
    if (!active && !beatGuideBlocked() && !reference.paused && beatGuideGrid() && !document.hidden) {
      void startBeatGuide(ctx, resuming);
      return;
    }
    clearBeatGuideQueue();
    refreshBeatGuideStatus();
    resuming.then(() => {
      if (beatGuideAudio === ctx && (active || beatGuideBlocked() || reference.paused || !beatGuideGrid() || document.hidden)) {
        ctx.suspend().catch(() => {});
      }
    }).catch(() => {
      // 暫停暖機時若 resume() 失敗也要即時告知，避免狀態列仍誤寫「播放老師影片後將發聲」。
      if (beatGuideAudio === ctx && $('beat-guide').checked) {
        refreshBeatGuideStatus('無法啟動微弱拍點引導，請確認瀏覽器允許聲音後重試。');
      }
    });
  } catch {
    stopBeatGuide({ close: true });
    refreshBeatGuideStatus('無法啟動微弱拍點引導，請確認瀏覽器允許聲音後重試。');
  }
}
/** @param {AudioContext} [preparedCtx] @param {Promise<void>} [preparedResume] */
async function startBeatGuide(preparedCtx, preparedResume) {
  if (!$('beat-guide').checked) {
    stopBeatGuide({ close: true }); return;
  }
  const storageLocked = typeof storageUnconfirmed === 'function' && storageUnconfirmed();
  if (active || beatGuideBlocked() || !beatGuideGrid() || reference.paused || document.hidden) {
    if (beatGuideWaiting && !active && !storageLocked && !reference.seeking && beatGuideGrid() && !reference.paused && !document.hidden) {
      // 緩衝等待期間若又收到 play/reset，只取消舊啟動並清佇列，避免誤清 beatGuideWaiting 造成後續啞音。
      beatGuideToken++;
      clearBeatGuideQueue();
      refreshBeatGuideStatus();
    } else {
      stopBeatGuide({ close: false });
    }
    return;
  }
  const token = ++beatGuideToken;
  try {
    if (!beatGuideAudio || beatGuideAudio.state === 'closed') beatGuideAudio = new AudioContext();
    const ctx = preparedCtx && beatGuideAudio === preparedCtx && preparedCtx.state !== 'closed' ? preparedCtx : beatGuideAudio;
    // 沿用暖機手勢建立的 resume Promise，避免重複呼叫 ctx.resume()。
    await (preparedCtx === ctx && preparedResume ? preparedResume : ctx.resume());
    // 等待 resume 期間若儲存鎖定、跳轉或緩衝等待，必須立刻擋下不可偷排拍點；僅非緩衝阻擋才掛起音訊，避免短暫緩衝反覆 suspend/resume。
    if (token !== beatGuideToken || !$('beat-guide').checked || active || beatGuideBlocked() || !beatGuideGrid() || reference.paused || document.hidden || beatGuideAudio !== ctx) {
      if (token === beatGuideToken && beatGuideAudio === ctx && !beatGuideWaiting && (beatGuideBlocked() || active || reference.paused || document.hidden)) stopBeatGuide({ close: false });
      return;
    }
    if (ctx.state !== 'running') { refreshBeatGuideStatus('音訊尚未啟動，請再次播放影片重試。'); return; }
    clearBeatGuideQueue();
    if (!scheduleBeatGuideTick(ctx)) return;
    beatGuideTimer = window.setInterval(() => { scheduleBeatGuideTick(ctx); }, 25);
    refreshBeatGuideStatus();
  } catch {
    if (token === beatGuideToken) {
      stopBeatGuide({ close: true });
      refreshBeatGuideStatus('無法啟動微弱拍點引導，請確認瀏覽器允許聲音後重試。');
    }
  }
}
function stopPractice() {
  // 停止練習時獨立遞增播放會話，與 watchPractice 內部更新的 practiceToken 分開，避免正常 resume 被誤判為取消。
  practicePlaybackSession++;
  practiceOnce = null;
  looping = false; practiceStarting = false; clearPracticeWatch(); practiceController?.abort(); practiceController = null; practiceSeek = null;
  const hadRamp = rampOwnsPlayback();
  stopRampInternal(false);
  // 停止爬坡後還原手動變速下拉的預設值，不讓爬坡尾端速度悄悄留著。
  if (hadRamp) applyPracticeSettings();
  recallState = setRecallPeek(recallState, false);
  if (typeof voiceCue !== 'undefined' && !suppressStopPracticeVoiceCancel) voiceCue.cancel();
  stopBeatGuide({ close: !$('beat-guide').checked });
  reference.pause(); $('loop').textContent = '開始 A–B 循環'; $('demo-loop').textContent = 'A–B 循環第 1 組八拍'; renderRecallMask(); updateStopControl();
}
function applyReferenceRate(rate) {
  // 媒體操作暫用錄影速度，結束後還給練習選項；load 與原生播放也沿用同一預設。
  reference.defaultPlaybackRate = rate; reference.playbackRate = rate;
  if ('preservesPitch' in reference) {
    reference.preservesPitch = true;
    $('pitch-status').textContent = '已啟用瀏覽器音高保持；實際聽感依瀏覽器而定。';
  } else $('pitch-status').textContent = '此瀏覽器未提供音高保持，變速時聲音可能變調。';
  if (!active && !reference.paused && $('beat-guide').checked) resetBeatGuideSchedule();
  else if (!active) refreshBeatGuideStatus();
}
function applyPracticeSettings() {
  applyReferenceRate(Number($('practice-rate').value));
}
function drawPractice() {
  renderBeatPosition();
  renderRecallMask();
  if (!$('practice-mirror').checked || reference.readyState < 2) return;
  const c = $('practice-canvas'), ctx = drawingContext(c), rect = contain(reference.videoWidth, reference.videoHeight, c.width, c.height);
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); ctx.save(); ctx.translate(c.width, 0); ctx.scale(-1, 1); ctx.drawImage(reference, rect.x, rect.y, rect.width, rect.height); ctx.restore();
}
async function rewindPractice(seconds, signal, advanceLoop = false) {
  // 同一 owner 的 tick 與 ended 可能同時抵達尾端，直接共用進行中的 seek；
  // 若是新的重播請求接管，須先等舊 seek 收尾再依新 signal 執行，不能直接回傳會被取消的舊 promise。
  if (practiceSeek?.signal === signal) return practiceSeek.promise;
  if (practiceSeek) {
    await practiceSeek.promise.catch(() => {});
    signal.throwIfAborted();
  }
  const pending = (async () => {
    if (reference.seeking) await mediaAction(reference, 'seeked', () => {}, signal);
    const shouldSeek = !(Math.abs(reference.currentTime - seconds) < 0.001 && reference.readyState >= 2)
      && Number.isFinite(seconds) && seconds >= 0 && reference.readyState >= 1;
    signal?.throwIfAborted();
    // 獨立記錄程式發起的跳轉目標，避免暫停先清掉 practiceSeek 後，晚到的 seeking 事件被誤判為手動跳轉。
    if (shouldSeek) practiceSeekTarget = seconds;
    try {
      await seek(reference, seconds, signal);
    } catch (error) {
      // 尚未實際觸發原生 seeking 就失敗時清掉標記；若已開始 seeking 卻被取消等待，則留給 seeking 事件消費。
      if (!reference.seeking && practiceSeekTarget === seconds) practiceSeekTarget = null;
      throw error;
    }
    // 只在實際回捲完成且仍處於 A–B 循環時推進輪次，避免中止或 tick／ended 雙重計數。
    if (advanceLoop && looping && !active && !signal.aborted) {
      recallState = advanceRecallLoop(recallState);
      renderRecallMask();
      voiceCue.announceLoop('repeat', recallState.loopIndex + 1);
    }
  })();
  const entry = { signal, promise: pending };
  practiceSeek = entry;
  try { await pending; } finally { if (practiceSeek === entry) practiceSeek = null; }
}
async function playLoopFromA(controller, advanceLoop = false) {
  practiceStarting = true; updateStopControl();
  try {
    const { a } = practiceOnce || practiceRange(); reference.pause();
    await rewindPractice(a, controller.signal, advanceLoop); controller.signal.throwIfAborted();
    applyPracticeSettings();
    // 開始就持有可取消的 owner；晚到的 seek／play 不能在使用者停止後重新啟動。
    await mediaAction(reference, 'playing', () => reference.play(), controller.signal);
    controller.signal.throwIfAborted();
    if (controller === practiceController && !reference.paused) watchPractice();
  } finally { if (controller === practiceController) practiceStarting = false; }
}
function practiceRange() {
  return parsePracticeRange($('start').value, $('end').value, referenceDurationMs);
}
async function playRampRound(controller, seekToA = true) {
  practiceStarting = true; updateStopControl();
  try {
    if (rampState?.phase !== 'playing') return;
    const { a } = practiceRange();
    if (seekToA) {
      // 記錄回捲尚未完成，若啟動途中被暫停，續播時會補完回到 A 的定位。
      rampNeedsRewind = true;
      reference.pause();
      await rewindPractice(a, controller.signal);
      controller.signal.throwIfAborted();
      if (controller === practiceController) rampNeedsRewind = false;
    }
    applyReferenceRate(rampState.currentRate);
    renderRampUI();
    await mediaAction(reference, 'playing', () => reference.play(), controller.signal);
    controller.signal.throwIfAborted();
    if (controller === practiceController && !reference.paused) watchPractice();
  } finally {
    if (controller === practiceController) { practiceStarting = false; updateStopControl(); }
  }
}
async function runRampRest(controller) {
  if (rampState?.phase !== 'resting') return;
  const totalMs = Math.max(0, rampState.restRemainingMs);
  if (totalMs <= 0) {
    rampState = transitionTempoRamp(rampState, { type: 'REST_TICK', remainingMs: 0 });
    await playRampRound(controller, true);
    return;
  }
  /** @type {{ mode: 'audio' | 'clock', startSec: number, deadlineMs: number, totalMs: number }} */
  let clock = { mode: 'clock', startSec: 0, deadlineMs: performance.now() + totalMs, totalMs };
  if (rampState.restBeatTotal > 0) {
    const { beats, firstCueDelayMs } = planRestBeatCues(totalMs, rampState.restBeatIntervalMs, rampState.restBeatTotal);
    if (beats > 0) {
      /** @type {AudioContext | undefined} */
      let cueCtx;
      const unlockCue = async () => {
        if (!rampCueAudio || rampCueAudio.state === 'closed') rampCueAudio = new AudioContext();
        cueCtx = rampCueAudio;
        await cueCtx.resume();
        if (cueCtx.state !== 'running') throw new Error('提示音音訊環境尚未啟動。');
      };
      const suspendIfIdle = () => {
        if (cueCtx && rampCueAudio === cueCtx && (active || rampState?.phase !== 'resting' || rampRestClock?.mode !== 'audio') && cueCtx.state === 'running') {
          cueCtx.suspend().catch(() => {});
        }
      };
      const readiness = await unlockAudioForRest(unlockCue, {
        signal: controller.signal,
        timeoutMs: 300,
        onLateUnlock: suspendIfIdle,
      });
      controller.signal.throwIfAborted();
      if (readiness === 'ready' && cueCtx && rampCueAudio === cueCtx) {
        try {
          const audioStart = cueCtx.currentTime + 0.05;
          // 重用 beats.js 既有監聽端提示音排程並對齊原拍格，確保倒數聲不進影片輸出音軌且拍間續數不失拍。
          rampRestCancel = scheduleCountIn(cueCtx, { beats, intervalMs: rampState.restBeatIntervalMs, durationMs: beats * rampState.restBeatIntervalMs }, audioStart + firstCueDelayMs / 1000);
          // 等完音訊解鎖再重算備援截止時間，避免慢速解鎖吞掉原本的休息倒數秒數。
          clock = { mode: 'audio', startSec: audioStart, deadlineMs: performance.now() + totalMs + 50, totalMs };
        } catch {
          suspendIfIdle();
          controller.signal.throwIfAborted();
          // 音訊未解鎖或被拒時退回純計時倒數，並重算截止時間避免休息階段直接跳過。
          clock = { mode: 'clock', startSec: 0, deadlineMs: performance.now() + totalMs, totalMs };
          status('無法播放拍點提示音，改以畫面倒數緩衝。');
        }
      } else {
        // 音訊解鎖逾時或被拒時直接切回視覺倒數，避免休息階段永遠卡住。
        clock = { mode: 'clock', startSec: 0, deadlineMs: performance.now() + totalMs, totalMs };
        status('無法播放拍點提示音，改以畫面倒數緩衝。');
      }
    }
  }
  rampRestClock = clock;
  renderRampUI();
  try {
    while (controller === practiceController && rampState?.phase === 'resting') {
      controller.signal.throwIfAborted();
      const cue = rampCueAudio;
      const elapsedMs = clock.mode === 'audio' && cue?.state === 'running'
        ? Math.max(0, (cue.currentTime - clock.startSec) * 1000)
        : Math.max(0, clock.totalMs - (clock.deadlineMs - performance.now()));
      const remainingMs = Math.max(0, clock.totalMs - elapsedMs);
      rampState = transitionTempoRamp(rampState, { type: 'REST_TICK', remainingMs });
      renderRampUI();
      if (rampState.phase === 'playing') break;
      await wait(50, controller.signal);
    }
  } finally {
    if (rampRestClock === clock) {
      // 倒數結束或中止時一併掛起獨立提示音環境，避免下一輪播放期間背景空轉。
      stopRampCueAudio({ close: false });
      rampRestClock = null;
    }
  }
  controller.signal.throwIfAborted();
  if (controller === practiceController && rampState?.phase === 'playing') {
    status(`進入第 ${rampState.roundIndex + 1}/${rampState.schedule.length} 輪 · ${formatRate(rampState.currentRate)}`);
    await playRampRound(controller, true);
  }
}
async function handleRampRoundEnded(controller) {
  // 以旗標擋下 tick 與 ended 同時抵達，避免單一輪次跳升兩段速度。
  if (rampAdvancing || controller !== practiceController || rampState?.phase !== 'playing') return;
  rampAdvancing = true;
  try {
    clearPracticeWatch();
    reference.pause();
    rampState = transitionTempoRamp(rampState, { type: 'ROUND_ENDED' });
    if (rampState.phase === 'completed') {
      // 須先清掉 rampAdvancing 再把 practiceController 歸零，否則 finally 判斷相等會失敗而永久吞掉 pause 事件。
      rampAdvancing = false;
      rampNeedsRewind = false;
      practiceController = null;
      applyPracticeSettings();
      // 自然播到片尾結束最後一輪時不會再觸發第二次 pause 事件，需主動掛起提示音環境。
      stopRampCueAudio({ close: false });
      renderRampUI();
      updateStopControl();
      status(`已完成全部 ${rampState.schedule.length} 輪爬坡練習，可按「重新開始」再練一次。`);
      return;
    }
    if (rampState.phase === 'playing') {
      renderRampUI();
      status(`進入第 ${rampState.roundIndex + 1}/${rampState.schedule.length} 輪 · ${formatRate(rampState.currentRate)}`);
      await playRampRound(controller, true);
      return;
    }
    if (rampState.phase === 'resting') {
      renderRampUI();
      const { a } = practiceRange();
      await rewindPractice(a, controller.signal);
      controller.signal.throwIfAborted();
      // 純秒數休息不使用拍點提示音，進入倒數前先掛起提示音環境避免背景空轉。
      if (rampState.restBeatTotal === 0) stopRampCueAudio({ close: false });
      // 狀態已轉為 resting（不會重複觸發 ROUND_ENDED），進入倒數前釋放旗標以免下一輪播放吃掉暫停事件。
      if (controller === practiceController) rampAdvancing = false;
      status(`休息緩衝後進入第 ${(rampState.nextRoundIndex ?? 0) + 1}/${rampState.schedule.length} 輪 · ${formatRate(rampState.nextRate ?? rampState.currentRate)}`);
      await runRampRest(controller);
    }
  } catch (caught) {
    if (controller !== practiceController) return;
    const error = caught instanceof Error ? caught : new Error(String(caught));
    stopPractice();
    if (error.name !== 'AbortError') status(error.message);
  } finally {
    if (controller === practiceController) rampAdvancing = false;
  }
}
async function startRamp() {
  if (active) return;
  let nextState;
  try {
    const { input, bpm } = readRampInput();
    nextState = createTempoRampState(input, { bpm });
    practiceRange();
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    status(error.message);
    $('ramp-plan').textContent = error.message;
    return;
  }
  // 先清掉既有單純 A–B 循環、單次起步區間或舊爬坡，確保練習模式互斥不打架。
  looping = false; practiceOnce = null; practiceStarting = false; clearPracticeWatch();
  cancelRampRestAudio(); rampRestClock = null; rampAdvancing = false; rampNeedsRewind = false;
  practiceController?.abort(); practiceSeek = null;
  $('loop').textContent = '開始 A–B 循環'; $('demo-loop').textContent = 'A–B 循環第 1 組八拍';
  const controller = new AbortController();
  practiceController = controller;
  rampState = transitionTempoRamp(nextState, { type: 'START' });
  // 拍數倒數模式於 Start 手勢同步堆疊暖機獨立提示音 AudioContext，絕不綁定 reference 的 MediaElementSource。
  if (nextState.config.restMode === 'beats' && nextState.schedule.length > 1) {
    try {
      if (!rampCueAudio || rampCueAudio.state === 'closed') rampCueAudio = new AudioContext();
      const ctx = rampCueAudio;
      ctx.resume().then(() => {
        if (rampCueAudio === ctx && (active || rampState?.phase !== 'resting' || rampRestClock?.mode !== 'audio')) {
          ctx.suspend().catch(() => {});
        }
      }).catch(() => {});
    } catch {
      stopRampCueAudio({ close: true });
    }
  }
  renderRampUI();
  updateStopControl();
  try {
    status(`開始爬坡練習：第 1/${rampState.schedule.length} 輪 · ${formatRate(rampState.currentRate)}`);
    await playRampRound(controller, true);
  } catch (caught) {
    if (controller !== practiceController) return;
    const error = caught instanceof Error ? caught : new Error(String(caught));
    stopPractice();
    if (error.name !== 'AbortError') status(error.message);
  }
}
function pauseRamp() {
  if (!rampState || (rampState.phase !== 'playing' && rampState.phase !== 'resting')) return;
  if (rampState.phase === 'resting') snapshotRampRestRemaining();
  stopRampCueAudio({ close: false });
  // 暫停爬坡時同步清空排隊語音，避免暫停後舊提示繼續播放。
  if (typeof voiceCue !== 'undefined') voiceCue.cancel();
  // 輪間倒數時 reference 已是 paused，再次 pause() 不會觸發 pause 事件，需主動暫停非 operation 持有的主音訊圖。
  if (!active && audio?.state === 'running') audio.suspend().catch(() => {});
  rampRestClock = null;
  rampAdvancing = false;
  clearPracticeWatch();
  practiceStarting = false;
  const previous = practiceController;
  practiceController = null;
  practiceSeek = null;
  previous?.abort();
  rampState = transitionTempoRamp(rampState, { type: 'PAUSE' });
  reference.pause();
  renderRampUI();
  updateStopControl();
  status('爬坡練習已暫停，可按「繼續」或「停止爬坡」。');
}
async function resumeRamp() {
  if (active || !rampState || rampState.phase !== 'paused') return;
  const controller = new AbortController();
  practiceController = controller;
  rampState = transitionTempoRamp(rampState, { type: 'RESUME' });
  renderRampUI();
  updateStopControl();
  try {
    if (rampState.phase === 'resting') {
      status(`繼續倒數緩衝，準備第 ${(rampState.nextRoundIndex ?? 0) + 1}/${rampState.schedule.length} 輪 · ${formatRate(rampState.nextRate ?? rampState.currentRate)}`);
      await runRampRest(controller);
    } else if (rampState.phase === 'playing') {
      status(`繼續第 ${rampState.roundIndex + 1}/${rampState.schedule.length} 輪 · ${formatRate(rampState.currentRate)}`);
      // 啟動途中的初始回捲若被中斷，續播時必須補完回到 A；正常輪中暫停則維持原位置。
      await playRampRound(controller, rampNeedsRewind);
    }
  } catch (caught) {
    if (controller !== practiceController) return;
    const error = caught instanceof Error ? caught : new Error(String(caught));
    stopPractice();
    if (error.name !== 'AbortError') status(error.message);
  }
}
function resetRamp() {
  if (active) return;
  // 重設爬坡時同步清掉殘留單次區間，避免後續練習誤用準備模式的 A–B。
  practiceOnce = null;
  looping = false; practiceStarting = false; clearPracticeWatch();
  stopRampCueAudio({ close: false });
  // 重設爬坡時同步清空排隊語音，避免重設後舊提示繼續播放。
  if (typeof voiceCue !== 'undefined') voiceCue.cancel();
  // 輪間倒數時 reference 已是 paused，再次 pause() 不會觸發 pause 事件，需主動暫停非 operation 持有的主音訊圖。
  if (!active && audio?.state === 'running') audio.suspend().catch(() => {});
  rampRestClock = null; rampAdvancing = false; rampNeedsRewind = false;
  practiceController?.abort(); practiceController = null; practiceSeek = null;
  reference.pause(); $('loop').textContent = '開始 A–B 循環'; $('demo-loop').textContent = 'A–B 循環第 1 組八拍';
  try {
    const { input, bpm } = readRampInput();
    rampState = createTempoRampState(input, { bpm });
  } catch {
    rampState = null;
  }
  applyPracticeSettings();
  renderRampPlan();
  renderRampUI();
  updateStopControl();
}
function watchPractice() {
  if (active) return;
  clearPracticeWatch(); practiceController ??= new AbortController();
  const token = practiceToken, owner = practiceController;
  const tick = async () => {
    if (token !== practiceToken) return;
    practiceFrame = undefined;
    if (active || reference.paused || document.hidden) return;
    drawPractice();
    if (rampState?.phase === 'playing' && !reference.seeking) {
      try {
        const { a, b } = practiceRange();
        if (reference.currentTime >= b) { void handleRampRoundEnded(owner); return; }
        if (reference.currentTime < a - 0.15) await rewindPractice(a, owner.signal);
      } catch (caught) {
        if (owner !== practiceController || token !== practiceToken) return;
        const error = caught instanceof Error ? caught : new Error(String(caught)); if (error.name !== 'AbortError') status(error.message); stopPractice(); return;
      }
    } else if (looping && !reference.seeking) {
      try {
        const { a, b } = practiceOnce || practiceRange();
        // 單次起步只停在 B，不推進盲練輪次，也不按播放結果寫入本人跟跳紀錄。
        if (practiceOnce && reference.currentTime >= b) { stopPractice(); return; }
        // 抵達 B 才算完成一輪盲練；若只是手動往回改 A，不能誤計為多跑一輪。
        if (reference.currentTime >= b) await rewindPractice(a, owner.signal, true);
        else if (reference.currentTime < a - 0.15) await rewindPractice(a, owner.signal, false);
      } catch (caught) {
        if (owner !== practiceController || token !== practiceToken) return;
        const error = caught instanceof Error ? caught : new Error(String(caught)); if (error.name !== 'AbortError') status(error.message); stopPractice(); return;
      }
    }
    if (token === practiceToken && owner === practiceController && !reference.paused) schedule();
  };
  const schedule = () => {
    practiceFrameUsesVideo = !!reference.requestVideoFrameCallback;
    practiceFrame = practiceFrameUsesVideo ? reference.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
  };
  schedule();
}
for (const button of $('recall-controls').querySelectorAll('button[data-recall-mode]')) {
  button.addEventListener('click', () => {
    if (active) return;
    recallState = setRecallMode(recallState, button.getAttribute('data-recall-mode'));
    renderRecallMask();
  });
}
$('recall-peek').addEventListener('click', () => toggleRecallPeekUI(false));
$('recall-fs-peek').addEventListener('click', () => toggleRecallPeekUI(false));
$('recall-fs-exit').addEventListener('click', () => {
  if (document.fullscreenElement === $('reference-stage')) document.exitFullscreen().catch(() => {});
});
$('recall-fullscreen').addEventListener('click', () => {
  if (active || recallState.mode === 'off' || !referenceDurationMs) return;
  const stage = $('reference-stage');
  if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
  else if (typeof stage.requestFullscreen === 'function') stage.requestFullscreen().catch(() => { status('瀏覽器未允許進入全螢幕盲練。'); });
});
reference.addEventListener('enterpictureinpicture', syncRecallMediaGuards);
document.addEventListener('fullscreenchange', syncRecallMediaGuards);
$('reference-recall-reveal').addEventListener('click', () => toggleRecallPeekUI(true));
$('practice-recall-reveal').addEventListener('click', () => toggleRecallPeekUI(true));
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.code !== 'Space' && event.key !== ' ') return;
  if (active || recallState.mode === 'off' || reference.paused || document.querySelector('dialog[open]')) return;
  // 不搶佔原生互動元件或影片控制列的空白鍵，避免與點擊布幕揭曉重複切換。
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('button, a, input, select, textarea, summary, video, [contenteditable="true"]')) return;
  // 前 4 拍或示範輪不允許預先切換暫時揭曉，也不吞掉非盲練時段的空白鍵。
  if (!currentRecallView().canPeek) return;
  event.preventDefault();
  toggleRecallPeekUI(false);
});
$('practice-rate').addEventListener('change', () => {
  if (!active && !rampOwnsPlayback()) {
    applyPracticeSettings();
    voiceCue.announceRate(Number($('practice-rate').value));
  }
});
$('practice-mirror').addEventListener('change', () => { $('practice-canvas').hidden = !$('practice-mirror').checked; if (!active) drawPractice(); });
$('beat-guide').addEventListener('change', () => {
  if ($('beat-guide').checked) warmBeatGuideAudio();
  else stopBeatGuide({ close: true });
});
$('ramp-enabled').addEventListener('change', () => {
  if (rampOwnsPlayback()) { $('ramp-enabled').checked = true; return; }
  if ($('ramp-enabled').checked) {
    renderRampPlan();
    renderRampUI();
  } else {
    rampState = null;
    rampLastStatus = '';
    rampLastCountdown = '';
    renderRampUI();
  }
});
for (const id of /** @type {const} */ (['ramp-start', 'ramp-target', 'ramp-mode', 'ramp-step', 'ramp-rounds', 'ramp-rest-mode', 'ramp-rest-beats', 'ramp-rest-seconds'])) {
  $(id).addEventListener('input', () => {
    if (rampOwnsPlayback()) return;
    if (rampState && rampState.phase !== 'idle') rampState = null;
    renderRampPlan();
  });
}
$('ramp-start-btn').addEventListener('click', () => { void startRamp(); });
$('ramp-pause-btn').addEventListener('click', () => { if (isRampPaused()) void resumeRamp(); else pauseRamp(); });
$('ramp-stop-btn').addEventListener('click', () => { stopPractice(); status('已停止爬坡練習；可按「重新開始」重跑或改回手動速度。'); });
$('ramp-reset-btn').addEventListener('click', () => { resetRamp(); status('已重設爬坡練習設定。'); });
reference.addEventListener('seeked', () => {
  if (!reference.seeking) practiceSeekTarget = null;
  if (!active) {
    drawPractice();
    if (!reference.paused && $('beat-guide').checked) resetBeatGuideSchedule();
  }
});
reference.addEventListener('ratechange', () => { if (!active && !reference.paused && $('beat-guide').checked) resetBeatGuideSchedule(); });
reference.addEventListener('timeupdate', () => { renderBeatPosition(); renderRecallMask(); });
reference.addEventListener('seeking', () => {
  // 跳轉開始時同步遞增 token，使尚未完成的 async resume() 無法在 seeked 之前補排拍點。
  if ($('beat-guide').checked) { beatGuideToken++; clearBeatGuideQueue(); }
  // 消費 rewindPractice() 發起的程式跳轉，防止暫停後才派發的 seeking 誤停爬坡。
  if (practiceSeekTarget !== null && Math.abs(reference.currentTime - practiceSeekTarget) < 0.05) {
    practiceSeekTarget = null;
    return;
  }
  if (!active && !practiceSeek && (looping || isRampRunning() || isRampPaused())) {
    const wasRamp = rampOwnsPlayback();
    stopPractice();
    status(wasRamp ? '已手動跳轉並停止爬坡練習；可按「重新開始」從第 1 輪開始。' : '已手動跳轉並停止 A–B；重新開始會從 A 校正。');
  }
});
reference.addEventListener('waiting', () => {
  // 媒體緩衝暫停推進時清掉預排拍點並使待決啟動失效，避免緩衝期間多敲一聲。
  beatGuideWaiting = true;
  if ($('beat-guide').checked) { beatGuideToken++; clearBeatGuideQueue(); }
});
reference.addEventListener('playing', () => {
  if (!beatGuideWaiting) return;
  beatGuideWaiting = false;
  if (!active && !reference.paused && $('beat-guide').checked) resetBeatGuideSchedule();
});
$('set-a').addEventListener('click', () => { if (!active && !selfDurationMs) $('start').value = reference.currentTime.toFixed(3); else status('錄後來源片段固定，請先重新選片再改 A。'); });
$('set-b').addEventListener('click', () => { if (!active && !selfDurationMs) $('end').value = reference.currentTime.toFixed(3); else status('錄後來源片段固定，請先重新選片再改 B。'); });
async function startPracticeLoop(restartMessage = 'A–B 循環練習中。') {
  if (active || storageUnconfirmed()) {
    return { ok: false, message: '目前正在處理其他操作或保存未確認，無法重播 A–B。' };
  }
  // 單純 A–B 循環與自動爬坡互斥，先釋放舊爬坡狀態以免互相改速。
  if (rampOwnsPlayback()) stopRampInternal(false);
  practicePlaybackSession++;
  // 同步清掉單次起步區間與舊回捲 Promise，避免手勢重播 A–B 或爬坡切回時被殘留的 practiceOnce／已取消 seek 劫持。
  practiceOnce = null;
  clearPracticeWatch(); practiceController?.abort(); practiceSeek = null;
  const controller = new AbortController(); practiceController = controller;
  recallState = resetRecallLoop(recallState);
  // 同時更新主循環鈕與內建範例導覽列鈕，避免由不同入口觸發時兩處文字不同步。
  looping = true; $('loop').textContent = '停止 A–B 循環'; $('demo-loop').textContent = '停止 A–B 循環'; renderRecallMask();
  try {
    await playLoopFromA(controller);
    if (controller === practiceController) {
      status(restartMessage);
      voiceCue.announceLoop('start', 1);
      return { ok: true };
    }
    return { ok: false, aborted: true };
  } catch (caught) {
    if (controller !== practiceController) return { ok: false, aborted: true };
    const error = caught instanceof Error ? caught : new Error(String(caught));
    stopPractice();
    if (error.name !== 'AbortError') {
      status(error.message);
      return { ok: false, message: error.message };
    }
    return { ok: false, aborted: true };
  }
}
/** @param {'gesture' | 'manual'} source */
function togglePracticePlayback(source) {
  if (active || storageUnconfirmed()) {
    return { ok: false, message: '目前正在處理其他操作或保存未確認，無法切換播放。' };
  }
  if (!reference.paused || practiceStarting || isRampRunning()) {
    stopPractice();
    status(source === 'gesture' ? '已透過手勢遙控暫停播放。' : '已暫停播放。');
    return { ok: true };
  }
  if (!referenceDurationMs) {
    const message = '請先載入示範影片，再開始播放。';
    status(message);
    return { ok: false, message };
  }
  // watchPractice 會在 play 事件內呼叫 clearPracticeWatch() 遞增 practiceToken，不可拿來當取消旗標。
  const session = ++practicePlaybackSession;
  // 爬坡暫停續播時交由 play 事件依 rampState 決定速度，避免先被手動下拉覆寫閃跳。
  if (!isRampPaused()) applyPracticeSettings();
  return reference.play().then(() => {
    // 播放啟動可能晚於停止、切背景、再次重播或 prepareAudio 失敗；狀態已換輪時不得覆蓋既有提示。
    if (session !== practicePlaybackSession || active || storageUnconfirmed() || reference.paused) {
      return { ok: false, aborted: true };
    }
    status(source === 'gesture' ? '已透過手勢遙控繼續播放。' : '已繼續播放。');
    return { ok: true };
  }).catch(caught => {
    if (session !== practicePlaybackSession || active || storageUnconfirmed()) return { ok: false, aborted: true };
    const error = caught instanceof Error ? caught : new Error(String(caught));
    if (error.name !== 'AbortError') {
      status(error.message);
      return { ok: false, message: error.message };
    }
    return { ok: false, aborted: true };
  });
}
async function toggleLoop() {
  if (active) return;
  if (looping) { stopPractice(); return; }
  await startPracticeLoop('A–B 循環練習中。');
}
$('loop').addEventListener('click', toggleLoop);
// 只有使用者明確點擊開啟手勢遙控才會請求相機權限，避免頁面載入或切換設定時自動開鏡頭。
$('gesture-remote-toggle').addEventListener('click', () => {
  if (gestureRemote.isActive()) gestureRemote.disable('已關閉手勢遙控並釋放相機。');
  else gestureRemote.enable();
});
$('gesture-action-replay').addEventListener('click', () => gestureRemote.triggerManualAction('replay_loop'));
$('gesture-action-toggle').addEventListener('click', () => gestureRemote.triggerManualAction('toggle_playback'));
$('gesture-action-rate').addEventListener('click', () => gestureRemote.triggerManualAction('cycle_rate'));
for (const video of [reference, self, output]) video.addEventListener('error', () => {
  if (active) return;
  stop(); status('播放中斷，這個影片內容或格式無法繼續解碼。筆記與原片保留，可重新選片。');
});
reference.addEventListener('play', async () => {
  // 若先前的匯出收尾未實際派發 pause 事件，新一輪播放前清除旗標以免吃掉之後的手動暫停取消。
  ignoreExportPauseCue = false;
  if (active) return;
  try {
    // 使用者在爬坡暫停或休息倒數期間直接點原生 video 播放鍵時，恢復或取消爬坡以免倒數與手動播放重疊或控制項鎖死。
    if (rampState?.phase === 'resting') {
      practiceController?.abort();
      practiceController = null;
      practiceSeek = null;
      stopRampInternal(false);
      updateStopControl();
      status('已改由播放器直接播放，爬坡練習已停止。');
    } else if (rampState?.phase === 'paused') {
      if (rampState.pausedFrom === 'playing') {
        practiceController ??= new AbortController();
        rampNeedsRewind = false;
        rampState = transitionTempoRamp(rampState, { type: 'RESUME' });
        renderRampUI();
        updateStopControl();
      } else {
        stopRampInternal(false);
        updateStopControl();
        status('已改由播放器直接播放，爬坡練習已停止。');
      }
    }
    if (rampState?.phase === 'playing') applyReferenceRate(rampState.currentRate);
    else applyPracticeSettings();
    renderRecallMask();
    // 接過 Web Audio 的 video 不會自動回到原生出聲路徑；一般播放與循環都需恢復同一 context。
    if (audio) await prepareAudio();
    if (!active && !reference.paused) {
      renderRecallMask();
      watchPractice();
      if ($('beat-guide').checked) void startBeatGuide();
    }
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); reference.pause(); status(error.message); }
});
reference.addEventListener('pause', () => {
  // 消費匯出收尾呼叫 reference.pause() 所排程的原生 pause 事件；只略過這一次語音取消，不擋 stopPractice() 其餘清理。
  const fromExportPause = ignoreExportPauseCue;
  if (fromExportPause) ignoreExportPauseCue = false;
  if (!active && reference.paused && !practiceStarting) {
    // 輪間倒數、換輪回捲，或由 pauseRamp() 先轉 paused 後才排隊送達的 pause 事件，不可落入 stopPractice() 誤取消爬坡。
    if (rampState?.phase === 'resting' || rampState?.phase === 'paused' || rampAdvancing) {
      renderRecallMask();
      if (rampState?.phase === 'paused') {
        if (audio?.state === 'running') audio.suspend().catch(() => {});
        stopRampCueAudio({ close: false });
      }
      return;
    }
    if (rampState?.phase === 'playing') {
      // 自然播到片尾時瀏覽器會先派發 pause 再派發 ended，不可提前轉為 paused 而攔截自動換輪。
      if (reference.ended) { beatGuideWaiting = false; clearPracticeWatch(); clearBeatGuideQueue(); }
      else pauseRamp();
      renderRecallMask();
      return;
    }
    if (reference.ended && looping) { beatGuideWaiting = false; clearPracticeWatch(); clearBeatGuideQueue(); }
    else {
      suppressStopPracticeVoiceCancel = fromExportPause;
      try { stopPractice(); } finally { suppressStopPracticeVoiceCancel = false; }
    }
  }
  renderRecallMask();
  if (!active && reference.paused && !practiceStarting && !fromExportPause) voiceCue.cancel();
  // 練習暫停也要釋放音訊運算；倒數提示音與合成中的暫停由各自 owner 清理。
  if (!active && reference.paused && audio?.state === 'running' && rampState?.phase !== 'resting') audio.suspend().catch(() => {});
});
reference.addEventListener('ended', async () => {
  const owner = practiceController;
  // 先處理爬坡自動換輪，避免任何殘留的 practiceOnce 在片尾截斷爬坡流程。
  if (rampState?.phase === 'playing' && !active && owner) {
    void handleRampRoundEnded(owner);
    return;
  }
  if (practiceOnce && looping) { stopPractice(); return; }
  if (looping && !active && owner) {
    try { await playLoopFromA(owner, true); }
    catch { if (owner === practiceController) stopPractice(); }
  }
});
// ended 只保留上方可取消的循環 owner；重複掛舊 handler 會在停止後重新播放。
/** @param {() => void} change @param {((rate: number) => void) | undefined} [onRateCommitted] */
function changeComparison(change, onRateCommitted) {
  if (storageUnconfirmed()) { showStorageRecovery(); return; }
  if (active || pendingTakeId) return;
  // 按鈕程式化改值不會觸發 DOM change 事件，這裡一併清除過期的自動對齊摘要，並同步重設逐格時間快取與讀數。
  change(); resetComparisonScrub(); $('overlay-auto-align-status').textContent = ''; updateIntersection();
  if (!activeTakeId) {
    // 尚未配對自拍時不會執行 align()，直接播報目前選取的速度也不會被對齊暫停截斷。
    if (onRateCommitted) onRateCommitted(Number($('rate').value));
    return;
  }
  let value;
  try { value = recipe(); } catch { return; }
  const version = ++comparisonSaveVersion;
  // blur 先於按鈕 click；保存時若停用按鈕，使用者剛按的播放／匯出就會被吃掉。
  // 以同一佇列保存，媒體操作進來時等待佇列，既不漏點擊也不讓 revision 互撞。
  $('compare').setAttribute('aria-busy', 'true'); updateSourceTimelines(); status('正在保存比較設定…');
  const saving = comparisonSave.then(async () => {
    await saveCurrentRecipe(value);
    if (version === comparisonSaveVersion && !active) {
      await align(value, 0);
      // 讓對齊觸發的原生 pause 事件先排程完畢，再播報新倍速，避免剛念出就被切斷。
      if (onRateCommitted) await new Promise(resolve => setTimeout(resolve, 0));
    }
  });
  // 佇列只代表前次工作已結束；單次錯誤另行回報，不能阻擋備份、另存或恢復。
  // 匯出／預覽仍會重新保存目前配方，實際 quota／revision 檢查沒有被略過。
  comparisonSave = saving.catch(() => {});
  saving.then(() => {
    if (version !== comparisonSaveVersion) return;
    $('compare').setAttribute('aria-busy', 'false'); updateIntersection();
    if (!active) {
      status('比較設定已保存；原片與舊輸出仍保留。');
      if (onRateCommitted) onRateCommitted(value.rate);
    }
  }, error => {
    if (version !== comparisonSaveVersion) return;
    $('compare').setAttribute('aria-busy', 'false'); status(`${error.message} 原片與目前輸入仍保留。`);
    updateControls();
  });
}
for (const id of /** @type {const} */ (['start', 'end', 'rate', 'offset', 'reference-mirror', 'self-mirror'])) $(id).addEventListener('change', () => {
  if (id === 'offset') clearAutoSyncUndo(false);
  changeComparison(() => {}, id === 'rate' ? rate => voiceCue.announceRate(rate) : undefined);
});
for (const [id, target, video] of /** @type {const} */ ([['reference-start', 'start', reference], ['reference-end', 'end', reference], ['self-start', 'offset', self]])) $(id).addEventListener('click', () => {
  if (target === 'offset') clearAutoSyncUndo(false);
  else waveformTimeline.clearWaveform();
  const time = video.currentTime.toFixed(3);
  changeComparison(() => { $(target).value = time; });
});
for (const el of $('offset-controls').querySelectorAll('button')) el.addEventListener('click', () => {
  clearAutoSyncUndo(false);
  changeComparison(() => {
    $('offset').value = String((Math.round(Number($('offset').value) * 1000) + Number(el.dataset.offset)) / 1000);
  });
});
$('auto-sync').addEventListener('click', () => operation(async signal => {
  if (!currentReferenceFile || !takeBlob || !activeTakeId) throw new Error('請先載入示範與練習影片。');
  const value = recipe(), previousOffsetMs = value.offsetMs;
  // 先清除上一輪復原鈕，避免本輪取消或失敗後仍留著無效的舊按鈕。
  clearAutoSyncUndo(false);
  $('auto-sync-status').textContent = '正在分析兩片音軌節拍，請保持前景…';
  status('正在分析兩片音軌節拍，請保持前景；可隨時取消，原起點與影片保留。');
  let res;
  try {
    res = await autoSyncAudio({
      reference: currentReferenceFile,
      self: takeBlob,
      recipe: value,
      selfFocusMs: Math.round(self.currentTime * 1000),
      signal,
    });
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    // 取消或 Worker 異常不能污染原有 offset、IndexedDB 與已匯出的 VS；波形退回純刻度尺。
    waveformTimeline.clearWaveform();
    diagnostics.autoSync = { confident: false, reason: 'unsupported-or-cancelled', offsetMs: null };
    $('auto-sync-status').textContent = refusalMessage('unsupported-or-cancelled');
    throw error;
  }

  // 若 Worker 成功抽出老師音軌的輕量峰值視窗則即時繪製；無音軌或空波形時退回純刻度尺。
  if (res.diagnostics?.refWaveform) waveformTimeline.setWaveform(res.diagnostics.refWaveform);
  else waveformTimeline.clearWaveform();

  if (!res.confident || res.offsetMs === null) {
    diagnostics.autoSync = {
      confident: false,
      reason: res.reason ?? 'low-correlation',
      offsetMs: null,
      correlation: res.correlation,
      psr: res.psr,
      peakRatio: res.peakRatio,
      overlapMs: res.overlapMs,
      rate: res.rate,
      elapsedMs: res.diagnostics?.ownerElapsedMs,
    };
    const message = refusalMessage(res.reason);
    $('auto-sync-status').textContent = message;
    status(message);
    return;
  }

  let nextRange;
  try {
    nextRange = comparison({ ...value, offsetMs: res.offsetMs });
  } catch {
    nextRange = { durationMs: 0 };
  }
  if (!nextRange.durationMs || nextRange.durationMs <= 0) {
    diagnostics.autoSync = {
      confident: false,
      reason: 'empty-intersection',
      offsetMs: null,
      correlation: res.correlation,
      psr: res.psr,
      peakRatio: res.peakRatio,
      overlapMs: res.overlapMs,
      rate: res.rate,
      elapsedMs: res.diagnostics?.ownerElapsedMs,
    };
    const message = refusalMessage('empty-intersection');
    $('auto-sync-status').textContent = message;
    status(message);
    return;
  }

  const previousOffsetInput = $('offset').value;
  const previousScrubValue = $('scrub').value;
  const nextValue = recipe({ offsetMs: res.offsetMs });
  try {
    // 先對齊再寫入配方，最後同步更新輸入與 #scrub；任一非同步步驟失敗或取消都不會留下半套偏移與缺少復原鈕的狀態。
    await align(nextValue, 0, signal);
    await saveCurrentRecipe(nextValue, signal);
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    $('offset').value = previousOffsetInput;
    $('scrub').value = previousScrubValue;
    diagnostics.autoSync = { confident: false, reason: 'unsupported-or-cancelled', offsetMs: null };
    $('auto-sync-status').textContent = refusalMessage('unsupported-or-cancelled');
    updateIntersection();
    updateSourceTimelines();
    throw error;
  }

  // 僅透過既有配方與對齊介面預填建議偏移，不改動備份 Schema 或其他資料表；重設 #scrub 與比較時間快取為 0 與對齊起點一致。
  $('offset').value = (res.offsetMs / 1000).toFixed(3);
  if (typeof resetComparisonScrub === 'function') resetComparisonScrub();
  else $('scrub').value = '0';
  // 音軌自動對齊會改變時間配對並重設進度，同步清除先前的疊影對齊摘要避免顯示過期結果。
  $('overlay-auto-align-status').textContent = '';
  lastAutoSyncUndo = { takeId: activeTakeId, previousOffsetMs, appliedOffsetMs: res.offsetMs };
  diagnostics.autoSync = {
    confident: true,
    reason: null,
    offsetMs: res.offsetMs,
    correlation: res.correlation,
    psr: res.psr,
    peakRatio: res.peakRatio,
    overlapMs: res.overlapMs,
    rate: res.rate,
    elapsedMs: res.diagnostics?.ownerElapsedMs,
  };
  updateIntersection();
  updateSourceTimelines();
  const message = `已依音軌自動對齊起點為 ${(res.offsetMs / 1000).toFixed(3)} 秒（相關係數 ${res.correlation.toFixed(2)}）；可按播放確認，或點「還原原起點」及 ±10／50 毫秒微調。`;
  $('auto-sync-status').textContent = message;
  status(message);
}));
$('auto-sync-undo').addEventListener('click', () => {
  const undo = lastAutoSyncUndo;
  if (!undo || undo.takeId !== activeTakeId || active || pendingTakeId) return;
  clearAutoSyncUndo(false);
  changeComparison(() => {
    $('offset').value = (undo.previousOffsetMs / 1000).toFixed(3);
  });
  $('auto-sync-status').textContent = `已還原原起點為 ${(undo.previousOffsetMs / 1000).toFixed(3)} 秒。`;
});
$('copy-self').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('範例模式不會將合成練習片寫入本機資料庫；請先按「清除範例」。');
  const take = state.data.takes.find(t => t.id === activeTakeId), blob = takeBlob;
  if (!take || !blob) throw new Error('請先選取並連結我的影片。');
  if (blob.size > 200 * 1024 * 1024) throw new Error('副本初期限制 200 MiB；仍可當次比較，原片請自行保存。');
  await saveData(data => {
    const asset = data.assets.find(a => a.id === take.cameraAssetId);
    Object.assign(asset, { state: 'ready', storageKind: 'indexeddb', byteLength: blob.size, mimeType: blob.type, durationMs: selfDurationMs });
  }, { id: take.cameraAssetId, blob }, signal);
  status('已保存我的影片副本；JSON 仍不含影片，請另行下載備份。');
}));
function updateAudioMonitorUI() {
  const monitorState = audioMonitor.getState();
  $('monitor-mode').value = monitorState.mode;
  $('monitor-blend-controls').hidden = monitorState.mode !== 'blend';
  const refPct = Math.round(monitorState.blendReference * 100);
  const selfPct = Math.round(monitorState.blendSelf * 100);
  $('monitor-ref-gain').value = String(refPct);
  $('monitor-ref-gain-value').textContent = `${refPct}%`;
  $('monitor-self-gain').value = String(selfPct);
  $('monitor-self-gain-value').textContent = `${selfPct}%`;
  const plan = audioMonitor.plan({ exporting: exportingVs, practicing: false });
  $('monitor-status').textContent = formatMonitorControlStatus(plan);
  if (referenceDurationMs) updateAudioStatus();
}
function onMonitorChange() {
  audioMonitor.setState({
    mode: normalizeMonitorMode($('monitor-mode').value),
    blendReference: Number($('monitor-ref-gain').value) / 100,
    blendSelf: Number($('monitor-self-gain').value) / 100,
  });
  // 共同預覽播放中即時套用聲道與音量；待機只更新狀態，不提前建立 AudioContext。
  if (comparisonPlayback) audioMonitor.apply({ exporting: false, practicing: false });
  updateAudioMonitorUI();
}
$('monitor-mode').addEventListener('change', onMonitorChange);
$('monitor-ref-gain').addEventListener('input', onMonitorChange);
$('monitor-self-gain').addEventListener('input', onMonitorChange);
function updateAudioStatus() {
  // 有些瀏覽器不提供音軌資訊；未知時不冒稱有聲，最後仍須重播輸出確認。
  const video = /** @type {HTMLVideoElement & {audioTracks?: {length: number}, webkitAudioDecodedByteCount?: number, mozHasAudio?: boolean}} */ (reference);
  const hasAudio = video.audioTracks ? video.audioTracks.length > 0 : (video.webkitAudioDecodedByteCount ?? 0) > 0 ? true : video.mozHasAudio;
  const plan = audioMonitor.plan({ exporting: exportingVs, practicing: false });
  $('audio-status').textContent = formatReferenceAudioStatus(plan, hasAudio);
}
// 雲端沿用同一個取消／儲存鎖，避免下載套用期間與選片或合成互相覆寫。
const cloud = createCloudUI({
  operate: operation, busy: () => !!active || !!camera || storageUnconfirmed(), cancel: () => active?.abort(),
  revision: () => state.revision, media: getAvailableMedia,
  shareFiles: () => [...(outputBlob ? [{ id: 'vs', label: '上次完成的 VS 成品（請預覽核對）', blob: outputBlob }] : []), ...following.completed()],
  selection: async signal => {
    await saveCurrentRecipe(undefined, signal);
    return { data: state.data, revision: state.revision, videoId: currentVideoId, takeId: activeTakeId };
  },
  planImport: (data, signal) => planBackupImport(state.data, data, signal),
  applyImport: async (plan, revision, media, signal) => {
    if (demoActive) throw new Error('目前為內建範例模式，請先按「清除範例」再從雲端接續。');
    for (const { id } of media) Object.assign(plan.data.assets.find(a => a.id === id), { state: 'ready', storageKind: 'indexeddb' });
    state = await commitUserLibrary(plan.data, revision, media, signal); renderLibrary();
  },
  openTake: async (id, signal) => {
    const take = state.data.takes.find(t => t.id === id); if (!take) throw new Error('找不到接續練習。');
    if (takeBlob && activeTakeId !== id && !confirm('請先下載目前的原片與 VS。確定開啟這份已保存的比較？')) return false;
    if (!await openVideoNotes(take.referenceVideoId, signal)) return false;
    if (referenceDurationMs) await openTake(take, signal);
    else {
      // 缺片仍帶回原配方，後續人工重連才不會誤建另一組零偏移配對。
      const row = state.data.recipes.find(r => r.takeId === id);
      if (!row) throw new Error('接續練習缺少比較配方。');
      pendingTakeId = id; existingMode = true; $('start').value = String(take.referenceStartMs / 1000); $('end').value = String(take.referenceEndMs / 1000); $('rate').value = String(take.rate);
      $('offset').value = String(row.offsetMs / 1000); $('reference-mirror').checked = row.referenceMirror; $('self-mirror').checked = row.selfMirror;
    }
    return true;
  },
  validateMedia: async (file, asset, data, signal) => {
    const video = document.createElement('video'), url = URL.createObjectURL(file);
    video.muted = true; video.playsInline = true;
    try {
      const duration = await load(video, url, signal);
      // 雲端內容已核對完整 hash，仍須真的解碼；老師原片不能短於已保存的比較終點。
      if (asset.kind === 'reference' && data.takes.some(t => t.referenceVideoId === asset.videoId && t.referenceEndMs > duration)) throw new Error('下載原片短於比較終點，沒有套用。');
    } finally { video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
  },
});
function renderDemoMarkers() {
  const container = $('demo-markers');
  container.replaceChildren();
  for (const marker of state.data.markers.filter(m => m.videoId === DEMO_IDS.videoId).sort((a, b) => a.startMs - b.startMs)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `${(marker.startMs / 1000).toFixed(2)}s${marker.endMs === undefined ? '' : `–${(marker.endMs / 1000).toFixed(2)}s`} · ${marker.title}`;
    btn.addEventListener('click', () => operation(async signal => {
      if (!demoActive || !referenceDurationMs) return;
      if (marker.endMs !== undefined) {
        $('start').value = String(marker.startMs / 1000);
        $('end').value = String(Math.min(marker.endMs, referenceDurationMs) / 1000);
        waveformTimeline.clearWaveform();
        resetComparisonScrub();
        await saveCurrentRecipe(recipe(), signal);
        await align(recipe(), 0, signal);
        updateIntersection();
      } else {
        await seek(reference, marker.startMs / 1000, signal);
        updateSourceTimelines();
      }
      status(`${marker.title}：${marker.note}`);
    }));
    container.append(btn);
  }
}

async function exitDemoMode(message) {
  stopPractice();
  releaseCamera();
  clearMarkerEditor();
  clearAutoSyncUndo(true);
  clearContactSheetOutput();
  clearClipTrimResult();
  // 清除範例時同步重設動作表單草稿，避免殘留 moveDirty / moveEditingId 卡住離開後的真實動作編輯或再次試用範例。
  moveEditingId = null;
  moveDirty = false;
  $('move-form').reset();
  // 只清除範例自己的 session 媒體與物件網址（含媒體清查預覽快取），絕不觸碰或刪除 IndexedDB 的任何資料。
  for (const id of [...sessionMedia.keys()]) if (isDemoId(id)) sessionMedia.delete(id);
  for (const [key, url] of [...urls.entries()]) {
    if (key.startsWith('inventory:') && isDemoId(key.slice('inventory:'.length))) {
      URL.revokeObjectURL(url);
      urls.delete(key);
    }
  }
  clearDeletedPlayer('reference', ['reference', 'reference-download']);
  clearDeletedPlayer('self', ['self', 'take-download']);
  clearDeletedPlayer('output', ['output-download']);
  $('reference-download').hidden = true;
  $('take-download').hidden = true;
  $('output-download').hidden = true;
  output.hidden = true;
  $('share').disabled = true;
  $('output-status').textContent = '';
  $('demo-markers').replaceChildren();
  demoActive = false;
  existingMode = false;
  currentVideoId = null;
  pendingLinkId = null;
  pendingTakeId = null;
  activeTakeId = null;
  referenceDurationMs = 0;
  selfDurationMs = 0;
  currentReferenceFile = null;
  takeBlob = null;
  outputBlob = null;
  outputAssetId = null;
  outputRecipe = undefined;
  overlaySources = '';
  resetComparisonScrub();
  $('confirm-link').hidden = true;
  $('confirm-take').hidden = true;
  $('video-title').value = '';
  $('try-demo').textContent = '試用內建範例（免上傳）';
  // 重新讀回真實本機資料庫（若暫時無法讀取則退回進入範例前保留的記憶體快照），確保使用者資料零損失。
  const fallback = savedUserState || { revision: 0, data: newLibrary() };
  state = storageUnconfirmed() ? fallback : await readLibrary().catch(() => fallback);
  savedUserState = null;
  if (document.body.hasAttribute('data-preparation-mode')) setPreparationMode(false);
  preparation.reset();
  $('storage-status').textContent = `此瀏覽器有 ${state.data.videos.length} 份影片筆記。`;
  renderLibrary();
  updateControls();
  if (message) status(message);
}

const dashboard = createPracticeDashboardUI({
  // 範例沙盒期間儀表板持續顯示使用者真實筆記並停用寫入，避免合成紀錄污染熱度或覆蓋舞會目標。
  getLibrary: () => (demoActive && savedUserState ? savedUserState.data : state?.data ?? null),
  isDisabled: () => !!active || demoActive || storageUnconfirmed(),
  loadGoal: readPartyGoal,
  saveGoal: async (goal, expectedRevision) => {
    if (demoActive) throw new Error('範例模式不會寫入舞會目標；請先按「清除範例」。');
    try {
      return await writePartyGoal(goal, expectedRevision);
    } catch (error) {
      // 舞會目標寫入若缺乏交易結束收據，也必須立刻進入同一套全頁救援與唯讀鎖定。
      if (storageUnconfirmed()) { showStorageRecovery(); updateControls(); }
      throw error;
    }
  },
});

$('try-demo').addEventListener('click', () => operation(async signal => {
  const hasRealSession = !demoActive && !!(currentReferenceFile || takeBlob || pendingLinkId || pendingTakeId);
  const currentMeta = state?.data.videos.find(value => value.id === currentVideoId);
  const metadataDirty = !!(currentMeta && /** @type {const} */ ([['title', 'video-title'], ['teacher', 'video-teacher'], ['danceStyle', 'video-style'], ['recordedDate', 'video-date']]).some(([field, id]) => $(id).value !== (currentMeta[field] || '')));
  const guardBase = {
    busy: false,
    hasCamera: !!camera,
    storageBlocked: storageUnconfirmed(),
    hasDrafts: preparation.dirty() || beatDirty || moveDirty || metadataDirty || dashboard.isDirty() || dashboard.isBusy() || !$('marker-form').hidden || $('import-dialog').open || $('media-dialog').open || $('delete-dialog').open || $('share-dialog').open || $('qr-card-dialog').open,
  };
  // 先檢查相機、儲存未確認與未存草稿等硬性阻擋，避免使用者按完確認後才被退回。
  const preGuard = guardDemoActivation({ ...guardBase, hasSessionMedia: false, userConfirmedReplace: true });
  if (!preGuard.ok) { status(preGuard.reason); return; }
  const confirmed = hasRealSession
    ? confirm('載入內建範例會暫時切換目前的預覽畫面；已保存的本機筆記不會被覆蓋或刪除。確定切換？')
    : true;
  const guard = guardDemoActivation({ ...guardBase, hasSessionMedia: hasRealSession, userConfirmedReplace: confirmed });
  if (!guard.ok) { status(guard.reason); return; }

  const userSnapshot = demoActive && savedUserState ? savedUserState : state;
  const existingUserNotes = hasUserData(userSnapshot.data);
  status('正在瀏覽器內即時合成示範雙片與 Salsa 8 拍鼓點（免上傳）…');
  const demo = await synthesizeDemoPair({ signal });
  signal.throwIfAborted();

  // 暫時移出舊示範與練習網址，避免 loadCandidate 單片成功時提前 revoke，導致後續失敗或取消無法完整還原雙片。
  const prevRefUrl = urls.get('reference');
  const prevRefTime = reference.currentTime;
  const prevRefRate = reference.playbackRate;
  const prevSelfUrl = urls.get('self');
  const prevSelfTime = self.currentTime;
  const prevSelfRate = self.playbackRate;
  urls.delete('reference');
  urls.delete('self');
  let refDuration;
  let selfDuration;
  try {
    refDuration = await loadCandidate(demo.referenceFile, reference, 'reference', signal);
    selfDuration = await loadCandidate(demo.selfFile, self, 'self', signal);
    signal.throwIfAborted();
  } catch (error) {
    const demoRefUrl = urls.get('reference');
    if (demoRefUrl && demoRefUrl !== prevRefUrl) URL.revokeObjectURL(demoRefUrl);
    if (prevRefUrl) {
      urls.set('reference', prevRefUrl);
      await load(reference, prevRefUrl).then(dur => seek(reference, Math.min(prevRefTime, dur / 1000))).catch(() => {});
      reference.playbackRate = prevRefRate;
    } else {
      urls.delete('reference');
      reference.removeAttribute('src');
      reference.load();
    }
    const demoSelfUrl = urls.get('self');
    if (demoSelfUrl && demoSelfUrl !== prevSelfUrl) URL.revokeObjectURL(demoSelfUrl);
    if (prevSelfUrl) {
      urls.set('self', prevSelfUrl);
      await load(self, prevSelfUrl).then(dur => seek(self, Math.min(prevSelfTime, dur / 1000))).catch(() => {});
      self.playbackRate = prevSelfRate;
    } else {
      urls.delete('self');
      self.removeAttribute('src');
      self.load();
    }
    throw error;
  }
  if (prevRefUrl) URL.revokeObjectURL(prevRefUrl);
  if (prevSelfUrl) URL.revokeObjectURL(prevSelfUrl);

  const demoLibrary = buildDemoLibrary({
    referenceByteLength: demo.referenceFile.size,
    referenceMimeType: demo.referenceFile.type || 'video/webm',
    referenceDurationMs: refDuration,
    selfByteLength: demo.selfFile.size,
    selfMimeType: demo.selfFile.type || 'video/webm',
    selfDurationMs: selfDuration,
  });

  clearAutoSyncUndo(true);
  clearContactSheetOutput();
  clearClipTrimResult();
  savedUserState = userSnapshot;
  demoActive = true;
  if (document.body.hasAttribute('data-preparation-mode')) setPreparationMode(false);
  existingMode = true;
  currentVideoId = DEMO_IDS.videoId;
  activeTakeId = DEMO_IDS.takeId;
  pendingLinkId = null;
  pendingTakeId = null;
  $('confirm-link').hidden = true;
  $('confirm-take').hidden = true;
  referenceDurationMs = refDuration;
  selfDurationMs = selfDuration;
  currentReferenceFile = demo.referenceFile;
  takeBlob = demo.selfFile;
  outputBlob = null;
  outputAssetId = null;
  outputRecipe = undefined;
  output.pause();
  output.removeAttribute('src');
  output.load();
  output.hidden = true;
  $('output-download').hidden = true;
  $('output-status').textContent = '';
  $('share').disabled = true;
  self.muted = true;
  sessionMedia.set(DEMO_IDS.referenceAssetId, demo.referenceFile);
  sessionMedia.set(DEMO_IDS.selfAssetId, demo.selfFile);
  state = { revision: 1, data: demoLibrary };

  $('start').value = '0';
  $('end').value = String(refDuration / 1000);
  $('offset').value = '0';
  $('rate').value = '1';
  resetComparisonScrub();
  $('reference-mirror').checked = false;
  $('self-mirror').checked = false;
  $('reference-selection').textContent = '內建示範（幾何舞者）';
  $('reference-selection').dataset.source = reference.getAttribute('src') || '';
  $('reference-picker').open = false;
  $('self-selection').textContent = '內建練習（+0.250s 偏移）';
  $('self-selection').dataset.source = self.getAttribute('src') || '';
  $('self-picker').open = false;
  $('video-title').value = demoLibrary.videos[0].title;
  $('try-demo').textContent = '重新合成範例';
  $('demo-summary').textContent = `已於本機合成雙片（${demo.elapsedMs} ms · ${demo.engine === 'webcodecs-webm' ? 'WebCodecs VP8/Opus' : 'MediaRecorder'}），無外部下載、無真人影像。${existingUserNotes ? `您的 ${userSnapshot.data.videos.length} 份既有筆記已安全隔離保留。` : '按「清除範例」即可隨時回復空白狀態。'} 範例期間暫停備份、還原與雲端。`;
  $('storage-status').textContent = '內建範例模式：不寫入本機資料庫，既有資料完全保留。';

  download('reference-download', demo.referenceFile, 'dance-demo-reference');
  download('take-download', demo.selfFile, 'dance-demo-self');
  updateAudioStatus();
  renderDemoMarkers();
  renderLibrary();
  updateControls();
  updateIntersection();
  draw(recipe());
  status(`內建範例已就緒（${demo.elapsedMs} ms 本機合成）。可直接播放並排、疊影、變速、A–B 循環或匯出 VS！${existingUserNotes ? '既有本機筆記已保留。' : ''}`);
}));

$('clear-demo').addEventListener('click', () => operation(async () => {
  await exitDemoMode('已清除內建範例；您的既有本機筆記與媒體完全保留。');
}));

$('demo-align').addEventListener('click', () => {
  if (!demoActive || active) return;
  changeComparison(() => { $('offset').value = String(DEMO_SPEC.practiceOffsetMs / 1000); });
  status('已套用 +0.250 秒偏移，練習片與示範片第 1 拍對齊；可播放並排或疊影確認鼓點同步。');
});

$('demo-loop').addEventListener('click', async () => {
  if (!demoActive || active) return;
  if (looping) { stopPractice(); status('已停止 A–B 循環。'); return; }
  // 先將片段設為第 1 組八拍，再重用既有的唯一 A–B 循環控制流程。
  $('start').value = '0';
  $('end').value = String(Math.min(3, referenceDurationMs / 1000));
  waveformTimeline.clearWaveform();
  updateIntersection();
  await toggleLoop();
});
ready = (async () => {
  state = await readLibrary(); validateBackup(state.data);
  // 不自動改寫其他分頁可能仍在錄製的 take；恢復操作會先取得該 take 的互斥鎖。
  renderLibrary(); $('storage-status').textContent = `此瀏覽器有 ${state.data.videos.length} 份影片筆記。`;
  // 舞會目標獨立於筆記備份；讀取失敗時只停用目標寫入，不影響主播放器與既有筆記。
  await dashboard.init();
  applyPracticeSettings(); updateControls(); syncShareControl();
  // 能力檢查獨立於筆記開啟；離線服務或 persist 失敗不能讓既有資料無法使用。
  startOffline({ offline: $('offline-status'), capacity: $('capacity-status'), persistence: $('persistence-status'), updates: $('update-status'), updateNotice: $('update-notice'), applyUpdate: $('apply-update'),
    // 保存佇列、播放、相機（含手勢遙控前鏡頭）與自動爬坡也要結束；已選 File 則由提示明說重載後須重新選取。
    canUpdate: () => !hasUnsavedWork() && !camera && !gestureRemote.isActive() && reference.paused && self.paused && !looping && !practiceStarting && !rampOwnsPlayback() && !practiceSeek && !document.querySelector('[aria-busy="true"]'),
    refresh: $('check-offline'), persist: $('request-persist'), checkUpdate: $('check-update') }).catch(() => { $('offline-status').textContent = '離線能力暫時無法確認；本機資料保留。'; });
})().catch(error => { $('storage-status').textContent = `本機儲存無法開啟：${error.message} 沒有重置或刪除舊資料。`; status($('storage-status').textContent); throw error; });
ready.catch(() => {}); report();

/**
 * 從操作生命週期狀態機與媒體旗標推導即時階段，避免匯出或錄影中開啟小卡仍誤報 idle。
 * @returns {string}
 */
function feedbackStage() {
  if (storageUnconfirmed()) return 'storage-unconfirmed';
  if (exportingVs) return 'exporting';
  if (camera) return 'camera-capture';
  if (comparisonPlayback) return 'comparison-preview';
  if (isRampRunning()) return 'tempo-ramp';
  if (looping) return 'practice-loop';
  if (gestureRemote.isActive()) return 'gesture-remote';
  if (operationMachine.state !== 'idle') return operationMachine.state;
  if (demoActive) return 'demo';
  return diagnostics.stage;
}

function isMediaStoppable() {
  // 與 updateStopControl() 維持同一判定條件，避免診斷彈窗開啟時漏掉手勢遙控或自動爬坡的停止鍵。
  return Boolean(active || camera || gestureRemote.isActive() || looping || practiceStarting || isRampRunning() || !reference.paused || !self.paused || following.playing());
}

/**
 * 僅收集匿名視窗級距、能力布林、模式旗標與淨化錯誤代碼；嚴禁讀入影片檔名、網址或任何筆記正文。
 * @returns {import('./feedback-card').FeedbackSnapshot}
 */
function collectFeedbackSnapshot() {
  const rateSource = !selfDurationMs && !comparisonOnly ? $('practice-rate').value : $('rate').value;
  const parsedRate = Number(rateSource || $('rate').value);
  const playbackRate = Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : undefined;
  const [[followReference], [followSelf]] = following.signature();
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight },
    capabilities: detectFeedbackCapabilities(globalThis),
    playbackRate,
    modes: {
      compare: Boolean(referenceDurationMs && selfDurationMs && activeTakeId && !pendingTakeId),
      comparisonOnly: Boolean(comparisonOnly),
      loop: Boolean(looping),
      mirror: Boolean($('reference-mirror').checked || $('self-mirror').checked || $('practice-mirror').checked),
      referenceMirror: Boolean($('reference-mirror').checked),
      selfMirror: Boolean($('self-mirror').checked),
      practiceMirror: Boolean($('practice-mirror').checked),
      overlay: $('export-layout').value === 'overlay',
      ramp: Boolean(rampOwnsPlayback()),
      demo: Boolean(demoActive),
      gestureRemote: Boolean(gestureRemote.isActive()),
      followReference: Boolean(followReference),
      followSelf: Boolean(followSelf),
      beatGuide: Boolean($('beat-guide').checked),
      recall: Boolean(recallState?.mode && recallState.mode !== 'off'),
      loupe: !isDefaultLoupe(loupeState),
      camera: Boolean(camera),
    },
    diagnostics: {
      stage: feedbackStage(),
      audioPath: diagnostics.audioPath,
      lastError: diagnostics.lastError,
      autoSyncReason: diagnostics.autoSync?.reason ?? null,
    },
    userDescription: $('feedback-note').value,
  };
}
function refreshFeedbackPreview() {
  $('feedback-preview').value = buildFeedbackCardMarkdown(collectFeedbackSnapshot());
  $('feedback-stop').hidden = !isMediaStoppable();
}
function closeFeedbackDialog() {
  if (!$('feedback-dialog').open) return;
  $('feedback-dialog').close();
  focusControl($('open-feedback'));
}
$('open-feedback').addEventListener('click', () => {
  $('feedback-status').textContent = '';
  refreshFeedbackPreview();
  $('feedback-dialog').showModal();
  $('feedback-note').focus();
});
$('feedback-note').addEventListener('input', refreshFeedbackPreview);
$('feedback-stop').addEventListener('click', () => {
  // 診斷 modal 開啟時外層 #stop 為 inert，提供同等停止鍵避免無法中止錄影或操作。
  stop();
  refreshFeedbackPreview();
  $('feedback-status').textContent = '已要求停止目前媒體操作並保留已取得資料。';
});
$('feedback-copy').addEventListener('click', async () => {
  refreshFeedbackPreview();
  /** @type {Navigator['clipboard'] | null} */
  let clipboard = null;
  // 在嚴格沙盒 iframe 或受限 WebView 下，讀取 navigator.clipboard 本身就可能拋錯。
  try {
    clipboard = navigator.clipboard ?? null;
  } catch {
    clipboard = null;
  }
  const result = await copyFeedbackText({
    text: $('feedback-preview').value,
    clipboard,
    previewElement: $('feedback-preview'),
  });
  if (result.copied) {
    $('feedback-status').textContent = '已複製匿名診斷回饋小卡到剪貼簿（完全本機產生，未上傳任何資料）。';
  } else if (result.reason === 'clipboard-unavailable') {
    $('feedback-status').textContent = result.fallbackSelected
      ? '此瀏覽器目前未提供自動剪貼簿功能。已為你全選上方純文字，請按 Ctrl+C / Cmd+C（或長按「拷貝」）手動複製。'
      : '此瀏覽器目前未提供自動剪貼簿功能。請直接選取上方純文字並手動複製。';
  } else {
    $('feedback-status').textContent = result.fallbackSelected
      ? '瀏覽器未允許自動存取剪貼簿。已為你全選上方純文字，請按 Ctrl+C / Cmd+C（或長按「拷貝」）手動複製。'
      : '瀏覽器未允許自動存取剪貼簿。請直接選取上方純文字並手動複製。';
  }
});
$('feedback-select').addEventListener('click', () => {
  refreshFeedbackPreview();
  const previewEl = $('feedback-preview');
  const selected = selectFeedbackPreview(previewEl, previewEl.value.length);
  $('feedback-status').textContent = selected
    ? '已全選診斷小卡純文字，請按 Ctrl+C / Cmd+C（或長按「拷貝」）手動複製。'
    : '請直接於上方預覽框內手動全選並複製純文字。';
});
$('feedback-close').addEventListener('click', closeFeedbackDialog);
$('feedback-dialog').addEventListener('cancel', event => {
  event.preventDefault();
  closeFeedbackDialog();
});

// ---------------- 無伺服器離線「練舞小卡 QR Code」分享與匯入 ----------------

/** @type {import('./types').QrNoteCardMarker[]} */
let qrCardCustomMarkers = [];
/** @type {import('./types').QrNoteCard | null} */
let qrCardImportDraft = null;
let qrCardLastJson = '';
let qrCardLastSvg = '';
let qrCardSvgBlobUrl = '';
let qrCardScanToken = 0;

function revokeQrCardSvgUrl() {
  if (!qrCardSvgBlobUrl) return;
  URL.revokeObjectURL(qrCardSvgBlobUrl);
  qrCardSvgBlobUrl = '';
}

function invalidateQrCardGenerated() {
  qrCardLastJson = '';
  qrCardLastSvg = '';
  revokeQrCardSvgUrl();
  $('qr-card-svg-box').replaceChildren();
  $('qr-card-svg-box').hidden = true;
  $('qr-card-payload-preview').value = '';
  updateQrCardControls();
}

function invalidateQrCardImport() {
  qrCardScanToken++;
  qrCardImportDraft = null;
  $('qr-card-import-readable').replaceChildren();
  updateQrCardControls();
}

function updateQrCardControls() {
  const hasGenerated = Boolean(qrCardLastJson && qrCardLastSvg);
  $('qr-card-generate').disabled = !!active;
  $('qr-card-download-svg').disabled = !hasGenerated;
  $('qr-card-copy-payload').disabled = !hasGenerated;
  $('qr-card-scan-file').disabled = !!active;
  $('qr-card-import-preview-btn').disabled = !!active;
  $('qr-card-import-confirm').disabled = !qrCardImportDraft || !!active || demoActive || storageUnconfirmed();
  $('qr-card-stop').hidden = !isMediaStoppable();
}

function renderQrCardMarkerPicker() {
  const container = $('qr-card-marker-list');
  const previouslyChecked = new Set(
    [...container.querySelectorAll('input[data-marker-id]:checked')]
      .map(el => el instanceof HTMLInputElement ? el.dataset.markerId || '' : ''),
  );
  const hasPrevious = container.querySelectorAll('input[data-marker-id]').length > 0;
  container.replaceChildren();

  const existing = state && currentVideoId
    ? state.data.markers.filter(m => m.videoId === currentVideoId).sort((a, b) => a.startMs - b.startMs)
    : [];

  if (existing.length === 0 && qrCardCustomMarkers.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.textContent = '目前影片尚無已存標記，可直接使用上方 BPM／第一拍或下方臨時標記建立小卡。';
    container.append(empty);
    return;
  }

  for (const [index, marker] of existing.entries()) {
    const label = document.createElement('label');
    label.className = 'check-label';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.dataset.markerId = marker.id;
    // 首次開啟最多預勾前 6 個標記，若使用者已勾選則保留其選擇，避免誤超 1.8KB 容量上限。
    input.checked = hasPrevious ? previouslyChecked.has(marker.id) : index < 6;
    input.addEventListener('change', invalidateQrCardGenerated);
    const span = document.createElement('span');
    const range = marker.endMs === undefined
      ? `${(marker.startMs / 1000).toFixed(3)} 秒`
      : `${(marker.startMs / 1000).toFixed(3)}–${(marker.endMs / 1000).toFixed(3)} 秒`;
    span.textContent = `${range} · ${marker.title}${marker.note ? '（含筆記）' : ''}`;
    label.append(input, span);
    container.append(label);
  }

  for (const [index, marker] of qrCardCustomMarkers.entries()) {
    const row = document.createElement('div');
    row.className = 'qr-card-marker-row';
    const text = document.createElement('span');
    text.textContent = `臨時 ${(marker.startMs / 1000).toFixed(3)} 秒 · ${marker.title}${marker.note ? `：${marker.note}` : ''}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除';
    remove.setAttribute('aria-label', `移除臨時標記：${marker.title}`);
    remove.addEventListener('click', () => {
      qrCardCustomMarkers = qrCardCustomMarkers.filter((_, i) => i !== index);
      renderQrCardMarkerPicker();
      invalidateQrCardGenerated();
      const remainingButtons = container.querySelectorAll('.qr-card-marker-row button');
      const nextFocus = remainingButtons[Math.min(index, remainingButtons.length - 1)] || $('qr-card-add-quick');
      if (nextFocus instanceof HTMLElement) nextFocus.focus();
    });
    row.append(text, remove);
    container.append(row);
  }
}

function closeQrCardDialog() {
  if (!$('qr-card-dialog').open) return;
  invalidateQrCardGenerated();
  invalidateQrCardImport();
  $('qr-card-dialog').close();
  focusControl($('open-qr-card'));
}

$('open-qr-card').addEventListener('click', () => {
  const video = state ? currentVideo() : undefined;
  const grid = video?.beatGrid;
  $('qr-card-title').value = video?.title || $('video-title').value || '';
  $('qr-card-bpm').value = grid ? String(grid.bpm) : ($('beat-bpm').value || '');
  $('qr-card-first-sec').value = grid ? String(grid.firstBeatMs / 1000) : ($('beat-first').value || '');
  $('qr-card-count-in').value = String(grid?.countInBeats ?? 0);
  $('qr-card-include-notes').checked = false;
  $('qr-card-quick-start').value = '';
  $('qr-card-quick-title').value = '';
  $('qr-card-quick-note').value = '';
  $('qr-card-import-input').value = '';
  qrCardCustomMarkers = [];
  invalidateQrCardGenerated();
  invalidateQrCardImport();
  $('qr-card-status').textContent = '填寫節拍或勾選標記後即可離線產生 QR Code（安全上限 1,800 bytes UTF-8）。';
  $('qr-card-import-status').textContent = '';
  const barcodeDetectorCtor = Reflect.get(globalThis, 'BarcodeDetector');
  $('qr-card-import-scan-wrap').hidden = typeof barcodeDetectorCtor !== 'function';
  renderQrCardMarkerPicker();
  updateQrCardControls();
  $('qr-card-dialog').showModal();
  $('qr-card-title').focus();
});

for (const id of /** @type {const} */ (['qr-card-title', 'qr-card-bpm', 'qr-card-first-sec', 'qr-card-count-in', 'qr-card-include-notes'])) {
  $(id).addEventListener('input', invalidateQrCardGenerated);
  $(id).addEventListener('change', invalidateQrCardGenerated);
}

$('qr-card-add-quick').addEventListener('click', () => {
  const startRaw = $('qr-card-quick-start').value.trim();
  const title = $('qr-card-quick-title').value.trim();
  const note = $('qr-card-quick-note').value.trim();
  const startSec = Number(startRaw);
  const startMs = Math.round(startSec * 1000);
  if (!startRaw || !Number.isFinite(startSec) || startSec < 0 || !Number.isSafeInteger(startMs)) {
    $('qr-card-status').textContent = '請填寫合法且大於等於 0 的秒數（例如 3.764）。';
    return;
  }
  if (!title || title.length > 80) {
    $('qr-card-status').textContent = '請填寫 1–80 字的臨時標記動作提示標題。';
    return;
  }
  if (note.length > 300) {
    $('qr-card-status').textContent = '臨時標記短筆記最多 300 字。';
    return;
  }
  if (qrCardCustomMarkers.length >= 40) {
    $('qr-card-status').textContent = '單張小卡最多 40 筆標記，請先精簡後再新增。';
    return;
  }
  qrCardCustomMarkers = [
    ...qrCardCustomMarkers,
    {
      startMs,
      title,
      ...(note ? { note } : {}),
    },
  ];
  $('qr-card-quick-start').value = '';
  $('qr-card-quick-title').value = '';
  $('qr-card-quick-note').value = '';
  renderQrCardMarkerPicker();
  invalidateQrCardGenerated();
  $('qr-card-status').textContent = `已加入「${title}」，請按「離線產生 QR Code」。`;
});

$('qr-card-generate').addEventListener('click', () => {
  invalidateQrCardGenerated();
  try {
    const title = $('qr-card-title').value;
    const bpmRaw = $('qr-card-bpm').value.trim();
    const firstRaw = $('qr-card-first-sec').value.trim();
    if ((bpmRaw && !firstRaw) || (!bpmRaw && firstRaw)) {
      throw new Error('BPM 與第一拍秒數須同時填寫，或兩者都留空只傳標記。');
    }
    const bpm = bpmRaw ? Number(bpmRaw) : undefined;
    const firstBeatMs = firstRaw ? Math.round(Number(firstRaw) * 1000) : undefined;
    const countInRaw = Number($('qr-card-count-in').value);
    const countInBeats = countInRaw === 4 || countInRaw === 8 ? countInRaw : 0;
    const includeNotes = $('qr-card-include-notes').checked;

    const selectedIds = new Set(
      [...$('qr-card-marker-list').querySelectorAll('input[data-marker-id]:checked')]
        .map(el => el instanceof HTMLInputElement ? el.dataset.markerId || '' : ''),
    );
    const existingMarkers = state && currentVideoId
      ? state.data.markers
        .filter(m => m.videoId === currentVideoId && selectedIds.has(m.id))
        .sort((a, b) => a.startMs - b.startMs)
        .map(m => ({
          startMs: m.startMs,
          ...(m.endMs === undefined ? {} : { endMs: m.endMs }),
          title: m.title,
          ...(includeNotes && m.note ? { note: m.note } : {}),
        }))
      : [];

    const markers = [...existingMarkers, ...qrCardCustomMarkers].map(m => ({
      startMs: m.startMs,
      ...(m.endMs === undefined ? {} : { endMs: m.endMs }),
      title: m.title,
      ...(m.note ? { note: m.note } : {}),
    }));

    /** @type {import('./types').QrNoteCardInput} */
    const cardInput = {
      title,
      ...(bpm !== undefined && firstBeatMs !== undefined ? { bpm, firstBeatMs, countInBeats } : {}),
      markers,
    };

    const domResult = buildQrNoteCardSvgElement(document, cardInput);
    qrCardLastJson = domResult.json;
    qrCardLastSvg = domResult.svg;
    $('qr-card-svg-box').replaceChildren(domResult.element);
    $('qr-card-svg-box').hidden = false;
    $('qr-card-payload-preview').value = domResult.json;
    const denseHint = domResult.version >= 20 ? '（較密小卡建議點「下載 QR SVG 圖檔」全螢幕掃描）' : '';
    $('qr-card-status').textContent = `已離線產生 QR Code（${domResult.byteLength} / ${MAX_QR_CARD_BYTES} bytes UTF-8，QR v${domResult.version}-${domResult.ecc}，含 ${domResult.payload.markers.length} 個標記，零外部網路）${denseHint}。`;
    updateQrCardControls();
  } catch (error) {
    $('qr-card-status').textContent = error instanceof Error ? error.message : '無法產生練舞小卡 QR Code。';
  }
});

$('qr-card-download-svg').addEventListener('click', () => {
  if (!qrCardLastSvg) return;
  revokeQrCardSvgUrl();
  const blob = new Blob([qrCardLastSvg], { type: 'image/svg+xml' });
  qrCardSvgBlobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = qrCardSvgBlobUrl;
  link.download = 'dance-stamp-card.svg';
  link.click();
  $('qr-card-status').textContent = '已交給瀏覽器下載離線 QR Code SVG 圖檔。';
});

$('qr-card-copy-payload').addEventListener('click', async () => {
  const targetJson = qrCardLastJson;
  if (!targetJson) return;
  /** @type {Navigator['clipboard'] | null} */
  let clipboard = null;
  try {
    clipboard = navigator.clipboard ?? null;
  } catch {
    clipboard = null;
  }
  const preview = $('qr-card-payload-preview');
  // await 前不選取隱藏折疊區內的欄位；返回後先確認對話框仍開啟且內容未切換，再展開並依據真實選取結果提示。
  const result = await copyFeedbackText({
    text: targetJson,
    clipboard,
    previewElement: null,
  });
  if (!$('qr-card-dialog').open || qrCardLastJson !== targetJson) return;
  if (result.copied) {
    $('qr-card-status').textContent = '已複製離線練舞小卡純文字到剪貼簿。';
    return;
  }
  // 手動複製降級前必須展開折疊區，否則隱藏中的 textarea 無法被真正選取或看到。
  const details = preview.closest('details');
  if (details) details.open = true;
  const selected = selectFeedbackPreview(preview, targetJson.length);
  $('qr-card-status').textContent = selected
    ? '已展開並選取小卡純文字，請按 Ctrl+C / Cmd+C（或長按拷貝）手動複製。'
    : '無法自動寫入剪貼簿或選取文字，已展開小卡純文字，請手動全選後複製。';
});

function previewQrCardImportText(rawText) {
  invalidateQrCardImport();
  const card = decodeQrNoteCard(rawText);
  qrCardImportDraft = card;
  const readable = $('qr-card-import-readable');
  const line = text => {
    const p = document.createElement('p');
    p.className = 'qr-card-import-line';
    p.textContent = text;
    readable.append(p);
  };
  line(`動作／課程：${card.title}`);
  if (card.bpm !== undefined && card.firstBeatMs !== undefined) {
    line(`節拍 BeatGrid：${card.bpm} BPM · 第一拍 ${(card.firstBeatMs / 1000).toFixed(3)} 秒 · 倒數 ${card.countInBeats ?? 0} 拍`);
  } else {
    line('節拍 BeatGrid：未附帶（匯入後仍可自行設定）');
  }
  line(`標記數量：${card.markers.length} 筆`);
  for (const marker of card.markers) {
    const range = marker.endMs === undefined
      ? `${(marker.startMs / 1000).toFixed(3)} 秒`
      : `${(marker.startMs / 1000).toFixed(3)}–${(marker.endMs / 1000).toFixed(3)} 秒`;
    line(`• ${range} · ${marker.title}${marker.note ? ` — ${marker.note}` : ''}`);
  }
  $('qr-card-import-status').textContent = demoActive
    ? '小卡驗證通過；目前為範例模式，請先按「清除範例」再匯入。'
    : storageUnconfirmed()
      ? `小卡驗證通過；${storageUnconfirmedMessage}`
      : '小卡驗證通過（純文字隔離、無外部 URL 與危險欄位）。按「確認匯入到本機筆記」即可載入。';
  updateQrCardControls();
}

$('qr-card-import-input').addEventListener('input', () => {
  invalidateQrCardImport();
  $('qr-card-import-status').textContent = '';
});

$('qr-card-import-preview-btn').addEventListener('click', () => {
  try {
    previewQrCardImportText($('qr-card-import-input').value);
  } catch (error) {
    $('qr-card-import-status').textContent = error instanceof Error ? error.message : '小卡內容驗證失敗，沒有匯入任何資料。';
  }
});

$('qr-card-scan-file').addEventListener('change', async () => {
  const file = $('qr-card-scan-file').files?.[0];
  $('qr-card-scan-file').value = '';
  if (!file) return;
  const scanToken = ++qrCardScanToken;
  const barcodeDetectorCtor = Reflect.get(globalThis, 'BarcodeDetector');
  if (typeof barcodeDetectorCtor !== 'function') {
    $('qr-card-import-status').textContent = '此瀏覽器不支援本機 QR 圖片辨識，請改為貼上掃描後的純文字。';
    return;
  }
  /** @type {ImageBitmap | null} */
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(file);
    if (scanToken !== qrCardScanToken || !$('qr-card-dialog').open) return;
    const detector = new barcodeDetectorCtor({ formats: ['qr_code'] });
    const barcodes = await detector.detect(bitmap);
    if (scanToken !== qrCardScanToken || !$('qr-card-dialog').open) return;
    const raw = barcodes?.[0]?.rawValue;
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new Error('圖片中找不到可讀取的 QR Code，請確認對焦與白邊後重試。');
    }
    $('qr-card-import-input').value = raw;
    previewQrCardImportText(raw);
  } catch (error) {
    if (scanToken !== qrCardScanToken || !$('qr-card-dialog').open) return;
    invalidateQrCardImport();
    $('qr-card-import-status').textContent = error instanceof Error ? error.message : '無法解析這張 QR Code 圖片。';
  } finally {
    bitmap?.close();
  }
});

$('qr-card-import-confirm').addEventListener('click', () => operation(async signal => {
  if (demoActive) throw new Error('目前為內建範例模式，請先按「清除範例」再匯入練舞小卡。');
  if (storageUnconfirmed()) throw new Error(storageUnconfirmedMessage);
  if (!qrCardImportDraft) throw new Error('請先驗證並預覽練舞小卡內容。');
  const card = qrCardImportDraft;
  const shareLib = qrCardToShareLibrary(card);
  const revision = state.revision;
  const plan = await planBackupImport(state.data, shareLib, signal);
  signal.throwIfAborted();
  if (plan.added) {
    state = await commitUserLibrary(plan.data, revision, undefined, signal);
    renderLibrary();
  }
  const importedVideoId = plan.mapping.videos[shareLib.videos[0].id];
  const currentMeta = state.data.videos.find(value => value.id === currentVideoId);
  const metadataDirty = !!(currentMeta && /** @type {const} */ ([['title', 'video-title'], ['teacher', 'video-teacher'], ['danceStyle', 'video-style'], ['recordedDate', 'video-date']]).some(([field, id]) => $(id).value !== (currentMeta[field] || '')));
  // 若目前畫面仍有已載入媒體、待確認連結、相機／手勢遙控或未保存草稿，匯入後絕不自動切換覆蓋工作區，改為提示從影片筆記庫切換。
  const hasSessionOrDraft = !!(
    currentReferenceFile ||
    takeBlob ||
    camera ||
    (pendingLinkId && pendingLinkId !== importedVideoId) ||
    pendingTakeId ||
    gestureRemote?.isActive() ||
    // 納入準備表單與回饋草稿：未連結影片時輸入草稿會先保留無歸屬狀態，若自動切到匯入影片，下次輸入就會靜默綁錯影片。
    preparation.dirty() ||
    beatDirty ||
    moveDirty ||
    metadataDirty ||
    !$('marker-form').hidden
  );
  closeQrCardDialog();
  let switchedToImported = false;
  if (importedVideoId && !hasSessionOrDraft) {
    try {
      switchedToImported = Boolean(await openVideoNotes(importedVideoId, signal));
    } catch (openError) {
      if (signal.aborted) throw openError;
    }
  }
  const detail = `${card.markers.length} 個標記${card.bpm ? `、${card.bpm} BPM` : ''}`;
  if (plan.added) {
    status(
      switchedToImported
        ? `已離線匯入練舞小卡「${card.title}」（含 ${detail}）。請選擇你自己的影片即可開始練習！`
        : `已離線匯入練舞小卡「${card.title}」（含 ${detail}），目前影片與草稿已保留；可隨時從影片筆記庫開啟。`,
    );
  } else {
    status(
      switchedToImported
        ? `這張練舞小卡「${card.title}」已存在本機筆記，未重複建立副本；已開啟該筆記。`
        : `這張練舞小卡「${card.title}」已存在本機筆記，未重複建立副本；目前畫面已保留。`,
    );
  }
}));

$('qr-card-stop').addEventListener('click', () => {
  // QR modal 開啟時外層 #stop 為 inert，提供同等停止鍵避免無法中止播放、錄影或匯出。
  stop();
  updateQrCardControls();
  $('qr-card-status').textContent = '已要求停止目前媒體操作並保留已取得資料。';
});
$('qr-card-close').addEventListener('click', closeQrCardDialog);
$('qr-card-dialog').addEventListener('cancel', event => {
  event.preventDefault();
  closeQrCardDialog();
});
// 課後快剪狀態僅存活於當次分頁記憶體，預設另存新副本，絕不自動覆蓋或刪除原長片。
/** @type {Blob | null} */
let trimmedClipBlob = null;
let trimmedClipDurationMs = 0;
let trimmedClipSourceKey = '';
let trimmedClipRunning = false;

function clearClipTrimResult() {
  trimmedClipBlob = null;
  trimmedClipDurationMs = 0;
  const previousUrl = urls.get('clip-trim-download');
  if (previousUrl) {
    URL.revokeObjectURL(previousUrl);
    urls.delete('clip-trim-download');
  }
  const link = $('clip-trim-download');
  link.href = '#clip-trim-panel';
  link.download = 'dance-clip.mp4';
  $('clip-trim-result-summary').textContent = '';
  $('clip-trim-result').hidden = true;
  $('clip-trim-use-reference').disabled = true;
  $('clip-trim-progress').hidden = true;
  $('clip-trim-progress').value = 0;
}

function refreshClipTrimPlan() {
  const guard = guardClipTrim({
    demoActive,
    storageUnconfirmed: storageUnconfirmed(),
    busy: !!active,
    sourceDurationMs: referenceDurationMs,
    hasSourceFile: !!currentReferenceFile,
  });
  if (!guard.ok && guard.code !== 'busy') {
    $('clip-trim-plan').textContent = '全程本機處理、零上傳、不帶入原檔名、不打分數；實際檔案大小於裁切完成後顯示。';
    return;
  }
  try {
    const range = parseClipRangeSeconds($('clip-trim-start').value, $('clip-trim-end').value, referenceDurationMs);
    const plan = planClipTrim({
      sourceDurationMs: referenceDurationMs,
      startMs: range.startMs,
      endMs: range.endMs,
      sourceBytes: currentReferenceFile?.size ?? null,
      preferRemux: $('clip-trim-prefer-remux').checked,
    });
    const removedPercent = (plan.trimmedDurationRatio * 100).toFixed(0);
    const streamNote = plan.targetMode === 'fragmented'
      ? '超過 60 秒改用分塊串流防爆記憶體'
      : '60 秒內使用標準緩衝';
    const compareNote = plan.withinComparisonLimit
      ? '可再載入雙片比較'
      : '長度仍超過雙片比較 5 分鐘上限，建議再剪短一些';
    $('clip-trim-plan').textContent = `預計片段 ${plan.durationSec.toFixed(1)} 秒（剪掉 ${removedPercent}% 片長，${compareNote}；${streamNote}）。不預估壓縮後體積，完成後顯示實際大小。`;
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    $('clip-trim-plan').textContent = error.message;
  }
}

function syncClipTrimState() {
  const currentKey = !demoActive && currentReferenceFile && referenceDurationMs > 0
    ? `${urls.get('reference') || ''}:${referenceDurationMs}:${currentReferenceFile.size}`
    : '';
  // 僅在切換到不同真實原片時重設起訖為完整長度，避免覆蓋使用者手動微調的秒數。
  if (currentKey && currentKey !== trimmedClipSourceKey) {
    trimmedClipSourceKey = currentKey;
    $('clip-trim-start').value = '0';
    $('clip-trim-end').value = String(referenceDurationMs / 1000);
    $('clip-trim-status').textContent = '請設定精華片段的開始與結束秒數，預設另存新副本不覆蓋原長片。';
  } else if (!currentKey && trimmedClipSourceKey) {
    trimmedClipSourceKey = '';
  }

  const guard = guardClipTrim({
    demoActive,
    storageUnconfirmed: storageUnconfirmed(),
    busy: !!active,
    sourceDurationMs: referenceDurationMs,
    hasSourceFile: !!currentReferenceFile,
  });
  const canEdit = guard.ok;
  $('clip-trim-controls').disabled = !canEdit;
  for (const id of /** @type {const} */ (['clip-trim-start', 'clip-trim-end', 'clip-trim-from-segment', 'clip-trim-set-start', 'clip-trim-set-end', 'clip-trim-prefer-remux', 'clip-trim-run'])) {
    $(id).disabled = !canEdit;
  }
  const canCancel = trimmedClipRunning;
  $('clip-trim-cancel').hidden = !trimmedClipRunning;
  $('clip-trim-cancel').disabled = !canCancel;
  $('clip-trim-use-reference').disabled = !canEdit || !trimmedClipBlob;

  if (storageUnconfirmed()) {
    $('clip-trim-source-info').textContent = '保存狀態未確認，已暫停課後快剪；請先另存原片與筆記。';
  } else if (demoActive) {
    $('clip-trim-source-info').textContent = '目前為內建範例模式，無法裁切範例影片；請先按「清除範例」並選取自己的影片。';
  } else if (referenceDurationMs > 0 && currentReferenceFile) {
    $('clip-trim-source-info').textContent = `目前原長片：${(referenceDurationMs / 1000).toFixed(1)} 秒 · ${formatClipBytes(currentReferenceFile.size)}（全程留在裝置，原檔不會被覆蓋）。`;
  } else {
    $('clip-trim-source-info').textContent = '尚未載入示範影片。載入後可在本機剪下想反覆練習的精華片段，預設另存新副本，原長片不會被覆蓋或刪除。';
  }
  refreshClipTrimPlan();
}

for (const id of /** @type {const} */ (['clip-trim-start', 'clip-trim-end'])) {
  $(id).addEventListener('input', refreshClipTrimPlan);
}
$('clip-trim-prefer-remux').addEventListener('change', refreshClipTrimPlan);
$('clip-trim-from-segment').addEventListener('click', () => {
  if (!referenceDurationMs || demoActive || active) return;
  $('clip-trim-start').value = $('start').value || '0';
  $('clip-trim-end').value = $('end').value || String(referenceDurationMs / 1000);
  refreshClipTrimPlan();
  $('clip-trim-status').textContent = '已套用上方片段起訖，尚未開始裁切。';
});
$('clip-trim-set-start').addEventListener('click', () => {
  if (!referenceDurationMs || demoActive || active) return;
  $('clip-trim-start').value = reference.currentTime.toFixed(3);
  refreshClipTrimPlan();
});
$('clip-trim-set-end').addEventListener('click', () => {
  if (!referenceDurationMs || demoActive || active) return;
  $('clip-trim-end').value = reference.currentTime.toFixed(3);
  refreshClipTrimPlan();
});
$('clip-trim-cancel').addEventListener('click', () => {
  stop();
  $('clip-trim-status').textContent = '已要求停止裁切，原長片與既有筆記均保留。';
});
$('clip-trim-discard').addEventListener('click', () => {
  clearClipTrimResult();
  $('clip-trim-status').textContent = '已清除預覽副本；原長片與既有筆記均保留。';
  syncClipTrimState();
});
$('clip-trim-run').addEventListener('click', () => operation(async signal => {
  const guard = guardClipTrim({
    demoActive,
    storageUnconfirmed: storageUnconfirmed(),
    busy: false,
    sourceDurationMs: referenceDurationMs,
    hasSourceFile: !!currentReferenceFile,
  });
  if (!guard.ok) throw new Error(guard.message);
  if (!currentReferenceFile) throw new Error('請先選取示範影片。');
  const range = parseClipRangeSeconds($('clip-trim-start').value, $('clip-trim-end').value, referenceDurationMs);
  const plan = planClipTrim({
    sourceDurationMs: referenceDurationMs,
    startMs: range.startMs,
    endMs: range.endMs,
    sourceBytes: currentReferenceFile.size,
    preferRemux: $('clip-trim-prefer-remux').checked,
  });
  trimmedClipRunning = true;
  $('clip-trim-progress').hidden = false;
  $('clip-trim-progress').value = 0;
  $('clip-trim-status').textContent = '正在本機裁切精華片段（請保持頁面在前景，可隨時按「停止」）…';
  syncClipTrimState();
  try {
    const result = await trimClipBlob({
      file: currentReferenceFile,
      plan,
      signal,
      progress: ({ stage, fraction }) => {
        $('clip-trim-progress').value = fraction;
        const pct = Math.round(fraction * 100);
        const label = stage === 'input' ? '讀取本機容器索引' : stage === 'finalizing' ? '封裝精華副本' : '本機裁切中';
        $('clip-trim-status').textContent = `${label}：${pct}%（原長片保留，可隨時停止）`;
      },
    });
    signal.throwIfAborted();
    // 新副本成功產生後才替換前一次預覽，確保取消或失敗時仍保留上一次成功的精華副本。
    clearClipTrimResult();
    trimmedClipBlob = result.blob;
    trimmedClipDurationMs = plan.durationMs;
    const url = urlFor('clip-trim-download', result.blob);
    const link = $('clip-trim-download');
    link.href = url;
    link.download = result.summary.filename;
    const sizeText = formatClipBytes(result.summary.actualBytes);
    const savingsText = result.summary.savedBytes === null || result.summary.savedRatio === null
      ? ''
      : result.summary.sizeIncreased
        ? `（比原片多 ${formatClipBytes(Math.abs(result.summary.savedBytes))}，建議視需要保留原長片）`
        : `（實際省下 ${formatClipBytes(result.summary.savedBytes)}，減少 ${(result.summary.savedRatio * 100).toFixed(1)}%）`;
    const audioText = result.summary.hadSourceAudio ? '已保留原音訊軌' : '原片無音訊軌';
    const elapsedText = result.summary.elapsedMs !== null ? ` · 耗時 ${(result.summary.elapsedMs / 1000).toFixed(1)} 秒` : '';
    $('clip-trim-result-summary').textContent = `精華副本已完成：${sizeText}${savingsText} · ${audioText}${elapsedText}。原長片未被覆蓋。`;
    $('clip-trim-result').hidden = false;
    $('clip-trim-status').textContent = '已完成本機快剪，請先下載副本或自行決定是否載入為新的示範影片。';
    status('已完成本機精華片段裁切（已另存新副本，原長片保留）。');
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    $('clip-trim-status').textContent = error.name === 'AbortError'
      ? '已停止裁切，原長片與既有筆記均保留。'
      : `裁切未完成：${error.message} 原長片仍保留。`;
    throw error;
  } finally {
    trimmedClipRunning = false;
    $('clip-trim-progress').hidden = true;
    $('clip-trim-cancel').hidden = true;
    $('clip-trim-cancel').disabled = true;
  }
}));
$('clip-trim-use-reference').addEventListener('click', () => operation(async signal => {
  const guard = guardClipTrim({
    demoActive,
    storageUnconfirmed: storageUnconfirmed(),
    busy: false,
    sourceDurationMs: referenceDurationMs,
    hasSourceFile: !!currentReferenceFile,
  });
  if (!guard.ok) throw new Error(guard.message);
  if (!trimmedClipBlob) throw new Error('尚未產生可載入的精華片段副本。');
  if (pendingLinkId) throw new Error('目前正在重連既有筆記影片，請先確認或取消重連後再載入精華副本。');
  if (keepMarkerDraft() || keepPreparationFormDraft()) return;
  if (takeBlob && !pendingLinkId && !confirm('載入精華副本作為新示範影片前，請確認已下載原長片與目前的 VS。原長片檔案不會被刪除，確定載入？')) return;
  releaseCamera();
  const clipBlob = trimmedClipBlob;
  const clipDuration = trimmedClipDurationMs;
  const videoId = crypto.randomUUID(), assetId = crypto.randomUUID();
  const duration = await loadCandidate(clipBlob, reference, 'reference', signal, async candidate => {
    await saveData(data => {
      data.videos.push({ id: videoId, title: `精華片段 ${data.videos.length + 1}`, durationMs: candidate.duration, revision: 1 });
      data.assets.push({ id: assetId, videoId, kind: 'reference', byteLength: candidate.file.size, mimeType: candidate.file.type, durationMs: candidate.duration, mediaIncluded: false, state: 'session-only', storageKind: 'session' });
    }, undefined, signal);
  });
  stopBeatGuide({ close: true });
  stopRampCueAudio({ close: true });
  clearMarkerEditor();
  clearClipTrimResult();
  referenceDurationMs = duration || clipDuration;
  currentReferenceFile = clipBlob;
  download('reference-download', clipBlob, 'dance-clip');
  updateAudioStatus();
  $('start').value = '0';
  $('end').value = String(referenceDurationMs / 1000);
  $('offset').value = '0';
  $('rate').value = '1';
  resetComparisonScrub();
  selfDurationMs = 0; takeBlob = null; activeTakeId = null; pendingTakeId = null; $('confirm-take').hidden = true; clearAutoSyncUndo(true);
  if (outputBlob) $('output-status').textContent = '這是上一組比較的 VS；原檔仍保留，新片請重新對齊及匯出。';
  self.pause(); self.removeAttribute('src'); self.load();
  const previousSelf = urls.get('self'); if (previousSelf) URL.revokeObjectURL(previousSelf); urls.delete('self');
  currentVideoId = videoId;
  sessionMedia.set(assetId, clipBlob);
  recallState = resetRecallLoop(recallState); renderRecallMask();
  $('video-title').value = requireCurrentVideo().title; renderLibrary();
  $('clip-trim-status').textContent = '已將精華副本載入為新的示範影片；原本的長片檔案未被覆蓋或刪除。';
  status(`已載入精華副本作為示範影片：${(referenceDurationMs / 1000).toFixed(1)} 秒。原本的長片仍保留在你的裝置上。`);
}));
syncClipTrimState();
