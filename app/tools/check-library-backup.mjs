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
      const tables = new Set(db.prepare("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'")
        .all().map(row => row.name));
      for (const [table, required] of Object.entries(columns)) {
        // Table names here come only from the fixed schema above.
        const found = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
        if (!tables.has(table) || !required.every(name => found.has(name))) {
          throw new BackupCheckError('不是当前版本支持的题库结构；未修改或迁移副本。');
        }
      }
      const profile = db.prepare('SELECT COUNT(*) AS total, COUNT(CASE WHEN id=1 THEN 1 END) AS initialized FROM profile').get();
      if (profile.total !== 1 || profile.initialized !== 1) {
        throw new BackupCheckError('没有唯一的初始化资料记录；不是有效的空题库。');
      }
      const orphan = db.prepare('SELECT 1 FROM answer_history AS a WHERE a.question IS NULL OR a.question NOT IN (SELECT text FROM questions WHERE text IS NOT NULL) LIMIT 1');
      if (orphan.get()) throw new BackupCheckError('发现找不到对应题目的历史答案；请保留副本以便进一步核对。');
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
