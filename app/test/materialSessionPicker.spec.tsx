// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { InterviewLibraryPanel } from '../src/components/InterviewLibraryPanel';
import { I18nProvider } from '../src/i18n';
import type { StoredSession } from '../shared/protocol';

it.each(['zh', 'en'] as const)('distinguishes identically named saved material sources and imports only the chosen one (%s)', async (lang) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  vi.stubGlobal('mc', { llmCancel: vi.fn() });
  Object.defineProperty(window.HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const sessions: StoredSession[] = [
    { id: 'a', name: 'Synthetic Interview', createdAt: Date.parse('2026-12-12T15:59:00Z'), turns: [], jdName: 'Role A', jdText: 'Synthetic JD A', resumeName: 'CV A', resumeText: 'Synthetic CV A' },
    { id: 'b', name: 'Synthetic Interview', createdAt: Date.parse('2026-12-12T16:01:00Z'), turns: [], jdName: 'Role B', jdText: 'Synthetic JD B', resumeName: 'CV B', resumeText: 'Synthetic CV B' },
    { id: 'c', name: 'Synthetic Interview', createdAt: Date.parse('2026-12-12T16:01:00Z'), turns: [], jdName: 'Role B', jdText: 'Synthetic JD C', resumeName: 'CV C', resumeText: 'Synthetic CV C' },
    { id: 'unknown', name: 'Synthetic Interview', createdAt: NaN, turns: [] },
  ];
  const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
  try {
    await act(async () => root.render(<I18nProvider lang={lang}><InterviewLibraryPanel
      library={{ resumeName: '', resumeText: '', resumeSource: '', questions: [] }}
      sessions={sessions} hasLegacyFile={false} {...callbacks}
    /></I18nProvider>));
    const select = container.querySelector<HTMLSelectElement>('select.session-select')!;
    const options = [...select.options].filter(option => ['a', 'b', 'c'].includes(option.value));
    expect(new Set(options.map(option => option.textContent)).size).toBe(3);
    expect(options[0].textContent).toContain('Role A');
    expect(options[1].textContent).toContain('Role B');
    expect(options[0].textContent).toContain('2026-12-12 23:59');
    expect(options[1].textContent).toContain('2026-12-13 00:01');
    expect(options[2].textContent).toContain('2026-12-13 00:01');
    for (const option of options) expect(option.textContent).toContain(lang === 'zh' ? '北京时间' : 'UTC+08:00');
    expect([...select.options].find(option => option.value === 'unknown')?.textContent).toContain(lang === 'zh' ? '时间未知' : 'Unknown time');
    expect(options.map(option => option.textContent).join(' ')).not.toContain('Synthetic JD');
    await act(async () => { select.value = 'c'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.querySelector<HTMLTextAreaElement>('[data-library="resume"]')!.value).toBe('Synthetic CV C');
    expect(container.querySelector<HTMLTextAreaElement>('[data-library="jd"]')!.value).toBe('Synthetic JD C');
    expect(callbacks.onSave).not.toHaveBeenCalled();
    expect(callbacks.onApply).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each(['zh', 'en'] as const)('preserves the other draft field when a saved interview has only one kind of material (%s)', async (lang) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  vi.stubGlobal('mc', { llmCancel: vi.fn() });
  Object.defineProperty(window.HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const current: StoredSession = { id: 'current', name: 'Current', createdAt: 1, turns: [],
    resumeName: 'Current CV', resumeText: 'Current CV body', jdName: 'Current JD', jdText: 'Current JD body' };
  const sessions: StoredSession[] = [
    { id: 'jd-only', name: 'Only JD', createdAt: 2, turns: [], jdName: 'Source JD', jdText: 'New JD body', resumeText: ' \n' },
    { id: 'resume-only', name: 'Only CV', createdAt: 3, turns: [], kbName: 'Legacy CV', kbText: 'New CV body' },
    { id: 'empty', name: 'No material', createdAt: 4, turns: [], jdName: 'A title without content', jdText: '  ' },
  ];
  const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
  try {
    await act(async () => root.render(<I18nProvider lang={lang}><InterviewLibraryPanel
      library={{ resumeName: '', resumeText: '', resumeSource: '', questions: [] }}
      current={current} sessions={sessions} hasLegacyFile={false} {...callbacks}
    /></I18nProvider>));
    const select = container.querySelector<HTMLSelectElement>('select.session-select')!;
    const choose = (value: string) => act(async () => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const field = (key: string) => container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-library="${key}"]`)!.value;
    await choose('jd-only');
    expect([field('name'), field('resume'), field('jd-name'), field('jd')]).toEqual(['Current CV', 'Current CV body', 'Source JD', 'New JD body']);
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(lang === 'zh' ? /原简历保留/ : /existing resume was kept/i);
    await choose('resume-only');
    expect([field('name'), field('resume'), field('jd-name'), field('jd')]).toEqual(['Legacy CV', 'New CV body', 'Source JD', 'New JD body']);
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(lang === 'zh' ? /原 JD 保留/ : /existing job description was kept/i);
    await choose('empty');
    expect([field('name'), field('resume'), field('jd-name'), field('jd')]).toEqual(['Legacy CV', 'New CV body', 'Source JD', 'New JD body']);
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(lang === 'zh' ? /草稿未改动/ : /draft is unchanged/i);
    expect(callbacks.onApply).not.toHaveBeenCalled();
    expect(callbacks.onSave).not.toHaveBeenCalled();
    const save = [...container.querySelectorAll('button')].find(button => /保存并用于本场|Save and use for this session/i.test(button.textContent ?? ''))!;
    await act(async () => save.click());
    expect(callbacks.onApply).toHaveBeenCalledWith(expect.objectContaining({ resumeText: 'New CV body', resumeSource: 'Only CV', jdText: 'New JD body', jdSource: 'Only JD' }), {});
    expect(callbacks.onSave).toHaveBeenCalledWith(expect.objectContaining({ resumeText: 'New CV body' }));
    expect(sessions[0].resumeText).toBe(' \n');
    expect(current.resumeText).toBe('Current CV body');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
