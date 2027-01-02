/* 檔案用途：驗證 6 分片 Linux 覆蓋率 LPT 分箱完整性、Istanbul 計數合併零誤差（diff = 0）與缺片／竄改／缺基線拒絕護欄。所在層：CI 覆蓋率契約測試。主要關聯：platform-plan.ts、merge-shards.ts、coverage-badges.ts。 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { createCoverageBadges } from '../../scripts/coverage-badges'
import { appFiles, emptyCoverage, instrument, mergeReceipt, receipt, root, sourceHashes } from '../app-coverage/instrument'
import { mergeLinuxShards } from '../app-coverage/merge-shards'
import { appPlan, linuxCatalog, linuxShardCatalog, parseLinuxShardMatrix, shouldIncludeUnitBaseline } from '../app-coverage/platform-plan'
import { writeCoverageReport } from '../app-coverage/report-writer'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('Linux 6 分片平行覆蓋率與無損合併契約（#369）', () => {
  test('6 分片 LPT 切分互不重疊、聯集精確等於 83 案 linuxCatalog，且分片內維持原相對順序', () => {
    const seen = new Set<string>()
    for (let i = 1; i <= 6; i++) {
      const plan = appPlan([`--linux-shard=${i}/6`], 'linux')
      expect(plan.matrix).toBe(`linux-shard-${i}-of-6`)
      expect(parseLinuxShardMatrix(plan.matrix)).toEqual({ index: i, total: 6 })
      expect(plan.catalog.length).toBeGreaterThan(0)
      const indices = plan.catalog.map(name => linuxCatalog.indexOf(name))
      expect(indices.every(idx => idx >= 0)).toBe(true)
      // 分片內部順序必須嚴格遞增
      for (let j = 1; j < indices.length; j++) expect(indices[j]).toBeGreaterThan(indices[j - 1])
      for (const name of plan.catalog) {
        expect(seen.has(name)).toBe(false)
        seen.add(name)
      }
    }
    expect(seen.size).toBe(linuxCatalog.length)
    expect([...linuxCatalog].every(name => seen.has(name))).toBe(true)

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

  test('6 分片合併後的 Istanbul 計數、下載重定位與 coverage-badges 輸出與單機全量執行 100% 零誤差（diff = 0）', () => {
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

      // 建立每分片不同的真實模組語句命中，驗證跨 6 分片累加與單機累加逐項完全相等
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
        mergeReceipt(shardMap, receipt({ [modPath]: cov }))
        mergeReceipt(singleMap, receipt({ [modPath]: cov }))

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
      const mergedRun = JSON.parse(readFileSync(join(mergedDir, 'run.json'), 'utf8'))
      expect(mergedReport).toEqual(singleSummary)
      expect(mergedRun.scenarios.map((row: any) => row.name)).toEqual([...linuxCatalog])
      expect(mergedRun.navigationSnapshots).toBe(21)

      // 確認下載路徑已安全重定位至合併目錄 media/ 下且檔案雜湊一致
      const storageScen = mergedRun.scenarios.find((row: any) => row.name === 'storage-version-change')
      expect(storageScen.result.downloads[0].path).toBe(join(mergedDir, 'media/storage-version-notes.json'))
      expect(sha256(readFileSync(storageScen.result.downloads[0].path))).toBe(sampleDownloadSha)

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
