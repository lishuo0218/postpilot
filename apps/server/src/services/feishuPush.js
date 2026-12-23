const { setTimeout: delay } = require('node:timers/promises');
const { getAppConfig } = require('../config/appConfig');
const { pool } = require('../config/database');
const { decrypt } = require('../utils/encryption');
const { isUserAllowed } = require('./userAccess');

const WEBHOOK_PATTERN = /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]{1,128}$/;
const SEND_INTERVAL_MS = 650;
const webhookQueues = new Map();
const receivedAtFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function isFeishuWebhookUrl(webhook) {
  return typeof webhook === 'string' && WEBHOOK_PATTERN.test(webhook) && !/\s/.test(webhook);
}

async function getFeishuPushConfig(userId) {
  const [rows] = await pool.query(
    'SELECT feishu_push_enabled, feishu_webhook_encrypted FROM inbox_settings WHERE user_id = ?',
    [userId]
  );
  return rows[0];
}

function readWebhook(config) {
  if (!config?.feishu_webhook_encrypted) throw new Error('请先保存飞书 Webhook 地址');
  try {
    const webhook = decrypt(config.feishu_webhook_encrypted, 'gcm');
    if (isFeishuWebhookUrl(webhook)) return webhook;
  } catch {
    // 不把凭据或底层解密错误写入日志。
  }
  throw new Error('无法读取飞书 Webhook 地址，请重新保存');
}

function buildFeishuCard(email) {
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

  const sender = email.from_name && email.from_email
    ? `${email.from_name} <${email.from_email}>`
    : email.from_name || email.from_email || '未知';
  const receivedAt = email.received_at ? new Date(email.received_at) : null;
  const time = receivedAt && Number.isFinite(receivedAt.getTime())
    ? receivedAtFormatter.format(receivedAt)
    : '未知';

  const elements = [
    '主题：' + (email.subject || '（无主题）'),
    '发件人：' + sender,
    '收件时间：' + time
  ].map(content => ({ tag: 'div', text: { tag: 'plain_text', content } }));
  elements.push({
    tag: 'button',
    type: 'primary',
    text: { tag: 'plain_text', content: isTest ? '打开收件箱' : '查看邮件' },
    behaviors: [{ type: 'open_url', default_url: url.href }]
  });

  return {
    msg_type: 'interactive',
    card: {
      schema: '2.0',
      header: {
        template: 'blue',
        title: { tag: 'plain_text', content: isTest ? '邮局测试推送' : '收到新邮件' }
      },
      body: { elements }
    }
  };
}

async function postCard(webhook, card) {
  let response;
  try {
    response = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(card),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new Error('无法连接飞书 Webhook，请检查服务端网络与 Webhook 地址');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`飞书 Webhook 返回 HTTP ${response.status}`);
  }

  const result = await response.json().catch(() => null);
  const code = result?.code ?? result?.StatusCode;
  if (code !== 0) {
    const detail = Number.isInteger(code) ? `（错误码 ${code}）` : '';
    throw new Error(`飞书未接收推送${detail}，请检查机器人安全设置和 Webhook 地址`);
  }
}

function sendCard(webhook, card) {
  // 同一 Webhook 的批量通知和测试共享发送间隔。
  const previous = webhookQueues.get(webhook) || Promise.resolve();
  const sending = previous.then(() => postCard(webhook, card));
  const cooldown = sending.catch(() => {}).then(() => delay(SEND_INTERVAL_MS));
  webhookQueues.set(webhook, cooldown);
  cooldown.then(() => {
    if (webhookQueues.get(webhook) === cooldown) webhookQueues.delete(webhook);
  });
  return sending;
}

async function handleNewEmailsFeishuPush(userId, emailIds) {
  const config = await getFeishuPushConfig(userId);
  if (!config?.feishu_push_enabled || !await isUserAllowed(userId)) return;
  const webhook = readWebhook(config);

  for (const emailId of emailIds) {
    // 批量推送期间允许停用或更换 Webhook。
    const [rows] = await pool.query(
      `SELECT e.id, e.subject, e.from_email, e.from_name, e.received_at
       FROM inbox_emails e JOIN inbox_settings s ON s.user_id = e.user_id
       WHERE e.user_id = ? AND e.id = ? AND s.feishu_push_enabled = 1
         AND s.feishu_webhook_encrypted = ?`,
      [userId, emailId, config.feishu_webhook_encrypted]
    );
    if (!rows.length) continue;
    try {
      await sendCard(webhook, buildFeishuCard(rows[0]));
    } catch (err) {
      console.error('飞书新邮件推送失败 (emailId=' + emailId + '):', err.message);
    }
  }
}

async function sendFeishuTestPush(config) {
  try {
    await sendCard(readWebhook(config), buildFeishuCard({
      subject: '这是一封模拟的新邮件',
      from_name: '个人邮局',
      received_at: new Date()
    }));
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

module.exports = {
  getFeishuPushConfig,
  handleNewEmailsFeishuPush,
  isFeishuWebhookUrl,
  sendFeishuTestPush
};
