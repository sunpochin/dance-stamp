<!-- 檔案用途：說明 MVE-1 音訊對時與 MVE-2 PoseLandmarker 效能基準的執行方式。所在層：scripts/qa/ai-mve。主要關聯：run-audio-sync.ts、run-mve2-benchmark.ts。 -->
# AI-Native 最小驗證實驗（MVE-1 & MVE-2）

本目錄是**純開發端隔離實驗**，不修改 `web/` 產品程式碼、不增加正式產品依賴。所有測試輸出與下載模型皆存放在 `.gitignore` 忽略的 `output/` 與 `private-media/`，不得把私人舞蹈影片放進 Git。

## ELI5：這兩個小實驗在測什麼？

1. **MVE-1（音訊自動對時）**：幫你自動對準「老師影片」與「自己錄的影片」誰先開始、相差幾秒，甚至測你是不是照著 0.75× 慢速跳的，不用每次手動拉滑桿微調。
2. **MVE-2（快速看懂動作 + 離線快編）**：比較目前「邊跳轉畫面邊找紅框」和「連續解碼 + 33 點人體骨架 + 離線快編」究竟差幾倍速度，確認電腦／手機跑不跑得動、轉身會不會跟丟。

## 執行指令（需 Bun 1.4.4、FFmpeg 與本機 Chrome）

### 1. 先跑合成素材基準（不需你的影片）

```sh
# MVE-1：合成雜訊、負偏移、0.75× / 0.5× 慢速與等距節拍器拒絕控制
bun --no-env-file scripts/qa/ai-mve/run-audio-sync.ts --synthetic

# MVE-2：60 秒長 GOP 合成片效能基準（首次會抓官方 5.5 MB pose_landmarker_lite.task 到 output/）
bun --no-env-file scripts/qa/ai-mve/run-mve2-benchmark.ts
```

### 2. 用你自己的 15–20 秒本機影片驗證（影片留在 `private-media/`，不上傳）

把老師示範與自己跟跳原檔放進 `private-media/`（例如 `private-media/teacher.mp4` 與 `private-media/self.mp4`）後執行：

```sh
# MVE-1：自動估計兩片偏移與播放速度比
bun --no-env-file scripts/qa/ai-mve/run-audio-sync.ts --ref private-media/teacher.mp4 --self private-media/self.mp4 --anonymize

# MVE-2：測試真實跳舞影片（轉身、遮擋、衣著）在 PoseLandmarker 下的速度與穩定度
bun --no-env-file scripts/qa/ai-mve/run-mve2-benchmark.ts --video private-media/self.mp4 --seconds 20
```
