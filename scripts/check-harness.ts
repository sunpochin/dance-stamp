/*
檔案用途：只用本 repo 的追蹤內容檢查啟用入口、來源指紋與文件連結。
所在層：本機與 CI 共用品質入口。
主要關聯：docs/ai/harness-import.json、package.json、tests/unit/harness.test.ts。
*/
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readlinkSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const root = resolve(import.meta.dir, '..')
const errors: string[] = []
const read = (path: string) => readFileSync(resolve(root, path), 'utf8')
const check = (ok: boolean, message: string) => { if (!ok) errors.push(message) }

// --isolate 的語意取決於 runtime；先擋版本差異，避免測試互相污染卻誤判產品壞掉。
check(Bun.version === read('.bun-version').trim(), `請使用 Bun ${read('.bun-version').trim()}，目前 ${Bun.version}`)
// 只接受公開清單，避免有本機舊副本的人通過、新 clone 卻缺檔。
check(process.argv.length === 2, 'Harness 檢查不接受額外參數；只驗證本 repo 的公開清單')
const methods = JSON.parse(read('docs/ai/work-methods-lock.json'))
const manifests = [JSON.parse(read('docs/ai/harness-import.json')), methods]
const trackedResult = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
check(trackedResult.exitCode === 0, '無法確認 Git 追蹤內容')
const tracked = new Set(trackedResult.stdout.toString().split('\0'))
let checked = 0
for (const file of manifests.flatMap(manifest => manifest.files)) {
  check(file.distribution === 'public' && tracked.has(file.destination), `來源內容必須隨 Git 提供：${file.destination}`)
  checked += 1
  const path = resolve(root, file.destination)
  check(path.startsWith(`${root}/`), `非法匯入路徑：${file.destination}`)
  if (!path.startsWith(`${root}/`)) continue
  if (!existsSync(path)) { errors.push(`缺少匯入檔：${file.destination}`); continue }
  const digest = createHash('sha256').update(readFileSync(path)).digest('hex')
  // AWM 是已審固定副本，不能以改本地指紋取代上游修正；其他來源仍沿用各自的適配規則。
  check(digest === file.sha256, file.destination.startsWith('vendor/agent-work-methods/')
    ? `AWM 固定副本已改變，請回上游修正，再以升版 PR 採用已審版本（見 docs/agents/work-methods.md）：${file.destination}`
    : `來源副本已改變，請記錄適配與指紋：${file.destination}`)
}

// 只收完整固定副本；清單以外的追蹤檔也拒絕，避免更新時夾帶另一版內容。
const methodFiles = [...tracked].filter(path => path.startsWith('vendor/agent-work-methods/')).sort()
check(JSON.stringify(methodFiles) === JSON.stringify(methods.files.map((file: { destination: string }) => file.destination).sort()), '共用方法副本必須完整且沒有額外追蹤檔')
const methodNames = Object.keys(JSON.parse(read('vendor/agent-work-methods/provenance.json')).skills)
const methodAliases = methodNames.flatMap(skill => ['skills', '.agents/skills', '.codex/skills', '.claude/skills'].map(prefix => `${prefix}/${skill}`))
check(JSON.stringify(Object.keys(methods.aliases).sort()) === JSON.stringify([...methodAliases].sort()), '共用 skill 必須提供全部固定入口，不能增加跨目錄入口')
for (const alias of methodAliases) {
  const path = resolve(root, alias)
  const skill = alias.split('/').at(-1)!
  const target = alias.startsWith('skills/') ? `../vendor/agent-work-methods/skills/${skill}` : `../../skills/${skill}`
  check(methods.aliases[alias] === target, `共用 skill 清單入口漂移：${alias}`)
  check(tracked.has(alias) && lstatSync(path).isSymbolicLink() && readlinkSync(path) === target
    && realpathSync(path) === resolve(root, 'vendor/agent-work-methods/skills', skill), `共用 skill 入口漂移：${alias}`)
}

for (const path of ['CLAUDE.md', 'CODEX.md', 'GEMINI.md', '.cursor/rules/project.mdc', '.github/copilot-instructions.md']) {
  const content = read(path)
  check(content.includes('AGENTS.md'), `缺少規則入口：${path}`)
  check(content.split('\n').length <= 40, `轉接器過厚：${path}`)
}
for (const skill of readdirSync(resolve(root, 'skills'))) {
  for (const prefix of ['.agents/skills', '.codex/skills']) {
    check(read(`${prefix}/${skill}/SKILL.md`) === read(`skills/${skill}/SKILL.md`), `skill 入口漂移：${prefix}/${skill}`)
  }
}

// 只驗證本產品人工維護的文件；vendor 的原始授權與第三方說明另由封裝檢查。
function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(dir, entry.name)
    return entry.isDirectory() ? markdownFiles(path) : entry.name.endsWith('.md') ? [path] : []
  })
}
for (const path of [resolve(root, 'AGENTS.md'), ...(existsSync(resolve(root, 'ARCHITECTURE.md')) ? [resolve(root, 'ARCHITECTURE.md')] : []), resolve(root, 'README.md'), resolve(root, 'TECHNICAL.md'), ...markdownFiles(resolve(root, 'docs')), ...markdownFiles(resolve(root, 'skills'))]) {
  const content = readFileSync(path, 'utf8')
  for (const match of content.matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)) {
    const link = match[1].split('#')[0]
    if (!link || /^[a-z][a-z\d+.-]*:/i.test(link)) continue
    check(existsSync(resolve(dirname(path), decodeURIComponent(link))), `失效文件連結：${path.slice(root.length + 1)} → ${link}`)
  }
}
// 驗證 GitHub 實際執行的檔案，避免只檢查文件範本而漏掉正式設定的權限變更。
const workflow = Bun.YAML.parse(read('.github/workflows/harness-ci.yml')) as { permissions: Record<string, string> }
check(workflow.permissions?.contents === 'read' && Object.keys(workflow.permissions).length === 1, 'CI 只能讀取內容')
check(!read('.github/workflows/harness-ci.yml').includes('secrets.'), 'Harness CI 不需要秘密')
for (const path of ['.claude/settings.json', '.codex/hooks.json']) {
  const config = JSON.parse(read(path)) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } }
  const commands = config.hooks.PreToolUse.flatMap(group => group.hooks.map(hook => hook.command))
  check(commands.length === 1 && commands[0].includes('destructive-guard.sh'), `只啟用已驗證的防護：${path}`)
  check(!JSON.stringify(config).includes('vendor/'), `不可執行來源副本：${path}`)
}
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else console.log(`Harness 檢查通過：${checked} 個檔案指紋、入口與本地文件連結。產品／真機未驗證。`)
