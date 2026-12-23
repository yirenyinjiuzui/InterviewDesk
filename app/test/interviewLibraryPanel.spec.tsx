// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InterviewLibraryPanel } from '../src/components/InterviewLibraryPanel';
import { I18nProvider } from '../src/i18n';
import { readPickedDocument } from '../electron/docparse';
import { bankMaterialKey, matchBankAnswer } from '../shared/interviewBank';
import { InterviewLibraryStore } from '../electron/interviewLibrary';

describe('Interview materials import retry', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let dir: string;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('React', React);
    // jsdom has no native modal dialogue opening; the panel itself still renders.
    vi.stubGlobal('HTMLDialogElement', window.HTMLDialogElement);
    Object.defineProperty(window.HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    dir = mkdtempSync(join(tmpdir(), 'mc-import-retry-'));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });

  it('clears the error after a successful retry in the same panel, but not after cancellation', async () => {
    const bad = join(dir, 'legacy.txt');
    const good = join(dir, 'resume.txt');
    writeFileSync(bad, Buffer.from([0xd6, 0xd0, 0xce, 0xc4])); // GBK-encoded synthetic 中文
    writeFileSync(good, '中文 synthetic resume', 'utf8');
    const pickKnowledge = vi.fn()
      .mockImplementationOnce(() => readPickedDocument(bad))
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(() => readPickedDocument(good))
      .mockResolvedValueOnce(null);
    vi.stubGlobal('mc', { pickKnowledge, llmCancel: vi.fn() });
    const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
    await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel
      library={{ resumeName: 'old.txt', resumeText: 'old resume', resumeSource: '', questions: [] }}
      sessions={[]} hasLegacyFile={false} {...callbacks}
    /></I18nProvider>));
    const clickImport = async () => {
      const button = [...container.querySelectorAll('button')].find(b => b.textContent === '导入简历')!;
      await act(async () => button.click());
    };
    const status = () => container.querySelector('[role="status"]')?.textContent ?? '';
    const name = () => container.querySelector<HTMLInputElement>('[data-library="name"]')!.value;
    const content = () => container.querySelector<HTMLTextAreaElement>('[data-library="resume"]')!.value;
    await clickImport();
    expect(status()).toContain('UTF-8');
    expect(name()).toBe('old.txt');
    expect(content()).toBe('old resume');
    await clickImport(); // cancel is not a successful retry
    expect(status()).toContain('UTF-8');
    await clickImport();
    expect(name()).toBe('resume.txt');
    expect(content()).toBe('中文 synthetic resume');
    expect(status()).toBe('');
    await clickImport();
    expect(status()).toBe('');
    expect(content()).toBe('中文 synthetic resume');
    expect(callbacks.onSave).not.toHaveBeenCalled();
    expect(callbacks.onApply).not.toHaveBeenCalled();
  });

  it.each(['edit-jd', 'retry-jd', 'edit-resume', 'select-session'] as const)(
    'does not let a delayed import override a newer decision (%s)', async (action) => {
      let resolveOld!: (result: {name: string; text: string}) => void;
      const pickKnowledge = vi.fn().mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
        .mockResolvedValueOnce({name: 'new.txt', text: 'New fictional JD'});
      vi.stubGlobal('mc', { pickKnowledge, llmCancel: vi.fn() });
      const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
      await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel
        library={{ resumeName: 'cv.txt', resumeText: 'Old CV', resumeSource: '', questions: [] }}
        current={{id: 'A', name: 'Fictional A', createdAt: 1, turns: [], jdText: 'Old JD'}}
        sessions={[{id: 'B', name: 'Fictional B', createdAt: 2, turns: [], jdText: 'Copied fictional JD'}]}
        hasLegacyFile={false} {...callbacks}
      /></I18nProvider>));
      const click = async () => act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '导入 JD')!.click());
      const field = (slot: string) => container.querySelector<HTMLTextAreaElement>(`[data-library="${slot}"]`)!;
      const edit = (slot: string, value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(slot), value);
        field(slot).dispatchEvent(new Event('input', {bubbles: true}));
      });
      await click();
      if (action === 'edit-jd') await edit('jd', 'Typed fictional JD');
      if (action === 'retry-jd') await click();
      if (action === 'edit-resume') await edit('resume', 'Typed fictional CV');
      if (action === 'select-session') await act(async () => {
        const picker = container.querySelector<HTMLSelectElement>('.session-select')!;
        picker.value = 'B'; picker.dispatchEvent(new Event('change', {bubbles: true}));
      });
      await act(async () => resolveOld({name: 'delayed.txt', text: 'Delayed fictional JD'}));
      expect(field('jd').value).toBe({
        'edit-jd': 'Typed fictional JD', 'retry-jd': 'New fictional JD',
        'edit-resume': 'Delayed fictional JD', 'select-session': 'Copied fictional JD',
      }[action]);
      if (action === 'edit-resume') expect(field('resume').value).toBe('Typed fictional CV');
      expect(callbacks.onApply).not.toHaveBeenCalled();
      expect(callbacks.onSave).not.toHaveBeenCalled();
    });

  it('filters preparation status and search without saving or changing the question bank', async () => {
    const current = { id: 'A', name: 'Synthetic A', createdAt: 1, turns: [], resumeText: 'Fictional resume', jdText: 'Fictional role' };
    const key = bankMaterialKey(current.resumeText, current.jdText);
    const answer = { english: 'This is a synthetic practice response.', chinese: '这是虚构的练习答案。', materialKey: key };
    const library = { resumeName: '', resumeText: '', resumeSource: '', questions: ['Alpha ready', 'Beta outdated', 'Gamma pending', 'Alpha history'],
      answers: { 'Alpha ready': answer, 'Beta outdated': { ...answer, materialKey: 'older' } },
      answerHistory: { 'Alpha history': [answer] } };
    const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
    vi.stubGlobal('mc', { llmCancel: vi.fn() });
    await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel library={library}
      sessions={[current]} current={current} hasLegacyFile={false} {...callbacks} /></I18nProvider>));
    await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '题库')!.click());
    const filter = container.querySelector<HTMLSelectElement>('[data-library="question-filter"]')!;
    const entries = () => [...container.querySelectorAll('.bank-entry summary')].map(e => e.textContent);
    expect(entries()).toHaveLength(4);
    expect([...filter.options].map(o => o.textContent?.trim())).toEqual(['全部 (4)', '已准备 (2)', '需重新准备 (1)', '待准备 (1)']);
    await act(async () => { filter.value = 'ready'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(entries()).toEqual(['Alpha ready已准备', 'Alpha history已准备']);
    await act(async () => { filter.value = 'outdated'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(entries()).toEqual(['Beta outdated需重新准备']);
    await act(async () => { filter.value = 'pending'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(entries()).toEqual(['Gamma pending待准备']);
    const search = container.querySelector<HTMLInputElement>('[data-library="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '  Alpha  ');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(entries()).toHaveLength(0);
    expect(container.textContent).toContain('没有符合条件的题目');
    await act(async () => { filter.value = 'all'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(entries()).toEqual(['Alpha ready已准备', 'Alpha history已准备']);
    expect(callbacks.onSave).not.toHaveBeenCalled();
    expect(callbacks.onApply).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLTextAreaElement>('[data-library="questions"]')!.value).toBe(library.questions.join('\n'));
  });

  it('uses the current search and saved-status filter in a question-only practice view without altering drafts', async () => {
    const current = { id: 'A', name: 'Synthetic A', createdAt: 1, turns: [], resumeText: 'Synthetic resume', jdText: 'Synthetic role' };
    const question = 'Alpha practice';
    const materialKey = bankMaterialKey(current.resumeText, current.jdText);
    const answer = { english: 'Synthetic saved answer.', chinese: '虚构的已保存答案。', materialKey };
    const library = { resumeName: '', resumeText: '', resumeSource: '', questions: [question, 'Alpha pending', 'Beta practice'],
      answers: { [question]: answer, 'Beta practice': answer } };
    const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
    const prepareBankAnswer = vi.fn();
    vi.stubGlobal('mc', { prepareBankAnswer, llmCancel: vi.fn() });
    await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel
      library={library} sessions={[current]} current={current} hasLegacyFile={false} {...callbacks} /></I18nProvider>));
    const button = (name: string) => [...container.querySelectorAll('button')].find(b => b.textContent === name);
    const click = async (name: string) => await act(async () => button(name)!.click());
    await click('题库');
    const type = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      await act(async () => {
        const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    const english = () => container.querySelector<HTMLTextAreaElement>('[data-bank-english="Alpha practice"]');
    const search = container.querySelector<HTMLInputElement>('[data-library="search"]')!;
    const filter = container.querySelector<HTMLSelectElement>('[data-library="question-filter"]')!;
    const listed = () => [...container.querySelectorAll('.library-practice-questions .practice-question')].map(item => item.textContent);
    container.querySelector<HTMLDetailsElement>('.bank-entry')!.open = true;
    await type(english()!, 'Unsaved practice draft.');
    await type(search, 'Alpha');
    await act(async () => { filter.value = 'ready'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    button('只看题目')!.focus();
    await click('只看题目');
    expect(document.activeElement).toBe(button('只看题目'));
    expect(button('只看题目')?.getAttribute('aria-pressed')).toBe('true');
    expect(listed()).toEqual([question]);
    expect(english()).toBeNull();
    expect(container.querySelector('[data-bank-chinese]')).toBeNull();
    expect(container.textContent).not.toContain('内置专业知识');
    expect(button('准备全部答案')).toBeUndefined();
    expect(button('保存并用于本场')).toBeUndefined();
    await type(search, 'nomatch');
    expect(listed()).toEqual([]);
    expect(container.textContent).toContain('没有符合条件的题目');
    await type(search, 'Alpha');
    await click('只看题目');
    expect(button('只看题目')?.getAttribute('aria-pressed')).toBe('false');
    expect(english()?.value).toBe('Unsaved practice draft.');
    expect(search.value).toBe('Alpha');
    expect(filter.value).toBe('ready');
    expect(callbacks.onSave).not.toHaveBeenCalled();
    expect(callbacks.onApply).not.toHaveBeenCalled();
    expect(prepareBankAnswer).not.toHaveBeenCalled();
  });

  it('reveals only the matching saved answer on request during offline practice', async () => {
    const current = { id: 'a', name: 'Synthetic A', createdAt: 1, turns: [], resumeText: 'Synthetic CV', jdText: 'Synthetic role A' };
    const question = 'Alpha question';
    const saved = { english: 'Saved English for A.', chinese: '甲场已保存答案。', materialKey: bankMaterialKey(current.resumeText, current.jdText) };
    const other = { english: 'Different English for B.', chinese: '乙场专用答案。', materialKey: bankMaterialKey(current.resumeText, 'Synthetic role B') };
    const library = { resumeName: '', resumeText: '', resumeSource: '', questions: [question, 'Beta outdated', 'Gamma pending'],
      answers: { [question]: other, 'Beta outdated': other }, answerHistory: { [question]: [saved] } };
    const before = structuredClone(library);
    const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
    const prepareBankAnswer = vi.fn();
    vi.stubGlobal('mc', { prepareBankAnswer, llmCancel: vi.fn() });
    await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel library={library}
      sessions={[current]} current={current} hasLegacyFile={false} {...callbacks} /></I18nProvider>));
    const button = (name: string) => [...container.querySelectorAll('button')].find(b => b.textContent === name)!;
    const click = async (name: string) => await act(async () => button(name).click());
    const input = async (field: HTMLInputElement | HTMLTextAreaElement, value: string) => await act(async () => {
      const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('题库');
    const english = () => container.querySelector<HTMLTextAreaElement>('[data-bank-english="Alpha question"]')!;
    await input(english(), 'Unsaved A draft.');
    await click('只看题目');
    const list = () => container.querySelector('.library-practice-questions')!;
    expect(list().textContent).not.toMatch(/Saved English|Unsaved|Different English/);
    expect(list().querySelectorAll('button')).toHaveLength(1);
    expect(button('查看已保存答案').getAttribute('aria-expanded')).toBe('false');
    await click('查看已保存答案');
    expect(button('收起已保存答案').getAttribute('aria-expanded')).toBe('true');
    expect(list().textContent).toContain(saved.english);
    expect(list().textContent).toContain(saved.chinese);
    expect(list().textContent).not.toMatch(/Unsaved|Different English/);
    await click('收起已保存答案');
    expect(list().textContent).not.toContain(saved.english);
    await click('查看已保存答案');
    const filter = container.querySelector<HTMLSelectElement>('[data-library="question-filter"]')!;
    await act(async () => { filter.value = 'outdated'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(list().textContent).toBe('Beta outdated');
    await act(async () => { filter.value = 'all'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(list().textContent).not.toContain(saved.english);
    await click('只看题目');
    expect(english().value).toBe('Unsaved A draft.');
    expect(library).toEqual(before);
    expect(callbacks.onSave).not.toHaveBeenCalled();
    expect(callbacks.onApply).not.toHaveBeenCalled();
    expect(prepareBankAnswer).not.toHaveBeenCalled();
  });

  it('draws one offline practice question from the filtered pool without repeating or revealing answers', async () => {
    const current = { id: 'practice', name: 'Synthetic practice', createdAt: 1, turns: [], resumeText: 'Synthetic CV', jdText: 'Synthetic role' };
    const materialKey = bankMaterialKey(current.resumeText, current.jdText);
    const library = { resumeName: '', resumeText: '', resumeSource: '', questions: ['SQL keys', 'SQL joins', 'SQL pending', 'Python types'],
      answers: {
        'SQL keys': { english: 'Keys reference answer.', chinese: '键的参考答案。', materialKey },
        'SQL joins': { english: 'Joins reference answer.', chinese: '连接的参考答案。', materialKey },
        'Python types': { english: 'Types reference answer.', chinese: '类型的参考答案。', materialKey },
      } };
    const before = structuredClone(library);
    const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
    const prepareBankAnswer = vi.fn();
    vi.stubGlobal('mc', { prepareBankAnswer, llmCancel: vi.fn() });
    await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel library={library}
      sessions={[current]} current={current} hasLegacyFile={false} {...callbacks} /></I18nProvider>));
    const button = (name: string) => [...container.querySelectorAll('button')].find(b => b.textContent === name);
    const click = async (name: string) => await act(async () => {
      const control = button(name);
      expect(control).toBeDefined();
      control!.focus();
      control!.click();
    });
    const search = container.querySelector<HTMLInputElement>('[data-library="search"]')!;
    const filter = container.querySelector<HTMLSelectElement>('[data-library="question-filter"]')!;
    const setSearch = async (value: string) => await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value);
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const setFilter = async (value: string) => await act(async () => {
      filter.value = value;
      filter.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const visibleQuestions = () => [...container.querySelectorAll('.practice-question')].map(node => node.textContent);
    await click('题库');
    await click('只看题目');
    await setSearch('SQL');
    await setFilter('ready');
    expect(visibleQuestions()).toEqual(['SQL keys', 'SQL joins']);
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      await click('随机抽一题');
      expect(visibleQuestions()).toEqual(['SQL keys']);
      expect(container.querySelector('.practice-draw-announcement')?.textContent).toContain('SQL keys');
      expect(document.activeElement).toBe(button('随机换一题'));
      expect(container.textContent).not.toContain('Keys reference answer.');
      await click('查看已保存答案');
      expect(container.textContent).toContain('Keys reference answer.');
      await click('随机换一题');
      expect(visibleQuestions()).toEqual(['SQL joins']);
      expect(container.textContent).not.toMatch(/Keys reference answer|Joins reference answer/);
      await click('返回题目列表');
      expect(document.activeElement).toBe(button('随机抽一题'));
      expect(visibleQuestions()).toEqual(['SQL keys', 'SQL joins']);
      await click('随机抽一题');
      await setSearch('joins');
      expect(visibleQuestions()).toEqual(['SQL joins']);
      expect(button('返回题目列表')).toBeUndefined();
      await click('随机抽一题');
      await click('查看已保存答案');
      await click('重练这道题');
      expect(visibleQuestions()).toEqual(['SQL joins']);
      expect(container.textContent).not.toContain('Joins reference answer.');
      await setFilter('pending');
      expect(visibleQuestions()).toEqual([]);
      expect(button('随机抽一题')).toBeUndefined();
      expect(container.textContent).toContain('没有符合条件的题目');
    } finally {
      random.mockRestore();
    }
    expect(library).toEqual(before);
    expect(callbacks.onSave).not.toHaveBeenCalled();
    expect(callbacks.onApply).not.toHaveBeenCalled();
    expect(prepareBankAnswer).not.toHaveBeenCalled();
  });

  it('keeps a pending question mounted while both draft languages are entered and saved', async () => {
    const question = 'Synthetic practice?';
    const current = { id: 'A', name: 'Practice', createdAt: 1, turns: [], resumeText: 'Synthetic CV' };
    const library = {resumeName: '', resumeText: '', resumeSource: '', questions: [question]};
    const callbacks = { onSave: vi.fn().mockResolvedValue(undefined), onApply: vi.fn().mockResolvedValue(undefined), onClose: vi.fn() };
    vi.stubGlobal('mc', { llmCancel: vi.fn() });
    await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel library={library}
      sessions={[current]} current={current} hasLegacyFile={false} {...callbacks} /></I18nProvider>));
    await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '题库')!.click());
    const filter = container.querySelector<HTMLSelectElement>('[data-library="question-filter"]')!;
    await act(async () => { filter.value = 'pending'; filter.dispatchEvent(new Event('change', { bubbles: true })); });
    const entry = container.querySelector<HTMLDetailsElement>('.bank-entry')!;
    entry.open = true;
    const english = entry.querySelector<HTMLTextAreaElement>('[data-bank-english]')!;
    const chinese = entry.querySelector<HTMLTextAreaElement>('[data-bank-chinese]')!;
    const input = async (field: HTMLTextAreaElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    english.focus();
    await input(english, 'I');
    expect(container.querySelector('.bank-entry')).toBe(entry);
    expect(document.activeElement).toBe(english);
    await input(english, 'I practiced with synthetic notes.');
    chinese.focus();
    await input(chinese, '我');
    await input(chinese, '我使用虚构资料进行练习。');
    expect(entry.open).toBe(true);
    expect(document.activeElement).toBe(chinese);
    expect(chinese.value).toBe('我使用虚构资料进行练习。');
    expect(callbacks.onSave).not.toHaveBeenCalled();
    await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '保存并用于本场')!.click());
    expect(callbacks.onSave).toHaveBeenCalledWith(expect.objectContaining({ answers: {
      [question]: expect.objectContaining({english: 'I practiced with synthetic notes.', chinese: '我使用虚构资料进行练习。'})
    }}));
  });


  it('counts a normal question name independently of inherited dictionary properties, during editing and after SQLite reopen', async () => {
    const callbacks = { onSave: vi.fn(), onApply: vi.fn(), onClose: vi.fn() };
    vi.stubGlobal('mc', { llmCancel: vi.fn() });
    const mount = async (library: import('../shared/protocol').InterviewLibrary, key: string) => {
      await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel key={key} library={library}
        sessions={[]} hasLegacyFile={false} {...callbacks} /></I18nProvider>));
      await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '题库')!.click());
    };
    const filter = () => container.querySelector<HTMLSelectElement>('[data-library="question-filter"]')!;
    const pending = async () => {
      expect([...filter().options].map(o => o.textContent?.trim())).toEqual(['全部 (1)', '已准备 (0)', '需重新准备 (0)', '待准备 (1)']);
      await act(async () => { filter().value = 'pending'; filter().dispatchEvent(new Event('change', { bubbles: true })); });
      expect(container.querySelector('.bank-entry summary')?.textContent).toBe('constructor待准备');
    };
    await mount({resumeName: '', resumeText: '', resumeSource: '', questions: [], answers: {}, answerHistory: {}}, 'draft');
    const field = container.querySelector<HTMLTextAreaElement>('[data-library="questions"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'constructor');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pending();
    const database = join(dir, 'questions.sqlite');
    let store = new InterviewLibraryStore(database);
    try { store.save({ questions: ['constructor'], answers: {} }); } finally { store.close(); }
    store = new InterviewLibraryStore(database);
    try { await mount(store.get(), 'reopened'); await pending(); } finally { store.close(); }
    expect(callbacks.onSave).not.toHaveBeenCalled();
  });


  it.each(['latest', 'history'] as const)('does not replace a saved bilingual answer with one missing language (%s)', async (slot) => {
    vi.stubGlobal('mc', { llmCancel: vi.fn() });
    const file = join(dir, 'partial-edit.sqlite');
    const question = 'Fictional practice question?';
    let store = new InterviewLibraryStore(file);
    const current = { id: 'A', name: 'Fictional session A', createdAt: 1, turns: [], resumeText: 'Synthetic CV', jdText: 'Role A' };
    const original = {english: 'Original role A answer.', chinese: '原岗位甲答案。', materialKey: bankMaterialKey(current.resumeText, current.jdText)};
    const other = {english: 'Original role B answer.', chinese: '原岗位乙答案。', materialKey: bankMaterialKey(current.resumeText, 'Role B')};
    try {
      for (const answer of slot === 'latest' ? [other, original] : [original, other]) {
        store.save({questions: [question], answers: {[question]: answer}});
      }
      const before = store.get();
      const onApply = vi.fn().mockResolvedValue(undefined), onClose = vi.fn();
      const onSave = vi.fn(async (value: import('../shared/protocol').InterviewLibraryUpdate) => { store.save(value); });
      await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel library={before}
        current={current} sessions={[current]} hasLegacyFile={false} onApply={onApply} onSave={onSave} onClose={onClose}/></I18nProvider>));
      const click = (label: string) => act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === label)!.click());
      await click('题库');
      const field = container.querySelector<HTMLTextAreaElement>(slot === 'latest' ? '[data-bank-chinese]' : '[data-bank-english]')!;
      const edit = (text: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
        field.dispatchEvent(new Event('input', {bubbles: true}));
      });
      await edit(' ');
      await click('保存并用于本场');
      // The current source is a real persistent SQLite library, not a mock.
      // A failed replacement must keep the original answer and the draft.
      const after = store.get();
      expect(after).toEqual(before);
      expect(onApply).not.toHaveBeenCalled();
      expect(onSave).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(container.querySelector('.conn-hint')?.textContent).toMatch(/完整|英文|中文/);
      expect(field.value).toBe(' ');
      await edit(slot === 'latest' ? '修正后的甲答案。' : 'Edited role A answer.');
      await click('保存并用于本场');
      expect(onApply).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      store.close(); store = new InterviewLibraryStore(file);
      const saved = store.get();
      expect(saved.answers?.[question]).toEqual({...original,
        ...(slot === 'latest' ? {chinese:'修正后的甲答案。'} : {english:'Edited role A answer.'})});
      expect(saved.answerHistory?.[question]).toContainEqual(other);
    } finally { store.close(); }
  });

  it('saves a no-answer technical question through the panel and preserves it on reopening', async () => {
    vi.stubGlobal('mc', { llmCancel: vi.fn() });
    const file = join(dir, 'save-empty-question.sqlite');
    let store = new InterviewLibraryStore(file);
    try {
      store.save({ questions: ['Old question'], answers: {} });
      const onSave = vi.fn(async (value: import('../shared/protocol').InterviewLibraryUpdate) => { store.save(value); });
      const onApply = vi.fn().mockResolvedValue(undefined), onClose = vi.fn();
      const mount = async (key: string) => {
        await act(async () => root.render(<I18nProvider lang="zh"><InterviewLibraryPanel key={key} library={store.get()}
          sessions={[]} hasLegacyFile={false} onSave={onSave} onApply={onApply} onClose={onClose}/></I18nProvider>));
        await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '题库')!.click());
      };
      const save = async () => {
        await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '保存并用于本场')!.click());
      };
      await mount('new');
      const field = container.querySelector<HTMLTextAreaElement>('[data-library="questions"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'constructor');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(container.querySelector<HTMLTextAreaElement>('[data-bank-english]')?.value).toBe('');
      expect(container.querySelector<HTMLTextAreaElement>('[data-bank-chinese]')?.value).toBe('');
      await save();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onSave).toHaveBeenCalledTimes(1);
      store.close();
      store = new InterviewLibraryStore(file);
      expect(store.get().questions).toEqual(['constructor']);
      expect(Object.keys(store.get().answers ?? {})).toEqual([]);
      await mount('reopened');
      expect(container.querySelector('.bank-entry summary')?.textContent).toBe('constructor待准备');
      await save();
      expect(onSave).toHaveBeenCalledTimes(2);
      expect(onClose).toHaveBeenCalledTimes(2);
      expect(store.get().questions).toEqual(['constructor']);
      expect(Object.keys(store.get().answers ?? {})).toEqual([]);
    } finally { store.close(); }
  });
  it.each(['zh', 'en'] as const)('preserves literal section headings in manually edited bilingual answers (%s)', async (lang) => {
    const zh = lang === 'zh', file = join(dir, 'literal-manual-answer.sqlite');
    const question = 'Explain your test report format?';
    const a = { id: 'A', name: 'Synthetic A', createdAt: 1, turns: [], resumeText: 'Synthetic CV', jdText: 'Role A' };
    const b = { ...a, id: 'B', name: 'Synthetic B', jdText: 'Role B' };
    const savedA = { english: 'Original A answer.', chinese: '甲场原答案。', materialKey: bankMaterialKey(a.resumeText, a.jdText) };
    const savedB = { english: 'Original B answer.', chinese: '乙场原答案。', materialKey: bankMaterialKey(b.resumeText, b.jdText) };
    const english = 'I describe the report sections.\nNotes: Include a reproducible example.\nResults: Keep the original metrics.';
    const chinese = '我说明报告的各部分。\n备注：给出可复现的示例。\n结果：保留原始指标。';
    const english2 = 'English answer: I label every field.\nChinese translation: This is a literal report label.\nI also include the expected result.';
    const chinese2 = '中文翻译：这是报告里的字段名。\n然后补充结论和原始数据。';
    let store = new InterviewLibraryStore(file);
    const prepareBankAnswer = vi.fn(), llmCancel = vi.fn();
    vi.stubGlobal('mc', { prepareBankAnswer, llmCancel });
    const onSave = vi.fn(async (value: import('../shared/protocol').InterviewLibraryUpdate) => { store.save(value); });
    const onApply = vi.fn().mockResolvedValue(undefined), onClose = vi.fn();
    const mount = async (current: typeof a, key: string) => {
      await act(async () => root.render(<I18nProvider lang={lang}><InterviewLibraryPanel
        key={key} library={store.get()} current={current} sessions={[a, b]} hasLegacyFile={false}
        onSave={onSave} onApply={onApply} onClose={onClose}/></I18nProvider>));
      await click(zh ? '题库' : 'Questions');
    };
    const click = (label: string) => act(async () => [...container.querySelectorAll('button')].find(el => el.textContent === label)!.click());
    const editor = (which: string) => container.querySelector<HTMLTextAreaElement>(`[data-bank-${which}]`)!;
    const edit = (field: HTMLTextAreaElement, text: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = () => click(zh ? '保存并用于本场' : 'Save and use for this session');
    try {
      store.save({ questions: [question], answers: { [question]: savedA } });
      store.save({ questions: [question], answers: { [question]: savedB } });
      const before = store.get();
      await mount(a, 'A');
      await edit(editor('english'), english);
      await edit(editor('chinese'), chinese);
      expect(store.get()).toEqual(before);
      expect(onSave).not.toHaveBeenCalled();
      await save();
      expect(onClose).toHaveBeenCalledTimes(1);
      store.close(); store = new InterviewLibraryStore(file);
      const expectedA = { ...savedA, english, chinese };
      expect.soft(store.get().answers?.[question]).toEqual(expectedA);
      expect(store.get().answerHistory?.[question]).toContainEqual(savedB);

      await mount(b, 'B');
      expect(editor('english').value).toBe(savedB.english);
      expect(editor('chinese').value).toBe(savedB.chinese);
      // Invalid bilingual content still must not be saved as a complete answer.
      await edit(editor('english'), '纯中文不应当作英文');
      await edit(editor('chinese'), chinese2);
      await save();
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(editor('english').value).toBe('纯中文不应当作英文');
      // A heading alone is not valid answer content, but a literal heading
      // followed by the user's own content is preserved.
      await edit(editor('english'), 'English answer:');
      await save();
      expect(onSave).toHaveBeenCalledTimes(1);
      await edit(editor('english'), '  ' + english2 + '  ');
      await edit(editor('chinese'), '中文翻译：');
      await save();
      expect(onSave).toHaveBeenCalledTimes(1);
      await edit(editor('chinese'), chinese2);
      await save();
      expect(onClose).toHaveBeenCalledTimes(2);
      store.close(); store = new InterviewLibraryStore(file);
      expect.soft(store.get().answers?.[question]).toEqual({ ...savedB, english: english2, chinese: chinese2 });
      expect.soft(store.get().answerHistory?.[question]).toContainEqual(expectedA);
      const reopened = store.get();
      expect.soft(matchBankAnswer(question, reopened, savedA.materialKey)?.answer).toEqual(expectedA);
      expect.soft(matchBankAnswer(question, reopened, savedB.materialKey)?.answer)
        .toEqual({ ...savedB, english: english2, chinese: chinese2 });
      await mount(a, 'A reopened');
      expect.soft(editor('english').value).toBe(english);
      expect.soft(editor('chinese').value).toBe(chinese);
      expect(prepareBankAnswer).not.toHaveBeenCalled();
      expect(llmCancel).not.toHaveBeenCalled();
    } finally { store.close(); }
  });

});
