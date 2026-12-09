import { useEffect, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';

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
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    setNotice('');
    // A copy verification applies only to the unchanged stopped transcript.
    return () => { revision.current++; };
  }, [session.id, session.name, session.segments, recording, visibleOnly, utcPlus8, selectedOnly]);
  const copy = async () => {
    if (recording || busy || !session.segments?.length) return;
    const copiedRevision = revision.current;
    const report = (message: string) => { if (revision.current === copiedRevision) setNotice(message); };
    setNotice(''); setBusy(true);
    try {
      const content = formatReviewTranscript(session, zh, visibleOnly, utcPlus8, selectedOnly);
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
      report(verified
        ? (selectedOnly ? (zh ? '已复制已选原文，请仅在获准的地方粘贴。' : 'Selected excerpt copied. Paste only where authorized.') : visibleOnly ? (zh ? '已复制当前显示的原文，请仅在获准的地方粘贴。' : 'Visible excerpt copied. Paste only where authorized.') : (zh ? '已复制本场转录原文，请仅在获准的地方粘贴。' : 'Transcript copied. Paste only where authorized.'))
        : (zh ? '未能确认复制成功，请勿粘贴旧内容。关闭占用剪贴板的程序后重试。' : 'Copy could not be verified. Do not paste old content; release the clipboard and retry.'));
    } catch {
      report(zh ? '未能复制，请核对转录内容及剪贴板权限后重试。' : 'Copy failed. Check transcript data and clipboard permission, then retry.');
    } finally { setBusy(false); }
  };
  return <div>
    <button className="btn" disabled={recording || busy || !session.segments?.length}
      title={selectedOnly ? (zh ? '仅复制已选原文' : 'Copy only selected original segments') : visibleOnly ? (zh ? '仅复制当前显示的本场转录，不含隐藏或未展开段落' : 'Copy only visible transcript segments, not hidden or unrevealed segments') : (zh ? '停止录音后，仅复制本场已保存的转录原文，用于复盘' : 'After stopping recording, copy this session’s saved transcript for review')}
      onClick={() => void copy()}>{selectedOnly ? (zh ? `复制已选 ${session.segments?.length ?? 0} 段原文` : `Copy ${session.segments?.length ?? 0} selected segments`) : visibleOnly ? (zh ? `复制当前显示的 ${session.segments?.length ?? 0} 段原文` : `Copy ${session.segments?.length ?? 0} visible segments`) : (zh ? '复盘：复制转录' : 'Review: copy transcript')}</button>
    {!recording && notice && <span role="status" className="settings-hint">{notice}</span>}
  </div>;
}
