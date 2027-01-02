/* 檔案用途：本機筆記與可攜格式的信任邊界。所在層：純資料邏輯。主要關聯：DATA_FORMAT.md、storage.js、main.js。 */
import { validateMarkerRange, MAX_COMPARISON_MS } from './timeline.js';
import { validateBeatGrid } from './beats.js';
import { validatePreparation } from './preparation.js';
export const tables = /** @type {const} */ (['videos', 'assets', 'markers', 'takes', 'recipes', 'exports', 'moves', 'preparations']);
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
// 舊版 v1／v2 沒有 preparations 鍵；升版補上空表外殼固定多出 18 bytes，僅空準備表 v3 完整備份排除此外殼以保留既有 10 MiB 舊資料。
export const EMPTY_PREPARATIONS_ENVELOPE_BYTES = ',"preparations":[]'.length;
/** @returns {import('./types').Library} */
export function newLibrary() {
  return { format: 'dance-stamp', schemaVersion: 3, kind: 'backup', exportedAt: new Date().toISOString(), sourceLibraryId: crypto.randomUUID(), videos: [], assets: [], markers: [], takes: [], recipes: [], exports: [], moves: [], preparations: [] };
}
function check(ok, message = '備份格式不正確，沒有匯入任何資料。') { if (!ok) throw new Error(message); }
const id = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const text = (value, limit = 500) => typeof value === 'string' && value.length <= limit;
export const moveStatuses = { wanted: '想練', practicing: '練習中', learned: '會了' };
export const videoRoles = /** @type {const} */ ({ lead: 'Lead（領舞）', follow: 'Follow（跟舞）', solo: 'Solo（單人）', unspecified: '未指定角色' });
const foldText = value => (value || '').normalize('NFKC').toLocaleLowerCase();
/**
 * 統一角色與視角篩選語意：篩選 unspecified 時一併涵蓋尚未填寫角色的舊資料。
 * @param {Pick<import('./types').Video, 'role' | 'angleLabel'>} video
 * @param {{ role?: string, angleLabel?: string }} [filters]
 */
export function matchesRoleAndAngle(video, filters = {}) {
  const roleFilter = filters.role || '';
  if (roleFilter && (roleFilter === 'unspecified' ? Boolean(video.role && video.role !== 'unspecified') : video.role !== roleFilter)) return false;
  const angleFilter = (filters.angleLabel || '').trim();
  if (angleFilter && !foldText(video.angleLabel).includes(foldText(angleFilter))) return false;
  return true;
}
const courseDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  // 9999-99-99 會產生 Invalid Date；先檢查時間戳有效再呼叫 toISOString，避免漏出未捕捉 RangeError。
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const MAX_JSON_DEPTH = 32;
const MAX_JSON_NODES = 500_000;
export function rejectDangerous(value) {
  // 改以顯式堆疊巡覽並於入堆疊前即限制深度與節點數，避免深層巢狀炸彈或寬陣列（如百萬空物件）在出堆疊前耗盡記憶體。
  const stack = [{ node: value, depth: 0 }];
  let queued = value && typeof value === 'object' ? 1 : 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current?.node || typeof current.node !== 'object') continue;
    check(current.depth <= MAX_JSON_DEPTH);
    for (const key of Object.keys(current.node)) {
      check(!['__proto__', 'constructor', 'prototype'].includes(key));
      const child = current.node[key];
      if (child && typeof child === 'object') {
        check(current.depth + 1 <= MAX_JSON_DEPTH && ++queued <= MAX_JSON_NODES);
        stack.push({ node: child, depth: current.depth + 1 });
      }
    }
  }
}
/** @returns {import('./types').OverlayPresentation | undefined} */
function exportPresentation(value) {
  if (value === undefined) return undefined;
  // 輸出外觀是資料白名單；拒絕無限值與越界位移，不將外部物件直接存入。
  check(value && value.layout === 'overlay' && Number.isFinite(value.opacity) && value.opacity >= 0 && value.opacity <= 1);
  const layer = input => {
    check(input && Number.isFinite(input.scale) && input.scale >= 0.25 && input.scale <= 4);
    check(Number.isFinite(input.x) && Math.abs(input.x) <= 2 && Number.isFinite(input.y) && Math.abs(input.y) <= 2);
    return { scale: input.scale, x: input.x, y: input.y };
  };
  return { layout: 'overlay', opacity: value.opacity, reference: layer(value.reference), self: layer(value.self) };
}
/** @returns {import('./types').Library} */
export function validateBackup(input) {
  check(input && typeof input === 'object');
  rejectDangerous(input);
  check(input.format === 'dance-stamp' && [1, 2, 3].includes(input.schemaVersion) && ['backup', 'share'].includes(input.kind), '不支援這個備份版本或種類，沒有改動本機資料。');

  check(id(input.sourceLibraryId) && text(input.exportedAt) && Number.isFinite(Date.parse(input.exportedAt)));
  // 舊備份只有空準備表；新版必須明確帶表，避免降版後靜默遺失私人紀錄。
  if (input.schemaVersion < 3) { check(input.preparations === undefined || Array.isArray(input.preparations) && input.preparations.length === 0); input = { ...input, preparations: [] }; }
  for (const table of tables) check(Array.isArray(input[table]) && input[table].length <= 10_000);
  // v1 從未支援動作，不能猜測舊草案欄位或把新版資料偷偷降級。
  if (input.schemaVersion === 1) check(input.moves.length === 0, 'v1 不支援動作庫，請保留原備份。');
  const maps = Object.fromEntries(tables.map(table => {
    const map = new Map();
    for (const row of input[table]) { check(row && id(row.id) && !map.has(row.id)); map.set(row.id, row); }
    return [table, map];
  }));
  const out = newLibrary(); out.kind = input.kind; if (input.kind === 'share') out.schemaVersion = 2; out.sourceLibraryId = input.sourceLibraryId; out.exportedAt = input.exportedAt;
  for (const v of input.videos) {
    check(text(v.title) && integer(v.durationMs) && v.durationMs > 0 && integer(v.revision) && v.revision > 0);
    const classification = {};
    // 舊分享中的合法分類也須保留，不能升 v2 時把使用者明確加入的欄位丟掉。
    for (const field of ['teacher', 'danceStyle']) if (v[field] !== undefined) { check(text(v[field], 200)); classification[field] = v[field]; }
    if (v.recordedDate !== undefined) { check(courseDate(v.recordedDate)); classification.recordedDate = v.recordedDate; }
    // #351 本身不另升版或新增資料表；選填角色與視角標籤缺失時不補欄位，確保舊 v1/v2 與 v3 備份位元組語意不變。
    if (v.role !== undefined) { check(typeof v.role === 'string' && Object.hasOwn(videoRoles, v.role), '角色標籤不正確，沒有匯入任何資料。'); classification.role = v.role; }
    if (v.angleLabel !== undefined) { check(text(v.angleLabel, 200), '視角標籤格式不正確，沒有匯入任何資料。'); classification.angleLabel = v.angleLabel; }
    out.videos.push({ id: v.id, title: v.title, durationMs: v.durationMs, revision: v.revision, ...classification, ...(v.beatGrid === undefined ? {} : { beatGrid: validateBeatGrid(v.beatGrid, v.durationMs) }) });
  }
  for (const move of input.moves) {
    check(text(move.name) && move.name.trim().length > 0 && text(move.danceStyle, 200));
    check(Object.hasOwn(moveStatuses, move.status) && integer(move.revision) && move.revision > 0);
    out.moves.push({ id: move.id, name: move.name, danceStyle: move.danceStyle, status: move.status, revision: move.revision });
  }
  for (const a of input.assets) {
    check(['reference', 'take', 'vs'].includes(a.kind) && integer(a.byteLength) && text(a.mimeType, 200));
    check(a.videoId === undefined || maps.videos.has(a.videoId));
    check(a.durationMs === undefined || (integer(a.durationMs) && a.durationMs > 0));
    check(a.originalName === undefined || text(a.originalName));
    out.assets.push({ id: a.id, ...(a.videoId ? { videoId: a.videoId } : {}), kind: a.kind, byteLength: a.byteLength, mimeType: a.mimeType, ...(a.durationMs ? { durationMs: a.durationMs } : {}), ...(a.originalName === undefined ? {} : { originalName: a.originalName }), mediaIncluded: false });
  }
  for (const m of input.markers) {
    check(maps.videos.has(m.videoId));
    validateMarkerRange(m.startMs, m.endMs, maps.videos.get(m.videoId).durationMs);
    check(text(m.title) && text(m.note, 20_000) && integer(m.revision) && m.revision > 0);
    if (input.schemaVersion >= 2) check(m.moveId === undefined || maps.moves.has(m.moveId));
    out.markers.push({ id: m.id, videoId: m.videoId, startMs: m.startMs, ...(m.endMs !== undefined ? { endMs: m.endMs } : {}), title: m.title, note: m.note, revision: m.revision, ...(input.schemaVersion >= 2 && m.moveId !== undefined ? { moveId: m.moveId } : {}) });
  }
  for (const t of input.takes) {
    check(maps.videos.has(t.referenceVideoId) && maps.assets.get(t.cameraAssetId)?.kind === 'take');
    check(integer(t.referenceStartMs) && integer(t.referenceEndMs) && t.referenceEndMs > t.referenceStartMs && t.referenceEndMs <= maps.videos.get(t.referenceVideoId).durationMs);
    // take 也代表既有雙片配對，備份必須容納合法長比較；新相機另由 captureDuration 限制。
    check([0.5, 0.75, 1].includes(t.rate) && (t.referenceEndMs - t.referenceStartMs) / t.rate <= MAX_COMPARISON_MS);
    check(['ready', 'interrupted', 'failed', 'recording'].includes(t.state) && text(t.createdAt) && Number.isFinite(Date.parse(t.createdAt)));
    let captureTiming;
    if (t.captureTiming !== undefined) {
      check(t.captureTiming && typeof t.captureTiming === 'object' && integer(t.captureTiming.recorderRequestedMs));
      const timing = t.captureTiming;
      for (const key of ['recorderStartedMs', 'referencePlayResolvedMs', 'referenceAtPlayMs']) check(timing[key] === undefined || integer(timing[key]));
      check(timing.referenceAtPlayMs === undefined || timing.referenceAtPlayMs <= maps.videos.get(t.referenceVideoId).durationMs);
      // 單調時間只供觀測，不推導影格同步；白名單排除裝置與原始錯誤資訊。
      captureTiming = { recorderRequestedMs: timing.recorderRequestedMs, ...Object.fromEntries(['recorderStartedMs', 'referencePlayResolvedMs', 'referenceAtPlayMs'].filter(key => timing[key] !== undefined).map(key => [key, timing[key]])) };
    }
    out.takes.push({ id: t.id, referenceVideoId: t.referenceVideoId, cameraAssetId: t.cameraAssetId, referenceStartMs: t.referenceStartMs, referenceEndMs: t.referenceEndMs, rate: t.rate, state: t.state === 'recording' ? 'interrupted' : t.state, createdAt: t.createdAt, ...(captureTiming ? { captureTiming } : {}), ...(t.beatGrid === undefined ? {} : { beatGrid: validateBeatGrid(t.beatGrid, maps.videos.get(t.referenceVideoId).durationMs) }) });
  }
  for (const r of input.recipes) {
    check(maps.takes.has(r.takeId) && Number.isSafeInteger(r.offsetMs) && typeof r.referenceMirror === 'boolean' && typeof r.selfMirror === 'boolean');
    check(r.layout === 'side-by-side' && r.audioSource === 'reference' && integer(r.revision) && r.revision > 0);
    out.recipes.push({ id: r.id, takeId: r.takeId, offsetMs: r.offsetMs, referenceMirror: r.referenceMirror, selfMirror: r.selfMirror, layout: r.layout, audioSource: r.audioSource, revision: r.revision });
  }
  for (const e of input.exports) {
    check(maps.recipes.has(e.recipeId) && maps.assets.get(e.assetId)?.kind === 'vs' && integer(e.recipeRevision) && e.recipeRevision > 0);
    check(text(e.mimeType, 200) && ['ready', 'interrupted', 'failed'].includes(e.state) && text(e.createdAt) && Number.isFinite(Date.parse(e.createdAt)));
    out.exports.push({ id: e.id, recipeId: e.recipeId, recipeRevision: e.recipeRevision, assetId: e.assetId, mimeType: e.mimeType, state: e.state, createdAt: e.createdAt, ...(e.presentation === undefined ? {} : { presentation: exportPresentation(e.presentation) }) });
  }
  for (const p of input.preparations) out.preparations.push(validatePreparation(p, maps.videos.get(p.videoId)?.durationMs));
  check(input.kind !== 'share' || out.preparations.length === 0, '分享不能包含私人準備與心得。');
  // 白名單重新建立物件，絕不把路徑、object URL 或任意外部欄位帶進資料庫。
  // 容量屬於可攜內容；讀回補上的媒體狀態不能擋住合法筆記與救援。僅空準備表的 v3 完整備份排除新增 18 bytes 外殼。
  const emptyPrepEnvelope = out.kind === 'backup' && out.schemaVersion === 3 && out.preparations.length === 0 ? EMPTY_PREPARATIONS_ENVELOPE_BYTES : 0;
  check(new Blob([JSON.stringify(out)]).size <= MAX_BACKUP_BYTES + emptyPrepEnvelope, '筆記資料超過 10 MiB，請先保存備份。');
  return out;
}
export function parseBackup(source) {
  const rawBytes = new Blob([source]).size;
  check(rawBytes <= MAX_BACKUP_BYTES + EMPTY_PREPARATIONS_ENVELOPE_BYTES, '備份超過 10 MiB。');
  let input;
  try { input = JSON.parse(source); } catch { throw new Error(rawBytes > MAX_BACKUP_BYTES ? '備份超過 10 MiB。' : '備份不是有效 JSON。'); }
  const out = validateBackup(input);
  // 超過 10 MiB 的原檔僅放行無多餘空白的空準備表 v3 完整備份；超限舊檔或空白灌水仍拒絕。
  if (rawBytes > MAX_BACKUP_BYTES) {
    check(input.kind === 'backup' && input.schemaVersion === 3 && Array.isArray(input.preparations) && input.preparations.length === 0 && rawBytes === new Blob([JSON.stringify(out)]).size, '備份超過 10 MiB。');
  }
  return out;
}
/** @param {import('./types').Library} data */
export function migrateLibrary(data) {
  // 只在記憶體升版，保留本機媒體狀態；第一次成功交易才與新編輯一起提交。
  validateBackup(data);
  return { ...structuredClone(data), schemaVersion: 3, preparations: structuredClone(data.preparations || []) };
}
/** @param {import('./types').Library} data @param {{keyword?: string, danceStyle?: string, teacher?: string, from?: string, to?: string, status?: string, role?: string, angleLabel?: string}} filters */
export function searchLibrary(data, filters = {}) {
  // ponytail: 有上限的本機資料直接掃描，避免維護第二份離線索引與 migration。
  const tokens = foldText(filters.keyword).trim().split(/\s+/).filter(Boolean);
  const matches = values => tokens.every(token => foldText(values.join(' ')).includes(token));
  const includes = (value, query) => foldText(value).includes(foldText(query));
  const roleFilter = filters.role || '';
  const angleFilter = (filters.angleLabel || '').trim();
  const videos = new Map(data.videos.map(v => [v.id, v]));
  const moves = new Map(data.moves.map(m => [m.id, m]));
  const markersByVideo = new Map(), markersByMove = new Map();
  for (const marker of data.markers) {
    for (const [map, key] of /** @type {const} */ ([[markersByVideo, marker.videoId], [markersByMove, marker.moveId]])) {
      const group = map.get(key) || []; group.push(marker); map.set(key, group);
    }
  }
  const videoScope = v => includes(v.teacher, filters.teacher) && matchesRoleAndAngle(v, filters) && (!filters.from || (v.recordedDate && v.recordedDate >= filters.from)) && (!filters.to || (v.recordedDate && v.recordedDate <= filters.to));
  const courseText = v => [v.title, v.teacher, v.danceStyle, v.recordedDate, v.role, v.role && Object.hasOwn(videoRoles, v.role) ? videoRoles[v.role] : '', v.angleLabel];
  const markerMatches = (marker, move) => {
    const v = videos.get(marker.videoId);
    return v && videoScope(v) && (includes(v.danceStyle, filters.danceStyle) || includes(move?.danceStyle, filters.danceStyle)) && matches([...courseText(v), marker.title, marker.note, move?.name, move?.danceStyle]);
  };
  const moveResults = data.moves.flatMap(move => {
    if (filters.status && move.status !== filters.status) return [];
    const markers = (markersByMove.get(move.id) || []).filter(m => markerMatches(m, move));
    const standalone = !filters.teacher && !filters.from && !filters.to && !roleFilter && !angleFilter && includes(move.danceStyle, filters.danceStyle) && matches([move.name, move.danceStyle]);
    return markers.length || standalone ? [{ move, markers }] : [];
  });
  const videoResults = data.videos.filter(v => {
    if (!videoScope(v)) return false;
    const markers = markersByVideo.get(v.id) || [];
    return (!filters.status && includes(v.danceStyle, filters.danceStyle) && matches(courseText(v))) || markers.some(m => (!filters.status || moves.get(m.moveId)?.status === filters.status) && markerMatches(m, moves.get(m.moveId)));
  });
  return { videos: videoResults, moves: moveResults };
}
/** @param {import('./types').Library} data @param {import('./types').Marker[]} markers */
export function practiceHistory(data, markers) {
  // 歷史來自既有 take 的老師區間；不新增易失聯的 take→marker 外鍵，也不改寫錄影配方。
  const byVideo = new Map();
  for (const marker of markers) { const group = byVideo.get(marker.videoId) || []; group.push(marker); byVideo.set(marker.videoId, group); }
  return data.takes.filter(take => (byVideo.get(take.referenceVideoId) || []).some(m => m.endMs === undefined ? m.startMs >= take.referenceStartMs && m.startMs < take.referenceEndMs : m.startMs < take.referenceEndMs && m.endMs > take.referenceStartMs)).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
}

/** @param {import('./types').Library} local @param {import('./types').ShareSelection} selection */
export function createShare(local, selection) {
  const selected = (rows, ids) => {
    const keys = new Set(ids);
    check([...keys].every(id => rows.some(row => row.id === id)), '分享選取已改變，請重新選擇。');
    return rows.filter(row => keys.has(row.id));
  };
  const markers = selected(local.markers, selection.markerIds), artifacts = selected(local.exports, selection.exportIds);
  const recipes = local.recipes.filter(r => selection.takeIds.includes(r.takeId) || artifacts.some(e => e.recipeId === r.id));
  const takes = selected(local.takes, [...selection.takeIds, ...recipes.map(r => r.takeId)]);
  const videos = selected(local.videos, [...selection.videoIds, ...markers.map(m => m.videoId), ...takes.map(t => t.referenceVideoId)]);
  check(videos.length > 0, '請至少選一份影片筆記或片段。');
  check(takes.every(t => recipes.some(r => r.takeId === t.id)), '選取的練習缺少配方，請先修復。');
  const assets = local.assets.filter(a => a.kind === 'reference' && videos.some(v => v.id === a.videoId) || takes.some(t => t.cameraAssetId === a.id) || artifacts.some(e => e.assetId === a.id));
  const out = newLibrary(); out.kind = 'share'; out.sourceLibraryId = local.sourceLibraryId;
  // 不能先展開整個物件再刪幾欄：未來動作庫、節拍或裝置欄位也必須預設不外流。
  out.videos = videos.map(v => ({ id: v.id, title: v.title, durationMs: v.durationMs, revision: v.revision,
    ...Object.fromEntries(['teacher', 'danceStyle', 'recordedDate'].filter(key => selection.fields.includes(key) && v[key] !== undefined).map(key => [key, v[key]])) }));
  out.markers = markers.map(m => ({ id: m.id, videoId: m.videoId, startMs: m.startMs, ...(m.endMs === undefined ? {} : { endMs: m.endMs }), title: m.title, note: selection.fields.includes('note') ? m.note : '', revision: m.revision }));
  out.assets = assets.map(a => ({ id: a.id, ...(a.videoId ? { videoId: a.videoId } : {}), kind: a.kind, byteLength: a.byteLength, mimeType: a.mimeType, ...(a.durationMs ? { durationMs: a.durationMs } : {}),
    ...(selection.fields.includes('originalName') && a.originalName !== undefined ? { originalName: a.originalName } : {}), mediaIncluded: false }));
  // v1 必填的建立時間用固定佔位值；不透露練習日期，也不讓每次匯出都製造內容衝突。
  const hiddenDate = '1970-01-01T00:00:00.000Z';
  out.takes = takes.map(t => ({ id: t.id, referenceVideoId: t.referenceVideoId, cameraAssetId: t.cameraAssetId, referenceStartMs: t.referenceStartMs, referenceEndMs: t.referenceEndMs, rate: t.rate, state: t.state, createdAt: hiddenDate }));
  out.recipes = recipes.map(r => ({ id: r.id, takeId: r.takeId, offsetMs: r.offsetMs, referenceMirror: r.referenceMirror, selfMirror: r.selfMirror, layout: r.layout, audioSource: r.audioSource, revision: r.revision }));
  out.exports = artifacts.map(e => ({ id: e.id, recipeId: e.recipeId, recipeRevision: e.recipeRevision, assetId: e.assetId, mimeType: e.mimeType, state: e.state, createdAt: hiddenDate, ...(e.presentation === undefined ? {} : { presentation: exportPresentation(e.presentation) }) }));
  return validateBackup(out);
}
/** @param {import('./types').Library} local @param {import('./types').Library} incoming */
export function mergeBackup(local, incoming) {
  incoming = validateBackup(incoming);
  check(incoming.kind === 'backup', '分享檔須先預覽並重建 ID，不能直接合併。');
  const next = migrateLibrary(local);

  const normalizedLocal = validateBackup(local);
  // 以整份來源記錄的對照表保證重匯入冪等；同 ID 衝突直接拒絕，保留全部本機資料。
  for (const table of tables) {
    const existing = new Map(normalizedLocal[table].map(row => /** @type {const} */ ([row.id, row])));
    for (const row of incoming[table]) {
      const old = existing.get(row.id);
      if (old && JSON.stringify(old) !== JSON.stringify(row)) throw new Error('備份與本機有相同 ID 的不同內容；請保留原檔，改用另一個瀏覽器資料夾還原。');
      if (!old) (/** @type {Array<{id: string, state?: string, storageKind?: string}>} */ (next[table])).push(table === 'assets' ? { ...row, state: 'missing', storageKind: 'external' } : row);
    }
  }
  validateBackup(next);
  return next;
}

// 同一份關聯表用於依賴閉包與 ID 重寫，避免副本把 take／輸出連到本機另一支影片。
const backupRelations = { videos: {}, assets: { videoId: 'videos' }, markers: { videoId: 'videos', moveId: 'moves' }, takes: { referenceVideoId: 'videos', cameraAssetId: 'assets' }, recipes: { takeId: 'takes' }, exports: { recipeId: 'recipes', assetId: 'assets' }, moves: {}, preparations: { videoId: 'videos' } };
const rowKey = (table, id) => table + ':' + id;
const canonical = row => JSON.stringify(row);
/** @param {import('./types').Recipe[]} recipes */
function recipeSettingsByTake(recipes) {
  const groups = new Map();
  for (const { id: _id, takeId, ...settings } of recipes) {
    const group = groups.get(takeId) || []; group.push(canonical(settings)); groups.set(takeId, group);
  }
  for (const group of groups.values()) group.sort();
  return groups;
}
function rewriteBackupRow(row, table, ids) {
  const next = { ...row, id: ids[table].get(row.id) || row.id };
  for (const [field, parent] of Object.entries(backupRelations[table])) if (row[field] !== undefined) next[field] = ids[parent].get(row[field]) || row[field];
  return next;
}
async function backupUUID(value, signal) {
  signal?.throwIfAborted();
  if (!crypto.subtle) throw new Error('安全匯入副本需要受信任的 HTTPS 或本機預覽；原資料保留。');
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))).slice(0, 16);
  signal?.throwIfAborted();
  // 只對筆記描述建立可重現的 UUIDv8，不讀影片內容，也不把 hash 當身分或授權證明。
  bytes[6] = (bytes[6] & 15) | 128; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
/** @param {import('./types').Library} local @param {import('./types').Library} source @param {AbortSignal} [signal] */
export async function planBackupImport(local, source, signal) {
  const existingData = validateBackup(local), incoming = validateBackup(source);
  const shared = incoming.kind === 'share';
  // 分享永遠重建 ID，連空庫或寄回原作者也不能信任寄件者的本機身分。
  const empty = tables.every(table => existingData[table].length === 0), foreign = shared || !empty && local.sourceLibraryId !== incoming.sourceLibraryId;
  const ids = Object.fromEntries(tables.map(table => [table, new Map()]));
  if (foreign) {
    for (const table of tables) for (const row of incoming[table]) ids[table].set(row.id, await backupUUID([shared ? 'dance-stamp-share-v1' : 'dance-stamp-import-v1', incoming.sourceLibraryId, table, row.id], signal));
    for (const table of tables) for (const row of incoming[table]) Object.assign(row, rewriteBackupRow(row, table, ids));
  }
  const existing = Object.fromEntries(tables.map(table => [table, new Map(existingData[table].map(row => /** @type {const} */ ([row.id, row])))]));
  const conflicts = [];
  const forks = new Set();
  for (const table of tables) for (const row of incoming[table]) {
    const old = existing[table].get(row.id);
    if (old && canonical(old) !== canonical(row)) { conflicts.push({ table, id: row.id }); forks.add(rowKey(table, row.id)); }
  }
  // 示範媒體變更也要分開筆記主體，否則同一 video 會出現兩個不同的 reference。
  let changed = true;
  while (changed) {
    changed = false;
    const fork = (table, id) => { const key = rowKey(table, id); if (!forks.has(key)) { forks.add(key); changed = true; } };
    for (const asset of incoming.assets) if (asset.kind === 'reference' && asset.videoId && forks.has(rowKey('assets', asset.id))) fork('videos', asset.videoId);
    for (const artifact of incoming.exports) if (forks.has(rowKey('exports', artifact.id))) fork('assets', artifact.assetId);
    // 開啟入口以 take 選配方；只複製 recipe 會讓新校正永遠被第一份舊配方遮住。
    for (const recipe of incoming.recipes) if (forks.has(rowKey('recipes', recipe.id))) fork('takes', recipe.takeId);
    for (const table of tables) for (const row of incoming[table]) {
      if (Object.entries(backupRelations[table]).some(([field, parent]) => row[field] !== undefined && forks.has(rowKey(parent, row[field])))) fork(table, row.id);
    }
  }
  const referenceGroups = new Map();
  for (const asset of incoming.assets) if (asset.kind === 'reference' && asset.videoId) {
    const group = referenceGroups.get(asset.videoId) || []; group.push(asset); referenceGroups.set(asset.videoId, group);
  }
  for (const group of referenceGroups.values()) group.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const records = Object.fromEntries(tables.map(table => [table, new Map(incoming[table].map(row => /** @type {const} */ ([row.id, row])))]));
  const exportGroups = new Map(), videoSignatures = new Map();
  for (const artifact of incoming.exports) { const group = exportGroups.get(artifact.assetId) || []; group.push(artifact); exportGroups.set(artifact.assetId, group); }
  for (const group of exportGroups.values()) group.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const videoSignature = id => {
    // 共用的示範描述只 hash 一次，避免大型備份中每個輸出重複序列化整份來源。
    if (!videoSignatures.has(id)) videoSignatures.set(id, backupUUID(['dance-stamp-origin-v1', records.videos.get(id), referenceGroups.get(id) || []], signal));
    return videoSignatures.get(id);
  };
  const copies = Object.fromEntries(tables.map(table => [table, new Map()]));
  const recipeGroups = recipeSettingsByTake(incoming.recipes), existingRecipes = recipeSettingsByTake(existingData.recipes);
  // move 是 marker 的父項；先配置動作副本 ID，marker 的穩定 ID 才包含正確關聯。
  for (const table of ['moves', ...tables.filter(table => table !== 'moves')]) {
    const reserved = new Set(incoming[table].map(row => row.id));
    for (const row of incoming[table]) {
      if (!forks.has(rowKey(table, row.id))) continue;
      const rewritten = rewriteBackupRow(row, table, copies);
      let referenceFingerprint = table === 'videos' ? await videoSignature(row.id) : [];
      // 相同 take 的不同備份校正需要不同副本；不靠 recipe 的新 ID 反推，避免循環相依。
      if (table === 'takes') referenceFingerprint = recipeGroups.get(row.id) || [];
      if (table === 'assets' && 'kind' in row && row.kind === 'vs') {
        const origins = [];
        // 複製配方不能誤取本機舊 VS；描述含來源版本，沒有複製影片 bytes。
        for (const artifact of exportGroups.get(row.id) || []) {
          const recipe = records.recipes.get(artifact.recipeId), take = records.takes.get(recipe.takeId);
          origins.push([artifact, recipe, take, await videoSignature(take.referenceVideoId), records.assets.get(take.cameraAssetId)]);
        }
        referenceFingerprint = origins;
      }
      let assigned = false;
      // 已匯入的副本若再被編輯，尋找下一個穩定 ID；原件及編輯版都不能覆寫。
      for (let counter = 0; counter <= existing[table].size + incoming[table].length; counter++) {
        const id = await backupUUID(['dance-stamp-copy-v1', incoming.sourceLibraryId, table, rewritten, referenceFingerprint, counter], signal);
        if (reserved.has(id)) continue;
        const old = existing[table].get(id);
        if (old && canonical(old) !== canonical({ ...rewritten, id })) continue;
        // 已匯入的校正若被編輯，原 take 也要保留；不可再往同一 take 塞第二份不可選的 recipe。
        if (old && table === 'takes' && canonical(existingRecipes.get(id) || []) !== canonical(recipeGroups.get(row.id) || [])) continue;
        copies[table].set(row.id, id); reserved.add(id); assigned = true; break;
      }
      if (!assigned) throw new Error('無法安全配置副本 ID；原資料保留，沒有匯入。');
    }
  }
  for (const table of tables) for (const row of incoming[table]) Object.assign(row, rewriteBackupRow(row, table, copies));
  const additions = Object.fromEntries(tables.map(table => [table, incoming[table].filter(row => !existing[table].has(row.id)).length]));
  const added = Object.values(additions).reduce((sum, count) => sum + count, 0);
  // 只有完成 ID／衝突規劃的資料才能走低階合併，避免其他呼叫者誤信分享檔的原 ID。
  incoming.kind = 'backup';
  const data = mergeBackup(local, incoming);
  if (empty && !shared) data.sourceLibraryId = incoming.sourceLibraryId;
  signal?.throwIfAborted();
  // 雲端另存仍須沿用既有穩定副本 ID；回傳純映射，讓下載的原片不會接到被保留的舊配方。
  const mapping = Object.fromEntries(tables.map(table => [table, Object.fromEntries((source[table] || []).map(row => { const mapped = ids[table].get(row.id) || row.id; return [row.id, copies[table].get(mapped) || mapped]; }))]));
  return { data, additions, added, conflicts, mapping, copied: forks.size, differentSource: foreign, skipped: tables.reduce((sum, table) => sum + incoming[table].length, 0) - added };
}

/** @param {import('./types').Video[]} videos */
export function videoLabels(videos) {
  const counts = new Map(), seen = new Map();
  for (const video of videos) counts.set(video.title, (counts.get(video.title) || 0) + 1);
  return new Map(videos.map(video => {
    const index = (seen.get(video.title) || 0) + 1; seen.set(video.title, index);
    return [video.id, counts.get(video.title) > 1 ? video.title + '（第' + index + '份）' : video.title];
  }));
}

/** @param {import('./types').Library} local @param {'copy'|'take'|'export'|'video'|'move'} kind @param {string} id */
export function planDeletion(local, kind, id) {
  validateBackup(local);
  const data = structuredClone(local), candidates = new Set(), locks = new Set();
  const table = ({ copy: 'assets', take: 'takes', export: 'exports', video: 'videos', move: 'moves' })[kind];
  if (!table || !data[table].some(row => row.id === id)) throw new Error('找不到要移除的資料；原資料保留。');
  if (kind === 'move') {
    // 移除動作只是解除分類，不能刪掉跨課程共用的標記、配方或原片。
    data.moves = data.moves.filter(move => move.id !== id);
    for (const marker of data.markers) if (marker.moveId === id) { delete marker.moveId; marker.revision++; }
  } else if (kind === 'copy') {
    const asset = data.assets.find(a => a.id === id);
    if (!asset) throw new Error('媒體描述已失聯；原資料保留。');
    Object.assign(asset, { state: 'missing', storageKind: 'external', mediaIncluded: false });
    data.takes.filter(t => t.cameraAssetId === id || asset.videoId === t.referenceVideoId).forEach(t => { locks.add(t.id); });
  } else {
    const removedTakes = new Set(data.takes.filter(t => kind === 'take' ? t.id === id : kind === 'video' && t.referenceVideoId === id).map(t => t.id));
    const removedRecipes = new Set(data.recipes.filter(r => removedTakes.has(r.takeId)).map(r => r.id));
    for (const t of data.takes) if (removedTakes.has(t.id)) { candidates.add(t.cameraAssetId); locks.add(t.id); }
    for (const a of data.exports) if ((kind === 'export' && a.id === id) || removedRecipes.has(a.recipeId)) candidates.add(a.assetId);
    data.exports = data.exports.filter(a => !(kind === 'export' && a.id === id) && !removedRecipes.has(a.recipeId));
    data.recipes = data.recipes.filter(r => !removedRecipes.has(r.id));
    data.takes = data.takes.filter(t => !removedTakes.has(t.id));
    if (kind === 'video') {
      data.assets.filter(a => a.videoId === id).forEach(a => { candidates.add(a.id); });
      data.preparations = (data.preparations || []).filter(p => p.videoId !== id);
      data.videos = data.videos.filter(v => v.id !== id); data.markers = data.markers.filter(m => m.videoId !== id);
    }
    // 多個配方可共用原片；只刪失去所有關聯的媒體，不能順手清掉其他 take 的副本。
    const videos = new Set(data.videos.map(v => v.id));
    const used = new Set([...data.takes.map(t => t.cameraAssetId), ...data.exports.map(a => a.assetId), ...data.assets.filter(a => a.videoId && videos.has(a.videoId)).map(a => a.id)]);
    data.assets = data.assets.filter(a => !candidates.has(a.id) || used.has(a.id));
  }
  validateBackup(data);
  const assets = new Set(data.assets.map(a => a.id)), takes = new Set(data.takes.map(t => t.id));
  const mediaIds = kind === 'copy' ? [id] : local.assets.filter(a => !assets.has(a.id)).map(a => a.id);
  const takeIds = local.takes.filter(t => !takes.has(t.id)).map(t => t.id);
  // chunks 以相機 asset ID 為 key，不是 take ID；共用原片仍被引用時不得清理其分段。
  const chunkIds = kind === 'copy' ? [] : local.assets.filter(a => a.kind === 'take' && !assets.has(a.id)).map(a => a.id);
  const counts = Object.fromEntries(['videos', 'markers', 'takes', 'recipes', 'exports'].map(name => [name, local[name].length - data[name].length]));
  return { data, mediaIds, takeIds, chunkIds, locks: [...locks].sort(), counts, kind, id };
}
/** @param {import('./types').Library} data @param {Set<string>} stored @param {Set<string>} session */
export function mediaInventory(data, stored, session) {
  const names = videoLabels(data.videos), owners = new Map(), takes = new Map(data.takes.map(t => [t.id, t])), recipes = new Map(data.recipes.map(r => [r.id, r]));
  const addOwner = (assetId, videoId) => { const group = owners.get(assetId) || new Set(); group.add(videoId); owners.set(assetId, group); };
  for (const asset of data.assets) if (asset.videoId) addOwner(asset.id, asset.videoId);
  for (const take of data.takes) addOwner(take.cameraAssetId, take.referenceVideoId);
  for (const artifact of data.exports) {
    const recipe = recipes.get(artifact.recipeId), take = recipe && takes.get(recipe.takeId);
    if (take) addOwner(artifact.assetId, take.referenceVideoId);
  }
  const interrupted = new Set(data.takes.filter(t => t.state === 'interrupted' || t.state === 'recording').map(t => t.cameraAssetId));
  return data.assets.map(asset => {
    const ids = [...(owners.get(asset.id) || [])], labels = ids.slice(0, 3).map(id => names.get(id));
    const owner = labels.join('、') + (ids.length > 3 ? '等 ' + ids.length + ' 份筆記' : '');
    // 只依實際媒體 key／已確認的本次 File 判斷可用，不相信備份中的 ready 宣告。
    const availability = stored.has(asset.id) ? 'stored' : session.has(asset.id) ? 'session' : 'missing';
    return { asset, owner: owner || '未關聯的媒體', availability, interrupted: interrupted.has(asset.id) };
  });
}
