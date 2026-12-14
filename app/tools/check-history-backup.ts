/** Verify one explicitly selected local history backup without restoring or writing it. */
import { SessionHistoryReadError, SessionStore } from '../electron/sessions';

export function checkHistoryBackup(args: string[]): { exitCode: number; message: string } {
  const [path, option, expected] = args;
  const compare = args.length === 3 && option === '--expect-sha256' && /^[a-f0-9]{64}$/i.test(expected);
  if (!path?.trim() || (args.length !== 1 && !compare)) {
    return { exitCode: 2, message: 'Usage: npm run --silent check:history-backup -- "<path to copied sessions.json>" [--expect-sha256 <64 hex characters>]' };
  }
  try {
    const store = new SessionStore(path);
    const history = store.loadForRenderer();
    if (!history.existingFile) {
      return { exitCode: 1, message: 'FAIL: Backup file does not exist.' };
    }
    if (compare && !store.matchesLoadedSha256(expected)) {
      return { exitCode: 1, message: 'FAIL: Backup readable, but SHA-256 does not match the expected original. Keep both files and verify the source or recopy. Original file unchanged. No restore performed.' };
    }
    const verified = compare ? ' SHA-256 matches the expected original.' : '';
    const total = history.sessions.length;
    const written = history.sessions.filter(s => s.workspace === 'written').length;
    const transcripts = history.sessions.filter(s => (s.segments?.length ?? 0) > 0).length;
    const notes = history.sessions.filter(s => s.workspace !== 'written' && !!s.reviewNote?.trim());
    const notesOnly = notes.filter(s => !s.segments?.length).length;
    const segments = history.sessions.reduce((total, s) => total + (s.segments?.length ?? 0), 0);
    const warning = history.currentId != null && !history.sessions.some(s => s.id === history.currentId)
      ? ' WARNING: Saved selected session does not match any record.' : '';
    return {
      exitCode: 0,
      message: `OK: History accepted by this version. Sessions: ${total}; interview: ${total - written}; written: ${written}; with transcript: ${transcripts}; with personal notes: ${notes.length}; notes only: ${notesOnly}; transcript segments: ${segments}.${warning}${verified} No restore performed.`,
    };
  } catch (error) {
    // Only report the error category; never print the original error or path.
    const advice = {
      unreadable: 'Unable to read the selected file. Choose a file, not a folder, and check read access.',
      encoding: 'Backup is not valid UTF-8. Keep this copy and look for another sessions.json backup.',
      json: 'Backup is not complete, valid JSON. Check whether the backup copy finished, or try another copy.',
      structure: 'Backup is not valid session history for this version. Check that it is sessions.json, not a settings file, or try another backup.',
    };
    const detail = error instanceof SessionHistoryReadError ? advice[error.reason] : 'Unable to check the backup.';
    return { exitCode: 1, message: `FAIL: ${detail} Original file unchanged. No restore performed.` };
  }
}
