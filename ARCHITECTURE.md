<!-- 檔案用途：Dance Stamp 精簡活體系統架構地圖與模組邊界契約（上限 16 KiB）。所在層：專案根目錄開工必讀索引。主要關聯：AGENTS.md、docs/adr/README.md、scripts/project-state.ts、TECHNICAL.md。 -->
# Dance Stamp 活體架構地圖（Live Architecture Map）

> **白話說（小朋友也懂）**：以前每次 AI 小幫手或新夥伴要改一個小功能，都得先啃完一本 441 KB（十幾萬字）的歷史大日記 `TECHNICAL.md`，而且每個人改完都要搶在同一頁第一行寫心得，結果大家天天撞車衝突。現在我們把「**現在這台練舞工具的骨架長怎樣**」濃縮成這張不到 10 KB 的薄地圖；想知道目前總共有幾個檔案、幾支測試，只要跑一下 `bun run state`（不用 0.1 秒）電腦就會即時算給你。舊日記 `TECHNICAL.md` 原封不動收進唯讀歷史書架，只有想查古早故事時才去翻，平常做新功能再也不會撞車！

---

## 1. 產品與安全核心不變量（Core Invariants）

1. **Local-First 與零外傳隱私**：私人練舞影片、相機畫面、原檔名與筆記預設 100% 留在裝置端（IndexedDB / 記憶體 Blob）；禁止任何自動上傳、第三方遙測、錯誤回報外傳或雲端語音辨識。
2. **零月費與非商用授權**：程式碼採 [LICENSE](LICENSE)（PolyForm Noncommercial 1.0.0），第三方相依與固定雜湊記錄於 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 與 [scripts/web-assets.ts](scripts/web-assets.ts)；核心流程不得依賴付費 API 或自有後端。
3. **P0 真實單檔輸出契約**：必須支援「邊播邊錄」與「既有雙片匯入」→ 共同時間線同步校正 → **本機合成並保存帶音訊的單一 VS 影片**；音畫同步（`<= 100ms`）、鏡像與輸出規格一律以 [docs/RECORD_COMPARE.md](docs/RECORD_COMPARE.md) 為唯一標準。
4. **資料保全與 `storage-unconfirmed` 終態**：取消、錯誤、容量不足、跨分頁升版或交易缺結束事件時，絕不重置資料庫或覆寫既有原片／VS；一旦進入 `storage-unconfirmed` 必須鎖定寫入並開放救援備份下載（[docs/DATA_FORMAT.md](docs/DATA_FORMAT.md)）。
5. **高頻 UI／音訊邊界護欄**（詳見 [介面檢查](docs/agents/ui-review.md)、[程式慣例](docs/agents/code-conventions.md)）：
   - **DOM 可見性**：預設首頁啟用 `body[data-comparison-only]`（隱藏 `[data-deferred]` 進階區塊），忙碌或未確認時會停用 `<fieldset id="compare">`／`#controls`。全域常駐工具（停止鍵、儲存救援、診斷回饋、語音開關等）不得誤包入 `[data-deferred]` 或受停用的 `fieldset`（由 [uiDeferredVisibilityContract.test.ts](tests/unit/uiDeferredVisibilityContract.test.ts) 靜態守門）。
   - **音訊管線隔離**：輔助提示音／節拍器必須使用獨立 `AudioContext`，禁止對 `<video id="reference">` 重複呼叫 `createMediaElementSource`，並於暫停／背景化 `suspend()`、關閉／離頁 `close()`。
   - **單一繪圖來源**：預覽、定格截圖、8 拍小抄卡與 VS 匯出統一經由 [web/comparison-renderer.js](web/comparison-renderer.js) 處理並排／疊影／鏡像／人物跟隨／局部放大鏡（`zoom-loupe`）。

---

## 2. 執行期五層模組邊界（`web/` Runtime Layers）

執行 `bun run state`（或 `bun --no-env-file scripts/project-state.ts --json`）可即時列出磁碟上所有 `web/*` 模組、行數與白名單狀態；新增純功能時**不需手動更新本表**，避免多 PR 合併衝突：

| 層級 | 職責與硬性邊界 | 代表核心入口 |
| --- | --- | --- |
| **L1 純狀態機與領域計算層** | **零 DOM、零網路、零全域副作用**；輸入純資料回傳純結果，可由 `tests/unit/` 直接匯入快測，為 JS→TS 優先層（[ADR 0001](docs/adr/0001-state-machine-boundaries-and-ts-roadmap.md)）。 | `web/operation-lifecycle.js`、`web/timeline.js`、`web/beats.js`、`web/tempo.js`、`web/metronome-engine.js`、`web/library.js`、`web/audio-sync-dsp.js`、`web/follow.js`、`web/overlay-align.js`、`web/diff-hotspots.js`、`web/pts-plan.js`、`web/zoom-loupe.js` |
| **L2 背景執行緒與離線快取層** | 獨立 Worker / AudioWorklet / Service Worker；所有長耗時推論、音軌降採樣與離線合成皆可被 `AbortSignal` / `terminate()` 立即中止並釋放影格。 | `web/sw.js`、`web/person-worker.js`、`web/audio-sync-worker.js`、`web/export-pts-worker.js`、`web/export-pts-core.js`、`web/tempo-worklet.js` |
| **L3 本機儲存與選用雲端邊界** | IndexedDB 版本化短交易、錄影 chunks 組裝恢復、離線完整性核對，以及使用者主動觸發之 Google Drive OAuth 逐檔快照／唯讀分享。 | `web/storage.js`、`web/offline.js`、`web/google-drive.js`、`web/cloud-auth.js`、`web/cloud-snapshot.js`、`web/cloud-sharing.js` |
| **L4 瀏覽器媒體、渲染與成檔層** | 相機生命週期、有界 MP4/MOV AAC 抽取（防 Safari 漏音）、雙軌預覽監聽、Canvas 合成與單檔／單側匯出 adapter。 | `web/comparison-renderer.js`、`web/recorder.js`、`web/local-audio.js`、`web/audio-monitor.js`、`web/audio-sync.js`、`web/export-pts.js`、`web/follow-export.js`、`web/demo-synth.js` |
| **L5 畫面控制器、瀏覽器轉接與靜態入口層**（`bun run state` 細分為 `L5a` 混合轉接／`L5b` 控制器與靜態入口） | 原生 HTML/CSS、DOM／`globalThis` 能力探測／注入式剪貼簿／`document.modelContext` 瀏覽器轉接與事件接線；透過 `operation()` 單一排隊狀態機協調非同步工作與焦點還原，離頁必釋放硬體資源。 | `web/index.html`、`web/style.css`、`web/main.js`、`web/metronome.html`、`web/metronome.js`、`web/follow-ui.js`、`web/feedback-card.js`、`web/wave2-genai.js`、`web/types.d.ts` |

---

## 3. 建置、品質閘門與開發入口

- **即時專案狀態盤點（AI 開工首選，`< 100ms`）**：
  - `bun run state`（人類易讀摘要）或 `bun run state -- --json`（機器可讀 JSON：模組分層、測試數、ADR 清單、白名單同步檢查）。
- **靜態白名單與安全標頭單一來源**：
  - 新增 `web/*` 執行期檔案須登記於 [scripts/web-assets.ts](scripts/web-assets.ts) `webFiles`（同步驅動 [scripts/build-web.ts](scripts/build-web.ts) `dist/web/`、`sw.js` 離線雜湊、[scripts/serve-web.ts](scripts/serve-web.ts) CSP/COOP/CORP 標頭與 [scripts/package-web.ts](scripts/package-web.ts) 離線下載包）。
- **必跑品質檢查**：
  - `bun run check`：依序執行 `check-harness.ts`（指紋／規則入口／本地文件連結）→ `check-public.ts`（機密與個資掃描）→ `test:unit` → `typecheck`（`tsconfig.json` + `tsconfig.sw.json`）→ `lint`（Biome）→ `build`。
  - 完整 App 覆蓋率與合成瀏覽器回歸：[tests/app-coverage/run-app.ts](tests/app-coverage/run-app.ts)（將全部 `web/*.js` 納入 Istanbul 分母，搭配隔離 Chromium 與離站 FFmpeg 全軌解碼驗證；遠端工作流見 [.github/workflows/harness-ci.yml](.github/workflows/harness-ci.yml)）。

---

## 4. 知識分層與零衝突文件規約（Knowledge Tiering）

為維持高信噪比 AI 上下文並徹底消除平行 PR 在中央單檔的合併衝突（見 [ADR 0002](docs/adr/0002-live-architecture-and-technical-chronicle-freeze.md)）：

1. **開工必讀（`< 30 KiB`）**：先讀 [AGENTS.md](AGENTS.md) 與本檔 `ARCHITECTURE.md`，再依任務按需讀取一至兩份領域規格（如 [RECORD_COMPARE.md](docs/RECORD_COMPARE.md)、[DATA_FORMAT.md](docs/DATA_FORMAT.md)、[ACCEPTANCE.md](docs/ACCEPTANCE.md)）或執行 `bun run state`。本檔受單元測試嚴格限制 `<= 16 KiB`。
2. **跨模組重大架構決策（`docs/adr/`）**：凡改變狀態機契約、儲存／資料格式、語言建置管線或安全信任邊界，新增獨立編號檔案 `docs/adr/NNNN-*.md` 並更新 [docs/adr/README.md](docs/adr/README.md)（須同時含 ELI5 白話與技術取捨）。
3. **一般功能與修補 PR**：將 ELI5 白話與技術說明寫入對應功能規格文件、程式碼繁體中文 why-comments 與 PR 描述；**不再往 [TECHNICAL.md](TECHNICAL.md) 頂部追加每輪流水帳**。
4. **唯讀歷史編年與實驗證據（按需檢索，預設不載入）**：[TECHNICAL.md](TECHNICAL.md)（2026-10 至 2027-01 歷史決策編年，完整保留所有既有錨點不刪改）與 `docs/evidence/`、`docs/HANDOFF.md` 僅在追查特定歷史 issue 時以 `rg` 關鍵字檢索。
