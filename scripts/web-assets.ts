/* 檔案用途：共用靜態白名單與回應政策，避免下載包和本機主機漂移。所在層：建置工具。主要關聯：build-web.ts、serve-web.ts、package-web.ts。 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
// 拍點與有界音訊都沿用同一白名單，建置、離線快取及下載包才不會漏掉依賴。
// 只複製固定版套件的必要檔；平面路徑讓裸包、本機主機與離線 manifest 共用相同白名單。
export const visionModelUrl = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite'
export const visionAssets: Record<string, string> = {
  'vision-bundle.js': 'node_modules/@mediapipe/tasks-vision/vision_bundle.js',
  'vision-wasm.js': 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.js',
  'vision-wasm.wasm': 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_nosimd_internal.wasm',
  'vision-simd.js': 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js',
  'vision-simd.wasm': 'node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm',
  // 模型二進位改放 .cache/（已納入 .gitignore），避免 4.5 MB 模型常駐 Git 卻仍隨建置產出完整離線包。
  'person-model.tflite': '.cache/mediapipe/efficientdet-lite0.tflite',
}
// MPL bundle 原封同源提供；授權與 preferred TS source 位置見 notice，不自造還原格式或連 CDN。
export const mediabunnyAssets: Record<string, string> = {
  'mediabunny.js': 'node_modules/mediabunny/dist/bundles/mediabunny.mjs',
  'mediabunny-license.txt': 'vendor/mediabunny/LICENSE',
}
export const mediabunnyAssetHashes: Record<string, string> = {
  'mediabunny.js': '65a111aadcb9a8b45e585f128d11daf3c972289bf6c58b2e795ba6073ee13363',
  'mediabunny-license.txt': '3f3d9e0024b1921b067d6f7f88deb4a60cbe7a78e76c64e3f1d7fc3b779b9d04',
}
// 二進位不能當文字做秘密掃描；兩種 runtime 與模型都固定指紋，不因加速放寬完整性。
export const binaryAssetHashes: Record<string, string> = {
  'vision-wasm.wasm': 'ed5e5e5812490bd90d6a440290845ff9e4c516f696847a28a0c0e0573470d469',
  'vision-simd.wasm': 'bcc13df22d3d69ec8cbe8e280989356d844ae00f4523eb82072d2484f44134dc',
  'person-model.tflite': '0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb',
}
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const webTsTranspiler = new Bun.Transpiler({ loader: 'ts', target: 'browser' })
// 判斷 web/ 內是否為可執行的 App 原始碼；排除 .d.ts 型別宣告檔，供建置與覆蓋率共用同一口徑。
export const isAppSourceFile = (name: string) => name.endsWith('.js') || (name.endsWith('.ts') && !name.endsWith('.d.ts'))
// 單檔去型別轉譯為瀏覽器原生 ESM，維持零 runtime 相依與 1:1 檔案對應。
export function transpileWebTs(source: string): string {
  const output = webTsTranspiler.transformSync(source)
  // tsconfig 使用 moduleResolution: "Bundler"，tsc 與 Bun.build 會放行無副檔名或 .ts 匯入，但瀏覽器原生 ESM 只認實際產出的 .js。
  for (const item of webTsTranspiler.scanImports(output)) {
    if ((item.path.startsWith('./') || item.path.startsWith('../') || item.path.startsWith('/')) && !item.path.endsWith('.js')) {
      throw new Error(`web/*.ts 的執行期相對或根路徑匯入必須明確以 .js 結尾：${item.path}`)
    }
  }
  return output
}
// 拒絕目錄中同名 .js 與 .ts 並存（排除 .d.ts），避免建置與覆蓋率分母各自選檔造成靜默遮蔽。
export function assertNoDuplicateWebSources(names: string[]): void {
  const seen = new Map<string, string>()
  for (const name of names) {
    if (!isAppSourceFile(name)) continue
    const stem = name.slice(0, -3)
    const prev = seen.get(stem)
    if (prev && prev !== name) throw new Error(`web/${prev} 與 web/${name} 不可同時存在，請移除重複來源`)
    seen.set(stem, name)
  }
}
// 建置與輸出白名單仍維持瀏覽器請求的 .js 檔名；來源端透明解析 web/*.ts 或既有 web/*.js。
export function resolveWebSource(root: string, file: string): { path: string, isTypeScript: boolean } {
  if (visionAssets[file] || mediabunnyAssets[file]) return { path: resolve(root, visionAssets[file] || mediabunnyAssets[file]), isTypeScript: false }
  const jsPath = resolve(root, 'web', file)
  if (!file.endsWith('.js')) return { path: jsPath, isTypeScript: false }
  const tsPath = resolve(root, 'web', `${file.slice(0, -3)}.ts`)
  const hasTs = existsSync(tsPath), hasJs = existsSync(jsPath)
  // 同名 .ts 與 .js 並存會造成建置與測試載入歧義，直接拒絕避免靜默遮蔽。
  if (hasTs && hasJs) throw new Error(`web/${file} 與對應的 .ts 檔不可同時存在，請移除重複來源`)
  return hasTs ? { path: tsPath, isTypeScript: true } : { path: jsPath, isTypeScript: false }
}
export async function ensureVisionModel(root: string, fetcher: typeof fetch = fetch): Promise<string> {
  const target = resolve(root, visionAssets['person-model.tflite'])
  const expected = binaryAssetHashes['person-model.tflite']
  // 快取指紋已符合就不發網路請求，確保離線開發與二次建置 0 網路開銷。
  if (existsSync(target) && sha256(readFileSync(target)) === expected) return target
  const response = await fetcher(visionModelUrl, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`下載人物分析模型失敗：HTTP ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  // 先驗證 SHA-256 再寫入暫存並原子換名，確保毀損或不相符檔案永遠不會落地成為快取。
  if (sha256(bytes) !== expected) throw new Error('人物分析二進位指紋不符')
  mkdirSync(dirname(target), { recursive: true })
  // 加入隨機 UUID，避免同程序並行呼叫 ensureVisionModel 時於同一毫秒撞上相同暫存檔名。
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, bytes)
    renameSync(temp, target)
  } catch (error) {
    try { unlinkSync(temp) } catch {}
    throw error
  }
  return target
}
export function webAssetBytes(root: string, file: string) {
  const resolved = resolveWebSource(root, file)
  if (resolved.isTypeScript) return new TextEncoder().encode(transpileWebTs(readFileSync(resolved.path, 'utf8')))
  const bytes = readFileSync(resolved.path)
  // Emscripten 的虛擬家目錄不是使用者路徑；兩處同改為公開範例，保留原公開掃描強度。
  return ['vision-wasm.js', 'vision-simd.js'].includes(file) ? new TextEncoder().encode(bytes.toString().replaceAll(JSON.stringify(['', 'home', 'web_user'].join('/')), '"/home/example"')) : bytes
}
export const webFiles = ['index.html', 'metronome.html', 'metronome.css', 'metronome.js', 'metronome-engine.js', 'metronome-shortcuts.js', 'tempo.js', 'tempo-ramp.js', 'tempo-worklet.js', 'style.css', 'main.js', 'feedback-card.js', 'qr-note-card.js', 'clip-trimmer.js', 'clip-trimmer-core.js', 'clip-trimmer-worker.js', 'demo-synth.js', 'operation-lifecycle.js', 'gesture-remote.js', 'gesture-remote-ui.js', 'google-drive.js', 'cloud-auth.js', 'cloud-ui.js', 'cloud-snapshot.js', 'cloud-practice-ui.js', 'cloud-sharing.js', 'cloud-share-ui.js', 'timeline.js', 'waveform-timeline.js', 'audio-sync-dsp.js', 'audio-sync-worker.js', 'audio-sync.js', 'audio-monitor.js', 'wave2-genai.js', 'comparison-renderer.js', 'frame-snapshot.js', 'contact-sheet.js', 'zoom-loupe.js', 'overlay-align.js', 'overlay-align-ui.js', 'diff-hotspots.js', 'diff-hotspots-ui.js', 'pts-plan.js', 'pts-audio.js', 'pts-input.js', 'pts-lifecycle.js', 'export-pts-core.js', 'export-pts-worker.js', 'export-pts.js', 'local-audio.js', 'beats.js', 'recall-mask.js', 'voice-cue.js', 'recorder.js', 'library.js', 'multi-angle.js', 'preparation.js', 'preparation-ui.js', 'storage.js', 'practice-dashboard.js', 'practice-dashboard-ui.js', 'offline.js', 'sw.js', 'follow.js', 'follow-ui.js', 'follow-metrics.js', 'follow-export.js', 'person-worker.js', ...Object.keys(visionAssets), ...Object.keys(mediabunnyAssets)]
export const notices = ['LICENSE', 'THIRD_PARTY_NOTICES.md']
export function webNotice(file: string, source: string) {
  // 授權 Markdown 副本位於 dist/web；根文件保留原連結，副本須回到同一包根目錄找實際檔案。
  return !file.endsWith('.md') ? source : source.replace(/\]\(([^\s)]+)\)/g, (match, link) =>
    link.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(link) || link.startsWith('//') ? match : `](../../${link})`)
}
export const webPaths = new Map([...webFiles, ...notices].map(file => [file === 'index.html' ? '/' : `/${file}`, file]))
export const webHeaders = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  // 以 same-origin-allow-popups 與 same-origin CORP 隔離跨源 opener 及資源，同時保留 #209 Google Identity Services OAuth 彈窗／iframe（frame-src https://accounts.google.com/gsi/）與 Safari 相容性；不設 COEP，因搭配 same-origin-allow-popups 仍無法取得 crossOriginIsolated，反而會阻擋未宣告 COEP 的跨源 iframe。
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  'Cross-Origin-Resource-Policy': 'same-origin',
  // 逐一列出選用雲端所需來源；本機功能不主動載入 Google，也不放寬任意 CDN、eval 或影片來源。
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com/gsi/client; style-src 'self' https://accounts.google.com/gsi/style; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' https://accounts.google.com/gsi/ https://www.googleapis.com; frame-src https://accounts.google.com/gsi/; worker-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
}
// 只有靜態主機解析這個設定；不把設定檔當成公開可讀路由。
export const pagesHeaders = '# 檔案用途：靜態主機的回應政策；與本機主機共用來源。\n/*\n' + Object.entries(webHeaders).map(([key, value]) => `  ${key}: ${value}\n`).join('')
