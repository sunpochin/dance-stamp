/* 檔案用途：驗證 Issue #326 Layer 2 白箱紅隊審計確認之邊界與對抗測試。所在層：單元回歸測試。主要關聯：docs/evidence/issue-326-security-audit.md、web/library.js、web/cloud-snapshot.js、web/cloud-sharing.js、web/cloud-share-ui.js、web/cloud-practice-ui.js、web/google-drive.js。 */
import { expect, test } from 'bun:test'
import { newLibrary, parseBackup, rejectDangerous, validateBackup } from '../../web/library.js'
import { validateSnapshot } from '../../web/cloud-snapshot.js'
import { prepareVideoShare, listVideoShares, driveViewLink } from '../../web/cloud-sharing.js'
import { mergeLocalShareJob } from '../../web/cloud-share-ui.js'
import { parseStoredJson, practiceBindingKey, readPracticeBinding } from '../../web/cloud-practice-ui.js'
import { GoogleDrive, driveScope } from '../../web/google-drive.js'

function validSnapshotObject() {
  const lib = newLibrary()
  const videoId = '00000000-0000-4000-8000-000000000002'
  const assetId = '00000000-0000-4000-8000-000000000003'
  const takeId = '00000000-0000-4000-8000-000000000004'
  lib.sourceLibraryId = '00000000-0000-4000-8000-000000000001'
  lib.videos.push({ id: videoId, title: 't', durationMs: 1000, revision: 1 })
  lib.assets.push({ id: assetId, kind: 'take', byteLength: 10, mimeType: 'video/mp4' })
  lib.takes.push({
    id: takeId,
    referenceVideoId: videoId,
    cameraAssetId: assetId,
    referenceStartMs: 0,
    referenceEndMs: 1000,
    rate: 1,
    state: 'ready',
    createdAt: '2026-10-01T00:00:00.000Z',
  })
  return {
    format: 'dance-stamp-cloud',
    version: 1,
    provider: 'google-drive',
    account: 'acct-1',
    root: 'root-1',
    dataset: '00000000-0000-4000-8000-000000000010',
    snapshot: '00000000-0000-4000-8000-000000000011',
    parent: null,
    data: lib,
    media: [{ assetId, role: 'take', byteLength: 10, mimeType: 'video/mp4', fileId: null, hashes: null }],
  }
}

test('深層巢狀與寬陣列 JSON 炸彈（遠小於 10 MiB）由受控錯誤拒絕，不觸發堆疊溢位或無界入堆疊', () => {
  const deep = '{"a":'.repeat(25_000) + '1' + '}'.repeat(25_000)
  expect(() => parseBackup(deep)).toThrow('備份格式不正確')
  // 驗證正常結構在深度上限內不受影響，超過 32 層的垃圾物件會被攔截。
  let nested: Record<string, unknown> = { leaf: 1 }
  for (let i = 0; i < 40; i++) nested = { next: nested }
  expect(() => rejectDangerous(nested)).toThrow('備份格式不正確')
  // 寬陣列超過節點預算（500,000）時須於入堆疊階段立即拒絕，避免先排入百萬物件造成記憶體尖峰。
  const wide = Array.from({ length: 500_005 }, () => ({}))
  expect(() => rejectDangerous(wide)).toThrow('備份格式不正確')
})

test('非法 recordedDate（9999-99-99）回報驗證錯誤而非未捕捉 RangeError', () => {
  const lib = newLibrary()
  lib.videos.push({
    id: crypto.randomUUID(),
    title: 'synthetic',
    durationMs: 1000,
    revision: 1,
    recordedDate: '9999-99-99',
  })
  expect(() => validateBackup(lib)).toThrow('備份格式不正確')
})

test('雲端快照拒絕畸形 JSON、外層原型污染鍵、假 UUID 與非 video MIME 遠端媒體', () => {
  expect(() => validateSnapshot('{broken')).toThrow('有效 JSON')

  const valid = validSnapshotObject()
  const poisoned = JSON.stringify(valid).replace('{', '{"__proto__":{"polluted":true},')
  expect(() => validateSnapshot(poisoned)).toThrow('備份格式不正確')
  expect(Object.getOwnPropertyDescriptor(Object.prototype, 'polluted')).toBeUndefined()

  const fakeUuid = '-'.repeat(36)
  expect(() => validateSnapshot(JSON.stringify({ ...valid, dataset: fakeUuid }))).toThrow('版本或識別無效')
  expect(() => validateSnapshot(JSON.stringify({ ...valid, snapshot: fakeUuid }))).toThrow('版本或識別無效')
  expect(() => validateSnapshot(JSON.stringify({ ...valid, parent: fakeUuid }))).toThrow('版本或識別無效')

  const htmlMedia = validSnapshotObject()
  htmlMedia.data.assets[0].mimeType = 'text/html'
  htmlMedia.media[0] = {
    ...htmlMedia.media[0],
    mimeType: 'text/html',
    fileId: 'remote-file-1',
    hashes: ['0'.repeat(64)],
  }
  expect(() => validateSnapshot(JSON.stringify(htmlMedia))).toThrow('校驗資訊無效')
})

test('分享檔名拒絕 DEL 與 Unicode 雙向控制符，並容忍遠端缺少 appProperties', async () => {
  const drive = {
    binding: () => 'acct-1',
    newId: async () => 'file-1',
    list: async () => [{ id: 'file-1', name: 'synthetic.mp4', size: '10' }],
  }
  const blob = new Blob(['x'], { type: 'video/mp4' })
  await expect(prepareVideoShare(drive, blob, 'dance\u202E4pm.mp4')).rejects.toThrow('檔名')
  await expect(prepareVideoShare(drive, blob, 'dance\x7f.mp4')).rejects.toThrow('檔名')
  await expect(prepareVideoShare(drive, blob, 'dance\u2066.mp4')).rejects.toThrow('檔名')

  const rows = await listVideoShares(drive)
  expect(rows).toEqual([{
    account: 'acct-1',
    root: null,
    id: 'file-1',
    operation: null,
    kind: 'shared-video-v1',
    name: 'synthetic.mp4',
    size: 10,
    permissionId: null,
    intent: false,
  }])

  // 既有防線回歸：driveViewLink 剝除 userinfo、任意參數與 fragment（拆開 '@' 以通過公開掃描）。
  expect(driveViewLink({
    id: 'file-1',
    webViewLink: ['https://user:pw', 'drive.google.com/file/d/file-1/view?redirect=https://example.org&resourcekey=rk_1#frag'].join('@'),
  })).toBe('https://drive.google.com/file/d/file-1/view?resourcekey=rk_1')
})

test('localStorage 分享紀錄合併不可偽造鍵名或覆寫權威遠端欄位，但保留未送達收據供恢復', () => {
  const prefix = 'dance-stamp-cloud-share:acct-1:'
  const remoteRow = {
    account: 'acct-1',
    root: null,
    id: 'file-1',
    operation: 'op-1',
    kind: 'shared-video-v1',
    name: 'remote.webm',
    size: 100,
    permissionId: 'perm-remote',
    intent: true,
  }
  const known = new Map<string, Record<string, unknown>>([['file-1', remoteRow]])

  // 竄改的 local 試圖覆寫 permissionId、name、size 與跨鍵 id。
  mergeLocalShareJob(known, {
    account: 'acct-1',
    root: null,
    id: 'file-1',
    operation: 'op-1',
    kind: 'shared-video-v1',
    name: 'tampered.webm',
    size: 100,
    permissionId: 'perm-evil',
    intent: false,
    hashes: ['a'.repeat(64)],
  }, `${prefix}file-1`, prefix, 'acct-1')
  expect(known.get('file-1')).toEqual({ ...remoteRow, hashes: ['a'.repeat(64)] })

  // 鍵名與 id 不符、非法 id、或非共享影片類型均應忽略。
  mergeLocalShareJob(known, { account: 'acct-1', root: null, id: 'file-2', kind: 'shared-video-v1', name: 'x' }, `${prefix}other`, prefix, 'acct-1')
  mergeLocalShareJob(known, { account: 'acct-1', root: null, id: '../bad', kind: 'shared-video-v1', name: 'x' }, `${prefix}../bad`, prefix, 'acct-1')
  expect(known.has('file-2')).toBe(false)
  expect(known.has('../bad')).toBe(false)

  // 遠端 dsPermission 尚未補存（PATCH 失敗）但 operation/size 吻合時，保留本機收據以便恢復撤銷。
  const pendingKnown = new Map<string, Record<string, unknown>>([['file-3', { ...remoteRow, id: 'file-3', permissionId: null, intent: false }]])
  mergeLocalShareJob(pendingKnown, {
    account: 'acct-1',
    root: null,
    id: 'file-3',
    operation: 'op-1',
    kind: 'shared-video-v1',
    name: 'remote.webm',
    size: 100,
    permissionId: 'perm-local-receipt',
    intent: true,
    hashes: ['b'.repeat(64)],
  }, `${prefix}file-3`, prefix, 'acct-1')
  expect(pendingKnown.get('file-3')?.permissionId).toBe('perm-local-receipt')
  expect(pendingKnown.get('file-3')?.intent).toBe(true)
})

test('parseStoredJson 與 readPracticeBinding 拒絕 JSON 陣列與殘缺／竄改型別', () => {
  expect(parseStoredJson('[1,2,3]')).toBeUndefined()
  const key = practiceBindingKey('acct-1', 'root-1', 'vid-1', 'take-1')
  const tampered = { getItem: (k: string) => k === key ? JSON.stringify({ dataset: 'ds-1', parent: 123 }) : null }
  expect(readPracticeBinding(tampered, 'acct-1', 'root-1', 'vid-1', 'take-1')).toBeUndefined()
  const legacyKey = practiceBindingKey('acct-1', 'root-1', 'vid-1')
  const tamperedLegacy = { getItem: (k: string) => k === legacyKey ? JSON.stringify({ dataset: 'ds-1', parent: '', mapping: { takes: { a: 'take-1' } } }) : null }
  expect(readPracticeBinding(tamperedLegacy, 'acct-1', 'root-1', 'vid-1', 'take-1')).toBeUndefined()
})

test('GoogleDrive 拒絕內嵌 userinfo、非 /upload/ resumable Location 與非 2xx about 回應', async () => {
  let called = 0
  const drive = new GoogleDrive({
    fetcher: async (value: string) => {
      called++
      const url = new URL(value)
      if (url.pathname.endsWith('/about')) return Response.json({ user: { permissionId: 'owner-a' } })
      if (url.pathname.endsWith('/permissions')) return Response.json({ permissions: [{ id: 'owner-a', type: 'user', role: 'owner' }] })
      if (url.pathname === '/upload/drive/v3/files') return new Response(null, { headers: { Location: 'https://www.googleapis.com/drive/v3/files/wrong-endpoint' } })
      if (url.pathname === '/drive/v3/files/file-1') return Response.json({}, { status: 404 })
      if (url.pathname === '/drive/v3/files/root-1') return Response.json({ id: 'root-1', mimeType: 'application/vnd.google-apps.folder', ownedByMe: true, owners: [{ permissionId: 'owner-a' }], appProperties: { dsKind: 'private-root-v1' } })
      return Response.json({}, { status: 200 })
    },
  })
  try {
    await drive.authorize({ access_token: 'tok', expires_in: 3600, scope: driveScope })
    const before = called
    await expect(drive.request(['https://user:pass', 'www.googleapis.com/upload/drive/v3/files?upload_id=1'].join('@'))).rejects.toThrow('不明雲端端點')
    expect(called).toBe(before)

    const blob = new Blob(['synthetic'], { type: 'video/webm' })
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())).toString('hex')
    await expect(drive.upload(blob, {
      account: 'owner-a',
      root: 'root-1',
      id: 'file-1',
      operation: crypto.randomUUID(),
      kind: 'probe-v1',
      name: 'synthetic.webm',
      hashes: [digest],
    })).rejects.toThrow('不明雲端端點')
  } finally {
    drive.disconnect()
  }

  const failingAuth = new GoogleDrive({ fetcher: async () => new Response('Not Found', { status: 404 }) })
  await expect(failingAuth.authorize({ access_token: 'tok', expires_in: 3600, scope: driveScope })).rejects.toThrow('無法確認雲端帳號')
})
