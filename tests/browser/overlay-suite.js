/* 檔案用途：合併疊影混色／共同定位與兩層縮放／平移版面回歸。所在層：合成瀏覽器回歸。主要關聯：helpers.js、web/main.js、TECHNICAL.md 第 49 節。 */
import { resolve } from 'node:path';
import { assert, openPanel, setField, waitIdle } from './helpers.js';

const setInput = async (page, id, value) => {
  await page.locator(`#${id}`).fill(String(value));
  await page.locator(`#${id}`).dispatchEvent('input');
};
const sampleOverlayPixel = (page, x, y) => page.locator('#overlay-canvas').evaluate((c, [px, py]) => [...c.getContext('2d').getImageData(px, py, 1, 1).data].slice(0, 3), [x, y]);
const readLibraryText = page => page.evaluate(async () => JSON.stringify(await (await import('/storage.js')).readLibrary()));
async function assertNoOverflow(page, widths, height, message) {
  for (const width of widths) {
    await page.setViewportSize({ width, height });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), message);
  }
}

async function runOverlay(page, { media, origin }) {
  const signature = () => page.locator('#overlay-canvas').evaluate(c => {
    const pixels = c.getContext('2d').getImageData(0, 100, 900, 230).data;
    let sum = 0; for (let i = 0; i < pixels.length; i += 20) sum = (sum + pixels[i] * i) % 2147483647;
    return sum;
  });
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new Error('疊影測試禁止相機／麥克風'); }; window.confirm = () => true; });
  await page.goto(origin); await waitIdle(page);
  assert(await page.locator('#overlay-canvas').isHidden() && await page.locator('#overlay-play').isDisabled(), '缺片仍能播放疊影');
  await page.locator('#reference-file').setInputFiles(resolve(media, 'comparison/reference.mp4')); await waitIdle(page);
  // 新選片預設全長；此比較案例明確選 15 秒，保留原本的媒體護欄與測試範圍。
  await page.locator('#end').fill('15');
  assert(await page.locator('#overlay-canvas').isHidden(), '只有老師片仍顯示舊疊影');
  await page.locator('#self-file').setInputFiles(resolve(media, 'comparison/self-1.mp4')); await waitIdle(page);
  await setField(page, 'start', '12'); await setField(page, 'end', '15'); await setField(page, 'offset', '4');
  assert(await page.locator('#overlay-canvas').isVisible(), '兩片載入未顯示疊影');
  for (const teacher of [false, true]) for (const own of [false, true]) {
    await page.locator('#reference-mirror').setChecked(teacher); await waitIdle(page);
    await page.locator('#self-mirror').setChecked(own); await waitIdle(page);
    // 合成測片左紅右藍，先核對兩端，再用線性混色檢查半透明，避免把 CSS 外觀當像素證據。
    await setInput(page, 'overlay-opacity', 0); const ownPixel = await sampleOverlayPixel(page, 100, 480);
    await setInput(page, 'overlay-opacity', 100); const teacherPixel = await sampleOverlayPixel(page, 100, 480);
    for (const [rgb, mirrored] of [[ownPixel, own], [teacherPixel, teacher]]) {
      assert(rgb[mirrored ? 2 : 0] > 200 && rgb[mirrored ? 0 : 2] < 30, '疊影鏡像或 0/100% 圖層錯誤');
    }
    await setInput(page, 'overlay-opacity', 50); const mixed = await sampleOverlayPixel(page, 100, 480);
    assert(mixed.every((v, i) => Math.abs(v - (ownPixel[i] + teacherPixel[i]) / 2) < 3), '50% 未正確混色');
  }
  const before = await readLibraryText(page), oldSide = await page.locator('#canvas').evaluate(c => c.toDataURL());
  await setInput(page, 'overlay-opacity', 20); await setInput(page, 'overlay-opacity', 80);
  assert(await readLibraryText(page) === before && await page.locator('#canvas').evaluate(c => c.toDataURL()) === oldSide, '調透明度改了配方或左右輸出');
  await setInput(page, 'overlay-opacity', 50);
  const timing = [];
  for (const rate of [0.5, 0.75, 1]) {
    await page.locator('#rate').selectOption(String(rate)); await waitIdle(page);
    await setField(page, 'end', String(12 + rate * 3));
    await setField(page, 'scrub', '1.25');
    const times = await page.evaluate(() => ({ reference: document.getElementById('reference').currentTime, self: document.getElementById('self').currentTime }));
    assert(Math.abs(times.reference - (12 + rate * 1.25)) < 0.05 && Math.abs(times.self - 5.25) < 0.05, '共同定位未沿用比例與 offset');
    const first = await signature();
    await page.locator('#overlay-play').click();
    await page.waitForFunction(() => !document.getElementById('pause-comparison').hidden);
    assert(await page.locator('#overlay-opacity').isEnabled() && await page.locator('#pause-comparison').isEnabled(), '預覽時無法調透明度或暫停');
    await setInput(page, 'overlay-opacity', 40); await setInput(page, 'overlay-opacity', 50);
    await page.waitForTimeout(350);
    assert(await signature() !== first, '播放期間疊影像素未更新');
    await page.locator('#pause-comparison').click(); await waitIdle(page);
    const frozen = await signature(); await page.waitForTimeout(150);
    assert(await signature() === frozen && await page.locator('#reference').evaluate(v => v.paused) && await page.locator('#self').evaluate(v => v.paused), '一起暫停後畫面仍在變');
    timing.push({ rate, ...times });
  }
  await setField(page, 'offset', '-0.2'); await setField(page, 'scrub', '1');
  const negative = await page.evaluate(() => [document.getElementById('reference').currentTime, document.getElementById('self').currentTime]);
  assert(Math.abs(negative[0] - 13.2) < 0.05 && Math.abs(negative[1] - 1) < 0.05, '負偏移未沿用合法交集');
  await setField(page, 'offset', '1000');
  assert(await page.locator('#overlay-canvas').isHidden() && await page.locator('#overlay-play').isDisabled() && await page.locator('#play').isDisabled(), '無交集仍能播放比較');
  await setField(page, 'offset', '4');
  await page.locator('#overlay-play').click(); await page.waitForFunction(() => !document.getElementById('pause-comparison').hidden);
  await page.locator('#stop').click(); await waitIdle(page);
  assert(await page.locator('#overlay-play').isEnabled() && await page.locator('#pause-comparison').isHidden(), '停止後不能重試');
  // 真正下載舊有 VS，驗證額外畫布沒有取代錄製來源；長片品質仍由既有媒體矩陣驗收。
  await page.locator('#export').click();
  await page.waitForTimeout(800);
  assert(await page.locator('#overlay-opacity').isDisabled(), 'VS 合成時仍接受疊影操作');
  await waitIdle(page);
  assert((await page.locator('#status').textContent()).includes('已成檔'), '原有 VS 無法成檔');
  const pending = page.waitForEvent('download'); await page.locator('#output-download').click(); const download = await pending;
  const path = resolve(media, `playwright/overlay-vs.${download.suggestedFilename().split('.').pop()}`);
  await download.saveAs(path);
  const previous = await page.locator('#output-download').getAttribute('href');
  await assertNoOverflow(page, [320, 390, 768, 1440], 900, '疊影窄版水平溢出');
  await page.locator('#overlay-opacity').focus(); await page.keyboard.press('ArrowRight');
  assert(await page.locator('#overlay-opacity').inputValue() === '51', '透明度無法鍵盤操作');
  await page.locator('#reference-mirror').setChecked(false); await waitIdle(page);
  await page.locator('section[aria-labelledby="overlay-title"]').screenshot({ path: resolve(media, 'playwright/overlay-comparison.png') });
  await openPanel(page, 'camera-tools');
  await page.locator('#new-take').click(); await waitIdle(page);
  assert(await page.locator('#overlay-canvas').isHidden() && await page.locator('#overlay-play').isDisabled() && previous === await page.locator('#output-download').getAttribute('href'), '新 take 未清空疊影或破壞舊 VS');
  return { fourMirrorCombinations: true, alphaEndpointsAndMix: true, viewOnlySetting: true, timing, negativeOffset: true, invalidRange: true, playbackPauseStop: true, responsiveAndKeyboard: true, previousOutputPreserved: true, download: path };
}

async function runOverlayLayout(page, { media, origin }) {
  const red = rgb => rgb[0] > 200 && rgb[1] < 40 && rgb[2] < 40;
  const blue = rgb => rgb[2] > 200 && rgb[0] < 40 && rgb[1] < 40;
  const dark = rgb => rgb.every(v => v < 40);
  const white = rgb => rgb.every(v => v > 200);
  const fields = ['reference', 'self'].flatMap(side => ['scale', 'x', 'y'].map(axis => `overlay-${side}-${axis}`));
  const values = () => Promise.all(fields.map(id => page.locator(`#${id}`).inputValue()));
  const reset = () => page.locator('#overlay-layout-reset').click();
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new Error('位置測試禁止相機／麥克風'); }; window.confirm = () => true; });
  await page.goto(origin); await waitIdle(page);
  // 初始與只選老師時，六個滑桿都須已存在且可見；缺片停用要有可讀原因。
  const visibleControls = async () => { for (const id of fields) assert(await page.locator(`#${id}`).isVisible(), `${id} 在缺片時消失`); };
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 }); await visibleControls();
    assert(await page.locator('#overlay-reference-scale').isDisabled(), '缺片仍能調整');
    assert((await page.locator('#overlay-layout-status').textContent()).includes('先選好'), '缺片未說明為何停用');
    const layout = await page.locator('#overlay-layout').boundingBox(), preview = await page.locator('.overlay-preview').boundingBox();
    assert(width > 800 || layout.y < preview.y, '窄版初始滑桿排在預覽後面');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '初始控制超出畫面');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#reference-file').setInputFiles(resolve(media, 'comparison/reference.mp4')); await waitIdle(page);
  // 新選片預設全長；此比較案例明確選 15 秒，保留原本的媒體護欄與測試範圍。
  await page.locator('#end').fill('15');
  await visibleControls(); assert(await page.locator('#overlay-reference-scale').isDisabled(), '只有老師就開放調整');
  await page.locator('#self-file').setInputFiles(resolve(media, 'comparison/self-1.mp4')); await waitIdle(page);
  await visibleControls(); assert(await page.locator('#overlay-reference-scale').isEnabled(), '兩片就緒卻無法調整');
  assert((await page.locator('#overlay-layout-status').textContent()).includes('拖動下方'), '就緒後仍顯示缺片說明');
  await setField(page, 'start', '12'); await setField(page, 'end', '15'); await setField(page, 'offset', '4');
  assert(JSON.stringify(await values()) === JSON.stringify(['100', '0', '0', '100', '0', '0']), '初值不是原尺寸置中');
  const originalData = await readLibraryText(page), sideBefore = await page.locator('#canvas').evaluate(c => c.toDataURL());
  for (const side of ['reference', 'self']) {
    await reset();
    const other = side === 'reference' ? 'self' : 'reference';
    await setInput(page, 'overlay-opacity', side === 'reference' ? 100 : 0);
    await setInput(page, `overlay-${other}-x`, 200);
    await setInput(page, `overlay-${side}-scale`, 50);
    // 960×540 的半尺寸圖應在 x240..720、y135..405；下緣色條用來驗實際幾何位置。
    assert(red(await sampleOverlayPixel(page, 260, 380)) && dark(await sampleOverlayPixel(page, 100, 480)), `${side} 未從中心縮小`);
    await setInput(page, `overlay-${side}-x`, 25); await setInput(page, `overlay-${side}-y`, -25);
    assert(red(await sampleOverlayPixel(page, 500, 250)) && dark(await sampleOverlayPixel(page, 260, 250)), `${side} X／Y 位移不符`);
    const mirror = `${side}-mirror`; await page.locator(`#${mirror}`).setChecked(true); await waitIdle(page);
    assert(blue(await sampleOverlayPixel(page, 500, 250)) && dark(await sampleOverlayPixel(page, 260, 250)), `${side} 鏡像把平移方向反轉`);
    await setInput(page, `overlay-${side}-y`, 25);
    assert(blue(await sampleOverlayPixel(page, 500, 520)) && dark(await sampleOverlayPixel(page, 500, 250)), `${side} 向下移動不符`);
    await page.locator(`#${mirror}`).setChecked(false); await waitIdle(page);
    await setInput(page, `overlay-${side}-x`, 0); await setInput(page, `overlay-${side}-y`, 0); await setInput(page, `overlay-${side}-scale`, 200);
    // 來源第 360 格的 bit8 白條，2× 後落在 x720..828、y30..330，與原尺寸的空白區不同。
    assert(white(await sampleOverlayPixel(page, 800, 100)), `${side} 放大沒有保持中心座標`);
    await setInput(page, `overlay-${side}-scale`, 25);
    assert(red(await sampleOverlayPixel(page, 380, 325)) && dark(await sampleOverlayPixel(page, 260, 380)), `${side} 最小縮放未生效`);
    await setInput(page, `overlay-${side}-scale`, 400); await setInput(page, `overlay-${side}-x`, -200);
    await setInput(page, `overlay-${side}-x`, 200); await reset();
  }
  await setInput(page, 'overlay-reference-scale', 180); await setInput(page, 'overlay-reference-x', 12.5); await setInput(page, 'overlay-reference-y', -10);
  await setInput(page, 'overlay-self-scale', 80); await setInput(page, 'overlay-self-x', -5); await setInput(page, 'overlay-opacity', 35);
  const adjusted = await values();
  assert(await readLibraryText(page) !== '', '資料庫不可讀');
  // 鏡像本來就要保存 recipe；此處另取調整前後快照，空間滑桿則不能再產生寫入。
  const beforeViewChange = await readLibraryText(page); await setInput(page, 'overlay-reference-x', 13); await setInput(page, 'overlay-reference-x', 12.5);
  assert(await readLibraryText(page) === beforeViewChange && await page.locator('#canvas').evaluate(c => c.toDataURL()) === sideBefore, '空間調整改動資料或左右輸出');
  await setField(page, 'scrub', '1');
  assert(JSON.stringify(await values()) === JSON.stringify(adjusted), '共同定位重設空間設定');
  await page.locator('#overlay-play').click(); await page.waitForFunction(() => !document.getElementById('pause-comparison').hidden);
  assert(await page.locator('#overlay-reference-scale').isEnabled(), '共同播放無法調空間');
  await setInput(page, 'overlay-reference-x', 15); await page.locator('#pause-comparison').click(); await waitIdle(page);
  await setInput(page, 'overlay-reference-x', 12.5);
  await reset();
  assert(JSON.stringify(await values()) === JSON.stringify(['100', '0', '0', '100', '0', '0']) && await page.locator('#overlay-opacity').inputValue() === '35', '重設未回預設或改了透明度');
  await setInput(page, 'overlay-reference-scale', 160); await setInput(page, 'overlay-reference-x', 20);
  const preserved = await values(), teacher = await page.locator('#reference').getAttribute('src');
  await page.locator('#export').click(); await page.waitForTimeout(500);
  assert(await page.locator('#overlay-reference-scale').isDisabled(), '匯出期間仍接受空間調整');
  await waitIdle(page);
  assert((await page.locator('#status').textContent()).includes('已成檔') && JSON.stringify(await values()) === JSON.stringify(preserved), '匯出失敗或重設了觀看位置');
  const pending = page.waitForEvent('download'); await page.locator('#output-download').click(); const download = await pending;
  const path = resolve(media, `playwright/layout-vs.${download.suggestedFilename().split('.').pop()}`);
  await download.saveAs(path);
  await page.locator('#self-file').setInputFiles({ name: 'synthetic-invalid.mp4', mimeType: 'video/mp4', buffer: Buffer.from('synthetic-invalid-video') }); await waitIdle(page);
  assert(JSON.stringify(await values()) === JSON.stringify(preserved) && await page.locator('#reference').getAttribute('src') === teacher, '壞檔丟掉對齊或老師片');
  await page.locator('#self-file').setInputFiles([]); await waitIdle(page);
  assert(JSON.stringify(await values()) === JSON.stringify(preserved), '取消選片丟掉對齊');
  await page.locator('#self-file').setInputFiles(resolve(media, 'comparison/self-0.75.mp4')); await waitIdle(page);
  assert(JSON.stringify(await values()) === JSON.stringify(['100', '0', '0', '100', '0', '0']), '成功換片沿用舊對齊');
  await page.locator('#overlay-reference-x').focus(); await page.keyboard.press('ArrowRight');
  assert(await page.locator('#overlay-reference-x').inputValue() === '0.5', '位置無法鍵盤細調');
  await assertNoOverflow(page, [320, 390, 768, 1440], 1000, '大小／位置控制撐破窄版');
  await page.locator('section[aria-labelledby="overlay-title"]').screenshot({ path: resolve(media, 'playwright/overlay-layout.png') });
  return { bothLayers: true, centerScale: true, screenSpaceTranslation: true, mirrorDirection: true, rangeLimits: true, viewOnly: true, previewPause: true, resetKeepsOpacity: true, badFileAndCancelPreserve: true, newSourceResets: true, keyboardAndResponsive: true, originalDataReadable: Boolean(originalData), unmodifiedVSExport: path };
}

const modes = { overlay: runOverlay, layout: runOverlayLayout };

export default async function overlaySuite(page, options = {}) {
  const handler = modes[options.mode];
  assert(handler, `未知的疊影回歸模式：${options.mode}`);
  return handler(page, options);
}
