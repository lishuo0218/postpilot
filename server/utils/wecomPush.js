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

// access_token 缓存：corpId -> { token, expireAt }
const tokenCache = new Map();

// 企业微信 API 基础地址
const WECOM_API_BASE = 'qyapi.weixin.qq.com';

// 推送正文最大长度（超过自动截断）
const MAX_BODY_LENGTH = 1500;

/**
 * 获取用户的企业微信推送设置
 */
async function getWecomPushSettings(userId) {
  const [rows] = await pool.query(
    'SELECT wecom_push_enabled, wecom_corp_id, wecom_agent_id, wecom_corp_secret_encrypted, wecom_encryption_iv, wecom_to_user FROM inbox_settings WHERE user_id = ?',
    [userId]
  );
  if (rows.length === 0) {
    return {
      wecom_push_enabled: 0,
      wecom_corp_id: null,
      wecom_agent_id: null,
      wecom_to_user: null,
      has_secret: false
    };
  }
  const r = rows[0];
  return {
    wecom_push_enabled: r.wecom_push_enabled === 1,
    wecom_corp_id: r.wecom_corp_id || null,
    wecom_agent_id: r.wecom_agent_id || null,
    wecom_to_user: r.wecom_to_user || null,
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

/**
 * 获取企业微信 access_token（带缓存）
 * @param {string} corpId - 企业ID
 * @param {string} corpSecret - 应用Secret
 * @returns {Promise<string|null>}
 */
async function getAccessToken(corpId, corpSecret) {
  const cacheKey = corpId;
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
 * @param {object} params - { corpId, corpSecret, agentId, toUser, content }
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function sendWecomMessage(params) {
  const { corpId, corpSecret, agentId, toUser, content } = params;
  if (!corpId || !corpSecret || !agentId) {
    return { success: false, error: '企业微信配置不完整' };
  }

  const accessToken = await getAccessToken(corpId, corpSecret);
  if (!accessToken) {
    return { success: false, error: '获取 access_token 失败' };
  }

  const message = {
    touser: toUser || '@all',
    msgtype: 'text',
    agentid: parseInt(agentId, 10),
    text: {
      content: content
    }
  };

  const path = `/cgi-bin/message/send?access_token=${encodeURIComponent(accessToken)}`;
  const resp = await httpsPostJson(WECOM_API_BASE, path, message);

  if (!resp) {
    return { success: false, error: '企业微信接口无响应' };
  }
  // errcode=0 表示成功；部分错误码（如 42001 token 过期）需要重新获取
  if (resp.errcode !== 0) {
    // token 过期，清除缓存让下次重新获取
    if (resp.errcode === 40014 || resp.errcode === 42001) {
      tokenCache.delete(corpId);
    }
    return { success: false, error: resp.errmsg || ('errcode=' + resp.errcode) };
  }

  return { success: true };
}

/**
 * 构建邮件通知的纯文本内容（用符号模拟格式，兼容微信插件）
 * @param {object} email - inbox_emails 行
 * @param {number} [userId] - 用户ID，用于生成查看链接
 * @returns {string} 文本内容
 */
function buildEmailNotificationContent(email, userId) {
  const subject = email.subject || '(无主题)';
  const fromStr = email.from_name
    ? email.from_name + ' <' + (email.from_email || '') + '>'
    : (email.from_email || '未知');
  const dateStr = email.received_at ? formatDateTime(new Date(email.received_at)) : '';

  // 优先用纯文本，没有则从 HTML 转纯文本
  let body = email.body_text;
  if (!body && email.body_html) {
    body = htmlToText(email.body_html);
  }
  // 1. 对 body_text 中可能残留的 HTML 实体进行解码
  body = decodeHtmlEntities(body || '');
  // 2. 截断原始邮件引用部分（---原始邮件--- 之后的全部内容）
  body = truncateQuotedContent(body);
  // 3. 去除模板噪音（占位符、保密声明、版权声明等）
  body = removeTemplateNoise(body);
  // 4. 压缩连续空行（3 个以上换行压缩为 2 个）
  body = body.replace(/\n{3,}/g, '\n\n').trim();
  if (body.length === 0) {
    body = '(无正文)';
  }
  if (body.length > MAX_BODY_LENGTH) {
    body = body.substring(0, MAX_BODY_LENGTH) + '\n\n...(正文过长已截断，请到网页查看完整内容)';
  }

  let content = '【收到新邮件】\n\n';
  content += '主题：' + subject + '\n';
  content += '发件人：' + fromStr + '\n';
  if (dateStr) {
    content += '时间：' + dateStr + '\n';
  }
  content += '\n--- 正文 ---\n' + body;

  // 追加查看原邮件链接
  if (userId && email.id) {
    const viewUrl = generateEmailViewUrl(email.id, userId);
    if (viewUrl) {
      content += '\n\n查看原邮件：' + viewUrl;
    }
  }
  return content;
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
    'SELECT id, subject, from_email, from_name, received_at, body_text, body_html, wecom_push_status FROM inbox_emails WHERE id = ? AND user_id = ?',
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

  const content = buildEmailNotificationContent(email, userId);

  const result = await sendWecomMessage({
    corpId: settings.wecom_corp_id,
    corpSecret: corpSecret,
    agentId: settings.wecom_agent_id,
    toUser: settings.wecom_to_user,
    content: content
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

  const content = '【测试推送】\n\n这是一条来自个人邮局的测试消息，配置生效。\n\n时间：' + formatDateTime(new Date());

  return await sendWecomMessage({
    corpId: settings.wecom_corp_id,
    corpSecret: corpSecret,
    agentId: settings.wecom_agent_id,
    toUser: settings.wecom_to_user,
    content: content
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
 * 截断原始邮件引用部分
 * 检测常见的引用起始标记，标记之后的内容全部截断
 */
function truncateQuotedContent(text) {
  if (!text) return '';
  // 常见的引用起始标记（不区分大小写）
  const quoteMarkers = [
    /---\s*原始邮件\s*---/i,
    /---\s*转发邮件\s*---/i,
    /-----\s*Original Message\s*-----/i,
    /-----\s*Forwarded Message\s*-----/i,
    /-----\s*原始邮件\s*-----/i,
    /-----\s*转发邮件\s*-----/i,
    /^在\s[^\n]+\s写道\s*[:：]/m,
    /^On\s[^\n]+\swrote\s*:/m
  ];
  let earliestIdx = -1;
  for (const marker of quoteMarkers) {
    const match = text.match(marker);
    if (match && match.index !== undefined) {
      if (earliestIdx === -1 || match.index < earliestIdx) {
        earliestIdx = match.index;
      }
    }
  }
  if (earliestIdx > 0) {
    return text.substring(0, earliestIdx);
  }
  return text;
}

/**
 * 去除邮件模板噪音
 * 1. 删除 {{...}} 模板占位符
 * 2. 删除包含特定关键词的整行（保密声明、版权声明、自动发送提示等）
 */
function removeTemplateNoise(text) {
  if (!text) return '';
  let result = text;
  // 1. 删除 {{...}} 模板占位符
  result = result.replace(/\{\{[^}]*\}\}/g, '');

  // 2. 按行过滤包含噪音关键词的行
  const noiseKeywords = [
    '此邮件由系统自动发送',
    '请勿直接回复',
    '如有疑问，请发送邮件至',
    '邮件内容及附件信息具有保密性',
    '非指定收件人严禁传阅与复制',
    '如误收，请及时联系发件人',
    '感谢配合',
    'This email and its attachments are confidential',
    'Unauthorized review, use, disclosure',
    'If you are not the intended recipient',
    'please contact the sender immediately',
    'All rights reserved',
    '版权所有',
    '严禁传阅与复制'
  ];
  const lines = result.split('\n');
  const filteredLines = lines.filter(function (line) {
    const trimmed = line.trim();
    if (!trimmed) return true; // 保留空行，后面统一压缩
    // 检查是否包含噪音关键词
    for (const kw of noiseKeywords) {
      if (trimmed.indexOf(kw) !== -1) return false;
    }
    // 检查版权声明模式：© xxx All rights reserved
    if (/©.+\sAll rights reserved/i.test(trimmed)) return false;
    return true;
  });
  result = filteredLines.join('\n');
  return result;
}

/**
 * HTML 实体解码（支持命名实体和数字实体）
 */
function decodeHtmlEntities(str) {
  if (!str) return '';
  const namedEntities = {
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&copy;': '©',
    '&reg;': '®',
    '&trade;': '™',
    '&hellip;': '…',
    '&mdash;': '—',
    '&ndash;': '–',
    '&lsquo;': '\u2018',
    '&rsquo;': '\u2019',
    '&ldquo;': '\u201C',
    '&rdquo;': '\u201D',
    '&laquo;': '«',
    '&raquo;': '»',
    '&deg;': '°',
    '&plusmn;': '±',
    '&times;': '×',
    '&divide;': '÷',
    '&cent;': '¢',
    '&pound;': '£',
    '&yen;': '¥',
    '&euro;': '€',
    '&sect;': '§',
    '&para;': '¶',
    '&middot;': '·',
    '&bull;': '•',
    '&dagger;': '†',
    '&Dagger;': '‡',
    '&permil;': '‰',
    '&prime;': '′',
    '&Prime;': '″',
    '&asymp;': '≈',
    '&ne;': '≠',
    '&le;': '≤',
    '&ge;': '≥',
    '&infin;': '∞'
  };
  let result = String(str);
  // 先解码命名实体（注意 &amp; 要先解码，否则会影响其他实体）
  for (const name in namedEntities) {
    if (Object.prototype.hasOwnProperty.call(namedEntities, name)) {
      // 跳过 &amp;，最后处理，避免影响其他实体
      if (name === '&amp;') continue;
      result = result.split(name).join(namedEntities[name]);
    }
  }
  // 解码十进制数字实体 &#169;
  result = result.replace(/&#(\d+);/g, function (m, code) {
    const num = parseInt(code, 10);
    if (isNaN(num) || num < 0 || num > 0x10FFFF) return m;
    return String.fromCodePoint(num);
  });
  // 解码十六进制数字实体 &#x00A9;
  result = result.replace(/&#x([0-9a-fA-F]+);/g, function (m, code) {
    const num = parseInt(code, 16);
    if (isNaN(num) || num < 0 || num > 0x10FFFF) return m;
    return String.fromCodePoint(num);
  });
  // 最后解码 &amp; → &
  result = result.split('&amp;').join('&');
  return result;
}

/**
 * HTML 转纯文本
 */
function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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
  buildEmailNotificationContent,
  generateEmailViewUrl,
  RETRY_INTERVALS_MINUTES,
  MAX_RETRIES
};
