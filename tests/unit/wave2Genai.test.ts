/* 檔案用途：驗證 web/wave2-genai.js 的 Tier 0 接地筆記、幻覺與評分守衛、禁止雲端語音音訊轉標記、WebMCP 註冊／隔離與規則意圖解析。所在層：tests/unit。主要關聯：web/wave2-genai.js、#273。 */
import { describe, expect, test } from 'bun:test';
import {
  CLOUD_SPEECH_POLICY,
  MAX_LOCAL_AUDIO_BYTES,
  assertLocalAudioOnly,
  buildDeterministicNoteDrafts,
  createDanceToolRegistry,
  generateGroundedNoteDrafts,
  hasForbiddenScoringText,
  parseDanceIntent,
  probeWave2Capabilities,
  registerWebMcpTools,
  transcribeTeacherAudioToMarkers,
  validateGroundedDrafts,
} from '../../web/wave2-genai.js';

function makeSampleIr(startMs = 0) {
  return {
    durationMs: startMs + 16_000,
    hotspots: [
      {
        id: 'hotspot-1',
        kind: /** @type {const} */ ('limb_angle'),
        timeMs: startMs + 4200,
        windowStartMs: startMs + 3200,
        windowEndMs: startMs + 5200,
        magnitude: 28,
        unit: /** @type {const} */ ('deg'),
        bodyPart: /** @type {const} */ ('left_arm'),
        direction: '低於老師',
        summary: '左臂低於老師 28°',
      },
      {
        id: 'hotspot-2',
        kind: /** @type {const} */ ('center_height'),
        timeMs: startMs + 8700,
        windowStartMs: startMs + 7700,
        windowEndMs: startMs + 9700,
        magnitude: 12,
        unit: /** @type {const} */ ('%'),
        bodyPart: /** @type {const} */ ('center'),
        direction: '偏高',
        summary: '重心偏高 12%',
      },
      {
        id: 'hotspot-3',
        kind: /** @type {const} */ ('timing_lag'),
        timeMs: startMs + 11_750,
        windowStartMs: startMs + 10_750,
        windowEndMs: startMs + 12_750,
        magnitude: 200,
        unit: /** @type {const} */ ('ms'),
        bodyPart: /** @type {const} */ ('full_body'),
        direction: '晚於老師',
        summary: '起步晚於老師 200 ms',
      },
    ],
  };
}

describe('wave2-genai：接地筆記草稿與守衛', () => {
  test('Tier 0 確定性筆記在零起點、非零起點與空熱點皆通過守衛', () => {
    for (const startMs of [0, 5000]) {
      const ir = makeSampleIr(startMs);
      const drafts = buildDeterministicNoteDrafts(ir);
      expect(drafts).toHaveLength(3);
      const check = validateGroundedDrafts(drafts, ir, { requireAllHotspots: true });
      expect(check.ok).toBe(true);
      expect(check.violations).toEqual([]);
    }
    const empty = buildDeterministicNoteDrafts({ durationMs: 10_000, hotspots: [] });
    expect(empty).toEqual([]);
    expect(validateGroundedDrafts(empty, { durationMs: 10_000, hotspots: [] }, { requireAllHotspots: true }).ok).toBe(true);
  });

  test('評分守衛放行正常練舞時間詞並攔截全形、英文與分數變體', () => {
    expect(hasForbiddenScoringText('1分30秒進拍')).toBe(false);
    expect(hasForbiddenScoringText('1分30.5秒進拍')).toBe(false);
    expect(hasForbiddenScoringText('2026/9/10 練習 4分音符')).toBe(false);
    expect(hasForbiddenScoringText('練 2 分鐘 A-B 循環')).toBe(false);
    for (const bad of ['這段 85分', '８５分', 'scored 90', '9/10', 'A+', '這段：A+', '90 pts', '分數：90', '得分85', '85/100pts', 'grade B', '滿分']) {
      expect(hasForbiddenScoringText(bad)).toBe(true);
    }
  });

  test('守衛攔截非陣列、重複識別、無效速度、遺漏熱點、偽造數值單位、時間戳冒充量測與部位／方向矛盾', () => {
    const ir = makeSampleIr();
    expect(validateGroundedDrafts('not-array', ir).ok).toBe(false);
    const base = buildDeterministicNoteDrafts(ir);

    const tampered = [
      { ...base[0], id: 'dup', startMs: ir.hotspots[0].windowStartMs, endMs: ir.hotspots[0].windowStartMs + 10 },
      { ...base[1], id: 'dup', title: '', suggestedRate: 99 },
      { ...base[2], title: '這段 85分', note: '表現 85/100pts' },
    ];
    const check = validateGroundedDrafts(tampered, ir);
    expect(check.ok).toBe(false);
    expect(check.violations.length).toBeGreaterThanOrEqual(4);

    // 即使 hotspotId 與時間皆合法，錯置部位、相反方向或錯誤量測數值仍須攔截。
    const hallucinated = [{
      ...base[0],
      title: '右臂高於老師',
      note: '右臂高於老師 90°，延遲 800 ms',
    }];
    const hallucinatedCheck = validateGroundedDrafts(hallucinated, ir);
    expect(hallucinatedCheck.ok).toBe(false);
    expect(hallucinatedCheck.violations.some(v => v.includes('量測敘述'))).toBe(true);
    expect(hallucinatedCheck.violations.some(v => v.includes('錯置部位'))).toBe(true);
    expect(hallucinatedCheck.violations.some(v => v.includes('方向敘述'))).toBe(true);

    // 只有時間戳出現 28（如 00:28.0）卻未附單位實測值 28° 也不得通過。
    const timestampSpoof = [{
      ...base[0],
      title: '00:28.0 手部差異',
      note: '這段在 28 附近需要注意',
    }];
    expect(validateGroundedDrafts(timestampSpoof, ir).ok).toBe(false);

    // requireAllHotspots 擋掉 LLM 靜默漏寫熱點的情況。
    expect(validateGroundedDrafts([base[0]], ir, { requireAllHotspots: true }).ok).toBe(false);

    // 換詞（右手臂比老師高）或省略部位／方向的曖昧敘述，即使數值相符也必須被守衛攔截。
    const paraphrasedWrong = [{
      ...base[0],
      title: '右手臂調整',
      note: '右手臂比老師高 28°',
    }];
    const paraphrasedCheck = validateGroundedDrafts(paraphrasedWrong, ir);
    expect(paraphrasedCheck.ok).toBe(false);
    expect(paraphrasedCheck.violations.some(v => v.includes('錯置部位'))).toBe(true);
    expect(paraphrasedCheck.violations.some(v => v.includes('方向敘述'))).toBe(true);

    const vague = [{
      ...base[0],
      title: '動作差異',
      note: '這裡差距約 28°',
    }];
    const vagueCheck = validateGroundedDrafts(vague, ir);
    expect(vagueCheck.ok).toBe(false);
    expect(vagueCheck.violations.some(v => v.includes('未確認熱點部位'))).toBe(true);
    expect(vagueCheck.violations.some(v => v.includes('未確認熱點方向'))).toBe(true);
  });

  test('Tier 0 模板依結構化欄位補齊省略的量測值，且退回草稿驗證失敗時不回傳違規草稿', async () => {
    const shortSummaryIr = {
      durationMs: 10_000,
      hotspots: [{
        id: 'h-short',
        kind: /** @type {const} */ ('limb_angle'),
        timeMs: 4000,
        windowStartMs: 3000,
        windowEndMs: 5000,
        magnitude: 28,
        unit: /** @type {const} */ ('deg'),
        bodyPart: /** @type {const} */ ('left_arm'),
        direction: '低於老師',
        summary: '左臂偏低',
      }],
    };
    const drafts = buildDeterministicNoteDrafts(shortSummaryIr);
    expect(drafts[0].note).toContain('28°');
    const res = await generateGroundedNoteDrafts(shortSummaryIr, { languageModel: null });
    expect(res.validation.ok).toBe(true);
    expect(res.drafts).toHaveLength(1);

    // 若 summary 本身夾帶禁詞導致退回模板也無法通過守衛，不得回傳該違規草稿。
    const badSummaryIr = {
      ...shortSummaryIr,
      hotspots: [{ ...shortSummaryIr.hotspots[0], summary: '這段 90分' }],
    };
    const rejectedFallback = await generateGroundedNoteDrafts(badSummaryIr, { languageModel: null });
    expect(rejectedFallback.validation.ok).toBe(false);
    expect(rejectedFallback.drafts).toEqual([]);
    expect(rejectedFallback.fallbackReason).toContain('fallback-validation-failed:');
  });

  test('generateGroundedNoteDrafts 支援無縫 Tier 0 降級、驗證通過採用內建 AI、幻覺回退與中止傳遞', async () => {
    const ir = makeSampleIr();
    const absentRes = await generateGroundedNoteDrafts(ir, { languageModel: null });
    expect(absentRes.source).toBe('tier0-deterministic');
    expect(absentRes.fallbackReason).toBe('api-absent');
    expect(absentRes.drafts).toHaveLength(3);

    const unavailableLm = { availability: async () => 'unavailable' };
    const unavailRes = await generateGroundedNoteDrafts(ir, { languageModel: unavailableLm });
    expect(unavailRes.source).toBe('tier0-deterministic');
    expect(unavailRes.fallbackReason).toBe('availability:unavailable');

    // 模擬內建 AI 回傳含評分或幻覺內容 -> 驗證攔截並回退 Tier 0，且必須 destroy session。
    let destroyed = 0;
    const hallucinatingLm = Object.assign(function MockLm() {}, {
      availability: async () => 'available',
      create: async () => ({
        prompt: async () => JSON.stringify([{
          hotspotId: 'hotspot-1',
          startMs: 3200,
          endMs: 5200,
          title: '右臂 90分',
          note: '右臂高於老師 90°',
        }]),
        destroy: () => { destroyed += 1; },
      }),
    });
    const rejectedRes = await generateGroundedNoteDrafts(ir, { languageModel: hallucinatingLm });
    expect(rejectedRes.source).toBe('tier0-deterministic');
    expect(rejectedRes.fallbackReason?.startsWith('grounding-rejected:')).toBe(true);
    expect(destroyed).toBe(1);

    // 模擬內建 AI 回傳完全接地內容 -> 正常採用且仍銷毀 session。
    const validLm = Object.assign(function MockLm() {}, {
      availability: async (opts) => {
        expect(opts.expectedOutputs[0].languages).toEqual(['zh-Hant']);
        return 'available';
      },
      create: async (opts) => {
        expect(opts.expectedOutputs[0].languages).toEqual(['zh-Hant']);
        return {
          prompt: async (messages) => {
            expect(messages[0].content[0].value).toContain('Traditional Chinese (zh-Hant)');
            return JSON.stringify(ir.hotspots.map(spot => ({
              hotspotId: spot.id,
              startMs: spot.windowStartMs,
              endMs: spot.windowEndMs,
              title: spot.summary,
              note: `${spot.summary}，慢放對齊示範`,
            })));
          },
          destroy: () => { destroyed += 1; },
        };
      },
    });
    const aiRes = await generateGroundedNoteDrafts(ir, { languageModel: validLm });
    expect(aiRes.source).toBe('chrome-built-in-ai');
    expect(aiRes.drafts).toHaveLength(3);
    expect(aiRes.validation.ok).toBe(true);
    expect(destroyed).toBe(2);

    // 模型不支援繁中時應保留 Tier 0 降級。
    const noZhLm = {
      availability: async (opts) => {
        expect(opts.expectedOutputs[0].languages).toEqual(['zh-Hant']);
        return 'unavailable';
      },
    };
    const noZhRes = await generateGroundedNoteDrafts(ir, { languageModel: noZhLm });
    expect(noZhRes.source).toBe('tier0-deterministic');
    expect(noZhRes.fallbackReason).toBe('availability:unavailable');

    const ac = new AbortController();
    ac.abort();
    await expect(generateGroundedNoteDrafts(ir, { signal: ac.signal })).rejects.toThrow('操作已取消');
  });
});

describe('wave2-genai：禁止雲端語音與本機音訊轉標記', () => {
  test('嚴格禁止 Web Speech API 與未 Opt-in 或超限音訊', async () => {
    expect(CLOUD_SPEECH_POLICY).toBe('forbidden');
    expect(assertLocalAudioOnly('chrome-built-in-ai-audio')).toBe(true);
    expect(() => assertLocalAudioOnly('web-speech-api')).toThrow('Web Speech API');
    expect(() => assertLocalAudioOnly('cloud')).toThrow('禁止');

    const bytes = new Uint8Array([1, 2, 3, 4]);
    await expect(transcribeTeacherAudioToMarkers(bytes, { optInLocalAudio: false, durationMs: 10_000 })).rejects.toThrow('optInLocalAudio');
    await expect(transcribeTeacherAudioToMarkers(bytes, { optInLocalAudio: true, durationMs: 10_000, engine: 'webkit-speech-recognition' })).rejects.toThrow('Web Speech API');
    await expect(transcribeTeacherAudioToMarkers(new Uint8Array(0), { optInLocalAudio: true, durationMs: 10_000 })).rejects.toThrow('大小');
    await expect(transcribeTeacherAudioToMarkers(new Blob([bytes], { type: 'video/mp4' }), { optInLocalAudio: true, durationMs: 10_000 })).rejects.toThrow('非音訊');
    await expect(transcribeTeacherAudioToMarkers(new Uint8Array(MAX_LOCAL_AUDIO_BYTES + 1), { optInLocalAudio: true, durationMs: 10_000 })).rejects.toThrow('大小');
  });

  test('無內建音訊模型時誠實回退 manual-marker；有可用模型時驗證範圍與評分並銷毀 session', async () => {
    const sampleAudio = new Uint8Array([10, 20, 30, 40]);
    const unavail = await transcribeTeacherAudioToMarkers(sampleAudio, {
      optInLocalAudio: true,
      durationMs: 12_000,
      languageModel: null,
    });
    expect(unavail.ok).toBe(false);
    expect(unavail.cloudSpeechBlocked).toBe(true);
    expect(unavail.fallback).toBe('manual-marker');
    expect(unavail.drafts).toEqual([]);

    let destroyed = 0;
    const goodAudioLm = Object.assign(function MockLm() {}, {
      availability: async (opts) => {
        expect(opts.expectedOutputs[0].languages).toEqual(['zh-Hant']);
        return 'available';
      },
      create: async (opts) => {
        expect(opts.expectedOutputs[0].languages).toEqual(['zh-Hant']);
        return {
          prompt: async (messages) => {
            expect(messages[0].content[0].value).toContain('Traditional Chinese (zh-Hant)');
            return JSON.stringify([{ startMs: 1500, endMs: 3500, title: '手腕放鬆', note: '老師提醒轉腕先鬆' }]);
          },
          destroy: () => { destroyed += 1; },
        };
      },
    });
    const okRes = await transcribeTeacherAudioToMarkers(sampleAudio, {
      optInLocalAudio: true,
      durationMs: 12_000,
      languageModel: goodAudioLm,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.drafts[0]).toEqual({
      id: 'audio-marker-1',
      startMs: 1500,
      endMs: 3500,
      title: '手腕放鬆',
      note: '老師提醒轉腕先鬆',
      source: 'chrome-built-in-ai-audio',
      optInConfirmed: true,
    });

    // 帶 codec 參數的合法音訊 Blob 必須通過驗證並保留原始 type。
    /** @type {Blob | null} */
    let capturedAudioBlob = null;
    const opusBlob = new Blob([sampleAudio], { type: 'audio/webm;codecs=opus' });
    const codecLm = Object.assign(function MockLm() {}, {
      availability: async () => 'available',
      create: async () => ({
        prompt: async (messages) => {
          capturedAudioBlob = messages[0].content[1].value;
          return JSON.stringify([{ startMs: 1000, endMs: 2500, title: '拍點提醒', note: '第一拍先踏穩' }]);
        },
        destroy: () => { destroyed += 1; },
      }),
    });
    const opusRes = await transcribeTeacherAudioToMarkers(opusBlob, {
      optInLocalAudio: true,
      durationMs: 12_000,
      languageModel: codecLm,
    });
    expect(opusRes.ok).toBe(true);
    expect(capturedAudioBlob?.type).toBe('audio/webm;codecs=opus');

    // 不合法的參數尾段仍須拒絕。
    await expect(transcribeTeacherAudioToMarkers(new Blob([sampleAudio], { type: 'audio/webm;' }), {
      optInLocalAudio: true,
      durationMs: 12_000,
    })).rejects.toThrow('非音訊');

    const badScoreAudioLm = Object.assign(function MockLm() {}, {
      availability: async () => 'available',
      create: async () => ({
        prompt: async () => JSON.stringify([{ startMs: 1500, title: '85分', note: '不錯' }]),
        destroy: () => { destroyed += 1; },
      }),
    });
    const badRes = await transcribeTeacherAudioToMarkers(sampleAudio, {
      optInLocalAudio: true,
      durationMs: 12_000,
      languageModel: badScoreAudioLm,
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.reason).toBe('audio-ai-output-contained-scoring');
    expect(destroyed).toBe(3);
  });
});

describe('wave2-genai：WebMCP 工具層、註冊與規則意圖解析', () => {
  test('5 工具結果與內部狀態深隔離，越界／評分／碰撞 ID 皆正確處理', () => {
    const ir = makeSampleIr();
    const registry = createDanceToolRegistry({
      durationMs: ir.durationMs,
      offsetMs: 0,
      rate: 1,
      loopStartMs: null,
      loopEndMs: null,
      overlay: { scale: 1, x: 0, y: 0 },
      markers: [{ id: 'marker-1', startMs: 0, endMs: 500, title: '既有', note: '' }],
      hotspots: ir.hotspots,
    });

    const overlayRes = registry.call('auto_overlay_fit', { scale: 1.2, x: 0.1, y: -0.1 });
    const diffsRes = registry.call('inspect_diffs', { maxHotspots: 3 });
    const draft = buildDeterministicNoteDrafts(ir)[0];
    const markerRes = registry.call('create_marker_draft', draft);
    expect(overlayRes.ok && diffsRes.ok && markerRes.ok).toBe(true);
    // 不得與既有 marker-1 撞 ID。
    expect((/** @type {{ id: string }} */ (markerRes.result)).id).toBe('marker-2');

    // 刻意竄改回傳物件，確認內部狀態不被污染。
    (/** @type {{ scale: number }} */ (overlayRes.result)).scale = 999;
    (/** @type {Array<{ magnitude: number }>} */ (diffsRes.result))[0].magnitude = 777;
    (/** @type {{ title: string }} */ (markerRes.result)).title = '100分 評分';

    const cleanState = registry.getState();
    expect(cleanState.overlay.scale).toBe(1.2);
    expect(cleanState.hotspots[0].magnitude).toBe(28);
    expect(cleanState.markers[1].title).not.toContain('100分');

    const snapshot = JSON.stringify(cleanState);
    expect(registry.call('set_loop', { startMs: 1000, endMs: 99_999, rate: 0.75 }).ok).toBe(false);
    expect(registry.call('set_loop', { startMs: 1000, endMs: 5000, rate: 2 }).ok).toBe(false);
    expect(registry.call('create_marker_draft', { hotspotId: 'missing', startMs: 1000, endMs: 3000, title: '筆記', note: '內容' }).ok).toBe(false);
    expect(registry.call('create_marker_draft', { startMs: 1000, endMs: 3000, title: '85分', note: '不錯' }).ok).toBe(false);
    expect(registry.call('auto_overlay_fit', { scale: 10, x: 0, y: 0 }).ok).toBe(false);
    expect(registry.call('auto_align', { offsetMs: 400_000, rate: 1 }).ok).toBe(false);
    expect(JSON.stringify(registry.getState())).toBe(snapshot);

    // 既有循環區間套用新速度超過 5 分鐘上限時，auto_align 必須拒絕並保留原 offsetMs 與 rate。
    const longRegistry = createDanceToolRegistry({
      durationMs: 300_000,
      offsetMs: 500,
      rate: 1,
      loopStartMs: null,
      loopEndMs: null,
      overlay: { scale: 1, x: 0, y: 0 },
      markers: [],
      hotspots: [],
    });
    expect(longRegistry.call('set_loop', { startMs: 0, endMs: 200_000, rate: 1 }).ok).toBe(true);
    const beforeAlign = JSON.stringify(longRegistry.getState());
    const badAlign = longRegistry.call('auto_align', { offsetMs: 0, rate: 0.5 });
    expect(badAlign.ok).toBe(false);
    expect(JSON.stringify(longRegistry.getState())).toBe(beforeAlign);
  });

  test('registerWebMcpTools 僅對標準 document.modelContext 註冊並支援卸載，舊版 navigator 僅記錄', async () => {
    const ir = makeSampleIr();
    const registry = createDanceToolRegistry({
      durationMs: ir.durationMs,
      offsetMs: 0,
      rate: 1,
      loopStartMs: null,
      loopEndMs: null,
      overlay: { scale: 1, x: 0, y: 0 },
      markers: [],
      hotspots: ir.hotspots,
    });

    const legacyOnly = await registerWebMcpTools(registry, {
      document: {},
      navigator: { modelContext: { registerTool: () => {} } },
    });
    expect(legacyOnly.supported).toBe(false);
    expect(legacyOnly.legacyNavigatorDetected).toBe(true);
    expect(legacyOnly.registered).toEqual([]);

    let disposed = 0;
    /** @type {Array<{ name: string; execute: (args: unknown) => Promise<{ content: Array<{ text: string }>; isError: boolean }> }>} */
    const tools = [];
    const mockDoc = {
      modelContext: {
        registerTool: async (def) => {
          tools.push(def);
          return () => { disposed += 1; };
        },
      },
    };
    const res = await registerWebMcpTools(registry, { document: mockDoc, navigator: {} });
    expect(res.supported).toBe(true);
    expect(res.registered).toHaveLength(5);
    expect(tools).toHaveLength(5);

    const alignExec = await tools[0].execute({ offsetMs: 1200, rate: 0.75 });
    expect(alignExec.isError).toBe(false);
    const badLoopExec = await tools[2].execute({ startMs: 0, endMs: 999_999, rate: 0.5 });
    expect(badLoopExec.isError).toBe(true);

    res.unregister();
    expect(disposed).toBe(5);

    // 模擬註冊 await 途中收到 abort，確認已完成註冊的工具會立即被卸載。
    const abortController = new AbortController();
    let midDisposed = 0;
    const midAbortDoc = {
      modelContext: {
        registerTool: async () => {
          abortController.abort();
          return () => { midDisposed += 1; };
        },
      },
    };
    const midRes = await registerWebMcpTools(registry, {
      document: midAbortDoc,
      navigator: {},
      signal: abortController.signal,
    });
    expect(midRes.registered).toHaveLength(1);
    expect(midDisposed).toBe(1);

    // registerTool 未回傳 handle 時，應改透過 unregisterTool(name) 完成清理與中止卸載。
    /** @type {string[]} */
    const unregisteredNames = [];
    const byNameDoc = {
      modelContext: {
        registerTool: async () => undefined,
        unregisterTool: (name) => { unregisteredNames.push(name); },
      },
    };
    const byNameRes = await registerWebMcpTools(registry, { document: byNameDoc, navigator: {} });
    expect(byNameRes.registered).toHaveLength(5);
    byNameRes.unregister();
    expect(unregisteredNames).toHaveLength(5);
    expect(unregisteredNames).toContain('set_loop');

    const byNameAbort = new AbortController();
    /** @type {string[]} */
    const abortUnregistered = [];
    const byNameAbortDoc = {
      modelContext: {
        registerTool: async () => {
          byNameAbort.abort();
          return undefined;
        },
        unregisterTool: (name) => { abortUnregistered.push(name); },
      },
    };
    await registerWebMcpTools(registry, {
      document: byNameAbortDoc,
      navigator: {},
      signal: byNameAbort.signal,
    });
    expect(abortUnregistered).toHaveLength(1);
  });

  test('parseDanceIntent 過濾日期、無效秒數、否定子句與超長慢放區間，probeWave2Capabilities 唯讀探測', async () => {
    expect(parseDanceIntent('2026-12 練習 10.5倍，不要開疊影，關閉對齊', { offsetMs: 300 })).toEqual([]);
    expect(parseDanceIntent('0:90 到 0:95 循環')).toEqual([]);
    expect(parseDanceIntent('0:00 到 3:00 放慢到 0.5 倍')).toEqual([]);
    // 區間後方否定、英文否定與不支援倍速皆須攔截，不靜默轉成正向或 0.75 倍。
    expect(parseDanceIntent('0:04 到 0:09 不要循環')).toEqual([]);
    expect(parseDanceIntent('0:04 到 0:09 do not loop')).toEqual([]);
    expect(parseDanceIntent('do not overlay')).toEqual([]);
    expect(parseDanceIntent("don't sync", { offsetMs: 300 })).toEqual([]);
    expect(parseDanceIntent('never show diff')).toEqual([]);
    expect(parseDanceIntent('0:04 到 0:09 放慢到 0.25 倍')).toEqual([]);
    expect(parseDanceIntent('對齊，2 倍', { offsetMs: 300 })).toEqual([]);
    expect(parseDanceIntent('0:04 到 0:09 放慢到 0.25 倍，並開啟自動疊影').map(item => item.tool)).toEqual(['auto_overlay_fit']);
    expect(parseDanceIntent('0:04 到 0:09 循環但不要開疊影').map(item => item.tool)).toEqual(['set_loop']);
    expect(parseDanceIntent('0:04 到 0:09 放慢到 0.75 倍不要開疊影').map(item => item.tool)).toEqual(['set_loop']);
    expect(parseDanceIntent('0:04 到 0:09 循環，用 0.5 倍')).toEqual([{ tool: 'set_loop', args: { startMs: 4000, endMs: 9000, rate: 0.5 } }]);
    const ok = parseDanceIntent('把 0:04 到 0:09 放慢到 0.75 倍循環，並開啟自動疊影，看差異', {
      overlay: { scale: 1.38, x: -0.1, y: 0.05 },
      durationMs: 16_000,
    });
    expect(ok.map(item => item.tool)).toEqual(['set_loop', 'auto_overlay_fit', 'inspect_diffs']);

    const probe = await probeWave2Capabilities({
      languageModel: null,
      document: {},
      navigator: {},
    });
    expect(probe.cloudSpeechPolicy).toBe('forbidden');
    expect(probe.languageModel.apiPresent).toBe(false);
    expect(probe.webMcp.documentNative).toBe(false);
  });
});
