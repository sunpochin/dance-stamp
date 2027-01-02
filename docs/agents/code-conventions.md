<!-- 檔案用途：只保留練舞產品的程式與狀態補充。所在層：產品規則接線。主要關聯：AGENTS.md、TECHNICAL.md、skills/awm-debugging。 -->
# 練舞產品的程式與狀態補充

通用找根因與非同步觀察先用 [awm-debugging](../../skills/awm-debugging/SKILL.md)，像先拿共用的檢查手冊，再看本產品哪些資料一定要保留。這裡只記 Dance Stamp 的特殊契約。

- 時間映射、鏡像與音訊門檻只用 [RECORD_COMPARE.md](../RECORD_COMPARE.md)，資料交換依 [DATA_FORMAT.md](../DATA_FORMAT.md)；UI 不另建一套規則。
- 相機 tracks、播放器、object URL、影格訂閱及監聽器依現有 owner 與停止／取消／離頁流程清理。不能以清庫或提早撤銷舊片 URL 解決競態。
- 保存拒絕與是否提交未知要區分，保留原片、筆記與可救援內容。成檔後保存尾段與交易特例依 [TECHNICAL.md](../../TECHNICAL.md) 與既有實作，不一律改成 abort。
- 新檔導覽、繁體中文原因註解與交付規則依根 [AGENTS.md](../../AGENTS.md)。跨模組狀態機邊界與 JS→TS 遷移路線見 [ADR 索引](../adr/README.md)。驗證使用 [工作流程矩陣](workflow.md#驗證矩陣)，媒體及儲存需另留指定證據。
- **獨立提示音／節拍器 `AudioContext` 生命週期**：輔助提示音須使用獨立 `AudioContext`，嚴禁對 `<video id="reference">` 重複呼叫 `createMediaElementSource(reference)`（單一媒體元素只能綁定一次，且會干擾 Safari `localAudio` 防漏音路徑）或混入錄影／VS `audioDestination`。僅於使用者手勢啟動／暖機，於暫停、停止、背景化（`visibilitychange`／`freeze`）、BFCache `pagehide`（`e.persisted`）或錄影／匯出期間呼叫 `suspend()`（保留原實例避免 WebKit 重開靜音），並於關閉開關、換片、非 BFCache 離頁（`!e.persisted`）與錯誤路徑執行 `close()` 及清理計時器與排程節點。
- **視覺變換與 `zoom-loupe` 狀態轉傳**：所有預覽、截圖、分鏡圖卡與匯出入口必須重用 [comparison-renderer.js](../../web/comparison-renderer.js) 繪製路徑，並完整轉傳鏡像、跟隨裁切、疊影與當前 `zoom-loupe` 狀態；需區分僅預覽與實際匯出時，以顯式 `null`（而非 `undefined`）關閉放大鏡匯出，避免預設參數誤把預覽局部放大烘入成品。
- **DOM 隱藏與 `fieldset` 停用契約**：共用控制不可置於 `body[data-comparison-only] [data-deferred]` 隱藏區塊或會整組 `disabled` 的 `#compare` `<fieldset>` 內；結構異動須通過 [uiDeferredVisibilityContract.test.ts](../../tests/unit/uiDeferredVisibilityContract.test.ts)。
