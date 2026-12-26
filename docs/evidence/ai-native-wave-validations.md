<!-- 檔案用途：記錄零月費 AI-Native 三波隔離驗證（MVE-3 至 MVE-6）之實測數據與 Go/Kill 觀察。所在層：匿名工程證據。主要關聯：TECHNICAL.md、scripts/qa/ai-native/README.md、#275。 -->
# #275：零月費 AI-Native 三波隔離驗證證據（#272 / #273 / #274）

## ELI5：三波驗證總結了什麼？

我們把規劃的 10 項零月費 AI-Native 功能拆成三波，先在完全不改動網站主程式 `web/` 的隔離實驗室裡跑過一次實測：

1. **第一波（[#272](https://github.com/sunpochin/dance-stamp/issues/272)，MVE-3）全數通過**：用數學反解 `drawLayer` 的中心縮放與位置偏移，把老師和自己縮放到一樣高、對齊重心（縮放誤差 `0.00%`、經 `drawLayer` 投影誤差 `0.01%`），在 16 秒舞段裡抓出預設好的手臂角度差 `28°`、重心差 `12%` 與局部延遲 `200 ms`，一致影片誤報率為 `0`；沒聲音時靠動作速度也能在 `1.19 ms` 內把 `+1400 ms` 偏移對準（誤差僅 `2 ms`）。
2. **第二波（[#273](https://github.com/sunpochin/dance-stamp/issues/273)，MVE-4／MVE-5）揭露關鍵現實並全數通過**：在本機無頭 Chrome 159（保留預設沙箱）實測發現，`globalThis.LanguageModel` API 雖然存在但 `availability()` 在無預載／無旗標環境下全為 `unavailable`，且 `document.modelContext`（WebMCP）尚未原生開啟；同時證明我們的 **Tier 0 確定性模板只要 `0.8 ms` 就能產出通過 Schema 接地與評分過濾檢查的練習小抄**，5 個共用動作工具與越界／評分拒絕守衛全部通過且深隔離不互改。
3. **第三波（[#274](https://github.com/sunpochin/dance-stamp/issues/274)，MVE-6）全數通過**：順利跳過前 8 秒講解段精準在 `8000 ms`（誤差 `0 ms`）切出 6 個 8 拍；10 段動態甩手轉圈手勢誤觸率為 `0`（並以時間速度＋斷層重置＋錨點半徑擋掉 60fps 晃動、慢速滑動與孤立斷層）、3 種靜止 1.8 秒控制手勢全數命中；每段動作指紋僅 `941 B`（不到 1 KB）就能在 `0.299 ms` 精準搜回縮放平移後的相同舞步；第 1 回 vs 第 5 回清楚呈現延遲縮短 `190 ms` 且不含分數。

> [!NOTE]
> 以上結果皆來自可控合成骨架資料與無頭本機 Chrome 159 探針，**尚未包含 `private-media/` 真實課堂舞片（轉身遮擋、旁人入鏡、外放回音）以及 Safari / iPhone 真機驗收**，不能直接等同產品已全面可用。

---

## 測試環境與追蹤關聯

- 總覽 Epic：[#275](https://github.com/sunpochin/dance-stamp/issues/275)
- 子票清單：第一波 [#272](https://github.com/sunpochin/dance-stamp/issues/272)、第二波 [#273](https://github.com/sunpochin/dance-stamp/issues/273)、第三波 [#274](https://github.com/sunpochin/dance-stamp/issues/274)
- 隔離工具入口：[執行說明](../../scripts/qa/ai-native/README.md)（`web/` 零改動、`package.json` 零新增依賴）
- 環境：macOS / Bun `1.4.4` / Google Chrome `159.0.8154.113`（HeadlessChrome）

---

## 第一波實測（MVE-3：Dance Semantic IR 與閉式對齊，#272）

腳本：[run-mve3-semantic.ts](../../scripts/qa/ai-native/run-mve3-semantic.ts) ｜ 單元測試：[danceSemanticIrMve.test.ts](../../tests/unit/danceSemanticIrMve.test.ts)（5 pass / 0 fail）

| 基準案例 | 預期門檻 | 實測數據 | 結果 |
| --- | --- | --- | --- |
| `identical-control`（負控制） | `scale≈1.0`、`hotspots=0`、無評分欄位 | `scale=1`、`hotspots=0` | Pass |
| `scale-translate-fit`（`0.72×`、`dx=+0.12`、`dy=-0.06`） | 縮放與 `drawLayer` 投影誤差 `<= 1%` | `scale=1.3889`（縮放誤差 `0.00%`、`drawLayer` 投影誤差 `0.01%`）、`x=-0.1667`、`y=0.0756` | Pass |
| `injected-diffs-top3`（左臂 `-28°`、重心 `+12%`、延遲 `+200ms`） | 全部命中且誤差在 `<=5° / <=3% / <=50ms` 內 | `limb_angle:28deg@4200ms` \| `center_height:12%@8700ms` \| `timing_lag:200ms@11750ms` | Pass |
| `silent-motion-sync`（無聲 `+1400ms` 偏移） | 誤差 `<= 100 ms` 且 `confident=true` | `offset=1402ms`（誤差 `2 ms`）、`corr=0.976`、`dsp=1.187ms` | Pass |

---

## 第二波實測（MVE-4 / MVE-5：本機多模態 GenAI 探針與 WebMCP 工具層，#273）

腳本：[run-mve4-genai-webmcp.ts](../../scripts/qa/ai-native/run-mve4-genai-webmcp.ts) ｜ 單元測試：[aiNativeWave2Mve.test.ts](../../tests/unit/aiNativeWave2Mve.test.ts)（5 pass / 0 fail）

| 探針 / 驗證項目 | 實測狀態與數據 | 關鍵觀察與架構意義 |
| --- | --- | --- |
| Chrome `LanguageModel` API | `apiPresent=true`、`legacyAiPresent=false`；`availability()` 回報 `text="unavailable"`, `image="unavailable"`, `audio="unavailable"` | API 介面已存在於 Chrome 159，但無頭／未完成端側權重就緒時預設不可用，**證明不能把內建 LLM 當唯一必要路徑** |
| Tier 0 確定性模板降級 | **Pass** — `3 drafts` 產出耗時 **`0.8 ms`**；`validateGroundedDrafts` 違規數 `0` | Safari / iOS 與無權重 Chrome 都能以零下載體積與亞毫秒延遲取得接地筆記 |
| WebMCP `document.modelContext` | `webMcpDocumentNative=false`、`webMcpNavigatorLegacy=false` | 原生註冊採 feature detection 保留，同時驗證 `createDanceToolRegistry` 5 工具全過、回傳深拷貝隔離與越界/評分拒絕後狀態 `100%` 不變 |
| 瀏覽器程序與鎖清理 | 預設沙箱啟動成功；CDP PID 稽核全數退出（`remainingProcesses=""`）、`serverStopped=true`、`lockReleased=true` | 符合專案媒體隔離清理契約 |

---

## 第三波實測（MVE-6：8 拍切片、手勢防誤觸、以舞找舞與進步對照，#274）

腳本：[run-mve6-wave3.ts](../../scripts/qa/ai-native/run-mve6-wave3.ts) ｜ 單元測試：[wave3DanceAiMve.test.ts](../../tests/unit/wave3DanceAiMve.test.ts)（4 pass / 0 fail）

| 基準案例 | 預期門檻 | 實測數據 | 結果 |
| --- | --- | --- | --- |
| `auto-8count-segmentation`（8 秒講解 + 24 秒 120 BPM） | 開跳偵測誤差 `<= 100 ms`、切出 6 段；純說話不切片 | `danceStart=8000ms`（誤差 `0 ms`）、`segments=6`（每段 `4000ms`） | Pass |
| `hands-free-gesture-guard`（10 段動態負控制 + 3 段靜止 1.8s） | 動態誤觸率 `0%`、靜止全命中 | `falseTriggers=0/10`、`staticHits=3/3` | Pass |
| `pose-similarity-search`（20 段庫、縮放平移查詢） | 指紋 `< 4 KB`、Top-1 召回 `100%` | `top1=move-7`（`sim=1`）、`maxBytes=941 B`、`search=0.299 ms` | Pass |
| `practice-progress-1vs5`（260ms → 70ms @ 0.5×） | 客觀延遲變化、無評分欄位 | `lagReduction=190ms`、`suggestedNextRate=0.75`（採原型 80ms 建議門檻，非 G2 同步門檻） | Pass |

---

## Go / Kill 判斷與誠實未驗證界線

1. **為何第二波實測強化了「Tier 0 一等公民」設計？**：Chrome 159 無頭環境下 `LanguageModel` 回傳 `unavailable`、`document.modelContext` 尚未預設啟用；因此產品接入時 **Layer 1 物理感知 + Tier 0 確定性筆記 + 共用 `DanceToolRegistry` 必須作為 100% 可用底座**，Chrome 內建 AI 與 WebMCP 則作為支援環境的零成本漸進增強。
2. **尚未驗證（不可冒稱完成）**：
   - 真實課堂影片（`private-media/`）：Salsa 快速轉身遮擋、教室鏡面與旁人干擾、遠距離 2–3 公尺手勢穩定度與外放喇叭殘響對比。
   - 原生 Safari / iPhone 真機測試與現有 `web/` UI 整合。
