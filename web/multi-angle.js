/* 檔案用途：雙人舞角色標籤、同動作多角度示範片分組、切換防呆與區間夾限。所在層：純資料邏輯。主要關聯：library.js、timeline.js、main.js、multiAngleMoves.test.ts。 */
import { videoRoles, matchesRoleAndAngle } from './library.js';
import { MAX_COMPARISON_MS } from './timeline.js';

const roleShortLabels = /** @type {const} */ ({
  lead: 'Lead',
  follow: 'Follow',
  solo: 'Solo',
  unspecified: '未指定',
});

/** @param {import('./types').VideoRole | '' | undefined} role */
export function formatVideoRoleShort(role) {
  if (!role || !Object.hasOwn(roleShortLabels, role)) return roleShortLabels.unspecified;
  return roleShortLabels[role];
}

/** @param {Pick<import('./types').Video, 'role' | 'angleLabel'> | null | undefined} video */
export function formatVideoAngleBadge(video) {
  if (!video) return '';
  const parts = [];
  if (video.role && Object.hasOwn(videoRoles, video.role)) parts.push(formatVideoRoleShort(video.role));
  const angle = typeof video.angleLabel === 'string' ? video.angleLabel.trim() : '';
  if (angle) parts.push(angle);
  return parts.join(' · ');
}

/** @param {import('./types').Video} video */
export function formatAngleDisplayLabel(video) {
  const badge = formatVideoAngleBadge(video);
  return badge ? `${badge}（${video.title}）` : video.title;
}

/** @param {import('./types').Video} a @param {import('./types').Video} b */
function compareAngleVideos(a, b) {
  const roleOrder = { lead: 0, follow: 1, solo: 2, unspecified: 3 };
  const ra = a.role && Object.hasOwn(roleOrder, a.role) ? roleOrder[a.role] : 3;
  const rb = b.role && Object.hasOwn(roleOrder, b.role) ? roleOrder[b.role] : 3;
  if (ra !== rb) return ra - rb;
  const angleCmp = (a.angleLabel || '').localeCompare(b.angleLabel || '', 'zh-Hant');
  if (angleCmp !== 0) return angleCmp;
  const titleCmp = a.title.localeCompare(b.title, 'zh-Hant');
  if (titleCmp !== 0) return titleCmp;
  return a.id.localeCompare(b.id);
}

/**
 * 一次建立動作、影片、參考媒體與最早標記的查詢索引，避免搜尋結果逐筆重掃整個資料表。
 * @param {import('./types').Library} data
 */
export function createMoveAngleIndex(data) {
  const movesById = new Map(data.moves.map(row => [row.id, row]));
  const videosById = new Map(data.videos.map(v => [v.id, v]));
  /** @type {Map<string, Map<string, import('./types').Marker>>} */
  const firstMarkerByMoveAndVideo = new Map();
  for (const marker of data.markers) {
    if (!marker.moveId || !movesById.has(marker.moveId) || !videosById.has(marker.videoId)) continue;
    let byVideo = firstMarkerByMoveAndVideo.get(marker.moveId);
    if (!byVideo) {
      byVideo = new Map();
      firstMarkerByMoveAndVideo.set(marker.moveId, byVideo);
    }
    const prev = byVideo.get(marker.videoId);
    if (!prev || marker.startMs < prev.startMs || (marker.startMs === prev.startMs && marker.id.localeCompare(prev.id) < 0)) {
      byVideo.set(marker.videoId, marker);
    }
  }
  /** @type {Map<string, import('./types').Asset>} */
  const refAssetByVideo = new Map();
  for (const asset of data.assets) {
    if (asset.kind === 'reference' && asset.videoId && !refAssetByVideo.has(asset.videoId)) {
      refAssetByVideo.set(asset.videoId, asset);
    }
  }
  return { movesById, videosById, firstMarkerByMoveAndVideo, refAssetByVideo };
}

/**
 * 列出單一動作下掛載的所有示範影片角度（每個 Video 只出現一次，依角色與視角穩定排序）。
 * @param {import('./types').Library} data
 * @param {string} moveId
 * @param {string | null} [currentVideoId]
 * @param {{ role?: string, angleLabel?: string }} [filters]
 * @param {ReturnType<typeof createMoveAngleIndex>} [index]
 */
export function listAnglesForMove(data, moveId, currentVideoId = null, filters = {}, index = undefined) {
  const angleIndex = index || createMoveAngleIndex(data);
  const move = angleIndex.movesById.get(moveId) || null;
  if (!move) return { move: null, angles: [] };
  const firstMarkerByVideo = angleIndex.firstMarkerByMoveAndVideo.get(moveId);
  if (!firstMarkerByVideo) return { move, angles: [] };
  /** @type {import('./types').Video[]} */
  const matchedVideos = [];
  for (const id of firstMarkerByVideo.keys()) {
    const video = angleIndex.videosById.get(id);
    if (video && matchesRoleAndAngle(video, filters)) matchedVideos.push(video);
  }
  const rows = matchedVideos
    .sort(compareAngleVideos)
    .map(video => ({
      video,
      roleKey: video.role || 'unspecified',
      roleLabel: formatVideoRoleShort(video.role),
      angleLabel: video.angleLabel || '',
      displayLabel: formatAngleDisplayLabel(video),
      marker: firstMarkerByVideo.get(video.id) || null,
      referenceAsset: angleIndex.refAssetByVideo.get(video.id) || null,
      isCurrent: video.id === currentVideoId,
    }));
  return { move, angles: rows };
}

/**
 * 找出與目前示範影片共用至少一個動作（Move）的所有角度影片，供比較頁一鍵切換。
 * 只有同動作掛載至少 2 支不同影片時才視為多角度群組，避免單片介面多出空切換列。
 * @param {import('./types').Library} data
 * @param {string | null | undefined} videoId
 * @param {{ role?: string, angleLabel?: string }} [filters]
 */
export function listSiblingAnglesForVideo(data, videoId, filters = {}) {
  if (!videoId) return { sharedMoves: [], allAngles: [], angles: [] };
  const movesById = new Map(data.moves.map(m => [m.id, m]));
  const videosById = new Map(data.videos.map(v => [v.id, v]));
  if (!videosById.has(videoId)) return { sharedMoves: [], allAngles: [], angles: [] };

  const currentMoveIds = new Set();
  const videosByMove = new Map();
  for (const marker of data.markers) {
    if (!marker.moveId || !movesById.has(marker.moveId) || !videosById.has(marker.videoId)) continue;
    if (marker.videoId === videoId) currentMoveIds.add(marker.moveId);
    const group = videosByMove.get(marker.moveId) || new Set();
    group.add(marker.videoId);
    videosByMove.set(marker.moveId, group);
  }

  const sharedMoves = [];
  const siblingIds = new Set();
  const moveNamesByVideo = new Map();
  for (const moveId of currentMoveIds) {
    const group = videosByMove.get(moveId);
    if (!group || group.size < 2) continue;
    const move = movesById.get(moveId);
    if (!move) continue;
    sharedMoves.push(move);
    for (const id of group) {
      siblingIds.add(id);
      const list = moveNamesByVideo.get(id) || [];
      list.push(move.name);
      moveNamesByVideo.set(id, list);
    }
  }

  if (sharedMoves.length === 0) return { sharedMoves: [], allAngles: [], angles: [] };
  sharedMoves.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant') || a.id.localeCompare(b.id));

  const refAssetByVideo = new Map();
  for (const asset of data.assets) {
    if (asset.kind === 'reference' && asset.videoId && !refAssetByVideo.has(asset.videoId)) {
      refAssetByVideo.set(asset.videoId, asset);
    }
  }

  /** @type {import('./types').Video[]} */
  const siblingVideos = [];
  for (const id of siblingIds) {
    const video = videosById.get(id);
    if (video) siblingVideos.push(video);
  }
  const allAngles = siblingVideos
    .sort(compareAngleVideos)
    .map(video => ({
      video,
      roleKey: video.role || 'unspecified',
      roleLabel: formatVideoRoleShort(video.role),
      angleLabel: video.angleLabel || '',
      badge: formatVideoAngleBadge(video),
      displayLabel: formatAngleDisplayLabel(video),
      sharedMoveNames: (moveNamesByVideo.get(video.id) || []).sort((a, b) => a.localeCompare(b, 'zh-Hant')),
      referenceAsset: refAssetByVideo.get(video.id) || null,
      isCurrent: video.id === videoId,
    }));

  const angles = allAngles.filter(entry => matchesRoleAndAngle(entry.video, filters));
  return { sharedMoves, allAngles, angles };
}

/**
 * 決定切換示範角度前的防呆動作；嚴格先保草稿，再查缺片，最後才確認覆蓋進行中的比較。
 * @param {{
 *   targetVideoExists: boolean,
 *   isSameVideo: boolean,
 *   beatDirty: boolean,
 *   markerFormOpen: boolean,
 *   metadataDirty: boolean,
 *   moveDirty: boolean,
 *   preparationDirty?: boolean,
 *   targetHasAsset: boolean,
 *   targetMediaAvailable: boolean,
 *   hasActiveComparison: boolean,
 *   targetLabel: string,
 * }} context
 * @returns {{ action: 'error' | 'noop' | 'blocked' | 'missing-media' | 'confirm-switch' | 'switch', reason?: string, message?: string, confirmMessage?: string, openRelink?: boolean }}
 */
export function evaluateAngleSwitchGuard(context) {
  if (!context.targetVideoExists) {
    return { action: 'error', reason: 'missing-video', message: '找不到要切換的示範角度影片筆記，原角度資料保留。' };
  }
  if (context.isSameVideo) {
    return { action: 'noop', reason: 'same-video', message: '目前已在這個示範角度。' };
  }
  if (context.beatDirty) {
    return { action: 'blocked', reason: 'beat-dirty', message: '拍點尚未保存，請先保存或取消拍點編輯，再切換角度。' };
  }
  if (context.markerFormOpen) {
    return { action: 'blocked', reason: 'marker-dirty', message: '這份標記尚未保存，請先儲存或取消編輯，再切換角度。' };
  }
  if (context.metadataDirty) {
    return { action: 'blocked', reason: 'metadata-dirty', message: '影片標題、角色或視角標籤尚未保存，請先按「儲存標題」或還原修改，再切換角度。' };
  }
  if (context.moveDirty) {
    return { action: 'blocked', reason: 'move-dirty', message: '動作欄位尚未保存，請先儲存或取消動作編輯，再切換角度。' };
  }
  if (context.preparationDirty) {
    return { action: 'blocked', reason: 'preparation-dirty', message: '準備練舞的準備目標或練後回饋尚未保存，請先保存或取消草稿，再切換角度。' };
  }
  if (!context.targetHasAsset || !context.targetMediaAvailable) {
    return {
      action: 'missing-media',
      reason: context.targetHasAsset ? 'media-missing' : 'asset-missing',
      openRelink: context.targetHasAsset,
      // 沿用既有媒體清單的缺片提示字樣，讓使用者與重連流程維持一致語意。
      message: context.targetHasAsset
        ? `目標視角「${context.targetLabel}」缺片，需要另選原檔；已保留目前角度與其他視角資料。`
        : `目標視角「${context.targetLabel}」缺片，需要另選原檔；請先開啟該筆記連結示範影片，目前角度與其他視角資料已保留。`,
    };
  }
  if (context.hasActiveComparison) {
    return {
      action: 'confirm-switch',
      reason: 'active-comparison',
      confirmMessage: `目前已有練習影片與比較設定。切換至「${context.targetLabel}」會更換左側示範片並解除與舊角度 take 的綁定，原角度的拍點、筆記與比較配方都會保留；偏移、倍速與鏡像設定會沿用並依新片長調整起訖範圍。確定切換？`,
    };
  }
  return { action: 'switch' };
}

/**
 * 切換角度時保留使用者原本的比較起訖意圖與倍速，只在超出新片長或上限時安全夾限。
 * @param {{ startMs: number, endMs: number, rate: number }} range
 * @param {number} targetDurationMs
 */
export function clampComparisonRangeForAngle(range, targetDurationMs) {
  const safeDuration = Number.isFinite(targetDurationMs) && targetDurationMs > 0 ? Math.round(targetDurationMs) : 0;
  if (safeDuration === 0) return { startMs: 0, endMs: 0, clamped: true };
  const safeRate = [0.5, 0.75, 1].includes(range.rate) ? range.rate : 1;
  const maxSpanMs = Math.min(safeDuration, Math.floor(MAX_COMPARISON_MS * safeRate));
  const rawStart = Number.isFinite(range.startMs) && range.startMs >= 0 ? Math.round(range.startMs) : 0;
  const rawEnd = Number.isFinite(range.endMs) && range.endMs > 0 ? Math.round(range.endMs) : safeDuration;
  if (rawStart >= safeDuration) {
    return { startMs: 0, endMs: maxSpanMs, clamped: true };
  }
  const desiredEnd = rawEnd > rawStart ? rawEnd : safeDuration;
  const clampedEnd = Math.min(desiredEnd, safeDuration, rawStart + maxSpanMs);
  if (clampedEnd <= rawStart) {
    return { startMs: 0, endMs: maxSpanMs, clamped: true };
  }
  return { startMs: rawStart, endMs: clampedEnd, clamped: rawStart !== range.startMs || clampedEnd !== range.endMs };
}
