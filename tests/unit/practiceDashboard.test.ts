/* 檔案用途：驗證本機練舞熱度日曆、時區邊界、熟練度分佈、舞會倒數與 v1/v2 備份相容性。所在層：純資料單元測試。主要關聯：web/practice-dashboard.js、web/library.js、TECHNICAL.md。 */
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, test } from 'bun:test'
import {
  newLibrary,
  validateBackup,
  parseBackup,
  migrateLibrary,
  planBackupImport,
  planDeletion,
  createShare,
} from '../../web/library.js'
import {
  PARTY_GOAL_KEY,
  SHARE_PLACEHOLDER_DATE,
  addCalendarDays,
  buildMoveMastery,
  buildPracticeDashboard,
  buildPracticeHeatmap,
  calendarDayDiff,
  computePartyCountdown,
  heatmapLevel,
  isValidDateKey,
  localDateKey,
  parsePartyGoal,
  validatePartyGoal,
} from '../../web/practice-dashboard.js'

function createBaseSample() {
  const data = newLibrary()
  const videoId = crypto.randomUUID()
  const selfAssetId = crypto.randomUUID()
  const moveWantedId = crypto.randomUUID()
  const moveSlowId = crypto.randomUUID()
  const moveFullId = crypto.randomUUID()
  const moveManualLearnedId = crypto.randomUUID()
  const moveManualPracticingId = crypto.randomUUID()

  data.videos.push({
    id: videoId,
    title: '合成 Salsa 課程',
    danceStyle: 'Salsa',
    teacher: '老師甲',
    recordedDate: '2026-12-01',
    durationMs: 60_000,
    revision: 1,
  })
  data.assets.push({
    id: selfAssetId,
    kind: 'take',
    byteLength: 100,
    mimeType: 'video/mp4',
  })
  data.moves.push(
    { id: moveWantedId, name: 'Suzy Q', danceStyle: 'Salsa', status: 'wanted', revision: 1 },
    { id: moveSlowId, name: 'Cross Body Lead', danceStyle: 'Salsa', status: 'wanted', revision: 1 },
    { id: moveFullId, name: 'Right Turn', danceStyle: 'Salsa', status: 'practicing', revision: 1 },
    { id: moveManualLearnedId, name: 'Basic Step', danceStyle: 'Salsa', status: 'learned', revision: 1 },
    { id: moveManualPracticingId, name: 'Shine 3', danceStyle: 'Salsa', status: 'practicing', revision: 1 },
  )
  data.markers.push(
    { id: crypto.randomUUID(), videoId, moveId: moveWantedId, startMs: 1000, endMs: 5000, title: '片段 A', note: '', revision: 1 },
    { id: crypto.randomUUID(), videoId, moveId: moveSlowId, startMs: 10_000, endMs: 15_000, title: '片段 B', note: '', revision: 1 },
    { id: crypto.randomUUID(), videoId, moveId: moveFullId, startMs: 20_000, endMs: 25_000, title: '片段 C', note: '', revision: 1 },
    { id: crypto.randomUUID(), videoId, moveId: moveManualLearnedId, startMs: 30_000, endMs: 35_000, title: '片段 D', note: '', revision: 1 },
    { id: crypto.randomUUID(), videoId, moveId: moveManualPracticingId, startMs: 40_000, endMs: 45_000, title: '片段 E', note: '', revision: 1 },
  )

  return {
    data,
    videoId,
    selfAssetId,
    moveWantedId,
    moveSlowId,
    moveFullId,
    moveManualLearnedId,
    moveManualPracticingId,
  }
}

test('時區邊界與公曆驗證：跨午夜、DST 23/25 小時與閏年不偏移', () => {
  // 台北 UTC+8 凌晨 00:30 在 UTC 仍是前一天 16:30；不可誤算到 2026-12-28。
  expect(localDateKey('2026-12-28T16:30:00.000Z', 'Asia/Taipei')).toBe('2026-12-29')
  // 洛杉磯 UTC-8 深夜 23:30 在 UTC 已是隔天 07:30；不可誤算到 2026-12-29。
  expect(localDateKey('2026-12-29T07:30:00.000Z', 'America/Los_Angeles')).toBe('2026-12-28')
  expect(localDateKey('not-a-date', 'Asia/Taipei')).toBeNull()

  // 美國紐約春季夏令時間（23 小時日）與秋季（25 小時日）仍須精確加減與相減。
  expect(calendarDayDiff('2026-03-08', '2026-03-09')).toBe(1)
  expect(calendarDayDiff('2026-11-01', '2026-11-02')).toBe(1)
  expect(addCalendarDays('2028-02-28', 1)).toBe('2028-02-29')
  expect(addCalendarDays('2028-02-28', 2)).toBe('2028-03-01')
  expect(addCalendarDays('2026-02-28', 1)).toBe('2026-03-01')

  expect(isValidDateKey('2028-02-29')).toBe(true)
  expect(isValidDateKey('2026-02-29')).toBe(false)
  expect(isValidDateKey('2026-02-30')).toBe(false)
  expect(isValidDateKey('2026-13-01')).toBe(false)
  expect(isValidDateKey('2026/12/29')).toBe(false)
})

test('近 30 天熱度日曆聚合：只計入 ready、正確依時區歸日並忽略佔位與超範圍紀錄', () => {
  const { data, videoId, selfAssetId } = createBaseSample()
  const addTake = (createdAt: string, state: 'ready' | 'interrupted' | 'failed' | 'recording', rate: number) => {
    data.takes.push({
      id: crypto.randomUUID(),
      referenceVideoId: videoId,
      cameraAssetId: selfAssetId,
      referenceStartMs: 0,
      referenceEndMs: 10_000,
      rate,
      state,
      createdAt,
    })
  }

  // 台北 2026-12-29 凌晨 00:15 與晚上 23:45，都必須歸入 2026-12-29。
  addTake('2026-12-28T16:15:00.000Z', 'ready', 0.75)
  addTake('2026-12-29T15:45:00.000Z', 'ready', 1)
  // 台北 2026-12-28：4 次 ready，熱度層級應達 3。
  for (let i = 0; i < 4; i++) addTake(`2026-12-28T0${i + 1}:00:00.000Z`, 'ready', 0.5)
  // 台北 2026-11-30 是 30 天視窗第一天（含首尾共 30 天）。
  addTake('2026-11-30T04:00:00.000Z', 'ready', 1)
  // 台北 2026-11-29 超過 30 天視窗，應算 outOfWindowCount。
  addTake('2026-11-29T04:00:00.000Z', 'ready', 1)
  // 失敗、中斷、錄製中不可虛增為有跟跳。
  addTake('2026-12-27T04:00:00.000Z', 'failed', 1)
  addTake('2026-12-27T05:00:00.000Z', 'interrupted', 0.75)
  addTake('2026-12-27T06:00:00.000Z', 'recording', 1)
  // 分享檔隱藏日期的佔位值不可算入。
  addTake(SHARE_PLACEHOLDER_DATE, 'ready', 1)
  // 非法日期不可拋錯，須計入 skippedInvalidDateCount。
  addTake('invalid-timestamp', 'ready', 1)

  const heatmap = buildPracticeHeatmap(data, {
    now: '2026-12-29T15:50:00.000Z',
    timeZone: 'Asia/Taipei',
  })

  expect(heatmap.windowDays).toBe(30)
  expect(heatmap.days).toHaveLength(30)
  expect(heatmap.startDate).toBe('2026-11-30')
  expect(heatmap.endDate).toBe('2026-12-29')
  expect(heatmap.activeDays).toBe(3)
  expect(heatmap.totalSessions).toBe(7)
  expect(heatmap.currentStreakDays).toBe(2)
  expect(heatmap.longestStreakDays).toBe(2)
  expect(heatmap.skippedPlaceholderCount).toBe(1)
  expect(heatmap.skippedInvalidDateCount).toBe(1)
  expect(heatmap.outOfWindowCount).toBe(1)

  const today = heatmap.days.at(-1)!
  expect(today.date).toBe('2026-12-29')
  expect(today.count).toBe(2)
  expect(today.slowCount).toBe(1)
  expect(today.fullSpeedCount).toBe(1)
  expect(today.level).toBe(2)

  const yesterday = heatmap.days.at(-2)!
  expect(yesterday.count).toBe(4)
  expect(yesterday.level).toBe(3)

  const failedDay = heatmap.days.find(d => d.date === '2026-12-27')!
  expect(failedDay.practiced).toBe(false)
  expect(failedDay.count).toBe(0)
  expect(failedDay.failedCount).toBe(1)
  expect(failedDay.interruptedCount).toBe(1)
  expect(failedDay.recordingCount).toBe(1)
  expect(heatmapLevel(0)).toBe(0)
  expect(heatmapLevel(1)).toBe(1)
  expect(heatmapLevel(3)).toBe(2)
  expect(heatmapLevel(4)).toBe(3)

  // 同一個時間點換成 UTC 歸日時，2026-12-28T16:15Z 應落在 2026-12-28 而非 12-29。
  const utcHeatmap = buildPracticeHeatmap(data, {
    now: '2026-12-29T15:50:00.000Z',
    timeZone: 'UTC',
  })
  expect(utcHeatmap.days.at(-1)!.count).toBe(1)
})

test('動作庫熟練度分佈：重用重疊邊界、不修改 move.status、忽略失敗／中斷紀錄', () => {
  const sample = createBaseSample()
  const { data, videoId, selfAssetId } = sample
  const addTake = (startMs: number, endMs: number, rate: number, state: 'ready' | 'failed' | 'interrupted', createdAt: string) => {
    data.takes.push({
      id: crypto.randomUUID(),
      referenceVideoId: videoId,
      cameraAssetId: selfAssetId,
      referenceStartMs: startMs,
      referenceEndMs: endMs,
      rate,
      state,
      createdAt,
    })
  }

  // Suzy Q [1000, 5000]：只有接觸邊界的 take [5000, 9000] 與失敗 take，仍須算「尚未開始」。
  addTake(5000, 9000, 1, 'ready', '2026-12-28T08:00:00.000Z')
  addTake(1000, 4000, 1, 'failed', '2026-12-28T09:00:00.000Z')
  addTake(1000, 4000, 0.75, 'interrupted', '2026-12-28T10:00:00.000Z')
  // Cross Body Lead [10000, 15000]：慢速 0.75× 完成紀錄 → 慢速練習中。
  addTake(10_000, 15_000, 0.75, 'ready', '2026-12-28T11:00:00.000Z')
  // Right Turn [20000, 25000]：原速 1× 完成紀錄 → 已達原速，但原 move.status 必須維持 practicing。
  addTake(20_000, 25_000, 1, 'ready', '2026-12-29T08:00:00.000Z')

  const mastery = buildMoveMastery(data)
  expect(mastery.counts).toEqual({ total: 5, notStarted: 1, slowPracticing: 2, fullSpeed: 2 })
  expect(mastery.manualStatusCounts).toEqual({ wanted: 2, practicing: 2, learned: 1 })

  const byId = new Map(mastery.items.map(item => [item.id, item]))
  expect(byId.get(sample.moveWantedId)?.bucket).toBe('notStarted')
  expect(byId.get(sample.moveWantedId)?.basis).toBe('no-record')
  expect(byId.get(sample.moveSlowId)?.bucket).toBe('slowPracticing')
  expect(byId.get(sample.moveSlowId)?.basis).toBe('slow-take')
  expect(byId.get(sample.moveFullId)?.bucket).toBe('fullSpeed')
  expect(byId.get(sample.moveFullId)?.basis).toBe('full-speed-take')
  expect(byId.get(sample.moveManualLearnedId)?.bucket).toBe('fullSpeed')
  expect(byId.get(sample.moveManualLearnedId)?.basis).toBe('manual-learned')
  expect(byId.get(sample.moveManualPracticingId)?.bucket).toBe('slowPracticing')
  expect(byId.get(sample.moveManualPracticingId)?.basis).toBe('manual-practicing')

  // 絕不可暗中把使用者手動狀態改寫成 learned。
  expect(data.moves.find(m => m.id === sample.moveFullId)?.status).toBe('practicing')
})

test('舞會目標驗證與倒數計算：涵蓋未設定／倒數中／當天／已過期／缺漏動作與危險鍵拒絕', () => {
  const sample = createBaseSample()
  const mastery = buildMoveMastery(sample.data)
  const deletedMoveId = crypto.randomUUID()

  expect(PARTY_GOAL_KEY).toBe('practice-dashboard-goal-v1')
  expect(computePartyCountdown(null, '2026-12-29', mastery).status).toBe('unset')

  const validGoal = validatePartyGoal({
    partyName: '  週五 Salsa 舞會  ',
    targetDate: '2027-01-03',
    targetMoveIds: [sample.moveSlowId, sample.moveSlowId, deletedMoveId],
    customTargets: ['  右轉收腳  ', '', '右轉收腳', 'Shine 第 3 段'],
    extraField: 'should-be-dropped',
    updatedAt: '2026-12-29T00:00:00.000Z',
  })
  expect(validGoal.partyName).toBe('週五 Salsa 舞會')
  expect(validGoal.targetMoveIds).toEqual([sample.moveSlowId, deletedMoveId])
  expect(validGoal.customTargets).toEqual(['右轉收腳', 'Shine 第 3 段'])
  expect(validGoal).not.toHaveProperty('extraField')

  const upcoming = computePartyCountdown(validGoal, '2026-12-29', mastery)
  expect(upcoming.status).toBe('upcoming')
  expect(upcoming.daysRemaining).toBe(5)
  expect(upcoming.targetMoves).toHaveLength(1)
  expect(upcoming.missingMoveIds).toEqual([deletedMoveId])

  const today = computePartyCountdown(validGoal, '2027-01-03', mastery)
  expect(today.status).toBe('today')
  expect(today.daysRemaining).toBe(0)

  const past = computePartyCountdown(validGoal, '2027-01-05', mastery)
  expect(past.status).toBe('past')
  expect(past.daysRemaining).toBe(-2)

  // 非法日期、非 UUID、危險鍵與過長清單必須拒絕；parsePartyGoal 讀到損壞資料則安全回傳 null。
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true},"partyName":"x"}')
  for (const bad of [
    protoPayload,
    { targetDate: '2026-02-30' },
    { targetMoveIds: ['not-a-uuid'] },
    { customTargets: Array.from({ length: 21 }, (_, i) => `目標 ${i}`) },
    { partyName: '長'.repeat(121) },
    'invalid',
  ]) {
    expect(() => validatePartyGoal(bad)).toThrow()
    expect(parsePartyGoal(bad)).toBeNull()
  }
})

test('v1／v2 備份、分享與刪動作相容性：不改動 Library 格式且不拋錯遺失資料', async () => {
  const sample = createBaseSample()
  const { data, videoId, selfAssetId, moveSlowId } = sample
  const takeId = crypto.randomUUID()
  data.takes.push({
    id: takeId,
    referenceVideoId: videoId,
    cameraAssetId: selfAssetId,
    referenceStartMs: 10_000,
    referenceEndMs: 15_000,
    rate: 0.75,
    state: 'ready',
    createdAt: '2026-12-28T16:30:00.000Z',
  })
  data.recipes.push({
    id: crypto.randomUUID(),
    takeId,
    offsetMs: 0,
    referenceMirror: false,
    selfMirror: false,
    layout: 'side-by-side',
    audioSource: 'reference',
    revision: 1,
  })

  // 1) v2 備份讀回後於記憶體正規化為 v3 完整備份並保留既有資料，且不包含未定義的 partyGoal 頂層欄位。
  const exportedV2 = JSON.stringify(validateBackup(data))
  const restoredV2 = parseBackup(exportedV2)
  expect(restoredV2.schemaVersion).toBe(3)
  expect(restoredV2).not.toHaveProperty('partyGoal')

  const goal = validatePartyGoal({
    partyName: '跨年舞會',
    targetDate: '2026-12-31',
    targetMoveIds: [moveSlowId],
    customTargets: ['穩住重心'],
    updatedAt: '2026-12-29T00:00:00.000Z',
  })

  const dashboardFromRestored = buildPracticeDashboard(restoredV2, goal, {
    now: '2026-12-29T02:00:00.000Z',
    timeZone: 'Asia/Taipei',
  })
  expect(dashboardFromRestored.heatmap.activeDays).toBe(1)
  expect(dashboardFromRestored.countdown.daysRemaining).toBe(2)
  expect(dashboardFromRestored.countdown.targetMoves[0]?.bucket).toBe('slowPracticing')

  // 2) v1 備份升版後仍可順利統計，不影響原有 ID。
  const legacy = newLibrary()
  legacy.schemaVersion = 1
  legacy.videos.push({ id: videoId, title: '舊課程', durationMs: 30_000, revision: 1 })
  const migrated = migrateLibrary(legacy)
  const legacyDashboard = buildPracticeDashboard(migrated, goal, {
    now: '2026-12-29T02:00:00.000Z',
    timeZone: 'Asia/Taipei',
  })
  expect(legacyDashboard.heatmap.totalSessions).toBe(0)
  expect(legacyDashboard.mastery.counts.total).toBe(0)
  // 還原不含動作的 v1 備份時，獨立保存的舞會目標仍保留，舊 ID 安全列在 missingMoveIds。
  expect(legacyDashboard.countdown.partyName).toBe('跨年舞會')
  expect(legacyDashboard.countdown.missingMoveIds).toEqual([moveSlowId])

  // 3) 匯入外來 v2 備份與建立 share 檔都不會誤計佔位日期或破壞目標倒數。
  const imported = await planBackupImport(newLibrary(), restoredV2)
  expect(imported.data.takes).toHaveLength(1)
  const shared = createShare(restoredV2, {
    videoIds: [videoId],
    markerIds: [],
    takeIds: [takeId],
    exportIds: [],
    fields: [],
  })
  expect(shared.takes[0].createdAt).toBe(SHARE_PLACEHOLDER_DATE)
  const sharedDashboard = buildPracticeDashboard(shared, goal, {
    now: '2026-12-29T02:00:00.000Z',
    timeZone: 'Asia/Taipei',
  })
  expect(sharedDashboard.heatmap.skippedPlaceholderCount).toBe(1)
  expect(sharedDashboard.heatmap.totalSessions).toBe(0)

  // 4) 刪除目標動作後，儀表板仍可正常計算，不會拋出孤兒參照錯誤。
  const deletion = planDeletion(restoredV2, 'move', moveSlowId)
  const afterDelete = buildPracticeDashboard(deletion.data, goal, {
    now: '2026-12-29T02:00:00.000Z',
    timeZone: 'Asia/Taipei',
  })
  expect(afterDelete.countdown.targetMoves).toHaveLength(0)
  expect(afterDelete.countdown.missingMoveIds).toEqual([moveSlowId])
})

test('循環參照防護、UI 載入前鎖定、草稿保護與零完成明細標籤', async () => {
  // 1) 循環參照物件不應爆棧，應由白名單驗證明確拒絕並讓 parsePartyGoal 安全退回 null。
  const cyclic: Record<string, unknown> = { partyName: '循環測試' }
  cyclic.self = cyclic
  expect(() => validatePartyGoal(cyclic)).toThrow('循環參照')
  expect(parsePartyGoal(cyclic)).toBeNull()

  // 2) 建立最小假 DOM 以驗證 createPracticeDashboardUI 的鎖定、草稿與 aria-label 行為。
  class FakeElement {
    value = ''
    checked = false
    type = ''
    className = ''
    title = ''
    textContent = ''
    hidden = false
    disabled = false
    dataset: Record<string, string> = {}
    style: Record<string, string> = {}
    attributes: Record<string, string> = {}
    children: FakeElement[] = []
    events: Record<string, Array<() => unknown>> = {}
    addEventListener(name: string, fn: () => unknown) {
      if (!this.events[name]) this.events[name] = []
      this.events[name].push(fn)
    }
    async emit(name: string) {
      for (const fn of this.events[name] ?? []) await fn()
    }
    append(...nodes: FakeElement[]) {
      this.children.push(...nodes)
    }
    replaceChildren(...nodes: FakeElement[]) {
      this.children = nodes
    }
    setAttribute(name: string, value: string) {
      this.attributes[name] = value
    }
    querySelectorAll() {
      return this.children
        .flatMap(label => label.children)
        .filter(node => node.type === 'checkbox' && node.checked)
    }
  }
  class FakeInput extends FakeElement {}
  class FakeTextarea extends FakeElement {}
  class FakeFieldset extends FakeElement {}
  class FakeButton extends FakeElement {}

  const nodes = new Map<string, FakeElement>()
  const byId = (id: string) => {
    let el = nodes.get(id)
    if (!el) {
      el =
        id === 'dashboard-party-name' || id === 'dashboard-party-date'
          ? new FakeInput()
          : id === 'dashboard-custom-targets'
            ? new FakeTextarea()
            : id === 'dashboard-goal-controls'
              ? new FakeFieldset()
              : id === 'dashboard-goal-save' || id === 'dashboard-goal-clear'
                ? new FakeButton()
                : new FakeElement()
      nodes.set(id, el)
    }
    return el
  }

  const data = newLibrary()
  const videoId = crypto.randomUUID()
  const refAssetId = crypto.randomUUID()
  data.videos.push({ id: videoId, title: '合成影片', durationMs: 60_000, revision: 1 })
  data.assets.push({
    id: refAssetId,
    videoId,
    kind: 'reference',
    byteLength: 1000,
    mimeType: 'video/mp4',
  })
  const todayIso = new Date().toISOString()
  for (const state of ['interrupted', 'failed', 'recording'] as const) {
    const camId = crypto.randomUUID()
    data.assets.push({
      id: camId,
      videoId,
      kind: 'take',
      byteLength: 500,
      mimeType: 'video/webm',
    })
    data.takes.push({
      id: crypto.randomUUID(),
      referenceVideoId: videoId,
      cameraAssetId: camId,
      referenceStartMs: 0,
      referenceEndMs: 5000,
      rate: 1,
      state,
      createdAt: todayIso,
    })
  }

  const uiSource = readFileSync(new URL('../../web/practice-dashboard-ui.js', import.meta.url), 'utf8')
    .replace(/^import \{[^]*?\} from .+?;\n/m, '')
    .replace(/^export /gm, '')
  const createUi: (hooks: {
    getLibrary: () => typeof data
    isDisabled: () => boolean
    loadGoal: () => Promise<unknown>
    saveGoal: (goal: unknown) => Promise<void>
  }) => { init: () => Promise<void>; isDirty: () => boolean; refresh: () => void; syncLock: () => void } =
    runInNewContext(`${uiSource}\n;createPracticeDashboardUI`, {
      buildPracticeDashboard,
      parsePartyGoal,
      validatePartyGoal,
      masteryLabels: { notStarted: '尚未開始', slowPracticing: '慢速練習中', fullSpeed: '已達原速' },
      masteryBasisLabels: {
        'manual-learned': '本人標記會了',
        'full-speed-take': '已有 1× 完成紀錄',
        'slow-take': '已有慢速完成紀錄',
        'manual-practicing': '本人標記練習中',
        'no-record': '尚無完成紀錄',
      },
      HTMLInputElement: FakeInput,
      HTMLTextAreaElement: FakeTextarea,
      HTMLFieldSetElement: FakeFieldset,
      HTMLButtonElement: FakeButton,
      document: {
        getElementById: byId,
        createElement: (tag: string) => (tag === 'input' ? new FakeInput() : new FakeElement()),
      },
    })

  let releaseLoad: (value: unknown) => void = () => {}
  const pendingLoad = new Promise<unknown>(resolve => {
    releaseLoad = resolve
  })
  const ui = createUi({
    getLibrary: () => data,
    isDisabled: () => false,
    loadGoal: () => pendingLoad,
    saveGoal: async () => {},
  })

  // 掛載完成但 init 尚未回來時，表單應保持停用。
  expect(byId('dashboard-goal-controls').disabled).toBe(true)
  const initializing = ui.init()
  expect(byId('dashboard-goal-controls').disabled).toBe(true)

  // 若載入前已有程式化編輯標記草稿，init 不可覆蓋該輸入。
  byId('dashboard-party-name').value = '載入前草稿'
  await byId('dashboard-party-name').emit('input')
  expect(ui.isDirty()).toBe(true)

  releaseLoad(
    validatePartyGoal({
      partyName: '舊舞會目標',
      targetDate: '2026-12-31',
      targetMoveIds: [],
      customTargets: [],
      updatedAt: todayIso,
    }),
  )
  await initializing
  expect(byId('dashboard-goal-controls').disabled).toBe(false)
  expect(byId('dashboard-party-name').value).toBe('載入前草稿')

  // 零完成日格的無障礙標籤應同時中性列出中斷、失敗與錄影中筆數。
  const gridCells = byId('dashboard-heatmap-grid').children
  const todayCell = gridCells[gridCells.length - 1]
  expect(todayCell?.attributes['aria-label']).toContain('中斷 1 筆')
  expect(todayCell?.attributes['aria-label']).toContain('失敗 1 筆')
  expect(todayCell?.attributes['aria-label']).toContain('錄影中 1 筆')

  // 儲存成功後 isDirty 應歸零。
  await byId('dashboard-goal-save').emit('click')
  expect(ui.isDirty()).toBe(false)

  // 3) main.js 的 hasUnsavedWork 需納入 dashboard 草稿，且未載入 dashboard 時仍相容 VM 切片。
  const mainSource = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const hasUnsavedMatch = mainSource.match(/function hasUnsavedWork\(\) \{[^]*?\n\}/)
  expect(hasUnsavedMatch).not.toBeNull()
  const baseCtx = {
    state: { data },
    currentVideoId: undefined,
    storageUnconfirmed: () => false,
    active: null,
    cloud: { busy: () => false },
    preparation: { dirty: () => false },
    beatDirty: false,
    moveDirty: false,
    $: () => ({ hidden: true, open: false, value: '' }),
  }
  const hasUnsavedNoDashboard: () => boolean = runInNewContext(
    `${hasUnsavedMatch?.[0]}\n;hasUnsavedWork`,
    baseCtx,
  )
  expect(hasUnsavedNoDashboard()).toBe(false)
  const hasUnsavedWithDraft: () => boolean = runInNewContext(
    `${hasUnsavedMatch?.[0]}\n;hasUnsavedWork`,
    { ...baseCtx, dashboard: { isDirty: () => true, isBusy: () => false } },
  )
  expect(hasUnsavedWithDraft()).toBe(true)
  const hasUnsavedWhileSaving: () => boolean = runInNewContext(
    `${hasUnsavedMatch?.[0]}\n;hasUnsavedWork`,
    { ...baseCtx, dashboard: { isDirty: () => false, isBusy: () => true } },
  )
  expect(hasUnsavedWhileSaving()).toBe(true)
})

test('多分頁樂觀鎖防止靜默覆蓋與 ABA 誤刪、跨午夜重繪與寫入中離頁保護', async () => {
  // 1) storage.js 樂觀鎖：同 readwrite 交易內比對版本，清除亦保留遞增墓碑。
  const records = new Map<string, unknown>()
  const db = {
    version: 1,
    onversionchange: null,
    objectStoreNames: { contains: (name: string) => ['metadata', 'media', 'chunks'].includes(name) },
    close() {},
    transaction() {
      let aborted = false
      const target = new EventTarget()
      const tx = Object.assign(target, {
        db,
        abort() {
          aborted = true
          queueMicrotask(() => target.dispatchEvent(new Event('abort')))
        },
        objectStore() {
          return {
            get(key: string) {
              const req: { result: unknown; onsuccess: null | (() => void); onerror: null | (() => void) } = {
                result: structuredClone(records.get(key)),
                onsuccess: null,
                onerror: null,
              }
              queueMicrotask(() => {
                req.onsuccess?.()
                if (!aborted) target.dispatchEvent(new Event('complete'))
              })
              return req
            },
            put(value: unknown, key: string) {
              if (aborted) return
              records.set(key, structuredClone(value))
            },
          }
        },
      })
      return tx
    },
  }
  const fakeIndexedDb = {
    open() {
      const req: { result: typeof db; onsuccess: null | (() => void) } = { result: db, onsuccess: null }
      queueMicrotask(() => req.onsuccess?.())
      return req
    },
  }
  const storageSource = readFileSync(new URL('../../web/storage.js', import.meta.url), 'utf8')
    .replace(/^import .+?;\n/gm, '')
    .replace(/^export /gm, '')
  const storage: {
    readPartyGoal: () => Promise<{ revision: number; goal: ReturnType<typeof validatePartyGoal> | null }>
    writePartyGoal: (
      goal: ReturnType<typeof validatePartyGoal> | null,
      expectedRevision: number,
    ) => Promise<{ revision: number; goal: ReturnType<typeof validatePartyGoal> | null }>
  } = runInNewContext(`${storageSource}\n;({ readPartyGoal, writePartyGoal })`, {
    indexedDB: fakeIndexedDb,
    PARTY_GOAL_KEY,
    validatePartyGoal,
    AbortController,
    Error,
    setTimeout,
    clearTimeout,
  })

  const firstSave = await storage.writePartyGoal(
    validatePartyGoal({ partyName: '原始舞會', targetDate: '2027-01-03' }),
    0,
  )
  expect(firstSave.revision).toBe(1)

  const tabA = await storage.readPartyGoal()
  const tabB = await storage.readPartyGoal()
  expect(tabA.revision).toBe(1)
  expect(tabB.revision).toBe(1)

  const tabASaved = await storage.writePartyGoal(
    validatePartyGoal({ ...tabA.goal, partyName: '分頁 A 新名稱' }),
    tabA.revision,
  )
  expect(tabASaved.revision).toBe(2)

  // 分頁 B 持舊版本 1 寫入必須被拒絕，且分頁 A 的新名稱不可被靜默蓋回舊值。
  await expect(
    storage.writePartyGoal(
      validatePartyGoal({ ...tabB.goal, targetDate: '2027-01-04' }),
      tabB.revision,
    ),
  ).rejects.toThrow('另一分頁已更新舞會目標')
  expect((await storage.readPartyGoal()).goal?.partyName).toBe('分頁 A 新名稱')

  // 清除保留遞增墓碑（revision 3），舊版本 2 寫入仍會被拒絕。
  const cleared = await storage.writePartyGoal(null, tabASaved.revision)
  expect(cleared.revision).toBe(3)
  expect(cleared.goal).toBeNull()
  await expect(
    storage.writePartyGoal(
      validatePartyGoal({ partyName: 'ABA 舊寫入', targetDate: '2027-01-05' }),
      tabASaved.revision,
    ),
  ).rejects.toThrow('另一分頁已更新舞會目標')

  // 舊版未包裝 revision 的目標紀錄應視作 revision 1 並順利升級。
  records.set(PARTY_GOAL_KEY, validatePartyGoal({ partyName: '舊格式', targetDate: '2027-01-06' }))
  const legacyRead = await storage.readPartyGoal()
  expect(legacyRead.revision).toBe(1)
  expect(legacyRead.goal?.partyName).toBe('舊格式')
  const upgraded = await storage.writePartyGoal(
    validatePartyGoal({ ...legacyRead.goal, partyName: '已升級' }),
    legacyRead.revision,
  )
  expect(upgraded.revision).toBe(2)

  // 2) 跨午夜計時器、visibilitychange 重繪（保留草稿）與未變更清除寫入期間 isBusy 為 true。
  class FakeEl {
    value = ''
    checked = false
    type = ''
    className = ''
    title = ''
    textContent = ''
    hidden = false
    disabled = false
    dataset: Record<string, string> = {}
    style: Record<string, string> = {}
    attributes: Record<string, string> = {}
    children: FakeEl[] = []
    events: Record<string, Array<() => unknown>> = {}
    addEventListener(name: string, fn: () => unknown) {
      if (!this.events[name]) this.events[name] = []
      this.events[name].push(fn)
    }
    async emit(name: string) {
      for (const fn of this.events[name] ?? []) await fn()
    }
    append(...nodes: FakeEl[]) {
      this.children.push(...nodes)
    }
    replaceChildren(...nodes: FakeEl[]) {
      this.children = nodes
    }
    setAttribute(name: string, value: string) {
      this.attributes[name] = value
    }
    querySelectorAll() {
      return []
    }
  }
  class FakeInput extends FakeEl {}
  class FakeTextarea extends FakeEl {}
  class FakeFieldset extends FakeEl {}
  class FakeButton extends FakeEl {}
  const nodes = new Map<string, FakeEl>()
  const byId = (id: string) => {
    let el = nodes.get(id)
    if (!el) {
      el =
        id === 'dashboard-party-name' || id === 'dashboard-party-date'
          ? new FakeInput()
          : id === 'dashboard-custom-targets'
            ? new FakeTextarea()
            : id === 'dashboard-goal-controls'
              ? new FakeFieldset()
              : id === 'dashboard-goal-save' || id === 'dashboard-goal-clear'
                ? new FakeButton()
                : new FakeEl()
      nodes.set(id, el)
    }
    return el
  }

  let currentMs = Date.parse('2026-12-29T23:59:58+08:00')
  const RealDate = Date
  class ClockDate extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date>) {
      if (args.length === 0) super(currentMs)
      else super(...args)
    }
    static now() {
      return currentMs
    }
  }
  let scheduledCb: null | (() => void) = null
  const docEvents: Record<string, Array<() => void>> = {}
  const winEvents: Record<string, Array<() => void>> = {}
  const fakeDoc = {
    visibilityState: 'visible',
    getElementById: byId,
    createElement: (tag: string) => (tag === 'input' ? new FakeInput() : new FakeEl()),
    addEventListener(name: string, fn: () => void) {
      if (!docEvents[name]) docEvents[name] = []
      docEvents[name].push(fn)
    },
    removeEventListener(name: string, fn: () => void) {
      docEvents[name] = (docEvents[name] ?? []).filter(item => item !== fn)
    },
  }
  const fakeWin = {
    addEventListener(name: string, fn: () => void) {
      if (!winEvents[name]) winEvents[name] = []
      winEvents[name].push(fn)
    },
    removeEventListener(name: string, fn: () => void) {
      winEvents[name] = (winEvents[name] ?? []).filter(item => item !== fn)
    },
  }

  const uiSource = readFileSync(new URL('../../web/practice-dashboard-ui.js', import.meta.url), 'utf8')
    .replace(/^import \{[^]*?\} from .+?;\n/m, '')
    .replace(/^export /gm, '')
  const createUi: (hooks: {
    getLibrary: () => ReturnType<typeof newLibrary>
    isDisabled: () => boolean
    loadGoal: () => Promise<{ revision: number; goal: ReturnType<typeof validatePartyGoal> | null }>
    saveGoal: (
      goal: ReturnType<typeof validatePartyGoal> | null,
      expectedRevision: number,
    ) => Promise<{ revision: number; goal: ReturnType<typeof validatePartyGoal> | null }>
  }) => {
    init: () => Promise<void>
    isDirty: () => boolean
    isBusy: () => boolean
    dispose: () => void
  } = runInNewContext(`${uiSource}\n;createPracticeDashboardUI`, {
    buildPracticeDashboard: (lib: ReturnType<typeof newLibrary>, goal: ReturnType<typeof validatePartyGoal> | null) =>
      buildPracticeDashboard(lib, goal, { now: currentMs, timeZone: 'Asia/Taipei' }),
    parsePartyGoal,
    validatePartyGoal,
    masteryLabels: { notStarted: '尚未開始', slowPracticing: '慢速練習中', fullSpeed: '已達原速' },
    masteryBasisLabels: {
      'manual-learned': '本人標記會了',
      'full-speed-take': '已有 1× 完成紀錄',
      'slow-take': '已有慢速完成紀錄',
      'manual-practicing': '本人標記練習中',
      'no-record': '尚無完成紀錄',
    },
    Date: ClockDate,
    setTimeout: (cb: () => void) => {
      scheduledCb = cb
      return 1
    },
    clearTimeout: () => {
      scheduledCb = null
    },
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeTextarea,
    HTMLFieldSetElement: FakeFieldset,
    HTMLButtonElement: FakeButton,
    document: fakeDoc,
    window: fakeWin,
  })

  const emptyLib = newLibrary()
  let releaseClear: () => void = () => {}
  const ui = createUi({
    getLibrary: () => emptyLib,
    isDisabled: () => false,
    loadGoal: async () => ({
      revision: 1,
      goal: validatePartyGoal({ partyName: '年末舞會', targetDate: '2026-12-30' }),
    }),
    saveGoal: () =>
      new Promise(resolve => {
        releaseClear = () => resolve({ revision: 2, goal: null })
      }),
  })
  await ui.init()
  expect(byId('dashboard-countdown-text').textContent).toBe('年末舞會：距離舞會還有 1 天')

  // 使用者輸入草稿後跨午夜，計時器重繪需更新倒數且保留草稿。
  byId('dashboard-party-name').value = '草稿不應遺失'
  await byId('dashboard-party-name').emit('input')
  currentMs = Date.parse('2026-12-30T00:00:02+08:00')
  scheduledCb?.()
  expect(byId('dashboard-countdown-text').textContent).toBe('年末舞會：就是今天，去享受舞會吧')
  expect(byId('dashboard-party-name').value).toBe('草稿不應遺失')

  // 回到前景（visibilitychange）也能反映新日期。
  currentMs = Date.parse('2026-12-31T00:05:00+08:00')
  for (const fn of docEvents.visibilitychange ?? []) fn()
  expect(byId('dashboard-countdown-text').textContent).toBe('年末舞會：已過 1 天，可設定下一場舞會')

  // 儲存／清除進行中時即使 formDirty 為 false，isBusy 必須為 true 以保護交易完成。
  byId('dashboard-party-name').value = ''
  const clearing = byId('dashboard-goal-clear').emit('click')
  expect(ui.isBusy()).toBe(true)
  releaseClear()
  await clearing
  expect(ui.isBusy()).toBe(false)
  ui.dispose()
})
