import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';
import { beginReviewCopy, useReviewClipboard } from './reviewClipboard';

/** Display-only fixed offset; stored timestamps remain UTC epoch milliseconds. */
export function formatReviewTime(endTs: unknown, zh: boolean, utcPlus8 = false): string {
  const date = new Date(typeof endTs === 'number' ? endTs : NaN);
  if (!Number.isFinite(date.getTime())) return zh ? '时间未知' : 'Unknown time';
  if (!utcPlus8) return date.toISOString();
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return Number.isFinite(shifted.getTime()) ? shifted.toISOString().replace(/Z$/, '+08:00') : (zh ? '时间未知' : 'Unknown time');
}

/** Local, manually requested copy of an already saved session's transcript.
 * No answers, resume/JD, settings, or other sessions are included. */
export function formatReviewTranscript(session: StoredSession, zh: boolean, visibleOnly = false, utcPlus8 = false, selectedOnly = false): string {
  const parts = (session.segments ?? []).map((segment) => {
    if (typeof segment.text !== 'string') throw new Error(zh ? '历史转录内容异常，请先恢复原记录。' : 'Invalid transcript text; restore the original history first.');
    const speaker = segment.speaker === 'me' ? (zh ? '我' : 'Me') :
      segment.speaker === 'them' ? (zh ? '对方' : 'Other') : (zh ? '说话人未标注' : 'Speaker unlabelled');
    const time = formatReviewTime(segment.endTs, zh, utcPlus8);
    return `[${time}] ${speaker}: ${segment.text}`;
  });
  const zone = utcPlus8 ? 'UTC+08:00' : 'UTC';
  return [session.name, selectedOnly ? (zh ? `会后复盘 · 已选部分原文（自动转录，${zone} 时间，请核对）` : `Post-session review · selected machine transcript excerpt (${zone}; verify accuracy)`) : visibleOnly ? (zh ? `会后复盘 · 当前显示的部分原文（自动转录，${zone} 时间，请核对）` : `Post-session review · visible machine transcript excerpt (${zone}; verify accuracy)`) : (zh ? `会后复盘 · 自动转录原文（${zone} 时间，请核对）` : `Post-session review · machine transcript (${zone}; verify accuracy)`), '', parts.join('\n\n')].join('\n');
}

export function ReviewTranscriptExport({ session, recording, visibleOnly = false, utcPlus8 = false, selectedOnly = false }: { session: StoredSession; recording: boolean; visibleOnly?: boolean; utcPlus8?: boolean; selectedOnly?: boolean }) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const clipboard = useReviewClipboard();
  const [notice, setNotice] = useState<{ attempt: number; message: string } | null>(null);
  const revision = useRef(0);
  const scope = useMemo(() => ({}), [session.id, session.name, session.segments, recording, visibleOnly, utcPlus8, selectedOnly, zh]);
  const [failedScope, setFailedScope] = useState<{ scope: object; attempt: number } | null>(null);
  const [manual, setManual] = useState<{ scope: object; text: string } | null>(null);
  const manualId = useId();
  const canShowManual = !recording && !clipboard.busy && failedScope?.scope === scope && failedScope.attempt === clipboard.attempt;
  const manualText = canShowManual && manual?.scope === scope ? manual.text : '';
  useEffect(() => {
    setNotice(null);
    setFailedScope(null);
    setManual(null);
    // A copy verification applies only to the unchanged stopped transcript.
    return () => { revision.current++; };
  }, [scope]);
  const copy = async () => {
    if (recording || !session.segments?.length) return;
    const operation = beginReviewCopy();
    if (!operation) return;
    const copiedRevision = revision.current;
    const report = (message: string) => {
      if (revision.current === copiedRevision) setNotice({ attempt: operation.attempt, message });
    };
    setNotice(null); setFailedScope(null); setManual(null);
    let content: string | undefined;
    try {
      content = formatReviewTranscript(session, zh, visibleOnly, utcPlus8, selectedOnly);
      await navigator.clipboard.writeText(content);
      if (revision.current !== copiedRevision) return;
      // Windows can resolve a write while the clipboard remains occupied.
      // Verify on this explicit copy action only. Do not retain, display or
      // transmit any prior clipboard content; Windows may normalize newlines.
      const normalize = (text: string) => text.replace(/\r\n/g, '\n');
      let verified = false;
      try {
        verified = normalize(await navigator.clipboard.readText()) === normalize(content);
      } catch { /* Reading may fail if another application holds the clipboard. */ }
      if (!verified && revision.current === copiedRevision) setFailedScope({ scope, attempt: operation.attempt });
      report(verified
        ? (selectedOnly ? (zh ? '已复制已选原文，请仅在获准的地方粘贴。' : 'Selected excerpt copied. Paste only where authorized.') : visibleOnly ? (zh ? '已复制当前显示的原文，请仅在获准的地方粘贴。' : 'Visible excerpt copied. Paste only where authorized.') : (zh ? '已复制本场转录原文，请仅在获准的地方粘贴。' : 'Transcript copied. Paste only where authorized.'))
        : (zh ? '未能确认复制成功，请勿粘贴旧内容。关闭占用剪贴板的程序后重试。' : 'Copy could not be verified. Do not paste old content; release the clipboard and retry.'));
    } catch {
      if (content !== undefined && revision.current === copiedRevision) setFailedScope({ scope, attempt: operation.attempt });
      report(zh ? '未能复制，请核对转录内容及剪贴板权限后重试。' : 'Copy failed. Check transcript data and clipboard permission, then retry.');
    } finally { operation.finish(); }
  };
  const showManual = () => {
    if (!canShowManual) return;
    if (manualText) { setManual(null); return; }
    setManual({ scope, text: formatReviewTranscript(session, zh, visibleOnly, utcPlus8, selectedOnly) });
  };
  return <div>
    <button className="btn" disabled={recording || clipboard.busy || !session.segments?.length}
      title={clipboard.busy ? (zh ? '正在复制复盘内容，请稍后再试。' : 'A review copy is in progress. Try again when it finishes.') : selectedOnly ? (zh ? '仅复制已选原文' : 'Copy only selected original segments') : visibleOnly ? (zh ? '仅复制当前显示的本场转录，不含隐藏或未展开段落' : 'Copy only visible transcript segments, not hidden or unrevealed segments') : (zh ? '停止录音后，仅复制本场已保存的转录原文，用于复盘' : 'After stopping recording, copy this session’s saved transcript for review')}
      onClick={() => void copy()}>{selectedOnly ? (zh ? `复制已选 ${session.segments?.length ?? 0} 段原文` : `Copy ${session.segments?.length ?? 0} selected segments`) : visibleOnly ? (zh ? `复制当前显示的 ${session.segments?.length ?? 0} 段原文` : `Copy ${session.segments?.length ?? 0} visible segments`) : (zh ? '复盘：复制转录' : 'Review: copy transcript')}</button>
    {!recording && notice?.attempt === clipboard.attempt && <span role="status" className="settings-hint">{notice.message}</span>}
    {canShowManual && <div>
      <button type="button" className="btn btn-sm" aria-expanded={Boolean(manualText)} onClick={showManual}>
        {manualText ? (zh ? '隐藏原文纯文本' : 'Hide plain transcript') : (zh ? '查看原文纯文本' : 'View plain transcript')}
      </button>
      {manualText && <div>
        <p className="settings-hint">{zh ? '这里只显示刚才要复制的范围。剪贴板可用后，可在文本框内手动全选、复制。' : 'Only the requested transcript is shown. When the clipboard is available, select and copy the text manually.'}</p>
        <label htmlFor={manualId}>{zh ? '可手动复制的原文（只读）' : 'Transcript for manual copy (read-only)'}</label>
        <textarea id={manualId} readOnly rows={6} style={{ display: 'block', width: '100%', boxSizing: 'border-box' }} value={manualText} />
      </div>}
    </div>}
  </div>;
}
