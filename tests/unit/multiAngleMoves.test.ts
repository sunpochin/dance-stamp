/* 檔案用途：驗證雙人舞角色與視角標籤的 v1/v2 相容、驗證拒絕、檢索篩選、衝突重匯冪等與多角度切換防呆。所在層：純資料與介面合約回歸。主要關聯：web/library.js、web/multi-angle.js、web/main.js、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import {
  createShare,
  mergeBackup,
  migrateLibrary,
  newLibrary,
  parseBackup,
  planBackupImport,
  searchLibrary,
  tables,
  validateBackup,
  videoLabels,
  videoRoles,
} from '../../web/library.js'
import {
  clampComparisonRangeForAngle,
  createMoveAngleIndex,
  evaluateAngleSwitchGuard,
  formatAngleDisplayLabel,
  formatVideoAngleBadge,
  formatVideoRoleShort,
  listAnglesForMove,
  listSiblingAnglesForVideo,
} from '../../web/multi-angle.js'
import {
  classifyOperationFailure,
  createOperationMachine,
  shouldRestoreOperationFocus,
  transitionOperation,
} from '../../web/operation-lifecycle.js'
import { MAX_COMPARISON_MS } from '../../web/timeline.js'
import { webFiles } from '../../scripts/web-assets'
import { findUiVisibilityContractViolations, parseHtmlElements } from './uiDeferredVisibilityContract.test'

const root = resolve(import.meta.dir, '../..')

function makeMultiAngleLibrary() {
  const data = newLibrary()
  const moveId = crypto.randomUUID()
  const soloMoveId = crypto.randomUUID()
  const leadVideoId = crypto.randomUUID()
  const followVideoId = crypto.randomUUID()
  const legacyVideoId = crypto.randomUUID()
  const leadAssetId = crypto.randomUUID()
  const followAssetId = crypto.randomUUID()

  data.moves.push(
    { id: moveId, name: 'Cross Body Lead', danceStyle: 'Salsa', status: 'practicing', revision: 1 },
    { id: soloMoveId, name: '獨立 Shine', danceStyle: 'Salsa', status: 'wanted', revision: 1 },
  )
  data.videos.push(
    {
      id: leadVideoId,
      title: '週二班正面示範',
      teacher: '老師甲',
      danceStyle: 'Salsa',
      recordedDate: '2026-10-20',
      role: 'lead',
      angleLabel: '正面',
      durationMs: 60_000,
      beatGrid: { bpm: 180, firstBeatMs: 300, countInBeats: 8 },
      revision: 1,
    },
    {
      id: followVideoId,
      title: '週二班背面示範',
      teacher: '老師乙',
      danceStyle: 'Salsa',
      recordedDate: '2026-10-20',
      role: 'follow',
      angleLabel: '背面',
      durationMs: 40_000,
      beatGrid: { bpm: 176, firstBeatMs: 450, countInBeats: 4 },
      revision: 1,
    },
    {
      id: legacyVideoId,
      title: '舊版無標籤示範',
      teacher: '老師丙',
      danceStyle: 'Salsa',
      durationMs: 30_000,
      revision: 1,
    },
  )
  data.assets.push(
    { id: leadAssetId, videoId: leadVideoId, kind: 'reference', byteLength: 1024, mimeType: 'video/mp4', durationMs: 60_000, mediaIncluded: false },
    { id: followAssetId, videoId: followVideoId, kind: 'reference', byteLength: 2048, mimeType: 'video/mp4', durationMs: 40_000, mediaIncluded: false },
  )
  data.markers.push(
    { id: crypto.randomUUID(), videoId: leadVideoId, moveId, startMs: 2_000, endMs: 10_000, title: 'Lead 正面八拍', note: '先開胸口', revision: 1 },
    { id: crypto.randomUUID(), videoId: followVideoId, moveId, startMs: 1_500, endMs: 9_500, title: 'Follow 背面八拍', note: '走直線', revision: 1 },
    { id: crypto.randomUUID(), videoId: legacyVideoId, moveId, startMs: 500, endMs: 5_000, title: '舊片參考', note: '保留無標籤相容', revision: 1 },
  )
  return { data, moveId, soloMoveId, leadVideoId, followVideoId, legacyVideoId, leadAssetId, followAssetId }
}

describe('雙人舞角色與視角標籤資料相容與驗證（#351）', () => {
  test('完整備份 schemaVersion 為 3，舊 v1/v2 無可選欄位資料正規化升為 v3 且不補寫多餘鍵', () => {
    expect(newLibrary().schemaVersion).toBe(3)

    const legacyV1 = newLibrary()
    legacyV1.schemaVersion = 1
    Reflect.deleteProperty(legacyV1, 'preparations')
    legacyV1.videos.push({ id: crypto.randomUUID(), title: '舊版單片', durationMs: 15_000, revision: 1 })
    const migrated = migrateLibrary(legacyV1)
    expect(migrated.schemaVersion).toBe(3)
    expect('role' in migrated.videos[0]).toBe(false)
    expect('angleLabel' in migrated.videos[0]).toBe(false)

    const legacyV2 = newLibrary()
    legacyV2.schemaVersion = 2
    Reflect.deleteProperty(legacyV2, 'preparations')
    legacyV2.videos.push({ id: crypto.randomUUID(), title: '既有 v2 單片', durationMs: 20_000, revision: 1 })
    const restored = parseBackup(JSON.stringify(legacyV2))
    expect(restored.schemaVersion).toBe(3)
    expect(restored.videos[0]).toEqual(legacyV2.videos[0])
    expect(mergeBackup(legacyV2, restored).videos).toEqual(legacyV2.videos)
  })

  test('接受合法四種 role 與 angleLabel，拒絕非法 role、原型鍵、超長 angleLabel 與未知版本', () => {
    for (const role of ['lead', 'follow', 'solo', 'unspecified'] as const) {
      const data = newLibrary()
      data.videos.push({ id: crypto.randomUUID(), title: '角色測試', durationMs: 10_000, revision: 1, role, angleLabel: '側面' })
      const restored = parseBackup(JSON.stringify(data))
      expect(restored.schemaVersion).toBe(3)
      expect(restored.videos[0].role).toBe(role)
      expect(restored.videos[0].angleLabel).toBe('側面')
    }

    const badMutations: Array<(data: any) => void> = [
      d => { d.videos[0].role = 'leader' },
      d => { d.videos[0].role = '' },
      d => { d.videos[0].role = 123 },
      d => { d.videos[0].role = null },
      d => { d.videos[0].role = 'toString' },
      d => { d.videos[0].role = 'constructor' },
      d => { d.videos[0].role = '__proto__' },
      d => { d.videos[0].angleLabel = 42 },
      d => { d.videos[0].angleLabel = 'x'.repeat(201) },
      d => { d.schemaVersion = 99 },
    ]
    for (const mutate of badMutations) {
      const { data } = makeMultiAngleLibrary()
      mutate(data)
      const before = JSON.stringify(data)
      expect(() => validateBackup(data)).toThrow()
      expect(JSON.stringify(data)).toBe(before)
    }
  })

  test('分享允許清單不會自動夾帶 role 或 angleLabel', () => {
    const { data, leadVideoId } = makeMultiAngleLibrary()
    const share = createShare(data, {
      videoIds: [leadVideoId],
      markerIds: [],
      takeIds: [],
      exportIds: [],
      fields: ['teacher', 'danceStyle', 'recordedDate', 'note', 'originalName'],
    })
    expect(share.schemaVersion).toBe(2)
    expect('role' in share.videos[0]).toBe(false)
    expect('angleLabel' in share.videos[0]).toBe(false)
  })

  test('role 或 angleLabel 衝突重匯會保留本機原件並建立穩定副本，多次重匯冪等', async () => {
    const { data: local } = makeMultiAngleLibrary()
    const incoming = structuredClone(local)
    incoming.videos[0].role = 'solo'
    incoming.videos[0].angleLabel = '側面'
    incoming.videos[0].revision++

    const first = await planBackupImport(local, incoming)
    expect(first.data.schemaVersion).toBe(3)
    expect(first.conflicts).toHaveLength(1)
    expect(first.data.videos).toHaveLength(4)
    expect(first.data.videos[0].role).toBe('lead')
    expect(first.data.videos[0].angleLabel).toBe('正面')
    const copied = first.data.videos.find(v => v.role === 'solo' && v.angleLabel === '側面')
    expect(copied).toBeDefined()
    expect(copied!.id).not.toBe(local.videos[0].id)

    const repeated = await planBackupImport(first.data, incoming)
    expect(repeated.added).toBe(0)
    expect(repeated.data.videos).toHaveLength(4)
    for (const table of tables) {
      expect(repeated.data[table].map(row => row.id)).toEqual(first.data[table].map(row => row.id))
    }

    const mismatch = structuredClone(local)
    mismatch.videos[0].angleLabel = '不同視角'
    expect(() => mergeBackup(local, mismatch)).toThrow('不同內容')
  })
})

describe('角色／視角篩選與純邏輯多角度分組（#351）', () => {
  test('searchLibrary 支援 role（含 unspecified 涵蓋舊資料）、angleLabel 與關鍵字搜尋，並排除孤立動作', () => {
    const { data, leadVideoId, followVideoId, legacyVideoId, soloMoveId } = makeMultiAngleLibrary()

    const leads = searchLibrary(data, { role: 'lead' })
    expect(leads.videos.map(v => v.id)).toEqual([leadVideoId])
    expect(leads.moves).toHaveLength(1)
    expect(leads.moves[0].markers.map(m => m.videoId)).toEqual([leadVideoId])
    expect(leads.moves.some(entry => entry.move.id === soloMoveId)).toBe(false)

    const unspecified = searchLibrary(data, { role: 'unspecified' })
    expect(unspecified.videos.map(v => v.id)).toEqual([legacyVideoId])

    const backAngle = searchLibrary(data, { angleLabel: '背' })
    expect(backAngle.videos.map(v => v.id)).toEqual([followVideoId])
    expect(backAngle.moves.map(entry => entry.move.id)).toHaveLength(1)

    const keywordRole = searchLibrary(data, { keyword: 'ＦＯＬＬＯＷ 背面' })
    expect(keywordRole.videos.map(v => v.id)).toEqual([followVideoId])

    const combinedMiss = searchLibrary(data, { role: 'lead', angleLabel: '背面' })
    expect(combinedMiss.videos).toHaveLength(0)
    expect(combinedMiss.moves).toHaveLength(0)

    const blankAngle = searchLibrary(data, { angleLabel: '   ' })
    expect(blankAngle.videos).toHaveLength(3)
    expect(blankAngle.moves).toHaveLength(2)

    const unvalidatedRoleData = structuredClone(data)
    Object.assign(unvalidatedRoleData.videos[0], { role: 'toString' })
    expect(() => searchLibrary(unvalidatedRoleData, { keyword: 'Cross' })).not.toThrow()
  })

  test('multi-angle.js 標籤格式化與分組只對同動作 >=2 支影片回傳多角度群組', () => {
    const { data, moveId, soloMoveId, leadVideoId, followVideoId, legacyVideoId } = makeMultiAngleLibrary()

    expect(formatVideoRoleShort('lead')).toBe('Lead')
    expect(formatVideoRoleShort('follow')).toBe('Follow')
    expect(formatVideoRoleShort('solo')).toBe('Solo')
    expect(formatVideoRoleShort(undefined)).toBe('未指定')
    expect(formatVideoAngleBadge({ role: 'lead', angleLabel: '正面' })).toBe('Lead · 正面')
    expect(formatVideoAngleBadge({ role: undefined, angleLabel: '側面' })).toBe('側面')
    expect(formatAngleDisplayLabel(data.videos[0])).toBe('Lead · 正面（週二班正面示範）')

    const moveAngles = listAnglesForMove(data, moveId, leadVideoId)
    expect(moveAngles.angles.map(a => a.video.id)).toEqual([leadVideoId, followVideoId, legacyVideoId])
    expect(moveAngles.angles[0].isCurrent).toBe(true)
    expect(listAnglesForMove(data, soloMoveId).angles).toHaveLength(0)

    const siblings = listSiblingAnglesForVideo(data, leadVideoId)
    expect(siblings.sharedMoves.map(m => m.id)).toEqual([moveId])
    expect(siblings.allAngles).toHaveLength(3)
    const followOnly = listSiblingAnglesForVideo(data, leadVideoId, { role: 'follow' })
    expect(followOnly.allAngles).toHaveLength(3)
    expect(followOnly.angles.map(a => a.video.id)).toEqual([followVideoId])

    const singleVideo = newLibrary()
    const singleId = crypto.randomUUID()
    const oneMoveId = crypto.randomUUID()
    singleVideo.moves.push({ id: oneMoveId, name: '單支動作', danceStyle: '', status: 'wanted', revision: 1 })
    singleVideo.videos.push({ id: singleId, title: '單支示範', durationMs: 12_000, revision: 1, role: 'solo' })
    singleVideo.markers.push({ id: crypto.randomUUID(), videoId: singleId, moveId: oneMoveId, startMs: 0, title: '起點', note: '', revision: 1 })
    expect(listSiblingAnglesForVideo(singleVideo, singleId).sharedMoves).toHaveLength(0)
  })

  test('evaluateAngleSwitchGuard 依序保護草稿、偵測缺片並要求覆蓋比較前確認', () => {
    const base = {
      targetVideoExists: true,
      isSameVideo: false,
      beatDirty: false,
      markerFormOpen: false,
      metadataDirty: false,
      moveDirty: false,
      targetHasAsset: true,
      targetMediaAvailable: true,
      hasActiveComparison: false,
      targetLabel: 'Follow · 背面（週二班背面示範）',
    }
    expect(evaluateAngleSwitchGuard({ ...base, targetVideoExists: false }).action).toBe('error')
    expect(evaluateAngleSwitchGuard({ ...base, isSameVideo: true }).action).toBe('noop')
    expect(evaluateAngleSwitchGuard({ ...base, beatDirty: true, markerFormOpen: true }).reason).toBe('beat-dirty')
    expect(evaluateAngleSwitchGuard({ ...base, markerFormOpen: true, metadataDirty: true }).reason).toBe('marker-dirty')
    expect(evaluateAngleSwitchGuard({ ...base, metadataDirty: true, moveDirty: true }).reason).toBe('metadata-dirty')
    expect(evaluateAngleSwitchGuard({ ...base, moveDirty: true }).reason).toBe('move-dirty')
    const prepBlocked = evaluateAngleSwitchGuard({ ...base, preparationDirty: true })
    expect(prepBlocked.action).toBe('blocked')
    expect(prepBlocked.reason).toBe('preparation-dirty')
    expect(prepBlocked.message).toContain('準備目標或練後回饋尚未保存')

    const missingMedia = evaluateAngleSwitchGuard({ ...base, targetMediaAvailable: false })
    expect(missingMedia.action).toBe('missing-media')
    expect(missingMedia.openRelink).toBe(true)
    expect(missingMedia.message).toContain('缺片，需要另選原檔')

    const missingAsset = evaluateAngleSwitchGuard({ ...base, targetHasAsset: false, targetMediaAvailable: false })
    expect(missingAsset.action).toBe('missing-media')
    expect(missingAsset.openRelink).toBe(false)
    expect(missingAsset.message).toContain('缺片，需要另選原檔')

    expect(evaluateAngleSwitchGuard({ ...base, hasActiveComparison: true }).action).toBe('confirm-switch')
    expect(evaluateAngleSwitchGuard(base).action).toBe('switch')
  })

  test('clampComparisonRangeForAngle 保留意圖並安全夾限於新片長與 MAX_COMPARISON_MS', () => {
    expect(clampComparisonRangeForAngle({ startMs: 2_000, endMs: 12_000, rate: 1 }, 40_000)).toEqual({
      startMs: 2_000,
      endMs: 12_000,
      clamped: false,
    })
    expect(clampComparisonRangeForAngle({ startMs: 5_000, endMs: 50_000, rate: 1 }, 20_000)).toEqual({
      startMs: 5_000,
      endMs: 20_000,
      clamped: true,
    })
    expect(clampComparisonRangeForAngle({ startMs: 45_000, endMs: 50_000, rate: 1 }, 20_000)).toEqual({
      startMs: 0,
      endMs: 20_000,
      clamped: true,
    })
    expect(clampComparisonRangeForAngle({ startMs: 0, endMs: 400_000, rate: 0.5 }, 400_000)).toEqual({
      startMs: 0,
      endMs: Math.floor(MAX_COMPARISON_MS * 0.5),
      clamped: true,
    })
  })
})

describe('web-assets 登記、UI 可見性契約與 switchReferenceAngle VM 行為（#351）', () => {
  test('multi-angle.js 已登記於 webFiles，且 #angle-switcher 未誤置於 [data-deferred] 或 #compare 內', () => {
    expect(webFiles).toContain('multi-angle.js')
    const html = readFileSync(resolve(root, 'web/index.html'), 'utf8')
    const css = readFileSync(resolve(root, 'web/style.css'), 'utf8')
    expect(findUiVisibilityContractViolations(html, css)).toEqual([])

    const elements = parseHtmlElements(html)
    const switcher = elements.find(el => el.id === 'angle-switcher')
    expect(switcher).toBeDefined()
    expect(switcher!.attrs.has('data-deferred')).toBe(false)
    expect(switcher!.ancestors.some(a => a.hasDataDeferred)).toBe(false)
    expect(switcher!.ancestors.some(a => a.id === 'compare')).toBe(false)

    for (const id of ['video-role', 'video-angle']) {
      const el = elements.find(item => item.id === id)
      expect(el?.ancestors.some(a => a.id === 'practice')).toBe(true)
    }
    for (const id of ['library-role', 'library-angle']) {
      const el = elements.find(item => item.id === id)
      expect(el?.ancestors.some(a => a.id === 'library-panel')).toBe(true)
    }
  })

  test('main.js switchReferenceAngle 保護草稿、缺片導向重連、失敗不污染狀態且成功切換保留原角度拍點', async () => {
    const main = readFileSync(resolve(root, 'web/main.js'), 'utf8')
    const fnStart = main.indexOf('async function switchReferenceAngle(')
    const fnEnd = main.indexOf('function renderSearch()', fnStart)
    expect(fnStart).toBeGreaterThan(-1)
    expect(fnEnd).toBeGreaterThan(fnStart)
    const switchSrc = main.slice(fnStart, fnEnd)

    const { data, leadVideoId, followVideoId, followAssetId } = makeMultiAngleLibrary()
    const leadBeatBefore = structuredClone(data.videos[0].beatGrid)
    const elements = new Map<string, any>([
      ['marker-form', { hidden: true }],
      ['confirm-take', { hidden: true }],
      ['confirm-link', { hidden: true }],
      ['start', { value: '2' }],
      ['end', { value: '50' }],
      ['rate', { value: '0.75' }],
      ['offset', { value: '1.25' }],
      ['reference-mirror', { checked: true }],
      ['self-mirror', { checked: false }],
      ['video-title', { value: data.videos[0].title, focus() {} }],
      ['video-teacher', { value: data.videos[0].teacher || '', focus() {} }],
      ['video-style', { value: data.videos[0].danceStyle || '', focus() {} }],
      ['video-date', { value: data.videos[0].recordedDate || '', focus() {} }],
      ['video-role', { value: data.videos[0].role || '', focus() {} }],
      ['video-angle', { value: data.videos[0].angleLabel || '', focus() {} }],
      ['intersection', { textContent: '舊共同長度 20 秒' }],
      ['export', { disabled: false }],
      ['output-status', { textContent: '' }],
      ['beat-bpm', { focus() {} }],
      ['marker-title', { focus() {} }],
      ['move-name', { focus() {} }],
      ['preparation-name', { focus() {} }],
      ['preparation-danced', { focus() {} }],
      ['open-preparation', { focus() {} }],
      ['preparation-panel', { hidden: false }],
      ['preparation-plan', { open: false }],
    ])
    const statusLog: string[] = []
    const focusedIds: string[] = []
    const relinkCalls: Array<{ assetId: string; owner: string }> = []
    let mediaMap = new Map<string, Blob>()
    let mediaReadCount = 0
    let confirmResult = false
    let loadImpl: (blob: Blob) => Promise<number> = async () => 40_000
    let renderCount = 0
    let clearClipTrimCount = 0
    const context: any = {
      state: { revision: 1, data },
      currentVideoId: leadVideoId,
      pendingLinkId: null,
      referenceDurationMs: 60_000,
      selfDurationMs: 25_000,
      currentReferenceFile: new Blob(['lead']),
      takeBlob: new Blob(['self']),
      activeTakeId: 'take-1',
      pendingTakeId: null,
      outputBlob: new Blob(['old-vs']),
      demoActive: false,
      beatDirty: true,
      moveDirty: false,
      preparation: { dirty: () => false, formDirty: () => false },
      recallState: null,
      urls: new Map([['self', 'blob:self']]),
      reference: { pause() {} },
      self: { pause() {}, removeAttribute() {}, load() {} },
      URL: { revokeObjectURL() {} },
      $: (id: string) => elements.get(id),
      isVideoMetadataDirty: () => false,
      getAvailableMedia: async (id: string) => { mediaReadCount++; return mediaMap.get(id) || null },
      formatAngleDisplayLabel,
      evaluateAngleSwitchGuard,
      clampComparisonRangeForAngle,
      videoLabels,
      status: (msg: string) => { statusLog.push(msg) },
      focusControl: (el: any) => { for (const [id, item] of elements) if (item === el) focusedIds.push(id) },
      openMediaRelink: async (assetId: string, owner: string) => { relinkCalls.push({ assetId, owner }) },
      confirm: () => confirmResult,
      loadCandidate: async (blob: Blob) => loadImpl(blob),
      releaseCamera() {},
      stopPractice() {},
      clearMarkerEditor() {},
      clearClipTrimResult: () => { clearClipTrimCount++ },
      clearAutoSyncUndo() {},
      resetComparisonScrub() {},
      download() {},
      updateAudioStatus() {},
      resetRecallLoop: (s: any) => s,
      renderRecallMask() {},
      renderLibrary: () => { renderCount++ },
      videoRoles,
    }
    const switchAngle = runInNewContext(`${switchSrc}\n;switchReferenceAngle`, context)

    // 1. 拍點、標記、影片欄位與動作草稿未儲存時皆須阻擋切換且不讀 IndexedDB。
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(context.currentVideoId).toBe(leadVideoId)
    expect(statusLog.at(-1)).toContain('拍點尚未保存')
    expect(relinkCalls).toHaveLength(0)

    context.beatDirty = false
    elements.get('marker-form').hidden = false
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(statusLog.at(-1)).toContain('標記尚未保存')
    elements.get('marker-form').hidden = true

    context.isVideoMetadataDirty = () => true
    const originalTitle = data.videos[0].title
    // 模擬匯入備份的 title 帶前後空白，確保切換角度時焦點仍落在真正修改的 video-angle。
    data.videos[0].title = `  ${originalTitle}  `
    elements.get('video-title').value = originalTitle
    elements.get('video-angle').value = '正面改'
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(statusLog.at(-1)).toContain('角色或視角標籤尚未保存')
    expect(focusedIds.at(-1)).toBe('video-angle')
    data.videos[0].title = originalTitle
    elements.get('video-angle').value = data.videos[0].angleLabel
    context.isVideoMetadataDirty = () => false

    context.moveDirty = true
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(statusLog.at(-1)).toContain('動作欄位尚未保存')
    context.moveDirty = false

    // 準備模式的目標或回饋草稿未儲存時皆須阻擋切換，並依面板／折疊狀態導向可見焦點。
    elements.get('preparation-panel').hidden = false
    elements.get('preparation-plan').open = false
    context.preparation = { dirty: () => true, formDirty: () => true }
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(statusLog.at(-1)).toContain('準備目標或練後回饋尚未保存')
    expect(elements.get('preparation-plan').open).toBe(true)
    expect(focusedIds.at(-1)).toBe('preparation-name')
    context.preparation = { dirty: () => true, formDirty: () => false }
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(focusedIds.at(-1)).toBe('preparation-danced')
    elements.get('preparation-panel').hidden = true
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(focusedIds.at(-1)).toBe('open-preparation')
    elements.get('preparation-panel').hidden = false
    context.preparation = { dirty: () => false, formDirty: () => false }
    expect(mediaReadCount).toBe(0)
    expect(clearClipTrimCount).toBe(0)

    // 2. 缺片時必須保留原角度與比較狀態，顯示既有缺片提示並導向重連對話框。
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(context.currentVideoId).toBe(leadVideoId)
    expect(context.activeTakeId).toBe('take-1')
    expect(context.selfDurationMs).toBe(25_000)
    expect(clearClipTrimCount).toBe(0)
    expect(statusLog.at(-1)).toContain('缺片，需要另選原檔')
    expect(relinkCalls).toEqual([{ assetId: followAssetId, owner: data.videos[1].title }])

    // 2b. demoActive 或缺少 reference Asset 時不呼叫 openMediaRelink，仍保留原角度。
    context.demoActive = true
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(relinkCalls).toHaveLength(1)
    expect(statusLog.at(-1)).toContain('缺片，需要另選原檔')
    context.demoActive = false

    // 3. 進行中比較且使用者取消確認時，原狀態完全保留。
    mediaMap = new Map([[followAssetId, new Blob(['follow'])]])
    confirmResult = false
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(context.currentVideoId).toBe(leadVideoId)
    expect(context.activeTakeId).toBe('take-1')

    // 3b. pendingTakeId（待重連舊 take）單獨存在時也必須要求確認，取消時保留、確認後清除。
    context.selfDurationMs = 0
    context.takeBlob = null
    context.activeTakeId = null
    context.pendingTakeId = 'pending-take-1'
    elements.get('confirm-take').hidden = false
    confirmResult = false
    expect(await switchAngle(followVideoId)).toBe(false)
    expect(context.pendingTakeId).toBe('pending-take-1')
    expect(elements.get('confirm-take').hidden).toBe(false)

    // 3c. signal 已中止時不應觸發確認或切換。
    const aborted = new AbortController()
    aborted.abort(new Error('cancelled'))
    await expect(switchAngle(followVideoId, aborted.signal)).rejects.toThrow('cancelled')
    expect(context.currentVideoId).toBe(leadVideoId)

    // 4. 目標影片解碼失敗時，原角度與比較狀態不可被污染。
    context.selfDurationMs = 25_000
    context.takeBlob = new Blob(['self'])
    context.activeTakeId = 'take-1'
    context.pendingTakeId = 'pending-take-1'
    confirmResult = true
    loadImpl = async () => { throw new Error('corrupt clip') }
    await expect(switchAngle(followVideoId)).rejects.toThrow('corrupt clip')
    expect(context.currentVideoId).toBe(leadVideoId)
    expect(context.activeTakeId).toBe('take-1')
    expect(context.pendingTakeId).toBe('pending-take-1')
    expect(context.selfDurationMs).toBe(25_000)
    expect(clearClipTrimCount).toBe(0)

    // 5. 成功切換：保留 offset／rate／mirrors、夾限區間至新片長 40s、解除舊 take 綁定與舊輸出摘要並保留原角度拍點。
    loadImpl = async () => 40_000
    expect(await switchAngle(followVideoId)).toBe(true)
    expect(context.currentVideoId).toBe(followVideoId)
    expect(context.activeTakeId).toBeNull()
    expect(context.pendingTakeId).toBeNull()
    expect(elements.get('confirm-take').hidden).toBe(true)
    expect(context.selfDurationMs).toBe(0)
    expect(context.takeBlob).toBeNull()
    expect(elements.get('start').value).toBe('2')
    expect(elements.get('end').value).toBe('40')
    expect(elements.get('rate').value).toBe('0.75')
    expect(elements.get('offset').value).toBe('1.25')
    expect(elements.get('reference-mirror').checked).toBe(true)
    expect(elements.get('self-mirror').checked).toBe(false)
    expect(elements.get('intersection').textContent).toContain('重新選擇右側練習影片')
    expect(elements.get('export').disabled).toBe(true)
    expect(elements.get('output-status').textContent).toContain('上一組比較的 VS')
    expect(data.videos[0].beatGrid).toEqual(leadBeatBefore)
    expect(renderCount).toBe(1)
    expect(clearClipTrimCount).toBe(1)
  })

  test('hasUnsavedWork 與 isVideoMetadataDirty 正規化空白並偵測角色／視角未保存修改', () => {
    const main = readFileSync(resolve(root, 'web/main.js'), 'utf8')
    const dirtySrc = main.match(/function isVideoMetadataDirty\(\) \{[^]*?\n\}/)?.[0]
    const unsavedSrc = main.match(/function hasUnsavedWork\(\) \{[^]*?\n\}/)?.[0]
    expect(dirtySrc).toBeDefined()
    expect(unsavedSrc).toBeDefined()

    const { data, leadVideoId } = makeMultiAngleLibrary()
    const fields = new Map<string, any>([
      ['video-title', { value: `${data.videos[0].title} ` }],
      ['video-teacher', { value: data.videos[0].teacher }],
      ['video-style', { value: data.videos[0].danceStyle }],
      ['video-date', { value: data.videos[0].recordedDate }],
      ['video-role', { value: 'lead' }],
      ['video-angle', { value: '正面  ' }],
      ['marker-form', { hidden: true }],
      ['import-dialog', { open: false }],
      ['media-dialog', { open: false }],
      ['delete-dialog', { open: false }],
      ['share-dialog', { open: false }],
      ['qr-card-dialog', { open: false }],
    ])
    const ctx = {
      state: { data },
      currentVideoId: leadVideoId,
      storageUnconfirmed: () => false,
      active: null,
      cloud: { busy: () => false },
      preparation: { dirty: () => false },
      beatDirty: false,
      moveDirty: false,
      $: (id: string) => fields.get(id),
    }
    const isDirty: () => boolean = runInNewContext(`${dirtySrc}\n;isVideoMetadataDirty`, ctx)
    const hasUnsaved: () => boolean = runInNewContext(`${unsavedSrc}\n;hasUnsavedWork`, ctx)
    expect(isDirty()).toBe(false)
    expect(hasUnsaved()).toBe(false)

    // 匯入備份的既有欄位若含前後空白，不應誤判為未保存草稿。
    data.videos[0].title = `  ${data.videos[0].title}  `
    data.videos[0].angleLabel = '  正面  '
    fields.get('video-title').value = data.videos[0].title.trim()
    fields.get('video-angle').value = '正面'
    expect(isDirty()).toBe(false)
    expect(hasUnsaved()).toBe(false)

    fields.get('video-angle').value = '側面'
    expect(isDirty()).toBe(true)
    expect(hasUnsaved()).toBe(true)
    fields.get('video-angle').value = '正面'
    fields.get('video-role').value = 'follow'
    expect(isDirty()).toBe(true)
    expect(hasUnsaved()).toBe(true)
  })

  test('createMoveAngleIndex 與 syncMoveAngleAvailability 避免重複全表掃描並同步缺片狀態', () => {
    const { data, moveId, soloMoveId, leadVideoId } = makeMultiAngleLibrary()
    const index = createMoveAngleIndex(data)
    expect(listAnglesForMove(data, moveId, leadVideoId, {}, index)).toEqual(listAnglesForMove(data, moveId, leadVideoId))
    expect(listAnglesForMove(data, soloMoveId, null, {}, index).angles).toHaveLength(0)

    const main = readFileSync(resolve(root, 'web/main.js'), 'utf8')
    const missingSrc = main.match(/function isReferenceAssetKnownMissing\([^]*?\n\}/)?.[0]
    const syncSrc = main.match(/function syncMoveAngleAvailability\(\) \{[^]*?\n\}/)?.[0]
    expect(missingSrc).toBeDefined()
    expect(syncSrc).toBeDefined()
    expect(main).toContain('renderAngleSwitcher();\n  // 媒體清查完成後同步更新搜尋結果裡的角度按鈕')
    expect(main).toContain('syncMoveAngleAvailability();')
    const searchSrc = main.match(/function renderSearch\(\) \{[^]*?\n\}/)?.[0]
    expect(searchSrc).toBeDefined()
    expect(searchSrc!.indexOf('createMoveAngleIndex(state.data)')).toBeGreaterThan(-1)
    expect(searchSrc!.indexOf('createMoveAngleIndex(state.data)')).toBeLessThan(searchSrc!.indexOf('for (const { move, markers } of result.moves)'))

    class FakeButton {
      dataset: Record<string, string | undefined>
      textContent: string
      disabled: boolean
      constructor(baseLabel: string, assetId?: string, disabled = false) {
        this.dataset = { angleBaseLabel: baseLabel, ...(assetId ? { angleAssetId: assetId } : {}) }
        this.textContent = baseLabel
        this.disabled = disabled
      }
    }
    const storedBtn = new FakeButton('切換角度：Lead · 正面（示範一）', 'asset-stored')
    const sessionBtn = new FakeButton('切換角度：Lead · 側面（示範三）', 'asset-session')
    const missingBtn = new FakeButton('切換角度：Follow · 背面（示範二）', 'asset-missing')
    const noAssetBtn = new FakeButton('目前角度：舊版', undefined, true)
    const buttons = [storedBtn, sessionBtn, missingBtn, noAssetBtn]

    const ctx = {
      HTMLButtonElement: FakeButton,
      inventoryReady: true,
      availableMediaIds: new Set(['asset-stored']),
      sessionFile: (id: string) => (id === 'asset-session' ? { id } : null),
      $: () => ({ querySelectorAll: () => buttons }),
    }
    const syncFn: () => void = runInNewContext(`${missingSrc}\n${syncSrc}\n;syncMoveAngleAvailability`, ctx)
    syncFn()
    expect(storedBtn.textContent).toBe('切換角度：Lead · 正面（示範一）')
    expect(storedBtn.dataset.missing).toBeUndefined()
    expect(sessionBtn.textContent).toBe('切換角度：Lead · 側面（示範三）')
    expect(sessionBtn.dataset.missing).toBeUndefined()
    expect(missingBtn.textContent).toBe('切換角度：Follow · 背面（示範二）（缺片）')
    expect(missingBtn.dataset.missing).toBe('true')
    expect(noAssetBtn.textContent).toBe('目前角度：舊版（缺片）')
    expect(noAssetBtn.dataset.missing).toBe('true')
    expect(noAssetBtn.disabled).toBe(true)

    // 重連或保存副本後再清查一次，缺片標記應即時清除。
    ctx.availableMediaIds.add('asset-missing')
    syncFn()
    expect(missingBtn.textContent).toBe('切換角度：Follow · 背面（示範二）')
    expect(missingBtn.dataset.missing).toBeUndefined()
  })

  test('operation 開始、結束與 storageUnconfirmed 變更時同步 #angle-switcher 鎖定狀態', async () => {
    const main = readFileSync(resolve(root, 'web/main.js'), 'utf8')
    const extracted = ['isReferenceAssetKnownMissing', 'syncAngleSwitcherLock', 'renderAngleSwitcher', 'updateControls', 'operation'].map(name => {
      const match = main.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n}`))
      expect(match?.[0]).toBeDefined()
      return match![0]
    })

    const { data, leadVideoId, leadAssetId, followAssetId } = makeMultiAngleLibrary()
    const makeEl = (id: string): any => {
      const attrs = new Map<string, string>()
      const children: any[] = []
      const el: any = {
        id,
        value: '',
        textContent: '',
        hidden: false,
        open: false,
        disabled: false,
        className: '',
        dataset: {},
        isConnected: true,
        setAttribute(name: string, value: string) { attrs.set(name, value) },
        getAttribute(name: string) { return attrs.get(name) ?? null },
        contains(target: any) { return children.includes(target) },
        replaceChildren() { for (const c of children) c.isConnected = false; children.length = 0 },
        append(...items: any[]) { for (const item of items) { item.isConnected = true; children.push(item) } },
        querySelectorAll(selector: string) { return selector === 'button' ? children : [] },
      }
      return el
    }
    const nodes = new Map<string, any>()
    const node = (id: string) => {
      if (!nodes.has(id)) nodes.set(id, makeEl(id))
      return nodes.get(id)
    }

    let unconfirmed = false
    const ctx: any = {
      state: { data },
      currentVideoId: leadVideoId,
      inventoryReady: true,
      availableMediaIds: new Set([leadAssetId, followAssetId]),
      sessionFile: () => null,
      listSiblingAnglesForVideo,
      storageUnconfirmed: () => unconfirmed,
      storageUnconfirmedMessage: '保存狀態未確認',
      active: null,
      document: { activeElement: null, body: {}, documentElement: {} },
      HTMLElement: class {},
      AbortController,
      Error,
      ready: Promise.resolve(),
      comparisonSave: Promise.resolve(),
      operationTrigger: null,
      operationFocus: null,
      comparisonPlayback: null,
      operationMachine: createOperationMachine(),
      transitionOperation,
      classifyOperationFailure,
      shouldRestoreOperationFocus,
      diagnostics: {},
      audio: null,
      audioMonitor: { apply() {} },
      reference: { pause() {}, controls: true, getAttribute: () => '' },
      self: { pause() {}, controls: true, getAttribute: () => '' },
      referenceDurationMs: 0,
      selfDurationMs: 0,
      pendingLinkId: null,
      pendingTakeId: null,
      activeTakeId: null,
      currentReferenceFile: null,
      takeBlob: null,
      lastAutoSyncUndo: null,
      demoActive: false,
      comparisonOnly: false,
      existingMode: false,
      camera: null,
      relinkDraft: null,
      shareDraft: null,
      shareSending: false,
      $: node,
      button: (label: string, _onClick: unknown, focusKey: string) => {
        const btn = makeEl(focusKey)
        btn.textContent = label
        btn.dataset.focusKey = focusKey
        return btn
      },
      switchReferenceAngle: async () => false,
      gestureRemote: { disable() {} },
      preparation: { updateControls() {} },
      stopPractice() {},
      releaseCamera() {},
      status() {},
      showStorageRecovery() {},
      applyPracticeSettings() {},
      drawPractice() {},
      updateOverlayControls() {},
      updateSourceTimelines() {},
      updateStopControl() {},
      report() {},
      focusControl() {},
    }

    const ui = runInNewContext(`${extracted.join('\n')}\n;({ renderAngleSwitcher, updateControls, operation })`, ctx)
    ui.renderAngleSwitcher()
    const listButtonsBefore = [...node('angle-switcher-list').querySelectorAll('button')]
    expect(listButtonsBefore.length).toBeGreaterThanOrEqual(2)
    const currentBtns = listButtonsBefore.filter((b: any) => b.getAttribute('aria-pressed') === 'true')
    const otherBtns = listButtonsBefore.filter((b: any) => b.getAttribute('aria-pressed') === 'false')
    expect(currentBtns).toHaveLength(1)
    expect(otherBtns.length).toBeGreaterThanOrEqual(1)
    expect(node('angle-switcher-role').disabled).toBe(false)
    expect(currentBtns[0].disabled).toBe(true)
    for (const btn of otherBtns) expect(btn.disabled).toBe(false)

    // 1. operation() 開始時即使尚未重繪，也應立即鎖住篩選器與所有角度按鈕。
    let markStarted!: () => void
    let releaseTask!: () => void
    const started = new Promise<void>(resolve => { markStarted = resolve })
    const pending = ui.operation(async () => {
      markStarted()
      await new Promise<void>(resolve => { releaseTask = resolve })
    })
    expect(ctx.active).not.toBeNull()
    expect(node('angle-switcher').getAttribute('aria-busy')).toBe('true')
    expect(node('angle-switcher-role').disabled).toBe(true)
    for (const btn of listButtonsBefore) expect(btn.disabled).toBe(true)
    await started

    // 2. active 期間重繪（模擬清查或重連呼叫 renderAngleSwitcher），結束後必須原地解鎖非目前角度按鈕。
    ui.renderAngleSwitcher()
    const duringButtons = [...node('angle-switcher-list').querySelectorAll('button')]
    const duringCurrent = duringButtons.filter((b: any) => b.getAttribute('aria-pressed') === 'true')
    const duringOther = duringButtons.filter((b: any) => b.getAttribute('aria-pressed') === 'false')
    expect(duringCurrent).toHaveLength(1)
    expect(duringOther.length).toBeGreaterThanOrEqual(1)
    expect(node('angle-switcher-role').disabled).toBe(true)
    for (const btn of duringButtons) expect(btn.disabled).toBe(true)

    releaseTask()
    await pending
    expect(ctx.active).toBeNull()
    expect(node('angle-switcher').getAttribute('aria-busy')).toBe('false')
    expect(node('angle-switcher-role').disabled).toBe(false)
    const afterButtons = [...node('angle-switcher-list').querySelectorAll('button')]
    expect(afterButtons).toHaveLength(duringButtons.length)
    for (let i = 0; i < duringButtons.length; i++) expect(afterButtons[i]).toBe(duringButtons[i])
    expect(duringCurrent[0].disabled).toBe(true)
    for (const btn of duringOther) expect(btn.disabled).toBe(false)

    // 3. storageUnconfirmed() 變為 true 時，updateControls() 必須鎖住篩選器與所有角度按鈕。
    unconfirmed = true
    ui.updateControls()
    expect(node('angle-switcher-role').disabled).toBe(true)
    for (const btn of duringButtons) expect(btn.disabled).toBe(true)

    unconfirmed = false
    ui.updateControls()
    expect(node('angle-switcher-role').disabled).toBe(false)
    expect(duringCurrent[0].disabled).toBe(true)
    for (const btn of duringOther) expect(btn.disabled).toBe(false)

    // 4. operation() 等待期間轉為 storageUnconfirmed，收尾時仍須保持全部鎖定。
    const pendingUnconfirmed = ui.operation(async () => {
      ui.renderAngleSwitcher()
      unconfirmed = true
    })
    await pendingUnconfirmed
    expect(ctx.active).toBeNull()
    expect(node('angle-switcher').getAttribute('aria-busy')).toBe('false')
    expect(node('angle-switcher-role').disabled).toBe(true)
    for (const btn of node('angle-switcher-list').querySelectorAll('button')) {
      expect(btn.disabled).toBe(true)
    }
  })
})
