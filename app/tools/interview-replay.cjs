// npm run smoke:replay uses the existing isolated profile and loopback mocks.
// No system/microphone device is opened. The renderer receives the repository WAV.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const sha256 = '12c9067e16f7893941a4462ee4ba4d6ed511bfb741f0b254c23b1d9e4405add8';
const questions = [
  { question: 'main', startMs: 3000, speechEndMs: 7242 },
  { question: 'follow-up', startMs: 9392, speechEndMs: 10876 },
];
const micReply = { startMs: 4696, speechEndMs: 5034 };

function loadPcm() {
  const wav = readFileSync(path.resolve(__dirname, '../../modules/面试转录与持续答/持续答回放.wav'));
  assert.equal(createHash('sha256').update(wav).digest('hex'), sha256, 'replay timings require the original WAV');
  return wav.subarray(44); // exact fixture: interleaved 16-bit stereo PCM at 16 kHz
}

// End offset in the DOM text node. Ignore a bare ellipsis, decimal or list number.
function sentenceEnd(text) {
  const match = /[。！？!?]|\.(?=\s|$)/gu;
  for (const m of text.matchAll(match)) {
    const prefix = text.slice(0, m.index);
    if (m[0] === '.' && (prefix.endsWith('.') || /^\s*\d+$/.test(prefix))) continue;
    if (/[\p{L}\p{N}]/u.test(prefix)) return m.index + 1;
  }
  return 0;
}

function inReadingArea(rects, box, width, height) {
  const lines = [...rects].filter(r => r.width > 0 && r.height > 0);
  return lines.length > 0 && lines.every(r =>
    r.top >= Math.max(0, box.top) && r.bottom <= Math.min(height, box.bottom) &&
    r.left >= Math.max(0, box.left) && r.right <= Math.min(width, box.right));
}

// Runs only in the smoke renderer. Keep the first frame for each actual request,
// never the timestamp at which the driver later reads the saved session.
async function play(pcm, sessionId, sentenceEnd, inReadingArea) {
  const samples = new Int16Array(Uint8Array.from(atob(pcm), c => c.charCodeAt(0)).buffer);
  const frames = [];
  let frame;
  function observe() {
    const box = document.querySelector('.pane-answer .session');
    if (!document.hidden && box?.dataset.sessionId === sessionId) {
      for (const turn of box.querySelectorAll('.turn-continuous')) {
        const { batchId, requestId } = turn.dataset;
        if (!batchId || !requestId || frames.some(f => f.requestId === requestId && f.batchId === batchId)) continue;
        const body = turn.querySelector('.turn-body[data-answer="true"]');
        const node = body?.firstChild;
        if (node?.nodeType !== Node.TEXT_NODE) continue;
        const end = sentenceEnd(node.data);
        if (!end || !body.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, end);
        const rects = [...range.getClientRects()];
        if (inReadingArea(rects, box.getBoundingClientRect(), innerWidth, innerHeight) &&
            rects.every(r => body.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)))) {
          frames.push({ sessionId, batchId, requestId, at: Date.now() });
        }
      }
    }
    frame = requestAnimationFrame(observe);
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const startedAt = Date.now();
  frame = requestAnimationFrame(observe);
  try {
    for (let offset = 0; offset < samples.length; offset += 3200) {
      const n = Math.min(1600, (samples.length - offset) / 2);
      const captureTs = startedAt + (offset / 2 + n) / 16;
      await sleep(captureTs - Date.now());
      for (const [channel, speaker] of ['them', 'me'].entries()) {
        const data = new Float32Array(n);
        for (let i = 0; i < n; i++) data[i] = samples[offset + i * 2 + channel] / 32768;
        window.mc.sendPcm(data.buffer, captureTs, speaker, sessionId);
      }
    }
  } finally {
    window.mc.captureChannel('me', false, sessionId);
    window.mc.captureChannel('them', false, sessionId);
    await sleep(900); // flush the session's 400 ms debounced save after both channels close
    cancelAnimationFrame(frame);
  }
  const history = await window.mc.loadSessions();
  return { startedAt, frames, session: history.sessions.find(s => s.id === sessionId) };
}

function answerStatus(turn, final, duplicate, frame, row) {
  if (turn.incomplete) return 'interrupted';
  if (turn.status !== 'done') return turn.status;
  if (!final) return 'missing-final';
  if (duplicate) return 'duplicate-trigger';
  if (!sentenceEnd(turn.text)) return 'missing-sentence';
  if (!frame) return 'hidden';
  const times = [row.finalMs, row.triggerMs, row.requestMs, row.firstTokenMs, row.visibleSentenceMs];
  if (times.some((ms, i) => ms === null || (i > 0 && ms < times[i - 1]))) return 'invalid-timing';
  return 'ok';
}

// Anchor every interval to the known last voiced sample, including split questions.
// Online ASR boundaries can drift. For offline scoring of real runs the caller
// must identify the batch for each fixture question, never infer it by row order.
function replayReport({ mode, sampleSha256, startedAt, session, frames, models, batches }) {
  assert.ok(mode === 'mock' || mode === 'online');
  assert.equal(sampleSha256, sha256);
  assert.ok(Number.isFinite(startedAt) && session?.id && models.length);
  if (mode === 'online') assert.ok(batches && batches.main !== batches['follow-up']);
  const trace = session.interviewTrace ?? [];
  const triggers = trace.filter(e => e.kind === 'trigger' && e.source === 'auto');
  const micFinals = trace.filter(e => e.kind === 'final' && e.speaker === 'me');
  const mockMicVerified = mode === 'mock' ? micFinals.length === 1 && micFinals[0].continuous === true &&
    micFinals[0].speechStartTs === startedAt + micReply.startMs &&
    micFinals[0].speechEndTs === startedAt + micReply.speechEndMs &&
    Number.isFinite(micFinals[0].at) && micFinals[0].at >= micFinals[0].speechEndTs : undefined;
  const answers = session.turns.filter(t => t.kind === 'continuous');
  const matched = new Set();
  const requestIds = new Set();
  const duplicates = new Set();
  for (const t of answers) {
    if (requestIds.has(t.id)) duplicates.add(t.id);
    requestIds.add(t.id);
  }
  const rows = [];
  for (const { question, startMs, speechEndMs } of questions) {
    const origin = startedAt + speechEndMs;
    const elapsed = at => Number.isFinite(at) && at >= origin ? at - origin : null;
    const matches = triggers.filter(t => mode === 'online' ? t.batchId === batches[question] :
      t.speechStartTs === startedAt + startMs && t.speechEndTs === origin);
    const start = matches[0]?.speechStartTs ?? startedAt + startMs;
    const end = matches[0]?.speechEndTs ?? origin;
    const final = trace.find(e => e.kind === 'final' && e.speaker === 'them' && e.continuous &&
      e.pendingQuestionStartTs === start && e.speechEndTs === end);
    const base = { question, speechEndMs, finalMs: elapsed(final?.at) };
    if (!matches.length) rows.push({ ...base, status: final ? 'missing-trigger' : 'missing-final' });
    for (const trigger of matches) {
      const turns = answers.filter(t => t.batchId === trigger.batchId);
      const batch = { ...base, batchId: trigger.batchId, triggerMs: elapsed(trigger.at) };
      const missing = [...models];
      for (const t of turns) {
        if (matched.has(t) && matches.length === 1) duplicates.add(t.id);
        matched.add(t);
        const index = missing.indexOf(t.modelName);
        if (index >= 0) missing.splice(index, 1);
        const frame = frames.find(f => f.sessionId === session.id && f.batchId === trigger.batchId && f.requestId === t.id);
        const requestMs = elapsed(t.requestStartedAt);
        const firstTokenMs = Number.isFinite(t.firstTokenMs) && t.firstTokenMs >= 0 ? elapsed(t.requestStartedAt + t.firstTokenMs) : null;
        const visibleSentenceMs = elapsed(frame?.at);
        const row = { ...batch, requestId: t.id, model: t.modelName, slot: t.visionSlot,
          requestMs, firstTokenMs, visibleSentenceMs };
        const status = duplicates.has(t.id) ? 'duplicate-request' : answerStatus(t, final, matches.length > 1, frame, row);
        rows.push({ ...row, status: index < 0 && status === 'ok' ? 'unexpected-answer' : status });
      }
      for (const model of missing) rows.push({ ...batch, model, status: 'missing-answer' });
    }
  }
  // An extra answer with no matching trigger must not disappear from the report.
  const unmatchedTurns = answers.filter(t => !matched.has(t)).map(t => ({ batchId: t.batchId, requestId: t.id }));
  const ok = mockMicVerified !== false && !unmatchedTurns.length && triggers.length === questions.length &&
    rows.length === questions.length * models.length && rows.every(row => row.status === 'ok');
  return { mode, sampleSha256, sessionId: session.id, triggerCount: triggers.length, mockMicVerified, unmatchedTurns, rows, ok };
}

// Drive recognition by bytes actually received on each mock PCM socket. The
// first final and a live qualifier arrive together after the short mic reply.
async function runReplay({ ev, click, wait, recognitionTasks }) {
  const pcm = loadPcm();
  await wait(() => ev('window.mc.asrReplay().then(r => !!r.ready)'));
  const sessionId = await ev('document.querySelector(".session-select").value');
  await click('持续答');
  const cues = [
    [[5600, 3000, 4516, '介绍一下你的项目。'], [5600, 5466, 5600, '重点讲', false],
      [7300, 5466, 7242, '重点讲你负责的部分。'], [10900, 9392, 10876, '你怎么验证效果？']],
    [[5100, micReply.startMs, micReply.speechEndMs, '嗯。']],
  ];
  for (const [index, speaker] of ['them', 'me'].entries()) {
    await ev('window.mc.captureChannel(' + JSON.stringify(speaker) + ', true, ' + JSON.stringify(sessionId) + ')');
    const socket = await wait(() => recognitionTasks[index]);
    socket.on('message', (_, binary) => {
      while (binary && cues[index].length && socket.pcmBytes >= cues[index][0][0] * 32) {
        const [, begin_time, end_time, text, sentence_end = true] = cues[index].shift();
        const sentence = { text, sentence_end, begin_time, end_time };
        socket.send(JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence } } }));
      }
    });
  }
  const run = await ev('(' + play + ')("' + pcm.toString('base64') + '",' + JSON.stringify(sessionId) +
    ',' + sentenceEnd + ',' + inReadingArea + ')');
  const report = replayReport({ ...run, mode: 'mock', sampleSha256: sha256, models: ['active'] });
  report.audioComplete = recognitionTasks.length === 2 && recognitionTasks.every(s => s.pcmBytes === pcm.length / 2);
  report.ok &&= report.audioComplete;
  return report;
}

module.exports = { loadPcm, sentenceEnd, inReadingArea, replayReport, runReplay };
