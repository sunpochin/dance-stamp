<!-- 檔案用途：記錄活體 ARCHITECTURE.md 拆分、TECHNICAL.md 唯讀編年封存與零衝突知識分層決策。所在層：架構決策紀錄。主要關聯：ARCHITECTURE.md、TECHNICAL.md、AGENTS.md、scripts/project-state.ts。 -->
# ADR 0002：活體架構地圖（`ARCHITECTURE.md`）與 `TECHNICAL.md` 唯讀編年封存

- **狀態**：採用（2027-01-02）
- **關聯議題**：[#362](https://github.com/sunpochin/dance-stamp/issues/362)（延續 [ADR 0001](0001-state-machine-boundaries-and-ts-roadmap.md)）

## 背景與問題

隨著功能快速推進，根目錄 [TECHNICAL.md](../../TECHNICAL.md) 已累積至 **440,961 bytes（1,921 行，約 13–14 萬 tokens）**。現行流程同時存在兩個嚴重的反 AI-Native 結構瓶頸：

1. **開工認知過載（Context Bloat）**：根憲法 `AGENTS.md` 與各 AI 工具入口皆要求開工先讀 `TECHNICAL.md`，導致每次對話一啟動就耗費十餘萬 tokens 在歷史測試收據、早期 commit SHA 與過渡性實驗流水帳上，稀釋當前有效架構邊界的注意力。
2. **100% 中央檔案合併衝突（Merge Conflict Hotspot）**：既有習慣要求每張功能或修補 PR 都在 `TECHNICAL.md` 頂端第 4–6 行插入一段新紀錄，導致所有平行開發的 PR（如近期的 6 張開放 PR）100% 在 `TECHNICAL.md` 發生合併衝突。

同時，[ADR 0001](0001-state-machine-boundaries-and-ts-roadmap.md) 已明定**不得刪減或改寫 `TECHNICAL.md` 既有歷史條目**，以免破壞歷史 PR、issue 與證據文件的既有連結錨點。

## 小朋友也懂的說明

想像教室裡有一本已經寫了 1,900 頁的超大班級日記（`TECHNICAL.md`）。以前規定每個新來的同學（AI 小幫手）動手做事之前都要先把整本大日記從頭讀完，而且每個人做完一件事都要擠到日記「第一頁第一行」搶著寫心得，結果大家不但讀到頭昏眼花，還天天在第一頁撞在一起卡住。

現在我們不撕掉舊日記的任何一頁（所有舊連結跟歷史紀錄都完整留著當參考書），而是另外畫一張**薄薄一頁、永遠不超過 16 KB 的「教室最新平面圖」（`ARCHITECTURE.md`）**，再配一顆**不用 0.1 秒就能自動點名的按鈕（`bun run state`）**。以後大家開工只要看這張薄平面圖就能馬上找對位置；真的改變教室大格局時，每個人各自寫一張獨立編號小卡片放進 `docs/adr/` 抽屜，再也不用在舊日記第一頁排隊撞車！

## 技術決策

1. **新增精簡活體架構索引 [ARCHITECTURE.md](../../ARCHITECTURE.md)（硬上限 `<= 16 KiB`）**：
   - 只收錄**當前有效**的核心不變量、高頻 UI／音訊護欄、`web/` 五層執行期職責邊界、建置／檢查入口與知識分層規約。
   - **刻意不在 `ARCHITECTURE.md` 硬編碼完整 `web/*` 逐檔清單**，避免每次新增功能模組又演變成新的中央合併衝突點。
2. **新增零依賴唯讀即時盤點工具 [scripts/project-state.ts](../../scripts/project-state.ts)（`bun run state`）**：
   - 直接從磁碟即時掃描 `web/` 分層統計、`scripts/web-assets.ts` 白名單同步狀態、`tests/unit/` 與 `tests/browser/` 規模及 `docs/adr/` 清單，支援人類摘要與 `--json` 機器可讀輸出。
   - **不落地常駐生成檔（如 `project-state.json`）入 Git**，徹底杜絕生成檔在多分支間引發額外衝突。
3. **將 [TECHNICAL.md](../../TECHNICAL.md) 轉為「唯讀歷史決策編年紀錄」**：
   - 100% 保留既有 1,921 行正文與所有 Markdown 標題錨點，僅於檔頭標示其轉為唯讀歷史編年紀錄。
   - 開工預設不再整份載入 `TECHNICAL.md` 或 `docs/evidence/*`，僅在追查特定歷史議題時以 `rg` 按關鍵字檢索。
   - 一般功能與修補 PR 將雙軌（ELI5＋技術）說明寫入直接相關的功能規格文件、程式碼繁體中文 why-comments 與 PR 摘要，**不再往 `TECHNICAL.md` 頂部追加流水帳**；跨模組重大架構變更則新增獨立 `docs/adr/NNNN-*.md`。
4. **更新規則入口與自動化契約測試**：
   - 同步更新 `AGENTS.md`、工具薄轉接檔、`skills/repo-onboarding/SKILL.md`、`docs/adr/README.md`、`CONTRIBUTING.md`、`.github/PULL_REQUEST_TEMPLATE.md`、`README.md`、`README.zh-TW.md` 與 `scripts/check-harness.ts`（納入 `ARCHITECTURE.md` 本地連結檢查）。
   - 新增 `tests/unit/projectState.test.ts` 強制驗證 `ARCHITECTURE.md` 位元組上限（`<= 16 KiB`）、雙軌說明段落、`project-state.ts --json` 輸出欄位（`layers`/`tests`/`adrs`）、L1 零瀏覽器全域與匯入邊界及 `webFiles` 零漏登。

## 刻意不做的事（放棄的替代方案）

1. **刪減、搬移或截斷 `TECHNICAL.md` 既有內容**：會破壞既有 PR／issue 錨點並違反 ADR 0001。
2. **將 `project-state.json` 寫入 Git 並由 pre-commit 自動更新**：每張新增檔案的 PR 都會改動同一份 JSON，製造新的合併衝突源；改為 `< 100ms` 動態唯讀執行更乾淨。
3. **放寬雙軌文件（ELI5＋技術）或繁體中文 why-comments 要求**：瘦身的是「重複載入的歷史流水帳」，而非犧牲可維護性與人類可讀性。

## 驗證與未驗證邊界

- **自動化驗證**：`tests/unit/projectState.test.ts`、`scripts/check-harness.ts`、`bun run state -- --json` 與完整 `bun run check`（含 `check-public`、`test:unit`、`typecheck`、`lint`、`build`）；開工必讀文件體積由 `origin/main` 的 `AGENTS.md + TECHNICAL.md`（`454,118 bytes`）降至 `AGENTS.md + ARCHITECTURE.md`（`22,274 bytes`，縮減約 **20.4×**；單看架構索引則由 `440,961 bytes` 降至 `8,560 bytes`，縮減約 **51.5×**）。
- **未驗證邊界**：本變更純屬開發知識架構與唯讀盤點 CLI，未變動 `web/` 執行期產品程式碼，因此未執行實體手機、Safari 或影音匯出真機驗收（如實標記「未驗證」）。
