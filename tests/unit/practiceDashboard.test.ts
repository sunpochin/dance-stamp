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

  // 1) v2 備份 round-trip 完全保留既有資料，且不包含未定義的額外頂層欄位。
  const exportedV2 = JSON.stringify(validateBackup(data))
  const restoredV2 = parseBackup(exportedV2)
  expect(restoredV2.schemaVersion).toBe(2)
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
    { ...baseCtx, dashboard: { isDirty: () => true } },
  )
  expect(hasUnsavedWithDraft()).toBe(true)
})
