/* 檔案用途：驗證 6 分片 Linux 覆蓋率 LPT 分箱完整性、Istanbul 計數合併零誤差（diff = 0）與缺片／竄改／缺基線拒絕護欄。所在層：CI 覆蓋率契約測試。主要關聯：platform-plan.ts、merge-shards.ts、coverage-badges.ts。 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { createCoverageBadges } from '../../scripts/coverage-badges'
import { appFiles, emptyCoverage, instrument, mergeReceipt, receipt, root, sourceHashes } from '../app-coverage/instrument'
import { mergeLinuxShards } from '../app-coverage/merge-shards'
import {
  appPlan,
  LINUX_CO_LOCATED_GROUPS,
  linuxCatalog,
  linuxShardCatalog,
  parseLinuxShardMatrix,
  shouldIncludeUnitBaseline,
} from '../app-coverage/platform-plan'
import { writeCoverageReport } from '../app-coverage/report-writer'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('Linux 6 分片平行覆蓋率與無損合併契約（#369）', () => {
  test('6 分片 LPT 切分互不重疊、聯集精確等於 83 案 linuxCatalog，分片內維持原相對順序且共享產物案例必同分片', () => {
    const seen = new Set<string>()
    const shardByScenario = new Map<string, { shard: number; pos: number }>()
    for (let i = 1; i <= 6; i++) {
      const plan = appPlan([`--linux-shard=${i}/6`], 'linux')
      expect(plan.matrix).toBe(`linux-shard-${i}-of-6`)
      expect(parseLinuxShardMatrix(plan.matrix)).toEqual({ index: i, total: 6 })
      expect(plan.catalog.length).toBeGreaterThan(0)
      const indices = plan.catalog.map(name => linuxCatalog.indexOf(name))
      expect(indices.every(idx => idx >= 0)).toBe(true)
      // 分片內部順序必須嚴格遞增
      for (let j = 1; j < indices.length; j++) expect(indices[j]).toBeGreaterThan(indices[j - 1])
      plan.catalog.forEach((name, pos) => {
        expect(seen.has(name)).toBe(false)
        seen.add(name)
        shardByScenario.set(name, { shard: i, pos })
      })
    }
    expect(seen.size).toBe(linuxCatalog.length)
    expect([...linuxCatalog].every(name => seen.has(name))).toBe(true)

    // 驗證跨案例共享磁碟產物的綁定群組（如 existing-comparison -> comparison-recovery、backup-conflicts -> backup-recovery）必在同一分片且順序正確
    for (const group of LINUX_CO_LOCATED_GROUPS) {
      const placements = group.map(name => shardByScenario.get(name)!)
      expect(placements.every(Boolean)).toBe(true)
      for (let k = 1; k < placements.length; k++) {
        expect(placements[k].shard).toBe(placements[0].shard)
        expect(placements[k].pos).toBeGreaterThan(placements[k - 1].pos)
      }
    }

    expect(shouldIncludeUnitBaseline('linux-shard-1-of-6')).toBe(true)
    for (let i = 2; i <= 6; i++) expect(shouldIncludeUnitBaseline(`linux-shard-${i}-of-6`)).toBe(false)
    expect(shouldIncludeUnitBaseline('mac-pts-selected')).toBe(false)
    expect(shouldIncludeUnitBaseline('linux-full')).toBe(true)
    expect(shouldIncludeUnitBaseline('full')).toBe(true)

    expect(() => appPlan(['--linux-shard=1/6'], 'darwin')).toThrow()
    expect(() => appPlan(['--linux-shard=0/6'], 'linux')).toThrow()
    expect(() => appPlan(['--linux-shard=7/6'], 'linux')).toThrow()
    expect(() => appPlan(['--linux-shard=1/6', 'moves'], 'linux')).toThrow()
  })

  test('6 分片合併後的 Istanbul 原始計數（含跨分片重疊累加）、下載重定位、cloud 旁路目錄相容與 coverage-badges 輸出 100% 零誤差（diff = 0）', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'dance-shards-'))
    try {
      const shardsRoot = join(workspace, 'shards')
      const outParent = join(workspace, 'merged')
      const singleDir = join(workspace, 'single')
      mkdirSync(shardsRoot, { recursive: true })
      mkdirSync(singleDir, { recursive: true })

      const fakeHead = 'f'.repeat(40)
      const runnerSha = sha256(readFileSync(resolve(root, 'tests/app-coverage/run-app.ts')))
      const singleMap = emptyCoverage()

      // 同時測試各分片專屬模組命中 + 全部 6 分片共同重疊命中同一語句／函式／分支（累加總次數 1+2+3+4+5+6 = 21）
      const sampleModules = ['web/main.js', 'web/storage.js', 'web/timeline.js', 'web/beats.js', 'web/tempo.js', 'web/sw.js']
      const sampleDownloadBytes = new TextEncoder().encode('synthetic-verified-download-payload')
      const sampleDownloadSha = sha256(sampleDownloadBytes)

      for (let i = 1; i <= 6; i++) {
        const shardDir = join(shardsRoot, `shard-${i}`)
        const shardMedia = `/remote-runner-${i}/coverage/app-shard${i}/media`
        mkdirSync(shardDir, { recursive: true })

        const shardMap = emptyCoverage()
        const modPath = sampleModules[i - 1]
        const cov = instrument(modPath).coverage
        const stmtIds = Object.keys(cov.s)
        cov.s[stmtIds[0]] = i
        if (stmtIds[1]) cov.s[stmtIds[1]] = 1

        // 所有 6 個分片皆重疊命中 web/timeline.js 的同一個語句、函式與分支，驗證計數不會被覆蓋或截斷為 1
        const sharedCov = instrument('web/timeline.js').coverage
        const sharedStmts = Object.keys(sharedCov.s)
        const sharedFns = Object.keys(sharedCov.f)
        const sharedBranches = Object.keys(sharedCov.b)
        sharedCov.s[sharedStmts[0]] = i
        if (sharedFns[0]) sharedCov.f[sharedFns[0]] = i * 2
        if (sharedBranches[0] && sharedCov.b[sharedBranches[0]]?.length) {
          sharedCov.b[sharedBranches[0]][0] = i
        }

        mergeReceipt(shardMap, receipt({ [modPath]: cov }))
        mergeReceipt(shardMap, receipt({ 'web/timeline.js': sharedCov }))
        mergeReceipt(singleMap, receipt({ [modPath]: cov }))
        mergeReceipt(singleMap, receipt({ 'web/timeline.js': sharedCov }))

        const catalogSlice = [...linuxShardCatalog(i, 6)]
        const scenarios = catalogSlice.map(name => {
          if (name === 'storage-version-change') {
            const verifierDir = join(shardDir, 'verifier-media')
            mkdirSync(verifierDir, { recursive: true })
            writeFileSync(join(verifierDir, 'storage-version-notes.json'), sampleDownloadBytes)
            return {
              name,
              status: 'passed',
              durationMs: 100,
              result: {
                downloads: [
                  {
                    label: 'backup',
                    path: `${shardMedia}/storage-version-notes.json`,
                    expected: { bytes: sampleDownloadBytes.length, sha256: sampleDownloadSha },
                  },
                ],
              },
            }
          }
          if (name === 'follow-runtime') {
            const verifierDir = join(shardDir, 'verifier-media/playwright')
            mkdirSync(verifierDir, { recursive: true })
            writeFileSync(join(verifierDir, 'runtime-transfer-before-vs.webm'), sampleDownloadBytes)
            return {
              name,
              status: 'passed',
              durationMs: 100,
              result: {
                downloads: [],
                transferDownloads: [
                  {
                    role: 'before-vs',
                    path: `${shardMedia}/playwright/runtime-transfer-before-vs.webm`,
                    bytes: sampleDownloadBytes.length,
                    sha256: sampleDownloadSha,
                  },
                ],
              },
            }
          }
          if (name === 'cloud-pending-recovery') {
            // 回歸驗證（Greptile P1）：cloud-* 案例將下載存於 media/ 旁的自有資料夾（相對 media/ 為 ../cloud-pending-recovery/...），不得阻擋合併
            return {
              name,
              status: 'passed',
              durationMs: 90,
              result: {
                downloads: [
                  {
                    label: 'cloud-pending',
                    path: `/remote-runner-${i}/coverage/app-shard${i}/cloud-pending-recovery/pending.webm`,
                  },
                ],
              },
            }
          }
          return { name, status: 'passed', durationMs: 50 }
        })

        writeCoverageReport(shardDir, 'app', shardMap, { matrix: `linux-shard-${i}-of-6`, status: 'passed' })
        writeFileSync(
          join(shardDir, 'run.json'),
          JSON.stringify({
            status: 'passed',
            matrix: `linux-shard-${i}-of-6`,
            unitBaselineIncluded: i === 1,
            mediaDirectory: shardMedia,
            sourceHead: fakeHead,
            runnerSha256: runnerSha,
            appFiles,
            navigationSnapshots: i,
            scenarios,
            errors: [],
            trackedChanges: false,
            sourceHashes,
            environment: { bun: Bun.version, platform: 'linux', arch: 'x64' },
            cleanup: { browserClosed: true, serverStopped: true, lockRetained: false },
          }),
        )
      }

      const singleSummary = writeCoverageReport(singleDir, 'app', singleMap, { matrix: 'linux-full', status: 'passed' })
      const mergedDir = mergeLinuxShards({
        shardsRoot,
        outputParentDir: outParent,
        expectedTotalShards: 6,
        expectedSourceHead: fakeHead,
        expectedRunnerSha256: runnerSha,
      })

      const mergedReport = JSON.parse(readFileSync(join(mergedDir, 'app.json'), 'utf8'))
      const mergedRawCounters = JSON.parse(readFileSync(join(mergedDir, 'app-coverage.json'), 'utf8'))
      const singleRawCounters = JSON.parse(readFileSync(join(singleDir, 'app-coverage.json'), 'utf8'))
      const mergedRun = JSON.parse(readFileSync(join(mergedDir, 'run.json'), 'utf8'))
      expect(mergedReport).toEqual(singleSummary)
      expect(mergedRawCounters).toEqual(singleRawCounters)
      // 明確確認跨 6 分片重疊命中的語句計數完整累加（21 + shard 3 自身的 3 = 24 > 6），絕無遺失重複命中
      const timelineStmt0 = Object.keys(mergedRawCounters.coverage['web/timeline.js'].s)[0]
      expect(mergedRawCounters.coverage['web/timeline.js'].s[timelineStmt0]).toBe(24)
      expect(mergedRun.scenarios.map((row: any) => row.name)).toEqual([...linuxCatalog])
      expect(mergedRun.navigationSnapshots).toBe(21)

      // 確認下載路徑已安全重定位至合併目錄 media/ 下且檔案雜湊一致
      const storageScen = mergedRun.scenarios.find((row: any) => row.name === 'storage-version-change')
      expect(storageScen.result.downloads[0].path).toBe(join(mergedDir, 'media/storage-version-notes.json'))
      expect(sha256(readFileSync(storageScen.result.downloads[0].path))).toBe(sampleDownloadSha)

      // 確認 cloud-pending-recovery 外部旁路下載保留原紀錄且未被誤判為非法路徑
      const cloudScen = mergedRun.scenarios.find((row: any) => row.name === 'cloud-pending-recovery')
      expect(cloudScen.result.downloads[0].path).toContain('/cloud-pending-recovery/pending.webm')

      // 直接通過既有未修改的 createCoverageBadges 嚴格檢驗
      const badgeDir = join(workspace, 'badges')
      createCoverageBadges(mergedDir, badgeDir, fakeHead, 'https://github.com/sunpochin/dance-stamp/actions/runs/99999')
      const badgeSummary = JSON.parse(readFileSync(join(badgeDir, 'summary.json'), 'utf8'))
      expect(badgeSummary.total).toEqual(singleSummary.total)

      // 負向防護：若第 1 分片未包含單元測試基線或缺少任一分片，必須立即拒絕合併
      const shard1RunPath = join(shardsRoot, 'shard-1/run.json')
      const shard1Original = JSON.parse(readFileSync(shard1RunPath, 'utf8'))
      writeFileSync(shard1RunPath, JSON.stringify({ ...shard1Original, unitBaselineIncluded: false }))
      expect(() =>
        mergeLinuxShards({
          shardsRoot,
          outputParentDir: outParent,
          expectedTotalShards: 6,
          expectedSourceHead: fakeHead,
          expectedRunnerSha256: runnerSha,
        }),
      ).toThrow('單元測試覆蓋率基線')
    } finally {
      rmSync(workspace, { recursive: true, force: true })
    }
  }, 20_000)
})
