/*
檔案用途：零依賴、唯讀即時盤點專案模組分層、白名單同步、測試規模與 ADR 清單，供 AI 與開發者以最少 token 精準導航。
所在層：開發期唯讀 CLI 工具（不寫入任何追蹤檔，避免生成檔合併衝突）。
主要關聯：ARCHITECTURE.md、scripts/web-assets.ts、docs/adr/README.md、tests/unit/projectState.test.ts。
*/
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { notices, visionAssets, mediabunnyAssets, webFiles } from './web-assets'

export interface ProjectStateSnapshot {
  architectureDocBytes: number
  architectureDocMaxBytes: number
  web: {
    totalFiles: number
    jsModules: number
    totalLines: number
    layers: {
      pureAndDomain: string[]
      workersAndSw: string[]
      storageAndCloud: string[]
      mediaAndRender: string[]
      mixedAndBrowserAdapters: string[]
      controllersAndStatic: string[]
    }
    unclassifiedFiles: string[]
    unlistedRuntimeFiles: string[]
  }
  tests: {
    unitFiles: number
    browserFiles: number
  }
  adrs: string[]
}

export const ARCHITECTURE_MAX_BYTES = 16 * 1024

// L1 純狀態機與領域計算層採顯式白名單，避免含 DOM／瀏覽器副作用的新檔靜默落入純邏輯分類。
const PURE_AND_DOMAIN = new Set([
  'audio-sync-dsp.js',
  'beats.js',
  'diff-hotspots.js',
  'follow.js',
  'gesture-remote.js',
  'library.js',
  'metronome-engine.js',
  'metronome-shortcuts.js',
  'operation-lifecycle.js',
  'overlay-align.js',
  'practice-dashboard.js',
  'preparation.js',
  'pts-audio.js',
  'pts-input.js',
  'pts-lifecycle.js',
  'pts-plan.js',
  'qr-note-card.js',
  'recall-mask.js',
  'tempo-ramp.js',
  'tempo.js',
  'timeline.js',
  'zoom-loupe.js',
])

const WORKERS_AND_SW = new Set([
  'sw.js',
  'clip-trimmer-worker.js',
  'clip-trimmer-core.js',
  'person-worker.js',
  'audio-sync-worker.js',
  'export-pts-worker.js',
  'export-pts-core.js',
  'tempo-worklet.js',
])

const STORAGE_AND_CLOUD = new Set([
  'storage.js',
  'offline.js',
  'google-drive.js',
  'cloud-auth.js',
  'cloud-snapshot.js',
  'cloud-sharing.js',
])

const MEDIA_AND_RENDER = new Set([
  'clip-trimmer.js',
  'comparison-renderer.js',
  'recorder.js',
  'local-audio.js',
  'audio-monitor.js',
  'audio-sync.js',
  'export-pts.js',
  'follow-export.js',
  'follow-metrics.js',
  'frame-snapshot.js',
  'contact-sheet.js',
  'voice-cue.js',
  'demo-synth.js',
])

// 兼具純資料格式化與瀏覽器環境轉接（如 globalThis 能力探測、注入式 clipboard 輔助、document.modelContext WebMCP 註冊）的混合模組。
const MIXED_BROWSER_ADAPTERS = new Set([
  'feedback-card.js',
  'wave2-genai.js',
])

const CONTROLLERS_STATIC_EXACT = new Set([
  'main.js',
  'metronome.js',
  'index.html',
  'metronome.html',
  'style.css',
  'metronome.css',
])

function countLines(filePath: string): number {
  const text = readFileSync(filePath, 'utf8')
  if (!text.length) return 0
  let lines = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lines++
  return text.charCodeAt(text.length - 1) === 10 ? lines : lines + 1
}

export function collectProjectState(rootDir = resolve(import.meta.dir, '..')): ProjectStateSnapshot {
  const archPath = resolve(rootDir, 'ARCHITECTURE.md')
  const architectureDocBytes = existsSync(archPath) ? statSync(archPath).size : 0

  const webDir = resolve(rootDir, 'web')
  const allWebEntries = readdirSync(webDir).filter(name => statSync(resolve(webDir, name)).isFile()).sort()
  const layers: ProjectStateSnapshot['web']['layers'] = {
    pureAndDomain: [],
    workersAndSw: [],
    storageAndCloud: [],
    mediaAndRender: [],
    mixedAndBrowserAdapters: [],
    controllersAndStatic: [],
  }

  let totalLines = 0
  let jsModules = 0
  const externalAssetSet = new Set([...Object.keys(visionAssets), ...Object.keys(mediabunnyAssets), ...notices])
  const whitelistedWebSet = new Set(webFiles.filter(name => !externalAssetSet.has(name)))
  const unlistedRuntimeFiles: string[] = []
  const unclassifiedFiles: string[] = []

  for (const name of allWebEntries) {
    totalLines += countLines(resolve(webDir, name))
    if (name.endsWith('.js')) jsModules++
    // .d.ts 僅供靜態型別檢查，不進執行期離線包；其餘 web/* 執行期檔案皆應列於 webFiles 白名單。
    if (!name.endsWith('.d.ts') && !whitelistedWebSet.has(name)) {
      unlistedRuntimeFiles.push(`web/${name}`)
    }

    if (PURE_AND_DOMAIN.has(name)) {
      layers.pureAndDomain.push(`web/${name}`)
    } else if (WORKERS_AND_SW.has(name) || name.endsWith('-worker.js') || name.endsWith('-worklet.js')) {
      layers.workersAndSw.push(`web/${name}`)
    } else if (STORAGE_AND_CLOUD.has(name)) {
      layers.storageAndCloud.push(`web/${name}`)
    } else if (MEDIA_AND_RENDER.has(name)) {
      layers.mediaAndRender.push(`web/${name}`)
    } else if (MIXED_BROWSER_ADAPTERS.has(name)) {
      layers.mixedAndBrowserAdapters.push(`web/${name}`)
    } else if (
      CONTROLLERS_STATIC_EXACT.has(name) ||
      name.endsWith('-ui.js') ||
      name.endsWith('.html') ||
      name.endsWith('.css') ||
      name.endsWith('.d.ts')
    ) {
      layers.controllersAndStatic.push(`web/${name}`)
    } else {
      unclassifiedFiles.push(`web/${name}`)
    }
  }

  const unitDir = resolve(rootDir, 'tests/unit')
  const unitFiles = existsSync(unitDir)
    ? readdirSync(unitDir).filter(name => name.endsWith('.test.ts')).length
    : 0

  const browserDir = resolve(rootDir, 'tests/browser')
  const browserFiles = existsSync(browserDir)
    ? readdirSync(browserDir).filter(name => name.endsWith('.js') || name.endsWith('.ts')).length
    : 0

  const adrDir = resolve(rootDir, 'docs/adr')
  const adrs = existsSync(adrDir)
    ? readdirSync(adrDir).filter(name => /^\d{4}-.*\.md$/.test(name)).sort().map(name => `docs/adr/${name}`)
    : []

  return {
    architectureDocBytes,
    architectureDocMaxBytes: ARCHITECTURE_MAX_BYTES,
    web: {
      totalFiles: allWebEntries.length,
      jsModules,
      totalLines,
      layers,
      unclassifiedFiles,
      unlistedRuntimeFiles,
    },
    tests: {
      unitFiles,
      browserFiles,
    },
    adrs,
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const validFlags = new Set(['--json'])
  if (args.some(arg => !validFlags.has(arg))) {
    console.error('用法：bun --no-env-file scripts/project-state.ts [--json]')
    process.exit(2)
  }
  const state = collectProjectState()
  if (args.includes('--json')) {
    console.log(JSON.stringify(state, null, 2))
  } else {
    console.log('Dance Stamp 即時架構盤點（唯讀）')
    console.log(`- ARCHITECTURE.md：${state.architectureDocBytes} / ${state.architectureDocMaxBytes} bytes`)
    console.log(`- Web 模組：共 ${state.web.totalFiles} 檔（${state.web.jsModules} 個 JS 模組，${state.web.totalLines} 行）`)
    console.log(`  · L1 純狀態機／領域邏輯：${state.web.layers.pureAndDomain.length} 檔`)
    console.log(`  · L2 Worker／SW／Worklet：${state.web.layers.workersAndSw.length} 檔`)
    console.log(`  · L3 儲存／選用雲端邊界：${state.web.layers.storageAndCloud.length} 檔`)
    console.log(`  · L4 媒體／渲染／匯出層：${state.web.layers.mediaAndRender.length} 檔`)
    console.log(`  · L5a 混合瀏覽器轉接模組：${state.web.layers.mixedAndBrowserAdapters.length} 檔`)
    console.log(`  · L5b 控制器／HTML／CSS／型別：${state.web.layers.controllersAndStatic.length} 檔`)
    console.log(`- 未分類檔案：${state.web.unclassifiedFiles.length === 0 ? '無（全數顯式歸層）' : state.web.unclassifiedFiles.join(', ')}`)
    console.log(`- 未登錄於 webFiles 的執行期檔案：${state.web.unlistedRuntimeFiles.length === 0 ? '無（同步）' : state.web.unlistedRuntimeFiles.join(', ')}`)
    console.log(`- 測試規模：單元測試 ${state.tests.unitFiles} 檔、瀏覽器情境模組 ${state.tests.browserFiles} 檔`)
    console.log(`- 已採用 ADR（${state.adrs.length}）：${state.adrs.join(', ')}`)
  }
}
