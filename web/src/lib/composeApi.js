/**
 * 写邮件相关 API
 */

import { api, buildSsoLoginUrl } from './api';

/**
 * 获取 SMTP 配置列表
 * @returns {Promise<Array>} SMTP 配置数组
 */
export async function fetchSmtpConfigs() {
  const data = await api('/api/smtp');
  return data.configs || [];
}

/**
 * 获取邮件模板列表
 * @returns {Promise<Array>} 模板数组
 */
export async function fetchTemplates() {
  const data = await api('/api/templates');
  return data.templates || [];
}

/**
 * 获取单个模板详情
 * @param {number} id 模板 ID
 * @returns {Promise<Object>} 模板对象
 */
export async function fetchTemplate(id) {
  const data = await api(`/api/templates/${id}`);
  return data.template;
}

/**
 * 搜索联系人
 * @param {string} search 搜索关键词
 * @param {number} [groupId] 分组 ID
 * @returns {Promise<Array>} 联系人数组
 */
export async function searchContacts(search, groupId) {
  const params = new URLSearchParams();
  if (search) params.set('search', search);
  if (groupId) params.set('groupId', groupId);
  const data = await api('/api/contacts?' + params.toString());
  return data.contacts || [];
}

/**
 * 获取联系人分组
 * @returns {Promise<Array>} 分组数组
 */
export async function fetchContactGroups() {
  const data = await api('/api/contacts/groups');
  return data.groups || [];
}

/**
 * 获取所有联系人（不分页）
 * @param {number} [groupId] 分组 ID
 * @returns {Promise<Array>} 联系人数组
 */
export async function fetchAllContacts(groupId) {
  const params = new URLSearchParams();
  if (groupId) params.set('groupId', groupId);
  const data = await api('/api/contacts?' + params.toString());
  return data.contacts || [];
}

/**
 * 发送邮件
 * @param {Object} payload 邮件数据
 * @param {string} payload.smtpConfigId SMTP 配置 ID
 * @param {string} payload.to 收件人（逗号分隔）
 * @param {string} [payload.cc] 抄送
 * @param {string} [payload.bcc] 密送
 * @param {string} payload.subject 主题
 * @param {string} payload.body 正文
 * @param {boolean} payload.isHtml 是否 HTML
 * @param {Object} [payload.recipientNames] 收件人姓名映射
 * @param {File[]} [attachments] 附件数组
 * @returns {Promise<Object>} 响应
 */
export async function sendEmail(payload, attachments = []) {
  const formData = new FormData();
  formData.append('smtpConfigId', payload.smtpConfigId);
  formData.append('to', payload.to);
  if (payload.cc) formData.append('cc', payload.cc);
  if (payload.bcc) formData.append('bcc', payload.bcc);
  formData.append('subject', payload.subject);
  formData.append('body', payload.body);
  formData.append('isHtml', payload.isHtml ? 'true' : 'false');
  if (payload.recipientNames && Object.keys(payload.recipientNames).length > 0) {
    formData.append('recipientNames', JSON.stringify(payload.recipientNames));
  }
  attachments.forEach((file) => formData.append('attachments', file));

  return api('/api/email/send', { method: 'POST', body: formData });
}

/**
 * 定时发送邮件
 * @param {Object} payload 邮件数据（同 sendEmail）
 * @param {string} scheduledAt 定时发送时间（ISO 格式）
 * @param {File[]} [attachments] 附件数组
 * @returns {Promise<Object>} 响应
 */
export async function scheduleEmail(payload, scheduledAt, attachments = []) {
  const formData = new FormData();
  formData.append('smtpConfigId', payload.smtpConfigId);
  formData.append('to', payload.to);
  if (payload.cc) formData.append('cc', payload.cc);
  if (payload.bcc) formData.append('bcc', payload.bcc);
  formData.append('subject', payload.subject);
  formData.append('body', payload.body);
  formData.append('isHtml', payload.isHtml ? 'true' : 'false');
  formData.append('scheduledAt', scheduledAt);
  if (payload.recipientNames && Object.keys(payload.recipientNames).length > 0) {
    formData.append('recipientNames', JSON.stringify(payload.recipientNames));
  }
  attachments.forEach((file) => formData.append('attachments', file));

  return api('/api/email/schedule', { method: 'POST', body: formData });
}

/**
 * 对话结束后提取记忆写入知识库（自动学习）
 * 由前端在 AI 对话成功完成后调用，配合用户的知识库开关
 *
 * @param {Array} messages 本轮对话消息数组 [{ role, content }]
 * @returns {Promise<Object>} { added, updated }
 */
export async function extractMemory(messages) {
  return api('/api/ai/extract-memory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
}

/**
 * AI 聊天（SSE 流式）
 *
 * 后端事件格式：
 * - thinking: { content } - 思考内容增量
 * - content:  { content } - 结果内容增量
 * - result:   { type, thinking, parsed? } - 最终结构化结果（type: 'letter' | 'raw'）
 * - done:     {} - 流结束
 * - error:    { error } - 错误
 *
 * @param {Array} messages 消息数组 [{ role, content, files }]
 * @param {Object} [context] 邮件草稿上下文 { subject, recipients, cc, sender, body, template }
 * @param {Object} [options]
 * @param {boolean} [options.useKnowledge=true] 是否注入知识库
 * @param {Function} [options.onThinking] 思考增量回调 (chunk) => void
 * @param {Function} [options.onContent] 内容增量回调 (chunk) => void
 * @param {Function} [options.onResult] 最终结果回调 (result) => void
 * @param {AbortSignal} [options.signal] 中断信号
 * @returns {Promise<Object>} 最终结果
 */
export async function aiChatStream(messages, context = {}, options = {}) {
  const {
    useKnowledge = true,
    onReferences,
    onThinking,
    onContent,
    onResult,
    signal,
  } = options;

  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({ messages, context, useKnowledge }),
    signal,
  });

  if (res.status === 401) {
    // 复用 api.js 的 401 处理逻辑：跳转 SSO（走服务端发起入口，保证 state 落 cookie）
    sessionStorage.setItem('sso_redirect_count', '0');
    window.location.href = buildSsoLoginUrl();
    return new Promise(() => {});
  }

  if (!res.ok) {
    let message = 'AI 对话失败';
    try {
      const data = await res.json();
      message = data.error || message;
    } catch {}
    throw new Error(message);
  }

  if (!res.body) {
    throw new Error('浏览器不支持流式响应');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finalResult = null;

  // 解析 SSE 事件块
  function handleEvent(eventType, dataStr) {
    let data;
    try {
      data = JSON.parse(dataStr);
    } catch {
      return;
    }

    switch (eventType) {
      case 'references':
        if (onReferences && Array.isArray(data.references)) onReferences(data.references);
        break;
      case 'thinking':
        if (onThinking && data.content) onThinking(data.content);
        break;
      case 'content':
        if (onContent && data.content) onContent(data.content);
        break;
      case 'result':
        finalResult = data;
        if (onResult) onResult(data);
        break;
      case 'error':
        throw new Error(data.error || 'AI 对话出错');
      case 'done':
        // 流结束
        break;
      default:
        break;
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // SSE 事件以 \n\n 分隔
    let sepIdx;
    while ((sepIdx = buffer.indexOf('\n\n')) !== -1) {
      const rawEvent = buffer.slice(0, sepIdx);
      buffer = buffer.slice(sepIdx + 2);

      // 解析 event: 和 data: 行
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
      if (eventType && dataLines.length > 0) {
        handleEvent(eventType, dataLines.join('\n'));
      }
    }
  }

  // 处理 buffer 剩余内容
  if (buffer.trim()) {
    let eventType = '';
    const dataLines = [];
    const lines = buffer.split('\n');
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventType = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (eventType && dataLines.length > 0) {
      handleEvent(eventType, dataLines.join('\n'));
    }
  }

  return finalResult;
}

/**
 * AI 上传文件
 * @param {File} file 文件
 * @returns {Promise<Object>} 响应（含文件标识）
 */
export async function aiUploadFile(file) {
  const formData = new FormData();
  formData.append('file', file);
  return api('/api/ai/upload', { method: 'POST', body: formData });
}
