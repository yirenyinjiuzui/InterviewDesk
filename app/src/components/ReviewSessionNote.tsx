import { useEffect, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';

/** Handwritten review of one stopped interview; independent of generated memo. */
export function ReviewSessionNote({ session, recording, onSave }: {
  session: StoredSession; recording: boolean; onSave: (note: string) => Promise<void>;
}) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (recording) setOpen(false); }, [recording]);
  if (recording || (!session.segments?.length && !session.reviewNote)) return null;
  const close = () => { setOpen(false); queueMicrotask(() => trigger.current?.focus()); };
  return <>
    <button ref={trigger} className="btn" onClick={() => setOpen(true)}>{zh ? '复盘：个人笔记' : 'Review: personal notes'}</button>
    {open && <NoteDialog key={session.id} session={session} onSave={onSave} onClose={close}/>}
  </>;
}

function NoteDialog({ session, onSave, onClose }: {
  session: StoredSession; onSave: (note: string) => Promise<void>; onClose: () => void;
}) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState(session.reviewNote ?? '');
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [discard, setDiscard] = useState(false);
  const dirty = draft !== saved;
  useEffect(() => { dialog.current?.showModal(); }, []);
  const tryClose = () => {
    if (saving) return;
    if (dirty) setDiscard(true);
    else onClose();
  };
  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true); setMessage(''); setDiscard(false);
    try {
      await onSave(draft);
      setSaved(draft);
      setMessage(zh ? '已保存到本场历史。' : 'Saved to this session history.');
    } catch {
      setMessage(zh ? '保存失败；笔记草稿仍在此处，可复制备份或重试。' : 'Save failed; your draft remains here. Copy it for backup or retry.');
    } finally { setSaving(false); }
  };
  return <dialog ref={dialog} className="material-dialog" aria-label={zh ? '本场复盘个人笔记' : 'Personal review notes for this session'}
    onCancel={event => { event.preventDefault(); tryClose(); }}>
    <section className="settings library-panel">
      <div className="material-panel-head">
        <h2>{zh ? '个人复盘笔记' : 'Personal review notes'}</h2>
        <button className="btn" disabled={saving} onClick={tryClose}>{zh ? '关闭' : 'Close'}</button>
      </div>
      <p>{session.name}</p>
      <p className="settings-hint">{zh ? '记录自己的复盘、待改进点或后续事项。仅本场本地保存，不发送给模型，也不改变转录原文；请在离开前保存。' : 'Record reflections, improvements or follow-ups. Stored locally in this session only; not sent to a model or included in the transcript. Save before leaving.'}</p>
      <label>{zh ? '笔记' : 'Notes'}<textarea rows={7} maxLength={Math.max(10000, saved.length)} disabled={saving} value={draft}
        onChange={event => { setDraft(event.target.value); setMessage(''); setDiscard(false); }}/></label>
      <button className="btn btn-primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存笔记' : 'Save notes')}</button>
      {message && <p role="status">{message}</p>}
      {discard && <div role="alert">
        <p>{zh ? '笔记有未保存的修改。确定放弃？' : 'Your notes have unsaved changes. Discard them?'}</p>
        <button className="btn" onClick={() => setDiscard(false)}>{zh ? '继续编辑' : 'Keep editing'}</button>{' '}
        <button className="btn" onClick={onClose}>{zh ? '放弃未保存修改' : 'Discard unsaved changes'}</button>
      </div>}
    </section>
  </dialog>;
}
