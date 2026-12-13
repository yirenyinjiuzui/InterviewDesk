import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';

/** Handwritten review of one stopped interview; independent of generated memo. */
export interface ReviewNoteDraft { text: string; failed?: boolean }

export function ReviewSessionNote({ session, recording, draft, onDraftChange, onSave }: {
  session: StoredSession; recording: boolean; draft?: ReviewNoteDraft;
  onDraftChange: (draft?: ReviewNoteDraft) => void; onSave: (note: string) => Promise<void>;
}) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const eligible = !!(session.segments?.length || session.reviewNote || draft !== undefined);
  useEffect(() => { if (recording || !eligible) setOpen(false); }, [recording, eligible]);
  if (recording || !eligible) return null;
  const close = () => { onDraftChange(undefined); setOpen(false); queueMicrotask(() => trigger.current?.focus()); };
  return <>
    <button ref={trigger} className="btn" onClick={() => setOpen(true)}>{zh ? '复盘：个人笔记' : 'Review: personal notes'}</button>
    {open && <NoteDialog key={session.id} session={session} draftState={draft} onDraftChange={onDraftChange} onSave={onSave} onClose={close}/>}
  </>;
}

function NoteDialog({ session, draftState, onDraftChange, onSave, onClose }: {
  session: StoredSession; draftState?: ReviewNoteDraft; onDraftChange: (draft?: ReviewNoteDraft) => void;
  onSave: (note: string) => Promise<void>; onClose: () => void;
}) {
  const { uiLang } = useT(), zh = uiLang === 'zh';
  const dialog = useRef<HTMLDialogElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const restoreFocusAfterSave = useRef(false);
  const saved = session.reviewNote ?? '';
  const draft = draftState?.text ?? saved;
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [discard, setDiscard] = useState(false);
  const dirty = draft !== saved;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useLayoutEffect(() => {
    // The least destructive action gets focus before the next key press.
    if (discard) keepButton.current?.focus();
  }, [discard]);
  useLayoutEffect(() => {
    if (saving || !restoreFocusAfterSave.current) return;
    restoreFocusAfterSave.current = false;
    const modal = dialog.current;
    // Disabling the active Save button can leave Chromium focused on BODY.
    // Restore a usable target after the controls are enabled, but never
    // override focus that already remains inside this dialog.
    if (modal?.open && !modal.contains(modal.ownerDocument.activeElement)) editor.current?.focus();
  }, [saving, message]);
  const keepEditing = () => {
    setDiscard(false);
    editor.current?.focus();
  };
  const tryClose = () => {
    if (saving) return;
    if (discard) keepButton.current?.focus();
    else if (dirty) setDiscard(true);
    else onClose();
  };
  const save = async () => {
    if (!dirty || saving) return;
    restoreFocusAfterSave.current = true;
    setSaving(true); setMessage(''); setDiscard(false);
    try {
      await onSave(draft);
      setMessage(zh ? '已保存到本场历史。' : 'Saved to this session history.');
    } catch {
      setMessage(zh ? '保存失败；笔记草稿仍在此处，可复制备份或重试。' : 'Save failed; your draft remains here. Copy it for backup or retry.');
    } finally { setSaving(false); }
  };
  const escape = () => { if (discard) keepEditing(); else tryClose(); };
  // A second native close request may not be cancelable. Own Escape before
  // that default runs, and keep UA close requests disabled on modern Electron.
  return <dialog ref={dialog} closedby="none" className="material-dialog" aria-label={zh ? '本场复盘个人笔记' : 'Personal review notes for this session'}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.preventDefault();
      if (!event.repeat) escape();
    }}
    onCancel={event => {
      if (!event.cancelable) return;
      event.preventDefault();
      escape();
    }}>
    <section className="settings library-panel">
      <div className="material-panel-head">
        <h2>{zh ? '个人复盘笔记' : 'Personal review notes'}</h2>
        <button className="btn" disabled={saving} onClick={tryClose}>{zh ? '关闭' : 'Close'}</button>
      </div>
      <p>{session.name}</p>
      <p className="settings-hint">{zh ? '记录自己的复盘、待改进点或后续事项。仅本场本地保存，不发送给模型，也不改变转录原文；切换场次或录音时草稿暂留在本次运行内，请在退出程序前保存。' : 'Record reflections, improvements or follow-ups. Stored locally in this session only; not sent to a model or included in the transcript. Drafts survive switching sessions or capture during this run; save before quitting.'}</p>
      <label>{zh ? '笔记' : 'Notes'}<textarea ref={editor} rows={7} maxLength={Math.max(10000, saved.length)} disabled={saving} value={draft}
        onChange={event => { onDraftChange({ text: event.target.value }); setMessage(''); setDiscard(false); }}/></label>
      <button className="btn btn-primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '保存笔记' : 'Save notes')}</button>
      {(message || draftState?.failed) && <p role="status">{message || (zh ? '保存失败；笔记草稿仍在此处，可复制备份或重试。' : 'Save failed; your draft remains here. Copy it for backup or retry.')}</p>}
      {discard && <div role="alert">
        <p>{zh ? '笔记有未保存的修改。确定放弃？' : 'Your notes have unsaved changes. Discard them?'}</p>
        <button ref={keepButton} className="btn" onClick={keepEditing}>{zh ? '继续编辑' : 'Keep editing'}</button>{' '}
        <button className="btn" onClick={onClose}>{zh ? '放弃未保存修改' : 'Discard unsaved changes'}</button>
      </div>}
    </section>
  </dialog>;
}
