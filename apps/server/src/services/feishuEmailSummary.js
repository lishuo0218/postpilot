const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { assertPublicHttpUrl } = require('../utils/netGuard');
const { readAgentCompletion } = require('./agentCompletion');
const {
  prepareInboxSummary,
  summaryMessages,
  readOverviewPreview,
  parseInboxSummary
} = require('./inboxSummary');

const SUMMARY_TIMEOUT_MS = 30_000;

async function requestSummary(userId, email, signal, onOverview) {
  const [[config]] = await pool.query(
    'SELECT api_key_encrypted, encryption_iv, api_base_url, model FROM ai_configs WHERE user_id = ?',
    [userId]
  );
  if (!config) return null;
  signal.throwIfAborted();

  const input = prepareInboxSummary(email);
  if (!input.data.subject && !input.data.body) return null;

  const baseUrl = (config.api_base_url || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
  await assertPublicHttpUrl(baseUrl, 'AI API');
  signal.throwIfAborted();
  const response = await fetch(baseUrl + '/v1/chat/completions', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + decrypt(config.api_key_encrypted, config.encryption_iv)
    },
    body: JSON.stringify({
      model: config.model || 'deepseek-v4-flash',
      messages: summaryMessages(input),
      temperature: 0.2,
      max_tokens: 1536,
      stream: Boolean(onOverview)
    })
  });
  if (!response.ok) {
    await response.body?.cancel();
    console.error(`[FeishuSummary] AI API HTTP ${response.status} (userId=${userId})`);
    return null;
  }

  let content = '';
  let lastPreview = '';
  let previewDone = false;
  const message = await readAgentCompletion(response, onOverview ? async delta => {
    content += delta;
    if (previewDone) return;
    const preview = readOverviewPreview(content);
    if (!preview?.text) return;
    if (preview.complete) previewDone = true;
    if (preview.text !== lastPreview) {
      lastPreview = preview.text;
      await onOverview(preview.text);
    }
  } : undefined);
  if (typeof message?.content !== 'string' || message.tool_calls?.length) {
    console.error(`[FeishuSummary] AI 响应缺少文本内容 (userId=${userId})`);
    return lastPreview ? { overview: lastPreview, keyPoints: [], actions: [], deadlines: [], reply: null } : null;
  }

  try {
    return parseInboxSummary(message.content, input);
  } catch (err) {
    console.error(`[FeishuSummary] 摘要 JSON 解析失败 (userId=${userId}):`, err.name);
    return lastPreview ? { overview: lastPreview, keyPoints: [], actions: [], deadlines: [], reply: null } : null;
  }
}

async function getFeishuEmailSummary(userId, email, options = {}) {
  const onOverview = typeof options.onOverview === 'function' ? options.onOverview : null;
  const controller = new AbortController();
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      console.error(`[FeishuSummary] 摘要生成超时 (${SUMMARY_TIMEOUT_MS}ms, userId=${userId})`);
      resolve(null);
    }, SUMMARY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([requestSummary(userId, email, controller.signal, onOverview), timeout]);
  } catch (err) {
    // 只记录错误类型，避免泄露邮件正文或模型返回内容。
    console.error(`[FeishuSummary] 摘要请求异常 (userId=${userId}):`, err?.name || 'Error');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { getFeishuEmailSummary };
