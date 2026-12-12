import { useEffect, useMemo, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';
import { ReviewTranscriptExport, formatReviewTime } from './ReviewTranscriptExport';

const PAGE_SIZE = 50;
type SpeakerFilter = 'all' | 'me' | 'them' | 'unknown';
const speakerCategory = (speaker: unknown) => speaker === 'me' || speaker === 'them' ? speaker : 'unknown';
const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

// Map normalized search offsets back to original graphemes. Full-width
// characters, combining marks and ligatures can change UTF-16 length;
// slicing the normalized string would alter the transcript itself.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function highlightedText(text: string, needle: string, allWords: boolean) {
  if (!needle) return text;
  const normalized = normalize(text);
  const starts: number[] = [], ends: number[] = [], parts: string[] = [];
  for (const { segment, index } of graphemes.segment(text)) {
    const part = normalize(segment);
    parts.push(part);
    for (let i = 0; i < part.length; i++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  // Context-dependent case conversion may differ across grapheme boundaries.
  // Keep the matching result and original text rather than mark a wrong span.
  if (parts.join('') !== normalized) return text;
  const terms = new Set(allWords ? needle.split(/\s+/).filter(Boolean) : [needle]);
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    for (let at = normalized.indexOf(term); at !== -1; at = normalized.indexOf(term, at + 1)) {
      ranges.push([starts[at], ends[at + term.length - 1]]);
    }
  }
  if (!ranges.length) return text;
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push(range);
  }
  let previous = 0;
  return [...merged.flatMap(([start, end]) => {
    const before = text.slice(previous, start);
    previous = end;
    return [before, <mark key={start} className="review-search-hit">{text.slice(start, end)}</mark>];
  }), text.slice(previous)];
}


/** Manual, local review of the current saved transcript after capture stops. */
export function ReviewTranscriptSearch({ session, recording, initialQuery = '' }: { session: StoredSession; recording: boolean; initialQuery?: string }) {
  if (recording || !session.segments?.length) return null;
  return <StoppedReview key={session.id} session={session} initialQuery={initialQuery}/>;
}

function StoppedReview({ session, initialQuery }: { session: StoredSession; initialQuery: string }) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); queueMicrotask(() => trigger.current?.focus()); };
  return <>
    <button ref={trigger} className="btn" onClick={() => setOpen(true)}>{zh ? '复盘：搜索转录' : 'Review: search transcript'}</button>
    {open && <SearchDialog session={session} initialQuery={initialQuery} onClose={close}/>}
  </>;
}

function SearchDialog({ session, initialQuery, onClose }: { session: StoredSession; initialQuery: string; onClose: () => void }) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const [query, setQuery] = useState(initialQuery);
  const [allWords, setAllWords] = useState(false);
  const [utcPlus8, setUtcPlus8] = useState(false);
  const [browseAll, setBrowseAll] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<{ scope: StoredSession['segments']; indexes: Set<number> } | null>(null);
  const [context, setContext] = useState<{ scope: StoredSession['segments']; index: number } | null>(null);
  const clearSelection = () => setSelection(null);
  const clearResultContext = () => { clearSelection(); setContext(null); };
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
  const matchAllWords = !!needle && allWords;
  const hasFilter = !!needle || speakerFilter !== 'all' || browseAll;
  // Facet counts reflect the keyword across all speakers, not just the
  // currently selected speaker or the first page of results.
  const matchingText = useMemo(() => {
    const terms = matchAllWords ? needle.split(/\s+/).filter(Boolean) : [needle];
    return (session.segments ?? []).filter(segment => {
      if (typeof segment.text !== 'string') return false;
      const text = normalize(segment.text);
      return terms.every(term => text.includes(term));
    });
  }, [session.segments, needle, matchAllWords]);
  const counts = useMemo(() => {
    const result = { all: matchingText.length, me: 0, them: 0, unknown: 0 };
    for (const segment of matchingText) result[speakerCategory(segment.speaker)]++;
    return result;
  }, [matchingText]);
  const matches = useMemo(() => hasFilter ? matchingText.filter(segment =>
    speakerFilter === 'all' || speakerCategory(segment.speaker) === speakerFilter) : [], [matchingText, speakerFilter, hasFilter]);
  const visible = useMemo(() => matches.slice(0, limit), [matches, limit]);
  const highlighted = useMemo(() => visible.map(segment => highlightedText(segment.text, needle, matchAllWords)), [visible, needle, matchAllWords]);
  const originalIndex = useMemo(() => new Map((session.segments ?? []).map((s,i)=>[s,i])), [session.segments]);
  const selected = selecting && selection?.scope === session.segments ? selection?.indexes : undefined;
  const selectedSegments = useMemo(() => visible.filter((_, index) => selected?.has(index)), [visible, selected]);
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
      <label>{zh ? '关键词' : 'Keyword'}<input type="search" value={query} onChange={event => {
        const next = event.target.value;
        setQuery(next);
        // Only a different effective query invalidates paging and selections.
        if (normalize(next).trim() !== needle) { setBrowseAll(false); setLimit(PAGE_SIZE); clearResultContext(); }
      }}/></label>
      <label><input type="checkbox" checked={allWords} onChange={event => {
        setAllWords(event.target.checked);
        if (needle) { setLimit(PAGE_SIZE); clearResultContext(); }
      }}/> {zh ? '匹配全部关键词（空格分隔，同一段内不限顺序）' : 'Match all words (space-separated, any order within one segment)'}</label>
      <label>{zh ? '说话人' : 'Speaker'}<select value={speakerFilter} onChange={event => {
        setSpeakerFilter(event.target.value as SpeakerFilter); setBrowseAll(false); setLimit(PAGE_SIZE); clearResultContext();
      }}>
        <option value="all">{zh ? '全部说话人' : 'All speakers'} ({counts.all})</option>
        <option value="me">{zh ? '我' : 'Me'} ({counts.me})</option>
        <option value="them">{zh ? '对方' : 'Other'} ({counts.them})</option>
        <option value="unknown">{zh ? '说话人未标注' : 'Speaker unlabelled'} ({counts.unknown})</option>
      </select></label>
      <label><input type="checkbox" checked={utcPlus8} onChange={event => setUtcPlus8(event.target.checked)}/> {zh ? '显示 UTC+08:00（北京时间）' : 'Display UTC+08:00 (Beijing time)'}</label>
      {!needle && speakerFilter === 'all' && <button className="btn" aria-pressed={browseAll}
        disabled={!counts.all} onClick={() => { setBrowseAll(value => !value); setLimit(PAGE_SIZE); clearResultContext(); }}>
        {browseAll ? (zh ? '隐藏全部原文' : 'Hide full transcript') : (zh ? '浏览全部原文' : 'Browse full transcript')}
      </button>}
      <p role="status">{hasFilter ? (zh ? `匹配 ${matches.length} 段原文` : `${matches.length} matching segments`) :
        (zh ? '输入关键词、选择说话人或主动浏览全部原文。' : 'Enter a keyword, select a speaker, or choose to browse the full transcript.')}</p>
      {context?.scope===session.segments && <p className="settings-hint">{zh ? '复制按钮仅复制匹配列表中的原文，不额外复制展开的前后文。' : 'The copy button copies results only, not extra adjacent context.'}</p>}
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
        const sourceIndex=originalIndex.get(segment) ?? -1;
        const neighbors=sourceIndex < 0 ? [] : [sourceIndex-1,sourceIndex+1].flatMap(i=>{
          const nearby=session.segments?.[i];
          return nearby && typeof nearby.text==='string' ? [{ nearby, before:i<sourceIndex, index:i }] : [];
        });
        const expanded=context?.scope===session.segments && context?.index===sourceIndex;
        return <li key={index} className="bank-entry" tabIndex={-1}>
          <div>{selecting && <input type="checkbox" checked={selected?.has(index) ?? false}
            aria-label={zh ? `选择第 ${index+1} 个显示片段` : `Select displayed segment ${index+1}`}
            onChange={() => toggleSegment(index)}/>} {time} · {speaker}</div>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{highlighted[index]}</p>
          {neighbors.length>0 && <button className="btn btn-sm" data-context="true" aria-expanded={expanded}
            onClick={()=>setContext(expanded?null:{scope:session.segments,index:sourceIndex})}>
            {expanded ? (zh ? '收起前后文' : 'Hide adjacent context') : (zh ? '查看前后文' : 'Show adjacent context')}
          </button>}
          {expanded && <div className="settings-hint">
            <strong>{zh ? '相邻原文仅供查看，以下区块不会加入复制范围。' : 'Adjacent context is for viewing only; this block is not added to the copy selection.'}</strong>
            {neighbors.map(({nearby,before,index:i})=><div key={i}>
              <div>{before ? (zh?'上一段':'Previous segment') : (zh?'下一段':'Next segment')} · {formatReviewTime(nearby.endTs,zh,utcPlus8)} · {nearby.speaker==='me'?(zh?'我':'Me'):nearby.speaker==='them'?(zh?'对方':'Other'):(zh?'说话人未标注':'Speaker unlabelled')}</div>
              <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{nearby.text}</p>
            </div>)}
          </div>}
        </li>;
      })}</ol>
      {matches.length > limit && <button className="btn" onClick={() => { revealIndex.current = limit; setLimit(n => n + PAGE_SIZE); }}>
        {zh ? `显示更多（已显示 ${limit} / ${matches.length}）` : `Show more (${limit} / ${matches.length} shown)`}
      </button>}
    </section>
  </dialog>;
}
