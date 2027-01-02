<!-- 檔案用途：繁體中文產品及開發入口。所在層：根文件。主要關聯：README.md、CONTRIBUTING.md、AGENTS.md、TECHNICAL.md。 -->
# Dance Stamp

[English](README.md) · **繁體中文** · [貢獻指南](CONTRIBUTING.md) · [Good First Issues](https://github.com/sunpochin/dance-stamp/issues?q=is%3Aopen+is%3Aissue+label%3A%22good+first+issue%22)

[![CI](https://github.com/sunpochin/dance-stamp/actions/workflows/harness-ci.yml/badge.svg?branch=main&event=push)](https://github.com/sunpochin/dance-stamp/actions/workflows/harness-ci.yml?query=branch%3Amain)
[![App lines coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fsunpochin%2Fdance-stamp%2Fcodex%2Fcoverage-badges%2Flines.json)](https://github.com/sunpochin/dance-stamp/tree/codex/coverage-badges#readme)
[![App functions coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fsunpochin%2Fdance-stamp%2Fcodex%2Fcoverage-badges%2Ffunctions.json)](https://github.com/sunpochin/dance-stamp/tree/codex/coverage-badges#readme)
[![App branches coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fsunpochin%2Fdance-stamp%2Fcodex%2Fcoverage-badges%2Fbranches.json)](https://github.com/sunpochin/dance-stamp/tree/codex/coverage-badges#readme)
[![Stage: Desktop Web preview](https://img.shields.io/badge/stage-desktop_Web_preview-orange)](docs/WEB_PREVIEW.md)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/license-PolyForm_Noncommercial_1.0.0-blue)](LICENSE)

Coverage 是最近一次 **main 完整成功量測**的行數／函式／分支比例，涵蓋全部 `web/*.js`；點 badge 可查來源提交與 CI 報告。它不代表真機或影音品質已驗收；最新檢查狀態看 CI badge。

把練舞影片變成可以標記、重播、錄下自己並比較的練習筆記。

<p align="center">
  <img src="assets/dance-stamp-demo.gif" alt="Dance Stamp 桌面 Web 預覽雙片並排比較動態示範（100% 合成 120 BPM 測試片段）" width="840" />
</p>
<p align="center">
  <sub>真實桌面 Web 預覽載入兩支 100% 合成 120 BPM 測試片（老師 <code>0.000s</code>、練習 <code>+0.600s</code> 偏移對齊並於畫布內鏡像——不含任何真人或課程影片）。<a href="assets/desktop-preview.png">檢視對齊微調與並排預覽完整截圖</a>。</sub>
</p>

**產品目標：完全免費、非商用、原始碼公開。平台順序：Web 優先；核心功能無法可靠完成時，iOS 優先於 Android。**

目前桌面 Web 預覽預設提供兩支已錄影片的選片、校正、比較與單一 VS 下載；比較模式的即時錄影、筆記與其他管理工具暫時隱藏，原有資料保留。依使用者本次決定，先做桌面 Web，iPhone／iOS 驗收不阻擋此預覽交付；未宣稱手機支援或完整 P0 驗收。詳見 [Web 使用說明](docs/WEB_PREVIEW.md)。

新增「準備練舞」首版入口：單支示範先保存完整目標與起步 8 拍，依住處／外出／已到場地逐步準備，跟跳後由本人確認並可略過自評。提醒由本人到 iPhone「提醒事項」手動約一次；資料留本機，免註冊。備份／匯入可在此模式的資料管理開啟。操作與未驗證界線見 [開練引導](docs/PRACTICE_SESSIONS.md#首版操作與驗證2026-11-05)。

目前比較使用：左卡選示範、右卡選練習影片 → 用兩側「當下畫面設為起點」及老師的「設為結尾」按鈕選片段 → 共同預覽、微調 →「輸出單一 VS 影片」→ 下載後離開網站檢查畫面與聲音。比較模式的 JSON 備份／匯入與資料管理入口暫藏，可從「準備練舞」開啟；保存未確認時的救援仍會顯示，詳見 [保全與恢復](START_HERE.md#保存還原與更新)。

使用 Bun 1.4.4，先執行 `bun install --frozen-lockfile --ignore-scripts`，再執行 `bun run dev`，在此電腦開啟 `http://127.0.0.1:4174/`。`bun run build` 產出可自架的靜態 `dist/web/`；這是所取來源版本的建置，不等於另一次版本發布或網站部署。

首頁新增選用的「個人雲端／影片連結」工程候選，可手動保存選定練習到 Google Drive、接續及管理獨立成品觀看連結；需網站擁有者先設定自己的 OAuth client。尚未取得真實雲端、匿名觀看與兩台實體裝置證據；設定與限制見 [雲端交接](docs/CLOUD_SYNC_SHARING.md#11-google-實作進度與設定)。未連接時可照常本機使用，影片不會自動上傳。

`bun run package:web` 可產生附校驗碼、使用說明與授權的獨立桌面候選包；取得已建置包後不需自行編譯，但仍需 Bun 啟動本機主機。見 [開始使用](START_HERE.md)／[發布準備與來源盤點](docs/RELEASE.md)。[v0.1.0](https://github.com/sunpochin/dance-stamp/releases/tag/v0.1.0) 已公開版本說明與來源，GitHub 自動產生的 source archive 不是這個預建置包；該 Release 沒有預建包附件。已有 HTTPS 預覽與 [固定來源證據](docs/evidence/issue-15-hosted-preview.md)，不代表正式來源／完整 P0 已驗收。CI 檢查包，不自動上傳發行包或部署。

更新內容見 [版本更新紀錄](CHANGELOG.md) 與 [GitHub Releases](https://github.com/sunpochin/dance-stamp/releases)；版本號與里程碑整理方式見 [發布流程](docs/RELEASE.md#版本與更新說明)。v0.1.0 已發布；後續版本的草稿仍須各自審查與取得發布核准。

## 第一版要做到什麼

1. 選取自己的課程影片，標記重要動作，點一下跳到重點。
2. 變速、鏡像、A–B 循環，練熟一小段 Salsa shine。
3. **一邊播放示範，一邊錄下自己；錄完校正時間，輸出帶示範音訊的左右 VS 影片。這是 P0，不能只交付雙播放器。**
   同為 P0 的另一入口是「比較已有影片」：選老師課後影片與自己已錄好的影片，各自選起點、左右並排校正，再輸出同一種 VS 影片；不必開相機或重新錄影。桌面 Web 已提供此流程，由 [#10](https://github.com/sunpochin/dance-stamp/issues/10)／[#11](https://github.com/sunpochin/dance-stamp/issues/11) 追蹤；使用方式見 [Web 預覽](docs/WEB_PREVIEW.md)，手機支援仍待驗證。
4. 筆記留在裝置，可以匯出、還原；影片不自動上傳。

不設 Pro、訂閱、廣告、付費 API 或雲端影片分鐘額度。免費不代表無限硬碟、永久瀏覽器保存或免費無限影片雲端。

<p align="center">
  <img src="assets/hero-local-dsp-flow.svg" alt="Dance Stamp 本機優先架構圖：目前開放兩支本機影片手動並排對齊與單一 VS 影片（MP4／WebM）匯出；中間 8 kHz Onset DSP 與 NCC 信心守門為已通過離線測試之純運算模組，介面整合規劃中" width="100%" />
</p>
<p align="center">
  <sub>註：目前桌面預覽開放手動並排微調與單一 VS 影片（MP4 或瀏覽器回退 WebM）匯出；<code>web/audio-sync-dsp.js</code> 已完成離線合成測試，Worker 與預覽介面整合尚待接入。</sub>
</p>

## 閱讀順序

| 文件 | 回答的問題 |
| --- | --- |
| [產品規劃](docs/PRODUCT_PLAN.md) | 使用者是誰、P0 範圍、畫面與完整練習流程 |
| [活體架構地圖](ARCHITECTURE.md) & [ADR 索引](docs/adr/README.md) | 精簡五層模組邊界（`<= 16 KiB`）、核心不變量與重大架構決策（搭配 `bun run state`） |
| [唯讀歷史編年](TECHNICAL.md) | 2026-10 至 2027-01 歷史決策編年紀錄與早期實驗（僅供按關鍵字檢索） |
| [錄影與 VS 規格](docs/RECORD_COMPARE.md) | 如何邊播邊錄、對齊、合成；何時轉向 iOS |
| [資料與交換格式](docs/DATA_FORMAT.md) | 筆記、影片、練習 take、備份與跨裝置傳送 |
| [驗收計畫](docs/ACCEPTANCE.md) | 真機、同步誤差、資料遺失、離線與匯出如何驗證 |
| [路線圖與 issues](docs/ROADMAP.md) | 依賴、先後順序、粗估工作量與發佈門檻 |
| [授權與免費政策](docs/LICENSING_AND_COST.md) | 非商用限制、GPLv3 轉換、iOS 發佈費用 |
| [資料來源](docs/SOURCES.md) | 官方技術依據、參考產品與未驗證事項 |

## 授權

本專案採用 [LICENSE](LICENSE) 的 **PolyForm Noncommercial 1.0.0**；匯入 harness 與第三方程式的原授權另列於 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

這是 **source-available（原始碼公開）**，不是 OSI 定義的 open source。可依授權條件進行非商用的使用、修改與分享；教育及公益等允許用途以授權原文為準。歷史上已按 GPLv3 授出的權利不會被追溯撤回。第三方依賴、影片、音樂各自保留原授權。詳細轉換說明見[授權文件](docs/LICENSING_AND_COST.md)。

## 參與方式

想直接認領新手友善任務，請先看 [CONTRIBUTING.md](CONTRIBUTING.md) 與標記 `good first issue` 的獨立純邏輯／測試議題。

`bun run test:coverage` 重跑同一批單元測試，顯示行數／函式覆蓋率並輸出 `coverage/lcov.info`。這是測試載入模組的統計；`web/main.js`、`web/storage.js` 與以 VM 執行的 `web/sw.js` 尚無此報表的覆蓋率，不能把數字當成整個 Web App 或真機驗收。統計範圍與基準見 [覆蓋率證據](docs/evidence/issue-99-unit-coverage.md)。

`bun run test:coverage:app` 另以同一套 Istanbul 計數合併單元、VM、隔離 Chromium 的既有操作／失敗恢復測試，將全部 `web/*.js`（含主畫面、儲存、SW）列入分母；需本機已安裝 FFmpeg 與 Chrome，可用 `DANCE_STAMP_CHROMIUM` 指定執行檔，不自動下載瀏覽器。每輪產生獨立的 `coverage/app-*/report.html`、總表、逐檔缺漏與來源指紋；原單元報表維持可用。這是插樁合成測試，與原生 Safari、影音品質或真人／實體裝置驗收分開。詳見 [全 App 量測](docs/evidence/issue-103-app-coverage.md)。

先從[路線圖](docs/ROADMAP.md)的可行性驗證開始。開發工具、規則、skills 與必要文件都隨本 repo 提供，不需其他產品的 checkout 或本機參考副本。先讀 [AGENTS.md](AGENTS.md) 與[工具說明](docs/ai/HARNESS.md)，使用 Bun 1.4.4 執行 `bun run check`，並以 `bun run hooks:install` 安裝此 clone 的 Git 防護。`bun run check` 已包含 Web 建置與邏輯測試；瀏覽器回歸和媒體驗收另記錄，不能把工具檢查寫成整體產品完成。回報問題請提供合成或自有權利的短片，勿把私人課程影片直接貼到公開 issue。
