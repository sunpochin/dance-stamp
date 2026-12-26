/* 檔案用途：驗證 Safari 有界音訊的格式、時間與釋放護欄。所在層：媒體單元回歸。主要關聯：web/local-audio.js、RECORD_COMPARE.md。 */
import { afterEach, expect, test } from 'bun:test'
import { audioBudget, audioReady, decodeLocalAudio, readAudioTrack, safariAudio } from '../../web/local-audio.js'

const be = (...values: number[]) => Buffer.concat(values.map(n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b }))
const box = (name: string, ...data: Uint8Array[]) => { const body = Buffer.concat(data); return Buffer.concat([be(body.length + 8), Buffer.from(name), body]) }
function fixture(options: {silent?: boolean, samples?: number, packet?: number, edit?: number, editDuration?: number, delay?: number, codec?: number, offset?: number, fragment?: boolean, mp4aVersion?: number, wave?: boolean, frma?: string, drefType?: string, drefPayload?: Uint8Array} = {}) {
  const n = options.samples ?? 12, packet = options.packet ?? 4, edit = options.edit ?? 1024
  const mdat = box('mdat', Buffer.alloc(n * Math.min(packet, 4))), hdlr = box('hdlr', be(0, 0), Buffer.from(options.silent ? 'vide' : 'soun'))
  const asc = Buffer.from([options.codec ?? 0x11, 0x90]), esds = box('esds', be(0), Buffer.from([3, 22, 0, 1, 0, 4, 17, 0x40, 0x15]), Buffer.alloc(11), Buffer.from([5, 2]), asc)
  const mp4aVersion = options.mp4aVersion ?? 0
  const entry = Buffer.alloc(mp4aVersion === 1 ? 44 : 28); entry.writeUInt16BE(1, 6); entry.writeUInt16BE(mp4aVersion, 8)
  const waveChild = options.wave ? box('wave', ...(options.frma ? [box('frma', Buffer.from(options.frma))] : []), box('mp4a', be(0)), esds, Buffer.from([0, 0, 0, 8, 0, 0, 0, 0])) : esds
  const stbl = box('stbl', box('stsd', be(0, 1), box('mp4a', entry, waveChild)), box('stts', be(0, 1, n, 1024)), box('stsc', be(0, 1, 1, n, 1)), box('stsz', be(0, packet, n)), box('stco', be(0, 1, options.offset ?? 8)))
  const drefEntry = box(options.drefType ?? 'url ', options.drefPayload ?? be(1))
  const minf = box('minf', box('dinf', box('dref', be(0, 1), drefEntry)), stbl)
  const segmentDuration = options.editDuration ?? (n * 1024 - edit)
  const edits = options.delay ? be(0, 2, options.delay, -1, 0x10000, segmentDuration, edit, 0x10000) : be(0, 1, segmentDuration, edit, 0x10000)
  const trak = box('trak', box('edts', box('elst', edits)), box('mdia', box('mdhd', be(0, 0, 0, 48000, n * 1024, 0)), hdlr, minf))
  const moov = box('moov', box('mvhd', be(0, 0, 0, 48000, n * 1024, 0)), trak, ...(options.fragment ? [box('mvex')] : []))
  return new Blob([mdat, moov])
}
const signal = () => new AbortController().signal
test('只針對 WebKit 選相容聲路（含 iOS EdgiOS／CriOS），桌面與 Android 瀏覽器不縮減原能力', () => {
  expect(safariAudio('AppleWebKit Safari')).toBe(true)
  expect(safariAudio('AppleWebKit CriOS Mobile Safari')).toBe(true)
  expect(safariAudio('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/120.0.2210.126 Mobile/15E148 Safari/605.1.15')).toBe(true)
  expect(safariAudio('AppleWebKit Chrome Safari')).toBe(false)
  expect(safariAudio('AppleWebKit Edg/120.0.0.0 Safari')).toBe(false)
  expect(safariAudio('Android AppleWebKit EdgA/120.0.0.0 Safari')).toBe(false)
  expect(safariAudio('Android AppleWebKit Safari')).toBe(false)
})
test('AAC edit list 保留來源零點，僅跳讀封包與有界 moov', async () => {
  const file = fixture(), reads: number[] = [], slice = file.slice.bind(file)
  file.slice = (start, end, type) => { reads.push((end ?? file.size) - (start ?? 0)); return slice(start, end, type) }
  const track = (await readAudioTrack(file, signal()))!
  expect(track.times[0]).toBeCloseTo(-1024 / 48000)
  expect(track.times[1]).toBe(0); expect(track.config.numberOfChannels).toBe(2)
  expect(track.offsets[11]).toBe(52); expect(Math.max(...reads)).toBeLessThan(file.size)
  expect(await readAudioTrack(fixture({ silent: true }), signal())).toBeNull()
  // extended-size atom 不是另一種 codec；有效 64-bit 長度可略過，超出安全整數則必須拒絕。
  const wide = Buffer.alloc(16); wide.writeUInt32BE(1); wide.write('free', 4); wide.writeBigUInt64BE(16n, 8)
  expect((await readAudioTrack(new Blob([wide, fixture({ offset: 24 })]), signal()))!.offsets[0]).toBe(24)
  wide.writeBigUInt64BE(BigInt(Number.MAX_SAFE_INTEGER) + 1n, 8)
  await expect(readAudioTrack(new Blob([wide]), signal())).rejects.toThrow('Safari')
})
test('超額 metadata、封包、sample 數、offset、fragment、不支援 codec 與壞結構安全拒絕', async () => {
  const inputs = [new Blob([be(audioBudget.metadata + 1), Buffer.from('moov'), Buffer.alloc(8)]), fixture({ packet: audioBudget.packet + 1 }), fixture({ samples: 250001 }), fixture({ offset: 1 }), fixture({ fragment: true }), fixture({ codec: 0x29 }), new Blob([be(7), Buffer.from('mdat')])]
  for (const input of inputs) await expect(readAudioTrack(input, signal())).rejects.toThrow('Safari')
  const truncated = fixture(); await expect(readAudioTrack(truncated.slice(0, truncated.size - 1), signal())).rejects.toThrow()
  let largestRead = 0
  const oversized = { size: audioBudget.metadata + 1, slice: (start: number, end: number) => { largestRead = Math.max(largestRead, end - start); return new Blob([be(audioBudget.metadata + 1), Buffer.from('moov'), be(0, 0)]) } } as Blob
  await expect(readAudioTrack(oversized, signal())).rejects.toThrow('Safari'); expect(largestRead).toBe(16)
})

const original = { decoder: globalThis.AudioDecoder, chunk: globalThis.EncodedAudioChunk }
afterEach(() => { globalThis.AudioDecoder = original.decoder; globalThis.EncodedAudioChunk = original.chunk })
function environment(options: {fail?: boolean, onFlush?: () => void, rate?: number, copyFail?: boolean, decoderError?: boolean, overlapReset?: boolean, oneAtATime?: boolean, stall?: boolean, onFull?: (decoder: any) => void} = {}) {
  const audit = { submitted: 0, live: 0, max: 0, closed: 0, framesClosed: 0, flushes: 0, allocations: [] as number[] }
  class Decoder {
    static async isConfigSupported() { return { supported: true } }
    state = 'configured'; callbacks: any; queue: any[] = []; lostOverlap = false
    constructor(callbacks: any) { this.callbacks = callbacks }
    configure() {}
    decode(chunk: any) {
      audit.submitted++; this.queue.push(chunk); audit.max = Math.max(audit.max, ++audit.live)
      if (this.queue.length === audioBudget.batch) {
        options.onFull?.(this)
        if (!options.stall) queueMicrotask(() => this.drain(options.oneAtATime ? 1 : this.queue.length))
      }
    }
    drain(count: number) {
      for (const chunk of this.queue.splice(0, count)) {
        const disrupted = this.lostOverlap; this.lostOverlap = false
        this.callbacks.output({ timestamp: chunk.timestamp, sampleRate: options.rate ?? 48000, numberOfChannels: 2, numberOfFrames: 1024, copyTo: (pcm: Float32Array) => { if (options.copyFail) throw new Error('synthetic PCM copy failure'); pcm.fill(options.overlapReset && disrupted ? 0 : chunk.timestamp >= 0 ? 0.25 : -0.25) }, close: () => { audit.framesClosed++ } })
        audit.live--
      }
    }
    async flush() {
      audit.flushes++; options.onFlush?.(); this.drain(this.queue.length)
      // 模擬已由原生對照重現的 AAC 重疊窗斷點，讓回歸核對真正 PCM 連續性。
      this.lostOverlap = true
      if (options.decoderError) this.callbacks.error(new Error('synthetic native decoder error'))
      if (options.fail) throw new Error('synthetic decoder failure')
    }
    close() { this.state = 'closed'; this.queue = []; audit.live = 0; audit.closed++ }
  }
  globalThis.AudioDecoder = Decoder as any
  globalThis.EncodedAudioChunk = class { constructor(data: object) { Object.assign(this, data) } } as any
  const context = { createBuffer: (channels: number, frames: number) => { audit.allocations.push(channels * frames * 4); const data = Array.from({ length: channels }, () => new Float32Array(frames)); return { getChannelData: (i: number) => data[i] } } } as any
  return { context, audit }
}
test('固定片段 PCM、每批最多八包、依來源 edit 時戳裁入；重試換片不沿用舊音訊', async () => {
  const { context, audit } = environment(), file = fixture()
  const buffer = await decodeLocalAudio(file, context, 0, 0.1, signal())
  expect(buffer!.getChannelData(0)[0]).toBe(0.25)
  expect(audit.allocations).toEqual([2 * 4800 * 4]); expect(audit.max).toBeLessThanOrEqual(8)
  expect(audit.framesClosed).toBe(audit.submitted); expect(audit.closed).toBe(1)
  await decodeLocalAudio(fixture({ edit: 0 }), context, 0.02, 0.1, signal())
  expect(audit.closed).toBe(2); expect(audit.allocations.length).toBe(2)
})
test('原生逐包交付時仍保留八包上限與連續 PCM，只在片段尾端 flush', async () => {
  const { context, audit } = environment({ overlapReset: true, oneAtATime: true })
  const buffer = await decodeLocalAudio(fixture({ samples: 64 }), context, 0, 1, signal())
  expect(buffer!.getChannelData(0).every(value => value === 0.25)).toBe(true)
  expect(buffer!.getChannelData(1).every(value => value === 0.25)).toBe(true)
  expect(audit.max).toBe(8); expect(audit.flushes).toBe(1)
  expect(audit.framesClosed).toBe(audit.submitted); expect(audit.closed).toBe(1); expect(audit.live).toBe(0)
})
test('八包尚未交付時取消會立即關閉，不再讀下一包或留下等待', async () => {
  const controller = new AbortController(), { context, audit } = environment({ stall: true, onFull: () => queueMicrotask(() => controller.abort()) })
  await expect(decodeLocalAudio(fixture({ samples: 64 }), context, 0, 1, controller.signal)).rejects.toThrow()
  expect(audit.submitted).toBe(8); expect(audit.closed).toBe(1); expect(audit.live).toBe(0); expect(audit.flushes).toBe(0)
})
test('滿額等待遇到原生解碼錯誤就拒絕並 close，不等待額外輸出', async () => {
  const { context, audit } = environment({ stall: true, onFull: decoder => queueMicrotask(() => decoder.callbacks.error(new Error('synthetic queued decode failure'))) })
  await expect(decodeLocalAudio(fixture({ samples: 64 }), context, 0, 1, signal())).rejects.toThrow('Safari')
  expect(audit.submitted).toBe(8); expect(audit.closed).toBe(1); expect(audit.live).toBe(0); expect(audit.flushes).toBe(0)
})
test('八包永不交付沿原十秒期限拒絕，重試使用新的 decoder', async () => {
  const timer = globalThis.setTimeout, { context, audit } = environment({ stall: true })
  // 僅壓縮測試鐘；產品的準備期限與資源額度不變。
  globalThis.setTimeout = ((callback: any, delay: number, ...args: any[]) => timer(callback, delay === 10000 ? 1 : delay, ...args)) as typeof setTimeout
  try { await expect(decodeLocalAudio(fixture({ samples: 64 }), context, 0, 1, signal())).rejects.toThrow('音訊準備逾時') }
  finally { globalThis.setTimeout = timer }
  expect(audit.submitted).toBe(8); expect(audit.closed).toBe(1); expect(audit.live).toBe(0)
  const retry = environment()
  expect(await decodeLocalAudio(fixture(), retry.context, 0, .1, signal())).not.toBeNull()
  expect(retry.audit.closed).toBe(1)
})
test('前置空 edit 的靜音不能混入已被正常 edit 丟棄的 AAC，片段從空白中途開始亦同', async () => {
  const { context, audit } = environment(), file = fixture({ samples: 120, edit: 48000, delay: 96000 })
  // 來源前一秒雖須送解碼器恢復狀態，呈現時間兩秒前仍必須完全無聲。
  for (const start of [0, 1.5]) {
    const buffer = await decodeLocalAudio(file, context, start, 2.5 - start, signal())
    for (const channel of [0, 1]) {
      const pcm = buffer!.getChannelData(channel), boundary = (2 - start) * 48000
      expect(pcm.subarray(0, boundary).every(x => x === 0)).toBe(true)
      expect(pcm[boundary]).toBe(0.25)
      expect(pcm[boundary + 1024]).toBe(0.25)
    }
  }
  expect(audit.closed).toBe(2); expect(audit.framesClosed).toBe(audit.submitted)
})
test('預先取消、解碼取消、原生錯誤與輸出規格不符都 close，壞輸出不冒充靜音', async () => {
  const aborted = new AbortController(); aborted.abort()
  const first = environment(); await expect(decodeLocalAudio(fixture(), first.context, 0, .1, aborted.signal)).rejects.toThrow(); expect(first.audit.allocations).toEqual([])
  // 原生 PCM 複製也可能丟例外；必須拒絕壞輸出並關閉 frame，不能當靜音成功。
  for (const mode of ['abort', 'fail', 'rate', 'copy', 'callback']) {
    const controller = new AbortController(), { context, audit } = environment({ onFlush: mode === 'abort' ? () => controller.abort() : undefined, fail: mode === 'fail', rate: mode === 'rate' ? 96000 : 48000, copyFail: mode === 'copy', decoderError: mode === 'callback' })
    await expect(decodeLocalAudio(fixture(), context, 0, .1, controller.signal)).rejects.toThrow()
    expect(audit.closed).toBe(1); expect(audit.live).toBe(0)
    expect(audit.framesClosed).toBe(mode === 'abort' ? 0 : audit.submitted)
  }
})
test('完整五分鐘 PCM 不受舊封包上限截斷，仍逐批解碼並關閉資源', async () => {
  const { context, audit } = environment({ oneAtATime: true })
  // 真正跑完 14,000 多包與 PCM 尾端，避免只放寬秒數卻在最後仍被舊 2900 包護欄拒絕。
  const buffer = await decodeLocalAudio(fixture({ samples: Math.ceil(300 * 48000 / 1024) + 1 }), context, 0, 300, signal())
  expect(audit.allocations).toEqual([115_200_000])
  for (const channel of [0, 1]) {
    const pcm = buffer!.getChannelData(channel)
    expect(pcm.length).toBe(14_400_000)
    for (const index of [0, 7_200_000, pcm.length - 1]) expect(pcm[index]).toBe(0.25)
  }
  expect(audit.submitted).toBeGreaterThan(2900)
  expect(audit.max).toBe(8); expect(audit.flushes).toBe(1)
  expect(audit.framesClosed).toBe(audit.submitted); expect(audit.closed).toBe(1); expect(audit.live).toBe(0)
})
test('合法無音軌不配置 PCM；超過五分鐘在解析前拒絕；等待 recorder 可取消且移除監聽', async () => {
  const { context, audit } = environment()
  expect(await decodeLocalAudio(fixture({ silent: true }), context, 0, 1, signal())).toBeNull()
  await expect(decodeLocalAudio(fixture(), context, 0, 300.001, signal())).rejects.toThrow('Safari'); expect(audit.allocations).toEqual([])
  const controller = new AbortController(), pending = audioReady(new Promise(() => {}), controller.signal)
  controller.abort(); await expect(pending).rejects.toThrow()
})
test('原生音訊承諾永不完成時以逾時結束等待並撤除取消監聽', async () => {
  const timer = globalThis.setTimeout, controller = new AbortController()
  // 只壓縮本案例的十秒等待，不更改產品期限或解碼結果。
  globalThis.setTimeout = ((callback: any, delay: number, ...args: any[]) => timer(callback, delay === 10000 ? 1 : delay, ...args)) as typeof setTimeout
  try { await expect(audioReady(new Promise(() => {}), controller.signal)).rejects.toThrow('音訊準備逾時'); controller.abort() }
  finally { globalThis.setTimeout = timer }
})
test('elst segment_duration 為 0（開放結尾）須播至音軌尾端，不可靜默輸出全靜音', async () => {
  const { context } = environment()
  const openEnded = fixture({ samples: 64, edit: 1024, editDuration: 0 })
  const track = (await readAudioTrack(openEnded, signal()))!
  expect(track.audioStart).toBe(0)
  expect(track.audioEnd).toBeCloseTo((64 * 1024 - 1024) / 48000)
  const buffer = (await decodeLocalAudio(openEnded, context, 0, 0.5, signal()))!
  expect(buffer.getChannelData(0).every(x => x === 0.25)).toBe(true)
  // 前置空 edit 後接 segment_duration=0 亦須保留前置靜音並完整播出後續音訊。
  const delayedOpen = fixture({ samples: 120, edit: 48000, delay: 96000, editDuration: 0 })
  const delayedBuffer = (await decodeLocalAudio(delayedOpen, context, 0, 2.5, signal()))!
  const pcm = delayedBuffer.getChannelData(0), boundary = 2 * 48000
  expect(pcm.subarray(0, boundary).every(x => x === 0)).toBe(true)
  expect(pcm[boundary]).toBe(0.25)
  expect(pcm[pcm.length - 1]).toBe(0.25)
})
test('支援 QuickTime／iPhone MOV 的 mp4a v1（直屬與 wave）及自包含 alis，仍拒絕 v2／非 mp4a frma／外部參照', async () => {
  const directV1 = (await readAudioTrack(fixture({ mp4aVersion: 1 }), signal()))!
  expect(directV1.config.codec).toBe('mp4a.40.2')
  expect(directV1.config.sampleRate).toBe(48000)
  const qtMov = (await readAudioTrack(fixture({ mp4aVersion: 1, wave: true, frma: 'mp4a', drefType: 'alis' }), signal()))!
  expect(qtMov.config.numberOfChannels).toBe(2)
  // 仍須拒絕 QuickTime v2、偽裝格式 frma、mp4a v0 混用 wave，以及帶有外部路徑或旗標非 1 的 alis／url 。
  await expect(readAudioTrack(fixture({ mp4aVersion: 2 }), signal())).rejects.toThrow('Safari')
  await expect(readAudioTrack(fixture({ mp4aVersion: 1, wave: true, frma: 'enca' }), signal())).rejects.toThrow('Safari')
  await expect(readAudioTrack(fixture({ mp4aVersion: 0, wave: true }), signal())).rejects.toThrow('Safari')
  await expect(readAudioTrack(fixture({ drefType: 'alis', drefPayload: be(0) }), signal())).rejects.toThrow('Safari')
  await expect(readAudioTrack(fixture({ drefType: 'alis', drefPayload: Buffer.concat([be(1), Buffer.from('ext')]) }), signal())).rejects.toThrow('Safari')
})
