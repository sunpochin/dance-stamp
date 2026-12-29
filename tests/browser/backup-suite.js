/* 檔案用途：合併備份衝突、三類媒體恢復與 modal 鍵盤無障礙驗收。所在層：隔離 Web 資料回歸。主要關聯：helpers.js、library.js、storage.js。 */
import { resolve } from 'node:path';
import { assert, blockCamera, bumpTitleInOtherTab, openComparisonPair, readLibrary, readLibrarySnapshot, readMediaKeys, setField, waitIdle, withIdbPutFault } from './helpers.js';

async function runConflicts(page, media) {
  const origin = new URL(page.url()).origin, outside = [];
  const snapshot = () => readLibrarySnapshot(page);
  const sources = () => page.evaluate(() => ['reference', 'self', 'output-download'].map(id => document.getElementById(id).src || document.getElementById(id).href));
  const restore = async data => {
    await page.locator('#restore').setInputFiles({ name: 'synthetic-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
    await waitIdle(page);
    await page.locator('#import-dialog').waitFor({ state: 'visible' });
  };
  page.on('request', request => { if ((!request.url().startsWith(`${origin}/`) && !request.url().startsWith('blob:')) || !['GET', 'HEAD'].includes(request.method())) outside.push(request.method()); });
  await page.addInitScript(() => { window.confirm = () => true; navigator.mediaDevices.getUserMedia = async () => { throw new Error('備份驗收禁止相機'); }; });
  await page.goto(origin); await waitIdle(page);
  await openComparisonPair(page, resolve(media, 'comparison/reference.mp4'), resolve(media, 'comparison/self-1.mp4'), { existingMode: true });
  await setField(page, 'start', '12'); await setField(page, 'end', '17'); await setField(page, 'offset', '4');
  await page.locator('#reference-mirror').check(); await waitIdle(page);
  await page.locator('#mark').click(); await page.locator('#marker-title').fill('合成備份標記'); await page.locator('#marker-note').fill('<img src=x onerror="window.backupXss=true">');
  await page.locator('#marker-form').evaluate(form => form.requestSubmit()); await waitIdle(page);
  await page.locator('#export').click(); await waitIdle(page);
  assert((await page.locator('#status').textContent()).includes('已成檔'), '沒有產生供完整還原的 VS');
  const outputDownload = page.waitForEvent('download'); await page.locator('#output-download').click(); await (await outputDownload).saveAs(resolve(media, 'media-probe/backup12-generated-vs.mp4'));
  await page.locator('#note-tools').evaluate(d => { d.open = true; });
  const backupDownload = page.waitForEvent('download'); await page.locator('#backup').click(); await (await backupDownload).saveAs(resolve(media, 'media-probe/backup12-original.json')); await waitIdle(page);
  const original = await snapshot(), originalSources = await sources();
  const canonical = await page.evaluate(async () => (await import('/library.js')).validateBackup((await (await import('/storage.js')).readLibrary()).data));
  assert(await page.locator('#media-inventory').evaluate(e => e.open), '備份沒有打開另存影片清單');
  await page.waitForFunction(() => document.querySelectorAll('#media-items li[data-availability="session"]').length === 2 && document.querySelectorAll('#media-items li[data-availability="stored"]').length === 1);
  for (const bad of [{ ...canonical, schemaVersion: 99 }, { ...canonical, recipes: canonical.recipes.map(r => ({ ...r, takeId: '00000000-0000-4000-8000-000000000000' })) }]) {
    await page.locator('#restore').setInputFiles({ name: 'synthetic-invalid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(bad)) }); await waitIdle(page);
    assert(!await page.locator('#import-dialog').evaluate(d => d.open) && JSON.stringify(await snapshot()) === JSON.stringify(original), '無效備份部分匯入');
  }
  for (const buffer of [Buffer.from('{'), Buffer.from('{"__proto__":{"synthetic":true}}'), Buffer.alloc(10 * 1024 * 1024 + 1, 32)]) {
    await page.locator('#restore').setInputFiles({ name: 'synthetic-invalid.json', mimeType: 'application/json', buffer }); await waitIdle(page);
    assert(JSON.stringify(await snapshot()) === JSON.stringify(original), '壞 JSON／危險鍵／超限部分寫入');
  }
  const incoming = structuredClone(canonical); incoming.videos[0].title = '備份另一版本'; incoming.assets.find(a => a.kind === 'reference').byteLength++;
  await restore(incoming);
  assert((await page.locator('#import-summary').textContent()).includes('內容衝突') && JSON.stringify(await snapshot()) === JSON.stringify(original), '選檔前便寫入或沒有衝突預覽');
  await page.keyboard.press('Escape'); assert(JSON.stringify(await snapshot()) === JSON.stringify(original) && JSON.stringify(await sources()) === JSON.stringify(originalSources), '取消預覽破壞舊配對');
  await restore(incoming); await page.locator('#import-confirm').click(); await waitIdle(page);
  const copied = await snapshot(), video = copied.data.videos.find(v => v.title === '備份另一版本');
  assert(video && video.id !== canonical.videos[0].id, '副本覆寫影片 ID');
  const take = copied.data.takes.filter(t => t.referenceVideoId === video.id).at(-1), recipe = copied.data.recipes.find(r => r.takeId === take.id), artifact = copied.data.exports.find(e => e.recipeId === recipe.id);
  assert(take.referenceStartMs === 12000 && take.referenceEndMs === 17000 && recipe.offsetMs === 4000 && recipe.referenceMirror && !recipe.selfMirror, '副本關聯或映射錯誤');
  assert(artifact && artifact.assetId !== canonical.exports[0].assetId && await page.evaluate(async id => !await (await import('/storage.js')).readMedia(id), artifact.assetId), '副本誤取本機舊 VS');
  assert(JSON.stringify(copied.data.videos.find(v => v.id === canonical.videos[0].id)) === JSON.stringify(original.data.videos[0]) && JSON.stringify(await sources()) === JSON.stringify(originalSources), '副本破壞原資料或主播放器');
  await restore(incoming); await page.locator('#import-confirm').click(); await waitIdle(page); assert(JSON.stringify(await snapshot()) === JSON.stringify(copied), '重匯相同副本不冪等');
  const missingReference = copied.data.assets.find(a => a.kind === 'reference' && a.videoId === video.id);
  const missingRow = page.locator(`#media-items li[data-asset-id="${missingReference.id}"]`);
  for (const mode of ['escape', 'transaction-cancel']) {
    await missingRow.getByRole('button', { name: '選片並預覽重連', exact: true }).click(); await waitIdle(page);
    await page.locator('#relink-file').setInputFiles(resolve(media, 'comparison/reference.mp4')); await waitIdle(page);
    if (mode === 'escape') await page.keyboard.press('Escape');
    else {
      await page.locator('#relink-checked').check();
      await withIdbPutFault(page, { storeName: 'metadata', mode: 'cancel', cancelId: 'relink-cancel' }, async () => {
        await page.locator('#relink-confirm').click(); await waitIdle(page);
      });
    }
    assert(JSON.stringify(await snapshot()) === JSON.stringify(copied) && JSON.stringify(await sources()) === JSON.stringify(originalSources), '重連取消破壞舊配對或部分寫入');
  }
  const failure = structuredClone(incoming); failure.videos[0].title = '故障驗收副本';
  for (const mode of ['quota', 'cancel']) {
    await restore(failure);
    await withIdbPutFault(page, { storeName: 'metadata', mode, cancelId: 'import-cancel', errorMessage: 'synthetic import quota' }, async () => {
      await page.locator('#import-confirm').click(); await waitIdle(page);
      assert(JSON.stringify(await snapshot()) === JSON.stringify(copied) && JSON.stringify(await sources()) === JSON.stringify(originalSources), `${mode} 沒有原子回滾`);
    });
    if (await page.locator('#import-dialog').evaluate(d => d.open)) await page.locator('#import-cancel').click();
  }
  const foreign = structuredClone(canonical); foreign.sourceLibraryId = '00000000-0000-4000-8000-000000000012';
  await restore(foreign); assert((await page.locator('#import-summary').textContent()).includes('另一個來源'), '外來來源未分開說明'); await page.locator('#import-confirm').click(); await waitIdle(page);
  const separated = await snapshot(); assert(separated.data.videos.length === copied.data.videos.length + 1, '不同來源同 ID 被合併');
  await restore(foreign); await page.locator('#import-confirm').click(); await waitIdle(page); assert(JSON.stringify(await snapshot()) === JSON.stringify(separated), '不同來源重匯重複新增');
  await restore(failure);
  await bumpTitleInOtherTab(page.context(), origin, canonical.videos[0].id, '合成另一分頁版本');
  await page.locator('#import-confirm').click(); await waitIdle(page);
  assert((await page.locator('#status').textContent()).includes('另一分頁') && (await snapshot()).data.videos.find(v => v.id === canonical.videos[0].id).title === '合成另一分頁版本', '匯入覆寫真正另一分頁');
  await page.locator('#import-cancel').click();
  assert(await page.evaluate(() => !window.backupXss && !document.querySelector('#markers img')) && outside.length === 0, '筆記執行 HTML 或發送外部寫入');
  return { previewBeforeWrite: true, escapePreservesPair: true, conflictCopiesPreserveRelationsAndOldVs: true, reimportIdempotent: true, quotaAndInTransactionCancelAtomic: true, foreignSourcesIsolated: true, actualTabConflictProtected: true, invalidAndOversizeAtomic: true, pureTextNotes: true, jsonHasNoMedia: true, outsideRequests: outside };
}

async function runRecovery(page, media) {
  const origin = new URL(page.url()).origin, context = await page.context().browser().newContext(), current = await context.newPage();
  const snapshot = () => readLibrarySnapshot(current);
  const keys = () => readMediaKeys(current);
  const row = id => current.locator(`#media-items li[data-asset-id="${id}"]`);
  const availability = (id, value) => current.waitForFunction(({ id, value }) => document.querySelector(`#media-items li[data-asset-id="${id}"]`)?.dataset.availability === value, { id, value });
  const select = async file => { await current.locator('#relink-file').setInputFiles(file); await waitIdle(current); };
  const confirm = async copy => { await current.locator('#relink-checked').check(); await current.locator('#relink-save').setChecked(copy); await current.locator('#relink-confirm').click(); await waitIdle(current); };
  await blockCamera(context, '', { removeMediaDevices: true });
  try {
    await current.goto(origin); await waitIdle(current); assert((await snapshot()).data.videos.length === 0 && (await keys()).length === 0, '不是全新隔離資料集');
    await current.locator('#restore').setInputFiles(resolve(media, 'media-probe/backup12-original.json')); await waitIdle(current);
    assert((await snapshot()).data.videos.length === 0, '預覽前就還原');
    await current.locator('#import-confirm').click(); await waitIdle(current);
    const restored = await snapshot(), data = restored.data, video = data.videos[0], take = data.takes.at(-1), recipe = data.recipes.find(r => r.takeId === take.id), artifact = data.exports.find(e => e.recipeId === recipe.id);
    const reference = data.assets.find(a => a.kind === 'reference' && a.videoId === video.id), self = data.assets.find(a => a.id === take.cameraAssetId), vs = data.assets.find(a => a.id === artifact.assetId);
    assert((await keys()).length === 0 && data.assets.every(a => a.state === 'missing'), 'JSON 偷帶影片或假裝副本已存在');
    assert(take.referenceStartMs === 12000 && take.referenceEndMs === 17000 && recipe.offsetMs === 4000 && recipe.referenceMirror && !recipe.selfMirror, 'JSON 往返遺失映射／鏡像');
    assert(data.markers[0].note.includes('<img') && !await current.locator('#markers img').count(), '還原後筆記被當 HTML');
    await availability(reference.id, 'missing');
    await row(reference.id).getByRole('button', { name: '選片並預覽重連', exact: true }).click(); await waitIdle(current);
    await select({ name: 'synthetic-broken.mp4', mimeType: 'video/mp4', buffer: Buffer.from('invalid synthetic media') });
    assert(await current.locator('#relink-confirm').isDisabled() && JSON.stringify(await snapshot()) === JSON.stringify(restored), '壞檔改掉筆記或可確認');
    // 檔名相同的裁切片只能預覽，未涵蓋 B 時不得當成老師原片。
    await select(resolve(media, 'media-probe/short/reference.mp4')); await current.locator('#relink-checked').check();
    assert(await current.locator('#relink-confirm').isDisabled() && (await current.locator('#relink-summary').textContent()).includes('短於既有比較'), '同名短片誤連到完整比較');
    await current.keyboard.press('Escape'); assert(JSON.stringify(await snapshot()) === JSON.stringify(restored), '取消短片重連改掉資料');
    await row(reference.id).getByRole('button', { name: '選片並預覽重連', exact: true }).click(); await waitIdle(current);
    await select(resolve(media, 'comparison/reference.mp4'));
    assert(await current.locator('#relink-confirm').isDisabled() && !await current.locator('#relink-save').isChecked() && (await keys()).length === 0, '未人工確認或暗中保存原片');
    await confirm(false); await availability(reference.id, 'session'); assert((await keys()).length === 0, '只連結卻保存示範');
    await current.locator('#library').selectOption(video.id); await current.locator('#open-library').click(); await waitIdle(current);
    const beforeSelf = await current.locator('#reference').getAttribute('src');
    await row(self.id).getByRole('button', { name: '選片並預覽重連', exact: true }).click(); await waitIdle(current); await select(resolve(media, 'comparison/self-1.mp4')); await confirm(false); await availability(self.id, 'session');
    assert(await current.locator('#reference').getAttribute('src') === beforeSelf && (await keys()).length === 0, '重連自己片破壞示範或暗中落盤');
    const takeIndex = data.takes.filter(t => t.referenceVideoId === video.id).findIndex(t => t.id === take.id);
    await current.getByRole('button', { name: '開啟自拍／恢復', exact: true }).nth(takeIndex).click(); await waitIdle(current);
    await setField(current, 'scrub', '2');
    const positions = await current.evaluate(() => [document.getElementById('reference').currentTime, document.getElementById('self').currentTime]);
    assert(Math.abs(positions[0] - 14) < 0.05 && Math.abs(positions[1] - 6) < 0.05, '重連後共同定位不是原 12／4 映射');
    const pairBeforeVs = await current.evaluate(() => ['reference', 'self'].map(id => ({ src: document.getElementById(id).src, time: document.getElementById(id).currentTime })));
    await row(vs.id).getByRole('button', { name: '選片並預覽重連', exact: true }).click(); await waitIdle(current); await select(resolve(media, 'media-probe/backup12-generated-vs.mp4'));
    await current.locator('#relink-checked').check(); await current.locator('#relink-save').check();
    const beforeQuota = await snapshot();
    await withIdbPutFault(current, { storeName: 'media', mode: 'quota', errorMessage: 'synthetic relink quota' }, async () => {
      await current.locator('#relink-confirm').click(); await waitIdle(current);
      assert(await current.locator('#media-dialog').evaluate(d => d.open) && JSON.stringify(await snapshot()) === JSON.stringify(beforeQuota) && (await keys()).length === 0, '重連 quota 沒有原子回滾或丟候選');
    });
    await current.locator('#relink-confirm').click(); await waitIdle(current); await availability(vs.id, 'stored');
    assert(JSON.stringify(await current.evaluate(() => ['reference', 'self'].map(id => ({ src: document.getElementById(id).src, time: document.getElementById(id).currentTime })))) === JSON.stringify(pairBeforeVs), '連結 VS 替換了比較原片');
    const downloading = current.waitForEvent('download'); await row(vs.id).getByRole('button', { name: '另存影片檔', exact: true }).click(); await (await downloading).saveAs(resolve(media, 'media-probe/backup12-restored-vs.mp4')); await waitIdle(current);
    for (const asset of [reference, self]) { await row(asset.id).getByRole('button', { name: '保存瀏覽器副本', exact: true }).click(); await waitIdle(current); await availability(asset.id, 'stored'); }
    assert((await keys()).length === 3, '明確保存後三類媒體沒有全數存在');
    await current.reload(); await waitIdle(current); await current.locator('#library').selectOption(video.id); await current.locator('#open-library').click(); await waitIdle(current);
    await current.getByRole('button', { name: '開啟自拍／恢復', exact: true }).nth(takeIndex).click(); await waitIdle(current);
    assert(Number(await current.locator('#start').inputValue()) === 12 && Number(await current.locator('#end').inputValue()) === 17 && Number(await current.locator('#offset').inputValue()) === 4 && await current.locator('#reference-mirror').isChecked() && !await current.locator('#self-mirror').isChecked(), '保存副本重開後配方不同');
    const after = await snapshot();
    const descriptorsSame = await current.evaluate(async ({ before, after }) => JSON.stringify((await import('/library.js')).validateBackup(before).assets) === JSON.stringify((await import('/library.js')).validateBackup(after).assets), { before: data, after: after.data });
    assert(descriptorsSame, '重連相同原檔抹掉容器或 codec 描述');
    assert(JSON.stringify(after.data.markers) === JSON.stringify(data.markers) && JSON.stringify(after.data.recipes) === JSON.stringify(data.recipes) && JSON.stringify(after.data.takes) === JSON.stringify(data.takes), '恢復演練改掉筆記或配方');
    await current.setViewportSize({ width: 390, height: 844 }); await current.locator('#media-inventory').evaluate(d => { d.open = true; });
    assert(await current.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), '媒體清單窄版溢出');
    await current.screenshot({ path: resolve(media, 'backup12-inventory.png'), fullPage: true });
    return { freshContextHasNoMedia: true, mappingAndMirrorsRoundTrip: true, invalidAndSameNameCutClipRejected: true, previewAndConfirmationRequired: true, defaultRelinkSessionOnly: true, threeKindsLinked: true, relinkQuotaAtomicWithRetry: true, vsDoesNotReplaceOriginals: true, explicitCopiesReopen: true, notesAndRecipesUnchanged: true, narrowLayout: true, restoredVsDownloaded: true };
  } finally { await context.close(); }
}

async function runKeyboard(page, media) {
  const origin = new URL(page.url()).origin;
  await page.goto(origin); await waitIdle(page); await page.setViewportSize({ width: 390, height: 844 });
  const incoming = await page.evaluate(async () => {
    const data = (await import('/library.js')).newLibrary(), videoId = crypto.randomUUID();
    data.videos.push({ id: videoId, title: 'a'.repeat(500), durationMs: 65000, revision: 1 });
    data.assets.push({ id: crypto.randomUUID(), videoId, kind: 'reference', byteLength: 1, mimeType: 'video/mp4', durationMs: 65000 }); return data;
  });
  const choose = async () => { await page.locator('#restore').setInputFiles({ name: 'synthetic-keyboard.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)) }); await waitIdle(page); };
  await choose();
  assert(await page.evaluate(() => document.activeElement.id === 'import-cancel' && document.getElementById('import-dialog').matches(':modal')), '匯入沒有預設保留本機或原生 modal');
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    assert(await page.evaluate(() => !document.hasFocus() || document.getElementById('import-dialog').contains(document.activeElement)), '頁面焦點跑到 modal 外');
  }
  await page.locator('#import-cancel').focus(); await page.keyboard.press('Escape');
  assert((await readLibrary(page)).videos.length === 0, '鍵盤取消匯入仍有寫入');
  await choose();
  assert(await page.evaluate(() => document.getElementById('import-dialog').scrollWidth <= document.getElementById('import-dialog').clientWidth), '長標題讓匯入框水平溢出');
  await page.screenshot({ path: resolve(media, 'backup12-import-mobile.png') });
  await page.locator('#import-confirm').focus(); await page.keyboard.press('Enter'); await waitIdle(page);
  await page.getByRole('button', { name: '選片並預覽重連', exact: true }).focus(); await page.keyboard.press('Enter'); await waitIdle(page);
  await page.evaluate(() => {
    window.relinkCreated = []; window.relinkRevoked = [];
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); window.relinkCreated.push(url); return url; };
    URL.revokeObjectURL = url => { window.relinkRevoked.push(url); return revoke(url); };
  });
  await page.locator('#relink-file').setInputFiles(resolve(media, 'media-probe/reference.mp4')); await waitIdle(page);
  await page.locator('#relink-checked').focus(); await page.keyboard.press('Space');
  assert(await page.locator('#relink-checked').isChecked() && !await page.locator('#relink-save').isChecked(), '鍵盤確認或預設不保存副本錯誤');
  await page.screenshot({ path: resolve(media, 'backup12-relink-mobile.png') });
  await page.locator('#relink-confirm').focus(); await page.keyboard.press('Enter'); await waitIdle(page);
  const result = await page.evaluate(async () => ({ keys: (await (await import('/storage.js')).readMediaKeys()).length, created: window.relinkCreated.length, cleared: window.relinkCreated.every(url => window.relinkRevoked.includes(url)), previewReleased: !document.getElementById('relink-preview').getAttribute('src'), fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth }));
  assert(result.keys === 0 && result.created > 0 && result.cleared && result.previewReleased && result.fits, '重連隱藏保存、沒有釋放候選或窄版溢出');
  return { keyboardCancelAndConfirm: true, pageFocusStaysInModal: true, longTitleFits: true, checkboxKeyboardWorks: true, sessionOnlyDefault: true, previewResourcesReleased: true, narrowLayout: true };
}

const handlers = { conflicts: runConflicts, recovery: runRecovery, keyboard: runKeyboard };

export default async function runBackupSuite(page, { mode, media = 'output' }) {
  const handler = handlers[mode];
  if (!handler) throw new Error(`未知 backup-suite 模式：${mode}`);
  return handler(page, media);
}
