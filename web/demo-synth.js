/* 檔案用途：瀏覽器端零上傳合成 Salsa 雙片範例（幾何舞者畫面＋WebAudio 鼓點＋WebM 封裝）與不覆蓋護欄。所在層：媒體與範例資料。主要關聯：main.js、library.js、recorder.js。 */
import { validateBackup } from './library.js';
import { mediaAction, record } from './recorder.js';

// 固定命名空間 UUID 讓清除護欄能精確辨識範例紀錄，絕不誤刪使用者的私人筆記或媒體。
export const DEMO_IDS = Object.freeze({
  sourceLibraryId: 'd3a00000-0000-4000-8000-000000000000',
  videoId: 'd3a00000-0000-4000-8000-000000000001',
  referenceAssetId: 'd3a00000-0000-4000-8000-000000000002',
  selfAssetId: 'd3a00000-0000-4000-8000-000000000003',
  takeId: 'd3a00000-0000-4000-8000-000000000004',
  recipeId: 'd3a00000-0000-4000-8000-000000000005',
  moveBasicId: 'd3a00000-0000-4000-8000-000000000006',
  moveTurnId: 'd3a00000-0000-4000-8000-000000000007',
  markerEight1Id: 'd3a00000-0000-4000-8000-000000000011',
  markerEight2Id: 'd3a00000-0000-4000-8000-000000000012',
  markerOffsetId: 'd3a00000-0000-4000-8000-000000000013',
});

/** @type {Set<string>} */
const DEMO_ID_SET = new Set(Object.values(DEMO_IDS));

// 160 BPM 讓一組 Salsa 8 拍剛好 3.000 秒、兩組共 6.000 秒；練習片多出 250ms 準備拍與 150ms 尾韻，對齊後仍保留完整 6 秒共同區間。
export const DEMO_SPEC = Object.freeze({
  width: 480,
  height: 360,
  fps: 24,
  bpm: 160,
  beats: 16,
  fallbackBeats: 8,
  sampleRate: 48_000,
  practiceOffsetMs: 250,
  practiceTailMs: 150,
  referenceDurationMs: 6_000,
  selfDurationMs: 6_400,
  keyframeInterval: 24,
});

const TABLES = /** @type {const} */ (['videos', 'assets', 'markers', 'takes', 'recipes', 'exports', 'moves', 'preparations']);

/** @param {string} id */
export function isDemoId(id) {
  return DEMO_ID_SET.has(id);
}

/** @param {import('./types').Library} library */
export function hasUserData(library) {
  return TABLES.some(table => library[table].some(row => !isDemoId(row.id)));
}

/**
 * 檢查資料負載是否夾帶任何內建範例 UUID，供寫入 IndexedDB 前作最後一道硬阻斷防線。
 * @param {import('./types').Library} library
 */
export function hasDemoRecords(library) {
  if (typeof library.sourceLibraryId === 'string' && isDemoId(library.sourceLibraryId)) return true;
  return TABLES.some(table => library[table].some(row => isDemoId(row.id)));
}

/** @param {import('./types').Library} library */
export function stripDemoRecords(library) {
  const cleaned = structuredClone(library);
  // 只依固定範例 UUID 移除範例項目；逐欄過濾以保留各表精確型別，避免依賴型別斷言。
  cleaned.videos = cleaned.videos.filter(row => !isDemoId(row.id));
  cleaned.assets = cleaned.assets.filter(row => !isDemoId(row.id));
  cleaned.markers = cleaned.markers.filter(row => !isDemoId(row.id));
  cleaned.takes = cleaned.takes.filter(row => !isDemoId(row.id));
  cleaned.recipes = cleaned.recipes.filter(row => !isDemoId(row.id));
  cleaned.exports = cleaned.exports.filter(row => !isDemoId(row.id));
  cleaned.moves = cleaned.moves.filter(row => !isDemoId(row.id));
  cleaned.preparations = cleaned.preparations.filter(row => !isDemoId(row.id));
  return cleaned;
}

/**
 * 檢查是否允許進入內建範例模式，防止覆蓋草稿、未確認交易或進行中的相機工作。
 * @param {{ busy?: boolean, hasCamera?: boolean, storageBlocked?: boolean, hasDrafts?: boolean, hasSessionMedia?: boolean, userConfirmedReplace?: boolean }} context
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function guardDemoActivation(context) {
  if (context.storageBlocked) {
    return { ok: false, reason: '保存狀態尚未確認，請先另存現有資料並重新開啟頁面，再試用內建範例。' };
  }
  if (context.busy || context.hasCamera) {
    return { ok: false, reason: '目前有其他操作或相機正在進行，請先停止後再載入內建範例。' };
  }
  if (context.hasDrafts) {
    return { ok: false, reason: '尚有未保存的編輯草稿或對話框開啟中，請先保存或取消，再載入內建範例。' };
  }
  if (context.hasSessionMedia && !context.userConfirmedReplace) {
    return { ok: false, reason: '已取消切換，保留您目前開啟的影片與比較畫面。' };
  }
  return { ok: true };
}

/**
 * 建立通過 validateBackup 驗證的內建範例筆記庫（僅供記憶體沙盒預覽，不寫入 IndexedDB）。
 * @param {{ referenceByteLength: number, referenceMimeType: string, referenceDurationMs: number, selfByteLength: number, selfMimeType: string, selfDurationMs: number }} media
 * @returns {import('./types').Library}
 */
export function buildDemoLibrary(media) {
  const refMs = media.referenceDurationMs;
  const selfMs = media.selfDurationMs;
  const hasSecondEight = refMs >= 4_500;
  const eight1End = Math.min(3_000, refMs);
  /** @type {import('./types').Marker[]} */
  const markers = [
    {
      id: DEMO_IDS.markerEight1Id,
      videoId: DEMO_IDS.videoId,
      startMs: 0,
      endMs: eight1End,
      title: '第 1 組八拍 · 基本步',
      note: '1 左腳前踩（橘色）、5 右腳後踩（藍色）。練習片晚 0.250 秒起跳，按「＋50 毫秒」五次即可對齊第 1 拍。',
      revision: 1,
      moveId: DEMO_IDS.moveBasicId,
    },
  ];
  if (hasSecondEight) {
    markers.push({
      id: DEMO_IDS.markerEight2Id,
      videoId: DEMO_IDS.videoId,
      startMs: 3_000,
      endMs: refMs,
      title: '第 2 組八拍 · 右側開門轉',
      note: '第 11–13 拍右臂高舉畫弧，適合切換 0.5× 慢速與左右鏡像，比較雙臂高度與時間差。',
      revision: 1,
      moveId: DEMO_IDS.moveTurnId,
    });
  }
  if (DEMO_SPEC.practiceOffsetMs < refMs) {
    markers.push({
      id: DEMO_IDS.markerOffsetId,
      videoId: DEMO_IDS.videoId,
      startMs: DEMO_SPEC.practiceOffsetMs,
      title: '對齊提示（+0.250 秒）',
      note: '練習片前 0.250 秒為預備晃動，將偏移設為 +0.250 秒後可驗證並排與疊影的鼓點重合。',
      revision: 1,
    });
  }

  /** @type {import('./types').Library} */
  const raw = {
    format: 'dance-stamp',
    schemaVersion: 3,
    kind: 'backup',
    exportedAt: '2026-12-29T00:00:00.000Z',
    sourceLibraryId: DEMO_IDS.sourceLibraryId,
    videos: [
      {
        id: DEMO_IDS.videoId,
        title: '內建範例 · Salsa 8 拍（合成）',
        durationMs: refMs,
        revision: 1,
        teacher: '內建幾何舞者（合成）',
        danceStyle: 'Salsa',
        recordedDate: '2026-12-29',
        beatGrid: { bpm: DEMO_SPEC.bpm, firstBeatMs: 0, countInBeats: 4 },
      },
    ],
    moves: [
      { id: DEMO_IDS.moveBasicId, name: 'Basic Step 基本步', danceStyle: 'Salsa', status: 'practicing', revision: 1 },
      { id: DEMO_IDS.moveTurnId, name: 'Open Turn 開門轉', danceStyle: 'Salsa', status: 'wanted', revision: 1 },
    ],
    assets: [
      {
        id: DEMO_IDS.referenceAssetId,
        videoId: DEMO_IDS.videoId,
        kind: 'reference',
        byteLength: media.referenceByteLength,
        mimeType: media.referenceMimeType,
        durationMs: refMs,
        mediaIncluded: false,
      },
      {
        id: DEMO_IDS.selfAssetId,
        kind: 'take',
        byteLength: media.selfByteLength,
        mimeType: media.selfMimeType,
        durationMs: selfMs,
        mediaIncluded: false,
      },
    ],
    markers,
    takes: [
      {
        id: DEMO_IDS.takeId,
        referenceVideoId: DEMO_IDS.videoId,
        cameraAssetId: DEMO_IDS.selfAssetId,
        referenceStartMs: 0,
        referenceEndMs: refMs,
        rate: 1,
        state: 'ready',
        createdAt: '2026-12-29T00:00:00.000Z',
      },
    ],
    recipes: [
      {
        id: DEMO_IDS.recipeId,
        takeId: DEMO_IDS.takeId,
        offsetMs: 0,
        referenceMirror: false,
        selfMirror: false,
        layout: 'side-by-side',
        audioSource: 'reference',
        revision: 1,
      },
    ],
    exports: [],
    preparations: [],
  };
  const validated = validateBackup(raw);
  // validateBackup 會去除本機執行期狀態，補回 session-only 才能如實顯示「未寫入本機庫」。
  for (const asset of validated.assets) {
    asset.state = 'session-only';
    asset.storageKind = 'session';
  }
  return validated;
}

/** @param {number} x */
function smooth(x) {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

/**
 * 計算正規化座標系的高對比幾何舞者關節位置（中心 x=0、腳底約 y=0、頭頂約 y=-1.0）。
 * 明確區分左右手腳與不對稱頭部指向，讓鏡像切換與疊影偏移一眼就能看懂。
 * @param {number} timeSec
 * @param {'reference' | 'practice'} variant
 * @param {number} [bpm]
 */
export function computeDancerPose(timeSec, variant, bpm = DEMO_SPEC.bpm) {
  const isPractice = variant === 'practice';
  const offsetSec = isPractice ? DEMO_SPEC.practiceOffsetMs / 1000 : 0;
  const danceTime = timeSec - offsetSec;
  const beatDuration = 60 / bpm;

  if (danceTime < 0) {
    const prepBounce = Math.sin(timeSec * Math.PI * 8) * 0.018;
    return {
      isPrep: true,
      beat: 0,
      eight: 1,
      beatInEight: 0,
      hipX: 0,
      hipY: -0.42 + prepBounce,
      head: { x: 0, y: -0.9 + prepBounce },
      nose: { x: 0.06, y: -0.9 + prepBounce },
      ponytail: { x: -0.095, y: -0.93 + prepBounce },
      neck: { x: 0, y: -0.78 + prepBounce },
      leftShoulder: { x: -0.14, y: -0.74 + prepBounce },
      rightShoulder: { x: 0.14, y: -0.74 + prepBounce },
      leftHip: { x: -0.085, y: -0.42 + prepBounce },
      rightHip: { x: 0.085, y: -0.42 + prepBounce },
      leftElbow: { x: -0.26, y: -0.6 + prepBounce },
      leftWrist: { x: -0.31, y: -0.48 + prepBounce },
      rightElbow: { x: 0.26, y: -0.6 + prepBounce },
      rightWrist: { x: 0.31, y: -0.48 + prepBounce },
      leftKnee: { x: -0.11, y: -0.22 + prepBounce * 0.5 },
      leftAnkle: { x: -0.11, y: -0.02 },
      rightKnee: { x: 0.11, y: -0.22 + prepBounce * 0.5 },
      rightAnkle: { x: 0.11, y: -0.02 },
      activeFoot: /** @type {'left' | 'right' | null} */ (null),
    };
  }

  const beatFloat = danceTime / beatDuration;
  const beatIndex = Math.floor(beatFloat);
  const eight = Math.floor(beatIndex / 8) + 1;
  const beatInEight = (beatIndex % 8) + 1;
  const frac = beatFloat - beatIndex;
  const phase = ((beatFloat % 8) + 8) % 8;
  const isTurnPhrase = eight % 2 === 0;
  // 練習片故意保留約 12% 步幅放大與略低舉手，讓疊影比較能看見真實差異而非完全重合。
  const strideScale = isPractice ? 1.12 : 1;
  const armHeightScale = isPractice ? 0.88 : 1;

  // Salsa On-1 基礎重心：1-3 往左前踩、5-7 往右後踩；第 2 組八拍加入橫向側開與高舉畫弧。
  let hipX = 0;
  let leftFootX = -0.12;
  let leftFootY = 0;
  let rightFootX = 0.12;
  let rightFootY = 0;
  let leftArmX = -0.34;
  let leftArmY = -0.58;
  let rightArmX = 0.34;
  let rightArmY = -0.58;
  let headTilt = 0;
  /** @type {'left' | 'right' | null} */
  let activeFoot = null;

  if (!isTurnPhrase) {
    if (phase < 4) {
      const stepIn = smooth(phase / 0.65);
      const stepBack = smooth((phase - 2.0) / 0.7);
      const env = stepIn * (1 - stepBack);
      hipX = -0.07 * env * strideScale;
      leftFootX = (-0.12 - 0.16 * env) * strideScale;
      leftFootY = -0.06 * Math.sin(Math.min(1, phase / 0.8) * Math.PI) - 0.03 * env;
      rightFootX = 0.12 + 0.03 * env;
      leftArmX = -0.32 - 0.08 * env;
      leftArmY = -0.56 - 0.16 * env * armHeightScale;
      rightArmX = 0.24 - 0.06 * env;
      rightArmY = -0.62 - 0.24 * env * armHeightScale;
      headTilt = -0.04 * env;
      activeFoot = phase < 1.5 || (phase >= 2 && phase < 3) ? 'left' : 'right';
    } else {
      const p = phase - 4;
      const stepIn = smooth(p / 0.65);
      const stepBack = smooth((p - 2.0) / 0.7);
      const env = stepIn * (1 - stepBack);
      hipX = 0.07 * env * strideScale;
      rightFootX = (0.12 + 0.16 * env) * strideScale;
      rightFootY = -0.06 * Math.sin(Math.min(1, p / 0.8) * Math.PI) - 0.03 * env;
      leftFootX = -0.12 - 0.03 * env;
      leftArmX = -0.24 + 0.06 * env;
      leftArmY = -0.62 - 0.22 * env * armHeightScale;
      rightArmX = 0.34 + 0.08 * env;
      rightArmY = -0.54 - 0.14 * env * armHeightScale;
      headTilt = 0.04 * env;
      activeFoot = p < 1.5 || (p >= 2 && p < 3) ? 'right' : 'left';
    }
  } else {
    // 第 2 組八拍：橫向側踏＋右臂高舉過頭大畫弧，強化左右不對稱與鏡像辨識度。
    const arcEnv = smooth(phase / 1.5) * (1 - smooth((phase - 6.0) / 1.4));
    const arcAngle = smooth((phase - 1.5) / 3.5) * Math.PI;
    hipX = Math.sin((phase / 8) * Math.PI * 2) * 0.14 * strideScale;
    leftFootX = (-0.18 - 0.12 * Math.max(0, Math.sin((phase / 4) * Math.PI))) * strideScale;
    rightFootX = (0.18 + 0.12 * Math.max(0, -Math.sin((phase / 4) * Math.PI))) * strideScale;
    leftFootY = -0.05 * Math.max(0, Math.cos(phase * Math.PI));
    rightFootY = -0.05 * Math.max(0, -Math.cos(phase * Math.PI));
    leftArmX = -0.44 - 0.05 * arcEnv;
    leftArmY = -0.52 - 0.08 * Math.sin(phase * 0.9);
    rightArmX = 0.18 + Math.cos(arcAngle) * 0.28 * strideScale;
    rightArmY = -0.68 - Math.sin(arcAngle) * 0.42 * armHeightScale;
    headTilt = 0.07 * Math.sin(arcAngle);
    activeFoot = beatInEight % 2 === 1 ? 'left' : 'right';
  }

  // 每拍輕微膝蓋彈跳，對齊鼓點瞬間。
  const bounce = Math.sin(frac * Math.PI) * 0.025;
  const hipY = -0.42 + bounce;
  const shoulderY = -0.74 + bounce * 0.9;
  const headX = hipX * 0.65 + headTilt;
  const headY = -0.9 + bounce * 0.85;

  const leftShoulder = { x: hipX * 0.55 - 0.14, y: shoulderY };
  const rightShoulder = { x: hipX * 0.55 + 0.14, y: shoulderY };
  const leftHip = { x: hipX - 0.085, y: hipY };
  const rightHip = { x: hipX + 0.085, y: hipY };

  const leftElbow = {
    x: (leftShoulder.x + leftArmX) / 2 - 0.05,
    y: (leftShoulder.y + leftArmY) / 2 + 0.05,
  };
  const rightElbow = {
    x: (rightShoulder.x + rightArmX) / 2 + 0.05,
    y: (rightShoulder.y + rightArmY) / 2 + 0.04,
  };
  const leftKnee = {
    x: (leftHip.x + leftFootX) / 2 - 0.025,
    y: (leftHip.y + leftFootY) / 2 - 0.02,
  };
  const rightKnee = {
    x: (rightHip.x + rightFootX) / 2 + 0.025,
    y: (rightHip.y + rightFootY) / 2 - 0.02,
  };

  return {
    isPrep: false,
    beat: beatIndex + 1,
    eight,
    beatInEight,
    hipX,
    hipY,
    head: { x: headX, y: headY },
    // 不對稱鼻尖朝向與左側馬尾點：水平鏡像時左右翻轉一目了然。
    nose: { x: headX + 0.068, y: headY - 0.005 },
    ponytail: { x: headX - 0.095, y: headY - 0.032 },
    neck: { x: hipX * 0.55, y: -0.78 + bounce * 0.9 },
    leftShoulder,
    rightShoulder,
    leftHip,
    rightHip,
    leftElbow,
    leftWrist: { x: leftArmX, y: leftArmY },
    rightElbow,
    rightWrist: { x: rightArmX, y: rightArmY },
    leftKnee,
    leftAnkle: { x: leftFootX, y: -0.02 + leftFootY },
    rightKnee,
    rightAnkle: { x: rightFootX, y: -0.02 + rightFootY },
    activeFoot,
  };
}

/**
 * @typedef {Pick<CanvasRenderingContext2D, 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'font' | 'textAlign' | 'textBaseline' | 'fillRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'stroke' | 'fill' | 'arc' | 'ellipse' | 'fillText'>} DemoCanvasContext
 */

/** @param {DemoCanvasContext} ctx @param {{x:number,y:number}} a @param {{x:number,y:number}} b @param {number} width @param {string} color */
function drawLimb(ctx, a, b, width, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
}

/**
 * 繪製單格高對比幾何舞者畫面，同時清楚標示左右方向、8 拍燈號與準備狀態。
 * @param {DemoCanvasContext} ctx
 * @param {number} width
 * @param {number} height
 * @param {number} timeSec
 * @param {'reference' | 'practice'} variant
 * @param {number} [bpm]
 */
export function drawDemoFrame(ctx, width, height, timeSec, variant, bpm = DEMO_SPEC.bpm) {
  const isPractice = variant === 'practice';
  const pose = computeDancerPose(timeSec, variant, bpm);
  const scale = height * 0.66;
  const originX = width * 0.5;
  const originY = height * 0.8;
  const toCanvas = pt => ({ x: originX + pt.x * scale, y: originY + pt.y * scale });

  // 深色高對比底讓疊影半透明混合時仍能一眼辨別兩側輪廓。
  ctx.fillStyle = '#0b1117';
  ctx.fillRect(0, 0, width, height);

  // 舞台地坪線與對稱參考格線。
  ctx.strokeStyle = '#1f2d38';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(24, originY);
  ctx.lineTo(width - 24, originY);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(originX, originY - scale * 1.08);
  ctx.lineTo(originX, originY + 8);
  ctx.stroke();

  // 頂部方向與角色標籤（練習片下移一行，避免疊影比較時與示範文字重疊難辨）。
  ctx.font = 'bold 14px sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = isPractice ? '#ff8b8b' : '#2ee6b8';
  ctx.fillText(isPractice ? '練習 · 偏移 +0.25s' : '示範 · 160 BPM', 16, isPractice ? 30 : 12);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(`${timeSec.toFixed(2)}s`, width - 16, isPractice ? 30 : 12);

  ctx.textAlign = 'center';
  ctx.font = 'bold 12px sans-serif';
  ctx.fillStyle = isPractice ? '#ffd166' : '#ff9f1c';
  ctx.fillText('← L 左', originX - width * 0.24, 52);
  ctx.fillStyle = isPractice ? '#f472b6' : '#38bdf8';
  ctx.fillText('右 R →', originX + width * 0.24, 52);

  const leftColor = isPractice ? '#ffd166' : '#ff9f1c';
  const rightColor = isPractice ? '#f472b6' : '#38bdf8';
  const torsoColor = isPractice ? '#f4f2ee' : '#2ee6b8';
  const torsoStroke = isPractice ? '#ff6b6b' : '#0f766e';

  // 當拍踏步圈提示，視覺與鼓點即時對齊。
  if (pose.activeFoot) {
    const foot = toCanvas(pose.activeFoot === 'left' ? pose.leftAnkle : pose.rightAnkle);
    ctx.strokeStyle = pose.activeFoot === 'left' ? leftColor : rightColor;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(foot.x, originY + 2, 20, 6, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  const lShoulder = toCanvas(pose.leftShoulder);
  const rShoulder = toCanvas(pose.rightShoulder);
  const lHip = toCanvas(pose.leftHip);
  const rHip = toCanvas(pose.rightHip);
  const lElbow = toCanvas(pose.leftElbow);
  const rElbow = toCanvas(pose.rightElbow);
  const lWrist = toCanvas(pose.leftWrist);
  const rWrist = toCanvas(pose.rightWrist);
  const lKnee = toCanvas(pose.leftKnee);
  const rKnee = toCanvas(pose.rightKnee);
  const lAnkle = toCanvas(pose.leftAnkle);
  const rAnkle = toCanvas(pose.rightAnkle);
  const head = toCanvas(pose.head);
  const nose = toCanvas(pose.nose);
  const ponytail = toCanvas(pose.ponytail);

  // 先畫腿與後側，再畫軀幹與手臂，避免疊影時關節線條打架。
  drawLimb(ctx, lHip, lKnee, 12, leftColor);
  drawLimb(ctx, lKnee, lAnkle, 11, leftColor);
  drawLimb(ctx, rHip, rKnee, 12, rightColor);
  drawLimb(ctx, rKnee, rAnkle, 11, rightColor);

  ctx.fillStyle = torsoColor;
  ctx.strokeStyle = torsoStroke;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(lShoulder.x, lShoulder.y);
  ctx.lineTo(rShoulder.x, rShoulder.y);
  ctx.lineTo(rHip.x, rHip.y);
  ctx.lineTo(lHip.x, lHip.y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  drawLimb(ctx, lShoulder, lElbow, 10, leftColor);
  drawLimb(ctx, lElbow, lWrist, 9, leftColor);
  drawLimb(ctx, rShoulder, rElbow, 10, rightColor);
  drawLimb(ctx, rElbow, rWrist, 9, rightColor);

  // 頭部＋不對稱朝向箭頭＋左側馬尾圓點。
  ctx.fillStyle = torsoColor;
  ctx.beginPath();
  ctx.arc(head.x, head.y, scale * 0.082, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = torsoStroke;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.fillStyle = leftColor;
  ctx.beginPath();
  ctx.arc(ponytail.x, ponytail.y, scale * 0.036, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = rightColor;
  ctx.beginPath();
  ctx.moveTo(nose.x + 8, nose.y);
  ctx.lineTo(nose.x - 4, nose.y - 6);
  ctx.lineTo(nose.x - 4, nose.y + 6);
  ctx.closePath();
  ctx.fill();

  // 手腕標記 L / R，直接證明哪隻手在前面與鏡像是否反轉。
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [pt, label, bg] of /** @type {const} */ ([
    [lWrist, 'L', leftColor],
    [rWrist, 'R', rightColor],
  ])) {
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0b1117';
    ctx.fillText(label, pt.x, pt.y + 0.5);
  }

  // 底部 8 拍進度燈條，讓訪客一眼對應第 1–8 拍與準備區間。
  const barY = height - 38;
  const pillW = Math.floor((width - 64) / 8) - 4;
  for (let i = 1; i <= 8; i++) {
    const px = 32 + (i - 1) * (pillW + 4);
    const active = !pose.isPrep && pose.beatInEight === i;
    const accent = i === 1 || i === 5;
    ctx.fillStyle = active ? (accent ? '#2ee6b8' : '#f4f2ee') : '#1c2730';
    ctx.fillRect(px, barY, pillW, 24);
    ctx.fillStyle = active ? '#0b1117' : '#7b8c98';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i), px + pillW / 2, barY + 12.5);
  }
  if (pose.isPrep) {
    ctx.fillStyle = '#ffd166';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('準備中（+0.250s 偏移）', originX, barY - 12);
  }
}

/**
 * 確定性線性同餘 PRNG（避免使用 Math.random），讓合成鼓點波形與單元測試 100% 可重現。
 * @param {number} seed
 */
function createSeededNoise(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
}

/** @param {Float32Array} pcm @param {number} startSec @param {number} sampleRate @param {number} durSec @param {(t: number) => number} sample */
function mixVoice(pcm, startSec, sampleRate, durSec, sample) {
  const start = Math.round(startSec * sampleRate);
  const length = Math.round(durSec * sampleRate);
  for (let i = 0; i < length; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= pcm.length) continue;
    pcm[idx] += sample(i / sampleRate);
  }
}

/**
 * 合成 Salsa 8 拍節奏鼓點（含 Tumba 低音、Cowbell 重拍、2-3 Son Clave 與 Conga 拍擊）。
 * @param {{ durationMs?: number, bpm?: number, sampleRate?: number, offsetMs?: number }} [options]
 */
export function synthesizeSalsaPcm(options = {}) {
  const durationMs = options.durationMs ?? DEMO_SPEC.referenceDurationMs;
  const bpm = options.bpm ?? DEMO_SPEC.bpm;
  const sampleRate = options.sampleRate ?? DEMO_SPEC.sampleRate;
  const offsetSec = (options.offsetMs ?? 0) / 1000;
  const totalSamples = Math.round((durationMs * sampleRate) / 1000);
  const pcm = new Float32Array(totalSamples);
  const beatSec = 60 / bpm;
  const noise = createSeededNoise(0x5a15a8);
  const maxBeats = Math.ceil((durationMs / 1000 - offsetSec) / beatSec);

  for (let b = 0; b < maxBeats; b++) {
    const t0 = offsetSec + b * beatSec;
    if (t0 >= durationMs / 1000) break;
    const step = (b % 8) + 1;

    // 1、5 拍低沉 Tumba 低音＋較亮 Cowbell，凸顯 Salsa 的兩段「1–2–3、5–6–7」重拍骨架。
    if (step === 1 || step === 5) {
      mixVoice(pcm, t0, sampleRate, 0.16, t => Math.sin(2 * Math.PI * (96 * t - 24 * t * t)) * Math.exp(-t * 18) * 0.52);
      mixVoice(pcm, t0, sampleRate, 0.09, t => (Math.sin(2 * Math.PI * 560 * t) + 0.6 * Math.sin(2 * Math.PI * 845 * t)) * Math.exp(-t * 36) * 0.24);
    } else if (step === 3 || step === 7) {
      mixVoice(pcm, t0, sampleRate, 0.075, t => (Math.sin(2 * Math.PI * 560 * t) + 0.5 * Math.sin(2 * Math.PI * 845 * t)) * Math.exp(-t * 42) * 0.16);
    }

    // 2-3 Son Clave 木魚擊點：2、3、5、6.5、8。
    if (step === 2 || step === 3 || step === 5 || step === 8) {
      mixVoice(pcm, t0, sampleRate, 0.045, t => (Math.sin(2 * Math.PI * 1920 * t) + 0.45 * Math.sin(2 * Math.PI * 2810 * t)) * Math.exp(-t * 95) * 0.26);
    }
    if (step === 6) {
      mixVoice(pcm, t0 + beatSec * 0.5, sampleRate, 0.045, t => (Math.sin(2 * Math.PI * 1920 * t) + 0.45 * Math.sin(2 * Math.PI * 2810 * t)) * Math.exp(-t * 95) * 0.24);
    }

    // Conga Slap（2、6 拍）與 Open Tone 雙擊（4、4.5、8、8.5）。
    if (step === 2 || step === 6) {
      mixVoice(pcm, t0, sampleRate, 0.032, t => noise() * Math.exp(-t * 140) * 0.28);
    }
    if (step === 4 || step === 8) {
      mixVoice(pcm, t0, sampleRate, 0.085, t => Math.sin(2 * Math.PI * 215 * t) * Math.exp(-t * 30) * 0.25);
      mixVoice(pcm, t0 + beatSec * 0.5, sampleRate, 0.085, t => Math.sin(2 * Math.PI * 252 * t) * Math.exp(-t * 30) * 0.27);
    }
  }

  // 軟限幅並正規化峰值，避免多樂器同時發聲時爆音或出現破音削波。
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = Math.tanh(pcm[i]);
    const abs = Math.abs(pcm[i]);
    if (abs > peak) peak = abs;
  }
  if (peak > 0.85) {
    const scale = 0.85 / peak;
    for (let i = 0; i < pcm.length; i++) pcm[i] *= scale;
  }
  return pcm;
}

/** @param {number} value */
export function encodeVintSize(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('EBML 長度必須是非負安全整數。');
  for (let len = 1; len <= 8; len++) {
    // EBML 保留全 1 值代表未知長度，實際長度上限須減 1。
    const limit = 2 ** (7 * len) - 2;
    if (value <= limit) {
      const out = new Uint8Array(len);
      let remaining = value;
      for (let i = len - 1; i >= 0; i--) {
        out[i] = remaining & 0xff;
        remaining = Math.floor(remaining / 256);
      }
      out[0] |= 1 << (8 - len);
      return out;
    }
  }
  throw new Error('EBML 長度超出 8 bytes 上限。');
}

/** @param {Uint8Array[]} parts */
function concatBytes(parts) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** @param {number[]} idBytes @param {Uint8Array | Uint8Array[]} payload */
function ebmlElement(idBytes, payload) {
  const body = Array.isArray(payload) ? concatBytes(payload) : payload;
  return concatBytes([new Uint8Array(idBytes), encodeVintSize(body.byteLength), body]);
}

/** @param {number} value */
function ebmlUint(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('EBML 無號整數無效。');
  if (value === 0) return new Uint8Array([0]);
  const bytes = [];
  let remaining = value;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }
  return new Uint8Array(bytes);
}

/** @param {number} value */
function ebmlFloat64(value) {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, value, false);
  return new Uint8Array(buf);
}

/** @param {string} text */
function asciiBytes(text) {
  return new TextEncoder().encode(text);
}

/** @param {number} [sampleRate] @param {number} [preSkip] */
export function buildOpusHead(sampleRate = DEMO_SPEC.sampleRate, preSkip = 312) {
  const out = new Uint8Array(19);
  out.set(asciiBytes('OpusHead'), 0);
  out[8] = 1; // 版本號
  out[9] = 1; // 單聲道
  const view = new DataView(out.buffer);
  view.setUint16(10, preSkip, true);
  view.setUint32(12, sampleRate, true);
  view.setInt16(16, 0, true); // 輸出增益 0 dB
  out[18] = 0; // 單聲道映射家族 0
  return out;
}

/** @param {number} trackNum @param {number} relTimeMs @param {boolean} isKey @param {Uint8Array} payload */
function buildSimpleBlock(trackNum, relTimeMs, isKey, payload) {
  const header = new Uint8Array(4);
  header[0] = 0x80 | trackNum;
  const view = new DataView(header.buffer);
  view.setInt16(1, relTimeMs, false);
  header[3] = isKey ? 0x80 : 0x00;
  return ebmlElement([0xa3], [header, payload]);
}

/**
 * 將已編碼的 VP8 與 Opus 封包封裝為單一可尋址的 WebM 位元組陣列（含 Cues 索引）。
 * @param {{ width: number, height: number, durationMs: number, sampleRate?: number, opusHead?: Uint8Array, videoPackets: Array<{ timestampMs: number, key: boolean, data: Uint8Array }>, audioPackets: Array<{ timestampMs: number, data: Uint8Array }> }} input
 */
export function buildWebm(input) {
  const sampleRate = input.sampleRate ?? DEMO_SPEC.sampleRate;
  const opusHead = input.opusHead ?? buildOpusHead(sampleRate);
  const preSkip = opusHead.byteLength >= 12 ? new DataView(opusHead.buffer, opusHead.byteOffset, opusHead.byteLength).getUint16(10, true) : 312;
  const codecDelayNs = Math.round((preSkip * 1_000_000_000) / sampleRate);

  const ebmlHeader = ebmlElement([0x1a, 0x45, 0xdf, 0xa3], [
    ebmlElement([0x42, 0x86], ebmlUint(1)),
    ebmlElement([0x42, 0xf7], ebmlUint(1)),
    ebmlElement([0x42, 0xf2], ebmlUint(4)),
    ebmlElement([0x42, 0xf3], ebmlUint(8)),
    ebmlElement([0x42, 0x82], asciiBytes('webm')),
    ebmlElement([0x42, 0x87], ebmlUint(4)),
    ebmlElement([0x42, 0x85], ebmlUint(2)),
  ]);

  const info = ebmlElement([0x15, 0x49, 0xa9, 0x66], [
    ebmlElement([0x2a, 0xd7, 0xb1], ebmlUint(1_000_000)),
    ebmlElement([0x4d, 0x80], asciiBytes('dance-stamp-demo')),
    ebmlElement([0x57, 0x41], asciiBytes('dance-stamp-demo')),
    ebmlElement([0x44, 0x89], ebmlFloat64(Math.max(1, input.durationMs))),
  ]);

  const videoTrack = ebmlElement([0xae], [
    ebmlElement([0xd7], ebmlUint(1)),
    ebmlElement([0x73, 0xc5], ebmlUint(1)),
    ebmlElement([0x83], ebmlUint(1)),
    ebmlElement([0x86], asciiBytes('V_VP8')),
    ebmlElement([0xe0], [
      ebmlElement([0xb0], ebmlUint(input.width)),
      ebmlElement([0xba], ebmlUint(input.height)),
    ]),
  ]);

  const audioTrack = ebmlElement([0xae], [
    ebmlElement([0xd7], ebmlUint(2)),
    ebmlElement([0x73, 0xc5], ebmlUint(2)),
    ebmlElement([0x83], ebmlUint(2)),
    ebmlElement([0x86], asciiBytes('A_OPUS')),
    ebmlElement([0x63, 0xa2], opusHead),
    ebmlElement([0x56, 0xaa], ebmlUint(codecDelayNs)),
    ebmlElement([0x56, 0xbb], ebmlUint(80_000_000)),
    ebmlElement([0xe1], [
      ebmlElement([0xb5], ebmlFloat64(sampleRate)),
      ebmlElement([0x9f], ebmlUint(1)),
    ]),
  ]);

  const tracks = ebmlElement([0x16, 0x54, 0xae, 0x6b], [videoTrack, audioTrack]);

  // 依時間戳排序交錯影音封包，避免 Cluster 內出現負的相對時間或解碼器緩衝亂序。
  const combined = [
    ...input.videoPackets.map(packet => ({ track: 1, timestampMs: Math.max(0, Math.round(packet.timestampMs)), key: packet.key, data: packet.data })),
    ...input.audioPackets.map(packet => ({ track: 2, timestampMs: Math.max(0, Math.round(packet.timestampMs)), key: true, data: packet.data })),
  ].sort((a, b) => a.timestampMs - b.timestampMs || a.track - b.track);

  /** @type {Array<{ startMs: number, blocks: Uint8Array[] }>} */
  const groups = [];
  for (const packet of combined) {
    const startNew = groups.length === 0
      || (packet.track === 1 && packet.key && packet.timestampMs > groups[groups.length - 1].startMs)
      || packet.timestampMs - groups[groups.length - 1].startMs >= 10_000;
    if (startNew) groups.push({ startMs: groups.length === 0 ? 0 : packet.timestampMs, blocks: [] });
    const current = groups[groups.length - 1];
    current.blocks.push(buildSimpleBlock(packet.track, packet.timestampMs - current.startMs, packet.key, packet.data));
  }

  const clusterBytes = [];
  const cuePoints = [];
  let segmentCursor = info.byteLength + tracks.byteLength;
  for (const group of groups) {
    const cluster = ebmlElement([0x1f, 0x43, 0xb6, 0x75], [ebmlElement([0xe7], ebmlUint(group.startMs)), ...group.blocks]);
    cuePoints.push(ebmlElement([0xbb], [
      ebmlElement([0xb3], ebmlUint(group.startMs)),
      ebmlElement([0xb7], [
        ebmlElement([0xf7], ebmlUint(1)),
        ebmlElement([0xf1], ebmlUint(segmentCursor)),
      ]),
    ]));
    clusterBytes.push(cluster);
    segmentCursor += cluster.byteLength;
  }

  const cues = ebmlElement([0x1c, 0x53, 0xbb, 0x6b], cuePoints);
  const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], [info, tracks, ...clusterBytes, cues]);
  return concatBytes([ebmlHeader, segment]);
}

async function webCodecsVp8OpusSupported() {
  if (typeof VideoEncoder !== 'function' || typeof AudioEncoder !== 'function' || typeof VideoFrame !== 'function' || typeof AudioData !== 'function') {
    return false;
  }
  try {
    const [video, audio] = await Promise.all([
      VideoEncoder.isConfigSupported({ codec: 'vp8', width: DEMO_SPEC.width, height: DEMO_SPEC.height, bitrate: 900_000, framerate: DEMO_SPEC.fps }),
      AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: DEMO_SPEC.sampleRate, numberOfChannels: 1, bitrate: 64_000 }),
    ]);
    return !!video.supported && !!audio.supported;
  } catch {
    return false;
  }
}

/**
 * 透過 WebCodecs 高速離線編碼單支 WebM 短片（通常 150–400ms 內完成，遠快於即時錄製）。
 * @param {'reference' | 'practice'} variant
 * @param {number} durationMs
 * @param {AbortSignal} [signal]
 */
async function synthesizeClipWebCodecs(variant, durationMs, signal) {
  const { width, height, fps, sampleRate, bpm, keyframeInterval } = DEMO_SPEC;
  const frameCount = Math.round((durationMs / 1000) * fps);
  const frameDurationUs = Math.round(1_000_000 / fps);
  const offsetMs = variant === 'practice' ? DEMO_SPEC.practiceOffsetMs : 0;
  const pcm = synthesizeSalsaPcm({ durationMs, bpm, sampleRate, offsetMs });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('無法建立內建範例畫布。');

  /** @type {Array<{ timestampMs: number, key: boolean, data: Uint8Array }>} */
  const videoPackets = [];
  /** @type {Array<{ timestampMs: number, data: Uint8Array }>} */
  const audioPackets = [];
  /** @type {Uint8Array | undefined} */
  let opusHead;
  /** @type {Error | null} */
  let codecError = null;

  const videoEncoder = new VideoEncoder({
    output(chunk) {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      videoPackets.push({ timestampMs: chunk.timestamp / 1000, key: chunk.type === 'key', data });
    },
    error(err) { codecError = err instanceof Error ? err : new Error(String(err)); },
  });
  const audioEncoder = new AudioEncoder({
    output(chunk, meta) {
      if (!opusHead && meta?.decoderConfig?.description) {
        const desc = meta.decoderConfig.description;
        const candidate = desc instanceof ArrayBuffer
          ? new Uint8Array(desc).slice()
          : ArrayBuffer.isView(desc)
            ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength).slice()
            : new Uint8Array(desc).slice();
        // 僅在描述符合標準 OpusHead 檔頭時採用，避免瀏覽器回傳非標準封裝描述導致播放無聲。
        if (candidate.byteLength >= 19 && new TextDecoder().decode(candidate.subarray(0, 8)) === 'OpusHead') {
          opusHead = candidate;
        }
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      audioPackets.push({ timestampMs: chunk.timestamp / 1000, data });
    },
    error(err) { codecError = err instanceof Error ? err : new Error(String(err)); },
  });

  try {
    videoEncoder.configure({ codec: 'vp8', width, height, bitrate: 900_000, framerate: fps });
    audioEncoder.configure({ codec: 'opus', sampleRate, numberOfChannels: 1, bitrate: 64_000 });

    for (let i = 0; i < frameCount; i++) {
      signal?.throwIfAborted();
      if (codecError) throw codecError;
      const timeSec = i / fps;
      drawDemoFrame(ctx, width, height, timeSec, variant, bpm);
      const frame = new VideoFrame(canvas, { timestamp: i * frameDurationUs, duration: frameDurationUs });
      try { videoEncoder.encode(frame, { keyFrame: i % keyframeInterval === 0 }); }
      finally { frame.close(); }
    }

    // 以 20ms（960 samples @ 48kHz）切塊，對齊 Opus 標準影格大小，避免編碼器額外填零。
    const hop = 960;
    for (let pos = 0; pos < pcm.length; pos += hop) {
      signal?.throwIfAborted();
      if (codecError) throw codecError;
      const end = Math.min(pcm.length, pos + hop);
      const slice = pcm.subarray(pos, end);
      const audioData = new AudioData({
        format: 'f32',
        sampleRate,
        numberOfFrames: slice.length,
        numberOfChannels: 1,
        timestamp: Math.round((pos * 1_000_000) / sampleRate),
        data: slice,
      });
      try { audioEncoder.encode(audioData); }
      finally { audioData.close(); }
    }

    await Promise.all([videoEncoder.flush(), audioEncoder.flush()]);
    if (codecError) throw codecError;
    signal?.throwIfAborted();
  } finally {
    if (videoEncoder.state !== 'closed') videoEncoder.close();
    if (audioEncoder.state !== 'closed') audioEncoder.close();
  }

  const webm = buildWebm({ width, height, durationMs, sampleRate, opusHead, videoPackets, audioPackets });
  return new File([webm], `dance-stamp-demo-${variant}.webm`, { type: 'video/webm' });
}

/**
 * 當瀏覽器未提供 WebCodecs VP8/Opus 編碼時，平行以 MediaRecorder 合成較短的 1 組八拍範例。
 * @param {'reference' | 'practice'} variant
 * @param {number} durationMs
 * @param {AbortSignal} [signal]
 */
async function synthesizeClipMediaRecorder(variant, durationMs, signal) {
  const { width, height, fps, sampleRate, bpm } = DEMO_SPEC;
  const offsetMs = variant === 'practice' ? DEMO_SPEC.practiceOffsetMs : 0;
  const pcm = synthesizeSalsaPcm({ durationMs, bpm, sampleRate, offsetMs });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('無法建立內建範例畫布。');
  drawDemoFrame(ctx, width, height, 0, variant, bpm);

  const controller = new AbortController();
  const activeSignal = controller.signal;
  const forwardAbort = () => controller.abort(signal?.reason ?? new DOMException('已取消合成', 'AbortError'));
  signal?.addEventListener('abort', forwardAbort, { once: true });
  if (signal?.aborted) forwardAbort();

  /** @type {AudioContext | undefined} */
  let audioCtx;
  /** @type {MediaStream | undefined} */
  let stream;
  /** @type {MediaStreamAudioDestinationNode | undefined} */
  let destination;
  /** @type {AudioBufferSourceNode | undefined} */
  let source;
  let rafId = 0;
  let recorderStopped = false;
  /** @type {ReturnType<typeof record> | undefined} */
  let recorder;
  try {
    activeSignal.throwIfAborted();
    // 將 AudioContext、captureStream 與音源節點都移入 try 內，避免設定階段拋錯時漏關音訊與視訊軌道。
    audioCtx = new AudioContext({ sampleRate });
    stream = canvas.captureStream(fps);
    destination = audioCtx.createMediaStreamDestination();
    const buffer = audioCtx.createBuffer(1, pcm.length, sampleRate);
    buffer.getChannelData(0).set(pcm);
    source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(destination);
    for (const track of destination.stream.getAudioTracks()) stream.addTrack(track);
    // resume 可能在缺少手勢或背景時無限掛起；沿用有期限與可取消的 mediaAction，確保按停止能進入 finally 釋放資源。
    if (audioCtx.state !== 'running') {
      const ctxToResume = audioCtx;
      /** @type {unknown} */
      let resumeFailure;
      try {
        await mediaAction(ctxToResume, 'statechange', () => {
          ctxToResume.resume().catch(error => {
            resumeFailure = error;
            controller.abort(error);
          });
        }, activeSignal);
      } catch (error) {
        // mediaAction 會把 abort 收斂成「操作已停止」；若其實是 resume() 拒絕，保留原錯誤以免誤報成使用者取消。
        if (resumeFailure !== undefined) throw resumeFailure;
        throw error;
      }
    }
    if (audioCtx.state !== 'running') throw new Error('音訊尚未啟動，請再按一次重試。');
    activeSignal.throwIfAborted();
    recorder = record(stream);
    const startMs = performance.now();
    source.start();
    await new Promise((resolve, reject) => {
      const abort = () => reject(activeSignal.reason ?? new DOMException('已取消合成', 'AbortError'));
      activeSignal.addEventListener('abort', abort, { once: true });
      // 監聽註冊後立即補檢 pre-aborted 狀態，避免呼叫前已取消的 signal 漏觸發而持續錄完全程。
      if (activeSignal.aborted) {
        abort();
        return;
      }
      const tick = () => {
        const elapsed = performance.now() - startMs;
        drawDemoFrame(ctx, width, height, Math.min(durationMs, elapsed) / 1000, variant, bpm);
        if (elapsed >= durationMs) {
          activeSignal.removeEventListener('abort', abort);
          resolve(undefined);
          return;
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    });
    recorderStopped = true;
    const blob = await recorder.stop();
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    return new File([blob], `dance-stamp-demo-${variant}.${ext}`, { type: blob.type || 'video/webm' });
  } finally {
    signal?.removeEventListener('abort', forwardAbort);
    cancelAnimationFrame(rafId);
    // 中途取消時必須先收掉 MediaRecorder 再關閉音軌與 AudioContext，避免殘留未結束的原生編碼監聽。
    if (recorder && !recorderStopped) await recorder.stop().catch(() => {});
    if (source) {
      try { source.stop(); } catch { /* 尚未啟動或已結束時略過 */ }
      source.disconnect();
    }
    destination?.disconnect();
    if (stream) for (const track of stream.getTracks()) track.stop();
    if (destination) for (const track of destination.stream.getTracks()) track.stop();
    if (audioCtx) await audioCtx.close().catch(() => {});
  }
}

/**
 * 平行合成老師示範片與帶 250ms 偏移的練習片；優先走 WebCodecs 離線高速編碼以達成 3 秒內可玩。
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function synthesizeDemoPair(options = {}) {
  const startedAt = performance.now();
  const useWebCodecs = await webCodecsVp8OpusSupported();
  options.signal?.throwIfAborted();

  // 任一片失敗時立即中止另一片，避免 Promise.all 拒絕後兄弟錄影器與 AudioContext 仍在背景佔用資源。
  const pairController = new AbortController();
  const pairSignal = pairController.signal;
  const forwardPairAbort = () => pairController.abort(options.signal?.reason ?? new DOMException('已取消合成', 'AbortError'));
  options.signal?.addEventListener('abort', forwardPairAbort, { once: true });
  if (options.signal?.aborted) forwardPairAbort();

  /** @template T @param {Promise<T>} job */
  const abortSiblingOnError = job => job.catch(error => {
    pairController.abort(error);
    throw error;
  });

  /** @template T @param {Promise<T>} refJob @param {Promise<T>} selfJob */
  const settleBothOrThrow = async (refJob, selfJob) => {
    // 任一片失敗時仍先等兩支都完成非同步 finally 清理（如 recorder.stop / audioCtx.close）再拋出第一個錯誤，避免呼叫端恢復操作時兄弟資源仍在背景佔用。
    const settled = await Promise.allSettled([
      abortSiblingOnError(refJob),
      abortSiblingOnError(selfJob),
    ]);
    const rejected = settled.find(result => result.status === 'rejected');
    if (rejected && rejected.status === 'rejected') throw rejected.reason;
    const fulfilled = settled.map(result => {
      if (result.status !== 'fulfilled') throw new Error('內建範例合成未完成。');
      return result.value;
    });
    return /** @type {[T, T]} */ ([fulfilled[0], fulfilled[1]]);
  };

  try {
    if (useWebCodecs) {
      const [referenceFile, selfFile] = await settleBothOrThrow(
        synthesizeClipWebCodecs('reference', DEMO_SPEC.referenceDurationMs, pairSignal),
        synthesizeClipWebCodecs('practice', DEMO_SPEC.selfDurationMs, pairSignal),
      );
      return {
        referenceFile,
        selfFile,
        referenceDurationMs: DEMO_SPEC.referenceDurationMs,
        selfDurationMs: DEMO_SPEC.selfDurationMs,
        offsetMs: DEMO_SPEC.practiceOffsetMs,
        engine: /** @type {const} */ ('webcodecs-webm'),
        elapsedMs: Math.round(performance.now() - startedAt),
      };
    }

    const refMs = Math.round((DEMO_SPEC.fallbackBeats * 60_000) / DEMO_SPEC.bpm);
    const selfMs = refMs + DEMO_SPEC.practiceOffsetMs + DEMO_SPEC.practiceTailMs;
    const [referenceFile, selfFile] = await settleBothOrThrow(
      synthesizeClipMediaRecorder('reference', refMs, pairSignal),
      synthesizeClipMediaRecorder('practice', selfMs, pairSignal),
    );
    return {
      referenceFile,
      selfFile,
      referenceDurationMs: refMs,
      selfDurationMs: selfMs,
      offsetMs: DEMO_SPEC.practiceOffsetMs,
      engine: /** @type {const} */ ('mediarecorder'),
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } finally {
    options.signal?.removeEventListener('abort', forwardPairAbort);
  }
}
