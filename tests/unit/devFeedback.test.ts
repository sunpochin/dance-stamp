/* 檔案用途：驗證本機開發專用回饋快照的主機閘門、隱私清洗、環狀錯誤緩衝區與無障礙對話框契約。所在層：純邏輯與輕量 DOM 單元測試。主要關聯：web/dev-feedback.js、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { webFiles } from '../../scripts/web-assets';
import {
  buildDevFeedbackSnapshot,
  createErrorRingBuffer,
  formatCapturedArg,
  formatDevFeedbackMarkdown,
  isDevFeedbackEnabled,
  mountDevFeedback,
  sanitizeErrorText,
  sanitizePathname,
} from '../../web/dev-feedback.js';

class FakeElement {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  type = '';
  htmlFor = '';
  rows = 0;
  maxLength = 0;
  placeholder = '';
  value = '';
  readOnly = false;
  spellcheck = true;
  open = false;
  disabled = false;
  isConnected = true;
  children: FakeElement[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, Array<(event: any) => any>>();
  ownerDocument: FakeDocument;
  selected = false;
  selectionRange: [number, number] | null = null;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }

  append(...nodes: FakeElement[]) {
    for (const node of nodes) {
      node.isConnected = true;
      this.children.push(node);
    }
  }

  add(option: { text: string; value: string }) {
    const opt = new FakeElement('option', this.ownerDocument);
    opt.textContent = option.text;
    opt.value = option.value;
    this.children.push(opt);
    if (!this.value) this.value = option.value;
  }

  remove() {
    this.isConnected = false;
  }

  matches(selector: string) {
    if (selector === ':disabled') return this.disabled;
    return false;
  }

  getClientRects() {
    return this.isConnected ? [{ width: 100, height: 32 }] : [];
  }

  focus() {
    if (!this.disabled && this.isConnected) {
      this.ownerDocument.activeElement = this;
    }
  }

  select() {
    this.selected = true;
  }

  setSelectionRange(start: number, end: number) {
    this.selectionRange = [start, end];
  }

  showModal() {
    this.open = true;
  }

  close() {
    this.open = false;
  }

  addEventListener(type: string, handler: (event: any) => any) {
    const list = this.listeners.get(type) ?? [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  async dispatch(type: string, detail: Record<string, any> = {}) {
    const event = {
      type,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...detail,
    };
    for (const handler of this.listeners.get(type) ?? []) {
      await handler(event);
    }
    return event;
  }

  findById(targetId: string): FakeElement | null {
    if (this.id === targetId) return this;
    for (const child of this.children) {
      const hit = child.findById(targetId);
      if (hit) return hit;
    }
    return null;
  }
}

class FakeDocument {
  body: FakeElement;
  main: FakeElement;
  headerActions: FakeElement;
  activeElement: FakeElement;

  constructor() {
    this.body = new FakeElement('body', this);
    this.main = new FakeElement('main', this);
    const header = new FakeElement('header', this);
    this.headerActions = new FakeElement('div', this);
    this.headerActions.className = 'actions';
    header.append(this.headerActions);
    this.main.append(header);
    this.body.append(this.main);
    this.activeElement = this.body;
  }

  createElement(tag: string) {
    return new FakeElement(tag, this);
  }

  querySelector(selector: string) {
    if (selector === 'main') return this.main;
    if (selector === 'header > div.actions:not([data-deferred])') return this.headerActions;
    if (selector === 'header') return this.main.children[0] ?? null;
    return null;
  }

  getElementById(id: string) {
    return this.body.findById(id);
  }
}

describe('dev-feedback 本機開發回饋快照', () => {
  test('主機與 query 啟用閘門：僅開放 loopback、*.localhost 或 ?devFeedback=1', () => {
    expect(isDevFeedbackEnabled({ hostname: 'localhost', search: '' })).toBe(true);
    expect(isDevFeedbackEnabled({ hostname: 'LOCALHOST', search: '' })).toBe(true);
    expect(isDevFeedbackEnabled({ hostname: '127.0.0.1', search: '' })).toBe(true);
    expect(isDevFeedbackEnabled({ hostname: '[::1]', search: '' })).toBe(true);
    expect(isDevFeedbackEnabled({ hostname: '::1', search: '' })).toBe(true);
    expect(isDevFeedbackEnabled({ hostname: 'preview.localhost', search: '' })).toBe(true);
    expect(isDevFeedbackEnabled({ hostname: 'sub.dance.localhost', search: '' })).toBe(true);

    expect(isDevFeedbackEnabled({ hostname: '.localhost', search: '' })).toBe(false);
    expect(isDevFeedbackEnabled({ hostname: 'evil-localhost.com', search: '' })).toBe(false);
    expect(isDevFeedbackEnabled({ hostname: 'localhost.example.com', search: '' })).toBe(false);
    expect(isDevFeedbackEnabled({ hostname: 'example.com', search: '' })).toBe(false);
    expect(isDevFeedbackEnabled({ hostname: 'example.com', search: '?devFeedback=0' })).toBe(false);
    expect(isDevFeedbackEnabled({ hostname: 'example.com', search: '?devFeedback=true' })).toBe(false);
    expect(isDevFeedbackEnabled({ hostname: 'example.com', search: '?devFeedback=1' })).toBe(true);
    expect(isDevFeedbackEnabled({ hostname: 'example.com', search: '?mode=preview&devFeedback=1' })).toBe(true);
    expect(isDevFeedbackEnabled(null)).toBe(false);
    expect(isDevFeedbackEnabled(undefined)).toBe(false);
  });

  test('路徑、錯誤字串與參數清洗：剝除檔名、blob/query 秘密、家目錄、信箱與任意物件欄位', () => {
    const syntheticHomePath = ['', 'Users', 'synthetic-dancer', 'Movies', 'private-salsa-class.mov'].join('/');
    const syntheticGithubToken = ['ghp', 'SyntheticTokenValueForRedactionCheck123'].join('_');
    const syntheticBearer = `Bearer ${['ya29', 'SyntheticOAuthAccessTokenValue99'].join('.')}`;

    expect(sanitizePathname('/metronome.html?devFeedback=1&access_token=secret123#state=abc')).toBe('/metronome.html');
    expect(sanitizePathname(`${syntheticHomePath}?secret=1`)).toBe('/[redacted-path]');
    expect(sanitizePathname('/clips/my-lesson.mp4')).toBe('/clips/[redacted-file]');

    const dirtyError = [
      'DecodeError on blob:http://localhost:4174/550e8400-e29b-41d4-a716-446655440000',
      `file=${syntheticHomePath}`,
      'backup=my-notes.dance-stamp.json',
      `auth=${syntheticBearer}`,
      `pat=${syntheticGithubToken}`,
      'api_key=super_secret_987',
      'contact=tester@example.com',
      'at http://localhost:4174/main.js?cache=1#hash:142:8',
      'and https://www.googleapis.com/upload/drive/v3/files?upload_id=xyz987',
    ].join(' ');

    const cleaned = sanitizeErrorText(dirtyError);
    expect(cleaned).not.toContain('550e8400');
    expect(cleaned).not.toContain('synthetic-dancer');
    expect(cleaned).not.toContain('private-salsa-class');
    expect(cleaned).not.toContain('my-notes');
    expect(cleaned).not.toContain('SyntheticOAuthAccessTokenValue99');
    expect(cleaned).not.toContain('SyntheticTokenValueForRedactionCheck123');
    expect(cleaned).not.toContain('super_secret_987');
    expect(cleaned).not.toContain('tester@example.com');
    expect(cleaned).not.toContain('upload_id=xyz987');
    expect(cleaned).toContain('/main.js:142:8');
    expect(cleaned).toContain('[redacted-uri]');
    expect(cleaned).toContain('[redacted-secret]');

    // 確認 Blob／File 與一般物件不會被展開洩漏原檔名或筆記正文。
    const blobArg = new Blob(['synthetic'], { type: 'video/mp4' });
    Object.defineProperty(blobArg, 'name', { value: 'secret-student-take.mp4' });
    expect(formatCapturedArg(blobArg)).toBe('[Blob]');
    expect(formatCapturedArg({ title: '私人課程筆記', note: '秘密內容', originalName: 'class.mov' })).toBe('[Object]');
    expect(formatCapturedArg(new TypeError('Failed reading lesson_take.mp4'))).toBe('TypeError: Failed reading [redacted-file]');
  });

  test('結構化快照白名單與有界錯誤環狀緩衝區：排除未知私人欄位並正確淘汰舊錯誤', () => {
    let clockMs = 1000;
    const ring = createErrorRingBuffer(3, () => clockMs);
    ring.push('console.error', 'first error in clip_a.mov');
    clockMs = 2500;
    ring.push('window.error', 'second error');
    clockMs = 4200;
    ring.push('unhandledrejection', 'third error token=abc123secret');
    clockMs = 5750;
    ring.push('console.error', 'fourth error at http://127.0.0.1:4174/beats.js:88:3');

    const ringSnap = ring.snapshot();
    expect(ringSnap.totalCaptured).toBe(4);
    expect(ringSnap.droppedCount).toBe(1);
    expect(ringSnap.entries).toHaveLength(3);
    expect(ringSnap.entries[0]?.message).toBe('second error');
    expect(ringSnap.entries[1]?.message).toContain('[redacted-secret]');
    expect(ringSnap.entries[2]?.message).toContain('/beats.js:88:3');
    expect(ringSnap.entries[2]?.timeOffsetSec).toBe(5.75);

    const snapshot = buildDevFeedbackSnapshot({
      category: 'audio-sync',
      screen: 'workspace',
      uiMode: 'comparison-only',
      pathname: '/?devFeedback=1&code=oauth_secret_code#token=xyz',
      viewport: { width: 390.4, height: 844.2, devicePixelRatio: 2 },
      stage: 'previewing',
      audioPath: 'media-element',
      busy: true,
      storageUnconfirmed: false,
      // 以下為刻意塞入的敏感非白名單欄位，必須完全被濾除。
      originalName: 'private-bachata-demo.mov',
      videoTitle: '週三私人課筆記',
      markerNotes: ['不要外流'],
      blobUrl: 'blob:http://localhost:4174/secret',
      playback: {
        referenceLoaded: true,
        selfLoaded: true,
        outputReady: false,
        referencePaused: false,
        selfPaused: false,
        looping: false,
        comparisonMode: 'overlay',
        exportLayout: 'overlay',
        referenceTimeSec: 12.34567,
        selfTimeSec: 11.84512,
        referenceDurationSec: 45.1,
        selfDurationSec: 44.6,
        segmentStartSec: 2.5,
        segmentEndSec: 18.0,
        offsetSec: -0.5,
        rate: 0.75,
        referenceMirror: true,
        selfMirror: false,
        monitorMode: 'split-lr',
        loupePreset: 'footwork',
        loupeZoom: 2,
        recallMode: 'off',
        followEnabled: { reference: true, self: false },
        secretFileName: 'hidden.mov',
      },
      beatGrid: {
        configured: true,
        bpm: 126.5,
        firstBeatMs: 420,
        countInBeats: 8,
        beatGuideEnabled: true,
      },
      errors: ringSnap,
      note: '耳機分軌預覽時 ```右耳``` 延遲約半拍',
    });

    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('private-bachata-demo');
    expect(serialized).not.toContain('週三私人課筆記');
    expect(serialized).not.toContain('不要外流');
    expect(serialized).not.toContain('hidden.mov');
    expect(serialized).not.toContain('oauth_secret_code');
    expect(snapshot.pathname).toBe('/');
    expect(snapshot.viewport).toEqual({ width: 390, height: 844, devicePixelRatio: 2 });
    expect(snapshot.playback.referenceTimeSec).toBe(12.346);

    const markdown = formatDevFeedbackMarkdown(snapshot);
    expect(markdown).toContain('## Dance Stamp Dev Feedback Snapshot');
    expect(markdown).toContain('- **Category**: `audio-sync`');
    expect(markdown).toContain('- **Viewport**: `390x844` (`dpr=2`)');
    expect(markdown).toContain('````text');
    expect(markdown).toContain('### Recent Errors (3 shown, 1 dropped)');
    expect(markdown).toContain('/beats.js:88:3');

    ring.clear();
    expect(ring.snapshot()).toEqual({ entries: [], totalCaptured: 0, droppedCount: 0 });
  });

  test('正式網域零開銷，本機掛載支援 Escape 關閉、焦點歸還、剪貼簿複製與全選退路', async () => {
    const originalConsoleError = console.error;
    const originalOption = (globalThis as any).Option;
    (globalThis as any).Option = class {
      text: string;
      value: string;
      constructor(text: string, value: string) {
        this.text = text;
        this.value = value;
      }
    };

    try {
      const prodDoc = new FakeDocument();
      const prodListeners: string[] = [];
      const prodWin: any = {
        location: { hostname: 'dance-stamp.example.com', pathname: '/', search: '' },
        innerWidth: 1280,
        innerHeight: 800,
        devicePixelRatio: 1,
        performance: { now: () => 100 },
        addEventListener(type: string) {
          prodListeners.push(type);
        },
        removeEventListener() {},
      };

      const inert = mountDevFeedback({
        getState: () => ({ screen: 'workspace' }),
        windowObject: prodWin,
        documentObject: prodDoc as unknown as Document,
      });
      expect(inert).toBeNull();
      expect(prodListeners).toEqual([]);
      expect(prodDoc.getElementById('dev-feedback-open')).toBeNull();
      expect(prodDoc.getElementById('dev-feedback-dialog')).toBeNull();
      expect(console.error).toBe(originalConsoleError);

      // 本機環境啟用與完整互動生命週期
      const devDoc = new FakeDocument();
      const winListeners = new Map<string, (event: any) => void>();
      let copiedText = '';
      let shouldFailClipboard = false;
      const devWin: any = {
        location: { hostname: 'localhost', pathname: '/', search: '' },
        innerWidth: 1280,
        innerHeight: 720,
        devicePixelRatio: 2,
        performance: { now: () => 3200 },
        navigator: {
          clipboard: {
            async writeText(text: string) {
              if (shouldFailClipboard) throw new Error('Clipboard blocked');
              copiedText = text;
            },
          },
        },
        addEventListener(type: string, fn: (event: any) => void) {
          winListeners.set(type, fn);
        },
        removeEventListener(type: string) {
          winListeners.delete(type);
        },
      };

      const previousHtmlElement = (globalThis as any).HTMLElement;
      (globalThis as any).HTMLElement = FakeElement;
      const silenceConsole = (..._args: unknown[]) => {};
      console.error = silenceConsole;

      try {
        const mounted = mountDevFeedback({
          getState: () => ({
            screen: 'workspace',
            uiMode: 'comparison-only',
            stage: 'idle',
            audioPath: 'media-element',
          }),
          windowObject: devWin,
          documentObject: devDoc as unknown as Document,
          maxErrors: 5,
        });
        expect(mounted).not.toBeNull();

        const trigger = devDoc.getElementById('dev-feedback-open')!;
        const dialog = devDoc.getElementById('dev-feedback-dialog')!;
        const note = devDoc.getElementById('dev-feedback-note')!;
        const copyBtn = devDoc.getElementById('dev-feedback-copy')!;
        const output = devDoc.getElementById('dev-feedback-output')!;
        const status = devDoc.getElementById('dev-feedback-status')!;

        // 模擬本機錯誤並驗證自動收納與清洗
        console.error('Simulated sync glitch on sample_take.mov');
        winListeners.get('unhandledrejection')?.({ reason: new Error('Promise rejected token=secret_xyz') });

        trigger.focus();
        expect(devDoc.activeElement).toBe(trigger);
        await trigger.dispatch('click');
        expect(dialog.open).toBe(true);
        expect(devDoc.activeElement).toBe(note);
        expect(output.value).toContain('[redacted-file]');
        expect(output.value).toContain('[redacted-secret]');

        // 填寫備註並一鍵複製成功
        note.value = '疊影切換後時間尺焦點偏移';
        await note.dispatch('input');
        await copyBtn.dispatch('click');
        expect(copiedText).toContain('疊影切換後時間尺焦點偏移');
        expect(status.textContent).toContain('已複製');

        // 剪貼簿權限遭拒時自動選取唯讀文字框退路
        shouldFailClipboard = true;
        await copyBtn.dispatch('click');
        expect(output.selected).toBe(true);
        expect(devDoc.activeElement).toBe(output);
        expect(status.textContent).toContain('全選');

        // 按下 Escape 關閉並將焦點乾淨歸還給開啟前的按鈕
        await dialog.dispatch('cancel');
        expect(dialog.open).toBe(false);
        expect(devDoc.activeElement).toBe(trigger);

        mounted?.dispose();
        expect(winListeners.size).toBe(0);
        expect(console.error).toBe(silenceConsole);
      } finally {
        (globalThis as any).HTMLElement = previousHtmlElement;
      }
    } finally {
      console.error = originalConsoleError;
      (globalThis as any).Option = originalOption;
    }
  });

  test('資源白名單與零外部連線／零 innerHTML 契約', () => {
    expect(webFiles).toContain('dev-feedback.js');
    const root = resolve(import.meta.dir, '../..');
    const source = readFileSync(resolve(root, 'web/dev-feedback.js'), 'utf8');
    expect(source).not.toContain('innerHTML');
    expect(source).not.toContain('fetch(');
    expect(source).not.toContain('XMLHttpRequest');
    expect(source).not.toContain('sendBeacon');
  });
});
