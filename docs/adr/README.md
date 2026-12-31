<!-- 檔案用途：Dance Stamp 架構決策紀錄（ADR）薄索引。所在層：架構文件。主要關聯：TECHNICAL.md、docs/agents/code-conventions.md、AGENTS.md。 -->
# 架構決策紀錄（ADR）索引

## 小朋友也懂的說明

以前我們把每一個技術決定都越寫越長，全部疊在 `TECHNICAL.md` 這本大厚書裡。現在我們替「會影響往後很多功能的重大骨架決定」開一個小抽屜（`docs/adr/`），每一張卡片只記清楚一件事：**當時遇到什麼問題、我們選了哪條路、放棄了哪條路、以後要怎麼接手**。`TECHNICAL.md` 只留一張薄薄的目錄指路，不亂改舊紀錄。

## 技術說明

本目錄採用輕量 ADR（Architecture Decision Record）索引制，與既有 [TECHNICAL.md](../../TECHNICAL.md) 分工如下：

- **`docs/adr/`**：保存長期有效的跨模組架構邊界、狀態機契約、語言遷移順序與前置依賴。每篇 ADR 須同時具備 ELI5 白話與技術說明，並誠實標記尚未驗證項目。
- **`TECHNICAL.md`**：維持歷史決策編年紀錄與薄索引，不回溯改寫或刪除既有條目（避免破壞錨點與造成多 PR 衝突）。
- **`docs/agents/code-conventions.md`**：只收錄程式與非同步狀態的簡短契約，並連回此處。

## 決策清單

| 編號 | 狀態 | 標題 | 前置依賴／關聯 |
| --- | --- | --- | --- |
| [0001](0001-state-machine-boundaries-and-ts-roadmap.md) | 採用 | 純狀態機邊界抽離與 JS → TS 漸進遷移路線 | [#345](https://github.com/sunpochin/dance-stamp/issues/345)、[#330](https://github.com/sunpochin/dance-stamp/issues/330)、PR [#331](https://github.com/sunpochin/dance-stamp/pull/331) |

## 新增 ADR 規則

1. 檔名格式：`NNNN-kebab-case-title.md`（四位數遞增）。
2. 必含段落：狀態、背景與問題、ELI5 白話說明、技術決策、放棄的替代方案、驗證與未驗證邊界。
3. 同步更新本檔清單與 `TECHNICAL.md` 頂端薄索引；所有本地連結須通過 `bun run check`。
