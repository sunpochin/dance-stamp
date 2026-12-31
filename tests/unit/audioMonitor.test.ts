/* 檔案用途：驗證雙軌預覽音訊監聽的純增益夾限、防爆音縮放、靜音同步、降級策略與單例節點生命週期。所在層：純媒體單元測試。主要關聯：web/audio-monitor.js、web/main.js。 */
import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_BLEND,
  MONITOR_MODES,
  clampUnit,
  computeMonitorGains,
  createAudioMonitor,
  formatMonitorControlStatus,
  formatReferenceAudioStatus,
  normalizeMonitorMode,
  normalizeMonitorState,
} from '../../web/audio-monitor.js'

interface ConnectionRecord {
  from: string
  to: string
  output?: number
  input?: number
}

function createFakeMedia(initialMuted = false, initialVolume = 1) {
  return { muted: initialMuted, volume: initialVolume }
}

function createFakeNode(name: string, connections: ConnectionRecord[]) {
  const node = {
    name,
    gain: { value: 1 },
    pan: { value: 0 },
    connect(target: { name?: string }, output?: number, input?: number) {
      connections.push({ from: name, to: target.name ?? 'unknown', output, input })
      return target
    },
    disconnect(target?: { name?: string }) {
      if (!target) {
        for (let i = connections.length - 1; i >= 0; i -= 1) {
          if (connections[i].from === name) connections.splice(i, 1)
        }
        return
      }
      const index = connections.findIndex(entry => entry.from === name && entry.to === target.name)
      if (index === -1) throw new Error('Not connected')
      connections.splice(index, 1)
    },
  }
  return node
}

function createFakeAudioContext(options: { stereoPanner?: boolean; channelMerger?: boolean; throwOnCreateSource?: boolean } = {}) {
  const { stereoPanner = true, channelMerger = true, throwOnCreateSource = false } = options
  const connections: ConnectionRecord[] = []
  const destination = { name: 'destination' }
  const sources: unknown[] = []
  const gains: ReturnType<typeof createFakeNode>[] = []
  const panners: ReturnType<typeof createFakeNode>[] = []
  const mergers: ReturnType<typeof createFakeNode>[] = []
  const created = { sources, gains, panners, mergers }
  const context = {
    destination,
    createMediaElementSource(media: unknown) {
      if (throwOnCreateSource) throw new Error('InvalidStateError: already connected')
      created.sources.push(media)
      return createFakeNode(`source-${created.sources.length}`, connections)
    },
    createGain() {
      const node = createFakeNode(`gain-${created.gains.length + 1}`, connections)
      created.gains.push(node)
      return node
    },
    createStereoPanner: stereoPanner
      ? () => {
          const node = createFakeNode(`panner-${created.panners.length + 1}`, connections)
          created.panners.push(node)
          return node
        }
      : undefined,
    createChannelMerger: channelMerger
      ? (channels: number) => {
          const node = createFakeNode(`merger-${channels}-${created.mergers.length + 1}`, connections)
          created.mergers.push(node)
          return node
        }
      : undefined,
  }
  return { context, connections, created }
}

describe('audio-monitor 純函式與邊界', () => {
  test('clampUnit 與 normalizeMonitorState 夾限非法數值與未知模式', () => {
    expect(clampUnit(-0.5, 0.7)).toBe(0)
    expect(clampUnit(1.8, 0.5)).toBe(1)
    expect(clampUnit(Number.NaN, 0.7)).toBe(0.7)
    expect(clampUnit(Number.POSITIVE_INFINITY, 0.5)).toBe(0.5)
    expect(normalizeMonitorMode('unknown')).toBe('reference')
    expect(normalizeMonitorMode('split-lr')).toBe('split-lr')
    expect(normalizeMonitorState({ mode: 'blend', blendReference: 2, blendSelf: -1 })).toEqual({
      mode: 'blend',
      blendReference: 1,
      blendSelf: 0,
    })
    expect(normalizeMonitorState()).toEqual({
      mode: 'reference',
      blendReference: DEFAULT_BLEND.reference,
      blendSelf: DEFAULT_BLEND.self,
    })
  })

  test('四種預覽模式與防爆音增益保護計算', () => {
    expect(MONITOR_MODES).toEqual(['reference', 'self', 'blend', 'split-lr'])

    const refPlan = computeMonitorGains({ mode: 'reference' })
    expect(refPlan).toMatchObject({
      mode: 'reference',
      route: 'native',
      referenceGain: 1,
      selfGain: 0,
      referenceMuted: false,
      selfMuted: true,
      referencePan: 0,
      selfPan: 0,
      limiterScale: 1,
      fallbackReason: null,
    })

    const selfPlan = computeMonitorGains({ mode: 'self' })
    expect(selfPlan).toMatchObject({
      mode: 'self',
      route: 'native',
      referenceGain: 0,
      selfGain: 1,
      referenceMuted: true,
      selfMuted: false,
    })

    const blendExact = computeMonitorGains({ mode: 'blend', blendReference: 0.4, blendSelf: 0.5 })
    expect(blendExact.limiterScale).toBe(1)
    expect(blendExact.referenceGain).toBeCloseTo(0.4, 6)
    expect(blendExact.selfGain).toBeCloseTo(0.5, 6)
    expect(blendExact.referenceMuted).toBe(false)
    expect(blendExact.selfMuted).toBe(false)

    // 預設 70% / 50% 總和 1.2，須等比縮放至總和 <= 1 並維持 7:5 比例。
    const blendLimited = computeMonitorGains({ mode: 'blend', blendReference: 0.7, blendSelf: 0.5 })
    expect(blendLimited.limiterScale).toBeCloseTo(1 / 1.2, 6)
    expect(blendLimited.referenceGain + blendLimited.selfGain).toBeCloseTo(1, 6)
    expect(blendLimited.referenceGain / blendLimited.selfGain).toBeCloseTo(0.7 / 0.5, 6)

    const blendMax = computeMonitorGains({ mode: 'blend', blendReference: 1, blendSelf: 1 })
    expect(blendMax.referenceGain).toBeCloseTo(0.5, 6)
    expect(blendMax.selfGain).toBeCloseTo(0.5, 6)

    const blendSilent = computeMonitorGains({ mode: 'blend', blendReference: 0, blendSelf: 0 })
    expect(blendSilent.referenceMuted).toBe(true)
    expect(blendSilent.selfMuted).toBe(true)
  })

  test('split-lr 依能力依序選擇 StereoPanner、ChannelMerger 與無節點降級', () => {
    const pannerPlan = computeMonitorGains({ mode: 'split-lr' }, { hasStereoPanner: true, hasChannelMerger: true })
    expect(pannerPlan).toMatchObject({
      route: 'stereo-panner',
      referencePan: -1,
      selfPan: 1,
      referenceGain: 1,
      selfGain: 1,
      referenceMuted: false,
      selfMuted: false,
      fallbackReason: null,
    })

    const mergerPlan = computeMonitorGains({ mode: 'split-lr' }, { hasStereoPanner: false, hasChannelMerger: true })
    expect(mergerPlan).toMatchObject({
      route: 'channel-merger',
      referencePan: -1,
      selfPan: 1,
      fallbackReason: null,
    })

    const noNodePlan = computeMonitorGains({ mode: 'split-lr', blendReference: 0.7, blendSelf: 0.5 }, { hasStereoPanner: false, hasChannelMerger: false })
    expect(noNodePlan.route).toBe('native-fallback')
    expect(noNodePlan.fallbackReason).toBe('no-split-node')
    expect(noNodePlan.referenceGain + noNodePlan.selfGain).toBeCloseTo(1, 6)

    const safariPlan = computeMonitorGains({ mode: 'split-lr', blendReference: 0.7, blendSelf: 0.5 }, { allowElementSource: false })
    expect(safariPlan.route).toBe('native-fallback')
    expect(safariPlan.fallbackReason).toBe('safari-native-audio')
    expect(safariPlan.referencePan).toBe(0)
    expect(safariPlan.selfPan).toBe(0)
  })

  test('exporting 與 practicing 覆寫規則確保匯出與單片練習不混入自己現場音', () => {
    for (const mode of MONITOR_MODES) {
      const exported = computeMonitorGains({ mode }, { exporting: true })
      expect(exported).toMatchObject({
        route: 'export-locked',
        referenceGain: 0,
        selfGain: 0,
        referenceMuted: true,
        selfMuted: true,
      })

      const practiced = computeMonitorGains({ mode }, { practicing: true })
      expect(practiced).toMatchObject({
        route: 'native',
        referenceGain: 1,
        selfGain: 0,
        referenceMuted: false,
        selfMuted: true,
      })
    }
  })

  test('狀態文案保留預設相容並標示僅限預覽與 VS 匯出邊界', () => {
    const refPlan = computeMonitorGains({ mode: 'reference' })
    expect(formatReferenceAudioStatus(refPlan, true)).toBe('只播放老師影片的聲音，我的影片靜音。')
    expect(formatReferenceAudioStatus(refPlan, false)).toBe('老師影片未偵測到音軌，將輸出無聲影片；我的影片不混音。')
    expect(formatReferenceAudioStatus(refPlan, undefined)).toBe('只使用老師影片音訊；沒有音軌時輸出無聲。請下載後重播確認聲音。')

    const selfStatus = formatMonitorControlStatus(computeMonitorGains({ mode: 'self' }))
    expect(selfStatus).toContain('僅限預覽')
    expect(selfStatus).toContain('VS 匯出仍只含老師音訊')

    const blendStatus = formatMonitorControlStatus(computeMonitorGains({ mode: 'blend', blendReference: 0.7, blendSelf: 0.5 }))
    expect(blendStatus).toContain('防爆音縮放')

    const safariStatus = formatMonitorControlStatus(computeMonitorGains({ mode: 'split-lr' }, { allowElementSource: false }))
    expect(safariStatus).toContain('Safari')

    const mergerStatus = formatMonitorControlStatus(computeMonitorGains({ mode: 'split-lr' }, { hasStereoPanner: false, hasChannelMerger: true }))
    expect(mergerStatus).toContain('聲道合併備援')
  })
})

describe('createAudioMonitor 單例節點與生命週期', () => {
  test('reference/self/blend 走零額外節點路徑且不改動已掛載老師元素的 muted', () => {
    const reference = createFakeMedia(false, 1)
    const self = createFakeMedia(true, 0)
    const { context, created } = createFakeAudioContext()
    const referenceSource = context.createMediaElementSource(reference)
    const referenceGain = context.createGain()
    referenceSource.connect(referenceGain).connect(context.destination)

    const monitor = createAudioMonitor({ reference, self, allowElementSource: true })
    monitor.attach({ context, referenceSource, referenceGain })

    monitor.setState({ mode: 'self' })
    monitor.apply()
    expect(created.sources.length).toBe(1)
    expect(monitor.hasSelfSource()).toBe(false)
    expect(referenceGain.gain.value).toBe(0)
    expect(reference.muted).toBe(false)
    expect(self.muted).toBe(false)
    expect(self.volume).toBe(1)

    monitor.setState({ mode: 'blend', blendReference: 0.7, blendSelf: 0.5 })
    monitor.apply()
    expect(created.sources.length).toBe(1)
    expect(referenceGain.gain.value).toBeCloseTo(0.7 / 1.2, 6)
    expect(self.volume).toBeCloseTo(0.5 / 1.2, 6)
    expect(self.muted).toBe(false)

    monitor.apply({ exporting: true })
    expect(referenceGain.gain.value).toBe(0)
    expect(reference.muted).toBe(false)
    expect(self.muted).toBe(true)
    expect(self.volume).toBe(0)
  })

  test('split-lr 單例建立 self 來源節點，切回 blend 不重複建立也不雙重衰減', () => {
    const reference = createFakeMedia(false, 1)
    const self = createFakeMedia(true, 0)
    const { context, created } = createFakeAudioContext({ stereoPanner: true })
    const referenceSource = context.createMediaElementSource(reference)
    const referenceGain = context.createGain()
    referenceSource.connect(referenceGain).connect(context.destination)

    const monitor = createAudioMonitor({ reference, self, allowElementSource: true })
    monitor.attach({ context, referenceSource, referenceGain })

    monitor.setState({ mode: 'split-lr' })
    const splitPlan = monitor.apply()
    expect(splitPlan.route).toBe('stereo-panner')
    expect(created.sources.length).toBe(2)
    expect(created.panners[0].pan.value).toBe(-1)
    expect(created.panners[1].pan.value).toBe(1)
    expect(self.muted).toBe(false)
    expect(self.volume).toBe(1)

    monitor.setState({ mode: 'blend', blendReference: 0.4, blendSelf: 0.5 })
    monitor.apply()
    expect(created.sources.length).toBe(2)
    expect(created.panners[0].pan.value).toBe(0)
    expect(created.panners[1].pan.value).toBe(0)
    expect(referenceGain.gain.value).toBeCloseTo(0.4, 6)
    expect(created.gains[1].gain.value).toBeCloseTo(0.5, 6)
    expect(self.volume).toBe(1)

    monitor.setState({ mode: 'split-lr' })
    monitor.apply()
    expect(created.sources.length).toBe(2)
    expect(created.panners[0].pan.value).toBe(-1)
    expect(created.panners[1].pan.value).toBe(1)

    monitor.apply({ exporting: true })
    expect(referenceGain.gain.value).toBe(0)
    expect(created.gains[1].gain.value).toBe(0)
    expect(self.muted).toBe(true)

    monitor.apply({ practicing: true })
    expect(referenceGain.gain.value).toBe(1)
    expect(created.gains[1].gain.value).toBe(0)
    expect(self.muted).toBe(true)

    monitor.dispose()
    expect(monitor.getGraphRoute()).toBe('direct')
  })

  test('不支援 StereoPannerNode 時正確接線 ChannelMergerNode 並在退出時還原直連', () => {
    const reference = createFakeMedia(false, 1)
    const self = createFakeMedia(true, 0)
    const { context, connections } = createFakeAudioContext({ stereoPanner: false, channelMerger: true })
    const referenceSource = context.createMediaElementSource(reference)
    const referenceGain = context.createGain()
    referenceSource.connect(referenceGain).connect(context.destination)

    const monitor = createAudioMonitor({ reference, self, allowElementSource: true })
    monitor.attach({ context, referenceSource, referenceGain })

    monitor.setState({ mode: 'split-lr' })
    const plan = monitor.apply()
    expect(plan.route).toBe('channel-merger')
    expect(monitor.getGraphRoute()).toBe('channel-merger')
    expect(connections.some(c => c.from === 'gain-1' && c.to === 'merger-2-1' && c.input === 0)).toBe(true)
    expect(connections.some(c => c.from === 'gain-2' && c.to === 'merger-2-1' && c.input === 1)).toBe(true)
    expect(connections.some(c => c.from === 'merger-2-1' && c.to === 'destination')).toBe(true)

    monitor.setState({ mode: 'reference' })
    monitor.apply()
    expect(monitor.getGraphRoute()).toBe('direct')
    expect(connections.some(c => c.from === 'gain-1' && c.to === 'destination')).toBe(true)
    expect(connections.some(c => c.from === 'merger-2-1' && c.to === 'destination')).toBe(false)
  })

  test('Safari 模式禁掛 element source 並保存還原原生 reference 靜音／音量', () => {
    const reference = createFakeMedia(true, 0.35)
    const self = createFakeMedia(true, 0)
    const { context, created } = createFakeAudioContext()

    const monitor = createAudioMonitor({ reference, self, allowElementSource: false })
    monitor.setState({ mode: 'split-lr', blendReference: 0.7, blendSelf: 0.5 })
    const plan = monitor.apply({ practicing: false })
    expect(plan.route).toBe('native-fallback')
    expect(plan.fallbackReason).toBe('safari-native-audio')
    expect(created.sources.length).toBe(0)
    expect(reference.muted).toBe(false)
    expect(reference.volume).toBeCloseTo(0.7 / 1.2, 6)
    expect(self.muted).toBe(false)
    expect(self.volume).toBeCloseTo(0.5 / 1.2, 6)

    monitor.apply({ practicing: true })
    expect(reference.muted).toBe(true)
    expect(reference.volume).toBeCloseTo(0.35, 6)
    expect(self.muted).toBe(true)
    expect(self.volume).toBe(0)
    expect(context.destination.name).toBe('destination')
  })

  test('createMediaElementSource 拋錯或跨 AudioContext 重複綁定時安全降級', () => {
    const reference = createFakeMedia(false, 1)
    const self = createFakeMedia(true, 0)
    const failing = createFakeAudioContext({ throwOnCreateSource: true })
    const refSource = createFakeNode('ref-src', failing.connections)
    const refGain = failing.context.createGain()
    refSource.connect(refGain).connect(failing.context.destination)

    const monitor = createAudioMonitor({ reference, self, allowElementSource: true })
    monitor.attach({ context: failing.context, referenceSource: refSource, referenceGain: refGain })
    monitor.setState({ mode: 'split-lr' })
    const degraded = monitor.apply()
    expect(degraded.route).toBe('native-fallback')
    expect(degraded.fallbackReason).toBe('no-split-node')
    // 失敗後 plan() 與狀態文字皆須同步回報降級，避免介面仍宣稱耳機左右分軌。
    expect(monitor.plan().route).toBe('native-fallback')
    expect(monitor.plan().fallbackReason).toBe('no-split-node')
    expect(formatMonitorControlStatus(monitor.plan())).not.toContain('左耳老師音樂')

    // 已在第一個 context 綁定成功的 self 元素，換到新 context 時不可再呼叫 createMediaElementSource。
    const ctx1 = createFakeAudioContext()
    const ctx2 = createFakeAudioContext()
    const sharedSelf = createFakeMedia(true, 0)
    const ref1 = createFakeMedia(false, 1)
    const ref1Src = ctx1.context.createMediaElementSource(ref1)
    const ref1Gain = ctx1.context.createGain()
    const m1 = createAudioMonitor({ reference: ref1, self: sharedSelf, allowElementSource: true })
    m1.attach({ context: ctx1.context, referenceSource: ref1Src, referenceGain: ref1Gain })
    m1.setState({ mode: 'split-lr' })
    expect(m1.apply().route).toBe('stereo-panner')

    const ref2 = createFakeMedia(false, 1)
    const ref2Src = ctx2.context.createMediaElementSource(ref2)
    const ref2Gain = ctx2.context.createGain()
    const m2 = createAudioMonitor({ reference: ref2, self: sharedSelf, allowElementSource: true })
    m2.attach({ context: ctx2.context, referenceSource: ref2Src, referenceGain: ref2Gain })
    m2.setState({ mode: 'split-lr' })
    expect(m2.apply().route).toBe('native-fallback')
    expect(m2.plan().fallbackReason).toBe('no-split-node')
    expect(ctx2.created.sources.length).toBe(1)
  })

  test('StereoPanner 與 ChannelMerger 建立或接線途中拋錯時還原直連並降級混音', () => {
    // 1) createStereoPanner 拋錯
    const pannerCreateErr = createFakeAudioContext({ stereoPanner: true, channelMerger: true })
    pannerCreateErr.context.createStereoPanner = () => { throw new Error('boom createStereoPanner') }
    const refA = createFakeMedia(false, 1), selfA = createFakeMedia(true, 0)
    const refSrcA = pannerCreateErr.context.createMediaElementSource(refA)
    const refGainA = pannerCreateErr.context.createGain()
    refSrcA.connect(refGainA).connect(pannerCreateErr.context.destination)
    const mA = createAudioMonitor({ reference: refA, self: selfA, allowElementSource: true })
    mA.attach({ context: pannerCreateErr.context, referenceSource: refSrcA, referenceGain: refGainA })
    mA.setState({ mode: 'split-lr' })
    const resA = mA.apply()
    expect(resA.route).toBe('native-fallback')
    expect(resA.fallbackReason).toBe('no-split-node')
    expect(mA.getGraphRoute()).toBe('direct')
    expect(mA.plan().fallbackReason).toBe('no-split-node')
    expect(pannerCreateErr.connections.filter(c => c.from === 'gain-1' && c.to === 'destination').length).toBe(1)
    expect(pannerCreateErr.connections.filter(c => c.from === 'gain-2' && c.to === 'destination').length).toBe(1)

    // 2) StereoPanner 斷開舊連線後 connect 拋錯
    const pannerConnErr = createFakeAudioContext({ stereoPanner: true, channelMerger: true })
    pannerConnErr.context.createStereoPanner = () => {
      const node = createFakeNode('bad-panner', pannerConnErr.connections)
      node.connect = () => { throw new Error('boom panner connect') }
      return node
    }
    const refB = createFakeMedia(false, 1), selfB = createFakeMedia(true, 0)
    const refSrcB = pannerConnErr.context.createMediaElementSource(refB)
    const refGainB = pannerConnErr.context.createGain()
    refSrcB.connect(refGainB).connect(pannerConnErr.context.destination)
    const mB = createAudioMonitor({ reference: refB, self: selfB, allowElementSource: true })
    mB.attach({ context: pannerConnErr.context, referenceSource: refSrcB, referenceGain: refGainB })
    mB.setState({ mode: 'split-lr' })
    const resB = mB.apply()
    expect(resB.route).toBe('native-fallback')
    expect(mB.getGraphRoute()).toBe('direct')
    expect(pannerConnErr.connections.filter(c => c.from === 'gain-1' && c.to === 'destination').length).toBe(1)
    expect(pannerConnErr.connections.filter(c => c.from === 'gain-2' && c.to === 'destination').length).toBe(1)

    // 3) ChannelMerger 建立後 connect 拋錯
    const mergerConnErr = createFakeAudioContext({ stereoPanner: false, channelMerger: true })
    mergerConnErr.context.createChannelMerger = () => {
      const node = createFakeNode('bad-merger', mergerConnErr.connections)
      node.connect = () => { throw new Error('boom merger connect') }
      return node
    }
    const refC = createFakeMedia(false, 1), selfC = createFakeMedia(true, 0)
    const refSrcC = mergerConnErr.context.createMediaElementSource(refC)
    const refGainC = mergerConnErr.context.createGain()
    refSrcC.connect(refGainC).connect(mergerConnErr.context.destination)
    const mC = createAudioMonitor({ reference: refC, self: selfC, allowElementSource: true })
    mC.attach({ context: mergerConnErr.context, referenceSource: refSrcC, referenceGain: refGainC })
    mC.setState({ mode: 'split-lr' })
    const resC = mC.apply()
    expect(resC.route).toBe('native-fallback')
    expect(resC.fallbackReason).toBe('no-split-node')
    expect(mC.getGraphRoute()).toBe('direct')
    expect(mergerConnErr.connections.filter(c => c.from === 'gain-1' && c.to === 'destination').length).toBe(1)
    expect(mergerConnErr.connections.filter(c => c.from === 'gain-2' && c.to === 'destination').length).toBe(1)
    expect(mergerConnErr.connections.some(c => c.to === 'bad-merger')).toBe(false)
  })
})
