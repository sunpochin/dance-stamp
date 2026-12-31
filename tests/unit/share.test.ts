/* 檔案用途：驗證分享最小子集、逐欄隱私與匯入身分隔離。所在層：純資料驗收。主要關聯：library.js、DATA_FORMAT.md。 */
import { expect, test } from 'bun:test'
import { newLibrary, createShare, mergeBackup, validateBackup, parseBackup, planBackupImport } from '../../web/library.js'
function sample() {
  const data = newLibrary(), videoId = crypto.randomUUID(), selfId = crypto.randomUUID(), takeId = crypto.randomUUID(), recipeId = crypto.randomUUID(), vsId = crypto.randomUUID()
  data.videos.push({ id: videoId, title: '合成課程', durationMs: 8000, revision: 1, teacher: '合成老師', recordedDate: '2026-10-01', danceStyle: 'Salsa' })
  data.assets.push({ id: crypto.randomUUID(), videoId, kind: 'reference', byteLength: 10, mimeType: 'video/mp4', durationMs: 8000, originalName: 'synthetic-reference.mp4' }, { id: selfId, kind: 'take', byteLength: 20, mimeType: 'video/mp4' }, { id: vsId, kind: 'vs', byteLength: 30, mimeType: 'video/mp4' })
  for (const note of ['合成私密正文', '另一段未選正文']) data.markers.push({ id: crypto.randomUUID(), videoId, startMs: 1000, endMs: 3000, title: note === '合成私密正文' ? '八拍' : '未選片段', note, revision: 1 })
  data.takes.push({ id: takeId, referenceVideoId: videoId, cameraAssetId: selfId, referenceStartMs: 1000, referenceEndMs: 3000, rate: 1, state: 'ready', createdAt: '2026-10-02T00:00:00Z', captureTiming: { recorderRequestedMs: 123 } })
  data.recipes.push({ id: recipeId, takeId, offsetMs: 500, referenceMirror: true, selfMirror: false, layout: 'side-by-side', audioSource: 'reference', revision: 1 })
  data.exports.push({ id: crypto.randomUUID(), recipeId, recipeRevision: 1, assetId: vsId, mimeType: 'video/mp4', state: 'ready', createdAt: '2026-10-02T00:00:03Z' })
  return data
}
const selection = data => ({ videoIds: [], markerIds: [data.markers[0].id], takeIds: [], exportIds: [], fields: [] })
test('分享逐欄建立最小閉包，預設排除私人欄位與未選內容', () => {
  const local = sample(), before = structuredClone(local)
  for (const table of ['videos', 'assets', 'markers', 'takes', 'recipes', 'exports']) for (const row of local[table]) Object.assign(row, { futurePrivate: 'synthetic-private', deviceHandle: { path: 'synthetic-path' }, bpmPrivate: 123 })
  const result = createShare(local, selection(local)), json = JSON.stringify(result)
  expect(() => mergeBackup(newLibrary(), result)).toThrow('重建 ID'); expect(result.kind).toBe('share'); expect(result.videos).toHaveLength(1); expect(result.markers).toHaveLength(1)
  expect(result.assets).toHaveLength(1); expect(result.assets[0].kind).toBe('reference')
  expect(result.takes).toHaveLength(0); expect(result.recipes).toHaveLength(0); expect(result.exports).toHaveLength(0)
  for (const hidden of ['合成私密正文', '未選正文', '未選片段', '合成老師', '2026-10-01', 'synthetic-reference', 'futurePrivate', 'deviceHandle', 'synthetic-path', 'bpmPrivate', 'captureTiming']) expect(json).not.toContain(hidden)
  expect(result.markers[0].note).toBe(''); expect(result.assets[0].mediaIncluded).toBe(false)
  expect(local.markers[0].note).toBe(before.markers[0].note)
})
test('明確勾選私密欄位才帶出，備份還原不遺失，未知欄位仍排除', () => {
  const local = sample(), selected = selection(local)
  selected.fields = ['note', 'teacher', 'danceStyle', 'recordedDate', 'originalName', 'futurePrivate']
  const result = parseBackup(JSON.stringify(createShare(local, selected)))
  expect(result.markers[0].note).toBe(local.markers[0].note)
  expect(result.videos[0].teacher).toBe('合成老師'); expect(result.videos[0].recordedDate).toBe('2026-10-01')
  expect(result.assets[0].originalName).toBe('synthetic-reference.mp4')
  expect(validateBackup({ ...result, kind: 'backup' }).videos).toEqual(result.videos)
  expect(JSON.stringify(result)).not.toContain('futurePrivate')
})
test('選 VS 只補足該 take、配方與原片描述；不帶錄影觀測或建立日期', () => {
  const local = sample(), selected = selection(local); selected.exportIds = [local.exports[0].id]
  const result = createShare(local, selected)
  expect(result.takes).toHaveLength(1); expect(result.recipes).toHaveLength(1); expect(result.exports).toHaveLength(1); expect(result.assets).toHaveLength(3)
  expect(result.takes[0]).not.toHaveProperty('captureTiming')
  expect(result.takes[0].createdAt).toBe('1970-01-01T00:00:00.000Z')
  expect(result.recipes[0].offsetMs).toBe(500); expect(result.recipes[0].referenceMirror).toBe(true)
  expect(result.recipes[0].takeId).toBe(result.takes[0].id)
  expect(result.takes[0].referenceVideoId).toBe(result.videos[0].id)
  expect(JSON.stringify(result)).not.toContain('2026-10-02')
})
test('分享在空庫、同來源與不同來源均重建 ID，重匯及完整備份恢復後冪等', async () => {
  const local = sample(), selected = selection(local); selected.exportIds = [local.exports[0].id]
  const shared = createShare(local, selected)
  for (const target of [newLibrary(), local, sample()]) {
    const before = structuredClone(target), plan = await planBackupImport(target, shared), video = plan.data.videos.at(-1)!, take = plan.data.takes.at(-1)!, recipe = plan.data.recipes.at(-1)!
    expect(plan.data.sourceLibraryId).toBe(target.sourceLibraryId); expect(plan.data.kind).toBe('backup')
    expect(video.id).not.toBe(local.videos[0].id); expect(take.referenceVideoId).toBe(video.id); expect(recipe.takeId).toBe(take.id)
    expect(target).toEqual(before)
    expect((await planBackupImport(plan.data, shared)).added).toBe(0)
    const restored = await planBackupImport(newLibrary(), validateBackup(plan.data))
    expect((await planBackupImport(restored.data, shared)).added).toBe(0)
    const changed = structuredClone(shared); changed.markers[0].title = '合成新版本'
    const conflict = await planBackupImport(plan.data, changed)
    expect(conflict.conflicts).toHaveLength(1); expect(conflict.data.markers).toHaveLength(plan.data.markers.length + 1)
    expect((await planBackupImport(conflict.data, changed)).added).toBe(0)
  }
})
test('不同選取子集的共同片段仍冪等，錯誤選取／版本／關聯／超限與取消不修改資料', async () => {
  const local = sample(), selected = selection(local), before = structuredClone(local), shared = createShare(local, selected)
  selected.markerIds.push(local.markers[1].id)
  const first = await planBackupImport(newLibrary(), shared), expanded = await planBackupImport(first.data, createShare(local, selected))
  expect(expanded.additions.markers).toBe(1); expect(expanded.additions.videos).toBe(0)
  expect(() => createShare(local, { ...selected, markerIds: [crypto.randomUUID()] })).toThrow()
  expect(() => createShare(local, { ...selection(local), markerIds: [] })).toThrow()
  for (const bad of [{ ...shared, schemaVersion: 99 }, { ...shared, videos: [] }, { ...shared, markers: [{ ...shared.markers[0], note: 'x'.repeat(20001) }] }]) await expect(planBackupImport(local, bad)).rejects.toThrow()
  const controller = new AbortController(); controller.abort(); await expect(planBackupImport(local, shared, controller.signal)).rejects.toThrow()
  expect(local).toEqual(before)
})

test('動作庫的分享仍不帶動作，v1 合法分類升 v2 並保持跨版本重匯冪等', async () => {
  const local = sample(), moveId = crypto.randomUUID()
  local.moves.push({ id: moveId, name: '合成私人動作', danceStyle: 'Salsa', status: 'wanted', revision: 1 })
  local.markers[0].moveId = moveId
  const selected = selection(local); selected.fields = ['teacher', 'danceStyle', 'recordedDate', 'originalName']
  const shared = createShare(local, selected)
  expect(shared.schemaVersion).toBe(2); expect(shared.moves).toEqual([])
  expect(shared.markers[0]).not.toHaveProperty('moveId')
  expect(JSON.stringify(shared)).not.toContain('合成私人動作')
  const legacy = { ...structuredClone(shared), schemaVersion: 1 }, before = JSON.stringify(legacy)
  const normalized = validateBackup(legacy)
  expect(normalized.videos).toEqual(shared.videos); expect(normalized.assets).toEqual(shared.assets)
  expect(normalized.schemaVersion).toBe(2); expect(JSON.stringify(legacy)).toBe(before)
  const target = sample(), targetBefore = structuredClone(target), imported = await planBackupImport(target, legacy)
  expect(imported.data.moves).toEqual(target.moves)
  expect((await planBackupImport(imported.data, shared)).added).toBe(0)
  expect(target).toEqual(targetBefore)
})

test('完整 v2 備份保留分類及拍點，分享仍排除老師與 take 的拍點快照', () => {
  const local = sample(), grid = { bpm: 120, firstBeatMs: 350, countInBeats: 4 }
  local.videos[0].beatGrid = grid; local.takes[0].beatGrid = { ...grid, bpm: 124 }
  const restored = validateBackup(local)
  expect(restored.videos[0].teacher).toBe(local.videos[0].teacher)
  expect(restored.videos[0].beatGrid).toEqual(grid)
  expect(restored.takes[0].beatGrid).toEqual(local.takes[0].beatGrid)
  const selected = selection(local); selected.exportIds = [local.exports[0].id]; selected.fields = ['beatGrid']
  const shared = createShare(local, selected)
  expect(shared.videos[0]).not.toHaveProperty('beatGrid'); expect(shared.takes[0]).not.toHaveProperty('beatGrid')
  expect(local.takes[0].beatGrid.bpm).toBe(124)
})

test('疊影輸出外觀保留於備份及選定分享，越界資料拒絕', () => {
  const data = sample()
  const presentation = { layout: 'overlay', opacity: 0.32, reference: { scale: 1.8, x: 0.125, y: -0.1 }, self: { scale: 0.8, x: -0.05, y: 0 } } as const
  Object.assign(data.exports[0], { presentation })
  expect(validateBackup(data).exports[0].presentation).toEqual(presentation)
  expect(parseBackup(JSON.stringify(data)).exports[0].presentation).toEqual(presentation)
  const selection = { videoIds: [], markerIds: [], takeIds: [], exportIds: [data.exports[0].id], fields: [] }
  expect(createShare(data, selection).exports[0].presentation).toEqual(presentation)
  for (const invalid of [null, { ...presentation, opacity: NaN }, { ...presentation, opacity: 1.01 }, { ...presentation, reference: { scale: 0.24, x: 0, y: 0 } }, { ...presentation, self: { scale: 1, x: 2.1, y: 0 } }]) {
    Object.assign(data.exports[0], { presentation: invalid })
    expect(() => validateBackup(data)).toThrow()
  }
})

test('多份練習與輸出並存時僅匯出選定閉包，單選影片不帶標記或練習', () => {
  const local = sample(), videoId = local.videos[0].id
  const otherSelfId = crypto.randomUUID(), otherTakeId = crypto.randomUUID(), otherRecipeId = crypto.randomUUID(), otherVsId = crypto.randomUUID(), otherExportId = crypto.randomUUID()
  local.assets.push(
    { id: otherSelfId, kind: 'take', byteLength: 21, mimeType: 'video/mp4', originalName: 'other-self-private.mp4' },
    { id: otherVsId, kind: 'vs', byteLength: 31, mimeType: 'video/mp4', originalName: 'other-vs-private.mp4' },
  )
  local.takes.push({ id: otherTakeId, referenceVideoId: videoId, cameraAssetId: otherSelfId, referenceStartMs: 2000, referenceEndMs: 4000, rate: 0.75, state: 'recording', createdAt: '2026-10-03T00:00:00Z' })
  local.recipes.push({ id: otherRecipeId, takeId: otherTakeId, offsetMs: -250, referenceMirror: false, selfMirror: true, layout: 'side-by-side', audioSource: 'reference', revision: 1 })
  local.exports.push({ id: otherExportId, recipeId: otherRecipeId, recipeRevision: 1, assetId: otherVsId, mimeType: 'video/mp4', state: 'ready', createdAt: '2026-10-03T00:00:05Z' })

  const videoOnly = createShare(local, { videoIds: [videoId], markerIds: [], takeIds: [], exportIds: [], fields: [] })
  expect(videoOnly.videos).toHaveLength(1)
  expect(videoOnly.assets).toHaveLength(1)
  expect(videoOnly.markers).toHaveLength(0)
  expect(videoOnly.takes).toHaveLength(0)
  expect(videoOnly.recipes).toHaveLength(0)
  expect(videoOnly.exports).toHaveLength(0)

  const takeOnly = createShare(local, { videoIds: [], markerIds: [], takeIds: [otherTakeId, otherTakeId], exportIds: [], fields: [] })
  expect(takeOnly.takes).toHaveLength(1)
  // recording 狀態在可攜格式須正規化為 interrupted，避免接收端誤認仍在錄影。
  expect(takeOnly.takes[0].state).toBe('interrupted')
  expect(takeOnly.recipes).toHaveLength(1)
  expect(takeOnly.recipes[0].id).toBe(otherRecipeId)
  expect(takeOnly.exports).toHaveLength(0)
  expect(takeOnly.assets.map(a => a.kind).sort()).toEqual(['reference', 'take'])
  expect(JSON.stringify(takeOnly)).not.toContain('other-self-private')
  expect(JSON.stringify(takeOnly)).not.toContain('other-vs-private')
  expect(JSON.stringify(takeOnly)).not.toContain(local.takes[0].id)

  const takeWithName = createShare(local, { videoIds: [], markerIds: [], takeIds: [otherTakeId], exportIds: [], fields: ['originalName'] })
  expect(takeWithName.assets.find(a => a.id === otherSelfId)?.originalName).toBe('other-self-private.mp4')
  expect(takeWithName.assets.some(a => a.id === otherVsId)).toBe(false)

  const exportOnly = createShare(local, { videoIds: [], markerIds: [], takeIds: [], exportIds: [otherExportId], fields: [] })
  expect(exportOnly.exports.map(e => e.id)).toEqual([otherExportId])
  expect(exportOnly.recipes.map(r => r.id)).toEqual([otherRecipeId])
  expect(exportOnly.takes.map(t => t.id)).toEqual([otherTakeId])
  expect(exportOnly.assets.map(a => a.kind).sort()).toEqual(['reference', 'take', 'vs'])
})

test('缺少配方的練習被拒絕；不同時間重匯、疊影外觀與危險鍵／假媒體旗標安全處理', async () => {
  const local = sample()
  const presentation = { layout: 'overlay', opacity: 0.4, reference: { scale: 1.2, x: 0, y: 0 }, self: { scale: 1, x: 0.1, y: -0.1 } } as const
  Object.assign(local.exports[0], { presentation })
  const firstExport = createShare(local, { videoIds: [], markerIds: [local.markers[0].id], takeIds: [], exportIds: [local.exports[0].id], fields: [] })
  const secondExport = { ...createShare(local, { videoIds: [], markerIds: [local.markers[0].id], takeIds: [], exportIds: [local.exports[0].id], fields: [] }), exportedAt: '2026-12-31T15:00:00.000Z' }
  const firstPlan = await planBackupImport(newLibrary(), firstExport)
  expect(firstPlan.data.exports[0].presentation).toEqual(presentation)
  expect((await planBackupImport(firstPlan.data, secondExport)).added).toBe(0)

  // 偽造 mediaIncluded: true 不可讓匯入端誤認 JSON 已夾帶影片。
  const forgedMedia = structuredClone(firstExport)
  forgedMedia.assets[0].mediaIncluded = true
  expect(validateBackup(forgedMedia).assets[0].mediaIncluded).toBe(false)
  // 以合法分享檔為基底注入危險鍵，確保是因為 rejectDangerous 而非缺欄才被拒絕。
  const validShareJson = JSON.stringify(firstExport)
  expect(parseBackup(validShareJson).videos).toHaveLength(1)
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const pollutedJson = validShareJson.replace('{', `{"${key}":{"polluted":true},`)
    expect(() => parseBackup(pollutedJson)).toThrow('備份格式不正確')
  }

  const orphanTake = sample()
  orphanTake.recipes = []
  expect(() => createShare(orphanTake, { videoIds: [], markerIds: [], takeIds: [orphanTake.takes[0].id], exportIds: [], fields: [] })).toThrow('缺少配方')
})
