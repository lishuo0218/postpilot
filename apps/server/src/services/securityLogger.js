const { pool } = require('../config/database');
const anomalyDetector = require('./anomalyDetector');
const { sanitize } = require('../utils/sanitize');

/**
 * 安全日志记录器
 * 记录所有安全相关事件到 security_logs 表
 * 增强点：自动对details中的敏感信息进行脱敏
 */
class SecurityLogger {
  /**
   * 记录安全事件
   * @param {Object} params
   * @param {number|null} params.userId - 用户ID（未登录时为null）
   * @param {string} params.eventType - 事件类型
   * @param {Object} params.req - Express请求对象（用于提取IP和UA）
   * @param {Object} params.details - 事件详情
   * @param {boolean} params.success - 是否成功
   */
  static async log({ userId = null, eventType, req = null, details = {}, success = true }) {
    try {
      const ipAddress = req ? SecurityLogger.getClientIp(req) : null;
      const userAgent = req ? (req.headers['user-agent'] || '').substring(0, 500) : null;

      // 对details进行脱敏处理，防止敏感信息泄露到日志
      var sanitizedDetails = details;
      if (details && typeof details === 'object') {
        try {
          sanitizedDetails = sanitize(details);
        } catch (e) {
          // 脱敏失败则使用原始details
          sanitizedDetails = details;
        }
      }

      await pool.query(
        `INSERT INTO security_logs (user_id, event_type, ip_address, user_agent, details, success)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [userId, eventType, ipAddress, userAgent, JSON.stringify(sanitizedDetails), success ? 1 : 0]
      );

      // 异步触发异常检测（不阻塞主流程，不 await）
      // 使用 .catch 防止未处理的 Promise 拒绝
      anomalyDetector.check({ userId, eventType, req, success }).catch(function (err) {
        console.error('异常检测执行失败:', err.message);
      });
    } catch (err) {
      // 日志记录失败不应影响主流程，仅打印错误
      console.error('安全日志记录失败:', err.message);
    }
  }

  /**
   * 获取客户端真实IP（考虑反向代理）
   * L-1：与 rateLimit.getClientIp 保持一致 —— 优先使用 req.ip
   * （Express trust proxy 已正确解析代理链），防止伪造 X-Forwarded-For
   * 污染安全日志与 IP 封禁/爆破检测联动
   */
  static getClientIp(req) {
    const ip = (req && req.ip) ||
               (req && req.connection && req.connection.remoteAddress) ||
               null;
    if (ip && String(ip).startsWith('::ffff:')) {
      return String(ip).substring(7);
    }
    return ip;
  }

  /**
   * 查询安全日志
   * @param {Object} params - 查询参数
   * @param {number} params.userId - 用户ID
   * @param {string} params.eventType - 事件类型（可选）
   * @param {number} params.limit - 返回条数
   * @param {number} params.offset - 偏移量
   */
  static async query({ userId, eventType = null, limit = 50, offset = 0 }) {
    let sql = `SELECT * FROM security_logs WHERE 1=1`;
    const params = [];

    if (userId) {
      sql += ` AND user_id = ?`;
      params.push(userId);
    }
    if (eventType) {
      sql += ` AND event_type = ?`;
      params.push(eventType);
    }
    sql += ` ORDER BY created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const [rows] = await pool.query(sql, params);
    return rows;
  }

  /**
   * 统计安全事件
   */
  static async stats({ userId, days = 30 }) {
    const [rows] = await pool.query(
      `SELECT
         event_type,
         success,
         COUNT(*) as count
       FROM security_logs
       WHERE user_id = ? AND created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
       GROUP BY event_type, success`,
      [userId, days]
    );
    return rows;
  }
}

// 安全事件类型常量
const SecurityEvents = {
  LOGIN_SUCCESS: 'login_success',
  LOGIN_FAILED: 'login_failed',
  LOGIN_LOCKED: 'login_locked',
  LOGOUT: 'logout',
  TOTP_SETUP: '2fa_totp_setup',
  TOTP_VERIFY_SUCCESS: '2fa_totp_verify_success',
  TOTP_VERIFY_FAILED: '2fa_totp_verify_failed',
  TOTP_DISABLED: '2fa_totp_disabled',
  EMAIL_2FA_SETUP: '2fa_email_setup',
  EMAIL_2FA_DISABLED: '2fa_email_disabled',
  EMAIL_CODE_SENT: '2fa_email_code_sent',
  EMAIL_CODE_VERIFY_SUCCESS: '2fa_email_code_verify_success',
  EMAIL_CODE_VERIFY_FAILED: '2fa_email_code_verify_failed',
  BACKUP_CODE_USED: '2fa_backup_code_used',
  BACKUP_CODE_FAILED: '2fa_backup_code_failed',
  TOKEN_REFRESH: 'token_refresh',
  TOKEN_REFRESH_FAILED: 'token_refresh_failed',
  PASSWORD_CHANGED: 'password_changed',
  RATE_LIMIT_HIT: 'rate_limit_hit'
};

module.exports = { SecurityLogger, SecurityEvents };
