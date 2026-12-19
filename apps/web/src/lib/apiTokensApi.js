/**
 * API Token 相关 API
 *
 * 对应后端路由：/api/api-tokens
 * - 获取/创建/删除令牌
 * - 启用/禁用切换
 *
 * 注意：列表接口不返回明文 token，明文仅在创建时返回一次。
 */

import { api } from './api';

/**
 * 获取 API 令牌列表
 * @returns {Promise<{tokens: Array, limit: number}>} 令牌列表及配额
 */
export async function fetchApiTokens() {
  const data = await api('/api/api-tokens');
  return { tokens: data.tokens || [], limit: data.limit ?? 10 };
}

/**
 * 创建 API 令牌
 * @param {Object} data { name, appId?, expiresAt? }
 * @returns {Promise<{message, id, token, name, appId, expiresAt}>} 含明文 token（仅此一次返回）
 */
export async function createApiToken(data) {
  return api('/api/api-tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

/**
 * 启用/禁用令牌
 * @param {number} id 令牌 ID
 * @returns {Promise<{message, isActive: boolean}>}
 */
export async function toggleApiToken(id) {
  return api(`/api/api-tokens/${id}/toggle`, { method: 'PUT' });
}

/**
 * 删除令牌
 * @param {number} id 令牌 ID
 */
export async function deleteApiToken(id) {
  return api(`/api/api-tokens/${id}`, { method: 'DELETE' });
}
