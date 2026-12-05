/**
 * Agent 对话 API
 *
 * 对应后端路由：/api/ai/agent（SSE）
 * 事件：
 * - progress:    { message }                     进度提示
 * - tool_start:  { id, name, label, arguments }  工具开始
 * - tool_result: { id, name, label, success, needsConfirmation, summary, askUser? } 工具结束
 * - final:       { type, content, askUser? }   最终回复（type 为 'ask_user' 时 askUser 含结构化问题）
 * - done:        {}                              流结束
 * - error:       { error }                       错误
 */

import { buildSsoLoginUrl } from './api';

function parseEventBlock(rawEvent) {
  let eventType = '';
  const dataLines = [];
  const lines = rawEvent.split('\n');
  for (const line of lines) {
    if (line.startsWith('event:')) {
      eventType = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (!eventType || dataLines.length === 0) return null;
  try {
    return { eventType, data: JSON.parse(dataLines.join('\n')) };
  } catch (e) {
    return null;
  }
}

/**
 * 发起 Agent 对话
 * @param {Array} messages 消息数组 [{ role, content }]
 * @param {Object} [options]
 * @param {Function} [options.onProgress]
 * @param {Function} [options.onToolStart]
 * @param {Function} [options.onToolResult]
 * @param {Function} [options.onFinal]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<Object|null>} final 事件数据
 */
export async function agentChatStream(messages, options = {}) {
  const { onProgress, onToolStart, onToolResult, onFinal, signal } = options;

  const res = await fetch('/api/ai/agent', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({ messages }),
    signal,
  });

  if (res.status === 401) {
    sessionStorage.setItem('sso_redirect_count', '0');
    window.location.href = buildSsoLoginUrl();
    return new Promise(() => {});
  }

  if (!res.ok) {
    let message = 'Agent 对话失败';
    try {
      const data = await res.json();
      message = data.error || message;
    } catch (e) {}
    throw new Error(message);
  }

  if (!res.body) {
    throw new Error('浏览器不支持流式响应');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finalResult = null;

  function handleEvent(eventType, data) {
    switch (eventType) {
      case 'progress':
        if (onProgress && data.message) onProgress(data.message);
        break;
      case 'tool_start':
        if (onToolStart) onToolStart(data);
        break;
      case 'tool_result':
        if (onToolResult) onToolResult(data);
        break;
      case 'final':
        finalResult = data;
        if (onFinal) onFinal(data);
        break;
      case 'error':
        throw new Error(data.error || 'Agent 执行出错');
      default:
        break;
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    let sepIdx;
    while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
      const rawEvent = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);
      const parsed = parseEventBlock(rawEvent);
      if (parsed) handleEvent(parsed.eventType, parsed.data);
    }
  }

  if (buffer.trim()) {
    const parsed = parseEventBlock(buffer);
    if (parsed) handleEvent(parsed.eventType, parsed.data);
  }

  return finalResult;
}
