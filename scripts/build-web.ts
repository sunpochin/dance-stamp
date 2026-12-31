/* 檔案用途：驗證並產出無後端、同源本機分析的靜態 Web 檔案。所在層：建置入口。主要關聯：web/、serve-web.ts。 */
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { webFiles as files, notices, pagesHeaders, webNotice, visionAssets, mediabunnyAssets, mediabunnyAssetHashes, binaryAssetHashes, webAssetBytes, ensureVisionModel, resolveWebSource } from './web-assets'
import { readAllowed } from './package-web'
const root = resolve(import.meta.dir, '..'), target = resolve(root, 'dist/web')
// 必須先檢查才寫入；打包後才拒絕，已可能沿輸出連結改到別處的檔案。
if (lstatSync(resolve(root, 'dist'), { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('建置輸出不接受符號連結')
if (lstatSync(target, { throwIfNoEntry: false })) readAllowed(target, [...files, ...notices, '_headers'], false)
const result = await Bun.build({ entrypoints: files.filter(f => f.endsWith('.js') && f !== 'sw.js' && !visionAssets[f] && !mediabunnyAssets[f]).map(f => resolveWebSource(root, f).path), target: 'browser', plugins: [{ name: 'fixed-mediabunny', setup(build) {
  // 瀏覽器 URL 是白名單別名；建置仍驗真正固定套件，不放過一個無法解析的 external。
  build.onResolve({ filter: /^\.\/mediabunny\.js$/ }, () => ({ path: resolve(root, mediabunnyAssets['mediabunny.js']) }))
} }], write: false })
if (!result.success) { console.error(result.logs); process.exit(1) }
const digest = createHash('sha256')
// 建置前先確保本機快取已有符合 SHA-256 的模型檔，讓 dist/web 仍完整隨包離線提供。
await ensureVisionModel(root)
// 版本、manifest 與實際輸出共用轉換後的 bytes，避免修好授權連結卻讓離線校驗仍期待根文件內容。
const resourceBytes = new Map([...files, ...notices].map(file => [file, notices.includes(file)
  ? new TextEncoder().encode(webNotice(file, readFileSync(resolve(root, file), 'utf8')))
  : webAssetBytes(root, file)]))
// 模型是官方公開測得的固定檔，拒絕未知替換品；二進位直接複製，不能經 UTF-8 解碼毀損。
for (const [file, hash] of Object.entries({ ...binaryAssetHashes, ...mediabunnyAssetHashes })) if (createHash('sha256').update(resourceBytes.get(file)!).digest('hex') !== hash) throw new Error('固定離線資源指紋不符')
// 授權也是離線資源；只改 notice 時也必須用新 cache，不能改寫仍被舊分頁使用的內容。
for (const bytes of resourceBytes.values()) digest.update(bytes)
// 離線回應也保存標頭；政策改變時要建立新版，不能繼續使用舊快取的政策。
digest.update(pagesHeaders)
const version = digest.digest('hex').slice(0, 16)
// 新舊資源混用可能破壞資料操作；SW 安裝與檢查都核對這次建置的實際 bytes。
const resources = [...files.filter(f => f !== 'sw.js'), ...notices]
const manifest = Object.fromEntries(resources.map(file => [file === 'index.html' ? '/' : `/${file}`, createHash('sha256').update(resourceBytes.get(file)!).digest('hex')]))
mkdirSync(target, { recursive: true })
for (const file of files) {
  const bytes = resourceBytes.get(file)!
  if (file === 'sw.js') {
    const swSource = new TextDecoder().decode(bytes)
    // 若日後將 sw.js 改為 .ts，轉譯器會移除註解；此處強制檢查佔位符，避免靜默產出空 manifest。
    if (!swSource.includes('__BUILD__') || !swSource.includes('/* __MANIFEST__ */ {}')) throw new Error('sw.js 缺少版本或 manifest 注入佔位符')
    writeFileSync(resolve(target, file), swSource.replace('__BUILD__', version).replace('/* __MANIFEST__ */ {}', JSON.stringify(manifest)))
  } else {
    writeFileSync(resolve(target, file), bytes)
  }
}
// 產物可獨立分發時也要帶授權，不能只在來源 repo 找得到。
for (const notice of notices) writeFileSync(resolve(target, notice), resourceBytes.get(notice)!)
writeFileSync(resolve(target, '_headers'), pagesHeaders)
console.log(`靜態 Web 建置完成：dist/web，版本 ${version}；人物分析資源隨包離線提供。`)
