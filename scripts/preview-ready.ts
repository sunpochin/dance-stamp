/* 檔案用途：一鍵執行部署前自動化檢核，並在通過後啟動本機預覽或印出安全預覽指令。所在層：開發與預覽工具入口。主要關聯：previewReadiness.ts、serve-web.ts。 */
import { resolve } from 'node:path'
import { auditPreviewDist, formatPreviewReport } from './previewReadiness'

const root = resolve(import.meta.dir, '..')
const distDir = resolve(root, 'dist/web')

interface CliOptions {
  serve: boolean
  json: boolean
  printDeployCmd: boolean
  port: number
}

function parseArgs(argv: string[]): CliOptions {
  let serve = false
  let json = false
  let printDeployCmd = false
  let port = Number(process.env.DANCE_STAMP_PORT ?? 4174)
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--check') continue
    if (arg === '--serve') { serve = true; continue }
    if (arg === '--json') { json = true; continue }
    if (arg === '--print-deploy-cmd') { printDeployCmd = true; continue }
    if (arg === '--port') {
      const rawPort = argv[++i]
      port = Number(rawPort)
      if (!rawPort || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('請指定 1–65535 的合法連接埠。')
      }
      continue
    }
    // 嚴格拒絕未知參數與部署指令，防止本工具被誤當成正式發布入口。
    throw new Error(`不支援的參數：${arg}（本工具不執行正式部署，僅支援 --check、--serve、--port、--json、--print-deploy-cmd）`)
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('請指定 1–65535 的合法連接埠。')
  }
  if (serve && json) throw new Error('--serve 不可與 --json 同時使用。')
  return { serve, json, printDeployCmd, port }
}

export function safeBranchAlias(rawOverride?: string): string {
  const raw = rawOverride !== undefined
    ? rawOverride.trim()
    : (() => {
        const result = Bun.spawnSync(['git', 'branch', '--show-current'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
        return result.exitCode === 0 ? result.stdout.toString().trim() : ''
      })()
  // Cloudflare Workers --preview-alias 必須以小寫英文字母開頭，且限制長度避免超出 DNS 子網域標籤上限。
  const normalized = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const prefixed = /^[0-9]/.test(normalized) ? `pr-${normalized}` : normalized
  const slug = prefixed.slice(0, 36).replace(/^-+|-+$/g, '')
  return slug || 'preview-check'
}

function printPreviewCommands(alias: string): void {
  console.log([
    '',
    '安全預覽指令（須取得明確授權後由維護者手動執行；本腳本不會上傳或部署）：',
    '  1. 本機乾跑設定檢查：npx wrangler versions upload --dry-run',
    `  2. 建立 PR 預覽網址：npx wrangler versions upload --preview-alias ${alias}`,
    '  3. 切勿使用 `wrangler deploy` 代替預覽，以免覆寫正式環境。',
    '  4. 在 Cloudflare 控制台確認 Web Analytics 維持關閉，避免注入第三方追蹤腳本。',
    '  5. 取得 HTTPS 預覽網址後，依 docs/DEVICE_PREVIEW_CHECKLIST.md 執行 iPhone／Android 體檢。',
  ].join('\n'))
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  const report = auditPreviewDist(distDir, { root })
  if (options.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(formatPreviewReport(report))
  }
  if (!report.ok) {
    process.exitCode = 1
    return
  }
  if (options.printDeployCmd && !options.json) {
    printPreviewCommands(safeBranchAlias())
  }
  if (!options.serve) return

  // 通過全部部署前檢核才啟動本機靜態預覽，避免把壞產物或漏標頭的頁面交給人工體檢。
  const server = Bun.spawn([process.execPath, '--no-env-file', resolve(root, 'scripts/serve-web.ts'), String(options.port)], {
    cwd: root,
    env: { ...process.env, DANCE_STAMP_HOST: '127.0.0.1', DANCE_STAMP_PORT: String(options.port) },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const stop = () => { server.kill('SIGTERM') }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  process.exitCode = await server.exited
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : '預覽檢核發生未知錯誤。')
    process.exitCode = 1
  })
}
