const nodemailer = require('nodemailer');
const { pool } = require('../config/database');
const { decrypt } = require('./encryption');

// 重试间隔（分钟）：5分钟、15分钟、30分钟
const RETRY_INTERVALS_MINUTES = [5, 15, 30];
const MAX_RETRIES = RETRY_INTERVALS_MINUTES.length;

// 重试调度器定时器
let retryTimerId = null;
const RETRY_CHECK_INTERVAL_MS = 60 * 1000; // 每分钟检查一次

/**
 * 获取用户的自动转发设置
 */
async function getForwardSettings(userId) {
  const [rows] = await pool.query(
    'SELECT auto_forward_enabled, forward_to_email FROM inbox_settings WHERE user_id = ?',
    [userId]
  );
  if (rows.length === 0) {
    return { auto_forward_enabled: 0, forward_to_email: null };
  }
  return {
    auto_forward_enabled: rows[0].auto_forward_enabled === 1,
    forward_to_email: rows[0].forward_to_email || null
  };
}

/**
 * 获取用户的默认 SMTP 配置
 */
async function getDefaultSmtpConfig(userId) {
  const [rows] = await pool.query(
    'SELECT * FROM smtp_configs WHERE user_id = ? AND is_default = 1 LIMIT 1',
    [userId]
  );
  if (rows.length > 0) return rows[0];

  // 没有默认配置则取第一个
  const [anyRows] = await pool.query(
    'SELECT * FROM smtp_configs WHERE user_id = ? ORDER BY created_at ASC LIMIT 1',
    [userId]
  );
  return anyRows.length > 0 ? anyRows[0] : null;
}

/**
 * 对单封收件箱邮件执行自动转发
 * @param {number} userId - 用户ID
 * @param {number} inboxEmailId - inbox_emails 表的记录ID
 * @param {string} forwardToEmail - 目标邮箱
 * @returns {Promise<{success: boolean, error?: string}>}
 */
async function forwardInboxEmail(userId, inboxEmailId, forwardToEmail) {
  // 获取邮件详情
  const [emails] = await pool.query(
    'SELECT * FROM inbox_emails WHERE id = ? AND user_id = ?',
    [inboxEmailId, userId]
  );
  if (emails.length === 0) {
    return { success: false, error: '邮件不存在' };
  }
  const email = emails[0];

  // 获取默认 SMTP 配置
  const smtpConfig = await getDefaultSmtpConfig(userId);
  if (!smtpConfig) {
    return { success: false, error: '未找到可用的SMTP配置' };
  }

  const password = decrypt(smtpConfig.password_encrypted, smtpConfig.encryption_iv);
  const fromEmail = smtpConfig.sender_name
    ? '"' + smtpConfig.sender_name + '" <' + smtpConfig.username + '>'
    : smtpConfig.username;

  // 构建转发邮件：主题加 Fwd: 前缀
  const originalSubject = email.subject || '(无主题)';
  const fwdSubject = /^fwd:/i.test(originalSubject) ? originalSubject : 'Fwd: ' + originalSubject;

  // 优先使用 HTML 正文，没有则用纯文本
  let htmlBody = email.body_html;
  let textBody = email.body_text;
  if (!htmlBody && textBody) {
    htmlBody = '<pre style="font-family: monospace; white-space: pre-wrap;">' + escapeHtml(textBody) + '</pre>';
  }
  if (!textBody && htmlBody) {
    textBody = htmlBody.replace(/<[^>]*>/g, '');
  }

  // 构建转发头部信息
  const forwardHeader = buildForwardHeader(email);
  const finalHtml = forwardHeader + (htmlBody || '');
  const finalText = forwardHeader.replace(/<[^>]*>/g, '') + '\n\n' + (textBody || '');

  const transporter = nodemailer.createTransport({
    host: smtpConfig.host,
    port: smtpConfig.port,
    secure: smtpConfig.secure === 1,
    auth: {
      user: smtpConfig.username,
      pass: password
    }
  });

  const mailOptions = {
    from: fromEmail,
    to: forwardToEmail,
    subject: fwdSubject,
    text: finalText,
    html: finalHtml
  };

  try {
    const info = await transporter.sendMail(mailOptions);
    transporter.close();

    // 标记邮件为已转发
    await pool.query(
      'UPDATE inbox_emails SET forward_status = 1 WHERE id = ? AND user_id = ?',
      [inboxEmailId, userId]
    );

    // 记录转发日志到 email_logs
    await pool.query(
      'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, subject, body_text, body_html, status, is_forward, trackable, message_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        userId,
        smtpConfig.id,
        smtpConfig.username,
        forwardToEmail,
        fwdSubject,
        finalText,
        finalHtml,
        'success',
        1,
        0,
        info.messageId || null
      ]
    );

    return { success: true };
  } catch (err) {
    transporter.close();
    console.error('转发邮件失败 (inboxEmailId=' + inboxEmailId + '):', err.message);

    // 记录失败日志
    await pool.query(
      'INSERT INTO email_logs (user_id, smtp_config_id, from_email, to_email, subject, body_text, body_html, status, error_message, is_forward, trackable) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        userId,
        smtpConfig.id,
        smtpConfig.username,
        forwardToEmail,
        fwdSubject,
        finalText,
        finalHtml,
        'failed',
        err.message,
        1,
        0
      ]
    );

    return { success: false, error: err.message };
  }
}

/**
 * 构建转发邮件的头部信息（原邮件元信息）
 */
function buildForwardHeader(email) {
  const fromStr = email.from_name
    ? email.from_name + ' &lt;' + escapeHtml(email.from_email || '') + '&gt;'
    : escapeHtml(email.from_email || '');
  const toStr = escapeHtml(email.to_email || '');
  const ccStr = email.cc_email ? escapeHtml(email.cc_email) : '';
  const subjectStr = escapeHtml(email.subject || '(无主题)');
  const dateStr = email.received_at ? formatDateTime(new Date(email.received_at)) : '';

  let header = '<div style="background:#f5f5f5;padding:12px 16px;border:1px solid #ddd;border-radius:4px;margin-bottom:16px;font-size:13px;color:#333;">';
  header += '<div style="margin-bottom:6px;"><strong>---------- 转发邮件 ----------</strong></div>';
  header += '<div style="margin-bottom:4px;"><strong>发件人:</strong> ' + fromStr + '</div>';
  header += '<div style="margin-bottom:4px;"><strong>日期:</strong> ' + escapeHtml(dateStr) + '</div>';
  header += '<div style="margin-bottom:4px;"><strong>主题:</strong> ' + subjectStr + '</div>';
  header += '<div style="margin-bottom:4px;"><strong>收件人:</strong> ' + toStr + '</div>';
  if (ccStr) {
    header += '<div style="margin-bottom:4px;"><strong>抄送:</strong> ' + ccStr + '</div>';
  }
  header += '</div>';
  return header;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(date) {
  const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

/**
 * 处理新邮件的自动转发（在收件箱同步拉取到新邮件后调用）
 * 检查自动转发开关，对未转发的邮件触发转发
 * @param {number} userId - 用户ID
 * @param {number[]} inboxEmailIds - 新拉取的 inbox_emails 记录ID列表
 */
async function handleNewEmailsForward(userId, inboxEmailIds) {
  if (!inboxEmailIds || inboxEmailIds.length === 0) return;

  try {
    const settings = await getForwardSettings(userId);
    if (!settings.auto_forward_enabled || !settings.forward_to_email) {
      return;
    }

    for (const emailId of inboxEmailIds) {
      try {
        const result = await forwardInboxEmail(userId, emailId, settings.forward_to_email);
        if (!result.success) {
          // 转发失败，加入重试队列
          await enqueueRetry(userId, emailId, settings.forward_to_email, result.error);
        }
      } catch (err) {
        console.error('处理邮件转发失败 (emailId=' + emailId + '):', err.message);
        await enqueueRetry(userId, emailId, settings.forward_to_email, err.message);
      }
    }
  } catch (err) {
    console.error('处理新邮件自动转发失败:', err.message);
  }
}

/**
 * 将失败的转发任务加入重试队列
 */
async function enqueueRetry(userId, inboxEmailId, forwardToEmail, errorMsg) {
  try {
    const smtpConfig = await getDefaultSmtpConfig(userId);
    if (!smtpConfig) return;

    const nextRetryAt = new Date(Date.now() + RETRY_INTERVALS_MINUTES[0] * 60 * 1000);

    await pool.query(
      'INSERT INTO forward_retry_queue (user_id, inbox_email_id, forward_to_email, smtp_config_id, retry_count, max_retries, next_retry_at, last_error, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [userId, inboxEmailId, forwardToEmail, smtpConfig.id, 0, MAX_RETRIES, nextRetryAt, errorMsg, 'pending']
    );

    // 标记邮件转发状态为失败（2）
    await pool.query(
      'UPDATE inbox_emails SET forward_status = 2 WHERE id = ? AND user_id = ?',
      [inboxEmailId, userId]
    );
  } catch (err) {
    console.error('加入重试队列失败:', err.message);
  }
}

/**
 * 处理重试队列中到期的任务
 */
async function processRetryQueue() {
  try {
    const [tasks] = await pool.query(
      "SELECT * FROM forward_retry_queue WHERE status = 'pending' AND next_retry_at <= NOW() ORDER BY next_retry_at ASC LIMIT 50"
    );

    if (tasks.length === 0) return;

    for (const task of tasks) {
      try {
        const result = await forwardInboxEmail(task.user_id, task.inbox_email_id, task.forward_to_email);
        if (result.success) {
          // 转发成功，更新队列状态
          await pool.query(
            "UPDATE forward_retry_queue SET status = 'success', last_error = NULL WHERE id = ?",
            [task.id]
          );
        } else {
          // 仍然失败，增加重试次数
          const newRetryCount = task.retry_count + 1;
          if (newRetryCount >= task.max_retries) {
            // 达到最大重试次数，标记为失败
            await pool.query(
              "UPDATE forward_retry_queue SET status = 'failed', retry_count = ?, last_error = ? WHERE id = ?",
              [newRetryCount, result.error, task.id]
            );
            console.error('转发重试已达最大次数，放弃 (taskId=' + task.id + '):', result.error);
          } else {
            // 计算下次重试时间
            const intervalIdx = Math.min(newRetryCount, RETRY_INTERVALS_MINUTES.length - 1);
            const nextRetryAt = new Date(Date.now() + RETRY_INTERVALS_MINUTES[intervalIdx] * 60 * 1000);
            await pool.query(
              "UPDATE forward_retry_queue SET retry_count = ?, next_retry_at = ?, last_error = ? WHERE id = ?",
              [newRetryCount, nextRetryAt, result.error, task.id]
            );
          }
        }
      } catch (err) {
        console.error('处理重试任务失败 (taskId=' + task.id + '):', err.message);
      }
    }
  } catch (err) {
    console.error('处理重试队列失败:', err.message);
  }
}

/**
 * 启动重试调度器
 */
function startRetryScheduler() {
  if (retryTimerId) return;
  console.log('转发重试调度器已启动');
  // 启动后立即执行一次
  processRetryQueue().catch(function (err) {
    console.error('重试调度器首次执行失败:', err.message);
  });
  retryTimerId = setInterval(function () {
    processRetryQueue().catch(function (err) {
      console.error('重试调度器执行失败:', err.message);
    });
  }, RETRY_CHECK_INTERVAL_MS);
}

/**
 * 停止重试调度器
 */
function stopRetryScheduler() {
  if (retryTimerId) {
    clearInterval(retryTimerId);
    retryTimerId = null;
    console.log('转发重试调度器已停止');
  }
}

module.exports = {
  getForwardSettings,
  forwardInboxEmail,
  handleNewEmailsForward,
  enqueueRetry,
  processRetryQueue,
  startRetryScheduler,
  stopRetryScheduler,
  RETRY_INTERVALS_MINUTES,
  MAX_RETRIES
};
