<!-- 檔案用途：保留練舞流程與媒體畫面的專用驗收。所在層：產品規則接線。主要關聯：ACCEPTANCE.md、WEB_USABILITY_CHECK.md、skills/awm-frontend-review。 -->
# 練舞介面的專用檢查

一般鍵盤、觸控、焦點、版面及錯誤狀態先用 [awm-frontend-review](../../skills/awm-frontend-review/SKILL.md)。再把同一本手冊用到下面的練舞流程，就不必在這裡重抄通用清單。

- 走完選片 → 練習 → 錄影或選已有影片 → 校正 → 單一 VS 下載；數值門檻依 [RECORD_COMPARE.md](../RECORD_COMPARE.md)。
- 錄影時停止按鈕保持可見；鏡像不能翻轉控制文字；播放器不能擠掉停止與必要操作。
- 取消或失敗後，依產品契約保留舊影片、筆記及可下載輸出；保存未確認不能顯示成功。
- 繁體中文文案依產品需求，不自動新增強制多語。正式驗收以 [驗收計畫](../ACCEPTANCE.md) 與 [Web 清單](../WEB_USABILITY_CHECK.md) 為準。
- 模擬尺寸、合成媒體與自動化瀏覽器不代替觸控、讀屏、聽感或實體裝置驗收；沒測就記未驗證。
- **DOM 可見性與連帶禁用邊界**：新增或調整共用／獨立控制前，確認元素未誤落入 `body[data-comparison-only] [data-deferred]` 隱藏區塊（救援用 `[data-deferred="original"]` 須保留 `#storage-recovery:not([hidden]) ~ #save-result` 覆寫），且未誤包進比較或未就緒期間會設為 `disabled` 的 `#compare` `<fieldset>`（如 `#stop`、音訊監聽 `#audio-monitor-section`、播放與匯出區）；改動 [index.html](../../web/index.html) 或 [style.css](../../web/style.css) 時須通過 [uiDeferredVisibilityContract.test.ts](../../tests/unit/uiDeferredVisibilityContract.test.ts)。
- **視覺變換與匯出一致性**：新增截圖、快照、小抄卡或 VS 匯出入口時，確認輸出與畫面當前作用中的鏡像、跟隨裁切、疊影設定及 `zoom-loupe` 縮放平移一致；僅預覽不匯出的開關（如預設未勾選 `#loupe-export`）須雙路徑分開驗證。
