/*
檔案用途：轉接本專案 reviewlatch.json 與 git remote 至共用 vendor/reviewlatch CLI。
所在層：開發期 CLI 轉接；主要關聯：vendor/reviewlatch/src/cli.ts、reviewlatch.json、package.json。
*/
import { resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const cliPath = resolve(root, 'vendor/reviewlatch/src/cli.ts')
const configPath = resolve(root, 'reviewlatch.json')

function detectRepoSlug(): string {
  const out = Bun.spawnSync(['git', 'remote', 'get-url', 'origin'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
  if (out.exitCode !== 0) throw new Error('無法從 git origin 取得 repository slug，請明確傳入 --repo OWNER/REPO')
  const raw = out.stdout.toString().trim()
  const match = raw.match(/github\.com[:/]([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+?)(?:\.git)?$/)
  if (!match) throw new Error(`不支援的遠端格式：${raw}`)
  return match[1]!
}

const argv = Bun.argv.slice(2)
const command = argv[0]
if (!command) {
  console.error('usage: bun --no-env-file scripts/pr-cli.ts <status|threads|merge|gate|review-post> [args...]')
  process.exit(2)
}

const forwardArgs = [...argv]
const hasRepo = forwardArgs.includes('--repo')
const hasConfig = forwardArgs.includes('--config')
const isThreadMutation = command === 'threads' && forwardArgs.some(arg => ['--resolve', '--reply-ids', '--reply', '--body-file'].includes(arg))

if (!hasRepo && command !== 'check') {
  forwardArgs.push('--repo', detectRepoSlug())
}
if (!hasConfig && command !== 'review-post' && !isThreadMutation) {
  forwardArgs.push('--config', configPath)
}

const proc = Bun.spawnSync([process.execPath, '--no-env-file', cliPath, ...forwardArgs], {
  cwd: root,
  stdio: ['inherit', 'inherit', 'inherit'],
})
process.exitCode = proc.exitCode
