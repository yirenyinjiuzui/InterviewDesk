import { describe, expect, it } from 'vitest';
import replay from '../tools/interview-replay.cjs';

const { loadPcm, sentenceEnd, inReadingArea, replayReport } = replay;
const sampleSha256 = '12c9067e16f7893941a4462ee4ba4d6ed511bfb741f0b254c23b1d9e4405add8';

function fixture(models = ['A']) {
  const session = { id: 's', turns: [], interviewTrace: [] };
  const frames = [];
  for (const [batchId, speechStartTs, speechEndTs] of [['b1', 4000, 8242], ['b2', 10392, 11876]]) {
    session.interviewTrace.push(
      { kind: 'final', continuous: true, speaker: 'them', at: speechEndTs + 100, pendingQuestionStartTs: speechStartTs, speechEndTs },
      { kind: 'trigger', source: 'auto', at: speechEndTs + 550, batchId, speechStartTs, speechEndTs },
    );
    for (const [i, modelName] of models.entries()) {
      const id = batchId + modelName;
      session.turns.push({ id, kind: 'continuous', batchId, modelName, status: 'done', text: 'Private answer.',
        requestStartedAt: speechEndTs + 551 + i, firstTokenMs: 14 });
      frames.push({ sessionId: 's', batchId, requestId: id, at: speechEndTs + 610 + i });
    }
  }
  session.interviewTrace.push({ kind: 'final', speaker: 'me', continuous: true, at: 6100, speechStartTs: 5696, speechEndTs: 6034 });
  return { mode: 'mock', sampleSha256, startedAt: 1000, session, frames, models };
}

describe('fixed two-channel replay', () => {
  it('checks the WAV digest before playing and rejects unlabelled or unrelated input', () => {
    expect(loadPcm().length).toBe(888032);
    expect(() => replayReport({ ...fixture(), sampleSha256: 'different' })).toThrow();
    expect(() => replayReport({ ...fixture(), mode: undefined })).toThrow();
  });

  it('joins by session, batch and request even when models finish out of order', () => {
    const run = fixture(['A', 'B']);
    run.frames.reverse();
    run.frames.unshift({ ...run.frames[3], sessionId: 'other', at: 9999 }, { ...run.frames[3], batchId: 'b2', at: 8888 });
    const report = replayReport(run);
    expect(report.ok).toBe(true);
    expect(report.mockMicVerified).toBe(true);
    expect(report.rows).toHaveLength(4);
    expect(report.rows[0]).toMatchObject({ model: 'A', speechEndMs: 7242, finalMs: 100, triggerMs: 550, requestMs: 551, firstTokenMs: 565, visibleSentenceMs: 610 });
    expect(report.rows[3]).toMatchObject({ model: 'B', speechEndMs: 10876, firstTokenMs: 566, visibleSentenceMs: 611 });
    expect(JSON.stringify(report)).not.toContain('Private answer');
  });

  it('rejects an extra continuous answer outside the two matched batches without exposing its content', () => {
    const run = fixture();
    run.session.turns.push({ ...run.session.turns[0], id: 'extra', batchId: 'b3', text: 'Private extra.' });
    const report = replayReport(run);
    expect(report).toMatchObject({ ok: false, unmatchedTurns: [{ batchId: 'b3', requestId: 'extra' }] });
    expect(JSON.stringify(report)).not.toContain('Private extra');
  });

  it('cannot score two model answers from the same request and visible frame', () => {
    const run = fixture(['A', 'B']);
    run.session.turns[1].id = run.session.turns[0].id;
    run.frames.splice(1, 1);
    const report = replayReport(run);
    expect(report.ok).toBe(false);
    expect(report.rows.map(row => row.status)).toEqual(['duplicate-request', 'duplicate-request', 'ok', 'ok']);
  });

  it('cannot reuse the same answer for both questions through a repeated batch ID', () => {
    const run = fixture();
    run.session.interviewTrace[1].batchId = 'b2';
    run.session.turns.shift();
    const report = replayReport(run);
    expect(report.ok).toBe(false);
    expect(report.rows[1].status).toBe('duplicate-request');
  });

  it.each(['missing', 'duplicate', 'wrong-offset', 'inactive', 'early'])('requires the fixed microphone final in mock mode (%s)', issue => {
    const run = fixture();
    const trace = run.session.interviewTrace;
    if (issue === 'missing') trace.pop();
    if (issue === 'duplicate') trace.push(trace.at(-1));
    if (issue === 'wrong-offset') trace.at(-1).speechEndTs++;
    if (issue === 'inactive') trace.at(-1).continuous = false;
    if (issue === 'early') trace.at(-1).at = 6000;
    expect(replayReport(run)).toMatchObject({ ok: false, mockMicVerified: false });
  });

  it('scores real captures separately using explicit batches and the original sample clock', () => {
    const run = fixture();
    run.session.interviewTrace[0].speechEndTs += 80;
    run.session.interviewTrace[1].speechEndTs += 80;
    expect(replayReport(run).ok).toBe(false);
    run.session.interviewTrace.pop(); // online microphone ASR may omit a brief acknowledgement
    const report = replayReport({ ...run, mode: 'online', batches: { main: 'b1', 'follow-up': 'b2' } });
    expect(report).toMatchObject({ mode: 'online', ok: true });
    expect(report.rows[0].finalMs).toBe(100);
  });

  it.each([
    ['missing-final', run => { run.session.interviewTrace[0].speaker = 'me'; }],
    ['missing-trigger', run => { run.session.interviewTrace[1].source = 'manual'; }],
    ['missing-answer', run => { run.session.turns.shift(); }],
    ['duplicate-trigger', run => { run.session.interviewTrace.push(run.session.interviewTrace[1]); }],
    ['cancelled', run => { run.session.turns[0].status = 'cancelled'; }],
    ['interrupted', run => { Object.assign(run.session.turns[0], { status: 'error', incomplete: true }); }],
    ['missing-sentence', run => { run.session.turns[0].text = 'Incomplete'; }],
    ['hidden', run => { run.frames.shift(); }],
    ['invalid-timing', run => { run.session.interviewTrace[1].at = 8341; }],
    ['invalid-timing', run => { run.session.interviewTrace[1].at = 8794; }],
    ['invalid-timing', run => { run.frames[0].at = 8241; }],
    ['invalid-timing', run => { delete run.session.turns[0].firstTokenMs; }],
  ])('keeps a failed question in the report (%s)', (status, edit) => {
    const run = fixture();
    edit(run);
    const { ok, rows } = replayReport(run);
    expect(ok).toBe(false);
    expect(rows[0].status).toBe(status);
    expect(rows.at(-1).status).toBe('ok');
  });

  it('requires a full sentence and every line within both viewport and scroll container', () => {
    expect(sentenceEnd('1. 先看 2.0...')).toBe(0);
    expect(sentenceEnd('完成了。下一步')).toBe(4);
    expect(sentenceEnd('It works. Next')).toBe(9);
    const box = { top: 10, bottom: 100, left: 0, right: 100 };
    const line = { top: 10, bottom: 30, left: 0, right: 70, width: 70, height: 20 };
    expect(inReadingArea([line], box, 100, 100)).toBe(true);
    expect(inReadingArea([{ ...line, top: 8 }, line], box, 100, 100)).toBe(false);
    expect(inReadingArea([line], box, 65, 100)).toBe(false);
    expect(inReadingArea([], box, 100, 100)).toBe(false);
  });
});
