/**
 * Agent 对话 API
 *
 * 对应后端路由：/api/ai/agent（SSE）
 * 事件：
 * - response_start: {}                         新一轮模型回复
 * - delta:       { content }                    正文增量
 * - progress:    { message }                     进度提示
 * - tool_start:  { id, name, label, arguments }  工具开始
 * - tool_result: { id, name, label, success, needsConfirmation, summary, description?, askUser? } 工具结束
 * - final:       { type, content, askUser? }   最终回复（type 为 'ask_user' 时 askUser 含结构化问题）
 * - done:        {}                              流结束
 * - error:       { error }                       错误
 */

import { buildSsoLoginUrl } from './api';
import { readSse } from '../../../shared/sse.mjs';

export function toolResultDescription({ description, summary }) {
  if (description) return description;
  try {
    const result = JSON.parse(summary);
    const message = result?.message || result?.error;
    return typeof message === 'string' ? message : '';
  } catch {
    return '';
  }
}

/**
 * 发起 Agent 对话
 * @param {Array} messages 消息数组 [{ role, content }]
 * @param {Object} [options]
 * @param {Function} [options.onProgress]
 * @param {Function} [options.onToolStart]
 * @param {Function} [options.onToolResult]
 * @param {Function} [options.onDelta]
 * @param {Function} [options.onResponseStart]
 * @param {Function} [options.onFinal]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<Object|null>} final 事件数据
 */
export async function agentChatStream(messages, options = {}) {
  const { onProgress, onToolStart, onToolResult, onFinal, onDelta, onResponseStart, signal } = options;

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
    } catch {}
    throw new Error(message);
  }

  if (!res.body) {
    throw new Error('浏览器不支持流式响应');
  }

  let finalResult = null;
  let completed = false;

  function handleEvent(eventType, data) {
    switch (eventType) {
      case 'response_start':
        onResponseStart?.();
        break;
      case 'delta':
        if (typeof data.content === 'string') onDelta?.(data.content);
        break;
      case 'done':
        completed = true;
        break;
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

  for await (const frame of readSse(res.body)) {
    signal?.throwIfAborted();
    handleEvent(frame.event, JSON.parse(frame.data));
    if (completed) break;
  }
  if (!completed || !finalResult) throw new Error('回答中断，请重试');
  return finalResult;
}
