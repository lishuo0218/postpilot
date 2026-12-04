const { generateSecret, generateSync, verifySync, generateURI } = require('otplib');
const { encrypt, decrypt } = require('./encryption');

// TOTP配置参数
const TOTP_OPTIONS = {
  step: 30,        // 30秒一个周期
  window: 1,       // 允许前后1个时间窗口（共90秒容差）
  digits: 6        // 6位数字
};

/**
 * TOTP 双因素认证工具
 * 使用 otplib 生成和验证 TOTP 码
 * 密钥使用 AES-256 加密存储
 *
 * 注意：otplib v13+ API 变更：
 * - 使用 generateSync / verifySync 同步函数
 * - verifySync 返回 {valid: boolean} 对象
 * - 使用 generateURI 生成 otpauth URI
 */
class TotpUtil {
  /**
   * 生成新的TOTP密钥
   * @param {string} username - 用户名（用于otpauth URI）
   * @returns {{ secret: string, encrypted: {encrypted: string, iv: string}, otpauthUrl: string }}
   */
  static generateSecret(username) {
    const secret = generateSecret();
    const encrypted = encrypt(secret);
    const otpauthUrl = generateURI({
      secret,
      label: username,
      issuer: '个人邮局',
      digits: TOTP_OPTIONS.digits,
      period: TOTP_OPTIONS.step
    });
    return { secret, encrypted, otpauthUrl };
  }

  /**
   * 验证TOTP码
   * @param {string} encryptedSecret - 加密的密钥
   * @param {string} iv - 加密IV
   * @param {string} token - 用户输入的6位验证码
   * @returns {boolean}
   */
  static verifyToken(encryptedSecret, iv, token) {
    try {
      const secret = decrypt(encryptedSecret, iv);
      const result = verifySync({
        token,
        secret,
        digits: TOTP_OPTIONS.digits,
        step: TOTP_OPTIONS.step,
        window: TOTP_OPTIONS.window
      });
      // 新版 otplib 返回 {valid, delta, epoch, timeStep} 对象
      return result && result.valid === true;
    } catch (err) {
      console.error('TOTP验证失败:', err.message);
      return false;
    }
  }

  /**
   * 生成当前TOTP码（用于测试或展示）
   */
  static generateToken(secret) {
    return generateSync({
      secret,
      digits: TOTP_OPTIONS.digits,
      step: TOTP_OPTIONS.step
    });
  }

  /**
   * 生成备份码（10个，每个8位字母数字）
   * @returns {{ plain: string[], hashed: string[] }}
   */
  static generateBackupCodes() {
    const crypto = require('crypto');
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const plainCodes = [];
    const hashedCodes = [];

    for (let i = 0; i < 10; i++) {
      let code = '';
      for (let j = 0; j < 8; j++) {
        // CSPRNG：备份码必须不可预测（Math.random 不是密码学安全的）
        code += chars.charAt(crypto.randomInt(chars.length));
      }
      plainCodes.push(code);
      // 使用SHA-256哈希存储
      hashedCodes.push(crypto.createHash('sha256').update(code).digest('hex'));
    }

    return { plain: plainCodes, hashed: hashedCodes };
  }

  /**
   * 验证并消耗备份码
   * @param {string[]} hashedBackupCodes - 数据库中存储的哈希备份码数组
   * @param {string} inputCode - 用户输入的备份码
   * @returns {{ valid: boolean, remaining: string[] }}
   */
  static verifyBackupCode(hashedBackupCodes, inputCode) {
    const crypto = require('crypto');
    const inputHash = crypto.createHash('sha256').update(inputCode.toUpperCase().trim()).digest('hex');

    const index = hashedBackupCodes.indexOf(inputHash);
    if (index === -1) {
      return { valid: false, remaining: hashedBackupCodes };
    }

    // 移除已使用的备份码
    const remaining = hashedBackupCodes.filter((_, i) => i !== index);
    return { valid: true, remaining };
  }
}

module.exports = { TotpUtil };
