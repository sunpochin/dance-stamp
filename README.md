# 全 App coverage

這是最近一次 main 成功完整量測；新測試失敗時保留上次成功數字，最新狀態請看首頁 CI。

來源：[b9fbf222ae1522e6c2fcd396ad60f40658ab2489](https://github.com/sunpochin/dance-stamp/commit/b9fbf222ae1522e6c2fcd396ad60f40658ab2489) · [CI 執行與可下載報告](https://github.com/sunpochin/dance-stamp/actions/runs/51945897782)

25 個 web/*.js 全列入分母；83 個瀏覽器流程通過。單元、VM 與隔離 Chromium 的插樁合成測試不代表真機或影音品質驗收。

| 指標 | 已覆蓋 / 總數 | 比例 |
| --- | --- | --- |
| lines | 3396 / 3420 | 99.29% |
| functions | 1100 / 1143 | 96.23% |
| branches | 3277 / 3771 | 86.9% |

逐檔數字及來源指紋見 [summary.json](summary.json)；CI artifact 包含可離線開啟的 report.html。
