<!-- 檔案用途：說明零月費 AI-Native 三波隔離驗證原型的執行指令與安全邊界。所在層：scripts/qa/ai-native。主要關聯：run-mve3-semantic.ts、run-mve4-genai-webmcp.ts、run-mve6-wave3.ts。 -->
# 零月費 AI-Native 三波隔離驗證原型（MVE-3 ～ MVE-6）

本目錄是**純開發端隔離實驗**，不修改 `web/` 產品程式碼、不增加正式執行期依賴，也不花費任何雲端伺服器或 API 月租費。所有執行收據寫入 `.gitignore` 忽略的 `output/` 目錄。

## ELI5：這三波實驗在驗證什麼？

1. **第一波（MVE-3，[dance-semantic-ir.ts](dance-semantic-ir.ts)）**：用 33 個身體骨架點直接算出「怎麼把老師與自己縮放到一樣高、對齊重心」，並自動揪出最值得重看的 3 個動作差異時間點（完全不打分數）；若影片沒聲音，也能用動作節奏把時間對齊。
2. **第二波（MVE-4／MVE-5，[note-drafts.ts](note-drafts.ts)）**：實測本機 Chrome 內建 AI（`LanguageModel`）與 WebMCP（`document.modelContext`）的真實支援狀態，並證明在沒有內建 AI 的瀏覽器裡，確定性模板與共用工具層也能在 1 毫秒內生成零幻覺、零評分的練習小抄並保全狀態。
3. **第三波（MVE-6，[wave3-dance-ai.ts](wave3-dance-ai.ts)）**：驗證自動跳過老師講解段並切出 8 拍、舉手靜止 1.5 秒以上才觸發的防誤觸遙控、小於 4 KB 的「以舞找舞」動作指紋，以及第 1 回 vs 第 5 回純客觀延遲進步對照。

## 執行指令（需 Bun 1.4.4 與本機 Chrome）

```sh
# 第一波：Dance Semantic IR、等高疊影、Top-3 差異熱點與無聲動作對時
bun --no-env-file scripts/qa/ai-native/run-mve3-semantic.ts

# 第二波：隔離 Chrome 實測 LanguageModel / WebMCP、Tier 0 降級與工具狀態保全
bun --no-env-file scripts/qa/ai-native/run-mve4-genai-webmcp.ts

# 第三波：自動 8 拍切片、手勢防誤觸、動作指紋搜尋與第 1 vs 5 回進步對照
bun --no-env-file scripts/qa/ai-native/run-mve6-wave3.ts

# 一次跑完三波單元測試
bun --no-env-file test ./tests/unit/danceSemanticIrMve.test.ts ./tests/unit/aiNativeWave2Mve.test.ts ./tests/unit/wave3DanceAiMve.test.ts
```
