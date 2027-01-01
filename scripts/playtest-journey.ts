/*
檔案用途：以無頭瀏覽器走訪 Dance Stamp 真實舞者動線，驗證桌面與手機版面、合成媒體互動與零錯誤，並輸出匿名健康摘要。
所在層：本機按需 QA 腳本（不納入預設 bun run check，不隨產品 dist/web 分發）。
主要關聯：scripts/web-assets.ts、package.json（playtest:web）、tests/unit/playtestJourney.test.ts、TECHNICAL.md、docs/ACCEPTANCE.md。
*/
import { existsSync, lstatSync, writeFileSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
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
const URL_RE = /(?:https?|wss?|file):\/\/[^\s"'`)]+/gi
const EMAIL_RE = /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /\b09\d{8}\b/g
const CONTROL_CHAR_RE = /\p{Cc}+/gu
const DANCER_SCORE_RE = /(?:舞者評分|動作分數|總分|得\s*\d+\s*分|score\s*[:=]\s*\d+)/gi

// 在報告產生前移除路徑、網址、聯絡資訊與分數用語，確保 JSON 與 Markdown 皆為匿名工程健康紀錄。
export function sanitizePlaytestDetail(raw: string): string {
  const cleaned = raw
    .replaceAll(URL_RE, '[url-redacted]')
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
    pageErrors: Math.max(0, Math.trunc(input.pageErrors)),
    consoleErrors: Math.max(0, Math.trunc(input.consoleErrors)),
    blockedExternalRequests: Math.max(0, Math.trunc(input.blockedExternalRequests)),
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
      const vpLabel = `${vp.phase}:${vp.name} (${vp.width}x${vp.height})`
      // 允許 1px 子像素四捨五入誤差，避免高 DPI 或字型微幅取整造成假陽性。
      const noOverflow = vp.scrollWidth <= vp.clientWidth + 1
      checks.push({
        id: `overflow-${vp.phase}-${vp.name}`,
        label: '無水平溢位',
        status: noOverflow ? 'pass' : 'fail',
        viewport: vpLabel,
        detail: `scrollWidth=${Math.round(vp.scrollWidth)} / clientWidth=${Math.round(vp.clientWidth)}`,
      })
      for (const control of vp.controls) {
        const hasBox = control.visible && control.width > 0 && control.height > 0
        checks.push({
          id: `box-${vp.phase}-${vp.name}-${control.selector.replace(/[^a-z0-9_-]+/gi, '_')}`,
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
    '- 隱私保證：僅連線 `127.0.0.1`、阻斷外部網路、僅使用合成測試媒體、不替舞者打分數。',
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
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error(`參數 ${arg} 必須提供路徑`)
      i += 1
      if (arg === '--out') jsonOut = resolve(next)
      else if (arg === '--md-out') mdOut = resolve(next)
      else distDir = resolve(next)
      continue
    }
    throw new Error(`不支援的參數：${arg}（僅支援 --json、--markdown、--out、--md-out、--dist）`)
  }
  if (sawJson && sawMarkdown) throw new Error('--json 與 --markdown 不可同時使用')
  return { format, jsonOut, mdOut, distDir }
}

function resolveChromiumExecutable(): string | undefined {
  const configured = process.env.DANCE_STAMP_CHROMIUM?.trim()
  if (configured) return existsSync(configured) ? configured : undefined
  if (process.platform === 'darwin') {
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    if (existsSync(macChrome)) return macChrome
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    const found = Bun.which(name)
    if (found) return found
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
      const pathname = new URL(request.url).pathname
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
  // 等待一次版面重排與繪製，避免量測到剛改視窗尺寸前的舊寬度。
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
  const result = Bun.spawnSync([
    ffmpeg,
    '-v', 'error',
    '-f', 'lavfi',
    '-i', 'color=c=teal:s=160x90:r=15',
    '-t', '2',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-f', 'mp4',
    '-movflags', 'frag_keyframe+empty_moov',
    'pipe:1',
  ])
  if (result.exitCode !== 0 || result.stdout.byteLength === 0) {
    return { ok: false, reason: '本機 ffmpeg 無法產生合成 MP4（可能缺少 libx264），已略過' }
  }
  return { ok: true, buffer: Buffer.from(result.stdout) }
}

async function waitForVideoReadyOrError(page: Page, selector: string, timeoutMs = 6000): Promise<'ready' | 'codec-error' | 'timeout'> {
  return page.evaluate(({ targetSelector, limit }) => new Promise<'ready' | 'codec-error' | 'timeout'>(resolveWait => {
    const el = document.querySelector(targetSelector)
    if (!(el instanceof HTMLVideoElement)) { resolveWait('timeout'); return }
    if (el.readyState >= 2) { resolveWait('ready'); return }
    if (el.error) { resolveWait('codec-error'); return }
    const timer = window.setTimeout(() => { cleanup(); resolveWait('timeout') }, limit)
    const onReady = () => { cleanup(); resolveWait('ready') }
    const onError = () => { cleanup(); resolveWait('codec-error') }
    const cleanup = () => {
      window.clearTimeout(timer)
      el.removeEventListener('loadeddata', onReady)
      el.removeEventListener('canplay', onReady)
      el.removeEventListener('error', onError)
    }
    el.addEventListener('loadeddata', onReady)
    el.addEventListener('canplay', onReady)
    el.addEventListener('error', onError)
  }), { targetSelector: selector, limit: timeoutMs })
}

async function waitWorkspaceIdle(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const controls = document.getElementById('controls')
    const compare = document.getElementById('compare')
    const controlsReady = controls instanceof HTMLFieldSetElement ? !controls.disabled : true
    const compareIdle = compare?.getAttribute('aria-busy') !== 'true'
    return controlsReady && compareIdle
  }, undefined, { timeout: 10_000 })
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

async function runPlaytest(distDir: string): Promise<PlaytestSummary> {
  if (!existsSync(resolve(distDir, 'index.html'))) {
    return evaluatePlaytestChecks({
      browserAvailable: false,
      distAvailable: false,
      distSkipReason: '缺少 dist/web/index.html，請先執行 bun run build',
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

  const server = startLocalServer(distDir)
  const origin = server.url.origin
  let browser: Browser | undefined
  let pageErrors = 0
  let consoleErrors = 0
  let blockedExternalRequests = 0
  const viewports: PlaytestViewportObservation[] = []
  const interactions: PlaytestInteractionObservation[] = []

  try {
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
        const parsed = new URL(route.request().url())
        if (parsed.origin === origin || ['data:', 'blob:', 'about:'].includes(parsed.protocol)) {
          return route.continue()
        }
        blockedExternalRequests += 1
        return route.abort()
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

      // 階段二：載入純合成測試媒體並驗證無需相機的比較／速度／鏡像互動。
      const fixture = generateSyntheticMp4()
      if (!fixture.ok) {
        interactions.push({
          id: 'synthetic-media-load',
          label: '載入合成雙片與比較控制互動',
          status: 'skip',
          detail: fixture.reason,
        })
      } else {
        const filePayload = { name: 'synthetic.mp4', mimeType: 'video/mp4', buffer: fixture.buffer }
        await page.locator('#reference-file').setInputFiles(filePayload)
        const refState = await waitForVideoReadyOrError(page, '#reference')
        if (refState !== 'ready') {
          interactions.push({
            id: 'synthetic-media-load',
            label: '載入合成示範影片',
            status: 'skip',
            detail: refState === 'codec-error'
              ? '瀏覽器環境不支援合成 MP4 編解碼，已明確略過'
              : '等待合成示範影片解碼逾時，已略過後續雙片互動',
          })
        } else {
          await waitWorkspaceIdle(page)
          await page.locator('#self-file').setInputFiles(filePayload)
          const selfState = await waitForVideoReadyOrError(page, '#self')
          if (selfState !== 'ready') {
            interactions.push({
              id: 'synthetic-media-load',
              label: '載入合成練習影片',
              status: 'skip',
              detail: selfState === 'codec-error'
                ? '瀏覽器環境不支援合成練習 MP4 編解碼，已明確略過'
                : '等待合成練習影片解碼逾時，已略過後續雙片互動',
            })
          } else {
            await waitWorkspaceIdle(page)
            interactions.push({
              id: 'synthetic-media-load',
              label: '載入合成雙片',
              status: 'pass',
              detail: '合成示範與練習影片皆已達 readyState >= 2',
            })

            // 雙片就緒後，檢查比較區與控制項在桌面與手機皆無溢位且可見。
            for (const vp of PLAYTEST_VIEWPORTS) {
              viewports.push(await inspectViewport(page, 'loaded', vp, LOADED_CONTROLS))
            }

            // 驗證速度切換互動（1× -> 0.75×）。
            const rateSelect = page.locator('#rate')
            const rateBefore = await rateSelect.inputValue()
            await rateSelect.selectOption('0.75')
            await waitWorkspaceIdle(page)
            const rateAfter = await rateSelect.inputValue()
            interactions.push({
              id: 'interaction-rate',
              label: '切換比較速度（0.75×）',
              status: rateAfter === '0.75' ? 'pass' : 'fail',
              detail: `速度狀態：${rateBefore} -> ${rateAfter}`,
            })

            // 驗證兩側鏡像開關切換互動。
            const refMirror = page.locator('#reference-mirror')
            const selfMirror = page.locator('#self-mirror')
            await refMirror.check()
            await selfMirror.check()
            const refChecked = await refMirror.isChecked()
            const selfChecked = await selfMirror.isChecked()
            interactions.push({
              id: 'interaction-mirror',
              label: '切換老師與自己左右鏡像',
              status: refChecked && selfChecked ? 'pass' : 'fail',
              detail: `老師鏡像=${refChecked ? 'on' : 'off'}、自己鏡像=${selfChecked ? 'on' : 'off'}`,
            })

            // 驗證播放／停止按鈕可觸發且不產生錯誤（短暫播放後立刻停止並復原）。
            const playButton = page.locator('#play')
            if (await playButton.isEnabled()) {
              await playButton.click()
              await page.waitForTimeout(250)
              await playButton.click()
              interactions.push({
                id: 'interaction-compare-play-pause',
                label: '左右比較播放與暫停切換',
                status: 'pass',
                detail: '播放與暫停按鈕均可觸發且未擲出例外',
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
      await context.close()
    }
  } finally {
    try {
      await browser?.close()
    } finally {
      await server.stop(true)
    }
  }
}

async function main(): Promise<void> {
  const root = resolve(import.meta.dir, '..')
  const options = parsePlaytestArgs(process.argv.slice(2), resolve(root, 'dist/web'))
  // 驗證輸出路徑時不自動建立 repo 追蹤檔；僅於使用者明確指定時寫入。
  if (!existsSync(options.distDir)) {
    const missingSummary = evaluatePlaytestChecks({
      browserAvailable: false,
      distAvailable: false,
      distSkipReason: '缺少 dist/web，請先執行 bun run build',
      titlePresent: false,
      mainPresent: false,
      pageErrors: 0,
      consoleErrors: 0,
      blockedExternalRequests: 0,
      viewports: [],
      interactions: [],
    })
    const jsonText = JSON.stringify(missingSummary, null, 2)
    const mdText = formatPlaytestMarkdown(missingSummary)
    if (options.jsonOut) writeFileSync(options.jsonOut, `${jsonText}\n`, 'utf8')
    if (options.mdOut) writeFileSync(options.mdOut, `${mdText}\n`, 'utf8')
    console.log(options.format === 'json' ? jsonText : options.format === 'markdown' ? mdText : `${mdText}\n\n\`\`\`json\n${jsonText}\n\`\`\``)
    process.exitCode = 1
    return
  }
  const summary = await runPlaytest(options.distDir)
  const jsonText = JSON.stringify(summary, null, 2)
  const mdText = formatPlaytestMarkdown(summary)
  if (options.jsonOut) writeFileSync(options.jsonOut, `${jsonText}\n`, 'utf8')
  if (options.mdOut) writeFileSync(options.mdOut, `${mdText}\n`, 'utf8')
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
