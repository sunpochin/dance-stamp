/* 檔案用途：驗證離線「練舞小卡 QR Code」白名單編解碼、UTF-8 體積守門、惡意輸入防禦、純 JS QR ISO/IEC 18004 結構與 RS 驗證及匯入冪等性。所在層：純資料邏輯與靜態整合單元測試。主要關聯：web/qr-note-card.js、web/library.js、web/index.html、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import {
  MAX_QR_CARD_BYTES,
  MAX_QR_MARKERS,
  MAX_QR_MARKER_NOTE_LENGTH,
  MAX_QR_TIME_MS,
  QR_CARD_FORMAT,
  QR_CARD_SCHEMA_VERSION,
  buildQrNoteCardSvg,
  buildQrNoteCardSvgElement,
  createQrCodeSvgElement,
  decodeQrNoteCard,
  encodeQrNoteCard,
  encodeQrMatrix,
  qrCardToShareLibrary,
  renderQrCodeSvg,
} from '../../web/qr-note-card.js'
import { newLibrary, planBackupImport, validateBackup } from '../../web/library.js'
import { webFiles } from '../../scripts/web-assets.ts'

// 獨立實作 ISO/IEC 18004 解碼驗證器：從產出的模組矩陣反解遮罩、讀取交錯碼字並檢查全部 RS 症候群為 0。
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_EXP[i + 255] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
}

const EC_CW = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
}
const NUM_BLOCKS = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
}

function alignCoords(version: number): number[] {
  if (version === 1) return []
  const n = Math.floor(version / 7) + 2
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2
  const out = [6]
  for (let pos = version * 4 + 10; out.length < n; pos -= step) out.splice(1, 0, pos)
  return out
}

function verifyAndDecodeQrMatrix(qr: { version: number; size: number; modules: Uint8Array; ecc: 'L' | 'M'; mask: number }): string {
  const { version, size, modules, ecc, mask } = qr
  expect(size).toBe(version * 4 + 17)
  const at = (x: number, y: number) => modules[y * size + x]

  // 1. 驗證三個角落 Finder Pattern 與 1px 白色隔離帶。
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx
        const y = cy + dy
        if (x < 0 || x >= size || y < 0 || y >= size) continue
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        expect(at(x, y)).toBe(dist !== 2 && dist !== 4 ? 1 : 0)
      }
    }
  }

  // 2. 驗證時序圖案與固定暗點。
  for (let i = 8; i < size - 8; i++) {
    expect(at(6, i)).toBe(i % 2 === 0 ? 1 : 0)
    expect(at(i, 6)).toBe(i % 2 === 0 ? 1 : 0)
  }
  expect(at(8, size - 8)).toBe(1)

  // 3. 讀取並驗證 15-bit 格式資訊 BCH。
  let fmt1 = 0
  for (let i = 0; i <= 5; i++) fmt1 |= at(8, i) << i
  fmt1 |= at(8, 7) << 6
  fmt1 |= at(8, 8) << 7
  fmt1 |= at(7, 8) << 8
  for (let i = 9; i < 15; i++) fmt1 |= at(14 - i, 8) << i
  const unmaskedFmt = fmt1 ^ 0x5412
  let rem = unmaskedFmt
  for (let b = 14; b >= 10; b--) {
    if ((rem >>> b) & 1) rem ^= 0x537 << (b - 10)
  }
  expect(rem).toBe(0)
  const decodedEcc = (unmaskedFmt >>> 13) & 0x3
  const decodedMask = (unmaskedFmt >>> 10) & 0x7
  expect(decodedEcc).toBe(ecc === 'L' ? 1 : 0)
  expect(decodedMask).toBe(mask)

  // 4. 若版本 >= 7，驗證 18-bit 版本資訊 Golay 碼。
  if (version >= 7) {
    let verBits = 0
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      expect(at(a, b)).toBe(at(b, a))
      verBits |= at(a, b) << i
    }
    expect(verBits >>> 12).toBe(version)
    let vRem = verBits
    for (let b = 17; b >= 12; b--) {
      if ((vRem >>> b) & 1) vRem ^= 0x1f25 << (b - 12)
    }
    expect(vRem).toBe(0)
  }

  // 5. 標記非資料功能區，依蛇形順序讀取並反遮罩還原碼字。
  const isFunc = new Uint8Array(size * size)
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx
        const y = cy + dy
        if (x >= 0 && x < size && y >= 0 && y < size) isFunc[y * size + x] = 1
      }
    }
  }
  for (let i = 0; i < size; i++) {
    isFunc[i * size + 6] = 1
    isFunc[6 * size + i] = 1
  }
  const coords = alignCoords(version)
  for (let i = 0; i < coords.length; i++) {
    for (let j = 0; j < coords.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          isFunc[(coords[j] + dy) * size + (coords[i] + dx)] = 1
        }
      }
    }
  }
  for (let i = 0; i <= 8; i++) {
    isFunc[i * size + 8] = 1
    isFunc[8 * size + i] = 1
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8 * size + (size - 1 - i)] = 1
    isFunc[(size - 1 - i) * size + 8] = 1
  }
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      isFunc[b * size + a] = 1
      isFunc[a * size + b] = 1
    }
  }

  const maskFn = (x: number, y: number) => {
    switch (mask) {
      case 0: return ((x + y) % 2) === 0
      case 1: return (y % 2) === 0
      case 2: return (x % 3) === 0
      case 3: return ((x + y) % 3) === 0
      case 4: return ((Math.floor(x / 3) + Math.floor(y / 2)) % 2) === 0
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0
      case 6: return ((((x * y) % 2) + ((x * y) % 3)) % 2) === 0
      case 7: return ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0
      default: return false
    }
  }

  const bits: number[] = []
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (isFunc[y * size + x]) continue
        const bit = at(x, y) ^ (maskFn(x, y) ? 1 : 0)
        bits.push(bit)
      }
    }
  }

  const totalCw = Math.floor(bits.length / 8)
  const interleaved = new Uint8Array(totalCw)
  for (let i = 0; i < totalCw; i++) {
    let val = 0
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b]
    interleaved[i] = val
  }

  // 6. 反交錯並對每個區塊檢驗全部 Reed-Solomon 症候群皆為 0。
  const numBlocks = NUM_BLOCKS[ecc][version]
  const ecLen = EC_CW[ecc][version]
  const numShort = numBlocks - (totalCw % numBlocks)
  const shortLen = Math.floor(totalCw / numBlocks)
  const dataBlocks = Array.from({ length: numBlocks }, (_, i) => new Uint8Array(shortLen - ecLen + (i < numShort ? 0 : 1)))
  const eccBlocks = Array.from({ length: numBlocks }, () => new Uint8Array(ecLen))

  let idx = 0
  const maxDataLen = shortLen - ecLen + (numShort < numBlocks ? 1 : 0)
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b].length) dataBlocks[b][i] = interleaved[idx++]
    }
  }
  for (let i = 0; i < ecLen; i++) {
    for (let b = 0; b < numBlocks; b++) eccBlocks[b][i] = interleaved[idx++]
  }

  for (let b = 0; b < numBlocks; b++) {
    const fullBlock = new Uint8Array(dataBlocks[b].length + ecLen)
    fullBlock.set(dataBlocks[b])
    fullBlock.set(eccBlocks[b], dataBlocks[b].length)
    for (let rootIdx = 0; rootIdx < ecLen; rootIdx++) {
      const root = GF_EXP[rootIdx]
      let evalVal = 0
      for (const byte of fullBlock) {
        evalVal = (evalVal === 0 ? 0 : GF_EXP[(GF_LOG[evalVal] + GF_LOG[root]) % 255]) ^ byte
      }
      expect(evalVal).toBe(0)
    }
  }

  // 7. 重組資料位元流並解出 Byte mode UTF-8 字串。
  const dataBits: number[] = []
  for (const block of dataBlocks) {
    for (const byte of block) {
      for (let bit = 7; bit >= 0; bit--) dataBits.push((byte >>> bit) & 1)
    }
  }
  const readInt = (pos: number, len: number) => {
    let val = 0
    for (let i = 0; i < len; i++) val = (val << 1) | dataBits[pos + i]
    return val
  }
  expect(readInt(0, 4)).toBe(0b0100)
  const countBits = version <= 9 ? 8 : 16
  const byteCount = readInt(4, countBits)
  const outBytes = new Uint8Array(byteCount)
  let bitPos = 4 + countBits
  for (let i = 0; i < byteCount; i++) {
    outBytes[i] = readInt(bitPos, 8)
    bitPos += 8
  }
  return new TextDecoder().decode(outBytes)
}

describe('練舞小卡 UTF-8 繁體中文往返編解碼與白名單欄位', () => {
  test('支援 176 BPM、第一拍 2.4 秒與繁體中文標記往返編解碼', () => {
    const encoded = encodeQrNoteCard({
      title: 'Salsa Shine 課後複習（第 1 段）',
      bpm: 176,
      firstBeatMs: 2400,
      countInBeats: 4,
      markers: [
        { startMs: 2400, endMs: 5127, title: '第 1 拍起步', note: '重心先穩住，不要搶拍' },
        { startMs: 3764, title: '第 5 拍收手', note: '左手收回腰側\n保持視線看前方💃' },
      ],
    })

    expect(encoded.payload.format).toBe(QR_CARD_FORMAT)
    expect(encoded.payload.schemaVersion).toBe(QR_CARD_SCHEMA_VERSION)
    expect(encoded.byteLength).toBeLessThanOrEqual(MAX_QR_CARD_BYTES)
    expect(new TextEncoder().encode(encoded.json).length).toBe(encoded.byteLength)

    const decoded = decodeQrNoteCard(encoded.json)
    expect(decoded).toEqual({
      format: QR_CARD_FORMAT,
      schemaVersion: QR_CARD_SCHEMA_VERSION,
      title: 'Salsa Shine 課後複習（第 1 段）',
      bpm: 176,
      firstBeatMs: 2400,
      countInBeats: 4,
      markers: [
        { startMs: 2400, endMs: 5127, title: '第 1 拍起步', note: '重心先穩住，不要搶拍' },
        { startMs: 3764, title: '第 5 拍收手', note: '左手收回腰側\n保持視線看前方💃' },
      ],
    })
  })

  test('支援只有 BeatGrid（零標記）或只有標記（無 BPM）的小卡', () => {
    const beatOnly = decodeQrNoteCard(
      encodeQrNoteCard({ title: 'Bachata 基礎節拍', bpm: 124.5, firstBeatMs: 850, markers: [] }).json,
    )
    expect(beatOnly.bpm).toBe(124.5)
    expect(beatOnly.firstBeatMs).toBe(850)
    expect(beatOnly.markers).toEqual([])

    const markerOnly = decodeQrNoteCard(
      encodeQrNoteCard({ title: '純標記筆記', markers: [{ startMs: 1200, title: '轉身換手' }] }).json,
    )
    expect(markerOnly.bpm).toBeUndefined()
    expect(markerOnly.firstBeatMs).toBeUndefined()
    expect(markerOnly.markers).toEqual([{ startMs: 1200, title: '轉身換手', note: '' }])
  })

  test('編碼端嚴格排除影片、原檔名、裝置識別、OAuth token 與雲端網址等私人欄位', () => {
    const dirtyInput = {
      title: '雙人練習重點',
      bpm: 168,
      firstBeatMs: 1200,
      originalName: 'IMG_secret_class.mov',
      deviceId: 'iphone-hardware-id-12345',
      oauthToken: 'ya29.synthetic_oauth_token_value',
      cloudUrl: 'https://drive.google.com/file/d/private123',
      videoData: 'base64-video-bytes',
      teacher: '私密老師姓名',
      recordedDate: '2026-10-01',
      markers: [
        {
          startMs: 1200,
          title: '右轉八拍',
          note: '肩膀放鬆',
          moveId: 'move-uuid-should-not-leak',
          originalName: 'marker-secret.mp4',
          deviceHandle: { path: '/Users/example/secret.mov' },
        },
      ],
    }

    const encoded = encodeQrNoteCard(dirtyInput)
    for (const forbidden of [
      'IMG_secret_class.mov',
      'iphone-hardware-id-12345',
      'ya29.synthetic_oauth_token_value',
      'drive.google.com',
      'base64-video-bytes',
      '私密老師姓名',
      '2026-10-01',
      'move-uuid-should-not-leak',
      'marker-secret.mp4',
      'deviceHandle',
      'originalName',
      'deviceId',
      'oauthToken',
      'cloudUrl',
      'videoData',
    ]) {
      expect(encoded.json).not.toContain(forbidden)
    }
  })
})

describe('容量上限明確拒絕且絕不靜默截斷', () => {
  test('剛好落在 1,800 bytes UTF-8 上限內不截斷文字', () => {
    const markers = Array.from({ length: 12 }, (_, idx) => ({
      startMs: idx * 2000,
      title: `第 ${idx + 1} 段動作`,
      note: '收手穩定重心',
    }))
    const encoded = encodeQrNoteCard({
      title: '接近容量邊界測試',
      bpm: 176,
      firstBeatMs: 2400,
      markers,
    })
    expect(encoded.byteLength).toBeLessThanOrEqual(MAX_QR_CARD_BYTES)
    const decoded = decodeQrNoteCard(encoded.json)
    expect(decoded.markers).toHaveLength(12)
    expect(decoded.markers[11].note).toBe('收手穩定重心')
  })

  test('超過 ~1.8 KB UTF-8 時明確拋錯要求減少標記數量，不靜默截斷', () => {
    const markers = Array.from({ length: 28 }, (_, idx) => ({
      startMs: idx * 1000,
      endMs: idx * 1000 + 500,
      title: `第 ${idx + 1} 組繁體中文標記動作`,
      note: '這是一段超過容量上限的詳細練習備註提醒收手與腳步軸心穩定',
    }))

    let thrownMessage = ''
    try {
      encodeQrNoteCard({
        title: '超量繁體中文練舞小卡',
        bpm: 176,
        firstBeatMs: 2400,
        markers,
      })
    } catch (error) {
      thrownMessage = error instanceof Error ? error.message : String(error)
    }
    expect(thrownMessage).toContain('超過 QR Code 安全容量上限')
    expect(thrownMessage).toContain('減少選取的標記數量')
    expect(thrownMessage).toContain('不會自動截斷')
  })

  test('單筆筆記超長或標記數量超過 MAX_QR_MARKERS 時明確拒絕而不截斷', () => {
    expect(() =>
      encodeQrNoteCard({
        title: '單筆超長測試',
        markers: [{ startMs: 0, title: '測試', note: '舞'.repeat(MAX_QR_MARKER_NOTE_LENGTH + 1) }],
      }),
    ).toThrow('不會自動截斷')

    expect(() =>
      encodeQrNoteCard({
        title: '過多標記測試',
        markers: Array.from({ length: MAX_QR_MARKERS + 1 }, (_, i) => ({ startMs: i * 100, title: `m${i}` })),
      }),
    ).toThrow('不會自動截斷')
  })
})

describe('不可信資料驗證：惡意 JSON、<script> 欄位拒收／純文字化與零外部跳轉', () => {
  test('拒絕外部 URL、javascript: 協定、無效 JSON 與錯誤格式版本', () => {
    for (const bad of [
      '',
      '   ',
      'https://evil.example/steal?token=123',
      'http://api.qrserver.com/v1/create-qr-code/?data=abc',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '//evil.example/phish',
      '{not-json',
      '[]',
      'null',
      JSON.stringify({ format: 'dance-stamp', schemaVersion: 2, title: 'wrong' }),
      JSON.stringify({ format: QR_CARD_FORMAT, schemaVersion: 99, title: 'bad version', bpm: 120, firstBeatMs: 0, markers: [] }),
    ]) {
      expect(() => decodeQrNoteCard(bad)).toThrow()
    }
  })

  test('拒絕原型污染鍵與任何非白名單欄位（含 <script>、originalName、deviceId、oauthToken、cloudUrl）', () => {
    const base = {
      format: QR_CARD_FORMAT,
      schemaVersion: QR_CARD_SCHEMA_VERSION,
      title: '安全小卡',
      bpm: 176,
      firstBeatMs: 2400,
      markers: [{ startMs: 2400, title: '第 1 拍' }],
    }

    for (const extraKey of ['<script>', 'script', 'html', 'redirectUrl', 'originalName', 'deviceId', 'oauthToken', 'cloudUrl', 'videoData']) {
      const payload = JSON.stringify({ ...base, [extraKey]: 'malicious' })
      expect(() => decodeQrNoteCard(payload)).toThrow('未允許欄位')
    }

    const protoPayload = `{"__proto__":{"polluted":true},"format":"${QR_CARD_FORMAT}","schemaVersion":1,"title":"proto","bpm":176,"firstBeatMs":2400,"markers":[]}`
    expect(() => decodeQrNoteCard(protoPayload)).toThrow('不安全的物件屬性')
    expect(Reflect.get({}, 'polluted')).toBeUndefined()

    const markerProtoPayload = `{"format":"${QR_CARD_FORMAT}","schemaVersion":1,"title":"proto","markers":[{"startMs":0,"title":"ok","constructor":{"prototype":{"x":1}}}]}`
    expect(() => decodeQrNoteCard(markerProtoPayload)).toThrow('不安全的物件屬性')

    const markerExtraPayload = JSON.stringify({
      ...base,
      markers: [{ startMs: 2400, title: 'ok', '<script>': 'alert(1)' }],
    })
    expect(() => decodeQrNoteCard(markerExtraPayload)).toThrow('未允許欄位')
  })

  test('標記標題或筆記中的 <script>／HTML 內容僅保留為純文字且不注入 DOM', () => {
    const xssPayload = JSON.stringify({
      format: QR_CARD_FORMAT,
      schemaVersion: QR_CARD_SCHEMA_VERSION,
      title: '<script>alert("xss")</script> 雙人旋轉',
      bpm: 176,
      firstBeatMs: 2400,
      markers: [
        {
          startMs: 3764,
          title: '<img src=x onerror=alert(1)> 第 5 拍',
          note: '<svg onload=alert(1)> 注意收手\u0000\u0007',
        },
      ],
    })

    const decoded = decodeQrNoteCard(xssPayload)
    expect(decoded.title).toBe('<script>alert("xss")</script> 雙人旋轉')
    expect(decoded.markers[0].title).toBe('<img src=x onerror=alert(1)> 第 5 拍')
    // 控制字元被淨化，文字維持純字串。
    expect(decoded.markers[0].note).not.toContain('\u0000')
    expect(decoded.markers[0].note).toContain('<svg onload=alert(1)> 注意收手')
  })

  test('不允許 BPM／時間／倒數越界', () => {
    for (const bad of [
      { title: 'bad bpm', bpm: 19, firstBeatMs: 0, markers: [] },
      { title: 'bad bpm', bpm: 301, firstBeatMs: 0, markers: [] },
      { title: 'bad first', bpm: 120, firstBeatMs: -1, markers: [] },
      { title: 'missing first', bpm: 120, markers: [] },
      { title: 'bad countIn', bpm: 120, firstBeatMs: 0, countInBeats: 6, markers: [] },
      { title: 'bad end', markers: [{ startMs: 2000, endMs: 1000, title: '逆序' }] },
      { title: 'empty card', markers: [] },
    ]) {
      expect(() => encodeQrNoteCard(bad)).toThrow()
    }
  })
})

describe('純 JS 離線 QR Code SVG 繪製與 ISO/IEC 18004 矩陣往返驗證', () => {
  test('短、中與近 1.8 KB UTF-8 練舞小卡皆產出可解碼且 RS 症候群全為 0 的 QR 矩陣', () => {
    const small = encodeQrNoteCard({
      title: '176 BPM',
      bpm: 176,
      firstBeatMs: 2400,
      markers: [{ startMs: 3764, title: '第5拍', note: '收手' }],
    })
    const medium = encodeQrNoteCard({
      title: 'Salsa On1 課後筆記',
      bpm: 176,
      firstBeatMs: 2400,
      countInBeats: 8,
      markers: Array.from({ length: 6 }, (_, i) => ({
        startMs: 2400 + i * 2727,
        endMs: 2400 + (i + 1) * 2727,
        title: `第 ${i + 1} 組八拍`,
        note: '身體維持垂直軸心，注意手部延伸與腳步落點',
      })),
    })
    const nearLimit = encodeQrNoteCard({
      title: '近上限完整繁體中文練舞小卡',
      bpm: 176,
      firstBeatMs: 2400,
      countInBeats: 4,
      markers: Array.from({ length: 12 }, (_, i) => ({
        startMs: 2400 + i * 2000,
        endMs: 3400 + i * 2000,
        title: `第 ${i + 1} 拍轉身`,
        note: '繁體中文示範提醒穩住重心與眼神交會收手不搶拍',
      })),
    })
    expect(nearLimit.byteLength).toBeGreaterThan(1400)
    expect(nearLimit.byteLength).toBeLessThanOrEqual(MAX_QR_CARD_BYTES)

    for (const sample of [small, medium, nearLimit]) {
      for (const ecc of ['M', 'L'] as const) {
        const matrix = encodeQrMatrix(sample.json, ecc)
        const recovered = verifyAndDecodeQrMatrix(matrix)
        expect(recovered).toBe(sample.json)
        expect(decodeQrNoteCard(recovered)).toEqual(decodeQrNoteCard(sample.json))
      }
    }
  })

  test('renderQrCodeSvg 與 createQrCodeSvgElement 產出零網路、無腳本的安全 SVG 與 DOM 節點', () => {
    const rendered = buildQrNoteCardSvg({
      title: '雙人舞伴分享測試',
      bpm: 176,
      firstBeatMs: 2400,
      markers: [{ startMs: 3764, title: '第 5 拍收手' }],
    })
    expect(rendered.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(rendered.svg).toContain('viewBox="0 0 ')
    expect(rendered.svg).toContain('<rect width=')
    expect(rendered.svg).toContain('<path d="M')
    expect(rendered.svg).not.toContain('<script')
    expect(rendered.svg.replace('xmlns="http://www.w3.org/2000/svg"', '')).not.toContain('http://')
    expect(rendered.svg).not.toContain('https://')
    expect(rendered.svg).not.toContain('api.qrserver.com')

    // 模擬最小 Document 驗證 createElementNS 路徑完全不用 innerHTML。
    interface MockSvgNode {
      ns: string
      tag: string
      attrs: Record<string, string>
      children: unknown[]
      setAttribute: (k: string, v: string) => void
      append: (...args: unknown[]) => void
    }
    const createdNodes: MockSvgNode[] = []
    const fakeDoc = {
      createElementNS(ns: string, tag: string) {
        const node: MockSvgNode = {
          ns,
          tag,
          attrs: {},
          children: [],
          setAttribute(k: string, v: string) {
            this.attrs[k] = v
          },
          append(...args: unknown[]) {
            this.children.push(...args)
          },
        }
        createdNodes.push(node)
        return node
      },
    }

    const domRes = buildQrNoteCardSvgElement(fakeDoc, {
      title: '<script>alert(1)</script> 練習',
      bpm: 176,
      firstBeatMs: 2400,
      markers: [],
    })
    expect(createdNodes.map(n => n.tag)).toEqual(['svg', 'rect', 'path'])
    expect(createdNodes.every(n => n.ns === 'http://www.w3.org/2000/svg')).toBe(true)
    expect(createdNodes[0].attrs['aria-label']).toContain('練舞小卡 QR Code')
    expect(domRes.element).toBe(createdNodes[0])
    // 單次編碼即同步產出 DOM 與純 SVG 字串，並對屬性進行 XML 跳脫、強制保留 >=4 模組靜區。
    expect(domRes.svg).toContain('aria-label="練舞小卡 QR Code：&lt;script&gt;alert(1)&lt;/script&gt; 練習"')
    const clampedQuiet = renderQrCodeSvg(domRes.json, { quietZone: 2, label: '測試"標籤<&>' })
    expect(clampedQuiet.totalSize).toBe(clampedQuiet.size + 8)
    expect(clampedQuiet.svg).toContain('aria-label="測試&quot;標籤&lt;&amp;&gt;"')
    expect(() => renderQrCodeSvg('')).toThrow()
    expect(() => createQrCodeSvgElement(fakeDoc, '')).toThrow()
  })
})

describe('不更動分享封套 schemaVersion、匯入冪等性與靜態合約', () => {
  test('完整備份為 v3、QR 小卡轉為 v2 share 封套，匯入兩次完全冪等且不覆寫本機資料', async () => {
    const local = newLibrary()
    expect(local.schemaVersion).toBe(3)

    const existingVideoId = crypto.randomUUID()
    local.videos.push({ id: existingVideoId, title: '原本機影片筆記', durationMs: 45_000, revision: 1 })
    local.markers.push({ id: crypto.randomUUID(), videoId: existingVideoId, startMs: 1000, title: '既有標記', note: '保留', revision: 1 })

    const card = decodeQrNoteCard(
      encodeQrNoteCard({
        title: '舞伴傳來的 Salsa 小卡',
        bpm: 176,
        firstBeatMs: 2400,
        countInBeats: 4,
        markers: [{ startMs: 3764, endMs: 5200, title: '第 5 拍收手', note: '看鏡子確認手肘高度' }],
      }).json,
    )

    const shareLib = qrCardToShareLibrary(card)
    expect(shareLib.schemaVersion).toBe(2)
    expect(shareLib.kind).toBe('share')
    expect(validateBackup(shareLib).videos[0].beatGrid).toEqual({ bpm: 176, firstBeatMs: 2400, countInBeats: 4 })

    const firstImport = await planBackupImport(local, shareLib)
    expect(firstImport.additions.videos).toBe(1)
    expect(firstImport.additions.markers).toBe(1)
    expect(firstImport.data.videos).toHaveLength(2)
    expect(firstImport.data.videos[0].title).toBe('原本機影片筆記')
    expect(firstImport.data.videos[1].beatGrid).toEqual({ bpm: 176, firstBeatMs: 2400, countInBeats: 4 })
    expect(firstImport.data.markers[1].note).toBe('看鏡子確認手肘高度')

    // 重複掃描同一張小卡匯入必須完全冪等，不建立重複副本。
    const secondImport = await planBackupImport(firstImport.data, qrCardToShareLibrary(card))
    expect(secondImport.added).toBe(0)
    expect(secondImport.data.videos).toHaveLength(2)
  })

  test('web/qr-note-card.js 納入 webFiles 白名單、零外部網路且 UI 不在 data-deferred 或 #compare 內', () => {
    const root = resolve(import.meta.dir, '../..')
    expect(webFiles).toContain('qr-note-card.js')

    const qrSource = readFileSync(resolve(root, 'web/qr-note-card.js'), 'utf8')
    expect(qrSource).not.toMatch(/\bfetch\s*\(/)
    expect(qrSource).not.toContain('XMLHttpRequest')
    expect(qrSource).not.toContain('sendBeacon')
    expect(qrSource).not.toMatch(/\.innerHTML\b/)
    expect(qrSource).not.toContain('api.qrserver.com')

    const mainSource = readFileSync(resolve(root, 'web/main.js'), 'utf8')
    expect(mainSource).toContain("from './qr-note-card.js'")
    expect(mainSource).not.toMatch(/\.innerHTML\b/)
    // 審查防線：含工作區媒體或草稿保護、非同步掃圖競態保護、展開複製降級與首連更新暫估片長。
    expect(mainSource).toContain('hasSessionOrDraft')
    expect(mainSource).toContain('qrCardScanToken')
    expect(mainSource).toContain("preview.closest('details')")
    expect(mainSource).toContain('!hadReferenceAsset')
    expect(mainSource).toContain('targetVideo.durationMs = referenceDurationMs')
    expect(mainSource).toContain("$('qr-card-stop').addEventListener('click'")
    expect(mainSource).toContain('可隨時從影片筆記庫開啟')
    expect(mainSource).not.toContain('從上方影片庫開啟')

    const html = readFileSync(resolve(root, 'web/index.html'), 'utf8')
    expect(html).toContain('id="open-qr-card"')
    expect(html).toContain('id="qr-card-dialog"')
    expect(html).toContain('id="qr-card-stop"')
    expect(html).toContain('id="qr-card-payload-preview" rows="5" readonly aria-label=')
    const compareMatch = html.match(/<fieldset id="compare"[\s\S]*?<\/fieldset>/)
    expect(compareMatch?.[0] ?? '').not.toContain('open-qr-card')
    expect(compareMatch?.[0] ?? '').not.toContain('qr-card-dialog')
    const openBtnLine = html.split('\n').find(line => line.includes('id="open-qr-card"')) ?? ''
    expect(openBtnLine).not.toContain('data-deferred')
  })

  test('時間戳上限 MAX_QR_TIME_MS 擋下整數溢位、正規化 -0，且 escapeXmlAttr 剔除非法 XML 1.0 字元', () => {
    expect(MAX_QR_TIME_MS).toBe(24 * 60 * 60 * 1000)
    const boundary = encodeQrNoteCard({
      title: '上限邊界',
      bpm: 120,
      firstBeatMs: MAX_QR_TIME_MS,
      markers: [{ startMs: MAX_QR_TIME_MS - 1, endMs: MAX_QR_TIME_MS, title: '終點' }],
    })
    const decoded = decodeQrNoteCard(boundary.json)
    expect(qrCardToShareLibrary(decoded).videos[0].durationMs).toBe(MAX_QR_TIME_MS + 1000)

    const negZero = encodeQrNoteCard({
      title: '負零正規化',
      bpm: 120,
      firstBeatMs: -0,
      markers: [{ startMs: -0, endMs: 500, title: '起點' }],
    })
    expect(Object.is(negZero.payload.firstBeatMs, 0)).toBe(true)
    expect(Object.is(negZero.payload.markers[0].startMs, 0)).toBe(true)

    expect(() => encodeQrNoteCard({ title: '溢位', bpm: 120, firstBeatMs: MAX_QR_TIME_MS + 1, markers: [] })).toThrow()
    expect(() => encodeQrNoteCard({ title: '溢位', markers: [{ startMs: MAX_QR_TIME_MS + 1, title: '超限' }] })).toThrow()
    expect(() => encodeQrNoteCard({ title: '溢位', markers: [{ startMs: 0, endMs: MAX_QR_TIME_MS + 1, title: '超限' }] })).toThrow()
    expect(() => decodeQrNoteCard(JSON.stringify({
      format: QR_CARD_FORMAT,
      schemaVersion: QR_CARD_SCHEMA_VERSION,
      title: '溢位',
      bpm: 120,
      firstBeatMs: Number.MAX_SAFE_INTEGER,
      markers: [],
    }))).toThrow()

    // 將孤立高／低代理碼元以一般字元隔開，避免相鄰組合成合法代理對 U+10000；另確認合法表情符號代理對完整保留。
    const rendered = renderQrCodeSvg(boundary.json, {
      label: `A\u0000\u0008\u000B\u000C\u001F\u007F\uFFFE\uFFFF\uD800X\uDC00\t\n\r💃<&">B`,
    })
    expect(rendered.svg).toContain('aria-label="AX\t\n\r💃&lt;&amp;&quot;&gt;B"')
    for (const forbidden of ['\u0000', '\u0008', '\u000B', '\u000C', '\u001F', '\u007F', '\uFFFE', '\uFFFF', '\uD800', '\uDC00']) {
      expect(rendered.svg).not.toContain(forbidden)
    }
  })

  test('執行 main.js 關鍵邏輯：2007ms IEEE 754 邊界、hasSessionOrDraft 防護與複製降級／非同步失效檢查', async () => {
    const root = resolve(import.meta.dir, '../..')
    const mainSource = readFileSync(resolve(root, 'web/main.js'), 'utf8')

    // 3. 驗證 #confirm-link 展開 #end 條件在 2007ms 不受 2.007 * 1000 浮點誤差影響。
    const confirmExpandMatch = mainSource.match(/if \(!hadReferenceAsset && previousVideoDurationMs > 0[\s\S]*?;\s*\}/)
    expect(confirmExpandMatch).not.toBeNull()
    expect(2.007 * 1000 > 2007).toBe(true)
    const endEl = { value: '2.007' }
    runInNewContext(confirmExpandMatch![0], {
      hadReferenceAsset: false,
      previousVideoDurationMs: 2007,
      referenceDurationMs: 5000,
      $: (id: string) => (id === 'end' ? endEl : { value: '' }),
      state: { data: { takes: [] } },
      linkedId: 'v-1',
    })
    expect(endEl.value).toBe('5')

    // 4. 驗證 hasSessionOrDraft 涵蓋 pendingLinkId、pendingTakeId、gestureRemote.isActive() 與 preparation.dirty()。
    const draftExprMatch = mainSource.match(/const hasSessionOrDraft = ([\s\S]*?);\n\s*closeQrCardDialog/)
    expect(draftExprMatch).not.toBeNull()
    const evalDraft = (overrides: Record<string, unknown>) =>
      runInNewContext(`(${draftExprMatch![1]})`, {
        currentReferenceFile: null,
        takeBlob: null,
        camera: null,
        pendingLinkId: null,
        importedVideoId: 'imported-1',
        pendingTakeId: null,
        gestureRemote: undefined,
        preparation: { dirty: () => false },
        beatDirty: false,
        moveDirty: false,
        metadataDirty: false,
        $: () => ({ hidden: true }),
        ...overrides,
      })
    expect(evalDraft({})).toBe(false)
    expect(evalDraft({ pendingLinkId: 'other-video' })).toBe(true)
    expect(evalDraft({ pendingLinkId: 'imported-1' })).toBe(false)
    expect(evalDraft({ pendingTakeId: 'take-1' })).toBe(true)
    expect(evalDraft({ gestureRemote: { isActive: () => true } })).toBe(true)
    expect(evalDraft({ gestureRemote: { isActive: () => false } })).toBe(false)
    // 未連結影片時若準備表單／回饋仍有草稿，匯入 QR 小卡不可自動切換覆蓋或綁錯影片。
    expect(evalDraft({ preparation: { dirty: () => true } })).toBe(true)
    expect(evalDraft({ preparation: { dirty: () => false } })).toBe(false)

    // 5. 驗證 #qr-card-copy-payload 傳入 previewElement: null、處理選取失敗與 await 後對話框狀態變動。
    const copyHandlerMatch = mainSource.match(/\$\('qr-card-copy-payload'\)\.addEventListener\('click', (async \(\) => \{[\s\S]*?\n\})\);/)
    expect(copyHandlerMatch).not.toBeNull()
    const runCopyCase = async (opts: {
      selected: boolean
      onCopyStart?: (ctx: { qrCardLastJson: string; dialogOpen: boolean }) => void
      writeError?: boolean
    }) => {
      const details = { open: false }
      const statusEl = { textContent: '' }
      const previewEl = { closest: () => details }
      const capturedPreviewArgs: unknown[] = []
      const ctx = {
        qrCardLastJson: '{"v":1}',
        dialogOpen: true,
        navigator: {
          clipboard: {
            writeText: async () => {
              opts.onCopyStart?.(ctx)
              if (opts.writeError) throw new Error('denied')
            },
          },
        },
        $: (id: string) => {
          if (id === 'qr-card-payload-preview') return previewEl
          if (id === 'qr-card-dialog') return { open: ctx.dialogOpen }
          if (id === 'qr-card-status') return statusEl
          throw new Error(`unexpected id: ${id}`)
        },
        copyFeedbackText: async (args: { previewElement: unknown; clipboard: { writeText: () => Promise<void> } }) => {
          capturedPreviewArgs.push(args.previewElement)
          try {
            await args.clipboard.writeText()
            return { copied: true, fallbackSelected: false, reason: 'clipboard' }
          } catch {
            return { copied: false, fallbackSelected: false, reason: 'clipboard-denied' }
          }
        },
        selectCalls: 0,
        selectFeedbackPreview: () => {
          ctx.selectCalls += 1
          return opts.selected
        },
      }
      const handler = runInNewContext(`(${copyHandlerMatch![1]})`, ctx)
      await handler()
      return { details, statusEl, capturedPreviewArgs, selectCalls: ctx.selectCalls }
    }

    const failedSelect = await runCopyCase({ selected: false, writeError: true })
    expect(failedSelect.capturedPreviewArgs).toEqual([null])
    expect(failedSelect.details.open).toBe(true)
    expect(failedSelect.selectCalls).toBe(1)
    expect(failedSelect.statusEl.textContent).toContain('無法自動寫入剪貼簿或選取文字')

    const okSelect = await runCopyCase({ selected: true, writeError: true })
    expect(okSelect.details.open).toBe(true)
    expect(okSelect.statusEl.textContent).toContain('已展開並選取小卡純文字')

    const closedDuringAwait = await runCopyCase({
      selected: true,
      writeError: true,
      onCopyStart: ctx => {
        ctx.dialogOpen = false
      },
    })
    expect(closedDuringAwait.details.open).toBe(false)
    expect(closedDuringAwait.selectCalls).toBe(0)
    expect(closedDuringAwait.statusEl.textContent).toBe('')

    const changedDuringAwait = await runCopyCase({
      selected: true,
      writeError: true,
      onCopyStart: ctx => {
        ctx.qrCardLastJson = '{"v":2}'
      },
    })
    expect(changedDuringAwait.details.open).toBe(false)
    expect(changedDuringAwait.selectCalls).toBe(0)
    expect(changedDuringAwait.statusEl.textContent).toBe('')
  })
})
