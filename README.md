# 全 App coverage

這是最近一次 main 成功完整量測；新測試失敗時保留上次成功數字，最新狀態請看首頁 CI。

來源：[59b98195d23afa1ac8c792c4930a6890b73f6249](https://github.com/sunpochin/dance-stamp/commit/59b98195d23afa1ac8c792c4930a6890b73f6249) · [CI 執行與可下載報告](https://github.com/sunpochin/dance-stamp/actions/runs/51990880539)

26 個 web/*.js 全列入分母；83 個瀏覽器流程通過。單元、VM 與隔離 Chromium 的插樁合成測試不代表真機或影音品質驗收。

| 指標 | 已覆蓋 / 總數 | 比例 |
| --- | --- | --- |
| lines | 3777 / 3815 | 99% |
| functions | 1117 / 1162 | 96.12% |
| branches | 3446 / 3975 | 86.69% |

逐檔數字及來源指紋見 [summary.json](summary.json)；CI artifact 包含可離線開啟的 report.html。
