/* 檔案用途：本機片段分析與可停止的獨立節拍器。所在層：Web 控制器。主要關聯：tempo.js、tempo-worklet.js、metronome.html。 */
import { estimateTempo, tapTempo } from './tempo.js';
import { normalizeBpm, planMetronomeWindow, drainDueVisualBeats, updateTapSamples, createMetronomeLifecycle } from './metronome-engine.js';
/** @template {HTMLElement} T @param {string} id @returns {T} */
const element = id => /** @type {T} */ (document.getElementById(id));
const bpmInput = /** @type {HTMLInputElement} */ (element('bpm'));
const slider = /** @type {HTMLInputElement} */ (element('tempo-slider'));
const meter = /** @type {HTMLSelectElement} */ (element('meter'));
const volume = /** @type {HTMLInputElement} */ (element('volume'));
const source = /** @type {HTMLVideoElement} */ (element('source'));
const analyze = /** @type {HTMLButtonElement} */ (element('analyze'));
const toggle = /** @type {HTMLButtonElement} */ (element('toggle'));
const progress = /** @type {HTMLProgressElement} */ (element('analysis-progress'));
/** @type {AudioContext | undefined} */ let audio;
/** @type {AudioWorkletNode | undefined} */ let capture;
/** @type {MediaElementAudioSourceNode | undefined} */ let mediaSource;
/** @type {string | undefined} */ let sourceUrl;
const lifecycle = createMetronomeLifecycle();
let bpm = 120;
let nextBeat = 0, beat = 0, ticker = 0, animation = 0, deadline = 0, startedAt = 0;
/** @type {number[]} */ let taps = [];
/** @type {{at:number, beat:number}[]} */ let visual = [];
/** @type {Set<OscillatorNode>} */ const tones = new Set();
const say = (id, message) => { element(id).textContent = message; };
function drawDots() {
  element('beat-dots').replaceChildren(...Array.from({ length: Number(meter.value) }, () => document.createElement('span')));
}
drawDots();
/** @param {number} value */
function setTempo(value) {
  const nextBpm = normalizeBpm(value);
  if (nextBpm === null) { say('play-status', '請輸入 20–300 BPM。'); return false; }
  bpm = nextBpm; bpmInput.value = slider.value = String(bpm);
  // 換速度重新起拍，避免上一個速度已預排的聲音繼續混入。
  if (lifecycle.snapshot().playing) { stop(); void start(); }
  return true;
}
async function context() {
  if (!audio || audio.state === 'closed') audio = new AudioContext();
  await audio.resume(); return audio;
}
function stop(message = '已停止。') {
  lifecycle.stopPlay(); clearInterval(ticker); cancelAnimationFrame(animation); visual = [];
  for (const tone of tones) { try { tone.stop(); } catch { /* 已播放完仍可停止整個節拍器。 */ } tone.disconnect(); } tones.clear();
  toggle.textContent = '開始節拍器'; toggle.setAttribute('aria-pressed', 'false');
  element('pulse').textContent = '—'; for (const dot of element('beat-dots').children) dot.classList.remove('current');
  say('play-status', message);
}
async function start() {
  const snap = lifecycle.snapshot();
  if (snap.starting || snap.playing) return;
  if (!setTempo(Number(bpmInput.value))) return;
  cancelAnalysis(); const token = lifecycle.beginPlay();
  if (token === null) return;
  try {
    const ctx = await context();
    if (document.hidden || !lifecycle.activatePlay(token)) return;
    beat = 0; nextBeat = ctx.currentTime + 0.05;
    toggle.textContent = '停止節拍器'; toggle.setAttribute('aria-pressed', 'true'); say('play-status', `播放中：${bpm} BPM，${meter.value} 拍循環。`);
    const schedule = () => {
      const plan = planMetronomeWindow({ nowSec: ctx.currentTime, nextBeatSec: nextBeat, beat, bpm, beatsPerBar: Number(meter.value) });
      // 背景或主執行緒卡住時不能補打一串過期拍點；音訊時鐘才是排程基準。
      if (ctx.state !== 'running' || plan.stalled) { stop('播放中斷，請重新開始。'); return; }
      for (const item of plan.events) {
        const tone = ctx.createOscillator(), gain = ctx.createGain();
        tone.frequency.value = item.accent ? 1000 : 660;
        const level = Number(volume.value) / 100 * 0.2;
        gain.gain.setValueAtTime(0, item.at); gain.gain.linearRampToValueAtTime(level, item.at + 0.004); gain.gain.linearRampToValueAtTime(0, item.at + 0.045);
        tone.connect(gain).connect(ctx.destination); tones.add(tone);
        tone.onended = () => { tones.delete(tone); tone.disconnect(); gain.disconnect(); };
        tone.start(item.at); tone.stop(item.at + 0.05); visual.push({ at: item.at, beat: item.beat });
      }
      nextBeat = plan.nextBeatSec; beat = plan.beat;
    };
    const paint = () => {
      const drained = drainDueVisualBeats(visual, ctx.currentTime);
      visual = drained.pending;
      for (const item of drained.due) {
        element('pulse').textContent = String(item.beat);
        for (const [i, dot] of [...element('beat-dots').children].entries()) dot.classList.toggle('current', i === item.beat - 1);
      }
      if (lifecycle.snapshot().playing) animation = requestAnimationFrame(paint);
    };
    schedule(); if (lifecycle.snapshot().playing) { ticker = window.setInterval(schedule, 25); paint(); }
  } catch { if (token === lifecycle.snapshot().playGeneration) stop('無法播放提示音，請確認瀏覽器允許聲音後重試。'); }
}
function tap() {
  taps = updateTapSamples(taps, performance.now());
  const result = tapTempo(taps); if (result) setTempo(result);
  say('tap-status', result ? `${taps.length} 次點拍：約 ${result} BPM。` : `已點 ${taps.length} 次，請保持節奏繼續。`);
}
bpmInput.addEventListener('change', () => setTempo(Number(bpmInput.value)));
slider.addEventListener('input', () => setTempo(Number(slider.value)));
for (const [id, update] of /** @type {[string, (n:number)=>number][]} */ ([['slower', n => Math.max(20, n - 1)], ['faster', n => Math.min(300, n + 1)], ['half', n => n / 2], ['double', n => n * 2]])) element(id).addEventListener('click', () => setTempo(update(bpm)));
element('tap').addEventListener('click', tap);
element('reset-taps').addEventListener('click', () => { taps = []; say('tap-status', '已重設，跟著每一拍點至少 3 次。'); });
toggle.addEventListener('click', () => { const snap = lifecycle.snapshot(); if (snap.playing || snap.starting) stop(); else void start(); });
meter.addEventListener('change', () => { drawDots(); if (lifecycle.snapshot().playing) { stop(); void start(); } });
document.addEventListener('keydown', event => {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLAnchorElement || event.target === source) return;
  if (event.code === 'Space' && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); toggle.click(); }
  if (event.key.toLowerCase() === 't') { event.preventDefault(); tap(); }
});
function cancelAnalysis(message = '已取消分析，可重新選擇位置。') {
  const { wasStarting, wasAnalyzing } = lifecycle.cancelAnalysis();
  if (wasStarting) { source.pause(); say('analysis-status', message); }
  if (wasAnalyzing) { capture?.port.postMessage('cancel'); source.pause(); say('analysis-status', message); }
  clearInterval(deadline); progress.hidden = true; element('cancel-analysis').hidden = true; analyze.disabled = !sourceUrl || source.readyState < 1;
}
function result({ id, values }) {
  // 取消後舊訊息可能晚到，不能覆蓋使用者剛開始的新片段。
  if (!lifecycle.acceptAnalysisResult(id)) return;
  source.pause(); clearInterval(deadline); progress.hidden = true; element('cancel-analysis').hidden = true; analyze.disabled = false;
  const tempo = estimateTempo(values);
  if (!tempo) { say('analysis-status', '這段沒有找到穩定數拍。請選數拍較清楚的位置重試，或播放原聲跟著點拍。'); return; }
  say('analysis-status', `已分析 ${(values.length / 100).toFixed(1)} 秒；${tempo.confidence}。`);
  say('result-text', `建議速度：約 ${tempo.bpm} BPM`); element('result').hidden = false;
  element('candidates').replaceChildren(...[tempo.bpm, ...tempo.candidates].map(value => {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = `使用 ${value} BPM`;
    button.addEventListener('click', () => { setTempo(value); say('play-status', `已套用 ${value} BPM，可開始節拍器或用半速／倍速校正。`); }); return button;
  }));
}
element('source-file').addEventListener('change', event => {
  cancelAnalysis(); stop(); source.pause(); element('result').hidden = true;
  if (sourceUrl) URL.revokeObjectURL(sourceUrl); sourceUrl = undefined;
  const file = /** @type {HTMLInputElement} */ (event.target).files?.[0];
  source.removeAttribute('src'); source.load(); source.hidden = !file; analyze.disabled = true;
  if (!file) return;
  sourceUrl = URL.createObjectURL(file); source.src = sourceUrl;
  say('analysis-status', '正在開啟本機檔案；載入後請拖到數拍清楚的位置。');
});
source.addEventListener('loadedmetadata', () => { analyze.disabled = false; say('analysis-status', '可先播放找到清楚數拍的位置，再按分析。'); });
source.addEventListener('error', () => { cancelAnalysis(); analyze.disabled = true; say('analysis-status', '瀏覽器無法讀取這個格式。請改選可播放的音訊／影片，或手動點拍。'); });
source.addEventListener('play', () => { if (audio) void audio.resume().catch(() => say('analysis-status', '聲音啟動失敗，請暫停再播放。')); });
source.addEventListener('ended', () => { if (lifecycle.snapshot().analyzing) capture?.port.postMessage('stop'); });
// 暫停、拖動、變速會破壞取樣時間，不能繼續把片段拼成貌似準確的 BPM。
for (const name of /** @type {const} */ (['seeking', 'ratechange'])) source.addEventListener(name, () => {
  // 片尾重播與回原速也會送原生事件；只消耗當次初始化預期的那一個，不放過使用者改段。
  const value = name === 'seeking' ? source.currentTime : source.playbackRate;
  if (lifecycle.consumeOwnSourceChange(name, value)) return;
  const snap = lifecycle.snapshot();
  if (snap.analysisStarting || snap.analyzing) cancelAnalysis('位置或速度已改變，請重新分析。');
});
source.addEventListener('pause', () => { const snap = lifecycle.snapshot(); if ((snap.analysisStarting || snap.analyzing) && !source.ended) cancelAnalysis('播放已暫停，請重新分析。'); });
analyze.addEventListener('click', async () => {
  const current = lifecycle.snapshot();
  if (current.analysisStarting || current.analyzing) return;
  stop(); cancelAnalysis(); const token = lifecycle.beginAnalysis();
  if (token === null) return;
  analyze.disabled = true; element('cancel-analysis').hidden = false; element('result').hidden = true;
  try {
    const ctx = await context();
    if (!capture) {
      await ctx.audioWorklet.addModule('/tempo-worklet.js');
      if (token !== lifecycle.snapshot().analysisGeneration || document.hidden) return;
      capture = new AudioWorkletNode(ctx, 'tempo-envelope');
      mediaSource = ctx.createMediaElementSource(source); mediaSource.connect(capture).connect(ctx.destination);
      capture.port.onmessage = event => result(event.data);
    }
    if (token !== lifecycle.snapshot().analysisGeneration || document.hidden) return;
    const seekToStart = source.ended, resetRate = source.playbackRate !== 1;
    lifecycle.armOwnSourceChanges(token, { seek: seekToStart, rate: resetRate });
    if (seekToStart) source.currentTime = 0;
    if (resetRate) source.playbackRate = 1;
    await source.play();
    if (token !== lifecycle.snapshot().analysisGeneration) return;
    if (document.hidden) { source.pause(); return; }
    if (!lifecycle.activateAnalysis(token)) return;
    startedAt = performance.now(); capture.port.postMessage({ type: 'start', id: token });
    progress.value = 0; progress.hidden = false; say('analysis-status', '正在聽目前片段，最多 20 秒；請保持播放，可隨時取消。');
    deadline = window.setInterval(() => { const elapsed = (performance.now() - startedAt) / 1000; progress.value = elapsed; if (elapsed > 28) cancelAnalysis('播放或取樣中斷，請換一段重試。'); }, 100);
  } catch { if (token !== lifecycle.snapshot().analysisGeneration) return; cancelAnalysis(); say('analysis-status', '無法分析這個檔案的聲音，請確認可正常播放，或跟著原聲點拍。'); }
});
element('cancel-analysis').addEventListener('click', () => cancelAnalysis());
function leave() { stop('已暫停；回到頁面後可重新開始。'); cancelAnalysis(); source.pause(); void audio?.suspend(); }
document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
window.addEventListener('pagehide', event => { leave(); if (event.persisted) return; if (sourceUrl) URL.revokeObjectURL(sourceUrl); capture?.disconnect(); mediaSource?.disconnect(); void audio?.close(); });
