/* 檔案用途：驗證本機離線語音報速與喊拍提示的純邏輯、節流、取消生命週期與靜態接線。所在層：tests/unit。主要關聯：web/voice-cue.js、web/main.js、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  VOICE_CUE_UNSUPPORTED_REASON,
  createVoiceCueController,
  formatCountInCueText,
  formatExportCueText,
  formatLoopCueText,
  formatRateCueText,
  getVoiceCueUnsupportedReason,
  isVoiceCueSupported,
  pickPreferredVoice,
} from '../../web/voice-cue.js'
import { webFiles } from '../../scripts/web-assets'

const root = resolve(import.meta.dir, '../..')

interface FakeVoice {
  lang?: string
  name?: string
  localService?: boolean
  default?: boolean
}

interface FakeUtteranceRecord {
  text: string
  lang: string
  voice: FakeVoice | null
  rate: number
  pitch: number
  volume: number
  onend: (() => void) | null
  onerror: (() => void) | null
}

function createFakeEnv(initialVoices: FakeVoice[] = [{ lang: 'zh-TW', name: 'TW Local', localService: true }]) {
  let currentTime = 0
  let voices = initialVoices
  let hidden = false
  let nextTimerId = 1
  const timers = new Map<number, { fn: () => void; at: number }>()
  const spoken: FakeUtteranceRecord[] = []
  let cancelCount = 0
  let shouldThrowOnSpeak = false
  let shouldThrowOnCancel = false
  const listeners = new Map<string, Set<() => void>>()

  class FakeUtterance implements FakeUtteranceRecord {
    lang = ''
    voice: FakeVoice | null = null
    rate = 1
    pitch = 1
    volume = 1
    onend: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor(public text: string) {}
  }

  const speechSynthesis = {
    speak(utterance: FakeUtteranceRecord) {
      if (shouldThrowOnSpeak) throw new Error('synthetic speak failure')
      spoken.push(utterance)
    },
    cancel() {
      cancelCount++
      if (shouldThrowOnCancel) throw new Error('synthetic cancel failure')
    },
    getVoices() {
      return voices
    },
    addEventListener(type: string, listener: () => void) {
      const set = listeners.get(type) ?? new Set<() => void>()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener)
    },
  }

  const document = {
    get hidden() {
      return hidden
    },
  }

  const windowLike = {
    speechSynthesis,
    SpeechSynthesisUtterance: FakeUtterance,
    document,
    setTimeout(callback: () => void, ms: number) {
      const id = nextTimerId++
      timers.set(id, { fn: callback, at: currentTime + ms })
      return id
    },
    clearTimeout(handle: unknown) {
      if (typeof handle === 'number') timers.delete(handle)
    },
  }

  const advance = (ms: number) => {
    currentTime += ms
    // 依到期順序執行，避免同時間多個計時器在測試裡出現不可重現行為。
    while (true) {
      const due = [...timers.entries()]
        .filter(([, entry]) => entry.at <= currentTime)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
      if (!due) break
      timers.delete(due[0])
      due[1].fn()
    }
  }

  const emitVoicesChanged = (nextVoices: FakeVoice[]) => {
    voices = nextVoices
    for (const listener of listeners.get('voiceschanged') ?? []) listener()
  }

  return {
    windowLike,
    spoken,
    get cancelCount() {
      return cancelCount
    },
    get pendingTimers() {
      return timers.size
    },
    get listenerCount() {
      return listeners.get('voiceschanged')?.size ?? 0
    },
    now: () => currentTime,
    setHidden(value: boolean) {
      hidden = value
    },
    setVoices(nextVoices: FakeVoice[]) {
      voices = nextVoices
    },
    setThrowOnSpeak(value: boolean) {
      shouldThrowOnSpeak = value
    },
    setThrowOnCancel(value: boolean) {
      shouldThrowOnCancel = value
    },
    advance,
    emitVoicesChanged,
  }
}

describe('語音能力偵測與語言選取', () => {
  test('缺少 Web Speech API 或存取拋錯時優雅判定為不支援', () => {
    expect(isVoiceCueSupported(null)).toBe(false)
    expect(isVoiceCueSupported(undefined)).toBe(false)
    expect(isVoiceCueSupported({})).toBe(false)
    expect(getVoiceCueUnsupportedReason({})).toBe(VOICE_CUE_UNSUPPORTED_REASON)

    const throwing = {}
    Object.defineProperty(throwing, 'speechSynthesis', {
      get() {
        throw new Error('SecurityError')
      },
    })
    expect(isVoiceCueSupported(throwing)).toBe(false)

    const controller = createVoiceCueController({ windowLike: throwing, enabled: true })
    expect(controller.isSupported()).toBe(false)
    expect(controller.isEnabled()).toBe(false)
    expect(controller.getUnsupportedReason()).toBe(VOICE_CUE_UNSUPPORTED_REASON)
    expect(controller.setEnabled(true)).toBe(false)
    expect(controller.announceRate(0.75)).toEqual({ spoken: false, reason: 'unsupported' })
    controller.cancel()
    controller.dispose()
  })

  test('優先選擇 zh-TW（同級偏好本機離線），其次 zh-Hant、zh，找不到交由瀏覽器預設', () => {
    expect(pickPreferredVoice(null)).toBeNull()
    expect(pickPreferredVoice([{ lang: 'en-US', name: 'EN' }])).toBeNull()
    expect(pickPreferredVoice([
      { lang: 'zh-CN', name: 'CN', localService: true },
      { lang: 'zh-Hant', name: 'Hant', localService: true },
      { lang: 'zh_TW', name: 'TW Cloud', localService: false },
      { lang: 'zh-TW', name: 'TW Local', localService: true },
    ])?.name).toBe('TW Local')
    expect(pickPreferredVoice([
      { lang: 'zh-CN', name: 'CN', localService: true },
      { lang: 'zh-Hant-HK', name: 'Hant HK', localService: true },
    ])?.name).toBe('Hant HK')
    expect(pickPreferredVoice([
      { lang: 'en-US', name: 'EN', default: true },
      { lang: 'zh', name: 'Generic ZH', localService: false },
    ])?.name).toBe('Generic ZH')
  })

  test('短句文案產生器涵蓋倍速、循環、倒數與匯出結果，並擋掉無效值', () => {
    expect(formatRateCueText(1)).toBe('原速 1 倍')
    expect(formatRateCueText(0.75)).toBe('0.75 倍')
    expect(formatRateCueText(0.854)).toBe('0.85 倍')
    expect(formatRateCueText(0)).toBe('')
    expect(formatRateCueText(Number.NaN)).toBe('')
    expect(formatLoopCueText('start', 1)).toBe('第 1 輪，開始')
    expect(formatLoopCueText('repeat', 2)).toBe('第 2 輪，重播')
    expect(formatLoopCueText('repeat')).toBe('循環重播')
    expect(formatLoopCueText('end')).toBe('循環結束')
    expect(formatCountInCueText(8)).toBe('8')
    expect(formatCountInCueText(0)).toBe('')
    expect(formatCountInCueText(100)).toBe('')
    expect(formatExportCueText('ready')).toBe('匯出完成')
    expect(formatExportCueText('failed')).toBe('匯出失敗')
    expect(formatExportCueText('cancelled')).toBe('已取消匯出')
    expect(formatExportCueText('contact-sheet-ready')).toBe('小抄卡已完成')
  })
})

describe('語音控制器狀態機、節流與立即取消', () => {
  test('預設關閉（opt-in），未啟用前絕不呼叫 speak 或 cancel', () => {
    const env = createFakeEnv()
    const controller = createVoiceCueController({ windowLike: env.windowLike, now: env.now })
    expect(controller.isEnabled()).toBe(false)
    expect(controller.announceRate(0.75)).toEqual({ spoken: false, reason: 'disabled' })
    expect(controller.announceCountIn(4)).toEqual({ spoken: false, reason: 'disabled' })
    controller.cancel()
    expect(env.spoken).toHaveLength(0)
    expect(env.cancelCount).toBe(0)
  })

  test('啟用後延遲載入的 zh-TW 語音可即時生效，無中文語音包仍以 zh-TW 退回播報', () => {
    const env = createFakeEnv([])
    const states: string[] = []
    const controller = createVoiceCueController({
      windowLike: env.windowLike,
      now: env.now,
      onStateChange: state => states.push(state.preferredVoiceLang ?? 'default'),
    })
    controller.setEnabled(true)
    const fallbackRes = controller.announceRate(1)
    expect(fallbackRes.spoken).toBe(true)
    expect(env.spoken[0].lang).toBe('zh-TW')
    expect(env.spoken[0].voice).toBeNull()

    env.emitVoicesChanged([{ lang: 'zh-TW', name: 'TW Local', localService: true }])
    expect(states.at(-1)).toBe('zh-TW')
    env.advance(400)
    const twRes = controller.announceRate(0.75)
    expect(twRes.spoken).toBe(true)
    expect(env.spoken[1].voice?.name).toBe('TW Local')
    expect(env.spoken[1].text).toBe('0.75 倍')
  })

  test('連續快速變速採單一尾隨節流且先 cancel 舊語音，不堆積佇列', () => {
    const env = createFakeEnv()
    const controller = createVoiceCueController({ windowLike: env.windowLike, enabled: true, throttleMs: 350, now: env.now })

    expect(controller.announceRate(0.75).spoken).toBe(true)
    expect(env.spoken.map(item => item.text)).toEqual(['0.75 倍'])

    env.advance(80)
    expect(controller.announceRate(0.5)).toMatchObject({ spoken: false, deferred: true, reason: 'throttled' })
    expect(env.pendingTimers).toBe(1)

    env.advance(70)
    expect(controller.announceRate(1.25)).toMatchObject({ spoken: false, deferred: true, reason: 'throttled' })
    expect(env.pendingTimers).toBe(1)
    expect(env.spoken).toHaveLength(1)

    env.advance(200)
    expect(env.spoken.map(item => item.text)).toEqual(['0.75 倍', '1.25 倍'])
    expect(env.cancelCount).toBe(2)

    // 切到中間值又在節流窗內切回原值，應取消過期的尾隨播報且不重複朗讀。
    env.advance(50)
    controller.announceRate(0.5)
    expect(env.pendingTimers).toBe(1)
    env.advance(50)
    expect(controller.announceRate(1.25)).toEqual({ spoken: false, reason: 'deduped', text: '1.25 倍' })
    expect(env.pendingTimers).toBe(0)
    env.advance(400)
    expect(env.spoken).toHaveLength(2)
  })

  test('高優先度數拍與匯出提示可穿透節流立即取代舊語音', () => {
    const env = createFakeEnv()
    const controller = createVoiceCueController({ windowLike: env.windowLike, enabled: true, throttleMs: 350, now: env.now })
    controller.announceRate(0.75)
    env.advance(50)
    expect(controller.announceCountIn(4)).toMatchObject({ spoken: true, text: '4' })
    env.advance(50)
    expect(controller.announceExport('ready')).toMatchObject({ spoken: true, text: '匯出完成' })
    expect(env.spoken.map(item => item.text)).toEqual(['0.75 倍', '4', '匯出完成'])
  })

  test('靜音、背景隱藏、關閉與 dispose 皆會立即 cancel 並清掉待播計時器', () => {
    const env = createFakeEnv()
    const controller = createVoiceCueController({ windowLike: env.windowLike, enabled: true, throttleMs: 350, now: env.now })
    expect(env.listenerCount).toBe(1)

    controller.announceRate(0.75)
    env.advance(50)
    controller.announceRate(0.5)
    expect(env.pendingTimers).toBe(1)

    controller.setMuted(true)
    expect(env.pendingTimers).toBe(0)
    expect(env.cancelCount).toBe(2)
    expect(controller.announceRate(1.5)).toEqual({ spoken: false, reason: 'muted' })
    env.advance(400)
    expect(env.spoken).toHaveLength(1)

    controller.setMuted(false)
    env.setHidden(true)
    expect(controller.announceRate(1.5)).toEqual({ spoken: false, reason: 'hidden' })
    expect(env.cancelCount).toBe(3)

    env.setHidden(false)
    controller.announceRate(1.5)
    env.advance(50)
    controller.announceRate(2)
    controller.setEnabled(false)
    expect(env.pendingTimers).toBe(0)
    expect(controller.isEnabled()).toBe(false)
    env.advance(400)
    expect(env.spoken.map(item => item.text)).toEqual(['0.75 倍', '1.5 倍'])

    controller.dispose()
    expect(env.listenerCount).toBe(0)
    expect(controller.setEnabled(true)).toBe(false)
    expect(controller.announceRate(1)).toEqual({ spoken: false, reason: 'disposed' })
  })

  test('瀏覽器 cancel/speak 拋出例外時安全吞掉，不中斷練舞主流程', () => {
    const env = createFakeEnv()
    env.setThrowOnCancel(true)
    env.setThrowOnSpeak(true)
    const controller = createVoiceCueController({ windowLike: env.windowLike, enabled: true, now: env.now })
    expect(controller.announceRate(0.75)).toMatchObject({ spoken: false, reason: 'error' })
    expect(() => controller.cancel()).not.toThrow()
    expect(() => controller.dispose()).not.toThrow()
  })
})

describe('靜態接線、隱私與可見性契約', () => {
  test('已納入 webFiles 白名單且零外部雲端語音請求', () => {
    expect(webFiles).toContain('voice-cue.js')
    const source = readFileSync(resolve(root, 'web/voice-cue.js'), 'utf8')
    expect(source).not.toMatch(/fetch\s*\(|XMLHttpRequest|WebSocket|https?:\/\//i)
    expect(source).not.toMatch(/eleven\s*labs/i)
  })

  test('控制項不在 data-deferred 或 #compare 內，且具備立即取消生命週期接線', () => {
    const html = readFileSync(resolve(root, 'web/index.html'), 'utf8')
    const htmlNoComments = html.replace(/<!--[\s\S]*?-->/g, '')
    const css = readFileSync(resolve(root, 'web/style.css'), 'utf8')
    const main = readFileSync(resolve(root, 'web/main.js'), 'utf8')

    expect(htmlNoComments).toContain('id="voice-cue-section"')
    expect(htmlNoComments).toContain('id="voice-cue-toggle"')
    expect(htmlNoComments).toContain('id="voice-cue-privacy"')
    expect(htmlNoComments).toContain('id="voice-cue-status"')

    const section = htmlNoComments.match(/<section id="voice-cue-section"[\s\S]*?<\/section>/)?.[0] ?? ''
    expect(section).not.toBe('')
    expect(section).not.toContain('data-deferred')

    const compareBlock = html.match(/<fieldset id="compare"[\s\S]*?<\/fieldset>\s*<!-- 監聽切換/)?.[0] ?? ''
    expect(compareBlock).not.toBe('')
    expect(compareBlock).not.toContain('voice-cue')
    expect(htmlNoComments).not.toMatch(/<[^>]*data-deferred[^>]*>[\s\S]{0,120}id="voice-cue-section"/)

    expect(css).toContain('.voice-cue-bar')
    expect(css).toContain('.voice-cue-toggle input[type="checkbox"][switch]:focus-visible')

    expect(main).toContain("from './voice-cue.js'")
    expect(main).toContain('enabled: false')
    expect(main).toContain('voiceCue.cancel()')
    expect(main).toContain('voiceCue.dispose()')
    expect(main).toContain("addEventListener('visibilitychange'")
    expect(main).toContain("addEventListener('pagehide'")
    expect(main).toContain("addEventListener('volumechange'")
  })
})
