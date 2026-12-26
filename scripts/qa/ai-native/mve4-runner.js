/* 檔案用途：在隔離瀏覽器頁實測 Chrome LanguageModel 多模態可用性、Tier 0 接地降級與 WebMCP 工具註冊。所在層：scripts/qa/ai-native。主要關聯：mve4-page.html、run-mve4-genai-webmcp.ts、note-drafts.ts。 */
import {
  buildDeterministicNoteDrafts,
  validateGroundedDrafts,
  createDanceToolRegistry,
  parseDanceIntent,
} from '/note-drafts.js';

const logEl = document.getElementById('log');
const log = text => { if (logEl) logEl.textContent = String(text); };

function paintSyntheticComparisonFrame(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#080c0e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#65e8c2';
  ctx.fillRect(120, 70, 80, 220);
  ctx.fillStyle = '#ffd166';
  ctx.fillRect(440, 90, 80, 200);
  ctx.fillStyle = '#ffffff';
  ctx.font = '16px sans-serif';
  ctx.fillText('Teacher (00:04.2)', 95, 40);
  ctx.fillText('Self (-28deg left arm)', 395, 40);
}

async function probeLanguageModel(ir, canvas) {
  const LanguageModel = globalThis.LanguageModel;
  const legacyAi = globalThis.ai?.languageModel;
  const report = {
    apiPresent: typeof LanguageModel === 'function',
    legacyAiPresent: !!legacyAi,
    availability: {},
    multimodalExecuted: false,
    builtInDrafts: null,
    builtInValidation: null,
    builtInElapsedMs: null,
    builtInError: null,
  };

  if (typeof LanguageModel !== 'function') {
    return report;
  }

  const probes = [
    ['text', { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] }],
    ['image', { expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }], expectedOutputs: [{ type: 'text', languages: ['en'] }] }],
    ['audio', { expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'audio' }], expectedOutputs: [{ type: 'text', languages: ['en'] }] }],
  ];

  for (const [name, opts] of probes) {
    try {
      report.availability[name] = typeof LanguageModel.availability === 'function'
        ? await LanguageModel.availability(opts)
        : 'no-availability-method';
    } catch (error) {
      report.availability[name] = `error:${error instanceof Error ? error.message : String(error)}`;
    }
  }

  if (report.availability.text === 'available') {
    const began = performance.now();
    let session;
    try {
      const useImage = report.availability.image === 'available';
      session = await LanguageModel.create({
        expectedInputs: useImage ? [{ type: 'text', languages: ['en'] }, { type: 'image' }] : [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      });
      const content = [
        {
          type: 'text',
          value: `Convert the following DanceSemanticIR hotspots JSON into a JSON array of practice notes grounded strictly to each hotspotId and windowStartMs/windowEndMs, with NO scores or grades: ${JSON.stringify(ir.hotspots)}`,
        },
      ];
      if (useImage) content.push({ type: 'image', value: canvas });
      const raw = await session.prompt([{ role: 'user', content }], {
        responseConstraint: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              hotspotId: { type: 'string' },
              startMs: { type: 'integer' },
              endMs: { type: 'integer' },
              title: { type: 'string' },
              note: { type: 'string' },
            },
            required: ['hotspotId', 'startMs', 'endMs', 'title', 'note'],
          },
        },
      });
      const parsed = JSON.parse(raw).map((item, idx) => ({
        id: `ai-draft-${idx + 1}`,
        hotspotId: item.hotspotId,
        startMs: item.startMs,
        endMs: item.endMs,
        title: item.title,
        note: item.note,
        suggestedRate: 0.75,
        source: 'chrome-built-in-ai',
      }));
      report.multimodalExecuted = true;
      report.builtInDrafts = parsed;
      report.builtInValidation = validateGroundedDrafts(parsed, ir);
      report.builtInElapsedMs = Number((performance.now() - began).toFixed(2));
    } catch (error) {
      report.builtInError = error instanceof Error ? error.message : String(error);
    } finally {
      session?.destroy?.();
    }
  }

  return report;
}

async function probeWebMcp(ir) {
  const initialState = {
    durationMs: ir.durationMs,
    offsetMs: 0,
    rate: 1,
    loopStartMs: null,
    loopEndMs: null,
    overlay: { scale: 1, x: 0, y: 0 },
    markers: [],
    hotspots: ir.hotspots,
  };
  const registry = createDanceToolRegistry(initialState);

  const hasDocModelContext = 'modelContext' in document && typeof document.modelContext?.registerTool === 'function';
  const hasLegacyNavModelContext = 'modelContext' in navigator && typeof navigator.modelContext?.registerTool === 'function';
  const nativeRegistrations = [];

  if (hasDocModelContext) {
    for (const tool of registry.tools) {
      try {
        await document.modelContext.registerTool({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          execute: async args => ({
            content: [{ type: 'text', text: JSON.stringify(registry.call(tool.name, args)) }],
          }),
        });
        nativeRegistrations.push({ tool: tool.name, ok: true });
      } catch (error) {
        nativeRegistrations.push({ tool: tool.name, ok: false, error: String(error) });
      }
    }
  }

  const intentActions = parseDanceIntent('把 0:03 到 0:06 放慢到 0.75 倍循環，並開啟自動疊影', {
    overlay: { scale: ir.overlayAlignment.scale, x: ir.overlayAlignment.x, y: ir.overlayAlignment.y },
    offsetMs: ir.motionSync.offsetMs,
    durationMs: ir.durationMs,
  });

  const execResults = [];
  for (const act of intentActions) {
    execResults.push(registry.call(act.tool, act.args));
  }
  execResults.push(registry.call('auto_align', { offsetMs: 1400, rate: 0.75 }));
  execResults.push(registry.call('inspect_diffs', { maxHotspots: 3 }));
  const tier0Drafts = buildDeterministicNoteDrafts(ir);
  for (const d of tier0Drafts) {
    execResults.push(registry.call('create_marker_draft', d));
  }

  const stateBeforeReject = JSON.stringify(registry.getState());
  const outOfRangeReject = registry.call('set_loop', { startMs: 1000, endMs: ir.durationMs + 5000, rate: 0.75 });
  const scoreReject = registry.call('create_marker_draft', {
    hotspotId: 'hotspot-1',
    startMs: 3200,
    endMs: 5200,
    title: '這段表現 85分',
    note: 'AI 評分很棒',
  });
  const statePreservedAfterReject = stateBeforeReject === JSON.stringify(registry.getState());

  return {
    webMcpDocumentNative: hasDocModelContext,
    webMcpNavigatorLegacy: hasLegacyNavModelContext,
    nativeRegistrations,
    intentActions,
    allValidToolCallsOk: execResults.every(r => r.ok),
    rejectGuardOk: !outOfRangeReject.ok && !scoreReject.ok && statePreservedAfterReject,
    finalMarkersCount: registry.getState().markers.length,
  };
}

globalThis.__runMve4Probe = async ir => {
  const canvas = document.getElementById('probe-canvas');
  paintSyntheticComparisonFrame(canvas);

  const tier0Began = performance.now();
  const tier0Drafts = buildDeterministicNoteDrafts(ir);
  const tier0Validation = validateGroundedDrafts(tier0Drafts, ir);
  const tier0ElapsedMs = Number((performance.now() - tier0Began).toFixed(3));

  const languageModel = await probeLanguageModel(ir, canvas);
  const webMcp = await probeWebMcp(ir);

  const summary = {
    userAgent: navigator.userAgent,
    languageModel,
    tier0Fallback: {
      elapsedMs: tier0ElapsedMs,
      draftsCount: tier0Drafts.length,
      validation: tier0Validation,
      sampleDraft: tier0Drafts[0] ?? null,
    },
    webMcp,
  };
  log(JSON.stringify(summary, null, 2));
  return summary;
};
