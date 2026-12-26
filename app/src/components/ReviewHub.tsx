import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { sessionWorkspace } from '../../shared/workspaces';
import { useT } from '../i18n';
import { ReviewHistory, hasReview } from './ReviewHistory';
import { ReviewQuestions } from './ReviewQuestions';
import { ReviewTranscriptExport } from './ReviewTranscriptExport';
import { ReviewTranscriptSearch } from './ReviewTranscriptSearch';

export function ReviewHub({ sessions, session, recording, hasDraft, children }: {
  sessions: StoredSession[]; session?: StoredSession | null; recording: boolean; hasDraft: boolean; children: ReactNode;
}) {
  const zh = useT().uiLang === 'zh';
  const title = zh ? '复盘' : 'Review';
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const transcript = !!session?.segments?.length;
  useEffect(() => {
    if (recording) setOpen(false);
    else if (open) dialog.current?.showModal();
  }, [open, recording]);
  const close = () => {
    setOpen(false);
    queueMicrotask(() => trigger.current?.focus());
  };
  const unavailable = (label: string) => <button className="btn" disabled>{label}</button>;
  return <>
    <button ref={trigger} className="btn" aria-haspopup="dialog" disabled={recording}
      title={recording ? (zh ? '停止收音后可复盘' : 'Stop recording to review') : title}
      onClick={() => setOpen(true)}>{title}</button>
    {open && !recording && <dialog ref={dialog} className="material-dialog review-hub" aria-label={title}
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close();
      }}>
      <div className="review-heading">
        <strong>{title}</strong>
        <button className="btn" onClick={close}>{zh ? '关闭' : 'Close'}</button>
      </div>
      <p className="settings-hint">{session?.name}</p>
      <div className="review-options">
        {sessions.some(hasReview) ? <ReviewHistory sessions={sessions} recording={false}/> : unavailable(zh ? '历史查找' : 'Find history')}
        {session && transcript ? <ReviewTranscriptExport session={session} recording={false}/> : unavailable(zh ? '复制转录' : 'Copy transcript')}
        {session && transcript ? <ReviewTranscriptSearch session={session} recording={false}/> : unavailable(zh ? '搜索转录' : 'Search transcript')}
        {session && (transcript || session.reviewNote || hasDraft) ? children : unavailable(zh ? '个人笔记' : 'Personal notes')}
      </div>
      {session && sessionWorkspace(session) === 'interview' && <ReviewQuestions key={session.id} session={session}/>}
      {!transcript && <p className="settings-hint">{zh ? '本场暂无转录，可在历史查找中查看已保存的场次。' : 'No transcript for this session. Find saved sessions in history.'}</p>}
    </dialog>}
  </>;
}
