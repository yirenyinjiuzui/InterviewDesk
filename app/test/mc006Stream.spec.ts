import { afterEach, expect, it, vi } from 'vitest';
import { chatStream } from '../electron/llm/adapter';

const cfg = { baseUrl: 'https://synthetic.invalid/v1', apiKey: 'never-sent', model: 'fiction' };
const delta = (content: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] }) + '\n\n';
const finish = (finish_reason: string) => 'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason }] });
const encoder = new TextEncoder();

function fixture(chunks: Uint8Array[], raises = false) {
  let index = 0;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else if (raises) controller.error(new Error('synthetic socket failure'));
      else controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } })));
}

afterEach(() => vi.unstubAllGlobals());

it('preserves the real streamed delta but never completes an unterminated answer', async () => {
  fixture([encoder.encode(delta('I would start by'))]);
  const onDelta = vi.fn();
  const request = chatStream(cfg, [], { onDelta });
  await expect(request).rejects.toMatchObject({ reason: 'eof', partialText: 'I would start by' });
  expect(onDelta).toHaveBeenCalledExactlyOnceWith('I would start by');
});

it.each(['stop', 'end_turn', 'STOP', 'eos', 'eos_token', 'stop_sequence'])('accepts an explicit %s ending, even without the final newline', async (reason) => {
  const bytes = encoder.encode(delta('紫色样例') + finish(reason));
  fixture(Array.from(bytes, (byte) => Uint8Array.of(byte)));
  const onDelta = vi.fn();
  await expect(chatStream(cfg, [], { onDelta })).resolves.toMatchObject({ text: '紫色样例' });
  expect(onDelta).toHaveBeenCalledExactlyOnceWith('紫色样例');
});

it('flushes a UTF-8 final data frame containing both the last text and its terminal reason', async () => {
  const event = 'data: ' + JSON.stringify({ choices: [{ delta: { content: '中文末尾' }, finish_reason: 'stop' }] });
  const bytes = encoder.encode(delta('开头') + event);
  fixture(Array.from(bytes, (byte) => Uint8Array.of(byte)));
  const onDelta = vi.fn();
  await expect(chatStream(cfg, [], { onDelta })).resolves.toMatchObject({ text: '开头中文末尾' });
  expect(onDelta.mock.calls.flat()).toEqual(['开头', '中文末尾']);
});

it('accepts [DONE] without a final newline', async () => {
  fixture([encoder.encode(delta('normal translation') + 'data: [DONE]')]);
  await expect(chatStream(cfg, [], { onDelta: vi.fn() })).resolves.toMatchObject({ text: 'normal translation' });
});

it.each([['length', 'length'], ['max_tokens', 'length'], ['content_filter', 'provider'], ['tool_calls', 'provider'], ['unrecognized', 'provider']])(
  'does not treat %s or its later [DONE] as a complete answer', async (value, reason) => {
    fixture([encoder.encode(delta('partial') + finish(value) + '\n\ndata: [DONE]\n\n')]);
    await expect(chatStream(cfg, [], { onDelta: vi.fn() })).rejects.toMatchObject({ reason, partialText: 'partial' });
  },
);

it.each(['data: [DONE]', finish('stop')])('rejects a broken data frame even before %s', async (end) => {
  const onDelta = vi.fn();
  fixture([encoder.encode(delta('first') + 'data: {"choices":[\n\n'), encoder.encode(delta('last') + end)]);
  await expect(chatStream(cfg, [], { onDelta })).rejects.toMatchObject({ reason: 'provider', partialText: 'first' });
  expect(onDelta).toHaveBeenCalledExactlyOnceWith('first');
});

it('allows SSE comments, empty events and keepalives between answer fragments', async () => {
  fixture([encoder.encode(delta('a') + ': ping\n\ndata:\n\ndata: ping\n\n' + delta('b') + 'data: [DONE]')]);
  await expect(chatStream(cfg, [], { onDelta: vi.fn() })).resolves.toMatchObject({ text: 'ab' });
});

it('keeps the data received before a network error and identifies the cause', async () => {
  fixture([encoder.encode(delta('received'))], true);
  await expect(chatStream(cfg, [], { onDelta: vi.fn() })).rejects.toMatchObject({ reason: 'network', partialText: 'received' });
});

it('keeps explicit user stop separate from transport failure', async () => {
  const ac = new AbortController();
  fixture([encoder.encode(delta('received')), encoder.encode(delta('ignore'))], true);
  const onDelta = vi.fn(() => ac.abort());
  await expect(chatStream(cfg, [], { onDelta }, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(onDelta).toHaveBeenCalledExactlyOnceWith('received');
});
