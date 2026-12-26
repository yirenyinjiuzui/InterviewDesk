// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { StoredSession, StoredTurn } from '../shared/protocol';
import { I18nProvider } from '../src/i18n';
import { ReviewHub } from '../src/components/ReviewHub';
import { followingSpeech, questionGroups } from '../src/components/questionComparison';

const first: StoredTurn = { id: 'a', kind: 'continuous', batchId: 'a', label: 'Question A?', text: 'Advice 1', modelName: 'M1', status: 'done' };
const session: StoredSession = {
  id: 's', name: 'Demo', createdAt: 0, resumeText: 'Private resume', reviewNote: 'Private note',
  turns: [
    first,
    { ...first, id: 'b', batchId: 'b', label: 'Question B?', status: 'error', error: 'Private error', text: 'Partial text' },
    { ...first, id: 'c', modelName: 'M2', text: 'Advice 2' },
  ],
  interviewTrace: [{ kind: 'trigger', source: 'auto', at: 25, batchId: 'a', speechStartTs: 10, speechEndTs: 20 }],
  segments: [
    { id: 1, startTs: 10, endTs: 20, speaker: 'them', text: first.label },
    { id: 2, startTs: 30, endTs: 35, speaker: 'me', text: 'My answer' },
    { id: 3, startTs: 40, endTs: 50, speaker: 'them', text: 'Question B?' },
    { id: 4, startTs: 55, endTs: 60, speaker: 'me', text: 'Unrelated speech' },
  ],
};

it('groups interleaved models by batch, never by repeated wording, and skips other tasks', () => {
  const groups = questionGroups([
    ...session.turns, { ...first, id: 'd', batchId: 'd' },
    { ...first, id: 'e', batchId: undefined }, { ...first, id: 'f', batchId: undefined },
    { ...first, kind: 'segment', rewriteOf: 'a' }, { ...first, kind: 'free' },
    { ...first, kind: 'translate' }, { ...first, kind: 'vision' }, { ...first, label: ' ' },
  ]);
  expect(groups.map(g => g.map(t => t.id))).toEqual([['a', 'c'], ['b'], ['d'], ['e'], ['f']]);
});

it('links only verified system speech and bounds microphone excerpts by time, speaker and recording', () => {
  const [source, me, next, later] = session.segments!;
  const trace = session.interviewTrace!;
  const extra = { ...me, id: 5, startTs: 36, endTs: 38, text: 'More' };
  expect(followingSpeech({ ...session, segments: [source, extra, me, next, later] }, first)).toEqual(['My answer', 'More']);
  expect(followingSpeech({ ...session, interviewTrace: [...trace, { kind: 'channel', speaker: 'me', active: false, at: 29 }] }, first)).toEqual([]);
  expect(followingSpeech({ ...session, segments: [source, { ...me, speaker: undefined }, later] }, first)).toEqual([]);
  expect(followingSpeech({ ...session, segments: [source, { ...me, endTs: 42 }, next] }, first)).toEqual([]);
  for (const bad of [{ ...source, speaker: 'me' as const }, { ...source, speaker: undefined },
    { ...source, startTs: NaN }, { ...source, text: 'Edited' }, { ...source, endTs: 19 }]) {
    expect(followingSpeech({ ...session, segments: [bad, me] }, first)).toEqual([]);
  }
  for (const interviewTrace of [undefined, [], [...trace, ...trace]]) {
    expect(followingSpeech({ ...session, interviewTrace }, first)).toEqual([]);
  }
  expect(followingSpeech(session, { ...first, batchId: undefined })).toEqual([]);
  expect(followingSpeech(session, { ...first, kind: 'segment' })).toEqual([]);
  expect(followingSpeech({ ...session, interviewTrace: [{ ...trace[0], at: 9 }] }, first)).toEqual([]);
  const manual = { kind: 'trigger', source: 'manual', at: 24, batchId: 'a', speechStartTs: 10, speechEndTs: 20 } as const;
  expect(followingSpeech({ ...session, interviewTrace: [manual] }, { ...first, kind: 'segment' })).toEqual(['My answer']);
});

it('shows one selected batch only on demand, preserves review actions and closes on recording', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const oldShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  const before = structuredClone(session);
  const render = (recording = false, current = session) => act(async () => root.render(
    <I18nProvider lang="zh"><ReviewHub recording={recording} session={current} sessions={[session]} hasDraft={false}>
      <button>笔记</button>
    </ReviewHub></I18nProvider>));
  const click = async (label: string) => act(async () => [...node.querySelectorAll('button')].find(b => b.textContent === label)!.click());
  try {
    await render();
    expect(node.textContent).toBe('复盘');
    await click('复盘');
    expect(node.querySelectorAll('.review-options button')).toHaveLength(4);
    expect(node.innerHTML).not.toMatch(/Question A|My answer|Advice|Private/);
    await click('逐题对照');
    const dialog = node.querySelector<HTMLDialogElement>('dialog dialog')!;
    expect(dialog.textContent).toMatch(/原题.*Question A.*本人实际发言.*My answer.*AI 建议.*M1.*Advice 1.*M2.*Advice 2/);
    expect(node.innerHTML).not.toMatch(/Question B|Unrelated speech|Private|Partial text/);
    const select = dialog.querySelector('select')!;
    expect(select.options).toHaveLength(2);
    await act(async () => { select.value = '1'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(dialog.textContent).toMatch(/Question B.*未关联.*暂无完整回答/);
    expect(node.innerHTML).not.toMatch(/Question A|My answer|Advice|Unrelated speech|Private|Partial text/);
    await act(async () => { dialog.dispatchEvent(new Event('cancel', { cancelable: true })); });
    expect(document.activeElement?.textContent).toBe('逐题对照');
    expect(node.innerHTML).not.toContain('Question B');
    await click('逐题对照');
    await render(true);
    expect(node.querySelector('dialog')).toBeNull();
    expect(node.querySelector('button')?.disabled).toBe(true);
    await render(false, { ...session, workspace: 'written' });
    await click('复盘');
    expect(node.textContent).not.toContain('逐题对照');
    expect(session).toEqual(before);
  } finally {
    await act(async () => root.unmount());
    node.remove();
    if (oldShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', oldShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
  }
});
