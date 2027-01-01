<!-- 檔案用途：記錄 main/metronome 純狀態機抽離決策與 JS→TS 漸進遷移路線。所在層：架構決策紀錄。主要關聯：docs/adr/README.md、TECHNICAL.md、web/operation-lifecycle.js、web/metronome-engine.js。 -->
# ADR 0001：純狀態機邊界抽離與 JS → TS 漸進遷移路線

- **狀態**：採用（2027-01-01）
- **關聯議題**：[#345](https://github.com/sunpochin/dance-stamp/issues/345)（前置依賴：[#330](https://github.com/sunpochin/dance-stamp/issues/330) / PR [#331](https://github.com/sunpochin/dance-stamp/pull/331)）

## 背景與問題

Dance Stamp 已有數個短小穩定的純邏輯模組（如 `web/timeline.js`、`web/beats.js`、`web/tempo.js`、`web/follow.js`、`web/audio-sync-dsp.js`），但兩處高風險控制邏輯仍內嵌在 DOM 控制器裡：

1. `web/main.js`（2,122 行）的 `async function operation(task)` 同時混雜單一 owner 排隊、中止、錯誤分類、儲存未確認狀態、焦點回復判定，以及以 regex 切片進行測試的 `practiceRange()`。
2. `web/metronome.js`（169 行）將排程視窗、防卡頓補打判斷、視覺拍點佇列、點拍取樣與 `ownSourceChanges`／分析世代旗標全部混在 DOM／Web Audio 回呼中。

此外，開發者關注哪些 `web/*.js` 應優先轉寫為 `.ts`，但開放中的 PR [#331](https://github.com/sunpochin/dance-stamp/pull/331)（`feat/web-ts-pipeline-phase1`，Refs [#330](https://github.com/sunpochin/dance-stamp/issues/330)）正在建立 `web/*.ts` 建置、轉譯與覆蓋率管線，尚未合併至 `main`。

## 小朋友也懂的說明

就像整理樂高桌一樣，我們沒有把整座城堡拆掉重蓋，也沒有搶在「鋪好新地板（PR #331）」之前就把舊積木全部換材質。我們先把兩塊最容易弄亂的規則卡片拿出來放平：

1. **排隊工作卡片**（`web/operation-lifecycle.js`）：一次只准一個人做事、寫清楚現在是等待／執行／取消／失敗／資料未確認／完成，過期的號碼牌一律丟掉，而且練習起訖秒數改由這張卡片直接算。
2. **節拍器鬧鐘卡片**（`web/metronome-engine.js`）：算好下一小段要響哪幾拍、卡住太久就停下來不連響一大串、點拍間隔太久就重新算，並記住哪一次播放器跳轉是自己觸發的。

這兩張卡片目前先用最乾淨的 `.js` 搭配完整型別註解寫好，等新地板（PR #331）鋪完就能幾乎原封不動升級成 `.ts`。

## 技術決策

### 1. 抽離兩塊高內聚純邊界（嚴格 `checkJs`-clean ESM `.js`）

- **P1：[web/operation-lifecycle.js](../../web/operation-lifecycle.js)**
  - 明確 FSM 狀態：`idle` → `queued` → `running` → `cancelling` / `failed` / `unconfirmed` / `completed` → `idle`。
  - 單調遞增 `generation` 世代號與單一 `ownerId`，拒絕過期或非法事件；`storage-unconfirmed` 為獨立終態，不被晚到的 `complete` 或 `cancelled` 降級覆寫。
  - 提供純函式 `classifyOperationFailure`（維持與原 `web/main.js` 完全一致的診斷碼與文案）、`shouldRestoreOperationFocus` 與 `parsePracticeRange`（保留整數毫秒比對以消除 `65001ms` 秒數浮點往返誤差）。
  - `web/main.js` 採最小接線，保留 `async function operation(task)` 原簽名；`tests/unit/practiceRange.test.ts` 移除 regex/VM 切片直接匯入純函式；`tests/unit/storageCompletion.test.ts` 將匯入的純函式注入既有 VM context，不弱化任何斷言。
- **P2-A：[web/metronome-engine.js](../../web/metronome-engine.js)**
  - 提供純函式 `normalizeBpm`、`planMetronomeWindow`（lookahead `0.1s`、`maxLagSec = 0.15s`）、`drainDueVisualBeats`、`updateTapSamples`（`maxGapMs = 3000`、`maxSamples = 9`），以及 `createMetronomeLifecycle()`（封裝 `playGeneration`、`analysisGeneration`、單次消費 `ownSourceChanges` 與過期分析結果拒絕）。
  - `web/metronome.js` 採最小接線且避開開放中 PR [#307](https://github.com/sunpochin/dance-stamp/pull/307)／[#318](https://github.com/sunpochin/dance-stamp/pull/318) 集中修改的按鍵與拍號擴充區。
- 兩支新模組皆登錄於 `scripts/web-assets.ts` 的 `webFiles` 白名單，確保建置、本機伺服與離線包同步。
- 所有新純模組皆須通過嚴格 `tsc --strict --noImplicitAny --checkJs --noEmit`，待 PR #331 合併後能以最小成本改名為 `.ts`。

### 2. JS → TS 漸進遷移優先清單（須待 PR #331 合併後執行）

**前置依賴**：目前 `origin/main` 的 `tsconfig.json` 僅包含 `web/**/*.js`，且 `scripts/build-web.ts` 仍直接複製原始 `.js` bytes。在 [#330](https://github.com/sunpochin/dance-stamp/issues/330) / PR [#331](https://github.com/sunpochin/dance-stamp/pull/331) 合併前，**禁止**將既有 `web/*.js` 改名為 `.ts`。

合併後建議順序（依「純度 × 錯誤風險 × 開放 PR 衝突成本」排序）：

| 階段 | 候選檔案 | 理由 |
| --- | --- | --- |
| Phase 2-A（低衝突、高收益） | `web/operation-lifecycle.js`、`web/metronome-engine.js`、`web/pts-plan.js`、`web/pts-lifecycle.js` | 零 DOM 依賴、已具備完整 JSDoc／純測試，轉寫後可直接享受判別聯集與 `noImplicitAny`。 |
| Phase 2-B（核心純計算） | `web/timeline.js`、`web/beats.js`、`web/tempo.js`、`web/follow.js`、`web/audio-sync-dsp.js`、`web/local-audio.js` | 既有穩定純模組；不為重構改動行為，僅在對應開放 PR 清空後分批加嚴型別。 |
| Phase 2-C（資料與雲端邊界） | `web/library.js`、`web/storage.js`、`web/cloud-snapshot.js`、`web/cloud-sharing.js` | 涉及持久化與外部格式驗證，適合以嚴格型別搭配既有單元測試守護。 |
| Phase 3（DOM 控制器） | `web/metronome.js`、`web/follow-ui.js`、`web/cloud-ui.js`、`web/main.js` | 體積大且與最多開放 PR 重疊；應先抽離純邊界，最後才逐檔搬移 `.ts`。 |

### 3. 刻意不做的事（放棄的替代方案）

1. **在 PR #331 合併前將 `web/*.js` 改名為 `.ts`**：會破壞現行 `build-web.ts` 與 `app-coverage` 管線，並與開放中多張 PR 衝突。
2. **重寫整個 `web/main.js` 或導入多層 OOP Clean Architecture（Adapter/Facade/UseCase）**：違反 YAGNI 與本專案精簡邊界原則。
3. **更動既有穩定純模組（`timeline.js`、`beats.js`、`tempo.js`、`follow.js`、`audio-sync-dsp.js`）**：無重構收益且徒增回歸與合併衝突風險。
4. **改寫或刪減 `TECHNICAL.md` 歷史條目**：會破壞既有連結錨點並造成多 PR 合併衝突。
5. **弱化 `tests/unit/storageCompletion.test.ts` 的 VM 測試**：透過保留原函式簽名與注入匯入純函式，讓全數既有斷言維持原強度。

## 驗證與未驗證邊界

- **自動化驗證**：`tests/unit/operationLifecycle.test.ts`（窮舉 7×7 狀態事件矩陣與世代防護）、`tests/unit/practiceRange.test.ts`、`tests/unit/storageCompletion.test.ts`、`tests/unit/metronomeEngine.test.ts`、嚴格 `tsc --noImplicitAny --checkJs` 獨立檢查與完整 `bun run check`。
- **未驗證邊界**：本輪為純邊界抽離與最小接線，未執行實體手機（iPhone／Android）、原生 Safari 錄音／節拍器聲音聽感或完整 `test:coverage:app` 瀏覽器矩陣實測；上述項目如實標記為「未驗證」。
