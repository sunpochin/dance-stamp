/*
檔案用途：從已審查的上游 reviewlatch commit 同步固定版純函式核心與共用 PR CLI，維持新 clone 自足。
所在層：開發期同步工具；主要關聯：vendor/reviewlatch、docs/ai/harness-import.json、scripts/check-harness.ts。
*/
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const files = [
  'LICENSE',
  'NOTICE.md',
  'package.json',
  'src/bin.ts',
  'src/checks.ts',
  'src/cli.ts',
  'src/gate.ts',
  'src/github.ts',
  'src/history.ts',
  'src/index.ts',
  'src/messages.ts',
  'src/model.ts',
  'src/policy.ts',
  'src/readiness.ts',
]

// 同步至 v1 後清除上游已移除的舊檔，避免殘留失效的寫入／純文字解析模組。
const removedFiles = [
  'src/delivery.ts',
  'src/i18n.ts',
  'src/review-loop.ts',
  'src/review-post.ts',
  'src/threads-write.ts',
]

const root = resolve(import.meta.dir, '..')
const destination = resolve(root, 'vendor/reviewlatch')

const [checkout, commit, ...extra] = process.argv.slice(2)
if (!checkout || !commit || extra.length || !/^[a-f0-9]{40}$/.test(commit)) {
  throw new Error('usage: bun run reviewlatch:sync <trusted-upstream-checkout> <full-commit-sha>')
}

const git = (args: string[]) => execFileSync('git', ['-C', resolve(checkout), ...args], { encoding: 'utf8' })
if (git(['rev-parse', `${commit}^{commit}`]).trim() !== commit) throw new Error('source must be the exact commit')

const contents = files.map(path => ({ path, text: git(['show', `${commit}:${path}`]) }))
const pkg = JSON.parse(contents.find(file => file.path === 'package.json')!.text)
if (pkg.name !== 'reviewlatch' || typeof pkg.version !== 'string') throw new Error('unexpected upstream package')

for (const rel of removedFiles) {
  const target = resolve(destination, rel)
  if (existsSync(target)) rmSync(target)
}

const hashes: Record<string, string> = {}
for (const { path, text } of contents) {
  mkdirSync(dirname(resolve(destination, path)), { recursive: true })
  writeFileSync(resolve(destination, path), text)
  hashes[path] = createHash('sha256').update(text).digest('hex')
}

const manifestText = JSON.stringify({
  repository: 'https://github.com/sunpochin/reviewlatch',
  commit,
  version: pkg.version,
  files: hashes,
}, null, 2) + '\n'
writeFileSync(resolve(destination, 'manifest.json'), manifestText)

// 同步更新 docs/ai/harness-import.json 內 vendor/reviewlatch/* 的固定指紋，確保 check-harness 與新 clone 一致。
const importManifestPath = resolve(root, 'docs/ai/harness-import.json')
const importManifest = JSON.parse(readFileSync(importManifestPath, 'utf8')) as {
  schemaVersion: number
  sourceNotice: string
  commit: string
  date: string
  adaptedOn: string
  files: Array<Record<string, unknown>>
}
const keptEntries = importManifest.files.filter(entry => !String(entry.destination).startsWith('vendor/reviewlatch/'))
const reviewlatchEntries = [...files, 'manifest.json'].map(rel => {
  const dest = `vendor/reviewlatch/${rel}`
  const text = rel === 'manifest.json' ? manifestText : contents.find(c => c.path === rel)!.text
  return {
    source: dest,
    destination: dest,
    sha256: createHash('sha256').update(text).digest('hex'),
    treatment: 'active-copy',
    distribution: 'public',
  }
})
importManifest.files = [...keptEntries, ...reviewlatchEntries]
writeFileSync(importManifestPath, JSON.stringify(importManifest, null, 2) + '\n')

console.log(`ReviewLatch ${pkg.version} @ ${commit}: synchronized ${files.length} files`)
