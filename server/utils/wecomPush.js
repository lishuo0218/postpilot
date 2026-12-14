const https = require('https');
const crypto = require('crypto');
const { pool } = require('../config/database');
const { encrypt, decrypt } = require('./encryption');

// 消息签名密钥：与 JWT 密钥分离（未配置 SIGN_SECRET 时回退 JWT_SECRET，兼容存量部署），
// 启动时强校验，禁止弱默认回退（env 缺失时拒绝启动而非静默降级）
const { getSignSecret } = require('./signSecret');
const SIGN_SECRET = getSignSecret();

// 重试间隔（分钟）：5分钟、15分钟、30分钟
const RETRY_INTERVALS_MINUTES = [5, 15, 30];
const MAX_RETRIES = RETRY_INTERVALS_MINUTES.length;

// 重试调度器定时器
let retryTimerId = null;
const RETRY_CHECK_INTERVAL_MS = 60 * 1000; // 每分钟检查一次

// access_token 按企业 ID 和应用 Secret 隔离。
const tokenCache = new Map();

// 企业微信 API 基础地址
const WECOM_API_BASE = 'qyapi.weixin.qq.com';
const WECOM_MESSAGE_MODES = Object.freeze({ PERSONAL: 'personal', ENTERPRISE: 'enterprise' });
const WECOM_CONTENT_BYTE_LIMIT = 2048;
const TEXT_CARD_TITLE_BYTES = 128;
const TEXT_CARD_URL_BYTES = 2048;

/**
 * 获取用户的企业微信推送设置
 */
async function getWecomPushSettings(userId) {
  const [rows] = await pool.query(
    'SELECT wecom_push_enabled, wecom_corp_id, wecom_agent_id, wecom_corp_secret_encrypted, wecom_encryption_iv, wecom_to_user, wecom_message_mode FROM inbox_settings WHERE user_id = ?',
    [userId]
  );
  if (rows.length === 0) {
    return {
      wecom_push_enabled: 0,
      wecom_corp_id: null,
      wecom_agent_id: null,
      wecom_to_user: null,
      wecom_message_mode: WECOM_MESSAGE_MODES.PERSONAL,
      has_secret: false
    };
  }
  const r = rows[0];
  return {
    wecom_push_enabled: r.wecom_push_enabled === 1,
    wecom_corp_id: r.wecom_corp_id || null,
    wecom_agent_id: r.wecom_agent_id || null,
    wecom_to_user: r.wecom_to_user || null,
    wecom_message_mode: r.wecom_message_mode || WECOM_MESSAGE_MODES.PERSONAL,
    has_secret: !!(r.wecom_corp_secret_encrypted && r.wecom_encryption_iv)
  };
}

/**
 * 获取解密后的 corp_secret
 */
async function getDecryptedCorpSecret(userId) {
  const [rows] = await pool.query(
    'SELECT wecom_corp_secret_encrypted, wecom_encryption_iv FROM inbox_settings WHERE user_id = ?',
    [userId]
  );
  if (rows.length === 0 || !rows[0].wecom_corp_secret_encrypted || !rows[0].wecom_encryption_iv) {
    return null;
  }
  try {
    return decrypt(rows[0].wecom_corp_secret_encrypted, rows[0].wecom_encryption_iv);
  } catch (err) {
    console.error('解密 corp_secret 失败:', err.message);
    return null;
  }
}

function getTokenCacheKey(corpId, corpSecret) {
  return crypto.createHash('sha256').update(JSON.stringify([corpId, corpSecret])).digest('hex');
}

/**
 * 获取企业微信 access_token（带缓存）
 * @param {string} corpId - 企业ID
 * @param {string} corpSecret - 应用Secret
 * @returns {Promise<string|null>}
 */
async function getAccessToken(corpId, corpSecret) {
  const cacheKey = getTokenCacheKey(corpId, corpSecret);
  const cached = tokenCache.get(cacheKey);
  const now = Date.now();
  // 提前 5 分钟过期，避免边界问题
  if (cached && cached.expireAt - now > 5 * 60 * 1000) {
    return cached.token;
  }

  const path = `/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`;
  const resp = await httpsGet(WECOM_API_BASE, path);
  if (!resp || resp.errcode !== 0) {
    console.error('获取企业微信 access_token 失败:', resp ? resp.errmsg : '无响应');
    return null;
  }

  tokenCache.set(cacheKey, {
    token: resp.access_token,
    expireAt: now + resp.expires_in * 1000
  });
  return resp.access_token;
}

/**
 * 发送企业微信应用消息
 * @param {object} params - { corpId, corpSecret, agentId, toUser, msgtype?, content }
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function sendWecomMessage(params) {
  const { corpId, corpSecret, agentId, toUser, msgtype = 'text', content } = params;
  if (!corpId || !corpSecret || !agentId) {
    return { success: false, error: '企业微信配置不完整' };
  }

  let messageContent;
  switch (msgtype) {
    case 'text':
      messageContent = { content };
      break;
    case 'markdown':
      messageContent = { content: truncateUtf8(content, WECOM_CONTENT_BYTE_LIMIT, '…') };
      break;
    case 'textcard':
      messageContent = content;
      break;
    default:
      return { success: false, error: '不支持的企业微信消息格式' };
  }

  const accessToken = await getAccessToken(corpId, corpSecret);
  if (!accessToken) {
    return { success: false, error: '获取 access_token 失败' };
  }

  const message = {
    touser: toUser || '@all',
    msgtype,
    agentid: parseInt(agentId, 10),
    [msgtype]: messageContent
  };

  const path = `/cgi-bin/message/send?access_token=${encodeURIComponent(accessToken)}`;
  const resp = await httpsPostJson(WECOM_API_BASE, path, message);

  if (!resp) {
    return { success: false, error: '企业微信接口无响应' };
  }
  if (resp.errcode !== 0) {
    if (resp.errcode === 40014 || resp.errcode === 42001) {
      const cacheKey = getTokenCacheKey(corpId, corpSecret);
      if (tokenCache.get(cacheKey)?.token === accessToken) {
        tokenCache.delete(cacheKey);
      }
    }
    if (resp.errcode === 301002) {
      return {
        success: false,
        error: '企业微信拒绝访问指定应用（301002）。请确认应用 Agent ID 和应用 Secret 来自同一个企业微信自建应用，保存后再测试。'
      };
    }
    return { success: false, error: resp.errmsg || ('errcode=' + resp.errcode) };
  }

  return { success: true };
}

function getEmailNotificationSender(email) {
  return email.from_name
    ? email.from_name + ' <' + (email.from_email || '') + '>'
    : (email.from_email || '未知');
}

/** 构建兼容微信插件的纯文本通知。 */
function buildEmailNotificationContent(email, userId, viewUrl = userId && email.id ? generateEmailViewUrl(email.id, userId) : null) {
  const subject = email.subject || '(无主题)';
  const fromStr = getEmailNotificationSender(email);
  const dateStr = email.received_at ? formatDateTime(new Date(email.received_at)) : '';

  let content = '【收到新邮件】\n\n';
  content += '主题：' + subject + '\n';
  content += '发件人：' + fromStr + '\n';
  if (dateStr) {
    content += '时间：' + dateStr + '\n';
  }

  // 追加查看原邮件链接
  if (viewUrl) {
    content += '\n\n查看原邮件：' + viewUrl;
  }
  return content;
}

function truncateUtf8(text, maxBytes, suffix = '') {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;

  let remaining = maxBytes - Buffer.byteLength(suffix, 'utf8');
  let end = 0;
  for (const character of text) {
    remaining -= Buffer.byteLength(character, 'utf8');
    if (remaining < 0) break;
    end += character.length;
  }
  return text.slice(0, end) + suffix;
}

function escapeCardText(text, maxBytes) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const escaped = text.replace(/\s+/g, ' ').trim().replace(/[&<>"']/g, (character) => entities[character]);
  if (Buffer.byteLength(escaped, 'utf8') <= maxBytes) return escaped;

  // 截断后去掉不完整的 HTML 实体，避免卡片显示残缺的转义文本。
  return truncateUtf8(escaped, maxBytes - Buffer.byteLength('…')).replace(/&[^;]*$/, '') + '…';
}

function isTextCardUrl(url) {
  if (!url || Buffer.byteLength(url) > TEXT_CARD_URL_BYTES) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

function buildEmailNotificationMessage(email, userId, mode) {
  if (mode !== WECOM_MESSAGE_MODES.ENTERPRISE) {
    return { content: buildEmailNotificationContent(email, userId) };
  }

  const viewUrl = userId && email.id ? generateEmailViewUrl(email.id, userId) : null;
  if (!isTextCardUrl(viewUrl)) {
    const text = buildEmailNotificationContent(email, userId, null);
    return { content: truncateUtf8(text, WECOM_CONTENT_BYTE_LIMIT, '…') };
  }

  const subject = (email.subject || '(无主题)').replace(/\s+/g, ' ').trim() || '(无主题)';
  const senderName = (email.from_name || '').trim();
  const senderAddress = (email.from_email || '').trim();
  const sender = senderName && senderAddress
    ? senderName + '（' + senderAddress + '）'
    : senderName || senderAddress || '未知';
  let details = '发件人：' + escapeCardText(sender, 160);
  if (email.received_at) {
    details += '<br>时间：' + formatDateTime(new Date(email.received_at));
  }

  return {
    msgtype: 'textcard',
    content: {
      title: truncateUtf8('新邮件｜' + subject, TEXT_CARD_TITLE_BYTES, '…'),
      description: details,
      url: viewUrl,
      btntxt: '查看邮件'
    }
  };
}

/**
 * 生成邮件查看链接（带 HMAC 签名，7 天有效期）
 * @param {number} emailId - 邮件ID
 * @param {number} userId - 用户ID
 * @returns {string|null} 完整 URL
 */
function generateEmailViewUrl(emailId, userId) {
  const baseUrl = process.env.TRACKING_BASE_URL || '';
  if (!baseUrl) {
    console.error('未配置 TRACKING_BASE_URL 环境变量，无法生成查看链接');
    return null;
  }
  const sign = generateEmailViewSign(emailId, userId);
  return baseUrl + '/email-view?id=' + emailId + '&sign=' + encodeURIComponent(sign);
}

/**
 * 生成邮件查看链接的签名
 * 签名内容：emailId|userId|expireTimestamp
 * 使用 HMAC-SHA256，密钥为 JWT_SECRET
 * @param {number} emailId - 邮件ID
 * @param {number} userId - 用户ID
 * @returns {string} 签名串（格式：expire.hex）
 */
function generateEmailViewSign(emailId, userId) {
  const expire = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 天
  const payload = emailId + '|' + userId + '|' + expire;
  const secret = SIGN_SECRET;
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload);
  return expire + '.' + hmac.digest('hex');
}

/**
 * 对单封收件箱邮件执行企业微信推送
 * @param {number} userId - 用户ID
 * @param {number} inboxEmailId - inbox_emails 表的记录ID
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function pushInboxEmail(userId, inboxEmailId) {
  // 获取邮件详情
  const [emails] = await pool.query(
    'SELECT id, subject, from_email, from_name, received_at, wecom_push_status FROM inbox_emails WHERE id = ? AND user_id = ?',
    [inboxEmailId, userId]
  );
  if (emails.length === 0) {
    return { success: false, error: '邮件不存在' };
  }
  const email = emails[0];

  // 已推送成功则跳过
  if (email.wecom_push_status === 1) {
    return { success: true, skipped: true };
  }

  // 获取推送配置
  const settings = await getWecomPushSettings(userId);
  if (!settings.wecom_push_enabled) {
    return { success: false, error: '未开启企业微信推送' };
  }
  if (!settings.wecom_corp_id || !settings.wecom_agent_id || !settings.has_secret) {
    return { success: false, error: '企业微信配置不完整' };
  }

  const corpSecret = await getDecryptedCorpSecret(userId);
  if (!corpSecret) {
    return { success: false, error: '解密 corp_secret 失败' };
  }

  const result = await sendWecomMessage({
    corpId: settings.wecom_corp_id,
    corpSecret: corpSecret,
    agentId: settings.wecom_agent_id,
    toUser: settings.wecom_to_user,
    ...buildEmailNotificationMessage(email, userId, settings.wecom_message_mode)
  });

  if (result.success) {
    // 标记邮件为已推送
    await pool.query(
      'UPDATE inbox_emails SET wecom_push_status = 1 WHERE id = ? AND user_id = ?',
      [inboxEmailId, userId]
    );
    return { success: true };
  }

  return { success: false, error: result.error };
}

/**
 * 处理新邮件的企业微信推送（在收件箱同步拉取到新邮件后调用）
 * @param {number} userId - 用户ID
 * @param {number[]} inboxEmailIds - 新拉取的 inbox_emails 记录ID列表
 */
async function handleNewEmailsPush(userId, inboxEmailIds) {
  if (!inboxEmailIds || inboxEmailIds.length === 0) return;

  try {
    const settings = await getWecomPushSettings(userId);
    if (!settings.wecom_push_enabled) {
      return;
    }

    for (const emailId of inboxEmailIds) {
      try {
        const result = await pushInboxEmail(userId, emailId);
        if (!result.success && !result.skipped) {
          // 推送失败，加入重试队列
          await enqueuePushRetry(userId, emailId, result.error);
        }
      } catch (err) {
        console.error('处理邮件推送失败 (emailId=' + emailId + '):', err.message);
        await enqueuePushRetry(userId, emailId, err.message);
      }
    }
  } catch (err) {
    console.error('处理新邮件企业微信推送失败:', err.message);
  }
}

/**
 * 将失败的推送任务加入重试队列
 */
async function enqueuePushRetry(userId, inboxEmailId, errorMsg) {
  try {
    const nextRetryAt = new Date(Date.now() + RETRY_INTERVALS_MINUTES[0] * 60 * 1000);

    await pool.query(
      'INSERT INTO wecom_push_retry_queue (user_id, inbox_email_id, retry_count, max_retries, next_retry_at, last_error, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, inboxEmailId, 0, MAX_RETRIES, nextRetryAt, errorMsg, 'pending']
    );

    // 标记邮件推送状态为失败（2）
    await pool.query(
      'UPDATE inbox_emails SET wecom_push_status = 2 WHERE id = ? AND user_id = ?',
      [inboxEmailId, userId]
    );
  } catch (err) {
    console.error('加入推送重试队列失败:', err.message);
  }
}

/**
 * 处理重试队列中到期的任务
 */
async function processPushRetryQueue() {
  try {
    const [tasks] = await pool.query(
      "SELECT * FROM wecom_push_retry_queue WHERE status = 'pending' AND next_retry_at <= NOW() ORDER BY next_retry_at ASC LIMIT 50"
    );

    if (tasks.length === 0) return;

    for (const task of tasks) {
      try {
        const result = await pushInboxEmail(task.user_id, task.inbox_email_id);
        if (result.success) {
          await pool.query(
            "UPDATE wecom_push_retry_queue SET status = 'success', last_error = NULL WHERE id = ?",
            [task.id]
          );
        } else {
          const newRetryCount = task.retry_count + 1;
          if (newRetryCount >= task.max_retries) {
            await pool.query(
              "UPDATE wecom_push_retry_queue SET status = 'failed', retry_count = ?, last_error = ? WHERE id = ?",
              [newRetryCount, result.error, task.id]
            );
            console.error('推送重试已达最大次数，放弃 (taskId=' + task.id + '):', result.error);
          } else {
            const intervalIdx = Math.min(newRetryCount, RETRY_INTERVALS_MINUTES.length - 1);
            const nextRetryAt = new Date(Date.now() + RETRY_INTERVALS_MINUTES[intervalIdx] * 60 * 1000);
            await pool.query(
              "UPDATE wecom_push_retry_queue SET retry_count = ?, next_retry_at = ?, last_error = ? WHERE id = ?",
              [newRetryCount, nextRetryAt, result.error, task.id]
            );
          }
        }
      } catch (err) {
        console.error('处理推送重试任务失败 (taskId=' + task.id + '):', err.message);
      }
    }
  } catch (err) {
    console.error('处理推送重试队列失败:', err.message);
  }
}

/**
 * 启动推送重试调度器
 */
function startPushRetryScheduler() {
  if (retryTimerId) return;
  console.log('企业微信推送重试调度器已启动');
  processPushRetryQueue().catch(function (err) {
    console.error('推送重试调度器首次执行失败:', err.message);
  });
  retryTimerId = setInterval(function () {
    processPushRetryQueue().catch(function (err) {
      console.error('推送重试调度器执行失败:', err.message);
    });
  }, RETRY_CHECK_INTERVAL_MS);
}

/**
 * 停止推送重试调度器
 */
function stopPushRetryScheduler() {
  if (retryTimerId) {
    clearInterval(retryTimerId);
    retryTimerId = null;
    console.log('企业微信推送重试调度器已停止');
  }
}

/**
 * 发送测试推送
 * @param {number} userId - 用户ID
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function sendTestPush(userId) {
  const settings = await getWecomPushSettings(userId);
  if (!settings.wecom_corp_id || !settings.wecom_agent_id || !settings.has_secret) {
    return { success: false, error: '请先完整填写并保存企业微信配置' };
  }

  const corpSecret = await getDecryptedCorpSecret(userId);
  if (!corpSecret) {
    return { success: false, error: '解密 corp_secret 失败' };
  }

  const time = formatDateTime(new Date());
  let message = { content: '【测试推送】\n\n这是一条来自个人邮局的测试消息，配置生效。\n\n时间：' + time };
  if (settings.wecom_message_mode === WECOM_MESSAGE_MODES.ENTERPRISE) {
    const siteUrl = process.env.TRACKING_BASE_URL;
    message = isTextCardUrl(siteUrl)
      ? {
        msgtype: 'textcard',
        content: {
          title: '个人邮局｜测试推送',
          description: '这是一条企业微信模式的测试消息。<br>时间：' + time,
          url: siteUrl,
          btntxt: '打开邮局'
        }
      }
      : {
        msgtype: 'markdown',
        content: '### 个人邮局｜测试推送\n\n时间：' + time + '\n\n配置站点地址后，新邮件将以文本卡片推送。'
      };
  }

  return await sendWecomMessage({
    corpId: settings.wecom_corp_id,
    corpSecret: corpSecret,
    agentId: settings.wecom_agent_id,
    toUser: settings.wecom_to_user,
    ...message
  });
}

// ====== 工具函数 ======

/**
 * HTTPS GET 请求
 */
function httpsGet(host, path) {
  return new Promise(function (resolve) {
    const options = {
      hostname: host,
      path: path,
      method: 'GET',
      timeout: 10000
    };
    const req = https.request(options, function (res) {
      let data = '';
      res.on('data', function (chunk) { data += chunk; });
      res.on('end', function () {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          console.error('解析企业微信响应失败:', e.message);
          resolve(null);
        }
      });
    });
    req.on('error', function (err) {
      console.error('企业微信 GET 请求失败:', err.message);
      resolve(null);
    });
    req.on('timeout', function () {
      req.destroy();
      console.error('企业微信 GET 请求超时');
      resolve(null);
    });
    req.end();
  });
}

/**
 * HTTPS POST JSON 请求
 */
function httpsPostJson(host, path, body) {
  return new Promise(function (resolve) {
    const postData = JSON.stringify(body);
    const options = {
      hostname: host,
      path: path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      },
      timeout: 10000
    };
    const req = https.request(options, function (res) {
      let data = '';
      res.on('data', function (chunk) { data += chunk; });
      res.on('end', function () {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          console.error('解析企业微信响应失败:', e.message);
          resolve(null);
        }
      });
    });
    req.on('error', function (err) {
      console.error('企业微信 POST 请求失败:', err.message);
      resolve(null);
    });
    req.on('timeout', function () {
      req.destroy();
      console.error('企业微信 POST 请求超时');
      resolve(null);
    });
    req.write(postData);
    req.end();
  });
}

/**
 * 格式化日期时间
 */
function formatDateTime(date) {
  const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

module.exports = {
  WECOM_MESSAGE_MODES,
  WECOM_CONTENT_BYTE_LIMIT,
  getWecomPushSettings,
  getDecryptedCorpSecret,
  sendWecomMessage,
  pushInboxEmail,
  handleNewEmailsPush,
  enqueuePushRetry,
  processPushRetryQueue,
  startPushRetryScheduler,
  stopPushRetryScheduler,
  sendTestPush,
  truncateUtf8,
  buildEmailNotificationContent,
  generateEmailViewUrl,
  RETRY_INTERVALS_MINUTES,
  MAX_RETRIES
};
