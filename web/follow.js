/* 檔案用途：人物選框、身分連續性與可重播裁切路徑。所在層：純畫面邏輯。主要關聯：follow-ui.js、main.js、person-worker.js。 */
import { contain } from './timeline.js';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const MAX_FOLLOW_MS = 60_000;
/** @typedef {{x:number,y:number,width:number,height:number}} Box */
/** @typedef {Box & {time:number}} Sample */
/** @typedef {{start:number,end:number,samples:Sample[],held:number}} Track */

/** @param {number} start @param {number} end */
export function validateFollowRange(start, end) {
  const durationMs = (end - start) * 1000;
  // 允許 1ms 浮點往返容差，沿用既有 60 秒單側跟隨上限；框選與分析前即提早拒絕，避免浪費長片推論。
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_FOLLOW_MS + 1) {
    throw new Error('單側跟隨結果每次最多 60 秒，請縮短片段後重新框選。');
  }
  return durationMs;
}
/** @param {number} soundTime @param {number} videoTime @param {number} trackStart @param {number} durationSec */
export function followAudioSchedule(soundTime, videoTime, trackStart, durationSec) {
  const offset = Math.max(0, videoTime - trackStart);
  if (!Number.isFinite(soundTime) || !Number.isFinite(offset) || offset >= durationSec) return null;
  // 若 playing 回呼時影片已前進超過 100ms，繼續以 offset 略過會無聲丟棄開頭原音並掩蓋覆蓋率缺口，改直接拒絕。
  if (offset > 0.1) throw new Error('音訊與畫面偏移超過 100ms，未完成跟隨影片。');
  // 預留 10ms 原生音訊排程前置，並減去 100ms 容差內影片已前進的位移，保持起播對齊。
  const scheduleAt = soundTime + 0.01;
  return { scheduleAt, offset, audioStart: scheduleAt - offset };
}

/** @param {Box} box @returns {Box} */
export function validBox(box) {
  if (!Object.values(box).every(Number.isFinite) || box.width < 0.02 || box.height < 0.02) throw new Error('請框住完整身體，選框不能太小。');
  const width = clamp(box.width, 0.02, 1), height = clamp(box.height, 0.02, 1);
  return { x: clamp(box.x, 0, 1 - width), y: clamp(box.y, 0, 1 - height), width, height };
}
/** @param {Box} a @param {Box} b */
export function overlap(a, b) {
  const intersection = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return intersection / (a.width * a.height + b.width * b.height - intersection);
}
/** @param {Box[]} people @param {Box} previous */
export function matchPerson(people, previous) {
  const ranked = people.map(box => {
    const distance = Math.hypot(box.x + box.width / 2 - previous.x - previous.width / 2, box.y + box.height / 2 - previous.y - previous.height / 2);
    const ratio = box.height / previous.height;
    return { box, score: overlap(box, previous) - distance, distance, ratio };
  }).filter(item => item.distance < Math.max(0.12, previous.height * 0.45) && item.ratio > 0.5 && item.ratio < 2).sort((a, b) => b.score - a.score);
  // 多人交錯時寧可要求重選；單純挑最高分會把鏡中影像或旁人當成原目標。
  if (!ranked.length || ranked[0].score < 0.05 || ranked[1] && ranked[0].score - ranked[1].score < 0.08) return null;
  return ranked[0].box;
}
/** @param {Box} selection @param {Box} first @param {Box} person */
export function followBox(selection, first, person) {
  const scale = clamp(person.height / first.height, 0.5, 2);
  const width = Math.min(1, selection.width * scale), height = Math.min(1, selection.height * scale);
  return validBox({ x: person.x + person.width / 2 + (selection.x + selection.width / 2 - first.x - first.width / 2) * scale - width / 2,
    y: person.y + person.height / 2 + (selection.y + selection.height / 2 - first.y - first.height / 2) * scale - height / 2, width, height });
}
/** @param {Track} track @param {number} time @returns {Box} */
export function cropAt(track, time) {
  const samples = track.samples;
  let lo = 0, hi = samples.length - 1;
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (samples[mid].time < time) lo = mid + 1; else hi = mid; }
  const a = samples[Math.max(0, lo - 1)], b = samples[lo], fraction = clamp((time - a.time) / (b.time - a.time || 1), 0, 1);
  return validBox({ x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction, width: a.width + (b.width - a.width) * fraction, height: a.height + (b.height - a.height) * fraction });
}
/** @param {Sample[]} samples */
export function smoothTrack(samples) {
  // 離線先算路徑，使用前後相同權重平滑，避免只用上一格造成追蹤持續落後。
  return samples.map((sample, index) => {
    const nearby = samples.slice(Math.max(0, index - 1), index + 2);
    const mean = key => nearby.reduce((sum, item) => sum + item[key], 0) / nearby.length;
    return { time: sample.time, ...validBox({ x: mean('x'), y: mean('y'), width: mean('width'), height: mean('height') }) };
  });
}
/** @param {number} width @param {number} height @param {number} time @param {Track | null} track */
export function frameCrop(width, height, time, track) {
  const box = track ? cropAt(track, time) : { x: 0, y: 0, width: 1, height: 1 };
  return { x: box.x * width, y: box.y * height, width: box.width * width, height: box.height * height };
}
/** @param {HTMLVideoElement} video @param {Track | null} track */
export function sourceCrop(video, track) {
  // 單側既有影片入口保留；無跟隨時仍不讀 currentTime。
  const time = track ? video.currentTime : 0;
  return frameCrop(video.videoWidth, video.videoHeight, time, track);
}
/** @param {HTMLVideoElement} video @param {Track} track */
export function followSize(video, track) {
  const first = track.samples[0], width = first.width * video.videoWidth, height = first.height * video.videoHeight;
  // 保留選框比例與原始細節，長邊最多 1280；偶數尺寸避免原生 H.264 編碼拒絕奇數邊長。
  const scale = Math.min(1, 1280 / Math.max(width, height));
  return { width: Math.max(2, Math.round(width * scale / 2) * 2), height: Math.max(2, Math.round(height * scale / 2) * 2) };
}
/** @param {CanvasRenderingContext2D} context @param {HTMLVideoElement} video @param {Track} track @param {boolean} mirror */
export function drawFollow(context, video, track, mirror) {
  const { width, height } = context.canvas, crop = sourceCrop(video, track), rect = contain(crop.width, crop.height, width, height);
  context.fillStyle = '#080c0e'; context.fillRect(0, 0, width, height); context.save();
  try {
    // 鏡像在人物裁切之後，選中的人不會因左右翻轉而換成另一個位置。
    context.translate(mirror ? width : 0, 0); context.scale(mirror ? -1 : 1, 1);
    context.drawImage(video, crop.x, crop.y, crop.width, crop.height, rect.x, rect.y, rect.width, rect.height);
  } finally { context.restore(); }
}
