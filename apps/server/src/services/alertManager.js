const { pool } = require('../config/database');
const { EmailCodeUtil } = require('./emailCode');
const {
  getWecomPushSettings, getDecryptedCorpSecret, sendWecomMessage,
  WECOM_MESSAGE_MODES, WECOM_CONTENT_BYTE_LIMIT, truncateUtf8
} = require('./wecomPush');
const { createSmtpTransport, buildFromAddress } = require('../utils/smtpTransport');

// 告警冷却时间（毫秒）：30 分钟
const COOLDOWN_MS = 30 * 60 * 1000;

// 告警级别
const Severity = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high'
};

// 告警类型
const AlertType = {
  LOGIN_BRUTE_FORCE: 'login_brute_force',       // 登录失败激增
  NEW_DEVICE: 'new_device',                       // 新设备登录
  ANOMALY_LOCATION: 'anomaly_location',           // 异地登录
  TWO_FA_ANOMALY: '2fa_anomaly',                  // 2FA 异常
  SENSITIVE_OPERATION: 'sensitive_operation',     // 敏感操作异常
  NEW_LOGIN: 'new_login'                          // 新登录（首次IP/地点）
};

/**
 * 检查告警是否在冷却期内
 * @param {number|null} userId - 用户ID
 * @param {string} alertType - 告警类型
 * @param {string} alertKey - 去重键（如 userId:type:ip）
 * @returns {Promise<boolean>} true=在冷却期内（应跳过），false=可发送
 */
async function isInCooldown(userId, alertType, alertKey) {
  try {
    const [rows] = await pool.query(
      'SELECT last_alert_at FROM alert_cooldowns WHERE alert_key = ?',
      [alertKey]
    );
    if (rows.length === 0) return false;
    const lastAlertAt = new Date(rows[0].last_alert_at);
    return (Date.now() - lastAlertAt.getTime()) < COOLDOWN_MS;
  } catch (err) {
    console.error('检查告警冷却失败:', err.message);
    return false;
  }
}

/**
 * 更新告警冷却记录
 */
async function updateCooldown(userId, alertType, alertKey) {
  try {
    await pool.query(
      `INSERT INTO alert_cooldowns (user_id, alert_type, alert_key, last_alert_at)
       VALUES (?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE last_alert_at = NOW()`,
      [userId, alertType, alertKey]
    );
  } catch (err) {
    console.error('更新告警冷却记录失败:', err.message);
  }
}

/**
 * 将告警存入数据库（站内告警）
 */
async function saveAlert(alertData) {
  try {
    const [result] = await pool.query(
      `INSERT INTO security_alerts
       (user_id, alert_type, severity, title, description, ip_address, location, device_fingerprint, user_agent, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        alertData.userId || null,
        alertData.alertType,
        alertData.severity || Severity.MEDIUM,
        alertData.title,
        alertData.description || null,
        alertData.ipAddress || null,
        alertData.location || null,
        alertData.deviceFingerprint || null,
        alertData.userAgent || null,
        JSON.stringify(alertData.details || {})
      ]
    );
    return result.insertId;
  } catch (err) {
    console.error('保存告警记录失败:', err.message);
    return null;
  }
}

/**
 * 发送企业微信告警通知
 */
async function notifyWecom(userId, title, content) {
  try {
    const settings = await getWecomPushSettings(userId);
    if (!settings.wecom_push_enabled) return false;
    if (!settings.wecom_corp_id || !settings.wecom_agent_id || !settings.has_secret) return false;

    const corpSecret = await getDecryptedCorpSecret(userId);
    if (!corpSecret) return false;

    const time = formatDateTime(new Date());
    let message = { content: '【安全告警】\n\n' + title + '\n\n' + content + '\n\n时间：' + time };
    if (settings.wecom_message_mode === WECOM_MESSAGE_MODES.ENTERPRISE) {
      const heading = '### 安全告警\n\n**' + truncateUtf8(title || '安全通知', 240, '…') + '**\n\n';
      const footer = '\n\n> 时间：' + time;
      const bodyLimit = WECOM_CONTENT_BYTE_LIMIT - Buffer.byteLength(heading + footer);
      message = { msgtype: 'markdown', content: heading + truncateUtf8(content || '', bodyLimit, '…') + footer };
    }

    const result = await sendWecomMessage({
      corpId: settings.wecom_corp_id,
      corpSecret: corpSecret,
      agentId: settings.wecom_agent_id,
      toUser: settings.wecom_to_user,
      ...message
    });

    return result.success;
  } catch (err) {
    console.error('发送企业微信告警失败:', err.message);
    return false;
  }
}

/**
 * 发送邮件告警通知（使用用户默认 SMTP 配置，发送到安全邮箱）
 */
async function notifyEmail(userId, title, description, details) {
  try {
    // 获取默认 SMTP 配置作为发件人
    const smtpConfig = await EmailCodeUtil.getDefaultSmtpConfig(userId);
    if (!smtpConfig) return false;

    // 获取安全邮箱作为收件人
    const securityEmailInfo = await EmailCodeUtil.getSecurityEmail(userId);
    if (!securityEmailInfo) return false;

    const transporter = await createSmtpTransport(smtpConfig);

    const detailsHtml = buildDetailsHtml(details);

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #dc2626; border-bottom: 2px solid #dc2626; padding-bottom: 12px;">安全告警通知</h2>
        <p style="color: #333; font-size: 16px; font-weight: bold;">${escapeHtml(title)}</p>
        <p style="color: #555; font-size: 15px; line-height: 1.6;">${escapeHtml(description || '')}</p>
        ${detailsHtml}
        <p style="color: #999; font-size: 13px; margin-top: 24px; border-top: 1px solid #eee; padding-top: 16px;">
          告警时间：${formatDateTime(new Date())}<br>
          如非本人操作，请立即登录系统检查账户安全。
        </p>
      </div>
    `;

    await transporter.sendMail({
      from: buildFromAddress(smtpConfig),
      to: securityEmailInfo.email,
      subject: '【安全告警】' + title,
      html: htmlContent
    });

    return true;
  } catch (err) {
    console.error('发送邮件告警失败:', err.message);
    return false;
  }
}

/**
 * 构建详情 HTML
 */
function buildDetailsHtml(details) {
  if (!details || Object.keys(details).length === 0) return '';
  let html = '<div style="background: #f9fafb; border-radius: 8px; padding: 16px; margin: 16px 0;"><p style="color: #666; font-size: 13px; margin: 0 0 8px;">详情：</p><ul style="color: #555; font-size: 14px; margin: 0; padding-left: 20px;">';
  for (const key in details) {
    if (Object.prototype.hasOwnProperty.call(details, key)) {
      html += '<li><strong>' + escapeHtml(key) + ':</strong> ' + escapeHtml(String(details[key])) + '</li>';
    }
  }
  html += '</ul></div>';
  return html;
}

/**
 * HTML 转义
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 格式化日期时间
 */
function formatDateTime(date) {
  const pad = function (n) { return n < 10 ? '0' + n : '' + n; };
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
}

/**
 * 触发告警（主入口）
 * 检查冷却 -> 保存站内告警 -> 发送企业微信 -> 发送邮件
 *
 * @param {Object} params
 * @param {number|null} params.userId - 用户ID
 * @param {string} params.alertType - 告警类型（AlertType 常量）
 * @param {string} params.severity - 告警级别（Severity 常量）
 * @param {string} params.title - 告警标题
 * @param {string} params.description - 告警描述
 * @param {string} params.ipAddress - IP 地址
 * @param {string} params.location - 地理位置
 * @param {string} params.deviceFingerprint - 设备指纹
 * @param {string} params.userAgent - User-Agent
 * @param {Object} params.details - 附加详情
 * @param {string} params.cooldownKey - 冷却去重键（可选，默认 userId:type:ip）
 * @returns {Promise<{alertId: number|null, notified: boolean}>}
 */
async function triggerAlert(params) {
  const {
    userId = null,
    alertType,
    severity = Severity.MEDIUM,
    title,
    description = '',
    ipAddress = null,
    location = null,
    deviceFingerprint = null,
    userAgent = null,
    details = {},
    cooldownKey = null
  } = params;

  // 构建冷却键：userId:type:ip（或自定义）
  const cKey = cooldownKey || (userId + ':' + alertType + ':' + (ipAddress || 'unknown'));

  // 检查冷却
  const inCooldown = await isInCooldown(userId, alertType, cKey);
  if (inCooldown) {
    return { alertId: null, notified: false, skipped: true };
  }

  // 1. 保存站内告警
  const alertId = await saveAlert({
    userId, alertType, severity, title, description,
    ipAddress, location, deviceFingerprint, userAgent, details
  });

  // 2. 发送企业微信通知
  let wecomNotified = false;
  if (userId) {
    wecomNotified = await notifyWecom(userId, title, description);
    if (wecomNotified && alertId) {
      try {
        await pool.query('UPDATE security_alerts SET notified_wecom = 1 WHERE id = ?', [alertId]);
      } catch (e) { /* 忽略 */ }
    }
  }

  // 3. 发送邮件通知
  let emailNotified = false;
  if (userId) {
    emailNotified = await notifyEmail(userId, title, description, details);
    if (emailNotified && alertId) {
      try {
        await pool.query('UPDATE security_alerts SET notified_email = 1 WHERE id = ?', [alertId]);
      } catch (e) { /* 忽略 */ }
    }
  }

  // 4. 更新冷却记录
  await updateCooldown(userId, alertType, cKey);

  return { alertId: alertId, notified: wecomNotified || emailNotified, skipped: false };
}

/**
 * 查询用户告警列表
 */
async function queryAlerts({ userId, isRead = null, limit = 50, offset = 0 }) {
  let sql = 'SELECT * FROM security_alerts WHERE 1=1';
  const params = [];
  if (userId) {
    sql += ' AND user_id = ?';
    params.push(userId);
  }
  if (isRead !== null) {
    sql += ' AND is_read = ?';
    params.push(isRead ? 1 : 0);
  }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  params.push(limit, offset);
  const [rows] = await pool.query(sql, params);
  return rows;
}

/**
 * 获取未读告警数量
 */
async function getUnreadCount(userId) {
  const [rows] = await pool.query(
    'SELECT COUNT(*) as count FROM security_alerts WHERE user_id = ? AND is_read = 0',
    [userId]
  );
  return rows[0].count;
}

/**
 * 标记告警为已读
 */
async function markAsRead(alertId, userId) {
  await pool.query(
    'UPDATE security_alerts SET is_read = 1 WHERE id = ? AND user_id = ?',
    [alertId, userId]
  );
}

/**
 * 标记所有告警为已读
 */
async function markAllAsRead(userId) {
  await pool.query(
    'UPDATE security_alerts SET is_read = 1 WHERE user_id = ? AND is_read = 0',
    [userId]
  );
}

module.exports = {
  triggerAlert,
  queryAlerts,
  getUnreadCount,
  markAsRead,
  markAllAsRead,
  isInCooldown,
  Severity,
  AlertType
};
