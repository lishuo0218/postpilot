const express = require('express');
const crypto = require('crypto');
const { pool } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { getSignSecret } = require('../utils/signSecret');
const { timingSafeEqualStr } = require('../utils/safeCompare');

const router = express.Router();

// 签名密钥与 JWT 密钥分离（未配置 SIGN_SECRET 时回退 JWT_SECRET，兼容存量部署）
const SIGN_SECRET = getSignSecret();

// 签名有效期：7 天
const SIGN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 生成邮件查看链接的签名
 * 签名内容：emailId|userId|expireTimestamp
 * 使用 HMAC-SHA256，密钥为 JWT_SECRET
 * @param {number} emailId - 邮件ID
 * @param {number} userId - 用户ID
 * @returns {{sign: string, expire: number}}
 */
function generateEmailViewSign(emailId, userId) {
  const expire = Date.now() + SIGN_MAX_AGE_MS;
  const payload = emailId + '|' + userId + '|' + expire;
  const secret = SIGN_SECRET;
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload);
  const sign = expire + '.' + hmac.digest('hex');
  return { sign: sign, expire: expire };
}

/**
 * 验证签名
 * @param {number} emailId - 邮件ID
 * @param {string} sign - 签名串（格式：expire.hex）
 * @returns {{valid: boolean, userId?: number, error?: string}}
 */
function verifyEmailViewSign(emailId, sign) {
  if (!sign) {
    return { valid: false, error: '缺少签名' };
  }
  const parts = sign.split('.');
  if (parts.length !== 2) {
    return { valid: false, error: '签名格式错误' };
  }
  const expire = parseInt(parts[0], 10);
  const sigHex = parts[1];
  if (isNaN(expire)) {
    return { valid: false, error: '签名过期时间无效' };
  }
  // 检查是否过期
  if (Date.now() > expire) {
    return { valid: false, error: '链接已过期' };
  }

  // 签名里的 userId 未知，需要遍历可能的用户验证
  // 优化：先查邮件获取 user_id，再用该 user_id 验证签名
  return { valid: true, expire: expire, sigHex: sigHex };
}

/**
 * 验证签名（带 userId）
 */
function verifySignWithUser(emailId, userId, sign) {
  if (!sign) return false;
  const parts = sign.split('.');
  if (parts.length !== 2) return false;
  const expire = parseInt(parts[0], 10);
  const sigHex = parts[1];
  if (isNaN(expire)) return false;
  if (Date.now() > expire) return false;

  const payload = emailId + '|' + userId + '|' + expire;
  const secret = SIGN_SECRET;
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload);
  const expectedSig = hmac.digest('hex');
  return timingSafeEqualStr(sigHex, expectedSig);
}

// 公开接口：获取邮件详情（需要 sign 校验，但仍需登录）
// 多用户隔离：登录用户必须与邮件归属者一致，签名仅防链接伪造，归属校验防越权
router.get('/emails/public/:id', authMiddleware, async (req, res) => {
  try {
    const emailId = parseInt(req.params.id);
    const sign = req.query.sign;

    if (!sign) {
      return res.status(400).json({ error: '缺少签名参数' });
    }

    // 先查邮件是否存在及归属
    const [emails] = await pool.query(
      'SELECT user_id FROM inbox_emails WHERE id = ?',
      [emailId]
    );
    if (emails.length === 0) {
      return res.status(404).json({ error: '邮件不存在' });
    }

    const emailUserId = emails[0].user_id;

    // 归属校验：仅邮件所有者本人可查看（多用户越权修复）
    if (emailUserId !== parseInt(req.user.id, 10)) {
      return res.status(403).json({ error: '无权访问该邮件' });
    }

    // 验证签名（必须用邮件归属的 userId 验证）
    if (!verifySignWithUser(emailId, emailUserId, sign)) {
      return res.status(403).json({ error: '链接无效或已过期' });
    }

    // 签名有效，返回邮件详情
    const [fullEmails] = await pool.query(
      'SELECT e.*, s.name as account_name, s.username as account_email FROM inbox_emails e LEFT JOIN smtp_configs s ON e.smtp_config_id = s.id WHERE e.id = ?',
      [emailId]
    );

    if (fullEmails.length === 0) {
      return res.status(404).json({ error: '邮件不存在' });
    }

    const email = fullEmails[0];

    // 处理附件字段
    if (email.attachments && typeof email.attachments === 'string') {
      try {
        email.attachments = JSON.parse(email.attachments);
      } catch (err) {
        email.attachments = null;
      }
    }

    res.json({ email: email });
  } catch (err) {
    console.error('获取公开邮件详情失败:', err);
    res.status(500).json({ error: '获取邮件详情失败' });
  }
});

module.exports = router;
module.exports.generateEmailViewSign = generateEmailViewSign;
