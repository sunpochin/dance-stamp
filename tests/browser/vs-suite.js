/* 檔案用途：合併已成檔 VS 的分享後備／重試與現場刪除／交易回滾回歸。所在層：合成瀏覽器回歸。主要關聯：helpers.js、web/main.js、run-app.ts、issue #103。 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { assert, readLibrary, readMediaDigestSnapshot, waitIdle } from './helpers.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function prepareBaselineVs(page, { media, origin, copyOriginals = false, marker = null }) {
  await page.goto(origin); await waitIdle(page);
  if (!copyOriginals) assert(!await page.locator('#share').isEnabled(), '沒有成檔影片仍可分享');
  await page.locator('#reference-file').setInputFiles(resolve(media, 'export-failure/reference.mp4')); await waitIdle(page);
  await page.locator('#self-file').setInputFiles(resolve(media, 'export-failure/self.mp4')); await waitIdle(page);
  await page.locator('#end').fill('3'); await page.locator('#end').dispatchEvent('change'); await waitIdle(page);
  if (marker) {
    await page.locator('#mark').click();
    await page.locator('#marker-title').fill(marker.title);
    await page.locator('#marker-note').fill(marker.note);
    await page.locator('#marker-form button[type=submit]').click(); await waitIdle(page);
  }
  if (copyOriginals) {
    for (const id of ['copy-reference', 'copy-self']) { await page.locator(`#${id}`).click(); await waitIdle(page); }
  }
  await page.locator('#export').click(); await waitIdle(page);
}

async function captureVsSnapshot(page) {
  const { library, media } = await readMediaDigestSnapshot(page);
  const { sources, href } = await page.evaluate(() => ({
    sources: ['reference', 'self', 'output'].map(id => document.getElementById(id).getAttribute('src')),
    href: document.getElementById('output-download').getAttribute('href'),
  }));
  return { library, media, sources, href };
}

async function runVsShare(page, { media, origin }) {
  const errors = [], outside = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if ((!request.url().startsWith(`${origin}/`) && !request.url().startsWith('blob:')) || !['GET', 'HEAD'].includes(request.method())) outside.push(`${request.method()} ${request.url()}`);
  });
  await page.addInitScript(() => {
    window.__vsShareMode = 'unavailable'; window.__vsShareCalls = []; window.__vsShareMediaCalls = 0;
    for (const method of ['getUserMedia', 'getDisplayMedia']) if (navigator.mediaDevices?.[method]) navigator.mediaDevices[method] = async () => { window.__vsShareMediaCalls++; throw new Error('VS 分享回歸禁止擷取'); };
    // 只替換 OS 分享邊界，不開真實寄件介面；檔案仍由產品真正合成，再核對完整指紋。
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: ({ files }) => { window.__vsShareCandidate = files[0]; return window.__vsShareMode !== 'unavailable'; } });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files }) => {
      const file = files[0], activated = navigator.userActivation.isActive, sameCandidate = file === window.__vsShareCandidate;
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))].map(value => value.toString(16).padStart(2, '0')).join('');
      window.__vsShareCalls.push({ name: file.name, type: file.type, size: file.size, hash, activated, sameCandidate });
      if (window.__vsShareMode === 'abort') throw new DOMException('synthetic cancellation', 'AbortError');
      if (window.__vsShareMode === 'denied') throw new DOMException('synthetic permission denial', 'NotAllowedError');
    } });
  });
  await prepareBaselineVs(page, { media, origin });
  assert((await page.locator('#status').textContent()).includes('已成檔') && await page.locator('#share').isEnabled(), '基準 VS 沒有真正成檔');
  const baseline = await page.evaluate(async () => ({
    library: JSON.stringify(await (await import('/storage.js')).readLibrary()),
    urls: ['reference', 'self', 'output'].map(id => document.getElementById(id).getAttribute('src')),
    href: document.getElementById('output-download').href,
  }));
  const downloadVs = async () => {
    const waiting = page.waitForEvent('download'); await page.locator('#output-download').click(); const download = await waiting;
    const stream = await download.createReadStream(), chunks = []; for await (const chunk of stream) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    return { download, name: download.suggestedFilename(), size: bytes.length, hash: createHash('sha256').update(bytes).digest('hex') };
  };
  // 原政策不開放任意 Blob fetch；走真正下載取得基準，不能為了 QA 放寬 CSP。
  const first = await downloadVs(); Object.assign(baseline, { name: first.name, size: first.size, hash: first.hash });
  const mime = { mp4: 'video/mp4', webm: 'video/webm' }[first.name.split('.').pop()]; assert(mime, 'VS 下載容器未知');
  const cases = [
    ['unavailable', '此瀏覽器無法分享影片檔，請改用下載。'],
    ['accepted', '已交給系統分享；請到目的端核對保存結果。'],
    ['abort', '已取消分享，影片仍保留。'],
    ['denied', '分享失敗，影片仍可下載或重試。'],
    ['accepted', '已交給系統分享；請到目的端核對保存結果。'],
  ];
  let count = 0;
  for (const [mode, message] of cases) {
    await page.evaluate(value => { window.__vsShareMode = value; }, mode);
    await page.locator('#share').click();
    await page.waitForFunction(expected => document.getElementById('status').textContent === expected, message);
    const current = await page.evaluate(async () => ({
      library: JSON.stringify(await (await import('/storage.js')).readLibrary()),
      urls: ['reference', 'self', 'output'].map(id => document.getElementById(id).getAttribute('src')),
      href: document.getElementById('output-download').href,
      calls: window.__vsShareCalls,
      mediaCalls: window.__vsShareMediaCalls,
    }));
    assert(current.library === baseline.library && same(current.urls, baseline.urls) && current.href === baseline.href, `${mode} 改掉原片、VS 或筆記`);
    if (mode !== 'unavailable') count++;
    assert(current.calls.length === count && current.mediaCalls === 0, '不支援時仍呼叫分享，或分享誤觸擷取');
    for (const file of current.calls) assert(file.activated && file.sameCandidate && file.type.split(';')[0] === mime && ['name', 'size', 'hash'].every(key => file[key] === baseline[key]), '傳給系統的檔案不是已驗證的同一份 VS，或失去點按資格');
    assert(await page.locator('#share').isEnabled(), '分享完成或失敗後無法重試');
  }
  // 不只相信畫面宣稱保留：失敗與重試後真正下載，再核對整份檔案的 SHA-256、大小與名稱。
  const last = await downloadVs(); assert(['name', 'size', 'hash'].every(key => last[key] === baseline[key]), '分享後下載的 VS bytes 或容器名稱不同');
  const path = resolve(media, `playwright/vs-share-preserved.${baseline.name.split('.').pop()}`);
  await last.download.saveAs(path);
  assert(errors.length === 0 && outside.length === 0, `頁面錯誤或對外傳送：${JSON.stringify({ errors, outside })}`);
  await page.locator('#save-result').screenshot({ path: resolve(media, 'playwright/vs-share.png') });
  return { realVsBeforeSharing: true, mockedSystemShareOnly: true, unavailableDownloadsInstead: true, acceptedPayloadMatchesVs: true, userActivationPreserved: true, cancellationAndDenialPreserveAllData: true, retryAfterFailure: true, downloadedBytesMatch: true, shareCalls: count, cameraMicrophoneAndScreenCaptureCalls: 0, pageErrors: errors, outsideRequests: outside, download: path };
}

async function runVsLiveDelete(page, { media, origin }) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.__liveVsRevoked = []; window.__liveVsCaptureCalls = 0;
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = function (url) { window.__liveVsRevoked.push(url); return revoke.call(this, url); };
    for (const key of ['getUserMedia', 'getDisplayMedia']) if (navigator.mediaDevices?.[key]) navigator.mediaDevices[key] = async () => { window.__liveVsCaptureCalls++; throw new Error('VS 刪除只使用合成檔案'); };
  });
  const preview = async () => { await page.getByRole('button', { name: '刪除此 VS 輸出…', exact: true }).last().click(); await waitIdle(page); await page.locator('#delete-dialog').waitFor({ state: 'visible' }); };
  await prepareBaselineVs(page, { media, origin, copyOriginals: true, marker: { title: '合成 VS 刪除保全', note: '取消或失敗時，完整筆記與原片必須保留' } });
  const before = await captureVsSnapshot(page), artifact = before.library.data.exports.at(-1);
  assert(artifact && before.media.length === 3 && before.href && await page.locator('#share').isEnabled(), '未真正保存三份影片或建立目前 VS');
  await preview(); await page.locator('#delete-cancel').click();
  assert(same(await captureVsSnapshot(page), before), '取消刪除改掉筆記、影片或目前 URL');
  // 用真正交易 abort 核對完整回滾；只改 QA 的 delete 呼叫，不偽造成功或改寫產品狀態。
  await page.evaluate(id => {
    window.__liveVsAbortCount = 0; window.__liveVsDelete = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (...args) {
      const request = window.__liveVsDelete.apply(this, args);
      if (this.name === 'media' && args[0] === id) { window.__liveVsAbortCount++; this.transaction.abort(); }
      return request;
    };
  }, artifact.assetId);
  try { await preview(); await page.locator('#delete-confirm').click(); await waitIdle(page); }
  finally { await page.evaluate(() => { IDBObjectStore.prototype.delete = window.__liveVsDelete; }); }
  assert(await page.evaluate(() => window.__liveVsAbortCount === 1) && same(await captureVsSnapshot(page), before), '交易失敗部分刪除目前 VS 或既有資料');
  if (await page.locator('#delete-dialog').evaluate(d => d.open)) await page.locator('#delete-cancel').click();
  await preview(); await page.locator('#delete-confirm').click(); await waitIdle(page);
  const removed = await captureVsSnapshot(page), data = removed.library.data, original = before.library.data;
  for (const key of Object.keys(original).filter(key => !['assets', 'exports'].includes(key))) assert(same(data[key], original[key]), `刪 VS 改掉 ${key}`);
  assert(same(data.assets, original.assets.filter(a => a.id !== artifact.assetId)) && same(data.exports, original.exports.filter(e => e.id !== artifact.id)), '未只移除指定 VS 描述');
  assert(same(removed.media, before.media.filter(m => m.id !== artifact.assetId)) && same(removed.sources.slice(0, 2), before.sources.slice(0, 2)), '刪 VS 改掉原片完整指紋或播放來源');
  const inactive = { href: removed.href, source: removed.sources[2], outputHidden: await page.locator('#output').isHidden(), downloadHidden: await page.locator('#output-download').isHidden(), shareEnabled: await page.locator('#share').isEnabled() };
  assert(!inactive.source && inactive.outputHidden && inactive.downloadHidden && !inactive.shareEnabled, `刪除後仍可操作已刪 VS：${JSON.stringify(inactive)}`);
  assert(await page.evaluate(url => window.__liveVsRevoked.includes(url), before.href), '已刪 VS 的 URL 沒有真正撤銷');
  // 隱藏連結可保留舊 href，真正的保護是撤銷底層 URL；用原生導覽驗證，不為 QA 放寬 Blob fetch 的 CSP。
  const viewer = await page.context().newPage(); let revoked = false;
  try { await viewer.goto(before.href); } catch (error) { revoked = String(error).includes('ERR_FILE_NOT_FOUND'); } finally { await viewer.close(); }
  assert(revoked, '另一頁仍可載入已刪 VS 的舊 URL');
  // 獨立驗上方移除副本入口；預覽取消必須保留當次原片與筆記，再用它們重新合成。
  await page.locator('#remove-copy').click(); await waitIdle(page); await page.locator('#delete-dialog').waitFor({ state: 'visible' });
  assert((await page.locator('#delete-title').textContent()).startsWith('只移除此瀏覽器副本'), '上方移除副本指向錯誤刪除範圍');
  await page.locator('#delete-cancel').click(); assert(same(await captureVsSnapshot(page), removed), '副本預覽取消改掉保留資料');
  await page.locator('#export').click(); await waitIdle(page); const retry = await captureVsSnapshot(page), next = retry.library.data.exports.at(-1);
  assert(next && next.assetId !== artifact.assetId && await page.locator('#share').isEnabled(), '刪目前 VS 後無法用原片重新合成');
  for (const mediaItem of removed.media) assert(same(retry.media.find(m => m.id === mediaItem.id), mediaItem), '重新合成改掉原片 bytes');
  const waiting = page.waitForEvent('download'); await page.locator('#output-download').click(); const file = await waiting;
  const path = resolve(media, `playwright/vs-live-delete-recreated.${file.suggestedFilename().split('.').pop()}`);
  await file.saveAs(path);
  assert(errors.length === 0 && await page.evaluate(() => window.__liveVsCaptureCalls === 0), '頁面錯誤或誤觸硬體擷取');
  await page.locator('#save-result').screenshot({ path: resolve(media, 'playwright/vs-live-delete.png') });
  return { cancelAndNativeAbortPreserveMetadataAndFullMediaHashes: true, onlyCurrentVsRemoved: true, revokedUrlAndDisabledOutput: true, originalsAndNotesPreserved: true, copyRemovalPreviewScopedAndCancelable: true, freshVsRecreatedAndDownloaded: true, cameraMicrophoneAndScreenCaptureCalls: 0, pageErrors: errors, download: path, libraryReadable: Boolean(await readLibrary(page)) };
}

const modes = { share: runVsShare, 'live-delete': runVsLiveDelete };

export default async function vsSuite(page, options = {}) {
  const handler = modes[options.mode];
  assert(handler, `未知的 VS 回歸模式：${options.mode}`);
  return handler(page, options);
}
