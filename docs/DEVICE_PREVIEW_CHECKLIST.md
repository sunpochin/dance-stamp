<!-- 檔案用途：拿到免費 HTTPS 預覽網址後的 iPhone／Android 真機體檢操作清單。所在層：人工真機驗收。主要關聯：ACCEPTANCE.md、RECORD_COMPARE.md、RELEASE.md、agents/acceptance-template.md。 -->
# 免費預覽網址真機體檢清單（iPhone／Android）

## 怎麼用、為什麼有效（ELI5）

電腦模擬器沒辦法替你感受真正的手機鏡頭、蘋果影片聲音、藍牙耳機或鎖屏中斷。這份清單把「拿到測試網址後要點哪幾下」整理成一張短表：全部只用合成測試片（不拍真人、不傳私人影片），照著從上勾到下，就能把結果貼回 Issue／PR 當作真機證據。

## 技術範圍與對應議題

- 對應議題：`#3`（Web 邊播邊錄與成檔 gate）、`#14`（易用性、觸控／安全區／讀屏與真機驗收）、`#15`（免費 HTTPS 預覽部署核對）與 `#286`（iPhone MOV／AAC 音訊相容與 EdgiOS 辨識）。
- 同步／品質／保存數值一律引用 [RECORD_COMPARE.md](RECORD_COMPARE.md) 的 G1–G7，本清單不另訂第二套門檻。
- 正式五人可用性觀察仍沿用 [WEB_USABILITY_CHECK.md](WEB_USABILITY_CHECK.md)；本清單聚焦預覽網址與真機體檢。
- **現行精簡預覽版面說明（`data-comparison-only`）**：目前 `web/index.html` 預設啟用 `data-comparison-only` 精簡比較介面，先聚焦「既有雙片比較、個人雲端接續與 `/metronome.html`」；標記 `[data-deferred]` 的區塊（`#existing-mode` 練習入口導覽、`#offline-panel` 離線檢查面板、`#camera-tools` 邊播邊錄、`#library-panel` 影片庫與 `#share-notes` 本機筆記分享／JSON 備份面板）在現行預覽預設隱藏（`#share` 系統分享 VS 則會在匯出成檔且瀏覽器同時支援 `navigator.share` 與 `navigator.canShare({ files })` 時自動顯示）。下方清單已標註 **`[待解除 data-comparison-only 後驗收]`**，測試現行預覽時於回填表填寫「未驗證（現行 data-comparison-only 隱藏）」即可，切勿誤填通過。

## 0. 電腦前置檢核（約 1 分鐘，不上傳）

1. 在專案目錄執行 `bun run preview:check`，確認輸出「`預覽部署前檢核通過（版本 ...）`」且無 `[FAIL]` 阻擋項目（非阻擋 `[WARN]` 缺口可如實記錄），並記下輸出的 16 碼 SW 版本指紋。
2. 如須先在電腦確認靜態預覽，執行 `bun run preview:local`（固定 `http://127.0.0.1:4174/`，檢核通過才開機）。
3. 確認 Cloudflare 預覽網址對應目標 PR commit，且控制台 **Web Analytics 維持關閉**（避免注入 `cloudflareinsights.com` 腳本）。
4. 準備合成測試素材（禁止私人課程片或第三方音樂）：
   - 合成 MP4（含每秒閃光、提示音與時間碼）。
   - 若要驗 `#286` MOV 音訊：準備自有合成或經允許留本機的 iPhone 原生 `.mov` 檔（**原檔留本機，勿上傳 Git／PR**）。

## 1. iPhone 真機體檢（主要優先：Safari 與加入主畫面）

請將 **Safari 分頁** 與 **加入主畫面** 分開記錄；兩者儲存空間與離線行為不互相推定。若有使用 iOS Edge（`EdgiOS`），另列一欄記錄。

- [ ] **HTTPS 與基本載入**：開啟預覽網址無憑證警告、無白屏；確認網址為獨立 origin 根目錄（如 `*.workers.dev`），無異常轉址。
- [ ] **離線快取與 `/metronome.html`**：在線載入首頁與 `/metronome.html` 後，開飛航模式重開首頁與節拍器頁皆正常（對齊 `#257`；`#offline-panel` 離線完整性按鈕屬 `[待解除 data-comparison-only 後驗收]`）。
- [ ] **MOV／AAC 音訊相容（`#286`）**：選入 iPhone `.mov` 或 MP4 示範片，確認可正常解出音訊且無靜音截斷（涵蓋 `elst` `segment_duration=0`、`mp4a` v1、`alis` `dref`）；若測 `EdgiOS`，確認走 Safari 供聲路徑不漏音。
- [ ] **既有雙片比較與 VS 匯出（`#10`／`#11`）**：在「01 · 示範影片與練習影片」選兩片（無相機權限也能完成），分別測 `0.5×`、`0.75×`、`1×`、正負微調、左右鏡像與疊影；確認僅老師聲音出現一次。
- [ ] **`[待解除 data-comparison-only 後驗收]` 邊播邊錄與成檔（`#3`／`#9`）**：設 15／30／60 秒（優先測 1×，再補 0.5×／0.75×），開啟前鏡頭（不要求麥克風）完成倒數錄影；停止後確認相機指示燈立即熄滅，匯出單一 VS。
- [ ] **離站重開與保存能力（G5）**：將匯出的 VS 分別測試存到「檔案」、儲存到「相簿」與系統分享（支援 `navigator.share` 與 `navigator.canShare({ files })` 之手機瀏覽器會於成檔後顯示 `#share`；不支援之瀏覽器維持隱藏），離開瀏覽器重新開啟核對畫面方向、鏡像、時長與單一音訊。
- [ ] **中斷與恢復保全**：測匯出中取消、切背景、鎖屏與橫直向旋轉；確認無靜默遺失、舊原片／舊 VS 仍可下載，並另測藍牙耳機（倒數取消與錄影中停止屬 `[待解除 data-comparison-only 後驗收]`）。
- [ ] **易用性與無障礙（`#14`）**：確認主要按鈕 ≥44×44、直橫向 safe area 與放大文字不遮蔽停止／保存；開啟 VoiceOver 實聽狀態播報。
- [ ] **`[待解除 data-comparison-only 後驗收]` 備份與還原**：匯出 JSON（不含影片）與原片；於獨立清理後的測試環境（非正式資料）匯入 JSON 並重連影片，確認筆記與配方完整。

## 2. Android 真機體檢（次要優先：Chrome）

不要把 iPhone 結果複製到 Android；獨立記錄機型、Android 與 Chrome 版本。

- [ ] **HTTPS 載入與離線重開**：開啟預覽網址、確認無追蹤錯誤／CSP 阻擋；離線重開首頁與 `/metronome.html` 正常。
- [ ] **雙片比較與 VS 匯出**：`0.5×`／`0.75×`／`1×` 與鏡像／疊影輸出單一檔案，離站重開確認音畫正常。
- [ ] **`[待解除 data-comparison-only 後驗收]` 邊播邊錄與中斷恢復**：前／後鏡頭錄影、停止釋放指示燈、切背景／旋轉／取消均保留既有資料。
- [ ] **觸控與系統分享**：直橫向 safe area、放大文字與系統返回鍵不卡死；TalkBack 有測才填實聽結果，未測填「未驗證」。

## 3. 匿名回填表（複製貼回 Issue／PR）

嚴禁附上真人影片、原檔名、個人姓名或私有連結；格式對齊 [驗收紀錄範本](agents/acceptance-template.md)。

```text
Issue／PR：#3 / #14 / #15（另註 #286 若有測 MOV）
預覽 URL（僅網域或匿名代號）／Commit／SW 版本：
測試日期：
裝置／OS／瀏覽器版本：
模式：Safari 分頁 / 加入主畫面 / EdgiOS / Android Chrome
合成 fixture 識別：
離線與 /metronome.html：pass / fail / 未驗證
MOV／AAC 音訊（#286）：pass / fail / 未驗證
雙片比較與 VS（0.5×/0.75×/1×）：pass / fail / 未驗證
邊播邊錄（15s/30s/60s）與指示燈釋放：pass / fail / 未驗證
離站重開（檔案／相簿／系統分享分開填）：
中斷恢復（取消／背景／鎖屏／旋轉／藍牙）：
觸控／safe area／放大文字／VoiceOver 或 TalkBack：
備份 JSON 與媒體重連：pass / fail / 未驗證
同步量測（起／中／末誤差與漂移，依 RECORD_COMPARE G2）：數據或未驗證
失敗步驟與畫面文字（不含私人資料）：
```
