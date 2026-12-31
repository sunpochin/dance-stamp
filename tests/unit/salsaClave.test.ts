/* 檔案用途：驗證 Son Clave 時間表、On1／On2 燈號語意、微弱拍點引導與可及性屬性。所在層：純邏輯與靜態介面回歸。主要關聯：web/beats.js、web/metronome.html、web/metronome.js、web/index.html、#19、#303。 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import {
  SON_CLAVE_SLOTS,
  beatGuideNextEvent,
  claveHitsForPattern,
  claveSchedule,
  salsaBeatMeta,
  scheduleClaveHit,
  scheduleGuideBeat,
} from '../../web/beats.js'

interface SyntheticOscillator {
  type: OscillatorType
  frequency: { value: number }
  starts: number[]
  stops: (number | undefined)[]
  disconnected: boolean
  target: unknown
  onended: ((ev: unknown) => unknown) | null
  connect: (target: unknown) => unknown
  start: (at: number) => void
  stop: (at?: number) => void
  disconnect: () => void
}
interface SyntheticGain {
  values: [number, number][]
  target: unknown
  disconnected: boolean
  gain: {
    setValueAtTime: (value: number, at: number) => void
    linearRampToValueAtTime: (value: number, at: number) => void
  }
  connect: (target: unknown) => unknown
  disconnect: () => void
}
function createSyntheticAudio() {
  const destination = { kind: 'monitor-destination' }
  const oscillators: SyntheticOscillator[] = []
  const gains: SyntheticGain[] = []
  const audio = {
    destination,
    createOscillator() {
      const node: SyntheticOscillator = {
        type: 'sine',
        frequency: { value: 0 },
        starts: [],
        stops: [],
        disconnected: false,
        target: undefined,
        onended: null,
        connect(target) {
          node.target = target
          return target
        },
        start(at) {
          node.starts.push(at)
        },
        stop(at) {
          node.stops.push(at)
          if (at === undefined) throw new Error('synthetic already stopped')
        },
        disconnect() {
          node.disconnected = true
        },
      }
      oscillators.push(node)
      return node
    },
    createGain() {
      const node: SyntheticGain = {
        values: [],
        target: undefined,
        disconnected: false,
        gain: {
          setValueAtTime(value, at) {
            node.values.push([value, at])
          },
          linearRampToValueAtTime(value, at) {
            node.values.push([value, at])
          },
        },
        connect(target) {
          node.target = target
          return target
        },
        disconnect() {
          node.disconnected = true
        },
      }
      gains.push(node)
      return node
    },
  }
  // 透過 GuideAudioContext 最小排程介面直接對齊型別，避免在測試中使用強制型別斷言。
  return { audio, destination, oscillators, gains }
}

test('2-3 與 3-2 Son Clave 槽位、拍號標籤與多循環時間表精確一致', () => {
  expect(SON_CLAVE_SLOTS['2-3']).toEqual([2, 4, 8, 11, 14])
  expect(SON_CLAVE_SLOTS['3-2']).toEqual([0, 3, 6, 10, 12])
  expect(claveHitsForPattern('none')).toEqual([])
  expect(claveHitsForPattern('2-3').map(hit => hit.label)).toEqual(['2', '3', '5', '6&', '8'])
  expect(claveHitsForPattern('3-2').map(hit => hit.label)).toEqual(['1', '2&', '4', '6', '7'])

  // 120 BPM 下每拍 0.5 秒、每個八分音符槽位 0.25 秒。
  const twoThree = claveSchedule('2-3', 120, 10, 2, 1)
  expect(twoThree).toHaveLength(10)
  expect(twoThree.slice(0, 5).map(event => event.at)).toEqual([10.5, 11, 12, 12.75, 13.5])
  expect(twoThree.slice(5).map(event => event.at)).toEqual([14.5, 15, 16, 16.75, 17.5])
  expect(twoThree[0].isFirstHit).toBe(true)
  expect(twoThree[1].isFirstHit).toBe(false)
  expect(twoThree[5].cycle).toBe(2)

  // 0.5× 慢速時所有間隔加倍，但拍點槽位與 upbeat 標示不變。
  const threeTwoSlow = claveSchedule('3-2', 120, 1, 1, 0.5)
  expect(threeTwoSlow.map(event => event.at)).toEqual([1, 2.5, 4, 6, 7])
  expect(threeTwoSlow.map(event => event.upbeat)).toEqual([false, true, false, false, false])

  // 非法參數必須拒絕，不能靜默算出錯拍。
  expect(() => Reflect.apply(claveHitsForPattern, null, ['4-4'])).toThrow()
  expect(() => claveSchedule('2-3', 19.9, 0)).toThrow()
  expect(() => claveSchedule('2-3', 300.1, 0)).toThrow()
  expect(() => claveSchedule('2-3', 120, NaN)).toThrow()
  expect(() => claveSchedule('2-3', 120, 0, 0)).toThrow()
  expect(() => claveSchedule('2-3', 120, 0, 1, 0)).toThrow()
})

test('On1 與 On2 重拍明確標示並將第 4、8 拍區分為休止拍', () => {
  const on1 = Array.from({ length: 8 }, (_, index) => salsaBeatMeta(index + 1, 'on1', 8))
  expect(on1.map(item => item.label)).toEqual(['1', '2', '3', '(4)', '5', '6', '7', '(8)'])
  expect(on1.map(item => item.role)).toEqual(['break', 'step', 'step', 'rest', 'break', 'step', 'step', 'rest'])
  expect(on1.filter(item => item.isRest).map(item => item.beat)).toEqual([4, 8])
  expect(on1.filter(item => item.isBreak).map(item => item.beat)).toEqual([1, 5])
  expect(on1[0].ariaLabel).toContain('On1 重拍')
  expect(on1[3].ariaLabel).toContain('休止拍')
  expect(on1[7].ariaLabel).toContain('休止拍')

  const on2 = Array.from({ length: 8 }, (_, index) => salsaBeatMeta(index + 1, 'on2', 8))
  expect(on2.map(item => item.label)).toEqual(['1', '2', '3', '(4)', '5', '6', '7', '(8)'])
  expect(on2.map(item => item.role)).toEqual(['step', 'break', 'step', 'rest', 'step', 'break', 'step', 'rest'])
  expect(on2.filter(item => item.isRest).map(item => item.beat)).toEqual([4, 8])
  expect(on2.filter(item => item.isBreak).map(item => item.beat)).toEqual([2, 6])
  expect(on2[1].ariaLabel).toContain('On2 重拍')
  expect(on2[5].ariaLabel).toContain('On2 重拍')

  // 標準 4 拍循環只強調第 1 拍，不誤標第 4 拍為休止拍。
  const fourFour = Array.from({ length: 4 }, (_, index) => salsaBeatMeta(index + 1, 'standard', 4))
  expect(fourFour.map(item => item.role)).toEqual(['accent', 'beat', 'beat', 'beat'])
  expect(fourFour[3].isRest).toBe(false)

  expect(() => salsaBeatMeta(0, 'on1', 8)).toThrow()
  expect(() => salsaBeatMeta(9, 'on2', 8)).toThrow()
  expect(() => salsaBeatMeta(1, 'standard', 0)).toThrow()
})

test('微弱拍點引導排程對齊第一拍、播放速度且不重複觸發', () => {
  const grid = { bpm: 120, firstBeatMs: 1250, countInBeats: 8 }
  expect(beatGuideNextEvent(undefined, 1000, 1)).toBeNull()
  expect(beatGuideNextEvent(grid, -1, 1)).toBeNull()
  expect(beatGuideNextEvent(grid, 1000, 0)).toBeNull()

  // 第一拍前對準第 1 拍，0.5× 慢速時等待秒數加倍。
  const before = beatGuideNextEvent(grid, 1000, 0.5, -1, 'on1')
  expect(before?.index).toBe(0)
  expect(before?.beat).toBe(1)
  expect(before?.delaySeconds).toBeCloseTo(0.5, 6)
  expect(before?.meta.isBreak).toBe(true)

  // 已排過第 1 拍後，同一位置只會排下一拍（第 2 拍）。
  const second = beatGuideNextEvent(grid, 1000, 0.5, 0, 'on1')
  expect(second?.index).toBe(1)
  expect(second?.beat).toBe(2)
  expect(second?.delaySeconds).toBeCloseTo(1.5, 6)

  // 剛越過第 4 拍起點 10ms 內且尚未排過時補播當拍休止拍提示。
  const atRest = beatGuideNextEvent(grid, 2760, 1, 2, 'on1')
  expect(atRest?.index).toBe(3)
  expect(atRest?.beat).toBe(4)
  expect(atRest?.meta.isRest).toBe(true)
  expect(atRest?.delaySeconds).toBe(0)

  // 越過超過 15ms 後改排下一拍（第 5 拍）。
  const afterRest = beatGuideNextEvent(grid, 2800, 1, 2, 'on1')
  expect(afterRest?.index).toBe(4)
  expect(afterRest?.beat).toBe(5)

  // 邊界：剛好落在第一拍、剛好 15ms 內、同拍已排過、以及第一拍前已排過第 0 拍。
  const exactStart = beatGuideNextEvent(grid, 1250, 1, -1, 'on1')
  expect(exactStart?.index).toBe(0)
  expect(exactStart?.delaySeconds).toBe(0)
  const exact15ms = beatGuideNextEvent(grid, 2765, 1, 2, 'on1')
  expect(exact15ms?.index).toBe(3)
  expect(exact15ms?.delaySeconds).toBe(0)
  const alreadyScheduledInWindow = beatGuideNextEvent(grid, 2760, 1, 3, 'on1')
  expect(alreadyScheduledInWindow?.index).toBe(4)
  const beforeWithLast = beatGuideNextEvent(grid, 1000, 1, 0, 'on1')
  expect(beforeWithLast?.index).toBe(1)
  expect(beforeWithLast?.delaySeconds).toBeCloseTo(0.75, 6)
})

test('Clave 合成音與微弱引導音只接監聽端且可重複安全釋放', () => {
  const clave = createSyntheticAudio()
  const stopClave = scheduleClaveHit(clave.audio, 5, { level: 0.14, accent: true })
  expect(clave.oscillators).toHaveLength(2)
  expect(clave.oscillators.map(node => node.type)).toEqual(['sine', 'triangle'])
  expect(clave.oscillators.every(node => node.starts[0] === 5)).toBe(true)
  expect(clave.gains.every(node => node.target === clave.destination)).toBe(true)
  stopClave()
  stopClave()
  expect(clave.oscillators.every(node => node.disconnected)).toBe(true)
  expect(clave.gains.every(node => node.disconnected)).toBe(true)

  const guide = createSyntheticAudio()
  const stopStrong = scheduleGuideBeat(guide.audio, 2, salsaBeatMeta(1, 'on1', 8), 0.06)
  const stopRest = scheduleGuideBeat(guide.audio, 3.5, salsaBeatMeta(4, 'on1', 8), 0.06)
  expect(guide.gains[0].target).toBe(guide.destination)
  expect(guide.gains[1].target).toBe(guide.destination)
  // 休止拍峰值應明顯低於重拍，避免干擾原曲節奏。
  expect(guide.gains[1].values[1][0]).toBeLessThan(guide.gains[0].values[1][0] * 0.5)
  stopStrong()
  stopRest()
  expect(guide.oscillators.every(node => node.disconnected)).toBe(true)
  expect(guide.gains.every(node => node.disconnected)).toBe(true)
})

test('節拍器與主練習畫面的新增控制具備可及性屬性且預設關閉微弱拍點引導', () => {
  const metronomeHtml = readFileSync(new URL('../../web/metronome.html', import.meta.url), 'utf8')
  const indexHtml = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8')

  expect(metronomeHtml).toContain('<fieldset class="indicator-group"><legend id="beat-dots-legend" class="sr-only">八拍視覺燈號</legend><ol id="beat-dots" class="beat-dots"></ol></fieldset>')
  expect(metronomeHtml).not.toContain('id="beat-dots" class="beat-dots" aria-hidden="true"')
  expect(metronomeHtml).toContain('<fieldset id="clave-panel" class="indicator-group" hidden><legend id="clave-panel-legend" class="sr-only">Son Clave 兩小節八分音符槽位</legend><ol id="clave-grid" class="clave-grid"></ol></fieldset>')
  expect(metronomeHtml).toContain('<fieldset class="control-group"><legend id="accent-label" class="group-label">重拍模式（On1／On2）</legend>')
  expect(metronomeHtml).toContain('data-accent-mode="on1" aria-pressed="false"')
  expect(metronomeHtml).toContain('data-accent-mode="on2" aria-pressed="false"')
  expect(metronomeHtml).toContain('<fieldset class="control-group"><legend id="clave-label" class="group-label">Son Clave 節奏型</legend>')
  expect(metronomeHtml).toContain('data-clave-pattern="2-3" aria-pressed="false"')
  expect(metronomeHtml).toContain('data-clave-pattern="3-2" aria-pressed="false"')
  expect(metronomeHtml).toContain('id="clave-only" type="checkbox" disabled')
  expect(metronomeHtml).toContain('id="rhythm-status" class="hint" role="status"')

  expect(indexHtml).toContain('id="beat-guide" type="checkbox" switch aria-describedby="beat-guide-status"')
  expect(indexHtml).not.toMatch(/id="beat-guide"[^>]*checked/)
  expect(indexHtml).toContain('id="beat-guide-status" class="hint" role="status"')

  const metronomeJs = readFileSync(new URL('../../web/metronome.js', import.meta.url), 'utf8')
  expect(metronomeJs).toContain("document.createElement('li')")
  expect(metronomeJs).not.toContain("setAttribute('aria-label'")
})

test('main.js 微弱拍點引導控制器於拒絕、暫停、中斷與儲存未確認狀態下皆維持一致', async () => {
  const mainJs = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  const startMarker = 'function beatGuideBlocked() {'
  const endMarker = 'function stopPractice() {'
  const start = mainJs.indexOf(startMarker)
  const end = mainJs.indexOf(endMarker)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  const snippet = mainJs.slice(start, end)

  const createHarness = (opts: { rejectResume?: boolean, initialState?: AudioContextState } = {}) => {
    const elements: Record<string, { checked: boolean, textContent: string }> = {
      'beat-guide': { checked: true, textContent: '' },
      'beat-guide-status': { checked: false, textContent: '' },
    }
    const created: {
      state: AudioContextState
      currentTime: number
      resumeCalls: number
      suspendCalls: number
      closeCalls: number
      resume: () => Promise<void>
      suspend: () => Promise<void>
      close: () => Promise<void>
    }[] = []
    let intervalCount = 0
    let clearedIntervals = 0
    let scheduledCues = 0
    let unconfirmed = false
    let hasGrid = true
    const reference = { paused: false, seeking: false, playbackRate: 1, currentTime: 0 }
    class FakeAudioContext {
      state: AudioContextState = opts.initialState ?? 'suspended'
      currentTime = 0
      resumeCalls = 0
      suspendCalls = 0
      closeCalls = 0
      constructor() {
        created.push(this)
      }
      resume() {
        this.resumeCalls++
        if (opts.rejectResume) return Promise.reject(new Error('autoplay blocked'))
        this.state = 'running'
        return Promise.resolve()
      }
      suspend() {
        this.suspendCalls++
        this.state = 'suspended'
        return Promise.resolve()
      }
      close() {
        this.closeCalls++
        this.state = 'closed'
        return Promise.resolve()
      }
    }
    const context = {
      state: true,
      referenceDurationMs: 10_000,
      active: null,
      document: { hidden: false },
      reference,
      beatGuideAudio: undefined,
      beatGuideTimer: 0,
      beatGuideLastIndex: -1,
      beatGuideToken: 0,
      beatGuideWaiting: false,
      beatGuideStops: new Set<() => void>(),
      currentVideo: () => (hasGrid ? { beatGrid: { bpm: 120, firstBeatMs: 0, countInBeats: 4 } } : undefined),
      storageUnconfirmed: () => unconfirmed,
      $: (id: string) => elements[id],
      beatGuideNextEvent,
      scheduleGuideBeat: () => { scheduledCues++; return () => {} },
      clearInterval: () => { clearedIntervals++ },
      window: {
        setInterval: () => { intervalCount++; return intervalCount },
        setTimeout: () => 0,
      },
      AudioContext: FakeAudioContext,
    }
    vm.createContext(context)
    vm.runInContext(
      `${snippet}\nglobalThis.api = { warmBeatGuideAudio, startBeatGuide, scheduleBeatGuideTick, stopBeatGuide, refreshBeatGuideStatus, resetBeatGuideSchedule };`,
      context,
    )
    const getApi = (): {
      warmBeatGuideAudio: () => void
      startBeatGuide: () => Promise<void>
      scheduleBeatGuideTick: (ctx: unknown) => boolean
      stopBeatGuide: (opts?: { close?: boolean, message?: string }) => void
      refreshBeatGuideStatus: (message?: string) => void
      resetBeatGuideSchedule: () => void
    } => vm.runInContext('globalThis.api', context)
    return {
      api: getApi(),
      elements,
      created,
      reference,
      getIntervals: () => intervalCount,
      getCleared: () => clearedIntervals,
      getScheduledCues: () => scheduledCues,
      setUnconfirmed: (value: boolean) => { unconfirmed = value },
      setHasGrid: (value: boolean) => { hasGrid = value },
      getWaiting: () => Boolean(vm.runInContext('beatGuideWaiting', context)),
      setWaiting: (value: boolean) => { vm.runInContext(`beatGuideWaiting = ${value ? 'true' : 'false'}`, context) },
    }
  }

  // 播放中勾選但 resume() 拒絕時，不可重複呼叫 resume() 或產生未捕捉的 rejection。
  const rejections: unknown[] = []
  const onReject = (reason: unknown) => { rejections.push(reason) }
  process.on('unhandledRejection', onReject)
  try {
    const failing = createHarness({ rejectResume: true })
    failing.api.warmBeatGuideAudio()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(failing.created).toHaveLength(1)
    expect(failing.created[0].resumeCalls).toBe(1)
    expect(failing.created[0].closeCalls).toBe(1)
    expect(rejections).toHaveLength(0)
    expect(failing.elements['beat-guide-status'].textContent).toContain('無法啟動微弱拍點引導')
  } finally {
    process.off('unhandledRejection', onReject)
  }

  // 暫停時勾選只 suspend 保留解鎖上下文，不呼叫 close()。
  const paused = createHarness()
  paused.reference.paused = true
  paused.api.warmBeatGuideAudio()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(paused.created).toHaveLength(1)
  expect(paused.created[0].suspendCalls).toBe(1)
  expect(paused.created[0].closeCalls).toBe(0)

  // 暫停暖機若 resume() 失敗，須立即顯示錯誤提示而非停留在「播放後將發聲」。
  const pausedReject = createHarness({ rejectResume: true })
  pausedReject.reference.paused = true
  pausedReject.api.warmBeatGuideAudio()
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(pausedReject.elements['beat-guide-status'].textContent).toContain('無法啟動微弱拍點引導')
  expect(pausedReject.created[0].closeCalls).toBe(0)

  // 儲存狀態未確認且未勾選時，文字不可誤稱「已暫停」。
  const lockedUnchecked = createHarness()
  lockedUnchecked.elements['beat-guide'].checked = false
  lockedUnchecked.setUnconfirmed(true)
  lockedUnchecked.api.refreshBeatGuideStatus()
  expect(lockedUnchecked.elements['beat-guide-status'].textContent).toContain('已鎖定')
  expect(lockedUnchecked.elements['beat-guide-status'].textContent).not.toContain('已暫停')

  // 播放中若音訊狀態離開 running，tick 須自停、不誤顯「播放中」，且 resetBeatGuideSchedule 在首輪自停時不掛 interval。
  const interrupted = createHarness({ initialState: 'suspended' })
  interrupted.api.warmBeatGuideAudio()
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(interrupted.elements['beat-guide-status'].textContent).toContain('播放中')
  interrupted.created[0].state = 'suspended'
  expect(interrupted.api.scheduleBeatGuideTick(interrupted.created[0])).toBe(false)
  expect(interrupted.elements['beat-guide-status'].textContent).toContain('已中斷')
  expect(interrupted.elements['beat-guide-status'].textContent).not.toContain('播放中')

  // 首輪 tick 在 running 狀態下因缺 grid 而自停時，resetBeatGuideSchedule 不可掛上多餘 interval。
  const selfStop = createHarness({ initialState: 'running' })
  selfStop.api.warmBeatGuideAudio()
  await new Promise(resolve => setTimeout(resolve, 10))
  const intervalsBeforeSelfStop = selfStop.getIntervals()
  selfStop.setUnconfirmed(true)
  selfStop.api.refreshBeatGuideStatus()
  expect(selfStop.elements['beat-guide-status'].textContent).toContain('儲存狀態尚未確認')
  selfStop.setUnconfirmed(false)
  selfStop.setHasGrid(false)
  selfStop.api.resetBeatGuideSchedule()
  expect(selfStop.getIntervals()).toBe(intervalsBeforeSelfStop)
  expect(selfStop.elements['beat-guide-status'].textContent).toContain('尚未設定 BPM')

  // 儲存狀態未確認時：啟動前、resume 完成後與 tick 期間皆不得排程拍點或掛上 interval。
  const locked = createHarness({ initialState: 'suspended' })
  locked.setUnconfirmed(true)
  await locked.api.startBeatGuide()
  expect(locked.getScheduledCues()).toBe(0)
  expect(locked.getIntervals()).toBe(0)
  expect(locked.elements['beat-guide-status'].textContent).toContain('儲存狀態尚未確認')

  locked.setUnconfirmed(false)
  locked.api.warmBeatGuideAudio()
  await new Promise(resolve => setTimeout(resolve, 10))
  const cuesBeforeLock = locked.getScheduledCues()
  locked.setUnconfirmed(true)
  expect(locked.api.scheduleBeatGuideTick(locked.created[0])).toBe(false)
  expect(locked.getScheduledCues()).toBe(cuesBeforeLock)

  // seek 進行中不得排程拍點；等待 resume 期間開始 seek 須被擋下且掛起音訊。
  const seeking = createHarness({ initialState: 'suspended' })
  seeking.reference.seeking = true
  await seeking.api.startBeatGuide()
  expect(seeking.getScheduledCues()).toBe(0)
  expect(seeking.getIntervals()).toBe(0)
  seeking.reference.seeking = false
  seeking.api.warmBeatGuideAudio()
  await new Promise(resolve => setTimeout(resolve, 10))
  const cuesBeforeSeek = seeking.getScheduledCues()
  seeking.reference.seeking = true
  expect(seeking.api.scheduleBeatGuideTick(seeking.created[0])).toBe(false)
  expect(seeking.getScheduledCues()).toBe(cuesBeforeSeek)

  // 緩衝等待（waiting）期間不得啟動或排程拍點，且不可誤清 beatGuideWaiting 或呼叫 suspend()，
  // 否則解除緩衝觸發 playing 後拍點引導會永久啞音。
  const buffering = createHarness({ initialState: 'running' })
  await buffering.api.startBeatGuide()
  const cuesBeforeWait = buffering.getScheduledCues()
  const intervalsBeforeWait = buffering.getIntervals()
  buffering.setWaiting(true)
  await buffering.api.startBeatGuide()
  expect(buffering.getWaiting()).toBe(true)
  expect(buffering.created[0].suspendCalls).toBe(0)
  expect(buffering.api.scheduleBeatGuideTick(buffering.created[0])).toBe(false)
  expect(buffering.getWaiting()).toBe(true)
  expect(buffering.created[0].suspendCalls).toBe(0)
  expect(buffering.getScheduledCues()).toBe(cuesBeforeWait)
  expect(buffering.getIntervals()).toBe(intervalsBeforeWait)
  buffering.setWaiting(false)
  buffering.api.resetBeatGuideSchedule()
  expect(buffering.getIntervals()).toBe(intervalsBeforeWait + 1)
  expect(mainJs).toContain("reference.addEventListener('waiting'")
  expect(mainJs).toContain("reference.addEventListener('playing'")
})
