// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ReviewTranscriptSearch } from '../src/components/ReviewTranscriptSearch';
import { I18nProvider } from '../src/i18n';
import type { StoredSession } from '../shared/protocol';

const session: StoredSession = {
  id: 'a', name: 'Synthetic A', createdAt: 0, turns: [],
  resumeText: 'PRIVATE RESUME', jdText: 'PRIVATE JD',
  segments: [
    { id: 1, text: '测试 Alpha', speaker: 'me', startTs: 0, endTs: 1000 },
    { id: 2, text: 'ALPHA 测试', speaker: 'them', startTs: 1000, endTs: 2000 },
    { id: 3, text: 'unrelated', startTs: 2000, endTs: 3000, translation: 'alpha' },
  ],
};

it('searches only the selected stopped session, supports bilingual text, and clears on closing or recording', async () => {
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const show = vi.fn(function(this: HTMLDialogElement) { this.open = true; });
  const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: show });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const render = async (recording: boolean, value = session) => act(async () => root.render(
    <I18nProvider lang="zh"><ReviewTranscriptSearch key={value.id} session={value} recording={recording}/></I18nProvider>));
  const search = async (value: string) => act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const click = async (text: string) => act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === text)!.click());
  const original = structuredClone(session);
  try {
    await render(true);
    expect(container.querySelector('button')).toBeNull();
    await render(false); await click('复盘：搜索转录');
    expect(show).toHaveBeenCalledTimes(1);
    const labels = () => [...container.querySelectorAll('select option')].map(el => el.textContent);
    expect(labels()).toEqual(['全部说话人 (3)', '我 (1)', '对方 (1)', '说话人未标注 (1)']);
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await search('alpha');
    expect([...container.querySelectorAll('li mark')].map(mark => mark.textContent)).toEqual(['Alpha','ALPHA']);
    const writeText=vi.fn().mockResolvedValue(undefined);
    const readText=vi.fn().mockImplementation(async()=>writeText.mock.calls.at(-1)?.[0]??'');
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText,readText}});
    await click('复制当前显示的 2 段原文');
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied=writeText.mock.calls[0][0];
    expect(copied).toContain('当前显示的部分原文');
    expect(copied).toContain('测试 Alpha');
    expect(copied).toContain('ALPHA 测试');
    expect(copied).not.toContain('unrelated');
    expect(copied).not.toContain('PRIVATE RESUME');
    const offsetCheckbox=()=>[...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find(input=>input.parentElement?.textContent?.includes('UTC+08:00'))!;
    expect(offsetCheckbox().checked).toBe(false);
    await act(async()=>offsetCheckbox().click());
    expect(container.querySelector('li')?.textContent).toContain('1970-01-01T08:00:01.000+08:00');
    expect(container.textContent).not.toContain('已复制当前显示的原文');
    await click('复制当前显示的 2 段原文');
    expect(writeText.mock.calls.at(-1)?.[0]).toContain('UTC+08:00');
    expect(writeText.mock.calls.at(-1)?.[0]).toContain('[1970-01-01T08:00:01.000+08:00]');
    expect(writeText.mock.calls.at(-1)?.[0]).not.toContain('unrelated');
    await act(async()=>offsetCheckbox().click());
    expect(container.querySelector('li')?.textContent).toContain('1970-01-01T00:00:01.000Z');
    expect(container.textContent).not.toContain('已复制当前显示的原文');

    await click('选择要复制的片段');
    const selections=()=>[...container.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')];
    expect(selections()).toHaveLength(2);
    expect([...container.querySelectorAll('button')].some(b=>b.textContent?.startsWith('复制已选'))).toBe(false);
    await act(async()=>selections()[1].click());
    await click('复制已选 1 段原文');
    expect(writeText.mock.calls.at(-1)?.[0]).toContain('已选部分原文');
    expect(writeText.mock.calls.at(-1)?.[0]).toContain('ALPHA 测试');
    expect(writeText.mock.calls.at(-1)?.[0]).not.toContain('测试 Alpha');
    await search('测试');
    expect(selections().every(input=>!input.checked)).toBe(true);
    await click('取消选择片段');
    expect(selections()).toHaveLength(0);
    await search('alpha');
    // Explicit context reveals adjacent original segments only, not extra matches.
    const contextButton=(index:number)=>container.querySelectorAll('li')[index]?.querySelector<HTMLButtonElement>('button[data-context]')!;
    expect(container.textContent).not.toContain('unrelated');
    await act(async()=>contextButton(1).click());
    expect(container.textContent).toContain('unrelated');
    expect(container.textContent).toContain('仅供查看');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    await click('复制当前显示的 2 段原文');
    expect(writeText.mock.calls.at(-1)?.[0]).not.toContain('unrelated');
    await act(async()=>contextButton(1).click());
    expect(container.textContent).not.toContain('unrelated');
    await act(async()=>contextButton(0).click());
    expect(container.textContent).not.toContain('上一段');
    expect(container.textContent).toContain('下一段');
    await search('ALPHA 测试');
    expect(container.textContent).not.toContain('仅供查看');
    expect(container.textContent).not.toContain('unrelated');
    await search('alpha');

    expect(labels()).toEqual(['全部说话人 (2)', '我 (1)', '对方 (1)', '说话人未标注 (0)']);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('2');
    expect(container.textContent).toContain('测试 Alpha');
    expect(container.textContent).toContain('ALPHA 测试');
    expect(container.textContent).not.toContain('unrelated');
    expect(container.textContent).not.toContain('PRIVATE RESUME');
    const speakerFilter = async (value: string) => act(async () => {
      const select = container.querySelector<HTMLSelectElement>('select')!;
      expect(select).not.toBeNull();
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await speakerFilter('me');
    expect(labels()).toEqual(['全部说话人 (2)', '我 (1)', '对方 (1)', '说话人未标注 (0)']);
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('li')?.textContent).toContain('测试 Alpha');
    expect(container.textContent).not.toContain('已复制当前显示的原文');
    await click('复制当前显示的 1 段原文');
    expect(writeText.mock.calls.at(-1)?.[0]).not.toContain('ALPHA 测试');
    readText.mockResolvedValueOnce('old clipboard');
    await click('复制当前显示的 1 段原文');
    expect(container.textContent).toContain('未能确认复制成功');
    await speakerFilter('them');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('li')?.textContent).toContain('ALPHA 测试');
    await speakerFilter('unknown');
    expect([...container.querySelectorAll('button')].some(b=>b.textContent?.startsWith('复制当前显示的'))).toBe(false);
    expect(container.querySelectorAll('li')).toHaveLength(0); // translation is not searched
    await search('');
    expect(labels()).toEqual(['全部说话人 (3)', '我 (1)', '对方 (1)', '说话人未标注 (1)']);
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('li')?.textContent).toContain('unrelated');
    await speakerFilter('all');
    expect(container.querySelectorAll('li')).toHaveLength(0); // default blank search remains empty

    // Phrase search is the default; optional all-word search finds the
    // same words in reverse order within one segment, without changing text.
    await search('ＡＬＰＨＡ 测试');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('li')?.textContent).toContain('ALPHA 测试');
    const allWords = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => allWords().click());
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect([...container.querySelectorAll('li mark')].map(mark=>mark.textContent)).toEqual(['测试','Alpha','ALPHA','测试']);
    expect(labels()).toEqual(['全部说话人 (2)', '我 (1)', '对方 (1)', '说话人未标注 (0)']);
    await speakerFilter('me');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.querySelector('li')?.textContent).toContain('测试 Alpha');
    await click('复制当前显示的 1 段原文');
    expect(writeText.mock.calls.at(-1)?.[0]).toContain('测试 Alpha');
    expect(writeText.mock.calls.at(-1)?.[0]).not.toContain('ALPHA 测试');
    await act(async () => allWords().click());
    expect(container.querySelectorAll('li')).toHaveLength(0);
    expect(container.textContent).not.toContain('已复制当前显示的原文');
    await speakerFilter('all');
    await act(async () => allWords().click());
    await search('alpha unrelated');
    expect(container.querySelectorAll('li')).toHaveLength(0); // no cross-segment or translation matches
    await click('关闭'); await click('复盘：搜索转录');
    expect(allWords().checked).toBe(false);
    expect(offsetCheckbox().checked).toBe(false);
    await search('测试'); expect(container.querySelector('[role="status"]')?.textContent).toContain('2');
    await search('missing'); expect(container.querySelector('[role="status"]')?.textContent).toContain('0');
    await speakerFilter('them');
    await click('关闭'); expect(container.querySelector('dialog')).toBeNull();
    await click('复盘：搜索转录'); expect(container.querySelector('input')?.value).toBe(''); expect(container.querySelector('select')?.value).toBe('all');
    await search('alpha'); await speakerFilter('me'); await render(true); expect(container.querySelector('dialog')).toBeNull();
    await render(false); await click('复盘：搜索转录'); expect(container.querySelector('input')?.value).toBe(''); expect(container.querySelector('select')?.value).toBe('all');
    await render(false, { ...session, id: 'b', name: 'Synthetic B', segments: [{ id: 1, text: 'Beta', startTs: 1, endTs: 2 }] });
    await click('复盘：搜索转录'); await search('alpha');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('0');
    expect(container.textContent).not.toContain('测试 Alpha');
    expect(session).toEqual(original);
    await render(false, { ...session, id: 'large', segments: Array.from({length: 101}, (_, i) => ({
      id: i+1, text: `Ｆｉｃｔｉｏｎ ${i}`, startTs: i, endTs: i === 100 ? NaN : i,
    })) });
    await click('复盘：搜索转录');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await click('浏览全部原文');
    expect(container.querySelectorAll('li')).toHaveLength(50);
    expect(container.querySelectorAll('mark')).toHaveLength(0);
    await click('复制当前显示的 50 段原文');
    expect(writeText.mock.calls.at(-1)?.[0]).toContain('Ｆｉｃｔｉｏｎ 49');
    expect(writeText.mock.calls.at(-1)?.[0]).not.toContain('Ｆｉｃｔｉｏｎ 50');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('101');
    await click('显示更多（已显示 50 / 101）');
    expect(container.querySelectorAll('li')).toHaveLength(100);
    await click('选择要复制的片段');
    await act(async()=>selections()[99].click());
    await act(async()=>selections()[0].click());
    await act(async()=>contextButton(99).click());
    await act(async()=>allWords().click());
    expect(allWords().checked).toBe(true);
    expect(container.querySelectorAll('li')).toHaveLength(100);
    expect(selections()[99].checked).toBe(true);
    expect(contextButton(99).getAttribute('aria-expanded')).toBe('true');
    await search('　 ');
    expect(container.querySelectorAll('li')).toHaveLength(100);
    expect(selections()[0].checked).toBe(true);
    expect(contextButton(99).getAttribute('aria-expanded')).toBe('true');
    await click('复制已选 2 段原文');
    const selectedCopy=writeText.mock.calls.at(-1)?.[0]??'';
    expect(selectedCopy.indexOf('Ｆｉｃｔｉｏｎ 0')).toBeLessThan(selectedCopy.indexOf('Ｆｉｃｔｉｏｎ 99'));
    expect(selectedCopy).not.toContain('Ｆｉｃｔｉｏｎ 49');
    await click('取消选择片段');
    await click('隐藏全部原文');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await click('浏览全部原文');
    expect(container.querySelectorAll('li')).toHaveLength(50);
    await search('fiction');
    expect(container.querySelectorAll('mark')).toHaveLength(50);
    expect(container.querySelector('mark')?.textContent).toBe('Ｆｉｃｔｉｏｎ');
    await search('');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await click('浏览全部原文');
    await speakerFilter('unknown');
    await speakerFilter('all');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await click('浏览全部原文');
    await render(true, { ...session, id: 'large', segments: session.segments });
    expect(container.querySelector('dialog')).toBeNull();
    await render(false, { ...session, id: 'large', segments: Array.from({length: 101}, (_, i) => ({id:i+1,text:`Ｆｉｃｔｉｏｎ ${i}`,startTs:i,endTs:i===100?NaN:i})) });
    await click('复盘：搜索转录');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await click('浏览全部原文');
    await click('关闭');
    await click('复盘：搜索转录');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await search('fiction');
    expect(container.querySelector('[role="status"]')?.textContent).toContain('101');
    expect(labels()).toEqual(['全部说话人 (101)', '我 (0)', '对方 (0)', '说话人未标注 (101)']);
    expect(container.querySelectorAll('li')).toHaveLength(50);
    const more = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label)!;
    more('显示更多（已显示 50 / 101）').focus();
    await click('显示更多（已显示 50 / 101）');
    expect(container.querySelectorAll('li')).toHaveLength(100);
    expect(document.activeElement).toBe(container.querySelectorAll('li')[50]);
    expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
    more('显示更多（已显示 100 / 101）').focus();
    await click('显示更多（已显示 100 / 101）');
    expect(container.querySelectorAll('li')).toHaveLength(101);
    expect(document.activeElement).toBe(container.querySelectorAll('li')[100]);
    expect(more('显示更多（已显示 100 / 101）')).toBeUndefined();
    expect(container.textContent).toContain('时间未知');
    await speakerFilter('me');
    expect(container.querySelectorAll('li')).toHaveLength(0);
    await speakerFilter('unknown');
    expect(container.querySelectorAll('li')).toHaveLength(50); // changing speaker resets pagination
    const unicodeSource='cafe\u0301 ＡＬＰＨＡ <literal> oﬃce banana';
    await render(false,{ ...session,id:'unicode',segments:[{id:1,text:unicodeSource,startTs:1,endTs:2}] });
    await click('复盘：搜索转录');
    await search('CAFÉ alpha office');
    await act(async()=>allWords().click());
    expect([...container.querySelectorAll('li mark')].map(mark=>mark.textContent)).toEqual(['cafe\u0301','ＡＬＰＨＡ','oﬃce']);
    expect(container.querySelector('li p')?.textContent).toBe(unicodeSource);
    expect(container.querySelector('literal')).toBeNull();
    await click('复制当前显示的 1 段原文');
    expect(writeText.mock.calls.at(-1)?.[0]).toContain(unicodeSource);
    await search('ana');
    expect(container.querySelector('mark')?.textContent).toBe('anana');
    await search('<literal>');
    expect(container.querySelector('mark')?.textContent).toBe('<literal>');
    expect(container.querySelector('literal')).toBeNull();

  } finally {
    await act(async () => root.unmount()); container.remove(); if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    Reflect.deleteProperty(navigator,'clipboard');
    vi.unstubAllGlobals();
  }
});
