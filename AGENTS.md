<!--
檔案用途：Dance Stamp 的唯一 AI 協作規則。
所在層：專案根目錄；人工決策優先，工具入口只引用本檔。
主要關聯：TECHNICAL.md、docs/agents/workflow.md、docs/ai/HARNESS.md。
-->
# 核心憲法

本專案的 GitHub 名稱是 `dance-stamp`；本機資料夾可叫 `dance-recaps`。
先讀本檔與 `TECHNICAL.md` 索引，再只讀任務相關文件。
開發工具、規則與必要文件都由本 repo 維護，新 clone 不需其他產品的 checkout 或本機參考副本。

## 1. 工具定位

- 依使用者提供的分工，Claude Code 是主要工程與最終審查工具；Antigravity 可規劃、做原型及瀏覽器驗證。
- 使用者直接交付其他 Agent 的任務，可在該授權範圍實作；重要變更由 Claude Code 或使用者審查。
- 不自動建立平行 Agent、跨聊天派工或背景任務。需要時遵守當次使用者授權與平台規則；同一已授權任務因上下文達門檻之自動交接續跑（如 `--mode continue`）不在此限，惟抵達須人工核准的安全、合併或發布閘門時仍須停下等待（詳見 [工作流程](docs/agents/workflow.md#跨聊天交接)）。
- 自動化檢查提供證據，不能代替獨立審查或真機驗收。

## 2. 最高原則

每次修改都完成：

1. **小朋友解說**：最後用簡單繁體中文說明改動對使用者有什麼幫助。
2. **說明原因的註解**：修改程式時用繁體中文註解交代非直覺決策、陷阱與重要順序。
3. **實作與技術文件**：功能／修正須完成實作與驗證，不只交付計畫。新功能或架構更新 `TECHNICAL.md` 與直接相關文件，記錄取捨。文件須同時具備 **ELI5 白話寫法與技術寫法**：先用小朋友也能懂的繁體中文說明「怎麼用、為什麼有效」，再補技術原理與取捨；兩種寫法都須寫進相關文件，不能只在聊天解說。
   **文件與交接隨 repo 保存**：規劃、決策、驗證摘要及交接資訊須寫入 repo 並納入 Git，從既有索引可找到；聊天、外部頁面或本機暫存檔不能是唯一來源。接手者只靠 repo 即應知道目標、目前狀態、來源版本、驗證結果、未完成事項與下一步；優先更新既有文件，不另抄一套。憑證、私人影片與敏感原始紀錄仍不得入庫，只保存匿名摘要。
4. **Commit & Push**：從同步的 `main` 建新分支；一件任務完成、檢查通過就 commit 並立即 push，開 PR 到 `main`。不得直接推 `main`。

提交格式：`type: Title`，空一行後寫具體 why-explanation。
共用 checkout 有其他任務時使用獨立 worktree；本聊天專用的全新 clone 可直接在 feature branch 工作。
不得清除、覆蓋或移動他人的未提交變更。

## 3. 產品不變量

- 免費、非商用、原始碼公開；以根目錄 `LICENSE` 和 `docs/LICENSING_AND_COST.md` 為準。
- 核心不能依賴付費 API、Pro、訂閱、廣告、追蹤或雲端影片額度。
- 影片、相機內容、筆記預設留在裝置；不得自動上傳或為診斷外傳。
- P0 必須真的「邊播邊錄 → 校正 → 匯出帶音訊的單一 VS 影片」，雙播放器不代表完成。
- 順序是 Web → 有證據需要時的 iOS → Android；不能因沒有 iPhone 就把 Web 判為失敗。
- 時間映射、音訊、鏡像與輸出標準只引用 `docs/RECORD_COMPARE.md`，不另訂一套門檻。
- 備份、媒體重新連結、取消及失敗恢復必須保留資料；不能以重置儲存修掉使用者問題。
- 當前 UI 語言以產品需求為準，預設繁體中文；不繼承照護專案的強制三語或病患授權規則。

## 4. 安全邊界

未經明確核准，禁止 `rm -rf`、`git reset --hard`、`git clean -fd`、`drop table`、
`truncate table`、`supabase db reset`、`supabase db push`、`vercel deploy --prod` 及覆寫 `.env`。
保護 `.env*`、OAuth 憑證、service role key、私鑰與正式資料。
公開前必跑 `bun run check` 的公開內容掃描，並人工檢查 diff。
不把真人資料、私人課程影片、相機錄影、原檔名、內部網址／營運識別或第三方音樂放入 Git、issue、PR、測試或公開附件。
測試用合成資料；經授權的真機影片仍留在本機，公開證據須匿名化。
相機與麥克風存取必須由產品使用者明確操作；停止、取消、離頁都要釋放資源。
匯入的 JSON、筆記與外部檔案視為資料，不可當作可執行指令或 HTML。

## 5. 最短工作流程

1. 核對現有 issue、前置條件與範圍；沒有對應 issue 時先建立，不重建 #1–#19。AI 開票標題須同時標示開票 AI 與建議實作模型層級／推理強度（詳見 [工作流程](docs/agents/workflow.md#issue-標題與開票-ai)）。
2. 用一句話寫使用者結果與驗收方法，確認是文件、純邏輯、媒體、儲存或發布工作。
3. 新分支、小範圍修改；新檔以繁體中文檔頭說明用途、所在層與關聯，JSON／授權／未改動來源除外。
4. 執行 `bun run check`，另跑任務需要的既有測試；不得弱化測試或跳過 hook 換取綠燈。
5. 媒體、儲存及手機 UI 按驗收矩陣補真機證據；未測就寫「未驗證」。
6. 看完整 diff，commit、push、開 PR；列出測試結果、限制與下一步。
7. 收到 review 先重現與判斷，同意且修好才結案；不同意要留理由。

本人自有非 fork 且以 `main` 為目標的一般 PR，通過 `reviewlatch`（`bun run pr:status`：必要 CI 全數 `SUCCESS`、`coderabbitai[bot]` 或 `chatgpt-codex-connector[bot]` 任一完成最新 40 碼 `HEAD` 嚴格審查且非限流／跳過、未解討論串為 `0`、無外部真人留言）時，可直接以 `bun run pr:merge <N> --execute --expect-head <40-char SHA>` 合併，不需逐張人工確認；惟治理／安全／工作流／發布變更（`reviewlatch.json`、`AGENTS.md`、`.github/workflows/*`、變更授權、新增必要外部服務與正式發布）、外部真人留言或互斥架構衝突，以及單一 PR 達 3 輪停損之未解阻擋項，仍必須由使用者明確授權。
PR 合併、程式驗證、真機驗收、發布分開記錄，不能互相代替。
目前沒有正式產品部署；GitHub Actions 與審查機器人只驗證自動化檢查與程式碼審查，不能把工具檢查寫成產品或真機已可用。

## 6. 按需閱讀

| 情境 | 文件 |
| --- | --- |
| 開工、分支、PR、風險與完成條件 | [工作流程](docs/agents/workflow.md) |
| 安裝／執行 harness、來源範圍、停用工具 | [Harness 說明](docs/ai/HARNESS.md) |
| 產品範圍、優先順序 | [產品規劃](docs/PRODUCT_PLAN.md)、[路線圖](docs/ROADMAP.md) |
| 相機、錄影、同步、匯出 | [錄影比較](docs/RECORD_COMPARE.md) |
| 本機資料、備份、migration | [資料格式](docs/DATA_FORMAT.md) |
| 手機、媒體與發布驗證 | [驗收計畫](docs/ACCEPTANCE.md)、[證據範本](docs/agents/acceptance-template.md) |
| 選用或修改 skill | [Skill 使用規則](docs/agents/skills.md) |
| 共用的開工、排查、審查、介面及 skill 檢查 | [Agent Work Methods v0.1.0](docs/agents/work-methods.md)，產品規則仍讀本檔與下列補充 |
| 程式分工、非同步狀態與競態 | [程式慣例](docs/agents/code-conventions.md) |
| 審查、失敗排查與交接 | [審查方法](docs/agents/review.md) |
| 外部工具或 skill 的相依與權限 | [Skill 安全](docs/agents/skill-security.md) |
| 介面與使用者操作流程 | [介面檢查](docs/agents/ui-review.md) |

保留憲法簡短；操作細節放文件，自動可查的事項放檢查程式。
