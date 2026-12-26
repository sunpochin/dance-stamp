/* 檔案用途：驗證雲端多段練習譜系鍵隔離、舊鍵相容與損壞本機暫存容錯。所在層：純邏輯回歸。主要關聯：web/cloud-practice-ui.js、web/cloud-share-ui.js。 */
import { expect, test } from 'bun:test'
import { parseStoredJson, practiceBindingKey, readPracticeBinding } from '../../web/cloud-practice-ui.js'

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value) },
  }
}

test('損壞或非物件的 localStorage JSON 安全回傳 undefined，不拋出 SyntaxError', () => {
  expect(parseStoredJson(null)).toBeUndefined()
  expect(parseStoredJson('')).toBeUndefined()
  expect(parseStoredJson('{broken json')).toBeUndefined()
  expect(parseStoredJson('null')).toBeUndefined()
  expect(parseStoredJson('"plain-string"')).toBeUndefined()
  expect(parseStoredJson('123')).toBeUndefined()
  expect(parseStoredJson('{"state":"pending","title":"Salsa"}')).toEqual({ state: 'pending', title: 'Salsa' })
  // 空標題為合法備份欄位，不可被當成損壞紀錄而過濾掉待傳工作。
  const emptyTitle = parseStoredJson('{"state":"pending","title":""}')
  expect(emptyTitle).toEqual({ state: 'pending', title: '' })
  expect(typeof emptyTitle?.title).toBe('string')
})

test('同一支示範影片的多段練習各自保有獨立譜系鍵，不互相覆寫', () => {
  const keyA = practiceBindingKey('acct-1', 'root-1', 'video-1', 'take-a')
  const keyB = practiceBindingKey('acct-1', 'root-1', 'video-1', 'take-b')
  expect(keyA).not.toBe(keyB)
  const storage = memoryStorage({
    [keyA]: JSON.stringify({ dataset: 'ds-a', parent: 'snap-a', mapping: { takes: { 'take-a': 'take-a' } } }),
    [keyB]: JSON.stringify({ dataset: 'ds-b', parent: 'snap-b', mapping: { takes: { 'take-b': 'take-b' } } }),
  })
  expect(readPracticeBinding(storage, 'acct-1', 'root-1', 'video-1', 'take-a')?.dataset).toBe('ds-a')
  expect(readPracticeBinding(storage, 'acct-1', 'root-1', 'video-1', 'take-b')?.dataset).toBe('ds-b')
  expect(readPracticeBinding(storage, 'acct-1', 'root-1', 'video-1', 'take-c')).toBeUndefined()
})

test('舊版僅含 videoId 的單鍵只回退給同一 takeId，不誤掛到新練習段，且損壞舊鍵不崩潰', () => {
  const legacyKey = practiceBindingKey('acct-1', 'root-1', 'video-1')
  const storage = memoryStorage({
    [legacyKey]: JSON.stringify({ dataset: 'ds-legacy', parent: 'snap-1', mapping: { takes: { 'remote-take-1': 'local-take-1' } } }),
  })
  expect(readPracticeBinding(storage, 'acct-1', 'root-1', 'video-1', 'local-take-1')?.dataset).toBe('ds-legacy')
  // 新錄的第二段練習不應誤繼承第一段的舊鍵譜系。
  expect(readPracticeBinding(storage, 'acct-1', 'root-1', 'video-1', 'local-take-2')).toBeUndefined()
  // 舊鍵內容損壞時亦安全回傳 undefined。
  const broken = memoryStorage({ [legacyKey]: '{corrupt' })
  expect(readPracticeBinding(broken, 'acct-1', 'root-1', 'video-1', 'local-take-1')).toBeUndefined()
})
