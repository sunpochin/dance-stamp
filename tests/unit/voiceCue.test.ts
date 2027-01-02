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

  test('嚴格只選 localService === true 的本機中文語音（zh-TW > zh-Hant > zh），排除遠端語音', () => {
    expect(pickPreferredVoice(null)).toBeNull()
    expect(pickPreferredVoice([{ lang: 'en-US', name: 'EN Local', localService: true }])).toBeNull()
    expect(pickPreferredVoice([{ lang: 'zh-TW', name: 'TW Remote', localService: false }])).toBeNull()
    expect(pickPreferredVoice([{ lang: 'zh-TW', name: 'TW Unknown' }])).toBeNull()
    expect(pickPreferredVoice([
      { lang: 'zh-CN', name: 'CN Local', localService: true },
      { lang: 'zh-Hant', name: 'Hant Local', localService: true },
      { lang: 'zh_TW', name: 'TW Cloud', localService: false },
      { lang: 'zh-TW', name: 'TW Local', localService: true },
    ])?.name).toBe('TW Local')
    expect(pickPreferredVoice([
      { lang: 'zh-TW', name: 'TW Remote', localService: false },
      { lang: 'zh-Hant-HK', name: 'Hant Local', localService: true },
    ])?.name).toBe('Hant Local')
    expect(pickPreferredVoice([
      { lang: 'zh-TW', name: 'TW Remote', localService: false },
      { lang: 'zh', name: 'Generic Local', localService: true },
    ])?.name).toBe('Generic Local')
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

  test('缺本機中文語音或僅有遠端 zh-TW 時暫停播報；載入本機語音後才啟用', () => {
    const env = createFakeEnv([{ lang: 'zh-TW', name: 'TW Remote', localService: false }])
    const states: { hasLocalVoice: boolean; lang: string }[] = []
    const controller = createVoiceCueController({
      windowLike: env.windowLike,
      now: env.now,
      onStateChange: state => states.push({ hasLocalVoice: state.hasLocalVoice, lang: state.preferredVoiceLang ?? 'none' }),
    })
    controller.setEnabled(true)
    expect(controller.getState().hasLocalVoice).toBe(false)
    expect(controller.announceRate(1)).toEqual({ spoken: false, reason: 'no-local-voice', text: '原速 1 倍' })
    expect(env.spoken).toHaveLength(0)

    env.emitVoicesChanged([{ lang: 'zh-TW', name: 'TW Local', localService: true }])
    expect(states.at(-1)).toEqual({ hasLocalVoice: true, lang: 'zh-TW' })
    const twRes = controller.announceRate(0.75)
    expect(twRes.spoken).toBe(true)
    expect(env.spoken[0].voice?.name).toBe('TW Local')
    expect(env.spoken[0].text).toBe('0.75 倍')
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
    const cancelsAfterDisable = env.cancelCount
    // 關閉且已清空一次佇列後，後續 cancel() 不再碰觸系統朗讀佇列。
    controller.cancel()
    expect(env.cancelCount).toBe(cancelsAfterDisable)
    env.advance(400)
    expect(env.spoken.map(item => item.text)).toEqual(['0.75 倍', '1.5 倍'])

    controller.dispose()
    expect(env.listenerCount).toBe(0)
    const stateChanges = { count: 0 }
    const disposedEnv = createFakeEnv()
    const disposedController = createVoiceCueController({
      windowLike: disposedEnv.windowLike,
      enabled: true,
      onStateChange: () => { stateChanges.count++ },
    })
    disposedController.dispose()
    disposedController.setMuted(true)
    expect(stateChanges.count).toBe(0)
    expect(controller.setEnabled(true)).toBe(false)
    expect(controller.announceRate(1)).toEqual({ spoken: false, reason: 'disposed' })
  })

  test('瀏覽器 cancel/speak 拋錯不污染狀態且可立即重試；非數值計時器 handle 亦可正確清除', () => {
    const env = createFakeEnv()
    env.setThrowOnCancel(true)
    env.setThrowOnSpeak(true)
    const controller = createVoiceCueController({ windowLike: env.windowLike, enabled: true, now: env.now })
    expect(controller.announceRate(0.75)).toMatchObject({ spoken: false, reason: 'error' })
    expect(controller.getState().lastSpokenText).toBe('')
    env.setThrowOnCancel(false)
    env.setThrowOnSpeak(false)
    expect(controller.announceRate(0.75).spoken).toBe(true)
    expect(controller.getState().lastSpokenText).toBe('0.75 倍')
    expect(() => controller.cancel()).not.toThrow()
    expect(() => controller.dispose()).not.toThrow()

    // 驗證非數值計時器物件 handle 會正確傳交給 windowLike.clearTimeout。
    const cleared: unknown[] = []
    const objectTimerEnv = createFakeEnv()
    const customWindow = {
      ...objectTimerEnv.windowLike,
      setTimeout() { return { token: 'timer-1' } },
      clearTimeout(handle: unknown) { cleared.push(handle) },
    }
    const timerController = createVoiceCueController({ windowLike: customWindow, enabled: true, throttleMs: 350, now: objectTimerEnv.now })
    timerController.announceRate(0.75)
    timerController.announceRate(0.5)
    timerController.cancel()
    expect(cleared).toHaveLength(1)
  })

  test('SpeechSynthesisUtterance getter 事後拋錯仍安全回傳 error 不中斷主流程', () => {
    const env = createFakeEnv()
    let throwGetter = false
    const dynamicWindow = {
      speechSynthesis: env.windowLike.speechSynthesis,
      document: env.windowLike.document,
      get SpeechSynthesisUtterance() {
        if (throwGetter) throw new Error('SecurityError')
        return env.windowLike.SpeechSynthesisUtterance
      },
    }
    const controller = createVoiceCueController({ windowLike: dynamicWindow, enabled: true, now: env.now })
    throwGetter = true
    expect(controller.announceRate(1)).toMatchObject({ spoken: false, reason: 'error' })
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

    // 以標籤巢狀深度擷取完整 #compare fieldset，避免相鄰兄弟區塊順序調整造成誤判。
    const compareStart = htmlNoComments.indexOf('<fieldset id="compare"')
    expect(compareStart).toBeGreaterThanOrEqual(0)
    const fieldsetTagRe = /<\/?fieldset\b[^>]*>/gi
    fieldsetTagRe.lastIndex = compareStart
    let depth = 0
    let compareEnd = -1
    for (let match = fieldsetTagRe.exec(htmlNoComments); match; match = fieldsetTagRe.exec(htmlNoComments)) {
      depth += match[0].startsWith('</') ? -1 : 1
      if (depth === 0) {
        compareEnd = match.index + match[0].length
        break
      }
    }
    const compareBlock = compareEnd > compareStart ? htmlNoComments.slice(compareStart, compareEnd) : ''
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
    // 倍速提示須在 changeComparison 完成對齊後播報，避免 align() 的原生 pause 事件立刻切斷。
    expect(main).toContain('onRateCommitted(value.rate)')
    expect(main).toContain("id === 'rate' ? rate => voiceCue.announceRate(rate) : undefined")
  })
})
