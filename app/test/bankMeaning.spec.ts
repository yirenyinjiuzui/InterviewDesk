import { beforeEach, expect, it, vi } from 'vitest';
import { bankMaterialKey, matchBankAnswer } from '../shared/interviewBank';
import { semanticBankAnswer } from '../electron/llm/interviewBank';
import { interviewChat } from '../electron/llm/translate';
import type { InterviewLibrary } from '../shared/protocol';
import type { SettingsStore } from '../electron/settings';

vi.mock('../electron/llm/translate', () => ({ interviewChat: vi.fn() }));

const key = bankMaterialKey();
const answer = { english: 'This is a saved answer.', chinese: '这是一条提前保存的答案。', materialKey: key };
const library = (question: string): InterviewLibrary => ({
  resumeName: '', resumeText: '', resumeSource: '', questions: [question], answers: { [question]: answer },
});
const rows = (op: string) => `Which SQL rows satisfy a ${op} b?`;
const settings = { data: { llm: { answerLang: 'chinese' } } } as SettingsStore;
const semantic = (question: string, saved: string) => semanticBankAnswer(
  settings, library(saved), { question, requestId: 'fake-interview', mode: 'segment', recentTranscript: [] }, new AbortController().signal,
);
beforeEach(() => vi.mocked(interviewChat).mockReset().mockResolvedValue('{"match":1}'));

it.each([['!=', '='], ['=', '!='], ['<>', '='], ['<', '<='], ['>', '>='], ['<=', '>='], ['>', '<']])(
  'rejects SQL operator %s against saved %s in both reuse paths', async (asked, saved) => {
    const local = matchBankAnswer(rows(asked), library(rows(saved)), key);
    const remote = await semantic(rows(asked), rows(saved));
    expect({ localScore: local?.score, semanticAnswer: remote?.text, judgeCalls: vi.mocked(interviewChat).mock.calls.length })
      .toEqual({ localScore: undefined, semanticAnswer: undefined, judgeCalls: 0 });
  },
);

it.each([
  ['Could you explain why retries aren’t allowed?', 'Could you explain why retries are allowed?'],
  ['Does this transaction never retry after timeout?', 'Does this transaction retry after timeout?'],
  ['What does if (! ready) do?', 'What does if (ready) do?'],
  ['What does if (ready) do?', 'What does if (! ready) do?'],
  ['What does if (! (a && b)) do?', 'What does if ((a && b)) do?'],
  ['Explain TCPIP routing?', 'Explain TCP/IP routing?'],
  ['Explain C# memory management?', 'Explain C++ memory management?'],
  ['Where is the SQL row not excluded?', 'Where is the SQL row excluded?'],
])('does not offer incompatible terminology or polarity to the equivalence judge: %s', async (asked, saved) => {
  expect(matchBankAnswer(asked, library(saved), key)).toBeUndefined();
  expect(await semantic(asked, saved)).toBeUndefined();
  expect(interviewChat).not.toHaveBeenCalled();
});

it.each([
  ['What does if (! ready) do?', 'What does if (!ready) do?'],
  ['What does if (！ ( ready )) do?', 'What does if (!(ready)) do?'],
  [rows('!='), rows('！＝')], [rows('<>'), rows('!=')], [rows('<='), rows('≤')], [rows('>='), rows('≥')],
  ['Could you explain C++ memory management?', 'Explain Ｃ＋＋ memory management.'],
  ['Could you explain C# memory management?', 'Explain Ｃ＃ memory management.'],
  ['Explain TCP/IP routing?', 'Explain ＴＣＰ／ＩＰ routing.'],
  ['接下来，请问如何管理项目？', '如何管理项目？ / How do you manage a project?'],
])('reuses unambiguous exact aliases with equivalent spelling: %s', (asked, saved) => {
  expect(matchBankAnswer(asked, library(saved), key)?.score).toBe(1);
});

it('preserves the normal semantic paraphrase check for compatible questions', async () => {
  expect(await semantic('How would you describe C++ move semantics?', 'Explain C++ moves and their purpose.'))
    .toEqual({ question: 'Explain C++ moves and their purpose.', text: answer.chinese });
  expect(interviewChat).toHaveBeenCalledOnce();
});

it('skips a bare language label even when the other field is complete', () => {
  const question = 'Describe the report sections.';
  const bank = library(question);
  for (const empty of [{ english: 'English answer:' }, { chinese: '中文翻译：' }]) {
    bank.answers![question] = { ...answer, ...empty };
    expect(matchBankAnswer(question, bank, key)).toBeUndefined();
  }
});

it('keeps user-authored headings when a paraphrase uses a structured answer', async () => {
  const saved = 'Describe the report sections.';
  const bank = library(saved);
  const chinese = '我说明报告的各部分。\n备注：给出可复现的示例。\n结果：保留原始指标。';
  bank.answers![saved] = { ...answer, chinese };
  const result = await semanticBankAnswer(settings, bank,
    { question: 'How is the report organized?', requestId: 'fixture', mode: 'continuous', recentTranscript: [] },
    new AbortController().signal);
  expect(result?.text).toBe(chinese);
});

it('offers only compatible bilingual aliases to semantic matching', async () => {
  const saved = '筛选 a = b 的 SQL 行？ / What SQL rows satisfy a != b?';
  expect(await semantic('What SQL rows meet a != b?', saved)).toBeDefined();
  expect(vi.mocked(interviewChat).mock.calls[0][1][1].content)
    .not.toContain('筛选');
});

it.each([
  ['a < b', 'b < a'],
  ['not active and verified', 'active and not verified'],
  ['!(active && verified)', '(active && verified)'],
])('does not confuse moved operands, moved negation or unary negation: %s', async (asked, saved) => {
  const wrap = (condition: string) => `In our production reporting workflow, which of the available records will qualify for the final summary if the selection requires ${condition} during the transaction?`;
  expect({ local: matchBankAnswer(wrap(asked), library(wrap(saved)), key)?.score, remote: await semantic(wrap(asked), wrap(saved)) })
    .toEqual({ local: undefined, remote: undefined });
  expect(interviewChat).not.toHaveBeenCalled();
});
