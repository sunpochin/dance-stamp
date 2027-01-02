/* 檔案用途：守護 ARCHITECTURE.md 體積上限、雙軌段落與 project-state 即時盤點完整性，防止上下文再次膨脹或白名單漏登。所在層：開發工具單元測試。主要關聯：ARCHITECTURE.md、scripts/project-state.ts、TECHNICAL.md。 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ARCHITECTURE_MAX_BYTES, collectProjectState } from '../../scripts/project-state'

const root = resolve(import.meta.dir, '../..')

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

  test('collectProjectState 完整涵蓋所有 web/* 檔案、L1 純邏輯模組零瀏覽器全域副作用，且未知新檔不誤標為純邏輯', () => {
    const state = collectProjectState(root)
    expect(state.architectureDocBytes).toBeLessThanOrEqual(state.architectureDocMaxBytes)
    expect(state.web.unlistedRuntimeFiles).toEqual([])
    expect(state.web.unclassifiedFiles).toEqual([])
    const categorizedCount =
      state.web.layers.pureAndDomain.length +
      state.web.layers.workersAndSw.length +
      state.web.layers.storageAndCloud.length +
      state.web.layers.mediaAndRender.length +
      state.web.layers.mixedAndBrowserAdapters.length +
      state.web.layers.controllersAndStatic.length
    expect(categorizedCount).toBe(state.web.totalFiles)
    expect(state.web.layers.mixedAndBrowserAdapters).toEqual(['web/feedback-card.js', 'web/wave2-genai.js'])

    // 執行式架構契約：L1 pureAndDomain 內每個檔案剝除註解後不得直接存取瀏覽器 DOM／儲存／硬體全域物件
    const browserSideEffectRe =
      /\b(document|window|navigator|indexedDB|localStorage|sessionStorage|MediaRecorder|speechSynthesis|caches)\b/
    for (const relPath of state.web.layers.pureAndDomain) {
      const raw = readFileSync(resolve(root, relPath), 'utf8')
      const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      expect(browserSideEffectRe.test(stripped)).toBe(false)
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
    expect(parsed.web.unclassifiedFiles).toEqual([])

    const badRun = Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/project-state.ts', '--unknown-flag'], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(badRun.exitCode).toBe(2)
  })
})
