<!-- 檔案用途：產品與開發工具的唯讀歷史決策編年紀錄（2026-10 至 2027-01）。所在層：根歷史參考文件。主要關聯：ARCHITECTURE.md、docs/adr/README.md、AGENTS.md。 -->
# 技術設計與決策（唯讀歷史決策編年紀錄）

> **開工必讀與零衝突規約（[ADR 0002](docs/adr/0002-live-architecture-and-technical-chronicle-freeze.md)）**：現行系統分層、不變量與模組邊界已移至精簡活體地圖 **[ARCHITECTURE.md](ARCHITECTURE.md)**（即時模組／測試盤點請執行 `bun run state`）；跨模組重大架構決策集中於 **[docs/adr/README.md](docs/adr/README.md)**。本檔完整保留全部既有歷史條目與錨點作為**唯讀歷史決策編年紀錄**——預設不整份載入 AI 上下文（僅於追查歷史議題時按關鍵字檢索），後續 PR 亦**不再往本檔頂部追加流水帳**。

**節奏波形與 8 拍刻度視覺時間軸（Waveform + Beat-Tick Scrubber，[#349](https://github.com/sunpochin/dance-stamp/issues/349)，2027-01-02）**：白話說，以前比較進度條只有一條細細的線，要找某組 8 拍的「第 1 拍」或副歌起跳點只能盲拉、停下來聽、再往回拉。現在我們直接在共同時間線進度條上方加上「聲音高低波形＋Salsa 第 1／5 拍主重拍刻度尺」，一眼就能看懂哪裡起跳；還沒分析過聲音或影片沒有音軌時，也不會卡死或當機，而是先顯示乾乾淨淨的純 8 拍（或秒數）刻度尺。鍵盤方向鍵能一拍一拍跳，`Shift+方向鍵` 微調 0.01 秒，`PageUp`／`PageDown` 跳整組 8 拍，`[`／`]` 直接在主重拍（On1 為第 1／5 拍）之間來回跳轉。

技術決策與取捨：（1）新增純繪圖與資料對齊模組 [waveform-timeline.js](web/waveform-timeline.js) 並納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單，將波形強制壓縮至固定 **240–480 bins**（預設 360、`Float32Array` 僅 `1,440 bytes`），支援 `valueMode: 'positive'`（SuperFlux 白化 Onset 半波整流）與 `'abs'`（雙極性單聲道 PCM 峰值），並處理空陣列、全零靜音與 `NaN`／`Infinity` 防除零，杜絕長片記憶體暴增；（2）嚴禁在 UI 主執行緒呼叫整檔 `arrayBuffer() + decodeAudioData()`（避開 iOS Safari 大檔 OOM），改於既有的 [audio-sync-worker.js](web/audio-sync-worker.js) 抽取老師 8kHz 單聲道音訊視窗時順手以 `binWaveformEnvelope(..., { valueMode: 'abs' })` 壓出 360 bins 輕量峰值視窗回傳（僅 `1.44 KB`，不改動唯讀重用的 `audio-sync-dsp.js`，亦不重跑 STFT），並以 `computeWaveformWindowBounds` 依實際解碼長度夾住尾端防止音軌提前結束時拉長漂移；透過 `sliceWaveformBinsToWindow` 依目前比較區間的原片毫秒範圍切片重取樣（預設保留原始正規化比例不放大安靜底噪），且在練習區間超過 60 秒抽音上限時於狀態列誠實標示「部分區間本機波形」；（3）刻度座標直接重用 [timeline.js](web/timeline.js) 的 `comparison()` 與 [beats.js](web/beats.js) 的 `salsaBeatMeta()`，以 `timelineMs = (sourceMs - startMs) / rate - lowerMs` 同步 `0.5×`／`0.75×`／`1×` 三種速度，On1 區分第 1 拍（薄荷綠全高粗線＋內縮頂端方塊）、第 5 拍（金色次高線）與第 4／8 拍休止拍（虛線短刻度），On2 亦對應強調第 2／6 拍，並以 `measureText` 優先權避開文字重疊；（4）Canvas 不開背景永久 `requestAnimationFrame`，只在視窗尺寸／`BeatGrid`／波形／播放頭變動時單次重繪，DPR 夾限 2×，遵守 `prefers-reduced-motion` 與 WCAG AA（深色 `#0e1519` 底上所有前景波形、刻度與文字對比度皆 ≥ 4.5:1；`baseline` 屬裝飾性基準線 2.28:1，且不單靠顏色區分拍種）；鍵盤略過 `Ctrl`/`Meta`/`Alt` 與 IME 組字，指標處理涵蓋 `isPrimary`、`pointercancel` 與 `lostpointercapture` 還原、`onSeek` 拒收防護及 `align()` 失敗回捲；於換片／刪段／恢復失敗、`start`／`end`／`rate` 與範例切片變更、取消／無音軌與非 BFCache `pagehide` 時歸零清空緩衝；（5）元件置於 `<fieldset id="compare">` 內、`#scrub` 正上方，未標記 `data-deferred` 以遵守 `#358` 可見性契約，並以 `tabindex`／`aria-disabled`／`aria-valuetext` 補齊非原生表單元件在禁用時的鍵盤與讀屏保護。排除主執行緒解碼與永久駐留完整 PCM 快取的替代方案；本次僅驗證單元測試與 `bun run check`，瀏覽器視覺實測、實拍舞片與 iOS Safari 真機仍標記未驗證。

**無伺服器離線「練舞小卡 QR Code」動作筆記分享（[#350](https://github.com/sunpochin/dance-stamp/issues/350)，2027-01-02）**：白話說，下課在教室門口想把「這首舞是 176 BPM、第 1 拍從 2.4 秒開始、第 5 拍要注意收手」傳給旁邊的舞伴，不用註冊帳號、不用開雲端，也不用傳整支大影片！只要點畫面頂端的「離線小卡 QR」，挑好要帶的標記和節拍，手機或電腦就會在完全不上網的情況下，當場畫出一張只含文字和節拍的 QR Code 圖卡（或純文字 JSON）；如果勾太多標記塞不下（超過約 1.8 KB UTF-8），工具會直接提醒你少選幾筆，絕不偷偷把你的筆記砍掉一半。舞伴掃描或貼上後，工具會像檢查陌生包裹一樣嚴格核對每個欄位、不執行任何網址跳轉也不用 `innerHTML`，再把節拍和標記安安全全存成一份新筆記，舞伴接上自己手機裡的影片就能一起練！

技術決策與取捨：（1）新增零外部相依、零網路請求之純 JS 模組 [qr-note-card.js](web/qr-note-card.js) 並納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單（同步進入離線 SW manifest、TypeScript `checkJs`、Biome 與靜態建置），實作完整 ISO/IEC 18004 QR Code 編碼器（Version 1–40 Byte mode、ECC 等級 `M`／`L`、GF(256) Reed-Solomon 糾錯碼、BCH 格式資訊與 Golay 版本資訊、8 種遮罩懲罰分數評選）與純向量 `<svg>` 輸出（單次矩陣編碼同時產出字串 `svg` 供下載與 `createElementNS` DOM 元素供預覽，完全不使用 `innerHTML` 或外部 QR API；[previewReadiness.ts](scripts/previewReadiness.ts) 僅對明確 `xmlns` 屬性與 `.createElementNS` 語境放行 `http://www.w3.org/2000/svg`）；（2）**嚴格白名單與不可信輸入邊界**：編解碼固定為獨立格式 `format: 'dance-stamp-qr-card'`、`schemaVersion: 1`（不更動既有備份格式定義；本機完整備份為 #259 之 `Library.schemaVersion = 3` 含 `preparations`，筆記分享封套仍維持 `kind: 'share'`、`schemaVersion = 2` 且私人準備表必空，並於 [DATA_FORMAT.md](docs/DATA_FORMAT.md) 補充交叉索引），僅允許 `title`（動作／課程名稱）、成對 `bpm`（20–300）與 `firstBeatMs`（非負整數毫秒）、可選 `countInBeats`（0／4／8）及 `markers`（`startMs`、`endMs`、`title`、`note`），嚴格排除影片位元組、原檔名、`deviceId`、OAuth token、老師／拍攝日期與雲端網址；`encodeQrNoteCard` 精確計算 UTF-8 位元組並在超過 `1,800` bytes 時明確拒絕、絕不靜默截斷；`decodeQrNoteCard` 拒絕外部 URL 協定（`http://`、`https://`、`javascript:`、`data:`、`file:`、`blob:`、`//`）、原型污染鍵（`__proto__`、`constructor`、`prototype`）與任何未列於白名單的多餘欄位，標記文字中的 `<script>`／HTML 內容僅保留為純字串並以 `textContent` 呈現；（3）**冪等匯入、工作區保護與精簡介面隔離**：`qrCardToShareLibrary` 透過同步純 JS SHA-256 針對標準化小卡內容推導確定性 UUIDv8，轉換為 `kind: 'share'`、`schemaVersion: 2` 封套交由既有 `planBackupImport` 重建本機接收端 ID 並寫入 IndexedDB，確保重複掃描同一張小卡完全冪等（`added === 0`）且永不覆蓋本機既有筆記；在尚未連結影片前僅暫估最小片長，首次於 `#confirm-link` 確認連結更長實片時同步更新 `video.durationMs` 以免後續標記遭誤擋；匯入時若工作區已有載入媒體、相機或未保存草稿（`hasSessionOrDraft`），改為保留現況並提示從影片庫切換；UI 入口 `#open-qr-card` 與 `<dialog id="qr-card-dialog">`（含彈窗內 `#qr-card-stop` 停止鍵、自動展開手動複製降級 `<details>`、非同步掃圖競態令牌 `qrCardScanToken` 與 `420px` 預覽寬度）置於 [index.html](web/index.html) `<header><div class="actions">` 及 `<main>` 尾端（位於 `[data-deferred]` 與 `#compare` fieldset 之外以遵守 `#358` 可見性合約），並在支援原生 `BarcodeDetector` 的瀏覽器提供選用本機圖片 QR 解碼（不依賴雲端或攝影機權限）。排除引入外部 QR 套件或呼叫遠端 QR API。單元測試見 [qrNoteCard.test.ts](tests/unit/qrNoteCard.test.ts)（含獨立實作之 ISO/IEC 18004 解碼與全區塊 Reed-Solomon 症候群為零驗證）；真機手機相機實掃、原生 `BarcodeDetector` 跨瀏覽器辨識與 Safari 下載 SVG 流程本輪標記未驗證。

**課後快剪：本機精華片段裁切器（[#348](https://github.com/sunpochin/dance-stamp/issues/348)，2027-01-02）**：白話說，去上一堂 Salsa 或 Bachata 課，手機錄下的影片常常長達 3～5 分鐘，裡面夾雜講解、休息與換歌，真正想反覆練的只有中間那 20 秒。現在你可以展開「課後快剪」，設定想保留的開始與結束秒數，直接在自己的手機或電腦裡面把這段精華剪出來、另存成一份新的短片副本。**原本的長片永遠不會被覆蓋或刪除**，聲音會跟著留下，影片也不會上傳到網路；剪的時候如果改變心意，隨時按「停止」就會馬上停下來並保留原本的檔案。它也不會亂猜壓縮後有多小，而是等真的剪完才顯示實際檔案大小，讓你安心決定要不要拿短片去對拍或練習。

技術決策與取捨：（1）新增純本機規劃與 Worker 生命週期模組 [clip-trimmer.js](web/clip-trimmer.js)（重用 [timeline.js](web/timeline.js) `MAX_COMPARISON_MS` 與 [pts-plan.js](web/pts-plan.js) `chooseExportTargetMode`／`FRAGMENTED_TARGET_THRESHOLD_MS`，避免另訂第二套門檻），提供 `validateClipRange`（嚴格整數毫秒邊界 `0 <= startMs < endMs <= sourceDurationMs` 且最小長度 `>= 500ms`，拒絕自動交換或靜默夾限）、`clampClipRange`（供介面滑桿夾限）、`parseClipRangeSeconds`（表單秒數轉整數毫秒，避免浮點往返誤差）、`chooseClipTargetMode`（內部記憶體分流：超過 60 秒、來源未知大小或等比拷貝量超過 30 MiB 皆切換分塊 fMP4，防止短秒數 4K 高碼率直接重封裝撐爆連續 `ArrayBuffer`，絕不當作壓縮後預估大小顯示）、`guardClipTrim`（阻擋 `demoActive` 範例沙盒、`storageUnconfirmed`、執行中與缺片狀態）、`planClipTrim`（固定 `estimatedOutputBytes: null` 絕不猜測壓縮體積、`overwriteOriginal: false`、`defaultAction: 'save-new-copy'`、`uploadAllowed: false`、`privacy: { localOnly: true, stripsOriginalFilename: true, aiScoring: false }`）、`buildTrimmedFilename`（固定匿名檔名 `dance-clip.<ext>` 絕不帶入原檔名）、`summarizeClipTrimResult`（僅依真實輸出 `Blob.size` 計算節省量，並誠實標示 `sizeIncreased` 避免重編碼變大誤導）以及 `trimClipBlob`（管理專用 Module Worker、驗證 `event.isTrusted`／`event.target`／`event.data.id`／清理收據，於 `abort`／`visibilitychange`／`pagehide`／30 秒 watchdog 逾時確定性 `terminate()` Worker 並忽略晚到結果）；（2）新增 Worker 執行引擎 [clip-trimmer-core.js](web/clip-trimmer-core.js) 與薄入口 [clip-trimmer-worker.js](web/clip-trimmer-worker.js)，採 Mediabunny 1.65.0 `BlobSource` 分塊讀取（絕不對原檔呼叫整檔 `arrayBuffer()` 以防 iOS Safari OOM）、先通過 [pts-input.js](web/pts-input.js) `auditEdits` 檢查視訊與音訊雙軌 edit list 邊界（容許手機音軌尾端微幅長於視訊軌，但拒絕未涵蓋音訊有效區間之裁切）並於前置讀取／初始化階段回報進度心跳避免誤觸逾時、依 `chooseClipTargetMode` 切換 `AppendOnlyStreamTarget` 分塊 fMP4 輸出、`Conversion.init` 預設 `copy: { mode: 'preferred', boundaryPolicy: 'expand', boundaryTolerance: 0.5 }` 優先無損快速重封裝（必要時自動退回 WebCodecs 精準重編碼，避免 10 秒 GOP 擴張過度）並傳入 `tags: { creationTime: null }` 剝除原始中繼標籤與裁切當下時間戳；若原片有音軌而 `utilizedTracks` 遺失音訊軌立即拒絕，絕不靜默輸出無聲片；（3）介面整合於 [index.html](web/index.html) `<fieldset id="controls">` 與 `<fieldset id="compare">` 之間的折疊式 `<details id="clip-trim-panel">`（置於 `[data-deferred]`、`#controls` 與 `#compare` 之外，並將 `#clip-trim-cancel` 置於 `#clip-trim-controls` 之外，確保操作期間「停止裁切」不會被父 fieldset 繼承停用，同時保持 `#storage-recovery ~ #save-result` 兄弟關係不變；於儲存未確認與其他操作期間明確停用 `#clip-trim-controls`）、[style.css](web/style.css)、[types.d.ts](web/types.d.ts)、[mediabunny.d.ts](web/mediabunny.d.ts) 與 [main.js](web/main.js)（切換影片筆記 `openVideoNotes`、刪除目前影片、換片與進出範例皆呼叫 `clearClipTrimResult()` 避免殘留舊副本；新副本預設只供下載預覽，唯有使用者明確點擊「用這份副本當示範影片」且通過 `demoActive`／`pendingLinkId`／`keepMarkerDraft()` 守衛才建立全新 `videoId`／`assetId`，保留原長片、並於已有 `outputBlob` 時提示 `#output-status` 需重新對齊匯出；全部三支新模組均納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單）；（4）單元測試見 [clipTrimmer.test.ts](tests/unit/clipTrimmer.test.ts)。**未驗證界線**：真機 iPhone Safari 大檔記憶體峰值、跨瀏覽器 WebCodecs 重編碼／重封裝相容性與實際輸出畫質／音畫同步本輪皆標記為「未驗證」。

**純本機「匿名卡點／診斷回饋小卡」一鍵複製按鈕（[#353](https://github.com/sunpochin/dance-stamp/issues/353)，2027-01-02）**：白話說，練舞時如果覺得哪個地方卡住了，不用自己慢慢截圖或打一堆字，也不用怕把私人練舞影片、檔名或練習筆記不小心傳出去！按一下畫面頂端的「複製診斷回饋」，小工具會只看「今天用手機還是電腦尺寸、瀏覽器有沒有支援哪些功能、開了幾倍速和哪些模式、最後一個安全錯誤代碼」，在你的裝置裡寫成一張乾乾淨淨的小抄，讓你先親眼看過、選填一句話，再一鍵複製（如果瀏覽器不讓自動複製，也會幫你全選好方便手動複製）。影片、筆記和資料從頭到尾都留在你的裝置裡，完全不會自動上網送出。

技術決策與取捨：（1）新增零 DOM、零網路相依之純淨化模組 [feedback-card.js](web/feedback-card.js) 並納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單（同步進入離線 SW manifest 與建置驗證），提供 `sanitizeErrorToken`（先剝除協定網址、`blob:`、`file:`、`content:`、`ph:`、`assets-library:`、Windows UNC／`//`／磁碟機／`~/`／POSIX 含空白路徑、引號內路徑、email、Bearer／JWT／雲端與 GitHub 各類 `gh*`／`sk-*` 金鑰、等號或冒號分隔之機密鍵值、UUID、IPv4、電話與含 Unicode 及空白之影音／文件檔名，嚴格遵守長度上限 48 字元之安全錯誤代碼或標準 `Error`/`Exception` 名稱，有剝除殘餘或自然語言／高熵字串一律遮罩為 `redacted`）、`bucketViewport`（僅輸出 `mobile-narrow`／`mobile`／`tablet`／`desktop`／`unknown` 級距，不暴露精確像素或 `navigator.userAgent`）、`detectFeedbackCapabilities`（以 `try/catch` 安全探測 `WebCodecs`、`MediaRecorder`、`SpeechSynthesis`、`ServiceWorker`、`indexedDB` 五項能力布林值）、`sanitizeUserDescription`（純文字限長 500 字元、不切斷 UTF-16 代理對、去除控制碼與敏感片段並將 `<`／`>` 轉全形與取代反引號／波浪圍欄避免 HTML／Markdown 跳脫）及 `buildFeedbackCardMarkdown`（僅接受匿名級距、能力布林、倍數、白名單布林旗標與淨化錯誤代碼）；（2）UI 整合於 [index.html](web/index.html) `<header><div class="actions">`（置於 `[data-deferred]` 與會被停用之 `#compare`／`#controls` fieldset 之外，確保精簡模式、一般模式、操作中或儲存未確認狀態皆可見可點，且於 390px 窄螢幕折行不擋住 sticky `#stop` 停止鍵）、[style.css](web/style.css)（原生 `<dialog id="feedback-dialog">` 搭配 `<textarea id="feedback-preview" readonly>` 與視情況顯示之視窗內 `#feedback-stop` 停止控制，避免 modal 鎖住外層停止鍵）與 [main.js](web/main.js)（從 `operationMachine`／`exportingVs`／`camera`／`comparisonPlayback`／`isRampRunning()`／`looping`／`gestureRemote.isActive()`／`demoActive`／`storageUnconfirmed()` 即時推導 `stage`，同步以 `ramp`／`demo`／`gestureRemote` 布林旗標反映最新模式狀態，並將 `#feedback-stop` 顯示條件對齊 `updateStopControl()`；保護性讀取 `navigator.clipboard` 並以 `copyFeedbackText`／`selectFeedbackPreview` 區分 Clipboard API 遭拒與不支援時之安全選取降級提示）；（3）嚴格排除 Sentry、PostHog、GitHub API 自動回報、`fetch`/`sendBeacon`/`XHR` 外傳，及任何對 `marker.note`、`video.title`、`asset.originalName` 或檔名的讀取。單元測試見 [feedbackCard.test.ts](tests/unit/feedbackCard.test.ts)；真機 iPhone Safari 實測與跨瀏覽器剪貼簿權限互動本輪標記未驗證。

**免盯螢幕本機離線語音報速與喊拍提示（[#354](https://github.com/sunpochin/dance-stamp/issues/354)，2027-01-02）**：白話說，在鏡子前面離手機 2～3 公尺跟跳時，不用一直停下來湊近看螢幕！現在頁面上多了一個預設關閉的「語音報速提示（本機離線）」小開關。打開之後，瀏覽器自己內建的小嘴巴會用中文念出「0.75 倍」、「第 1 輪，開始」、「4、3、2、1」、「匯出完成」等短句，就像旁邊有一位免費、離線、不會把你的影片上傳到網路的小助教。只要你按暫停、停止、靜音、關掉開關，或把分頁切到背景，它就會立刻閉嘴；如果瀏覽器不支援內建語音，開關會自動停用並寫清楚原因；如果裝置暫時沒有本機離線中文語音包，它也會安靜暫停播報、不會偷偷改用網路上的遠端語音，完全不影響看片、練舞或匯出影片。

技術決策與取捨：（1）新增零外部相依、零網路呼叫的模組 [voice-cue.js](web/voice-cue.js)，嚴格禁止任何付費雲端 TTS 服務，僅使用瀏覽器原生 `window.speechSynthesis` 與 `SpeechSynthesisUtterance`；提供 `isVoiceCueSupported`／`getVoiceCueUnsupportedReason` 能力偵測與安全性例外防護、`pickPreferredVoice`（**嚴格僅採用 `localService === true` 的本機離線中文語音**，依 `zh-TW`（含 `zh_TW` 正規化）→ `zh-TW-*` → `zh-Hant` → `zh` 排序；若無本機離線中文語音則回傳 `null` 並暫停播報 `no-local-voice`，**絕不靜默退回遠端語音或未驗證的瀏覽器預設**，以嚴格守住離線隱私承諾）以及倍速、A–B 循環、拍數倒數、匯出結果短句產生器；（2）控制器 `createVoiceCueController` 採**預設關閉（opt-in）**，未啟用前絕不呼叫 `speak()` 或干擾系統朗讀；播報狀態於 `speak()` 成功後才寫入（避免拋例外污染節流狀態），取消佇列後重置 `hasSpoken`（避免停用後仍持續打斷讀屏）；預設 `350 ms` 單一尾隨節流與同鍵去重（快速連改倍速時僅保留最新目標值並先呼叫 `cancel()` 取代舊語音，切回原值則取消過期計時器，高優先度數拍／匯出提示可穿透節流立即取代舊語音）；於暫停、停止、靜音、關閉開關、`visibilitychange`（`document.hidden`）、`orientationchange`、`freeze`、`pagehide`（BFCache 僅 `cancel()` 保留監聽，非 BFCache 才 `dispose()`）立即清空待播計時器並呼叫 `speechSynthesis.cancel()`，且完全獨立於 `reference` 音軌與節拍器 `AudioContext`；（3）介面整合於 [index.html](web/index.html)（`#voice-cue-section`，刻意置於 `#compare`、`#practice` 與 `[data-deferred]` 之外以維持精簡介面可見性契約）、[style.css](web/style.css)（原生 `checkbox[switch]`、明確焦點外框與 320px 窄螢幕換行保護；本 repo 樣式表為單數 `web/style.css`）、[types.d.ts](web/types.d.ts) 與 [main.js](web/main.js)（以 `internalReferenceMute`／`mutedBeforeInternalMute` 區分 Safari 匯出／錄影暫時靜音與使用者靜音／音量歸零、`countIn` 未完成退出必取消、`export` 區分真正 `AbortError` 與編碼失敗，並於 `stop()`／`stopPractice()`／`stopRampInternal()`／`pauseRamp()`／`resetRamp()` 同步取消排隊語音）；（4）納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單與 [voiceCue.test.ts](tests/unit/voiceCue.test.ts) 單元／靜態接線回歸。取捨上放棄雲端神經語音與遠端系統預設語音（違反免費離線零外傳不變量）及自建離線音檔包（大幅膨脹快取體積）。**未驗證界線**：真機聽感、各家瀏覽器本機中文語音包覆蓋率與品質差異、iOS Safari 語音手勢解鎖與背景切換實際行為目前皆標記為「未驗證」。

**跨 PR 高頻審查盲點護欄與 DOM 可見性合約測試（[#355](https://github.com/sunpochin/dance-stamp/issues/355)，2027-01-02）**：白話說，以前每次新增按鈕或功能後做作業檢查，都會不小心踩到同樣的三個小坑：把不該藏起來或不能連帶鎖死的按鈕放進預設隱藏或停用的框裡、讓輔助提示音去搶老師影片的聲音管線導致切換或離頁出錯，或是開了新截圖／匯出卻忘了把畫面上的放大鏡或鏡像一起印出來。現在我們把這三個坑寫進固定的檢查筆記本，再放一個自動小衛兵（靜態合約測試），每次一有新改動就先檢查面板有沒有被誤藏或誤鎖，省下反覆人工抓錯的力氣。

技術決策與取捨：（1）精簡更新 [ui-review.md](docs/agents/ui-review.md) 與 [code-conventions.md](docs/agents/code-conventions.md)，與根憲法 [AGENTS.md](AGENTS.md) 維持單一規則分工，只記錄 Dance Stamp 在實戰 PR（#306、#311、#335、#340）浮現的三個具體盲點：DOM `[data-deferred]` 隱藏與 `#compare` `<fieldset disabled>` 連帶停用邊界、獨立提示音 `AudioContext` 生命週期（禁止對 `<video id="reference">` 重複 `createMediaElementSource` 且於暫停／背景化／BFCache `suspend()`、於關閉／換片／非 BFCache 離頁 `close()`）、以及鏡像／跟隨／`zoom-loupe` 統一轉傳到 [comparison-renderer.js](web/comparison-renderer.js) 所有預覽與匯出入口（以顯式 `null` 區分停用放大鏡匯出，避免預設參數誤烘入）；（2）新增零瀏覽器依賴的靜態合約測試 [uiDeferredVisibilityContract.test.ts](tests/unit/uiDeferredVisibilityContract.test.ts)，以逐字元引號感知 HTML 掃描與 CSS 宣告拆解取代脆弱字串比對，直接驗證 [index.html](web/index.html) 與 [style.css](web/style.css) 之關鍵控制項未被 `[data-deferred]` 或 `<fieldset id="compare">` 誤包、救援原片下載仍符合 `#storage-recovery:not([hidden]) ~ #save-result` 覆寫契約，並內建反向合成測試證實能抓出跨行與換序的違規標籤；（3）取捨：此測試屬靜態 DOM／CSS 結構防線而非動態瀏覽器點擊驗證，並刻意排除修改 `web/main.js`／`web/contact-sheet.js` 產品邏輯（如日後調整小抄卡是否匯出 `zoom-loupe` 需另行立票），亦不觸碰 `AGENTS.md` 或 `reviewlatch.json` 閘門設定。

**`main.js`／`metronome.js` 純狀態機邊界抽離與 ADR 薄索引（[#345](https://github.com/sunpochin/dance-stamp/issues/345)，2027-01-01）**：白話說，原本兩份大檔案把「排隊做事的規則」和「節拍器怎麼算拍子」跟畫面按鈕混寫在一起。現在我們把它們拆成兩張乾乾淨淨、可以單獨檢查的規則卡片，同時幫往後的重大架構決定開一個小抽屜（`docs/adr/`），而且先不搶做還在排隊中的 `.ts` 地板工程（PR [#331](https://github.com/sunpochin/dance-stamp/pull/331)），也不去碰原本就已經穩定的純數學檔案。

技術決策與取捨：（1）新增嚴格 `checkJs`-clean ESM 模組 [operation-lifecycle.js](web/operation-lifecycle.js)（7 狀態明確 FSM、單調 `generation`／`ownerId`、`storage-unconfirmed` 獨立終態、`classifyOperationFailure`、`shouldRestoreOperationFocus`、`parsePracticeRange`），最小接線至 [main.js](web/main.js) 並保留 `async function operation(task)` 原簽名；[practiceRange.test.ts](tests/unit/practiceRange.test.ts) 改直接匯入純函式，[storageCompletion.test.ts](tests/unit/storageCompletion.test.ts) 注入純函式至 VM context 且保留全數斷言；（2）新增 [metronome-engine.js](web/metronome-engine.js)（`normalizeBpm`、`planMetronomeWindow`、`drainDueVisualBeats`、`updateTapSamples`、`createMetronomeLifecycle`），最小接線至 [metronome.js](web/metronome.js) 避開開放中 PR [#307](https://github.com/sunpochin/dance-stamp/pull/307)／[#318](https://github.com/sunpochin/dance-stamp/pull/318) 熱區，並完整銜接已合入之 Salsa 重拍、Son Clave 與鍵盤快捷鍵（[#303](https://github.com/sunpochin/dance-stamp/issues/303)／`metronome-shortcuts.js`）；（3）兩支新模組皆納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單，並建立 [ADR 0001](docs/adr/0001-state-machine-boundaries-and-ts-roadmap.md) 記錄 PR [#331](https://github.com/sunpochin/dance-stamp/pull/331) 前置依賴與 JS→TS 優先清單；詳細取捨與未驗證邊界見該 ADR。真機、原生 Safari 聽感與完整 `test:coverage:app` 本輪未驗證。

**第二波本機多模態 GenAI 與 WebMCP 意圖工具層（[#273](https://github.com/sunpochin/dance-stamp/issues/273)，2026-12-31）**：白話說，這一層像幫練舞工具裝上一位「不連網的小秘書」：它把動作差異整理成看得懂的練習小抄、只在你明確同意且瀏覽器支援離線模型時才聽你選的本機音檔幫忙打草稿標記（絕不偷偷開麥克風或把聲音送到雲端），同時準備好 5 個有安全護欄的動作按鈕，讓未來的 AI 助理或文字指令可以幫你設循環、調疊影、寫筆記，而且亂填超範圍數字或想打分數都會被擋下來、原本資料一點都不會壞。如果瀏覽器沒有內建 AI，程式會馬上自動改用穩定公式產出一樣清楚的小抄，完全不用等也不用擔心壞掉。

技術決策與取捨：比照 `web/audio-sync-dsp.js`（PR #271）先落地零外部相依、零雲端呼叫的產品模組 [wave2-genai.js](web/wave2-genai.js)，並納入 [web-assets.ts](scripts/web-assets.ts) 白名單（同步進入建置、`sw.js` 清單、`tsc --strict`、`biome` 與 `app-coverage` 分母），暫不改動 `web/main.js` 與 `web/index.html`（因 `body[data-comparison-only]` 尚隱藏練習筆記區塊，且上游 #277／#308／#310 尚未合併，先隔離核心層避免死按鈕與合併衝突）。三大能力與護欄：（1）**老師口述轉標記（`transcribeTeacherAudioToMarkers`）**：以 `assertLocalAudioOnly` 明確封鎖傳統 Web Speech API（`SpeechRecognition`／`webkitSpeechRecognition`）與任何雲端引擎，不呼叫 `getUserMedia`（對齊既有 `Permissions-Policy: microphone=()`）；須 `optInLocalAudio: true`、上限 20 MiB 之本機音訊（`Uint8Array` 先複製檢視區段避免外洩父緩衝區）且僅於 Chrome `LanguageModel` audio 可用時執行 `responseConstraint` JSON 推論，沿用 `validateMarkerRange`（[timeline.js](web/timeline.js)）與評分禁詞守衛並在 `finally` 銷毀 session，不可用時誠實回退 `manual-marker`。（2）**接地練習筆記草稿（`buildDeterministicNoteDrafts`／`validateGroundedDrafts`／`generateGroundedNoteDrafts`）**：強化原 PR #276（已於 #281 封存於 `633d270`）之零幻覺守衛，強制「數值＋單位」配對（`ms`/`毫秒`/`°`/`度`/`%`）避免時間戳 `00:28.0` 冒充漏寫的 `28°`、攔截部位與方向矛盾、評分禁詞（NFKC 正規化並保留 `1分30.5秒`／`4分音符`／`2026/9/10`）與 `requireAllHotspots`；AI 不可用或驗證未過即回退 Tier 0 確定性模板，若外部 `AbortSignal` 主動中止則拋出 `AbortError` 不覆蓋呼叫端意圖。（3）**WebMCP 工具層與意圖解析（`createDanceToolRegistry`／`registerWebMcpTools`／`parseDanceIntent`）**：5 個標準工具（`auto_align`、`inspect_diffs`、`set_loop`、`create_marker_draft`、`auto_overlay_fit`）以 `structuredClone` 完全深隔離、沿用 `MAX_COMPARISON_MS` 與 `validateMarkerRange`、生成不與既有 `markers` 撞號的 ID；僅對標準 `document.modelContext.registerTool()` 註冊（舊版 `navigator.modelContext` 僅作診斷記錄不靜默註冊），並支援 `AbortSignal` 競態卸載與規則解析（過濾日期、無效秒數、否定子句與慢放超 5 分鐘區間）。排除傳統 Web Speech API、雲端 LLM API 與將原 PR #276 未參照 QA 腳本直接搬回 `scripts/qa/`。

本機實測探針（macOS、`Bun 1.4.4`、`HeadlessChrome/159.0.0.0`，透過唯讀 `probeWave2Capabilities` 載入實際 `web/wave2-genai.js` 模組，0 個頁面錯誤）：`LanguageModel` API 存在（`apiPresent: true`、`legacyAiPresent: false`），但 `en` 與 `zh-Hant` 之 `availability()`（`text`/`image`/`audio`）均回傳 `"unavailable"`；`document.modelContext` 與 `navigator.modelContext` 均尚未原生啟用（`false`）；`generateGroundedNoteDrafts` 含 IPC `availability()` 探測在 `3.9 ms` 內平滑回退 `tier0-deterministic`（3 筆草稿、`validationOk: true`）；`transcribeTeacherAudioToMarkers` 回傳 `cloudSpeechBlocked: true`、`fallback: "manual-marker"`；5 工具與拒絕守衛狀態保全皆通過。**未驗證界線**：已啟用 Gemini Nano 權重之實體桌面 Chrome 推論品質、真實課堂音訊口述轉標記、`web/index.html` UI 接入、Safari／iOS 真機與跨裝置驗收仍未執行。

**免碰手機手勢遙控練舞（[#274](https://github.com/sunpochin/dance-stamp/issues/274) 第三波 MVE-6 接入，2026-12-29）**：白話說，舞者站在手機兩三公尺外練舞時，以前每重播一次 A–B 循環或放慢速度都要跑回去戳螢幕。現在我們把經過驗證的「手勢防誤觸守門員」接進練習區：舉右手停住 1.5 秒就重播目前 A–B、雙手舉過頭交叉停住 1.5 秒就暫停／播放、雙手叉腰停住 1.5 秒就切換降速（1× → 0.75× → 0.5×）；甩手跳舞不會亂跳，按完還會冷卻 2.5 秒並要求先放下手，避免一直連發。更關鍵的是隱私：只有你親手按下「開啟手勢遙控」才會開前鏡頭（完全不用麥克風），畫面絕不上傳；只要按關閉、停止、切走分頁或離開頁面，相機就會立刻斷電關閉。目前靜態網站還沒把 33 點骨架模型一起包進來，所以畫面會誠實提醒你，同時保留遠距取景確認與 3 顆大按鈕快捷鍵，等你日後接上本機骨架來源就能直接自動辨識。

技術決策與取捨：（1）純邏輯狀態機獨立於 [gesture-remote.js](web/gesture-remote.js)，完整沿用 `633d270` 隔離驗證（`wave3-dance-ai.ts`）的時間不變門檻（`minHoldMs = 1500`、`maxGapMs = 400`、`maxWristSpeedPerSec = 0.22 span/s`、`maxAnchorDrift = 0.12 span`、`minVisibility = 0.3`、`minBodySpan = 0.08`），並新增跨次冷卻 `cooldownMs = 2500` 與同次手勢鎖定（`lockedGesture`，須回到自然姿勢或切換手勢才解除，避免長時間舉手在冷卻到期後重複觸發）；非有限時間戳與時鐘倒退亦無法繞過斷層或冷卻護欄；（2）相機生命週期與介面狀態抽至 [gesture-remote-ui.js](web/gesture-remote-ui.js)，採依賴注入便於以合成 mock 驗證隱私邊界：只在明確點擊 `enable()` 時以 `{ video: { facingMode: { ideal: 'user' }, width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 15 } }, audio: false }` 請求相機，並處理遲到授權串流（`sessionToken` + `AbortController` 立即 `track.stop()`）、`play()` 失敗回收、`ended`/`mute` 中斷自動釋放，以及零網路 API 上傳呼叫；（3）在 [index.html](web/index.html) 將 `#gesture-remote-panel` 置於 `#practice`（`data-deferred`）內，既貼近 `#loop` 與 `#practice-rate` 又不干擾預設 `body[data-comparison-only]` 雙片簡化流程，並於 [main.js](web/main.js) 的 `releaseCamera()`、`operation()`、`stop()` 與 `pagehide` 統一釋放，且同步更新 [web-assets.ts](scripts/web-assets.ts)、[types.d.ts](web/types.d.ts) 與 [style.css](web/style.css)；（4）誠實揭露未內建 33 點骨架模型：排除私自引入未經授權確認的外部 CDN 或多 MB 模型權重（會破壞零月費離線包與 `binaryAssetHashes`），也排除以像素區域動態偵測充當手勢辨識（易受燈光與甩手誤觸，破壞 `0/10` 誤觸基準），改以標準 `estimateLandmarks(video, timeMs, signal)` 介面等待後續本機骨架模型接入。合成單元測試置於 [gestureRemote.test.ts](tests/unit/gestureRemote.test.ts)（含 10 段動態舞蹈 0/10 誤觸、冷卻鎖定與遲到串流釋放）；2–3 公尺遠距離真機鏡頭、真實骨架模型推論與 Safari／iPhone 真機仍標記**未驗證**。

**逐格微調（±1 frame）與一鍵匯出並排／疊影定格對照圖（PNG）（[#301](https://github.com/sunpochin/dance-stamp/issues/301)，2026-12-29）**：白話說，就像翻連環畫一樣，舞者現在可以按「−1 格／+1 格」或鍵盤 `,`、`.`、`Shift+←`、`Shift+→` 一次只往前或退後三十分之一秒，停在最想檢查的手腳角度；覺得這張對照最清楚時，按一下「匯出定格對照圖」，程式就會把當下的並排（含可調並排縮放位置）或半透明疊影畫面、鏡像與人物跟隨裁切畫成一張清楚的大圖，並在角落寫上時間點直接下載成 PNG，完全不會蓋掉原本的影片、VS 輸出或筆記。

技術決策與取捨：（1）新增純輔助模組 [frame-snapshot.js](web/frame-snapshot.js) 並登錄於 [web-assets.ts](scripts/web-assets.ts) `webFiles`，讓建置、本機主機、離線 SW manifest 與下載包共用同一白名單；（2）逐格計算以 `DEFAULT_FRAME_RATE = 30`（`1/30s`）為預設，在 `stepFrameTime`／`stepFrameMs` 嚴格夾緊於 `[0, max]`，僅於距離整毫秒 `<= 1µs` 時收斂浮點殘差而不截斷雙精度，避免 `3 × 1/30` 變成 `1.099999` 漂移；同時在 [main.js](web/main.js) 以 `comparisonElapsedMs` 保留亞毫秒狀態，避免 `<input id="scrub" step="0.01">` 的原生滑桿步進把 `1/30s` 強制捨入成 `10ms`；（3）鍵盤快捷鍵經 `resolveFrameShortcut` 守門，僅處理 `,`、`.`、`Shift+ArrowLeft`、`Shift+ArrowRight`，遇輸入框／下拉選單／對話框開啟（避讓 [follow-ui.js](web/follow-ui.js) 人物選框 `Shift+方向鍵`）、`Ctrl/Meta/Alt` 或組合輸入一律放行，未修改的 `ArrowLeft`/`ArrowRight` 保留給原生滑桿 `0.01s` 微調；焦點位於 `#reference-seek` 或 `#self-seek` 時只微調該側來源，其他非時間軸滑桿（疊影／可調並排）不攔截；（4）PNG 合成直接複用 [comparison-renderer.js](web/comparison-renderer.js) 的 `drawSideBySide`、`drawOverlay` 與 `drawAdjustedSide`，於全新離屏 `1280×720` `{ alpha: false }` 畫布繪製並疊加不隨影片鏡像的等寬時間膠囊標籤（並排置於頂部 `48px` 黑帶右側以避開舞者及 `示範`/`我` 文字，疊影置頂置中），`exportSnapshotPng` 於 `finally` 立即歸零釋放離屏畫布並延遲 `1000ms` 撤銷臨時 Blob URL，檔名僅含模式與毫秒時間戳（不帶原片檔名）；（5）排除以 `setInterval` 或改動 `#scrub` `step`（會破壞既有 `0.01s` 方向鍵回歸）、重寫另一套繪圖函式、覆寫 `#canvas` 或同步呼叫 `revokeObjectURL`（恐致非同步下載中斷）、或引入付費 API／雲端處理／AI 評分。

驗證與界線：新增 [frameSnapshot.test.ts](tests/unit/frameSnapshot.test.ts)（5 案／逐格邊界與 3× 無漂移、時間標籤／隱私檔名、快捷鍵避讓、並排／可調並排／疊影與跟隨裁切合成、PNG 下載延遲釋放與錯誤清理）。`check-harness.ts`（59 指紋）、`check-public.ts`（500 追蹤檔）、`typecheck`、`lint`（0 warnings / 0 errors，19 項既有 info）與 `build`（`dist/web` 版本 `1b72afc21d0282de`）均通過；`frameSnapshot.test.ts` + `comparisonRenderer.test.ts` 8/8（104 斷言）通過；完整 `bun run test:unit` 在本機多工作樹併發 CPU 負載下僅見既有高耗時案例觸發 5s 逾時（非邏輯失敗）：首輪無 `node_modules` 時 `storageCompletion.test.ts` 全過（554ms／1446ms）而缺二進位檔，補裝依賴後 789/792 通過，獨立重跑 `releasePackage.test.ts` 7/7 通過（`storageCompletion.test.ts` 10s 負載逾時，CI 仍須確認全綠）。真實瀏覽器實際觸發 PNG 下載耗時（目標 <100ms）、雙側影片解碼逐格手感、觸控與原生 Safari 皆標記「未驗證」。

**自動爬坡加速練習模式（[#304](https://github.com/sunpochin/dance-stamp/issues/304)，2026-12-29）**：白話說，以前想從慢動作一路練到原速，每次跳完一段就得停下來伸手去改速度，感覺剛抓到節奏又被打斷。現在只要打開「自動爬坡加速」，設定「從多慢開始（例如 0.6×）」、「想練到多快（例如 1.0×）」、「每次加多少（例如 +0.1×）或總共跳幾輪」，再挑一段輪間喘氣時間（例如 4 拍提示音或 3 秒倒數），系統就會像陪練的老師一樣，一輪一輪幫你慢慢加速、在中間幫你數拍喘口氣，畫面清楚寫出「第 2/4 輪 · 0.75×」，想停或重跑也都只要按一下。沒勾選時，原本的單純 A–B 循環和手動變速完全不受影響。

技術決策與取捨：（1）新增純狀態機模組 [tempo-ramp.js](web/tempo-ramp.js)（零 DOM／音訊相依；逾時防護使用 `setTimeout`／`AbortSignal`），統一處理設定驗證、速度階梯（以 `roundRate(start + i * step)` 直接計算並將尾輪夾在 `targetRate`，避免浮點累加漂移；指定輪數模式之內插與端點統一取三位小數確保單調不遞減且不超出 `[start, target]`；總輪數上限 32 輪防止極小增量拖垮介面）、輪間緩衝計算、`planRestBeatCues` 拍格相位對齊與 `unlockAudioForRest` 音訊解鎖逾時退回，以及 `idle / playing / resting / paused / completed / cancelled` 不可變狀態轉移；所有非法或過期事件皆保持原狀態（例如只在 `playing` 接受 `ROUND_ENDED`，防止 `tick` 與 `ended` 同時抵達造成連跳兩輪）；（2）輪間拍數倒數依「下一輪速度」放慢間隔（`60_000 / bpm / nextRate`），讓舞者提早抓到下一輪節奏，提示音直接重用 [beats.js](web/beats.js) 的監聽端 `scheduleCountIn`（不進入影片輸出音軌，亦不更動既有 `countInPlan` 錄影 4/8 拍與三速度契約）；啟動拍數模式時於 Start 點擊同步堆疊先觸發 `prepareAudio()`，若解鎖仍被瀏覽器掛起逾時則由 `unlockAudioForRest` 平滑退回畫面倒數並在晚到解鎖且仍閒置時掛起音訊；拍間暫停續數以 `planRestBeatCues` 對齊原拍格避免最後一拍縮短；若尚未保存 BPM 則清楚拒絕拍數模式而不亂猜預設 BPM；（3）在 [index.html](web/index.html)、[style.css](web/style.css)、[main.js](web/main.js) 與 [types.d.ts](web/types.d.ts) 接入練習區（預設收合、與單純 A–B 循環互斥、執行期間停用設定與 `#practice-rate` 並在停止／完成後還原手動速度；以 `practiceSeekTarget` 獨立追蹤程式回捲，避免暫停後晚到的 `seeking` 誤停爬坡；設定驗證失敗且未鎖定播放時同步清除 `rampState` 並重繪；輪間休息暫停不誤觸 `stopPractice()` 或提早 `audio.suspend()`；`#ramp-status` 僅在輪次或階段變更時寫入 `aria-live="polite"`，高頻倒數文字置於 `aria-live="off"` 並搭配原生 `<progress>` 呈現完成輪數）；（4）納入 [web-assets.ts](scripts/web-assets.ts) 白名單同步建置與離線快取，且不變更 `DATA_FORMAT.md` 備份格式或 `RECORD_COMPARE.md` 同步門檻。排除項目：把爬坡狀態混進 `#library` 持久化（增加 schema 遷移風險且屬於當次練習設定）、引入 AI 自動調速或評分（違反產品不變量）、未經授權即改寫 `beats.js` 既有驗證契約。單元測試補於 [tempoRamp.test.ts](tests/unit/tempoRamp.test.ts)；真實手機瀏覽器與拍點提示音聽感仍標記未驗證。

**#272 第一波 MVE-3b：Top-3 客觀動作差異熱點雷達接入 `web/`（2026-12-29）**：白話說，練舞的人比完老師和自己的影片後，常常不知道該從哪一秒開始重看；現在只要在比較區按一下「找出 Top-3 差異熱點」，電腦就會在自己的裝置裡直接找出最多 3 個動作差比較明顯的時間點，並寫上簡單客觀的說明（例如「動作時間晚於老師約 200 ms」或「動態重心比老師偏高約 15%」），點下去就會馬上跳到共同時間線重看。它**絕對不打分數、不評等級、不說你跳得好不好**，只幫你省下拖來拖去找時間點的心力，而且影片完全不會離開你的手機或電腦。

技術決策與取捨：（1）新增純數學模組 [diff-hotspots.js](web/diff-hotspots.js)（零 DOM、零外部套件），共用 `selectTopHotspots` 非極大值抑制核心（預設 `maxHotspots = 3`、`nmsGapMs = 1500`，對 `timing_lag` 2.5 秒滑動視窗再做同方向平台去重，並以確定性順位排序後依共同時間線升冪輸出 `hotspot-1..3`，回傳物件結構刻意排除 `severity`／`score`／`grade`／`rating` 等任何評分欄位）；（2）在同一個純數學核心中並存三條對齊路徑：**既有追蹤軌跡路徑**（`detectTrackDiffHotspots`，直接重用 [follow.js](web/follow.js) `Track` 與 [timeline.js](web/timeline.js) `comparison`/`positions` 映射 `0.5×`/`0.75×`/`1×` 速度、偏移與鏡像，並依 `refAspect`／`selfAspect` 先將水平座標轉成畫面高度單位，再以中位數框高正規化後計算 `timing_lag`、`center_height`、`lateral_shift`）、**本機動態輪廓路徑**（`computeGridLuma`＋`summarizeSilhouetteStep`＋`detectProfileDiffHotspots`，以 `24×24` 離屏畫布取樣最多 121 格（`120` 個區間，含起點 `0 ms` 與終點 `durationMs`；定位時若支援 `requestVideoFrameCallback` 會先訂閱再 `seek`，並以 `400 ms` 短逾時退回防止尾段重複影格卡死；單側跟隨退回輪廓分析時兩側皆傳 `track: null` 使用全畫面避免裁切差異誤報）、對兩側同時有效的配對取樣點（能量 `>= 0.25` 且至少 4 對，略過起始補齊用 `0 ms` 零能量基準點）以配對比例中位數估算整體增益差並正規化（避免獨立門檻過濾造成跨門檻增益誤報，亦避免短暫爆發拉高基準；惟若無已知相機增益且超過半數取樣同時偏高，數學上無法區分全局增益與過半區段爆發；常數亮度偏移搭配裁切仍可能產生 `motion_energy` 誤報，無法完全消除光線差異），能量差改於至少 2 筆真實取樣點且以老師同期平均能量為分母計算相對百分比並在老師動態微弱時退回 `pts` 描述以免出現「小於 200%」等不合理說法，無法建立配對比例校準（配對點 `< 4`）時則不視同零差異，若單側原始平均能量 `>= 4` 且另一側 `< 1`（避開編碼微閃爍雜訊底線）仍以 `pts` 誠實回報單側明顯動作變化，重心比較扣除各自中位數基準以消除固定構圖高度差，且僅於 `hopMs <= 200` ms 時執行 `timing_lag` 偵測，避免長片粗取樣誤報大量延遲），以及對應 `#272`（Git 歷史 `633d270`／`07b5987`）的 **33 點骨架路徑**（`detectPoseDiffHotspots`，保留給未來姿態模型直接接入）；姿態與追蹤路徑皆驗證 `hopMs` 為有限正數並限制最大取樣步數上限 `20_000`；（3）在 [diff-hotspots-ui.js](web/diff-hotspots-ui.js) 採自動優先重用兩側跟隨軌跡、缺軌跡時退回本機動態輪廓分析，沿用既有 `operation()` 操作鎖與 `seek`/`align` 確保停止鍵可立即中止、取消或失敗時以 2.5 秒逾時保護還原先前預覽位置與畫布（避免解碼卡住鎖死操作）並於還原期間取消時仍保留停止提示至下次分析或設定變更、設定變更保留舊點並標示過期（含零結果與未就緒提示）、換片清空、DOM 全採 `createElement`＋`textContent`（無 `innerHTML`）、同一批熱點原地更新 `disabled`/`aria-current` 避免重建節點遺失鍵盤焦點；（4）排除引入數 MB 的 `PoseLandmarker` 新模型或雲端推論（違反零月費與最小包體取捨），亦嚴禁任何主觀舞蹈分數或好壞評價用語；（5）將 `diff-hotspots.js` 與 `diff-hotspots-ui.js` 納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單，建置、服務、離線 manifest 與下載包共用同一來源。單元回歸補於 [diffHotspots.test.ts](tests/unit/diffHotspots.test.ts)（覆蓋零評分用語檢查、NMS 去重與延遲平台去重、時間升冪排序、姿態／追蹤／動態輪廓三路徑、橫直拍寬高比、無效 `hopMs` 防護、短片爆發定位、長片噪聲不誤報延遲、固定構圖平移不誤報重心、相對百分比合理邊界與白名單）；實拍舞片（`private-media/`）、真人動態輪廓雜訊誤報率與 Safari／iPhone 真機介面互動目前標記**未驗證**。

**#272 第一波 MVE-3a 一鍵等高疊影自動對齊接入（2026-12-29）**：白話說，以前要把半透明的老師和自己疊成一樣高，得來回拉動大小、左右與上下三個滑桿慢慢喬；現在只要按一下「一鍵等高對齊」，工具就會完全留在你的手機或電腦裡，找出兩邊的人、用數學算出「自己要放大幾倍、往哪裡移」並自動套用，老師原本的位置與透明滑桿都不會被動到。如果畫面太暗找不到人、人太小、或是旁邊站了體型差不多的舞者怕對錯人，它會誠實跳出提醒並保留原本手動設定，不會亂改數字，也不用擔心影片離開裝置。

技術決策與取捨：（1）新增零 DOM／零網路純函式模組 [overlay-align.js](web/overlay-align.js)，重用 [timeline.js](web/timeline.js) 的 `contain()` 作為單一等比填滿來源，嚴格反解 [comparison-renderer.js](web/comparison-renderer.js) `drawLayer()` 的中心縮放、鏡像與 `contain` 投影公式（涵蓋偏離中心、鏡像、跨長寬比 `16:9` vs `9:16`、啟用跟隨裁切後之比例及非預設老師圖層）；同步保留 MVE-3 的 `computeAutoOverlayAlignment()` 33 點骨架中位數閉式求解入口，並以 `solveOverlayLayer()` 共用給 `computeBoxOverlayAlignment()` 與 `alignDetectedOverlay()`，避免複製兩套逆運算。（2）新增薄瀏覽器轉接 [overlay-align-ui.js](web/overlay-align-ui.js) 並納入 `scripts/web-assets.ts` 白名單，**重用既有本機 `/person-worker.js`（EfficientDet-Lite0）單次建立一個 Worker 依序偵測老師與自己**，沿用 SIMD 探測、單次冷 Worker 相容回退與 30 秒逾時／`AbortSignal` 取消釋放，完成即終止 Worker 釋放 WASM 記憶體；不在此波額外捆綁新的 `PoseLandmarker` 模型檔案以控制離線包體積，且不更動 `follow-ui.js`／`person-worker.js` 以保持既有跟隨基準指紋不變。（3）誠實拒絶與多人守門：`selectPrimaryPersonBox()` 要求單一主舞者（空畫面 `no-person`、過小 `too-small`、無效座標 `invalid`；多人時僅在對所有其餘有效候選框皆符合面積比 `>= 1.8` 且高度比 `>= 1.35` 才忽略明顯較小的背景旁人，否則回傳 `multiple-people` 並引導使用者先框選跟隨或手動調整），且偵測失敗／取消／信度不足絕不覆寫既有 6 顆滑桿或可見度；若已啟用 `#322` 局部放大鏡，則誠實提示先切回「全身 1×」再對齊，避免 `frameCrop` 與 `loupeCrop` 座標不一致。（4）UI 在 `#overlay-layout` 內新增 `#overlay-auto-align` 與獨立狀態列 `#overlay-auto-align-status`（保留 `#overlay-layout-status` 原有文案與手動微調／重設能力），預覽播放期間停用自動偵測按鈕避免搶佔 `operation()` 鎖、同時維持手動滑桿可即時調整；換片、音軌自動對齊成功更新偏移、手動拖動或按重設會清空過期摘要。輸出不含任何主觀評分欄位，並於 `overlayAlignmentToSliderValues()` 依滑桿步長（縮放 `1%`、位移 `0.5%`）與範圍夾限並消除 `-0%`。排除方案：另塞一套雲端 API（違反零月費與本地隱私）、修改 `person-worker.js` 回傳格式（影響既有基準雜湊）、自動偵測背景靜默覆蓋手動設定。合成單元測試 [overlayAlign.test.ts](tests/unit/overlayAlign.test.ts) 直接對照 `drawLayer()` 實際呼叫矩陣驗證投影誤差與 Worker 生命週期；真實舞片（轉身遮擋、教室鏡面多人）與 Safari／iPhone 真機驗收仍標記未驗證。

**鏡像感知「腳步／手勢框架」雙側同步局部放大鏡（[#322](https://github.com/sunpochin/dance-stamp/issues/322)，2026-12-31）**：白話說，在手機小螢幕並排看老師跟自己的全身影片時，腳尖有沒有踩實、雙手怎麼扣指常常小到看不清楚。現在只要點一下「腳步特寫 2×」或「手勢框架 2×」，兩邊畫面就會同步放大同一個身體部位；想再放大到 3× 或左右微調也行，而且就算只有其中一邊開了鏡像，滑桿往左永遠都是看螢幕左邊。預設只做即時預覽不影響原本匯出的全身影片，勾選「匯出 VS 時保留目前放大視角」後才會連同特寫一起存檔。

技術決策：新增無狀態純幾何模組 [zoom-loupe.js](web/zoom-loupe.js)（納入 [web-assets.ts](scripts/web-assets.ts) 白名單與離線建置 manifest），在既有全身框或 [follow.js](web/follow.js) 人物跟隨框之上疊加子裁切：（1）提供 `full`（`1×`，`anchorY = 0.5`）、`footwork`（對焦 `[0.45, 1.00]`，`anchorY = 0.75`，`2×` 落在 `50%–100%` 保留鞋底著地處）與 `upper-frame`（對焦 `[0.05, 0.60]`，`anchorY = 0.325`，`2×` 落在 `7.5%–57.5%` 保留手勢與肩頸）三組預設，`zoom ∈ [1, 3]`、`panX/panY ∈ [-1, 1]`；（2）鏡像感知平移以 `effectivePanX = mirror ? -panX : panX` 反轉來源 X 位移，讓 `drawSideBySide`、`drawOverlay`、`drawAdjustedSide` 皆維持螢幕左右方向一致性，並以預設焦點做分段線性 `panY` 插值避免腳步預設產生無效死區；（3）長寬比採 `subH = baseH / zoom`、`subW = clamp(subH * targetAspect, baseW / zoom, baseW)`，讓直式 `9:16` 放入 `640×672` 半框時適度展開填滿寬度不留過寬黑邊、橫式 `16:9` 保留至少 `baseW / zoom` 寬度避免切掉寬手勢，且永遠不超出 `baseCrop` 以免混入跟隨框外旁人；（4）`clampCrop` 嚴格夾限 `[0, sourceWidth] × [0, sourceHeight]`（含 IEEE 754 微小溢界修正）並維持寬高最小 `MIN_CROP_PX = 2`（來源 `< 2px` 但 `> 1px` 時取來源邊長），防止 Safari／Chrome `drawImage` 靜默不畫或閃黑；（5）`isDefaultLoupe`（`zoom === 1 && panX === 0 && panY === 0`）走快路徑，維持原並排與 `adjusted-side` 預設逐像素一致且不增加 `frame.time` 讀取。排除另建雙 `<video>` 放大播放器（違反既有單時鐘與資源約束）與複製第二套 renderer；`#loupe-export` 預設關閉並納入 `recipeSignature` 與 `diagnostics.export.loupe`，匯出時以操作鎖固定 `exportLoupe`。回歸測試見 [zoomLoupe.test.ts](tests/unit/zoomLoupe.test.ts)；真機 Safari／Chrome 放大預覽與特寫 VS 成檔目前標記未驗證。

**放大鏡重設後的 `outputRecipe` 狀態文字順序修正（[#347](https://github.com/sunpochin/dance-stamp/issues/347)，跟進 #322 / PR #340）**：白話說，以前如果你先打開放大鏡並勾選「匯出 VS 時保留放大視角」做了一支特寫成品，接著重新打開同一段練習影片，畫面明明已經幫你恢復成全身 1×，下面的提示文字卻還沒反應過來，短暫誤報「這支影片對應目前的比較設定」。現在我們讓程式先同步清回全身與預設版面，再檢查匯出成品跟現在畫面一不一樣，提示就會立刻誠實提醒你「這是先前設定的 VS」，不會再自己慢半拍。

技術原理與取捨：在 [main.js](web/main.js) 抽出 `overlayAvailable()` 與 `syncOverlaySources(available)` 共用函式，並於 `updateIntersection()` 呼叫 `recipeSignature(value)` 比對 `outputRecipe` 之前先執行 `syncOverlaySources()`（同時間仍在 `updateOverlayControls()` 內保留相同呼叫以維持 `sources === overlaySources` 冪等性，避免打亂 `updateFrameControls()` 讀取 `$('export').disabled` 的既有順序）。與只在 `resetLoupe()` 後補寫 `#output-status` 的替代方案相比，先於 `recipeSignature(value)` 同步重設能一併消除 `resetOverlayLayout(false)`（疊影版面滑桿）與 `resetLoupe(false)` 雙重過期簽名誤差，且不觸動 `zoom-loupe.js` 核心幾何與任何資料 schema。同步於 [zoomLoupe.test.ts](tests/unit/zoomLoupe.test.ts) 為既有的最小 `CanvasRenderingContext2D`／`HTMLCanvasElement` 測試替身補上原因註解，並新增 VM 抽取回歸測試驗證 `loupe-export` 與疊影版面匯出後變更來源 URL 的 `#output-status` 行為；真實瀏覽器／真機手動點測本輪標記未驗證。

**漸進將 `.js` 遷移至 `.ts`：Phase 1 建置與覆蓋率管線支援（[#330](https://github.com/sunpochin/dance-stamp/issues/330)，2026-12-30）**：白話說，以前瀏覽器只看得懂 `.js`，所以我們在 `web/` 裡寫 `.js` 再靠一大堆註解（JSDoc）提醒電腦「這是什麼資料」；這就像寫故事時每句話旁邊都要另外貼便利貼解釋，久了又累又容易漏掉檢查。現在我們先把「自動翻譯機」裝進建置與測試流程：以後 `web/` 裡只要把檔案改成 `.ts`，建置時就會自動翻譯成瀏覽器能直接跑的 `.js`，測試覆蓋率也能照常算分數，而且還沒改的舊 `.js` 照樣運作，不會跟目前正在進行的二十多個修改打架。

技術決策與取捨：（1）於 [web-assets.ts](scripts/web-assets.ts) 新增 `isAppSourceFile`、`transpileWebTs`（使用 `Bun.Transpiler({ loader: 'ts', target: 'browser' })` 單檔去型別轉譯，並以 `scanImports` 拒絕所有非 `.js` 結尾的執行期相對／根路徑匯入與再匯出，避免 `Bundler` 解析模式放行瀏覽器原生 ESM 找不到的路徑）、`assertNoDuplicateWebSources` 與 `resolveWebSource`（同檔名 `.ts` 與 `.js` 不可並存，採 fail-closed 拒絕避免靜默遮蔽），並由 [build-web.ts](scripts/build-web.ts) 改以實際解析路徑交給 `Bun.build` 驗證及產出 `dist/web/*.js`，保留零 runtime 依賴、1:1 原生 ESM 輸出與 SW manifest SHA-256 指紋；同時在 `sw.js` 注入處加佔位符存在斷言，避免日後轉譯 `sw.ts` 時註解遭移除卻靜默產出空 manifest；（2）更新 [tsconfig.json](tsconfig.json)（啟用 `verbatimModuleSyntax: true`，強制型別匯入／再匯出明確加註 `type`，防止 `Bun.Transpiler` 殘留已抹除型別造成瀏覽器 `SyntaxError`）、[tsconfig.sw.json](tsconfig.sw.json) 與 `tests/app-coverage/`（[instrument.ts](tests/app-coverage/instrument.ts) 啟動即呼叫 `assertNoDuplicateWebSources` 防止重複來源混入分母、[unit-preload.ts](tests/app-coverage/unit-preload.ts)、[run-app.ts](tests/app-coverage/run-app.ts) 同時相容單雙引號版號替換、兩支 `verify-*-downloads.ts`），讓 `.ts` 先去型別再進 Istanbul 插樁且雜湊仍鎖定原始 `.ts` 檔；（3）排除在本輪一次性將全體 `web/*.js` 改名（目前有 20+ 個進行中 PR 編輯 `web/*.js`，一次改名會造成大量 rebase 衝突）、排除引入額外 bundler（如 Vite／esbuild）或改動第三方預編譯 `vision-*.js`。已知限制：`Bun.Transpiler` 不產出 source map，因此 `.ts` 覆蓋率位置目前對應轉譯後 JS 行號，且 `sw.ts` 仍受 manifest 註解佔位符斷言保護而暫緩遷移；本輪僅完成 Phase 1 管線與 [webTsPipeline.test.ts](tests/unit/webTsPipeline.test.ts) 單元測試，既有產品 `.js` 檔與真機流程未變動亦未重測；Phase 2（逐模組遷移 `web/*.js`、評估 `.ts` source map／`sw.ts` 注入方式並開啟 `noImplicitAny: true`）與 Phase 3（`tests/browser/`、`scripts/qa/` 遷移）列於 #330 追蹤。

**Layer 2 白箱紅隊資安審計與信任邊界硬化（[#326](https://github.com/sunpochin/dance-stamp/issues/326)，2026-12-31）**：白話說，這次像把 Dance Stamp 的門鎖、信箱跟文件夾全部敲打檢查一遍，雖然沒有發現能偷密碼或亂跑壞程式的大洞，但補緊了幾個會讓程式卡死或誤信壞紀錄的小縫隙：像超多層疊在一起的假備份、寫壞的日期、藏了倒排字元偽裝副檔名的分享檔名、會蓋掉雲端真實狀態的本機暫存，還有不正規的雲端網址。詳細清單與白話／技術說明都保存在 repo 內的審計報告。

技術決策：針對五大威脅域完成白箱審計（見 [審計證據](docs/evidence/issue-326-security-audit.md) 與對抗測試 [securityAudit.test.ts](tests/unit/securityAudit.test.ts)），確認 `wrangler.jsonc` 僅部署靜態資產 `./dist/web`（無 Worker API／KV／D1／R2），全 `web/` 零 `innerHTML`／`eval` HTML sink，安全標頭硬化則沿用開啟中之 PR #328（Refs #327）避免重複衝突。最小修補涵蓋：（1）`web/library.js` 將 `rejectDangerous` 改為顯式堆疊巡覽（上限 32 層／500,000 節點）並修補 `courseDate` 的 `Invalid Date` `RangeError`；（2）`web/cloud-snapshot.js` 重用 `rejectDangerous`、捕捉 JSON 解析例外、收緊 UUID regex 並對 `fileId !== null` 強制 `video/*` MIME；（3）`web/cloud-sharing.js` 擋除 C0/C1 與 Unicode bidi 檔名控制符並容忍缺失 `appProperties`；（4）`web/cloud-share-ui.js` 抽出 `mergeLocalShareJob` 讓遠端欄位優先、僅於 `operation`/`size` 吻合時補回本機核對雜湊與未送達收據；（5）`web/google-drive.js` 拒絕含 userinfo 的 URL、`upload()` 僅限 `/upload/drive/v3/` session、`authorize()` 先驗 `response.ok`；（6）`web/cloud-practice-ui.js`、`web/cloud-ui.js`、`web/storage.js` 收緊陣列、綁定型別與 UUID 邊界。排除提前改動 `webHeaders`（避免與 PR #328 衝突）及移除 `'wasm-unsafe-eval'`（MediaPipe WASM 必要）。線上 Cloudflare 邊緣行為、真實 Google OAuth 與真機仍標記未驗證。

**盲練遮罩記憶抽考模式（[#320](https://github.com/sunpochin/dance-stamp/issues/320)，2026-12-31）**：白話說，一直盯著老師影片跳，很容易變成「眼睛在抄答案」，一關螢幕站上舞池只聽音樂就會忘記動作。現在在練習區加上一塊可以隨時拉開的「小布幕」：音樂照常播放不中斷，你可以選「輪替抽考」（第 1 輪看老師、第 2 輪拉上布幕自己跳）、「後半八拍遮罩」（前 4 拍看起手、後 4 拍自己收尾）或「全遮純聽音樂」（想看姿勢時按空白鍵、點一下布幕或暫停就立刻打開）；完全不打分數也不判對錯，純粹幫身體記住只聽音樂怎麼跳。

技術決策與取捨：（1）新增純函式狀態機 [recall-mask.js](web/recall-mask.js)（不碰 DOM、牆鐘或任何評分欄位），重用 [beats.js](web/beats.js) 的 `beatPosition` 僅依原片毫秒時間 `sourceMs` 與整數循環輪次 `loopIndex` 判定遮罩狀態，確保 `0.5×`／`0.75×`／`1×` 變速下切點完全一致且不漂移；（2）預設關閉（`mode: 'off'`），`half-eight` 模式在缺 `BeatGrid` 或尚未進入第一拍時安全回退不遮蔽（`missing-beat-grid`／`before-first-beat`），暫停立即揭曉（`paused`），且切換模式／重開影片／刪除影片／開始新 A–B 循環時重設輪次與暫時揭曉；（3）A–B 循環輪次於 `rewindPractice(seconds, signal, advanceLoop)` 內實際 `seek` 完成且未中止時才累加一次，共用既有 `practiceSeek` 防止 `tick` 與 `ended` 同時抵達尾端造成雙重計數，並排除手動往回修改 A 點誤計為完成一輪；（4）雙層隔離保護錄影與成片：DOM 布幕僅疊在 `#reference`（保留底部 48px 原生播放控制列）與 `#practice-canvas` 視覺上方，完全不改動原音訊、不繪入 `#canvas`／`#overlay-canvas`／`#adjusted-side-canvas`，且於 `active` 鎖持有期間（`beginTake` 錄影、匯出 VS、雙片比較）強制回傳 `suspended` 隱藏布幕；（5）無障礙、防繞過與既有測試相容：提供 `aria-pressed`、`role="status"`（僅於狀態變化時更新避免影格洗版）、點擊布幕後焦點轉交 `#recall-peek`、`Space` 鍵盤揭曉避開原生互動元件與開啟的 `dialog` 且僅在 `canPeek` 為真時觸發（離開可揭曉區間自動清除 `peeking`，避免前 4 拍誤按空白鍵跳過後續盲練）、盲練啟用期間阻擋單一 `<video>` 子母畫面與原生全螢幕（`disablePictureInPicture`／`controlslist="nofullscreen"` 與 `enterpictureinpicture`／`fullscreenchange` 離開保護）並提供 `#recall-fullscreen` 讓 `#reference-stage` 連同布幕一起全螢幕、`@media (prefers-reduced-motion: reduce)` 停用轉場動畫，並在 `#practice` 內採語意化 `<fieldset>`／`<legend>` 而非 `<details>` 以維持既有 `tests/browser/beats.js` 之 `#practice details summary` 選擇器契約；（6）納入 [web-assets.ts](scripts/web-assets.ts) `webFiles` 白名單與 [recallMask.test.ts](tests/unit/recallMask.test.ts) 單元回歸。排除 CSS `opacity: 0`／`display: none` 隱藏 `<video>`（避免部分瀏覽器節流解碼或中斷原音訊）與任何 AI 評分邏輯；實機觸控、iOS Safari 原生全螢幕（`webkitSetPresentationMode`）與瀏覽器畫面行為仍須另補真機驗證（本次僅完成純邏輯測試、`bun run check` 與靜態建置檢查）。

**跨模型互相審查、Fail-Closed 降級鏈與鎖定 HEAD 合入規則同步（2026-12-29，2026-12-31 修訂並對齊 ReviewLatch v1）**：白話說，為了讓新下載的電腦與遠端雲端環境都跟本機有一樣嚴格的「互相挑錯與安全門鎖」習慣，我們在 [AGENTS.md](AGENTS.md) 第 5、6 節與 [審查方法](docs/agents/review.md) 把規則對齊專案內建的門鎖設定（`reviewlatch.json`）：寫程式的 AI 絕不能自己蓋通過章，要先尊重門鎖設定指定的審查條件或跨廠商唯讀工具審查；就算所有跨廠商通道都冷卻，也只有在低風險、沒卡門鎖、沒未決外部真人留言時，才能派至少兩位零歷史乾淨上下文的不同模型（至少一位達高階推理等級）審完最新 40 碼版本號。嚴重問題（`P0`／`P1`／`impact-class`）必先歸零、最多修 3 輪就停損請示，且經人類明確授權合入時須先用純唯讀 `bun run pr:status` 確認過關，再以 `--match-head-commit` 鎖定最新 40 碼版本號合進 `main`。同時如實區分「舊版紙上規則模組（`mergeGuard.ts`）」與「實際掛上去的指令守衛（`destructive-guard.sh`）」，不誇大現行 hook 的攔截範圍。

技術決策：於 [AGENTS.md](AGENTS.md) 第 6 節與 [審查方法](docs/agents/review.md) 明定對齊 [reviewlatch.json](reviewlatch.json) 與 ReviewLatch v1（純唯讀 `status`／`threads`／`gate` CLI，PR #332 已移除 `pr:merge` 與 `mergeMethod`）的 fail-closed 審查合入契約，並同步更新第 5 節現況描述（如實區分既有 `web/` 桌面預覽、`harness`／`linux-install-restart`／`app-coverage` CI 與 ReviewLatch／bot 審查設定，以及尚未建立之正式發布部署與不可替代之真機驗收）：（1）以 [reviewlatch.json](reviewlatch.json) 為審查閘門（`review`、`baseBranches`、`requiredChecks`）之單一來源，不在文件重複寫死會隨設定 PR 演進的 `review.kind`／`logins`／`minimum`；若設定要求鎖定審查或外部 bot 則採 fail-closed，並明確指出 `bun run pr:gate`／`pr:status` 不讀取豁免 label，解除阻擋須由擁有者調整 `reviewlatch.json` 或於 GitHub UI 人工合併（Agent 仍禁止變動 `codex-review-waived` 等豁免 label 或偽造 commit status），公開倉亦不主動送出外部 Codex／Gemini 機器人提及或斜線觸發指令；（2）未被鎖定閘門阻擋且外部審查機器人全數冷卻時，依序降級至已訂閱跨廠商唯讀 CLI，僅在跨廠商通道全數不可用且屬本人自有非 Tier 2／非治理／非安全／非 CI／非發布、無鎖定外部 bot gate、無未決外部真人留言之 PR 時，方允許 `>= 2` 個零歷史乾淨上下文不同模型（至少 `1` 個達 `Neon High`／`Carbon` 等級）覆核最新 40 碼 `HEAD` SHA；（3）以 `P0`／`P1`／`impact-class` 為硬性合併阻擋項（非 `impact-class` 之 `P2`／`P3` 可於範圍內修淨或開票追蹤），強制 `MAX_AGY_REVIEW_ROUNDS = 3` 停損及外部真人留言／治理／安全／Tier 2 人工停等閘門；（4）授權合併流程為先通過純唯讀 `bun run pr:status <PR>`（`pr:gate` 僅採 `purpose: 'review'`，不核對 `requiredChecks`／`mergeable`／`mergeState`／`release`／`dependents`，合併前必跑 `pr:status`）再執行 `gh pr merge <PR> --merge --match-head-commit <40-char SHA>`，並誠實標註 [mergeGuard.ts](scripts/mergeGuard.ts) 目前僅為舊版規則與單元測試模組，`.claude/settings.json`／`.codex/hooks.json` 現役 `PreToolUse` hook 僅啟用 `destructive-guard.sh`（對齊 [HARNESS.md](docs/ai/HARNESS.md) 與 `scripts/check-harness.ts`）。排除四個替代方案：繼續在規範寫入已移除之 `bun run pr:merge`／`mergeMethod` 或允許無鎖版 `gh pr merge`／`squash`（與 PR #332 ReviewLatch v1 契約及鎖定 HEAD 防護衝突）、在文件重複寫死 `review.kind: "codex"`（與後續 `reviewlatch.json` 調整脫節）、宣稱 `mergeGuard.ts` 已作為現役 hook 攔截（誤導風險防線現況）、以及允許單一同廠商 `pro`／`flash` 降級自審或仰賴本機私人全域設定（削弱跨廠商獨立性並造成環境漂移）。本輪純屬治理規則與文件更新，以 `bun run check` 與 `git diff --check` 驗證，不觸及產品程式與真機驗證。

**Salsa Son Clave 節拍器、On1／On2 燈號與練習微弱拍點引導（[#303](https://github.com/sunpochin/dance-stamp/issues/303)，關聯 [#19](https://github.com/sunpochin/dance-stamp/issues/19)，2026-12-29）**：白話說，以前的節拍器只會「咚、滴、滴、滴」平均數拍，Salsa 舞者想練習聽出 **2-3／3-2 Clave 木棒節奏**、或在 **On1（1・5 重拍）與 On2（2・6 重拍）** 中認出要停住喘口氣的第 **(4)、(8)** 拍，都得靠腦袋硬算；另外遇到原曲鼓點很不明顯時，也沒辦法一邊播老師影片一邊疊加輕輕的拍子。現在我們替節拍器加上兩組木棒節奏按鈕和八拍重拍燈號，並把休止拍加上括號與虛線標清楚；主練習畫面也多了一個預設關閉的小開關，打開後只會在耳機／喇叭輕輕打拍，絕不會混進錄影或比較影片，暫停時先休眠聲音工具以免手機靜音，關閉開關、清除拍點、換片或關掉分頁時會徹底收好。

技術決策與取捨：（1）**純邏輯集中於 [beats.js](web/beats.js)**，以 2 小節 4/4 拍的 16 個八分音符槽位整數定義 `SON_CLAVE_SLOTS`（`2-3`: `[2, 4, 8, 11, 14]` 對應 `2, 3, 5, 6&, 8`；`3-2`: `[0, 3, 6, 10, 12]` 對應 `1, 2&, 4, 6, 7`），並提供 `claveSchedule`（以乘法換算秒數、由單元測試驗證無浮點累加漂移）與 `beatGuideNextEvent`（供練習拍點引導即時計算），[metronome.js](web/metronome.js) 則於既有節拍迴圈內同步依 `SON_CLAVE_SLOTS` 排程正拍與後半拍木棒；（2）**雙振盪器原生木棒合成**（`scheduleClaveHit` 以正弦主頻 `2380/2520 Hz` 搭配三角波泛音 `1620/1720 Hz` 短促衰減）達成零外部音檔、100% 本機合成與免費不變量；（3）**可及性與多線索區分**：[metronome.html](web/metronome.html) 移除 `#beat-dots` 原本的 `aria-hidden="true"`，以原生 `<fieldset>`＋`<legend>` 承載群組語意、`<ol>`＋`<li>` 搭配 `<span class="sr-only">` 取代在通用 `<span>` 上掛禁止的 `aria-label`，並搭配按鈕群 `aria-pressed`、當下拍點 `aria-current="step"`，同時以括號文字 `(4)`/`(8)`＋虛線外框＋較低亮度區分休止拍與踏步拍（排除只靠顏色變化的做法，也不對高頻節拍掛 `aria-live` 以免淹沒讀屏）；（4）**主練習畫面獨立 `beatGuideAudio` Context**：[main.js](web/main.js) 的「疊加微弱拍點引導」（預設關閉，`<input id="beat-guide" type="checkbox" switch aria-describedby="beat-guide-status">`，無外部 polyfill）刻意不重用會把 `<video id="reference">` 綁上 `createMediaElementSource` 的既有 `audio`，也不接 `audioDestination`；好處是零侵入 Safari `localAudio` 防漏音路徑、不混入匯出／錄影音軌，且在暫停、`stopPractice`、`stop`、`visibilitychange`、`orientationchange`、`freeze`、錄影啟動與 BFCache `pagehide` 時採 `suspend()`（保留勾選手勢解鎖的同一個 `AudioContext`，避免 WebKit 在暫停或 A–B 循環第二輪後靜音），在關閉開關、缺拍點或媒體、`#reference-file` 換片、非 BFCache `pagehide` 與錯誤路徑才 `close()` 徹底釋放資源；（5）維持既有 `beatGrid` v1 備份欄位、`beatLabel`/`renderBeatPosition` 與 [docs/RECORD_COMPARE.md](docs/RECORD_COMPARE.md) 時間映射門檻不變。排除導入外部音檔、將引導偏好塞進備份 schema、或引入 AI 節拍偵測／評分。自動化單元回歸見 [salsaClave.test.ts](tests/unit/salsaClave.test.ts)；**現行 `body[data-comparison-only]` 桌面預覽頁僅直接開放獨立節拍器 [metronome.html](web/metronome.html)（Son Clave 與 On1／On2 燈號），主頁的 `.beat-guide-bar` 與其所依賴的 BPM／第一拍輸入框（`#practice`）依既有精簡介面策略維持 `data-deferred` 暫藏，待練習面板解封里程碑再統一開放**；真實瀏覽器聽感、木棒音色平衡、iPhone Safari 實測與讀屏軟體體驗仍標記為未驗證。

**Web 回應安全標頭強化與 404 預設政策對齊（[#327](https://github.com/sunpochin/dance-stamp/issues/327)，2026-12-30）**：白話說，就像幫網站的每一扇門（包含「找不到頁面」的 404 告示牌）都貼上防偷窺與防冒充貼紙——別人不能把 Dance Stamp 偷塞進假網頁框框裡騙點擊，也不會把完整網址隨便外洩給外部網站；同時特別留了一扇安全小窗給選用的 Google 雲端登入彈窗與 Safari 瀏覽器，不會為了加鎖反而把登入畫面鎖死。使用者開網頁或離線下載時完全不用多按任何設定，防護會自動生效。

技術決策：在 [web-assets.ts](scripts/web-assets.ts) 的共用 `webHeaders`（同步產出靜態站 `dist/web/_headers`）補齊 `X-Frame-Options: DENY`（與既有 CSP `frame-ancestors 'none'` 雙重防點擊劫持）、`Referrer-Policy: strict-origin-when-cross-origin`、`Cross-Origin-Opener-Policy: same-origin-allow-popups` 與 `Cross-Origin-Resource-Policy: same-origin`，並於本機白名單伺服器 [serve-web.ts](scripts/serve-web.ts) 將 `notFoundHeaders` 改為展開完整 `...webHeaders`（附 `Content-Type: text/plain; charset=utf-8`），使 DAST 掃描器探測 `/robots.txt`、`/sitemap.xml`、禁用 HTTP 方法或異常符號連結時的 404 回應與靜態主機 `/*` 規則完全一致。排除兩個替代方案：（1）`Cross-Origin-Opener-Policy: same-origin`——會切斷選用個人雲端功能（`#209`）Google Identity Services（GIS）OAuth 彈窗與原視窗的 `window.opener` 通訊回呼；（2）`Cross-Origin-Embedder-Policy: credentialless` 或 `require-corp`——因 COOP 已採 `same-origin-allow-popups` 而非 `same-origin`，加上 COEP 仍無法換取 `crossOriginIsolated`（本專案亦不依賴 `SharedArrayBuffer`），卻會阻擋未宣告 COEP／CORP 的跨源 GIS iframe（`frame-src https://accounts.google.com/gsi/`），且 Safari 對 `credentialless` 支援度不一，徒增登入與跨瀏覽器相容風險。驗證涵蓋 [serveWeb.test.ts](tests/unit/serveWeb.test.ts) 200／404 標頭回歸與 `bun run check`；真實 Google OAuth 雲端流程與真機未於本輪重測。
**8 拍分解動作小抄卡 PNG 匯出（[#319](https://github.com/sunpochin/dance-stamp/issues/319)）**：白話說，出門去舞會或站在教室走廊快速複習一組 8 拍動作時，不必開影片來回拉進度條；按一下就能把這組動作的 1–8 拍拼成一張像漫畫分鏡一樣的圖卡，每格印著拍號、秒數和自己寫的標記小標題，直接存進手機相簿慢慢看。整張圖卡都在手機或電腦本機離線產生，不寫進私人檔名、不上傳雲端、也不幫舞者打分數。

技術決策與取捨：（1）新增純排版與離線拼圖模組 [contact-sheet.js](web/contact-sheet.js) 並納入 `scripts/web-assets.ts` 白名單；在 [beats.js](web/beats.js) 補齊與 `beatPosition` 互逆的 `beatTimestampMs(grid, eight, beat)`（沿用原片毫秒基準，拒絕無效 BPM 與越界拍號）。有 `BeatGrid` 時依指定組別反查 8 拍，無 `BeatGrid` 時依 A–B（或共同比較區間）以 `i / 8` 等分 8 格（對齊第 1–8 拍起點並避開片尾 EOS）；超出影片長度或共同比較區間的格子標為 `blank: true` 留白提示，絕不觸發越界 `seek`。（2）三種來源模式（僅老師示範、並排 VS 對照、半透明疊影）直接重用 [comparison-renderer.js](web/comparison-renderer.js) 的 `drawLayer`、`drawSideBySide`、`drawOverlay` 與 `videoFrame`，透過單一可重用 `1280×720` 暫存畫布保留中線標籤、鏡像、疊影透明度／偏移與人物跟隨裁切，避免複製第二套繪圖器。（3）排版支援 `2×4` 直式（手機相簿友善，寬 `1104px`）與 `4×2` 橫式（桌面寬螢幕，寬 `2016px`），每格含拍號（`8×N · 1`–`8`）、秒數與半開區間命中的 `Marker` 標題摘要（以 Unicode 字碼點安全截斷並剝離控制字元）；下載檔名採固定公開模板 `dance-8count-<layout>-<mode>[-e<N>].png`，不含原檔名、標題、裝置識別或任何評分字樣。（4）預覽圖片透過 `FileReader.readAsDataURL` 轉為 `data:` URL，嚴守既有 CSP `img-src 'self' data:` 而不放寬政策，同時保留 `blob:` 下載連結與手機長按存圖能力；`captureContactSheet` 在 `finally` 優先將 `sheet` 與 `scratch` 畫布寬高歸零釋放記憶體，並以獨立短期限還原播放器 `currentTime` 與暫停狀態（若因使用者按停止取消則維持暫停，避免突然出聲）。在預設 `body[data-comparison-only]` 模式下，僅於載入示範影片後顯示小抄卡區塊，維持既有初始選片精簡畫面。排除雲端渲染、為 `img-src` 放寬 `blob:` 以及加入 AI 評分標籤。驗證範圍：已通過純邏輯與注入介面之 [contactSheet.test.ts](tests/unit/contactSheet.test.ts) 與 `bun run check`；真實瀏覽器 `seek` + `requestVideoFrameCallback` 影格擷取、iOS Safari／手機長按存圖與大尺寸 PNG 記憶體上限仍標記未驗證。

**雙軌預覽音訊監聽與耳機左右分軌（[#321](https://github.com/sunpochin/dance-stamp/issues/321)，2026-12-31）**：白話說，以前一起播兩支影片時，為了不讓兩邊聲音疊成吵雜回音，右邊自己的聲音永遠關掉。現在你可以像調耳機平衡一樣，自由切換四種「**只限預覽**」的聽法：預設只聽老師、只聽自己（檢查口頭喊拍和腳步聲）、雙軌混音比例滑桿（開太大會自動一起等比調小防爆音），或是戴耳機時「**左耳老師音樂、右耳自己現場收音**」；而且按下合成 VS 影片時，系統仍會乖乖把自己的聲音關掉，只輸出老師原片音樂。

技術決策與取捨：（1）新增純邏輯與輕量路由模組 [audio-monitor.js](web/audio-monitor.js)，提供 `computeMonitorGains`（增益夾限、雙軌總和 `> 1` 時等比縮放 `limiterScale = 1 / (ref + self)` 維持比例與防爆音、`exporting` 與 `practicing` 強制鎖定）與 `createAudioMonitor`；（2）尊重 `HTMLMediaElement` 一生僅能呼叫一次 `createMediaElementSource` 的瀏覽器硬限制，以模組級 `WeakMap` 追蹤所有權，並於 `prepareAudio()` 中將既有的老師 `audioSource`／`monitor` 直接 `attach` 進控制器，不在老師端重複建立節點；（3）`reference`、`self`、`blend` 在尚未啟用 `split-lr` 前對 `self` 走零節點原生 `.muted`／`.volume` 路徑，僅啟用 `split-lr` 時才懶惰單例建立 `selfSource` 並優先採 `StereoPannerNode`（左 `-1`／右 `+1`），不支援時退回 `ChannelMergerNode(2)`（輸入 `0` 接老師、輸入 `1` 接自己，切離分軌時斷開並還原直連以避免雙倍音量），皆不支援或失敗則降級防爆音混音；（4）在 Safari 有界音訊路徑（`localAudio === true`）明確設定 `allowElementSource: false`，絕不掛上 `MediaElementAudioSourceNode` 以免重觸發開頭漏音問題，改為提示原因並以原生音量降級混音，同時於預覽進出時保存／還原原生 `reference.muted` 與 `reference.volume`；（5）監聽控制區 `#audio-monitor-section` 置於 `#compare` 外側，確保共同預覽播放中仍可即時切換左右耳，而 `exportingVs` 期間強制靜音監聽與自己音軌，單側跟隨匯出與 VS 匯出規格（[RECORD_COMPARE.md](docs/RECORD_COMPARE.md)）不變。排除直接改動 `audioDestination` 混音管線或為 Safari 硬掛 `createMediaElementSource`。單元驗證見 [audioMonitor.test.ts](tests/unit/audioMonitor.test.ts)；真機耳機聽感與原生 Safari 分軌限制仍標記未驗證。

**拍點相位平移與倍速／半速純輔助函式（[#323](https://github.com/sunpochin/dance-stamp/issues/323)）**：白話說，舞者在替 Salsa 或 Bachata 影片抓拍子時，常不小心把第 5 拍當成第 1 拍，或是快歌只踩到重拍算出半速 95 BPM。現在 `web/beats.js` 補上了「把第一拍往前後搬幾拍（像 +4 拍讓原本第 5 拍變第 1 拍）」和「把速度 ×2 或 ÷2（超出 20–300 合法範圍就誠實拒絕回傳 `null`，不硬夾成錯的節奏）」兩個純計算積木，未來接上按鈕就能一鍵修正。

技術決策與取捨：（1）在 [beats.js](web/beats.js) 新增 `shiftBeatGridPhase(grid, beatOffset, durationMs?)` 與 `scaleBeatGridBpm(grid, factor)`，沿用 `validateBeatGrid` 檢查且皆採不可變回傳（immutable return），並於 [beats.test.ts](tests/unit/beats.test.ts) 以合成測試覆蓋；（2）負向相位偏移（例如 `firstBeatMs = 500, beatOffset = -4`）選擇以完整 **8 拍週期（`8 * 60000 / bpm`）** 向後正規化至 `>= 0`（並以 `1e-9` 容差避免整除負倍數因浮點誤差多加一組 8 拍），排除單拍週期正規化，確保 `beatPosition()` 的八拍樂句相位（`1↔5` 對調）維持一致；（3）提供 `durationMs` 且最小合法第一拍 `>= durationMs`、或 `scaleBeatGridBpm` 乘積超出 `20..300` BPM（保留兩位小數並於四捨五入前以容差檢查邊界）時採 fail-closed 回傳 `null`，排除靜默夾限；本票依範圍界定不修改 `web/main.js`、`web/index.html` 或 `docs/DATA_FORMAT.md`，僅執行單元／靜態驗證，真機與 UI 未變動。

**首頁合成操作示範、本機 DSP 架構圖與社群預覽圖（PR #299，延續 [#293](https://github.com/sunpochin/dance-stamp/issues/293)，2026-12-28）**：白話說，光看文字很難想像「這個工具打開來長什麼樣子、怎麼保證影片不會偷偷上傳」。我們用電腦畫出兩個完全虛構的幾何小舞者跟著 120 BPM 八拍跳舞（其中一位刻意慢了 0.6 秒），真的載進 Dance Stamp 網頁畫面對齊、鏡像並拍成動圖，再配上一張「現已開放手動並排匯出、聲音自動找拍點模組規劃接入中」的本機流程圖和 GitHub 分享封面圖。

技術決策與取捨：（1）新增 `assets/dance-stamp-demo.gif`（840×631，32 格／8 fps，`1.2M`）與 `assets/desktop-preview.png`（`238K`），由無頭 Chrome 載入本機建置的 `dist/web/` 與兩支 100% 合成 H.264/AAC 測試片（`/tmp` 產生，不入庫）實際觸發 `#self-seek`／`#self-start`／`#self-mirror`／`#scrub` 截取；刻意以當前 `data-comparison-only` 桌面預覽實際開放的 `#compare` 微調按鈕與 `#canvas` 左右並排畫面為主，**不偽造或解開暫藏的 A–B 循環控制**；（2）新增 `assets/hero-local-dsp-flow.svg` 與 `assets/social-preview.svg`／`social-preview.png`（1280×640），視覺系統對齊同作者 `reviewlatch`（深藍灰底、青綠／薄荷主色與 3 欄流程卡）：架構圖以實線獨立標示現有手動並排／VS 匯出直接路徑，與下方虛線標示之規劃中 `3.4 kHz` LPF → `8 kHz` onset DSP 模組分流；社群預覽圖明確將 `7.65 MiB` 標示為基準測試之 `TypedArray + PCM` 配置總量（非整體執行期峰值 RAM），並區分預設不自動上傳與需使用者自行連接的選用 Google Drive 同步，所有指標（`18/18`、`≤ 10 ms`、`7.65 MiB`、`ρ_max≥0.38`、`PSR≥6.5`、`η≥1.22`）皆對應本檔與 [audio-sync-dsp.js](web/audio-sync-dsp.js) 實測常數，無虛構數據；（3）`assets/` 不納入 `scripts/web-assets.ts` 的 `dist/web/` 白名單，避免影響離線包體積與 Service Worker manifest，同時仍接受 `scripts/check-public.ts` 全檔掃描；本次僅驗證靜態資產視覺檢視與 `bun run check`，不宣稱真機／Safari 或真實舞片已驗收。

**AI 開票標題增列建議實作模型與推理強度指引（[#324](https://github.com/sunpochin/dance-stamp/issues/324)，2026-12-29）**：白話說，以前看 AI 開的待辦單只知道「誰幫忙寫的」，不知道「這件事需要多聰明、花多少腦力去做」；現在在標題多貼一張建議小貼紙（像文件改動標 `flash / low`、影音同步標 `pro / high`、要真機拿手機測標 `人工 / 真機`），就能把簡單的事交給快又省的小幫手、把難題留給高階模型或真人，省下額度也不會派錯人。

技術決策：於根憲法 [AGENTS.md](AGENTS.md) 第 5 節與 [工作流程](docs/agents/workflow.md#issue-標題與開票-ai) 增訂 `[AI: 廠商 / 模型] [建議: <模型層級> / <推理強度>] <原有優先級與摘要>` 標準格式，將「開票身分（`[AI: ...]`）」與「建議執行層級（`[建議: ...]`）」明確分離，使規劃／開票模型不必與後續實作模型綁定，進而節省高階模型額度並降低錯層派工（過度配額浪費或能力不足導致重試）的風險。排除三個替代方案：（1）直接硬綁特定廠商模型版本號（如寫死特定版次）——模型代際更新頻繁，寫死版本號會讓歷史與現行建議快速過時，改採 `flash`／`pro` 搭配 `low`／`medium`／`high` 抽象能力分級可跨代沿用；（2）只由審查或接手者自行口頭判斷——缺乏標題級一致訊號，難以在議題清單快速分流平行派工；（3）回溯批量改寫既有歷史 issue 標題——徒增噪音且與舊紀錄脫節，改為僅適用於新開票或主動整理之 AI 票券。本輪純屬規範與文件更新，不變動產品程式、測試、harness 或 CI 設定，亦未觸及真機驗證。

**一鍵內建合成範例模式（Zero-Upload Demo Mode，[#302](https://github.com/sunpochin/dance-stamp/issues/302)，2026-12-29）**：白話說，初次來的舞者手上如果暫時沒有兩支跳舞影片，就像逛樂器行想先試彈一樣，只要按首頁「試用內建範例（免上傳）」，電腦會直接用數學在瀏覽器裡「現畫」出兩支小短片：左邊是跳著 Salsa 兩組八拍的高對比幾何舞者老師，右邊是故意晚 0.250 秒起跳、動作稍微不同的練習分身，並配上 160 BPM 的合成木魚、牛鈴與手鼓節奏。不用下載任何檔案、沒有真人影像或隱私問題，點一下就能試玩並排、疊影、鏡像、變速、A–B 循環與匯出影片；而且這套範例完全待在記憶體小沙盒裡，不會寫進你的個人筆記本，按「清除範例」就乾乾淨淨收起來，原本存好的資料一根汗毛都沒動到。

技術決策與取捨：（1）新增純原生零依賴模組 [demo-synth.js](web/demo-synth.js) 並納入 [web-assets.ts](scripts/web-assets.ts) 靜態白名單，以 **WebCodecs（VP8 + Opus）離線高速編碼**搭配精簡自含 **WebM／EBML muxer**（含 `Info Duration`、`OpusHead`、`CodecDelay`、`SeekPreRoll` 與 `Cues` 索引）平行合成 6.0 秒（示範）與 6.4 秒（含 250ms 前置偏移＋150ms 尾韻）雙支 `480×360 @ 24fps` 短片，實測編碼速度遠快於即時錄製以達成 3 秒內可操作；若瀏覽器缺乏 WebCodecs VP8/Opus 編碼能力，自動回退為平行 `MediaRecorder` 合成 1 組八拍短片（3.0s / 3.4s），並於失敗時保持原畫面不進入半切換狀態。（2）拒絕隨 repo 夾帶預錄範例 mp4/webm 二進位檔（增加 clone 體積與外部下載依賴）、拒絕僅用雙 `canvas` 冒充影片（會繞過真實 `<video>` 解碼、`seek`、`timeline` 與 `MediaRecorder` 匯出管線），並註明本精簡 WebM 封裝僅供**可拋棄之合成範例短片**使用，絕不取代 `#11` 正式使用者匯出管線。（3）幾何舞者（`computeDancerPose`／`drawDemoFrame`）採不對稱頭部朝向箭頭、左側馬尾點、橘／藍（示範）與黃／粉（練習）左右手腳配色及腕部 `L`／`R` 圓標與底部 1–8 拍燈號，讓水平鏡像與疊影差一眼可辨；音軌（`synthesizeSalsaPcm`）採確定性種子 LCG 雜訊與軟限幅 `Math.tanh`（峰值 `<= 0.85`），內含 Tumba 低音、Cowbell、2-3 Son Clave 與 Conga 雙擊，100% 無第三方音樂版權。（4）**不覆蓋既有本機資料護欄**：採純記憶體沙盒模式（`demoActive` 時 `saveData` 僅更新記憶體 `state`、`persistExport` 跳過 IndexedDB 落盤、停用 `#open-cloud` 與 `practice-dashboard` 舞會目標寫入（儀表板仍顯示 `savedUserState` 真實筆記，不混入合成紀錄），並阻擋 `#backup`／`#share-notes`／`#restore`／`#delete-video`／`#delete-confirm`／`#copy-reference`／`#copy-self`／`#self-file`／`#camera`／`#capture` 等寫入與匯出入口；使用者改選真實示範片時自動退出沙盒確保真實檔案寫入正式庫），另以固定 `DEMO_IDS` 命名空間與 `guardDemoActivation` 提供雙層防護，並於 `commitUserLibrary` 與 `saveData` 寫入邊界以 `hasDemoRecords` 主動拒絕範例 UUID 寫入 IndexedDB（另提供獨立工具函式 `stripDemoRecords` 供測試與資料清理驗證，執行期未呼叫）；在 `data-comparison-only` 預設介面下額外提供輕量 `#demo-strip` 導覽列，讓訪客可直接點選示範標記、套用 `+0.250 秒` 對齊與重用既有 `toggleLoop()` 啟動第 1 組八拍 A–B 循環。排除將範例紀錄寫入正式 IndexedDB（即使有清理按鈕，崩潰或未清除仍可能混入個人備份）。新增單元測試 [demoSynth.test.ts](tests/unit/demoSynth.test.ts)；真機手機與原生 Safari WebM 播放／匯出仍標記未驗證。

**本機練舞熱度日曆與「舞會倒數」儀表板（[#305](https://github.com/sunpochin/dance-stamp/issues/305)，銜接 [#17](https://github.com/sunpochin/dance-stamp/issues/17)／[#259](https://github.com/sunpochin/dance-stamp/issues/259)，2026-12-29）**：白話說，這就像在練舞室門口貼一張不打擾人的小月曆和便利貼：平常摺起來只有一行字，完全不會擋住左右影片播放器；打開來就能看到「最近 30 天有幾天真的跟跳完成」、「動作庫裡哪些還沒開始、哪些慢速練、哪些已經跟上原速」，還能寫下「下一場舞會是哪一天、倒數幾天、想先練出來哪幾個動作」。它 100% 留在你自己的瀏覽器裡、不用帳號、不請 AI 打分數，也不會偷偷把動作改標成「會了」。

技術決策與取捨：（1）純邏輯統計獨立於 [practice-dashboard.js](web/practice-dashboard.js)，與介面層 [practice-dashboard-ui.js](web/practice-dashboard-ui.js) 分離；日期歸日以 `Intl.DateTimeFormat('en-CA', { timeZone, ... }).formatToParts` 搭配 `Date.UTC`／`setUTCFullYear` 純公曆加減天數，徹底消除 UTC 切片跨日錯誤與夏令時間 23／25 小時偏移，並以真實公曆往返檢查拒絕 `2026-02-30` 等非法日期。（2）熱度日曆只計入 `state === 'ready'` 的完成紀錄，`failed`／`interrupted`／`recording` 另行計數但不虛增「有跟跳」，且明確略過分享檔隱藏日期佔位值 `1970-01-01T00:00:00.000Z`。（3）動作庫熟練度直接重用 [library.js](web/library.js) 的 `practiceHistory` 維持相同重疊邊界，依使用者手動狀態與實際完成速度（`< 1×` 慢速、`>= 1×` 原速）客觀分類，絕不改寫 `move.status`、不引入 AI 評分。（4）**舞會目標不改動 `Library` JSON 與 v1／v2 備份結構**：採既有 [storage.js](web/storage.js) `metadata` store 的獨立鍵 `practice-dashboard-goal-v1`（比照 `cloud-work:${id}` 慣例，不升級 IndexedDB schema version 1）。排除提高 `schemaVersion` 到 3 或把 `partyGoal` 塞進 `Library` 頂層（會破壞既有 v1／v2 讀取器、`cloud-snapshot.js` 契約並與 #259 既有候選 PR #262／#267 衝突），亦排除只放 `localStorage`（無法共用 `storage.js` 的 `storageUnconfirmed` 與交易結束收據護欄）。因此還原任何 v1／v2 備份都不會覆蓋舞會目標；若目標動作被刪除或還原其他備份，缺漏 ID 會安全列於 `missingMoveIds` 而不拋錯。代價是跨裝置搬家時既有 `.dance-stamp.json` 不會攜帶舞會目標，須於新裝置重新輸入，介面已明確告知。（5）UI 以預設折疊的 `<details id="practice-dashboard">` 放在 `#library-panel` 之後且不加 `data-deferred`（讓精簡介面與完整模式都能展開，同時不干擾選片與主播放器），所有文字以純文字 DOM 寫入並提供日號／次數／文字摘要，避免僅靠顏色辨識。驗證範圍限於 `bun run check` 與 [practiceDashboard.test.ts](tests/unit/practiceDashboard.test.ts) 單元回歸；真實瀏覽器互動、Safari、手機真機與讀屏驗收仍標記未驗證。

**現成 AI 工作流程選型 58 日存續觀察與負向風險稽核（[#246](https://github.com/sunpochin/dance-stamp/issues/246)，2026-12-31）**：白話說，先前試用 Spec Kit Lean（PR #250）已經超過 58 天，回頭核對發現它一直沒壞、也沒被改掉，很穩定；但改一句小提示要多寫一堆額外文件，所以同樣的小事繼續用原本簡單流程就好。我們也把「送件前檢查」和「公開前檢查」補上真實模擬測驗，確認部分暫存、偷塞假密碼或壞掉的捷徑都會被擋下、而且不會把假密碼印出來；還沒實測的候選手冊、跨視窗崩潰與真機拍舞則照實標為未驗證。

技術決策：詳見 [選型存續觀察與負向稽核](docs/evidence/issue-246-workflow-audit.md)。（1）以 `d77cea14..22b13a5`（102 個 commits、58 日逾 7 日觀察期）實核 PR #250 原 19 個程式／測試／證據檔與 `vendor/agent-work-methods/` 皆 0 變動且 0 revert，確認維持原生流程、不擴大安裝 Spec Kit Lean、不新增 AWM 共用層；（2）補齊 `scripts/check-staged.ts` 與 `scripts/check-public.ts` 的隔離端到端負向測試於 [harness.test.ts](tests/unit/harness.test.ts)（清除 `git rev-parse --local-env-vars` 防 hook 汙染主 repo，並以 `realpathSync` 處理 macOS `/var` 轉 `/private/var`），覆蓋主線／detached HEAD、部分暫存保護磁碟未暫存修改、受保護檔、斷裂／逃逸 symlink 及憑證不回印原文；（3）保留 [issue-249-spec-kit-lean.md](docs/evidence/issue-249-spec-kit-lean.md) 原文為合併前歷史紀錄，不回寫舊快照。排除將 Superpowers／BMad 靜態比較冒充實測或自動關閉整張 #246（本機未測真機／跨聊天崩潰壓力，故採 `Refs #246`）。

**免費公開預覽部署整備與真機體檢工具（[#14](https://github.com/sunpochin/dance-stamp/issues/14)、[#15](https://github.com/sunpochin/dance-stamp/issues/15)，Refs [#3](https://github.com/sunpochin/dance-stamp/issues/3)，2026-12-29）**：白話說，這就像在把網站搬上「免費試用展示架」之前，先派一位小檢察官把每一份檔案、門鎖規則、離線目錄和檔案大小全部點一遍，確定沒夾帶私人資料、沒有偷裝追蹤器、手機也不會載入壞檔案，才會亮綠燈讓你手動開展示網址；另外也附上一張短短的 iPhone／Android 手機體檢表，拿到測試網址就能照著勾選、把匿名結果貼回任務。

技術決策與取捨：（1）盤點現行 `wrangler.jsonc`、`scripts/build-web.ts`、`scripts/web-assets.ts`、`web/sw.js`、`docs/RELEASE.md` 與 `docs/ACCEPTANCE.md`，整理實測缺口並保留舊版歸屬：本版 `e86ec22` 基底建置 `dist/web/` 共 39 檔、33,296,859 bytes（31.75 MiB），SW manifest 37 檔、版本 `56183fbb2bd528b1`，最大 `vision-simd.wasm` 14,466,654 bytes（13.80 MiB），低於 Cloudflare Free 20,000 檔／單檔 25 MiB 上限；缺口包含 `RELEASE.md` 仍記舊 `7dede9f` 25 檔、`wrangler.jsonc` 僅涵蓋 Workers Static Assets（缺 `pages_build_output_dir` 與顯式 `assets.html_handling`，`#257` 轉址目前由 SW 緩和）、`person-model.tflite` 缺明確 `Content-Type`（受限於 `sw.js` 單一 `/*` 假設）、`index.html` 缺 Web App Manifest、以及須於控制台維持 Cloudflare Web Analytics 關閉（原盤點同時記錄 `_headers` 未加 `Referrer-Policy`／`X-Frame-Options`，該項已於後續 [#327](https://github.com/sunpochin/dance-stamp/issues/327) 補齊）；（2）新增純邏輯模組 [previewReadiness.ts](scripts/previewReadiness.ts) 與 CLI 入口 [preview-ready.ts](scripts/preview-ready.ts)（接入 `package.json` 的 `preview:check`、`preview:local`），重用 `readAllowed`、`publicProblems` 與 `webHeaders`／`pagesHeaders`，檢查白名單／符號連結／硬連結、檔案數與單檔大小、二進位 SHA-256、`_headers` 與 CSP 安全指令、SW `version` 與逐檔 manifest SHA-256、零外部追蹤（同時驗證 MediaPipe `vision-bundle.js` 內建 `odml.pa.googleapis.com/v1/log` 確實被 `connect-src` 阻擋）與 `wrangler.jsonc`；拒絕未知參數與 `--deploy`／`--prod` 避免誤觸正式發布，僅在 `--print-deploy-cmd` 印出 `versions upload --dry-run` 與 `--preview-alias` 提醒；（3）新增精簡 [免費預覽真機體檢清單](docs/DEVICE_PREVIEW_CHECKLIST.md) 並納入 `scripts/package-web.ts` 白名單（涵蓋 `#3`、`#14`、`#286` MOV／AAC 與 EdgiOS、雙片比較與 VS 匯出及匿名回填表），同步補充 [RELEASE.md](docs/RELEASE.md) 與 [ACCEPTANCE.md](docs/ACCEPTANCE.md)。排除方案：（a）直接由腳本自動執行 `wrangler deploy` 或修改帳戶設定——違反須人工核准發布的安全邊界；（b）本輪逕自更改 `webHeaders`、`pagesHeaders` 或 `wrangler.jsonc`——會改變全站 SW 快取指紋並牽動既有原生證據與 `sw.js` 單一 `/*` 假設，未經 Cloudflare 實際預覽前保持零侵入；（c）將 `vision-bundle.js` 整檔排除於 URL 掃描——改為顯式核對 `connect-src` 並未放行 `odml.pa.googleapis.com`。本檢核僅能驗證已知模式、安全標頭契約與檔案雜湊，無法證明不存在未知追蹤器／機敏內容、亦不能代替 Cloudflare 控制台實況檢查或手機真機實測；合入 `origin/main`（`2b5bc42`，含 `#265` `mediabunny.js`／`mediabunny-license.txt`、`#327` 安全標頭與 `#319`/`#10` 新增前端資產）後已將 `mediabunny.js` 與 `mediabunnyAssetHashes` 納入檢查；本輪未執行實際 Cloudflare 部署、未觸及帳密憑證，iPhone／Android 真機與完整 G1–G7 仍標記未驗證。

**外部貢獻入口與英文門面（[#293](https://github.com/sunpochin/dance-stamp/issues/293)、[#294](https://github.com/sunpochin/dance-stamp/issues/294)–[#297](https://github.com/sunpochin/dance-stamp/issues/297)，2026-12-28）**：白話說，原本首頁只有中文、沒有告訴新手從哪裡改起，就像把店門牌寫得太深奧，路過想幫忙的工程師不知道該做什麼。現在我們把大門換成大家都能看懂的英文說明，原本完整的中文說明原封不動搬到旁邊放好，再附上 10 分鐘就能跑通測試的手冊、4 個不必真機或私人影片就能動手的小任務，以及防範 AI 亂送垃圾 PR 的規定。

技術決策與取捨：（1）採用英文 [README.md](README.md) 作為 GitHub 預設首頁，並將完整繁體中文入口保存於 [README.zh-TW.md](README.zh-TW.md)（對齊同作者 `reviewlatch` 與 `antigravity-session-radar` 的雙語入口結構），而非維持全中文首頁或刪減中文規格；（2）新增 [CONTRIBUTING.md](CONTRIBUTING.md) 並更新雙語 [PR 範本](.github/PULL_REQUEST_TEMPLATE.md) 與 [Bug 回報範本](.github/ISSUE_TEMPLATE/bug-report.md)，明定 AI 協作揭露、單一議題範圍限制、`bun run check` 本地驗證與合成資料隱私紅線，降低無意義的驅動式（drive-by）AI PR 噪音而不阻擋認真貢獻者；（3）精選 4 個純 JS 邏輯／合成測試新手議題（`web/tempo.js` `#294`、`web/beats.js` `#295`、`web/metronome.js` `#296`、`web/audio-sync-dsp.js` `#297`），排除需 iPhone 真機或個人 OAuth 設定才能驗證的 P0 議題以免誤導外部貢獻者；（4）保留並精確翻譯 **PolyForm Noncommercial 1.0.0** 為 **source-available（非商用原始碼公開）**，排除誤稱為 OSI open source。本輪純屬文件、範本與 GitHub 探索標籤（topics）補強，不變動產品程式、授權或發布門檻，僅驗證 `bun run check` 與 `git diff --check`，真機與媒體流程未觸及亦未重測。

## #259 開練引導首版（2026-11-05）

白話：首頁按「準備練舞」，先替完整目標與自己選的 8 拍各留一張小卡。接著一次做一個準備步驟，回來可接續；先看或跟跳一次後，由本人說有沒有跳，還不熟也能留下紀錄。提醒文字交給本人到 iPhone「提醒事項」設定一次，網站不排程。試用內建範例（`demoActive`）時會暫停準備模式並停用建立／保存／完成按鈕，避免合成資料混進你的真實紀錄，按「清除範例」也會清空準備面板的暫存狀態。

技術：`preparation.js` 定義三情境與純資料白名單；`preparation-ui.js` 接目標表單、單步進度和收尾（另提供 `reset()` 供退出範例模式清空表單與暫存選取），`main.js` 只接既有 `saveData`／`operation`／可取消的播放 owner。單次播放以獨立 `practiceOnce` 區間停止在 B，不改比較 A/B；完整目標與起步使用原片整數毫秒，沒有秒數轉拍數或觀看次數推論。觀看、準備、本人跟跳與原速熟練自評分開，快速重按不新增回報，新一次以新 ID 清空當次準備與回報。與 `#316` 內建範例沙盒同步後，`demoActive === true` 期間停用 `#open-preparation`、將 `busy` 設為忙碌並透過 `preparation.save → saveData() → writeLibrary()` 攔截寫入（`demoActive` 與 `hasDemoRecords` 雙層保護；其餘由 `commitUserLibrary()` 呼叫的路徑亦套用相同雙層防線），進入範例時先檢查 `preparation.dirty()` 並關閉準備模式，`exitDemoMode()` 還原真實庫後同步呼叫 `preparation.reset()`。樣式保留 `body[data-comparison-only] [data-deferred] { display: none !important; }` 可見性契約，另以更高特異度規則在 `[data-preparation-mode]` 顯式解除 `#practice` 與 `#library-panel`。

完整備份 v3 新增 `preparations`，v1／v2 只在記憶體補空表，成功交易才升版；IndexedDB stores 仍是 version 1，原片不搬動。空準備表的 v3 完整備份排除固定 18 bytes 的 `,"preparations":[]` 外殼計額，讓既有貼近 10 MiB 上限的 v1／v2 本機庫與備份仍可開啟、保存、備份並原樣重匯；超限舊檔、空白灌水與含準備內容的 10 MiB 以上備份仍拒絕。父關聯 `videoId` 加入既有衝突閉包、穩定副本與 ID 重寫；新記錄、進度及收尾均走全庫 revision 與同一失敗保全。筆記分享仍輸出 v2 空私人表，既有 Google 選定練習快照明確排除準備／地點／回報。完整備份含私人文字，須本人自行保管。刪整份影片筆記的預覽列出準備筆數；僅移除影片副本不刪紀錄。在準備模式中若既有回饋草稿未存，另存新目標不會自動切換選取以免覆蓋回饋；離開準備模式放行（僅進入時擋雙片／相機），且於準備模式直接開啟已存練習時自動退出單片隱藏模式以恢復右側比較播放器。

取捨：以一份有穩定 ID 的準備快照保存最小回報，沒有新增完整歷史比較、推薦器或另一套儲存庫。排除固定秒數猜 8 拍、播放結束自動算已跳、跨裝置同步私人準備，以及網站 Push／必要帳號。舊程式拒絕 v3，回復需升版前備份與原片；不輸出會丟回報的降版完整備份。

[需求與實作證據](docs/PRACTICE_SESSIONS.md#首版操作與驗證2026-11-05)保存交接來源、操作入口、檢查與剩餘驗收；[v3 格式](docs/DATA_FORMAT.md#13-259-準備與本人回報v3)是資料契約。實體 iPhone 17e、原生 Safari、通知送達、真人開始及長期習慣效果均未驗證，工程檢查不代簽。

**#11／#14 行動端系統分享（`#share`）與長片分塊 fMP4 匯出記憶體減壓（2026-12-26，WP-4）**：白話說，在支援系統分享的手機瀏覽器上，做好 VS 比較影片後會直接多出一顆「系統分享 VS」按鈕，方便存進手機相簿或用 AirDrop 傳給舞伴（沒有系統檔案分享能力的電腦瀏覽器則維持乾淨隱藏，不露出按了會報錯的空鈕）。此外，當比較片段超過一分鐘（最長五分鐘）時，匯出器改用「一段一段裝箱」的分塊寫法，不再把整支成品硬塞進同一塊不斷搬家擴張的連續記憶體，減少 iPhone Safari 因記憶體瞬間倍增而閃退的風險。

技術上，1）[index.html](web/index.html) 移除 `#share` 的 `data-deferred` 改以 `hidden` 控制（維持 `[data-deferred]` 隱藏與鍵盤隔離契約），[main.js](web/main.js) 新增 `canShareOutputFile()` 與 `syncShareControl()`，於 `comparisonOnly` 模式僅在 `outputBlob` 就緒、`typeof navigator.canShare === 'function'` 且 `navigator.canShare({ files: [file] })` 通過時顯示並啟用（缺少 `canShare` 的 Web Share Level 1 僅網址分享瀏覽器亦一律隱藏，完整介面則維持既有成檔即顯示與點擊退路契約，相容 `tests/browser/vs-share.js`）；2）[pts-plan.js](web/pts-plan.js) 新增 `FRAGMENTED_TARGET_THRESHOLD_MS = 60_000` 與 `chooseExportTargetMode(durationMs)`，當成檔目標大於 60 秒自動傳入 `'fragmented'`，讓 [export-pts-core.js](web/export-pts-core.js) 改以 `AppendOnlyStreamTarget` 搭配 `Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1 })` 收集 `Uint8Array[]` 分塊，並在 [pts-types.d.ts](web/pts-types.d.ts) 與診斷物件補齊 `memoryPolicy.contiguousBufferAvoided` 與 `output.encodedChunks`；3）排除強制在無分享能力的精簡頁顯示報錯鈕、排除將 60 秒以內一併改為 fMP4（保留既有 60 秒單一 `moov` 緩衝與桌面 Safari G7 證據基準）。`peakMemoryVerified` 與 `fmp4CompatibilityVerified` 誠實維持 `false`，實機 iPhone／macOS Safari 照片相簿與 QuickTime 播放相容性及真實裝置 RSS 峰值留待 WP-5 實機驗收。
**#10 既有影片音軌自動對拍 Worker 與預填介面（2026-12-26，WP-3）**：白話說，現在畫面「02 · 對齊與預覽」裡多了一顆「依音軌自動對齊起點」按鈕：按下去後會在背景工人房裡，只抽兩支影片的一小段聲音來比對鼓點（不會把整支大影片搬進記憶體，也不會卡住畫面），算得準就直接幫你把對齊秒數填好、立刻對齊兩邊畫面，不滿意還能一鍵「還原原起點」；算不準（例如自拍沒聲音、不同首歌、太短或按停止取消）就誠實提示原因並保留原本起點，絕不亂猜或弄丟舊 VS。

技術上，新增同源專用 Module Worker [audio-sync-worker.js](web/audio-sync-worker.js) 與主執行緒生命週期 owner [audio-sync.js](web/audio-sync.js)，並接入 [main.js](web/main.js)、[index.html](web/index.html) 與 [types.d.ts](web/types.d.ts)：1）以 `BlobSource` + `AudioSampleSink` + `auditEdits`（[pts-input.js](web/pts-input.js)）僅讀取老師片 `[A, min(B, A + 60s*r)]` 與練習片最多 `120s` 音訊封包，先以練習時間換算（`isPracticeWindowLongEnough`，老師側除以 `rate`）檢查最短 3 秒重疊，再透過 `createPacketTimelineFeeder` 保時間軸餵送（容忍 `±2ms` WebM 整數毫秒捨入抖動、正向缺口補有限零塊保持 PCM 索引、負向重疊／倒退或格式突變一律拒絕）與 `createDownsampler` 抗混疊降採樣至 8kHz 單聲道後在 `finally` 立即 `sample.close()`；2）owner 沿用 10 秒無進展 watchdog、`AbortSignal`、`visibilitychange` 與 `pagehide` 確定性 `worker.terminate()`，忽略非 `isTrusted` 或異輪 `id` 訊息；3）高信心結果先驗證 `comparison({ ...value, offsetMs })` 交集非空，並先完成 `align(nextValue, 0, signal)` 與 `saveCurrentRecipe(nextValue, signal)` 後才同步寫回 `#offset`、重設 `#scrub` 為 `0` 並建立同 take 一鍵還原（若對齊或保存途中失敗／被停止，輸入、`#scrub` 與持久化配方均保持原值，不改動 v1/v2 JSON 備份結構或 `#209` 雲端格式）；4）七類拒絕或途中取消零狀態污染；5）納入 `scripts/web-assets.ts` 白名單與全 App 覆蓋率清單（`platform-plan.ts` 85／Linux 83 案）。排除主執行緒 `decodeAudioData`（大檔 OOM）、`blob:` Worker（違反 `worker-src 'self'` CSP）與新增獨立儲存欄位。本輪驗證涵蓋合成雙片對齊、`#scrub` 重設、一鍵還原、套用階段取消保全、封包缺口／抖動／重疊單元回歸、0.5×／0.75× 練習時間重疊門檻、靜音自拍拒絕、異曲拒絕與途中取消；真實手機實拍影片、實體 iPhone／Safari 與物理 Worker 資源退出仍未驗證。

**#259 舞會準備方向（2026-11-04）**：白話是先練一個下次舞會想用的動作，再到舞會試著用出來。使用者已確認先探索這個方向，並提出還在滑手機時需要練習提醒、開工具後需要一步一步準備換裝；外出練習也需要先選地點。在住處或其他練習地點先準備，與舞會上用招各有作用。產品目標、兩種協助與匿名線索見[自主練習提案](docs/PRACTICE_SESSIONS.md)，用語見[詞彙表](GLOSSARY.md)。

接續訪談 Q1–Q23 已確認（更新至 2026-11-05）：使用者完成整體核對，明確要求新聊天開始第一個可操作版本，接手入口見[首版實作交接](docs/PRACTICE_SESSIONS.md#首版實作交接2026-11-05)。由舞者自己約下一次開始準備的時間，首次用 iPhone「提醒事項」手動設定一則文字與日期／時間，理由例如「週五想要練出這個 shine」。沒空可延後、改期或這次不練，沒回應不再催。先選住處、準備外出或已到練習地點，沿已確認清單一次做一件事，可略過並保留進度；常用地點名稱存本機，返回可續接或重選情境，新一次練習重新確認準備。第一版同裝置免 Dance Stamp 帳號。安排提醒前先挑好起步 8 拍，完整目標片段仍保留；準備好後可先看或跟跳，慢速跟跳一次就算有開始，可停止或繼續。熟練目標是不用一直看示範、跟所選影片原速音樂跳完整段一次，由本人判斷；收尾確認「我有跟跳」，可選「比上次順／差不多／還卡住」及自願心得，也能略過自評。首次交付已選可操作的準備、起步與回饋流程，接既有播放能力；首測手機由本人指定為 iPhone 17e。

技術與取捨：人工提醒是已選的首次試用途徑，網站排程／Push 留待後續評估；同裝置本機延續不新增必要登入或跨裝置同步。既有 #209 雲端封套未包含新提醒與準備進度，文案中的週五不視為重複排程。自評不新增 AI 評分，不從播放或準備點擊推定有跟跳，8 拍由本人選擇且不覆寫完整目標；小起步與原速熟練目標分開，不強制原候選三輪觀察。首次觀察已選收到提醒、實際跟跳及卡點，完整歷史比較仍是後續候選。本人因 Google Calendar 可能太複雜，已選先用 iPhone「提醒事項」試一次，尚未建立排程或操作日曆帳號；Q23 已完成理解核對並授權新聊天實作。通知能力、已選提醒方式與行為研究查證放在同一提案，送達與成效仍須實測；手機型號是本人提供，不當成真機驗收。原七天兩回實驗未執行，不能直接證明舞會準備有效，也不能以舞會用招代計居家回合。本輪交接只補文件，產品實作由新聊天接續，不改 P0 或發布門檻。

**#10 既有影片音軌自動對拍純 DSP 核心（2026-12-26，WP-2）**：白話說，這套工具像先把老師影片和自己練習片的「鼓點節奏」畫成兩條起伏曲線，再左右滑動找出鼓點最重合的位置，幫舞者建議從第幾毫秒對齊起點；如果現場只有重複等距節拍器、人聲太吵蓋過音樂或選錯速度比例，它會誠實拒絕猜測，保留原本手動起點不亂改。本輪只完成純數學運算核心與合成 Salsa 測試基準，尚未接上畫面按鈕或抽音 Worker。

技術上，[audio-sync-dsp.js](web/audio-sync-dsp.js) 不依賴外部套件，串流執行：1）3.4kHz 二階 Butterworth 抗混疊低通與線性抽取至 8kHz 單聲道；2）256-pt 零填充置中 STFT（精確 5ms／200Hz 浮點步長 `Math.round(f * hopSamples)`，避免 44.1kHz 等非整除取樣率四捨五入累積漂移，並以置中視窗消除非置中半窗在 0.5× 慢速重採樣放大成 +23ms 的系統偏差）、語音母音帶（350–1400Hz 權重 0.65）雙幀正差分對數頻譜通量（SuperFlux）與 1.5s 滑動 RMS 白化，抵抗教室殘響與近距離口頭數拍；3）先在原物理頻率抽取 Onset，再依使用者確認的固定速度 `r ∈ {0.5, 0.75, 1}` 線性重採樣 200Hz 包絡，同時相容瀏覽器保調（`preservesPitch = true`）與自然變調慢放；4）單次 64K 雙實數原地複數 FFT 搭配平方前綴和 $O(1)$ 重疊正規化 NCC、經驗貝氏重疊收縮（`L_prior = 400`）與拋物線亞幀插值，並以 `ρ_max >= 0.38`、`PSR >= 6.5`、`η >= 1.22` 守門。排除整檔 `arrayBuffer + decodeAudioData`（iOS Safari 大檔 OOM 風險）、波形互相關（跨房相位失效）、PCM 階段重採樣（保調模式錯位）、盲猜速度比例及低信心靜默覆寫。納入 `scripts/web-assets.ts` 白名單；本機 `scripts/benchmark-audio-sync.ts` 與 `tests/unit/audioSyncDsp.test.ts` 實測合成 Salsa 18/18 正例最大誤差 10ms（P95 10ms，含殘響＋人聲數拍＋+6dB 噪音與 0.5×/0.75× 雙模式）、44.1kHz 30 秒 18,760ms 偏移誤差 <=10ms、7/7 負例 0% 假陽性（含等距節拍器觸發 `ambiguous-periodic-peaks`）、`60s × 120s` 誤差 4ms、P50 256.15ms／P95 324.03ms、總 TypedArray 配置 `8,017,460 bytes`（7.65 MiB < 8 MiB）。Worker 抽音、UI 預填與真實舞片／真機皆未驗證。

**長對話上下文門檻自動交接續跑邊界（[#291](https://github.com/sunpochin/dance-stamp/issues/291)，Refs [#246](https://github.com/sunpochin/dance-stamp/issues/246)，2026-12-26）**：像小幫手一本筆記本寫滿、換下一本空白筆記本時，只要老闆交代的同一件事還沒做完，翻開新本子就直接往下做，不必站在空房間等老闆再喊一次「繼續」；但一遇到合併進 `main`、刪除或正式發布這種要大人簽名的關卡，仍會乖乖停下來請示。

技術決策：在根憲法 [AGENTS.md](AGENTS.md) 第 1 節與 [工作流程](docs/agents/workflow.md#跨聊天交接) 明確區分「未經授權的跨聊天平行派工（禁止）」與「同一已授權任務因上下文達門檻之單線自動續跑（允許，如本機交接工具啟用自動續跑時採 `--automatic --mode continue`）」。排除三個替代方案：（1）維持原條文僅靠本機全域規則覆蓋——跨工具協作或單讀 repo 憲法的 Agent 仍可能因字面歧義退回 `--mode idle` 空等；（2）無條件一律自動續跑——會侵蝕根憲法對合併至 `main`、破壞性命令、發布與連續修正失敗的人工核准閘門；（3）把特定本機外掛或個人目錄寫成專案必備依賴——違反本 repo「新 clone 僅需 Bun、不依賴外部本機設定」的自足原則。本機交接錨點僅作跨會話喚醒快取，正式進度與決策真相仍隨 Git 與 PR 保存。

**P0-A Safari／iPhone MOV 音訊相容與 EdgiOS 辨識修正（[#286](https://github.com/sunpochin/dance-stamp/issues/286)）**：像把「一路播到結束」的簡寫看懂，也認得 iPhone 錄影檔的標準封面與 iOS 上的 Edge 瀏覽器。以前有些影片的剪輯表寫 0 代表「播到最後」，程式卻誤以為是 0 秒而默默輸出完全沒聲音的影片；iPhone 原生 `.mov` 因封面多了一小塊格式資訊被拒收；iOS Edge 因為名字帶 `Edg` 被誤判成電腦版 Edge 而沒走 Safari 防漏音路線。修正後這些真實手機影片與 iOS 瀏覽器都能正常解出聲音，同時繼續擋下加密、外部連結與超規格檔案。

技術決策：在 [local-audio.js](web/local-audio.js) 實作三項最小修補並於 [localAudio.test.ts](tests/unit/localAudio.test.ts) 補齊單元回歸：（1）依 ISO/IEC 14496-12 §8.6.6，當 `elst` 非空項目之 `segment_duration === 0` 時將 `audioEnd` 設為 `Infinity`（由 `Math.min(audioEnd, times[n])` 夾住尾端），避免靜默截斷成全靜音；（2）`aacConfig` 接受 `mp4a` Sample Entry `version === 1`（44 bytes header，支援直屬 `esds` 或 QuickTime `wave` 容器內 `esds`，若有 `frma` 必須等於 `'mp4a'`），`dref` 除自包含 `url ` 外亦接受嚴格 4 bytes 且旗標為 `1` 的自包含 `alis`，其餘 `version >= 2`、非 `mp4a` `frma`、加密與外部參照一律維持拒絕；（3）`safariAudio()` 改以 `!/Chrome|Chromium|Edg(?!iOS)|OPR|Android/` 納入 iOS WebKit 的 `EdgiOS`，維持桌面 `Edg/` 與 Android `EdgA` 排除。排除引入完整通用 demuxer 或放寬非自包含／非 AAC-LC 護欄；真機 iPhone `.mov` 與原生 iOS EdgiOS 實測仍標記未驗證。

**共用 ReviewLatch PR CLI 同步與設定（2026-12-26）**：像替所有專案裝上同一把安全門鎖，再各自填一張小卡片設定規則；現在在 Dance Stamp 直接執行 `bun run pr:status`、`pr:threads`、`pr:merge` 與 `agy:review-post`，底層全部共用上游 `sunpochin/reviewlatch`（固定版隨 `vendor/reviewlatch/` 入庫，新 clone 免外部依賴）。

技術決策：將 [reviewlatch](vendor/reviewlatch/manifest.json) 同步至已併入上游 `main` 的 commit `a35538452662d5e4e7f8645775c78c9208934403`（ReviewLatch PR #4 已合併：新增 `cli.ts`、`delivery.ts`、`github.ts`、`review-loop.ts`、`review-post.ts`、`threads-write.ts`、`i18n.ts`、嚴格 HTTP 422 行號回退保護、resolve 狀態確認與 Codex v1 完成摘要解析），並以 [reviewlatch.json](reviewlatch.json)、[pr-cli.ts](scripts/pr-cli.ts) 與 [sync-reviewlatch.ts](scripts/sync-reviewlatch.ts) 接入 `package.json`。`dance-stamp` 規則固定鎖定 `main` 為唯一基礎分支、必須通過 `harness`／`linux-install-restart`／`app-coverage`（appId `15368`）、並以 `merge` 方式合併；所有寫入操作預設 dry-run，須明確帶 `--execute`（合併另須 `--expect-head`）才寫入遠端，不在專案內複製 `agyReviewLoop` 邏輯，亦不引入外部依賴。同步更新 [harness-import.json](docs/ai/harness-import.json) SHA-256 指紋與 [HARNESS.md](docs/ai/HARNESS.md)。

**零月費 AI-Native 三波隔離驗證（[#275](https://github.com/sunpochin/dance-stamp/issues/275)：[#272](https://github.com/sunpochin/dance-stamp/issues/272)／[#273](https://github.com/sunpochin/dance-stamp/issues/273)／[#274](https://github.com/sunpochin/dance-stamp/issues/274)）**：先在不改動 `web/` 產品碼與 `package.json` 的隔離實驗室完成三波合成與無頭 Chrome 159 基準。白話說，第一波用 33 點骨架數學反解 `drawLayer` 算出「一樣高的疊影」（縮放誤差 `0.00%`、投影誤差 `0.01%`）、抓出最值得重看的 3 個動作差異且不打分數，沒聲音時 `1.19 ms` 就能對時；第二波實測本機 Chrome 159 的 `LanguageModel` 與 `document.modelContext` 在預設無頭環境尚未就緒，同步證實 **Tier 0 確定性筆記 `0.8 ms` 即產出通過接地與評分守衛的小抄**與 5 工具深度隔離保全；第三波通過 8 拍精準切片（開跳誤差 `0 ms`）、時間不變手勢 `0/10` 誤觸、每段 `941 B` 的以舞找舞檢索及第 1 vs 5 回延遲改善對照。

技術設計、實測數據、Chrome 探針限制與執行命令原置於 `docs/evidence/ai-native-wave-validations.md` 與 `scripts/qa/ai-native/README.md`（已於 [#281](https://github.com/sunpochin/dance-stamp/issues/281) V1 封存於 Git 歷史 commit `633d270`）；實拍舞片（`private-media/`）與 Safari／iPhone 真機仍標記未驗證，須通過實拍後才評估接入 `web/`。

**AI-Native MVE-1 音訊自動對時與 MVE-2 骨架／解碼基準（#269）**：先用隔離開發實驗驗證兩個提效槓桿，不改動 `web/` 產品碼。白話說，MVE-1 讓電腦比對兩片聲音自動找起點與 `1× / 0.75× / 0.5×` 速度（1×／0.75× 約 25–48ms、0.5× 約 160ms，遇到固定等距節拍器也會誠實拒絕亂猜）；MVE-2 把跳轉抓圖換成連續解碼並改用 33 點人體骨架，60 秒分析從 32.96 秒降到 6.33 秒（快 5.21×），10 秒離線裁切匯出只要 0.85 秒（快 11.71×）。

技術設計、實測數字、初版與補強驗證（PR `#270`／`f566189`、`6e1c7e8` 及 2026-12-31 邊界防護與 `0.5×`／負向控制補強）、工具入口與真實舞片 Kill 條件見 [MVE 基準證據](docs/evidence/ai-native-mve-benchmarks.md) 與 [執行說明](scripts/qa/ai-mve/README.md)；目前僅通過合成基準，`private-media/` 實拍雙片與真機／Safari 仍標記未驗證，故 `#269` 維持 `Refs` 不提前結案。

#11／#229 的[逐 PTS 匯出原型](docs/evidence/issue-11-explicit-pts-spike.md)像把每張照片與聲音放到事先指定的時間，不讓播放器快慢決定成品時間。隔離Chrome、原生Safari window與真正Module Worker的固定三秒首檔各自經原量尺核對90格、最大聲畫差0ms（10ms量尺）；只支持受限原型，取消與完整產品功能仍未驗，沒有替換產品入口。

技術：dev-only Mediabunny1.65.0 按來源 PTS 取樣，CanvasSource 明確提交輸出 timestamp／duration，reference PCM 裁到同一區間再編 AAC／MP4。 Safari Worker單案改用OffscreenCanvas／raw AudioSampleSource，能力在真正Worker核對，成功前核公開清理與own terminate回傳；取消途中及physical資源仍未驗。共用QA主機新增明確variant、預設window保持，新adapter僅另驗17＋16個HTTP請求與2個參數拒絕，原生結果不移記。工具與重建入口在 [scripts/qa/explicit-pts](scripts/qa/explicit-pts/README.md)，不進產品包。拒絕固定136ms補償、等待播放後才開錄而丟失A，以及把PCM主鐘與自身比較的假護欄；不用自造muxer。後續若接產品，仍須共用既有繪圖／時間映射並完成全部速度、偏移、疊影、鏡像、跟隨、輸入格式與取消保全驗證，不能以此三秒原型代簽。

**Web 個人雲端接續與免登入分享（#209）**：2026-11-02 已實作 Google A／B／C 工程候選，包含選定練習手動保存／接續及獨立成品觀看連結。尚無 OAuth client 設定，真實供應商／匿名播放與實體跨裝置全部未驗證；Dropbox／前景同步仍待 Google 穩定。設計、設定與進度以[完整交接](docs/CLOUD_SYNC_SHARING.md)為準，iOS App 不列前置。

同日使用者已要求新聊天開始實作，接手入口見[repo 內交接](docs/CLOUD_SYNC_SHARING.md#10-實作交接2026-11-02)。規劃、決策與驗證摘要須隨 Git 保存的原則已納入根憲法，具體寫法見[交接流程](docs/agents/workflow.md#跨聊天交接)；聊天只提供導航，避免換聊天後失去進度或另生衝突規格。

技術決策：靜態 Web 先用 GIS OAuth token model／後續 Dropbox PKCE 直接連接個人空間，區分身分登入、檔案授權與同步；首版不建自有帳號後端。先以選定資料、不可覆寫快照及明確衝突選擇完成手動接續，再評估前景自動同步。分享只對獨立成品副本建立供應商唯讀連結，匿名觀看先用供應商頁面。排除整庫默默上傳、單檔最後寫入覆蓋、公開私人同步根目錄及將分享頁假當媒體 CDN。權限、資料封套、失敗保全、成本與驗收只在上述文件維護；既有本機交換格式維持相容，新增雲端 runtime 與未驗證界線見該文件第 11 節。

## Safari錄影供聲的輸出時計模型與冷啟播對齊（2026-11-04）

白話：製作聲音資料的進度可能比真正送出聲音更早，而且影片剛按下播放時，畫面可能還會停在起點零點一到零點二秒才開始動。錄影一方面等示範畫面真的開始前進後才從當下毫秒放出聲音（相機仍提早開錄不漏拍），一方面把瀏覽器已回報的輸出位置與時間推估位置一起核對畫面，兩端都守原100ms；已取得可信配對後若資料倒退或失效，就保留原片並停止。原本沒有可用API的瀏覽器仍用既有檢查。

技術：有界供聲路徑在相機Recorder啟動後，以2000ms期限同時等待 `reference.play()` 與時鐘推進屏障（瀏覽器有 `requestAnimationFrame` 時與 `presentedFrame` 競速，任一確認 `reference.currentTime > startMs/1000 + 0.001` 或 `ended` 即放行並於 `finally` 撤銷另一側等待；無 `rAF` 時退回單獨 `presentedFrame` 檢查 `frame.mediaTime >= startMs/1000` 與 `±100ms` 容差），再於 `skippedPracticeMs <= 100` 護欄內建立 `AudioBufferSourceNode`，取當下 `sourceOffsetSec = reference.currentTime - startMs/1000` 排入 `start(scheduleAt, sourceOffsetSec)` 並設 `captureAudioAt = scheduleAt - sourceOffsetSec / rate`，消除虛擬化／冷啟播 `play()` 解析早於視訊時鐘推進造成的起跑偏移（如CI 41688456155在+198ms測得mapped 30.308ms對output 170.225ms），同時避免 `0.5×` 播放下 `30fps` 的 `rVFC` 僅每 `67–133ms` 才觸發而誤觸 `skippedPracticeMs > 100ms`（如 macOS CI Run `51986048481` `referenceAtPlayMs=64ms`→`128ms` 練習時間，實測改版後本機降至 `1–5ms`→`2–10ms`）。正式迴圈內每次capture獨立保存原生getOutputTimestamp配對歷史；state→reference→render讀序保留，模型區間為contextTime至min(renderTime,contextTime+(now−performanceTime)/1000)，source開始前夾0、片尾cap原expected，兩端皆須與A/r映射在±100ms。相等配對合法，曾有效後的非法／嚴格回退直接拒絕，不靠render fallback掩蓋輸出停滯；從未有效的fallback只保留原render監測能力。這是API估計模型，不是物理聲音誤差保證；不減latency、不加常數或新freshness毫秒標準。首判定與事後診斷分開。原88b／66e66eb失敗收據、模型反例、原生Safari靜音能力與來源原片解碼、純測及範圍見[版本證據](docs/evidence/issue-11-explicit-pts-spike.md#88b首輸出鐘與錄影守門候選)。能力檢查可從repo開發檔 `scripts/qa/capture-output-clock.html` 重建；它不隨產品包附帶，也不代表相機／成片或人耳驗收。

### 瀏覽器 fMP4 碎片邊界微縫容差（`FRAME_GAP_TOLERANCE_SEC`）

白話：相機自拍存成 MP4 片段時，每隔兩百格（約 6.7 秒）會封裝一箱；封箱最後一格時相機還沒拍到下一格，所以先寫預設的 33.3 毫秒。如果手機或電腦當下剛好晚了幾十毫秒才拍到下一格，兩箱交界就會出現二十多到幾十毫秒的小縫（實測 macOS 自拍在第 202 格出現 22.233 毫秒縫，同支片子箱子裡最長一格達 104.5 毫秒）。這不是影片壞掉，因此把交界容差定在嚴格小於 100 毫秒門檻的 80 毫秒，正常自拍都能順利做出 VS，超過 80 毫秒或 100 毫秒的真正破洞仍會立刻擋下。

技術：`web/pts-plan.js` 匯出 `FRAME_GAP_TOLERANCE_SEC = 0.08`（由 Run `51925142641` / Job `160542046388` 的 `diagnostics.failedFrame` 實證：`self` 於 `moof` 邊界 `frameIndex=202`, `targetTime=6.7333s`, `sampleTimestamp=6.6778s`, `sampleDuration=0.0333s`, `gapMs=22.233ms`，而同片碎片內 VFR 長格 `selectedPresentationLagMs.self=104.467ms` 本就合法）。`validateFrame` 僅對 `sample.timestamp + sample.duration` 尾端覆蓋套用 80 ms 容差（嚴格小於 100 ms G2 聲畫同步門檻），嚴格禁止未來影格提前顯示（`sample.timestamp > target + 1e-8`）、維持 `validateSourceRange` 與 `±100 ms` G2 護欄不變，並於 `web/export-pts-core.js` 的 `diagnostics.maxFragmentGapMs` 與失敗時的 `diagnostics.failedFrame` 如實留證；排除放寬至 `>= 100 ms`。

### Chromium 偽 Safari UA 於 macOS CI 靜音 `<video>` 時鐘漂移排除（2026-12-26）

白話：在 Mac 虛擬測試機上用 Chrome 假裝 Safari 跑自動化測試時，Chrome 看到影片被設成靜音，會為了省電換成一個靠軟體鬧鐘推著走的假播放器；但虛擬機鬧鐘常常晚響幾毫秒，假播放器就把少算的時間丟掉，越跑越慢，不到一秒就跟真正跟著系統時鐘走的聲音差超過 100 毫秒。真正的 Safari 用的是蘋果原生引擎、真正的 Chrome 又不會進這條路，所以我們不改產品原本的靜音邏輯也不放寬 100 毫秒門檻，只在測試外殼裡繼續檢查程式確實切換與還原靜音狀態，同時不讓底層 Chrome 換成慢掉的假播放器（測試瀏覽器本來就整台靜音）。

技術：CI Run `51919570567`（Job `160524158049`）與 `51922360579`（Job `160532969343`）在 `macos-15` 3-vCPU runner 執行 6 組 450 ms 獨立 `<video>` 對照，兩輪獨立重現完全一致結果：所有 `muted=true` 組合（無論 `preservesPitch`、0.5×／1.0×、可視區或 2× 暖機）僅達 `0.431–0.731×`，而同一瀏覽器內唯一 `muted=false` 對照達 `0.986×`／`0.999×`，與 CoreAudio `AudioContext` 實速一致。已實測排除 `NSAppSleepDisabled`、`caffeinate -i -s` 與 `--disable-background-media-suspend`（Run `51922360579` 仍維持 `0.557–0.651×`），主因屬 Chromium `AudioRendererImpl::SuspendRealSink()` 切入 `NullAudioSink`/`FakeAudioWorker` 後，`PostDelayedTask` 於虛擬機逾時重設 `next_read_time_` 造成永久失速（15 秒重試須達 `<0.66%` 精度）。排除改動產品 `web/main.js` 的 `reference.muted = true`（真 iOS Safari `volume` 唯讀，必須靜音原片以免雙重發聲）、排除放寬 `±100ms` 護欄與延後 `record()`；僅於 `tests/browser/webkit-capture-branch.js`（Chromium 條件分支回歸，原已以 `--mute-audio` 啟動並標記 `safariDeviceAcceptance: false`）包裝 `#reference.muted` 保留並斷言產品每輪寫入 `true` 與 `finally` 還原，但不把 `muted=true` 寫入底層 Chromium sink，讓示範與 `AudioContext` 共用 CoreAudio 時鐘；臨時 `referenceTrace` 與 `clockProbe` 已移除。

## PR265 首輪CI與平台能力分工候選（2026-11-03）

白話：某台機器沒有這個製片零件，就在那台驗證「清楚拒絕且資料不丟」；真正做片、取消與重試仍到有零件的機器完整驗證。原5dec首CI81PASS／3FAIL保留，不能把Linux不具AAC編碼能力改稱成功，也不加軟體encoder。新版仍待實際CI，產品codec與影音／資料護欄不變。

技術：原84案清單成為單一來源，Linux預設完整82案（原其餘81＋原生AAC拒絕保全），固定Mac15必要三案無skip；精確案例名／順序／全PASS與always硬gate共同守門。32自有模組仍全分母，badge只標Linux平台，不合併Mac計數；兩下載verifier保留顯式selected的原嚴格契約。首CI的2+10離站檢查／badge／artifact均skipped、當時raw收據不存在，不能補造；原失敗、官方能力依據、平台重現與尚未驗證範圍見[既有完整證據](docs/evidence/issue-11-explicit-pts-spike.md#pr265-首輪ci與平台能力分工候選2026-11-03)。

#11／#229 的 Safari 明確時間戳匯出候選（2026-11-03）：像先把每張照片和聲音放上同一把尺，再製成影片；不靠兩個播放器一邊跑、一邊擷取。使用者仍按原輸出按鈕、用原配方與畫面設定；失敗可保留原片與舊 VS。原兩支不同合成片的第一個Safari產品三秒案已真正另存VS／原片／完整筆記，關站後首次原生開檔自然走到可見片尾；但私人保存仍unknown，完整原生矩陣／G1–G7未驗；#229原三秒缺陷可待最終精確commit獨立review、CI與merge後按同fixture成檔／下載／離站解碼及取消資料保全證據窄範圍結案，#11完整與#13保存仍開，見[實作與交接](docs/evidence/issue-11-explicit-pts-spike.md#產品接線候選11／229)。

技術：僅 Safari 的比較 export 在 saveCurrentRecipe 後用本輪 module Worker，BlobSource／VideoSampleSink 按原 positions 取來源 PTS，OffscreenCanvas 經共用 renderer 輸出 AVC；reference PCM 按同一來源交集逐包裁切，以 Fs×r 原生 AudioSample 交 Mediabunny 1.65.0 的 resampler 到48kHz／AAC，自然變調、只取老師聲音。三速、非零 A、正負 offset、尾不足交集及300秒沿原 timeline；SBS／overlay／鏡像／逐側跟隨用原 renderer。無音軌輸出真無聲，未知解碼缺口／多段 edit 明示拒絕，不默補零或默退已知失步聲路。Chrome與預覽原路不改；Safari錄影供聲守門另見本索引上方時計修正。新檔仍共用原獨立元素驗片長±100ms，再交換舊 VS、persistExport，未知保存維持 memory-only 救援。

取消／背景／離頁只 terminate 自己的 Worker，晚 Blob 不接受；真物理資源退出仍需驗證。固定庫的 public source.close 回 void，因此薄 seam 立即 await 1.65 的 `_closingPromise`，及時保留 flush 首錯並停止 peer；缺介面即拒絕，沒有修改庫。sample 清理在 add／draw 首錯記錄後各自執行；合法60→30fps尾格不必覆整個B、長VFR sample age僅診斷，不能當舊即時 PCM-clock drift。成檔 G2／G3 仍依原量尺，不造 observedDrift=0。BufferTarget 留完整輸出檔、Blob可能另佔副本，300秒峰值／取消回收未驗；內部 fMP4 選項未採產品預設，也不放 UI。新整輪不錯套舊播放 phase D+10秒；十秒無進展仍拒絕，60秒≤90秒 G7 目標仍另驗，owner interval 欄不能叫完整效能通過。選固定官方同源 bundle／MPL授權與preferred TS source告知，排除CDN／自訂muxer／DSP／source還原封套，詳見[第三方授權](THIRD_PARTY_NOTICES.md)。

受測來源明列base9cf6db7＋staged tree4be2085、trackedChanges=true／builda3c4cccb8c9bb59e，並非乾淨最終提交。Chrome直接引擎首案84,341B／90格，僅本機POST保全；Safari27.2原產品按鈕一次trusted輸出65,204B／90格，視訊3秒／容器3.006667秒，四項原生救援檔指紋完整核對。媒體request UnknownError且native transaction未觀察到終態，所以after native=null、不讀DB；筆記只按原memory備份契約保全。離站AX片尾不等於JS ended／error0／人耳或coded聲畫驗收。兩路唯讀核對46／99項封存，原首輪選定App仍1PASS／2FAIL（環境hidden前提與聲音資源斷言），不覆寫失敗、不推定實漏或產品背景失敗；詳見上述同一份證據。

同一4be／a3 snapshot另完成四個原生直接引擎coded首案，原v5全部通過：1×三秒、0.5×非零A／正偏移／雙鏡像六秒、0.75×負偏移共同裁頭3.6秒與1×一分鐘；最大AV差分別20／20／6.667／20ms，原配方／內容量化與hold照實，沒有套用舊prototype0ms。一分鐘1,800格／60秒的真ready上界75,731ms達這一固定合成案原v5目標，不能代完整App保存／原生下載／cold-start G7。全部為local POST品質檔，未覆蓋300秒峰值、一般格式／rotation／VFR、follow／overlay、真機人耳或完整取消資料矩陣；原App首輪失敗與尚未最終commit／merge的狀態不由品質表抹掉。四案seal、實檔SHA與原量尺表沿用上方同一份證據。

新版main另有一次原UI產品首案，來源tree51e278／buildd956／main0a6d99（完整hash見同證據），十個後端模組與原4be逐byte相同。原兩支不同素材唯一輸出63,809B／90格，四檔原生救援與原validateBackup完整筆記相符；私人保存仍unknown、native=null／不讀DB。站點關閉後首檔可見自然到片尾，JS ended/error/drops與人耳未知。四coded案保留原4be來源，不能移記成新版main矩陣。進度程式改只用input／encoding≤.99與finalizing滿格；首案只觀察終態1，不稱整段單調量測。修改測試scope後另輪三個選定Chromium情境3PASS（真能力拒絕恢復、準備Stop／晚真Blob不接納／retry、冷context capture gain分類），原首輪1PASS／2FAIL不改標；完整App矩陣／CI另驗；後續一個原生Chrome defaultContext完整owner案已PASS（setup Stop／真trusted hidden→visible取消／晚真Blob不接納與retry），只選Safari UA分支、非Safari裝置／預設首頁。20項seal、5Worker terminate呼叫返回與物理退出限制見同一證據；port受限PermissionError未證拒連，不混Safari actual61。正常check781／0／4669及原受限七失敗分開記，尚未最終commit／merge，不新增產品驗收通過宣告。

**P1-B 雲端多段練習譜系隔離與本機暫存容錯（[#286](https://github.com/sunpochin/dance-stamp/issues/286)）**：就像幫同一支老師影片的不同次練習各放一本獨立筆記本，以前只記老師影片編號，錄第二段時會蓋掉第一段的雲端版本紀錄；另外如果瀏覽器暫存裡有一筆文字不小心壞掉，整個雲端清單就會打不開。現在每次練習各自記錄自己的版本樹，遇到壞掉的暫存紀錄也會安全跳過不崩潰。

技術決策：在 [cloud-practice-ui.js](web/cloud-practice-ui.js) 抽出 `practiceBindingKey(account, rootId, videoId, takeId)`、`readPracticeBinding` 與 `parseStoredJson`；寫入綁定鍵改為納入 `takeId`（`dance-stamp-cloud-binding:${account}:${rootId}:${videoId}:${takeId}`），避免同一 `videoId` 的多個練習段（`take`）互相覆寫 `dataset`/`parent`/`mapping` 譜系；讀取時保留舊版 `videoId` 單鍵相容回退，但僅在舊 `mapping.takes` 值明確包含同一 `takeId` 時才沿用，防止新 take 誤掛舊譜系。同步於 [cloud-practice-ui.js](web/cloud-practice-ui.js) 與 [cloud-share-ui.js](web/cloud-share-ui.js) 將全部裸 `JSON.parse(localStorage.getItem(...))` 改為 `parseStoredJson`（對齊 `cloud-ui.js` 既有容錯）。明確保留 [google-drive.js](web/google-drive.js)／[cloud-sharing.js](web/cloud-sharing.js) 上傳後分塊讀回校驗（`download` + `chunkHashes`），不改為僅信任伺服器回傳 `sha256Checksum`。回歸測試補於 [cloudUiStorage.test.ts](tests/unit/cloudUiStorage.test.ts)；真實 Google Drive OAuth 與跨裝置實測仍標記未驗證。

#11／#229 的共用影格 renderer（2026-11-03）：像把排照片的規則留在同一張桌子上，現在的影片畫面仍照原樣排成左右或疊影；未來的解碼照片可用同一張桌子，不必重寫鏡像、人物裁切與文字。此輪只抽取畫圖程式，沒有接入 WebCodecs／Worker，沒有修好 Safari 聲畫失步，也未改預覽／匯出的時間、PCM、Recorder、取消、保存與原品質護欄。

技術上，[comparison-renderer.js](web/comparison-renderer.js) 接受 `{width,height,time,draw(context,sx,sy,sw,sh,dx,dy,dw,dh)}`，透過 `frameCrop` 重用來源秒數的跟隨插值；並排維持 1280×720、兩個 640×672 半框、靠中線與非鏡像標籤，疊影維持自己先畫／老師覆蓋，調整側仍複用原畫布並限縮在各自半框。現有 `videoFrame` 只轉交原 `drawImage(video,...)`，時間採 getter 且無跟隨時不讀，避免純抽取額外碰原生時間快取；不假稱是固定 PTS 快照。主畫面仍擁有 UI／來源／跟隨狀態，單側跟隨沿原 `sourceCrop` adapter。排除複製另一套新引擎專用 renderer、假 video 物件與為新介面重新排版；新模組納入原同源白名單、建置／離線 hash 及下載包。驗證記錄於本次 PR；原生 Safari、實體裝置與完整 G1–G7 本次未驗證，不能由像素回歸替代。

本次以 f5a4753 為基底的工作樹驗證：renderer SHA256 `782195d8f6745f60b75704edc9fbe66a770e5e8523d7822a40bd58046804c757`；直接 frame／follow 單元 6/6、完整 `bun run check` 764/0、4,424 斷言，build `f93e85db5c676d0a`（19 項既有 info）。首次完整檢查因新檔未 stage、harness 的 git-ls-files 複本缺檔而失敗，正常暫存後原檢查通過，未改測試。既有 `comparison-appearance`、`comparison-overlay-layout`、`adjusted-side-preview`、`person-follow`、`overlay-export` 五案全過、0 頁面例外；本機原始收據 `coverage/app-39aiQM/run.json` 記 browserClosed／serverStopped=true、lockRetained=false。這是選定合成回歸，非全 App／真機驗收。

#11 的 [30fps 繪圖預算修正](docs/evidence/issue-11-paint-budget.md)像「一個拍點用過就不能再用」：沿用原 1ms 容差接受畫圖後，至少消耗一格；長 gap 取餘數落在前一格時，再消耗已到期的一格而不補畫，保留相位。只修共用 paint 的預算更新，不改音訊或同步門檻；乾淨 f8621e8 的單次原生 Safari 0.75×／60秒真正下載，原量尺最大聲畫差78ms、兩側差44.444ms、停格112ms；關站後自然 ended／error0／dropped0。這些結果另綁受測提交，不能據此宣稱原130ms已修復。

#11診斷工具的[生命週期修復與可重建入口](docs/evidence/issue-11-capture-lifecycle.md)把第一個錯誤與逐項收尾錯誤分開；先供應首格再等play，保留原2／5／2秒期限。QA helper／合成頁／本機nonce主機／獨立原檔分析器隨Git提供，不進產品包；工具回歸與原生短案分開。排除吞例外或延長期限，原130ms與原Worker gate不改。

#11直接Canvas串流的原生captureTime兩圖樣能力觀察見[本輪證據](docs/evidence/issue-11-native-capturetime.md)：Safari27.2可見兩個遞增原生值；唯一短成檔嘗試在診斷工具收尾失敗，逐格metadata／PTS配對未驗證。沒有改產品、原Worker0／0 gate或130ms失敗；不從非零欄位推定擷取／排隊延遲或音訊唯一根因。

比較／VS 的現行五分鐘上限與相機仍維持 60 秒的分工，見[五分鐘決策](#比較與-vs-匯出放寬至五分鐘195)；下方舊 60 秒描述與證據保留其當時版本歸屬。

面試與系統設計架構視覺化圖表、四大核心流程（Local-First、影音對齊匯出、WASM Worker 推論、IndexedDB 崩潰復原狀態機）與高頻考點解析，見 [第 56 節 面試與系統架構全景視覺化](#56-面試與系統架構全景視覺化interview--architectural-visual-guides)。

首頁 badge 的真實數字、來源與更新限制見 [README coverage badge](#readme-coverage-badge)。

#11 固定整合候選 `81d8756` 的原生 Safari 成片續驗見[一分鐘聲畫失敗與完整保全](docs/evidence/issue-11-integrated-minute-file-failure.md)：三速度的15／30秒實際下載通過；首份0.75×一分鐘檔聲畫差130ms即停止，未重試改標。七份原下載關站後均可自然播到尾，重開資料逐byte不變。追加十份有界診斷未重現原失敗；原生擷取呼叫不等於成片影格，39份媒體完整保留；品質、十輪與真機仍未驗收。

#11 的[固定原檔與當前環境續驗](docs/evidence/issue-11-integrated-minute-file-failure.md#2026-11-02-固定原檔重分析與當前環境的兩格續驗)仍重現130ms：原兩份量尺報告精確相同，45個像素秒界線對應來源12–56秒，1,800格PTS與原封包逐一相同。像照片看得見但拍攝時間沒填，當前27.2環境的相同兩格探針仍讀到0／0原生時間戳；舊探針未單獨記binary版本，不當升版前後因果對照。仍缺真正擷取像素／可靠擷取時點與編碼、音訊時鐘的直接對照，故不改產品、不補固定延遲或放寬原門檻。

#11 的[短合成內容序號診斷](docs/evidence/issue-11-content-pts-bounds.md)像替每張卡片印唯一號碼：真正下載可接回繪圖紀錄，受控合併的缺碼照實保留，三秒聲畫正／負控制可由原100ms判斷分辨。但紀錄時鐘與編碼PTS只有條件相容區間，未校準captureTime、時間起點或排隊延遲；依賴PR #206，產品與原130ms失敗不改。

### #181／#185 整合：碼表與成片分開、工具各自收尾

像分開量找人、做影片和整體等待三站：採用 #181 最新 schema 2，人物路徑完成及 Worker 釋放後先 `endAnalysis`，原 `makeResult` 全程另量 `resultMs`，收尾才交付含 `totalFlowMs` 的整輪報告。製片取消仍保留已取得的分析與部分成片耗時、舊影片不變，失敗輪不加入成功重跑比較。回歸直接旁聽真正 MediaRecorder 建構起點，確認報告的分析耗時沒有跨入編碼，不放寬原數值門檻。原等比例補邊、原圖／補邊圖釋放、模型／8Hz 與音訊取消護欄保留；原75個瀏覽器情境原順序保留，最後新增耗時情境。

基準工具遇到 CDP 稽核故障時，原 finally 會跳過瀏覽器與主機關閉，已以受控故障重現。改為獨立收尾，稽核失敗仍嘗試 close 已知 handle，再停止自有主機；已知 PID、nonce 或資源未確認就留鎖、標失敗並保留原錯誤。九個純邊界注入案例直接執行工具 finally，沒有啟動原生程序或碰真正鎖。排除略過程序稽核、搶鎖、掃殺其他程序或把 close 成功當完整退出；未重跑長片效能基準，舊數字仍綁原版。

耗時案例的完整確認流程沿原180秒單一總預算觀察，再做原15秒idle檢查；製片取消的階段等待也扣同一總預算，取消／錯誤發生後仍先驗原15秒短恢復。像本來允許整件工作三分鐘，不能在第一個十五秒就把仍合法的分析判失敗；按取消卻仍須及時回到能操作的畫面。來源e33d32b完整CI原75案通過，新增案在idle十五秒先逾時；受控將首筆Worker訊息延後16秒（低於原30秒偵測期限）亦重現。這是測試觀察順序修正，產品的定位、推論、音訊、錄影、取消期限與全部原數值斷言不改；不把控制延遲當自然平台故障或效能資料。

整輪 CI 要連最後的下載驗證一起完成，像跑完檢查還要拿實際成品到另一台播放器打開。來源 d8edf16 的 run 41230175020 已通過76個不同情境，但離站原片／VS播放步驟被20分鐘工作上限取消；GitHub註記明示超過20m0s。只將 app-coverage 工作總預算改25分鐘，保留全部案例、原順序、180秒確認預算、15秒取消恢復及個別媒體期限。未跳過播放、解碼或備份比對，亦不把76案已過但收尾被取消的工作列為完整通過。

#176 像替每一站蓋時間章，先找練舞者等最久的一站；[本機耗時指南](docs/FOLLOW_PERFORMANCE.md)與[M4 Pro 合成基準](docs/evidence/issue-176-follow-performance.md)同時提供 ELI5 白話與技術寫法。技術上只加分段計時、P50／P95 與同輸入重跑比較，沿用主線 8 Hz、模型、追蹤與匯出；schema 2 分開分析、單側製片與總等待。85.8% 是 `5eda868` 原版基準的 detect 占比，不是後續狹框補邊及單側製片整合版的比例，也不外推成所有私人影片。

#192 像換成一次處理一排數字的工具，每秒仍看八張照片；[SIMD 對照與回退](docs/evidence/issue-192-follow-simd.md)先固定整合版基準，再交錯比較兩種同模型 CPU runtime。能力不支援選相容版，初始化失敗以同一影格、原期限及乾淨 Worker 僅回退一次；原片／舊成品保全與追蹤規則不改。採用前須有同片同裝置的改善及逐格幾何、取消與匯出證據，原版數字不移記。

#11 固定 `5eda868` 的既有雙片原生 Safari 續驗見[本輪聲畫與保全證據](docs/evidence/issue-11-main-safari-matrix.md)：1×／0.75× 的 15 秒成片通過本輪量尺，0.5× 的提示音事件數不符即停止；長提示音的量測可靠性與音量降低原因仍待隔離。四份下載在關站後可自然播完，不能取代聲畫品質、十輪或真機驗收。

#170 讓老師與自己各有可播放、定位及下載的單側結果，見[獨立結果設計](#170-單側跟隨結果與匯出)與[短合成證據](docs/evidence/issue-170-follow-results.md)。

#194 的單側結果先在確認點按時準備同一音訊環境，再交給分析後的製片，見[手勢音訊與資源所有權](#單側跟隨的手勢音訊與資源所有權194)及[版本綁定證據](docs/evidence/issue-194-follow-audio-activation.md)。候選bbbf6e6的原生Safari兩側首次成檔、分析取消／失敗保全及三份實際下載關站後重播已驗；更新中取消仍未驗證。原生等待失敗、舊時機對照與候選各保留版本歸屬，不能外推為完整裝置或發布驗收。

624b0a6／靜態6308fa28b8a1c42c另完成Safari27.2原生空框失敗後重試、兩側十秒成檔及正確全頁提示；兩份實際下載關站後自然重播與原音量尺通過。老師更新在真正停止送達前已完成，不算取消；本head的更新／分析取消、非空筆記及舊結果失敗保全、鏡像和首次座標資格原因仍未驗，來源與限制見[本輪原生證據](docs/evidence/issue-194-follow-audio-activation.md#2026-11-02-乾淨624b0a6的原生重試與兩側成檔)。本輪只補文件、產品十四檔不變，草稿及獨立審查界線保留。

0e2ff96／同一十四檔與靜態版本的新三十秒原生 cohort，已確認真正製片中 Stop（錄製後11,590ms、早於自然完成與音訊關閉）、舊結果下空框失敗與分析取消的完整基準保全，及老師鏡像只換該側結果。三份原生另存離站自然 ended、全軌解碼與原音／鏡像量尺通過；首次鏡像播放 dropped 5 保留，不重播挑零或宣稱 G3／整輪品質通過。markers=0／儲存媒體=0，不代替非空筆記／既存 Blob 保全；精確來源與限制見[三十秒取消續驗](docs/evidence/issue-194-follow-audio-activation.md#2026-11-02-原生三十秒取消與鏡像續驗)。本次仍只有文件，原十秒晚停、首次資格原因、指定獨立審查與發布界線不變。

整合main7dede9時，同時保留手勢音訊與成功提示的回歸；[五案及十二份原下載](docs/evidence/issue-194-follow-audio-activation.md#2026-11-02-整合-main7dede9-的原回歸與下載)分開記錄工作樹與原生舊版，未以Chrome條件分支代驗Safari。

#200 讓成功成檔後的全頁提示跟著新成果更新，見[失敗後重試的提示證據](docs/evidence/issue-200-follow-status.md)。主畫面仍擁有`status`；兩個單側入口共用`publishResult`，在真正交換新檔後才通知成功，避免泛用操作開始／finally清空訊息而掩蓋取消、失敗或儲存警告。原媒體與保存流程不改，#194音訊啟動另案處理。

固定b6048ed已補原生Safari三秒兩側失敗後重試、真正分析取消與鏡像更新的提示證據；三份實際下載關站後自然播完並完整解碼，鏡像的獨立播放器掉1格照實保留。短案、完整CI與原生長片／真人驗收分開，後續文件head不移記為受測來源。

#11 的 Safari AAC 連續性修正見[八包有界解碼證據](docs/evidence/issue-11-aac-queue.md)：等真正 PCM 交付後才補包，保留八包未交付上限，片段結尾才 flush；三種速度各 15 秒的原生下載與關站後播放通過，完整長輪與真機仍未驗收。

#103 的更新啟用失敗收尾補測見[本輪證據](docs/evidence/issue-103-update-cleanup.md)：原訊息傳送失敗或十秒逾時後，頁面恢復、通道／監聽／計時器清理與同頁重試均檢查；產品與原期限不改，局部行數100%不代表全App100%。

#103 的[單側結果供聲補測](docs/evidence/issue-103-follow-webkit-audio.md)讓老師與自己共用原檢查表分別驗 Chrome 及 Safari 供聲路徑，確認真正下載帶各自聲音且取消保留舊成品。只新增第77個條件分支情境，原76個順序、所有數值門檻及十四份產品JS不改；Chromium指定Safari UA不代表原生Safari或真機驗收。

#103 的[人物跟隨開關與清除補測](docs/evidence/issue-103-follow-controls.md)直接比對公開開關前後的真預覽像素，確認逐側暫停／恢復、Escape 焦點及清除選框後舊成品仍能真正下載。續審另驗清空寬度後還原選框、同頁修正及取消保全。沿既有人物回歸，產品、CSP、原門檻與完整情境順序不改；合成回歸不代替原生瀏覽器、真人或真機驗收。

#103 的[背景程式載入失敗補測](docs/evidence/issue-103-worker-load.md)中斷一次真正人物 Worker 請求，核對原生錯誤、及時恢復、舊下載內容與同頁完整重試。沿原 runtime 回歸追加邊界，產品、原門檻及完整情境順序不改；受控載入中斷不稱自然故障或原生 Safari 驗收。

版本號、更新紀錄與里程碑草稿流程見[版本與更新說明](docs/RELEASE.md#版本與更新說明)。

#165 的雙側人物框選、跟隨裁切與鏡像見[本次設計](#165-雙側人物跟隨裁切)及[合成驗證](docs/evidence/issue-165-person-follow.md)；手動對齊仍保留。

#11 固定 e6f0300 的原生 Safari 一般視窗十輪錄影／VS 成檔、完整檔案與同頁重開保全見[十輪對照](docs/evidence/issue-11-safari-ten-cycle.md)。本輪只減少旁聽並保留來源可見性紀錄，產品程式與原同步門檻未改；同來源先前第五輪失敗仍保留，不能由這次成功判定唯一根因或整體 Safari 已驗收。

#11 簡化雙片介面的原生 Safari 局部矩陣與量尺修正見[本輪證據](docs/evidence/issue-11-native-two-video.md)。14 份成片已完整下載、分析及原生播放；第七次 60 秒重複遇頁面切背景而停止，十輪與六個剩餘配置未驗收，後續工作目錄換版後不續接或重載混用。

#148 的雙側秒數尺讓使用者先定位畫面、再明確設起點，見[時間尺設計](#148-雙側秒數尺與明確設起點)。

#146 新增疊影匯出並整併比較控制，見[本次設計](#146-疊影匯出與比較控制整併)；第 48／49 節的「只供觀看」保留為初版歷史，以下節取代。播放入口的現況以「比較播放入口分區」節為準。

#103 已開舊頁遇到另一分頁升版的原生連線與備份保全見[資料庫升版回歸證據](docs/evidence/issue-103-storage-version-change.md)。回歸檢查舊頁停止保存、草稿與原片仍可另存；同輪 CI 在網站關閉後另以原生 file 播放器重開真下載。這是未知版本控制測試，產品 schema 不改。

#103 的人物背景分析回覆、重試與影格釋放補測見[背景工作單元證據](docs/evidence/issue-103-person-worker.md)。沿既有 VM／來源綁定計數器執行原 handler，量到的是背景控制碼，不是模型推論或真機品質。

#103 錄影供聲的停止、原期限逾時及原生聲音中斷回歸見[錄影供聲保全證據](docs/evidence/issue-103-webkit-capture.md)。沿原 WebKit 匯出基線與合成檔案相機，確認舊片／筆記保留及同頁重試；Chromium 條件分支測試不代表原生 Safari 或真機驗收。

整合 main `e6f0300`／靜態 `4525b1293b89a584` 的原生 Safari 九案、非零 A 重錄、重開與真正下載核對見[本輪證據](docs/evidence/issue-9-capture-recovery.md#2026-10-31-整合-main-的原生-safari-矩陣核對)。這是目前整合版的新驗證，原 #117／#119 失敗與 #130 舊候選矩陣仍保持各自來源；原 B／±100ms 未變。

整合版桌面 Safari 的錄影／VS、保存保全與未通過項目見 [2026-10-31 自主驗證](docs/evidence/safari-practice-validation-2026-10-31.md)：長輪第五輪中止、私人 VS／Blob 保存及準備逾時仍待處理；實拍、聽感與 iPhone 驗收分開記錄。

#103 相機合成影像自行播完的原生中斷保全見[來源耗盡回歸證據](docs/evidence/issue-103-native-camera-end.md)。預覽與錄影沿真正 track mute／來源 ended 通知停止，原筆記與舊 VS 保留；中斷原片下載、同 profile 重開與網站外播放另核對。這是合成來源生命週期回歸，不代表實體相機斷線或原生 Safari 驗收。

#13 的 Safari 27.0.1 普通／私人原生儲存對照見[私人影片保存界線](docs/evidence/issue-13-safari-private-storage.md)。原生雙表／雙寫即可重現缺結束通知；立即 abort 也沒有結束收據，因此維持原未知狀態護欄與 Blob 格式，只補明確另存／一般視窗使用說明，未把單次 ArrayBuffer 成功升格為格式遷移方案。

PR #119 調查時，Safari #9 的 0.75× 收尾回跳已由無產品／錄影／儲存的原生播放頁隔離至音高恢復；停止速率只把問題延到下次播放，當時未採用產品修正。現行修正見第 51 節。固定來源、原 B／100ms 失敗、真正下載與保全證據見[本輪根因調查](docs/evidence/issue-9-capture-recovery.md#2026-10-31-safari-075-收尾位置回跳根因)。

#9 的原生 Safari 恢復保全見[2026-10-31 證據](docs/evidence/issue-9-capture-recovery.md#2026-10-31-原生-safari-恢復原片)。恢復時先將組合 Blob 讀成獨立 bytes，再交原交易保存，避免清除 chunks 後新原片的共用底層檔案失效；讀回長度不符則拒絕並保留片段。此步增加一份完整原片的記憶體讀回，不改 schema、正常錄影或匯出；排除延後到刪除後才檢查、永久保留重複 chunks、Safari UA 特例及自動裁切原片。真機與完整 Safari 錄影矩陣仍未驗收。

老師半透明與自身錄影的疊影比較，其混色原理與共同時間線見第 48 節；團體示範的放大縮小、X／Y 移動與白話教學見第 49 節。

2026-10-30 的四線來源、收尾衝突保留及封裝結論見[既有整合證據](docs/evidence/p0-safari-reliability-integration.md#2026-10-30-四線整合候選)。產品採 #87 的 chunks 影格確認修正，靜態 7c728c8a5bd7fa2f；其餘三線原生結果維持舊版歸屬，不以整合或合併替代驗收。

新 VS 成檔後的保存尾段回歸見 [#11／#13 證據](docs/evidence/issue-11-vs-save-tail.md)：沿用 `persistExport` 不借用 `active.signal` 的保全契約，新增 Stop／原生拒絕與明示缺通知的可重跑入口；沒有更改產品設計或放寬品質護欄。

2026-11-02 私人 Safari 27.2 的新 VS 保存前首次拒絕見 [#13 原生收據](docs/evidence/issue-13-unconfirmed-storage.md#7dede9f-私人-safari-新-vs-保存前的首次拒絕)：同普通輪三秒素材與配方，在原 250ms 兩側偏移護欄停止，尚未到新 VS Blob 保存／救援。保留首次失敗，只補被動 QA 與只讀核對，不改產品、格式或門檻；不能拿 metadata 準備 complete 當作 VS 保存成功。

#13 的離站音訊 QA 對照見[同頁續驗](docs/evidence/issue-13-unconfirmed-storage.md#原下載離站音訊對照2026-11-02)：每個 AudioContext 使用全新影片元素，以合成 WAV 正／靜音控制與選檔指紋區分來源政策及取樣能力。Safari 原 WebM 全零仍未解；沒有修改產品保存或音訊 runtime。

2026-11-02 普通 Safari 27.2 的成檔保存 Stop 直接觀察見 [#13 的 7dede9f 續驗](docs/evidence/issue-13-unconfirmed-storage.md#7dede9f-普通-safari-成檔保存-stop)：原生雙寫後 trusted Stop，解除 QA 自有 get hold 才 complete，舊筆記／媒體保留。產品靜態 80faff7573fa1d79 與 persistExport 保全契約不變；QA 讀取必須在原生 active 回呼排入，不能從 pending 推論可讀或已回滾。離站音訊 RMS 全 0、null muxer DTS 訊息與私人／裝置等未驗項按原收據保留，不接 active.signal 換取 abort、不改期限或品質門檻。

#11 已保存十份 Safari VS 的示範側逐格停格、來源覆蓋及 600 組閃光／提示音量測見[獨立檔案分析](docs/evidence/issue-11-reference-file-quality.md)。這是固定 e6f0300 舊來源的局部品質證據；練習側沒有二進位碼，不能由示範側結果宣告兩側同步或完整 G2／G3 通過。

最新可及性決策見第 20 節，下載包與發布準備見第 21 節；#74／#75／#76／#78 的來源固定與共存驗證見第 44 節。後續匿名證據與授權副本的封裝修正見第 45 節。前面標記原型階段的限制保留歷史版本歸屬。
分類、動作庫、練習歷史與 v1→v2 相容決策見第 26 節。

Safari 有界本機音訊候選的格式與資源取捨見第 33 節；這不是整體 Safari／P0 通過聲明。 Safari VS 的 WebM 專用匯出與原生原型界線見第 36 節。

#9 的半速錄影起播延遲與錄影音高歷史取捨見第 50 節；原生數據與未驗項沿用[本票證據](docs/evidence/issue-9-capture-recovery.md#2026-10-31-半速錄影起播延遲)。

#119 的 Safari 收尾回跳續修採錄影期間有界供聲、一般練習保持音高，設計及排除方案見第 51 節；原生證據與未驗項見 [#9 續修紀錄](docs/evidence/issue-9-capture-recovery.md#119-續作錄影聲路與一般練習音高)。

選定筆記分享的原始設計見第 27 節；整合格式取捨另記。


狀態：2026-10-28；已加入桌面 Web 預覽版、既有影片比較與 AI harness；未完成整體 P0／手機驗收。工具測試與產品／真機驗收分開記錄。需求以 [PRODUCT_PLAN.md](docs/PRODUCT_PLAN.md) 為準。

#3 的早期 macOS Safari 同步／私人副本失敗見[歷史證據](docs/evidence/issue-3-safari-feasibility.md)，各原生結果保持來源歸屬。一般新視窗不需改 Profiles，保存／關窗取回對照見第31節；有界音訊候選見第33節，與資料保護整合見第34節。原生續測已解鎖，99e862d 的私人未確認退出／原頁重開及一般保存收據見第19節；完整 Safari 品質、新 VS 未確認救援與裝置驗收仍保留。最新候選來源及整合界線見[整合證據](docs/evidence/p0-safari-reliability-integration.md#2026-10-29-最終-web-候選整合續作)，不以來源實測移記整合 head。

### 選片、預覽與命名（2026-10-30，#95 後續）

使用者介面的兩個角色固定為「示範影片」與「練習影片」；左／右只表示預覽位置，DOM 與資料欄位仍沿用 `reference`／`self`，避免純命名調整破壞既有配方與備份。選片卡、播放器可讀名稱、鏡像設定及載入提示共用這組用語。

延續 PR #98 的對應卡片佈局，各側用原生 `details` 包住選片按鈕與說明，預設展開；影片完成解碼且資料提交成功後才自動收合，摘要以純文字保留所選檔名。取消、壞檔及保存失敗維持原片、檔名及展開狀態。重開缺片或更換示範後清除不再適用的摘要；讀回已存影片則顯示載入狀態，不猜原檔名。

播放器、起點按鈕與重連確認放在收合區外，收起選片後仍能直接看第一格與確認重連；鍵盤焦點回到摘要，使用者已移到停止鍵則不搶回。排除收起整張卡片（會藏掉預覽）、強制自動播放（會干擾找起點與聲音）和額外 UI 套件。此調整不改解碼、同步、合成、保存規則或備份格式；瀏覽器回歸讀取合成素材的真實非黑影格，不能將此當作完整媒體或真機驗收。

## #165 雙側人物跟隨裁切

像拿一個小相框跟著影片裡的人走：先選好兩支影片與要比較的時間，再在老師卡按「框選老師並自動跟隨」，在自己的卡按「框選自己並自動跟隨」。每側從實際共同起點顯示原片，拖曳框住完整身體並留手腳空間；也能填位置、寬高百分比，或用方向鍵移框、Shift＋方向鍵改大小。按確認後只在裝置分析該段。接著播放共同預覽，檢查全段是否跟對人，兩側鏡像可分別切換；左右並排與疊影下載都保留目前的跟隨裁切。原片仍完整保留。

框選畫面保持原片方向；鏡像在裁切後套用，所以改方向不會把追蹤目標換成鏡中的人。每側可暫停跟隨或清除選框。擴大比較範圍超過已分析區間時，需重新分析或關閉該側跟隨，不能拿舊路徑冒充新片段。設定只留本頁，重開需重選，已下載／保存的成品 bytes 不變；JSON 不攜帶追蹤路徑。取消、人物不明確或分析失敗都保留上次成功的路徑與原片，成功換片只清除該側路徑。

本機 Worker 使用固定 `@mediapipe/tasks-vision` 1.2.0／EfficientDet-Lite0 int8 revision 1，8 Hz 對解碼影格做 person 類別偵測。首次只看使用者選框，後續在前次人物框周圍擴大搜尋，再把座標映回原片；避免寬畫面的大片背景把人物縮得太小。手動選框決定初始目標，後續依框重疊、距離與身體高度比維持連續性；兩個候選太接近不強行接手，短暫漏偵測沿前次位置，超過 0.75 秒則整輪拒絕，並提示重新框選／縮短片段。這些是追蹤失敗策略，不改 RECORD_COMPARE 的同步品質門檻。人物框的中心及高度變化映射至使用者選框，三點對稱平滑後按來源秒數插值；來源秒數由原共同時間線的 positions 提供，沒有新播放器時鐘或即時推論壓力。

2026-11-01 漏偵測續修：狹長選框不再直接送入方形模型。像把長照片原樣放在方形卡紙上，Worker 先用灰邊補成方形，身體不被拉寬；老師與自己都共用這一步。推論後扣掉灰邊偏移、裁回原選框並正規化，完全落在灰邊的框丟棄。補邊不進預覽或成品，不改選框、搜尋範圍、模型／分數、多人歧義與失聯護欄。原圖與推論用 ImageBitmap 都在 finally 釋放。排除擴大選人範圍（會帶入鏡中人／旁人）、降低分數與沒有偵測結果也假裝跟隨。截圖重現與合成回歸見 [#165 續修證據](docs/evidence/issue-165-person-follow.md#2026-11-01-狹長選框漏偵測續修)。

上游 [ImageToTensor 的比例選項](https://github.com/google-ai-edge/mediapipe/blob/master/mediapipe/calculators/tensor/image_to_tensor_calculator.proto)區分保持比例補邊與拉滿 tensor；本次以同一固定模型的本機前後對照驗證輸入處理，沒有升級依賴或只靠上游說明宣稱修好。

分析使用獨立靜音 video，不改現有兩側播放器或原檔。這個播放器不掛上螢幕，只等解碼 seeked 再取 ImageBitmap；不能套用匯出用的螢幕呈現通知，否則相同位置的第二次取樣會逾時。既有預覽／匯出的呈現護欄不改。通常每輪一個 Worker，SIMD 初始化失敗僅由乾淨相容 Worker 以同一影格重試一次，沿用原期限；取消／錯誤／逾時終止，ImageBitmap 每次釋放，只有完整成功才提交新路徑。共用 sourceCrop 在左右／疊影繪圖前取來源矩形，既有 contain、鏡像、疊影大小／位移與匯出器接續處理。分析期間鎖定來源與設定；路徑 revision 加入成品新舊簽章，避免重新框選後把舊成品標為目前設定。

原模型與相容 CPU WASM 約 17 MB；#192 另帶約14MB SIMD runtime，依官方能力檢查自動選擇，兩套均隨靜態包與離線 manifest 提供，換取離線相容回退。無 CDN、API key、付費 API、影片上傳或外部模型服務依賴。CSP 沿用 wasm-unsafe-eval，沒有開放 JavaScript eval 或跨來源。模型與兩套 WASM 逐一固定 SHA256；建置和封裝拒絕未知 bytes，其餘公開文字仍做原掃描。Apache 授權見 THIRD_PARTY_NOTICES。拒絕雲端推論（隱私／成本）、只追固定像素模板（轉身變化更脆弱）、第二套匯出器（畫面易與預覽漂移）、把路徑寫入既有 recipe（增加本次不需要的格式遷移）。

這是區域偵測加連續性判斷，沒有生物辨識或姿態評分。遮擋、快速走位、相似衣著、多人交錯及鏡面仍可能跟錯，使用者必須預覽檢查；不宣稱與參考 App 品質相同。真人舞蹈、Safari、實體手機及完整 G1–G7 需另驗，不從合成素材推論已通過。

## 雙片檔案量尺的 WebM 片長與自然音高

像影片少了一張寫片長的標籤，檢查工具現在會把整段畫面與聲音讀完，再量出長度；不把預定的秒數當成實際結果。用 `python3 scripts/analyze-comparison.py <下載檔>` 核對合成測片；用 `python3 scripts/check-comparison-analyzer.py` 檢查量尺能接受好檔、拒絕刻意做錯的檔。兩者需本機 FFmpeg／ffprobe，媒體工具使用前須遵守共用測試鎖。

Safari WebM 缺 format.duration 時，沿既有 v5 方法使用最後視訊 PTS 加中位影格間距、完整保留時間原點的 8kHz PCM 尾端取較長值；有容器片長仍使用原欄位。兩側來源碼另核對起末覆蓋與全片時鐘，避免一起截短／重播卻看似同步。原 100ms 同步、250ms 停格／來源時鐘及 v5 完整長度門檻不放寬。聲源沿 comparison-pitch 的 660×rate 自然變調，須達原峰值下限且勝過非預期 660／880Hz；保留 source660Hz 原欄位並新增實際預期頻率／幅度。不採寫回容器、重編碼原片、以要求片長代填或沿用慢速固定 660Hz。連續音只能驗聲源／音高，不能證明閃光與音訊的絕對時間差或人工聽感。

## #170 單側跟隨結果與匯出

不用先找疊影或左右並排：選好兩片與片段，按老師／自己的框選按鈕，框住完整身體。分析完會在本機製作一支只看這個人的影片，約需片段本身的長度；完成後各自綠框裡就有播放、暫停、時間尺與匯出連結。看見的影片與下載的是同一份，所以可以先各看各的，再到下方比較。老師片帶老師原片聲音，自己片帶自己原片聲音，兩邊都用原速；下方比較速度與 VS 音訊規則維持原規格。

每側鏡像控制移到結果框。改鏡像後，既有結果會明確標「先前設定」，更新按鈕變明顯，下載文字改為「匯出上次…」；按更新後才用原追蹤路徑重製影片，不必重新推論。成功換片／清除選框仍保留舊下載並標示來源不同。取消、分析或編碼失敗都不換掉上次的路徑與影片；成功產生新片後替換該側上一份預覽／下載，想保留舊版請先下載。這些結果只留本頁，不放進 IndexedDB、備份或 VS 清單。

`follow-export.js` 使用同一 `record`／`seek`／`presentedFrame`／有界 Safari 音訊工具，建立一個僅製作期間存在的靜音輸出聲路，不重新掛接原片播放器的 MediaElementSource。Chrome 從臨時原片元素取得該側音軌，Safari 沿既有有界 AAC 路徑；原片只讀。先暖機、回原片片段起點、繪製第一格，再開始捕捉。原速走來源秒數、30fps 請求與前景限制，沿原 100ms 聲畫及片長護欄；取消／離開前景即停止本輪，收尾關閉 AudioContext、來源／目的節點、tracks、callback、臨時 video 與 URL。

共用 `drawFollow` 從同一追蹤路徑裁切後鏡像，`followSize` 依初始選框比例取偶數尺寸，長邊最多 1280，避免刻意放大低解析原片。獨立解碼核對尺寸與片長後，UI 才一起交換新路徑和新 Blob URL。WASM 推論完成就先終止 Worker，製作影片不需同時保留模型記憶體。結果用兩個原生 video 顯示同一份成品 Blob，直接取得各自的播放／暫停／seek 與鍵盤操作；播放其中一個會暫停其他結果與原片，停止鍵也涵蓋結果播放器。來源與既有 VS bytes 不受影響。

選擇先製作真正成品再顯示，讓預覽與下載完全相同，代價是每次首次分析後多一段約等於片長的製作時間。排除再做一套 canvas 播放控制與時鐘（增加理解與同步負擔）、CSS 翻整個 video（會翻轉原生控制文字）、把單側影片存成 VS（資料語意錯誤）及自動上傳。兩個結果播放器與生成器都屬同源靜態白名單，無新套件。原生 Safari、真人、實體手機、長片品質與完整 G1–G7 仍需另驗；本次短合成證據不代表上述已通過。

**P0-B 人物跟隨 60 秒前置檢查、30fps 節拍與起音雙重對齊（[#286](https://github.com/sunpochin/dance-stamp/issues/286)）**：現在影片比較最多可以選到 5 分鐘，但單側人物跟隨一次最多做 60 秒；以前如果選超過 60 秒按下「框選人物」，程式會先花好幾分鐘跑完整段 AI 找人，最後一刻匯出時才告訴你太長。現在一按框選與開始分析就會立刻提醒先縮短到 60 秒內，不再白等；同時單側跟隨製片也換上跟主畫面一樣的 30fps 節拍器，並且在影片開始動與錄影器啟動完成後再次校準起音時間，避免錄影器啟動稍慢時造成聲音落後或誤判不同步。

技術決策：在 [follow.js](web/follow.js) 抽出共用常數 `MAX_FOLLOW_MS = 60_000`、`validateFollowRange(start, end)`（沿用 `<= 60_001` ms 浮點容差與既有提示訊息）及 `followAudioSchedule(soundTime, videoTime, trackStart, durationSec)`；[follow-ui.js](web/follow-ui.js) 於開啟框選前及確認啟動 Worker 的 `try` 內雙重執行 `validateFollowRange`，於載入影片與 8 Hz WASM 推論前快速失敗並在 modal 內顯示提示；[follow-export.js](web/follow-export.js) 改用 [timeline.js](web/timeline.js) 之 `advanceCaptureBudget`（`lastCapture = began - 1000 / 30`）消除 `rVFC + rAF` 1ms 容差重複擷取與相位漂移，並於 `await mediaAction(video, 'playing', ...)` 完成後先做 `record()` 前快速失敗預檢、再於 `record(stream)` 返回後緊鄰 `bufferSource.start(...)` 重新以最新 `sound.currentTime`／`video.currentTime` 取樣 `followAudioSchedule`（非 Safari 分支亦於 `record()` 前後重核起播位移 `<= 100ms`），消除等待 `playing` 期間錄入前導靜音及 `record()` 同步阻塞造成 `scheduleAt` 過期／遮蔽 100ms 護欄的風險，保留既有 100ms 聲畫護欄與 60 秒上限不放寬。回歸測試補於 [follow.test.ts](tests/unit/follow.test.ts)；真機與原生 Safari 單側長片製片仍標記未驗證。

## 1. 架構結論

#209 的 Google 第一片以 `google-drive.js` 負責短效 token、API 帳號身分、私人位置與傳輸，`cloud-auth.js` 只接 GIS，`cloud-ui.js` 從現有雙片首頁進入並沿用操作／取消鎖。沒有新增會員後端或 runtime 依賴。設定僅保存公開 client ID 與精確 origin；token 與 upload session URL 只留記憶體，離頁清除。外部來源只開 GIS 指定路徑及 `www.googleapis.com`，SW 仍只收同源靜態白名單。

分段上傳採預先配置檔案 ID、4 MiB 分塊與最多兩次進度查詢；重試讀同一 ID 核對，不覆寫既有內容。每段 SHA-256 與上傳後全部讀回核對避免整檔 hash 的瞬間記憶體峰值；首版 200 MiB 上限並多耗一次下載流量。排除用 HTTP 成功、同名或大小相同冒充內容一致。私人位置要求本人唯一 owner、非 shared drive、沒有其他讀者；同名位置全部列出，不自動選第一筆。設定、恢復與尚缺的真實驗收見 [雲端交接](docs/CLOUD_SYNC_SHARING.md#11-google-實作進度與設定)。

B 以 `cloud-snapshot.js` 保存一份選定練習的獨立 v1 封套；資料仍經現有 `validateBackup`／`planBackupImport`，不改舊交換格式。只新增原始 ID 到實際匯入／衝突副本 ID 的回傳映射，供影片落盤與下一次雲端保存反向使用。`writeLibrary` 向後相容單媒體，也接受同一交易的媒體陣列；本機待傳工作用 metadata 獨立 key 新增、不改 schemaVersion、不存 session URL。排除逐支媒體分開提交、先寫 manifest、整庫 base64 及 last-write-wins，以避免半份接續或隱性外傳。完整版本列表要讀每份有界 manifest，首版以正確性優先，大量版本的索引／清理待實測再評估。 切換或重讀版本時，預覽、下載候選與確認一起失效；已核對的下載原片一律放進同一保存交易，因為本頁可播放不代表 IndexedDB 已保存。

C 的 `cloud-sharing.js` 只接受已成檔的 VS／單側結果，獨立上傳到 My Drive，沒有私人資料夾 parent。上傳全部校驗後才建立 `anyone/reader`、`allowFileDiscovery=false`；權限 intent／ID 保存在當前帳號的本機工作及副本的 App 私有屬性，重新讀取實際權限才提供供應商 `webViewLink`。撤銷只刪本 App 的那個 permission ID，再重查；其他授權、繼承或外部修改不自動移除。排除公開私人根目錄、改網址冒充串流、複製整份筆記與自建代理。手機授權跳出視窗造成 hidden 不視為 OAuth 取消；真正資料傳輸在背景會停止。分享重試須核對遠端 permission 收據，即使本機已知權限存在，也不能省略先前未送達的 PATCH；否則另一裝置無法從 App 撤銷。工程與未驗證界線見 [#209 證據](docs/evidence/issue-209-cloud.md)。

第一候選：**TypeScript + Vite + Svelte，靜態 Web／PWA，原生媒體 API，IndexedDB（透過 Dexie）保存筆記。** 不需要 SSR、登入、SQL 雲端、付費影片平台或訂閱表。

這是可驗證的選擇，並非因為「換框架就能解決錄影」。最先做的工作是用最小 Web 頁面驗證手機同時播放與錄影，以及 VS 影片匯出。若 iPhone Web 過不了門檻，保留 Web 筆記，先以 SwiftUI + AVFoundation 做 iOS 媒體功能，再考慮 Android。

```mermaid
flowchart LR
    F[使用者選取影片] --> P[播放器與標記]
    C[使用者授權相機] --> R[本機錄影 take]
    P --> T[共同時間線與校正]
    R --> T
    I[選取自己已錄好的影片] --> T
    T --> E[本機 VS 合成]
    E --> O[下載影片檔]
    P --> D[IndexedDB 筆記]
    R --> D
    D --> B[JSON 備份與還原]
    S[靜態網站主機] --> U[應用程式資源]
    U --> P
```

沒有由 App 發出的「媒體 → 雲端」箭頭。首次網站載入／更新仍會連線到靜態主機；不是完全沒有網路活動。相機與影片資料不跟隨程式更新上傳。P1 分享由使用者匯出檔案後，自行透過個人雲端或 AirDrop 傳送；這不新增 App 的影片儲存後端。

## 2. 框架選擇：依維護成本，不依偏好綁定 Vue

以下為本專案工程判斷，不是框架跑分。

| 候選 | 優點 | 本專案代價 | 決策 |
| --- | --- | --- | --- |
| Svelte + Vite + TypeScript | 適合小型互動介面；編譯式元件；易分離媒體核心 | 維護者需熟悉 Svelte 反應式生命週期 | 預設候選；可行性確認後鎖版本 |
| Vue + Vite + TypeScript | 單檔元件、成熟工具；若維護者更熟悉可降低時間成本 | 不因既有偏好自動採用；仍需相同媒體驗證 | 合理替代；不必用 Nuxt |
| React + Vite + TypeScript | 元件與工具選擇廣 | 需避免 effect 重複掛相機／音訊事件；不是不可用 | 有熟悉貢獻者時可選 |
| 原生 TypeScript | 驗證媒體路徑最快、依賴少 | 大量表單、時間軸、狀態整合後維護成本增加 | 用於第一個可行性原型 |
| Nuxt／Next／SvelteKit 全端 | 路由與伺服器能力完整 | 本期沒有 SSR、API 或帳號需求 | 不引入伺服器運行需求 |
| Flutter／React Native／Capacitor | 可包裝行動應用 | 仍需原生媒體實作；包 WebView 不會自動修復瀏覽器限制 | 不作第一步；iOS gate 失敗才比較 |
| SwiftUI + AVFoundation | 直接控制 iOS 相機、音訊、時間線與合成 | 第二套 UI／資料儲存、簽章及發佈成本 | iOS 備援首選，必須先有失敗證據 |

參考官方文件：[Svelte](https://svelte.dev/docs/svelte/overview)、[Vue](https://vuejs.org/guide/introduction.html)、[React](https://react.dev/learn)、[Vite](https://vite.dev/guide/)、[AVFoundation](https://developer.apple.com/av-foundation/)。版本、授權與依賴樹在建骨架時重新確認並鎖定，本文不指定未驗證的最新版本。

## 3. 模組邊界

不先建立 monorepo、通用外掛市場或抽象同步引擎。以下是未來檔案分工建議，現在不存在：

| 模組 | 責任 | 邊界 |
| --- | --- | --- |
| domain | 時間區間、標記、take 與比較配方驗證 | 不依賴 UI、DOM 或雲端 |
| media | 載入／seek、鏡像、速度、A–B、相機錄影與匯出 | 一個媒體資源由一個 owner 清理 |
| storage | IndexedDB 交易、migration、媒體副本與分段寫入 | UI 不能自行繞過儲存流程 |
| transfer | JSON 匯入／匯出、媒體重新連結、衝突副本 | 外部資料視為不可信，不執行 HTML |
| ui | 影片庫、練習、錄影、比較、資料管理 | 不把播放時間每一影格寫進全域 store |
| capability | 能力偵測與實測支援表 | API 存在不等於整條流程成功 |

只在實際出現第二個平台實作時抽 adapter。跨平台共同契約是資料交換格式與驗收範例，第一版不強求 Swift 與 TypeScript 共用執行碼。

## 4. 本機儲存與恢復

筆記與索引進 IndexedDB，Dexie 減少交易及 migration 樣板；不啟用 Dexie Cloud。示範原片預設是當次選取的 File，object URL 只在當次生命週期存在，不能當永久路徑存起來。重開後透過重新選檔連回筆記。

「保存離線影片副本」採明確選擇；初期試驗 200 MiB 以下單檔，這是待實測的產品護欄，不是瀏覽器保證容量。較大原片可繼續用重新選檔模式。錄影的 chunks 需逐步落盤並保留順序／MIME；最終完成前不宣稱可播放，殘留 chunks 不一定能單獨解碼。

先比較 IndexedDB Blob 與 OPFS 的真機可靠性，再固定媒體後端；筆記永遠不與大型媒體寫入綁在同一個長交易。寫入 staging → 成功關閉／檢查 → 更新 metadata 為 ready；中斷留下 failed／recoverable 狀態，下次提供重試或清理選項，不自動刪原片。

`navigator.storage.estimate()` 只供估計，`persist()` 可能未獲准。即使獲准，使用者清除網站資料仍會刪資料；備份是必需功能。多分頁以 revision 檢查防止覆寫，migration 遇到舊分頁時提示關閉；不做 last-write-wins 靜默覆蓋。來源：[Storage API](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)、[persist](https://developer.mozilla.org/en-US/docs/Web/API/StorageManager/persist)、[Dexie](https://dexie.org/docs)。

### P1 分享：檔案交換，不新增服務

2026-10-27 決策：[#18](https://github.com/sunpochin/dance-stamp/issues/18) 第一版只在 `transfer` 邊界做選定筆記檔匯出／匯入與媒體重新連結。沿用 [DATA_FORMAT.md](docs/DATA_FORMAT.md#6-分享格式p1) 的 `kind=share`、欄位篩選、ID 關聯與影片分離規則，不新增雲端網址欄位或憑證儲存。

使用者在 App 外自行使用 Google Drive、Dropbox、iCloud Drive 或 AirDrop 傳檔。下載／選檔匯入為基線；系統分享僅作能力偵測後的選用入口，取消或失敗保留原資料。App 無法確認外部傳送結果，不把匯出或系統分享回傳當成「已送達」。接收者先取得檔案，再人工確認影片配對；不把雲端分享頁當可直接播放的媒體來源。

選擇此方案是為了讓核心功能不依賴供應商帳號、免費配額或後端維運。#18 排除自建影片儲存／上傳中繼、供應商 API／OAuth 直連、自動同步及大型 ZIP 打包；前者增加憑證、權限與服務維護，後者增加手機記憶體壓力。2026-11-02 新需求另由 [#209 Web 雲端提案](docs/CLOUD_SYNC_SHARING.md) 規劃可選直連，不擴張 #18 的既有驗收，也不宣稱已通過裝置驗收。

## 5. 播放與相機

### 既有影片入口（2026-10-28 桌面實作，#10／#11）

「比較已有影片」接受老師課後原片與自己的練習原片，無須呼叫相機／麥克風。復用既有選片驗證、take／recipe、共同時間線及 VS 合成；不建立第二個剪輯器。首頁與老師片頁提供明確入口，取代只靠「載入自拍測片」發現功能的用法。外部原片預設 session-only，保存副本須明確操作，不能沿用相機錄影流程而暗中複製檔案。

老師 A–B、自己的起點 C 及固定 r 使用 [RECORD_COMPARE.md](docs/RECORD_COMPARE.md) 的同一映射，C 初始化 offset，不另增第二份起點欄位。新配對預設原速；使用者確認慢速跟跳才選既有固定比例，不把兩段片長比當成速度。資料關聯、舊 v1 相容與更換配方規則見 [DATA_FORMAT.md](docs/DATA_FORMAT.md)。桌面 runtime 已接入，交換格式維持 v1；實測範圍見[既有影片證據](docs/evidence/existing-comparison.md)。

排除強迫重新錄影、要求外部裁片／拼片、雲端上傳轉碼與自動 AI 對拍：使用者已有兩片，應可本機選取和手動對齊；原片保持不變，也不引入額外服務。#10 的外部影片入口依賴 #5／#6，可先於相機流程驗收；#9 僅是工具內錄影接入的依賴，整體 P0 仍保留兩條路徑的驗收。

2026-10-28 桌面實作：正式入口及兩側起點按鈕共用既有原生播放器。外部 File 只存本次頁面的 asset→File 對照，metadata 直接建立 ready take；只有明確按保存才使用既有原子 metadata／Blob 交易。候選影片實播及 metadata 寫入成功後才釋放舊 URL，quota、revision 衝突、取消與壞檔均回復舊片。

改動 A／B 或固定比例時另建 take／recipe，共用同一原片 asset；offset／鏡像只提高 recipe revision，舊輸出仍可下載並標明設定差異。輸出辨識包含兩側媒體身分，避免同時長的新片被誤認為上一組輸出。重新連結先載入保存的配方，再讓使用者預覽原片、明確確認；既有 v1 JSON 不加欄位、不改版本。

比較設定保存採同一佇列，避免失焦保存吞掉按鈕點擊或 revision 互撞；佇列等待只保證前件結束，單次 quota／revision／seek 失敗由該件獨立回報。拒絕讓 rejected Promise 永久阻擋整個操作入口，因為使用者必須能在不重載、不丟失 session File 的情況下備份與下載原片。預覽／匯出仍各自重新保存目前配方，實際失敗照常顯示，不繞過原子交易或 revision 保護。

共同預覽可一起暫停，再拖動時間線與繼續；合成固定從交集起點開始。自己片強制靜音，老師無音軌時輸出無聲；音軌資訊無法偵測的瀏覽器顯示條件式說明，不用尚未解碼的 0 bytes 冒充「沒有音軌」。沒有新增框架、雲端服務或 runtime 依賴。驗收工具使用二進位影格碼與不同頻率合成聲源，從下載檔獨立解碼，而非把 JS drift 當作成檔同步證據。

兩側使用 `requestVideoFrameCallback` 持續消費真正的影格更新；rAF 保持共同時鐘及 30fps 繪製節奏，缺少影格 callback 時保留 rAF 路徑。Chrome 的合成採 `captureStream(0)`，繪製後呼叫 `requestFrame()`；缺少該能力時先停止初始串流，再退回自動 30fps。停止、取消及失敗都清掉兩側 callback 與輸出 tracks。依據 [影片影格通知](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)與[手動擷取](https://developer.mozilla.org/en-US/docs/Web/API/CanvasCaptureMediaStreamTrack/requestFrame)的原生能力，偵測不能代替成檔驗證。

測試曾在慢速素材留下約 267ms 舊畫面，但 JS 繪製間隔仍約 20ms；僅改手動擷取或 CPU 畫布都未消除。讓比較持續接收兩側真正影格更新後，針對性實測才通過。故不把播放時間、編碼 fps 或 JS drift 當作 G2／G3；驗收仍獨立讀回下載檔的影格碼及音軌，門檻沒有放寬。

#11 補充驗證沿用同一匯出流程，直接注入格式啟動／編碼／新檔讀回失敗及取消，核對上一支成功 VS、兩側原片與配方仍可用，再同頁重試原生 WebM。以短橫／直式邊界素材逐格獨立解碼檢查 contain、鏡像與單一老師聲源，不另建編碼器、雲端轉碼或產品內自動故障測試。這份靜態色條證據只補失敗與成檔內容，不替代 G2／G3 長片矩陣；版本與結果見 [#11 匯出證據](docs/evidence/issue-11-export-failure.md)。

### 共用播放與相機規則

- #89：影片庫的「選擇硬碟影片」同步開啟既有示範選檔欄位，沿用相同解碼、失敗回滾與人工重連確認；不新增第二份載入狀態。三個影片欄位一律使用 `.mov,.mp4,.m4v,.webm,.mkv,video/*`，避免系統僅憑 MIME 分類排除原片。筆記匯入明確標為 JSON，保留 `.json,application/json`。排除把影片交給 JSON parser、取消格式檢查或另建上傳／轉碼流程；可選取不代表該裝置能解碼所有 codec。
- 同票的介面釐清：區塊改名「影片與練習筆記」，日常先選片或開啟舊筆記；備份／分享／刪除收進原生 `details`，v1／v2 說明再收進進階項目。影片保存清單保持獨立，備份與匯入後仍可自動展開。排除完整影片＋筆記打包或改資料格式，因本次問題是用途與入口混淆。
- `input type=file` 為跨瀏覽器基線；`showOpenFilePicker` 是能力偵測後的選用增強，不能成為 iPhone 的必要入口。[File API](https://developer.mozilla.org/en-US/docs/Web/API/File_API)、[picker 支援限制](https://developer.mozilla.org/en-US/docs/Web/API/Window/showOpenFilePicker)。
- 以 `loadedmetadata`／`seeked`／播放結果決定狀態；副檔名、MIME 和 `canPlayType()` 只能提示，不保證實際解碼。HEVC、旋轉、HDR、可變影格率均要真片驗證。
- A–B 優先使用 `requestVideoFrameCallback` 觀察顯示時間，fallback 用前景動畫迴圈及媒體事件；seek 有 in-flight 鎖，離開頁面清除 callback。背景暫停，恢復前重新定位。它不是逐格精準／無縫音訊循環保證。[rVFC](https://developer.mozilla.org/en-US/docs/Web/API/HTMLVideoElement/requestVideoFrameCallback)。
- 只鏡像影片／輸出圖層，不翻轉控制文字；預設 `preservesPitch`，不支援則顯示限制。[音高](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/preservesPitch)。
- 相機只在使用者進入錄影流程後請求；預設不開麥克風。停止、取消、離頁都釋放 track；中斷停止錄影並嘗試保存已完成部分。
- 同時播放／相機／音訊與匯出細節以 [RECORD_COMPARE.md](docs/RECORD_COMPARE.md) 為準。

### 練習片段預設完整影片（#161）

新選示範與重新開啟影片筆記時，A 為 0、B 為影片 metadata 的完整毫秒長度換算成秒；未載入影片時結束欄留空。移除這兩個入口的 15 秒預設，不新增設定或另一份片段狀態。手動 A／B、標記跳轉及既有 take 配方仍沿原入口還原，不改寫保存資料。

完整影片可直接循環練習；比較、錄影與匯出的原 60 秒護欄仍適用，長片需先手動縮短再建立比較或錄影。排除把預設改成 60 秒：那仍會把使用者想練的整支影片截短；也不因預設範圍放寬媒體品質與錄影限制。

### 比較播放入口分區（#166 後續）

左右比較和疊影比較各有一個獨立區塊，在想看的區塊按「播放左右比較」或「播放疊影比較」，不再從同一顆模糊的播放鍵找畫面。可調並排放在左右區，原並排仍預設展開；共同時間線、起點及「一起暫停」沿用同一組，不會多出聲音或另一套進度。

兩個具名 sibling section 各自放播放鍵與對應 canvas，`aria-controls` 指向該區畫面。兩鍵共用既有 operation／timeline，只以入口名稱標示目前播放；保留同一對解碼來源及更新中的比較畫面。播放鍵移出 compare fieldset 後，改由 updateOverlayControls 明確承接 fieldset、有效比較／匯出區間與保存未確認的停用條件，忙碌時兩鍵一起鎖定，結束後恢復原觸發鍵焦點。簡化介面的缺片隱藏規則同時涵蓋兩個 section。

排除兩套播放器、音訊或獨立操作鎖，也不新增重複暫停鍵；這次解決入口與畫面混在同區的問題，沿用原時間、同步與匯出規則。瀏覽器回歸從兩個實際入口驗鍵盤播放、狀態、忙碌封鎖、共用暫停與資料保留，原生 Safari／真機未驗證。

### #166 額外的可調並排試看

原並排下方另放一個試看框，像把左右兩張照片各自放大、移近中間，方便把人物調到相近大小。左右各有大小、左右與上下滑桿，一鍵重設回原並排畫面。超出自己半邊的畫面會被遮住；先用來比較觀看效果，原並排、疊影與下載結果仍使用原設定。

沿用兩個已解碼 video 與共同播放／定位時鐘，新增獨立 1280×720 canvas；沒有新增播放器、音訊節點、影格迴圈或依賴。從疊影抽出 `drawVideoLayer`，維持其原混色／鏡像結果，讓兩種試看共用 contain、局部縮放、螢幕座標平移與 try/finally 還原。可調並排每側先 clip 到 640×672、下移標籤區 48px，然後等比繪圖；初始水平 anchor 分別為 1／0，與原並排朝中線靠齊一致。縮放繞原 contain 圖片中心，大小 25–400%；X／Y 為各自半框寬／高的 −200–200%，不因鏡像或放大反轉／倍增移動量。

設定只留本頁，與疊影六值獨立，不寫 recipe、備份或輸出外觀。沿已提交來源 URL 組合重設兩組空間控制；壞檔或取消還原同一來源時保留。缺片／非法區間隱藏試看並停用控制；共同預覽中可調整，匯出／保存期間鎖定。共同 draw 只在更新預覽時繪此框，逐幀合成不額外繪製。

排除 CSS 縮放整個比較框（兩側會一起變）、新建兩個 video（增加解碼與同步負擔）、讓左右層跨中線互蓋，以及直接改原片或新增匯出格式。此版刻意先讓使用者同頁看原並排、可調並排及疊影的差異；實際動作判讀是否更好仍需使用者試看，原生 Safari／真機與完整媒體門檻另記。
同步 #164 時保留整段影片的練習預設與可先編輯的範圍欄位；可調試看仍沿原比較護欄，長片先選短段再建立比較，不放寬錄影或匯出限制。
同步 #167 時，三種畫面沿用同一人物跟隨來源裁切，再套各自的手動對齊；不另算追蹤，也不把試看位置寫入跟隨或匯出設定。回歸以真正模型完成雙側分析與鏡像後，比對可調並排預設和原並排的像素，避免整合時只保留其中一種功能。

## 6. 離線、發佈與安全

### #157 新版提示與同意後立即更新

有新版時，畫面角落會自動出現提示與「立即更新」，捲到頁尾也看得到。先保存筆記、原片與輸出，按下按鈕才同意重新載入；不按就繼續用目前版本。播放／相機、錄影、匯出、保存及未完成編輯會先擋住，提醒完成或取消。其他本站分頁也須先保存並關閉，避免一頁同意卻打斷另一頁；只有目前這頁時不必關頁重開。已存筆記／影片保留，僅留在當頁的原片須重新選取，提示會事先說明。

沿用自動檢查、完整 manifest 驗證與 waiting 候選。提示使用非阻塞 `role="alert"`，不使用會暫停頁面事件的 `window.alert`／自動 modal；不按鈕就不發啟用訊息。離頁與更新共用草稿檢查，另保護保存佇列、播放及相機；按下後暫時將本頁設為 inert，避免檢查他頁期間又開始操作。候選 worker 收到明確 `ACTIVATE_UPDATE`，以 `clients.matchAll({type:'window', includeUncontrolled:true})` 確認唯一 client 就是發起頁，才執行 `skipWaiting`。本頁只在該候選真正成為 controller 後 reload；首次尚未受控制的頁面則等候選真正 activated。拒絕、例外或十秒內未完成均解除互動封鎖並提供重試。安裝仍不自動 skipWaiting，不 claim，不清 IndexedDB 或媒體；原本全部關頁後啟用仍可用。

排除自動重載、同意一頁便重載全部分頁，以及只呼叫 reload 卻仍被舊 worker 控制的做法。多頁自動協調會增加跨頁鎖與草稿保存協定，本次採保守拒絕；這不是 JavaScript 模組熱替換，而是同意後完整換版。已開著的舊程式不會憑空長出此按鈕，首次須正常換到含此功能的版本。瀏覽器回歸涵蓋草稿、多頁拒絕、真實 waiting／controllerchange、單頁點按換版、完整筆記及無關 cache 保留；原生 Safari／手機與實體媒體品質未在此改動中驗證。

PR #92 後續同步 #95／#102 主線時，瀏覽器回歸沿用新版「選擇示範影片」欄位與收合工具操作，只將固定預覽入口保留在 4174；不能為解衝突恢復舊欄位名稱或退回 4173。主線新增的介面、透明疊影與覆蓋率檢查均保留，整合結果重新驗證，不沿用舊 head 的通過紀錄。

2026-10-30 PR #92 與主線整合：開發與下載包預設固定 4174，保留 #94 的 `--watch` 判斷及命令列優先、環境參數其次的順序。不能恢復只讀 `process.argv[2]` 的舊寫法，因開發入口會先傳 `--watch`，導致連接埠無效。Cloudflare 沿用主線已審查的靜態建置及 `previews` 設定，排除另建部署入口或把本機即時更新工具帶入雲端產物。

#94 本機即時更新：`bun run dev` 明確啟用 loopback 的 `--watch` 主機，沿用原建置並監看 `web`／必要建置檔；同一時間只跑一份建置，成功後才公布新版本。開發腳本每秒只讀版本，閒置自動重載；有輸入、原片／串流、輸出或忙碌操作時保留工作，改由保存後的按鈕重載。失敗不換版本，保留上一個成功頁面。

開發 HTML 才注入外部腳本與標記；`offline.js` 只在 loopback 且有該標記時跳過正式 SW。原 SW 等舊頁結束後由開發替身自行 unregister，不 skipWaiting、不清 cache／IndexedDB；因此已有離線頁第一次切到開發模式須關閉再開。下載包、Cloudflare 與一般 `serve-web.ts` 沒有開發路由，離線驗收仍用一般主機。排除額外框架／WebSocket 依賴及熱替換媒體全域狀態，以免丟失只在本次頁面存在的 File；整合回歸以自有原始碼副本實際改檔，驗證草稿／原片保留與失敗恢復。

2026-10-30 PR #90 預覽修正：`wrangler.jsonc` 明確指定先執行既有 `bun run build`，再上傳 `dist/web`，沿用已存在 Worker 的相容日期。未宣告入口時 `versions upload --dry-run` 會直接失敗，而 `deploy` 自動偵測可能把 `web` 當成靜態目錄，漏掉 SW manifest、授權與 `_headers`。排除依賴自動偵測、把整個 repo 當 assets、新增 Worker 後端或雲端媒體服務；此設定只提供靜態資源入口，正式版本切換仍需另行授權。PR 測試使用既有 version URL，與正式站分開驗證。

同票補充：使用者提供的建置日誌確認 Cloudflare 自動流程實際使用 `npx wrangler preview`（Wrangler 4.156.0），建置已成功，失敗點是缺少 `previews` 區塊；因此加入空的 `previews`，讓預覽繼承頂層 assets／相容設定，不改 dashboard 或正式 deploy 命令。手動 `versions upload` 成功不能代替自動 Preview 流程成功，兩者結果分開核對。

靜態檔可由免費主機或使用者自己的本機 HTTP server 提供，沒有必需後端。PWA 只 precache 應用資源，不把私人影片放公開 cache URL；未載入過的網站不能第一次離線啟動。使用 HTTPS 或受信任 localhost，不能只叫使用者雙擊 HTML 就保證相機／離線能力。

更新採「有新版 → 保存工作 → 使用者重新載入」。禁止錄影／匯出中強制切換 service worker；破壞性 migration 需先備份，不把 app 檔回滾當成資料可自動回滾。[Service Worker](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers)。

GitHub Pages 可當免費靜態候選，但有容量／流量／使用政策限制，不能用來放私人練舞影片。`sunpochin.github.io/dance-stamp/` 與同網域其他 repo 頁面共用 origin；不同路徑與 DB 名稱不是安全隔離。發佈前須盤點同 origin 信任邊界；有不受信任內容時改用可免費取得的獨立站點 origin，或保留專用 localhost 入口，不直接宣稱安全上線。[Pages 限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)。

使用純文字筆記、匯入大小／數量限制、CSP 與依賴鎖檔；不自動讀取筆記中的遠端 URL。禁止第三方追蹤、遠端字型與媒體分析 SDK。診斷匯出必須預覽並移除檔名／影片／筆記正文。

## 7. 排除的替代方案

| 方案 | 本期不採用原因 | 何時重評 |
| --- | --- | --- |
| Supabase Auth／雲端 DB／RLS | 本機單人資料不需帳號與服務維運 | 使用者另行要求自架協作 |
| Cloudflare Stream 等託管轉碼 | 無法承諾影片用量成長仍零費用 | 不在本路線圖 |
| 免費雲端配額拼湊／自建影片儲存 | 免費方案會變，不能當免費永續的核心；#18 改由使用者自行傳檔 | 不作核心依賴 |
| Google Drive／Dropbox／iCloud 的 API、OAuth 直連及同步 | 檔案匯出／匯入已滿足第一版分享，不增加憑證與權限維護 | 使用者另行要求並核准規劃；不阻擋 #18 |
| FFmpeg.wasm 全量轉碼所有影片 | 手機 CPU／記憶體／耗電與等待時間大 | 只有明確短片格式缺口、授權相容且實測通過 |
| 即時直接把 VS 烘焙進唯一錄影 | 錄完無法校正兩側偏移，失敗即失去素材 | 可作選用快速路徑，不能取代原始 take 保存 |
| WebCodecs 自寫完整剪輯器 | 解碼、編碼、封裝、背壓與跨裝置支援成本高 | 即時匯出已證明不足且本機替代可行 |
| 自動姿態評分／AI 對拍 | 不解決第一版找片、錄影、比較問題 | 核心驗收後獨立研究 |

FFmpeg.wasm 官方也指出與原生效能差距、多執行緒資源需求及組件授權差異；不能因「不收 API 費」就當成沒有成本。[官方 FAQ](https://ffmpegwasm.netlify.app/docs/faq/)。

## 8. 品質門檻與文件維護

2026-10-30（#99）：新增 `bun run test:coverage`，沿用指定 Bun 1.4.4、`--isolate` 與明確 `./tests/unit`，產出文字及 LCOV，CI 另跑同一入口。未加入套件、忽略低覆蓋率檔案或修改產品 runtime。補測離線能力／更新、提示音排程與清理、媒體載入／錯誤、審查證據及 shell／Git 目的地判斷。Bun 只統計已載入模組，子程序、VM 與未載入的瀏覽器程式不會自動合併；因此排除以 Bun 的 All files 宣稱整個 App 已達 90%，也不套每檔 90% 門檻冒充整體門檻。基準、結果與剩餘範圍見 [#99 覆蓋率證據](docs/evidence/issue-99-unit-coverage.md)。

2026-10-30（#103）：新增獨立 `test:coverage:app`，從 `web/*.js` 列出完整分母，以相同 Istanbul 插樁合併單元 import、storage／SW 的 VM 及隔離 Chromium 計數。未執行檔案保留零分，逐一加總行數／函式／分支；拒絕來源 SHA、位置表或計數格式不符的收據。beforeunload／pagehide 收集頁內重載前的計數，並以實際重載後的新零計數驗證舊執行資料未被覆蓋。沿用既有瀏覽器案例、IndexedDB／快取與合成素材，補錄影完成、儲存邊界、WebKit 條件分支及最新疊影／選片流程。量測主機只提供插樁測試資源，SW manifest 對應其真正 bytes；不改產品 Web、正式建置、資料格式或支援門檻。只加開發依賴，排除將 Bun、V8 與 VM 的不同分母百分比直接相加，也不以忽略低分檔或改寫防護追求 100%。本機與 CI 走同一入口，完整公式、可重跑命令、原生驗收限制與未覆蓋項目見 [全 App 證據](docs/evidence/issue-103-app-coverage.md)。

2026-10-31（#112）：像把各自測好的零件裝在同一台機器再試一次，開發者執行 `bun run test:coverage:app`，會在同一候選核對疊影大小／位置與自動更新是否一起正常。完整矩陣加入既有 `comparison-overlay-layout` 與 `offline-multi-tab`，共 37 項；後者用真正 worker 安裝／等待與兩個舊頁保留草稿的行為驗證更新，不用假 waiting 事件。插樁主機只在該案例開放版本切換，下一項前復原，manifest 仍核對真正提供的資源；不改產品主機或發布規則。另補 schema 建立失敗／未知升版的事件單元回歸，確認原始錯誤不被後續 AbortError 蓋掉，失敗連線可重試且原資料仍在；此單元模型不代替原生交易回滾。排除只加總四張 PR 舊數字、把未插樁版號語法硬套到插樁產物，以及為補百分比移除防護的方案。來源與同版結果見 [整合證據](docs/evidence/issue-112-backlog-integration.md)。

同輪 #113 的打包測試隔離修正：在測試小倉庫工作，就不應拿著外層倉庫的「地址與暫存清單」。Git hook 會匯出本機 Git 環境，單用 `cwd`／`git -C` 不足；測試使用 `git rev-parse --local-env-vars` 的原生清單，只為測試子程序移除這些變數。用自己的外層倉庫與已暫存 sentinel 驗證 config／index bytes 不變，保留原完整 CLI 的負向輸出與正常封裝斷言。排除硬編碼少數變數、全域清空開發者環境，以及跳過 hook；產品打包入口與原暫存檢查仍保留外層正常環境。

2026-10-31（#103，VS 分享續補）：分享像把已做好的影片交給郵差；按取消或郵差拒收時，桌上的原片與筆記仍須保留，能另存、也能再試。新增 `vs-share` 回歸，先真正合成及下載三秒 VS，再核對分享 File 的 SHA-256／大小／容器名稱、當下點按資格、不支援時的下載後備，以及取消／拒絕後的完整筆記與三個播放器來源 URL。最後再下載核對同份檔案，避免只相信提示文字。只在測試替換 canShare／share，不打開實際 OS 寄件或宣稱對方收到；原產品不變。完整矩陣 37→38，排除用筆記 JSON 分享測試代替 VS 分支，及為測試 Blob 讀回放寬 CSP；基準一律走產品的真正下載。來源、結果與未驗項見 [VS 分享證據](docs/evidence/issue-103-vs-share.md)。

同票續補保存與刪除：影片做完卻存不進去時，仍須能拿走新片和原片；刪掉目前 VS，則應收起控制、讓舊網址失效，並可用保留的原片重做。完整入口復用既有 `vs-save-tail` 四個原生交易案例，補 `vs-live-delete` 的取消／原生 abort／只刪目前 VS／重新成檔，以及 `storage-startup-failure` 的真正 VersionError、未知欄位與完整 bytes 重開保全，38→44 項。保存尾段的缺通知仍是明示注入，coverage 呼叫只復用瀏覽器案例；原獨立 runner 的分析與離站播放另驗，不互相代替。備份按鈕移入收合工具後，既有案例先走真正的展開步驟；排除改產品 CSP、強求隱藏連結移除 href、為錯誤期望停用整個選片區，或新增清庫／降版機制。

同票補原生邊界，44→46 項：相機被瀏覽器拒絕，也不能弄丟舊片；解除限制後應能再開啟並停止。`camera-policy-denial` 只在隔離回應加入 Permissions-Policy，讓真正的 getUserMedia 回報 NotAllowedError，核對兩次拒絕、重開後的完整 metadata／影片指紋、原生合成相機重試與 tracks 釋放。SW 在該測試 context 停用，避免快取舊標頭混淆權限恢復；產品的 SW 與權限設定不變。`practice-natural-end` 讓既有短合成影片自然播完兩輪，觀察 trusted ended、回到 A 實播、單一影格 callback 與停止後無晚到重啟；以 capture 事件先讀尾端，因產品 handler 隨即開始回捲。排除手動派送 ended、替 API 製造拒絕或修改播放時鐘來取得通過。這些是隔離 Chrome 的產品流程證據，不能代替 Safari、硬體權限視窗、真人聽感或手機驗收。

同票接回錄影保全，46→47 項：錄到一半突然停下，也要拿得到未完成原片；只有刪掉對應的錄影或整份筆記，才撤銷那個救援連結。完整入口復用既有 `capture-integrity` 的 prepare／原生 early-stop／真短 bytes 注入／15秒同頁重試／取消與無關刪除／對應刪除各階段，逐份核對真正下載與頁內 Blob 完整指紋。只明確傳入已在量測清單的合成示範與無聲練習片，獨立媒體入口仍沿用原預設；不另建測試副本、不改播放器時鐘或產品完整性護欄。短 bytes 來自本輪早停的真正成檔，注入仍明示，不把這份受控故障回歸當成自然平台截斷、Safari或G1–G7證據。

同票補預覽等待取消，47→48 項：相機已送來畫面但程式仍在等通知時，按停止必須關相機、恢復舊自拍，舊VS仍能下載。`camera-preview-cancel` 只明示攔住真正的loadeddata通知，原生play承諾、串流、時鐘都不替換；以真正按鈕取消、同頁正常重試，核對所有tracks結束、完整library／revision／媒體指紋與來源URL相等，再真正下載舊VS核對完整bytes。這是受控通知故障，不能當作自然相機或Safari卡住重現。既有`practice-natural-end`另補真正seek後以Enter按「當下設為A／B」，核對三位小數播放位置與筆記不變，再保留原兩次自然ended及停止門檻。沒有改產品錯誤處理或為覆蓋率放寬控制。

2026-10-31（#103，操作外錯誤恢復）：以三條獨立 context 補一般播放的原生 error、既有 AudioContext 恢復拒絕與真正 ended 後重啟拒絕。前置先經公開 UI 保存原片／筆記、真正合成 VS，等 A/B 配方保存與定位後才固定保全基準；失敗後核對停止、零影格訂閱、整輪等待無晚到重啟、同頁公開入口重試、所有 Blob 指紋及實際舊 VS 下載，再重載讀回。原生壞內容拒絕與兩個明示的單次 API 拒絕分開記錄，不用直接呼叫 handler 或改門檻碰行數。完整輪重現原生 error 已先將播放器設為 paused、沒有 pause 事件，音訊 context 卻仍 running。只在共用 stop() 對閒置 running context 明確 suspend；active 成檔保全仍由原 operation 收尾，不借用停止提早截斷，也不重建一次性音訊來源節點。修正版依新來源重算分母，完整結果與剩餘未覆蓋項見 [一般播放錯誤證據](docs/evidence/issue-103-native-errors.md)。runner 只將同一把原子 QA 鎖提前到耗時單元前置前，避免準備完才與另一輪搶跑；仍只釋放自有 nonce。

2026-10-31（#103，動作草稿離頁）：還沒寫完就離開時，瀏覽器問是否離開；選取消後，草稿與已存內容都要留下。完整入口接回既有 `move-draft` 的真正導航／原生 beforeunload 提示拒絕／verify-navigation 回查，先等導覽取消收尾，再比較同頁表單與完整 library。沿用原 quota、另一分頁衝突及明確保存／取消，不另寫重複流程或手動派發離頁事件；來源、計數與限制見 [原生草稿離頁證據](docs/evidence/issue-103-native-draft-unload.md)。

2026-10-31（#103，保存中停止）：按「停止」後，已存筆記與影片要留下，同樣的操作還能再試。完整量測直接讀取既有 `metadataStopCases` 清單並呼叫原 `metadata-stop` 函式，51→61 條；與 VS 保存尾段共用合成素材、硬體禁用及收據邊界，兩種原生交易契約各自斷言。九條操作取消自己的 metadata 交易；等待比較佇列時，停止新操作不能中止先前獨立交易。延長真正交易只用原生 get 等待，不偽造 abort／complete；保留完整資料、Blob bytes、實際下載、同輸入重試與重載回查。排除另抄案例清單或新增同義測試，產品與品質門檻不變；來源、完整量測及網站外重播見 [保存停止證據](docs/evidence/issue-103-metadata-stop.md)。

2026-10-31（#103，搜尋課程開啟）：找到課程後，直接按「開啟課程」就該看到那堂筆記；離線有副本仍能讀片，只有JSON時仍能讀筆記並明示缺片。既有 `moves` 回歸只驗搜尋數量與動作片段／比較歷史入口，本次沿原兩堂課與原context補真正課程按鈕，核對課程ID、標題／分類、已解碼副本或缺片狀態，以及完整metadata保全；不直接呼叫handler或另建一份搜尋流程。新增單一老師篩選在回查後清回原條件，保留後段跨課程解除關聯／刪除的既有驗證。原產品不變；精確來源、初輪測試控制問題與結果見 [課程搜尋開啟證據](docs/evidence/issue-103-course-search-open.md)。

2026-10-31（#103，鍵盤選檔時序）：鍵盤選片偶發逾時時，要知道哪一步的訊號沒到，才能選對修正位置。沿用 #118 固定候選的捕獲／冒泡與操作階段紀錄，再由完整量測旁聽原driver既有CDP session的攔截命令、回覆、按鍵與原生選檔事件；成功／失敗都保存，不提早訂閱filechooser或插入等待。觀察器回傳同一Promise並在finally移除，不送額外攔截命令、不改產品／原十五秒期限或功能斷言。固定Playwright1.64.1的私有入口只限測試層；升版須重驗，缺入口明確失敗，不當作已觀測。取捨、控制失敗及Linux未知根因見 [原生時序證據](docs/evidence/issue-103-keyboard-protocol.md)。

2026-10-31（#103，恢復影格守門）：中斷片段重開時，要真正看到影格才換片；按停止不能因遲到通知偷偷保存。完整入口61→62，直接呼叫原 `recoveryFrameGuard`，保留原Stop／缺能力／播放拒絕、鎖、完整資料／chunks、舊URL與同輸入重試斷言。原65秒逐幀合成來源新增reference-only準備選項，僅省略未使用的相機大檔及設定；原4秒切片、原獨立入口預設來源不變，完整量測明示讀自己的相同來源副本。補真正基準VS下載並逐byte比對原生保存，供網站外重播。排除另抄守門流程或另換素材，產品與G1–G7門檻不變；來源與原生／注入界線見 [恢復守門整合證據](docs/evidence/issue-103-recovery-frame-coverage.md)。

2026-10-31（#103，匯出暖機停止）：準備匯出八拍時按停止，上次的片與筆記要留下，同頁再試仍能下載。完整預設62→63，將原 `export-ready.js` 加在既有62條之後；案例、素材、期限及斷言不變。沿原生影格暫緩交付驗真正Stop、未啟動編碼、影格等待清空；放行後真正成檔下載，準備／正式播放各一次明示拒絕仍保留舊輸出與metadata，tracks結束、兩側停止。排除另抄暖機流程、縮短素材或改產品保護；原案例未量測的完整媒體bytes／timer／listener不冒稱已驗，與恢復片段取消分開。來源與結果見 [匯出準備整合證據](docs/evidence/issue-103-export-ready-coverage.md)。

2026-10-31（#103，恢復回歸共存）：離線回覆、清單讀取、未知原始檔救援與草稿離頁失敗後，仍要保留原片與筆記並能重試。逐byte採用#127原恢復案例與歷史證據，接到#128固定候選，原63條順序不動再加四條，完整63→67；原五秒期限、readonly交易abort、原生離頁與完整資料／下載斷言不變。影格守門名稱也以recovery開頭，先保留其原TS函式入口，再分流一般恢復mode；排除盲套前綴或另抄四條流程，避免原守門被誤路由。產品來源不變，各候選的原分母與證據仍各自歸屬；同候選量測與取捨見 [恢復共存證據](docs/evidence/issue-103-recovery-integration.md)。

2026-10-31（#103，選檔訂閱就緒）：測試工具先準備好接住選檔通知，再送可見按鈕的真正Enter。CI #220自然逾時與固定版原碼顯示，waitForEvent啟動訂閱後立即返回；server還要等原生攔截並登記事件。沿既有同程序診斷旁聽原client updateSubscription的同一Promise，完整入口等原RPC確認後才按鍵；準備仍包含在原15秒選檔等待內，不另送CDP命令、不新增固定延遲或假事件，舊呼叫可選不傳callback。排除只等CDPack或提早另訂閱掩蓋前置，產品、可見入口及原功能斷言不變；受控250ms對照與原始失敗見 [選檔就緒證據](docs/evidence/issue-103-keyboard-readiness.md)。

2026-10-31（#103，非空清單刪除待補片段）：同課程只刪正在補原片的一段，其他影片與筆記仍應能重開及匯出。原deletion回歸保留全部斷言，末尾追加同課程其他已存練習與非空筆記；經真正重載建立缺片狀態，再用穩定take ID刪目標，核對所有保留資料表陣列、原生完整媒體指紋、單次revision及清掉等待狀態，最後重開原片、匯出並下載VS逐byte比對。原素材與67條入口不變；排除另抄刪除流程或只比清單數量，產品不改，詳見 [待補片段刪除保全證據](docs/evidence/issue-103-pending-take-delete.md)。

2026-10-31（#103，恢復後暫存清理失敗）：原片已存好後，清理暫存失敗仍要能下載、重開及只刪這一段。沿原恢復影格守門與原4秒合成切片，原三條取消／拒絕與重試斷言全保留，末尾追加目標chunks-only原生交易abort；驗trusted AbortError、完整原片與全部舊資料／暫存保全、同profile重開不重複寫入、公開指定刪除後回到原資料。排除假Promise拒絕或直接呼叫clearChunks灌命中；產品與67條入口不變，細節見 [恢復清理保全證據](docs/evidence/issue-103-chunk-cleanup-recovery.md)。

2026-10-31（#103，第二次失敗保全）：錄影提早停止而狀態又存不進去時，先下載未完成原片，重開後由該段公開入口恢復；仍標中斷，不當作完整錄影。重新連結選了空檔、舊候選也無法恢復預覽時，離頁選擇留下仍保留未確認候選；也能先取消再選片實播確認，原筆記與 VS 保留。原 capture／relink 全部斷言之後才追加指定原生交易 abort、真正早停與舊候選解碼輸入故障，逐份比完整 metadata、媒體／chunks 指紋及真正下載、同 profile 重開與公開恢復。不以空 catch 呼叫、偽造事件、清庫或刪除護欄補數字；九份產品 JS 與完整入口不變。固定來源、外部已合併狀態與結果見 [第二次失敗證據](docs/evidence/issue-103-secondary-failures.md)。

建立程式時補型別檢查、lint、domain／migration／匯入測試與瀏覽器整合測試；相機與編碼必須另做真機。改架構須同步此文件並寫被排除方案；容易踩坑的時間映射、資源釋放、儲存順序在程式中用繁體中文說明原因。所有變更經新分支、檢查差異、單一任務提交並推送，不直接推 main。實際測試結果另記錄，不能靠文件存在宣告完成。

## 9. AI harness 與開發流程

#249 的 [AWM 漂移指引與固定 Spec Kit Lean 試用](docs/evidence/issue-249-spec-kit-lean.md)只調整 AWM 路徑的錯誤提示：回上游修正，再用升版 PR 採用已審版本；其他來源沿原適配規則。保留全部指紋與失敗護欄，未改固定副本、lock 或入口；局部工具試用沒有成為產品必要依賴。

**V1 非產品孤兒檔無損清理驗證（[#281](https://github.com/sunpochin/dance-stamp/issues/281)）**：像把教室旁邊沒人用的舊紙箱和實驗道具搬回歷史檔案館，同時把操作手冊裡還會用到的對照量尺留在原位；練舞教室本身（`web/`）跟所有安全門鎖（AI harness）一根螺絲都沒動，做出來的網頁檔案跟原本一模一樣大、連指紋都完全相同。

技術決策：為後續 Phase 0a（模型移出 Git）＋ Phase 1（瀏覽器測試表驅動整併）＋ Phase 2（`web/` 宣告式 UI 重構）做低風險前導驗證，在不碰 `web/`、AI harness 與 `package-web.ts` 33 份授權證據的前提下，以 `git rm` 移除 43 份零產品／零 CI／零 harness 相依的檔案（隔離 R&D 原型 `scripts/qa/ai-native/` 9 檔＋3 支單元測試＋1 份證據檔、23 支未被 `run-app.ts` 或活躍工具配對呼叫的 `tests/browser/` 單次探針、5 支無引用頂層 `scripts/` 檔，以及已結束的單一分支工作流 `keyboard-linux-controls.yml` 與其腳本；保留 `metronome-startup.ts`、`prepare-phone-preview.py`、`dev-reload.ts`、`make-beat-fixtures.ts`，並依獨立審查保留與現行活躍工具／手冊配對的 `launch-native-browser.ts`、`capture-background.js`、`check-media-analyzer.py`、`compare-follow-benchmarks.ts`、`make-storage-fixtures.ts` 與 `storage-size.js`，同時於 [MEDIA_PROBE.md](docs/MEDIA_PROBE.md) 標註封存提交）。取捨：被移除的隔離實驗與單次診斷腳本仍完整保存於 Git 歷史（commit `633d270`，可以 `git show 633d270:<path>` 單檔查閱或還原），未動主線產品與 AI harness；經 `bun run check`、`bun run package:web` 與 `bun run check:package` 驗證，`dist/web` 建置指紋維持位元級一致。

- [AI 協作憲法](AGENTS.md)：唯一規則來源；工具入口保持薄轉接。
- [開發工作流程](docs/agents/workflow.md)：issue → 獨立分支 → 本機檢查／真機證據 → PR；AI 開票的標題標示實際開票廠商與模型 → 明確核准後發布。
- [Harness 說明](docs/ai/HARNESS.md)：本 repo 自足的工具、方法、使用與相依邊界。
- [匯入清單](docs/ai/harness-import.json)：逐檔 Git blob、處理方式與 SHA-256。
- [證據範本](docs/agents/acceptance-template.md)：產品驗收依 commit／裝置留記錄。

2026-11-01（#177）決策：開發與維護只依本 repo 的追蹤內容。採用工具、完整必要相依、規則、skills、測試、文件與授權直接納入 Git；移除依賴本機來源副本的檢查入口。來源清單只核對公開且受 Git 追蹤的檔案、適配與指紋，歷史來源署名集中在 THIRD_PARTY_NOTICES.md；授權路徑改為中性的 `vendor/harness/`，下載包一併保留。

2026-11-01（#184）共用方法改採 [Agent Work Methods v0.1.0](docs/agents/work-methods.md)：像放一本完整手冊在 repo，工具只用相對書籤讀它。commit `938619f5472ff4475f702d51e2a466ab0cc63f60` 的 33 檔原樣納入 `vendor/agent-work-methods/`，[固定清單](docs/ai/work-methods-lock.json) 記錄發行包與逐檔 SHA-256。五個 `awm-*` 只存一份正文，root skills 與三個工具入口相對連結到同一份本地內容；一般檢查核對 bytes、Git 追蹤集合與實體目標，不需 Python、下載或外部 checkout。

原 [程式慣例](docs/agents/code-conventions.md)、[審查](docs/agents/review.md)、[Skill 安全](docs/agents/skill-security.md)、[介面檢查](docs/agents/ui-review.md) 改為產品補充；舊 skill 名稱保留薄接線，不再維護第二套通用正文。影片與資料保全、同步／音訊門檻、手機驗收、語言、分支／推送與發布授權仍由本產品規則決定。通用修改回來源發布，產品透過固定版本 PR 升級；刻意保留跨 repo 的完整副本來換取各自自足，排除會依賴外部狀態的跨 repo symlink、submodule、即時規則服務及自動更新。原 shell parser 與正常／負向回歸不變。

`bun run check` 驗證指紋、Git 追蹤內容、入口、文件、公開內容、工具／產品邏輯、TypeScript checkJs、Biome 與 Web 建置；不代替 G1–G7。以只含公開 Git 內容的乾淨副本執行安裝、check 與封裝，確認沒有靠原工作目錄的隱藏文件通過。CI 以 `.github/workflows/harness-ci.yml` 的實際設定為準，不新增遠端服務或部署步驟。

產品根授權與第三方 MIT／NOTICE 不變。公開掃描對未整理 vendor 參考採通用路徑防護，避免更名後繞過；來源副本即使仍在某位維護者本機也不是本 repo 的必要條件。PR 的 CI、獨立審查、合併後 main 與裝置驗收分開記錄。

## 10. 桌面 Web 預覽決策（#1）

2026-10-27 使用者明確要求先做 Web、暫不處理 iPhone。本次因此先交付桌面 Web 預覽，不以缺少 iPhone 阻擋可操作版本，也不宣告 #3 全平台 gate 或 #1 完成。

採原生 JavaScript ES modules 與 IndexedDB，無 runtime／npm 套件依賴；Bun 僅供本機建置與提供靜態資源。`web/` 分出時間邏輯、備份驗證、儲存、錄影工具與 UI，`bun run build` 驗證語法並產生 `dist/web/`。此次保留原生路徑以重用已走通的媒體程式；暫不導入 Svelte／Vite／Dexie，避免在尚未確認桌面流程前同時改動框架。原先框架比較仍作後續維護決策參考，後續 #4 接入 checkJs／lint，而不重寫已驗證的媒體層。

IndexedDB v1 分開 metadata、media、chunks。metadata 是有全庫 revision 的短交易快照；媒體 finalize 與對應索引同一交易，衝突或 quota 全部回滾。自拍錄影每次 dataavailable 依序落盤，未完成記錄保留工作狀態，恢復時先取得跨分頁鎖、組檔並讀回，成功才 ready；不因另一分頁開啟而自動判中斷。示範需明確點按才保存副本，object URL 永不寫入 DB。筆記輸出依 v1 白名單，不含媒體 bytes。衝突匯入目前拒絕整份且保留資料，另存衝突副本尚未實作，不能關閉 #12。

前景 canvas 即時合成保留來源音訊，重用單一 Web Audio source，閒置 suspend、離頁 close。一般示範播放與 A–B 循環會恢復既有 AudioContext，避免合成後練習無聲；暫停仍 suspend。換片前保護未保存的標記草稿，結束編輯時清除狀態，寫入另查影片歸屬；自拍替換只有新檔讀回成功才解除舊 take，讓失敗／取消後配方及輸出仍可保存。播放／取消／背景釋放相機與各次合成 tracks；新檔先用獨立 video 驗證，失敗不破壞先前成功輸出。完成的自拍與 VS 另存 IndexedDB；VS 中斷可從原片及配方重試，不以半成品冒充完成。

Service Worker 只快取已知靜態資源，cache 版本來自建置內容 SHA-256；不 skipWaiting、不強制重載、不快取使用者媒體。靜態入口限制固定資源及讀取方法，CSP 不允許外部資源，無部署、追蹤或外部服務。版本及限制見 [Web 說明](docs/WEB_PREVIEW.md)，驗收見 [Web 證據](docs/evidence/web-preview.md)。

## 11. #4 可重現靜態品質入口

固定 TypeScript 7.0.2（Apache-2.0）與 Biome 2.6.3（MIT OR Apache-2.0）為開發依賴，`bun.lock` 固定來源與完整性；產品仍沒有 runtime 套件。保留原生 ES modules，因既有媒體路徑可工作，為引入 Svelte／Vite 而重寫 UI 不能改善編碼能力。

`bun run typecheck` 檢查所有 Web JavaScript 的資料契約、DOM 對照與媒體型別，Service Worker 用獨立 WebWorker lib。啟用 strict 的空值及型別檢查；動態 callback 參數仍容許漸進式 JSDoc（noImplicitAny=false），沒有略過整份檔案。`bun run lint` 使用 Biome recommended、warning 也失敗；唯一局部說明是本機影片無自動字幕，以及 hidden 必須蓋過 display。

CI 已由主分支啟用，本次加 frozen lockfile／ignore-scripts 安裝，再執行同一 `bun run check`。建置產物帶根授權與第三方 notices，伺服器只提供白名單資源，不需金鑰、登入或伺服器 API。這是工程骨架驗收，不表示 #3 的實體媒體 gates 已通過；使用者先做桌面 Web 的決定保留。

**V3（Phase 1 試點）瀏覽器測試共用輔助與表驅動整併（[#281](https://github.com/sunpochin/dance-stamp/issues/281)）**：像把原本 6 位同學各自抄了整套工具箱的檢查表，改成先放一套共用工具盒（`helpers.js`），再合併成兩本清晰的總檢查冊（`backup-suite.js`、`comparison-resilience.js`）；實際用 Chrome 跑完全部 7 個情境，測到的程式碼覆蓋率一丁點都沒少，反而更好維護。

技術決策：將 6 支活躍瀏覽器回歸檔（`backup-{conflicts,recovery,keyboard}.js` 與 `comparison-{recovery,save-failure,capture-fallback}.js`，共 386 極端塞行／39,482 bytes）重構為共用 ESM 輔助模組 `tests/browser/helpers.js`（80 行）＋兩支模式化套件 `tests/browser/backup-suite.js`（198 行）與 `tests/browser/comparison-resilience.js`（143 行，三檔共 37,994 bytes，檔案數 6→3），並於 `tests/app-coverage/run-app.ts` 改以原生 `import()` 取代 `(0, eval)` 轉接。取捨：單看 6 檔試點時，因不再將多句硬塞同一行且納入可複用至其餘 70+ 支測試的 `helpers.js`，展開行數為 421 vs 386（但體積已減 1,488 bytes，檔案數減半）；後續推廣至剩餘瀏覽器腳本即可攤平 `helpers.js` 並達成大幅減行。實機 Chrome 覆蓋率量測（`existing-comparison` + 6 試點情境）確認行數 67.91%（2288/3369）、函式 60.75%（692/1139）不變，分支覆蓋率由 57.08% 略升至 57.13%，總耗時由 35,229ms 降至 34,048ms；`web/` 與 AI harness 皆 0 變動，並同步更新 [MEDIA_PROBE.md](docs/MEDIA_PROBE.md) 手動驗證命令改為 `prepare-fixtures.ts` + `run-app.ts`（含備份產生的前置執行順序）。

**V4（Phase 1 第二波）儲存／練習／離線／錄影瀏覽器測試收斂（[#281](https://github.com/sunpochin/dance-stamp/issues/281)）**：像把分散在 13 張小紙條上的「存檔、循環練習、斷網離線、合成錄影」檢查步驟，放回同一個共用工具盒（`helpers.js`）裡並整理成 4 本主題手冊（`storage-suite.js`、`practice-suite.js`、`offline-suite.js`、`capture-suite.js`）；實機用 Chrome 跑完這 15 個情境和前一波 7 個情境共 22 個測試，覆蓋率一丁點都沒有少，以後要改共用等待或下載雜湊檢查只需改一處。

技術決策：沿用 V3 的原生 ESM `import()` 模式，將 13 支 `run-app.ts` 活躍瀏覽器回歸檔（`storage{,-boundaries,-startup-failure}.js`、`practice-{range-change,fallback,natural-end,native-errors}.js`、`offline-{storage,cache-failure,multi-tab}.js`、`capture{,-success,-integrity}.js`，共 1,194 行／115,633 bytes）整併為 4 支模式化套件（共 1,194 行／109,850 bytes），並於 `tests/browser/helpers.js`（80→127 行，+2,341 bytes）抽離 `waitControlsEnabled`、`waitOfflineReady`、`openPanel`、`readMediaDigestSnapshot`、`verifyFileDigest`、`saveAndVerifyDownload` 及 `withIdbPutFault` 的 `abort` 模式（淨結果：檔案 13→4）。`tests/app-coverage/run-app.ts` 改以單一宣告式 `esmSuites` 對照表統一分派全部 21 條已整併情境，移除 `practiceError` 與 22 行 `capture-integrity` 特例 `eval` 邏輯。取捨與邊界：保留 `storage-version-change.js`（CI 的 `verify-storage-version-downloads.ts` 直接比對其檔案 SHA-256）、保留 6 支文件化獨立 `playwright-cli` 腳本（`capture-{comparison,matrix,navigation}.js`、`offline-update.js`、`practice{,-background}.js`），且不觸碰 PR #282 已標記裁剪的孤兒檔以免跨 PR 衝突。實機 Chrome 覆蓋率量測（15 個第二波情境）：行數 74.14%（2498/3369）不變、函式 64.70%（737/1139）不變、分支 62.14%→62.16%（2311→2312/3719），0 page errors；重跑 V3 7 情境亦全數通過且維持行數 67.91%／函式 60.75%／分支 57.13%。`web/` 與 AI harness 皆 0 變動，並同步更新 [MEDIA_PROBE.md](docs/MEDIA_PROBE.md) 與 `tests/unit/offlineCache.test.ts` 參照。

**V5（Phase 1 第三波）相機／VS／匯出／疊影瀏覽器測試收斂（[#281](https://github.com/sunpochin/dance-stamp/issues/281)）**：像把原本分散在 8 張小紙條上的「相機拒絕與取消、VS 分享與刪除、匯出失敗與準備、疊影混色與版面」檢查表，收成 4 本按主題分類的乾淨手冊（`camera-suite.js`、`vs-suite.js`、`export-suite.js`、`overlay-suite.js`），直接拿共用工具盒（`helpers.js`）裡現成的工具來測。練舞教室本身（`web/`）和安全門鎖（AI harness）完全沒動，8 個測試情境也在真 Chrome 裡全部一次過關，之後要維護這些測試只要找對應手冊就好。

技術決策：沿用 V3／V4 的原生 ESM `import()` 表驅動模式，將 8 支零進行中 PR 衝突、零 unit-test 引用且仍透過 `(0, eval)` 載入的活躍瀏覽器回歸檔（`camera-policy-denial.js`、`camera-preview-cancel.js`、`vs-share.js`、`vs-live-delete.js`、`export-failure.js`、`export-ready.js`、`comparison-overlay.js`、`comparison-overlay-layout.js`，共 675 行／67,921 bytes）整併為 4 支模式化套件（`camera-suite.js` 231 行／21,844 bytes、`vs-suite.js` 165 行／14,178 bytes、`export-suite.js` 178 行／13,545 bytes、`overlay-suite.js` 196 行／17,384 bytes，合計 770 行／66,951 bytes；體積淨減 970 bytes、檔案數 8→4；因展開原本單行擠多句的寫法使行數 +95），並全數直接複用 `tests/browser/helpers.js`（零新增共用函式，僅更新檔頭關聯），所有測試輸入與輸出路徑改以傳入的 `media` 參數解析，不再依賴 `run-app.ts` 的 `'output/'` 字串替換。於 `tests/app-coverage/run-app.ts` 的 `esmSuites` 表註冊對應 8 條情境並完整維持 `scenarios` 陣列既有順序；同步更新 [MEDIA_PROBE.md](docs/MEDIA_PROBE.md)（註記 `scripts/analyze-export-failure.py` 仍對應原本 `output/export-failure/` 檔案，改經 `run-app.ts` 時寫入當次 `coverage/app-*/media/export-failure/`）。避開進行中 PR 正在修改的 `moves-storage.js`、`simplified-comparison.js`、`webkit-*-branch.js` 與 PR #331 變動的 `run-app.ts` 區段。實機 Chrome 8 情境全部通過、0 page errors（`browserClosed=true`、`serverStopped=true`、`lockRetained=false`；`lines 72.55%`（2768/3815）、`functions 62.65%`（728/1162）、`branches 59.22%`（2354/3975），因初始時共享媒體鎖被佔用及 worktree 尚未安裝依賴而未單獨量測改版前同 8 情境基準）；`scripts/` 經掃描已無零引用孤兒檔；`web/` 與 AI harness 皆 0 變動，真機與 Safari 仍未驗證。

## 12. #5 短交易、缺片與安全恢復

IndexedDB 明確實作 0→1 migration；未知路徑拒絕、交易回滾並保留舊版本，錯誤後可重試，不自動 reset。開啟後驗證三個 store、metadata 格式與 revision。讀 metadata 與媒體 key 清單在同一 readonly transaction，依實際 Blob 推導 ready／missing／interrupted；不把失效 object URL 存入 DB，也不以 state 字串取代實際讀回。

採原生 Web Locks 對同一 take 的錄製／恢復互斥，分頁或程序結束會釋放；不另寫容易過期的時間戳 lease。新分頁不自動改寫 recording 狀態。沒有 Web Locks 時錄製／恢復明確拒絕，筆記和播放器仍可用；不假裝多分頁安全。全庫 revision 檢查仍保護 metadata／Blob 原子 finalize；空間或版本衝突不留下半份資料，UI 草稿保留。

示範 session-only 與明確選擇保存副本分開；同名檔必須預覽確認，重連短片保留原 canonical 時間，超界 marker 顯示待修復且不能跳轉。測試使用 native IndexedDB 的初始化中途失敗、未知升級回滾、重試、兩個真實分頁互斥及同名不同長度的合成檔。這些是桌面 Chrome 證據，不延伸宣稱其他裝置。

## 13. #6 可恢復的本機播放器

選檔不以副檔名、MIME 或 canPlayType 宣告成功；先實際 loadeddata、讀尺寸與長度。換片採兩階段：新 URL 解碼成功且未取消才取代舊 URL；失敗只釋放候選，恢復原片時間與速度。空檔及取消也在 finally 清掉 file input，讓同檔可再選。自拍綁定只在新片成功後變更，避免錯誤檔讓既有比較配方失聯。

媒體啟動與事件等待由 mediaAction 共用 AbortController／finally；setter 同步拋錯、play Promise 拒絕、取消與逾時都撤銷 listener。先等到畫面事件也不表示 play Promise 已成功，兩者都完成才返回。沒有新增播放器套件或遠端解碼服務。

桌面 Chrome 156 已用合成 H.264 靜音片、180×320 直向、90° display matrix、VFR、H.264 MOV 與改名有效 MP4 實播。相同副檔名的壞檔即使 canPlayType 回 probably 仍拒絕，十次換片只保留一個現用 URL；候選解碼時最多兩個。HEVC／HDR 顏色、Safari 與手機仍未驗證，不能從 metadata 或第一幀推論全部支援。

## 14. #7 時間標記與草稿保護

點擊事件同步擷取毫秒，表單持有當時影片 ID；保存時驗證歸屬與全庫 revision。新增／編輯／刪除後立即重畫索引，依數字時間排序並顯示到毫秒。時間邊界由 `timeline.js` 的 `validateMarkerRange` 同時供表單與備份驗證，不另建第二套規則；點標記可在片頭／片尾，區間必須正長、非負整數毫秒且在原筆記及已連結媒體範圍內，不自動交換 A/B。

未保存的編輯阻擋換示範、切筆記、另一個編輯及刪除入口，明確保存或取消後才繼續；離頁由瀏覽器原生警示提醒。保存中停用操作並顯示狀態，失敗與多分頁衝突保留草稿。這比換片後靜默清空更能保留輸入，也不需要建立額外草稿資料表或自動存入正式筆記。瀏覽器強制結束仍可能失去未存草稿，不宣稱永久保存。

跳轉以既有 seek 路徑執行，無自拍時區間一併設 A/B；已有自拍則保留錄製來源範圍並明確提示。驗收使用 requestVideoFrameCallback 的 mediaTime 量實際顯示影格，沒有拿 currentTime setter 當證據。受測 H.264 檔與限制見 [#7 證據](docs/evidence/issue-7-time-markers.md)；這不是錄影成檔 G2 同步驗收。

## 15. #8 練習循環生命週期

循環啟動在等待 seek 之前就建立可取消的 session；開始按鈕立即成為停止入口。停止／切片／離頁會終止該 session，晚到的 seek／play 不得重新啟動。回捲以單一 in-flight Promise 互斥，影格 callback 與 ended 共用；callback 以版本及 session 歸屬拒絕過期結果，依原 API 取消，原生暫停也清理。前景優先用 requestVideoFrameCallback，缺少時用 requestAnimationFrame，不新增固定間隔計時器或播放器依賴。

停止會解除舊回捲 Promise 的歸屬，但取消等待不會取消原生 seek；重啟先等該跳轉完成，防止新 owner 誤接舊拒絕或重疊 seek。循環中修改 A/B 時仍檢查上下界；若目前位置落在新 A 之前，透過同一個可取消的回捲路徑校正，不另開一份循環。逆序區間則停止並提示。手動跳轉會停止循環，再按開始從 A 重新校正。原生 ended 走同一可取消啟動路徑；空白或逆序 A/B 拒絕，不自動交換。暫停、seek 完成與選片後都能更新鏡像 canvas，原生 video 控制與文字不翻轉。

練習速度獨立於錄影配方，使用六個既有選項；一般 play、load 的預設速度及媒體操作結束後恢復練習選項。錄製仍使用既有 0.5／0.75／1 配方及停用控制，不能在 take 中改寫來源時間。依 [preservesPitch](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/preservesPitch) 能力啟用音高保持並顯示限制，未提供時明確提示可能變調；能力存在不是音質驗收。

實測數據與各版本原生背景 gate 見 [#8 證據](docs/evidence/issue-8-practice-loop.md)。合成 visibility 事件只驗證 handler，不能代替真正切背景；保留獨立嚴格測試，不降低 ACCEPTANCE.md 門檻。受測桌面結果不擴大為整體 P0 或其他裝置通過。

原生背景補查須排除測試工具的 focus emulation：以全新專用 Chrome 的現有 default context，連線時設定 [noDefaults](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)，不另建 context 或覆寫可見性。桌面必須解鎖且能觀察實際視窗；Mac 鎖定時的載入逾時不能冒充格式失敗。解鎖後 main 靜態 `2f1ec6b3335cd790` 已通過；提供只管理自己程序的 `launch-native-browser.ts`，runner 沿用同一份嚴格測試並記版本。測試另檢查 trusted 事件、回前景 500ms 內無 playing、callback 清空及原生 playing 從 A 啟動。排除事後從另一 CDP session 停用焦點、合成事件、改產品停止邏輯或搬用另一版本結果。鎖定期間與 PR #40 的歷史資料分別保留，未擴大為裝置／音訊驗收。

2026-10-28：PR #31 同步已合併既有雙片入口的 main `cbc5dee`。保留比較設定保存佇列、重連確認與標記草稿保護；媒體操作結束同時收起比較暫停按鈕並恢復練習速度。片尾只保留可取消 session 的單一 handler，排除直接保留兩份事件監聽的解法，避免重疊回捲與停止後重新播放。既有真機／背景與成檔證據仍綁原受測版本，本次同步不擴大驗收結論。

## 16. #9 錄影工作狀態與原片保護

新增錄影沿用 RECORD_COMPARE.md 的 0.5／0.75／1 固定速度、實際規劃 15–60 秒及 3／5／10 秒倒數；短片仍可練習、匯入或保留中斷原片，不把下限施加到既有檔案。前鏡頭採 ideal 以容納桌面 webcam，後鏡頭明確要求 environment；缺少後鏡頭不靜默換成前鏡頭。選項變更先釋放原串流，須再次按開啟才存取相機。權限、占用及缺少鏡頭有中文重試提示；全身框只在預覽，不混入原片與輸出。

建立 take 工作記錄不會立即變更目前自拍關聯；倒數取消標為 failed，舊自拍與配方維持原關聯。新原片解碼成功後才啟用新 take；新錄影永遠配置新 ID。「準備下一段」只清當次視圖、解鎖設定，已保存的舊 take 保留。選片、原片讀回及 chunks 恢復共用候選載入／失敗恢復路徑，避免另一套壞檔處理。

編碼 error 先拒絕 done 通知 owner 停止，但 stop 仍等原生最後 dataavailable／stop 或明確逾時，之後才移除監聽；落盤 queue 收齊後離開操作。遲到錯誤以 signal 歸屬限制，不能中止下一個操作。暫存使用 add 拒絕覆寫同一 index，恢復在同一 readonly transaction 讀 keys／Blob，僅組合從零連續、非空且容器一致的片段。解碼與原子 finalize 成功後才清 chunks；缺號／壞檔、quota 或寫入衝突保留原件。

中斷原片即使解碼成功、重新開啟或由 chunks 恢復，仍標示 interrupted，不能冒充完整 take。相機 ended／mute／尺寸改變、旋轉、freeze／hidden 與離頁停止並釋放 tracks；中斷監聽隨相機 owner 撤銷。BFCache 的 pagehide 保留同一 video／AudioContext 並 suspend，避免返回後為同一 video 建第二個來源節點；相機不自動重開。非 BFCache 離頁才 close 與撤銷 URLs。

可選 captureTiming 記錄呼叫錄影、原生 start 事件、play Promise 完成與示範位置，依 DATA_FORMAT.md 白名單往返。它們是單頁單調時間觀測，不以其差值自動校正，也不當 G2 影格同步證據。測試與未完成真機 gates 見 [#9 證據](docs/evidence/issue-9-capture-recovery.md)，不因合成資料通過而關閉 #9。

離頁驗收拆成 prepare／verify，中間由 CLI 真的導覽並接受瀏覽器原生警示；排除直接注入 pagehide 或停用 beforeunload，因為那些方式無法證明 document 被卸載後的片段保留。prepare 逐次 await IndexedDB 的 count 結果，至少兩塊確實保存才離開；本 CLI 的 async predicate 實測可能在查詢結果為 false 時仍先返回，不能把 Promise 當成功。依 [Playwright 的 truthy 等待契約](https://playwright.dev/docs/api/class-page#page-wait-for-function)，既有自拍回歸也改為操作結束後明確讀資料並 assert。匯出回歸等整個操作完成才讀診斷，避免下載連結先出現而讀到舊報告。這些只加強驗收，沒有新增 runtime 依賴或降低媒體 gate。

分頁背景另由 `capture-background.js` 使用 #8 的專用原生 Chrome 入口；`--capture` 僅追加合成相機來源與隔離頁標記，缺素材先拒絕，預設 #8 模式不啟用相機。測試在產品 listener 之後觀察 trusted visibility／同步 track 釋放，收尾解碼可等回前景，但未經操作不得重新錄製。保留明確的預覽、倒數與錄影案例，不拿 pagehide 或合成 visibility 結果冒充。下載透過原生 Browser domain 的 GUID 檔及完成事件，再核對實際磁碟檔／雜湊；不用 Playwright 私有下載欄位或只憑 Blob URL 判定成檔。舊片、可播放中斷片與新錄影片的 metadata／配方／完整 Blob SHA256 在重開後比較，避免同大小內容被覆寫仍通過。這是 QA 設計，實際已通過的範圍以 #9 證據為準，未修改產品停止或保存邏輯。

2026-10-28：PR #33 同步已合併既有雙片入口的 main `cbc5dee`，沿用 PR #36 已有的共同播放器解法，保留候選載入／metadata 同成敗、錄影尾塊排空、單一循環 owner 與 BFCache 資源歸屬。測試先明確保存用來驗證保留的舊片，並等待比較設定佇列完成；排除恢復外部影片自動保存或刪掉資料保護斷言的解法。新增同頁相機→VS→既有雙片→VS→重開錄影回歸；歷史長片、真機與背景證據不自動移作本次提交通過。

2026-10-28 審查修正：開啟另一個 take 時，候選原片、比較模式、A/B、速度、偏移、鏡像與下載連結要在解碼成功後一起切換。排除先換表單再嘗試讀片，因為取消或壞檔雖恢復舊播放器，卻會把另一段校正存進舊 take。缺片仍進人工重連；成功開啟其他已存 take 會清除先前的待重連狀態。`take-open-failure.js` 先重現舊版失敗，再核對修復後仍能以原配方匯出。

2026-10-28 保存選擇修正：只有直接錄下或從 chunks 恢復的資料自動 finalize。人工選回的原片即使屬於中斷 take，仍遵守 session-only；已存中斷原片重開也不重寫整份 Blob。副本只由明確保存入口建立，錄影中斷標籤保持不變。

2026-10-28 尾塊互斥修正：原生編碼 error 或候選原片讀回失敗，仍須在 take 鎖內等待已排入的 chunks 交易結束；相機先釋放，工作狀態持續忙碌。只在外層 finally 等待雖能保住本頁資料，卻已交出跨分頁鎖，會讓另一頁用未收齊的片段開始恢復。沿用既有 queue／Web Locks，不另建計時 lease 或固定延遲；成功路徑仍先落盤再原子 finalize，失敗保留 interrupted 與原 chunks。`capture-drain.js` 用真正 IndexedDB 未提交交易及另一分頁取得鎖的結果驗證，沒有用等待秒數猜測寫入完成。

2026-10-29：在已合併 #54 的 main `918d8d7` 有界稽核 #9，未重現需修改 runtime 的資料保留缺陷；補編碼器先自行停止、owner 後續重複 stop 的純事件回歸，涵蓋前塊／尾塊保留、error 不冒充成功、空片拒絕及完成後不再落盤。既有 queue／鎖／交易與恢復入口不變，不另建恢復狀態機。覆蓋、版本歸屬與未驗證條件見 [#9 證據](docs/evidence/issue-9-capture-recovery.md#2026-10-29整合-main-的有界覆蓋稽核)；mock 不代替原生 IndexedDB、瀏覽器或硬體驗收。

## 17. #9 錄影與 #35 既有雙片整合

兩個功能分支都從 main `1d8ed7f` 延伸：#33 `f77a8bf` 包含標記、循環及錄影恢復，#35 `9935b06` 包含正式雙片入口與實際影格通知／手動擷取。整合保留雙方提交及單一入口，不把未審查的功能直接推到 main；另外實驗的雙片 dialog 原型只保存在獨立分支，不引入第二套 UI 或 schema。

選片、相機原片讀回及 chunks 恢復共用 `loadCandidate`。選片可在新 URL 提升前執行 metadata 交易，失敗還原舊播放器；錄影讀回仍能不帶使用者取消 signal 完成尾塊保護。保留 #9 的原生 stop／尾塊 queue、跨分頁鎖、interrupted 狀態及可選 captureTiming；外部 ready take 不製造相機觀測、不自動複製原片。從 chunks 實際恢復的片段才完成保存；人工重連原片與已存中斷片段只開啟，不因 interrupted 狀態自動複製或重寫。

保留 #8 的單一循環 owner／seek 與 #35 的比較影格 callback 排程，各操作都由同一 operation 清理。未沿用舊版重複的 ended listener，避免同一尾端觸發兩次回捲。BFCache 只 suspend 同一 AudioContext 並保留 session File；真正離頁才 close、撤銷 URLs 並清除 Map，避免回來無聲或失去未複製原片。

測試舊片保護時必須先明確保存合成基準副本，不恢復已排除的「選外部影片便自動保存」。設定保存回歸等候 aria-busy 清除再核對 revision；新增同頁相機 → 既有雙片 → 重開原錄影的整合測試，檢查一個 AudioContext、相機只依明確操作、原筆記／原片／VS 不變。成檔分析另檢查嚴格前進的影格時間與真正首末影格，不讓附近中位數掩蓋邊界偏移。結果依靜態內容版本另記於 [整合證據](docs/evidence/issue-9-comparison-integration.md)，不移用兩個原分支的歷史數據。

## 18. #12 預覽、衝突副本與媒體保存清單

備份仍為 v1 白名單 JSON，沿用 10 MiB／各表 10,000 筆與單筆 note 20,000 字的界線。`planBackupImport` 先驗證兩邊資料，再計算新增、重複與衝突；原生 dialog 顯示數量、來源影片及缺片提醒，預設焦點在取消。只有使用者明確確認才以原 revision 寫入單一 metadata transaction；quota／另一分頁衝突保留原配對及候選，取消以可選 AbortSignal 中止同一交易。錄影 finalize 不帶此 signal，保留 #9 尾塊排空政策。

本機新增實體仍用隨機 UUIDv4。不同來源以 sourceLibraryId／table／原 ID 建立穩定的 SHA-256 UUIDv8；同來源衝突只分開受影響的依賴閉包。配方衝突也分開 owning take，因為開啟入口按 take 取配方；take 副本身分包含校正內容，既有副本校正被編輯時另配置 take，不覆寫也不綁成不可選的第二配方。reference 變更須分開 Video；fork 配方／輸出也分開 VS asset，避免拿本機舊成檔充當備份的另一個輸出。副本 ID 包含 canonical 欄位、重寫後的關聯與來源版本；已存在的相同副本跳過，副本再被編輯時找下一個穩定候選，不覆寫。來源描述 hash 以 Map 共用，避免大量輸出重複序列化整份來源。這些 ID 不作授權、影片身分或內容去重證明；不讀媒體 bytes。

ID 位元依 [RFC 9562 的 UUIDv8](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.8)，摘要使用瀏覽器內建 [Web Crypto digest](https://www.w3.org/TR/2017/REC-WebCryptoAPI-20170126/#subtlecrypto-method-digest)。沒有新套件或雲端呼叫。政策版本字串在 library.js，canonical 欄位順序以同檔白名單重建結果為準；不同平台若要相同 ID 必須實作相同政策，不依賴任意 dictionary 順序。空環境還原保留來源 library ID／原 ID，因此完整備份再還原後仍能重匯。交換 schema 不加本機 alias 表或裝置狀態；只用隨機新 ID 會讓重匯持續重複，本機私有 alias 表則會在換環境時遺失，兩者都未採用。現有 v1 接受 UUID 字串，舊資料 ID 不改動。

保存清單以實際 IndexedDB media keys 與已確認的 session File 判斷可用性，並涵蓋 reference／take／VS。JSON 的 ready 或相同檔名不能冒充影片存在。同名筆記只在畫面加第幾份標示，不修改原文。缺片才提供獨立預覽／確認 dialog；候選不碰主播放器，預設 session-only，保存副本須明確勾選且沿用 200 MiB 初期限制。已存比較所需 B 超過候選老師片長時拒絕連結，不能以同名裁切片取代原片；只有標記的短片修復仍沿用既有入口。VS 可另外重連與下載，不能當成比較原片。

相同容器保留既有 codec 描述，不因 File.type 沒提供 codec 就抹掉備份資訊。外部 File 最多讀 4 KiB 檔頭補正 MP4／MOV／WebM／Matroska 的容器型別，仍須真正解碼與播放；這不是轉碼或 codec 驗證。另存未知舊媒體時保留原始 bytes 的 bin 救援下載，不偽造 MP4。候選 URL 於取消／完成／離頁清理，已確認 File 仍依 session-only 政策保留。測試、實際還原演練與未驗證項目見 [#12 證據](docs/evidence/issue-12-backup-recovery.md)。

### 備份容量邊界（2026-10-30，#12）

完整備份與未確認保存的救援入口共用 `downloadBackup`，先連同新 exportedAt 驗證，再輸出不加縮排的 JSON。原 10 MiB 上限按實際 UTF-8 bytes 計算；接近上限的合法筆記加縮排後可能被自己的匯入入口拒絕。排除提高匯入上限、截短筆記或只在救援入口另做格式，避免放寬信任邊界、遺失內容或兩條路徑漂移。schema、白名單、關聯與媒體交易不變；反例與驗證界線見 [#12 證據](docs/evidence/issue-12-backup-recovery.md#2026-10-30備份容量邊界修正)。

日期續審核對實際 owner：`newLibrary` 從最初 v1 即用 `toISOString()` 建立本機時間，`mergeBackup` 保留本機封裝、`planBackupImport` 在空庫只接來源 ID；`saveData`／migration／讀回不採用匯入檔的 exportedAt。短日期雖可通過外部驗證，並不經這些入口存成本機日期。以 v1／v2、日期字串／無毫秒 ISO、恰好 10 MiB 的 UTF-8 筆記補匯入→保存→重讀→正常／救援備份回歸；不為不可達的人工短日期 state 增加縮短時間或截字 fallback。已滿上限的短日期檔仍可能因既有合併封裝增加 bytes 而在預覽前被拒，不能將此拒絕稱作成功還原或本次新修正。

另一輪獨立審查在 `87e04e8` 重現合法中斷錄影備份的可達缺口：合併後 metadata 可恰好 10 MiB，`readLibrary` 再把 asset 的 missing 改為 interrupted，多 4 bytes，導致白名單之前的容量檢查連正常／未確認救援備份都拒絕。內部 `validateBackup` 現在以白名單完成後的可攜內容計算容量；外部 `parseBackup` 與 UI 的原檔 10 MiB 檢查不變，含未知欄位的超大外部檔仍拒絕。本機 asset 狀態、來源 ID、完整關聯及儲存交易保留；排除只在下載刪欄、提高上限或改讀回狀態，因為讀回後的初始化、保存與重匯也共用同一驗證入口。可達反例與正常／救援零餘裕回歸見[讀回狀態續審](docs/evidence/issue-12-backup-recovery.md#讀回狀態與可攜容量的獨立續審)。

### 大型匯入在規劃中停止（2026-10-30，#12／#18）

追查 `restore` → `parseBackup` → `planBackupImport` → 預覽／確認 → `writeLibrary` 後，沒有重現新的取消接線缺陷；只補規劃期間的回歸。外來源／分享的 ID 配置及衝突閉包的副本配置共用 `backupUUID`，原生 hash await 前後檢查同一個操作訊號；規劃完成才建立預覽草稿，確認才寫入。測試在已有 hash／副本配置進度後明示暫扣下一個原生 hash 結果，再取消，不以預先取消或交易內 Stop 代替此階段。合法大檔、完整舊圖、同檔重試及重匯冪等的[精確證據與重跑方式](docs/evidence/issue-12-import-planning-stop.md)分開記錄純邏輯與真正 Chrome Stop；不新增執行緒、效能毫秒門檻或改動產品 runtime。

PR #84 的獨立續審另重現新 QA runner 的兩個收尾缺陷：launch 已建立程序卻未交回 handle 時，空 profile 字串掃描會錯放鎖；context.close 拋錯則會跳過 server.stop。修正只在測試工具：啟動前標記未確認，取得 handle 後以 CDP 指認主 PID、核對獨立程序群組並保存所有已知 PID（含沒有 profile 字串的子程序），close 後再次核對 PID／群組全空才交回自有 nonce 鎖。瀏覽器、server 及鎖的收尾分開記錄；瀏覽器不確定仍保留鎖，但自己 server 照常關閉。沿用既有 quota／forced runner 的所有權模式，未引入通用管理器或更改產品 bytes；故障回歸與新版原生收據另列於同份證據。

## 19. #13 桌面離線、容量、更新及個別刪除

沿用已驗證的原生 IndexedDB Blob／分段後端，不因新增離線資訊而搬移既有媒體或新增 OPFS／套件。metadata、media、chunks 仍為 schema 1；沒有破壞性 migration。既有初始化失敗、未知升級與多分頁保護仍拒絕並保留舊資料，未宣稱已有其他 schema 的升級／降級路徑。

容量邊界另以 20／100／200 MiB 及 200 MiB＋1 byte 合成 MP4 驗證：保留同一份已解碼的媒體 sample，在尾端加入 [free atom](https://developer.apple.com/documentation/quicktime-file-format/skip_atom) 精確控制總 bytes，不用壞檔或虛報 File.size。這只測保存大小、資料完整性與上限，不能代表高碼率、長片、HDR 或空間回收能力。各保存雙片均在瀏覽器完全關閉、原始測片暫時移開後，以同一專用 profile 重啟並斷網重開；全 Blob／實際下載 SHA256 比對，避免僅憑同頁 preview 或存在 metadata 判定保存。兩階段腳本不清庫、不請求相機；證據見 [#13 大檔矩陣](docs/evidence/issue-13-media-size.md)。

離線狀態向當前 worker 查詢實際公開資源，逐一核對 SHA256，不以 SW 註冊或 online 狀態代替完整性。建置版本涵蓋所有 Web 來源、SW 來源及兩份 notices；只改授權說明也建立新 cache，避免改寫舊分頁使用的內容。manifest 包含應用及 notices，不包含媒體、筆記、其他 origin 或非 GET。安裝逐份無 HTTP cache 取回、驗證後存入；任一不符使安裝失敗，只清理該新版的未完成 cache。舊版缺檔也只補回符合自己 manifest 的 bytes；新版不同內容回 503，避免新舊 JS 混搭。這是本專案的建置一致性設計，不能當作來源主機或同 origin 已受信任。

更新保留原生等待生命週期，不呼叫 skipWaiting、clients.claim，也不因 controllerchange 重載。顯示新版待用，要求先另存工作及原片、關閉所有本站舊分頁後再開啟。只有 activate 清理本產品舊的公開 cache，不碰 IndexedDB 或其他 cache 名稱。首次在線備妥並重開受控制頁面後才可離線重開；影片需已有副本，或重新選取本機原檔。瀏覽器清除／回收仍可能使應用與媒體分別缺少，重新檢查會報不完整，不承諾永久離線或首次離線開站。生命週期依 [W3C Service Workers](https://www.w3.org/TR/service-workers/)；本節不宣告所有瀏覽器已支援或實測。

2026-10-31（#103）：連按「重新檢查」時，以最後一輪的離線結論為準；像先後問兩次門是否鎖好，遲來的舊答案不能蓋掉較新的檢查。啟動、worker 事件與手動重查共用 `refresh` 的遞增序號，在容量前置、原生回覆及錯誤後核對當前輪次。舊通道仍照原五秒期限清理，不序列化而阻擋新檢查，不另設版號或更改 worker／快取／資料格式；建置仍依內容產生新指紋。修正前的誤報、真正 MessageChannel 逾時、原生 SW 回覆與資料保全證據見 [離線回覆順序](docs/evidence/issue-103-offline-status-order.md)。

**P2 Service Worker 增量雜湊複用與子路徑 scope 相容（[#286](https://github.com/sunpochin/dance-stamp/issues/286)）**：就像搬新家時如果大箱子裡的東西沒變、外箱上的安全封條規則也一樣，核對條碼相符就直接搬過去，不必整箱重買一份。以前只要網站改了一行字，離線更新就會把約 31 MB 的 AI 模型與 WASM 全部重抓一次；現在新版安裝時會先比對舊快取裡相同檔案的 SHA-256 指紋與最新安全標頭，全部相符就直接複用、有改才重抓，同時讓 `sw.js` 本身支援子路徑 scope 映射與快取隔離。

技術決策：在 [sw.js](web/sw.js) 的 `install` 流程新增 `reuseVerified(path, previousCaches, freshPolicyHeaders)`：依新到舊掃描同一 scope 前綴（根目錄維持 `dance-stamp-web-`，非根子路徑使用 `dance-stamp-web:${encodeURIComponent(prefix)}:` 避免同源多部署互相覆寫或於 `activate` 前綴誤刪）之舊快取（單一快取開啟失敗時個別略過，不碰無關快取），**僅針對純二進位大型模型／WASM（`.wasm`、`.tflite`）**，且同時滿足（1）舊快取實際 bytes 通過新版 manifest 的 `SHA-256` 驗證、（2）`.wasm` 具備 `Content-Type: application/wasm`、（3）`POLICY_HEADERS` 安全／快取／跨源隔離政策白名單標頭（`cache-control`、`content-security-policy`、`permissions-policy`、`x-content-type-options`、`cross-origin-*` 等）與本輪首筆新鮮網路回應（`freshPolicyHeaders`，立基於 `pagesHeaders` 全站單一 `/*` 政策規則不變量）完全一致時才複用寫入新快取；排除僅用 6 個 `ENTITY_HEADERS` 黑名單反向比對所有標頭的做法（因 Cloudflare Workers Static Assets／CDN 每次回應皆帶唯一 `cf-ray` 及依資源變動的 `cf-cache-status`、`content-encoding`、`vary`、`accept-ranges`，黑名單會導致正式環境每次更新皆誤判失配而重抓 31 MB）。一旦政策標頭更新或為 HTML／JS／CSS／MD 資源則一律重抓，保留「安裝不自動 `skipWaiting`、任一失敗整批刪除候選快取並保留舊快取」原不變量。另以 `scopePrefix()`、`resolveAsset()`、`manifestPath()` 依 `worker.registration?.scope` 動態對應根目錄或子路徑資源（此 PR 僅使 `web/sw.js` 本身具備子路徑 scope 感知；HTML／`offline.js`／Worker 等前端入口之根路徑引用仍待後續子路徑路由專票一併改為相對基底路徑）。新增獨立單元回歸 [swIncremental.test.ts](tests/unit/swIncremental.test.ts)（保留 `offlineCache.test.ts` 原樣）；真實子路徑靜態站與實體手機離線更新仍標記未驗證。

### 不需人工版號的自動更新檢查（2026-10-30，#13）

沿用家見路正式 Web 的檢查時機：註冊成功後立即、`visibilitychange`、`pageshow`、`online`，以及前景在線每 15 分鐘呼叫 `registration.update()`。背景／離線略過自動檢查；同一輪尚未完成時不重入，失敗保留目前版本，下次事件或手動按鈕可重試。只在正式 SW 註冊成功後掛排程；本機即時更新模式及不支援 SW 的環境維持原入口。

不需要 `package.json` 的人工版號或新增 `version.json`：建置已有靜態資源及回應政策的 SHA-256 指紋，資源變動會改變固定 `/sw.js` 的內容，瀏覽器以 bytes 判斷新版；相同內容重建不製造更新。註冊沿用 `updateViaCache: 'none'`。參考 [ServiceWorkerRegistration.update](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/update)。

自動檢查／下載與啟用分開：通過完整性驗證的候選仍等待所有舊頁關閉，沿用既有提示。排除強制 skipWaiting／重新載入與照搬 React／Workbox：本專案的錄影、輸出、未存草稿和 session-only 原片不能被背景換版中斷，原生 API 即可補齊檢查，不需新依賴。已長期開著的舊版仍須先正常換到包含本改動的版本，才能使用新增的自動檢查。

回歸入口為 `tests/unit/offline.test.ts` 與 `tests/browser/offline-multi-tab.js`：後者用明示 `pageshow` 事件觸發產品邏輯，核對真實 worker 安裝／等待、草稿、雙舊頁、換版後原 IndexedDB 與其他 cache 保留；事件模擬不當作實體手機背景還原驗收。手機 Chrome、Safari 與實體裝置仍未驗證。

本次工作樹在 macOS 27.0.1／Headless Chrome 156 通過上述雙頁流程，靜態指紋 `b91248d8d88a465d`，測試候選為同份 manifest 的 `-next` worker。真正候選保持 waiting、兩個舊頁均無重載／controller 接管、草稿及換版後完整資料相同，無關 cache 保留，媒體擷取 API 呼叫為 0。Bun 1.4.4 的 `bun run check` 為 634 pass／0 fail，型別、lint、公開掃描與建置通過；此紀錄不代表手機驗收、合併或部署。

快取讀取／開啟失敗或補存遭 quota 拒絕時，仍可提供通過當前 manifest 雜湊的在線回應；實際未補存便維持離線不完整。排除把 Cache API 異常直接變成網路失敗，因為低空間時仍需在線開啟工作台及取出資料；也排除未驗證的 network-first fallback，避免混入新版模組。安裝候選仍要求整批保存成功，任何錯誤都拒絕該候選；此降級只用於既有 worker 的讀取，不放寬更新門檻。針對性重現與限制見 [#13 快取故障證據](docs/evidence/issue-13-cache-failure.md)。

2026-10-29 [有界更新稽核](docs/evidence/issue-13-update-audit.md)補上「第一份已存，第二份才遇網路／HTTP／雜湊／quota 失敗」的候選回滾，以及 install 與 activate 的清理邊界純邏輯回歸；未重現需改 runtime 的 P0 缺陷。既有真正 SW 更新函式只開一個受控制產品頁，handler 單元測試不代替生命週期驗收。後續 `offline-multi-tab.js` 用兩個真正舊控制頁補缺：第一頁關閉後，第二頁可保存同一筆記，第三個新導航也仍用舊 active；剩餘舊頁關閉後才換版，完整資料／revision 與無關 cache 保留。測試沿用原 worker／主機及產品表單，實際版本回覆與 waiting 文字共同作屏障，不以固定等待、直接觸發 activate 或結果欄位名稱當證據；媒體 API 明確禁用，精確提交／結果見交付 PR。

容量只顯示 navigator.storage.estimate 的估計 usage／quota／差額，不冒充裝置剩餘空間或寫入保證；缺值與例外顯示未知。持久保存僅點按才請求，分別回報允許、拒絕與失敗；手動清除不受保護。拒絕仍能使用，媒體副本與 JSON 仍應另存。估計可能變動，不以估計值繞過實際交易結果；只有真正 abort 才確認交易中止，缺少結束通知時依下述未確認契約處理。原片兩個保存入口也傳遞取消訊號。介面語義依 [WHATWG Storage](https://storage.spec.whatwg.org/)，不是本機容量保證。

2026-10-29 的[原生配額獨立重跑收據](docs/evidence/issue-13-native-quota-repeat.md)補上另一個新 profile 的完整 bytes／JSON 指紋：真正 quota abort、舊資料原子保留、同候選重試及同 profile 新程序重開。該次 runtime 為 `db129e273cf0039b`；目前沿用 main 已有的配額工具，不另維護第二份，也不承接最新 Safari runtime 或 UI／真實低磁碟／裝置驗收。

2026-10-29 #13 補正交易收尾契約：只有真正 complete 確認成功、真正 abort 確認中止。Safari 私人模式原生 Blob UnknownError 後可能沒有任一結束事件，連 abort 返回也不能證明中止；此時原本的 completed Promise 會永久忙碌。共用收尾器現在只在觀察到 error、要求取消或同步失敗後開始 1 秒結束通知寬限；正常大檔保存沒有新增總時限。期限到了只回報 `StorageUnconfirmedError`／「保存狀態未確認」，不回報成功、已回滾或已取消。正常 complete、quota／其他原生 abort 仍採原結果，清除通知監聽及寬限計時。

未確認旗標在本頁維持到真正重新導航：拒絕重用 DB 的讀／寫、釋放本頁既有儲存等待，盡力 abort 並 close 自有連線。依 [IndexedDB 關閉規則](https://www.w3.org/TR/IndexedDB/#closing-connection)，close 只阻止新交易，仍需等既有交易完成，不能作回滾證明；不清庫、不自動重連／重試覆寫，也不因遲到 complete 或 BFCache 返回而解封。其他分頁／程序並無全域隔離保證。

UI 退出忙碌後暫停可能換掉影片或寫入的操作，保留當次原片、已成檔 VS 的 Blob／下載 URL、最後確認的筆記與表單輸入；獨立救援入口從記憶體匯出最後確認的 JSON（不含未保存草稿及影片），待使用者確認另存後才重開同一頁讀回。私人分頁不能假定共用同一 storage partition。排除只 reject 後照常重試、把固定延遲當回滾證據、換空分頁當恢復、清庫與新增儲存後端。原生缺陷來源、單元／控制器覆蓋與驗收界線見 [未確認保存證據](docs/evidence/issue-13-unconfirmed-storage.md)。

操作在等待初始化與比較保存結束後、執行任何動作前再次檢查未確認旗標；只在入口檢查仍會讓已排隊的「準備下一段」越過等待期間才發生的封鎖，清掉當次自拍。拒絕走既有 catch／finally，確保忙碌狀態收尾與救援提示照常執行；不依賴按鈕 disabled 或個別動作自行補判斷。

受測 `99e862d`／靜態 `ba8397999a6d08f4` 已由主聊天補 Safari 27.0.1 真正產品儲存對照：私人模式原生 Blob UnknownError、缺 abort／complete，1006ms 轉未確認並退出忙碌，原片可下載、救援筆記可另存；原分頁確認重開後兩次原生 metadata 與原 revision 2／keys 完全相同。一般模式同片真正 complete 到 revision 3，1,789,027 bytes 的原生 Blob 與重載後兩次完整狀態／SHA 均一致。觀測器只旁聽原方法，QA 頁額外載入觀測程式，產品模組 bytes 保持受測版；後續文件提交不改 runtime。這只涵蓋該版／原分頁與合成原片，未產生 VS，當輪未驗原生在途取消／abort、其他程序或私人 partition 關窗後保留；不以舊 `782790a` 或歷史 quota 輪承接。完整方法與限制見同份證據，#13／主 P0 仍未完成。

另以同版五份原樣儲存模組補一般 Safari 的取消 API／原生交易單輪：非空合成基準與不可播放 sentinel 正常 complete 後，在真正 media.put 回傳 pending request 的同一呼叫堆疊發 signal.abort，由產品 handler 中止交易。真正 trusted abort 後產品 1ms 回 AbortError、unknown=false，原生 metadata／revision／keys／完整 bytes／SHA 保留，正常重試再 complete 到 revision 2。這區分「已收到原生中止」與「缺收據而未確認」，不把取消 signal 或固定等待本身當成回滾證據；仍不代替產品 Stop、VS、低磁碟或跨分頁驗收。只補匿名文件，不改 runtime。

個別刪除先由純資料 planDeletion 計算關聯及計數，原生 modal 預設取消焦點；確認前不寫入。副本只移除該 media Blob，保留描述、筆記及配方，本次已載入 File 可繼續使用，重開則缺片。單一 VS 只移除該輸出與無人引用的 asset；刪 take 包含其 recipes／exports；整份影片筆記包含所屬標記、take 及下游。原相簿／原始檔從不刪除。仍被其他 take 或輸出共用的媒體保留。

刪除先按固定 ID 順序取得所有受影響 take 的原生鎖，再以全庫 revision 核對；另一頁錄製／恢復或預覽後更新會拒絕。metadata、無關聯的 media 及 chunks 在同一原生交易提交，取消或 abort 全數回滾；chunks 按 cameraAssetId 清理，不是 take.id，共用原片未失去所有引用時不清分段。UI 及下載 URL 僅在成功後清理；等待缺片重連的 take 被刪除時也釋放 pending 狀態，下一次選片可新建配對。

排除自動啟用新版、強制 reload、清庫修復及只刪 metadata 後另清媒體：都可能中斷工作或留下半份關聯。也不新增另一份媒體後端、永久儲存宣稱、雲端備份或服務依賴。桌面真實 SW／IndexedDB 與瀏覽器斷網證據見 [#13 驗證](docs/evidence/issue-13-offline-storage.md)；瀏覽器斷網不等同手機飛航模式，iPhone、Safari、真實相機與全 P0 仍分開驗收。


## 20. #14 Web 可及性與觀察測試準備

先修正桌面可重現問題，不用版面漂亮替代 P0 驗收：鍵盤按保存後，fieldset 暫停用會把焦點丟到 BODY；編輯既有標記時在停用中 focus 也不生效。操作結束後才恢復原控制或明確下一步；列表以本機 record／action key 尋回重繪後的控制，媒體清單的非同步重繪同樣保留焦點。若使用者已移到停止鍵等處，不搶回；原生 modal 開啟／關閉分別前往適當控制與返回開啟處，不新增自製 focus trap。key 僅在 DOM，不進 JSON 或網路。

長狀態原先可佔去橫向小畫面大半高度，遮住已取得的鍵盤焦點。現在保留完整文字與原生捲動、限制可見高度，預留 scroll padding；停止／暫停分列，停止至少 56px，重連 checkbox 以整列 label 提供 44px 可點範圍。欄位按 rem 自動換欄，原生檔案選取的 flex 項可縮小，長 token 可換行，不用橫向裁切掩蓋內容。維持 contain 與獨立鏡像，不更動時間映射、繪製或編碼。已補跳到主要控制的原生連結、播放器可讀名稱、共同時間線單位／描述、禮貌且完整的狀態訊息；busy 只在工作控制區，狀態不包在 busy 內，不逐影格宣告進度。

依 [W3C 焦點不可被遮蔽](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html)、[狀態訊息](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html)及[44px 目標](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html)選擇上述修正；44px 是本專案原要求，不宣稱已通過全部 WCAG。可捲動狀態在受測 Chrome 使用原生鍵盤行為，不為靜態段落新增多餘 Tab stop，也不關閉 lint 規則；[Chrome 原生可捲動焦點](https://developer.chrome.com/blog/keyboard-focusable-scrollers)仍須按實際瀏覽器驗證，未測 Safari 不算通過。

原生錯誤可能含檔名／裝置資訊，diagnostics.lastError 只記 cancelled／storage-full／operation-failed 分類；詳細錯誤留在本機狀態，不自動送出。相機設定仍只保留必要尺寸、frameRate、facingMode，不帶 label／deviceId／groupId。沒有新增追蹤、外部服務或依賴。

[五人 Web 觀察操作單](docs/WEB_USABILITY_CHECK.md)依 #1 現行三項任務，預留匿名空表並明示尚未執行，不造人數或結果。人工提示、實體觸控、讀屏實聽、相機／音訊及裝置保存與自動化各自記錄；iPhone 暫緩，#14 不因工具檢查關閉。

2026-10-30 補[保存狀態未知時的鍵盤保全](docs/evidence/issue-14-storage-keyboard.md)：沿用既有 operation／救援控制，不改產品。Chrome 的真正 ConstraintError／abort 加上明示抑制產品結束通知，分別驗標題保存及匯入 modal；Tab 下載最後確認筆記、兩支原片與既有 VS，AX 警示文字、唯讀播放、取消不寫入、同頁 reload 舊庫及隔離備份匯入均核對。排除 mock 事件、直接 focus 救援入口、以新空 context 推論舊庫及重跑普通版面矩陣；注入不是 Safari 自然故障，亦不替代 VoiceOver／真人／裝置驗收。

## 21. #15 獨立下載包與來源邊界

沿用未編譯改寫的靜態 Web bytes，以 Bun 原生 Archive 打包，既有本機主機隨包提供，不新增壓縮、HTTP 框架或 runtime 依賴。白名單與回應標頭抽到同一個 web-assets.ts，建置、主機及打包共用；靜態 `_headers` 由同一來源產出。政策也參與建置版本，避免離線頁繼續使用舊標頭的 cache。沒有改動媒體演算法、資料格式或時序門檻。

先拒絕未知檔／目錄、符號及硬連結才讀檔，再做公開內容掃描；建置寫入前也共用這個檢查，避免先沿輸出連結覆寫其他檔案。每檔雜湊、來源 commit／dirty 與整包雜湊分開記錄，壓縮後讀回核對。排除遞迴壓縮 checkout、只掃副檔名、先刪可疑檔再打包及自動 CI 發布，避免把私人資料帶走或繞過發布決策。雜湊不作簽章或來源可信證明；下載包不附使用者資料。

包內操作單及支援表明示需 Bun、尚無公開發行與真人／裝置缺口。公開 GitHub Pages 盤點無法排除同 origin 其他來源，因此本輪使用專用 localhost；專用 pages.dev 只作待核准的託管候選，不先建立資源。比較與回復取捨見 [發布準備](docs/RELEASE.md)，實際包與本機流程證據另記，不把 CI 或來源中繼資料寫成發布、隔離或真人驗收完成。

2026-10-28 補查發現 Bun.write 也會沿最外層 archive／checksum 的符號或硬連結覆寫另一端，因此在任何打包寫入前先逐一 lstat 兩個輸出；既有路徑只能是單一連結的一般檔案，懸空連結、目錄及其他類型一律拒絕。不能只查壓縮檔，否則 checksum 到最後才拒絕時，舊 archive 已被改寫；也不自動移除異常路徑。完整 CLI 回歸覆蓋兩個輸出各四種異常與正常重建，確認合成 sentinel 與另一份舊產物不變。這是本機既存路徑的預檢，不宣稱抵禦其他本機程式同時競態改寫輸出；應使用本聊天專用目錄。

2026-10-29 補查 #15：打包時拒絕連結仍不足以保護啟動後的 HTTP 讀檔。以獨立合成包重現，把合法 `main.js` 換成指向包外 sentinel 的符號連結，舊主機回 200 並傳回 sentinel 原文。主機現在每次 GET／HEAD 都用 lstat 核對包根目錄到白名單檔案：中間層須為真正目錄，末端須為單一連結的一般檔案，異常及缺檔統一 404。這也涵蓋明確啟用的既有測片路徑，不新增路由。排除只在啟動時查一次、只查末端及 realpath 後直接服務包外 bytes；前者漏掉後續誤換連結，後兩者漏掉父目錄邊界。保留 Bun.file 的傳輸方式與原標頭，不改媒體／SW bytes；此預檢仍不是對同時惡意改檔的本機程式之隔離保證。實際 HTTP 回歸見 `tests/unit/serveWeb.test.ts`，版本證據見 [#15 紀錄](docs/evidence/issue-15-web-package.md)。

2026-10-30 裸包文件引用補查：原回歸只核對操作指南的 `docs/evidence/*.md` 連結，漏掉八處指向未隨包提供的 `TECHNICAL.md`、手機測試清單及原始碼。現在核對隨包指南、證據與授權來源 Markdown 的相對連結；本機目標須在白名單內，來源庫專用內容改為明示「需連網」的固定 `c0ab39b` GitHub 連結，保留原歷史來源及驗收界線。排除為修連結而收進整份開發文件、原始碼與手機測試工具，避免擴大發布白名單或讓裸包看似能執行缺少的開發命令；使用者操作、恢復與支援證據仍隨包。本輪不改 Web／主機／manifest 或媒體演算法。

後續獨立審查 `f95a256` 的實際包另找到 `dist/web/THIRD_PARTY_NOTICES.md` 的五處斷鏈：根文件原樣複製到新位置，但來源測試刻意排除 dist，官方 checker 也只驗完整性。建置現在只為授權 Markdown 副本補回包根目錄的相對路徑，根授權與離線附帶文件保留；版本、SW manifest 與輸出共用同一份轉換後 bytes，不能修好連結卻讓離線校驗期待舊原文。seal／verify 共用 owner 直接檢查傳入包內全部 Markdown bytes 的既有 inline 連結，不讀 repo 推測產物；白名單、語法與主機路由不擴大。原八處固定連網來源仍保留，操作／恢復指南與 119 個本機連結可離線找到目標；新增來源與限制見同一 #15 證據。本次僅授權副本及衍生 cache／manifest 改 bytes，媒體、儲存及 UI 原始碼未改。

2026-11-02（#15，託管 QA 收據）：`scripts/response-receipts.ts` 在任何非同步讀取前建立唯一收據與 pending，重複 URL 分開保存 body；headers／body 各項完成即保存、寫檔錯誤逐筆留下，不讓掛住的另一項連帶丟失已知訊號；drain 以總期限收完期間新到的工作，任何錯誤都拋出 AggregateError。逾時先固定失敗收據，遲到回覆不得補寫或改標；只在頁面／context 仍活著時收尾，不要求產品延後釋放 Worker。排除只把 browser.close 往後移、覆蓋單一 responseError、只 await 一次 pending 快照或吞掉已關閉錯誤。新固定預覽整輪仍 failed：未找到人物分支結束 Worker 後，最後模型 body 無法讀取；所有 70 個回應已有終態收據、原函式與兩份離站下載各自通過。直接 HTTP 原始 bytes 與 CDP 文字 body 分開比較，不重編碼下載或改產品／CSP 來補綠。原輪缺逐筆識別，唯一根因仍不能回填；來源、工具探測失敗及限制見 [#15 收據續驗](docs/evidence/issue-15-web-package.md#2026-11-02-託管操作的逐筆回應收據)。

**V2（Phase 0a）將人物分析模型移出 Git 並於建置期依 SHA-256 快取（[#281](https://github.com/sunpochin/dance-stamp/issues/281)）**：像把 4.5 MB 重的大音響搬出倉庫，改在需要組裝教室時才從官方原廠拿同一型號、對過序號再放進工具箱，做好的教室成品（`dist/web` 與離線下載包）照樣 100% 附帶音響、完全不用連網就能用，但倉庫本身立刻瘦了 34,351 行。

技術決策：將 `vendor/mediapipe/efficientdet-lite0.tflite`（4.50 MB、34,351 行）移出 Git，維持 `vendor/mediapipe/LICENSE` 與第三方授權不變；`scripts/web-assets.ts` 新增 `visionModelUrl` 與 `ensureVisionModel(root)`，將模型落地至 `.gitignore` 已忽略的 `.cache/mediapipe/efficientdet-lite0.tflite`。`ensureVisionModel` 在寫入磁碟前先驗證 `binaryAssetHashes['person-model.tflite']`（SHA-256 `0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb`）再以含 `randomUUID()` 之唯一暫存檔原子換名，命中快取即 0 網路請求，並在 `build-web.ts`、`run-app.ts`、`verify-vs-save-tail.ts`、`dev-reload.ts`、`run-mve2-benchmark.ts` 與 `releasePackage.test.ts`（`beforeAll` 顯式設定 `35_000` ms 逾時以涵蓋冷啟動 30 秒下載上限）統一呼叫。取捨：把 4.5 MB 二進位抽離 Git 可降低 clone 與行數噪訊約 41%，代價是全新環境首次建置／測試需可存取官方 GCS URL（離線環境只需預置 `.cache/mediapipe/efficientdet-lite0.tflite`）；產出的 `dist/web` 指紋維持位元級一致。

## 22. #3 首輪成檔量測與手機測試入口

沿用 main 已有的原生媒體流程，不為可行性驗證重寫框架或帶入未合併的 #9。合成測片加入逐幀二進位時間碼，下載每段原 take 與 VS 後，使用本機 FFmpeg 與 Python 標準函式庫獨立解碼，核對配方起／中／末、漂移、編碼 fps、重複畫面與提示音。已知 200ms 偏移的負向自查必須拒絕；JS 時鐘僅作診斷，不當成成檔同步。選擇可機器讀取的色塊，避免新增 OCR／影像辨識依賴。

這是合成檔對配方的量測，實體相機、光學時鐘、聲音聽感及裝置保存仍須真機證據。長錄影測試沿用同一隔離資料庫，逐次核對媒體存在，不以清庫重開掩蓋遺失；原片及量測產物留 ignored output，公開只記匿名化數據。

本機伺服器以明確命令列連接埠優先、其次 DANCE_STAMP_PORT、最後 4174 的順序保留下載包與媒體工具兩種入口，避免佔用別的工作；預設仍是 loopback HTTP。2026-10-30 依使用者要求將預設由 4173 改為固定 4174，開發入口與下載包使用同一網址，避免與其他本機網站衝突。不採自動尋找空埠，因為換埠會改變網站資料所屬的 origin，使用者可能誤以為筆記遺失；舊網址資料須自行匯出／匯入，不自動搬移或清除。既有明確指定埠的隔離測試仍保留，歷史證據中的受測埠不改寫。共用產品白名單先複製，僅在明確測片模式加入固定合成路由，不污染一般主機與打包清單。手機區網入口必須明確設定 HTTPS 憑證；用七天測試 CA 並由使用者安裝信任，避免為取得相機能力直接對外部署或引入隧道服務。仍不提供任意檔案、目錄或上傳，拒絕憑證覆寫與不完整設定，私鑰不進 Git。

重現與限制見 [媒體驗證](docs/MEDIA_PROBE.md)、[本輪證據](docs/evidence/issue-3-media-feasibility.md)、[手機操作](docs/PHONE_MEDIA_CHECK.md)。無設備或 Safari 自動化未啟用均標記未驗證，不能觸發 iOS fallback；#3 在真機 gates 補齊前保持開啟。

首輪 24 組全部成檔並保存；20 組在右側呈現出 264–268ms 停格，G3 未過。原片對應區間約 46ms，合成後才停住。降低微小播放速率更新的有界實驗未穩定消除問題，已撤回，拒絕提高門檻或略過輸出前一秒來過關。後續整合與最新手機安排見第 21 節。

## 23. G3 解碼呈現與同版驗證

第 20 節為修正前基線。合成按鈕會讓來源播放器離開 viewport，本機 Chrome 的靜音來源雖然 currentTime 前進，drawImage 仍可能取得重複畫面。控制條件實驗中，持續訂閱實際呈現的影格就解除停格，無需移動播放器或改播放速率。

本輪測試期間 main 合併 PR #35，已在共用 timeline 為兩側各維持一個 requestVideoFrameCallback，並在畫好 canvas 後明確 requestFrame；不支援手動擷取時保留 30fps 自動擷取。正常、取消及錯誤會清理訂閱，rAF 仍保留共同時鐘與停滯檢查。此次直接整合該修正，不再疊加另一套訂閱或修改時間映射；沒有影格 API 的裝置仍須另做 G3。

驗收工具只觀察產品自己的影格回呼，不另掛訂閱而意外修掉問題。每段立即全片解碼、失敗即停；同版重跑三速度／三長度、十次 60 秒 capture→export、WebM、校正及取消／失敗恢復，核對回呼釋放及資料庫 Blob 與下載指紋。

拒絕提高 250ms 門檻、忽略前一秒、裁片或降低品質目標；也不引入轉碼套件、WebCodecs 或新框架。精確版本及結果見 [G3 證據](docs/evidence/issue-3-g3-composition.md)。手機依最新使用者安排，等桌面完整重跑通過後才安排。

交付前 main 合併錄影恢復、比較整合、備份與離線功能，本輪最終以 `e9e154a`／靜態內容 `2f1ec6b3335cd790` 重跑，不用中途 `cbc5dee` 的數據代替。分析器另將聲音事件限制於合法交集、末格呈現時間納入凍結，正負向自查仍須拒絕原停格／缺音／錯位；公開證據保留舊誤報與校正原因。

PR #34 的保存／音訊 PTS／完整匯出三項審查意見已納入：依預期媒體關聯找遺失檔，以共同 PTS 建立量測 PCM，90 秒用完整 ready 上界判定。用實際移除還原 Blob、僅平移音軌 PTS 與 100 秒收尾作反例，最終以分析器 v4 統一覆核，不能用弱化的檢查聲稱通過。

此固定版本的九組／十輪、WebM、正負校正及恢復共 24 組已通過，48 份持久化媒體與下載指紋一致；最長重複畫面 134.333ms、完整匯出上界 62.383 秒。這是桌面合成相機證據，手機及實體相機光學同步仍未驗證。

PR #41 審查再補 v5 完整性與本輪保存門檻：解碼長度和來源時間碼必須覆蓋合法交集，拒絕截短及重播補長；保存前後 ID 差集要有本輪 take／export，關聯及 Blob 內容均一致。全片來源時間碼亦依輸出時鐘核對，沿用 250ms 品質容差。24 組重新覆核、24 對關聯核對，另以真實 quota 證明成檔可下載仍不等於已保存。產品 runtime 與靜態版本未改。

## 24. #1 P0 Web 整合候選

從 main `0a8bbd6` 以獨立候選分支整合 #39／#40／#41／#45／#46／#48／#49，保留來源提交與舊證據歸屬，完成後以同一份 runtime 驗證並重建包，不自動合併 main 或發布。下載包與量測工具的主機入口統一為命令列 port 優先、環境參數次之，產品路由與標頭共用，測片路由只加入獨立 Map。排除以覆蓋分支或任選一側的方式解衝突，以免遺失錄影保護、可及性、快取版本驗證或包的來源校驗。

入口與隨包支援表明示桌面 Chrome 候選；Safari 的已知匯出／保存阻礙與 iPhone 暫緩分開記錄。這是使用者選環境所需資訊，不能把「桌面」字樣當成全部瀏覽器皆可用。最終整合證據須另綁候選提交與靜態版本，來源 PR 的通過數不直接相加為本版通過。


## 25. #11 慢速比較的音高與成檔同步

P0 整合靜態 `59fa4aa5134d6cbe` 的 0.5×／15 秒在 headless 與有視窗 Chrome 重現聲音早於畫面 104.6–124.6ms，成檔約 15.101–15.110 秒；既定工具拒絕，後續矩陣停止。去除靜音啟動旗標仍失敗，觀察音訊處理／輸出延遲只有約 5.3／16ms；把換速提前到定位前也未修好。僅關閉 `preservesPitch` 的有界對照降到 60ms、長度 15.034 秒並通過相同門檻；這支持音高處理是本環境的影響因素，不代表已定位瀏覽器內部缺陷。

最小修正於共用 `align` 設定比較音訊自然變調，故比較預覽、scrub 後續播放與 VS 使用同一行為；`operation` 原有 finally 恢復一般練習的音高保持。缺 API 時不建立假屬性。介面及開始指南明示聲音會隨比較速度變調；仍只輸出老師聲源，不改配方、音訊路徑、schema 或既有同步門檻。[preservesPitch 語義](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/preservesPitch)。

排除硬填 100ms 音訊延遲（不同裝置及路徑不固定）、縮短合法交集／略過首尾、放寬分析器、引入轉碼套件，以及保留無效的提前換速實驗。新回歸真正下載三速度輸出，另解碼驗自然頻率、老師聲源與失敗／取消後的原播放設定；完整候選媒體與裝置 gates 仍須分別驗證。


### WebM 啟播就緒與完整起點

`be00fdd`／`2cda4630fadf2da4` 的九組與同 session 十輪 MP4 通過後，WebM 以原 v5 測得首個聲畫差 110ms；獨立有視窗 Chrome 也重現，後段約 32–34ms。影音開始錄製前尚未真正呈現的等待被寫進初始時間軸，不能從已成檔或格式支援判定通過。

有界對照先等兩側原生影格才建立輸出，WebM 降到 45ms，卻讓慢速自拍起點缺 140.133ms，被完整性門檻拒絕；該作法不保留。改為先喚醒兩側解碼／音訊，再暫停並依同一配方重新 seek 到合法起點，才建立輸出與正式播放。`presentedFrame` 有取消及逾時清理，仍各側最多一個訂閱；缺 API 時退回原生 playing，該平台 G3 仍需實測。原時間映射、音高取捨、來源音軌、片長及品質門檻不改，不硬填補償或裁片。

未提交對照 `22c187ea10e457c2` 的 WebM／0.5× MP4 都通過原 v5，聲畫最大差 31／51.8ms，兩側起點誤差均 0；這是實驗 bytes，非 `be00fdd` 的新通過。新增準備取消、兩次播放拒絕、舊片保留及重試下載回歸；完整候選矩陣須從提交後同版重跑。量測 runner 預設拒絕未提交來源；實驗須明確指定 `--allow-dirty` 並在每筆記錄保留 sourceDirty，避免 Git head 被誤綁。

`efd0910`／`22c187ea10e457c2` 已完成提交後正式 24 組、同 session 十輪、18 組瀏覽器、獨立包與真正離頁／更新及三份 file:// 重播；完整數據與證據歸屬見 [媒體驗證的正式同版節](docs/MEDIA_PROBE.md#p0-整合候選的正式同版桌面證據2026-10-28)。本次僅補證據與 Safari 版本界線，runtime 未再改動；不重算舊實驗或降低原門檻。

## 26. #17 分類、動作庫與練習歷史（桌面候選）

以下保留原 #51 獨立候選設計；跨功能整合以第 29 節補充為準。

依 2026-10-28 當次授權在獨立分支實作 P1；不改動 #15、P0、人工／真機與發布門檻。沿用原生 Web、同一 metadata revision／IndexedDB 交易、既有重連及比較入口。Video 增加選填 teacher／danceStyle／recordedDate；Move 以 id、name、danceStyle、status、revision 保存，Marker 選填 moveId，一個動作可連多支影片的標記。狀態只有 wanted／practicing／learned，由人明確保存；take 次數與播放器事件不更改狀態。

搜尋直接掃描有筆數上限的本機白名單資料，NFKC 正規化、不分大小寫；關鍵字空白分詞採 AND，與舞風、老師、日期起迄及手動狀態共同篩選。老師與日期限定課程，舞風可匹配課程或所連動作；未填日期的課程不符合日期篩選。沒有另建全文索引、遠端搜尋或分類服務，避免第二份資料同步／migration；大量資料互動效能尚未量測。

歷史從所列 Marker 與既有 PracticeTake 老師區間相交計算：區間採半開邊界，點標記在 take 起點內、結尾外，同 take 去重並依 createdAt 新到舊。createdAt 只是練習紀錄建立時間，不宣稱相機拍攝日期。編輯／解除 marker 關聯會改變歷史視圖，原 take／recipe 不改；此語義在 UI 明示。排除額外 take→marker 外鍵及另一套播放器；從動作開片段、比較配方都重用既有載入、seek、take lock 與原片缺檔重連，缺片仍可讀標記和配方摘要。

交換與本機 metadata schema 提升為 v2，避免舊版 v1 白名單靜默丟掉新增資料。v2 能讀 v1，舊 ID、revision、筆記、take、配方及媒體不搬動；讀取只在記憶體升版，第一次成功編輯才在原子交易寫 v2。IndexedDB 結構仍為 version 1 的 metadata／media／chunks，沒有新增 store 或大檔 migration。交易取消、quota、多分頁衝突或未知格式必須保留舊資料；舊程式會拒絕 v2，不能宣稱支援降版。回復舊程式前需保留升版前用舊版匯出的 v1 備份及分開另存的影片，在另一個資料環境還原；不能覆蓋現有 v2 庫或清庫修復。新版本匯出的備份為 v2，不提供會丟資料的 v1 另存。

衝突副本沿用既有穩定 ID 政策，加入 marker.moveId 依賴閉包／重寫，先配置 Move 副本 ID 再配置 Marker。不同來源、同動作 ID 的狀態衝突及再匯入皆保留本機，動作副本只帶入對應 marker，不覆寫既有配方。移除動作由既有刪除預覽／取消焦點處理，只刪 Move 並解除 marker.moveId、增加 marker revision；不刪標記、take、配方、原片、VS 或 chunks。單純解除關聯同樣不碰媒體。

本候選驗證與限制見 [#17 證據](docs/evidence/issue-17-moves.md)。不擴成 #18 分享輸出、#19 拍點、AI 學會判斷、帳號或雲端，也不將尚未合併的其他 P1 schema 當前置。

## 27. #18 選定筆記檔分享（桌面 Web）

以下保留原 #50 獨立候選設計；跨功能整合以第 29 節補充為準。

2026-10-28：依使用者當次授權先做獨立 P1 工程；不把 P0、#15 發布或真實跨裝置前置判為完成。基線 main `0a8bbd62035cc90f4498cb82bde1f58de83c447b` 已含 #12／PR #37 的原子匯入與重連；#48 是未合併的補充測試，沒有工程依賴，也未引入本分支。第 4 節的檔案交換方案現在接入桌面介面；其他平台與外部傳送仍依實測記錄。

`createShare` 從各表逐欄建立新物件，不展開資料庫列後刪欄。使用者逐一勾 Video 標題／描述、Marker、take 或 VS；選 Marker 補其 Video／reference 描述，選 VS 只補 owning recipe／take／兩側原片描述，不拉入其他練習、其他標記或其他 VS。標題與時間必含，正文、老師、舞風、原檔名、拍攝日期預設不含；額外欄位另勾。move、節拍、任意未來 metadata、captureTiming、裝置狀態及位置都不自動輸出。允許的文字仍可能被使用者寫入私人內容，所以明示核對標題並提供實際文字與完整 JSON 預覽。

預覽的 File 是下載／系統分享的同一份 bytes；任一選項改動會清掉舊預覽並停用傳送。每次開啟都重設選取，避免上次允許正文變成下次預設。沿用 v1 的 10 MiB／各表 10,000 筆／正文 20,000 字元界線，另檢查縮排後實際 UTF-8 File 大小。take／export 必填 createdAt 使用固定 `1970-01-01T00:00:00.000Z` 佔位，不輸出原練習日期，也不讓重複匯出因時間變動產生假衝突；exportedAt 只表示匯出時間。原資料與舊備份不改寫。

驗證器接受 v1 backup／share，保留明確允許的三個 Video 欄位及 originalName，使接收後完整備份不遺失它們。分享永遠以 `dance-stamp-share-v1`／sourceLibraryId／table／原 ID 建立穩定 UUIDv8，即使空庫或同來源也重建；沿用第 18 節的完整衝突閉包、重匯冪等與單一 revision 交易。只在 ID 規劃完成後轉為本機 backup 資料；低階 merge 拒絕未規劃的 share。完整備份保留接收者 library 身分，恢復後仍可重匯相同分享。沒有 schema migration、alias 表或媒體複製。

接收端共用既有選檔、格式／大小／關聯驗證、完整內容預覽與取消優先的 modal。缺片仍留筆記，reference／take／VS 逐側實播及人工確認；選檔不自動信任同名或相同長度，短於 B 的示範拒絕，其他裁切／轉碼顯示差異，原時間不截斷。內容是否為正確原片仍靠人核對，未聲稱能自動辨識任意 VS；VS 重連不替換比較原片。確認後可從筆記開啟並跳標記，take 保持既有時間映射。

系統分享依 [Web Share API](https://www.w3.org/TR/web-share/) 檢查實際 File 的 canShare，只在使用者明確點按時呼叫 share，呼叫前不 await；取消／拒絕／失敗保留下載途徑。不包含 URL、帳號或連結，不顯示送達。排除完整備份直接分享、隨機 ID 導致重匯重複、全物件匯出、雲端 API／OAuth／上傳中繼、大 ZIP 及自動媒體辨識。影片另傳時的畫面／聲音／內嵌資訊與已下載副本不能撤回，分享前明示。

版本與測試限制見 [#18 證據](docs/evidence/issue-18-sharing.md)。同機隔離 context／系統 API stub 不代替真實跨裝置、OS 寄件或 Google Drive／Dropbox／iCloud Drive／AirDrop；未操作真人資料、相機、麥克風或雲端帳號，待 Claude Code 或使用者最終審查。

### 2026-12-31 分享預覽與過期草稿防護補強（#18 稽核）

**小朋友解說**：要寄出練習筆記前，清單現在也會用白話寫出你要帶走哪一段練習、快慢倍速、畫面有沒有翻面，還有疊影透明度，不用硬看程式碼才知道會送什麼。如果在分享視窗打開的時候，筆記在背景被更新過，按下「下載」或「交給系統分享」都會立刻把舊預覽清掉，並在視窗裡直接提醒你重新預覽，不會沒反應或誤傳舊版本。匯入預覽也會分清楚寫「分享筆記涵蓋影片」，不會讓人以為收到整份備份。

**技術取捨與修正**：

1. `#share-readable` 補列 `data.takes`、`data.recipes` 與 `data.exports`（含 `overlay` 透明度與中文化狀態標籤），仍透過共用 `line()` 以 `textContent` 渲染，避免將筆記文字當 HTML 執行，也不新增第二份資料篩選路徑。
2. `#share-system` 原先在 `shareDraft.revision !== state.revision` 時僅靜默 `return`，會留下舊預覽與可點按鈕；現改呼叫 `invalidateShare()` 並在 `#share-summary` 明確提示重新預覽。`#share-download` 在過期版本或 `a.click()` 失敗時也同步寫入 `#share-summary`（原 `#status` 位於 modal 後方不易察覺），同時維持既有例外傳遞與資料不變性。
3. 匯入對話框的 `#import-media` 依 `incoming.kind === 'share'` 區分「分享筆記涵蓋影片」與「備份影片」，不改動未涉及的儲存／媒體演算法或舊瀏覽器斷言。
4. 擴充 `tests/unit/share.test.ts` 覆蓋多份練習／輸出並存時的最小閉包、重複選取去重、`recording` 正規化為 `interrupted`、`take`/`vs` 原檔名排除與明確允許、缺少配方拒絕、不同 `exportedAt` 重匯冪等、`overlay` 外觀重匯、偽造 `mediaIncluded: true` 清除與 `__proto__` 拒絕。
5. 未納入本次改動的邊界：不變更 `validateBackup` 對 v1／v2 的相容契約，不新增雲端 API／OAuth／上傳服務；跨實體裝置與外部傳送途徑仍須實機驗收。


## 28. #19 手動拍點與拍數倒數

以下保留原 #52 獨立候選設計；本整合候選的 v2 與分享規則見第 29 節。

2026-10-28：依當次授權先實作獨立桌面工程候選，未宣告 #15、P0 或發布完成。沿用原生 UI、metadata transaction 與 v1 格式；新增 `beats.js`，由建置、伺服器白名單與 SW 指紋一起提供，不新增套件。

BPM 以來源音樂原速為準；第一拍為來源整數毫秒。Video 的可選 `beatGrid` 跟筆記保存，標記仍保存原秒數，八拍標籤由來源位置即時計算。新相機 take 留一份拍點快照；修改老師拍點不回寫舊 take、不改錄影時間映射、配方或影片 bytes。詳細公式及護欄以 [錄影比較](docs/RECORD_COMPARE.md#7-19-手動拍點與倒數桌面工程候選) 與 [資料格式](docs/DATA_FORMAT.md#12-19-可選手動拍點metadata) 為準。

表單明確保存、取消與移除；輸入尚未保存時阻止換片及新錄影，其他保存不清掉草稿。只有短交易成功才換設定，quota、取消及 revision 衝突保留舊資料與目前輸入。秒數／秒倒數不需要 BPM。沒有資料庫升版或搬移；舊 v1 缺欄直接讀取，拒絕壞拍點的整份輸入而非部分匯入。

拍數倒數先完成既有音訊啟動與 A 定位，提示音由同一 AudioContext 排程，文字讀同一音訊時鐘，完成才啟動既有錄影。取消會停止並斷開所有音節點；提示音只接監聽端，不接 VS 音軌。原有 #9 chunks、鎖、失敗保護及停止流程不重寫。倒數不能證明原生錄影／播放的取樣級同步，真人及路由驗收仍另計。

排除自動 BPM／曲目辨識、逐幀烘焙八拍字樣、第二套音訊 context、把慢速 BPM 寫回來源、依牆鐘累加拍號及自動 snap A：它們增加誤判或改寫時間語意，手動能力已足以校正。自動辨識留獨立後續。合成證據見 [#19 驗證](docs/evidence/issue-19-manual-beats.md)。

## 29. #1 Web 功能候選的格式與隱私整合

整合既有 #17／#18 工程候選時，沿用動作庫 v2；完整備份及新分享都輸出 v2，可讀 v1 backup／share。v1 合法的老師／舞風／日期及原檔名白名單也保留，分類依 v2 的字數與日曆日期契約驗證，不猜測或靜默省略無效值；格式不合就拒絕且保留輸入與本機原件。分享的穩定 ID 命名空間仍保留 `dance-stamp-share-v1`，讓同一分享內容從 v1 正規化至 v2 後不重複匯入。新分享仍不帶 Move、marker.moveId、節拍或未選欄位；接收者已有動作與私人資料保留。

分享關閉沿用 P0 的延後焦點流程，控制尚停用時也能在操作 finally 返回分享入口；沒開分享時不搶其他操作焦點。保留原始 v1／v2 範例及各來源證據的版本歸屬，不把單獨候選的測試合計為整合驗收。原儲存結構、媒體演算法及發布核准邊界沿用既有規則。


拍點整合保留 Video 與 take 的獨立 `beatGrid` 快照，完整 v2 備份往返保留，分享白名單仍預設排除。拍點標籤與動作名稱同時顯示，不犧牲既有片段關聯；離頁保護合併 beat 草稿、標記及分享確認框。新增 beats.js 只接共用 web-assets 白名單，建置／主機／SW／下載包同步取得，不維護另一份模組表。更新測試主機也共用此表與回應政策，使用專用 loopback 測試埠；測試控制路由不進產品。下載包另帶三份匿名功能證據，支援限制可離線查閱。


PR #54 審查實際重現：編輯動作甲或填新增動作時，點乙的編輯會直接覆蓋未保存輸入。現在追蹤本頁動作表單的 input；有草稿時保留名稱／舞風／狀態，切換提示先保存或明確取消，並回到原表單。只有交易成功或使用者取消才清旗標，quota／revision 失敗繼續保護；離頁保護亦納入草稿。排除每次切換直接覆寫、只靠按鈕 disabled、以及自動保存未確認內容；不新增持久化草稿或改 schema。

P1 整合沿用 P0 `efd0910` 的啟播準備／回到起點及準備失敗清理，不另建合成排程。分類、分享與拍點的資料／私密欄位規則保持；來源候選的量測仍只屬該 runtime，整合後另驗瀏覽器與媒體。

## 30. #1 Web 整合的正式驗證與資料規模

P1 受測 `587689d143bb1417ef48f083e5fe983a81af2c02`／靜態 `db129e273cf0039b` 另跑自己的完整 24 組與十輪，不能承接 P0 的數據。14 組整合流程、額外動作草稿原生離頁、裸包雙入口、同頁三功能、真正錄影離頁恢復／SW 更新及產品外重播均通過；完整證據見 [媒體驗證](docs/MEDIA_PROBE.md#p1-整合候選的正式同版桌面證據2026-10-28)。仍保留人工、實體媒體、Safari／跨裝置及發布 gates。

新增 `integrated-workflow.js` 真正由介面保存拍點／動作關聯、成檔與歷史、分享預設排除和完整備份還原。分享要裁去私人關聯，完整備份要保留，故不能只用同一份過濾後 JSON 自我比較；接收端另開空環境核對完整 v2 關聯且無影片。原片與輸出仍留 ignored output，不新增帳號、服務或依賴。

`notes-scale.js` 在獨立效能鎖與無媒體 API 的環境量測原生 IndexedDB 及真正 DOM 搜尋；每種資料 100／1000／5000 筆，最大 JSON 5,200,234 bytes，空白重建最多約 664ms、唯一命中約 30ms。搜尋前後 revision／內容指紋不變。這是本機一次量測，非低階手機、全部格式上限或持續負載承諾；沒有憑空建立新的速度門檻。暫不引入持久化索引、分頁架構或搜尋服務，保留單份原資料與目前掃描方式。

本次合入 P0 的後續文件並新增可重現驗證，不再改產品 runtime；最終乾淨包應與受測 587689d 的 15 份執行資源逐檔相同，來源 head 與 archive 校驗在 PR／release.json 另記，避免文件自我引用形成無窮重建。


## 31. 原 #58 Safari 環境對照（歷史版本界線）

普通新視窗與獨立 loopback origin 已能完成一般模式對照，不需要初始化 Profiles。新增僅供手動診斷的 `safari-storage-probe`，完全不讀產品 DB；用原生文字及 8 KiB 記憶體 Blob 分開定位私人模式錯誤，排除以清庫、檔案 materialize 或新增外部服務作為未驗證修復。每步 timeout 只界定診斷等待，不聲稱產品交易回滾。當前匿名證據沿用下載包文件白名單，離線閱讀支援限制時仍可開啟；診斷程式不進產品包。

一般模式當前候選真的產生並保存 MP4，關窗取回的兩支原片與 VS 均逐 byte 相同；原 v5 卻拒絕實際凍結 351.667ms、聲畫及完整長度，因此不擴大 Safari 支援承諾。保留目前 runtime 與原品質護欄，不重試已失敗的共用音訊時鐘／可見性假設、不把 JS drift 當成成檔驗收。完整版本及限制見[當前 Safari 證據](docs/evidence/issue-3-safari-current.md)。

後續以各秒不同頻率確認MediaElementSource原生對照確實缺來源0提示音，且後續音延遲360–450ms。已解碼BufferSource的1×／0.5×音訊對照保留首音，獨立新origin、有頁面執行識別且controller=none的15秒完整VS原型亦通過原v5，聲畫最大差73.333ms。這只是私有小檔原型：全檔解碼的長片記憶體、完整格式與取消恢復尚未工程化，正式runtime不變；排除直接照搬無界ArrayBuffer/PCM、固定補延遲及以HTTP雜湊代替實際執行版本。先前同輪無執行識別的兩份完整VS不歸因新路徑，詳見同一證據文件。


## 32. 原 #58 P0 可靠性修正交付

從 main `918d8d7` 整合 #55 `2372aa4`、#56 `6227ec9`、#57 `2f5998b`，再納入 #59 `99e62f1`、#60 `fe82329` 的停止順序與部分更新回歸，形成可一起檢查與打包的候選。Safari 當前證據、明確 v1 完整備份回歸與主機每次讀檔的連結拒絕各保留來源；不把各 PR 的測試次數相加為整合通過。整合後重跑原 check／hooks 與裸包 HTTP 邊界，精確 head／檔案數／校驗由交付 PR 與 release.json 綁定。

下載包白名單保留目前 Safari 證據，並帶入 #12／#15 的新匿名說明及 #13 更新證據界線；診斷工具不進產品 runtime。Web 的十份程式／畫面／樣式資源與 `db129e273cf0039b` 受測版保持相同，主機程式則有新的路徑防護，不能將舊 HTTP 成功直接移記為新版。本輪不改媒體配方、音訊來源、schema、支援範圍或品質門檻；未合併 main 或發布。

額外 G7 單輪量測綁 `2372aa4`，完整 60 秒合成上界 63,987ms、v5 通過；約一秒取樣的自有程序樹 RSS 最高 1,379,808 KiB，非精確 footprint／瞬時峰值／無洩漏或低記憶體壓力證明。AC 電源、熱警告查詢沒有實際溫度／電池數據。不能併入舊 24 組或當成整合新 head 的媒體量測，詳見 [#3 G7 紀錄](https://github.com/sunpochin/dance-stamp/issues/3)。

後續整合 #61 `d763d5f` 的真正部分安裝／SIGKILL／同profile離線重開回歸，保留來源提交與實際worker／測試SHA；此證據使用已提交合成筆記與不可播放sentinel，不能承接媒體品質或寫入交易中斷。裸包白名單加入[強制中斷證據](docs/evidence/issue-13-forced-install.md)，使MEDIA_PROBE內連結在離線解壓包也能閱讀；只增加文件，不把需要自有程序控制的測試工具塞入產品runtime，也不重用舊42檔校驗。最終包檔數／SHA仍由提交後release.json與PR綁定。

`verify-native-quota.ts` 補真正Chromium配額拒絕，而非再注入put例外；替換及新增交易均須trusted abort／QuotaExceededError、原生全庫／Blob完整保留，解除限制後同資料重試及同profile重開。31秒空間快取前置不能冒充拒絕證據，capture事件亦避免Promise先結束而漏收原生收據；原失敗輪保留。這項只新增工具與[匿名證據](docs/evidence/issue-13-native-quota.md)，不修改產品儲存行為，不宣稱UI／低磁碟／裝置通過；證據沿既有下載包白名單提供。

2026-10-30 另加選用 `--low-space`，沿用同一份 fixture、原生快照、失敗保留、重試與跨程序重開斷言。以本輪新建且上限 256 MiB 的 HFS+ 映像容納全新 profile，確認原生 IndexedDB 裝置歸屬，再寫自有 filler 取得 ENOSPC；不設定配額 override。磁碟 Blob I/O 的原生 DataError 與配額 QuotaExceededError 分開要求，不改預設配額斷言。排除填滿宿主磁碟、接受任意既有磁碟／profile、mock throw 與以 estimate 代替真實拒絕。啟動狀態不明或程序稽核／卸載失敗保留鎖；只在自有程序確認退出後正常卸載本輪映像。這是 QA 的有界檔案系統證據，沒有修改產品、資料格式、依賴、媒體門檻或支援範圍；實測結果與失敗輪沿上列證據分版記錄。

獨立收尾審查在 `27d72ef` 重現 attach 失敗／部分成功會誤放鎖，以及 ps 回 1 且帶權限錯誤仍被當成已退出。現在 attach 呼叫前先標未確認，只有成功才轉為已掛載；錯誤時保留鎖與映像，不猜測裝置或強制卸載。ps 另須 stderr 為空，不能僅憑 exit code 1 與空 stdout 宣稱成功。排除錯誤後盲目 detach 及掃描／終止其他程序。回歸直接執行工具的建立、填充、啟動、關閉與 finally，只替換 OS 邊界；本輪不啟動原生瀏覽器或承接舊低空間實測，細節見[獨立收尾審查](docs/evidence/issue-13-native-quota.md#獨立收尾錯誤邊界審查)。

後續乾淨 `fa6e69e` 已沿原工具完整重跑低空間及預設配額：各自替換／新增的真正拒絕、全庫保留、同候選重試與同 profile 跨程序重開均通過。22 份完整快照另獨立解碼所有 Blob／chunk bytes；26 個已知自有 PID、服務、override、自有 filler／映像及 nonce 均確認收尾，未碰他人鎖。工具與產品 bytes 未變，原生成功綁定受測 commit 與工具 SHA，後續文件 head 不冒充新實測；[固定證據與限制](docs/evidence/issue-13-native-quota.md#fa6e69e-乾淨工具原生補驗)保留各層驗收界線。

## 33. #3／#11 Safari 有界本機音訊候選

本節早期候選並非 Safari P0 完成證據：當時 1×／0.75× 的 15 秒成檔通過，1×／30 秒觸發 250ms 畫面同步護欄，0.5×／15 秒被原 v5 的覆蓋／漂移檢查拒絕；原始結果仍留在既有證據。2026-11-01 的八包有界解碼續修與三種速度 15 秒結果見[本輪證據](docs/evidence/issue-11-aac-queue.md)，不取代完整矩陣驗收。

原生 Safari 的 `MediaElementSource` 冷啟動曾遺失有身分的來源零秒聲音；AudioBufferSource 的小型原生對照能保留它。故 WebKit 比較合成改用 `local-audio.js`，練習及比較預覽直接播放同一老師片，不永久綁元素來源。Chrome 保持原 MediaElementSource 聲路，沒有縮短其長片、無音軌或 WebM 支援，也沒有新增必要服務或套件。其他 WebKit 瀏覽器僅套保守路徑，是否通過仍按裝置證據；iPhone 暫緩。

有界解碼只讀 Blob 小段，跳過視訊 mdat。一般非 fragmented MP4、單一自包含 AAC-LC（8–48kHz／1–2 聲道／1024-sample frame）為來源範圍；支援 stco／co64、固定或逐包 stsz、stsc／stts、v0／v1 的單一正常 edit，或前置空 edit＋正常 edit。拒絕多音軌、HE-AAC／SBR／PCE、加密、外部資料參照、特殊 edit rate、音訊 ctts、碎片化及不一致表格；MOV v1/v2 sample entry 與 WebM 尚未加入 Safari 相容解碼。無音軌的一般 MP4 明確輸出無聲；不能把有音軌的解碼失敗當無音軌。

| 應用配置／讀取預算 | 上限及拒絕點 |
| --- | --- |
| 單份 moov | 8 MiB，讀取前檢查；不整檔 ArrayBuffer |
| 音訊索引 | 250,000 包，typed arrays 約 4.77 MiB；表格一致性驗證後才取片段 |
| 每包 AAC／未交付 | 16 KiB／最多 8 包；真正 PCM 交付並 close 後才補包，尾端才 flush，不堆積全部壓縮資料 |
| PCM | 來源交集最多 60 秒、48kHz、雙聲道 float32，最多 23,040,000 bytes（約 21.98 MiB） |
| 解碼暫存 | 每聲道最多 1024 frames；每個 AudioData 立即 close；所選片段含兩包前置最多 2,900 包 |
| 結構／等待 | 最多 4096 個頂層 box／16 tracks；原生支援查詢、未交付等待、尾端 flush、錄影 start 各最多 10 秒 |

這些是應用可限制的配置與工作量，並非瀏覽器／作業系統總 footprint 保證；原片 Blob、兩側視訊解碼、Canvas、錄影器與輸出 chunks 沿用既有成本。長來源不是整支 PCM 解碼，但超過索引預算仍安全拒絕；Safari 不能藉此宣稱支援所有長片。選取／練習／原片下載仍可用，失敗保留資料且不默默回退壞聲路。

片段從 `positions(value,0)` 的 A+rL 取至 `comparison(value).durationMs*r`，AAC 以 edit list 與原封包時間戳定位；兩包前置僅恢復重疊窗，輸出固定 PCM 片段不含額外來源。fresh Destination／BufferSource 每輪建立；真正 recorder start 後留 10ms 排程前置，再啟播既有雙片時間線。這是排程前置，沒有減去裝置延遲、修改 offset、裁首尾或放寬門檻。自然變調率 r 與原配方一致。

取消／背景／錯誤會關閉 AudioDecoder queue，所有 AudioData 用 finally close，停止及斷開 BufferSource、清空 buffer 引用、停止目的端與輸出 tracks。每輪重新讀目前老師片，不留跨來源 PCM cache；舊原片、配方及前次 VS 沿用既有保護。解碼前置亦在匯出 try/finally 內，不能準備失敗後漏清理。

同一 AAC 片段的原生隔離顯示，每八包 flush 會引入短暫音量凹陷；只省略中途 flush 的診斷對照能消除凹陷，但沒有保留應用的八包上限，不能直接採用。現行改以 `submitted - outputs` 等待真正輸出，僅在整段最後 flush；輸出關閉後或原生錯誤都喚醒等待，取消／逾時沿用原期限並清除等待引用。依 [WebCodecs 規格](https://www.w3.org/TR/2026/WD-webcodecs-20261026/#audiodecoder-interface)，`decodeQueueSize` 計控制佇列，減少時仍可能有 codec 內部輸出未交付，因此排除只以該數字代替未交付額度的方案。原格式、PCM／封包預算、聲音排程與聲畫門檻不變。

排除整檔 decodeAudioData＋僅信 video.duration 的方案：容器資訊不足以限制 native 解碼配置，且長片會配置全部 PCM。也排除 ffmpeg.wasm、雲端轉碼、換輸出副檔名及固定裝置補償：代價大或不能處理已知來源問題。採 [WebCodecs AAC 封包／設定契約](https://w3c.github.io/webcodecs/aac_codec_registration.html)與原生 AudioDecoder，依 [WebKit 的實作說明](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)先檢查支援，實際能力仍以完整下載檔驗證。

單元、瀏覽器與版本綁定的原生結果見 [Safari 音訊候選證據](docs/evidence/issue-3-bounded-audio.md)。需要 Claude Code 或使用者獨立審查；#1／#3／#11 與未測 gates 保留，不合併或發布。

審查續修保留兩個不同時間邊界：MP4 正常 edit 的呈現起點與 AAC 封包解碼起點。前置空 edit 期間保持零 PCM；提早解碼的封包仍供重疊窗暖機，但不得複製進正常 edit 之前的靜音。排除只平移所有封包而忽略 edit 下界的方案，因為它會把已丟棄的來源聲音洩入空白。

BufferSource 的 AudioContext 時鐘不會等待 `video.play()` 或視訊短暫停滯，因此有音訊的相容匯出逐次比較實際音訊起點後的經過時間與既有老師時間線；沿用 RECORD_COMPARE 的 G2 限制，超標先拒絕，且在片尾成功判定之前檢查。音訊 context 未運作也拒絕，前次 VS 與原片保留。一般預覽、無聲來源與 Chrome 元素音訊仍走原時間線。選擇拒絕已失同步的輸出，暫不增加另一套速率控制、硬 seek 或固定延遲補償；這項防護不宣稱修好了原生 Safari 的短片覆蓋或長片品質，完整矩陣仍待重驗。

原 v5 逐格追查進一步確認 eb8f10d 的三份原生15秒片最早老師碼1／自己碼0，0.5×片的實際視訊跨度少108.333ms，即使容器時長與來源末格看似正確仍不完整。下一步核對第一次擷取與啟播／停止時鐘，詳見上述證據的逐格追查節；尚未把假說改成產品排程，也不修改來源邊界或分析門檻來取得通過。

Safari 候選的相對驗證連結也必須能離線讀取，因此下載包明列加入其匿名證據文件；程式模組仍只沿用 `webFiles`。包內指南及媒體規格的本機證據連結另由單元從實際 Markdown 推導並核對白名單，避免只測清單自身而漏掉新增文件。排除遞迴打包所有文件或 output 的方案，保留公開內容與明列路徑邊界。下載指南同步移除已完成的一般視窗設定等待；這不擴大支援，與 PR #58 的修補整合另見第34節；不代替原生品質、人工審查或發布核准。

13976bb／adbe8eb1d6acfd09另完成自己的Chrome headless原24組合成錄影→匯出回歸，原v5全通過，48份下載均完整解碼並留指紋；最大聲畫差88.333ms、最長完整匯出上界64,003ms。十輪保留同一資料庫並逐輪導航，沒有改排程或品質門檻。這補足新候選的Chrome完整回歸，不延伸為Safari、無重載常駐資源或實體驗收；來源、範圍與數據見上述證據。

原生續測已排除只等Mac解鎖的前置：e0acf88的半速啟播兩次被原100ms護欄拒絕，30秒檔的完整覆蓋成立但完整耗時未量測；私有呈現等待原型修正首格後，容器尾端仍超出原容差。後續f88c28d候選以影格metadata判目標，在currentTime=0而metadata仍為舊0.1秒時原生逾時，未建立輸出。單元模型與真實呈現分開，沒有將私有時鐘假說或裁切當修復；細節與未過項見上述Safari音訊證據的新續測節。

eb21064後續原生單輪0.5×／15秒通過，但兩側起點覆蓋仍貼100ms邊界；1×／30秒容器30.105秒仍失敗，不能承接為完整矩陣。私有先停輸出軌、取消timeslice、提前送起點影格三種對照皆否決：前後兩者未改善長度，無timeslice更只解碼到約16秒畫面。產品保持未採用這些猜測；精確來源、耗時及v5結果見同一證據，不裁片或放寬分析門檻。

## 34. #1 Safari 候選與可靠性修補整合

從同步 main `918d8d7aa814533823522e3d4e0ab18df75cb212` 建立獨立候選，保留 #58 `2d313027c28ebc1d4f7cfd03177fbb8141fd7d23` 與 #62 `13976bb83e259be699f7c822cc125850e776f81e` 的完整提交／來源歸屬；交付前再納入 #62 新增的文件提交 `676ba501914f278ab1aa0d2c40990f9a0bff23ae`，不覆蓋較新證據。主機逐次拒絕連結、完整備份、編碼器停止、部分更新／強制終止及原生 quota 回歸全部保留；`local-audio.js` 仍由同一 `webFiles` 提供給建置、主機、SW 與下載包。空 edit 靜音與獨立音訊時鐘的100ms拒絕不變，不另設時間線、不改 G2／G3／v5 或資料格式。

衝突只合併指南及明列打包依賴，排除只選單邊來源覆蓋另一邊及遞迴收集 output。打包回歸從所有隨包操作指南推導本機匿名證據連結，另核對新模組確實由共用資源表進入下載包；不維護第二張 runtime 清單。免費主機資料仍屬2026-10-28查核，未藉文件整合宣稱重新查價。

14份建置資源以 #62 的提交內容及主回歸 state.json 指紋逐 byte／SHA256 核對，只有相同資源的原證據可保留其受測來源；主機防護另跑既有 HTTP 回歸。來源 SHA、整合 head、實際測試 head 與未完成 gates 分開記錄於[整合證據](docs/evidence/p0-safari-reliability-integration.md)及交付 PR，不能把未完成的主24組寫成通過。合成矩陣不代替 Safari、真人、實體／跨裝置或獨立審查，iPhone 暫緩；未合併、發布或關票。

整合後新增音訊模組使 SW manifest 從11份增為12份，故排除僅由相同storage原碼承接舊更新測試的做法。主聊天在乾淨9d483e0以未修改工具重跑真正部分安裝／SIGKILL／同profile離線重啟，原生cache、舊殼、已提交筆記與完整sentinel保留；精確來源與限制見上述整合證據。沒有改動更新策略、清除殘留cache或把不可播放sentinel當成媒體品質通過。

審查續修讓強制中斷與原生配額兩支 QA 工具共用平台適用的暫存位置：macOS 保留既有 `/private/tmp`，Linux 使用 `os.tmpdir()`。不建立不存在的 macOS 目錄，也不改成每輪各自的鎖；前者讓 Linux 在瀏覽器啟動前失敗，後者會失去跨工具互斥。原子取得、nonce 所有權與只清理自有程序的規則不變；產品 runtime 與資料格式未改。


### PR #63 最新候選的 QA 收尾審查（2026-10-29）

審查從 `e0acf88391c31ce75a5419d80a1e77691b316eb3` 開始；期間 PR #63 經來源更新至 `ebdbe5c` 後由其他操作合併為 main `38e6cf9`，本聊天未執行合併。本修正從同步 main 建後續分支，保留平台暫存目錄修正；兩個收尾缺陷仍存在。審查發現兩個共用鎖風險。強制中斷工具原本即使 `stop()` 查核／退出失敗也在 finally 刪鎖，且主程序已退出時未查殘留群組；原生 quota 工具則可能先清掉 context handle，再因 CDP／ps 查核失敗離開，讓 finally 誤判可以放鎖。兩者都會讓下一輪驗證與尚未確認退出的瀏覽器重疊。

現在只在已知自有程序群組全數退出且 nonce 相符時放鎖；無法證明收尾便保留鎖、失敗狀態與原始紀錄，不掃殺其他程序。已退出主程序的群組只做唯讀查核，殘留時不再憑舊 PID 發訊號；owner 記錄讀取失敗亦須完成自己的主機收尾。排除以 `context.close()`、主程序 exit 或清掉 handle 代替全程序退出證據，也不以捕捉錯誤後繼續刪鎖來取得表面成功。

`mediaProbeCleanup.test.ts` 直接執行兩支工具的真正收尾程式，僅替換 OS／檔案／CDP 邊界；涵蓋程序稽核失敗、主程序已退而群組殘留、正常結束、nonce 變更與 owner 讀取失敗。故障測試不啟動瀏覽器或操作真實共用鎖。產品 `web/`、媒體時間線、SW、資料格式與 G2／G3／v5 門檻均未改；Safari、人工、實體／跨裝置與發布驗收仍按各自證據保留，iPhone 暫緩。

### PR #66 續審：已確認未啟動的程序不可留下空鎖（2026-10-29）

`b423027` 的保守收尾在 spawn 被作業系統拒絕、從未取得 PID 時仍保留 child handle，導致下一輪被一份已無瀏覽器可清理的自有鎖擋住。本輪以 Bun1.4.4 對不可執行的合成文字檔實際取得 EACCES、pid undefined、close code −13；沒有啟動瀏覽器或 HTTP 主機。新增回歸先重現未放鎖，修正後明確拒絕仍標失敗並保留原始錯誤，只釋放確定沒有程序的自有鎖。

啟動時固定追蹤本次 ChildProcess，先記錄 spawn error；只有該 handle 仍屬本輪且沒有 PID 才清掉它，waitFor 直接傳回原錯誤。已有 PID 的錯誤仍交 stop 查整個群組；只有無 PID、沒有 error 的未知狀態亦留鎖。排除「沒有 PID 就一律放鎖」以及清掉 handle 後繼續讀 global child 的方案，避免漏掉未確認程序或以 TypeError 掩蓋原生啟動失敗。正常啟動、群組退出及 nonce 驗證政策不變。 原工具另以修正工作樹實際跑過不可執行檔：EACCES 仍 exit 1，自有 nonce 鎖釋放、本機 HTTP 入口關閉、沒有瀏覽器或媒體啟動；工具 SHA-256 f4c8eb229e55dca2e62f00f7c3f5b80d66e1aee278ac83060358382dccaa9953，歷史正常強制中斷結果不移植為本次新測。

續審只改 QA 啟動／收尾與直接回歸，產品 Web、SW、資料格式及 G2／G3／v5 不變。原生 Safari 已解鎖續測，新的直接結果依 [PR #67／98fb551](https://github.com/sunpochin/dance-stamp/pull/67) 的獨立版本證據；不能把本次單元或 CI 當作已修好原生起點等待、尾端長度或私人儲存。整合候選後續須保留該新證據，不回寫「等待 Mac 解鎖」的舊現況；iPhone 仍暫緩。

## 35. #3／#11 起點影格等待候選（接續 #62，原生續修）

f88c28d 的原始候選在 Safari 匯出暖機先等兩側真正前進的影格，再暫停回到配方起點；回零時同時等待 seeked 與目標呈現影格，兩者先後順序均可。影格訂閱須先於 currentTime 寫入，且不能因 seeking 尚為 true 丟掉已到達的目標格。只有兩者完成才繪製第一張 Canvas 並進既有 recorder／音訊啟播。Chrome、普通 seek／預覽及配方時間映射維持原路徑，未增加固定等待、偏移補償或片尾補長。

該版單元在修正前重現提早完成，修正後驗證舊暖機格不會解鎖起點、反向事件順序、取消與 native 訂閱／seek 例外的清理。這只處理等待契約；30 秒同步與半速覆蓋／漂移仍須原生逐檔確認。原 v5、100ms／250ms 與完整矩陣門檻均保留；沒有把此單元結果寫成 Safari 媒體通過。未改用新時鐘或減少 playbackRate 寫入猜測修復長片，因為仍缺受測新版的原生追蹤。


2026-10-29 原生續測已否定 f88c28d 的嚴格 metadata 條件：乾淨來源／靜態 0379406c3618c580、controller=none 的 Safari 27.0.1 中，兩側 seeked 且 currentTime=0，self 的唯一呈現通知仍報 mediaTime=0.1；暫停後沒有第二次通知，15秒逾時且尚未建立 recorder。保留此失敗與舊門檻。續修改為同時等待 seeked 與一次呈現通知，兩事件可任意先後，之後再由既有 align 重畫 Canvas；不把過期 metadata 當成像素驗證。暖機真正前進的條件與取消／例外清理仍保留。

此選擇依據實際原生事件順序；[rVFC 草案](https://wicg.github.io/video-rvfc/)也只描述最近呈現的 metadata 與盡力同步，沒有保證它可當暫停 seek 的像素校驗。排除不等呈現通知、固定延遲、重新 play 推進來源來解除等待；後兩者會引入錄影起點／片長變化。單元重現兩種事件順序且過期 metadata 不再卡住，但不宣稱實際首格或完整輸出已通過。主聊天統一操作原生 Safari；本聊天未啟動媒體測試或取得媒體鎖，完整矩陣／十輪仍待同一受測版本逐檔驗證。


## 36. #3／#11 Safari VS 的原生 WebM 專用候選

2026-10-29 主聊天以乾淨 eb21064 為基底、execution webm-eb21064-f6458c357387 的私有單次1×／30秒對照，僅限制既有 recorder 的候選為 WebM／VP8／Opus，保留 start(1000)、原音訊／停止與原 v5。真正成檔及產品下載逐 byte 相同，原 v5 通過；完整解碼末端30.0175秒、901格、30音／30閃，來源完整覆蓋成立。這只支持把此路徑工程化，不能移記為正式新 head 的完整矩陣或十輪通過；產品外原生重播仍待該工作串記錄。

選擇已存在且有 [WebKit 官方支援](https://webkit.org/blog/16574/webkit-features-in-safari-18-4/)的原生格式，不新增轉碼套件或必要服務。`record()` 只增加一次性 `{webmOnly: true}` 選項，由 localAudio 的 VS 呼叫；不改相機1秒 chunks、一般 Chrome 或復原格式順序。專用模式只詢問並嘗試 `video/webm;codecs=vp8,opus`，不支援、建構或 start 拒絕就明確停止，不能退回已有原生成檔缺口的 MP4 或未驗證 bare WebM。原片、配方與前次 VS 沿原 finally／失敗路徑保留，檔名沿真實 MIME 成為 .webm；既有無音軌來源仍輸出真正無聲。

採小型明確選項而非全域更改候選或 UA 分流到第二套 recorder，才能保留相機／Chrome 的既有序列、編碼 error、原生自動停止、尾塊、取消與重試的同一份清理。兩個格式回歸在 eb21064 原碼副本先失敗，修正後驗證選項只作用當次、普通 MP4→WebM 退回仍可用、專用拒絕不試 MP4及編碼 error 後 head／tail完整。原 local-audio 瀏覽器回歸另加入三種原生格式拒絕、原片／舊 VS 指紋、資源釋放及專用候選斷言；是否實際執行另列，語法／單元不冒充 Chrome 或 Safari 媒體證據。

此前停止輸入軌、取消 timeslice、立即重畫起點的私有原生對照均失敗，未納入正式 runtime；原 v5、100ms／250ms、90秒完整耗時及覆蓋／漂移門檻完全保留。完整失敗與原型來源見[證據](docs/evidence/issue-3-bounded-audio.md)。iPhone 暫緩，不合併、部署或關閉 P0 gates。


41b3023／f81d1c69861fa21e在真正Chrome156.0.8078.49原聲路另完成無相機入口、三速度自然音高及匯出失敗／WebM重試回歸，14份新下載逐檔完整解碼；四份失敗後舊VS與基準bytes相同，原片前後指紋相同。WebKit工程分支則在該Chrome引擎等待native start逾時，原生事件於stop呼叫後才出現；這不等同Safari失敗。首格、音訊及兩者prime的私有對照仍逾時，移除start gate的私有對照只到基準成檔，後續工具fetch(blob:)遭原CSP阻擋，未全過，全部未採用。正式web/維持41b3023；後續僅修正測試工具直接讀File／已保存Blob做相同bytes及URL斷言，不放寬CSP，也未聲稱工程分支已跑通。原生Safari矩陣／十輪仍由主聊天續驗。

整合續審另以隔離 Chrome 的真正 FileList 執行原 chooseFile（只替換解碼邊界、不啟動媒體）：input 在 finally 從1件變0件，證明 QA 於成檔後再讀 input.files 仍會失去來源。local-audio 回歸改在原生 change 擷取階段保留 File，之後直接讀該 File 及已存 VS Blob，URL／完整 bytes 斷言不變；不改 CSP 或產品選片。這個 DOM 邊界重現不代替仍未過的 Chrome WebKit-UA 完整工程分支。

正式41b3023／f81d1c69861fa21e已由主聊天完成自己的原生Safari27.0.1半速15秒單輪：14份資源與目前建置指紋相同、產品下載與native chunks逐byte相同；原v5全解碼454格、15.026秒、8音／8閃、最大聲畫80ms、三點[0,-33.333,0]ms／新漂移0及完整覆蓋通過，完整匯出上界15,399ms。仍保留逐格配方最大100ms、內容時鐘差133.333ms與各版本失敗，不擴寫成每格≤100ms或整體穩定。本檔網站外播放、正式完整矩陣／十輪仍待驗，與私有30秒原型及Chrome工程分支分開；runtime保持41b3023，詳見同一證據文件的新正式單輪段落。


### 非同步 start 通知不可成為輸入閘門

41b3023 的 Chrome 工程分支曾等到 stop 才收到 native start；MediaRecorder.start() 成功回傳只代表接受錄製，通知在平行收集資料後交付，不能讓音訊／影格等通知才開始供給。正式續修只在 localAudio VS 移除此等待，仍先同步完成原 record(stream, undefined, undefined, {webmOnly:true})，才沿既有10ms排程及兩側播放。同步不支援／建構／start拒絕、非同步error、done／stop尾塊與finally清理沿原路；未改共用recorder、相機回呼、Chrome聲路、時間戳、來源起訖或100ms／250ms護欄。只移除main未使用的audioReady匯入；解碼器內的有界等待保留。

採用前，精確私有main SHA256 5b75942873f8202663badab32dabd4889243f8223d000131c9611aff720a568c 已在真正Chrome通過本機音訊、時鐘拒絕／恢復與非同步編碼錯誤短回歸，另由主聊天在真正Safari同頁依序完成1×30秒及0.5×15秒，均通過原v5。這些是私有來源證據，正式新增版本仍須各自重跑，不承接成矩陣／十輪通過。採用的產品變更只多清除unused import及過時註解，沒有加入prime影格、固定補償或新停止策略。

瀏覽器回歸在原3秒基準延後交付真正native start通知一秒，原生資料流持續，斷言BufferSource.start與正式reference playing都先於通知交付，且事件isTrusted；不派發假start、不增加影格請求。舊VS與來源指紋在change擷取階段用Map保留File，避免產品正常清空input後誤判；沿用PR #72的最小QA修正，不放寬CSP。三種格式拒絕、解碼拒絕、取消及重試仍須通過；真實瀏覽器執行及限制另記證據。


正式6f7f89a／14f503e0971a9ab8的真正Chrome短回歸已全過：延後真正start通知後音畫仍先供給、三種WebM同步拒絕與取消／重試、獨立編碼error恢復、原100ms時鐘護欄拒絕及普通Chrome無相機5秒入口。8份成功輸出全片解碼，其中6份有聲工程WebM沿原v5全過（最大聲畫50ms／完整匯出3562ms），1份無聲及普通Chrome原聲路另完整解碼；產品下載與native chunks相同，負向raw保留。36個自有程序及4個profiles退出後已釋放服務／nonce。這不是正式Safari九組／十輪，完整原生驗收仍由主聊天續跑，細節見同一證據文件。


## 37. #3／#11 WebM 尾部完整性與保存前片長守門

整合ef114988／c895264的原生Safari正式矩陣前六案通過，第7案1×15秒被原v5拒絕：451次requestFrame、約15.024秒timeline，下載卻只有422格／14.055秒，尾部來源覆蓋-1033.333／-1000ms、15音14閃。產品load讀回14056ms仍成功保存，因為只驗可解碼與正片長，沒有對照配方交集；新修正不能覆寫這份正式失敗或把後續私有結果接成矩陣。通過的第1、4案也有空尾dataavailable，因此不以空事件本身判壞，不拿BlobEvent.timecode當成檔末PTS。

主聊天精確私有recorder SHA256 0e463ca1020e201aeaf13bed36473c22a8b5cccb866f75e84671f397fb0d8824只讓webmOnly呼叫start()，其餘仍start(1000)。同頁1×15→30→60秒原v5全過，下載與native chunks相同；這是WebM寫入器自己的新證據，不能借用先前失敗的MP4 no-timeslice假說，也不代表穩定性通過。正式候選採此最小條件，VS不需要逐秒持久化，相機／普通Chrome及WebM格式備援仍逐秒落盤；沿原stop／error／最後dataavailable收集，不加requestData、固定等待、補長或第二套停止策略。

新VS讀回後、清除驗證播放器及替換／保存舊VS前，核對未取整validationVideo.duration毫秒與comparison(value).durationMs；非有限值或差超過原100ms就拒絕。診斷整數沿舊格式，不能把四捨五入當額外容差，也不能用timeline實際耗時取代配方合法交集。原finally清掉新URL／播放器、音源與tracks，舊outputBlob、連結及保存資料還未修改。此為必要片長守門，不能取代獨立全片解碼、視訊首尾覆蓋、聲畫、漂移或250ms內容時鐘門檻。

回歸使用前次真正成檔的3秒WebM bytes替換本輪4秒輸出的資料，讓原生播放器正常讀出較短片長，沒有偽造duration；拒絕後比較兩側File／舊VS完整SHA256與URL、保存筆數及資源釋放，同頁重試真正4秒成功。先在乾淨4bd48ca的精確私有候選以真正Chrome跑原本機音訊／格式／取消回歸及新短片拒絕，4份輸出全解碼，其中3份有聲原v5全過，無音軌來源仍無聲；每次start前驗證合成Canvas stream及禁止真實媒體要求。正式版本的原check／hooks與必要Chrome回歸另記，原生完整矩陣／十輪仍待凍結後重跑。


正式9bb26d0／16a65c24d89bb5df的必要Chrome回歸已全過：單塊WebM、真實較短bytes讀回拒絕／全指紋及保存筆數保留／同頁重試、原格式與取消／靜音、時鐘拒絕、編碼error恢復及普通Chrome5秒原MP4流程。9份成功輸出全解碼，其中7份有聲工程WebM原v5全過（最大聲畫60ms／完整匯出4206ms），實際產品下載與native chunks一致；每次start前確認受控合成stream，普通Chrome仍傳1000。36個自有PID及4個profiles退出後已釋放server／nonce。正式原生完整矩陣／十輪仍待整合凍結後另跑，全部原失敗及私有來源界線見同一證據文件。

## 38. 整合16bd7ca的同版Chrome與儲存證據

本節維持16bd7ca受測與84a85fd文件交付時的歸屬；其後的6f7f89a啟動順序續修另依新整合head驗證。

乾淨16bd7ca／fe23327aa3da26c5由根聊天用原media-feasibility／run-media／v5完成24組、48份下載，並用原download-playback在產品程序停止後，以新Chrome/file入口播放三份實際MP4／WebM／校正檔到ended。原quota及部分安裝強制SIGKILL亦在同版重跑；本聊天只讀核對原案例、全部下載SHA、11份完整儲存快照與兩個工具來源，不改runtime或分析器。數據、來源指紋與清理界線見[同版補驗](docs/evidence/p0-safari-reliability-integration.md#16bd7ca-同版補驗)。

只補匿名文件及指南，14份Web資源保持受測版；排除把文件head冒充影音重跑、下載指紋代替最終IDB逐份bytes、每輪導航的十輪宣稱無重載常駐，以及RSS加總當峰值／無洩漏。正式WebKit-UA分支失敗與尚未採用的私有5b另列；Safari／新VS救援、人工／實體／跨裝置與iPhone暫緩的界線不變。後續乾淨包／check／CI識別由PR72綁定。

## 39. #1／#3／#9 擷取完整性與未完成原片保護

345b2d1／fe4bf7952cad2421的新Chrome原24組在矩陣9案及穩定前5輪通過後，第6輪停於原save的「輸出長度不足」。實際相機take是876,089 bytes、H.264無音軌28.030933秒／841格；沿原分析器影格函式讀出素材碼93→933連續，素材本身1950格／65秒，停在素材中途。原工具在斷言前未回傳diagnostics，尚未下載該VS；隔離context已關閉，不能假稱取得原失敗VS或captureTiming。另一次有完整觀測的60秒控制實際UI為0→60秒／1×，正常錄59.996秒並通過原v5；它不證明原截斷根因已排除，也不拿來補十輪。

獨立的原生早停控制已證明保護缺口：同一舊版15秒配方，原生stop真正結束在1.197秒，仍被標ready與「已錄好」。capture原先只看老師到終點／取消／chunk錯誤，recording.done只處理拒絕，沒有處理提早成功；VS以實際自拍交集輸出可能正確，不能靠改匯出等待、格式或音畫門檻掩蓋原片不足。

修正只在新擷取owner處理成功done：本輪尚未要求stop且未取消時，中止該輪並標未完成；stopRequested先於recording.stop及releaseCamera，仍等最後資料與chunkQueue。片長依captureDuration(recipe)預期，沿原media-feasibility.js的decodedDurationMs > seconds×1000−500下限；不是G1規格新增的±500ms，也沒有新增超長上限。loadCandidate的beforeCommit先確認新片，短缺達原下限時不替換舊self URL、take／下載／配方或finalize ready；全域load與合法短中斷片段恢復不改。

拒絕後保留原始chunks與中斷工作記錄，另以「下載未完成原片」保留本輪bytes，避免為保全新片而撤銷舊take下載或VS。救援連結只綁本次asset；明確且成功刪到該asset的take／video才撤銷URL，取消、無關刪除、普通換片或重試都保留。排除重置資料、替換舊片後回補、先finalize再降級狀態、全域改load及更換相機編碼／Safari VS管線；finalize會清chunks且markStoppedTake不降ready，必須先拒絕。

回歸以真正native early-stop與其成檔短bytes作控制，不假造duration或完成事件；檢查舊筆記／take／recipe／VS完整指紋及URL、chunks與部分原片相同、原生停止與資源釋放、同頁重新錄完整，另驗救援刪除生命週期。執行結果與精確版本另記[擷取證據](docs/evidence/issue-9-capture-recovery.md#擷取完整性續審)。原格式、1000ms相機分塊、時間映射、Safari VS與原v5不變。新乾淨head仍須從頭跑24組，#69 pending-write未驗不由舊default中斷通過替代；iPhone暫緩，不合併／發布。


同一工作樹的針對性完整性回歸、原capture與capture-drain已全過；前者同頁依序原生早停、真短bytes、正常15.001秒重試及救援刪除生命週期。新QA每take唯一檔名，四份實際檔逐次Node完整hash與頁內Blob相同並完整解碼；原命名碰撞／被覆蓋的首early證據缺口仍記錄，不補造下載收據。原check408／1551通過；這些來源標dirty，不承接成乾淨head24組或Safari產品驗收。


## 40. #13 未提交寫入中斷工具整合

#13 後續沿用同一個程序所有權／重啟工具，以選用 `--pending-write` 補原生筆記＋Blob 交易未提交時的中斷案例。原生 keep-alive 讀取只延長待提交時段，必須先看到兩個 trusted put 成功、交易內候選 metadata、產品 Promise 未完成，才強制終止；同 profile 重啟比對舊資料，再以相同候選重試並重新開啟。排除另建程序管理器、以正常 close／注入 abort 冒充崩潰，以及由更新下載中斷推論資料交易可靠性的方案；這項不改產品儲存實作，也不證明提交瞬間、chunks、斷電或低磁碟。各情境的來源、結果與限制見[強制中斷證據](docs/evidence/issue-13-forced-install.md)。

乾淨 `9e69034`／`4651fae419d8d9c8` 已沿原 runner 從頭完成 default 與 pending-write：新版授權 manifest 的候選 1／12 真正 SIGKILL 後，同 profile 離線取回完整舊殼及資料；兩個 trusted put 未提交時 SIGKILL 後舊值保留，同候選重試與第三程序重開斷言通過。51 個已知自有 PID／5 群組、兩個服務與 nonce 均獨立核對收尾。原始指紋、逐 byte 檢查及第三份 snapshot 未另序列化的限制見同一證據新增段落；只補受影響的更新／交易中斷，不承接舊 manifest、低空間或媒體矩陣，也不修改 runner／產品。


整合精確來源566f04a時逐段保留PR #66既有PID有效性、spawn error／無PID證據、已退出主程序仍查群組、nonce失敗後主機收尾等保護；沒有整檔覆蓋。摘要使用已記錄的scenario／candidateVersion，不把情境判斷摻入共用finally。產品web／schema／套件與靜態1aa1ae164c31d690不變。整合當時原生pending-write與此工具修改後的default情境均待固定乾淨head另驗，不由16bd7ca歷史default通過替代；沿原check及真實收尾故障單元驗證整合結果。


## 41. 同版Chrome再驗證與匿名交付

乾淨9e6f0ef／1aa1ae164c31d690已沿原media-feasibility、run-media、v5完成24組／48份實際下載，產品程序停止後再用原download-playback於新Chrome/file入口播放三份實際MP4／WebM／校正檔到ended；兩階段全部已知自有PID／精確profile、server及ownnonce收尾確認。被動原生事件觀察不增加影格訂閱或改時鐘，原CLI每次回應留存；成功各輪未另存完整原生事件檔。各案保存／下載Blob比對不延伸為新增最終IDB逐份完整bytes掃描。

Safari十九份合成、一般原生檔案播放／同origin重載與私人四次安全拒絕仍綁345b2d1，不改標新head的Safari相機驗收；原Chrome第六輪截斷、QA下載命名碰撞及全部原失敗保留。G7僅有兩次已知PID子集的RSS加總，可能重複shared且漏新增程序，不拿來宣稱峰值、無洩漏、溫度／耗電或低磁碟通過。原生pending-write與修改後default現已在同一乾淨9e6f0ef真正通過：未提交兩個trusted put後SIGKILL保留完整舊值、同候選重試及第三程序整份assert成立；候選1／12更新中斷後同profile離線取回完整舊殼與資料。第三次snapshot未另序列化，不能宣稱獨立重比第三份raw；51個已知自有PID／5群組、profile／埠／nonce交叉清理確認，mediaCalls=0。這是sentinel與函式／SW證據，不是VS、Stop、chunks或真正低磁碟驗收，未由舊default承接。

只補匿名文件與指南，最終包沿原58檔白名單；排除QA raw、profiles、合成媒體或內部操作識別。文件head／封裝sourceRevision與受測9e6f0ef分開綁定，14份runtime須逐byte相同，不把文件提交冒充重跑媒體。具體量測、完整下載與收據指紋、原生版本界線及未驗收條件見[整合證據](docs/evidence/p0-safari-reliability-integration.md)。iPhone暫緩，Claude Code／使用者最終審查、私人新VS救援與人工／實體／跨裝置仍保留；不合併、發布或關票。

本輪匿名文件原check通過408 tests／1552 expects／0 fail、公開掃描、型別、原lint與build；原19項lint info保留。提交與推送沿原hooks，最終乾淨封裝與CI由PR綁定，runtime仍1aa1ae164c31d690。


## 42. #13 明確UI保存的停止訊號與保全例外

ba89487／1aa1ae164c31d690在真正Chrome已重現標題保存缺口：native metadata put成功後交易仍pending，實際點Stop未收到abort且busy仍true；解除QA自己的原生get hold後才complete，revision11→12、UI稱已保存，reload也讀到新標題。舊媒體完整bytes未遺失，這是取消接線缺口，不能把診斷成功寫成產品Stop通過。原copy-reference實點Stop的trusted abort／舊bytes／同File重試正向控制仍保持ba來源。

只讓使用者發起且可取消的metadata入口傳自己的signal給saveData，再由writeLibrary第四參數取消同一原生交易：標題／分類、標記保存與刪除、動作保存、兩側選片beforeCommit metadata、缺示範asset時的確認連結。預覽／匯出準備呼叫saveCurrentRecipe時明確傳signal；changeComparison仍不傳，維持獨立佇列owner。選片的取消除了還原播放器，也必須中止尚未提交的metadata，不能留下已取消的新配對。

| 呼叫者 | 決策與原因 |
| --- | --- |
| 明確UI資料編輯／選片／連結、預覽／匯出準備 | 傳本輪signal；abort前不換state／清草稿，取消保留舊metadata與bytes。 |
| changeComparison獨立佇列 | 不借用active；新操作會先等它，不能因新操作Stop而取消前次編輯。 |
| beginTake／finalizeTake／markStoppedTake、chunks落盤與清理 | 維持原保全契約；取消錄製仍須保存已收到的片段及中斷狀態。 |
| 成檔後persistExport | 保全契約不變；新VS已可下載。一般Chrome的真Stop後保全完成另見第43節；Safari／私人模式仍未驗，不用metadata準備交易證據代替。 |

排除把saveData的signal全域預設為active.signal：active在等待舊comparisonSave前就建立，可能誤綁別次操作；錄影取消後的finally保全也會被同一取消訊號截斷。不改operation控制器、writeLibrary／schema、時間映射、編碼、原100ms／250ms／v5或新增套件。原Chrome24＋3及Safari十九案保持原受測來源，不因本次UI接線而改標新版重跑。

新增可重用metadata-stop瀏覽器回歸，以原生get延長真正put後的pending時段，只讓真正UI Stop發取消；核對trusted abort／無complete、完整舊metadata／Blob bytes／URL及六份實際下載、busy退出／unknown=false、同輸入重試complete及reload。另驗獨立比較佇列持續完成、新操作才取消；選片重試按產品重新產生ID，以相同來源bytes／語意核對。修正工作樹的完整十案已通過：九個可取消UI及一個獨立佇列例外，119份native binary／57份實際下載逐byte核對。第一輪原生confirm QA與第二輪fieldset判斷／Play屏障不足的失敗保留，第三輪從頭全過。原capture與drain亦通過，尾塊pending期間鎖仍持有、111,252 bytes恢復及重載保留；各自已知PID／精確profile、server與nonce收尾確認。這些是工作樹／ba parent結果，不冒稱乾淨head；新head及獨立title／copy Stop、manifest更新證據另綁。Safari／私人模式的成檔VS保存Stop、人工／實體／iPhone等未驗項繼續保留。


乾淨99a2169／422c70c3633b8e88已由獨立來源重跑title／copy真正Stop、native abort、完整舊bytes／metadata／URL、重試與reload，另以原default驗新manifest部分安裝SIGKILL／同profile離線舊殼保留。兩案24份native檔／12份實際下載核對相同，三案45個已知PID／4群組、三profile／埠／nonce全數清理。default的sentinel由原runner逐byte斷言，raw未另序列化全部bytes，不冒稱另讀字節檔。本節工作樹十案與獨立clean-head兩入口分開歸屬；最終只補匿名文件，14份runtime逐byte等於99功能版，舊24＋3／Safari十九案不改標新head。原check／hooks、最終CI與58檔本機包由PR綁定；所有未驗收條件不變。

最後匿名文件原check通過408 tests／1555 expects／0 fail、235檔公開掃描、型別、原lint與build，靜態仍422c70c3633b8e88；原19項lint info保留。原hooks與最終文件head的CI／乾淨包另由PR綁定，未啟動新瀏覽器或服務。

## 43. 成檔VS保存Stop的原生保全觀察

2026-10-30 Asia/Taipei，乾淨14128c2606029f5f11d438965ca001a84be4caed／422c70c3633b8e88、一般Chrome156.0.8078.49，獨立單案例只用既有合成雙片。真正Stop發生在新VS已成檔、metadata／media雙put成功但未提交後；256.1ms觀察仍pending、無abort。僅解除QA自有get hold後取得trusted complete，busy=false／unknown=false並完整reload。這符合完成檔保全契約，不是取消回滾，沒有重現需改runtime的bug；不為要求abort而把active.signal接進persistExport。

基準revision12；匯出準備另有資料不變的complete13，新VS交易才complete14。14份native快照檔、候選Blob及7份實際下載逐byte核對，舊metadata只追加一asset／export；新83,137-byte VS三次下載與原生讀回相同，舊VS由產品清單取回也相同。Stop前後recorder已inactive、影格訂閱0，但串流音／視tracks在pending仍live，真正complete後才全ended；不能宣稱Stop立即釋放、硬體相機或音訊節點圖驗收。

原analyze-media.py的fullDecode命令exit0，兩筆null輸出DTS訊息完整保留；私有QA額外要求stderr空的失敗亦保留。後續只讀原檔的原生packet／frame時間戳均嚴格遞增，91格及原48000Hz stereo音訊完整解碼，兩對DTS碰撞與null輸出timebase量化吻合；未改檔、重封裝、重採樣或放寬原門檻，不升格成新G2–G4或完整品質矩陣。

來源函式、raw、解碼／時間戳收據與限制見[14128c2保存Stop證據](docs/evidence/issue-13-unconfirmed-storage.md#14128c2-成檔vs保存stop的保全觀察)。本次只補三份匿名文件，14份runtime維持14128c2；不重跑影音或取得媒體鎖。Safari／私人模式保存Stop、私人新VS救援、實體／五人操作／讀屏聽感及iPhone等未驗項保留；最終文件head、CI與58檔乾淨包另由PR綁定，不合併、發布或關票。

## 合併審查：保留 Linux 與交易中斷驗證

最終候選納入 #71 的獨立 Linux CI，與既有部分安裝及 pending-write 共用同一支工具。衝突保留交易情境、dirty／storage 指紋及平台／核心／實際鎖位置兩組欄位，避免以選單邊檔案解衝突而丟失證據。產品 runtime 不變；新整合提交的 Linux 結果須由自己的 CI 產生，不能承接 #71 舊收據。

## 44. 候選來源固定、容量續修與裸包共存

2026-10-30 從 main `c0ab39b` 建獨立整合分支。固定 #74 最新文件 head `57e3fa1`（含 #73 `27d72ef` 及工具修正 `fa6e69e`）、#78 `c46f0b5`（含 #75 日期／UTF-8 續審 `87e04e8` 與功能 `1dc8aef`）、#76 `f95a256`；以保留來源父提交的單次合併納入，不再分別挑入已被包含的來源。初版三方工作樹的成功保留原歸屬；#75 的中斷媒體讀回容量缺口被確認後，更新為 #78 再從頭檢查受影響流程，不以增加餘裕避開失敗。

最終 Web 逐 byte 等於 #78，低空間工具／收尾回歸等於 #74，文件連結回歸等於 #76，靜態 `0e9c7c7af09286e2`。原 check、package／check:package、repo 外裸包 HTTP 與五組恰好 10 MiB 的原生 UI 匯入／保存／下載／還原通過；救援附加收據使用受控丟失結束通知，不當成自然 Safari 故障或另一線既存媒體保留驗收。本聊天不跑低空間或影音品質量測；舊鍵盤／viewport 與原影音證據按各自受測 tree／靜態版本保留。排除重寫功能、只合計舊 CI、移記來源媒體結果或提高外部容量上限。精確來源、實際結果及未驗項見[整合證據](docs/evidence/p0-safari-reliability-integration.md)。最終文件提交後另重建乾淨包、核對全部 payload 與受測執行資源；來源 PR 保持開啟，獨立審查、真人／裝置及發布核准仍分開處理。

## 45. PR #80 續作：實際 Markdown 產物與分版證據

在保留 `396037f` 包／manifest／收據後，同一候選分支納入 #77 `3c8ed4a`、#79 `82c5f84`、#81 `cce0273` 與 #82 `e6e086f`，各自固定已通過 CI 的來源；#81 已含 #78／#75、#82 已含 #76，不重複挑入。#82 只調整建置授權副本的五個相對目標，並在 seal／verify 核對實際 Markdown bytes；版本與 manifest 使用同一份轉換後內容。根 LICENSE／NOTICE、條款、web/ 原始碼及 HTTP 政策／路由不變。

只明列增加兩份 #77／#79 匿名 Markdown 到下載包，讓指南的離線讀者也能查到原版證據；不遞迴收錄 raw、媒體或 profiles。#81 的新來源救援證據沿既有文件追加；各自的實測 head、餘裕與注入界線保留。新靜態 `4651fae419d8d9c8` 相對 396037f 的十四份建置資源只有授權副本與衍生 SW 改變，其餘十二份 bytes 相同；不把舊影音或五組 UI 結果改標新版。重新封裝／解包、產物連結／manifest／HTTP、入口與 context 離線檢查及單一滿額正常備份 smoke 的來源與結果見[續作證據](docs/evidence/p0-safari-reliability-integration.md)。新 SW 上的原生強制中斷／pending-write 由指定工作線另補，本聊天沒有重跑或代簽；獨立審查與發布核准仍分開。

## 46. #9／#13 錄影 chunks 交易中的程序中斷回歸

既有 `--pending-write` 只覆蓋 metadata／media；`capture-drain` 在原生 stop 後放行尾塊，並未終止程序。新增選用 `--chunk-write`，沿用原強制重啟工具的 spawn-error、PID／profile／程序群組與 nonce 保護；獨立情境模組只管錄影與資料斷言，不另建程序管理器。原 default／pending-write 斷言保持原樣。

真實合成錄影先提交前兩塊，再保持第三個 add 已原生成功的交易未提交，真正 SIGKILL 並用同 profile 新程序讀回。先實際組裝／下載已提交部分，再以相同 asset／index／bytes 重試第三塊並走 UI 恢復；完整舊筆記／原片／VS 與第三次重開的快照、二進位逐 byte 比對。只有檔頭的原生首塊另外驗證解碼拒絕及 interrupted 保護，不能以「Blob 非空」取代解碼。取捨是延長原生交易以重現確切時點，排除正常 close、手動 throw、假事件與另建泛用控制器；不宣稱 Safari 自然故障、提交瞬間、斷電或硬體驗收。執行方法與精確來源見[媒體驗證入口](docs/MEDIA_PROBE.md)及[本輪證據](docs/evidence/issue-9-capture-recovery.md#錄影-chunks-未提交時的真正程序中斷)。

此案例重現真正產品缺陷：Chrome 可對沒有任何影格的 752-byte MP4 初始化段回報 loadeddata、尺寸與正時長，舊恢復流程因此 finalize 成 media ready 並清 chunks。最小修正放在 `openTakeUnlocked` 的 recovered 候選 beforeCommit：沿用 `presentedFrame`，本機靜音實播直到原生影格呈現才允許換片與 finalize；失敗／取消會暫停、撤銷等待並由原候選流程還原舊 URL。沒有影格確認能力時保留 chunks 並說明改用受測瀏覽器。排除硬編碼 MP4 檔頭長度或任意最短秒數，因為容器與合法短片不能用大小／時長猜測；不把此限制擴張到選片、已存原片或相機正常完成流程。

PR #87 續審另以 `--recovery-frame` 只驗新 beforeCommit 接線的 Stop／能力缺失／play 拒絕。原 `take-open-failure.js` 停在 loadeddata 之前，`mediaAction.test.ts` 則測共用事件工具，兩者未覆蓋新守門的外層訊號與 finally。新增情境延後送達真正原生影格 callback 的同一份參數，不偽造影格／時長；實點 Stop 後驗原訊號、計時器、abort 監聽、候選 URL 與遲到通知不提交。同頁能力移除及播放拒絕明示為受控注入，三案失敗資料精確保留、同輸入恢復後再核對。此續審只增測試／文件，產品仍是 `5a90f35`／`7c728c8a5bd7fa2f`，舊三套程序中斷收據保持原工具指紋，未在本機重跑。


## 47. #95 左右選片與練習流程的資訊層級

2026-10-30 使用者回報兩個選片入口都把影片放到左側。原因是影片庫的泛稱按鈕與「示範影片」共用 `reference-file`，自己的 `self-file` 卻埋在錄影設定之後。移除影片庫的泛稱代理入口，兩張卡片各有一個明確選片按鈕，只開自己唯一的原生檔案欄位，分別與「左 · 老師示範」和「右 · 我的練習」播放器同卡呈現；可見名稱直接說明選片對象與位置。檔案欄位隱藏，避免為支援同檔重試而清空欄位後，原生「未選檔」文字讓使用者誤認影片已消失；按鈕旁以角色與秒數顯示已載入狀態，不顯示私人檔名。右側在老師筆記尚未載入／確認時停用，旁邊說明前置步驟，避免先選右片後只收到錯誤。

主要順序改成選影片／片段 → 對齊合成 → 保存結果；老師筆記與練習紀錄、繼續舊筆記／管理、離線容量放在後面，頁首提供舊筆記的直接跳轉。相機控制收進原生 details，明示「邊看老師邊錄下我的練習」，成片進右側；選已有雙片全程不需要相機能力。窄版上下排列兩張完整卡片，仍保留左右角色名稱與輸出對應，文字放大可換行。

排除只改泛稱按鈕文案：仍會留下兩個同側入口。排除依次猜測要載入哪一側、自動把第三支影片換邊、額外建立模式／上傳流程：使用者明確選擇角色即可，不改時間映射、配方、儲存格式、原片或取消／壞檔回滾。選片和播放器包在既有 controls fieldset 內，沿用忙碌與未確認保存的封鎖。相機、開舊筆記、確認重連及下載資料的既有保護保持原契約。

回歸 `video-roles.js` 用不同尺寸的合成影片透過真正 FileChooser 載入各側，檢查右片不更換左片、不新增老師筆記，並逐側核對取消／壞檔後的完整資料與來源 URL、無相機 API、鍵盤、320–1280px／100–200% 文字。既有回歸只更新可見標籤與展開相機的導覽，原資料／媒體斷言不變。實測結果與未驗項見 [#95 證據](docs/evidence/issue-95-video-roles.md)。

## 48. #102 半透明疊影比較

使用者結果：保留老師／自己原生播放器、左右比較及帶音訊 VS，另加一個「疊影比較」框，讓人直接看同一時刻的身體與腳步位置差異。透明度預設 50%，0% 只看自己；可在共同播放中或暫停後調整。先各自選同一動作起點，再用既有 offset、鏡像及共同時間線校正。操作說明見 [桌面預覽](docs/WEB_PREVIEW.md#疊影比較)。

### 技術與混色原理

沿用原生 JavaScript、HTML Canvas 2D 與既有兩個 `HTMLVideoElement`，沒有新增 runtime 套件、相機請求、影片上傳或後端。`drawImage(video, …)` 把已解碼的影片影格畫到獨立 960×540 畫布；CSS 延用既有寬度自適應。先畫不透明的自己，再以 `globalAlpha = 老師可見度 / 100` 覆蓋老師。老師必須最後畫，否則後畫的不透明自拍會完全遮住老師。

採 Canvas 預設的 source-over 合成。在兩片影像重疊的像素上，若老師像素為 T、自己為 S、老師可見度為 a，結果 `C = a × T + (1−a) × S`（瀏覽器畫布色彩空間的通道混色，非線性光能運算）。a=0 看自己、a=0.5 各占一半、a=1 老師影像覆蓋自己。這是完整畫面混色，背景也會一起混合；沒有去背、骨架分析或自動評分。

兩側各自呼叫既有 `contain`，等比例縮放、置中、保留全身與腳，不拉伸／裁切。不同長寬比不自動對齊人體；老師影像矩形外仍看得到自己，兩片都未覆蓋處顯示深色底。各側沿用配方的 `referenceMirror`／`selfMirror`，以 `save → translate → scale → drawImage → restore` 隔離變換與透明度，避免污染另一層或控制文字。可見度只留在本次頁面，不寫入 recipe／備份、不改原片、也不影響舊 VS 判定。

參考：[Canvas drawImage](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/drawImage)、[globalAlpha](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/globalAlpha)、[source-over](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/globalCompositeOperation)。

### 同步與資源生命週期

時間契約完全引用 [RECORD_COMPARE 第 4 節](docs/RECORD_COMPARE.md#4-時間與鏡像契約)：示範 `A+r×t`、自己 `t+δ`，從合法交集 L 開始。疊影播放按鈕轉交既有共同預覽；不新增 video、解碼器、音訊節點、計時器或第二份時間／偏移。共同 scrub 等兩側 seek 完再畫；共同預覽同一個 `draw` 呼叫更新左右與疊影，沿用 rAF／rVFC 與 30fps 繪製節奏。只播放老師聲源，自己維持靜音。

暫停、Stop、離頁／背景沿用既有取消與清理，停止後保留畫面供檢查。只有老師片、缺自拍、待人工確認、準備新 take 或非法／空交集時隱藏畫布並停用播放，避免把上一組疊影當新片。可見度在共同預覽期間保持可調，儲存／換片／匯出等其他操作期間鎖定。

疊影額外持有一張 960×540 畫布，名義 RGBA 像素緩衝約 2 MiB，不代表程序實際記憶體峰值；不複製原片或堆積影格。VS 仍只 capture 原 1280×720 左右畫布。匯出錄製迴圈跳過疊影重畫，以免增加編碼時每格負載；完成／取消後由現有操作收尾更新靜止疊影。此功能只交付觀看比較，未新增疊影影片匯出。

### 取捨與限制

排除另放兩個 CSS 疊層 video：會增加解碼與同步 owner，已有同一對來源可直接共用。排除 WebGL、WebCodecs、自建播放引擎及 FFmpeg.wasm：Canvas 2D 足夠呈現透明度，不為一個預覽框增加維護與手機負擔。排除混入既有 VS 畫布：會改變原左右輸出契約；需要疊影下載時另訂輸出需求。排除 AI 姿態／自動對拍與去背：本需求是肉眼比較，兩片仍須人工對齊。

拍攝角度、距離、人體大小與背景不同都可能產生視差；本版沒有人體位置／大小自動配準或數值誤差量測。疊影不能證明動作正確或計算「差幾度／幾毫秒」。建議用接近的角度、全身大小與背景拍攝。既有時間同步護欄不變；正式相機／長片 G1–G7、原生 Safari、實體手機及真人判讀仍需各自驗收，不由合成瀏覽器測試代替。

重現入口為 `tests/browser/comparison-overlay.js`（先執行 `scripts/make-comparison-fixtures.ts`），另跑原有 `comparison-appearance.js` 與 `comparison-pitch.js` 保護左右鏡像及聲路。版本與實際測試結果記在 [#102 證據](docs/evidence/issue-102-overlay.md)。


## 49. #107 團體示範的縮放與 X／Y 對齊

### 小朋友解說：把兩張透明照片疊整齊

老師傳來的影片可能是一整班人，老師站在旁邊，而且看起來比自己小。想像影片是兩張透明照片：把老師那張放大一點，再往左／右、上／下挪，讓老師的頭、腰和腳大致對到自己，就比較容易看出手腳動作差在哪裡。這裡的大小和位置只改「你怎麼看」，原影片沒有被剪壞或覆寫。

做法：先用既有起點／共同時間線找到同一拍並暫停；在「老師 · 示範影片」拉「大小」放大／縮小，再拉「左右位置」（X）和「上下位置」（Y）把老師移到自己的身體位置。也可分別調自己的圖層。確認人物高度與站位後，再按播放疊影看動作。老師仍可調半透明，兩片也仍可分別鏡像。

例如：老師在團體片的左邊，先把老師層調 200%，再向右移，直到老師與自己重疊；需要時上下微調。鏡像之後，「向右」仍然是螢幕右邊。調亂了按「重設兩側大小與位置」，兩側都回 100%／0／0，透明度保留。團體中的其他人也會跟著移動；這不是自動認出／剪出老師或去背。

### 技術原理與座標契約

沿用第 48 節同一張 960×540 Canvas、同一對已解碼 video、原生 2D `translate`／`scale`；不另建播放器、時鐘、影格佇列或套件。每側各有大小百分比 S（25–400%，預設 100）、水平百分比 X 與垂直百分比 Y（−200–200%，預設 0，每格 0.5）。X／Y 分別以整個比較框的寬 W／高 H 換算，與視窗 CSS 寬度無關；縮窄視窗仍保留相對位置。±200% 允許 4× 放大時，將團體片最邊緣的人移到中央。

先用原 `contain` 算等比例置中矩形 R，設定 `s=S/100`、`dx=W×X/100`、`dy=H×Y/100`、鏡像符號 m=−1 或 1。原先 contain 後的畫框座標 `(u,v)` 映射為：

- `x = W/2 + dx + m×s×(u−W/2)`
- `y = H/2 + dy + s×(v−H/2)`

實作依序 `save → translate(W/2+dx,H/2+dy) → scale(m×s,s) → drawImage(R.x−W/2,R.y−H/2,R.width,R.height) → restore`。所以從畫框中心等比例放大、人物不變胖；平移在鏡像／縮放外，鏡像不反轉滑桿方向，2× 時移 10% 仍只移框寬的 10%。`try/finally` 保證繪圖拋錯也還原狀態，下一層與重試不會累加變換。Canvas 邊界自然裁掉超出的部分；移出視野時可重設找回。參考：[translate](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/translate)、[scale](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/scale)。

自己的層先畫，老師的層仍用第 48 節的 alpha 覆蓋；重疊像素的混色公式不變。縮放／平移只作用疊影，不改兩側原生播放器、共同時間映射、鏡像配方、來源聲音或左右 VS。共同預覽與暫停期間都能即時調整，匯出／換片／儲存期間沿用操作鎖；原 VS 編碼迴圈仍跳過疊影更新。

### 設定生命週期與取捨

桌面以預覽／控制雙欄排列，預覽在控制區內 sticky，方便邊看身體邊調整；窄版上下排列且取消 sticky，避免蓋住鍵盤焦點與滑桿。六個原生 range 的值是本次頁面的觀看設定，不寫入 IndexedDB recipe、備份或已成檔 VS。比對成功提交後的兩側來源 object URL，來源組合改變才重設；壞檔、取消或保存失敗回復舊 URL 時保留原對齊。同一組原片的時間／offset／鏡像調整不重設空間設定。排除在開始選檔或 `emptied` 事件即重設，否則取消也會丟掉使用者的調校。

排除 CSS 放大整個 canvas（會一起放大自己與老師）、直接修改原片／既有 VS、WebGL／FFmpeg／姿態辨識套件、透視變形與自動人物追蹤：使用者要手動對齊團體片中的老師，共用畫布的兩個局部變換已足夠。畫面放大沒有增加原始解析度；不同拍攝角度、鏡頭遠近或老師走位仍需人工調整，這不是量角度／自動評分工具。

使用者已確認稍早「合影框不見」是正式站尚未 F5 更新；本次保留原有缺片／待確認／空交集的顯示規則，不加入不必要的顯示修正。憲法第 2 節第 3 項補明「功能／修正須完成實作與驗證，文件也須先白話說明怎麼用與為何有效」，現有各工具入口繼續只引用 AGENTS.md。

驗證入口與版本界線見 [#107 證據](docs/evidence/issue-107-overlay-alignment.md)。

## 50. #9 半速錄影起播與音高處理（PR #117 歷史方案）

此節保留原方案及失敗歸屬；目前 Safari 採第 51 節，錄影不再切換 video 的音高設定。

原生 Safari 27.0.1 的半速錄影在示範起播後有固定的一段等待；`play()` resolve 時來源仍在 A，不能當作播放時鐘已前進。乾淨基線的 15 秒原 take 為 15.110／15.132 秒，超過既有 `capture-matrix.js` 的 ±100ms。相同來源、合成相機與全新 Safari session 的單變因對照，只在起播時關閉 `preservesPitch`，原 take 降至 15.052 秒。資料支持慢速音高處理增加起播延遲；不是 Safari 編碼器內部實作的完整診斷。

在錄影設定速度後、倒數前關閉示範音高保持，沿用比較／VS 的自然變調政策；介面在相機區說明聽感。完成、取消與失敗都由原有 `operation` 收尾恢復練習速度與音高保持，不建立第二套清理流程。示範仍從 A 播到 B，錄影先啟動才播示範；原相機 Blob 不裁切、不補影格、不轉碼，時間映射、bytes、儲存格式與原 ±100ms 測試門檻均不變。一般練習仍保留音高。

排除依牆鐘提早停止：會在 B 前少錄來源。排除延後開錄、裁片或扣固定毫秒：可能丟掉開頭動作且隱藏原片的真實時序。排除為此加入音訊處理套件或播放暖機：前者擴大媒體管線，後者增加倒數前播放／seek 與聲音管理；原生單一設定已有有界對照證據。仍需各受測裝置量測，不能保證所有硬體都沒有起播延遲。

既有 `capture-matrix.js` 另核對錄影時自然變調、完成後練習音高恢復；`practice.js` 核對取消後恢復。原片時長、B 自停、資料保留及權限釋放斷言保留。原生版本、完整檔案解碼及失敗紀錄見[本票證據](docs/evidence/issue-9-capture-recovery.md#2026-10-31-半速錄影起播延遲)；合成測試不代替真相機／LED、音樂聽感、私人模式或 G1／G6，iPhone 繼續暫緩。

## 51. #119 續作：Safari 錄影供聲與原生暖機

初版只拆聲路仍在原速 60 秒的下一次播放退回關鍵影格，不能交付。後續原生單變因支持在開錄前暖機並回到 A，產品矩陣另綁來源驗證。原生 Safari 對照先確認：0.75× 錄影後由 `preservesPitch=false` 恢復 true 會回到先前關鍵影格；延後恢復只會把失敗移到下一次播放。維持音高但讓 video 自己出聲，15 秒原片仍超過原 ±100ms；同條件只靜音 video 則通過。因此從 main 獨立續修，不疊加 #117 的音高切換，也不修改 #114／#117。完整原始調查歸屬 [PR #119](https://github.com/sunpochin/dance-stamp/pull/119)，不能當成本候選的成功證據。

Safari 錄影沿用 `decodeLocalAudio` 的原片 A–B 有界 AAC 解碼，在倒數前準備好本輪 PCM；video 的音高保持 true，錄影期間暫時靜音。正式倒數前，先在 A 以 2× 啟播，等待來源位置真的前進、影格時間亦大於 A 且符合目前 2× 播放時鐘的原 100ms 容差，暫停並回到同一 A，再設定正式 r；暖機最多 2 秒，取消／逾時關閉等待與相機、保留舊片。不能只檢查影格時間大於 A：Safari 回到 A＝0 後曾送來前一輪 17.667 秒的通知，實際來源位置仍為 0。這只喚醒原生播放管線，不將暖機影格算進新原片。原生相機 recorder 仍先於正式示範 `play()`，待原生 play Promise 完成後，以既有 AudioContext 10ms 排程供聲，BufferSource 速率固定 r，只供本機跟跳；自拍原片仍不收麥克風，VS 沿原配方重讀示範音訊。錄影聲音自然變調，下一次一般練習仍由 video 正常出聲並保持音高。原片、時間映射、B 迴圈、recorder 停止順序及資料格式不變，收尾不 seek 到 B，也不裁片或改驗收讀值。

聲音沿用原音量；使用者已靜音或音量為零時不解碼／供聲。無音軌回傳 null，不能把不支援格式或壞解碼猜成靜音。格式與資源預算完全沿用第 33 節：一般 MP4 單軌 AAC-LC、最多雙聲道／48kHz／60 秒來源區間，其他有聲格式在倒數前明示拒絕並保留舊片。Chrome 維持原聲路，沒有新增套件、整檔 decodeAudioData 或雲端轉碼。

本輪 AudioContext 停止或來源／聲音時鐘差超過原 100ms，設完整性錯誤後走既有中斷／partial download 與 chunks 保全，不能讓新原片取代舊成功片。所有出口先停止、斷開本輪 BufferSource／Gain 並放開 buffer，再等待編碼及保存尾段；最後還原原來 muted、相機與一般練習設定。取消解碼沿用原 decoder.close／signal，晚到結果不能啟動音訊。影格 helper 對已結束的 callback 直接返回，避免晚到的不合格影格重新訂閱；新增先紅後綠的生命週期回歸。

原生 1×／60 秒控制顯示，只避免重複音高寫入仍回跳；暖機組與原控制的倒數到開錄為 5.001／5.002 秒，原片完整覆蓋、最大聲畫差 76ms，B 與下一次播放都通過，沒有延後開錄或停止。另一個在 B 後重新載入／seek 原停止點的原型也通過，但會重建收尾播放器且更難區分位置修補，因此採開錄前暖機，不採收尾重載。

排除 video→MediaElementAudioSource 路由（同樣回跳且時長更差）、整體停用音高保持（會改變一般練習）、只靜音（跟跳失去聲音）、延後恢復 pitch／rate（下一次仍失敗），以及固定裝置補償值。最初在 play 前供聲的半速見證檔曾達 107ms 聲畫差，未放寬門檻；只改成 play Promise 完成後供聲，原生逐幀／提示音對照降為 82ms。額外等待首影格的方案遇到原生查詢逾時，未取得完整結果、不採用。實際產品矩陣與 scoped 見證檔分開記錄，不以 JS 時鐘代替成檔影音或完整 G1–G7。


### PR #130 收尾審查：B 後仍須驗聲音

照常按錄影即可；如果聲音在最後一刻停住，這次會標成「未完成」並保留舊片，不會當成成功錄影。因為畫面可能已經先跑到 B，結束前仍要再確認聲音跟得上。一般練習維持原音高。

原生影片可在主執行緒忙碌時跨過 B，下一輪 while 條件直接為 false，會略過只放在迴圈內的音訊檢查。Safari 實測已出現原片 15.090 秒、B／±100ms／下一次播放均合格，音訊卻已停止且時鐘差約 120ms，take 仍為 ready。只把狀態檢查留在迴圈內不足以保護新的分離聲路。

沿用同一 checkCaptureAudio，在每輪及自然退出迴圈後各呼叫，仍使用原音訊狀態與 100ms 來源／音訊映射；不改 B、開錄／停止時機或 seek。完整性錯誤也必須保留在 diagnostics.capture.interrupted，不能因位置已過 B 而覆寫為完成。既有 beforeCommit 會拒絕取代舊播放器，保留 interrupted take、原片與 chunks。原生重現及本機修正結果見 [#130 收尾審查](docs/evidence/issue-9-capture-recovery.md#pr-130-c4cc5fb-收尾審查)。

若片段剛好錄到示範影片結尾，聲音播完不應被當成故障；但拖長的錄影仍不能當成功。PR #138 審查另以原生 Safari 重現 15.098333 秒的合格原片因全域 AudioContext 時鐘繼續走而被誤拒。聲音位置因此限制在已準備的 PCM 終點，保留狀態檢查及原 100ms；不截斷示範位置、停止讀值或成檔。這也使非 EOF 超過 B 映射 100ms 的晚停無法靠全域時鐘一起前進而過關。只有有界供聲且自然 EOF 的成功候選，另在 beforeCommit 以原生 self.duration 未四捨五入值守住既有 ±100ms，超差仍保留舊片與 chunks。其他聲路、原 expected−500ms 下限及合法中斷片保全不變；排除只略過 EOF 檢查或只截斷聲音時鐘、卻接受過長原片的做法。EOF 的原 raw-play 續播判定仍照實記失敗，不能改標為原 #119 續播 gate 通過。

## 52. 2026-10-31 既有 PR 整合

錄影中斷後能保留原片，停止後也能接著練習；離線檢查以最後一輪結果為準。整合來源與衝突取捨見[審查紀錄](docs/evidence/pr-review-integration-20261031.md)。 同日後續 11 份 PR 的固定來源、資料保全回歸與秒數尺整合見該紀錄末節；原生媒體結果仍保留各自版本，最終整合 head 另跑完整 CI。 第一輪 70／71 的停止事件觀察問題，改從編碼器建立時記錄完整原生資料與停止順序；不把最後一包必須非空當保證，產品、原交易與保全斷言不變，詳見該紀錄的首輪修正。 等待期間另接回主線 #153 已合併的控制顯示／更新提醒，保留其回歸後以同一最新 head 驗證；來源與同步原因仍見該紀錄。 新觀察進一步定位固定 Playwright 的非同步 predicate 會被當作 truthy，原 DB 等待因此過早返回；改以同步原生 start／非空資料屏障後明確讀回 chunks，不更動產品與個別期限。71 案 CI 工作總預算提高到 20 分鐘以保留完整收尾。

以同步 main 建整合分支並保留全部原始提交。PR #130 的錄影函式取代 #117 的音高切換；#117／#119 原生失敗留作歷史，不重新歸屬整合版。保留 main 的疊影縮放、#120 的閒置音訊停止、#115 的恢復 bytes 獨立化與 #121 的離線輪次保護。#127 已由 #129 採用的恢復案例只執行一次；完整 67 條順序、原門檻與 #129 的選檔訂閱確認皆保留。

排除整份採舊分支、丟棄歷史失敗、重複追加案例或改成 squash：前兩者會倒退功能或證據，後兩者會改變驗證前置或失去原 PR 的提交關係。使用者已明確授權審查及合併；獨立整合 PR 的檢查與審查完成後才合併。合併不關閉仍缺真機／人工證據的 #9／#103，也不代替完整 G1–G7 或 iPhone 驗收。


## #146 疊影匯出與比較控制整併

本節保留 #146 當時整併成一個播放鍵的設計；播放入口現由前文「比較播放入口分區」取代，兩種匯出與保全規則繼續沿用。

把兩張透明照片疊起來看差異，或把兩張照片放左右看全身，兩種都保留。先在「02 · 對齊與預覽」按同一個播放鍵，兩種畫面一起走；狀態列的一起暫停也同時停。左右預覽可展開查看。「03 · 合成與下載」選左右並排或半透明疊影，再按輸出；下載後就得到選定外觀的一支影片。可以各做一支，先前保存的檔案仍在練習清單。

疊影沿用 `drawOverlay`，將目前老師可見度、兩側縮放／位移及鏡像直接畫到 1280×720 輸出畫布；預覽為 960×540，相同比例座標不先放大預覽像素。每輪開始凍結外觀快照並鎖定編輯，時間線只畫選定佈局，沿原 canvas stream／MediaRecorder、音訊聲路、取消、片長與偏移護欄。沒有第二個合成器、播放器、時鐘或新套件。左右並排仍使用完整 contain 與原標籤，不套用疊影空間設定；疊影保留使用者明確縮放造成的裁切。

刪除 `overlay-play`／`overlay-pause` 的轉送按鈕，保留 `play` 與狀態列 `pause-comparison`；合成移到保存區唯一入口。即時左右 canvas 移入可展開的預覽，不再與保存區的完成影片並列冒充另一份輸出。下載連結只拿完成 Blob，取消／失敗不換前次 URL。疊影下載用 `dance-overlay` 名稱；修改疊影參數或輸出佈局會標示舊片不對應目前設定。

輸出 `exports[].presentation` 可選紀錄疊影外觀；缺欄位的舊輸出維持左右並排。時間配方仍由既有 recipe 管理，單支成品的外觀快照跟著 artifact，避免另存左右影片時改寫先前疊影。備份／選定分享經白名單保留且驗證邊界，沒有 IndexedDB schema migration。取回成品會標明疊影並下載原 bytes；開啟配方仍不自動還原本頁的空間滑桿，需重新調整才能產生另一支相同外觀。這項限制明列於使用指南。

排除新增獨立疊影匯出按鈕：讓兩種版面共用同一個輸出選擇，避免增加另一組合成／下載控制。排除同時錄兩份流與背景轉碼：使用者分別成檔即可保留兩種用途，降低即時編碼負載。排除把外觀塞入舊 recipe 的 side-by-side 欄位：同一時間配方可有兩種輸出。

來源指紋、失敗保留與實檔結果見 [#146 證據](docs/evidence/issue-146-overlay-export.md)。瀏覽器回歸 `overlay-export` 驗真正六份三秒成品、0／32／100% 混色、縮放／位移／鏡像、兩種輸出並存與取消保留；合成回歸與外部下載解碼分開記錄。這是合成 Chrome 功能證據，原生 Safari、完整 G1–G7、實體裝置與人工動作判讀／聽感仍未驗證；不承接舊版媒體驗收。

## #154 左右並排預設展開與中線靠齊

打開頁面就能看到左右並排預覽，也可自行收起。兩片像把兩張完整照片往中間靠攏，多出的黑邊留在外側，較容易看動作差異；不放大、不拉長、不裁掉頭腳。影片原本就拍進去的背景或黑邊仍會保留，新匯出的左右影片也採相同排列。

沿用每側 640×672 的 contain 尺寸、48px 標籤區及 1280×720 畫布，只將老師的水平起點設為 `640−width`、自己的起點設為 0。先決定靠齊位置，再以影片自身寬度鏡像，避免鏡像把留白翻回中央；垂直維持置中。共同預覽與左右匯出仍呼叫同一 `draw`，疊影、時間線、音訊、配方格式與既有成品 bytes 不改。

使用原生 `details open` 表達預設展開，保留鍵盤收合，不新增狀態保存。排除 cover／裁切或自動去黑邊：前者可能裁掉舞步，後者需要猜測影像內容且可能誤刪黑色衣物；此任務只移除版面額外產生的中央留白。橫片寬度已占滿半框時維持原排列。

2026-10-31 合併前審查同步 #151／#157 的主線：保留新疊影預覽 wrapper 內唯一的缺片提示、開頁即可見的控制與明確同意後更新機制，再套用左右預覽的 `open`。衝突時若整段取舊版，會留下重複的 `overlay-empty` 或退回舊版控制排列；因此按各功能保留後重跑整合回歸。
同步 #156（`0694f73`）時，並排繪圖與展開設定維持原修改，保留主線新增的錄影／資料保全回歸及第 53 節的版本邊界；文件衝突採兩節並存，整合版另跑完整 CI。
後續 #160 已將原並排功能與新版比較介面一起整合；接回 #162 後，本 PR 的產品檔案逐檔等同 main，僅保留此處同步紀錄。原始提交與各版驗證紀錄維持原歸屬。

## 53. #203 原始選檔的固定 Linux 對照

先讓測試工具能接通知，再按真正的Enter，就像先準備接門鈴通知再按鈴。如何看結果與為何有效見[白話用法與固定對照](docs/evidence/issue-103-keyboard-chooser.md#怎麼看這次對照)；成功一次仍不代表歷史偶發問題已消失。

獨立診斷工作固定 #203 的 f1ac4ef checkout與原測試，只比較冷／原前置、相同命令延遲下的原流程／原RPC就緒流程，及明示取消負對照；重用 #129 的固定版driver觀察器。排除改目前完整runner、額外CDP session、提前另訂閱、假回覆或延長15秒門檻，避免把新的準備方式混成原歷史來源。預期逾時的原exit1獨立記錄，完整App回歸與產品分母不受影響；不以工具控制結果代替產品／裝置驗收。

本輪已在原f1ac4ef的Linux冷／原前置兩組自然重現：trusted Enter未取消，但回覆先於訂閱確認、chooser0。相同250ms命令延遲下，原流程仍15秒失敗，確認原RPC後才送Enter則真正選檔及全部原斷言通過；明示取消仍失敗。[實際順序與版本限制](docs/evidence/issue-103-keyboard-chooser.md#linux實際結果兩次自然逾時與固定因果對照)支持既有 #129 的測試前置修正，兩個自然失敗工作保持紅燈；不把缺少原始事件的 #203 兩次逐一斷言為同因。

首次paths規則因PR三點差異而在文件推送自動重觸，已獨立保留並取消額外輪；改為僅opened事件，避免把文件回填混成額外採樣。額外cold成功不改寫首輪自然失敗，取消中的暖組收尾未驗證，詳見同份證據的重觸紀錄。


## #151 疊影調整從初始畫面就可見

像先把遙控器放在桌上：打開疊影區就看得到老師與自己的大小、左右、上下滑桿，還沒選好兩片時先停用並說明原因，不必先播放或等按鈕出現。窄螢幕先放控制、再放預覽；桌面保留左預覽、右控制。只看到透明度的舊版分頁不會自動長出新控制；新版備妥時頁首也會提醒，先保存工作與原片，再關閉所有本站分頁重開。

六個原生 range 與預設值保持靜態 HTML；`updateOverlayControls` 只更新可用性、狀態說明與預覽，不切換控制的 hidden。控制在 DOM 排於預覽之前；桌面用明確 grid 欄位保留原雙欄位置，窄版按 DOM 顯示順序排列。預覽 wrapper 在缺片時保留說明，避免隱藏 canvas 使控制跳欄；sticky 移到 wrapper，繼續讓調整時看得到畫面。

頁首 `update-notice` 與離線面板共用原 registration.waiting 訊號及同一句說明；沒有候選時隱藏。排除依賴影片事件才插入控制、用清除網站資料換新版、強制 skipWaiting／重載，以及新增第二份更新輪詢。既有快取分頁須正常關閉再開才能載入本次改善；不覆寫當次原片、筆記或尚未保存的工作。

驗證沿用 `comparison-overlay-layout` 的未選片／僅老師／兩片就緒與 320–1440px 版面、像素／匯出回歸，以及 `offline-multi-tab` 的真正 waiting、草稿保留與全部舊頁關閉後啟用。這是合成 Chrome 回歸；實體觸控、讀屏與 Safari／手機未由本次驗證。


## #148 雙側秒數尺與明確設起點

像拿尺找照片中的同一瞬間：老師與自己的播放器下各有一把秒數尺。拖到動作開始，畫面和目前秒數會跟著變；再按「當下畫面設為起點」才套用。尺下另列已設起點，所以可以先找更好的畫面，又不怕拖一下就改掉原本的比較。可用方向鍵移動 0.01 秒，或按往前／往後 0.1 秒；刻度跟著兩支原片各自的長度，不假裝它們等長。

沿用原生 range 與現有 video 解碼器，輸入只 pause／seek 對應來源；不建立第三個時間映射、不寫筆記或重算 offset。設起點仍走原 `changeComparison`／`saveCurrentRecipe` 佇列與毫秒驗證；自己的起點仍由原 offset 表示，負值保留原合法交集語意。共同比較、錄影、換片、匯出與保存佇列忙碌期間鎖定獨立定位，避免一邊合成一邊把單側移走。缺片各自停用，壞檔／取消的原流程還原播放器後，尺也回到同一來源與位置。

`timeupdate`／`seeked` 只更新可讀的目前秒數、原生滑桿值與已設起點，刻度僅在來源長度改變時重建。持續秒數設 `aria-live=off`，滑桿用 `aria-valuetext` 提供精確秒數，不讓播放時的讀屏播報蓋過操作。沿用原生鍵盤／焦點，不新增時鐘、拖曳套件、縮圖、波形或逐影格儲存。

排除拖曳就直接儲存起點：使用者往往還在找動作，不應每移一下就建立比較或碰儲存交易。排除把兩支影片硬套同一把原片尺：不同開頭與時長仍須獨立定位，共同比較仍交給既有共同時間線。示範 focus 放大目前是疊影的老師大小／X／Y 控制，25–400% 與鏡像順序保持；本次未增加原生播放器裁切或把疊影裁切套用至左右輸出。

瀏覽器回歸 `source-time-rulers` 核對實際原生定位、目前／已選秒數、拖曳無寫入、鍵盤與前後界限、明確兩側起點、共同比較鎖定、真正成檔、壞檔與取消保全、320–1440px 版面；另與疊影匯出／既有鍵盤／大小位置／焦點回歸同輪驗證。這是合成 Chrome 功能證據，原生 Safari、手機實體觸控、讀屏實聽與人工易用性仍未驗證。


本輪基於已合併 #147 的 main `807f1e3e0f2b41d58125f3bd2afca1d254af549f`。同輪五項（時間尺、疊影實檔匯出、既有鍵盤、疊影大小／位置及焦點）全部通過、0 page errors；保留前一輪舊基線的四項結果，沒有挪為整合版。新增 UI 函式使儲存 VM 測試缺視圖替身的首次失敗已保留，補上同類替身後原保全斷言全部保留，時間尺本身由真正瀏覽器另驗。人工查看雙側尺快照，320–1440px 無水平溢出。

疊影回歸在本輪也產生六份真正下載；未把 #146 的產品外播放收據改標本版本。額外的本輪離站播放器重跑因另一工作持有共用媒體鎖而未執行，不接管或移除他人鎖。原編碼／音訊程式未改，已通過的功能與未驗證的完整媒體／裝置品質分開記錄。最終提交仍由自己的 CI 完整回歸核對。

## 54. #149 暫時收斂為已錄雙片比較

使用者指定本階段只開放兩支已錄影片的選片、起點校正、左右／疊影預覽與 VS 下載。`body[data-comparison-only]` 是唯一介面開關，`data-deferred` 標記暫藏頁首重複入口、預覽版長說明、相機／倒數／即時錄影、筆記／拍點／動作庫／歷史、備份管理／離線容量／診斷／頁尾、原片重複下載與系統分享。整合保留後來 #153 的疊影大小位置控制與 #158 更新按鈕／草稿保護，避免簡化時退回舊主線；不再套用原分支假設控制已隱藏的單欄 CSS。之後移除 body 標記即可恢復；不加設定頁、帳號、依賴或第二份播放器，不刪任何舊筆記／原片，也不改 schema。未採用直接刪 DOM 或媒體程式，避免破壞現有事件綁定與資料救援。

首次只顯示兩側選片；CSS 沿用已提交的 `self-selection[data-source]` 摘要，左片就緒先顯示片段設定，兩片就緒才顯示秒數尺、校正、疊影及輸出，不另建立 UI 狀態。停止鍵在可停止的工作／播放中才顯示；忙碌中的取消仍沿原保全流程，閒置收起時交回可見焦點。移除簡化頁的「正在保留已錄資料」暫時提示，但錯誤、進度及真正取消結果仍公開可讀。保存未確認的救援區保持可見，並重新顯示已有的原片下載；啟動儲存錯誤也送到可見狀態列，不能藏進停用的資料管理區。

App 回歸的既有完整介面案例在產品模組執行前明確移除 DOM 顯示開關（來源與 SW 雜湊不改），保留所有原斷言及順序，收據記為 `retained-full-interface`，只驗證暫存程式未退步；不能據此宣稱目前開放錄影。新增 `simplified-comparison` 在未改寫 HTML 的真正預設介面驗選片、鍵盤、窄版、預覽停止、匯出真下載、壞檔／取消保全與零硬體擷取；獨立記為 `comparison-only-default`。人工／Safari／真機與 G1–G7 不由這些回歸代替。


### #161 與簡化預設頁的長片入口保護

全長預設可能超過原 60 秒比較護欄；右片的提交前仍須通過 recipe／comparison，不能為了載入放寬資料契約。簡化首頁因此在左片成功後就顯示既有片段設定，讓使用者先選短段；雙側尺、校正與輸出仍等兩片就緒。沿原來源摘要用 CSS 控制，不新增狀態或自動裁短。排除繼續等右片成功才顯示欄位：那會讓長片先被拒絕，卻沒有可見的恢復入口。

既有真正預設頁回歸追加 80 秒示範保持全長、右片被原護欄拒絕且筆記不變、可見欄位縮短至 15 秒後成功重試。原短片、鍵盤、取消、舊輸出保全及窄版斷言保留。第一次本機驗證被其他作業的 wx 媒體鎖擋下，尚未啟動瀏覽器；不是產品失敗或回歸成功，完整整合結果另綁最終 PR head。

完整片長秒數的浮點往返由共用 `practiceRange` 以整數毫秒檢查上界，與原比較配方一致；新選片、重開與手動練習共用此修正。直接執行產品函式的單元回歸先重現 65001ms 誤拒，再確認完整邊界通過、超出 1ms／逆序／負值／空值／無限值仍拒絕；不要求使用者少選一毫秒，也不加另一套時間門檻。

整合 `55af174` 的完整 CI 保留 71／72：真正預設頁長片拒絕／可見縮短重試通過，唯獨原 `overlay-export` 新增的混合比例迴圈在 80 秒示範後未先選兩秒，導致右片依原護欄拒絕、offset 停用並逾時。修正只把本例原有兩秒範圍明確放到右片載入前，另在配對失敗時輸出原狀態；原三種比例、四種鏡像、七份成品／像素、取消保全及十五秒期限不變。後續完整輪另綁新 head，不把 71／72 或單項成功改寫為整輪通過。


### #165／#166 整合：共用人物來源，試看調整保持獨立

先依當前來源時間取人物跟隨裁切，再由 `drawVideoLayer` 做鏡像及各框縮放／位移；疊影與可調並排共用此來源，原並排沿原裁切 draw。可調並排的六個手動值仍不進配方、輸出辨識或成品；人物跟隨按 #165 的設定影響原並排及疊影成品。匯出不重畫額外試看框，也不新增解碼器、時鐘或分析服務。排除整段選一邊的 drawOverlay：那會遺漏另一功能的裁切或手動變換。

保留 main 的全長預設、長片可見縮短入口與毫秒精度保護；新試看回歸在載入右片前明確選原短段。74 個不同情境保留原 72 案順序，再追加試看與人物跟隨；兩個新功能均明示走真正預設頁。人物回歸另比對兩側實際上衣中心／面積，確認試看採相同裁切，再改試看大小核對原並排與疊影完全不變。既有鏡像、混色、七份成檔、取消與資料保全斷言及期限保留；不以合成結果代簽真人／真機。

整合後的短合成回歸保留失敗：未調整側在鏡像重畫前後有 1 階原生色彩捨入；直式預設由中心矩陣另畫時與原並排最大差 2 階。可調框改先複用原並排 canvas，只裁清並繪製真正調整的一側，未調整與重設後保留同一畫素，亦省去重複影片繪圖。裁切隔離回歸將另一側快照放到鏡像／位移完成後、極端縮放與跨線位移之前，仍要求逐像素完全相等；不放寬差異門檻、期限或原成檔斷言。新 head 另跑完整矩陣，舊結果不改寫。

#163 的短片重連審查另由既有 relink 回歸先重現：原 65 秒筆記保存三秒重連副本，重開卻把 B 設回 65 秒。`openVideoNotes` 改以本次成功解碼的 `referenceDurationMs` 作全長預設；缺媒體時才以原筆記片長顯示，不更動持久化 metadata。回歸保留完整筆記／媒體快照比對、超界標記、原生重連失敗與舊 VS 保全，另確認重開後 B 等於實際短片長度且真的可以開始／停止循環；沒有裁掉原標記或改寫筆記片長。毫秒回歸補上審查提到的 16001ms 精確邊界，超出 1ms 仍拒絕。

#168 最後版 fd486ed 的左右／疊影播放分區保留，共用原操作鎖與暫停，來源 4bea26b 的像素容忍放寬不採用：整合版未調整側複用原畫面，預設與人物鏡像後仍要求完全相等。新增分區屬實際產品變更，故以新 head 重跑完整 74 案，不沿用前版完整輪結果。

### 本輪整合：停止能取消尚未啟動的聲音

像播放器還在等系統允許出聲，按停止也應立即回到可操作畫面。單側跟隨製作在原生 AudioContext 尚未 running 時，沿既有 mediaAction 等待 statechange，保留原15秒事件期限及 AbortSignal；不直接等待可能永久 pending 的 resume 承諾。取消會關閉本輪音訊、保留兩側舊成品，之後可重試。已用真正暫停的 AudioContext 先重現舊版停止後仍卡住，再於原 follow-results 回歸驗證取消、close、兩側舊URL保留及後續正常重製；沒有放寬期限或改儲存。#172 的補邊座標三案與 #173 的五案失敗／重試／釋放測試整併在同一原產品來源與既有VM計數器，兩組斷言均保留。

### #19 拍號與顯示秒數使用同一毫秒快照

播到一拍交界時，秒數與拍號現在看同一個時間點。原生時間如0.349999秒會顯示0.350，但舊拍號仍以未取整時間判成「第一拍之前」；先以直接執行原renderBeatPosition的單元重現紅燈，修正後一次讀取來源時間，取整到畫面既有的毫秒精度供秒數與拍號共用。不改來源時鐘、BPM、播放／匯出映射或純beatPosition的精度。完整CI ee18a11保留74／75，beats原錯誤沒有快照，不能把此邊界缺陷宣稱為唯一成因；瀏覽器原120ms／速度／拍號斷言與期限均保留，只補失敗快照診斷，新head另跑完整75案。

## 55. #182 版本更新紀錄與里程碑草稿

2026-11-01：用官方 release-please manifest 的單一根目錄 node 策略更新 `package.json`、版本 manifest 與 `CHANGELOG.md`，不新增產品執行期依賴。空 manifest／開發版 `0.0.0` 不虛構發行；首次版本 `0.1.0`，bootstrap 固定導入前 main，之後按 Conventional Commits 推進 SemVer。使用者版本號不取代既有 SW／下載包內容雜湊或 sourceRevision。

採明確里程碑的 workflow_dispatch，分 prepare PR 與 draft Release；固定 action commit、main 與本 repo，只有該 job 提升必要寫入權限。`draft=true` 保留人工公開發布，未啟用強制 tag、資產上傳或部署。Harness CI 增加手動入口，補內建 token 建 PR 不觸發 CI 的官方限制；同一 head 仍須通過完整檢查。

排除每次 Preview Deploy／push 都發布、付費服務、私人 token、自寫 commit 解析器及將完整 Git history 貼成公告。版本 PR 的檔案與 PR 筆記須一起人工整理；draft 階段只讀已合併 PR 以免覆寫筆記。設定驗證不代表遠端發布、真機驗收或 #15 完成。操作與官方依據統一放 [RELEASE.md](docs/RELEASE.md#版本與更新說明)。

## README coverage badge

首頁的小牌子像成績單：CI 顯示 main 最新檢查狀態，三個 coverage 牌子顯示上次完整測試實際走過多少行、函式和分支。點任一 coverage 牌子即可看來源提交、分子／分母及 CI 報告；首次合併並通過 main CI 後才有數字。新一輪失敗或尚未完成會保留上次成功數字，因此仍需一起看 CI 狀態。桌面預覽階段與非商用授權牌子分別連到現行使用說明與 LICENSE。

沿用 `test:coverage:app` 的全 `web/*.js` 分母與 Istanbul 計數；`scripts/coverage-badges.ts` 拒絕失敗、局部、髒來源、錯誤提交、缺少模組或未完成清理的收據，並重算原始計數比對摘要與最終收據。沿用原百分比，不把 99.99 四捨五入成 100。單元報表仍獨立，不把其載入模組的數字冒充全 App。

PR 與 main CI 在實際下載重開成功後產生 `app-coverage-report` artifact（30 天），只含三份 Shields endpoint JSON、完整摘要、來源指紋、README 及可離線開啟的原始碼 HTML 報表；不含影片、profile 或資料庫。僅 push main 且三個既有工作都成功後，獨立 `coverage-badges` 工作以內建短期 token 更新 `codex/coverage-badges` 分支，永不寫 main、不強推；動手前確認遠端 main 尚是本輪提交。所有測試工作保持 contents:read，寫入權限只給此工作，不 checkout 或執行 PR 程式。

README 的 coverage 使用 [Shields endpoint](https://shields.io/badges/endpoint-badge) 讀取該分支 JSON，CI 使用 [GitHub 原生狀態 badge](https://docs.github.com/en/actions/how-tos/monitor-workflows/add-a-status-badge)。GitHub／Shields 的快取可能延遲顯示；最後成功輪的來源仍可從 badge 連結核對。未測、失敗與尚未建立的 endpoint 不會被填成假分數。

排除手寫固定百分比（會過期）、只顯示單元載入模組（遺漏主畫面／儲存／SW）、將報告 commit 回 main（污染產品歷史與遞迴 CI），以及額外 coverage 帳號／秘密或部署（現有 GitHub 已足夠）。此變更不增加產品對外服務依賴，也不提高 coverage 或代替真機驗收。

## 比較與 VS 匯出放寬至五分鐘（#195）

白話用法：選兩支已錄好的舞蹈影片，選一段放慢後不超過五分鐘的範圍，就能整段比較與輸出。原速五分鐘可直接使用；半速最多選兩分半的來源。原片不會被裁掉，輸出約要等片段本身的時間，保持頁面在前景即可。新相機錄影仍是 15–60 秒，單側人物跟隨結果仍是 60 秒。

原先 60 秒是初期驗收與資源護欄，不是瀏覽器固定規定。2026-11-01 依使用者需求，`timeline.js` 的 `MAX_COMPARISON_MS=300_000` 同時供比較、配方／備份與 Safari 音訊使用；上限按 `(B-A)/r` 計算，合法交集與正負 offset 映射不變。`captureDuration` 額外驗證實際規劃不超過 60 秒，避免比較上限放寬後被截成 60 秒而意外接受長錄影。不改交換格式版本或資料庫 schema，舊合法備份仍可讀；包含長配方的新備份需用本版或更新版本匯入。

Safari 僅解碼合法來源交集，來源 PCM 最多 300 秒／48kHz／雙聲道 float32，即 115,200,000 bytes（約 109.86 MiB），不含其他媒體與編碼記憶體。封包總量由時長預算推導，包含 AAC 暖機與首尾跨界，不再保留舊 2900 包限制；八包在途、8 MiB metadata、250,000 索引、16 KiB 單包、十秒無交付期限與格式白名單維持。取消／失敗沿原清理與保全流程，原 ±100ms、250ms 凍結與成檔覆蓋護欄不變。

排除只改介面數字（保存與 Safari 仍會拒絕）、同時放寬相機／跟隨分析（屬另一條長時間驗收）、解除所有時長限制（無資源上界），以及本次引入分段音訊排程／新編碼套件（增加聲畫接縫與同步風險，先保留既有有界路徑）。五分鐘會增加記憶體與等待時間；真機／Safari 長片、取消、完整成檔與網站外播放結果按實測來源記錄，不能承接舊 60 秒結果。相關邊界、時間映射、備份往返及五分鐘 PCM 回歸在既有單元測試；獨立媒體測試若遇共用鎖占用須記未驗證，不搶占其他工作。

本輪驗證：從 main `2f3a2c4` 的獨立工作樹修改，Bun 1.4.4，`bun run check` 通過 697 tests／3738 expects、418 檔公開掃描、型別、lint 與建置，靜態 `0c899fa5c65d6e51`；既有 19 項 lint info 保留。新增 `long-comparison.js` 已通過語法檢查；三次媒體啟動均因共用鎖占用而在產生素材、啟動瀏覽器與主機之前結束，最後一次自然等候 90 秒仍未取得鎖。因此五分鐘真正匯出／取消、完整下載解碼、網站外重播及原生 Safari／手機仍為未驗證，五分鐘 PCM 測試使用受控解碼器，不能冒充瀏覽器結果。草稿 PR 保留此缺口，未合併或發布。

### 2026-11-01：五分鐘實際成檔、下載及離站重播續驗

白話結果：兩支合成舞段已真的做成一支五分鐘 VS，按下載取得的檔案與網站保存的內容完全相同。關掉原工作台後，電腦在斷網狀態從檔案開啟，自然播完約五分鐘；沒有快轉、跳到結尾或用假事件代替完成。先前「未能啟動長片驗證」保留為歷史，本段補齊桌面 Chrome 的這次實際結果。

受測產品固定 PR #197 的 `850b3d251333cec0e9993436c8b06f705307fac7`／靜態 `0c899fa5c65d6e51`，macOS 27.0.1、Google Chrome 156.0.8078.76 無視窗、Bun 1.4.4。原生媒體測試在另一個專用 QA 目錄凍結此提交，本聊天逐檔核對 17 份來源、23 份建置及原版 `long-comparison.js`／`download-playback.js`，下載 hash 與收據相符後另外重做完整解碼；不是拿宿主工作目錄的其他提交當作本 PR。所有來源與輸出均為合成素材，未使用實體相機／麥克風或上傳影片。

| 實際檢查 | 結果 |
| --- | --- |
| 原生 320 秒雙片、三速度 300 秒設定、超界及取消保全 | 通過；配方備份往返相同，真正成檔為原速單輪 |
| 匯出與下載 | 300,158ms；MP4／1280×720／299.965792 秒；11,329,909 bytes |
| 下載與 IndexedDB 相同 | SHA256 `e7df2baae9a1e116d29a920e514f2b58e5bafea443535314cb63ae7d91622438`，逐份讀回核對 |
| 獨立解碼品質 | 9,084 格、30.28fps；最大兩側差 66.667ms、最大來源時鐘差 46.866ms、最長凍結 84.9ms，完整首尾覆蓋通過 |
| 來源音訊與真正聲畫事件 | 660Hz 老師聲音保留、880Hz 自己聲音排除；299 個內部閃光／音量事件最大差 94.733ms、首尾新增聲畫漂移 −21.034ms，原 100ms 門檻通過 |
| 關站後離線 `file:` 自然播放 | `ended=true`、error=0、音訊解碼 4,178,552 bytes；播放 API 回報 9,088 格／13 dropped，與成檔解碼品質分開記錄 |
| 完整解碼與清理 | 原驗證及本聊天重做 FFmpeg 均 exit 0／stderr 空；瀏覽器已知程序退出、自有主機停止、各自 nonce 鎖釋放 |

長測片在原 12 位影格碼另加兩位 epoch，避免 4,096 格繞回，來源起點改 0 秒；沿原分析器保留 100ms 同步／覆蓋、250ms 凍結與最低 24fps。聲畫量尺先以合成正控制校準，再確認只延後音訊 250ms 的負控制會被原 100ms 拒絕，最後只分析唯一首輪產品下載。AAC 前響造成提示重複計數、負控制參數缺前導零的兩次工具失敗及原收據保留，修正量尺與命令後才分析產品，沒有改產品／成片或放寬門檻。本機收據保留於 ignored `output/issue195-verified-receipts/`，含來源／實際下載／品質／離站播放與最後核對。

本次證據只涵蓋原速五分鐘單輪；0.5×／0.75× 的真正五分鐘成檔、十輪穩定性、原生 Safari／手機及真人聽感仍未驗證。無視窗靜音環境的音訊解碼與頻譜不能代替人工聽到的聲音；原 G1–G7、獨立審查、合併及發布界線維持。本輪只追加匿名文件，產品執行檔 bytes 維持受測版。

### 2026-11-02：慢速五分鐘首輪續驗（#195）

白話用法：老師片選 150 秒配 0.5×、或選 225 秒配 0.75×，自己的片各走原速 300 秒，才能量完整五分鐘共同區間；兩片各自的碼表要先換成共同時間。[本輪匿名證據](docs/evidence/issue-195-slow-five-minute.md)分開記真正成檔、下載與保存內容相同、關站後離線自然播放，以及每份掉格原值與未驗項。

只將既有 `long-comparison.js` 的實際輸出速度參數化，預設 1× 路徑保持原順序；三速度 300 秒設定、超界／取消保全及備份斷言不變。受測產品固定 `7dede9f41ac7fc4be31a59bdd38c98ce487ae5ca`／靜態 `80faff7573fa1d79`，產品程式不改；兩案各做一次真正長輸出。原量尺沿原數值，僅按 `positions` 換算兩支原始碼表片及慢速提示事件，先以已知映射正控制與音訊延後 250ms 負控制校準。排除把右側也當慢速、改成片時間戳、放寬門檻或用設定成功冒充成檔；0.5× 的解碼精度、舊輸入模型及空摘要窗工具失敗保留，只重讀同一首輪下載。

指南的相對證據連結須離線可讀，因此既有封裝明列清單只補本票匿名文件；首次提交 hook 的缺檔拒絕保留，不改封裝檢查或把 raw／媒體帶入包。本輪 macOS 27.2／Chrome 156.0.8078.76 headless 的結果不移記舊原速或原生 Safari；十輪、真人聽感、實體／手機、資源峰值、獨立審查、合併及發布仍各自驗收。相機與單側跟隨上限未變。

## 比較起點與預覽暫停／續播（#10）

像把兩本翻頁書各翻到同一招：在兩側拖到同一個動作，按「設為起點」就夠了。播放時同一按鈕變成「暫停」，再按「繼續」會接著剛才那一頁播放；因為兩片共用一條進度，不會各自回到開頭。

預設雙片頁只保留兩側定位尺與「當下畫面設為起點」，第 02 區收起重複的練習起點數字欄；±10／50ms 微調與共同時間線保留。原 `offset` 欄沿用暫藏工具開關，仍是同一配方的內部值，未新增起點狀態或修改 schema／時間映射。排除另存 C 或刪除共用欄位，以免舊工具與保存／重連出現兩套資料。

預覽以原 `operation`／`timeline` 執行；只讓目前預覽入口保持可按，顯示「暫停」，取消後顯示「繼續」並沿用共同時間線。另一區、準備中與合成期間仍停用播放入口，避免多輪聲音或繞過保存護欄。結束後清除本輪入口；片尾沿用原 20ms 回頭規則。排除解除整個 fieldset 的鎖或建立第二套播放器，因為換片／對齊／合成仍需一致的互斥與取消保全。

真正預設頁的 `simplified-comparison` 回歸檢查保留的定位尺、兩種入口各三次原地暫停／續播、兩側媒體時間與共同時間線、暫停不前進、片尾重播、合成鎖、配方保全及真實 VS 下載；結果與裝置限制記在 PR。自動化合成素材不代替原生 Safari、真人／實體手機或 G1–G7 品質驗收。

完整 CI 在 `aec71bc` 的四個預設頁案例仍填舊 `offset` 欄而逾時。四案改走可見的自己片定位尺與「設為起點」，片段欄位改用真正 Tab 失焦，保留既有時間映射、像素、音軌、保存、取消及期限斷言。可調並排的無交集案例改選自己片尾作起點，仍驗證無畫面時停用及恢復；不以強制顯示舊欄位、移除簡化模式、直接改內部值或延長等待期限換取通過。產品 JS 與時間契約不變，完整 CI 必須重新通過才合併。

續修 `07c0b98` 的完整 CI 已通過可調並排與耗時案例，另揭露兩個測試疏漏：人物案例後段仍呼叫共用 `set`，單側結果的 range 填值需寫 `0.5` 而非 `.5`。保留共用失焦入口與原範圍失效斷言，數值僅補前導 0；不更動產品、音軌或期限，兩個原失敗紀錄保留，完整 CI 再次通過才合併。

## 單側跟隨的手勢音訊與資源所有權（#194）

像按下開始時先把聲音的門打開，再慢慢找人物位置。仍是框選後按一次「確認選框並分析跟隨」，不必在分析結束後再按一次。先準備音訊環境不會先播放原片；真正聲音仍沿製片排程啟動，取消或失敗則關掉這一輪的門，保留舊影片。

`withFollowAudio` 在確認／更新結果的同步點按處建立並呼叫原生 `AudioContext.resume()`，早於 `operation` 的 ready／保存等待及人物 Worker。啟動與分析並行，沒有把音訊等待加到模型分析前；原分析／製片／總等待的計時邊界保留。共用操作的父取消與啟動拒絕傳入同一控制器，分析前即已拒絕也走原失敗報告，不誤標為使用者取消。

`makeResult` 把同一環境交給 `exportFollow` 的選用參數。原製片 finally 關閉已交付的資源；介面所有者另保護分析取消、Worker 啟動失敗、音訊拒絕及操作完全未開始的分支。操作確實進入時先完成關閉才恢復全頁控制，未進入時也回收預先建立的環境。保留內部五參數呼叫的原自建路徑，沒有新增第二套輸出或常駐音訊環境。

不改 8Hz／模型／定位與呈現屏障、PCM、播放或錄影排程、編碼、原 100ms 聲畫及片長護欄。排除延長15秒期限、在製片時另建一個音訊環境、要求使用者多按一次，以及先採臨時播放器DOM連接：原生單一時機對照已可成檔，先前直接API的100ms失敗不是同一個準備逾時，不能據此擴大產品修補。保留原成功交換點，錯誤／取消不覆蓋舊追蹤、成品、原片或配方。

回歸旁聽真正 AudioContext／Worker 的順序與手勢，不偽造 running、解碼或成功輸出；沿既有兩條供聲情境驗兩側音軌、像素、鏡像、取消及資料保全，另驗分析前後的資源所有權。原生對照、候選修正、獨立播放與裝置驗收各自綁來源，詳見上述證據。

### #197 與主線預覽控制整合

五分鐘比較與同一顆按鈕暫停／續播可以一起使用：兩側仍各用定位尺設定起點，選定區間放慢後最多五分鐘。整合主線 `19e7c12` 時保留兩份設計與證據，使用說明採新的起點／續播操作及五分鐘上限；不以選單邊文件解衝突。產品自動合併保留主線的預覽操作鎖與本 PR 共用上限，沒有修改匯出時間映射、音訊或品質門檻。主線更新的可見控制與暫停續播回歸一併保留，整合來源另跑完整 CI；`850b3d2` 的五分鐘成片數據仍只歸屬原受測來源。


## #11 單一慢速雙片的內容／擷取／PTS診斷

[完整方法與首錯](docs/evidence/issue-11-vs-native-diagnostic.md)：從#215精確head依賴分支重用原產品匯出，只加獨立QA旁聽與標題空白的合成序號。來源碼可能重複，因此用magic／反碼／CRC把每次paint與原生PNG、成檔packet／frame PTS聯結，缺碼／多義照實列出；排除按第N次request或callback補配。產品十四JS、時間映射、編碼與原100／250ms及90秒護欄不改，不加依賴、產品路由或下載包資源。

唯一0.75×／60秒原生Safari27.2案的真正下載，尾三格PTS皆60.008秒，聲畫最大150ms，保留第一次並停止產品重跑。約150ms相位差也在繪圖後AudioContext讀值可見；音源ended後原生captureTime繼續前進而成檔PTS停留。固定upstream recorder的音訊賦時是候選解釋，未對應安裝binary、不代表舊130ms根因已定位或修好。排除修PTS、重編碼、固定音訊補償、扣除來源一格或刪尾格取得通過。

新增的同流video與PNG讀回有負擔，非原樣產品驗收；metadata／像素非原子、rVFC跳格與物理時鐘誤差仍有限制。既有file旁聽頁接受同資料夾合成檔名與有界watchdog，仍只由原生Play啟動；undefined音訊欄位、掉格2及完整解碼DTS警告如實保留。資料閒置／兩次重開精確相等，原39份媒體保留；#11、完整矩陣／十輪、真機及指定終審不結案。

### #194 與五分鐘上限／人物加速的主線整合

先把聲音準備好，再啟動找人的助手；助手需要改用相容模式時，仍保留同一輪停止與舊成果保護。整合已合併的主線148f584（#197、#199），保留五分鐘共用上限、SIMD能力判斷及全新Worker相容回退；確認前的音訊失敗檢查必須留在第一次createWorker之前，不能用任一邊完整覆蓋另一邊。原音訊所有權、資料交換點、模型／8Hz、取樣／編碼與品質期限不改。bbbf6e6的原生三秒證據保留原來源；本次整合另驗，不把合併後來源稱為原生已重跑。

整合版f1da093另完成原生十秒片段的兩側鍵盤確認、實際更新停止、分析取消／空白選框保全及三份真下載關站後獨立重播。使用原四秒動作加連續停格尾段，排除循環接點跳躍，目的只為留出按停止的時間；不能當成十秒持續動作品質證據。首次座標確認在進入產品時已無暫時啟動資格，雖立即resume仍逾時；鍵盤對照成功後全頁舊錯誤訊息也未立即清除，兩項限制與首份失敗均保留，沒有中途改產品或延長期限。CI350同head完整78案成功，仍不代替獨立審查或裝置／發布驗收；詳見#194證據文件本輪段落。


## 獨立節拍器與人聲數拍估算（#220）

首頁只增加 `/metronome.html` 入口。原生 Web Audio 節拍器支援 20–300 BPM、小數速度、1／3／4／8 拍重音、音量、半速／倍速與點拍；以 `AudioContext.currentTime` 提前排定短提示音，畫面用 rAF 顯示已到時的拍點。換速度／拍數清除已排聲音後重新起拍；延遲過大、背景、離頁停止，避免補打過期拍點。它是獨立練習工具，不自動改寫影片拍點或混入 VS 音軌，開始按鍵決定起拍相位；一般原聲播放可與節拍器一起試聽，分析啟動時才停止節拍器，避免干擾判斷。

使用者選取本機音訊／影片並移到清楚數拍的位置，播放最多 20 秒，以 AudioWorklet 在音訊執行緒收集 100Hz RMS 包絡（最多 2,000 個數值）。沿瀏覽器原生媒體解碼，不整檔讀入或 `decodeAudioData`，大型 MOV 也不產生整片 PCM 副本。原聲直通供試聽；聲音與檔名不外傳、不進 IndexedDB。選片由原生播放錯誤決定格式是否可用，不以副檔名保證。

包絡平滑、扣除底噪後做正規化自相關，低相關、靜音或不足六秒明確拒絕；用候選速度與半速／倍速處理音節和拍點的歧義。人聲停頓、變速、說話與節奏性噪音仍可能誤判，所以結果只顯示為建議，需按「使用」才套用。穩定程度是啟發式標籤，不是校準過的機率。取消、暫停、seek、變速、播放錯誤與超時會丟棄片段；工作序號拒絕舊結果。頁面隱藏即停止，離頁釋放資源，bfcache 往返保留暫停狀態。

排除雲端語音辨識／AI API（隱私與免費核心）、第三方音樂辨識（人聲數拍不需識曲）、完整影片轉碼（大檔記憶體與手機負擔）及把控制全塞首頁（比較流程已擁擠）。沒有新增 runtime 依賴；新靜態頁面、模組與 worklet 加入同一白名單，建置／下載包／離線 manifest 共用。

合成數拍與噪音／靜音、誤觸測試見 `tests/unit/tempo.test.ts`；建置後執行 `bun --no-env-file scripts/verify-metronome.ts` 可重跑原生解碼／worklet／取消與窄版流程。瀏覽器自動化與本機範例只證明流程及估算可運行；不代表人工聽感、真實 BPM 標註或實體手機／Safari 已驗收。


### #221 更新中斷回歸的資源順序

白話：測試像只收到新課本第一張紙就強制關機，再確認舊課本和筆記還在。新增節拍器後，原先擋住的樣式表前多了幾張紙，讓「只完成第一張」的測試前置失效。

技術：`forced-install-restart.ts` 改依實際 manifest 的第二份資源設定 HTTP barrier，仍精確斷言候選只有 `/`，保留原生生命週期、SIGKILL、同 profile 離線重開、舊 cache 與 metadata／Blob 逐項比對。產品 SW、資源排序、原期限及 Linux job 均不改；原 Linux 失敗、本機同因重現、修正後 macOS 通過與 Linux 待驗界線見[中斷證據](docs/evidence/issue-13-forced-install.md#221-節拍器新增資源後的中斷前置修正2026-11-03)。排除挪動產品檔案避開舊假設或放寬 partial-cache 斷言。


### #223 節拍器保留原工作台

白話：開節拍器像多拿一個節拍工具，原來擺好的兩支影片仍留在桌上。首頁明示另開分頁；使用完切回原分頁，無須重新找原片。節拍器上的「開啟練舞工作台」只開新首頁，不把新首頁稱作原工作台。

技術：首頁用原生 `target=_blank`／`rel=noopener`，避免同頁導航觸發主畫面的 pagehide 與 session File 釋放，也不授予工具操控原分頁的能力。節拍器仍可直接開啟、無需 opener。排除自動把原片寫入 IndexedDB、跨分頁同步、儲存 object URL 或重建比較配方：此缺陷只需保留原頁，不應改動使用者的保存選擇。`scripts/verify-metronome.ts` 先真正選兩支合成片，核對另開與關閉後原來源及完整 library 保持，再沿原 120 BPM／取消／窄版驗證；另測無 opener 直接開頁可開始／停止。

驗證來源：PR #221 `ec286311002f73616ea36cc4d0408e3601acac1b` 加本次五檔修正，產品 JavaScript 全部未改；受測時尚未提交，不把結果冒充乾淨提交重跑。macOS arm64／Chrome 156.0.8078.76 headless／Bun 1.4.4；只用三秒合成影片與二十秒合成數拍，未存取私人媒體、相機或麥克風。

原建置 `ee5ddfa6bae1d6ec` 的同頁往返已重現：原雙片有來源，回首頁後兩側來源皆空。新增回歸同原建置在五秒內收不到 popup，按預期拒絕；修正建置 `c5b39d5859458487` 沿相同回歸通過，開啟／關閉工具後原雙片 URL 與完整 library（含 revision、take／配方）相同，瀏覽器 `window.opener` 為 null，無 opener 直接開頁可正常開始／停止。原 120 BPM 原生解碼／worklet、套用、半速／倍速、無效輸入、原聲並播、背景停止處理、320px 與兩次取消重試仍通過，頁面錯誤零；自有瀏覽器／主機正常關閉、鎖依自有 nonce 釋放。

以上只證明隔離 Chrome 的流程及資料保全；未驗證 Safari、實體手機、觸控／讀屏、人工聽感或完整 G1–G7，亦未宣稱發布。


### #227 分析準備期間的媒體取消

白話：按分析後，聲音工具還在準備時也能改主意。暫停、拖到別段或變速都會取消這次分析；晚到的工具不能再偷偷開播。明確按分析仍可從片尾重播，也會把原先慢速播放切回分析需要的原速。

技術：`analysisStarting` 與 `analyzing` 共用原生 pause／seeking／ratechange 取消入口；取消遞增既有 generation，後續 resume／addModule／play 等待依原 token 守門，不新增逾時。片尾 `currentTime=0` 與 `playbackRate=1` 本身也送相同事件，故只記當次 generation 真正需要的 seek／rate 初始化，按實際目標值各消耗一次；其餘事件照常取消，取消同時清掉預期。排除只在最後檢查按鈕狀態、把事件全忽略或延長 28 秒期限：前者容許舊工作重播，後者會吞掉使用者明確改段。未新增 runtime 依賴、工作排程器或第二套分析流程。

版本與重現：原產品 PR #225 `ec5106a0a43be97de82792bd48a51669f51ad4a5`、`metronome.js` SHA-256 `3cbb94cf10931919384eb845ca82a6db1becc9f7c0d3388af6d40fb47dee636e`。Bun 1.4.4／macOS arm64／Chrome 156.0.8078.76，21 秒合成 WAV。先真正播放再按分析，只將原生 Worklet.addModule 呼叫延後，解除後仍轉交原方法／原 promise；pause／seek／rate 三案均重現舊工作重新播放、顯示正在分析。首次無拒絕出口的 request 觀察未完成，僅停止確認屬本輪的九個自有程序、全退出後釋鎖；第二次有界 request 觀察雖逾時，產品已正常分析，表明網路攔截沒有形成 Worklet hold。這兩份工具前置失敗保留，不當作產品成敗；轉換觀察方式後才確認缺陷。

先紅後綠的 `tests/browser/metronome-startup.ts` 已接入原 `scripts/verify-metronome.ts`，原碼在第一個 module／pause 案五秒內無法取消而被拒絕。修正後，module 與 resume 邊界各三個原生 pause／currentTime／playbackRate 案全部及時取消；解除邊界後先等原生 promise 真正 fulfilled／rejected（原值／拒絕照常轉交），才核對仍暫停、沒有新結果、可重試；不用固定毫秒等待冒充舊工作已結束。另驗片尾真正 ended 後重播及原 0.75× 明確分析回 1×，兩正例皆可開始再取消。只延後原生方法，不派送假媒體事件、不偽造成功結果，也未改產品期限。原工作台雙片／完整 library 保全、noopener、直接入口、二十秒 120 BPM 原生解碼／worklet、控制、背景處理、320px 及兩次取消重試亦完整通過、零頁面例外。

綠燈受測為上述基線加本次產品／回歸工作樹，正常建置與原始日誌留本機 ignored／暫存證據，不冒稱提交後乾淨來源重跑。原有影音／BPM 門檻不變；完成後自有測試子程序 exit0、瀏覽器與主機關閉，外部包裝核對自有 nonce 釋鎖。原生 Safari、實體手機、人工聽感及完整 G1–G7 未由此合成回歸驗收。重跑使用正常 `bun run check`、`bun run build`，再執行原 `bun --no-env-file scripts/verify-metronome.ts`；須先取得共同影音鎖，不與原生媒體量測競跑。

完整檢查：Bun 1.4.4 `bun run check` 通過 757 tests／4,198 expects／0 fail，公開掃描、型別、lint、build 通過，保留原 19 項 lint info。修正建置 `07cdd7b66289af39`；`web/metronome.js` SHA-256 `c4ee81c0351701215b4162e3df04b201ebc83b1705e19f61955a8ad4cecddf0a`，加強後 startup helper SHA-256 `fb5f548f2467ef95c26ad62ff0c664a02caaea6b28116c474f5aae00b46290cd`。最後整輪六個受控原生等待的 settlement 均為 fulfilled，之後才核對取消與不重播；兩個合法初始化及原二十秒分析亦通過。該輪日誌 SHA-256 `55bb3cdb824ac3aab5401cafbdc7c92d0728498ee19b8fc6f0401283b7ec267f`，退出碼 0 且自有 nonce 釋鎖；原始日誌不公開。等待補測時曾在啟動前遇共同鎖 EEXIST，當次沒有開瀏覽器或改鎖，後續等持有者正常收尾才重跑。


## #257 主機 HTML 轉址與離線導航

白話：網站主機會把「節拍器.html」帶到短網址；離線助手存下這張帶轉址紀錄的頁面後，瀏覽器反而不讓它拿來開新分頁。修正像把內容核對好後，重新裝入沒有舊轉址紀錄的信封；原本筆記、影片與離線副本都保留。遇到舊版仍可先開 `/metronome`，修正版則讓原 `/metronome.html` 在線／離線都能開啟，並沿用保存工作後由使用者同意更新的流程。

技術：Cloudflare 的預設 [HTML handling](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/) 令 `.html` 回307到無副檔名路徑。install 的 fetch follow 後，CacheStorage 保存真正 `redirected=true` 的200 Response；導航 `redirect=manual` 的 respondWith 不能直接交付這種回應。`web/sw.js` 在完整 manifest SHA256 核對後，僅對 navigate＋redirected 回應用相同 body／status／headers 建立新 Response；一般模組與樣式不改回應URL語意。缺檔在線補回則明確 follow 後核對原路徑雜湊，再保存與回覆。非白名單／非GET／其他origin仍不接管，錯版仍503且不寫cache，更新同意與DB不改。

排除只改首頁短網址（繞過既有manifest路徑、不能證明離線）、停用SW／清網站資料（失去離線或危及使用者資料）、改主機全站HTML政策（影響其他既有URL）以及省略雜湊驗證。沿原Ubuntu工作追加真307／原生Chrome導航回歸，腳本 `scripts/verify-metronome-routing.ts` 也可建置後單獨執行。公開站先在隔離瀏覽器重現「未受SW控制200、受控後ERR_FAILED、短網址200」；同主機行為的本機回歸先紅後綠，詳見[網站證據](docs/evidence/issue-15-web-package.md#257-html-轉址導航修正)。部署、瀏覽器取得新版與本機驗證分開記錄，不能把PR或本機綠燈寫成正式站已恢復。


## 56. 面試與系統架構全景視覺化（Interview & Architectural Visual Guides）

本節專為技術面試、系統架構審查與技術交流設計。Dance Stamp 作為純前端本機優先（Local-First）的高難度多媒體 Web 應用，涉及音畫微秒級同步、Web Audio API 聲路自訂、Web Worker 背景 WASM 推論與 IndexedDB 交易安全。以下將最關鍵的四大架構流程轉化為視覺化 Mermaid 圖表，並同時提供「小朋友解說（ELI5）」與「資深工程師技術深度原理與取捨」。

---

### 56.1 架構總覽：Local-First 零雲端系統架構與隱私邊界

#### 小朋友解說（ELI5）
就像你在自己的書桌上畫圖、剪貼照片，完全不需要把日記本寄到別人家；所有的跳舞影片、鏡頭錄影和筆記，都只存放在你的瀏覽器小抽屜裡。外面的網站伺服器只負責把「工具箱（網頁程式碼）」借給你，絕對碰不到也看不到你的任何影片。

#### 技術原理與設計決策
Dance Stamp 徹底落實 Local-First 原則。所有媒體處理均由瀏覽器原生 Web API 完成，杜絕伺服器轉碼帶來的頻寬、算力成本與隱私外洩風險。
1. **沙盒存取**：使用者透過 HTML5 File API 選取本機影片，或透過 `navigator.mediaDevices.getUserMedia` 啟動本機鏡頭，媒體物件僅以記憶體 Blob URL 形式存在，離頁即釋放。
2. **純靜態交付**：靜態主機（如 Cloudflare Pages）僅提供經 SHA-256 校驗的同源靜態資源（HTML/JS/WASM/CSS），Service Worker 嚴格限制僅快取白名單內的同源靜態檔案。
3. **儲存隔離**：筆記、標記與時間配方透過 Dexie 存入本機 IndexedDB；錄影分段資料（Chunks）與本機工作透過 staging 隔離，絕無背景自動上傳機制。選用的 Google Drive 雲端同步亦要求使用者明確授權並由前端直接調用 Google API，不設中介後端代理。

```mermaid
flowchart TD
    subgraph ClientSandbox ["使用者本機瀏覽器沙盒 (Local-First Client Sandbox)"]
        subgraph LocalInputs ["本機資料與輸入 (零未授權外傳)"]
            RefFile["示範影片檔 (File API)"]
            SelfFile["練習/自拍影片檔 (File API / Camera)"]
            CameraStream["相機即時串流 (getUserMedia)"]
        end

        subgraph CoreEngine ["瀏覽器核心引擎 (Vanilla TS & Web Standards)"]
            SyncClock["雙片時間映射與同步時鐘<br/>t_ref = A + r*t, t_self = t + δ"]
            CanvasEngine["HTML5 Canvas 雙片渲染<br/>(左右並排中線靠齊 / 半透明疊影)"]
            AudioEngine["Web Audio API 音訊路由<br/>(自然變調 / 示範聲輸出 / 排除自拍回音)"]
            WorkerBridge["Web Worker 隔離橋接<br/>(MediaPipe WASM 人物追蹤)"]
        end

        subgraph StorageLayer ["本機儲存與交易保護 (IndexedDB / Dexie)"]
            MetaDB[("筆記/標記/配方 Metadata<br/>(短交易提交)")]
            ChunkStaging["錄影/分段 Staging Chunks"]
            CrashRecovery["未確認中斷救援機制<br/>(failed / recoverable 狀態保護)"]
            JSONExport["JSON 筆記備份匯出<br/>(純文字交換，不含大影片)"]
        end

        subgraph MediaOutput ["成檔與匯出 (MediaRecorder)"]
            VSBlob["單一 VS 左右合成影片 (Blob)"]
            FollowBlob["單側人物跟隨裁切影片 (Blob)"]
            LocalDownload["本機直接下載 / 離線播放驗證"]
        end
    end

    subgraph ExternalBoundary ["外部網路嚴格邊界"]
        StaticCDN["靜態託管主機<br/>(僅首次下載 HTML/JS/WASM 靜態資源)"]
        GoogleDrive["選用個人 Google Drive<br/>(OAuth 本人專屬空間，預設關閉)"]
    end

    RefFile --> SyncClock
    SelfFile --> SyncClock
    CameraStream --> SyncClock
    SyncClock --> CanvasEngine
    SyncClock --> AudioEngine
    RefFile --> WorkerBridge
    CanvasEngine --> VSBlob
    AudioEngine --> VSBlob
    WorkerBridge --> FollowBlob
    VSBlob --> LocalDownload
    FollowBlob --> LocalDownload
    SyncClock --> MetaDB
    CameraStream --> ChunkStaging
    ChunkStaging --> CrashRecovery
    MetaDB --> JSONExport
    StaticCDN -.->|"同源靜態白名單資源"| CoreEngine
    VSBlob -.->|"使用者明確點選才上傳"| GoogleDrive
```

---

### 56.2 影音同步核心：雙片時間映射與 VS 即時匯出管線

#### 小朋友解說（ELI5）
就像把兩台播放機排在一起，一台放老師的舞步，一台放自己的練習。因為每個人開始跳的時間不一樣，所以我們用尺算出差距（偏移量），讓兩邊的動作整整齊齊地同步播放；接著拿一塊大畫布把兩邊畫面拼在一起，接上老師原片的音樂，最後用瀏覽器內建的錄影機錄成一支全新的「對照影片」。

#### 技術原理與設計決策
1. **時間映射契約**：
   - 示範影片時間：$t_{\text{ref}} = A + r \times t$（$A$ 為示範起點，$r$ 為慢速比率 $0.5, 0.75, 1.0$，$t$ 為練習經過秒數）。
   - 自拍影片時間：$t_{\text{self}} = t + \delta$（$\delta$ 為手動微調偏移量，既有影片入口以使用者選取的起點 $C$ 初始化）。
   - 合法時間交集：$L = \max(0, -\delta)$ 至 $U = \min((B-A)/r, D-\delta)$，若 $U \le L$ 則禁止合成。
2. **畫面渲染與格率控制**：
   - 透過前景單一時鐘（`requestAnimationFrame` 或原生 `requestVideoFrameCallback`）驅動，配合 30fps 預算控制器（Paint Budget），確保同一影格預算內不重複繪製、遇到掉影格時不補畫追趕以保持相位。
   - 支援「左右並排（中線靠齊，外側黑邊）」與「半透明疊影（依透明度覆蓋）」兩種版面模式，並套用獨立鏡像矩陣（`transform`）。
3. **音訊路由與抗回音架構**：
   - 示範音訊透過 `AudioContext.createMediaElementSource()` 提取並直接連接至 `createMediaStreamDestination()`，採隨播放速度自然變調（避開瀏覽器不同實作的音高保持演算法所引入的微小漂移）。
   - 自拍端音訊預設靜音、不混入輸出串流，徹底根除麥克風收錄環境喇叭聲所造成的空洞回音。
4. **串流編碼與落盤**：
   - 結合 Canvas `captureStream(30)` 視訊軌與音訊目標節點軌道，傳入 `MediaRecorder` 執行即時編碼（優先偵測 MP4/H.264/AAC，備援 WebM/VP8/Opus），透過 `ondataavailable` 接收分段 Blob 並最終組裝為可單獨下載的成品。

```mermaid
flowchart TD
    subgraph VideoInput ["1. 雙片輸入與時間契約"]
        VRef["示範影片 (Reference Video)<br/>起點 A, 播放速率 r"]
        VSelf["自拍/練習影片 (Self Video)<br/>起點 C, 偏移量 δ"]
        TimeContract["時間映射公式<br/>t_ref = A + r * t<br/>t_self = t + δ<br/>合法交集 L 到 U"]
    end

    subgraph VideoPipeline ["2. 視訊圖層合成 (HTML5 Canvas)"]
        VRef -->|"等比 fit / 獨立鏡像"| CanvasLayer["Canvas 畫布 (1280x720)<br/>左右並排中線靠齊 或 半透明疊影"]
        VSelf -->|"等比 fit / 獨立鏡像"| CanvasLayer
        TimerSource["前景計時器 (rAF / rVFC)<br/>30fps 繪圖預算控制"] --> CanvasLayer
        CanvasLayer -->|"captureStream(30)"| VideoTrack["合成視訊軌 (Video Track)"]
    end

    subgraph AudioPipeline ["3. 音訊提取與路由 (Web Audio API)"]
        VRef -->|"示範音訊"| SourceNode["createMediaElementSource()"]
        SourceNode --> AudioCtx["AudioContext<br/>(隨速度 r 自然變調，避免音高演算法漂移)"]
        AudioCtx --> DestNode["createMediaStreamDestination()<br/>(獨立錄音聲路)"]
        DestNode --> AudioTrack["示範音訊軌 (Audio Track)"]
        VSelf -.->|"自拍音軌靜音"| AudioMute["靜音 (防止環境回音重疊)"]
    end

    subgraph ExportPipeline ["4. 串流編碼與落盤 (MediaRecorder)"]
        VideoTrack --> MixedStream["MediaStream (合併影音軌)"]
        AudioTrack --> MixedStream
        MixedStream --> Recorder["MediaRecorder<br/>(MP4/H.264/AAC 或 WebM/VP8/Opus)"]
        Recorder -->|"ondataavailable"| ChunkCollector["分段 Blob Chunks"]
        ChunkCollector --> FinalBlob["單一 VS 影片檔 (Blob URL)"]
        FinalBlob --> OutVerify["使用者下載與離站播放驗證"]
    end
```

---

### 56.3 背景智慧推論：WASM Web Worker 人物跟隨與單側裁切

#### 小朋友解說（ELI5）
跳舞影片裡常常有其他人或雜亂的背景，我們請了一位在幕後算數學的小助手（Web Worker），用人工智慧幫我們緊緊盯住畫面中的主角。小助手算出主角每一秒的移動路線後，主畫面就可以像攝影師一樣，自動把鏡頭推近、裁切出主角的全身特寫，而且因為運算是在幕後進行，你看影片時畫面完全不會卡頓！

#### 技術原理與設計決策
1. **執行緒職責隔離**：
   - 瀏覽器主執行緒負責 60fps UI 互動、雙播放器控制與 Canvas 渲染。
   - 重度機器學習模型（MediaPipe 人體偵測 WASM 模型）被完全隔離在獨立的 Web Worker 內執行，避免阻塞主執行緒事件循環（Event Loop）。
2. **生命週期與記憶體防護**：
   - **隨用即棄**：推論分析完成後，Worker 立即執行 `terminate()` 銷毀，徹底釋放 WASM 模型的數十 MB 記憶體空間，後續影片裁切製作時不再保留模型記憶體。
   - **平滑濾波與偶數尺寸**：人體邊界框（Bounding Box）座標經過平滑濾波算法以消除逐影格跳動；裁切尺寸鎖定為偶數邊長、長邊上限 1280，避免視訊編碼器因奇數維度崩潰。
3. **成片即預覽（What You See Is What You Get）**：
   - 先透過 `follow-export.js` 真正產出單側裁切影片 Blob，再交由原生 `<video>` 播放器預覽。這保證了使用者在網頁上看到的播放效果與下載檔案完全為同一份 bytes，排除重造一套 Canvas 播放器所帶來的時間軸負擔。

```mermaid
sequenceDiagram
    autonumber
    actor User as 使用者
    participant UI as 主執行緒 (UI & Main Canvas)
    participant Worker as Person Worker (Web Worker)
    participant WASM as MediaPipe WASM 模型
    participant Export as follow-export (獨立裁切成片)

    User->>UI: 點選「框選人物」並拖曳身體範圍
    UI->>Worker: postMessage 傳送初始化與影格資訊
    Worker->>WASM: 背景非同步載入推論模型 (零卡頓 60fps UI)
    loop 逐影格分析 (片段區間)
        UI->>Worker: 傳送當前影格 (VideoFrame / ImageBitmap)
        Worker->>WASM: 執行人體姿勢與邊界偵測
        WASM-->>Worker: 回傳人體邊界框 (Bounding Box: x, y, w, h)
        Worker->>Worker: 執行平滑濾波 (平滑鏡頭軌跡，消除抖動)
        Worker-->>UI: postMessage 回傳當前平滑剪裁座標
    end
    Worker->>Worker: 推論結束，Worker.terminate() 立即釋放模型記憶體
    UI->>Export: 依平滑軌跡動態裁切原片 (原速原音、偶數尺寸限制)
    Export-->>UI: 產出單側裁切影片 Blob URL
    UI->>User: 原生播放器預覽與下載 (預覽與成片 bytes 完全一致)
```

---

### 56.4 資料安全與中斷防護：IndexedDB 短交易與崩潰復原狀態機

#### 小朋友解說（ELI5）
就像寫日記時，先把新寫的那一頁放在「暫存資料夾」，等整篇都寫好、檢查字跡完整後，才正式收進大書櫃。如果在寫到一半時電腦突然沒電或分頁被關掉，下次打開時，系統不會壞掉，而是會溫柔地問你：「剛才有沒寫完的草稿，你要把它存下來還是丟掉？」，絕對不會偷偷把你的原始筆記刪掉。

#### 技術原理與設計決策
1. **短交易原則（Short Transactions）**：
   - 瀏覽器 IndexedDB 嚴禁將大型媒體二進位串流與中繼資料（Metadata）混入同一個長交易中，否則任何非同步延遲皆會導致交易逾時（Transaction Inactive / Abort）。
   - 筆記、標記與時間配方透過短交易原子化更新；大型影片與分段 Chunks 則以獨立 Key 逐塊落盤於 Staging 空間。
2. **三階段交易與未確認狀態保護**：
   - **Staging 階段**：錄影或匯入過程中，chunks 依序寫入暫存區。若發生頁面關閉、斷電或 Quota 滿溢，狀態標記為 `failed` 或 `recoverable`。
   - **復原機制（Crash Recovery）**：重開頁面時，若偵測到未完成交易，系統不自動清除資料，而是提供「救援下載」或由使用者確認後安全復原，保證原片與歷史筆記毫髮無傷。
   - **Commit 階段**：所有資料與指紋核對無誤後，以單一短交易更新狀態為 `ready`。

```mermaid
stateDiagram-v2
    [*] --> Idle: 應用程式啟動 / 讀取現有筆記
    
    Idle --> Staging: 使用者開始錄影 / 匯入資料
    state Staging {
        [*] --> WritingChunks: 依序寫入分段資料塊 (Chunks)
        WritingChunks --> WritingChunks: 新 chunk 到達 (保持順序落盤)
        WritingChunks --> Incomplete: 發生異常 (關閉分頁 / 斷電 / 記憶體 Quota 滿)
        WritingChunks --> ReadyToCommit: 全部 chunks 正常接收完成
    }

    Incomplete --> Recoverable: 標記為未確認/待救援狀態 (failed / recoverable)
    state Recoverable {
        [*] --> PromptUser: 頁面重開提示「發現未確認保存資料」
        PromptUser --> RescueExport: 救援下載 (匯出原始已存 chunks)
        PromptUser --> DiscardCleanup: 使用者確認捨棄 (安全清理交易鎖，不傷原片)
    }

    ReadyToCommit --> ShortTransaction: 開啟短交易更新 Metadata
    ShortTransaction --> Committed: 交易成功 (更新 status: ready)
    Committed --> Idle: 完成落盤 (持久保存於本機 IndexedDB)
```

---

### 56.5 面試高頻考點精選與系統設計回答技巧（Interview Cheat Sheet）

在前端資深工程師、多媒體技術或全端系統設計面試中，Dance Stamp 的架構具備極高含金量。以下精選面試官最常切入的 4 大核心問題與答題要點：

#### Q1：為什麼選擇 Local-First（純前端本機架構），而不使用後端轉碼伺服器？
- **白話回答**：
  練舞者的自拍涉及高度個人隱私，沒有人希望自己的私人跳舞影片被上傳到未知伺服器；而且影片轉碼需要昂貴的雲端伺服器與頻寬費用，純前端架構讓軟體能永遠免費且開源。
- **架構深層要點**：
  1. **隱私與合規**：零伺服器外傳，GDPR 與個人資料安全從架構層面直接達成。
  2. **營運成本**：無運算伺服器（Zero Server Compute Cost），靜態主機搭配 Service Worker 離線快取，分發成本趨近於零。
  3. **挑戰與取捨**：瀏覽器資源受限（記憶體峰值、單執行緒限制、各家編碼器支援不一）。我們透過 Web Worker 隔離運算、短交易防爆防崩潰，以及嚴格的有界記憶體管理（如 Safari 300 秒音訊限制）克服裝置端瓶頸。

#### Q2：前端要如何保證兩支不同幀率、時間長度的影片在畫面合成與播放時絕對同步？
- **白話回答**：
  我們不用計時器土法煉鋼去各自播放兩支影片，而是建立單一的「指揮官時鐘」與數學公式，每一影格都嚴格根據公式算出兩片各自應該停在哪一毫秒，再畫到畫布上。
- **架構深層要點**：
  1. **數學時間契約**：定義示範時間 $t_{\text{ref}} = A + r \times t$ 與自拍時間 $t_{\text{self}} = t + \delta$。
  2. **前景繪圖時脈**：利用 `requestAnimationFrame` 配合 30fps 預算控制器（Paint Budget），確保整格邊界不被浮點往返影響，遇到掉幀時「只畫當下一格，不補畫追趕」以維持相位。
  3. **音訊防漂移**：Web Audio API 直接掛載示範原片音軌，採自然變調（隨速度變速），排除瀏覽器音高維持演算法造成的時間漂移與聲音相位延遲。

#### Q3：在前端網頁中執行深度學習模型（MediaPipe 人物偵測）如何保證 UI 不卡頓（60fps）？
- **白話回答**：
  把吃力的運算交給後台專屬的臨時工（Web Worker），算完之後立刻讓它下班並釋放記憶體，主畫面只負責漂漂亮亮地播放影片。
- **架構深層要點**：
  1. **執行緒解耦**：UI 主執行緒負責 DOM 與 Canvas，WASM 推論模型與張量計算全數移至 Web Worker，透過非同步 `postMessage` 傳遞輕量座標（Bounding Box）。
  2. **記憶體生命週期管理**：分析結束後立即呼叫 `Worker.terminate()`，回收數十 MB 的 WASM 模型堆疊，防止與後續的 MediaRecorder 編碼記憶體產生競爭峰值。
  3. **平滑化演算法**：在 Worker 內部對座標進行平滑濾波，輸出平滑鏡頭軌跡，使主執行緒的裁切畫面如專業攝影師鏡頭般平順。

#### Q4：IndexedDB 大容量二進位資料讀寫，如何避免瀏覽器突然崩潰或關閉時造成資料庫損壞？
- **白話回答**：
  就像會計記帳一樣，寫帳冊時先寫在草稿紙（Staging），全部算完核對無誤後才正式入帳（Ready）。如果算到一半跳電，帳冊不會壞，下次開機還能把草稿紙找回來。
- **架構深層要點**：
  1. **短交易原則**：分離二進位大型 Chunk 寫入與 JSON 中繼資料更新，杜絕長交易因事件延遲而遭瀏覽器強制 abort。
  2. **未完成狀態容錯（Crash Recovery State Machine）**：Chunk 寫入期間標記為 `staging`；遭遇非預期中斷時轉為 `failed` / `recoverable` 狀態，重開機時主動提示救援下載或安全清理，維持資料庫的 ACID 與冪等性。

---

## 57. 無頭瀏覽器舞者真實動線巡檢（#356）

### 小朋友解說（ELI5）

每次做好新功能，就像做好一座新遊樂場，我們先請一個機器人小朋友從大門走進去試玩一次：看看標題和按鈕有沒有乖乖出現、把兩支「假裝的測試影片」放進去、調慢速度、按一下左右鏡像、點一下播放和暫停，再換成小手機的螢幕寬度檢查按鈕有沒有跑到畫面外面。玩完後它會交出一張「遊樂場健檢單」，只記錄哪些地方正常、哪些壞掉或略過，**絕對不會替舞者打分數**，也**不會用到任何真實影片、相機或連上外網**。

### 技術原理與取捨

1. **重用既有工具與本機隔離**：
   - `scripts/playtest-journey.ts`（指令 `bun run playtest:web`）直接重用 repo 既有的 `playwright-core`、`scripts/web-assets.ts`（`webPaths` 與 `webHeaders`）及 `Bun.serve` 的符號連結防護，只綁定 `127.0.0.1` 隨機空埠，不新增重量級依賴或付費服務。
   - 瀏覽器 context 明確停用 Service Worker（`serviceWorkers: 'block'`）、清空權限並移除 `navigator.mediaDevices`，且透過 `context.route('**/*', ...)` 與 `context.routeWebSocket('**/*', ...)` 攔截非本機 HTTP／WebSocket 請求（僅放行同源 `http://127.0.0.1:<port>`、同源 `ws://127.0.0.1:<port>`、同源 `blob:`、`data:` 與 `about:`，網址解析失敗採 fail-closed 阻斷），確保巡檢全程零外傳、零觸碰真實相機。
2. **兩階段視窗與合成媒體檢查**：
   - 啟動前先以 `lstatSync` 拒絕符號連結的建置目錄或 `index.html`，於初始首頁與雙片就緒兩個階段分別檢查桌面（`1280x800`）與手機（`390x844`）兩個 viewport 的水平溢位（`scrollWidth <= clientWidth + 1`，容許 1px 子像素誤差）與關鍵控制項非零 `boundingBox`。
   - 透過本機 `ffmpeg`（附 15 秒逾時保護）即時在記憶體產生 5 秒非對稱 `testsrc` 合成 MP4（不將影片寫入 Git）；先以設定 `preload = 'auto'` 的獨立 `<video>` 實測解碼（區分 `supported`、`unsupported` 與 `timeout`），缺 Chrome／Chromium、`ffmpeg`、確認不支援編解碼或獨立探測逾時時誠實標記 `skip` 並說明確切原因，應用內的載入回滾、逾時或播放失敗一律標記 `fail`。
   - 互動驗證不只讀回表單值：切換速度須反映於 `#intersection` 摘要且狀態列無錯誤、逐一開啟雙側鏡像須各自讓並排 `#canvas` 左右半部像素實際翻轉、播放須確認 `#pause-comparison` 顯示與雙片時間皆前進，並於 5 秒片尾前主動點擊暫停恢復 idle。
   - 同時收集 `pageerror`、`console.error` 與被阻斷的外部請求次數，三者任一非零皆判定為 `fail`；若瀏覽器啟動或頁面操作中途擲錯，仍輸出結構化 `fail` 報告至 stdout／指定輸出檔（寫檔前檢查 repo 內父目錄非符號連結，並以 `O_NOFOLLOW` 與 `fstatSync` 拒絕符號連結與硬連結覆寫）。
3. **匿名性與純函式設計**：
   - 判定與報告邏輯抽離為 `evaluatePlaytestChecks`、`formatPlaytestMarkdown`、`sanitizePlaytestDetail`、`isAllowedLocalRequest` 與 `isAllowedLocalWebSocket` 等純函式，由 `tests/unit/playtestJourney.test.ts` 快速驗證 `pass`／`fail`／`skip` 與匿名性保證（輸出前遮蔽路徑、網址、信箱、電話與舞者評分字眼，且固定 `dancerScoring: false`）。
4. **維持預設檢查快速、退出碼與誠實邊界**：
   - **取捨**：不將無頭瀏覽器完整巡檢塞進預設 `bun run check`，保留 `bun run check` 的快速回饋；只有需要驗證瀏覽器互動時按需執行 `bun run playtest:web`（或先 `bun run build`）。
   - **退出碼約定**：`overallStatus === 'fail'` 回傳 exit code `1`；`pass` 與 `skip` 皆回傳 `0`，自動化呼叫端須檢查 JSON 的 `overallStatus` 欄位，不可只憑退出碼區分通過與略過。
   - **邊界聲明**：自動化無頭巡檢能抓到版面溢位、零寬高控制項與執行期例外，但**不等同真機觸控手感、聽感同步或實機相機錄影／匯出驗收**（見 [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)）。

---

## 58. 雙人舞 Lead／Follow 角色標籤與多角度示範片切換（#351）

### 小朋友解說（ELI5）

以前學雙人舞，老師有時會拍兩支影片：一支是「正面 Lead 男步」，一支是「背面 Follow 女步」。以前想換角度看，得先退出去重新翻資料夾找影片，很怕不小心把剛寫到一半的筆記弄丟。現在只要把兩支示範片貼上「角色（Lead／Follow／Solo）」和「視角（正面／背面／側面）」小貼紙，再連到同一個動作，畫面旁邊就會出現一排切換按鈕！按下切換前，它會先幫你檢查有沒有沒存檔的筆記或拍點；如果另一支影片剛好不在這台裝置上，它也會停下來提醒「缺片，需要另選原檔」並打開重連視窗，完全不會把你正在看的影片和其他角度的資料弄壞。

### 技術原理與取捨

1. **不另升版的向下相容資料模型（沿用 #259 之 `schemaVersion: 3`）**：
   - 於 `Video` 新增選填欄位 `role?: 'lead' | 'follow' | 'solo' | 'unspecified'` 與 `angleLabel?: string`（≤200 字元），#351 本身不新增資料表或額外升版，與 #259 的 `Library.schemaVersion: 3`（`preparations` 表）共用同一版本並維持 IndexedDB store version `1`。
   - `web/library.js` 的 `validateBackup` 透過 `Object.hasOwn(videoRoles, v.role)` 嚴格拒絕非法角色字串與原型鍵；欄位未提供時保持省略，確保既有 v1／v2 與 v3 備份及 `mergeBackup` 往返完全相容。
   - `createShare` 維持既有允許清單，不自動將 `role`／`angleLabel` 納入分享 JSON。
   - `matchesRoleAndAngle` 由 `web/library.js` 匯出，統一 `searchLibrary` 與多角度切換器的篩選語意（篩選 `unspecified` 一併匹配尚未填寫 `role` 的舊影片；`angleLabel` 採 NFKC 小寫子字串比對；角色或視角篩選啟用時不回傳無標記的孤立動作）。
2. **純邏輯多角度模組（`web/multi-angle.js`）**：
   - 新增零 DOM／IO 依賴的 `web/multi-angle.js` 並登記於 `scripts/web-assets.ts`（同步納入建置、本機伺服器、離線快取與打包白名單）。
   - 重用既有 `Move` → `Marker.moveId` → `Video` 關聯（不新增第二份索引表、不破壞單片 `reference` asset 假設）：`listSiblingAnglesForVideo` 僅在同動作關聯至少 2 支不同影片時顯示 `#angle-switcher`，避免單片使用者多出空切換列；`listAnglesForMove` 供動作庫 `#move-results` 顯示角色／視角徽章與一鍵切換鈕。
   - `evaluateAngleSwitchGuard` 固定防呆順序：先檢查目標存在／是否同片 → 阻擋未保存草稿（`beatDirty`、`marker-form`、`metadataDirty`、`moveDirty`）→ 檢查目標影片是否缺片（若缺片回傳含「缺片，需要另選原檔」的提示並指示導向既有 `openMediaRelink`，不切換 `currentVideoId` 或清空現有畫面）→ 若已有進行中比較則先要求確認，避免無聲清掉自拍預覽或跨角度錯綁 `activeTakeId`。
   - `clampComparisonRangeForAngle` 在切換成功後保留原本的倍速、偏移與鏡像設定，僅將起訖時間安全夾限於新片長與 `MAX_COMPARISON_MS` 之內。
3. **介面配置與資源安全取捨**：
   - `#angle-switcher` 置於左側 `.video-card` 的 `#reference-stage` 下方，位於 `[data-deferred]` 與 `#compare` 之外，維持 `#358` 可見性／禁用邊界契約；同時於 `#practice` 新增 `#video-role`／`#video-angle`，並於 `#library-panel` 新增 `#library-role`／`#library-angle`。
   - **取捨**：切換前透過 `loadCandidate` 先驗證並解碼目標視角影片，若解碼失敗或取消則還原原示範 URL／播放位置，且絕不改動原角度影片已儲存的 `beatGrid`、標記、take 或配方。若進行中比較經使用者確認切換，會明確解除舊角度 `activeTakeId` 並清空當次 `self` 預覽，避免後續編輯誤寫進原角度的 take；原角度的 take 與配方仍完整保留於 `state.data`。
   - **未驗證邊界**：本功能目前以單元測試與純邏輯／VM 沙盒驗證，尚未完成手機 Safari／Chrome 實機多角度切換與重連驗收。
