/* 檔案用途：驗證本人選段、準備與回報的保存及信任邊界。所在層：純資料回歸。主要關聯：preparation.js、library.js、DATA_FORMAT.md。 */
import { readFileSync } from 'node:fs'
import { expect, test } from 'bun:test'
import { newLibrary, validateBackup, parseBackup, migrateLibrary, planBackupImport, planDeletion, createShare } from '../../web/library.js'
import { DEMO_IDS, hasDemoRecords, hasUserData, stripDemoRecords } from '../../web/demo-synth.js'
import { preparationSteps, nextPreparation, validatePreparation } from '../../web/preparation.js'
import { createPreparationUI } from '../../web/preparation-ui.js'
import { selectedPractice } from '../../web/cloud-snapshot.js'
function sample() {
  const data = newLibrary(), videoId = crypto.randomUUID()
  data.videos.push({ id: videoId, title: '合成示範', durationMs: 20000, revision: 1 })
  data.preparations.push({ id: crypto.randomUUID(), videoId, title: '合成動作', reason: '合成理由', targetStartMs: 2000, targetEndMs: 18000, starterStartMs: 5000, starterEndMs: 7000, rate: 0.75, mirror: false, context: '', place: '合成地點', step: 0, phase: 'planned', revision: 1, createdAt: '2026-11-05T00:00:00Z' })
  return data
}
test('v1/v2 舊備份升 v3，不改原件與媒體；未知版本或省略新版表拒絕', () => {
  for (const schemaVersion of [1, 2]) {
    const legacy = sample(); legacy.schemaVersion = schemaVersion; delete (legacy as any).preparations
    const before = JSON.stringify(legacy), result = migrateLibrary(legacy)
    expect(result.schemaVersion).toBe(3); expect(result.preparations).toEqual([]); expect(result.videos).toEqual(legacy.videos); expect(JSON.stringify(legacy)).toBe(before)
  }
  const bad = sample(); delete (bad as any).preparations; expect(() => validateBackup(bad)).toThrow()
  const downgraded = sample(); downgraded.schemaVersion = 2; expect(() => validateBackup(downgraded)).toThrow()
  for (const value of ['', {}, null]) { const malformed = newLibrary(); malformed.schemaVersion = 2; (malformed as any).preparations = value; expect(() => validateBackup(malformed)).toThrow() }
})
test('兩份選段獨立，8 拍不由秒數推算；非法、超界、孤兒與超長資料全部拒絕', () => {
  const data = sample(), before = structuredClone(data)
  expect(validateBackup(data).preparations).toEqual(data.preparations)
  for (const change of [
    p => { p.targetStartMs = -1 }, p => { p.targetEndMs = 21000 }, p => { p.starterStartMs = 1000 }, p => { p.starterEndMs = 19000 }, p => { p.starterEndMs = p.starterStartMs },
    p => { p.starterEndMs = 6.2 }, p => { p.videoId = crypto.randomUUID() }, p => { p.phase = 'preparing'; p.context = 'home'; p.step = 3 }, p => { p.rate = NaN }, p => { p.context = 'unknown' }, p => { p.context = ['home'] }, p => { p.step = 9 }, p => { p.place = 'a'.repeat(201) }, p => { p.revision = 0 },
  ]) { const bad = structuredClone(data); change(bad.preparations[0]); expect(() => validateBackup(bad)).toThrow(); expect(() => parseBackup(JSON.stringify(bad))).toThrow() }
  // 陣列鍵名會被 Object.hasOwn 隱式轉成字串，context／rating 皆須明確擋下。
  const badContext = { ...data.preparations[0], context: ['home'] }
  expect(() => validatePreparation(badContext, 20000)).toThrow()
  const badRatingData = sample()
  const badRatingPrep = { ...badRatingData.preparations[0], context: 'home', step: 3, phase: 'completed', danced: true, rating: ['better'], note: '', mastery: false, completedAt: '2026-11-05T01:00:00Z' }
  const badRating = { ...badRatingData, preparations: [badRatingPrep] }
  expect(() => validatePreparation(badRatingPrep, 20000)).toThrow()
  expect(() => validateBackup(badRating)).toThrow()
  expect(() => parseBackup(JSON.stringify(badRating))).toThrow()
  expect(data).toEqual(before)
})
test('三情境單步可續接；準備與播放不能冒充跟跳，新一次重新準備', () => {
  for (const context of ['home', 'out', 'venue'] as const) {
    const data = sample(), p = data.preparations[0]
    p.context = context; p.step = 1; p.phase = 'preparing'
    expect(validateBackup(data).preparations[0].step).toBe(1)
    p.step = preparationSteps[context].length; p.phase = 'ready'
    expect(validateBackup(data).preparations[0].danced).toBeUndefined()
    const next = nextPreparation(p)
    expect(next.id).not.toBe(p.id); expect(next.phase).toBe('planned'); expect(next.context).toBe(''); expect(next.step).toBe(0)
    expect([next.targetStartMs, next.targetEndMs, next.starterStartMs, next.starterEndMs, next.place]).toEqual([2000, 18000, 5000, 7000, '合成地點'])
  }
})
test('本人確認可略過自評；未變熟仍保留跟跳；純文字與新一次不帶上次回報', () => {
  const data = sample(), p = data.preparations[0]
  Object.assign(p, { context: 'home', step: 3, phase: 'completed', danced: true, rating: '', note: '<img src=x onerror=alert(1)>', mastery: false, completedAt: '2026-11-05T01:00:00Z' })
  expect(validateBackup(data).preparations[0]).toEqual(p)
  p.rating = 'stuck'; expect(validateBackup(data).preparations[0].danced).toBe(true)
  const next = nextPreparation(p); expect(next.danced).toBeUndefined(); expect(next.note).toBeUndefined(); expect(next.mastery).toBeUndefined()
  p.danced = false; expect(() => validateBackup(data)).toThrow()
  p.rating = ''; p.note = ''; expect(validateBackup(data).preparations[0].danced).toBe(false)
  p.mastery = true; expect(() => validateBackup(data)).toThrow()
})
test('完整備份往返、衝突／外來來源重寫影片關聯、重匯冪等與取消保全', async () => {
  const data = sample(), original = structuredClone(data)
  const restored = await planBackupImport(newLibrary(), validateBackup(data))
  expect(restored.data.preparations).toEqual(data.preparations)
  const changed = structuredClone(data); changed.videos[0].title = '另一版本'
  const fork = await planBackupImport(data, changed), copy = fork.data.preparations.find(p => p.id !== data.preparations[0].id)!
  expect(copy.videoId).not.toBe(data.videos[0].id); expect(fork.data.videos.some(v => v.id === copy.videoId && v.title === '另一版本')).toBe(true)
  expect((await planBackupImport(fork.data, changed)).added).toBe(0)
  const other = sample(), foreign = await planBackupImport(other, data)
  const imported = foreign.data.preparations.find(p => p.reason === '合成理由' && p.id !== other.preparations[0].id)!
  expect(imported.id).not.toBe(data.preparations[0].id); expect(foreign.data.videos.some(v => v.id === imported.videoId)).toBe(true)
  await expect(planBackupImport(data, changed, AbortSignal.abort())).rejects.toThrow(); expect(data).toEqual(original)
})
test('筆記分享與選定雲端快照排除私人準備；移除副本保留、刪整份筆記才移除準備', () => {
  const data = sample(), videoId = data.videos[0].id, assetId = crypto.randomUUID(), takeId = crypto.randomUUID(), ref = crypto.randomUUID()
  data.assets.push({ id: assetId, kind: 'take', byteLength: 3, mimeType: 'video/mp4' }, { id: ref, videoId, kind: 'reference', byteLength: 3, mimeType: 'video/mp4' })
  data.takes.push({ id: takeId, referenceVideoId: videoId, cameraAssetId: assetId, referenceStartMs: 0, referenceEndMs: 15000, rate: 1, state: 'ready', createdAt: '2026-11-05T00:00:00Z' })
  data.recipes.push({ id: crypto.randomUUID(), takeId, offsetMs: 0, referenceMirror: false, selfMirror: false, layout: 'side-by-side', audioSource: 'reference', revision: 1 })
  const share = createShare(data, { videoIds: [videoId], markerIds: [], takeIds: [], exportIds: [], fields: [] })
  expect(share.schemaVersion).toBe(2); expect(share.preparations).toEqual([])
  expect(JSON.stringify(selectedPractice(data, videoId, takeId, true))).not.toContain('合成理由')
  expect(planDeletion(data, 'copy', ref).data.preparations).toEqual(data.preparations)
  expect(planDeletion(data, 'take', takeId).data.preparations).toEqual(data.preparations)
  expect(planDeletion(data, 'video', videoId).data.preparations).toEqual([])
})
test('既有 10 MiB 舊版 v1／v2 無 preparations 備份升級後仍可驗證、重匯，且拒絕超限與空白灌水', () => {
  const limit = 10 * 1024 * 1024
  for (const version of [1, 2]) {
    const legacy: any = newLibrary(), videoId = crypto.randomUUID()
    legacy.schemaVersion = version; delete legacy.preparations
    legacy.videos.push({ id: videoId, title: '舊版上限影片', durationMs: 60000, revision: 1 })
    legacy.markers = Array.from({ length: 530 }, () => ({ id: crypto.randomUUID(), videoId, startMs: 0, title: '標記', note: '', revision: 1 }))
    let remaining = limit - new Blob([JSON.stringify(legacy)]).size
    for (const marker of legacy.markers) {
      const count = Math.min(Math.floor(remaining / 7), 6666)
      marker.note = '舞💃'.repeat(count); remaining -= count * 7
      const ascii = Math.min(remaining, 20_000 - marker.note.length)
      marker.note += 'x'.repeat(ascii); remaining -= ascii
    }
    expect(remaining).toBe(0)
    const legacyJson = JSON.stringify(legacy)
    expect(new Blob([legacyJson]).size).toBe(limit)
    const migrated = parseBackup(legacyJson)
    expect(migrated.schemaVersion).toBe(3); expect(migrated.preparations).toEqual([])
    expect(validateBackup(migrated)).toEqual(migrated)
    const reexported = JSON.stringify(migrated)
    expect(new Blob([reexported]).size).toBe(limit + 18)
    expect(parseBackup(reexported)).toEqual(migrated)
    // 超過上限的舊檔、加空白的 v3 檔（含 limit+1..18 區間）、以及含準備項目的 >10 MiB 檔均須拒絕。
    expect(() => parseBackup(legacyJson + ' ')).toThrow('10 MiB')
    expect(() => parseBackup(reexported + ' ')).toThrow('10 MiB')
    // 24 碼 ISO 日期縮短為 10 碼日期（-14 bytes）再補 12 個空白，精準落在 limit+1..limit+18 區間以命中空白拒絕分支。
    const paddedV3 = JSON.stringify({ ...migrated, exportedAt: '2026-11-05' }) + ' '.repeat(12)
    expect(new Blob([paddedV3]).size).toBe(limit + 16)
    expect(() => parseBackup(paddedV3)).toThrow('10 MiB')
    const oversizedLegacy = structuredClone(legacy); oversizedLegacy.markers.at(-1).note += 'x'
    expect(() => validateBackup(oversizedLegacy)).toThrow('10 MiB')
    const withPrep = structuredClone(migrated)
    withPrep.preparations.push({ id: crypto.randomUUID(), videoId, title: '超限準備', reason: '', targetStartMs: 0, targetEndMs: 1000, starterStartMs: 0, starterEndMs: 1000, rate: 1, mirror: false, context: '', place: '', step: 0, phase: 'planned', revision: 1, createdAt: '2026-11-05T00:00:00.000Z' })
    expect(() => validateBackup(withPrep)).toThrow('10 MiB')
    expect(() => parseBackup(JSON.stringify(withPrep))).toThrow('10 MiB')
  }
})

test('startPracticeLoop 與 startRamp 清除殘留 practiceOnce，ended 優先交給爬坡換輪', async () => {
  const mainSource = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const startLoopMatch = mainSource.match(/async function startPracticeLoop\([^]*?\n}\n\/\*\* @param/)
  const startRampMatch = mainSource.match(/async function startRamp\(\) \{[^]*?\n}\nfunction pauseRamp/)
  const endedMatch = mainSource.match(/reference\.addEventListener\('ended', async \(\) => \{[^]*?\n\}\);/)
  expect(startLoopMatch).not.toBeNull()
  expect(startRampMatch).not.toBeNull()
  expect(endedMatch).not.toBeNull()

  // 驗證 startPracticeLoop 實際執行時會在進入 playLoopFromA 前把 practiceOnce 清為 null。
  const loopSrc = startLoopMatch![0].replace(/\n\/\*\* @param$/, '')
  const loopEvents: Array<string> = []
  const loopState: {
    practiceOnce: { a: number; b: number } | null
    practicePlaybackSession: number
    practiceController: AbortController | null
    practiceSeek: Record<string, never>
    looping: boolean
    recallState: Record<string, never>
  } = {
    practiceOnce: { a: 5, b: 7 },
    practicePlaybackSession: 0,
    practiceController: null,
    practiceSeek: {},
    looping: false,
    recallState: {},
  }
  const runStartLoop = new Function('ctx', `
    let { active, storageUnconfirmed, rampOwnsPlayback, stopRampInternal, clearPracticeWatch, resetRecallLoop, $, renderRecallMask, status, voiceCue, stopPractice } = ctx;
    let practiceOnce = ctx.state.practiceOnce;
    let practicePlaybackSession = ctx.state.practicePlaybackSession;
    let practiceController = ctx.state.practiceController;
    let practiceSeek = ctx.state.practiceSeek;
    let looping = ctx.state.looping;
    let recallState = ctx.state.recallState;
    const playLoopFromA = async () => { ctx.onPlayLoopFromA(practiceOnce); };
    ${loopSrc}
    return async (...args) => {
      const result = await startPracticeLoop(...args);
      ctx.state.practiceOnce = practiceOnce;
      ctx.state.looping = looping;
      return result;
    };
  `)
  const el = { textContent: '' }
  const startPracticeLoop = runStartLoop({
    state: loopState,
    active: null,
    storageUnconfirmed: () => false,
    rampOwnsPlayback: () => false,
    stopRampInternal: () => {},
    clearPracticeWatch: () => {},
    resetRecallLoop: (r: unknown) => r,
    $: () => el,
    renderRecallMask: () => {},
    onPlayLoopFromA: (seen: unknown) => { loopEvents.push(`play:${String(seen)}`) },
    status: () => {},
    voiceCue: { announceLoop: () => {} },
    stopPractice: () => { loopEvents.push('stop') },
  })
  const loopResult = await startPracticeLoop('重播 A–B')
  expect(loopResult).toEqual({ ok: true })
  expect(loopEvents).toEqual(['play:null'])
  expect(loopState.practiceOnce).toBeNull()
  expect(loopState.looping).toBe(true)

  // 驗證 startRamp 實際執行時會清掉殘留 practiceOnce 且在 playRampRound 前已完成清理。
  const rampSrc = startRampMatch![0].replace(/\nfunction pauseRamp$/, '')
  const rampStateRef: { practiceOnce: { a: number; b: number } | null } = { practiceOnce: { a: 5, b: 7 } }
  const seenAtPlay: Array<unknown> = []
  const runStartRamp = new Function('ctx', `
    let { active, readRampInput, createTempoRampState, practiceRange, status, $, clearPracticeWatch, cancelRampRestAudio, transitionTempoRamp, AudioContext, stopRampCueAudio, renderRampUI, updateStopControl, formatRate, stopPractice } = ctx;
    let looping = true, practiceOnce = ctx.state.practiceOnce, practiceStarting = false;
    let rampRestClock = null, rampAdvancing = false, rampNeedsRewind = false, rampCueAudio = null, rampState = null;
    let practiceController = null, practiceSeek = {};
    const playRampRound = async () => { ctx.onPlayRampRound(practiceOnce); };
    ${rampSrc}
    return async () => {
      await startRamp();
      ctx.state.practiceOnce = practiceOnce;
    };
  `)
  const startRamp = runStartRamp({
    state: rampStateRef,
    active: null,
    readRampInput: () => ({ input: { restMode: 'seconds' }, bpm: null }),
    createTempoRampState: () => ({ config: { restMode: 'seconds' }, schedule: [0.8, 1], currentRate: 0.8 }),
    practiceRange: () => ({ a: 2, b: 10 }),
    status: () => {},
    $: () => ({ textContent: '' }),
    clearPracticeWatch: () => {},
    cancelRampRestAudio: () => {},
    transitionTempoRamp: (s: { config: { restMode: string }; schedule: number[]; currentRate: number }) => ({ ...s, phase: 'playing' }),
    AudioContext: undefined,
    stopRampCueAudio: () => {},
    renderRampUI: () => {},
    updateStopControl: () => {},
    formatRate: (r: number) => `${r}x`,
    onPlayRampRound: (seen: unknown) => { seenAtPlay.push(seen) },
    stopPractice: () => { throw new Error('不應呼叫 stopPractice') },
  })
  await startRamp()
  expect(seenAtPlay).toEqual([null])
  expect(rampStateRef.practiceOnce).toBeNull()

  // 驗證 ended 監聽器在爬坡播放中即使意外殘留 practiceOnce，仍優先交給 handleRampRoundEnded。
  const endedSrc = endedMatch![0]
  const attachEnded = new Function('ctx', `
    let handler = null;
    const reference = { addEventListener: (_name, fn) => { handler = fn; } };
    let { practiceController, practiceOnce, rampState, active, looping, handleRampRoundEnded, stopPractice, playLoopFromA } = ctx;
    ${endedSrc}
    return handler;
  `)
  const calls: string[] = []
  const owner = new AbortController()
  const rampEndedHandler = attachEnded({
    practiceController: owner,
    practiceOnce: { a: 5, b: 7 },
    rampState: { phase: 'playing' },
    active: null,
    looping: true,
    handleRampRoundEnded: (c: AbortController) => calls.push(c === owner ? 'ramp' : 'wrong-owner'),
    stopPractice: () => calls.push('stop'),
    playLoopFromA: async () => calls.push('loop'),
  })
  await rampEndedHandler()
  expect(calls).toEqual(['ramp'])

  const onceCalls: string[] = []
  const onceEndedHandler = attachEnded({
    practiceController: owner,
    practiceOnce: { a: 5, b: 7 },
    rampState: null,
    active: null,
    looping: true,
    handleRampRoundEnded: () => onceCalls.push('ramp'),
    stopPractice: () => onceCalls.push('stop'),
    playLoopFromA: async () => onceCalls.push('loop'),
  })
  await onceEndedHandler()
  expect(onceCalls).toEqual(['stop'])
})

test('preparation-ui 僅在準備模式開啟時套用速度與鏡像，避免背景 render 覆寫設定', () => {
  const prevDocument = globalThis.document
  const prevOption = globalThis.Option
  const prevLocation = globalThis.location
  const elements = new Map<string, Record<string, unknown>>()
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      const children: unknown[] = []
      elements.set(id, {
        value: '',
        checked: false,
        hidden: false,
        open: false,
        disabled: false,
        textContent: '',
        children,
        addEventListener: () => {},
        reset: () => {},
        replaceChildren(...items: unknown[]) { children.splice(0, children.length, ...items) },
        add(item: unknown) { children.push(item) },
      })
    }
    return elements.get(id)!
  }
  let modeOpen = false
  const applied: Array<{ id: string; rate: number; mirror: boolean }> = []
  const data = sample()
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      getElementById: getEl,
      body: { hasAttribute: (name: string) => name === 'data-preparation-mode' && modeOpen },
    },
  })
  Object.defineProperty(globalThis, 'Option', {
    configurable: true,
    value: class FakeOption { constructor(public text: string, public value = '') {} },
  })
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://example.invalid', pathname: '/' },
  })
  try {
    const ui = createPreparationUI({
      data: () => data,
      currentVideo: () => data.videos[0].id,
      duration: () => 20000,
      position: () => 0,
      range: () => ({ a: 0, b: 2 }),
      setSettings: (p: { id: string; rate: number; mirror: boolean }) => applied.push({ id: p.id, rate: p.rate, mirror: p.mirror }),
      settings: () => ({ rate: 1, mirror: false }),
      save: async () => {},
      operate: async (task: (signal?: AbortSignal) => Promise<void>) => task(),
      busy: () => false,
      status: () => {},
      focus: () => {},
      stop: () => {},
      play: async () => {},
    })
    // 關閉準備模式時的背景 render（含 reset() 後的 renderLibrary()）不得覆寫練習設定。
    ui.render()
    ui.reset()
    ui.render()
    expect(applied).toEqual([])
    // 開啟準備模式後才套用一次，後續同一筆重繪不重複覆蓋使用者微調。
    modeOpen = true
    ui.render()
    ui.render()
    expect(applied).toEqual([{ id: data.preparations[0].id, rate: 0.75, mirror: false }])
  } finally {
    Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
    Object.defineProperty(globalThis, 'Option', { configurable: true, value: prevOption })
    Object.defineProperty(globalThis, 'location', { configurable: true, value: prevLocation })
  }
})

test('demo-synth 守門涵蓋 preparations 表：辨識範例／使用者準備紀錄並僅剝離範例 UUID', () => {
  const userData = sample()
  expect(hasUserData(userData)).toBe(true)
  expect(hasDemoRecords(userData)).toBe(false)

  const demoOnly = newLibrary()
  demoOnly.preparations.push({
    ...userData.preparations[0],
    id: DEMO_IDS.videoId,
  })
  expect(hasUserData(demoOnly)).toBe(false)
  expect(hasDemoRecords(demoOnly)).toBe(true)

  const mixed = structuredClone(userData)
  mixed.preparations.push({
    ...userData.preparations[0],
    id: DEMO_IDS.videoId,
  })
  expect(hasDemoRecords(mixed)).toBe(true)
  const cleaned = stripDemoRecords(mixed)
  expect(cleaned.preparations).toEqual(userData.preparations)
  expect(hasDemoRecords(cleaned)).toBe(false)
  expect(hasUserData(cleaned)).toBe(true)
})

function setupFakePreparationDom(initialModeOpen: boolean) {
  const prevDocument = globalThis.document
  const prevOption = globalThis.Option
  const prevLocation = globalThis.location
  const listeners = new Map<string, Array<(event: { preventDefault: () => void }) => unknown>>()
  const resets = new Map<string, number>()
  const elements = new Map<string, Record<string, unknown>>()
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      const children: unknown[] = []
      elements.set(id, {
        value: '',
        checked: false,
        hidden: false,
        open: false,
        disabled: false,
        textContent: '',
        children,
        addEventListener(type: string, fn: (event: { preventDefault: () => void }) => unknown) {
          const list = listeners.get(`${id}:${type}`) || []
          list.push(fn)
          listeners.set(`${id}:${type}`, list)
        },
        reset() { resets.set(id, (resets.get(id) || 0) + 1) },
        replaceChildren(...items: unknown[]) { children.splice(0, children.length, ...items) },
        add(item: unknown) { children.push(item) },
      })
    }
    return elements.get(id)!
  }
  const mode = { open: initialModeOpen }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      getElementById: getEl,
      body: { hasAttribute: (name: string) => name === 'data-preparation-mode' && mode.open },
    },
  })
  Object.defineProperty(globalThis, 'Option', {
    configurable: true,
    value: class FakeOption { constructor(public text: string, public value = '') {} },
  })
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin: 'https://example.invalid', pathname: '/' },
  })
  return {
    getEl,
    listeners,
    resets,
    restore() {
      Object.defineProperty(globalThis, 'document', { configurable: true, value: prevDocument })
      Object.defineProperty(globalThis, 'Option', { configurable: true, value: prevOption })
      Object.defineProperty(globalThis, 'location', { configurable: true, value: prevLocation })
    },
  }
}

test('preparation.play 處理取消開片、開片錯誤與 playLoopFromA AbortError；setSettings 重繪且 resetRamp 清空 practiceOnce', async () => {
  const mainSource = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const playMatch = mainSource.match(/  play: async \(plan, full\) => \{[^]*?\n  \},/)
  const setSettingsMatch = mainSource.match(/  setSettings: plan => \{[^]*?\n  \},/)
  const resetRampMatch = mainSource.match(/function resetRamp\(\) \{[^]*?\n}\nfunction watchPractice/)
  expect(playMatch).not.toBeNull()
  expect(setSettingsMatch).not.toBeNull()
  expect(resetRampMatch).not.toBeNull()

  const plan = sample().preparations[0]
  plan.targetStartMs = 1000
  plan.targetEndMs = 4000
  plan.starterStartMs = 1000
  plan.starterEndMs = 2000

  function makeHarness(options: {
    currentVideoId?: string
    referenceDurationMs?: number
    pendingLinkId?: string | null
    hasUnsavedWork?: () => boolean
    hasNonFeedbackUnsavedWork?: () => boolean
    openImpl?: (signal: AbortSignal) => Promise<boolean | undefined>
    playLoopImpl?: (controller: AbortController) => Promise<void>
  }) {
    const els: Record<string, { textContent: string; value: string; checked: boolean; hidden: boolean }> = {
      status: { textContent: '', value: '', checked: false, hidden: false },
      'preparation-message': { textContent: '', value: '', checked: false, hidden: false },
      'practice-rate': { textContent: '', value: '1', checked: false, hidden: false },
      'practice-mirror': { textContent: '', value: '', checked: false, hidden: false },
      'practice-canvas': { textContent: '', value: '', checked: false, hidden: true },
    }
    const events: string[] = []
    const controller = new AbortController()
    const ctx = {
      active: null,
      demoActive: false,
      storageUnconfirmed: () => false,
      hasUnsavedWork: options.hasUnsavedWork ?? (() => false),
      hasNonFeedbackUnsavedWork: options.hasNonFeedbackUnsavedWork ?? (() => false),
      selfDurationMs: 0,
      camera: null,
      currentVideoId: options.currentVideoId ?? '',
      referenceDurationMs: options.referenceDurationMs ?? 0,
      pendingLinkId: options.pendingLinkId ?? null,
      practiceOnce: null,
      practiceController: null,
      looping: false,
      events,
      $: (id: string) => els[id],
      status: (msg: string) => { els.status.textContent = msg; events.push(`status:${msg}`) },
      operation: async (task: (signal: AbortSignal) => Promise<void>) => {
        try { await task(controller.signal) }
        catch (caught) {
          const err = caught instanceof Error ? caught : new Error(String(caught))
          els.status.textContent = err.name === 'AbortError' ? '已停止，原片保留。' : `${err.message} 原片仍保留，可重試。`
          events.push(`op-catch:${err.name}`)
        }
      },
      openVideoNotes: async (_id: string, signal: AbortSignal) => {
        events.push('open')
        return options.openImpl ? options.openImpl(signal) : true
      },
      stopPractice: () => { ctx.practiceOnce = null; ctx.practiceController = null; ctx.looping = false; events.push('stop') },
      playLoopFromA: async (c: AbortController) => {
        events.push('play')
        if (options.playLoopImpl) await options.playLoopImpl(c)
      },
      applyPracticeSettings: () => { events.push('apply-settings') },
      drawPractice: () => { events.push('draw-practice') },
      abortOperation: () => controller.abort(),
    }
    const playSrc = playMatch![0].replace(/,$/, '')
    const setSettingsSrc = setSettingsMatch![0].replace(/,$/, '')
    const build = new Function('ctx', `
      let { active, demoActive, storageUnconfirmed, hasUnsavedWork, hasNonFeedbackUnsavedWork, selfDurationMs, camera, currentVideoId, referenceDurationMs, pendingLinkId, practiceOnce, practiceController, looping, $, status, operation, openVideoNotes, stopPractice, playLoopFromA, applyPracticeSettings, drawPractice } = ctx;
      const document = { getElementById: id => $(id) ?? null };
      const obj = {
        ${playSrc},
        ${setSettingsSrc},
      };
      return {
        play: (...args) => obj.play(...args),
        setSettings: (...args) => obj.setSettings(...args),
      };
    `)
    return { els, events, ctx, harness: build(ctx) }
  }

  // 1. openVideoNotes 期間按停止鍵：不得啟動播放，也不得覆蓋 #status。
  const abortedCase = makeHarness({
    openImpl: async signal => {
      abortedCase.ctx.abortOperation()
      signal.throwIfAborted()
      return true
    },
  })
  await abortedCase.harness.play(plan, false)
  expect(abortedCase.els.status.textContent).toBe('已停止，原片保留。')
  expect(abortedCase.events).not.toContain('play')

  // 2. openVideoNotes 發生非取消錯誤：#status 保留原錯誤，#preparation-message 同步且不寫入「示範尚未連結」。
  const errorCase = makeHarness({
    openImpl: async () => { throw new Error('解碼失敗') },
  })
  await errorCase.harness.play(plan, false)
  expect(errorCase.els.status.textContent).toBe('解碼失敗 原片仍保留，可重試。')
  expect(errorCase.els['preparation-message'].textContent).toBe('解碼失敗 原片仍保留，可重試。')
  expect(errorCase.events).not.toContain('play')

  // 3. openVideoNotes 成功回傳但缺少媒體（pendingLinkId 有值）：仍提示尚未連結。
  const missingMediaCase = makeHarness({
    pendingLinkId: plan.videoId,
    openImpl: async () => true,
  })
  await expect(missingMediaCase.harness.play(plan, false)).rejects.toThrow('示範尚未連結')

  // 4. playLoopFromA 擲出 AbortError：停止練習並靜默返回，不外拋原始 AbortError 訊息。
  const loopAbortCase = makeHarness({
    currentVideoId: plan.videoId,
    referenceDurationMs: 10000,
    playLoopImpl: async () => { throw new DOMException('The operation was aborted.', 'AbortError') },
  })
  await expect(loopAbortCase.harness.play(plan, false)).resolves.toBeUndefined()
  expect(loopAbortCase.events).toEqual(['stop', 'play', 'stop'])
  expect(loopAbortCase.els.status.textContent).toBe('')

  // 5. setSettings 在未忙碌狀態套用鏡像時會呼叫 drawPractice 重繪暫停畫面。
  loopAbortCase.events.length = 0
  loopAbortCase.harness.setSettings({ rate: 0.75, mirror: true })
  expect(loopAbortCase.events).toEqual(['apply-settings', 'draw-practice'])

  // 6. resetRamp 必須清除殘留 practiceOnce。
  const resetSrc = resetRampMatch![0].replace(/\nfunction watchPractice$/, '')
  const rampRef: { practiceOnce: { a: number; b: number } | null } = { practiceOnce: { a: 1, b: 2 } }
  const runReset = new Function('ctx', `
    let { active, looping, practiceStarting, clearPracticeWatch, stopRampCueAudio, voiceCue, audio, rampRestClock, rampAdvancing, rampNeedsRewind, practiceController, practiceSeek, reference, $, readRampInput, createTempoRampState, rampState, applyPracticeSettings, renderRampPlan, renderRampUI, updateStopControl } = ctx;
    let practiceOnce = ctx.state.practiceOnce;
    ${resetSrc}
    return () => { resetRamp(); ctx.state.practiceOnce = practiceOnce; };
  `)
  const el = { textContent: '' }
  runReset({
    state: rampRef,
    active: null,
    looping: true,
    practiceStarting: false,
    clearPracticeWatch: () => {},
    stopRampCueAudio: () => {},
    voiceCue: { cancel: () => {} },
    audio: undefined,
    rampRestClock: null,
    rampAdvancing: false,
    rampNeedsRewind: false,
    practiceController: null,
    practiceSeek: null,
    reference: { pause: () => {} },
    $: () => el,
    readRampInput: () => { throw new Error('skip') },
    createTempoRampState: () => null,
    rampState: null,
    applyPracticeSettings: () => {},
    renderRampPlan: () => {},
    renderRampUI: () => {},
    updateStopControl: () => {},
  })()
  expect(rampRef.practiceOnce).toBeNull()
})

test('preparation-ui 失敗同步訊息、忽略播放 AbortError，且刪除最後一份準備時清除 feedbackDirty', async () => {
  const dom = setupFakePreparationDom(true)
  try {
    const data = sample()
    const statusLog: string[] = []
    const operatedErrors: unknown[] = []
    let saveError: Error | null = null
    let playImpl: () => Promise<void> = async () => {}
    const ui = createPreparationUI({
      data: () => data,
      currentVideo: () => data.videos[0].id,
      duration: () => 20000,
      position: () => 0,
      range: () => ({ a: 0, b: 2 }),
      setSettings: () => {},
      settings: () => ({ rate: 1, mirror: false }),
      save: async () => { if (saveError) throw saveError },
      operate: async (task: (signal?: AbortSignal) => Promise<void>) => {
        try { await task() }
        catch (err) { operatedErrors.push(err) }
      },
      busy: () => false,
      status: (text: string) => statusLog.push(text),
      focus: () => {},
      stop: () => {},
      play: async () => { await playImpl() },
    })
    ui.render()
    dom.getEl('preparation-message').textContent = '上次成功訊息'

    // run(task) 擲出錯誤時應覆蓋舊成功訊息並往外丟給 operate。
    saveError = new Error('保存失敗')
    await dom.listeners.get('preparation-begin:click')![0]({ preventDefault: () => {} })
    await Promise.resolve()
    expect(dom.getEl('preparation-message').textContent).toBe('保存失敗')
    expect(operatedErrors).toHaveLength(1)

    // play 擲出 AbortError 時不得把原始英文訊息寫入提示列。
    data.preparations[0].phase = 'ready'
    data.preparations[0].context = 'home'
    data.preparations[0].step = preparationSteps.home.length
    ui.render()
    dom.getEl('preparation-message').textContent = '保留原訊息'
    statusLog.length = 0
    playImpl = async () => { throw new DOMException('The operation was aborted.', 'AbortError') }
    await dom.listeners.get('preparation-watch:click')![0]({ preventDefault: () => {} })
    expect(dom.getEl('preparation-message').textContent).toBe('保留原訊息')
    expect(statusLog).toEqual([])

    // 編輯回饋讓 dirty() 為 true，刪除唯一準備後應重置表單並解除 dirty 鎖。
    dom.listeners.get('preparation-feedback:input')![0]({ preventDefault: () => {} })
    expect(ui.dirty()).toBe(true)
    expect(ui.formDirty()).toBe(false)
    const resetsBefore = dom.resets.get('preparation-feedback') || 0
    data.preparations.splice(0, data.preparations.length)
    ui.render()
    expect(ui.dirty()).toBe(false)
    expect(ui.formDirty()).toBe(false)
    expect(dom.resets.get('preparation-feedback')).toBe(resetsBefore + 1)
  } finally {
    dom.restore()
  }
})

test('僅回饋草稿未存時可重播同一支已連結示範片，但切片或目標草稿未存仍阻擋', async () => {
  const mainSource = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const playMatch = mainSource.match(/  play: async \(plan, full\) => \{[^]*?\n  \},/)
  const hasUnsavedMatch = mainSource.match(/function hasUnsavedWork\(\) \{[^]*?\n\}/)
  const hasNonFeedbackMatch = mainSource.match(/function hasNonFeedbackUnsavedWork\(\) \{[^]*?\n\}/)
  expect(playMatch).not.toBeNull()
  expect(hasUnsavedMatch).not.toBeNull()
  expect(hasNonFeedbackMatch).not.toBeNull()

  const dom = setupFakePreparationDom(true)
  try {
    const data = sample()
    const plan = data.preparations[0]
    plan.context = 'home'
    plan.step = preparationSteps.home.length
    plan.phase = 'ready'
    const ui = createPreparationUI({
      data: () => data,
      currentVideo: () => plan.videoId,
      duration: () => 20000,
      position: () => 0,
      range: () => ({ a: 0, b: 2 }),
      setSettings: () => {},
      settings: () => ({ rate: 1, mirror: false }),
      save: async () => {},
      operate: async (task: (signal?: AbortSignal) => Promise<void>) => task(),
      busy: () => false,
      status: () => {},
      focus: () => {},
      stop: () => {},
      play: async () => {},
    })
    ui.render()
    dom.getEl('preparation-note').value = '重看前先記一半'
    dom.listeners.get('preparation-feedback:input')![0]({ preventDefault: () => {} })
    expect(ui.dirty()).toBe(true)
    expect(ui.formDirty()).toBe(false)

    const playSrc = playMatch![0].replace(/,$/, '')
    const runPlay = (overrides: { currentVideoId?: string; referenceDurationMs?: number; pendingLinkId?: string | null }) => {
      const events: string[] = []
      const els: Record<string, { hidden: boolean; open: boolean; value: string; textContent: string }> = {
        status: { hidden: false, open: false, value: '', textContent: '' },
        'preparation-message': { hidden: false, open: false, value: '', textContent: '' },
        'video-title': { hidden: false, open: false, value: data.videos[0].title, textContent: '' },
      }
      const fallback = { hidden: true, open: false, value: '', textContent: '' }
      const fn = new Function('ctx', `
        let { state, currentVideoId, referenceDurationMs, pendingLinkId, active, demoActive, storageUnconfirmed, cloud, preparation, beatDirty, moveDirty, selfDurationMs, camera, practiceOnce, practiceController, looping, $, status, operation, openVideoNotes, stopPractice, playLoopFromA } = ctx;
        const document = { getElementById: id => $(id) ?? null };
        ${hasUnsavedMatch![0]}
        ${hasNonFeedbackMatch![0]}
        const obj = { ${playSrc} };
        return (...args) => obj.play(...args);
      `)
      const play = fn({
        state: { data },
        currentVideoId: overrides.currentVideoId ?? plan.videoId,
        referenceDurationMs: overrides.referenceDurationMs ?? 20000,
        pendingLinkId: overrides.pendingLinkId ?? null,
        active: null,
        demoActive: false,
        storageUnconfirmed: () => false,
        cloud: { busy: () => false },
        preparation: ui,
        beatDirty: false,
        moveDirty: false,
        selfDurationMs: 0,
        camera: null,
        practiceOnce: null,
        practiceController: null,
        looping: false,
        $: (id: string) => els[id] ?? fallback,
        status: (msg: string) => { els.status.textContent = msg; events.push(`status:${msg}`) },
        operation: async (task: (signal: AbortSignal) => Promise<void>) => task(new AbortController().signal),
        openVideoNotes: async () => { events.push('open'); return true },
        stopPractice: () => { events.push('stop') },
        playLoopFromA: async () => { events.push('play') },
      })
      return { events, execute: () => play(plan, false) }
    }

    // 1. 同一支已連結示範片且僅回饋未存：放行重播並保留回饋草稿。
    const sameVideo = runPlay({})
    await expect(sameVideo.execute()).resolves.toBeUndefined()
    expect(sameVideo.events).toContain('play')
    expect(dom.getEl('preparation-note').value).toBe('重看前先記一半')
    expect(ui.dirty()).toBe(true)

    // 2. 切到其他影片或尚未連結原片且回饋未存：仍必須阻擋。
    await expect(runPlay({ currentVideoId: crypto.randomUUID() }).execute()).rejects.toThrow('請先保存或取消目前草稿')
    await expect(runPlay({ pendingLinkId: plan.videoId }).execute()).rejects.toThrow('請先保存或取消目前草稿')
    await expect(runPlay({ referenceDurationMs: 0 }).execute()).rejects.toThrow('請先保存或取消目前草稿')

    // 3. 目標表單草稿未存：即使同一支影片也必須阻擋。
    dom.listeners.get('preparation-form:input')![0]({ preventDefault: () => {} })
    expect(ui.formDirty()).toBe(true)
    await expect(runPlay({}).execute()).rejects.toThrow('請先保存或取消目前草稿')
  } finally {
    dom.restore()
  }
})

test('比較畫面按準備練舞：相機中擋下、取消確認保留比較、確認後非破壞性卸載並保留下載與紀錄', () => {
  const mainSource = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const clickMatch = mainSource.match(/document\.getElementById\('open-preparation'\)\?\.addEventListener\('click', \(\) => \{[^]*?\n\}\);/)
  expect(clickMatch).not.toBeNull()

  function makeReturnHarness(options: { camera?: object | null; selfDurationMs?: number; pendingTakeId?: string | null; confirmResult?: boolean; initialOpen?: boolean }) {
    const events: string[] = []
    const attrs = new Set<string>(options.initialOpen ? ['data-preparation-mode'] : [])
    const els: Record<string, { hidden: boolean; value: string }> = {
      'confirm-take': { hidden: false, value: '' },
      offset: { hidden: false, value: '1.5' },
    }
    const revoked: string[] = []
    const urls = new Map<string, string>([
      ['self', 'blob:self'],
      ['take-download', 'blob:take-download'],
      ['output-download', 'blob:output-download'],
    ])
    const savedTakes = ['take-1']
    const drafts = { note: '未存準備草稿' }
    let handler: (() => void) | null = null
    const ctx = {
      demoActive: false,
      active: null,
      camera: options.camera ?? null,
      selfDurationMs: options.selfDurationMs ?? 0,
      pendingTakeId: options.pendingTakeId ?? null,
      takeBlob: options.selfDurationMs ? {} : null,
      activeTakeId: options.selfDurationMs ? 'take-1' : null,
      urls,
      els,
      events,
      savedTakes,
      drafts,
      self: {
        pause: () => events.push('self.pause'),
        removeAttribute: (name: string) => events.push(`self.removeAttribute:${name}`),
        load: () => events.push('self.load'),
      },
      URL: { revokeObjectURL: (url: string) => revoked.push(url) },
      document: {
        body: { hasAttribute: (name: string) => attrs.has(name) },
        getElementById: (id: string) => id === 'open-preparation' ? { addEventListener: (_type: string, fn: () => void) => { handler = fn } } : null,
      },
      storageUnconfirmed: () => false,
      status: (msg: string) => events.push(`status:${msg}`),
      confirm: (msg: string) => { events.push(`confirm:${msg}`); return options.confirmResult ?? false },
      $: (id: string) => els[id],
      resetComparisonScrub: () => events.push('resetComparisonScrub'),
      clearAutoSyncUndo: (reset: boolean) => events.push(`clearAutoSyncUndo:${reset}`),
      stopPractice: () => events.push('stopPractice'),
      setPreparationMode: (open: boolean) => {
        if (open) attrs.add('data-preparation-mode')
        else attrs.delete('data-preparation-mode')
        events.push(`setPreparationMode:${open}`)
      },
      updateControls: () => events.push('updateControls'),
    }
    const build = new Function('ctx', `
      let { demoActive, active, camera, selfDurationMs, pendingTakeId, takeBlob, activeTakeId, urls, self, URL, document, storageUnconfirmed, status, confirm, $, resetComparisonScrub, clearAutoSyncUndo, stopPractice, setPreparationMode, updateControls } = ctx;
      ${clickMatch![0]}
      return {
        snapshot: () => ({ selfDurationMs, takeBlob, activeTakeId, pendingTakeId, inMode: document.body.hasAttribute('data-preparation-mode') }),
      };
    `)
    const api = build(ctx)
    return { handler: () => handler?.(), events, revoked, urls, els, savedTakes, drafts, snapshot: api.snapshot }
  }

  // 1. 相機開啟中仍直接擋下，不跳確認框也不卸載右側播放器。
  const cameraCase = makeReturnHarness({ camera: { active: true }, selfDurationMs: 5000 })
  cameraCase.handler()
  expect(cameraCase.events.some(e => e.startsWith('confirm:'))).toBe(false)
  expect(cameraCase.snapshot().selfDurationMs).toBe(5000)
  expect(cameraCase.snapshot().inMode).toBe(false)

  // 2. 取消確認：保留目前雙片比較畫面與所有狀態。
  const declined = makeReturnHarness({ selfDurationMs: 5000, confirmResult: false })
  declined.handler()
  expect(declined.events).toContain('status:已保留目前雙片比較畫面。')
  expect(declined.snapshot().selfDurationMs).toBe(5000)
  expect(declined.snapshot().inMode).toBe(false)
  expect(declined.revoked).toEqual([])

  // 3. 確認返回：僅卸載 self 播放器與 URL，保留下載救援連結、已存練習段與草稿。
  const accepted = makeReturnHarness({ selfDurationMs: 5000, confirmResult: true })
  accepted.handler()
  expect(accepted.snapshot()).toEqual({ selfDurationMs: 0, takeBlob: null, activeTakeId: null, pendingTakeId: null, inMode: true })
  expect(accepted.els['confirm-take'].hidden).toBe(true)
  expect(accepted.els.offset.value).toBe('0')
  expect(accepted.revoked).toEqual(['blob:self'])
  expect(accepted.urls.has('self')).toBe(false)
  expect(accepted.urls.get('take-download')).toBe('blob:take-download')
  expect(accepted.urls.get('output-download')).toBe('blob:output-download')
  expect(accepted.savedTakes).toEqual(['take-1'])
  expect(accepted.drafts.note).toBe('未存準備草稿')
  expect(accepted.events).toEqual([
    'confirm:結束目前雙片比較畫面並回到單支示範準備？（已保存的練習段、下載連結與未存準備草稿都會保留）',
    'self.pause',
    'self.removeAttribute:src',
    'self.load',
    'resetComparisonScrub',
    'clearAutoSyncUndo:true',
    'stopPractice',
    'setPreparationMode:true',
    'updateControls',
    'status:已回到單支示範準備；先前保存的練習段與草稿仍保留。',
  ])

  // 4. 即使 selfDurationMs 為 0，只要仍有 pendingTakeId 也走相同的確認與清理流程。
  const pendingCase = makeReturnHarness({ selfDurationMs: 0, pendingTakeId: 'take-pending', confirmResult: true })
  pendingCase.handler()
  expect(pendingCase.snapshot().pendingTakeId).toBeNull()
  expect(pendingCase.snapshot().inMode).toBe(true)
})

test('ready 狀態有未存回饋時阻擋重選情境，且缺片重連預覽期間仍綁定原待連結影片', async () => {
  const dom = setupFakePreparationDom(true)
  try {
    const data = sample()
    const videoA = data.videos[0].id
    const videoB = crypto.randomUUID()
    data.preparations[0].phase = 'ready'
    data.preparations[0].context = 'home'
    data.preparations[0].step = preparationSteps.home.length
    let currentVideoId: string | null = videoA
    let pendingLinkId: string | null = null
    let saveCalls = 0
    const focusedEls: unknown[] = []
    const ui = createPreparationUI({
      data: () => data,
      currentVideo: () => currentVideoId,
      pendingVideo: () => pendingLinkId,
      duration: () => 20000,
      position: () => 0,
      range: () => ({ a: 0, b: 2 }),
      setSettings: () => {},
      settings: () => ({ rate: 1, mirror: false }),
      save: async (change: (lib: typeof data) => void) => { saveCalls++; change(data) },
      operate: async (task: (signal?: AbortSignal) => Promise<void>) => {
        try { await task() }
        catch { /* 模擬外層 operation 攔截例外並交由 run() 同步訊息 */ }
      },
      busy: () => false,
      status: () => {},
      focus: (el: any) => { focusedEls.push(el) },
      stop: () => {},
      play: async () => {},
    })
    ui.render()

    // 1. ready 狀態編輯回饋後按「確認情境」必須擋下並維持 ready 與可見清除鈕。
    dom.listeners.get('preparation-feedback:input')![0]({ preventDefault: () => {} })
    await dom.listeners.get('preparation-begin:click')![0]({ preventDefault: () => {} })
    await Promise.resolve()
    expect(saveCalls).toBe(0)
    expect(data.preparations[0].phase).toBe('ready')
    expect(dom.getEl('preparation-ready').hidden).toBe(false)
    expect(dom.getEl('preparation-message').textContent).toContain('請先保存或清除未存回饋，再重新確認情境')
    expect(focusedEls.at(-1)).toBe(dom.getEl('preparation-danced'))
    expect(ui.dirty()).toBe(true)

    // 清除未存回饋後再按「確認情境」即可正常回到 preparing。
    dom.listeners.get('preparation-cancel-feedback:click')![0]({ preventDefault: () => {} })
    await dom.listeners.get('preparation-begin:click')![0]({ preventDefault: () => {} })
    await Promise.resolve()
    expect(saveCalls).toBe(1)
    expect(data.preparations[0].phase).toBe('preparing')

    // 2. 缺片重連預覽期間 currentVideoId=null、pendingLinkId=videoA：草稿仍須綁定 videoA。
    currentVideoId = null
    pendingLinkId = videoA
    dom.getEl('preparation-name').value = '重連預覽目標'
    dom.getEl('preparation-reason').value = '先綁定原影片'
    dom.getEl('target-start').value = '0'
    dom.getEl('target-end').value = '5'
    dom.getEl('starter-start').value = '0'
    dom.getEl('starter-end').value = '2'
    dom.listeners.get('preparation-form:input')![0]({ preventDefault: () => {} })
    expect(ui.formVideo()).toBe(videoA)

    await dom.listeners.get('preparation-form:submit')![0]({ preventDefault: () => {} })
    await Promise.resolve()
    expect(saveCalls).toBe(1)
    expect(dom.getEl('preparation-message').textContent).toContain('確認連結到這份筆記')

    // 若切到 videoB 且清除 pendingLinkId，送出時必須拒絕誤存到另一支影片。
    pendingLinkId = null
    currentVideoId = videoB
    await dom.listeners.get('preparation-form:submit')![0]({ preventDefault: () => {} })
    await Promise.resolve()
    expect(saveCalls).toBe(1)
    expect(dom.getEl('preparation-message').textContent).toContain('這份目標草稿屬於另一支影片')
  } finally {
    dom.restore()
  }
})
