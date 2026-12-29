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
  })
})
