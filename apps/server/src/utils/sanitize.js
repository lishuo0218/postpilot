/**
 * 日志脱敏工具
 * 用于在日志输出中对敏感信息进行脱敏处理
 * 防止密码、token、密钥等信息泄露到日志文件
 */

// 敏感字段名列表（小写匹配）
const SENSITIVE_KEYS = [
  'password',
  'passwordhash',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'secret',
  'tokensecret',
  'encryptionkey',
  'encryption_key',
  'encryption_key_old',
  'apikey',
  'api_key',
  'corpsecret',
  'corp_secret',
  'wecomcorsecret',
  'authorization',
  'cookie',
  'refreshtoken',
  'accesstoken',
  'temp_2fa_token',
  'setuptoken',
  'privatekey',
  'private_key',
  'totpsecret',
  'totp_secret',
  'totp_secret_encrypted',
  'backupcodes',
  'backup_codes',
  'code' // 验证码
];

// 邮箱正则
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

// 长密钥/token正则（32位以上的hex或base64字符串）
const LONG_TOKEN_REGEX = /\b[a-f0-9]{32,}\b|\b[A-Za-z0-9+/]{40,}={0,2}\b/g;

/**
 * 脱敏单个值
 * @param {string} value - 待脱敏的值
 * @param {string} key - 字段名（用于判断是否为敏感字段）
 * @returns {string} 脱敏后的值
 */
function sanitizeValue(value, key) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'string') {
    try {
      value = String(value);
    } catch (e) {
      return value;
    }
  }

  // 如果是敏感字段，完全脱敏
  if (key) {
    const lowerKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (SENSITIVE_KEYS.indexOf(lowerKey) !== -1) {
      // 密码类字段显示为 ***
      if (lowerKey.indexOf('password') !== -1) {
        return '***';
      }
      // token/secret/key 类字段显示前4位 + ***
      if (value.length > 8) {
        return value.substring(0, 4) + '***';
      }
      return '***';
    }
  }

  // 对值中的邮箱进行脱敏
  value = value.replace(EMAIL_REGEX, function (email) {
    return maskEmail(email);
  });

  // 对值中的长token进行脱敏（避免误伤短字符串）
  if (value.length > 32) {
    value = value.replace(LONG_TOKEN_REGEX, function (token) {
      if (token.length > 16) {
        return token.substring(0, 8) + '***' + token.substring(token.length - 4);
      }
      return token;
    });
  }

  return value;
}

/**
 * 邮箱脱敏
 * user@example.com → u***@example.com
 * longname@example.com → l***@example.com
 */
function maskEmail(email) {
  const parts = email.split('@');
  if (parts.length !== 2) return email;
  const local = parts[0];
  const domain = parts[1];
  if (local.length <= 1) {
    return local + '***@' + domain;
  }
  return local.charAt(0) + '***@' + domain;
}

/**
 * 脱敏 Error 对象
 * Error 的 message/stack 是不可枚举属性，for...in 遍历不到，
 * 直接走 sanitizeObject 会得到空对象 {}，导致日志完全丢失错误信息
 */
function sanitizeError(err) {
  const result = {
    name: err.name || 'Error',
    message: sanitizeValue(err.message || '', 'message')
  };
  if (err.stack) {
    // 截取前 10 行堆栈，足够定位问题且避免日志过长
    result.stack = sanitizeValue(err.stack.split('\n').slice(0, 10).join('\n'), 'stack');
  }
  return result;
}

/**
 * 脱敏对象（递归）
 * @param {Object} obj - 待脱敏的对象
 * @param {number} depth - 递归深度（防止循环引用）
 * @returns {Object} 脱敏后的对象
 */
function sanitizeObject(obj, depth) {
  depth = depth || 0;
  if (depth > 5) return '[MaxDepth]';
  if (obj === null || obj === undefined) return obj;

  if (obj instanceof Error) {
    return sanitizeError(obj);
  }

  if (Array.isArray(obj)) {
    return obj.map(function (item) {
      if (typeof item === 'object' && item !== null) {
        return sanitizeObject(item, depth + 1);
      }
      return sanitizeValue(item);
    });
  }

  if (typeof obj === 'object') {
    const result = {};
    for (const key in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const value = obj[key];
      if (typeof value === 'object' && value !== null) {
        result[key] = sanitizeObject(value, depth + 1);
      } else {
        result[key] = sanitizeValue(value, key);
      }
    }
    return result;
  }

  return sanitizeValue(obj);
}

/**
 * 脱敏日志消息
 * 支持字符串和对象
 * @param {string|Object} message - 日志消息
 * @returns {string|Object} 脱敏后的消息
 */
function sanitize(message) {
  if (typeof message === 'string') {
    return sanitizeValue(message);
  }
  if (typeof message === 'object' && message !== null) {
    return sanitizeObject(message);
  }
  return message;
}

/**
 * 安全的 console.log
 * 自动对参数进行脱敏
 */
function safeLog() {
  const args = Array.prototype.slice.call(arguments).map(function (arg) {
    return sanitize(arg);
  });
  console.log.apply(console, args);
}

/**
 * 安全的 console.error
 * 自动对参数进行脱敏
 */
function safeError() {
  const args = Array.prototype.slice.call(arguments).map(function (arg) {
    return sanitize(arg);
  });
  console.error.apply(console, args);
}

/**
 * 安全的 console.warn
 * 自动对参数进行脱敏
 */
function safeWarn() {
  const args = Array.prototype.slice.call(arguments).map(function (arg) {
    return sanitize(arg);
  });
  console.warn.apply(console, args);
}

module.exports = {
  sanitize,
  sanitizeValue,
  sanitizeObject,
  maskEmail,
  safeLog,
  safeError,
  safeWarn
};
