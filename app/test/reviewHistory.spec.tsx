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
