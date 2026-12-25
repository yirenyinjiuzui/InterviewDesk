/**
 * Multi-session store: persists the right-pane conversations to a plain JSON
 * file (never DOM storage). Each session = one meeting/interview with its own
 * turns and knowledge base.
 */
import { readFileSync, writeFileSync, renameSync, mkdirSync, mkdtempSync, rmSync } from 'fs';
import { dirname, join } from 'path';
import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';
import type { SessionsFile, SessionsLoadResult } from '../shared/protocol';

// Old backups may omit fields, but populated renderer text fields must
// remain strings. In particular, React cannot render a JSON object as text.
const turnTextFields = ['label', 'text', 'error', 'modelName', 'questionTranslation', 'questionTranslationError'] as const;
const scriptTextFields = ['title', 'text'] as const;
function recordList(value: unknown, textFields: readonly string[]): boolean {
  return Array.isArray(value) && value.every((item: unknown) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return false;
    const record = item as Record<string, unknown>;
    return textFields.every(field => record[field] == null || typeof record[field] === 'string');
  });
}

/** Pinned scripts are removed or collapsed by ID within an interview.
 * A duplicate or missing identifier makes an otherwise readable backup unsafe
 * to edit: a single Remove action can delete several copies. Preserve the
 * original archive instead of inventing or merging identifiers on restore. */
function validScripts(value: unknown, checkIdentity: boolean): boolean {
  if (value == null) return true;
  if (!recordList(value, scriptTextFields)) return false;
  if (!checkIdentity) return true;
  const ids = new Set<string>();
  return (value as Record<string, unknown>[]).every(script => {
    const id = script.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) return false;
    ids.add(id);
    return true;
  });
}

/** Transcript text is required to review the original record. Optional
 * legacy timing/speaker metadata can be absent; do not coerce damaged text. */
function validTranscript(value: unknown): boolean {
  if (value == null) return true;
  return Array.isArray(value) && value.every((segment: unknown) => {
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)) return false;
    const record = segment as Record<string, unknown>;
    return typeof record.text === 'string' &&
      (record.translation == null || typeof record.translation === 'string');
  });
}

/** Saved preparation facts are optional in old histories. A present entry
 * must contain both text fields; otherwise the preparation panel cannot render it.
 * Never normalize or discard malformed user notes during restoration. */
function validPersonalInfo(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return ['education', 'responsibilities', 'skills', 'availability'].every((key) => {
    const entry = record[key];
    if (!Object.hasOwn(record, key)) return true;
    if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const fact = entry as Record<string, unknown>;
    return typeof fact.confirmed === 'string' && typeof fact.pending === 'string';
  });
}

/** Material provenance is optional in older histories. If a known source
 * exists, preserve only structurally readable metadata; refuse damaged history
 * rather than allowing an edit to overwrite the original source record. */
function validMaterialSources(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return ['resume', 'jd', 'personalInfo'].every(key => {
    const entry = record[key];
    if (entry == null) return true;
    if (typeof entry !== 'object' || Array.isArray(entry)) return false;
    const source = entry as Record<string, unknown>;
    return typeof source.sessionName === 'string' &&
      typeof source.copiedAt === 'number' && Number.isFinite(source.copiedAt) &&
      (source.edited == null || typeof source.edited === 'boolean');
  });
}

/** JSON.parse accepts repeated object members, keeping only the last value.
 * A restored archive with two "sessions" members or repeated note fields
 * would otherwise look valid and silently lose data on the next ordinary save.
 * Scan only syntactically valid JSON (validated by JSON.parse first), track
 * keys per object, and decode escaped keys using the same JSON semantics.
 * There is no recursion or interpretation of text inside string values. */
function hasDuplicateJsonMembers(text: string): boolean {
  const objects: (Set<string> | undefined)[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') objects.push(new Set());
    else if (c === '[') objects.push(undefined);
    else if (c === '}' || c === ']') objects.pop();
    else if (c === '"') {
      const start = i++;
      // Skip escaped characters, including escaped quotes and backslashes.
      for (; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') i++;
      }
      const keys = objects[objects.length - 1];
      if (!keys) continue;
      let next = i + 1;
      while (next < text.length && /[ \t\r\n]/.test(text[next])) next++;
      if (text[next] !== ':') continue;
      const key: string = JSON.parse(text.slice(start, i + 1));
      if (keys.has(key)) return true;
      keys.add(key);
    }
  }
  return false;
}

/** Each renderer edit/delete targets a session ID, so ambiguous IDs are invalid
 * even when the JSON is otherwise readable. Display names and creation times
 * are also required by the session selector and library ordering. Never silently
 * discard a record. */
function validSessionList(sessions: unknown): sessions is SessionsFile['sessions'] {
  if (!Array.isArray(sessions)) return false;
  const ids = new Set<string>();
  // Older backups can omit these fields (or use null for an absent slot).
  // An actual value must be text: startup seeds the interview library from
  // the resume and the materials panel expects string names and contents.
  const materialFields = ['kbName', 'kbText', 'resumeName', 'resumeText', 'jdName', 'jdText'] as const;
  return sessions.every((s) => {
    if (!s || typeof s.id !== 'string' || !s.id.trim() || ids.has(s.id) ||
      typeof s.name !== 'string' || typeof s.createdAt !== 'number' || !Number.isFinite(s.createdAt) ||
      !recordList(s.turns, turnTextFields) || !validTranscript(s.segments) ||
      !validScripts(s.scripts, s.workspace !== 'written') || !validPersonalInfo(s.personalInfo) || !validMaterialSources(s.materialSources) ||
      (s.reviewNote != null && typeof s.reviewNote !== 'string') ||
      materialFields.some((key) => s[key] != null && typeof s[key] !== 'string')) return false;
    // Unknown workspace values hide the session from both history selectors.
    // Preserve the backup for explicit repair instead of silently reclassifying it.
    if (s.workspace != null && s.workspace !== 'interview' && s.workspace !== 'written') return false;
    ids.add(s.id);
    return true;
  });
}

export class SessionHistoryReadError extends Error {
  constructor(readonly reason: 'unreadable' | 'encoding' | 'json' | 'structure', filePath: string) {
    super(`无法读取会话历史 / Cannot read session history: ${filePath}`);
  }
}

export class SessionStore {
  private canSave?: boolean;
  private lastRead: Buffer | null = null;
  constructor(private readonly filePath: string) {}

  load(): SessionsFile {
    this.canSave = false;
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.lastRead = null;
        this.canSave = true;
        return { sessions: [], currentId: null };
      }
      throw new SessionHistoryReadError('unreadable', this.filePath);
    }
    // Reject malformed UTF-8 rather than saving replacements later. Accept a
    // leading BOM from Windows editors, but retain raw bytes for conflict checks.
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new SessionHistoryReadError('encoding', this.filePath);
    }
    let raw: Partial<SessionsFile> | null;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new SessionHistoryReadError('json', this.filePath);
    }
    if (hasDuplicateJsonMembers(text) || !validSessionList(raw?.sessions)) {
      throw new SessionHistoryReadError('structure', this.filePath);
    }
    this.lastRead = bytes;
    this.canSave = true;
    return { sessions: raw.sessions, currentId: raw.currentId ?? null };
  }

  loadForRenderer(): SessionsLoadResult {
    const history = this.load();
    // Use the successful read's own snapshot, not a separate file existence check.
    return { ...history, existingFile: this.lastRead !== null };
  }

  // Compare the raw bytes validated by load(), including a BOM or CRLF.
  // Rereading or hashing reserialized JSON would check a different snapshot.
  matchesLoadedSha256(expected: string): boolean {
    return this.canSave === true && this.lastRead !== null &&
      createHash('sha256').update(this.lastRead).digest('hex') === expected.toLowerCase();
  }

  save(data: SessionsFile): void {
    if (this.canSave === undefined) this.load();
    if (!this.canSave) throw new Error('会话历史尚未恢复，已暂停保存。 / Restore session history before saving.');
    if (!validSessionList(data.sessions)) throw new Error('会话历史记录无效，已拒绝保存。 / Invalid session history; save refused.');
    this.checkUnchanged();
    const directory = dirname(this.filePath);
    mkdirSync(directory, { recursive: true });
    const bytes = Buffer.from(JSON.stringify(data), 'utf8');
    // Stage on the same volume, without touching an older save's temporary path.
    const staged = mkdtempSync(join(directory, '.session-save-'));
    const tmp = join(staged, 'history.json');
    try {
      writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
      this.checkUnchanged();
      renameSync(tmp, this.filePath);
      this.lastRead = bytes;
    } finally {
      // Do not mask the original I/O error or report a committed rename as failed.
      try { rmSync(staged, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
    }
  }

  private checkUnchanged(): void {
    let current: Buffer | null = null;
    try {
      current = readFileSync(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.canSave = false;
        throw new Error('无法核对会话历史，已暂停保存。请备份后重新启动。 / Cannot verify session history; saving paused. Back up and restart.');
      }
    }
    const unchanged = current === null ? this.lastRead === null : this.lastRead !== null && current.equals(this.lastRead);
    if (!unchanged) {
      this.canSave = false;
      throw new Error('会话历史已在外部更改，已暂停保存。请备份后重新启动。 / Session history changed on disk; saving paused. Back up and restart.');
    }
  }
}
