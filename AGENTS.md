<!--
檔案用途：Dance Stamp 的唯一 AI 協作規則。
所在層：專案根目錄；人工決策優先，工具入口只引用本檔。
主要關聯：ARCHITECTURE.md、docs/adr/README.md、docs/agents/workflow.md、docs/ai/HARNESS.md。
-->
# 核心憲法

本專案的 GitHub 名稱是 `dance-stamp`；本機資料夾可叫 `dance-recaps`。
先讀本檔與 [ARCHITECTURE.md](ARCHITECTURE.md) 活體架構地圖（需要模組／測試即時清單時執行 `bun run state`），再只讀任務直接相關文件；[TECHNICAL.md](TECHNICAL.md) 為唯讀歷史決策編年紀錄，僅於排查歷史議題時按關鍵字檢索，不整份載入上下文。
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
3. **實作與技術文件**：功能／修正須完成實作與驗證，不只交付計畫。一般功能與修補直接更新對應領域規格文件、程式註解與 PR 摘要；跨模組重大架構或狀態機／資料邊界變更則新增獨立 ADR（[docs/adr/](docs/adr/README.md)）或必要時更新 [ARCHITECTURE.md](ARCHITECTURE.md)，**不再往唯讀歷史編年 [TECHNICAL.md](TECHNICAL.md) 頂端追加流水帳**（消除多 PR 合併衝突）。文件須同時具備 **ELI5 白話寫法與技術寫法**：先用小朋友也能懂的繁體中文說明「怎麼用、為什麼有效」，再補技術原理與取捨；兩種寫法都須寫進相關文件，不能只在聊天解說。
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

合併、發布、變更授權與新增必要外部服務都需要使用者明確授權。
PR 合併、程式驗證、真機驗收、發布分開記錄，不能互相代替。
目前已有桌面 Web 預覽模組（`web/`）、GitHub Actions CI（`harness`、`linux-install-restart`、`app-coverage`）及 ReviewLatch／機器人審查設定，但尚無正式線上發布部署；自動化 CI 與機器人審查僅提供工程證據，絕不能代替真機驗收、正式發布核准或宣稱產品完整可用。

## 6. 跨模型互相審查與合入規則（Cross-Model Review & Merge Protocol）

> **白話說（小朋友也懂）**：寫程式的 AI 不能自己改完就自己蓋通過章！每張 PR 都要先過門鎖設定（`reviewlatch.json`）指定的外部審查或跨廠商不同模型檢查；就算所有跨廠商通道都在冷卻，也只有在低風險、沒卡門鎖、沒未決外部真人留言時，才能請至少兩位零歷史乾淨上下文的新同學（至少一位達高階推理等級）針對最新 40 碼版本號挑錯。嚴重問題（`P0`／`P1`／`impact-class`）必先歸零，最多修 3 輪就停損請示，遇到外部真人留言或高風險改動也立刻停下；等人類明確授權合入時，先用純唯讀的 `bun run pr:status` 確認過關，再用 `--match-head-commit` 鎖定審過的版本號合進 `main`。

- **禁止自我放行與鎖定外部閘門（Fail-Closed）**：實作或修復方同上下文不得自行蓋章放行。每張 Open PR 須遵守 [reviewlatch.json](reviewlatch.json) 定義之審查閘門（不重複寫死 `review.kind`、`logins` 或 `minimum`，以該檔為單一來源，避免與設定變更脫節）；若設定要求鎖定審查或外部機器人，採 **fail-closed**：未觸發、冷卻或未通過時，因 ReviewLatch v1（`bun run pr:gate`／`pr:status`）依 `reviewlatch.json` 判定而非讀取豁免 label，未經擁有者親自調整設定或於 GitHub UI 人工合併（Agent 禁止自行變動 `codex-review-waived` 等豁免 label、偽造 commit status 或繞過閘門），一律停下回報；本公開倉（另設 `.coderabbit.yaml` 自動審查）亦不得在 PR、留言或討論串回覆中主動發送外部 Codex 或 Gemini 機器人的提及／斜線觸發指令（除非使用者明確 opt-in）。
- **跨廠商有序降級鏈**：當未被鎖定外部 bot gate 阻擋，而應適用之外部審查機器人全數冷卻、限流或條件略過時，依序降級並於 PR 誠實揭露實際審查模型、審查 40 碼 `HEAD` SHA、降級原因與驗證證據：（1）優先改走已訂閱之**跨廠商唯讀 CLI**（如唯讀 `plan` 沙盒模式之內建 Claude CLI、獲授權時之唯讀 `codex exec --sandbox read-only --ephemeral` 或備援唯讀 Claude CLI，結束後確認 `git status --porcelain` 為空）；（2）**Option B 同廠商多模型降級（嚴格限定）**：僅當**全部**跨廠商機器人與唯讀 CLI 皆不可用，且屬本人自有同倉分支控制 PR（`sunpochin/dance-stamp`、`isCrossRepository === false`、非外部貢獻者）、**非 Tier 2 紅線／非治理／非安全／非 CI／非發布**、無鎖定外部 bot gate、且 `0` 則未裁決外部／真人留言時，才允許 **>= 2 個零實作歷史乾淨上下文、彼此不同且均不同於實作／修復方的模型**（**至少 1 個達 `Neon High`／`Carbon` 高階推理等級**，禁止單一 `pro`／`flash` 或僅用輕量模型互審）共同審完最新 40 碼 `HEAD` SHA。涉及安全性、紅藍對抗、關鍵規格或基準實驗時禁止 Option B 同廠商自證。
- **阻擋分級與 3 輪停損**：`P0`、`P1` 與 `impact-class` 有效 findings 為硬性 PR 合併阻擋項（程式／邏輯修改須補回歸測試，純文件／設定修正以對應檢查與人工核對驗證；判定誤報須留具體驗證理由）；非 `impact-class` 之 `P2`／`P3` 項目可於本輪範圍內修淨，或記錄理由並建立後續 issue 追蹤。自動審查與修復迴圈最多 **3 輪停損**（`MAX_AGY_REVIEW_ROUNDS = 3`）；達 3 輪仍有未解阻擋項或出現爭議意見時立即停下交使用者裁決。
- **人工停等紅線與鎖定 HEAD 合入閘門**：預設停在可審查 PR，未經使用者明確授權不得合併。凡遇 PR 或關聯 Issue（`Fixes`／`Closes`／`Refs #N`）出現**尚未經使用者裁決之外部／真人留言**（非受信任 bot 白名單或 bot 內引用之真人文字）、外部貢獻者／Fork PR、鎖定外部 bot gate 阻擋，或涉及治理／規則／CI／安全／憑證／發布／**Tier 2 紅線**（合併與發布授權邏輯、信任邊界、TOCTOU、對抗性 bypass、狀態機、OS sandbox、因果基準實驗），一律**立即停下等待擁有者人工裁決**。當使用者明確授權合入時，須先確認同步最新 `main`（若 merge／rebase 產生新 `HEAD` SHA，該最新 40 碼 `HEAD` SHA 須重新通過 `bun run check`、必要測試、[reviewlatch.json](reviewlatch.json) 定義之 `requiredChecks`（目前為 `harness`／`linux-install-restart`／`app-coverage`）及獨立審查覆核，且未解 review threads 為 `0`），再執行純唯讀 `bun run pr:status <PR>`（ReviewLatch v1 已移除 `pr:merge` 寫入命令與 `mergeMethod` 欄位；`pr:gate` 僅供 `purpose: 'review'` 審查前檢查，不核對 `requiredChecks`／`mergeable`／`mergeState`／`release`／`dependents`，合併前必須改跑 `pr:status` 以完整核對允許的 `baseBranches`、`requiredChecks`、`mergeable`、`mergeState`、`release`、`changesRequested`、`review`、未解 `threads` 與 `dependents` 條件）確認 exit code 0 後，以 `gh pr merge <PR> --merge --match-head-commit <40-char SHA>` 鎖定 `HEAD` 合入；嚴禁無鎖版 `gh pr merge`、`--auto`、未授權 squash 及 API 合併（[mergeGuard.ts](scripts/mergeGuard.ts) 僅為舊版指令判斷規則與單元測試模組，目前 `.claude/settings.json`／`.codex/hooks.json` 的現役 `PreToolUse` hook 僅啟用 `destructive-guard.sh`，見 [HARNESS.md](docs/ai/HARNESS.md)）。
- **規則隨 Repo 保存**：上述規範連同 [reviewlatch.json](reviewlatch.json)、[mergeGuard.ts](scripts/mergeGuard.ts) 固定寫入本倉並納入 Git，不依賴特定開發機的私人全域設定，確保新 clone、遠端 VM 與所有環境行為一致；產品審查補充見 [審查方法](docs/agents/review.md)。

## 7. 按需閱讀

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
