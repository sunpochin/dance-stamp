/* 檔案用途：無伺服器離線「練舞小卡 QR Code」白名單編解碼、UTF-8 體積守門與純 JS QR Code SVG 繪製。所在層：純資料邏輯與零外部繪圖。主要關聯：main.js、library.js、beats.js、qrNoteCard.test.ts。 */

export const QR_CARD_FORMAT = 'dance-stamp-qr-card';
export const QR_CARD_SCHEMA_VERSION = 1;
export const MAX_QR_CARD_BYTES = 1800;
export const MAX_QR_RAW_INPUT_BYTES = 8192;
export const MAX_QR_TITLE_LENGTH = 120;
export const MAX_QR_MARKER_TITLE_LENGTH = 80;
export const MAX_QR_MARKER_NOTE_LENGTH = 300;
export const MAX_QR_MARKERS = 40;
// 限制時間戳在 24 小時內，避免 qrCardToShareLibrary 計算 firstBeatMs + 1000 時發生整數溢位。
export const MAX_QR_TIME_MS = 24 * 60 * 60 * 1000;

const ROOT_ALLOWED_KEYS = new Set(['format', 'schemaVersion', 'title', 'bpm', 'firstBeatMs', 'countInBeats', 'markers']);
const MARKER_ALLOWED_KEYS = new Set(['startMs', 'endMs', 'title', 'note']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const URL_SCHEME_PREFIX_RE = /^(?:https?:|javascript:|data:|vbscript:|file:|blob:|\/\/)/i;

// ISO/IEC 18004 Table 9：ECC 等級 L/M 各版本（1..40）單區塊糾錯碼字數與總區塊數。
const EC_CODEWORDS_PER_BLOCK = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
};
const NUM_ERROR_CORRECTION_BLOCKS = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
};

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
}

const textEncoder = new TextEncoder();

/** @param {string} str */
function utf8ByteLength(str) {
  return textEncoder.encode(str).length;
}

/** @param {string} text @param {boolean} allowNewline */
function stripControlChars(text, allowNewline) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10 && allowNewline) {
      out += '\n';
    } else if (code === 13 && allowNewline) {
      if (text.charCodeAt(i + 1) !== 10) out += '\n';
    } else if (code < 32 || code === 127) {
      out += ' ';
    } else {
      out += text[i];
    }
  }
  return out;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** @param {unknown} value @param {Set<unknown>} [seen] */
function rejectDangerousKeys(value, seen = new Set()) {
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) throw new Error('練舞小卡資料不可包含循環參照。');
  seen.add(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    if (DANGEROUS_KEYS.has(key)) throw new Error('練舞小卡包含不安全的物件屬性，已拒絕。');
    const child = Object.getOwnPropertyDescriptor(value, key)?.value;
    rejectDangerousKeys(child, seen);
  }
}

/** @param {unknown} rawTitle @param {number} maxLength @param {string} label */
function normalizeRequiredText(rawTitle, maxLength, label) {
  if (typeof rawTitle !== 'string') throw new Error(`${label}必須是純文字。`);
  const cleaned = stripControlChars(rawTitle, false).trim();
  if (!cleaned) throw new Error(`${label}不可為空白。`);
  if (cleaned.length > maxLength) {
    throw new Error(`${label}超過 ${maxLength} 字元上限，請精簡後再試（不會自動截斷）。`);
  }
  return cleaned;
}

/** @param {unknown} rawNote */
function normalizeNoteText(rawNote) {
  if (rawNote === undefined) return '';
  if (typeof rawNote !== 'string') throw new Error('標記筆記必須是純文字。');
  const cleaned = stripControlChars(rawNote, true).trim();
  if (cleaned.length > MAX_QR_MARKER_NOTE_LENGTH) {
    throw new Error(`標記筆記超過 ${MAX_QR_MARKER_NOTE_LENGTH} 字元上限，請精簡筆記或取消勾選包含筆記（不會自動截斷）。`);
  }
  return cleaned;
}

/** @param {unknown} raw @param {{ strictKeys: boolean }} options @returns {import('./types').QrNoteCard} */
function normalizeCardPayload(raw, options) {
  if (!isPlainObject(raw)) throw new Error('練舞小卡資料格式不正確。');
  rejectDangerousKeys(raw);

  if (options.strictKeys) {
    for (const key of Object.keys(raw)) {
      if (!ROOT_ALLOWED_KEYS.has(key)) {
        throw new Error(`練舞小卡包含未允許欄位「${key}」，已拒絕。`);
      }
    }
    if (raw.format !== QR_CARD_FORMAT || raw.schemaVersion !== QR_CARD_SCHEMA_VERSION) {
      throw new Error('不支援的練舞小卡格式或版本，沒有匯入任何資料。');
    }
  }

  const title = normalizeRequiredText(raw.title, MAX_QR_TITLE_LENGTH, '動作或課程名稱');

  const hasBpm = raw.bpm !== undefined;
  const hasFirstBeat = raw.firstBeatMs !== undefined;
  if (hasBpm !== hasFirstBeat) {
    throw new Error('拍點設定須同時包含 BPM 與第一拍時間（毫秒）。');
  }

  /** @type {number | undefined} */
  let bpm;
  /** @type {number | undefined} */
  let firstBeatMs;
  /** @type {0 | 4 | 8 | undefined} */
  let countInBeats;

  if (hasBpm && hasFirstBeat) {
    if (typeof raw.bpm !== 'number' || !Number.isFinite(raw.bpm) || raw.bpm < 20 || raw.bpm > 300) {
      throw new Error('BPM 須為 20–300 的有效數字。');
    }
    if (typeof raw.firstBeatMs !== 'number' || !Number.isSafeInteger(raw.firstBeatMs) || raw.firstBeatMs < 0 || raw.firstBeatMs > MAX_QR_TIME_MS) {
      throw new Error('第一拍位置須為 0 到 24 小時內的整數毫秒。');
    }
    // 四捨五入至小數點後兩位，保留實務 BPM 精度同時避免浮點尾數浪費 QR 容量；將 -0 正規化為 0。
    bpm = Math.round(raw.bpm * 100) / 100;
    firstBeatMs = raw.firstBeatMs === 0 ? 0 : raw.firstBeatMs;
    if (raw.countInBeats !== undefined) {
      if (raw.countInBeats !== 0 && raw.countInBeats !== 4 && raw.countInBeats !== 8) {
        throw new Error('倒數拍數只允許 0、4 或 8 拍。');
      }
      countInBeats = raw.countInBeats;
    }
  } else if (raw.countInBeats !== undefined) {
    throw new Error('未設定 BPM 與第一拍時不可單獨設定倒數拍數。');
  }

  const rawMarkers = raw.markers === undefined ? [] : raw.markers;
  if (!Array.isArray(rawMarkers)) throw new Error('標記清單格式不正確。');
  if (rawMarkers.length > MAX_QR_MARKERS) {
    throw new Error(`練舞小卡最多選取 ${MAX_QR_MARKERS} 個標記，請減少標記數量（不會自動截斷）。`);
  }

  /** @type {import('./types').QrNoteCardMarker[]} */
  const markers = rawMarkers.map(item => {
    if (!isPlainObject(item)) throw new Error('標記項目格式不正確。');
    if (options.strictKeys) {
      for (const key of Object.keys(item)) {
        if (!MARKER_ALLOWED_KEYS.has(key)) {
          throw new Error(`標記包含未允許欄位「${key}」，已拒絕。`);
        }
      }
    }
    if (typeof item.startMs !== 'number' || !Number.isSafeInteger(item.startMs) || item.startMs < 0 || item.startMs > MAX_QR_TIME_MS) {
      throw new Error('標記起點須為 0 到 24 小時內的整數毫秒。');
    }
    const startMs = item.startMs === 0 ? 0 : item.startMs;
    /** @type {number | undefined} */
    let endMs;
    if (item.endMs !== undefined) {
      if (typeof item.endMs !== 'number' || !Number.isSafeInteger(item.endMs) || item.endMs <= startMs || item.endMs > MAX_QR_TIME_MS) {
        throw new Error('標記終點須為大於起點且不超過 24 小時的整數毫秒。');
      }
      endMs = item.endMs === 0 ? 0 : item.endMs;
    }
    const markerTitle = normalizeRequiredText(item.title, MAX_QR_MARKER_TITLE_LENGTH, '標記標題');
    const note = normalizeNoteText(item.note);
    return {
      startMs,
      ...(endMs === undefined ? {} : { endMs }),
      title: markerTitle,
      ...(note ? { note } : {}),
    };
  });

  if (bpm === undefined && markers.length === 0) {
    throw new Error('請至少設定拍點（BPM 與第一拍）或選取 1 個標記。');
  }

  // 只由白名單欄位重建新物件，絕不攜帶原始檔名、裝置識別、token 或雲端網址。
  return {
    format: QR_CARD_FORMAT,
    schemaVersion: QR_CARD_SCHEMA_VERSION,
    title,
    ...(bpm !== undefined && firstBeatMs !== undefined ? { bpm, firstBeatMs } : {}),
    ...(countInBeats ? { countInBeats } : {}),
    markers,
  };
}

/**
 * 將白名單資料編碼為離線練舞小卡 JSON，並嚴格檢查 UTF-8 容量上限，絕不靜默截斷。
 * @param {import('./types').QrNoteCardInput} input
 * @returns {{ payload: import('./types').QrNoteCard, json: string, byteLength: number }}
 */
export function encodeQrNoteCard(input) {
  const payload = normalizeCardPayload(input, { strictKeys: false });
  const json = JSON.stringify(payload);
  const byteLength = utf8ByteLength(json);
  if (byteLength > MAX_QR_CARD_BYTES) {
    throw new Error(
      `練舞小卡內容達 ${byteLength} bytes UTF-8，超過 QR Code 安全容量上限（${MAX_QR_CARD_BYTES} bytes），請減少選取的標記數量或精簡筆記後重試（不會自動截斷）。`,
    );
  }
  return { payload, json, byteLength };
}

/**
 * 嚴格驗證並解碼不可信的離線練舞小卡文字（拒絕 URL 跳轉、原型污染與非白名單欄位）。
 * @param {string} rawText
 * @returns {import('./types').QrNoteCard}
 */
export function decodeQrNoteCard(rawText) {
  if (typeof rawText !== 'string') throw new Error('練舞小卡內容必須是文字。');
  if (utf8ByteLength(rawText) > MAX_QR_RAW_INPUT_BYTES) {
    throw new Error('輸入內容過大，已拒絕解析。');
  }
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error('請貼上練舞小卡 QR Code 解碼後的文字。');
  if (URL_SCHEME_PREFIX_RE.test(trimmed)) {
    throw new Error('不執行任何外部 URL 或指令跳轉；請貼上離線練舞小卡的純文字 JSON。');
  }

  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('練舞小卡不是有效的 JSON 格式，請確認掃描內容是否完整。');
  }

  const card = normalizeCardPayload(parsed, { strictKeys: true });
  const canonicalBytes = utf8ByteLength(JSON.stringify(card));
  if (canonicalBytes > MAX_QR_CARD_BYTES) {
    throw new Error(`練舞小卡內容達 ${canonicalBytes} bytes UTF-8，超過安全容量上限（${MAX_QR_CARD_BYTES} bytes），已拒絕。`);
  }
  return {
    ...card,
    markers: card.markers.map(marker => ({ ...marker, note: marker.note ?? '' })),
  };
}

// 同步純 JS SHA-256，用來為同一張 QR 小卡產生穩定 UUIDv8，確保重複掃描匯入冪等而不覆寫本機筆記。
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** @param {string} text @returns {Uint8Array} */
function sha256Bytes(text) {
  const input = textEncoder.encode(text);
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_0000_0000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (v, n) => (v >>> n) | (v << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i], false);
  return out;
}

/** @param {string} seed @returns {string} */
function deterministicUuid(seed) {
  const bytes = sha256Bytes(seed).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 將驗證後的練舞小卡轉為既有 v2 share Library（絕不更動備份 schemaVersion），供 planBackupImport 安全匯入。
 * @param {import('./types').QrNoteCard} rawCard
 * @returns {import('./types').Library}
 */
export function qrCardToShareLibrary(rawCard) {
  const card = normalizeCardPayload(rawCard, { strictKeys: true });
  const canonicalJson = JSON.stringify(card);
  const sourceLibraryId = deterministicUuid(`dance-stamp-qr-source:${canonicalJson}`);
  const videoId = deterministicUuid(`dance-stamp-qr-video:${canonicalJson}`);

  let maxTimeMs = 0;
  for (const marker of card.markers) {
    maxTimeMs = Math.max(maxTimeMs, marker.endMs ?? marker.startMs);
  }
  const minBeatDurationMs = card.firstBeatMs !== undefined ? card.firstBeatMs + 1000 : 0;
  // 在未連結任何影片前，只推導足以容納第一拍與全部標記的最小片長，避免誤觸「連結較短影片」警告。
  const durationMs = Math.max(1000, maxTimeMs, minBeatDurationMs);

  const beatGrid = card.bpm !== undefined && card.firstBeatMs !== undefined
    ? { bpm: card.bpm, firstBeatMs: card.firstBeatMs, countInBeats: card.countInBeats ?? 0 }
    : undefined;

  return {
    format: 'dance-stamp',
    schemaVersion: 2,
    kind: 'share',
    exportedAt: '1970-01-01T00:00:00.000Z',
    sourceLibraryId,
    videos: [{
      id: videoId,
      title: card.title,
      durationMs,
      revision: 1,
      ...(beatGrid ? { beatGrid } : {}),
    }],
    assets: [],
    markers: card.markers.map((marker, index) => ({
      id: deterministicUuid(`dance-stamp-qr-marker:${canonicalJson}:${index}`),
      videoId,
      startMs: marker.startMs,
      ...(marker.endMs === undefined ? {} : { endMs: marker.endMs }),
      title: marker.title,
      note: marker.note ?? '',
      revision: 1,
    })),
    takes: [],
    recipes: [],
    exports: [],
    moves: [],
    // 分享封套不包含私人準備與心得；顯式補空表以符合 v3 Library 型別並通過 validateBackup 檢查。
    preparations: [],
  };
}

// ---------------- 純 JS ISO/IEC 18004 QR Code 編碼與 SVG 繪製 ----------------

/** @param {number} version */
function getNumRawDataModules(version) {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

/** @param {number} version @param {'L' | 'M'} ecc */
function getNumDataCodewords(version, ecc) {
  return Math.floor(getNumRawDataModules(version) / 8)
    - EC_CODEWORDS_PER_BLOCK[ecc][version] * NUM_ERROR_CORRECTION_BLOCKS[ecc][version];
}

/** @param {number} version */
function getAlignmentPatternPositions(version) {
  if (version === 1) return [];
  const numAlign = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
  /** @type {number[]} */
  const result = [6];
  for (let pos = version * 4 + 10; result.length < numAlign; pos -= step) {
    result.splice(1, 0, pos);
  }
  return result;
}

/** @param {number} degree */
function rsGeneratorPoly(degree) {
  const poly = new Uint8Array(degree);
  poly[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      poly[j] = poly[j] === 0 ? 0 : GF_EXP[(GF_LOG[poly[j]] + GF_LOG[root]) % 255];
      if (j + 1 < degree) poly[j] ^= poly[j + 1];
    }
    root = GF_EXP[(GF_LOG[root] + 1) % 255];
  }
  return poly;
}

/** @param {Uint8Array} data @param {number} ecLen */
function rsComputeRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor === 0) continue;
    for (let i = 0; i < ecLen; i++) {
      if (gen[i] !== 0) rem[i] ^= GF_EXP[(GF_LOG[gen[i]] + GF_LOG[factor]) % 255];
    }
  }
  return rem;
}

/** @param {Uint8Array} dataBytes @param {number} version @param {'L' | 'M'} ecc */
function buildCodewords(dataBytes, version, ecc) {
  const numDataCw = getNumDataCodewords(version, ecc);
  const dataCapacityBits = numDataCw * 8;
  const charCountBits = version <= 9 ? 8 : 16;
  const padded = new Uint8Array(numDataCw);
  let bitPos = 0;
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      if ((val >>> i) & 1) padded[bitPos >>> 3] |= 0x80 >>> (bitPos & 7);
      bitPos++;
    }
  };

  pushBits(0b0100, 4);
  pushBits(dataBytes.length, charCountBits);
  for (const byte of dataBytes) pushBits(byte, 8);
  pushBits(0, Math.min(4, dataCapacityBits - bitPos));
  bitPos = Math.ceil(bitPos / 8) * 8;
  for (let padByte = 0xec; bitPos < dataCapacityBits; padByte ^= 0xec ^ 0x11) {
    pushBits(padByte, 8);
  }

  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecc][version];
  const ecLen = EC_CODEWORDS_PER_BLOCK[ecc][version];
  const rawCodewords = Math.floor(getNumRawDataModules(version) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);

  /** @type {Uint8Array[]} */
  const dataBlocks = [];
  /** @type {Uint8Array[]} */
  const eccBlocks = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const datLen = shortBlockLen - ecLen + (i < numShortBlocks ? 0 : 1);
    const block = padded.subarray(offset, offset + datLen);
    offset += datLen;
    dataBlocks.push(block);
    eccBlocks.push(rsComputeRemainder(block, ecLen));
  }

  const interleaved = new Uint8Array(rawCodewords);
  let outIdx = 0;
  const maxDataLen = shortBlockLen - ecLen + (numShortBlocks < numBlocks ? 1 : 0);
  for (let i = 0; i < maxDataLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      if (i < dataBlocks[b].length) interleaved[outIdx++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < ecLen; i++) {
    for (let b = 0; b < numBlocks; b++) {
      interleaved[outIdx++] = eccBlocks[b][i];
    }
  }
  return interleaved;
}

/** @param {number} version @param {'L' | 'M'} ecc @param {Uint8Array} codewords */
function initMatrix(version, ecc, codewords) {
  const size = version * 4 + 17;
  const modules = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);

  const setFunc = (x, y, dark) => {
    modules[y * size + x] = dark ? 1 : 0;
    isFunc[y * size + x] = 1;
  };

  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || x >= size || y < 0 || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(x, y, dist !== 2 && dist !== 4);
      }
    }
  };

  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  const alignPos = getAlignmentPatternPositions(version);
  const numAlign = alignPos.length;
  for (let i = 0; i < numAlign; i++) {
    for (let j = 0; j < numAlign; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === numAlign - 1) || (i === numAlign - 1 && j === 0)) continue;
      const cx = alignPos[i];
      const cy = alignPos[j];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunc(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // 先以佔位保留格式與版本模組，再放入資料位元與最佳遮罩。
  drawFormatBits(size, setFunc, ecc, 0);
  drawVersionBits(size, setFunc, version);

  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (isFunc[y * size + x]) continue;
        const bit = bitIdx < totalBits ? (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1 : 0;
        modules[y * size + x] = bit;
        bitIdx++;
      }
    }
  }

  return { size, modules, isFunc, setFunc };
}

/** @param {number} size @param {(x: number, y: number, dark: boolean) => void} setFunc @param {'L' | 'M'} ecc @param {number} mask */
function drawFormatBits(size, setFunc, ecc, mask) {
  const eccBits = ecc === 'L' ? 1 : 0;
  const data = (eccBits << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) setFunc(8, i, ((bits >>> i) & 1) !== 0);
  setFunc(8, 7, ((bits >>> 6) & 1) !== 0);
  setFunc(8, 8, ((bits >>> 7) & 1) !== 0);
  setFunc(7, 8, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((bits >>> i) & 1) !== 0);

  for (let i = 0; i < 8; i++) setFunc(size - 1 - i, 8, ((bits >>> i) & 1) !== 0);
  for (let i = 8; i < 15; i++) setFunc(8, size - 15 + i, ((bits >>> i) & 1) !== 0);
  setFunc(8, size - 8, true);
}

/** @param {number} size @param {(x: number, y: number, dark: boolean) => void} setFunc @param {number} version */
function drawVersionBits(size, setFunc, version) {
  if (version < 7) return;
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const dark = ((bits >>> i) & 1) !== 0;
    const a = size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setFunc(a, b, dark);
    setFunc(b, a, dark);
  }
}

/** @param {number} mask @param {number} x @param {number} y */
function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return ((x + y) % 2) === 0;
    case 1: return (y % 2) === 0;
    case 2: return (x % 3) === 0;
    case 3: return ((x + y) % 3) === 0;
    case 4: return ((Math.floor(x / 3) + Math.floor(y / 2)) % 2) === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return ((((x * y) % 2) + ((x * y) % 3)) % 2) === 0;
    case 7: return ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0;
    default: return false;
  }
}

/** @param {Uint8Array} modules @param {Uint8Array} isFunc @param {number} size @param {number} mask */
function toggleMask(modules, isFunc, size, mask) {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      if (!isFunc[idx] && maskBit(mask, x, y)) modules[idx] ^= 1;
    }
  }
}

/** @param {Uint8Array} modules @param {number} size */
function penaltyScore(modules, size) {
  let score = 0;
  let darkCount = 0;

  for (let y = 0; y < size; y++) {
    let runColor = -1;
    let runLen = 0;
    let hist = 0;
    for (let x = 0; x < size; x++) {
      const bit = modules[y * size + x];
      darkCount += bit;
      if (bit === runColor) {
        runLen++;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = bit;
        runLen = 1;
      }
      hist = ((hist << 1) | bit) & 0x7ff;
      if (x >= 10 && (hist === 0b10111010000 || hist === 0b00001011101)) score += 40;
    }
  }

  for (let x = 0; x < size; x++) {
    let runColor = -1;
    let runLen = 0;
    let hist = 0;
    for (let y = 0; y < size; y++) {
      const bit = modules[y * size + x];
      if (bit === runColor) {
        runLen++;
        if (runLen === 5) score += 3;
        else if (runLen > 5) score += 1;
      } else {
        runColor = bit;
        runLen = 1;
      }
      hist = ((hist << 1) | bit) & 0x7ff;
      if (y >= 10 && (hist === 0b10111010000 || hist === 0b00001011101)) score += 40;
    }
  }

  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const c = modules[y * size + x];
      if (c === modules[y * size + x + 1] && c === modules[(y + 1) * size + x] && c === modules[(y + 1) * size + x + 1]) {
        score += 3;
      }
    }
  }

  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  score += k * 10;
  return score;
}

/**
 * 將 UTF-8 文字離線編碼為 ISO/IEC 18004 QR Code 模組矩陣。
 * @param {string} text
 * @param {'L' | 'M'} [ecc]
 */
export function encodeQrMatrix(text, ecc = 'M') {
  if (typeof text !== 'string' || !text.length) throw new Error('QR Code 內容不可為空。');
  if (ecc !== 'L' && ecc !== 'M') throw new Error('只支援 L 或 M 糾錯等級。');
  const dataBytes = textEncoder.encode(text);

  let chosenVersion = -1;
  for (let version = 1; version <= 40; version++) {
    const headerBits = 4 + (version <= 9 ? 8 : 16);
    const neededBits = headerBits + dataBytes.length * 8;
    if (neededBits <= getNumDataCodewords(version, ecc) * 8) {
      chosenVersion = version;
      break;
    }
  }
  if (chosenVersion === -1) {
    throw new Error(`內容共 ${dataBytes.length} bytes，超出 QR Code 容量上限，請精簡內容。`);
  }

  const codewords = buildCodewords(dataBytes, chosenVersion, ecc);
  const { size, modules, isFunc, setFunc } = initMatrix(chosenVersion, ecc, codewords);

  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    toggleMask(modules, isFunc, size, mask);
    drawFormatBits(size, setFunc, ecc, mask);
    const score = penaltyScore(modules, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
    }
    toggleMask(modules, isFunc, size, mask);
  }

  toggleMask(modules, isFunc, size, bestMask);
  drawFormatBits(size, setFunc, ecc, bestMask);
  return { version: chosenVersion, size, modules, ecc, mask: bestMask, byteLength: dataBytes.length };
}

/** @param {Uint8Array} modules @param {number} size @param {number} quietZone */
function buildSvgPathData(modules, size, quietZone) {
  /** @type {string[]} */
  const parts = [];
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!modules[y * size + x]) {
        x++;
        continue;
      }
      const startX = x;
      while (x < size && modules[y * size + x]) x++;
      const width = x - startX;
      // 同一列連續黑點合併為單一矩形路徑，大幅縮減 SVG 節點與字串體積。
      parts.push(`M${startX + quietZone},${y + quietZone}h${width}v1h-${width}z`);
    }
  }
  return parts.join('');
}

/** @param {string} value @returns {string} */
function stripIllegalXmlChars(value) {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        // 合法 UTF-16 代理對（例如表情符號）須成對保留，僅剔除孤立代理碼元。
        out += value[i] + value[i + 1];
        i++;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f || code === 0xfffe || code === 0xffff) {
      continue;
    }
    out += value[i];
  }
  return out;
}

/** @param {string} value @returns {string} */
function escapeXmlAttr(value) {
  return stripIllegalXmlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** @param {number | undefined} value @returns {number} */
function normalizeQuietZone(value) {
  // ISO/IEC 18004 規定 QR Code 四周靜區至少須保留 4 個模組寬度。
  return typeof value === 'number' && Number.isInteger(value) && value >= 4 ? value : 4;
}

/** @param {number} totalSize @param {string} pathData @param {string} label */
function formatQrSvgString(totalSize, pathData, label) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalSize} ${totalSize}" shape-rendering="crispEdges" role="img" aria-label="${escapeXmlAttr(label)}"><rect width="${totalSize}" height="${totalSize}" fill="#ffffff"/><path d="${pathData}" fill="#000000"/></svg>`;
}

/** @param {Document} doc @param {string} tag */
function createSvgElement(doc, tag) {
  return doc.createElementNS('http://www.w3.org/2000/svg', tag);
}

/** @param {Document} doc @param {number} totalSize @param {string} pathData @param {string} label */
function buildQrSvgDomElement(doc, totalSize, pathData, label) {
  const svgEl = createSvgElement(doc, 'svg');
  svgEl.setAttribute('viewBox', `0 0 ${totalSize} ${totalSize}`);
  svgEl.setAttribute('shape-rendering', 'crispEdges');
  svgEl.setAttribute('role', 'img');
  svgEl.setAttribute('aria-label', label);

  const bg = createSvgElement(doc, 'rect');
  bg.setAttribute('width', String(totalSize));
  bg.setAttribute('height', String(totalSize));
  bg.setAttribute('fill', '#ffffff');

  const path = createSvgElement(doc, 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('fill', '#000000');

  svgEl.append(bg, path);
  return svgEl;
}

/**
 * 離線產生純 SVG 字串（無外部網路、無腳本元素、無 HTML 注入）。
 * @param {string} text
 * @param {{ ecc?: 'L' | 'M', quietZone?: number, label?: string }} [options]
 */
export function renderQrCodeSvg(text, options = {}) {
  const ecc = options.ecc ?? 'M';
  const quietZone = normalizeQuietZone(options.quietZone);
  const qr = encodeQrMatrix(text, ecc);
  const totalSize = qr.size + quietZone * 2;
  const pathData = buildSvgPathData(qr.modules, qr.size, quietZone);
  const label = options.label || '練舞小卡 QR Code';
  const svg = formatQrSvgString(totalSize, pathData, label);
  return { svg, version: qr.version, size: qr.size, totalSize, byteLength: qr.byteLength, ecc: qr.ecc, mask: qr.mask };
}

/**
 * 透過 createElementNS 建立安全的 SVG DOM 元素（絕不使用 innerHTML）。
 * @param {Document} doc
 * @param {string} text
 * @param {{ ecc?: 'L' | 'M', quietZone?: number, label?: string }} [options]
 */
export function createQrCodeSvgElement(doc, text, options = {}) {
  const ecc = options.ecc ?? 'M';
  const quietZone = normalizeQuietZone(options.quietZone);
  const qr = encodeQrMatrix(text, ecc);
  const totalSize = qr.size + quietZone * 2;
  const pathData = buildSvgPathData(qr.modules, qr.size, quietZone);
  const label = options.label || '練舞小卡 QR Code';
  const svgEl = buildQrSvgDomElement(doc, totalSize, pathData, label);
  const svg = formatQrSvgString(totalSize, pathData, label);
  return { element: svgEl, svg, version: qr.version, size: qr.size, totalSize, byteLength: qr.byteLength, ecc: qr.ecc, mask: qr.mask };
}

/**
 * 一步編碼練舞小卡並產出離線 SVG 字串。
 * @param {import('./types').QrNoteCardInput} input
 * @param {{ ecc?: 'L' | 'M', quietZone?: number, label?: string }} [options]
 */
export function buildQrNoteCardSvg(input, options = {}) {
  const encoded = encodeQrNoteCard(input);
  const rendered = renderQrCodeSvg(encoded.json, {
    ...options,
    label: options.label || `練舞小卡 QR Code：${encoded.payload.title}`,
  });
  return { ...encoded, ...rendered };
}

/**
 * 一步編碼練舞小卡並透過 createElementNS 產出 SVG DOM 節點與同步 SVG 字串（避免重複編碼矩陣）。
 * @param {Document} doc
 * @param {import('./types').QrNoteCardInput} input
 * @param {{ ecc?: 'L' | 'M', quietZone?: number, label?: string }} [options]
 */
export function buildQrNoteCardSvgElement(doc, input, options = {}) {
  const encoded = encodeQrNoteCard(input);
  const rendered = createQrCodeSvgElement(doc, encoded.json, {
    ...options,
    label: options.label || `練舞小卡 QR Code：${encoded.payload.title}`,
  });
  return { ...encoded, ...rendered };
}
