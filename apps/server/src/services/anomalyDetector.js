const { pool } = require('../config/database');
const { triggerAlert, Severity, AlertType } = require('./alertManager');
const { queryIpLocation, formatLocation } = require('../utils/ipLocation');

// 检测规则配置
const CONFIG = {
  // 登录失败激增：5 分钟内失败次数阈值
  BRUTE_FORCE_THRESHOLD: 5,
  BRUTE_FORCE_WINDOW_MINUTES: 5,
  // 2FA 异常：10 分钟内失败次数阈值
  TWO_FA_THRESHOLD: 3,
  TWO_FA_WINDOW_MINUTES: 10
};

// 安全事件类型（与 securityLogger.js 的 SecurityEvents 一致）
const EventType = {
  LOGIN_SUCCESS: 'login_success',
  LOGIN_FAILED: 'login_failed',
  LOGIN_LOCKED: 'login_locked',
  LOGOUT: 'logout',
  TOTP_VERIFY_SUCCESS: '2fa_totp_verify_success',
  TOTP_VERIFY_FAILED: '2fa_totp_verify_failed',
  EMAIL_CODE_VERIFY_SUCCESS: '2fa_email_code_verify_success',
  EMAIL_CODE_VERIFY_FAILED: '2fa_email_code_verify_failed',
  PASSWORD_CHANGED: 'password_changed',
  TOTP_SETUP: '2fa_totp_setup',
  TOTP_DISABLED: '2fa_totp_disabled',
  EMAIL_2FA_SETUP: '2fa_email_setup',
  EMAIL_2FA_DISABLED: '2fa_email_disabled',
  RATE_LIMIT_HIT: 'rate_limit_hit'
};

/**
 * 从请求中提取设备指纹
 */
function getDeviceFingerprint(req) {
  if (!req) return null;
  // 优先从请求头获取
  if (req.headers && req.headers['x-device-fingerprint']) {
    return req.headers['x-device-fingerprint'].substring(0, 64);
  }
  // 从请求体获取
  if (req.body && req.body.deviceFingerprint) {
    return String(req.body.deviceFingerprint).substring(0, 64);
  }
  return null;
}

/**
 * 从请求中提取 IP
 * L-1：与 rateLimit/securityLogger 一致 —— 优先使用 req.ip（trust proxy 已解析），
 * 防止伪造 X-Forwarded-For 污染登录历史与异地检测
 */
function getIp(req) {
  if (!req) return null;
  let ip = req.ip || (req.connection && req.connection.remoteAddress) || null;
  if (ip && String(ip).startsWith('::ffff:')) {
    ip = String(ip).substring(7);
  }
  return ip;
}

/**
 * 从请求中提取 User-Agent
 */
function getUserAgent(req) {
  if (!req || !req.headers) return null;
  return (req.headers['user-agent'] || '').substring(0, 500);
}

/**
 * 记录登录历史
 */
async function recordLoginHistory(userId, ipAddress, location, fingerprint, userAgent, eventType, success) {
  try {
    await pool.query(
      `INSERT INTO login_history (user_id, ip_address, location, device_fingerprint, user_agent, event_type, success)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [userId, ipAddress, location, fingerprint, userAgent, eventType, success ? 1 : 0]
    );
  } catch (err) {
    console.error('记录登录历史失败:', err.message);
  }
}

/**
 * 检测登录失败激增（暴力破解）
 * 同一 IP 在 5 分钟内登录失败 >= 5 次
 */
async function detectBruteForce(userId, ipAddress, userAgent) {
  try {
    const [rows] = await pool.query(
      `SELECT COUNT(*) as count FROM security_logs
       WHERE event_type = ? AND ip_address = ? AND success = 0
         AND created_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
      [EventType.LOGIN_FAILED, ipAddress, CONFIG.BRUTE_FORCE_WINDOW_MINUTES]
    );

    const failCount = rows[0].count;
    if (failCount >= CONFIG.BRUTE_FORCE_THRESHOLD) {
      await triggerAlert({
        userId: userId,
        alertType: AlertType.LOGIN_BRUTE_FORCE,
        severity: Severity.HIGH,
        title: '登录失败次数异常',
        description: 'IP ' + ipAddress + ' 在 ' + CONFIG.BRUTE_FORCE_WINDOW_MINUTES + ' 分钟内登录失败 ' + failCount + ' 次，疑似暴力破解攻击。',
        ipAddress: ipAddress,
        userAgent: userAgent,
        details: {
          失败次数: failCount,
          时间窗口: CONFIG.BRUTE_FORCE_WINDOW_MINUTES + '分钟',
          IP: ipAddress
        },
        cooldownKey: 'brute_force:' + ipAddress
      });
    }
  } catch (err) {
    console.error('检测暴力破解失败:', err.message);
  }
}

/**
 * 检测新设备登录
 * 检查设备指纹是否首次出现
 */
async function detectNewDevice(userId, ipAddress, location, fingerprint, userAgent) {
  if (!fingerprint) return;

  try {
    // 查询该用户是否有过此指纹的登录记录
    const [rows] = await pool.query(
      `SELECT COUNT(*) as count FROM login_history
       WHERE user_id = ? AND device_fingerprint = ? AND event_type = ? AND success = 1`,
      [userId, fingerprint, EventType.LOGIN_SUCCESS]
    );

    // count=0 表示这是首次使用此设备登录（当前记录还未写入）
    if (rows[0].count === 0) {
      await triggerAlert({
        userId: userId,
        alertType: AlertType.NEW_DEVICE,
        severity: Severity.MEDIUM,
        title: '新设备登录',
        description: '检测到来自新设备的登录。设备指纹：' + fingerprint.substring(0, 8) + '...，IP：' + ipAddress + (location ? '（' + location + '）' : ''),
        ipAddress: ipAddress,
        location: location,
        deviceFingerprint: fingerprint,
        userAgent: userAgent,
        details: {
          设备指纹: fingerprint.substring(0, 8) + '...',
          IP: ipAddress,
          地理位置: location || '未知'
        },
        cooldownKey: 'new_device:' + userId + ':' + fingerprint
      });
    }
  } catch (err) {
    console.error('检测新设备失败:', err.message);
  }
}

/**
 * 检测异地登录
 * 检查 IP 所在地区是否与用户历史登录地区不同
 */
async function detectAnomalyLocation(userId, ipAddress, location, userAgent) {
  if (!location || location === '本地网络' || location === '未知') return;

  try {
    // 查询用户历史登录的不同地区（取最近30天）
    const [rows] = await pool.query(
      `SELECT DISTINCT location FROM login_history
       WHERE user_id = ? AND event_type = ? AND success = 1
         AND location IS NOT NULL AND location != '' AND location != '本地网络' AND location != '未知'
         AND created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)`,
      [userId, EventType.LOGIN_SUCCESS]
    );

    // 如果没有历史记录，不触发异地告警（新登录会单独检测）
    if (rows.length === 0) return;

    // 检查当前地区是否在历史记录中
    let found = false;
    for (const row of rows) {
      if (row.location === location) {
        found = true;
        break;
      }
    }

    if (!found) {
      const historyLocations = rows.map(function (r) { return r.location; }).join('、');
      await triggerAlert({
        userId: userId,
        alertType: AlertType.ANOMALY_LOCATION,
        severity: Severity.HIGH,
        title: '异地登录提醒',
        description: '检测到来自新地区的登录：' + location + '。IP：' + ipAddress + '。这与您常用的登录地区（' + historyLocations + '）不同。',
        ipAddress: ipAddress,
        location: location,
        userAgent: userAgent,
        details: {
          当前地区: location,
          历史地区: historyLocations,
          IP: ipAddress
        },
        cooldownKey: 'anomaly_location:' + userId + ':' + location
      });
    }
  } catch (err) {
    console.error('检测异地登录失败:', err.message);
  }
}

/**
 * 检测新登录（首次从该 IP 登录）
 */
async function detectNewLogin(userId, ipAddress, location, fingerprint, userAgent) {
  try {
    // 查询该用户是否有过此 IP 的成功登录记录
    const [rows] = await pool.query(
      `SELECT COUNT(*) as count FROM login_history
       WHERE user_id = ? AND ip_address = ? AND event_type = ? AND success = 1`,
      [userId, ipAddress, EventType.LOGIN_SUCCESS]
    );

    if (rows[0].count === 0) {
      await triggerAlert({
        userId: userId,
        alertType: AlertType.NEW_LOGIN,
        severity: Severity.LOW,
        title: '新 IP 登录',
        description: '检测到来自新 IP 地址的登录：' + ipAddress + (location ? '（' + location + '）' : ''),
        ipAddress: ipAddress,
        location: location,
        deviceFingerprint: fingerprint,
        userAgent: userAgent,
        details: {
          IP: ipAddress,
          地理位置: location || '未知'
        },
        cooldownKey: 'new_login:' + userId + ':' + ipAddress
      });
    }
  } catch (err) {
    console.error('检测新登录失败:', err.message);
  }
}

/**
 * 检测 2FA 异常
 * 10 分钟内 2FA 验证失败 >= 3 次
 */
async function detect2FaAnomaly(userId, ipAddress, userAgent) {
  try {
    const [rows] = await pool.query(
      `SELECT COUNT(*) as count FROM security_logs
       WHERE user_id = ? AND event_type IN (?, ?) AND success = 0
         AND created_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
      [userId, EventType.TOTP_VERIFY_FAILED, EventType.EMAIL_CODE_VERIFY_FAILED, CONFIG.TWO_FA_WINDOW_MINUTES]
    );

    const failCount = rows[0].count;
    if (failCount >= CONFIG.TWO_FA_THRESHOLD) {
      await triggerAlert({
        userId: userId,
        alertType: AlertType.TWO_FA_ANOMALY,
        severity: Severity.HIGH,
        title: '双因素认证异常',
        description: '账户在 ' + CONFIG.TWO_FA_WINDOW_MINUTES + ' 分钟内双因素认证失败 ' + failCount + ' 次，可能有人在尝试绕过二次验证。',
        ipAddress: ipAddress,
        userAgent: userAgent,
        details: {
          失败次数: failCount,
          时间窗口: CONFIG.TWO_FA_WINDOW_MINUTES + '分钟'
        },
        cooldownKey: '2fa_anomaly:' + userId
      });
    }
  } catch (err) {
    console.error('检测2FA异常失败:', err.message);
  }
}

/**
 * 检测敏感操作
 * 密码修改、2FA 设置/禁用等
 */
async function detectSensitiveOperation(userId, eventType, ipAddress, location, fingerprint, userAgent) {
  let title = '';
  let desc = '';

  switch (eventType) {
    case EventType.PASSWORD_CHANGED:
      title = '密码已修改';
      desc = '账户密码刚刚被修改。如果不是本人操作，请立即登录并修改密码。';
      break;
    case EventType.TOTP_DISABLED:
      title = 'TOTP 双因素认证已禁用';
      desc = '账户的 TOTP 双因素认证已被关闭，账户安全等级降低。';
      break;
    case EventType.EMAIL_2FA_DISABLED:
      title = '邮箱双因素认证已禁用';
      desc = '账户的邮箱双因素认证已被关闭，账户安全等级降低。';
      break;
    case EventType.TOTP_SETUP:
      title = 'TOTP 双因素认证已设置';
      desc = '账户已启用 TOTP 双因素认证。';
      break;
    case EventType.EMAIL_2FA_SETUP:
      title = '邮箱双因素认证已设置';
      desc = '账户已启用邮箱双因素认证。';
      break;
    default:
      return;
  }

  await triggerAlert({
    userId: userId,
    alertType: AlertType.SENSITIVE_OPERATION,
    severity: Severity.MEDIUM,
    title: title,
    description: desc + ' IP：' + ipAddress + (location ? '（' + location + '）' : ''),
    ipAddress: ipAddress,
    location: location,
    deviceFingerprint: fingerprint,
    userAgent: userAgent,
    details: {
      操作类型: eventType,
      IP: ipAddress,
      地理位置: location || '未知'
    },
    cooldownKey: 'sensitive:' + userId + ':' + eventType
  });
}

/**
 * 主检测入口
 * 在 SecurityLogger.log() 记录日志后调用
 *
 * @param {Object} params
 * @param {number|null} params.userId - 用户ID
 * @param {string} params.eventType - 事件类型
 * @param {Object} params.req - Express 请求对象
 * @param {boolean} params.success - 是否成功
 */
async function check({ userId, eventType, req, success }) {
  try {
    const ipAddress = getIp(req);
    const userAgent = getUserAgent(req);
    const fingerprint = getDeviceFingerprint(req);

    // 登录失败：即使 userId 为 null（用户名不存在）也检测暴力破解
    if (eventType === EventType.LOGIN_FAILED && !success) {
      if (userId) {
        await recordLoginHistory(userId, ipAddress, null, fingerprint, userAgent, eventType, false);
      }
      await detectBruteForce(userId, ipAddress, userAgent);
      return;
    }

    // 以下检测需要 userId
    if (!userId) return;

    // 查询 IP 地理位置
    let location = null;
    if (ipAddress) {
      const ipInfo = await queryIpLocation(ipAddress);
      location = formatLocation(ipInfo);
    }

    // 登录成功：记录历史 + 检测新设备/异地/新登录
    if (eventType === EventType.LOGIN_SUCCESS && success) {
      await recordLoginHistory(userId, ipAddress, location, fingerprint, userAgent, eventType, true);
      await detectNewDevice(userId, ipAddress, location, fingerprint, userAgent);
      await detectAnomalyLocation(userId, ipAddress, location, userAgent);
      await detectNewLogin(userId, ipAddress, location, fingerprint, userAgent);
      return;
    }

    // 账户锁定：直接告警
    if (eventType === EventType.LOGIN_LOCKED) {
      await triggerAlert({
        userId: userId,
        alertType: AlertType.LOGIN_BRUTE_FORCE,
        severity: Severity.HIGH,
        title: '账户已被锁定',
        description: '由于连续登录失败，账户已被临时锁定。IP：' + ipAddress + (location ? '（' + location + '）' : ''),
        ipAddress: ipAddress,
        location: location,
        deviceFingerprint: fingerprint,
        userAgent: userAgent,
        details: { IP: ipAddress, 地理位置: location || '未知' },
        cooldownKey: 'account_locked:' + userId
      });
      return;
    }

    // 2FA 验证失败：检测 2FA 异常
    if ((eventType === EventType.TOTP_VERIFY_FAILED || eventType === EventType.EMAIL_CODE_VERIFY_FAILED) && !success) {
      await detect2FaAnomaly(userId, ipAddress, userAgent);
      return;
    }

    // 敏感操作：密码修改、2FA 设置/禁用
    if ([EventType.PASSWORD_CHANGED, EventType.TOTP_SETUP, EventType.TOTP_DISABLED, EventType.EMAIL_2FA_SETUP, EventType.EMAIL_2FA_DISABLED].indexOf(eventType) !== -1) {
      await detectSensitiveOperation(userId, eventType, ipAddress, location, fingerprint, userAgent);
      return;
    }
  } catch (err) {
    console.error('异常检测失败:', err.message);
  }
}

module.exports = {
  check,
  getDeviceFingerprint,
  CONFIG
};
