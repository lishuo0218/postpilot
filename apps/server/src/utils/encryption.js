const crypto = require('crypto');

// 算法常量
const ALGORITHM_GCM = 'aes-256-gcm';
const ALGORITHM_CBC = 'aes-256-cbc';

// 新格式前缀，用于区分 GCM 和旧 CBC 数据
const GCM_PREFIX = 'v2:';

/**
 * 获取加密密钥列表
 * 支持密钥轮换：
 * - ENCRYPTION_KEY：当前主密钥（用于加密新数据）
 * - ENCRYPTION_KEY_OLD：旧密钥（仅用于解密历史数据，可选）
 *
 * @returns {{ current: Buffer, old: Buffer|null }}
 */
function getEncryptionKeys() {
  const currentKey = process.env.ENCRYPTION_KEY;
  if (!currentKey || currentKey.length !== 32) {
    throw new Error('ENCRYPTION_KEY 必须是32个字符');
  }

  const result = {
    current: Buffer.from(currentKey, 'utf8'),
    old: null
  };

  const oldKey = process.env.ENCRYPTION_KEY_OLD;
  if (oldKey && oldKey.length === 32) {
    result.old = Buffer.from(oldKey, 'utf8');
  }

  return result;
}

/**
 * 加密（使用 AES-256-GCM，带认证标签）
 * 新格式输出：v2:<authTagHex>:<ivHex>:<encryptedHex>
 *
 * @param {string} text - 待加密的明文
 * @returns {{ encrypted: string, iv: string }} 兼容旧接口，iv 字段包含完整信息
 */
function encrypt(text) {
  const keys = getEncryptionKeys();
  const iv = crypto.randomBytes(12); // GCM 推荐 12 字节 IV
  const cipher = crypto.createCipheriv(ALGORITHM_GCM, keys.current, iv);

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();

  // 新格式：v2:authTag:iv:encrypted
  const fullEncrypted = GCM_PREFIX + authTag.toString('hex') + ':' + iv.toString('hex') + ':' + encrypted;

  return {
    encrypted: fullEncrypted,
    // iv 字段保持兼容性，存储为固定标识
    // 新格式下，iv、authTag 都已包含在 encrypted 中
    iv: 'gcm'
  };
}

/**
 * 解密（自动识别 GCM 新格式和 CBC 旧格式）
 *
 * @param {string} encryptedText - 加密文本
 * @param {string} ivHex - IV（旧格式为hex，新格式为 'gcm'）
 * @returns {string} 明文
 */
function decrypt(encryptedText, ivHex) {
  const keys = getEncryptionKeys();

  // 检查是否为新格式 GCM
  if (encryptedText.indexOf(GCM_PREFIX) === 0 || ivHex === 'gcm') {
    return decryptGCM(encryptedText, keys);
  }

  // 旧格式 CBC
  return decryptCBC(encryptedText, ivHex, keys);
}

/**
 * 使用 GCM 解密
 */
function decryptGCM(encryptedText, keys) {
  // 解析格式：v2:authTag:iv:encrypted
  let authTagHex, ivHex, encryptedHex;

  if (encryptedText.indexOf(GCM_PREFIX) === 0) {
    // 完整格式 v2:authTag:iv:encrypted
    const parts = encryptedText.substring(GCM_PREFIX.length).split(':');
    if (parts.length !== 3) {
      throw new Error('GCM加密数据格式错误');
    }
    authTagHex = parts[0];
    ivHex = parts[1];
    encryptedHex = parts[2];
  } else {
    // 兼容情况：encryptedText 本身是密文，需要其他方式获取 authTag 和 iv
    // 这种情况不应发生，新格式总是包含前缀
    throw new Error('GCM加密数据缺少前缀');
  }

  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');

  // 先尝试当前密钥
  try {
    return decryptGCMWithKey(encryptedHex, iv, authTag, keys.current);
  } catch (e) {
    // 当前密钥失败，尝试旧密钥（密钥轮换场景）
    if (keys.old) {
      return decryptGCMWithKey(encryptedHex, iv, authTag, keys.old);
    }
    throw e;
  }
}

/**
 * 使用指定密钥进行 GCM 解密
 */
function decryptGCMWithKey(encryptedHex, iv, authTag, key) {
  const decipher = crypto.createDecipheriv(ALGORITHM_GCM, key, iv);
  decipher.setAuthTag(authTag);
  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

/**
 * 使用 CBC 解密（兼容旧数据）
 */
function decryptCBC(encryptedText, ivHex, keys) {
  const iv = Buffer.from(ivHex, 'hex');

  // 先尝试当前密钥
  try {
    return decryptCBCWithKey(encryptedText, iv, keys.current);
  } catch (e) {
    // 当前密钥失败，尝试旧密钥（密钥轮换场景）
    if (keys.old) {
      return decryptCBCWithKey(encryptedText, iv, keys.old);
    }
    throw e;
  }
}

/**
 * 使用指定密钥进行 CBC 解密
 */
function decryptCBCWithKey(encryptedText, iv, key) {
  const decipher = crypto.createDecipheriv(ALGORITHM_CBC, key, iv);
  let decrypted = decipher.update(encryptedText, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

/**
 * 检查加密数据是否为新格式（GCM）
 * @param {string} encryptedText - 加密文本
 * @returns {boolean}
 */
function isGCMFormat(encryptedText) {
  return encryptedText && encryptedText.indexOf(GCM_PREFIX) === 0;
}

/**
 * 重新加密数据（将旧格式 CBC 升级为新格式 GCM）
 * 用于数据迁移场景
 *
 * @param {string} encryptedText - 旧格式加密文本
 * @param {string} ivHex - 旧格式 IV
 * @returns {{ encrypted: string, iv: string }} 新格式加密结果
 */
function reEncrypt(encryptedText, ivHex) {
  const plaintext = decrypt(encryptedText, ivHex);
  return encrypt(plaintext);
}

module.exports = {
  encrypt,
  decrypt,
  isGCMFormat,
  reEncrypt
};
