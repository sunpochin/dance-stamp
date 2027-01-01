/* 檔案用途：本機片段分析與可停止的獨立 Salsa／Son Clave 節拍器。所在層：Web 控制器。主要關聯：beats.js、tempo.js、tempo-worklet.js、metronome.html。 */
import { SON_CLAVE_SLOTS, claveHitsForPattern, salsaBeatMeta, scheduleClaveHit } from './beats.js';
import { estimateTempo, tapTempo } from './tempo.js';
import { resolveMetronomeShortcut } from './metronome-shortcuts.js';
import { mountDevFeedback } from './dev-feedback.js';
/** @template {HTMLElement} T @param {string} id @returns {T} */
const element = id => /** @type {T} */ (document.getElementById(id));
const bpmInput = /** @type {HTMLInputElement} */ (element('bpm'));
const slider = /** @type {HTMLInputElement} */ (element('tempo-slider'));
const meter = /** @type {HTMLSelectElement} */ (element('meter'));
const volume = /** @type {HTMLInputElement} */ (element('volume'));
const claveOnlyInput = /** @type {HTMLInputElement} */ (element('clave-only'));
const source = /** @type {HTMLVideoElement} */ (element('source'));
const analyze = /** @type {HTMLButtonElement} */ (element('analyze'));
const toggle = /** @type {HTMLButtonElement} */ (element('toggle'));
const progress = /** @type {HTMLProgressElement} */ (element('analysis-progress'));
/** @type {AudioContext | undefined} */ let audio;
/** @type {AudioWorkletNode | undefined} */ let capture;
/** @type {MediaElementAudioSourceNode | undefined} */ let mediaSource;
/** @type {string | undefined} */ let sourceUrl;
let bpm = 120, running = false, starting = false, analyzing = false, analysisStarting = false, generation = 0;
/** @type {import('./beats.js').SalsaAccentStyle} */ let accentMode = 'standard';
/** @type {import('./beats.js').ClavePattern} */ let clavePattern = 'none';
/** @type {{generation:number, seek:boolean, rate:boolean} | undefined} */ let ownSourceChanges;
let nextBeat = 0, beat = 0, ticker = 0, animation = 0, deadline = 0, startedAt = 0, playGeneration = 0;
/** @type {number[]} */ let taps = [];
/** @type {{at:number, beat:number}[]} */ let visual = [];
/** @type {{at:number, slot:number}[]} */ let claveVisual = [];
/** @type {Set<OscillatorNode>} */ const tones = new Set();
/** @type {Set<() => void>} */ const claveStops = new Set();
const say = (id, message) => { element(id).textContent = message; };
const accentButtons = [...element('accent-mode').querySelectorAll('button')];
const claveButtons = [...element('clave-pattern').querySelectorAll('button')];
function syncRhythmControls() {
  for (const button of accentButtons) button.setAttribute('aria-pressed', String(button.dataset.accentMode === accentMode));
  for (const button of claveButtons) button.setAttribute('aria-pressed', String(button.dataset.clavePattern === clavePattern));
  const hasClave = clavePattern !== 'none';
  claveOnlyInput.disabled = !hasClave;
  if (!hasClave) claveOnlyInput.checked = false;
  const meterCount = Number(meter.value);
  const styleText = accentMode === 'on1' ? 'Salsa On1（重拍 1・5，休止 (4)・(8)）'
    : accentMode === 'on2' ? 'Salsa On2（重拍 2・6，休止 (4)・(8)）'
      : `標準 ${meterCount} 拍循環`;
  const claveText = hasClave
    ? `；疊加 ${clavePattern} Son Clave（${claveHitsForPattern(clavePattern).map(hit => hit.label).join('・')}）${claveOnlyInput.checked ? '（僅 Clave）' : ''}`
    : '';
  say('rhythm-status', `${styleText}${claveText}。`);
}
function drawDots() {
  const count = Number(meter.value);
  say('beat-dots-legend', accentMode === 'on1' ? 'Salsa On1 八拍燈號（休止拍 4 與 8）' : accentMode === 'on2' ? 'Salsa On2 八拍燈號（休止拍 4 與 8）' : `${count} 拍視覺燈號`);
  element('beat-dots').replaceChildren(...Array.from({ length: count }, (_, index) => {
    const meta = salsaBeatMeta(index + 1, accentMode, count);
    // 以語意清單項目搭配 sr-only 讀屏文字取代在通用 span 上掛 aria-label。
    const dot = document.createElement('li');
    const visible = document.createElement('span');
    visible.setAttribute('aria-hidden', 'true');
    visible.textContent = meta.label;
    const spoken = document.createElement('span');
    spoken.className = 'sr-only';
    spoken.textContent = meta.ariaLabel;
    dot.dataset.beat = String(meta.beat);
    dot.dataset.role = meta.role;
    dot.dataset.rest = String(meta.isRest);
    dot.dataset.accent = String(meta.isAccent);
    if (meta.isRest) dot.classList.add('rest');
    dot.append(visible, spoken);
    return dot;
  }));
}
function drawClaveGrid() {
  const panel = element('clave-panel');
  const container = element('clave-grid');
  if (clavePattern === 'none') {
    panel.hidden = true;
    container.replaceChildren();
    return;
  }
  const hits = new Set(SON_CLAVE_SLOTS[clavePattern]);
  panel.hidden = false;
  say('clave-panel-legend', `${clavePattern} Son Clave 兩小節八分音符槽位`);
  container.replaceChildren(...Array.from({ length: 16 }, (_, slot) => {
    const beatNum = Math.floor(slot / 2) + 1;
    const upbeat = slot % 2 === 1;
    const label = upbeat ? '&' : String(beatNum);
    const isHit = hits.has(slot);
    const isRestSlot = accentMode !== 'standard' && (beatNum === 4 || beatNum === 8) && !upbeat;
    const cell = document.createElement('li');
    const visible = document.createElement('span');
    visible.setAttribute('aria-hidden', 'true');
    visible.textContent = isHit ? `${label}●` : isRestSlot ? `(${beatNum})` : label;
    const spoken = document.createElement('span');
    spoken.className = 'sr-only';
    spoken.textContent = `第 ${beatNum} 拍${upbeat ? '後半拍' : '正拍'}${isRestSlot ? '（休止拍）' : ''}${isHit ? '（Clave 擊打）' : ''}`;
    cell.dataset.slot = String(slot);
    cell.dataset.hit = String(isHit);
    if (isHit) cell.classList.add('hit');
    cell.append(visible, spoken);
    return cell;
  }));
}
function refreshRhythmUi() {
  syncRhythmControls();
  drawDots();
  drawClaveGrid();
  if (running) { stop(); void start(); }
}
/** @param {string | undefined} next */
function setAccentMode(next) {
  if (next !== 'standard' && next !== 'on1' && next !== 'on2') return;
  accentMode = next;
  // On1／On2 專屬於八拍循環；使用者主動切換時同步改為 8 拍避免拍位錯亂。
  if (accentMode !== 'standard' && meter.value !== '8') meter.value = '8';
  refreshRhythmUi();
}
/** @param {string | undefined} next */
function setClavePattern(next) {
  if (next !== 'none' && next !== '2-3' && next !== '3-2') return;
  clavePattern = next;
  // Son Clave 跨兩小節八拍，選用時自動對齊 8 拍循環並預設補上 On1 燈號標示（保留已選的 On2）。
  if (clavePattern !== 'none') {
    if (meter.value !== '8') meter.value = '8';
    if (accentMode === 'standard') accentMode = 'on1';
  }
  refreshRhythmUi();
}
refreshRhythmUi();
/** @param {number} value */
function setTempo(value) {
  if (!Number.isFinite(value) || value < 20 || value > 300) { say('play-status', '請輸入 20–300 BPM。'); return false; }
  bpm = Math.round(value * 10) / 10; bpmInput.value = slider.value = String(bpm);
  // 換速度重新起拍，避免上一個速度已預排的聲音繼續混入。
  if (running) { stop(); void start(); }
  return true;
}
async function context() {
  if (!audio || audio.state === 'closed') audio = new AudioContext();
  await audio.resume(); return audio;
}
function stop(message = '已停止。') {
  playGeneration++; running = false; starting = false; clearInterval(ticker); cancelAnimationFrame(animation); visual = []; claveVisual = [];
  for (const tone of tones) { try { tone.stop(); } catch { /* 已播放完仍可停止整個節拍器。 */ } tone.disconnect(); } tones.clear();
  for (const stopClave of claveStops) stopClave(); claveStops.clear();
  toggle.textContent = '開始節拍器'; toggle.setAttribute('aria-pressed', 'false');
  element('pulse').textContent = '—';
  for (const dot of element('beat-dots').children) { dot.classList.remove('current'); dot.removeAttribute('aria-current'); }
  for (const cell of element('clave-grid').children) cell.classList.remove('current');
  say('play-status', message);
}
async function start() {
  if (starting || running) return;
  if (!setTempo(Number(bpmInput.value))) return;
  cancelAnalysis(); starting = true; const token = ++playGeneration;
  try {
    const ctx = await context();
    if (token !== playGeneration || !starting || document.hidden) return;
    running = true; starting = false; beat = 0; nextBeat = ctx.currentTime + 0.05;
    toggle.textContent = '停止節拍器'; toggle.setAttribute('aria-pressed', 'true');
    const modeLabel = clavePattern !== 'none' ? `，${clavePattern} Son Clave` : accentMode !== 'standard' ? `，Salsa ${accentMode.toUpperCase()}` : '';
    say('play-status', `播放中：${bpm} BPM，${meter.value} 拍循環${modeLabel}。`);
    const schedule = () => {
      // 背景或主執行緒卡住時不能補打一串過期拍點；音訊時鐘才是排程基準。
      if (ctx.state !== 'running' || ctx.currentTime - nextBeat > 0.15) { stop('播放中斷，請重新開始。'); return; }
      while (nextBeat < ctx.currentTime + 0.1) {
        const meterCount = Number(meter.value);
        const meta = salsaBeatMeta(beat + 1, accentMode, meterCount);
        const baseLevel = Number(volume.value) / 100 * 0.2;
        if (!(clavePattern !== 'none' && claveOnlyInput.checked)) {
          const tone = ctx.createOscillator(), gain = ctx.createGain();
          const isStrong = meta.role === 'break' || meta.role === 'accent';
          tone.frequency.value = isStrong ? (meta.beat === 1 || meta.beat === 2 ? 1000 : 880) : meta.role === 'rest' ? 440 : 660;
          const level = baseLevel * (isStrong ? 1 : meta.role === 'rest' ? 0.32 : 0.72);
          gain.gain.setValueAtTime(0, nextBeat); gain.gain.linearRampToValueAtTime(level, nextBeat + 0.004); gain.gain.linearRampToValueAtTime(0, nextBeat + 0.045);
          tone.connect(gain).connect(ctx.destination); tones.add(tone);
          tone.onended = () => { tones.delete(tone); tone.disconnect(); gain.disconnect(); };
          tone.start(nextBeat); tone.stop(nextBeat + 0.05);
        }
        visual.push({ at: nextBeat, beat: meta.beat });
        if (clavePattern !== 'none' && meterCount === 8) {
          const hits = SON_CLAVE_SLOTS[clavePattern];
          const beatSeconds = 60 / bpm;
          // 在同一拍內同步檢查正拍與後半拍（&）槽位，避免另開容易漂移的第二條計時器。
          for (const offset of [0, 1]) {
            const slot = beat * 2 + offset;
            const at = nextBeat + offset * (beatSeconds / 2);
            claveVisual.push({ at, slot });
            if (hits.includes(slot)) {
              const stopClave = scheduleClaveHit(ctx, at, { level: baseLevel * 0.9, accent: slot === hits[0] });
              claveStops.add(stopClave);
              // 依預計結束時間稍後卸除停止句柄，長時間播放不累積已完成的函式。
              const cleanupDelay = Math.max(80, Math.round((at - ctx.currentTime + 0.12) * 1000));
              window.setTimeout(() => claveStops.delete(stopClave), cleanupDelay);
            }
          }
        }
        nextBeat += 60 / bpm; beat = (beat + 1) % meterCount;
      }
    };
    const paint = () => {
      while (visual.length && visual[0].at <= ctx.currentTime) {
        const item = visual.shift(); if (!item) break;
        const meta = salsaBeatMeta(item.beat, accentMode, Number(meter.value));
        element('pulse').textContent = meta.label;
        for (const [i, dot] of [...element('beat-dots').children].entries()) {
          const activeDot = i === item.beat - 1;
          dot.classList.toggle('current', activeDot);
          if (activeDot) dot.setAttribute('aria-current', 'step');
          else dot.removeAttribute('aria-current');
        }
      }
      while (claveVisual.length && claveVisual[0].at <= ctx.currentTime) {
        const item = claveVisual.shift(); if (!item) break;
        for (const [i, cell] of [...element('clave-grid').children].entries()) cell.classList.toggle('current', i === item.slot);
      }
      if (running) animation = requestAnimationFrame(paint);
    };
    schedule(); if (running) { ticker = window.setInterval(schedule, 25); paint(); }
  } catch { if (token === playGeneration) stop('無法播放提示音，請確認瀏覽器允許聲音後重試。'); }
}
function tap() {
  const now = performance.now(); if (now - (taps.at(-1) ?? 0) > 3000) taps = [];
  taps.push(now); taps = taps.slice(-9);
  const result = tapTempo(taps); if (result) setTempo(result);
  say('tap-status', result ? `${taps.length} 次點拍：約 ${result} BPM。` : `已點 ${taps.length} 次，請保持節奏繼續。`);
}
bpmInput.addEventListener('change', () => setTempo(Number(bpmInput.value)));
slider.addEventListener('input', () => setTempo(Number(slider.value)));
for (const [id, update] of /** @type {[string, (n:number)=>number][]} */ ([['slower', n => Math.max(20, n - 1)], ['faster', n => Math.min(300, n + 1)], ['half', n => n / 2], ['double', n => n * 2]])) element(id).addEventListener('click', () => setTempo(update(bpm)));
for (const button of accentButtons) button.addEventListener('click', () => setAccentMode(button.dataset.accentMode));
for (const button of claveButtons) button.addEventListener('click', () => setClavePattern(button.dataset.clavePattern));
claveOnlyInput.addEventListener('change', () => refreshRhythmUi());
element('tap').addEventListener('click', tap);
element('reset-taps').addEventListener('click', () => { taps = []; say('tap-status', '已重設，跟著每一拍點至少 3 次。'); });
toggle.addEventListener('click', () => { if (running || starting) stop(); else void start(); });
meter.addEventListener('change', () => {
  // 切離 8 拍循環時停用專屬 8 拍的 Salsa 重拍與 Clave，避免畫面與聲音錯位。
  if (meter.value !== '8') { accentMode = 'standard'; clavePattern = 'none'; claveOnlyInput.checked = false; }
  refreshRhythmUi();
});
document.addEventListener('keydown', event => {
  if (document.querySelector('dialog[open]')) return;
  const action = resolveMetronomeShortcut(event);
  if (!action) return;
  event.preventDefault();
  if (action.type === 'toggle') toggle.click();
  else if (action.type === 'tap') tap();
  else if (action.type === 'adjustBpm') {
    // 觸頂（300）或觸底（20）速度未變時不可重呼叫 setTempo，否則播放中會無故 stop/start 重設拍點相位。
    const nextBpm = Math.max(20, Math.min(300, Math.round((bpm + action.delta) * 10) / 10));
    if (nextBpm === bpm) {
      if (!running && !starting) say('play-status', `目前速度：${bpm} BPM。`);
      return;
    }
    if (setTempo(nextBpm) && !running && !starting) say('play-status', `目前速度：${bpm} BPM。`);
  }
});
function cancelAnalysis(message = '已取消分析，可重新選擇位置。') {
  generation++; ownSourceChanges = undefined;
  if (analysisStarting) { source.pause(); say('analysis-status', message); }
  analysisStarting = false;
  if (analyzing) { analyzing = false; capture?.port.postMessage('cancel'); source.pause(); say('analysis-status', message); }
  clearInterval(deadline); progress.hidden = true; element('cancel-analysis').hidden = true; analyze.disabled = !sourceUrl || source.readyState < 1;
}
function result({ id, values }) {
  // 取消後舊訊息可能晚到，不能覆蓋使用者剛開始的新片段。
  if (id !== generation || !analyzing) return;
  analyzing = false; source.pause(); clearInterval(deadline); progress.hidden = true; element('cancel-analysis').hidden = true; analyze.disabled = false;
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
source.addEventListener('ended', () => { if (analyzing) capture?.port.postMessage('stop'); });
// 暫停、拖動、變速會破壞取樣時間，不能繼續把片段拼成貌似準確的 BPM。
for (const name of ['seeking', 'ratechange']) source.addEventListener(name, () => {
  // 片尾重播與回原速也會送原生事件；只消耗當次初始化預期的那一個，不放過使用者改段。
  const own = ownSourceChanges?.generation === generation ? ownSourceChanges : undefined;
  if (name === 'seeking' && own?.seek && source.currentTime === 0) { own.seek = false; return; }
  if (name === 'ratechange' && own?.rate && source.playbackRate === 1) { own.rate = false; return; }
  if (analysisStarting || analyzing) cancelAnalysis('位置或速度已改變，請重新分析。');
});
source.addEventListener('pause', () => { if ((analysisStarting || analyzing) && !source.ended) cancelAnalysis('播放已暫停，請重新分析。'); });
analyze.addEventListener('click', async () => {
  if (analysisStarting || analyzing) return;
  stop(); cancelAnalysis(); analysisStarting = true; analyze.disabled = true; element('cancel-analysis').hidden = false; element('result').hidden = true;
  const token = generation;
  try {
    const ctx = await context();
    if (!capture) {
      await ctx.audioWorklet.addModule('/tempo-worklet.js');
      if (token !== generation || document.hidden) return;
      capture = new AudioWorkletNode(ctx, 'tempo-envelope');
      mediaSource = ctx.createMediaElementSource(source); mediaSource.connect(capture).connect(ctx.destination);
      capture.port.onmessage = event => result(event.data);
    }
    if (token !== generation || document.hidden) return;
    ownSourceChanges = { generation: token, seek: source.ended, rate: source.playbackRate !== 1 };
    if (ownSourceChanges.seek) source.currentTime = 0;
    if (ownSourceChanges.rate) source.playbackRate = 1;
    await source.play();
    if (token !== generation) return;
    if (document.hidden) { source.pause(); return; }
    analysisStarting = false; analyzing = true; startedAt = performance.now(); capture.port.postMessage({ type: 'start', id: token });
    progress.value = 0; progress.hidden = false; say('analysis-status', '正在聽目前片段，最多 20 秒；請保持播放，可隨時取消。');
    deadline = window.setInterval(() => { const elapsed = (performance.now() - startedAt) / 1000; progress.value = elapsed; if (elapsed > 28) cancelAnalysis('播放或取樣中斷，請換一段重試。'); }, 100);
  } catch { if (token !== generation) return; cancelAnalysis(); say('analysis-status', '無法分析這個檔案的聲音，請確認可正常播放，或跟著原聲點拍。'); }
});
element('cancel-analysis').addEventListener('click', () => cancelAnalysis());
function leave() { stop('已暫停；回到頁面後可重新開始。'); cancelAnalysis(); source.pause(); void audio?.suspend(); }
document.addEventListener('visibilitychange', () => { if (document.hidden) leave(); });
window.addEventListener('pagehide', event => { leave(); if (event.persisted) return; if (sourceUrl) URL.revokeObjectURL(sourceUrl); capture?.disconnect(); mediaSource?.disconnect(); void audio?.close(); });
mountDevFeedback({
  getState: () => ({
    screen: 'metronome',
    uiMode: 'standalone-metronome',
    stage: analyzing ? 'analyzing' : running ? 'playing' : 'idle',
    audioPath: 'web-audio-synth',
    busy: analyzing || analysisStarting || starting,
    storageUnconfirmed: false,
    playback: {
      referenceLoaded: !!sourceUrl,
      selfLoaded: false,
      outputReady: false,
      referencePaused: source.paused,
      selfPaused: true,
      looping: false,
      referenceTimeSec: sourceUrl ? source.currentTime : null,
      referenceDurationSec: sourceUrl && Number.isFinite(source.duration) ? source.duration : null,
      rate: sourceUrl ? source.playbackRate : 1,
    },
    beatGrid: {
      configured: true,
      bpm,
      metronomeRunning: running,
      meter: Number(meter.value),
      accentMode,
      clavePattern,
      claveOnly: claveOnlyInput.checked,
    },
  }),
});
