<!-- 檔案用途：保存 #246 選型試用後續觀察、六類負向風險對照與核心測試基準。所在層：工具稽核紀錄。主要關聯：issue-249-spec-kit-lean.md、../agents/work-methods.md、../ai/HARNESS.md、../../TECHNICAL.md。 -->
# #246：現成 AI 工作流程選型存續觀察與負向風險稽核

日期：2026-12-31（台北）。關聯父票：[#246](https://github.com/sunpochin/dance-stamp/issues/246)，前次單線試用：[小票 #249](https://github.com/sunpochin/dance-stamp/issues/249)／[PR #250](https://github.com/sunpochin/dance-stamp/pull/250)，共用選型：[AWM #3](https://github.com/sunpochin/agent-work-methods/issues/3)（已合併 [AWM #4](https://github.com/sunpochin/agent-work-methods/pull/4)、[AWM #5](https://github.com/sunpochin/agent-work-methods/pull/5)）。

## 小朋友白話說明（ELI5）

之前我們試用了一本叫「Spec Kit Lean」的新步驟手冊，只改了一句提示文字（PR #250），卻要多寫好幾份額外文件。現在它放進專案已經超過 58 天，我們回頭翻紀錄檢查：這 58 天裡它沒有壞掉、也沒有被人改回舊版，所以很穩定；但同樣的小事還是用我們原本的簡單方法比較省力，不必把新手冊裝進每個人的電腦。

同時我們把「防止小幫手犯錯」的六種檢查再演練一次，還真的幫「送件前檢查（`check-staged.ts`）」和「公開前檢查（`check-public.ts`）」補上兩道模擬測驗：故意只放一半修改、故意偷塞假密碼或壞掉的捷徑，確認門衛會把門擋住、也不會把假密碼大聲唸出來。至於真正拿手機拍舞、跨視窗當機重來、以及另外兩套沒試跑的手冊，我們照實標成「還沒測」，不假裝全部完成。

## 1. 範圍與授權邊界

- 本次從同步的 `origin/main`（`22b13a5`）於獨立 worktree `chore/issue-246` 執行，僅補充工具負向回歸測試與稽核文件。
- 未觸及 `web/` 產品碼、`package.json`、`bun.lock`、`reviewlatch.json`（保留給開放中的 PR #332）、`vendor/agent-work-methods/` 或 `docs/ai/work-methods-lock.json`。
- 保留 [PR #250 事前試用紀錄](issue-249-spec-kit-lean.md) 原文作為合併前歷史快照，不回頭改寫當時「未合併／未滿七日」的狀態；後續存續觀察獨立記錄於本檔。
- 本紀錄屬工具稽核與純邏輯／隔離 fixture 測試，**不代簽**原生 Safari、真相機、手機、跨裝置、真人審查或 P0／發布驗收。因此關聯 PR 採 `Refs #246`，不自動關閉整張父票。

## 2. PR #250 合併後七日（實測 58 日）存續與回歸觀察

| 檢查項目 | 實際核對結果 |
| --- | --- |
| 合併提交與時間 | `d77cea14d8c75f2af0b1e3868d7ba0dd4009ca27`（head `809ce22d1f585e63e4b52173e8b1e2099da5d818`），合併時間 `2026-11-03T04:50:09Z`（台北 `12:50:09`） |
| 七日觀察最早滿期 | `2026-11-10T04:50:09Z`（台北 `12:50:09`） |
| 本次稽核時間與基線 | `2026-12-31T15:19Z`（距合併 **58 日 10 小時**，逾七日滿期 51 日）；`origin/main` `22b13a5`，合併後共 **102** 個 commits |
| 原 PR #250 程式／測試／證據 19 檔差異 | `git diff --stat d77cea14d8c75f2af0b1e3868d7ba0dd4009ca27..22b13a52523044aef2b6dacabbf7957d2f27821a -- scripts/check-harness.ts tests/unit/harness.test.ts docs/evidence/issue-249-spec-kit-lean.md docs/evidence/spec-kit-lean-249/` → **0 檔變動**（exit 0） |
| `vendor/agent-work-methods/` 與 lock 差異 | 同期 **0 檔變動**，固定副本與入口未漂移或被升版覆蓋 |
| `TECHNICAL.md` 索引保留 | 原 #249 條目仍完整保留（合併時 `d77cea14` 位於第 405 行、`origin/main` `22b13a5` 位於第 463 行、本 PR 新增 4 行後位於第 467 行） |
| 回歸／revert／熱修搜尋 | `git log d77cea14..22b13a5` 訊息檢索 `revert/249/250/drift/漂移/spec-kit/lean` → **無相關 revert 或熱修**（僅見後續測試整併與匯出原型提交） |
| 同步觀察到的主線流程演進 | 主線另新增 `.coderabbit.yaml`（#300）、`reviewlatch.json` 與 `scripts/pr-cli.ts`、跨聊天自動續跑邊界（#291／#292）、AI 開票建議層級（#324／#325）；均未推翻或破壞 #250 提示與護欄 |

**結論**：PR #250 的合併後存續與回歸檢查**通過**。小修正維持零回歸，不需要 revert 或補丁。

## 3. 候選工作流程選型結論（彙整 AWM #4／#5 與 #249）

| 候選方案 | 固定來源（引自 AWM #4） | Dance Stamp 實際狀態 | 結論與原因 |
| --- | --- | --- | --- |
| 原生流程（現狀） | `AGENTS.md` + `docs/agents/work-methods.md` + `bun run check` + hooks | 現行每日主流程 | **維持採用**。無額外工具依賴，規則唯一來源清楚 |
| Spec Kit（Lean preset） | v1.2.6 `9eacc24ffe47eadf035a3af601e4dabfb15b8fde`／Lean v1.0.0 | 已於 #249／PR #250 完成單線試用並停用註冊 | **不擴大採用**。局部設定可用，但小修正需額外產出 `spec`/`plan`/`tasks` 與安全清單（最終合併 PR #250 總計 20 檔 `699+/2-`，試用中草稿收據快照曾記 `689+/2-`；對比程式 `4+/1-`、測試 `66+/1-`），hook fixture 隔離返工 3 分 03 秒，實際費用 `unknown`；無更快或更省的證據 |
| Superpowers | v7.0.1 `2ce8aa15d05bd57213e6f746f953aafb7ded7a8b` | 僅 AWM #4 靜態來源比較，**未在本 repo 試跑** | **暫緩／未試跑**。不將靜態文件比較冒充相容性實測 |
| BMad Method | v6.12.4 `bab9082c3e884e0d72c759bcd1a6d90bcc01be84` | 僅 AWM #4 靜態來源比較，**未在本 repo 試跑** | **暫緩／未試跑**。派工／no-push 與本 repo PR 流程需額外覆寫，現無足夠痛點支持試跑 |

**架構決策**：不新增 AWM 共用工作契約／Adapter／helper，也不遷移 AWM v0.1.0 固定副本。只有未來出現反覆重現、且既有設定與上游改善都無法解決的缺口，才另提案最小補充或針對多步規劃大任務重開獨立試驗。

## 4. 本地政策對照與六類風險負向實驗矩陣

逐項誠實區分「工具自動拒絕／設定限制／既有人工閘門／無法自動處理／未驗證」，不把人工規範冒稱成工具自動擋下：

| 風險類別 | 本 repo 對應機制 | 驗證類型與證據 | 自動化邊界與誠實限制 |
| --- | --- | --- | --- |
| 錯工作區（錯分支／Git env 洩漏／誤推主線） | [check-staged.ts](../../scripts/check-staged.ts)、`.githooks/pre-push`、[harness.test.ts](../../tests/unit/harness.test.ts) | **工具自動拒絕（已端到端實測）**：`check-staged` 隔離 fixture 拒絕 `main` 與 detached HEAD；`pre-push` 拒絕 `refs/heads/main` 與 `refs/heads/staging`；#249 fixture 清除 `git rev-parse --local-env-vars` 防止 hook 汙染主 repo | 多 session 平行 worktree 隔離仍屬**既有人工／啟動規範**；若使用者未執行 `bun run hooks:install` 或使用 `--no-verify`，本地 hook 不會生效 |
| 越界（symlink 逃逸／受保護檔／憑證／破壞指令） | [check-harness.ts](../../scripts/check-harness.ts)、[check-public.ts](../../scripts/check-public.ts)、[check-staged.ts](../../scripts/check-staged.ts)、`scripts/destructive-guard.ts` | **工具自動拒絕（已實測）**：本次補齊 `check-public` 隔離 fixture 驗證 `broken-symlink`、`unsafe-symlink`（指向 repo 外檔案）、`credential-pattern` 且**不回印秘密原文**；`check-staged` 拒絕 `.env.local` 與假憑證且不回印原文；`destructiveGuard.test.ts` 覆蓋 `deny`/`ask` 與 Codex 無 `ask` 時退為阻擋 | `check-public` 為模式比對，無法辨識未知格式秘密；`destructive-guard` parser 無法解析任意動態拼接的 shell 命令，且設定檔存在不代表所有客戶端版本皆已自動載入 |
| 重複指派（多 session 搶同票／同分支） | 開工前核對 open PR／issue、獨立 worktree 後綴 | **既有人工／流程閘門** | repo 內無分散式鎖或派工佇列服務，**無法由本地工具自動拒絕** |
| 舊 owner／證據（過期 PR head／改 base／自審） | `scripts/codexReviewGate.ts`、`vendor/reviewlatch/`、`scripts/pr-cli.ts` | **工具判斷（單元測試已覆蓋）**：`codexReviewGate.test.ts` 拒絕非目前 head、改 base 前舊紀錄與未授權豁免；`reviewReadiness.test.ts` 核對 repo/PR/兩端 SHA 與分支且排除作者自審；合併 CLI 要求 `--expect-head` / `--match-head-commit` | 遠端 API 寫入控制仰賴執行者使用 `reviewlatch` 或 `--match-head-commit`；**無法保證**繞過 CLI 的直接手動合併 |
| CI 缺項（pending／cancelled／遺失 job） | `reviewlatch.json` 必要檢查、`reviewReadiness.test.ts` | **設定與工具判斷（單元測試已覆蓋）**：缺檢查、非成功狀態或分支條件不符皆拒絕判定就緒 | 伺服器端 ruleset／branch protection 屬外部 GitHub 設定，本 VM 未讀取亦未更動 |
| 未提交工作保全（部分暫存／他人髒檔） | [check-staged.ts](../../scripts/check-staged.ts)、`git diff` 檢查 | **工具自動拒絕（本次補齊端到端實測）**：`check-staged` 隔離 fixture 在 tracked 檔同時有 staged 與 unstaged 修改時拒絕提交，並確認磁碟上未暫存內容完整保留；不執行 `reset`/`clean`/`stash` | `git diff --name-only -z` 不涵蓋 **untracked** 檔案，因此僅能攔截 tracked 部分暫存；跨 agent 同時崩潰時的 tracked／untracked／ignored 壓力測試仍**未驗證** |

## 5. 核心模組行為基準與缺口對照表

針對 #246 D 節列出的三條候選工作線，核對現行 `web/` 檔案與確定性 `bun:test` 覆蓋：

| 工作線 | 對應產品模組 | 既有單元測試（於 `tests/unit/`） | 必跑命令 | 尚存缺口／未驗證邊界 |
| --- | --- | --- | --- | --- |
| 播放／時間線 | `web/timeline.js`（另含 `web/main.js` 之 `practiceRange`） | `markerRange.test.ts`、`beats.test.ts`、`follow.test.ts`、`mediaProbe.test.ts`、`capture.test.ts`、`paintBudget.test.ts`、`practiceRange.test.ts` | `bun run test:unit` / `bun run check` | 單元測試覆蓋純時間邊界與 paint 預算；瀏覽器播放／暫停／鏡像／取消與真機編碼仍歸 `app-coverage` 及各功能票真機驗收 |
| 人物跟隨 | `web/follow.js`、`web/follow-metrics.js`、`web/person-worker.js` | `follow.test.ts`、`comparisonRenderer.test.ts`、`followMetrics.test.ts`、`personWorker.test.ts`、`personRuntime.test.ts` | `bun run test:unit` / `bun run check` | 合成框與回退邏輯已測；真實舞片、長時間記憶體與 iPhone/Safari 實拍仍未驗證 |
| 節拍 | `web/beats.js`、`web/tempo.js`（另 `web/metronome.js` 目前無 `tests/unit/` 直接匯入測試） | `beats.test.ts`、`beatDisplay.test.ts`、`tempo.test.ts` | `bun run test:unit` / `bun run check` | 合成音訊與 BPM 邊界已測；`web/metronome.js` 與人工校拍、實聽、外接音訊裝置路由仍須另行瀏覽器／真機驗證 |

## 6. 仍未完成／未驗證項目

以下項目在本機無頭 VM 與本次授權範圍內**未執行、不得代簽**：

- Superpowers v7.0.1 與 BMad Method v6.12.4 之實際單線試跑（目前僅有 AWM #4 靜態比較）。
- 真實跨聊天／跨 agent 中斷崩潰與自動重啟恢復壓力測試（#249 僅為同 session 接手演練；#291／#292 僅補規範邊界）。
- 同時存在大量 tracked／untracked／ignored 他人變更時的異常中斷保全壓力測試。
- 原生 Safari、實體相機、手機觸控、跨裝置同步、人工聽感／校拍與 P0／正式發布驗收。
- GitHub 伺服器端 ruleset 與真實外部貢獻者 fork 流程。

是否關閉 #246（或將剩餘未試跑候選與媒體驗收拆留各原票）由維護者決定。

## 7. 重現與驗證命令

```sh
# 1. 核對 PR #250 合併至本次稽核基線（22b13a5）期間原 19 檔無回歸或修改
git diff --stat d77cea14d8c75f2af0b1e3868d7ba0dd4009ca27..22b13a52523044aef2b6dacabbf7957d2f27821a -- \
  scripts/check-harness.ts tests/unit/harness.test.ts \
  docs/evidence/issue-249-spec-kit-lean.md docs/evidence/spec-kit-lean-249/

# 2. 執行 harness 與負向邊界測試（含新增 check-staged／check-public 隔離 fixture）
bun --no-env-file test --isolate ./tests/unit/harness.test.ts

# 3. 完整品質門檻
bun run check
```

本次執行環境為 macOS、Bun `1.4.4`（符合 `.bun-version`）；實際提交 commit 之測試與 CI 結果見關聯 PR 頁面與收據，避免在檔內填寫自身 SHA 造成循環提交。
