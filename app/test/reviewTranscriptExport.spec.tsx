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
