import { useEffect, useMemo, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';
import { ReviewTranscriptExport, formatReviewTime } from './ReviewTranscriptExport';

const PAGE_SIZE = 50;
type SpeakerFilter = 'all' | 'me' | 'them' | 'unknown';
const speakerCategory = (speaker: unknown) => speaker === 'me' || speaker === 'them' ? speaker : 'unknown';
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

/** Manual, local review of the current saved transcript after capture stops. */
export function ReviewTranscriptSearch({ session, recording }: { session: StoredSession; recording: boolean }) {
  if (recording || !session.segments?.length) return null;
  return <StoppedReview key={session.id} session={session}/>;
}

function StoppedReview({ session }: { session: StoredSession }) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); queueMicrotask(() => trigger.current?.focus()); };
  return <>
    <button ref={trigger} className="btn" onClick={() => setOpen(true)}>{zh ? '复盘：搜索转录' : 'Review: search transcript'}</button>
    {open && <SearchDialog session={session} onClose={close}/>}
  </>;
}

function SearchDialog({ session, onClose }: { session: StoredSession; onClose: () => void }) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const [query, setQuery] = useState('');
  const [allWords, setAllWords] = useState(false);
  const [utcPlus8, setUtcPlus8] = useState(false);
  const [browseAll, setBrowseAll] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<{ scope: StoredSession['segments']; indexes: Set<number> } | null>(null);
  const clearSelection = () => setSelection(null);
  const results = useRef<HTMLOListElement>(null);
  const revealIndex = useRef<number | null>(null);
  useEffect(() => {
    const index = revealIndex.current;
    revealIndex.current = null;
    if (index === null) return;
    const item = results.current?.children.item(index);
    if (item instanceof HTMLElement) item.focus();
  }, [limit]);
  const [speakerFilter, setSpeakerFilter] = useState<SpeakerFilter>('all');
  const needle = normalize(query).trim();
  const hasFilter = !!needle || speakerFilter !== 'all' || browseAll;
  // Facet counts reflect the keyword across all speakers, not just the
  // currently selected speaker or the first page of results.
  const matchingText = useMemo(() => {
    const terms = allWords ? needle.split(/\s+/).filter(Boolean) : [needle];
    return (session.segments ?? []).filter(segment => {
      if (typeof segment.text !== 'string') return false;
      const text = normalize(segment.text);
      return terms.every(term => text.includes(term));
    });
  }, [session.segments, needle, allWords]);
  const counts = useMemo(() => {
    const result = { all: matchingText.length, me: 0, them: 0, unknown: 0 };
    for (const segment of matchingText) result[speakerCategory(segment.speaker)]++;
    return result;
  }, [matchingText]);
  const matches = useMemo(() => hasFilter ? matchingText.filter(segment =>
    speakerFilter === 'all' || speakerCategory(segment.speaker) === speakerFilter) : [], [matchingText, speakerFilter, hasFilter]);
  const visible = useMemo(() => matches.slice(0, limit), [matches, limit]);
  const selected = selecting && selection?.scope === session.segments ? selection?.indexes : undefined;
  const selectedSegments = visible.filter((_, index) => selected?.has(index));
  const toggleSegment = (index: number) => {
    const indexes = new Set(selected);
    if (indexes.has(index)) indexes.delete(index); else indexes.add(index);
    setSelection({ scope: session.segments, indexes });
  };
  return <dialog ref={dialog} className="material-dialog" aria-label={zh ? '本场转录复盘搜索' : 'Search this session transcript'}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <section className="settings library-panel">
      <div className="material-panel-head">
        <h2>{zh ? '复盘：搜索本场转录' : 'Review: search this transcript'}</h2>
        <button className="btn" onClick={onClose}>{zh ? '关闭' : 'Close'}</button>
      </div>
      <p>{session.name}</p>
      <p className="settings-hint">{zh ? '仅搜索本场自动转录原文；默认 UTC 时间，可切换显示时区。不会发送查询或修改记录。' : 'Search this session’s machine transcript only; timestamps default to UTC and display can be changed. No queries are sent or records changed.'}</p>
      <label>{zh ? '关键词' : 'Keyword'}<input type="search" value={query} onChange={event => { setQuery(event.target.value); setBrowseAll(false); setLimit(PAGE_SIZE); clearSelection(); }}/></label>
      <label><input type="checkbox" checked={allWords} onChange={event => {
        setAllWords(event.target.checked); setBrowseAll(false); setLimit(PAGE_SIZE); clearSelection();
      }}/> {zh ? '匹配全部关键词（空格分隔，同一段内不限顺序）' : 'Match all words (space-separated, any order within one segment)'}</label>
      <label>{zh ? '说话人' : 'Speaker'}<select value={speakerFilter} onChange={event => {
        setSpeakerFilter(event.target.value as SpeakerFilter); setBrowseAll(false); setLimit(PAGE_SIZE); clearSelection();
      }}>
        <option value="all">{zh ? '全部说话人' : 'All speakers'} ({counts.all})</option>
        <option value="me">{zh ? '我' : 'Me'} ({counts.me})</option>
        <option value="them">{zh ? '对方' : 'Other'} ({counts.them})</option>
        <option value="unknown">{zh ? '说话人未标注' : 'Speaker unlabelled'} ({counts.unknown})</option>
      </select></label>
      <label><input type="checkbox" checked={utcPlus8} onChange={event => setUtcPlus8(event.target.checked)}/> {zh ? '显示 UTC+08:00（北京时间）' : 'Display UTC+08:00 (Beijing time)'}</label>
      {!needle && speakerFilter === 'all' && <button className="btn" aria-pressed={browseAll}
        disabled={!counts.all} onClick={() => { setBrowseAll(value => !value); setLimit(PAGE_SIZE); clearSelection(); }}>
        {browseAll ? (zh ? '隐藏全部原文' : 'Hide full transcript') : (zh ? '浏览全部原文' : 'Browse full transcript')}
      </button>}
      <p role="status">{hasFilter ? (zh ? `匹配 ${matches.length} 段原文` : `${matches.length} matching segments`) :
        (zh ? '输入关键词、选择说话人或主动浏览全部原文。' : 'Enter a keyword, select a speaker, or choose to browse the full transcript.')}</p>
      {visible.length > 0 && <>
        <button className="btn" aria-pressed={selecting} onClick={() => { setSelecting(value => !value); clearSelection(); }}>
          {selecting ? (zh ? '取消选择片段' : 'Cancel segment selection') : (zh ? '选择要复制的片段' : 'Select segments to copy')}
        </button>
        {selecting
          ? (selectedSegments.length ? <ReviewTranscriptExport session={{ ...session, segments: selectedSegments }} recording={false} visibleOnly selectedOnly utcPlus8={utcPlus8}/> :
            <p className="settings-hint">{zh ? '请勾选要复制的原文片段。' : 'Select the original transcript segments to copy.'}</p>)
          : <ReviewTranscriptExport session={{ ...session, segments: visible }} recording={false} visibleOnly utcPlus8={utcPlus8}/>}
      </>}
      <ol ref={results}>{visible.map((segment, index) => {
        const time = formatReviewTime(segment.endTs, zh, utcPlus8);
        const speaker = segment.speaker === 'me' ? (zh ? '我' : 'Me') :
          segment.speaker === 'them' ? (zh ? '对方' : 'Other') : (zh ? '说话人未标注' : 'Speaker unlabelled');
        return <li key={index} className="bank-entry" tabIndex={-1}>
          <div>{selecting && <input type="checkbox" checked={selected?.has(index) ?? false}
            aria-label={zh ? `选择第 ${index+1} 个显示片段` : `Select displayed segment ${index+1}`}
            onChange={() => toggleSegment(index)}/>} {time} · {speaker}</div>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{segment.text}</p>
        </li>;
      })}</ol>
      {matches.length > limit && <button className="btn" onClick={() => { revealIndex.current = limit; setLimit(n => n + PAGE_SIZE); }}>
        {zh ? `显示更多（已显示 ${limit} / ${matches.length}）` : `Show more (${limit} / ${matches.length} shown)`}
      </button>}
    </section>
  </dialog>;
}
