/* 檔案用途：使用確定性合成 Salsa 波形產生帶音軌之測試影片，供自動對拍瀏覽器回歸使用；不含真人或版權音樂。所在層：測試素材工具。主要關聯：benchmark-audio-sync.ts、prepare-fixtures.ts、tests/browser/audio-sync.js。 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { degradeWithRoomAndVocals, shiftPcmByOffset, synthesizeSalsaTrack } from './benchmark-audio-sync.ts'

const dir = resolve(import.meta.dir, '../output/audio-sync')
mkdirSync(dir, { recursive: true })

function encodeMonoWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const dataBytes = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true)
  }
  return new Uint8Array(buffer)
}

function muxSyntheticMp4(wavPath: string, durationSec: number, colorHex: string, outPath: string) {
  const result = Bun.spawnSync(
    [
      'ffmpeg',
      '-hide_banner',
      '-loglevel',
      'error',
      '-n',
      '-f',
      'lavfi',
      '-i',
      `color=c=${colorHex}:s=320x180:r=30:d=${durationSec.toFixed(3)}`,
      '-i',
      wavPath,
      '-shortest',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-g',
      '30',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ar',
      '48000',
      '-ac',
      '1',
      '-movflags',
      '+faststart',
      outPath,
    ],
    { stdout: 'inherit', stderr: 'inherit' },
  )
  if (result.exitCode !== 0) {
    throw new Error(`無法建立自動對拍測片：${outPath}（需本機 FFmpeg 且目的檔尚未存在）`)
  }
}

const sampleRate = 48000
const workDir = mkdtempSync(join(tmpdir(), 'dance-audio-sync-fixtures-'))
try {
  const refTrack = synthesizeSalsaTrack({ durationSec: 10, bpm: 180, seed: 3101, sampleRate })
  const selfOffsetTrack = degradeWithRoomAndVocals(shiftPcmByOffset(refTrack, 1250, sampleRate), {
    seed: 3102,
    sampleRate,
    reverb: true,
    vocalCountingDb: 3,
    noiseSnrDb: 8,
  })
  const differentTrack = synthesizeSalsaTrack({
    durationSec: 10,
    bpm: 165,
    pattern: 'rock-straight',
    seed: 9901,
    sampleRate,
  })

  const specs = [
    { name: 'reference.mp4', pcm: refTrack, durationSec: 10, color: '0x142028' },
    { name: 'self-offset.mp4', pcm: selfOffsetTrack, durationSec: selfOffsetTrack.length / sampleRate, color: '0x1e2c24' },
    { name: 'self-different.mp4', pcm: differentTrack, durationSec: 10, color: '0x2a1d24' },
  ]
  for (const spec of specs) {
    const wavPath = join(workDir, `${spec.name}.wav`)
    writeFileSync(wavPath, encodeMonoWav(spec.pcm, sampleRate))
    muxSyntheticMp4(wavPath, spec.durationSec, spec.color, resolve(dir, spec.name))
  }
  console.log('已建立 output/audio-sync 自動對拍合成測片；不含真人或第三方音樂。')
} finally {
  rmSync(workDir, { recursive: true, force: true })
}
