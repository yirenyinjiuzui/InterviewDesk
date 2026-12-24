import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'fs';
import { dirname } from 'path';
import type { InterviewBankAnswer, InterviewLibrary, InterviewLibraryUpdate, StoredSession } from '../shared/protocol';
import { DEFAULT_INTERVIEW_QUESTIONS, questionIdentityIssue } from '../shared/interviewLibrary';
import { isOneLanguageAnswer, wouldTruncateSavedAnswer } from '../shared/interviewBank';

// SQLite's declared TEXT affinity does not prohibit a restored BLOB or
// NULL. Converting such a value with String() silently changes user data.
const textColumns = {
  profile: ['resume_name', 'resume_text', 'resume_source', 'jd_name', 'jd_text', 'jd_source'],
  questions: ['text', 'english', 'chinese', 'material_key'],
  answer_history: ['question', 'material_key', 'english', 'chinese'],
} as const;

function invalidStoredText(): Error {
  return new Error('题库存储文本异常，已拒绝读取或保存以保留原数据。请备份后核对。 / Invalid stored text in interview library; reading or saving refused to preserve original data. Back up and review.');
}
function storedText(value: unknown): string {
  if (typeof value !== 'string') throw invalidStoredText();
  return value;
}

/** Local-only database. Sessions and encrypted API settings remain in their existing files. */
export class InterviewLibraryStore {
  private db: DatabaseSync;
  private initialized = false;
  constructor(file: string, sessions: StoredSession[] = []) {
    mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    try {
      // Check before schema creation/migration. Missing profile is only a
      // fresh database when no existing material or answers would be lost.
      this.assertNoPartialInitialization();
      // Validate present columns before any schema migration can change the file.
      this.assertTextStorage();
      this.assertHistoryConstraints();
      this.db.exec('CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY CHECK(id=1), resume_name TEXT NOT NULL, resume_text TEXT NOT NULL, resume_source TEXT NOT NULL); CREATE TABLE IF NOT EXISTS questions (position INTEGER PRIMARY KEY, text TEXT NOT NULL);');
      this.db.exec('CREATE TABLE IF NOT EXISTS answer_history (question TEXT NOT NULL, material_key TEXT NOT NULL, english TEXT NOT NULL, chinese TEXT NOT NULL, PRIMARY KEY(question, material_key))');
      const columns = this.db.prepare('PRAGMA table_info(profile)').all().map((row) => row.name);
      for (const column of ['jd_name', 'jd_text', 'jd_source']) {
        if (!columns.includes(column)) this.db.exec(`ALTER TABLE profile ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
      }
      const questionColumns = this.db.prepare('PRAGMA table_info(questions)').all().map((row) => row.name);
      for (const column of ['english', 'chinese', 'material_key']) {
        if (!questionColumns.includes(column)) this.db.exec(`ALTER TABLE questions ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
      }
      if (!this.db.prepare('SELECT id FROM profile WHERE id=1').get()) {
        const source = sessions.filter((s) => (s.workspace ?? 'interview') === 'interview' && (s.resumeText ?? s.kbText)?.trim()).sort((a, b) => b.createdAt - a.createdAt)[0];
        this.save({ resumeName: source?.resumeName || source?.kbName || '',
          resumeText: source?.resumeText || source?.kbText || '',
          resumeSource: source?.name ?? '',
          questions: [...DEFAULT_INTERVIEW_QUESTIONS] });
      }
      this.initialized = true;
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private missingProfile(): Error {
    return new Error('题库资料记录缺失，已暂停打开或保存以保留原题目和历史答案。请备份后核对。 / Missing library profile; opening or saving is refused to preserve questions and answer history. Back up and review.');
  }

  private assertNoPartialInitialization(): void {
    const tables = new Set(this.db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
    if (tables.has('profile') && this.db.prepare('SELECT id FROM profile WHERE id=1').get()) return;
    // Only these static table names are used. A genuinely empty or new
    // database remains eligible for its normal one-time initialization.
    for (const table of ['profile', 'questions', 'answer_history']) {
      if (tables.has(table) && this.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) throw this.missingProfile();
    }
  }

  private assertTextStorage(): void {
    // Legacy schemas may omit newly introduced columns. Check only existing
    // columns before migration; a normal missing field still receives its
    // established empty-string default. These identifiers are static.
    for (const [table, columns] of Object.entries(textColumns)) {
      const present = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
      const conditions = columns.filter(column => present.has(column)).map(column => `typeof(${column}) <> 'text'`);
      if (conditions.length && this.db.prepare(`SELECT 1 FROM ${table} WHERE ${conditions.join(' OR ')} LIMIT 1`).get()) {
        throw invalidStoredText();
      }
    }
  }

  private assertHistoryConstraints(): void {
    // Match the read-only backup check: an existing history table must
    // have the composite key that distinguishes each material version.
    // A question-only primary key silently replaces prior role answers,
    // even if SQLite quick_check passes and there are no extra indexes.
    // A missing history table is normal in legacy databases before creation.
    const columns = this.db.prepare('PRAGMA table_xinfo(answer_history)').all();
    const primary = columns.filter(col => Number(col.pk) > 0).sort((a,b) => Number(a.pk) - Number(b.pk));
    if (columns.length && (primary.length !== 2 || primary.some((col, i) =>
      col.name !== ['question', 'material_key'][i] || col.hidden !== 0 || String(col.type).toUpperCase() !== 'TEXT'
    ))) {
      throw new Error('历史答案表主键定义异常，已暂停操作以保留原答案。请备份后核对。 / Invalid answer history primary key; operation refused to preserve original answers. Back up and review.');
    }
    // The backup checker requires the canonical history column layout.
    // A restored table can pass quick_check while swapping the languages
    // or material keys by position during archival. Do not repair it in place.
    if (columns.length && (columns.length !== textColumns.answer_history.length || columns.some((col, i) =>
      col.name !== textColumns.answer_history[i] || col.hidden !== 0
    ))) {
      throw new Error('历史答案表字段顺序异常，已暂停操作以保留原答案。请备份后核对。 / Invalid answer history column layout; operation refused to preserve original answers. Back up and review.');
    }
    // Archival uses INSERT OR REPLACE. An additional unique index (for
    // example on question alone) can silently evict a different material
    // version. Match the backup check before migration and under write lock.
    const indexes = this.db.prepare('PRAGMA index_list(answer_history)').all();
    if (indexes.some(index => index.unique === 1 && index.origin !== 'pk')) {
      throw new Error('历史答案表含额外唯一约束，已暂停操作以保留原答案。请备份后核对。 / Additional unique constraint in answer history; operation refused to preserve original answers. Back up and review.');
    }
    // Question and material identities are case-sensitive in the library.
    // A reconstructed NOCASE/RTRIM primary key may look structurally valid
    // yet replace a different archived answer on the next ordinary save.
    if (columns.length) {
      const key = indexes.find(index => index.origin === 'pk');
      const parts = key ? this.db.prepare('SELECT name, coll FROM pragma_index_xinfo(?) WHERE key=1 ORDER BY seqno').all(String(key.name)) : [];
      if (parts.length !== 2 || parts.some((part, i) =>
        part.name !== ['question', 'material_key'][i] || String(part.coll).toUpperCase() !== 'BINARY'
      )) {
        throw new Error('历史答案表主键排序规则异常，已暂停操作以保留原答案。请备份后核对。 / Invalid answer history key collation; operation refused to preserve original answers. Back up and review.');
      }
    }
  }

  get(): InterviewLibrary {
    const row = this.db.prepare('SELECT resume_name, resume_text, resume_source, jd_name, jd_text, jd_source FROM profile WHERE id=1').get();
    if (!row) throw this.missingProfile();
    // Check the actual rows read, including empty answers and their keys.
    // Avoid a second scan or coercing an invalid value into editable text.
    const questions = this.db.prepare('SELECT text, english, chinese, material_key FROM questions ORDER BY position').all().map(r => ({
      text: storedText(r.text), english: storedText(r.english), chinese: storedText(r.chinese), materialKey: storedText(r.material_key),
    }));
    const answers = Object.fromEntries(questions.filter(r => r.english || r.chinese).map(r => [r.text, { english: r.english, chinese: r.chinese, materialKey: r.materialKey }]));
    const answerHistory: Record<string, InterviewBankAnswer[]> = Object.create(null);
    for (const prior of this.db.prepare('SELECT question, material_key, english, chinese FROM answer_history').all()) {
      (answerHistory[storedText(prior.question)] ??= []).push({
        english: storedText(prior.english), chinese: storedText(prior.chinese), materialKey: storedText(prior.material_key),
      });
    }
    return { answers, answerHistory, jdName: storedText(row.jd_name), jdText: storedText(row.jd_text), jdSource: storedText(row.jd_source), resumeName: storedText(row.resume_name), resumeText: storedText(row.resume_text), resumeSource: storedText(row.resume_source),
      questions: questions.map(r => r.text) };
  }
  save(value: InterviewLibraryUpdate): InterviewLibrary {
    if (!value || !Array.isArray(value.questions) || !value.questions.every((q) => typeof q === 'string')) throw new Error('Invalid interview library');
    const preparing = 'mode' in value && value.mode === 'prepare';
    const profile = !preparing && 'resumeName' in value ? value : undefined;
    if (profile && [profile.resumeName, profile.resumeText, profile.resumeSource].some((v) => typeof v !== 'string')) throw new Error('Invalid interview library');
    if (profile && [profile.jdName, profile.jdText, profile.jdSource].some((v) => v !== undefined && typeof v !== 'string')) throw new Error('Invalid job material');
    const hasProfile = !!this.db.prepare('SELECT id FROM profile WHERE id=1').get();
    // A live store must not reinitialize after an external deletion, nor
    // commit a question-list rewrite and only then fail when reading back.
    if (!hasProfile && this.initialized) throw this.missingProfile();
    if (!hasProfile) this.assertNoPartialInitialization();
    const existing = hasProfile ? this.get() : undefined;
    if (existing && questionIdentityIssue(existing.questions)) {
      throw new Error('题目原始标识异常，已拒绝保存以保留原题库和历史答案。请备份后核对。 / Unsafe question identity; saving refused to preserve the original library and answer history. Back up and review.');
    }
    const supplied = value.answers ?? (preparing ? {} : existing?.answers) ?? {};
    if (Object.values(supplied).some((a) => !a || typeof a.english !== 'string' || typeof a.chinese !== 'string' || typeof a.materialKey !== 'string')) throw new Error('Invalid bank answer');
    const requested = [...new Set(value.questions.map((q) => q.trim()).filter(Boolean))];
    if (questionIdentityIssue(requested)) {
      throw new Error('题目必须为单行文本，已拒绝保存。 / Questions must be single-line text; save refused.');
    }
    // Preparing an answer is a checkpoint, not confirmation of edits to the global question list.
    const completed = preparing ? requested.filter((q) => Object.hasOwn(supplied, q)) : requested;
    const questions = preparing ? [...new Set([...(existing?.questions ?? []), ...completed])] : requested;
    const answers = preparing ? { ...existing?.answers, ...Object.fromEntries(completed.map((q) => [q, supplied[q]])) } : supplied;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Recheck after acquiring the write lock, before replacing any rows.
      if (!this.db.prepare('SELECT id FROM profile WHERE id=1').get()) {
        if (this.initialized) throw this.missingProfile();
        this.assertNoPartialInitialization();
      }
      // External modification between the preflight read and the write lock
      // must not be able to introduce a malformed value into archival.
      this.assertTextStorage();
      this.assertHistoryConstraints();
      // An independently damaged or partially restored library may already
      // contain historical answers with no corresponding question. The cleanup
      // below is intentional only for questions removed by this save, never
      // for history already orphaned when the transaction begins.
      if (this.db.prepare(`SELECT 1 FROM answer_history AS h
          WHERE NOT EXISTS (SELECT 1 FROM questions AS q WHERE q.text = h.question COLLATE BINARY)
          LIMIT 1`).get()) {
        throw new Error('历史答案缺少对应题目，已拒绝保存以保留原题库和历史答案。请备份后核对。 / Orphan answer history; saving refused to preserve original data. Back up and review.');
      }
      // A partial restore can contain two different answers for one exact
      // question/material slot. Normal archival would overwrite the history,
      // or cleanup could delete it even when the current answer is empty.
      // Identical copies are safe to collapse; never choose between distinct data.
      if (this.db.prepare(`SELECT 1 FROM answer_history AS h JOIN questions AS q
          ON q.text = h.question COLLATE BINARY AND q.material_key = h.material_key COLLATE BINARY
          WHERE q.english COLLATE BINARY IS NOT h.english OR q.chinese COLLATE BINARY IS NOT h.chinese
          LIMIT 1`).get()) {
        throw new Error('同一题目与同一资料的当前和历史答案冲突，已拒绝保存以保留原数据。请备份后核对。 / Conflicting current and historical answers for the same material; saving refused. Back up and review.');
      }
      // Compare the actual committed slots under the write lock, not the
      // caller's stale snapshot. A partial edit must not evict the complete
      // current or archived answer for the same material.
      if (hasProfile) {
        const partial = questions.filter(question => Object.hasOwn(answers, question) && isOneLanguageAnswer(answers[question]));
        if (partial.length) {
          const committed = this.get();
          if (partial.some(question => wouldTruncateSavedAnswer(committed, question, answers[question]))) {
            throw new Error('已保存答案需要完整英文和中文，已拒绝覆盖原答案。 / Complete bilingual answer required; original answer preserved.');
          }
        }
      }
      if (profile) {
        const resumeOnly = [profile.jdName, profile.jdText, profile.jdSource].every((v) => v === undefined);
        if (resumeOnly) {
          // Older resume-only payloads omit all JD fields. Do not erase the
          // separately importable legacy JD; an explicit empty JD still clears it.
          this.db.prepare(`INSERT INTO profile (id, resume_name, resume_text, resume_source) VALUES (1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET resume_name=excluded.resume_name, resume_text=excluded.resume_text, resume_source=excluded.resume_source`)
            .run(profile.resumeName, profile.resumeText, profile.resumeSource);
        } else {
          this.db.prepare('INSERT OR REPLACE INTO profile (id, resume_name, resume_text, resume_source, jd_name, jd_text, jd_source) VALUES (1, ?, ?, ?, ?, ?, ?)').run(profile.resumeName, profile.resumeText, profile.resumeSource, profile.jdName ?? '', profile.jdText ?? '', profile.jdSource ?? '');
        }
      }
      // Archive the previous per-question slots before replacing them, including 0.3.17 data.
      this.db.exec("INSERT OR REPLACE INTO answer_history (question, material_key, english, chinese) SELECT text, material_key, english, chinese FROM questions WHERE english <> '' OR chinese <> ''");
      this.db.exec('DELETE FROM questions');
      const insert = this.db.prepare('INSERT INTO questions (position, text, english, chinese, material_key) VALUES (?, ?, ?, ?, ?)');
      questions.forEach((q, i) => insert.run(i, q, answers[q]?.english ?? '', answers[q]?.chinese ?? '', answers[q]?.materialKey ?? ''));
      this.db.exec(`DELETE FROM answer_history WHERE question COLLATE BINARY NOT IN (SELECT text FROM questions)
        OR EXISTS (SELECT 1 FROM questions WHERE text = answer_history.question COLLATE BINARY AND material_key = answer_history.material_key COLLATE BINARY)`);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return this.get();
  }
  close(): void { this.db.close(); }
}
