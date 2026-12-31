/* 檔案用途：共用瀏覽器回歸的隔離環境、同步狀態等待、下載雜湊與故障注入工具。所在層：tests/browser 共用輔助。主要關聯：backup-suite.js、comparison-resilience.js、storage-suite.js、practice-suite.js、offline-suite.js、capture-suite.js、camera-suite.js、vs-suite.js、export-suite.js、overlay-suite.js。 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export function assert(ok, message) {
  if (!ok) throw new Error(message);
}

export function waitIdle(page, options) {
  // controls 解鎖且 compare 不再忙碌，才代表產品操作與排隊交易都已收尾。
  return page.waitForFunction(() => !document.getElementById('controls').disabled && document.getElementById('compare').getAttribute('aria-busy') !== 'true', null, options);
}

export function waitControlsEnabled(page, options) {
  return page.waitForFunction(() => !document.getElementById('controls').disabled, null, options);
}

export function waitOfflineReady(page, timeout = 15_000) {
  return page.waitForFunction(() => document.getElementById('offline-status')?.textContent.includes('已檢查應用資源完整'), null, { timeout });
}

export function openPanel(page, id) {
  return page.locator(`#${id}`).evaluate(el => { el.open = true; });
}

export function readLibrary(page) {
  return page.evaluate(async () => (await (await import('/storage.js')).readLibrary()).data);
}

export function readLibrarySnapshot(page) {
  return page.evaluate(async () => await (await import('/storage.js')).readLibrary());
}

export function readMediaKeys(page) {
  return page.evaluate(async () => await (await import('/storage.js')).readMediaKeys());
}

export function readMediaDigestSnapshot(page) {
  return page.evaluate(async () => {
    const store = await import('/storage.js'), library = await store.readLibrary(), media = [];
    for (const id of (await store.readMediaKeys()).sort()) {
      const blob = await store.readMedia(id);
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map(v => v.toString(16).padStart(2, '0')).join('');
      media.push({ id, bytes: blob.size, type: blob.type, hash });
    }
    return { library, media, hrefs: ['reference-download', 'take-download', 'output-download'].map(id => document.getElementById(id).getAttribute('href')) };
  });
}

export async function verifyFileDigest(filePath, expected, label = filePath) {
  const bytes = await readFile(filePath);
  const expectedHash = expected.hash ?? expected.sha256;
  assert(bytes.length === expected.bytes, `真正下載與頁內 Blob 長度不同：${label}`);
  assert(createHash('sha256').update(bytes).digest('hex') === expectedHash, `真正下載與頁內 Blob 完整指紋不同：${label}`);
  return bytes;
}

export async function saveAndVerifyDownload(page, locator, targetPath, expected, label) {
  const pending = page.waitForEvent('download');
  await locator.click();
  const download = await pending;
  const finalPath = typeof targetPath === 'function' ? targetPath(download) : targetPath;
  await download.saveAs(finalPath);
  if (expected) await verifyFileDigest(finalPath, expected, label || finalPath);
  return { download, path: finalPath };
}

export async function blockCamera(context, message, { removeMediaDevices = false } = {}) {
  // context init 會先於實際來源執行，about:blank 缺少媒體 API 時不能製造額外例外。
  await context.addInitScript(({ message, removeMediaDevices }) => {
    window.confirm = () => true;
    if (removeMediaDevices) Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    else if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new Error(message); };
  }, { message, removeMediaDevices });
}

export async function setField(page, id, value) {
  await page.locator(`#${id}`).fill(value);
  await page.locator(`#${id}`).dispatchEvent('change');
  await waitIdle(page);
}

export async function openComparisonPair(page, referencePath, selfPath, { end = '15', existingMode = false } = {}) {
  if (existingMode) await page.locator('#existing-mode').click();
  await page.locator('#reference-file').setInputFiles(referencePath);
  await waitIdle(page);
  // 新選片預設全長；比較案例明確切為 15 秒，保留既有媒體護欄與測試範圍。
  if (end !== null) await page.locator('#end').fill(end);
  await page.locator('#self-file').setInputFiles(selfPath);
  await waitIdle(page);
}

export async function bumpTitleInOtherTab(context, origin, videoId, title, { close = true } = {}) {
  const other = await context.newPage();
  await other.goto(origin);
  await other.evaluate(async ({ videoId, title }) => {
    const store = await import('/storage.js');
    const saved = await store.readLibrary();
    saved.data.videos.find(v => v.id === videoId).title = title;
    await store.writeLibrary(saved.data, saved.revision);
  }, { videoId, title });
  if (close) await other.close();
  return other;
}

export async function withIdbPutFault(page, { storeName, mode, cancelId, errorMessage }, fn) {
  // 用真實 IDBObjectStore.prototype.put 注入配額拒絕、交易中止或交易內取消，並在 finally 還原。
  await page.evaluate(({ storeName, mode, cancelId, errorMessage }) => {
    window.__danceNativePut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === storeName && mode === 'quota') throw new DOMException(errorMessage, 'QuotaExceededError');
      const request = window.__danceNativePut.apply(this, args);
      if (this.name === storeName) {
        if (mode === 'abort') this.transaction.abort();
        else if (mode === 'cancel') queueMicrotask(() => document.getElementById(cancelId).click());
      }
      return request;
    };
  }, { storeName, mode, cancelId, errorMessage });
  try {
    return await fn();
  } finally {
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = window.__danceNativePut;
    });
  }
}
