// Assemble streamed tool calls without executing any incomplete arguments.
async function readAgentCompletion(response, onDelta) {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const data = await response.json();
    if (data.error) throw new Error(data.error.message || 'AI 服务响应异常');
    const message = data.choices?.[0]?.message;
    if (message?.content && onDelta) await onDelta(message.content);
    return message;
  }
  const { readSse } = await import('../../../shared/sse.mjs');
  const message = { role: 'assistant', content: '' };
  const calls = [];
  let finished = false;
  for await (const frame of readSse(response.body)) {
    if (frame.data === '[DONE]') {
      finished = true;
      break;
    }
    const data = JSON.parse(frame.data);
    if (data.error) throw new Error(data.error.message || 'AI 服务响应异常');
    const choice = data.choices?.[0];
    if (!choice || (choice.index != null && choice.index !== 0)) continue;
    if (choice.finish_reason) finished = true;
    const delta = choice.delta || {};
    if (typeof delta.content === 'string' && delta.content) {
      message.content += delta.content;
      if (onDelta) await onDelta(delta.content);
    }
    for (const part of delta.tool_calls || []) {
      if (!Number.isInteger(part.index) || part.index < 0) throw new Error('无效的工具调用');
      const call = calls[part.index] ||= { id: '', type: 'function', function: { name: '', arguments: '' } };
      if (part.id) call.id += part.id;
      if (part.function?.name) call.function.name += part.function.name;
      if (part.function?.arguments) call.function.arguments += part.function.arguments;
    }
  }
  if (!finished) throw new Error('AI 回答中断，请重试');
  if (calls.length) {
    message.tool_calls = calls.filter(Boolean);
    for (const call of message.tool_calls) {
      if (!call.id || !call.function.name) throw new Error('工具调用不完整');
      JSON.parse(call.function.arguments);
    }
  }
  return message;
}
module.exports = { readAgentCompletion };
