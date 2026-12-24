import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { InterviewLibraryStore } from '../electron/interviewLibrary';
import { answerForMaterial, bankMaterialKey } from '../shared/interviewBank';

const cli = fileURLToPath(new URL('../tools/check-library-backup.mjs', import.meta.url));
const question = 'secret-fictional-question';
const makeAnswer = (role: string) => ({ english: `Synthetic answer for ${role}`, chinese: '虚构答案',
  materialKey: bankMaterialKey('secret-fictional-cv', role) });
const alpha = makeAnswer('Alpha');
const beta = makeAnswer('Beta');
const gamma = makeAnswer('Gamma');

it.each([
  ['complete', true, /题目 1；当前答案记录 1；历史答案记录 1/],
  ['empty', true, /题目 0；当前答案记录 0；历史答案记录 0/],
  ['uninitialized', false, /没有唯一的初始化/],
  ['orphan', false, /找不到对应题目/],
  ['same-slot-conflict', false, /同一资料.*答案冲突/],
  ['same-slot-identical', true, /题目 1；当前答案记录 1；历史答案记录 2/],
  ['truncated', false, /无法读取|结构检查/],
  ['zero-bytes', false, /不是可读取/],
  ['unrelated', false, /不是当前版本/],
  ['older-layout', false, /不是当前版本/],
  ['history-reordered', false, /列顺序或数量/],
  ['history-extra-column', false, /列顺序或数量/],
  ['profile-no-key', false, /主键/],
  ['history-no-key', false, /主键/],
  ['questions-no-key', false, /主键/],
  ['history-unique-index', false, /额外唯一约束/],
  ['history-unique-inline', false, /额外唯一约束/],
  ['profile-no-jd_name-default', false, /JD 空字符串默认值/],
  ['profile-no-jd_text-default', false, /JD 空字符串默认值/],
  ['profile-no-jd_source-default', false, /JD 空字符串默认值/],
  ['history-plain-index', true, /题目 1；当前答案记录 1；历史答案记录 1/],
  ['missing', false, /无法读取/],
  ['active-sidecar', false, /检测到日志/],
  ['wal-header', false, /使用 WAL/],
] as const)('checks %s backup without changing its contents or leaking paths/materials', (scenario, ok, message) => {
  const dir = mkdtempSync(join(tmpdir(), 'meeting-library-fictional-'));
  const file = join(dir, '私有 路径.sqlite');
  const scratch = join(dir, 'scratch');
  mkdirSync(scratch);
  try {
    if (scenario !== 'missing') {
      if (scenario === 'unrelated' || scenario === 'older-layout') {
        const db = new DatabaseSync(file);
        db.exec(scenario === 'unrelated' ? 'CREATE TABLE other (id INTEGER)' :
          'CREATE TABLE profile (id INTEGER PRIMARY KEY, resume_name TEXT, resume_text TEXT, resume_source TEXT);');
        db.close();
      } else {
        const store = new InterviewLibraryStore(file);
        try {
          store.save({ ...store.get(), resumeName: 'private-cv', resumeText: 'secret-fictional-cv',
            jdName: 'private-jd', jdText: 'secret-fictional-jd', questions: scenario === 'empty' ? [] : [question] });
          if (scenario !== 'empty') for (const answer of [alpha, beta]) {
            store.save({ mode: 'prepare', questions: [question], answers: { [question]: answer } });
          }
        } finally { store.close(); }
        if (scenario === 'same-slot-conflict' || scenario === 'same-slot-identical') {
          const db = new DatabaseSync(file);
          try {
            db.prepare('INSERT INTO answer_history VALUES (?,?,?,?)')
              .run(question, beta.materialKey, scenario === 'same-slot-conflict' ? 'Conflicting synthetic answer' : beta.english, beta.chinese);
            expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check', 'ok');
          } finally { db.close(); }
        }
        if (scenario === 'uninitialized' || scenario === 'orphan' || scenario === 'wal-header') {
          const db = new DatabaseSync(file);
          if (scenario === 'uninitialized') db.exec('DELETE FROM profile');
          else if (scenario === 'orphan') {
            db.prepare('INSERT INTO answer_history VALUES (?,?,?,?)').run('fictional-orphan', 'key', 'answer', '');
            expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check', 'ok');
          } else db.exec('PRAGMA journal_mode=WAL');
          db.close();
        }
        if (['history-reordered','history-extra-column','profile-no-key','history-no-key','questions-no-key',
          'history-unique-index','history-unique-inline','history-plain-index',
          'profile-no-jd_name-default','profile-no-jd_text-default','profile-no-jd_source-default'].includes(scenario)) {
          const db = new DatabaseSync(file);
          try {
            switch (scenario) {
              case 'history-reordered':
                db.exec(`CREATE TABLE reordered (material_key TEXT NOT NULL, question TEXT NOT NULL, english TEXT NOT NULL, chinese TEXT NOT NULL,
                         PRIMARY KEY(question, material_key));
                         INSERT INTO reordered SELECT material_key, question, english, chinese FROM answer_history;
                         DROP TABLE answer_history; ALTER TABLE reordered RENAME TO answer_history`);
                break;
              case 'history-unique-index':
                db.exec('CREATE UNIQUE INDEX only_one ON answer_history(question)');
                break;
              case 'history-plain-index':
                db.exec('CREATE INDEX by_question ON answer_history(question)');
                break;
              case 'history-unique-inline':
                db.exec(`CREATE TABLE tmp (question TEXT NOT NULL, material_key TEXT NOT NULL, english TEXT NOT NULL, chinese TEXT NOT NULL,
                         PRIMARY KEY(question, material_key), UNIQUE(question));
                         INSERT INTO tmp SELECT * FROM answer_history;
                         DROP TABLE answer_history; ALTER TABLE tmp RENAME TO answer_history`);
                break;
              case 'profile-no-jd_name-default':
              case 'profile-no-jd_text-default':
              case 'profile-no-jd_source-default': {
                const column = scenario.slice('profile-no-'.length, -'-default'.length);
                const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'profile'").get()?.sql;
                const definition = `${column} TEXT NOT NULL DEFAULT ''`;
                expect(schema).toEqual(expect.stringContaining(definition));
                db.exec(String(schema).replace('CREATE TABLE profile', 'CREATE TABLE tmp')
                  .replace(definition, `${column} TEXT NOT NULL`));
                db.exec('INSERT INTO tmp SELECT * FROM profile; DROP TABLE profile; ALTER TABLE tmp RENAME TO profile');
                break;
              }
              case 'history-extra-column': db.exec('ALTER TABLE answer_history ADD COLUMN revision INTEGER'); break;
              case 'profile-no-key':
                db.exec('CREATE TABLE tmp AS SELECT * FROM profile; DROP TABLE profile; ALTER TABLE tmp RENAME TO profile');
                break;
              case 'history-no-key':
                db.exec('CREATE TABLE tmp AS SELECT * FROM answer_history; DROP TABLE answer_history; ALTER TABLE tmp RENAME TO answer_history');
                break;
              case 'questions-no-key':
                db.exec('CREATE TABLE tmp AS SELECT * FROM questions; DROP TABLE questions; ALTER TABLE tmp RENAME TO questions');
                break;
            }
            expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check', 'ok');
          } finally { db.close(); }
        }
        if (scenario === 'truncated') writeFileSync(file, readFileSync(file).subarray(0, 4096));
        if (scenario === 'zero-bytes') writeFileSync(file, '');
        if (scenario === 'active-sidecar') writeFileSync(file + '-journal', 'synthetic separate journal');
      }
    }
    const originalNames = readdirSync(dir);
    const original = originalNames.filter(n => n !== 'scratch').map(n => [n, readFileSync(join(dir, n))] as const);
    const result = spawnSync(process.execPath, [cli, file], {
      encoding: 'utf-8', env: { ...process.env, TMPDIR: scratch, TEMP: scratch, TMP: scratch }, timeout: 15000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(ok ? 0 : 1);
    expect(ok ? result.stdout : result.stderr).toMatch(message);
    expect(result.stdout + result.stderr).not.toMatch(/secret-fictional|private-|私有 路径|Synthetic answer|fictional-orphan/);
    expect(readdirSync(dir)).toEqual(originalNames);
    expect(readdirSync(scratch)).toEqual([]);
    for (const [name, bytes] of original) expect(readFileSync(join(dir, name)).equals(bytes)).toBe(true);
    if (scenario === 'missing') expect(existsSync(file)).toBe(false);
    if (scenario === 'complete' || scenario === 'history-plain-index') {
      const trial = join(dir, 'restore-trial.sqlite');
      copyFileSync(file, trial);
      const reopened = new InterviewLibraryStore(trial);
      try {
        for (const answer of [alpha, beta]) {
          expect(answerForMaterial(reopened.get(), question, answer.materialKey)).toEqual(answer);
        }
        const {resumeName, resumeText, resumeSource} = reopened.get();
        // Exercise positional answer archival and the resume-only ON CONFLICT
        // in a separate trial, never while the checker runs against its input.
        reopened.save({resumeName, resumeText, resumeSource, questions:[question], answers:{[question]:gamma}});
      } finally { reopened.close(); }
      const afterSave=new InterviewLibraryStore(trial);
      try {
        for (const answer of [alpha, beta, gamma]) {
          expect(answerForMaterial(afterSave.get(), question, answer.materialKey)).toEqual(answer);
        }
      } finally { afterSave.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each(['same text', 'trailing space'] as const)('flags colliding question slots (%s) whose answers cannot survive a save', (mode) => {
  const dir = mkdtempSync(join(tmpdir(), 'meeting-backup-collision-'));
  const file = join(dir, 'fictional.sqlite');
  const scratch = join(dir, 'scratch');
  mkdirSync(scratch);
  try {
    const key = alpha.materialKey;
    const one = 'Synthetic first wording';
    const two = 'Synthetic second wording';
    const original = new InterviewLibraryStore(file);
    try {
      original.save({ ...original.get(), questions: [question], answers: { [question]: {english: one, chinese: '虚构甲', materialKey: key} } });
    } finally { original.close(); }
    const database = new DatabaseSync(file);
    try {
      database.prepare('INSERT INTO questions (position, text, english, chinese, material_key) VALUES (?, ?, ?, ?, ?)').run(
        1, mode === 'trailing space' ? question + ' ' : question, two, '虚构乙', key);
      expect(database.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check', 'ok');
      expect(database.prepare('SELECT COUNT(*) AS count FROM questions').get()).toHaveProperty('count', 2);
    } finally { database.close(); }
    const sourceBytes = readFileSync(file);
    // The actual save used to collapse the two slots in a trial copy.
    // Require refusal now, and verify both answers and exact bytes remain.
    const trial = join(dir, 'restore-trial.sqlite');
    copyFileSync(file, trial);
    const reopened = new InterviewLibraryStore(trial);
    try { expect(()=>reopened.save(reopened.get())).toThrow(/题目|question/i); } finally { reopened.close(); }
    const after = new DatabaseSync(trial, {readOnly: true});
    try {
      expect(after.prepare('SELECT COUNT(*) AS count FROM questions').get()).toHaveProperty('count', 2);
      const remaining = after.prepare('SELECT english FROM questions UNION SELECT english FROM answer_history').all().map(row => row.english);
      expect(remaining.filter(answer => answer === one || answer === two)).toHaveLength(2);
    } finally { after.close(); }
    expect(readFileSync(trial)).toEqual(sourceBytes);
    const check = spawnSync(process.execPath, [cli, file], {encoding: 'utf-8', env: {...process.env, TMPDIR:scratch, TEMP:scratch, TMP:scratch}, timeout:15000});
    expect(check.error).toBeUndefined();
    expect(readFileSync(file)).toEqual(sourceBytes);
    expect(readdirSync(scratch)).toEqual([]);
    expect(check.stdout + check.stderr).not.toMatch(/secret-fictional|Synthetic first|Synthetic second|fictional\.sqlite/);
    expect(check.status).toBe(1);
    expect(check.stderr).toMatch(/题目重复|题目冲突/);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});

it('does not confuse distinct case-sensitive questions in a valid backup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'meeting-backup-distinct-'));
  const file = join(dir, 'fictional.sqlite');
  try {
    const questions = ['Synthetic A', 'Synthetic a'];
    const store = new InterviewLibraryStore(file);
    try {
      store.save({...store.get(), questions, answers:{[questions[0]]:alpha,[questions[1]]:beta}});
    } finally { store.close(); }
    const bytes = readFileSync(file);
    const result = spawnSync(process.execPath, [cli, file], {encoding:'utf-8', timeout:15000});
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('题目 2；当前答案记录 2');
    expect(readFileSync(file)).toEqual(bytes);
  } finally { rmSync(dir, {recursive:true, force:true}); }
});

it.each([' padded ', '   ', 'first line\nsecond line', 'first line\rsecond line'])(
  'protects a solitary non-roundtrippable question identity (%s)', (rawQuestion) => {
    const dir = mkdtempSync(join(tmpdir(), 'meeting-bank-noncanonical-'));
    const file = join(dir, 'fictional.sqlite');
    const scratch = join(dir, 'scratch');
    mkdirSync(scratch);
    try {
      const store = new InterviewLibraryStore(file);
      try {
        store.save({...store.get(), questions:[question], answers:{[question]:alpha}});
        store.save({mode:'prepare', questions:[question], answers:{[question]:beta}});
      } finally { store.close(); }
      const database = new DatabaseSync(file);
      try {
        database.prepare('UPDATE questions SET text=? WHERE text=?').run(rawQuestion, question);
        database.prepare('UPDATE answer_history SET question=? WHERE question=?').run(rawQuestion, question);
        expect(database.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');
      } finally { database.close(); }
      const original = readFileSync(file);
      const check = spawnSync(process.execPath,[cli,file],{encoding:'utf-8',
        env:{...process.env,TMPDIR:scratch,TEMP:scratch,TMP:scratch},timeout:15000});
      expect(check.error).toBeUndefined();
      expect(readFileSync(file)).toEqual(original);
      expect(readdirSync(scratch)).toEqual([]);
      expect(check.stdout+check.stderr).not.toMatch(/Synthetic answer|secret-fictional|fictional\.sqlite|first line|padded/);
      const trial = join(dir,'restore-trial.sqlite');
      copyFileSync(file,trial);
      const restored = new InterviewLibraryStore(trial);
      try {
        const before = restored.get();
        expect(before.questions).toEqual([rawQuestion]);
        expect(answerForMaterial(before,rawQuestion,alpha.materialKey)).toEqual(alpha);
        expect(answerForMaterial(before,rawQuestion,beta.materialKey)).toEqual(beta);
        // Use the same newline/trim representation as the material panel.
        const editedQuestions = before.questions.join('\n').replace(/\r\n?/g,'\n').split('\n').map(q=>q.trim()).filter(Boolean);
        expect(()=>restored.save({...before,questions:editedQuestions})).toThrow(/题目|question/i);
        expect(()=>restored.save({mode:'prepare',questions:['Other question'],answers:{'Other question':gamma}})).toThrow(/题目|question/i);
        expect(restored.get()).toEqual(before);
      } finally { restored.close(); }
      expect(readFileSync(trial)).toEqual(original);
      expect(check.status).toBe(1);
      expect(check.stderr).toMatch(/题目|答案/);
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
);

it.each([
  ['profile','resume_text','id=1'],
  ['questions','text','position=0'],
  ['questions','english','position=0'],
  ['answer_history','chinese',"material_key='"+alpha.materialKey+"'"],
] as const)('rejects a BLOB in %s.%s without disclosing or changing it', (table,column,where) => {
  const dir=mkdtempSync(join(tmpdir(),'meeting-backup-storage-class-'));
  const file=join(dir,'fictional.sqlite'), scratch=join(dir,'scratch');
  mkdirSync(scratch);
  try {
    const store=new InterviewLibraryStore(file);
    try {
      store.save({...store.get(),resumeText:'Fictional CV',questions:[question],answers:{[question]:alpha}});
      store.save({questions:[question],answers:{[question]:beta}});
    } finally {store.close();}
    const db=new DatabaseSync(file);
    db.prepare(`UPDATE ${table} SET ${column}=? WHERE ${where}`).run(Buffer.from('PRIVATE-SYNTHETIC-BLOB'));
    expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');
    db.close();
    const before=readFileSync(file);
    const check=spawnSync(process.execPath,[cli,file],{encoding:'utf-8',
      env:{...process.env,TMPDIR:scratch,TEMP:scratch,TMP:scratch},timeout:15000});
    expect(check.error).toBeUndefined();
    expect(check.status).toBe(1);
    expect(check.stderr).toMatch(/存储文本异常/);
    expect(check.stdout+check.stderr).not.toMatch(/PRIVATE-SYNTHETIC|fictional\.sqlite|secret-fictional/);
    expect(readFileSync(file)).toEqual(before);
    expect(readdirSync(scratch)).toEqual([]);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

it('rejects otherwise valid backup with case-insensitive history key before a restored save can lose case-distinct answers', () => {
  const dir=mkdtempSync(join(tmpdir(),'meeting-library-collation-'));
  const file=join(dir,'private-collation.sqlite');
  const scratch=join(dir,'scratch');mkdirSync(scratch);
  try {
    const questions=['Synthetic Q','Synthetic q'];
    const store=new InterviewLibraryStore(file);
    try {store.save({questions,answers:{[questions[0]]:alpha,[questions[1]]:{...alpha,english:'PRIVATE OTHER ANSWER'}}});}
    finally{store.close();}
    const db=new DatabaseSync(file);
    db.exec(`CREATE TABLE restored (question TEXT NOT NULL COLLATE NOCASE, material_key TEXT NOT NULL,
      english TEXT NOT NULL, chinese TEXT NOT NULL, PRIMARY KEY(question, material_key));
      INSERT INTO restored SELECT * FROM answer_history;
      DROP TABLE answer_history; ALTER TABLE restored RENAME TO answer_history`);
    expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');db.close();
    const before=readFileSync(file);
    const result=spawnSync(process.execPath,[cli,file],{encoding:'utf-8',env:{...process.env,TMPDIR:scratch,TEMP:scratch,TMP:scratch},timeout:15000});
    expect(result.error).toBeUndefined();
    expect.soft(result.status).toBe(1);
    expect.soft(result.stderr).toMatch(/排序规则/);
    expect(result.stdout+result.stderr).not.toMatch(/PRIVATE OTHER ANSWER|private-collation|Synthetic Q|Synthetic q/);
    expect(readFileSync(file)).toEqual(before);
    expect(readdirSync(scratch)).toEqual([]);
  } finally{rmSync(dir,{recursive:true,force:true});}
});

it('flags a case-different orphan even when the restored history column is case-insensitive but the primary key is binary',()=>{
  const dir=mkdtempSync(join(tmpdir(),'meeting-library-binary-key-'));
  const file=join(dir,'fictional.sqlite');
  try{
    const store=new InterviewLibraryStore(file);
    try{store.save({questions:['Synthetic Q'],answers:{'Synthetic Q':alpha}});}finally{store.close();}
    const db=new DatabaseSync(file);
    db.exec(`CREATE TABLE restored (question TEXT NOT NULL COLLATE NOCASE, material_key TEXT NOT NULL, english TEXT NOT NULL, chinese TEXT NOT NULL,
       PRIMARY KEY(question COLLATE BINARY, material_key COLLATE BINARY));
       DROP TABLE answer_history; ALTER TABLE restored RENAME TO answer_history`);
    db.prepare('INSERT INTO answer_history VALUES(?,?,?,?)').run('Synthetic q',beta.materialKey,beta.english,beta.chinese);
    expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check','ok');db.close();
    const before=readFileSync(file);
    const result=spawnSync(process.execPath,[cli,file],{encoding:'utf-8',timeout:15000});
    expect(result.error).toBeUndefined();
    expect.soft(result.status).toBe(1);
    expect.soft(result.stderr).toMatch(/找不到对应题目/);
    expect(readFileSync(file)).toEqual(before);
    expect(result.stdout+result.stderr).not.toMatch(/Synthetic q|fictional\.sqlite/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
