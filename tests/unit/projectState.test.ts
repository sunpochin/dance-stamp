/* 檔案用途：守護 ARCHITECTURE.md 體積上限、雙軌段落與 project-state 即時盤點完整性，防止上下文再次膨脹或白名單漏登。所在層：開發工具單元測試。主要關聯：ARCHITECTURE.md、scripts/project-state.ts、TECHNICAL.md。 */
import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { ARCHITECTURE_MAX_BYTES, collectProjectState } from '../../scripts/project-state'

const root = resolve(import.meta.dir, '../..')

// 詞法層級剝除註解並保留字串／模板字面值，避免 URL 內的 '//' 或字串內的 '/*' 截斷後續程式碼造成誤放行。
function stripCommentsPreservingStrings(source: string): string {
  let out = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++
      i += 2
      out += ' '
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += quote
      i++
      while (i < source.length) {
        const c = source[i]
        out += c
        i++
        if (c === '\\' && i < source.length) {
          out += source[i]
          i++
          continue
        }
        if (c === quote) break
      }
      continue
    }
    out += ch
    i++
  }
  return out
}

describe('活體架構地圖與即時盤點契約（#362）', () => {
  test('ARCHITECTURE.md 維持 16 KiB 精簡上限且具備 ELI5 白話與五層技術架構說明', () => {
    const content = readFileSync(resolve(root, 'ARCHITECTURE.md'), 'utf8')
    const bytes = Buffer.byteLength(content, 'utf8')
    expect(bytes).toBeGreaterThan(1024)
    expect(bytes).toBeLessThanOrEqual(ARCHITECTURE_MAX_BYTES)
    expect(content).toContain('白話說')
    expect(content).toContain('## 1. 產品與安全核心不變量')
    expect(content).toContain('## 2. 執行期五層模組邊界')
    expect(content).toContain('## 4. 知識分層與零衝突文件規約')
  })

  test('TECHNICAL.md 標明唯讀歷史編年定位並保留既有歷史條目不刪減', () => {
    const technical = readFileSync(resolve(root, 'TECHNICAL.md'), 'utf8')
    expect(technical).toContain('ARCHITECTURE.md')
    expect(technical).toContain('唯讀歷史決策編年紀錄')
    // 確保歷史章節錨點未遭截斷
    expect(technical).toContain('56-面試與系統架構全景視覺化')
  })

  test('collectProjectState 涵蓋所有 web/* 檔案（總量守恆）、L1 純邏輯零瀏覽器全域副作用且不逆向匯入上層，未知新檔不誤標為純邏輯', () => {
    const state = collectProjectState(root)
    expect(state.architectureDocBytes).toBeLessThanOrEqual(state.architectureDocMaxBytes)
    expect(state.web.unlistedRuntimeFiles).toEqual([])
    const categorizedCount =
      state.web.layers.pureAndDomain.length +
      state.web.layers.workersAndSw.length +
      state.web.layers.storageAndCloud.length +
      state.web.layers.mediaAndRender.length +
      state.web.layers.mixedAndBrowserAdapters.length +
      state.web.layers.controllersAndStatic.length
    // 平行功能 PR 新增 web/*.js 時可先以 unclassifiedFiles 揭露而不迫使大家搶改 scripts/project-state.ts，杜絕新中央合併瓶頸
    expect(categorizedCount + state.web.unclassifiedFiles.length).toBe(state.web.totalFiles)
    expect(state.web.layers.mixedAndBrowserAdapters).toContain('web/feedback-card.js')
    expect(state.web.layers.mixedAndBrowserAdapters).toContain('web/wave2-genai.js')
    expect(state.web.layers.workersAndSw).toContain('web/clip-trimmer-core.js')
    expect(state.web.layers.pureAndDomain).not.toContain('web/clip-trimmer-core.js')

    // 執行式架構契約：L1 pureAndDomain 內每個檔案剝除註解後不得直接存取瀏覽器 DOM／儲存／Worker／網路全域物件，且相對 import 必須留在 L1
    const pureSet = new Set(state.web.layers.pureAndDomain)
    // 不列入 self：本專案舞者比對領域以 self 代表「自己的影片」（如 { reference, self }），並非 Worker 全域 self。
    const browserSideEffectRe =
      /\b(document|window|navigator|indexedDB|localStorage|sessionStorage|MediaRecorder|speechSynthesis|caches|globalThis|fetch|XMLHttpRequest|WebSocket|Worker|AudioContext|OffscreenCanvas|DOMException|WritableStream|HTMLElement|location|history|requestAnimationFrame|postMessage)\b/
    const relativeImportRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]\.\/([^'"]+)['"]/g
    for (const relPath of state.web.layers.pureAndDomain) {
      const raw = readFileSync(resolve(root, relPath), 'utf8')
      const stripped = stripCommentsPreservingStrings(raw)
      expect(browserSideEffectRe.test(stripped), `${relPath} 含有 L1 禁止之瀏覽器全域副作用`).toBe(false)
      for (const match of stripped.matchAll(relativeImportRe)) {
        const target = `web/${match[1]}`
        expect(pureSet.has(target), `${relPath}（L1）不得逆向匯入非 L1 模組 ${target}`).toBe(true)
      }
    }

    // 隔離暫存測試：未登記於任何顯式白名單的新檔案（無論含瀏覽器全域或純函式）都必須落入 unclassifiedFiles，絕不靜默歸入 L1 pureAndDomain
    const tempRoot = mkdtempSync(resolve(tmpdir(), 'dance-project-state-'))
    try {
      mkdirSync(resolve(tempRoot, 'web'), { recursive: true })
      writeFileSync(resolve(tempRoot, 'ARCHITECTURE.md'), '# test\n')
      writeFileSync(resolve(tempRoot, 'web/unknown-future-module.js'), 'export const x = window.location.href;\n')
      writeFileSync(resolve(tempRoot, 'web/unknown-pure-module.js'), 'export const pure = 1;\n')
      const tempState = collectProjectState(tempRoot)
      expect(tempState.web.unclassifiedFiles).toContain('web/unknown-future-module.js')
      expect(tempState.web.unclassifiedFiles).toContain('web/unknown-pure-module.js')
      expect(tempState.web.layers.pureAndDomain).not.toContain('web/unknown-future-module.js')
      expect(tempState.web.layers.pureAndDomain).not.toContain('web/unknown-pure-module.js')
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }

    expect(state.web.jsModules).toBeGreaterThanOrEqual(50)
    expect(state.tests.unitFiles).toBeGreaterThanOrEqual(70)
    expect(state.adrs).toContain('docs/adr/0001-state-machine-boundaries-and-ts-roadmap.md')
    expect(state.adrs).toContain('docs/adr/0002-live-architecture-and-technical-chronicle-freeze.md')
  })

  test('CLI 支援 --json 唯讀輸出並拒絕未知參數', () => {
    const jsonRun = Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/project-state.ts', '--json'], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(jsonRun.exitCode).toBe(0)
    const parsed = JSON.parse(jsonRun.stdout.toString())
    expect(parsed.web.totalFiles).toBeGreaterThanOrEqual(55)
    expect(parsed.web.unlistedRuntimeFiles).toEqual([])
    expect(Array.isArray(parsed.web.unclassifiedFiles)).toBe(true)
    expect(Array.isArray(parsed.web.layers.pureAndDomain)).toBe(true)
    expect(parsed.tests.unitFiles).toBeGreaterThanOrEqual(70)
    expect(Array.isArray(parsed.adrs)).toBe(true)

    const badRun = Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/project-state.ts', '--unknown-flag'], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(badRun.exitCode).toBe(2)
  })
})
