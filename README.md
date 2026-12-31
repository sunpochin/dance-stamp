# 全 App coverage

這是最近一次 main 成功完整量測；新測試失敗時保留上次成功數字，最新狀態請看首頁 CI。

來源：[c25f000da8a5fed59222bcaf40fe33b78715b272](https://github.com/sunpochin/dance-stamp/commit/c25f000da8a5fed59222bcaf40fe33b78715b272) · [CI 執行與可下載報告](https://github.com/sunpochin/dance-stamp/actions/runs/52995156222)

33 個 web/*.js 全列入分母；82 個瀏覽器流程通過。計畫：linux-full；All web/*.js; Linux complete platform catalog (82 cases); unit + VM + isolated Chromium. Three native AAC success cases are required on macOS separately; counters are not combined.。單元、VM 與隔離 Chromium 的插樁合成測試不代表真機或影音品質驗收。

| 指標 | 已覆蓋 / 總數 | 比例 |
| --- | --- | --- |
| lines | 3910 / 4252 | 91.95% |
| functions | 1141 / 1260 | 90.55% |
| branches | 3604 / 4508 | 79.94% |

逐檔數字及來源指紋見 [summary.json](summary.json)；CI artifact 包含可離線開啟的 report.html。
