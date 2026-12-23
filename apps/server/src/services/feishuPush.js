const { setTimeout: delay } = require('node:timers/promises');
const { getAppConfig } = require('../config/appConfig');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { isUserAllowed } = require('./userAccess');
const { getFeishuEmailSummary } = require('./feishuEmailSummary');

const TENANT_TOKEN_URL = 'https://accounts.feishu.cn/oauth/v3/token';
const MESSAGE_URL = 'https://open.feishu.cn/open-apis/im/v1/messages';
const INVALID_TOKEN = 99991663;
const MISSING_SCOPE = 99991672;
const SEND_INTERVAL_MS = 250;
const sendQueues = new Map();
const tokenCache = new Map();
const receivedAtFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function getFeishuReceiveIdType(receiveId) {
  if (/^ou_[a-zA-Z0-9_-]{1,125}$/.test(receiveId)) return 'open_id';
  if (/^oc_[a-zA-Z0-9_-]{1,125}$/.test(receiveId)) return 'chat_id';
  return null;
}

async function getFeishuPushConfig(userId) {
  const [rows] = await pool.query(
    `SELECT feishu_push_enabled, feishu_app_id, feishu_app_secret_encrypted, feishu_receive_id, feishu_summary_enabled
     FROM inbox_settings WHERE user_id = ?`,
    [userId]
  );
  return rows[0];
}

function getAppSecret(encrypted) {
  try {
    return decrypt(encrypted, 'gcm');
  } catch {
    throw new Error('无法读取飞书 App Secret，请重新保存');
  }
}

function buildFeishuCard(email, summary) {
  // 测试卡片打开收件箱，真实通知定位到对应邮件。
  const isTest = email.id == null;
  let url;
  try {
    url = new URL(getAppConfig().publicBaseUrl);
  } catch {
    throw new Error('请配置有效的邮局外部访问地址 PUBLIC_BASE_URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请配置有效的邮局外部访问地址 PUBLIC_BASE_URL');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/inbox';
  url.search = '';
  url.hash = '';
  if (!isTest) url.searchParams.set('id', email.id);

  const subject = (email.subject || '').replace(/\s+/g, ' ').trim() || '（无主题）';
  const sender = email.from_name && email.from_email
    ? `${email.from_name} <${email.from_email}>`
    : email.from_name || email.from_email || '未知';
  const receivedAt = email.received_at ? new Date(email.received_at) : null;
  const time = receivedAt && Number.isFinite(receivedAt.getTime())
    ? receivedAtFormatter.format(receivedAt)
    : '未知';

  const elements = [
    { tag: 'div', text: { tag: 'plain_text', content: '发件人：' + sender } },
    { tag: 'div', text: { tag: 'plain_text', content: '收件时间：' + time, text_color: 'grey' } }
  ];
  if (summary) {
    elements.push({ tag: 'div', text: { tag: 'plain_text', content: '摘要：' + summary } });
  }
  elements.push({
    tag: 'button',
    type: 'primary_filled',
    size: 'large',
    margin: '4px 0 0',
    text: { tag: 'plain_text', content: isTest ? '打开收件箱' : '查看邮件' },
    behaviors: [{ type: 'open_url', default_url: url.href }]
  });

  return {
    schema: '2.0',
    config: { width_mode: 'compact' },
    header: {
      template: 'blue',
      padding: '12px 16px',
      title: { tag: 'plain_text', content: subject },
      subtitle: { tag: 'plain_text', content: isTest ? '邮局测试推送' : '收到新邮件' }
    },
    body: {
      padding: '12px 16px',
      vertical_spacing: '8px',
      elements
    }
  };
}

async function postFeishu(url, payload, token) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (token) headers.Authorization = 'Bearer ' + token;
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new Error('无法连接飞书开放平台，请检查服务端网络');
  }
  const result = await response.json().catch(() => null);
  if (Number.isInteger(result?.code) && (response.ok || result.code !== 0)) return result;
  throw new Error(`飞书开放平台返回异常响应（HTTP ${response.status}）`);
}

async function getTenantToken(userId, config) {
  const { feishu_app_id: appId, feishu_app_secret_encrypted: encrypted } = config;
  const cached = tokenCache.get(userId);
  if (cached?.appId === appId && cached.encrypted === encrypted && cached.expiresAt > Date.now()) {
    return cached.token;
  }

  const result = await postFeishu(TENANT_TOKEN_URL, {
    grant_type: 'client_credentials',
    client_id: appId,
    client_secret: getAppSecret(encrypted)
  });
  if (result.code !== 0 || typeof result.access_token !== 'string' || !result.access_token) {
    throw new Error(`获取飞书应用凭证失败（错误码 ${result.code}），请检查 App ID、App Secret 和应用状态`);
  }
  const expiresAt = Date.now() + Math.max(0, (result.expires_in - 60) * 1000);
  tokenCache.set(userId, { appId, encrypted, expiresAt, token: result.access_token });
  return result.access_token;
}

async function postCard(userId, config, card, receiveIdType) {
  const url = MESSAGE_URL + '?receive_id_type=' + receiveIdType;
  const payload = {
    receive_id: config.feishu_receive_id,
    msg_type: 'interactive',
    content: JSON.stringify(card)
  };
  const cached = tokenCache.get(userId);
  const token = await getTenantToken(userId, config);
  let result = await postFeishu(url, payload, token);
  // 已缓存的凭证可能早于应用权限的发布。
  if (result.code === INVALID_TOKEN || (result.code === MISSING_SCOPE && cached?.token === token)) {
    if (tokenCache.get(userId)?.token === token) tokenCache.delete(userId);
    result = await postFeishu(url, payload, await getTenantToken(userId, config));
  }
  if (result.code === MISSING_SCOPE) {
    const violations = result.error?.permission_violations;
    const scopes = Array.isArray(violations)
      ? [...new Set(violations
        .map(item => item?.subject)
        .filter(scope => typeof scope === 'string' && /^[a-z][a-z0-9_.-]*(?::[a-z0-9_.-]+){1,4}$/.test(scope) && scope.length <= 100))]
        .slice(0, 4)
      : [];
    const required = scopes.join('、') || 'im:message:send_as_bot';
    throw new Error(`飞书应用缺少接口权限（错误码 ${MISSING_SCOPE}）。请在飞书开放平台的「权限管理」检查 ${required}，发布新版本后再测试。`);
  }
  if (result.code === 230006) {
    throw new Error('飞书应用的机器人能力未启用（错误码 230006）。请在飞书开发者后台添加机器人能力，发布新版本后再测试。');
  }
  if (result.code !== 0) {
    throw new Error(`飞书推送失败（错误码 ${result.code}），请检查应用发消息权限和接收目标`);
  }
}

function sendCard(userId, config, card) {
  const receiveIdType = getFeishuReceiveIdType(config?.feishu_receive_id);
  if (!config?.feishu_app_id || !config.feishu_app_secret_encrypted || !receiveIdType) {
    throw new Error('请先保存飞书 App ID、App Secret 和接收目标');
  }
  // 发给同一接收目标的通知和测试共享发送间隔。
  const key = config.feishu_receive_id;
  const previous = sendQueues.get(key) || Promise.resolve();
  const sending = previous.then(() => postCard(userId, config, card, receiveIdType));
  const cooldown = sending.catch(() => {}).then(() => delay(SEND_INTERVAL_MS));
  sendQueues.set(key, cooldown);
  cooldown.then(() => {
    if (sendQueues.get(key) === cooldown) sendQueues.delete(key);
  });
  return sending;
}

async function handleNewEmailsFeishuPush(userId, emailIds) {
  const config = await getFeishuPushConfig(userId);
  if (!config?.feishu_push_enabled || !config.feishu_app_secret_encrypted ||
      !config.feishu_app_id || !getFeishuReceiveIdType(config.feishu_receive_id) ||
      !await isUserAllowed(userId)) return;

  for (const emailId of emailIds) {
    // 批量推送期间允许停用或更换配置。
    const [rows] = await pool.query(
      `SELECT e.id, e.subject, e.from_email, e.from_name, e.received_at, s.feishu_summary_enabled,
              CASE WHEN s.feishu_summary_enabled = 1 THEN e.body_text END AS body_text,
              CASE WHEN s.feishu_summary_enabled = 1 THEN e.body_html END AS body_html
       FROM inbox_emails e JOIN inbox_settings s ON s.user_id = e.user_id
       WHERE e.user_id = ? AND e.id = ? AND s.feishu_push_enabled = 1
         AND s.feishu_app_id = ? AND s.feishu_app_secret_encrypted = ? AND s.feishu_receive_id = ?`,
      [userId, emailId, config.feishu_app_id, config.feishu_app_secret_encrypted, config.feishu_receive_id]
    );
    const email = rows[0];
    if (!email) continue;
    try {
      let summary = null;
      if (email.feishu_summary_enabled) {
        summary = await getFeishuEmailSummary(userId, email);
        // 等待模型期间可能关闭推送、更换接收目标或关闭摘要。
        const current = await getFeishuPushConfig(userId);
        if (!current?.feishu_push_enabled || current.feishu_app_id !== config.feishu_app_id ||
            current.feishu_app_secret_encrypted !== config.feishu_app_secret_encrypted ||
            current.feishu_receive_id !== config.feishu_receive_id || !await isUserAllowed(userId)) continue;
        if (!current.feishu_summary_enabled) summary = null;
      }
      await sendCard(userId, config, buildFeishuCard(email, summary));
    } catch (err) {
      console.error('飞书新邮件推送失败 (emailId=' + emailId + '):', err.message);
    }
  }
}

async function sendFeishuTestPush(userId, config) {
  try {
    const email = {
      subject: '这是一封模拟的新邮件',
      from_name: '个人邮局',
      received_at: new Date(),
      body_text: '项目例会改为线上进行，时间为周二上午十点。'
    };
    const summary = config?.feishu_summary_enabled ? await getFeishuEmailSummary(userId, email) : null;
    await sendCard(userId, config, buildFeishuCard(email, summary));
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

module.exports = {
  getFeishuPushConfig,
  getFeishuReceiveIdType,
  handleNewEmailsFeishuPush,
  sendFeishuTestPush
};
