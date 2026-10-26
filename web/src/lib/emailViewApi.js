/**
 * 邮件详情查看相关 API
 *
 * 通过签名链接查看特定邮件（需登录 + 签名校验，防越权）
 */

import { api } from './api';

/**
 * 获取邮件详情（签名访问）
 * @param {number} id 邮件 ID
 * @param {string} sign 签名串（格式：expire.hex）
 * @returns {Promise<Object>} 邮件对象
 */
export async function fetchEmailBySign(id, sign) {
  const data = await api(`/api/inbox/emails/public/${id}?sign=${encodeURIComponent(sign)}`);
  return data.email;
}
