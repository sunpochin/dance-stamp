/* 檔案用途：固定資料契約與 DOM 控制型別。所在層：Web 靜態型別。主要關聯：index.html、library.js、main.js。 */
export interface Elements {
  "storage-recovery": HTMLElement;
  "storage-backup": HTMLButtonElement;
  "storage-reopen": HTMLButtonElement;
  "library-keyword": HTMLInputElement;
  "library-style": HTMLInputElement;
  "library-teacher": HTMLInputElement;
  "library-from": HTMLInputElement;
  "library-to": HTMLInputElement;
  "library-status": HTMLSelectElement;
  "library-role": HTMLSelectElement;
  "library-angle": HTMLInputElement;
  "library-reset": HTMLButtonElement;
  "search-summary": HTMLParagraphElement;
  "search-videos": HTMLUListElement;
  "move-results": HTMLUListElement;
  "move-form": HTMLFormElement;
  "move-name": HTMLInputElement;
  "move-style": HTMLInputElement;
  "move-status": HTMLSelectElement;
  "cancel-move": HTMLButtonElement;
  "video-teacher": HTMLInputElement;
  "video-style": HTMLInputElement;
  "video-date": HTMLInputElement;
  "video-role": HTMLSelectElement;
  "video-angle": HTMLInputElement;
  "marker-move": HTMLSelectElement;
  "beat-bpm": HTMLInputElement;
  "beat-first": HTMLInputElement;
  "beat-count-in": HTMLSelectElement;
  "beat-set-first": HTMLButtonElement;
  "beat-save": HTMLButtonElement;
  "beat-cancel": HTMLButtonElement;
  "beat-clear": HTMLButtonElement;
  "beat-status": HTMLParagraphElement;
  "beat-position": HTMLParagraphElement;
  "reference-stage": HTMLDivElement;
  "angle-switcher": HTMLElement;
  "angle-switcher-title": HTMLParagraphElement;
  "angle-switcher-role": HTMLSelectElement;
  "angle-switcher-list": HTMLDivElement;
  "angle-switcher-status": HTMLParagraphElement;
  "reference-recall-curtain": HTMLDivElement;
  "reference-recall-reveal": HTMLButtonElement;
  "reference-recall-cue": HTMLSpanElement;
  "reference-recall-sub": HTMLSpanElement;
  "practice-recall-curtain": HTMLDivElement;
  "practice-recall-reveal": HTMLButtonElement;
  "practice-recall-cue": HTMLSpanElement;
  "practice-recall-sub": HTMLSpanElement;
  "recall-controls": HTMLFieldSetElement;
  "recall-peek": HTMLButtonElement;
  "recall-fullscreen": HTMLButtonElement;
  "recall-fs-peek": HTMLButtonElement;
  "recall-fs-exit": HTMLButtonElement;
  "recall-status": HTMLParagraphElement;

  "offline-status": HTMLParagraphElement;
  "capacity-status": HTMLParagraphElement;
  "persistence-status": HTMLParagraphElement;
  "update-status": HTMLParagraphElement;
  "update-notice": HTMLParagraphElement;
  "apply-update": HTMLButtonElement;
  "check-offline": HTMLButtonElement;
  "request-persist": HTMLButtonElement;
  "check-update": HTMLButtonElement;
  "delete-video": HTMLButtonElement;
  "delete-dialog": HTMLDialogElement;
  "delete-title": HTMLHeadingElement;
  "delete-summary": HTMLParagraphElement;
  "delete-controls": HTMLFieldSetElement;
  "delete-confirm": HTMLButtonElement;
  "delete-cancel": HTMLButtonElement;
  "media-inventory": HTMLDetailsElement;
  "media-summary": HTMLParagraphElement;
  "inventory-controls": HTMLFieldSetElement;
  "refresh-media": HTMLButtonElement;
  "media-items": HTMLUListElement;
  "import-dialog": HTMLDialogElement;
  "import-title": HTMLHeadingElement;
  "import-controls": HTMLFieldSetElement;
  "import-summary": HTMLParagraphElement;
  "import-media": HTMLParagraphElement;
  "import-content": HTMLPreElement;
  "import-confirm": HTMLButtonElement;
  "import-cancel": HTMLButtonElement;
  "share-notes": HTMLButtonElement;
  "share-dialog": HTMLDialogElement;
  "share-controls": HTMLFieldSetElement;
  "share-items": HTMLDivElement;
  "share-fields": HTMLDivElement;
  "share-preview": HTMLButtonElement;
  "share-content": HTMLPreElement;
  "share-readable": HTMLDivElement;
  "share-summary": HTMLParagraphElement;
  "share-download": HTMLButtonElement;
  "share-system": HTMLButtonElement;
  "share-cancel": HTMLButtonElement;
  "media-dialog": HTMLDialogElement;
  "media-title": HTMLHeadingElement;
  "relink-controls": HTMLFieldSetElement;
  "relink-file": HTMLInputElement;
  "relink-file-label": HTMLSpanElement;
  "relink-preview": HTMLVideoElement;
  "relink-summary": HTMLParagraphElement;
  "relink-checked": HTMLInputElement;
  "relink-save": HTMLInputElement;
  "relink-confirm": HTMLButtonElement;
  "relink-cancel": HTMLButtonElement;

  "status": HTMLParagraphElement;
  "stop": HTMLButtonElement;
  "existing-mode": HTMLButtonElement;
  "pause-comparison": HTMLButtonElement;
  "reference-seek": HTMLInputElement;
  "reference-seek-time": HTMLOutputElement;
  "reference-ruler": HTMLDivElement;
  "reference-chosen-start": HTMLParagraphElement;
  "reference-seek-buttons": HTMLDivElement;
  "self-seek": HTMLInputElement;
  "self-seek-time": HTMLOutputElement;
  "self-ruler": HTMLDivElement;
  "self-chosen-start": HTMLParagraphElement;
  "self-seek-buttons": HTMLDivElement;
  "reference-start": HTMLButtonElement;
  "reference-end": HTMLButtonElement;
  "self-start": HTMLButtonElement;
  "copy-self": HTMLButtonElement;
  "reference-download": HTMLAnchorElement;
  "audio-status": HTMLParagraphElement;
  "audio-monitor-section": HTMLElement;
  "audio-monitor-controls": HTMLFieldSetElement;
  "monitor-mode": HTMLSelectElement;
  "monitor-blend-controls": HTMLDivElement;
  "monitor-ref-gain": HTMLInputElement;
  "monitor-ref-gain-value": HTMLOutputElement;
  "monitor-self-gain": HTMLInputElement;
  "monitor-self-gain-value": HTMLOutputElement;
  "monitor-status": HTMLParagraphElement;
  "offset-controls": HTMLFieldSetElement;
  "library-panel": HTMLElement;
  "storage-status": HTMLParagraphElement;
  "library": HTMLSelectElement;
  "open-library": HTMLButtonElement;
  "select-video": HTMLButtonElement;
  "select-self-video": HTMLButtonElement;
  "open-preparation": HTMLButtonElement;
  "preparation-panel": HTMLElement;
  "preparation-plan": HTMLDetailsElement;
  "preparation-name": HTMLInputElement;
  "preparation-danced": HTMLInputElement;
  "open-cloud": HTMLButtonElement;
  "try-demo": HTMLButtonElement;
  "clear-demo": HTMLButtonElement;
  "demo-strip": HTMLElement;
  "demo-summary": HTMLParagraphElement;
  "demo-markers": HTMLDivElement;
  "demo-align": HTMLButtonElement;
  "demo-loop": HTMLButtonElement;
  "reference-picker": HTMLDetailsElement;
  "self-picker": HTMLDetailsElement;
  "reference-selection": HTMLSpanElement;
  "self-selection": HTMLSpanElement;
  "reference-file-hint": HTMLParagraphElement;
  "self-file-hint": HTMLParagraphElement;
  "backup": HTMLButtonElement;
  "restore": HTMLInputElement;
  "controls": HTMLFieldSetElement;
  "reference-file": HTMLInputElement;
  "start": HTMLInputElement;
  "end": HTMLInputElement;
  "rate": HTMLSelectElement;
  "countdown": HTMLSelectElement;
  "reference-mirror": HTMLInputElement;
  "self-mirror": HTMLInputElement;
  "preview-mirror": HTMLInputElement;
  "camera": HTMLButtonElement;
  "camera-facing": HTMLSelectElement;
  "preview-frame": HTMLDivElement;
  "new-take": HTMLButtonElement;
  "capture": HTMLButtonElement;
  "confirm-link": HTMLButtonElement;
  "self-file": HTMLInputElement;
  "confirm-take": HTMLButtonElement;
  "reference": HTMLVideoElement;
  "self": HTMLVideoElement;
  "preview": HTMLVideoElement;
  "practice": HTMLFieldSetElement;
  "video-title": HTMLInputElement;
  "save-title": HTMLButtonElement;
  "practice-rate": HTMLSelectElement;
  "pitch-status": HTMLParagraphElement;
  "practice-mirror": HTMLInputElement;
  "practice-canvas": HTMLCanvasElement;
  "set-a": HTMLButtonElement;
  "set-b": HTMLButtonElement;
  "loop": HTMLButtonElement;
  "mark": HTMLButtonElement;
  "loop-status": HTMLParagraphElement;
  "gesture-remote-panel": HTMLElement;
  "gesture-remote-toggle": HTMLButtonElement;
  "gesture-remote-status": HTMLParagraphElement;
  "gesture-remote-progress": HTMLProgressElement;
  "gesture-remote-cooldown": HTMLParagraphElement;
  "gesture-remote-preview": HTMLVideoElement;
  "gesture-action-replay": HTMLButtonElement;
  "gesture-action-toggle": HTMLButtonElement;
  "gesture-action-rate": HTMLButtonElement;
  "ramp-panel": HTMLElement;
  "ramp-controls": HTMLFieldSetElement;
  "ramp-enabled": HTMLInputElement;
  "ramp-config": HTMLDivElement;
  "ramp-start": HTMLInputElement;
  "ramp-target": HTMLInputElement;
  "ramp-mode": HTMLSelectElement;
  "ramp-step-label": HTMLLabelElement;
  "ramp-step": HTMLInputElement;
  "ramp-rounds-label": HTMLLabelElement;
  "ramp-rounds": HTMLInputElement;
  "ramp-rest-mode": HTMLSelectElement;
  "ramp-rest-beats-label": HTMLLabelElement;
  "ramp-rest-beats": HTMLInputElement;
  "ramp-rest-seconds-label": HTMLLabelElement;
  "ramp-rest-seconds": HTMLInputElement;
  "ramp-plan": HTMLParagraphElement;
  "ramp-status": HTMLParagraphElement;
  "ramp-countdown": HTMLParagraphElement;
  "ramp-progress": HTMLProgressElement;
  "ramp-start-btn": HTMLButtonElement;
  "ramp-pause-btn": HTMLButtonElement;
  "ramp-stop-btn": HTMLButtonElement;
  "ramp-reset-btn": HTMLButtonElement;
  "marker-form": HTMLFormElement;
  "marker-title": HTMLInputElement;
  "marker-start": HTMLInputElement;
  "marker-end": HTMLInputElement;
  "marker-note": HTMLTextAreaElement;
  "cancel-marker": HTMLButtonElement;
  "markers": HTMLUListElement;
  "copy-reference": HTMLButtonElement;
  "remove-copy": HTMLButtonElement;
  "takes": HTMLUListElement;
  "compare": HTMLFieldSetElement;
  "auto-sync": HTMLButtonElement;
  "auto-sync-undo": HTMLButtonElement;
  "auto-sync-status": HTMLParagraphElement;
  "offset": HTMLInputElement;
  "waveform-timeline": HTMLDivElement;
  "waveform-timeline-canvas": HTMLCanvasElement;
  "waveform-timeline-status": HTMLSpanElement;
  "scrub": HTMLInputElement;
  "comparison-frame-controls": HTMLDivElement;
  "frame-prev": HTMLButtonElement;
  "frame-next": HTMLButtonElement;
  "frame-readout": HTMLSpanElement;
  "snapshot-export": HTMLButtonElement;
  "side-snapshot": HTMLButtonElement;
  "overlay-snapshot": HTMLButtonElement;
  "intersection": HTMLParagraphElement;
  "diff-hotspots-analyze": HTMLButtonElement;
  "diff-hotspots-status": HTMLParagraphElement;
  "diff-hotspots-list": HTMLOListElement;
  "play": HTMLButtonElement;
  "overlay-play": HTMLButtonElement;
  "export": HTMLButtonElement;
  // 疊影共用來源與控制流程，獨立畫布避免把透明度寫進 VS 輸出。
  "overlay-canvas": HTMLCanvasElement;
  "overlay-opacity": HTMLInputElement;
  "overlay-opacity-value": HTMLOutputElement;
  "overlay-empty": HTMLParagraphElement;
  "export-controls": HTMLFieldSetElement;
  "export-layout": HTMLSelectElement;
  "overlay-layout": HTMLFieldSetElement;
  // 缺片時仍可讀取原因，顯示狀態與滑桿可用性分開。
  "overlay-layout-status": HTMLParagraphElement;
  "overlay-auto-align": HTMLButtonElement;
  "overlay-auto-align-status": HTMLParagraphElement;
  "overlay-layout-reset": HTMLButtonElement;
  "overlay-reference-scale": HTMLInputElement;
  "overlay-reference-scale-value": HTMLOutputElement;
  "overlay-reference-x": HTMLInputElement;
  "overlay-reference-x-value": HTMLOutputElement;
  "overlay-reference-y": HTMLInputElement;
  "overlay-reference-y-value": HTMLOutputElement;
  "overlay-self-scale": HTMLInputElement;
  "overlay-self-scale-value": HTMLOutputElement;
  "overlay-self-x": HTMLInputElement;
  "overlay-self-x-value": HTMLOutputElement;
  "overlay-self-y": HTMLInputElement;
  "overlay-self-y-value": HTMLOutputElement;
  // 額外試看共用來源；獨立畫布與控制避免把裁切寫入原並排輸出。
  "adjusted-side-canvas": HTMLCanvasElement;
  "adjusted-side-empty": HTMLParagraphElement;
  "adjusted-side-layout": HTMLFieldSetElement;
  "adjusted-side-status": HTMLParagraphElement;
  "adjusted-side-reset": HTMLButtonElement;
  "adjusted-reference-scale": HTMLInputElement;
  "adjusted-reference-scale-value": HTMLOutputElement;
  "adjusted-reference-x": HTMLInputElement;
  "adjusted-reference-x-value": HTMLOutputElement;
  "adjusted-reference-y": HTMLInputElement;
  "adjusted-reference-y-value": HTMLOutputElement;
  "adjusted-self-scale": HTMLInputElement;
  "adjusted-self-scale-value": HTMLOutputElement;
  "adjusted-self-x": HTMLInputElement;
  "adjusted-self-x-value": HTMLOutputElement;
  "adjusted-self-y": HTMLInputElement;
  "adjusted-self-y-value": HTMLOutputElement;
  "loupe-controls": HTMLFieldSetElement;
  "loupe-status": HTMLParagraphElement;
  "loupe-full": HTMLButtonElement;
  "loupe-footwork": HTMLButtonElement;
  "loupe-upper-frame": HTMLButtonElement;
  "loupe-zoom": HTMLInputElement;
  "loupe-zoom-value": HTMLOutputElement;
  "loupe-pan-x": HTMLInputElement;
  "loupe-pan-x-value": HTMLOutputElement;
  "loupe-pan-y": HTMLInputElement;
  "loupe-pan-y-value": HTMLOutputElement;
  "loupe-export": HTMLInputElement;
  "loupe-reset": HTMLButtonElement;
  "canvas": HTMLCanvasElement;
  "progress": HTMLProgressElement;
  "take-download": HTMLAnchorElement;
  "partial-download": HTMLAnchorElement;
  "output-download": HTMLAnchorElement;
  "share": HTMLButtonElement;
  "output": HTMLVideoElement;
  "output-status": HTMLParagraphElement;
  "contact-sheet-section": HTMLElement;
  "contact-sheet-controls": HTMLFieldSetElement;
  "contact-sheet-mode": HTMLSelectElement;
  "contact-sheet-layout": HTMLSelectElement;
  "contact-sheet-eight": HTMLSelectElement;
  "contact-sheet-export": HTMLButtonElement;
  "contact-sheet-download": HTMLAnchorElement;
  "contact-sheet-status": HTMLParagraphElement;
  "contact-sheet-preview": HTMLImageElement;
  "diagnostics": HTMLPreElement;
  "beat-guide": HTMLInputElement;
  "beat-guide-status": HTMLParagraphElement;
  "open-feedback": HTMLButtonElement;
  "feedback-dialog": HTMLDialogElement;
  "feedback-note": HTMLTextAreaElement;
  "feedback-preview": HTMLTextAreaElement;
  "feedback-status": HTMLParagraphElement;
  "feedback-copy": HTMLButtonElement;
  "feedback-select": HTMLButtonElement;
  "feedback-stop": HTMLButtonElement;
  "feedback-close": HTMLButtonElement;
  "voice-cue-section": HTMLElement;
  "voice-cue-toggle": HTMLInputElement;
  "voice-cue-privacy": HTMLParagraphElement;
  "voice-cue-status": HTMLParagraphElement;
  "open-qr-card": HTMLButtonElement;
  "qr-card-dialog": HTMLDialogElement;
  "qr-card-title": HTMLInputElement;
  "qr-card-bpm": HTMLInputElement;
  "qr-card-first-sec": HTMLInputElement;
  "qr-card-count-in": HTMLSelectElement;
  "qr-card-include-notes": HTMLInputElement;
  "qr-card-marker-list": HTMLDivElement;
  "qr-card-quick-start": HTMLInputElement;
  "qr-card-quick-title": HTMLInputElement;
  "qr-card-quick-note": HTMLInputElement;
  "qr-card-add-quick": HTMLButtonElement;
  "qr-card-generate": HTMLButtonElement;
  "qr-card-status": HTMLParagraphElement;
  "qr-card-svg-box": HTMLDivElement;
  "qr-card-payload-preview": HTMLTextAreaElement;
  "qr-card-download-svg": HTMLButtonElement;
  "qr-card-copy-payload": HTMLButtonElement;
  "qr-card-import-input": HTMLTextAreaElement;
  "qr-card-import-scan-wrap": HTMLDivElement;
  "qr-card-scan-file": HTMLInputElement;
  "qr-card-import-preview-btn": HTMLButtonElement;
  "qr-card-import-status": HTMLParagraphElement;
  "qr-card-import-readable": HTMLDivElement;
  "qr-card-import-confirm": HTMLButtonElement;
  "qr-card-stop": HTMLButtonElement;
  "qr-card-close": HTMLButtonElement;
  "clip-trim-panel": HTMLDetailsElement;
  "clip-trim-controls": HTMLFieldSetElement;
  "clip-trim-source-info": HTMLParagraphElement;
  "clip-trim-start": HTMLInputElement;
  "clip-trim-end": HTMLInputElement;
  "clip-trim-from-segment": HTMLButtonElement;
  "clip-trim-set-start": HTMLButtonElement;
  "clip-trim-set-end": HTMLButtonElement;
  "clip-trim-prefer-remux": HTMLInputElement;
  "clip-trim-plan": HTMLParagraphElement;
  "clip-trim-run": HTMLButtonElement;
  "clip-trim-cancel": HTMLButtonElement;
  "clip-trim-progress": HTMLProgressElement;
  "clip-trim-status": HTMLParagraphElement;
  "clip-trim-result": HTMLDivElement;
  "clip-trim-result-summary": HTMLParagraphElement;
  "clip-trim-download": HTMLAnchorElement;
  "clip-trim-use-reference": HTMLButtonElement;
  "clip-trim-discard": HTMLButtonElement;
}
export interface QrNoteCardMarker { startMs: number; endMs?: number; title: string; note?: string }
export interface QrNoteCard { format: 'dance-stamp-qr-card'; schemaVersion: 1; title: string; bpm?: number; firstBeatMs?: number; countInBeats?: 0 | 4 | 8; markers: QrNoteCardMarker[] }
export interface QrNoteCardInput { title: unknown; bpm?: unknown; firstBeatMs?: unknown; countInBeats?: unknown; markers?: unknown }
export interface BeatGrid { bpm: number; firstBeatMs: number; countInBeats: number }
export type TempoRampMode = 'step' | 'rounds';
export type TempoRampRestMode = 'beats' | 'seconds';
export type TempoRampPhase = 'idle' | 'playing' | 'resting' | 'paused' | 'completed' | 'cancelled';
export interface TempoRampConfig { startRate: number; targetRate: number; mode: TempoRampMode; step: number; rounds: number; restMode: TempoRampRestMode; restBeats: number; restSeconds: number; bpm?: number }
export interface TempoRampRestPlan { mode: TempoRampRestMode; beats: number; intervalMs: number; durationMs: number }
export interface TempoRampState { phase: TempoRampPhase; config: TempoRampConfig; schedule: number[]; roundIndex: number; completedRounds: number; currentRate: number; nextRoundIndex: number | null; nextRate: number | null; restDurationMs: number; restRemainingMs: number; restBeatTotal: number; restBeatIntervalMs: number; restBeatRemaining: number; pausedFrom: 'playing' | 'resting' | null }
export type TempoRampEvent = { type: 'START' } | { type: 'ROUND_ENDED' } | { type: 'REST_TICK'; remainingMs: number } | { type: 'PAUSE' } | { type: 'RESUME' } | { type: 'CANCEL' } | { type: 'RESET' };
export type VideoRole = 'lead' | 'follow' | 'solo' | 'unspecified';
export interface Video { id: string; title: string; durationMs: number; revision: number; teacher?: string; danceStyle?: string; recordedDate?: string; beatGrid?: BeatGrid; role?: VideoRole; angleLabel?: string }
export interface Asset { id: string; videoId?: string; kind: 'reference' | 'take' | 'vs'; byteLength: number; mimeType: string; originalName?: string; durationMs?: number; mediaIncluded?: boolean; state?: 'session-only' | 'copying' | 'ready' | 'missing' | 'interrupted' | 'failed'; storageKind?: 'session' | 'indexeddb' | 'external' }
export interface Marker { id: string; videoId: string; startMs: number; endMs?: number; title: string; note: string; revision: number; moveId?: string }
export interface Move { id: string; name: string; danceStyle: string; status: 'wanted' | 'practicing' | 'learned'; revision: number }
export interface PartyGoal { partyName: string; targetDate: string; targetMoveIds: string[]; customTargets: string[]; updatedAt: string }
export interface PartyGoalState { revision: number; goal: PartyGoal | null }
export interface ShareSelection { videoIds: string[]; markerIds: string[]; takeIds: string[]; exportIds: string[]; fields: string[] }

export interface Take { id: string; referenceVideoId: string; cameraAssetId: string; referenceStartMs: number; referenceEndMs: number; rate: number; state: 'recording' | 'ready' | 'interrupted' | 'failed'; createdAt: string; captureTiming?: CaptureTiming; beatGrid?: BeatGrid }

export interface Recipe { id: string; takeId: string; offsetMs: number; referenceMirror: boolean; selfMirror: boolean; layout: 'side-by-side'; audioSource: 'reference'; revision: number }
export interface OverlayPresentation { layout: 'overlay'; opacity: number; reference: { scale: number; x: number; y: number }; self: { scale: number; x: number; y: number } }
export interface Artifact { presentation?: OverlayPresentation; id: string; recipeId: string; recipeRevision: number; assetId: string; mimeType: string; state: 'ready' | 'interrupted' | 'failed'; createdAt: string }
export interface Library { format: string; schemaVersion: number; kind: string; exportedAt: string; sourceLibraryId: string; videos: Video[]; assets: Asset[]; markers: Marker[]; takes: Take[]; recipes: Recipe[]; exports: Artifact[]; moves: Move[]; preparations: Preparation[] }
export interface LibraryState { revision: number; data: Library }
export type LoupePreset = 'full' | 'footwork' | 'upper-frame'
export interface LoupeState { preset: LoupePreset; zoom: number; panX: number; panY: number }
export interface Comparison { startMs: number; endMs: number; rate: number; offsetMs: number; selfDurationMs: number; referenceMirror: boolean; selfMirror: boolean }
// 匯入原片沒有原生錄製觀測；允許缺欄，不能用檔案建立時間偽造同步資料。
export interface CaptureTiming { recorderRequestedMs: number; recorderStartedMs?: number; referencePlayResolvedMs?: number; referenceAtPlayMs?: number }
// 準備與跟跳回報是一份快照；不依播放推算本人動作。
export interface Preparation { id: string; videoId: string; title: string; reason: string; targetStartMs: number; targetEndMs: number; starterStartMs: number; starterEndMs: number; rate: number; mirror: boolean; context: 'home' | 'out' | 'venue' | ''; place: string; step: number; phase: 'planned' | 'preparing' | 'ready' | 'completed'; revision: number; createdAt: string; danced?: boolean; rating?: '' | 'better' | 'same' | 'stuck'; note?: string; mastery?: boolean; completedAt?: string }
// 僅原聲音守門已拒絕時保存；null表示短路未讀，不是0或清理後回填，非finite用字串保留。
// 原拒絕決定後的一次非原子原始輸出鐘；0／舊值仍保留，unsupported與失敗不猜聲音位置。
export interface CaptureAudioOutputObservation {
  readBeforeMs: number | string | null; readAfterMs: number | string | null;
  timestampStatus: 'unsupported' | 'returned' | 'error'; contextTime: number | string | null; performanceTime: number | string | null;
  baseLatency: number | string | null; outputLatency: number | string | null; sampleRate: number | string | null; errors: string[];
}
// 實際決定用的clock另存，不能拿決定後的outputObservation冒充此次判定讀值。
export interface CaptureAudioDecisionClock {
  mode: 'state-only' | 'render-fallback' | 'presentation-interval' | 'presentation-unconfirmed'; reason: string;
  contextTime: number | string | null; performanceTime: number | string | null; readAtMs: number | string | null; renderPcmElapsedMs: number | string | null;
  lowerTime: number | null; upperTime: number | null; lowerElapsedMs: number | null; upperElapsedMs: number | null;
}
export interface CaptureAudioGuardFailure {
  reason: 'context-not-running' | 'clock-drift' | 'output-clock-unconfirmed'; state: AudioContextState;
  referenceTime: number | string | null; audioTime: number | string | null;
  mappedElapsedMs: number | string | null; pcmElapsedMs: number | string | null;
  captureAudioAt: number | string; startMs: number; rate: number; expectedDurationMs: number; postDecisionAtMs: number | string;
  outputObservation: CaptureAudioOutputObservation; decisionClock: CaptureAudioDecisionClock;
}
export interface CaptureInfo extends Partial<CaptureTiming> { rate?: number; interrupted?: boolean; mime?: string; durationMs?: number; audioGuardFailure?: CaptureAudioGuardFailure }
export type AutoSyncRefusalReason =
  | 'no-audio-track'
  | 'segment-too-short'
  | 'insufficient-onset-energy'
  | 'ambiguous-periodic-peaks'
  | 'low-correlation'
  | 'empty-intersection'
  | 'unsupported-or-cancelled';
export interface AutoSyncResult {
  confident: boolean;
  reason: AutoSyncRefusalReason | null;
  offsetMs: number | null;
  correlation: number;
  psr: number;
  peakRatio: number;
  secondPeak: number;
  overlapMs: number;
  rate: number;
}
export interface AutoSyncWorkerDiagnostics {
  elapsedMs?: number;
  ownerElapsedMs?: number;
  cleanupCallsCompleted?: boolean;
  cleanupErrors?: { name: string; error: string }[];
  refWindowMs?: { startMs: number; endMs: number } | null;
  selfWindowMs?: { startMs: number; endMs: number } | null;
  refWaveform?: { bins: Float32Array; startMs: number; endMs: number } | null;
  workerTermination?: { called: boolean; returned: boolean };
  ownerCleanupErrors?: { name: string; error: string }[];
}
export interface AutoSyncDiagnostics {
  confident: boolean;
  reason: AutoSyncRefusalReason | null;
  offsetMs: number | null;
  correlation?: number;
  psr?: number;
  peakRatio?: number;
  overlapMs?: number;
  rate?: number;
  elapsedMs?: number;
}
export interface ExportInfo { presentation?: OverlayPresentation; loupe?: LoupeState; backend?: 'explicit-pts'; maxRenderGapMs?: number; elapsedMs?: number; observedMaxDriftMs?: number; mime: string; bytes: number; requestedWidth: number; requestedHeight: number; recipe: Comparison; decodedDurationMs?: number }
export interface Diagnostics { exportFailure?: unknown; autoSync?: AutoSyncDiagnostics | null; stage: string; camera: Partial<MediaTrackSettings> | null; capture: CaptureInfo | null; export: ExportInfo | null; audioPath?: string; lastError?: string; chunkCleanup?: string; preview?: {elapsedMs: number; observedMaxDriftMs: number} }
