import { useEffect, useRef, useState } from 'react';
import type { StoredSession } from '../../shared/protocol';
import { useT } from '../i18n';
import { followingSpeech, questionGroups } from './questionComparison';

/** Mounted by the stopped-session hub only. Render the selected question's
 * text on demand, never in the launcher, option labels or tooltips. */
export function ReviewQuestions({ session }: { session: StoredSession }) {
  const zh = useT().uiLang === 'zh';
  const title = zh ? '逐题对照' : 'Compare answers';
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState<number | null>(null);
  const groups = questionGroups(session.turns);
  const selected = index === null ? undefined : groups[index];
  const open = !!selected;
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  const close = () => { setIndex(null); queueMicrotask(() => trigger.current?.focus()); };
  if (!groups.length) return null;
  const speech = selected && followingSpeech(session, selected[0]);
  return <>
    <button ref={trigger} className="btn" style={{ marginTop: 10, width: '100%' }}
      aria-haspopup="dialog" onClick={() => setIndex(0)}>{title}</button>
    {selected && <dialog ref={dialog} className="material-dialog" aria-label={title}
      onCancel={e => { e.preventDefault(); close(); }}>
      <section className="settings library-panel">
        <div className="material-panel-head">
          <h2>{title}</h2>
          <select className="session-select" aria-label={zh ? '选择题号' : 'Choose question'}
            value={index ?? 0} onChange={e => setIndex(Number(e.target.value))}>
            {groups.map((_, i) => <option key={i} value={i}>{i + 1} / {groups.length}</option>)}
          </select>
          <button className="btn" onClick={close}>{zh ? '关闭' : 'Close'}</button>
        </div>
        <article style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
          <section className="bank-entry">
            <strong>{zh ? '原题（提问时的文本）' : 'Original question as submitted'}</strong>
            <p>{selected[0].label}</p>
          </section>
          <section className="bank-entry">
            <strong>{zh ? '本人实际发言（麦克风转录）' : 'My speech (microphone transcript)'}</strong>
            {speech?.length ? <>
              <p className="settings-hint">{zh ? '按时间显示题后紧接的发言，请核对。' : 'Check that the speech immediately following this question belongs here.'}</p>
              <p>{speech.join('\n')}</p>
            </> : <p>{zh ? '未关联，缺少可核对的题后转录。' : 'Unlinked. No verifiable transcript follows this question.'}</p>}
          </section>
          {selected.map((turn, i) => <section key={i} className="bank-entry">
            <strong>{turn.bankQuestion ? (zh ? '题库参考答案' : 'Question bank answer') : (zh ? 'AI 建议' : 'AI suggestion')}
              {' · '}{turn.modelName || (zh ? `回答 ${i + 1}` : `Response ${i + 1}`)}</strong>
            <p>{turn.status === 'done' && !turn.incomplete && turn.text?.trim()
              ? turn.text : (zh ? '暂无完整回答' : 'No complete answer available')}</p>
          </section>)}
        </article>
      </section>
    </dialog>}
  </>;
}
