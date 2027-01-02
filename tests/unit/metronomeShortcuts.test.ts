/* 檔案用途：驗證節拍器鍵盤快捷鍵與輸入元件／修飾鍵／無障礙狀態保護。所在層：純介面單元測試。主要關聯：web/metronome-shortcuts.js、web/metronome.html。 */

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveMetronomeShortcut } from '../../web/metronome-shortcuts.js';

test('Space、T 與 ArrowUp／ArrowDown（含 Shift）正確映射為節拍器操作', () => {
  expect(resolveMetronomeShortcut({ code: 'Space', key: ' ', target: { tagName: 'BODY' } })).toEqual({ type: 'toggle' });
  expect(resolveMetronomeShortcut({ key: 't', target: { tagName: 'BODY' } })).toEqual({ type: 'tap' });
  expect(resolveMetronomeShortcut({ key: 'T', shiftKey: true, target: { tagName: 'DIV' } })).toEqual({ type: 'tap' });
  expect(resolveMetronomeShortcut({ key: 'ArrowUp', target: { tagName: 'BODY' } })).toEqual({ type: 'adjustBpm', delta: 1 });
  expect(resolveMetronomeShortcut({ key: 'ArrowDown', target: { tagName: 'BODY' } })).toEqual({ type: 'adjustBpm', delta: -1 });
  expect(resolveMetronomeShortcut({ key: 'ArrowUp', shiftKey: true, target: { tagName: 'BODY' } })).toEqual({ type: 'adjustBpm', delta: 5 });
  expect(resolveMetronomeShortcut({ key: 'ArrowDown', shiftKey: true, target: { tagName: 'BODY' } })).toEqual({ type: 'adjustBpm', delta: -5 });
});

test('焦點在 input、select、textarea、contentEditable、連結或媒體元件時不得攔截快捷鍵', () => {
  const blockedTargets = [
    { tagName: 'INPUT' },
    { tagName: 'SELECT' },
    { tagName: 'TEXTAREA' },
    { tagName: 'A' },
    { tagName: 'VIDEO' },
    { tagName: 'AUDIO' },
    { tagName: 'DIV', isContentEditable: true },
    { tagName: 'DIV', contentEditable: 'true' },
    { tagName: 'DIV', contentEditable: '' },
    { tagName: 'SPAN', closest: (selector: string) => selector.includes('contenteditable') ? { tagName: 'DIV' } : null },
    { tagName: 'BUTTON', closest: (selector: string) => selector.includes('dialog') ? { tagName: 'DIALOG' } : null },
  ];
  for (const target of blockedTargets) {
    for (const event of [
      { code: 'Space', key: ' ', target },
      { key: 't', target },
      { key: 'ArrowUp', target },
      { key: 'ArrowDown', shiftKey: true, target },
    ]) {
      expect(resolveMetronomeShortcut(event)).toBeNull();
    }
  }
  // 焦點停在按鈕時，空白鍵保留原生按鈕點擊以避免雙重切換；點拍與增減 BPM 仍可操作。
  expect(resolveMetronomeShortcut({ code: 'Space', key: ' ', target: { tagName: 'BUTTON' } })).toBeNull();
  expect(resolveMetronomeShortcut({ key: 't', target: { tagName: 'BUTTON' } })).toEqual({ type: 'tap' });
  expect(resolveMetronomeShortcut({ key: 'ArrowUp', target: { tagName: 'BUTTON' } })).toEqual({ type: 'adjustBpm', delta: 1 });
});

test('組合修飾鍵、IME 組字中、長按重複或無關按鍵皆安全忽略', () => {
  const body = { tagName: 'BODY' };
  expect(resolveMetronomeShortcut({ code: 'Space', key: ' ', isComposing: true, target: body })).toBeNull();
  expect(resolveMetronomeShortcut({ key: 'ArrowDown', isComposing: true, target: body })).toBeNull();
  expect(resolveMetronomeShortcut({ key: 't', keyCode: 229, target: body })).toBeNull();
  expect(resolveMetronomeShortcut({ code: 'Space', key: ' ', repeat: true, target: body })).toBeNull();
  expect(resolveMetronomeShortcut({ key: 't', ctrlKey: true, target: body })).toBeNull();
  expect(resolveMetronomeShortcut({ key: 't', metaKey: true, target: body })).toBeNull();
  expect(resolveMetronomeShortcut({ key: 'ArrowUp', altKey: true, target: body })).toBeNull();
  expect(resolveMetronomeShortcut({ key: 'Escape', target: body })).toBeNull();
  expect(resolveMetronomeShortcut(null)).toBeNull();
});

test('metronome.html 保留必要無障礙屬性（aria-pressed 與 role=status）', () => {
  const html = readFileSync(resolve(import.meta.dir, '../../web/metronome.html'), 'utf8');
  expect(html).toContain('id="toggle" type="button" class="primary" aria-pressed="false"');
  expect(html).toContain('id="play-status" role="status"');
  expect(html).toContain('id="tap-status" class="hint" role="status"');
});
