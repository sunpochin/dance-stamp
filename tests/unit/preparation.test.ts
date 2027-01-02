/* 檔案用途：驗證本人選段、準備與回報的保存及信任邊界。所在層：純資料回歸。主要關聯：preparation.js、library.js、DATA_FORMAT.md。 */
import { readFileSync } from 'node:fs'
import { expect, test } from 'bun:test'
import { newLibrary, validateBackup, parseBackup, migrateLibrary, planBackupImport, planDeletion, createShare } from '../../web/library.js'
import { DEMO_IDS, hasDemoRecords, hasUserData, stripDemoRecords } from '../../web/demo-synth.js'
import { preparationSteps, nextPreparation } from '../../web/preparation.js'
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
    p => { p.starterEndMs = 6.2 }, p => { p.videoId = crypto.randomUUID() }, p => { p.phase = 'preparing'; p.context = 'home'; p.step = 3 }, p => { p.rate = NaN }, p => { p.context = 'unknown' }, p => { p.step = 9 }, p => { p.place = 'a'.repeat(201) }, p => { p.revision = 0 },
  ]) { const bad = structuredClone(data); change(bad.preparations[0]); expect(() => validateBackup(bad)).toThrow() }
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
