/* 檔案用途：將平行 Linux 分片收據、Istanbul 計數器與離站驗證下載檔嚴格驗證並無損合併為單一完整 linux-full 收據。所在層：CI 覆蓋率彙整器。主要關聯：platform-plan.ts、run-app.ts、verify-storage-version-downloads.ts、verify-follow-runtime-downloads.ts、coverage-badges.ts。 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { appFiles, emptyCoverage, mergeReceipt, root, sourceHashes } from './instrument'
import { assertCompleteRun, linuxCatalog, linuxShardCatalog, macPtsCatalog, maxLinuxShards, parseLinuxShardMatrix, VERIFIER_DOWNLOAD_SCENARIOS } from './platform-plan'
import { writeCoverageReport } from './report-writer'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function findShardRunFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...findShardRunFiles(full))
    else if (entry === 'run.json') out.push(full)
  }
  return out.sort()
}

export interface MergeLinuxShardsOptions {
  shardsRoot: string
  outputParentDir?: string
  expectedTotalShards: number
  expectedSourceHead: string
  expectedRunnerSha256?: string
  requireCleanWorkspace?: boolean
}

export function mergeLinuxShards(options: MergeLinuxShardsOptions): string {
  const {
    shardsRoot,
    outputParentDir = resolve(root, 'coverage'),
    expectedTotalShards,
    expectedSourceHead,
    expectedRunnerSha256 = sha256(readFileSync(resolve(root, 'tests/app-coverage/run-app.ts'))),
    requireCleanWorkspace = true,
  } = options

  assert(Number.isSafeInteger(expectedTotalShards) && expectedTotalShards >= 1 && expectedTotalShards <= maxLinuxShards, '無效的分片總數')
  assert.match(expectedSourceHead, /^[a-f0-9]{40}$/, '無效的 40 碼 sourceHead')

  const runFiles = findShardRunFiles(shardsRoot)
  assert.equal(runFiles.length, expectedTotalShards, `預期 ${expectedTotalShards} 份分片 run.json，實際找到 ${runFiles.length} 份`)

  mkdirSync(outputParentDir, { recursive: true })
  const mergedDir = mkdtempSync(resolve(outputParentDir, 'app-'))
  const mergedMediaDir = resolve(mergedDir, 'media')
  mkdirSync(mergedMediaDir, { recursive: true })

  const seenShardIndices = new Set<number>()
  const scenarioByName = new Map<string, any>()
  const map = emptyCoverage()
  let totalNavigationSnapshots = 0
  let environment: any = undefined
  let baseline: any = undefined
  let keyboardProtocol: any = undefined

  for (const runPath of runFiles) {
    const shardDir = dirname(runPath)
    const shardRun = JSON.parse(readFileSync(runPath, 'utf8'))
    const shardInfo = parseLinuxShardMatrix(shardRun.matrix)
    assert(shardInfo && shardInfo.total === expectedTotalShards, `分片 matrix 不符：${shardRun.matrix}`)
    assert(!seenShardIndices.has(shardInfo.index), `重複的分片編號：${shardInfo.index}`)
    seenShardIndices.add(shardInfo.index)

    assert.equal(shardRun.status, 'passed', `分片 ${shardInfo.index} 未通過`)
    assert.equal(shardRun.sourceHead, expectedSourceHead, `分片 ${shardInfo.index} sourceHead 不一致`)
    if (requireCleanWorkspace) assert.equal(shardRun.trackedChanges, false, `分片 ${shardInfo.index} 來源含未提交變更`)
    assert.equal(shardRun.runnerSha256, expectedRunnerSha256, `分片 ${shardInfo.index} runnerSha256 不符`)
    assert.deepEqual(shardRun.appFiles, appFiles, `分片 ${shardInfo.index} 產品模組分母不符`)
    assert.deepEqual(shardRun.sourceHashes, sourceHashes, `分片 ${shardInfo.index} 產品來源指紋不符`)
    assert.deepEqual(shardRun.errors, [], `分片 ${shardInfo.index} 含未處理錯誤`)
    assert.deepEqual(shardRun.cleanup, { browserClosed: true, serverStopped: true, lockRetained: false }, `分片 ${shardInfo.index} 清理未完成`)
    assert.equal(shardRun.environment?.platform, 'linux', `分片 ${shardInfo.index} 非 Linux 執行`)

    // 分片 1 必須實際攜帶同來源單元測試覆蓋率基線，防止整場漏併單元計數。
    if (shardInfo.index === 1) {
      assert.equal(shardRun.unitBaselineIncluded, true, '第 1 分片缺少單元測試覆蓋率基線')
      baseline = shardRun.baseline
    }
    assertCompleteRun(shardRun, [shardRun.matrix])
    assert.deepEqual(
      shardRun.scenarios.map((row: any) => row.name),
      [...linuxShardCatalog(shardInfo.index, expectedTotalShards)],
      `分片 ${shardInfo.index} 案例清單漂移`,
    )

    const countersPath = resolve(shardDir, 'app-coverage.json')
    assert(existsSync(countersPath), `分片 ${shardInfo.index} 缺少 app-coverage.json`)
    mergeReceipt(map, JSON.parse(readFileSync(countersPath, 'utf8')))

    totalNavigationSnapshots += Number(shardRun.navigationSnapshots || 0)
    environment ||= shardRun.environment
    if (shardRun.keyboardProtocol) keyboardProtocol = shardRun.keyboardProtocol

    const shardMediaDir: string | undefined = shardRun.mediaDirectory
    const verifierMediaDir = resolve(shardDir, 'verifier-media')
    for (const scenario of structuredClone(shardRun.scenarios) as any[]) {
      assert(!scenarioByName.has(scenario.name), `跨分片出現重複案例：${scenario.name}`)
      // 僅重定位離站下載驗證器所需的 VERIFIER_DOWNLOAD_SCENARIOS（與 run-app.ts verifier-media 暫存對齊）；
      // cloud-* 等將下載存於 media/ 旁獨立資料夾的案例不重定位，避免 ../ 相對路徑誤阻擋合併。
      if (VERIFIER_DOWNLOAD_SCENARIOS.has(scenario.name)) {
        for (const listKey of ['downloads', 'transferDownloads'] as const) {
          const list = scenario.result?.[listKey]
          if (!Array.isArray(list)) continue
          for (const item of list) {
            if (typeof item?.path !== 'string' || !shardMediaDir) continue
            const rel = relative(shardMediaDir, item.path)
            assert(rel && !rel.startsWith('..') && !rel.includes('..\\'), `非法下載相對路徑：${item.path}`)
            const stagedSource = existsSync(resolve(verifierMediaDir, rel)) ? resolve(verifierMediaDir, rel) : item.path
            assert(existsSync(stagedSource), `缺少分片下載成品：${scenario.name} -> ${rel}`)
            const destPath = resolve(mergedMediaDir, rel)
            mkdirSync(dirname(destPath), { recursive: true })
            copyFileSync(stagedSource, destPath)
            const copiedBytes = readFileSync(destPath)
            const expectedBytes = item.expected?.bytes ?? item.bytes
            const expectedSha = item.expected?.sha256 ?? item.sha256
            if (expectedBytes !== undefined) assert.equal(copiedBytes.length, expectedBytes, `合併下載長度不符：${rel}`)
            if (expectedSha !== undefined) assert.equal(sha256(copiedBytes), expectedSha, `合併下載指紋不符：${rel}`)
            item.path = destPath
          }
        }
      }
      scenarioByName.set(scenario.name, scenario)
    }
  }

  for (let i = 1; i <= expectedTotalShards; i++) {
    assert(seenShardIndices.has(i), `缺少第 ${i}/${expectedTotalShards} 分片收據`)
  }
  assert.equal(scenarioByName.size, linuxCatalog.length, '合併後案例總數與 linuxCatalog 不符')

  // 依原 linuxCatalog 唯一標準順序重組 scenarios，確保下游下載驗證器與 coverage-badges 原契約 100% 成立。
  const orderedScenarios = linuxCatalog.map(name => {
    const row = scenarioByName.get(name)
    assert(row, `合併後缺少必要案例：${name}`)
    return row
  })

  const mergedEvidence: any = {
    status: 'passed',
    matrix: 'linux-full',
    shardedFrom: expectedTotalShards,
    sourceHead: expectedSourceHead,
    runnerSha256: expectedRunnerSha256,
    appFiles,
    navigationSnapshots: totalNavigationSnapshots,
    scenarios: orderedScenarios,
    errors: [],
    trackedChanges: false,
    sourceHashes,
    environment,
    platformPlan: {
      matrix: 'linux-full',
      catalog: [...linuxCatalog],
      transferredToMac: [...macPtsCatalog],
    },
    ...(baseline ? { baseline } : {}),
    ...(keyboardProtocol ? { keyboardProtocol } : {}),
    cleanup: { browserClosed: true, serverStopped: true, lockRetained: false },
  }

  assertCompleteRun(mergedEvidence, ['linux-full'])
  mergedEvidence.final = writeCoverageReport(mergedDir, 'app', map, { matrix: 'linux-full', status: 'passed' })
  writeFileSync(resolve(mergedDir, 'run.json'), JSON.stringify(mergedEvidence, null, 2))
  console.log(`已無損合併 ${expectedTotalShards} 個 Linux 分片（共 ${orderedScenarios.length} 案）→ ${mergedDir}`)
  return mergedDir
}

if (import.meta.main) {
  assert.equal(Bun.version, readFileSync(resolve(root, '.bun-version'), 'utf8').trim(), '請使用指定 Bun 版本')
  const [shardsRootArg, totalArg, ...extra] = process.argv.slice(2)
  assert(shardsRootArg && totalArg && !extra.length, '用法：bun --no-env-file tests/app-coverage/merge-shards.ts <shards-dir> <total-shards>')
  const head = (process.env.SOURCE_SHA || Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim())
  mergeLinuxShards({
    shardsRoot: resolve(root, shardsRootArg),
    expectedTotalShards: Number(totalArg),
    expectedSourceHead: head,
  })
}
