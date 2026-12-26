import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { sessionWorkspace } from '../../shared/workspaces';
import { useT } from '../i18n';
import { formatReviewTime } from './ReviewTranscriptExport';
import { ReviewTranscriptSearch } from './ReviewTranscriptSearch';
import { beginReviewCopy, useReviewClipboard } from './reviewClipboard';

const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
const dateLabel = (session: StoredSession, zh: boolean) => formatReviewTime(session.createdAt, zh, true);
export const hasReview = (s: StoredSession) => sessionWorkspace(s) === 'interview' && (!!s.segments?.length || !!s.reviewNote?.trim());
function matchingHistory(sessions: StoredSession[], query: string, day: string, zh: boolean, scope: 'name' | 'notes') {
  const needle = normalize(query);
  return sessions.filter(s => hasReview(s) &&
    (scope === 'name' ? (!needle || normalize(s.name).includes(needle)) : !!s.reviewNote?.trim() && normalize(s.reviewNote).includes(needle)) && (!day || dateLabel(s, zh).startsWith(day)))
    .slice().sort((a, b) => b.createdAt - a.createdAt);
}

/** Explicit stopped-session archive browsing. No current session change, no
 * data mutation, recording, background searching or model calls. */
export function ReviewHistory({ sessions, recording }: { sessions: StoredSession[]; recording: boolean }) {
  if (recording || !sessions.some(hasReview)) return null;
  return <StoppedHistory sessions={sessions}/>;
}

function StoppedHistory({ sessions }: { sessions: StoredSession[] }) {
  const zh = useT().uiLang === 'zh';
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); queueMicrotask(() => trigger.current?.focus()); };
  return <>
    <button ref={trigger} className="btn" onClick={() => setOpen(true)}>{zh ? '复盘：历史查找' : 'Review: find history'}</button>
    {open && <HistoryDialog sessions={sessions} onClose={close}/>}
  </>;
}

function HistoryDialog({ sessions, onClose }: { sessions: StoredSession[]; onClose: () => void }) {
  const zh = useT().uiLang === 'zh';
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'name' | 'notes'>('name');
  const [day, setDay] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [limit, setLimit] = useState(50);
  const firstNewIndex = useRef<number | null>(null);
  const results = useRef<HTMLUListElement>(null);
  const resultId = useId();
  useLayoutEffect(() => {
    const index = firstNewIndex.current;
    if (index === null) return;
    firstNewIndex.current = null;
    // The Show more button sits after the new results or disappears on the last page.
    results.current?.children.item(index)?.querySelector('button')?.focus();
  }, [limit]);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const matches = useMemo(() => matchingHistory(sessions, query, day, zh, scope), [sessions, query, day, zh, scope]);
  // A restored/copied archive can contain sessions with identical names,
  // millisecond timestamps, segment counts and note indicators. Keep the
  // disambiguator stable when filters or page size change; don't expose IDs
  // or review contents before the user selects a session.
  const detailsKey = (s: StoredSession) => JSON.stringify([
    s.name, dateLabel(s, zh), s.segments?.length ?? 0, Boolean(s.reviewNote?.trim()),
  ]);
  const rowCounts = new Map<string, number>();
  const archiveNumber = new Map<string, number>();
  sessions.filter(hasReview).forEach((s, index) => {
    const key = detailsKey(s);
    rowCounts.set(key, (rowCounts.get(key) ?? 0) + 1);
    archiveNumber.set(s.id, index + 1);
  });
  const selected = matches.find(s => s.id === selectedId);
  const resetSelection = () => { setSelectedId(''); setLimit(50); };
  return <dialog ref={dialog} className="material-dialog" aria-label={zh ? '历史复盘查找' : 'Find review history'}
    onCancel={event => { if (event.target === event.currentTarget) { event.preventDefault(); onClose(); } }}>
    <section className="settings library-panel">
      <div className="material-panel-head"><h2>{zh ? '复盘：历史查找' : 'Review: find history'}</h2><button className="btn" onClick={onClose}>{zh ? '关闭' : 'Close'}</button></div>
      <p className="settings-hint">{zh ? '按名称、已保存个人笔记或创建日期查找有转录或已保存个人笔记的面试会话（北京时间），不会切换当前会话、发送查询或修改记录。' : 'Find interview sessions with transcripts or saved personal notes by name, saved personal notes or creation date (UTC+08:00). No session switch, network query or record changes.'}</p>
      <label>{zh ? '搜索范围' : 'Search scope'}<select value={scope} onChange={e => { setScope(e.target.value === 'notes' ? 'notes' : 'name'); resetSelection(); }}>
        <option value="name">{zh ? '会话名称' : 'Session name'}</option>
        <option value="notes">{zh ? '已保存个人笔记' : 'Saved personal notes'}</option>
      </select></label>
      <label>{scope === 'notes' ? (zh ? '笔记关键词' : 'Notes keyword') : (zh ? '会话名称' : 'Session name')}<input type="search" value={query} onChange={e => { setQuery(e.target.value); resetSelection(); }}/></label>
      <label>{zh ? '创建日期（北京时间）' : 'Created date (UTC+08:00)'}<input type="date" value={day} onChange={e => { setDay(e.target.value); resetSelection(); }}/></label>
      <button className="btn" onClick={() => { setQuery(''); setDay(''); setScope('name'); resetSelection(); }}>{zh ? '清除筛选' : 'Clear filters'}</button>
      <p role="status">{zh ? `匹配 ${matches.length} 场，显示 ${Math.min(limit, matches.length)} 场` : `${matches.length} matches, showing ${Math.min(limit, matches.length)}`}</p>
      <ul ref={results} className="library-questions">{matches.slice(0, limit).map((s, index) => {
        // Sessions may share a name. Surface the same visible date and counts
        // when the button receives keyboard or screen-reader focus.
        const detailsId = `${resultId}-review-details-${index}`;
        return <li className="bank-entry" key={s.id}>
          <button className="btn" aria-pressed={selectedId === s.id} aria-describedby={detailsId} onClick={() => setSelectedId(s.id)}>{s.name}</button>
          <span id={detailsId} className="settings-hint">{dateLabel(s, zh)} · {s.segments?.length ?? 0} {zh ? '段' : 'segments'}{s.reviewNote?.trim() ? (zh ? ' · 有个人笔记' : ' · Personal notes') : ''}{(rowCounts.get(detailsKey(s)) ?? 0) > 1 && <> · {zh ? '历史编号' : 'Archive'} #{archiveNumber.get(s.id)}{s.jdName?.trim() ? ` · ${s.jdName}` : ''}</>}</span>
          {selected?.id === s.id && <section aria-label={zh ? '已选会话' : 'Selected session'}>
            {s.reviewNote?.trim() && <SavedReviewNote note={s.reviewNote} zh={zh}/>}
            <ReviewTranscriptSearch session={s} recording={false}/>
          </section>}
        </li>;
      })}</ul>
      {matches.length > limit && <button className="btn" onClick={() => { firstNewIndex.current = limit; setLimit(n => n + 50); }}>{zh ? '显示更多' : 'Show more'}</button>}
    </section>
  </dialog>;
}


// Copy only the saved note on an explicit click, never the session object.
function SavedReviewNote({ note, zh }: { note: string; zh: boolean }) {
  const clipboard = useReviewClipboard();
  const [result, setResult] = useState<{ note: string; attempt: number; status: 'ok' | 'unverified' | 'failed' } | null>(null);
  const copy = async () => {
    const operation = beginReviewCopy();
    if (!operation) return;
    setResult(null);
    try {
      await navigator.clipboard.writeText(note);
      let verified = false;
      const normalizeNewlines = (text: string) => text.replace(/\r\n/g, '\n');
      try {
        verified = normalizeNewlines(await navigator.clipboard.readText()) === normalizeNewlines(note);
      } catch { /* Clipboard read is only a verification, and may be denied. */ }
      setResult({ note, attempt: operation.attempt, status: verified ? 'ok' : 'unverified' });
    } catch {
      setResult({ note, attempt: operation.attempt, status: 'failed' });
    } finally {
      operation.finish();
    }
  };
  const status = result?.note === note && result.attempt === clipboard.attempt ? result.status : null;
  const message = status === 'ok'
    ? (zh ? '已复制本场已保存笔记。' : 'This session’s saved notes were copied.')
    : status === 'unverified'
      ? (zh ? '未能确认复制成功，请勿粘贴旧内容。' : 'Copy could not be verified. Do not paste old clipboard content.')
      : status === 'failed'
        ? (zh ? '未能复制已保存笔记，请重试或手动选取文字。' : 'Could not copy saved notes. Try again or select the text manually.')
        : '';
  return <section>
    <h3>{zh ? '已保存个人笔记（只读）' : 'Saved personal notes (read-only)'}</h3>
    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{note}</p>
    <button className="btn" disabled={clipboard.busy}
      title={clipboard.busy ? (zh ? '正在复制复盘内容，请稍后再试。' : 'A review copy is in progress. Try again when it finishes.') : undefined}
      onClick={() => void copy()}>{zh ? '复制已保存笔记' : 'Copy saved notes'}</button>
    <p role="status" className="settings-hint">{message}</p>
  </section>;
}
