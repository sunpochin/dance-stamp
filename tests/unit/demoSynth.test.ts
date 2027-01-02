/* 檔案用途：驗證內建範例合成、幾何舞者不對稱姿態、Salsa 鼓點、WebM 封裝與不覆蓋護欄。所在層：純單元回歸。主要關聯：web/demo-synth.js、web/library.js、web/recorder.js。 */
import { describe, expect, test } from 'bun:test'
import {
  DEMO_IDS,
  DEMO_SPEC,
  buildDemoLibrary,
  buildOpusHead,
  buildWebm,
  computeDancerPose,
  drawDemoFrame,
  encodeVintSize,
  guardDemoActivation,
  hasDemoRecords,
  hasUserData,
  isDemoId,
  stripDemoRecords,
  synthesizeDemoPair,
  synthesizeSalsaPcm,
} from '../../web/demo-synth.js'
import { newLibrary, validateBackup } from '../../web/library.js'
import { normalizedVideo } from '../../web/recorder.js'

function createUserLibrary() {
  const lib = newLibrary()
  const videoId = crypto.randomUUID()
  const refAssetId = crypto.randomUUID()
  const selfAssetId = crypto.randomUUID()
  const takeId = crypto.randomUUID()
  const recipeId = crypto.randomUUID()
  const moveId = crypto.randomUUID()
  lib.videos.push({ id: videoId, title: '我的真實課程筆記', durationMs: 20_000, revision: 1, teacher: '合成測試老師', danceStyle: 'Salsa' })
  lib.moves.push({ id: moveId, name: 'Cross Body Lead', danceStyle: 'Salsa', status: 'practicing', revision: 1 })
  lib.assets.push(
    { id: refAssetId, videoId, kind: 'reference', byteLength: 512, mimeType: 'video/mp4', durationMs: 20_000, mediaIncluded: false },
    { id: selfAssetId, kind: 'take', byteLength: 256, mimeType: 'video/mp4', durationMs: 20_000, mediaIncluded: false },
  )
  lib.markers.push({ id: crypto.randomUUID(), videoId, startMs: 1_000, endMs: 4_000, title: '第一段轉身', note: '重心穩住', revision: 1, moveId })
  lib.takes.push({ id: takeId, referenceVideoId: videoId, cameraAssetId: selfAssetId, referenceStartMs: 0, referenceEndMs: 10_000, rate: 1, state: 'ready', createdAt: '2026-12-01T00:00:00.000Z' })
  lib.recipes.push({ id: recipeId, takeId, offsetMs: 120, referenceMirror: false, selfMirror: true, layout: 'side-by-side', audioSource: 'reference', revision: 1 })
  return lib
}

function mockCanvasContext() {
  const texts: string[] = []
  const calls: string[] = []
  // 透過 drawDemoFrame 的 Pick<CanvasRenderingContext2D, ...> 介面直接對齊型別，無須強制斷言。
  const ctx: Parameters<typeof drawDemoFrame>[0] = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillRect() { calls.push('fillRect') },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() { calls.push('stroke') },
    fill() { calls.push('fill') },
    arc() {},
    ellipse() { calls.push('ellipse') },
    fillText(value: string) { texts.push(value) },
  }
  return { ctx, texts, calls }
}

describe('內建範例資料與不覆蓋護欄', () => {
  test('DEMO_IDS 全部唯一且符合 UUID 格式，buildDemoLibrary 通過 validateBackup', () => {
    const ids = Object.values(DEMO_IDS)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(isDemoId(id)).toBe(true)

    const full = buildDemoLibrary({
      referenceByteLength: 10_000,
      referenceMimeType: 'video/webm',
      referenceDurationMs: DEMO_SPEC.referenceDurationMs,
      selfByteLength: 10_800,
      selfMimeType: 'video/webm',
      selfDurationMs: DEMO_SPEC.selfDurationMs,
    })
    expect(() => validateBackup(full)).not.toThrow()
    expect(full.videos).toHaveLength(1)
    expect(full.videos[0].beatGrid?.bpm).toBe(160)
    expect(full.markers).toHaveLength(3)
    expect(full.moves).toHaveLength(2)
    expect(full.takes).toHaveLength(1)
    expect(full.recipes).toHaveLength(1)
    expect(full.assets.every(a => a.state === 'session-only' && a.storageKind === 'session' && a.mediaIncluded === false)).toBe(true)
    expect(hasUserData(full)).toBe(false)
    expect(hasDemoRecords(full)).toBe(true)
    expect(hasDemoRecords(createUserLibrary())).toBe(false)

    // 回退路徑 3 秒短片也不能產生超出影片長度的標記。
    const shortDemo = buildDemoLibrary({
      referenceByteLength: 4_000,
      referenceMimeType: 'video/webm',
      referenceDurationMs: 3_000,
      selfByteLength: 4_500,
      selfMimeType: 'video/webm',
      selfDurationMs: 3_400,
    })
    expect(() => validateBackup(shortDemo)).not.toThrow()
    expect(shortDemo.markers.every(m => (m.endMs ?? m.startMs) <= 3_000)).toBe(true)
  })

  test('stripDemoRecords 只清除範例紀錄，100% 保留使用者既有本機資料', () => {
    const userLib = createUserLibrary()
    const snapshot = structuredClone(userLib)
    const demoLib = buildDemoLibrary({
      referenceByteLength: 1000,
      referenceMimeType: 'video/webm',
      referenceDurationMs: 6000,
      selfByteLength: 1200,
      selfMimeType: 'video/webm',
      selfDurationMs: 6400,
    })
    expect(hasUserData(userLib)).toBe(true)

    const merged = structuredClone(userLib)
    for (const table of ['videos', 'assets', 'markers', 'takes', 'recipes', 'exports', 'moves'] as const) {
      merged[table].push(...demoLib[table])
    }
    const cleaned = stripDemoRecords(merged)
    expect(cleaned).toEqual(snapshot)
    expect(hasUserData(cleaned)).toBe(true)
    expect(cleaned.videos.some(v => v.id === DEMO_IDS.videoId)).toBe(false)
    expect(cleaned.assets.some(a => a.id === DEMO_IDS.referenceAssetId || a.id === DEMO_IDS.selfAssetId)).toBe(false)
  })

  test('guardDemoActivation 嚴格阻擋未確認儲存、相機忙碌、編輯草稿與未確認替換', () => {
    expect(guardDemoActivation({ storageBlocked: true }).ok).toBe(false)
    expect(guardDemoActivation({ busy: true }).ok).toBe(false)
    expect(guardDemoActivation({ hasCamera: true }).ok).toBe(false)
    expect(guardDemoActivation({ hasDrafts: true }).ok).toBe(false)
    expect(guardDemoActivation({ hasSessionMedia: true, userConfirmedReplace: false }).ok).toBe(false)
    expect(guardDemoActivation({ hasSessionMedia: true, userConfirmedReplace: true })).toEqual({ ok: true })
    expect(guardDemoActivation({})).toEqual({ ok: true })
  })
})

describe('高對比幾何舞者姿態與渲染', () => {
  test('練習片前 250ms 為準備態，對齊後與示範片拍點一致且保留左右不對稱與鏡像辨識度', () => {
    const refStart = computeDancerPose(0, 'reference')
    const pracPrep = computeDancerPose(0.1, 'practice')
    const pracAligned = computeDancerPose(0.25, 'practice')
    expect(refStart.isPrep).toBe(false)
    expect(refStart.beat).toBe(1)
    expect(pracPrep.isPrep).toBe(true)
    expect(pracAligned.isPrep).toBe(false)
    expect(pracAligned.beat).toBe(1)
    expect(pracAligned.beatInEight).toBe(1)

    // 明確左右手腳方向、鼻尖朝右與左側馬尾點，確保水平鏡像一眼可見。
    expect(refStart.nose.x).toBeGreaterThan(refStart.head.x)
    expect(refStart.ponytail.x).toBeLessThan(refStart.head.x)
    expect(refStart.leftWrist.x).toBeLessThan(refStart.rightWrist.x)

    // 第 2 組八拍中段右臂高舉過頭且兩片有可觀察的高度／步幅差異。
    const refTurn = computeDancerPose(4.2, 'reference')
    const pracTurn = computeDancerPose(4.45, 'practice')
    expect(refTurn.eight).toBe(2)
    expect(pracTurn.eight).toBe(2)
    expect(refTurn.rightWrist.y).toBeLessThan(refTurn.leftWrist.y)
    expect(pracTurn.rightWrist.y).toBeGreaterThan(refTurn.rightWrist.y)
  })

  test('drawDemoFrame 畫出左右標記、8 拍燈條與練習準備提示', () => {
    const refMock = mockCanvasContext()
    drawDemoFrame(refMock.ctx, DEMO_SPEC.width, DEMO_SPEC.height, 0.4, 'reference')
    expect(refMock.texts.some(t => t.includes('示範'))).toBe(true)
    expect(refMock.texts).toContain('L')
    expect(refMock.texts).toContain('R')
    expect(refMock.texts).toContain('1')
    expect(refMock.texts).toContain('8')
    expect(refMock.calls).toContain('ellipse')

    const pracMock = mockCanvasContext()
    drawDemoFrame(pracMock.ctx, DEMO_SPEC.width, DEMO_SPEC.height, 0.05, 'practice')
    expect(pracMock.texts.some(t => t.includes('準備中'))).toBe(true)
  })
})

describe('Salsa 8 拍鼓點合成與 WebM 封裝', () => {
  test('synthesizeSalsaPcm 具確定性、無爆音削波且符合偏移靜音與重拍能量', () => {
    const a = synthesizeSalsaPcm({ durationMs: 6_000, bpm: 160, sampleRate: 48_000, offsetMs: 0 })
    const b = synthesizeSalsaPcm({ durationMs: 6_000, bpm: 160, sampleRate: 48_000, offsetMs: 0 })
    expect(a.length).toBe(288_000)
    expect(a).toEqual(b)

    let peak = 0
    for (let i = 0; i < a.length; i++) {
      expect(Number.isFinite(a[i])).toBe(true)
      const abs = Math.abs(a[i])
      if (abs > peak) peak = abs
    }
    expect(peak).toBeGreaterThan(0.2)
    expect(peak).toBeLessThanOrEqual(0.851)

    // 練習片偏移 250ms 時，前 200ms 應維持靜音。
    const shifted = synthesizeSalsaPcm({ durationMs: 6_400, bpm: 160, sampleRate: 48_000, offsetMs: 250 })
    const headPeak = shifted.subarray(0, 9_600).reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
    const beat1Peak = shifted.subarray(12_000, 16_000).reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
    expect(headPeak).toBe(0)
    expect(beat1Peak).toBeGreaterThan(0.2)
  })

  test('EBML VINT、OpusHead 與 buildWebm 產生可通過 normalizedVideo 辨識的 WebM 容器', async () => {
    expect([...encodeVintSize(0)]).toEqual([0x80])
    expect([...encodeVintSize(126)]).toEqual([0xfe])
    expect([...encodeVintSize(127)]).toEqual([0x40, 0x7f])
    expect([...encodeVintSize(16_382)]).toEqual([0x7f, 0xfe])
    expect(() => encodeVintSize(-1)).toThrow()

    const head = buildOpusHead(48_000, 312)
    expect(head.byteLength).toBe(19)
    expect(new TextDecoder().decode(head.subarray(0, 8))).toBe('OpusHead')
    const view = new DataView(head.buffer)
    expect(view.getUint16(10, true)).toBe(312)
    expect(view.getUint32(12, true)).toBe(48_000)

    const webm = buildWebm({
      width: 480,
      height: 360,
      durationMs: 2_000,
      videoPackets: [
        { timestampMs: 0, key: true, data: new Uint8Array([0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a]) },
        { timestampMs: 1_000, key: true, data: new Uint8Array([0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a]) },
      ],
      audioPackets: [
        { timestampMs: 0, data: new Uint8Array([0xfc, 0x01, 0x02]) },
        { timestampMs: 1_000, data: new Uint8Array([0xfc, 0x03, 0x04]) },
      ],
    })
    expect([...webm.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3])
    const ascii = new TextDecoder('latin1').decode(webm)
    expect(ascii).toContain('webm')
    expect(ascii).toContain('V_VP8')
    expect(ascii).toContain('A_OPUS')
    expect(ascii).toContain('OpusHead')

    const normalized = await normalizedVideo(new Blob([webm], { type: 'application/octet-stream' }))
    expect(normalized.type).toBe('video/webm')

    // 簡易 EBML 解析器：逐一核對容器尺寸、Cluster 時間碼、SimpleBlock 軌號／相對時間／關鍵影格與 Cues 偏移。
    const readVintId = (bytes: Uint8Array, pos: number) => {
      const first = bytes[pos]
      let len = 1
      let mask = 0x80
      while (len <= 4 && (first & mask) === 0) { len++; mask >>= 1 }
      let value = 0
      for (let i = 0; i < len; i++) value = value * 256 + bytes[pos + i]
      return { id: value, len }
    }
    const readVintSize = (bytes: Uint8Array, pos: number) => {
      const first = bytes[pos]
      let len = 1
      let mask = 0x80
      while (len <= 8 && (first & mask) === 0) { len++; mask >>= 1 }
      let value = first & (mask - 1)
      for (let i = 1; i < len; i++) value = value * 256 + bytes[pos + i]
      return { size: value, len }
    }
    const parseChildren = (bytes: Uint8Array, start: number, end: number) => {
      const items: Array<{ id: number; dataStart: number; dataEnd: number; relOffset: number }> = []
      let pos = start
      while (pos < end) {
        const relOffset = pos - start
        const idInfo = readVintId(bytes, pos)
        const sizeInfo = readVintSize(bytes, pos + idInfo.len)
        const dataStart = pos + idInfo.len + sizeInfo.len
        const dataEnd = dataStart + sizeInfo.size
        expect(dataEnd).toBeLessThanOrEqual(end)
        items.push({ id: idInfo.id, dataStart, dataEnd, relOffset })
        pos = dataEnd
      }
      expect(pos).toBe(end)
      return items
    }
    const readUint = (bytes: Uint8Array, start: number, end: number) => {
      let value = 0
      for (let i = start; i < end; i++) value = value * 256 + bytes[i]
      return value
    }

    const top = parseChildren(webm, 0, webm.byteLength)
    expect(top.map(el => el.id)).toEqual([0x1a45dfa3, 0x18538067])
    const seg = top[1]
    const segChildren = parseChildren(webm, seg.dataStart, seg.dataEnd)
    const infoEl = segChildren.find(el => el.id === 0x1549a966)
    expect(infoEl).toBeDefined()
    const infoChildren = parseChildren(webm, infoEl!.dataStart, infoEl!.dataEnd)
    const durationEl = infoChildren.find(el => el.id === 0x4489)
    expect(durationEl).toBeDefined()
    const durView = new DataView(webm.buffer, webm.byteOffset + durationEl!.dataStart, durationEl!.dataEnd - durationEl!.dataStart)
    expect(durView.getFloat64(0, false)).toBe(2_000)

    const clusters = segChildren.filter(el => el.id === 0x1f43b675)
    expect(clusters.length).toBe(2)
    const parsedBlocks: Array<{ clusterTime: number; track: number; relTimeMs: number; key: boolean; payloadLen: number }> = []
    for (const cluster of clusters) {
      const items = parseChildren(webm, cluster.dataStart, cluster.dataEnd)
      const tcEl = items.find(el => el.id === 0xe7)
      expect(tcEl).toBeDefined()
      const clusterTime = readUint(webm, tcEl!.dataStart, tcEl!.dataEnd)
      for (const block of items.filter(el => el.id === 0xa3)) {
        const track = webm[block.dataStart] & 0x7f
        const relTimeMs = new DataView(webm.buffer, webm.byteOffset + block.dataStart + 1, 2).getInt16(0, false)
        const key = (webm[block.dataStart + 3] & 0x80) !== 0
        parsedBlocks.push({ clusterTime, track, relTimeMs, key, payloadLen: block.dataEnd - block.dataStart - 4 })
      }
    }
    expect(parsedBlocks).toEqual([
      { clusterTime: 0, track: 1, relTimeMs: 0, key: true, payloadLen: 6 },
      { clusterTime: 0, track: 2, relTimeMs: 0, key: true, payloadLen: 3 },
      { clusterTime: 1_000, track: 1, relTimeMs: 0, key: true, payloadLen: 6 },
      { clusterTime: 1_000, track: 2, relTimeMs: 0, key: true, payloadLen: 3 },
    ])

    const cuesEl = segChildren.find(el => el.id === 0x1c53bb6b)
    expect(cuesEl).toBeDefined()
    const cuePoints = parseChildren(webm, cuesEl!.dataStart, cuesEl!.dataEnd)
    expect(cuePoints.length).toBe(2)
    cuePoints.forEach((cue, index) => {
      const fields = parseChildren(webm, cue.dataStart, cue.dataEnd)
      const timeEl = fields.find(el => el.id === 0xb3)
      const trackPosEl = fields.find(el => el.id === 0xb7)
      expect(readUint(webm, timeEl!.dataStart, timeEl!.dataEnd)).toBe(index * 1_000)
      const posFields = parseChildren(webm, trackPosEl!.dataStart, trackPosEl!.dataEnd)
      const clusterPosEl = posFields.find(el => el.id === 0xf1)
      expect(readUint(webm, clusterPosEl!.dataStart, clusterPosEl!.dataEnd)).toBe(clusters[index].relOffset)
    })
  })
})

describe('synthesizeDemoPair MediaRecorder 回退與取消清理', () => {
  function withFallbackGlobals(options: {
    failDestinationOnCall?: number
    failResumeOnCall?: number
    closeDelayOnCall?: number
    onCloseSettled?: (callIndex: number) => void
  }) {
    const saved = new Map<string, PropertyDescriptor | undefined>()
    const setGlobal = (key: string, value: unknown) => {
      if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    }
    let ctxCalls = 0
    let closedCount = 0
    let videoTracksStopped = 0
    let audioTracksStopped = 0
    let nowMs = 0
    let rafHandle = 0
    const pendingRaf = new Map<number, () => void>()

    const makeTrack = (kind: 'video' | 'audio') => {
      let ended = false
      return {
        stop() {
          // 同一條音軌可能同時掛在 stream 與 destination.stream，stop() 為冪等，只計數首次停止的唯一軌道。
          if (ended) return
          ended = true
          if (kind === 'video') videoTracksStopped++
          else audioTracksStopped++
        },
      }
    }

    class FakeAudioContext extends EventTarget {
      state = 'running'
      callIndex: number
      constructor() {
        super()
        this.callIndex = ++ctxCalls
        if (options.failResumeOnCall === this.callIndex) this.state = 'suspended'
      }
      createMediaStreamDestination() {
        if (options.failDestinationOnCall === this.callIndex) throw new Error('synthetic destination setup failure')
        const track = makeTrack('audio')
        return { stream: { getTracks: () => [track], getAudioTracks: () => [track] }, disconnect() {} }
      }
      createBuffer(_ch: number, len: number) {
        const data = new Float32Array(len)
        return { getChannelData: () => data }
      }
      createBufferSource() {
        return { buffer: null, connect() {}, start() {}, stop() {}, disconnect() {} }
      }
      async resume() {
        if (options.failResumeOnCall === this.callIndex) throw new Error('synthetic resume failure')
        this.state = 'running'
        this.dispatchEvent(new Event('statechange'))
      }
      async close() {
        if (options.closeDelayOnCall === this.callIndex) {
          await new Promise(resolve => setTimeout(resolve, 25))
        }
        closedCount++
        options.onCloseSettled?.(this.callIndex)
      }
    }

    class FakeMediaRecorder extends EventTarget {
      static isTypeSupported(mime: string) { return mime === 'video/webm' }
      state = 'inactive'
      mimeType = 'video/webm'
      start() {
        this.state = 'recording'
        this.dispatchEvent(new Event('start'))
      }
      stop() {
        this.state = 'inactive'
        queueMicrotask(() => {
          this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }) }))
          this.dispatchEvent(new Event('stop'))
        })
      }
    }

    setGlobal('VideoEncoder', undefined)
    setGlobal('AudioEncoder', undefined)
    setGlobal('AudioContext', FakeAudioContext)
    setGlobal('MediaRecorder', FakeMediaRecorder)
    setGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => mockCanvasContext().ctx,
        captureStream: () => {
          const tracks = [makeTrack('video')]
          return { getTracks: () => tracks, addTrack: (t: ReturnType<typeof makeTrack>) => tracks.push(t) }
        },
      }),
    })
    setGlobal('requestAnimationFrame', (cb: () => void) => {
      const id = ++rafHandle
      pendingRaf.set(id, cb)
      queueMicrotask(() => {
        const fn = pendingRaf.get(id)
        if (!fn) return
        pendingRaf.delete(id)
        nowMs += 3_500
        fn()
      })
      return id
    })
    setGlobal('cancelAnimationFrame', (id: number) => { pendingRaf.delete(id) })
    const origPerfNow = performance.now.bind(performance)
    performance.now = () => nowMs

    return {
      stats: () => ({ ctxCalls, closedCount, videoTracksStopped, audioTracksStopped }),
      restore() {
        performance.now = origPerfNow
        for (const [key, desc] of saved.entries()) {
          if (desc) Object.defineProperty(globalThis, key, desc)
          else Reflect.deleteProperty(globalThis, key)
        }
      },
    }
  }

  test('無 WebCodecs 時自動回退 MediaRecorder，產出 3.0s / 3.4s 雙片並正常關閉資源', async () => {
    const env = withFallbackGlobals({})
    try {
      const result = await synthesizeDemoPair()
      expect(result.engine).toBe('mediarecorder')
      expect(result.referenceDurationMs).toBe(3_000)
      expect(result.selfDurationMs).toBe(3_400)
      expect(result.offsetMs).toBe(DEMO_SPEC.practiceOffsetMs)
      expect(result.referenceFile.size).toBeGreaterThan(0)
      expect(result.selfFile.size).toBeGreaterThan(0)
      expect(env.stats()).toEqual({ ctxCalls: 2, closedCount: 2, videoTracksStopped: 2, audioTracksStopped: 2 })
    } finally {
      env.restore()
    }
  })

  test('設定階段拋錯仍關閉 AudioContext 與視訊軌道，且兄弟片拒絕前等待另一片完成非同步清理', async () => {
    const envSetup = withFallbackGlobals({ failDestinationOnCall: 1 })
    try {
      await expect(synthesizeDemoPair()).rejects.toThrow('synthetic destination setup failure')
      expect(envSetup.stats().closedCount).toBe(2)
      expect(envSetup.stats().videoTracksStopped).toBe(2)
    } finally {
      envSetup.restore()
    }

    const events: string[] = []
    const envSibling = withFallbackGlobals({
      failResumeOnCall: 1,
      closeDelayOnCall: 2,
      onCloseSettled: callIndex => events.push(`closed:${callIndex}`),
    })
    try {
      await expect(synthesizeDemoPair()).rejects.toThrow('synthetic resume failure')
      events.push('caller-resumed')
      expect(events).toContain('closed:1')
      expect(events).toContain('closed:2')
      expect(events.indexOf('closed:2')).toBeLessThan(events.indexOf('caller-resumed'))
    } finally {
      envSibling.restore()
    }
  })
})
