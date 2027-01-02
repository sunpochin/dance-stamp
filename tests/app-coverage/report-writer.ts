/* 檔案用途：統一輸出單機與多分片合併後的 App Istanbul 覆蓋率摘要、原始計數收據與離線 HTML 報表。所在層：測試覆蓋率共用報表器。主要關聯：run-app.ts、merge-shards.ts、coverage-badges.ts。 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { createCoverageMap } from 'istanbul-lib-coverage'
import { appFiles, receipt, root } from './instrument'

export function writeCoverageReport(
  directory: string,
  name: string,
  map: ReturnType<typeof createCoverageMap>,
  meta: { matrix: string; status: string },
) {
  const files = Object.fromEntries(map.files().sort().map(path => {
    const coverage = map.fileCoverageFor(path)
    return [
      path,
      {
        ...coverage.toSummary().toJSON(),
        uncoveredLines: Object.entries(coverage.getLineCoverage()).filter(([, hits]) => hits === 0).map(([line]) => Number(line)),
        uncoveredFunctions: Object.entries(coverage.f).filter(([, hits]) => hits === 0).map(([id]) => ({
          name: coverage.fnMap[id].name,
          line: coverage.fnMap[id].loc.start.line,
        })),
      },
    ]
  }))
  const summary = { total: map.getCoverageSummary().toJSON(), files }
  writeFileSync(resolve(directory, `${name}.json`), JSON.stringify(summary, null, 2))
  writeFileSync(resolve(directory, `${name}-coverage.json`), JSON.stringify(receipt(map.toJSON())))
  // 個別分片僅上傳 app-coverage.json 原始計數收據，最終完整 report.html 由 merge-shards 統一產出一次。
  if (name === 'app' && !meta.matrix.startsWith('linux-shard-')) {
    const escape = (text: string) => text.replace(/[&<>]/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[value]!)
    const rows =
      `<tr><th>整個 App（加總）</th>${['lines', 'functions', 'branches'].map(key => `<td>${(summary.total as any)[key].pct}%</td>`).join('')}</tr>` +
      Object.entries(files).map(([path, result]) => `<tr><th><a href="#${path}">${path}</a></th>${['lines', 'functions', 'branches'].map(key => `<td>${(result as any)[key].pct}%</td>`).join('')}</tr>`).join('')
    const details = Object.entries(files).map(([path, result]) => {
      const counts = map.fileCoverageFor(path).getLineCoverage()
      const lines = readFileSync(resolve(root, path), 'utf8')
        .split('\n')
        .map((text, index) => `<span class="${counts[index + 1] === undefined ? '' : counts[index + 1] > 0 ? 'covered' : 'missing'}"><b>${String(index + 1).padStart(4)}</b> ${escape(text)}</span>`)
        .join('\n')
      return `<details id="${path}"><summary>${path} — ${result.lines.pct}% lines</summary><pre>${lines}</pre></details>`
    }).join('')
    const planLabel = meta.matrix === 'linux-full'
      ? `Linux完整平台83案；AAC成功三案另由Mac必要工作驗證，不合併計數`
      : meta.matrix
    writeFileSync(
      resolve(directory, 'report.html'),
      `<!doctype html><meta charset="utf-8"><title>Dance Stamp App coverage</title><style>body{font:16px system-ui;max-width:1100px;margin:32px auto;padding:16px}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:10px;border-bottom:1px solid #ddd}details{margin:20px 0}pre{overflow:auto;font-size:12px;line-height:1.6}pre span{display:block}pre b{color:#666}.covered{background:#edf9ed}.missing{background:#ffe4e4}</style><h1>Dance Stamp App 覆蓋率</h1><p>計畫：${meta.matrix}（${planLabel}）。狀態：${meta.status}。${appFiles.length} 個產品 JS 模組全部列入分母；綠色已執行、紅色尚未執行。插樁合成測試不代表真機驗收。</p><table><tr><th>檔案</th><th>行數</th><th>函式</th><th>分支</th></tr>${rows}</table>${details}`,
    )
  }
  console.log(`${name}: lines ${summary.total.lines.pct}%, functions ${summary.total.functions.pct}%, branches ${summary.total.branches.pct}% (${map.files().length} App modules)`)
  return summary
}
