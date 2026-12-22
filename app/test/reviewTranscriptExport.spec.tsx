// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ReviewTranscriptExport, formatReviewTranscript } from '../src/components/ReviewTranscriptExport';
import { I18nProvider } from '../src/i18n';
import type { StoredSession } from '../shared/protocol';

const session: StoredSession = {
  id: 'synthetic-a', name: 'Synthetic Review A', createdAt: 0,
  resumeText: 'PRIVATE RESUME', jdText: 'PRIVATE JD',
  turns: [{ id: 'a', kind: 'free', label: 'Generated question', text: 'GENERATED ANSWER', status: 'done' }],
  segments: [
    { id: 1, text: '第一句\n原文', speaker: 'them', startTs: 0, endTs: 1000, translation: 'DO NOT EXPORT TRANSLATION' },
    { id: 2, text: 'Second sentence', speaker: 'me', startTs: 1000, endTs: 2000 },
  ],
};

afterEach(() => { vi.unstubAllGlobals(); });

it('copies original transcript in stored order, labelled UTC, without other material', () => {
  const result = formatReviewTranscript(session, true);
  expect(result).toBe('Synthetic Review A\n会后复盘 · 自动转录原文（UTC 时间，请核对）\n\n[1970-01-01T00:00:01.000Z] 对方: 第一句\n原文\n\n[1970-01-01T00:00:02.000Z] 我: Second sentence');
  expect(formatReviewTranscript({ ...session, segments: [{ ...session.segments![0], speaker: undefined, endTs: NaN }] }, false)).toContain('[Unknown time] Speaker unlabelled:');
  for (const endTs of [null, undefined, '0', NaN]) {
    expect(formatReviewTranscript({ ...session, segments: [{ ...session.segments![0], endTs: endTs as number }] }, false)).toContain('[Unknown time]');
  }
  expect(formatReviewTranscript({ ...session, segments: [{ ...session.segments![0], endTs: 0 }] }, false)).toContain('[1970-01-01T00:00:00.000Z]');
  expect(() => formatReviewTranscript({ ...session, segments: [{ ...session.segments![0], text: {} as string }] }, true)).toThrow();
});

it('formats explicit UTC+08:00 review times across midnight without changing stored timestamps', () => {
  const endTs=Date.parse('2026-12-09T18:30:45.123Z');
  const fixture={ ...session, segments: [{...session.segments![0], endTs}] };
  expect(formatReviewTranscript(fixture,true,true,true)).toContain('UTC+08:00');
  expect(formatReviewTranscript(fixture,true,true,true)).toContain('[2026-12-10T02:30:45.123+08:00]');
  expect(formatReviewTranscript(fixture,false,true,true)).toContain('[2026-12-10T02:30:45.123+08:00]');
  expect(formatReviewTranscript(fixture,false)).toContain('[2026-12-09T18:30:45.123Z]');
  expect(fixture.segments[0].endTs).toBe(endTs);
  for(const invalid of [null,undefined,'0',NaN,Infinity]){
    expect(formatReviewTranscript({...fixture,segments:[{...fixture.segments[0],endTs:invalid as number}]},false,true,true)).toContain('[Unknown time]');
  }
});

it('requires explicit action on a stopped session; failure is visible and retry works', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined);
  const readText = vi.fn().mockResolvedValueOnce('Synthetic B prior clipboard').mockResolvedValueOnce(formatReviewTranscript(session, true).replace(/\n/g, '\r\n')).mockRejectedValueOnce(new Error('read denied'));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, readText } });
  const original = structuredClone(session);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const render = async (recording: boolean, value = session) => {
    await act(async () => root.render(<I18nProvider lang="zh"><ReviewTranscriptExport session={value} recording={recording}/></I18nProvider>));
  };
  try {
    await render(true);
    const button = () => container.querySelector('button')!;
    expect(button().disabled).toBe(true);
    await act(async () => button().click());
    expect(writeText).not.toHaveBeenCalled();
    await render(false);
    expect(writeText).not.toHaveBeenCalled();
    await act(async () => button().click());
    expect(container.querySelector('[role="status"]')?.textContent).toContain('未能复制');
    await act(async () => button().click());
    expect(writeText).toHaveBeenLastCalledWith(formatReviewTranscript(session, true));
    expect(container.querySelector('[role="status"]')?.textContent).toContain('未能确认');
    await act(async () => button().click());
    expect(readText).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="status"]')?.textContent).toContain('已复制');
    await act(async () => button().click());
    expect(container.querySelector('[role="status"]')?.textContent).toContain('未能确认');
    expect(session).toEqual(original);
    await render(true);
    expect(container.querySelector('[role="status"]')).toBeNull();
    await render(false);
    expect(container.querySelector('[role="status"]')).toBeNull();
    readText.mockResolvedValueOnce(formatReviewTranscript(session,true));
    await act(async () => button().click());
    expect(container.querySelector('[role="status"]')?.textContent).toContain('已复制');
    const changed = { ...session, segments: [...session.segments!, { id: 3, text: 'New fictional segment', startTs: 2000, endTs: 3000 }] };
    await render(false, changed);
    expect(container.querySelector('[role="status"]')).toBeNull();
    let release!: () => void;
    writeText.mockImplementationOnce(() => new Promise<void>(resolve => { release=resolve; }));
    readText.mockResolvedValueOnce(formatReviewTranscript(changed,true));
    await act(async () => button().click());
    await render(true, changed);
    await act(async () => release());
    await render(false, changed);
    expect(container.querySelector('[role="status"]')).toBeNull();
    await render(false, { ...session, segments: [] });
    expect(button().disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});


it('shows an opt-in clipboard fallback for only the explicitly selected stopped transcript', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const writeText = vi.fn().mockResolvedValue(undefined);
  const readText = vi.fn().mockResolvedValue('UNRELATED CLIPBOARD');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, readText } });
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const selected = { ...session, segments: session.segments!.slice(0,1) };
  const shifted = { ...session, segments: session.segments!.slice(1) };
  const render = async (value = selected, recording = false) => {
    await act(async () => root.render(<I18nProvider lang="zh"><ReviewTranscriptExport
      session={value} recording={recording} selectedOnly utcPlus8/></I18nProvider>));
  };
  const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label);
  const click = async (label: string) => await act(async () => {
    const control = button(label);
    expect(control).toBeDefined();
    control!.click();
  });
  try {
    await render();
    expect(button('查看原文纯文本')).toBeUndefined();
    await click('复制已选 1 段原文');
    expect(container.querySelector('textarea')).toBeNull();
    await click('查看原文纯文本');
    const manual = container.querySelector('textarea')!;
    expect(manual.readOnly).toBe(true);
    expect(manual.value).toBe(formatReviewTranscript(selected, true, false, true, true));
    expect(manual.value).not.toMatch(/Second sentence|TRANSLATION|PRIVATE|GENERATED|UNRELATED/);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(readText).toHaveBeenCalledTimes(1);
    await click('隐藏原文纯文本');
    expect(container.querySelector('textarea')).toBeNull();
    await click('查看原文纯文本');
    await render(shifted);
    expect(container.querySelector('textarea')).toBeNull();
    expect(button('查看原文纯文本')).toBeUndefined();
    writeText.mockRejectedValueOnce(new Error('permission denied'));
    await click('复制已选 1 段原文');
    await click('查看原文纯文本');
    expect(container.querySelector('textarea')?.value).toContain('Second sentence');
    expect(container.querySelector('textarea')?.value).not.toContain('第一句');
    await render(shifted, true);
    expect(container.querySelector('textarea')).toBeNull();
    expect(button('查看原文纯文本')).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('serializes explicit transcript copies across simultaneously mounted review controls', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const other = { ...session, id: 'synthetic-b', name: 'Synthetic Review B', segments: [
    { id: 3, text: 'B ONLY', startTs: 0, endTs: 1000 },
  ] };
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const aText = formatReviewTranscript(session, false), bText = formatReviewTranscript(other, false);
  let finishA!: () => void;
  let value = 'OLD CLIPBOARD';
  const writeText = vi.fn((text: string) => text === aText
    ? new Promise<void>(resolve => { finishA = () => { value = text; resolve(); }; })
    : Promise.resolve().then(() => { value = text; }));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText, readText: async () => value } });
  try {
    await act(async () => root.render(<I18nProvider lang="en"><section id="a"><ReviewTranscriptExport session={session} recording={false}/></section><section id="b"><ReviewTranscriptExport session={other} recording={false}/></section></I18nProvider>));
    const a = container.querySelector<HTMLButtonElement>('#a button')!, b = container.querySelector<HTMLButtonElement>('#b button')!;
    await act(async () => a.click());
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(b.disabled).toBe(true);
    await act(async () => b.click());
    expect(writeText).toHaveBeenCalledTimes(1);
    await act(async () => finishA());
    expect(b.disabled).toBe(false);
    expect(container.querySelector('#a [role="status"]')?.textContent).toContain('Transcript copied.');
    await act(async () => b.click());
    expect(writeText).toHaveBeenLastCalledWith(bText);
    expect(value).toBe(bText);
    // The verified status for the old clipboard must not remain alongside B.
    expect(container.querySelector('#a [role="status"]')).toBeNull();
    expect(container.querySelector('#b [role="status"]')?.textContent).toContain('Transcript copied.');
  } finally {
    if (finishA) await act(async () => finishA());
    await act(async () => root.unmount()); container.remove();
    if (oldClipboard) Object.defineProperty(navigator, 'clipboard', oldClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});
