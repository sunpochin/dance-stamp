/* 檔案用途：驗證新移植的 Git 安全邊界。所在層：工具測試。主要關聯：stagedSafety.ts、.githooks/pre-push。 */
import { describe, expect, test } from 'bun:test'
import { containsSecret, protectedPath } from '../../scripts/stagedSafety'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pinnedSkillAlias, publicProblems } from '../../scripts/publicSafety'

test('固定共用 skill 入口只接受對應的 repo 內實體目標', () => {
  for (const prefix of ['skills', '.agents/skills', '.codex/skills', '.claude/skills']) {
    expect(pinnedSkillAlias(`${prefix}/awm-onboarding`, 'vendor/agent-work-methods/skills/awm-onboarding')).toBe(true)
    expect(pinnedSkillAlias(`${prefix}/awm-onboarding`, 'vendor/agent-work-methods/skills/awm-debugging')).toBe(false)
    expect(pinnedSkillAlias(`${prefix}/awm-onboarding`, '../private/awm-onboarding')).toBe(false)
  }
  expect(pinnedSkillAlias('arbitrary/awm-onboarding', 'vendor/agent-work-methods/skills/awm-onboarding')).toBe(false)
})

test('公開檢查拒絕本機副本、個人識別與正式專案，保留合成範例', () => {
  // 以組合文字測試敏感格式，避免把真聯絡方式或實際專案寫進 fixture。
  expect(publicProblems('sample.md', 'person@' + 'mail.test')).toContain('non-example-email')
  expect(publicProblems('sample.md', '/Users/' + 'private-person/file')).toContain('personal-home-path')
  expect(publicProblems('sample.md', '09' + '1'.repeat(8))).toContain('phone-pattern')
  expect(publicProblems('sample.md', 'a'.repeat(20) + '.supabase.co')).toContain('hosted-project-reference')
  expect(publicProblems('vendor/legacy/source/AGENTS.md', '')).toContain('local-reference')
  expect(publicProblems('vendor/legacy/source-manifest.local.json', '')).toContain('local-reference')
  expect(publicProblems('vendor/harness/LICENSE', 'MIT License')).toEqual([])
  expect(publicProblems('sample.md', 'owner@example.com /Users/example/project')).toEqual([])
})

test('unit 入口使用明確路徑，不把 vendor 測試當成本產品測試', () => {
  // Bun 的裸字串是名稱 filter，會連 vendor 裡相同路徑都跑；./ 才表示目錄。
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(pkg.scripts['test:unit']).toBe('bun --no-env-file test --isolate ./tests/unit')
})

describe('提交保護', () => {
  test('拒絕環境檔、私鑰及私人媒體，允許明確合成素材', () => {
    for (const path of ['.env', '.env.local', 'nested/.env.production', 'cert.pem', 'keys/client.p12', 'private/lesson.MOV']) expect(protectedPath(path)).toBe(true)
    for (const path of ['README.md', 'src/player.ts', 'tests/fixtures/synthetic/timecode.mp4']) expect(protectedPath(path)).toBe(false)
  })
  test('偵測密鑰格式但不把文件中提到名稱當憑證', () => {
    // 拼接假的格式而非放真憑證，避免測試本身成為秘密來源。
    expect(containsSecret('AKIA' + 'A'.repeat(16))).toBe(true)
    expect(containsSecret('ghp_' + 'x'.repeat(36))).toBe(true)
    expect(containsSecret('-----BEGIN ' + 'PRIVATE KEY-----')).toBe(true)
    expect(containsSecret('Use GITHUB_TOKEN from your environment.')).toBe(false)
  })
})
describe('push 目的地', () => {
  const push = (ref: string) => Bun.spawnSync(['sh', '.githooks/pre-push'], {
    stdin: new Blob([`refs/heads/topic ${'1'.repeat(40)} ${ref} ${'0'.repeat(40)}\n`]), stdout: 'pipe', stderr: 'pipe',
  }).exitCode
  test('拒絕 main/staging，允許任務分支', () => {
    expect(push('refs/heads/main')).toBe(1)
    expect(push('refs/heads/staging')).toBe(1)
    expect(push('refs/heads/chore/import-ai-harness')).toBe(0)
  })
})

test('真正 harness 區分 AWM 與其他來源漂移，並保留失敗護欄', () => {
  const root = resolve(import.meta.dir, '../..')
  const fixture = mkdtempSync(join(tmpdir(), 'dance-stamp-harness-'))
  // hook 會匯出原 repo 的 GIT_DIR／index；只替 fixture 子程序清除 Git 列出的本機環境，避免改到主 repo。
  const localEnv = Bun.spawnSync(['git', 'rev-parse', '--local-env-vars'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
  const env = { ...process.env }
  for (const name of localEnv.stdout.toString().trim().split('\n')) delete env[name]
  const git = (args: string[]) => Bun.spawnSync(['git', ...args], { cwd: fixture, env, stdout: 'pipe', stderr: 'pipe' })
  const run = () => Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/check-harness.ts'], { cwd: fixture, env, stdout: 'pipe', stderr: 'pipe' })
  try {
    expect(localEnv.exitCode).toBe(0)
    // 複製公開追蹤內容並保留相對入口；只破壞自有合成副本，絕不改產品 vendor 再復原。
    const tracked = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    expect(tracked.exitCode).toBe(0)
    for (const path of tracked.stdout.toString().split('\0').filter(Boolean)) {
      const source = join(root, path), target = join(fixture, path)
      mkdirSync(dirname(target), { recursive: true })
      if (lstatSync(source).isSymbolicLink()) symlinkSync(readlinkSync(source), target)
      else copyFileSync(source, target)
    }
    expect(git(['init', '--quiet']).exitCode).toBe(0)
    expect(git(['add', '--all']).exitCode).toBe(0)
    expect(run().exitCode).toBe(0)
    const awm = JSON.parse(readFileSync(join(fixture, 'docs/ai/work-methods-lock.json'), 'utf8')).files[0].destination
    const other = JSON.parse(readFileSync(join(fixture, 'docs/ai/harness-import.json'), 'utf8')).files[0].destination
    for (const path of [awm, other]) {
      const original = readFileSync(join(fixture, path))
      writeFileSync(join(fixture, path), Buffer.concat([original, Buffer.from('\n# synthetic drift\n')]))
      const result = run()
      expect(result.exitCode).toBe(1)
      const message = result.stderr.toString()
      if (path === awm) {
        expect(message).toContain(`AWM 固定副本已改變，請回上游修正，再以升版 PR 採用已審版本（見 docs/agents/work-methods.md）：${path}`)
        expect(message).not.toContain('請記錄適配與指紋')
      } else {
        expect(message).toContain(`來源副本已改變，請記錄適配與指紋：${path}`)
        expect(message).not.toContain('請回上游修正')
      }
      writeFileSync(join(fixture, path), original)
    }
    const original = readFileSync(join(fixture, awm))
    unlinkSync(join(fixture, awm))
    const missing = run()
    expect(missing.stderr.toString()).toContain(`缺少匯入檔：${awm}`)
    expect(missing.exitCode).toBe(1)
    writeFileSync(join(fixture, awm), original)
    const extra = 'vendor/agent-work-methods/synthetic-extra.txt'
    writeFileSync(join(fixture, extra), 'synthetic extra')
    expect(git(['add', extra]).exitCode).toBe(0)
    const unexpected = run()
    expect(unexpected.stderr.toString()).toContain('共用方法副本必須完整且沒有額外追蹤檔')
    expect(unexpected.exitCode).toBe(1)
    expect(git(['rm', '--cached', extra]).exitCode).toBe(0)
    unlinkSync(join(fixture, extra))
    writeFileSync(join(fixture, 'CLAUDE.md'), 'synthetic broken entry')
    const entry = run()
    expect(entry.stderr.toString()).toContain('缺少規則入口：CLAUDE.md')
    expect(entry.exitCode).toBe(1)
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

// 清除外層 repo 的 Git 環境變數（特別在 pre-commit hook 內執行時），避免隔離測試誤改主 repo。
function isolatedGitEnv(root: string): Record<string, string | undefined> {
  const localEnv = Bun.spawnSync(['git', 'rev-parse', '--local-env-vars'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
  expect(localEnv.exitCode).toBe(0)
  const env: Record<string, string | undefined> = { ...process.env }
  for (const name of localEnv.stdout.toString().trim().split('\n')) {
    if (name) delete env[name]
  }
  return env
}

test('真正 check-staged 拒絕受保護分支、detached HEAD、敏感檔、憑證與部分暫存，並保全未暫存修改', () => {
  const root = resolve(import.meta.dir, '../..')
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'dance-stamp-staged-')))
  const env = isolatedGitEnv(root)
  const git = (args: string[]) => Bun.spawnSync(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: fixture, env, stdout: 'pipe', stderr: 'pipe' })
  const run = () => Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/check-staged.ts'], { cwd: fixture, env, stdout: 'pipe', stderr: 'pipe' })
  try {
    mkdirSync(join(fixture, 'scripts'), { recursive: true })
    for (const file of ['scripts/check-staged.ts', 'scripts/stagedSafety.ts']) {
      copyFileSync(join(root, file), join(fixture, file))
    }
    writeFileSync(join(fixture, 'notes.md'), 'initial\n')
    expect(git(['init', '--quiet', '-b', 'chore/trial']).exitCode).toBe(0)
    expect(git(['add', '--all']).exitCode).toBe(0)
    expect(git(['commit', '--quiet', '--no-verify', '--no-gpg-sign', '-m', 'init']).exitCode).toBe(0)

    // 乾淨任務分支且無部分暫存應放行。
    writeFileSync(join(fixture, 'notes.md'), 'clean update\n')
    expect(git(['add', 'notes.md']).exitCode).toBe(0)
    expect(run().exitCode).toBe(0)

    // 故意製造 tracked 部分暫存：必須阻擋且磁碟上的未暫存內容不可遺失。
    writeFileSync(join(fixture, 'notes.md'), 'clean update\nunstaged work\n')
    const partial = run()
    expect(partial.exitCode).not.toBe(0)
    expect(partial.stderr.toString()).toContain('請完整暫存本任務變更再提交')
    expect(readFileSync(join(fixture, 'notes.md'), 'utf8')).toBe('clean update\nunstaged work\n')

    // 復原為完整暫存後，改驗證受保護檔名拒絕。
    expect(git(['add', 'notes.md']).exitCode).toBe(0)
    writeFileSync(join(fixture, '.env.local'), 'FLAG=1\n')
    expect(git(['add', '.env.local']).exitCode).toBe(0)
    const protectedRes = run()
    expect(protectedRes.exitCode).not.toBe(0)
    expect(protectedRes.stderr.toString()).toContain('受保護檔案不可提交：.env.local')
    expect(git(['rm', '--cached', '--quiet', '.env.local']).exitCode).toBe(0)
    unlinkSync(join(fixture, '.env.local'))

    // 拼接假憑證格式，確認阻擋且錯誤訊息不回印秘密原文。
    const fakeSecret = 'AKIA' + 'A'.repeat(16)
    writeFileSync(join(fixture, 'sample.md'), `token=${fakeSecret}\n`)
    expect(git(['add', 'sample.md']).exitCode).toBe(0)
    const secretRes = run()
    expect(secretRes.exitCode).not.toBe(0)
    expect(secretRes.stderr.toString()).toContain('疑似憑證不可提交：sample.md')
    expect(secretRes.stderr.toString()).not.toContain(fakeSecret)
    expect(git(['rm', '--cached', '--quiet', 'sample.md']).exitCode).toBe(0)
    unlinkSync(join(fixture, 'sample.md'))

    // detached HEAD 與 main 分支皆須拒絕提交。
    expect(git(['checkout', '--detach', '--quiet']).exitCode).toBe(0)
    const detached = run()
    expect(detached.exitCode).not.toBe(0)
    expect(detached.stderr.toString()).toContain('不能提交到 main/staging 或 detached HEAD')

    expect(git(['checkout', '-B', 'main', '--quiet']).exitCode).toBe(0)
    const onMain = run()
    expect(onMain.exitCode).not.toBe(0)
    expect(onMain.stderr.toString()).toContain('不能提交到 main/staging 或 detached HEAD')
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('真正 check-public 拒絕斷裂與逃出 repo 之 symlink，且憑證阻擋不回印秘密原文', () => {
  const root = resolve(import.meta.dir, '../..')
  // realpathSync 避免 macOS /var → /private/var 差異造成合法 repo 內 symlink 被誤判逃逸。
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'dance-stamp-public-')))
  const fixture = join(sandbox, 'repo')
  const outsideFile = join(sandbox, 'outside.txt')
  const env = isolatedGitEnv(root)
  const git = (args: string[]) => Bun.spawnSync(['git', ...args], { cwd: fixture, env, stdout: 'pipe', stderr: 'pipe' })
  const run = () => Bun.spawnSync([process.execPath, '--no-env-file', 'scripts/check-public.ts'], { cwd: fixture, env, stdout: 'pipe', stderr: 'pipe' })
  try {
    mkdirSync(join(fixture, 'scripts'), { recursive: true })
    mkdirSync(join(fixture, 'skills/local'), { recursive: true })
    mkdirSync(join(fixture, '.agents/skills'), { recursive: true })
    mkdirSync(join(fixture, 'docs'), { recursive: true })
    for (const file of ['scripts/check-public.ts', 'scripts/publicSafety.ts', 'scripts/stagedSafety.ts']) {
      copyFileSync(join(root, file), join(fixture, file))
    }
    writeFileSync(join(fixture, 'README.md'), 'synthetic ok\n')
    writeFileSync(join(fixture, 'skills/local/SKILL.md'), 'synthetic skill\n')
    symlinkSync('../../skills/local', join(fixture, '.agents/skills/local'))
    writeFileSync(outsideFile, 'outside repo content\n')

    expect(git(['init', '--quiet']).exitCode).toBe(0)
    expect(git(['add', '--all']).exitCode).toBe(0)
    expect(run().exitCode).toBe(0)

    symlinkSync('./missing.md', join(fixture, 'docs/broken.md'))
    expect(git(['add', 'docs/broken.md']).exitCode).toBe(0)
    const broken = run()
    expect(broken.exitCode).toBe(1)
    expect(broken.stderr.toString()).toContain('docs/broken.md: broken-symlink')
    expect(git(['rm', '--cached', '--quiet', 'docs/broken.md']).exitCode).toBe(0)
    unlinkSync(join(fixture, 'docs/broken.md'))

    symlinkSync('../../outside.txt', join(fixture, 'docs/escape.md'))
    expect(git(['add', 'docs/escape.md']).exitCode).toBe(0)
    const escape = run()
    expect(escape.exitCode).toBe(1)
    expect(escape.stderr.toString()).toContain('docs/escape.md: unsafe-symlink')
    expect(git(['rm', '--cached', '--quiet', 'docs/escape.md']).exitCode).toBe(0)
    unlinkSync(join(fixture, 'docs/escape.md'))

    const fakeSecret = 'AKIA' + 'B'.repeat(16)
    writeFileSync(join(fixture, 'docs/leak.md'), `secret=${fakeSecret}\n`)
    expect(git(['add', 'docs/leak.md']).exitCode).toBe(0)
    const leak = run()
    expect(leak.exitCode).toBe(1)
    expect(leak.stderr.toString()).toContain('docs/leak.md: credential-pattern')
    expect(leak.stderr.toString()).not.toContain(fakeSecret)
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})
