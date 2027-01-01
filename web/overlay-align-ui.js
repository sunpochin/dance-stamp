/* 檔案用途：重用本機 person-worker.js 單次啟動偵測疊影雙側人物框，並確保影格與 Worker 完整釋放。所在層：瀏覽器媒體轉接。主要關聯：person-worker.js、overlay-align.js、main.js。 */

/** @typedef {{x:number,y:number,width:number,height:number}} CropArea */
/** @typedef {{video:HTMLVideoElement,area:CropArea}} FrameTarget */

/**
 * 單次點擊只建立一個 Worker 依序分析老師與自己，減少一次 WASM 模型初始化成本；
 * 若遇到 SIMD 初始化失敗，沿用 person-worker.js 協定僅以乾淨冷 Worker 回退一次相容版。
 * @param {{reference:FrameTarget,self:FrameTarget}} targets
 * @param {AbortSignal} signal
 * @param {{createWorker?:()=>Worker,captureBitmap?:(video:HTMLVideoElement,area:CropArea)=>Promise<ImageBitmap>,timeoutMs?:number}} [deps]
 * @returns {Promise<{reference:import('./overlay-align').Box[],self:import('./overlay-align').Box[]}>}
 */
export async function detectOverlayPeople(targets, signal, deps = {}) {
  const createWorker = deps.createWorker ?? (() => new Worker('/person-worker.js'));
  const timeoutMs = deps.timeoutMs ?? 30_000;
  const captureBitmap = deps.captureBitmap ?? defaultCaptureBitmap;
  signal.throwIfAborted();

  let worker;
  let compatibility = false;
  const ensureWorker = () => {
    if (!worker) worker = createWorker();
    return worker;
  };
  const stopWorker = () => {
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
    worker = undefined;
  };

  /** @param {FrameTarget} target */
  const detectOne = async target => {
    signal.throwIfAborted();
    if (target.video.readyState < 2 || !target.video.videoWidth || !target.video.videoHeight) {
      throw new Error('影片畫面尚未就緒，請先定位到要對齊的畫面再試。');
    }
    const bitmap = await captureBitmap(target.video, target.area);
    if (signal.aborted) {
      bitmap.close();
      signal.throwIfAborted();
    }
    return /** @type {Promise<import('./overlay-align').Box[]>} */ (new Promise((resolve, reject) => {
      let settled = false;
      /** @param {unknown} error @param {import('./overlay-align').Box[]|null} boxes */
      const finish = (error, boxes) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (worker) { worker.onmessage = null; worker.onerror = null; }
        if (error) reject(error);
        else resolve(boxes ?? []);
      };
      const onAbort = () => finish(signal.reason ?? new DOMException('操作已停止', 'AbortError'), null);
      const timer = setTimeout(() => finish(new Error('人物分析逾時，請稍後重試或手動微調。'), null), timeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });

      const onError = () => finish(new Error('無法啟動本機人物分析，請確認應用資源完整。'), null);
      /** @param {MessageEvent} event */
      const onMessage = ({ data }) => {
        if (data?.retryCompatibility) {
          if (settled || signal.aborted || compatibility || !data.bitmap) {
            data?.bitmap?.close?.();
            finish(signal.aborted ? (signal.reason ?? new DOMException('操作已停止', 'AbortError')) : new Error('人物相容初始化失敗，已保留原本手動設定。'), null);
            return;
          }
          // 必須先終止半初始化的 SIMD Worker，再把同一張影格交給乾淨相容版 Worker，避免重複解碼與記憶體殘留。
          stopWorker();
          compatibility = true;
          try {
            const fallback = ensureWorker();
            fallback.onmessage = onMessage;
            fallback.onerror = onError;
            fallback.postMessage({ bitmap: data.bitmap, compatibility }, [data.bitmap]);
          } catch (error) {
            data.bitmap.close();
            finish(error, null);
          }
          return;
        }
        finish(data?.error ? new Error(data.error) : null, Array.isArray(data?.boxes) ? data.boxes : []);
      };

      try {
        const current = ensureWorker();
        current.onmessage = onMessage;
        current.onerror = onError;
        current.postMessage({ bitmap, compatibility }, [bitmap]);
      } catch (error) {
        bitmap.close();
        finish(error, null);
      }
    }));
  };

  try {
    const reference = await detectOne(targets.reference);
    const self = await detectOne(targets.self);
    signal.throwIfAborted();
    return { reference, self };
  } finally {
    // 無論成功、取消或錯誤都立即釋放 WASM Worker，避免閒置頁面常駐大型模型記憶體。
    stopWorker();
  }
}

/**
 * 依 drawLayer 實際裁切範圍擷取影格，並將長邊縮到 640 以配合現有 EfficientDet 模型與行動端記憶體。
 * @param {HTMLVideoElement} video
 * @param {CropArea} area
 */
async function defaultCaptureBitmap(video, area) {
  const sx = Math.max(0, Math.min(video.videoWidth, area.x));
  const sy = Math.max(0, Math.min(video.videoHeight, area.y));
  const sw = Math.max(0, Math.min(video.videoWidth - sx, area.width));
  const sh = Math.max(0, Math.min(video.videoHeight - sy, area.height));
  if (sw < 2 || sh < 2) throw new Error('裁切畫面過小，無法偵測人物。');
  const longest = Math.max(sw, sh);
  return createImageBitmap(video, sx, sy, sw, sh, {
    resizeWidth: Math.max(1, Math.round(640 * sw / longest)),
    resizeHeight: Math.max(1, Math.round(640 * sh / longest)),
  });
}
