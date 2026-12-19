// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SessionStore } from '../electron/sessions';
import { defaultSettings } from '../electron/settings';
import { appendSessionTurn } from '../shared/answerState';
import type { StoredSession, StoredTurn } from '../shared/protocol';
import { VISION_SLOTS } from '../shared/visionSlots';
import { WrittenSession } from '../src/components/WrittenSession';
import { I18nProvider } from '../src/i18n';

const session = (id: string, workspace?: StoredSession['workspace']): StoredSession =>
  ({ id, workspace, name: 'Synthetic session', createdAt: 1, turns: [] });

function cards(question: number, models: number, batched = true): StoredTurn[] {
  return VISION_SLOTS.slice(0, models).map((visionSlot, index) => ({
    id: `fictional-card-${question}-${index}`, label: `Question ${question}`,
    kind: 'vision', status: 'done', visionSlot, modelName: `Synthetic model ${index}`,
    text: `Synthetic answer ${question}/${index}`,
    ...(batched ? { batchId: `fictional-batch-${question}` } : {}),
  }));
}

function withArchive(check: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'mc-written-history-'));
  try { check(join(dir, '虚构会话.json')); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

function persistedGroups(current: StoredSession): string[][] {
  vi.stubGlobal('React', React);
  try {
    const container = document.createElement('div');
    const noop = () => {};
    container.innerHTML = renderToStaticMarkup(<I18nProvider lang="en">
      <WrittenSession settings={defaultSettings('win32')} sessions={[current]} current={current}
        notice={null} onSwitch={noop} onNew={noop} onShot={async () => {}} onClear={noop}
        onCancel={noop} onStop={noop} onSettings={noop} />
    </I18nProvider>);
    return [...container.querySelectorAll('.written-batch')].map(batch =>
      [...batch.querySelectorAll('.turn-body')].map(body => body.textContent ?? ''));
  } finally { vi.unstubAllGlobals(); }
}

function checkRoundTrip(groups: StoredTurn[][]): void {
  withArchive(file => {
    const other: StoredSession = { ...session('other', 'written'), turns: cards(0, 1, false) };
    const primary = { ...session('primary'), workspace: 'written' as const };
    const expected = groups.flat();
    const written = expected.reduce(appendSessionTurn, primary);
    const numQuestions = (turns: StoredTurn[]) => new Set(turns.map(turn => turn.batchId ?? turn.id)).size;
    new SessionStore(file).save({ sessions: [other, written], currentId: written.id });
    const read = new SessionStore(file).load();
    const restored = read.sessions[1];
    expect([numQuestions(written.turns), written.turns.length, numQuestions(restored.turns),
      restored.turns.length, restored.turns.filter(turn => turn.label === expected[0].label).length])
      .toEqual([groups.length, expected.length, groups.length, expected.length, groups[0].length]);
    expect(written.turns).toEqual(expected);
    expect(restored.turns).toEqual(expected);
    expect(persistedGroups(restored)).toEqual(groups.map(batch => batch.map(turn => turn.text)));
    expect(read.sessions[0]).toEqual(other);
    expect(read.currentId).toBe(primary.id);
  });
}

it.each([[50, 4], [51, 4], [67, 3], [201, 1]])(
  'keeps all %i written questions with %i models through append, save, reopen and display',
  (count, models) => checkRoundTrip(Array.from({ length: count }, (_, n) => cards(n + 1, models))),
);

it('keeps legacy answers as separate groups alongside batches with differing model counts', () => {
  checkRoundTrip([cards(1, 1, false), ...Array.from({ length: 100 }, (_, n) => cards(n + 2, 1 + n % 4)),
    cards(102, 1, false)]);
});

it.each(['interview', undefined] as const)('keeps the 200-card interview limit even for vision cards (%s)', workspace => {
  withArchive(file => {
    const expected = Array.from({ length: 51 }, (_, n) => cards(n + 1, 4)).flat();
    const interview = expected.reduce(appendSessionTurn, session('interview', workspace));
    new SessionStore(file).save({ sessions: [interview], currentId: interview.id });
    expect(interview.turns).toEqual(expected.slice(4));
    expect(new SessionStore(file).load().sessions[0].turns).toEqual(expected.slice(4));
  });
});

it('refuses to overwrite a damaged archive with a longer written history', () => {
  withArchive(file => {
    const damaged = Buffer.from('{"sessions":[');
    writeFileSync(file, damaged);
    const store = new SessionStore(file);
    const written = Array.from({ length: 51 }, (_, n) => cards(n + 1, 4)).flat()
      .reduce(appendSessionTurn, session('written', 'written'));
    expect(() => store.load()).toThrow(/cannot read session history/i);
    expect(() => store.save({ sessions: [written], currentId: written.id })).toThrow(/before saving/i);
    expect(readFileSync(file)).toEqual(damaged);
  });
});
