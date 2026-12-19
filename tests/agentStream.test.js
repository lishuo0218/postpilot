const test = require('node:test');
const assert = require('node:assert/strict');
const { readAgentCompletion } = require('../apps/server/src/services/agentCompletion');

function streamResponse(text) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}
function frame(delta, finish = null) {
  return 'data:' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] }) + '\r\n\r\n';
}

test('SSE handles byte-split Chinese, CRLF, comments and multiline data', async () => {
  const { readSse } = await import('../apps/shared/sse.mjs');
  const frames = [];
  for await (const value of readSse(streamResponse(': ping\r\nevent: delta\r\ndata: 中文\r\ndata: 第二行\r\n\r\ndata:尾帧').body)) frames.push(value);
  assert.deepEqual(frames, [
    { event: 'delta', data: '中文\n第二行' },
    { event: 'message', data: '尾帧' },
  ]);
});

test('assistant content is delivered before upstream finishes', async () => {
  let upstream;
  const response = new Response(new ReadableStream({ start(c) { upstream = c; } }), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
  let delivered;
  const firstDelta = new Promise(resolve => { delivered = resolve; });
  const result = readAgentCompletion(response, delivered);
  upstream.enqueue(new TextEncoder().encode(frame({ content: '你好' })));
  assert.equal(await firstDelta, '你好');
  upstream.enqueue(new TextEncoder().encode(frame({ content: '世界' }, 'stop') + 'data: [DONE]\n\n'));
  upstream.close();
  assert.equal((await result).content, '你好世界');
});

test('streamed tool arguments are assembled by index', async () => {
  const response = streamResponse(
    frame({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'search', arguments: '{"q":' } }] }) +
    frame({ tool_calls: [{ index: 0, function: { arguments: '"中文"}' } }] }, 'tool_calls') + 'data: [DONE]\n\n'
  );
  const message = await readAgentCompletion(response);
  assert.deepEqual(message.tool_calls, [{ id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"q":"中文"}' } }]);
});

test('truncation, malformed tool arguments and upstream errors reject', async () => {
  await assert.rejects(readAgentCompletion(streamResponse(frame({ content: '部分回答' }))), /中断/);
  await assert.rejects(readAgentCompletion(streamResponse(frame({ tool_calls: [{ index: 0, id: 'call', function: { name: 'search', arguments: '{' } }] }, 'tool_calls'))));
  await assert.rejects(readAgentCompletion(streamResponse('data: {"error":{"message":"配额不足"}}\n\n')), /配额不足/);
});

test('JSON providers remain compatible', async () => {
  const chunks = [];
  const message = await readAgentCompletion(Response.json({ choices: [{ message: { role: 'assistant', content: '回答' } }] }), text => chunks.push(text));
  assert.equal(message.content, '回答');
  assert.deepEqual(chunks, ['回答']);
});

test('stopping SSE iteration cancels the underlying reader', async () => {
  const { readSse } = await import('../apps/shared/sse.mjs');
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('data: first\n\n')); },
    cancel() { cancelled = true; },
  });
  for await (const frame of readSse(body)) { assert.equal(frame.data, 'first'); break; }
  assert.equal(cancelled, true);
});

test('frontend dispatches deltas, tools, final and reports incomplete streams', async (t) => {
  const fs = require('node:fs');
  const { pathToFileURL } = require('node:url');
  const path = require('node:path');
  const sharedUrl = pathToFileURL(path.resolve('apps/shared/sse.mjs')).href;
  const source = fs.readFileSync('apps/web/src/lib/agentApi.js', 'utf8')
    .replace("import { buildSsoLoginUrl } from './api';", "const buildSsoLoginUrl = () => '/login';")
    .replace("'../../../shared/sse.mjs'", JSON.stringify(sharedUrl));
  const { agentChatStream } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const event = (name, data) => `event: ${name}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
  const received = [];
  const final = { type: 'text', content: '你好', references: [] };
  t.mock.method(globalThis, 'fetch', async () => streamResponse(
    event('response_start', {}) + event('delta', { content: '你' }) +
    event('tool_start', { id: '1' }) + event('delta', { content: '好' }) +
    event('final', final) + event('done', {})
  ));
  const result = await agentChatStream([{ role: 'user', content: 'hi' }], {
    onResponseStart: () => received.push('start'),
    onDelta: text => received.push(text),
    onToolStart: data => received.push(data.id),
    onFinal: data => received.push(data.content),
  });
  assert.deepEqual(result, final);
  assert.deepEqual(received, ['start', '你', '1', '好', '你好']);
  const controller = new AbortController();
  let deltaCount = 0;
  globalThis.fetch = async () => streamResponse(event('delta', { content: '一' }) + event('delta', { content: '二' }));
  await assert.rejects(agentChatStream([], {
    signal: controller.signal,
    onDelta: () => { deltaCount++; controller.abort(); },
  }), { name: 'AbortError' });
  assert.equal(deltaCount, 1);
  globalThis.fetch = async () => streamResponse(event('delta', { content: '部分' }));
  await assert.rejects(agentChatStream([]), /中断/);
  globalThis.fetch = async () => streamResponse(event('error', { error: '上游断开' }));
  await assert.rejects(agentChatStream([]), /上游断开/);
});
