// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { SessionStore } from '../electron/sessions';
import { SettingsStore, plainCipher } from '../electron/settings';
import type { SessionsFile } from '../shared/protocol';

it('preserves the existing JD copy provenance when importing a resume from two same-name sources', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-resume-source-'));
  const file = join(dir, 'sessions.json');
  const store = new SessionStore(file);
  const settings = new SettingsStore(join(dir, 'settings.json'), plainCipher).getPublic();
  const source = { id: 'source', name: '虚构旧面试', createdAt: 1, turns: [], segments: [], resumeName: 'CV.txt', resumeText: 'Fictional source resume' };
  const other = { ...source, id: 'other', resumeText: 'Fictional wrong resume' };
  const jdSource = { sessionName: 'Fictional archived job source', copiedAt: 12, edited: true };
  const target = { id: 'target', name: '虚构当前面试', createdAt: 2, turns: [], jdName: 'Role', jdText: 'Fictional current JD', materialSources: { jd: jdSource } };
  const library = { resumeName: '', resumeText: '', resumeSource: '', questions: [] };
  store.save({ sessions: [other,source, target], currentId: 'target' });
  const subscribe = () => () => undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  vi.stubGlobal('mc', {
    platform: 'win32', getSettings: async () => settings, loadSessions: async () => store.loadForRenderer(),
    getLibrary: async () => library, saveLibrary: async () => library,
    saveSessions: async (data: SessionsFile) => store.save(data),
    onAsrEvent: subscribe, onCaptureTrace: subscribe, onLlmEvent: subscribe, onShotHotkey: subscribe,
    onTrayCommand: subscribe, asrReplay: async () => ({}), prewarm: vi.fn(),
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = async (label: RegExp) => {
    const button = [...container.querySelectorAll('button')].find(el => label.test(el.textContent ?? ''));
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<App />));
    await click(/^面试资料$|^Materials$/);
    const select = container.querySelector<HTMLSelectElement>('.material-dialog select.session-select')!;
    await act(async () => { select.value = 'source'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    await click(/保存并用于本场|Save and use for this session/i);
    const read = () => new SessionStore(file).load();
    const applied = read().sessions.find(row => row.id === 'target')!;
    expect(applied).toMatchObject({resumeText: source.resumeText,jdText: target.jdText});
    expect(applied.materialSources?.jd).toEqual(jdSource);
    expect(read().sessions.find(row => row.id === 'other')).toEqual(other);
    expect(applied.materialSources?.resume?.sessionName).toBe(source.name);
    expect(read().sessions.find(row => row.id === 'source')).toEqual(source);
    await click(/^面试资料$|^Materials$/);
    await click(/保存并用于本场|Save and use for this session/i);
    expect(read().sessions.find(row => row.id === 'target')?.materialSources?.resume).toEqual(applied.materialSources?.resume);
    expect(read().sessions.find(row => row.id === 'target')?.materialSources?.jd).toEqual(jdSource);
    const setJD = async (text: string) => {
      const field = container.querySelector<HTMLTextAreaElement>('textarea[data-library="jd"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await click(/^面试资料$|^Materials$/);
    await setJD('Fictional revised role description');
    await click(/保存并用于本场|Save and use for this session/i);
    const edited = read().sessions.find(row => row.id === 'target')!;
    expect(edited.jdText).toBe('Fictional revised role description');
    expect(edited.materialSources?.jd?.sessionName).toMatch(/手动编辑|Manual entry/);
    expect(edited.materialSources?.jd?.copiedAt).toBeGreaterThan(jdSource.copiedAt);
    await click(/^面试资料$|^Materials$/);
    await setJD('');
    await click(/保存并用于本场|Save and use for this session/i);
    const cleared = read().sessions.find(row => row.id === 'target')!;
    expect(cleared.jdText).toBe('');
    expect(cleared.materialSources?.jd).toBeUndefined();
    expect(read().sessions.filter(row => row.id !== 'target')).toEqual([other,source]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (showModal) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    vi.unstubAllGlobals();
    rmSync(dir,{recursive:true,force:true});
  }
});
