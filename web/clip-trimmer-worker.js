/* 檔案用途：單輪本機課後快剪 Worker 訊息入口，組裝 Mediabunny 相依並隔離解碼／重封裝、保留首錯與清理收據。所在層：獨立編解碼 owner。主要關聯：clip-trimmer-core.js、clip-trimmer.js、pts-input.js。 */
import {
  Input,
  BlobSource,
  MP4,
  QTFF,
  WEBM,
  MATROSKA,
  Output,
  Mp4OutputFormat,
  BufferTarget,
  AppendOnlyStreamTarget,
  Conversion,
} from './mediabunny.js';
import { auditEdits } from './pts-input.js';
import { trimClipCore } from './clip-trimmer-core.js';

const deps = {
  Input,
  BlobSource,
  formats: [MP4, QTFF, WEBM, MATROSKA],
  MP4,
  QTFF,
  Output,
  Mp4OutputFormat,
  BufferTarget,
  AppendOnlyStreamTarget,
  Conversion,
  auditEdits,
};

let started = false;
self.onmessage = async event => {
  if (started || !event.isTrusted || event.data?.kind !== 'trim' || typeof event.data.id !== 'string') return;
  started = true;
  const { id, request } = event.data;
  const controller = new AbortController();
  try {
    const result = await trimClipCore(
      request,
      controller.signal,
      progress => {
        self.postMessage({ id, kind: 'progress', ...progress });
      },
      deps,
    );
    self.postMessage({ id, kind: 'result', ...result });
  } catch (caught) {
    const error = caught instanceof Error ? caught : new Error(String(caught));
    self.postMessage({
      id,
      kind: 'error',
      error: { name: error.name || 'Error', message: error.message || String(error) },
      diagnostics: 'metadata' in error ? error.metadata : null,
    });
  }
};
