# 全 App coverage

這是最近一次 main 成功完整量測；新測試失敗時保留上次成功數字，最新狀態請看首頁 CI。

來源：[5015ccd272a0e016140b911218c6a22824b64f12](https://github.com/sunpochin/dance-stamp/commit/5015ccd272a0e016140b911218c6a22824b64f12) · [CI 執行與可下載報告](https://github.com/sunpochin/dance-stamp/actions/runs/53037275384)

40 個 web/*.js 全列入分母；83 個瀏覽器流程通過。計畫：linux-full；All web/*.js; Linux complete platform catalog (83 cases); unit + VM + isolated Chromium. Three native AAC success cases are required on macOS separately; counters are not combined.。單元、VM 與隔離 Chromium 的插樁合成測試不代表真機或影音品質驗收。

| 指標 | 已覆蓋 / 總數 | 比例 |
| --- | --- | --- |
| lines | 5127 / 5884 | 87.13% |
| functions | 1271 / 1467 | 86.63% |
| branches | 4638 / 6201 | 74.79% |

逐檔數字及來源指紋見 [summary.json](summary.json)；CI artifact 包含可離線開啟的 report.html。
