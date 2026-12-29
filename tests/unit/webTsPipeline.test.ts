/* 檔案用途：驗證 web/*.ts 與 web/*.js 共存時的來源解析、轉譯與防呆。所在層：單元測試。主要關聯：scripts/web-assets.ts、scripts/build-web.ts、tests/app-coverage/instrument.ts。 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAppSourceFile, resolveWebSource, transpileWebTs, webAssetBytes } from '../../scripts/web-assets'

const tempDirs: string[] = []
function makeTempRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'dance-stamp-web-ts-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'web'), { recursive: true })
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('web/*.ts pipeline support', () => {
  test('isAppSourceFile accepts .js and runtime .ts while excluding .d.ts and assets', () => {
    expect(isAppSourceFile('beats.js')).toBe(true)
    expect(isAppSourceFile('beats.ts')).toBe(true)
    expect(isAppSourceFile('types.d.ts')).toBe(false)
    expect(isAppSourceFile('style.css')).toBe(false)
    expect(isAppSourceFile('index.html')).toBe(false)
  })

  test('transpileWebTs strips TypeScript types and preserves browser ESM imports', () => {
    const source = [
      "import type { BeatGrid } from './types'",
      "import { MAX_COMPARISON_MS } from './timeline.js'",
      'export interface Sample { count: number }',
      'export function totalMs(sample: Sample): number { return sample.count * MAX_COMPARISON_MS }',
    ].join('\n')
    const output = transpileWebTs(source)
    expect(output).toMatch(/import \{ MAX_COMPARISON_MS \} from ['"]\.\/timeline\.js['"]/)
    expect(output).toContain('export function totalMs(sample)')
    expect(output).not.toContain('interface Sample')
    expect(output).not.toContain('import type')
  })

  test('resolveWebSource and webAssetBytes support .js, .ts, and reject duplicate pairs', () => {
    const root = makeTempRoot()
    writeFileSync(join(root, 'web', 'legacy.js'), 'export const legacy = 1;\n')
    writeFileSync(join(root, 'web', 'typed.ts'), 'export const typed: number = 42;\n')
    writeFileSync(join(root, 'web', 'dup.js'), 'export const a = 1;\n')
    writeFileSync(join(root, 'web', 'dup.ts'), 'export const a: number = 1;\n')
    writeFileSync(join(root, 'web', 'style.css'), 'body { margin: 0; }\n')

    const legacySource = resolveWebSource(root, 'legacy.js')
    expect(legacySource.isTypeScript).toBe(false)
    expect(new TextDecoder().decode(webAssetBytes(root, 'legacy.js'))).toBe('export const legacy = 1;\n')

    const typedSource = resolveWebSource(root, 'typed.js')
    expect(typedSource.isTypeScript).toBe(true)
    const emitted = new TextDecoder().decode(webAssetBytes(root, 'typed.js'))
    expect(emitted).toContain('export const typed = 42')
    expect(emitted).not.toContain(': number')

    expect(new TextDecoder().decode(webAssetBytes(root, 'style.css'))).toBe('body { margin: 0; }\n')
    expect(() => resolveWebSource(root, 'dup.js')).toThrow('不可同時存在')
  })
})
