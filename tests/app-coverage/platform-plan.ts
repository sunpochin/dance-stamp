/* 用途：同一份原App順序、平台完整案例契約與6分片LPT確定性負載均衡計畫，防移平台或平行分片後漏案假綠；所在層：測試入口；關聯：run-app、merge-shards、兩下載驗證器、coverage-badges。 */
import assert from 'node:assert/strict'
import { metadataStopCases } from '../browser/metadata-stop.js'
const catalog = ['coverage-navigation', 'storage', 'storage-boundaries', 'storage-startup-failure', 'markers', 'moves', 'beats', 'share', 'vs-share', 'vs-live-delete', 'vs-save-tail-stop-complete', 'vs-save-tail-native-reject', 'vs-save-tail-unknown-abort', 'vs-save-tail-unknown-complete', 'deletion', 'existing-comparison', 'comparison-overlay', 'comparison-overlay-layout', 'video-roles', 'self-failure', 'comparison-recovery', 'comparison-save-failure', 'review-recovery', 'take-open-failure', 'export-failure', 'comparison-capture-fallback', 'webkit-audio-branch', 'capture', 'capture-success', 'capture-integrity', 'camera-policy-denial', 'camera-preview-cancel', 'edges', 'relink', 'backup-conflicts', 'backup-recovery', 'backup-keyboard', 'storage-recovery-title', 'storage-recovery-import', 'comparison-keyboard', 'moves-storage', 'move-draft', 'practice-range-change', 'practice-fallback', 'practice-natural-end', 'practice-native-decode', 'practice-native-audio', 'practice-native-ended', 'offline-storage', 'offline-cache-failure', 'offline-multi-tab']
// 恢復守門沿原函式接入，不改前51條順序，保留既有鍵盤故障的前置環境。
// 匯出暖機中的停止須沿既有回歸執行，恢復片段或保存尾段不能代替這條生命週期。
catalog.push('recovery-frame-guard', ...metadataStopCases.map((kind: string) => 'metadata-stop-' + kind), 'export-ready')
// 四條既有恢復回歸接在原63條之後，保留鍵盤與取消案例的原前置順序。
catalog.push('overlay-export')
catalog.push('recovery-offline-timeout', 'recovery-inventory-read', 'recovery-unknown-media', 'recovery-draft-navigation')
// 錄影供聲與匯出供聲生命週期不同；追加於原媒體案例之後，不能改變原鍵盤案例的前置順序。
catalog.push('webkit-capture-branch')
// 已開舊頁收到升版通知與啟動前已有新庫不同；另接在供聲案例後，保留原生關閉／重開路徑。
catalog.push('storage-version-change')

// 秒數尺另接在既有流程之後，保留原本媒體與恢復案例的相對順序。
catalog.push('source-time-rulers')

// 簡化介面獨立追加，原有比較／疊影及恢復順序不變。
catalog.push('simplified-comparison')
// 新的試看框走真正預設介面，接在原案例之後以保留既有前置順序。
catalog.push('adjusted-side-preview')
// 跟隨分析使用真正的本機模型，與合成匯出共用相同資源政策。
catalog.push('person-follow')
// 單側結果與原本 VS 分開驗，確保各自的原片聲音與真正下載都存在。
catalog.push('follow-results')
// 計時只驗數字與保全；CI 機器速度不當成效能門檻或最佳化證據。
catalog.push('follow-performance')
// Chrome 元素供聲不能替 Safari 的有界 AAC 供聲背書；重用完整單側結果案例並保留原76條順序。
catalog.push('webkit-follow-results')
// 相容回退追加在原77案之後；阻擋 SW 僅為讓受控網路故障確實到達模型載入。
catalog.push('follow-runtime')
// 雲端 UI 也必須進同一個來源分母；重用原合成供應商流程，保留前78案順序。
catalog.push('cloud-integration')
// 獨立工具仍是產品的一部分，沿用原生分析／工作台保全回歸追加在原79案之後。
catalog.push('metronome-integration')
// 保存成功不代表中斷工作可恢復；公開待傳流程追加在原80案後，不改既有順序。
catalog.push('cloud-pending-recovery')
// 斷開授權與刪檔不同；公開合成probe／同位置重連保全放在第82案。
catalog.push('cloud-probe-reconnect')
// 分享失敗只能待確認；新頁恢復與停止失敗保全追加第83案，不取代原成功分享。
catalog.push('cloud-share-recovery')
catalog.push('explicit-pts-owner')
// 自動對拍沿用預設簡化介面與真實雙片音軌解碼，追加於清單末尾以保留前84案前置順序。
catalog.push('audio-sync')

export const fullCatalog = Object.freeze(catalog)
export const macPtsCatalog = Object.freeze(['webkit-audio-branch', 'explicit-pts-owner', 'webkit-capture-branch'])
// 成功AAC成檔三案移至有實際能力的Mac必跑；Linux拒絕案是真false驗證，不是成功案的skip。
export const linuxCatalog = Object.freeze([...fullCatalog.filter(name => !macPtsCatalog.includes(name)), 'native-aac-refusal'])

// 依 GitHub Actions Linux 實測耗時（Run 53244083411）建立確定性 LPT 分箱權重；未特別列出的新案例預設 6,000ms，
// 確保未來新增至 linuxCatalog 的任何案例都會自動分入最輕分片，零手動維護且絕不漏案。
const UNIT_BASELINE_WEIGHT_MS = 145_000
const DEFAULT_SCENARIO_WEIGHT_MS = 6_000
const LINUX_SCENARIO_WEIGHT_MS: Readonly<Record<string, number>> = Object.freeze({
  'follow-runtime': 92_600,
  'capture': 64_800,
  'capture-integrity': 52_200,
  'recovery-frame-guard': 48_700,
  'practice-native-decode': 35_900,
  'follow-performance': 35_800,
  'metronome-integration': 30_900,
  'overlay-export': 30_000,
  'deletion': 29_000,
  'camera-preview-cancel': 25_100,
  'person-follow': 23_500,
  'webkit-follow-results': 22_000,
  'follow-results': 21_000,
  'practice-native-ended': 20_500,
  'simplified-comparison': 19_500,
  'practice-native-audio': 18_500,
  'storage-version-change': 17_500,
  'offline-multi-tab': 16_500,
  'audio-sync': 16_000,
  'capture-success': 15_500,
  'cloud-integration': 15_000,
  'cloud-share-recovery': 14_500,
  'cloud-pending-recovery': 14_000,
  'cloud-probe-reconnect': 13_500,
  'existing-comparison': 13_000,
  'adjusted-side-preview': 12_500,
  'moves': 12_000,
  'offline-storage': 11_500,
})

// 僅這兩條案例的下載成檔會由離站解碼驗證器（verify-storage-version-downloads / verify-follow-runtime-downloads）在 media/ 下重驗；
// 單一常數供 run-app.ts 與 merge-shards.ts 共用，避免將 cloud-* 等位於 media/ 外的自有目錄下載誤納入重定位。
export const VERIFIER_DOWNLOAD_SCENARIOS: ReadonlySet<string> = new Set([
  'storage-version-change',
  'follow-runtime',
])

// 跨案例共享磁碟產物的必綁群組（前置案例產出 JSON／MP4 供後置恢復案例讀取），必須分入同一分片並維持原順序：
// 1. existing-comparison 產出 media-probe/existing-backup.json → comparison-recovery 讀取還原
// 2. backup-conflicts 產出 media-probe/backup12-original.json 與 backup12-generated-vs.mp4 → backup-recovery 讀取還原
export const LINUX_CO_LOCATED_GROUPS: ReadonlyArray<readonly string[]> = Object.freeze([
  Object.freeze(['existing-comparison', 'comparison-recovery']),
  Object.freeze(['backup-conflicts', 'backup-recovery']),
])

interface LinuxPackingUnit {
  readonly orders: readonly number[]
  readonly firstOrder: number
  readonly weight: number
}

const linuxPackingUnits: readonly LinuxPackingUnit[] = (() => {
  const indexByName = new Map<string, number>(linuxCatalog.map((name, idx) => [name, idx]))
  const groupedOrders = new Set<number>()
  const units: LinuxPackingUnit[] = []

  for (const group of LINUX_CO_LOCATED_GROUPS) {
    const orders = group.map(name => {
      const idx = indexByName.get(name)
      assert(idx !== undefined, `LINUX_CO_LOCATED_GROUPS 包含未知案例：${name}`)
      assert(!groupedOrders.has(idx), `LINUX_CO_LOCATED_GROUPS 重複綁定案例：${name}`)
      groupedOrders.add(idx)
      return idx
    })
    for (let i = 1; i < orders.length; i++) {
      assert(orders[i] > orders[i - 1], `同分片綁定群組順序必須符合 linuxCatalog 前後置關係：${group.join(' -> ')}`)
    }
    const weight = group.reduce((sum, name) => sum + (LINUX_SCENARIO_WEIGHT_MS[name] ?? DEFAULT_SCENARIO_WEIGHT_MS), 0)
    units.push(Object.freeze({ orders: Object.freeze(orders), firstOrder: orders[0], weight }))
  }

  for (let order = 0; order < linuxCatalog.length; order++) {
    if (groupedOrders.has(order)) continue
    const name = linuxCatalog[order]
    units.push(
      Object.freeze({
        orders: Object.freeze([order]),
        firstOrder: order,
        weight: LINUX_SCENARIO_WEIGHT_MS[name] ?? DEFAULT_SCENARIO_WEIGHT_MS,
      }),
    )
  }

  return Object.freeze(units)
})()

export const maxLinuxShards = linuxPackingUnits.length

export function parseLinuxShardMatrix(matrix: string): { index: number; total: number } | null {
  const match = /^linux-shard-(\d+)-of-(\d+)$/.exec(matrix)
  if (!match) return null
  const index = Number(match[1]), total = Number(match[2])
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || total < 1 || total > maxLinuxShards || index < 1 || index > total) {
    return null
  }
  return { index, total }
}

export function linuxShardCatalog(shardIndex: number, shardTotal: number): readonly string[] {
  assert(
    Number.isSafeInteger(shardIndex) &&
      Number.isSafeInteger(shardTotal) &&
      shardTotal >= 1 &&
      shardTotal <= maxLinuxShards &&
      shardIndex >= 1 &&
      shardIndex <= shardTotal,
    `無效的 Linux 分片參數：${shardIndex}/${shardTotal}`,
  )
  // Shard 1 負責執行一次同來源 Istanbul unit-preload 單元基線，預先計入其耗時讓 6 個分片同時收尾。
  const loads = Array.from({ length: shardTotal }, (_, idx) => (idx === 0 && shardTotal > 1 ? UNIT_BASELINE_WEIGHT_MS : 0))
  const buckets: number[][] = Array.from({ length: shardTotal }, () => [])
  const sortedUnits = [...linuxPackingUnits].sort((a, b) => b.weight - a.weight || a.firstOrder - b.firstOrder)
  for (const unit of sortedUnits) {
    let best = 0
    for (let i = 1; i < shardTotal; i++) {
      if (loads[i] < loads[best]) best = i
    }
    buckets[best].push(...unit.orders)
    loads[best] += unit.weight
  }
  // 分片內部仍按原 linuxCatalog 相對順序遞增執行，確保前置產檔先於後置還原執行。
  return Object.freeze(buckets[shardIndex - 1].sort((a, b) => a - b).map(order => linuxCatalog[order]))
}

// Mac 必要三案不合併計數至 Linux badge（見 verify-platform-run.ts）；Linux 分片 2..N 由分片 1 提供同來源單元基線，避免重複跑 4~8 遍單測。
export function shouldIncludeUnitBaseline(matrix: string): boolean {
  if (matrix === 'mac-pts-selected') return false
  const shard = parseLinuxShardMatrix(matrix)
  if (shard) return shard.index === 1
  return true
}

export function expectedCatalog(matrix: string): readonly string[] {
  if (matrix === 'full') return fullCatalog
  if (matrix === 'linux-full') return linuxCatalog
  if (matrix === 'mac-pts-selected') return macPtsCatalog
  const shard = parseLinuxShardMatrix(matrix)
  if (shard) return linuxShardCatalog(shard.index, shard.total)
  throw Error('不是完整平台計畫：' + matrix)
}
export function assertCompleteRun(run: any, allowed = ['full', 'linux-full', 'mac-pts-selected']) {
  assert(allowed.includes(run.matrix), '不接受此平台／局部收據')
  const expected = expectedCatalog(run.matrix)
  assert.equal(run.status, 'passed', '平台量測失敗')
  assert.deepEqual(run.scenarios.map((row: any) => row.name), expected, '案例名稱／順序／數量不完整')
  assert.equal(new Set(expected).size, expected.length, '案例重複')
  assert(run.scenarios.every((row: any) => row.status === 'passed'), '平台案例未全通過')
  if (run.matrix === 'linux-full' || parseLinuxShardMatrix(run.matrix)) assert.equal(run.environment.platform, 'linux', '不是Linux執行')
  if (run.matrix === 'mac-pts-selected') assert.equal(run.environment.platform, 'darwin', '不是Mac執行')
}

// 無參數的開發入口也必須選當前平台，不讓Linux默跑已知缺原生AAC的成功案。
export function appPlan(args: string[], platform: string) {
  const linux = args.includes('--linux-platform'), mac = args.includes('--mac-pts-platform')
  let shardSpec: string | undefined
  const remaining: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--linux-platform' || arg === '--mac-pts-platform') continue
    if (arg === '--linux-shard') {
      assert(!shardSpec && args[i + 1], '請提供唯一 --linux-shard i/N')
      shardSpec = args[++i]
      continue
    }
    if (arg.startsWith('--linux-shard=')) {
      assert(!shardSpec, '請提供唯一 --linux-shard=i/N')
      shardSpec = arg.slice('--linux-shard='.length)
      continue
    }
    remaining.push(arg)
  }
  assert(!(linux && mac) && !(shardSpec && (linux || mac)), '只選一個平台計畫')
  assert(!linux || (platform === 'linux' && !remaining.length), 'Linux完整計畫不接受局部或其它平台')
  assert(!mac || (platform === 'darwin' && !remaining.length), 'Mac PTS計畫不接受局部或其它平台')
  if (shardSpec !== undefined) {
    assert(platform === 'linux' && !remaining.length, 'Linux分片計畫僅限Linux且不接受額外局部案例')
    const match = /^(\d+)\/(\d+)$/.exec(shardSpec)
    assert(match, `無效的分片格式：${shardSpec}`)
    const index = Number(match[1]), total = Number(match[2])
    const catalogSlice = linuxShardCatalog(index, total)
    return { matrix: `linux-shard-${index}-of-${total}`, catalog: [...catalogSlice] }
  }
  const matrix = mac ? 'mac-pts-selected' : linux || (!remaining.length && platform === 'linux') ? 'linux-full' : remaining.length ? 'selected' : 'full'
  return { matrix, catalog: matrix === 'selected' ? remaining : [...expectedCatalog(matrix)] }
}
export function assertDownloadRunPlan(run: any, explicitlySpecified: boolean) {
  // 手動指定局部收據原本合法；其來源／下載目標／bytes／cleanup仍由原verifier逐項嚴驗，不能進badge。
  if (explicitlySpecified && run.matrix === 'selected') return
  assertCompleteRun(run, ['full', 'linux-full'])
}
