<!-- 檔案用途：記錄 #259 開練逐步準備引導、單次跟跳隔離與完整備份 Library v3（preparations）資料契約決策。所在層：架構決策紀錄。主要關聯：ARCHITECTURE.md、docs/DATA_FORMAT.md、docs/PRACTICE_SESSIONS.md、web/preparation.js、web/library.js。 -->
# ADR 0003：開練逐步準備引導與完整備份 `Library` v3（`preparations`）資料契約

- **狀態**：採用（2027-01-03）
- **關聯議題**：[#259](https://github.com/sunpochin/dance-stamp/issues/259)、PR [#267](https://github.com/sunpochin/dance-stamp/pull/267)（與 [#351](https://github.com/sunpochin/dance-stamp/issues/351) 多角度欄位共用 v3）

## 背景與問題

舞者開啟一支教學影片後，常因目標片段太長或還沒做好心理與空間準備而遲遲不敢按下播放跟跳。既有桌面預覽缺乏「先設定完整目標與自選 8 拍起步 → 依情境單步準備 → 播放一次並由本人確認有沒有跟跳」的獨立引導與本機紀錄流程。

同時，這項功能會新增 `preparations` 資料表，牽動完整備份格式升版、既有貼近 10 MiB 上限的 v1／v2 舊庫相容、單次播放狀態隔離、多角度切換草稿保護，以及分享封套隱私邊界。依 [ADR 0002](0002-live-architecture-and-technical-chronicle-freeze.md) 規範，跨模組資料格式與狀態機決策應落地於獨立 ADR，而非追加至唯讀歷史編年 `TECHNICAL.md`。

## 小朋友也懂的說明

以前一打開練舞影片，整段舞好像一座大山，常常不知道要從哪一拍開始，很容易看一看就關掉。現在首頁多了一個「準備練舞」按鈕，幫你把大山拆成兩張小卡片：**一張記住「整段想學會的目標」，另一張記住「今天就先跟著跳 8 拍的小起步」**。

按下開始後，畫面一次只給你一個小步驟（像是先挑地方、喬好手機），做完再去播一次，跳完由你自己勾選「我有跟跳」或「今天先休息」——電腦不會幫你打分數，也不會因為影片播完就偷幫你算完成。如果想設提醒，它只會幫你把字準備好，讓你自己貼進手機的「提醒事項」，網站不會自己發通知，也不會把你的私人準備日記傳給別人或夾進 QR 小卡裡。

## 技術決策

1. **完整備份升為 `Library.schemaVersion = 3`（IndexedDB store 維持 version `1`）**：
   - 於 `Library` 新增 `preparations` 陣列，保存穩定 ID 的準備快照（目標起訖、起步起訖、情境、地點、步驟進度、本人回報與熟練自評，皆採原片整數毫秒，不推算固定秒數等於幾拍）。
   - v1／v2 舊資料僅於記憶體中補上空 `preparations: []`，成功寫入交易後才升版；原片 Blob 不搬移。
   - **貼近上限舊檔相容**：對 `kind === 'backup' && schemaVersion === 3 && preparations.length === 0` 的空準備表外殼，排除固定 **18 bytes** 的 `,"preparations":[]` 計額，讓原本貼近 10 MiB 上限的 v1／v2 本機庫與備份仍可開啟、保存、備份並原樣重匯；超限舊檔、空白灌水與含準備內容的 10 MiB 以上備份仍嚴格拒絕（詳見 [DATA_FORMAT.md](../DATA_FORMAT.md)）。
   - 與 [#351](https://github.com/sunpochin/dance-stamp/issues/351) 的選填 `role`／`angleLabel` 欄位共用 `schemaVersion: 3`，不另開額外版本號。
2. **嚴守分享與隱私邊界**：
   - `createShare` 與離線 QR 小卡匯入封套（`qrCardToShareLibrary`）皆維持 `kind: 'share'`、`schemaVersion: 2`，自動排除 `role`／`angleLabel`，且 `preparations` 一律保持空陣列 `[]`（絕不外帶私人準備進度、地點或本人回報）。
   - 個人 Google Drive 單筆接續雲端快照（`web/cloud-snapshot.js` 的 `selectedPractice`）內層採用 `validateBackup` 產出之 `kind: 'backup'`、`schemaVersion: 3`（保留本人視角欄位 `role`／`angleLabel`），並明確將 `preparations` 清空為 `[]`，不跨裝置外帶私人準備紀錄；雲端影片分享（`web/cloud-sharing.js`）僅傳送單一影片 Blob，不含 `Library` JSON。
3. **執行期分層與 L1 純邏輯契約**：
   - 新增零 DOM、零網路、零全域副作用的 [web/preparation.js](../../web/preparation.js)，明確登記於 [scripts/project-state.ts](../../scripts/project-state.ts) 的 L1 `PURE_AND_DOMAIN` 白名單，使同樣位於 L1 的 `web/library.js` 符合 [ARCHITECTURE.md](../../ARCHITECTURE.md) 單向依賴契約。
   - [web/preparation-ui.js](../../web/preparation-ui.js) 負責目標表單、單步進度、練後回饋與 `reset()` 狀態清理（屬 L5b UI 層），`web/main.js` 僅接入既有 `saveData`、`operation()` 與可中止的播放控制器。
4. **單次跟跳狀態隔離與跨功能草稿保護**：
   - 「先看／跟跳一次／完整目標」透過獨立 `practiceOnce` 區間停在終點 B，不改寫雙片比較的 A/B 範圍，且於 `startPracticeLoop`、`startRamp`、`resetRamp` 與 `stopPractice` 清除；播放結束不等同已跟跳，須由使用者明確勾選確認。
   - 範例模式（`demoActive`）下唯讀顯示真實筆記、停用所有準備寫入，並在清除範例時呼叫 `preparation.reset()`。
   - 準備模式會同時顯示 `#angle-switcher` 與 `.move-angle-bar`，因此 `switchReferenceAngle()` 與 `evaluateAngleSwitchGuard()` 必須納入 `preparation.dirty()`（擋下未保存的目標或回饋草稿並導向對應輸入焦點），避免未綁定影片的草稿被靜默改綁或清掉標記選單。

## 刻意不做的事（放棄的替代方案）

1. **以固定秒數猜測 8 拍，或依播放次數／播完自動判定「已跟跳」**：不同舞曲 BPM 與練習習慣差異極大，自動認定違背「本人確認」與「不打分數」產品原則。
2. **將網站提醒做成推播／排程或需要帳號的跨裝置同步**：會引入後端、帳號或權限負擔，違反免費、Local-First 與零自動外傳不變量。
3. **輸出降版為 v2 的完整備份，或把 `preparations` 夾進 `kind: 'share'` 分享包**：降版會靜默丟失回報紀錄，夾帶則會外洩私人準備與地點資訊；舊版程式拒絕 v3 時應保留升版前備份與原片。
4. **往唯讀歷史編年 `TECHNICAL.md` 追加 `#259` 段落**：改以本 ADR 與 [PRACTICE_SESSIONS.md](../PRACTICE_SESSIONS.md)、[DATA_FORMAT.md](../DATA_FORMAT.md) 記錄，遵循 ADR 0002 消除多 PR 合併衝突。

## 驗證與未驗證邊界

- **自動化驗證**：`bun run check`（含 `check-harness`、`check-public`、`tests/unit/preparation.test.ts`、`tests/unit/multiAngleMoves.test.ts`、`tests/unit/projectState.test.ts`、`tests/unit/backupImport.test.ts`、`tests/unit/qrNoteCard.test.ts` 等完整單元測試、`typecheck`、`lint`、`build`）與隔離合成操作證據（[PRACTICE_SESSIONS.md](../PRACTICE_SESSIONS.md)）。
- **未驗證邊界**：實體 iPhone 17e、原生 Safari 播放與音訊、系統「提醒事項」通知送達、真人開練行為與長期練習習慣效果均標記為「未驗證」，工程檢查與 CI 綠燈不得代簽。
