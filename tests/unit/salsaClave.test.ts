/* 檔案用途：驗證 Son Clave 時間表、On1／On2 燈號語意、微弱拍點引導與可及性屬性。所在層：純邏輯與靜態介面回歸。主要關聯：web/beats.js、web/metronome.html、web/metronome.js、web/index.html、#19、#303。 */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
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

  expect(metronomeHtml).toContain('<fieldset class="indicator-group"><legend id="beat-dots-legend" class="sr-only">八拍視覺燈號</legend><div id="beat-dots" class="beat-dots"></div></fieldset>')
  expect(metronomeHtml).not.toContain('id="beat-dots" class="beat-dots" aria-hidden="true"')
  expect(metronomeHtml).toContain('<fieldset id="clave-panel" class="indicator-group" hidden><legend id="clave-panel-legend" class="sr-only">Son Clave 兩小節八分音符槽位</legend>')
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

  // 驗證 main.js 的拍點引導生命週期：勾選手勢暖機不誤關 AudioContext、暫停只 suspend、操作結束後自動刷新狀態列。
  const mainJs = readFileSync(new URL('../../web/main.js', import.meta.url), 'utf8')
  expect(mainJs).toContain("$('beat-guide').disabled = !currentVideoId || !!active")
  expect(mainJs).toContain('if ($(\'beat-guide\').checked) warmBeatGuideAudio()')
  expect(mainJs).toContain('stopBeatGuide({ close: !$(\'beat-guide\').checked })')
  expect(mainJs).toContain('else if (!active) refreshBeatGuideStatus()')
})
