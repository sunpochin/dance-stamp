/* 檔案用途：在隔離瀏覽器頁實測 seek+EfficientDet 與 VideoSampleSink+PoseLandmarker 效能差異。所在層：scripts/qa/ai-mve。主要關聯：mve2-page.html、run-mve2-benchmark.ts。 */
import {
  Input, BlobSource, ALL_FORMATS, VideoSampleSink, AudioSampleSink,
  Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource,
  Quality, canEncodeVideo, canEncodeAudio,
} from '/mediabunny.mjs';

const logEl = document.getElementById('log');
const log = msg => { if (logEl) logEl.textContent = String(msg); };

function buildTimestamps(startSec, endSec, hz) {
  const count = Math.ceil((endSec - startSec) * hz);
  const safeEnd = Math.max(startSec, endSec - 0.02);
  const out = [];
  for (let i = 0; i <= count; i++) out.push(Math.min(safeEnd, startSec + i / hz));
  return out;
}

function summarizeSeries(values) {
  if (!values.length) return { count: 0, totalMs: 0, meanMs: null, p50Ms: null, p95Ms: null };
  const sorted = [...values].sort((a, b) => a - b);
  const totalMs = values.reduce((a, b) => a + b, 0);
  const at = p => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))];
  return {
    count: values.length,
    totalMs: Number(totalMs.toFixed(2)),
    meanMs: Number((totalMs / values.length).toFixed(3)),
    p50Ms: Number(at(0.5).toFixed(3)),
    p95Ms: Number(at(0.95).toFixed(3)),
  };
}

function boxFromLandmarks(landmarks) {
  if (!landmarks?.length) return null;
  let minX = 1, minY = 1, maxX = 0, maxY = 0, visible = 0;
  for (const lm of landmarks) {
    if ((lm.visibility ?? 1) < 0.3) continue;
    if (lm.x < minX) minX = lm.x;
    if (lm.y < minY) minY = lm.y;
    if (lm.x > maxX) maxX = lm.x;
    if (lm.y > maxY) maxY = lm.y;
    visible++;
  }
  if (visible < 6 || maxX <= minX || maxY <= minY) return null;
  // 留白讓雙手舉高與腳尖轉身都不易被裁切，對齊產品全身取景要求。
  const padX = Math.max(0.04, (maxX - minX) * 0.15);
  const padY = Math.max(0.04, (maxY - minY) * 0.12);
  const x = Math.max(0, minX - padX);
  const y = Math.max(0, minY - padY);
  const right = Math.min(1, maxX + padX);
  const bottom = Math.min(1, maxY + padY);
  // 用雙肩中點到雙腳踝中點作為高度尺度，供後續疊影自動縮放對齊評估穩定度。
  const ls = landmarks[11], rs = landmarks[12], la = landmarks[27], ra = landmarks[28];
  let bodySpan = null;
  if (ls && rs && la && ra && Math.min(ls.visibility ?? 1, rs.visibility ?? 1, la.visibility ?? 1, ra.visibility ?? 1) >= 0.3) {
    const sy = (ls.y + rs.y) / 2;
    const ay = (la.y + ra.y) / 2;
    bodySpan = Math.abs(ay - sy);
  }
  return { box: { x, y, width: right - x, height: bottom - y }, bodySpan };
}

function computeStability(boxes, bodySpans) {
  let jitterSum = 0, jitterCount = 0;
  for (let i = 1; i < boxes.length; i++) {
    const a = boxes[i - 1], b = boxes[i];
    if (!a || !b) continue;
    const cxA = a.x + a.width / 2, cyA = a.y + a.height / 2;
    const cxB = b.x + b.width / 2, cyB = b.y + b.height / 2;
    jitterSum += Math.hypot(cxB - cxA, cyB - cyA);
    jitterCount++;
  }
  const validSpans = bodySpans.filter(v => Number.isFinite(v) && v > 0);
  let bodySpanCv = null;
  if (validSpans.length >= 2) {
    const mean = validSpans.reduce((a, b) => a + b, 0) / validSpans.length;
    const variance = validSpans.reduce((a, b) => a + (b - mean) ** 2, 0) / validSpans.length;
    bodySpanCv = Number((Math.sqrt(variance) / mean).toFixed(4));
  }
  return {
    meanCenterJitter: jitterCount ? Number((jitterSum / jitterCount).toFixed(5)) : null,
    bodySpanCv,
  };
}

async function fetchVideoBlob() {
  const res = await fetch('/fixture.video', { cache: 'no-store' });
  if (!res.ok) throw new Error(`無法讀取測試影片：${res.status}`);
  return res.blob();
}

async function createDetector(kind, delegate) {
  const Vision = globalThis.Vision;
  const simd = await Vision.FilesetResolver.isSimdSupported();
  const prefix = simd ? '/vision-simd' : '/vision-wasm';
  const wasmFileset = { wasmLoaderPath: `${prefix}.js`, wasmBinaryPath: `${prefix}.wasm` };
  if (kind === 'efficientdet') {
    return {
      simd,
      instance: await Vision.ObjectDetector.createFromOptions(wasmFileset, {
        baseOptions: { modelAssetPath: '/efficientdet.tflite', delegate },
        runningMode: 'IMAGE',
        categoryAllowlist: ['person'],
        scoreThreshold: 0.35,
        maxResults: 12,
      }),
    };
  }
  return {
    simd,
    instance: await Vision.PoseLandmarker.createFromOptions(wasmFileset, {
      baseOptions: { modelAssetPath: '/pose-landmarker.task', delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
      outputSegmentationMasks: false,
    }),
  };
}

function drawSquarePadded(ctx, size, source, sw, sh) {
  const scale = Math.min(size / sw, size / sh);
  const dw = Math.round(sw * scale);
  const dh = Math.round(sh * scale);
  const dx = Math.floor((size - dw) / 2);
  const dy = Math.floor((size - dh) / 2);
  ctx.fillStyle = '#ccc';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(source, 0, 0, sw, sh, dx, dy, dw, dh);
  return { dx, dy, dw, dh };
}

function waitVideoEvent(video, eventName, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    // page.evaluate 不套用 page.setDefaultTimeout，需自行逾時避免影片卡死無限等待。
    const timer = setTimeout(() => done(new Error(`video ${eventName} timeout (${timeoutMs}ms)`)), timeoutMs);
    const done = (err) => {
      clearTimeout(timer);
      video.removeEventListener(eventName, ok);
      video.removeEventListener('error', fail);
      err ? reject(err) : resolve();
    };
    const ok = () => done(null);
    const fail = () => done(new Error(`video ${eventName} error`));
    video.addEventListener(eventName, ok, { once: true });
    video.addEventListener('error', fail, { once: true });
  });
}

async function runBaselineSeekEfficientDet(blob, startSec, endSec, hz) {
  const totalBegan = performance.now();
  const initBegan = performance.now();
  const { simd, instance: detector } = await createDetector('efficientdet', 'CPU');
  const video = /** @type {HTMLVideoElement} */ (document.getElementById('probe-video'));
  const url = URL.createObjectURL(blob);
  const decodeSamples = [], inferSamples = [], boxes = [], sampledBoxes = [];
  let timestamps = [];
  let detectedFrames = 0;
  let initMs = 0;

  try {
    video.src = url;
    video.load();
    await waitVideoEvent(video, 'loadeddata');
    initMs = performance.now() - initBegan;

    const duration = Math.min(endSec, video.duration);
    timestamps = buildTimestamps(startSec, duration, hz);
    const canvas = new OffscreenCanvas(640, 640);
    const ctx = canvas.getContext('2d', { willReadFrequently: false });

    for (let i = 0; i < timestamps.length; i++) {
      const t = timestamps[i];
      const dBegan = performance.now();
      if (Math.abs(video.currentTime - t) >= 0.001) {
        const p = waitVideoEvent(video, 'seeked');
        video.currentTime = t;
        await p;
      }
      const pad = drawSquarePadded(ctx, 640, video, video.videoWidth, video.videoHeight);
      const bitmap = canvas.transferToImageBitmap();
      decodeSamples.push(performance.now() - dBegan);

      const iBegan = performance.now();
      let res;
      try {
        res = detector.detect(bitmap);
      } finally {
        bitmap.close();
      }
      inferSamples.push(performance.now() - iBegan);

      const first = res.detections?.find(d => d.boundingBox)?.boundingBox;
      let normBox = null;
      if (first) {
        detectedFrames++;
        normBox = {
          x: Math.max(0, Math.min(1, (first.originX - pad.dx) / pad.dw)),
          y: Math.max(0, Math.min(1, (first.originY - pad.dy) / pad.dh)),
          width: Math.max(0, Math.min(1, first.width / pad.dw)),
          height: Math.max(0, Math.min(1, first.height / pad.dh)),
        };
      }
      boxes.push(normBox);
      if (i % (hz * 10) === 0) sampledBoxes.push({ timeSec: t, box: normBox });
    }
  } finally {
    detector.close();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }

  const totalAnalysisMs = performance.now() - totalBegan;
  return {
    mode: 'baseline-seek-efficientdet',
    delegate: 'CPU',
    simd,
    framesProcessed: timestamps.length,
    detectedFrames,
    detectionRate: Number((detectedFrames / Math.max(1, timestamps.length)).toFixed(4)),
    initMs: Number(initMs.toFixed(2)),
    decode: summarizeSeries(decodeSamples),
    infer: summarizeSeries(inferSamples),
    totalAnalysisMs: Number(totalAnalysisMs.toFixed(2)),
    framesPerSecond: Number((timestamps.length / (totalAnalysisMs / 1000)).toFixed(2)),
    stability: computeStability(boxes, []),
    sampledBoxes,
  };
}

async function runMediabunnyAnalysis(blob, mode, kind, delegate, startSec, endSec, hz) {
  const totalBegan = performance.now();
  const initBegan = performance.now();
  const { simd, instance } = await createDetector(kind, delegate);
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  let iterator;
  let initMs = 0;
  const decodeSamples = [], inferSamples = [], boxes = [], bodySpans = [], sampledBoxes = [];
  let detectedFrames = 0, lastPoseTsMs = -1;

  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw new Error('Mediabunny 無法解碼此影片軌');
    const duration = Math.min(endSec, await track.computeDuration());
    const sw = await track.getDisplayWidth();
    const sh = await track.getDisplayHeight();
    const timestamps = buildTimestamps(startSec, duration, hz);

    // 控制最大長邊為 640，減少無謂像素拷貝，並兼顧對齊公平性。
    const scale = Math.min(1, 640 / Math.max(sw, sh));
    const dw = Math.max(2, Math.round((sw * scale) / 2) * 2);
    const dh = Math.max(2, Math.round((sh * scale) / 2) * 2);
    const canvas = kind === 'efficientdet' ? new OffscreenCanvas(640, 640) : new OffscreenCanvas(dw, dh);
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    initMs = performance.now() - initBegan;

    const sink = new VideoSampleSink(track);
    iterator = sink.samplesAtTimestamps(timestamps);

    for (let i = 0; i < timestamps.length; i++) {
      const t = timestamps[i];
      const dBegan = performance.now();
      const { value: sample, done } = await iterator.next();
      if (done) break;
      let pad;
      try {
        if (!sample) {
          decodeSamples.push(performance.now() - dBegan);
          boxes.push(null);
          continue;
        }
        if (kind === 'efficientdet') {
          const size = 640;
          const s = Math.min(size / sw, size / sh);
          const pw = Math.round(sw * s), ph = Math.round(sh * s);
          const dx = Math.floor((size - pw) / 2), dy = Math.floor((size - ph) / 2);
          ctx.fillStyle = '#ccc';
          ctx.fillRect(0, 0, size, size);
          sample.draw(ctx, dx, dy, pw, ph);
          pad = { dx, dy, dw: pw, dh: ph };
        } else {
          sample.draw(ctx, 0, 0, dw, dh);
        }
      } finally {
        sample?.close();
      }
      decodeSamples.push(performance.now() - dBegan);

      const iBegan = performance.now();
      let normBox = null;
      if (kind === 'efficientdet') {
        const bitmap = canvas.transferToImageBitmap();
        let res;
        try { res = instance.detect(bitmap); } finally { bitmap.close(); }
        const first = res.detections?.find(d => d.boundingBox)?.boundingBox;
        if (first) {
          detectedFrames++;
          normBox = {
            x: Math.max(0, Math.min(1, (first.originX - pad.dx) / pad.dw)),
            y: Math.max(0, Math.min(1, (first.originY - pad.dy) / pad.dh)),
            width: Math.max(0, Math.min(1, first.width / pad.dw)),
            height: Math.max(0, Math.min(1, first.height / pad.dh)),
          };
        }
      } else {
        // PoseLandmarker VIDEO 模式要求時間戳嚴格遞增。
        const tsMs = Math.max(lastPoseTsMs + 1, Math.round(t * 1000));
        lastPoseTsMs = tsMs;
        const res = instance.detectForVideo(canvas, tsMs);
        const extracted = boxFromLandmarks(res.landmarks?.[0]);
        if (extracted) {
          detectedFrames++;
          normBox = extracted.box;
          if (extracted.bodySpan !== null) bodySpans.push(extracted.bodySpan);
        }
      }
      inferSamples.push(performance.now() - iBegan);
      boxes.push(normBox);
      if (i % (hz * 10) === 0) sampledBoxes.push({ timeSec: t, box: normBox });
    }
  } finally {
    await iterator?.return?.();
    instance.close();
    input.dispose();
  }

  const totalAnalysisMs = performance.now() - totalBegan;
  return {
    mode,
    delegate,
    simd,
    framesProcessed: decodeSamples.length,
    detectedFrames,
    detectionRate: Number((detectedFrames / Math.max(1, decodeSamples.length)).toFixed(4)),
    initMs: Number(initMs.toFixed(2)),
    decode: summarizeSeries(decodeSamples),
    infer: summarizeSeries(inferSamples),
    totalAnalysisMs: Number(totalAnalysisMs.toFixed(2)),
    framesPerSecond: Number((decodeSamples.length / (totalAnalysisMs / 1000)).toFixed(2)),
    stability: computeStability(boxes, bodySpans),
    sampledBoxes,
  };
}

async function runMediabunnyExport10s(blob) {
  const seconds = 10, fps = 30;
  const totalBegan = performance.now();
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  let output, videoIter, audioIter;
  let finalized = false;
  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack || !await videoTrack.canDecode()) throw new Error('無法解碼影片');
    const duration = await videoTrack.computeDuration();
    const exportSec = Math.min(seconds, Math.floor(duration * 10) / 10);
    const frameCount = Math.floor(exportSec * fps);
    const outW = 480, outH = 640;

    const videoQuality = new Quality({ bitrate: 3e6 });
    const audioQuality = new Quality({ bitrate: 128e3 });
    const avcOk = await canEncodeVideo('avc', { width: outW, height: outH, frameRate: fps, quality: videoQuality });
    if (!avcOk) throw new Error(`編碼能力不足：avc=${avcOk}`);

    const audioTrack = await input.getPrimaryAudioTrack();
    let pcm = null, sourceSampleRate = null;
    if (audioTrack && await audioTrack.canDecode()) {
      audioIter = new AudioSampleSink(audioTrack).samples(0, exportSec);
      let plane = null, pcmFrames = 0;
      while (true) {
        const { value: sample, done } = await audioIter.next();
        if (done) break;
        try {
          // 保留原片取樣率（例如 44.1 kHz 或 48 kHz），避免把非 48 kHz 樣本硬寫入 48 kHz 緩衝造成變調與間隙。
          if (!sourceSampleRate) {
            if (!Number.isFinite(sample.sampleRate) || sample.sampleRate <= 0) {
              throw new Error(`不支援的來源音訊取樣率：${sample.sampleRate}`);
            }
            const aacOk = await canEncodeAudio('aac', { numberOfChannels: 1, sampleRate: sample.sampleRate, quality: audioQuality });
            if (!aacOk) throw new Error(`不支援以來源取樣率編碼 AAC：${sample.sampleRate} Hz`);
            sourceSampleRate = sample.sampleRate;
            pcmFrames = Math.round(exportSec * sourceSampleRate);
            pcm = new AudioBuffer({ numberOfChannels: 1, length: pcmFrames, sampleRate: sourceSampleRate });
            plane = pcm.getChannelData(0);
          } else if (sample.sampleRate !== sourceSampleRate) {
            throw new Error(`音訊片段取樣率中途變更（${sourceSampleRate} -> ${sample.sampleRate}），拒絕寫入錯位音訊`);
          }
          const start = Math.round(sample.timestamp * sourceSampleRate);
          const from = Math.max(0, -start), to = Math.min(sample.numberOfFrames, pcmFrames - start);
          if (to > from && plane) {
            const part = new Float32Array(to - from);
            sample.copyTo(part, { planeIndex: 0, format: 'f32-planar', frameOffset: from, frameCount: part.length });
            plane.set(part, start + from);
          }
        } finally { sample.close(); }
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW; canvas.height = outH;
    const ctx = canvas.getContext('2d', { alpha: false });
    output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const videoSource = new CanvasSource(canvas, { codec: 'avc', quality: videoQuality });
    output.addVideoTrack(videoSource, { frameRate: fps });
    let audioSource = null;
    if (pcm) {
      audioSource = new AudioBufferSource({ codec: 'aac', quality: audioQuality }, { startTimestamp: 0 });
      output.addAudioTrack(audioSource);
    }
    await output.start();

    const timestamps = Array.from({ length: frameCount }, (_, i) => i / fps);
    videoIter = new VideoSampleSink(videoTrack).samplesAtTimestamps(timestamps);

    await Promise.all([
      (async () => {
        for (let i = 0; i < timestamps.length; i++) {
          const t = timestamps[i];
          const { value: sample, done } = await videoIter.next();
          if (done || !sample) break;
          try {
            ctx.fillStyle = '#080c0e';
            ctx.fillRect(0, 0, outW, outH);
            // 模擬單側人物裁切框（取中央 50% 寬度、90% 高度），避免奇數座標問題。
            const sx = Math.round(sample.displayWidth * 0.25);
            const sy = Math.round(sample.displayHeight * 0.05);
            const sw = Math.round(sample.displayWidth * 0.5);
            const sh = Math.round(sample.displayHeight * 0.9);
            sample.draw(ctx, sx, sy, sw, sh, 0, 0, outW, outH);
            await videoSource.add(t, 1 / fps);
          } finally { sample.close(); }
        }
        videoSource.close();
      })(),
      (async () => {
        if (audioSource && pcm) {
          await audioSource.add(pcm);
          audioSource.close();
        }
      })(),
    ]);
    await output.finalize();
    finalized = true;
    const bytes = output.target.buffer?.byteLength ?? 0;
    const totalExportMs = performance.now() - totalBegan;
    return {
      mode: 'mediabunny-export-10s',
      exportSec,
      framesEncoded: frameCount,
      outputBytes: bytes,
      hasAudio: Boolean(pcm),
      audioSampleRate: sourceSampleRate,
      totalExportMs: Number(totalExportMs.toFixed(2)),
      realtimeSpeedup: Number(((exportSec * 1000) / totalExportMs).toFixed(2)),
    };
  } finally {
    // 匯出未完成時主動 cancel，確保 Mediabunny 釋放內部編碼器資源。
    if (output && !finalized) await output.cancel().catch(() => {});
    await videoIter?.return?.().catch(() => {});
    await audioIter?.return?.().catch(() => {});
    input.dispose();
  }
}

globalThis.__runMve2 = async ({ mode, startSec = 0, endSec = 60, hz = 8 }) => {
  log(`執行 ${mode} (${startSec}s - ${endSec}s @ ${hz}Hz)…`);
  const blob = await fetchVideoBlob();
  let result;
  if (mode === 'baseline-seek-efficientdet') {
    result = await runBaselineSeekEfficientDet(blob, startSec, endSec, hz);
  } else if (mode === 'mediabunny-efficientdet') {
    result = await runMediabunnyAnalysis(blob, mode, 'efficientdet', 'CPU', startSec, endSec, hz);
  } else if (mode === 'mediabunny-pose-cpu') {
    result = await runMediabunnyAnalysis(blob, mode, 'pose', 'CPU', startSec, endSec, hz);
  } else if (mode === 'mediabunny-pose-gpu') {
    result = await runMediabunnyAnalysis(blob, mode, 'pose', 'GPU', startSec, endSec, hz);
  } else if (mode === 'mediabunny-export-10s') {
    result = await runMediabunnyExport10s(blob);
  } else {
    throw new Error(`未知基準模式：${mode}`);
  }
  log(JSON.stringify(result, null, 2));
  return result;
};
