import type { InterviewTraceEvent, StoredSession, StoredTurn } from '../../shared/protocol';

/** A repeated question can have different answers. Only sibling requests from
 * the same batch share a row, even when another batch completed in between. */
export function questionGroups(turns: StoredTurn[]): StoredTurn[][] {
  const groups: StoredTurn[][] = [];
  for (const turn of turns) {
    if ((turn.kind !== 'continuous' && turn.kind !== 'segment') || turn.rewriteOf ||
        typeof turn.label !== 'string' || !turn.label.trim()) continue;
    const group = typeof turn.batchId === 'string' && turn.batchId.trim() &&
      groups.find(([first]) => first.batchId === turn.batchId && first.kind === turn.kind && first.label === turn.label);
    if (group) group.push(turn);
    else groups.push([turn]);
  }
  return groups;
}

type Trigger = Extract<InterviewTraceEvent, { kind: 'trigger' }>;

/** No answer link is persisted. Show only adjacent microphone speech after a
 * uniquely identified system utterance, never a label-only or nearest match. */
export function followingSpeech(session: StoredSession, turn: StoredTurn): string[] {
  const { segments, interviewTrace } = session;
  if (!segments?.length || !Array.isArray(interviewTrace) ||
      typeof turn.batchId !== 'string' || !turn.batchId.trim()) return [];
  const triggers = interviewTrace.filter((e): e is Trigger => e?.kind === 'trigger' && e.batchId === turn.batchId);
  if (triggers.length !== 1 || triggers[0].source !== (turn.kind === 'continuous' ? 'auto' : 'manual')) return [];
  const { at, speechStartTs: start, speechEndTs: end } = triggers[0];
  if (segments.some(s => !Number.isFinite(s.startTs) || !Number.isFinite(s.endTs) ||
      s.startTs < 0 || s.endTs <= s.startTs)) return [];
  const sources = segments.filter(s => s.startTs === start && s.endTs === end);
  if (sources.length !== 1 || sources[0].speaker !== 'them' || sources[0].text !== turn.label) return [];

  // ASR finals may arrive out of order. A change of channel or the next
  // speaker (including an unknown legacy speaker) ends this window.
  const source = sources[0];
  if (!Number.isFinite(at) || at < source.endTs) return [];
  let until = Infinity;
  for (const e of interviewTrace) {
    if (e?.kind !== 'channel') continue;
    if (!Number.isFinite(e.at)) return [];
    if (e.at >= source.endTs) until = Math.min(until, e.at);
  }
  for (const s of segments) {
    if (s !== source && s.speaker !== 'me' && s.endTs > source.endTs) until = Math.min(until, s.startTs);
  }
  return segments.filter(s => s.speaker === 'me' && s.startTs >= source.endTs && s.endTs <= until && s.text.trim())
    .sort((a, b) => a.startTs - b.startTs)
    .map(s => s.text);
}
