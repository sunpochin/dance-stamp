<!-- 檔案用途：記錄 MVE-1 音訊自動對時與 MVE-2 PoseLandmarker／Mediabunny 基準實測結果。所在層：匿名工程證據。主要關聯：TECHNICAL.md、scripts/qa/ai-mve/README.md、#269。 -->
# #269：AI-Native MVE-1 音訊自動對時與 MVE-2 骨架／解碼基準

## ELI5：這兩個實驗證實了什麼？

我們沒有動到任何網站主程式，先在隔離的實驗工具裡測了兩件最影響練舞體感的事：

1. **一鍵自動對時（MVE-1）**：不用再兩支影片各拉半天對齊起點。電腦在 **25 毫秒內**（不到眨眼十分之一）就能比對聲音節拍，把「晚幾秒開始」與「是不是跟 0.75 倍慢速跳」一起算出來；就算加上模擬房間回音與背景雜訊，誤差也在 **0 到 31 毫秒**之間（比人手按 `±50ms` 微調按鈕還準）。
2. **換掉慢速跳格與只畫紅框的模型（MVE-2）**：
   - 現在每張照片都要叫瀏覽器「跳轉畫面」才能抓圖，光跳轉 481 次就花掉 **10.99 秒**；改用連續解碼工具（`Mediabunny VideoSampleSink`）後，抓圖只要 **0.34 秒**（快了 **32 倍**）。
   - 把原本只吐出方框的模型換成「33 點人體骨架（`PoseLandmarker Lite`）」，整段 60 秒分析從 **32.96 秒降到 6.33 秒**（快 **5.21 倍**），而且同時拿到肩膀、腰、腳踝座標，未來能直接做到「疊影一鍵自動對齊身高」。
   - 原本匯出 10 秒裁切影片要跟跳著等 10 秒鐘，用離線快編只要 **0.85 秒**（快 **11.7 倍**）。

> [!NOTE]
> 以上皆為本機合成素材實測，尚未用真實手機外放錄影（轉身遮擋、喇叭回音、環境噪音）驗證，不能直接等同真人場景表現或取代產品驗收。

---

## 技術設計、實測環境與數字

- 追蹤 issue：[#269](https://github.com/sunpochin/dance-stamp/issues/269)（初版原型已於 PR `#270`／`f566189` 合併，並於 `6e1c7e8` 將 EfficientDet 模型載入改至 `ensureVisionModel(root)` 且移出互斥鎖；本輪補強邊界防護與 `0.5×`／負向合成覆蓋）
- 工具入口：[MVE 執行說明](../../scripts/qa/ai-mve/README.md)（零改動 `web/` 與 `package.json`）
- 測試環境：Apple M4 Pro／macOS 27.3／Bun 1.4.4／Chrome 159.0.8154.113 headless／FFmpeg

### MVE-1：本機頻譜通量互相關對時（`scripts/qa/ai-mve/audio-sync.ts`）

使用 8 kHz 單聲道 PCM、256-sample Hann 窗（10ms hop）計算對數正半波頻譜通量（Spectral Flux），搭配 Radix-2 FFT 線性互相關與重疊區間精確 Pearson 正規化及拋物線子格內插；同步評估 `1× / 0.75× / 0.5×`。

初版 4 案例（PR `#270`）：

| 情境 | 目標速率 | 偵測速率 | 目標偏移 | 偵測偏移 | 誤差 | 相關係數 | 區辨比 | DSP 耗時 | 結果 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `clean-pos-offset` | 1× | 1× | +3200 ms | +3200 ms | 0 ms | 1.0000 | 3.851 | 24.64 ms | Pass |
| `clean-neg-offset` | 1× | 1× | -2450 ms | -2450 ms | 0 ms | 0.9998 | 3.336 | 16.85 ms | Pass |
| `reverb-noisy-room`（含帶通、回音、粉紅噪音） | 1× | 1× | +1850 ms | +1850 ms | 0 ms | 0.8583 | 3.526 | 25.11 ms | Pass |
| `slow-0.75x-noisy`（`atempo=0.75`＋回音噪音） | 0.75× | 0.75× | +1500 ms | +1469 ms | -31 ms | 0.4328 | 1.984 | 24.00 ms | Pass |

補強後 6 案例實測（含 Issue #269 指定之 `0.5×` 與等距節拍器負向控制，2026-12-31）：

| 情境 | 目標速率 | 偵測速率 | 目標偏移 | 偵測偏移 | 誤差 | 相關係數 | 區辨比 | `confident` | DSP 耗時 | 結果 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `clean-pos-offset` | 1× | 1× | +3200 ms | +3200 ms | 0 ms | 1.0000 | 3.851 | `true` | 28.33 ms | Pass |
| `clean-neg-offset` | 1× | 1× | -2450 ms | -2450 ms | 0 ms | 0.9998 | 3.336 | `true` | 25.29 ms | Pass |
| `reverb-noisy-room` | 1× | 1× | +1850 ms | +1850 ms | 0 ms | 0.8584 | 3.489 | `true` | 29.60 ms | Pass |
| `slow-0.75x-noisy`（粉紅噪音 `amplitude=0.045`） | 0.75× | 0.75× | +1500 ms | +1469 ms | -31 ms | 0.4368 | 2.005 | `true` | 48.29 ms | Pass |
| `slow-0.5x-noisy`（`atempo=0.5`＋回音＋粉紅噪音 `amplitude=0.035`） | 0.5× | 0.5× | +1500 ms | +1474 ms | -26 ms | 0.5513 | 2.293 | `true` | 159.51 ms | Pass |
| `periodic-metronome-reject`（固定 0.5s 等距點擊） | 拒答 | 1× | 拒答 | +1500 ms | — | 1.0000 | 1.000 | `false` | 20.52 ms | Pass |

- **單元測試**：`tests/unit/audioSyncMve.test.ts` **7/7 pass（23 expect()）**（新增 `0.5×` 慢速、等距節拍器拒絕、`maxOffsetSec=0` 零延遲不偽造區辨比，以及無效 `rates`／`hopMs`／`sampleRate`／負 `maxOffsetSec` 拋出 `RangeError`）。
- **邊界補強**：區分 `maxOffsetSec = 0` 與未指定、無肩部外可比較樣本時將 `confidenceRatio` 設為 `0`、拋物線內插僅限嚴格凹向下（`denom < -1e-9`）、移除未使用匯入並驗證 CLI `--rates` 與缺值錯誤；`0.5×` 因重取樣包絡長度加倍，FFT 耗時由 ~25–48ms 升至 ~160ms（仍低於 500ms 門檻）。

### MVE-2：60 秒長 GOP（`-g 300`）481 影格對照與 10 秒離線裁切匯出

固定與 [#192](issue-192-follow-simd.md) 相同規格之 60 秒 960×540 30fps 合成片（SHA-256 `7797661fe3261ec1b8dd2b966957698cd155fffb379f65d068a05484ab8564b2`，908,096 B）。對照模型：`efficientdet-lite0.tflite`（4,602,795 B，SHA-256 `0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb`）與 `pose_landmarker_lite.task`（5,777,746 B，SHA-256 `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`）。

| 模式 | 總耗時 | 速度 (FPS) | 相對基線提速 | 解碼耗時 | 推論耗時 | 檢出率 | 框中心抖動 / 肩踝高變異 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `baseline-seek-efficientdet`（CPU SIMD） | 32,958.5 ms | 14.59 | 1.00× | 10,987.7 ms | 21,519.4 ms | 100% (481/481) | 0.01018 / — |
| `mediabunny-efficientdet`（CPU SIMD） | 22,022.1 ms | 21.84 | 1.50× | 338.7 ms | 21,599.8 ms | 100% (481/481) | 0.01018 / — |
| `mediabunny-pose-cpu`（CPU SIMD） | **6,328.9 ms** | **76.00** | **5.21×** | 294.8 ms | 5,972.1 ms | 100% (481/481) | 0.00740 / **0.0015** |
| `mediabunny-pose-gpu`（GPU delegate） | 8,549.7 ms | 56.26 | 3.85× | 232.1 ms | 8,253.0 ms | 100% (481/481) | 0.00740 / 0.0015 |
| `mediabunny-export-10s`（480×640 30fps H.264+AAC） | **854.1 ms** | 300 格 | **11.71× vs 即時** | — | — | 662,039 B | — |

### 補強驗證：MVE-2 資源釋放與 CLI 防護（10 秒合成煙霧測試，2026-12-31）

本輪未變更 60 秒基線量測條件；另補上 `waitVideoEvent` 30 秒逾時（`page.evaluate` 不套用 `page.setDefaultTimeout`）、`runBaselineSeekEfficientDet`／`runMediabunnyAnalysis` 初始化階段例外時仍執行 `try/finally` 釋放、`runMediabunnyExport10s` 未完成時主動 `output.cancel()`，以及 `--seconds` 與缺值參數檢查。以 `--seconds 10` 驗證 5 模式全數通過且全域媒體鎖已釋放（`status: passed`、`lockReleased: true`）：

| 模式（10 秒煙霧驗證） | 總耗時 | 速度 / 輸出 | 相對基線 | 解碼 / 推論 | 檢出率 |
| --- | --- | --- | --- | --- | --- |
| `baseline-seek-efficientdet` | 9,235.4 ms | 8.77 FPS | 1.00× | 3,122.4 ms / 3,891.5 ms | 100% |
| `mediabunny-efficientdet` | 4,578.8 ms | 17.69 FPS | 2.02× | 251.1 ms / 4,150.2 ms | 100% |
| `mediabunny-pose-cpu` | 1,523.3 ms | 53.17 FPS | 6.06× | 89.8 ms / 1,113.0 ms | 100% |
| `mediabunny-pose-gpu` | 1,292.4 ms | 62.67 FPS | 7.15× | 68.5 ms / 1,159.0 ms | 100% |
| `mediabunny-export-10s` | 828.3 ms | 300 格 / 662,193 B | 12.07× vs 即時 | — | — |

註：10 秒短片受暖機比例影響，不取代上方 60 秒長 GOP 基線，僅確認清理／逾時防護修補未破壞瀏覽器執行流程。

### 關鍵發現與 Go / Kill 判斷

1. **僅替換解碼管線就有 32.4× 解碼提速**：`VideoSampleSink.samplesAtTimestamps` 把 481 格抓圖從 `10,987.7 ms` 壓到 `338.7 ms`。
2. **`PoseLandmarker Lite (CPU SIMD)` 反而比 GPU delegate 更穩且快 5.21×**：無頭 Chrome 下 GPU delegate 雖然 P50 單格推論只需 `5.6 ms`（CPU 為 `12.1 ms`），但受到著色器暖機與排程尖峰影響，均值反而拉高到 `17.158 ms`（總耗時 `8.55 s`）；CPU SIMD 則以穩定的 `12.416 ms` 均值在 **6.33 秒**內完成全片分析，同時產出肩踝高度變異僅 `0.15%`（CV `0.0015`）的骨架尺度，足以支撐後續「疊影一鍵對齊」。
3. **10 秒裁切離線快編只需 0.85 秒（11.71×）**：推算 60 秒單側跟隨全流程可望從現行約 93.3 秒壓至 ~12 秒等級（待實作與真實 H.264/AAC 離站播放驗證）。
4. **誠實界線（下一步必驗）**：
   - 合成片為單人平面圖平移，未涵蓋 Salsa 轉身、背影、多人交錯或手機實拍低光／雜訊收音。
   - **Kill 條件**：若用 `private-media/` 真實兩支 15–20 秒練舞影片實測時，(a) 隔空收音導致 MVE-1 誤差 `> 150ms` 或誤判速率，則主攻骨架 DTW 對時；(b) `PoseLandmarker` 單人模式在轉身／旁人入鏡時誤抓旁人，則保留 `VideoSampleSink` + WebCodecs 離線快編並評估雙階段／多骨架追蹤策略。
