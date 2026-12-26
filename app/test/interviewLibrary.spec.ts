import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { resolve, join, sep } from 'path';
import { InterviewLibraryStore } from '../electron/interviewLibrary';
import { answerForMaterial, bankMaterialKey, matchBankAnswer } from '../shared/interviewBank';
import { LEGACY_GLOBAL_SOURCE, withDefaultResume } from '../shared/interviewLibrary';
import type { StoredSession } from '../shared/protocol';
const session = (id: string, createdAt: number, resumeText?: string): StoredSession => ({ id, createdAt, name: id, turns: [], resumeText, resumeName: id + '.md' });
function folder() { const root=resolve('../work');mkdirSync(root,{recursive:true});return {root,dir:mkdtempSync(join(root,'library-test-'))}; }
it('seeds once from latest interview resume without migrating dialogue or job claims', () => {
 const {root,dir}=folder();let store: InterviewLibraryStore | undefined;
 try {
  store=new InterviewLibraryStore(join(dir,'library.sqlite'),[session('old',1,'old resume'),session('new',2,'new resume'),{...session('written',3,'wrong'),workspace:'written'}]);
  expect(store.get()).toMatchObject({resumeText:'new resume',resumeSource:'new'});expect(store.get().questions.length).toBeGreaterThan(10);
  store.save({resumeName:'edited',resumeSource:'manual',resumeText:'updated resume',questions:['One?', 'One?', 'Two?',' ']});store.close();
  store=new InterviewLibraryStore(join(dir,'library.sqlite'),[session('newer',4,'should not overwrite')]);
  expect(store.get()).toMatchObject({resumeText:'updated resume',questions:['One?','Two?']});
 } finally {store?.close();if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');rmSync(dir,{recursive:true,force:true});}
});
it('new interview sessions inherit a snapshot while existing resumes, jobs, and written tests stay separate', () => {
 const lib={resumeName:'cv',resumeText:'my resume',resumeSource:'manual',questions:['Q?']};const old=session('old',1,'own resume');
 expect(withDefaultResume(old,lib)).toBe(old);expect(withDefaultResume({...old,resumeText:undefined,workspace:'written'},lib).resumeText).toBeUndefined();
 const created=withDefaultResume(session('new',2),lib);lib.resumeText='changed';expect(created.resumeText).toBe('my resume');expect(created.jdText).toBeUndefined();expect(created.turns).toEqual([]);
});
it('keeps a legacy auto-seeded resume available for import and preserves an explicitly empty default', () => {
 const {root,dir}=folder();let store: InterviewLibraryStore | undefined;
 try {
  const file = join(dir, 'library.sqlite');
  store = new InterviewLibraryStore(file);
  store.save({resumeName:'knowledge.md', resumeText:'legacy resume', resumeSource:LEGACY_GLOBAL_SOURCE, questions:[]});
  store.close();
  store = new InterviewLibraryStore(file);
  expect(store.get().resumeText).toBe('legacy resume');
  expect(withDefaultResume(session('empty', 1), store.get()).resumeText).toBeUndefined();
  store.save({resumeName:'',resumeText:'',resumeSource:'',questions:[]});store.close();store=new InterviewLibraryStore(file,[session('old',1,'old resume')]);expect(store.get().resumeText).toBe('');expect(store.get().questions).toEqual([]);
 }finally{store?.close();if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');rmSync(dir,{recursive:true,force:true});}
});

it('migrates an existing resume database without losing resume or questions and persists JD', () => {
 const {root,dir}=folder(); let store: InterviewLibraryStore | undefined;
 try {
  const file=join(dir,'old.sqlite'); const db=new DatabaseSync(file);
  db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, resume_name TEXT, resume_text TEXT, resume_source TEXT); INSERT INTO profile VALUES(1,'old','original resume','old source'); CREATE TABLE questions(position INTEGER PRIMARY KEY,text TEXT); INSERT INTO questions VALUES(0,'Original question?')"); db.close();
  store=new InterviewLibraryStore(file); expect(store.get()).toMatchObject({resumeText:'original resume',questions:['Original question?'],jdText:''});
  store.save({...store.get(),jdName:'role.md',jdText:'Selected role',jdSource:'manual'}); store.close(); store=new InterviewLibraryStore(file);
  expect(store.get()).toMatchObject({resumeText:'original resume',jdText:'Selected role',questions:['Original question?']});
  const created=withDefaultResume(session('fresh',2),store.get()); expect(created.jdText).toBeUndefined();
  expect(withDefaultResume({...created,jdText:'own role'},store.get()).jdText).toBe('own role');
  expect(withDefaultResume({...session('written',2),workspace:'written'},store.get()).jdText).toBeUndefined();
  store.save({...store.get(),jdText:''});store.close();store=new InterviewLibraryStore(file);expect(store.get().jdText).toBe('');
 } finally {store?.close();if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');rmSync(dir,{recursive:true,force:true});}
});

it('preserves the legacy default JD when a resume-only client omits the optional JD fields', () => {
  const { root, dir } = folder();
  const file = join(dir, 'materials.sqlite');
  let store = new InterviewLibraryStore(file);
  try {
    store.save({ ...store.get(), resumeName: 'Original CV', resumeText: 'Synthetic resume', resumeSource: 'manual',
      jdName: 'Old role', jdText: 'Synthetic legacy role', jdSource: 'old-default', questions: ['Q?'] });
    store.save({ resumeName: 'Updated CV', resumeText: 'Updated synthetic resume', resumeSource: 'manual', questions: ['Q?'] });
    store.close();
    store = new InterviewLibraryStore(file);
    expect(store.get()).toMatchObject({ resumeName: 'Updated CV', resumeText: 'Updated synthetic resume',
      jdName: 'Old role', jdText: 'Synthetic legacy role', jdSource: 'old-default', questions: ['Q?'] });
    // The previous default remains opt-in, never automatically applied to a new interview.
    expect(withDefaultResume(session('new', 2), store.get()).jdText).toBeUndefined();
    store.save({ ...store.get(), jdName: '', jdText: '', jdSource: '' });
    expect(store.get()).toMatchObject({ jdName: '', jdText: '', jdSource: '' });
  } finally {
    store.close();
    if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
    rmSync(dir, { recursive: true, force: true });
  }
});

it('retains prepared bilingual answers across migration, old-client saves and reopen, and prunes removed questions', () => {
 const {root,dir}=folder();let store: InterviewLibraryStore | undefined;
 try {
  const file=join(dir,'bank.sqlite');store=new InterviewLibraryStore(file);
  store.save({...store.get(),questions:['Question A?','Question B?'],answers:{'Question A?':{english:'English answer',chinese:'中文翻译',materialKey:'key'}}});
  store.close();store=new InterviewLibraryStore(file);
  expect(store.get().answers?.['Question A?']).toEqual({english:'English answer',chinese:'中文翻译',materialKey:'key'});
  const {answers,...legacy}=store.get();store.save(legacy);expect(store.get().answers).toEqual(answers);
  expect(()=>store!.save({...store!.get(),answers:{bad:{english:123} as never}})).toThrow();expect(store.get().questions).toEqual(['Question A?','Question B?']);
  store.save({...store.get(),questions:['Question B?']});expect(store.get().answers).toEqual({});
 }finally{store?.close();if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');rmSync(dir,{recursive:true,force:true});}
});

it('restores both job-specific answers after preparing the same question for a second job', () => {
  const { root, dir } = folder();
  const file = join(dir, 'roles.sqlite');
  const question = 'Why this role?';
  const answer = (role: string) => ({ english: 'I like ' + role, chinese: '我喜欢这个岗位。', materialKey: bankMaterialKey('Synthetic CV', role) });
  let store = new InterviewLibraryStore(file);
  try {
    for (const role of ['Role A', 'Role B']) {
      store.save({ ...store.get(), questions: [question], answers: { [question]: answer(role) } });
    }
    store.close();
    store = new InterviewLibraryStore(file);
    for (const role of ['Role A', 'Role B']) {
      expect(matchBankAnswer(question, store.get(), answer(role).materialKey)?.answer).toEqual(answer(role));
    }
    expect(matchBankAnswer(question, store.get(), answer('Role C').materialKey)).toBeUndefined();
    store.save({ ...store.get(), questions: [] });
    store.save({ ...store.get(), questions: [question] });
    expect(matchBankAnswer(question, store.get(), answer('Role A').materialKey)).toBeUndefined();
  } finally {
    store.close();
    if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
    rmSync(dir, { recursive: true, force: true });
  }
});

it('preparing a reduced draft preserves the other role and its saved question across reopen', () => {
  const { root, dir } = folder();
  const file = join(dir, 'draft-roles.sqlite');
  const shared = 'Why this role?', remaining = 'Describe your prototype?';
  const answer = (role: string) => ({ english: 'I prepared for ' + role, chinese: '这是该岗位的答案。', materialKey: bankMaterialKey('Synthetic CV', role) });
  let store = new InterviewLibraryStore(file);
  try {
    store.save({ questions: [shared, remaining], answers: { [shared]: answer('Role A') } });
    store.save({ questions: [shared, remaining], answers: { [shared]: answer('Role B') } });
    // B removes the shared question only from the draft, then prepares the remaining one.
    store.save({ mode: 'prepare', questions: [remaining], answers: { [remaining]: answer('Role B') } });
    store.close();
    store = new InterviewLibraryStore(file);
    expect(store.get().questions).toEqual([shared, remaining]);
    expect(matchBankAnswer(shared, store.get(), answer('Role A').materialKey)?.answer).toEqual(answer('Role A'));
    expect(matchBankAnswer(shared, store.get(), answer('Role B').materialKey)?.answer).toEqual(answer('Role B'));
    expect(matchBankAnswer(remaining, store.get(), answer('Role B').materialKey)?.answer).toEqual(answer('Role B'));
    expect(matchBankAnswer(shared, store.get(), answer('Role C').materialKey)).toBeUndefined();
    // A newly prepared question is still added, while an explicit full save retains deletion semantics.
    const added = 'A new question?';
    store.save({ mode: 'prepare', questions: [added], answers: { [added]: answer('Role B') } });
    expect(store.get().questions).toEqual([shared, remaining, added]);
    store.save({ questions: [remaining, added], answers: store.get().answers });
    expect(store.get().questions).toEqual([remaining, added]);
  } finally {
    store.close();
    if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
    rmSync(dir, { recursive: true, force: true });
  }
});

it('does not introduce an unreadable multi-line question through a new save or preparation', () => {
  const {root,dir}=folder();
  const store=new InterviewLibraryStore(join(dir,'library.sqlite'));
  try {
    const before=store.get();
    const text='First line\nSecond line';
    const answer={english:'Fictional answer',chinese:'虚构答案',materialKey:'fictional'};
    expect(()=>store.save({questions:[text],answers:{[text]:answer}})).toThrow(/单行|single-line/);
    expect(()=>store.save({mode:'prepare',questions:[text],answers:{[text]:answer}})).toThrow(/单行|single-line/);
    expect(store.get()).toEqual(before);
    store.save({questions:['  First question  ','First question',' ','Second question']});
    expect(store.get().questions).toEqual(['First question','Second question']);
  } finally {
    store.close();
    if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(['current-and-history', 'history-only', 'legacy-questions', 'missing-profile-table'] as const)(
  'does not seed defaults over a partially restored library (%s)', (kind) => {
    const { root, dir } = folder();
    const file = join(dir, 'damaged.sqlite');
    const question = 'Fictional role question?';
    const answer = (role: string) => ({ english: 'Sample for ' + role, chinese: '虚构岗位答案', materialKey: role });
    let store: InterviewLibraryStore | undefined;
    try {
      if (kind === 'legacy-questions') {
        const db = new DatabaseSync(file);
        db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, resume_name TEXT, resume_text TEXT, resume_source TEXT); CREATE TABLE questions (position INTEGER PRIMARY KEY, text TEXT); INSERT INTO questions VALUES (0,'Legacy fictional question?')");
        db.close();
      } else {
        store = new InterviewLibraryStore(file);
        store.save({ questions: [question], answers: { [question]: answer('A') } });
        store.save({ questions: [question], answers: { [question]: answer('B') } });
        store.close(); store = undefined;
        const db = new DatabaseSync(file);
        if (kind === 'missing-profile-table') db.exec('DROP TABLE profile');
        else db.exec('DELETE FROM profile');
        if (kind === 'history-only') db.exec('DELETE FROM questions');
        db.close();
      }
      const before = readFileSync(file);
      // This is exactly the constructor used by application startup.
      let startupError: unknown;
      try { store = new InterviewLibraryStore(file, [session('newer', 9, 'Do not seed over saved answers')]); }
      catch (error) { startupError = error; }
      const counts = new DatabaseSync(file, { readOnly: true });
      try {
        expect({
          rejected: startupError instanceof Error && /profile|资料记录/.test(startupError.message),
          unchanged: readFileSync(file).equals(before),
          questions: counts.prepare('SELECT COUNT(*) AS n FROM questions').get()?.n,
          history: kind === 'legacy-questions' && !counts.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='answer_history'").get()
            ? 0 : counts.prepare('SELECT COUNT(*) AS n FROM answer_history').get()?.n,
        }).toEqual({ rejected: true, unchanged: true, questions: kind === 'history-only' ? 0 : 1,
          history: kind === 'legacy-questions' ? 0 : 1 });
      } finally { counts.close(); }
      expect(readFileSync(file)).toEqual(before);
      const check = new DatabaseSync(file, { readOnly: true });
      try {
        if (kind === 'legacy-questions') expect(check.prepare('SELECT text FROM questions').all()).toEqual([{ text: 'Legacy fictional question?' }]);
        else {
          if (kind !== 'history-only') expect(check.prepare('SELECT text, english FROM questions').all()).toEqual([{ text: question, english: 'Sample for B' }]);
          expect(check.prepare('SELECT english FROM answer_history').all()).toEqual([{ english: 'Sample for A' }]);
        }
      } finally { check.close(); }
      if (kind === 'current-and-history') {
        // Only a deliberately repaired disposable copy can be reopened.
        const repaired = new DatabaseSync(file);
        repaired.prepare('INSERT INTO profile (id, resume_name, resume_text, resume_source) VALUES (1,?,?,?)')
          .run('Recovered fictional CV', 'Fictional CV text', 'manual repair');
        repaired.close();
        store = new InterviewLibraryStore(file);
        const restored = store.get();
        expect(restored.questions).toEqual([question]);
        expect(restored.answers?.[question]).toEqual(answer('B'));
        expect(restored.answerHistory?.[question]).toEqual([answer('A')]);
      }
    } finally {
      store?.close();
      if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it('refuses to save after the initialized profile disappears, preserving question and answer history bytes', () => {
  const { root, dir } = folder();
  const file = join(dir, 'external-edit.sqlite');
  const q = 'Fictional current question?';
  const store = new InterviewLibraryStore(file);
  try {
    store.save({ questions: [q], answers: { [q]: { english: 'old', chinese: '旧', materialKey: 'old' } } });
    store.save({ questions: [q], answers: { [q]: { english: 'current', chinese: '新', materialKey: 'current' } } });
    const db = new DatabaseSync(file);
    db.exec('DELETE FROM profile'); db.close();
    const before = readFileSync(file);
    let saveError: unknown;
    try { store.save({ questions: ['New fictional question?'] }); } catch (error) { saveError = error; }
    const check = new DatabaseSync(file, { readOnly: true });
    try {
      expect({ rejected: saveError instanceof Error && /profile|资料记录/.test(saveError.message),
        unchanged: readFileSync(file).equals(before),
        questions: check.prepare('SELECT text, english FROM questions').all(),
        history: check.prepare('SELECT english FROM answer_history').all(),
      }).toEqual({ rejected: true, unchanged: true, questions: [{ text: q, english: 'current' }], history: [{ english: 'old' }] });
    } finally { check.close(); }
  } finally {
    store.close();
    if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['reopened-save', 'live-prepare'] as const)(
  'refuses to rewrite a library containing pre-existing orphaned history (%s)', (mode) => {
    const { root, dir } = folder();
    const file = join(dir, 'orphan-history.sqlite');
    const keep = 'Fictional retained question?', orphan = 'Fictional partially restored question?';
    const answer = (role: string) => ({ english: 'Fictional answer ' + role, chinese: '虚构答案', materialKey: role });
    let store = new InterviewLibraryStore(file);
    try {
      store.save({ questions: [keep, orphan], answers: { [keep]: answer('keep-A'), [orphan]: answer('A') } });
      store.save({ questions: [keep, orphan], answers: { [keep]: answer('keep-B'), [orphan]: answer('B') } });
      const db = new DatabaseSync(file);
      db.prepare('DELETE FROM questions WHERE text=?').run(orphan);
      db.close();
      if (mode === 'reopened-save') {
        store.close();
        store = new InterviewLibraryStore(file);
      }
      const before = readFileSync(file);
      const beforeLibrary = store.get();
      expect(beforeLibrary.answerHistory?.[orphan]).toEqual([answer('A')]);
      let error: unknown;
      try {
        if (mode === 'reopened-save') store.save({ ...beforeLibrary, resumeText: 'New unrelated fictional CV text' });
        else store.save({ mode: 'prepare', questions: [keep], answers: { [keep]: answer('keep-C') } });
      } catch (e) { error = e; }
      const check = new DatabaseSync(file, { readOnly: true });
      try {
        expect({
          rejected: error instanceof Error && /orphan|历史答案缺少对应题目/.test(error.message),
          unchanged: readFileSync(file).equals(before),
          history: check.prepare('SELECT question, english FROM answer_history ORDER BY question').all(),
          current: check.prepare('SELECT text, english FROM questions ORDER BY position').all(),
        }).toEqual({
          rejected: true, unchanged: true,
          history: [{ question: orphan, english: 'Fictional answer A' }, { question: keep, english: 'Fictional answer keep-A' }],
          current: [{ text: keep, english: 'Fictional answer keep-B' }],
        });
      } finally { check.close(); }
      expect(store.get()).toEqual(beforeLibrary);
      // Repair only a disposable synthetic copy by restoring the exact question.
      const repair = new DatabaseSync(file);
      repair.prepare('INSERT INTO questions(position,text,english,chinese,material_key) VALUES (1,?,?,?,?)')
        .run(orphan, answer('B').english, answer('B').chinese, answer('B').materialKey);
      repair.close();
      store.save({ ...store.get(), resumeText: 'New independent fictional CV' });
      store.close(); store = new InterviewLibraryStore(file);
      expect(store.get().answerHistory?.[orphan]).toEqual([answer('A')]);
      expect(store.get().answers?.[orphan]).toEqual(answer('B'));
      expect(store.get().answerHistory?.[keep]).toEqual([answer('keep-A')]);
      // Normal intentional deletion of an existing, valid question still prunes its history.
      store.save({ ...store.get(), questions: [keep] });
      expect(store.get().answerHistory?.[orphan]).toBeUndefined();
      expect(store.get().answerHistory?.[keep]).toEqual([answer('keep-A')]);
    } finally {
      store.close();
      if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.each(['ordinary-save', 'checkpoint', 'blank-current', 'identical'] as const)(
  'preserves pre-existing same-material answer conflicts without choosing a winner (%s)', (mode) => {
    const { root, dir } = folder();
    const file = join(dir, 'same-slot.sqlite');
    const question = 'Fictional question?', keep = 'Another fictional question?';
    const current = { english: 'Current synthetic answer', chinese: '当前虚构答案', materialKey: mode === 'blank-current' ? '' : 'A' };
    const prior = { ...current, materialKey: 'B', english: 'Prior synthetic answer' };
    let store = new InterviewLibraryStore(file);
    try {
      store.save({ questions: [question, keep], answers: { [question]: prior } });
      store.save({ questions: [question, keep], answers: { [question]: current } });
      store.close();
      const db = new DatabaseSync(file);
      try {
        // Simulate a partial restore retaining two answers in one material slot.
        const duplicate = mode === 'identical' ? current : mode === 'checkpoint'
          ? { ...current, chinese: '不同的历史译文' } : { ...current, english: 'Older conflicting synthetic answer' };
        if (mode === 'blank-current') db.prepare("UPDATE questions SET english='', chinese='' WHERE text=?").run(question);
        db.prepare('INSERT INTO answer_history VALUES (?,?,?,?)')
          .run(question, current.materialKey, duplicate.english, duplicate.chinese);
      } finally { db.close(); }
      store = new InterviewLibraryStore(file);
      const before = readFileSync(file), beforeLibrary = store.get();
      if (mode === 'identical') {
        store.save({ ...beforeLibrary, resumeText: 'Updated fictional CV' });
        store.close(); store = new InterviewLibraryStore(file);
        expect(store.get().answers?.[question]).toEqual(current);
        expect(store.get().answerHistory?.[question]).toEqual([prior]);
        return;
      }
      let failure: unknown;
      try {
        if (mode === 'checkpoint') store.save({ mode: 'prepare', questions: [keep],
          answers: { [keep]: { ...prior, materialKey: 'C' } } });
        else store.save({ ...beforeLibrary, resumeText: 'Updated fictional CV' });
      } catch (error) { failure = error; }
      const after = new DatabaseSync(file, { readOnly: true });
      try {
        expect({
          refused: failure instanceof Error && /conflicting.*answer|同一资料.*答案冲突/i.test(failure.message),
          unchanged: readFileSync(file).equals(before),
          historyCount: after.prepare('SELECT COUNT(*) AS n FROM answer_history').get()?.n,
          unchangedLibrary: JSON.stringify(store.get()) === JSON.stringify(beforeLibrary),
        }).toEqual({ refused: true, unchanged: true, historyCount: 2, unchangedLibrary: true });
      } finally { after.close(); }
      store.close(); store = new InterviewLibraryStore(file);
      expect(store.get()).toEqual(beforeLibrary);
    } finally {
      store.close();
      if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
      rmSync(dir, { recursive: true, force: true });
    }
  },
);


it.each(['latest', 'history', 'checkpoint'] as const)('protects complete answer from a one-language replacement (%s)', mode => {
  const {root, dir} = folder();
  const file = join(dir, 'partial-replacement.sqlite');
  let store = new InterviewLibraryStore(file);
  const q = 'Fictional question?';
  const a = {english:'Original role A answer.', chinese:'原岗位甲答案。', materialKey:'A'};
  const b = {english:'Original role B answer.', chinese:'原岗位乙答案。', materialKey:'B'};
  try {
    for (const answer of mode === 'latest' ? [b, a] : [a, b]) {
      store.save({questions:[q], answers:{[q]:answer}});
    }
    const previous = store.get(), bytes = readFileSync(file);
    const invalid = {...a, [mode === 'latest' ? 'english' : 'chinese']: ' '};
    const update = {questions:[q], answers:{[q]:invalid}};
    expect(() => store.save(mode === 'checkpoint' ? {...update, mode:'prepare'} : update)).toThrow(/完整|bilingual/i);
    expect(store.get()).toEqual(previous);
    expect(readFileSync(file)).toEqual(bytes);
    store.close(); store = new InterviewLibraryStore(file);
    expect(answerForMaterial(store.get(), q, 'A')).toEqual(a);
    expect(answerForMaterial(store.get(), q, 'B')).toEqual(b);
    const corrected = {...a, english:'Corrected role A answer.'};
    store.save({questions:[q], answers:{[q]:corrected}});
    expect(answerForMaterial(store.get(), q, 'A')).toEqual(corrected);
    expect(answerForMaterial(store.get(), q, 'B')).toEqual(b);
    // A distinct new material's partial draft must not discard either role.
    const partial = {...a, chinese:'', materialKey:'C'};
    store.save({questions:[q], answers:{[q]:partial}});
    expect(answerForMaterial(store.get(), q, 'C')).toEqual(partial);
    expect(answerForMaterial(store.get(), q, 'A')).toEqual(corrected);
    expect(answerForMaterial(store.get(), q, 'B')).toEqual(b);
    // Explicitly clearing both fields retains the existing deletion behavior.
    // Other material slots must remain independently recoverable.
    store.save({questions:[q], answers:{[q]:{english:'', chinese:'', materialKey:'A'}}});
    expect(answerForMaterial(store.get(), q, 'A')).toBeUndefined();
    expect(answerForMaterial(store.get(), q, 'B')).toEqual(b);
    expect(answerForMaterial(store.get(), q, 'C')).toEqual(partial);
  } finally {
    store.close();
    if (!resolve(dir).startsWith(root + sep)) throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});

const restoredTextCases = [
  ['profile', 'resume_text', 'id=1'],
  ['profile', 'jd_text', 'id=1'],
  ['questions', 'text', 'position=0'],
  ['questions', 'english', 'position=0'],
  ['questions', 'chinese', 'position=0'],
  ['questions', 'material_key', 'position=0'],
  ['answer_history', 'english', "material_key='A'"],
  ['answer_history', 'chinese', "material_key='A'"],
  ['answer_history', 'material_key', "material_key='A'"],
] as const;
it.each(restoredTextCases)('preserves malformed restored text in %s.%s at startup and while saving', (table,column,where) => {
  const {root,dir}=folder();
  const file=join(dir,'restored-text.sqlite');
  const q='Synthetic question?';
  const a={english:'Fictional answer A',chinese:'虚构甲',materialKey:'A'};
  const b={english:'Fictional answer B',chinese:'虚构乙',materialKey:'B'};
  let store: InterviewLibraryStore | undefined = new InterviewLibraryStore(file);
  let reopened: InterviewLibraryStore | undefined;
  try {
    store.save({...store.get(),resumeName:'CV',resumeText:'Synthetic CV',jdText:'Synthetic role',
      questions:[q],answers:{[q]:a}});
    store.save({questions:[q],answers:{[q]:b}});
    const valid=store.get();
    const db=new DatabaseSync(file);
    const raw=Buffer.from('虚构二进制资料');
    try {
      db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${where}`).run(raw);
      expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');
      expect(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE typeof(${column})='blob'`).get()).toHaveProperty('n',1);
    } finally {db.close();}
    const before=readFileSync(file);
    // A live instance must not turn the malformed value into comma-separated
    // decimal bytes and then overwrite the original during an ordinary save.
    expect.soft(()=>store!.get()).toThrow(/invalid stored text|存储文本异常/i);
    expect.soft(()=>store!.save({...valid,resumeName:'Edited fictional CV'})).toThrow(/invalid stored text|存储文本异常/i);
    expect.soft(readFileSync(file)).toEqual(before);
    store.close(); store=undefined;
    // Startup follows the same refusal path, before creating/migrating tables.
    expect.soft(()=>{reopened=new InterviewLibraryStore(file);}).toThrow(/invalid stored text|存储文本异常/i);
    expect(readFileSync(file)).toEqual(before);
  } finally {
    reopened?.close();store?.close();
    if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(['blob','null'])('rejects malformed %s before migrating a legacy database, but opens valid old text', (kind) => {
  const {root,dir}=folder();
  const file=join(dir,'legacy-text.sqlite');
  let store:InterviewLibraryStore|undefined;
  try {
    const db=new DatabaseSync(file);
    db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY,resume_name TEXT,resume_text TEXT,resume_source TEXT); INSERT INTO profile VALUES(1,'Legacy','old','legacy'); CREATE TABLE questions(position INTEGER PRIMARY KEY,text TEXT); INSERT INTO questions VALUES(0,'Synthetic question?')");
    db.prepare('UPDATE profile SET resume_text=?').run(kind === 'blob' ? Buffer.from('虚构旧简历') : null);
    db.close();
    const bytes=readFileSync(file);
    expect.soft(()=>{store=new InterviewLibraryStore(file);}).toThrow(/invalid stored text|存储文本异常/i);
    expect(readFileSync(file)).toEqual(bytes);
    const repaired=new DatabaseSync(file);
    repaired.prepare('UPDATE profile SET resume_text=?').run('虚构旧简历');
    repaired.close();
    store=new InterviewLibraryStore(file);
    expect(store.get()).toMatchObject({resumeText:'虚构旧简历',questions:['Synthetic question?'],jdText:''});
  } finally {
    store?.close();
    if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});


it('rechecks text storage under the write lock if a preflight snapshot became stale', () => {
  const {root,dir}=folder();
  const file=join(dir,'stale-snapshot.sqlite');
  const store=new InterviewLibraryStore(file);
  const q='Synthetic question?';
  const a={english:'Fictional role A',chinese:'虚构甲',materialKey:'A'};
  let damagedBytes:Buffer|undefined;
  try {
    store.save({questions:[q], answers:{[q]:a}});
    const valid=store.get();
    const realGet=store.get.bind(store);
    // Simulate a cooperating second connection changing a row at the exact
    // boundary between the real read and the store acquiring its write lock.
    store.get=()=>{
      const snapshot=realGet();
      if (!damagedBytes) {
        const db=new DatabaseSync(file);
        db.prepare('UPDATE questions SET english=? WHERE position=0').run(Buffer.from('Fictional external BLOB'));
        db.close();
        damagedBytes=readFileSync(file);
      }
      return snapshot;
    };
    expect.soft(()=>store.save({...valid,resumeName:'Fictional edit'})).toThrow(/invalid stored text|存储文本异常/i);
    expect(damagedBytes).toBeDefined();
    expect(readFileSync(file)).toEqual(damagedBytes);
  } finally {
    store.close();
    if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(['startup', 'live'] as const)('refuses a history layout that can erase another material version (%s)', mode => {
  const {root, dir} = folder();
  const file = join(dir, 'unique-history.sqlite');
  let store: InterviewLibraryStore | undefined = new InterviewLibraryStore(file);
  const question = 'Fictional material question?';
  const [a,b,c] = ['A','B','C'].map(materialKey => ({
    english: 'Synthetic answer ' + materialKey, chinese: '虚构答案 ' + materialKey, materialKey,
  }));
  try {
    store.save({questions:[question], answers:{[question]:a}});
    store.save({questions:[question], answers:{[question]:b}});
    if (mode === 'startup') { store.close(); store=undefined; }
    const db = new DatabaseSync(file);
    db.exec('CREATE UNIQUE INDEX unexpected_question_unique ON answer_history(question)');
    db.close();
    const before = readFileSync(file);
    const attempt = () => {
      if (!store) store = new InterviewLibraryStore(file);
      store.save({questions:[question], answers:{[question]:c}});
    };
    let error: unknown;
    try { attempt(); } catch (e) { error=e; }
    // Read independently: the old implementation silently evicts A when B is archived.
    const inspect = new DatabaseSync(file, {readOnly:true});
    const history = inspect.prepare('SELECT material_key FROM answer_history ORDER BY material_key').all().map(row=>row.material_key);
    const current = inspect.prepare('SELECT material_key FROM questions WHERE text=?').get(question)?.material_key;
    inspect.close();
    expect({history,current}).toEqual({history:['A'],current:'B'});
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(/唯一约束|unique constraint/i);
    if (mode === 'startup') expect(store).toBeUndefined();
    expect(readFileSync(file)).toEqual(before);
    store?.close(); store=undefined;
    const repair = new DatabaseSync(file);
    // An ordinary non-unique lookup index cannot evict archive rows.
    repair.exec('DROP INDEX unexpected_question_unique; CREATE INDEX ordinary_question_lookup ON answer_history(question)'); repair.close();
    store = new InterviewLibraryStore(file);
    store.save({questions:[question], answers:{[question]:c}});
    expect(['A','B','C'].map(key => answerForMaterial(store!.get(),question,key))).toEqual([a,b,c]);
  } finally {
    store?.close();
    if (!resolve(dir).startsWith(root+sep)) throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(['startup', 'live'] as const)('rejects a restored history primary key that collapses distinct material versions (%s)', mode => {
  const {root, dir} = folder();
  const file = join(dir, 'history-key.sqlite');
  let store: InterviewLibraryStore | undefined = new InterviewLibraryStore(file);
  const question = 'Fictional history key question?';
  const [a,b,c] = ['A','B','C'].map(materialKey => ({
    english: 'Synthetic answer ' + materialKey, chinese: '虚构答案 ' + materialKey, materialKey,
  }));
  try {
    store.save({questions:[question], answers:{[question]:a}});
    store.save({questions:[question], answers:{[question]:b}});
    if (mode === 'startup') { store.close(); store=undefined; }
    const db = new DatabaseSync(file);
    // A structurally readable restored table may use the wrong primary key,
    // without an extra unique index. Its two existing material answers fit.
    db.exec(`CREATE TABLE damaged (question TEXT NOT NULL PRIMARY KEY,
      material_key TEXT NOT NULL, english TEXT NOT NULL, chinese TEXT NOT NULL);
      INSERT INTO damaged SELECT * FROM answer_history;
      DROP TABLE answer_history; ALTER TABLE damaged RENAME TO answer_history`);
    expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');
    db.close();
    const before = readFileSync(file);
    let error: unknown;
    try {
      if (!store) store = new InterviewLibraryStore(file);
      store.save({questions:[question], answers:{[question]:c}});
    } catch (e) { error=e; }
    const inspect = new DatabaseSync(file, {readOnly:true});
    const history = inspect.prepare('SELECT material_key FROM answer_history ORDER BY material_key').all().map(row=>row.material_key);
    const current = inspect.prepare('SELECT material_key FROM questions WHERE text=?').get(question)?.material_key;
    inspect.close();
    expect.soft({history,current}).toEqual({history:['A'],current:'B'});
    expect.soft(error).toBeInstanceOf(Error);
    expect.soft(String(error)).toMatch(/主键|primary key/i);
    expect.soft(readFileSync(file).equals(before)).toBe(true);
    if (mode === 'startup') expect.soft(store === undefined).toBe(true);
    store?.close(); store=undefined;
    // On a valid independently restored fixture, three versions still work.
    const validFile = join(dir, 'valid.sqlite');
    store = new InterviewLibraryStore(validFile);
    for (const answer of [a,b,c]) store.save({questions:[question],answers:{[question]:answer}});
    store.close(); store=undefined;
    store=new InterviewLibraryStore(validFile);
    expect(['A','B','C'].map(key=>answerForMaterial(store!.get(),question,key))).toEqual([a,b,c]);
  } finally {
    store?.close();
    if (!resolve(dir).startsWith(root+sep)) throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(['startup', 'live'] as const)('refuses physically reordered history columns before archiving bilingual answers (%s)', mode => {
  const {root,dir}=folder();
  const file=join(dir,'reordered-history.sqlite');
  let store: InterviewLibraryStore | undefined = new InterviewLibraryStore(file);
  const question='Fictional reordered columns question?';
  const [a,b,c]=['A','B','C'].map(materialKey=>({english:`Synthetic English ${materialKey}`,chinese:`虚构中文 ${materialKey}`,materialKey}));
  try {
    for (const answer of [a,b]) store.save({questions:[question],answers:{[question]:answer}});
    if (mode==='startup') { store.close(); store=undefined; }
    const restored=new DatabaseSync(file);
    // A database reconstructed from a dump can retain its named values and
    // correct composite primary key but put the languages in reverse order.
    restored.exec(`CREATE TABLE reordered (question TEXT NOT NULL, material_key TEXT NOT NULL,
      chinese TEXT NOT NULL, english TEXT NOT NULL, PRIMARY KEY(question,material_key));
      INSERT INTO reordered (question,material_key,chinese,english) SELECT question,material_key,chinese,english FROM answer_history;
      DROP TABLE answer_history; ALTER TABLE reordered RENAME TO answer_history`);
    expect(restored.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');
    restored.close();
    const before=readFileSync(file);
    let error: unknown;
    try {
      if (!store) store=new InterviewLibraryStore(file);
      store.save({questions:[question],answers:{[question]:c}});
    } catch(e) {error=e;}
    const inspect=new DatabaseSync(file,{readOnly:true});
    const archive=inspect.prepare('SELECT material_key AS materialKey,english,chinese FROM answer_history ORDER BY material_key').all();
    const current=inspect.prepare('SELECT material_key AS materialKey,english,chinese FROM questions WHERE text=?').get(question);
    inspect.close();
    // Old code commits C and saves B with its English and Chinese swapped.
    expect.soft(archive).toEqual([a]);
    expect.soft(current).toEqual(b);
    expect.soft(error).toBeInstanceOf(Error);
    expect.soft(String(error)).toMatch(/字段顺序|column layout/i);
    expect.soft(readFileSync(file).equals(before)).toBe(true);
    if (mode==='startup') expect.soft(store===undefined).toBe(true);
    store?.close(); store=undefined;
    // Verify the ordinary schema still stores all three complete answers.
    const validFile=join(dir,'valid-layout.sqlite');
    store=new InterviewLibraryStore(validFile);
    for (const answer of [a,b,c]) store.save({questions:[question],answers:{[question]:answer}});
    store.close();store=undefined;
    store=new InterviewLibraryStore(validFile);
    expect(['A','B','C'].map(key=>answerForMaterial(store!.get(),question,key))).toEqual([a,b,c]);
  } finally {
    store?.close(); if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');
    rmSync(dir,{recursive:true,force:true});
  }
});

it.each(['startup', 'live'] as const)('refuses a restored case-insensitive history key before losing distinct archive questions (%s)', mode => {
  const {root,dir}=folder();
  const file=join(dir,'history-collation.sqlite');
  let store: InterviewLibraryStore | undefined = new InterviewLibraryStore(file);
  const questions=['Synthetic SQL A', 'Synthetic SQL a'];
  const previous = questions.map((q,i)=>({english:'Fictional previous '+i,chinese:'虚构原答案 '+i,materialKey:bankMaterialKey('CV','Role A')}));
  const next = questions.map((q,i)=>({english:'Fictional next '+i,chinese:'虚构新答案 '+i,materialKey:bankMaterialKey('CV','Role B')}));
  const answers=(values: typeof previous)=>Object.fromEntries(questions.map((q,i)=>[q,values[i]]));
  try {
    store.save({questions,answers:answers(previous)});
    if(mode==='startup'){store.close();store=undefined;}
    const db=new DatabaseSync(file);
    db.exec(`CREATE TABLE restored (question TEXT NOT NULL COLLATE NOCASE, material_key TEXT NOT NULL,
      english TEXT NOT NULL, chinese TEXT NOT NULL, PRIMARY KEY(question, material_key));
      INSERT INTO restored SELECT * FROM answer_history;
      DROP TABLE answer_history; ALTER TABLE restored RENAME TO answer_history`);
    expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');
    db.close();
    const before=readFileSync(file);
    let error: unknown;
    try {
      if(!store)store=new InterviewLibraryStore(file);
      store.save({questions,answers:answers(next)});
    } catch(e){error=e;}
    const inspect=new DatabaseSync(file,{readOnly:true});
    const current=inspect.prepare('SELECT text,english,chinese,material_key AS materialKey FROM questions ORDER BY position').all();
    const archive=inspect.prepare('SELECT question,english,chinese,material_key AS materialKey FROM answer_history').all();
    inspect.close();
    // On the old code both current questions advance, but one old answer is lost.
    expect.soft({current,archive}).toEqual({current:questions.map((text,i)=>({text,...previous[i]})),archive:[]});
    expect.soft(error).toBeInstanceOf(Error);
    expect.soft(String(error)).toMatch(/排序规则|collation/i);
    expect.soft(readFileSync(file)).toEqual(before);
    if(mode==='startup')expect.soft(store).toBeUndefined();
    store?.close();store=undefined;
    store=new InterviewLibraryStore(join(dir,'valid.sqlite'));
    for(const values of [previous,next])store.save({questions,answers:answers(values)});
    store.close();store=new InterviewLibraryStore(join(dir,'valid.sqlite'));
    for(const [i,q] of questions.entries()){
      expect(answerForMaterial(store.get(),q,previous[i].materialKey)).toEqual(previous[i]);
      expect(answerForMaterial(store.get(),q,next[i].materialKey)).toEqual(next[i]);
    }
  } finally {store?.close();if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');rmSync(dir,{recursive:true,force:true});}
});

it('uses exact identity when cleaning history even if a restored column collation differs from its binary primary key', () => {
  const {root,dir}=folder();const file=join(dir,'history-binary-index.sqlite');
  let store: InterviewLibraryStore | undefined = new InterviewLibraryStore(file);
  const questions=['Synthetic Q','Synthetic q'];
  const prev = questions.map((q,i)=>({english:'Fictional old '+i,chinese:'虚构旧 '+i,materialKey:bankMaterialKey('CV','Role A')}));
  const next=questions.map((q,i)=>({english:'Fictional new '+i,chinese:'虚构新 '+i,materialKey:bankMaterialKey('CV','Role B')}));
  try{
    for(const values of [prev,next])store.save({questions,answers:Object.fromEntries(questions.map((q,i)=>[q,values[i]]))});
    store.close();store=undefined;
    const db=new DatabaseSync(file);
    db.exec(`CREATE TABLE restored (question TEXT NOT NULL COLLATE NOCASE, material_key TEXT NOT NULL, english TEXT NOT NULL, chinese TEXT NOT NULL,
       PRIMARY KEY(question COLLATE BINARY, material_key COLLATE BINARY));
       INSERT INTO restored SELECT * FROM answer_history;
       DROP TABLE answer_history; ALTER TABLE restored RENAME TO answer_history`);
    expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');db.close();
    store=new InterviewLibraryStore(file);
    store.save({questions:[questions[0]],answers:{[questions[0]]:next[0]}});
    store.close();store=new InterviewLibraryStore(file);
    expect.soft(Object.keys(store.get().answerHistory ?? {})).toEqual([questions[0]]);
    expect(answerForMaterial(store.get(),questions[0],prev[0].materialKey)).toEqual(prev[0]);
    expect(()=>store!.save({questions:[questions[0]],answers:{[questions[0]]:next[0]}})).not.toThrow();
  }finally{store?.close();if(!resolve(dir).startsWith(root+sep))throw Error('invalid path');rmSync(dir,{recursive:true,force:true});}
});
