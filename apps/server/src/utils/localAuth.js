/**
 * 本地账密认证工具（Node 原生 crypto.scrypt，零原生依赖）
 */

const crypto = require('crypto');

const SCRYPT_KEYLEN = 64;
const SCRYPT_COST = 16384; // N=2^14
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLEL = 1;

function scryptAsync(password, salt) {
  return new Promise(function (resolve, reject) {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_COST, r: SCRYPT_BLOCK_SIZE, p: SCRYPT_PARALLEL },
      function (err, derivedKey) {
        if (err) reject(err);
        else resolve(derivedKey);
      }
    );
  });
}

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('密码不能为空');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scryptAsync(password, salt);
  return 'scrypt$' + salt + '$' + key.toString('hex');
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  const expectedHex = parts[2];
  if (!salt || !/^[0-9a-f]+$/i.test(expectedHex)) return false;

  try {
    const derived = await scryptAsync(password, salt);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (err) {
    return false;
  }
}

function validateUsername(username) {
  if (typeof username !== 'string') return false;
  return /^[a-zA-Z0-9_.-]{3,32}$/.test(username);
}

function validatePasswordStrength(password) {
  if (typeof password !== 'string') {
    return { valid: false, error: '密码格式无效' };
  }
  if (password.length < 8) {
    return { valid: false, error: '密码长度至少为 8 位' };
  }
  if (password.length > 128) {
    return { valid: false, error: '密码长度不能超过 128 位' };
  }
  return { valid: true };
}

module.exports = {
  hashPassword,
  verifyPassword,
  validateUsername,
  validatePasswordStrength
};
