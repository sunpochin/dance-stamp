<!-- 檔案用途：記錄 Issue #326 Layer 2 白箱紅隊資安審計的威脅模型、發現與修正證據。所在層：匿名驗證證據。主要關聯：TECHNICAL.md、tests/unit/securityAudit.test.ts、docs/CLOUD_SYNC_SHARING.md。 -->
# Layer 2 白箱紅隊資安審計（#326）

## 白話說明（ELI5）

如果把 Dance Stamp 想成一間讓舞者把影片和筆記留在自己家裡的小工作室，這次檢查就像請安檢員從門鎖、信箱、文件夾到快遞箱全部敲一遍，看看有沒有人能塞進怪東西（像超多層疊在一起的假筆記把電腦卡死、把檔名寫得像影片其實藏了倒排字元、或拿壞掉的暫存紀錄把雲端清單弄壞）。檢查後發現沒有「直接被偷走密碼或執行壞程式」的大洞，但找到了幾個會讓程式當機、誤信假編號或受竄改暫存影響的小縫隙；我們已經把這些門栓補緊，也寫了專門的考試確認壞輸入會被擋在門外。

## 範圍與方法

- 基準來源：`origin/main` commit `22b13a5`；分支 `fix/issue-326`（獨立 worktree 隔離）。
- 檢查範圍依 [#326](https://github.com/sunpochin/dance-stamp/issues/326) 五大威脅域：
  1. Cloudflare Worker / Pages 路由與 API 邊界（`wrangler.jsonc`、`scripts/web-assets.ts`、`scripts/serve-web.ts`、`scripts/build-web.ts`、`scripts/package-web.ts`、`.github/workflows/*.yml`）
  2. 分享連結與資料隔離（`web/cloud-sharing.js`、`web/cloud-share-ui.js`、`web/cloud-auth.js`、`web/google-drive.js`）
  3. 媒體 / JSON / URL 輸入驗證（`web/library.js`、`web/cloud-snapshot.js`、`web/local-audio.js`、`web/recorder.js`、`web/main.js`）
  4. XSS / CSP / Prototype Pollution（`web/index.html`、`web/metronome.html`、`web/*.js`、`scripts/web-assets.ts`）
  5. Client-Side State / Storage Integrity（`web/storage.js`、`web/cloud-practice-ui.js`、`web/cloud-share-ui.js`、`web/cloud-ui.js`、`web/sw.js`、`web/offline.js`）
- 本輪嚴格區分：**實測重現（Measured / PoC）**、**靜態推論（Static）**、與 **未驗證（Unverified，如線上 Cloudflare 邊緣／真機／真實 Google OAuth）**。

## 威脅模型與既有防線總覽

| 威脅域 | 實際架構與既有防線 | 殘留／未驗證界線 |
| --- | --- | --- |
| 1. Cloudflare / 本機主機邊界 | `wrangler.jsonc` 僅部署靜態資產 `./dist/web`，**無 Worker 腳本、無後端 API、無 KV/D1/R2 或秘密綁定**。本機 `scripts/serve-web.ts` 以 `Map.get(pathname)` 精確白名單且逐層 `lstatSync` 拒絕符號連結與硬連結。 | Cloudflare 邊緣預設 404 是否套用 `_headers`、線上速率限制與安全標頭需另於部署預覽實測（未驗證）。安全標頭補強（X-Frame-Options／Referrer-Policy／COOP／COEP／CORP 與 404 `nosniff`/`no-store`）已由開啟中之 PR #328（Refs #327）處理，本 PR 不重複修改。 |
| 2. 分享連結與資料隔離 | 全站無 URL hash / query 自動讀取敏感狀態；`driveViewLink`（`web/cloud-sharing.js:8-15`）僅保留 `https://drive.google.com/file/d/<id>/view` 與驗證後的 `resourcekey`。OAuth token 僅存 `GoogleDrive.#session` 私有欄位，不入 `localStorage`／`IndexedDB`。 | 本輪實測發現並修復 `listVideoShares`、`prepareVideoShare` 與 `mergeLocalShareJob` 邊界；真實 Google Drive 匿名播放與撤銷傳播未驗證。 |
| 3. 媒體 / JSON / URL 輸入 | `local-audio.js` 以 `audioBudget` 嚴格限制 metadata 8 MiB、samples 250k、packet 16 KiB、雙聲道 48kHz、自包含 `url `/`alis` 與 1024-sample delta。`recorder.js` 僅讀前 4096 bytes 偵測容器。`main.js` `mediaFilename` 丟棄原檔名主體。 | 本輪實測發現並修復 `rejectDangerous` 無界遞迴、`recordedDate` RangeError、`validateSnapshot` 外層／UUID／MIME 驗證。`ensureVisionModel`（建置期）雖驗證 SHA-256，但未設 streaming byte 上限（列 P3 觀察）。 |
| 4. XSS / CSP / Prototype Pollution | 全 `web/` 掃描為 **0** 處 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` / `eval` / `new Function` / inline handler；動態文字統一使用 `textContent`、`new Option` 與 `document.createTextNode`。CSP 以 HTTP 標頭下發，僅允許 `'self'`、`'wasm-unsafe-eval'` 與精確 GIS script/style/connect/frame 路徑；`object-src 'none'`、`base-uri 'none'`、`frame-ancestors 'none'`、`form-action 'none'`。 | 保留 `'wasm-unsafe-eval'` 為 MediaPipe WASM 所需；未設 `upgrade-insecure-requests` 以維持本機 `http://127.0.0.1:4174` 預覽可用。 |
| 5. Client-Side Storage / SW | `storage.js` 以 `revision` 樂觀鎖與交易收據寬限保護 IndexedDB；缺收據即進入未確認封鎖狀態。`sw.js` 對所有快取／補抓資源逐檔校驗 SHA-256 manifest，並在 `ACTIVATE_UPDATE` 驗證單一視窗 client。 | 本輪實測發現並修復 `parseStoredJson` 陣列、`readPracticeBinding` 型別、`cloud-share-ui.js` 本機覆寫遠端欄位及 `cloud-ui.js`/`storage.js` 弱 UUID 檢查。 |

## 發現清單（依嚴重度 P0–P3）

| 編號 | 嚴重度 | 驗證方式 | 位置（修改前） | 問題說明與影響 | 處置狀態 |
| --- | --- | --- | --- | --- | --- |
| F-01 | P2 | 實測重現（PoC）＋外部審查 | `web/library.js:16-21` | `rejectDangerous` 採無界遞迴；約 150 KB（25,000 層巢狀，遠小於 10 MiB）JSON 在 Bun 觸發 `RangeError: Maximum call stack size exceeded` 而非受控驗證錯誤。後續 Greptile Review 另指出初版僅於出堆疊時檢查節點上限，寬陣列仍會先大量入堆疊。 | **已修復**：改為顯式堆疊巡覽，`MAX_JSON_DEPTH = 32`、`MAX_JSON_NODES = 500_000` 於入堆疊前即扣減預算並匯出共用。 |
| F-02 | P2 | 實測重現（PoC） | `web/cloud-snapshot.js:30-40` | `validateSnapshot` 未對外層 JSON 執行 `rejectDangerous`、未捕捉 `JSON.parse` 例外、UUID regex `/^[a-f0-9-]{36}$/` 接受 36 個連字號，且遠端媒體（`fileId !== null`）接受 `text/html` 等非 `video/*` MIME。 | **已修復**：捕捉解析錯誤、重用 `rejectDangerous`、收緊標準 UUID 格式並於 `fileId !== null` 強制 `video/*` MIME。 |
| F-03 | P2 | 實測重現（PoC） | `web/cloud-sharing.js:4, 73` | `prepareVideoShare` 接受 DEL（`0x7f`）與 Unicode 雙向控制字元（如 `\u202E`），可視覺偽裝分享檔名副檔名；`listVideoShares` 於單筆缺少 `appProperties` 時拋出 `TypeError`。 | **已修復**：拒絕 C0/C1 與 bidi 控制符；`listVideoShares` 安全讀取 `appProperties` 並檢查字串型別。 |
| F-04 | P2 | 靜態推論＋單元回歸 | `web/cloud-share-ui.js:50-53` | 合併 `localStorage` 分享工作時未驗證 `local.id` 格式與 `key === prefix + local.id`，且 `{ ...known.get(local.id), ...local }` 讓損壞或遭竄改的本機紀錄覆寫遠端權威欄位（`permissionId`、`operation`、`size`、`name`）。 | **已修復**：抽出並匯出 `mergeLocalShareJob`；遠端欄位一律優先，僅在 `operation`/`size` 吻合時補回 `hashes` 或尚未補存之遠端 `permissionId` 收據以保留恢復能力。 |
| F-05 | P2 | 實測重現（PoC） | `web/google-drive.js:63, 168-179` | `request()` 允許含內嵌 userinfo（`username:password`）之 Google API URL 並附帶 Bearer token；`upload()` 的 resumable `Location` 允許指向非 `/upload/drive/v3/` 的一般 API 路徑。 | **已修復**：`request()` 拒絕 `url.username || url.password`；`upload()` 嚴格要求 `https://www.googleapis.com/upload/drive/v3/` 且無 userinfo。 |
| F-06 | P3 | 實測重現（PoC） | `web/library.js:13` | `courseDate` 對 `"9999-99-99"` 呼叫 `Invalid Date.toISOString()` 拋出未捕捉 `RangeError`。 | **已修復**：先驗證 `Number.isFinite(parsed.getTime())`。 |
| F-07 | P3 | 實測重現（PoC） | `web/google-drive.js:45` | `authorize()` 未檢查 `response.ok`；因 `request()` 保留 `308`/`404`/`409`，非 JSON 404 回應會拋出原始 `SyntaxError`。 | **已修復**：先檢查 `response.ok` 再解析 JSON。 |
| F-08 | P3 | 實測重現（PoC） | `web/cloud-practice-ui.js:10, 25, 94` | `parseStoredJson` 接受 JSON 陣列（`typeof [] === 'object'`）；`readPracticeBinding` 接受非字串或空字串 `parent`，會於預覽 `previous.parent.slice(-8)` 當機；`cloud-retry-job` 讀取 `work.envelope.root` 前未檢查 `work?.envelope`。 | **已修復**：拒絕陣列、驗證 `dataset`/`parent` 非空字串並補上 `work?.envelope` 守衛。 |
| F-09 | P3 | 靜態推論 | `web/cloud-ui.js:45, 91`、`web/storage.js:135, 139` | `open-cloud` 未確認 `typeof saved.clientId === 'string'`；`cloud-read-probe` 與 `saveCloudWork` 使用寬鬆 `/^[a-f0-9-]{36}$/`，`readCloudWork` 未檢查 UUID 格式。 | **已修復**：補齊 `typeof === 'string'` 與標準 UUID regex；`readCloudWork` 遇無效 ID 安全回傳 `undefined`。 |
| F-10 | P3 | 靜態觀察 | `scripts/web-assets.ts:30` | 建置期 `ensureVisionModel` 先呼叫 `response.arrayBuffer()` 再驗 SHA-256，無下載位元組上限（已有 30 秒逾時與原子寫入）。 | 未改動（低風險建置工具，列後續硬化候選）。 |
| F-11 | P3 | 靜態觀察 | `scripts/serve-web.ts:26` | 本機開發伺服器未包裹 `new URL(request.url)` 例外，亦未限制 `Host` 標頭防 DNS rebinding（僅 loopback 開發／下載包）。 | 未改動（避免與 PR #328 重疊；列後續觀察）。 |
| F-12 | 資訊／追蹤 | 靜態觀察 | `scripts/web-assets.ts:57-63`、`scripts/serve-web.ts:30` | 缺少 `X-Frame-Options`、`Referrer-Policy`、`COOP`、`COEP`、`CORP` 與 404 安全標頭。 | 交由已開啟之 PR #328（Refs #327）處理，本 PR 不重複修改。 |

> **P0 / P1 結論**：本輪白箱審計未發現可確認之 P0（遠端程式碼執行、認證繞過、憑證外洩）或 P1（XSS、SSRF 攜帶憑證外送、跨帳號資料覆寫）漏洞。

## 實測驗證摘要

- 修改前以 `bun --no-env-file -e` 執行對抗性 PoC 重現 F-01、F-02、F-03、F-05、F-06、F-07、F-08；同時實測確認 `%2e%2e` 路徑正規化已被 WHATWG `URL` 攔截拒絕、`__proto__` 外層鍵未污染 `Object.prototype`（仍補上拒絕以統一防線）。
- 新增確定性單元／對抗回歸：[tests/unit/securityAudit.test.ts](../../tests/unit/securityAudit.test.ts)。
- 跨廠商審查：本 PR 提交後交由獨立審查來源（CodeRabbit／GPT 唯讀交叉審查）檢核，實際審查來源與結果記錄於 PR。
- **未驗證邊界**：Cloudflare 線上邊緣 404 與實際回應標頭、真實 Google Drive OAuth／匿名分享播放／撤銷延遲、以及 iOS／Android 真機行為均不在本輪離線單元驗證範圍內。
