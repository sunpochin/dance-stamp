/* 檔案用途：讓既有單元測試使用與瀏覽器相同的 App 計數器。所在層：選用測試 preload。主要關聯：instrument.ts、run-app.ts。 */
import { afterAll } from 'bun:test'
import { plugin } from 'bun'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isAppSourceFile } from '../../scripts/web-assets'
import { instrument, receipt, root } from './instrument'

plugin({ name: 'app-coverage', setup(build) {
  // 同時攔截既有 .js 與遷移後的 .ts（排除 .d.ts），避免依賴 lookbehind 正則相容性。
  build.onLoad({ filter: /\/web\/[^/]+\.(?:js|ts)$/ }, args => {
    const name = args.path.split('/').at(-1)
    if (!name || !isAppSourceFile(name)) return undefined
    return { contents: instrument(`web/${name}`).code, loader: 'js' }
  })
} })
// isolate 會分開模組狀態；每個檔案結束都需保存，不能只拿最後一檔的計數代表整批。
afterAll(() => {
  const directory = process.env.DANCE_STAMP_COVERAGE_DIR
  if (!directory || !resolve(directory).startsWith(resolve(root, 'coverage') + '/')) throw new Error('請使用本次 coverage 子目錄')
  mkdirSync(directory, { recursive: true })
  writeFileSync(resolve(directory, `unit-${crypto.randomUUID()}.json`), JSON.stringify(receipt((globalThis as any).__coverage__ || {})))
})
