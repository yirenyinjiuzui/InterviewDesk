// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../src/i18n';
import { ReviewHistory } from '../src/components/ReviewHistory';
import type { StoredSession } from '../shared/protocol';

const session = (id: string, name: string, createdAt: number, text: string): StoredSession => ({
  id, name, createdAt, turns: [],
  segments: [{ id: 1, text, startTs: 1, endTs: 2, speaker: 'me' }],
  resumeText: 'PRIVATE RESUME', jdText: 'PRIVATE JD'
});

it('finds stopped history by name and UTC+8 creation date, then reviews only the chosen transcript', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const oldShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  const rootNode = document.createElement('div'); document.body.append(rootNode);
  const root = createRoot(rootNode);
  const sessions = [
    session('a', 'Ａｌｐｈａ', Date.parse('2026-12-09T16:00:00Z'), 'SYNTHETIC A'),
    session('b', 'Alpha', Date.parse('2026-12-09T15:59:00Z'), 'SYNTHETIC B'),
    { ...session('c', 'Alpha written', 1, 'PRIVATE WRITTEN'), workspace: 'written' as const },
    { ...session('d', 'Alpha empty', 1, 'PRIVATE EMPTY'), segments: [] },
    { ...session('e', 'Notes only', Date.parse('2026-12-09T16:01:00Z'), 'PRIVATE NOTE TRANSCRIPT'), segments: [], reviewNote: 'MY SAVED REFLECTION\n  下一步：虚构练习' },
  ];
  const before = structuredClone(sessions);
  let clipboardText = 'Old unrelated clipboard';
  const writeText = vi.fn(async (text: string) => { clipboardText = text; });
  const readText = vi.fn(async () => clipboardText.replace(/\n/g, '\r\n'));
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, readText } });

  const render = async (recording = false, lang: 'zh'|'en' = 'zh') => act(async () => root.render(<I18nProvider lang={lang}><ReviewHistory sessions={sessions} recording={recording}/></I18nProvider>));
  const click = async (label: string, parent = rootNode) => act(async () => [...parent.querySelectorAll('button')].find(b => b.textContent === label)!.click());
  const fill = async (selector: string, value: string, parent = rootNode) => act(async () => {
    const input = parent.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  try {
    await render(true); expect(rootNode.querySelector('button')).toBeNull();
    await render(); await click('复盘：历史查找');
    expect(rootNode.textContent).toContain('匹配 3 场');
    expect(rootNode.textContent).not.toContain('MY SAVED REFLECTION');
    await fill('input[type=search]', 'REFLECTION');
    expect(rootNode.textContent).toContain('匹配 0 场');
    const scope = rootNode.querySelector<HTMLSelectElement>('select')!;
    await act(async () => { scope.value = 'notes'; scope.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(rootNode.textContent).toContain('匹配 1 场');
    expect(rootNode.textContent).not.toContain('MY SAVED REFLECTION');
    await fill('input[type=search]', 'ＳＡＶＥＤ');
    expect(rootNode.textContent).toContain('匹配 1 场');
    await fill('input[type=date]', '2026-12-09');
    expect(rootNode.textContent).toContain('匹配 0 场');
    await fill('input[type=date]', '2026-12-10');
    expect(rootNode.textContent).toContain('匹配 1 场');
    await click('Notes only');
    expect(rootNode.textContent).toContain('MY SAVED REFLECTION');
    expect(rootNode.textContent).not.toContain('复盘：搜索转录');
    expect(rootNode.textContent).not.toContain('PRIVATE');
    expect(rootNode.textContent).not.toContain('Alpha written');
    expect(rootNode.textContent).not.toContain('Alpha empty');
    expect(rootNode.textContent).not.toContain('SYNTHETIC A');
    expect(writeText).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
    await click('复制已保存笔记');
    expect(writeText).toHaveBeenCalledExactlyOnceWith('MY SAVED REFLECTION\n  下一步：虚构练习');
    expect(rootNode.textContent).toContain('已复制本场已保存笔记');
    writeText.mockResolvedValueOnce(undefined);
    clipboardText = 'Old unrelated clipboard';
    await click('复制已保存笔记');
    expect(rootNode.textContent).toContain('未能确认复制成功');
    expect(rootNode.textContent).not.toContain(clipboardText);
    writeText.mockRejectedValueOnce(new Error('Synthetic clipboard failure'));
    await click('复制已保存笔记');
    expect(rootNode.textContent).toContain('未能复制已保存笔记');
    await click('清除筛选');
    expect(rootNode.textContent).not.toContain('未能复制已保存笔记');
    expect(rootNode.textContent).not.toContain('复制已保存笔记');
    expect(scope.value).toBe('name');
    await fill('input[type=search]', ' ALPHA ');
    expect(rootNode.textContent).toContain('匹配 2 场');
    await fill('input[type=date]', '2026-12-10');
    expect(rootNode.textContent).toContain('匹配 1 场');
    await click('Ａｌｐｈａ'); await click('复盘：搜索转录');
    const detail = rootNode.querySelectorAll('dialog')[1] as HTMLDialogElement;
    await fill('input[type=search]', 'SYNTHETIC', detail as unknown as HTMLDivElement);
    expect(detail.textContent).toContain('SYNTHETIC A');
    expect(detail.textContent).not.toContain('SYNTHETIC B');
    expect(detail.textContent).not.toContain('PRIVATE');
    await act(async () => detail.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true })));
    expect(rootNode.querySelectorAll('dialog')).toHaveLength(1);
    await click('清除筛选'); expect(rootNode.textContent).toContain('匹配 3 场');
    await click('Alpha'); await click('复盘：搜索转录');
    const other = rootNode.querySelectorAll('dialog')[1] as HTMLDialogElement;
    await fill('input[type=search]', 'SYNTHETIC', other as unknown as HTMLDivElement);
    expect(other.textContent).toContain('SYNTHETIC B');
    expect(other.textContent).not.toContain('SYNTHETIC A');
    await render(true);
    expect(rootNode.querySelector('dialog')).toBeNull();
    await render(false, 'en'); await click('Review: find history');
    expect(rootNode.textContent).toContain('3 matches');
    expect(rootNode.textContent).not.toContain('MY SAVED REFLECTION');
    expect(sessions).toEqual(before);
  } finally {
    await act(async () => root.unmount()); rootNode.remove();
    if (oldShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', oldShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
    vi.unstubAllGlobals();
  }
});

it('moves keyboard focus to the first newly shown session on each page, including the final page', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const oldShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  const rootNode = document.createElement('div'); document.body.append(rootNode);
  const root = createRoot(rootNode);
  const sessions = Array.from({length: 105}, (_, i) => ({
    ...session(String(i), 'Fictional ' + (i + 1), 10000 - i, 'Synthetic'),
    reviewNote: 'Saved note ' + (i + 1),
  }));
  const before = structuredClone(sessions);
  const button = (text: string) => [...rootNode.querySelectorAll('button')].find(b => b.textContent === text);
  const activate = async (text: string) => {
    const target = button(text)!;
    target.focus();
    await act(async () => target.click());
  };
  try {
    await act(async () => root.render(<I18nProvider lang="en"><ReviewHistory sessions={sessions} recording={false}/></I18nProvider>));
    await activate('Review: find history');
    expect(button('Fictional 50')).toBeDefined();
    expect(button('Fictional 51')).toBeUndefined();
    await activate('Fictional 1');
    await activate('Show more');
    expect(document.activeElement).toBe(button('Fictional 51'));
    expect(button('Fictional 100')).toBeDefined();
    expect(button('Fictional 101')).toBeUndefined();
    expect(button('Fictional 1')?.getAttribute('aria-pressed')).toBe('true');
    expect(rootNode.textContent).toContain('Saved note 1');
    await activate('Show more');
    expect(document.activeElement).toBe(button('Fictional 101'));
    expect(button('Fictional 105')).toBeDefined();
    expect(button('Show more')).toBeUndefined();
    await activate('Fictional 101');
    expect(rootNode.textContent).toContain('Saved note 101');
    expect(rootNode.querySelectorAll('[aria-label="Selected session"]')).toHaveLength(1);
    expect(rootNode.querySelector('[aria-label="Selected session"] p')?.textContent).toBe('Saved note 101');
    await activate('Close');
    expect(document.activeElement).toBe(button('Review: find history'));
    expect(sessions).toEqual(before);
  } finally {
    await act(async () => root.unmount()); rootNode.remove();
    if (oldShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', oldShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
  }
});

it('exposes dates for two identically named review buttons without exposing notes before selection', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const sessions = [
    {...session('older', 'Fictional Interview', Date.parse('2026-12-08T13:00:00Z'), 'Original A'), reviewNote: 'Saved note A'},
    {...session('newer', 'Fictional Interview', Date.parse('2026-12-09T16:00:00Z'), 'Original B'), reviewNote: 'Saved note B'},
  ];
  const previous = structuredClone(sessions);
  try {
    await act(async () => root.render(<I18nProvider lang="en"><ReviewHistory sessions={sessions} recording={false}/></I18nProvider>));
    await act(async () => element.querySelector('button')!.click());
    const matches = [...element.querySelectorAll('ul button')];
    expect(matches.map(button => button.textContent)).toEqual(['Fictional Interview', 'Fictional Interview']);
    const descriptionIds = matches.map(button => button.getAttribute('aria-describedby'));
    expect(descriptionIds.every(Boolean)).toBe(true);
    expect(new Set(descriptionIds).size).toBe(2);
    const descriptions = descriptionIds.map(id => document.getElementById(id!)?.textContent);
    expect(descriptions).toEqual([
      '2026-12-10T00:00:00.000+08:00 · 1 segments · Personal notes',
      '2026-12-08T21:00:00.000+08:00 · 1 segments · Personal notes',
    ]);
    expect(element.textContent).not.toMatch(/Saved note [AB]|Original [AB]/);
    matches[1].focus();
    expect(document.activeElement).toBe(matches[1]);
    await act(async () => matches[1].click());
    expect(matches[1].getAttribute('aria-pressed')).toBe('true');
    expect(element.textContent).toContain('Saved note A');
    expect(element.textContent).not.toContain('Saved note B');
    expect(sessions).toEqual(previous);
  } finally {
    await act(async () => root.unmount());
    element.remove();
    if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
  }
});

it('finds sessions using only transcript originals, then opens the chosen transcript at that keyword', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const keyword = 'violet sample';
  const sessions = [
    session('a', 'Same interview', Date.parse('2026-12-09T15:59Z'), 'A Ｖｉｏｌｅｔ sample RESULT'),
    session('b', 'Same interview', Date.parse('2026-12-09T16:00Z'), 'B violet sample RESULT'),
    { ...session('notes', keyword, 2, 'UNRELATED ORIGINAL'), reviewNote: keyword,
      segments: [{ text: 'UNRELATED ORIGINAL', translation: keyword, id: 1, startTs: 0, endTs: 1 }] },
    { ...session('written', 'Written', 3, keyword), workspace: 'written' as const },
  ];
  const snapshot = structuredClone(sessions);
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  const click = async (name: string, within: ParentNode = container) => act(async () =>
    [...within.querySelectorAll('button')].find(b => b.textContent === name)!.click());
  const fill = async (selector: string, value: string) => act(async () => {
    const input = container.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    await act(async () => root.render(<I18nProvider lang="en"><ReviewHistory sessions={sessions} recording={false}/></I18nProvider>));
    await click('Review: find history');
    const scope = container.querySelector('select')!;
    expect([...scope.options].map(o => o.textContent)).toContain('Transcript originals');
    await act(async () => { scope.value = 'transcript'; scope.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.textContent).toContain('Enter a keyword');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await fill('input[type="search"]', '　ＶＩＯＬＥＴ sample  ');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.textContent).not.toMatch(/RESULT|UNRELATED|Written|PRIVATE/);
    await fill('input[type="date"]', '2026-12-10');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    await click('Same interview');
    await click('Review: search transcript');
    const transcript = container.querySelectorAll('dialog')[1]!;
    expect(transcript.querySelector('mark')?.textContent).toBe(keyword);
    expect(transcript.textContent).toContain('B violet sample RESULT');
    expect(transcript.textContent).not.toMatch(/A Ｖｉｏｌｅｔ|PRIVATE|UNRELATED/);
    await click('Close', transcript);
    expect(container.querySelectorAll('dialog')).toHaveLength(1);
    expect(container.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('　ＶＩＯＬＥＴ sample  ');
    await fill('input[type="search"]', 'no matching text');
    expect(container.textContent).toContain('0 matches');
    expect(container.querySelectorAll('[aria-label="Selected session"]')).toHaveLength(0);
    await click('Clear filters');
    expect(scope.value).toBe('name');
    expect(sessions).toEqual(snapshot);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount()); container.remove();
    if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
  }
});
