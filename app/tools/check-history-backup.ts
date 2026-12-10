/** Verify one explicitly selected local history backup without restoring or writing it. */
import { SessionStore } from '../electron/sessions';

export function checkHistoryBackup(args: string[]): { exitCode: number; message: string } {
  if (args.length !== 1 || !args[0].trim()) {
    return { exitCode: 2, message: 'Usage: npm run check:history-backup -- "<path to copied sessions.json>"' };
  }
  try {
    const history = new SessionStore(args[0]).loadForRenderer();
    if (!history.existingFile) {
      return { exitCode: 1, message: 'FAIL: Backup file does not exist.' };
    }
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
      message: `OK: History accepted by this version. Sessions: ${total}; interview: ${total - written}; written: ${written}; with transcript: ${transcripts}; with personal notes: ${notes.length}; notes only: ${notesOnly}; transcript segments: ${segments}.${warning} No restore performed.`,
    };
  } catch {
    // Do not print the path, raw history, parse errors, names, or private contents.
    return { exitCode: 1, message: 'FAIL: Backup is unreadable or is not valid session history for this version. Original file unchanged.' };
  }
}
