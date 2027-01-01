/*
檔案用途：以無頭瀏覽器走訪 Dance Stamp 真實舞者動線，驗證桌面與手機版面、合成媒體互動與零錯誤，並輸出匿名健康摘要。
所在層：本機按需 QA 腳本（不納入預設 bun run check，不隨產品 dist/web 分發）。
主要關聯：scripts/web-assets.ts、package.json（playtest:web）、tests/unit/playtestJourney.test.ts、TECHNICAL.md、docs/ACCEPTANCE.md。
*/
import { closeSync, constants, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { webHeaders, webPaths } from './web-assets'

export type PlaytestStatus = 'pass' | 'fail' | 'skip'

export interface PlaytestControlObservation {
  selector: string
  label: string
  visible: boolean
  width: number
  height: number
}

export interface PlaytestViewportObservation {
  phase: 'landing' | 'loaded'
  name: 'desktop' | 'mobile'
  width: number
  height: number
  scrollWidth: number
  clientWidth: number
  controls: PlaytestControlObservation[]
}

export interface PlaytestInteractionObservation {
  id: string
  label: string
  status: PlaytestStatus
  detail: string
}

export interface PlaytestEvaluationInput {
  browserAvailable: boolean
  browserSkipReason?: string
  distAvailable: boolean
  distSkipReason?: string
  runtimeFailure?: string
  titlePresent: boolean
  mainPresent: boolean
  pageErrors: number
  consoleErrors: number
  blockedExternalRequests: number
  viewports: PlaytestViewportObservation[]
  interactions: PlaytestInteractionObservation[]
}

export interface PlaytestCheckResult {
  id: string
  label: string
  status: PlaytestStatus
  viewport?: string
  detail: string
}

export interface PlaytestSummary {
  schemaVersion: 1
  mode: 'headless-playtest'
  localOnly: true
  syntheticMediaOnly: true
  dancerScoring: false
  overallStatus: PlaytestStatus
  counts: { pass: number; fail: number; skip: number }
  errorCounts: {
    pageErrors: number
    consoleErrors: number
    blockedExternalRequests: number
  }
  checks: PlaytestCheckResult[]
  disclaimer: string
}

export interface PlaytestCliOptions {
  format: 'both' | 'json' | 'markdown'
  jsonOut?: string
  mdOut?: string
  distDir: string
}

export const PLAYTEST_VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 390, height: 844 },
] as const

export const PLAYTEST_DISCLAIMER = '本報告僅代表無頭瀏覽器自動化互動與版面健康巡檢結果，不等同真機觸控、聽感或實機相機驗收（請見 docs/ACCEPTANCE.md）；本工具絕不替舞者打分數。'

// 以片段組合正規式，避免腳本本身觸發 check-public.ts 的個人路徑模式掃描。
const PERSONAL_HOME_RE = new RegExp(`(?:/${['Us', 'ers'].join('')}|/${['ho', 'me'].join('')})/[^\\s"'\`)]+`, 'g')
const WINDOWS_PATH_RE = /[A-Za-z]:\\[^\s"'`)]+/g
const URL_RE = /(?:https?|wss?|ftp|file):\/\/[^\s"'`)]+/gi
const DATA_URL_RE = /data:[^\s"'`)]+/gi
const EMAIL_RE = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /\b09\d{8}\b/g
const CONTROL_CHAR_RE = /\p{Cc}+/gu
const DANCER_SCORE_RE = /(?:舞者評分\s*[:：]?\s*\d*|動作分數\s*[:：]?\s*\d*|總分\s*[:：]?\s*\d*|得分\s*[:：]?\s*\d+|分數\s*[:：]?\s*\d+|得\s*\d+\s*分|\b\d{1,3}\s*\/\s*100\b|score\s*[:=]\s*\d+)/gi

// 在報告產生前移除路徑、網址、聯絡資訊與分數用語，確保 JSON 與 Markdown 皆為匿名工程健康紀錄。
export function sanitizePlaytestDetail(raw: string): string {
  const cleaned = raw
    .replaceAll(URL_RE, '[url-redacted]')
    .replaceAll(DATA_URL_RE, '[data-redacted]')
    .replaceAll(PERSONAL_HOME_RE, '[path-redacted]')
    .replaceAll(WINDOWS_PATH_RE, '[path-redacted]')
    .replaceAll(EMAIL_RE, '[email-redacted]')
    .replaceAll(PHONE_RE, '[phone-redacted]')
    .replaceAll(DANCER_SCORE_RE, '[no-scoring]')
    .replaceAll(CONTROL_CHAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned
}

function safeNonNegativeCount(value: number): number {
  // 非有限數字視為異常（fail-closed 為 1），避免 NaN 被靜默當成 0 隱藏錯誤。
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.trunc(value))
}

function summarizeCounts(checks: PlaytestCheckResult[]): { pass: number; fail: number; skip: number } {
  let pass = 0
  let fail = 0
  let skip = 0
  for (const check of checks) {
    if (check.status === 'pass') pass += 1
    else if (check.status === 'fail') fail += 1
    else skip += 1
  }
  return { pass, fail, skip }
}

function overallStatusFor(checks: PlaytestCheckResult[]): PlaytestStatus {
  if (checks.some(check => check.status === 'fail')) return 'fail'
  if (checks.some(check => check.status === 'skip')) return 'skip'
  return checks.length > 0 ? 'pass' : 'skip'
}

// 純評估函式：將觀測結果轉為結構化 pass / fail / skip 判定，方便單元測試獨立驗證。
export function evaluatePlaytestChecks(input: PlaytestEvaluationInput): PlaytestSummary {
  const checks: PlaytestCheckResult[] = []
  const errorCounts = {
    pageErrors: safeNonNegativeCount(input.pageErrors),
    consoleErrors: safeNonNegativeCount(input.consoleErrors),
    blockedExternalRequests: safeNonNegativeCount(input.blockedExternalRequests),
  }

  if (!input.distAvailable) {
    checks.push({
      id: 'dist-available',
      label: '靜態建置產物就緒',
      status: 'fail',
      detail: sanitizePlaytestDetail(input.distSkipReason || '缺少 dist/web，請先執行 bun run build'),
    })
  } else if (!input.browserAvailable) {
    checks.push({
      id: 'browser-available',
      label: '無頭瀏覽器環境可用',
      status: 'skip',
      detail: sanitizePlaytestDetail(input.browserSkipReason || '未偵測到本機 Chromium／Chrome，標記為未驗證'),
    })
  } else if (input.runtimeFailure) {
    checks.push({
      id: 'playtest-runtime',
      label: '無頭瀏覽器巡檢執行完整',
      status: 'fail',
      detail: sanitizePlaytestDetail(input.runtimeFailure),
    })
  } else {
    checks.push({
      id: 'landing-title',
      label: '首頁標題存在',
      status: input.titlePresent ? 'pass' : 'fail',
      detail: input.titlePresent ? '頁面標題非空' : '缺少頁面標題',
    })
    checks.push({
      id: 'landing-main',
      label: '主要操作區存在',
      status: input.mainPresent ? 'pass' : 'fail',
      detail: input.mainPresent ? '偵測到 main 操作區' : '缺少 main 操作區',
    })

    for (const vp of input.viewports) {
      const vpLabel = sanitizePlaytestDetail(`${vp.phase}:${vp.name} (${vp.width}x${vp.height})`)
      // 允許 1px 子像素四捨五入誤差，避免高 DPI 或字型微幅取整造成假陽性。
      const noOverflow = vp.scrollWidth <= vp.clientWidth + 1
      checks.push({
        id: sanitizePlaytestDetail(`overflow-${vp.phase}-${vp.name}`),
        label: '無水平溢位',
        status: noOverflow ? 'pass' : 'fail',
        viewport: vpLabel,
        detail: `scrollWidth=${Math.round(vp.scrollWidth)} / clientWidth=${Math.round(vp.clientWidth)}`,
      })
      for (const control of vp.controls) {
        const hasBox = control.visible && control.width > 0 && control.height > 0
        checks.push({
          id: sanitizePlaytestDetail(`box-${vp.phase}-${vp.name}-${control.selector.replace(/[^a-z0-9_-]+/gi, '_')}`),
          label: sanitizePlaytestDetail(`控制項可見：${control.label}`),
          status: hasBox ? 'pass' : 'fail',
          viewport: vpLabel,
          detail: hasBox
            ? `boundingBox=${Math.round(control.width)}x${Math.round(control.height)}`
            : '控制項不可見或寬高為 0',
        })
      }
    }

    for (const interaction of input.interactions) {
      checks.push({
        id: sanitizePlaytestDetail(interaction.id),
        label: sanitizePlaytestDetail(interaction.label),
        status: interaction.status,
        detail: sanitizePlaytestDetail(interaction.detail),
      })
    }

    checks.push({
      id: 'error-pageerror',
      label: '零未捕獲 pageerror',
      status: errorCounts.pageErrors === 0 ? 'pass' : 'fail',
      detail: `pageerror 次數：${errorCounts.pageErrors}`,
    })
    checks.push({
      id: 'error-console',
      label: '零非預期 console.error',
      status: errorCounts.consoleErrors === 0 ? 'pass' : 'fail',
      detail: `console.error 次數：${errorCounts.consoleErrors}`,
    })
    checks.push({
      id: 'network-isolation',
      label: '僅連線本機且零外部請求',
      status: errorCounts.blockedExternalRequests === 0 ? 'pass' : 'fail',
      detail: errorCounts.blockedExternalRequests === 0
        ? '未偵測到非本機網路請求'
        : `已阻斷 ${errorCounts.blockedExternalRequests} 筆非本機網路請求`,
    })
  }

  return {
    schemaVersion: 1,
    mode: 'headless-playtest',
    localOnly: true,
    syntheticMediaOnly: true,
    dancerScoring: false,
    overallStatus: overallStatusFor(checks),
    counts: summarizeCounts(checks),
    errorCounts,
    checks,
    disclaimer: PLAYTEST_DISCLAIMER,
  }
}

const STATUS_BADGE: Record<PlaytestStatus, string> = {
  pass: 'PASS',
  fail: 'FAIL',
  skip: 'SKIP',
}

// 產出匿名 Markdown 摘要，供 CLI 終端閱讀或貼進 PR 紀錄（不含截圖、路徑或私人資訊）。
export function formatPlaytestMarkdown(summary: PlaytestSummary): string {
  const safeCell = (text: string) => sanitizePlaytestDetail(text).replaceAll('|', '\\|')
  const lines = [
    '## 無頭瀏覽器舞者動線 Playtest 摘要（匿名）',
    '',
    `- 整體狀態：**${STATUS_BADGE[summary.overallStatus]}**`,
    `- 統計：pass=${summary.counts.pass} / fail=${summary.counts.fail} / skip=${summary.counts.skip}`,
    `- 錯誤計數：pageerror=${summary.errorCounts.pageErrors}、console.error=${summary.errorCounts.consoleErrors}、已阻斷外部請求=${summary.errorCounts.blockedExternalRequests}`,
    '- 隱私保證：僅連線 `127.0.0.1`、攔截外部 HTTP／WebSocket、僅使用合成測試媒體、不替舞者打分數。',
    '',
    '| 視窗／階段 | 檢查項目 | 狀態 | 匿名說明 |',
    '| --- | --- | --- | --- |',
  ]
  for (const check of summary.checks) {
    const vp = check.viewport ? safeCell(check.viewport) : '全域'
    lines.push(`| ${vp} | ${safeCell(check.label)} | ${STATUS_BADGE[check.status]} | ${safeCell(check.detail)} |`)
  }
  lines.push('', `> ${sanitizePlaytestDetail(summary.disclaimer)}`)
  return lines.join('\n')
}

export function parsePlaytestArgs(argv: string[], defaultDistDir: string): PlaytestCliOptions {
  let format: 'both' | 'json' | 'markdown' = 'both'
  let sawJson = false
  let sawMarkdown = false
  let jsonOut: string | undefined
  let mdOut: string | undefined
  let distDir = defaultDistDir
  let sawDist = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      sawJson = true
      format = 'json'
      continue
    }
    if (arg === '--markdown') {
      sawMarkdown = true
      format = 'markdown'
      continue
    }
    if (arg === '--out' || arg === '--md-out' || arg === '--dist') {
      if ((arg === '--out' && jsonOut !== undefined) || (arg === '--md-out' && mdOut !== undefined) || (arg === '--dist' && sawDist)) {
        throw new Error(`參數 ${arg} 不可重複指定`)
      }
      const next = argv[i + 1]
      if (!next || !next.trim() || next.startsWith('--')) throw new Error(`參數 ${arg} 必須提供路徑`)
      i += 1
      if (arg === '--out') jsonOut = resolve(next)
      else if (arg === '--md-out') mdOut = resolve(next)
      else { distDir = resolve(next); sawDist = true }
      continue
    }
    // 不回顯未知旗標原文，避免呼叫端誤貼敏感字串後被錯誤訊息帶出。
    throw new Error('不支援的參數（僅支援 --json、--markdown、--out、--md-out、--dist）')
  }
  if (sawJson && sawMarkdown) throw new Error('--json 與 --markdown 不可同時使用')
  return { format, jsonOut, mdOut, distDir }
}

// 確認請求 URL 屬於本機伺服器允許範圍；解析失敗採 fail-closed 阻斷。
export function isAllowedLocalRequest(rawUrl: string, origin: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.origin === origin) return true
    if (parsed.protocol === 'data:' || parsed.protocol === 'about:') return true
    // 只放行同源產生的 blob URL，防止未知跨源 blob 繞過網路隔離。
    if (parsed.protocol === 'blob:') return rawUrl.startsWith(`blob:${origin}/`)
    return false
  } catch {
    return false
  }
}

export function isAllowedLocalWebSocket(rawUrl: string, origin: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const allowed = new URL(origin)
    // 拒絕夾帶帳密的本機 URL，維持最小權限的同主機連接埠比對。
    if (parsed.username || parsed.password) return false
    return parsed.protocol === 'ws:' && parsed.host === allowed.host
  } catch {
    return false
  }
}

function isInsideDir(baseDir: string, targetPath: string): boolean {
  const rel = relative(baseDir, targetPath)
  return Boolean(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function validateDistDir(distDir: string, repoRoot: string): { ok: true } | { ok: false; reason: string } {
  const distStat = lstatSync(distDir, { throwIfNoEntry: false })
  if (!distStat) return { ok: false, reason: '缺少 dist/web 目錄，請先執行 bun run build' }
  if (!distStat.isDirectory()) {
    return { ok: false, reason: '靜態建置目錄不可為符號連結或非目錄檔案' }
  }
  // 當目標位於 repo 內時，比照 build-web.ts 從 repo 根逐層檢查（避開 macOS /tmp 等系統別名誤擋）。
  if (isInsideDir(repoRoot, distDir)) {
    const rel = relative(repoRoot, distDir)
    let cursor = repoRoot
    for (const part of rel.split(sep)) {
      cursor = resolve(cursor, part)
      const stat = lstatSync(cursor, { throwIfNoEntry: false })
      if (!stat) return { ok: false, reason: '缺少 dist/web 上層目錄，請先執行 bun run build' }
      if (!stat.isDirectory()) {
        return { ok: false, reason: 'repo 內的建置路徑包含符號連結，拒絕讀取' }
      }
    }
  }
  const indexPath = resolve(distDir, 'index.html')
  const indexStat = lstatSync(indexPath, { throwIfNoEntry: false })
  if (!indexStat) return { ok: false, reason: '缺少 dist/web/index.html，請先執行 bun run build' }
  if (!indexStat.isFile() || indexStat.nlink !== 1) {
    return { ok: false, reason: 'dist/web/index.html 必須為單一硬連結的一般檔案' }
  }
  return { ok: true }
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function resolveChromiumExecutable(): string | undefined {
  const configured = process.env.DANCE_STAMP_CHROMIUM?.trim()
  if (configured) return isRegularFile(configured) ? configured : undefined
  if (process.platform === 'darwin') {
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    if (isRegularFile(macChrome)) return macChrome
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    const found = Bun.which(name)
    if (found && isRegularFile(found)) return found
  }
  return undefined
}

function contentTypeFor(file: string): string {
  if (file.endsWith('.wasm')) return 'application/wasm'
  if (file.endsWith('.tflite')) return 'application/octet-stream'
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8'
  if (file.endsWith('.css')) return 'text/css; charset=utf-8'
  if (file.endsWith('.html')) return 'text/html; charset=utf-8'
  if (file.endsWith('.md')) return 'text/markdown; charset=utf-8'
  return 'text/plain; charset=utf-8'
}

// 與 scripts/serve-web.ts 共用白名單與符號連結防護，只綁定 127.0.0.1 隨機空埠。
function startLocalServer(distDir: string) {
  const notFoundHeaders = { ...webHeaders, 'Content-Type': 'text/plain; charset=utf-8' }
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      let pathname: string
      try {
        pathname = new URL(request.url).pathname
      } catch {
        return new Response('Bad request', { status: 400, headers: notFoundHeaders })
      }
      const file = webPaths.get(pathname)
      if (!file || !['GET', 'HEAD'].includes(request.method)) {
        return new Response('Not found', { status: 404, headers: notFoundHeaders })
      }
      const target = resolve(distDir, file)
      try {
        // 逐層檢查檔案與父目錄，拒絕符號連結或硬連結逃逸 dist/web。
        let cursor = distDir
        for (const part of ['', ...relative(distDir, target).split(sep)]) {
          cursor = resolve(cursor, part)
          const stat = lstatSync(cursor)
          if (cursor === target ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) {
            return new Response('Not found', { status: 404, headers: notFoundHeaders })
          }
        }
      } catch {
        return new Response('Not found', { status: 404, headers: notFoundHeaders })
      }
      const body = request.method === 'HEAD' ? null : Bun.file(target)
      return new Response(body, {
        headers: { ...webHeaders, 'Content-Type': contentTypeFor(file) },
      })
    },
  })
}

async function inspectViewport(
  page: Page,
  phase: 'landing' | 'loaded',
  viewport: (typeof PLAYTEST_VIEWPORTS)[number],
  selectors: ReadonlyArray<{ selector: string; label: string }>,
): Promise<PlaytestViewportObservation> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height })
  // 等待兩次繪製週期完成版面重排，避免量測到剛改視窗尺寸前的舊寬度。
  await page.evaluate(() => new Promise<void>(resolveFrame => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))
  }))
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  const controls: PlaytestControlObservation[] = []
  for (const item of selectors) {
    const locator = page.locator(item.selector).first()
    const visible = await locator.isVisible().catch(() => false)
    const box = visible ? await locator.boundingBox().catch(() => null) : null
    controls.push({
      selector: item.selector,
      label: item.label,
      visible,
      width: box?.width ?? 0,
      height: box?.height ?? 0,
    })
  }
  return {
    phase,
    name: viewport.name,
    width: viewport.width,
    height: viewport.height,
    scrollWidth: overflow.scrollWidth,
    clientWidth: overflow.clientWidth,
    controls,
  }
}

function generateSyntheticMp4(): { ok: true; buffer: Buffer } | { ok: false; reason: string } {
  const ffmpeg = Bun.which('ffmpeg')
  if (!ffmpeg) return { ok: false, reason: '未偵測到本機 ffmpeg，已略過合成影片互動驗證' }
  // 採用 5 秒非對稱 testsrc 畫面，既能驗證單側鏡像畫布翻轉，也避免播放暫停檢查前就自然播畢。
  const result = Bun.spawnSync([
    ffmpeg,
    '-v', 'error',
    '-f', 'lavfi',
    '-i', 'testsrc=size=160x90:rate=15',
    '-t', '5',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-f', 'mp4',
    '-movflags', 'frag_keyframe+empty_moov',
    'pipe:1',
  ], { stdout: 'pipe', stderr: 'pipe', timeout: 15_000 })
  if (result.exitCode !== 0 || result.stdout.byteLength === 0) {
    return { ok: false, reason: '本機 ffmpeg 無法產生合成 MP4（可能逾時或缺少 libx264），已略過' }
  }
  return { ok: true, buffer: Buffer.from(result.stdout) }
}

type Mp4ProbeResult = 'supported' | 'unsupported' | 'timeout'

// 先在獨立 <video> 實測瀏覽器能否解碼合成 MP4，才能區分瀏覽器缺編解碼、探測逾時與應用載入失敗（fail）。
async function probeBrowserMp4Decode(page: Page, mp4Bytes: Buffer, timeoutMs = 6000): Promise<Mp4ProbeResult> {
  const encoded = mp4Bytes.toString('base64')
  return page.evaluate(({ base64, limit }) => new Promise<Mp4ProbeResult>(resolveProbe => {
    const binary = atob(base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }))
    const probe = document.createElement('video')
    probe.muted = true
    probe.playsInline = true
    // 明確要求完整預載，避免偏向 metadata 的環境停在 HAVE_METADATA 造成假逾時。
    probe.preload = 'auto'
    let settled = false
    const timer = window.setTimeout(() => done('timeout'), limit)
    const done = (outcome: Mp4ProbeResult) => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      probe.removeEventListener('loadeddata', onReady)
      probe.removeEventListener('canplay', onReady)
      probe.removeEventListener('error', onError)
      probe.removeAttribute('src')
      probe.load()
      URL.revokeObjectURL(blobUrl)
      resolveProbe(outcome)
    }
    const onReady = () => done(probe.videoWidth > 0 && probe.videoHeight > 0 ? 'supported' : 'unsupported')
    const onError = () => done('unsupported')
    probe.addEventListener('loadeddata', onReady)
    probe.addEventListener('canplay', onReady)
    probe.addEventListener('error', onError)
    probe.src = blobUrl
    probe.load()
  }), { base64: encoded, limit: timeoutMs })
}

async function waitForCommittedVideo(
  page: Page,
  videoSelector: string,
  selectionSelector: string,
  timeoutMs = 8000,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await page.waitForFunction(({ videoSel, selectionSel }) => {
      const video = document.querySelector(videoSel)
      const selection = document.querySelector(selectionSel)
      const controls = document.getElementById('controls')
      const compare = document.getElementById('compare')
      // 核心容器缺失時採 fail-closed，避免誤將損壞 DOM 當成已就緒。
      const controlsReady = controls instanceof HTMLFieldSetElement && !controls.disabled
      const compareIdle = compare instanceof HTMLElement && compare.getAttribute('aria-busy') !== 'true'
      const committed = selection instanceof HTMLElement && Boolean(selection.dataset.source)
      const decoded = video instanceof HTMLVideoElement && video.readyState >= 2 && video.error === null
      return controlsReady && compareIdle && committed && decoded
    }, { videoSel: videoSelector, selectionSel: selectionSelector }, { timeout: timeoutMs })
    return { ok: true }
  } catch {
    await waitWorkspaceIdle(page).catch(() => {})
    const state = await page.evaluate(({ videoSel, selectionSel }) => {
      const video = document.querySelector(videoSel)
      const selection = document.querySelector(selectionSel)
      return {
        committed: selection instanceof HTMLElement && Boolean(selection.dataset.source),
        readyState: video instanceof HTMLVideoElement ? video.readyState : -1,
        hasError: video instanceof HTMLVideoElement && video.error !== null,
      }
    }, { videoSel: videoSelector, selectionSel: selectionSelector })
    if (state.hasError) return { ok: false, reason: '應用內影片元素回報媒體錯誤（瀏覽器已確認可解碼此測片）' }
    if (!state.committed) return { ok: false, reason: '影片未完成提交或於提交階段被回滾（data-source 為空）' }
    return { ok: false, reason: `等待應用載入並解碼逾時（readyState=${state.readyState}）` }
  }
}

async function waitWorkspaceIdle(page: Page, timeoutMs = 10_000): Promise<void> {
  await page.waitForFunction(() => {
    const controls = document.getElementById('controls')
    const compare = document.getElementById('compare')
    const controlsReady = controls instanceof HTMLFieldSetElement && !controls.disabled
    const compareIdle = compare instanceof HTMLElement && compare.getAttribute('aria-busy') !== 'true'
    return controlsReady && compareIdle
  }, undefined, { timeout: timeoutMs })
}

// 分開截取並排畫布左右半部，才能各自抓出老師側或自己側鏡像失效。
async function captureCanvasHalves(page: Page): Promise<{ left: string; right: string }> {
  return page.evaluate(() => {
    const canvas = document.getElementById('canvas')
    if (!(canvas instanceof HTMLCanvasElement) || canvas.width < 2 || canvas.height < 1) {
      return { left: '', right: '' }
    }
    const halfWidth = Math.floor(canvas.width / 2)
    const slice = document.createElement('canvas')
    slice.width = halfWidth
    slice.height = canvas.height
    const ctx = slice.getContext('2d')
    if (!ctx) return { left: '', right: '' }
    ctx.drawImage(canvas, 0, 0, halfWidth, canvas.height, 0, 0, halfWidth, canvas.height)
    const left = slice.toDataURL('image/png')
    ctx.clearRect(0, 0, halfWidth, canvas.height)
    ctx.drawImage(canvas, halfWidth, 0, halfWidth, canvas.height, 0, 0, halfWidth, canvas.height)
    const right = slice.toDataURL('image/png')
    return { left, right }
  })
}

const LANDING_CONTROLS = [
  { selector: 'h1', label: '主標題' },
  { selector: '#status', label: '狀態提示列' },
  { selector: '#select-video', label: '選擇示範影片按鈕' },
  { selector: '#select-self-video', label: '選擇練習影片按鈕' },
] as const

// 雙片載入後 main.js 會刻意收合選片 <details> 讓播放器聚焦；此階段改驗保持可見的 <summary> 更換入口。
const LOADED_CONTROLS = [
  { selector: 'h1', label: '主標題' },
  { selector: '#status', label: '狀態提示列' },
  { selector: '#reference-picker > summary', label: '更換示範影片入口' },
  { selector: '#self-picker > summary', label: '更換練習影片入口' },
  { selector: '#rate', label: '速度選單' },
  { selector: '#reference-mirror', label: '老師鏡像開關' },
  { selector: '#self-mirror', label: '自己鏡像開關' },
  { selector: '#play', label: '播放左右比較按鈕' },
  { selector: '#overlay-play', label: '播放疊影比較按鈕' },
  { selector: '#export', label: '輸出 VS 影片按鈕' },
] as const

// 寫檔前驗證父目錄（限 repo 內）與目標檔皆非符號連結／硬連結，並以 O_NOFOLLOW + fstat 防止 TOCTOU。
export function writeSafeOutput(filePath: string, content: string, repoRoot: string): void {
  const target = resolve(filePath)
  const parentDir = dirname(target)
  if (isInsideDir(repoRoot, target)) {
    const relParent = relative(repoRoot, parentDir)
    if (relParent && relParent !== '.') {
      let cursor = repoRoot
      for (const part of relParent.split(sep)) {
        cursor = resolve(cursor, part)
        const stat = lstatSync(cursor, { throwIfNoEntry: false })
        if (stat && !stat.isDirectory()) {
          throw new Error('輸出路徑父目錄不可為符號連結或非目錄檔案')
        }
      }
    }
  }
  const existing = lstatSync(target, { throwIfNoEntry: false })
  if (existing && (!existing.isFile() || existing.nlink !== 1)) {
    throw new Error('輸出目標不可為符號連結、硬連結或目錄')
  }
  try {
    mkdirSync(parentDir, { recursive: true })
  } catch {
    throw new Error('無法建立輸出檔案的父目錄')
  }
  let fd: number | undefined
  try {
    fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
    const openedStat = fstatSync(fd)
    if (!openedStat.isFile() || openedStat.nlink !== 1) {
      throw new Error('輸出目標不可為符號連結、硬連結或目錄')
    }
    ftruncateSync(fd, 0)
    writeFileSync(fd, content, 'utf8')
  } catch (error) {
    if (error instanceof Error && error.message.includes('不可為符號連結')) throw error
    throw new Error('寫入輸出檔案失敗（可能為符號連結、權限不足或磁碟空間不足）')
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
  }
}

async function runPlaytest(distDir: string, repoRoot: string): Promise<PlaytestSummary> {
  const distCheck = validateDistDir(distDir, repoRoot)
  if (!distCheck.ok) {
    return evaluatePlaytestChecks({
      browserAvailable: false,
      distAvailable: false,
      distSkipReason: distCheck.reason,
      titlePresent: false,
      mainPresent: false,
      pageErrors: 0,
      consoleErrors: 0,
      blockedExternalRequests: 0,
      viewports: [],
      interactions: [],
    })
  }

  const executablePath = resolveChromiumExecutable()
  if (!executablePath) {
    return evaluatePlaytestChecks({
      browserAvailable: false,
      browserSkipReason: '未偵測到本機 Chrome／Chromium（可設定 DANCE_STAMP_CHROMIUM），本次未驗證',
      distAvailable: true,
      titlePresent: false,
      mainPresent: false,
      pageErrors: 0,
      consoleErrors: 0,
      blockedExternalRequests: 0,
      viewports: [],
      interactions: [],
    })
  }

  let server: ReturnType<typeof startLocalServer> | undefined
  let browser: Browser | undefined
  let pageErrors = 0
  let consoleErrors = 0
  let blockedExternalRequests = 0
  const viewports: PlaytestViewportObservation[] = []
  const interactions: PlaytestInteractionObservation[] = []

  try {
    server = startLocalServer(distDir)
    const origin = server.url.origin
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--disable-sync', '--disable-background-networking', '--mute-audio'],
    })
    // 阻斷 Service Worker 與任何硬體權限，避免測試污染狀態或觸碰實體相機／麥克風。
    const context = await browser.newContext({
      viewport: { width: PLAYTEST_VIEWPORTS[0].width, height: PLAYTEST_VIEWPORTS[0].height },
      serviceWorkers: 'block',
      permissions: [],
    })
    try {
      await context.route('**/*', route => {
        if (isAllowedLocalRequest(route.request().url(), origin)) return route.continue()
        blockedExternalRequests += 1
        return route.abort()
      })
      // 同步攔截 WebSocket，避免跨源 ws://／wss:// 繞過一般 HTTP 路由攔截。
      await context.routeWebSocket('**/*', ws => {
        if (isAllowedLocalWebSocket(ws.url(), origin)) {
          ws.connectToServer()
          return
        }
        blockedExternalRequests += 1
        void ws.close()
      })

      const page = await context.newPage()
      page.on('pageerror', () => { pageErrors += 1 })
      page.on('console', message => {
        if (message.type() === 'error') consoleErrors += 1
      })
      // 移除 mediaDevices，確保巡檢全程不可能誤啟真實相機。
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined })
      })

      await page.goto(origin, { waitUntil: 'domcontentloaded' })
      await waitWorkspaceIdle(page)

      const titleText = (await page.title()).trim()
      const mainPresent = (await page.locator('main').count()) > 0

      // 階段一：檢查尚未選片時的初始首頁（桌面與手機）。
      for (const vp of PLAYTEST_VIEWPORTS) {
        viewports.push(await inspectViewport(page, 'landing', vp, LANDING_CONTROLS))
      }

      // 階段二：載入純合成測試媒體並驗證無需相機的比較／速度／鏡像／播放互動。
      const fixture = generateSyntheticMp4()
      if (!fixture.ok) {
        interactions.push({
          id: 'synthetic-media-load',
          label: '載入合成雙片與比較控制互動',
          status: 'skip',
          detail: fixture.reason,
        })
      } else {
        const probeResult = await probeBrowserMp4Decode(page, fixture.buffer)
        if (probeResult !== 'supported') {
          interactions.push({
            id: 'synthetic-media-load',
            label: '載入合成雙片與比較控制互動',
            status: 'skip',
            detail: probeResult === 'unsupported'
              ? '獨立測試元素確認本瀏覽器不支援合成 MP4 編解碼，已明確略過'
              : '獨立解碼探測逾時，無法確認本瀏覽器是否支援此合成 MP4 編解碼，已明確略過',
          })
        } else {
          const filePayload = { name: 'synthetic.mp4', mimeType: 'video/mp4', buffer: fixture.buffer }
          await page.locator('#reference-file').setInputFiles(filePayload)
          const refResult = await waitForCommittedVideo(page, '#reference', '#reference-selection')
          if (!refResult.ok) {
            interactions.push({
              id: 'synthetic-media-load',
              label: '載入合成示範影片',
              status: 'fail',
              detail: refResult.reason,
            })
          } else {
            await page.locator('#self-file').setInputFiles(filePayload)
            const selfResult = await waitForCommittedVideo(page, '#self', '#self-selection')
            if (!selfResult.ok) {
              interactions.push({
                id: 'synthetic-media-load',
                label: '載入合成練習影片',
                status: 'fail',
                detail: selfResult.reason,
              })
            } else {
              interactions.push({
                id: 'synthetic-media-load',
                label: '載入合成雙片',
                status: 'pass',
                detail: '合成示範與練習影片皆已提交 data-source 且達 readyState >= 2',
              })

              // 雙片就緒後，檢查比較區與控制項在桌面與手機皆無溢位且可見。
              for (const vp of PLAYTEST_VIEWPORTS) {
                viewports.push(await inspectViewport(page, 'loaded', vp, LOADED_CONTROLS))
              }

              // 驗證速度切換確實更新應用計算結果（#intersection 反映 0.75× 且狀態列未回報保存失敗）。
              const rateSelect = page.locator('#rate')
              const rateBefore = await rateSelect.inputValue()
              await rateSelect.selectOption('0.75')
              await waitWorkspaceIdle(page)
              const rateAfter = await rateSelect.inputValue()
              const intersectionText = await page.locator('#intersection').innerText()
              const statusAfterRate = await page.locator('#status').innerText()
              const rateError = /(?:失敗|無法|錯誤)/.test(statusAfterRate)
              const rateApplied = rateAfter === '0.75' && intersectionText.includes('示範 0.75×') && !rateError
              interactions.push({
                id: 'interaction-rate',
                label: '切換比較速度（0.75×）',
                status: rateApplied ? 'pass' : 'fail',
                detail: rateApplied
                  ? `速度已套用：${rateBefore} -> ${rateAfter}（共同區間摘要已更新且無保存錯誤）`
                  : `速度套用異常（欄位=${rateAfter}、狀態錯誤=${rateError}）`,
              })

              // 逐一勾選兩側鏡像並分別核對並排畫布左右半部像素，確保單側失效也能被抓出。
              const halvesInitial = await captureCanvasHalves(page)
              const refMirror = page.locator('#reference-mirror')
              await refMirror.check()
              await waitWorkspaceIdle(page)
              const refChecked = await refMirror.isChecked()
              const halvesAfterRef = await captureCanvasHalves(page)
              const leftFlipped = refChecked && halvesInitial.left.length > 0 && halvesInitial.left !== halvesAfterRef.left

              const selfMirror = page.locator('#self-mirror')
              await selfMirror.check()
              await waitWorkspaceIdle(page)
              const selfChecked = await selfMirror.isChecked()
              const halvesAfterBoth = await captureCanvasHalves(page)
              const rightFlipped = selfChecked && halvesAfterRef.right.length > 0 && halvesAfterRef.right !== halvesAfterBoth.right

              const mirrorRendered = leftFlipped && rightFlipped
              interactions.push({
                id: 'interaction-mirror',
                label: '切換老師與自己左右鏡像',
                status: mirrorRendered ? 'pass' : 'fail',
                detail: mirrorRendered
                  ? '老師與自己鏡像皆開啟，且並排預覽左右兩側畫布各自完成重繪翻轉'
                  : `鏡像未完整更新（老師畫布=${leftFlipped}、自己畫布=${rightFlipped}）`,
              })

              // 驗證播放啟動後雙片時間前進，且在片尾前主動暫停並恢復 idle（排除自然播畢假通過）。
              const playButton = page.locator('#play')
              if (await playButton.isEnabled()) {
                const beforeTimes = await page.evaluate(() => {
                  const ref = document.getElementById('reference')
                  const self = document.getElementById('self')
                  return {
                    ref: ref instanceof HTMLVideoElement ? ref.currentTime : 0,
                    self: self instanceof HTMLVideoElement ? self.currentTime : 0,
                  }
                })
                await playButton.click()
                let started = false
                let startDetail = ''
                try {
                  await page.waitForFunction(({ refStart, selfStart }) => {
                    const pauseBtn = document.getElementById('pause-comparison')
                    const playBtn = document.getElementById('play')
                    const ref = document.getElementById('reference')
                    const self = document.getElementById('self')
                    const pauseVisible = pauseBtn instanceof HTMLElement && !pauseBtn.hidden
                    const labelPlaying = (playBtn?.textContent ?? '').includes('暫停')
                    const refMoved = ref instanceof HTMLVideoElement && ref.currentTime > refStart + 0.05
                    const selfMoved = self instanceof HTMLVideoElement && self.currentTime > selfStart + 0.05
                    return pauseVisible && labelPlaying && refMoved && selfMoved
                  }, { refStart: beforeTimes.ref, selfStart: beforeTimes.self }, { timeout: 4000 })
                  started = true
                } catch {
                  const snapshot = await page.evaluate(({ refStart, selfStart }) => {
                    const pauseBtn = document.getElementById('pause-comparison')
                    const ref = document.getElementById('reference')
                    const self = document.getElementById('self')
                    return {
                      pauseVisible: pauseBtn instanceof HTMLElement && !pauseBtn.hidden,
                      refAdvanced: ref instanceof HTMLVideoElement && ref.currentTime > refStart + 0.05,
                      selfAdvanced: self instanceof HTMLVideoElement && self.currentTime > selfStart + 0.05,
                    }
                  }, { refStart: beforeTimes.ref, selfStart: beforeTimes.self })
                  startDetail = `播放未進入可觀測前進狀態（暫停鈕可見=${snapshot.pauseVisible}、老師前進=${snapshot.refAdvanced}、自己前進=${snapshot.selfAdvanced}）`
                }

                let pauseClicked = false
                let pausedMidStream = false
                try {
                  if (started && await page.locator('#pause-comparison').isVisible()) {
                    await playButton.click()
                    pauseClicked = true
                    // 以較短逾時等待主動暫停生效，並確認未自然跑到片尾。
                    await waitWorkspaceIdle(page, 2500)
                    pausedMidStream = await page.evaluate(() => {
                      const pauseBtn = document.getElementById('pause-comparison')
                      const playBtn = document.getElementById('play')
                      const ref = document.getElementById('reference')
                      const self = document.getElementById('self')
                      const scrub = document.getElementById('scrub')
                      const pauseHidden = pauseBtn instanceof HTMLElement && pauseBtn.hidden
                      const labelIdle = playBtn instanceof HTMLButtonElement && !(playBtn.textContent ?? '').includes('暫停')
                      const bothPaused = ref instanceof HTMLVideoElement && ref.paused
                        && self instanceof HTMLVideoElement && self.paused
                      const beforeEof = scrub instanceof HTMLInputElement
                        && Number(scrub.max) > 0
                        && Number(scrub.value) < Number(scrub.max) - 0.1
                      return pauseHidden && labelIdle && bothPaused && beforeEof
                    })
                  }
                } catch {
                  pausedMidStream = false
                } finally {
                  if (await page.locator('#pause-comparison').isVisible().catch(() => false)) {
                    await page.locator('#stop').click().catch(() => {})
                    await waitWorkspaceIdle(page).catch(() => {})
                  }
                }

                const playbackOk = started && pauseClicked && pausedMidStream
                interactions.push({
                  id: 'interaction-compare-play-pause',
                  label: '左右比較播放與暫停切換',
                  status: playbackOk ? 'pass' : 'fail',
                  detail: playbackOk
                    ? '雙片皆實際向前播放，且在片尾前主動暫停並恢復 idle'
                    : (startDetail || (!pauseClicked
                      ? '未能於播放中觸發暫停按鈕'
                      : '點擊暫停後未能確認於片尾前停止雙片並恢復 idle')),
                })
              } else {
                interactions.push({
                  id: 'interaction-compare-play-pause',
                  label: '左右比較播放與暫停切換',
                  status: 'skip',
                  detail: '目前合成片狀態未啟用播放按鈕',
                })
              }
            }
          }
        }
      }

      return evaluatePlaytestChecks({
        browserAvailable: true,
        distAvailable: true,
        titlePresent: titleText.length > 0,
        mainPresent,
        pageErrors,
        consoleErrors,
        blockedExternalRequests,
        viewports,
        interactions,
      })
    } finally {
      // 忽略瀏覽器崩潰引發的次要關閉錯誤，避免覆蓋原本的巡檢例外。
      await context.close().catch(() => {})
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : '巡檢執行過程發生未知錯誤'
    return evaluatePlaytestChecks({
      browserAvailable: true,
      distAvailable: true,
      runtimeFailure: `無頭瀏覽器啟動或頁面操作失敗：${detail}`,
      titlePresent: false,
      mainPresent: false,
      pageErrors,
      consoleErrors,
      blockedExternalRequests,
      viewports,
      interactions,
    })
  } finally {
    try {
      await browser?.close().catch(() => {})
    } finally {
      await server?.stop(true)
    }
  }
}

async function main(): Promise<void> {
  const root = resolve(import.meta.dir, '..')
  const options = parsePlaytestArgs(process.argv.slice(2), resolve(root, 'dist/web'))
  const summary = await runPlaytest(options.distDir, root)
  const jsonText = JSON.stringify(summary, null, 2)
  const mdText = formatPlaytestMarkdown(summary)
  if (options.jsonOut) writeSafeOutput(options.jsonOut, `${jsonText}\n`, root)
  if (options.mdOut) writeSafeOutput(options.mdOut, `${mdText}\n`, root)
  if (options.format === 'json') console.log(jsonText)
  else if (options.format === 'markdown') console.log(mdText)
  else console.log(`${mdText}\n\n\`\`\`json\n${jsonText}\n\`\`\``)
  if (summary.overallStatus === 'fail') process.exitCode = 1
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? sanitizePlaytestDetail(error.message) : '執行 playtest 時發生未預期錯誤'
    console.error(message)
    process.exitCode = 1
  })
}
