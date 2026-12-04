'use strict';

const crypto = require('crypto');

/**
 * 常量时间比较两个十六进制/字符串摘要，避免逐字节比较泄露匹配前缀（时序侧信道）。
 * 长度不同直接返回 false（摘要长度本身不是秘密）。
 */
function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a == null ? '' : a), 'utf8');
  const bufB = Buffer.from(String(b == null ? '' : b), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = { timingSafeEqualStr };
