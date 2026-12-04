const crypto = require('crypto');
const { pool } = require('../config/database');
const { getWecomPushSettings, getDecryptedCorpSecret, sendWecomMessage } = require('./wecomPush');

/**
 * 验证码工具
 * 通过企业微信发送验证码
 */
class EmailCodeUtil {
  /**
   * 生成6位数字验证码
   */
  static generateCode() {
    // CSPRNG：验证码必须不可预测（Math.random 不是密码学安全的）
    return String(crypto.randomInt(100000, 1000000));
  }

  /**
   * 哈希验证码（SHA-256）
   */
  static hashCode(code) {
    return crypto.createHash('sha256').update(code).digest('hex');
  }

  /**
   * 获取用户默认SMTP配置（保留用于其他用途）
   */
  static async getDefaultSmtpConfig(userId) {
    const [configs] = await pool.query(
      `SELECT id, name, host, port, username, sender_name, password_encrypted, encryption_iv, secure
       FROM smtp_configs
       WHERE user_id = ?
       ORDER BY is_default DESC, created_at DESC
       LIMIT 1`,
      [userId]
    );
    return configs[0] || null;
  }

  /**
   * 获取用户的安全验证码接收邮箱（保留用于告警邮件等）
   * 优先使用独立配置的 security_email，未设置时回退到默认SMTP账号的 username
   * @returns {{ email: string, source: 'security_email' | 'default_smtp' } | null}
   */
  static async getSecurityEmail(userId) {
    // 用户体系已迁移到auth-service，security_email不再存储在本地users表
    // 直接回退到默认SMTP账号的username
    const smtpConfig = await EmailCodeUtil.getDefaultSmtpConfig(userId);
    if (smtpConfig) {
      return { email: smtpConfig.username, source: 'default_smtp' };
    }

    return null;
  }

  /**
   * 通过企业微信发送验证码
   * @param {number} userId - 用户ID
   * @param {string} purpose - 用途（2fa, 2fa_setup, 2fa_disable等）
   * @returns {{ success: boolean, error?: string, channel?: string }}
   */
  static async sendCode(userId, purpose = '2fa') {
    try {
      // 检查企业微信推送配置
      const settings = await getWecomPushSettings(userId);
      if (!settings.wecom_push_enabled) {
        return { success: false, error: '未开启企业微信推送，请先在收件箱设置中开启' };
      }
      if (!settings.wecom_corp_id || !settings.wecom_agent_id || !settings.has_secret) {
        return { success: false, error: '企业微信推送配置不完整，请先在收件箱设置中完成配置' };
      }

      const corpSecret = await getDecryptedCorpSecret(userId);
      if (!corpSecret) {
        return { success: false, error: '企业微信凭证解密失败，请重新配置' };
      }

      const code = EmailCodeUtil.generateCode();
      const codeHash = EmailCodeUtil.hashCode(code);

      // 清理该用户同用途的旧验证码
      await pool.query(
        `DELETE FROM email_verification_codes WHERE user_id = ? AND purpose = ?`,
        [userId, purpose]
      );

      // 存储新验证码（10分钟有效期）
      await pool.query(
        `INSERT INTO email_verification_codes (user_id, code_hash, purpose, expires_at)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
        [userId, codeHash, purpose]
      );

      // 构建简洁文本消息
      const purposeText = {
        '2fa': '登录验证',
        '2fa_setup': '启用邮箱认证',
        '2fa_disable': '禁用邮箱认证'
      }[purpose] || '身份验证';

      const content = `【个人邮局】${purposeText}验证码：${code}\n有效期10分钟，请尽快使用。`;

      const result = await sendWecomMessage({
        corpId: settings.wecom_corp_id,
        corpSecret: corpSecret,
        agentId: settings.wecom_agent_id,
        toUser: settings.wecom_to_user,
        content: content
      });

      if (!result.success) {
        return { success: false, error: '验证码发送失败: ' + result.error };
      }

      return { success: true, channel: 'wecom' };
    } catch (err) {
      console.error('发送验证码失败:', err.message);
      return { success: false, error: '验证码发送失败: ' + err.message };
    }
  }

  /**
   * 验证邮箱验证码
   * @param {number} userId - 用户ID
   * @param {string} code - 用户输入的验证码
   * @param {string} purpose - 用途
   * @returns {{ valid: boolean, error?: string }}
   */
  static async verifyCode(userId, code, purpose = '2fa') {
    try {
      // 验证码格式校验：必须是4-10位字母数字
      var trimmedCode = String(code || '').trim();
      if (!trimmedCode || !/^[a-zA-Z0-9]{4,10}$/.test(trimmedCode)) {
        return { valid: false, error: '验证码格式不正确' };
      }

      const [records] = await pool.query(
        `SELECT id, code_hash, expires_at, attempts, used
         FROM email_verification_codes
         WHERE user_id = ? AND purpose = ? AND used = 0
         ORDER BY created_at DESC LIMIT 1`,
        [userId, purpose]
      );

      if (records.length === 0) {
        return { valid: false, error: '验证码不存在或已使用，请重新获取' };
      }

      const record = records[0];

      // 检查是否过期
      if (new Date(record.expires_at) < new Date()) {
        return { valid: false, error: '验证码已过期，请重新获取' };
      }

      // 检查尝试次数（最多5次）
      if (record.attempts >= 5) {
        await pool.query(
          `UPDATE email_verification_codes SET used = 1 WHERE id = ?`,
          [record.id]
        );
        return { valid: false, error: '验证码尝试次数过多，请重新获取' };
      }

      const inputHash = EmailCodeUtil.hashCode(trimmedCode);

      if (inputHash !== record.code_hash) {
        // 增加尝试次数
        await pool.query(
          `UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?`,
          [record.id]
        );
        return { valid: false, error: '验证码错误' };
      }

      // 标记为已使用
      await pool.query(
        `UPDATE email_verification_codes SET used = 1 WHERE id = ?`,
        [record.id]
      );

      return { valid: true };
    } catch (err) {
      console.error('验证邮箱验证码失败:', err.message);
      return { valid: false, error: '验证失败' };
    }
  }

  /**
   * 清理过期验证码
   */
  static async cleanupExpired() {
    try {
      await pool.query(
        `DELETE FROM email_verification_codes WHERE expires_at < NOW() OR used = 1`
      );
    } catch (err) {
      console.error('清理过期验证码失败:', err.message);
    }
  }
}

module.exports = { EmailCodeUtil };
