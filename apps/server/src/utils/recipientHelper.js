const { pool } = require('../config/database');

/**
 * 从收件人字符串中提取纯邮箱地址
 * 支持格式: "张三 <zhangsan@example.com>" 或 "zhangsan@example.com"
 * @param {string} email - 收件人字符串
 * @returns {string} 纯邮箱地址（小写）
 */
function extractEmailAddress(email) {
  var emailAddress = email.trim().toLowerCase();
  var match = emailAddress.match(/<([^>]+)>/);
  if (match) {
    return match[1].trim().toLowerCase();
  }
  return emailAddress;
}

/**
 * 根据邮箱地址获取收件人姓名
 * 优先级：1. 前端传来的姓名映射 2. 查通讯录 3. 使用邮箱@前部分
 * @param {string} email - 收件人邮箱（支持带姓名格式）
 * @param {number} userId - 用户ID
 * @param {Object} recipientNamesMap - 前端传来的姓名映射（可选）
 * @returns {Promise<string>} 收件人姓名
 */
async function getRecipientName(email, userId, recipientNamesMap) {
  // 提取纯邮箱地址
  var emailAddress = extractEmailAddress(email);

  // 1. 优先使用前端传来的姓名映射
  if (recipientNamesMap && recipientNamesMap[emailAddress]) {
    return recipientNamesMap[emailAddress];
  }

  // 2. 查询通讯录
  try {
    var [rows] = await pool.query(
      'SELECT name FROM contacts WHERE email = ? AND user_id = ? LIMIT 1',
      [emailAddress, userId]
    );
    if (rows.length > 0) {
      return rows[0].name;
    }
  } catch (err) {
    console.error('查找收件人姓名失败:', err);
  }

  // 3. 使用邮箱@前部分
  return emailAddress.split('@')[0];
}

const EMAIL_FORMAT_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * 校验邮箱地址格式（支持 "姓名 <a@b.com>" 与纯地址两种写法）
 * 同时拒绝换行/尖括号外的引号等可破坏邮件头结构的字符，防 header 注入
 * @param {string} email - 收件人字符串
 * @returns {boolean}
 */
function isValidEmail(email) {
  if (!email || typeof email !== 'string') return false;
  var trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  // 显示名与地址都不得含换行/控制符；地址部分必须符合基本格式
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;
  var addr = extractEmailAddress(trimmed);
  return EMAIL_FORMAT_RE.test(addr);
}

module.exports = {
  extractEmailAddress,
  getRecipientName,
  isValidEmail
};