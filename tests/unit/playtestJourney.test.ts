/*
檔案用途：驗證無頭瀏覽器 playtest 巡檢腳本的純邏輯判定、網路隔離、匿名化與 Markdown 摘要格式。
所在層：單元測試（不啟動瀏覽器，保持預設 bun run check 快速）。
主要關聯：scripts/playtest-journey.ts、scripts/publicSafety.ts。
*/
import { describe, expect, test } from 'bun:test'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  evaluatePlaytestChecks,
  formatPlaytestMarkdown,
  isAllowedLocalRequest,
  isAllowedLocalWebSocket,
  parsePlaytestArgs,
  sanitizePlaytestDetail,
  writeSafeOutput,
  type PlaytestEvaluationInput,
} from '../../scripts/playtest-journey'
import { publicProblems } from '../../scripts/publicSafety'

function createPassingInput(overrides: Partial<PlaytestEvaluationInput> = {}): PlaytestEvaluationInput {
  return {
    browserAvailable: true,
    distAvailable: true,
    titlePresent: true,
    mainPresent: true,
    pageErrors: 0,
    consoleErrors: 0,
    blockedExternalRequests: 0,
    viewports: [
      {
        phase: 'landing',
        name: 'desktop',
        width: 1280,
        height: 800,
        scrollWidth: 1280,
        clientWidth: 1280,
        controls: [{ selector: '#select-video', label: '選擇示範影片按鈕', visible: true, width: 240, height: 48 }],
      },
      {
        phase: 'landing',
        name: 'mobile',
        width: 390,
        height: 844,
        scrollWidth: 391,
        clientWidth: 390,
        controls: [{ selector: '#select-video', label: '選擇示範影片按鈕', visible: true, width: 320, height: 48 }],
      },
    ],
    interactions: [
      { id: 'interaction-rate', label: '切換比較速度（0.75×）', status: 'pass', detail: '速度狀態：1 -> 0.75' },
    ],
    ...overrides,
  }
}

describe('evaluatePlaytestChecks', () => {
  test('所有關鍵條件通過（含 1px 誤差容許）時整體為 pass 且不替舞者打分', () => {
    const summary = evaluatePlaytestChecks(createPassingInput())
    expect(summary.overallStatus).toBe('pass')
    expect(summary.localOnly).toBe(true)
    expect(summary.syntheticMediaOnly).toBe(true)
    expect(summary.dancerScoring).toBe(false)
    expect(summary.counts.fail).toBe(0)
    expect(summary.counts.skip).toBe(0)
    expect(summary.errorCounts).toEqual({ pageErrors: 0, consoleErrors: 0, blockedExternalRequests: 0 })
  })

  test('水平溢位超過 1px、控制項零寬高或未捕獲錯誤（含 NaN）皆判定為 fail', () => {
    const summary = evaluatePlaytestChecks(createPassingInput({
      pageErrors: 1,
      consoleErrors: Number.NaN,
      blockedExternalRequests: 1,
      viewports: [
        {
          phase: 'landing',
          name: 'mobile',
          width: 390,
          height: 844,
          scrollWidth: 420,
          clientWidth: 390,
          controls: [
            { selector: '#select-video', label: '選擇示範影片按鈕', visible: true, width: 0, height: 48 },
            { selector: '#play', label: '播放按鈕', visible: false, width: 120, height: 44 },
          ],
        },
      ],
    }))
    expect(summary.overallStatus).toBe('fail')
    expect(summary.errorCounts.consoleErrors).toBe(1)
    expect(summary.checks.find(check => check.id === 'overflow-landing-mobile')?.status).toBe('fail')
    expect(summary.checks.find(check => check.id === 'box-landing-mobile-_select-video')?.status).toBe('fail')
    expect(summary.checks.find(check => check.id === 'box-landing-mobile-_play')?.status).toBe('fail')
    expect(summary.checks.find(check => check.id === 'error-pageerror')?.status).toBe('fail')
    expect(summary.checks.find(check => check.id === 'error-console')?.status).toBe('fail')
    expect(summary.checks.find(check => check.id === 'network-isolation')?.status).toBe('fail')
  })

  test('缺少本機瀏覽器或編解碼不支援時明確標記 skip 而非假裝 pass', () => {
    const noBrowser = evaluatePlaytestChecks(createPassingInput({
      browserAvailable: false,
      browserSkipReason: '缺少本機 Chrome',
    }))
    expect(noBrowser.overallStatus).toBe('skip')
    expect(noBrowser.counts).toEqual({ pass: 0, fail: 0, skip: 1 })

    const codecSkip = evaluatePlaytestChecks(createPassingInput({
      interactions: [
        { id: 'synthetic-media-load', label: '載入合成影片', status: 'skip', detail: '瀏覽器不支援 MP4 編解碼' },
      ],
    }))
    expect(codecSkip.overallStatus).toBe('skip')
    expect(codecSkip.counts.skip).toBe(1)
    expect(codecSkip.counts.fail).toBe(0)
  })

  test('同時有 fail 與 skip 時 overallStatus 必須維持 fail', () => {
    const mixed = evaluatePlaytestChecks(createPassingInput({
      titlePresent: false,
      interactions: [
        { id: 'synthetic-media-load', label: '載入合成影片', status: 'skip', detail: '缺少 ffmpeg' },
      ],
    }))
    expect(mixed.overallStatus).toBe('fail')
    expect(mixed.counts.fail).toBe(1)
    expect(mixed.counts.skip).toBe(1)
  })

  test('缺少 dist/web 或執行期崩潰皆保留結構化 fail 報告且匿名化訊息', () => {
    const missingDist = evaluatePlaytestChecks(createPassingInput({
      distAvailable: false,
      distSkipReason: '缺少 dist/web，請先執行 bun run build',
    }))
    expect(missingDist.overallStatus).toBe('fail')
    expect(missingDist.checks[0]?.id).toBe('dist-available')

    const runtimeFail = evaluatePlaytestChecks(createPassingInput({
      runtimeFailure: '啟動失敗：' + '/Users/' + 'alice/chrome 缺少函式庫',
    }))
    expect(runtimeFail.overallStatus).toBe('fail')
    expect(runtimeFail.checks[0]?.id).toBe('playtest-runtime')
    expect(runtimeFail.checks[0]?.detail).not.toContain('alice')
  })
})

describe('網路隔離與 CLI 參數防護', () => {
  const origin = 'http://127.0.0.1:41234'

  test('僅放行同源 HTTP、同源 blob、data 與 about，阻斷外部與畸形 URL', () => {
    expect(isAllowedLocalRequest(`${origin}/main.js`, origin)).toBe(true)
    expect(isAllowedLocalRequest(`blob:${origin}/abc-123`, origin)).toBe(true)
    expect(isAllowedLocalRequest('data:text/plain,ok', origin)).toBe(true)
    expect(isAllowedLocalRequest('about:blank', origin)).toBe(true)
    expect(isAllowedLocalRequest('blob:https://other.example/abc-123', origin)).toBe(false)
    expect(isAllowedLocalRequest('https://other.example/track', origin)).toBe(false)
    expect(isAllowedLocalRequest('://not-a-url', origin)).toBe(false)
  })

  test('WebSocket 僅放行同主機連接埠的 ws://，阻斷外部 wss:// 與畸形網址', () => {
    expect(isAllowedLocalWebSocket('ws://127.0.0.1:41234/live', origin)).toBe(true)
    expect(isAllowedLocalWebSocket('wss://127.0.0.1:41234/live', origin)).toBe(false)
    expect(isAllowedLocalWebSocket('wss://other.example/socket', origin)).toBe(false)
    expect(isAllowedLocalWebSocket('ws://user:pass@127.0.0.1:41234/live', origin)).toBe(false)
    expect(isAllowedLocalWebSocket('not-a-url', origin)).toBe(false)
  })

  test('writeSafeOutput 支援建立父目錄並拒絕符號連結、硬連結與 repo 內符號連結父目錄', () => {
    const base = mkdtempSync(join(tmpdir(), 'ds-playtest-out-'))
    const repo = join(base, 'repo')
    const outside = join(base, 'outside')
    mkdirSync(repo, { recursive: true })
    mkdirSync(outside, { recursive: true })
    try {
      const normalOut = join(repo, 'nested/report.json')
      writeSafeOutput(normalOut, '{"ok":true}\n', repo)
      expect(readFileSync(normalOut, 'utf8')).toBe('{"ok":true}\n')

      const realSecret = join(outside, 'secret.txt')
      writeFileSync(realSecret, 'original', 'utf8')
      const symTarget = join(repo, 'sym.json')
      symlinkSync(realSecret, symTarget)
      expect(() => writeSafeOutput(symTarget, 'overwrite', repo)).toThrow()
      expect(readFileSync(realSecret, 'utf8')).toBe('original')

      const hardTarget = join(repo, 'hard.json')
      linkSync(realSecret, hardTarget)
      expect(() => writeSafeOutput(hardTarget, 'overwrite', repo)).toThrow()
      expect(readFileSync(realSecret, 'utf8')).toBe('original')

      const symParent = join(repo, 'symdir')
      symlinkSync(outside, symParent)
      expect(() => writeSafeOutput(join(symParent, 'sub/report.json'), 'escape', repo)).toThrow()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  test('CLI 參數解析拒絕未知旗標、空白路徑、重複參數與衝突輸出格式', () => {
    expect(parsePlaytestArgs(['--json', '--out', 'tmp/out.json'], '/dist').format).toBe('json')
    expect(() => parsePlaytestArgs(['--json', '--markdown'], '/dist')).toThrow()
    expect(() => parsePlaytestArgs(['--unknown'], '/dist')).toThrow()
    expect(() => parsePlaytestArgs(['--out'], '/dist')).toThrow()
    expect(() => parsePlaytestArgs(['--out', '   '], '/dist')).toThrow()
    expect(() => parsePlaytestArgs(['--out', 'a.json', '--out', 'b.json'], '/dist')).toThrow()
  })
})

describe('匿名性與 Markdown 輸出', () => {
  test('移除個人路徑、網址、信箱、電話與多種舞者評分字眼並通過公開檢查', () => {
    // 以字串拼接合成敏感格式，避免測試檔本身觸發 check-public.ts 掃描。
    const rawDetail = [
      '/Users/' + 'alice/Videos/class.mp4',
      'https://tracker.' + 'example.invalid/ping?id=1',
      'dancer@' + 'mail.test',
      '09' + '12345678',
      '舞者評分 88',
      '得分：92',
      '85/100',
    ].join(' ')
    const sanitized = sanitizePlaytestDetail(rawDetail)
    expect(sanitized).not.toContain('alice')
    expect(sanitized).not.toContain('tracker')
    expect(sanitized).not.toContain('mail.test')
    expect(sanitized).not.toContain('09' + '12345678')
    expect(sanitized).not.toContain('舞者評分')
    expect(sanitized).not.toContain('88')
    expect(sanitized).not.toContain('92')
    expect(sanitized).not.toContain('85/100')

    const summary = evaluatePlaytestChecks(createPassingInput({
      interactions: [{ id: 'interaction-note', label: '狀態|測試', status: 'pass', detail: rawDetail }],
    }))
    const markdown = formatPlaytestMarkdown(summary)
    expect(publicProblems('playtest-summary.md', markdown)).toEqual([])
    expect(publicProblems('playtest-summary.json', JSON.stringify(summary))).toEqual([])
    expect(markdown).toContain('不替舞者打分數')
    expect(markdown).toContain('docs/ACCEPTANCE.md')
    expect(markdown).toContain('狀態\\|測試')
  })
})
