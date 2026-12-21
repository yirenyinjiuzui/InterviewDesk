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

it.each([
  ['complete', true, /题目 1；当前答案记录 1；历史答案记录 1/],
  ['empty', true, /题目 0；当前答案记录 0；历史答案记录 0/],
  ['uninitialized', false, /没有唯一的初始化/],
  ['orphan', false, /找不到对应题目/],
  ['truncated', false, /无法读取|结构检查/],
  ['zero-bytes', false, /不是可读取/],
  ['unrelated', false, /不是当前版本/],
  ['older-layout', false, /不是当前版本/],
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
        if (scenario === 'uninitialized' || scenario === 'orphan' || scenario === 'wal-header') {
          const db = new DatabaseSync(file);
          if (scenario === 'uninitialized') db.exec('DELETE FROM profile');
          else if (scenario === 'orphan') {
            db.prepare('INSERT INTO answer_history VALUES (?,?,?,?)').run('fictional-orphan', 'key', 'answer', '');
            expect(db.prepare('PRAGMA quick_check').get()).toHaveProperty('quick_check', 'ok');
          } else db.exec('PRAGMA journal_mode=WAL');
          db.close();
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
    if (scenario === 'complete') {
      const trial = join(dir, 'restore-trial.sqlite');
      copyFileSync(file, trial);
      const reopened = new InterviewLibraryStore(trial);
      try {
        for (const answer of [alpha, beta]) {
          expect(answerForMaterial(reopened.get(), question, answer.materialKey)).toEqual(answer);
        }
      } finally { reopened.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
