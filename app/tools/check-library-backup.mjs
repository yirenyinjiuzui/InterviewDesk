import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

class BackupCheckError extends Error {}

const columns = {
  profile: ['id', 'resume_name', 'resume_text', 'resume_source', 'jd_name', 'jd_text', 'jd_source'],
  questions: ['position', 'text', 'english', 'chinese', 'material_key'],
  answer_history: ['question', 'material_key', 'english', 'chinese'],
};
const primaryKeys = { profile: ['id'], questions: ['position'], answer_history: ['question', 'material_key'] };

function checkLayout(db) {
  const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'")
    .all().map(row => row.name));
  for (const [table, required] of Object.entries(columns)) {
    if (!tables.has(table)) throw new BackupCheckError('不是当前版本支持的题库结构；未修改或迁移副本。');
    // xinfo includes hidden/generated columns that table_info can omit.
    const found = db.prepare(`PRAGMA table_xinfo(${table})`).all().sort((a, b) => a.cid - b.cid);
    if (table === 'answer_history' &&
        (found.length !== required.length || found.some((col, i) => col.name !== required[i] || col.hidden !== 0))) {
      // InterviewLibraryStore archives answers with INSERT ... SELECT, by position.
      throw new BackupCheckError('历史答案表的列顺序或数量与当前版本不符；未修改副本。');
    }
    const keys = primaryKeys[table];
    const primary = found.filter(col => col.pk > 0).sort((a, b) => a.pk - b.pk);
    if (primary.length !== keys.length || primary.some((col, i) =>
      col.name !== keys[i] || col.hidden !== 0 || col.type.toUpperCase() !== (table === 'answer_history' ? 'TEXT' : 'INTEGER'))) {
      // Profile upsert and answer archival both depend on the actual keys,
      // not on whether the current rows merely happen to be unique.
      throw new BackupCheckError('题库表缺少当前版本要求的主键或主键定义不符；未修改副本。');
    }
    const visible = new Set(found.filter(col => col.hidden === 0).map(col => col.name));
    if (found.length !== required.length || !required.every(name => visible.has(name))) {
      throw new BackupCheckError('不是当前版本支持的题库结构；未修改或迁移副本。');
    }
    if (table === 'answer_history') {
      const indexes = db.prepare('PRAGMA index_list(answer_history)').all();
      if (indexes.some(index => index.unique === 1 && index.origin !== 'pk')) {
        // INSERT OR REPLACE can remove a different material version if another unique constraint matches.
        throw new BackupCheckError('历史答案表含额外唯一约束，可能覆盖其他资料版本；未修改副本。');
      }
      const key = indexes.find(index => index.origin === 'pk');
      const parts = key ? db.prepare('SELECT name, coll FROM pragma_index_xinfo(?) WHERE key=1 ORDER BY seqno').all(key.name) : [];
      if (parts.length !== 2 || parts.some((part, i) =>
        part.name !== keys[i] || String(part.coll).toUpperCase() !== 'BINARY'
      )) {
        throw new BackupCheckError('历史答案表主键排序规则异常，可能覆盖不同题目或资料的答案；未修改副本。');
      }
    }
    if (table === 'profile' && ['jd_name', 'jd_text', 'jd_source'].some(name =>
      found.find(col => col.name === name)?.dflt_value !== "''")) {
      // The resume-only upsert omits these NOT NULL columns, even on conflict.
      throw new BackupCheckError('题库资料表缺少当前版本要求的 JD 空字符串默认值；未修改副本。');
    }
  }
}

function requireStandalone(file) {
  if (['-wal', '-shm', '-journal'].some(suffix => existsSync(file + suffix))) {
    throw new BackupCheckError('检测到日志或伴随文件；请完全退出应用后重新取得独立副本。');
  }
}

function check(file) {
  const source = realpathSync(file);
  if (!statSync(source).isFile()) throw new BackupCheckError('请选择一个题库备份文件。');
  requireStandalone(source);
  // Never give SQLite the supplied path. Even reading a WAL database can
  // create sidecars; use a disposable copy and reject non-standalone layouts.
  const dir = mkdtempSync(join(tmpdir(), 'meeting-bank-check-'));
  try {
    const snapshot = join(dir, 'snapshot.sqlite');
    copyFileSync(source, snapshot);
    requireStandalone(source);
    const header = Buffer.alloc(20);
    const fd = openSync(snapshot, 'r');
    try {
      if (readSync(fd, header, 0, header.length, 0) !== header.length ||
          header.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0') {
        throw new BackupCheckError('不是可读取的 SQLite 题库副本。');
      }
    } finally { closeSync(fd); }
    if (header[18] !== 1 || header[19] !== 1) {
      throw new BackupCheckError('此副本使用 WAL 或其他不支持的记录格式；不能核验为独立题库。');
    }

    const db = new DatabaseSync(snapshot, { readOnly: true });
    try {
      db.exec('PRAGMA trusted_schema=OFF');
      const integrity = db.prepare('PRAGMA quick_check(1)').get();
      if (integrity?.quick_check !== 'ok') throw new BackupCheckError('SQLite 结构检查未通过。');
      checkLayout(db);
      // Match the live library: a declared TEXT column can still contain
      // BLOB or NULL values. Report only the failure, never user contents.
      for (const [table, required] of Object.entries(columns)) {
        const conditions = required.filter(column => column !== 'id' && column !== 'position')
          .map(column => `typeof(${column}) <> 'text'`);
        if (db.prepare(`SELECT 1 FROM ${table} WHERE ${conditions.join(' OR ')} LIMIT 1`).get()) {
          throw new BackupCheckError('题库存储文本异常；请保留原副本并核对，未修改记录。');
        }
      }
      // The editable library keys answers by question text, and its real save
      // trims and deduplicates that list. Colliding slots can have distinct
      // stored answers even when SQLite's position primary key is valid.
      const questions = new Set();
      let noncanonical = false;
      for (const row of db.prepare('SELECT text FROM questions').iterate()) {
        const text = String(row.text);
        const key = text.trim();
        if (questions.has(key)) {
          throw new BackupCheckError('题目重复或去除首尾空白后冲突；保存可能丢失答案。请保留原副本，未修改或合并记录。');
        }
        questions.add(key);
        noncanonical ||= !text || text !== key || /[\r\n]/.test(text);
      }
      if (noncanonical) {
        throw new BackupCheckError('题目原始标识含首尾空白、空题或换行；编辑后可能丢失答案。请保留原副本，未修改记录。');
      }
      const profile = db.prepare('SELECT COUNT(*) AS total, COUNT(CASE WHEN id=1 THEN 1 END) AS initialized FROM profile').get();
      if (profile.total !== 1 || profile.initialized !== 1) {
        throw new BackupCheckError('没有唯一的初始化资料记录；不是有效的空题库。');
      }
      const orphan = db.prepare('SELECT 1 FROM answer_history AS a WHERE a.question IS NULL OR a.question COLLATE BINARY NOT IN (SELECT text FROM questions WHERE text IS NOT NULL) LIMIT 1');
      if (orphan.get()) throw new BackupCheckError('发现找不到对应题目的历史答案；请保留副本以便进一步核对。');
      // Match the live store's protection before calling a restore copy safe.
      const conflict = db.prepare(`SELECT 1 FROM answer_history AS h JOIN questions AS q
        ON q.text = h.question COLLATE BINARY AND q.material_key = h.material_key COLLATE BINARY
        WHERE q.english COLLATE BINARY IS NOT h.english OR q.chinese COLLATE BINARY IS NOT h.chinese
        LIMIT 1`).get();
      if (conflict) throw new BackupCheckError('同一题目与同一资料的当前和历史答案冲突；请保留原副本并核对，未修改记录。');
      const summary = db.prepare(`SELECT (SELECT COUNT(*) FROM questions) AS questions,
        (SELECT COUNT(*) FROM questions WHERE english <> '' OR chinese <> '') AS currentAnswers,
        (SELECT COUNT(*) FROM answer_history) AS priorAnswers`).get();
      return `题库副本检查通过：题目 ${summary.questions}；当前答案记录 ${summary.currentAnswers}；历史答案记录 ${summary.priorAnswers}。不代表副本最新或已完成恢复。`;
    } finally { db.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

try {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !args[0]) {
    throw new BackupCheckError('用法：node tools/check-library-backup.mjs "<题库 SQLite 副本>"');
  }
  console.log(check(args[0]));
} catch (error) {
  // SQLite and filesystem errors may contain private paths or SQL details.
  console.error(error instanceof BackupCheckError ? error.message : '无法读取或检查题库副本；请确认文件存在且结构完整。');
  process.exitCode = 1;
}
