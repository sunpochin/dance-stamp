/* 檔案用途：驗證本機開發專用回饋快照的主機閘門、隱私清洗、環狀錯誤緩衝區與無障礙對話框契約。所在層：純邏輯與輕量 DOM 單元測試。主要關聯：web/dev-feedback.js、scripts/web-assets.ts。 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { webFiles } from '../../scripts/web-assets';
import { presetLoupe } from '../../web/zoom-loupe.js';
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

interface FakeWindow {
  location: { hostname: string; pathname: string; search: string };
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  performance: { now: () => number };
  navigator?: {
    clipboard?: {
      writeText: (text: string) => Promise<void>;
    };
  };
  addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => void;
  removeEventListener: (type: string) => void;
}

type DevFeedbackHandle = NonNullable<ReturnType<typeof mountDevFeedback>>;

function isDevFeedbackHandle(value: unknown): value is DevFeedbackHandle {
  if (value === null || typeof value !== 'object') return false;
  return (
    typeof Reflect.get(value, 'open') === 'function'
    && typeof Reflect.get(value, 'close') === 'function'
    && typeof Reflect.get(value, 'refresh') === 'function'
    && typeof Reflect.get(value, 'getSnapshot') === 'function'
    && typeof Reflect.get(value, 'getMarkdown') === 'function'
    && typeof Reflect.get(value, 'dispose') === 'function'
  );
}

// 以具型別轉接器隔離精簡 FakeWindow／FakeDocument，避免在測試中散布 as unknown as Document 強制轉型。
function mountWithFakeDom(options: {
  getState: () => Record<string, unknown>;
  windowObject: FakeWindow;
  documentObject: FakeDocument;
  maxErrors?: number;
}): DevFeedbackHandle | null {
  const result: unknown = Reflect.apply(mountDevFeedback, undefined, [options]);
  if (result === null) return null;
  if (!isDevFeedbackHandle(result)) {
    throw new Error('mountDevFeedback returned an unexpected handle shape');
  }
  return result;
}

// 以 descriptor 暫存並還原 globalThis 屬性，避免留下多餘的 undefined 自身屬性或使用 as any。
function replaceGlobal(name: 'Option' | 'HTMLElement', value: unknown): () => void {
  const hadOwn = Object.prototype.hasOwnProperty.call(globalThis, name);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
    enumerable: descriptor?.enumerable ?? false,
  });
  return () => {
    if (hadOwn && descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      Reflect.deleteProperty(globalThis, name);
    }
  };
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
    expect(sanitizePathname(`${syntheticHomePath}?secret=1`)).toBe('/[redacted]');
    expect(sanitizePathname('/clips/my-lesson.mp4')).toBe('/[redacted]');
    expect(sanitizePathname('/clips/私人課程.mp4')).toBe('/[redacted]');
    expect(sanitizePathname('/clips/My Private Lesson.mov')).toBe('/[redacted]');
    // 單層非白名單路徑（Unicode、百分比編碼、含空白尾詞與反引號）一律遮罩為 /[redacted]，防止路徑內容或 Markdown 圍欄外洩。
    expect(sanitizePathname('/私人課程筆記')).toBe('/[redacted]');
    expect(sanitizePathname('/%E7%A7%81%E4%BA%BA%E8%AA%B2%E7%A8%8B')).toBe('/[redacted]');
    expect(sanitizePathname('/My%20Private%20Lesson')).toBe('/[redacted]');
    expect(sanitizePathname('/clips/My Private Lesson')).toBe('/[redacted]');
    expect(sanitizePathname('/route`injected`')).toBe('/[redacted]');

    const dirtyError = [
      'DecodeError on blob:http://localhost:4174/550e8400-e29b-41d4-a716-446655440000',
      `file=${syntheticHomePath}`,
      'backup=my-notes.dance-stamp.json',
      `auth=${syntheticBearer}`,
      `pat=${syntheticGithubToken}`,
      'api_key=super_secret_987',
      'contact=tester@example.com',
      'at http://localhost:4174/main.js?cache=1#hash:142:8',
      'query=http://localhost:4174/beats.js?token=secret_query_val:12:3',
      'remote=https://example.test/private-bundle.js:1:2',
      'wrapped=blob:http://localhost:4174/secret-wrapped.js:1:2',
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
    expect(cleaned).not.toContain('secret_query_val');
    expect(cleaned).not.toContain('private-bundle.js');
    expect(cleaned).not.toContain('secret-wrapped.js');
    expect(cleaned).not.toContain('upload_id=xyz987');
    expect(cleaned).toContain('/main.js:142:8');
    expect(cleaned).toContain('/beats.js:12:3');
    expect(cleaned).toContain('[redacted]');
    // 確認二次淨化具備冪等性（環狀緩衝區匯入快照時會再度清洗）。
    expect(sanitizeErrorText(cleaned)).toBe(cleaned);

    // 確認 Blob／File 與一般物件不會被展開洩漏原檔名或筆記正文。
    const blobArg = new Blob(['synthetic'], { type: 'video/mp4' });
    Object.defineProperty(blobArg, 'name', { value: 'secret-student-take.mp4' });
    expect(formatCapturedArg(blobArg)).toBe('[Blob]');
    expect(formatCapturedArg({ title: '私人課程筆記', note: '秘密內容', originalName: 'class.mov' })).toBe('[Object]');
    const capturedTypeError = formatCapturedArg(new TypeError('Failed reading lesson_take.mp4'));
    expect(capturedTypeError).toContain('TypeError:');
    expect(capturedTypeError).not.toContain('lesson_take');
    expect(capturedTypeError).toContain('[redacted]');
  });

  test('審查回歸：中文／含空白檔名、JSON 帶引號機密、多行筆記遮罩保留換行與線性耗時', () => {
    // 涵蓋 LKoXR、LKpG9：Unicode 與含空白／括號／gif 檔名不可殘留。
    const filenameSamples = [
      '無法解碼 私人課程.mp4',
      '無法解碼 私人課程.json',
      '私人課程.mov',
      '無法開啟 私人課程.gif',
      'Cannot open My Private Lesson (1).mp4',
      '讀取失敗 週三Salsa 練習 (2).m4v',
    ];
    for (const sample of filenameSamples) {
      const cleaned = sanitizeErrorText(sample);
      expect(cleaned).not.toContain('私人課程');
      expect(cleaned).not.toContain('Private Lesson');
      expect(cleaned).not.toContain('Salsa');
      expect(cleaned).not.toMatch(/\.(?:mp4|json|mov|gif|m4v)/i);
      expect(cleaned).toContain('[redacted]');
    }

    // 涵蓋 LKpG3：JSON 帶雙引號／單引號／跳脫引號之機密鍵值皆完整遮罩，且保留非敏感欄位。
    const jsonError = sanitizeErrorText('{"access_token":"synthetic-value","ok":true}');
    expect(jsonError).not.toContain('access_token');
    expect(jsonError).not.toContain('synthetic-value');
    expect(jsonError).toContain('"ok":true');

    const singleQuotedJson = sanitizeErrorText("{'api_key': 'synthetic-key-123'}");
    expect(singleQuotedJson).not.toContain('api_key');
    expect(singleQuotedJson).not.toContain('synthetic-key-123');

    const escapedJson = sanitizeErrorText('{"client_secret":"abc\\"def","code":"oauth_synthetic"}');
    expect(escapedJson).not.toContain('client_secret');
    expect(escapedJson).not.toContain('abc');
    expect(escapedJson).not.toContain('def');
    expect(escapedJson).not.toContain('oauth_synthetic');

    // 涵蓋字串化／跳脫引號 JSON 鍵值與偽造 IPv6 loopback 主機（[::1]evil.com）。
    const stringifiedToken = sanitizeErrorText('{\\"access_token\\":\\"synthetic-escaped-val\\",\\"ok\\":true}');
    expect(stringifiedToken).not.toContain('access_token');
    expect(stringifiedToken).not.toContain('synthetic-escaped-val');
    expect(stringifiedToken).toContain('\\"ok\\":true');

    const stringifiedCode = sanitizeErrorText('{\\"code\\":\\"oauth_secret\\",\\"ok\\":true}');
    expect(stringifiedCode).not.toContain('oauth_secret');
    expect(stringifiedCode).not.toContain('\\"code\\"');
    expect(stringifiedCode).toContain('\\"ok\\":true');

    const stringifiedClientSecret = sanitizeErrorText('{\\"client_secret\\":\\"synthetic-escaped-secret\\",\\"ok\\":true}');
    expect(stringifiedClientSecret).not.toContain('client_secret');
    expect(stringifiedClientSecret).not.toContain('synthetic-escaped-secret');
    expect(stringifiedClientSecret).toContain('\\"ok\\":true');

    // 涵蓋 path/query/hash 含冒號 URL 與句末標點邊界，不可因冒號提早截斷而外洩尾段機密。
    const colonUrlError = sanitizeErrorText([
      'p=https://example.test/path/with:colon/secret_path_tail',
      'q=https://example.test/view?redirect=urn:secret_query_tail',
      'h=https://example.test/view#section:secret_hash_tail',
      'local=http://localhost:4174/main.js?redirect=urn:secret_val',
      'localPathColon=http://localhost:4174/path:colon/main.js:1:2',
      'at [http://localhost:4174/main.js:142:8], and (https://example.test/a:b?c=urn:punct_tail).',
    ].join(' '));
    expect(colonUrlError).not.toContain('with:colon');
    expect(colonUrlError).not.toContain('secret_path_tail');
    expect(colonUrlError).not.toContain('secret_query_tail');
    expect(colonUrlError).not.toContain('secret_hash_tail');
    expect(colonUrlError).not.toContain('urn:');
    expect(colonUrlError).not.toContain('secret_val');
    expect(colonUrlError).not.toContain('path:colon');
    expect(colonUrlError).not.toContain('a:b');
    expect(colonUrlError).not.toContain('punct_tail');
    expect(colonUrlError).toContain('local=/main.js');
    expect(colonUrlError).toContain('[/main.js:142:8],');
    expect(colonUrlError).toContain(').');

    const stringifiedSingleQuote = sanitizeErrorText("{\\'code\\':\\'oauth_secret_single\\',\\'ok\\':true}");
    expect(stringifiedSingleQuote).not.toContain('oauth_secret_single');
    expect(stringifiedSingleQuote).toContain("\\'ok\\':true");

    // 涵蓋雙層 JSON.stringify（值內含跳脫引號 \\\" 與反斜線）及單引號跳脫變體，避免內層引號提早結束比對而外洩尾段。
    const doubleJson = JSON.stringify(JSON.stringify({
      client_secret: 'abc"secret_tail_123',
      code: 'oauth"code_tail_456',
      ok: true,
    }));
    const cleanedDoubleJson = sanitizeErrorText(doubleJson);
    expect(cleanedDoubleJson).not.toContain('client_secret');
    expect(cleanedDoubleJson).not.toContain('secret_tail_123');
    expect(cleanedDoubleJson).not.toContain('code_tail_456');
    expect(cleanedDoubleJson).not.toContain('oauth');
    expect(cleanedDoubleJson).toContain('\\"ok\\":true');

    const doubleJsonWithBackslash = JSON.stringify(JSON.stringify({
      client_secret: 'a\\b"secret_bs_tail',
      code: 'oauth\\b"code_bs_tail',
      ok: true,
    }));
    const cleanedDoubleJsonBs = sanitizeErrorText(doubleJsonWithBackslash);
    expect(cleanedDoubleJsonBs).not.toContain('secret_bs_tail');
    expect(cleanedDoubleJsonBs).not.toContain('code_bs_tail');
    expect(cleanedDoubleJsonBs).toContain('\\"ok\\":true');

    const doubleEscapedSingle = sanitizeErrorText("{\\'client_secret\\':\\'abc\\\\\\'secret_tail_single\\',\\'code\\':\\'oauth\\\\\\'code_tail_single\\',\\'ok\\':true}");
    expect(doubleEscapedSingle).not.toContain('secret_tail_single');
    expect(doubleEscapedSingle).not.toContain('code_tail_single');
    expect(doubleEscapedSingle).toContain("\\'ok\\':true");

    const spoofedIpv6 = sanitizeErrorText('at http://[::1]evil.com/main.js:1:2');
    expect(spoofedIpv6).not.toContain('evil.com');
    expect(spoofedIpv6).not.toContain('/main.js');
    expect(spoofedIpv6).toContain('[redacted]');

    const validIpv6 = sanitizeErrorText('at http://[::1]:4174/main.js:1:2');
    expect(validIpv6).toContain('/main.js:1:2');

    // 涵蓋 LKoXN、LKpG5：多行測試者筆記必須保留換行，並逐行遮罩檔名、signed URL、email 與 JSON 機密。
    const multiLineNote = [
      'Cannot open private-lesson.mp4',
      'https://example.test/download?signature=synthetic-value',
      '{"access_token":"synthetic-value"}',
      '聯絡測試者 tester@example.com，檔名 私人課程.mov',
    ].join('\n');
    const snapshot = buildDevFeedbackSnapshot({ note: multiLineNote });
    const noteLines = snapshot.note.split('\n');
    expect(noteLines).toHaveLength(4);
    expect(snapshot.note).not.toContain('private-lesson');
    expect(snapshot.note).not.toContain('example.test');
    expect(snapshot.note).not.toContain('signature=');
    expect(snapshot.note).not.toContain('access_token');
    expect(snapshot.note).not.toContain('synthetic-value');
    expect(snapshot.note).not.toContain('tester@example.com');
    expect(snapshot.note).not.toContain('私人課程');
    for (const line of noteLines) {
      expect(line).toContain('[redacted]');
    }

    const markdown = formatDevFeedbackMarkdown(snapshot);
    expect(markdown).not.toContain('private-lesson.mp4');
    expect(markdown).not.toContain('synthetic-value');
    expect(markdown).not.toContain('私人課程');

    // 確保重複括號鏈與長跳脫引號字串（含 50,000 連續反斜線）維持 O(N) 線性耗時（無 ReDoS）。
    const start = performance.now();
    expect(sanitizeErrorText('(a)'.repeat(5000) + '.mp4')).toBe('[redacted]');
    expect(sanitizeErrorText('{"access_token":"' + '\\a'.repeat(5000))).toContain('[redacted]');
    expect(sanitizeErrorText('{\\"access_token\\":\\"' + '\\\\a'.repeat(5000))).toContain('[redacted]');
    expect(sanitizeErrorText('{\\"code\\":\\"' + '\\\\a'.repeat(5000))).toContain('[redacted]');
    const manyBackslashes = '\\'.repeat(50000);
    expect(sanitizeErrorText('{\\"client_secret\\":\\"' + manyBackslashes)).toContain('[redacted]');
    expect(sanitizeErrorText('{\\"code\\":\\"' + manyBackslashes)).toContain('[redacted]');
    expect(sanitizeErrorText('{\\"code\\":\\"' + manyBackslashes + '"')).toContain('[redacted]');
    expect(performance.now() - start).toBeLessThan(150);
  });

  test('審查回歸（LKoXV）：main.js 的 loupePreset 正確區分 upper-frame 與 footwork', () => {
    const root = resolve(import.meta.dir, '../..');
    const mainSource = readFileSync(resolve(root, 'web/main.js'), 'utf8');
    const match = mainSource.match(/const activeLoupe = ([\s\S]*?)\?\.\[0\] \?\? 'custom';/);
    expect(match).not.toBeNull();
    const resolveActiveLoupe = (loupeState: ReturnType<typeof presetLoupe>) => {
      const loupePresetButtons = [
        ['full', 'loupe-full'],
        ['footwork', 'loupe-footwork'],
        ['upper-frame', 'loupe-upper-frame'],
      ] as const;
      return vm.runInNewContext(`(${match![1]}?.[0] ?? 'custom')`, {
        loupePresetButtons,
        presetLoupe,
        loupeState,
      });
    };

    expect(resolveActiveLoupe(presetLoupe('full'))).toBe('full');
    expect(resolveActiveLoupe(presetLoupe('footwork'))).toBe('footwork');
    expect(resolveActiveLoupe(presetLoupe('upper-frame'))).toBe('upper-frame');
    expect(resolveActiveLoupe({ ...presetLoupe('upper-frame'), zoom: 2.5 })).toBe('custom');
    expect(resolveActiveLoupe({ ...presetLoupe('footwork'), panX: 0.25 })).toBe('custom');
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
    expect(ringSnap.entries[1]?.message).toContain('[redacted]');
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
    const restoreOption = replaceGlobal(
      'Option',
      class {
        text: string;
        value: string;
        constructor(text: string, value: string) {
          this.text = text;
          this.value = value;
        }
      },
    );

    try {
      const prodDoc = new FakeDocument();
      const prodListeners: string[] = [];
      const prodWin: FakeWindow = {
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

      const inert = mountWithFakeDom({
        getState: () => ({ screen: 'workspace' }),
        windowObject: prodWin,
        documentObject: prodDoc,
      });
      expect(inert).toBeNull();
      expect(prodListeners).toEqual([]);
      expect(prodDoc.getElementById('dev-feedback-open')).toBeNull();
      expect(prodDoc.getElementById('dev-feedback-dialog')).toBeNull();
      expect(console.error).toBe(originalConsoleError);

      // 本機環境啟用與完整互動生命週期
      const devDoc = new FakeDocument();
      const winListeners = new Map<string, (event: Record<string, unknown>) => void>();
      let copiedText = '';
      let shouldFailClipboard = false;
      const devWin: FakeWindow = {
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
        addEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
          winListeners.set(type, fn);
        },
        removeEventListener(type: string) {
          winListeners.delete(type);
        },
      };

      const restoreHtmlElement = replaceGlobal('HTMLElement', FakeElement);
      const silenceConsole = (..._args: unknown[]) => {};
      console.error = silenceConsole;

      try {
        const mounted = mountWithFakeDom({
          getState: () => ({
            screen: 'workspace',
            uiMode: 'comparison-only',
            stage: 'idle',
            audioPath: 'media-element',
          }),
          windowObject: devWin,
          documentObject: devDoc,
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
        expect(output.value).toContain('[redacted]');
        expect(output.value).not.toContain('sample_take.mov');
        expect(output.value).not.toContain('secret_xyz');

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

        // 受限瀏覽器環境中讀取 navigator.clipboard getter 若拋錯，必須攔截並退回全選文字框而不中斷流程。
        const getterDoc = new FakeDocument();
        const throwingNav = {};
        Object.defineProperty(throwingNav, 'clipboard', {
          get() {
            throw new Error('Clipboard getter blocked');
          },
        });
        const getterWin: FakeWindow = {
          location: { hostname: 'localhost', pathname: '/', search: '' },
          innerWidth: 1280,
          innerHeight: 720,
          devicePixelRatio: 1,
          performance: { now: () => 500 },
          navigator: throwingNav,
          addEventListener() {},
          removeEventListener() {},
        };
        const getterMounted = mountWithFakeDom({
          getState: () => ({ screen: 'workspace' }),
          windowObject: getterWin,
          documentObject: getterDoc,
        });
        expect(getterMounted).not.toBeNull();
        const getterCopyBtn = getterDoc.getElementById('dev-feedback-copy')!;
        const getterOutput = getterDoc.getElementById('dev-feedback-output')!;
        const getterStatus = getterDoc.getElementById('dev-feedback-status')!;
        await getterDoc.getElementById('dev-feedback-open')!.dispatch('click');
        await getterCopyBtn.dispatch('click');
        expect(getterOutput.selected).toBe(true);
        expect(getterDoc.activeElement).toBe(getterOutput);
        expect(getterStatus.textContent).toContain('全選');
        getterMounted?.dispose();
      } finally {
        restoreHtmlElement();
      }
    } finally {
      console.error = originalConsoleError;
      restoreOption();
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
