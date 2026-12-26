import { useEffect, useRef, useState } from 'react';
import type { InterviewBankAnswer, InterviewLibrary, InterviewLibraryUpdate, PersonalInfo, PersonalInfoCategory, StoredSession } from '../../shared/protocol';
import { LEGACY_GLOBAL_SOURCE, questionIdentityIssue } from '../../shared/interviewLibrary';
import { PERSONAL_INFO_CATEGORIES } from '../../shared/sessionMaterials';
import { answerForMaterial, bankMaterialKey, generalBankKey, validAnswerLanguages, parseBankAnswer, bankAnswerText, wouldTruncateSavedAnswer } from '../../shared/interviewBank';
import { technicalKnowledge } from '../../shared/technicalKnowledge';
import { useT } from '../i18n';
import { formatReviewTime } from './ReviewTranscriptExport';

export function InterviewLibraryPanel({ library, sessions, current, hasLegacyFile, onSave, onApply, onClose, onExplicitSaveChange }: {
  library: InterviewLibrary; sessions: StoredSession[]; current?: StoredSession | null; hasLegacyFile: boolean;
  onSave: (value: InterviewLibraryUpdate) => Promise<void>;
  onApply: (value: InterviewLibrary, personalInfo: PersonalInfo) => Promise<void>;
  onClose: () => void;
  onExplicitSaveChange?: (saving: boolean) => void;
}) {
  const t = useT(), zh = t.uiLang === 'zh';
  // Names alone are not unique: a saved session picker must make otherwise
  // identical interviews distinguishable without exposing material contents.
  const materialSourceLabel = (session: StoredSession, index: number) => {
    // Match history's creation day even when the operating system is elsewhere.
    const stamp = formatReviewTime(session.createdAt, zh, true);
    const date = stamp.endsWith('+08:00')
      ? stamp.replace('T', ' ').replace(/:\d{2}\.\d{3}\+08:00$/, '') + (zh ? '（北京时间）' : ' (UTC+08:00)')
      : stamp;
    return [`#${index + 1} ${session.name}`, session.jdName || (session.jdText ? (zh ? '已填写 JD' : 'JD provided') : (zh ? '无岗位资料' : 'No job material')), date].join(' · ');
  };
  // Session IDs in restored archives need not use the current generator.
  // Never let a valid ID select a synthetic legacy action instead of its row.
  const sourceValues = new Set(sessions.map(session => session.id));
  const legacyValue = (base: string) => {
    let value = base;
    while (sourceValues.has(value)) value += '-';
    sourceValues.add(value);
    return value;
  };
  const legacyResumeValue = legacyValue('legacy-global-resume');
  const legacyJdValue = legacyValue('legacy-default-jd');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const [tab, setTab] = useState('materials');
  const [questionsOnly, setQuestionsOnly] = useState(false);
  const [sessionResume] = useState(() => current ? {
    resumeName: current.resumeName ?? '', resumeText: current.resumeText ?? '',
    resumeSource: current.materialSources?.resume?.sessionName ?? '',
  } : library);
  const [draft, setDraft] = useState(() => ({ ...library, resumeName: sessionResume.resumeName,
    resumeText: sessionResume.resumeText, resumeSource: sessionResume.resumeSource, jdName: current?.jdName ?? '', jdText: current?.jdText ?? '', jdSource: current?.materialSources?.jd?.sessionName ?? '' }));
  const [info, setInfo] = useState<PersonalInfo>(() => structuredClone(current?.personalInfo ?? {}));
  const [questionText, setQuestionText] = useState(library.questions.join('\n'));
  const [search, setSearch] = useState('');
  const [questionFilter, setQuestionFilter] = useState<'all' | 'ready' | 'outdated' | 'pending'>('all');
  const [answers, setAnswers] = useState<Record<string, InterviewBankAnswer>>(library.answers ?? {});
  const manuallyEditedQuestions = useRef(new Map<string, string>());
  const preparing = useRef(false);
  const preparationId = useRef('');
  const checkpointingAnswer = useRef(false);
  useEffect(() => () => { preparing.current = false; if (preparationId.current) window.mc.llmCancel(preparationId.current); }, []);
  const materialKey = bankMaterialKey(draft.resumeText, draft.jdText, info);
  const generalKey = generalBankKey(draft.resumeText, info);
  const currentAnswer = (question: string, drafts = answers) => {
    // A manual draft occupies a single latest slot. Keep the saved latest
    // visible for other materials even when it is temporarily shadowed.
    const saved = library.answers && Object.hasOwn(library.answers, question) ? library.answers[question] : undefined;
    const history = library.answerHistory && Object.hasOwn(library.answerHistory, question) ? library.answerHistory[question] : [];
    return answerForMaterial({ answers: drafts,
      answerHistory: { [question]: [...(saved ? [saved] : []), ...history] } }, question, materialKey, generalKey);
  };
  const hasUnsavedManualAnswer = (question: string) => {
    if (!manuallyEditedQuestions.current.has(question) || !Object.hasOwn(answers, question)) return false;
    const edited = answers[question];
    const saved = answerForMaterial(library, question, edited.materialKey, manuallyEditedQuestions.current.get(question));
    return edited.english !== (saved?.english ?? '') || edited.chinese !== (saved?.chinese ?? '');
  };
  const hasOtherMaterialDraft = (question: string) =>
    hasUnsavedManualAnswer(question) && answers[question].materialKey !== materialKey;
  const otherDraftMessage = zh
    ? '此题有其他简历或岗位资料下的未保存答案。请先保存草稿，或切回原资料继续编辑。'
    : 'This question has an unsaved answer for other materials. Save the draft first, or return to those materials to keep editing.';
  const questions = [...new Set(questionText.split('\n').map((q) => q.trim()).filter(Boolean))];
  const entries = questions.map((question) => {
    const answer = currentAnswer(question);
    // A draft edit must never remove the textarea being edited. The status
    // filter reflects saved answers; explicit save/checkpoint updates library.
    const savedAnswer = currentAnswer(question, library.answers ?? {});
    const hasSavedAnswer = library.answers != null && Object.hasOwn(library.answers, question) && Boolean(library.answers[question]);
    const hasHistory = library.answerHistory != null && Object.hasOwn(library.answerHistory, question) && Boolean(library.answerHistory[question]?.length);
    const status = savedAnswer && validAnswerLanguages(savedAnswer.english, savedAnswer.chinese) ? 'ready'
      : hasSavedAnswer || hasHistory ? 'outdated' : 'pending';
    return { question, answer, status, practiceAnswer: status === 'ready' ? savedAnswer : undefined } as const;
  });
  const filterLabels = {
    all: zh ? '全部' : 'All', ready: zh ? '已准备' : 'Ready',
    outdated: zh ? '需重新准备' : 'Outdated', pending: zh ? '待准备' : 'Not ready',
  };
  // Normalize the manual search only; original question text and saved keys stay unchanged.
  const normalizeSearch = (text: string) => text.normalize('NFKC').toLowerCase();
  const needle = normalizeSearch(search.trim());
  const visibleEntries = entries.filter(({ question, status }) =>
    (questionFilter === 'all' || status === questionFilter) &&
    normalizeSearch(question).includes(needle));
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveInProgress = useRef(false);
  // Compare the editable material fields, not the library's saved questions
  // or checkpointed answers, which can change independently of this draft.
  const materialSignature = JSON.stringify([
    draft.resumeName, draft.resumeText, draft.resumeSource,
    draft.jdName, draft.jdText, draft.jdSource,
    ...((Object.keys(PERSONAL_INFO_CATEGORIES) as PersonalInfoCategory[])
      .map(key => [info[key]?.confirmed ?? '', info[key]?.pending ?? ''])),
  ]);
  const initialMaterialSignature = useRef(materialSignature);
  // Only manual answer edits can add unsaved work here. Preparation checkpoints
  // persist independently, and filter/practice state is not a draft.
  const questionDraftChanged = questionText !== library.questions.join('\n') ||
    [...manuallyEditedQuestions.current.keys()].some(hasUnsavedManualAnswer);
  const [confirmDraftDiscard, setConfirmDraftDiscard] = useState(false);
  const keepEditingButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const keepEditing = () => {
    setConfirmDraftDiscard(false);
    if (returnFocus.current?.isConnected) returnFocus.current.focus();
    else closeButton.current?.focus();
  };
  useEffect(() => { if (confirmDraftDiscard) keepEditingButton.current?.focus(); }, [confirmDraftDiscard]);
  const requestClose = () => {
    // An explicit save may still fail. Keep its editable draft and error
    // visible until both writes resolve, including native dialog cancellation.
    if (saveInProgress.current || confirmDraftDiscard) return;
    if (materialSignature !== initialMaterialSignature.current || questionDraftChanged) {
      const active = document.activeElement;
      returnFocus.current = active instanceof HTMLElement && dialog.current?.contains(active) ? active : closeButton.current;
      setConfirmDraftDiscard(true);
      return;
    }
    onClose();
  };
  const [message, setMessage] = useState('');
  const materialRevision = useRef({ resume: 0, jd: 0 });
  const editMaterial = (slot: 'resume' | 'jd', fields: Partial<typeof draft>) => {
    materialRevision.current[slot]++;
    setDraft(old => ({ ...old, ...fields }));
  };
  const importFile = async (slot: 'resume' | 'jd' | 'legacy') => {
    const target = slot === 'jd' ? 'jd' : 'resume';
    const revision = ++materialRevision.current[target];
    try {
      const result = await window.mc.pickKnowledge(slot);
      if (!result || materialRevision.current[target] !== revision) return;
      if (!result.text.trim()) { setMessage(zh ? '文件没有可读取的文字，请换用文本文件。' : 'No readable text in this file.'); return; }
      setDraft((old) => slot !== 'jd' ? { ...old, resumeName: result.name, resumeText: result.text, resumeSource: result.name }
        : { ...old, jdName: result.name, jdText: result.text, jdSource: result.name });
      // Clear a stale import message only after readable material was imported.
      setMessage('');
    } catch (e) {
      if (materialRevision.current[target] === revision) setMessage((e as Error).message);
    }
  };
  const checkLibraryIdentity = () => {
    if (!questionIdentityIssue(library.questions)) return true;
    setMessage(zh ? '题目原始标识异常，已拒绝保存或准备。请先备份并核对题库，以保留历史答案。'
      : 'Unsafe question identity; saving and preparation are blocked. Back up and review the library to preserve answer history.');
    return false;
  };
  const save = async () => {
    if (saveInProgress.current || !checkLibraryIdentity()) return;
    saveInProgress.current = true;
    setConfirmDraftDiscard(false);
    onExplicitSaveChange?.(true);
    setSaving(true);
    // Saving confirms the displayed draft, not a file still being parsed.
    materialRevision.current.resume++;
    materialRevision.current.jd++;
    setBusy(true); setMessage(zh ? '正在保存面试资料，请稍候。' : 'Saving interview materials. Please wait.');
    let stage: 'validation' | 'session' | 'library' = 'validation';
    try {
      const savedAnswers = { ...answers };
      for (const question of questions) {
        // A question title is user text, not an implicit dictionary property.
        const answer = Object.hasOwn(answers, question) ? answers[question] : undefined;
        const original = library.answers && Object.hasOwn(library.answers, question) ? library.answers[question] : undefined;
        // Check before onApply writes the session: a failed bank edit must not
        // accidentally save the accompanying material changes either.
        if (answer && wouldTruncateSavedAnswer(library, question, answer)) {
          throw new Error(zh ? '已保存答案需要完整英文和中文。请补齐缺少的语言后重试，原答案已保留：' + question
            : 'Complete both English and Chinese before replacing this saved answer. The original was kept: ' + question);
        }
        if (answer?.english.trim() && answer.chinese.trim() && (answer.english !== original?.english || answer.chinese !== original?.chinese)) {
          // The manual editor already separates the two languages. Running its
          // content through the generated-answer splitter can discard literal
          // headings such as "Notes:" or "Chinese translation:" without warning.
          if (manuallyEditedQuestions.current.has(question)) {
            const english = answer.english.trim(), chinese = answer.chinese.trim();
            // A bare language heading is not an answer. Ignore a leading
            // label for validation only, never remove it from stored text.
            const englishBody = english.replace(/^\s*[*#【]*(?:英文答案|English answer|Answer in English)\s*[:：】][*\s]*/i, '');
            const chineseBody = chinese.replace(/^\s*[*#【]*(?:中文翻译|中文译文|Chinese translation)\s*[:：】][*\s]*/i, '');
            if (!validAnswerLanguages(englishBody, chineseBody)) {
              throw new Error(zh ? '请在英文答案和中文翻译中分别填写对应语言后重试。'
                : 'Enter the corresponding language in each answer field and retry.');
            }
            savedAnswers[question] = { ...answer, english, chinese };
          } else {
            savedAnswers[question] = parseBankAnswer(bankAnswerText(answer, 'english'), answer.materialKey);
          }
        }
      }
      const value = { ...draft, questions, answers: savedAnswers };
      const publishResume = draft.resumeText !== sessionResume.resumeText || draft.resumeName !== sessionResume.resumeName
        || (library.resumeSource === LEGACY_GLOBAL_SOURCE && draft.resumeSource === 'knowledge.md');
      stage = 'session';
      await onApply(value, info);
      const bank = { questions, answers: savedAnswers };
      stage = 'library';
      await onSave(publishResume ? { ...library, ...bank,
        resumeName: draft.resumeName, resumeText: draft.resumeText, resumeSource: draft.resumeSource,
      } : bank);
      onClose();
    }
    catch (e) {
      // The current session archive and the question bank/default resume
      // are independent writes. Do not imply that a successful first write
      // was rolled back, or that an unconfirmed second write succeeded.
      const detail = e instanceof Error ? e.message : String(e);
      if (stage === 'session') {
        setMessage((zh ? '本场资料未确认保存，尚未保存题库或默认简历。草稿仍保留，请解决问题后重试。'
          : 'Session materials save was not confirmed; question bank and default resume were not saved. Your draft is kept; resolve the issue and retry.') + ' ' + detail);
      } else if (stage === 'library') {
        setMessage((zh ? '本场资料已保存，但题库或默认简历未确认保存。草稿仍保留，请解决问题后重试。'
          : 'Session materials were saved, but question bank or default resume save was not confirmed. Your draft is kept; resolve the issue and retry.') + ' ' + detail);
      } else setMessage(detail);
    }
    finally { saveInProgress.current = false; onExplicitSaveChange?.(false); setSaving(false); setBusy(false); }
  };
  const editAnswer = (question: string, field: 'english' | 'chinese', text: string) => {
    if (hasOtherMaterialDraft(question)) { setMessage(otherDraftMessage); return; }
    manuallyEditedQuestions.current.set(question, generalKey);
    setAnswers((old) => ({ ...old,
      [question]: { english: currentAnswer(question, old)?.english ?? '', chinese: currentAnswer(question, old)?.chinese ?? '', [field]: text, materialKey } }));
  };
  const preparationWouldReplaceDraft = entries.some(({ question, answer }) =>
    hasOtherMaterialDraft(question) && (!answer || !validAnswerLanguages(answer.english, answer.chinese)));
  const prepareAll = async () => {
    if (preparationWouldReplaceDraft) { setMessage(otherDraftMessage); return; }
    if (!checkLibraryIdentity()) return;
    preparing.current = true; setBusy(true); setMessage('');
    const next = { ...answers };
    let completed = 0;
    try {
      for (const question of questions) {
        if (!preparing.current) break;
        const prepared = currentAnswer(question, next);
        if (!prepared || !validAnswerLanguages(prepared.english, prepared.chinese)) {
          preparationId.current = `prepare-${Date.now()}-${completed}`;
          setMessage(zh ? `正在准备 ${completed + 1} / ${questions.length}` : `Preparing ${completed + 1} / ${questions.length}`);
          const answer = await window.mc.prepareBankAnswer({ requestId: preparationId.current, question,
            resume: draft.resumeText, jd: draft.jdText, personalInfo: info });
          preparationId.current = '';
          if (!preparing.current) break;
          // A resolved answer is not yet durable. A stop during this write
          // prevents further questions, but must wait for the write result.
          checkpointingAnswer.current = true;
          await onSave({ mode: 'prepare', questions: [question], answers: { [question]: answer } });
          checkpointingAnswer.current = false;
          next[question] = answer;
          setAnswers({ ...next });
          if (!preparing.current) setMessage(zh ? '已停止，已成功保存的答案保留。' : 'Stopped. Successfully saved answers are kept.');
        }
        completed++;
      }
      if (preparing.current) setMessage(zh ? `已准备 ${completed} 道答案。可展开核对，点击“保存并用于本场”后自动匹配。` : `Prepared ${completed} answers. Review, then save and use for this session.`);
    } catch (e) {
      if (checkpointingAnswer.current) {
        setMessage((zh ? '保存已完成答案失败：' : 'Could not save completed answer: ') + (e as Error).message);
      } else if (preparing.current) setMessage((e as Error).message);
    }
    finally { preparing.current = false; checkpointingAnswer.current = false; preparationId.current = ''; setBusy(false); }
  };
  const stopPreparation = () => {
    if (!preparing.current) return;
    preparing.current = false;
    if (preparationId.current) window.mc.llmCancel(preparationId.current);
    setMessage(checkpointingAnswer.current
      ? (zh ? '已请求停止，等待当前答案的保存结果。' : 'Stop requested. Waiting for the current answer to finish saving.')
      : (zh ? '已停止，已成功保存的答案保留。' : 'Stopped. Successfully saved answers are kept.'));
  };
  const useSession = (s: StoredSession) => {
    const resumeText = s.resumeText ?? s.kbText ?? '';
    const jdText = s.jdText ?? '';
    const hasResume = !!resumeText.trim();
    const hasJd = !!jdText.trim();
    if (!hasResume && !hasJd) {
      setMessage(zh ? '该会话没有可导入的简历或 JD，草稿未改动。' : 'This session has no resume or job description to import. The draft is unchanged.');
      return;
    }
    if (hasResume) materialRevision.current.resume++;
    if (hasJd) materialRevision.current.jd++;
    setDraft(old => ({
      ...old,
      ...(hasResume ? { resumeName: s.resumeName ?? s.kbName ?? '', resumeText, resumeSource: s.name } : {}),
      ...(hasJd ? { jdName: s.jdName ?? '', jdText, jdSource: s.name } : {}),
    }));
    setMessage(hasResume && hasJd
      ? (zh ? '简历和 JD 已导入草稿。' : 'Resume and job description imported into the draft.')
      : hasResume
        ? (zh ? '已导入简历，原 JD 保留。' : 'Resume imported. The existing job description was kept.')
        : (zh ? '已导入 JD，原简历保留。' : 'Job description imported. The existing resume was kept.'));
  };
  return <dialog ref={dialog} className="material-dialog" aria-label={zh ? '面试资料' : 'Interview materials'} onCancel={(e) => { e.preventDefault(); requestClose(); }}>
    <section className="settings library-panel">
      <div className="material-panel-head"><h2>{zh ? '面试资料' : 'Interview materials'}</h2><button className="btn btn-sm" ref={closeButton} disabled={saving} onClick={requestClose}>{zh ? '关闭' : 'Close'}</button></div>
      {confirmDraftDiscard && <div className="material-help">
        <p role="alert">{zh ? '此窗口有尚未保存的更改。关闭将放弃所有尚未保存的资料及题库草稿。' : 'This panel has unsaved changes. Closing discards all unsaved material and question-bank drafts.'}</p>
        <div className="library-actions">
          <button type="button" className="btn btn-sm" ref={keepEditingButton} onClick={keepEditing}>{zh ? '继续编辑' : 'Keep editing'}</button>
          <button type="button" className="btn btn-sm" disabled={saving} onClick={() => { if (!saveInProgress.current) onClose(); }}>{zh ? '放弃未保存更改' : 'Discard unsaved changes'}</button>
        </div>
      </div>}
      <div className="material-tabs">{[['materials', zh ? '简历与岗位' : 'Resume & job'], ['questions', zh ? '题库' : 'Questions']].map(([id, label]) => <button key={id} className={`btn btn-sm ${tab === id ? 'btn-on' : ''}`} onClick={() => { setTab(id); setQuestionsOnly(false); }}>{label}</button>)}</div>
      <fieldset disabled={busy} className="library-material-fields" hidden={tab !== 'materials'}>
        <p className="settings-hint">{zh ? '简历可用于本场和以后的新面试。岗位 JD 仅用于本场，新建面试时可粘贴或导入新的 JD。' : 'The resume applies to this and future interviews. Paste or import a separate job description for each session.'}</p>
        {current && <p className="settings-hint">{zh ? '本场：' : 'This session: '}{current.resumeName || (zh ? '无简历' : 'No resume')} · {current.jdName || (current.jdText ? (zh ? '已填写本场 JD' : 'Session JD provided') : (zh ? '无岗位资料' : 'No job material'))}</p>}
        <details className="material-help"><summary>{zh ? '从已有会话导入' : 'Import from a saved session'}</summary>
          <p className="settings-hint">{zh ? '只替换所选会话中有正文的资料；未提供的一项保留当前草稿。保存前可继续编辑。' : 'Only materials with text in the selected session replace draft fields. You can edit the draft before saving.'}</p>
          <select className="session-select" aria-label={zh ? '从已有会话导入' : 'Import saved materials'} value="" onChange={(e) => {
            const source = e.target.value;
            if (source === legacyResumeValue) void importFile('legacy');
            else if (source === legacyJdValue) editMaterial('jd', { jdName: library.jdName ?? '', jdText: library.jdText ?? '', jdSource: library.jdSource ?? '' });
            else { const session = sessions.find((s) => s.id === source); if (session) useSession(session); }
          }}>
            <option value="">{zh ? '选择会话' : 'Select session'}</option>
            {(hasLegacyFile || library.resumeSource === LEGACY_GLOBAL_SOURCE) && <option value={legacyResumeValue}>{zh ? '导入旧版全局资料（简历）' : 'Import previous global resume'}</option>}
            {library.jdText && <option value={legacyJdValue}>{zh ? '导入旧版默认 JD' : 'Import previous default JD'}</option>}
            {sessions.map((s, index) => <option key={s.id} value={s.id}>{materialSourceLabel(s, index)}</option>)}
          </select>
        </details>
        <div className="library-actions"><strong>{zh ? '简历' : 'Resume'}</strong><button className="btn btn-sm" onClick={() => void importFile('resume')}>{zh ? '导入简历' : 'Import resume'}</button></div>
        <input data-library="name" aria-label={zh ? '简历名称' : 'Resume name'} placeholder={zh ? '简历名称' : 'Resume name'} value={draft.resumeName} onChange={(e) => editMaterial('resume', { resumeName: e.target.value })} />
        <textarea rows={4} data-library="resume" aria-label={zh ? '简历内容' : 'Resume text'} value={draft.resumeText} onChange={(e) => editMaterial('resume', { resumeText: e.target.value, resumeSource: zh ? '手动编辑' : 'Manual entry' })} />
        <div className="library-actions"><strong>{zh ? '岗位 JD' : 'Job description'}</strong><button className="btn btn-sm" onClick={() => void importFile('jd')}>{zh ? '导入 JD' : 'Import JD'}</button></div>
        <input data-library="jd-name" aria-label={zh ? '岗位资料名称' : 'Job material name'} placeholder={zh ? '岗位资料名称' : 'Job material name'} value={draft.jdName ?? ''} onChange={(e) => editMaterial('jd', { jdName: e.target.value })} />
        <textarea rows={4} data-library="jd" aria-label={zh ? '岗位 JD 内容' : 'Job description text'} value={draft.jdText ?? ''} onChange={(e) => editMaterial('jd', { jdText: e.target.value, jdSource: zh ? '手动编辑' : 'Manual entry' })} />
        {current && <details className="session-supplement personal-info">
          <summary>{zh ? '本场补充信息（可选）' : 'Session details (optional)'}</summary>
          <p className="settings-hint">{zh ? '补充到岗安排或纠正简历中的旧信息，仅用于本场。待确认内容不会当作事实。' : 'Add availability or correct outdated resume details for this session. Pending items are not treated as facts.'}</p>
          {(Object.keys(PERSONAL_INFO_CATEGORIES) as PersonalInfoCategory[]).map((key) => <details className="personal-category" key={key}>
            <summary>{PERSONAL_INFO_CATEGORIES[key][zh ? 0 : 1]}<span>{info[key]?.pending.trim() ? (zh ? '待确认' : 'Pending') : info[key]?.confirmed.trim() ? (zh ? '已填写' : 'Filled') : (zh ? '未填写' : 'Empty')}</span></summary>
            {(['confirmed', 'pending'] as const).map((field) => <label key={field}>{field === 'confirmed' ? (zh ? '已确认' : 'Confirmed') : (zh ? '待确认' : 'Pending')}<textarea rows={2} data-fact={key + '-' + field} value={info[key]?.[field] ?? ''} onChange={(e) => setInfo((old) => ({ ...old, [key]: { confirmed: old[key]?.confirmed ?? '', pending: old[key]?.pending ?? '', [field]: e.target.value } }))} /></label>)}
          </details>)}
        </details>}
      </fieldset>
      <div hidden={tab !== 'questions'}>
        {!questionsOnly && <>
        <p className="settings-hint">{zh ? '所有已保存问答自动参与匹配，无需选用。开启持续答后，命中题库直接显示答案；未命中则生成新答案。' : 'All saved answers are matched automatically. Enable continuous answers to reuse matches; other questions generate normally.'}</p>
        <p className="settings-hint">{zh ? '内置专业知识自动参考。可在面试前准备个人答案；更换 JD 后，标记为“需重新准备”的答案可重新准备。' : 'Technical references are used automatically. Optionally prepare personal answers before the interview and refresh outdated ones after changing the JD.'}</p>
        <div className="library-actions"><button className="btn btn-sm" disabled={busy || !questions.length || preparationWouldReplaceDraft} onClick={() => void prepareAll()}>{zh ? '准备全部答案' : 'Prepare all answers'}</button>{busy && !saving && preparing.current && <button className="btn btn-sm" onClick={stopPreparation}>{zh ? '停止准备' : 'Stop preparation'}</button>}</div>
        {preparationWouldReplaceDraft && <p role="status" className="settings-hint">{otherDraftMessage}</p>}
        </>}
        <div className="library-actions">
          <button type="button" className="btn btn-sm" aria-pressed={questionsOnly} disabled={busy}
            onClick={() => setQuestionsOnly((value) => !value)}>{zh ? '只看题目' : 'Questions only'}</button>
          {questionsOnly && <span className="settings-hint">{zh ? '练习视图：默认隐藏答案。练完可查看对应的已保存答案；不会自动保存或调用模型。' : 'Practice view: answers start hidden. Reveal a matching saved answer after practising. Nothing is saved or generated here.'}</span>}
        </div>
        <input data-library="search" placeholder={zh ? '搜索题目' : 'Search questions'} value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="library-actions">
          <label>{zh ? '已保存的准备状态' : 'Saved preparation status'} <select data-library="question-filter" aria-label={zh ? '已保存的准备状态' : 'Saved preparation status'} value={questionFilter} onChange={(e) => setQuestionFilter(e.target.value as typeof questionFilter)}>
            {(Object.keys(filterLabels) as (keyof typeof filterLabels)[]).map((status) => <option key={status} value={status}>
              {filterLabels[status]} ({status === 'all' ? entries.length : entries.filter((entry) => entry.status === status).length})
            </option>)}
          </select></label>
          <span aria-live="polite">{zh ? `符合筛选：${visibleEntries.length} / ${entries.length} 道题` : `Matching questions: ${visibleEntries.length} / ${entries.length}`}</span>
        </div>

        {questionsOnly ? (
          <PracticeQuestions key={JSON.stringify([search, questionFilter])} entries={visibleEntries} zh={zh}/>
        ) : <>
        <details className="material-help"><summary>{zh ? '内置专业知识' : 'Built-in technical reference'} ({technicalKnowledge.length})</summary>
          {technicalKnowledge.filter((entry) => normalizeSearch([entry.title, entry.note, ...entry.terms].join(' ')).includes(needle)).map((entry) =>
            <p key={entry.title}><strong>{entry.title}</strong><br />{entry.note}</p>)}
        </details>
        <div className="library-questions">{visibleEntries.length === 0 && <p className="settings-hint">{zh ? '没有符合条件的题目。' : 'No matching questions.'}</p>}{visibleEntries.map(({ question, answer, status }) => {
          return <details className="bank-entry" key={question}>
          <summary>{question}<span>{filterLabels[status]}</span></summary>
          {hasOtherMaterialDraft(question) && <p role="status" className="settings-hint">{otherDraftMessage}</p>}
          <label>{zh ? '英文答案' : 'English answer'}<textarea rows={4} data-bank-english={question} readOnly={hasOtherMaterialDraft(question)} disabled={busy} value={answer?.english ?? ''} onChange={(e) => editAnswer(question, 'english', e.target.value)} /></label>
          <label>{zh ? '中文翻译' : 'Chinese translation'}<textarea rows={4} data-bank-chinese={question} readOnly={hasOtherMaterialDraft(question)} disabled={busy} value={answer?.chinese ?? ''} onChange={(e) => editAnswer(question, 'chinese', e.target.value)} /></label>
        </details>; })}</div>
        <details className="material-help"><summary>{zh ? '编辑题目（每行一道，中英文或等价问法可用 / 分隔）' : 'Edit questions (one per line; separate equivalent aliases with /)'}</summary><textarea disabled={busy} rows={6} data-library="questions" aria-label={zh ? '题库内容' : 'Question bank'} value={questionText} onChange={(e) => setQuestionText(e.target.value)} /></details>
        </>}
      </div>
      {!questionsOnly && <>
        {message && <div role="status" className="conn-hint">{message}</div>}
        <div className="settings-actions"><button className="btn btn-primary" disabled={busy} onClick={() => void save()}>{zh ? '保存并用于本场' : 'Save and use for this session'}</button></div>
      </>}
    </section>
  </dialog>;
}


// Read-only offline practice. An edited draft or another role's previous answer
// must not replace the explicitly selected, matching saved answer.
function PracticeQuestions({ entries, zh }: {
  entries: readonly { question: string; practiceAnswer?: InterviewBankAnswer }[];
  zh: boolean;
}) {
  const [revealed, setRevealed] = useState<{ question: string; answer: InterviewBankAnswer } | null>(null);
  const [drawnQuestion, setDrawnQuestion] = useState<string | null>(null);
  const drawButton = useRef<HTMLButtonElement>(null);
  const drawn = entries.find(({ question }) => question === drawnQuestion);
  if (!entries.length) return <p className="settings-hint">{zh ? '没有符合条件的题目。' : 'No matching questions.'}</p>;
  const draw = () => {
    const pool = drawn && entries.length > 1 ? entries.filter((entry) => entry !== drawn) : entries;
    setRevealed(null);
    setDrawnQuestion(pool[Math.floor(Math.random() * pool.length)].question);
  };
  const returnToList = () => {
    setRevealed(null);
    setDrawnQuestion(null);
    drawButton.current?.focus();
  };
  const drawLabel = !drawn ? (zh ? '随机抽一题' : 'Draw a random question')
    : entries.length > 1 ? (zh ? '随机换一题' : 'Draw a different question') : (zh ? '重练这道题' : 'Practise this question again');
  return <>
    <div className="library-actions">
      <button ref={drawButton} type="button" className="btn btn-sm" onClick={draw}>{drawLabel}</button>
      {drawn && <button type="button" className="btn btn-sm" onClick={returnToList}>{zh ? '返回题目列表' : 'Back to question list'}</button>}
    </div>
    <span className="practice-draw-announcement" role="status">{drawn ? (zh ? '抽到题目：' : 'Selected question: ') + drawn.question : ''}</span>
    <ol className="library-practice-questions" aria-label={zh ? '练习题目' : 'Practice questions'}>
    {(drawn ? [drawn] : entries).map(({ question, practiceAnswer }) => {
      const open = revealed?.question === question && revealed.answer === practiceAnswer;
      const label = open ? (zh ? '收起已保存答案' : 'Hide saved answer') : (zh ? '查看已保存答案' : 'Show saved answer');
      return <li className="bank-entry" key={question}>
        <span className="practice-question">{question}</span>
        {practiceAnswer && <>
          <div><button type="button" className="btn btn-sm" aria-label={`${label}: ${question}`} aria-expanded={open}
            onClick={() => setRevealed(open ? null : { question, answer: practiceAnswer })}>{label}</button></div>
          {open && <div>
            <strong>{zh ? '英文答案' : 'English answer'}</strong>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{practiceAnswer.english}</p>
            <strong>{zh ? '中文翻译' : 'Chinese translation'}</strong>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{practiceAnswer.chinese}</p>
          </div>}
        </>}
      </li>;
    })}
    </ol>
  </>;
}
