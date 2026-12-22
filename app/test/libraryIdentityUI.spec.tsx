// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { InterviewLibraryPanel } from '../src/components/InterviewLibraryPanel';
import { I18nProvider } from '../src/i18n';

it.each(['zh','en'] as const)('blocks a corrupt question identity before any save or preparation (%s)', async lang => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('React',React);
  const prepareBankAnswer=vi.fn();
  vi.stubGlobal('mc',{prepareBankAnswer,llmCancel:vi.fn()});
  Object.defineProperty(window.HTMLDialogElement.prototype,'showModal',{configurable:true,value(){this.open=true;}});
  const host=document.createElement('div');document.body.append(host);
  const root=createRoot(host);
  const callbacks={onApply:vi.fn(),onSave:vi.fn(),onClose:vi.fn()};
  const question='Synthetic question\nsecond line';
  try {
    await act(async()=>root.render(<I18nProvider lang={lang}><InterviewLibraryPanel
      library={{resumeName:'',resumeText:'',resumeSource:'',questions:[question],
        answers:{[question]:{english:'Fictional answer',chinese:'虚构答案',materialKey:'fictional'}}}}
      current={{id:'A',name:'Fictional A',createdAt:1,turns:[]}} sessions={[]} hasLegacyFile={false} {...callbacks}/></I18nProvider>));
    const click=async(text:string)=>act(async()=>[...host.querySelectorAll('button')].find(b=>b.textContent===text)!.click());
    await click(lang==='zh'?'保存并用于本场':'Save and use for this session');
    const status=()=>host.querySelector('[role="status"]')?.textContent ?? '';
    expect(status()).toMatch(lang==='zh'?/题目原始标识异常/:/Unsafe question identity/);
    expect(callbacks.onApply).not.toHaveBeenCalled();
    expect(callbacks.onSave).not.toHaveBeenCalled();
    await click(lang==='zh'?'题库':'Questions');
    await click(lang==='zh'?'准备全部答案':'Prepare all answers');
    expect(status()).toMatch(lang==='zh'?/题目原始标识异常/:/Unsafe question identity/);
    expect(prepareBankAnswer).not.toHaveBeenCalled();
    expect(callbacks.onSave).not.toHaveBeenCalled();
    expect(callbacks.onApply).not.toHaveBeenCalled();
    await click(lang==='zh'?'关闭':'Close');
    expect(callbacks.onClose).toHaveBeenCalledTimes(1);
  } finally {
    await act(async()=>root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
