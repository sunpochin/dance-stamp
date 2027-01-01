/* 檔案用途：直接驗證練習區間秒數往返與毫秒邊界規則。所在層：純邏輯單元測試。主要關聯：web/operation-lifecycle.js。 */
import { expect, test } from 'bun:test'
import { parsePracticeRange } from '../../web/operation-lifecycle.js'

test('完整片長新載入或重開後，毫秒邊界不受秒數浮點往返影響', () => {
  // 直接匯入純函式；65001ms 換成秒再乘回會略大於原值，不能靠手動少選一毫秒。
  expect(parsePracticeRange('0', String(65001 / 1000), 65001)).toEqual({ a: 0, b: 65.001 })
  expect(parsePracticeRange('0', String(16001 / 1000), 16001)).toEqual({ a: 0, b: 16.001 })
  expect(parsePracticeRange('1.001', String(65001 / 1000), 65001)).toEqual({ a: 1.001, b: 65.001 })
  for (const [start, end] of [['0', '65.002'], ['2', '1'], ['-0.001', '1'], ['', '1'], ['0', ''], ['0', 'Infinity']]) {
    expect(() => parsePracticeRange(start!, end!, 65001)).toThrow('合法')
  }
  expect(() => parsePracticeRange('0', '1', 0)).toThrow('合法')
})
