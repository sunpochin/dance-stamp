/* 檔案用途：檢查 Cloudflare 免費靜態預覽產物完整性、安全標頭、零追蹤與設定缺口。所在層：預覽部署前檢核純邏輯。主要關聯：web-assets.ts、package-web.ts、preview-ready.ts。 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readAllowed } from './package-web'
import { publicProblems } from './publicSafety'
import { binaryAssetHashes, mediabunnyAssetHashes, notices, pagesHeaders, webFiles, webHeaders } from './web-assets'

// 2026-11-02 已查核的 Cloudflare Free 靜態資產上限；發布前仍須依 docs/RELEASE.md 重查官方公告。
export const PREVIEW_LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxFileCount: 20_000,
  pagesDirectUploadMaxFiles: 1_000,
} as const

// 僅允許使用者明確點擊才會載入／開啟的 Google 雲端候選來源（#209），不放寬任何追蹤或未知 CDN。
const ALLOWED_OPT_IN_ORIGINS = [
  'https://accounts.google.com',
  'https://www.googleapis.com',
] as const

const ALLOWED_USER_LINK_ORIGINS = [
  'https://drive.google.com',
  'https://myaccount.google.com',
] as const

const VENDOR_SCRIPT_FILES = new Set(['vision-bundle.js', 'vision-wasm.js', 'vision-simd.js', 'mediabunny.js'])
const MEDIAPIPE_DORMANT_LOG_URL = 'https://odml.pa.googleapis.com/v1/log'
const MEDIAPIPE_DORMANT_LOG_ORIGIN = 'https://odml.pa.googleapis.com'
// Emscripten runtime 註解內既有的標準規格／issue 參考來源；不允許任何可通過 connect-src 的執行期端點。
const EMSCRIPTEN_COMMENT_ORIGINS = new Set([
  'https://github.com',
  'http://kripken.github.io',
  'https://developer.mozilla.org',
  'http://unicode.org',
  'http://en.wikipedia.org',
  'https://www.ietf.org',
  'https://tools.ietf.org',
  'http://pubs.opengroup.org',
  'http://server.com:4324',
  'https://webkit.org',
  'https://bugzil.la',
  'https://www.khronos.org',
])
// Mediabunny 官方 bundle 註解／MPL-2.0 授權內的標準規格與參考來源；不允許任何可通過 connect-src 的端點。
const MEDIABUNNY_COMMENT_ORIGINS = new Set([
  'https://aomediacodec.github.io',
  'https://bugs.chromium.org',
  'https://developer.mozilla.org',
  'https://exiftool.org',
  'https://github.com',
  'https://issues.chromium.org',
  'https://mozilla.org',
  'https://mp4workshop.com',
  'https://stackoverflow.com',
  'https://udn.realityripple.com',
  'https://www.rfc-editor.org',
  'https://www.w3.org',
  'https://www.webmproject.org',
])

const TRACKING_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'google-analytics', pattern: /google-analytics\.com|googletagmanager\.com|\bgtag\s*\(/i },
  { label: 'cloudflare-web-analytics', pattern: /cloudflareinsights\.com|beacon\.min\.js/i },
  { label: 'meta-pixel', pattern: /connect\.facebook\.net|fbevents\.js/i },
  { label: 'clarity-hotjar', pattern: /clarity\.ms|hotjar\.com/i },
  { label: 'product-analytics', pattern: /plausible\.io|posthog\.com|mixpanel\.com|segment\.io|amplitude\.com/i },
  { label: 'error-telemetry', pattern: /sentry\.io|browser\.sentry-cdn\.com/i },
  { label: 'ad-network', pattern: /doubleclick\.net|googlesyndication\.com/i },
]

export interface HeaderRule {
  path: string
  headers: Record<string, string>
}

export interface PreviewReport {
  ok: boolean
  version: string | null
  fileCount: number
  totalBytes: number
  largestFile: { name: string; bytes: number } | null
  manifestCount: number
  errors: string[]
  warnings: string[]
}

export interface AuditOptions {
  root?: string
  expectedHeaders?: string
  maxFileBytes?: number
  maxFileCount?: number
  pagesDirectUploadMaxFiles?: number
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toStringRecord(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null
  const result: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return null
    result[key] = entry
  }
  return result
}

function originOf(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).origin
  } catch {
    return null
  }
}

export function parseHeadersFile(content: string): HeaderRule[] {
  const rules: HeaderRule[] = []
  let current: HeaderRule | null = null
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (!/^\s/.test(rawLine)) {
      current = { path: trimmed, headers: {} }
      rules.push(current)
      continue
    }
    if (!current) continue
    const sepIndex = trimmed.indexOf(':')
    if (sepIndex <= 0) continue
    const name = trimmed.slice(0, sepIndex).trim().toLowerCase()
    const value = trimmed.slice(sepIndex + 1).trim()
    current.headers[name] = value
  }
  return rules
}

export function parseCsp(csp: string): Map<string, string[]> {
  const directives = new Map<string, string[]>()
  for (const rawPart of csp.split(';')) {
    const tokens = rawPart.trim().split(/\s+/).filter(Boolean)
    if (!tokens.length) continue
    const name = tokens[0].toLowerCase()
    // 依 W3C CSP 規範重複指引僅首筆生效，避免後續重複宣告覆蓋既有檢查目標。
    if (!directives.has(name)) directives.set(name, tokens.slice(1))
  }
  return directives
}

function matchCspHostPattern(host: string, hostname: string, scheme: string, rawPattern: string): boolean {
  let hostPattern = rawPattern.toLowerCase()
  let target = host
  if (hostPattern.endsWith(':*')) {
    // 萬用連接埠 :* 允許該主機的任意埠號，改比對不含埠號的 hostname。
    hostPattern = hostPattern.slice(0, -2)
    target = hostname
  } else if (scheme === 'https:' && hostPattern.endsWith(':443')) {
    hostPattern = hostPattern.slice(0, -4)
  } else if (scheme === 'http:' && hostPattern.endsWith(':80')) {
    hostPattern = hostPattern.slice(0, -3)
  }
  if (hostPattern.startsWith('*.')) {
    const suffix = hostPattern.slice(2)
    return Boolean(suffix && target.endsWith(`.${suffix}`))
  }
  return target === hostPattern
}

export function cspAllowsHost(sources: string[], origin: string): boolean {
  const parsed = new URL(origin)
  const host = parsed.host.toLowerCase()
  const hostname = parsed.hostname.toLowerCase()
  const scheme = parsed.protocol.toLowerCase()
  for (const rawSource of sources) {
    const source = rawSource.trim()
    if (!source || source === "'none'" || source.startsWith("'")) continue
    if (source === '*' || source.toLowerCase() === scheme) return true
    if (/^[a-z][a-z\d+.-]*:$/i.test(source)) continue
    if (/^https?:\/\//i.test(source) || /^wss?:\/\//i.test(source)) {
      const withoutScheme = source.replace(/^[a-z]+:\/\//i, '')
      const hostPattern = withoutScheme.split('/')[0]
      if (matchCspHostPattern(host, hostname, scheme, hostPattern)) return true
      continue
    }
    // W3C CSP Level 2/3 允許省略 scheme 的 host-source（如 *.googleapis.com 或 tracker.example.net）；必須納入判定避免漏放行。
    const hostPattern = source.split('/')[0]
    if (matchCspHostPattern(host, hostname, scheme, hostPattern)) return true
  }
  return false
}

function validateDirectiveTokens(
  directiveName: string,
  tokens: string[] | undefined,
  options: {
    requiredSelf?: boolean
    allowedKeywords: ReadonlySet<string>
    allowOptInHttps: boolean
  },
  errors: string[],
): void {
  if (!tokens || tokens.length === 0) {
    errors.push(`CSP 必須明確宣告 ${directiveName}，不可省略並退回 default-src`)
    return
  }
  if (options.requiredSelf && !tokens.includes("'self'")) {
    errors.push(`CSP ${directiveName} 必須包含 'self'`)
  }
  if (tokens.includes("'none'") && tokens.length > 1) {
    errors.push(`CSP ${directiveName} 含 'none' 時不可混用其他來源`)
  }
  for (const token of tokens) {
    if (options.allowedKeywords.has(token)) continue
    if (!options.allowOptInHttps) {
      errors.push(`CSP ${directiveName} 不可放寬 ${token}`)
      continue
    }
    // 僅接受明確 https:// 且不含萬用字元 * 的核准來源，全面拒絕無 scheme 主機、ws:/wss:、blob: 與寬鬆萬用字元。
    if (!token.startsWith('https://') || token.includes('*')) {
      errors.push(`CSP ${directiveName} 不可放寬或包含未核准來源：${token}`)
      continue
    }
    const origin = originOf(token)
    if (!origin || !ALLOWED_OPT_IN_ORIGINS.some(allowed => allowed === origin)) {
      errors.push(`CSP ${directiveName} 包含未核准外部來源：${token}`)
    }
  }
}

export function auditCspAndHeaders(headersContent: string, expectedHeaders = pagesHeaders): {
  errors: string[]
  warnings: string[]
  connectSrc: string[]
} {
  const errors: string[] = []
  const warnings: string[] = []
  const rules = parseHeadersFile(headersContent)
  if (!rules.length) {
    return { errors: ['_headers 缺少任何路徑標頭規則'], warnings, connectSrc: [] }
  }
  // SW 的 reuseVerified 目前假設全站採用單一 /* 政策標頭；分路徑規則須同步重構 SW。
  if (rules.length !== 1 || rules[0].path !== '/*') {
    errors.push(`_headers 必須維持單一 /* 規則以對齊 web/sw.js 政策比對，目前有 ${rules.length} 條規則`)
  }
  if (headersContent !== expectedHeaders) {
    errors.push('_headers 與 scripts/web-assets.ts 的共用 pagesHeaders 不一致')
  }
  const headers = rules[0].path === '/*' ? rules[0].headers : {}
  for (const [name, expected] of Object.entries(webHeaders)) {
    const actual = headers[name.toLowerCase()]
    if (actual !== expected) errors.push(`回應標頭 ${name} 與共用政策不符`)
  }
  const csp = headers['content-security-policy'] ?? ''
  const directives = parseCsp(csp)
  const defaultSrc = directives.get('default-src')
  const scriptSrc = directives.get('script-src')
  const styleSrc = directives.get('style-src')
  const imgSrc = directives.get('img-src')
  const connectSrc = directives.get('connect-src')
  const frameSrc = directives.get('frame-src')
  const workerSrc = directives.get('worker-src')
  const mediaSrc = directives.get('media-src')
  // 所有關鍵 CSP 指引皆採白名單預設拒絕（fail-closed），防止省略 connect-src 或以無 scheme 主機繞過檢查。
  if (!defaultSrc || defaultSrc.length !== 1 || defaultSrc[0] !== "'self'") {
    errors.push("CSP default-src 必須嚴格限定為單一 'self'")
  }
  validateDirectiveTokens('script-src', scriptSrc, {
    requiredSelf: true,
    allowedKeywords: new Set(["'self'", "'wasm-unsafe-eval'"]),
    allowOptInHttps: true,
  }, errors)
  validateDirectiveTokens('style-src', styleSrc, {
    requiredSelf: true,
    allowedKeywords: new Set(["'self'"]),
    allowOptInHttps: true,
  }, errors)
  validateDirectiveTokens('img-src', imgSrc, {
    requiredSelf: true,
    allowedKeywords: new Set(["'self'", 'data:', 'blob:']),
    allowOptInHttps: false,
  }, errors)
  validateDirectiveTokens('media-src', mediaSrc, {
    requiredSelf: true,
    allowedKeywords: new Set(["'self'", 'blob:']),
    allowOptInHttps: false,
  }, errors)
  if (mediaSrc && !mediaSrc.includes('blob:')) {
    errors.push("CSP media-src 必須限定 'self' blob:")
  }
  validateDirectiveTokens('connect-src', connectSrc, {
    requiredSelf: true,
    allowedKeywords: new Set(["'self'"]),
    allowOptInHttps: true,
  }, errors)
  validateDirectiveTokens('frame-src', frameSrc, {
    allowedKeywords: new Set(["'none'", "'self'"]),
    allowOptInHttps: true,
  }, errors)
  for (const [name, expectedToken] of [
    ['object-src', "'none'"],
    ['base-uri', "'none'"],
    ['frame-ancestors', "'none'"],
    ['form-action', "'none'"],
  ] as const) {
    const tokens = directives.get(name) ?? []
    if (tokens.length !== 1 || tokens[0] !== expectedToken) errors.push(`CSP ${name} 必須嚴格為 ${expectedToken}`)
  }
  if (!workerSrc || workerSrc.length !== 1 || workerSrc[0] !== "'self'") errors.push("CSP worker-src 必須嚴格為 'self'")
  const effectiveConnectSrc = connectSrc ?? defaultSrc ?? []
  if (headers['x-content-type-options'] !== 'nosniff') errors.push('缺少 X-Content-Type-Options: nosniff')
  if (headers['cache-control'] !== 'no-store') errors.push('預覽政策要求 Cache-Control: no-store 以避免快取與 SW 政策漂移')
  if (headers['permissions-policy'] !== 'camera=(self), microphone=(), geolocation=()') {
    errors.push('Permissions-Policy 必須維持 camera=(self), microphone=(), geolocation=()')
  }
  // 以下為非阻擋強化建議：現行預覽已通過，但補齊前應誠實揭露於盤點報告。
  if (!headers['referrer-policy']) warnings.push('未設定 Referrer-Policy（建議後續評估 no-referrer 或 strict-origin-when-cross-origin）')
  if (!headers['x-frame-options']) warnings.push("未設定 X-Frame-Options（現代瀏覽器已由 frame-ancestors 'none' 保護，舊 WebView 可再補 DENY）")
  if (!rules.some(rule => rule.path.endsWith('.tflite') && rule.headers['content-type'])) {
    warnings.push('person-model.tflite 未於 _headers 明定 Content-Type（#15 實測託管站回應缺 Content-Type；若加分路徑規則須同步檢核 web/sw.js）')
  }
  return { errors, warnings, connectSrc: effectiveConnectSrc }
}

const JS_REGEX_PREFIX_KEYWORDS = new Set([
  'case', 'default', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'return', 'throw', 'typeof', 'void',
])
const JS_BLOCK_PREFIX_KEYWORDS = new Set(['do', 'else', 'finally', 'try'])
const JS_PAREN_REGEX_KEYWORDS = new Set(['catch', 'for', 'if', 'switch', 'while', 'with'])
const JS_ASI_PREFIX_KEYWORDS = new Set(['break', 'continue', 'return', 'yield'])

function isJsLineTerminator(code: number): boolean {
  return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029
}

function isJsWhitespace(ch: string, code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x0b ||
    code === 0x0c ||
    code === 0x20 ||
    code === 0xa0 ||
    code === 0xfeff ||
    (code >= 0x1680 && /\p{Zs}/u.test(ch))
  )
}

function decodeJsStringEscape(content: string, backslashIndex: number): { text: string; nextIndex: number } {
  const next = backslashIndex + 1
  if (next >= content.length) return { text: '', nextIndex: content.length }
  const ch = content[next]
  const code = content.charCodeAt(next)
  // ECMAScript LineContinuation（含 \r\n、\r、\n、U+2028、U+2029）在字串內展開為空字串。
  if (code === 0x0d && content.charCodeAt(next + 1) === 0x0a) return { text: '', nextIndex: next + 2 }
  if (isJsLineTerminator(code)) return { text: '', nextIndex: next + 1 }
  switch (ch) {
    case 'n':
      return { text: '\n', nextIndex: next + 1 }
    case 'r':
      return { text: '\r', nextIndex: next + 1 }
    case 't':
      return { text: '\t', nextIndex: next + 1 }
    case 'f':
      return { text: '\f', nextIndex: next + 1 }
    case 'v':
      return { text: '\v', nextIndex: next + 1 }
    case 'b':
      return { text: '\b', nextIndex: next + 1 }
    case '0': {
      // Annex B：\0 後接 [0-7] 屬於三位以內八進位跳脫（如 \057 → '/'、\072 → ':'），其餘則為 NUL 字元。
      const nextCh = content[next + 1] ?? ''
      if (nextCh >= '0' && nextCh <= '7') {
        const octMatch = /^[0-3][0-7]{0,2}/.exec(content.slice(next, next + 3))
        if (octMatch) {
          return { text: String.fromCharCode(Number.parseInt(octMatch[0], 8)), nextIndex: next + octMatch[0].length }
        }
      }
      return { text: '\0', nextIndex: next + 1 }
    }
    case 'x': {
      const hex = content.slice(next + 1, next + 3)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { text: String.fromCharCode(Number.parseInt(hex, 16)), nextIndex: next + 3 }
      }
      return { text: 'x', nextIndex: next + 1 }
    }
    case 'u': {
      if (content[next + 1] === '{') {
        const closeBrace = content.indexOf('}', next + 2)
        if (closeBrace !== -1) {
          const hex = content.slice(next + 2, closeBrace)
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            const cp = Number.parseInt(hex, 16)
            if (cp <= 0x10ffff) return { text: String.fromCodePoint(cp), nextIndex: closeBrace + 1 }
          }
        }
      }
      const hex = content.slice(next + 1, next + 5)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { text: String.fromCharCode(Number.parseInt(hex, 16)), nextIndex: next + 5 }
      }
      return { text: 'u', nextIndex: next + 1 }
    }
    default:
      if (ch >= '0' && ch <= '7') {
        const octMatch = /^(?:[0-3][0-7]{0,2}|[4-7][0-7]?)/.exec(content.slice(next, next + 3))
        if (octMatch) {
          return { text: String.fromCharCode(Number.parseInt(octMatch[0], 8)), nextIndex: next + octMatch[0].length }
        }
      }
      return { text: ch, nextIndex: next + 1 }
  }
}

const JS_IDENT_START_RE = /^[\p{ID_Start}$_]/u
const JS_IDENT_PART_RE = /^[\p{ID_Continue}$\u200c\u200d]/u

function readJsIdentifier(content: string, start: number): { word: string; nextIndex: number } | null {
  const len = content.length
  let pos = start
  let out = ''
  const readPart = (isFirst: boolean): boolean => {
    if (pos >= len) return false
    const ch = content[pos]
    if (ch === '\\' && content[pos + 1] === 'u') {
      if (content[pos + 2] === '{') {
        const close = content.indexOf('}', pos + 3)
        if (close !== -1) {
          const hex = content.slice(pos + 3, close)
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            const cp = Number.parseInt(hex, 16)
            if (cp <= 0x10ffff) {
              out += String.fromCodePoint(cp)
              pos = close + 1
              return true
            }
          }
        }
        return false
      }
      const hex = content.slice(pos + 2, pos + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16))
        pos += 6
        return true
      }
      return false
    }
    const cp = content.codePointAt(pos)
    if (cp !== undefined) {
      if (cp < 0x80) {
        if (isFirst ? /[a-zA-Z_$]/.test(ch) : /[a-zA-Z0-9_$]/.test(ch)) {
          out += ch
          pos++
          return true
        }
      } else {
        const glyph = String.fromCodePoint(cp)
        if (isFirst ? JS_IDENT_START_RE.test(glyph) : JS_IDENT_PART_RE.test(glyph)) {
          out += glyph
          pos += glyph.length
          return true
        }
      }
    }
    return false
  }
  if (!readPart(true)) return null
  while (readPart(false)) {}
  return { word: out, nextIndex: pos }
}

function skipJsWsAndComments(content: string, start: number, initialAtLineStart = false): number {
  const len = content.length
  let pos = start
  let atLineStart = initialAtLineStart
  while (pos < len) {
    const ch = content[pos]
    const code = content.charCodeAt(pos)
    if (isJsLineTerminator(code)) {
      atLineStart = true
      pos++
      continue
    }
    if (isJsWhitespace(ch, code)) {
      pos++
      continue
    }
    if ((ch === '/' && content[pos + 1] === '/') || content.startsWith('<!--', pos) || (atLineStart && content.startsWith('-->', pos))) {
      pos += ch === '/' ? 2 : ch === '<' ? 4 : 3
      while (pos < len && !isJsLineTerminator(content.charCodeAt(pos))) pos++
      continue
    }
    if (ch === '/' && content[pos + 1] === '*') {
      const end = content.indexOf('*/', pos + 2)
      if (end === -1) return len
      for (let k = pos + 2; k < end; k++) {
        if (isJsLineTerminator(content.charCodeAt(k))) {
          atLineStart = true
          break
        }
      }
      pos = end + 2
      continue
    }
    break
  }
  return pos
}

const SVG_NS_URL = 'http://www.w3.org/2000/svg'
const SAFE_SVG_NS_SENTINEL = 'safe-svg-ns'
// 僅在已詞法化的單一字串／樣板區塊內比對成對引號（含單次跳脫的成對引號）的 SVG xmlns 屬性。
const SAFE_XMLNS_ATTR_RE = /xmlns\s*=\s*(?:(["'])http:\/\/www\.w3\.org\/2000\/svg\1|\\(["'])http:\/\/www\.w3\.org\/2000\/svg\\\2)/g

function collectSafeXmlnsSpans(content: string, start: number, end: number, out: Array<{ start: number; end: number }>): void {
  const slice = content.slice(start, end)
  if (!slice.includes(SVG_NS_URL)) return
  for (const match of slice.matchAll(SAFE_XMLNS_ATTR_RE)) {
    const matchIndex = match.index
    if (matchIndex > 0 && /[a-zA-Z0-9_-]/.test(slice[matchIndex - 1])) continue
    // 開頭引號前不得殘留反斜線，避免將字面量 \\" 或 \\\" 誤認成合法 SVG xmlns 屬性定界符。
    const openerOffset = match[2] !== undefined ? match[0].indexOf('\\') : match[0].indexOf(match[1])
    if (matchIndex + openerOffset > 0 && slice[matchIndex + openerOffset - 1] === '\\') continue
    const urlOffset = match[0].indexOf(SVG_NS_URL)
    const spanStart = start + matchIndex + urlOffset
    out.push({ start: spanStart, end: spanStart + SVG_NS_URL.length })
  }
}

function scanJsStringLiterals(content: string, safeSvgSpans?: Array<{ start: number; end: number }>): string[] {
  // 依 JS 詞法掃描註解（含 Annex B <!-- / -->）、正規表示式（區分 .prop / ++ / if() / for await / label: / function & class 表達式 / 簡潔 async 箭頭 / 物件與類別方法），以及字串與樣板字面量。
  const literals: string[] = []
  const len = content.length
  type OpenerEntry =
    | {
        type: 'paren'
        kind: 'condition' | 'for' | 'normal'
        ternaryDepth: number
        afterAsync: boolean
        inDeclBindingPattern: boolean
        inDefaultRhs: boolean
        paramScope?: { inAsync: boolean; inGenerator: boolean; inFunction: boolean }
      }
    | { type: 'bracket'; ternaryDepth: number; inDeclBindingPattern: boolean; inDefaultRhs: boolean; isComputedMethodKeyCandidate?: boolean }
    | {
        type: 'brace'
        kind: 'block' | 'expr' | 'exprBody' | 'template'
        ternaryDepth: number
        inAsync: boolean
        inGenerator: boolean
        inFunction: boolean
        isClassBody: boolean
        isArrowBlockBody?: boolean
        outerScope?: { inAsync: boolean; inGenerator: boolean; inFunction: boolean }
        inClassFieldInit?: boolean
        inDeclBindingPattern: boolean
        inDefaultRhs: boolean
        inPropValue: boolean
      }
  const openers: OpenerEntry[] = []
  type LexToken = 'semiOrBlockEnd' | 'dot' | 'ctrl' | 'for' | 'declKw' | 'regexPrefixKw' | 'blockPrefixKw' | 'arrow' | 'exprOp' | 'otherExprEnd'
  interface PendingAsyncState {
    isExprPos: boolean
    afterExportDefault: boolean
    isMethodCandidate: boolean
  }
  interface PendingBraceState {
    kind: 'block' | 'exprBody'
    inAsync: boolean
    inGenerator: boolean
    inFunction: boolean
    isClassBody: boolean
    outerScope?: { inAsync: boolean; inGenerator: boolean; inFunction: boolean }
  }
  interface ConciseArrowState {
    openerLen: number
    isAsync: boolean
    startTernaryDepth: number
  }
  let lastToken: LexToken = 'semiOrBlockEnd'
  let tokenSeq = 0
  let lastDotSeq = -1
  let lastCreateElementNsSeq = -1
  let lastCreateElementNsParenSeq = -1
  let canStartRegex = true
  let atLineStart = true
  let rootTernaryDepth = 0
  let asiOnNewline = false
  let labelAsiPending = false
  let afterExport = false
  let afterExportDefault = false
  let afterStatic = false
  let afterAccessor = false
  let justSawComma = false
  let justClosedNormalParen = false
  let justClosedArrowBlock = false
  let arrowIsAsync = false
  let pendingCatchParam = false
  let topLevelDeclDepth: number | null = null
  let inTopLevelDeclInit = false
  let topLevelDeclaredAwait = false
  let inModuleImportDecl = false
  let inModuleExportDecl = false
  let expectingModuleSpecifier = false
  const pendingAsyncByDepth = new Map<number, PendingAsyncState>()
  const pendingMethodAsyncByDepth = new Set<number>()
  const pendingGeneratorByDepth = new Set<number>()
  const pendingSyncMethodHeaderAtDepth = new Set<number>()
  const pendingBraceByDepth = new Map<number, PendingBraceState[]>()
  const pendingArrowAsyncByDepth = new Set<number>()
  const conciseArrowStack: ConciseArrowState[] = []
  let i = 0

  const popConciseArrowsAtOrAbove = (depth: number): void => {
    while (conciseArrowStack.length > 0 && conciseArrowStack[conciseArrowStack.length - 1].openerLen >= depth) {
      conciseArrowStack.pop()
    }
  }

  const currentScopeFlags = () => {
    let lastScopeIdx = -1
    let scopeFlags = { inAsync: false, inGenerator: false, inFunction: false }
    for (let idx = openers.length - 1; idx >= 0; idx--) {
      const entry = openers[idx]
      if (entry.type === 'brace') {
        lastScopeIdx = idx
        if (entry.isClassBody) {
          // 類別欄位初始值為獨立同步非 generator 函式作用域；計算屬性鍵 `[...]` 則承接類別外層作用域。
          scopeFlags = entry.inClassFieldInit
            ? { inAsync: false, inGenerator: false, inFunction: true }
            : (entry.outerScope ?? { inAsync: false, inGenerator: false, inFunction: false })
        } else {
          scopeFlags = { inAsync: entry.inAsync, inGenerator: entry.inGenerator, inFunction: entry.inFunction }
        }
        break
      }
      if (entry.type === 'paren' && entry.paramScope) {
        lastScopeIdx = idx
        scopeFlags = entry.paramScope
        break
      }
    }
    const topConcise = conciseArrowStack[conciseArrowStack.length - 1]
    if (topConcise && topConcise.openerLen > lastScopeIdx) {
      // 最內層簡潔箭頭建立獨立函式邊界（非 generator，且同步箭頭會將外層 async 遮蔽回 false）。
      return { inAsync: topConcise.isAsync, inGenerator: false, inFunction: true }
    }
    return scopeFlags
  }

  const currentBraceKind = (): 'block' | 'expr' | 'exprBody' | 'template' | null => {
    for (let idx = openers.length - 1; idx >= 0; idx--) {
      const entry = openers[idx]
      if (entry.type === 'brace') return entry.kind
    }
    return null
  }

  const isInClassBody = (): boolean => {
    const top = openers[openers.length - 1]
    return Boolean(top?.type === 'brace' && top.isClassBody)
  }

  const innermostParenKind = (): 'condition' | 'for' | 'normal' | null => {
    const top = openers[openers.length - 1]
    return top?.type === 'paren' ? top.kind : null
  }

  const getTernaryDepth = (): number => (openers.length > 0 ? openers[openers.length - 1].ternaryDepth : rootTernaryDepth)
  const incTernaryDepth = (): void => {
    if (openers.length > 0) openers[openers.length - 1].ternaryDepth++
    else rootTernaryDepth++
  }
  const decTernaryDepth = (): void => {
    if (openers.length > 0) {
      if (openers[openers.length - 1].ternaryDepth > 0) openers[openers.length - 1].ternaryDepth--
    } else if (rootTernaryDepth > 0) {
      rootTernaryDepth--
    }
  }

  const pushPendingBrace = (depth: number, state: PendingBraceState): void => {
    const list = pendingBraceByDepth.get(depth)
    if (list) list.push(state)
    else pendingBraceByDepth.set(depth, [state])
  }

  const popPendingBrace = (depth: number): PendingBraceState | undefined => {
    const list = pendingBraceByDepth.get(depth)
    if (!list || list.length === 0) return undefined
    const popped = list.pop()!
    if (list.length === 0) pendingBraceByDepth.delete(depth)
    return popped
  }

  const hasPendingBrace = (depth: number): boolean => (pendingBraceByDepth.get(depth)?.length ?? 0) > 0

  const topPendingBrace = (depth: number): PendingBraceState | undefined => {
    const list = pendingBraceByDepth.get(depth)
    return list && list.length > 0 ? list[list.length - 1] : undefined
  }

  const prunePendingAbove = (depth: number): void => {
    for (const key of pendingAsyncByDepth.keys()) if (key > depth) pendingAsyncByDepth.delete(key)
    for (const key of pendingMethodAsyncByDepth) if (key > depth) pendingMethodAsyncByDepth.delete(key)
    for (const key of pendingGeneratorByDepth) if (key > depth) pendingGeneratorByDepth.delete(key)
    for (const key of pendingSyncMethodHeaderAtDepth) if (key > depth) pendingSyncMethodHeaderAtDepth.delete(key)
    for (const key of pendingBraceByDepth.keys()) if (key > depth) pendingBraceByDepth.delete(key)
    for (const key of pendingArrowAsyncByDepth) if (key > depth) pendingArrowAsyncByDepth.delete(key)
    popConciseArrowsAtOrAbove(depth + 1)
  }

  const resetPendingStatementFlags = () => {
    asiOnNewline = false
    labelAsiPending = false
    afterExport = false
    afterExportDefault = false
    afterStatic = false
    afterAccessor = false
    justSawComma = false
    justClosedNormalParen = false
    justClosedArrowBlock = false
    arrowIsAsync = false
    pendingCatchParam = false
  }

  const clearNonArrowPendingAtCurrentDepth = () => {
    const depth = openers.length
    pendingAsyncByDepth.delete(depth)
    pendingArrowAsyncByDepth.delete(depth)
    pendingMethodAsyncByDepth.delete(depth)
    pendingGeneratorByDepth.delete(depth)
    pendingSyncMethodHeaderAtDepth.delete(depth)
  }

  const isCurrentDeclBindingPosition = (): boolean => {
    if (topLevelDeclDepth === null) return false
    if (openers.length === topLevelDeclDepth) return !inTopLevelDeclInit
    if (openers.length < topLevelDeclDepth) return false
    const top = openers[openers.length - 1]
    return top.inDeclBindingPattern && !top.inDefaultRhs
  }

  const isConciseAsyncContinuation = (startPos: number): boolean => {
    const nextPos = skipJsWsAndComments(content, startPos, true)
    if (nextPos >= len) return false
    const nc = content[nextPos]
    if (nc === '+' && content[nextPos + 1] === '+') return false
    if (nc === '-' && content[nextPos + 1] === '-') return false
    if (nc === '!' && content[nextPos + 1] !== '=') return false
    if ('&|^?:.*%/<>=-+([`'.includes(nc) || nc === '!') return true
    const nextWord = readJsIdentifier(content, nextPos)?.word
    return nextWord === 'in' || nextWord === 'instanceof'
  }

  const readTemplateChunk = (start: number): number => {
    let pos = start
    const parts: string[] = []
    while (pos < len) {
      const ch = content[pos]
      if (ch === '\\') {
        const decoded = decodeJsStringEscape(content, pos)
        parts.push(decoded.text)
        pos = decoded.nextIndex
        continue
      }
      if (ch === '`') {
        if (safeSvgSpans) collectSafeXmlnsSpans(content, start, pos, safeSvgSpans)
        literals.push(parts.join(''))
        canStartRegex = false
        lastToken = 'otherExprEnd'
        atLineStart = false
        clearNonArrowPendingAtCurrentDepth()
        resetPendingStatementFlags()
        return pos + 1
      }
      if (ch === '$' && content[pos + 1] === '{') {
        if (safeSvgSpans) collectSafeXmlnsSpans(content, start, pos, safeSvgSpans)
        literals.push(parts.join(''))
        const scope = currentScopeFlags()
        openers.push({ type: 'brace', kind: 'template', ternaryDepth: 0, ...scope, isClassBody: false, inDeclBindingPattern: false, inDefaultRhs: false, inPropValue: false })
        canStartRegex = true
        lastToken = 'exprOp'
        atLineStart = false
        resetPendingStatementFlags()
        return pos + 2
      }
      parts.push(ch)
      pos++
    }
    literals.push(parts.join(''))
    return len
  }

  const handleLineTerminator = (resumePos: number): void => {
    const depth = openers.length
    // ECMAScript [no LineTerminator here]：換行會切斷待接續的 async / arrow，並觸發 return/yield/break/continue 與未續接宣告之 ASI。
    pendingAsyncByDepth.delete(depth)
    pendingArrowAsyncByDepth.delete(depth)
    if (!isInClassBody() && currentBraceKind() !== 'expr') {
      justClosedNormalParen = false
    }
    const wasArrowBlock = justClosedArrowBlock
    justClosedArrowBlock = false
    const nextPos = skipJsWsAndComments(content, resumePos, true)
    const isArrowBlockContinuation =
      wasArrowBlock && (content[nextPos] === ',' || (getTernaryDepth() > 0 && content[nextPos] === ':'))
    if (!canStartRegex && conciseArrowStack.some(entry => entry.openerLen >= depth) && !isConciseAsyncContinuation(nextPos)) {
      popConciseArrowsAtOrAbove(depth)
    }
    const topBraceEntry = openers[openers.length - 1]
    if (
      topBraceEntry?.type === 'brace' &&
      topBraceEntry.isClassBody &&
      topBraceEntry.inClassFieldInit &&
      !isArrowBlockContinuation &&
      (wasArrowBlock || (!canStartRegex && !isConciseAsyncContinuation(nextPos)))
    ) {
      // 類別欄位初始值遇到箭頭函式區塊或非續接換行即因 ASI 結束，恢復為一般類別成員位置（三元 `:` 續接除外）。
      topBraceEntry.inClassFieldInit = false
      lastToken = 'semiOrBlockEnd'
      canStartRegex = true
    }
    if (asiOnNewline) {
      asiOnNewline = false
      labelAsiPending = false
      // 箭頭函式區塊後接 `,`（同宣告後續變數）或未配對三元 `:` 時屬於同一陳述式續接，不可觸發 ASI 清除宣告追蹤。
      if (isArrowBlockContinuation) {
        return
      }
      lastToken = 'semiOrBlockEnd'
      canStartRegex = true
      if (topLevelDeclDepth !== null && depth === topLevelDeclDepth) {
        topLevelDeclDepth = null
        inTopLevelDeclInit = false
      }
      return
    }
    // 未初始化之 let/var 宣告（例如 `let a\nawait /x/`）若下一行非 `,`、`=` 或 `for` 的 `in`/`of`，即因 ASI 結束；已進入初始值時若無二元/成員續接亦同。
    if (topLevelDeclDepth !== null && depth === topLevelDeclDepth) {
      const nextCh = content[nextPos]
      const nextIsAssign = nextCh === '=' && content[nextPos + 1] !== '=' && content[nextPos + 1] !== '>'
      if (!inTopLevelDeclInit) {
        const nextWord = innermostParenKind() === 'for' ? readJsIdentifier(content, nextPos)?.word : undefined
        const canContinueDecl = nextCh === ',' || nextIsAssign || nextWord === 'in' || nextWord === 'of'
        if (lastToken !== 'declKw' && !justSawComma && !canContinueDecl) {
          topLevelDeclDepth = null
          inTopLevelDeclInit = false
          lastToken = 'semiOrBlockEnd'
          canStartRegex = true
        }
      } else if (!canStartRegex && nextCh !== ',' && !isConciseAsyncContinuation(nextPos)) {
        topLevelDeclDepth = null
        inTopLevelDeclInit = false
        lastToken = 'semiOrBlockEnd'
        canStartRegex = true
      }
    }
  }

  while (i < len) {
    const ch = content[i]
    const code = content.charCodeAt(i)
    if (isJsLineTerminator(code)) {
      atLineStart = true
      handleLineTerminator(i + 1)
      i++
      continue
    }
    if (isJsWhitespace(ch, code)) {
      i++
      continue
    }
    if ((ch === '/' && content[i + 1] === '/') || content.startsWith('<!--', i) || (atLineStart && content.startsWith('-->', i))) {
      i += ch === '/' ? 2 : ch === '<' ? 4 : 3
      while (i < len && !isJsLineTerminator(content.charCodeAt(i))) i++
      continue
    }
    if (ch === '/' && content[i + 1] === '*') {
      const end = content.indexOf('*/', i + 2)
      if (end === -1) break
      let hadNewline = false
      for (let k = i + 2; k < end; k++) {
        if (isJsLineTerminator(content.charCodeAt(k))) {
          hadNewline = true
          atLineStart = true
          break
        }
      }
      if (hadNewline) {
        handleLineTerminator(end + 2)
      }
      i = end + 2
      continue
    }
    // 只有通過空白與註解略過後的真實 JS token 才遞增序號，避免註解偽裝 .createElementNS( 語境。
    const thisTokenSeq = ++tokenSeq
    if (ch === '/' && canStartRegex) {
      i++
      let inClass = false
      while (i < len) {
        const rc = content[i]
        if (rc === '\\') {
          i += Math.min(2, len - i)
          continue
        }
        if (rc === '[') inClass = true
        else if (rc === ']') inClass = false
        else if (rc === '/' && !inClass) {
          i++
          break
        } else if (isJsLineTerminator(content.charCodeAt(i))) {
          break
        }
        i++
      }
      while (i < len && /[a-zA-Z]/.test(content[i])) i++
      canStartRegex = false
      lastToken = 'otherExprEnd'
      atLineStart = false
      clearNonArrowPendingAtCurrentDepth()
      resetPendingStatementFlags()
      continue
    }
    const wasAtLineStart = atLineStart
    atLineStart = false
    if (ch === '"' || ch === "'") {
      const depth = openers.length
      const pendingAsyncHere = pendingAsyncByDepth.get(depth)
      const quote = ch
      const rawStart = i + 1
      let rawEnd = len
      let closed = false
      i++
      const parts: string[] = []
      while (i < len) {
        const sc = content[i]
        if (sc === '\\') {
          const decoded = decodeJsStringEscape(content, i)
          parts.push(decoded.text)
          i = decoded.nextIndex
          continue
        }
        // ES2019 起未跳脫的 U+2028 / U+2029 為合法字串內容，僅 \n / \r 會中止未閉合引號字串。
        if (sc === quote || sc === '\n' || sc === '\r') {
          rawEnd = i
          if (sc === quote) {
            closed = true
            i++
          }
          break
        }
        parts.push(sc)
        i++
      }
      literals.push(parts.join(''))
      if (safeSvgSpans && closed) {
        if (
          lastCreateElementNsParenSeq === thisTokenSeq - 1 &&
          content.slice(rawStart, rawEnd) === SVG_NS_URL &&
          content[skipJsWsAndComments(content, i)] === ','
        ) {
          safeSvgSpans.push({ start: rawStart, end: rawEnd })
        } else {
          collectSafeXmlnsSpans(content, rawStart, rawEnd, safeSvgSpans)
        }
      }
      const wasMethodSepBeforeString =
        lastToken === 'semiOrBlockEnd' ||
        justSawComma ||
        afterStatic ||
        afterAccessor ||
        (isInClassBody() && wasAtLineStart && lastToken !== 'exprOp' && lastToken !== 'dot')
      const isModuleSpecifier = depth === 0 && (expectingModuleSpecifier || (inModuleImportDecl && lastToken !== 'exprOp'))
      if (isModuleSpecifier) {
        inModuleImportDecl = false
        inModuleExportDecl = false
        expectingModuleSpecifier = false
      }
      canStartRegex = false
      lastToken = 'otherExprEnd'
      pendingAsyncByDepth.delete(depth)
      pendingArrowAsyncByDepth.delete(depth)
      // 保留物件／類別字串方法名（如 `async "m"()`、`*"m"()`）之方法裝飾狀態。
      if (pendingAsyncHere?.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
      else if (!pendingMethodAsyncByDepth.has(depth)) pendingMethodAsyncByDepth.delete(depth)
      if (pendingGeneratorByDepth.has(depth) && content[skipJsWsAndComments(content, i)] !== '(') {
        pendingGeneratorByDepth.delete(depth)
      }
      if ((isInClassBody() || currentBraceKind() === 'expr') && wasMethodSepBeforeString && content[skipJsWsAndComments(content, i)] === '(') {
        pendingSyncMethodHeaderAtDepth.add(depth)
      }
      resetPendingStatementFlags()
      if (isModuleSpecifier) asiOnNewline = true
      continue
    }
    if (ch === '`') {
      clearNonArrowPendingAtCurrentDepth()
      i = readTemplateChunk(i + 1)
      continue
    }
    if (ch === '(') {
      if (lastCreateElementNsSeq === thisTokenSeq - 1) lastCreateElementNsParenSeq = thisTokenSeq
      const depth = openers.length
      const pendingAsyncHere = pendingAsyncByDepth.get(depth)
      const afterAsync = Boolean(pendingAsyncHere)
      const wasCatchParam = pendingCatchParam
      const pendingFnBrace = topPendingBrace(depth)
      const isMethodAsync = pendingMethodAsyncByDepth.has(depth)
      const isMethodGen = pendingGeneratorByDepth.has(depth)
      const isSyncMethod = pendingSyncMethodHeaderAtDepth.delete(depth)
      let paramScope: { inAsync: boolean; inGenerator: boolean; inFunction: boolean } | undefined
      if (pendingFnBrace?.inFunction) {
        paramScope = { inAsync: pendingFnBrace.inAsync, inGenerator: pendingFnBrace.inGenerator, inFunction: true }
      } else if (isMethodAsync || isMethodGen || isSyncMethod) {
        paramScope = { inAsync: isMethodAsync, inGenerator: isMethodGen, inFunction: true }
      }
      pendingAsyncByDepth.delete(depth)
      pendingArrowAsyncByDepth.delete(depth)
      inModuleImportDecl = false
      inModuleExportDecl = false
      expectingModuleSpecifier = false
      openers.push({
        type: 'paren',
        kind: lastToken === 'for' ? 'for' : lastToken === 'ctrl' ? 'condition' : 'normal',
        ternaryDepth: 0,
        afterAsync,
        inDeclBindingPattern: wasCatchParam,
        inDefaultRhs: false,
        paramScope,
      })
      if (wasCatchParam) {
        topLevelDeclDepth = openers.length
        inTopLevelDeclInit = false
      }
      canStartRegex = true
      lastToken = 'exprOp'
      resetPendingStatementFlags()
      i++
      continue
    }
    if (ch === ')') {
      const popped = openers.pop()
      prunePendingAbove(openers.length)
      if (topLevelDeclDepth !== null && openers.length < topLevelDeclDepth) {
        topLevelDeclDepth = null
        inTopLevelDeclInit = false
      }
      resetPendingStatementFlags()
      if (popped?.type === 'paren') {
        if (popped.afterAsync) {
          pendingArrowAsyncByDepth.add(openers.length)
        }
        const isCond = popped.kind === 'condition' || popped.kind === 'for'
        canStartRegex = isCond
        lastToken = isCond ? 'ctrl' : 'otherExprEnd'
        justClosedNormalParen = !isCond
        if (!isCond && content[skipJsWsAndComments(content, i + 1)] !== '{') {
          pendingMethodAsyncByDepth.delete(openers.length)
          pendingGeneratorByDepth.delete(openers.length)
        }
      } else {
        canStartRegex = false
        lastToken = 'otherExprEnd'
      }
      i++
      continue
    }
    if (ch === '[') {
      const depth = openers.length
      const pendingAsyncHere = pendingAsyncByDepth.get(depth)
      pendingAsyncByDepth.delete(depth)
      pendingArrowAsyncByDepth.delete(depth)
      if (pendingAsyncHere?.isMethodCandidate) {
        pendingMethodAsyncByDepth.add(depth)
      }
      const parentOpener = openers[depth - 1]
      const inArrayPatternBinding =
        topLevelDeclDepth !== null &&
        (depth === topLevelDeclDepth
          ? !inTopLevelDeclInit
          : depth > topLevelDeclDepth &&
            parentOpener.inDeclBindingPattern &&
            !parentOpener.inDefaultRhs &&
            (parentOpener.type !== 'brace' || parentOpener.inPropValue))
      const isComputedMethodKeyCandidate =
        (isInClassBody() || currentBraceKind() === 'expr') &&
        (lastToken === 'semiOrBlockEnd' || justSawComma || afterStatic || afterAccessor || (isInClassBody() && wasAtLineStart && lastToken !== 'exprOp' && lastToken !== 'dot'))
      inModuleImportDecl = false
      inModuleExportDecl = false
      expectingModuleSpecifier = false
      openers.push({
        type: 'bracket',
        ternaryDepth: 0,
        inDeclBindingPattern: inArrayPatternBinding,
        inDefaultRhs: false,
        isComputedMethodKeyCandidate,
      })
      canStartRegex = true
      lastToken = 'exprOp'
      resetPendingStatementFlags()
      i++
      continue
    }
    if (ch === ']') {
      const poppedBracket = openers[openers.length - 1]?.type === 'bracket' ? openers.pop() : undefined
      prunePendingAbove(openers.length)
      if (topLevelDeclDepth !== null && openers.length < topLevelDeclDepth) {
        topLevelDeclDepth = null
        inTopLevelDeclInit = false
      }
      if (pendingGeneratorByDepth.has(openers.length) && content[skipJsWsAndComments(content, i + 1)] !== '(') {
        pendingGeneratorByDepth.delete(openers.length)
      }
      if (poppedBracket?.type === 'bracket' && poppedBracket.isComputedMethodKeyCandidate && content[skipJsWsAndComments(content, i + 1)] === '(') {
        pendingSyncMethodHeaderAtDepth.add(openers.length)
      }
      canStartRegex = false
      lastToken = 'otherExprEnd'
      resetPendingStatementFlags()
      i++
      continue
    }
    if (ch === '{') {
      const depth = openers.length
      const scope = currentScopeFlags()
      const pendingBraceHere = popPendingBrace(depth)
      pendingAsyncByDepth.delete(depth)
      pendingArrowAsyncByDepth.delete(depth)
      const inParentDeclBinding = isCurrentDeclBindingPosition()
      if (pendingBraceHere) {
        pendingMethodAsyncByDepth.delete(depth)
        pendingGeneratorByDepth.delete(depth)
        openers.push({
          type: 'brace',
          kind: pendingBraceHere.kind,
          ternaryDepth: 0,
          inAsync: pendingBraceHere.inAsync,
          inGenerator: pendingBraceHere.inGenerator,
          inFunction: pendingBraceHere.inFunction,
          isClassBody: pendingBraceHere.isClassBody,
          outerScope: pendingBraceHere.outerScope,
          inClassFieldInit: false,
          inDeclBindingPattern: false,
          inDefaultRhs: false,
          inPropValue: false,
        })
      } else if (lastToken === 'arrow') {
        if (conciseArrowStack.length > 0 && conciseArrowStack[conciseArrowStack.length - 1].openerLen === depth) {
          conciseArrowStack.pop()
        }
        pendingMethodAsyncByDepth.delete(depth)
        pendingGeneratorByDepth.delete(depth)
        openers.push({
          type: 'brace',
          kind: 'block',
          ternaryDepth: 0,
          inAsync: arrowIsAsync,
          inGenerator: false,
          inFunction: true,
          isClassBody: false,
          isArrowBlockBody: true,
          inDeclBindingPattern: false,
          inDefaultRhs: false,
          inPropValue: false,
        })
      } else {
        const isStaticBlock = afterStatic && isInClassBody()
        const isExprBrace = !isStaticBlock && (lastToken === 'exprOp' || lastToken === 'regexPrefixKw' || lastToken === 'declKw')
        const hasMethodAsync = pendingMethodAsyncByDepth.delete(depth)
        const hasMethodGen = pendingGeneratorByDepth.delete(depth)
        // 物件字面量與類別內之方法/getter/setter（如 `{ m() {} }`、`{ get x() {} }`）或 `static {}` 擁有獨立函式邊界，不可繼承外層 async/generator 狀態。
        const isMethodBody = !isExprBrace && (isStaticBlock || hasMethodAsync || hasMethodGen || justClosedNormalParen)
        openers.push({
          type: 'brace',
          kind: isExprBrace ? 'expr' : 'block',
          ternaryDepth: 0,
          inAsync: isStaticBlock ? false : isMethodBody ? hasMethodAsync : scope.inAsync,
          inGenerator: isStaticBlock ? false : isMethodBody ? hasMethodGen : scope.inGenerator,
          inFunction: isStaticBlock ? true : isMethodBody ? true : scope.inFunction,
          isClassBody: false,
          inDeclBindingPattern: inParentDeclBinding,
          inDefaultRhs: false,
          inPropValue: false,
        })
      }
      canStartRegex = true
      lastToken = 'semiOrBlockEnd'
      resetPendingStatementFlags()
      i++
      continue
    }
    if (ch === '}') {
      const popped = openers.pop()
      prunePendingAbove(openers.length)
      clearNonArrowPendingAtCurrentDepth()
      if (topLevelDeclDepth !== null && openers.length < topLevelDeclDepth) {
        topLevelDeclDepth = null
        inTopLevelDeclInit = false
      }
      if (popped?.type === 'brace') {
        if (popped.kind === 'template') {
          resetPendingStatementFlags()
          i = readTemplateChunk(i + 1)
          continue
        }
        if (popped.kind === 'expr' || popped.kind === 'exprBody') {
          canStartRegex = false
          lastToken = 'otherExprEnd'
        } else {
          canStartRegex = true
          lastToken = 'semiOrBlockEnd'
        }
      } else {
        canStartRegex = true
        lastToken = 'semiOrBlockEnd'
      }
      const closedArrowBlock = popped?.type === 'brace' && Boolean(popped.isArrowBlockBody)
      resetPendingStatementFlags()
      if (closedArrowBlock) {
        // 區塊體箭頭函式結束時，若同層外圍尚有未隔著未配對三元 `?` 的簡潔箭頭（如 `x => y => {}`、
        // `x => cond ? () => {} : () => {}`），須一併結束，避免殘留項目在後續 ASI 換行後遮蔽外層作用域。
        const depthAfterPop = openers.length
        const ternaryDepth = getTernaryDepth()
        while (conciseArrowStack.length > 0) {
          const topConcise = conciseArrowStack[conciseArrowStack.length - 1]
          if (topConcise.openerLen !== depthAfterPop || ternaryDepth > topConcise.startTernaryDepth) break
          conciseArrowStack.pop()
        }
        asiOnNewline = true
        justClosedArrowBlock = true
      }
      i++
      continue
    }
    if (ch === '?' && content[i + 1] === '.' && !(content[i + 2] >= '0' && content[i + 2] <= '9')) {
      clearNonArrowPendingAtCurrentDepth()
      canStartRegex = false
      lastToken = 'dot'
      resetPendingStatementFlags()
      i += 2
      continue
    }
    if (ch === '?') {
      clearNonArrowPendingAtCurrentDepth()
      if (content[i + 1] === '?') {
        i += content[i + 2] === '=' ? 3 : 2
      } else {
        incTernaryDepth()
        i++
      }
      canStartRegex = true
      lastToken = 'exprOp'
      resetPendingStatementFlags()
      continue
    }
    if (ch === ':') {
      clearNonArrowPendingAtCurrentDepth()
      const depth = openers.length
      const prevTernaryDepth = getTernaryDepth()
      // 三元條件的 `:`（未比箭頭起始層更深）或 `switch` `case:` 皆會結束該層簡潔箭頭主體。
      while (conciseArrowStack.length > 0) {
        const topConcise = conciseArrowStack[conciseArrowStack.length - 1]
        if (topConcise.openerLen !== depth || prevTernaryDepth > topConcise.startTernaryDepth) break
        conciseArrowStack.pop()
      }
      if (prevTernaryDepth > 0) {
        decTernaryDepth()
        lastToken = 'exprOp'
      } else {
        const top = openers[openers.length - 1]
        if (top?.type === 'brace' && top.inDeclBindingPattern && !top.inDefaultRhs) {
          top.inPropValue = true
        }
        if (currentBraceKind() === 'expr') {
          lastToken = 'exprOp'
        } else if (openers.length === 0 || (top?.type === 'brace' && (currentBraceKind() === 'block' || currentBraceKind() === 'exprBody'))) {
          // 陳述句層級的標籤（label:）或 switch case:/default: 之後接續的 `{` 為區塊，而非物件字面量。
          lastToken = 'semiOrBlockEnd'
        } else {
          lastToken = 'exprOp'
        }
      }
      canStartRegex = true
      resetPendingStatementFlags()
      i++
      continue
    }
    if (ch === '.') {
      clearNonArrowPendingAtCurrentDepth()
      inModuleImportDecl = false
      inModuleExportDecl = false
      expectingModuleSpecifier = false
      if (content[i + 1] === '.' && content[i + 2] === '.') {
        canStartRegex = true
        lastToken = 'exprOp'
        i += 3
      } else if (content[i + 1] >= '0' && content[i + 1] <= '9') {
        i++
        while (i < len && /[0-9_]/.test(content[i])) i++
        if (i < len && (content[i] === 'e' || content[i] === 'E')) {
          i++
          if (i < len && (content[i] === '+' || content[i] === '-')) i++
          while (i < len && /[0-9_]/.test(content[i])) i++
        }
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else {
        canStartRegex = false
        lastToken = 'dot'
        lastDotSeq = thisTokenSeq
        i++
      }
      resetPendingStatementFlags()
      continue
    }
    if ((ch === '+' && content[i + 1] === '+') || (ch === '-' && content[i + 1] === '-')) {
      clearNonArrowPendingAtCurrentDepth()
      canStartRegex = false
      lastToken = 'otherExprEnd'
      resetPendingStatementFlags()
      i += 2
      continue
    }
    if (ch === '=' && content[i + 1] === '>') {
      const depth = openers.length
      const wasArrowAsync = pendingArrowAsyncByDepth.delete(depth)
      pendingAsyncByDepth.delete(depth)
      pendingMethodAsyncByDepth.delete(depth)
      pendingGeneratorByDepth.delete(depth)
      canStartRegex = true
      lastToken = 'arrow'
      resetPendingStatementFlags()
      arrowIsAsync = wasArrowAsync
      conciseArrowStack.push({
        openerLen: depth,
        isAsync: wasArrowAsync,
        startTernaryDepth: getTernaryDepth(),
      })
      i += 2
      continue
    }
    if (ch === '#') {
      const privIdent = readJsIdentifier(content, i + 1)
      if (privIdent) {
        const depth = openers.length
        const pendingAsyncHere = pendingAsyncByDepth.get(depth)
        const wasMethodSepHere =
          lastToken === 'semiOrBlockEnd' ||
          justSawComma ||
          afterStatic ||
          afterAccessor ||
          (isInClassBody() && wasAtLineStart && lastToken !== 'exprOp' && lastToken !== 'dot')
        pendingAsyncByDepth.delete(depth)
        pendingArrowAsyncByDepth.delete(depth)
        if (pendingAsyncHere?.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
        if (pendingGeneratorByDepth.has(depth) && content[skipJsWsAndComments(content, privIdent.nextIndex)] !== '(') {
          pendingGeneratorByDepth.delete(depth)
        }
        if (isInClassBody() && wasMethodSepHere && content[skipJsWsAndComments(content, privIdent.nextIndex)] === '(') {
          pendingSyncMethodHeaderAtDepth.add(depth)
        }
        canStartRegex = false
        lastToken = 'otherExprEnd'
        resetPendingStatementFlags()
        i = privIdent.nextIndex
        continue
      }
    }
    const ident = readJsIdentifier(content, i)
    if (ident) {
      if (lastDotSeq === thisTokenSeq - 1 && ident.word === 'createElementNS') {
        lastCreateElementNsSeq = thisTokenSeq
      }
      i = ident.nextIndex
      const word = ident.word
      const depth = openers.length
      const prevToken = lastToken
      const prevLabelAsi = labelAsiPending
      const wasExportDefault = afterExportDefault
      const wasStatic = afterStatic
      const wasAccessor = afterAccessor
      const inClassHere = isInClassBody()
      const wasMethodSep =
        prevToken === 'semiOrBlockEnd' ||
        justSawComma ||
        wasStatic ||
        wasAccessor ||
        (inClassHere && wasAtLineStart && prevToken !== 'exprOp' && prevToken !== 'dot')
      const pendingAsyncHere = pendingAsyncByDepth.get(depth)
      const scope = currentScopeFlags()

      pendingAsyncByDepth.delete(depth)
      pendingArrowAsyncByDepth.delete(depth)
      asiOnNewline = false
      labelAsiPending = false
      afterStatic = false
      afterAccessor = false
      justSawComma = false
      justClosedNormalParen = false
      arrowIsAsync = false
      pendingCatchParam = false

      const nextTokAfterIdent = content[skipJsWsAndComments(content, i)]
      const isMethodNameToken =
        prevToken !== 'dot' &&
        !prevLabelAsi &&
        (inClassHere || currentBraceKind() === 'expr') &&
        nextTokAfterIdent === '(' &&
        (Boolean(pendingAsyncHere?.isMethodCandidate) || pendingGeneratorByDepth.has(depth))

      if (prevToken !== 'dot' && !isMethodNameToken) {
        pendingGeneratorByDepth.delete(depth)
      }

      if (prevToken === 'dot') {
        pendingMethodAsyncByDepth.delete(depth)
        pendingGeneratorByDepth.delete(depth)
        pendingSyncMethodHeaderAtDepth.delete(depth)
        canStartRegex = false
        lastToken = 'otherExprEnd'
        afterExport = false
        afterExportDefault = false
      } else if (prevLabelAsi) {
        // `break label` / `continue label` 之標籤識別字後方遇到換行時仍須觸發 ASI。
        asiOnNewline = true
        canStartRegex = false
        lastToken = 'otherExprEnd'
        afterExport = false
        afterExportDefault = false
      } else if (isMethodNameToken) {
        // 類別或物件字面量中的保留字／關鍵字方法名（如 `async catch()`、`*class()`、`*function()`）須保留 async／generator 修飾狀態，不可進入關鍵字陳述式分支。
        if (pendingAsyncHere?.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
        canStartRegex = false
        lastToken = 'otherExprEnd'
        afterExport = false
        afterExportDefault = false
      } else if (word === 'import' && depth === 0) {
        afterExport = false
        afterExportDefault = false
        inModuleImportDecl = true
        inModuleExportDecl = false
        expectingModuleSpecifier = false
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else if (word === 'export' && depth === 0) {
        afterExport = true
        afterExportDefault = false
        topLevelDeclDepth = null
        inTopLevelDeclInit = false
        inModuleExportDecl = true
        inModuleImportDecl = false
        expectingModuleSpecifier = false
        canStartRegex = true
        lastToken = 'semiOrBlockEnd'
      } else if (word === 'default' && afterExport) {
        afterExport = false
        afterExportDefault = true
        inModuleExportDecl = false
        canStartRegex = true
        lastToken = 'regexPrefixKw'
      } else if (word === 'from' && depth === 0 && (inModuleImportDecl || inModuleExportDecl)) {
        afterExport = false
        afterExportDefault = false
        inModuleImportDecl = false
        inModuleExportDecl = false
        expectingModuleSpecifier = true
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else if (word === 'extends' && topPendingBrace(depth)?.isClassBody) {
        // `class extends <expr> { ... }` 的繼承子句屬於表達式位置（例如 `class extends function() {} {}`）。
        afterExport = false
        afterExportDefault = false
        canStartRegex = true
        lastToken = 'exprOp'
      } else if (word === 'static' && wasMethodSep && inClassHere && !wasAccessor && nextTokAfterIdent !== '(') {
        afterExport = false
        afterExportDefault = false
        afterStatic = true
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else if (
        (word === 'get' || word === 'set') &&
        wasMethodSep &&
        (inClassHere || currentBraceKind() === 'expr') &&
        nextTokAfterIdent !== '(' &&
        nextTokAfterIdent !== ':' &&
        nextTokAfterIdent !== ',' &&
        nextTokAfterIdent !== '=' &&
        nextTokAfterIdent !== ';'
      ) {
        afterExport = false
        afterExportDefault = false
        afterAccessor = true
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else if ((inClassHere || currentBraceKind() === 'expr') && wasMethodSep && nextTokAfterIdent === '(' && !pendingAsyncHere) {
        // 同步物件／類別方法（含名為 `async`、`static` 與 `set async`/`set static`）之參數列需立即建立非 async 函式邊界。
        afterExport = false
        afterExportDefault = false
        pendingSyncMethodHeaderAtDepth.add(depth)
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else if (word === 'function' || word === 'class') {
        afterExport = false
        afterExportDefault = false
        inModuleImportDecl = false
        inModuleExportDecl = false
        expectingModuleSpecifier = false
        if (topLevelDeclDepth !== null && depth === topLevelDeclDepth && !inTopLevelDeclInit) {
          topLevelDeclDepth = null
          inTopLevelDeclInit = false
        }
        const isAsyncFn = word === 'function' && Boolean(pendingAsyncHere)
        const exprFromPrev =
          prevToken === 'exprOp' ||
          prevToken === 'arrow' ||
          prevToken === 'regexPrefixKw' ||
          (isAsyncFn && pendingAsyncHere!.isExprPos)
        const isExpr = exprFromPrev && !wasExportDefault && !(isAsyncFn && pendingAsyncHere!.afterExportDefault)
        if (!scope.inFunction && !isExpr) {
          let afterDeclKw = skipJsWsAndComments(content, i)
          if (word === 'function' && content[afterDeclKw] === '*') {
            afterDeclKw = skipJsWsAndComments(content, afterDeclKw + 1)
          }
          const declIdent = readJsIdentifier(content, afterDeclKw)
          if (declIdent?.word === 'await') topLevelDeclaredAwait = true
        }
        pushPendingBrace(depth, {
          kind: isExpr ? 'exprBody' : 'block',
          inAsync: isAsyncFn,
          inGenerator: false,
          inFunction: word === 'function',
          isClassBody: word === 'class',
          outerScope: word === 'class' ? scope : undefined,
        })
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else if (word === 'async') {
        afterExport = false
        afterExportDefault = false
        if (pendingAsyncHere) {
          // `async async =>` 的第二個 `async` 為參數識別字；物件／類別 `{ async async() {} }` 則為方法名。
          if (pendingAsyncHere.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
          pendingArrowAsyncByDepth.add(depth)
          canStartRegex = false
          lastToken = 'otherExprEnd'
        } else {
          const isExprPos = prevToken === 'exprOp' || prevToken === 'arrow' || prevToken === 'regexPrefixKw'
          pendingAsyncByDepth.set(depth, {
            isExprPos,
            afterExportDefault: wasExportDefault,
            isMethodCandidate: wasMethodSep,
          })
          canStartRegex = false
          lastToken = 'otherExprEnd'
        }
      } else if (word === 'for') {
        afterExport = false
        afterExportDefault = false
        canStartRegex = true
        lastToken = 'for'
      } else if (word === 'const' || word === 'let' || word === 'var') {
        afterExport = false
        afterExportDefault = false
        inModuleImportDecl = false
        inModuleExportDecl = false
        expectingModuleSpecifier = false
        const parent = openers[depth - 1]
        const inDeclScope =
          !scope.inFunction &&
          (depth === 0 ||
            (parent?.type === 'paren' && parent.kind === 'for') ||
            (parent?.type === 'brace' && parent.kind === 'block'))
        if (inDeclScope && content[skipJsWsAndComments(content, i)] !== ':') {
          topLevelDeclDepth = depth
          inTopLevelDeclInit = false
        }
        canStartRegex = false
        lastToken = 'declKw'
      } else if (word === 'catch') {
        afterExport = false
        afterExportDefault = false
        if (!scope.inFunction && !inClassHere && currentBraceKind() !== 'expr' && !pendingAsyncHere && content[skipJsWsAndComments(content, i)] === '(') {
          pendingCatchParam = true
        }
        canStartRegex = false
        lastToken = 'otherExprEnd'
      } else if (word === 'of' || word === 'in') {
        afterExport = false
        afterExportDefault = false
        if (pendingAsyncHere) {
          if (pendingAsyncHere.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
          pendingArrowAsyncByDepth.add(depth)
          canStartRegex = false
          lastToken = 'otherExprEnd'
        } else if (innermostParenKind() === 'for' && (word === 'in' || prevToken === 'otherExprEnd')) {
          if (topLevelDeclDepth === depth) {
            topLevelDeclDepth = null
            inTopLevelDeclInit = false
          }
          canStartRegex = true
          lastToken = 'regexPrefixKw'
        } else if (word === 'in') {
          canStartRegex = true
          lastToken = 'exprOp'
        } else {
          canStartRegex = false
          lastToken = 'otherExprEnd'
        }
      } else if (word === 'yield') {
        afterExport = false
        afterExportDefault = false
        if (pendingAsyncHere) {
          if (pendingAsyncHere.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
          pendingArrowAsyncByDepth.add(depth)
          canStartRegex = false
          lastToken = 'otherExprEnd'
        } else if (scope.inGenerator) {
          canStartRegex = true
          lastToken = 'regexPrefixKw'
          asiOnNewline = true
        } else {
          canStartRegex = false
          lastToken = 'otherExprEnd'
        }
      } else if (word === 'await') {
        afterExport = false
        afterExportDefault = false
        const nextTokPos = skipJsWsAndComments(content, i)
        const isObjectKey = content[nextTokPos] === ':'
        if (prevToken === 'for') {
          // `for await (... of ...)` 須保留 `for` 狀態，後續 `(` 才會被辨識為 for 迴圈標頭。
          canStartRegex = true
          lastToken = 'for'
        } else if ((prevToken === 'declKw' || isCurrentDeclBindingPosition()) && !isObjectKey) {
          if (!scope.inFunction) topLevelDeclaredAwait = true
          canStartRegex = false
          lastToken = 'otherExprEnd'
        } else if (scope.inAsync) {
          canStartRegex = true
          lastToken = 'regexPrefixKw'
        } else if (scope.inFunction || topLevelDeclaredAwait) {
          canStartRegex = false
          lastToken = 'otherExprEnd'
        } else {
          // 頂層未宣告之 await 視同 ESM top-level await，但若後方直接為單一 `=` 賦值則退回識別字。
          if (content[nextTokPos] === '=' && content[nextTokPos + 1] !== '=' && content[nextTokPos + 1] !== '>') {
            topLevelDeclaredAwait = true
            canStartRegex = false
            lastToken = 'otherExprEnd'
          } else {
            canStartRegex = true
            lastToken = 'regexPrefixKw'
          }
        }
      } else if (JS_PAREN_REGEX_KEYWORDS.has(word)) {
        afterExport = false
        afterExportDefault = false
        canStartRegex = true
        lastToken = 'ctrl'
      } else if (JS_BLOCK_PREFIX_KEYWORDS.has(word)) {
        afterExport = false
        afterExportDefault = false
        canStartRegex = true
        lastToken = 'blockPrefixKw'
      } else if (JS_REGEX_PREFIX_KEYWORDS.has(word)) {
        afterExport = false
        afterExportDefault = false
        canStartRegex = true
        lastToken = 'regexPrefixKw'
        if (JS_ASI_PREFIX_KEYWORDS.has(word)) asiOnNewline = true
      } else if (word === 'break' || word === 'continue') {
        afterExport = false
        afterExportDefault = false
        canStartRegex = false
        lastToken = 'otherExprEnd'
        asiOnNewline = true
        labelAsiPending = true
      } else if (word === 'debugger') {
        afterExport = false
        afterExportDefault = false
        canStartRegex = false
        lastToken = 'otherExprEnd'
        asiOnNewline = true
      } else {
        afterExport = false
        afterExportDefault = false
        if (pendingAsyncHere) {
          if (pendingAsyncHere.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
          pendingArrowAsyncByDepth.add(depth)
        }
        canStartRegex = false
        lastToken = 'otherExprEnd'
      }
      continue
    }
    if (/[0-9]/.test(ch)) {
      const depth = openers.length
      const pendingAsyncHere = pendingAsyncByDepth.get(depth)
      pendingAsyncByDepth.delete(depth)
      pendingArrowAsyncByDepth.delete(depth)
      if (pendingAsyncHere?.isMethodCandidate) pendingMethodAsyncByDepth.add(depth)
      else if (!pendingMethodAsyncByDepth.has(depth)) pendingMethodAsyncByDepth.delete(depth)
      let seenDot = false
      while (i < len) {
        const nc = content[i]
        if (nc === '.') {
          // `1..toString()` 或 `1.0.prop` 的第二個 `.` 為屬性存取運算子，不可一併吞入數值字面量。
          if (seenDot) break
          seenDot = true
          i++
          continue
        }
        if (!/[0-9a-fA-FxXoObBn_]/.test(nc)) break
        i++
      }
      const wasMethodSepBeforeNum =
        lastToken === 'semiOrBlockEnd' ||
        justSawComma ||
        afterStatic ||
        afterAccessor ||
        (isInClassBody() && wasAtLineStart && lastToken !== 'exprOp' && lastToken !== 'dot')
      if (pendingGeneratorByDepth.has(depth) && content[skipJsWsAndComments(content, i)] !== '(') {
        pendingGeneratorByDepth.delete(depth)
      }
      if ((isInClassBody() || currentBraceKind() === 'expr') && wasMethodSepBeforeNum && content[skipJsWsAndComments(content, i)] === '(') {
        pendingSyncMethodHeaderAtDepth.add(depth)
      }
      canStartRegex = false
      lastToken = 'otherExprEnd'
      resetPendingStatementFlags()
      continue
    }
    if (ch === '*') {
      const depth = openers.length
      const pendingBraceHere = topPendingBrace(depth)
      const pendingAsyncHere = pendingAsyncByDepth.get(depth)
      const inClassMethodStart = isInClassBody() && wasAtLineStart && lastToken !== 'exprOp' && lastToken !== 'dot'
      pendingArrowAsyncByDepth.delete(depth)
      if (pendingBraceHere && pendingBraceHere.inFunction) {
        pendingBraceHere.inGenerator = true
      } else if (lastToken === 'semiOrBlockEnd' || justSawComma || afterStatic || pendingAsyncHere?.isMethodCandidate || inClassMethodStart) {
        pendingGeneratorByDepth.add(depth)
        if (pendingAsyncHere?.isMethodCandidate) {
          pendingAsyncByDepth.delete(depth)
          pendingMethodAsyncByDepth.add(depth)
        }
      } else {
        pendingAsyncByDepth.delete(depth)
      }
      canStartRegex = true
      lastToken = 'exprOp'
      resetPendingStatementFlags()
      i++
      continue
    }
    if (ch === ';') {
      const depth = openers.length
      clearNonArrowPendingAtCurrentDepth()
      pendingBraceByDepth.delete(depth)
      popConciseArrowsAtOrAbove(depth)
      inModuleImportDecl = false
      inModuleExportDecl = false
      expectingModuleSpecifier = false
      const topBrace = openers[openers.length - 1]
      if (topBrace?.type === 'brace' && topBrace.isClassBody) {
        topBrace.inClassFieldInit = false
      }
      if (topLevelDeclDepth !== null && depth === topLevelDeclDepth) {
        topLevelDeclDepth = null
        inTopLevelDeclInit = false
      }
      canStartRegex = true
      lastToken = 'semiOrBlockEnd'
      resetPendingStatementFlags()
      i++
      continue
    }
    if (ch === ',') {
      const depth = openers.length
      clearNonArrowPendingAtCurrentDepth()
      popConciseArrowsAtOrAbove(depth)
      if (topLevelDeclDepth !== null) {
        if (depth === topLevelDeclDepth) inTopLevelDeclInit = false
        else if (depth > topLevelDeclDepth) {
          const parent = openers[depth - 1]
          parent.inDefaultRhs = false
          if (parent.type === 'brace') parent.inPropValue = false
        }
      }
      canStartRegex = true
      lastToken = 'exprOp'
      resetPendingStatementFlags()
      justSawComma = true
      i++
      continue
    }
    if (ch === '=' && content[i + 1] !== '=') {
      inModuleImportDecl = false
      inModuleExportDecl = false
      expectingModuleSpecifier = false
      const topBrace = openers[openers.length - 1]
      if (topBrace?.type === 'brace' && topBrace.isClassBody) {
        topBrace.inClassFieldInit = true
      }
      if (topLevelDeclDepth !== null) {
        if (openers.length === topLevelDeclDepth) inTopLevelDeclInit = true
        else if (openers.length > topLevelDeclDepth) openers[openers.length - 1].inDefaultRhs = true
      }
    }
    clearNonArrowPendingAtCurrentDepth()
    canStartRegex = true
    lastToken = 'exprOp'
    resetPendingStatementFlags()
    i++
  }
  return literals
}

function extractJsStringLiterals(content: string): string[] {
  return scanJsStringLiterals(content)
}

function neutralizeSafeSvgNamespaces(content: string): string {
  if (!content.includes(SVG_NS_URL)) return content
  const safeSvgSpans: Array<{ start: number; end: number }> = []
  scanJsStringLiterals(content, safeSvgSpans)
  if (safeSvgSpans.length === 0) return content
  safeSvgSpans.sort((a, b) => a.start - b.start)
  let out = ''
  let cursor = 0
  for (const span of safeSvgSpans) {
    if (span.start < cursor) continue
    out += content.slice(cursor, span.start) + SAFE_SVG_NS_SENTINEL
    cursor = span.end
  }
  return out + content.slice(cursor)
}

function stripJsControlAndContinuations(content: string): string {
  // 先剝除 JS 行續接（含 U+2028/U+2029），避免先移除樣板換行後殘留孤立反斜線破壞續行識別。
  return content.replace(/[\t\r]|\\[tnrf]|\\(?:\r\n|[\r\n\f\u2028\u2029])/g, '')
}

const HOST_DOT_SEP = '(?:\\.|%2e|\\u3002|\\uff0e|\\uff61)'
const buildHostCorePattern = (includeLiteralSubDelims: boolean): string => {
  const labelChar = includeLiteralSubDelims
    ? "(?:[a-z0-9_~!$&'()*+,;=\"{}`-]+|%[0-9a-f]{2}|[^\\x00-\\x7f\\s\\u3002\\uff0e\\uff61])"
    : '(?:[a-z0-9_~!$&*+,;=-]+|%[0-9a-f]{2}|[^\\x00-\\x7f\\s\\u3002\\uff0e\\uff61])'
  return `(?:\\[[0-9a-f:.]+\\]|localhost${HOST_DOT_SEP}?(?=$|[:/?#\\s'"\`\\\\$])|\\d+${HOST_DOT_SEP}?(?=$|[:/?#\\s'"\`\\\\$])|0x[0-9a-f]+${HOST_DOT_SEP}?(?=$|[:/?#\\s'"\`\\\\$])|(?:[a-z0-9-]|%[0-9a-f]{2})*%[0-9a-f]{2}(?:[a-z0-9-]|%[0-9a-f]{2})*${HOST_DOT_SEP}?(?=$|[:/?#\\s'"\`\\\\$])|${labelChar}+(?:${HOST_DOT_SEP}${labelChar}+)+${HOST_DOT_SEP}?)`
}
const HOST_CORE_PATTERN = buildHostCorePattern(false)
const LITERAL_HOST_CORE_PATTERN = buildHostCorePattern(true)

function shouldKeepPercentSingleLabelUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const cleanHost = parsed.hostname.replace(/\.$/, '').toLowerCase()
    if (cleanHost.includes('.') || cleanHost.startsWith('[')) return true
    if (cleanHost === 'localhost' || /^\d+$/.test(cleanHost) || /^0x[0-9a-f]+$/i.test(cleanHost)) return true
    return false
  } catch {
    // 若無 `.`、`%2e` 或 UTS #46 點號之單一標籤含 `%` 且無法解析為合法 URL（如 "//foo%20bar/x"），不誤判為外部網域。
    const withoutScheme = rawUrl.replace(/^[a-z]+:\/\//i, '')
    const authority = withoutScheme.split(/[/?#]/)[0]
    const hostPart = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority
    const hostOnly = hostPart.startsWith('[') ? hostPart : hostPart.split(':')[0]
    const stripped = hostOnly.replace(/(?:\.|%2e|\u3002|\uff0e|\uff61)$/i, '')
    if (!/[.\u3002\uff0e\uff61]/.test(stripped) && !/%2e/i.test(stripped) && stripped.includes('%')) return false
    return true
  }
}

function extractHttpUrls(content: string, inDecodedLiteral = false): string[] {
  const urls: string[] = []
  // 大小寫不敏感比對 http(s):// 與 ws(s)://（含 JS 跳脫、續行、U+2028/U+2029 與單／零斜線跨協定寫法），避免靜態盤點遭切斷或逃脫繞過。
  const sep = '(?:[\\t\\r\\n\\u2028\\u2029]|\\\\[tnrf]|\\\\(?:\\r\\n|[\\r\\n\\f\\u2028\\u2029]))*'
  const slashUnit = `(?:(?:\\\\?\\/|\\\\{1,2})${sep})`
  const userinfo = inDecodedLiteral ? '(?:[^/?#\\t\\n\\r\\\\]*@)?' : '(?:[^/?#\\s\'"`<>\\\\]*@)?'
  const hostCore = inDecodedLiteral ? LITERAL_HOST_CORE_PATTERN : HOST_CORE_PATTERN
  const domainHostAhead = `(?=${userinfo}${hostCore})`
  const wsPrefix = `w${sep}s(?:${sep}s)?${sep}:${sep}(?:${slashUnit}+|${domainHostAhead})`
  const httpPrefix = `h${sep}t${sep}t${sep}p(?:${sep}s)?${sep}:${sep}(?:${slashUnit}+|${domainHostAhead})`
  const tail = inDecodedLiteral ? '((?:[^/?#\\t\\n\\r\\\\]*@)?[^\\s]+)' : `([^\\s'"\`<>)]+)`
  const regex = new RegExp(`(?:${httpPrefix}|${wsPrefix})${tail}`, 'gi')
  const sources = inDecodedLiteral ? [content] : [content, stripJsControlAndContinuations(content)]
  for (const source of sources) {
    for (const match of source.matchAll(regex)) {
      // 正規化跳脫斜線與 scheme 內控制字元；若在已解碼字串中含合法 userinfo 特殊字元（如 )/'/"/`/<），僅在 URL 解析失敗時才修剪句尾標點。
      const raw = match[0].replace(/[\t\r\n\u2028\u2029]|\\[tnrf]|\\(?:\r\n|[\r\n\f\u2028\u2029])/g, '')
      const normalized = raw.replace(/^(https?|wss?):(?:\\?\/|\\\\)+/i, '$1://').replace(/^(https?|wss?):(?!\/\/)/i, '$1://').replace(/\\\//g, '/')
      let cleaned = normalized
      if (inDecodedLiteral) {
        cleaned = cleaned.replace(/[,;]+$/, '')
        try {
          new URL(cleaned)
        } catch {
          cleaned = cleaned.replace(/[)"'<>.,;]+$/, '').replace(/^((?:https?|wss?):\/\/[^/:]+:\d+)(?::\d+)+$/i, '$1')
        }
      } else {
        cleaned = cleaned.replace(/[.,;]+$/, '').replace(/^((?:https?|wss?):\/\/[^/:]+:\d+)(?::\d+)+$/i, '$1')
      }
      if (shouldKeepPercentSingleLabelUrl(cleaned)) urls.push(cleaned)
    }
  }
  return [...new Set(urls)]
}

const PROTOCOL_RELATIVE_AUTHORITY = `(?:[^/?#\\s'"\`<>\\\\]*@)?${HOST_CORE_PATTERN}(?::\\d+)?(?:[/?#][^\\s'"\`<>]*)?`
const LITERAL_PROTOCOL_RELATIVE_AUTHORITY = `(?:[^/?#\\t\\n\\r\\\\]*@)?${LITERAL_HOST_CORE_PATTERN}(?::\\d+)?(?:[/?#][^\\s]*)?`

function extractProtocolRelativeUrls(content: string): string[] {
  const urls: string[] = []
  // 匹配帶引號／反引號（含前置空白、JS 跳脫／續行、含多 @ 的 userinfo、樣板 ${...} 與尾端空白／括號）的網路路徑字面量。
  const sep = '(?:[\\t\\r\\n\\u2028\\u2029]|\\\\[tnrf]|\\\\(?:\\r\\n|[\\r\\n\\f\\u2028\\u2029]))*'
  const prefix = `(?:(?:\\/\\/|\\\\?\\/|\\\\{1,2})${sep}){2,}`
  const regex = new RegExp(
    `(['"\`])[\\x00-\\x20]*${prefix}(${PROTOCOL_RELATIVE_AUTHORITY})(?=$|[:/?#\\s'"\`\\\\$])`,
    'gi',
  )
  for (const source of [content, stripJsControlAndContinuations(content)]) {
    for (const match of source.matchAll(regex)) {
      const candidate = `https://${match[2].replace(/\\\//g, '/')}`
      if (shouldKeepPercentSingleLabelUrl(candidate)) urls.push(candidate)
    }
  }
  return [...new Set(urls)]
}

function parseMetaRefreshUrl(refreshContent: string): string | null {
  const len = refreshContent.length
  let pos = 0
  const skipWs = () => {
    while (pos < len && /[\t\n\f\r ]/.test(refreshContent[pos])) pos++
  }
  skipWs()
  if (pos >= len || !/[0-9.]/.test(refreshContent[pos])) return null
  while (pos < len && /[0-9.]/.test(refreshContent[pos])) pos++
  // 容許小數延遲後緊接任意非空白字元至分號（瀏覽器寬鬆解析）或標準 ; / , / 空白分隔。
  const wsBeforeSep = pos
  skipWs()
  if (pos < len && (refreshContent[pos] === ';' || refreshContent[pos] === ',')) {
    pos++
    skipWs()
  } else if (pos === wsBeforeSep) {
    const sepMatch = /[;,]/.exec(refreshContent.slice(pos))
    if (!sepMatch) return null
    pos += sepMatch.index + 1
    skipWs()
  }
  if (pos >= len) return null
  const urlPrefix = /^url[\t\n\f\r ]*=[\t\n\f\r ]*/i.exec(refreshContent.slice(pos))
  if (urlPrefix) pos += urlPrefix[0].length
  if (pos >= len) return null
  const quote = refreshContent[pos]
  if (quote === '"' || quote === "'") {
    pos++
    const close = refreshContent.indexOf(quote, pos)
    const target = refreshContent.slice(pos, close === -1 ? len : close)
    return target || null
  }
  const target = refreshContent.slice(pos).replace(/[\t\n\f\r ]+$/, '')
  return target || null
}

function extractJsExternalUrls(content: string, srcdocDepth = 0): string[] {
  const urls = [...extractHttpUrls(content), ...extractProtocolRelativeUrls(content)]
  const literalAuthRegex = new RegExp(`^(?:\\/\\/+|(?:\\/|\\\\){2,})(${LITERAL_PROTOCOL_RELATIVE_AUTHORITY})`, 'i')
  const embeddedHtmlAttrRegex =
    /(?:^|[\s<"'`])(srcset|imagesrcset|ping|style|srcdoc|xlink:href|src|href|poster|data|action|formaction|background|codebase)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi
  const pushEmbeddedTarget = (rawTarget: string): void => {
    const trimmedTarget = trimControlAndSpace(rawTarget).replace(/[\t\n\r]+/g, '')
    if (!trimmedTarget) return
    const classified = classifyHtmlTarget('inline.js', rawTarget)
    if (classified.kind !== 'external') return
    if (classified.origin) {
      try {
        const resolved = new URL(trimmedTarget, 'https://local.invalid/').href
        if (shouldKeepPercentSingleLabelUrl(resolved)) urls.push(resolved)
        return
      } catch {
        // 交由下方正規化網路路徑或保留原字串檢查。
      }
    }
    if (/^(?:\/\/|\\\\|\/\\|\\\/)/.test(trimmedTarget)) {
      const normalized = `https://${trimmedTarget.replace(/^(?:\/|\\)+/, '').replace(/\\/g, '/')}`
      if (shouldKeepPercentSingleLabelUrl(normalized)) urls.push(normalized)
      return
    }
    urls.push(trimmedTarget)
  }
  const scanEmbeddedCss = (rawCss: string): void => {
    const { decodedCode, quotedStrings, urlTargets } = tokenizeRawCss(rawCss)
    for (const target of urlTargets) pushEmbeddedTarget(target)
    if (/@import\b|image-set\s*\(/i.test(decodedCode)) {
      for (const str of quotedStrings) {
        pushEmbeddedTarget(str)
        urls.push(...extractHttpUrls(str, true))
      }
    }
    urls.push(...extractHttpUrls(decodedCode, true))
  }
  const scanEmbeddedHtml = (htmlSource: string, depth: number): void => {
    for (const { tag, attrs, body } of scanHtmlTagsForAudit(htmlSource)) {
      if (tag === 'script' && body?.trim()) urls.push(...extractJsExternalUrls(body, depth))
      if (tag === 'style' && body) scanEmbeddedCss(body)
      if (tag === 'meta' && attrs.get('http-equiv')?.trim().toLowerCase() === 'refresh') {
        const refreshTarget = parseMetaRefreshUrl(attrs.get('content') ?? '')
        if (refreshTarget) {
          pushEmbeddedTarget(refreshTarget)
          urls.push(...extractHttpUrls(refreshTarget, true))
        }
      }
      for (const attr of HTML_URL_ATTRS) {
        const val = attrs.get(attr)
        if (val) {
          pushEmbeddedTarget(val)
          urls.push(...extractHttpUrls(val, true))
        }
      }
      for (const attr of ['srcset', 'imagesrcset'] as const) {
        const val = attrs.get(attr)
        if (val) {
          for (const u of parseSrcsetUrls(val)) {
            pushEmbeddedTarget(u)
            urls.push(...extractHttpUrls(u, true))
          }
        }
      }
      const pingVal = attrs.get('ping')
      if (pingVal) {
        for (const u of pingVal.trim().split(/\s+/).filter(Boolean)) {
          pushEmbeddedTarget(u)
          urls.push(...extractHttpUrls(u, true))
        }
      }
      const styleVal = attrs.get('style')
      if (styleVal) scanEmbeddedCss(styleVal)
      const srcdocVal = attrs.get('srcdoc')
      if (srcdocVal) {
        urls.push(...extractHttpUrls(srcdocVal, true))
        if (depth >= 4) urls.push('https://srcdoc-depth-exceeded.invalid/')
        else scanEmbeddedHtml(srcdocVal, depth + 1)
      }
    }
  }
  for (const literal of extractJsStringLiterals(content)) {
    const compact = literal.replace(/[\t\n\r]+/g, '')
    urls.push(...extractHttpUrls(literal, true), ...extractHttpUrls(compact, true))
    const trimmed = trimControlAndSpace(compact)
    const protoMatch = literalAuthRegex.exec(trimmed)
    if (protoMatch) {
      const candidate = `https://${protoMatch[1].replace(/\\/g, '/')}`
      if (shouldKeepPercentSingleLabelUrl(candidate)) urls.push(candidate)
    }
    for (const candidateSource of [literal, compact]) {
      if (/<[a-zA-Z]/.test(candidateSource)) {
        scanEmbeddedHtml(candidateSource, srcdocDepth)
      }
      for (const match of candidateSource.matchAll(embeddedHtmlAttrRegex)) {
        const attrName = match[1].toLowerCase()
        const decodedAttr = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '', true)
        if (!decodedAttr) continue
        if (attrName === 'style') {
          scanEmbeddedCss(decodedAttr)
        } else if (attrName === 'srcdoc') {
          urls.push(...extractHttpUrls(decodedAttr, true))
          if (/<[a-zA-Z]/.test(decodedAttr)) {
            if (srcdocDepth >= 4) urls.push('https://srcdoc-depth-exceeded.invalid/')
            else scanEmbeddedHtml(decodedAttr, srcdocDepth + 1)
          }
        } else if (attrName === 'srcset' || attrName === 'imagesrcset') {
          for (const u of parseSrcsetUrls(decodedAttr)) {
            pushEmbeddedTarget(u)
            urls.push(...extractHttpUrls(u, true))
          }
        } else if (attrName === 'ping') {
          for (const u of decodedAttr.trim().split(/\s+/).filter(Boolean)) {
            pushEmbeddedTarget(u)
            urls.push(...extractHttpUrls(u, true))
          }
        } else {
          pushEmbeddedTarget(decodedAttr)
          urls.push(...extractHttpUrls(decodedAttr, true))
        }
      }
      if (/url|image-set|@import|\\/i.test(candidateSource)) {
        scanEmbeddedCss(candidateSource)
      }
    }
  }
  return [...new Set(urls)]
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  colon: ':',
  sol: '/',
  bsol: '\\',
  backslash: '\\',
  lpar: '(',
  rpar: ')',
  period: '.',
  semi: ';',
  comma: ',',
  quest: '?',
  num: '#',
  excl: '!',
  plus: '+',
  equals: '=',
  lowbar: '_',
  hyphen: '-',
  dash: '-',
  lsqb: '[',
  rsqb: ']',
  lcub: '{',
  rcub: '}',
  verbar: '|',
  ast: '*',
  percnt: '%',
  commat: '@',
  dollar: '$',
  hat: '^',
  grave: '`',
  tilde: '~',
  tab: '\t',
  newline: '\n',
}

function decodeHtmlEntities(value: string, inAttribute = false): string {
  // 先還原 HTML 字元參照（含未帶分號的 &quot/&amp/&lt/&gt 舊式參照）再做 URL 正規化，防止以 &#104; / &colon; / &quot 繞過靜態掃描。
  const pattern = inAttribute
    ? /&#[xX]([0-9a-fA-F]+);?|&#([0-9]+);?|&([a-zA-Z][a-zA-Z0-9]*);|&(amp|AMP|lt|LT|gt|GT|quot|QUOT)(?![=;a-zA-Z0-9])/g
    : /&#[xX]([0-9a-fA-F]+);?|&#([0-9]+);?|&([a-zA-Z][a-zA-Z0-9]*);|&(amp|AMP|lt|LT|gt|GT|quot|QUOT)(?![;a-zA-Z0-9])/g
  return value.replace(pattern, (raw, hex, dec, named, legacy) => {
    if (named) {
      const key = named.toLowerCase()
      return Object.hasOwn(NAMED_HTML_ENTITIES, key) ? NAMED_HTML_ENTITIES[key] : raw
    }
    if (legacy) {
      const key = legacy.toLowerCase()
      return Object.hasOwn(NAMED_HTML_ENTITIES, key) ? NAMED_HTML_ENTITIES[key] : raw
    }
    const cp = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10)
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD'
  })
}

function trimControlAndSpace(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && value.charCodeAt(start) <= 0x20) start++
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--
  return value.slice(start, end)
}

function decodeCssEscapes(css: string): string {
  // 單趟展開 CSS 行續接（\CR/\LF/\FF）與跳脫字元（含十六進位與非十六進位 \u\r\l、h\ttps），避免兩段取代重複解碼。
  return css.replace(/\\(?:\r\n|[\r\n\f]|([0-9a-fA-F]{1,6})(?:\r\n|[\t\n\f\r ])?|([\s\S]))/g, (_raw, hex, escapedChar) => {
    if (hex) {
      const cp = Number.parseInt(hex, 16)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD'
    }
    return escapedChar ?? ''
  })
}

interface ScannedHtmlTag {
  tag: string
  attrs: Map<string, string>
  body?: string
  foreign?: boolean
}

const RAW_HTML_TEXT_TAGS = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes'])
const HTML_VOID_TAGS = new Set([
  'area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame', 'hr',
  'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])
const HTML_SPECIAL_TAGS = new Set([
  'address', 'applet', 'area', 'article', 'aside', 'base', 'basefont', 'bgsound',
  'blockquote', 'body', 'br', 'button', 'caption', 'center', 'col', 'colgroup',
  'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt', 'embed', 'fieldset', 'figcaption',
  'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'iframe', 'img', 'input',
  'keygen', 'li', 'link', 'listing', 'main', 'marquee', 'menu', 'meta', 'nav',
  'noembed', 'noframes', 'noscript', 'object', 'ol', 'p', 'param', 'plaintext',
  'pre', 'script', 'search', 'section', 'select', 'source', 'style', 'summary',
  'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead',
  'title', 'tr', 'track', 'ul', 'wbr', 'xmp',
])
const HTML_FOREIGN_BREAKOUT_TAGS = new Set([
  'b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt',
  'em', 'embed', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li',
  'listing', 'menu', 'meta', 'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span',
  'strong', 'strike', 'sub', 'sup', 'table', 'tt', 'u', 'ul', 'var',
])
const MATH_TEXT_INTEGRATION_TAGS = new Set(['mi', 'mo', 'mn', 'ms', 'mtext'])
const TAG_NAME_STICKY = /([a-zA-Z][a-zA-Z0-9:-]*)(?=[\t\n\f\r />])/y

function findHtmlCommentEnd(content: string, afterOpener: number): number {
  if (content[afterOpener] === '>') return afterOpener + 1
  if (content.startsWith('->', afterOpener)) return afterOpener + 2
  const normalEnd = content.indexOf('-->', afterOpener)
  const bangEnd = content.indexOf('--!>', afterOpener)
  if (normalEnd === -1 && bangEnd === -1) return content.length
  if (bangEnd !== -1 && (normalEnd === -1 || bangEnd < normalEnd)) return bangEnd + 4
  return normalEnd + 3
}

function scanHtmlTagAttributes(
  content: string,
  startPos: number,
  attrs: Map<string, string> | null,
): { nextPos: number; selfClosing: boolean } {
  const len = content.length
  let pos = startPos
  let selfClosing = false
  // 採狀態機解析屬性（雙引號、單引號、無引號各自獨立），僅以 HTML5 ASCII 空白分隔，避免 \u00a0 誤切屬性或引號內 `>` 提早結束起始／結束標籤。
  while (pos < len) {
    while (pos < len && /[\t\n\f\r ]/.test(content[pos])) pos++
    if (pos >= len) break
    if (content[pos] === '>') {
      pos++
      break
    }
    if (content[pos] === '/' && content[pos + 1] === '>') {
      selfClosing = true
      pos += 2
      break
    }
    if (content[pos] === '/') {
      pos++
      continue
    }
    const attrStart = pos
    // WHATWG §13.2.5.32-33：屬性名稱起始的 `=` 為合法屬性名稱首字元（如 `=src`、`=="..."`），不可略過以免遮蔽後續真實屬性或引號內 `>`。
    if (content[pos] === '=') pos++
    while (pos < len && !/[\t\n\f\r =/>]/.test(content[pos])) pos++
    const rawName = content.slice(attrStart, pos)
    const key = attrs ? rawName.toLowerCase() : ''
    while (pos < len && /[\t\n\f\r ]/.test(content[pos])) pos++
    let rawVal = ''
    if (pos < len && content[pos] === '=') {
      pos++
      while (pos < len && /[\t\n\f\r ]/.test(content[pos])) pos++
      if (pos < len && (content[pos] === '"' || content[pos] === "'")) {
        const quote = content[pos++]
        const valStart = pos
        while (pos < len && content[pos] !== quote) pos++
        if (attrs) rawVal = content.slice(valStart, pos)
        if (pos < len && content[pos] === quote) pos++
      } else {
        const valStart = pos
        while (pos < len && !/[\t\n\f\r >]/.test(content[pos])) pos++
        if (attrs) rawVal = content.slice(valStart, pos)
      }
    }
    if (attrs && !attrs.has(key)) attrs.set(key, decodeHtmlEntities(rawVal, true))
  }
  return { nextPos: pos, selfClosing }
}

function scanHtmlTags(content: string, rawNoscript = false): ScannedHtmlTag[] {
  const isRawTextTag = (tag: string): boolean => RAW_HTML_TEXT_TAGS.has(tag) || (rawNoscript && tag === 'noscript')
  const tags: ScannedHtmlTag[] = []
  // 追蹤 <svg>/<math>、integration points（scope barriers）與其內開啟的 HTML 元素，對齊 HTML5 foreign content 切換。
  const foreignStack: Array<{
    tag: string
    ns: 'svg' | 'math' | 'html'
    htmlIntegration: boolean
    mathTextIntegration: boolean
    special: boolean
  }> = []
  const foreignRawBuffers: Array<{ stackDepth: number; tagEntry: ScannedHtmlTag; chunks: string[] }> = []
  const flushForeignRawBuffers = () => {
    while (foreignRawBuffers.length > 0 && foreignRawBuffers[foreignRawBuffers.length - 1].stackDepth >= foreignStack.length) {
      const finished = foreignRawBuffers.pop()!
      finished.tagEntry.body = finished.chunks.join('')
    }
  }
  const inForeignContent = () => {
    if (foreignStack.length === 0) return false
    const top = foreignStack[foreignStack.length - 1]
    return top.ns !== 'html' && !top.htmlIntegration && !top.mathTextIntegration
  }
  const popForeignToIntegrationPoint = () => {
    while (foreignStack.length > 0) {
      const top = foreignStack[foreignStack.length - 1]
      if (top.ns === 'html' || top.htmlIntegration || top.mathTextIntegration) break
      foreignStack.pop()
    }
    flushForeignRawBuffers()
  }
  let i = 0
  const len = content.length
  while (i < len) {
    const lt = content.indexOf('<', i)
    const textEnd = lt === -1 ? len : lt
    if (textEnd > i && foreignRawBuffers.length > 0) {
      foreignRawBuffers[foreignRawBuffers.length - 1].chunks.push(decodeHtmlEntities(content.slice(i, textEnd)))
    }
    if (lt === -1) break
    if (content.startsWith('<!--', lt)) {
      i = findHtmlCommentEnd(content, lt + 4)
      continue
    }
    const topAtLt = foreignStack.length > 0 ? foreignStack[foreignStack.length - 1] : null
    if (topAtLt && topAtLt.ns !== 'html' && content.startsWith('<![CDATA[', lt)) {
      // WHATWG §13.2.5.42：adjusted current node 非 HTML 命名空間時（含 integration point）<![CDATA[ 進入 CDATA 區段。
      const cdataEnd = content.indexOf(']]>', lt + 9)
      const innerEnd = cdataEnd === -1 ? len : cdataEnd
      if (foreignRawBuffers.length > 0) {
        foreignRawBuffers[foreignRawBuffers.length - 1].chunks.push(content.slice(lt + 9, innerEnd))
      }
      i = cdataEnd === -1 ? len : cdataEnd + 3
      continue
    }
    if (content[lt + 1] === '?' || content[lt + 1] === '!') {
      // WHATWG §13.2.5.6 / §13.2.5.42：<?...>、<!DOCTYPE> 與非 CDATA 的 <!...> 皆消費至下一個 `>`，防止內含 </style> 提前結束外來樣式。
      const gt = content.indexOf('>', lt + 2)
      i = gt === -1 ? len : gt + 1
      continue
    }
    if (content[lt + 1] === '/') {
      TAG_NAME_STICKY.lastIndex = lt + 2
      const closeName = TAG_NAME_STICKY.exec(content)
      if (closeName) {
        const closeTag = closeName[1].toLowerCase()
        const top = foreignStack.length > 0 ? foreignStack[foreignStack.length - 1] : null
        if (top && top.ns !== 'html') {
          // WHATWG §13.2.6.5：stack top 為外來元素（含 integration point）時，結束標籤依 foreign content 規則分派。
          if (inForeignContent() && (closeTag === 'p' || closeTag === 'br')) {
            popForeignToIntegrationPoint()
          } else if (closeTag !== 'p' && closeTag !== 'br') {
            let fellBackToHtml = false
            for (let idx = foreignStack.length - 1; idx >= 0; idx--) {
              const entry = foreignStack[idx]
              if (entry.ns === 'html') {
                fellBackToHtml = true
                break
              }
              if (entry.tag === closeTag) {
                foreignStack.length = idx
                flushForeignRawBuffers()
                break
              }
            }
            if (fellBackToHtml) {
              for (let idx = foreignStack.length - 1; idx >= 0; idx--) {
                const entry = foreignStack[idx]
                if (entry.ns === 'html' && entry.tag === closeTag) {
                  foreignStack.length = idx
                  flushForeignRawBuffers()
                  break
                }
                if (entry.special || entry.htmlIntegration || entry.mathTextIntegration) break
              }
            }
          }
        } else {
          // WHATWG §13.2.6.4.7：stack top 為 HTML 元素時，僅比對 HTML 命名空間元素，遇 special 或 integration point 即止。
          for (let idx = foreignStack.length - 1; idx >= 0; idx--) {
            const entry = foreignStack[idx]
            if (entry.ns === 'html' && entry.tag === closeTag) {
              foreignStack.length = idx
              flushForeignRawBuffers()
              break
            }
            if (entry.special || entry.htmlIntegration || entry.mathTextIntegration) break
          }
        }
      }
      if (closeName) {
        i = scanHtmlTagAttributes(content, lt + 2 + closeName[1].length, null).nextPos
      } else {
        const closeGt = content.indexOf('>', lt + 2)
        i = closeGt === -1 ? len : closeGt + 1
      }
      continue
    }
    TAG_NAME_STICKY.lastIndex = lt + 1
    const nameMatch = TAG_NAME_STICKY.exec(content)
    if (!nameMatch) {
      if (foreignRawBuffers.length > 0) {
        foreignRawBuffers[foreignRawBuffers.length - 1].chunks.push('<')
      }
      i = lt + 1
      continue
    }
    const tag = nameMatch[1].toLowerCase()
    const attrs = new Map<string, string>()
    const parsedStart = scanHtmlTagAttributes(content, lt + 1 + nameMatch[1].length, attrs)
    let pos = parsedStart.nextPos
    const selfClosing = parsedStart.selfClosing
    if (inForeignContent() && (HTML_FOREIGN_BREAKOUT_TAGS.has(tag) || (tag === 'font' && (attrs.has('color') || attrs.has('face') || attrs.has('size'))))) {
      popForeignToIntegrationPoint()
    }
    const topBefore = foreignStack.length > 0 ? foreignStack[foreignStack.length - 1] : null
    const inMathTextIntegration = Boolean(topBefore?.mathTextIntegration && (tag === 'mglyph' || tag === 'malignmark'))
    const currentlyForeign = inForeignContent() || inMathTextIntegration
    const isForeignSelfClosing = selfClosing && currentlyForeign
    // WHATWG §13.2.6.4.7：HTML 模式下 <svg/> 與 <math/> 亦會確認自閉合旗標並立刻彈出，不可推入 foreignStack。
    if (!selfClosing && (tag === 'svg' || tag === 'math')) {
      foreignStack.push({ tag, ns: tag, htmlIntegration: false, mathTextIntegration: false, special: false })
    } else if (currentlyForeign && !isForeignSelfClosing) {
      const topNs = foreignStack[foreignStack.length - 1].ns as 'svg' | 'math'
      const isSvgIntegration = topNs === 'svg' && (tag === 'foreignobject' || tag === 'desc' || tag === 'title')
      const isMathHtmlIntegration =
        topNs === 'math' &&
        tag === 'annotation-xml' &&
        /^(?:text\/html|application\/xhtml\+xml)$/i.test(attrs.get('encoding') ?? '')
      const isMathText = topNs === 'math' && MATH_TEXT_INTEGRATION_TAGS.has(tag)
      if (isSvgIntegration || isMathHtmlIntegration) {
        foreignStack.push({ tag, ns: topNs, htmlIntegration: true, mathTextIntegration: false, special: true })
      } else if (isMathText) {
        foreignStack.push({ tag, ns: 'math', htmlIntegration: false, mathTextIntegration: true, special: true })
      } else {
        foreignStack.push({ tag, ns: topNs, htmlIntegration: false, mathTextIntegration: false, special: false })
      }
    } else if (!currentlyForeign && foreignStack.length > 0 && !isRawTextTag(tag) && !HTML_VOID_TAGS.has(tag)) {
      // Integration point 內開啟的 HTML 元素也須入棧，確保後續 </foreignObject> 或 <mglyph> 依 HTML5 scope 規則留在 HTML 模式。
      foreignStack.push({
        tag,
        ns: 'html',
        htmlIntegration: false,
        mathTextIntegration: false,
        special: HTML_SPECIAL_TAGS.has(tag),
      })
    }
    let body: string | undefined
    // <script> 只要未在 foreign content 中自閉合即需讀取內文；HTML 模式 <script> 須依 WHATWG §13.2.5.17-30 完整追蹤 dash 與 double-escaped 狀態。
    if (!currentlyForeign && tag === 'script') {
      type ScriptScanState =
        | 'data'
        | 'escaped'
        | 'escaped-dash'
        | 'escaped-dash-dash'
        | 'double-escaped'
        | 'double-escaped-dash'
        | 'double-escaped-dash-dash'
      let scriptState: ScriptScanState = 'data'
      let p = pos
      const matchesScriptTag = (start: number): boolean =>
        content.slice(start, start + 6).toLowerCase() === 'script' &&
        start + 6 < len &&
        /[\t\n\f\r />]/.test(content[start + 6])
      while (p < len) {
        const ch = content[p]
        if (scriptState === 'data') {
          if (content.startsWith('<!--', p)) {
            scriptState = 'escaped-dash-dash'
            p += 4
            continue
          }
          if (ch === '<' && content[p + 1] === '/' && matchesScriptTag(p + 2)) {
            body = content.slice(pos, p)
            pos = scanHtmlTagAttributes(content, p + 8, null).nextPos
            break
          }
          p++
          continue
        }
        if (scriptState === 'escaped' || scriptState === 'escaped-dash' || scriptState === 'escaped-dash-dash') {
          if (ch === '-') {
            scriptState = scriptState === 'escaped' ? 'escaped-dash' : 'escaped-dash-dash'
            p++
            continue
          }
          if (ch === '>' && scriptState === 'escaped-dash-dash') {
            scriptState = 'data'
            p++
            continue
          }
          if (ch === '<') {
            if (content[p + 1] === '/' && matchesScriptTag(p + 2)) {
              body = content.slice(pos, p)
              pos = scanHtmlTagAttributes(content, p + 8, null).nextPos
              break
            }
            if (matchesScriptTag(p + 1)) {
              scriptState = 'double-escaped'
              p += 7
              continue
            }
          }
          scriptState = 'escaped'
          p++
          continue
        }
        if (ch === '-') {
          scriptState = scriptState === 'double-escaped' ? 'double-escaped-dash' : 'double-escaped-dash-dash'
          p++
          continue
        }
        if (ch === '>' && scriptState === 'double-escaped-dash-dash') {
          scriptState = 'data'
          p++
          continue
        }
        if (ch === '<' && content[p + 1] === '/' && matchesScriptTag(p + 2)) {
          scriptState = 'escaped'
          p += 8
          continue
        }
        scriptState = 'double-escaped'
        p++
      }
      if (body === undefined) {
        body = content.slice(pos)
        pos = len
      }
    } else if (!currentlyForeign && isRawTextTag(tag)) {
      const rest = content.slice(pos)
      const closePattern = new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])`, 'i')
      const closeMatch = closePattern.exec(rest)
      if (closeMatch) {
        body = rest.slice(0, closeMatch.index)
        pos = scanHtmlTagAttributes(content, pos + closeMatch.index + 2 + tag.length, null).nextPos
      } else {
        body = rest
        pos = len
      }
    }
    const tagEntry: ScannedHtmlTag = { tag, attrs, body, foreign: currentlyForeign }
    if (currentlyForeign && (tag === 'style' || tag === 'script') && !isForeignSelfClosing) {
      // foreign <style>/<script> 留駐外來 Data state，隨主迴圈逐段累積正文（略過 HTML 註解、保留 CDATA 與屬性內結束標籤），直到對應結束標籤出棧。
      foreignRawBuffers.push({
        stackDepth: foreignStack.length - 1,
        tagEntry,
        chunks: [],
      })
    }
    tags.push(tagEntry)
    i = pos
  }
  foreignStack.length = 0
  flushForeignRawBuffers()
  return tags
}

function scanHtmlTagsForAudit(content: string): ScannedHtmlTag[] {
  // `<noscript>` 在停用腳本時為一般 HTML 容器、啟用腳本時為 rawtext；雙模式並掃且去重，避免任一模式遭屬性/註解內的 `</noscript>` 截斷繞過。
  const normalTags = scanHtmlTags(content, false)
  if (!/<noscript(?=[\t\n\f\r />])/i.test(content)) return normalTags
  const tagKey = (entry: ScannedHtmlTag): string =>
    // 採 JSON 序列化所有結構欄位，避免屬性值含 NUL 位元組時與其他標籤發生鍵值碰撞而漏掃。
    JSON.stringify([entry.tag, Boolean(entry.foreign), entry.body ?? null, [...entry.attrs.entries()]])
  const seen = new Set(normalTags.map(tagKey))
  for (const entry of scanHtmlTags(content, true)) {
    if (entry.tag === 'noscript') continue
    const key = tagKey(entry)
    if (seen.has(key)) continue
    seen.add(key)
    normalTags.push(entry)
  }
  return normalTags
}

function parseSrcsetUrls(rawSrcset: string): string[] {
  const urls: string[] = []
  let i = 0
  const len = rawSrcset.length
  while (i < len) {
    while (i < len && /[\s,]/.test(rawSrcset[i])) i++
    if (i >= len) break
    const start = i
    while (i < len && !/\s/.test(rawSrcset[i])) i++
    let url = rawSrcset.slice(start, i)
    // 依 HTML srcset 規範，候選 URL 尾端的逗號永遠是候選分隔符，需移除並立即進入下一個候選。
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '')
      if (url) urls.push(url)
      continue
    }
    if (url) urls.push(url)
    let inParens = false
    while (i < len) {
      const ch = rawSrcset[i]
      if (ch === '(') inParens = true
      else if (ch === ')') inParens = false
      else if (ch === ',' && !inParens) {
        i++
        break
      }
      i++
    }
  }
  return urls
}

type HtmlTargetClassification =
  | { kind: 'ignored' }
  | { kind: 'local'; path: string }
  | { kind: 'external'; origin: string | null }

const HTML_URL_ATTRS = ['src', 'href', 'xlink:href', 'poster', 'data', 'action', 'formaction', 'background', 'codebase'] as const
const LOCAL_RESOURCE_TAGS = new Set(['link', 'img', 'iframe', 'source', 'video', 'audio', 'embed', 'object', 'track', 'script'])

function classifyHtmlTarget(file: string, rawTarget: string): HtmlTargetClassification {
  const target = trimControlAndSpace(rawTarget)
  const schemeTarget = target.replace(/[\t\n\r]+/g, '')
  if (!schemeTarget || schemeTarget.startsWith('#') || /^(?:data|blob|mailto|tel|javascript):/i.test(schemeTarget)) {
    return { kind: 'ignored' }
  }
  // 任何網路路徑前綴（//、\\、/\、\/）或非忽略之明確 scheme 都屬外部來源，不可因主機恰為合成基準 local.invalid 而冒充本機檔案。
  if (/^(?:\/\/|\\\\|\/\\|\\\/)/.test(schemeTarget) || /^[a-z][a-z\d+.-]*:/i.test(schemeTarget)) {
    try {
      const resolved = new URL(schemeTarget, 'https://local.invalid/')
      const origin = resolved.origin === 'null' || resolved.origin === 'https://local.invalid' ? null : resolved.origin
      return { kind: 'external', origin }
    } catch {
      return { kind: 'external', origin: null }
    }
  }
  try {
    // 先依 HTML 文件位置正規化 URL 再判斷 origin，避免前置空白或相對寫法繞過外部來源檢查。
    const resolved = new URL(target, `https://local.invalid/${file}`)
    if (resolved.origin !== 'https://local.invalid') {
      return { kind: 'external', origin: resolved.origin === 'null' ? null : resolved.origin }
    }
    const pathname = resolved.pathname.replace(/^\/+/, '')
    return { kind: 'local', path: pathname || 'index.html' }
  } catch {
    return { kind: 'ignored' }
  }
}

function readCssQuotedString(css: string, openIdx: number): { rawInner: string; nextIndex: number } {
  const quote = css[openIdx]
  let i = openIdx + 1
  const len = css.length
  while (i < len) {
    const ch = css[i]
    if (ch === '\\') {
      // 保留反斜線跳脫（含 \r\n 行續接），避免 \" 或 \' 提前結束引號造成後續樣式失步。
      if (css[i + 1] === '\r' && css[i + 2] === '\n') i += 3
      else i += Math.min(2, len - i)
      continue
    }
    // 依 CSS Syntax Level 3 §4.3.4，未跳脫的 LF/CR/FF 會立即結束字串為 <bad-string-token>，防止未閉合引號吞掉後續規則。
    if (ch === '\n' || ch === '\r' || ch === '\f') {
      return { rawInner: css.slice(openIdx + 1, i), nextIndex: i }
    }
    if (ch === quote) {
      return { rawInner: css.slice(openIdx + 1, i), nextIndex: i + 1 }
    }
    i++
  }
  return { rawInner: css.slice(openIdx + 1), nextIndex: len }
}

function tokenizeRawCss(rawCss: string): {
  decodedCode: string
  quotedStrings: string[]
  urlTargets: string[]
} {
  const codeParts: string[] = []
  const quotedStrings: string[] = []
  const urlTargets: string[] = []
  let identBuffer = ''
  let i = 0
  const len = rawCss.length

  const skipWsAndComments = (pos: number): number => {
    while (pos < len) {
      if (/\s/.test(rawCss[pos])) {
        pos++
        continue
      }
      if (rawCss[pos] === '/' && rawCss[pos + 1] === '*') {
        const end = rawCss.indexOf('*/', pos + 2)
        pos = end === -1 ? len : end + 2
        continue
      }
      break
    }
    return pos
  }

  // 先在原始 CSS 階段完成註解剝離、引號字串與 url() 切分，再各自解碼跳脫字元，防止 \22/* 偽造註解邊界。
  while (i < len) {
    const ch = rawCss[i]
    if (ch === '/' && rawCss[i + 1] === '*') {
      const end = rawCss.indexOf('*/', i + 2)
      codeParts.push(' ')
      identBuffer = ''
      i = end === -1 ? len : end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const { rawInner, nextIndex } = readCssQuotedString(rawCss, i)
      const decoded = decodeCssEscapes(rawInner)
      quotedStrings.push(decoded)
      codeParts.push(' ', rawInner, ' ')
      identBuffer = ''
      i = nextIndex
      continue
    }
    if (ch === '(' && /(?:^|[^a-z0-9_-])url$/i.test(decodeCssEscapes(identBuffer))) {
      codeParts.push('(')
      identBuffer = ''
      let pos = skipWsAndComments(i + 1)
      if (pos < len && (rawCss[pos] === '"' || rawCss[pos] === "'")) {
        const { rawInner, nextIndex } = readCssQuotedString(rawCss, pos)
        const decoded = decodeCssEscapes(rawInner)
        urlTargets.push(rawInner, decoded)
        quotedStrings.push(decoded)
        codeParts.push(' ', rawInner, ' ')
        pos = skipWsAndComments(nextIndex)
        if (pos < len && rawCss[pos] === ')') pos++
        i = pos
        continue
      }
      // 未加引號的 url(...) 依 CSS Syntax Level 3 會在未跳脫 `)` 或 EOF（含 </style> 與 style="" 結尾）關閉。
      const rawStart = pos
      while (pos < len) {
        if (rawCss[pos] === '\\') {
          if (rawCss[pos + 1] === '\r' && rawCss[pos + 2] === '\n') pos += 3
          else pos += Math.min(2, len - pos)
          continue
        }
        if (rawCss[pos] === ')') break
        pos++
      }
      const rawInner = rawCss.slice(rawStart, pos)
      const decoded = decodeCssEscapes(rawInner)
      urlTargets.push(rawInner, decoded)
      codeParts.push(' ', rawInner, ' ')
      i = pos < len && rawCss[pos] === ')' ? pos + 1 : pos
      continue
    }
    codeParts.push(ch)
    if (/[;:{},()[\]]/.test(ch)) identBuffer = ''
    else identBuffer += ch
    i++
  }

  return { decodedCode: decodeCssEscapes(codeParts.join('')), quotedStrings, urlTargets }
}

function isExternalCssLiteral(file: string, value: string): boolean {
  const normalized = trimControlAndSpace(value).replace(/[\t\n\r]+/g, '')
  if (!normalized) return false
  if (/^(?:\/\/|\\\\|\/\\|\\\/)/.test(normalized) || /^(?:https?|wss?|ftp):/i.test(normalized)) {
    return classifyHtmlTarget(file, value).kind === 'external'
  }
  return false
}

function auditCssExternalReferences(file: string, rawCss: string, errors: string[]): void {
  const { decodedCode, quotedStrings, urlTargets } = tokenizeRawCss(rawCss)
  for (const url of [...extractHttpUrls(decodedCode), ...extractHttpUrls(decodedCode.replace(/[\t\n\r]+/g, '')), ...extractProtocolRelativeUrls(decodedCode)]) {
    errors.push(`${file}: 包含未核准外部網址：${url}`)
  }
  for (const str of quotedStrings) {
    if (isExternalCssLiteral(file, str)) {
      errors.push(`${file}: 包含未核准外部網址（樣式資源）：${str}`)
    }
  }
  for (const target of urlTargets) {
    if (classifyHtmlTarget(file, target).kind === 'external') {
      errors.push(`${file}: 包含未核准外部網址（樣式資源）：${target}`)
    }
  }
}

function auditHtmlContent(
  file: string,
  content: string,
  connectSrc: string[],
  knownFiles: Set<string> | undefined,
  depth: number,
  errors: string[],
  warnings: string[],
): void {
  for (const { tag, attrs, body } of scanHtmlTagsForAudit(content)) {
    if (tag === 'meta' && attrs.get('http-equiv')?.trim().toLowerCase() === 'refresh') {
      errors.push(`${file}: 不可包含 meta refresh 轉址`)
    }
    // CSP 禁止 inline script；建置前先靜態攔截，避免推上預覽才在瀏覽器靜默失效。
    if (tag === 'script' && body && body.trim().length > 0) {
      errors.push(`${file}: 包含內嵌 script 程式碼，將被 CSP 阻擋`)
    }
    if (tag === 'style' && body) {
      auditCssExternalReferences(file, body, errors)
    }
    const entries: Array<{ attr: string; target: string }> = []
    for (const attr of HTML_URL_ATTRS) {
      const value = attrs.get(attr)
      if (value) entries.push({ attr, target: value })
    }
    for (const attr of ['srcset', 'imagesrcset'] as const) {
      const value = attrs.get(attr)
      if (value) {
        for (const urlPart of parseSrcsetUrls(value)) entries.push({ attr, target: urlPart })
      }
    }
    const ping = attrs.get('ping')
    if (ping) {
      for (const urlPart of ping.trim().split(/\s+/).filter(Boolean)) entries.push({ attr: 'ping', target: urlPart })
    }
    for (const { attr, target } of entries) {
      const normalizedSchemeTarget = trimControlAndSpace(target).replace(/[\t\n\r]+/g, '')
      if (
        ((tag === 'script' && (attr === 'src' || attr === 'href' || attr === 'xlink:href')) ||
          (tag === 'iframe' && attr === 'src') ||
          (tag === 'embed' && attr === 'src') ||
          (tag === 'object' && attr === 'data') ||
          (tag === 'link' &&
            attr === 'href' &&
            (/\b(?:stylesheet|modulepreload)\b/i.test(attrs.get('rel') ?? '') ||
              (/\bpreload\b/i.test(attrs.get('rel') ?? '') &&
                /^(?:style|script|worker|sharedworker|serviceworker|audioworklet|paintworklet|xslt)$/i.test(attrs.get('as')?.trim() ?? ''))))) &&
        /^(?:data|blob|javascript):/i.test(normalizedSchemeTarget)
      ) {
        errors.push(
          tag === 'script'
            ? `${file}: 禁止載入外部或內嵌協定 script：${target}`
            : `${file}: <${tag}> 不可使用非本機資源協定：${target}`,
        )
        continue
      }
      const classified = classifyHtmlTarget(file, target)
      if (tag === 'a' && attr === 'href') {
        if (classified.kind === 'external') {
          if (!classified.origin || !ALLOWED_USER_LINK_ORIGINS.some(allowed => allowed === classified.origin)) {
            errors.push(`${file}: <a> 包含未核准外部連結：${target}`)
          }
        }
        continue
      }
      if (classified.kind === 'external') {
        errors.push(
          tag === 'script'
            ? `${file}: 禁止載入外部 script：${target}`
            : `${file}: <${tag}> 不可自動載入外部資源：${target}`,
        )
      } else if (
        classified.kind === 'local' &&
        knownFiles &&
        LOCAL_RESOURCE_TAGS.has(tag) &&
        !knownFiles.has(classified.path)
      ) {
        errors.push(
          tag === 'script' && attr === 'src'
            ? `${file}: 找不到本機 script 目標：${target}`
            : `${file}: 找不到本機資源目標：${target}`,
        )
      }
    }
    const style = attrs.get('style')
    if (style) {
      auditCssExternalReferences(file, style, errors)
    }
    const srcdoc = attrs.get('srcdoc')
    if (srcdoc) {
      if (depth >= 4) errors.push(`${file}: <iframe> srcdoc 巢狀層數超過上限`)
      else auditHtmlContent(file, srcdoc, connectSrc, knownFiles, depth + 1, errors, warnings)
    }
  }
  // 額外掃描整份 HTML 所有 http(s)/ws(s) 與 CSS url(//...)，防堵未加引號屬性、inline style 或 srcset 夾帶外部請求。
  for (const url of extractHttpUrls(content)) {
    const origin = originOf(url)
    if (!origin || !ALLOWED_USER_LINK_ORIGINS.some(allowed => allowed === origin)) {
      errors.push(`${file}: 包含未核准外部網址：${url}`)
    }
  }
  for (const match of content.matchAll(/url\(\s*["']?(\/\/[^"')]+)["']?\s*\)/gi)) {
    errors.push(`${file}: 禁止 protocol-relative 外部引用：${match[1]}`)
  }
}

export function auditExternalUrls(
  file: string,
  content: string,
  connectSrc: string[],
  knownFiles?: Set<string>,
): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  for (const { label, pattern } of TRACKING_PATTERNS) {
    if (pattern.test(content)) errors.push(`${file}: 偵測到疑似外部追蹤／分析特徵（${label}）`)
  }
  if (file.endsWith('.html')) {
    auditHtmlContent(file, content, connectSrc, knownFiles, 0, errors, warnings)
    const hasManifestLink = scanHtmlTags(content, true).some(
      ({ tag, attrs, foreign }) =>
        !foreign &&
        tag === 'link' &&
        Boolean(attrs.get('href')?.trim()) &&
        (attrs.get('rel') ?? '').split(/[\t\n\f\r ]+/).some(t => t.toLowerCase() === 'manifest'),
    )
    if (!hasManifestLink && file === 'index.html') {
      warnings.push('index.html 尚未附 Web App Manifest（<link rel="manifest">），iPhone／Android 加入主畫面模式將缺少獨立圖示與顯示設定')
    }
    return { errors, warnings }
  }
  if (VENDOR_SCRIPT_FILES.has(file)) {
    // 逐筆掃描第三方 vendor bundle 內全部 http(s) 與 protocol-relative URL，防止升級套件時夾帶被 connect-src 放行的端點。
    const urls = extractJsExternalUrls(content)
    if (file === 'vision-bundle.js') {
      let sawDormantLog = false
      for (const url of urls) {
        if (url === MEDIAPIPE_DORMANT_LOG_URL) {
          sawDormantLog = true
        } else {
          errors.push(`${file}: 第三方套件出現未預期的外部網址：${url}`)
        }
      }
      if (sawDormantLog) {
        if (cspAllowsHost(connectSrc, MEDIAPIPE_DORMANT_LOG_ORIGIN)) {
          errors.push(`${file}: CSP connect-src 誤放行 MediaPipe 內建記錄端點 ${MEDIAPIPE_DORMANT_LOG_ORIGIN}`)
        } else {
          warnings.push(`${file}: 含 MediaPipe 內建停用記錄端點字串，已確認遭 CSP connect-src 阻擋`)
        }
      }
    } else {
      const commentOrigins = file === 'mediabunny.js' ? MEDIABUNNY_COMMENT_ORIGINS : EMSCRIPTEN_COMMENT_ORIGINS
      for (const url of urls) {
        const origin = originOf(url)
        if (!origin || !commentOrigins.has(origin) || cspAllowsHost(connectSrc, origin)) {
          errors.push(`${file}: 第三方套件出現未核准或可連線的外部網址：${url}`)
        }
      }
    }
    return { errors, warnings }
  }
  if (file.endsWith('.css')) {
    auditCssExternalReferences(file, content, errors)
    return { errors, warnings }
  }
  if (file.endsWith('.js')) {
    const allowedOrigins = [...ALLOWED_OPT_IN_ORIGINS, ...ALLOWED_USER_LINK_ORIGINS]
    // 僅在詞法確認的 SVG 命名空間語境內將 URL 負載換為安全佔位字串，保留所有引號、註解與換行，避免預先刪除字元導致稽核繞過。
    const neutralizedSvgNs = neutralizeSafeSvgNamespaces(content)
    for (const url of extractJsExternalUrls(neutralizedSvgNs)) {
      const origin = originOf(url)
      if (!origin || !allowedOrigins.some(allowed => allowed === origin)) {
        errors.push(`${file}: 包含未核准外部網址：${url}`)
      }
    }
    // 同步攔截 JS 字面量內的 protocol-relative 引用。
    for (const match of content.matchAll(/\b(?:src|href)\s*=\s*["'](\/\/[^"']+)["']|url\(\s*["']?(\/\/[^"')]+)["']?\s*\)/gi)) {
      errors.push(`${file}: 禁止 protocol-relative 外部引用：${match[1] || match[2]}`)
    }
  }
  return { errors, warnings }
}

export function auditWranglerConfig(root: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const configPath = resolve(root, 'wrangler.jsonc')
  if (!existsSync(configPath)) {
    return { errors: ['缺少 wrangler.jsonc 部署設定檔'], warnings }
  }
  let parsed: unknown
  try {
    parsed = Bun.JSONC.parse(readFileSync(configPath, 'utf8'))
  } catch {
    return { errors: ['wrangler.jsonc 無法解析為合法 JSONC'], warnings }
  }
  if (!isRecord(parsed)) return { errors: ['wrangler.jsonc 頂層必須是物件'], warnings }
  if (typeof parsed.name !== 'string' || !parsed.name.trim()) errors.push('wrangler.jsonc 缺少專案名稱 name')
  if (typeof parsed.compatibility_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.compatibility_date)) {
    errors.push('wrangler.jsonc 缺少合法 compatibility_date')
  }
  const build = isRecord(parsed.build) ? parsed.build : null
  if (build?.command !== 'bun run build') errors.push('wrangler.jsonc build.command 必須明確為 "bun run build"')
  const assets = isRecord(parsed.assets) ? parsed.assets : null
  if (assets?.directory !== './dist/web') errors.push('wrangler.jsonc assets.directory 必須指向 "./dist/web"')
  if (!isRecord(parsed.previews)) errors.push('wrangler.jsonc 缺少 previews 區塊，Cloudflare 分支自動預覽（wrangler preview）會失敗')
  // 純靜態資產才能維持免費不限次數靜態請求；加入 Worker 入口會改變計費與標頭邊界。
  if ('main' in parsed) errors.push('wrangler.jsonc 出現 main Worker 入口，已超出純免費靜態預覽設定；須重新評估計費與標頭')
  if (assets && 'run_worker_first' in assets) errors.push('wrangler.jsonc 設定了 assets.run_worker_first，靜態請求將轉計 Worker 次數')
  if (assets && !('html_handling' in assets)) {
    warnings.push('wrangler.jsonc 未明設 assets.html_handling（預設 auto-trailing-slash 會將 /metronome.html 307 轉址至 /metronome，目前由 web/sw.js 緩和）')
  }
  if (!('pages_build_output_dir' in parsed)) {
    warnings.push('wrangler.jsonc 為 Workers Static Assets 模式（非 Pages 設定）；若改用 Cloudflare Pages 請明確指定 dist/web 輸出目錄')
  }
  return { errors, warnings }
}

function expectedBuildVersion(fileBytes: Map<string, Uint8Array>, headersText: string): string {
  const digest = createHash('sha256')
  // 必須完全沿用 scripts/build-web.ts 的順序：webFiles、notices，最後接上 _headers。
  // dist/web/sw.js 已填入 version 與 manifest，須還原兩個佔位字串才會對齊 build-web.ts 雜湊的原始 bytes。
  for (const file of [...webFiles, ...notices]) {
    if (file === 'sw.js') {
      const normalizedSw = new TextDecoder('utf-8', { fatal: true })
        .decode(fileBytes.get(file)!)
        .replace(/const version = '[a-f0-9]{16}';/, "const version = '__BUILD__';")
        .replace(/const manifest = \{[^\n]+\};/, 'const manifest = /* __MANIFEST__ */ {};')
      digest.update(normalizedSw)
      continue
    }
    digest.update(fileBytes.get(file)!)
  }
  digest.update(headersText)
  return digest.digest('hex').slice(0, 16)
}

export function auditPreviewDist(distDir: string, options: AuditOptions = {}): PreviewReport {
  const errors: string[] = []
  const warnings: string[] = []
  const maxFileBytes = options.maxFileBytes ?? PREVIEW_LIMITS.maxFileBytes
  const maxFileCount = options.maxFileCount ?? PREVIEW_LIMITS.maxFileCount
  const pagesDirectUploadMaxFiles = options.pagesDirectUploadMaxFiles ?? PREVIEW_LIMITS.pagesDirectUploadMaxFiles
  const expectedHeaders = options.expectedHeaders ?? pagesHeaders
  const allowed = [...webFiles, ...notices, '_headers']

  let fileBytes: Map<string, Uint8Array>
  try {
    fileBytes = readAllowed(distDir, allowed, true)
  } catch (error) {
    return {
      ok: false,
      version: null,
      fileCount: 0,
      totalBytes: 0,
      largestFile: null,
      manifestCount: 0,
      errors: [error instanceof Error ? error.message : 'dist/web 白名單檢查失敗'],
      warnings,
    }
  }

  const fileCount = fileBytes.size
  let totalBytes = 0
  let largestFile: { name: string; bytes: number } | null = null
  if (fileCount > maxFileCount) errors.push(`檔案總數 ${fileCount} 超過 Cloudflare Free 上限 ${maxFileCount}`)
  if (fileCount > pagesDirectUploadMaxFiles) warnings.push(`檔案總數 ${fileCount} 超過 Pages 控制台拖放上限 ${pagesDirectUploadMaxFiles}（CLI / Git 不受此限）`)

  for (const [file, bytes] of fileBytes) {
    totalBytes += bytes.length
    if (!largestFile || bytes.length > largestFile.bytes) largestFile = { name: file, bytes: bytes.length }
    if (bytes.length > maxFileBytes) errors.push(`檔案 ${file}（${bytes.length} bytes）超過單檔上限 ${maxFileBytes} bytes`)
    const expectedAssetHash = binaryAssetHashes[file] ?? mediabunnyAssetHashes[file]
    if (expectedAssetHash && sha256Hex(bytes) !== expectedAssetHash) {
      errors.push(`固定資產指紋不符：${file}`)
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: true })
  let headersText = ''
  try {
    headersText = decoder.decode(fileBytes.get('_headers')!)
  } catch {
    errors.push('_headers 無法以 UTF-8 解碼')
    return { ok: false, version: null, fileCount, totalBytes, largestFile, manifestCount: 0, errors, warnings }
  }
  const headerAudit = auditCspAndHeaders(headersText, expectedHeaders)
  errors.push(...headerAudit.errors)
  warnings.push(...headerAudit.warnings)

  let swText = ''
  try {
    swText = decoder.decode(fileBytes.get('sw.js')!)
  } catch {
    errors.push('sw.js 無法以 UTF-8 解碼')
    return { ok: false, version: null, fileCount, totalBytes, largestFile, manifestCount: 0, errors, warnings }
  }
  const version = swText.match(/const version = '([a-f0-9]{16})';/)?.[1] ?? null
  let manifestCount = 0
  if (!version) {
    errors.push('sw.js 缺少合法 16 碼建置版本指紋')
  } else {
    const computedVersion = expectedBuildVersion(fileBytes, headersText)
    if (version !== computedVersion) errors.push(`sw.js 版本指紋漂移：預期 ${computedVersion}，實際 ${version}`)
  }

  const manifestMatch = swText.match(/const manifest = (\{[^\n]+\});/)
  if (!manifestMatch) {
    errors.push('sw.js 缺少內嵌離線 manifest')
  } else {
    let manifest: Record<string, string> | null = null
    try {
      manifest = toStringRecord(JSON.parse(manifestMatch[1]))
    } catch {
      manifest = null
    }
    if (!manifest) {
      errors.push('sw.js 離線 manifest 格式不合法')
    } else {
      const resources = [...webFiles.filter(f => f !== 'sw.js'), ...notices]
      const expectedKeys = resources.map(file => (file === 'index.html' ? '/' : `/${file}`)).sort()
      const actualKeys = Object.keys(manifest).sort()
      manifestCount = actualKeys.length
      if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
        errors.push(`sw.js manifest 清單鍵值與白名單不符（預期 ${expectedKeys.length}，實際 ${actualKeys.length}）`)
      }
      for (const file of resources) {
        const key = file === 'index.html' ? '/' : `/${file}`
        const actualHash = sha256Hex(fileBytes.get(file)!)
        if (manifest[key] !== actualHash) errors.push(`sw.js manifest 雜湊不符：${key}`)
      }
    }
  }

  const knownFiles = new Set(fileBytes.keys())
  for (const [file, bytes] of fileBytes) {
    if (binaryAssetHashes[file] || file === '_headers') continue
    let text: string
    try {
      text = decoder.decode(bytes)
    } catch {
      errors.push(`文字資產無法以 UTF-8 解碼：${file}`)
      continue
    }
    for (const problem of publicProblems(`dist/web/${file}`, text)) {
      errors.push(`${file}: 未通過公開內容檢查（${problem}）`)
    }
    if (file.endsWith('.md') || file === 'LICENSE') continue
    const urlAudit = auditExternalUrls(file, text, headerAudit.connectSrc, knownFiles)
    errors.push(...urlAudit.errors)
    warnings.push(...urlAudit.warnings)
  }

  if (options.root) {
    const wranglerAudit = auditWranglerConfig(options.root)
    errors.push(...wranglerAudit.errors)
    warnings.push(...wranglerAudit.warnings)
  }

  return {
    ok: errors.length === 0,
    version,
    fileCount,
    totalBytes,
    largestFile,
    manifestCount,
    errors,
    warnings,
  }
}

export function formatPreviewReport(report: PreviewReport): string {
  const mib = (bytes: number) => `${(bytes / 1048576).toFixed(2)} MiB`
  const lines = [
    report.ok ? `預覽部署前檢核通過（版本 ${report.version ?? '未知'}）` : '預覽部署前檢核失敗',
    `- 檔案數：${report.fileCount} / ${PREVIEW_LIMITS.maxFileCount}（SW manifest ${report.manifestCount} 項）`,
    `- 總大小：${report.totalBytes.toLocaleString('en-US')} bytes（${mib(report.totalBytes)}）`,
    report.largestFile
      ? `- 最大單檔：${report.largestFile.name}（${report.largestFile.bytes.toLocaleString('en-US')} bytes / ${mib(report.largestFile.bytes)}，上限 25 MiB）`
      : '- 最大單檔：無',
  ]
  if (report.errors.length) {
    lines.push('', '阻擋項目：')
    for (const error of report.errors) lines.push(`  [FAIL] ${error}`)
  }
  if (report.warnings.length) {
    lines.push('', '設定缺口／提醒（非阻擋）：')
    for (const warning of report.warnings) lines.push(`  [WARN] ${warning}`)
  }
  return lines.join('\n')
}
